import { act, fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { Button, HEADER_BUTTON, HEADER_BUTTON_WHEN_ROOM } from "@/components/ui/button";
import { LayoutToggle } from "@/components/ui/layout-toggle";
import { ConnectionsView } from "@/components/views/ConnectionsView";
import { CredentialsView } from "@/components/views/CredentialsView";
import { ScriptsView } from "@/components/views/ScriptsView";
import { SnippetsView } from "@/components/views/SnippetsView";
import { LogsView } from "@/components/LogsView";
import type { AppSettings } from "@/types";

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
});

describe("the buttons of a view's header", () => {
  it("are one width in every view, and the one that adds says New", () => {
    const settings = { credential_layout: "list" } as AppSettings;
    const views: [React.ReactElement, string, string][] = [
      [
        <CredentialsView credentials={[]} settings={settings} onLayoutChange={vi.fn()} onSubmit={vi.fn()} />,
        "add-credential-button",
        "New credential",
      ],
      [<SnippetsView />, "add-snippet-button", "New snippet"],
      [<ScriptsView />, "add-script-button", "New script"],
    ];
    for (const [view, testId, name] of views) {
      const { unmount } = render(view);
      const button = screen.getByTestId(testId);
      expect(button).toHaveTextContent(/^New$/);
      expect(button).toHaveAccessibleName(name);
      expect(button).toHaveClass(HEADER_BUTTON);
      unmount();
    }
    render(<SnippetsView />);
    expect(screen.getByTestId("snippet-palette-button")).toHaveClass(HEADER_BUTTON);
  });

  it("holds for Connections, whose two buttons show icons alone when the header runs out of room", () => {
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
    expect(add).toHaveTextContent(/^New$/);
    expect(add).toHaveAccessibleName("New connection");
    expect(add).toHaveClass(HEADER_BUTTON_WHEN_ROOM);
    expect(screen.getByTestId("import-config-button")).toHaveClass(HEADER_BUTTON_WHEN_ROOM);
  });

  it("includes the Logs view's Clear", () => {
    render(<LogsView />);
    expect(screen.getByRole("button", { name: "Clear" })).toHaveClass(HEADER_BUTTON);
  });
});
