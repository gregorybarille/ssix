import { ConnectionType } from "@/types";
import { ConnectError } from "@/components/terminal/HostKeyChanged";
import { Button } from "@/components/ui/button";
import { SuggestInput } from "@/components/common/SuggestInput";
import { FormFields } from "@/components/ui/form-fields";
import { Input } from "@/components/ui/input";
import { PasswordInput } from "@/components/ui/password-input";
import { Label } from "@/components/ui/label";
import { FieldHelp, FieldLabel, FormFold, FormSection } from "@/components/ui/field-help";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { FormFooter } from "@/components/ui/form-footer";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { FieldError, invalidAria, PortField } from "./ConnectionFormFields";
import { envErrors } from "@/lib/env";
import { isForwardType } from "@/lib/sshTerms";
import { ChoiceSelect } from "./form/ChoiceSelect";
import {
  CONNECTION_TYPE_CHOICES,
  FORWARD_KIND_CHOICES,
  FORWARD_KIND_HELP,
  ForwardKinds,
} from "./form/ForwardKinds";
import { AuthOptions } from "./form/AuthOptions";
import { SessionOptions } from "./form/SessionOptions";
import { TerminalOptions } from "./form/TerminalOptions";
import { FolderField } from "./form/FolderField";
import { BulkRows } from "./form/BulkRows";
import { Checkbox } from "@/components/ui/checkbox";
import { TagInput } from "@/components/ui/tag-input";
import { ColorSwatches } from "@/components/ui/color-swatches";
import { TMUX_LOGIN_COMMAND, WSL_PROXY_COMMAND } from "@/lib/platform";
import { CheckCircle2, XCircle } from "lucide-react";
import { cn } from "@/lib/utils";
import { submitWithoutReset } from "@/lib/formSubmit";
import { ConfirmDialog } from "@/components/common/ConfirmDialog";
import {
  useConnectionFormModel,
  VERBOSITY_LEVELS,
  type AuthMethod,
  type ConnectionFormProps,
} from "./form/useConnectionFormModel";
import { CredentialPicker, HopSection, TargetSection } from "./form/EndpointSections";

export type { ConnectionFormProps };

