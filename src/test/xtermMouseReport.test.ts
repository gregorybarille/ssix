import { describe, expect, it } from "vitest";
import { Terminal } from "@xterm/xterm";

/**
 * What `Terminal.tsx` relies on: xterm sends a mouse report in the classic
 * encoding through `onBinary`, one char per byte, and nothing through `onData`.
 * A terminal with no `onBinary` listener drops every click in a program that
 * asked for the mouse (`CSI ? 1000 h`) but not for SGR reports (`CSI ? 1006 h`).
 */
describe("xterm's classic mouse report", () => {
  const click = async (modes: string) => {
    const term = new Terminal({ cols: 200, rows: 50 });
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
});
