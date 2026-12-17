import { beforeEach, describe, expect, it, vi } from "vitest";
import { useState } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { CommandField } from "@/components/scripts/CommandField";
import { SuggestInput } from "@/components/common/SuggestInput";
import { ConnectionForm } from "@/components/connections/ConnectionForm";
import { CredentialForm } from "@/components/credentials/CredentialForm";
import { invoke } from "@/lib/tauri";
import { useConnectionsStore } from "@/store/useConnectionsStore";
import { useCredentialsStore } from "@/store/useCredentialsStore";
import { useRunHistoryStore } from "@/store/useRunHistoryStore";
import { useSnippetsStore } from "@/store/useSnippetsStore";
import type { Connection, RunRecord } from "@/types";

vi.mock("@/lib/tauri", () => ({ invoke: vi.fn() }));

const offered = (testId: string) => screen.queryAllByTestId(testId).map((o) => o.getAttribute("data-name"));
const type = (field: HTMLElement, value: string) => fireEvent.change(field, { target: { value } });

const ran = (id: string, command: string, extra: Partial<RunRecord> = {}): RunRecord => ({
  id,
  saved_at: 1,
  command,
  platform: "posix",
  terminal: false,
  hosts: [],
  ...extra,
});

beforeEach(() => {
  useRunHistoryStore.setState({ runs: [] });
  useSnippetsStore.setState({ snippets: [] });
  useCredentialsStore.setState({ credentials: [] });
  useConnectionsStore.setState({ connections: [] });
});

describe("the command to run", () => {
  const picked = vi.fn();
  function Field({ initial = "" }: { initial?: string }) {
    const [value, setValue] = useState(initial);
    return (
      <CommandField
        aria-label="Command"
        value={value}
        onChange={setValue}
        onPick={(command, platform) => {
          setValue(command);
          picked(command, platform);
        }}
      />
    );
  }
  const field = () => screen.getByLabelText("Command");
  const show = async (initial?: string) => {
    render(<Field initial={initial} />);
    await vi.waitFor(() => expect(useRunHistoryStore.getState().runs).not.toEqual([]));
  };

  beforeEach(() => {
    picked.mockReset();
    useSnippetsStore.setState({ snippets: [
        { id: "s1", name: "disk", command: "df -h", tags: [] },
        { id: "s2", name: "disk of", command: "df -h {{path}}", tags: [] },
      ] });
    vi.mocked(invoke).mockImplementation(async (cmd) =>
      cmd === "get_runs"
        ? [
            ran("1", "df -i"),
            ran("2", "df -i"),
            ran("3", "df -h {{path}}", { snippet_id: "s2", name: "disk of" }),
            ran("7", `df ${"x".repeat(197)}`),
            ran("4", "print('df')", { interpreter: "python3" }),
            ran("5", "df\nls"),
            ran("6", "uptime", { platform: "windows" }),
          ]
        : [],
    );
  });

  it("suggests each command run before once, then the snippets, by name too", async () => {
    await show();
    expect(offered("command-suggestion")).toEqual([]);
    type(field(), "df");
    expect(offered("command-suggestion")).toEqual(["df -i", "df -h"]);
    type(field(), "disk");
    expect(offered("command-suggestion")).toEqual(["df -h"]);
    type(field(), "");
    expect(offered("command-suggestion")).toEqual([]);
  });

  it("takes a command with what read it, and a snippet as text", async () => {
    await show();
    type(field(), "upt");
    fireEvent.click(screen.getByTestId("command-suggestion"));
    expect(field()).toHaveValue("uptime");
    expect(picked).toHaveBeenLastCalledWith("uptime", "windows");
    type(field(), "disk");
    fireEvent.click(screen.getByTestId("command-suggestion"));
    expect(picked).toHaveBeenLastCalledWith("df -h", undefined);
    expect(field()).toHaveValue("df -h");
  });

  it("leaves Enter to the text until an arrow reached a suggestion", async () => {
    await show();
    type(field(), "upt");
    expect(fireEvent.keyDown(field(), { key: "Enter" })).toBe(true);
    expect(field()).toHaveValue("upt");
    expect(fireEvent.keyDown(field(), { key: "ArrowDown", shiftKey: true })).toBe(true);
    fireEvent.keyDown(field(), { key: "ArrowDown" });
    expect(fireEvent.keyDown(field(), { key: "Enter" })).toBe(false);
    expect(field()).toHaveValue("uptime");
  });

  it("leaves the arrows to a text that nothing matches", async () => {
    await show("a long command");
    expect(fireEvent.keyDown(field(), { key: "ArrowUp" })).toBe(true);
    expect(offered("command-suggestion")).toEqual([]);
  });
});

describe("a form field", () => {
  const connections = [
    { id: "a", name: "web", host: "web.example.com", port: 22, type: "direct", credential_id: "c", remote_path: "/srv/app" },
    { id: "b", name: "web 2", host: "web.example.com", port: 22, type: "direct", credential_id: "c" },
    {
      id: "j",
      name: "jump",
      host: "",
      port: 22,
      type: "jump_shell",
      gateway_host: "bastion.example.com",
      destination_host: "db.example.com",
    },
  ] as Connection[];

  it("suggests every saved host once, jump hosts and targets included", () => {
    useConnectionsStore.setState({ connections });
    function Field() {
      const [value, setValue] = useState("");
      return <SuggestInput saved="host" aria-label="Host" value={value} onChange={setValue} />;
    }
    render(<Field />);
    const field = screen.getByLabelText("Host");
    fireEvent.click(field);
    expect(offered("suggestion")).toEqual([]);
    type(field, "example");
    expect(offered("suggestion")).toEqual(["bastion.example.com", "db.example.com", "web.example.com"]);
    fireEvent.click(screen.getAllByTestId("suggestion")[1]);
    expect(field).toHaveValue("db.example.com");
    expect(offered("suggestion")).toEqual([]);
  });

  it("keeps its list until a press elsewhere is released, so that the click lands", async () => {
    useConnectionsStore.setState({ connections });
    render(<ConnectionForm open onOpenChange={vi.fn()} credentials={[]} onSubmit={vi.fn()} />);
    const field = screen.getByTestId("connection-form-host");
    const elsewhere = screen.getByRole("button", { name: "Advanced options" });
    type(field, "web");
    fireEvent.pointerDown(elsewhere);
    fireEvent.blur(field);
    expect(offered("suggestion")).toEqual(["web.example.com"]);
    fireEvent.pointerUp(elsewhere);
    await vi.waitFor(() => expect(offered("suggestion")).toEqual([]));
  });

  it("is there for the host and the remote path of a connection", () => {
    useConnectionsStore.setState({ connections });
    render(<ConnectionForm open onOpenChange={vi.fn()} credentials={[]} onSubmit={vi.fn()} />);
    type(screen.getByTestId("connection-form-host"), "web");
    expect(offered("suggestion")).toEqual(["web.example.com"]);
    fireEvent.blur(screen.getByTestId("connection-form-host"));
    fireEvent.click(screen.getByRole("button", { name: "Advanced options" }));
    type(screen.getByTestId("connection-form-remote-path"), "srv");
    expect(offered("suggestion")).toEqual(["/srv/app"]);
  });

  it("is there for the username of a credential", () => {
    useCredentialsStore.setState({
      credentials: [{ id: "c", name: "default", username: "deploy", type: "password", password: "" }],
    });
    render(<CredentialForm open onOpenChange={vi.fn()} credential={null} onSubmit={vi.fn()} />);
    type(screen.getByTestId("credential-form-username"), "de");
    expect(offered("suggestion")).toEqual(["deploy"]);
  });
});
