import { TriangleAlert } from "lucide-react";
import { isOpenToNetwork } from "@/lib/bindAddress";
import type { Connection } from "@/types";
import { Badge } from "./ui/badge";
import { Hint } from "./ui/tooltip";

/**
 * Says, wherever a saved forward is listed, that it listens where other
 * machines can reach it; the form says so as the address is typed.
 */
export function OpenForwardBadge({ conn, compact = false }: { conn: Connection; compact?: boolean }) {
  if (!isOpenToNetwork(conn)) return null;
  // Beside a name, where a line has no room for the words: they show on hover.
  if (compact) {
    return (
      <Hint label="Open to the network">
        <TriangleAlert
          className="h-3.5 w-3.5 shrink-0 text-yellow-600 dark:text-yellow-400"
          role="img"
          aria-label="Open to the network"
          data-testid="open-forward-badge"
        />
      </Hint>
    );
  }
  return (
    <Badge
      variant="outline"
      className="border-yellow-600/50 text-yellow-600 dark:border-yellow-400/50 dark:text-yellow-400"
      role="img"
      // Short: the row beside it already reads out the address.
      aria-label="Open to the network"
      data-testid="open-forward-badge"
    >
      <TriangleAlert aria-hidden="true" />
      open to the network
    </Badge>
  );
}
