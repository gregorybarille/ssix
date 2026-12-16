import { afterEach, describe, expect, it, vi } from "vitest";
import {
  configPathError,
  interpreterError,
  localPathError,
  nameError,
  proxyCommandError,
  sizeError,
} from "@/lib/formRules";

// Each case is one the backend's own tests refuse or accept, with its words:
// `commands/mod.rs`, `commands/scripts.rs`, `commands/snippets.rs`, `ssh/proxy.rs`, `commands/scp.rs`.
describe("the backend's rules, checked in the forms", () => {
  afterEach(() => vi.restoreAllMocks());

  it("limits a name's length and refuses one already taken", () => {
    expect(nameError("Snippet", "n".repeat(128), [])).toBeUndefined();
    expect(nameError("Snippet", "é".repeat(128), [])).toBeUndefined();
    expect(nameError("Snippet", "n".repeat(129), [])).toBe("Snippet name must be 128 characters or fewer");
    expect(nameError("Snippet", " logs ", ["logs"])).toBe('A snippet named "logs" already exists');
    expect(nameError("Connection", "web", ["db", " web "])).toBe("A connection named 'web' already exists");
    expect(nameError("Connection", "Web", ["web"])).toBeUndefined();
  });

  it("checks a script's interpreter", () => {
    expect(interpreterError("posix", "")).toBeUndefined();
    expect(interpreterError("posix", "python3 -u")).toBeUndefined();
    expect(interpreterError("posix", "x".repeat(257))).toBe("Interpreter must be 256 characters or fewer");
    expect(interpreterError("posix", "sh\n-x")).toBe("Interpreter must be a single line");
    expect(interpreterError("windows", "")).toBeUndefined();
    expect(interpreterError("windows", "C:\\Tools\\pwsh.exe")).toBeUndefined();
    expect(interpreterError("windows", "C:\\Program Files\\PowerShell\\7\\pwsh.exe")).toBe(
      "PowerShell must be a program name or a path without spaces",
    );
  });

  it("counts a size in bytes", () => {
    expect(sizeError("Command", "x".repeat(64 * 1024), 64)).toBeUndefined();
    expect(sizeError("Command", "x".repeat(64 * 1024 + 1), 64)).toBe("Command must be 64 KiB or smaller");
    expect(sizeError("Code", "é".repeat(128 * 1024 + 1), 256)).toBe("Code must be 256 KiB or smaller");
  });

  it("knows a proxy command's tokens", () => {
    for (const ok of ["", "  ", "nc %h %p", "ssh -W %h:%p %r@gw", "printf 100%% %h"]) {
      expect(proxyCommandError(ok)).toBeUndefined();
    }
    expect(proxyCommandError("nc %h %x")).toBe(
      "Unknown token %x in proxy command (use %h, %p, %r or %%)",
    );
    expect(proxyCommandError("nc %h %p %")).toBe("Proxy command ends with a lone %");
    expect(proxyCommandError("nc %%%")).toBe("Proxy command ends with a lone %");
  });

  // jsdom's own user agent names the machine the tests run on.
  const on = (userAgent: string) =>
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue(userAgent);

  it("takes a local path from the home folder or in full", () => {
    on("Mozilla/5.0 (X11; Linux x86_64)");
    // A backslash is part of a name here, as in the last two.
    for (const ok of ["~", "~/x", "/tmp/a.txt", "/a/./b", "/tmp/a\\..\\b", "/tmp/..\\x"]) {
      expect(localPathError(ok)).toBeUndefined();
    }
    for (const bad of ["x", "./x", "../x", "/a/../b", "~/../x", "~other/x", " /tmp/a"]) {
      expect(localPathError(bad)).toBe(`${bad} is not a full path`);
    }
  });

  it("takes a config file to import from the home folder or in full", () => {
    on("Mozilla/5.0 (X11; Linux x86_64)");
    for (const ok of ["", "  ", "~/.ssh/config", "/etc/ssh/ssh_config", " /work/config "]) {
      expect(configPathError(ok)).toBeUndefined();
    }
    for (const bad of ["config", "./config", "~", "~bob/.ssh/config", "C:\\Users\\me\\config"]) {
      expect(configPathError(bad)).toBe("Enter an absolute path, or one that starts with ~/");
    }
    on("Mozilla/5.0 (Windows NT 10.0; Win64; x64)");
    expect(configPathError("C:\\Users\\me\\.ssh\\config")).toBeUndefined();
    expect(configPathError("/etc/ssh/ssh_config")).toBeDefined();
  });

  it("reads a full path as Windows does there", () => {
    on("Mozilla/5.0 (Windows NT 10.0; Win64; x64)");
    for (const ok of ["C:\\Users\\me\\a.txt", "C:/Users/me", "\\\\nas\\share\\a", "//nas/share/a", "~/a"]) {
      expect(localPathError(ok)).toBeUndefined();
    }
    for (const bad of ["a.txt", "C:a.txt", "/tmp/a", "C:\\a\\..\\b"]) {
      expect(localPathError(bad)).toBe(`${bad} is not a full path`);
    }
  });
});
