const RECENT_KEY = "ssix.connections.recent";
const KEPT = 5;

/**
 * The ids of the connections opened last, newest first. A convenience of this
 * computer kept in the webview's storage, as the collapsed folders are: in the
 * data file, each connect would be a change to back up and sync.
 */
export function recentConnectionIds(): string[] {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(RECENT_KEY) ?? "[]");
    return Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === "string") : [];
  } catch {
    return [];
  }
}

export function noteRecentConnection(id: string): void {
  try {
    const ids = [id, ...recentConnectionIds().filter((other) => other !== id)].slice(0, KEPT);
    localStorage.setItem(RECENT_KEY, JSON.stringify(ids));
  } catch {
    // Storage can be full or blocked; the picker just lists everything in its usual order.
  }
}
