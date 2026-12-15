import { describe, it, expect, vi, onTestFinished } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { TagGroupGrid } from "@/components/connections/TagGroupGrid";
import { useSettingsStore } from "@/store/useSettingsStore";
import type { Connection } from "@/types";

const direct = (id: string, name: string, tags?: string[]): Connection => ({
  id,
  name,
  host: `${name}.example`,
  port: 22,
  type: "direct",
  tags,
});

const portfwd = (id: string, name: string, tags?: string[]): Connection => ({
  id,
  name,
  host: name,
  port: 22,
  type: "port_forward",
  gateway_host: "gw",
  gateway_port: 22,
  gateway_credential_id: "c",
  local_port: 9000,
  destination_host: "d",
  destination_port: 80,
  tags,
});

describe("TagGroupGrid", () => {
  it("renders one tile per distinct tag plus an Untagged tile", () => {
    render(
      <TagGroupGrid
        connections={[
          direct("1", "alpha", ["prod"]),
          direct("2", "beta", ["prod", "db"]),
          direct("3", "gamma"),
        ]}
        onConnectAll={vi.fn()}
        onScpAll={vi.fn()}
      />,
    );
    expect(screen.getByTestId("tag-group-prod")).toBeInTheDocument();
    expect(screen.getByTestId("tag-group-db")).toBeInTheDocument();
    expect(screen.getByTestId("tag-group-untagged")).toBeInTheDocument();
  });

  it("disables actions when no actionable hosts are in a group", () => {
    render(
      <TagGroupGrid
        connections={[portfwd("1", "tunnel", ["edge"])]}
        onConnectAll={vi.fn()}
        onScpAll={vi.fn()}
      />,
    );
    const connectBtn = screen.getByTestId("tag-connect-all-edge");
    const scpBtn = screen.getByTestId("tag-scp-all-edge");
    expect(connectBtn).toBeDisabled();
    expect(scpBtn).toBeDisabled();
  });

  it("Enter on a tile of port forwards only connects nothing, as its disabled button", () => {
    const onConnectAll = vi.fn();
    render(
      <TagGroupGrid
        connections={[portfwd("1", "tunnel", ["edge"]), direct("2", "a", ["prod"])]}
        onConnectAll={onConnectAll}
        onScpAll={vi.fn()}
      />,
    );
    const edge = screen.getByTestId("tag-group-edge");
    edge.focus();
    fireEvent.keyDown(edge, { key: "Enter" });
    expect(onConnectAll).not.toHaveBeenCalled();
    const prod = screen.getByTestId("tag-group-prod");
    prod.focus();
    fireEvent.keyDown(prod, { key: "Enter" });
    expect(onConnectAll).toHaveBeenCalledTimes(1);
  });

  it("invokes onConnectAll with the group when clicked", () => {
    const onConnectAll = vi.fn();
    render(
      <TagGroupGrid
        connections={[direct("1", "a", ["prod"])]}
        onConnectAll={onConnectAll}
        onScpAll={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByTestId("tag-connect-all-prod"));
    expect(onConnectAll).toHaveBeenCalledTimes(1);
    expect(onConnectAll.mock.calls[0][0].label).toBe("prod");
    expect(onConnectAll.mock.calls[0][0].connections).toHaveLength(1);
  });

  it("filters by query against tag label only", () => {
    render(
      <TagGroupGrid
        connections={[
          direct("1", "alpha", ["prod"]),
          direct("2", "beta", ["staging"]),
        ]}
        query="prod"
        onConnectAll={vi.fn()}
        onScpAll={vi.fn()}
      />,
    );
    expect(screen.getByTestId("tag-group-prod")).toBeInTheDocument();
    expect(screen.queryByTestId("tag-group-staging")).toBeNull();
  });

  it("shows empty state when there are no connections", () => {
    render(
      <TagGroupGrid
        connections={[]}
        onConnectAll={vi.fn()}
        onScpAll={vi.fn()}
      />,
    );
    expect(screen.getByText("No connections yet")).toBeInTheDocument();
  });

  it("shows 'no matching tags' when query filters everything", () => {
    render(
      <TagGroupGrid
        connections={[direct("1", "a", ["prod"])]}
        query="zzz"
        onConnectAll={vi.fn()}
        onScpAll={vi.fn()}
      />,
    );
    expect(screen.getByText("No matching tags")).toBeInTheDocument();
  });

  it("a right-click opens the tag's menu and its items name the group", async () => {
    const onAction = vi.fn();
    render(
      <TagGroupGrid
        connections={[direct("1", "alpha", ["prod"]), direct("2", "beta", ["prod"])]}
        onConnectAll={vi.fn()}
        onScpAll={vi.fn()}
        onAction={onAction}
      />,
    );
    fireEvent.contextMenu(screen.getByTestId("tag-group-prod"));
    fireEvent.click(screen.getByTestId("tag-menu-command"));
    // A menu closes first and runs its item in a microtask.
    await waitFor(() => expect(onAction).toHaveBeenCalledTimes(1));
    expect(onAction.mock.calls[0][0]).toBe("command");
    expect(onAction.mock.calls[0][1].connections.map((c: Connection) => c.id)).toEqual(["1", "2"]);
  });

  it("the ⋯ button opens the same menu, and Shift+F10 on a tile does too", () => {
    const onAction = vi.fn();
    render(
      <TagGroupGrid
        connections={[direct("1", "alpha", ["prod"])]}
        onConnectAll={vi.fn()}
        onScpAll={vi.fn()}
        onAction={onAction}
      />,
    );
    fireEvent.click(screen.getByTestId("tag-more-prod"));
    expect(screen.getByTestId("tag-menu-delete")).toBeInTheDocument();
    fireEvent.keyDown(screen.getByTestId("tag-menu-delete"), { key: "Escape" });
    fireEvent.keyDown(screen.getByTestId("tag-group-prod"), { key: "F10", shiftKey: true });
    expect(screen.getByTestId("tag-menu-connect")).toBeInTheDocument();
  });

  it("only port forwards: the session actions are greyed out, Disconnect and Delete are not", () => {
    render(
      <TagGroupGrid
        connections={[portfwd("1", "tunnel", ["edge"])]}
        onConnectAll={vi.fn()}
        onScpAll={vi.fn()}
        onAction={vi.fn()}
      />,
    );
    fireEvent.contextMenu(screen.getByTestId("tag-group-edge"));
    expect(screen.getByTestId("tag-menu-connect")).toBeDisabled();
    expect(screen.getByTestId("tag-menu-delete")).toBeEnabled();
    // A running forward is stopped by Disconnect like a terminal is closed.
    expect(screen.getByTestId("tag-menu-disconnect")).toBeEnabled();
  });

  it("has no menu without onAction", () => {
    render(<TagGroupGrid connections={[direct("1", "alpha", ["prod"])]} onConnectAll={vi.fn()} onScpAll={vi.fn()} />);
    expect(screen.queryByTestId("tag-more-prod")).toBeNull();
    fireEvent.contextMenu(screen.getByTestId("tag-group-prod"));
    expect(screen.queryByTestId("tag-menu-connect")).toBeNull();
  });

  it("a tag's colour shows on its tile, and its menu offers Color…", () => {
    useSettingsStore.setState((s) => ({ settings: { ...s.settings, tag_colors: [{ tag: "prod", color: "red" }] } }));
    onTestFinished(() => useSettingsStore.setState((s) => ({ settings: { ...s.settings, tag_colors: [] } })));
    render(
      <TagGroupGrid
        connections={[direct("1", "alpha", ["prod"]), { ...direct("2", "beta", ["prod"]), color: "blue" }]}
        onConnectAll={vi.fn()}
        onScpAll={vi.fn()}
        onAction={vi.fn()}
      />,
    );
    expect(screen.getByTestId("tag-group-prod")).toHaveAttribute("data-color", "red");
    fireEvent.contextMenu(screen.getByTestId("tag-group-prod"));
    expect(screen.getByTestId("tag-menu-color")).toBeEnabled();
  });
});
