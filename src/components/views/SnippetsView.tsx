import { useEffect, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import { Braces, ClipboardPaste, Plus } from "lucide-react";
import type { Snippet, SnippetInput } from "@/types";
import { Badge } from "../ui/badge";
import { Button, HEADER_BUTTON } from "../ui/button";
import { EmptyState } from "../ui/EmptyState";
import { ErrorBanner } from "../ui/error-banner";
import { DeleteItemDialog, editDeleteItems } from "@/components/common/ItemActions";
import { useItemMenu } from "@/components/common/ItemMenu";
import { SnippetForm } from "@/components/snippets/SnippetForm";
import { useEditorPanel } from "@/hooks/useEditorPanel";
import { paletteShortcutLabel } from "@/services/snippets";
import { useSnippetsStore } from "@/store/useSnippetsStore";

/**
 * The Snippets tab: saved commands, with the editor in the side panel. Pasting
 * happens in `SnippetPalette`, which `App` mounts because the shortcut works
 * from every view.
 */
export function SnippetsView() {
  const { snippets, loadError, listUnknown, fetchSnippets, addSnippet, updateSnippet, deleteSnippet, openPalette } =
    useSnippetsStore(
      useShallow((s) => ({
        snippets: s.snippets,
        loadError: s.error,
        listUnknown: s.isLoading || s.error !== null,
        fetchSnippets: s.fetchSnippets,
        addSnippet: s.addSnippet,
        updateSnippet: s.updateSnippet,
        deleteSnippet: s.deleteSnippet,
        openPalette: s.openPalette,
      })),
    );

  useEffect(() => {
    void fetchSnippets();
  }, [fetchSnippets]);

  const { editing, openEditor, closeEditor, setFormGuard } = useEditorPanel<Snippet, Pick<Snippet, "command">>();
  const commandAsked = useSnippetsStore((s) => s.commandAsked);
  useEffect(() => {
    // Read from the store, and taken before the form opens: in development React runs this twice.
    const command = useSnippetsStore.getState().commandAsked;
    if (command === null) return;
    useSnippetsStore.setState({ commandAsked: null });
    openEditor(null, { command });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- openEditor is new on every render
  }, [commandAsked]);
  const [confirmDelete, setConfirmDelete] = useState<Snippet | null>(null);
  const rowMenu = useItemMenu<Snippet>(
    (snippet) => editDeleteItems("snippet", () => openEditor(snippet), () => setConfirmDelete(snippet)),
    { keyOf: (snippet) => snippet.id, moreTestId: () => "snippet-row-more" },
  );

  const submit = (input: SnippetInput) =>
    editing?.item ? updateSnippet(editing.item.id, input) : addSnippet(input);

  return (
    <div className="flex flex-col h-full min-h-0">
      <div className="space-y-2 px-6 py-4 border-b border-border">
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
          <h1 className="text-lg font-semibold">Snippets</h1>
          {/* Under the title first, side by side; one over the other only in a column narrower than the two. */}
          <div className="flex max-w-full shrink-0 flex-wrap items-center justify-end gap-2">
            <Button
              size="sm"
              variant="outline"
              className={HEADER_BUTTON}
              onClick={openPalette}
              data-testid="snippet-palette-button"
            >
              <ClipboardPaste className="h-4 w-4" aria-hidden="true" />
              Paste
            </Button>
            <Button
              size="sm"
              className={HEADER_BUTTON}
              onClick={() => openEditor(null)}
              aria-label="New snippet"
              data-testid="add-snippet-button"
            >
              <Plus className="h-4 w-4" aria-hidden="true" />
              Snippet
            </Button>
          </div>
        </div>
        <p className="text-xs text-muted-foreground">
          {paletteShortcutLabel()} pastes one into the active terminal. Nothing runs until you press
          Enter there.
        </p>
      </div>
      {loadError && (
        <ErrorBanner
          className="mx-6 mt-2"
          message={`Could not load snippets: ${loadError}`}
          onRetry={() => void fetchSnippets()}
          testId="snippets-load-error"
        />
      )}
      {snippets.length === 0 ? (
        <EmptyState
          icon={Braces}
          title="No snippets yet"
          hint="Save a command once, with {{variables}} for what changes, and paste it into any terminal."
          actions={
            // Not while the list is loading or failed to load: it may not be empty.
            !listUnknown && (
              <Button size="sm" className="min-w-28" onClick={() => openEditor(null)} aria-label="New snippet" data-testid="empty-add-snippet">
                <Plus className="h-4 w-4" aria-hidden="true" />
                Snippet
              </Button>
            )
          }
        />
      ) : (
        <ul
          className="flex-1 min-h-0 overflow-y-auto p-2 space-y-1"
          aria-label="Snippets"
          data-testid="snippet-list"
        >
          {snippets.map((snippet) => (
            <li
              key={snippet.id}
              className="flex items-center gap-2 rounded-md px-3 py-1.5 hover:bg-accent/50"
              data-testid="snippet-row"
              data-name={snippet.name}
              {...rowMenu.rowProps(snippet)}
            >
              <div className="flex-1 min-w-0">
                <div className="flex items-center gap-2 min-w-0">
                  <span className="text-sm font-medium truncate">{snippet.name}</span>
                  {snippet.tags?.map((tag) => (
                    <Badge key={tag} variant="secondary" className="shrink-0">
                      {tag}
                    </Badge>
                  ))}
                </div>
                <code className="block text-xs text-muted-foreground-soft truncate">
                  {snippet.command}
                </code>
              </div>
              {rowMenu.moreButton(snippet)}
            </li>
          ))}
        </ul>
      )}
      {rowMenu.menu}

      {editing && (
        <SnippetForm
          key={editing.key}
          snippet={editing.item}
          prefill={editing.prefill}
          takenNames={snippets.filter((s) => s.id !== editing.item?.id).map((s) => s.name)}
          onSubmit={submit}
          onClose={closeEditor}
          onGuardChange={setFormGuard}
        />
      )}
      <DeleteItemDialog
        item={confirmDelete}
        kind="snippet"
        onClose={() => setConfirmDelete(null)}
        onDelete={async (snippet) => {
          await deleteSnippet(snippet.id);
          if (editing?.item?.id === snippet.id) closeEditor();
        }}
      />
    </div>
  );
}
