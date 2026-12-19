import * as React from "react";
import { XIcon } from "lucide-react";
import { Dialog as DialogPrimitive } from "radix-ui";

import { focusWasTaken } from "@/lib/focus";
import { cn } from "@/lib/utils";
import { BUTTON_ROW } from "./button";
import { usePanelSlot } from "./panel-slot";
import { overlayHost } from "@/lib/overlayHost";

function Dialog({
  modal,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Root>) {
  return <DialogPrimitive.Root data-slot="dialog" modal={modal ?? false} {...props} />;
}

function DialogPortal({
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Portal>) {
  return <DialogPrimitive.Portal data-slot="dialog-portal" {...props} />;
}

/**
 * How a dialog sits in the app:
 * - `panel` (default): fills the right-hand panel column beside the view.
 * - `confirm`: centred over a dimmed app, which waits for the answer. Its
 *   `<Dialog>` takes `modal`, which is what keeps the app out of reach.
 * - `palette`: centred over the app, for the command palette and the connect picker.
 */
type DialogKind = "panel" | "confirm" | "palette";

const CENTERED =
  "fixed top-[50%] left-[50%] z-50 max-h-[calc(100vh-5rem)] w-full max-w-[calc(100vw-2rem)] translate-x-[-50%] translate-y-[-50%] rounded-xl border border-border/80 bg-card p-6 shadow-2xl shadow-black/25 outline-none ring-1 ring-white/5";

const KIND_CLASSES: Record<DialogKind, string> = {
  panel:
    "relative flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto border-b border-border bg-card p-6 outline-none last:border-b-0",
  confirm: `${CENTERED} flex flex-col gap-4 overflow-y-auto sm:max-w-md [&_[data-slot=dialog-title]]:pr-6`,
  palette:
    `${CENTERED} grid gap-4 overflow-hidden duration-200 data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=closed]:zoom-out-95 data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-95 sm:max-w-lg`,
};

/**
 * Fades in but not out: it stays clickable until it is removed, so fading out
 * it would take the click meant for what is behind it.
 */
function DialogOverlay({
  className,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Overlay>) {
  return (
    <DialogPrimitive.Overlay
      data-slot="dialog-overlay"
      className={cn(
        "fixed inset-0 z-50 bg-black/50 data-[state=open]:animate-in data-[state=open]:fade-in-0",
        className,
      )}
      {...props}
    />
  );
}

/*
 * Track the last interactive element the user focused
 * outside any open Dialog. Radix's built-in focus restore relies on
 * `document.activeElement` at content-mount time, which is often
 * already <body> in jsdom and Safari/WebKit (button click doesn't
 * always retain focus before a synchronously-opening dialog mounts).
 *
 * We attach document-level focusin and pointerdown listeners (capture
 * phase) and remember the most recent NON-dialog element that received
 * focus or a pointer press. On dialog close we restore focus to that
 * element if it's still connected to the document.
 */
/** Gone as soon as they have been used, so never what focus returns to. */
const PASSING_THROUGH = "[role='dialog'], [role='menu']";
/**
 * For a button whose press takes no focus (it prevents its mousedown): a dialog
 * it opens gives the keyboard back to what had it, not to the button. Reached
 * with Tab, the button has the focus and gets it back as any other.
 */
export const PRESS_KEEPS_FOCUS = { "data-press-keeps-focus": "" };
let lastNonDialogFocus: HTMLElement | null = null;
let listenerInstalled = false;
function ensureFocusTrackerInstalled() {
  if (listenerInstalled || typeof document === "undefined") return;
  listenerInstalled = true;
  document.addEventListener(
    "focusin",
    (event) => {
      const target = event.target as HTMLElement | null;
      if (!target || target === document.body) return;
      if (target.closest(PASSING_THROUGH)) return;
      lastNonDialogFocus = target;
    },
    true,
  );
  document.addEventListener(
    "pointerdown",
    (event) => {
      const target = event.target as HTMLElement | null;
      if (!target) return;
      const focusable = target.closest<HTMLElement>(
        "button, [href], [tabindex]:not([tabindex='-1']), input, select, textarea",
      );
      if (
        focusable &&
        !focusable.closest(PASSING_THROUGH) &&
        !focusable.hasAttribute("data-press-keeps-focus")
      ) {
        lastNonDialogFocus = focusable;
      }
    },
    true,
  );
}

function readLastNonDialogFocus(): HTMLElement | null {
  if (lastNonDialogFocus && !lastNonDialogFocus.isConnected) {
    // Stale reference (RTL cleanup, parent re-mount, etc.) — drop it.
    lastNonDialogFocus = null;
  }
  return lastNonDialogFocus;
}

/**
 * Takes the caret away with the field that holds it, as the dialog goes. Left
 * behind in the page, it makes WebKit on macOS look for the word before it, back
 * through the text of the whole app and in a time that grows with its square:
 * 4.6 s with 500 connections listed behind the palette. Before the content is
 * removed, hence an effect of a child of it; what has the keyboard elsewhere
 * keeps its caret.
 */
function DropCaret() {
  const ref = React.useRef<HTMLSpanElement>(null);
  React.useLayoutEffect(() => {
    const content = ref.current?.parentElement;
    return () => {
      if (content?.contains(document.activeElement)) getSelection()?.removeAllRanges();
    };
  }, []);
  return <span ref={ref} hidden />;
}

function DialogContent({
  className,
  children,
  kind = "panel",
  onOpenAutoFocus,
  onCloseAutoFocus,
  onInteractOutside,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Content> & {
  kind?: DialogKind;
}) {
  const triggerRef = React.useRef<HTMLElement | null>(null);
  // The list or view the trigger was in, for the fallback when the trigger is gone.
  const scopeRef = React.useRef<HTMLElement | null>(null);
  const slot = usePanelSlot();

  ensureFocusTrackerInstalled();

  return (
    <DialogPortal data-slot="dialog-portal" container={kind === "panel" && slot ? slot : overlayHost()}>
      {kind === "confirm" && <DialogOverlay />}
      <DialogPrimitive.Content
        data-slot="app-panel-content"
        data-kind={kind}
        onInteractOutside={(event) => {
          onInteractOutside?.(event);
          // A panel sits beside the view the user keeps working in, so
          // clicking or tabbing there never closes it; Escape, Cancel and
          // the close button do. A stray click must not answer a confirmation
          // either.
          if (kind !== "palette") event.preventDefault();
        }}
        onOpenAutoFocus={(event) => {
          // Only now: this stays mounted with its <Dialog> while closed, so what had
          // focus at its first render says nothing about what opened it. A click need
          // not leave focus on what was clicked, hence the tracker first.
          const active = document.activeElement;
          triggerRef.current =
            readLastNonDialogFocus() ??
            (active instanceof HTMLElement && active !== document.body ? active : null);
          // Where to land if the trigger is gone at close: its list, else its view.
          scopeRef.current =
            triggerRef.current?.closest<HTMLElement>('[role="list"], [role="tree"], [role="grid"], main') ?? null;
          onOpenAutoFocus?.(event);
        }}
        onCloseAutoFocus={(event) => {
          onCloseAutoFocus?.(event);
          if (event.defaultPrevented) return;
          if (focusWasTaken()) {
            event.preventDefault();
            return;
          }
          // Final attempt: if we never captured a stable trigger, try
          // the live tracker one more time.
          if (!triggerRef.current || !triggerRef.current.isConnected) {
            const candidate = readLastNonDialogFocus();
            if (candidate && candidate.isConnected) {
              triggerRef.current = candidate;
            }
          }
          if (triggerRef.current && triggerRef.current.isConnected) {
            event.preventDefault();
            triggerRef.current.focus();
            return;
          }
          // What opened it is gone (the empty list's button, once its first item
          // was made): the row in the tab order of where it was, rather than
          // nowhere. Only from a list or a view: opened from nothing, it goes
          // back to nothing.
          const scope = scopeRef.current;
          const row =
            scope && scope.isConnected
              ? scope.querySelector<HTMLElement>('[data-roving-index][tabindex="0"]')
              : null;
          if (row) {
            event.preventDefault();
            row.focus();
          }
        }}
        className={cn(KIND_CLASSES[kind], className)}
        {...props}
      >
        {/*
          NO empty fallback DialogDescription
          here. Previously this primitive rendered an empty sr-only
          <DialogPrimitive.Description /> to silence Radix's
          missing-description warning. That broke the wiring: Radix's
          Description provides a stable id via context, and both the
          empty fallback and any caller-rendered <DialogDescription>
          end up sharing that id. Per HTML, getElementById() returns
          the FIRST matching element — i.e. the empty fallback —
          which means screen readers got an empty description even
          when the caller rendered a real one.

          Every dialog in SSIX must now render a real <DialogDescription>
          (or pass `aria-describedby={undefined}` if the dialog truly
          has no descriptive prose, which is rare). The console
          warning Radix emits is the intended signal that a dialog
          needs prose for accessibility.
        */}
        {children}
        <DropCaret />
        <DialogPrimitive.Close
          data-slot="dialog-close"
          className="absolute top-4 right-4 rounded-xs opacity-70 ring-offset-background transition-opacity hover:opacity-100 focus:ring-2 focus:ring-ring focus:ring-offset-2 focus:outline-hidden disabled:pointer-events-none data-[state=open]:bg-accent data-[state=open]:text-muted-foreground [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4"
        >
          <XIcon />
          <span className="sr-only">Close</span>
        </DialogPrimitive.Close>
      </DialogPrimitive.Content>
    </DialogPortal>
  );
}

function DialogHeader({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="dialog-header"
      className={cn("flex flex-col gap-2 text-center sm:text-left", className)}
      {...props}
    />
  );
}

/** Left and Right move between a footer's buttons, as Tab and Shift+Tab do. */
function moveBetweenButtons(event: React.KeyboardEvent<HTMLDivElement>) {
  if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
  const buttons = [...event.currentTarget.querySelectorAll<HTMLButtonElement>("button:not(:disabled)")];
  const at = buttons.indexOf(event.target as HTMLButtonElement);
  if (at < 0) return;
  event.preventDefault();
  buttons[at + (event.key === "ArrowRight" ? 1 : -1)]?.focus();
}

function DialogFooter({
  className,
  ...props
}: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="dialog-footer"
      onKeyDown={moveBetweenButtons}
      className={cn(
        // One line, at any width; every footer button as wide where there is room, so Cancel and Save line up across forms.
        BUTTON_ROW,
        "justify-end",
        className,
      )}
      {...props}
    />
  );
}

function DialogTitle({
  className,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Title>) {
  return (
    <DialogPrimitive.Title
      data-slot="dialog-title"
      className={cn("text-lg leading-none font-semibold", className)}
      {...props}
    />
  );
}

function DialogDescription({
  className,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Description>) {
  return (
    <DialogPrimitive.Description
      data-slot="dialog-description"
      className={cn("text-sm text-muted-foreground", className)}
      {...props}
    />
  );
}

export {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
};
