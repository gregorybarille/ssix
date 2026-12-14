import { errorMessage } from "@/lib/errors";
import { log as appLog } from "@/lib/log";
import { useActionState, useState, useEffect, useRef, useCallback, useMemo } from "react";
import {
  Connection,
  ConnectionAdvanced,
  ConnectionDraft,
  ConnectionInput,
  Credential,
  ConnectionType,
  OPEN_COLORS,
  TestAuth,
  TestConnectionInput,
  TestConnectionResult,
} from "@/types";
import { invoke } from "@/lib/tauri";
import { ConnectError } from "./HostKeyChanged";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { PasswordInput } from "./ui/password-input";
import { Label } from "./ui/label";
import { FieldHelp, FieldLabel, FormFold, FormSection } from "./ui/field-help";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "./ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "./ui/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "./ui/tabs";
import {
  CredentialSelect,
  FieldError,
  invalidAria,
  PortField,
  SaveCredentialFields,
} from "./ConnectionFormFields";
import { useFieldErrors } from "@/hooks/useFieldErrors";
import { bindAddressError } from "@/lib/bindAddress";
import { credentialFieldErrors, type CredentialFieldKey } from "@/lib/credentialValidation";
import { hopTerms, isForwardType, titleCase } from "@/lib/sshTerms";
import { mirroredEndpoint } from "./connection-form/endpoint";
import { ChoiceSelect } from "./connection-form/ChoiceSelect";
import { CONNECTION_KIND_CHOICES, ForwardKinds } from "./connection-form/ForwardKinds";
import { AuthOptions } from "./connection-form/AuthOptions";
import { SessionOptions } from "./connection-form/SessionOptions";
import { TerminalOptions } from "./connection-form/TerminalOptions";
import { FolderField } from "./connection-form/FolderField";
import {
  DEFAULT_CONNECTION_ADVANCED,
  advancedFromConnection,
  advancedPayload,
  serializeAdvanced,
} from "./connection-form/advanced";
import { InstallKeyDialog } from "./InstallKeyDialog";
import {
  BulkRows,
  EMPTY_ROW,
  NO_VARYING,
  isFilled,
  rowsProblem,
  rowTags,
  tableRowMessage,
  type BulkRow,
  type VaryingColumns,
} from "./connection-form/BulkRows";
import { Checkbox } from "./ui/checkbox";
import { TagInput } from "./ui/tag-input";
import { RadioGroup, RadioGroupItem } from "./ui/radio-group";
import { COLOR_VALUES } from "@/lib/colors";
import { parseFolderPath } from "@/lib/folders";
import { hostError, trimLikeRust } from "@/lib/host";
import { nameError, proxyCommandError } from "@/lib/formRules";
import { parsePort } from "@/lib/port";
import { detectPlatform, TMUX_LOGIN_COMMAND, WSL_PROXY_COMMAND } from "@/lib/platform";
import { CheckCircle2, UploadCloud, XCircle } from "lucide-react";
import { cn } from "@/lib/utils";
import { submitWithoutReset } from "@/lib/formSubmit";
import { useUnsavedChangesGuard } from "@/hooks/useUnsavedChangesGuard";
import { useLeaveViewGuard } from "@/hooks/useLeaveViewGuard";
import { useConnectionsStore } from "@/store/useConnectionsStore";
import { useDialogsStore } from "@/store/useDialogsStore";
import { ConfirmDialog } from "./ConfirmDialog";
import { useOpeningCheck, useOpeningError } from "@/hooks/useOpeningError";
import { useRevealFirstError } from "@/hooks/useRevealFirstError";
import { connectionTextErrors } from "@/lib/connectionLimits";

/** `ask`: no credential, a user name and password asked in the terminal pane (direct only). */
type AuthMethod = "password" | "ssh_key" | "credential" | "ask";

interface ConnectionFormProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  connection?: Connection | null;
  credentials: Credential[];
  // Audit-4 Phase 4b: callers receive the discriminated `Connection`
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
}

