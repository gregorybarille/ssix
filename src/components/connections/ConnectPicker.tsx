import { memo, useEffect, useMemo, useRef, useState } from "react";
import { Connection, Credential } from "@/types";
import { Braces, Check, Search, Zap } from "lucide-react";
import { CONNECTION_ICONS } from "@/lib/connectionIcons";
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
import { recentConnectionIds } from "@/lib/recentConnections";
import { endpointSubtitle } from "@/lib/sshTerms";
import { isBulkActionable, MAX_BROADCAST_SPLIT } from "@/services/bulk-actions";
import { useListboxNavigation } from "@/hooks/useListboxNavigation";
import { useLatestCallback } from "@/hooks/useLatestCallback";
import { filterCommands, paletteCommands, type PaletteCommand } from "@/services/commands";
import { useSettingsStore } from "@/store/useSettingsStore";
import { useScriptsStore } from "@/store/useScriptsStore";
import { useSnippetsStore } from "@/store/useSnippetsStore";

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
  /** The command palette: actions and snippets are listed under the connections. */
  palette?: boolean;
}

const COMMAND_ICONS = { action: Zap, snippet: Braces };

const CommandRow = memo(function CommandRow({
  command,
  idx,
  isActive,
  onHover,
  onChoose,
}: {
  command: PaletteCommand;
  idx: number;
  isActive: boolean;
  onHover: (index: number) => void;
  onChoose: (command: PaletteCommand) => void;
}) {
  const Icon = COMMAND_ICONS[command.kind];
  return (
    <div
      data-index={idx}
      id={`connect-picker-row-${idx}`}
      data-name={command.label}
      data-kind={command.kind}
      role="option"
      aria-selected={isActive}
      onPointerEnter={() => onHover(idx)}
      onClick={() => onChoose(command)}
      className={cn(
        "flex items-center gap-3 px-3 py-2 cursor-pointer transition-colors",
        isActive ? "bg-accent" : "hover:bg-accent/60",
      )}
    >
      <Icon className="h-4 w-4 text-muted-foreground shrink-0" aria-hidden="true" />
      <div className="min-w-0 flex-1">
        <p className="text-sm font-medium truncate">{command.label}</p>
        <p className={cn("text-xs text-muted-foreground truncate", command.kind === "snippet" && "font-mono")}>
          {command.detail}
        </p>
      </div>
      {command.keys && (
        <kbd className="shrink-0 rounded bg-muted px-1.5 py-0.5 text-[0.6875rem] text-muted-foreground">{command.keys}</kbd>
      )}
    </div>
  );
});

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
  const Icon = CONNECTION_ICONS[conn.type];
  // As in the Connections list, whose View options menu has the switch.
  const showAddress = useSettingsStore((s) => s.settings.show_addresses);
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
      <Icon className="h-4 w-4 text-muted-foreground shrink-0" aria-hidden="true" />
      <div className="min-w-0 flex-1">
        <p className="text-sm font-medium truncate">{conn.name}</p>
        {showAddress && (
          <p className="text-xs text-muted-foreground truncate">
            {endpointSubtitle(conn)}
            {credentialName && <span className="ml-1">· {credentialName}</span>}
          </p>
        )}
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
  recentCount,
  headed,
  onHover,
  onChoose,
}: {
  /** Other things are listed under them, so they take a heading. */
  headed?: boolean;
  connections: Connection[];
  credentials: Credential[];
  activeIndex: number;
  /** How many of the first rows are the recent ones, set apart under a heading. */
  recentCount: number;
  ticked?: ReadonlySet<string>;
  onHover: (index: number) => void;
  onChoose: (connection: Connection) => void;
}) {
  const names = useMemo(() => new Map(credentials.map((c) => [c.id, c.name])), [credentials]);
  const row = (conn: Connection, idx: number) => (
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
  );
  if (recentCount === 0) {
    if (!headed || connections.length === 0) return connections.map(row);
    return <PickerSection label="Connections">{connections.map(row)}</PickerSection>;
  }
  const others = connections.slice(recentCount);
  return (
    <>
      <PickerSection label="Recent">{connections.slice(0, recentCount).map(row)}</PickerSection>
      {others.length > 0 && (
        <PickerSection label="Others">{others.map((conn, i) => row(conn, recentCount + i))}</PickerSection>
      )}
    </>
  );
}

