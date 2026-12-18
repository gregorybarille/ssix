import { describe, expect, it, vi } from "vitest";
import { act, fireEvent, screen, within } from "@testing-library/react";
import { ImportDialog } from "@/components/connections/ImportDialog";
import { invoke } from "@/lib/tauri";
import { renderInPanel } from "./panel";
import type { ImportItem, ImportPreview } from "@/types";

vi.mock("@/lib/tauri", () => ({ invoke: vi.fn() }));

// Each host row draws one badge, and this preview has no skips: it counts row renders.
const rowRenders = vi.hoisted(() => ({ count: 0 }));
vi.mock("@/components/ui/badge", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/components/ui/badge")>();
  const Real = actual.Badge;
  return {
    ...actual,
    Badge: (props: React.ComponentProps<typeof Real>) => {
      rowRenders.count += 1;
      return <Real {...props} />;
    },
  };
});

const items: ImportItem[] = Array.from({ length: 100 }, (_, i) => ({
  key: `k${i}`,
  name: `h${i}`,
  type: "direct",
  target: `u@h${i}:22`,
  credentials: [],
  proxy_command: null,
  login_command: null,
  notes: [],
  source: `config:${i}`,
  preselected: true,
}));

const preview: ImportPreview = {
  path: "~/.ssh/config",
  files: ["~/.ssh/config"],
  items,
  skipped: [],
  notices: [],
  password_import: false,
};

describe("import rows re-render only when they change", () => {
  it("ticking one row draws only that row again", async () => {
    vi.mocked(invoke).mockImplementation(async (command: string) =>
      command === "import_ssh_config_preview" ? preview : undefined,
    );
    renderInPanel(<ImportDialog open onOpenChange={() => {}} />);
    const rows = await screen.findAllByTestId("import-item");
    expect(rows).toHaveLength(100);
    rowRenders.count = 0;
    act(() => {
      fireEvent.click(within(rows[5]).getByRole("checkbox"));
    });
    expect(within(rows[5]).getByRole("checkbox").getAttribute("aria-checked")).toBe("false");
    expect(rowRenders.count).toBe(1);
    expect(screen.getByTestId("import-picked").textContent).toBe("99 of 100 ticked");
  });
});
