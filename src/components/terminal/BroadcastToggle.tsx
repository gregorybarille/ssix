import { Radio } from "lucide-react";
import type { TerminalTab } from "@/components/TerminalTabs";
import { isLiveShell } from "@/lib/terminalRegistry";
import { useTerminalsStore } from "@/store/useTerminalsStore";
import { Button } from "../ui/button";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "../ui/tooltip";

/**
 * Puts the active tab in the broadcast group, or takes it out: what is typed in
 * any pane of the group goes to all of its panes, across tabs. Off by default,
 * and shown while there is another pane to reach, or while on, so it can be turned off. While on it says so in
 * words, and how many panes of the group are actually receiving: a pane that
 * lost its connection gets nothing. A paste that would have run in another pane
 * is not sent there, and this says that too. The tab's menu sets the group to
 * every tab or to the tabs of a tag. Sticky, so that it stays in view when many
 * tabs make the tab bar scroll.
 */
export function BroadcastToggle({ tab, tabs }: { tab: TerminalTab; tabs: TerminalTab[] }) {
  const toggleBroadcast = useTerminalsStore((s) => s.toggleBroadcast);
  const on = !!tab.broadcast;
  const group = tabs.filter((t) => t.broadcast);
  const panes = group.flatMap((t) => t.panes);
  const live = panes.filter(isLiveShell).length;
  const label = on ? `Typing in ${live} of ${panes.length} panes` : "Broadcast";
  const skipped = on ? (tab.broadcastSkipped ?? []) : [];
  // While on it stays, so it can always be turned off.
  if (!on && tabs.reduce((n, t) => n + t.panes.length, 0) < 2) return null;
  return (
    <div className="sticky right-0 ml-auto flex shrink-0 items-center bg-card px-1">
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
              variant={on ? "destructive" : "ghost"}
              className="h-7 px-2 text-xs"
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
              : "Send what you type in this tab to every tab with broadcast on, and theirs here, for example to run the same command on several servers. Right-click a tab for all tabs or the tabs of a tag."}
          </TooltipContent>
        </Tooltip>
      </TooltipProvider>
    </div>
  );
}
