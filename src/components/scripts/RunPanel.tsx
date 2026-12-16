import { useEffect, useState } from "react";
import { History } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { ErrorBanner } from "@/components/ui/error-banner";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { RunPane } from "./RunPane";
import { runnableId, type Runnable } from "@/services/run";
import { useRunHistoryStore } from "@/store/useRunHistoryStore";
import { COMMAND_ID, useScriptsStore, type RunPanelRequest } from "@/store/useScriptsStore";
import { useSnippetsStore } from "@/store/useSnippetsStore";

/**
 * "Run a command…" and "Run a snippet…": opens beside the view on screen, so
 * the list it was asked from stays. A run in terminals closes it and shows
 * them; results stay in it, host by host.
 */
export function RunPanel({ request }: { request: RunPanelRequest }) {
  const snippets = useSnippetsStore((s) => s.snippets);
  const scripts = useScriptsStore((s) => s.scripts);
  const loadError = useSnippetsStore((s) => s.error) ?? null;
  const scriptsError = useScriptsStore((s) => s.error);
  const fetchSnippets = useSnippetsStore((s) => s.fetchSnippets);
  const fetchScripts = useScriptsStore((s) => s.fetchScripts);
  const [loaded, setLoaded] = useState(false);
  const [pickedId, setPickedId] = useState<string | null>(request.pick ?? (request.saved ? null : COMMAND_ID));
  // The first one is picked once, when both lists are in: what is picked never
  // changes by itself, since its hosts are ticked and Run would send another command.
  useEffect(() => {
    void Promise.all([fetchSnippets(), fetchScripts()]).then(() => {
      const first = useSnippetsStore.getState().snippets[0] ?? useScriptsStore.getState().scripts[0];
      setPickedId((picked) => picked ?? first?.id ?? COMMAND_ID);
      setLoaded(true);
    });
  }, [fetchSnippets, fetchScripts]);

  const saved: Runnable[] = [
    ...snippets.map((item) => ({ kind: "snippet" as const, item })),
    ...scripts.map((item) => ({ kind: "script" as const, item })),
  ];
  const runnable: Runnable | undefined =
    pickedId === COMMAND_ID ? { kind: "command" } : saved.find((r) => runnableId(r) === pickedId);
  const close = () => useScriptsStore.setState({ panel: null });
  const error = loadError ?? scriptsError;

  return (
    <Dialog open onOpenChange={(open) => !open && close()}>
      <DialogContent className="p-0 gap-0 overflow-hidden" data-testid="run-panel">
        <DialogHeader className="px-6 pt-6 pb-3 shrink-0 border-b">
          <div className="flex items-center justify-between gap-4 pr-8">
            <DialogTitle>{runnable?.kind === "command" ? "Run a command" : "Run a snippet"}</DialogTitle>
            <Button
              variant="outline"
              size="sm"
              // In place of this panel; a run that is going goes on.
              onClick={() => {
                useRunHistoryStore.setState({ open: true });
                close();
              }}
              aria-label="Run history"
              title="What ran before, and its results"
              data-testid="run-history-button"
            >
              <History className="h-4 w-4" aria-hidden="true" />
              History
            </Button>
          </div>
          <DialogDescription className="sr-only">
            Choose what to run, on which hosts, and where its output shows.
          </DialogDescription>
        </DialogHeader>
        {error && (
          <ErrorBanner
            className="mx-6 mt-3 shrink-0"
            message={`Could not load snippets: ${error}`}
            onRetry={() => {
              void fetchSnippets();
              void fetchScripts();
            }}
            testId="run-panel-load-error"
          />
        )}
        {(saved.length > 0 || (loaded && !runnable)) && (
          <div className="shrink-0 space-y-2 px-6 pt-4">
            <Label htmlFor="run-what">What to run</Label>
            <Select value={runnable ? runnableId(runnable) : ""} onValueChange={setPickedId}>
              <SelectTrigger id="run-what" className="w-full" data-testid="run-what">
                <SelectValue placeholder="Choose a snippet" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={COMMAND_ID} data-name="A command to type">A command to type</SelectItem>
                {saved.map((r) => (
                  <SelectItem key={runnableId(r)} value={runnableId(r)} data-name={r.kind === "command" ? undefined : r.item.name}>
                    {r.kind === "command" ? null : r.item.name}
                    {r.kind === "script" && <span className="text-muted-foreground"> · {r.item.interpreter}</span>}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {loaded && !error && !runnable && (
              <p role="status" className="text-sm text-muted-foreground" data-testid="run-what-gone">
                This snippet was deleted. Choose another.
              </p>
            )}
          </div>
        )}
        {runnable && (
          <RunPane
            key={runnableId(runnable)}
            runnable={runnable}
            // None asked for: each item starts on its own.
            hostsAsked={request.hosts.length > 0 || request.again ? request.hosts : undefined}
            again={runnableId(runnable) === (request.pick ?? COMMAND_ID) ? request.again : undefined}
            askSave={request.save}
            onTerminal={close}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}
