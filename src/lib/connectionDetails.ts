import { KIND_LABELS, forwardEndpoint, hopTerms, isForwardConnection } from "@/lib/sshTerms";
import type { Connection, Credential } from "@/types";

/**
 * All of where a connection goes, as whom and how, in labeled lines: what its row
 * leaves out. An expanded row shows them, and a tile's tooltip.
 */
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
  lines.push(["Tags", conn.tags?.join(", ")], ["Folder", conn.folder]);
  // What the form's other sections set; left out at their default.
  if (!isForwardConnection(conn)) {
    lines.push(
      ["Remote folder", conn.remote_path],
      ["Login command", conn.login_command],
      // Names only: a value may be a secret, though the form says not to.
      ["Environment variables", conn.env?.map((v) => v.name).join(", ")],
      ["Agent forwarding", conn.agent_forwarding ? "On" : undefined],
    );
  }
  lines.push(
    ["Proxy command", conn.proxy_command],
    ["Extra SSH arguments", conn.extra_args],
    ["Keepalive", conn.keepalive_interval != null ? (conn.keepalive_interval === 0 ? "Off" : `Every ${conn.keepalive_interval} s`) : undefined],
    ["Auto-reconnect", conn.auto_reconnect == null ? undefined : conn.auto_reconnect ? "On" : "Off"],
    ["Session log", conn.log_session ? "On" : undefined],
  );
  return lines.filter((line): line is [string, string] => Boolean(line[1]));
}
