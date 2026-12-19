// The programs an import reads, in the order the panel offers them, with what
// to pick for each and where it keeps its sessions. The backend reads them in
// `src-tauri/src/ssh_config/import/sources/`.

import { trimLikeRust } from "@/lib/host";
import { configPathError } from "@/lib/formRules";
import { detectPlatform } from "@/lib/platform";
import type { ImportSource } from "@/types";

export type PickKind = "file" | "folder";

export interface ImportSourceInfo {
  label: string;
  /** What the Browse buttons pick, a file, a folder or either. */
  pick: PickKind[];
  /** Where the program keeps its sessions, behind the path field's `?`. */
  where: string;
  /** The registry key read on Windows, typed in the path field as it is. */
  registryKey?: string;
}

export const IMPORT_SOURCES: Record<ImportSource, ImportSourceInfo> = {
  ssh_config: {
    label: "OpenSSH config",
    pick: ["file"],
    where: "~/.ssh/config, or any OpenSSH client config file.",
  },
  mobaxterm: {
    label: "MobaXterm",
    pick: ["file"],
    where:
      "MobaXterm.ini, in %APPDATA%\\MobaXterm or Documents\\MobaXterm, or beside MobaXterm.exe for the portable edition. A .mxtsessions file exported from MobaXterm works too.",
  },
  mremoteng: {
    label: "mRemoteNG",
    pick: ["file"],
    where: "confCons.xml, in %APPDATA%\\mRemoteNG, or any connection file exported from mRemoteNG.",
  },
  putty: {
    label: "PuTTY",
    pick: ["file", "folder"],
    where:
      "On Windows, the registry key below. Elsewhere, a .reg file exported from it with regedit, or the ~/.putty/sessions folder.",
    registryKey: "HKCU\\Software\\SimonTatham\\PuTTY\\Sessions",
  },
  kitty: {
    label: "KiTTY",
    pick: ["file", "folder"],
    where:
      "On Windows, the registry key below. Otherwise a .reg file exported from it, or the Sessions folder of a portable KiTTY.",
    registryKey: "HKCU\\Software\\9bis.com\\KiTTY\\Sessions",
  },
  winscp: {
    label: "WinSCP",
    pick: ["file"],
    where:
      "WinSCP.ini (in %APPDATA% or beside WinSCP.exe), the registry key below on Windows, or a .reg file exported from it.",
    registryKey: "HKCU\\Software\\Martin Prikryl\\WinSCP 2\\Sessions",
  },
  securecrt: {
    label: "SecureCRT",
    pick: ["folder", "file"],
    where:
      "The Sessions folder of SecureCRT's configuration folder (Options, Global Options, Configuration Paths), or an XML file from Tools, Export Settings.",
  },
  remmina: {
    label: "Remmina",
    pick: ["folder", "file"],
    where: "~/.local/share/remmina (or ~/.remmina), or one .remmina file.",
  },
  tabby: {
    label: "Tabby",
    pick: ["file"],
    where:
      "config.yaml, in ~/Library/Application Support/tabby on a Mac, ~/.config/tabby on Linux, %APPDATA%\\tabby on Windows.",
  },
  xshell: {
    label: "Xshell",
    pick: ["folder", "file"],
    where:
      "The Sessions folder, in Documents\\NetSarang Computer\\<version>\\Xshell, or one .xsh file.",
  },
};

export const IMPORT_SOURCE_ORDER = Object.keys(IMPORT_SOURCES) as ImportSource[];

/**
 * Why the path box cannot be read for `source`: `config_path` in
 * `ssh_config/import.rs`, a registry key (`registry::read` in
 * `import/sources/mod.rs`, which takes `HKEY_CURRENT_USER\` for `HKCU\`), and
 * a blank path, which only an SSH config allows (it means `~/.ssh/config`).
 */
export function importPathError(path: string, source: ImportSource): string | undefined {
  const p = trimLikeRust(path);
  const typedKey = /^(HKCU|HKEY_CURRENT_USER)\\/i.exec(p);
  if (typedKey && source !== "ssh_config") {
    const key = IMPORT_SOURCES[source].registryKey;
    if (!key) return "SSIX reads nothing from the registry for this program: choose its file";
    if (`HKCU\\${p.slice(typedKey[0].length)}`.toLowerCase() !== key.toLowerCase()) {
      return `SSIX reads only ${key} from the registry for this program`;
    }
    return detectPlatform() === "windows"
      ? undefined
      : "The registry is read on Windows only: export the key with regedit and choose the .reg file";
  }
  if (p === "" && source !== "ssh_config") return "Choose the file or folder to read";
  return configPathError(p);
}
