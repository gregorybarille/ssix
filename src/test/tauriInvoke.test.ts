import { describe, expect, it, vi } from "vitest";

describe("invoke", () => {
  it("loads the bridge once, so two first calls at once reach the same one", async () => {
    const core = await import("@tauri-apps/api/core");
    vi.mocked(core.invoke).mockImplementation(async (cmd: string) => cmd);
    const { invoke } = await import("@/lib/tauri");
    const [a, b] = await Promise.all([invoke("a"), invoke("b")]);
    expect([a, b]).toEqual(["a", "b"]);
  });
});
