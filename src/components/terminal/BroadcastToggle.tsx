import { useState } from "react";
import { ChevronDown, Radio } from "lucide-react";
import type { TerminalTab } from "@/components/TerminalTabs";
import { broadcastGroups, broadcastTarget, tabLabel } from "@/lib/paneLayout";
import { isLiveShell } from "@/lib/terminalRegistry";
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
 * group. Off by default, and shown while there is another pane to reach, or
 * while on, so it can be turned off. While on it says so in words, and how many
 * panes of the group are actually receiving: a pane that lost its connection
 * gets nothing. A paste that would have run in another pane is not sent there,
 * and this says that too. The button and the arrow's list are about one group
 * (`broadcastTarget`): the tab's own, else the one it left last, else the first
 * there is. With several groups both name it. The list ticks the open tabs in it,
 * and opens saved connections (`onPickSaved`, where the window opens
 * connections) to add to it or as a new group beside it; the tab's menu sets a
 * group to every tab or to the tabs of a tag.
 */
export function BroadcastToggle(props: BroadcastToggleProps) {
  // While on it stays, so it can always be turned off. Gone, it forgets which group its list was about.
  if (!props.tab.broadcast && props.tabs.reduce((n, t) => n + t.panes.length, 0) < 2) return null;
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
  const on = !!tab.broadcast;
  const several = broadcastGroups(tabs).length > 1;
  const target = broadcastTarget(tabs, tab);
  // The list is about the group it opened on: a tick in it can take this tab out
  // of that group, or end it, and the next tick must not land in another one.
  const [listGroup, setListGroup] = useState<number>();
  const current = listGroup ?? target;
  const group = tabs.filter((t) => t.broadcast === target);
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
              onClick={() => toggleBroadcast(tab.id)}
              data-testid="broadcast-toggle"
            >
              <Radio aria-hidden="true" className="mr-1.5 h-3.5 w-3.5" />
              {label}
            </Button>
          </TooltipTrigger>
          <TooltipContent side="bottom" align="end" data-testid="broadcast-toggle-tooltip">
            {on
              ? `What you type here also goes to every pane of the ${group.length === 1 ? "tab" : `${group.length} tabs`} ${several ? `of group ${target}, and to no other group` : "with broadcast on"}. Click to take this tab out.`
              : `Send what you type in this tab to every tab ${several ? `of group ${target}` : "with broadcast on"}, and theirs here, for example to run the same command on several servers. The arrow beside it lists the open tabs to pick from, and opens saved connections as a new group; right-click a tab for the tabs of a tag.`}
          </TooltipContent>
        </Tooltip>
      </TooltipProvider>
      <DropdownMenu onOpenChange={(open) => setListGroup(open ? target : undefined)}>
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
          {several && <DropdownMenuLabel>Group {current}</DropdownMenuLabel>}
          {tabs.map((t) => (
            <DropdownMenuCheckboxItem
              key={t.id}
              checked={t.broadcast === current}
              onCheckedChange={() => toggleBroadcast(t.id, current)}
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
            All tabs
          </DropdownMenuItem>
          <DropdownMenuItem
            onSelect={(event) => event.preventDefault()}
            onClick={() => setBroadcast([], current)}
            data-testid="broadcast-pick-none"
          >
            No tab
          </DropdownMenuItem>
          {onPickSaved && (
            <>
              <DropdownMenuSeparator />
              {on && (
                <DropdownMenuItem onClick={() => onPickSaved(current)} data-testid="broadcast-add-saved">
                  Add saved connections to this group…
                </DropdownMenuItem>
              )}
              <DropdownMenuItem onClick={() => onPickSaved()} data-testid="broadcast-pick-saved">
                New group from saved connections…
              </DropdownMenuItem>
            </>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}
