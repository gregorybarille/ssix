import { memo, useEffect, useMemo, useRef, useState } from "react";
import { Connection, Credential } from "@/types";
import { Check, Search, Server, Network } from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { colorCss, connectionColorName } from "@/lib/colors";
import { ColorStripe } from "@/components/ui/color-stripe";
import { useTagColors } from "@/hooks/useTagColors";
import { connectionMatches, tokenize } from "@/lib/search";
import { endpointSubtitle } from "@/lib/sshTerms";
import { isBulkActionable, MAX_BROADCAST_SPLIT } from "@/services/bulk-actions";
import { useListboxNavigation } from "@/hooks/useListboxNavigation";
import { useLatestCallback } from "@/hooks/useLatestCallback";

interface ConnectPickerProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  connections: Connection[];
  credentials: Credential[];
  onConnect: (connection: Connection) => void;
  /**
   * Given, the picker ticks several connections and opens them together, as a
   * broadcast group: a row is ticked, not opened, and port forwards are left out.
   */
  onConnectGroup?: (connections: Connection[]) => void;
  /** The ticked connections join a broadcast group that is there, so one is enough. */
  joinsGroup?: boolean;
}

/** One row; memo with stable props, so an arrow key redraws only the two rows it changes. */
const PickerRow = memo(function PickerRow({
  conn,
  idx,
  isActive,
  ticked,
  credentialName,
  onHover,
  onChoose,
}: {
  conn: Connection;
  idx: number;
  isActive: boolean;
  /** In the group being picked; undefined where one connection is picked. */
  ticked?: boolean;
  credentialName: string | undefined;
  onHover: (index: number) => void;
  onChoose: (connection: Connection) => void;
}) {
  const color = colorCss(connectionColorName(conn, useTagColors()));
  return (
    <div
      data-index={idx}
      onPointerEnter={() => onHover(idx)}
      id={`connect-picker-row-${idx}`}
      data-name={conn.name}
      role="option"
      // Where several are picked, selected is ticked; the active row is the listbox's descendant.
      aria-selected={ticked ?? isActive}
      onClick={() => onChoose(conn)}
      // A tick leaves the keyboard in the search box, to go on searching and ticking.
      onMouseDown={ticked === undefined ? undefined : (event) => event.preventDefault()}
      className={cn(
        "relative flex items-center gap-3 px-3 py-2 cursor-pointer transition-colors",
        isActive ? "bg-accent" : "hover:bg-accent/60",
      )}
    >
      <ColorStripe color={color} />
      {ticked !== undefined && (
        <span
          className={cn(
            "flex size-4 shrink-0 items-center justify-center rounded-[4px] border",
            ticked ? "border-primary bg-primary text-primary-foreground" : "border-input",
          )}
          aria-hidden="true"
        >
          {ticked && <Check className="size-3" />}
        </span>
      )}
      {conn.type !== "direct" ? (
        <Network className="h-4 w-4 text-muted-foreground shrink-0" aria-hidden="true" />
      ) : (
        <Server className="h-4 w-4 text-muted-foreground shrink-0" aria-hidden="true" />
      )}
      <div className="min-w-0 flex-1">
        <p className="text-sm font-medium truncate">{conn.name}</p>
        <p className="text-xs text-muted-foreground truncate">
          {endpointSubtitle(conn)}
          {credentialName && <span className="ml-1">· {credentialName}</span>}
        </p>
      </div>
    </div>
  );
});

/** Its own component so that a closed picker builds no rows on each App render. */
function PickerRows({
  connections,
  credentials,
  activeIndex,
  ticked,
  onHover,
  onChoose,
}: {
  connections: Connection[];
  credentials: Credential[];
  activeIndex: number;
  ticked?: ReadonlySet<string>;
  onHover: (index: number) => void;
  onChoose: (connection: Connection) => void;
}) {
  const names = useMemo(() => new Map(credentials.map((c) => [c.id, c.name])), [credentials]);
  return connections.map((conn, idx) => (
    <PickerRow
      key={conn.id}
      conn={conn}
      idx={idx}
      isActive={idx === activeIndex}
      ticked={ticked?.has(conn.id)}
      credentialName={conn.credential_id ? names.get(conn.credential_id) : undefined}
      onHover={onHover}
      onChoose={onChoose}
    />
  ));
}

