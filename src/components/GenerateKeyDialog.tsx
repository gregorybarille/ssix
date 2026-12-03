import { useActionState, useState, useEffect } from "react";
import { invoke } from "@/lib/tauri";
import { submitWithoutReset } from "@/lib/formSubmit";
import { absolute, CONTROL } from "@/lib/settingsValidation";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { PasswordInput } from "./ui/password-input";
import { Label } from "./ui/label";
import { RadioGroup, RadioGroupItem } from "./ui/radio-group";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "./ui/dialog";

export type KeyStorageMode = "default" | "custom_path" | "inline";

export interface GeneratedKey {
  private_key_path?: string;
  private_key: string;
  public_key: string;
}

interface GenerateKeyDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Optional default name hint used when storage = "default". */
  nameHint?: string;
  /** `passphrase` is what the key was encrypted with; empty when it was not. */
  onGenerated: (key: GeneratedKey, mode: KeyStorageMode, passphrase: string) => void;
}

export function GenerateKeyDialog({
  open,
  onOpenChange,
  nameHint,
  onGenerated,
}: GenerateKeyDialogProps) {
  const [storage, setStorage] = useState<KeyStorageMode>("default");
  const [customPath, setCustomPath] = useState("");
  const [passphrase, setPassphrase] = useState("");
  const [comment, setComment] = useState("");
  // Shown under the path field; set on submit, cleared by typing.
  const [pathError, setPathError] = useState<string | null>(null);
  // As `generate_ssh_key` refuses it: a newline would split the public key.
  const commentError = CONTROL.test(comment)
    ? "Key comment must not contain control characters"
    : undefined;

  /*
   * React 19 useActionState: the form-level error and the pending
   * flag come from the action runtime. Field-level validation
   * still throws inside the action so errors are surfaced via the
   * returned state.
   */
  const [error, generateAction, isSubmitting] = useActionState<string | null>(
    async () => {
      try {
        if (storage === "custom_path") {
          const path = customPath.trim();
          // `generate_ssh_key` refuses a path that is not absolute, in these words.
          const problem = !path
            ? "Custom path is required"
            : !absolute(path)
              ? "Custom path must be an absolute path; ~ is not expanded"
              : null;
          setPathError(problem);
          if (problem) return null;
        }
        // Shown under its field.
        if (commentError) return null;
        const input: Record<string, unknown> = {
          storage,
          name_hint: nameHint || undefined,
          passphrase: passphrase || undefined,
          comment: comment || undefined,
        };
        if (storage === "custom_path") {
          input.path = customPath.trim();
        }
        const result = await invoke<GeneratedKey>("generate_ssh_key", { input });
        onGenerated(result, storage, passphrase);
        onOpenChange(false);
        return null;
      } catch (err) {
        return String(err);
      }
    },
    null,
  );

  useEffect(() => {
    if (open) {
      setStorage("default");
      setCustomPath("");
      setPassphrase("");
      setComment("");
      setPathError(null);
    }
  }, [open]);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent data-testid="generate-key-dialog">
        <DialogHeader>
          <DialogTitle>Generate SSH Key</DialogTitle>
          {/* P1#5: sr-only description so the dialog has a wired aria-describedby. */}
          <DialogDescription className="sr-only">
            Generate a new ed25519 SSH key pair and choose where to store it.
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={submitWithoutReset(generateAction)} className="space-y-4">
          <div className="space-y-2">
            {/*
              Audit-3 P2#9: storage picker is a single-choice picker
              and so MUST be a proper WAI-ARIA radiogroup, not three
              hand-rolled <input type=radio> with `accent-primary`.
              Native radios render different glyphs per-OS, ignore
              theme tokens, and have no consistent focus ring. The
              shared <RadioGroup> primitive (Radix-backed) gives us
              role=radiogroup + role=radio + arrow-key navigation +
              focus-visible ring + theme tokens. The visible chip is
              just the styled child of <RadioGroupItem>.
            */}
            <Label id="key-storage-heading">Storage</Label>
            <RadioGroup
              value={storage}
              onValueChange={(v) => {
                setStorage(v as KeyStorageMode);
                setPathError(null);
              }}
              aria-labelledby="key-storage-heading"
              className="space-y-2"
            >
              <label className="flex items-start gap-2 cursor-pointer text-sm">
                <RadioGroupItem
                  value="default"
                  className="mt-1 h-4 w-4 rounded-full border border-input bg-background data-[state=checked]:border-primary data-[state=checked]:bg-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
                />
                <span>
                  <span className="font-medium">Default</span>
                  <span className="block text-xs text-muted-foreground-soft">
                    Write to ~/.ssh/ with a generated filename.
                  </span>
                </span>
              </label>
              <label className="flex items-start gap-2 cursor-pointer text-sm">
                <RadioGroupItem
                  value="custom_path"
                  data-testid="generate-key-storage-custom"
                  className="mt-1 h-4 w-4 rounded-full border border-input bg-background data-[state=checked]:border-primary data-[state=checked]:bg-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
                />
                <span>
                  <span className="font-medium">Custom path</span>
                  <span className="block text-xs text-muted-foreground-soft">
                    Choose where to write the private key file (and `.pub`).
                  </span>
                </span>
              </label>
              <label className="flex items-start gap-2 cursor-pointer text-sm">
                <RadioGroupItem
                  value="inline"
                  className="mt-1 h-4 w-4 rounded-full border border-input bg-background data-[state=checked]:border-primary data-[state=checked]:bg-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
                />
                <span>
                  <span className="font-medium">Inline (no file on disk)</span>
                  <span className="block text-xs text-muted-foreground-soft">
                    Store the key inside SSIX's secrets file only.
                  </span>
                </span>
              </label>
            </RadioGroup>
          </div>

          {storage === "custom_path" && (
            <div className="space-y-2">
              <Label htmlFor="key-custom-path">Path *</Label>
              <Input
                id="key-custom-path"
                data-testid="generate-key-custom-path"
                placeholder="/home/me/.ssh/id_ed25519_custom"
                value={customPath}
                onChange={(e) => {
                  setCustomPath(e.target.value);
                  setPathError(null);
                }}
                aria-required="true"
                aria-invalid={pathError ? true : undefined}
                aria-describedby={pathError ? "key-custom-path-error key-custom-path-hint" : "key-custom-path-hint"}
              />
              {pathError && (
                <p
                  id="key-custom-path-error"
                  role="alert"
                  className="text-xs text-destructive"
                  data-testid="generate-key-custom-path-error"
                >
                  {pathError}
                </p>
              )}
              {/*
                Audit-3 follow-up P3#7: when 'Custom path' is
                selected, the visible field has no instructional
                copy beyond the placeholder. The placeholder
                disappears as soon as the user types, leaving AT
                users with no context about what file gets
                written. The hint is always present so the
                aria-describedby wiring is unconditional.
              */}
              <p
                id="key-custom-path-hint"
                className="text-xs text-muted-foreground"
              >
                Absolute path for the private key; <code>~</code> is not
                expanded. SSIX writes both this file (mode 600) and{" "}
                <code>&lt;path&gt;.pub</code> (mode 644), and refuses if
                either exists. A missing folder is created (mode 700).
              </p>
            </div>
          )}

          <div className="space-y-2">
            <Label htmlFor="key-passphrase-gen">Passphrase (optional)</Label>
            <PasswordInput
              id="key-passphrase-gen"
              data-testid="generate-key-passphrase"
              placeholder="••••••••"
              autoComplete="new-password"
              value={passphrase}
              onChange={(e) => setPassphrase(e.target.value)}
            />
          </div>

          <div className="space-y-2">
            <Label htmlFor="key-comment">Comment (optional)</Label>
            <Input
              id="key-comment"
              placeholder="me@laptop"
              value={comment}
              onChange={(e) => setComment(e.target.value)}
              aria-invalid={!!commentError}
              aria-describedby={commentError ? "key-comment-error" : undefined}
            />
            {commentError && (
              <p id="key-comment-error" role="alert" className="text-xs text-destructive">
                {commentError}
              </p>
            )}
          </div>

          {error && (
            /*
              Audit-3 P2#10: error was a plain styled <p> — silent
              to screen readers. Submit-blocking errors must be
              role=alert + aria-live=assertive (per the AGENTS.md
              chrome contract). text-destructive resolves to the
              AA-safe --destructive-text token.
            */
            <p
              role="alert"
              aria-live="assertive"
              data-testid="generate-key-error"
              className="text-sm text-destructive bg-destructive/10 px-3 py-2 rounded-md"
            >
              {error}
            </p>
          )}

          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => onOpenChange(false)}
              disabled={isSubmitting}
            >
              Cancel
            </Button>
            <Button type="submit" disabled={isSubmitting} aria-busy={isSubmitting} data-testid="generate-key-submit">
              {isSubmitting ? "Generating..." : "Generate"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
