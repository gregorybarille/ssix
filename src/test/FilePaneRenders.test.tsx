import { describe, it, expect, vi, beforeEach } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { FilePane } from "@/components/sftp/FilePane";
import { formatModeSymbolic } from "@/lib/sftp";
import { useSftpStore } from "@/store/useSftpStore";
import type { FileEntry } from "@/types";

vi.mock("@/lib/tauri", () => ({ invoke: vi.fn() }));
// Every row formats its mode once per render, so this counts row renders.
vi.mock("@/lib/sftp", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/sftp")>();
  return { ...actual, formatModeSymbolic: vi.fn(actual.formatModeSymbolic) };
});
const rowRenders = vi.mocked(formatModeSymbolic);

const entries: FileEntry[] = ["a.txt", "b.txt", "c.txt"].map((name) => ({
  name,
  path: `/work/${name}`,
  kind: "file",
  target_is_dir: false,
  size: 1,
  modified: 1,
  mode: 0o644,
}));

const initialState = useSftpStore.getState();

beforeEach(() => {
  useSftpStore.setState(initialState, true);
  useSftpStore.setState((s) => ({ local: { ...s.local, path: "/work", entries } }));
  rowRenders.mockClear();
});

describe("FilePane renders", () => {
  it("leaves the rows alone while a path is typed", () => {
    render(<FilePane side="local" title="Local" />);
    const rendered = rowRenders.mock.calls.length;
    expect(rendered).toBeGreaterThanOrEqual(entries.length);

    const field = screen.getByTestId("files-path-local");
    for (const typed of ["/work/", "/work/s", "/work/su", "/work/sub"]) {
      fireEvent.change(field, { target: { value: typed } });
      expect(field).toHaveValue(typed);
    }
    expect(rowRenders.mock.calls.length).toBe(rendered);
  });

  it("redraws only the row a selection changes", () => {
    render(<FilePane side="local" title="Local" />);
    const rendered = rowRenders.mock.calls.length;
    act(() => useSftpStore.getState().select("local", "/work/b.txt", "replace"));
    expect(screen.getAllByTestId("file-row")[1]).toHaveAttribute("aria-current", "true");
    expect(rowRenders.mock.calls.length).toBe(rendered + 1);
  });

  it("shows the folder the pane moves to, over what was typed", () => {
    render(<FilePane side="local" title="Local" />);
    const field = screen.getByTestId("files-path-local");
    fireEvent.change(field, { target: { value: "/somewhere" } });
    act(() => useSftpStore.setState((s) => ({ local: { ...s.local, path: "/elsewhere" } })));
    expect(field).toHaveValue("/elsewhere");
  });

  it("draws a long folder's rows near the view only, and any row the keys go to", async () => {
    // A font size other than the default one: a row is 1.5rem high.
    document.documentElement.style.fontSize = "22px";
    const many = Array.from({ length: 10_000 }, (_, i) => {
      const name = `f${String(i).padStart(5, "0")}`;
      return { ...entries[0], name, path: `/work/${name}` };
    });
    useSftpStore.setState((s) => ({ local: { ...s.local, entries: many } }));
    render(<FilePane side="local" title="Local" />);
    const shown = () => screen.getAllByTestId("file-row").map((row) => row.dataset.name);
    expect(shown().length).toBeLessThan(300);

    act(() => screen.getByText("f00000").closest<HTMLElement>('[role="listitem"]')!.focus());
    fireEvent.keyDown(document.activeElement!, { key: "End" });
    await waitFor(() => expect(document.activeElement).toHaveAttribute("data-name", "f09999"));
    expect(document.activeElement).toHaveAttribute("aria-posinset", "10000");
    expect(useSftpStore.getState().local.selected).toEqual(["/work/f09999"]);

    const list = screen.getByTestId("files-list-local");
    list.scrollTop = 5000 * 33;
    fireEvent.scroll(list);
    expect(shown()).toContain("f05000");
    expect(shown()).not.toContain("f00100");
    // The rows left out keep their place: what is drawn and the gaps add up to the folder.
    const gaps = [...list.querySelectorAll<HTMLElement>("[data-gap-from]")];
    const left = gaps.reduce((sum, gap) => sum + parseFloat(gap.style.height) / 1.5, 0);
    expect(left + shown().length).toBe(10_000);
    document.documentElement.style.fontSize = "";
  });

  it("gives the keyboard to a renamed row, also where a long folder had not drawn it", async () => {
    document.documentElement.style.fontSize = "16px";
    const entry = (name: string) => ({ ...entries[0], name, path: `/work/${name}` });
    const many = Array.from({ length: 2000 }, (_, i) => entry(`f${String(i).padStart(5, "0")}`));
    const rename = vi.fn(async () => {
      useSftpStore.setState((s) => ({ local: { ...s.local, entries: [...many.slice(1), entry("zzz")] } }));
    });
    useSftpStore.setState((s) => ({ local: { ...s.local, entries: many }, rename }) as never);
    render(<FilePane side="local" title="Local" />);
    act(() => useSftpStore.getState().setDialog({ kind: "rename", side: "local", entry: many[0] }));
    const field = screen.getByTestId("files-rename-input");
    fireEvent.change(field, { target: { value: "zzz" } });
    fireEvent.keyDown(field, { key: "Enter" });
    await waitFor(() => expect(document.activeElement).toHaveAttribute("data-name", "zzz"));
    document.documentElement.style.fontSize = "";
  });

  it("keeps a name being typed when the folder becomes short enough to draw whole", () => {
    const entry = (name: string) => ({ ...entries[0], name, path: `/work/${name}` });
    const many = Array.from({ length: 501 }, (_, i) => entry(`f${String(i).padStart(5, "0")}`));
    useSftpStore.setState((s) => ({ local: { ...s.local, entries: many } }));
    render(<FilePane side="local" title="Local" />);
    act(() => useSftpStore.getState().setDialog({ kind: "rename", side: "local", entry: many[0] }));
    const field = screen.getByTestId("files-rename-input");
    fireEvent.change(field, { target: { value: "half typed" } });
    act(() => useSftpStore.setState((s) => ({ local: { ...s.local, entries: many.slice(0, 500) } })));
    expect(screen.getByTestId("files-rename-input")).toBe(field);
    expect(field).toHaveValue("half typed");
  });

  it("keeps the row that has the keyboard when the rows move and it is scrolled away", () => {
    document.documentElement.style.fontSize = "16px";
    const entry = (name: string) => ({ ...entries[0], name, path: `/work/${name}` });
    const many = Array.from({ length: 2000 }, (_, i) => entry(`f${String(i).padStart(5, "0")}`));
    useSftpStore.setState((s) => ({ local: { ...s.local, entries: many } }));
    render(<FilePane side="local" title="Local" />);
    const row = screen.getByText("f00010").closest<HTMLElement>('[role="listitem"]')!;
    act(() => row.focus());
    act(() => useSftpStore.setState((s) => ({ local: { ...s.local, entries: [entry("a new file"), ...many] } })));
    const list = screen.getByTestId("files-list-local");
    list.scrollTop = 1000 * 24;
    fireEvent.scroll(list);
    expect(screen.queryByText("f00012")).toBeNull();
    expect(document.activeElement).toBe(row);
    document.documentElement.style.fontSize = "";
  });
});
