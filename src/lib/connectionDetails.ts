import { KIND_LABELS, forwardEndpoint, hopTerms, isForwardConnection } from "@/lib/sshTerms";
import type { Connection, Credential } from "@/types";

/** All of where a connection goes and as whom, in labeled lines: what its row leaves out. */
export function connectionDetails(conn: Connection, credentials: Credential[]): [label: string, value: string][] {
  const credential = (id?: string | null) => credentials.find((c) => c.id === id);
  const own = credential(conn.credential_id);
  const lines: [string, string | undefined][] = [["Type", KIND_LABELS[conn.type]]];
  if (isForwardConnection(conn)) {
    lines.push(["Forward", forwardEndpoint(conn)]);
  } else {
    const [host, port] =
      conn.type === "jump_shell" ? [conn.destination_host, conn.destination_port] : [conn.host, conn.port];
    lines.push(["Address", `${host}:${port}`], ["User", own?.username], ["Credential", own?.name]);
  }
  if (conn.type !== "direct") {
    const { hop, hopCredential } = hopTerms(conn.type);
    const hopLogin = credential(conn.gateway_credential_id);
    lines.push(
      [hop, `${conn.gateway_host}:${conn.gateway_port}`],
      [hopCredential, hopLogin && `${hopLogin.name} (${hopLogin.username})`],
    );
  }
  lines.push(["Tags", conn.tags?.join(", ")]);
  return lines.filter((line): line is [string, string] => Boolean(line[1]));
}
