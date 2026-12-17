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

const MONTH = "(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)";
const FRACTION = "(?:[.,]\\d{1,9})?";
/**
 * Dates and times: syslog's `Dec  7 10:15:00`, ISO 8601's `2026-12-07`,
 * `2026-12-07T10:15:00.123Z` or `2026-12-07 10:15:00+01:00`, and a bare
 * `10:15:00`, with no other `:` next to it (the end of a MAC or IPv6 address;
 * `lineHighlights` drops one that follows a `:`). Fixed lengths throughout, so
 * it cannot backtrack far on any line.
 */
const TIMESTAMP = [
  `${MONTH} [ \\d]\\d \\d{2}:\\d{2}:\\d{2}`,
  `\\d{4}-\\d{2}-\\d{2}(?:[T ]\\d{2}:\\d{2}(?::\\d{2}${FRACTION})?(?:Z|[+-]\\d{2}(?::?\\d{2})?)?)?`,
  `\\d{2}:\\d{2}:\\d{2}${FRACTION}(?!:)`,
].join("|");

/** The colour timestamps take. */
const TIMESTAMP_COLOR: HighlightColor = "blue";

/**
 * One pattern for every rule, whole words only, then timestamps when asked.
 * Group 1 is what comes before the word (no lookbehind: WebKit before Safari
 * 16.4 cannot parse one), then a group per rule and one for timestamps, so a
 * match says what it is. Literal words only: a regular expression from
 * settings could backtrack for ever on one line of output and freeze the
 * terminal.
 */
export function highlightPattern(rules: readonly HighlightRule[], timestamps = false): RegExp | null {
  const groups = rules.map((rule) => `(${rule.word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")})`);
  if (timestamps) groups.push(`(${TIMESTAMP})`);
  if (groups.length === 0) return null;
  return new RegExp(`(^|[^${WORD}])(?:${groups.join("|")})(?![${WORD}])`, "giu");
}

/** The colour of each group of `highlightPattern`, in order. */
function highlightColors(rules: readonly HighlightRule[], timestamps: boolean): HighlightColor[] {
  const colors = rules.map((rule) => rule.color);
  if (timestamps) colors.push(TIMESTAMP_COLOR);
  return colors;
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
  colors: readonly HighlightColor[],
  /** The group of timestamps in `pattern`, -1 for none. */
  timestampGroup = -1,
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
    const group = match.findIndex((text, i) => i > 1 && text !== undefined) - 2;
    const start = match.index + match[1].length;
    const end = match.index + match[0].length;
    const x = cellOf[start];
    if (group !== timestampGroup || match[1] !== ":") {
      found.push({ x, width: cellOf[end] - x, color: colors[group] });
    }
    // Group 1 takes the character before a word: give back this word's last
    // one, so `[ERROR][WARN]` finds both. A whole character (an emoji is two
    // units, and a search started inside one steps back to its start), and
    // none when it is all there was, so `^` cannot find the same match again.
    const last = text.charCodeAt(end - 1);
    const from = end - (last >= 0xdc00 && last <= 0xdfff ? 2 : 1);
    pattern.lastIndex = from > match.index ? from : end;
  }
  return found;
}

/** Output that passes this many screens between two frames is not read as it goes by: it is lit once it slows. */
const FLOOD_SCREENS = 2;
const CALM_MS = 50;

interface LitLine {
  /** Follows its line as output scrolls it up, and is disposed when the line leaves the scrollback. */
  marker: IMarker;
  /** The text the highlights were found in: a line written over is looked at again. */
  text: string;
  decorations: IDecoration[];
}

/**
 * Colours the words of `settings.highlight_rules`, and timestamps with
 * `settings.highlight_timestamps`, in terminal output, through xterm
 * decorations: what is sent and logged stays as it was.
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
    let timestamps = false;
    let key = "[[],false]";
    let pattern: RegExp | null = null;
    let colors: HighlightColor[] = [];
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
      const nextTimestamps = ctx.settings?.highlight_timestamps ?? false;
      if (next !== rules || nextTimestamps !== timestamps) {
        rules = next;
        timestamps = nextTimestamps;
        const nextKey = JSON.stringify([next, nextTimestamps]);
        if (nextKey === key && term.options.theme === theme) return false;
        key = nextKey;
        pattern = highlightPattern(next, nextTimestamps);
        colors = highlightColors(next, nextTimestamps);
      } else if (term.options.theme === theme) {
        return false;
      }
      theme = term.options.theme;
      clear();
      term.refresh(0, term.rows - 1);
      return true;
    };

    // Lines since the last look. Past a few screens, every line lit is off screen,
    // and its marker would be run on each line of the rest of the flood.
    let fed = 0;
    const scrolledBack = () => term.buffer.active.viewportY < term.buffer.active.baseY;
    const fedLine = term.onLineFeed(() => {
      if (++fed === FLOOD_SCREENS * term.rows && !scrolledBack()) clear();
    });
    let calm: ReturnType<typeof setTimeout> | undefined;

    const scan = (start: number, end: number) => {
      const flood = fed >= FLOOD_SCREENS * term.rows && !scrolledBack();
      fed = 0;
      if (follow() || !pattern) return;
      if (flood) {
        clearTimeout(calm);
        calm = setTimeout(() => term.refresh(0, term.rows - 1), CALM_MS);
        return;
      }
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
        const found = lineHighlights(line, cell, pattern, colors, timestamps ? rules.length : -1);
        if (found.length === 0) continue;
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
      const { highlight_rules, highlight_timestamps } = state.settings;
      if (
        highlight_rules === before.settings.highlight_rules &&
        highlight_timestamps === before.settings.highlight_timestamps
      ) {
        return;
      }
      clearTimeout(timer);
      timer = setTimeout(follow, 0);
    });
    return () => {
      clearTimeout(timer);
      clearTimeout(calm);
      fedLine.dispose();
      rendered.dispose();
      switched.dispose();
      saved();
      clear();
    };
  },
};
