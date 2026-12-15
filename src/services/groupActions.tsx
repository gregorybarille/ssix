import {
  ArrowUpDown,
  Clipboard,
  FileCode,
  Palette,
  Pencil,
  Play,
  Radio,
  SquareTerminal,
  Trash2,
  Unplug,
} from "lucide-react";
import type { ContextMenuItem } from "@/components/common/ContextMenu";
import { isBulkActionable } from "@/services/bulk-actions";
import { buildSshCommand } from "@/lib/ssh-command";
import type { TagMenuAction } from "@/lib/tags";
import { useBulkEditStore } from "@/store/useBulkEditStore";
import { useCredentialsStore } from "@/store/useCredentialsStore";
import { useDialogsStore } from "@/store/useDialogsStore";
import { runCommandOn, runScriptOn } from "@/store/useScriptsStore";
import type { Connection } from "@/types";

/** What can be done with several connections at once, wherever they come from. */
export type GroupAction = TagMenuAction;

interface GroupActionDef {
  action: GroupAction;
  label: string;
  Icon: typeof Play;
  /** Only with a host to open a shell on: port forwards alone cannot. */
  needsShell?: boolean;
  destructive?: boolean;
  /** Starts a new section of the menu. */
  section?: boolean;
}

/**
 * The one list of actions on several connections: a tag's menu, a folder's
 * menu and the bar of selected connections all show it, in this order, with
 * these words. Color is a tag's own and only a tag's menu shows it.
 */
export const GROUP_ACTIONS: readonly GroupActionDef[] = [
  { action: "connect", label: "Connect…", Icon: Play, needsShell: true },
  { action: "broadcast", label: "Open as a broadcast group…", Icon: Radio, needsShell: true },
  { action: "scp", label: "Transfer files…", Icon: ArrowUpDown, needsShell: true },
  { action: "command", label: "Run a command…", Icon: SquareTerminal, needsShell: true },
  { action: "script", label: "Run a script…", Icon: FileCode, needsShell: true },
  // Forwards too: everything the hosts have open closes.
  { action: "disconnect", label: "Disconnect…", Icon: Unplug },
  { action: "copy-ssh", label: "Copy SSH commands", Icon: Clipboard, needsShell: true, section: true },
  { action: "edit", label: "Edit connections…", Icon: Pencil },
  { action: "color", label: "Color…", Icon: Palette },
  { action: "delete", label: "Delete connections…", Icon: Trash2, destructive: true, section: true },
];

/** The label of `action` in the list above. */
export const groupActionLabel = (action: GroupAction): string =>
  GROUP_ACTIONS.find((def) => def.action === action)?.label ?? action;

/**
 * The menu of `connections` as a group. `testPrefix` names each item's test id
 * (`${testPrefix}-${action}`); `only` keeps those actions alone, `color` says
 * whether Color… is offered and enabled (a tag's menu only).
 */
export function groupMenuItems(
  connections: readonly Connection[],
  onAction: (action: GroupAction) => void,
  {
    testPrefix,
    only,
    color,
  }: { testPrefix: string; only?: readonly GroupAction[]; color?: { enabled: boolean } },
): ContextMenuItem[] {
  const shells = connections.some(isBulkActionable);
  const items: ContextMenuItem[] = [];
  for (const def of GROUP_ACTIONS) {
    if (only && !only.includes(def.action)) continue;
    if (def.action === "color" && !color) continue;
    if (def.section && items.length > 0) items.push({ separator: true });
    const disabled =
      connections.length === 0 ||
      (def.needsShell && !shells) ||
      (def.action === "color" && !color?.enabled);
    items.push({
      label: def.label,
      icon: <def.Icon className="h-3.5 w-3.5" />,
      disabled,
      destructive: def.destructive,
      onClick: () => onAction(def.action),
      testId: `${testPrefix}-${def.action}`,
    });
  }
  return items;
}

/**
 * Runs an action on a group of connections. Those that act on hosts ask first,
 * with the hosts listed; editing opens the bulk edit panel; Copy SSH commands
 * copies one line per host. Color is the caller's (it is a tag's).
 */
export function runGroupAction(
  action: GroupAction,
  group: { label: string; connections: Connection[]; selection?: boolean; folder?: boolean },
): void {
  switch (action) {
    case "color":
      return;
    case "edit":
      useBulkEditStore.getState().open(group.connections.map((c) => c.id));
      return;
    case "command":
      runCommandOn(group.connections);
      return;
    case "script":
      runScriptOn(group.connections);
      return;
    case "copy-ssh": {
      const { credentials } = useCredentialsStore.getState();
      void navigator.clipboard
        ?.writeText(
          group.connections
            .filter(isBulkActionable)
            .map((c) => buildSshCommand(c, credentials))
            .join("\n"),
        )
        .catch(() => {});
      return;
    }
    default:
      useDialogsStore.getState().setConfirmTagAction({
        kind: action,
        label: group.label,
        connections: group.connections,
        selection: group.selection,
        folder: group.folder,
      });
  }
}
