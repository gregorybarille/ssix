import { describe, it, expect, vi, beforeEach } from "vitest";
import type { IDecorationOptions } from "@xterm/xterm";
import type { TerminalExtensionContext } from "@/components/terminal/extensions";
import { highlightPattern, keywordHighlight } from "@/components/terminal/keywordHighlight";
import { useSettingsStore } from "@/store/useSettingsStore";
import type { AppSettings, HighlightRule } from "@/types";

/** A cell per character; CJK takes two, the second empty, as in xterm. */
function cellsOf(text: string) {
  const cells: { chars: string; width: number }[] = [];
  for (const ch of text) {
    if (/[　-鿿]/.test(ch)) cells.push({ chars: ch, width: 2 }, { chars: "", width: 0 });
    else cells.push({ chars: ch, width: 1 });
  }
  return cells;
}

/** A stand-in for xterm with the parts the extension uses: lines, markers, decorations, renders. */
function fakeTerminal(
  lines: string[],
  theme: Record<string, string> = { red: "#ff0000", blue: "#0000ff" },
  view: { rows?: number; baseY?: number; viewportY?: number } = {},
) {
  const rowsShown = view.rows ?? lines.length;
  const rows = lines.map(cellsOf);
  const decorations: (IDecorationOptions & { disposed: boolean })[] = [];
  let render: (e: { start: number; end: number }) => void = () => {};
  let bufferChange: () => void = () => {};
  let lineFeed: () => void = () => {};
  const refresh = vi.fn();
  const term = {
    rows: rowsShown,
    options: { theme: theme as Record<string, string>, allowProposedApi: false },
    buffer: {
      onBufferChange: (listener: () => void) => {
        bufferChange = listener;
        return { dispose: () => {} };
      },
      active: {
        viewportY: view.viewportY ?? 0,
        baseY: view.baseY ?? 0,
        // The cursor on the last line.
        cursorY: lines.length - 1 - (view.baseY ?? 0),
        getNullCell: () => {
          let current = { chars: "", width: 1 };
          return {
            set: (c: typeof current) => (current = c),
            getChars: () => current.chars,
            getWidth: () => current.width,
          };
        },
        getLine: (y: number) => {
          const row = rows[y];
          if (!row) return undefined;
          return {
            length: row.length,
            getCell: (x: number, cell: { set: (c: (typeof row)[number]) => void }) => {
              cell.set(row[x]);
              return cell;
            },
            translateToString: () => row.map((c) => c.chars).join("").trimEnd(),
          };
        },
      },
    },
    registerMarker: (offset: number) => {
      const active = term.buffer.active;
      const marker = {
        line: active.baseY + active.cursorY + offset,
        isDisposed: false,
        dispose: () => (marker.isDisposed = true),
      };
      return marker;
    },
    registerDecoration: (options: IDecorationOptions) => {
      const decoration = { ...options, disposed: false };
      decorations.push(decoration);
      return { dispose: () => (decoration.disposed = true) };
    },
    onRender: (listener: typeof render) => {
      render = listener;
      return { dispose: () => {} };
    },
    onLineFeed: (listener: () => void) => {
      lineFeed = listener;
      return { dispose: () => {} };
    },
    refresh,
  };
  return {
    term,
    decorations,
    live: () => decorations.filter((d) => !d.disposed),
    setLine: (y: number, text: string) => (rows[y] = cellsOf(text)),
    renderAll: () => render({ start: 0, end: rowsShown - 1 }),
    switchBuffer: () => bufferChange(),
    feed: (lines: number) => {
      for (let i = 0; i < lines; i++) lineFeed();
    },
    refresh,
  };
}

function mount(fake: ReturnType<typeof fakeTerminal>, settings: { current: Partial<AppSettings> }) {
  const ctx = {
    term: fake.term,
    sessionId: "s1",
    get settings() {
      return settings.current as AppSettings;
    },
  } as unknown as TerminalExtensionContext;
  return keywordHighlight.onCreate!(ctx) as () => void;
}

const rules = (...list: [string, HighlightRule["color"]][]): HighlightRule[] =>
  list.map(([word, color]) => ({ word, color }));

