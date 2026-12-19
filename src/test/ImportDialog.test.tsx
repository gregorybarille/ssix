/**
 * The import panel: a preview before anything is written, rows the user can
 * untick, skips with their reasons, and a confirm that sends only what stays
 * ticked. The mapping itself is tested in `ssh_config/import.rs`.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import { PanelSlot, PanelSlotProvider } from "@/components/ui/panel-slot";
import userEvent from "@testing-library/user-event";
import { ImportDialog } from "@/components/connections/ImportDialog";
import { ImportExportMenu } from "@/components/connections/ConnectionTransfer";
import { ConnectionsView } from "@/components/views/ConnectionsView";
import { invoke } from "@/lib/tauri";
import { pickFile, pickPaths } from "@/lib/dialog";
import { useConnectionsStore } from "@/store/useConnectionsStore";
import { useCredentialsStore } from "@/store/useCredentialsStore";
import { useImportStore } from "@/store/useImportStore";
import { renderInPanel } from "./panel";
import type { AppSettings, ImportItem, ImportPreview, ImportResult } from "@/types";

vi.mock("@/lib/tauri", () => ({ invoke: vi.fn() }));
vi.mock("@/lib/dialog", () => ({ pickFile: vi.fn(), pickPaths: vi.fn() }));

const item = (name: string, overrides: Partial<ImportItem> = {}): ImportItem => ({
  key: `key-${name}`,
  name,
  type: "direct",
  target: `deploy@${name}:22`,
  credentials: [
    {
      role: "Credential",
      name: "deploy@id",
      username: "deploy",
      private_key_path: "/home/u/.ssh/id",
      password: false,
      exists: false,
    },
  ],
  proxy_command: null,
  login_command: null,
  notes: [],
  source: "~/.ssh/config:1",
  preselected: true,
  ...overrides,
});

const PREVIEW: ImportPreview = {
  path: "~/.ssh/config",
  files: ["~/.ssh/config", "~/.ssh/extra"],
  items: [
    item("web"),
    item("jumped", {
      type: "jump_shell",
      target: "app@10.0.0.9:22 through ops@bastion:22",
      credentials: [
        {
          role: "Jump host credential",
          name: "ops (agent)",
          username: "ops",
          private_key_path: null,
          password: false,
          exists: true,
        },
        {
          role: "Target credential",
          name: "deploy@id",
          username: "app",
          private_key_path: "/home/u/.ssh/id",
          password: false,
          exists: false,
        },
      ],
      notes: ["The config sets no User: signs in as me, your login name, as ssh does"],
    }),
    item("proxied", { proxy_command: "nc -X connect %h %p", login_command: "sudo -i" }),
  ],
  skipped: [
    { name: "*", category: "pattern", reason: "Supplies defaults", source: "~/.ssh/config:9" },
    {
      name: "clash",
      category: "name_clash",
      reason: "A connection named 'clash' already exists with another destination",
      source: "~/.ssh/config:5",
    },
    { name: "two", category: "unsupported", reason: "2 hops", source: "~/.ssh/config:6" },
  ],
  notices: [{ message: "Match block skipped", source: "~/.ssh/config:7" }],
  password_import: false,
};

const RESULT: ImportResult = { connections: ["web"], credentials: ["deploy@id"] };

type Handler = (args: unknown) => unknown;

/** Answer each command with `handlers[command]`, recording every call. */
function mockBackend(handlers: Record<string, Handler>) {
  vi.mocked(invoke).mockImplementation(async (command: string, args?: unknown) => {
    const handler = handlers[command];
    if (!handler) throw new Error(`Unexpected command ${command}`);
    return handler(args) as never;
  });
}

function backendWith(preview: ImportPreview = PREVIEW) {
  mockBackend({
    import_ssh_config_preview: () => preview,
    import_ssh_config_apply: () => RESULT,
    get_connections: () => [],
    get_credentials: () => [],
  });
}

const calls = (command: string) =>
  vi.mocked(invoke).mock.calls.filter(([name]) => name === command);

function renderDialog() {
  const onOpenChange = vi.fn();
  renderInPanel(<ImportDialog open onOpenChange={onOpenChange} />);
  return { onOpenChange };
}

const row = (name: string) =>
  screen.getAllByTestId("import-item").find((el) => el.getAttribute("data-name") === name)!;

const checkbox = (name: string) => within(row(name)).getByRole("checkbox");

async function renderLoaded() {
  const rendered = renderDialog();
  await screen.findAllByTestId("import-item");
  return rendered;
}

