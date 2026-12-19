import { useEffect, useMemo, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import { Braces, Plus } from "lucide-react";
import type { AppSettings, ItemSize, LayoutMode } from "@/types";
import { Button, HEADER_BUTTON, HEADER_WORDS } from "../ui/button";
import { VIEW_TITLE, ViewHeader } from "../ui/view-header";
import { EmptyState } from "../ui/EmptyState";
import { ErrorBanner } from "../ui/error-banner";
import { LayoutToggle } from "../ui/layout-toggle";
import { DeleteItemDialog } from "@/components/common/ItemActions";
import { SearchBar } from "@/components/common/SearchBar";
import { ViewOptionsMenu } from "@/components/common/ViewOptionsMenu";
import { TagFilter } from "@/components/connections/TagFilter";
import { SnippetForm, type SnippetDraft } from "@/components/snippets/SnippetForm";
import { codeOf, SnippetList, type SavedSnippet } from "@/components/snippets/SnippetList";
import { useEditorPanel } from "@/hooks/useEditorPanel";
import { tokenize } from "@/lib/search";
import { groupConnectionsByTag, hasTag, UNTAGGED_KEY } from "@/lib/tags";
import { paletteShortcutLabel, snippetMatches } from "@/services/snippets";
import { useScriptsStore } from "@/store/useScriptsStore";
import { useSnippetsStore } from "@/store/useSnippetsStore";

interface SnippetsViewProps {
  settings: AppSettings;
  onLayoutChange: (layout: LayoutMode) => void;
  onItemSizeChange: (size: ItemSize) => void;
}

/**
 * The Snippets tab: the saved commands, to add, edit and delete. They are used
 * from a connection's menu or the palettes, as a credential is from a connection.
 */
export function SnippetsView({ settings, onLayoutChange, onItemSizeChange }: SnippetsViewProps) {
  const { snippets, snippetsError, fetchSnippets, addSnippet, updateSnippet, deleteSnippet } = useSnippetsStore(
    useShallow((s) => ({
      snippets: s.snippets,
      snippetsError: s.error,
      fetchSnippets: s.fetchSnippets,
      addSnippet: s.addSnippet,
      updateSnippet: s.updateSnippet,
      deleteSnippet: s.deleteSnippet,
    })),
  );
  const { scripts, scriptsError, fetchScripts, addScript, updateScript, deleteScript, forgetRun } = useScriptsStore(
    useShallow((s) => ({
      scripts: s.scripts,
      scriptsError: s.error,
      fetchScripts: s.fetchScripts,
      addScript: s.addScript,
      updateScript: s.updateScript,
      deleteScript: s.deleteScript,
      forgetRun: s.forgetRun,
    })),
  );
  const load = () => {
    void fetchSnippets();
    void fetchScripts();
  };
  // Once, when it shows.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(load, []);

  const saved = useMemo<SavedSnippet[]>(
    () => [
      ...snippets.map((item) => ({ kind: "snippet" as const, item, name: item.name, tags: item.tags })),
      ...scripts.map((item) => ({ kind: "script" as const, item, name: item.name, tags: item.tags })),
    ],
    [snippets, scripts],
  );
  const [query, setQuery] = useState("");
  const [pickedTag, setPickedTag] = useState<string | null>(null);
  const tagGroups = useMemo(() => groupConnectionsByTag(saved), [saved]);
  // A tag no snippet has any more filters nothing; nor does "Untagged" once no tag is left.
  const tag =
    tagGroups.some((group) => group.key !== UNTAGGED_KEY) && tagGroups.some((group) => group.key === pickedTag)
      ? pickedTag
      : null;
  const shown = useMemo(() => {
    const tokens = tokenize(query);
    return saved.filter(
      (s) => (tag === null || hasTag(s, tag)) && snippetMatches({ name: s.name, command: codeOf(s), tags: s.tags }, tokens),
    );
  }, [saved, tag, query]);

  const { editing, openEditor, closeEditor, setFormGuard } = useEditorPanel<SavedSnippet>();
  const newAsked = useSnippetsStore((s) => s.newAsked);
  useEffect(() => {
    if (!newAsked) return;
    useSnippetsStore.setState({ newAsked: false });
    openEditor(null);
    // Asked once: `openEditor` is a new function on each render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [newAsked]);
  const [confirmDelete, setConfirmDelete] = useState<SavedSnippet | null>(null);

  const submit = (draft: SnippetDraft) => {
    const id = editing?.item?.item.id;
    if (draft.kind === "snippet") return id ? updateSnippet(id, draft.input) : addSnippet(draft.input);
    return id ? updateScript(id, draft.input) : addScript(draft.input);
  };

  const loadError = snippetsError ?? scriptsError;

  return (
    <div className="flex flex-col h-full min-h-0">
      <ViewHeader>
        <h1 className={VIEW_TITLE}>Snippets</h1>
        <div className="flex max-w-full shrink-0 flex-wrap items-center justify-end gap-2">
          <LayoutToggle value={settings.snippet_layout} onChange={onLayoutChange} />
          <ViewOptionsMenu onSizeChange={onItemSizeChange} />
          <Button
            size="sm"
            className={HEADER_BUTTON}
            onClick={() => openEditor(null)}
            title="New snippet"
            aria-label="New snippet"
            data-testid="add-snippet-button"
          >
            <Plus className="h-4 w-4" aria-hidden="true" />
            <span className={HEADER_WORDS}>Snippet</span>
          </Button>
        </div>
      </ViewHeader>
      {loadError && (
        <div className="px-6 pt-3">
          <ErrorBanner
            message={`Could not load snippets: ${loadError}`}
            onRetry={load}
            testId="snippets-load-error"
          />
        </div>
      )}
      <div className="flex flex-wrap items-center gap-2 px-6 py-3 border-b border-border">
        <div className="min-w-48 max-w-96 flex-1">
          <SearchBar value={query} onChange={setQuery} placeholder="Search snippets…" testId="snippet-search" />
        </div>
        <TagFilter groups={tagGroups} value={tag} onChange={setPickedTag} testId="snippets-tag-filter" />
      </div>
      <div className="flex-1 overflow-y-auto px-6 py-4">
        {saved.length === 0 ? (
          <EmptyState
            icon={Braces}
            title="No snippets yet"
            hint={`Save a command once, then run it from a connection's menu, or paste it with ${paletteShortcutLabel()}.`}
          />
        ) : shown.length === 0 ? (
          <EmptyState
            icon={Braces}
            title="No matching snippets"
            hint={tag === null ? "Try another search" : "Try another search or filter"}
          />
        ) : (
          <SnippetList
            snippets={shown}
            layout={settings.snippet_layout}
            onEdit={(s) => openEditor(s)}
            onDelete={setConfirmDelete}
          />
        )}
      </div>

      {editing && (
        <SnippetForm
          key={editing.key}
          saved={editing.item}
          // Its own name stays allowed, even when a snippet of the other list has it already.
          takenNames={saved.map((s) => s.name).filter((name) => name !== editing.item?.name)}
          onSubmit={submit}
          onClose={closeEditor}
          onGuardChange={setFormGuard}
        />
      )}
      <DeleteItemDialog
        item={confirmDelete}
        kind="snippet"
        onClose={() => setConfirmDelete(null)}
        onDelete={async ({ kind, item }) => {
          if (kind === "script") await deleteScript(item.id);
          else {
            await deleteSnippet(item.id);
            await forgetRun(item.id);
          }
          if (editing?.item?.item.id === item.id) closeEditor();
        }}
      />
    </div>
  );
}
