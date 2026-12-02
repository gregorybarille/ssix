import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { ConnectionForm } from "@/components/ConnectionForm";
import { connectionTextErrors } from "@/lib/connectionLimits";
import type { Connection, Credential } from "@/types";

const cred: Credential = { id: "c1", name: "root", username: "root", type: "password", password: "" };

const saved: Connection = {
  id: "web",
  name: "web",
  host: "web.example",
  port: 22,
  type: "direct",
  credential_id: cred.id,
};

function renderForm(connection: Connection) {
  const onSubmit = vi.fn().mockResolvedValue(undefined);
  render(
    <ConnectionForm open onOpenChange={vi.fn()} connection={connection} credentials={[cred]} onSubmit={onSubmit} />,
  );
  return onSubmit;
}

describe("connectionTextErrors", () => {
  it("applies the backend's limits to the extra arguments and the tags", () => {
    expect(connectionTextErrors({ extra_args: "-C ".repeat(300), tags: ["a", " A ", ""] })).toEqual({});
    expect(connectionTextErrors({ extra_args: "a".repeat(1025) }).extra_args).toMatch(/1024 characters/);
    expect(connectionTextErrors({ extra_args: "-C\n-v" }).extra_args).toMatch(/control characters/);
    expect(connectionTextErrors({ tags: ["x".repeat(65)] }).tags).toMatch(/64 characters/);
    const tags = Array.from({ length: 65 }, (_, i) => `t${i}`);
    expect(connectionTextErrors({ tags }).tags).toBe("A connection can have at most 64 tags");
    // Repeats are merged on save, so they do not count.
    expect(connectionTextErrors({ tags: [...tags.slice(0, 64), "T0"] })).toEqual({});
  });
});

describe("ConnectionForm's text limits", () => {
  it("shows a refused value under its field and saves nothing", async () => {
    const onSubmit = renderForm({ ...saved, extra_args: "a".repeat(1025), tags: ["y".repeat(65)] });
    fireEvent.click(screen.getByTestId("connection-form-submit"));
    expect(await screen.findByText(/Additional SSH arguments must be 1024/)).toHaveAttribute(
      "id",
      "extra_args-error",
    );
    expect(screen.getByText(/A tag must be 64/)).toHaveAttribute("id", "tags-error");
    expect(screen.getByLabelText("Additional SSH Arguments")).toHaveAttribute("aria-invalid", "true");
    expect(onSubmit).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText("Additional SSH Arguments"), { target: { value: "-C" } });
    expect(screen.queryByText(/Additional SSH arguments must be/)).toBeNull();
  });

  it("saves values within the limits", async () => {
    const onSubmit = renderForm({ ...saved, extra_args: "-C", tags: ["prod"] });
    fireEvent.click(screen.getByTestId("connection-form-submit"));
    await waitFor(() => expect(onSubmit).toHaveBeenCalled());
  });
});
