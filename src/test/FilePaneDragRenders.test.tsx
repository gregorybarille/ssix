import { describe, it, expect, vi, beforeEach } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { FilePane } from "@/components/sftp/FilePane";
import { useSftpStore } from "@/store/useSftpStore";
import type { FileEntry } from "@/types";
import { withPointerCoordinates } from "./pointerEvents";

vi.mock("@/lib/tauri", () => ({ invoke: vi.fn() }));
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

const entries: FileEntry[] = Array.from({ length: 50 }, (_, i) => ({
  name: `f${i}`,
  path: `/work/f${i}`,
  kind: "file",
  target_is_dir: false,
  size: 1,
  modified: 1,
  mode: 0o644,
}));

beforeEach(() => {
  document.elementFromPoint = () => null;
  useSftpStore.setState((s) => ({ local: { ...s.local, path: "/work", entries } }));
});

describe("FilePane while dragging", () => {
  withPointerCoordinates();
  it("does not map the rows again as the drag label follows the pointer", () => {
    render(<FilePane side="local" title="Local" />);
    const name = screen.getAllByTestId("file-row")[0].querySelector("span[data-drag-handle]")!;
    fireEvent.pointerDown(name, { button: 0, clientX: 10, clientY: 10, buttons: 1 });
    fireEvent.pointerMove(window, { clientX: 40, clientY: 40, buttons: 1 });
    expect(screen.getByTestId("files-drag-chip")).toBeInTheDocument();
    rows.props = 0;
    for (let x = 50; x < 150; x += 10) {
      fireEvent.pointerMove(window, { clientX: x, clientY: 40, buttons: 1 });
    }
    expect(rows.props).toBe(0);
    fireEvent.pointerUp(window, { clientX: 150, clientY: 40 });
  });
});
