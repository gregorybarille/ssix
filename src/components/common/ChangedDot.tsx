import { useChangedSinceSync } from "@/store/useGitSyncStore";

/** An item changed since the last Git Sync commit: a dot. Its row's accessible name says it in words. */
export function ChangedDot() {
  return (
    <span
      aria-hidden="true"
      className="inline-block h-1.5 w-1.5 shrink-0 rounded-full bg-warning"
      title="Changed since the last Git Sync commit"
      data-testid="changed-since-sync"
    />
  );
}

/** What a row with the dot adds to its accessible name. */
export const CHANGED_SINCE_SYNC = ", changed since the last Git Sync commit";

/** The dot and its words, beside an item's name, when it changed. Redraws alone, not its row. */
export function ChangedMark({ list, name }: { list: Parameters<typeof useChangedSinceSync>[0]; name: string }) {
  if (!useChangedSinceSync(list, name)) return null;
  return (
    <>
      <ChangedDot />
      <span className="sr-only">{CHANGED_SINCE_SYNC}</span>
    </>
  );
}
