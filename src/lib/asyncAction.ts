/**
 * Audit-4 Dup H1: shared async-action wrapper for Zustand stores.
 *
 * Every store action followed the same 4-line pattern:
 *
 *   set({ isLoading: true, error: null });
 *   try {
 *     // … invoke + state update …
 *     set({ isLoading: false });
 *   } catch (err) {
 *     set({ error: String(err), isLoading: false });
 *     throw err;   // sometimes
 *   }
 *
 * The "sometimes" was the problem: 4 stores, 20+ actions, and the
 * rethrow was inconsistent. Fetches usually didn't rethrow, mutations
 * usually did, but exceptions to both rules existed and call sites
 * couldn't tell which to expect. With this helper:
 *
 *   - `runAsync(set, fn)`        → never rethrows; for fire-and-forget fetches
 *   - `runAsyncRethrow(set, fn)` → always rethrows; for actions where the
 *     caller needs to know whether to close a dialog
 *
 * Both manage `isLoading` and `error` identically.
 */

import { errorMessage } from "./errors";

/**
 * The shape of `set` we depend on. We use a parameter-less generic so
 * Zustand's actual `set` (which is invariant in its state type) widens
 * cleanly. Concretely: we only ever pass `{ isLoading, error }`-shaped
 * patches, and every consuming store has those two keys, so this is
 * sound at the call sites even though it isn't strictly assignable to
 * `Zustand's StoreApi['setState']`.
 */
type LoadingErrorPatch = { isLoading?: boolean; error?: string | null };
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type SetLoadingError = (patch: LoadingErrorPatch | ((prev: any) => any)) => void;

/** Actions still running, per store: `isLoading` stays true until the last one ends. */
const running = new WeakMap<SetLoadingError, number>();

function setLoading(set: SetLoadingError, patch: LoadingErrorPatch & { isLoading: boolean }) {
  const count = Math.max(0, (running.get(set) ?? 0) + (patch.isLoading ? 1 : -1));
  running.set(set, count);
  set({ ...patch, isLoading: count > 0 });
}

/**
 * Wrap an async store action so loading/error state is managed automatically.
 * Errors are recorded but NOT rethrown — the caller can poll `error`.
 */
export async function runAsync<T>(
  set: SetLoadingError,
  fn: () => Promise<T>,
): Promise<T | undefined> {
  setLoading(set, { isLoading: true, error: null });
  try {
    const result = await fn();
    setLoading(set, { isLoading: false });
    return result;
  } catch (err) {
    setLoading(set, { error: errorMessage(err), isLoading: false });
    return undefined;
  }
}

interface RethrowOptions {
  /**
   * Record a failure in the store's `error` field (default true). Pass
   * false when the caller shows the error itself, as forms do next to
   * their fields: `error` is then left untouched, so a failed save never
   * lingers as a list-level load error after the form closes.
   */
  recordError?: boolean;
}

/**
 * Same as `runAsync`, but rethrows so the caller can `.catch()` and react
 * (e.g. keep a dialog open on validation failure).
 */
export async function runAsyncRethrow<T>(
  set: SetLoadingError,
  fn: () => Promise<T>,
  { recordError = true }: RethrowOptions = {},
): Promise<T> {
  setLoading(set, recordError ? { isLoading: true, error: null } : { isLoading: true });
  try {
    const result = await fn();
    setLoading(set, { isLoading: false });
    return result;
  } catch (err) {
    setLoading(set, recordError ? { error: errorMessage(err), isLoading: false } : { isLoading: false });
    throw err;
  }
}