export function ConnectPicker({
  open,
  onOpenChange,
  connections,
  credentials,
  onConnect,
  onConnectGroup,
  joinsGroup,
}: ConnectPickerProps) {
  const group = !!onConnectGroup;
  // A new broadcast group of one reaches nothing.
  const groupMin = joinsGroup ? 1 : 2;
  // A new group opens side by side in one tab, of MAX_BROADCAST_SPLIT hosts at most.
  const groupMax = joinsGroup ? Infinity : MAX_BROADCAST_SPLIT;
  const [query, setQuery] = useState("");
  const [ticked, setTicked] = useState<ReadonlySet<string>>(new Set());
  const inputRef = useRef<HTMLInputElement | null>(null);

  const tokens = useMemo(() => tokenize(query), [query]);

  const filtered = useMemo(
    () => connections.filter((c) => (!group || isBulkActionable(c)) && connectionMatches(c, tokens)),
    [connections, tokens, group],
  );

  const choose = useLatestCallback((conn: Connection | undefined) => {
    if (!conn) return;
    if (group) {
      setTicked((before) => {
        const next = new Set(before);
        if (!next.delete(conn.id)) next.add(conn.id);
        return next;
      });
      return;
    }
    onConnect(conn);
    onOpenChange(false);
  });
  // In the list's order, and only what is still saved; a tick stays while a search hides its row.
  const picked = group ? connections.filter((c) => ticked.has(c.id)) : [];
  const openGroup = () => {
    onConnectGroup?.(picked);
    onOpenChange(false);
  };

  const { activeIndex, setActiveIndex, onKeyDown, listProps, hover } = useListboxNavigation({
    count: filtered.length,
    onChoose: (index) => choose(filtered[index]),
  });

  // Reset query/selection whenever the picker is reopened.
  useEffect(() => {
    if (open) {
      setQuery("");
      setActiveIndex(0);
      setTicked(new Set());
    }
  }, [open, setActiveIndex]);

  const listboxId = "connect-picker-list";
  const activeId =
    filtered.length > 0 ? `connect-picker-row-${activeIndex}` : undefined;
  // P2-A8: WAI-ARIA 1.2 combobox pattern. The listbox is "expanded"
  // whenever the picker has results to show — when there are no
  // matches we still render a status message but no listbox exists,
  // so aria-expanded is false to match what's actually in the DOM.
  const expanded = filtered.length > 0;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent kind="palette" className="sm:max-w-[480px] p-0 gap-0">
        <DialogHeader className="sr-only">
          <DialogTitle>
            {group ? (joinsGroup ? "Add to the Broadcast Group" : "New Broadcast Group") : "Open Connection"}
          </DialogTitle>
          <DialogDescription>
            {group
              ? joinsGroup
                ? "Type to filter the connections and press Enter to tick the highlighted one. The button opens each ticked connection in a tab that joins the group, so what you type reaches it too."
                : `Type to filter the connections and press Enter to tick the highlighted one. The button opens the ticked connections side by side in one tab, ${MAX_BROADCAST_SPLIT} at most, and sends what you type in one to all of them, and to no tab outside their group.`
              : "Type to filter the connections, then press Enter to open the highlighted one."}
          </DialogDescription>
        </DialogHeader>
        <div className="flex items-center gap-2 border-b px-3 py-2">
          <Search
            className="h-4 w-4 text-muted-foreground shrink-0"
            aria-hidden="true"
          />
          {/*
            Switched from a bare <input> to
            the shared <Input> primitive so this combobox inherits
            the focus-visible ring + theme tokens. The picker shell
            owns the border (border-b on the parent), so we strip
            the primitive's own border/bg/height/padding via class
            overrides while keeping the focus-visible ring.
          */}
          <Input
            ref={inputRef}
            data-testid="connect-picker-input"
            type="search"
            // Autofocus is intentional: the picker is invoked via Cmd+K /
            // the + tab button as a "go now" affordance.
            autoFocus
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setActiveIndex(0);
            }}
            onKeyDown={onKeyDown}
            placeholder="Search connections by name, host, or tag…"
            aria-label="Search connections"
            role="combobox"
            aria-expanded={expanded}
            aria-autocomplete="list"
            aria-controls={expanded ? listboxId : undefined}
            aria-activedescendant={activeId}
            className="flex-1 h-auto border-0 bg-transparent px-0 py-0 ring-offset-0 focus-visible:ring-2 focus-visible:ring-offset-0"
          />
        </div>
        {connections.length === 0 ? (
          <p className="text-sm text-muted-foreground py-8 text-center">
            No connections configured yet.
          </p>
        ) : filtered.length === 0 ? (
          <p className="text-sm text-muted-foreground py-8 text-center">
            No matches for “{query}”.
          </p>
        ) : (
          <div
            {...listProps}
            id={listboxId}
            role="listbox"
            aria-label="Matching connections"
            aria-multiselectable={group || undefined}
            className="max-h-[320px] overflow-y-auto py-1"
          >
            <PickerRows
              connections={filtered}
              credentials={credentials}
              activeIndex={activeIndex}
              ticked={group ? ticked : undefined}
              onHover={hover}
              onChoose={choose}
            />
          </div>
        )}
        <div className="border-t px-3 py-1.5 text-[11px] text-muted-foreground flex items-center gap-3">
          <span>
            <kbd className="px-1 py-0.5 rounded bg-muted">↑</kbd>
            <kbd className="px-1 py-0.5 rounded bg-muted ml-0.5">↓</kbd> navigate
          </span>
          <span>
            <kbd className="px-1 py-0.5 rounded bg-muted">↵</kbd> {group ? "tick" : "connect"}
          </span>
          <span>
            <kbd className="px-1 py-0.5 rounded bg-muted">Esc</kbd> close
          </span>
          {group && (
            <Button
              type="button"
              size="sm"
              className="ml-auto h-7 text-xs"
              disabled={picked.length < groupMin || picked.length > groupMax}
              onClick={openGroup}
              data-testid="connect-picker-open-group"
            >
              {picked.length < groupMin
                ? `Tick ${groupMin} or more`
                : picked.length > groupMax
                  ? `${groupMax} at most side by side`
                  : `Open ${picked.length} and ${joinsGroup ? "add to the group" : "broadcast"}`}
            </Button>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
