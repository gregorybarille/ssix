import React from "react";
import { ConfirmDialog } from "./ConfirmDialog";
import { Checkbox } from "./ui/checkbox";
import { useDialogsStore, type TagActionKind } from "@/store/useDialogsStore";
import { useConnectionsStore } from "@/store/useConnectionsStore";
import { usePortForwardsStore } from "@/store/usePortForwardsStore";
import { useSftpStore } from "@/store/useSftpStore";
import { useTerminalsStore } from "@/store/useTerminalsStore";
import { broadcastSplitProblem, connectMany, isBulkActionable, openBroadcastSplit } from "@/lib/bulk-actions";
import { describeOpen, disconnectConnections, openHere } from "@/lib/disconnect";
import { endpointSubtitle } from "@/lib/sshTerms";
import { errorMessage } from "@/lib/errors";
import type { Connection } from "@/types";

interface KindText {
  title: string;
  /** "Open SSH sessions" in "Open SSH sessions for 3 connections tagged prod?" */
  verb: string;
  /** The button, where it does not count the connections (`confirmLabelFor`). */
  confirmLabel?: string;
  /** A line under the question, if the action needs one. */
  note?: string;
  /** In place of `note` for connections picked in the list, which share no tag. */
  selectionNote?: string;
  /** In place of `note` for the one connection of a row's menu. */
  rowNote?: string;
}

const TEXT: Record<TagActionKind, KindText> = {
  connect: { title: "Connect to all?", verb: "Open SSH sessions" },
  broadcast: {
    title: "Open as a broadcast group?",
    verb: "Open side by side in one tab, typing into all of them at once,",
    confirmLabel: "Open and broadcast",
  },
  scp: {
    title: "Transfer files to all?",
    verb: "Open a bulk file transfer dialog",
    confirmLabel: "Open transfer dialog",
  },
  disconnect: {
    title: "Disconnect all?",
    verb: "Close the terminals, port forwards and Files session",
    note: "Their terminals in other windows close too. Transfers and files open for editing are left alone.",
    rowNote: "Its terminals in other windows close too. Transfers and files open for editing are left alone.",
  },
  delete: {
    title: "Delete these connections?",
    verb: "Permanently delete",
    note: "This cannot be undone. A connection that also carries other tags is deleted too, not only untagged.",
    selectionNote: "This cannot be undone.",
  },
};

/** The button names what it acts on, in the words of the question: "Delete 3 connections", not "Delete". */
function confirmLabelFor(kind: TagActionKind, count: number): string {
  const connections = `${count} connection${count === 1 ? "" : "s"}`;
  switch (kind) {
    case "connect":
      return `Connect ${connections}`;
    case "disconnect":
      return `Disconnect ${connections}`;
    case "delete":
      return `Delete ${connections}`;
    default:
      return TEXT[kind].confirmLabel ?? "";
  }
}

/** The actions that open sessions or transfers: port forwards take no part in them. */
function actsOn(kind: TagActionKind, conn: Connection): boolean {
  return kind === "delete" || kind === "disconnect" || isBulkActionable(conn);
}

/**
 * The confirmation of an action on a tag group's hosts. Several hosts are
 * involved, so it always asks, and lists them with a tick each: all ticked to
 * start with, a port forward left out where the action cannot use it.
 */
