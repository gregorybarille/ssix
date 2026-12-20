import type { Snippet } from "@/types";
import { errorMessage } from "@/lib/errors";
import { tokenize } from "@/lib/search";
import { VIEWS } from "@/lib/views";
import { formatCombo, SHORTCUTS } from "@/hooks/useGlobalShortcuts";
import { showToast } from "@/services/appToast";
import { copyLast } from "@/services/copyLastOutput";
import { pullFromGit } from "@/services/gitPull";
import { fillVariables, hasLiveShell, pasteInTerminal, snippetVariables } from "@/services/snippets";
import { useDialogsStore } from "@/store/useDialogsStore";
import { useGitSyncStore } from "@/store/useGitSyncStore";
import { useRunHistoryStore } from "@/store/useRunHistoryStore";
import { openRunPanel, useScriptsStore } from "@/store/useScriptsStore";
import { useSettingsStore } from "@/store/useSettingsStore";
import { useSnippetsStore } from "@/store/useSnippetsStore";
import { useTerminalsStore } from "@/store/useTerminalsStore";
import { useTypedCommandsStore } from "@/store/useTypedCommandsStore";
import { useViewStore } from "@/store/useViewStore";

/** A row of the command palette that is no connection. */
export interface PaletteCommand {
  id: string;
  kind: "action" | "snippet";
  label: string;
  /** Under the label, and searched with it. */
  detail: string;
  /** Its shortcut, as the platform writes it. */
  keys?: string;
  run: () => void;
}

const action = (id: string, label: string, detail: string, run: () => void, combo?: string): PaletteCommand => ({
  id,
  kind: "action",
  label,
  detail,
  keys: combo && formatCombo(combo),
  run,
});

/** What SSIX itself can do now; what it cannot (split with no tab open) is left out, as in a menu. */
function actions(): PaletteCommand[] {
  const { view, setView } = useViewStore.getState();
  const dialogs = useDialogsStore.getState();
  const { tabs } = useTerminalsStore.getState();
  const { settings, saveSettings } = useSettingsStore.getState();
  const git = useGitSyncStore.getState();
  const otherTheme = settings.theme === "light" ? "dark" : "light";

  return [
    action("new-connection", "New connection…", "Save a host to connect to", () => setView("connections", dialogs.openNewConnection), "mod+n"),
    action("new-forward", "New port forward…", "Local, remote or dynamic", () =>
      setView("forwards", () => dialogs.openNewConnection(undefined, "port_forward")),
    ),
    action("new-credential", "New credential…", "A password or an SSH key", () => setView("credentials", dialogs.openNewCredential)),
    action("new-snippet", "New snippet…", "A command to paste or run", () =>
      setView("snippets", () => useSnippetsStore.setState({ newAsked: true })),
    ),
    action("run-command", "Run…", "A command or a snippet, on one host or several", () => openRunPanel([], {})),
    action("run-history", "Run history", "What ran before, and its results", () => useRunHistoryStore.setState({ open: true })),
    ...(useTypedCommandsStore.getState().commands.length > 0
      ? [
          action("clear-typed-commands", "Clear typed commands…", "Forget what terminals suggest", () =>
            useTypedCommandsStore.setState({ clearing: true }),
          ),
        ]
      : []),
    ...SHORTCUTS.flatMap(({ combo, description, available, handler, label: named }) => {
      if (!available?.()) return [];
      const [said, detail = "Terminal"] = description.split(": ");
      const label = named?.() ?? said;
      // The key event is for handlers that read it; none of these does.
      return [action(combo, label, detail, () => handler(new KeyboardEvent("keydown")), combo)];
    }),
    ...(view === "terminals" && tabs.length > 0
      ? [action("copy-last-command", "Copy last command", "Terminal", () => void copyLast("command"))]
      : []),
    ...(git.status.configured && !git.isLoading
      ? [
          action("git-sync", "Sync with Git", "Receive and send changes", () => setView("git_sync", () => void git.runSync().catch(() => undefined))),
          action("git-pull", "Pull from Git", "Review what another computer changed", () => void pullFromGit()),
        ]
      : []),
    action("theme", `Use the ${otherTheme} theme`, "Appearance", () =>
      void saveSettings({ ...useSettingsStore.getState().settings, theme: otherTheme }).catch((err) =>
        showToast("error", `Could not change the theme: ${errorMessage(err)}`),
      ),
    ),
    ...VIEWS.filter(({ id }) => id !== view && (id !== "terminals" || tabs.length > 0)).map(({ id, label, description }) =>
      action(`view-${id}`, `Go to ${label}`, description, () => setView(id), id === "settings" ? "mod+," : undefined),
    ),
  ];
}

/**
 * Paste a snippet into the terminal last used; one with variables asks for them
 * first, in the snippet palette. From `Mod+K` and a snippet's menu.
 */
export function pasteSnippet(snippet: Snippet): void {
  if (snippetVariables(snippet.command).length > 0) useSnippetsStore.getState().openPalette(snippet.id);
  else pasteInTerminal(fillVariables(snippet.command, new Map()));
}

/**
 * A snippet goes to the terminal last used, which waits for Enter; with none
 * open, or with an interpreter of its own, the Run panel asks for the hosts. Nothing runs from
 * the palette itself.
 */
function saved(): PaletteCommand[] {
  const hasShell = hasLiveShell();
  return [
    ...useSnippetsStore.getState().snippets.map((snippet) => ({
      id: snippet.id,
      kind: "snippet" as const,
      label: snippet.name,
      detail: [snippet.command, ...snippet.tags ?? []].join(" "),
      run: () => {
        if (!hasShell) openRunPanel([], { pick: snippet.id });
        else pasteSnippet(snippet);
      },
    })),
    ...useScriptsStore.getState().scripts.map((script) => ({
      id: script.id,
      kind: "snippet" as const,
      label: script.name,
      detail: [`${script.interpreter}: ${script.body.trim().split("\n", 1)[0]}`, ...script.tags ?? []].join(" "),
      run: () => openRunPanel([], { pick: script.id }),
    })),
  ];
}

export function paletteCommands(): PaletteCommand[] {
  return [...actions(), ...saved()];
}

/** The commands for what is typed: actions alone for an empty box or after `>`. */
export function filterCommands(commands: PaletteCommand[], query: string): PaletteCommand[] {
  const onlyActions = query.trim() === "" || query.startsWith(">");
  const tokens = tokenize(query.replace(/^>/, ""));
  const holds = (text: string) => tokens.every((token) => text.toLowerCase().includes(token));
  const shown = commands.filter(
    ({ kind, label, detail }) => (!onlyActions || kind === "action") && holds(`${label} ${detail}`),
  );
  // Found by name first; the two kinds stay apart, each under its heading.
  const rank = ({ kind, label }: PaletteCommand) => (kind === "action" ? 0 : 2) + (holds(label) ? 0 : 1);
  return shown.sort((a, b) => rank(a) - rank(b));
}