export function ConnectionForm(props: ConnectionFormProps) {
  const m = useConnectionFormModel(props);
  const {
    open,
    onOpenChange,
    connection,
    isClone,
    form,
    setForm,
    inheritedColor,
    connectionType,
    setConnectionType,
    authMethod,
    inlineUsername,
    setInlineUsername,
    inlinePassword,
    setInlinePassword,
    inlineKeyPath,
    setInlineKeyPath,
    inlinePassphrase,
    setInlinePassphrase,
    setInlineCredentialName,
    saveCredential,
    advanced,
    advancedOpen,
    setAdvancedOpen,
    updateAdvanced,
    firstFieldRef,
    several,
    setSeveral,
    bulkRows,
    setBulkRows,
    varying,
    setVarying,
    portInputs,
    portErrors,
    fieldErrors,
    clearFieldError,
    updatePort,
    offersSeveral,
    isSeveral,
    guard,
    requestCloseDialog,
    installBusy,
    isTwoHop,
    hasDestination,
    isWindows,
    terms,
    needsTargetAuth,
    showsFolder,
    updateFolder,
    opening,
    formRef,
    submitAction,
    isSubmitting,
    visibleError,
    testState,
    isTesting,
    runTest,
    title,
    saveCredentialFields,
    switchAuthMethod,
    formDescription,
    tableProblem,
  } = m;

  const kindSelect = (
    <div className="space-y-4 [&_[data-slot=select-trigger]]:w-full">
      <ChoiceSelect
        id="connection_type"
        label="Type"
        testId="connection-form-type"
        value={isForwardType(connectionType) ? "port_forward" : connectionType}
        choices={CONNECTION_TYPE_CHOICES}
        onChange={(v) => {
          setConnectionType(v as ConnectionType);
          // Only a direct connection can ask for its login: another kind picks a credential.
          if (v !== "direct" && authMethod === "ask") switchAuthMethod("credential");
        }}
      />
      {isForwardType(connectionType) && (
        <ChoiceSelect
          id="forward_kind"
          label="Kind"
          testId="connection-form-forward-kind"
          help={FORWARD_KIND_HELP}
          value={connectionType}
          choices={FORWARD_KIND_CHOICES}
          onChange={(v) => setConnectionType(v as ConnectionType)}
        />
      )}
    </div>
  );

  const severalToggle = offersSeveral && connectionType === "direct" && (
    <div className="space-y-1">
      <div className="flex items-center gap-2">
        <Checkbox
          id="connection-form-several"
          checked={several}
          onCheckedChange={(v) => {
            const on = v === true;
            setSeveral(on);
            if (!on) {
              // The name given for the shared credential, unless the user asked to save it.
              if (!saveCredential) {
                setInlineCredentialName("");
                clearFieldError("inline_name");
              }
              // Refused only for several connections.
              clearFieldError("host_key_alias");
            }
          }}
          aria-describedby="connection-form-several-help"
          data-testid="connection-form-several"
        />
        <FieldLabel
          htmlFor="connection-form-several"
          className="font-normal"
          helpId="connection-form-several-help"
          help="A table takes the place of the name and host: a row per connection, with its port and tags too if they vary. Everything else in this form is shared by all of them, and they are created in one save, or none."
        >
          Several connections at once
        </FieldLabel>
      </div>
    </div>
  );

  // The port shared by every row, unless it varies from row to row.
  const portField = (
    <PortField
      id="port"
      label="Port"
      value={portInputs.port}
      onChange={(raw) => updatePort("port", raw)}
      error={portErrors.port}
      testId="connection-form-port"
    />
  );

  const severalFields = (
    <>
      {!varying.port && <div className="grid grid-cols-2 gap-4">{portField}</div>}
      <BulkRows
        rows={bulkRows}
        onRowsChange={setBulkRows}
        varying={varying}
        onVaryingChange={setVarying}
        problem={tableProblem}
        // Marked once a save was refused, as the form's other fields are.
        markInvalid={!!visibleError}
      />
    </>
  );

  const singleFields = (
    <>
      <div className="space-y-2">
        <Label htmlFor="name">Connection Name *</Label>
        <Input
          id="name"
          ref={firstFieldRef}
          placeholder="my-server"
          value={form.name}
          onChange={(e) => {
            setForm({ ...form, name: e.target.value });
            clearFieldError("name");
          }}
          required
          data-testid="connection-form-name"
          {...invalidAria(fieldErrors.name, "name-error")}
        />
        <FieldError id="name-error" message={fieldErrors.name} />
      </div>

      {connectionType === "direct" && (
        <div className="grid grid-cols-2 gap-4">
          <div className="space-y-2">
            <Label htmlFor="host">Host *</Label>
            <SuggestInput
              saved="host"
              id="host"
              placeholder="192.168.1.1"
              value={form.host}
              onChange={(host) => {
                setForm({ ...form, host });
                clearFieldError("host");
              }}
              required
              data-testid="connection-form-host"
              {...invalidAria(fieldErrors.host, "host-error")}
            />
            <FieldError
              id="host-error"
              message={fieldErrors.host}
              testId="connection-form-host-error"
            />
          </div>
          {portField}
        </div>
      )}
    </>
  );

  const formFields = (
    <>
      {kindSelect}
      {severalToggle}

      {isSeveral ? severalFields : singleFields}

      {isTwoHop && (
        <>
          <HopSection m={m} />
          {hasDestination && <TargetSection m={m} />}
          <ForwardKinds
            connectionType={connectionType}
            ports={{ inputs: portInputs, errors: portErrors, onChange: updatePort }}
            bind={{
              value: form.bind_address ?? "",
              error: fieldErrors.bind_address,
              onChange: (raw) => {
                setForm({ ...form, bind_address: raw });
                clearFieldError("bind_address");
              },
            }}
          />
        </>
      )}

      {needsTargetAuth && (
        <div className="space-y-3">
          <Label>
            {connectionType === "jump_shell"
              ? "Target Authentication"
              : "Authentication"}
          </Label>
          <Tabs value={authMethod} onValueChange={(v) => switchAuthMethod(v as AuthMethod)}>
            <TabsList className="min-h-9 w-full flex-wrap group-data-[orientation=horizontal]/tabs:h-auto">
              <TabsTrigger value="credential" className="flex-1 text-xs">
                Saved Credential
              </TabsTrigger>
              <TabsTrigger
                value="password"
                className="flex-1 text-xs"
                data-testid="connection-form-auth-password"
              >
                Password
              </TabsTrigger>
              <TabsTrigger value="ssh_key" className="flex-1 text-xs">
                SSH Key
              </TabsTrigger>
              {connectionType === "direct" && (
                <TabsTrigger value="ask" className="flex-1 text-xs" data-testid="connection-form-auth-ask">
                  Ask when connecting
                </TabsTrigger>
              )}
            </TabsList>

            <TabsContent value="ask" className="space-y-3 mt-3" hidden={connectionType !== "direct"}>
              <p className="text-xs text-muted-foreground" data-testid="connection-form-ask-note">
                No credential is saved. Each time a terminal opens this connection, it asks for a user
                name and password in the terminal. Transferring files, the Files view and commands
                whose results show in the app need a saved credential.
              </p>
            </TabsContent>

            <TabsContent value="credential" className="space-y-3 mt-3">
              <CredentialPicker m={m} />
            </TabsContent>

            <TabsContent value="password" className="space-y-3 mt-3">
              <div className="space-y-2">
                <Label htmlFor="inline-username">Username *</Label>
                <SuggestInput
                  saved="username"
                  id="inline-username"
                  data-testid="connection-form-inline-username"
                  placeholder="root"
                  value={inlineUsername}
                  onChange={(username) => {
                    setInlineUsername(username);
                    clearFieldError("inline_username");
                  }}
                  aria-required="true"
                  {...invalidAria(fieldErrors.inline_username, "inline-username-error")}
                />
                <FieldError id="inline-username-error" message={fieldErrors.inline_username} />
              </div>
              <div className="space-y-2">
                <Label htmlFor="inline-password">Password *</Label>
                <PasswordInput
                  id="inline-password"
                  data-testid="connection-form-inline-password"
                  placeholder="••••••••"
                  value={inlinePassword}
                  onChange={(e) => {
                    setInlinePassword(e.target.value);
                    clearFieldError("inline_password");
                  }}
                  aria-required="true"
                  {...invalidAria(fieldErrors.inline_password, "inline-password-error")}
                />
                <FieldError id="inline-password-error" message={fieldErrors.inline_password} />
              </div>
              {saveCredentialFields("password", "conn-save-credential-password", "password-cred-name", "server-cred")}
            </TabsContent>

            <TabsContent value="ssh_key" className="space-y-3 mt-3">
              <div className="space-y-2">
                <Label htmlFor="key-username">Username *</Label>
                <SuggestInput
                  saved="username"
                  id="key-username"
                  placeholder="root"
                  value={inlineUsername}
                  onChange={(username) => {
                    setInlineUsername(username);
                    clearFieldError("inline_username");
                  }}
                  aria-required="true"
                  {...invalidAria(fieldErrors.inline_username, "key-username-error")}
                />
                <FieldError id="key-username-error" message={fieldErrors.inline_username} />
              </div>
              <div className="space-y-2">
                <Label htmlFor="key-path">Private Key Path *</Label>
                <Input
                  id="key-path"
                  placeholder="~/.ssh/id_rsa"
                  value={inlineKeyPath}
                  onChange={(e) => {
                    setInlineKeyPath(e.target.value);
                    clearFieldError("inline_key_path");
                  }}
                  aria-required="true"
                  {...invalidAria(fieldErrors.inline_key_path, "key-path-error")}
                />
                <FieldError id="key-path-error" message={fieldErrors.inline_key_path} />
              </div>
              <div className="space-y-2">
                <Label htmlFor="key-passphrase">Passphrase (optional)</Label>
                <PasswordInput
                  id="key-passphrase"
                  placeholder="••••••••"
                  value={inlinePassphrase}
                  onChange={(e) => setInlinePassphrase(e.target.value)}
                />
              </div>
              {saveCredentialFields("ssh_key", "conn-save-credential-key", "ssh-cred-name", "server-key")}
            </TabsContent>
          </Tabs>
        </div>
      )}

      <FormFold
        id="conn-advanced-options"
        title="Advanced options"
        open={advancedOpen}
        onOpenChange={setAdvancedOpen}
      >
      <FormSection id="conn-organize-heading" title="Organize">
      <div className="space-y-2">
        <Label htmlFor="tags">Tags</Label>
        <TagInput
          // A tag still being typed belongs to the item it was typed for.
          key={opening}
          id="tags"
          value={form.tags ?? []}
          onChange={(tags) => {
            setForm({ ...form, tags });
            clearFieldError("tags");
          }}
          placeholder="Press Space, Enter or comma to add a tag"
          {...invalidAria(fieldErrors.tags, "tags-error")}
        />
        <FieldError id="tags-error" message={fieldErrors.tags} />
      </div>

      {showsFolder && (
        <FolderField
          value={advanced.folder ?? ""}
          onChange={updateFolder}
          error={fieldErrors.folder}
        />
      )}

      <div className="space-y-2">
        <div className="flex items-center gap-1.5">
          <h3 id="conn-color-heading" className="text-sm font-medium">
            Color
          </h3>
          <FieldHelp id="conn-color-help" label="Color">
            Marks this connection&apos;s terminal tabs. None takes the color of its first tag
            that has one.
          </FieldHelp>
        </div>
        <ColorSwatches
          aria-labelledby="conn-color-heading"
          value={form.color ?? undefined}
          onChange={(color) => setForm({ ...form, color })}
          noneLabel={inheritedColor ? `None: ${inheritedColor.tag}'s` : "None"}
        />
      </div>
      </FormSection>

      <FormSection id="conn-advanced-heading" title="SSH">

      <div className="space-y-2">
        <FieldLabel
          htmlFor="extra_args"
          helpId="extra_args-hint"
          help={
            <>
              Extra flags for the SSH session, such as <code>-C</code> for compression.
              Unknown flags are ignored.
            </>
          }
        >
          Additional SSH Arguments
        </FieldLabel>
        <Input
          id="extra_args"
          data-testid="connection-form-extra-args"
          placeholder="-C (compression)"
          value={form.extra_args ?? ""}
          onChange={(e) => {
            setForm({ ...form, extra_args: e.target.value });
            clearFieldError("extra_args");
          }}
          aria-describedby="extra_args-hint"
          {...invalidAria(fieldErrors.extra_args, "extra_args-error")}
        />
        <FieldError
          id="extra_args-error"
          message={fieldErrors.extra_args}
          testId="connection-form-extra-args-error"
        />
      </div>

      <div className="space-y-2">
        <div className="flex items-center justify-between gap-2">
          <FieldLabel
            htmlFor="proxy_command"
            helpId="proxy_command-hint"
            help={
              <>
                Like <code>ProxyCommand</code> in <code>ssh_config</code>: SSIX runs this
                command and talks SSH over its input and output instead of opening a
                TCP connection to the {isTwoHop ? terms.hop.toLowerCase() : "host"}.{" "}
                <code>%h</code>, <code>%p</code> and <code>%r</code> stand for its host,
                port and user.
                {isWindows && (
                  <>
                    {" "}
                    <strong>WSL</strong> connects from inside your WSL
                    distribution (it needs <code>nc</code> there).
                  </>
                )}
              </>
            }
          >
            Proxy Command
          </FieldLabel>
          {isWindows && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              title="Through WSL"
              aria-label="Through WSL"
              data-testid="connection-form-proxy-wsl"
              onClick={() => {
                setForm({ ...form, proxy_command: WSL_PROXY_COMMAND });
                clearFieldError("proxy_command");
              }}
            >
              WSL
            </Button>
          )}
        </div>
        <Input
          id="proxy_command"
          data-testid="connection-form-proxy-command"
          placeholder="nc %h %p"
          value={form.proxy_command ?? ""}
          onChange={(e) => {
            setForm({ ...form, proxy_command: e.target.value });
            clearFieldError("proxy_command");
          }}
          aria-describedby="proxy_command-hint"
          {...invalidAria(fieldErrors.proxy_command, "proxy_command-error")}
        />
        <FieldError
          id="proxy_command-error"
          message={fieldErrors.proxy_command}
          testId="connection-form-proxy-command-error"
        />
      </div>

      <div className="space-y-2">
        <FieldLabel
          htmlFor="host_key_alias"
          helpId="host_key_alias-hint"
          help={
            <>
          Like <code>HostKeyAlias</code> in <code>ssh_config</code>: the name the{" "}
          {isForwardType(connectionType) ? "SSH server" : isTwoHop ? "target" : "host"}&apos;s key
          is recorded under, in place of its address. Give each server its own when two of them
          share an address, for example behind different jump hosts, so one is not taken for the
          other with a changed key. Empty uses the address.
            </>
          }
        >
          Host Key Alias
        </FieldLabel>
        <Input
          id="host_key_alias"
          data-testid="connection-form-host-key-alias"
          placeholder="prod-db"
          value={advanced.host_key_alias ?? ""}
          onChange={(e) => {
            updateAdvanced({ host_key_alias: e.target.value || undefined });
            clearFieldError("host_key_alias");
          }}
          aria-describedby="host_key_alias-hint"
          {...invalidAria(fieldErrors.host_key_alias, "host_key_alias-error")}
        />
        <FieldError
          id="host_key_alias-error"
          message={fieldErrors.host_key_alias}
          testId="connection-form-host-key-alias-error"
        />
      </div>

      <div className="space-y-2">
        <div className="flex items-center justify-between gap-2">
          <FieldLabel
            htmlFor="login_command"
            helpId="login_command-hint"
            help={
              <>
                Runs after login, for example to switch user.
                {!isForwardType(connectionType) && (
                  <>
                    {" "}
                    <strong>tmux</strong> starts the server&apos;s tmux session{" "}
                    <code>ssix</code>, or joins it if it runs: programs survive a dropped
                    connection, and a reconnect comes back to them. The server needs tmux, and
                    every connection using it for the same account shares that one session.
                  </>
                )}
              </>
            }
          >
            Login Command
          </FieldLabel>
          {!isForwardType(connectionType) && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              title="Keep with tmux"
              aria-label="Keep with tmux"
              data-testid="connection-form-login-tmux"
              onClick={() => setForm({ ...form, login_command: TMUX_LOGIN_COMMAND })}
            >
              tmux
            </Button>
          )}
        </div>
        <Input
          id="login_command"
          data-testid="connection-form-login-command"
          placeholder="sudo su - deploy"
          value={form.login_command ?? ""}
          onChange={(e) => setForm({ ...form, login_command: e.target.value })}
          aria-describedby="login_command-hint"
        />
      </div>

      <div className="space-y-2">
        <FieldLabel
          htmlFor="remote_path"
          helpId="remote_path-hint"
          help="Where shells start, and the base path of SCP transfers."
        >
          Remote Path
        </FieldLabel>
        <SuggestInput
          saved="path"
          id="remote_path"
          data-testid="connection-form-remote-path"
          placeholder="/srv/app"
          value={form.remote_path ?? ""}
          onChange={(remote_path) => setForm({ ...form, remote_path })}
          aria-describedby="remote_path-hint"
        />
      </div>

      <div className="space-y-2">
        <FieldLabel
          htmlFor="verbosity"
          helpId="verbosity-hint"
          help={
            <>
          Like <code>ssh -v</code>: each level adds debug lines to the Logs view.
          -v shows the connection steps (key exchange, host key, authentication,
          channels), -vv adds the negotiated ciphers, MACs and compression, and
          -vvv the algorithms SSIX offers and how long each step took.
            </>
          }
        >
          Verbosity Level
        </FieldLabel>
        <Select
          value={String(form.verbosity ?? 0)}
          onValueChange={(v) => setForm({ ...form, verbosity: Number(v) })}
        >
          <SelectTrigger
            id="verbosity"
            aria-describedby="verbosity-hint"
            data-testid="connection-form-verbosity"
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {VERBOSITY_LEVELS.map((level) => (
              <SelectItem key={level.value} value={String(level.value)} data-name={level.label}>
                {level.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      {/* Per-stream option sections (see form/advanced.ts). */}
      <AuthOptions advanced={advanced} onChange={updateAdvanced} connectionType={connectionType} />
      </FormSection>
      {/* Keyed like the tags: a refused keepalive text belongs to this opening. */}
      <SessionOptions
        key={opening}
        advanced={advanced}
        onChange={updateAdvanced}
        // From a refused save on, as the rows are now.
        envErrors={fieldErrors.env ? envErrors(advanced.env) : undefined}
      />
      <TerminalOptions advanced={advanced} onChange={updateAdvanced} />
      </FormFold>

    </>
  );

  const formFooter = (
    <>
      {/* Beside the buttons, not at the end of a form that may be scrolled away. */}
      {visibleError && (
        <p
          role="alert"
          aria-live="assertive"
          id="connection-form-error"
          data-testid="connection-form-error"
          className="mx-6 mt-3 shrink-0 text-sm text-destructive bg-destructive/10 px-3 py-2 rounded-md"
        >
          {visibleError}
        </p>
      )}
      {/* A box in the colour of the outcome, beside the buttons: a grey line there went unseen. */}
      {!isSeveral && (testState.error || testState.elapsedMs !== undefined) && (
        <div
          role={testState.error ? "alert" : "status"}
          className={cn(
            "mx-6 mt-3 flex shrink-0 items-start gap-2 rounded-md px-3 py-2 text-sm",
            // The status text tokens are >= 4.5:1 on their own tint, in both themes.
            testState.error
              ? "bg-destructive/10 text-destructive"
              : "bg-success/10 text-success",
          )}
          data-testid="connection-form-test-result"
          data-outcome={testState.error ? "error" : "ok"}
        >
          {testState.error ? (
            <XCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          ) : (
            <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          )}
          <div className="min-w-0 break-words">
            {testState.error ? (
              <ConnectError error={testState.error} testId="connection-form-trust-host-key" />
            ) : (
              `Test passed: connected in ${((testState.elapsedMs ?? 0) / 1000).toFixed(1)} s, then disconnected.`
            )}
          </div>
        </div>
      )}
      <FormFooter
        testIdPrefix="connection-form"
        onCancel={requestCloseDialog}
        busy={isSubmitting}
        held={installBusy}
        submitLabel={
          isClone
            ? "Clone"
            : connection
            ? "Save"
            : "Create"
        }
        describedBy={visibleError ? "connection-form-error" : undefined}
      >
        {/* A test signs in to one host: open one of the connections to try it. */}
        {!isSeveral && (
        <Button
          type="button"
          variant="outline"
          onClick={() => void runTest()}
          // Nothing to sign in with until a terminal asks.
          disabled={isSubmitting || isTesting || (needsTargetAuth && authMethod === "ask")}
          title={needsTargetAuth && authMethod === "ask" ? "Asks for its login when a terminal opens it: open one to try it" : undefined}
          aria-busy={isTesting}
          data-testid="connection-form-test"
        >
          {isTesting ? "Testing…" : "Test"}
        </Button>
        )}
      </FormFooter>
    </>
  );

  const renderedForm = (
    <>
      <DialogHeader className="px-6 pt-6 pb-3 shrink-0 border-b">
        <DialogTitle>{title}</DialogTitle>
        <DialogDescription className="sr-only">
          {formDescription}
        </DialogDescription>
      </DialogHeader>
      <form
        ref={formRef}
        // The fields are checked by the submit, each message under its field;
        // the browser's own bubble would stop that check and show elsewhere.
        noValidate
        onSubmit={submitWithoutReset(submitAction)}
        className="flex flex-col flex-1 min-h-0"
        data-testid="connection-form"
      >
        <FormFields>
          {formFields}
        </FormFields>
        {formFooter}
      </form>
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
        description="You have unsaved changes to this connection. Discard them and close the form?"
        confirmLabel="Discard"
        variant="destructive"
        onConfirm={guard.confirmDiscard}
        testId="connection-discard"
      />
    </>
  );
}
