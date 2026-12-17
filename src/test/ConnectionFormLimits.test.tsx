import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { ConnectionForm } from "@/components/connections/ConnectionForm";
import { connectionTextErrors } from "@/lib/connectionLimits";
import { envErrors, envPayload, OF_THE_SHELL } from "@/lib/env";
import { useConnectionsStore } from "@/store/useConnectionsStore";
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

function renderForm(connection: Connection, isClone = false) {
  const onSubmit = vi.fn().mockResolvedValue(undefined);
  render(
    <ConnectionForm
      open
      onOpenChange={vi.fn()}
      connection={connection}
      credentials={[cred]}
      onSubmit={onSubmit}
      isClone={isClone}
    />,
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

describe("envErrors", () => {
  const v = (name: string, value = "") => ({ name, value });

  it("applies the backend's rules to each row", () => {
    expect(envErrors([v("_A1"), v("http_proxy", "x"), v("HTTP_PROXY", "é".repeat(450)), v(" B ")])).toEqual({});
    for (const bad of ["1A", "A-B", "A;id", "É", "A".repeat(65)]) {
      expect(envErrors([v(bad)])[0]).toMatch(/letters, digits/);
    }
    for (const bad of ["x\ny", "x\u0085", "x".repeat(901), "'".repeat(226), "\\".repeat(226)]) {
      expect(envErrors([v("A", bad)])[0]).toMatch(/900 characters/);
    }
    expect(envErrors([v("", "x")])[0]).toMatch(/required/);
    for (const own of ["UID", "GID", "status", "path"]) {
      expect(envErrors([v(own, "5")])[0]).toMatch(/belongs to the shell/);
    }
    expect(envErrors([v("PATH", "/bin")])).toEqual({});
    const two = (b: number) => envErrors([v("A", "x".repeat(800)), v("B", "x".repeat(b))]);
    expect(two(390)).toEqual({});
    expect(two(391)).toEqual({ 1: expect.stringMatching(/1200 characters or fewer in all/) });
    expect(envErrors([v("A"), v("B"), v("A ")])).toEqual({ 2: "A is already in the list" });
  });

  it("refuses the same names as the backend", () => {
    const rust = readFileSync(resolve("src-tauri/src/ssh/env.rs"), "utf8");
    const list = /const OF_THE_SHELL: &str = "([^"]+)"/.exec(rust)?.[1];
    expect(list?.replace(/\\\r?\n/g, "").trim().split(/\s+/)).toEqual(OF_THE_SHELL);
  });

  it("saves no blank row", () => {
    expect(envPayload([v(" "), v(" A ", " x ")])).toEqual([v("A", " x ")]);
    expect(envPayload([v("")])).toBeUndefined();
    expect(envPayload(undefined)).toBeUndefined();
  });
});

