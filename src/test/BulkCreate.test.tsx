import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ConnectionForm } from "@/components/connections/ConnectionForm";
import {
  parseRows,
  placeLeftover,
  rowError,
  rowsProblem,
  tableRowMessage,
  EMPTY_ROW,
} from "@/components/connections/form/BulkRows";
import { useConnectionsStore } from "@/store/useConnectionsStore";
import type { Connection, ConnectionInput, Credential } from "@/types";
import { chooseSelectValue } from "./radixSelect";

vi.mock("@/lib/tauri", () => ({ invoke: vi.fn() }));

const NONE = { port: false, tags: false };

describe("rows pasted or typed", () => {
  it("reads tabs from a spreadsheet, or commas and semicolons", () => {
    expect(parseRows("web-01\t10.0.0.1\nweb-02;10.0.0.2\n\ndb, 10.0.0.3", NONE)).toEqual([
      { name: "web-01", host: "10.0.0.1", port: "", tags: "" },
      { name: "web-02", host: "10.0.0.2", port: "", tags: "" },
      { name: "db", host: "10.0.0.3", port: "", tags: "" },
    ]);
  });

  it("takes the port and tags columns only when they vary, and a lone host as the name", () => {
    expect(parseRows("a,h,2222,prod,eu\nonly.example", { port: true, tags: true })).toEqual([
      { name: "a", host: "h", port: "2222", tags: "prod eu" },
      { name: "only.example", host: "only.example", port: "", tags: "" },
    ]);
  });

  it("skips a copied header row, keeps an empty first cell, and flags cells left over", () => {
    expect(parseRows("Name\tHost\n\th\t2222\n\"a\",\"h\"", { port: true, tags: false })).toEqual([
      { name: "", host: "h", port: "2222", tags: "" },
      { name: "a", host: "h", port: "", tags: "" },
    ]);
    const [extra] = parseRows("a,h,2222", NONE);
    expect(rowError(extra, NONE)?.message).toMatch(/more cells than columns/i);
  });

  it("places cells left over once their column is ticked, the port first", () => {
    const rows = parseRows("a,h,2222,prod eu\nb,h2", NONE);
    expect(rowError(rows[0], NONE)?.message).toMatch(/tick Port varies or Tags vary/);
    const port = placeLeftover(rows, NONE, { port: true, tags: false });
    expect(port[0]).toEqual({ name: "a", host: "h", port: "2222", tags: "", leftover: ["prod eu"] });
    // Only the column still unticked can place them.
    expect(rowError(port[0], { port: true, tags: false })?.message).toMatch(/tick Tags vary to place/);
    const both = placeLeftover(port, { port: true, tags: false }, { port: true, tags: true });
    expect(both[0]).toEqual({ name: "a", host: "h", port: "2222", tags: "prod eu", leftover: undefined });
    expect(rowError(both[0], { port: true, tags: true })).toBeNull();
    expect(both[1]).toBe(port[1]);
  });

  it("says what a row lacks, and which cell", () => {
    expect(rowError({ ...EMPTY_ROW, host: "h" }, NONE)).toEqual({ field: "name", message: "Name is required" });
    expect(rowError({ ...EMPTY_ROW, name: "a", host: "-oProxy" }, NONE)).toMatchObject({ field: "host" });
    expect(rowError({ ...EMPTY_ROW, name: "a", host: "h", port: "x" }, { port: true, tags: false })).toMatchObject({
      field: "port",
    });
    expect(rowError({ ...EMPTY_ROW, name: "a", host: "h" }, NONE)).toBeNull();
  });

  it("counts the form's tags with the row's against the limits", () => {
    const many = Array.from({ length: 64 }, (_, i) => `t${i}`);
    const row = { ...EMPTY_ROW, name: "a", host: "h", tags: "one-more" };
    expect(rowError(row, { port: false, tags: true }, many)).toMatchObject({ field: "tags", message: expect.stringMatching(/64 tags/) });
    expect(rowError(row, NONE, many)).toBeNull();
  });

  it("names the table's row: blank ones count, a name used twice or already saved is refused", () => {
    const rows = [EMPTY_ROW, { ...EMPTY_ROW, name: "a", host: "h" }, { ...EMPTY_ROW, name: "a", host: "h2" }];
    expect(rowsProblem([EMPTY_ROW], NONE, [])?.message).toMatch(/fill in a row/i);
    expect(rowsProblem(rows, NONE, [])).toEqual({
      index: 2,
      field: "name",
      message: "Row 3: A connection named 'a' already exists",
    });
    expect(rowsProblem(rows.slice(0, 2), NONE, ["a"])?.message).toBe("Row 2: A connection named 'a' already exists");
    expect(rowsProblem(rows.slice(0, 2), NONE, [])).toBeNull();
    const many = Array.from({ length: 1001 }, (_, i) => ({ ...EMPTY_ROW, name: `n${i}`, host: "h" }));
    expect(rowsProblem(many, NONE, [])?.message).toMatch(/at most 1000/i);
    // Trimmed as Rust trims, on both sides; a name too long says so first.
    expect(rowsProblem([{ ...EMPTY_ROW, name: "\u00a0a ", host: "h" }], NONE, [" a\u2003"])?.message).toBe(
      "Row 1: A connection named 'a' already exists",
    );
    expect(rowsProblem([{ ...EMPTY_ROW, name: "x".repeat(200), host: "h" }], NONE, ["x".repeat(200)])?.message).toMatch(
      /^Row 1: Connection name must be \d+ characters or fewer$/,
    );
    // The backend counts only the rows sent.
    expect(tableRowMessage("Row 1: refused", rows)).toBe("Row 2: refused");
    expect(tableRowMessage("Something else", rows)).toBe("Something else");
  });
});

