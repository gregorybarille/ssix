import { Plus } from "lucide-react";
import { CredentialList } from "@/components/credentials/CredentialList";
import { CredentialForm } from "@/components/credentials/CredentialForm";
import { ViewOptionsMenu } from "@/components/common/ViewOptionsMenu";
import { LayoutToggle } from "../ui/layout-toggle";
import { Button, HEADER_BUTTON, HEADER_WORDS } from "../ui/button";
import { VIEW_TITLE, ViewHeader } from "../ui/view-header";
import { useShallow } from "zustand/react/shallow";
import { useDialogsStore } from "@/store/useDialogsStore";
import { useCredentialsStore } from "@/store/useCredentialsStore";
import { ErrorBanner } from "../ui/error-banner";
import type { AppSettings, Credential, ItemSize, LayoutMode, UpdateCredentialPayload } from "@/types";

interface CredentialsViewProps {
  credentials: Credential[];
  settings: AppSettings;
  onLayoutChange: (layout: LayoutMode) => void;
  onItemSizeChange: (size: ItemSize) => void;
  onSubmit: (data: Omit<Credential, "id"> | UpdateCredentialPayload) => Promise<void>;
}

/** The Credentials tab: header, inline form when open, otherwise the list. */
export function CredentialsView({
  credentials,
  settings,
  onLayoutChange,
  onItemSizeChange,
  onSubmit,
}: CredentialsViewProps) {
  const dialogs = useDialogsStore(
    useShallow((s) => ({
      credFormOpen: s.credFormOpen,
      editingCred: s.editingCred,
      openNewCredential: s.openNewCredential,
      setCredFormOpen: s.setCredFormOpen,
      openEditCredential: s.openEditCredential,
      setConfirmDeleteCred: s.setConfirmDeleteCred,
    })),
  );
  // A failed load must not look like an empty list.
  const { loadError, retryLoad } = useCredentialsStore(
    useShallow((s) => ({ loadError: s.error, retryLoad: s.fetchCredentials })),
  );
  return (
    <>
      <ViewHeader>
        <h1 className={VIEW_TITLE}>Credentials</h1>
        <div className="flex max-w-full shrink-0 flex-wrap items-center justify-end gap-2">
          <LayoutToggle value={settings.credential_layout} onChange={onLayoutChange} />
          <ViewOptionsMenu onSizeChange={onItemSizeChange} />
          <Button
            size="sm"
            className={HEADER_BUTTON}
            onClick={() => dialogs.openNewCredential()}
            title="New credential"
            aria-label="New credential"
            data-testid="add-credential-button"
          >
            <Plus className="h-4 w-4" aria-hidden="true" />
            <span className={HEADER_WORDS}>Credential</span>
          </Button>
        </div>
      </ViewHeader>
      <div className="flex-1 overflow-y-auto px-6 py-4">
        {loadError && (
          <ErrorBanner
            className="mb-2"
            message={`Could not load credentials: ${loadError}`}
            onRetry={() => void retryLoad()}
            testId="credentials-load-error"
          />
        )}
        <CredentialList
          credentials={credentials}
          layout={settings.credential_layout}
          onEdit={(cred) => dialogs.openEditCredential(cred)}
          onDelete={(id) => {
            const cred = credentials.find((c) => c.id === id);
            if (cred) dialogs.setConfirmDeleteCred(cred);
          }}
        />
      </div>
      <CredentialForm
        open={dialogs.credFormOpen}
        onOpenChange={dialogs.setCredFormOpen}
        credential={dialogs.editingCred}
        onSubmit={onSubmit}
      />
    </>
  );
}
