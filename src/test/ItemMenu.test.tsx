import { describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { useItemMenu } from "@/components/common/ItemMenu";
import { useDialogsStore } from "@/store/useDialogsStore";

type Item = { id: string; name: string };

function List({ items, onEdit }: { items: Item[]; onEdit: (item: Item) => void }) {
  const menu = useItemMenu<Item>(
    (item) => [{ label: "Edit…", onClick: () => onEdit(item), testId: `edit-${item.id}` }],
    { keyOf: (item) => item.id, moreTestId: (item) => `more-${item.id}` },
  );
  return (
    <ul>
      {items.map((item) => (
        <li key={item.id} data-testid={`row-${item.id}`} {...menu.rowProps(item)}>
          <button type="button">{item.name}</button>
          {menu.moreButton(item)}
        </li>
      ))}
      {menu.menu}
    </ul>
  );
}

const items = [
  { id: "a", name: "alpha" },
  { id: "b", name: "beta" },
];

describe("useItemMenu", () => {
  it("opens one menu from ⋯, a right-click or Shift+F10 on the row, and runs its item", async () => {
    const onEdit = vi.fn();
    render(<List items={items} onEdit={onEdit} />);
    fireEvent.click(screen.getByTestId("more-a"));
    expect(screen.getByRole("menu", { name: "Actions for alpha" })).toBeInTheDocument();
    expect(screen.getByTestId("more-a")).toHaveAttribute("aria-expanded", "true");
    fireEvent.click(screen.getByTestId("edit-a"));
    await act(() => Promise.resolve());
    expect(onEdit).toHaveBeenCalledWith(items[0]);

    fireEvent.contextMenu(screen.getByTestId("row-b"));
    expect(screen.getByRole("menu", { name: "Actions for beta" })).toBeInTheDocument();
    fireEvent.keyDown(document, { key: "Escape" });

    const label = screen.getByRole("button", { name: "alpha" });
    fireEvent.keyDown(label, { key: "F10", shiftKey: true });
    expect(screen.getByRole("menu", { name: "Actions for alpha" })).toBeInTheDocument();
  });

  it("closes on a second press of its ⋯, also when the list was given new copies", () => {
    const { rerender } = render(<List items={items} onEdit={vi.fn()} />);
    const more = screen.getByTestId("more-a");
    fireEvent.mouseDown(more);
    fireEvent.click(more, { detail: 1 });
    rerender(<List items={items.map((item) => ({ ...item }))} onEdit={vi.fn()} />);
    expect(screen.getByTestId("more-a")).toHaveAttribute("aria-expanded", "true");
    fireEvent.mouseDown(screen.getByTestId("more-a"));
    // The press outside closes it, as a real one does; its click must not open it again.
    fireEvent.keyDown(document, { key: "Escape" });
    fireEvent.click(screen.getByTestId("more-a"), { detail: 1 });
    expect(screen.queryByRole("menu")).toBeNull();
  });
});

describe("openNewConnection", () => {
  it("starts on the kind asked for and goes back where it came from; direct by default", () => {
    useDialogsStore.getState().openNewConnection("forwards", "port_forward");
    expect(useDialogsStore.getState()).toMatchObject({
      connFormOpen: true,
      newConnType: "port_forward",
      connFormFrom: "forwards",
    });
    useDialogsStore.getState().setConnFormOpen(false);
    useDialogsStore.getState().openNewConnection();
    expect(useDialogsStore.getState()).toMatchObject({ newConnType: "direct", connFormFrom: null });
    useDialogsStore.getState().setConnFormOpen(false);
  });
});