describe("keyword highlighting", () => {
  beforeEach(() => {
    useSettingsStore.setState({ settings: { ...useSettingsStore.getState().settings, highlight_rules: [] } });
  });

  it("colours whole words in the theme's colour, ignoring case, at their cells", () => {
    const fake = fakeTerminal(["日本 Error: x", "errors and terror", "a denied b"]);
    mount(fake, { current: { highlight_rules: rules(["error", "red"], ["denied", "blue"]) } });
    fake.renderAll(); // the first render picks up the rules and draws again
    fake.renderAll();
    const found = fake.live().map(({ marker, x, width, foregroundColor }) => [marker.line, x, width, foregroundColor]);
    // 日 and 本 take two cells each.
    expect(found).toEqual([
      [0, 5, 5, "#ff0000"],
      [2, 2, 6, "#0000ff"],
    ]);
  });

  it("lets a flood go by, and colours what it leaves on screen once it slows", () => {
    vi.useFakeTimers();
    const fake = fakeTerminal(["error", "ok"]);
    mount(fake, { current: { highlight_rules: rules(["error", "red"]) } });
    fake.renderAll();
    fake.renderAll();
    expect(fake.live()).toHaveLength(1);
    fake.feed(100);
    // At once, not at the next frame: each line fed would run the old markers.
    expect(fake.live()).toHaveLength(0);
    fake.renderAll();
    expect(fake.live()).toHaveLength(0);
    fake.refresh.mockImplementation(() => fake.renderAll());
    vi.advanceTimersByTime(100);
    expect(fake.live()).toHaveLength(1);
    vi.useRealTimers();
  });

  it("keeps the colours of what is scrolled back to while a flood goes by below", () => {
    const fake = fakeTerminal(["error", "ok", "ok"], undefined, { viewportY: 0, baseY: 1 });
    mount(fake, { current: { highlight_rules: rules(["error", "red"]) } });
    fake.renderAll();
    fake.renderAll();
    expect(fake.live()).toHaveLength(1);
    fake.feed(100);
    expect(fake.live()).toHaveLength(1);
    fake.renderAll();
    expect(fake.live()).toHaveLength(1);
  });

  it("looks again only at a line whose text changed", () => {
    const fake = fakeTerminal(["error", "ok"]);
    mount(fake, { current: { highlight_rules: rules(["error", "red"]) } });
    fake.renderAll();
    fake.renderAll();
    expect(fake.decorations).toHaveLength(1);
    // Registering a decoration draws its row again: that must not add another.
    fake.renderAll();
    expect(fake.decorations).toHaveLength(1);
    fake.setLine(0, "no problem");
    fake.renderAll();
    expect(fake.live()).toHaveLength(0);
  });

  it("matches a word with pattern characters as plain text", () => {
    const pattern = highlightPattern(rules(["a.b", "red"], ["(x+)+y", "red"]))!;
    const words = (text: string) => [...text.matchAll(pattern)].map((m) => m[0].slice(m[1].length));
    expect(words("axb (xxxx")).toEqual([]);
    expect(words("a.b and (x+)+y,a.b")).toEqual(["a.b", "(x+)+y", "a.b"]);
    expect(highlightPattern([])).toBeNull();
    // WebKit before Safari 16.4 throws on a lookbehind.
    expect(pattern.source).not.toContain("(?<");
  });

  it("finds words that touch each other", () => {
    const fake = fakeTerminal(["[ERROR][WARN] :):( [ERROR][ERROR]"]);
    mount(fake, { current: { highlight_rules: rules(["[ERROR]", "red"], ["[WARN]", "blue"], [":)", "red"], [":(", "red"]) } });
    fake.renderAll();
    fake.renderAll();
    expect(fake.live().map(({ x, width }) => [x, width])).toEqual([
      [0, 7],
      [7, 6],
      [14, 2],
      [16, 2],
      [19, 7],
      [26, 7],
    ]);
  });

  it("finds a word that is one emoji, at the start of a line too", () => {
    // Two UTF-16 units: the search must go on past both, or it finds the first for ever.
    const fake = fakeTerminal(["🔥 deploy failed", "x 🔥🔥 y", "🔥"]);
    mount(fake, { current: { highlight_rules: rules(["🔥", "red"]) } });
    fake.renderAll();
    fake.renderAll();
    expect(fake.live().map(({ marker, x, width }) => [marker.line, x, width])).toEqual([
      [0, 0, 1],
      [1, 2, 1],
      [1, 3, 1],
      [2, 0, 1],
    ]);
  });

  it("finds timestamps when asked, in their own colour", () => {
    const pattern = highlightPattern([], true)!;
    const found = (text: string) => [...text.matchAll(pattern)].map((m) => m[0].slice(m[1].length));
    expect(found("2026-12-07T10:15:00.123Z GET /")).toEqual(["2026-12-07T10:15:00.123Z"]);
    // An offset after a space is not part of it.
    expect(found("[2026-12-07 10:15:00,5 +01:00]")).toEqual(["2026-12-07 10:15:00,5"]);
    expect(found("at 2026-12-07T10:15:00+0100 ok")).toEqual(["2026-12-07T10:15:00+0100"]);
    expect(found("Dec  7 10:15:00 host sshd[1]: x")).toEqual(["Dec  7 10:15:00"]);
    expect(found("took 10:15:00.5 then 23:59:59")).toEqual(["10:15:00.5", "23:59:59"]);
    expect(found("on 2026-12-07.")).toEqual(["2026-12-07"]);
    // Not times: part of a longer number or word, a MAC address, a version.
    expect(found("id 12026-12-07 v1.2.3 x10:15:00 aa:12:34:56:78:9a 10:15")).toEqual([]);
    expect(highlightPattern([], false)).toBeNull();

    // The end of a MAC or IPv6 address is not a time either.
    const macs = fakeTerminal(["link/ether 00:1a:2b:12:34:56 fe80::12:34:56 00:11:22:33:44:55"]);
    mount(macs, { current: { highlight_rules: [], highlight_timestamps: true } });
    macs.renderAll();
    macs.renderAll();
    expect(macs.live()).toHaveLength(0);

    const fake = fakeTerminal(["error at 10:15:00"]);
    mount(fake, { current: { highlight_rules: rules(["error", "red"]), highlight_timestamps: true } });
    fake.renderAll();
    fake.renderAll();
    expect(fake.live().map(({ x, width, foregroundColor }) => [x, width, foregroundColor])).toEqual([
      [0, 5, "#ff0000"],
      [9, 8, "#0000ff"],
    ]);
  });

  it("keeps a long line of digits and colons quick", () => {
    const pattern = highlightPattern(rules(["error", "red"]), true)!;
    const lines = ["9".repeat(5000), "12:".repeat(2000), "2026-12-07T".repeat(500), "10:15:00.".repeat(600)];
    const started = performance.now();
    for (const line of lines) [...line.matchAll(pattern)];
    expect(performance.now() - started).toBeLessThan(200);
  });

  it("counts a combining mark as part of the word", () => {
    // `cafe` + U+0301 is café, decomposed.
    const fake = fakeTerminal(["cafe\u0301 cafe"]);
    mount(fake, { current: { highlight_rules: rules(["cafe", "red"]) } });
    fake.renderAll();
    fake.renderAll();
    expect(fake.live().map(({ x, width }) => [x, width])).toEqual([[6, 4]]);
  });

  it("puts highlights on the right line below scrollback, and keeps only the rows on screen", () => {
    // Ten lines, five on screen, scrolled back by two: rows show lines 3-7.
    const lines = ["error 0", "x", "x", "error 3", "x", "x", "error 6", "x", "x", "x"];
    const fake = fakeTerminal(lines, undefined, { rows: 5, baseY: 5, viewportY: 3 });
    mount(fake, { current: { highlight_rules: rules(["error", "red"]) } });
    fake.renderAll();
    fake.renderAll();
    expect(fake.live().map((d) => d.marker.line)).toEqual([3, 6]);

    // Scrolled to the bottom: line 3 left the screen and lets go of its marker.
    fake.term.buffer.active.viewportY = 5;
    fake.renderAll();
    expect(fake.live().map((d) => d.marker.line)).toEqual([6]);
  });

  it("starts over in the new colours when the theme changes", () => {
    const fake = fakeTerminal(["error"]);
    mount(fake, { current: { highlight_rules: rules(["error", "red"]) } });
    fake.renderAll();
    fake.renderAll();
    fake.term.options.theme = { red: "#aa0000" };
    fake.renderAll();
    expect(fake.live()).toHaveLength(0);
    fake.renderAll();
    expect(fake.live().map((d) => d.foregroundColor)).toEqual(["#aa0000"]);
  });

  it("follows a rule saved while no output arrives, and drops highlights on a buffer switch", async () => {
    const fake = fakeTerminal(["warning here"]);
    const settings = { current: { highlight_rules: [] as HighlightRule[] } };
    const unmount = mount(fake, settings);
    fake.renderAll();
    expect(fake.live()).toHaveLength(0);

    const saved = rules(["warning", "red"]);
    settings.current = { highlight_rules: saved };
    useSettingsStore.setState({ settings: { ...useSettingsStore.getState().settings, highlight_rules: saved } });
    expect(fake.refresh).not.toHaveBeenCalled();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(fake.refresh).toHaveBeenCalledWith(0, 0);
    fake.renderAll();
    expect(fake.live()).toHaveLength(1);

    fake.switchBuffer();
    expect(fake.live()).toHaveLength(0);
    fake.renderAll();
    expect(fake.live()).toHaveLength(1);
    unmount();
    expect(fake.live()).toHaveLength(0);
  });
});
