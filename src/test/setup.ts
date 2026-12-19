// The `/vitest` entry registers the matchers on vitest's `expect` and
// augments vitest's `Assertion` types. Vitest 5 inlined the `expect`
// package, so the generic jest-dom entry (which augments Jest's
// `Matchers`) no longer types the DOM matchers.
import "@testing-library/jest-dom/vitest";
import { afterEach } from "vitest";
import { useOpenRowsStore } from "@/store/useOpenRowsStore";

// jsdom does not implement ResizeObserver, but several
// Radix primitives (Checkbox via useSize, Select, etc.) construct one
// on mount. Provide a no-op polyfill so tests that render those
// primitives don't crash with "ReferenceError: ResizeObserver is not
// defined" inside React's commit phase. Real browsers ship the API.
if (typeof globalThis.ResizeObserver === "undefined") {
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
}

// jsdom lays nothing out, so it has no scrollIntoView; a test that cares spies on this one.
Element.prototype.scrollIntoView ??= () => {};

// Tests run as if inside the desktop webview, which injects this bridge
// object; `src/lib/runtime.ts` checks for it before any backend call.
// `src/test/runtime.test.ts` removes it to cover the plain-browser path.
(window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {};

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(),
  Channel: class {
    id = 0;
    onmessage: (payload: unknown) => void;
    constructor(onmessage?: (payload: unknown) => void) {
      this.onmessage = onmessage ?? (() => {});
    }
  },
}));

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async () => () => {}),
}));

vi.mock("@tauri-apps/plugin-dialog", () => ({
  open: vi.fn(async () => null),
  save: vi.fn(async () => null),
}));

// Default mock for the Tauri window API. Spies are stashed on globalThis
// so tests can both reset their behaviour (mockResolvedValue, etc.) and
// assert that they were called from inside the component's dynamic
// `import("@tauri-apps/api/window")` chain. This avoids the Vitest quirk
// where file-scoped vi.mock factories produce a different spy instance
// from the one the dynamic import resolves to.
const __windowMocks = {
  isMaximized: vi.fn(async () => false),
  toggleMaximize: vi.fn(async () => {}),
  minimize: vi.fn(async () => {}),
  close: vi.fn(async () => {}),
  onResized: vi.fn(async (_cb: (...args: unknown[]) => void) => () => {}),
  onCloseRequested: vi.fn(async (_cb: (...args: unknown[]) => unknown) => () => {}),
  destroy: vi.fn(async () => {}),
  setFocus: vi.fn(async () => {}),
};
(globalThis as unknown as { __windowMocks: typeof __windowMocks }).__windowMocks =
  __windowMocks;

vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => __windowMocks,
}));

// Rows opened on their details are a store of the module: one test's must not open another's.
afterEach(() => useOpenRowsStore.setState({ open: new Set() }));
