import type { IDecoration } from "@xterm/xterm";
import { commandWatches } from "@/lib/commandWatch";
import { startSuggestions, suggestionFor } from "@/services/commandSuggestions";
import { useSettingsStore } from "@/store/useSettingsStore";
import { useTerminalsStore } from "@/store/useTerminalsStore";
import { useTypedCommandsStore } from "@/store/useTypedCommandsStore";
import type { TerminalExtension, TerminalExtensionContext } from "./extensions";

interface Shown {
  rest: string;
  /** Where it is drawn on its row, and with how much room. */
  place: string;
  decoration: IDecoration;
}

/** The suggestion each terminal shows, by session. */
const shown = new Map<string, Shown>();

export function connectionIdOf(sessionId: string): string | undefined {
  const panes = useTerminalsStore.getState().tabs.flatMap((t) => t.panes);
  return panes.find((p) => p.sessionId === sessionId)?.connection?.id;
}

export function hide(sessionId: string): void {
  const old = shown.get(sessionId);
  shown.delete(sessionId);
  old?.decoration.marker.dispose();
  old?.decoration.dispose();
}

/** What can be taken now, read from the screen as it is. */
function current({ term, sessionId, settings }: TerminalExtensionContext): { rest: string; byHand: boolean; room: number } | null {
  if (!settings?.suggest_commands) return null;
  // Scrolled up, the line is not in sight.
  if (term.buffer.active.viewportY !== term.buffer.active.baseY) return null;
  const line = commandWatches.get(sessionId)?.typedLine();
  const found = line && suggestionFor(line.text, connectionIdOf(sessionId));
  if (!found) return null;
  // Broadcast would type what one server wrote on the others.
  const { tabs } = useTerminalsStore.getState();
  if (!found.byHand && tabs.some((t) => t.broadcast && t.panes.some((p) => p.sessionId === sessionId))) return null;
  return { ...found, room: line.room };
}

function update(ctx: TerminalExtensionContext): void {
  const { term, sessionId } = ctx;
  const next = current(ctx);
  if (!next) return hide(sessionId);
  const { rest, room } = next;
  const { baseY, cursorY, cursorX } = term.buffer.active;
  const place = `${cursorX}:${room}`;
  const old = shown.get(sessionId);
  // The marker's own row: in a full scrollback, the cursor's number stays while its text moves up.
  if (old?.rest === rest && old.place === place && old.decoration.marker.line === baseY + cursorY) return;
  hide(sessionId);
  const marker = term.registerMarker(0);
  const decoration = marker && term.registerDecoration({ marker, x: cursorX, width: room, layer: "top" });
  if (!decoration) return marker?.dispose();
  decoration.onRender((element) => {
    if (element.dataset.suggestion === rest) return;
    element.dataset.suggestion = rest;
    element.dataset.testid = "terminal-suggestion";
    element.setAttribute("aria-hidden", "true");
    element.textContent = rest;
    const { fontFamily, fontSize, fontWeight, theme } = term.options;
    Object.assign(element.style, {
      fontFamily: fontFamily ?? "",
      fontSize: `${fontSize}px`,
      fontWeight: `${fontWeight}`,
      color: theme?.foreground ?? "",
      opacity: "0.5",
      whiteSpace: "pre",
      overflow: "hidden",
      textOverflow: "ellipsis",
      pointerEvents: "none",
    });
  });
  shown.set(sessionId, { rest, place, decoration });
}

/**
 * The rest of a command typed before, in grey behind the cursor. Right arrow
 * types it, and nothing else does: it is drawn over the terminal, never sent.
 * See "Suggested commands" in docs/terminal-ux.md.
 */
export const commandSuggest: TerminalExtension = {
  id: "command-suggest",
  onCreate(ctx) {
    const { term, sessionId } = ctx;
    // Decorations are a proposed xterm API.
    term.options.allowProposedApi = true;
    startSuggestions();
    const again = () => update(ctx);
    const parsed = term.onWriteParsed(again);
    const resized = term.onResize(again);
    const commands = useTypedCommandsStore.subscribe(again);
    // After a tick, once the terminal's settings have caught up with the store.
    let timer: ReturnType<typeof setTimeout> | undefined;
    const settings = useSettingsStore.subscribe((state, before) => {
      // What was entered while it was off stays forgotten.
      if (state.settings.suggest_commands !== before.settings.suggest_commands) {
        useTypedCommandsStore.setState({ since: Date.now() });
      }
      clearTimeout(timer);
      timer = setTimeout(() => {
        hide(sessionId);
        again();
      });
    });
    return () => {
      clearTimeout(timer);
      parsed.dispose();
      resized.dispose();
      commands();
      settings();
      hide(sessionId);
    };
  },
  onData({ sessionId }, data) {
    // Enter, an arrow…: gone at once, not when the shell answers.
    if (/\p{Cc}/u.test(data)) hide(sessionId);
    return data;
  },
  onKey(ctx, event) {
    if (event.key !== "ArrowRight" || event.isComposing) return;
    // Held down, it would take the next one before it was read.
    if (event.repeat || event.shiftKey || event.altKey || event.ctrlKey || event.metaKey) return;
    const seen = shown.get(ctx.sessionId);
    // A key typed since, its echo still to come: the line is not the one it was for.
    const now = seen && current(ctx);
    if (!now || now.rest !== seen.rest) return;
    event.preventDefault();
    hide(ctx.sessionId);
    ctx.term.input(seen.rest);
    // What a server wrote is still its own once taken, and stays off the other hosts.
    if (!now.byHand) commandWatches.get(ctx.sessionId)?.tookFromServer();
    return false;
  },
};
