import type { Connection } from "@/types";

/**
 * The connections that sign in with this credential, on their server or on
 * their gateway: the ones `delete_credential` refuses for. Mirrors
 * `Connection::credential_ids` in `models.rs`.
 */
export function connectionsUsing(connections: Connection[], credentialId: string): Connection[] {
  return connections.filter(
    (conn) =>
      conn.credential_id === credentialId ||
      ("gateway_credential_id" in conn && conn.gateway_credential_id === credentialId),
  );
}
