import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import { settingErrors } from "@/lib/settingsValidation";

// The cases of `validate_git_remote_*`, `validate_git_branch_*` and
// `validate_session_log_dir` in the Rust tests, so the two sides agree.
const onPlatform = (userAgent: string) =>
  vi.spyOn(navigator, "userAgent", "get").mockReturnValue(userAgent);

describe("settingErrors", () => {
  // jsdom's own user agent names "darwin", which reads as Windows.
  beforeEach(() => onPlatform("Macintosh"));
  afterEach(() => vi.restoreAllMocks());

  it("accepts what the backend accepts", () => {
    for (const git_sync_remote of [
      "origin",
      "git@github.com:me/cfg.git",
      "https://github.com/me/cfg.git",
      "/Users/Greg B/sync.git",
    ]) {
      expect(settingErrors({ git_sync_remote })).toEqual({});
    }
    for (const git_sync_branch of ["main", "feature/x-1", "release-2.0", "user@host", undefined, "  "]) {
      expect(settingErrors({ git_sync_branch })).toEqual({});
    }
    for (const session_log_dir of ["/var/log/ssix", undefined, "  "]) {
      expect(settingErrors({ session_log_dir })).toEqual({});
    }
  });

  it("refuses what the backend refuses, in its words", () => {
    expect(settingErrors({ git_sync_remote: "   " }).git_sync_remote).toBe("Git remote is required.");
    expect(settingErrors({ git_sync_remote: "--upload-pack=x" }).git_sync_remote).toBe(
      "Git remote must not start with '-'.",
    );
    expect(settingErrors({ git_sync_remote: "a\tb" }).git_sync_remote).toMatch(/control characters/);
    for (const git_sync_branch of ["-x", "a..b", "x.lock", "x/", "x.", "a b", "a~1", "a:b", "a\\b"]) {
      expect(settingErrors({ git_sync_branch }).git_sync_branch, git_sync_branch).toBeDefined();
    }
    expect(settingErrors({ session_log_dir: "logs" }).session_log_dir).toBe(
      "The session log folder must be an absolute path",
    );
  });

  it("takes a Windows path as absolute only on Windows, as Rust does", () => {
    expect(settingErrors({ session_log_dir: "C:\\logs" }).session_log_dir).toBeDefined();
    onPlatform("Windows NT 10.0");
    expect(settingErrors({ session_log_dir: "C:\\logs" })).toEqual({});
    expect(settingErrors({ session_log_dir: "\\\\server\\share" })).toEqual({});
    expect(settingErrors({ session_log_dir: "\\logs" }).session_log_dir).toBeDefined();
  });

  it("checks only the keys it is given", () => {
    expect(settingErrors({ theme: "light" })).toEqual({});
  });
});
