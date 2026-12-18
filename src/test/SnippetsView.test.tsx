import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { SnippetsView } from "@/components/views/SnippetsView";
import { invoke } from "@/lib/tauri";
import { useScriptsStore } from "@/store/useScriptsStore";
import { useGitSyncStore } from "@/store/useGitSyncStore";
import { useSnippetsStore } from "@/store/useSnippetsStore";
import { useSettingsStore } from "@/store/useSettingsStore";
import { useTerminalsStore } from "@/store/useTerminalsStore";
import { useViewStore } from "@/store/useViewStore";
import type { AppSettings, Script, Snippet, SnippetInput } from "@/types";
import { chooseSelectValue } from "./radixSelect";
import { renderInPanel } from "./panel";
import { chooseFromItemMenu } from "./itemMenu";

vi.mock("@/lib/tauri", () => ({ invoke: vi.fn() }));

const mockInvoke = vi.mocked(invoke);

const tail: Snippet = { id: "s1", name: "tail", command: "tail -f {{file}}", tags: ["logs"] };
const disk: Snippet = { id: "s2", name: "disk", command: "df -h" };
const clean: Script = { id: "p1", name: "clean", body: "import os\n", platform: "posix", interpreter: "python3 -" };

function respond(handlers: Record<string, (args: Record<string, unknown>) => unknown>) {
  mockInvoke.mockImplementation(async (cmd: string, args?: Record<string, unknown>) => {
    const handler = handlers[cmd];
    return handler ? handler(args ?? {}) : [];
  });
}

const onLayoutChange = vi.fn();
function Page({ layout = "list" }: { layout?: AppSettings["snippet_layout"] }) {
  const settings = { ...useSettingsStore.getState().settings, snippet_layout: layout };
  return <SnippetsView settings={settings} onLayoutChange={onLayoutChange} onItemSizeChange={vi.fn()} />;
}

async function renderView(snippets: Snippet[], scripts: Script[] = []) {
  respond({ get_snippets: () => snippets, get_scripts: () => scripts });
  renderInPanel(<Page />);
  if (snippets.length + scripts.length > 0) await screen.findByTestId("snippet-list");
  else await screen.findByText("No snippets yet");
}

const row = (name: string) =>
  document.querySelector<HTMLElement>(`[data-testid="snippet-row"][data-name="${name}"]`);
const fill = (testId: string, value: string) =>
  fireEvent.change(screen.getByTestId(testId), { target: { value } });

