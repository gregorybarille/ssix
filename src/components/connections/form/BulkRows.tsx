import { Plus, Trash2 } from "lucide-react";
import { memo, useCallback, useState } from "react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { connectionTextErrors } from "@/lib/connectionLimits";
import { nameError } from "@/lib/formRules";
import { hostError, trimLikeRust } from "@/lib/host";
import { parsePort } from "@/lib/port";

/** One line of the table: what varies from one connection to the next. */
export interface BulkRow {
  name: string;
  host: string;
  port: string;
  /** Comma or space separated, added to the form's tags. */
  tags: string;
  /**
   * Pasted cells beyond the columns shown: kept until Port varies or Tags
   * vary places them, or the row is edited, and meanwhile the row is refused.
   */
  leftover?: string[];
}

export const EMPTY_ROW: BulkRow = { name: "", host: "", port: "", tags: "" };

/** The columns that vary per connection, besides the name and host which always do. */
export interface VaryingColumns {
  port: boolean;
  tags: boolean;
}

export const NO_VARYING: VaryingColumns = { port: false, tags: false };

/**
 * Rows pasted from a spreadsheet or typed one per line: name, host, then the
 * port and the tags when those vary, separated by tabs, commas or semicolons.
 * A line with only a host takes it as the name too. Blank lines are skipped.
 */
export function parseRows(text: string, varying: VaryingColumns): BulkRow[] {
  const lines = text.split(/\r?\n/).filter((line) => line.trim());
  return lines
    .map((line) =>
      // Cells from a spreadsheet come with tabs, an empty first one included;
      // typed ones with commas or semicolons. A quoted cell loses its quotes.
      (line.includes("\t") ? line.split("\t") : line.split(/[;,]/)).map((cell) =>
        cell.trim().replace(/^"(.*)"$/, "$1"),
      ),
    )
    // A header row copied with the table names its columns.
    .filter((cells, index) => !(index === 0 && /^name$/i.test(cells[0] ?? "") && /^host/i.test(cells[1] ?? "")))
    .map((cells) => {
      const [first = "", second, ...rest] = cells;
      const row: BulkRow = { ...EMPTY_ROW, name: first, host: second ?? first };
      if (varying.port) row.port = rest.shift() ?? "";
      if (varying.tags) row.tags = rest.splice(0).join(" ");
      if (rest.some((cell) => cell !== "")) row.leftover = rest;
      return row;
    });
}

/**
 * A column ticked after rows were pasted takes their leftover cells, in the
 * columns' order: the port first, then the tags.
 */
export function placeLeftover(rows: BulkRow[], before: VaryingColumns, after: VaryingColumns): BulkRow[] {
  return rows.map((row) => {
    if (!row.leftover) return row;
    const rest = [...row.leftover];
    const next = { ...row };
    if (after.port && !before.port && !next.port) next.port = rest.shift() ?? "";
    if (after.tags && !before.tags && !next.tags) next.tags = rest.splice(0).join(" ");
    next.leftover = rest.some((cell) => cell !== "") ? rest : undefined;
    return next;
  });
}

/** The tags of a cell: separated by commas or spaces. */
export function tagsOf(cell: string): string[] {
  return cell.split(/[,\s]+/).map((tag) => tag.trim()).filter(Boolean);
}

/** A row with something typed in it; blank ones are left out. */
export function isFilled(row: BulkRow): boolean {
  return !!(row.name.trim() || row.host.trim());
}

/** The tags a row's connection gets: the form's, then the row's, each once. */
export function rowTags(sharedTags: readonly string[], row: BulkRow, varying: VaryingColumns): string[] {
  const tags = [...sharedTags];
  for (const tag of varying.tags ? tagsOf(row.tags) : []) {
    if (!tags.some((t) => t.toLowerCase() === tag.toLowerCase())) tags.push(tag);
  }
  return tags;
}

/** The cell a problem is about, marked invalid in the table. */
export type RowField = "name" | "host" | "port" | "tags";

export interface RowProblem {
  field: RowField;
  message: string;
}

/** Why a row cannot be created as typed, if it cannot. */
export function rowError(
  row: BulkRow,
  varying: VaryingColumns,
  sharedTags: readonly string[] = [],
): RowProblem | null {
  if (row.leftover) {
    const tick = [!varying.port && "Port varies", !varying.tags && "Tags vary"].filter(Boolean).join(" or ");
    return {
      field: "name",
      message: tick
        ? `More cells than columns: tick ${tick} to place them, or edit the row to drop them`
        : "More cells than columns: edit the row to drop them",
    };
  }
  if (!row.name.trim()) return { field: "name", message: "Name is required" };
  const host = hostError("Host", row.host);
  if (host) return { field: "host", message: host };
  if (varying.port && parsePort(row.port).value === null) {
    return { field: "port", message: parsePort(row.port).error ?? "Port is required" };
  }
  const tags = connectionTextErrors({ tags: rowTags(sharedTags, row, varying) }).tags;
  if (tags) return { field: varying.tags ? "tags" : "name", message: tags };
  return null;
}

