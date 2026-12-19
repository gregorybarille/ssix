import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor, act } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { LogsView } from "@/components/views/LogsView";
import { useFrontendLogsStore } from "@/lib/log";
import { LogEntry } from "@/types";
import { LIST_BOX } from "@/components/ui/item-list";

const mockBackendEntries: LogEntry[] = [
  { seq: 0, ts: 1000000000000, level: "info", source: "ssh", message: "Connected to host" },
  { seq: 1, ts: 1000000001000, level: "error", source: "storage", message: "Failed to save data" },
];

const mockFrontendEntry: LogEntry = {
  ts: 1000000002000,
  level: "warn",
  source: "app",
  message: "App started",
};

type AppLogCallback = (event: { payload: LogEntry }) => void;

describe("LogsView", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // Ensure get_logs always resolves with an array by default so
    // setBackend(list) never receives undefined and breaks the render.
    vi.mocked(invoke).mockResolvedValue([]);
    useFrontendLogsStore.setState({ entries: [] });
  });

  it("renders the Backend tab by default and shows fetched entries", async () => {
    vi.mocked(invoke).mockResolvedValueOnce(mockBackendEntries);
    render(<LogsView />);
    await waitFor(() => {
      expect(screen.getByText("Connected to host")).toBeInTheDocument();
      expect(screen.getByText("Failed to save data")).toBeInTheDocument();
    });
  });

  it("draws its rows in one box, a line between them, as every list does", async () => {
    vi.mocked(invoke).mockResolvedValueOnce(mockBackendEntries);
    render(<LogsView />);
    await waitFor(() => expect(screen.getAllByTestId("log-entry")).toHaveLength(2));
    const rows = screen.getAllByTestId("log-entry");
    const box = rows[0].parentElement!;
    expect(box).toHaveClass(...LIST_BOX.split(" "));
    expect(rows[1].parentElement).toBe(box);
    // The times line up: every digit is as wide.
    expect(rows[0].firstElementChild).toHaveClass("tabular-nums");
    // A word with no break point wraps in its column: the box clips what runs past it.
    expect(rows[0].lastElementChild).toHaveClass("min-w-0");
  });

  it("keeps its rows compact and shows each level as the app's status chip, in its tokens", async () => {
    vi.mocked(invoke).mockResolvedValueOnce(mockBackendEntries);
    render(<LogsView />);
    await waitFor(() => expect(screen.getAllByTestId("log-entry")).toHaveLength(2));
    const [info, error] = screen.getAllByTestId("log-entry");
    expect(info).toHaveClass("py-1");
    const errorBadge = error.querySelector('[data-slot="badge"]');
    expect(errorBadge).toHaveClass("text-xs", "bg-destructive/10", "text-destructive");
    expect(info.querySelector('[data-slot="badge"]')).toHaveClass("bg-muted", "text-muted-foreground");
  });

  it("greys Clear out while the tab has no line", async () => {
    vi.mocked(invoke).mockResolvedValueOnce(mockBackendEntries);
    render(<LogsView />);
    const clear = screen.getByRole("button", { name: "Clear" });
    expect(clear).toBeDisabled();
    await waitFor(() => expect(clear).toBeEnabled());
    fireEvent.click(clear);
    await waitFor(() => expect(clear).toBeDisabled());
  });

  it("shows each entry's time in the local time zone", async () => {
    const zone = process.env.TZ;
    process.env.TZ = "Asia/Kolkata"; // UTC+05:30, never on UTC
    try {
      vi.mocked(invoke).mockResolvedValueOnce([
        { ts: Date.UTC(2026, 0, 1, 10, 0, 0, 7), level: "info", source: "ssh", message: "At ten UTC" },
      ]);
      render(<LogsView />);
      await waitFor(() => expect(screen.getByText("At ten UTC")).toBeInTheDocument());
      expect(screen.getByText("15:30:00.007")).toBeInTheDocument();
    } finally {
      process.env.TZ = zone;
    }
  });

  it("shows empty state message when there are no backend entries", async () => {
    vi.mocked(invoke).mockResolvedValueOnce([]);
    render(<LogsView />);
    await waitFor(() => {
      expect(screen.getByText("No backend log entries.")).toBeInTheDocument();
    });
  });

  it("renders frontend entries when the Frontend tab is selected", async () => {
    const user = userEvent.setup();
    useFrontendLogsStore.setState({ entries: [mockFrontendEntry] });
    render(<LogsView />);
    await user.click(screen.getByRole("tab", { name: /Frontend/ }));
    await waitFor(() => {
      expect(
        screen.getByRole("tab", { name: /Frontend/ }),
      ).toHaveAttribute("aria-selected", "true");
    });
    expect(screen.getByText("App started")).toBeInTheDocument();
  });

  it("keeps a row's element when a new line moves the list under it", async () => {
    const user = userEvent.setup();
    const line = (n: number): LogEntry => ({ ts: 1, level: "info", source: "app", message: `line ${n}` });
    useFrontendLogsStore.setState({ entries: [line(0), line(1), line(2)] });
    render(<LogsView />);
    await user.click(screen.getByRole("tab", { name: /Frontend/ }));
    const row = screen.getByText("line 1").closest('[data-testid="log-entry"]');

    // What the store does at its cap: the oldest goes, one arrives.
    act(() => useFrontendLogsStore.setState((s) => ({ entries: [...s.entries.slice(1), line(3)] })));

    expect(screen.queryByText("line 0")).toBeNull();
    expect(screen.getByText("line 1").closest('[data-testid="log-entry"]')).toBe(row);
  });

  it("shows empty state message when there are no frontend entries", async () => {
    const user = userEvent.setup();
    render(<LogsView />);
    await user.click(screen.getByRole("tab", { name: /Frontend/ }));
    await waitFor(() => {
      expect(
        screen.getByRole("tab", { name: /Frontend/ }),
      ).toHaveAttribute("aria-selected", "true");
    });
    expect(screen.getByText("No frontend log entries.")).toBeInTheDocument();
  });

  it("calls clear_logs when Clear is clicked on the Backend tab", async () => {
    vi.mocked(invoke).mockResolvedValueOnce(mockBackendEntries);
    render(<LogsView />);
    await waitFor(() =>
      expect(screen.getByText("Connected to host")).toBeInTheDocument(),
    );
    fireEvent.click(screen.getByRole("button", { name: /Clear/i }));
    await waitFor(() => {
      expect(vi.mocked(invoke)).toHaveBeenCalledWith("clear_logs", undefined);
    });
  });

  it("clears frontend entries when Clear is clicked on the Frontend tab", async () => {
    const user = userEvent.setup();
    useFrontendLogsStore.setState({ entries: [mockFrontendEntry] });
    render(<LogsView />);
    await user.click(screen.getByRole("tab", { name: /Frontend/ }));
    // Wait until the tab is actually selected before clicking Clear.
    await waitFor(() =>
      expect(
        screen.getByRole("tab", { name: /Frontend/ }),
      ).toHaveAttribute("aria-selected", "true"),
    );
    fireEvent.click(screen.getByRole("button", { name: /Clear/i }));
    expect(useFrontendLogsStore.getState().entries).toHaveLength(0);
  });

  it("displays the correct entry count in each tab label", async () => {
    vi.mocked(invoke).mockResolvedValueOnce(mockBackendEntries);
    useFrontendLogsStore.setState({ entries: [mockFrontendEntry] });
    render(<LogsView />);
    await waitFor(() => {
      expect(
        screen.getByRole("tab", { name: /Backend \(2\)/ }),
      ).toBeInTheDocument();
    });
    expect(screen.getByRole("tab", { name: /Frontend \(1\)/ })).toBeInTheDocument();
  });

  it("appends live backend log entries via app-log event", async () => {
    let capturedCallback: AppLogCallback | null = null;
    vi.mocked(listen).mockImplementationOnce(async (_event, callback) => {
      capturedCallback = callback as AppLogCallback;
      return () => {};
    });

    render(<LogsView />);

    await waitFor(() => {
      expect(capturedCallback).not.toBeNull();
    });

    act(() => {
      capturedCallback!({
        payload: { ts: 1000000003000, level: "info", source: "ssh", message: "Live entry" },
      });
    });

    expect(screen.getByText("Live entry")).toBeInTheDocument();
  });

  it("keeps a line streamed while the snapshot is read, once", async () => {
    let answer: (entries: LogEntry[]) => void = () => {};
    vi.mocked(invoke).mockImplementationOnce(
      () => new Promise((resolve) => (answer = resolve)) as never,
    );
    let capturedCallback: AppLogCallback | null = null;
    vi.mocked(listen).mockImplementationOnce(async (_event, callback) => {
      capturedCallback = callback as AppLogCallback;
      return () => {};
    });
    render(<LogsView />);
    await waitFor(() => expect(vi.mocked(invoke)).toHaveBeenCalledWith("get_logs", undefined));
    const before: LogEntry = { seq: 5, ts: 5, level: "info", source: "ssh", message: "In the snapshot" };
    const after: LogEntry = { seq: 6, ts: 6, level: "error", source: "ssh", message: "After the snapshot" };
    act(() => {
      capturedCallback!({ payload: before });
      capturedCallback!({ payload: after });
    });
    await act(async () => answer([mockBackendEntries[0], before]));
    expect(screen.getAllByText("In the snapshot")).toHaveLength(1);
    expect(screen.getByText("After the snapshot")).toBeInTheDocument();
    expect(screen.getByText("Connected to host")).toBeInTheDocument();
  });

  it("shows once a line that entered the buffer out of time order", async () => {
    let answer: (entries: LogEntry[]) => void = () => {};
    vi.mocked(invoke).mockImplementationOnce(
      () => new Promise((resolve) => (answer = resolve)) as never,
    );
    let capturedCallback: AppLogCallback | null = null;
    vi.mocked(listen).mockImplementationOnce(async (_event, callback) => {
      capturedCallback = callback as AppLogCallback;
      return () => {};
    });
    render(<LogsView />);
    await waitFor(() => expect(vi.mocked(invoke)).toHaveBeenCalledWith("get_logs", undefined));
    // Stamped 5 then 6 on two threads, pushed 6 first.
    const first: LogEntry = { seq: 8, ts: 6, level: "info", source: "ssh", message: "Pushed first" };
    const late: LogEntry = { seq: 7, ts: 5, level: "info", source: "ssh", message: "Stamped first" };
    act(() => {
      capturedCallback!({ payload: first });
      capturedCallback!({ payload: late });
    });
    await act(async () => answer([first, late]));
    expect(screen.getAllByText("Stamped first")).toHaveLength(1);
    expect(screen.getAllByText("Pushed first")).toHaveLength(1);
  });

  it("keeps two identical lines that straddle the snapshot", async () => {
    let answer: (entries: LogEntry[]) => void = () => {};
    vi.mocked(invoke).mockImplementationOnce(
      () => new Promise((resolve) => (answer = resolve)) as never,
    );
    let capturedCallback: AppLogCallback | null = null;
    vi.mocked(listen).mockImplementationOnce(async (_event, callback) => {
      capturedCallback = callback as AppLogCallback;
      return () => {};
    });
    render(<LogsView />);
    await waitFor(() => expect(vi.mocked(invoke)).toHaveBeenCalledWith("get_logs", undefined));
    // Same millisecond, same words: only the backend's sequence tells them apart.
    const line = { ts: 7, level: "warn", source: "ssh", message: "Twice" };
    act(() => {
      capturedCallback!({ payload: { ...line, seq: 1 } });
      capturedCallback!({ payload: { ...line, seq: 2 } });
    });
    await act(async () => answer([{ ...line, seq: 1 }]));
    expect(screen.getAllByText("Twice")).toHaveLength(2);
  });

  it("calls unlisten on unmount", async () => {
    const unlisten = vi.fn();
    vi.mocked(listen).mockResolvedValueOnce(unlisten);

    const { unmount } = render(<LogsView />);

    await waitFor(() => {
      expect(vi.mocked(listen)).toHaveBeenCalled();
    });

    unmount();
    expect(unlisten).toHaveBeenCalled();
  });

  /*
   * P2-A2: levels must be distinguishable without color (WCAG 1.4.1).
   * Each level renders as a bordered badge with a leading aria-hidden
   * glyph; color is supplementary, not the only signal.
   */
  it("renders each log level as a bordered badge with a non-color glyph", async () => {
    vi.mocked(invoke).mockResolvedValueOnce([
      { ts: 1000000000000, level: "info", source: "ssh", message: "i-msg" },
      { ts: 1000000001000, level: "warn", source: "ssh", message: "w-msg" },
      { ts: 1000000002000, level: "error", source: "ssh", message: "e-msg" },
    ]);
    render(<LogsView />);
    await waitFor(() =>
      expect(screen.getByText("i-msg")).toBeInTheDocument(),
    );
    // The level label is rendered inside an inline-flex bordered span;
    // walk up from the visible text label to confirm the box class
    // and the presence of an aria-hidden glyph sibling.
    for (const [label, glyph] of [
      ["info", "\u2139"],
      ["warn", "\u25B2"],
      ["error", "\u2715"],
    ]) {
      const labelEl = screen.getByText(label);
      // The badge wraps both the glyph and the label.
      expect(labelEl.className).toMatch(/border/);
      const glyphEl = labelEl.querySelector('[aria-hidden="true"]');
      expect(glyphEl).not.toBeNull();
      expect(glyphEl?.textContent).toBe(glyph);
    }
  });
});
