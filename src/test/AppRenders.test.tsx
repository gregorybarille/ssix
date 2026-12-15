import { describe, expect, it, vi } from "vitest";
import { act, fireEvent, render } from "@testing-library/react";
import App from "@/App";
import type { ForwardSession } from "@/components/views/PortForwardsView";
import { usePortForwardsStore } from "@/store/usePortForwardsStore";
import { useSettingsStore } from "@/store/useSettingsStore";
import { useUpdateStore } from "@/store/useUpdateStore";
import { useViewStore } from "@/store/useViewStore";
import type { SettingsSaveFailure } from "@/components/app/Sidebar";

// A child of App that takes the count, and is not memoised: its renders are App's.
const sidebar = vi.hoisted(() => ({
  renders: 0,
  forwardCount: -1,
  onSettingsSaved: undefined as undefined | ((failure: SettingsSaveFailure | null) => void),
}));
vi.mock("@/components/app/Sidebar", () => ({
  Sidebar: ({ forwardCount, onSettingsSaved }: {
    forwardCount: number;
    onSettingsSaved: (failure: SettingsSaveFailure | null) => void;
  }) => {
    sidebar.renders += 1;
    sidebar.forwardCount = forwardCount;
    sidebar.onSettingsSaved = onSettingsSaved;
    return null;
  },
}));
// Never settles by default: the stores stay on their defaults.
const invoke = vi.hoisted(() => vi.fn((..._args: unknown[]) => new Promise(() => {})));
vi.mock("@/lib/tauri", () => ({ invoke }));

const forward = (sessionId: string, bytesSent = 0) =>
  ({ sessionId, connectionName: "f", connection: { id: sessionId }, bytesSent }) as ForwardSession;

