import { describe, it, expect, vi, beforeEach } from "vitest";
import { useSettingsStore } from "@/store/useSettingsStore";
import { invoke } from "@/lib/tauri";
import type { AppSettings } from "@/types";

vi.mock("@/lib/tauri", () => ({
  invoke: vi.fn(),
}));

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe("useSettingsStore before the settings loaded", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useSettingsStore.setState({ loaded: false, error: null });
  });

  it("saves nothing over the stored settings while get_settings has failed", async () => {
    vi.mocked(invoke).mockRejectedValueOnce("data.json is not valid SSIX data");
    await useSettingsStore.getState().fetchSettings();
    const before = useSettingsStore.getState().settings;

    // A layout toggle or a sidebar reorder saves the whole object.
    await expect(
      useSettingsStore.getState().saveSettings({ ...before, connection_layout: "folders" }),
    ).rejects.toMatch(/not loaded/);
    expect(invoke).not.toHaveBeenCalledWith("save_settings", expect.anything());
    expect(useSettingsStore.getState().settings).toBe(before);
  });

  it("saves again once a retry loaded them", async () => {
    const stored = { ...useSettingsStore.getState().settings, font_size: 18 };
    vi.mocked(invoke).mockResolvedValueOnce(stored).mockImplementationOnce(async (_cmd, args) =>
      (args as { settings: AppSettings }).settings,
    );
    await useSettingsStore.getState().fetchSettings();
    await useSettingsStore.getState().saveSettings({ ...stored, connection_layout: "folders" });
    expect(invoke).toHaveBeenCalledWith("save_settings", {
      settings: { ...stored, connection_layout: "folders" },
      base: stored,
    });
  });
});

describe("useSettingsStore.saveSettings", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useSettingsStore.setState({ loaded: true });
  });

  it("applies the new settings optimistically, then adopts the saved result", async () => {
    const pending = deferred<AppSettings>();
    vi.mocked(invoke).mockReturnValueOnce(pending.promise);
    const before = useSettingsStore.getState().settings;
    const next = { ...before, theme: "light" as const };

    const save = useSettingsStore.getState().saveSettings(next);
    expect(useSettingsStore.getState().settings.theme).toBe("light");

    pending.resolve({ ...next, font_size: 16 });
    await save;
    expect(useSettingsStore.getState().settings.font_size).toBe(16);
  });

  it("a refused save does not take back a later one", async () => {
    const first = deferred<AppSettings>();
    const second = deferred<AppSettings>();
    vi.mocked(invoke).mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    const before = useSettingsStore.getState().settings;
    const { saveSettings } = useSettingsStore.getState();

    const a = saveSettings({ ...before, theme: "light" });
    const b = saveSettings({ ...before, theme: "light", font_size: before.font_size + 1 });
    first.reject("refused");
    await a.catch(() => {});
    second.resolve({ ...before, theme: "light", font_size: before.font_size + 1 });
    await b;

    expect(useSettingsStore.getState().settings.font_size).toBe(before.font_size + 1);
    useSettingsStore.setState({ settings: before });
  });

  it("sends a save only once the one before it has come back", async () => {
    const first = deferred<AppSettings>();
    const before = useSettingsStore.getState().settings;
    const a = { ...before, theme: "light" as const };
    const b = { ...a, connection_layout: "folders" as const };
    vi.mocked(invoke).mockReturnValueOnce(first.promise).mockResolvedValueOnce(b);
    const { saveSettings } = useSettingsStore.getState();

    const savingA = saveSettings(a);
    const savingB = saveSettings(b);
    await Promise.resolve();
    await Promise.resolve();
    expect(invoke).toHaveBeenCalledTimes(1);
    first.resolve(a);
    await Promise.all([savingA, savingB]);
    expect(invoke).toHaveBeenNthCalledWith(2, "save_settings", { settings: b, base: a });
    expect(useSettingsStore.getState().settings).toEqual(b);
    useSettingsStore.setState({ settings: before });
  });

  it("sends what the change started from, so only changed keys are written", async () => {
    const before = useSettingsStore.getState().settings;
    const next = { ...before, theme: "light" as const };
    vi.mocked(invoke).mockResolvedValueOnce(next);

    await useSettingsStore.getState().saveSettings(next);
    expect(invoke).toHaveBeenCalledWith("save_settings", { settings: next, base: before });
    useSettingsStore.setState({ settings: before });
  });

  it("restores the previous settings when the backend rejects the save", async () => {
    vi.mocked(invoke).mockRejectedValueOnce(new Error("Git remote must not start with '-'."));
    const before = useSettingsStore.getState().settings;
    const next = { ...before, git_sync_remote: "-f" };

    await expect(useSettingsStore.getState().saveSettings(next)).rejects.toThrow(/Git remote/);
    expect(useSettingsStore.getState().settings).toEqual(before);
  });
});
