import { useState } from "react";
import { Credential, CredentialType, LayoutMode } from "@/types";
import { Button } from "./ui/button";
import { Badge } from "./ui/badge";
import { Key, KeyRound, Lock, Edit, Plus, Trash2, UploadCloud, type LucideIcon } from "lucide-react";
import { InstallKeyDialog } from "./InstallKeyDialog";
import { EmptyState } from "./ui/EmptyState";
import { useDialogsStore } from "@/store/useDialogsStore";
import { cn } from "@/lib/utils";
import { useRovingFocus } from "@/hooks/useRovingFocus";

/** How each credential kind reads in the list. */
const KIND_DISPLAY: Record<CredentialType, { icon: LucideIcon; badge: string; noun: string }> = {
  password: { icon: Lock, badge: "Password", noun: "password" },
  ssh_key: { icon: Key, badge: "SSH Key", noun: "SSH key" },
  agent: { icon: KeyRound, badge: "SSH Agent", noun: "SSH agent" },
};

function KindIcon({ type }: { type: CredentialType }) {
  const Icon = KIND_DISPLAY[type].icon;
  return <Icon className="h-5 w-5 text-muted-foreground" aria-hidden="true" />;
}

interface CredentialListProps {
  credentials: Credential[];
  onEdit: (credential: Credential) => void;
  onDelete: (id: string) => void;
  layout?: LayoutMode;
}

export function CredentialList({
  credentials,
  onEdit,
  onDelete,
  layout = "list",
}: CredentialListProps) {
  const [installCred, setInstallCred] = useState<Credential | null>(null);
  // Opening another row's dialog would drop the one installing, and its result.
  const [installBusy, setInstallBusy] = useState(false);

  const roving = useRovingFocus({
    itemCount: credentials.length,
    // Activation on a credential row maps to "edit" — credentials don't
    // have a "primary action" the way connections have Connect.
    onActivate: (i) => onEdit(credentials[i]),
    orientation: layout === "tile" ? "grid" : "vertical",
  });

  if (credentials.length === 0) {
    return (
      <EmptyState
        icon={Key}
        title="No credentials yet"
        hint="Add your first SSH credential"
        actions={
          <Button
            size="sm"
            className="min-w-28"
            onClick={() => useDialogsStore.getState().openNewCredential()}
            aria-label="New credential"
            data-testid="empty-add-credential"
          >
            <Plus className="h-4 w-4" aria-hidden="true" />
            Credential
          </Button>
        }
      />
    );
  }

  // The action strip is hover-only for pointer users; it is also revealed
  // while the row (roving tabindex) or any of its buttons has focus, so
  // keyboard users and automation can reach Edit / Delete.
  const renderActions = (cred: Credential) => (
    <div className="flex items-center gap-1 opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 transition-opacity">
      {cred.type === "ssh_key" && (
        <Button
          variant="ghost"
          size="icon"
          className="h-7 w-7"
          onClick={() => setInstallCred(cred)}
          disabled={installBusy}
          data-testid={`install-key-${cred.id}`}
          aria-label={`Install public key for ${cred.name} on a remote host`}
          title="Install the public key on a host"
        >
          <UploadCloud className="h-3.5 w-3.5" aria-hidden="true" />
        </Button>
      )}
      <Button
        variant="ghost"
        size="icon"
        className="h-7 w-7"
        onClick={() => onEdit(cred)}
        data-testid={`edit-credential-${cred.id}`}
        aria-label={`Edit credential ${cred.name}`}
        title="Edit"
      >
        <Edit className="h-3.5 w-3.5" aria-hidden="true" />
      </Button>
      <Button
        variant="ghost"
        size="icon"
        className="h-7 w-7 text-destructive hover:text-destructive"
        onClick={() => onDelete(cred.id)}
        data-testid={`delete-credential-${cred.id}`}
        aria-label={`Delete credential ${cred.name}`}
        title="Delete"
      >
        <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
      </Button>
    </div>
  );

  const installDialog = installCred && (
    <InstallKeyDialog
      // One instance per credential: a result must not show under another's name.
      key={installCred.id}
      open={!!installCred}
      onOpenChange={(o) => !o && setInstallCred(null)}
      credentialId={installCred.id}
      defaultUsername={installCred.username}
      onBusyChange={setInstallBusy}
    />
  );

  if (layout === "tile") {
    return (
      <>
        <div
          className="grid gap-3"
          data-testid="credential-grid"
          role="list"
          aria-label="Credentials"
          onKeyDown={roving.onKeyDown}
          style={{ gridTemplateColumns: "repeat(auto-fill, minmax(220px, 1fr))" }}
        >
          {credentials.map((cred, index) => {
            const itemProps = roving.getItemProps(index);
            return (
              <div
                key={cred.id}
                {...itemProps}
                role="listitem"
                data-testid={`credential-row-${cred.id}`}
                data-name={cred.name}
                aria-label={`${cred.name}, ${KIND_DISPLAY[cred.type].noun} credential`}
                className={cn(
                  "group rounded-lg border p-3 hover:bg-accent transition-colors flex flex-col gap-2 cursor-pointer",
                  "focus:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background",
                )}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <KindIcon type={cred.type} />
                    <span className="font-medium text-sm truncate">{cred.name}</span>
                  </div>
                  <Badge variant="secondary" className="text-xs shrink-0">
                    {KIND_DISPLAY[cred.type].badge}
                  </Badge>
                </div>
                <p className="text-xs text-muted-foreground truncate">
                  {cred.username}
                </p>
                <div className="flex justify-end">{renderActions(cred)}</div>
              </div>
            );
          })}
        </div>
        {installDialog}
      </>
    );
  }

  return (
    <div
      className="space-y-1"
      data-testid="credential-list-rows"
      role="list"
      aria-label="Credentials"
      onKeyDown={roving.onKeyDown}
    >
      {credentials.map((cred, index) => {
        const itemProps = roving.getItemProps(index);
        return (
          <div
            key={cred.id}
            {...itemProps}
            role="listitem"
            data-testid={`credential-row-${cred.id}`}
            data-name={cred.name}
            aria-label={`${cred.name}, ${KIND_DISPLAY[cred.type].noun} credential`}
            className={cn(
              "group flex items-center gap-3 rounded-lg p-3 hover:bg-accent transition-colors cursor-pointer",
              "focus:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background",
            )}
          >
            <div className="flex-shrink-0">
              <KindIcon type={cred.type} />
            </div>
            <div className="flex-1 min-w-0">
              <div className="flex items-center gap-2">
                <span className="font-medium text-sm truncate">{cred.name}</span>
                <Badge variant="secondary" className="text-xs shrink-0">
                  {KIND_DISPLAY[cred.type].badge}
                </Badge>
              </div>
              <p className="text-xs text-muted-foreground truncate">
                {cred.username}
                {/* Listed credentials are redacted, so an ssh_key row
                    without a path is one whose key is stored inline. */}
                {cred.type === "ssh_key" && (
                  <span className="ml-2 text-muted-foreground-soft">
                    · {cred.private_key_path ? cred.private_key_path : "inline"}
                  </span>
                )}
              </p>
            </div>
            {renderActions(cred)}
          </div>
        );
      })}
      {installDialog}
    </div>
  );
}
