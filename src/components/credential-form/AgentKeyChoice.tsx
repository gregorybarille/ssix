import { useCallback, useEffect, useState } from "react";
import { RefreshCw } from "lucide-react";
import type { AgentKey } from "@/types";
import { useCredentialsStore } from "@/store/useCredentialsStore";
import { ChoiceSelect, type Choice } from "../connection-form/ChoiceSelect";
import { Button } from "../ui/button";

/** The select's value for "offer every key"; a fingerprint never looks like it. */
const ANY_KEY = "any";

/** What the select shows for a key: its comment and type. */
function keyLabel(key: AgentKey): string {
  return `${key.comment || "(no comment)"} (${key.key_type})`;
}

/**
 * The SSH Agent tab's optional "Use one key": every key the agent holds, or
 * only the one picked, as `ssh` does with `IdentitiesOnly`. The keys are read
 * when the tab opens and on Refresh; reading them signs nothing.
 */
export function AgentKeyChoice({
  fingerprint,
  comment,
  error,
  onChange,
}: {
  /** The pinned key's fingerprint, or "" for any key. */
  fingerprint: string;
  /** The pinned key's comment as saved, to name it while the agent lacks it. */
  comment: string;
  error?: string;
  onChange: (fingerprint: string, comment: string) => void;
}) {
  const listAgentKeys = useCredentialsStore((s) => s.listAgentKeys);
  const [keys, setKeys] = useState<AgentKey[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [listError, setListError] = useState<string | null>(null);

  const refresh = useCallback(() => {
    setLoading(true);
    setListError(null);
    listAgentKeys().then(
      (listed) => {
        setKeys(listed);
        setLoading(false);
      },
      (err: unknown) => {
        setKeys(null);
        setListError(String(err));
        setLoading(false);
      },
    );
  }, [listAgentKeys]);

  useEffect(refresh, [refresh]);

  // Keys that would read the same are told apart by the end of their fingerprint.
  const labels = (keys ?? []).map(keyLabel);
  const choices: Choice[] = [
    { value: ANY_KEY, label: "Any key in the agent" },
    ...(keys ?? []).map((key, i) => ({
      value: key.fingerprint,
      label:
        labels.indexOf(labels[i]) === labels.lastIndexOf(labels[i])
          ? labels[i]
          : `${labels[i]} …${key.fingerprint.slice(-8)}`,
    })),
  ];
  // A saved key the agent does not hold (now) stays chosen, and says so.
  const held = keys?.find((key) => key.fingerprint === fingerprint);
  if (fingerprint && !held) {
    const name = comment || fingerprint;
    choices.push({ value: fingerprint, label: keys ? `${name} (not in the agent)` : name });
  }

  return (
    <div className="space-y-2" data-testid="credential-form-agent-key-choice">
      <div className="flex items-end gap-2">
        <div className="flex-1 min-w-0">
          <ChoiceSelect
            id="cred-agent-key"
            label="Use one key"
            testId="credential-form-agent-key"
            value={fingerprint || ANY_KEY}
            choices={choices}
            error={error}
            onChange={(value) => {
              if (value === ANY_KEY) return onChange("", "");
              const key = keys?.find((k) => k.fingerprint === value);
              onChange(value, key ? key.comment : comment);
            }}
          />
        </div>
        <Button
          type="button"
          variant="outline"
          size="icon"
          onClick={refresh}
          disabled={loading}
          aria-busy={loading || undefined}
          aria-label="Refresh the agent's keys"
          title="Refresh the agent's keys"
          data-testid="credential-form-agent-key-refresh"
        >
          <RefreshCw className="h-4 w-4" aria-hidden="true" />
        </Button>
      </div>
      {fingerprint && (
        <p className="text-xs text-muted-foreground-soft break-all" data-testid="credential-form-agent-key-fingerprint">
          {fingerprint}
        </p>
      )}
      {listError && (
        <p role="alert" className="text-xs text-destructive" data-testid="credential-form-agent-key-list-error">
          Could not list the agent&apos;s keys: {listError}
        </p>
      )}
      {keys?.length === 0 && (
        <p className="text-xs text-muted-foreground" data-testid="credential-form-agent-key-empty">
          The agent holds no keys. Add one with ssh-add, then refresh.
        </p>
      )}
      <p className="text-xs text-muted-foreground">
        With one key chosen, only that key is offered, so a server that allows few login tries
        (MaxAuthTries) does not refuse the login before the right one. A login fails if the agent
        does not hold it.
      </p>
    </div>
  );
}
