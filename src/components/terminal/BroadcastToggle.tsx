import { ChevronDown, Radio } from "lucide-react";
import type { TerminalTab } from "@/components/TerminalTabs";
import { tabLabel } from "@/lib/paneLayout";
import { isLiveShell } from "@/lib/terminalRegistry";
import { useTerminalsStore } from "@/store/useTerminalsStore";
import { Button } from "../ui/button";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "../ui/dropdown-menu";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "../ui/tooltip";

/**
 * Puts the active tab in the broadcast group, or takes it out: what is typed in
 * any pane of the group goes to all of its panes, across tabs. Off by default,
 * and shown while there is another pane to reach, or while on, so it can be turned off. While on it says so in
 * words, and how many panes of the group are actually receiving: a pane that
 * lost its connection gets nothing. A paste that would have run in another pane
 * is not sent there, and this says that too. The arrow beside it lists the open
 * tabs, to tick the ones in the group, and offers a new group made of saved
 * connections (`onNewGroup`, where the window opens connections); the tab's
 * menu sets the group to every tab or to the tabs of a tag.
 */
export function BroadcastToggle({
  tab,
  tabs,
  onNewGroup,
}: {
  tab: TerminalTab;
  tabs: TerminalTab[];
  onNewGroup?: () => void;
}) {
  const toggleBroadcast = useTerminalsStore((s) => s.toggleBroadcast);
  const setBroadcast = useTerminalsStore((s) => s.setBroadcast);
  const on = !!tab.broadcast;
  const group = tabs.filter((t) => t.broadcast);
  const panes = group.flatMap((t) => t.panes);
  const live = panes.filter(isLiveShell).length;
  const label = on ? `Typing in ${live} of ${panes.length} panes` : "Broadcast";
  const skipped = on ? (tab.broadcastSkipped ?? []) : [];
  // While on it stays, so it can always be turned off.
  if (!on && tabs.reduce((n, t) => n + t.panes.length, 0) < 2) return null;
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
              ? `What you type here also goes to every pane of the ${group.length === 1 ? "tab" : `${group.length} tabs`} with broadcast on. Click to take this tab out.`
              : "Send what you type in this tab to every tab with broadcast on, and theirs here, for example to run the same command on several servers. The arrow beside it lists the open tabs to pick from, and opens saved connections as a new group; right-click a tab for the tabs of a tag."}
          </TooltipContent>
        </Tooltip>
      </TooltipProvider>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            type="button"
            size="sm"
            variant={variant}
            // A hairline between the two halves, in the colour of each.
            className={`h-7 rounded-l-none border-l px-1 ${on ? "border-white/30" : "border-border"}`}
            aria-label="Choose the tabs to broadcast in"
            title="Choose the tabs to broadcast in"
            data-testid="broadcast-pick"
          >
            <ChevronDown aria-hidden="true" className="h-3 w-3" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" data-testid="broadcast-pick-menu">
          {tabs.map((t) => (
            <DropdownMenuCheckboxItem
              key={t.id}
              checked={!!t.broadcast}
              onCheckedChange={() => toggleBroadcast(t.id)}
              // Stays open: the point is to tick several.
              onSelect={(event) => event.preventDefault()}
              data-testid="broadcast-pick-tab"
              data-name={tabLabel(t)}
            >
              <span className="max-w-64 truncate">{tabLabel(t)}</span>
              {t.id === tab.id && <span className="text-muted-foreground-soft"> (this tab)</span>}
            </DropdownMenuCheckboxItem>
          ))}
          <DropdownMenuSeparator />
          {/* Never greyed out: the keyboard is on the one just chosen. */}
          <DropdownMenuItem
            onSelect={(event) => event.preventDefault()}
            onClick={() => setBroadcast(tabs.map((t) => t.id))}
            data-testid="broadcast-pick-all"
          >
            All tabs
          </DropdownMenuItem>
          <DropdownMenuItem
            onSelect={(event) => event.preventDefault()}
            onClick={() => setBroadcast([])}
            data-testid="broadcast-pick-none"
          >
            No tab
          </DropdownMenuItem>
          {onNewGroup && (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuItem onClick={onNewGroup} data-testid="broadcast-pick-saved">
                New group from saved connections…
              </DropdownMenuItem>
            </>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}
