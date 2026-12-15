import { describe, it, expect, vi, beforeEach } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { BulkScpDialog } from "@/components/scp/BulkScpDialog";
import { invoke } from "@/lib/tauri";
import type { Connection, ScpResult } from "@/types";
import { hostKeyMismatch, rejection } from "./backendErrors";

vi.mock("@/lib/tauri", () => ({ invoke: vi.fn() }));

const host = (id: string): Connection =>
  ({ id, name: `host-${id}`, host: id, port: 22, type: "direct" }) as Connection;

const row = (id: string) => screen.getByTestId(`bulk-scp-row-${id}`);

const copied: ScpResult = { local_path: "/l", remote_path: "/r/l", bytes: 5, entries: 1 };

// The paths below are full paths on Linux and macOS. jsdom's user agent names
// the machine the tests run on, so say which system the dialog is on.
beforeEach(() => {
  vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Mozilla/5.0 (X11; Linux x86_64)");
});

describe("BulkScpDialog Stop", () => {
  let finishCopy: Record<string, (result: ScpResult) => void>;

  beforeEach(() => {
    finishCopy = {};
    vi.mocked(invoke).mockReset();
    vi.mocked(invoke).mockImplementation(((command: string, args: unknown) => {
      if (command === "scp_stop") return Promise.resolve();
      const id = (args as { input: { connection_id: string } }).input.connection_id;
      return new Promise((resolve) => {
        finishCopy[id] = resolve as (result: ScpResult) => void;
      });
    }) as typeof invoke);
  });

  async function start(hosts: Connection[], onOpenChange = vi.fn()) {
    render(
      <BulkScpDialog open onOpenChange={onOpenChange} connections={hosts} groupLabel="prod" />,
    );
    fireEvent.change(screen.getByTestId("bulk-scp-local-path"), { target: { value: "/l" } });
    fireEvent.change(screen.getByTestId("bulk-scp-remote-path"), { target: { value: "/r" } });
    expect(screen.queryByTestId("bulk-scp-stop")).toBeNull();
    fireEvent.click(screen.getByTestId("bulk-scp-start"));
    await waitFor(() => expect(finishCopy[hosts[0].id]).toBeDefined());
  }

  it("refuses a local path that is not a full path before any host is tried", async () => {
    render(<BulkScpDialog open onOpenChange={vi.fn()} connections={[host("a")]} groupLabel="prod" />);
    fireEvent.change(screen.getByTestId("bulk-scp-local-path"), { target: { value: "l.txt" } });
    fireEvent.change(screen.getByTestId("bulk-scp-remote-path"), { target: { value: "/r" } });
    fireEvent.click(screen.getByTestId("bulk-scp-start"));
    expect(await screen.findByRole("alert")).toHaveTextContent("l.txt is not a full path");
    expect(invoke).not.toHaveBeenCalled();
  });

  it("stops the current host, skips the rest and keeps what is done", async () => {
    await start([host("a"), host("b"), host("c")]);

    await act(async () => finishCopy.a(copied));
    await waitFor(() => expect(finishCopy.b).toBeDefined());

    const stop = screen.getByTestId("bulk-scp-stop");
    expect(stop).toHaveTextContent("Stop");
    fireEvent.click(stop);
    expect(invoke).toHaveBeenCalledWith("scp_stop", { connectionId: "b" });
    expect(screen.getByTestId("bulk-scp-stop")).toBeDisabled();
    expect(screen.getByTestId("bulk-scp-stop")).toHaveTextContent("Stopping…");
    expect(screen.queryByTestId("bulk-scp-summary")).toBeNull();

    await act(async () =>
      finishCopy.b({ ...copied, entries: 0, stopped: "Transfer stopped after 5 bytes." }),
    );

    expect(row("a")).toHaveAttribute("data-status", "success");
    expect(row("b")).toHaveAttribute("data-status", "cancelled");
    expect(row("b")).toHaveTextContent("Transfer stopped after 5 bytes.");
    expect(row("b").querySelector(".text-destructive")).toBeNull();
    expect(row("c")).toHaveAttribute("data-status", "skipped");
    expect(row("c")).toHaveTextContent(/not started/i);
    expect(finishCopy.c).toBeUndefined();
    expect(screen.getByTestId("bulk-scp-summary")).toHaveTextContent(
      "Transfer stopped — 1 succeeded, 1 stopped, 1 skipped.",
    );
    expect(screen.queryByTestId("bulk-scp-stop")).toBeNull();
  });

  it("drops the last group's rows when pointed at another group while open", async () => {
    const first = [host("a")];
    const { rerender } = render(
      <BulkScpDialog open onOpenChange={vi.fn()} connections={first} groupLabel="prod" />,
    );
    fireEvent.change(screen.getByTestId("bulk-scp-local-path"), { target: { value: "/l" } });
    fireEvent.change(screen.getByTestId("bulk-scp-remote-path"), { target: { value: "/r" } });
    fireEvent.click(screen.getByTestId("bulk-scp-start"));
    await waitFor(() => expect(finishCopy.a).toBeDefined());
    await act(async () => finishCopy.a(copied));
    expect(row("a")).toHaveAttribute("data-status", "success");

    rerender(
      <BulkScpDialog open onOpenChange={vi.fn()} connections={[host("z")]} groupLabel="dev" />,
    );
    expect(screen.queryByTestId("bulk-scp-row-a")).toBeNull();
    expect(screen.getByTestId("bulk-scp-local-path")).toHaveValue("");
  });

  it("skips the rest when the copy finished just as the stop came", async () => {
    await start([host("a"), host("b")]);
    fireEvent.click(screen.getByTestId("bulk-scp-stop"));
    await act(async () => finishCopy.a(copied));

    expect(row("a")).toHaveAttribute("data-status", "success");
    expect(row("b")).toHaveAttribute("data-status", "skipped");
    expect(finishCopy.b).toBeUndefined();
    expect(screen.getByTestId("bulk-scp-summary")).toHaveTextContent(
      "Transfer stopped — 1 succeeded, 0 stopped, 1 skipped.",
    );
  });

  it("keeps the usual summary when nothing was stopped", async () => {
    await start([host("a")]);
    await act(async () => finishCopy.a(copied));
    expect(screen.getByTestId("bulk-scp-summary")).toHaveTextContent("1/1 done — 1 succeeded.");
  });

  it("does not close while running, however it is asked", async () => {
    const onOpenChange = vi.fn();
    await start([host("a")], onOpenChange);
    fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
    expect(onOpenChange).not.toHaveBeenCalled();
    expect(screen.getByText("Close", { selector: "button" })).toBeDisabled();
    await act(async () => finishCopy.a(copied));
  });
});

