import type { IBufferCell, IBufferLine, IDecoration, IMarker, ITheme } from "@xterm/xterm";
import { useSettingsStore } from "@/store/useSettingsStore";
import type { HighlightColor, HighlightRule } from "@/types";
import type { TerminalExtension } from "./extensions";

/** A colour for a theme that names none: xterm's own defaults. */
const FALLBACK: Record<HighlightColor, string> = {
  red: "#cd3131",
  yellow: "#e5e510",
  green: "#0dbc79",
  blue: "#2472c8",
  magenta: "#bc3fbc",
  cyan: "#11a8cd",
};

/** Part of a word: a letter, a digit, `_` or a combining mark. */
const WORD = "\\p{L}\\p{N}_\\p{M}";

/**
 * One pattern for every rule, whole words only. Group 1 is what comes before
 * the word (no lookbehind: WebKit before Safari 16.4 cannot parse one), then a
 * group per rule, so a match says which rule it is. Literal words only: a
 * regular expression from settings could backtrack for ever on one line of
 * output and freeze the terminal.
 */
export function highlightPattern(rules: readonly HighlightRule[]): RegExp | null {
  if (rules.length === 0) return null;
  const words = rules.map((rule) => `(${rule.word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")})`);
  return new RegExp(`(^|[^${WORD}])(?:${words.join("|")})(?![${WORD}])`, "giu");
}

export interface Highlight {
  /** First cell, and how many cells. */
  x: number;
  width: number;
  color: HighlightColor;
}

/**
 * Where the rules match in one buffer line, in cells: a wide character takes
 * two cells and one character of text, an emoji one cell and two UTF-16 units.
 */
export function lineHighlights(
  line: IBufferLine,
  cell: IBufferCell,
  pattern: RegExp,
  rules: readonly HighlightRule[],
): Highlight[] {
  let text = "";
  const cellOf: number[] = [];
  let end = 0;
  for (let x = 0; x < line.length; x++) {
    line.getCell(x, cell);
    const width = cell.getWidth();
    // The second half of a wide character.
    if (width === 0) continue;
    const chars = cell.getChars() || " ";
    for (let i = 0; i < chars.length; i++) cellOf.push(x);
    text += chars;
    end = x + width;
  }
  cellOf.push(end);
  const found: Highlight[] = [];
  pattern.lastIndex = 0;
  for (let match = pattern.exec(text); match; match = pattern.exec(text)) {
    const rule = match.findIndex((group, i) => i > 1 && group !== undefined) - 2;
    const start = match.index + match[1].length;
    const end = match.index + match[0].length;
    const x = cellOf[start];
    found.push({ x, width: cellOf[end] - x, color: rules[rule].color });
    // Group 1 takes the character before a word: give back this word's last
    // one, so `[ERROR][WARN]` finds both. Always forward, so `^` cannot repeat.
    pattern.lastIndex = Math.max(end - 1, match.index + 1);
  }
  return found;
}

interface LitLine {
  /** Follows its line as output scrolls it up, and is disposed when the line leaves the scrollback. */
  marker: IMarker;
  /** The text the highlights were found in: a line written over is looked at again. */
  text: string;
  decorations: IDecoration[];
}

/**
 * Colours the words of `settings.highlight_rules` in terminal output, through
 * xterm decorations: what is sent and logged stays as it was.
 *
 * Only rows xterm draws are looked at, when it draws them, so a flood costs
 * one pass over the screen per frame, not one over every line. Highlights are
 * kept for the rows on screen only: xterm runs every live marker on each line
 * that leaves a full scrollback, so a thousand kept markers would slow a flood
 * down several times over. A row scrolled back to is looked at again. A word
 * broken over two rows by wrapping is not found.
 */
export const keywordHighlight: TerminalExtension = {
  id: "keyword-highlight",
  onCreate(ctx) {
    const { term } = ctx;
    // Decorations are a proposed xterm API.
    term.options.allowProposedApi = true;
    let lit: LitLine[] = [];
    let rules: readonly HighlightRule[] = [];
    let rulesKey = "[]";
    let pattern: RegExp | null = null;
    let theme: ITheme | undefined = term.options.theme;

    const drop = (line: LitLine) => {
      line.decorations.forEach((d) => d.dispose());
      line.marker.dispose();
    };
    const clear = () => {
      lit.forEach(drop);
      lit = [];
    };
    /** Start over when the rules or the colours changed, and draw the screen again. */
    const follow = (): boolean => {
      const next = ctx.settings?.highlight_rules ?? [];
      if (next !== rules) {
        rules = next;
        const key = JSON.stringify(next);
        if (key === rulesKey && term.options.theme === theme) return false;
        rulesKey = key;
        pattern = highlightPattern(next);
      } else if (term.options.theme === theme) {
        return false;
      }
      theme = term.options.theme;
      clear();
      term.refresh(0, term.rows - 1);
      return true;
    };

    const scan = (start: number, end: number) => {
      if (follow() || !pattern) return;
      const buffer = term.buffer.active;
      const top = buffer.viewportY;
      lit = lit.filter((line) => {
        const { line: y, isDisposed } = line.marker;
        const shown = !isDisposed && y >= top && y < top + term.rows;
        if (!shown) drop(line);
        return shown;
      });
      const byLine = new Map(lit.map((line) => [line.marker.line, line]));
      const cell = buffer.getNullCell();
      for (let row = start; row <= end; row++) {
        const y = top + row;
        const line = buffer.getLine(y);
        if (!line) continue;
        const text = line.translateToString(true);
        const old = byLine.get(y);
        if (old?.text === text) continue;
        if (old) {
          drop(old);
          lit.splice(lit.indexOf(old), 1);
        }
        pattern.lastIndex = 0;
        if (!pattern.test(text)) continue;
        const found = lineHighlights(line, cell, pattern, rules);
        const marker = term.registerMarker(y - buffer.baseY - buffer.cursorY);
        if (!marker) continue;
        const decorations: IDecoration[] = [];
        for (const { x, width, color } of found) {
          const decoration = term.registerDecoration({
            marker,
            x,
            width,
            foregroundColor: theme?.[color] ?? FALLBACK[color],
          });
          if (decoration) decorations.push(decoration);
        }
        lit.push({ marker, text, decorations });
      }
    };

    const rendered = term.onRender(({ start, end }) => scan(start, end));
    // Markers belong to one buffer: a full-screen program's rows are other lines.
    const switched = term.buffer.onBufferChange(clear);
    // A rule saved while no output arrives: nothing would be drawn to look at.
    // After a tick, once the terminal's settings have caught up with the store.
    let timer: ReturnType<typeof setTimeout> | undefined;
    const saved = useSettingsStore.subscribe((state, before) => {
      if (state.settings.highlight_rules === before.settings.highlight_rules) return;
      clearTimeout(timer);
      timer = setTimeout(follow, 0);
    });
    return () => {
      clearTimeout(timer);
      rendered.dispose();
      switched.dispose();
      saved();
      clear();
    };
  },
};
