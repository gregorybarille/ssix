import { create } from "zustand";
import type { TypedCommand } from "@/types";
import { invoke } from "@/lib/tauri";

interface TypedCommandsState {
  /** What was typed in terminals, newest first: what they suggest. */
  commands: TypedCommand[];
  /** "Clear typed commands" was asked: its confirmation shows. */
  clearing: boolean;
  /** A command entered before this is not to be remembered. */
  since: number;
  fetch: () => Promise<void>;
  /** `enteredAt`: the backend refuses one entered before the last Clear. */
  remember: (typed: TypedCommand, enteredAt: number) => Promise<void>;
  clear: () => Promise<void>;
  /** What the backend tells every window: the command kept, or null once all are cleared. */
  changed: (typed: TypedCommand | null) => void;
}

/** How many times `changed` was told. */
let changes = 0;

export const useTypedCommandsStore = create<TypedCommandsState>((set) => ({
  commands: [],
  clearing: false,
  since: 0,
  fetch: async () => {
    // A list read before a change, a Clear above all, is old.
    for (let seen = -1; seen !== changes; ) {
      seen = changes;
      const commands = await invoke<TypedCommand[]>("get_typed_commands");
      if (seen === changes) set({ commands });
    }
  },
  remember: (typed, enteredAt) => invoke("add_typed_command", { typed, enteredAt }),
  clear: () => invoke("clear_typed_commands"),
  changed: (typed) => {
    changes++;
    set((state) => ({
      commands: typed
        ? [typed, ...state.commands.filter((c) => c.command !== typed.command || c.connection_id !== typed.connection_id)]
        : [],
    }));
  },
}));
