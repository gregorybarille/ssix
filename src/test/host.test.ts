import { describe, it, expect } from "vitest";
import { hostError } from "@/lib/host";

// The same cases as `a_host_that_could_not_be_recorded_or_read_as_an_option_is_refused`
// in `src-tauri/src/commands/connections.rs`.
describe("hostError", () => {
  it("refuses what the backend refuses on save", () => {
    for (const bad of ["a,b", "#web", "-oProxyCommand=x", "a b", "$(id)", "h".repeat(256), "a\u0085b"]) {
      expect(hostError("Host", bad), bad).toMatch(/^Host must be at most 255 characters/);
    }
  });

  it("takes host names, addresses and what OpenSSH allows", () => {
    for (const good of ["web-01.example", "10.0.0.1", "fe80::1%en0", "user@host", "a#b", " web ", "東京"]) {
      expect(hostError("Host", good), good).toBeNull();
    }
    expect(hostError("Host", "h".repeat(255))).toBeNull();
  });

  it("asks for a host that is blank once trimmed, as the backend trims it", () => {
    expect(hostError("Jump host", " 　")).toBe("Jump host is required");
  });
});
