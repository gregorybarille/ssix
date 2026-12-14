/**
 * Thin wrapper around `@tauri-apps/plugin-dialog`'s file picker.
 *
 * Lazily imports the plugin so unit tests (which mock this module) never
 * touch the Tauri runtime. Returns `null` when the user cancels the dialog
 * or when the dialog plugin isn't available (non-Tauri context, e.g.
 * Storybook or a future web build).
 */
interface PickFileOptions {
  /** Window title for the native dialog. */
  title?: string;
  /** Initial directory (absolute path). When omitted the OS default is used. */
  defaultPath?: string;
  /** File-extension filters, passed to the native dialog as given. */
  filters?: Array<{ name: string; extensions: string[] }>;
}

export async function pickFile(options: PickFileOptions = {}): Promise<string | null> {
  const [path] = await pickPaths(options);
  return path ?? null;
}

/**
 * Pick folders (`directory`) or files on this computer, several when
 * `multiple`. An empty list when the user cancels or there is no dialog.
 */
export async function pickPaths(
  options: PickFileOptions & { directory?: boolean; multiple?: boolean } = {},
): Promise<string[]> {
  try {
    const dialog = await import("@tauri-apps/plugin-dialog");
    const result = await dialog.open({
      multiple: options.multiple ?? false,
      directory: options.directory ?? false,
      title: options.title,
      defaultPath: options.defaultPath,
      filters: options.filters,
    });
    // Cancel gives null; one path a string, several an array.
    if (Array.isArray(result)) return result.filter((path) => typeof path === "string");
    return typeof result === "string" ? [result] : [];
  } catch {
    // Plugin unavailable (non-Tauri context) or the user denied it: no selection,
    // so callers can fall back to manual entry.
    return [];
  }
}

/**
 * Where to save a new file on this computer; null when cancelled or there is
 * no dialog. The native dialog asks before overwriting a file.
 */
export async function pickSavePath(options: PickFileOptions = {}): Promise<string | null> {
  try {
    const dialog = await import("@tauri-apps/plugin-dialog");
    const result = await dialog.save({
      title: options.title,
      defaultPath: options.defaultPath,
      filters: options.filters,
    });
    return typeof result === "string" ? result : null;
  } catch {
    return null;
  }
}
