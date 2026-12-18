import { describe, expect, it } from "vitest";
import { Terminal } from "@xterm/xterm";
import { serializeTerminal } from "@/services/windowMove";

/**
 * What `Terminal.tsx` relies on: xterm sends a mouse report in the classic
 * encoding through `onBinary`, one char per byte, and nothing through `onData`.
 * A terminal with no `onBinary` listener drops every click in a program that
 * asked for the mouse (`CSI ? 1000 h`) but not for SGR reports (`CSI ? 1006 h`).
 */
describe("xterm's classic mouse report", () => {
  const click = async (modes: string, term = new Terminal({ cols: 200, rows: 50 })) => {
    const data: string[] = [];
    const binary: string[] = [];
    term.onData((sent) => data.push(sent));
    term.onBinary((sent) => binary.push(sent));
    await new Promise<void>((done) => term.write(modes, done));
    // xterm has no public way to make a mouse event without a rendered screen.
    const core = (term as unknown as { _core: { coreMouseService: { triggerMouseEvent(e: object): boolean } } })._core;
    // A left button press at column 150, row 4 (counted from 0 here).
    core.coreMouseService.triggerMouseEvent({ col: 149, row: 3, x: 0, y: 0, button: 0, action: 1, ctrl: false, alt: false, shift: false });
    term.dispose();
    return { data, binary };
  };

  it("comes through onBinary, a byte per char, also above 127", async () => {
    const { data, binary } = await click("\x1b[?1000h");
    expect(data).toEqual([]);
    // ESC [ M, then button, column and row each plus 32: column 150 is byte 182.
    expect(binary).toEqual(["\x1b[M \xb6$"]);
  });

  it("comes through onData once the program asks for SGR reports", async () => {
    const { data, binary } = await click("\x1b[?1000h\x1b[?1006h");
    expect(binary).toEqual([]);
    expect(data).toEqual(["\x1b[<0;150;4M"]);
  });

  it("keeps its SGR form, and a hidden cursor, in a terminal moved to another window", async () => {
    // What tmux with the mouse on, htop or mc ask for.
    const source = new Terminal({ cols: 200, rows: 50, allowProposedApi: true });
    await new Promise<void>((done) => source.write("top\x1b[?1000h\x1b[?1006h\x1b[?25l", done));
    const moved = await serializeTerminal(source);
    source.dispose();

    const target = new Terminal({ cols: 200, rows: 50 });
    const hidden = () =>
      (target as unknown as { _core: { coreService: { isCursorHidden: boolean } } })._core.coreService.isCursorHidden;
    const { data, binary } = await click(moved, target);
    expect(binary).toEqual([]);
    expect(data).toEqual(["\x1b[<0;150;4M"]);
    expect(hidden()).toBe(true);
  });
});

describe("a terminal moved to another window", () => {
  const core = (term: Terminal) =>
    (term as unknown as { _core: { buffer: { scrollTop: number; scrollBottom: number; x: number; y: number } } })._core.buffer;
  const moved = async (output: string) => {
    const source = new Terminal({ cols: 80, rows: 24, allowProposedApi: true });
    await new Promise<void>((done) => source.write(output, done));
    const data = await serializeTerminal(source);
    source.dispose();
    const target = new Terminal({ cols: 80, rows: 24, allowProposedApi: true });
    await new Promise<void>((done) => target.write(data, done));
    return core(target);
  };

  it("keeps the scroll region a program set, and the cursor where it was", async () => {
    // A status line kept at the top and the bottom, as irssi or mutt do; the cursor in the middle.
    const buffer = await moved("top\x1b[2;23r\x1b[10;5Hhere");
    expect([buffer.scrollTop, buffer.scrollBottom]).toEqual([1, 22]);
    expect([buffer.x, buffer.y]).toEqual([8, 9]);
  });

  it("keeps the cursor in origin mode too", async () => {
    const buffer = await moved("\x1b[5;20r\x1b[?6h\x1b[3;7H");
    expect([buffer.scrollTop, buffer.scrollBottom]).toEqual([4, 19]);
    expect([buffer.x, buffer.y]).toEqual([6, 6]);
  });

  it("sets no region where the program set none", async () => {
    const buffer = await moved("a\r\nb");
    expect([buffer.scrollTop, buffer.scrollBottom]).toEqual([0, 23]);
    expect([buffer.x, buffer.y]).toEqual([1, 1]);
  });
});
