/**
 * Lazy-loaded wrapper around `@tauri-apps/api/core#invoke`.
 *
 * Lazy import keeps Vitest happy: the test setup mocks this module so
 * unit tests don't need to load the real Tauri bridge (which fails
 * outside the desktop runtime).
 *
 * IMPORTANT: argument naming convention
 * -------------------------------------
 * Tauri's IPC layer converts the **top-level** argument names from
 * camelCase (JS side) to snake_case (Rust side) automatically. So
 * a Rust command like
 *
 *     fn ssh_connect(connection_id: String, conn_id: String) { … }
 *
 * is invoked as
 *
 *     invoke("ssh_connect", { connectionId: "…", connId: "…" })
 *
 * However, **nested fields** inside an object payload (e.g. `input`)
 * are NOT renamed — serde drives the deserialisation directly and
 * expects the snake_case names from the Rust struct:
 *
 *     // Rust:  fn add_connection(input: AddConnectionInput) where
 *     //        AddConnectionInput { name, host, port, credential_id, … }
 *     invoke("add_connection", {
 *       input: { name, host, port, credential_id, … }   // snake_case!
 *     })
 *
 * Mixing these conventions has caused several past bugs (silently
 * dropped fields). When in doubt, look at the Rust handler signature:
 *   - top-level params → camelCase from JS
 *   - struct fields    → snake_case from JS
 */
import { assertTauriRuntime } from "./runtime";
import { settlePendingDeletesBefore } from "./pendingDeletes";
import { fromRejection } from "./errors";

type InvokeFn = <T>(cmd: string, args?: Record<string, unknown>) => Promise<T>;

// The load, not its result: two first calls at once must not import twice (in
// vitest, the second import of a mocked module returns the real one).
let _invoke: Promise<InvokeFn> | null = null;

/**
 * Call a backend command. A failed one rejects with a `BackendError`
 * (`src/lib/errors.ts`). Outside the desktop runtime (the dev server in a
 * plain browser) this rejects with `TAURI_UNAVAILABLE_MESSAGE` instead of
 * the bridge's "__TAURI_INTERNALS__ is undefined" TypeError.
 */
export async function invoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  assertTauriRuntime();
  // A connection deleted with Undo still offered is deleted for good first.
  await settlePendingDeletesBefore(cmd);
  _invoke ??= import("@tauri-apps/api/core").then((tauri) => tauri.invoke as InvokeFn);
  try {
    return await (await _invoke)<T>(cmd, args);
  } catch (reason) {
    // A command's error arrives as `{ code, message, host_key? }`.
    throw fromRejection(reason);
  }
}
