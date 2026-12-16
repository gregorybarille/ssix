/**
 * The Files view's state: one store, built from slices in `./sftp/` (session,
 * panes, transfers, edit) that share the helpers in `./sftp/context.ts`.
 * Everything a caller uses is exported here.
 */
import { create } from "zustand";
import { useViewStore } from "@/store/useViewStore";
import type { Connection } from "@/types";
import { SftpState, emptyPane } from "./sftp/model";
import { createHelpers } from "./sftp/context";
import { createSessionSlice } from "./sftp/sessionSlice";
import { createPanesSlice } from "./sftp/panesSlice";
import { createTransfersSlice } from "./sftp/transfersSlice";
import { createEditSlice } from "./sftp/editSlice";
export * from "./sftp/model";

export const useSftpStore = create<SftpState>((set, get) => {
  const helpers = createHelpers(set, get);
  return {
    connectionId: null,
    sessionId: null,
    label: null,
    remoteOnly: false,
    paneSplit: 50,
    connecting: false,
    connectError: null,
    local: emptyPane(),
    remote: emptyPane(),
    transfers: [],
    conflictAnswer: null,
    edit: null,
    editOpening: false,
    editError: null,
    dialog: null,
    changeError: null,

    ...createSessionSlice(set, get, helpers),
    ...createPanesSlice(set, get, helpers),
    ...createTransfersSlice(set, get, helpers),
    ...createEditSlice(set, get, helpers),
  };
});

// Leaving the Files view ends "this server only": the sidebar opens both panes.
useViewStore.subscribe((state, previous) => {
  if (previous.view === "files" && state.view !== "files" && useSftpStore.getState().remoteOnly) {
    useSftpStore.setState({ remoteOnly: false });
  }
});

/**
 * Something is behind the Files button: a session, one being opened or that
 * failed, a transfer in the list, or a file being edited. All outlast leaving
 * the view, so the button has to lead back to them.
 */
export const filesOpen = (s: SftpState): boolean =>
  s.sessionId !== null ||
  s.connecting ||
  s.connectError !== null ||
  s.transfers.length > 0 ||
  s.edit !== null ||
  s.editOpening;

/**
 * The Browse-files action: show a connection's files in the Files view, at
 * `path` when given (the folder a shell reported), else where it starts.
 */
export function browseFiles(connection: Connection, path?: string): void {
  const { connectionId, sessionId, connecting, connect, navigate } = useSftpStore.getState();
  const same = connectionId === connection.id;
  if (same && sessionId !== null) {
    if (path) void navigate("remote", path);
  } else if (!same || !connecting) {
    // While that same server is still connecting, a second login would replace the first.
    void connect(connection.id, path);
  }
  // Opened for one server: its pane alone, until Local is asked for or the view is
  // left. Only once the view changed: an unsaved form may keep the user where they are.
  useViewStore.getState().setView("files", () => useSftpStore.setState({ remoteOnly: true }));
}
