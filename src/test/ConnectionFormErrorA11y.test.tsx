import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { ConnectionForm } from "@/components/ConnectionForm";
import { chooseSelectValue } from "./radixSelect";

describe("ConnectionForm error a11y", () => {
  it("renders submit error inside a role=alert region with aria-live", async () => {
    const onSubmit = vi.fn().mockRejectedValue(new Error("Backend exploded"));
    render(
      <ConnectionForm
        open
        onOpenChange={vi.fn()}
        credentials={[
          {
            id: "c1",
            name: "default",
            username: "ubuntu",
            type: "password",
            password: "x",
          },
        ]}
        onSubmit={onSubmit}
      />,
    );
    fireEvent.change(screen.getByLabelText(/name/i), {
      target: { value: "prod" },
    });
    fireEvent.change(screen.getByLabelText("Host *"), {
      target: { value: "1.2.3.4" },
    });
    chooseSelectValue(screen.getByRole("combobox", { name: "Credential" }), "c1");
    fireEvent.click(screen.getByRole("button", { name: /create/i }));
    const alert = await waitFor(() => screen.getByRole("alert"));
    expect(alert).toHaveTextContent("Backend exploded");
    expect(alert).toHaveAttribute("aria-live", "assertive");
    // Submit button should reference the error so SR users can hear context.
    expect(
      screen.getByRole("button", { name: /create/i }),
    ).toHaveAttribute("aria-describedby", alert.id);
  });

  it("does not show the last opening's error when the form opens again", async () => {
    const credentials = [
      { id: "c1", name: "default", username: "ubuntu", type: "password" as const, password: "x" },
    ];
    const props = { onOpenChange: vi.fn(), credentials, onSubmit: vi.fn().mockRejectedValue(new Error("Backend exploded")) };
    const fillAndCreate = () => {
      fireEvent.change(screen.getByLabelText(/name/i), { target: { value: "prod" } });
      fireEvent.change(screen.getByLabelText("Host *"), { target: { value: "1.2.3.4" } });
      chooseSelectValue(screen.getByRole("combobox", { name: "Credential" }), "c1");
      fireEvent.click(screen.getByRole("button", { name: /create/i }));
    };
    const { rerender } = render(<ConnectionForm open {...props} />);
    fillAndCreate();
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("Backend exploded"));

    rerender(<ConnectionForm open={false} {...props} />);
    rerender(<ConnectionForm open {...props} />);

    await new Promise((done) => setTimeout(done, 20));
    expect(screen.queryByText("Backend exploded")).not.toBeInTheDocument();

    // The same failure again, in this opening, does show.
    fillAndCreate();
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("Backend exploded"));
  });

  it("does not show one item's error on the next item opened in the same panel", async () => {
    const a = { id: "a", name: "alpha", host: "10.0.0.1", port: 22, type: "direct" as const, tags: [], credential_id: "c1" };
    const b = { ...a, id: "b", name: "bravo", host: "10.0.0.2" };
    const props = {
      onOpenChange: vi.fn(),
      credentials: [{ id: "c1", name: "default", username: "ubuntu", type: "password" as const, password: "x" }],
      onSubmit: vi.fn().mockRejectedValue(new Error("Backend exploded")),
    };
    const { rerender } = render(<ConnectionForm open connection={a} {...props} />);
    await waitFor(() => expect(screen.getByLabelText(/connection name/i)).toHaveValue("alpha"));
    fireEvent.click(screen.getByRole("button", { name: /save|update/i }));
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("Backend exploded"));

    // Edit on another row swaps the item and leaves the panel open.
    rerender(<ConnectionForm open connection={b} {...props} />);
    await waitFor(() => expect(screen.getByLabelText(/connection name/i)).toHaveValue("bravo"));
    await new Promise((done) => setTimeout(done, 20));
    expect(screen.queryByText("Backend exploded")).not.toBeInTheDocument();
  });
});