describe("App renders", () => {
  it("re-renders for a change in the number of forwards, not for their traffic", () => {
    usePortForwardsStore.setState({ sessions: [forward("a")] });
    render(<App />);
    expect(sidebar.forwardCount).toBe(1);
    const rendered = sidebar.renders;

    act(() => usePortForwardsStore.setState({ sessions: [forward("a", 1024)] }));
    expect(sidebar.renders).toBe(rendered);

    act(() => usePortForwardsStore.setState({ sessions: [forward("a", 1024), forward("b")] }));
    expect(sidebar.forwardCount).toBe(2);
  });

  it("checks for updates once settings load, only when they say so", () => {
    const check = vi.fn(async () => {});
    const realCheck = useUpdateStore.getState().check;
    useUpdateStore.setState({ check });
    const initial = useSettingsStore.getState();
    act(() => useSettingsStore.setState({ loaded: false }));
    const { unmount } = render(<App />);
    expect(check).not.toHaveBeenCalled();
    act(() => useSettingsStore.setState({ loaded: true, settings: { ...initial.settings, update_check: false } }));
    expect(check).not.toHaveBeenCalled();
    act(() => useSettingsStore.setState({ settings: { ...initial.settings, update_check: true } }));
    act(() => useSettingsStore.setState({ settings: { ...initial.settings, update_check: true, font_size: 15 } }));
    expect(check).toHaveBeenCalledTimes(1);
    unmount();
    act(() => useSettingsStore.setState({ loaded: initial.loaded, settings: initial.settings }));
    useUpdateStore.setState({ check: realCheck });
  });

  it("says in every view that settings changes are not saved while they failed to load", () => {
    const { getByTestId } = render(<App />);
    act(() => useSettingsStore.setState({ error: "data.json is not valid SSIX data" }));
    expect(getByTestId("settings-load-error")).toHaveTextContent(/not saved until they load/);
    act(() => useSettingsStore.setState({ error: null }));
  });

  it("says a layout change was not saved while settings have not loaded yet", async () => {
    const { getByTestId, queryByTestId } = render(<App />);
    expect(queryByTestId("settings-save-error")).toBeNull();
    fireEvent.click(getByTestId("layout-toggle-tile"));
    await act(async () => {});
    expect(getByTestId("settings-save-error")).toHaveTextContent(
      /^Could not save the layout: Settings are not saved/,
    );
  });

  it("retries a refused layout save from its banner, which then goes", async () => {
    const initialSave = useSettingsStore.getState().saveSettings;
    const save = vi.fn().mockRejectedValueOnce(new Error("disk full")).mockResolvedValue(undefined);
    useSettingsStore.setState({ saveSettings: save });
    try {
      const { getByTestId, queryByTestId } = render(<App />);
      fireEvent.click(getByTestId("layout-toggle-tile"));
      await act(async () => {});
      expect(getByTestId("settings-save-error")).toHaveTextContent("Could not save the layout: disk full");
      fireEvent.click(getByTestId("settings-save-error-retry"));
      await act(async () => {});
      expect(save).toHaveBeenCalledTimes(2);
      expect(save.mock.calls[1][0]).toMatchObject({ connection_layout: "tile" });
      expect(queryByTestId("settings-save-error")).toBeNull();
    } finally {
      useSettingsStore.setState({ saveSettings: initialSave });
    }
  });

  it("keeps a refused save's banner when a save of the other kind succeeds", async () => {
    const initialSave = useSettingsStore.getState().saveSettings;
    const save = vi.fn().mockRejectedValueOnce(new Error("disk full")).mockResolvedValue(undefined);
    useSettingsStore.setState({ saveSettings: save });
    try {
      const { getByTestId, queryByTestId } = render(<App />);
      fireEvent.click(getByTestId("layout-toggle-tile"));
      await act(async () => {});
      act(() => sidebar.onSettingsSaved?.(null));
      expect(getByTestId("settings-save-error")).toHaveTextContent("Could not save the layout: disk full");

      act(() => sidebar.onSettingsSaved?.({ message: "Could not save the sidebar order: x", retry: vi.fn() }));
      fireEvent.click(getByTestId("layout-toggle-list"));
      await act(async () => {});
      expect(getByTestId("settings-save-error")).toHaveTextContent("Could not save the sidebar order: x");
      act(() => sidebar.onSettingsSaved?.(null));
      expect(queryByTestId("settings-save-error")).toBeNull();
    } finally {
      useSettingsStore.setState({ saveSettings: initialSave });
    }
  });

  it("keeps a refused layout's banner when another list's layout is saved", async () => {
    const initialSave = useSettingsStore.getState().saveSettings;
    const save = vi.fn().mockRejectedValueOnce(new Error("disk full")).mockResolvedValue(undefined);
    useSettingsStore.setState({ saveSettings: save });
    try {
      const { getByTestId } = render(<App />);
      fireEvent.click(getByTestId("layout-toggle-tile"));
      await act(async () => {});
      act(() => useViewStore.getState().setView("credentials"));
      fireEvent.click(getByTestId("layout-toggle-list"));
      await act(async () => {});
      expect(save.mock.calls[1][0]).toMatchObject({ credential_layout: "list" });
      expect(getByTestId("settings-save-error")).toHaveTextContent("Could not save the layout: disk full");
    } finally {
      useSettingsStore.setState({ saveSettings: initialSave });
      act(() => useViewStore.getState().setView("connections"));
    }
  });

  it("drops a save error once settings load, so its Retry cannot write over them", async () => {
    const { getByTestId, queryByTestId } = render(<App />);
    act(() => useSettingsStore.setState({ error: "data.json is not valid SSIX data" }));
    fireEvent.click(getByTestId("layout-toggle-tile"));
    await act(async () => {});
    // A backup restore reloads the settings.
    invoke.mockResolvedValueOnce(useSettingsStore.getState().settings);
    await act(() => useSettingsStore.getState().fetchSettings());
    expect(queryByTestId("settings-load-error")).toBeNull();
    expect(queryByTestId("settings-save-error")).toBeNull();
    useSettingsStore.setState({ loaded: false });
  });

  it("shows only the load banner for a layout change while settings failed to load", async () => {
    const { getByTestId, queryByTestId } = render(<App />);
    act(() => useSettingsStore.setState({ error: "data.json is not valid SSIX data" }));
    fireEvent.click(getByTestId("layout-toggle-tile"));
    await act(async () => {});
    expect(getByTestId("settings-load-error")).toBeInTheDocument();
    expect(queryByTestId("settings-save-error")).toBeNull();
    act(() => useSettingsStore.setState({ error: null }));
  });

  it("hears the window's close requests, so closing can ask first", async () => {
    const { onCloseRequested } = (globalThis as unknown as {
      __windowMocks: { onCloseRequested: ReturnType<typeof vi.fn> };
    }).__windowMocks;
    onCloseRequested.mockClear();
    render(<App />);
    await act(async () => {});
    expect(onCloseRequested).toHaveBeenCalledTimes(1);
  });

  it("copies a selection anywhere in the app when the setting is on", () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    useSettingsStore.setState((s) => ({ settings: { ...s.settings, auto_copy_selection: true } }));
    render(<App />);

    const text = document.body.appendChild(document.createElement("p"));
    text.textContent = "db.example.com";
    window.getSelection()?.selectAllChildren(text);
    fireEvent.pointerUp(text);
    expect(writeText).toHaveBeenCalledExactlyOnceWith("db.example.com");

    text.remove();
    useSettingsStore.setState((s) => ({ settings: { ...s.settings, auto_copy_selection: false } }));
  });
});
