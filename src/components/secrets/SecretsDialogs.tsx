import { useActionState, useState } from "react";
import { Button } from "../ui/button";
import { Label } from "../ui/label";
import { PasswordInput } from "../ui/password-input";
import { SingleFieldDialog } from "../ui/single-field-dialog";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "../ui/dialog";
import { useFieldErrors } from "@/hooks/useFieldErrors";
import { errorMessage } from "@/lib/errors";
import { submitWithoutReset } from "@/lib/formSubmit";
import { masterPasswordErrors } from "@/lib/secrets";
import { useSecretsStore } from "@/store/useSecretsStore";

type Field = "password" | "confirm";

/** Choose a master password, or change it: the secrets are sealed again under it. */
function MasterPasswordDialog({ onClose }: { onClose: () => void }) {
  const status = useSecretsStore((s) => s.status);
  const setMasterPassword = useSecretsStore((s) => s.setMasterPassword);
  const [values, setValues] = useState<Record<Field, string>>({ password: "", confirm: "" });
  const { fieldErrors, setFieldErrors, clearFieldError } = useFieldErrors<Field>();
  const changing = status?.store === "password";

  const [, submit, isSubmitting] = useActionState<null>(async () => {
    const errors = masterPasswordErrors(values.password, values.confirm);
    if (Object.keys(errors).length > 0) {
      setFieldErrors(errors);
      return null;
    }
    try {
      await setMasterPassword(values.password);
      onClose();
    } catch (err) {
      setFieldErrors({ password: errorMessage(err) });
    }
    return null;
  }, null);

  const field = (name: Field, label: string) => (
    <div className="space-y-2">
      <Label htmlFor={`master-password-${name}`}>{label}</Label>
      <PasswordInput
        id={`master-password-${name}`}
        autoComplete="new-password"
        autoFocus={name === "password"}
        value={values[name]}
        onChange={(e) => {
          setValues((v) => ({ ...v, [name]: e.target.value }));
          clearFieldError(name);
        }}
        aria-required="true"
        aria-invalid={fieldErrors[name] ? true : undefined}
        aria-describedby={fieldErrors[name] ? `master-password-${name}-error` : undefined}
        disabled={isSubmitting}
        data-testid={`master-password-${name}`}
      />
      {fieldErrors[name] && (
        <p
          id={`master-password-${name}-error`}
          role="alert"
          className="text-sm text-destructive break-words"
          data-testid={`master-password-${name}-error`}
        >
          {fieldErrors[name]}
        </p>
      )}
    </div>
  );

  return (
    <Dialog open onOpenChange={(open) => !open && !isSubmitting && onClose()}>
      <DialogContent data-testid="master-password-dialog">
        <DialogHeader>
          <DialogTitle>{changing ? "Change the master password" : "Protect saved passwords"}</DialogTitle>
          <DialogDescription>
            {status?.store === "plain"
              ? "Your saved passwords and keys are in a file any program running as you can read. "
              : ""}
            A master password encrypts them. SSIX asks for it once each time it starts. If you lose
            it, the saved passwords and keys are lost too: the connections and credentials stay.
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={submitWithoutReset(submit)} className="space-y-4">
          {field("password", changing ? "New master password" : "Master password")}
          {field("confirm", "Type it again")}
          <DialogFooter className="gap-2">
            <Button type="button" variant="outline" onClick={onClose} disabled={isSubmitting}>
              {changing ? "Cancel" : "Not now"}
            </Button>
            <Button type="submit" disabled={isSubmitting} data-testid="master-password-submit">
              {isSubmitting ? "Encrypting…" : "Encrypt"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** The panels Settings › Security and the launch check open. Mounted once, in App. */
export function SecretsDialogs() {
  const dialog = useSecretsStore((s) => s.dialog);
  const openDialog = useSecretsStore((s) => s.openDialog);
  const unlock = useSecretsStore((s) => s.unlock);
  const close = () => openDialog(null);

  if (dialog === "master-password") return <MasterPasswordDialog onClose={close} />;
  if (dialog !== "unlock") return null;
  return (
    <SingleFieldDialog
      idPrefix="secrets-unlock"
      title="Unlock saved passwords"
      description="Type your master password to use the passwords and keys saved with your credentials. Connections that use an SSH agent, or a key file without a passphrase, work without it."
      label="Master password"
      submitLabel="Unlock"
      renderInput={({ onChange, ...props }) => (
        <PasswordInput {...props} onChange={(e) => onChange(e.target.value)} />
      )}
      onSubmit={async (password) => {
        if (password === "") throw new Error("Type the master password.");
        await unlock(password);
      }}
      onClose={close}
    />
  );
}
