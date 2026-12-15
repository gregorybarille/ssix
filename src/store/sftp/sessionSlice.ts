import { invoke } from "@/lib/tauri";
import { errorMessage, toCommandError } from "@/lib/errors";
import { useSettingsStore } from "@/store/useSettingsStore";
import type { SftpSessionInfo } from "@/types";
import { log as appLog } from "@/lib/log";
import { SftpState, emptyPane, hiddenKey } from "./model";
import { listedFilter, paneRequests, pendingPaths, runtime, SftpGet, SftpHelpers, SftpSet } from "./context";

/** Connecting, and how the two panes are laid out. */
export function createSessionSlice(
  set: SftpSet,
  get: SftpGet,
  { localDialog, patchPane }: SftpHelpers,
): Pick<SftpState, "setRemoteOnly" | "toggleHidden" | "setPaneSplit" | "initLocal" | "connect" | "disconnect" | "retryConnect" | "trustHostKey"> {
  return {
    setRemoteOnly: (remoteOnly) => set({ remoteOnly }),
    toggleHidden: (side) => {
      const { settings, saveSettings } = useSettingsStore.getState();
      saveSettings({ ...settings, [hiddenKey(side)]: !settings[hiddenKey(side)] }).catch((error) =>
        appLog.error("settings", `Failed to save the hidden files choice: ${errorMessage(error)}`),
      );
    },
    setPaneSplit: (paneSplit) => set({ paneSplit }),
    initLocal: async () => {
      if (get().local.path) return;
      try {
        await get().navigate("local", await invoke<string>("sftp_local_home"));
      } catch (err) {
        patchPane("local", { error: errorMessage(err) });
      }
    },

    connect: async (connectionId, path) => {
      const request = ++runtime.connectRequests;
      paneRequests.remote += 1;
      pendingPaths.remote = null;
      listedFilter.remote = null;
      const previous = get().sessionId;
      if (previous) invoke("sftp_disconnect", { sessionId: previous }).catch(() => {});
      set({
        connectionId,
        sessionId: null,
        label: null,
        connecting: true,
        connectError: null,
        // A server dialog holds paths from the session this one replaces.
        dialog: localDialog(),
        changeError: null,
        // Reconnecting to the same server keeps the rows until the new ones arrive;
        // another server's rows would be acted on with its names.
        remote:
          // Sizes counted on the old session would never settle.
          path && connectionId === get().connectionId
            ? { ...get().remote, error: null, errorPath: null, sizes: {} }
            : emptyPane(),
      });
      try {
        const info = await invoke<SftpSessionInfo>("sftp_connect", { connectionId });
        if (request !== runtime.connectRequests) {
          invoke("sftp_disconnect", { sessionId: info.session_id }).catch(() => {});
          return;
        }
        set({ sessionId: info.session_id, label: info.label, connecting: false });
        await get().navigate("remote", path || info.start_path);
      } catch (err) {
        if (request === runtime.connectRequests) {
          set({ connecting: false, connectError: toCommandError(err) });
        }
      }
    },

    disconnect: () => {
      runtime.connectRequests += 1;
      paneRequests.remote += 1;
      pendingPaths.remote = null;
      listedFilter.remote = null;
      const { sessionId } = get();
      if (sessionId) invoke("sftp_disconnect", { sessionId }).catch(() => {});
      set({
        connectionId: null,
        sessionId: null,
        label: null,
        connecting: false,
        connectError: null,
        dialog: localDialog(),
        changeError: null,
        remote: emptyPane(),
      });
    },

    retryConnect: async () => {
      const { connectionId } = get();
      if (connectionId) await get().connect(connectionId);
    },

    trustHostKey: async (host, port, fingerprint) => {
      const { connectionId } = get();
      if (!connectionId) return;
      try {
        await invoke("ssh_trust_host_key", { host, port, fingerprint });
      } catch (err) {
        set({ connectError: toCommandError(err) });
        return;
      }
      await get().connect(connectionId);
    },
  };
}
