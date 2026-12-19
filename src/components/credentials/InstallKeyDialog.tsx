import React, { useActionState, useState, useEffect } from "react";
import type { CommandError } from "@/types";
import { invoke } from "@/lib/tauri";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { PasswordInput } from "@/components/ui/password-input";
import { Label } from "@/components/ui/label";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog";
import { parsePort } from "@/lib/port";
import { hostError } from "@/lib/host";
import { proxyCommandError } from "@/lib/formRules";
import { cn } from "@/lib/utils";
import { FieldError, invalidAria } from "@/components/connections/ConnectionFormFields";
import { submitWithoutReset } from "@/lib/formSubmit";
import { ConnectError } from "@/components/terminal/HostKeyChanged";
import { otherError, toCommandError } from "@/lib/errors";

interface InstallKeyDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The credential ID whose public key will be installed. Used to look up the public key on the backend. */
  credentialId: string;
  /** Pre-filled host (e.g. from a connection). User can still edit. */
  defaultHost?: string;
  defaultPort?: number;
  defaultUsername?: string;
  /** The connection's host key alias: the target's key is checked under it. */
  hostKeyAlias?: string;
  /** A jump connection's jump host, which signs in with its own saved credential. */
  jumpHost?: { host: string; port: number; credentialId: string };
  /** The connection's proxy command: to the jump host if any, else the target. */
  proxyCommand?: string;
  /** An error in the form's port fields: the form's route is not used while it lasts. */
  formPortError?: string;
  onSuccess?: () => void;
  /** Told while an install is under way, so the caller can keep this dialog. */
  onBusyChange?: (busy: boolean) => void;
}

/** Why a view or form around an install under way stays. */
export const INSTALL_BUSY_MESSAGE = "A key is being installed: wait for it to end.";

/** How an install reaches its host. `direct`: another host than the form's, which has a route. */
type Route = {
  hostKeyAlias?: string;
  jumpHost?: { host: string; port: number; credentialId: string };
  proxyCommand?: string;
  direct: boolean;
};

/** Host names are compared as DNS does: trimmed, case ignored. */
const sameHost = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/**
 * Prompts for a one-time host/user/password and installs the credential's
 * public key on the remote `~/.ssh/authorized_keys`.
 *
 * The public key is derived on the backend from the stored credential (file or
 * inline). The supplied password is **not persisted**.
 */
