import { useActionState, useState, useEffect, useRef } from "react";
import { Credential, CredentialSecrets, CredentialType, UpdateCredentialPayload } from "@/types";
import { CREDENTIAL_KIND_TABS } from "./credential-form/kinds";
import { AgentKeyChoice } from "./credential-form/AgentKeyChoice";
import { useCredentialsStore } from "@/store/useCredentialsStore";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { PasswordInput } from "./ui/password-input";
import { Label } from "./ui/label";
import { Textarea } from "./ui/textarea";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "./ui/dialog";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "./ui/tabs";
import { GenerateKeyDialog, GeneratedKey, KeyStorageMode } from "./GenerateKeyDialog";
import { ConfirmDialog } from "./ConfirmDialog";
import { useUnsavedChangesGuard } from "@/hooks/useUnsavedChangesGuard";
import { useLeaveViewGuard } from "@/hooks/useLeaveViewGuard";
import { useDialogsStore } from "@/store/useDialogsStore";
import { useFieldErrors } from "@/hooks/useFieldErrors";
import { pickFile } from "@/lib/dialog";
import { credentialFieldErrors, type CredentialFieldKey } from "@/lib/credentialValidation";
import { submitWithoutReset } from "@/lib/formSubmit";
import { FolderOpen } from "lucide-react";
import { useOpeningCheck, useOpeningError } from "@/hooks/useOpeningError";
import { useRevealFirstError } from "@/hooks/useRevealFirstError";
import { FieldLabel } from "./ui/field-help";
import { errorMessage } from "@/lib/errors";

interface CredentialFormProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  credential?: Credential | null;
  onSubmit: (data: Omit<Credential, "id"> | UpdateCredentialPayload) => Promise<void>;
}

type KeySource = "path" | "inline";

type CredentialFormState = {
  name: string;
  username: string;
  credType: CredentialType;
  password: string;
  keySource: KeySource;
  privateKeyPath: string;
  privateKey: string;
  passphrase: string;
  /** Agent: the pinned key's fingerprint, "" for any key. */
  agentKey: string;
  agentKeyComment: string;
};

/**
 * Whether the saved secrets of the credential being edited are available.
 * Listed credentials are redacted, so the form fetches them on open.
 */
type SecretsState = "none" | "loading" | "loaded" | "error";

/**
 * Form values for a freshly opened dialog: defaults, or the saved credential
 * plus its secrets once `get_credential_secrets` has returned them (`null`
 * while they are still loading, so the secret fields start empty).
 */
function initialCredentialState(
  credential: Credential | null | undefined,
  secrets: CredentialSecrets | null,
): CredentialFormState {
  if (!credential) {
    return {
      name: "",
      username: "",
      credType: "password",
      password: "",
      keySource: "path",
      privateKeyPath: "",
      privateKey: "",
      passphrase: "",
      agentKey: "",
      agentKeyComment: "",
    };
  }
  return {
    name: credential.name,
    username: credential.username,
    credType: credential.type,
    password: secrets?.password ?? "",
    // Inline wins when a key was fetched (legacy rows may hold both a path
    // and an inline key); otherwise an ssh_key row without a path is inline.
    keySource:
      credential.type === "ssh_key" && (secrets?.private_key || !credential.private_key_path)
        ? "inline"
        : "path",
    privateKeyPath: credential.private_key_path ?? "",
    privateKey: secrets?.private_key ?? "",
    passphrase: secrets?.passphrase ?? "",
    agentKey: credential.key_fingerprint ?? "",
    agentKeyComment: credential.key_comment ?? "",
  };
}

function serializeSecrets(s: Pick<CredentialFormState, "password" | "keySource" | "privateKey" | "passphrase">): string {
  return JSON.stringify([s.password, s.keySource, s.privateKey, s.passphrase]);
}

function serializeCredentialState(s: CredentialFormState): string {
  return JSON.stringify([
    s.name,
    s.username,
    s.credType,
    s.password,
    s.keySource,
    s.privateKeyPath,
    s.privateKey,
    s.passphrase,
    s.agentKey,
  ]);
}