function PickerSection({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div role="group" aria-label={label}>
      <p className="px-3 pt-2 pb-1 text-xs text-muted-foreground" aria-hidden="true">
        {label}
      </p>
      {children}
    </div>
  );
}

export function ConnectPicker({
  open,
  onOpenChange,
  connections,
  credentials,
  onConnect,
  onConnectGroup,
  joinsGroup,
  palette = false,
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

  // Read again as the saved items load; what can be done now is asked at each opening.
  const snippets = useSnippetsStore((s) => s.snippets);
  const scripts = useScriptsStore((s) => s.scripts);
  useEffect(() => {
    if (!open || !palette) return;
    void useSnippetsStore.getState().fetchSnippets();
    void useScriptsStore.getState().fetchScripts();
  }, [open, palette]);
  const commands = useMemo(
    () => (open && palette ? paletteCommands() : []),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [open, palette, snippets, scripts],
  );
  const shownCommands = useMemo(() => filterCommands(commands, query), [commands, query]);
  const actionCount = shownCommands.filter((c) => c.kind === "action").length;
  const onlyActions = palette && query.startsWith(">");

  // Read at each opening: what was opened since comes first. A group is picked in the list's order.
  const recent = useMemo(() => {
    if (!open || group) return [];
    const byId = new Map(connections.map((c) => [c.id, c]));
    return recentConnectionIds().flatMap((id) => byId.get(id) ?? []);
  }, [open, group, connections]);
  // A search lists its matches in the usual order.
  const recentCount = tokens.length === 0 ? recent.length : 0;
  const filtered = useMemo(() => {
    if (onlyActions) return [];
    if (recentCount > 0) return [...recent, ...connections.filter((c) => !recent.includes(c))];
    return connections.filter((c) => (!group || isBulkActionable(c)) && connectionMatches(c, tokens));
  }, [connections, tokens, group, recent, recentCount, onlyActions]);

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
  const chooseCommand = useLatestCallback((command: PaletteCommand) => {
    // Closed first: what it opens takes the keyboard after the palette gave it back.
    onOpenChange(false);
    command.run();
  });
  // In the list's order, and only what is still saved; a tick stays while a search hides its row.
  const picked = group ? connections.filter((c) => ticked.has(c.id)) : [];
  const openGroup = () => {
    onConnectGroup?.(picked);
    onOpenChange(false);
  };

  const { activeIndex, setActiveIndex, onKeyDown, listProps, hover } = useListboxNavigation({
    count: filtered.length + shownCommands.length,
    onChoose: (index) =>
      index < filtered.length ? choose(filtered[index]) : chooseCommand(shownCommands[index - filtered.length]),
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
  const rowCount = filtered.length + shownCommands.length;
  const activeId =
    rowCount > 0 ? `connect-picker-row-${activeIndex}` : undefined;
  // P2-A8: WAI-ARIA 1.2 combobox pattern. The listbox is "expanded"
  // whenever the picker has results to show — when there are no
  // matches we still render a status message but no listbox exists,
  // so aria-expanded is false to match what's actually in the DOM.
  const expanded = rowCount > 0;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent kind="palette" className="sm:max-w-[480px] p-0 gap-0">
        <DialogHeader className="sr-only">
          <DialogTitle>
            {group ? (joinsGroup ? "Add to the Broadcast Group" : "New Broadcast Group") : palette ? "Command Palette" : "Open Connection"}
          </DialogTitle>
          <DialogDescription>
            {group
              ? joinsGroup
                ? "Type to filter the connections and press Enter to tick the highlighted one. The button opens each ticked connection in a tab that joins the group, so what you type reaches it too."
                : `Type to filter the connections and press Enter to tick the highlighted one. The button opens the ticked connections side by side in one tab, ${MAX_BROADCAST_SPLIT} at most, and sends what you type in one to all of them, and to no tab outside their group.`
              : palette
                ? "Type to search your connections, SSIX's actions and your snippets, then press Enter. Start with > for the actions only."
                : "Type to filter the connections, then press Enter to open the highlighted one."}
          </DialogDescription>
        </DialogHeader>
        {/* Room on the right for the dialog's own cross. */}
        <div className="flex items-center gap-2 border-b py-2 pr-11 pl-3">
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
            placeholder={palette ? "Search, or > for actions only…" : "Search connections by name, host, or tag…"}
            aria-label={palette ? "Search connections, actions and snippets" : "Search connections"}
            role="combobox"
            aria-expanded={expanded}
            aria-autocomplete="list"
            aria-controls={expanded ? listboxId : undefined}
            aria-activedescendant={activeId}
            className="flex-1 h-auto border-0 bg-transparent [&::-webkit-search-cancel-button]:hidden px-0 py-0 ring-offset-0 focus-visible:ring-2 focus-visible:ring-offset-0"
          />
        </div>
        {connections.length === 0 && !palette ? (
          <p className="text-sm text-muted-foreground py-8 text-center">
            No connections configured yet.
          </p>
        ) : rowCount === 0 ? (
          <p className="text-sm text-muted-foreground py-8 text-center">
            No matches for “{query}”.
          </p>
        ) : (
          <div
            {...listProps}
            id={listboxId}
            role="listbox"
            aria-label={palette ? "Matches" : "Matching connections"}
            aria-multiselectable={group || undefined}
            className="max-h-[320px] overflow-y-auto py-1"
          >
            <PickerRows
              connections={filtered}
              credentials={credentials}
              activeIndex={activeIndex}
              ticked={group ? ticked : undefined}
              recentCount={onlyActions ? 0 : recentCount}
              headed={palette}
              onHover={hover}
              onChoose={choose}
            />
            {[
              { label: "Actions", from: 0, to: actionCount },
              { label: "Snippets", from: actionCount, to: shownCommands.length },
            ].map(
              ({ label, from, to }) =>
                to > from && (
                  <PickerSection key={label} label={label}>
                    {shownCommands.slice(from, to).map((command, i) => {
                      const idx = filtered.length + from + i;
                      return (
                        <CommandRow
                          key={command.id}
                          command={command}
                          idx={idx}
                          isActive={idx === activeIndex}
                          onHover={hover}
                          onChoose={chooseCommand}
                        />
                      );
                    })}
                  </PickerSection>
                ),
            )}
          </div>
        )}
        <div className="border-t px-3 py-1.5 text-[0.6875rem] text-muted-foreground flex flex-wrap items-center gap-x-3 gap-y-1">
          <span>
            <kbd className="px-1 py-0.5 rounded bg-muted">↑</kbd>
            <kbd className="px-1 py-0.5 rounded bg-muted ml-0.5">↓</kbd> navigate
          </span>
          <span>
            <kbd className="px-1 py-0.5 rounded bg-muted">↵</kbd> {group ? "tick" : palette ? "choose" : "connect"}
          </span>
          <span>
            <kbd className="px-1 py-0.5 rounded bg-muted">Esc</kbd> close
          </span>
          {group && (
            <span className="ml-auto" role="status" data-testid="connect-picker-picked">
              {picked.length < groupMin
                ? `Tick ${groupMin} or more`
                : picked.length > groupMax
                  ? `${groupMax} at most side by side`
                  : `${picked.length} ticked`}
            </span>
          )}
          {group && (
            <Button
              type="button"
              size="sm"
              className="h-7 text-xs"
              disabled={picked.length < groupMin || picked.length > groupMax}
              onClick={openGroup}
              data-testid="connect-picker-open-group"
            >
              {joinsGroup ? "Add" : "Broadcast"}
            </Button>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