describe("ConnectionForm's text limits", () => {
  it("checks the environment variables under their own row, and saves them", async () => {
    const onSubmit = renderForm({ ...saved, env: [{ name: "STAGE", value: "prod" }] });
    const names = () => screen.getAllByTestId("connection-form-env-name");
    const values = () => screen.getAllByTestId("connection-form-env-value");
    fireEvent.click(screen.getByTestId("connection-form-env-add"));
    expect(names()[1]).toHaveFocus();
    fireEvent.change(names()[1], { target: { value: "MY VAR" } });
    fireEvent.change(values()[1], { target: { value: "it's" } });
    fireEvent.click(screen.getByTestId("connection-form-submit"));
    const error = await screen.findByTestId("connection-form-env-error");
    expect(names()[1]).toHaveAttribute("aria-describedby", error.id);
    expect(names()[0]).not.toHaveAttribute("aria-invalid");
    expect(onSubmit).not.toHaveBeenCalled();

    fireEvent.change(names()[1], { target: { value: "MY_VAR" } });
    expect(screen.queryByTestId("connection-form-env-error")).toBeNull();
    fireEvent.click(screen.getByTestId("connection-form-env-add"));
    fireEvent.click(screen.getByTestId("connection-form-submit"));
    await waitFor(() => expect(onSubmit).toHaveBeenCalled());
    expect(onSubmit.mock.calls[0][0].env).toEqual([
      { name: "STAGE", value: "prod" },
      { name: "MY_VAR", value: "it's" },
    ]);
  });

  it("does not take a variable added and then removed for an unsaved change", () => {
    renderForm(saved);
    fireEvent.click(screen.getByTestId("connection-form-env-add"));
    fireEvent.click(screen.getByTestId("connection-form-env-remove"));
    expect(screen.getByTestId("connection-form-env-add")).toHaveFocus();
    fireEvent.click(screen.getByTestId("connection-form-cancel"));
    expect(screen.queryByText("Discard unsaved changes?")).toBeNull();
  });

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

  it("checks a host key alias like a host, under its field, and saves it trimmed", async () => {
    const onSubmit = renderForm({ ...saved, host_key_alias: "prod db" });
    const alias = screen.getByLabelText("Host Key Alias");
    expect(alias).toHaveValue("prod db");
    fireEvent.click(screen.getByTestId("connection-form-submit"));
    expect(await screen.findByText(/Host key alias must be at most 255/)).toHaveAttribute(
      "id",
      "host_key_alias-error",
    );
    expect(alias).toHaveAttribute("aria-invalid", "true");
    expect(onSubmit).not.toHaveBeenCalled();

    fireEvent.change(alias, { target: { value: " prod-db " } });
    expect(screen.queryByText(/Host key alias must be/)).toBeNull();
    fireEvent.click(screen.getByTestId("connection-form-submit"));
    await waitFor(() => expect(onSubmit).toHaveBeenCalled());
    expect(onSubmit.mock.calls[0][0]).toMatchObject({ host_key_alias: "prod-db" });
  });

  it("does not take an alias typed and then emptied for an unsaved change", async () => {
    renderForm(saved);
    const alias = screen.getByLabelText("Host Key Alias");
    fireEvent.change(alias, { target: { value: "x" } });
    fireEvent.change(alias, { target: { value: "" } });
    fireEvent.click(screen.getByTestId("connection-form-cancel"));
    expect(screen.queryByText("Discard unsaved changes?")).toBeNull();

    fireEvent.change(alias, { target: { value: "x" } });
    fireEvent.click(screen.getByTestId("connection-form-cancel"));
    expect(await screen.findByText("Discard unsaved changes?")).toBeInTheDocument();
  });

  it("saves no alias when the field is empty", async () => {
    const onSubmit = renderForm({ ...saved, host_key_alias: "prod-db" });
    fireEvent.change(screen.getByLabelText("Host Key Alias"), { target: { value: "  " } });
    fireEvent.click(screen.getByTestId("connection-form-submit"));
    await waitFor(() => expect(onSubmit).toHaveBeenCalled());
    expect(onSubmit.mock.calls[0][0].host_key_alias).toBeUndefined();
  });

  it("refuses another connection's name, a name too long and an unknown proxy token", async () => {
    const db: Connection = { ...saved, id: "db", name: "db" };
    useConnectionsStore.setState({ connections: [saved, db] });
    const onSubmit = renderForm({ ...saved, proxy_command: "nc %h %x" });
    const name = screen.getByTestId("connection-form-name");
    fireEvent.change(name, { target: { value: " db " } });
    fireEvent.click(screen.getByTestId("connection-form-submit"));
    expect(await screen.findByText("A connection named 'db' already exists")).toBeInTheDocument();
    expect(name).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByTestId("connection-form-proxy-command-error")).toHaveTextContent(
      "Unknown token %x in proxy command (use %h, %p, %r or %%)",
    );
    expect(screen.getByRole("textbox", { name: /proxy command/i })).toHaveAttribute("aria-invalid", "true");
    expect(onSubmit).not.toHaveBeenCalled();

    fireEvent.change(name, { target: { value: "n".repeat(129) } });
    fireEvent.change(screen.getByRole("textbox", { name: /proxy command/i }), { target: { value: "nc %h %p" } });
    expect(screen.queryByTestId("connection-form-proxy-command-error")).toBeNull();
    fireEvent.click(screen.getByTestId("connection-form-submit"));
    expect(
      await screen.findByText("Connection name must be 128 characters or fewer"),
    ).toBeInTheDocument();
    expect(onSubmit).not.toHaveBeenCalled();

    // Its own name is not taken.
    fireEvent.change(name, { target: { value: "web" } });
    fireEvent.click(screen.getByTestId("connection-form-submit"));
    await waitFor(() => expect(onSubmit).toHaveBeenCalled());
    useConnectionsStore.setState({ connections: [] });
  });

  it("refuses a clone that keeps the name of the connection it copies", async () => {
    useConnectionsStore.setState({ connections: [saved] });
    const onSubmit = renderForm(saved, true);
    fireEvent.change(screen.getByTestId("connection-form-name"), { target: { value: "web" } });
    fireEvent.click(screen.getByTestId("connection-form-submit"));
    expect(await screen.findByText("A connection named 'web' already exists")).toBeInTheDocument();
    expect(onSubmit).not.toHaveBeenCalled();
    useConnectionsStore.setState({ connections: [] });
  });

  it("saves values within the limits", async () => {
    const onSubmit = renderForm({ ...saved, extra_args: "-C", tags: ["prod"] });
    fireEvent.click(screen.getByTestId("connection-form-submit"));
    await waitFor(() => expect(onSubmit).toHaveBeenCalled());
  });
});
