import { describe, it, expect, vi, beforeEach } from "vitest";
import { act, screen, fireEvent, waitFor, within } from "@testing-library/react";
import { ScriptsView } from "@/components/views/ScriptsView";
import { invoke } from "@/lib/tauri";
import { COMMAND_ID, SCRIPT_HOSTS_AT_ONCE, useScriptsStore } from "@/store/useScriptsStore";
import { useConnectionsStore } from "@/store/useConnectionsStore";
import { useSnippetsStore } from "@/store/useSnippetsStore";
import { useViewStore } from "@/store/useViewStore";
import type { Connection, Script, ScriptResult } from "@/types";
import { renderInPanel } from "./panel";
import userEvent from "@testing-library/user-event";
import { chooseFromItemMenu } from "./itemMenu";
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
      hostAsked: null,
      selectedId: null,
      command: { body: "", platform: "posix" },
    });
    useConnectionsStore.setState({ connections });
    // As in the app: the view on screen. Another one forgets the row picked.
    useViewStore.setState({ view: "scripts", leaveGuard: null });
  });

  it("creates a script in the side panel beside the list", async () => {
    respond({
      get_scripts: () => [],
      add_script: (args) => ({ id: "new", ...(args!.input as object) }),
    });
    const { slot } = renderInPanel(<ScriptsView />);
    expect(await screen.findByText("No scripts yet")).toBeInTheDocument();
    // With no script, the command to run once is what the view shows.
    expect(screen.getByTestId("command-row-select")).toHaveAttribute("aria-current", "true");
    expect(screen.getByLabelText("Command *")).toBeInTheDocument();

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
    // A click on Create: the browser's own "fill in this field" must not stop the form's checks.
    fireEvent.click(await screen.findByTestId("script-form-submit"));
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
    await chooseFromItemMenu(await screen.findByTestId("script-row-more"), "script-row-edit");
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
    await screen.findByTestId("script-row");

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
              rejection(hostKeyMismatch("db", 22, "SHA256:new", "The key db:22 sent is not the one on record.")),
            )
          : ok(""),
    });
    renderInPanel(<ScriptsView />);
    await screen.findByTestId("script-row");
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
    await screen.findByTestId("script-row");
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

  it("shows another script's run area as waiting, not running, and offers no Cancel there", async () => {
    const other: Script = { ...script, id: "s2", name: "disk" };
    respond({
      get_scripts: () => [script, other],
      begin_script_run: () => 5,
      run_script: () => new Promise(() => {}),
    });
    renderInPanel(<ScriptsView />);
    await screen.findAllByTestId("script-row");
    fireEvent.click(screen.getByTestId("script-hosts-all"));
    fireEvent.click(screen.getByTestId("script-run"));
    await waitFor(() => expect(screen.getByTestId("script-cancel")).toBeInTheDocument());

    fireEvent.click(screen.getAllByTestId("script-row-select")[1]);
    expect(screen.getByRole("heading", { name: "disk" })).toBeInTheDocument();
    expect(screen.queryByTestId("script-cancel")).not.toBeInTheDocument();
    expect(screen.getByTestId("script-run")).not.toHaveTextContent("Running…");
    expect(screen.getByTestId("script-run")).toBeDisabled();
    expect(screen.getByText("Another script is running.")).toBeInTheDocument();
  });

  it("deletes a script only after confirming", async () => {
    respond({ get_scripts: () => [script], delete_script: () => null });
    renderInPanel(<ScriptsView />);
    await chooseFromItemMenu(await screen.findByTestId("script-row-more"), "script-row-delete");
    expect(mockInvoke).not.toHaveBeenCalledWith("delete_script", expect.anything());
    fireEvent.click(screen.getByTestId("script-delete-dialog-confirm"));
    await waitFor(() => expect(mockInvoke).toHaveBeenCalledWith("delete_script", { id: "s1" }));
    expect(await screen.findByText("No scripts yet")).toBeInTheDocument();
    expect(screen.getByTestId("command-body")).toBeInTheDocument();
  });

  it("asks before replacing an editor with unsaved changes", async () => {
    respond({ get_scripts: () => [script, { ...script, id: "s2", name: "other" }] });
    renderInPanel(<ScriptsView />);
    const [first, second] = await screen.findAllByTestId("script-row-more");
    await chooseFromItemMenu(first, "script-row-edit");
    fireEvent.change(await screen.findByTestId("script-form-body"), { target: { value: "id" } });
    await chooseFromItemMenu(second, "script-row-edit");
    expect(await screen.findByText("Discard unsaved changes?")).toBeInTheDocument();
    expect(screen.getByTestId("script-form-name")).toHaveValue("uptime");
    fireEvent.click(screen.getByRole("button", { name: "Discard" }));
    await waitFor(() => expect(screen.getByTestId("script-form-name")).toHaveValue("other"));
  });

  it("asks before leaving the view with unsaved changes", async () => {
    respond({ get_scripts: () => [script] });
    useViewStore.setState({ view: "scripts", leaveGuard: null });
    renderInPanel(<ScriptsView />);
    await chooseFromItemMenu(await screen.findByTestId("script-row-more"), "script-row-edit");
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
    await chooseFromItemMenu(await screen.findByTestId("script-row-more"), "script-row-edit");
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
    respond({ get_scripts: () => [] });
    renderInPanel(<ScriptsView />);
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

  describe("the command to run once", () => {
    const type = (value: string) =>
      fireEvent.change(screen.getByTestId("command-body"), { target: { value } });

    it("runs what was typed on the picked hosts, and saves nothing", async () => {
      respond({ get_scripts: () => [], begin_script_run: () => 7, run_command: () => ok("up 3 days\n") });
      renderInPanel(<ScriptsView />);
      await waitFor(() => expect(mockInvoke).toHaveBeenCalledWith("get_scripts"));
      fireEvent.click(screen.getByTestId("script-hosts-all"));
      // Hosts alone are not enough: there is nothing to run yet.
      expect(screen.getByTestId("script-run")).toHaveTextContent("Run on 2 hosts");
      expect(screen.getByTestId("script-run")).toBeDisabled();
      type("  \n");
      expect(screen.getByTestId("script-run")).toBeDisabled();
      expect(screen.getByTestId("command-save-script")).toBeDisabled();
      expect(screen.getByTestId("command-save-snippet")).toBeDisabled();

      type("uptime");
      fireEvent.click(screen.getByTestId("command-platform-windows"));
      fireEvent.click(screen.getByTestId("script-run"));
      await waitFor(() =>
        expect(screen.getAllByTestId("script-result").map((r) => r.getAttribute("data-status"))).toEqual([
          "success",
          "success",
        ]),
      );
      for (const connectionId of ["a", "b"]) {
        expect(mockInvoke).toHaveBeenCalledWith("run_command", {
          input: { body: "uptime", platform: "windows" },
          connectionId,
          run: 7,
        });
      }
      expect(screen.getAllByTestId("script-result-stdout")[0]).toHaveTextContent("up 3 days");
      expect(useScriptsStore.getState().run?.scriptId).toBe(COMMAND_ID);
      expect(mockInvoke).not.toHaveBeenCalledWith("run_script", expect.anything());
      expect(mockInvoke).not.toHaveBeenCalledWith("add_script", expect.anything());
    });

    it("takes the keyboard when it is asked for, not when it shows for want of a script", async () => {
      respond({ get_scripts: () => [] });
      const first = renderInPanel(<ScriptsView />);
      await waitFor(() => expect(mockInvoke).toHaveBeenCalledWith("get_scripts"));
      // Shown because there is no script: the keyboard stays where it was.
      expect(screen.getByTestId("command-body")).not.toHaveFocus();
      // Its row picked while it shows: the field is there to take it.
      fireEvent.click(screen.getByTestId("command-row-select"));
      expect(screen.getByTestId("command-body")).toHaveFocus();
      first.unmount();

      // Picked from a script, or asked for by a connection's menu: it takes the keyboard as it appears.
      respond({ get_scripts: () => [script] });
      useScriptsStore.setState({ scripts: [script], selectedId: null });
      renderInPanel(<ScriptsView />);
      await screen.findByRole("heading", { name: script.name });
      fireEvent.click(screen.getByTestId("command-row-select"));
      expect(screen.getByTestId("command-body")).toHaveFocus();
    });

    it("stays on the command typed while the scripts were still loading", async () => {
      let loaded: (scripts: Script[]) => void = () => {};
      respond({ get_scripts: () => new Promise((resolve) => (loaded = resolve)) });
      renderInPanel(<ScriptsView />);
      type("upt");
      await act(async () => loaded([script]));
      await screen.findByTestId("script-row");
      // The first script did not take the field away.
      expect(screen.getByTestId("command-body")).toHaveValue("upt");
      expect(screen.queryByRole("heading", { name: script.name })).not.toBeInTheDocument();
    });

    it("says which text the results are of, since the field can change after the run", async () => {
      respond({ get_scripts: () => [], begin_script_run: () => 1, run_command: () => ok("up\n") });
      renderInPanel(<ScriptsView />);
      fireEvent.click(screen.getByTestId("script-hosts-all"));
      type("uptime\nid");
      expect(screen.queryByTestId("command-ran")).not.toBeInTheDocument();
      fireEvent.click(screen.getByTestId("script-run"));
      await screen.findAllByTestId("script-result");
      expect(screen.getByTestId("command-ran")).toHaveTextContent("Results of uptime …");
      type("hostname");
      expect(screen.getByTestId("command-ran")).toHaveTextContent("Results of uptime …");
    });

    it("gives every host the command as it was when the run started", async () => {
      const finish: Record<string, (r: ScriptResult) => void> = {};
      respond({
        begin_script_run: () => 1,
        run_command: (args) => new Promise((resolve) => (finish[args!.connectionId as string] = resolve)),
      });
      useScriptsStore.getState().setCommand({ body: "id" });
      const steps = Array.from({ length: SCRIPT_HOSTS_AT_ONCE + 1 }, (_, i) => ({
        connectionId: `h${i}`,
        connectionName: `host ${i}`,
        status: "pending" as const,
      }));
      const running = useScriptsStore.getState().runScript(COMMAND_ID, steps);
      await waitFor(() => expect(Object.keys(finish)).toHaveLength(SCRIPT_HOSTS_AT_ONCE));
      useScriptsStore.getState().setCommand({ body: "rm -rf /tmp/x" });
      for (let i = 0; i < steps.length; i++) {
        await waitFor(() => expect(finish[`h${i}`]).toBeDefined());
        finish[`h${i}`](ok(""));
      }
      await running;
      const sent = mockInvoke.mock.calls.filter(([cmd]) => cmd === "run_command");
      expect(sent).toHaveLength(steps.length);
      for (const [, args] of sent) {
        expect((args as { input: unknown }).input).toEqual({ body: "id", platform: "posix" });
      }
    });

    it("says under the field that a command is too large, and does not run it", async () => {
      respond({ get_scripts: () => [] });
      renderInPanel(<ScriptsView />);
      fireEvent.click(screen.getByTestId("script-hosts-all"));
      type("x".repeat(256 * 1024));
      expect(screen.getByTestId("script-run")).toBeEnabled();
      type("x".repeat(256 * 1024 + 1));
      expect(screen.getByText("Command must be 256 KiB or smaller")).toHaveAttribute("id", "command-body-error");
      const field = screen.getByTestId("command-body");
      expect(field).toHaveAttribute("aria-invalid", "true");
      expect(field).toHaveAttribute("aria-describedby", "command-body-error");
      expect(field).toHaveAttribute("aria-required", "true");
      expect(screen.getByTestId("script-run")).toBeDisabled();
    });

    it("is the first row, with a script still the one shown first", async () => {
      respond({ get_scripts: () => [script] });
      const view = renderInPanel(<ScriptsView />);
      await screen.findByRole("heading", { name: "uptime" });
      const rows = within(screen.getByTestId("script-list")).getAllByRole("listitem");
      expect(rows[0]).toHaveAttribute("data-testid", "command-row");
      expect(rows[0]).toHaveTextContent("CommandRun once, not saved");
      // Nothing to edit or delete: it is not saved.
      expect(within(rows[0]).getAllByRole("button")).toHaveLength(1);
      expect(screen.queryByTestId("command-body")).not.toBeInTheDocument();

      fireEvent.click(screen.getByTestId("command-row-select"));
      expect(screen.queryByRole("heading", { name: "uptime" })).not.toBeInTheDocument();
      expect(screen.getByRole("radio", { name: "Linux, macOS, BSD" })).toBeChecked();
      type("df -h");

      // The text is kept while a script is looked at, and on another view.
      fireEvent.click(screen.getByTestId("script-row-select"));
      expect(screen.getByRole("heading", { name: "uptime" })).toBeInTheDocument();
      fireEvent.click(screen.getByTestId("command-row-select"));
      expect(screen.getByTestId("command-body")).toHaveValue("df -h");
      view.unmount();
      act(() => useViewStore.getState().setView("connections"));
      act(() => useViewStore.getState().setView("scripts"));
      renderInPanel(<ScriptsView />);
      expect(screen.getByRole("heading", { name: "uptime" })).toBeInTheDocument();
      expect(useScriptsStore.getState().command.body).toBe("df -h");
    });

    it("is shown first after a run of it", async () => {
      respond({ get_scripts: () => [script] });
      useScriptsStore.setState({
        scripts: [script],
        command: { body: "id", platform: "posix" },
        run: {
          scriptId: COMMAND_ID,
          runNumber: 1,
          steps: [{ connectionId: "b", connectionName: "db", status: "success", result: ok("uid=0\n") }],
        },
      });
      renderInPanel(<ScriptsView />);
      expect(screen.getByTestId("command-body")).toHaveValue("id");
      expect(screen.getByTestId("script-result")).toHaveAttribute("data-name", "db");
      expect(screen.getByTestId("script-run")).toHaveTextContent("Run on 1 host");
    });

    it("waits while a script runs", async () => {
      respond({ get_scripts: () => [script], begin_script_run: () => 5, run_script: () => new Promise(() => {}) });
      renderInPanel(<ScriptsView />);
      await screen.findByTestId("script-row");
      fireEvent.click(screen.getByTestId("script-hosts-all"));
      fireEvent.click(screen.getByTestId("script-run"));
      await waitFor(() => expect(screen.getByTestId("script-cancel")).toBeInTheDocument());

      fireEvent.click(screen.getByTestId("command-row-select"));
      type("id");
      fireEvent.click(screen.getByTestId("script-hosts-all"));
      expect(screen.getByTestId("script-run")).toBeDisabled();
      expect(screen.queryByTestId("script-cancel")).not.toBeInTheDocument();
      expect(screen.getByText("Another script is running.")).toBeInTheDocument();
    });

    it("saves it as a script: the editor opens with it, and the new script is selected", async () => {
      respond({
        get_scripts: () => [script],
        add_script: (args) => ({ id: "new", ...(args!.input as object) }),
      });
      const { slot } = renderInPanel(<ScriptsView />);
      await screen.findByTestId("script-row");
      fireEvent.click(screen.getByTestId("command-row-select"));
      type("Get-Date");
      fireEvent.click(screen.getByTestId("command-platform-windows"));
      fireEvent.click(screen.getByTestId("command-save-script"));

      const form = await screen.findByTestId("script-form");
      expect(slot()).toContainElement(form);
      expect(screen.getByRole("heading", { name: "New Script" })).toBeInTheDocument();
      expect(screen.getByTestId("script-form-name")).toHaveValue("");
      expect(screen.getByTestId("script-form-body")).toHaveValue("Get-Date");
      expect(screen.getByTestId("script-form-platform-windows")).toBeChecked();
      expect(screen.getByTestId("script-form-interpreter")).toHaveValue("powershell");

      fireEvent.change(screen.getByTestId("script-form-name"), { target: { value: "date" } });
      fireEvent.click(screen.getByTestId("script-form-submit"));
      await waitFor(() =>
        expect(mockInvoke).toHaveBeenCalledWith("add_script", {
          input: { name: "date", platform: "windows", interpreter: "powershell", body: "Get-Date" },
        }),
      );
      await waitFor(() => expect(screen.queryByTestId("script-form")).not.toBeInTheDocument());
      expect(await screen.findByRole("heading", { name: "date" })).toBeInTheDocument();
      expect(useScriptsStore.getState().command).toEqual({ body: "Get-Date", platform: "windows" });

      // New is still a blank form.
      fireEvent.click(screen.getByTestId("add-script-button"));
      expect(await screen.findByTestId("script-form-body")).toHaveValue("");
      expect(screen.getByTestId("script-form-platform-posix")).toBeChecked();
    });

    it("closes the prefilled editor without asking, since the command is still there", async () => {
      respond({ get_scripts: () => [] });
      renderInPanel(<ScriptsView />);
      type("uptime");
      fireEvent.click(screen.getByTestId("command-save-script"));
      await screen.findByTestId("script-form");
      fireEvent.click(screen.getByTestId("script-form-cancel"));
      await waitFor(() => expect(screen.queryByTestId("script-form")).not.toBeInTheDocument());
      expect(screen.queryByTestId("script-discard")).not.toBeInTheDocument();
      expect(screen.getByTestId("command-body")).toHaveValue("uptime");
    });

    it("saves it as a snippet in the Snippets view, once that view shows", async () => {
      respond({ get_scripts: () => [] });
      useViewStore.setState({ view: "scripts", leaveGuard: null });
      useSnippetsStore.setState({ commandAsked: null });
      renderInPanel(<ScriptsView />);
      type("tail -f /var/log/syslog");

      // A form with unsaved changes can keep the user here: nothing is asked of the other view yet.
      const guard = vi.fn();
      useViewStore.setState({ leaveGuard: guard });
      fireEvent.click(screen.getByTestId("command-save-snippet"));
      expect(useViewStore.getState().view).toBe("scripts");
      expect(useSnippetsStore.getState().commandAsked).toBeNull();

      act(() => guard.mock.calls[0][0]());
      expect(useViewStore.getState().view).toBe("snippets");
      expect(useSnippetsStore.getState().commandAsked).toBe("tail -f /var/log/syslog");
      expect(useScriptsStore.getState().command.body).toBe("tail -f /var/log/syslog");
    });
  });
});
