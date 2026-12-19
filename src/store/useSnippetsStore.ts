import { create } from "zustand";
import type { Snippet, SnippetInput } from "@/types";
import { invoke } from "@/lib/tauri";
import { runAsync, runAsyncRethrow } from "@/lib/asyncAction";
import { freshListGuard } from "@/lib/freshList";
import { useTerminalsStore } from "./useTerminalsStore";
import { useViewStore } from "./useViewStore";

interface SnippetsState {
  snippets: Snippet[];
  isLoading: boolean;
  /** Why the last `fetchSnippets` failed. Mutations report to their caller. */
  error: string | null;
  paletteOpen: boolean;
  /** The snippet the palette starts on: it asks for its variables at once. */
  palettePick: string | null;
  /** The Snippets view opens its editor once it shows (asked from the command palette). */
  newAsked: boolean;
  fetchSnippets: () => Promise<void>;
  addSnippet: (input: SnippetInput) => Promise<Snippet>;
  updateSnippet: (id: string, input: SnippetInput) => Promise<Snippet>;
  deleteSnippet: (id: string) => Promise<void>;
  /**
   * Open the palette. With a tab open this goes to the Terminals view first: a
   * paste needs a pane on screen, which shows where the text lands. An editor with unsaved changes asks first, as it does for
   * any change of view, and the palette opens only once the view has changed.
   */
  openPalette: (pick?: string) => void;
  closePalette: () => void;
}

// A reload read before a change was saved does not put it back.
const list = freshListGuard();
const getSnippets = () => invoke<Snippet[]>("get_snippets");

export const useSnippetsStore = create<SnippetsState>((set) => ({
  snippets: [],
  isLoading: false,
  error: null,
  paletteOpen: false,
  palettePick: null,
  newAsked: false,

  fetchSnippets: () =>
    runAsync(set, async () => {
      const snippets = await list.read(getSnippets, getSnippets);
      set({ snippets });
      list.changed();
    }).then(() => undefined),

  addSnippet: (input) =>
    runAsyncRethrow(set, async () => {
      const snippet = await invoke<Snippet>("add_snippet", { input });
      set((state) => ({ snippets: [...state.snippets, snippet] }));
      list.changed();
      return snippet;
    }, { recordError: false }),

  updateSnippet: (id, input) =>
    runAsyncRethrow(set, async () => {
      const snippet = await invoke<Snippet>("update_snippet", { id, input });
      set((state) => ({ snippets: state.snippets.map((s) => (s.id === id ? snippet : s)) }));
      list.changed();
      return snippet;
    }, { recordError: false }),

  deleteSnippet: (id) =>
    runAsyncRethrow(set, async () => {
      await invoke("delete_snippet", { id });
      set((state) => ({ snippets: state.snippets.filter((s) => s.id !== id) }));
      list.changed();
    }, { recordError: false }),

  openPalette: (pick) => {
    const open = () => set({ paletteOpen: true, palettePick: pick ?? null });
    if (useTerminalsStore.getState().tabs.length > 0) {
      useViewStore.getState().setView("terminals", open);
    } else {
      open();
    }
  },

  closePalette: () => set({ paletteOpen: false }),
}));
