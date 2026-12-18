import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { ConnectionsView } from "@/components/views/ConnectionsView";
import { CredentialsView } from "@/components/views/CredentialsView";
import { useConnectionSelectionStore } from "@/store/useConnectionSelectionStore";
import { chooseSelectValue } from "./radixSelect";
import { useSettingsStore } from "@/store/useSettingsStore";
import { useConnectionsStore } from "@/store/useConnectionsStore";
import { usePortForwardsStore } from "@/store/usePortForwardsStore";
import { TagBar } from "@/components/connections/TagFilter";
import type { AppSettings, Connection, ConnectionLayout } from "@/types";

/** These views read only the layouts. */
const settings = (connection_layout: ConnectionLayout) =>
  ({ connection_layout, credential_layout: "list" }) as AppSettings;

const CONNECTIONS: Connection[] = [
  { id: "a", name: "filed", host: "h", port: 22, type: "direct", folder: "prod" },
  { id: "b", name: "loose", host: "h", port: 22, type: "direct" },
];

function renderView(layout: ConnectionLayout) {
  const onLayoutChange = vi.fn();
  const onTagAction = vi.fn();
  render(
    <ConnectionsView
      connections={CONNECTIONS}
      credentials={[]}
      settings={settings(layout)}
      onLayoutChange={onLayoutChange}
      onItemSizeChange={vi.fn()}
      onShowAddressesChange={vi.fn()}
      onSubmit={vi.fn()}
      onCloneSubmit={vi.fn()}
      onCreateCredential={vi.fn()}
      onDiscardCredential={vi.fn()}
      onDelete={vi.fn()}
      onConnect={vi.fn()}
      onTagAction={onTagAction}
    />,
    // Radix gives a select its native twin, which the tests change, inside a form only.
    { wrapper: ({ children }) => <form>{children}</form> },
  );
  return { onLayoutChange, onTagAction };
}

beforeEach(() => {
  useConnectionsStore.setState({ connections: CONNECTIONS, error: null, isLoading: false });
});

describe("the Connections view's layouts", () => {
  it("shows the tree for the folders layout, with the same rows", () => {
    renderView("folders");
    expect(screen.getByTestId("folder-tree")).toBeInTheDocument();
    expect(screen.getByTestId("connection-row-a")).toHaveAttribute("data-name", "filed");
    expect(screen.getByTestId("connection-row-b")).toHaveAttribute("data-name", "loose");
    expect(screen.getByTestId("layout-toggle-folders")).toHaveAttribute("aria-pressed", "true");
  });

  it("offers the tree from the list", () => {
    const { onLayoutChange } = renderView("list");
    expect(screen.queryByTestId("folder-tree")).not.toBeInTheDocument();
    expect(screen.getByTestId("connection-row-a")).toBeInTheDocument();
    screen.getByTestId("layout-toggle-folders").click();
    expect(onLayoutChange).toHaveBeenCalledWith("folders");
  });

  it.each(["list", "tile"] as const)("keeps the row's buttons in the tab order for %s", (layout) => {
    renderView(layout);
    expect(screen.getByTestId("connect-button-a").tabIndex).toBe(0);
    expect(screen.getByTestId("connection-more-a").tabIndex).toBe(0);
  });

  it.each(["list", "tile"] as const)("says a search found nothing for %s", async (layout) => {
    renderView(layout);
    fireEvent.change(screen.getByTestId("connection-search-input"), {
      target: { value: "nothing-matches" },
    });
    expect(await screen.findByText("No matching connections")).toBeInTheDocument();
    expect(screen.queryByText("No connections yet")).not.toBeInTheDocument();
  });

  it("still shows every row for a layout it does not know", () => {
    renderView("from-the-future" as ConnectionLayout);
    expect(screen.queryByTestId("folder-tree")).not.toBeInTheDocument();
    expect(screen.getByTestId("connection-row-a")).toBeInTheDocument();
    expect(screen.getByTestId("connection-row-b")).toBeInTheDocument();
  });
});

describe("the other lists", () => {
  it("do not offer the folders layout", () => {
    render(
      <CredentialsView
        credentials={[]}
        settings={settings("folders")}
        onLayoutChange={vi.fn()}
        onItemSizeChange={vi.fn()}
        onSubmit={vi.fn()}
      />,
    );
    expect(screen.getByRole("group", { name: "Layout" })).toBeInTheDocument();
    expect(screen.queryByTestId("layout-toggle-folders")).not.toBeInTheDocument();
  });
});

