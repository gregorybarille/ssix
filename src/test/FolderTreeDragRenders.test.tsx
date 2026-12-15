import { describe, it, expect, vi, beforeEach } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { FolderTree } from "@/components/connections/FolderTree";
import type { Connection } from "@/types";
import { withPointerCoordinates } from "./pointerEvents";

// The list asks for each row's props on every render of the code that maps the rows.
const rows = vi.hoisted(() => ({ props: 0 }));
const wrapped = vi.hoisted(() => new WeakMap<object, (index: number) => unknown>());
vi.mock("@/hooks/useRovingFocus", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/hooks/useRovingFocus")>();
  return {
    ...actual,
    useRovingFocus: (options: Parameters<typeof actual.useRovingFocus>[0]) => {
      const roving = actual.useRovingFocus(options);
      // One counting wrapper per real function, so its identity holds as the real one's does.
      let counted = wrapped.get(roving.getItemProps);
      if (!counted) {
        const real = roving.getItemProps;
        counted = (index: number) => {
          rows.props += 1;
          return real(index);
        };
        wrapped.set(real, counted);
      }
      return { ...roving, getItemProps: counted };
    },
  };
});

const connections: Connection[] = Array.from({ length: 50 }, (_, i) => ({
  id: String(i),
  name: `host-${i}`,
  host: "h",
  port: 22,
  type: "direct",
  folder: i % 2 ? "odd" : "even",
}));

describe("FolderTree while dragging", () => {
  withPointerCoordinates();
  beforeEach(() => {
    document.elementFromPoint = () => null;
  });

  it("does not map the rows again as the drag label follows the pointer", () => {
    render(<FolderTree connections={connections} credentials={[]} query="" onEdit={() => {}} onDelete={() => {}} onClone={() => {}} onConnect={() => {}} />);
    const row = document.querySelector<HTMLElement>('[data-testid^="connection-row-"]')!;
    fireEvent.pointerDown(row, { button: 0, clientX: 0, clientY: 0 });
    fireEvent.pointerMove(window, { clientX: 40, clientY: 40, buttons: 1 });
    expect(screen.getByTestId("folder-drag-chip")).toBeInTheDocument();
    rows.props = 0;
    for (let x = 50; x < 150; x += 10) {
      fireEvent.pointerMove(window, { clientX: x, clientY: 40, buttons: 1 });
    }
    expect(rows.props).toBe(0);
    fireEvent.pointerUp(window, { clientX: 150, clientY: 40 });
  });
});
