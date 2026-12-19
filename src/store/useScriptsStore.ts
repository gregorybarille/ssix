import { create } from "zustand";
import type { CommandInput, Connection, Script, ScriptInput, ScriptPlatform, ScriptResult } from "@/types";
import { invoke } from "@/lib/tauri";
import { runAsync, runAsyncRethrow } from "@/lib/asyncAction";
import { toCommandError } from "@/lib/errors";
import { scriptStatus, type ScriptRunStep } from "@/lib/scripts";

/**
 * How many hosts of a run are connected to at the same time; the others wait
 * their turn. Each takes a thread of the backend's pool for as long as its
 * script runs.
 */
export const SCRIPT_HOSTS_AT_ONCE = 32;

/** Stands for the command that is not saved, where a script's id goes. Saved scripts have UUIDs. */
export const COMMAND_ID = "command";

/** What a host that never started comes back with once its run was cancelled, as the backend answers it. */
const CANCELLED_BEFORE_START: ScriptResult = {
  stdout: "",
  stderr: "",
  exit_code: null,
  exit_signal: null,
  duration_ms: 0,
  truncated: false,
  timed_out: false,
  cancelled: true,
  end: "cancelled",
};

/** The run whose cancel the backend took: its hosts still waiting are not sent. One run goes at a time. */
let cancelledRun: number | null = null;

interface ScriptRun {
  /** A saved script's or snippet's id, or `COMMAND_ID`. */
  scriptId: string;
  /** The backend's number for this run, which `cancel_script_run` takes. */
  runNumber: number | null;
  steps: ScriptRunStep[];
  /** The text a run of the command sent: the field may say something else since. */
  commandRan?: string;
}

export interface RunPanelRequest {
  hosts: string[];
  /** The saved snippet or script it starts on, else a command to type. */
  pick?: string;
  /** Ask at once for the name to save the command under. */
  save?: boolean;
  /** A run to ask for again: on `hosts` even when none is left, read and shown as it was. */
  again?: { platform: ScriptPlatform; where: "terminal" | "results" };
  /** Numbers the openings: asking again on the same hosts starts the panel afresh. */
  opening?: number;
}

interface ScriptsState {
  scripts: Script[];
  isLoading: boolean;
  /** Why the last `fetchScripts` failed. Mutations report to their caller. */
  error: string | null;
  /** The latest run, kept while the user is on another view. */
  run: ScriptRun | null;
  running: boolean;
  /** Cancel was asked for and hosts are still stopping. */
  cancelling: boolean;
  /** The Run panel, while it is open: the hosts it was asked for, and what it starts on. */
  panel: RunPanelRequest | null;
  /** Close a run's terminal when its command succeeds: the last choice, kept until the app closes. */
  closeOnSuccess: boolean;
  /** The command to run once, kept while the user is on another view. */
  command: CommandInput;
  setCommand: (patch: Partial<CommandInput>) => void;
  fetchScripts: () => Promise<void>;
  addScript: (input: ScriptInput) => Promise<Script>;
  updateScript: (id: string, input: ScriptInput) => Promise<Script>;
  deleteScript: (id: string) => Promise<void>;
  /**
   * Run the saved script `id` on every step's host, `SCRIPT_HOSTS_AT_ONCE` at a
   * time; resolves when all finish. With `command` that text runs instead, and
   * `id` is the snippet it came from, or `COMMAND_ID`. Resolves to how each
   * host went, also when the item was deleted meanwhile; to none if it never started.
   */
  runScript: (id: string, steps: ScriptRunStep[], command?: CommandInput) => Promise<ScriptRunStep[]>;
  /** Forget the results of a deleted item, stopping its run if it is still going. */
  forgetRun: (id: string) => Promise<void>;
  /**
   * Stop every host of the current run that is still going: each gets
   * SIGTERM and comes back as cancelled. Hosts already done keep their result.
   */
  cancelRun: () => Promise<void>;
}

