import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { useNoBrowserMenu } from "@/hooks/useNoBrowserMenu";

function Window() {
  const menu = useNoBrowserMenu();
  return (
    <>
      <p data-testid="text">Permission denied (publickey)</p>
      <div data-testid="item" onContextMenu={(e) => (e.preventDefault(), e.stopPropagation())}>
        an item with a menu of its own
      </div>
      <div data-testid="handled" onContextMenu={(e) => e.preventDefault()}>
        one that only prevents the default
      </div>
      <div className="xterm">
        <span data-testid="terminal">a terminal</span>
      </div>
      <input data-testid="field" defaultValue="typed" />
      <div aria-modal="true">
        <span data-testid="modal">a question</span>
      </div>
      {menu}
    </>
  );
}

const select = (testId: string) => window.getSelection()!.selectAllChildren(screen.getByTestId(testId));
const rightClick = (testId: string, { pressSelects }: { pressSelects?: string } = {}) => {
  const target = screen.getByTestId(testId);
  target.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 2 }));
  if (pressSelects) select(pressSelects);
  const event = new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 10, clientY: 10 });
  act(() => void target.dispatchEvent(event));
  return event;
};

describe("the menu of selected text", () => {
  const writeText = vi.fn();
  beforeEach(() => {
    writeText.mockReset().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    window.getSelection()!.removeAllRanges();
  });

  it("copies the text selected, on a right-click no item took", async () => {
    render(<Window />);
    select("text");
    expect(rightClick("text").defaultPrevented).toBe(true);
    expect(screen.getAllByRole("menuitem").map((item) => item.textContent)).toEqual(["Copy"]);
    fireEvent.click(screen.getByTestId("selection-menu-copy"));
    await act(() => Promise.resolve());
    expect(writeText).toHaveBeenCalledExactlyOnceWith("Permission denied (publickey)");
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("shows nothing with no text selected, and no browser menu either", () => {
    render(<Window />);
    expect(rightClick("text").defaultPrevented).toBe(true);
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("never shows where an item has its own menu, or a terminal", () => {
    render(<Window />);
    select("text");
    for (const testId of ["item", "handled", "terminal", "modal"]) {
      rightClick(testId);
      expect(screen.queryByRole("menu")).toBeNull();
    }
    // Text selected inside a terminal is its own menu's.
    select("terminal");
    rightClick("text");
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("shows nothing when the right-click itself selected a word, as WebKit does on macOS", () => {
    render(<Window />);
    rightClick("text", { pressSelects: "text" });
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("leaves a field the browser's own menu, for its spelling and Paste", () => {
    render(<Window />);
    select("text");
    expect(rightClick("field").defaultPrevented).toBe(false);
    expect(screen.queryByRole("menu")).toBeNull();
  });
});
