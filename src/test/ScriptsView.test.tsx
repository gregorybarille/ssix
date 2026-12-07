import { describe, it, expect, vi, beforeEach } from "vitest";
import { act, screen, fireEvent, waitFor, within } from "@testing-library/react";
import { ScriptsView } from "@/components/views/ScriptsView";
import { invoke } from "@/lib/tauri";
import { SCRIPT_HOSTS_AT_ONCE, useScriptsStore } from "@/store/useScriptsStore";
import { useConnectionsStore } from "@/store/useConnectionsStore";
import { useViewStore } from "@/store/useViewStore";
import type { Connection, Script, ScriptResult } from "@/types";
import { renderInPanel } from "./panel";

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

describe("ScriptsView", () => {
  beforeEach(() => {
    mockInvoke.mockReset();
    useScriptsStore.setState({
      scripts: [],
      error: null,
      isLoading: false,
      run: null,
      running: false,
      cancelling: false,
    });
    useConnectionsStore.setState({ connections });
  });

  it("creates a script in the side panel beside the list", async () => {
    respond({
      get_scripts: () => [],
      add_script: (args) => ({ id: "new", ...(args!.input as object) }),
    });
    const { slot } = renderInPanel(<ScriptsView />);
    expect(await screen.findByText("No scripts yet")).toBeInTheDocument();

    fireEvent.click(screen.getByTestId("add-script-button"));
    const form = await screen.findByTestId("script-form");
    expect(slot()).toContainElement(form);

    fireEvent.change(screen.getByTestId("script-form-name"), { target: { value: "disk" } });
    fireEvent.click(screen.getByRole("button", { name: "bash -s" }));
    fireEvent.change(screen.getByTestId("script-form-body"), { target: { value: "df -h" } });
    fireEvent.click(screen.getByTestId("script-form-submit"));

    await waitFor(() =>
      expect(mockInvoke).toHaveBeenCalledWith("add_script", {
        input: { name: "disk", platform: "posix", interpreter: "bash -s", body: "df -h" },
      }),
    );
    await waitFor(() => expect(screen.queryByTestId("script-form")).not.toBeInTheDocument());
    const row = await screen.findByTestId("script-row");
    expect(row).toHaveAttribute("data-name", "disk");
    expect(within(screen.getByTestId("script-run-area")).getByText("df -h")).toBeInTheDocument();
  });

  it("saves a Windows script with PowerShell and keeps a typed interpreter", async () => {
    respond({
      get_scripts: () => [],
      add_script: (args) => ({ id: "new", ...(args!.input as object) }),
    });
    renderInPanel(<ScriptsView />);
    fireEvent.click(await screen.findByTestId("add-script-button"));
    const interpreter = await screen.findByTestId("script-form-interpreter");
    expect(interpreter).toHaveValue("sh -s");

    fireEvent.click(screen.getByTestId("script-form-platform-windows"));
    expect(interpreter).toHaveValue("powershell");
    expect(screen.getByLabelText("PowerShell")).toBe(interpreter);
    expect(screen.queryByRole("button", { name: "bash -s" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "pwsh" }));

    // Back and forth: a preset follows the platform, a typed command stays.
    fireEvent.click(screen.getByTestId("script-form-platform-posix"));
    expect(interpreter).toHaveValue("sh -s");
    fireEvent.change(interpreter, { target: { value: "sudo sh -s" } });
    fireEvent.click(screen.getByTestId("script-form-platform-windows"));
    expect(interpreter).toHaveValue("sudo sh -s");
    fireEvent.change(interpreter, { target: { value: "pwsh" } });

    fireEvent.change(screen.getByTestId("script-form-name"), { target: { value: "disk" } });
    fireEvent.change(screen.getByTestId("script-form-body"), { target: { value: "Get-PSDrive C" } });
    fireEvent.click(screen.getByTestId("script-form-submit"));
    await waitFor(() =>
      expect(mockInvoke).toHaveBeenCalledWith("add_script", {
        input: { name: "disk", platform: "windows", interpreter: "pwsh", body: "Get-PSDrive C" },
      }),
    );
    expect(await screen.findByTestId("script-platform")).toHaveTextContent("Windows");
    expect(screen.getByTestId("script-row")).toHaveTextContent("Windows · pwsh");
  });

  it("flags the empty fields instead of saving", async () => {
    respond({ get_scripts: () => [] });
    renderInPanel(<ScriptsView />);
    fireEvent.click(await screen.findByTestId("add-script-button"));
    // Native `required` validation stops a click; submit as Enter would
    // after the user cleared a field.
    fireEvent.submit(await screen.findByTestId("script-form"));
    expect(await screen.findByText("Name is required")).toBeInTheDocument();
    expect(screen.getByText("The script is empty")).toBeInTheDocument();
    expect(mockInvoke).not.toHaveBeenCalledWith("add_script", expect.anything());
  });

  it("shows what the backend would refuse under its field and saves nothing", async () => {
    respond({ get_scripts: () => [script] });
    renderInPanel(<ScriptsView />);
    fireEvent.click(await screen.findByTestId("add-script-button"));
    const interpreter = await screen.findByTestId("script-form-interpreter");
    fireEvent.change(screen.getByTestId("script-form-name"), { target: { value: " uptime " } });
    fireEvent.click(screen.getByTestId("script-form-platform-windows"));
    fireEvent.change(interpreter, { target: { value: "C:\\Program Files\\pwsh.exe" } });
    fireEvent.change(screen.getByTestId("script-form-body"), {
      target: { value: "x".repeat(256 * 1024 + 1) },
    });
    fireEvent.submit(screen.getByTestId("script-form"));

    expect(await screen.findByText('A script named "uptime" already exists')).toHaveAttribute(
      "id",
      "script-name-error",
    );
    expect(
      screen.getByText("PowerShell must be a program name or a path without spaces"),
    ).toHaveAttribute("id", "script-interpreter-error");
    expect(interpreter).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByText("Script must be 256 KiB or smaller")).toHaveAttribute(
      "id",
      "script-body-error",
    );
    expect(mockInvoke).not.toHaveBeenCalledWith("add_script", expect.anything());

    // A preset is a way to fix it: the error goes with the value it was about.
    fireEvent.click(screen.getByRole("button", { name: "pwsh" }));
    expect(screen.queryByText(/PowerShell must be/)).toBeNull();
  });

  it("lets a script keep its own name", async () => {
    respond({
      get_scripts: () => [script],
      update_script: (args) => ({ id: args!.id, ...(args!.input as object) }),
    });
    renderInPanel(<ScriptsView />);
    fireEvent.click(await screen.findByTestId("script-row-edit"));
    fireEvent.change(await screen.findByTestId("script-form-body"), { target: { value: "w" } });
    fireEvent.submit(screen.getByTestId("script-form"));
    await waitFor(() =>
      expect(mockInvoke).toHaveBeenCalledWith("update_script", expect.objectContaining({ id: "s1" })),
    );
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
    renderInPanel(<ScriptsView />);
    await screen.findByTestId("script-run-area");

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
    expect(screen.getByTestId("script-run")).toHaveTextContent("Run on 2 hosts");
  });

  it("offers to trust a changed host key on the card of that host", async () => {
    respond({
      get_scripts: () => [script],
      begin_script_run: () => 1,
      ssh_trust_host_key: () => null,
      run_script: (args) =>
        args!.connectionId === "b"
          ? Promise.reject(
              "Jump host db:22: HOST_KEY_MISMATCH host=db port=22 fingerprint=SHA256:new\nThe key db:22 sent is not the one on record.",
            )
          : ok(""),
    });
    renderInPanel(<ScriptsView />);
    await screen.findByTestId("script-run-area");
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
    renderInPanel(<ScriptsView />);
    expect(await screen.findByTestId("script-run-area")).toBeInTheDocument();
    expect(screen.queryByTestId("script-cancel")).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId("script-hosts-all"));
    fireEvent.click(screen.getByTestId("script-run"));
    await waitFor(() => expect(Object.keys(pending)).toHaveLength(2));

    pending.a(ok("done\n"));
    fireEvent.click(screen.getByTestId("script-cancel"));
    await waitFor(() => expect(mockInvoke).toHaveBeenCalledWith("cancel_script_run", { run: 3 }));
    expect(screen.getByTestId("script-cancel")).toHaveTextContent("Cancelling...");
    pending.b({ ...ok("partial\n"), exit_code: null, exit_signal: "TERM", cancelled: true, end: "cancelled" });

    await waitFor(() => expect(screen.queryByTestId("script-cancel")).not.toBeInTheDocument());
    const [web, db] = screen.getAllByTestId("script-result");
    expect(web).toHaveAttribute("data-status", "success");
    expect(db).toHaveAttribute("data-status", "cancelled");
    expect(within(db).getByText(/^cancelled ·/)).toBeInTheDocument();
    expect(within(db).getByTestId("script-result-stdout")).toHaveTextContent("partial");
  });

  it("shows another script's run area as waiting, not running, and offers no Cancel there", async () => {
    const other: Script = { ...script, id: "s2", name: "disk" };
    respond({
      get_scripts: () => [script, other],
      begin_script_run: () => 5,
      run_script: () => new Promise(() => {}),
    });
    renderInPanel(<ScriptsView />);
    await screen.findByTestId("script-run-area");
    fireEvent.click(screen.getByTestId("script-hosts-all"));
    fireEvent.click(screen.getByTestId("script-run"));
    await waitFor(() => expect(screen.getByTestId("script-cancel")).toBeInTheDocument());

    fireEvent.click(screen.getAllByTestId("script-row-select")[1]);
    expect(screen.getByRole("heading", { name: "disk" })).toBeInTheDocument();
    expect(screen.queryByTestId("script-cancel")).not.toBeInTheDocument();
    expect(screen.getByTestId("script-run")).not.toHaveTextContent("Running...");
    expect(screen.getByTestId("script-run")).toBeDisabled();
    expect(screen.getByText("Another script is running.")).toBeInTheDocument();
  });

  it("deletes a script only after confirming", async () => {
    respond({ get_scripts: () => [script], delete_script: () => null });
    renderInPanel(<ScriptsView />);
    fireEvent.click(await screen.findByTestId("script-row-delete"));
    expect(mockInvoke).not.toHaveBeenCalledWith("delete_script", expect.anything());
    fireEvent.click(screen.getByTestId("script-delete-dialog-confirm"));
    await waitFor(() => expect(mockInvoke).toHaveBeenCalledWith("delete_script", { id: "s1" }));
    expect(await screen.findByText("No scripts yet")).toBeInTheDocument();
  });

  it("asks before replacing an editor with unsaved changes", async () => {
    respond({ get_scripts: () => [script, { ...script, id: "s2", name: "other" }] });
    renderInPanel(<ScriptsView />);
    const [first, second] = await screen.findAllByTestId("script-row-edit");
    fireEvent.click(first);
    fireEvent.change(await screen.findByTestId("script-form-body"), { target: { value: "id" } });
    fireEvent.click(second);
    expect(await screen.findByText("Discard unsaved changes?")).toBeInTheDocument();
    expect(screen.getByTestId("script-form-name")).toHaveValue("uptime");
    fireEvent.click(screen.getByRole("button", { name: "Discard" }));
    await waitFor(() => expect(screen.getByTestId("script-form-name")).toHaveValue("other"));
  });

  it("asks before leaving the view with unsaved changes", async () => {
    respond({ get_scripts: () => [script] });
    useViewStore.setState({ view: "scripts", leaveGuard: null });
    renderInPanel(<ScriptsView />);
    fireEvent.click(await screen.findByTestId("script-row-edit"));
    fireEvent.change(await screen.findByTestId("script-form-body"), { target: { value: "id" } });

    act(() => useViewStore.getState().setView("connections"));
    expect(await screen.findByTestId("script-discard")).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("script-discard-cancel"));
    await waitFor(() => expect(screen.queryByTestId("script-discard")).not.toBeInTheDocument());
    expect(useViewStore.getState().view).toBe("scripts");
    expect(screen.getByTestId("script-form-body")).toHaveValue("id");

    act(() => useViewStore.getState().setView("connections"));
    fireEvent.click(await screen.findByTestId("script-discard-confirm"));
    await waitFor(() => expect(useViewStore.getState().view).toBe("connections"));
    expect(screen.queryByTestId("script-form")).not.toBeInTheDocument();
    expect(useViewStore.getState().leaveGuard).toBeNull();
  });

  it("leaves at once when the editor is clean", async () => {
    respond({ get_scripts: () => [script] });
    useViewStore.setState({ view: "scripts", leaveGuard: null });
    renderInPanel(<ScriptsView />);
    fireEvent.click(await screen.findByTestId("script-row-edit"));
    await screen.findByTestId("script-form");
    act(() => useViewStore.getState().setView("logs"));
    expect(useViewStore.getState().view).toBe("logs");
    expect(screen.queryByTestId("script-discard")).not.toBeInTheDocument();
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
});
