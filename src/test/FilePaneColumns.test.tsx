import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, within } from "@testing-library/react";
import { FilePane } from "@/components/sftp/FilePane";
import { useSftpStore } from "@/store/useSftpStore";
import type { FileEntry } from "@/types";

vi.mock("@/lib/tauri", () => ({ invoke: vi.fn() }));

const entry = (name: string, kind: FileEntry["kind"], target_is_dir: boolean | null = false): FileEntry => ({
  name,
  path: `/work/${name}`,
  kind,
  target_is_dir,
  size: 1,
  modified: 1_700_000_000,
  mode: 0o755,
});

beforeEach(() => {
  useSftpStore.setState((s) => ({
    local: { ...s.local, path: "/work", entries: [entry("src", "dir"), entry("docs", "symlink", true), entry("a.txt", "file")] },
  }));
});

const row = (name: string) => screen.getAllByTestId("file-row").find((r) => r.dataset.name === name)!;
const nameOf = (name: string) => within(row(name)).getByTitle(name);

describe("a pane's rows", () => {
  it("set a folder, or a link to one, apart from a file", () => {
    render(<FilePane side="local" title="Local" />);
    expect(nameOf("src")).toHaveClass("font-semibold");
    expect(nameOf("docs")).toHaveClass("font-semibold");
    expect(nameOf("a.txt")).not.toHaveClass("font-semibold");
    expect(row("src").querySelector("svg")).toHaveClass("fill-foreground/25");
    expect(row("a.txt").querySelector("svg")).not.toHaveClass("fill-foreground/25");
  });

  it("put each value in a column as wide as its title's, with digits of one width", () => {
    render(<FilePane side="local" title="Local" />);
    const title = screen.getByTestId("files-sort-modified-local");
    const dates = screen.getAllByTestId("file-modified");
    for (const date of dates) {
      expect(date.style.width).toBe(title.style.width);
      expect(date).toHaveClass("tabular-nums", "shrink-0");
    }
    expect(screen.getByText("Permissions")).toHaveClass("w-20", "shrink-0");
    expect(screen.getAllByTestId("file-mode")[0]).toHaveClass("w-20", "shrink-0");
    expect(screen.getAllByTestId("file-size")[0]).toHaveClass("w-16", "tabular-nums", "text-right");
  });
});