/** As `add_connections` takes at most; a larger table was not typed by hand. */
export const MAX_ROWS = 1000;

export interface TableProblem {
  /** The row it is about, from 0; none when no row is filled. */
  index: number | null;
  field: RowField | null;
  message: string;
}

/**
 * What stops the table from being saved, naming the row as the table numbers
 * it: no row filled, a row's own problem, or a name another row or a saved
 * connection already has.
 */
export function rowsProblem(
  rows: BulkRow[],
  varying: VaryingColumns,
  takenNames: readonly string[],
  sharedTags: readonly string[] = [],
): TableProblem | null {
  if (!rows.some(isFilled)) {
    return { index: null, field: null, message: "Fill in a row: a name and a host per connection." };
  }
  const filled = rows.filter(isFilled).length;
  if (filled > MAX_ROWS) {
    return { index: null, field: null, message: `At most ${MAX_ROWS} connections at a time: ${filled} rows are filled.` };
  }
  // Trimmed once each, then looked up: each row against every name was slow on a large table.
  const names = new Set(takenNames.map(trimLikeRust));
  for (const [index, row] of rows.entries()) {
    if (!isFilled(row)) continue;
    const taken = nameError("Connection", row.name, names);
    const problem = rowError(row, varying, sharedTags) ?? (taken ? { field: "name" as const, message: taken } : null);
    if (problem) return { index, field: problem.field, message: `Row ${index + 1}: ${problem.message}` };
    names.add(trimLikeRust(row.name));
  }
  return null;
}

/**
 * The backend counts only the rows it got; blank ones were left out of them.
 * Its "Row N:" is turned into the table's own row number.
 */
export function tableRowMessage(message: string, rows: BulkRow[]): string {
  const filled = rows.filter(isFilled);
  return message.replace(/^Row (\d+):/, (whole, n: string) => {
    const row = filled[Number(n) - 1];
    return row ? `Row ${rows.indexOf(row) + 1}:` : whole;
  });
}

interface BulkRowsProps {
  rows: BulkRow[];
  onRowsChange: (update: (rows: BulkRow[]) => BulkRow[]) => void;
  varying: VaryingColumns;
  onVaryingChange: (varying: VaryingColumns) => void;
  /** From `rowsProblem`, shown under the table once a row is filled. */
  problem: TableProblem | null;
  /** Mark the cell of the problem invalid: once a save was refused. */
  markInvalid: boolean;
}

interface RowItemProps {
  index: number;
  row: BulkRow;
  varying: VaryingColumns;
  /** The cell to mark invalid, if any. */
  invalid: RowField | null;
  only: boolean;
  onChange: (index: number, patch: Partial<BulkRow>) => void;
  onRemove: (index: number) => void;
}

/** A row of the table; memoized, as a pasted table can hold hundreds. */
const RowItem = memo(function RowItem({ index, row, varying, invalid, only, onChange, onRemove }: RowItemProps) {
  // The cell the problem is about says so, and points at the message.
  const cellAria = (field: RowField) =>
    invalid === field ? { "aria-invalid": true as const, "aria-describedby": "bulk-create-problem" } : {};
  return (
    <tr data-testid="bulk-create-row">
      <td className="pr-1 py-0.5">
        <Input
          aria-label={`Name of row ${index + 1}`}
          aria-required="true"
          {...cellAria("name")}
          value={row.name}
          onChange={(e) => onChange(index, { name: e.target.value })}
        />
      </td>
      <td className="pr-1 py-0.5">
        <Input
          aria-label={`Host of row ${index + 1}`}
          aria-required="true"
          {...cellAria("host")}
          value={row.host}
          onChange={(e) => onChange(index, { host: e.target.value })}
        />
      </td>
      {varying.port && (
        <td className="pr-1 py-0.5 w-20">
          <Input
            aria-label={`Port of row ${index + 1}`}
            aria-required="true"
            {...cellAria("port")}
            inputMode="numeric"
            value={row.port}
            onChange={(e) => onChange(index, { port: e.target.value })}
          />
        </td>
      )}
      {varying.tags && (
        <td className="pr-1 py-0.5">
          <Input
            aria-label={`Tags of row ${index + 1}`}
            {...cellAria("tags")}
            value={row.tags}
            onChange={(e) => onChange(index, { tags: e.target.value })}
          />
        </td>
      )}
      <td className="py-0.5">
        <Button
          type="button"
          variant="ghost"
          size="icon"
          aria-label={`Remove row ${index + 1}`}
          title="Remove row"
          disabled={only}
          onClick={() => onRemove(index)}
        >
          <Trash2 className="h-4 w-4" aria-hidden="true" />
        </Button>
      </td>
    </tr>
  );
});

