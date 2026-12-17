import { useMemo } from "react";
import { useSuggestions } from "@/hooks/useSuggestions";
import { Input } from "@/components/ui/input";
import type { SingleFieldInputProps } from "@/components/ui/single-field-dialog";
import { useConnectionsStore } from "@/store/useConnectionsStore";
import { useCredentialsStore } from "@/store/useCredentialsStore";
import type { Connection, Credential } from "@/types";

/** The saved values a field can suggest. */
const SAVED = {
  host: (connections: Connection[], _: Credential[]) =>
    connections.flatMap((c) => [
      c.host,
      "gateway_host" in c ? c.gateway_host : "",
      "destination_host" in c ? c.destination_host : "",
    ]),
  path: (connections: Connection[], _: Credential[]) => connections.map((c) => c.remote_path),
  username: (_: Connection[], credentials: Credential[]) => credentials.map((c) => c.username),
};
const LABELS = { host: "Saved hosts", path: "Saved remote paths", username: "Saved usernames" };
const SHOWN = 8;

/** A text field that suggests, while it is typed in, what other saved items hold. */
export function SuggestInput({ saved, value, onChange, ...inputProps }: SingleFieldInputProps & { saved: keyof typeof SAVED }) {
  const connections = useConnectionsStore((s) => s.connections);
  const credentials = useCredentialsStore((s) => s.credentials);
  const options = useMemo(() => {
    const values = SAVED[saved](connections, credentials).map((text) => text?.trim() ?? "");
    return [...new Set(values)].filter(Boolean).sort().map((text) => ({ key: text, text }));
  }, [saved, connections, credentials]);
  const { fieldProps, list } = useSuggestions({
    options,
    value,
    onType: onChange,
    onPick: ({ text }) => onChange(text),
    label: LABELS[saved],
    testId: "suggestion",
    limit: SHOWN,
  });
  return (
    <div className="space-y-1">
      <Input {...inputProps} {...fieldProps} />
      {list}
    </div>
  );
}
