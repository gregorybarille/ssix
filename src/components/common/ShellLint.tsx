import { useEffect, useState } from "react";
import { CircleX, TriangleAlert } from "lucide-react";
import type { LintFinding } from "@/types";
import { Button } from "@/components/ui/button";
import { errorMessage } from "@/lib/errors";
import { openExternalUrl } from "@/lib/externalLinks";
import { invoke } from "@/lib/tauri";
import { showToast } from "@/services/appToast";
import { useSettingsStore } from "@/store/useSettingsStore";
import { cn } from "@/lib/utils";

/** How long after the last key the code is checked. */
const CHECK_DELAY_MS = 500;
const SHOWN = 8;
/** Shuck's page about a rule. The code is case-sensitive there. */
const ruleUrl = (code: string) => `https://ewhauser.github.io/shuck/docs/rules/${code}/`;

interface ShellLintProps {
  /** The code as its field holds it, or with the same length (see `maskVariables`). */
  source: string;
  /** The shell, `python` or `powershell`. Null for code that is not checked. */
  shell: string | null;
  /** The textarea the findings point into. */
  fieldId: string;
}

/**
 * What looks wrong in code, under its field as it is typed. It advises
 * and never stops a save; Settings › Terminal turns it off.
 */
export function ShellLint({ source, shell, fieldId }: ShellLintProps) {
  const on = useSettingsStore((s) => s.settings.lint_shell_code);
  const wanted = on && shell && source.trim() ? shell : null;
  const [checked, setChecked] = useState<{ findings: LintFinding[]; failed: boolean } | null>(null);

  // The last answer stays up while the next one is on its way, so the form does not jump.
  useEffect(() => {
    if (!wanted) {
      setChecked(null);
      return;
    }
    let stale = false;
    const timer = setTimeout(() => {
      invoke<LintFinding[]>("lint_shell", { source, shell: wanted }).then(
        (findings) => !stale && setChecked({ findings, failed: false }),
        () => !stale && setChecked({ findings: [], failed: true }),
      );
    }, CHECK_DELAY_MS);
    return () => {
      stale = true;
      clearTimeout(timer);
    };
  }, [source, wanted]);

  if (!checked) return null;
  const { findings, failed } = checked;
  const goTo = ({ start, end }: LintFinding) => {
    const field = document.getElementById(fieldId);
    if (!(field instanceof HTMLTextAreaElement)) return;
    field.focus();
    field.setSelectionRange(start, end);
  };
  return (
    <div className="space-y-1 text-xs" data-testid="shell-lint">
      {/* Read out as a count: the findings themselves are there to walk through. */}
      <p role="status" className={findings.length > 0 ? "sr-only" : "text-muted-foreground"}>
        {failed
          ? "This code could not be checked."
          : findings.length > 0
            ? `${findings.length} ${findings.length === 1 ? "thing" : "things"} to check`
            : ""}
      </p>
      {findings.length > 0 && (
        <ul aria-label="Things to check in the code">
          {findings.slice(0, SHOWN).map((finding, i) => {
            const Icon = finding.error ? CircleX : TriangleAlert;
            return (
              <li key={i} className="flex items-start gap-1">
                <button
                  type="button"
                  onClick={() => goTo(finding)}
                  className="flex min-w-0 flex-1 items-start gap-2 rounded-md px-2 py-1 text-left outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                  data-testid="shell-lint-finding"
                  data-code={finding.code}
                >
                  <Icon
                    className={cn("mt-0.5 size-3.5 shrink-0", finding.error ? "text-destructive" : "text-warning")}
                    aria-hidden="true"
                  />
                  <span className="min-w-0 flex-1 break-words">
                    <span className="text-muted-foreground">Line {finding.line}: </span>
                    {finding.message.replace(/`/g, "")}
                  </span>
                </button>
                {finding.code !== "syntax" && (
                  <Button
                    type="button"
                    variant="link"
                    className="h-auto shrink-0 px-2 py-1 font-mono text-xs"
                    aria-label={`About rule ${finding.code}, in the browser`}
                    title="About this rule"
                    onClick={() => {
                      openExternalUrl(ruleUrl(finding.code)).catch((error) =>
                        showToast("error", errorMessage(error)),
                      );
                    }}
                    data-testid="shell-lint-rule"
                  >
                    {finding.code}
                  </Button>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {findings.length > SHOWN && (
        <p className="px-2 text-muted-foreground">and {findings.length - SHOWN} more below</p>
      )}
    </div>
  );
}
