import { useState } from "react";
import { ChevronDown, Radio } from "lucide-react";
import type { TerminalTab } from "@/types/sessions";
import {
  broadcastAsks,
  broadcastGroups,
  broadcastStart,
  broadcastTarget,
  freeBroadcastGroup,
  panesIn,
  tabLabel,
} from "@/lib/paneLayout";
import { isBulkActionable } from "@/services/bulk-actions";
import { isLiveShell } from "@/services/terminalRegistry";
import { useConnectionsStore } from "@/store/useConnectionsStore";
import { useTerminalsStore } from "@/store/useTerminalsStore";
import { Button } from "../ui/button";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "../ui/dropdown-menu";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "../ui/tooltip";

/**
 * Puts the active tab in a broadcast group, or takes it out: what is typed in
 * any pane of a group goes to all of its panes, across tabs, and to no other
 * group. A group is two panes at least: with none on, the button starts one
 * where the second pane is plain (`broadcastStart`), else opens the list, this
 * tab ticked. It opens the list too, this tab to tick, rather than put the tab
 * in a group other than the one it was last in (`broadcastAsks`); from there the
 * tab can start a group beside it instead, its own again. Off by default, and greyed out until there is another pane to reach.
 * While on it says so in words, and how many
 * panes of the group are actually receiving: a pane that lost its connection
 * gets nothing. A paste that would have run in another pane is not sent there,
 * and this says that too. The button and the arrow's list are about one group
 * (`broadcastTarget`): the tab's own, else the one it left last, else the first
 * there is. With several groups both name it. A first tick in the list changes
 * nothing: it waits there for a second pane. The list ticks the open tabs in it,
 * and opens saved connections (`onPickSaved`, where the window opens
 * connections) to add to it or as a new group beside it; the tab's menu sets a
 * group to every tab or to the tabs of a tag.
 */
export function BroadcastToggle(props: BroadcastToggleProps) {
  // Nothing to reach with one pane, and no group either: greyed out, and it forgets which group its list was about.
  if (panesIn(props.tabs) < 2) {
    return (
      <Button type="button" size="sm" variant="ghost" className="h-7 px-2 text-xs" disabled data-testid="broadcast-toggle">
        <Radio aria-hidden="true" className="mr-1.5 h-3.5 w-3.5" />
        Broadcast
      </Button>
    );
  }
  return <BroadcastControl {...props} />;
}

interface BroadcastToggleProps {
  tab: TerminalTab;
  tabs: TerminalTab[];
  /** Pick saved connections to open: in the group given, or as a new one. */
  onPickSaved?: (group?: number) => void;
}