describe("SnippetsView", () => {
  beforeEach(() => {
    mockInvoke.mockReset();
    useSnippetsStore.setState({
      snippets: [],
      error: null,
      isLoading: false,
      paletteOpen: false,
    });
    useScriptsStore.setState({ scripts: [], error: null, run: null, running: false, panel: null });
    useViewStore.setState({ view: "snippets", leaveGuard: null });
  });

  it("lists each snippet with its command, its tags and the interpreter that reads it", async () => {
    await renderView([tail, disk], [clean]);
    expect(within(row("tail")!).getByText("tail -f {{file}}")).toBeInTheDocument();
    expect(within(row("tail")!).getByText("logs")).toBeInTheDocument();
    expect(within(row("clean")!).getByText("import os")).toBeInTheDocument();
    expect(within(row("clean")!).getByText("python3 -")).toBeInTheDocument();
    expect(row("clean")).toHaveAccessibleName("clean, runs with python3 -");
  });

  it("has no button to run or paste one, and lists no hosts: that is in a row's menu", async () => {
    await renderView([tail], [clean]);
    for (const name of [/run/i, /paste/i, /command…/i, /script/i]) {
      expect(screen.queryByRole("button", { name })).not.toBeInTheDocument();
    }
    expect(screen.queryByTestId("script-host")).not.toBeInTheDocument();
  });

  it("finds a snippet by its name, its command or its tags", async () => {
    await renderView([tail, disk], [clean]);
    for (const [query, found] of [["disk", "disk"], ["df -h", "disk"], ["logs", "tail"], ["import os", "clean"]]) {
      fill("snippet-search-input", query);
      expect(screen.getAllByTestId("snippet-row").map((r) => r.dataset.name)).toEqual([found]);
    }
    fill("snippet-search-input", "nothing");
    expect(screen.getByRole("status")).toHaveTextContent("No matching snippets");
  });

  it("shows the snippets of one tag, or those with none", async () => {
    respond({ get_snippets: () => [tail, disk], get_scripts: () => [clean] });
    // In a form for chooseSelectValue.
    renderInPanel(<form><Page /></form>);
    await screen.findByTestId("snippet-list");
    const pick = (value: string) => {
      chooseSelectValue(screen.getByTestId("snippets-tag-filter"), value);
      return screen.getAllByTestId("snippet-row").map((r) => r.dataset.name);
    };
    expect(pick("tag:logs")).toEqual(["tail"]);
    expect(pick("untagged")).toEqual(["disk", "clean"]);
    expect(pick("all")).toEqual(["tail", "disk", "clean"]);
  });

  it("filters one with an interpreter by its tag too", async () => {
    respond({ get_snippets: () => [tail, disk], get_scripts: () => [{ ...clean, tags: ["logs"] }] });
    renderInPanel(<form><Page /></form>);
    await screen.findByTestId("snippet-list");
    chooseSelectValue(screen.getByTestId("snippets-tag-filter"), "tag:logs");
    expect(screen.getAllByTestId("snippet-row").map((r) => r.dataset.name)).toEqual(["tail", "clean"]);
    fill("snippet-search-input", "import logs");
    expect(screen.getAllByTestId("snippet-row").map((r) => r.dataset.name)).toEqual(["clean"]);
  });

  it("offers tiles, as the other lists do", async () => {
    respond({ get_snippets: () => [tail] });
    renderInPanel(<Page layout="tile" />);
    expect(await screen.findByTestId("snippet-list")).toHaveClass("grid");
    // On the second line of a tile.
    expect(within(row("tail")!).getByText("· logs", { exact: false })).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("layout-toggle-list"));
    expect(onLayoutChange).toHaveBeenCalledWith("list");
  });

  it("edits on a double-click or Enter, never from the row's button", async () => {
    await renderView([tail, disk]);
    fireEvent.doubleClick(screen.getByRole("button", { name: "More actions for disk" }));
    expect(screen.queryByTestId("snippet-form")).not.toBeInTheDocument();
    fireEvent.doubleClick(row("disk")!);
    expect(await screen.findByTestId("snippet-form-name")).toHaveValue("disk");
    fireEvent.keyDown(row("tail")!, { key: "Enter" });
    await waitFor(() => expect(screen.getByTestId("snippet-form-name")).toHaveValue("tail"));
  });

  it("marks what changed since the last Git Sync commit", async () => {
    useGitSyncStore.setState({ changedItems: new Set(["snippets/tail"]) });
    onTestFinished(() => useGitSyncStore.setState({ changedItems: new Set() }));
    await renderView([tail, disk]);
    expect(row("tail")).toHaveAccessibleName(/changed since the last Git Sync commit/);
    expect(row("disk")).not.toHaveAccessibleName(/changed since the last Git Sync commit/);
  });

  it("says how to use one while there is none", async () => {
    await renderView([]);
    expect(screen.getByText(/run it from a connection's menu, or paste it with .*Shift\+S/)).toBeInTheDocument();
  });

  it("shows a load failure with a retry instead of an empty list alone", async () => {
    respond({
      get_snippets: () => {
        throw "disk on fire";
      },
    });
    renderInPanel(<Page />);
    expect(await screen.findByTestId("snippets-load-error")).toHaveTextContent("disk on fire");
    respond({ get_snippets: () => [disk] });
    fireEvent.click(screen.getByTestId("snippets-load-error-retry"));
    await waitFor(() => expect(row("disk")).toBeInTheDocument());
    expect(screen.queryByTestId("snippets-load-error")).not.toBeInTheDocument();
  });

  it("has one way to add a snippet, empty list or not: the header button", async () => {
    await renderView([]);
    expect(screen.getAllByRole("button", { name: "New snippet" })).toHaveLength(1);
    fireEvent.click(screen.getByTestId("add-snippet-button"));
    expect(await screen.findByTestId("snippet-form")).toBeInTheDocument();
    expect(screen.getByTestId("snippet-form-name")).toHaveValue("");
  });

  it("offers Run…, Edit… and Delete… in a row's menu, from its ⋯ or a right-click", async () => {
    await renderView([disk]);
    fireEvent.click(screen.getByRole("button", { name: "More actions for disk" }));
    expect(screen.getByRole("menu", { name: "Actions for disk" })).toBeInTheDocument();
    // No terminal is open: Paste is left out.
    expect(screen.getAllByRole("menuitem").map((item) => item.textContent)).toEqual(["Run…", "Edit…", "Delete…"]);
    fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    fireEvent.contextMenu(screen.getByTestId("snippet-row"));
    expect(screen.getByRole("menu", { name: "Actions for disk" })).toBeInTheDocument();
  });

  it("runs one from its menu in the Run panel, with it chosen", async () => {
    await renderView([disk], [clean]);
    await chooseFromItemMenu(screen.getByRole("button", { name: "More actions for clean" }), "snippet-row-run");
    expect(useScriptsStore.getState().panel).toMatchObject({ hosts: [], pick: "p1" });
  });

  it("pastes one into the terminal from its menu, asking its variables first", async () => {
    const pane = { sessionId: "x", connectionId: "c", connectionName: "web" };
    useTerminalsStore.setState({ tabs: [{ id: "t", panes: [pane] }] as never, activeTabId: "t" });
    onTestFinished(() => useTerminalsStore.setState({ tabs: [], activeTabId: null }));
    await renderView([tail, disk], [clean]);
    const items = (name: string) => {
      fireEvent.contextMenu(row(name)!);
      const shown = screen.getAllByRole("menuitem").map((item) => item.textContent);
      fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
      return shown;
    };
    expect(items("disk")).toEqual(["Run…", "Paste into terminal", "Edit…", "Delete…"]);
    expect(items("tail")).toEqual(["Run…", "Paste into terminal…", "Edit…", "Delete…"]);
    // One for an interpreter is only run.
    expect(items("clean")).toEqual(["Run…", "Edit…", "Delete…"]);
    await chooseFromItemMenu(screen.getByRole("button", { name: "More actions for tail" }), "snippet-row-paste");
    expect(useSnippetsStore.getState()).toMatchObject({ paletteOpen: true, palettePick: "s1" });
  });

  it("asks to delete the row in focus on the Delete key", async () => {
    await renderView([disk]);
    fireEvent.keyDown(row("disk")!, { key: "Delete" });
    expect(await screen.findByTestId("snippet-delete-dialog")).toHaveTextContent("disk");
  });

  describe("the form", () => {
    it("opens in the side panel, focused on the name", async () => {
      await renderView([]);
      fireEvent.click(screen.getByTestId("add-snippet-button"));
      const form = await screen.findByTestId("snippet-form");
      expect(screen.getByTestId("app-panel-slot")).toContainElement(form);
      expect(screen.getByTestId("snippet-form-name")).toHaveFocus();
      expect(screen.getByText("New Snippet", { selector: "h2" })).toBeInTheDocument();
    });

    it("warns that Git Sync exports snippets as written", async () => {
      await renderView([]);
      fireEvent.click(screen.getByTestId("add-snippet-button"));
      const notice = await screen.findByTestId("snippet-form-git-sync-notice");
      expect(notice).toHaveTextContent("Git Sync exports snippets exactly as written");
      expect(notice).toHaveTextContent("Keep passwords and tokens out");
      expect(screen.getByTestId("snippet-form-command")).toHaveAccessibleDescription(
        expect.stringContaining("Git Sync exports snippets exactly as written"),
      );
    });

    it("lists the variables it found as the command is typed", async () => {
      await renderView([]);
      fireEvent.click(screen.getByTestId("add-snippet-button"));
      await screen.findByTestId("snippet-form");
      expect(screen.queryByTestId("snippet-form-variables")).not.toBeInTheDocument();
      fill("snippet-form-command", "scp {{file}} {{host}}:{{file}} '{{.Names}}'");
      expect(screen.getByTestId("snippet-form-variables")).toHaveTextContent(
        "Asks for: file, host",
      );
    });

    it("creates a snippet and adds it to the list", async () => {
      const add = vi.fn(({ input }: Record<string, unknown>) => ({
        id: "new",
        ...(input as SnippetInput),
      }));
      await renderView([]);
      respond({ add_snippet: add });
      fireEvent.click(screen.getByTestId("add-snippet-button"));
      await screen.findByTestId("snippet-form");
      fill("snippet-form-name", "disk");
      fill("snippet-form-command", "df -h\n");
      fireEvent.submit(screen.getByTestId("snippet-form"));
      await waitFor(() => expect(row("disk")).toBeInTheDocument());
      expect(add.mock.calls[0][0]).toEqual({
        input: { name: "disk", command: "df -h\n", tags: [] },
      });
      expect(screen.queryByTestId("snippet-form")).not.toBeInTheDocument();
    });

    it("sends tags to the backend", async () => {
      const add = vi.fn(({ input }: Record<string, unknown>) => ({
        id: "new",
        ...(input as SnippetInput),
      }));
      await renderView([]);
      respond({ add_snippet: add });
      fireEvent.click(screen.getByTestId("add-snippet-button"));
      await screen.findByTestId("snippet-form");
      fill("snippet-form-name", "disk");
      fill("snippet-form-command", "df -h");
      const tags = screen.getByLabelText("Tags");
      fireEvent.change(tags, { target: { value: "ops" } });
      fireEvent.keyDown(tags, { key: "Enter" });
      fireEvent.submit(screen.getByTestId("snippet-form"));
      await waitFor(() => expect(add).toHaveBeenCalled());
      expect(add.mock.calls[0][0]).toEqual({
        input: { name: "disk", command: "df -h", tags: ["ops"] },
      });
    });

    it("keeps required fields inline and calls nothing", async () => {
      await renderView([]);
      respond({ add_snippet: () => { throw new Error("must not be called"); } });
      fireEvent.click(screen.getByTestId("add-snippet-button"));
      await screen.findByTestId("snippet-form");
      fill("snippet-form-name", "  ");
      fill("snippet-form-command", " \n ");
      fireEvent.submit(screen.getByTestId("snippet-form"));
      expect(await screen.findByText("Name is required")).toBeInTheDocument();
      expect(screen.getByText("Command is required")).toBeInTheDocument();
      expect(screen.getByTestId("snippet-form-name")).toHaveAttribute("aria-invalid", "true");
      expect(mockInvoke.mock.calls.some(([cmd]) => cmd === "add_snippet")).toBe(false);
    });

    it("shows what the backend would refuse under its field and calls nothing", async () => {
      await renderView([disk]);
      respond({ add_snippet: () => { throw new Error("must not be called"); } });
      fireEvent.click(screen.getByTestId("add-snippet-button"));
      await screen.findByTestId("snippet-form");
      fill("snippet-form-name", " disk ");
      fill("snippet-form-command", "x".repeat(64 * 1024 + 1));
      fireEvent.submit(screen.getByTestId("snippet-form"));
      expect(await screen.findByText('A snippet named "disk" already exists')).toHaveAttribute(
        "id",
        "snippet-name-error",
      );
      expect(screen.getByText("Command must be 64 KiB or smaller")).toHaveAttribute(
        "id",
        "snippet-command-error",
      );
      expect(mockInvoke.mock.calls.some(([cmd]) => cmd === "add_snippet")).toBe(false);
    });

    it("keeps the form open with the backend's reason, and the fields", async () => {
      await renderView([disk]);
      respond({
        add_snippet: () => {
          throw "Failed to write data";
        },
      });
      fireEvent.click(screen.getByTestId("add-snippet-button"));
      await screen.findByTestId("snippet-form");
      fill("snippet-form-name", "disk2");
      fill("snippet-form-command", "df");
      fireEvent.submit(screen.getByTestId("snippet-form"));
      expect(await screen.findByTestId("snippet-form-error")).toHaveTextContent("Failed to write");
      expect(screen.getByTestId("snippet-form-name")).toHaveValue("disk2");
      expect(useSnippetsStore.getState().error).toBeNull();
    });

    it("edits a snippet in place", async () => {
      const update = vi.fn(({ id, input }: Record<string, unknown>) => ({
        id,
        ...(input as SnippetInput),
      }));
      await renderView([tail, disk]);
      respond({ update_snippet: update });
      await chooseFromItemMenu(screen.getByRole("button", { name: "More actions for tail" }), "snippet-row-edit");
      await screen.findByTestId("snippet-form");
      expect(screen.getByText("Edit Snippet")).toBeInTheDocument();
      expect(screen.getByTestId("snippet-form-command")).toHaveValue("tail -f {{file}}");
      expect(screen.getByRole("list", { name: "Tags" })).toHaveTextContent("logs");
      fill("snippet-form-command", "tail -n 50 {{file}}");
      fireEvent.submit(screen.getByTestId("snippet-form"));
      await waitFor(() =>
        expect(within(row("tail")!).getByText("tail -n 50 {{file}}")).toBeInTheDocument(),
      );
      expect(update.mock.calls[0][0]).toEqual({
        id: "s1",
        input: { name: "tail", command: "tail -n 50 {{file}}", tags: ["logs"] },
      });
    });
  });

  describe("the form, with an interpreter", () => {
    const chooseInterpreter = () => chooseSelectValue(screen.getByTestId("snippet-form-runs-with"), "script");
    const openNew = async () => {
      fireEvent.click(screen.getByTestId("add-snippet-button"));
      await screen.findByTestId("snippet-form");
    };
    const saves = (cmd: string) => mockInvoke.mock.calls.filter(([name]) => name === cmd).map(([, args]) => args);

    it("keeps the text and tags typed, and has no variables", async () => {
      await renderView([]);
      respond({ add_script: (args) => ({ id: "new", ...(args.input as object) }) });
      await openNew();
      fill("snippet-form-name", "disk");
      fill("snippet-form-command", "echo {{x}}");
      expect(screen.getByTestId("snippet-form-variables")).toBeInTheDocument();
      fireEvent.change(screen.getByLabelText("Tags"), { target: { value: "ops" } });
      fireEvent.keyDown(screen.getByLabelText("Tags"), { key: "Enter" });
      chooseInterpreter();
      expect(screen.getByTestId("snippet-form-command")).toHaveValue("echo {{x}}");
      expect(screen.queryByTestId("snippet-form-variables")).not.toBeInTheDocument();
      fireEvent.click(screen.getByRole("button", { name: "bash -s" }));
      fireEvent.submit(screen.getByTestId("snippet-form"));
      await waitFor(() => expect(row("disk")).toBeInTheDocument());
      expect(saves("add_script")).toEqual([
        { input: { name: "disk", platform: "posix", interpreter: "bash -s", body: "echo {{x}}", tags: ["ops"] } },
      ]);
      expect(saves("add_snippet")).toEqual([]);
      expect(row("disk")).toHaveAccessibleName("disk, runs with bash -s, tagged ops");
    });

    it("swaps in PowerShell for Windows and keeps a typed interpreter", async () => {
      await renderView([]);
      await openNew();
      chooseInterpreter();
      const interpreter = screen.getByTestId("snippet-form-interpreter");
      expect(interpreter).toHaveValue("sh -s");
      fireEvent.click(screen.getByTestId("snippet-form-platform-windows"));
      expect(interpreter).toHaveValue("powershell");
      expect(screen.getByLabelText("PowerShell")).toBe(interpreter);
      expect(screen.queryByRole("button", { name: "bash -s" })).not.toBeInTheDocument();
      // Back and forth: a preset follows the platform, a typed command stays.
      fireEvent.click(screen.getByTestId("snippet-form-platform-posix"));
      expect(interpreter).toHaveValue("sh -s");
      fill("snippet-form-interpreter", "sudo sh -s");
      fireEvent.click(screen.getByTestId("snippet-form-platform-windows"));
      expect(interpreter).toHaveValue("sudo sh -s");
    });

    it("shows what the backend would refuse under its field and saves nothing", async () => {
      await renderView([disk], [clean]);
      await openNew();
      chooseInterpreter();
      fireEvent.click(screen.getByTestId("snippet-form-submit"));
      expect(await screen.findByText("Code is required")).toHaveAttribute("id", "snippet-command-error");
      // Taken in the other list: they are all snippets here.
      fill("snippet-form-name", " disk ");
      fireEvent.click(screen.getByTestId("snippet-form-platform-windows"));
      fill("snippet-form-interpreter", "C:\\Program Files\\pwsh.exe");
      fill("snippet-form-command", "x".repeat(256 * 1024 + 1));
      fireEvent.submit(screen.getByTestId("snippet-form"));
      expect(await screen.findByText('A snippet named "disk" already exists')).toBeInTheDocument();
      expect(screen.getByText("PowerShell must be a program name or a path without spaces")).toHaveAttribute(
        "id",
        "snippet-interpreter-error",
      );
      expect(screen.getByText("Code must be 256 KiB or smaller")).toBeInTheDocument();
      expect(saves("add_script")).toEqual([]);
      // A preset is a way to fix it: the error goes with the value it was about.
      fireEvent.click(screen.getByRole("button", { name: "pwsh" }));
      expect(screen.queryByText(/PowerShell must be/)).toBeNull();
    });

    it("edits one whose name a snippet already had, and does not offer to change what reads it", async () => {
      await renderView([{ ...disk, name: "clean" }], [{ ...clean, tags: ["mac"] }]);
      respond({ update_script: (args) => ({ id: args.id, ...(args.input as object) }) });
      fireEvent.doubleClick(screen.getAllByTestId("snippet-row")[1]);
      await screen.findByTestId("snippet-form");
      expect(screen.getByTestId("snippet-form-runs-with")).toBeDisabled();
      expect(screen.getByTestId("snippet-form-interpreter")).toHaveValue("python3 -");
      fill("snippet-form-command", "print(1)");
      fireEvent.submit(screen.getByTestId("snippet-form"));
      await waitFor(() => expect(screen.queryByTestId("snippet-form")).not.toBeInTheDocument());
      expect(saves("update_script")).toEqual([
        { id: "p1", input: { name: "clean", body: "print(1)", platform: "posix", interpreter: "python3 -", tags: ["mac"] } },
      ]);
    });

    it("deletes it from its own list", async () => {
      await renderView([disk], [clean]);
      respond({ delete_script: () => null });
      await chooseFromItemMenu(screen.getByRole("button", { name: "More actions for clean" }), "snippet-row-delete");
      fireEvent.click(await screen.findByTestId("snippet-delete-dialog-confirm"));
      await waitFor(() => expect(row("clean")).toBeNull());
      expect(saves("delete_script")).toEqual([{ id: "p1" }]);
      expect(saves("delete_snippet")).toEqual([]);
    });
  });

  describe("unsaved changes", () => {
    it("closes a clean form at once", async () => {
      await renderView([disk]);
      fireEvent.click(screen.getByTestId("add-snippet-button"));
      await screen.findByTestId("snippet-form");
      fireEvent.click(screen.getByTestId("snippet-form-cancel"));
      expect(screen.queryByTestId("snippet-form")).not.toBeInTheDocument();
    });

    it("asks before discarding, and keeps the edit on Cancel", async () => {
      await renderView([disk]);
      fireEvent.click(screen.getByTestId("add-snippet-button"));
      await screen.findByTestId("snippet-form");
      fill("snippet-form-name", "draft");
      fireEvent.click(screen.getByTestId("snippet-form-cancel"));
      fireEvent.click(await screen.findByTestId("snippet-discard-cancel"));
      expect(screen.getByTestId("snippet-form-name")).toHaveValue("draft");
      fireEvent.click(screen.getByTestId("snippet-form-cancel"));
      fireEvent.click(await screen.findByTestId("snippet-discard-confirm"));
      await waitFor(() => expect(screen.queryByTestId("snippet-form")).not.toBeInTheDocument());
    });

    it("counts a changed tag list as unsaved", async () => {
      await renderView([tail]);
      await chooseFromItemMenu(screen.getByRole("button", { name: "More actions for tail" }), "snippet-row-edit");
      await screen.findByTestId("snippet-form");
      fireEvent.click(screen.getByRole("button", { name: "Remove tag logs" }));
      fireEvent.click(screen.getByTestId("snippet-form-cancel"));
      expect(await screen.findByTestId("snippet-discard")).toBeInTheDocument();
    });

    it("asks before another row replaces a dirty form", async () => {
      await renderView([tail, disk]);
      await chooseFromItemMenu(screen.getByRole("button", { name: "More actions for tail" }), "snippet-row-edit");
      await screen.findByTestId("snippet-form");
      fill("snippet-form-name", "changed");
      await chooseFromItemMenu(screen.getByRole("button", { name: "More actions for disk" }), "snippet-row-edit");
      fireEvent.click(await screen.findByTestId("snippet-discard-confirm"));
      await waitFor(() => expect(screen.getByTestId("snippet-form-name")).toHaveValue("disk"));
    });

    it("asks before leaving the view with a dirty form", async () => {
      await renderView([disk]);
      fireEvent.click(screen.getByTestId("add-snippet-button"));
      await screen.findByTestId("snippet-form");
      fill("snippet-form-name", "draft");
      act(() => useViewStore.getState().setView("connections"));
      expect(useViewStore.getState().view).toBe("snippets");
      fireEvent.click(await screen.findByTestId("snippet-discard-confirm"));
      await waitFor(() => expect(useViewStore.getState().view).toBe("connections"));
    });
  });

  describe("deleting", () => {
    it("goes through a confirmation", async () => {
      await renderView([tail, disk]);
      respond({ delete_snippet: () => undefined });
      await chooseFromItemMenu(screen.getByRole("button", { name: "More actions for tail" }), "snippet-row-delete");
      const dialog = await screen.findByTestId("snippet-delete-dialog");
      expect(dialog).toHaveTextContent("tail");
      expect(mockInvoke.mock.calls.some(([cmd]) => cmd === "delete_snippet")).toBe(false);
      fireEvent.click(screen.getByTestId("snippet-delete-dialog-confirm"));
      await waitFor(() => expect(row("tail")).toBeNull());
      expect(row("disk")).toBeInTheDocument();
      expect(mockInvoke).toHaveBeenCalledWith("delete_snippet", { id: "s1" });
    });

    it("leaves the row alone on cancel", async () => {
      await renderView([tail]);
      await chooseFromItemMenu(screen.getByRole("button", { name: "More actions for tail" }), "snippet-row-delete");
      fireEvent.click(await screen.findByTestId("snippet-delete-dialog-cancel"));
      await waitFor(() =>
        expect(screen.queryByTestId("snippet-delete-dialog")).not.toBeInTheDocument(),
      );
      expect(row("tail")).toBeInTheDocument();
    });

    it("closes the editor of the snippet it deleted", async () => {
      await renderView([tail]);
      respond({ delete_snippet: () => undefined });
      await chooseFromItemMenu(screen.getByRole("button", { name: "More actions for tail" }), "snippet-row-edit");
      await screen.findByTestId("snippet-form");
      await chooseFromItemMenu(screen.getByRole("button", { name: "More actions for tail" }), "snippet-row-delete");
      fireEvent.click(await screen.findByTestId("snippet-delete-dialog-confirm"));
      await waitFor(() => expect(screen.queryByTestId("snippet-form")).not.toBeInTheDocument());
    });

    it("shows a failed delete in the confirmation and keeps the row", async () => {
      await renderView([tail]);
      respond({
        delete_snippet: () => {
          throw "disk full";
        },
      });
      await chooseFromItemMenu(screen.getByRole("button", { name: "More actions for tail" }), "snippet-row-delete");
      fireEvent.click(await screen.findByTestId("snippet-delete-dialog-confirm"));
      expect(await screen.findByTestId("snippet-delete-dialog-error")).toHaveTextContent(
        "disk full",
      );
      expect(row("tail")).toBeInTheDocument();
    });
  });
});