describe("rowsProblem on a large table", () => {
  it("checks 1000 rows against 5000 saved names without a pause on each key", () => {
    const rows = Array.from({ length: 1000 }, (_, i) => ({ ...EMPTY_ROW, name: `new-${i}`, host: "h" }));
    const saved = Array.from({ length: 5000 }, (_, i) => `saved-${i}`);
    rowsProblem(rows, NONE, saved);
    const start = performance.now();
    expect(rowsProblem(rows, NONE, saved)).toBeNull();
    // Each row against every name took about 250 ms on a fast Mac, about 1 ms since:
    // a wide margin for slow CI machines either way.
    expect(performance.now() - start).toBeLessThan(60);
  });
});

const credentials: Credential[] = [{ id: "c1", name: "deploy", username: "root", type: "password", password: "" }];

function renderForm(connection?: Connection) {
  const onSubmit = vi.fn().mockResolvedValue(undefined);
  const onCreateCredential = vi.fn(async (data: Omit<Credential, "id">) => ({ ...data, id: "new-cred" }) as Credential);
  const onDiscardCredential = vi.fn().mockResolvedValue(undefined);
  render(
    <ConnectionForm
      open
      onOpenChange={vi.fn()}
      connection={connection}
      credentials={credentials}
      onSubmit={onSubmit}
      onCreateCredential={onCreateCredential}
      onDiscardCredential={onDiscardCredential}
    />,
  );
  return { onSubmit, onCreateCredential, onDiscardCredential };
}

const submit = () => fireEvent.submit(screen.getByTestId("connection-form"));

function pasteRows(text: string) {
  fireEvent.change(screen.getByTestId("bulk-create-paste"), { target: { value: text } });
  fireEvent.click(screen.getByTestId("bulk-create-paste-rows"));
}

