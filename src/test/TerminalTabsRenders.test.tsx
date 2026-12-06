import { describe, expect, it, vi } from "vitest";
import { render } from "@testing-library/react";
import { TerminalTabs, type TerminalTab } from "@/components/TerminalTabs";

const terminals = vi.hoisted(() => ({ renders: 0 }));
vi.mock("@/components/Terminal", () => ({
  Terminal: () => {
    terminals.renders += 1;
    return null;
  },
}));
vi.mock("react-resizable-panels", () => ({
  Group: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  Panel: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  Separator: () => <div role="separator" />,
}));

const TABS: TerminalTab[] = Array.from({ length: 10 }, (_, i) => ({
  id: `t${i}`,
  mode: "single",
  panes: [{ sessionId: `s${i}`, connectionName: `host-${i}` }],
}));

describe("TerminalTabs renders", () => {
  it("leaves the terminals alone when App passes new handlers", () => {
    // As App does: new functions on each of its renders.
    const tabs = (n: number) => (
      <TerminalTabs
        tabs={TABS}
        activeTabId="t0"
        onSelectTab={() => n}
        onCloseTab={() => n}
        onCloseTabs={() => n}
        onClosePane={() => n}
        onNewTab={() => n}
        onRetry={() => n}
        onEdit={() => n}
      />
    );
    const { rerender } = render(tabs(1));
    const rendered = terminals.renders;
    rerender(tabs(2));
    expect(terminals.renders).toBe(rendered);
  });
});
