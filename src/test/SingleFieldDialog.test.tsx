import { describe, it, expect, vi } from "vitest";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { SingleFieldDialog } from "@/components/ui/single-field-dialog";
import { renderInPanel } from "./panel";

describe("SingleFieldDialog", () => {
  // Its `onClose` clears shared state: called late, it would close the next dialog.
  it("cannot be closed while its submit runs, and closes when it ends", async () => {
    let finish: () => void = () => {};
    const onSubmit = vi.fn(() => new Promise<void>((done) => (finish = done)));
    const onClose = vi.fn();
    renderInPanel(
      <SingleFieldDialog
        idPrefix="t"
        title="New folder"
        description="Name the folder."
        label="Name"
        submitLabel="Create"
        initial="new"
        onSubmit={onSubmit}
        onClose={onClose}
      />,
    );
    fireEvent.click(screen.getByTestId("t-submit"));
    await waitFor(() => expect(onSubmit).toHaveBeenCalled());

    const cancel = screen.getByRole("button", { name: "Cancel" });
    expect(cancel).toBeDisabled();
    fireEvent.click(cancel);
    fireEvent.keyDown(screen.getByTestId("t-input"), { key: "Escape" });
    expect(onClose).not.toHaveBeenCalled();

    await act(async () => finish());
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
  });
});