describe("Create several connections in the connection form", () => {
  let addConnections: ReturnType<typeof vi.fn<(inputs: ConnectionInput[]) => Promise<Connection[]>>>;
  beforeEach(() => {
    addConnections = vi.fn<(inputs: ConnectionInput[]) => Promise<Connection[]>>().mockResolvedValue([]);
    useConnectionsStore.setState({ connections: [], addConnections });
  });

  it("is offered for a new direct connection only", () => {
    renderForm();
    expect(screen.getByTestId("connection-form-several")).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("connection-form-several"));
    expect(screen.getByTestId("connection-form-submit")).toHaveTextContent(/^Create$/);
    chooseSelectValue(screen.getByTestId("connection-form-type"), "jump_shell");
    expect(screen.queryByTestId("connection-form-several")).toBeNull();
  });

  it("is not offered when editing", () => {
    renderForm({ id: "x", type: "direct", name: "x", host: "h", port: 22, credential_id: "c1", verbosity: 0, tags: [] } as never);
    expect(screen.queryByTestId("connection-form-several")).toBeNull();
  });

  it("creates a connection per row with everything else the form holds", async () => {
    const { onSubmit } = renderForm();
    fireEvent.click(screen.getByTestId("connection-form-several"));
    expect(screen.queryByTestId("connection-form-name")).toBeNull();
    expect(screen.queryByTestId("connection-form-test")).toBeNull();
    chooseSelectValue(screen.getByRole("combobox", { name: "Credential" }), "c1");
    fireEvent.change(screen.getByTestId("connection-form-port"), { target: { value: "2200" } });
    pasteRows("web-01,10.0.0.1\nweb-02,10.0.0.2");
    expect(screen.getAllByTestId("bulk-create-row")).toHaveLength(2);
    expect(screen.getByTestId("bulk-create-count")).toHaveTextContent("2 connections to create");
    // A header alone pasted adds no row and removes none.
    pasteRows("Name\tHost");
    expect(screen.getAllByTestId("bulk-create-row")).toHaveLength(2);
    submit();
    await waitFor(() => expect(addConnections).toHaveBeenCalledTimes(1));
    expect(addConnections.mock.calls[0][0]).toEqual([
      expect.objectContaining({ type: "direct", name: "web-01", host: "10.0.0.1", port: 2200, credential_id: "c1" }),
      expect.objectContaining({ name: "web-02", host: "10.0.0.2", port: 2200, credential_id: "c1" }),
    ]);
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("takes a varying port and tags from each row, after the form's tags", async () => {
    const user = userEvent.setup();
    renderForm();
    fireEvent.click(screen.getByTestId("connection-form-several"));
    await user.click(screen.getByRole("tab", { name: "Ask when connecting" }));
    fireEvent.click(screen.getByTestId("bulk-vary-port"));
    fireEvent.click(screen.getByTestId("bulk-vary-tags"));
    expect(screen.queryByTestId("connection-form-port")).toBeNull();
    pasteRows("a,h,2022,prod eu");
    submit();
    await waitFor(() => expect(addConnections).toHaveBeenCalledTimes(1));
    expect(addConnections.mock.calls[0][0][0]).toMatchObject({
      port: 2022,
      ask_login: true,
      credential_id: undefined,
      tags: ["prod", "eu"],
    });
  });

  it("saves a password typed in the form as one named credential, used by every row", async () => {
    const user = userEvent.setup();
    const { onCreateCredential } = renderForm();
    fireEvent.click(screen.getByTestId("connection-form-several"));
    await user.click(screen.getByRole("tab", { name: "Password" }));
    // Named for it already, as "Save as a named credential" would.
    expect(screen.getByTestId("connection-form-save-credential-name")).toHaveValue("connection-cred");
    const save = screen.getByTestId("connection-form-save-credential");
    expect(save).toHaveAttribute("data-state", "checked");
    expect(save).toBeDisabled();
    fireEvent.change(screen.getByTestId("connection-form-inline-username"), { target: { value: "root" } });
    fireEvent.change(screen.getByTestId("connection-form-inline-password"), { target: { value: "pw" } });
    fireEvent.change(screen.getByTestId("connection-form-save-credential-name"), { target: { value: "web-cred" } });
    pasteRows("a,h1\nb,h2");
    submit();
    await waitFor(() => expect(addConnections).toHaveBeenCalledTimes(1));
    expect(onCreateCredential).toHaveBeenCalledTimes(1);
    expect(onCreateCredential.mock.calls[0][0]).toMatchObject({ name: "web-cred", is_private: false });
    expect(addConnections.mock.calls[0][0].map((c) => c.credential_id)).toEqual(["new-cred", "new-cred"]);
  });

  it("shows a refused save with the table's row number, keeps the table, and drops the credential made for it", async () => {
    addConnections.mockRejectedValue("Row 1: Host is refused");
    const user = userEvent.setup();
    const { onDiscardCredential } = renderForm();
    fireEvent.click(screen.getByTestId("connection-form-several"));
    await user.click(screen.getByRole("tab", { name: "Password" }));
    fireEvent.change(screen.getByTestId("connection-form-inline-username"), { target: { value: "root" } });
    fireEvent.change(screen.getByTestId("connection-form-inline-password"), { target: { value: "pw" } });
    // Row 1 stays blank: the backend's row 1 is the table's row 2.
    fireEvent.click(screen.getByTestId("bulk-create-add-row"));
    fireEvent.change(screen.getByLabelText("Name of row 2"), { target: { value: "a" } });
    fireEvent.change(screen.getByLabelText("Host of row 2"), { target: { value: "h" } });
    submit();
    expect(await screen.findByTestId("connection-form-error")).toHaveTextContent("Row 2: Host is refused");
    expect(screen.getByLabelText("Name of row 2")).toHaveValue("a");
    expect(onDiscardCredential).toHaveBeenCalledWith("new-cred");
  });

  it("refuses rows with a problem before anything is created", async () => {
    useConnectionsStore.setState({ connections: [{ id: "x", name: "a" }] as never });
    const { onCreateCredential } = renderForm();
    fireEvent.click(screen.getByTestId("connection-form-several"));
    chooseSelectValue(screen.getByRole("combobox", { name: "Credential" }), "c1");
    pasteRows("a,h");
    expect(screen.getByTestId("bulk-create-problem")).toHaveTextContent("Row 1: A connection named 'a' already exists");
    const name = screen.getByLabelText("Name of row 1");
    // Marked once a save is refused, as the form's other fields are.
    expect(name).not.toHaveAttribute("aria-invalid");
    submit();
    expect(await screen.findByTestId("connection-form-error")).toHaveTextContent("Row 1:");
    expect(name).toHaveAttribute("aria-invalid", "true");
    expect(name).toHaveAttribute("aria-describedby", "bulk-create-problem");
    expect(screen.getByLabelText("Host of row 1")).not.toHaveAttribute("aria-invalid");
    expect(addConnections).not.toHaveBeenCalled();
    expect(onCreateCredential).not.toHaveBeenCalled();
  });

  it("refuses a host key alias, which names one host", async () => {
    const { onCreateCredential } = renderForm();
    fireEvent.click(screen.getByTestId("connection-form-several"));
    chooseSelectValue(screen.getByRole("combobox", { name: "Credential" }), "c1");
    fireEvent.change(screen.getByTestId("connection-form-host-key-alias"), { target: { value: "web" } });
    pasteRows("a,h1\nb,h2");
    submit();
    expect(await screen.findByText(/a host key alias names one host/i)).toBeInTheDocument();
    expect(addConnections).not.toHaveBeenCalled();
    expect(onCreateCredential).not.toHaveBeenCalled();
  });

  it("drops the credential name it filled in when the box is cleared", async () => {
    const user = userEvent.setup();
    renderForm();
    await user.click(screen.getByRole("tab", { name: "Password" }));
    fireEvent.click(screen.getByTestId("connection-form-several"));
    expect(screen.getByTestId("connection-form-save-credential-name")).toHaveValue("connection-cred");
    fireEvent.click(screen.getByTestId("connection-form-several"));
    expect(screen.getByTestId("connection-form-save-credential")).toHaveAttribute("data-state", "unchecked");
    expect(screen.queryByTestId("connection-form-save-credential-name")).toBeNull();
    // Back in the single form, ticking it names the credential after the connection.
    fireEvent.change(screen.getByTestId("connection-form-name"), { target: { value: "web" } });
    fireEvent.click(screen.getByTestId("connection-form-save-credential"));
    expect(screen.getByTestId("connection-form-save-credential-name")).toHaveValue("web-cred");
  });
});
