import { shortcutHelp } from "@/hooks/useGlobalShortcuts";
import { detectPlatform } from "@/lib/platform";
import { SectionHeading } from "../ui/field-help";

/**
 * Every keyboard shortcut, from the table the app runs them from
 * (`shortcutHelp` in `useGlobalShortcuts.ts`), so this list cannot go stale.
 */
export function ShortcutsSection() {
  // One reading of the platform for the keys and the notes, so they cannot disagree.
  const mac = detectPlatform() === "macos";
  const rows = shortcutHelp(mac);
  return (
    <div className="space-y-3" role="group" aria-labelledby="settings-shortcuts-heading">
      <SectionHeading
        id="settings-shortcuts-heading"
        title="Keyboard shortcuts"
        helpId="settings-shortcuts-desc"
        help={
          "On Linux and Windows, a Ctrl shortcut not marked \u201calso in a terminal\u201d does nothing while you type in a terminal or a text field: Ctrl+K, Ctrl+W and the like belong to the shell there. On macOS every shortcut works everywhere."
        }
      />
      <table className="w-full text-sm" data-testid="settings-shortcuts">
        <thead className="sr-only">
          <tr>
            <th>Keys</th>
            <th>Action</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.keys} className="border-b border-border last:border-0" data-testid="settings-shortcut">
              <td className="py-1.5 pr-4 align-top whitespace-nowrap">
                <kbd className="rounded border border-border bg-muted px-1.5 py-0.5 font-mono text-xs">
                  {row.keys}
                </kbd>
              </td>
              <td className="py-1.5 text-muted-foreground">
                {row.description}
                {row.inTerminal && !mac && (
                  <span className="ml-2 text-xs text-muted-foreground-soft">also in a terminal</span>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="text-xs text-muted-foreground" data-testid="settings-shortcuts-row-keys">
        In the lists of connections and of port forwards, a click selects one, <kbd className="font-mono">{mac ? "⌘" : "Ctrl"}</kbd>-click
        adds another, <kbd className="font-mono">{mac ? "⇧" : "Shift"}</kbd>-click selects up to a row,{" "}
        <kbd className="font-mono">{mac ? "⌘A" : "Ctrl+A"}</kbd> selects all, and a double-click or{" "}
        <kbd className="font-mono">{mac ? "↩" : "Enter"}</kbd> connects. On a connection row in focus, <kbd className="font-mono">{mac ? "⌘⌫" : "Delete"}</kbd> deletes it,
        or the rows picked when it is one of them, after asking; on a credential, a snippet or a run in the Run
        history, it asks to delete that one. On a folder, <kbd className="font-mono">F2</kbd> renames it and{" "}
        <kbd className="font-mono">{mac ? "⌘⌫" : "Delete"}</kbd> asks to delete it.
      </p>
    </div>
  );
}
