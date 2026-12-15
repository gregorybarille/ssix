import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Terminal as XTerm } from "@xterm/xterm";

vi.mock("@/lib/tauri", () => ({ invoke: vi.fn() }));
vi.mock("@/lib/dialog", () => ({ pickSavePath: vi.fn() }));

import { invoke } from "@/lib/tauri";
import { pickSavePath } from "@/lib/dialog";
import {
  outputLines,
  registerTerminal,
  selectAllIn,
  terminalOutput,
  unregisterTerminal,
  type BufferLike,
} from "@/services/terminalRegistry";
import { outputFileName, saveTerminalOutput } from "@/services/saveTerminalOutput";
import { useDialogsStore } from "@/store/useDialogsStore";

/**
 * Rows as the terminal holds them, one character a cell. `wrapped` marks a row
 * that goes on from the one above; `wide` one that starts with a wide character;
 * `emptyEnd` one whose last cell holds nothing (read as a space).
 */
function buffer(rows: { text: string; wrapped?: boolean; wide?: boolean; emptyEnd?: boolean }[]): BufferLike {
  return {
    length: rows.length,
    getLine: (y) => {
      const row = rows[y];
      if (!row) return undefined;
      const last = row.text.length - 1;
      return {
        isWrapped: !!row.wrapped,
        length: row.text.length,
        translateToString: (trim?: boolean) => (trim ? row.text.replace(/\s+$/, "") : row.text),
        getCell: (x) => ({
          getChars: () => (x === last && row.emptyEnd ? "" : (row.text[x] ?? "")),
          getWidth: () => (x === 0 && row.wide ? 2 : 1),
        }),
      };
    },
  };
}

function fakeTerm(normal: BufferLike, active: BufferLike = normal) {
  return {
    buffer: { normal, active },
    selectAll: vi.fn(),
    focus: vi.fn(),
  } as unknown as XTerm & { selectAll: ReturnType<typeof vi.fn>; focus: ReturnType<typeof vi.fn> };
}

describe("outputLines", () => {
  it("joins a line the window wrapped, keeping the space where it was cut", () => {
    const lines = outputLines(
      buffer([{ text: "$ echo hello " }, { text: "world   ", wrapped: true }, { text: "done  " }]),
    );
    expect(lines).toEqual(["$ echo hello world", "done"]);
  });

  it("leaves out the empty column a wide character skipped as it wrapped", () => {
    const lines = outputLines(
      buffer([
        { text: "漢字 ", emptyEnd: true },
        { text: "漢", wrapped: true, wide: true },
      ]),
    );
    expect(lines).toEqual(["漢字漢"]);
    // A real space at the cut stays.
    expect(outputLines(buffer([{ text: "ab " }, { text: "漢", wrapped: true, wide: true }]))).toEqual(["ab 漢"]);
  });

  it("drops the blank rows at the end, not the blank lines between", () => {
    expect(outputLines(buffer([{ text: "a" }, { text: "" }, { text: "b" }, { text: "   " }, { text: "" }]))).toEqual([
      "a",
      "",
      "b",
    ]);
    expect(outputLines(buffer([{ text: "" }, { text: "  " }]))).toEqual([]);
  });
});

describe("terminalOutput and selectAllIn", () => {
  afterEach(() => unregisterTerminal("s1"));

  it("read the shell's own buffer, also under a full-screen program", () => {
    const vim = buffer([{ text: "~ vim screen" }]);
    registerTerminal("s1", fakeTerm(buffer([{ text: "$ ls" }, { text: "a  b" }]), vim));
    expect(terminalOutput("s1")).toBe("$ ls\na  b\n");
    expect(terminalOutput("unknown")).toBeNull();
  });

  it("select everything and give the terminal the keyboard", () => {
    const term = fakeTerm(buffer([]));
    registerTerminal("s1", term);
    expect(selectAllIn("s1")).toBe(true);
    expect(term.selectAll).toHaveBeenCalled();
    expect(term.focus).toHaveBeenCalled();
    expect(selectAllIn("unknown")).toBe(false);
  });
});

describe("saveTerminalOutput", () => {
  beforeEach(() => {
    vi.mocked(invoke).mockReset();
    vi.mocked(pickSavePath).mockReset();
    useDialogsStore.getState().setScreenshotToast(null);
    registerTerminal("s1", fakeTerm(buffer([{ text: "$ uptime" }, { text: "up 7 min" }])));
  });
  afterEach(() => unregisterTerminal("s1"));

  it("names the file after the connection and the time", () => {
    expect(outputFileName("web 01/prod", new Date(2026, 11, 15, 9, 42))).toBe("web-01-prod-2026-12-15-0942.txt");
    expect(outputFileName("///", new Date(2026, 0, 2, 3, 4))).toBe("terminal-2026-01-02-0304.txt");
  });

  it("writes the text where the user chose, and says where", async () => {
    vi.mocked(pickSavePath).mockResolvedValue("/home/me/out.txt");
    vi.mocked(invoke).mockResolvedValue(undefined);
    await saveTerminalOutput("s1", "web");
    expect(vi.mocked(pickSavePath).mock.calls[0][0]?.defaultPath).toMatch(/^web-\d{4}-\d{2}-\d{2}-\d{4}\.txt$/);
    expect(invoke).toHaveBeenCalledWith("save_terminal_output", {
      path: "/home/me/out.txt",
      text: "$ uptime\nup 7 min\n",
    });
    expect(useDialogsStore.getState().screenshotToast).toEqual({
      kind: "success",
      message: "Output saved to /home/me/out.txt",
    });
  });

  it("does nothing when the dialog is cancelled", async () => {
    vi.mocked(pickSavePath).mockResolvedValue(null);
    await saveTerminalOutput("s1", "web");
    expect(invoke).not.toHaveBeenCalled();
    expect(useDialogsStore.getState().screenshotToast).toBeNull();
  });

  it("shows why a save failed", async () => {
    vi.mocked(pickSavePath).mockResolvedValue("/read-only/out.txt");
    vi.mocked(invoke).mockRejectedValue("Could not save the output: permission denied");
    await saveTerminalOutput("s1", "web");
    expect(useDialogsStore.getState().screenshotToast).toEqual({
      kind: "error",
      message: "Could not save the output: permission denied",
    });
  });
});
