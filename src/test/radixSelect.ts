import { fireEvent, screen } from "@testing-library/react";

/**
 * Pick `value` in the Radix Select behind `trigger`. Inside a form Radix
 * renders a hidden native `<select>` next to the trigger (for autofill) and
 * follows its `change` events, which jsdom can drive without the pointer
 * capture APIs the popup needs.
 */
export function chooseSelectValue(trigger: HTMLElement, value: string): void {
  // The one right after it: two selects may share a parent.
  const next = trigger.nextElementSibling;
  const native = next?.matches("select") ? next : trigger.parentElement?.querySelector("select");
  if (!native) throw new Error("No native select next to the Radix trigger");
  fireEvent.change(native, { target: { value } });
}

/** Pick a kind of port forward in the connection form: its type first, then the kind. */
export function chooseForwardKind(kind: "port_forward" | "remote_forward" | "dynamic_forward"): void {
  const type = screen.getByTestId("connection-form-type");
  if (!type.textContent?.includes("Port forward")) chooseSelectValue(type, "port_forward");
  if (kind !== "port_forward") {
    chooseSelectValue(screen.getByTestId("connection-form-forward-kind"), kind);
  }
}
