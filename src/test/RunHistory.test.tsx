import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { RunHistoryPanel } from "@/components/scripts/RunHistoryPanel";
import { RunPanel } from "@/components/scripts/RunPanel";
import { invoke } from "@/lib/tauri";
import { startRun } from "@/services/run";
import { openRunAgain } from "@/services/runHistory";
import { useConnectionsStore } from "@/store/useConnectionsStore";
import { useRunHistoryStore } from "@/store/useRunHistoryStore";
import { useScriptsStore } from "@/store/useScriptsStore";
import { useSnippetsStore } from "@/store/useSnippetsStore";
import { useTerminalsStore } from "@/store/useTerminalsStore";
import type { Connection, RunRecord, ScriptResult, Snippet } from "@/types";
import { renderInPanel } from "./panel";

vi.mock("@/lib/tauri", () => ({ invoke: vi.fn() }));
const mockInvoke = vi.mocked(invoke);

const web = { id: "a", name: "web", host: "web", port: 22, type: "direct", credential_id: "c" } as Connection;
const db = { ...web, id: "b", name: "db" };
const snippet: Snippet = { id: "s1", name: "login", command: "login -p {{password}}" };
const result = (patch: Partial<ScriptResult> = {}): ScriptResult => ({
  stdout: "up 3 days",
  stderr: "",
  exit_code: 0,
  exit_signal: null,
  duration_ms: 42,
  truncated: false,
  timed_out: false,
  cancelled: false,
  end: "exit 0",
  ...patch,
});
const typed: RunRecord = {
  id: "2-x",
  saved_at: 2_000,
  command: "uptime",
  platform: "posix",
  terminal: false,
  hosts: [
    { connection_id: "a", connection_name: "web", result: result() },
    { connection_id: "gone", connection_name: "old", result: result({ exit_code: 1, end: "exit 1", truncated: true }) },
  ],
};
const ofSnippet: RunRecord = {
  ...typed,
  id: "1-x",
  snippet_id: "s1",
  name: "login",
  command: snippet.command,
  terminal: true,
  hosts: [{ connection_id: "a", connection_name: "web" }],
};

/** What the backend has, changed by its commands. */
let runs: RunRecord[];
let snippets: Snippet[];
beforeEach(() => {
  runs = [typed, ofSnippet];
  snippets = [snippet];
  mockInvoke.mockReset();
  mockInvoke.mockImplementation(async (cmd: string, args?: Record<string, unknown>) => {
    if (cmd === "get_runs") return runs;
    if (cmd === "get_run") return runs.find((r) => r.id === args?.id);
    if (cmd === "delete_run") runs = runs.filter((r) => r.id !== args?.id);
    if (cmd === "clear_runs") runs = [];
    if (cmd === "get_snippets") return snippets;
    if (cmd === "begin_script_run") return 1;
    if (cmd === "run_command") return result();
    return [];
  });
  useRunHistoryStore.setState({ open: true, runs: [], error: null });
  useConnectionsStore.setState({ connections: [web, db] });
  useSnippetsStore.setState({ snippets: [] });
  useScriptsStore.setState({ scripts: [], run: null, running: false, panel: null, command: { body: "", platform: "posix" } });
});

const recorded = async () => {
  await waitFor(() => expect(mockInvoke).toHaveBeenCalledWith("record_run", expect.anything()));
  return mockInvoke.mock.calls.filter(([cmd]) => cmd === "record_run").map(([, args]) => args?.run);
};
const request = { platform: "posix" as const, closeOnSuccess: false };

