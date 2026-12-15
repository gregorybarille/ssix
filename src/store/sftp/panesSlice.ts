import { invoke } from "@/lib/tauri";
import { errorMessage } from "@/lib/errors";
import { baseName, opensAsFolder } from "@/lib/sftp";
import type { FileListing, FolderSize } from "@/types";
import { SftpState, visibleEntries } from "./model";
import { keepUnchanged, listedFilter, paneRequests, pendingPaths, runtime, SftpGet, SftpHelpers, SftpSet } from "./context";

/** Browsing each pane, picking rows, and the changes made through its dialogs. */
export function createPanesSlice(
  set: SftpSet,
  get: SftpGet,
  { paneTarget, patchPane, settingsOf, keepVisibleSelection, reconnectIfLost, keepSizes, stopMeasuring, mutate }: SftpHelpers,
): Pick<SftpState, "navigate" | "refresh" | "dismissError" | "setFilter" | "measureFolders" | "select" | "selectPaths" | "folderNames" | "setDialog" | "mkdir" | "mkfile" | "rename" | "chmod" | "remove" | "dismissChangeError"> {
  return {
    navigate: async (side, path) => {
      if (side === "remote" && !get().sessionId) return;
      const request = ++paneRequests[side];
      // Cleared as another folder is asked for, so what is typed while it loads
      // stays; a refresh of the folder on its way is not another one.
      const leaving = path !== (pendingPaths[side] ?? get()[side].path);
      if (leaving && pendingPaths[side] === null) listedFilter[side] = get()[side].filter;
      pendingPaths[side] = path;
      if (leaving) stopMeasuring(side);
      patchPane(side, {
        loading: true,
        error: null,
        errorPath: null,
        ...(leaving && { filter: "", sizes: {} }),
      });
      try {
        const listing = await invoke<FileListing>("sftp_list", {
          target: paneTarget(side),
          path,
        });
        if (request !== paneRequests[side]) return;
        pendingPaths[side] = null;
        if (side === "remote") runtime.justReconnected = false;
        const pane = get()[side];
        const stay = listing.path === pane.path;
        // Back in the folder still listed (or the same one spelled another way): its filter stays.
        const filter = stay && pane.filter === "" ? (listedFilter[side] ?? "") : pane.filter;
        listedFilter[side] = null;
        const exists = new Set(listing.entries.map((e) => e.path));
        patchPane(side, {
          path: listing.path,
          parent: listing.parent,
          entries: stay ? keepUnchanged(pane.entries, listing.entries) : listing.entries,
          omitted: listing.omitted,
          truncated: listing.truncated,
          selected: stay ? pane.selected.filter((p) => exists.has(p)) : [],
          sizes: stay ? keepSizes(pane.sizes, exists) : {},
          anchor: stay ? pane.anchor : null,
          filter,
          loading: false,
        });
        if (stay) keepVisibleSelection(side);
      } catch (err) {
        if (request !== paneRequests[side]) return;
        pendingPaths[side] = null;
        const message = errorMessage(err);
        // The folder still listed keeps its filter, unless something was typed since.
        const typed = get()[side].filter;
        const filter = typed === "" ? (listedFilter[side] ?? "") : typed;
        listedFilter[side] = null;
        patchPane(side, { loading: false, error: message, errorPath: path, filter });
        keepVisibleSelection(side);
        if (side === "remote") reconnectIfLost(err);
      }
    },

    // A folder still loading is the one to show again, not the one it replaces.
    refresh: (side) => get().navigate(side, pendingPaths[side] ?? get()[side].path),

    dismissError: (side) => patchPane(side, { error: null, errorPath: null }),

    setFilter: (side, filter) => {
      patchPane(side, { filter });
      keepVisibleSelection(side);
    },

    measureFolders: async (side, paths) => {
      const folder = get()[side].path;
      const session = get().sessionId;
      // Sizes belong to the folder, and the server, they were asked in.
      const still = () =>
        get()[side].path === folder && (side === "local" || get().sessionId === session);
      const setSize = (path: string, size: FolderSize | null | undefined) => {
        if (!still()) return;
        const { [path]: _, ...rest } = get()[side].sizes;
        patchPane(side, { sizes: size === undefined ? rest : { ...rest, [path]: size } });
      };
      const fresh = paths.filter((path) => get()[side].sizes[path] !== null);
      for (const path of fresh) setSize(path, null);
      for (const path of fresh) {
        if (!still()) return;
        // No longer asked for: cancelled, or gone from the listing meanwhile.
        if (get()[side].sizes[path] !== null) continue;
        try {
          setSize(path, await invoke<FolderSize>("sftp_folder_size", { target: paneTarget(side), path }));
        } catch (err) {
          setSize(path, undefined);
          const message = errorMessage(err);
          if (message === "Cancelled") return;
          // Checked before a lost connection clears the session: that is the error to show.
          const shown = still();
          // Only for the server still on screen: the walk of one left behind ends
          // "lost" too, and reconnecting then would drop the login under way.
          if (side === "remote" && shown) reconnectIfLost(err);
          if (shown) {
            set({ changeError: `Could not add up ${baseName(path)}. ${message}` });
          }
        }
      }
    },

    select: (side, path, mode) => {
      const pane = get()[side];
      if (mode === "toggle") {
        const on = pane.selected.includes(path);
        patchPane(side, {
          selected: on ? pane.selected.filter((p) => p !== path) : [...pane.selected, path],
          anchor: path,
        });
        return;
      }
      if (mode === "range" && pane.anchor) {
        const order = visibleEntries(pane, settingsOf(side)).map((e) => e.path);
        const [from, to] = [order.indexOf(pane.anchor), order.indexOf(path)];
        if (from >= 0 && to >= 0) {
          patchPane(side, {
            selected: order.slice(Math.min(from, to), Math.max(from, to) + 1),
          });
          return;
        }
      }
      patchPane(side, { selected: [path], anchor: path });
    },

    selectPaths: (side, paths) => patchPane(side, { selected: paths, anchor: paths[0] ?? null }),

    folderNames: async (side, dir) => {
      try {
        const listing = await invoke<FileListing>("sftp_list", { target: paneTarget(side), path: dir });
        return listing.entries.filter(opensAsFolder).map((entry) => entry.name).sort();
      } catch {
        return [];
      }
    },

    setDialog: (dialog) => {
      // What is listed without a session may be gone, and has nowhere to run.
      if (dialog?.side === "remote" && !get().sessionId) return;
      set({ dialog });
    },

    mkdir: (side, dir, name) =>
      mutate(side, () => invoke("sftp_mkdir", { target: paneTarget(side), dir, name })),

    mkfile: (side, dir, name) =>
      mutate(side, () => invoke("sftp_new_file", { target: paneTarget(side), dir, name })),

    rename: (side, entry, newName) =>
      mutate(side, () =>
        invoke("sftp_rename", { target: paneTarget(side), path: entry.path, newName }),
      ),

    chmod: (side, entry, mode) =>
      mutate(side, () =>
        invoke("sftp_chmod", { target: paneTarget(side), path: entry.path, mode }),
      ),

    // One at a time, so the first failure stops the rest and is reported. The
    // target is settled once: a session replaced partway must end the run.
    remove: async (side, entries) => {
      let done = 0;
      try {
        await mutate(side, async () => {
          const target = paneTarget(side);
          for (const entry of entries) {
            await invoke("sftp_delete", { target, path: entry.path });
            done += 1;
          }
        });
      } catch (err) {
        // What went before the failure is gone: a retry starts at the failed one.
        const { dialog } = get();
        if (done > 0 && dialog?.kind === "delete" && dialog.entries === entries) {
          set({ dialog: { ...dialog, entries: entries.slice(done) } });
        }
        // The pane must not show what is gone either.
        await get().refresh(side);
        throw err;
      }
    },

    dismissChangeError: () => set({ changeError: null }),
  };
}