describe("the type filter", () => {
  const forward = {
    id: "f", name: "tunnel", host: "h", port: 22, type: "dynamic_forward",
    gateway_host: "g", gateway_port: 22, gateway_credential_id: "", local_port: 1080,
  } as Connection;
  beforeEach(() => {
    CONNECTIONS.push(forward);
    return () => void CONNECTIONS.pop();
  });
  const filter = () => screen.getByTestId("connections-type-filter");

  it("narrows the list to a type, every kind of forward being one, and lets go of the rows picked", () => {
    renderView("list");
    act(() => useConnectionSelectionStore.getState().toggle("a"));
    chooseSelectValue(filter(), "forward");
    expect(screen.getByTestId("connection-row-f")).toBeInTheDocument();
    expect(screen.queryByTestId("connection-row-a")).toBeNull();
    expect(useConnectionSelectionStore.getState().selected.size).toBe(0);
  });

  it("narrows the folders, where no forward is", () => {
    renderView("folders");
    chooseSelectValue(filter(), "jump_shell");
    expect(screen.getByText("No matching connections")).toBeInTheDocument();
    chooseSelectValue(filter(), "direct");
    expect(screen.getByTestId("connection-row-a")).toBeInTheDocument();
    const option = filter().parentElement!.querySelector<HTMLOptionElement>('option[value="forward"]');
    expect(option).toBeDisabled();
  });
});

describe("the tag filter", () => {
  const tagged = (id: string, tags?: string[], more: object = {}) =>
    ({ id, name: id, host: "h", port: 22, type: "direct", tags, ...more }) as Connection;
  const forward = {
    type: "dynamic_forward", gateway_host: "g", gateway_port: 22, gateway_credential_id: "", local_port: 1080,
  };
  const filter = () => screen.getByTestId("connections-tag-filter");
  const rows = () =>
    screen.queryAllByTestId(/^connection-row-/).map((row) => row.getAttribute("data-name"));
  beforeEach(() => {
    const own = CONNECTIONS.splice(0);
    CONNECTIONS.push(
      tagged("web", ["Prod"]),
      tagged("db", ["prod", "db"], { folder: "eu" }),
      tagged("socks", ["prod"], forward),
      tagged("lone"),
    );
    return () => void CONNECTIONS.splice(0, CONNECTIONS.length, ...own);
  });

  it.each(["list", "tile"] as const)("shows one tag's connections, or those with none, for %s", (layout) => {
    renderView(layout);
    expect(screen.queryByTestId("tag-bar")).toBeNull();
    act(() => useConnectionSelectionStore.getState().toggle("lone"));
    chooseSelectValue(filter(), "tag:prod");
    expect(rows()).toEqual(["web", "db", "socks"]);
    expect(useConnectionSelectionStore.getState().selected.size).toBe(0);
    chooseSelectValue(filter(), "untagged");
    expect(rows()).toEqual(["lone"]);
    expect(screen.getByTestId("tag-bar")).toHaveTextContent("Untagged1");
    chooseSelectValue(filter(), "all");
    expect(rows()).toHaveLength(4);
    expect(screen.queryByTestId("tag-bar")).toBeNull();
  });

  it("acts on the tag's connections that are shown", async () => {
    const { onTagAction } = renderView("list");
    chooseSelectValue(filter(), "tag:prod");
    const ids = () => onTagAction.mock.lastCall![1].connections.map((c: Connection) => c.id);
    const connect = screen.getByTestId("tag-connect-all");
    // The forward counts: Connect starts it.
    expect(connect).toHaveAccessibleName("Connect to 3 connections tagged Prod…");
    fireEvent.click(connect);
    expect(onTagAction.mock.lastCall![0]).toBe("connect");
    expect(ids()).toEqual(["web", "db", "socks"]);

    fireEvent.change(screen.getByTestId("connection-search-input"), { target: { value: "web" } });
    fireEvent.click(await screen.findByRole("button", { name: "Transfer files to 1 connection tagged Prod…" }));
    expect(onTagAction.mock.lastCall![0]).toBe("scp");
    expect(ids()).toEqual(["web"]);

    fireEvent.click(screen.getByTestId("tag-more"));
    fireEvent.click(screen.getByTestId("tag-menu-color"));
    await act(() => Promise.resolve());
    expect(onTagAction.mock.lastCall).toMatchObject(["color", { label: "Prod" }]);
  });

  it("leaves the forwards out of the folders, and of what the tag's actions touch there", () => {
    const { onTagAction } = renderView("folders");
    chooseSelectValue(filter(), "tag:prod");
    expect(rows()).toEqual(["db", "web"]);
    fireEvent.click(screen.getByTestId("tag-connect-all"));
    expect(onTagAction.mock.lastCall![1].connections.map((c: Connection) => c.id)).toEqual(["web", "db"]);
  });

  it("with only forwards shown, connects them but offers no transfer, and still Delete", () => {
    renderView("list");
    chooseSelectValue(filter(), "tag:prod");
    chooseSelectValue(screen.getByTestId("connections-type-filter"), "forward");
    expect(screen.getByTestId("tag-connect-all")).toBeEnabled();
    expect(screen.getByTestId("tag-connect-all")).toHaveAccessibleName(/^Connect to 1 connection tagged Prod/);
    expect(screen.getByTestId("tag-scp-all")).toBeDisabled();
    fireEvent.click(screen.getByTestId("tag-more"));
    expect(screen.getByTestId("tag-menu-connect")).toBeEnabled();
    expect(screen.getByTestId("tag-menu-delete")).toBeEnabled();
  });

  it("shows the tag's color, and none on connections with no tag", () => {
    useSettingsStore.setState((s) => ({ settings: { ...s.settings, tag_colors: [{ tag: "prod", color: "red" }] } }));
    renderView("list");
    chooseSelectValue(filter(), "tag:prod");
    expect(screen.getByTestId("tag-bar")).toHaveAttribute("data-color", "red");
    chooseSelectValue(filter(), "untagged");
    expect(screen.getByTestId("tag-bar")).not.toHaveAttribute("data-color");
    fireEvent.click(screen.getByTestId("tag-more"));
    expect(screen.queryByTestId("tag-menu-color")).toBeNull();
    act(() => useSettingsStore.setState((s) => ({ settings: { ...s.settings, tag_colors: [] } })));
  });

  it("is greyed out while no connection has a tag", () => {
    CONNECTIONS.splice(0, 3);
    renderView("list");
    expect(filter()).toBeDisabled();
  });
});

