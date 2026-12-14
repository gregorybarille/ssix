import { invoke } from "@/lib/tauri";
import { useConnectionsStore } from "./useConnectionsStore";
import { useSettingsStore } from "./useSettingsStore";
import type {
  ConnectionsExportInput,
  ConnectionsImportInput,
  ConnectionsImportPreview,
  ConnectionsImportResult,
} from "@/types";

/** The JSON of the connections: no id, no credential, no secret. */
export function exportConnections(input: ConnectionsExportInput): Promise<string> {
  return invoke<string>("export_connections", { input });
}

/** Writes the export to `path`; answers how many connections it holds. */
export function exportConnectionsToFile(input: ConnectionsExportInput, path: string): Promise<number> {
  return invoke<number>("export_connections_to_file", { input, path });
}

/** What the export `text` holds and what each connection matches here. Saves nothing. */
export function previewConnectionsImport(text: string): Promise<ConnectionsImportPreview> {
  return invoke<ConnectionsImportPreview>("import_connections_preview", { input: { text } });
}

/** Imports as chosen, then shows the list as stored. */
export async function applyConnectionsImport(input: ConnectionsImportInput): Promise<ConnectionsImportResult> {
  const result = await invoke<ConnectionsImportResult>("import_connections_apply", { input });
  await useConnectionsStore.getState().fetchConnections();
  // Tag colours live in the settings.
  if (result.tag_colors > 0) await useSettingsStore.getState().fetchSettings();
  return result;
}

/** The text of an export file picked on this computer. */
export function readConnectionsExport(path: string): Promise<string> {
  return invoke<string>("read_connections_export", { path });
}
