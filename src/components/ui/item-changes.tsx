import type { ChangeKind, ItemChange } from "@/types";
import { Badge } from "./badge";

const LIST_LABELS: Record<string, string> = {
  connections: "Connections",
  credentials: "Credentials",
  scripts: "Scripts",
  snippets: "Snippets",
  settings: "Settings",
};

/** The items by the list they are in, in the order they come. */
function groupByList(items: ItemChange[]): [string, ItemChange[]][] {
  const groups = new Map<string, ItemChange[]>();
  for (const item of items) groups.set(item.list, [...(groups.get(item.list) ?? []), item]);
  return [...groups];
}

function Item({
  item,
  labels,
  testId,
}: {
  item: ItemChange;
  labels: Record<ChangeKind, string>;
  testId: string;
}) {
  return (
    <li className="space-y-1 py-1.5" data-testid={testId} data-name={item.name} data-change={item.change}>
      <div className="flex items-center gap-2 text-sm">
        <Badge variant={item.change === "removed" ? "destructive" : "secondary"}>{labels[item.change]}</Badge>
        <span className="truncate">{item.name}</span>
      </div>
      {item.fields.length > 0 && (
        <dl className="ml-2 space-y-0.5 text-xs">
          {item.fields.map((f) => (
            <div key={f.field} className="flex flex-wrap gap-x-1.5">
              <dt className="font-mono text-muted-foreground">{f.field}</dt>
              <dd className="break-all">
                {f.secret ? (
                  <span className="text-muted-foreground">changed</span>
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
    </li>
  );
}

/**
 * Item by item, grouped by list: what a restore would change, or what the
 * config changed since its last commit. `now` is the field before, `restored`
 * after.
 */
export function ItemChanges({
  items,
  labels,
  testId,
}: {
  items: ItemChange[];
  /** How each kind of change is said here ("Comes back" for a restore). */
  labels: Record<ChangeKind, string>;
  /** Of each item's row. */
  testId: string;
}) {
  return (
    <>
      {groupByList(items).map(([list, listed]) => (
        <section key={list} className="space-y-1">
          <h3 className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
            {LIST_LABELS[list] ?? list}
          </h3>
          <ul className="divide-y divide-border">
            {/* Names can repeat, and the list never reorders: the position is the key. */}
            {listed.map((item, i) => (
              <Item key={i} item={item} labels={labels} testId={testId} />
            ))}
          </ul>
        </section>
      ))}
    </>
  );
}
