/**
 * Every view's header is one line: its title never wraps, and a button with
 * words shows its icon alone when the header is narrow (as beside a side
 * panel), keeping its words in its `aria-label` and its hint. jsdom has no
 * layout, so this checks the classes that do it; `e2e/specs/22-sidebar.spec.ts`
 * measures the real app.
 */
import { describe, expect, it, vi } from "vitest";
import { cleanup, screen } from "@testing-library/react";
import React from "react";
import { HEADER_BUTTON, HEADER_WORDS } from "@/components/ui/button";
import { VIEW_TITLE } from "@/components/ui/view-header";
import { ConnectionsView } from "@/components/views/ConnectionsView";
import { CredentialsView } from "@/components/views/CredentialsView";
import { FilesView } from "@/components/views/FilesView";
import { GitSyncView } from "@/components/views/GitSyncView";
import { LogsView } from "@/components/views/LogsView";
import { PortForwardsView } from "@/components/views/PortForwardsView";
import { SnippetsView } from "@/components/views/SnippetsView";
import type { AppSettings } from "@/types";
import { renderInPanel } from "./panel";

vi.mock("@/lib/tauri", () => ({ invoke: vi.fn().mockResolvedValue([]) }));
// A button's `title` shows as a tooltip on hover, which jsdom has no pointer for: kept on the button instead.
vi.mock("@/components/ui/tooltip", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/components/ui/tooltip")>()),
  Hint: ({ label, children }: { label: string; children: React.ReactElement }) =>
    React.cloneElement(children as React.ReactElement<Record<string, unknown>>, { "data-hint": label }),
}));
vi.mock("@tauri-apps/api/webview", () => ({
  getCurrentWebview: () => ({ onDragDropEvent: async () => () => {} }),
}));

const settings = {
  connection_layout: "list",
  credential_layout: "list",
  snippet_layout: "list",
} as AppSettings;
const noop = vi.fn();

const VIEWS: [string, () => React.ReactElement][] = [
  [
    "Connections",
    () => (
      <ConnectionsView
        connections={[]}
        credentials={[]}
        settings={settings}
        onLayoutChange={noop}
        onItemSizeChange={noop}
        onShowAddressesChange={noop}
        onSubmit={noop}
        onCloneSubmit={noop}
        onCreateCredential={noop}
        onDiscardCredential={noop}
        onDelete={noop}
        onConnect={noop}
      />
    ),
  ],
  [
    "Port forwards",
    () => (
      <PortForwardsView
        connections={[]}
        credentials={[]}
        onLayoutChange={noop}
        onItemSizeChange={noop}
        onCloseSession={noop}
        onConnect={noop}
        onEdit={noop}
        onDelete={noop}
        onClone={noop}
        onNew={noop}
      />
    ),
  ],
  [
    "Credentials",
    () => <CredentialsView credentials={[]} settings={settings} onLayoutChange={noop} onItemSizeChange={noop} onSubmit={noop} />,
  ],
  ["Snippets", () => <SnippetsView settings={settings} onLayoutChange={noop} onItemSizeChange={noop} />],
  ["Files", () => <FilesView />],
  ["Logs", () => <LogsView />],
  ["Git Sync", () => <GitSyncView />],
];

describe("a view's header", () => {
  it.each(VIEWS)("%s: keeps its title whole and its buttons' words in their name and hint", (name, view) => {
    renderInPanel(view());
    const header = screen.getByRole("heading", { level: 1 }).closest<HTMLElement>('[data-slot="view-header"]');
    expect(header, `${name} has no ViewHeader`).not.toBeNull();
    expect(screen.getByRole("heading", { level: 1 })).toHaveClass(...VIEW_TITLE.split(" "));

    const withWords = [...header!.querySelectorAll<HTMLElement>("button")].filter((b) => b.textContent?.trim());
    expect(withWords.length, `${name} has no button with words`).toBeGreaterThan(0);
    for (const button of withWords) {
      const words = button.textContent!.trim();
      const at = `${name}: "${words}"`;
      // The words go when there is no room for them; what is left still says them.
      expect(button.querySelector(`span.${CSS.escape(HEADER_WORDS)}`), `${at} words are not HEADER_WORDS`).toHaveTextContent(words);
      expect(button, at).toHaveClass(HEADER_BUTTON);
      expect(button.getAttribute("aria-label"), `${at} has no aria-label`).toBeTruthy();
      // Shown alone, the icon is named by its hint: the same words first.
      expect(button.getAttribute("data-hint")?.split(": ")[0], `${at} hint`).toBe(button.getAttribute("aria-label"));
    }
    cleanup();
  });
});
