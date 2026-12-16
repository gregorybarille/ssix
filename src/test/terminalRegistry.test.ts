import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Terminal as XTerm } from "@xterm/xterm";
import type { TerminalSession, TerminalTab } from "@/components/terminal/TerminalTabs";
import {
  activeSessionId,
  handKeyboardTo,
  holdEnterInNextTerminal,
  inputSessionId,
  isHeldEnter,
  registerTerminal,
  terminalText,
  unregisterTerminal,
  writeToSession,
} from "@/services/terminalRegistry";
import { useAuthPromptStore } from "@/store/useAuthPromptStore";
import { useTerminalsStore } from "@/store/useTerminalsStore";
import { useViewStore } from "@/store/useViewStore";
import { otherError } from "./backendErrors";

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@/lib/tauri", () => ({ invoke }));

/** A registered terminal whose input element can be focused. */
function liveTerminal(sessionId: string): { focus: () => void } {
  const textarea = document.createElement("textarea");
  document.body.appendChild(textarea);
  registerTerminal(sessionId, { textarea, focus: () => {} } as unknown as XTerm);
  return { focus: () => textarea.dispatchEvent(new FocusEvent("focus")) };
}

function tab(id: string, ...sessionIds: string[]): TerminalTab {
  return {
    id,
    panes: sessionIds.map((sessionId) => ({ sessionId, connectionName: sessionId })),
  };
}

const dropped: Partial<TerminalSession> = {
  retrying: true,
  reconnect: { phase: "waiting", attempt: 1, maxAttempts: 5, retryAt: 0, message: "gone" },
};

/** Change one pane of the tabs in the store. */
function setPane(sessionId: string, change: Partial<TerminalSession>) {
  useTerminalsStore.setState((state) => ({
    tabs: state.tabs.map((t) => ({
      ...t,
      panes: t.panes.map((p) => (p.sessionId === sessionId ? { ...p, ...change } : p)),
    })),
  }));
}

const loginPrompt = {
  kind: "auth_prompt" as const,
  prompt_id: "p1",
  host: "h:22",
  username: "me",
  instructions: "",
  prompts: [{ text: "Code: ", echo: false }],
};

