import { Radio } from "lucide-react";
import type { TerminalTab } from "@/components/TerminalTabs";
import { isLiveShell } from "@/lib/terminalRegistry";
import { useTerminalsStore } from "@/store/useTerminalsStore";
import { Button } from "../ui/button";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "../ui/tooltip";

/**
 * Turns broadcast input on and off for the active tab: typing in one pane types
 * in both. Off by default, and shown only on a split tab, the one place it does
 * anything. While on it says so in words, and how many panes are
 * actually receiving: a pane that lost its connection gets nothing. A paste that
 * would have run in the other pane is not sent there, and this says that too.
 * Sticky, so that it stays in view when many tabs make the tab bar scroll.
 */
export function BroadcastToggle({ tab }: { tab: TerminalTab }) {
  const toggleBroadcast = useTerminalsStore((s) => s.toggleBroadcast);
  const on = !!tab.broadcast;
  const live = tab.panes.filter(isLiveShell).length;
  const label = on ? `Typing in ${live} of ${tab.panes.length} panes` : "Type in both panes";
  const skipped = on ? (tab.broadcastSkipped ?? []) : [];
  if (tab.panes.length < 2) return null;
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
              ? "What you type in one pane is also typed in the other. Click to stop."
              : "Send what you type in one pane to the other one too, for example to run the same command on two servers."}
          </TooltipContent>
        </Tooltip>
      </TooltipProvider>
    </div>
  );
}
