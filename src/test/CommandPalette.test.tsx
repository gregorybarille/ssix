import { beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { ConnectPicker } from "@/components/connections/ConnectPicker";
import { useDialogsStore } from "@/store/useDialogsStore";
import { useScriptsStore } from "@/store/useScriptsStore";
import { useSnippetsStore } from "@/store/useSnippetsStore";
import { useTerminalsStore } from "@/store/useTerminalsStore";
import { useViewStore } from "@/store/useViewStore";
import { useGitSyncStore } from "@/store/useGitSyncStore";
import type { Connection, Script, Snippet } from "@/types";
import type { TerminalTab } from "@/types/sessions";

const pasteInTerminal = vi.hoisted(() => vi.fn());
vi.mock("@/services/snippets", async (original) => ({
  ...(await original<typeof import("@/services/snippets")>()),
  pasteInTerminal,
}));

const connections: Connection[] = [
  { id: "1", name: "prod", host: "h1", port: 22, type: "direct" },
  { id: "2", name: "theme-park", host: "h2", port: 22, type: "direct" },
];
const snippets = [
  { id: "s1", name: "uptime", command: "uptime" },
  { id: "s2", name: "tail log", command: "tail -f {{file}}" },
] as Snippet[];
const scripts = [{ id: "x1", name: "cleanup", body: "rm x", interpreter: "sh -s", platform: "posix" }] as Script[];
const shell = [{ id: "t", panes: [{ sessionId: "s", connectionName: "prod" }] }] as unknown as TerminalTab[];

const onConnect = vi.fn();
const onOpenChange = vi.fn();
const open = (palette = true) =>
  render(
    <ConnectPicker open onOpenChange={onOpenChange} connections={connections} credentials={[]} onConnect={onConnect} palette={palette} />,
  );
const type = (value: string) => fireEvent.change(screen.getByRole("combobox"), { target: { value } });
const names = () => screen.queryAllByRole("option").map((row) => row.getAttribute("data-name"));
const enter = () => fireEvent.keyDown(screen.getByRole("combobox"), { key: "Enter" });

beforeEach(() => {
  localStorage.clear();
  vi.clearAllMocks();
  const idle = vi.fn().mockResolvedValue(undefined);
  useSnippetsStore.setState({ snippets, fetchSnippets: idle, paletteOpen: false, palettePick: null, newAsked: false });
  useScriptsStore.setState({ scripts, fetchScripts: idle, panel: null });
  useTerminalsStore.setState({ tabs: [], activeTabId: null });
  useViewStore.setState({ view: "connections", leaveGuards: [] });
  useGitSyncStore.setState({ status: { ...useGitSyncStore.getState().status, configured: false } });
});

describe("the command palette", () => {
  it("starts with the connections, then the actions; snippets wait for a search", () => {
    open();
    expect(names().slice(0, 2)).toEqual(["prod", "theme-park"]);
    expect(screen.getByRole("group", { name: "Actions" })).toBeInTheDocument();
    expect(screen.queryByRole("group", { name: "Snippets" })).toBeNull();
    enter();
    expect(onConnect).toHaveBeenCalledExactlyOnceWith(connections[0]);
  });

  it("searches all of them at once, and only the actions after >", () => {
    open();
    type("theme");
    expect(names()).toEqual(["theme-park", "Use the light theme"]);
    type(">theme");
    expect(names()).toEqual(["Use the light theme"]);
    type("tail");
    expect(names()).toEqual(["tail log"]);
    type("zzz");
    expect(screen.getByText(/No matches/)).toBeInTheDocument();
  });

  it("puts what is found by its name before what is found by its description", () => {
    open();
    type(">run");
    expect(names()[0]).toBe("Run…");
    expect(names()).toContain("New snippet…");
    expect(names()).not.toContain("New script");
  });

  it("leaves out what cannot be done now", () => {
    open();
    type(">");
    expect(names()).not.toContain("Split right…");
    expect(names()).not.toContain("Sync with Git");
    expect(names()).not.toContain("Go to Connections");
    expect(names()).not.toContain("Go to Terminals");
  });

  it("words terminal actions as their menus and buttons do, with their keys", () => {
    const split = [
      { id: "t", panes: [{ sessionId: "a", connectionName: "a" }, { sessionId: "b", connectionName: "b" }] },
    ] as unknown as TerminalTab[];
    useTerminalsStore.setState({ tabs: split, activeTabId: "t" });
    useViewStore.setState({ view: "terminals" });
    open();
    type(">close tab");
    expect(names()).toEqual(["Close tab"]);
    expect(screen.getByRole("option")).toHaveTextContent(/Ctrl\+W|⌘W/);
    type(">find");
    expect(names()).toContain("Find…");
    type(">broadcast group");
    expect(names()).toEqual(["New broadcast group…"]);
    // As the pane header's button says it, for what it would do now.
    type(">pane");
    expect(names()).toContain("Maximize pane");
    cleanup();
    useTerminalsStore.setState({ tabs: [{ ...split[0], maximizedPaneId: "b" }] });
    open();
    type(">every pane");
    expect(names()).toEqual(["Show every pane"]);
  });

  it("offers them once they can be, with their keys", () => {
    useTerminalsStore.setState({ tabs: shell, activeTabId: "t" });
    useGitSyncStore.setState({ status: { ...useGitSyncStore.getState().status, configured: true } });
    open();
    type(">split right");
    expect(names()).toEqual(["Split right…"]);
    expect(screen.getByRole("option")).toHaveTextContent(/Ctrl\+Shift\+E|⇧⌘E/);
    type(">git");
    expect(names()).toEqual(expect.arrayContaining(["Sync with Git", "Pull from Git…", "Go to Git Sync"]));
  });

  it("closes, then does it", () => {
    open();
    type(">new port forward");
    enter();
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(useViewStore.getState().view).toBe("forwards");
    expect(useDialogsStore.getState()).toMatchObject({ connFormOpen: true, newConnType: "port_forward" });
    useDialogsStore.setState({ connFormOpen: false });
  });

  it("asks for the hosts of a snippet with an interpreter, and of any with no terminal open", () => {
    open();
    type("uptime");
    enter();
    expect(useScriptsStore.getState().panel).toMatchObject({ hosts: [], pick: "s1" });
    type("cleanup");
    expect(screen.getByRole("option")).toHaveTextContent("sh -s: rm x");
    enter();
    expect(useScriptsStore.getState().panel).toMatchObject({ hosts: [], pick: "x1" });
    expect(pasteInTerminal).not.toHaveBeenCalled();
  });

  it("pastes a snippet in the open terminal, asking for its variables first", () => {
    useTerminalsStore.setState({ tabs: shell, activeTabId: "t" });
    open();
    type("uptime");
    enter();
    expect(pasteInTerminal).toHaveBeenCalledExactlyOnceWith("uptime");
    type("tail");
    enter();
    expect(useSnippetsStore.getState()).toMatchObject({ paletteOpen: true, palettePick: "s2" });
    expect(pasteInTerminal).toHaveBeenCalledOnce();
  });

  it("lists connections alone for a new tab or a split", () => {
    open(false);
    expect(names()).toEqual(["prod", "theme-park"]);
    type(">");
    expect(names()).toEqual([]);
  });
});
