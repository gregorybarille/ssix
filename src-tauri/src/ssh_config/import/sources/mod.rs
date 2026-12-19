//! The clients an import reads besides an SSH config. Each source turns its
//! file, folder or registry key into `Session`s and nothing more: see
//! `super::session` for what happens to them.
//!
//! Every input is untrusted: files are read up to a size limit, a folder up to
//! a number of files and a depth, text is decoded without failing, and no
//! parser indexes past what it checked. Names, hosts, ports and folders are
//! checked again by the plan, as every saved connection is.

use std::fs;
use std::path::{Path, PathBuf};

use super::session::SessionFile;
use super::{config_path, ImportRequest, ImportSource};
use crate::ssh_config::{display_path, Source};

pub(crate) mod ini;
pub(crate) mod mobaxterm;
pub(crate) mod mremoteng;
pub(crate) mod putty;
pub(crate) mod regfile;
pub(crate) mod remmina;
pub(crate) mod securecrt;
pub(crate) mod tabby;
pub(crate) mod winscp;
pub(crate) mod xshell;

/// What one import reads in all, files of a folder included.
pub(crate) const MAX_BYTES: u64 = 16 * 1024 * 1024;
/// Files one import of a folder reads.
pub(crate) const MAX_FILES: usize = 5000;
/// Folders below the one picked, as deep as SSIX folders go.
const MAX_DEPTH: usize = 10;

/// Reads files for a source, and keeps the list and the byte budget.
pub(crate) struct Reader<'a> {
    pub(crate) home: &'a Path,
    pub(crate) files: Vec<String>,
    bytes_left: u64,
}

impl<'a> Reader<'a> {
    pub(crate) fn new(home: &'a Path) -> Self {
        Self {
            home,
            files: Vec::new(),
            bytes_left: MAX_BYTES,
        }
    }

    pub(crate) fn shown(&self, path: &Path) -> String {
        display_path(path, self.home)
    }

    /// The bytes of `path`, within what is left of the budget.
    pub(crate) fn bytes(&mut self, path: &Path) -> Result<Vec<u8>, String> {
        let shown = self.shown(path);
        let meta = fs::metadata(path).map_err(|e| match e.kind() {
            std::io::ErrorKind::NotFound => format!("{shown} does not exist"),
            _ => format!("{shown} could not be read: {e}"),
        })?;
        if !meta.is_file() {
            return Err(format!("{shown} is not a file"));
        }
        if self.files.len() >= MAX_FILES {
            return Err(format!(
                "{shown} was not read: an import reads at most {MAX_FILES} files"
            ));
        }
        let too_big = || {
            format!(
                "{shown} was not read: an import reads at most {} MiB",
                MAX_BYTES / 1024 / 1024
            )
        };
        if meta.len() > self.bytes_left {
            return Err(too_big());
        }
        // The file may grow after the check: read no more than the budget.
        use std::io::Read;
        let mut bytes = Vec::new();
        fs::File::open(path)
            .and_then(|file| file.take(self.bytes_left + 1).read_to_end(&mut bytes))
            .map_err(|e| format!("{shown} could not be read: {e}"))?;
        if bytes.len() as u64 > self.bytes_left {
            return Err(too_big());
        }
        self.bytes_left -= bytes.len() as u64;
        self.files.push(shown);
        Ok(bytes)
    }

    /// The text of `path`, whatever its encoding (see [`decode`]).
    pub(crate) fn text(&mut self, path: &Path) -> Result<String, String> {
        self.bytes(path).map(|bytes| decode(&bytes))
    }

