import { act, fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { Button, HEADER_BUTTON, HEADER_BUTTON_WHEN_ROOM } from "@/components/ui/button";
import { LayoutToggle } from "@/components/ui/layout-toggle";
import { useItemMenu } from "@/components/common/ItemMenu";
import { ConnectionList } from "@/components/connections/ConnectionList";
import { ConnectionsView } from "@/components/views/ConnectionsView";
import { CredentialsView } from "@/components/views/CredentialsView";
import { ScriptsView } from "@/components/views/ScriptsView";
import { SnippetsView } from "@/components/views/SnippetsView";
import { LogsView } from "@/components/views/LogsView";
import type { AppSettings, Connection } from "@/types";

vi.mock("@/lib/tauri", () => ({ invoke: vi.fn().mockResolvedValue([]) }));

/** The pointer comes over it; the hint follows after the provider's delay. */
const hover = (element: HTMLElement) => fireEvent.pointerMove(element);

describe("a button's title", () => {
  it("shows on hover as the app's tooltip, not the browser's slow one", async () => {
    render(
      <Button size="icon" aria-label="Refresh" title="Refresh">
        x
      </Button>,
    );
    const button = screen.getByRole("button", { name: "Refresh" });
    expect(button).not.toHaveAttribute("title");
    hover(button);
    expect(await screen.findByRole("tooltip")).toHaveTextContent("Refresh");
  });

  it("does not show on focus, where it would take the Escape meant for the button's panel", async () => {
    render(
      <Button size="icon" aria-label="Refresh" title="Refresh">
        x
      </Button>,
    );
    const button = screen.getByRole("button", { name: "Refresh" });
    act(() => button.focus());
    expect(button).toHaveFocus();
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(screen.queryByRole("tooltip")).toBeNull();
  });

  it("is marked as a hint, which the stylesheet lets the pointer through (E2E 21 checks one in a browser)", async () => {
    render(
      <Button size="icon" aria-label="Rename" title="Rename">
        x
      </Button>,
    );
    hover(screen.getByRole("button", { name: "Rename" }));
    await screen.findByRole("tooltip");
    expect(document.querySelector('[data-slot="tooltip-content"]')).toHaveAttribute("data-hint");
  });

  it("leaves a button without one as it was", async () => {
    render(<Button aria-label="Plain">x</Button>);
    hover(screen.getByRole("button", { name: "Plain" }));
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(screen.queryByRole("tooltip")).toBeNull();
  });

  it("names each layout on the layout toggle the same way", async () => {
    render(<LayoutToggle value="list" onChange={vi.fn()} />);
    const tile = screen.getByRole("button", { name: "Tile view" });
    expect(tile).not.toHaveAttribute("title");
    hover(tile);
    expect(await screen.findByRole("tooltip")).toHaveTextContent("Tile view");
  });

  it("names the icon buttons of a list's rows too", async () => {
    const conn = { id: "c1", name: "web", type: "direct", host: "h", port: 22 } as Connection;
    const { unmount } = render(
      <ConnectionList connections={[conn]} credentials={[]} onEdit={vi.fn()} onDelete={vi.fn()} onClone={vi.fn()} onConnect={vi.fn()} />,
    );
    hover(screen.getByRole("button", { name: "Connect to web" }));
    expect((await screen.findByRole("tooltip")).textContent).toBe("Connect");
    unmount();
    function Row() {
      const menu = useItemMenu<{ name: string }>(() => [], {
        keyOf: (item) => item.name,
        moreTestId: () => "script-row-more",
      });
      return menu.moreButton({ name: "disk" });
    }
    render(<Row />);
    hover(screen.getByRole("button", { name: "More actions for disk" }));
    expect(await screen.findByRole("tooltip")).toHaveTextContent("More actions");
  });
});

describe("a button with words", () => {
  it("is as high as a field, small or not", () => {
    render(
      <>
        <Button>Save</Button>
        <Button size="sm">Retry</Button>
      </>,
    );
    expect(screen.getByRole("button", { name: "Save" })).toHaveClass("h-9");
    expect(screen.getByRole("button", { name: "Retry" })).toHaveClass("h-9");
  });
});

describe("the buttons of a view's header", () => {
  it("are one width in every view, and the one that adds is a plus and the thing added", () => {
    const settings = { credential_layout: "list" } as AppSettings;
    const views: [React.ReactElement, string, string, string][] = [
      [
        <CredentialsView credentials={[]} settings={settings} onLayoutChange={vi.fn()} onSubmit={vi.fn()} />,
        "add-credential-button",
        "New credential",
        "Credential",
      ],
      [<SnippetsView />, "add-snippet-button", "New snippet", "Snippet"],
      [<ScriptsView />, "add-script-button", "New script", "Script"],
    ];
    for (const [view, testId, name, text] of views) {
      const { unmount } = render(view);
      const button = screen.getByTestId(testId);
      expect(button).toHaveTextContent(text);
      expect(button.textContent).toBe(text);
      expect(button).toHaveAccessibleName(name);
      expect(button).toHaveClass(HEADER_BUTTON);
      unmount();
    }
    render(<SnippetsView />);
    expect(screen.getByTestId("snippet-palette-button")).toHaveClass(HEADER_BUTTON);
  });

  it("holds for Connections, whose buttons show icons alone when the header runs out of room", () => {
    const noop = vi.fn();
    render(
      <ConnectionsView
        connections={[]}
        credentials={[]}
        settings={{ connection_layout: "list" } as AppSettings}
        onLayoutChange={noop}
        onSubmit={noop}
        onCloneSubmit={noop}
        onCreateCredential={noop}
        onDiscardCredential={noop}
        onDelete={noop}
        onConnect={noop}
        onConnectAllInTag={noop}
        onScpAllInTag={noop}
      />,
    );
    const add = screen.getByTestId("add-connection-button");
    expect(add.textContent).toBe("Connection");
    expect(add).toHaveAccessibleName("New connection");
    expect(add).toHaveClass(HEADER_BUTTON_WHEN_ROOM);
    expect(screen.getByTestId("import-config-button")).toHaveClass(HEADER_BUTTON_WHEN_ROOM);
    const select = screen.getByTestId("connections-select-mode");
    expect(select).toHaveClass(HEADER_BUTTON_WHEN_ROOM);
    expect(select).toHaveAttribute("aria-pressed", "false");
  });

  it("includes the Logs view's Clear", () => {
    render(<LogsView />);
    expect(screen.getByRole("button", { name: "Clear" })).toHaveClass(HEADER_BUTTON);
  });
});
