import { TriangleAlert } from "lucide-react";
import { isOpenToNetwork, listenAddress } from "@/lib/bindAddress";
import type { Connection } from "@/types";
import { Badge } from "./ui/badge";

/**
 * Says, wherever a saved forward is listed, that it listens where other
 * machines can reach it; the form says so as the address is typed.
 */
export function OpenForwardBadge({ conn }: { conn: Connection }) {
  if (!isOpenToNetwork(conn) || !("local_port" in conn)) return null;
  return (
    <Badge
      variant="outline"
      className="border-yellow-600/50 text-yellow-600 dark:border-yellow-400/50 dark:text-yellow-400"
      role="img"
      aria-label={`Open to the network: anyone who can reach this computer at ${listenAddress(conn)} can use the forward, with no password`}
      data-testid="open-forward-badge"
    >
      <TriangleAlert aria-hidden="true" />
      open to the network
    </Badge>
  );
}
