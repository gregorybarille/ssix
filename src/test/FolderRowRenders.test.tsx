import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { FolderTree } from "@/components/connections/FolderTree";
import type { Connection } from "@/types";

// Each row draws one chevron, and with every folder collapsed only folder rows show.
const rowRenders = vi.hoisted(() => ({ count: 0 }));
vi.mock("lucide-react", async (importOriginal) => {
  const icons = await importOriginal<typeof import("lucide-react")>();
  const Chevron = icons.ChevronRight;
  return {
    ...icons,
    ChevronRight: (props: React.ComponentProps<typeof Chevron>) => {
      rowRenders.count += 1;
      return <Chevron {...props} />;
    },
  };
});

const connections = Array.from({ length: 50 }, (_, i) => ({
  id: `c${i}`,
  name: `host-${i}`,
  host: "h",
  port: 22,
  type: "direct",
  folder: `f${i}`,
})) as Connection[];

const handlers = {
  onEdit: () => {},
  onDelete: () => {},
  onClone: () => {},
  onConnect: () => {},
};

const folder = (i: number) =>
  document.querySelector<HTMLElement>(`[data-testid="folder-row"][data-name="f${i}"]`)!;

describe("folder rows re-render only when they change", () => {
  beforeEach(() => {
    localStorage.setItem(
      "ssix.folders.collapsed",
      JSON.stringify(connections.map((c) => c.folder)),
    );
    render(<FolderTree connections={connections} credentials={[]} query="" {...handlers} />);
    expect(rowRenders.count).toBeGreaterThanOrEqual(50);
    rowRenders.count = 0;
  });

  it("a focus move draws only the two rows whose tab stop changes", async () => {
    folder(0).focus();
    fireEvent.keyDown(folder(0), { key: "ArrowDown" });
    await act(async () => {});
    expect(document.activeElement).toBe(folder(1));
    expect(rowRenders.count).toBeLessThanOrEqual(2);
  });

  it("a right click opens the menu without drawing any row again", () => {
    fireEvent.contextMenu(folder(10), { clientX: 5, clientY: 5 });
    expect(screen.getByRole("menu")).toBeTruthy();
    expect(rowRenders.count).toBe(0);
  });

  it("a click still toggles the row it was on", () => {
    fireEvent.click(folder(3), { detail: 1 });
    expect(folder(3).getAttribute("aria-expanded")).toBe("true");
  });
});
