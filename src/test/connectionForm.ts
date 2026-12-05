import { fireEvent, screen } from "@testing-library/react";

/** Open the connection form's "Advanced options" fold, closed for a new connection. */
export function openAdvancedOptions(): void {
  const toggle = screen.getByRole("button", { name: "Advanced options" });
  if (toggle.getAttribute("aria-expanded") !== "true") fireEvent.click(toggle);
}