describe("BulkScpDialog host key", () => {
  it("offers to trust a changed host key on the row of that host", async () => {
    vi.mocked(invoke).mockReset();
    vi.mocked(invoke).mockImplementation(((command: string, args: unknown) => {
      if (command === "ssh_trust_host_key") return Promise.resolve();
      const id = (args as { input: { connection_id: string } }).input.connection_id;
      return id === "b"
        ? Promise.reject(rejection(hostKeyMismatch("b", 22, "SHA256:new", "The key b:22 sent is not the one on record.")))
        : Promise.resolve(copied);
    }) as typeof invoke);
    render(
      <BulkScpDialog open onOpenChange={vi.fn()} connections={[host("a"), host("b")]} groupLabel="prod" />,
    );
    fireEvent.change(screen.getByTestId("bulk-scp-local-path"), { target: { value: "/l" } });
    fireEvent.change(screen.getByTestId("bulk-scp-remote-path"), { target: { value: "/r" } });
    fireEvent.click(screen.getByTestId("bulk-scp-start"));
    await waitFor(() => expect(row("b")).toHaveAttribute("data-status", "error"));
    expect(row("b")).not.toHaveTextContent("HOST_KEY_MISMATCH");
    expect(row("b")).toHaveTextContent("SHA256:new");
    expect(screen.queryByTestId("bulk-scp-trust-host-key-a")).toBeNull();
    fireEvent.click(screen.getByTestId("bulk-scp-trust-host-key-b"));
    expect(await screen.findByTestId("bulk-scp-trust-host-key-b-done")).toBeInTheDocument();
    expect(invoke).toHaveBeenCalledWith("ssh_trust_host_key", {
      host: "b",
      port: 22,
      fingerprint: "SHA256:new",
    });
  });
});

describe("BulkScpDialog paths", () => {
  it("says in sight where each download lands, and describes the field with it", async () => {
    render(<BulkScpDialog open onOpenChange={vi.fn()} connections={[host("a")]} groupLabel="prod" />);
    const tab = screen.getByTestId("bulk-scp-mode-download");
    fireEvent.mouseDown(tab, { button: 0 });
    fireEvent.click(tab);
    const note = await screen.findByText(/saved as <basename>-<connection-name>/);
    expect(note).not.toHaveClass("sr-only");
    expect(screen.getByTestId("bulk-scp-local-path")).toHaveAccessibleDescription(
      /saved as <basename>-<connection-name>/,
    );
  });
});

