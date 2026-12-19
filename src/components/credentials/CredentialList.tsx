import { CHANGED_SINCE_SYNC, ChangedDot } from "@/components/common/ChangedDot";
import { useChangedSinceSync } from "@/store/useGitSyncStore";
import { useState, type ComponentProps, type ReactNode } from "react";
import { Credential, CredentialType, LayoutMode } from "@/types";
import { useItemMenu } from "@/components/common/ItemMenu";
import { Badge } from "@/components/ui/badge";
import { Key, KeyRound, Lock, Edit, Trash2, UploadCloud, type LucideIcon } from "lucide-react";
import { InstallKeyDialog } from "./InstallKeyDialog";
import { EmptyState } from "@/components/ui/EmptyState";
import { ITEM, ITEM_BUTTON, ITEM_NAME, ITEM_TEXT, ItemIcon, LIST_BOX, TILE, TILE_GRID } from "@/components/ui/item-list";
import { cn } from "@/lib/utils";
import { useRovingFocus } from "@/hooks/useRovingFocus";
import { useLeaveViewGuard } from "@/hooks/useLeaveViewGuard";
import { showToast } from "@/services/appToast";
import { INSTALL_BUSY_MESSAGE } from "./InstallKeyDialog";

// Never agrees: the view stays while a key install runs, and says why.
const stay = () => showToast("error", INSTALL_BUSY_MESSAGE);
const noop = () => {};

/** How each credential kind reads in the list. */
const KIND_DISPLAY: Record<CredentialType, { icon: LucideIcon; badge: string; noun: string }> = {
  password: { icon: Lock, badge: "Password", noun: "password" },
  ssh_key: { icon: Key, badge: "SSH Key", noun: "SSH key" },
  agent: { icon: KeyRound, badge: "SSH Agent", noun: "SSH agent" },
};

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
  // Leaving the view would unmount the dialog, and the install's result with it.
  useLeaveViewGuard(installBusy, stay, noop);
  const rowMenu = useItemMenu<Credential>(
    (cred) => [
      ...(cred.type === "ssh_key"
        ? [
            {
              label: "Install public key…",
              icon: <UploadCloud className="h-3.5 w-3.5" />,
              onClick: () => setInstallCred(cred),
              disabled: installBusy,
              testId: `install-key-${cred.id}`,
            },
            { separator: true as const },
          ]
        : []),
      {
        label: "Edit…",
        icon: <Edit className="h-3.5 w-3.5" />,
        onClick: () => onEdit(cred),
        testId: `edit-credential-${cred.id}`,
      },
      { separator: true as const },
      {
        label: "Delete…",
        icon: <Trash2 className="h-3.5 w-3.5" />,
        destructive: true,
        onClick: () => onDelete(cred.id),
        testId: `delete-credential-${cred.id}`,
      },
    ],
    {
      keyOf: (cred) => cred.id,
      moreTestId: (cred) => `credential-more-${cred.id}`,
      buttonClassName: ITEM_BUTTON,
      // The list is one tab stop: Shift+F10 on a row opens the same menu.
      buttonTabIndex: -1,
      onDelete: (cred) => onDelete(cred.id),
    },
  );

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
      />
    );
  }

  // The row's menu: right-click, Shift+F10 or its ⋯, as a connection row has.
  const renderActions = (cred: Credential) => rowMenu.moreButton(cred);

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

  const isTile = layout === "tile";
  const rows = credentials.map((cred, index) => (
    <CredentialRow
      key={cred.id}
      cred={cred}
      tile={isTile}
      props={{
        ...roving.getItemProps(index),
        ...rowMenu.rowProps(cred),
        // What Enter does, as in the other lists.
        onDoubleClick: (e) => {
          if (!(e.target as HTMLElement).closest("button")) onEdit(cred);
        },
      }}
      actions={renderActions(cred)}
    />
  ));

  if (isTile) {
    return (
      <>
        <div
          className={TILE_GRID}
          data-testid="credential-grid"
          role="list"
          aria-label="Credentials"
          onKeyDown={roving.onKeyDown}
        >
          {rows}
        </div>
        {installDialog}
        {rowMenu.menu}
      </>
    );
  }

  return (
    <>
      <div
        className={LIST_BOX}
        data-testid="credential-list-rows"
        role="list"
        aria-label="Credentials"
        onKeyDown={roving.onKeyDown}
      >
        {rows}
      </div>
      {installDialog}
      {rowMenu.menu}
    </>
  );
}

/** One credential, as a row of the list or a tile of the grid. */
function CredentialRow({
  cred,
  tile,
  props,
  actions,
}: {
  cred: Credential;
  tile: boolean;
  /** Its roving-focus and menu props, from the list. */
  props: ComponentProps<"div">;
  /** Its ⋯ button. */
  actions: ReactNode;
}) {
  const changed = useChangedSinceSync("credentials", cred.name);
  return (
    <div
      {...props}
      role="listitem"
      data-testid={`credential-row-${cred.id}`}
      data-name={cred.name}
      aria-label={`${cred.name}, ${KIND_DISPLAY[cred.type].noun} credential${changed ? CHANGED_SINCE_SYNC : ""}`}
      className={cn(
        ITEM,
        "flex items-center gap-3 cursor-default select-none",
        tile && TILE,
      )}
    >
      <ItemIcon icon={KIND_DISPLAY[cred.type].icon} />
      <div className={cn("flex-1 min-w-0", !tile && "compact-items:flex compact-items:items-center compact-items:gap-x-3")}>
        <div className="flex min-w-0 items-center gap-2">
          <span className={cn(ITEM_NAME, "truncate")} title={tile ? cred.name : undefined}>
            {cred.name}
          </span>
          {changed && <ChangedDot />}
          <Badge variant="secondary" className={cn(ITEM_TEXT, "py-0 shrink-0")}>
            {KIND_DISPLAY[cred.type].badge}
          </Badge>
        </div>
        <p className={cn(ITEM_TEXT, "text-muted-foreground truncate")}>
          {cred.username}
          {/* Listed credentials are redacted, so an ssh_key row
              without a path is one whose key is stored inline. */}
          {cred.type === "ssh_key" && (
            <span className="text-muted-foreground-soft"> · {cred.private_key_path || "inline"}</span>
          )}
        </p>
      </div>
      {actions}
    </div>
  );
}
