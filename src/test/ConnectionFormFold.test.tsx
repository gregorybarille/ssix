import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { describe, it, expect, vi } from "vitest";
import { ConnectionForm } from "@/components/connections/ConnectionForm";
import type { Connection, Credential } from "@/types";
import { chooseSelectValue } from "./radixSelect";

const credentials: Credential[] = [{ id: "c1", name: "default", username: "u", type: "password", password: "" }];
const plain: Connection = { id: "p1", name: "plain", host: "10.0.0.5", port: 22, type: "direct", credential_id: "c1" };

function renderForm(connection?: Connection) {
  const onSubmit = vi.fn().mockResolvedValue(undefined);
  render(
    <ConnectionForm
      open
      onOpenChange={vi.fn()}
      credentials={credentials}
      onSubmit={onSubmit}
      connection={connection}
    />,
  );
  return { onSubmit, toggle: () => screen.getByRole("button", { name: "Advanced options" }) };
}

const proxy = () => screen.queryByRole("textbox", { name: /proxy command/i });

describe("ConnectionForm Advanced options fold", () => {
  it("is closed for a new connection, showing only what a connection needs", () => {
    const { toggle } = renderForm();
    expect(toggle()).toHaveAttribute("aria-expanded", "false");
    expect(proxy()).toBeNull();
    expect(screen.getByRole("textbox", { name: /connection name/i })).toBeInTheDocument();
    expect(screen.getByRole("combobox", { name: /host \*/i })).toBeInTheDocument();
    fireEvent.click(toggle());
    expect(toggle()).toHaveAttribute("aria-expanded", "true");
    expect(proxy()).toBeInTheDocument();
  });

  it("stays closed when editing a connection that uses none of its options", () => {
    const { toggle } = renderForm(plain);
    expect(toggle()).toHaveAttribute("aria-expanded", "false");
  });

  it.each<[string, Partial<Connection>]>([
    ["a proxy command", { proxy_command: "nc %h %p" }],
    ["tags", { tags: ["prod"] }],
    ["a keepalive override", { keepalive_interval: 10 }],
    ["agent forwarding", { agent_forwarding: true }],
  ])("opens when editing a connection with %s, to show it", (_, extra) => {
    const { toggle } = renderForm({ ...plain, ...extra } as Connection);
    expect(toggle()).toHaveAttribute("aria-expanded", "true");
  });

  it("opens itself and focuses the field when a refused save points inside it", async () => {
    const { onSubmit, toggle } = renderForm();
    fireEvent.change(screen.getByRole("textbox", { name: /connection name/i }), { target: { value: "lab" } });
    fireEvent.change(screen.getByRole("combobox", { name: /host \*/i }), { target: { value: "10.0.0.5" } });
    chooseSelectValue(screen.getByRole("combobox", { name: "Credential" }), "c1");
    fireEvent.click(toggle());
    fireEvent.change(proxy()!, { target: { value: "nc %Z" } });
    fireEvent.click(toggle());
    expect(proxy()).toBeNull();

    fireEvent.submit(screen.getByRole("button", { name: /create/i }).closest("form")!);

    await waitFor(() => expect(toggle()).toHaveAttribute("aria-expanded", "true"));
    await waitFor(() => expect(proxy()).toHaveFocus());
    expect(proxy()).toHaveAttribute("aria-invalid", "true");
    expect(onSubmit).not.toHaveBeenCalled();
  });
  it("opens itself for a refused tag too, and marks the field", async () => {
    const { onSubmit, toggle } = renderForm();
    fireEvent.change(screen.getByRole("textbox", { name: /connection name/i }), { target: { value: "lab" } });
    fireEvent.change(screen.getByRole("combobox", { name: /host \*/i }), { target: { value: "10.0.0.5" } });
    chooseSelectValue(screen.getByRole("combobox", { name: "Credential" }), "c1");
    fireEvent.click(toggle());
    const tags = () => screen.getByRole("textbox", { name: "Tags" });
    fireEvent.change(tags(), { target: { value: "x".repeat(65) } });
    fireEvent.keyDown(tags(), { key: "Enter" });
    fireEvent.click(toggle());

    fireEvent.submit(screen.getByRole("button", { name: /create/i }).closest("form")!);

    await waitFor(() => expect(toggle()).toHaveAttribute("aria-expanded", "true"));
    await waitFor(() => expect(tags()).toHaveFocus());
    expect(tags()).toHaveAttribute("aria-invalid", "true");
    expect(tags()).toHaveAccessibleDescription(/64 characters/);
    expect(onSubmit).not.toHaveBeenCalled();
  });
});