export function InstallKeyDialog({
  open,
  onOpenChange,
  credentialId,
  defaultHost,
  defaultPort,
  defaultUsername,
  hostKeyAlias,
  jumpHost,
  proxyCommand,
  formPortError,
  onSuccess,
  onBusyChange,
}: InstallKeyDialogProps) {
  const [host, setHost] = useState("");
  // Port is held as a controlled string (per AGENTS.md "Port number
  // inputs MUST go through parsePort"). Coercing on every keystroke
  // with `Number(e) || 22` silently rewrote 2200 → 22 mid-typing and
  // hid out-of-range entries.
  const [port, setPort] = useState<string>("22");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");

  const portParsed = parsePort(port);
  const portError =
    port === ""
      ? "Port is required"
      : portParsed.error;
  // Field error under Host, set by the check made on submit.
  const [hostProblem, setHostProblem] = useState<string | null>(null);
  const [userProblem, setUserProblem] = useState<string | null>(null);
  const [passwordProblem, setPasswordProblem] = useState<string | null>(null);

  // The form's alias, jump host and proxy command describe the form's host:
  // another host typed here goes straight to it and is checked under its own name.
  const followsForm = sameHost(host, defaultHost ?? "") && portParsed.value === (defaultPort ?? 22);
  const formHasRoute = !!(hostKeyAlias?.trim() || jumpHost || proxyCommand?.trim());
  const liveRoute: Route = {
    ...(followsForm ? { hostKeyAlias, jumpHost, proxyCommand } : {}),
    direct: formHasRoute && !followsForm && !!host.trim(),
  };
  // The route an install was sent with: shown while it runs and with its result,
  // whatever the form becomes meanwhile. The next submit takes a fresh one.
  const [sentRoute, setSentRoute] = useState<Route | null>(null);
  // Errors of the checks made before anything is sent.
  const [checkError, setCheckError] = useState<string | null>(null);

  /*
   * React 19 useActionState owns both the form-level error and the
   * "installed successfully" flag, so all form-result state moves
   * through one channel. Field-level errors stay on local state
   * (per AGENTS.md / migration plan).
   *
   * successEpoch increments on every successful install so that a
   * second success after the user edits fields is always detectable,
   * even though useActionState preserves state across renders.
   */
  // `attempt`: the submit an error belongs to. Only the last submit's is shown.
  type InstallState = { error: CommandError | null; successEpoch: number; attempt: number };
  const initialInstallState: InstallState = { error: null, successEpoch: 0, attempt: 0 };
  const [attempt, setAttempt] = useState(0);
  const [{ error: lastError, successEpoch, attempt: errorAttempt }, installAction, isSubmitting] =
    useActionState<InstallState, { route: Route; attempt: number }>(async (prevState, { route, attempt }) => {
      try {
        await invoke("ssh_install_public_key_by_credential", {
          input: {
            credential_id: credentialId,
            host: host.trim(),
            port: portParsed.value,
            username: username.trim(),
            password,
            host_key_alias: route.hostKeyAlias?.trim() || undefined,
            jump_host: route.jumpHost && {
              host: route.jumpHost.host.trim(),
              port: route.jumpHost.port,
              credential_id: route.jumpHost.credentialId,
            },
            proxy_command: route.proxyCommand?.trim() || undefined,
          },
        });
        onSuccess?.();
        // P2-A10: do NOT auto-close. The previous 800ms setTimeout
        // raced with the user reading the success message and
        // dismissed the dialog before assistive tech could finish
        // announcing it. The user closes via "Close" or "Done".
        return { error: null, successEpoch: prevState.successEpoch + 1, attempt };
      } catch (err) {
        return { error: toCommandError(err), successEpoch: prevState.successEpoch, attempt };
      }
    }, initialInstallState);
  const error = errorAttempt === attempt ? lastError : null;

  // Checked here, outside the action's transition (whose updates wait for the
  // install): the action runs only for an install that is sent, so "busy",
  // which keeps this panel in the form, means one was.
  const sendInstall = submitWithoutReset(() => installAction({ route: liveRoute, attempt: attempt + 1 }));
  const submit = (event: React.FormEvent<HTMLFormElement>) => {
    if (event.target !== event.currentTarget) return;
    event.preventDefault();
    setAttempt(attempt + 1);
    const hostCheck = hostError("Host", host);
    setHostProblem(hostCheck);
    // A kept panel can outlive the form's jump host: never sent empty. The
    // form's alias and proxy command were checked when the panel opened, and
    // can have changed since.
    const alias = liveRoute.hostKeyAlias?.trim();
    const proxyProblem = proxyCommandError(liveRoute.proxyCommand ?? "");
    const formProblem =
      (followsForm && formPortError) ||
      (liveRoute.jumpHost &&
        (hostError("The form's jump host", liveRoute.jumpHost.host) ||
          (!liveRoute.jumpHost.credentialId && "The form's jump host has no credential: pick one there"))) ||
      (alias && hostError("The form's host key alias", alias)) ||
      (proxyProblem && `The form's proxy command: ${proxyProblem}`) ||
      null;
    setCheckError(formProblem);
    const userCheck = username.trim() ? null : "Username is required";
    const passwordCheck = password ? null : "Password is required";
    setUserProblem(userCheck);
    setPasswordProblem(passwordCheck);
    if (portError || hostCheck || userCheck || passwordCheck || formProblem) return;
    setSentRoute(liveRoute);
    sendInstall(event);
  };
  const shownError = checkError ? otherError(checkError) : error;

  useEffect(() => {
    onBusyChange?.(isSubmitting);
    return () => onBusyChange?.(false);
  }, [isSubmitting, onBusyChange]);

  // Ref keeps the open-effect below from needing successEpoch in its
  // dependency array (which would re-run field resets after every install).
  const successEpochRef = React.useRef(successEpoch);
  useEffect(() => {
    successEpochRef.current = successEpoch;
  }, [successEpoch]);

  /*
   * Once an install succeeds we leave the
   * dialog open and disable the Install button (deliberate — the
   * user just performed an irreversible remote-side change and we
   * want them to read the success message before another action).
   * BUT if the user then edits Host / Port / Username they're
   * clearly preparing to install on a *different* target, and the
   * stale success state would lock them out. dismissedEpoch tracks
   * the last epoch the user dismissed; effectiveSuccess is only true
   * when a newer success epoch exists.
   */
  const [dismissedEpoch, setDismissedEpoch] = useState(0);
  const effectiveSuccess = successEpoch > dismissedEpoch;
  const route = (isSubmitting || effectiveSuccess) && sentRoute ? sentRoute : liveRoute;

  const clearSuccess = () => {
    setDismissedEpoch(successEpoch);
  };

  // Says why the password field was emptied (see below); gone at the next edit.
  const [targetNotice, setTargetNotice] = useState<string | null>(null);

  const editHost = (v: string) => {
    clearSuccess();
    setTargetNotice(null);
    setHostProblem(null);
    setHost(v);
  };
  const editPort = (v: string) => {
    clearSuccess();
    setTargetNotice(null);
    setPort(v);
  };
  const editUsername = (v: string) => {
    clearSuccess();
    setTargetNotice(null);
    setUserProblem(null);
    setUsername(v);
  };
  const editPassword = (v: string) => {
    setTargetNotice(null);
    setPasswordProblem(null);
    setPassword(v);
  };

  // The form beside this panel stays live: a host corrected there is followed
  // here, without touching the password already typed. Not during an install:
  // the panel stays on the host it installs on, and its result shows there.
  const submittingRef = React.useRef(isSubmitting);
  submittingRef.current = isSubmitting;
  // The form changed during an install: followed once that install has failed.
  const formChangedRef = React.useRef(false);
  useEffect(() => {
    if (submittingRef.current) {
      formChangedRef.current = true;
      return;
    }
    setHost(defaultHost ?? "");
    setHostProblem(null);
    setPort(String(defaultPort ?? 22));
    setUsername(defaultUsername ?? "");
    setUserProblem(null);
    setTargetNotice(null);
    // As for an edit made here: another target is no longer "installed".
    setDismissedEpoch(successEpochRef.current);
  }, [defaultHost, defaultPort, defaultUsername]);

  // A retry after a failed install goes where the form now points. The
  // password was typed for the server that just failed, so it is not carried
  // to the one the form moved to meanwhile: it is emptied and the panel says
  // why. After a success
  // the panel stays on the server it installed on.
  useEffect(() => {
    if (isSubmitting || !formChangedRef.current) return;
    formChangedRef.current = false;
    if (!error) return;
    const nextHost = (defaultHost ?? "").trim();
    const nextPort = String(defaultPort ?? 22);
    const nextUser = defaultUsername ?? "";
    if (sameHost(nextHost, host) && nextPort === port && nextUser === username.trim()) return;
    setHost(nextHost);
    setHostProblem(null);
    setPort(nextPort);
    setUsername(nextUser);
    setUserProblem(null);
    setPassword("");
    setPasswordProblem(null);
    setTargetNotice(
      `The form now points at ${nextUser ? `${nextUser}@` : ""}${nextHost}:${nextPort}. Type the password for it again.`,
    );
    // Runs on the end of an install only; the rest is read as it is then.
  }, [isSubmitting]);

  useEffect(() => {
    setTargetNotice(null);
    setPasswordProblem(null);
    if (open) {
      setPassword("");
      // Dismiss any stale success from a previous session so the dialog
      // opens clean even though useActionState state persists.
      setDismissedEpoch(successEpochRef.current);
    } else {
      // A closed dialog keeps no one-time password in memory.
      setPassword("");
    }
  }, [open]);

  return (
    <Dialog
      open={open}
      // An install under way keeps the dialog: closing would hide its result.
      onOpenChange={(next) => {
        if (!isSubmitting) onOpenChange(next);
      }}
    >
      <DialogContent data-testid="install-key-dialog">
        <DialogHeader>
          <DialogTitle>Install Public Key on Remote</DialogTitle>
          {/*
            Prose moved into DialogDescription
            so it's wired into the dialog's aria-describedby and
            announced when the dialog opens. Was a stand-alone <p>
            with no association.
          */}
          <DialogDescription className="text-xs">
            Connects once with the password below to append this credential's
            public key to <code>~/.ssh/authorized_keys</code>. The password is
            not saved.
            {route.jumpHost?.host.trim() && (
              <>
                {" "}
                Goes through the jump host {route.jumpHost.host.trim()}:{route.jumpHost.port}, which signs in
                with its own credential.
              </>
            )}
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} className="space-y-4">
          <div className="grid grid-cols-3 gap-2">
            <div className="col-span-2 space-y-2">
              <Label htmlFor="install-host">Host *</Label>
              {/*
                P2#6: aria-required so screen readers announce
                'required' when focus enters the field. Visual '*'
                in the Label is decorative — AT doesn't reliably
                map asterisk-in-text to required-state. The blank-
                field check below feeds aria-invalid on submit.
              */}
              <Input
                id="install-host"
                placeholder="server.example.com"
                value={host}
                aria-required="true"
                aria-invalid={!!hostProblem}
                aria-describedby={hostProblem ? "install-host-error" : undefined}
                onChange={(e) => editHost(e.target.value)}
                disabled={isSubmitting}
                data-testid="install-key-host"
                className={cn(hostProblem && "border-destructive")}
              />
              {hostProblem && (
                <p id="install-host-error" role="alert" className="text-xs text-destructive">
                  {hostProblem}
                </p>
              )}
            </div>
            <div className="space-y-2">
              <Label htmlFor="install-port">Port</Label>
              <Input
                id="install-port"
                type="text"
                inputMode="numeric"
                value={port}
                aria-invalid={!!portError}
                aria-describedby={portError ? "install-port-error" : undefined}
                onChange={(e) => editPort(e.target.value)}
                disabled={isSubmitting}
                data-testid="install-key-port"
                className={cn(portError && "border-destructive")}
              />
              {portError && (
                <p
                  id="install-port-error"
                  role="alert"
                  className="text-xs text-destructive"
                >
                  {portError}
                </p>
              )}
            </div>
          </div>
          <div className="space-y-2">
            <Label htmlFor="install-user">Username *</Label>
            <Input
              id="install-user"
              placeholder="root"
              value={username}
              aria-required="true"
              {...invalidAria(userProblem ?? undefined, "install-user-error")}
              onChange={(e) => editUsername(e.target.value)}
              disabled={isSubmitting}
              data-testid="install-key-username"
              className={cn(userProblem && "border-destructive")}
            />
            <FieldError id="install-user-error" message={userProblem ?? undefined} testId="install-key-username-error" />
          </div>
          <div className="space-y-2">
            <Label htmlFor="install-pw">One-time Password *</Label>
            <PasswordInput
              id="install-pw"
              placeholder="••••••••"
              value={password}
              aria-required="true"
              {...invalidAria(passwordProblem ?? undefined, "install-pw-error")}
              onChange={(e) => editPassword(e.target.value)}
              disabled={isSubmitting}
              data-testid="install-key-password"
              className={cn(passwordProblem && "border-destructive")}
            />
            <FieldError id="install-pw-error" message={passwordProblem ?? undefined} testId="install-key-password-error" />
          </div>

          {route.direct && (
            <p className="text-xs text-muted-foreground" data-testid="install-key-route-note">
              Not the form's host: goes straight to it, without the form's jump host, proxy
              command or host key alias.
            </p>
          )}
          {targetNotice && (
            <p role="status" className="text-sm" data-testid="install-key-target-notice">
              {targetNotice}
            </p>
          )}
          {shownError && (
            <p
              role="alert"
              aria-live="assertive"
              className="text-sm text-destructive bg-destructive/10 px-3 py-2 rounded-md"
            >
              <ConnectError error={shownError} testId="install-key-trust-host-key" />
            </p>
          )}
          {effectiveSuccess && (
            <p
              role="status"
              aria-live="polite"
              className="text-sm text-success bg-success/10 px-3 py-2 rounded-md"
            >
              Public key installed successfully.
            </p>
          )}

          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => onOpenChange(false)}
              disabled={isSubmitting}
              data-testid="install-key-close"
            >
              {effectiveSuccess ? "Done" : "Close"}
            </Button>
            <Button
              type="submit"
              disabled={isSubmitting || effectiveSuccess}
              aria-busy={isSubmitting}
              data-testid="install-key-submit"
            >
              {isSubmitting
                ? "Installing…"
                : effectiveSuccess
                  ? "Installed"
                  : "Install"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
