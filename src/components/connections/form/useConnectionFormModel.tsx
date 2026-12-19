import { errorMessage, toCommandError } from "@/lib/errors";
import { log as appLog } from "@/lib/log";
import { useActionState, useState, useEffect, useRef, useCallback, useMemo } from "react";
import { Connection, ConnectionAdvanced, ConnectionDraft, ConnectionInput, Credential, ConnectionType, TestAuth, TestConnectionInput, TestConnectionResult, type CommandError } from "@/types";
import { invoke } from "@/lib/tauri";
import { SaveCredentialFields } from "@/components/connections/ConnectionFormFields";
import { useFieldErrors } from "@/hooks/useFieldErrors";
import { bindAddressError } from "@/lib/bindAddress";
import { credentialFieldErrors, type CredentialFieldKey } from "@/lib/credentialValidation";
import { hopTerms, isForwardType } from "@/lib/sshTerms";
import { mirroredEndpoint } from "./endpoint";
import { DEFAULT_CONNECTION_ADVANCED, advancedFromConnection, advancedPayload, serializeAdvanced } from "./advanced";
import { EMPTY_ROW, NO_VARYING, isFilled, rowsProblem, rowTags, tableRowMessage, type BulkRow, type VaryingColumns } from "./BulkRows";
import { tagColorName } from "@/lib/colors";
import { useTagColors } from "@/hooks/useTagColors";
import { envErrors, envPayload } from "@/lib/env";
import { parseFolderPath } from "@/lib/folders";
import { hostError, trimLikeRust } from "@/lib/host";
import { nameError, proxyCommandError } from "@/lib/formRules";
import { parsePort } from "@/lib/port";
import { detectPlatform } from "@/lib/platform";
import { useUnsavedChangesGuard } from "@/hooks/useUnsavedChangesGuard";
import { useLeaveViewGuard } from "@/hooks/useLeaveViewGuard";
import { useConnectionsStore } from "@/store/useConnectionsStore";
import { useDialogsStore } from "@/store/useDialogsStore";
import { useOpeningCheck, useOpeningError } from "@/hooks/useOpeningError";
import { useRevealFirstError } from "@/hooks/useRevealFirstError";
import { connectionTextErrors } from "@/lib/connectionLimits";
import { showToast } from "@/services/appToast";
import { INSTALL_BUSY_MESSAGE } from "@/components/credentials/InstallKeyDialog";

/** `ask`: no credential, a user name and password asked in the terminal pane (direct only). */
export type AuthMethod = "password" | "ssh_key" | "credential" | "ask";

export interface ConnectionFormProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  connection?: Connection | null;
  credentials: Credential[];
  // Callers receive the discriminated `Connection`
  // (or `Omit<Connection, "id">` for new ones). Internally the form
  // builds a flat `ConnectionDraft` and narrows on submit.
  onSubmit: (data: ConnectionInput | Connection) => Promise<void>;
  onCreateCredential?: (data: Omit<Credential, "id">) => Promise<Credential>;
  /**
   * Delete a credential the form created for inline auth when the
   * connection save that needed it is refused, so retries never pile up
   * unused credentials.
   */
  onDiscardCredential?: (id: string) => Promise<void>;
  isClone?: boolean;
  /** The kind a new connection starts on; direct when not given. */
  initialType?: ConnectionType;
}

export const DEFAULT_FORM: ConnectionDraft = {
  name: "",
  host: "",
  port: 22,
  credential_id: undefined,
  type: "direct",
  verbosity: 0,
  extra_args: "",
  proxy_command: "",
  login_command: "",
  remote_path: "",
  tags: [],
  color: undefined,
};

export const EMPTY_INLINE = {
  inlineUsername: "",
  inlinePassword: "",
  inlineKeyPath: "",
  inlinePassphrase: "",
  inlineCredentialName: "",
  saveCredential: false,
};

export type PortInputs = Record<
  "port" | "gateway_port" | "destination_port" | "local_port" | "remote_port",
  string
>;

export type PortCheck = { key: keyof PortInputs; required: boolean; label: string };

/** Each checked port's error, and the value of each valid one. */
export function checkPortInputs(inputs: PortInputs, checks: PortCheck[]) {
  const errors: Partial<Record<keyof PortInputs, string>> = {};
  const values: Partial<Record<keyof PortInputs, number>> = {};
  for (const check of checks) {
    const parsed = parsePort(inputs[check.key]);
    if (parsed.error) {
      errors[check.key] = parsed.error;
    } else if (parsed.value === null && check.required) {
      errors[check.key] = `${check.label} is required`;
    } else if (parsed.value !== null) {
      values[check.key] = parsed.value;
    }
  }
  return { errors, values };
}

export const DEFAULT_PORT_INPUTS: PortInputs = {
  port: "22",
  gateway_port: "22",
  destination_port: "22",
  local_port: "",
  remote_port: "",
};

/**
 * The form state for a freshly opened dialog: the defaults for a new
 * connection, or the saved connection's values when editing / cloning.
 * Pure, so the init effect and the unsaved-changes baseline share it.
 */
/**
 * Whether a connection uses anything in the "Advanced options" fold, so the
 * form opens it to show what is set. A new connection uses nothing.
 */
export function usesAdvancedOptions(form: ConnectionDraft, advanced: ConnectionAdvanced): boolean {
  const formSet =
    (form.tags?.length ?? 0) > 0 ||
    !!form.color ||
    !!form.extra_args ||
    !!form.proxy_command ||
    !!form.login_command ||
    !!form.remote_path ||
    (form.verbosity ?? 0) > 0;
  const advancedSet = Object.entries(advanced).some(
    ([key, value]) =>
      value !== undefined &&
      value !== null &&
      value !== "" &&
      value !== DEFAULT_CONNECTION_ADVANCED[key as keyof ConnectionAdvanced],
  );
  return formSet || advancedSet;
}

