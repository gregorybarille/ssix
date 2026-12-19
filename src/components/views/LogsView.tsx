import { memo, useEffect, useState } from "react";
import { LogEntry } from "@/types";
import { Button, HEADER_BUTTON, HEADER_WORDS } from "@/components/ui/button";
import { VIEW_TITLE, ViewHeader } from "@/components/ui/view-header";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { invoke } from "@/lib/tauri";
import { useFrontendLogsStore } from "@/lib/log";
import { Trash2 } from "lucide-react";
import { cn } from "@/lib/utils";
import { LIST_BOX } from "@/components/ui/item-list";

/**
 * P2-A2: log levels were previously distinguished only by foreground
 * color (red / yellow / muted). The text label "ERROR" /
 * "WARN" already carried the meaning, but visual prominence relied on
 * color alone, which is a WCAG 1.4.1 (Use of Color) papercut for
 * colorblind users. We now render each level as a bordered badge with
 * a leading glyph; color is supplementary, never the sole channel.
 */
function levelBadgeClass(level: string) {
  switch (level) {
    case "error":
      return "border-destructive/60 bg-destructive/10 text-destructive";
    case "warn":
      return "border-warning/60 bg-warning/10 text-warning";
    // Info, the most common level, stays quiet: only what needs a look is colored.
    default:
      return "border-border bg-muted text-muted-foreground";
  }
}

function levelGlyph(level: string) {
  switch (level) {
    case "error":
      return "\u2715"; // ✕
    case "warn":
      return "\u25B2"; // ▲
    case "info":
      return "\u2139"; // ℹ
    default:
      return "\u00B7"; // ·
  }
}