    /// The files under `dir` whose name ends with `extension` (any, if empty),
    /// with the folders between, in name order. Symbolic links are passed
    /// over, so a loop cannot be followed.
    pub(crate) fn walk(
        &self,
        dir: &Path,
        extension: &str,
        file: &mut SessionFile,
    ) -> Result<Vec<(PathBuf, Vec<String>)>, String> {
        let shown = self.shown(dir);
        if !dir.is_dir() {
            return Err(format!("{shown} is not a folder"));
        }
        let mut found = Vec::new();
        let mut stack = vec![(dir.to_path_buf(), Vec::<String>::new())];
        let mut visited = 0usize;
        while let Some((folder, parts)) = stack.pop() {
            let Ok(entries) = fs::read_dir(&folder) else {
                file.notice(
                    "This folder could not be read",
                    &place(&self.shown(&folder)),
                );
                continue;
            };
            // Listed no further than the walk can visit: past it, no name
            // order is kept, and the notice below says the folder was cut.
            let left = (MAX_FILES * 4 + 1).saturating_sub(visited);
            let mut entries: Vec<_> = entries.flatten().take(left).collect();
            entries.sort_by_key(|entry| entry.file_name());
            let mut folders = Vec::new();
            for entry in entries {
                visited += 1;
                if visited > MAX_FILES * 4 || found.len() >= MAX_FILES {
                    file.notice(
                        format!(
                            "The folder holds too many files: only the first {MAX_FILES} were read"
                        ),
                        &place(&shown),
                    );
                    return Ok(found);
                }
                let Ok(kind) = entry.file_type() else {
                    continue;
                };
                let name = entry.file_name().to_string_lossy().into_owned();
                // Hidden files (.DS_Store, editor backups) are never sessions.
                if name.starts_with('.') {
                    continue;
                }
                if kind.is_dir() {
                    if parts.len() >= MAX_DEPTH {
                        file.notice(
                            format!("Folders deeper than {MAX_DEPTH} levels were not read"),
                            &place(&self.shown(&entry.path())),
                        );
                        continue;
                    }
                    let mut inner = parts.clone();
                    inner.push(name);
                    folders.push((entry.path(), inner));
                } else if kind.is_file()
                    && name
                        .to_ascii_lowercase()
                        .ends_with(&extension.to_ascii_lowercase())
                {
                    found.push((entry.path(), parts.clone()));
                }
            }
            // Popped in name order.
            stack.extend(folders.into_iter().rev());
        }
        Ok(found)
    }
}

/// Line numbers of positions in a text, counted as a reader moves forward.
pub(crate) struct LineCounter<'a> {
    text: &'a [u8],
    counted: usize,
    line: usize,
}

impl<'a> LineCounter<'a> {
    pub(crate) fn new(text: &'a str) -> Self {
        Self {
            text: text.as_bytes(),
            counted: 0,
            line: 1,
        }
    }

    /// The line `position` is on; positions come in increasing order.
    pub(crate) fn at(&mut self, position: usize) -> usize {
        let end = position.min(self.text.len());
        if end > self.counted {
            self.line += self.text[self.counted..end]
                .iter()
                .filter(|&&b| b == b'\n')
                .count();
            self.counted = end;
        }
        self.line
    }
}

/// A place with no line: a file, a registry key, a YAML entry.
pub(crate) fn place(file: &str) -> Source {
    Source {
        file: file.to_string(),
        line: 0,
    }
}

/// Windows-1252 for 0x80 to 0x9F, where it differs from Latin-1 (U+FFFD for
/// the five bytes it leaves undefined).
const CP1252_HIGH: [char; 32] = [
    '€', '\u{FFFD}', '‚', 'ƒ', '„', '…', '†', '‡', 'ˆ', '‰', 'Š', '‹', 'Œ', '\u{FFFD}', 'Ž',
    '\u{FFFD}', '\u{FFFD}', '‘', '’', '“', '”', '•', '–', '—', '˜', '™', 'š', '›', 'œ', '\u{FFFD}',
    'ž', 'Ÿ',
];

/// Text from bytes in the encodings Windows programs write: UTF-16 with its
/// byte order mark (regedit, Xshell), UTF-8 with or without one, and otherwise
/// the ANSI code page, read as Windows-1252, which is what MobaXterm writes
/// (see `mobaxterm.rs`). Never fails: what cannot be decoded becomes U+FFFD,
/// and the checks then refuse the value it is in.
pub(crate) fn decode(bytes: &[u8]) -> String {
    let utf16 = |rest: &[u8], little: bool| {
        let units = rest.as_chunks::<2>().0.iter().map(|&pair| {
            if little {
                u16::from_le_bytes(pair)
            } else {
                u16::from_be_bytes(pair)
            }
        });
        char::decode_utf16(units)
            .map(|c| c.unwrap_or(char::REPLACEMENT_CHARACTER))
            .collect()
    };
    match bytes {
        [0xFF, 0xFE, rest @ ..] => utf16(rest, true),
        [0xFE, 0xFF, rest @ ..] => utf16(rest, false),
        [0xEF, 0xBB, 0xBF, rest @ ..] => String::from_utf8_lossy(rest).into_owned(),
        // UTF-16LE without its mark: ASCII text then has every other byte 0.
        [first, 0, ..] if *first != 0 && bytes.len().is_multiple_of(2) => utf16(bytes, true),
        _ => match std::str::from_utf8(bytes) {
            Ok(text) => text.to_string(),
            Err(_) => bytes
                .iter()
                .map(|&b| match b {
                    0x80..=0x9F => CP1252_HIGH[usize::from(b - 0x80)],
                    _ => char::from(b),
                })
                .collect(),
        },
    }
}