describe("the tag bar's Connect…", () => {
  const forward = (id: string) =>
    ({ id, name: id, host: "h", port: 80, type: "port_forward", gateway_host: "g", gateway_port: 22, local_port: 9000, destination_host: "d", destination_port: 80, tags: ["prod"] }) as Connection;
  const both = [forward("fa"), forward("fb")];

  it("is greyed out once every forward of the tag runs, and back when they stop", () => {
    usePortForwardsStore.setState({ sessions: [] });
    render(<TagBar group={{ key: "prod", label: "prod", connections: both } as never} onAction={vi.fn()} />);
    const connect = () => screen.getByTestId("tag-connect-all");
    expect(connect()).toBeEnabled();
    act(() =>
      usePortForwardsStore.setState({
        sessions: both.map((c) => ({ sessionId: `s-${c.id}`, connectionName: c.name, connection: c })) as never,
      }),
    );
    expect(connect()).toBeDisabled();
    act(() => usePortForwardsStore.setState({ sessions: [] }));
    expect(connect()).toBeEnabled();
  });
});

describe("a tag's bar, as its menu", () => {
  const hosts = ["x", "y"].map((id) => ({ id, name: id, host: "h", port: 22, type: "direct", tags: ["prod"] }) as Connection);
  const bar = () => render(<TagBar group={{ key: "prod", label: "prod", connections: hosts } as never} onAction={vi.fn()} />);

  it("says Transfer files… on its Transfer button's tooltip, as the menu does", async () => {
    bar();
    const transfer = screen.getByTestId("tag-scp-all");
    // One word on the button itself.
    expect(transfer).toHaveTextContent(/^Transfer…$/);
    fireEvent.pointerMove(transfer);
    expect(await screen.findByRole("tooltip")).toHaveTextContent(/^Transfer files…$/);
  });

  it("opens the same menu on a right-click and Shift+F10, its buttons' actions first", () => {
    bar();
    fireEvent.contextMenu(screen.getByTestId("tag-bar"));
    const items = () => screen.getAllByRole("menuitem").map((item) => item.textContent);
    expect(items().slice(0, 2)).toEqual(["Connect…", "Transfer files…"]);
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("menu")).toBeNull();
    fireEvent.keyDown(screen.getByTestId("tag-connect-all"), { key: "F10", shiftKey: true });
    expect(screen.getByRole("menu", { name: "Actions for tag prod" })).toBeInTheDocument();
  });

  it("stays where it opened on a right-click inside it", () => {
    bar();
    fireEvent.contextMenu(screen.getByTestId("tag-bar"), { clientX: 20, clientY: 20 });
    const left = screen.getByRole("menu").style.left;
    fireEvent.contextMenu(screen.getAllByRole("menuitem")[0], { clientX: 300, clientY: 300 });
    expect(screen.getByRole("menu").style.left).toBe(left);
  });
});
