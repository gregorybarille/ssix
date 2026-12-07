import React, { useEffect } from "react";
import { AppSettings } from "@/types";
import { Separator } from "./ui/separator";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "./ui/tabs";
import { Check } from "lucide-react";
import { useUpdateStore } from "@/store/useUpdateStore";
import { cn } from "@/lib/utils";
import { useDebouncedCallback } from "@/hooks/useDebouncedCallback";
import { errorMessage } from "@/lib/errors";
import { settingErrors } from "@/lib/settingsValidation";
import { AboutSection } from "./settings/AboutSection";
import { AppearanceSection } from "./settings/AppearanceSection";
import { BackupsSection } from "./settings/BackupsSection";
import { GitSyncSection } from "./settings/GitSyncSection";
import { SecuritySection } from "./settings/SecuritySection";
import { SessionSection } from "./settings/SessionSection";
import { FilesSection } from "./settings/FilesSection";
import { TerminalSection } from "./settings/TerminalSection";
import type { SettingsSectionProps } from "./settings/section";

/**
 * How long the panel waits after the last edit before writing to disk.
 * Rapid edits (toggling several switches, clicking through swatches,
 * blurring a text field and picking a select) coalesce into a single
 * `save_settings` call carrying the final form state.
 */
const SETTINGS_SAVE_DEBOUNCE_MS = 300;

interface SettingsPanelProps {
  settings: AppSettings;
  onSave: (settings: AppSettings) => Promise<void>;
  onPreview?: (settings: AppSettings) => void;
}

/** The tab Settings opened at last, while the app runs. */
let lastTab = "appearance";

/** The tab each key `settingErrors` can refuse is set in. */
const ERROR_TABS: Partial<Record<keyof AppSettings, string>> = {
  git_sync_remote: "sync",
  git_sync_branch: "sync",
  session_log_dir: "sessions",
};

