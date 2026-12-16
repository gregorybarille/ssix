import type { ChangeKind, ItemChange } from "@/types";
import { Badge } from "./badge";

export const LIST_LABELS: Record<string, string> = {
  connections: "Connections",
  credentials: "Credentials",
  snippets: "Snippets",
  settings: "Settings",
};

/** How a change is said; a restore says it its own way. */
export const CHANGE_LABELS: Record<ChangeKind, string> = { added: "Added", removed: "Removed", changed: "Changed" };

/** Green for what comes, red for what goes, amber for what differs; the label says it in words. */
const CHANGE_COLORS: Record<ChangeKind, string> = {
  added: "bg-success/10 text-success",
  removed: "bg-destructive/10 text-destructive",
  changed: "bg-warning/10 text-warning",
};

/** The list an item shows under: the stored scripts are snippets to the user. */
export const listOf = (item: ItemChange) => (item.list === "scripts" ? "snippets" : item.list);

/** The items by the list they are in, in the order they come. */
export function groupByList(items: ItemChange[]): [string, ItemChange[]][] {
  const groups = new Map<string, ItemChange[]>();
  for (const item of items) groups.set(listOf(item), [...(groups.get(listOf(item)) ?? []), item]);
  return [...groups];
}

/** One item and what differs in it; `children` go under that. */
export function ChangedItem({
  item,
  labels,
  testId,
  children,
}: {
  item: ItemChange;
  labels: Record<ChangeKind, string>;
  testId: string;
  children?: React.ReactNode;
}) {
  return (
    <li className="space-y-1 py-1.5" data-testid={testId} data-name={item.name} data-change={item.change}>
      <div className="flex items-center gap-2 text-sm">
        <Badge variant="secondary" className={CHANGE_COLORS[item.change]}>{labels[item.change]}</Badge>
        <span className="truncate">{item.name}</span>
      </div>
      {item.fields.length > 0 && (
        <dl className="ml-2 space-y-0.5 text-xs">
          {item.fields.map((f) => (
            <div key={f.field} className="flex flex-wrap gap-x-1.5">
              <dt className="font-mono text-muted-foreground">{f.field}</dt>
              {/* Code is shown whole, in its own lines, never in a box that hides some. */}
              <dd className="min-w-0 whitespace-pre-wrap break-all">
                {f.secret ? (
                  <span className="text-muted-foreground">changed</span>
                ) : item.change === "added" ? (
                  f.restored
                ) : (
                  <>
                    <span className="text-muted-foreground-soft line-through">{f.now ?? "not set"}</span>
                    {" → "}
                    <span>{f.restored ?? "not set"}</span>
                  </>
                )}
              </dd>
            </div>
          ))}
        </dl>
      )}
      {children}
    </li>
  );
}

interface ItemChangesProps {
  items: ItemChange[];
  /** How each kind of change is said here ("Comes back" for a restore). */
  labels: Record<ChangeKind, string>;
  /** Of each item's row. */
  testId: string;
}

/** The items of one list. */
export function ChangedItems({ items, labels, testId }: ItemChangesProps) {
  return (
    <ul className="divide-y divide-border">
      {/* Names can repeat, and the list never reorders: the position is the key. */}
      {items.map((item, i) => (
        <ChangedItem key={i} item={item} labels={labels} testId={testId} />
      ))}
    </ul>
  );
}

/**
 * Item by item, grouped by list: what a restore would change, or what the
 * config changed since its last commit. `now` is the field before, `restored`
 * after.
 */
export function ItemChanges({ items, labels, testId }: ItemChangesProps) {
  return (
    <>
      {groupByList(items).map(([list, listed]) => (
        <section key={list} className="space-y-1">
          <h3 className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
            {LIST_LABELS[list] ?? list}
          </h3>
          <ChangedItems items={listed} labels={labels} testId={testId} />
        </section>
      ))}
    </>
  );
}
