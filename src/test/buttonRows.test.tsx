import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/react";
import { Button, BUTTON_ROW } from "@/components/ui/button";
import { DialogFooter } from "@/components/ui/dialog";

/**
 * Buttons side by side stay on one line at every width (AGENTS.md, Button rows):
 * narrow, they show their icon alone or the line scrolls, never a second line.
 * `e2e/specs/22-sidebar.spec.ts` checks the rows in the real app at a narrow window.
 */

describe("Button rows", () => {
  it("a dialog's footer is one line at any width: its buttons give way down to their words", () => {
    render(
      <DialogFooter>
        <Button>Cancel</Button>
        <Button>Save</Button>
      </DialogFooter>,
    );
    const footer = screen.getByRole("button", { name: "Cancel" }).parentElement!;
    expect(footer).toHaveClass(...BUTTON_ROW.split(" "));
    // It stacked them below 640 px; and a fixed width cannot give way.
    expect(footer.className).not.toMatch(/flex-col|flex-wrap|min-w-28/);
  });

  it("lets a row's buttons narrow, where each button alone does not", () => {
    expect(BUTTON_ROW).toContain("flex-nowrap");
    // `<Button>` is `shrink-0`; the row's `[&>button]:shrink` outranks it.
    expect(BUTTON_ROW).toContain("[&>button]:shrink");
  });

  /**
   * Every `flex-wrap` left in the components, and why it holds no row of buttons.
   * A new one fails here: a row of buttons takes `BUTTON_ROW` (or icons alone when
   * narrow) instead, and anything else is added with its reason.
   */
  const WRAPS: Record<string, string> = {
    "connections/ConnectPicker.tsx": "the footer's keyboard hints, text",
    "connections/ConnectionForm.tsx": "the form's tabs",
    "connections/ConnectionRow.tsx": "a row's name and tags; its buttons go under it as one group",
    "connections/ConnectionTransfer.tsx": "an item to import, its text and a choice",
    "connections/ImportDialog.tsx": "an item's name and badge, and the source choice",
    "connections/TagFilter.tsx": "tag chips",
    "connections/form/BulkRows.tsx": "checkboxes",
    "credentials/CredentialForm.tsx": "the form's tabs",
    "scripts/RunArea.tsx": "the where-to-run choice",
    "scripts/ScriptPlatformChoice.tsx": "the platform choice",
    "settings/AboutSection.tsx": "one button and the update status beside it",
    "settings/AppearanceSection.tsx": "a comment",
    "settings/GitSyncSection.tsx": "status text",
    "settings/SettingsPanel.tsx": "the title, and the save status with its one button",
    "sftp/FilePane.tsx": "the status line under a pane, text",
    "snippets/SnippetList.tsx": "a row's name and tags",
    "ui/color-swatches.tsx": "color choice",
    "ui/item-changes.tsx": "a field's name and value",
    "ui/tag-input.tsx": "tag chips in the field",
    "ui/view-header.tsx": "the title, then the buttons as one group (spec 22 keeps them on its line)",
    "views/ConnectionsView.tsx": "search, filters and tag chips",
    "views/GitSyncView.tsx": "a change's text",
    "views/SnippetsView.tsx": "search and tag chips",
  };

  it("wraps nothing but text, fields and chips", () => {
    const root = resolve(__dirname, "../components");
    const files = (dir: string): string[] =>
      readdirSync(dir).flatMap((name) => {
        const path = join(dir, name);
        return statSync(path).isDirectory() ? files(path) : path.endsWith(".tsx") ? [path] : [];
      });
    const wrapping = files(root)
      .filter((path) => readFileSync(path, "utf8").includes("flex-wrap"))
      .map((path) => relative(root, path).replaceAll("\\", "/"));
    expect(wrapping.sort()).toEqual(Object.keys(WRAPS).sort());
  });
});
