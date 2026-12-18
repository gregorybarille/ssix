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
  lines.push(["Tags", conn.tags?.join(", ")]);
  // What the form's other sections set; left out at their default. A port forward has
  // no folder, and none of a terminal's settings.
  if (!isForwardConnection(conn)) {
    lines.push(
      ["Folder", conn.folder],
      ["Remote folder", conn.remote_path],
      ["Login command", conn.login_command],
      // Names only: a value may be a secret, though the form says not to.
      ["Environment variables", conn.env?.map((v) => v.name).join(", ")],
      ["Agent forwarding", conn.agent_forwarding ? "On" : undefined],
      // Unset follows the app's setting, and is left out; set, either way, is said.
      ["Keepalive", conn.keepalive_interval == null ? undefined : conn.keepalive_interval === 0 ? "Off" : `Every ${conn.keepalive_interval} s`],
      ["Auto-reconnect", onOff(conn.auto_reconnect)],
      ["Session log", onOff(conn.log_session)],
      ["Extra SSH arguments", conn.extra_args],
    );
  }
  // A forward reaches its SSH server through it too.
  lines.push(["Proxy command", conn.proxy_command]);
  return lines.filter((line): line is [string, string] => Boolean(line[1]));
}

/** A setting of the connection's own, or none: then the app's applies. */
const onOff = (value?: boolean | null) => (value == null ? undefined : value ? "On" : "Off");