describe("keeping a run", () => {
  it("keeps a snippet's results, and its variables without the values given", async () => {
    startRun({ ...request, runnable: { kind: "snippet", item: snippet }, hosts: [web, db], command: "login -p hunter2", where: "results" });
    const [run] = await recorded();
    expect(run).toMatchObject({
      snippet_id: "s1",
      name: "login",
      command: "login -p {{password}}",
      terminal: false,
      hosts: [
        { connection_id: "a", connection_name: "web", result: { stdout: "up 3 days" } },
        { connection_id: "b", connection_name: "db" },
      ],
    });
    expect(JSON.stringify(run)).not.toContain("hunter2");
  });

  it("sends no more of each stream than the history keeps, and no half of a character", async () => {
    const KEPT = 128 * 1024;
    const long = "x".repeat(KEPT - 1) + "😀" + "y".repeat(1024 * 1024);
    const before = mockInvoke.getMockImplementation()!;
    mockInvoke.mockImplementation((cmd, args) =>
      cmd === "run_command" ? Promise.resolve(result({ stdout: long, stderr: "short" })) : before(cmd, args),
    );
    startRun({ ...request, runnable: { kind: "command" }, hosts: [web], command: "cat big", where: "results" });
    const [run] = await recorded();
    const kept = (run as RunRecord).hosts[0].result!;
    expect(kept.stdout).toBe("x".repeat(KEPT - 1));
    expect(kept.stderr).toBe("short");
    expect(kept.truncated).toBe(true);
  });

  it("keeps a run in a terminal without output", async () => {
    useTerminalsStore.setState({ connect: vi.fn().mockResolvedValue(undefined) });
    startRun({ ...request, runnable: { kind: "command" }, hosts: [web], command: "top", where: "terminal" });
    expect(await recorded()).toEqual([
      expect.objectContaining({ command: "top", terminal: true, hosts: [{ connection_id: "a", connection_name: "web" }] }),
    ]);
  });

  it("keeps a run whose snippet was deleted while it went", async () => {
    let finish = (_: ScriptResult) => {};
    const before = mockInvoke.getMockImplementation()!;
    mockInvoke.mockImplementation((cmd, args) =>
      cmd === "run_command" ? new Promise((done) => (finish = done)) : before(cmd, args),
    );
    startRun({ ...request, runnable: { kind: "snippet", item: snippet }, hosts: [web], command: "login -p x", where: "results" });
    await waitFor(() => expect(mockInvoke).toHaveBeenCalledWith("run_command", expect.anything()));
    await useScriptsStore.getState().forgetRun("s1");
    finish(result({ cancelled: true }));
    expect(await recorded()).toEqual([expect.objectContaining({ name: "login", hosts: [expect.objectContaining({ result: result({ cancelled: true }) })] })]);
  });

  it("does not keep the last run again when another is asked for while one goes", async () => {
    useScriptsStore.setState({ running: true, run: { scriptId: "command", runNumber: 1, steps: [] } });
    startRun({ ...request, runnable: { kind: "command" }, hosts: [web], command: "uptime", where: "results" });
    await Promise.resolve();
    expect(mockInvoke).not.toHaveBeenCalledWith("record_run", expect.anything());
  });
});