export function SettingsPanel({ settings, onSave, onPreview }: SettingsPanelProps) {
  const [tab, setTab] = React.useState(lastTab);
  const updateNewer = useUpdateStore((s) => s.result?.newer === true);
  const [form, setForm] = React.useState(settings);
  const [savedAt, setSavedAt] = React.useState(0);
  const [saveError, setSaveError] = React.useState<string | null>(null);
  // A value the backend would refuse stays on screen with its reason, and is
  // never sent: sent, it would go out again with every later setting.
  const [fieldErrors, setFieldErrors] = React.useState<SettingsSectionProps["errors"]>({});
  const fieldErrorsRef = React.useRef(fieldErrors);
  fieldErrorsRef.current = fieldErrors;
  const latestSaveVersionRef = React.useRef(0);
  const pendingSaveRef = React.useRef<AppSettings | null>(null);
  const isSavingRef = React.useRef(false);
  // Keys the user changed since the last successful save, and the latest
  // settings seen from the store. A save sends the store's current values
  // plus only our dirty keys, so a change made elsewhere during the
  // debounce window (a shortcut toggling the theme) is never overwritten
  // by our stale snapshot of the whole form.
  const dirtyKeysRef = React.useRef<Set<keyof AppSettings>>(new Set());
  const storeSettingsRef = React.useRef(settings);
  storeSettingsRef.current = settings;

  // Adopt settings from the store only while nothing of ours is in
  // flight or waiting on the debounce timer: each saved value echoes
  // back through this prop, and taking it while a newer edit is queued
  // would clobber what the user typed.
  // Meanwhile a change made elsewhere (a sidebar reorder) is still taken, key
  // by key, where the form shows what the store had: left out, the next edit
  // would send the old value back as if the user had picked it. Never a key
  // being saved: the store puts its old value back when a save is refused, and
  // what the user entered stays on screen beside the error.
  const seenSettingsRef = React.useRef(settings);
  useEffect(() => {
    const seen = seenSettingsRef.current;
    seenSettingsRef.current = settings;
    if (!isSavingRef.current && !pendingSaveRef.current) {
      // A refused value stays beside its error until it is typed again.
      setForm((form) => {
        const next: Record<string, unknown> = { ...settings };
        for (const key of Object.keys(fieldErrorsRef.current)) next[key] = form[key as keyof AppSettings];
        return next as unknown as AppSettings;
      });
      return;
    }
    setForm((form) => {
      const changedElsewhere = (Object.keys(settings) as (keyof AppSettings)[]).filter(
        (key) =>
          settings[key] !== seen[key] &&
          form[key] === seen[key] &&
          !dirtyKeysRef.current.has(key),
      );
      if (changedElsewhere.length === 0) return form;
      const next: Record<string, unknown> = { ...form };
      for (const key of changedElsewhere) next[key] = settings[key];
      return next as unknown as AppSettings;
    });
  }, [settings]);

  const [savedVisible, setSavedVisible] = React.useState(false);
  useEffect(() => {
    if (!savedAt) return;
    setSavedVisible(true);
    const id = setTimeout(() => setSavedVisible(false), 2000);
    return () => clearTimeout(id);
  }, [savedAt]);

  const processSaveQueue = React.useCallback(async () => {
    while (pendingSaveRef.current) {
      const pending = pendingSaveRef.current;
      const saveVersion = latestSaveVersionRef.current;
      pendingSaveRef.current = null;
      const toSave = { ...storeSettingsRef.current };
      for (const key of dirtyKeysRef.current) {
        (toSave as Record<string, unknown>)[key] = pending[key];
      }
      try {
        await onSave(toSave);
        if (saveVersion === latestSaveVersionRef.current) {
          dirtyKeysRef.current.clear();
          setSavedAt(Date.now());
        }
      } catch (error) {
        if (saveVersion !== latestSaveVersionRef.current) continue;
        setSaveError(errorMessage(error).trim() || "Failed to save settings.");
      }
    }
    isSavingRef.current = false;
  }, [onSave]);

  // Kick the queue. While a save is in flight the loop in
  // processSaveQueue picks up pendingSaveRef by itself, so this is a
  // no-op; only the version check decides whose result is shown.
  const startSave = React.useCallback(() => {
    if (isSavingRef.current || !pendingSaveRef.current) return;
    isSavingRef.current = true;
    void processSaveQueue();
  }, [processSaveQueue]);

  // Debounced start. pendingSaveRef always holds the full, latest form
  // state, so whichever edit ends the burst is what gets persisted, and a
  // refusal surfaces for that final state. Unmount (closing the panel)
  // flushes synchronously so the last value is never lost.
  const scheduleSave = useDebouncedCallback(startSave, SETTINGS_SAVE_DEBOUNCE_MS, {
    onUnmount: "flush",
  });

  // Losing the window (another app, hide, quit) is a natural "I'm
  // done editing" point and cheap to hook; flush rather than wait.
  useEffect(() => {
    const flush = () => scheduleSave.flush();
    const onVisibility = () => {
      if (document.visibilityState === "hidden") flush();
    };
    window.addEventListener("blur", flush);
    window.addEventListener("pagehide", flush);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.removeEventListener("blur", flush);
      window.removeEventListener("pagehide", flush);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [scheduleSave]);

  // Only the keys this edit changed: another key the form holds may be one
  // that was not sent on purpose.
  const queueSave = (next: AppSettings, keys: (keyof AppSettings)[]) => {
    for (const key of keys) {
      if (next[key] !== storeSettingsRef.current[key]) dirtyKeysRef.current.add(key);
    }
    // Nothing differs from what is stored (a field left unchanged): no write,
    // and no "Settings saved!".
    if (dirtyKeysRef.current.size === 0) return;
    latestSaveVersionRef.current += 1;
    pendingSaveRef.current = next;
    setSaveError(null);
    scheduleSave();
  };

  // What every section under `settings/` edits the form through. Each takes
  // only the keys it changes; `form` here is the state of the current render.
  const section: SettingsSectionProps = {
    form,
    errors: fieldErrors,
    applySettings: (partial) => {
      const next = { ...form, ...partial };
      setForm(next);
      onPreview?.(next);
      queueSave(next, Object.keys(partial) as (keyof AppSettings)[]);
    },
    commitTextSettings: (partial) => {
      const next = { ...form, ...partial };
      setForm(next);
      const errors = settingErrors(partial);
      const keys = Object.keys(partial) as (keyof AppSettings)[];
      setFieldErrors((shown) => {
        const left = { ...shown };
        for (const key of keys) delete left[key];
        return { ...left, ...errors };
      });
      // An earlier value of a refused key may still be waiting to be sent.
      for (const key of keys) if (errors[key]) dirtyKeysRef.current.delete(key);
      const valid = keys.filter((key) => !errors[key]);
      if (valid.length > 0) queueSave(next, valid);
    },
  };

  // A refused value stays under its field, which may be in a tab not open: the tab says so.
  const refused = new Set(
    (Object.keys(fieldErrors) as (keyof AppSettings)[]).map((key) => ERROR_TABS[key]),
  );
  const tabs: { id: string; label: string; content: React.ReactNode }[] = [
    { id: "appearance", label: "Appearance", content: <AppearanceSection {...section} /> },
    { id: "terminal", label: "Terminal", content: <TerminalSection {...section} /> },
    { id: "sessions", label: "Sessions", content: <SessionSection {...section} /> },
    { id: "files", label: "Files", content: <FilesSection {...section} /> },
    {
      id: "sync",
      label: "Sync and backups",
      content: (
        <>
          <GitSyncSection {...section} />
          <Separator />
          <BackupsSection {...section} />
        </>
      ),
    },
    { id: "security", label: "Security", content: <SecuritySection /> },
    { id: "about", label: "About", content: <AboutSection {...section} /> },
  ];

  return (
    <div className="space-y-6 p-6" data-testid="settings-panel">
      <h2 className="text-lg font-semibold">Settings</h2>
      <Tabs
        value={tab}
        onValueChange={(next) => {
          lastTab = next;
          setTab(next);
        }}
        orientation="vertical"
        className="flex-row items-start gap-6"
      >
        <TabsList
          aria-label="Settings categories"
          className="sticky top-0 w-40 shrink-0 bg-transparent p-0"
        >
          {tabs.map(({ id, label }) => {
            const error = refused.has(id);
            const update = id === "about" && updateNewer;
            return (
              <TabsTrigger
                key={id}
                value={id}
                // A list down the side, not a segmented control: no dividers between tabs.
                className={cn(
                  "h-8 flex-none border! data-[state=inactive]:border-transparent!",
                  "data-[state=active]:border-primary/60!",
                )}
                data-testid={`settings-tab-${id}`}
              >
                {label}
                {(error || update) && (
                  <span
                    aria-hidden="true"
                    className={cn("h-1.5 w-1.5 rounded-full", error ? "bg-destructive" : "bg-primary")}
                    data-testid={`settings-tab-${id}-mark`}
                  />
                )}
                {error && <span className="sr-only">, has an error</span>}
                {update && <span className="sr-only">, update available</span>}
              </TabsTrigger>
            );
          })}
        </TabsList>
        {tabs.map(({ id, content }) => (
          // Every tab stays mounted, so a field keeps what is typed in it while
          // another tab is open; only the open one shows.
          <TabsContent
            key={id}
            value={id}
            forceMount
            // A panel that starts with a control needs no Tab stop of its own;
            // About starts with text (version, author), which Tab must reach.
            tabIndex={id === "about" ? 0 : -1}
            className="min-w-0 space-y-6 data-[state=inactive]:hidden"
            data-testid={`settings-panel-${id}`}
          >
            {content}
          </TabsContent>
        ))}
      </Tabs>

      {/*
        P2-A11: announce save success to screen readers. role=status
        + aria-live=polite is the standard "transient confirmation"
        pattern; visual color alone is invisible to AT and to color-
        blind users on this background.
      */}
      <span
        role="status"
        aria-live="polite"
        className="text-sm text-green-600 dark:text-green-400 inline-flex items-center gap-1.5"
        data-testid="settings-saved-status"
      >
        {savedVisible && (
          <>
            <Check aria-hidden="true" className="h-3.5 w-3.5" />
            Settings saved!
          </>
        )}
      </span>
      {saveError && (
        <p role="alert" className="text-sm text-destructive">
          {saveError}
        </p>
      )}
    </div>
  );
}