const DEFAULT_FORM: ConnectionDraft = {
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

const EMPTY_INLINE = {
  inlineUsername: "",
  inlinePassword: "",
  inlineKeyPath: "",
  inlinePassphrase: "",
  inlineCredentialName: "",
  saveCredential: false,
};

type PortInputs = Record<
  "port" | "gateway_port" | "destination_port" | "local_port" | "remote_port",
  string
>;

type PortCheck = { key: keyof PortInputs; required: boolean; label: string };

/** Each checked port's error, and the value of each valid one. */
function checkPortInputs(inputs: PortInputs, checks: PortCheck[]) {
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

const DEFAULT_PORT_INPUTS: PortInputs = {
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
function usesAdvancedOptions(form: ConnectionDraft, advanced: ConnectionAdvanced): boolean {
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

function initialFormState(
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
    credential_id: connection.credential_id,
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
function serializeFormState(s: {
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
const VERBOSITY_LEVELS = [
  { value: 0, label: "Quiet (default)" },
  { value: 1, label: "-v (connection steps)" },
  { value: 2, label: "-vv (negotiated algorithms)" },
  { value: 3, label: "-vvv (everything)" },
] as const;


export function ConnectionForm({
  open,
  onOpenChange,
  connection,
  credentials,
  onSubmit,
  onCreateCredential,
  onDiscardCredential,
  isClone = false,
}: ConnectionFormProps) {
  const [form, setForm] = useState<ConnectionDraft>(DEFAULT_FORM);
  const [connectionType, setConnectionType] = useState<ConnectionType>("direct");
  const [authMethod, setAuthMethod] = useState<AuthMethod>("credential");
  const [inlineUsername, setInlineUsername] = useState("");
  const [inlinePassword, setInlinePassword] = useState("");
  const [inlineKeyPath, setInlineKeyPath] = useState("");
  const [inlinePassphrase, setInlinePassphrase] = useState("");
  const [inlineCredentialName, setInlineCredentialName] = useState("");
  const [saveCredential, setSaveCredential] = useState(false);
  // The per-connection options the section files under `connection-form/`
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
  }, [connection, open, isClone]);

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
  const requestCloseDialog = () => guard.requestClose(() => onOpenChange(false));

  // The list stays visible beside this panel; opening another editor from
  // it asks before replacing unsaved changes.
  const setConnFormGuard = useDialogsStore((s) => s.setConnFormGuard);
  const { requestClose } = guard;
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

        // Audit-4 Phase 4b: build a flat draft, then narrow on `connectionType`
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
  type TestState = { error: string | null; elapsedMs?: number };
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
      setTestState({ error: errorMessage(err) });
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
      if (current()) setTestState({ error: errorMessage(err) });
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

  const credentialPicker = (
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
          Install on remote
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

  const hopBlock = (
    <div className="rounded-lg border p-4 space-y-4">
      <p className="text-sm font-medium text-muted-foreground">{terms.hop}</p>
      <div className="grid grid-cols-2 gap-4">
        <div className="space-y-2">
          <Label htmlFor="gateway_host">{titleCase(terms.hopHost)} *</Label>
          <Input
            id="gateway_host"
            placeholder={connectionType === "jump_shell" ? "bastion.example.com" : "ssh.example.com"}
            value={form.gateway_host ?? ""}
            onChange={(e) => {
              setForm({ ...form, gateway_host: e.target.value });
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

  const targetBlock = (
    <div className="rounded-lg border p-4 space-y-4">
      <p className="text-sm font-medium text-muted-foreground">{terms.target}</p>
      <div className="grid grid-cols-2 gap-4">
        <div className="space-y-2">
          <Label htmlFor="destination_host">{titleCase(terms.targetHost)} *</Label>
          <Input
            id="destination_host"
            placeholder={
              connectionType === "port_forward"
                ? "api.internal"
                : connectionType === "remote_forward"
                  ? "127.0.0.1"
                  : "internal.example.com"
            }
            value={form.destination_host ?? ""}
            onChange={(e) => {
              setForm({ ...form, destination_host: e.target.value });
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

  const formDescription = connection
    ? isClone
      ? "Duplicate this connection's settings into a new entry."
      : "Edit the host, authentication, and other settings for this connection."
    : "Configure a new SSH connection: host, port, authentication, and optional advanced settings.";

  const kindSelect = (
    <div className="[&_[data-slot=select-trigger]]:w-full">
      <ChoiceSelect
        id="connection_type"
        label="Type"
        testId="connection-form-type"
        value={connectionType}
        choices={CONNECTION_KIND_CHOICES}
        onChange={(v) => {
          setConnectionType(v as ConnectionType);
          // Only a direct connection can ask for its login: another kind picks a credential.
          if (v !== "direct" && authMethod === "ask") switchAuthMethod("credential");
        }}
      />
    </div>
  );

  // Checked once per change of the table, not on each keystroke elsewhere.
  const sharedTags = form.tags;
  const tableProblem = useMemo(
    () => (isSeveral ? rowsProblem(bulkRows, varying, connections.map((c) => c.name), sharedTags ?? []) : null),
    [isSeveral, bulkRows, varying, connections, sharedTags],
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
            <Input
              id="host"
              placeholder="192.168.1.1"
              value={form.host}
              onChange={(e) => {
                setForm({ ...form, host: e.target.value });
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
          {hopBlock}
          {hasDestination && targetBlock}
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
            <TabsList className="w-full">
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
                name and password in the terminal. Transferring files, the Files view and scripts need
                a saved credential.
              </p>
            </TabsContent>

            <TabsContent value="credential" className="space-y-3 mt-3">
              {credentialPicker}
            </TabsContent>

            <TabsContent value="password" className="space-y-3 mt-3">
              <div className="space-y-2">
                <Label htmlFor="inline-username">Username *</Label>
                <Input
                  id="inline-username"
                  data-testid="connection-form-inline-username"
                  placeholder="root"
                  value={inlineUsername}
                  onChange={(e) => {
                    setInlineUsername(e.target.value);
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
                <Input
                  id="key-username"
                  placeholder="root"
                  value={inlineUsername}
                  onChange={(e) => {
                    setInlineUsername(e.target.value);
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
          placeholder="Press Enter or comma to add a tag"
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
            Marks this connection&apos;s terminal tabs.
          </FieldHelp>
        </div>
        <RadioGroup
          aria-labelledby="conn-color-heading"
          value={form.color ?? "__none__"}
          onValueChange={(v) =>
            setForm({ ...form, color: v === "__none__" ? undefined : v })
          }
          className="flex flex-wrap gap-2"
        >
          <RadioGroupItem
            value="__none__"
            aria-label="No color"
            className={cn(
              "px-2 py-1 text-xs rounded-md border transition-colors",
              "data-[state=checked]:border-primary data-[state=checked]:bg-accent",
              "data-[state=unchecked]:border-input data-[state=unchecked]:text-muted-foreground data-[state=unchecked]:hover:text-foreground",
            )}
          >
            None
          </RadioGroupItem>
          {OPEN_COLORS.map((c) => (
            <RadioGroupItem
              key={c}
              value={c}
              aria-label={c}
              className={cn(
                "h-7 w-7 rounded-full border transition-all",
                "data-[state=checked]:ring-2 data-[state=checked]:ring-primary data-[state=checked]:ring-offset-2 data-[state=checked]:ring-offset-background",
                "data-[state=unchecked]:border-transparent data-[state=unchecked]:hover:scale-110",
              )}
              style={{ backgroundColor: COLOR_VALUES[c] }}
            />
          ))}
        </RadioGroup>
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
                    <strong>Through WSL</strong> connects from inside your WSL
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
              data-testid="connection-form-proxy-wsl"
              onClick={() => {
                setForm({ ...form, proxy_command: WSL_PROXY_COMMAND });
                clearFieldError("proxy_command");
              }}
            >
              Through WSL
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
                    <strong>Keep with tmux</strong> starts the server&apos;s tmux session{" "}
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
              data-testid="connection-form-login-tmux"
              onClick={() => setForm({ ...form, login_command: TMUX_LOGIN_COMMAND })}
            >
              Keep with tmux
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
        <Input
          id="remote_path"
          data-testid="connection-form-remote-path"
          placeholder="/srv/app"
          value={form.remote_path ?? ""}
          onChange={(e) => setForm({ ...form, remote_path: e.target.value })}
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

      {/* Per-stream option sections (see connection-form/advanced.ts). */}
      <AuthOptions advanced={advanced} onChange={updateAdvanced} connectionType={connectionType} />
      </FormSection>
      {/* Keyed like the tags: a refused keepalive text belongs to this opening. */}
      <SessionOptions key={opening} advanced={advanced} onChange={updateAdvanced} />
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
            // green-600 on its tint is under 4.5:1 in both themes.
            testState.error
              ? "bg-destructive/10 text-destructive"
              : "bg-green-500/10 text-green-700 dark:text-green-400",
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
      <DialogFooter className="px-6 py-3 border-t bg-background shrink-0">
        <Button
          type="button"
          variant="outline"
          onClick={requestCloseDialog}
          disabled={isSubmitting}
          data-testid="connection-form-cancel"
        >
          Cancel
        </Button>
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
          {isTesting ? "Testing..." : "Test"}
        </Button>
        )}
        <Button
          type="submit"
          disabled={isSubmitting}
          aria-busy={isSubmitting}
          data-testid="connection-form-submit"
          aria-describedby={visibleError ? "connection-form-error" : undefined}
        >
          {isSubmitting
            ? "Saving..."
            : isClone
            ? "Clone"
            : connection
            ? "Update"
            : isSeveral
            ? filledRows.length === 0
              ? "Create connections"
              : `Create ${filledRows.length} connection${filledRows.length === 1 ? "" : "s"}`
            : "Create"}
        </Button>
      </DialogFooter>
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
        <div className="flex-1 min-h-0 overflow-y-auto px-6 py-4 space-y-4">
          {formFields}
        </div>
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
        cancelLabel="Keep editing"
        variant="destructive"
        onConfirm={guard.confirmDiscard}
        testId="connection-discard"
      />
    </>
  );
}
