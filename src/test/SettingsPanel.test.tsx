import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, render, screen, fireEvent, waitFor, within } from "@testing-library/react";
import { SettingsPanel } from "@/components/settings/SettingsPanel";
import { playDoneSound } from "@/lib/doneSound";
import type { AppSettings } from "@/types";
import { useUpdateStore } from "@/store/useUpdateStore";

// The backups list has its own store and tests (BackupsList.test.tsx).
vi.mock("@/components/settings/BackupsList", () => ({ BackupsList: () => null }));
vi.mock("@/components/settings/SecuritySection", () => ({ SecuritySection: () => null }));

vi.mock("@/lib/doneSound", () => ({ playDoneSound: vi.fn() }));

/** Must match SETTINGS_SAVE_DEBOUNCE_MS in SettingsPanel.tsx. */
const DEBOUNCE_MS = 300;

/**
 * Advance fake timers inside act() so the debounce fires, the save
 * promise settles and the resulting state updates are committed.
 */
async function tick(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

const defaults: AppSettings = {
  font_size: 14,
  font_family: "monospace",
  color_scheme: "blue",
  theme: "dark",
  connection_layout: "list",
  credential_layout: "list",
  tunnel_layout: "list",
  snippet_layout: "list",
  item_size: "normal",
  show_addresses: true,
  default_open_mode: "tab",
  auto_copy_selection: false,
  git_sync_remote: "origin",
  git_sync_pull_on_start: false,
  lint_shell_code: true,
  suggest_commands: true,
  command_done_color: "green",
  command_done_sound: false,
  backup_enabled: true,
  backup_interval_hours: 24,
  backup_keep: 10,
  keepalive_interval: 30,
  auto_reconnect: true,
  share_logins: true,
  reconnect_max_attempts: 5,
  session_log_enabled: false,
  close_on_exit: false,
  sidebar_top: [],
  sidebar_bottom: [],
  update_check: true,
  sidebar_hidden: [],
  sidebar_labels: false,
  files_show_hidden: true,
  files_show_hidden_remote: true,
  files_sort: "name",
  files_sort_descending: false,
  files_show_size: true,
  highlight_rules: [],
  highlight_timestamps: true,
};

describe("SettingsPanel", () => {
  describe("search", () => {
    const search = (query: string) => {
      const input = screen.getByRole("searchbox", { name: "Search settings…" });
      fireEvent.change(input, { target: { value: query } });
      return input;
    };
    const found = () => screen.queryAllByTestId("settings-result").map((row) => row.textContent);

    it("finds a setting of another tab, and goes to it", () => {
      render(<SettingsPanel settings={defaults} onSave={vi.fn()} />);
      search("keepalive");
      expect(found()).toContain("Keepalive interval (seconds)Sessions");
      fireEvent.click(screen.getByText("Keepalive interval (seconds)", { selector: "span" }));
      expect(screen.getByTestId("settings-tab-sessions")).toHaveAttribute("data-state", "active");
      expect(screen.getByRole("spinbutton", { name: /keepalive interval/i })).toHaveFocus();
      expect(found()).toEqual([]);
    });

    it("ends with a press on any tab, the one it started from included", () => {
      render(<SettingsPanel settings={defaults} onSave={vi.fn()} />);
      fireEvent.mouseDown(screen.getByTestId("settings-tab-appearance"), { button: 0 });
      search("keepalive");
      // Tab passes over the tabs on its way to the results.
      fireEvent.focus(screen.getByTestId("settings-tab-appearance"));
      expect(found()).not.toEqual([]);
      fireEvent.mouseDown(screen.getByTestId("settings-tab-appearance"), { button: 0 });
      expect(found()).toEqual([]);
      expect(screen.getByTestId("settings-tab-appearance")).toHaveAttribute("data-state", "active");
    });

    it("finds one by its help, goes to the first on Enter, and says when there is none", () => {
      render(<SettingsPanel settings={defaults} onSave={vi.fn()} />);
      search("three intervals without an answer");
      expect(found()).toContain("Keepalive interval (seconds)Sessions");
      expect(search("zzz")).toBeInTheDocument();
      expect(screen.getByText("No setting matches “zzz”.")).toBeInTheDocument();
      fireEvent.keyDown(search("font size"), { key: "Enter" });
      expect(screen.getByTestId("settings-tab-appearance")).toHaveAttribute("data-state", "active");
      expect(screen.getByRole("combobox", { name: "Font Size" })).toHaveFocus();
    });
  });

  /*
   * P2-A6: the three Git Sync text fields previously used hand-rolled
   * <input className="..."> markup that diverged from the shared
   * <Input> primitive — no focus ring, no theme tokens, easy to drift.
   * Asserting the focus-visible:ring-2 class catches regressions
   * without coupling to specific Tailwind class soup.
   */
  it("git sync text fields use the shared <Input> primitive", () => {
    render(<SettingsPanel settings={defaults} onSave={vi.fn()} />);
    for (const label of [/repository path/i, /remote name/i, /branch override/i]) {
      const field = screen.getByRole("textbox", { name: label });
      // shadcn 4.5 (new-york-v4) uses arbitrary `ring-[3px]`; accept
      // both for forward/backward compat — the point is to verify the
      // shared <Input> primitive is in use, not the exact ring width.
      expect(field.className).toMatch(/focus-visible:ring-(?:2|\[3px\])/);
    }
  });

  it("keeps git sync text edits local until blur, then saves once", async () => {
    const onSave = vi.fn().mockResolvedValue(undefined);
    render(<SettingsPanel settings={defaults} onSave={onSave} />);

    const remote = screen.getByLabelText(/remote name/i);
    fireEvent.change(remote, { target: { value: "upstream" } });
    expect(onSave).not.toHaveBeenCalled();

    fireEvent.blur(remote);
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    expect(onSave).toHaveBeenCalledWith(
      expect.objectContaining({ git_sync_remote: "upstream" }),
    );
  });

  it("keeps warnings in sight: secrets in a session log, commands exported by Git Sync", () => {
    render(<SettingsPanel settings={defaults} onSave={vi.fn()} />);
    const secret = screen.getByText(/including any secret it echoes/);
    expect(secret).not.toHaveClass("sr-only");
    expect(screen.getByRole("switch", { name: /log session output/i })).toHaveAccessibleDescription(
      /including any secret it echoes/,
    );
    const exported = screen.getByText(/exported as\s+written/);
    expect(exported).not.toHaveClass("sr-only");
    expect(screen.getByRole("group", { name: /^git sync$/i })).toHaveAccessibleDescription(
      /exported as\s+written/,
    );
  });

  it("keeps explanations behind a ? that still describes the field", () => {
    render(<SettingsPanel settings={defaults} onSave={vi.fn()} />);
    const keepalive = screen.getByRole("spinbutton", { name: /keepalive interval/i });
    expect(keepalive).toHaveAccessibleDescription(/three intervals without an answer/);
    expect(screen.getByRole("button", { name: "About Keepalive interval (seconds)" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "About Sessions" })).toBeInTheDocument();
    // Nothing of it is shown until asked for.
    expect(screen.getByText(/three intervals without an answer/)).toHaveClass("sr-only");
  });

  it("writes nothing when a text field is left on what is stored", async () => {
    const onSave = vi.fn().mockResolvedValue(undefined);
    render(<SettingsPanel settings={defaults} onSave={onSave} />);
    for (const label of [/repository path/i, /remote name/i, /branch override/i, /session log folder/i]) {
      const field = screen.getByRole("textbox", { name: label });
      fireEvent.focus(field);
      fireEvent.blur(field);
    }
    // Text that stands for the stored value: an emptied remote is "origin",
    // blanks in the log folder are no folder.
    fireEvent.change(screen.getByLabelText(/remote name/i), { target: { value: "" } });
    fireEvent.blur(screen.getByLabelText(/remote name/i));
    fireEvent.change(screen.getByRole("textbox", { name: /session log folder/i }), { target: { value: "  " } });
    fireEvent.blur(screen.getByRole("textbox", { name: /session log folder/i }));
    await act(() => new Promise((resolve) => setTimeout(resolve, DEBOUNCE_MS + 100)));
    expect(onSave).not.toHaveBeenCalled();
    expect(screen.getByTestId("settings-saved-status")).toHaveTextContent(/^$/);
  });

  it("auto-saves changes and announces Settings saved via a polite live region", async () => {
    const onSave = vi.fn().mockResolvedValue(undefined);
    render(<SettingsPanel settings={defaults} onSave={onSave} />);
    const status = screen.getByRole("status");
    expect(status).toHaveAttribute("aria-live", "polite");
    expect(status.textContent).toBe("");

    fireEvent.click(screen.getByRole("radio", { name: /light/i }));
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    await waitFor(() =>
      expect(screen.getByRole("status")).toHaveTextContent(/settings saved/i),
    );
  });

  it("says Saving… from the edit until the write lands, then stays on saved", async () => {
    let finish!: () => void;
    const onSave = vi.fn().mockImplementation(() => new Promise<void>((resolve) => (finish = resolve)));
    render(<SettingsPanel settings={defaults} onSave={onSave} />);
    fireEvent.click(screen.getByRole("radio", { name: /light/i }));
    expect(screen.getByRole("status")).toHaveTextContent("Saving…");
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    expect(screen.getByRole("status")).toHaveTextContent("Saving…");
    await act(async () => finish());
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("Settings saved"));
    await act(() => new Promise((resolve) => setTimeout(resolve, 2500)));
    expect(screen.getByRole("status")).toHaveTextContent("Settings saved");
  });

  it("Revert puts back what was changed here, and only that", async () => {
    const onSave = vi.fn().mockResolvedValue(undefined);
    const { rerender } = render(<SettingsPanel settings={defaults} onSave={onSave} />);
    const revert = screen.getByTestId("settings-revert");
    expect(revert).toBeDisabled();

    fireEvent.click(screen.getByRole("radio", { name: /light/i }));
    fireEvent.click(screen.getByRole("switch", { name: /copy selection to clipboard/i }));
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    // The store echoes the save, and a change made elsewhere arrives.
    const saved = { ...defaults, theme: "light", auto_copy_selection: true };
    rerender(<SettingsPanel settings={{ ...saved, sidebar_hidden: ["logs"] }} onSave={onSave} />);
    expect(revert).toBeEnabled();

    fireEvent.click(revert);
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(2));
    const reverted = onSave.mock.calls[1][0] as AppSettings;
    expect(reverted.theme).toBe("dark");
    expect(reverted.auto_copy_selection).toBe(false);
    expect(reverted.sidebar_hidden).toEqual(["logs"]);
    expect(screen.getByRole("switch", { name: /copy selection to clipboard/i })).toHaveAttribute(
      "aria-checked",
      "false",
    );
    expect(revert).toBeDisabled();
  });

  it("a Revert clicked while the edit is being written is what is stored", async () => {
    let finish!: () => void;
    const onSave = vi
      .fn()
      .mockImplementationOnce(() => new Promise<void>((resolve) => (finish = resolve)))
      .mockResolvedValue(undefined);
    render(<SettingsPanel settings={defaults} onSave={onSave} />);
    fireEvent.click(screen.getByRole("radio", { name: /light/i }));
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByTestId("settings-revert"));
    await act(async () => finish());
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(2));
    expect((onSave.mock.calls[1][0] as AppSettings).theme).toBe("dark");
  });

  it("Revert puts back a refused text value and clears its error", async () => {
    const onSave = vi.fn().mockResolvedValue(undefined);
    render(<SettingsPanel settings={defaults} onSave={onSave} />);
    const remote = screen.getByLabelText(/remote name/i);
    fireEvent.change(remote, { target: { value: "--bad" } });
    fireEvent.blur(remote);
    expect(screen.getByTestId("settings-revert")).toBeEnabled();

    fireEvent.click(screen.getByTestId("settings-revert"));
    await waitFor(() => expect(screen.getByLabelText(/remote name/i)).toHaveValue("origin"));
    expect(screen.getByLabelText(/remote name/i)).not.toHaveAttribute("aria-invalid", "true");
  });

  it("Revert leaves a key that was changed elsewhere after it was changed here", async () => {
    const onSave = vi.fn().mockResolvedValue(undefined);
    const { rerender } = render(<SettingsPanel settings={defaults} onSave={onSave} />);
    fireEvent.click(within(screen.getByRole("radiogroup", { name: /^Color Scheme/ })).getByRole("radio", { name: "green" }));
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    rerender(<SettingsPanel settings={{ ...defaults, color_scheme: "green" }} onSave={onSave} />);
    // Another window sets a third color after the panel's own save landed.
    rerender(<SettingsPanel settings={{ ...defaults, color_scheme: "violet" }} onSave={onSave} />);
    await waitFor(() => expect(within(screen.getByRole("radiogroup", { name: /^Color Scheme/ })).getByRole("radio", { name: "violet" })).toBeChecked());
    expect(screen.getByTestId("settings-revert")).toBeDisabled();
  });

  it("shows a visible error when saving fails", async () => {
    const onSave = vi.fn().mockRejectedValue(new Error("disk full"));
    render(<SettingsPanel settings={defaults} onSave={onSave} />);

    fireEvent.click(screen.getByRole("radio", { name: /light/i }));

    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("disk full"));
  });

  it("saves the color of a finished command, and plays the sound it turns on", async () => {
    vi.mocked(playDoneSound).mockClear();
    const onSave = vi.fn().mockResolvedValue(undefined);
    render(<SettingsPanel settings={defaults} onSave={onSave} />);
    fireEvent.click(within(screen.getByRole("radiogroup", { name: "Color until seen" })).getByRole("radio", { name: "pink" }));
    const sound = screen.getByTestId("settings-command-done-sound");
    fireEvent.click(sound);
    expect(playDoneSound).toHaveBeenCalledOnce();
    await waitFor(() =>
      expect(onSave).toHaveBeenLastCalledWith(
        expect.objectContaining({ command_done_color: "pink", command_done_sound: true }),
      ),
    );
    fireEvent.click(sound);
    expect(playDoneSound).toHaveBeenCalledOnce();
  });

  it("flips the auto-copy switch and persists the new value", async () => {
    const onSave = vi.fn().mockResolvedValue(undefined);
    render(<SettingsPanel settings={defaults} onSave={onSave} />);
    const toggle = screen.getByRole("switch", {
      name: /copy selection to clipboard/i,
    });
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-checked", "true");
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    expect(onSave.mock.calls[0][0].auto_copy_selection).toBe(true);
  });

  it("groups the settings in tabs, shows one at a time, and opens at the last one", () => {
    const onSave = vi.fn().mockResolvedValue(undefined);
    const { unmount } = render(<SettingsPanel settings={defaults} onSave={onSave} />);
    const list = screen.getByRole("tablist", { name: "Settings categories" });
    expect(within(list).getAllByRole("tab").map((tab) => tab.textContent)).toEqual([
      "Appearance",
      "Terminal",
      "Sessions",
      "Files",
      "Sync and backups",
      "Security",
      "Shortcuts",
      "About",
    ]);
    const shown = () =>
      screen
        .getAllByTestId(/^settings-panel-/)
        .filter((panel) => panel.dataset.state === "active")
        .map((panel) => panel.dataset.testid);
    expect(shown()).toEqual(["settings-panel-appearance"]);
    // Radix opens a tab on mouse down.
    fireEvent.mouseDown(screen.getByRole("tab", { name: "Files" }), { button: 0 });
    expect(shown()).toEqual(["settings-panel-files"]);
    expect(screen.getByTestId("settings-panel-files")).toContainElement(
      screen.getByRole("switch", { name: /show the size column/i }),
    );
    unmount();
    render(<SettingsPanel settings={defaults} onSave={onSave} />);
    expect(shown()).toEqual(["settings-panel-files"]);
    // The shortcuts, from the table the app runs them from.
    fireEvent.mouseDown(screen.getByRole("tab", { name: "Shortcuts" }), { button: 0 });
    expect(screen.getAllByTestId("settings-shortcut").length).toBeGreaterThan(10);
    expect(screen.getByTestId("settings-shortcuts")).toHaveTextContent("Next terminal tab");
    fireEvent.mouseDown(screen.getByRole("tab", { name: "Appearance" }), { button: 0 });
  });

  it("marks the tab holding a refused value, and About when an update is out", async () => {
    const onSave = vi.fn().mockResolvedValue(undefined);
    useUpdateStore.setState({
      result: { current: "1.1.0", latest: "1.2.0", newer: true, url: "https://example.invalid", notes: "" },
    });
    try {
      render(<SettingsPanel settings={defaults} onSave={onSave} />);
      expect(screen.getByRole("tab", { name: /about, update available/i })).toBeInTheDocument();
      expect(screen.getByRole("tab", { name: /^sync and backups$/i })).toBeInTheDocument();
      const remote = screen.getByLabelText(/remote name/i);
      fireEvent.change(remote, { target: { value: "-evil" } });
      fireEvent.blur(remote);
      expect(screen.getByRole("tab", { name: /sync and backups, has an error/i })).toBeInTheDocument();
      // Fixed, the mark goes.
      fireEvent.change(remote, { target: { value: "origin" } });
      fireEvent.blur(remote);
      expect(screen.getByRole("tab", { name: /^sync and backups$/i })).toBeInTheDocument();
    } finally {
      useUpdateStore.setState({ result: null });
    }
  });

  it("puts no extra Tab stop on a tab's panel", () => {
    render(<SettingsPanel settings={defaults} onSave={vi.fn()} />);
    expect(screen.getByTestId("settings-panel-appearance")).toHaveAttribute("tabindex", "-1");
    // About starts with text, not a control: Tab must still reach it.
    expect(screen.getByTestId("settings-panel-about")).toHaveAttribute("tabindex", "0");
  });

  it("turns the Files view's Size column off", async () => {
    const onSave = vi.fn().mockResolvedValue(undefined);
    render(<SettingsPanel settings={defaults} onSave={onSave} />);
    const toggle = screen.getByRole("switch", { name: /show the size column/i });
    expect(toggle).toHaveAttribute("aria-checked", "true");
    fireEvent.click(toggle);
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    expect(onSave.mock.calls[0][0].files_show_size).toBe(false);
  });

  /*
   * Saves are debounced and serialised: at most one is in flight, a
   * newer edit waits behind it, and only the newest edit's outcome is
   * reported. These tests drive the timer explicitly so the ordering
   * is deterministic rather than a race against real time.
   */
  describe("debounced persistence", () => {
    beforeEach(() => {
      vi.useFakeTimers();
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    it("does not save before the debounce window elapses", async () => {
      const onSave = vi.fn().mockResolvedValue(undefined);
      render(<SettingsPanel settings={defaults} onSave={onSave} />);

      fireEvent.click(screen.getByRole("radio", { name: /light/i }));
      await tick(DEBOUNCE_MS - 1);
      expect(onSave).not.toHaveBeenCalled();

      await tick(1);
      expect(onSave).toHaveBeenCalledTimes(1);
      expect(screen.getByRole("status")).toHaveTextContent(/settings saved/i);
    });

    it("coalesces rapid edits into one save carrying the final state", async () => {
      const onSave = vi.fn().mockResolvedValue(undefined);
      render(<SettingsPanel settings={defaults} onSave={onSave} />);

      fireEvent.click(screen.getByRole("radio", { name: /light/i }));
      await tick(100);
      fireEvent.click(
        screen.getByRole("switch", { name: /copy selection to clipboard/i }),
      );
      await tick(100);
      const swatches = within(
        screen.getByRole("radiogroup", { name: /color scheme/i }),
      ).getAllByRole("radio");
      const swatch = swatches.find(
        (r) => r.getAttribute("aria-label") !== defaults.color_scheme,
      )!;
      fireEvent.click(swatch);
      await tick(100);
      // 300 ms of wall time have passed but each edit restarted the timer.
      expect(onSave).not.toHaveBeenCalled();

      await tick(DEBOUNCE_MS);
      expect(onSave).toHaveBeenCalledTimes(1);
      expect(onSave).toHaveBeenCalledWith(
        expect.objectContaining({
          theme: "light",
          auto_copy_selection: true,
          color_scheme: swatch.getAttribute("aria-label"),
        }),
      );
      expect(screen.getByRole("status")).toHaveTextContent(/settings saved/i);
    });

    it("flushes the pending save when the panel unmounts", async () => {
      const onSave = vi.fn().mockResolvedValue(undefined);
      const { unmount } = render(<SettingsPanel settings={defaults} onSave={onSave} />);

      fireEvent.click(screen.getByRole("radio", { name: /light/i }));
      expect(onSave).not.toHaveBeenCalled();
      unmount();
      expect(onSave).toHaveBeenCalledTimes(1);
      expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ theme: "light" }));

      // Nothing else fires later.
      await tick(DEBOUNCE_MS * 2);
      expect(onSave).toHaveBeenCalledTimes(1);
    });

    it("flushes the pending save when the window loses focus", async () => {
      const onSave = vi.fn().mockResolvedValue(undefined);
      render(<SettingsPanel settings={defaults} onSave={onSave} />);

      fireEvent.click(screen.getByRole("radio", { name: /light/i }));
      expect(onSave).not.toHaveBeenCalled();
      await act(async () => {
        fireEvent.blur(window);
      });
      expect(onSave).toHaveBeenCalledTimes(1);
      expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ theme: "light" }));
    });

    it("flushes the pending save when the document becomes hidden", async () => {
      const onSave = vi.fn().mockResolvedValue(undefined);
      render(<SettingsPanel settings={defaults} onSave={onSave} />);

      fireEvent.click(screen.getByRole("radio", { name: /light/i }));
      expect(onSave).not.toHaveBeenCalled();

      const original = Object.getOwnPropertyDescriptor(Document.prototype, "visibilityState");
      Object.defineProperty(document, "visibilityState", {
        value: "hidden",
        configurable: true,
      });
      try {
        await act(async () => {
          fireEvent(document, new Event("visibilitychange"));
        });
      } finally {
        delete (document as { visibilityState?: unknown }).visibilityState;
        if (original) Object.defineProperty(Document.prototype, "visibilityState", original);
      }
      expect(onSave).toHaveBeenCalledTimes(1);
      expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ theme: "light" }));
    });

    it("does not adopt echoed store settings while a save is pending", async () => {
      const onSave = vi.fn().mockResolvedValue(undefined);
      const { rerender } = render(<SettingsPanel settings={defaults} onSave={onSave} />);

      fireEvent.click(screen.getByRole("radio", { name: /light/i }));
      // The store re-emits the (still dark) settings during the window,
      // e.g. because fetchSettings resolved or another field was saved.
      rerender(<SettingsPanel settings={{ ...defaults }} onSave={onSave} />);
      expect(screen.getByRole("radio", { name: /light/i })).toHaveAttribute(
        "aria-checked",
        "true",
      );

      await tick(DEBOUNCE_MS);
      expect(onSave).toHaveBeenCalledTimes(1);
      expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ theme: "light" }));
    });

    it("shows a refusal from the save, whatever it rejects with", async () => {
      const onSave = vi.fn().mockRejectedValue("Git remote is invalid");
      render(<SettingsPanel settings={defaults} onSave={onSave} />);

      const remote = screen.getByLabelText(/remote name/i);
      fireEvent.change(remote, { target: { value: "upstream" } });
      fireEvent.blur(remote);

      await tick(DEBOUNCE_MS);
      expect(screen.getByRole("alert")).toHaveTextContent("Git remote is invalid");
    });

    it("keeps a remote the backend would refuse off the save, with its reason", async () => {
      const onSave = vi.fn().mockResolvedValue(undefined);
      render(<SettingsPanel settings={defaults} onSave={onSave} />);

      const remote = screen.getByLabelText(/remote name/i);
      fireEvent.change(remote, { target: { value: "--bad" } });
      fireEvent.blur(remote);
      await tick(DEBOUNCE_MS);

      expect(onSave).not.toHaveBeenCalled();
      expect(remote).toHaveValue("--bad");
      expect(remote).toHaveAttribute("aria-invalid", "true");
      expect(screen.getByRole("alert")).toHaveTextContent("Git remote must not start with '-'.");
    });

    it("reports a validation error for the final state even when an earlier edit was superseded", async () => {
      const onSave = vi.fn().mockRejectedValue(new Error("Git remote is invalid"));
      render(<SettingsPanel settings={defaults} onSave={onSave} />);

      const remote = screen.getByLabelText(/remote name/i);
      fireEvent.change(remote, { target: { value: "upstream" } });
      fireEvent.blur(remote);
      // A later edit inside the window must not swallow the failure:
      // the coalesced save still carries the remote the backend refuses.
      fireEvent.click(screen.getByRole("radio", { name: /light/i }));

      await tick(DEBOUNCE_MS);
      expect(onSave).toHaveBeenCalledTimes(1);
      expect(onSave).toHaveBeenCalledWith(
        expect.objectContaining({ git_sync_remote: "upstream", theme: "light" }),
      );
      expect(screen.getByRole("alert")).toHaveTextContent("Git remote is invalid");
      expect(screen.getByRole("status")).not.toHaveTextContent(/settings saved/i);
    });

    it("never sends a refused remote, even over an earlier one still being saved", async () => {
      let finishFirst: (() => void) | undefined;
      const onSave = vi
        .fn()
        .mockImplementationOnce(() => new Promise<void>((done) => (finishFirst = done)))
        .mockResolvedValue(undefined);
      render(<SettingsPanel settings={defaults} onSave={onSave} />);
      const remote = screen.getByLabelText(/remote name/i);

      fireEvent.change(remote, { target: { value: "upstream" } });
      fireEvent.blur(remote);
      await tick(DEBOUNCE_MS);
      fireEvent.change(remote, { target: { value: "--bad" } });
      fireEvent.blur(remote);
      fireEvent.click(screen.getByRole("radio", { name: /light/i }));
      await act(async () => finishFirst?.());
      await tick(DEBOUNCE_MS);

      const sent = onSave.mock.calls.map(([settings]) => settings.git_sync_remote);
      expect(sent).not.toContain("--bad");
      expect(onSave).toHaveBeenLastCalledWith(expect.objectContaining({ theme: "light" }));
    });

    it("ignores stale save completions when a newer save fails", async () => {
      let resolveFirst: (() => void) | undefined;
      let rejectSecond: ((error: Error) => void) | undefined;
      const first = new Promise<void>((resolve) => {
        resolveFirst = resolve;
      });
      const second = new Promise<void>((_, reject) => {
        rejectSecond = reject;
      });
      const onSave = vi
        .fn()
        .mockImplementationOnce(() => first)
        .mockImplementationOnce(() => second);
      render(<SettingsPanel settings={defaults} onSave={onSave} />);

      fireEvent.click(screen.getByRole("radio", { name: /light/i }));
      await tick(DEBOUNCE_MS);
      expect(onSave).toHaveBeenCalledTimes(1);

      // Edit while the first save is still in flight: it queues behind
      // it rather than starting a second concurrent save.
      fireEvent.click(screen.getByRole("radio", { name: /dark/i }));
      await tick(DEBOUNCE_MS);
      expect(onSave).toHaveBeenCalledTimes(1);

      resolveFirst?.();
      await tick(0);
      expect(onSave).toHaveBeenCalledTimes(2);
      // The stale first result must not flash "saved" for an outdated state.
      expect(screen.getByRole("status")).not.toHaveTextContent(/settings saved/i);

      rejectSecond?.(new Error("latest write failed"));
      await tick(0);
      expect(screen.getByRole("alert")).toHaveTextContent("latest write failed");
      expect(screen.getByRole("status")).not.toHaveTextContent(/settings saved/i);
    });
  });

  /*
   * The auto-copy-on-selection toggle must default to OFF
   * (so the existing user contract — "highlighting text never silently
   * overwrites my clipboard" — is preserved on first run) and must be
   * exposed as a real `role="switch"` with an accessible name + helpful
   * description, not a hand-rolled checkbox.
   */
  it("renders auto-copy-selection as a labeled, off-by-default switch", () => {
    render(<SettingsPanel settings={defaults} onSave={vi.fn()} />);
    const toggle = screen.getByRole("switch", {
      name: /copy selection to clipboard automatically/i,
    });
    expect(toggle).toHaveAttribute("aria-checked", "false");
    // Must have a description (aria-describedby points at the helper text).
    const describedBy = toggle.getAttribute("aria-describedby");
    expect(describedBy).toBeTruthy();
    const description = document.getElementById(describedBy!);
    expect(description?.textContent).toMatch(/anywhere in the app/i);
    expect(description?.textContent).toMatch(/fields you can type in is never\s+copied/i);
  });

  /*
   * The color-scheme and theme pickers were hand-rolled
   * <button> grids — invisible to AT as a *group*, no arrow-key
   * navigation, no aria-checked. They must now be real WAI-ARIA radio
   * groups so AT announces "Color Scheme (Open Colors), radio group,
   * 8 options, blue selected, 1 of 8" and so keyboard users can
   * arrow between options.
   */
  it("color-scheme picker is a labeled radiogroup with one radio per swatch", () => {
    render(<SettingsPanel settings={defaults} onSave={vi.fn()} />);
    const group = screen.getByRole("radiogroup", {
      name: /color scheme \(open colors\)/i,
    });
    // Each swatch is a role=radio inside the group.
    const radios = within(group).getAllByRole("radio");
    expect(radios.length).toBeGreaterThan(1);
    // Exactly one radio must be aria-checked=true (the current selection).
    const checked = radios.filter((r) => r.getAttribute("aria-checked") === "true");
    expect(checked).toHaveLength(1);
    expect(checked[0]).toHaveAttribute("aria-label", defaults.color_scheme);
  });

  it("theme picker is a labeled radiogroup with dark + light options", () => {
    const themed: AppSettings = { ...defaults, theme: "dark" };
    render(<SettingsPanel settings={themed} onSave={vi.fn()} />);
    const group = screen.getByRole("radiogroup", { name: /^theme$/i });
    const radios = within(group).getAllByRole("radio");
    expect(radios).toHaveLength(2);
    const dark = radios.find((r) => r.textContent?.toLowerCase() === "dark")!;
    const light = radios.find((r) => r.textContent?.toLowerCase() === "light")!;
    expect(dark).toHaveAttribute("aria-checked", "true");
    expect(light).toHaveAttribute("aria-checked", "false");
  });

  it("previews theme changes immediately and persists them after the debounce", async () => {
    const onPreview = vi.fn();
    const onSave = vi.fn().mockResolvedValue(undefined);
    render(
      <SettingsPanel
        settings={{ ...defaults, theme: "dark" }}
        onSave={onSave}
        onPreview={onPreview}
      />,
    );

    fireEvent.click(screen.getByRole("radio", { name: /light/i }));

    expect(onPreview).toHaveBeenCalledWith(
      expect.objectContaining({ theme: "light" }),
    );
    await waitFor(() =>
      expect(onSave).toHaveBeenCalledWith(
        expect.objectContaining({ theme: "light" }),
      ),
    );
  });

  it("clicking a different swatch updates aria-checked and saves the choice", async () => {
    const onSave = vi.fn().mockResolvedValue(undefined);
    render(<SettingsPanel settings={defaults} onSave={onSave} />);
    const group = screen.getByRole("radiogroup", {
      name: /color scheme \(open colors\)/i,
    });
    // Pick the first radio whose label is NOT the current selection.
    const radios = within(group).getAllByRole("radio");
    const target = radios.find(
      (r) => r.getAttribute("aria-label") !== defaults.color_scheme,
    )!;
    const newColor = target.getAttribute("aria-label")!;
    fireEvent.click(target);
    expect(target).toHaveAttribute("aria-checked", "true");
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    expect(onSave.mock.calls[0][0].color_scheme).toBe(newColor);
  });

  /*
   * Keyboard users must be able to navigate the
   * radiogroup with arrow keys (WAI-ARIA Authoring Practices). Radix
   * RadioGroup wires this for free; this test pins the contract so a
   * future swap to a hand-rolled control can't silently regress it.
   */
  /*
   * Keyboard arrow-key navigation across the radiogroup
   * is provided by Radix's RovingFocusGroup (the item registers a
   * document-level keydown listener that arms a ref, then the
   * focus-shift triggered by RovingFocusGroup invokes `onFocus` →
   * `click()` to actually check the new item). That handshake is
   * proven by Radix's own test suite and is not meaningfully
   * re-testable in jsdom without re-implementing Radix's collection
   * registration timing. We assert the *structural* a11y contract
   * here (role=radiogroup, role=radio, aria-checked, accessible name,
   * click semantics) which is what the hand-rolled <button> grid
   * silently violated; the keyboard contract is inherited from the
   * Radix primitive we now compose.
   */

  /*
   * Each settings section is now a
   * role=group with aria-labelledby pointing at its <h3> heading.
   * Sighted users see a heading; AT users hear "Layout group" /
   * "Git Sync group" when navigating into a section, which gives
   * the cluster of selects/inputs the same parent context.
   * Layout + Git Sync also carry aria-describedby so the intro
   * <p> is announced as the group description.
   */
  it("wraps each settings cluster in a labelled group", () => {
    render(
      <SettingsPanel
        settings={defaults}
        onSave={vi.fn(async () => {})}
      />,
    );
    // One labelled group per heading; the headings ('Font',
    // 'Theme', 'Layout', 'Look', 'Behavior', 'Git Sync', plus the color
    // scheme) all expose accessible names.
    expect(screen.getByRole("group", { name: /^font$/i })).toBeInTheDocument();
    expect(screen.getByRole("group", { name: /^layout$/i })).toBeInTheDocument();
    expect(
      screen.getByRole("group", { name: /^look$/i }),
    ).toBeInTheDocument();
    expect(screen.getByRole("group", { name: /^behavior$/i })).toBeInTheDocument();
    expect(
      screen.getByRole("group", { name: /^git sync$/i }),
    ).toBeInTheDocument();

    // A section's explanation, behind its "?", still reaches AT through the group.
    const sessions = screen.getByRole("group", { name: /^sessions$/i });
    expect(sessions).toHaveAccessibleDescription(/lost connection/i);
  });

  /*
   * The success status text used to rely on
   * green color alone. Per AGENTS.md ('color is supplementary'),
   * a leading checkmark glyph is required so colorblind users get
   * the same affirmative cue. The Check icon is decorative
   * (aria-hidden) because the role=status text already carries
   * the meaning to AT.
   */
  it("renders a leading check glyph next to the saved-status text", async () => {
    const onSave = vi.fn(async () => {});
    render(<SettingsPanel settings={defaults} onSave={onSave} />);

    fireEvent.click(screen.getByRole("radio", { name: /light/i }));
    await waitFor(() => expect(onSave).toHaveBeenCalled());

    // The role=status region is always mounted; "Settings saved" replaces
    // "Saving…" once the save resolves, so wait for the text rather than
    // asserting right after the first render.
    const status = screen.getByRole("status");
    await waitFor(() => expect(status).toHaveTextContent(/settings saved/i));
    // The status row should contain a decorative SVG (the lucide
    // Check glyph). svg elements are not exposed to AT but are
    // present in the DOM.
    expect(status.querySelector("svg")).not.toBeNull();
  });

  describe("external changes during the debounce window", () => {
    beforeEach(() => {
      vi.useFakeTimers();
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    it("saves the store's newer value for keys the panel did not touch", async () => {
      const onSave = vi.fn().mockResolvedValue(undefined);
      const { rerender } = render(<SettingsPanel settings={defaults} onSave={onSave} />);
      fireEvent.click(screen.getByRole("switch", { name: /copy selection to clipboard/i }));
      // A shortcut (or another writer) flips the theme while our save waits.
      rerender(<SettingsPanel settings={{ ...defaults, theme: "light" }} onSave={onSave} />);
      await tick(DEBOUNCE_MS + 10);
      expect(onSave).toHaveBeenCalledTimes(1);
      expect(onSave.mock.calls[0][0]).toMatchObject({
        theme: "light",
        auto_copy_selection: true,
      });
    });
  });

  /** The real store, over a fake `save_settings`, and a panel bound to it. */
  async function withRealStore(saveSettings: (settings: AppSettings) => Promise<AppSettings>) {
    const { invoke } = await import("@tauri-apps/api/core");
    const { useSettingsStore } = await import("@/store/useSettingsStore");
    vi.mocked(invoke).mockImplementation(async (_command, args) =>
      saveSettings((args as { settings: AppSettings }).settings),
    );
    useSettingsStore.setState({ settings: defaults, loaded: true });
    const save = useSettingsStore.getState().saveSettings;
    function Host() {
      const settings = useSettingsStore((state) => state.settings);
      return <SettingsPanel settings={settings} onSave={async (next) => void (await save(next))} />;
    }
    return { invoke, save, stored: () => useSettingsStore.getState().settings, Host };
  }

  /*
   * With the real store: what a save sent comes back as the new settings while
   * the panel still counts that save as running.
   */
  it("does not send a value changed elsewhere back with the next edit", async () => {
    const { invoke, save, stored, Host } = await withRealStore(async (settings) => {
      await new Promise((done) => setTimeout(done, 20));
      return settings;
    });
    const wait = (ms: number) => act(() => new Promise<void>((done) => setTimeout(done, ms)));
    const autoCopy = () => screen.getByRole("switch", { name: /copy selection to clipboard/i });
    render(<Host />);

    fireEvent.click(autoCopy());
    await wait(100);
    // A sidebar reorder, say, inside the debounce window.
    await act(async () => void (await save({ ...defaults, theme: "light", sidebar_top: ["scripts"] })));
    await wait(DEBOUNCE_MS + 100);
    fireEvent.click(autoCopy());
    // The save lands after the debounce and its 20 ms: waited for, as a loaded run is slower.
    await waitFor(() =>
      expect(stored()).toMatchObject({
        theme: "light",
        sidebar_top: ["scripts"],
        auto_copy_selection: false,
      }),
    );
    vi.mocked(invoke).mockReset();
  });

  it("keeps what was entered when the store takes back a refused save", async () => {
    const { invoke, Host } = await withRealStore(async () => {
      await new Promise((done) => setTimeout(done, 20));
      throw "Git remote is invalid";
    });
    render(<Host />);

    const autoCopy = screen.getByRole("switch", { name: /copy selection to clipboard/i });
    fireEvent.click(autoCopy);
    await act(() => new Promise<void>((done) => setTimeout(done, DEBOUNCE_MS + 100)));

    expect(screen.getByRole("alert")).toHaveTextContent("Git remote is invalid");
    expect(autoCopy).toHaveAttribute("aria-checked", "true");
    vi.mocked(invoke).mockReset();
  });

  /** The real store, and a backend that refuses a relative log folder as Rust does. */
  async function withStoreRefusingRelativeFolders() {
    // jsdom's user agent names "darwin", which reads as Windows.
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Macintosh");
    const store = await withRealStore(async (settings) => {
      if (settings.session_log_dir && !settings.session_log_dir.startsWith("/")) {
        throw "The session log folder must be an absolute path";
      }
      return settings;
    });
    const wait = () => act(() => new Promise<void>((done) => setTimeout(done, DEBOUNCE_MS + 100)));
    return { ...store, wait };
  }

  it("a refused log folder does not hold back the next setting", async () => {
    const { invoke, stored, Host, wait } = await withStoreRefusingRelativeFolders();
    render(<Host />);
    const folder = screen.getByTestId("settings-session-log-dir");

    fireEvent.change(folder, { target: { value: "logs" } });
    fireEvent.blur(folder);
    await wait();
    expect(screen.getByText("The session log folder must be an absolute path")).toBeInTheDocument();
    expect(folder).toHaveValue("logs");

    fireEvent.click(screen.getByRole("switch", { name: /copy selection to clipboard/i }));
    await wait();

    expect(folder).toHaveValue("logs");
    expect(folder).toHaveAttribute("aria-invalid", "true");
    expect(stored().auto_copy_selection).toBe(true);
    expect(stored().session_log_dir).toBeUndefined();
    vi.mocked(invoke).mockReset();
    vi.restoreAllMocks();
  });

  it("saves a typed log folder when the panel goes away without a blur", async () => {
    const { invoke, stored, Host, wait } = await withStoreRefusingRelativeFolders();
    const { unmount } = render(<Host />);

    fireEvent.change(screen.getByTestId("settings-session-log-dir"), {
      target: { value: "/var/log/ssix" },
    });
    unmount();
    await wait();

    expect(stored().session_log_dir).toBe("/var/log/ssix");
    vi.mocked(invoke).mockReset();
    vi.restoreAllMocks();
  });

  /*
   * Folders is a Connections layout: the other two lists have no tree, and
   * `save_settings` refuses the value for them.
   */
  it("shows or hides each sidebar button but Connections", () => {
    const onSave = vi.fn();
    render(<SettingsPanel settings={{ ...defaults, sidebar_hidden: ["logs"] }} onSave={onSave} />);
    const sidebar = screen.getByRole("group", { name: /^sidebar$/i });
    expect(within(sidebar).queryByRole("switch", { name: /connections/i })).toBeNull();
    expect(within(sidebar).getByRole("switch", { name: "Show Logs" })).not.toBeChecked();
    expect(within(sidebar).getByRole("switch", { name: "Show Snippets" })).toBeChecked();
    expect(sidebar).toHaveAccessibleDescription(/drag it to move it/);
  });

  it("offers the Folders layout for connections only", () => {
    // What Radix Select asks of an element, and jsdom does not have.
    Element.prototype.hasPointerCapture = () => false;
    Element.prototype.scrollIntoView = () => {};
    const onSave = vi.fn();
    render(<SettingsPanel settings={defaults} onSave={onSave} />);
    const open = (label: string) => fireEvent.keyDown(screen.getByLabelText(label), { key: "Enter" });

    open("Credentials");
    expect(screen.getByRole("option", { name: "Tiles" })).toBeInTheDocument();
    expect(screen.queryByRole("option", { name: "Folders" })).toBeNull();
    fireEvent.keyDown(screen.getByRole("listbox"), { key: "Escape" });

    open("Port forwards");
    expect(screen.getByRole("option", { name: "Tiles" })).toBeInTheDocument();
    expect(screen.queryByRole("option", { name: "Folders" })).toBeNull();
    fireEvent.keyDown(screen.getByRole("listbox"), { key: "Escape" });

    open("Connections");
    fireEvent.click(screen.getByRole("option", { name: "Folders" }));
    expect(screen.getByLabelText("Connections")).toHaveTextContent("Folders");
  });
});