export function CredentialForm({
  open,
  onOpenChange,
  credential,
  onSubmit,
}: CredentialFormProps) {
  const [name, setName] = useState("");
  const [username, setUsername] = useState("");
  const [credType, setCredType] = useState<CredentialType>("password");
  const [password, setPassword] = useState("");
  const [keySource, setKeySource] = useState<KeySource>("path");
  const [privateKeyPath, setPrivateKeyPath] = useState("");
  const [privateKey, setPrivateKey] = useState("");
  const [passphrase, setPassphrase] = useState("");
  const [agentKey, setAgentKey] = useState("");
  const [agentKeyComment, setAgentKeyComment] = useState("");
  const [generatedPublicKey, setGeneratedPublicKey] = useState<string | null>(null);
  const [generateOpen, setGenerateOpen] = useState(false);
  const fetchCredentialSecrets = useCredentialsStore((s) => s.fetchCredentialSecrets);
  const [secretsState, setSecretsState] = useState<SecretsState>("none");
  const [secretsError, setSecretsError] = useState<string | null>(null);
  const secretsLoading = secretsState === "loading";
  // Secret fields are locked while loading and after a failed fetch: in
  // both cases the stored secrets are kept untouched on save.
  const secretsLocked = secretsLoading || secretsState === "error";
  // Snapshot of the secret fields as fetched; unchanged secrets are not
  // sent back (`keep_secrets`), so they never travel over IPC needlessly.
  const secretsBaselineRef = useRef<string>("");
  const firstFieldRef = useRef<HTMLInputElement | null>(null);

  // Inline per-field errors. Keys mirror the input identifiers.
  const { fieldErrors, setFieldErrors, clearFieldError } = useFieldErrors<CredentialFieldKey>();

  // Baseline for unsaved-changes detection, derived from the same values
  // the effect writes into state so it never lags a render behind.
  const baselineRef = useRef<string>("");
  useEffect(() => {
    secretsBaselineRef.current = "";
    const init = initialCredentialState(credential, null);
    setName(init.name);
    setUsername(init.username);
    setCredType(init.credType);
    setPassword(init.password);
    setPrivateKeyPath(init.privateKeyPath);
    setPrivateKey(init.privateKey);
    setKeySource(init.keySource);
    setPassphrase(init.passphrase);
    setAgentKey(init.agentKey);
    setAgentKeyComment(init.agentKeyComment);
    setGeneratedPublicKey(null);
    setFieldErrors({});
    setSecretsError(null);
    baselineRef.current = serializeCredentialState(init);

    if (!open || !credential) {
      setSecretsState("none");
      return;
    }
    // Edit mode: the listed credential is redacted, so fetch its secrets
    // now and move the guard baseline to the prefilled values, so opening
    // and closing without edits never asks to discard changes. The secret
    // fields are disabled until this settles, so the user cannot type
    // something the response would overwrite.
    let cancelled = false;
    setSecretsState("loading");
    fetchCredentialSecrets(credential.id).then(
      (secrets) => {
        if (cancelled) return;
        const loaded = initialCredentialState(credential, secrets);
        setPassword(loaded.password);
        setPrivateKey(loaded.privateKey);
        setPassphrase(loaded.passphrase);
        setKeySource(loaded.keySource);
        baselineRef.current = serializeCredentialState(loaded);
        secretsBaselineRef.current = serializeSecrets(loaded);
        setSecretsState("loaded");
      },
      (err: unknown) => {
        if (cancelled) return;
        setSecretsError(errorMessage(err));
        setSecretsState("error");
      },
    );
    return () => {
      cancelled = true;
    };
  }, [credential, open, fetchCredentialSecrets]);

  const currentSnapshot = serializeCredentialState({
    name,
    username,
    credType,
    password,
    keySource,
    privateKeyPath,
    privateKey,
    passphrase,
    agentKey,
    agentKeyComment,
  });
  const dirty =
    open && currentSnapshot !== baselineRef.current && baselineRef.current !== "";
  // Edit mode keeps the stored secrets unless the user changed one of the
  // secret fields after they loaded (a failed load always keeps them).
  const keepSecrets =
    !!credential &&
    (secretsState === "error" ||
      (secretsState === "loaded" &&
        serializeSecrets({ password, keySource, privateKey, passphrase }) ===
          secretsBaselineRef.current));

  const guard = useUnsavedChangesGuard(dirty);
  const requestCloseDialog = () => guard.requestClose(() => onOpenChange(false));

  // The list stays visible beside this panel; opening another editor from
  // it asks before replacing unsaved changes.
  const setCredFormGuard = useDialogsStore((s) => s.setCredFormGuard);
  const { requestClose } = guard;
  useEffect(() => {
    if (!open) return;
    setCredFormGuard((proceed) => requestClose(proceed));
    return () => setCredFormGuard(null);
  }, [open, requestClose, setCredFormGuard]);
  useLeaveViewGuard(open, requestClose, () => onOpenChange(false));

  const handleGenerated = (key: GeneratedKey, mode: KeyStorageMode, keyPassphrase: string) => {
    setGeneratedPublicKey(key.public_key);
    // The field now describes the new key, so a key with none clears the old
    // one's; the change also turns keepSecrets off.
    setPassphrase(keyPassphrase);
    if (mode === "inline") {
      setKeySource("inline");
      setPrivateKey(key.private_key);
      setPrivateKeyPath("");
    } else {
      setKeySource("path");
      setPrivateKeyPath(key.private_key_path ?? "");
      setPrivateKey("");
    }
  };

  /*
   * React 19: form-level error owned by useActionState; pending state
   * comes from the action runner. Field-level errors stay in plain
   * state (per AGENTS.md / migration plan).
   */
  type SubmitState = { error: string | null };
  const initialSubmitState: SubmitState = { error: null };
  const opening = open ? (credential?.id ?? "") : null;
  const beginSubmit = useOpeningCheck(opening);
  const [submitState, submitAction, isSubmitting] = useActionState<SubmitState>(
    async () => {
      // The submit button is disabled while the saved secrets load; this
      // guards the implicit (Enter key) submission path as well.
      if (secretsLoading) return { error: null };

      // Required-field preflight: collect all problems at once so the
      // user sees every issue inline instead of one-at-a-time.
      const takenNames = useCredentialsStore
        .getState()
        .credentials.filter((c) => c.id !== credential?.id)
        .map((c) => c.name);
      const newFieldErrors = credentialFieldErrors(
        { name, username, type: credType, keySource, privateKeyPath, privateKey, agentKey },
        { keepSecrets, takenNames },
      );
      if (Object.keys(newFieldErrors).length > 0) {
        setFieldErrors(newFieldErrors);
        return { error: "Please fix the highlighted fields" };
      }

      const stillOpen = beginSubmit();
      try {
        // With keepSecrets the backend ignores the secret fields, so only
        // the non-secret shape is sent (the password key must exist for
        // the tagged enum to deserialize).
        let kindFields: Partial<Credential>;
        if (credType === "password") {
          kindFields = { password: keepSecrets ? "" : password };
        } else if (credType === "agent") {
          // An agent credential stores no secret: the key lives in the agent.
          kindFields = agentKey
            ? { key_fingerprint: agentKey, key_comment: agentKeyComment || undefined }
            : {};
        } else if (keySource === "path") {
          kindFields = {
            private_key_path: privateKeyPath,
            passphrase: keepSecrets ? undefined : passphrase || undefined,
          };
        } else {
          kindFields = {
            private_key: keepSecrets ? undefined : privateKey,
            passphrase: keepSecrets ? undefined : passphrase || undefined,
          };
        }
        const data: Omit<Credential, "id"> = {
          name,
          username,
          type: credType,
          ...kindFields,
        };
        if (credential) {
          await onSubmit({ ...data, id: credential.id, keep_secrets: keepSecrets });
        } else {
          await onSubmit(data);
        }
        if (stillOpen()) onOpenChange(false);
        return { error: null };
      } catch (err) {
        return { error: stillOpen() ? errorMessage(err) : null };
      }
    },
    initialSubmitState,
  );

  const visibleError = useOpeningError(opening, submitState);
  const formRef = useRef<HTMLFormElement>(null);
  useRevealFirstError(formRef, submitState);

  const title = credential ? "Edit Credential" : "New Credential";
  const description = credential
    ? "Edit the username and authentication for this credential."
    : "Configure a new credential: username and authentication (password, SSH key or SSH agent).";

  const renderedForm = (
    <>
      <DialogHeader className="px-6 pt-6 pb-3 shrink-0 border-b">
        <DialogTitle>{title}</DialogTitle>
        <DialogDescription className="sr-only">
          {description}
        </DialogDescription>
      </DialogHeader>
      <form
        ref={formRef}
        // The fields are checked by the submit, each message under its field;
        // the browser's own bubble would stop that check and show elsewhere.
        noValidate
        onSubmit={submitWithoutReset(submitAction)}
        className="flex flex-col flex-1 min-h-0"
        data-testid="credential-form"
        data-secrets-state={secretsState}
      >
        <div className="flex-1 min-h-0 overflow-y-auto px-6 py-4 space-y-4">
          <div className="space-y-2">
            <Label htmlFor="cred-name">Credential Name *</Label>
            <Input
              id="cred-name"
              ref={firstFieldRef}
              placeholder="my-server-key"
              value={name}
              onChange={(e) => {
                setName(e.target.value);
                clearFieldError("name");
              }}
              required
              data-testid="credential-form-name"
              aria-invalid={fieldErrors.name ? true : undefined}
              aria-describedby={fieldErrors.name ? "cred-name-error" : undefined}
            />
            {fieldErrors.name && (
              <p
                id="cred-name-error"
                role="alert"
                className="text-xs text-destructive"
                data-testid="credential-form-name-error"
              >
                {fieldErrors.name}
              </p>
            )}
          </div>
          <div className="space-y-2">
            <Label htmlFor="cred-username">Username *</Label>
            <Input
              id="cred-username"
              placeholder="ubuntu"
              value={username}
              onChange={(e) => {
                setUsername(e.target.value);
                clearFieldError("username");
              }}
              required
              data-testid="credential-form-username"
              aria-invalid={fieldErrors.username ? true : undefined}
              aria-describedby={fieldErrors.username ? "cred-username-error" : undefined}
            />
            {fieldErrors.username && (
              <p
                id="cred-username-error"
                role="alert"
                className="text-xs text-destructive"
                data-testid="credential-form-username-error"
              >
                {fieldErrors.username}
              </p>
            )}
          </div>

          {secretsLoading && (
            <p role="status" className="text-xs text-muted-foreground-soft">
              Loading saved secrets…
            </p>
          )}
          {secretsState === "error" && (
            <p
              role="alert"
              id="credential-form-secrets-error"
              className="text-xs text-destructive"
              data-testid="credential-form-secrets-error"
            >
              Could not load the saved secrets: {secretsError}. They are kept
              unchanged when you save; close and reopen the editor to change them.
            </p>
          )}

          <Tabs
            value={credType}
            onValueChange={(v) => setCredType(v as CredentialType)}
          >
            <TabsList className="w-full">
              {CREDENTIAL_KIND_TABS.map(({ type, label, testId }) => (
                <TabsTrigger key={type} value={type} className="flex-1" data-testid={testId}>
                  {label}
                </TabsTrigger>
              ))}
            </TabsList>
            <TabsContent value="password" className="space-y-4 mt-4">
              <div className="space-y-2">
                <Label htmlFor="cred-password">Password</Label>
                <PasswordInput
                  // One per credential: a reveal must not carry over to the next one's secret.
                  key={credential?.id ?? "new"}
                  id="cred-password"
                  placeholder="••••••••"
                  autoComplete="new-password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  disabled={secretsLocked}
                  aria-busy={secretsLoading || undefined}
                  data-testid="credential-form-password"
                />
              </div>
            </TabsContent>
            <TabsContent value="ssh_key" className="space-y-4 mt-4">
              <div className="flex items-center justify-between">
                <Tabs value={keySource} onValueChange={(v) => setKeySource(v as KeySource)}>
                  <TabsList aria-label="Key source" className="h-8">
                    <TabsTrigger
                      value="path"
                      className="text-xs px-3"
                      disabled={secretsLocked}
                      data-testid="credential-form-key-source-path"
                    >
                      Path
                    </TabsTrigger>
                    <TabsTrigger
                      value="inline"
                      className="text-xs px-3"
                      disabled={secretsLocked}
                      data-testid="credential-form-key-source-inline"
                    >
                      Paste key
                    </TabsTrigger>
                  </TabsList>
                </Tabs>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => setGenerateOpen(true)}
                  disabled={secretsLocked}
                  data-testid="generate-key-open"
                >
                  Generate key…
                </Button>
              </div>
              {keySource === "path" ? (
                <div className="space-y-2">
                  <Label htmlFor="cred-key-path">Private Key Path *</Label>
                  <div className="flex gap-2">
                    <Input
                      id="cred-key-path"
                      placeholder="/home/user/.ssh/id_rsa"
                      value={privateKeyPath}
                      onChange={(e) => {
                        setPrivateKeyPath(e.target.value);
                        clearFieldError("key_path");
                      }}
                      data-testid="credential-form-private-key-path"
                      aria-invalid={fieldErrors.key_path ? true : undefined}
                      aria-describedby={fieldErrors.key_path ? "cred-key-path-error" : undefined}
                    />
                    <Button
                      type="button"
                      variant="outline"
                      size="icon"
                      onClick={async () => {
                        const picked = await pickFile({
                          title: "Select SSH private key",
                          defaultPath: privateKeyPath || undefined,
                          filters: [{ name: "All files", extensions: ["*"] }],
                        });
                        if (picked) {
                          setPrivateKeyPath(picked);
                          clearFieldError("key_path");
                        }
                      }}
                      aria-label="Browse for private key file"
                      title="Browse for private key file"
                    >
                      <FolderOpen className="h-4 w-4" aria-hidden="true" />
                    </Button>
                  </div>
                  {fieldErrors.key_path && (
                    <p id="cred-key-path-error" role="alert" className="text-xs text-destructive">
                      {fieldErrors.key_path}
                    </p>
                  )}
                </div>
              ) : (
                <div className="space-y-2">
                  <FieldLabel
                    htmlFor="cred-key-inline"
                    helpId="cred-key-inline-hint"
                    help="Stored in SSIX's secrets file (~/.ssix/secrets.json) and used via in-memory authentication."
                  >
                    Private Key Contents *
                  </FieldLabel>
                  <Textarea
                    id="cred-key-inline"
                    rows={6}
                    placeholder="-----BEGIN OPENSSH PRIVATE KEY-----&#10;..."
                    value={privateKey}
                    onChange={(e) => {
                      setPrivateKey(e.target.value);
                      clearFieldError("key_inline");
                    }}
                    disabled={secretsLocked}
                    aria-busy={secretsLoading || undefined}
                    data-testid="credential-form-private-key"
                    aria-invalid={fieldErrors.key_inline ? true : undefined}
                    aria-describedby={[
                      fieldErrors.key_inline ? "cred-key-inline-error" : null,
                      "cred-key-inline-hint",
                    ].filter(Boolean).join(" ")}
                  />
                  {fieldErrors.key_inline && (
                    <p id="cred-key-inline-error" role="alert" className="text-xs text-destructive">
                      {fieldErrors.key_inline}
                    </p>
                  )}
                </div>
              )}
              <div className="space-y-2">
                <Label htmlFor="cred-passphrase">Passphrase (optional)</Label>
                <PasswordInput
                  // One per credential: a reveal must not carry over to the next one's secret.
                  key={credential?.id ?? "new"}
                  id="cred-passphrase"
                  placeholder="••••••••"
                  autoComplete="new-password"
                  value={passphrase}
                  onChange={(e) => setPassphrase(e.target.value)}
                  disabled={secretsLocked}
                  aria-busy={secretsLoading || undefined}
                  data-testid="credential-form-passphrase"
                />
              </div>
              {generatedPublicKey && (
                <div className="space-y-2">
                  <Label>Public key (share this with the remote host)</Label>
                  <div className="flex gap-2">
                    <Textarea
                      readOnly
                      rows={3}
                      value={generatedPublicKey}
                      className="text-xs"
                    />
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => {
                        navigator.clipboard?.writeText(generatedPublicKey).catch(() => {});
                      }}
                    >
                      Copy
                    </Button>
                  </div>
                </div>
              )}
            </TabsContent>
            <TabsContent value="agent" className="space-y-4 mt-4">
              <p className="text-xs text-muted-foreground" data-testid="credential-form-agent-hint">
                Logs in with the keys in your running SSH agent, trying each until the server
                accepts one. Nothing secret is stored here. SSIX finds the agent through{" "}
                <code>SSH_AUTH_SOCK</code>, or the OpenSSH agent service and Pageant on Windows.
                A security key (FIDO2) held by the agent works too, except on Windows.
              </p>
              <AgentKeyChoice
                fingerprint={agentKey}
                comment={agentKeyComment}
                error={fieldErrors.agent_key}
                onChange={(fingerprint, comment) => {
                  setAgentKey(fingerprint);
                  setAgentKeyComment(comment);
                  clearFieldError("agent_key");
                }}
              />
            </TabsContent>
          </Tabs>

        </div>

        {/* Beside the buttons, not at the end of a form that may be scrolled away. */}
        {visibleError && (
          <p
            role="alert"
            aria-live="assertive"
            id="credential-form-error"
            className="mx-6 mt-3 shrink-0 text-sm text-destructive bg-destructive/10 px-3 py-2 rounded-md"
          >
            {visibleError}
          </p>
        )}

        <DialogFooter className="px-6 py-3 border-t bg-background shrink-0">
          <Button
            type="button"
            variant="outline"
            onClick={requestCloseDialog}
            disabled={isSubmitting}
            data-testid="credential-form-cancel"
          >
            Cancel
          </Button>
          <Button
            type="submit"
            disabled={isSubmitting || secretsLoading}
            aria-busy={isSubmitting || secretsLoading}
            data-testid="credential-form-submit"
            aria-describedby={visibleError ? "credential-form-error" : undefined}
          >
            {isSubmitting ? "Saving..." : credential ? "Update" : "Create"}
          </Button>
        </DialogFooter>
      </form>
      {/* Mounted while open only, so a failed attempt's error does not come back. */}
      {generateOpen && (
        <GenerateKeyDialog
          open
          onOpenChange={setGenerateOpen}
          nameHint={name}
          onGenerated={handleGenerated}
        />
      )}
    </>
  );

  return (
    <>
      <Dialog
        open={open}
        onOpenChange={(o) => {
          if (o) {
            onOpenChange(true);
            return;
          }
          requestCloseDialog();
        }}
      >
        <DialogContent
          className="p-0 gap-0 overflow-hidden"
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            firstFieldRef.current?.focus();
          }}
        >
          {renderedForm}
        </DialogContent>
      </Dialog>
      <ConfirmDialog
        open={guard.confirmOpen}
        onOpenChange={(o) => {
          if (!o) guard.cancelDiscard();
        }}
        title="Discard unsaved changes?"
        description="You have unsaved changes to this credential. Discard them and close the form?"
        confirmLabel="Discard"
        cancelLabel="Keep editing"
        variant="destructive"
        onConfirm={guard.confirmDiscard}
      />
    </>
  );
}
