import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import type { Terminal as XTerm } from "@xterm/xterm";
import { useTerminalMenu } from "@/components/terminal/TerminalMenu";
import { registerTerminal, unregisterTerminal } from "@/services/terminalRegistry";

const copyLast = vi.fn();
vi.mock("@/services/copyLastOutput", () => ({ copyLast: (...args: unknown[]) => copyLast(...args) }));
vi.mock("@/services/saveTerminalOutput", () => ({ saveTerminalOutput: vi.fn() }));

function Pane({ live = true }: { live?: boolean }) {
  const menu = useTerminalMenu();
  const pane = { sessionId: "s1", name: "web", live };
  return (
    <div onContextMenu={(e) => menu.onContextMenu(e, pane)} onKeyDown={(e) => menu.onKeyDown(e, pane)}>
      <div data-testid="header">web</div>
      <div className="xterm">
        <textarea data-testid="input" />
      </div>
      {menu.menu}
    </div>
  );
}

describe("the terminal's menu", () => {
  let selection = "";
  const writeText = vi.fn(async () => {});
  const readText = vi.fn(async () => "pasted");
  const clearSelection = vi.fn(() => {
    selection = "";
  });

  beforeEach(() => {
    selection = "";
    vi.clearAllMocks();
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText, readText } });
    registerTerminal("s1", {
      hasSelection: () => selection !== "",
      getSelection: () => selection,
      clearSelection,
      textarea: document.createElement("textarea"),
      focus: () => {},
    } as unknown as XTerm);
  });
  afterEach(() => unregisterTerminal("s1"));

  it("opens on a right-click in the terminal with the clipboard and what it holds", () => {
    render(<Pane />);
    fireEvent.contextMenu(screen.getByTestId("input"));
    const items = screen.getAllByRole("menuitem").map((item) => item.textContent);
    // Nothing selected: Copy is left out, as anything that cannot be done now.
    expect(items).toEqual(["Paste", "Select all", "Copy last output", "Copy last command", "Save output…"]);
  });

  it("offers no Paste on a shell that ended", () => {
    render(<Pane live={false} />);
    fireEvent.contextMenu(screen.getByTestId("input"));
    expect(screen.queryByRole("menuitem", { name: "Paste" })).toBeNull();
  });

  it("copies the selection, and clears it", async () => {
    selection = "uptime";
    render(<Pane />);
    fireEvent.contextMenu(screen.getByTestId("input"));
    fireEvent.click(screen.getByRole("menuitem", { name: "Copy" }));
    await vi.waitFor(() => expect(writeText).toHaveBeenCalledWith("uptime"));
    expect(clearSelection).toHaveBeenCalled();
  });

  it("pastes into the pane right-clicked, the way of every paste", async () => {
    const pasted = vi.fn();
    window.addEventListener("ssix:terminal-paste", pasted);
    render(<Pane />);
    fireEvent.contextMenu(screen.getByTestId("input"));
    fireEvent.click(screen.getByRole("menuitem", { name: "Paste" }));
    await vi.waitFor(() => expect(pasted).toHaveBeenCalledTimes(1));
    expect((pasted.mock.calls[0][0] as CustomEvent).detail).toEqual({ text: "pasted", sessionId: "s1" });
    window.removeEventListener("ssix:terminal-paste", pasted);
  });

  it("copies the last output of that pane", async () => {
    render(<Pane />);
    fireEvent.contextMenu(screen.getByTestId("input"));
    fireEvent.click(screen.getByRole("menuitem", { name: "Copy last output" }));
    await vi.waitFor(() => expect(copyLast).toHaveBeenCalledWith("output", "s1"));
  });

  it("opens from the menu key, and not from a pane's header", () => {
    render(<Pane />);
    fireEvent.contextMenu(screen.getByTestId("header"));
    expect(screen.queryByRole("menu")).toBeNull();
    fireEvent.keyDown(screen.getByTestId("input"), { key: "ContextMenu" });
    expect(screen.getByRole("menu")).toBeTruthy();
  });
});
