import { describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Input } from "@/components/ui/input";
import { FieldLabel } from "@/components/ui/field-help";

function Field() {
  return (
    <>
      <FieldLabel htmlFor="proxy" helpId="proxy-hint" help="Runs this command.">
        Proxy Command *
      </FieldLabel>
      <Input id="proxy" aria-describedby="proxy-hint" />
    </>
  );
}

describe("FieldLabel with help", () => {
  it("describes the field with the help text while the tooltip is closed", () => {
    render(<Field />);
    expect(screen.queryByRole("tooltip")).toBeNull();
    expect(screen.getByRole("textbox", { name: /proxy command/i })).toHaveAccessibleDescription(
      "Runs this command.",
    );
  });

  it("shows the text when the ? is focused, and a click keeps it open", async () => {
    const user = userEvent.setup();
    render(<Field />);
    await user.tab();
    const help = screen.getByRole("button", { name: "About Proxy Command" });
    expect(help).toHaveFocus();
    expect(await screen.findByRole("tooltip")).toHaveTextContent("Runs this command.");
    await user.click(help);
    expect(screen.getByRole("tooltip")).toBeInTheDocument();
  });

  it("is a plain label without help", () => {
    render(<FieldLabel htmlFor="x">Name</FieldLabel>);
    expect(screen.queryByRole("button")).toBeNull();
  });
});