describe("ImportDialog", () => {
  beforeEach(() => {
    vi.mocked(invoke).mockReset();
    vi.mocked(pickFile).mockReset();
    useImportStore.setState({ preview: null, isLoading: false, isApplying: false, error: null });
    // jsdom's own user agent names the machine the tests run on, and what a full path is follows it.
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Mozilla/5.0 (X11; Linux x86_64)");
  });

  it("reads ~/.ssh/config on opening and writes nothing", async () => {
    backendWith();
    await renderLoaded();
    expect(calls("import_ssh_config_preview")).toEqual([
      ["import_ssh_config_preview", { path: "~/.ssh/config", source: "ssh_config", importPasswords: false }],
    ]);
    expect(calls("import_ssh_config_apply")).toEqual([]);
  });

  it("shows what will be created with its kind, target and credentials", async () => {
    backendWith();
    await renderLoaded();
    const jumped = within(row("jumped"));
    expect(jumped.getByText("Jump host")).toBeInTheDocument();
    expect(jumped.getByText("app@10.0.0.9:22 through ops@bastion:22")).toBeInTheDocument();
    expect(
      jumped.getByText("Jump host credential: ops (agent) (existing), keys from the SSH agent"),
    ).toBeInTheDocument();
    expect(
      jumped.getByText("Target credential: deploy@id (new), /home/u/.ssh/id"),
    ).toBeInTheDocument();
    expect(jumped.getByText(/signs in as me/)).toBeInTheDocument();
    expect(screen.getByTestId("import-files")).toHaveTextContent("~/.ssh/extra");
  });

  it("shows a proxy command in full, since it would run on connect", async () => {
    backendWith();
    await renderLoaded();
    const proxied = within(row("proxied"));
    expect(proxied.getByText(/Runs this local command/)).toBeInTheDocument();
    expect(proxied.getByText("nc -X connect %h %p")).toBeInTheDocument();
  });

  it("shows a login command in full, since it would run on the host", async () => {
    backendWith();
    await renderLoaded();
    const logsIn = within(row("proxied"));
    expect(logsIn.getByText(/Runs this command on the host/)).toBeInTheDocument();
    expect(logsIn.getByText("sudo -i")).toBeInTheDocument();
  });

  it("lists every skip with its reason, name clashes first, and offers no tick for them", async () => {
    backendWith();
    await renderLoaded();
    const skips = screen.getAllByTestId("import-skip");
    expect(skips.map((el) => el.getAttribute("data-name"))).toEqual(["clash", "two", "*"]);
    expect(skips[0]).toHaveTextContent("Name clash");
    expect(skips[0]).toHaveTextContent("already exists with another destination");
    expect(skips[1]).toHaveTextContent("2 hops");
    expect(skips[2]).toHaveTextContent("Supplies defaults");
    for (const skip of skips) {
      expect(within(skip).queryByRole("checkbox")).toBeNull();
    }
    expect(screen.getByTestId("import-notice")).toHaveTextContent("Match block skipped");
  });

  it("lists two skips alike, as Tabby profiles of one name give", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const twin = { name: "web", category: "duplicate" as const, reason: "Taken", source: "~/tabby.yaml:0" };
    backendWith({ ...PREVIEW, skipped: [twin, { ...twin }] });
    await renderLoaded();
    expect(screen.getAllByTestId("import-skip")).toHaveLength(2);
    expect(error.mock.calls.flat().join(" ")).not.toMatch(/same key/);
    error.mockRestore();
  });

  it("starts with every row ticked and imports only what stays ticked", async () => {
    const user = userEvent.setup();
    backendWith();
    await renderLoaded();
    expect(checkbox("web")).toBeChecked();
    expect(checkbox("jumped")).toBeChecked();

    await user.click(checkbox("jumped"));
    const confirm = screen.getByTestId("import-confirm");
    // The button says one word, whatever is ticked: the count is above the list.
    expect(confirm.textContent).toBe("Import");
    expect(screen.getByTestId("import-picked")).toHaveTextContent("2 of 3 ticked");
    // A screen reader still hears it on the button.
    expect(confirm).toHaveAccessibleDescription("2 of 3 ticked");
    await user.click(confirm);

    await screen.findByTestId("import-result");
    expect(calls("import_ssh_config_apply")).toEqual([
      [
        "import_ssh_config_apply",
        { input: { path: "~/.ssh/config", source: "ssh_config", import_passwords: false, keys: ["key-web", "key-proxied"] } },
      ],
    ]);
  });

  it("leaves a row unticked when the backend says so, and lets it be chosen", async () => {
    const user = userEvent.setup();
    backendWith({
      ...PREVIEW,
      items: [
        item("prod"),
        item("prod-alt", {
          preselected: false,
          notes: ["Same destination as 'prod', so it starts unticked."],
        }),
      ],
    });
    await renderLoaded();
    expect(checkbox("prod")).toBeChecked();
    expect(checkbox("prod-alt")).not.toBeChecked();
    expect(within(row("prod-alt")).getByText(/Same destination/)).toBeInTheDocument();
    expect(screen.getByTestId("import-select-all")).toHaveAttribute("aria-checked", "mixed");
    expect(screen.getByTestId("import-picked")).toHaveTextContent("1 of 2 ticked");

    await user.click(checkbox("prod"));
    await user.click(checkbox("prod-alt"));
    await user.click(screen.getByTestId("import-confirm"));

    await screen.findByTestId("import-result");
    expect(calls("import_ssh_config_apply")).toEqual([
      ["import_ssh_config_apply", { input: { path: "~/.ssh/config", source: "ssh_config", import_passwords: false, keys: ["key-prod-alt"] } }],
    ]);
  });

  it("offers nothing by default when every row is held back, but lets each be ticked", async () => {
    const user = userEvent.setup();
    const note = "Part of this config was not applied (see Passed over)";
    backendWith({
      ...PREVIEW,
      items: [
        item("web", { preselected: false, notes: [note] }),
        item("db", { preselected: false, notes: [note] }),
      ],
    });
    await renderLoaded();
    expect(checkbox("web")).not.toBeChecked();
    expect(checkbox("db")).not.toBeChecked();
    expect(within(row("web")).getByText(note)).toBeInTheDocument();
    expect(within(row("db")).getByText(note)).toBeInTheDocument();
    expect(screen.getByTestId("import-select-all")).not.toBeChecked();
    expect(screen.getByTestId("import-confirm")).toBeDisabled();

    await user.click(checkbox("db"));
    await user.click(screen.getByTestId("import-confirm"));
    await screen.findByTestId("import-result");
    expect(calls("import_ssh_config_apply")).toEqual([
      ["import_ssh_config_apply", { input: { path: "~/.ssh/config", source: "ssh_config", import_passwords: false, keys: ["key-db"] } }],
    ]);
  });

  it("keeps what the user ticked when the preview is read again", async () => {
    const user = userEvent.setup();
    backendWith({ ...PREVIEW, items: [item("web"), item("alt", { preselected: false })] });
    await renderLoaded();
    await user.click(checkbox("web"));
    await user.click(checkbox("alt"));

    await user.click(screen.getByTestId("import-load"));
    await waitFor(() => expect(calls("import_ssh_config_preview")).toHaveLength(2));
    await waitFor(() => expect(screen.getByTestId("import-load")).toBeEnabled());
    expect(checkbox("web")).not.toBeChecked();
    expect(checkbox("alt")).toBeChecked();
  });

  it("toggles every row at once", async () => {
    const user = userEvent.setup();
    backendWith();
    await renderLoaded();
    const all = screen.getByTestId("import-select-all");
    expect(all).toBeChecked();

    await user.click(all);
    expect(checkbox("web")).not.toBeChecked();
    expect(screen.getByTestId("import-confirm")).toBeDisabled();

    await user.click(checkbox("web"));
    expect(all).toHaveAttribute("aria-checked", "mixed");
    expect(screen.getByTestId("import-picked")).toHaveTextContent("1 of 3 ticked");
    expect(screen.getByTestId("import-confirm").textContent).toBe("Import");

    await user.click(all);
    expect(checkbox("jumped")).toBeChecked();
  });

  it("after importing, refreshes the lists, reports it and reads the file again", async () => {
    const user = userEvent.setup();
    backendWith();
    await renderLoaded();
    await user.click(screen.getByTestId("import-confirm"));

    const status = await screen.findByTestId("import-result");
    expect(status).toHaveTextContent("Imported 1 connection and 1 credential.");
    expect(status).toHaveAttribute("role", "status");
    expect(calls("get_connections")).toHaveLength(1);
    expect(calls("get_credentials")).toHaveLength(1);
    await waitFor(() => expect(calls("import_ssh_config_preview")).toHaveLength(2));
    expect(screen.getByTestId("import-close")).toHaveTextContent("Done");
  });

  it("closing without confirming sends nothing", async () => {
    const user = userEvent.setup();
    backendWith();
    const { onOpenChange } = await renderLoaded();
    await user.click(screen.getByTestId("import-close"));
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(calls("import_ssh_config_apply")).toEqual([]);
  });

  it("has nothing to confirm when every host was skipped", async () => {
    backendWith({ ...PREVIEW, items: [] });
    renderDialog();
    await screen.findByTestId("import-nothing");
    expect(screen.getByTestId("import-confirm")).toBeDisabled();
    expect(screen.queryByTestId("import-select-all")).toBeNull();
  });

  it("reports a file it cannot read and offers a retry", async () => {
    const user = userEvent.setup();
    mockBackend({
      import_ssh_config_preview: () => {
        throw "~/.ssh/config does not exist";
      },
    });
    renderDialog();
    const banner = await screen.findByTestId("import-load-error");
    expect(banner).toHaveTextContent("~/.ssh/config does not exist");
    expect(screen.getByTestId("import-confirm")).toBeDisabled();

    backendWith();
    await user.click(screen.getByTestId("import-load-error-retry"));
    await screen.findAllByTestId("import-item");
    expect(screen.queryByTestId("import-load-error")).toBeNull();
  });

  it("keeps the panel open when the import is refused and shows the fresh preview", async () => {
    const user = userEvent.setup();
    const changed = { ...PREVIEW, items: [item("web", { key: "key-changed", target: "changed" })] };
    let previews = 0;
    mockBackend({
      import_ssh_config_preview: () => (previews++ === 0 ? PREVIEW : changed),
      import_ssh_config_apply: () => {
        throw "The config changed since this preview.";
      },
    });
    const { onOpenChange } = await renderLoaded();
    await user.click(screen.getByTestId("import-confirm"));

    const banner = await screen.findByTestId("import-apply-error");
    expect(banner).toHaveTextContent("changed since this preview");
    await screen.findByText("changed");
    expect(onOpenChange).not.toHaveBeenCalled();
    expect(screen.queryByTestId("import-result")).toBeNull();
  });

  it("reads another file on request and imports from the one on screen", async () => {
    const user = userEvent.setup();
    const other = { ...PREVIEW, path: "/work/config" };
    mockBackend({
      import_ssh_config_preview: (args) =>
        (args as { path: string }).path === "/work/config" ? other : PREVIEW,
      import_ssh_config_apply: () => RESULT,
      get_connections: () => [],
      get_credentials: () => [],
    });
    await renderLoaded();

    const input = screen.getByTestId("import-path");
    await user.clear(input);
    await user.type(input, "/work/config{Enter}");
    await waitFor(() =>
      expect(calls("import_ssh_config_preview").at(-1)?.[1]).toEqual({ path: "/work/config", source: "ssh_config", importPasswords: false }),
    );
    await waitFor(() => expect(useImportStore.getState().preview?.path).toBe("/work/config"));

    await user.clear(input);
    await user.type(input, "/typed/but/not/read");
    await user.click(screen.getByTestId("import-confirm"));
    await screen.findByTestId("import-result");
    const applied = calls("import_ssh_config_apply")[0][1] as { input: { path: string } };
    expect(applied.input.path).toBe("/work/config");
  });

  it.each(["config", "~", "~bob/.ssh/config"])(
    "refuses the path %s under its field, without asking the backend",
    async (bad) => {
      const user = userEvent.setup();
      backendWith();
      await renderLoaded();
      const before = calls("import_ssh_config_preview").length;
      const input = screen.getByTestId("import-path");
      await user.clear(input);
      await user.type(input, `${bad}{Enter}`);
      expect(input).toHaveAttribute("aria-invalid", "true");
      expect(input).toHaveAccessibleDescription("Enter an absolute path, or one that starts with ~/");
      expect(calls("import_ssh_config_preview")).toHaveLength(before);
      // Typing again takes the error away.
      await user.type(input, "x");
      expect(input).not.toHaveAttribute("aria-invalid");
    },
  );

  it("treats a blank path as the default", async () => {
    const user = userEvent.setup();
    backendWith();
    await renderLoaded();
    await user.clear(screen.getByTestId("import-path"));
    await user.click(screen.getByTestId("import-load"));
    await waitFor(() =>
      expect(calls("import_ssh_config_preview").at(-1)?.[1]).toEqual({ path: null, source: "ssh_config", importPasswords: false }),
    );
  });

  it("reads the file the picker chose", async () => {
    const user = userEvent.setup();
    backendWith();
    vi.mocked(pickFile).mockResolvedValue("/picked/config");
    await renderLoaded();
    await user.click(screen.getByRole("button", { name: /browse/i }));
    await waitFor(() =>
      expect(calls("import_ssh_config_preview").at(-1)?.[1]).toEqual({ path: "/picked/config", source: "ssh_config", importPasswords: false }),
    );
    expect(screen.getByTestId("import-path")).toHaveValue("/picked/config");
  });

  it("drops an answer that comes after the path has moved on", async () => {
    const user = userEvent.setup();
    let answerFirst: (preview: ImportPreview) => void = () => {};
    let previews = 0;
    mockBackend({
      import_ssh_config_preview: () =>
        previews++ === 0
          ? new Promise((resolve) => {
              answerFirst = resolve;
            })
          : { ...PREVIEW, items: [item("latest")] },
    });
    vi.mocked(pickFile).mockResolvedValue("/picked/config");
    renderDialog();
    await waitFor(() => expect(previews).toBe(1));
    // Read file is disabled while loading; the picker is not.
    await user.click(screen.getByRole("button", { name: /browse/i }));
    await screen.findByText("latest");

    answerFirst({ ...PREVIEW, items: [item("stale")] });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(screen.queryByText("stale")).toBeNull();
    expect(screen.getByText("latest")).toBeInTheDocument();
  });

  /** A preview on screen, then two reads in flight: the older one answers first. */
  async function overlappingReads() {
    const user = userEvent.setup();
    const answers: {
      resolve: (preview: ImportPreview) => void;
      reject: (reason: unknown) => void;
    }[] = [];
    let previews = 0;
    mockBackend({
      import_ssh_config_preview: () =>
        previews++ === 0
          ? PREVIEW
          : new Promise((resolve, reject) => {
              answers.push({ resolve, reject });
            }),
    });
    vi.mocked(pickFile).mockResolvedValue("/picked/config");
    await renderLoaded();
    await waitFor(() => expect(screen.getByTestId("import-confirm")).toBeEnabled());

    // Read file is disabled while loading; the picker is not.
    await user.click(screen.getByTestId("import-load"));
    await user.click(screen.getByRole("button", { name: /browse/i }));
    await waitFor(() => expect(answers).toHaveLength(2));
    return { older: answers[0], newer: answers[1] };
  }

  const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

  it("stays busy until the latest read answers, so the older preview cannot be applied", async () => {
    const { older, newer } = await overlappingReads();

    older.resolve({ ...PREVIEW, items: [item("older")] });
    await settle();
    expect(useImportStore.getState().isLoading).toBe(true);
    expect(screen.getByTestId("import-confirm")).toBeDisabled();
    expect(screen.getByTestId("import-load")).toBeDisabled();
    expect(screen.queryByText("older")).toBeNull();

    newer.resolve({ ...PREVIEW, items: [item("newer")] });
    await screen.findByText("newer");
    expect(useImportStore.getState().isLoading).toBe(false);
    expect(screen.getByTestId("import-confirm")).toBeEnabled();
  });

  it("ignores a failure of a read the user has moved on from", async () => {
    const { older, newer } = await overlappingReads();

    older.reject("the older file went away");
    await settle();
    expect(useImportStore.getState().isLoading).toBe(true);
    expect(screen.queryByTestId("import-load-error")).toBeNull();
    expect(screen.getByTestId("import-confirm")).toBeDisabled();

    newer.resolve({ ...PREVIEW, items: [item("newer")] });
    await screen.findByText("newer");
    expect(screen.queryByTestId("import-load-error")).toBeNull();
  });

  it("reports a failure of the latest read and ends the busy state", async () => {
    const { older, newer } = await overlappingReads();

    newer.reject("the newer file went away");
    expect(await screen.findByTestId("import-load-error")).toHaveTextContent("went away");
    expect(useImportStore.getState().isLoading).toBe(false);
    expect(useImportStore.getState().preview).toBeNull();

    // The older read coming back afterwards changes nothing.
    older.resolve({ ...PREVIEW, items: [item("older")] });
    await settle();
    expect(useImportStore.getState().preview).toBeNull();
    expect(screen.getByTestId("import-load-error")).toBeInTheDocument();
  });

  /** An import that answers when the test says so. */
  function importThatWaits() {
    const answer: {
      resolve: (result: ImportResult) => void;
      reject: (reason: unknown) => void;
    } = { resolve: () => {}, reject: () => {} };
    mockBackend({
      import_ssh_config_preview: () => PREVIEW,
      import_ssh_config_apply: () =>
        new Promise((resolve, reject) => {
          answer.resolve = resolve as (result: ImportResult) => void;
          answer.reject = reject;
        }),
      get_connections: () => [],
      get_credentials: () => [],
    });
    return answer;
  }

  function Panel({ open }: { open: boolean }) {
    return (
      <PanelSlotProvider>
        <ImportDialog open={open} onOpenChange={vi.fn()} />
        <PanelSlot />
      </PanelSlotProvider>
    );
  }

  /** The panel with an import under way, and a way to close and reopen it. */
  async function panelMidImport() {
    const user = userEvent.setup();
    const answer = importThatWaits();
    const { rerender } = render(<Panel open />);
    await screen.findAllByTestId("import-item");
    await waitFor(() => expect(screen.getByTestId("import-confirm")).toBeEnabled());
    await user.click(screen.getByTestId("import-confirm"));
    await waitFor(() => expect(calls("import_ssh_config_apply")).toHaveLength(1));
    return {
      answer,
      close: async () => {
        rerender(<Panel open={false} />);
        await waitFor(() => expect(screen.queryByTestId("import-dialog")).toBeNull());
      },
      reopen: async () => {
        rerender(<Panel open />);
        await screen.findAllByTestId("import-item");
      },
    };
  }

  const importDone = () =>
    waitFor(() => expect(useImportStore.getState().isApplying).toBe(false));

  it("offers no way to cancel an import under way", async () => {
    const user = userEvent.setup();
    const answer = importThatWaits();
    const { onOpenChange } = await renderLoaded();
    await waitFor(() => expect(screen.getByTestId("import-confirm")).toBeEnabled());
    await user.click(screen.getByTestId("import-confirm"));

    await waitFor(() => expect(screen.getByTestId("import-close")).toBeDisabled());
    expect(screen.getByTestId("import-confirm")).toBeDisabled();
    expect(screen.getByTestId("import-confirm")).toHaveTextContent("Importing…");
    expect(screen.getByTestId("import-load")).toBeDisabled();
    expect(screen.getByRole("button", { name: /browse/i })).toBeDisabled();
    await user.keyboard("{Escape}");
    expect(onOpenChange).not.toHaveBeenCalled();

    answer.resolve(RESULT);
    await screen.findByTestId("import-result");
    await waitFor(() => expect(screen.getByTestId("import-close")).toBeEnabled());
    await user.click(screen.getByTestId("import-close"));
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("does not refill the store when an import ends after the panel closed", async () => {
    const { answer, close } = await panelMidImport();
    await close();
    const reads = calls("import_ssh_config_preview").length;

    answer.resolve(RESULT);
    await importDone();
    await settle();
    expect(calls("import_ssh_config_preview")).toHaveLength(reads);
    expect(useImportStore.getState().preview).toBeNull();
    // What was stored is still real, so the lists catch up all the same.
    expect(calls("get_connections")).toHaveLength(1);
    expect(calls("get_credentials")).toHaveLength(1);
  });

  it("keeps a late result out of a panel opened since", async () => {
    const { answer, close, reopen } = await panelMidImport();
    await close();
    await reopen();
    // It is still running, so the new panel must not start another.
    expect(screen.getByTestId("import-confirm")).toBeDisabled();
    const reads = calls("import_ssh_config_preview").length;

    answer.resolve(RESULT);
    await importDone();
    await settle();
    expect(screen.queryByTestId("import-result")).toBeNull();
    expect(screen.getByTestId("import-close")).toHaveTextContent("Cancel");
    expect(calls("import_ssh_config_preview")).toHaveLength(reads);
    expect(screen.getByTestId("import-confirm")).toBeEnabled();
  });

  it("keeps a late failure out of a panel opened since", async () => {
    const { answer, close, reopen } = await panelMidImport();
    await close();
    await reopen();
    const reads = calls("import_ssh_config_preview").length;

    answer.reject("The config changed since this preview.");
    await importDone();
    await settle();
    expect(screen.queryByTestId("import-apply-error")).toBeNull();
    expect(calls("import_ssh_config_preview")).toHaveLength(reads);
  });

  it("describes itself for assistive technology", async () => {
    backendWith();
    await renderLoaded();
    const dialog = screen.getByRole("dialog");
    const describedBy = dialog.getAttribute("aria-describedby");
    expect(document.getElementById(describedBy!)).toHaveTextContent("Nothing is saved until");
    expect(screen.getByRole("button", { name: /browse/i })).toHaveAccessibleName();
    for (const checkboxEl of screen.getAllByRole("checkbox")) {
      expect(checkboxEl).toHaveAccessibleName();
    }
  });

  it("opens in the side panel", async () => {
    backendWith();
    const { slot } = renderInPanel(<ImportDialog open onOpenChange={vi.fn()} />);
    await screen.findAllByTestId("import-item");
    expect(slot()).toContainElement(screen.getByTestId("import-dialog"));
  });

  it("starts over each time it opens and forgets the preview when it closes", async () => {
    const user = userEvent.setup();
    backendWith();
    render(<ImportExportMenu />);
    expect(screen.queryByTestId("import-dialog")).toBeNull();
    expect(calls("import_ssh_config_preview")).toEqual([]);

    await user.click(screen.getByTestId("import-config-button"));
    await user.click(await screen.findByTestId("import-menu-ssh-config"));
    await screen.findAllByTestId("import-item");
    await user.click(checkbox("web"));
    await user.clear(screen.getByTestId("import-path"));
    await user.type(screen.getByTestId("import-path"), "/other");

    await user.click(screen.getByTestId("import-close"));
    await waitFor(() => expect(screen.queryByTestId("import-dialog")).toBeNull());
    expect(useImportStore.getState().preview).toBeNull();

    await user.click(screen.getByTestId("import-config-button"));
    await user.click(await screen.findByTestId("import-menu-ssh-config"));
    await screen.findAllByTestId("import-item");
    expect(checkbox("web")).toBeChecked();
    expect(screen.getByTestId("import-path")).toHaveValue("~/.ssh/config");
  });

  it("is reached from the Connections header", async () => {
    const user = userEvent.setup();
    backendWith();
    useConnectionsStore.setState({ connections: [], error: null, isLoading: false });
    useCredentialsStore.setState({ credentials: [], error: null, isLoading: false });
    render(
      <ConnectionsView
        connections={[]}
        credentials={[]}
        settings={{ connection_layout: "list" } as AppSettings}
        onLayoutChange={vi.fn()}
        onItemSizeChange={vi.fn()}
        onShowAddressesChange={vi.fn()}
        onSubmit={vi.fn()}
        onCloneSubmit={vi.fn()}
        onDiscardCredential={vi.fn()}
        onCreateCredential={vi.fn()}
        onDelete={vi.fn()}
        onConnect={vi.fn()}
      />,
    );
    await user.click(screen.getByTestId("import-config-button"));
    await user.click(await screen.findByTestId("import-menu-ssh-config"));
    expect(await screen.findByTestId("import-dialog")).toBeInTheDocument();
  });

  describe("another program", () => {
    const MOBA: ImportPreview = {
      ...PREVIEW,
      path: "C:\\Users\\me\\AppData\\Roaming\\MobaXterm\\MobaXterm.ini",
      files: ["MobaXterm.ini"],
      items: [item("moba-web", { source: "MobaXterm.ini:7" })],
      skipped: [],
      notices: [],
    };

    function backendFor(usual: string | null, previews: Partial<Record<string, ImportPreview>>) {
      mockBackend({
        import_ssh_config_preview: (args) =>
          previews[(args as { source: string }).source] ?? PREVIEW,
        import_ssh_config_apply: () => RESULT,
        import_default_path: () => usual,
        get_connections: () => [],
        get_credentials: () => [],
      });
    }

    it("offers every program, with the OpenSSH config chosen", async () => {
      backendWith();
      await renderLoaded();
      const group = screen.getByRole("radiogroup", { name: "Import from" });
      const names = within(group)
        .getAllByRole("radio")
        .map((radio) => radio.textContent);
      expect(names).toEqual([
        "OpenSSH config",
        "MobaXterm",
        "mRemoteNG",
        "PuTTY",
        "KiTTY",
        "WinSCP",
        "SecureCRT",
        "Remmina",
        "Tabby",
        "Xshell",
      ]);
      expect(screen.getByTestId("import-source-ssh_config")).toBeChecked();
    });

    it("prefills the usual file of the program chosen and reads it", async () => {
      const user = userEvent.setup();
      backendFor(MOBA.path, { mobaxterm: MOBA });
      await renderLoaded();
      await user.click(screen.getByTestId("import-source-mobaxterm"));
      await waitFor(() => expect(screen.getByTestId("import-path")).toHaveValue(MOBA.path));
      expect(calls("import_default_path")).toEqual([
        ["import_default_path", { source: "mobaxterm" }],
      ]);
      await waitFor(() =>
        expect(calls("import_ssh_config_preview").at(-1)?.[1]).toEqual({
          path: MOBA.path,
          source: "mobaxterm",
          importPasswords: false,
        }),
      );
      expect(await screen.findByText("moba-web")).toBeInTheDocument();
      expect(screen.queryByTestId("import-passwords")).not.toBeInTheDocument();
      await user.click(screen.getByTestId("import-confirm"));
      expect(calls("import_ssh_config_apply")).toEqual([
        [
          "import_ssh_config_apply",
          {
            input: {
              path: MOBA.path,
              source: "mobaxterm",
              import_passwords: false,
              keys: ["key-moba-web"],
            },
          },
        ],
      ]);
    });

    it("asks for the file when the program keeps none in its usual place", async () => {
      const user = userEvent.setup();
      backendFor(null, {});
      await renderLoaded();
      const reads = calls("import_ssh_config_preview").length;
      await user.click(screen.getByTestId("import-source-xshell"));
      await waitFor(() => expect(screen.getByTestId("import-path")).toHaveValue(""));
      expect(screen.queryByTestId("import-item")).not.toBeInTheDocument();
      expect(calls("import_ssh_config_preview")).toHaveLength(reads);
      await user.click(screen.getByTestId("import-load"));
      expect(screen.getByTestId("import-path")).toHaveAccessibleDescription(
        "Choose the file or folder to read",
      );
      expect(calls("import_ssh_config_preview")).toHaveLength(reads);
    });

    it("keeps a path typed while the usual one is still being looked for", async () => {
      const user = userEvent.setup();
      let answer: (path: string | null) => void = () => {};
      mockBackend({
        import_ssh_config_preview: () => PREVIEW,
        import_default_path: () => new Promise((resolve) => (answer = resolve)),
        get_connections: () => [],
        get_credentials: () => [],
      });
      await renderLoaded();
      await user.click(screen.getByTestId("import-source-remmina"));
      await waitFor(() => expect(calls("import_default_path")).toHaveLength(1));
      await user.clear(screen.getByTestId("import-path"));
      await user.type(screen.getByTestId("import-path"), "/mine");
      answer("~/.local/share/remmina");
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(screen.getByTestId("import-path")).toHaveValue("/mine");
    });

    it("picks a folder for a program that keeps one file per session", async () => {
      const user = userEvent.setup();
      backendFor(null, {});
      vi.mocked(pickPaths).mockResolvedValue(["/home/me/Sessions"]);
      await renderLoaded();
      await user.click(screen.getByTestId("import-source-securecrt"));
      await user.click(screen.getByRole("button", { name: "Browse for a SecureCRT folder" }));
      expect(vi.mocked(pickPaths)).toHaveBeenCalledWith(
        expect.objectContaining({ directory: true }),
      );
      await waitFor(() =>
        expect(calls("import_ssh_config_preview").at(-1)?.[1]).toEqual({
          path: "/home/me/Sessions",
          source: "securecrt",
          importPasswords: false,
        }),
      );
    });

    it("refuses a registry key off Windows, under the field", async () => {
      const user = userEvent.setup();
      backendFor(null, {});
      await renderLoaded();
      await user.click(screen.getByTestId("import-source-putty"));
      const reads = calls("import_ssh_config_preview").length;
      await user.type(
        screen.getByTestId("import-path"),
        "HKCU\\Software\\SimonTatham\\PuTTY\\Sessions",
      );
      await user.click(screen.getByTestId("import-load"));
      expect(screen.getByTestId("import-path")).toHaveAccessibleDescription(
        "The registry is read on Windows only: export the key with regedit and choose the .reg file",
      );
      expect(calls("import_ssh_config_preview")).toHaveLength(reads);
    });

    it("takes a program's registry key as it is, on Windows", async () => {
      vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Mozilla/5.0 (Windows NT 10.0)");
      const user = userEvent.setup();
      backendFor(null, {});
      await renderLoaded();
      await user.click(screen.getByTestId("import-source-putty"));
      const input = screen.getByTestId("import-path");
      await user.type(input, "HKCU\\Software\\SimonTatham\\PuTTY\\Sessions");
      await user.click(screen.getByTestId("import-load"));
      await waitFor(() =>
        expect(calls("import_ssh_config_preview").at(-1)?.[1]).toEqual({
          path: "HKCU\\Software\\SimonTatham\\PuTTY\\Sessions",
          source: "putty",
          importPasswords: false,
        }),
      );
    });

    it("names the key it reads when another program's is typed, under the field", async () => {
      const user = userEvent.setup();
      backendFor(null, {});
      await renderLoaded();
      await user.click(screen.getByTestId("import-source-putty"));
      const reads = calls("import_ssh_config_preview").length;
      await user.type(
        screen.getByTestId("import-path"),
        "HKEY_CURRENT_USER\\Software\\9bis.com\\KiTTY\\Sessions",
      );
      await user.click(screen.getByTestId("import-load"));
      expect(screen.getByTestId("import-path")).toHaveAccessibleDescription(
        "SSIX reads only HKCU\\Software\\SimonTatham\\PuTTY\\Sessions from the registry for this program",
      );
      await user.click(screen.getByTestId("import-source-mremoteng"));
      await user.type(screen.getByTestId("import-path"), "HKCU\\Software\\mRemoteNG");
      await user.click(screen.getByTestId("import-load"));
      expect(screen.getByTestId("import-path")).toHaveAccessibleDescription(
        "SSIX reads nothing from the registry for this program: choose its file",
      );
      expect(calls("import_ssh_config_preview")).toHaveLength(reads);
    });

    it("takes HKEY_CURRENT_USER for HKCU, on Windows", async () => {
      vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Mozilla/5.0 (Windows NT 10.0)");
      const user = userEvent.setup();
      backendFor(null, {});
      await renderLoaded();
      await user.click(screen.getByTestId("import-source-putty"));
      const path = "HKEY_CURRENT_USER\\Software\\SimonTatham\\PuTTY\\Sessions";
      await user.type(screen.getByTestId("import-path"), path);
      await user.click(screen.getByTestId("import-load"));
      await waitFor(() =>
        expect(calls("import_ssh_config_preview").at(-1)?.[1]).toEqual({
          path,
          source: "putty",
          importPasswords: false,
        }),
      );
    });

    it("offers mRemoteNG passwords unticked, and reads the file again with them", async () => {
      const user = userEvent.setup();
      const path = "/home/me/confCons.xml";
      const withoutPasswords = {
        ...MOBA,
        path,
        items: [item("nrg-web")],
        password_import: true,
      };
      const withPasswords = {
        ...withoutPasswords,
        items: [
          item("nrg-web", {
            key: "key-nrg-web-password",
            credentials: [
              {
                role: "Credential",
                name: "This connection's password",
                username: "deploy",
                private_key_path: null,
                password: true,
                exists: false,
              },
            ],
          }),
        ],
      };
      mockBackend({
        import_ssh_config_preview: (args) =>
          (args as { importPasswords: boolean }).importPasswords ? withPasswords : withoutPasswords,
        import_ssh_config_apply: () => RESULT,
        import_default_path: () => path,
        get_connections: () => [],
        get_credentials: () => [],
      });
      await renderLoaded();
      await user.click(screen.getByTestId("import-source-mremoteng"));
      const passwords = await screen.findByTestId("import-passwords");
      expect(passwords).not.toBeChecked();
      await user.click(passwords);
      await waitFor(() =>
        expect(calls("import_ssh_config_preview").at(-1)?.[1]).toEqual({
          path,
          source: "mremoteng",
          importPasswords: true,
        }),
      );
      expect(
        await screen.findByText(
          "Credential: deploy, with the password from the file, for this connection only",
        ),
      ).toBeInTheDocument();
      await user.click(screen.getByTestId("import-confirm"));
      expect(calls("import_ssh_config_apply").at(-1)?.[1]).toEqual({
        input: {
          path,
          source: "mremoteng",
          import_passwords: true,
          keys: ["key-nrg-web-password"],
        },
      });
    });
  });
});
