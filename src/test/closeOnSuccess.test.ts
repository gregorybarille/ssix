import { describe, expect, it, vi } from "vitest";
import { canCloseOnSuccess } from "@/services/run";

vi.mock("@/lib/tauri", () => ({ invoke: vi.fn() }));

describe("canCloseOnSuccess", () => {
  it.each([
    ["df -h", true],
    ["echo a#b", true],
    ["df -h # disks", false],
    ["df -h\t# disks", false],
    ["# only a comment", false],
    ["ls;# note", false],
    ["ls&&#x", false],
    ["df -h &", false],
    ["a\nb", false],
  ])("%j: %s", (command, can) => {
    expect(canCloseOnSuccess(command, "posix")).toBe(can);
  });
  it("never in PowerShell", () => {
    expect(canCloseOnSuccess("Get-Date", "windows")).toBe(false);
  });
});
