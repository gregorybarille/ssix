import { ArrowLeftToLine, ArrowRightFromLine, Globe, Route, Server, type LucideIcon } from "lucide-react";
import type { ConnectionType } from "@/types";

/** One icon per kind, wherever a connection is listed, and beside its choice in the form. */
export const CONNECTION_ICONS: Record<ConnectionType, LucideIcon> = {
  direct: Server,
  jump_shell: Route,
  // The line is this computer: out of it to a remote service, or into it from the server.
  port_forward: ArrowRightFromLine,
  remote_forward: ArrowLeftToLine,
  // A proxy to any address.
  dynamic_forward: Globe,
};