export function initialFormState(
  connection: Connection | null | undefined,
  isClone: boolean,
): {
  form: ConnectionDraft;
  portInputs: PortInputs;
  connectionType: ConnectionType;
  authMethod: AuthMethod;
  advanced: ConnectionAdvanced;
} {
  if (!connection) {
    return {
      form: DEFAULT_FORM,
      portInputs: DEFAULT_PORT_INPUTS,
      connectionType: "direct",
      authMethod: "credential",
      advanced: DEFAULT_CONNECTION_ADVANCED,
    };
  }
  // Gateway fields exist on every two-hop kind; destination, local and
  // remote ports only on some. `in` narrows the union per field.
  const form: ConnectionDraft = {
    name: isClone ? `${connection.name} (copy)` : connection.name,
    host: connection.host,
    port: connection.port,
    credential_id: connection.credential_id ?? undefined,
    type: connection.type,
    verbosity: connection.verbosity ?? 0,
    extra_args: connection.extra_args ?? "",
    proxy_command: connection.proxy_command ?? "",
    login_command: connection.login_command ?? "",
    remote_path: connection.remote_path ?? "",
    tags: connection.tags ?? [],
    color: connection.color,
    ...(connection.type !== "direct"
      ? {
          gateway_host: connection.gateway_host,
          gateway_port: connection.gateway_port,
          gateway_credential_id: connection.gateway_credential_id,
        }
      : {}),
    ...("destination_host" in connection
      ? {
          destination_host: connection.destination_host,
          destination_port: connection.destination_port,
        }
      : {}),
    ...("bind_address" in connection ? { bind_address: connection.bind_address } : {}),
    ...("local_port" in connection ? { local_port: connection.local_port } : {}),
    ...("remote_port" in connection ? { remote_port: connection.remote_port } : {}),
  };
  return {
    form,
    portInputs: {
      port: String(connection.port ?? 22),
      gateway_port: String(connection.type !== "direct" ? connection.gateway_port : 22),
      destination_port: String(
        "destination_port" in connection ? connection.destination_port : 22,
      ),
      local_port: "local_port" in connection ? String(connection.local_port) : "",
      remote_port: "remote_port" in connection ? String(connection.remote_port) : "",
    },
    connectionType: connection.type,
    // Saved to ask for its login: the choice it was saved with. A credential
    // deleted since leaves the picker empty instead, flagged on save.
    authMethod: connection.type === "direct" && connection.ask_login ? "ask" : "credential",
    advanced: advancedFromConnection(connection),
  };
}

/**
 * Stable serialization of every piece of form state we want to track
 * for unsaved-changes detection. Field order is fixed so the output is
 * deterministic across renders.
 */
export function serializeFormState(s: {
  form: ConnectionDraft;
  portInputs: Record<string, string>;
  connectionType: ConnectionType;
  authMethod: AuthMethod;
  advanced: ConnectionAdvanced;
  inlineUsername: string;
  inlinePassword: string;
  inlineKeyPath: string;
  inlinePassphrase: string;
  inlineCredentialName: string;
  saveCredential: boolean;
}): string {
  return JSON.stringify([
    s.form.name,
    s.form.host,
    s.form.credential_id ?? null,
    s.form.type,
    s.form.verbosity ?? 0,
    s.form.extra_args ?? "",
    s.form.proxy_command ?? "",
    s.form.login_command ?? "",
    s.form.remote_path ?? "",
    s.form.tags ?? [],
    s.form.color ?? null,
    s.form.gateway_host ?? null,
    s.form.gateway_credential_id ?? null,
    s.form.destination_host ?? null,
    s.form.bind_address ?? "",
    s.form.local_port ?? null,
    s.form.remote_port ?? null,
    s.portInputs,
    s.connectionType,
    s.authMethod,
    serializeAdvanced(s.advanced),
    s.inlineUsername,
    // We deliberately track inline secrets so typing a password and
    // closing the dialog still warns the user.
    s.inlinePassword,
    s.inlineKeyPath,
    s.inlinePassphrase,
    s.inlineCredentialName,
    s.saveCredential,
  ]);
}

/** The verbosity choices, named after the `ssh` flags they match. */
export const VERBOSITY_LEVELS = [
  { value: 0, label: "Quiet (default)" },
  { value: 1, label: "-v (connection steps)" },
  { value: 2, label: "-vv (negotiated algorithms)" },
  { value: 3, label: "-vvv (everything)" },
] as const;

/**
 * Everything the connection form knows and does, apart from how it looks: its
 * state, the checks before a save, the save itself, the connection test, the
 * credential fields and the guard against losing unsaved changes. The form
 * (`ConnectionForm`) and its sections render what this returns.
 */