/// `%XX` escapes decoded, as PuTTY, KiTTY and WinSCP write session names. A
/// `%` not followed by two hex digits stays as it is. The bytes are then text
/// as [`decode`] reads it: WinSCP marks UTF-8 with a BOM, PuTTY writes ANSI.
pub(crate) fn percent_decode(text: &str) -> String {
    let bytes = text.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        let hex = |b: u8| (b as char).to_digit(16);
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let (Some(high), Some(low)) = (hex(bytes[i + 1]), hex(bytes[i + 2])) {
                out.push((high * 16 + low) as u8);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    decode(&out)
}

/// A port as these clients store it: decimal digits, 1 to 65535.
pub(crate) fn port(text: &str) -> Result<u16, String> {
    crate::ssh_config::parse_port(text.trim())
}

/// A folder path from its parts, `None` at the top.
pub(crate) fn folder_of(parts: &[String]) -> Option<String> {
    let parts: Vec<&str> = parts
        .iter()
        .map(|part| part.trim())
        .filter(|part| !part.is_empty())
        .collect();
    (!parts.is_empty()).then(|| parts.join("/"))
}

/// Where each source usually keeps its sessions, on this computer.
fn usual_places(source: ImportSource, home: &Path) -> Vec<PathBuf> {
    let appdata = std::env::var_os("APPDATA").map(PathBuf::from);
    let in_appdata = |rest: &str| appdata.iter().map(|dir| dir.join(rest)).collect::<Vec<_>>();
    match source {
        ImportSource::SshConfig => vec![home.join(".ssh").join("config")],
        ImportSource::Mobaxterm => {
            let mut places = in_appdata("MobaXterm\\MobaXterm.ini");
            places.push(
                home.join("Documents")
                    .join("MobaXterm")
                    .join("MobaXterm.ini"),
            );
            places
        }
        ImportSource::Mremoteng => in_appdata("mRemoteNG\\confCons.xml"),
        // On Windows the registry, which `default_path` names first.
        // unix/storage.c: ~/.config/putty when it exists, else ~/.putty.
        ImportSource::Putty => vec![
            home.join(".config/putty/sessions"),
            home.join(".putty/sessions"),
        ],
        ImportSource::Kitty => vec![],
        ImportSource::Winscp => in_appdata("WinSCP.ini"),
        ImportSource::Securecrt => {
            let mut places = in_appdata("VanDyke\\Config\\Sessions");
            places.push(home.join("Library/Application Support/VanDyke/SecureCRT/Config/Sessions"));
            places.push(home.join(".vandyke/SecureCRT/Config/Sessions"));
            places
        }
        ImportSource::Remmina => vec![
            home.join(".local/share/remmina"),
            home.join(".var/app/org.remmina.Remmina/data/remmina"),
            home.join(".remmina"),
        ],
        ImportSource::Tabby => {
            let mut places = in_appdata("tabby\\config.yaml");
            places.push(home.join("Library/Application Support/tabby/config.yaml"));
            places.push(home.join(".config/tabby/config.yaml"));
            places
        }
        ImportSource::Xshell => ["8", "7", "6"]
            .iter()
            .map(|version| {
                home.join("Documents")
                    .join("NetSarang Computer")
                    .join(version)
                    .join("Xshell")
                    .join("Sessions")
            })
            .collect(),
    }
}

/// The usual place of `source`'s sessions when it exists here, as the path
/// box shows it. `None` when there is none: the user picks the file.
pub(crate) fn default_path(source: ImportSource, home: &Path) -> Option<String> {
    if source == ImportSource::SshConfig {
        // Offered even when missing, as before: the preview says so.
        return Some(super::DEFAULT_CONFIG_PATH.to_string());
    }
    // A `WinSCP.ini` is what WinSCP itself reads when there is one.
    usual_places(source, home)
        .into_iter()
        .find(|path| path.exists())
        .map(|path| display_path(&path, home))
        .or_else(|| registry::usual_key(source).map(str::to_string))
}

/// Read the sessions of `request`, and how to name what was read.
pub(crate) fn read(request: &ImportRequest, home: &Path) -> Result<(SessionFile, String), String> {
    let source = request.source;
    let raw = match request.path.map(str::trim).filter(|path| !path.is_empty()) {
        Some(path) => path.to_string(),
        None => default_path(source, home)
            .ok_or_else(|| "Choose the file or folder to read".to_string())?,
    };
    if let Some(file) = registry::read(source, &raw)? {
        return Ok((file, raw));
    }
    let path = config_path(Some(&raw), home)?;
    let shown = display_path(&path, home);
    let mut reader = Reader::new(home);
    let mut file = match source {
        ImportSource::SshConfig => return Err("An SSH config is not read here".to_string()),
        ImportSource::Mobaxterm => mobaxterm::read(&mut reader, &path),
        ImportSource::Mremoteng => mremoteng::read(&mut reader, &path, request.import_passwords),
        ImportSource::Putty | ImportSource::Kitty => putty::read(&mut reader, &path),
        ImportSource::Winscp => winscp::read(&mut reader, &path),
        ImportSource::Securecrt => securecrt::read(&mut reader, &path),
        ImportSource::Remmina => remmina::read(&mut reader, &path),
        ImportSource::Tabby => tabby::read(&mut reader, &path),
        ImportSource::Xshell => xshell::read(&mut reader, &path),
    }?;
    file.files = reader.files;
    Ok((file, shown))
}

/// The Windows registry, where PuTTY, KiTTY and WinSCP keep their sessions
/// unless told otherwise. Elsewhere there is none: their `.reg` exports are
/// read instead.
mod registry {
    use super::*;

    const PUTTY: &str = r"HKCU\Software\SimonTatham\PuTTY\Sessions";
    const KITTY: &str = r"HKCU\Software\9bis.com\KiTTY\Sessions";
    const WINSCP: &str = r"HKCU\Software\Martin Prikryl\WinSCP 2\Sessions";

    fn key_of(source: ImportSource) -> Option<&'static str> {
        match source {
            ImportSource::Putty => Some(PUTTY),
            ImportSource::Kitty => Some(KITTY),
            ImportSource::Winscp => Some(WINSCP),
            _ => None,
        }
    }

    /// The source's key, when this computer has it.
    pub(super) fn usual_key(source: ImportSource) -> Option<&'static str> {
        let key = key_of(source)?;
        sessions(key)
            .ok()
            .filter(|found| !found.is_empty())
            .map(|_| key)
    }

    /// The sessions under the registry key `raw` names (`HKCU\…` or
    /// `HKEY_CURRENT_USER\…`), or `None` when `raw` is no key: it is then a
    /// path. `importPathError` in `src/lib/importSources.ts` says the same.
    pub(super) fn read(source: ImportSource, raw: &str) -> Result<Option<SessionFile>, String> {
        let upper = raw.to_ascii_uppercase();
        let Some(rest) = upper
            .strip_prefix(r"HKCU\")
            .or_else(|| upper.strip_prefix(r"HKEY_CURRENT_USER\"))
        else {
            return Ok(None);
        };
        let Some(key) = key_of(source) else {
            return Err(
                "SSIX reads nothing from the registry for this program: choose its file"
                    .to_string(),
            );
        };
        if !key[r"HKCU\".len()..].eq_ignore_ascii_case(rest) {
            return Err(format!(
                "SSIX reads only {key} from the registry for this program"
            ));
        }
        let sessions = sessions(key)?;
        let mut file = SessionFile {
            files: vec![key.to_string()],
            ..SessionFile::default()
        };
        match source {
            ImportSource::Winscp => super::winscp::from_keys(sessions, key, &mut file),
            _ => super::putty::from_keys(sessions, key, &mut file),
        }
        Ok(Some(file))
    }

    /// Every subkey of `key` with its values, as a `.reg` export lists them.
    #[cfg(windows)]
    fn sessions(key: &str) -> Result<Vec<super::regfile::RegKey>, String> {
        use winreg::enums::{RegType, HKEY_CURRENT_USER};
        use winreg::RegKey;
        let path = &key[r"HKCU\".len()..];
        let root = RegKey::predef(HKEY_CURRENT_USER)
            .open_subkey(path)
            .map_err(|e| format!("{key} could not be read: {e}"))?;
        let mut keys = Vec::new();
        for name in root.enum_keys().flatten().take(super::MAX_FILES) {
            let Ok(sub) = root.open_subkey(&name) else {
                continue;
            };
            let mut values = Vec::new();
            for (value_name, value) in sub.enum_values().flatten() {
                let value = match value.vtype {
                    RegType::REG_DWORD => sub
                        .get_value::<u32, _>(&value_name)
                        .map(super::regfile::RegValue::Dword),
                    RegType::REG_SZ | RegType::REG_EXPAND_SZ => sub
                        .get_value::<String, _>(&value_name)
                        .map(super::regfile::RegValue::Text),
                    _ => continue,
                };
                if let Ok(value) = value {
                    values.push((value_name, value));
                }
            }
            keys.push(super::regfile::RegKey {
                path: format!(r"{key}\{name}"),
                name,
                line: 0,
                values,
            });
        }
        Ok(keys)
    }

    #[cfg(not(windows))]
    fn sessions(key: &str) -> Result<Vec<super::regfile::RegKey>, String> {
        Err(format!(
            "{key} is in the Windows registry: on this computer, export it with regedit and choose the .reg file"
        ))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_registry_key_is_read_in_either_spelling_and_another_is_named() {
        let putty = r"HKCU\Software\SimonTatham\PuTTY\Sessions";
        let long = r"hkey_current_user\Software\SimonTatham\PuTTY\Sessions";
        let read = |source, raw| registry::read(source, raw).map(|file| file.is_some());
        // Read as the key, never as a path (off Windows: no registry to read).
        if cfg!(windows) {
            assert_eq!(
                read(ImportSource::Putty, long),
                read(ImportSource::Putty, putty)
            );
        } else {
            assert!(read(ImportSource::Putty, long)
                .unwrap_err()
                .contains("is in the Windows registry"));
        }
        let kitty = r"HKEY_CURRENT_USER\Software\9bis.com\KiTTY\Sessions";
        assert_eq!(
            read(ImportSource::Putty, kitty).unwrap_err(),
            format!("SSIX reads only {putty} from the registry for this program")
        );
        assert_eq!(
            read(ImportSource::Mremoteng, r"HKCU\Software\mRemoteNG").unwrap_err(),
            "SSIX reads nothing from the registry for this program: choose its file"
        );
        assert_eq!(read(ImportSource::Putty, "/home/me/putty.reg"), Ok(false));
    }

    #[test]
    fn text_in_any_windows_encoding_is_decoded_without_failing() {
        let utf16: Vec<u8> = [0xFF, 0xFE]
            .into_iter()
            .chain("Hé=1".encode_utf16().flat_map(u16::to_le_bytes))
            .collect();
        assert_eq!(decode(&utf16), "Hé=1");
        let bare: Vec<u8> = "ab".encode_utf16().flat_map(u16::to_le_bytes).collect();
        assert_eq!(decode(&bare), "ab");
        assert_eq!(decode(&[0xEF, 0xBB, 0xBF, b'a']), "a");
        assert_eq!(decode(b"caf\xe9 \x80"), "café €");
        // An odd UTF-16 tail and a lone surrogate never panic.
        assert_eq!(decode(&[0xFF, 0xFE, 0x00, 0xD8, 0x41]), "\u{FFFD}");
    }

    #[test]
    fn percent_escapes_are_decoded_and_a_broken_one_is_kept() {
        assert_eq!(percent_decode("My%20Server%2Fa"), "My Server/a");
        assert_eq!(percent_decode("100%"), "100%");
        assert_eq!(percent_decode("%zz%4"), "%zz%4");
    }

    #[test]
    fn a_folder_walk_stops_at_its_limits_and_passes_links_over() {
        let home = crate::ssh_config::test_support::TempHome::new();
        home.write("s/a.ini", "");
        home.write("s/sub/b.ini", "");
        home.write("s/sub/c.txt", "");
        let reader = Reader::new(&home.0);
        let mut file = SessionFile::default();
        let found = reader.walk(&home.0.join("s"), ".ini", &mut file).unwrap();
        let names: Vec<_> = found
            .iter()
            .map(|(path, parts)| {
                (
                    path.file_name().unwrap().to_string_lossy().into_owned(),
                    parts.clone(),
                )
            })
            .collect();
        assert_eq!(
            names,
            vec![
                ("a.ini".to_string(), vec![]),
                ("b.ini".to_string(), vec!["sub".to_string()])
            ]
        );
        assert!(reader.walk(&home.0.join("s/a.ini"), "", &mut file).is_err());
    }

    #[test]
    fn a_file_over_the_budget_is_refused() {
        let home = crate::ssh_config::test_support::TempHome::new();
        let path = home.write("big", "0123456789");
        let mut reader = Reader::new(&home.0);
        reader.bytes_left = 5;
        assert!(reader.bytes(&path).unwrap_err().contains("at most"));
    }
}
