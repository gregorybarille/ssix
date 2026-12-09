import { afterEach, describe, expect, it, vi } from "vitest";
import { requireName } from "@/lib/fileNames";

describe("requireName on this computer under Windows", () => {
  afterEach(() => vi.restoreAllMocks());
  const windows = () =>
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Mozilla/5.0 (Windows NT 10.0; Win64; x64)");

  // The same list as the backend's is_safe_windows_name, so the error shows under the field.
  it.each(["CON", "con.txt", "COM0", "LPT0", "CONIN$", "conout$", "COM\u00b9", "LPT\u00b3.log", "CON .txt", "nul  .md", "a:b", "x."])(
    "refuses %j",
    (name) => {
      windows();
      expect(() => requireName(name, "local")).toThrow("is not a valid name on this system");
    },
  );

  it.each(["COM10", "CONSOLE", "console.txt", "LPT", "notes.txt", " CON"])("takes %j", (name) => {
    windows();
    expect(requireName(name, "local")).toBe(name);
  });

  it("leaves those names to the server on the remote side", () => {
    windows();
    expect(requireName("CON", "remote")).toBe("CON");
  });
});
