import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { ConnectionForm } from "@/components/connections/ConnectionForm";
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

describe("ConnectionForm: finding what to fix, and starting a credential", () => {
  const credentials = [
    { id: "c1", name: "default", username: "ubuntu", type: "password" as const, password: "x" },
  ];

  it("focuses the first refused field and shows the message beside the buttons", async () => {
    render(<ConnectionForm open onOpenChange={vi.fn()} credentials={credentials} onSubmit={vi.fn()} />);
    // Host, below the name the form opened on, is the field left wrong.
    fireEvent.change(screen.getByLabelText(/connection name/i), { target: { value: "prod" } });
    chooseSelectValue(screen.getByRole("combobox", { name: "Credential" }), "c1");
    fireEvent.click(screen.getByRole("button", { name: /create/i }));

    const host = screen.getByLabelText("Host *");
    await waitFor(() => expect(host).toHaveFocus());
    expect(host).toHaveAttribute("aria-invalid", "true");
    const alert = screen.getByTestId("connection-form-error");
    // Not inside the part of the form that scrolls.
    expect(alert.closest(".overflow-y-auto")).toBeNull();
  });

  it("offers New credential in the picker, which opens the Password tab saved under a name", async () => {
    render(
      <ConnectionForm
        open
        onOpenChange={vi.fn()}
        credentials={credentials}
        onSubmit={vi.fn()}
        onCreateCredential={vi.fn()}
      />,
    );
    const picker = screen.getByRole("combobox", { name: "Credential" });
    chooseSelectValue(picker, "__new_credential__");

    const username = await waitFor(() => screen.getByTestId("connection-form-inline-username"));
    await waitFor(() => expect(username).toHaveFocus());
    expect(screen.getByTestId("connection-form-auth-password")).toHaveAttribute("data-state", "active");
    expect(screen.getByTestId("connection-form-save-credential")).toHaveAttribute("data-state", "checked");
    expect(screen.getByTestId("connection-form-save-credential-name")).not.toHaveValue("");
  });

  it("has no New credential item where none can be made", () => {
    render(<ConnectionForm open onOpenChange={vi.fn()} credentials={credentials} onSubmit={vi.fn()} />);
    const native = screen.getByRole("combobox", { name: "Credential" }).parentElement!.querySelector("select")!;
    expect([...native.options].map((o) => o.value)).not.toContain("__new_credential__");
  });
});

describe("ConnectionForm: keepalive seconds out of range", () => {
  const credentials = [
    { id: "c1", name: "default", username: "ubuntu", type: "password" as const, password: "x" },
  ];

  it.each(["-5", "5000", "1.5"])("refuses %s under the field instead of saving another number", async (typed) => {
    const onSubmit = vi.fn();
    render(<ConnectionForm open onOpenChange={vi.fn()} credentials={credentials} onSubmit={onSubmit} />);
    fireEvent.change(screen.getByLabelText(/connection name/i), { target: { value: "prod" } });
    fireEvent.change(screen.getByLabelText("Host *"), { target: { value: "1.2.3.4" } });
    chooseSelectValue(screen.getByRole("combobox", { name: "Credential" }), "c1");
    const keepalive = screen.getByTestId("connection-form-keepalive");
    fireEvent.change(keepalive, { target: { value: typed } });
    fireEvent.blur(keepalive);
    fireEvent.click(screen.getByRole("button", { name: /create/i }));

    await waitFor(() => expect(keepalive).toHaveFocus());
    expect(keepalive).toHaveValue(Number(typed));
    expect(screen.getByText("Enter whole seconds from 0 to 3600")).toBeInTheDocument();
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("does not carry a refused keepalive over to the next connection opened", () => {
    const a = { id: "a", name: "alpha", host: "10.0.0.1", port: 22, type: "direct" as const, tags: [], credential_id: "c1", keepalive_interval: 10 };
    const b = { ...a, id: "b", name: "bravo", keepalive_interval: 30 };
    const props = { onOpenChange: vi.fn(), credentials, onSubmit: vi.fn() };
    const { rerender } = render(<ConnectionForm open connection={a} {...props} />);
    const typed = screen.getByTestId("connection-form-keepalive");
    fireEvent.change(typed, { target: { value: "70000" } });
    fireEvent.blur(typed);
    expect(typed).toHaveAttribute("aria-invalid", "true");

    rerender(<ConnectionForm open connection={b} {...props} />);
    const shown = screen.getByTestId("connection-form-keepalive");
    expect(shown).toHaveValue(30);
    expect(shown).not.toHaveAttribute("aria-invalid");
  });
});
