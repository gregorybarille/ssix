import * as React from "react";
import { ChevronRight, CircleHelp } from "lucide-react";

import { cn } from "@/lib/utils";
import { Label } from "./label";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "./tooltip";

interface FieldHelpProps {
  /** Id of the hidden copy of the text, for the field's `aria-describedby`. */
  id: string;
  /** What the help is about, for the button's accessible name. */
  label: string;
  children: React.ReactNode;
  className?: string;
}

/**
 * The explanation of a field, behind a "?" beside its label, so a form shows
 * its labels and values and not a paragraph under each. The text also stays in
 * the page, visually hidden under `id`, for the field to point at with
 * `aria-describedby`: a screen reader hears it without finding the button.
 */
export function FieldHelp({ id, label, children, className }: FieldHelpProps) {
  const button = React.useRef<HTMLButtonElement>(null);
  const [open, setOpen] = React.useState(false);
  return (
    <>
      <TooltipProvider>
        <Tooltip open={open} onOpenChange={setOpen}>
          {/* A click opens the text and keeps it open: Radix would close it, and
              a webview that does not focus a button on click would show nothing. */}
          <TooltipTrigger
            asChild
            onPointerDown={(e) => e.preventDefault()}
            onClick={(e) => {
              e.preventDefault();
              setOpen(true);
            }}
          >
            <button
              ref={button}
              type="button"
              aria-label={`About ${label}`}
              className={cn(
                "inline-flex shrink-0 rounded-full text-muted-foreground-soft outline-none hover:text-foreground focus-visible:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50",
                className,
              )}
            >
              <CircleHelp className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </TooltipTrigger>
          <TooltipContent
            side="top"
            align="start"
            className="max-w-80 leading-relaxed"
            onPointerDownOutside={(e) => {
              if (button.current?.contains(e.target as Node)) e.preventDefault();
            }}
          >
            {children}
          </TooltipContent>
        </Tooltip>
      </TooltipProvider>
      <span id={id} className="sr-only">
        {children}
      </span>
    </>
  );
}

interface FieldLabelProps extends React.ComponentProps<typeof Label> {
  /** Help text for the "?" beside the label; `helpId` names its hidden copy. */
  help?: React.ReactNode;
  helpId?: string;
}

/** A field's label with its optional "?" help on the same line. */
export function FieldLabel({ help, helpId, children, ...props }: FieldLabelProps) {
  if (!help || !helpId) return <Label {...props}>{children}</Label>;
  return (
    <div className="flex items-center gap-1.5">
      <Label {...props}>{children}</Label>
      <FieldHelp id={helpId} label={labelText(children)}>
        {help}
      </FieldHelp>
    </div>
  );
}

/** The words of a label, without the " *" of a required field. */
function labelText(node: React.ReactNode): string {
  return React.Children.toArray(node)
    .map((child) =>
      typeof child === "string" || typeof child === "number"
        ? String(child)
        : React.isValidElement<{ children?: React.ReactNode }>(child)
          ? labelText(child.props.children)
          : "",
    )
    .join("")
    .replace(/\s*\*$/, "")
    .trim();
}

interface SectionHeadingProps {
  /** Id of the heading, for the group's `aria-labelledby`. */
  id: string;
  title: React.ReactNode;
  /** Help text for the "?" beside the title; `helpId` names its hidden copy. */
  help?: React.ReactNode;
  helpId?: string;
  className?: string;
}

/** A section title with its optional "?" help on the same line. */
export function SectionHeading({
  id,
  title,
  help,
  helpId,
  className = "text-sm font-medium",
}: SectionHeadingProps) {
  return (
    <div className="flex items-center gap-1.5">
      <h3 id={id} className={className}>
        {title}
      </h3>
      {help && (
        <FieldHelp id={helpId ?? `${id}-help`} label={labelText(title)}>
          {help}
        </FieldHelp>
      )}
    </div>
  );
}

interface FormSectionProps {
  /** Id of the heading, which names the group. */
  id: string;
  title: string;
  help?: React.ReactNode;
  children: React.ReactNode;
}

/** A titled group of fields in a long form, set off by a rule above its heading. */
export function FormSection({ id, title, help, children }: FormSectionProps) {
  return (
    <div role="group" aria-labelledby={id} className="space-y-4 border-t pt-4">
      <SectionHeading
        id={id}
        title={title}
        help={help}
        className="text-xs font-semibold uppercase tracking-wider text-muted-foreground-soft"
      />
      {children}
    </div>
  );
}

interface FormFoldProps {
  /** Base id: the content is `<id>-content`, the toggle `<id>-toggle`. */
  id: string;
  title: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  children: React.ReactNode;
}

/**
 * Fields a long form keeps out of the way until asked for, behind a chevron.
 * The fields stay mounted while closed (`hidden`), so their values, their
 * errors and the error reveal still find them; `useRevealFirstError` opens
 * the fold that holds the first invalid field.
 */
export function FormFold({ id, title, open, onOpenChange, children }: FormFoldProps) {
  return (
    <div className="space-y-4 border-t pt-4">
      <button
        type="button"
        id={`${id}-toggle`}
        aria-expanded={open}
        aria-controls={`${id}-content`}
        onClick={() => onOpenChange(!open)}
        data-testid={`${id}-toggle`}
        className="flex w-full items-center gap-1.5 rounded-sm text-sm font-medium outline-none hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50"
      >
        <ChevronRight
          className={cn("h-4 w-4 shrink-0 transition-transform", open && "rotate-90")}
          aria-hidden="true"
        />
        {title}
      </button>
      <div id={`${id}-content`} data-fold-content hidden={!open} className="space-y-4">
        {children}
      </div>
    </div>
  );
}

