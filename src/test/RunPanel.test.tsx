import { useToastStore } from "@/store/useToastStore";
import { useTerminalsStore } from "@/store/useTerminalsStore";
import { describe, it, expect, vi, beforeEach, onTestFinished } from "vitest";
import { act, screen, fireEvent, waitFor, within } from "@testing-library/react";
import { RunPanel } from "@/components/scripts/RunPanel";
import { invoke } from "@/lib/tauri";
import { type RunPanelRequest, COMMAND_ID, SCRIPT_HOSTS_AT_ONCE, useScriptsStore } from "@/store/useScriptsStore";
import { useConnectionsStore } from "@/store/useConnectionsStore";
import { useSnippetsStore } from "@/store/useSnippetsStore";
import { useViewStore } from "@/store/useViewStore";
import type { Connection, ScriptResult } from "@/types";
import { renderInPanel } from "./panel";

vi.mock("@/lib/tauri", () => ({
  invoke: vi.fn(),
}));

const mockInvoke = vi.mocked(invoke);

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

describe("RunPanel", () => {
  beforeEach(() => {
    mockInvoke.mockReset();
    respond({});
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
    useViewStore.setState({ view: "snippets", leaveGuard: null });
  });


    const openPanel = (request: RunPanelRequest = { hosts: [] }) => {
      useScriptsStore.setState({ panel: request });
      return renderInPanel(<RunPanel request={request} />);
    };
    const ticked = () =>
      screen
        .getAllByTestId("script-host")
        .filter((row) => within(row).getByRole("checkbox").getAttribute("data-state") === "checked")
        .map((row) => row.getAttribute("data-name"));
    const type = (value: string) =>
      fireEvent.change(screen.getByTestId("command-body"), { target: { value } });

    it("runs what was typed on the picked hosts, and saves nothing", async () => {
      respond({ get_scripts: () => [], begin_script_run: () => 7, run_command: () => ok("up 3 days\n") });
      openPanel();
      fireEvent.click(screen.getByTestId("script-hosts-all"));
      // Hosts alone are not enough: there is nothing to run yet.
      expect(screen.getByTestId("script-run-hosts")).toHaveTextContent("on 2 hosts");
      expect(screen.getByTestId("script-run")).toBeDisabled();
      type("  \n");
      expect(screen.getByTestId("script-run")).toBeDisabled();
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

    describe("what is picked never changes by itself", () => {
      const reboot = { id: "s1", name: "aaa-reboot", command: "reboot", tags: [] };
      const disk = { id: "s2", name: "disk", command: "df -h", tags: [] };

      it("stays on the command to type when the snippets come in", async () => {
        useSnippetsStore.setState({ snippets: [] });
        respond({ get_snippets: () => [reboot, disk] });
        openPanel({ hosts: ["a"] });
        type("id");
        expect(await screen.findByTestId("run-what")).toHaveTextContent("A command to type");
        expect(screen.getByTestId("command-body")).toHaveValue("id");
      });

      it("has nothing to run once the one picked is deleted", async () => {
        respond({ get_snippets: () => [reboot, disk] });
        openPanel({ hosts: ["a", "b"], pick: "s2" });
        expect(await screen.findByTestId("script-run")).toBeEnabled();
        act(() => useSnippetsStore.setState({ snippets: [reboot] }));
        expect(screen.queryByTestId("script-run")).toBeNull();
        expect(screen.getByTestId("run-what-gone")).toHaveTextContent("This snippet was deleted");
      });

      it("does not call it deleted when the snippets could not be loaded", async () => {
        useSnippetsStore.setState({ snippets: [] });
        respond({
          get_snippets: () => {
            throw new Error("disk error");
          },
        });
        openPanel({ hosts: ["a"], pick: "s2" });
        expect(await screen.findByTestId("run-panel-load-error")).toHaveTextContent("disk error");
        expect(await screen.findByTestId("run-what")).toBeInTheDocument();
        expect(screen.queryByTestId("run-what-gone")).toBeNull();
      });
    });

    it("says which text the results are of, since the field can change after the run", async () => {
      respond({ get_scripts: () => [], begin_script_run: () => 1, run_command: () => ok("up\n") });
      openPanel();
      fireEvent.click(screen.getByTestId("script-hosts-all"));
      type("uptime\nid");
      expect(screen.queryByTestId("command-ran")).not.toBeInTheDocument();
      fireEvent.click(screen.getByTestId("script-run"));
      await screen.findAllByTestId("script-result");
      expect(screen.getByTestId("command-ran")).toHaveTextContent("Results of uptime …");
      type("hostname");
      expect(screen.getByTestId("command-ran")).toHaveTextContent("Results of uptime …");
    });

    it("brings the Run row and the results up when a run starts, once: not as its output comes in, nor for a terminal", async () => {
      const finish: Record<string, (r: ScriptResult) => void> = {};
      respond({
        get_scripts: () => [],
        begin_script_run: () => 1,
        run_command: (args) => new Promise((resolve) => (finish[args!.connectionId as string] = resolve)),
      });
      const scrolled = vi.fn();
      const spy = vi.spyOn(Element.prototype, "scrollIntoView").mockImplementation(function (this: Element, arg) {
        scrolled(this, arg);
      });
      onTestFinished(() => spy.mockRestore());
      openPanel({ hosts: ["a", "b"] });
      type("uptime");
      fireEvent.click(screen.getByTestId("run-where-results"));
      fireEvent.click(screen.getByTestId("script-run"));
      await screen.findAllByTestId("script-result");
      // The Run row at the top of the panel, which is what scrolls: Cancel in sight, the results under it.
      expect(scrolled).toHaveBeenCalledTimes(1);
      expect(scrolled).toHaveBeenCalledWith(screen.getByTestId("run-row"), { block: "start" });
      expect(screen.getByTestId("run-row").nextElementSibling).toBe(screen.getByTestId("run-results"));
      expect(screen.getByTestId("run-results").firstElementChild).toBe(screen.getByTestId("command-ran"));

      // The reader may have scrolled away: what comes in leaves the panel where it is.
      await waitFor(() => expect(Object.keys(finish)).toHaveLength(2));
      finish.a(ok("up\n"));
      await waitFor(() => expect(screen.getAllByTestId("script-result")[0]).toHaveAttribute("data-status", "success"));
      finish.b(ok("up\n"));
      await waitFor(() => expect(useScriptsStore.getState().running).toBe(false));
      expect(scrolled).toHaveBeenCalledTimes(1);

      // A run in terminals leaves the panel: the old results do not move.
      fireEvent.click(screen.getByTestId("run-where-terminal"));
      fireEvent.click(screen.getByTestId("script-run"));
      expect(scrolled).toHaveBeenCalledTimes(1);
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
      const running = useScriptsStore.getState().runScript(COMMAND_ID, steps, useScriptsStore.getState().command);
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
      openPanel();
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

    it("opens a terminal for one host and gathers the results of several, unless told otherwise", () => {
      const connect = vi.fn().mockResolvedValue(undefined);
      useTerminalsStore.setState({ connect });
      openPanel({ hosts: ["b"] });
      expect(ticked()).toEqual(["db"]);
      type("uptime");
      expect(screen.getByTestId("run-where-terminal")).toBeChecked();
      fireEvent.click(screen.getByTestId("script-hosts-all"));
      expect(screen.getByTestId("run-where-results")).toBeChecked();
      // A choice made here outlives a change of hosts.
      fireEvent.click(screen.getByTestId("run-where-terminal"));
      fireEvent.click(screen.getByTestId("script-run"));
      expect(connect.mock.calls.map(([host, options]) => [host.name, options])).toEqual([
        ["web", { mode: "tab", run: { text: "uptime\r", closeOnSuccess: false }, onRunNotSent: expect.any(Function) }],
        ["db", { mode: "tab", run: { text: "uptime\r", closeOnSuccess: false }, onRunNotSent: expect.any(Function) }],
      ]);
      expect(mockInvoke).not.toHaveBeenCalledWith("run_command", expect.anything());
      // The terminals are what to look at now; the command can still be kept.
      expect(useScriptsStore.getState().panel).toBeNull();
      act(() => useToastStore.getState().toast!.action!.run());
      expect(useScriptsStore.getState().panel).toMatchObject({ hosts: ["a", "b"], save: true });
    });

    it("types a command in one host's terminal without running it", () => {
      const connect = vi.fn().mockResolvedValue(undefined);
      useTerminalsStore.setState({ connect });
      useToastStore.setState({ toast: null });
      openPanel({ hosts: ["a"] });
      type("kubectl logs \n");
      fireEvent.click(screen.getByTestId("run-where-typed"));
      expect(screen.getByTestId("script-run")).toHaveTextContent("Type");
      // What cannot be typed is refused: it never falls back to running.
      for (const [text, why] of [["one\ntwo", "several lines"], ["a\tb", "a tab"], ["uptime\t", "a tab"]]) {
        type(text);
        expect(screen.getByTestId("run-where-typed")).toBeChecked();
        expect(screen.getByTestId("run-where-problem")).toHaveTextContent(why);
        expect(screen.getByTestId("script-run")).toBeDisabled();
      }
      type("kubectl logs \n");
      fireEvent.click(screen.getByTestId("script-hosts-all"));
      expect(screen.getByTestId("run-where-typed")).toBeChecked();
      expect(screen.getByTestId("run-where-problem")).toHaveTextContent("one host only");
      expect(screen.getByTestId("script-run")).toBeDisabled();
      fireEvent.click(within(screen.getAllByTestId("script-host")[1]).getByRole("checkbox"));
      fireEvent.click(screen.getByTestId("script-run"));
      expect(connect).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: "a" }), {
        mode: "tab",
        // No Enter: that is the user's.
        run: { text: "kubectl logs " },
        onRunNotSent: expect.any(Function),
      });
      expect(useScriptsStore.getState().panel).toBeNull();
      expect(useToastStore.getState().toast).toBeNull();
      // It did not run, so it is not in the history.
      expect(mockInvoke.mock.calls.some(([cmd]) => String(cmd).includes("run_history"))).toBe(false);
    });

    it("keeps typing without running when another item is picked", async () => {
      const snippet = { id: "t", name: "list", command: "ls" };
      respond({ get_snippets: () => [snippet] });
      openPanel({ hosts: ["a"] });
      fireEvent.click(screen.getByTestId("run-where-typed"));
      Element.prototype.scrollIntoView ??= () => {};
      fireEvent.click(await screen.findByTestId("run-what"));
      fireEvent.click(await screen.findByRole("option", { name: "list" }));
      expect(await screen.findByTestId("snippet-command-preview")).toHaveTextContent("ls");
      expect(screen.getByTestId("run-where-typed")).toBeChecked();
      expect(screen.getByTestId("script-run")).toHaveTextContent("Type");
    });

    it("closes the terminal on success only when asked, and only for a command that can", () => {
      const connect = vi.fn().mockResolvedValue(undefined);
      useTerminalsStore.setState({ connect });
      openPanel({ hosts: ["a"] });
      type("uptime &");
      expect(screen.getByTestId("run-close-on-success")).toBeDisabled();
      type("uptime");
      fireEvent.click(screen.getByTestId("run-close-on-success"));
      fireEvent.click(screen.getByTestId("script-run"));
      expect(connect).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: "a" }), {
        mode: "tab",
        run: { text: "uptime && exit\r", closeOnSuccess: true },
        onRunNotSent: expect.any(Function),
      });
    });

    it("saves the command as a snippet without leaving", async () => {
      respond({
        get_snippets: () => [{ id: "t", name: "taken", command: "id" }],
        add_snippet: (args) => ({ id: "new", ...(args!.input as object) }),
      });
      openPanel();
      await waitFor(() => expect(useSnippetsStore.getState().snippets).toHaveLength(1));
      type("df -h");
      fireEvent.click(screen.getByTestId("command-save-snippet"));
      fireEvent.click(screen.getByTestId("command-save-submit"));
      expect(screen.getByText("Name is required")).toHaveAttribute("id", "command-save-error");
      fireEvent.change(screen.getByTestId("command-save-name"), { target: { value: "taken" } });
      fireEvent.click(screen.getByTestId("command-save-submit"));
      expect(screen.getByText('A snippet named "taken" already exists')).toBeInTheDocument();
      fireEvent.change(screen.getByTestId("command-save-name"), { target: { value: "disk" } });
      fireEvent.click(screen.getByTestId("command-save-submit"));
      expect(await screen.findByTestId("command-saved")).toHaveTextContent("Saved as the snippet disk.");
      expect(mockInvoke).toHaveBeenCalledWith("add_snippet", { input: { name: "disk", command: "df -h" } });
      expect(screen.getByTestId("command-body")).toHaveValue("df -h");
    });

    it("starts on a saved snippet, asks for its variables and sends them filled in", async () => {
      const snippet = { id: "t", name: "tail", command: "tail {{file}}" };
      respond({ get_snippets: () => [snippet], begin_script_run: () => 1, run_command: () => ok("x") });
      useSnippetsStore.setState({ snippets: [snippet] });
      openPanel({ hosts: ["a", "b"], pick: "t" });
      expect(await screen.findByTestId("snippet-command-preview")).toHaveTextContent("tail {{file}}");
      expect(ticked()).toEqual(["web", "db"]);
      fireEvent.click(screen.getByTestId("script-run"));
      expect(screen.getByText("Enter a value")).toBeInTheDocument();
      expect(mockInvoke).not.toHaveBeenCalledWith("run_command", expect.anything());
      fireEvent.change(screen.getByTestId("snippet-variable"), { target: { value: "/var/log/x" } });
      fireEvent.click(screen.getByTestId("script-run"));
      await waitFor(() =>
        expect(mockInvoke).toHaveBeenCalledWith("run_command", {
          input: { body: "tail /var/log/x", platform: "posix" },
          connectionId: "b",
          run: 1,
        }),
      );
    });
});
