import { describe, it, expect, vi, beforeEach } from "vitest";
import { screen, fireEvent, waitFor, within } from "@testing-library/react";
import { RunPanel } from "@/components/scripts/RunPanel";
import { invoke } from "@/lib/tauri";
import { SCRIPT_HOSTS_AT_ONCE, useScriptsStore } from "@/store/useScriptsStore";
import { useConnectionsStore } from "@/store/useConnectionsStore";
import type { Connection, Script, ScriptResult } from "@/types";
import { renderInPanel } from "./panel";
import userEvent from "@testing-library/user-event";
import { hostKeyMismatch, rejection } from "./backendErrors";

vi.mock("@/lib/tauri", () => ({
  invoke: vi.fn(),
}));

const mockInvoke = vi.mocked(invoke);

const script: Script = {
  id: "s1",
  name: "uptime",
  body: "uptime\n",
  platform: "posix",
  interpreter: "sh -s",
};

const connections: Connection[] = [
  { id: "a", name: "web", host: "web", port: 22, type: "direct", credential_id: "c" },
  { id: "b", name: "db", host: "db", port: 22, type: "direct", credential_id: "c" },
  {
    id: "f",
    name: "tunnel",
    host: "",
    port: 22,
    type: "port_forward",
    gateway_host: "gw",
    gateway_port: 22,
    gateway_credential_id: "c",
    local_port: 8080,
    destination_host: "x",
    destination_port: 80,
  },
];

const ok = (stdout: string): ScriptResult => ({
  stdout,
  stderr: "",
  exit_code: 0,
  exit_signal: null,
  duration_ms: 42,
  truncated: false,
  timed_out: false,
  cancelled: false,
  end: "exit 0",
});

function respond(handlers: Record<string, (args?: Record<string, unknown>) => unknown>) {
  mockInvoke.mockImplementation(async (cmd: string, args?: Record<string, unknown>) => {
    const handler = handlers[cmd];
    if (!handler) return [];
    return handler(args);
  });
}

/** The Run panel on the first snippet, with no host ticked. */
async function openPanel() {
  renderInPanel(<RunPanel request={{ hosts: [], pick: "s1" }} />);
  await screen.findByTestId("script-platform");
}