describe("terminalRegistry", () => {
  const sessions = ["s1", "s2", "s3"];

  beforeEach(() => {
    invoke.mockReset();
    invoke.mockResolvedValue(undefined);
    useViewStore.setState({ view: "terminals" });
    useAuthPromptStore.setState({ prompts: {} });
  });

  afterEach(() => {
    sessions.forEach(unregisterTerminal);
    useTerminalsStore.setState({ tabs: [], activeTabId: null });
    document.body.innerHTML = "";
    vi.restoreAllMocks();
  });

  describe("writeToSession", () => {
    beforeEach(() => {
      useTerminalsStore.setState({ tabs: [tab("t1", "s1")], activeTabId: "t1" });
    });

    it("sends the text through ssh_write, like keyboard input", () => {
      liveTerminal("s1");
      expect(writeToSession("s1", "uptime\r")).toBe(true);
      expect(invoke).toHaveBeenCalledWith("ssh_write", { sessionId: "s1", data: "uptime\r" });
    });

    it("refuses a session with no live terminal without calling the backend", () => {
      expect(writeToSession("unknown", "uptime\r")).toBe(false);
      expect(invoke).not.toHaveBeenCalled();
    });

    it("refuses a session once its terminal is gone", () => {
      liveTerminal("s1");
      unregisterTerminal("s1");
      expect(writeToSession("s1", "uptime\r")).toBe(false);
      expect(invoke).not.toHaveBeenCalled();
    });

    it("refuses a session behind a login prompt, until the prompt closes", () => {
      liveTerminal("s1");
      const { receive } = useAuthPromptStore.getState();
      receive("s1", loginPrompt);
      expect(writeToSession("s1", "uptime\r")).toBe(false);
      expect(invoke).not.toHaveBeenCalled();

      receive("s1", { kind: "auth_prompt_closed", prompt_id: loginPrompt.prompt_id });
      expect(writeToSession("s1", "uptime\r")).toBe(true);
    });

    it.each<[string, Partial<TerminalSession>]>([
      ["still connecting", { retrying: true }],
      ["that lost its connection", dropped],
      [
        "that stopped trying to reconnect",
        { reconnect: { phase: "stopped", message: "gone" }, error: otherError("gone") },
      ],
      ["that failed", { error: otherError("refused") }],
      ["whose shell ended", { ended: true }],
    ])("refuses a pane %s, where the text would be lost", (_name, change) => {
      liveTerminal("s1");
      setPane("s1", change);
      expect(writeToSession("s1", "uptime\r")).toBe(false);
      expect(invoke).not.toHaveBeenCalled();
    });

    it("refuses a terminal that is in no pane", () => {
      liveTerminal("s2");
      expect(writeToSession("s2", "uptime\r")).toBe(false);
      expect(invoke).not.toHaveBeenCalled();
    });

    it("logs a write the backend rejects", async () => {
      const logged = vi.spyOn(console, "error").mockImplementation(() => {});
      invoke.mockRejectedValue("session not found");
      liveTerminal("s1");
      expect(writeToSession("s1", "uptime\r")).toBe(true);
      await vi.waitFor(() => expect(logged).toHaveBeenCalled());
      expect(logged.mock.calls[0][1]).toContain("session not found");
    });
  });

  describe("with a pane that dropped beside a healthy one", () => {
    beforeEach(() => {
      const first = liveTerminal("s1");
      liveTerminal("s2");
      useTerminalsStore.setState({ tabs: [tab("t1", "s1", "s2")], activeTabId: "t1" });
      first.focus();
      setPane("s1", dropped);
    });

    it("sends text to the healthy one, though the other had the focus", () => {
      expect(inputSessionId()).toBe("s2");
    });

    it("stays on the one the user is looking at for what only reads it", () => {
      expect(activeSessionId()).toBe("s1");
    });

    it("has nowhere for text once the healthy one drops too", () => {
      setPane("s2", dropped);
      expect(inputSessionId()).toBeNull();
      expect(activeSessionId()).toBe("s1");
    });
  });

  describe("activeSessionId", () => {
    it("is null on another view, where a terminal stays mounted but off screen", () => {
      liveTerminal("s1");
      useTerminalsStore.setState({ tabs: [tab("t1", "s1")], activeTabId: "t1" });
      expect(activeSessionId()).toBe("s1");
      useViewStore.setState({ view: "connections" });
      expect(activeSessionId()).toBeNull();
    });

    it("is the maximized pane, never one behind it", () => {
      liveTerminal("s1");
      liveTerminal("s2");
      const split = { ...tab("t1", "s1", "s2"), maximizedPaneId: "s2" };
      useTerminalsStore.setState({ tabs: [split], activeTabId: "t1" });
      expect(activeSessionId()).toBe("s2");
    });

    it("is null with no tab open", () => {
      expect(activeSessionId()).toBeNull();
    });

    it("is null when no tab is active", () => {
      liveTerminal("s1");
      useTerminalsStore.setState({ tabs: [tab("t1", "s1")], activeTabId: null });
      expect(activeSessionId()).toBeNull();
    });

    it("is the only pane of the active tab", () => {
      liveTerminal("s1");
      liveTerminal("s2");
      useTerminalsStore.setState({ tabs: [tab("t1", "s1"), tab("t2", "s2")], activeTabId: "t2" });
      expect(activeSessionId()).toBe("s2");
    });

    it("defaults to the first pane of a split", () => {
      liveTerminal("s1");
      liveTerminal("s2");
      useTerminalsStore.setState({ tabs: [tab("t1", "s1", "s2")], activeTabId: "t1" });
      expect(activeSessionId()).toBe("s1");
    });

    it("follows the pane that last had focus, even after focus left it", () => {
      liveTerminal("s1");
      const second = liveTerminal("s2");
      useTerminalsStore.setState({ tabs: [tab("t1", "s1", "s2")], activeTabId: "t1" });
      second.focus();
      expect(activeSessionId()).toBe("s2");
    });

    it("remembers that pane while its terminal is replaced", () => {
      liveTerminal("s1");
      const second = liveTerminal("s2");
      useTerminalsStore.setState({ tabs: [tab("t1", "s1", "s2")], activeTabId: "t1" });
      second.focus();

      // A pane can get a new terminal under the same session id.
      sessions.forEach(unregisterTerminal);
      expect(activeSessionId()).toBeNull();
      liveTerminal("s1");
      liveTerminal("s2");
      expect(activeSessionId()).toBe("s2");
    });

    it("ignores focus in a pane of another tab", () => {
      liveTerminal("s1");
      const other = liveTerminal("s2");
      useTerminalsStore.setState({ tabs: [tab("t1", "s1"), tab("t2", "s2")], activeTabId: "t1" });
      other.focus();
      expect(activeSessionId()).toBe("s1");
    });

    it("skips a failed pane, which has no terminal", () => {
      liveTerminal("s2");
      useTerminalsStore.setState({ tabs: [tab("t1", "failed", "s2")], activeTabId: "t1" });
      expect(activeSessionId()).toBe("s2");
    });

    it("is null when every pane of the active tab failed", () => {
      useTerminalsStore.setState({ tabs: [tab("t1", "failed")], activeTabId: "t1" });
      expect(activeSessionId()).toBeNull();
    });

    it("falls back when the focused pane closes", () => {
      liveTerminal("s1");
      const second = liveTerminal("s2");
      useTerminalsStore.setState({ tabs: [tab("t1", "s1", "s2")], activeTabId: "t1" });
      second.focus();
      unregisterTerminal("s2");
      expect(activeSessionId()).toBe("s1");
    });

    it("skips a pane behind a login prompt, also the one that last had focus", () => {
      liveTerminal("s1");
      const second = liveTerminal("s2");
      useTerminalsStore.setState({ tabs: [tab("t1", "s1", "s2")], activeTabId: "t1" });
      second.focus();
      const { receive } = useAuthPromptStore.getState();
      receive("s2", loginPrompt);
      expect(activeSessionId()).toBe("s1");
      receive("s1", { ...loginPrompt, prompt_id: "p2" });
      expect(activeSessionId()).toBeNull();

      receive("s2", { kind: "auth_prompt_closed", prompt_id: loginPrompt.prompt_id });
      expect(activeSessionId()).toBe("s2");
    });
  });

  describe("isHeldEnter", () => {
    const key = (type: string, init: KeyboardEventInit = {}) =>
      new KeyboardEvent(type, { key: "Enter", ...init });
    const repeat = (type = "keydown") => key(type, { repeat: true });

    it("catches the repeats of an Enter pressed before the terminal had the keyboard", () => {
      liveTerminal("s1");
      handKeyboardTo("s1");
      expect(isHeldEnter("s1", repeat())).toBe(true);
      expect(isHeldEnter("s1", repeat("keypress"))).toBe(true);
      expect(isHeldEnter("s1", repeat())).toBe(true);
    });

    it("catches them in the one terminal that opens next", () => {
      liveTerminal("s1");
      holdEnterInNextTerminal();
      liveTerminal("s2");
      expect(isHeldEnter("s1", repeat())).toBe(false);
      expect(isHeldEnter("s2", repeat())).toBe(true);
      liveTerminal("s3");
      expect(isHeldEnter("s3", repeat())).toBe(false);
    });

    it("lets Enter through once it has been released", () => {
      liveTerminal("s1");
      handKeyboardTo("s1");
      expect(isHeldEnter("s1", key("keyup"))).toBe(false);
      expect(isHeldEnter("s1", repeat())).toBe(false);
    });

    it("lets a fresh press through, and holding that one repeats as usual", () => {
      liveTerminal("s1");
      handKeyboardTo("s1");
      expect(isHeldEnter("s1", key("keydown"))).toBe(false);
      expect(isHeldEnter("s1", repeat())).toBe(false);
    });

    it("leaves other keys and other panes alone", () => {
      liveTerminal("s1");
      handKeyboardTo("s1");
      expect(isHeldEnter("s1", new KeyboardEvent("keydown", { key: "a", repeat: true }))).toBe(false);
      expect(isHeldEnter("s2", repeat())).toBe(false);
      expect(isHeldEnter("s1", repeat())).toBe(true);
    });

    it("forgets a pane that closes", () => {
      liveTerminal("s1");
      handKeyboardTo("s1");
      unregisterTerminal("s1");
      expect(isHeldEnter("s1", repeat())).toBe(false);
    });
  });

  it("terminalText is null for an unknown session", () => {
    expect(terminalText("unknown")).toBeNull();
  });
});
