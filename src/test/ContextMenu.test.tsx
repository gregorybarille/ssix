import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, it, expect, vi, beforeEach } from "vitest";
import { ContextMenu, useContextMenu } from "@/components/common/ContextMenu";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { renderInPanel } from "./panel";

const baseItems = [
  { label: "Connect", onClick: vi.fn() },
  { label: "Edit", onClick: vi.fn() },
  { separator: true } as const,
  { label: "Delete", onClick: vi.fn(), destructive: true },
];

describe("ContextMenu (generic primitive)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("closes on Escape and leaves the side panel open", async () => {
    const onOpenChange = vi.fn();
    const onClose = vi.fn();
    renderInPanel(
      <>
        <Dialog open onOpenChange={onOpenChange}>
          <DialogContent>
            <DialogTitle>Beside the list</DialogTitle>
            <DialogDescription>A form with unsaved changes, perhaps.</DialogDescription>
          </DialogContent>
        </Dialog>
        <ContextMenu position={{ x: 0, y: 0 }} items={baseItems} onClose={onClose} />
      </>,
    );
    const item = screen.getByRole("menuitem", { name: "Connect" });
    await waitFor(() => expect(item).toHaveFocus());

    fireEvent.keyDown(item, { key: "Escape" });

    expect(onClose).toHaveBeenCalled();
    expect(onOpenChange).not.toHaveBeenCalled();
  });

  describe("near the corner of the window", () => {
    beforeEach(() => {
      vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(180);
      vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(100);
    });

    afterEach(() => {
      vi.restoreAllMocks();
    });

    it("opens where it stays, rather than jumping at the first hover", () => {
      render(
        <ContextMenu
          position={{ x: window.innerWidth - 10, y: window.innerHeight - 10 }}
          onClose={vi.fn()}
          items={baseItems}
        />,
      );
      const inside = {
        left: `${window.innerWidth - 180 - 8}px`,
        top: `${window.innerHeight - 100 - 8}px`,
      };
      const menu = screen.getByRole("menu");
      expect(menu).toHaveStyle(inside);

      fireEvent.mouseEnter(screen.getByRole("menuitem", { name: "Delete" }));
      expect(menu).toHaveStyle(inside);
    });
  });

  it("renders all enabled items as menuitems and skips separators", () => {
    render(
      <ContextMenu position={{ x: 10, y: 10 }} onClose={vi.fn()} items={baseItems} />,
    );
    expect(screen.getAllByRole("menuitem")).toHaveLength(3);
    expect(screen.getByRole("separator")).toBeInTheDocument();
  });

  it("invokes the item's onClick and closes when clicked", async () => {
    const onClose = vi.fn();
    const onConnect = vi.fn();
    render(
      <ContextMenu
        position={{ x: 10, y: 10 }}
        onClose={onClose}
        items={[{ label: "Connect", onClick: onConnect }]}
      />,
    );
    fireEvent.click(screen.getByRole("menuitem", { name: "Connect" }));
    expect(onClose).toHaveBeenCalledOnce();
    await waitFor(() => expect(onConnect).toHaveBeenCalledOnce());
  });

  it("closes on Escape", () => {
    const onClose = vi.fn();
    render(
      <ContextMenu position={{ x: 10, y: 10 }} onClose={onClose} items={baseItems} />,
    );
    fireEvent.keyDown(document, { key: "Escape" });
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("closes on Tab instead of letting focus leave it open", async () => {
    const onClose = vi.fn();
    render(<ContextMenu position={{ x: 10, y: 10 }} onClose={onClose} items={baseItems} />);
    const item = screen.getByRole("menuitem", { name: "Connect" });
    await waitFor(() => expect(item).toHaveFocus());
    const notPrevented = fireEvent.keyDown(item, { key: "Tab" });
    expect(onClose).toHaveBeenCalledOnce();
    expect(notPrevented).toBe(false);
  });

  it("closes on outside click", () => {
    const onClose = vi.fn();
    render(
      <div>
        <ContextMenu position={{ x: 10, y: 10 }} onClose={onClose} items={baseItems} />
        <button data-testid="outside">outside</button>
      </div>,
    );
    fireEvent.mouseDown(screen.getByTestId("outside"));
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("moves focus with ArrowDown / ArrowUp and skips disabled items", async () => {
    const user = userEvent.setup();
    const items = [
      { label: "Connect", onClick: vi.fn() },
      { label: "Edit", onClick: vi.fn(), disabled: true },
      { label: "Delete", onClick: vi.fn() },
    ];
    render(
      <ContextMenu position={{ x: 10, y: 10 }} onClose={vi.fn()} items={items} />,
    );
    // First enabled item should be focused on mount.
    await waitFor(() =>
      expect(screen.getByRole("menuitem", { name: "Connect" })).toHaveFocus(),
    );
    await user.keyboard("{ArrowDown}");
    // Edit is disabled — focus jumps over it to Delete.
    expect(screen.getByRole("menuitem", { name: "Delete" })).toHaveFocus();
    await user.keyboard("{ArrowDown}");
    // Wraps back to Connect.
    expect(screen.getByRole("menuitem", { name: "Connect" })).toHaveFocus();
  });

  it("renders destructive items with the destructive color class", () => {
    render(
      <ContextMenu
        position={{ x: 10, y: 10 }}
        onClose={vi.fn()}
        items={[{ label: "Delete", onClick: vi.fn(), destructive: true }]}
      />,
    );
    expect(screen.getByRole("menuitem", { name: "Delete" })).toHaveClass(
      "text-destructive",
    );
  });

  it("leaves out what cannot be done as it opens, with the separators around it", () => {
    const at = { x: 10, y: 10 };
    const items = (edit: boolean, remove: boolean) => [
      { label: "Connect", onClick: vi.fn(), disabled: true },
      { separator: true } as const,
      { label: "Edit", onClick: vi.fn(), disabled: edit },
      { separator: true } as const,
      { label: "Delete", onClick: vi.fn(), disabled: remove },
    ];
    const { rerender } = render(<ContextMenu position={at} onClose={vi.fn()} items={items(false, true)} />);
    expect(screen.getAllByRole("menuitem").map((item) => item.textContent)).toEqual(["Edit"]);
    expect(screen.queryByRole("separator")).toBeNull();
    // While it is open nothing moves: what stops being possible turns gray.
    rerender(<ContextMenu position={at} onClose={vi.fn()} items={items(true, false)} />);
    expect(screen.getAllByRole("menuitem").map((item) => item.textContent)).toEqual(["Edit"]);
    expect(screen.getByRole("menuitem", { name: "Edit" })).toBeDisabled();
  });

  it("closes rather than show an empty box", () => {
    const onClose = vi.fn();
    render(<ContextMenu position={{ x: 1, y: 1 }} onClose={onClose} items={[{ label: "Edit", onClick: vi.fn(), disabled: true }]} />);
    expect(screen.queryByRole("menu")).toBeNull();
    expect(onClose).toHaveBeenCalled();
  });

  it("grays it instead in a button's menu, where a click does nothing", () => {
    const onClick = vi.fn();
    render(
      <ContextMenu
        position={{ x: 10, y: 10 }}
        onClose={vi.fn()}
        items={[{ label: "Edit", onClick, disabled: true }]}
        grayUnavailable
      />,
    );
    fireEvent.click(screen.getByRole("menuitem", { name: "Edit" }));
    expect(onClick).not.toHaveBeenCalled();
  });
});

describe("useContextMenu", () => {
  function Harness() {
    const ctx = useContextMenu();
    return (
      <>
        <button
          data-testid="trigger"
          onContextMenu={ctx.open}
          onKeyDown={ctx.onKeyDown}
        >
          right-click me
        </button>
        {ctx.state && (
          <ContextMenu
            position={ctx.state}
            onClose={ctx.close}
            items={[{ label: "Hello", onClick: vi.fn() }]}
          />
        )}
      </>
    );
  }

  it("opens on contextmenu and closes via Escape", () => {
    render(<Harness />);
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    fireEvent.contextMenu(screen.getByTestId("trigger"), {
      clientX: 50,
      clientY: 60,
    });
    expect(screen.getByRole("menu")).toBeInTheDocument();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
  });

  it("opens via Shift+F10 anchored to the trigger element (WCAG 2.1.1)", async () => {
    render(<Harness />);
    const trigger = screen.getByTestId("trigger");
    trigger.focus();
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    fireEvent.keyDown(trigger, { key: "F10", shiftKey: true });
    expect(await screen.findByRole("menu")).toBeInTheDocument();
  });

  it("opens via the dedicated ContextMenu key", async () => {
    render(<Harness />);
    const trigger = screen.getByTestId("trigger");
    trigger.focus();
    fireEvent.keyDown(trigger, { key: "ContextMenu" });
    expect(await screen.findByRole("menu")).toBeInTheDocument();
  });

  it("ignores plain F10 (no Shift) so menubar shortcuts pass through", () => {
    render(<Harness />);
    const trigger = screen.getByTestId("trigger");
    trigger.focus();
    fireEvent.keyDown(trigger, { key: "F10" });
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
  });

  it("returns focus to the opening trigger when the menu closes", async () => {
    render(<Harness />);
    const trigger = screen.getByTestId("trigger");
    trigger.focus();
    expect(document.activeElement).toBe(trigger);
    fireEvent.keyDown(trigger, { key: "F10", shiftKey: true });
    expect(await screen.findByRole("menu")).toBeInTheDocument();
    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() => {
      expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    });
    await waitFor(() => {
      expect(document.activeElement).toBe(trigger);
    });
  });
});