export const useScriptsStore = create<ScriptsState>((set, get) => ({
  scripts: [],
  isLoading: false,
  error: null,
  run: null,
  running: false,
  cancelling: false,
  panel: null,
  closeOnSuccess: false,
  command: { body: "", platform: "posix" },

  setCommand: (patch) => set((state) => ({ command: { ...state.command, ...patch } })),

  fetchScripts: () =>
    runAsync(set, async () => {
      const scripts = await invoke<Script[]>("get_scripts");
      set({ scripts });
    }).then(() => undefined),

  addScript: (input) =>
    runAsyncRethrow(set, async () => {
      const script = await invoke<Script>("add_script", { input });
      set((state) => ({ scripts: [...state.scripts, script] }));
      return script;
    }, { recordError: false }),

  updateScript: (id, input) =>
    runAsyncRethrow(set, async () => {
      const script = await invoke<Script>("update_script", { id, input });
      set((state) => ({ scripts: state.scripts.map((s) => (s.id === id ? script : s)) }));
      return script;
    }, { recordError: false }),

  deleteScript: (id) =>
    runAsyncRethrow(set, async () => {
      await invoke("delete_script", { id });
      await get().forgetRun(id);
      set((state) => ({ scripts: state.scripts.filter((s) => s.id !== id) }));
    }, { recordError: false }),

  forgetRun: async (id) => {
    if (get().run?.scriptId !== id) return;
    // A run of a deleted item would go on with no card to show it.
    await get().cancelRun();
    set((state) => (state.run?.scriptId === id ? { run: null } : {}));
  },

  runScript: async (scriptId, steps, command) => {
    if (get().running) return [];
    let ended = steps;
    const update = (connectionId: string, patch: Partial<ScriptRunStep>) => {
      ended = ended.map((s) => (s.connectionId === connectionId ? { ...s, ...patch } : s));
      set((state) =>
        state.run?.scriptId === scriptId
          ? {
              run: {
                ...state.run,
                steps: state.run.steps.map((s) =>
                  s.connectionId === connectionId ? { ...s, ...patch } : s,
                ),
              },
            }
          : {},
      );
    };
    set({
      running: true,
      cancelling: false,
      run: {
        scriptId,
        runNumber: null,
        steps: steps.map((s, i) => ({ ...s, status: i < SCRIPT_HOSTS_AT_ONCE ? "running" : "pending" })),
        commandRan: command?.body,
      },
    });
    cancelledRun = null;
    try {
      const run = await invoke<number>("begin_script_run");
      const current = get().run;
      // The script was deleted while the run was being numbered.
      if (current?.scriptId !== scriptId) return [];
      set({ run: { ...current, runNumber: run } });
      // A few workers, each taking the next host: every host at once would
      // take a backend thread each, and past its pool every other command waits.
      let next = 0;
      const worker = async () => {
        while (next < steps.length) {
          const { connectionId } = steps[next++];
          if (cancelledRun === run) {
            update(connectionId, { status: "cancelled", result: CANCELLED_BEFORE_START });
            continue;
          }
          update(connectionId, { status: "running" });
          try {
            const result = await (command
              ? invoke<ScriptResult>("run_command", { input: command, connectionId, run })
              : invoke<ScriptResult>("run_script", { scriptId, connectionId, run }));
            update(connectionId, { status: scriptStatus(result), result });
          } catch (err) {
            update(connectionId, { status: "error", error: toCommandError(err) });
          }
        }
      };
      await Promise.all(Array.from({ length: SCRIPT_HOSTS_AT_ONCE }, worker));
    } catch (err) {
      // Numbering the run failed, so no host started.
      const error = toCommandError(err);
      for (const { connectionId } of steps) update(connectionId, { status: "error", error });
    } finally {
      set({ running: false, cancelling: false });
    }
    return ended;
  },

  cancelRun: async () => {
    const runNumber = get().run?.runNumber;
    if (!get().running || runNumber == null) return;
    set({ cancelling: true });
    try {
      await invoke("cancel_script_run", { run: runNumber });
      cancelledRun = runNumber;
    } catch {
      set({ cancelling: false });
    }
  },
}));

let openings = 0;

/** Open the Run panel beside the view on screen, for a connection or a group of them. */
export function openRunPanel(target: Connection | Connection[], request: Pick<RunPanelRequest, "save" | "pick" | "again">): void {
  useScriptsStore.setState({
    panel: { hosts: [target].flat().map((c) => c.id), ...request, opening: ++openings },
  });
}

/** "Run…" in a menu: the panel, on a command to type. */
export function runOn(target: Connection | Connection[]): void {
  openRunPanel(target, {});
}
