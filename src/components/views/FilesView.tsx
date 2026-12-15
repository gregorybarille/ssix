import { useEffect, useMemo, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import { FolderOpen, SquareTerminal, Unplug } from "lucide-react";
import { Group, Panel, Separator, useGroupRef } from "react-resizable-panels";
import { Button, HEADER_BUTTON_WHEN_ROOM } from "../ui/button";
import { cn } from "@/lib/utils";
import { EmptyState } from "../ui/EmptyState";
import { ErrorBanner } from "../ui/error-banner";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../ui/select";
import { EditPanel } from "../sftp/EditPanel";
import { FileDialogs } from "../sftp/FileDialogs";
import { FilePane } from "../sftp/FilePane";
import { TransferList } from "../sftp/TransferList";
import { dropFolderAt } from "../sftp/useFileDrag";
import { useOsFileDrop } from "../sftp/useOsFileDrop";
import { hostKeyMismatchOf, isSecretsLocked } from "@/lib/errors";
import { UnlockSecretsButton } from "../secrets/UnlockSecretsButton";
import { isForwardConnection } from "@/lib/sshTerms";
import type { CommandError } from "@/types";
import { useConnectionsStore } from "@/store/useConnectionsStore";
import { useSftpStore } from "@/store/useSftpStore";
import { useTerminalsStore } from "@/store/useTerminalsStore";

function ConnectFailure({ error }: { error: CommandError }) {
  const trustHostKey = useSftpStore((s) => s.trustHostKey);
  const retry = useSftpStore((s) => s.retryConnect);
  const mismatch = hostKeyMismatchOf(error);
  if (!mismatch) {
    return (
      <ErrorBanner
        className="mx-6 mt-2"
        message={
          isSecretsLocked(error) ? (
            <>
              {error.message}
              <UnlockSecretsButton testId="files-unlock" className="mt-2 flex" />
            </>
          ) : (
            error.message
          )
        }
        onRetry={() => void retry()}
        testId="files-connect-error"
      />
    );
  }
  return (
    <ErrorBanner
      className="mx-6 mt-2"
      testId="files-connect-error"
      message={
        <>
          <span className="block font-semibold">
            Host key for {mismatch.host}:{mismatch.port} has changed
          </span>
          <span className="block">{error.message}</span>
          <span className="block font-mono text-xs break-all">{mismatch.fingerprint}</span>
          <Button
            variant="outline"
            size="sm"
            className="mt-2"
            onClick={() => void trustHostKey(mismatch.host, mismatch.port, mismatch.fingerprint)}
            data-testid="files-trust-host-key"
          >
            Trust new host key
          </Button>
        </>
      }
    />
  );
}

function DismissibleError({
  message,
  testId,
  onDismiss,
}: {
  message: string;
  testId: string;
  onDismiss: () => void;
}) {
  return (
    <div className="mx-6 mt-2 space-y-1">
      <ErrorBanner message={message} testId={testId} />
      <Button variant="ghost" size="sm" onClick={onDismiss} data-testid={`${testId}-dismiss`}>
        Dismiss
      </Button>
    </div>
  );
}

/**
 * The Files tab: this computer on the left and a connection's files on the
 * right, with what is being copied between them underneath. Sessions and
 * transfers live in the store, so they outlast a visit to another tab.
 */
export function FilesView() {
  const {
    connectionId,
    label,
    remoteOnly,
    setPaneSplit,
    connected,
    connecting,
    connectError,
    remotePath,
    editOpening,
    editError,
    changeError,
    initLocal,
    connect,
    disconnect,
    uploadPaths,
    dismissEditError,
    dismissChangeError,
  } = useSftpStore(
    useShallow((s) => ({
      connectionId: s.connectionId,
      label: s.label,
      remoteOnly: s.remoteOnly,
      setPaneSplit: s.setPaneSplit,
      connected: s.sessionId !== null,
      connecting: s.connecting,
      connectError: s.connectError,
      remotePath: s.remote.path,
      editOpening: s.editOpening,
      editError: s.editError,
      changeError: s.changeError,
      initLocal: s.initLocal,
      connect: s.connect,
      disconnect: s.disconnect,
      uploadPaths: s.uploadPaths,
      dismissEditError: s.dismissEditError,
      dismissChangeError: s.dismissChangeError,
    })),
  );
  const connections = useConnectionsStore((s) => s.connections);
  const connection = connections.find((c) => c.id === connectionId);
  // The backend refuses these too (`find_shell_connection`): the `cd` it types is one line.
  // eslint-disable-next-line no-control-regex
  const unshellable = /[\u0000-\u001f\u007f-\u009f]/.test(remotePath);
  const browsable = useMemo(
    () => connections.filter((c) => !isForwardConnection(c)),
    [connections],
  );

  useEffect(() => {
    void initLocal();
  }, [initLocal]);

  // Files from the desktop can only go up: "local" is what they are not.
  useOsFileDrop((paths, x, y) => {
    const dir = dropFolderAt(x, y, "local");
    if (dir) void uploadPaths(paths, dir);
  });

  const placeholder = connecting ? (
    <EmptyState icon={FolderOpen} title="Connecting…" />
  ) : browsable.length === 0 ? (
    <EmptyState
      icon={FolderOpen}
      title="No connections to browse"
      hint="Add a direct or jump host connection first."
    />
  ) : (
    <EmptyState
      icon={FolderOpen}
      title="No connection open"
      hint="Pick a connection above to see its files."
    />
  );

  const [paneSplit] = useState(() => useSftpStore.getState().paneSplit);
  const splitGroup = useGroupRef();
  const resetSplit = () => {
    splitGroup.current?.setLayout({ "files-local": 50, "files-remote": 50 });
    setPaneSplit(50);
  };
  const remotePane = (
    <FilePane
      side="remote"
      alone={remoteOnly}
      title="Remote"
      subtitle={connected ? (label ?? undefined) : undefined}
      placeholder={placeholder}
    />
  );

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="@container flex items-center gap-3 border-b border-border px-6 py-4">
        <h1 className="text-lg font-semibold">Files</h1>
        <div className="flex-1" />
        <span
          className="truncate text-xs text-muted-foreground"
          role="status"
          data-testid="files-status"
          data-state={connected ? "connected" : connecting ? "connecting" : "idle"}
        >
          {connected ? label : connecting ? "Connecting…" : ""}
        </span>
        {/* A disabled button takes no hover or focus: the reason is said beside it. */}
        {connected && unshellable && (
          <span className="text-xs text-destructive" data-testid="files-open-shell-refused">
            No shell here: the folder name holds a control character
          </span>
        )}
        <Select value={connectionId ?? ""} onValueChange={(id) => void connect(id)}>
          <SelectTrigger
            className="w-56"
            aria-label="Connection to browse"
            data-testid="files-connection-select"
          >
            <SelectValue placeholder="Choose a connection" />
          </SelectTrigger>
          <SelectContent>
            {browsable.map((connection) => (
              <SelectItem key={connection.id} value={connection.id} data-name={connection.name}>
                {connection.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Button
          variant="outline"
          size="sm"
          className={cn("shrink-0", HEADER_BUTTON_WHEN_ROOM)}
          disabled={!connected || !remotePath || !connection || unshellable}
          onClick={() => {
            if (connection) {
              void useTerminalsStore.getState().connect(connection, { mode: "tab", remotePath });
            }
          }}
          title={`Opens a new terminal tab on ${connection?.name ?? "the server"}, in this folder. Terminals already open stay as they are.`}
          data-testid="files-open-shell"
        >
          <SquareTerminal className="h-4 w-4" aria-hidden="true" />
          New terminal here
        </Button>
        {/* Ending the session is apart from opening a terminal, and quieter. */}
        <span aria-hidden="true" className="h-5 w-px shrink-0 bg-border" />
        <Button
          variant="ghost"
          size="sm"
          className={cn("shrink-0", HEADER_BUTTON_WHEN_ROOM)}
          disabled={!connected && !connecting}
          onClick={disconnect}
          aria-label="Disconnect"
          title="Disconnect"
          data-testid="files-disconnect"
        >
          <Unplug className="h-4 w-4" aria-hidden="true" />
          {/* The word goes when the header runs out of room, as "+ Connection" does. */}
          <span className="@max-[44rem]:sr-only">Disconnect</span>
        </Button>
      </div>
      {connectError && <ConnectFailure error={connectError} />}
      {editOpening && (
        <p className="mx-6 mt-2 text-xs text-muted-foreground" role="status">
          Downloading a copy to edit…
        </p>
      )}
      {editError && (
        <DismissibleError
          message={editError}
          testId="files-edit-open-error"
          onDismiss={dismissEditError}
        />
      )}
      {changeError && (
        <DismissibleError
          message={changeError}
          testId="files-change-error"
          onDismiss={dismissChangeError}
        />
      )}
      {/* Always the same Group, the Remote Panel last: showing or hiding Local never remounts Remote. */}
      <Group
        groupRef={splitGroup}
        orientation="horizontal"
        className="min-h-0 flex-1 p-3"
        // Only a drag or a key moves it: a window resize keeps the share as it was.
        onLayoutChanged={(layout, meta) => {
          const local = (meta.requestedLayout ?? layout)["files-local"];
          if (meta.isUserInteraction && Number.isFinite(local)) setPaneSplit(local as number);
        }}
      >
        {!remoteOnly && (
          // A floor that keeps the name column readable; read once, so a drag does not redraw the panes.
          <Panel id="files-local" defaultSize={`${paneSplit}%`} minSize="17rem" className="flex">
            <FilePane side="local" title="Local" />
          </Panel>
        )}
        {!remoteOnly && (
          <Separator
            aria-label="Width of the Local and Remote panes"
            data-testid="files-split-separator"
            // Half and half, saved: the library's own reset goes back to the share the view opened with.
            disableDoubleClick
            onDoubleClick={resetSplit}
            onKeyDown={(e) => {
              if (e.key === "Enter") resetSplit();
            }}
            // The gap between the panes is the grab area; its middle line shows on hover and while dragged.
            className="relative w-3 shrink-0 outline-none before:absolute before:inset-y-0 before:left-1/2 before:w-px before:-translate-x-1/2 before:transition-colors data-[separator=active]:before:bg-primary/40 data-[separator=hover]:before:bg-primary/40 focus-visible:before:bg-ring"
          />
        )}
        <Panel
          id="files-remote"
          defaultSize={remoteOnly ? "100%" : `${100 - paneSplit}%`}
          minSize="17rem"
          className="flex"
        >
          {remotePane}
        </Panel>
      </Group>
      <TransferList />
      <FileDialogs />
      <EditPanel />
    </div>
  );
}
