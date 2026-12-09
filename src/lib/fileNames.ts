/**
 * What the Files view checks before it sends a name or a mode: the backend's
 * own checks (`validate_name`, `is_safe_windows_name` in `commands/sftp.rs`),
 * so the error shows under the field instead of coming back from the server.
 */
import { detectPlatform } from "./platform";
import { parseMode } from "./sftp";

/** Which side of the Files view a name is for: Windows rules apply only to this computer. */
type Side = "local" | "remote";

/**
 * The name typed, as typed: spaces at its ends are part of it. The same checks
 * as the backend's `validate_name`, plus no blank name, and on this computer
 * under Windows `is_safe_windows_name`.
 */
export function requireName(name: string, side: Side): string {
  if (!name.trim()) throw new Error("Name is required");
  if (name === "." || name === "..") throw new Error(`"${name}" is not a valid name`);
  if (new TextEncoder().encode(name).length > 255) {
    throw new Error("A name must be 255 bytes or shorter");
  }
  // Rust's `char::is_control`: U+0000-001F and U+007F-009F.
  const control = (n: number) => n < 0x20 || (n >= 0x7f && n <= 0x9f);
  if ([...name].some((c) => c === "/" || control(c.codePointAt(0) ?? 0))) {
    throw new Error("A name cannot contain / or control characters");
  }
  if (side === "local" && detectPlatform() === "windows" && !safeWindowsName(name)) {
    throw new Error(`"${name}" is not a valid name on this system`);
  }
  return name;
}

/** `is_safe_windows_name`: what Windows cannot store or would read as a device or a stream. */
function safeWindowsName(name: string): boolean {
  const stem = name.split(".")[0];
  return (
    !/[\\:*?"<>|]/.test(name) &&
    !/[. ]$/.test(name) &&
    !/^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/i.test(stem)
  );
}

export function requireMode(text: string): number {
  const mode = parseMode(text);
  if (mode === null) throw new Error("Enter 3 or 4 octal digits, like 644 or 0755");
  return mode;
}