export function useConnectionFormModel(props: ConnectionFormProps) {
  const {
    open,
    onOpenChange,
    connection,
    credentials,
    onSubmit,
    onCreateCredential,
    onDiscardCredential,
    isClone = false,
    initialType,
  } = props;
  const [form, setForm] = useState<ConnectionDraft>(DEFAULT_FORM);
  // With no colour of its own, the connection shows its first coloured tag's.
  const tagColors = useTagColors();
  const inheritedColor = useMemo(() => {
    for (const tag of form.tags ?? []) {
      const color = tagColorName(tag, tagColors);
      if (color) return { tag, color };
    }
    return null;
  }, [form.tags, tagColors]);
  const [connectionType, setConnectionType] = useState<ConnectionType>("direct");
  const [authMethod, setAuthMethod] = useState<AuthMethod>("credential");
  const [inlineUsername, setInlineUsername] = useState("");
  const [inlinePassword, setInlinePassword] = useState("");
  const [inlineKeyPath, setInlineKeyPath] = useState("");
  const [inlinePassphrase, setInlinePassphrase] = useState("");
  const [inlineCredentialName, setInlineCredentialName] = useState("");
  const [saveCredential, setSaveCredential] = useState(false);
  // The per-connection options the section files under `connections/form/`
  // edit; carried as one object through load, dirty-tracking and submit.
  const [advanced, setAdvanced] = useState<ConnectionAdvanced>(DEFAULT_CONNECTION_ADVANCED);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const updateAdvanced = (partial: Partial<ConnectionAdvanced>) =>
    setAdvanced((current) => ({ ...current, ...partial }));
  const firstFieldRef = useRef<HTMLInputElement | null>(null);
  // "Several connections at once": a new direct connection's name, host (and port, tags)
  // come from a table, a row per connection; the rest of the form is shared.
  const [several, setSeveral] = useState(false);
  const [bulkRows, setBulkRows] = useState<BulkRow[]>([{ ...EMPTY_ROW }]);
  const [varying, setVarying] = useState<VaryingColumns>(NO_VARYING);

  // Port inputs are managed as raw strings so we can validate without
  // silently coercing invalid input back to 22. The keys mirror the
  // numeric port field names on `Connection`.
  type PortKey = keyof PortInputs;
  const [portInputs, setPortInputs] = useState<PortInputs>(DEFAULT_PORT_INPUTS);
  const [portErrors, setPortErrors] = useState<Partial<Record<PortKey, string>>>({});

  // Inline per-field errors for required fields, cleared as the user
  // edits. The `inline_*` keys belong to the Password / SSH Key tabs and
  // come from the same checks as the credential form.
  type FieldKey =
    | "name"
    | "host"
    | "gateway_host"
    | "destination_host"
    | "gateway_credential_id"
    | "credential_id"
    | "folder"
    | "bind_address"
    | "tags"
    | "extra_args"
    | "proxy_command"
    | "host_key_alias"
    | "env"
    | `inline_${CredentialFieldKey}`;
  const { fieldErrors, setFieldErrors, clearFieldError } = useFieldErrors<FieldKey>();

  const updatePort = (key: PortKey, raw: string) => {
    setPortInputs((p) => ({ ...p, [key]: raw }));
    const parsed = parsePort(raw);
    setPortErrors((errs) => {
      const next = { ...errs };
      if (parsed.error) next[key] = parsed.error;
      else delete next[key];
      return next;
    });
  };

  // Snapshot of the form state at "freshly opened" or "freshly reset" so
  // we can detect whether the user has made any changes worth guarding on
  // close. It is derived from the same values the effect below writes
  // into state, so it can never be a stale snapshot of the previous render.
  const baselineRef = useRef<string>("");
  const loadedFolderRef = useRef<string | undefined>(undefined);
  useEffect(() => {
    const init = initialFormState(connection, isClone);
    // "+ Forward" opens a new connection on a forward: its baseline, so closing it untouched does not ask.
    if (!connection && initialType && initialType !== "direct") {
      init.connectionType = initialType;
    }
    loadedFolderRef.current = init.advanced.folder;
    setForm(init.form);
    setPortInputs(init.portInputs);
    setConnectionType(init.connectionType);
    setAuthMethod(init.authMethod);
    setAdvanced(init.advanced);
    setAdvancedOpen(usesAdvancedOptions(init.form, init.advanced));
    setPortErrors({});
    setFieldErrors({});
    setInlineUsername(EMPTY_INLINE.inlineUsername);
    setInlinePassword(EMPTY_INLINE.inlinePassword);
    setInlineKeyPath(EMPTY_INLINE.inlineKeyPath);
    setInlinePassphrase(EMPTY_INLINE.inlinePassphrase);
    setInlineCredentialName(EMPTY_INLINE.inlineCredentialName);
    setSaveCredential(EMPTY_INLINE.saveCredential);
    setSeveral(false);
    setBulkRows([{ ...EMPTY_ROW }]);
    setVarying(NO_VARYING);
    // The install panel belongs to the connection it was opened from, always:
    // one kept for an install under way was reused for the next connection.
    setInstallFor(null);
    baselineRef.current = serializeFormState({ ...init, ...EMPTY_INLINE });
  }, [connection, open, isClone, initialType]);

  // The list stays usable beside this panel, so a drag or a folder rename can
  // move this connection while the form is open. Saving must not put it back,
  // so the field follows the stored folder unless the user typed their own.
  // The names "Create several" must not reuse.
  const connections = useConnectionsStore((s) => s.connections);
  const storedFolder = useConnectionsStore((s) => {
    const stored = connection && s.connections.find((c) => c.id === connection.id);
    return stored ? (stored.folder ?? null) : undefined;
  });
  useEffect(() => {
    if (!open || !connection || storedFolder === undefined) return;
    const folder = storedFolder ?? undefined;
    const loaded = loadedFolderRef.current;
    if (folder === loaded) return;
    loadedFolderRef.current = folder;
    setAdvanced((current) => (current.folder === loaded ? { ...current, folder } : current));
    baselineRef.current = serializeFormState({
      ...initialFormState({ ...connection, folder }, isClone),
      ...EMPTY_INLINE,
    });
  }, [connection, open, isClone, storedFolder]);

  const currentSnapshot = serializeFormState({
    form,
    portInputs,
    connectionType,
    authMethod,
    advanced,
    inlineUsername,
    inlinePassword,
    inlineKeyPath,
    inlinePassphrase,
    inlineCredentialName,
    saveCredential,
  });
  // Offered only for a new connection (not an edit or a clone), and only direct.
  const offersSeveral = !connection;
  const isSeveral = several && offersSeveral && connectionType === "direct";
  const filledRows = isSeveral ? bulkRows.filter(isFilled) : [];
  // A password or key typed in the form for several connections is saved in
  // the list: private, it would belong to one connection, and an edit made
  // from one would change the others' without a word.
  const savesCredential = saveCredential || isSeveral;
  const dirty =
    open &&
    baselineRef.current !== "" &&
    (currentSnapshot !== baselineRef.current || filledRows.length > 0);

  const guard = useUnsavedChangesGuard(dirty);
  // A key install under way keeps the form: closed, it would lose that install's result.
  const [installBusy, setInstallBusy] = useState(false);
  const installBusyRef = useRef(false);
  const guardClose = guard.requestClose;
  const requestClose = useCallback(
    (close: () => void) => {
      if (installBusyRef.current) showToast("error", INSTALL_BUSY_MESSAGE);
      else guardClose(close);
    },
    [guardClose],
  );
  const requestCloseDialog = () => requestClose(() => onOpenChange(false));

  // The list stays visible beside this panel; opening another editor from
  // it asks before replacing unsaved changes.
  const setConnFormGuard = useDialogsStore((s) => s.setConnFormGuard);
  useEffect(() => {
    if (!open) return;
    setConnFormGuard((proceed) => requestClose(proceed));
    return () => setConnFormGuard(null);
  }, [open, requestClose, setConnFormGuard]);
  useLeaveViewGuard(open, requestClose, () => onOpenChange(false));

  const isTwoHop = connectionType !== "direct";
  // A dynamic forward (`ssh -D`) has no fixed far end: the SOCKS client names it.
  const hasDestination = isTwoHop && connectionType !== "dynamic_forward";
  const isWindows = detectPlatform() === "windows";
  // OpenSSH's names for the two hosts of the current kind (direct has none).
  const terms = hopTerms(connectionType === "direct" ? "jump_shell" : connectionType);
  // A forward only authenticates to its SSH server.
  const needsTargetAuth = !isForwardType(connectionType);
  // Forwards are listed in Port forwards, not in the folder tree.
  const showsFolder = !isForwardType(connectionType);

  const updateFolder = (raw: string) => {
    updateAdvanced({ folder: raw || undefined });
    const { error: why } = parseFolderPath(raw);
    if (why) setFieldErrors((errs) => ({ ...errs, folder: why }));
    else clearFieldError("folder");
  };

  const defaultCredentialName = (method: AuthMethod) => {
    const base = form.name.trim() || "connection";
    return method === "ssh_key" ? `${base}-key` : `${base}-cred`;
  };

  /**
   * Required-field errors for the target authentication: a saved
   * credential must be picked, and an inline one must pass the same checks
   * as the credential form.
   */
  const authFieldErrors = (
    credentialId: string | undefined,
    purpose: CheckPurpose,
  ): Partial<Record<FieldKey, string>> => {
    if (authMethod === "ask") return {};
    if (authMethod === "credential") {
      if (credentialId) return {};
      return {
        credential_id:
          connectionType === "jump_shell"
            ? "Target credential is required"
            : "Credential is required",
      };
    }
    const inline = credentialFieldErrors(
      {
        name: savesCredential && purpose === "save" ? inlineCredentialName : null,
        username: inlineUsername,
        type: authMethod,
        password: inlinePassword,
        privateKeyPath: inlineKeyPath,
      },
      { requirePassword: true, takenNames: credentials.map((c) => c.name) },
    );
    const errors: Partial<Record<FieldKey, string>> = {};
    for (const [key, message] of Object.entries(inline)) {
      errors[`inline_${key as CredentialFieldKey}`] = message;
    }
    return errors;
  };

  /*
   * React 19: form-level error owned by useActionState; pending state
   * comes from the action runner. Field-level errors (port and
   * `fieldErrors`) stay in plain state — per AGENTS.md / migration plan.
   */
  type SubmitState = { error: string | null };
  type CheckPurpose = "save" | "test";
  const initialSubmitState: SubmitState = { error: null };
  const opening = open ? `${connection?.id ?? ""}${isClone ? ":clone" : ""}` : null;
  const beginSubmit = useOpeningCheck(opening);
  const formRef = useRef<HTMLFormElement>(null);
  /**
   * The form's checks, shared by Save and Test: errors go under their fields
   * and the call throws. A test saves nothing, so it skips the names.
   */
  const checkForm = (purpose: CheckPurpose) => {
        // Validate every port input that is relevant for the active
        // connection type. Empty is allowed for `local_port` only when
        // we're not in port_forward mode (the kind-specific check
        // further down catches required-but-empty local_port).
        const portChecks: PortCheck[] = [];
        // With "Create several", a port that varies is in each row instead.
        if (connectionType === "direct" && !(isSeveral && varying.port)) {
          portChecks.push({ key: "port", required: true, label: "Port" });
        }
        if (isTwoHop) {
          portChecks.push({ key: "gateway_port", required: true, label: terms.hopPort });
        }
        if (hasDestination) {
          portChecks.push({ key: "destination_port", required: true, label: terms.targetPort });
        }
        if (connectionType === "port_forward" || connectionType === "dynamic_forward") {
          const label = connectionType === "dynamic_forward" ? "SOCKS port" : "Local port";
          portChecks.push({ key: "local_port", required: true, label });
        }
        if (connectionType === "remote_forward") {
          portChecks.push({ key: "remote_port", required: true, label: "Remote port" });
        }
        const { errors: newPortErrors, values: parsedPorts } = checkPortInputs(portInputs, portChecks);
        if (Object.keys(newPortErrors).length > 0) {
          setPortErrors(newPortErrors);
          throw new Error("Please fix the highlighted port fields");
        }
        // Apply validated ports back into `form` so the rest of the
        // submit path sees the user's intended values.
        const formWithPorts = {
          ...form,
          port: parsedPorts.port ?? form.port,
          gateway_port: parsedPorts.gateway_port ?? form.gateway_port,
          destination_port: parsedPorts.destination_port ?? form.destination_port,
          local_port: parsedPorts.local_port ?? form.local_port,
          remote_port: parsedPorts.remote_port ?? form.remote_port,
        };
        // Mutate `form` reference for the rest of the submit code path
        // (which still reads from the closure) by reassigning via setForm
        // and using formWithPorts locally.
        // (We don't await the state update — the local copy is enough.)
        // A test leaves the form as typed, so its result is not cleared as an edit.
        if (purpose === "save") setForm(formWithPorts);

        // Every required field is checked before anything is saved, so the
        // inline credential below is only created for a connection that
        // passes the form's checks. All problems are collected so the user
        // sees them at once instead of one-at-a-time throw cycling.
        const newFieldErrors: Partial<Record<FieldKey, string>> = {};
        if (purpose === "test" || isSeveral) {
          // Nothing is saved: the name can wait. Several: each row has its own.
        } else if (!formWithPorts.name.trim()) {
          newFieldErrors.name = "Connection name is required";
        } else {
          // A clone is a new connection, so the one it copies holds its name too.
          const ownId = isClone ? undefined : connection?.id;
          const taken = useConnectionsStore
            .getState()
            .connections.filter((c) => c.id !== ownId)
            .map((c) => c.name);
          const nameProblem = nameError("Connection", formWithPorts.name, taken);
          if (nameProblem) newFieldErrors.name = nameProblem;
        }
        const proxyProblem = proxyCommandError(formWithPorts.proxy_command ?? "");
        if (proxyProblem) newFieldErrors.proxy_command = proxyProblem;
        const checkHost = (key: FieldKey, label: string, value: string | undefined) => {
          const error = hostError(label, value ?? "");
          if (error) newFieldErrors[key] = error;
        };
        if (connectionType === "direct" && !isSeveral) checkHost("host", "Host", formWithPorts.host);
        if (isTwoHop) checkHost("gateway_host", terms.hopHost, formWithPorts.gateway_host);
        if (hasDestination) {
          checkHost("destination_host", terms.targetHost, formWithPorts.destination_host);
        }
        if (isTwoHop && !formWithPorts.gateway_credential_id) {
          newFieldErrors.gateway_credential_id = `${terms.hopCredential} is required`;
        }
        if (needsTargetAuth) {
          Object.assign(newFieldErrors, authFieldErrors(formWithPorts.credential_id, purpose));
        }
        const listensLocally =
          connectionType === "port_forward" || connectionType === "dynamic_forward";
        const bindError = listensLocally ? bindAddressError(form.bind_address ?? "") : null;
        if (bindError) newFieldErrors.bind_address = bindError;
        const parsedFolder = parseFolderPath(advanced.folder ?? "");
        if (showsFolder && parsedFolder.error) {
          newFieldErrors.folder = parsedFolder.error;
        }
        Object.assign(newFieldErrors, connectionTextErrors(formWithPorts));
        // A name in known_hosts, so what a host may be; blank is no alias.
        const hostKeyAlias = trimLikeRust(advanced.host_key_alias ?? "");
        const aliasError = hostKeyAlias ? hostError("Host key alias", hostKeyAlias) : null;
        if (aliasError) newFieldErrors.host_key_alias = aliasError;
        const envProblem = Object.values(envErrors(advanced.env))[0];
        if (envProblem) newFieldErrors.env = envProblem;
        // Every row's key would be checked against the one alias: the second
        // host to connect would show as a changed key.
        if (isSeveral && hostKeyAlias && !aliasError) {
          newFieldErrors.host_key_alias =
            "A host key alias names one host: leave it empty for several connections at once";
        }
        // A number field holding text its range refuses shows that itself.
        const badNumber = formRef.current?.querySelector("[data-invalid-input]");
        if (Object.keys(newFieldErrors).length > 0 || badNumber) {
          setFieldErrors(newFieldErrors);
          throw new Error("Please fix the highlighted fields");
        }
        if (isSeveral) {
          const taken = useConnectionsStore.getState().connections.map((c) => c.name);
          const problem = rowsProblem(bulkRows, varying, taken, formWithPorts.tags ?? []);
          if (problem) throw new Error(problem.message);
        }
        return { formWithPorts, hostKeyAlias, parsedFolder };
  };

  const [submitState, submitAction, isSubmitting] = useActionState<SubmitState>(
    async () => {
      const stillOpen = beginSubmit();
      try {
        const { formWithPorts, hostKeyAlias, parsedFolder } = checkForm("save");

        // A forward has no target credential.
        // Ask: no credential at all, the login is typed when a terminal opens it.
        let credentialId =
          needsTargetAuth && authMethod !== "ask" ? formWithPorts.credential_id : undefined;
        let createdCredentialId: string | null = null;
        if (needsTargetAuth && authMethod !== "credential" && authMethod !== "ask") {
          if (!onCreateCredential) throw new Error("Inline credentials are not available here");
          const cred = await onCreateCredential({
            name: savesCredential ? inlineCredentialName.trim() : `inline-${crypto.randomUUID()}`,
            username: inlineUsername,
            is_private: !savesCredential,
            ...(authMethod === "password"
              ? { type: "password", password: inlinePassword }
              : {
                  type: "ssh_key",
                  private_key_path: inlineKeyPath,
                  passphrase: inlinePassphrase || undefined,
                }),
          });
          credentialId = cred.id;
          createdCredentialId = cred.id;
        }

        const { host: effectiveHost, port: effectivePort } = mirroredEndpoint(
          connectionType,
          formWithPorts,
        );

        // Build a flat draft, then narrow on `connectionType`
        // to a discriminated `Connection`. The `as Omit<Connection, "id">` casts
        // are sound because each branch sets exactly the fields its variant
        // requires (and excludes the others).
        const baseFields = {
          name: formWithPorts.name,
          host: effectiveHost,
          port: effectivePort,
          credential_id: credentialId,
          verbosity: formWithPorts.verbosity ?? 0,
          extra_args: formWithPorts.extra_args || undefined,
          proxy_command: formWithPorts.proxy_command?.trim() || undefined,
          login_command: formWithPorts.login_command || undefined,
          remote_path: formWithPorts.remote_path || undefined,
          tags: formWithPorts.tags ?? [],
          color: formWithPorts.color,
          ...advancedPayload(advanced),
          host_key_alias: hostKeyAlias || undefined,
          env: envPayload(advanced.env),
          // A hidden field cannot show why it is refused: text left in it
          // before the kind became a forward gives way to the saved folder.
          folder: parsedFolder.error ? loadedFolderRef.current : (parsedFolder.path ?? undefined),
          // Saved without a credential on purpose: it asks when a terminal opens it.
          ask_login: connectionType === "direct" && authMethod === "ask" ? true : undefined,
        };
        const gateway = {
          gateway_host: formWithPorts.gateway_host ?? "",
          gateway_port: formWithPorts.gateway_port ?? 22,
          gateway_credential_id: formWithPorts.gateway_credential_id ?? "",
        };
        const destination = {
          destination_host: formWithPorts.destination_host ?? "",
          destination_port: formWithPorts.destination_port ?? 22,
        };

        const data: ConnectionInput =
          connectionType === "direct"
            ? { ...baseFields, type: "direct" }
            : connectionType === "port_forward"
              ? {
                  ...baseFields,
                  type: "port_forward",
                  ...gateway,
                  bind_address: formWithPorts.bind_address?.trim() || undefined,
                  local_port: formWithPorts.local_port ?? 0,
                  ...destination,
                }
              : connectionType === "remote_forward"
                ? {
                    ...baseFields,
                    type: "remote_forward",
                    ...gateway,
                    remote_port: formWithPorts.remote_port ?? 0,
                    ...destination,
                  }
                : connectionType === "dynamic_forward"
                  ? {
                      ...baseFields,
                      type: "dynamic_forward",
                      ...gateway,
                      bind_address: formWithPorts.bind_address?.trim() || undefined,
                      local_port: formWithPorts.local_port ?? 0,
                    }
                  : { ...baseFields, type: "jump_shell", ...gateway, ...destination };

        try {
          if (isSeveral) {
            const inputs = filledRows.map(
              (row): ConnectionInput => ({
                ...data,
                name: row.name.trim(),
                host: row.host.trim(),
                port: varying.port ? (parsePort(row.port).value ?? data.port) : data.port,
                tags: rowTags(data.tags ?? [], row, varying),
              }),
            );
            try {
              await useConnectionsStore.getState().addConnections(inputs);
            } catch (err) {
              throw new Error(tableRowMessage(errorMessage(err), bulkRows));
            }
          } else if (connection && !isClone) {
            await onSubmit({ ...data, id: connection.id } as Connection);
          } else {
            await onSubmit(data);
          }
        } catch (err) {
          // The save failed, normally because the backend refused the
          // connection (a taken name, say): drop the credential made for it.
          // This can never remove a credential the connection ended up
          // using: if the failure came after the connection was stored,
          // `delete_credential` refuses a credential in use and the cleanup
          // is only logged. The save's error is what the user sees.
          if (createdCredentialId && onDiscardCredential) {
            await onDiscardCredential(createdCredentialId).catch((cleanupErr: unknown) =>
              appLog.warn(
                "connections",
                `Could not remove the unused inline credential: ${errorMessage(cleanupErr)}`,
              ),
            );
          }
          throw err;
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
  useRevealFirstError(formRef, submitState);

  // "Test": sign in with what the form holds, then disconnect; nothing is saved.
  type TestState = { error: CommandError | null; elapsedMs?: number };
  const [testState, setTestState] = useState<TestState>({ error: null });
  // The test running for this opening, if any: one left from before is not.
  const [testRun, setTestRun] = useState<object | null>(null);
  const isTesting = testRun !== null;
  // A result speaks for the values tested: any edit, or another opening, clears it.
  useEffect(() => setTestState({ error: null }), [opening, currentSnapshot]);
  useEffect(() => setTestRun(null), [opening]);
  const snapshotRef = useRef(currentSnapshot);
  snapshotRef.current = currentSnapshot;
  useRevealFirstError(formRef, testState);
  const runTest = async () => {
    const stillOpen = beginSubmit();
    setTestState({ error: null });
    let input: TestConnectionInput;
    try {
      input = testInput(checkForm("test").formWithPorts);
    } catch (err) {
      setTestState({ error: toCommandError(err) });
      return;
    }
    const run = {};
    setTestRun(run);
    const tested = snapshotRef.current;
    // Shown only for the values tested, in the opening tested.
    const current = () => stillOpen() && snapshotRef.current === tested;
    try {
      const result = await invoke<TestConnectionResult>("ssh_test_connection", { input });
      if (current()) setTestState({ error: null, elapsedMs: result.elapsed_ms });
    } catch (err) {
      if (current()) setTestState({ error: toCommandError(err) });
    } finally {
      setTestRun((now) => (now === run ? null : now));
    }
  };
  /** The server a test signs in to, as a session of this kind would. */
  const testInput = (f: ConnectionDraft): TestConnectionInput => {
    const route = {
      proxy_command: f.proxy_command?.trim() || undefined,
      host_key_alias: trimLikeRust(advanced.host_key_alias ?? "") || undefined,
    };
    // A forward signs in to its SSH server only, with that server's credential.
    if (isForwardType(connectionType)) {
      return {
        host: f.gateway_host ?? "",
        port: f.gateway_port ?? 22,
        auth: { type: "credential", credential_id: f.gateway_credential_id ?? "" },
        ...route,
      };
    }
    const auth: TestAuth =
      authMethod === "credential"
        ? { type: "credential", credential_id: f.credential_id ?? "" }
        : authMethod === "password"
          ? { type: "password", username: inlineUsername, password: inlinePassword }
          : {
              type: "key",
              username: inlineUsername,
              key_path: inlineKeyPath,
              passphrase: inlinePassphrase || undefined,
            };
    if (connectionType === "jump_shell") {
      return {
        host: f.destination_host ?? "",
        port: f.destination_port ?? 22,
        auth,
        jump_host: {
          host: f.gateway_host ?? "",
          port: f.gateway_port ?? 22,
          credential_id: f.gateway_credential_id ?? "",
        },
        ...route,
      };
    }
    return { host: f.host ?? "", port: f.port ?? 22, auth, ...route };
  };

  const title = isClone
    ? "Clone Connection"
    : connection
    ? "Edit Connection"
    : isSeveral
    ? "New Connections"
    : "New Connection";

  const selectedCredential = credentials.find((c) => c.id === form.credential_id);
  // What the saved connection uses and no list holds: its own inline credential.
  const savedCredentialId = connection?.credential_id;
  const ownCredentialId =
    savedCredentialId && !credentials.some((c) => c.id === savedCredentialId)
      ? savedCredentialId
      : undefined;
  // The host the key goes to, as edited: on a jump connection, its target only,
  // never the jump host standing in for a target not typed yet.
  const portOf = (key: PortKey, fallback: number) => parsePort(portInputs[key]).value ?? fallback;
  const installTarget =
    connectionType === "direct"
      ? { host: form.host, port: portOf("port", form.port) }
      : {
          host: form.destination_host ?? "",
          port: portOf("destination_port", form.destination_port ?? 22),
        };
  // A jump connection's install goes through its jump host, as its shell does.
  const installJumpHost =
    connectionType === "jump_shell"
      ? {
          host: form.gateway_host ?? "",
          port: portOf("gateway_port", form.gateway_port ?? 22),
          credentialId: form.gateway_credential_id ?? "",
        }
      : undefined;
  const installRouteErrors = () => {
    const errors: Partial<Record<FieldKey, string>> = {};
    const checkHost = (key: FieldKey, label: string, value: string) => {
      const error = hostError(label, value);
      if (error) errors[key] = error;
    };
    if (connectionType === "direct") checkHost("host", "Host", installTarget.host);
    else checkHost("destination_host", terms.targetHost, installTarget.host);
    if (installJumpHost) checkHost("gateway_host", terms.hopHost, installJumpHost.host);
    const alias = trimLikeRust(advanced.host_key_alias ?? "");
    if (alias) checkHost("host_key_alias", "Host key alias", alias);
    const proxyProblem = proxyCommandError(form.proxy_command ?? "");
    if (proxyProblem) errors.proxy_command = proxyProblem;
    return errors;
  };
  // The ports the install goes to: a port with an error must not fall back to the saved one.
  const installPortChecks: PortCheck[] = [
    connectionType === "direct"
      ? { key: "port", required: true, label: "Port" }
      : { key: "destination_port", required: true, label: terms.targetPort },
    ...(installJumpHost ? [{ key: "gateway_port" as const, required: true, label: terms.hopPort }] : []),
  ];
  const installPortErrors = checkPortInputs(portInputs, installPortChecks).errors;
  const badInstallPort = installPortChecks.find((check) => installPortErrors[check.key]);
  // Several connections: the host fields are hidden, and the key goes to each
  // host once it is saved, from its own form.
  const canInstallKey =
    !isSeveral &&
    selectedCredential?.type === "ssh_key" &&
    installTarget.host.trim().length > 0 &&
    (!installJumpHost || (installJumpHost.host.trim().length > 0 && !!installJumpHost.credentialId));
  // The credential the install panel was opened for: picking another one in the
  // form must neither remount it mid-install nor show its result as the other's.
  const [installFor, setInstallFor] = useState<Credential | null>(null);
  // Once an install started, the panel stays until the user closes it: closed
  // with the route's fields, it would hide that install's result.
  const [installKept, setInstallKept] = useState(false);
  const onInstallBusyChange = useCallback((busy: boolean) => {
    installBusyRef.current = busy;
    setInstallBusy(busy);
    if (busy) setInstallKept(true);
  }, []);
  // A panel that went with its key or host is over. Kept, it would come back by
  // itself when a key is picked again, still holding the credential it was
  // opened for. (One hidden by the auth tab comes back: nothing could change.)
  useEffect(() => {
    if (!canInstallKey && !installKept) setInstallFor(null);
  }, [canInstallKey, installKept]);

  const saveCredentialFields = (
    method: "password" | "ssh_key",
    checkboxId: string,
    nameId: string,
    namePlaceholder: string,
  ) => (
    <SaveCredentialFields
      checkboxId={checkboxId}
      nameId={nameId}
      namePlaceholder={namePlaceholder}
      checked={savesCredential}
      lockedNote={
        isSeveral
          ? "Every connection created uses it, so it is saved in the Credentials list: a credential kept out of the list belongs to one connection."
          : undefined
      }
      onCheckedChange={(checked) => {
        setSaveCredential(checked);
        clearFieldError("inline_name");
        if (!checked) {
          setInlineCredentialName("");
        } else if (!inlineCredentialName) {
          setInlineCredentialName(defaultCredentialName(method));
        }
      }}
      name={inlineCredentialName}
      onNameChange={(name) => {
        setInlineCredentialName(name);
        clearFieldError("inline_name");
      }}
      error={fieldErrors.inline_name}
      testId="connection-form-save-credential"
    />
  );

  // A password or key typed for several connections is saved in the list: it
  // gets a name, as "Save as a named credential" gives one, whichever way the
  // mode and the tab were reached. Only on entering the mode or changing tab:
  // a name cleared on the tab it was given for stays cleared.
  useEffect(() => {
    if (!isSeveral || (authMethod !== "password" && authMethod !== "ssh_key")) return;
    setInlineCredentialName((name) => name || defaultCredentialName(authMethod));
    // Only when the mode or the tab changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isSeveral, authMethod]);

  const switchAuthMethod = (method: AuthMethod) => {
    setAuthMethod(method);
    // The previous tab's messages describe a submit made with
    // another method; the next submit checks this one afresh.
    setFieldErrors((errs) =>
      Object.fromEntries(
        Object.entries(errs).filter(
          ([key]) => key !== "credential_id" && !key.startsWith("inline_"),
        ),
      ),
    );
  };

  /** "New credential…" in the picker: the Password tab, saved under a name. */
  const startNewCredential = () => {
    switchAuthMethod("password");
    setSaveCredential(true);
    if (!inlineCredentialName) setInlineCredentialName(defaultCredentialName("password"));
    // After the list has closed and handed focus back to a trigger that is gone.
    requestAnimationFrame(() => document.getElementById("inline-username")?.focus());
  };


  const formDescription = connection
    ? isClone
      ? "Duplicate this connection's settings into a new entry."
      : "Edit the host, authentication, and other settings for this connection."
    : "Configure a new SSH connection: host, port, authentication, and optional advanced settings.";

  // Checked once per change of the table, not on each keystroke elsewhere.
  const sharedTags = form.tags;
  const tableProblem = useMemo(
    () => (isSeveral ? rowsProblem(bulkRows, varying, connections.map((c) => c.name), sharedTags ?? []) : null),
    [isSeveral, bulkRows, varying, connections, sharedTags],
  );


  return {
    open,
    onOpenChange,
    connection,
    credentials,
    onSubmit,
    onCreateCredential,
    onDiscardCredential,
    isClone,
    initialType,
    form,
    setForm,
    tagColors,
    inheritedColor,
    connectionType,
    setConnectionType,
    authMethod,
    setAuthMethod,
    inlineUsername,
    setInlineUsername,
    inlinePassword,
    setInlinePassword,
    inlineKeyPath,
    setInlineKeyPath,
    inlinePassphrase,
    setInlinePassphrase,
    inlineCredentialName,
    setInlineCredentialName,
    saveCredential,
    setSaveCredential,
    advanced,
    setAdvanced,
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
    setPortInputs,
    portErrors,
    setPortErrors,
    fieldErrors,
    setFieldErrors,
    clearFieldError,
    updatePort,
    baselineRef,
    loadedFolderRef,
    connections,
    storedFolder,
    currentSnapshot,
    offersSeveral,
    isSeveral,
    filledRows,
    savesCredential,
    dirty,
    guard,
    requestCloseDialog,
    installBusy,
    setConnFormGuard,
    requestClose,
    isTwoHop,
    hasDestination,
    isWindows,
    terms,
    needsTargetAuth,
    showsFolder,
    updateFolder,
    defaultCredentialName,
    authFieldErrors,
    initialSubmitState,
    opening,
    beginSubmit,
    formRef,
    checkForm,
    submitState,
    submitAction,
    isSubmitting,
    visibleError,
    testState,
    setTestState,
    testRun,
    setTestRun,
    isTesting,
    snapshotRef,
    runTest,
    testInput,
    title,
    selectedCredential,
    savedCredentialId,
    ownCredentialId,
    portOf,
    installTarget,
    installJumpHost,
    installRouteErrors,
    installPortChecks,
    installPortErrors,
    badInstallPort,
    canInstallKey,
    installFor,
    setInstallFor,
    installKept,
    setInstallKept,
    onInstallBusyChange,
    saveCredentialFields,
    switchAuthMethod,
    startNewCredential,
    formDescription,
    sharedTags,
    tableProblem,
  };
}

/** What `useConnectionFormModel` returns, which the form's sections read. */
export type ConnectionFormModel = ReturnType<typeof useConnectionFormModel>;
