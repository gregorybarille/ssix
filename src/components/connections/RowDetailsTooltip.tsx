import * as React from "react";
import { createPortal } from "react-dom";
import { connectionDetails } from "@/lib/connectionDetails";
import { overlayHost } from "@/lib/overlayHost";
import { cn } from "@/lib/utils";
import type { Connection, Credential } from "@/types";

/** What `connectionDetails` says, label beside value: an open row and a tile's tooltip show it. */
export function ConnectionDetails({
  conn,
  credentials,
  className,
  ...props
}: { conn: Connection; credentials: Credential[] } & React.ComponentProps<"dl">) {
  return (
    <dl className={cn("grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5", className)} {...props}>
      {connectionDetails(conn, credentials).map(([label, value]) => (
        <React.Fragment key={label}>
          <dt className="text-muted-foreground">{label}</dt>
          <dd className="wrap-anywhere">{value}</dd>
        </React.Fragment>
      ))}
    </dl>
  );
}

/** Long enough that a pointer on its way to a row opens none. */
const DELAY_MS = 500;
/** Room kept for the tooltip under a tile; with less, it goes above. Every detail set is about 16 lines. */
const HEIGHT = 330;
const WIDTH = 384;

/**
 * Wraps the tiles of `ConnectionRow`s: what a tile leaves out, when the pointer
 * rests on it or the keyboard focuses it. One tooltip for the list, not one a
 * row, which would double the first render of a long list. The list is not
 * drawn again when it shows. Screen readers get the same words from the row's
 * `aria-description`.
 */
export function RowDetailsTooltip({
  connections,
  credentials,
  children,
}: {
  connections: Connection[];
  credentials: Credential[];
  children: React.ReactNode;
}) {
  const [shown, setShown] = React.useState<{ id: string; box: DOMRect } | null>(null);
  const timer = React.useRef<number | undefined>(undefined);
  const row = React.useRef<HTMLElement | null>(null);

  const hide = React.useCallback(() => {
    window.clearTimeout(timer.current);
    setShown(null);
  }, []);
  React.useEffect(() => () => window.clearTimeout(timer.current), []);
  React.useEffect(() => {
    if (!shown) return;
    window.addEventListener("scroll", hide, true);
    return () => window.removeEventListener("scroll", hide, true);
  }, [shown, hide]);

  const rest = (target: Element | null) => {
    // A button of the row, or a mark with a title, has words of its own.
    const next = target?.closest("button, [title]") ? null : (target?.closest<HTMLElement>("[data-connection-id]") ?? null);
    if (next === row.current) return;
    hide();
    row.current = next;
    if (!next) return;
    timer.current = window.setTimeout(() => {
      if (!next.isConnected || document.querySelector('[role="menu"]')) return;
      setShown({ id: next.dataset.connectionId!, box: next.getBoundingClientRect() });
    }, DELAY_MS);
  };

  const conn = shown && connections.find((c) => c.id === shown.id);
  return (
    <div
      className="contents"
      // Not while dragging a row over the others.
      onPointerOver={(e) => e.buttons === 0 && rest(e.target as Element)}
      onPointerLeave={() => rest(null)}
      // The row stays the current one: a click on it does not bring the tooltip back.
      onPointerDown={hide}
      onFocus={(e) => e.target.matches(":focus-visible") && rest(e.target)}
      onBlur={() => rest(null)}
      // Before the list's own keys, which move the focus.
      onKeyDownCapture={hide}
    >
      {children}
      {conn &&
        createPortal(
          <div
            aria-hidden="true"
            data-testid="connection-tooltip"
            className="pointer-events-none fixed z-50 max-w-96 rounded-md border bg-popover px-3 py-2 text-xs text-popover-foreground shadow-md"
            style={{
              left: Math.max(8, Math.min(shown.box.left + 56, window.innerWidth - WIDTH - 8)),
              ...(shown.box.bottom + HEIGHT < window.innerHeight
                ? { top: shown.box.bottom + 4 }
                : { bottom: window.innerHeight - shown.box.top + 4 }),
            }}
          >
            <p className="mb-1 font-medium wrap-anywhere">{conn.name}</p>
            <ConnectionDetails conn={conn} credentials={credentials} />
          </div>,
          overlayHost(),
        )}
    </div>
  );
}
