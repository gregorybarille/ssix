import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { BulkCreateDialog, parseRows, rowError, useBulkCreateStore } from "@/components/BulkCreateDialog";
import { useConnectionsStore } from "@/store/useConnectionsStore";
import { useCredentialsStore } from "@/store/useCredentialsStore";
import { chooseSelectValue } from "./radixSelect";

vi.mock("@/lib/tauri", () => ({ invoke: vi.fn() }));

describe("rows pasted or typed", () => {
  it("reads tabs from a spreadsheet, or commas and semicolons", () => {
    expect(parseRows("web-01\t10.0.0.1\nweb-02;10.0.0.2\n\ndb, 10.0.0.3", { port: false, tags: false })).toEqual([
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
    const [extra] = parseRows("a,h,2222", { port: false, tags: false });
    expect(rowError(extra, { port: false, tags: false })).toMatch(/more cells than columns/i);
  });

  it("says what a row lacks", () => {
    expect(rowError({ name: "", host: "h", port: "", tags: "" }, { port: false, tags: false })).toBe("Name is required");
    expect(rowError({ name: "a", host: "h", port: "x", tags: "" }, { port: true, tags: false })).toMatch(/port/i);
    expect(rowError({ name: "a", host: "h", port: "", tags: "" }, { port: false, tags: false })).toBeNull();
  });
});

describe("BulkCreateDialog", () => {
  beforeEach(() => {
    useCredentialsStore.setState({ credentials: [{ id: "c1", name: "deploy", username: "root", type: "password" }] as never });
  });

  it("creates a direct connection per row with what they share", async () => {
    const addConnections = vi.fn().mockResolvedValue([]);
    useConnectionsStore.setState({ addConnections });
    render(<BulkCreateDialog />);
    act(() => useBulkCreateStore.getState().setOpen(true));
    chooseSelectValue(screen.getByTestId("bulk-create-credential"), "c1");
    fireEvent.change(screen.getByTestId("bulk-create-port"), { target: { value: "2200" } });
    fireEvent.change(screen.getByTestId("bulk-create-paste"), { target: { value: "web-01,10.0.0.1\nweb-02,10.0.0.2" } });
    fireEvent.click(screen.getByTestId("bulk-create-paste-rows"));
    expect(screen.getAllByTestId("bulk-create-row")).toHaveLength(2);
    expect(screen.getByTestId("bulk-create-save")).toHaveTextContent("Create 2 connections");
    fireEvent.click(screen.getByTestId("bulk-create-save"));
    await waitFor(() => expect(addConnections).toHaveBeenCalledTimes(1));
    expect(addConnections.mock.calls[0][0]).toEqual([
      expect.objectContaining({ type: "direct", name: "web-01", host: "10.0.0.1", port: 2200, credential_id: "c1" }),
      expect.objectContaining({ name: "web-02", host: "10.0.0.2", port: 2200 }),
    ]);
    await waitFor(() => expect(useBulkCreateStore.getState().open).toBe(false));
  });

  it("asks for the login by default, and a varying port comes from each row", async () => {
    const addConnections = vi.fn().mockResolvedValue([]);
    useConnectionsStore.setState({ addConnections });
    render(<BulkCreateDialog />);
    act(() => useBulkCreateStore.getState().setOpen(true));
    fireEvent.click(screen.getByTestId("bulk-vary-port"));
    fireEvent.change(screen.getByLabelText("Name of row 1"), { target: { value: "a" } });
    fireEvent.change(screen.getByLabelText("Host of row 1"), { target: { value: "h" } });
    fireEvent.change(screen.getByLabelText("Port of row 1"), { target: { value: "x" } });
    expect(screen.getByTestId("bulk-create-save")).toBeDisabled();
    expect(screen.getByTestId("bulk-create-problem")).toHaveTextContent("Row 1:");
    fireEvent.change(screen.getByLabelText("Port of row 1"), { target: { value: "2022" } });
    fireEvent.click(screen.getByTestId("bulk-create-save"));
    await waitFor(() => expect(addConnections).toHaveBeenCalledTimes(1));
    expect(addConnections.mock.calls[0][0][0]).toMatchObject({ port: 2022, ask_login: true, credential_id: undefined });
  });

  it("shows a refused save with the table's row number, and keeps the table", async () => {
    useConnectionsStore.setState({ addConnections: vi.fn().mockRejectedValue("Row 1: A connection named 'a' already exists") });
    render(<BulkCreateDialog />);
    act(() => useBulkCreateStore.getState().setOpen(true));
    // Row 1 stays blank: the backend's row 1 is the table's row 2.
    fireEvent.click(screen.getByTestId("bulk-create-add-row"));
    fireEvent.change(screen.getByLabelText("Name of row 2"), { target: { value: "a" } });
    fireEvent.change(screen.getByLabelText("Host of row 2"), { target: { value: "h" } });
    fireEvent.click(screen.getByTestId("bulk-create-save"));
    expect(await screen.findByTestId("bulk-create-error")).toHaveTextContent("Row 2: A connection named 'a' already exists");
    expect(screen.getByLabelText("Name of row 2")).toHaveValue("a");
    fireEvent.change(screen.getByLabelText("Name of row 2"), { target: { value: "b" } });
    expect(screen.queryByTestId("bulk-create-error")).toBeNull();
  });
});