function BroadcastControl({ tab, tabs, onPickSaved }: BroadcastToggleProps) {
  const toggleBroadcast = useTerminalsStore((s) => s.toggleBroadcast);
  const setBroadcast = useTerminalsStore((s) => s.setBroadcast);
  const savedShells = useConnectionsStore((s) => s.connections.filter(isBulkActionable).length);
  const on = !!tab.broadcast;
  const several = broadcastGroups(tabs).length > 1;
  const target = broadcastTarget(tabs, tab);
  // The list, while open, is about the group it opened on: a tick in it can take
  // this tab out of that group, or end it, and the next tick must not land in
  // another one. `waiting`: the one tab ticked while two panes are not, sending nothing.
  const [list, setList] = useState<{ group: number; waiting?: string }>();
  const current = list?.group ?? target;
  const ticked = tabs.filter((t) => t.broadcast === current || t.id === list?.waiting);
  const tick = (t: TerminalTab) => {
    const next = ticked.includes(t) ? ticked.filter((other) => other !== t) : [...ticked, t];
    const enough = panesIn(next) > 1;
    setBroadcast(enough ? next.map((other) => other.id) : [], current);
    setList({ group: current, waiting: enough ? undefined : next[0]?.id });
  };
  const group = tabs.filter((t) => t.broadcast === target);
  const start = broadcastStart(tabs, tab);
  // Which tabs is for the list to say: this one ticked already when the group is still to start.
  const asks = broadcastAsks(tabs, tab);
  // It asks though a group is on: that group is not the one this tab was last in.
  const joins = asks && group.length > 0;
  const press = () =>
    asks ? setList({ group: target, waiting: group.length > 0 ? undefined : tab.id }) : toggleBroadcast(tab.id);
  const reach = several ? `of group ${target}` : "with broadcast on";
  const groups = broadcastGroups(tabs);
  // A group beside those that are on, for this tab outside them: its own again when it had one.
  const another =
    tab.broadcastWas && !groups.includes(tab.broadcastWas) ? tab.broadcastWas : freeBroadcastGroup(tabs);
  const panes = group.flatMap((t) => t.panes);
  const live = panes.filter(isLiveShell).length;
  const count = `${live} of ${panes.length} panes`;
  // No wider with several groups than with one: the tab bar has little room.
  const label = several
    ? on
      ? `Group ${target}: ${count}`
      : `Broadcast in group ${target}`
    : on
      ? `Typing in ${count}`
      : "Broadcast";
  const listName = `Choose the tabs to broadcast in${several ? `, group ${current}` : ""}`;
  const skipped = on ? (tab.broadcastSkipped ?? []) : [];
  const variant = on ? "destructive" : "ghost";
  return (
    <div className="flex shrink-0 items-center">
      <span
        role="status"
        className="mr-2 max-w-72 truncate text-xs text-destructive empty:hidden"
        title="Its program has not asked for bracketed paste, so the line breaks or tabs in this paste would act at once."
        data-testid="broadcast-skipped"
      >
        {skipped.length > 0 && `Paste not sent to ${skipped.join(", ")}: it would run there`}
      </span>
      <TooltipProvider>
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              type="button"
              size="sm"
              variant={variant}
              className="h-7 rounded-r-none px-2 text-xs"
              aria-pressed={on}
              aria-haspopup={asks ? "menu" : undefined}
              onClick={press}
              data-testid="broadcast-toggle"
            >
              <Radio aria-hidden="true" className="mr-1.5 h-3.5 w-3.5" />
              {label}
            </Button>
          </TooltipTrigger>
          <TooltipContent side="bottom" align="end" data-testid="broadcast-toggle-tooltip">
            {on
              ? `What you type here also goes to every pane of the ${group.length === 1 ? "tab" : `${group.length} tabs`} ${several ? `of group ${target}, and to no other group` : "with broadcast on"}. Click to take this tab out${panes.length - tab.panes.length === 1 ? ", which ends it: one pane alone is no broadcast" : ""}.`
              : `${
                  joins
                    ? `Lists the tabs ${reach}, to tick this one in or start another group with it: it was last in another group`
                    : group.length > 0
                      ? `Send what you type in this tab to every tab ${reach}, and theirs here`
                      : start.length === 0
                        ? "Tick the tabs that get what you type in any of them"
                        : start.length === 1
                          ? "Send what you type in a pane of this tab to its other panes"
                          : "Send what you type in this tab to the other tab, and its typing here"
                }${joins ? "" : ", for example to run the same command on several servers"}. The arrow beside it lists the open tabs to pick from, and opens saved connections as a new group; right-click a tab for the tabs of a tag.`}
          </TooltipContent>
        </Tooltip>
      </TooltipProvider>
      <DropdownMenu open={!!list} onOpenChange={(open) => setList(open ? { group: target } : undefined)}>
        <DropdownMenuTrigger asChild>
          <Button
            type="button"
            size="sm"
            variant={variant}
            // A hairline between the two halves, in the colour of each.
            className={`h-7 rounded-l-none border-l px-1 ${on ? "border-white/30" : "border-border"}`}
            aria-label={listName}
            title={listName}
            data-testid="broadcast-pick"
          >
            <ChevronDown aria-hidden="true" className="h-3 w-3" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" data-testid="broadcast-pick-menu">
          {!tabs.some((t) => t.broadcast === current) ? (
            <DropdownMenuLabel data-testid="broadcast-pick-hint">Tick the tabs: two panes or more</DropdownMenuLabel>
          ) : (
            several && <DropdownMenuLabel>Group {current}</DropdownMenuLabel>
          )}
          {tabs.map((t) => (
            <DropdownMenuCheckboxItem
              key={t.id}
              checked={ticked.includes(t)}
              onCheckedChange={() => tick(t)}
              // Stays open: the point is to tick several.
              onSelect={(event) => event.preventDefault()}
              data-testid="broadcast-pick-tab"
              data-name={tabLabel(t)}
            >
              <span className="max-w-64 truncate">{tabLabel(t)}</span>
              {t.id === tab.id && <span className="text-muted-foreground-soft"> (this tab)</span>}
              {!!t.broadcast && t.broadcast !== current && (
                <span className="text-muted-foreground-soft"> (group {t.broadcast})</span>
              )}
            </DropdownMenuCheckboxItem>
          ))}
          <DropdownMenuSeparator />
          {/* Never greyed out: the keyboard is on the one just chosen. */}
          <DropdownMenuItem
            onSelect={(event) => event.preventDefault()}
            onClick={() => setBroadcast(tabs.map((t) => t.id), current)}
            data-testid="broadcast-pick-all"
          >
            Broadcast in all tabs
          </DropdownMenuItem>
          <DropdownMenuItem
            onSelect={(event) => event.preventDefault()}
            onClick={() => {
              setBroadcast([], current);
              setList({ group: current });
            }}
            data-testid="broadcast-pick-none"
          >
            Stop broadcasting in this group
          </DropdownMenuItem>
          {/* Stays while a group is on, whichever the list is about: the keyboard is on it once chosen. */}
          {!on && groups.length > 0 && (
            <DropdownMenuItem
              // A split tab is a group by itself: started at once, and the list closes with nothing left to tick.
              onSelect={(event) => tab.panes.length < 2 && event.preventDefault()}
              onClick={() =>
                tab.panes.length < 2 ? setList({ group: another, waiting: tab.id }) : setBroadcast([tab.id], another)
              }
              data-testid="broadcast-pick-another"
            >
              Start another group with this tab
            </DropdownMenuItem>
          )}
          {onPickSaved && (
            <>
              <DropdownMenuSeparator />
              {on && (
                <DropdownMenuItem onClick={() => onPickSaved(current)} data-testid="broadcast-add-saved">
                  Add saved connections to this group…
                </DropdownMenuItem>
              )}
              <DropdownMenuItem
                onClick={() => onPickSaved()}
                disabled={savedShells < 2}
                data-testid="broadcast-pick-saved"
              >
                New broadcast group…
              </DropdownMenuItem>
            </>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}
