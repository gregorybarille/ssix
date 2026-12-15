import { describe, expect, it, vi } from "vitest";
import { act, render, screen, waitFor } from "@testing-library/react";
import { invoke } from "@tauri-apps/api/core";
import { LogsView } from "@/components/views/LogsView";
import { useFrontendLogsStore } from "@/lib/log";
import { cn } from "@/lib/utils";
import type { LogEntry } from "@/types";

// Each row builds its level badge's class once per render.
vi.mock("@/lib/utils", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/utils")>();
  return { ...actual, cn: vi.fn(actual.cn) };
});
const rowRenders = () =>
  vi.mocked(cn).mock.calls.filter(([first]) => String(first).includes("uppercase leading-4")).length;

const entry = (seq: number): LogEntry => ({ seq, ts: 1000 + seq, level: "info", source: "ssh", message: `line ${seq}` });

describe("LogsView renders", () => {
  it("draws only the new row when a line comes in", async () => {
    vi.mocked(invoke).mockResolvedValue(Array.from({ length: 50 }, (_, i) => entry(i)));
    useFrontendLogsStore.setState({ entries: Array.from({ length: 50 }, (_, i) => entry(100 + i)) });
    render(<LogsView />);
    await waitFor(() => expect(screen.getByText("line 49")).toBeInTheDocument());
    vi.mocked(cn).mockClear();
    act(() => useFrontendLogsStore.setState((s) => ({ entries: [...s.entries, entry(200)] })));
    expect(rowRenders()).toBe(1);
  });
});