export function TagActionConfirm() {
  const payload = useDialogsStore((s) => s.confirmTagAction);
  const setPayload = useDialogsStore((s) => s.setConfirmTagAction);
  const openBulkScp = useDialogsStore((s) => s.openBulkScp);
  const [ticked, setTicked] = React.useState<ReadonlySet<string>>(new Set());
  // What each host has open, for Disconnect: redrawn as terminals, forwards or
  // the Files view change while the question is up.
  const watching = payload?.kind === "disconnect";
  useTerminalsStore((s) => (watching ? s.tabs : null));
  usePortForwardsStore((s) => (watching ? s.sessions : null));
  useSftpStore((s) => (watching ? s.connectionId : null));
  // Every host the action can act on, ticked again each time it opens. Set while
  // rendering, so no render shows the last tag's ticks.
  const [tickedFor, setTickedFor] = React.useState(payload);
  if (payload !== tickedFor) {
    setTickedFor(payload);
    if (payload) {
      setTicked(new Set(payload.connections.filter((c) => actsOn(payload.kind, c)).map((c) => c.id)));
    }
  }

  const kind = payload?.kind ?? "connect";
  const text = TEXT[kind];
  const picked = payload ? payload.connections.filter((c) => ticked.has(c.id)) : [];
  const skipped = payload ? payload.connections.filter((c) => !actsOn(kind, c)).length : 0;
  // A new broadcast group is one tab, side by side: too many hosts is refused before opening.
  const tooMany = kind === "broadcast" ? broadcastSplitProblem(picked) : null;
  const toggle = (id: string, on: boolean) =>
    setTicked((before) => {
      const next = new Set(before);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });

  const run = async () => {
    if (!payload) return;
    switch (payload.kind) {
      case "connect":
        await connectMany(picked);
        break;
      case "broadcast":
        // One host is no group to type into: a plain tab (`openBroadcastSplit` opens one).
        openBroadcastSplit(picked);
        break;
      case "scp":
        // Port forwards ride along: the transfer panel lists them as skipped.
        openBulkScp(payload.label, [
          ...picked,
          ...payload.connections.filter((c) => !isBulkActionable(c)),
        ]);
        break;
      case "disconnect":
        await disconnectConnections(picked.map((c) => c.id));
        break;
      case "delete": {
        const { deleteConnection } = useConnectionsStore.getState();
        const done: string[] = [];
        for (const conn of picked) {
          try {
            await deleteConnection(conn.id);
            done.push(conn.name);
          } catch (e) {
            // Says which went, so the list left on screen is not taken for all still there.
            const deleted = done.length > 0 ? ` Deleted already: ${done.join(", ")}.` : "";
            throw new Error(`Could not delete ${conn.name}: ${errorMessage(e)}.${deleted}`);
          }
        }
        break;
      }
    }
  };

  return (
    <ConfirmDialog
      open={!!payload}
      onOpenChange={(open) => !open && setPayload(null)}
      title={payload?.row ? `Disconnect ${payload.label}?` : text.title}
      // Both end something for good: the connections, or the sessions on them.
      variant={kind === "delete" || kind === "disconnect" ? "destructive" : "default"}
      description={
        payload ? (
          <>
            {payload.row ? (
              <span className="block">
                {text.verb} of <strong>{payload.label}</strong>?
              </span>
            ) : (
              <>
                <span className="block">
                  {text.verb} for <strong>{picked.length}</strong>{" "}
                  {payload.selection ? "selected " : ""}connection
                  {picked.length === 1 ? "" : "s"}
                  {!payload.selection && (
                    <>
                      {" "}
                      {payload.folder && !payload.label ? (
                        "in no folder"
                      ) : (
                        <>
                          {payload.folder ? "in folder" : "tagged"} <strong>{payload.label}</strong>
                        </>
                      )}
                    </>
                  )}
                  ?
                </span>
                <span className="block mt-1">
                  This acts on several hosts at once. Untick the ones to leave out.
                  {skipped > 0 && ` Port forwards take no part and are not listed.`}
                </span>
              </>
            )}
            {tooMany && (
              <span className="block mt-1 text-destructive" data-testid="tag-action-too-many">
                {tooMany}
              </span>
            )}
            {(() => {
              // The tag note speaks of other tags: a row, a selection or a folder has its own.
              const note = payload.row
                ? (text.rowNote ?? text.note)
                : payload.selection || payload.folder
                  ? (text.selectionNote ?? text.note)
                  : text.note;
              return note && <span className="block mt-1">{note}</span>;
            })()}
          </>
        ) : null
      }
      confirmLabel={confirmLabelFor(kind, picked.length)}
      confirmDisabled={picked.length === 0 || !!tooMany}
      testId="confirm-tag-action"
      onConfirm={run}
    >
      {payload && (
        <ul
          className="max-h-56 overflow-y-auto space-y-1.5 rounded-md border p-2"
          aria-label="Hosts"
          data-testid="tag-action-hosts"
        >
          {payload.connections
            .filter((c) => actsOn(kind, c))
            .map((conn) => {
              const id = `tag-action-host-${conn.id}`;
              // What closes, as this window knows it; other windows' terminals are not counted.
              const open = kind === "disconnect" ? (describeOpen(openHere(conn.id)) ?? "nothing open in this window") : null;
              return (
                <li key={conn.id} className="flex items-center gap-2" data-name={conn.name}>
                  {/* One connection, from its row: nothing to leave out. */}
                  {!payload.row && (
                    <Checkbox
                      id={id}
                      checked={ticked.has(conn.id)}
                      onCheckedChange={(on) => toggle(conn.id, on === true)}
                    />
                  )}
                  <label htmlFor={id} className="min-w-0 flex-1 truncate text-sm">
                    {conn.name}
                    <span className="ml-2 text-xs text-muted-foreground">
                      {endpointSubtitle(conn)}
                    </span>
                    {open && (
                      <span className="ml-2 text-xs text-muted-foreground" data-testid="tag-action-host-open">
                        · {open}
                      </span>
                    )}
                  </label>
                </li>
              );
            })}
        </ul>
      )}
    </ConfirmDialog>
  );
}
