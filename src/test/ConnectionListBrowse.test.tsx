import { describe, it, expect, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { ConnectionList } from "@/components/connections/ConnectionList";
import type { Connection } from "@/types";
import { chooseRowAction, openRowMenu } from "./rowMenu";

const direct: Connection = {
  id: "c1",
  name: "web",
  host: "web",
  port: 22,
  type: "direct",
};
const jump: Connection = {
  id: "j1",
  name: "inner",
  host: "",
  port: 22,
  type: "jump_shell",
  gateway_host: "gw",
  gateway_port: 22,
  gateway_credential_id: "k",
  destination_host: "inner",
  destination_port: 22,
};
const forward: Connection = {
  id: "f1",
  name: "tunnel",
  host: "",
  port: 22,
  type: "port_forward",
  gateway_host: "gw",
  gateway_port: 22,
  gateway_credential_id: "k",
  local_port: 8080,
  destination_host: "x",
  destination_port: 80,
};

function renderList(onBrowse?: (connection: Connection) => void) {
  const onConnect = vi.fn();
  render(
    <ConnectionList
      connections={[direct, jump, forward]}
      credentials={[]}
      onEdit={vi.fn()}
      onDelete={vi.fn()}
      onClone={vi.fn()}
      onConnect={onConnect}
      onBrowse={onBrowse}
    />,
  );
  return { onConnect };
}

describe("ConnectionList Browse files action", () => {
  it("opens a direct or jump host connection from the row menu, without activating the row", async () => {
    const onBrowse = vi.fn();
    const { onConnect } = renderList(onBrowse);
    await chooseRowAction("web", "Browse files");
    expect(onBrowse).toHaveBeenCalledWith(direct);
    await chooseRowAction("inner", "Browse files");
    expect(onBrowse).toHaveBeenCalledWith(jump);
    expect(onConnect).not.toHaveBeenCalled();
  });

  it("is not offered on a forward", () => {
    renderList(vi.fn());
    const menu = openRowMenu("tunnel");
    expect(within(menu).queryByRole("menuitem", { name: "Browse files" })).not.toBeInTheDocument();
  });

  it("is in the row's context menu", async () => {
    const onBrowse = vi.fn();
    renderList(onBrowse);
    fireEvent.contextMenu(screen.getByTestId("connection-row-c1"));
    fireEvent.click(within(screen.getByRole("menu")).getByRole("menuitem", { name: "Browse files" }));
    await waitFor(() => expect(onBrowse).toHaveBeenCalledWith(direct));
  });

  it("is left out when the list has no handler", () => {
    renderList();
    const menu = openRowMenu("web");
    expect(within(menu).queryByRole("menuitem", { name: "Browse files" })).not.toBeInTheDocument();
  });
});