/** HH:MM:SS.mmm in local time, as the computer's clock shows it. */
function fmtTs(ts: number) {
  const d = new Date(ts);
  const pad = (n: number, width = 2) => String(n).padStart(width, "0");
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${pad(d.getMilliseconds(), 3)}`;
}

// An entry keeps its key while the list moves under it: with the index in the
// key, each new line at the cap rebuilt all thousand rows.
const rowKeys = new WeakMap<LogEntry, number>();
let nextRowKey = 0;
function rowKey(entry: LogEntry): number {
  let key = rowKeys.get(entry);
  if (key === undefined) {
    key = nextRowKey++;
    rowKeys.set(entry, key);
  }
  return key;
}

/** Memo: a new line draws only its own row, not the up to 1000 already shown. */
const LogRow = memo(function LogRow({ entry: e }: { entry: LogEntry }) {
  return (
    <div
      data-testid="log-entry"
      data-level={e.level}
      // Fixed columns: every row is its own grid, and they line up only so.
      className="grid grid-cols-[90px_72px_100px_1fr] items-start gap-2 px-3 py-(--item-pad) hover:bg-accent/30"
    >
      <span className="tabular-nums text-muted-foreground-soft">{fmtTs(e.ts)}</span>
      <span
        className={cn(
          "inline-flex items-center justify-center gap-1 rounded border px-1.5 py-0 text-[0.625rem] font-semibold uppercase leading-4",
          levelBadgeClass(e.level),
        )}
      >
        <span aria-hidden="true">{levelGlyph(e.level)}</span>
        {e.level}
      </span>
      <span className="text-muted-foreground truncate">{e.source}</span>
      {/* min-w-0: a word with no break point wraps instead of running past the box, which clips it. */}
      <span className="min-w-0 break-words whitespace-pre-wrap">{e.message}</span>
    </div>
  );
});

/** Memo: both tabs stay mounted, and a line for one must not redraw the other. */
const LogList = memo(function LogList({ entries, empty }: { entries: LogEntry[]; empty: string }) {
  if (entries.length === 0) {
    return (
      <div className="flex items-center justify-center py-12 text-sm text-muted-foreground">
        {empty}
      </div>
    );
  }
  return (
    <div className="px-6 pb-4">
      {/* One box, a line between rows, as every list of the app. */}
      <div className={cn(LIST_BOX, "font-mono text-xs")} data-testid="log-list">
        {entries.map((e) => (
          <LogRow key={rowKey(e)} entry={e} />
        ))}
      </div>
    </div>
  );
});

/** What the backend keeps (`logs::MAX_ENTRIES`). */
const MAX_BACKEND_ENTRIES = 1000;

/**
 * The backend's lines, then those streamed while it was read that it did not
 * have yet. A line streamed before the read is in the snapshot too.
 */
function mergeSnapshot(snapshot: LogEntry[], streamed: LogEntry[]): LogEntry[] {
  if (streamed.length === 0) return snapshot;
  // By sequence, not time: lines can enter the backend's buffer slightly out
  // of order, and two can match in every other field.
  const seen = new Set(snapshot.map((entry) => entry.seq));
  const newer = streamed.filter((entry) => !seen.has(entry.seq));
  return [...snapshot, ...newer].slice(-MAX_BACKEND_ENTRIES);
}

export function LogsView() {
  const frontend = useFrontendLogsStore((s) => s.entries);
  const clearFrontend = useFrontendLogsStore((s) => s.clear);
  const [backend, setBackend] = useState<LogEntry[]>([]);
  const [tab, setTab] = useState<"frontend" | "backend">("backend");

  useEffect(() => {
    // `listen` resolves asynchronously; if the view unmounts first the
    // subscription must still be released, otherwise every visit leaks
    // a listener that keeps appending to an unmounted component.
    let cancelled = false;
    let unlisten: (() => void) | undefined;
    (async () => {
      try {
        const { listen } = await import("@tauri-apps/api/event");
        const stop = await listen<LogEntry>("app-log", (event) => {
          setBackend((prev) => {
            const next = prev.length >= MAX_BACKEND_ENTRIES ? prev.slice(1) : prev.slice();
            next.push(event.payload);
            return next;
          });
        });
        if (cancelled) stop();
        else unlisten = stop;
      } catch {
        // event API not available in tests
      }
      // Read only once listening, so no line falls between the two.
      if (cancelled) return;
      try {
        const snapshot = await invoke<LogEntry[]>("get_logs");
        setBackend((streamed) => mergeSnapshot(snapshot, streamed));
      } catch {
        // ignore — logs facility may not be available in tests
      }
    })();
    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, []);

  const clearBackend = async () => {
    try {
      await invoke("clear_logs");
    } catch {
      // ignore
    }
    setBackend([]);
  };

  return (
    <div className="flex flex-col h-full min-h-0">
      <ViewHeader>
        <h1 className={VIEW_TITLE}>Logs</h1>
        <Button
          size="sm"
          variant="outline"
          className={HEADER_BUTTON}
          disabled={(tab === "frontend" ? frontend : backend).length === 0}
          onClick={tab === "frontend" ? clearFrontend : clearBackend}
          title="Clear"
          aria-label="Clear"
        >
          <Trash2 aria-hidden="true" className="h-3.5 w-3.5" />
          <span className={HEADER_WORDS}>Clear</span>
        </Button>
      </ViewHeader>
      <Tabs
        value={tab}
        onValueChange={(v) => setTab(v as "frontend" | "backend")}
        className="flex-1 flex flex-col min-h-0"
      >
        <TabsList className="mx-6 mt-3 self-start">
          <TabsTrigger value="backend">Backend ({backend.length})</TabsTrigger>
          <TabsTrigger value="frontend">Frontend ({frontend.length})</TabsTrigger>
        </TabsList>
        <TabsContent
          value="backend"
          className="flex-1 overflow-y-auto mt-3"
          forceMount
          hidden={tab !== "backend"}
        >
          <LogList entries={backend} empty="No backend log entries." />
        </TabsContent>
        <TabsContent
          value="frontend"
          className="flex-1 overflow-y-auto mt-3"
          forceMount
          hidden={tab !== "frontend"}
        >
          <LogList entries={frontend} empty="No frontend log entries." />
        </TabsContent>
      </Tabs>
    </div>
  );
}
