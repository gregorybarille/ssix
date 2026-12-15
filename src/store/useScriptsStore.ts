import { create } from "zustand";
import type { CommandInput, Connection, Script, ScriptInput, ScriptResult } from "@/types";
import { useViewStore } from "./useViewStore";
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

interface ScriptRun {
  /** A saved script's id, or `COMMAND_ID`. */
  scriptId: string;
  /** The backend's number for this run, which `cancel_script_run` takes. */
  runNumber: number | null;
  steps: ScriptRunStep[];
  /** The text a run of the command sent: the field may say something else since. */
  commandRan?: string;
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
  /** The hosts a connection's or a tag's "Run a script…" or "Run a command…" asked for: picked in the run area until another view shows. */
  hostAsked: string | string[] | null;
  /** The command to run once, kept while the user is on another view. */
  command: CommandInput;
  /** The row picked in the Scripts view, until another view shows: a script's id or `COMMAND_ID`. Null picks the last run's. */
  selectedId: string | null;
  setCommand: (patch: Partial<CommandInput>) => void;
  select: (id: string) => void;
  fetchScripts: () => Promise<void>;
  addScript: (input: ScriptInput) => Promise<Script>;
  updateScript: (id: string, input: ScriptInput) => Promise<Script>;
  deleteScript: (id: string) => Promise<void>;
  /** Run the script, or the command for `COMMAND_ID`, on every step's host, `SCRIPT_HOSTS_AT_ONCE` at a time; resolves when all finish. */
  runScript: (scriptId: string, steps: ScriptRunStep[]) => Promise<void>;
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
  hostAsked: null,
  command: { body: "", platform: "posix" },
  selectedId: null,

  // Typed in, the command is the row picked: scripts that load meanwhile do not take its place.
  setCommand: (patch) =>
    set((state) => ({ command: { ...state.command, ...patch }, selectedId: COMMAND_ID })),
  select: (selectedId) => set({ selectedId }),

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
      // A run of the deleted script would go on with no card to show it.
      if (get().run?.scriptId === id) await get().cancelRun();
      set((state) => ({
        scripts: state.scripts.filter((s) => s.id !== id),
        run: state.run?.scriptId === id ? null : state.run,
      }));
    }, { recordError: false }),

  runScript: async (scriptId, steps) => {
    if (get().running) return;
    // As it is now: every host of the run gets the same text, whatever is typed meanwhile.
    const { command } = get();
    const update = (connectionId: string, patch: Partial<ScriptRunStep>) =>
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
    set({
      running: true,
      cancelling: false,
      run: {
        scriptId,
        runNumber: null,
        steps: steps.map((s, i) => ({ ...s, status: i < SCRIPT_HOSTS_AT_ONCE ? "running" : "pending" })),
        commandRan: scriptId === COMMAND_ID ? command.body : undefined,
      },
    });
    try {
      const run = await invoke<number>("begin_script_run");
      const current = get().run;
      // The script was deleted while the run was being numbered.
      if (current?.scriptId !== scriptId) return;
      set({ run: { ...current, runNumber: run } });
      // A few workers, each taking the next host: every host at once would
      // take a backend thread each, and past its pool every other command waits.
      // After a cancel the rest still go out, and come back cancelled at once.
      let next = 0;
      const worker = async () => {
        while (next < steps.length) {
          const { connectionId } = steps[next++];
          update(connectionId, { status: "running" });
          try {
            const result = await (scriptId === COMMAND_ID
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
  },

  cancelRun: async () => {
    const runNumber = get().run?.runNumber;
    if (!get().running || runNumber == null) return;
    set({ cancelling: true });
    try {
      await invoke("cancel_script_run", { run: runNumber });
    } catch {
      set({ cancelling: false });
    }
  },
}));

/** One connection's id, or a tag's hosts' ids. */
function idsOf(target: Connection | Connection[]): string | string[] {
  return Array.isArray(target) ? target.map((c) => c.id) : target.id;
}

/**
 * The Run-a-script action of a connection, or of a tag: show the Scripts view
 * with those connections picked as the hosts. Only once the view changed: an
 * unsaved form may keep the user where they are.
 */
export function runScriptOn(target: Connection | Connection[]): void {
  useViewStore.getState().setView("scripts", () => {
    const { run, scripts } = useScriptsStore.getState();
    // A script was asked for: after a run of the command the view would open on the command.
    const selectedId = run?.scriptId === COMMAND_ID ? (scripts[0]?.id ?? null) : null;
    useScriptsStore.setState({ hostAsked: idsOf(target), selectedId });
  });
}

/** The Run-a-command action of a connection: the same, with the command picked in place of a script. */
export function runCommandOn(target: Connection | Connection[]): void {
  useViewStore
    .getState()
    .setView("scripts", () => useScriptsStore.setState({ hostAsked: idsOf(target), selectedId: COMMAND_ID }));
}

// Asked for one visit: the next one starts from the last run's script and hosts again.
useViewStore.subscribe(({ view }) => {
  const { hostAsked, selectedId } = useScriptsStore.getState();
  if (view !== "scripts" && (hostAsked || selectedId)) {
    useScriptsStore.setState({ hostAsked: null, selectedId: null });
  }
});
