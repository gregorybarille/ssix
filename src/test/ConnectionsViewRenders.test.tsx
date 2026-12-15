import { describe, expect, it, vi } from "vitest";
import { render } from "@testing-library/react";
import { ConnectionsView } from "@/components/views/ConnectionsView";
import { useConnectionsStore } from "@/store/useConnectionsStore";
import type { AppSettings, Connection } from "@/types";

const list = vi.hoisted(() => ({ renders: 0 }));
vi.mock("@/components/connections/ConnectionList", async (importOriginal) => {
  const { memo } = await import("react");
  const actual = await importOriginal<typeof import("@/components/connections/ConnectionList")>();
  const Real = actual.ConnectionList;
  return {
    ...actual,
    ConnectionList: memo((props: Parameters<typeof Real>[0]) => {
      list.renders += 1;
      return <Real {...props} />;
    }),
  };
});

const CONNECTIONS: Connection[] = [{ id: "a", name: "one", host: "h", port: 22, type: "direct" }];
const NO_CREDENTIALS: never[] = [];
const settings = { connection_layout: "list", credential_layout: "list", tunnel_layout: "list" } as AppSettings;

describe("ConnectionsView renders", () => {
  it("leaves the list alone when its parent passes new handlers", () => {
    useConnectionsStore.setState({ connections: CONNECTIONS, error: null, isLoading: false });
    const view = (n: number) => (
      <ConnectionsView
        key="view"
        connections={CONNECTIONS}
        credentials={NO_CREDENTIALS}
        settings={settings}
        onLayoutChange={() => n}
        onSubmit={vi.fn()}
        onCloneSubmit={vi.fn()}
        onCreateCredential={vi.fn()}
        onDiscardCredential={vi.fn()}
        onDelete={() => n}
        onConnect={() => n}
        onConnectAllInTag={vi.fn()}
        onScpAllInTag={vi.fn()}
      />
    );
    const { rerender } = render(view(1));
    const rendered = list.renders;
    rerender(view(2));
    expect(list.renders).toBe(rendered);
  });
});