describe("RunHistoryPanel", () => {
  it("opens from the Run panel, in its place", () => {
    useRunHistoryStore.setState({ open: false });
    useScriptsStore.setState({ panel: { hosts: [] } });
    renderInPanel(<RunPanel request={{ hosts: [] }} />);
    fireEvent.click(screen.getByTestId("run-history-button"));
    expect(useRunHistoryStore.getState().open).toBe(true);
    expect(useScriptsStore.getState().panel).toBeNull();
  });

  const openRun = async (name: string) => {
    renderInPanel(<RunHistoryPanel />);
    const row = await waitFor(() => {
      const found = screen.getAllByTestId("run-history-row").find((r) => r.dataset.name === name);
      expect(found).toBeDefined();
      return found!;
    });
    fireEvent.click(row);
    await screen.findByTestId("run-history-command");
  };

  it("lists the runs with how they went, and shows what one printed", async () => {
    await openRun("uptime");
    expect(screen.getByTestId("run-history-detail")).toHaveTextContent("2 hosts, 1 failed");
    const [ok, failed] = screen.getAllByTestId("script-result");
    expect(ok).toHaveTextContent("up 3 days");
    expect(failed).toHaveAttribute("data-status", "error");
    expect(failed).toHaveTextContent("Only the start of a long output is kept.");
    fireEvent.click(screen.getByTestId("run-history-back"));
    expect(screen.getAllByTestId("run-history-row")[0]).toHaveFocus();
  });

  it("opens the Run panel on a typed command and its hosts that are left, and runs nothing", async () => {
    await openRun("uptime");
    fireEvent.click(screen.getByTestId("run-history-again"));
    expect(useScriptsStore.getState().command).toEqual({ body: "uptime", platform: "posix" });
    expect(useScriptsStore.getState().panel).toMatchObject({ hosts: ["a"], save: false });
    expect(useRunHistoryStore.getState().open).toBe(false);
    expect(mockInvoke).not.toHaveBeenCalledWith("run_command", expect.anything());
  });

  it("runs a snippet again from the saved one, and offers no second copy of it", async () => {
    await openRun("login");
    expect(screen.getByTestId("run-history-terminal")).toHaveTextContent("Ran in a terminal on web.");
    await waitFor(() => expect(screen.getByTestId("run-history-again")).toBeEnabled());
    expect(screen.queryByTestId("run-history-save")).toBeNull();
    fireEvent.click(screen.getByTestId("run-history-again"));
    expect(useScriptsStore.getState().panel).toMatchObject({ hosts: ["a"], pick: "s1" });
  });

  it("asks for a run again as it was, on no host when its own was deleted", () => {
    useScriptsStore.setState({
      run: { scriptId: "command", runNumber: 1, steps: [{ connectionId: "b", connectionName: "db", status: "success" }] },
    });
    openRunAgain({ ...typed, platform: "windows", hosts: [typed.hosts[1]] });
    const panel = renderInPanel(<RunPanel request={useScriptsStore.getState().panel!} />);
    expect(screen.getByTestId("script-run-hosts")).toHaveTextContent("on 0 hosts");
    expect(screen.getByTestId("script-run")).toBeDisabled();
    panel.unmount();

    useSnippetsStore.setState({ snippets: [snippet] });
    openRunAgain({ ...ofSnippet, platform: "windows", terminal: false });
    renderInPanel(<RunPanel request={useScriptsStore.getState().panel!} />);
    expect(screen.getByTestId("command-platform-windows")).toBeChecked();
    expect(screen.getByTestId("run-where-results")).toBeChecked();
    expect(screen.getByTestId("script-run-hosts")).toHaveTextContent("on 1 host");
  });

  it("goes to results, as usual, once more hosts are ticked than it ran on", () => {
    openRunAgain({ ...typed, terminal: true, hosts: [typed.hosts[0]] });
    renderInPanel(<RunPanel request={useScriptsStore.getState().panel!} />);
    expect(screen.getByTestId("run-where-terminal")).toBeChecked();
    fireEvent.click(within(screen.getAllByTestId("script-host")[1]).getByRole("checkbox"));
    expect(screen.getByTestId("run-where-results")).toBeChecked();
  });

  it("asks before it replaces a command typed and not run", async () => {
    useScriptsStore.setState({ command: { body: "half a thought", platform: "posix" } });
    await openRun("uptime");
    for (const opener of ["run-history-save", "run-history-again"]) {
      fireEvent.click(screen.getByTestId(opener));
      fireEvent.click(await screen.findByTestId("run-history-replace-dialog-cancel"));
      await waitFor(() => expect(screen.getByTestId(opener)).toHaveFocus());
    }
    expect(useScriptsStore.getState().command.body).toBe("half a thought");
    fireEvent.click(screen.getByTestId("run-history-again"));
    fireEvent.click(await screen.findByTestId("run-history-replace-dialog-confirm"));
    await waitFor(() => expect(useScriptsStore.getState().command.body).toBe("uptime"));
  });

  it("does not call a snippet deleted when the snippets could not be read", async () => {
    const before = mockInvoke.getMockImplementation()!;
    mockInvoke.mockImplementation((cmd, args) => (cmd === "get_snippets" ? Promise.reject("locked") : before(cmd, args)));
    await openRun("login");
    expect(await screen.findByTestId("run-history-snippets-error")).toBeInTheDocument();
    expect(screen.getByTestId("run-history-again")).toBeDisabled();
    expect(screen.queryByTestId("run-history-save")).toBeNull();
    expect(screen.queryByTestId("run-history-deleted")).toBeNull();
  });

  it("saves a deleted snippet's command again, which cannot run before", async () => {
    snippets = [];
    await openRun("login");
    expect(await screen.findByTestId("run-history-deleted")).toBeInTheDocument();
    expect(screen.getByTestId("run-history-again")).toBeDisabled();
    fireEvent.click(screen.getByTestId("run-history-save"));
    expect(useScriptsStore.getState().command.body).toBe(snippet.command);
    expect(useScriptsStore.getState().panel).toMatchObject({ save: true });
  });

  it("deletes one run, or all, after asking", async () => {
    await openRun("uptime");
    fireEvent.click(screen.getByTestId("run-history-delete"));
    fireEvent.click(await screen.findByTestId("run-history-delete-dialog-cancel"));
    await waitFor(() => expect(screen.getByTestId("run-history-delete")).toHaveFocus());
    fireEvent.click(screen.getByTestId("run-history-delete"));
    fireEvent.click(await screen.findByTestId("run-history-delete-dialog-confirm"));
    await waitFor(() => expect(screen.getAllByTestId("run-history-row")).toHaveLength(1));
    await waitFor(() => expect(screen.getByTestId("run-history-row")).toHaveFocus());
    fireEvent.click(screen.getByTestId("run-history-clear"));
    const dialog = await screen.findByTestId("run-history-clear-dialog");
    expect(dialog).toHaveTextContent("Delete the run and what it printed?");
    fireEvent.click(within(dialog).getByTestId("run-history-clear-dialog-confirm"));
    expect(await screen.findByText("Nothing ran yet")).toBeInTheDocument();
    expect(screen.getByTestId("run-history-clear")).toBeDisabled();
  });

  const listed = async (name: string) => {
    renderInPanel(<RunHistoryPanel />);
    return waitFor(() => {
      const found = screen.getAllByTestId("run-history-row").find((r) => r.dataset.name === name);
      expect(found).toBeDefined();
      return found!;
    });
  };
  const menuOf = (row: HTMLElement) => {
    fireEvent.contextMenu(row);
    return screen.getByRole("menu");
  };

  it("gives a row the detail page's actions in a menu, in their order and words", async () => {
    snippets = [];
    const login = await listed("login");
    // Its snippet is gone once the snippets are read: it can be saved, not run.
    await waitFor(() => expect(useSnippetsStore.getState().isLoading).toBe(false));
    const items = () => within(screen.getByRole("menu")).getAllByRole("menuitem").map((item) => item.textContent);
    await waitFor(() => {
      fireEvent.contextMenu(login);
      expect(items()).toEqual(["Save as snippet…", "Delete…"]);
    });
    fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });

    const uptime = screen.getAllByTestId("run-history-row")[0];
    fireEvent.keyDown(uptime, { key: "F10", shiftKey: true });
    expect(items()).toEqual(["Run again…", "Save as snippet…", "Delete…"]);
    fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
    // The detail page's buttons say the same.
    fireEvent.click(uptime);
    await screen.findByTestId("run-history-command");
    expect(screen.getByTestId("run-history-again")).toHaveAccessibleName("Run again…");
    expect(screen.getByTestId("run-history-save")).toHaveAccessibleName("Save as snippet…");
  });

  it("runs a row again from its menu, read whole first", async () => {
    const row = await listed("uptime");
    fireEvent.click(within(menuOf(row)).getByText("Run again…"));
    await waitFor(() => expect(useScriptsStore.getState().panel).toMatchObject({ hosts: ["a"], save: false }));
    expect(mockInvoke).toHaveBeenCalledWith("get_run", { id: typed.id });
    expect(useScriptsStore.getState().command.body).toBe("uptime");
    expect(useRunHistoryStore.getState().open).toBe(false);
  });

  it("opens nothing when the run comes back after the list was left", async () => {
    const answers: ((run: RunRecord) => void)[] = [];
    const before = mockInvoke.getMockImplementation()!;
    mockInvoke.mockImplementation((cmd, args) =>
      cmd === "get_run" ? new Promise((done) => answers.push(done)) : before(cmd, args),
    );
    const row = await listed("uptime");
    fireEvent.click(within(menuOf(row)).getByText("Run again…"));
    await act(() => Promise.resolve());
    fireEvent.click(row);
    // The menu's read, not the page's.
    await act(async () => answers[0](typed));
    expect(useScriptsStore.getState().panel).toBeNull();
  });

  it("deletes a row from its menu or with the Delete key, after asking", async () => {
    const row = await listed("uptime");
    fireEvent.click(within(menuOf(row)).getByText("Delete…"));
    fireEvent.click(await screen.findByTestId("run-history-delete-dialog-cancel"));
    expect(runs).toHaveLength(2);
    fireEvent.keyDown(screen.getAllByTestId("run-history-row")[0], { key: "Delete" });
    fireEvent.click(await screen.findByTestId("run-history-delete-dialog-confirm"));
    await waitFor(() => expect(screen.getAllByTestId("run-history-row")).toHaveLength(1));
    expect(runs.map((r) => r.id)).toEqual([ofSnippet.id]);
  });
});