describe("running a snippet that has an interpreter", () => {
  beforeEach(() => {
    mockInvoke.mockReset();
    useScriptsStore.setState({
      scripts: [],
      error: null,
      isLoading: false,
      run: null,
      running: false,
      cancelling: false,
      panel: null,
      closeOnSuccess: false,
      command: { body: "", platform: "posix" },
    });
    useConnectionsStore.setState({ connections });
  });

  it("runs on every picked host at once and shows each host's outcome", async () => {
    const pending: Record<string, { resolve: (r: ScriptResult) => void; reject: (e: unknown) => void }> = {};
    respond({
      get_scripts: () => [script],
      begin_script_run: () => 7,
      run_script: (args) =>
        new Promise((resolve, reject) => {
          expect(args!.run).toBe(7);
          pending[args!.connectionId as string] = { resolve, reject };
        }),
    });
    await openPanel();

    const hosts = screen.getAllByTestId("script-host").map((h) => h.getAttribute("data-name"));
    expect(hosts).toEqual(["web", "db"]);
    expect(screen.getByTestId("script-run")).toBeDisabled();

    fireEvent.click(screen.getByTestId("script-hosts-all"));
    fireEvent.click(screen.getByTestId("script-run"));

    // Both hosts start before either finishes.
    await waitFor(() => expect(Object.keys(pending).sort()).toEqual(["a", "b"]));
    expect(screen.getByTestId("script-run")).toBeDisabled();

    pending.a.resolve(ok(" 10:00 up 3 days\n"));
    pending.b.reject("Authentication failed");

    await waitFor(() => {
      const results = screen.getAllByTestId("script-result");
      expect(results.map((r) => r.getAttribute("data-status"))).toEqual(["success", "error"]);
    });
    const [web, db] = screen.getAllByTestId("script-result");
    expect(web).toHaveAttribute("data-exit-code", "0");
    expect(within(web).getByTestId("script-result-stdout")).toHaveTextContent("10:00 up 3 days");
    expect(within(web).getByText("exit 0 · 42 ms")).toBeInTheDocument();
    expect(within(db).getByText("Authentication failed")).toBeInTheDocument();
    expect(screen.getByTestId("script-run-hosts")).toHaveTextContent("on 2 hosts");
  });

  it("offers to trust a changed host key on the card of that host", async () => {
    respond({
      get_scripts: () => [script],
      begin_script_run: () => 1,
      ssh_trust_host_key: () => null,
      run_script: (args) =>
        args!.connectionId === "b"
          ? Promise.reject(
              rejection(hostKeyMismatch("db", 22, "SHA256:new", "The key db:22 sent is not the one on record.")),
            )
          : ok(""),
    });
    await openPanel();
    fireEvent.click(screen.getByTestId("script-hosts-all"));
    fireEvent.click(screen.getByTestId("script-run"));
    await waitFor(() =>
      expect(screen.getAllByTestId("script-result")[1]).toHaveAttribute("data-status", "error"),
    );
    const db = screen.getAllByTestId("script-result")[1];
    expect(db).not.toHaveTextContent("HOST_KEY_MISMATCH");
    expect(db).toHaveTextContent("SHA256:new");
    fireEvent.click(within(db).getByTestId("script-result-trust-host-key"));
    expect(await within(db).findByTestId("script-result-trust-host-key-done")).toBeInTheDocument();
    expect(mockInvoke).toHaveBeenCalledWith("ssh_trust_host_key", {
      host: "db",
      port: 22,
      fingerprint: "SHA256:new",
    });
  });

  it("cancels the hosts still running and keeps what finished", async () => {
    const pending: Record<string, (r: ScriptResult) => void> = {};
    respond({
      get_scripts: () => [script],
      begin_script_run: () => 3,
      cancel_script_run: () => null,
      run_script: (args) =>
        new Promise((resolve) => {
          pending[args!.connectionId as string] = resolve;
        }),
    });
    await openPanel();
    expect(screen.queryByTestId("script-cancel")).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId("script-hosts-all"));
    fireEvent.click(screen.getByTestId("script-run"));
    await waitFor(() => expect(Object.keys(pending)).toHaveLength(2));

    pending.a(ok("done\n"));
    fireEvent.click(screen.getByTestId("script-cancel"));
    await waitFor(() => expect(mockInvoke).toHaveBeenCalledWith("cancel_script_run", { run: 3 }));
    expect(screen.getByTestId("script-cancel")).toHaveTextContent("Cancelling…");
    pending.b({ ...ok("partial\n"), exit_code: null, exit_signal: "TERM", cancelled: true, end: "cancelled" });

    await waitFor(() => expect(screen.queryByTestId("script-cancel")).not.toBeInTheDocument());
    const [web, db] = screen.getAllByTestId("script-result");
    expect(web).toHaveAttribute("data-status", "success");
    expect(db).toHaveAttribute("data-status", "cancelled");
    expect(within(db).getByText(/^cancelled ·/)).toBeInTheDocument();
    expect(within(db).getByTestId("script-result-stdout")).toHaveTextContent("partial");
  });

  it("shows another snippet as waiting, not running, and offers no Cancel there", async () => {
    const other: Script = { ...script, id: "s2", name: "disk" };
    respond({
      get_scripts: () => [script, other],
      begin_script_run: () => 5,
      run_script: () => new Promise(() => {}),
    });
    await openPanel();
    fireEvent.click(screen.getByTestId("script-hosts-all"));
    fireEvent.click(screen.getByTestId("script-run"));
    await waitFor(() => expect(screen.getByTestId("script-cancel")).toBeInTheDocument());

    // jsdom has no scrolling, which an open Radix list does.
    Element.prototype.scrollIntoView ??= () => {};
    fireEvent.keyDown(screen.getByTestId("run-what"), { key: "ArrowDown" });
    fireEvent.keyDown(await screen.findByRole("option", { name: /^disk/ }), { key: "Enter" });
    expect(screen.queryByTestId("script-cancel")).not.toBeInTheDocument();
    expect(screen.getByTestId("script-run")).not.toHaveTextContent("Running…");
    fireEvent.click(screen.getByTestId("script-hosts-all"));
    expect(screen.getByTestId("script-run")).toBeDisabled();
    expect(screen.getByText("Another run is going.")).toBeInTheDocument();
  });

  it("cancels the run of a script it deletes", async () => {
    respond({
      get_scripts: () => [script],
      begin_script_run: () => 7,
      cancel_script_run: () => null,
      delete_script: () => null,
      run_script: () => new Promise(() => {}),
    });
    await useScriptsStore.getState().fetchScripts();
    const running = useScriptsStore
      .getState()
      .runScript("s1", [{ connectionId: "a", connectionName: "web", status: "pending" }]);
    await waitFor(() => expect(mockInvoke).toHaveBeenCalledWith("run_script", { scriptId: "s1", connectionId: "a", run: 7 }));
    await useScriptsStore.getState().deleteScript("s1");
    expect(mockInvoke).toHaveBeenCalledWith("cancel_script_run", { run: 7 });
    expect(useScriptsStore.getState().run).toBeNull();
    void running;
  });

  it("starts a limited number of hosts at once, and the next as one finishes", async () => {
    const finish: Record<string, (r: ScriptResult) => void> = {};
    respond({
      get_scripts: () => [script],
      begin_script_run: () => 7,
      run_script: (args) => new Promise((resolve) => (finish[args!.connectionId as string] = resolve)),
    });
    await useScriptsStore.getState().fetchScripts();
    const steps = Array.from({ length: SCRIPT_HOSTS_AT_ONCE + 8 }, (_, i) => ({
      connectionId: `h${i}`,
      connectionName: `host ${i}`,
      status: "pending" as const,
    }));
    const running = useScriptsStore.getState().runScript("s1", steps);
    const started = () => mockInvoke.mock.calls.filter(([cmd]) => cmd === "run_script").length;
    await waitFor(() => expect(started()).toBe(SCRIPT_HOSTS_AT_ONCE));
    const statuses = () => useScriptsStore.getState().run!.steps.map((s) => s.status);
    expect(statuses().filter((status) => status === "pending")).toHaveLength(8);

    finish.h0(ok(""));
    await waitFor(() => expect(started()).toBe(SCRIPT_HOSTS_AT_ONCE + 1));
    expect(statuses().filter((status) => status === "pending")).toHaveLength(7);

    // Every host gets its turn.
    for (let i = 1; i < steps.length; i++) {
      await waitFor(() => expect(finish[`h${i}`]).toBeDefined());
      finish[`h${i}`](ok(""));
    }
    await running;
    expect(statuses().every((status) => status === "success")).toBe(true);
  });

  it("sends none of the hosts still waiting their turn after a cancel", async () => {
    const finish: Record<string, (r: ScriptResult) => void> = {};
    const cancelled = { ...ok(""), exit_code: null, cancelled: true, end: "cancelled" };
    let cancelSent = false;
    respond({
      get_scripts: () => [script],
      begin_script_run: () => 11,
      cancel_script_run: () => (cancelSent = true),
      // As the backend answers a host of a cancelled run.
      run_script: (args) =>
        cancelSent ? cancelled : new Promise((resolve) => (finish[args!.connectionId as string] = resolve)),
    });
    await useScriptsStore.getState().fetchScripts();
    const steps = Array.from({ length: SCRIPT_HOSTS_AT_ONCE + 8 }, (_, i) => ({
      connectionId: `h${i}`,
      connectionName: `host ${i}`,
      status: "pending" as const,
    }));
    const running = useScriptsStore.getState().runScript("s1", steps);
    const started = () => mockInvoke.mock.calls.filter(([cmd]) => cmd === "run_script").length;
    await waitFor(() => expect(started()).toBe(SCRIPT_HOSTS_AT_ONCE));

    await useScriptsStore.getState().cancelRun();
    for (let i = 0; i < SCRIPT_HOSTS_AT_ONCE; i++) finish[`h${i}`](cancelled);
    const ended = await running;

    expect(started()).toBe(SCRIPT_HOSTS_AT_ONCE);
    expect(ended.map((s) => s.status)).toEqual(steps.map(() => "cancelled"));
    expect(ended[SCRIPT_HOSTS_AT_ONCE].result).toMatchObject({ cancelled: true, end: "cancelled" });
  });

  it("starts no host when the script is deleted before the run is numbered", async () => {
    let number!: (n: number) => void;
    respond({
      get_scripts: () => [script],
      begin_script_run: () => new Promise((resolve) => (number = resolve)),
      delete_script: () => null,
    });
    await useScriptsStore.getState().fetchScripts();
    const running = useScriptsStore
      .getState()
      .runScript("s1", [{ connectionId: "a", connectionName: "web", status: "pending" }]);
    await waitFor(() => expect(mockInvoke).toHaveBeenCalledWith("begin_script_run"));
    await useScriptsStore.getState().deleteScript("s1");
    number(8);
    await running;
    expect(mockInvoke).not.toHaveBeenCalledWith("run_script", expect.anything());
    expect(useScriptsStore.getState().running).toBe(false);
  });

  it("ticks the hosts of a tag or a folder at once, keeping those ticked", async () => {
    const user = userEvent.setup();
    useConnectionsStore.setState({
      connections: [
        { ...connections[0], tags: ["prod"], folder: "eu/paris" },
        { ...connections[1], tags: ["prod"] },
        { id: "c", name: "cache", host: "cache", port: 22, type: "direct", credential_id: "c", folder: "eu" },
        connections[2],
      ],
    });
    respond({ get_scripts: () => [script] });
    await openPanel();
    const ticked = () =>
      screen
        .getAllByTestId("script-host")
        .filter((row) => within(row).getByRole("checkbox").getAttribute("data-state") === "checked")
        .map((row) => row.getAttribute("data-name"));
    await user.click(await screen.findByTestId("script-hosts-folder"));
    const folders = await screen.findAllByTestId("script-hosts-folder-item");
    expect(folders.map((item) => item.textContent)).toEqual(["eu, 2 hosts", "eu/paris, 1 host"]);
    await user.click(folders[1]);
    expect(ticked()).toEqual(["web"]);
    await user.click(screen.getByTestId("script-hosts-tag"));
    await user.click(await screen.findByTestId("script-hosts-tag-item"));
    expect(ticked()).toEqual(["web", "db"]);
  });
});
