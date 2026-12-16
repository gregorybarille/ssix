import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ExportConnectionsDialog, ImportConnectionsDialog } from "@/components/connections/ConnectionTransfer";
import { invoke } from "@/lib/tauri";
import { useConnectionsStore } from "@/store/useConnectionsStore";
import { useCredentialsStore } from "@/store/useCredentialsStore";
import { useSettingsStore } from "@/store/useSettingsStore";
import type { Connection, ConnectionsImportPreview } from "@/types";
import { chooseSelectValue } from "./radixSelect";

vi.mock("@/lib/tauri", () => ({ invoke: vi.fn() }));
const invokeMock = vi.mocked(invoke);
const calls = (command: string) => invokeMock.mock.calls.filter(([name]) => name === command);

const conn = (id: string, name: string): Connection =>
  ({ id, name, host: `${name}.example`, port: 22, type: "direct", credential_id: "c1", tags: [] }) as Connection;

beforeEach(() => {
  invokeMock.mockReset();
  useConnectionsStore.setState({ connections: [conn("a", "web"), conn("b", "db")], error: null, isLoading: false });
  useCredentialsStore.setState({
    credentials: [{ id: "c1", name: "deploy", username: "root", type: "password", password: "" }] as never,
    error: null,
    isLoading: false,
  });
});

describe("Export connections", () => {
  it("exports what is left ticked, with the options chosen, and copies the JSON", async () => {
    // No ClipboardItem in jsdom: the text is written once it is there.
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    invokeMock.mockResolvedValue('{"format":"ssix-connections"}');
    render(<ExportConnectionsDialog open onOpenChange={vi.fn()} />);
    const list = screen.getByTestId("export-connections-list");
    expect(within(list).getAllByRole("checkbox")).toHaveLength(2);
    fireEvent.click(screen.getByLabelText(/^db/));
    fireEvent.click(screen.getByTestId("export-folders"));
    fireEvent.click(screen.getByTestId("export-copy"));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith('{"format":"ssix-connections"}'));
    expect(calls("export_connections")[0][1]).toEqual({ input: { ids: ["a"], tags: true, folders: false } });
    expect(screen.getByTestId("export-result")).toHaveTextContent("Copied 1 connection as JSON.");
  });
});

const preview: ConnectionsImportPreview = {
  connections: [
    { index: 0, name: "web", type: "direct", address: "web.example:22", tags: [], needs_credential: false, matches: { id: "a", name: "web", by: "name" }, warnings: [] },
    { index: 1, name: "new", type: "direct", address: "new.example:22", tags: ["prod"], needs_credential: false, matches: null, warnings: [] },
    { index: 2, name: "db", type: "jump_shell", address: "bastion:22", tags: [], needs_credential: true, matches: null, warnings: [] },
  ],
};

describe("Import connections", () => {
  beforeEach(() => {
    invokeMock.mockImplementation(async (command: string) => {
      if (command === "import_connections_preview") return preview;
      if (command === "import_connections_apply") return { added: 2, replaced: 0, skipped: [], tag_colors: 0 };
      if (command === "get_connections") return [];
      return undefined;
    });
  });

  async function read() {
    render(<ImportConnectionsDialog open onOpenChange={vi.fn()} />);
    fireEvent.change(screen.getByTestId("import-connections-text"), { target: { value: "{}" } });
    fireEvent.click(screen.getByTestId("import-connections-read"));
    await screen.findByTestId("import-connections-list");
  }

  it("starts a match on Skip and a new one on Import, and a jump host waits for a credential", async () => {
    await read();
    expect(screen.getByTestId("import-connections-action-0")).toHaveTextContent("Skip");
    expect(screen.getByTestId("import-connections-action-1")).toHaveTextContent("Import");
    expect(screen.getByText("Needs a credential picked above.")).toBeInTheDocument();
    expect(screen.getByTestId("import-connections-confirm")).toBeDisabled();
    expect(screen.getByTestId("import-connections-count")).toHaveTextContent(/^2 of \d+ to import$/);
  });

  it("imports with the credential picked and the choices made", async () => {
    const user = userEvent.setup();
    await read();
    chooseSelectValue(screen.getByTestId("import-connections-credential"), "c1");
    chooseSelectValue(screen.getByTestId("import-connections-action-0"), "copy");
    await user.click(screen.getByTestId("import-connections-confirm"));
    await waitFor(() => expect(calls("import_connections_apply")).toHaveLength(1));
    expect(calls("import_connections_apply")[0][1]).toEqual({
      input: {
        text: "{}",
        choices: [
          { index: 0, action: "copy" },
          { index: 1, action: "add" },
          { index: 2, action: "add" },
        ],
        tags: true,
        folders: true,
        credential_id: "c1",
      },
    });
    expect(await screen.findByTestId("import-connections-result")).toHaveTextContent("2 imported, 0 replaced.");
  });

  it("says how many tag colours came with the import, and reloads the settings that hold them", async () => {
    const user = userEvent.setup();
    invokeMock.mockImplementation(async (command: string) => {
      if (command === "import_connections_preview") return preview;
      if (command === "import_connections_apply") return { added: 1, replaced: 0, skipped: [], tag_colors: 2 };
      if (command === "get_connections") return [];
      if (command === "get_settings") return useSettingsStore.getState().settings;
      return undefined;
    });
    await read();
    chooseSelectValue(screen.getByTestId("import-connections-action-2"), "skip");
    await user.click(screen.getByTestId("import-connections-confirm"));
    expect(await screen.findByTestId("import-connections-result")).toHaveTextContent(
      "1 imported, 0 replaced, 2 tag colors added.",
    );
    await waitFor(() => expect(calls("get_settings")).toHaveLength(1));
  });

  it("offers Replace only where something here matches", async () => {
    await read();
    const values = (index: number) =>
      [...(screen.getByTestId(`import-connections-action-${index}`).parentElement?.querySelectorAll("option") ?? [])].map(
        (option) => option.value,
      );
    expect(values(0)).toContain("replace");
    expect(values(1)).not.toContain("replace");
  });

  it("starts a connection that runs a command here on Skip, and says what it runs", async () => {
    invokeMock.mockImplementation(async (command: string) =>
      command === "import_connections_preview"
        ? {
            connections: [
              { ...preview.connections[1], warnings: ["Runs a proxy command on this computer: nc %h %p"] },
            ],
          }
        : undefined,
    );
    await read();
    expect(screen.getByTestId("import-connections-action-1")).toHaveTextContent("Skip");
    expect(screen.getByTestId("import-connections-warning")).toHaveTextContent("nc %h %p");
  });

  it("imports what was read, and refuses once the JSON was edited since", async () => {
    await read();
    fireEvent.change(screen.getByTestId("import-connections-text"), { target: { value: "{ }" } });
    expect(screen.getByTestId("import-connections-stale")).toBeInTheDocument();
    expect(screen.getByTestId("import-connections-confirm")).toBeDisabled();
  });

  it("a replaced jump host needs no credential picked", async () => {
    invokeMock.mockImplementation(async (command: string) =>
      command === "import_connections_preview"
        ? { connections: [{ ...preview.connections[2], matches: { id: "b", name: "db", by: "name" } }] }
        : undefined,
    );
    await read();
    chooseSelectValue(screen.getByTestId("import-connections-action-2"), "replace");
    expect(screen.queryByText("Needs a credential picked above.")).toBeNull();
    expect(screen.getByTestId("import-connections-confirm")).toBeEnabled();
  });
});
