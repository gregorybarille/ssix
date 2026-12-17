
import { Button } from "@/components/ui/button";
import { SuggestInput } from "@/components/common/SuggestInput";
import { Label } from "@/components/ui/label";
import { CredentialSelect, FieldError, invalidAria, PortField } from "@/components/connections/ConnectionFormFields";
import { titleCase } from "@/lib/sshTerms";
import { InstallKeyDialog } from "@/components/credentials/InstallKeyDialog";
import { UploadCloud } from "lucide-react";
import type { ConnectionFormModel } from "./useConnectionFormModel";

/** The saved credential to sign in with, or the fields to type one in. */
export function CredentialPicker({ m }: { m: ConnectionFormModel }) {
  const {
    credentials,
    onCreateCredential,
    form,
    setForm,
    connectionType,
    advanced,
    setPortErrors,
    fieldErrors,
    setFieldErrors,
    clearFieldError,
    selectedCredential,
    ownCredentialId,
    installTarget,
    installJumpHost,
    installRouteErrors,
    installPortErrors,
    badInstallPort,
    canInstallKey,
    installFor,
    setInstallFor,
    installKept,
    setInstallKept,
    onInstallBusyChange,
    startNewCredential,
  } = m;
  return (
    <div className="space-y-2">
      <CredentialSelect
        id="credential"
        aria-label={connectionType === "jump_shell" ? "Target credential" : "Credential"}
        required
        credentials={credentials}
        value={form.credential_id}
        ownCredentialId={ownCredentialId}
        onChange={(credential_id) => {
          setForm({ ...form, credential_id });
          clearFieldError("credential_id");
        }}
        onCreateNew={onCreateCredential ? startNewCredential : undefined}
        testId="connection-form-credential"
        error={fieldErrors.credential_id}
        errorId="credential-error"
      />
      <FieldError
        id="credential-error"
        message={fieldErrors.credential_id}
        testId="connection-form-credential-error"
      />
      {canInstallKey && selectedCredential && (
        <Button
          type="button"
          variant="outline"
          size="sm"
          title="Install the public key on the server"
          aria-label="Install key on remote"
          onClick={() => {
            // The route's fields are checked here, under each field, as a
            // save would: the panel's own errors are for the install itself.
            const errors = installRouteErrors();
            if (Object.keys(errors).length > 0 || badInstallPort) {
              setFieldErrors((errs) => ({ ...errs, ...errors }));
              setPortErrors((errs) => ({ ...errs, ...installPortErrors }));
              return;
            }
            setInstallKept(false);
            setInstallFor(selectedCredential);
          }}
        >
          <UploadCloud className="h-3.5 w-3.5 mr-1.5" aria-hidden="true" />
          Install
        </Button>
      )}
      {installFor && (canInstallKey || installKept) && (
        <InstallKeyDialog
          // A panel opened for another key starts over, password included.
          key={installFor.id}
          open
          onOpenChange={(open) => !open && setInstallFor(null)}
          credentialId={installFor.id}
          defaultHost={installTarget.host}
          defaultPort={installTarget.port}
          defaultUsername={installFor.username}
          hostKeyAlias={advanced.host_key_alias}
          jumpHost={installJumpHost}
          proxyCommand={form.proxy_command}
          formPortError={
            badInstallPort &&
            `The form's ${badInstallPort.label}: ${installPortErrors[badInstallPort.key]}`
          }
          onBusyChange={onInstallBusyChange}
        />
      )}
    </div>
  );
}

/** The jump host (or SSH server) a forward or a two-hop connection goes through. */
export function HopSection({ m }: { m: ConnectionFormModel }) {
  const {
    credentials,
    form,
    setForm,
    connectionType,
    portInputs,
    portErrors,
    fieldErrors,
    clearFieldError,
    updatePort,
    terms,
  } = m;
  return (
    <div className="rounded-lg border p-4 space-y-4">
      <p className="text-sm font-medium text-muted-foreground">{terms.hop}</p>
      <div className="grid grid-cols-2 gap-4">
        <div className="space-y-2">
          <Label htmlFor="gateway_host">{titleCase(terms.hopHost)} *</Label>
          <SuggestInput
            saved="host"
            id="gateway_host"
            placeholder={connectionType === "jump_shell" ? "bastion.example.com" : "ssh.example.com"}
            value={form.gateway_host ?? ""}
            onChange={(gateway_host) => {
              setForm({ ...form, gateway_host });
              clearFieldError("gateway_host");
            }}
            data-testid="connection-form-hop-host"
            {...invalidAria(fieldErrors.gateway_host, "gateway_host-error")}
          />
          <FieldError id="gateway_host-error" message={fieldErrors.gateway_host} />
        </div>
        <PortField
          id="gateway_port"
          label={titleCase(terms.hopPort)}
          value={portInputs.gateway_port}
          onChange={(raw) => updatePort("gateway_port", raw)}
          error={portErrors.gateway_port}
          testId="connection-form-hop-port"
        />
      </div>
      <div className="space-y-2">
        <Label htmlFor="gateway_credential">{titleCase(terms.hopCredential)} *</Label>
        <CredentialSelect
          id="gateway_credential"
          credentials={credentials}
          value={form.gateway_credential_id}
          onChange={(gateway_credential_id) => {
            setForm({ ...form, gateway_credential_id });
            clearFieldError("gateway_credential_id");
          }}
          required
          testId="connection-form-hop-credential"
          error={fieldErrors.gateway_credential_id}
          errorId="gateway_credential-error"
        />
        <FieldError id="gateway_credential-error" message={fieldErrors.gateway_credential_id} />
      </div>
    </div>
  );
}

/** The host a connection ends at. */
export function TargetSection({ m }: { m: ConnectionFormModel }) {
  const {
    form,
    setForm,
    connectionType,
    portInputs,
    portErrors,
    fieldErrors,
    clearFieldError,
    updatePort,
    terms,
  } = m;
  return (
    <div className="rounded-lg border p-4 space-y-4">
      <p className="text-sm font-medium text-muted-foreground">{terms.target}</p>
      <div className="grid grid-cols-2 gap-4">
        <div className="space-y-2">
          <Label htmlFor="destination_host">{titleCase(terms.targetHost)} *</Label>
          <SuggestInput
            saved="host"
            id="destination_host"
            placeholder={
              connectionType === "port_forward"
                ? "api.internal"
                : connectionType === "remote_forward"
                  ? "127.0.0.1"
                  : "internal.example.com"
            }
            value={form.destination_host ?? ""}
            onChange={(destination_host) => {
              setForm({ ...form, destination_host });
              clearFieldError("destination_host");
            }}
            data-testid="connection-form-target-host"
            {...invalidAria(fieldErrors.destination_host, "destination_host-error")}
          />
          <FieldError id="destination_host-error" message={fieldErrors.destination_host} />
        </div>
        <PortField
          id="destination_port"
          label={titleCase(terms.targetPort)}
          placeholder={
            connectionType === "port_forward"
              ? "80"
              : connectionType === "remote_forward"
                ? "3000"
                : "22"
          }
          value={portInputs.destination_port}
          onChange={(raw) => updatePort("destination_port", raw)}
          error={portErrors.destination_port}
          testId="connection-form-target-port"
        />
      </div>
    </div>
  );
}