/**
 * The table of the connection form's "Create several" mode: a row per
 * connection, name and host always, port and tags when ticked. Everything
 * else in the form is shared by all of them. Rows can be pasted from a
 * spreadsheet.
 */
export function BulkRows({ rows, onRowsChange, varying, onVaryingChange, problem, markInvalid }: BulkRowsProps) {
  const [paste, setPaste] = useState("");
  // An edit to a row drops the cells it was refused for.
  const setRow = useCallback(
    (index: number, patch: Partial<BulkRow>) =>
      onRowsChange((before) => before.map((row, i) => (i === index ? { ...row, ...patch, leftover: undefined } : row))),
    [onRowsChange],
  );
  const removeRow = useCallback(
    (index: number) => onRowsChange((before) => before.filter((_, i) => i !== index)),
    [onRowsChange],
  );
  const setVarying = (next: VaryingColumns) => {
    onRowsChange((before) => placeLeftover(before, varying, next));
    onVaryingChange(next);
  };
  const filled = rows.filter(isFilled).length;
  const shownProblem = problem && filled > 0 ? problem : null;

  return (
    <section className="space-y-3" aria-labelledby="bulk-create-rows">
      <h3 id="bulk-create-rows" className="text-sm font-medium">
        One row per connection
      </h3>
      <div className="flex flex-wrap gap-4">
        <div className="flex items-center gap-2">
          <Checkbox
            id="bulk-vary-port"
            checked={varying.port}
            onCheckedChange={(v) => setVarying({ ...varying, port: v === true })}
            data-testid="bulk-vary-port"
          />
          <Label htmlFor="bulk-vary-port" className="font-normal">
            Port varies
          </Label>
        </div>
        <div className="flex items-center gap-2">
          <Checkbox
            id="bulk-vary-tags"
            checked={varying.tags}
            onCheckedChange={(v) => setVarying({ ...varying, tags: v === true })}
            data-testid="bulk-vary-tags"
          />
          <Label htmlFor="bulk-vary-tags" className="font-normal">
            Tags vary
          </Label>
        </div>
      </div>
      <table className="w-full text-sm" data-testid="bulk-create-table">
        <thead>
          <tr className="text-left text-xs text-muted-foreground">
            <th className="font-normal">Name</th>
            <th className="font-normal">Host</th>
            {varying.port && <th className="font-normal">Port</th>}
            {varying.tags && <th className="font-normal">Tags</th>}
            <th>
              <span className="sr-only">Remove</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row, index) => (
            <RowItem
              key={index}
              index={index}
              row={row}
              varying={varying}
              invalid={markInvalid && shownProblem?.index === index ? shownProblem.field : null}
              only={rows.length === 1}
              onChange={setRow}
              onRemove={removeRow}
            />
          ))}
        </tbody>
      </table>
      <Button
        type="button"
        variant="outline"
        size="sm"
        onClick={() => onRowsChange((before) => [...before, { ...EMPTY_ROW }])}
        data-testid="bulk-create-add-row"
      >
        <Plus className="h-4 w-4" aria-hidden="true" />
        Row
      </Button>
      <p className="text-xs text-muted-foreground" role="status" data-testid="bulk-create-count">
        {filled} {filled === 1 ? "connection" : "connections"} to create
      </p>
      {/* Read with the cell it marks; a refused save also says it in the form's alert. */}
      {shownProblem && (
        <p id="bulk-create-problem" className="text-xs text-destructive" data-testid="bulk-create-problem">
          {shownProblem.message}
        </p>
      )}
      <div className="space-y-2">
        <Label htmlFor="bulk-create-paste">Or paste rows</Label>
        <Textarea
          id="bulk-create-paste"
          value={paste}
          onChange={(e) => setPaste(e.target.value)}
          placeholder={`name, host${varying.port ? ", port" : ""}${varying.tags ? ", tags" : ""} — one per line, or cells from a spreadsheet`}
          spellCheck={false}
          className="h-20 font-mono text-xs"
          data-testid="bulk-create-paste"
        />
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={!paste.trim()}
          onClick={() => {
            // Pasted rows take the place of an empty table, or follow what is typed.
            const pasted = parseRows(paste, varying);
            // A header alone adds nothing, and leaves the table as it was.
            if (pasted.length > 0) onRowsChange((before) => [...before.filter(isFilled), ...pasted]);
            setPaste("");
          }}
          aria-label="Add these rows"
          data-testid="bulk-create-paste-rows"
        >
          Add
        </Button>
      </div>
    </section>
  );
}
