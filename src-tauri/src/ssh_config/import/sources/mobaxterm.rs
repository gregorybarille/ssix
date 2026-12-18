//! MobaXterm's sessions, from `MobaXterm.ini` or an exported `.mxtsessions`
//! (the same format).
//!
//! MobaXterm documents no format. What is read here is what these agree on:
//! - Ruzgfpegk's study of MobaXterm 26.3 (G):
//!   https://gist.github.com/Ruzgfpegk/ab597838e4abbe8de30d7224afd062ea/f6089a313266dbcbd70b3649dbc77267a6708438
//!   and his converter, src/Formats/MobaXterm/SSH.php in
//!   https://github.com/Ruzgfpegk/sessionator/tree/d8ccd67d1649808463ae5904f3209b334d24fa7d
//! - Migrate2WinSSHTerm.py lines 469-532:
//!   https://github.com/P-St/Migrate2WinSSHTerm/blob/7e4a5db43c15e8adfda1d874b9bbbda0e8bb6489/Migrate2WinSSHTerm.py
//! - mobaxterm2remmina.py lines 398-482:
//!   https://github.com/xtonousou/mobaxterm_to_remmina/blob/56fce277291f596e96b26833dfef2d1ca9787abe/mobaxterm2remmina.py
//! - mbxprt.py lines 45-90 (gateways):
//!   https://github.com/mrbooshehri/pyxterm/blob/85f4e6625b1bf2d75dd00a63b3bc38c110530c6f/mbxprt.py
//!
//! Sessions sit in `[Bookmarks]`, `[Bookmarks_1]`…, each with `SubRep=` (its
//! folder, `\` between levels) and `ImgNum=`; every other line is
//! `Name=<flags>#<icon>#<fields>#<terminal>#…`. The icon is not the type: the
//! type is the first `%`-separated field, 0 for SSH. SSH's fields (G): 1 host,
//! 2 port, 3 user (`<default>` or blank: asked), 5 X11 (-1 on), 7 command to
//! run after login, 8/9/10 gateway hosts/ports/users and 15 gateway keys (hops joined by
//! `__PIPE__`), 14 private key, 19 proxy type (0 none). Text escapes are
//! `__PTVIRG__` `;`, `__DBLQUO__` `"`, `__PIPE__` `|`, `__PERCENT__` `%` and
//! `__DIEZE__` `#`. The file is Windows-1252 (G; sessionator's Input.php).
//!
//! Passwords are kept encrypted with the user's master password (in the
//! registry for the installed edition): they are never read.

use std::path::Path;

use super::ini;
use super::{folder_of, port, Reader};
use crate::ssh_config::import::session::{not_ssh, Endpoint, Session, SessionFile};
use crate::ssh_config::import::Refusal;
use crate::ssh_config::Source;

/// Session types by the first field (G's table of default icons, P, X).
fn type_name(code: &str) -> &str {
    match code {
        "1" => "Telnet",
        "2" => "Rlogin",
        "3" => "XDMCP",
        "4" => "RDP",
        "5" => "VNC",
        "6" => "FTP",
        "7" => "SFTP",
        "8" => "serial",
        "9" => "file",
        "10" => "shell",
        "11" => "browser",
        "12" => "Mosh",
        "13" => "AWS S3",
        "14" => "WSL",
        _ => "unknown type",
    }
}

/// Folders MobaXterm fills from other programs, not sessions of its own.
const IMPORTED_FOLDERS: [&str; 3] = ["PuTTY sessions", "SCRT sessions", "SuperPuTTY sessions"];

pub(crate) const PASSWORDS_NOTE: &str =
    "MobaXterm keeps passwords encrypted with your master password: they are not imported. Each session signs in with its key, the SSH agent, or asks";

fn unescape(text: &str) -> String {
    text.replace("__PTVIRG__", ";")
        .replace("__DBLQUO__", "\"")
        .replace("__PIPE__", "|")
        .replace("__PERCENT__", "%")
        .replace("__DIEZE__", "#")
        .trim()
        .to_string()
}

/// A path with MobaXterm's placeholders replaced where this computer has them.
fn key_path(raw: &str, home: &Path) -> String {
    let mut path = unescape(raw);
    let profile = home.to_string_lossy();
    path = path.replace("_ProfileDir_", &profile);
    let drive = std::env::var("SystemDrive").unwrap_or_else(|_| "C:".to_string());
    path = path.replace("_CurrentDrive_:", &drive);
    if let Ok(appdata) = std::env::var("APPDATA") {
        path = path.replace("_AppDataDir_", &appdata);
    }
    let documents = home.join("Documents");
    path.replace("_MyDocuments_", &documents.to_string_lossy())
}

fn field(fields: &[&str], index: usize) -> String {
    fields
        .get(index)
        .map(|text| unescape(text))
        .unwrap_or_default()
}

fn user_of(raw: String, notes: &mut Vec<String>) -> Option<String> {
    if raw.is_empty() || raw == "<default>" {
        return None;
    }
    if raw.starts_with('[') && raw.ends_with(']') {
        notes.push(format!(
            "The session signs in with MobaXterm's saved credential {raw}, which is not imported"
        ));
        return None;
    }
    Some(raw)
}

/// One `Name=…` line, as a session or the reason it is not one.
fn session(
    name: &str,
    value: &str,
    folder: Option<String>,
    at: &Source,
    home: &Path,
) -> Result<Session, Refusal> {
    let parts: Vec<&str> = value.split('#').collect();
    let Some(fields) = parts.get(2) else {
        return Err(Refusal::invalid("Not a MobaXterm session line"));
    };
    let fields: Vec<&str> = fields.split('%').collect();
    let kind = fields.first().map(|text| text.trim()).unwrap_or_default();
    if kind != "0" {
        return Err(not_ssh(type_name(kind)));
    }
    let mut notes = Vec::new();
    let port_text = field(&fields, 2);
    let server_port = if port_text.is_empty() {
        None
    } else {
        Some(port(&port_text).map_err(Refusal::invalid)?)
    };
    let user = user_of(field(&fields, 3), &mut notes);
    if field(&fields, 5) == "-1" {
        notes.push("X11 forwarding is not imported: SSIX has none".to_string());
    }
    let proxy = field(&fields, 19);
    if !proxy.is_empty() && proxy != "0" {
        let kind = match proxy.as_str() {
            "1" => "SOCKS4",
            "2" => "SOCKS5",
            "3" => "HTTP",
            "4" => "Telnet",
            "5" => "local command",
            _ => "SSH",
        };
        return Err(Refusal::unsupported(format!(
            "It goes through a {kind} proxy, which SSIX does not import"
        )));
    }

    let gateways = field(&fields, 8);
    let jump = if gateways.is_empty() {
        None
    } else {
        let hops = gateways.split('|').count();
        if hops > 1 {
            return Err(Refusal::unsupported(format!(
                "It goes through {hops} SSH gateways: SSIX connects through one jump host"
            )));
        }
        let gateway_port = field(&fields, 9);
        let gateway_key = field(&fields, 15);
        Some(Endpoint {
            host: gateways,
            port: if gateway_port.is_empty() {
                None
            } else {
                Some(
                    port(&gateway_port)
                        .map_err(|why| Refusal::invalid(format!("SSH gateway: {why}")))?,
                )
            },
            user: user_of(field(&fields, 10), &mut Vec::new()),
            key_path: (!gateway_key.is_empty()).then(|| key_path(&gateway_key, home)),
        })
    };
    let key = fields
        .get(14)
        .map(|raw| key_path(raw, home))
        .filter(|path| !path.is_empty());
    let command = field(&fields, 7);
    Ok(Session {
        name: unescape(name),
        source: at.clone(),
        server: Endpoint {
            host: field(&fields, 1),
            port: server_port,
            user,
            key_path: key,
        },
        jump,
        folder,
        login_command: (!command.is_empty()).then_some(command),
        notes,
        ..Session::default()
    })
}

pub(crate) fn read(reader: &mut Reader, path: &Path) -> Result<SessionFile, String> {
    let text = reader.text(path)?;
    let shown = reader.shown(path);
    let mut file = SessionFile::default();
    let mut any = false;
    for section in ini::parse(&text) {
        let is_bookmarks = section.name.eq_ignore_ascii_case("Bookmarks")
            || section
                .name
                .get(..10)
                .is_some_and(|start| start.eq_ignore_ascii_case("Bookmarks_"));
        if !is_bookmarks {
            continue;
        }
        let sub_rep = section.get("SubRep").unwrap_or_default();
        let at = |line| Source {
            file: shown.clone(),
            line,
        };
        if IMPORTED_FOLDERS.contains(&sub_rep) {
            file.notice(
                format!("The folder {sub_rep} lists another program's sessions: import them from that program"),
                &at(section.line),
            );
            continue;
        }
        let parts: Vec<String> = sub_rep.split('\\').map(unescape).collect();
        let folder = folder_of(&parts);
        for line in &section.unreadable {
            file.notice("This line is not a session: it was passed over", &at(*line));
        }
        for entry in &section.entries {
            if entry.key.eq_ignore_ascii_case("SubRep") || entry.key.eq_ignore_ascii_case("ImgNum")
            {
                continue;
            }
            any = true;
            let at = at(entry.line);
            match session(&entry.key, &entry.value, folder.clone(), &at, reader.home) {
                Ok(session) => file.sessions.push(Ok(session)),
                Err(refusal) => file.skip(&unescape(&entry.key), &at, refusal),
            }
        }
    }
    if any {
        file.notice(PASSWORDS_NOTE, &super::place(&shown));
    }
    Ok(file)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ssh_config::import::ImportSkipCategory;
    use crate::ssh_config::test_support::TempHome;

    /// Windows-1252, as MobaXterm writes it: `café` holds the byte 0xE9.
    pub(crate) const FIXTURE: &[u8] =
        include_bytes!("../../../../tests/fixtures/import/MobaXterm.ini");

    fn read_fixture() -> SessionFile {
        let home = TempHome::new();
        let path = home.0.join("MobaXterm.ini");
        std::fs::write(&path, FIXTURE).unwrap();
        let mut reader = Reader::new(&home.0);
        read(&mut reader, &path).unwrap()
    }

    fn found<'a>(file: &'a SessionFile, name: &str) -> &'a Session {
        file.sessions
            .iter()
            .flatten()
            .find(|s| s.name == name)
            .unwrap_or_else(|| panic!("no session {name}"))
    }

    #[test]
    fn ssh_sessions_with_folders_keys_and_gateways_are_read() {
        let file = read_fixture();
        let web = found(&file, "web");
        assert_eq!(web.server.host, "web.example.com");
        assert_eq!(web.server.port, Some(2222));
        assert_eq!(web.server.user.as_deref(), Some("deploy"));
        assert_eq!(web.folder.as_deref(), Some("Prod/EU"));
        assert!(web.server.key_path.as_deref().unwrap().ends_with("id_web"));
        assert!(web.notes.iter().any(|n| n.contains("X11")));

        let db = found(&file, "db; main");
        assert_eq!(db.folder, None);
        let jump = db.jump.as_ref().unwrap();
        assert_eq!(jump.host, "bastion.example.com");
        assert_eq!(jump.port, Some(22));
        assert_eq!(jump.user.as_deref(), Some("ops"));

        assert_eq!(db.login_command.as_deref(), Some("uptime"));
        found(&file, "café");

        let asks = found(&file, "asks");
        assert_eq!(asks.server.user, None);
        assert_eq!(asks.server.port, None);
    }

    #[test]
    fn other_types_bad_lines_and_two_gateways_are_skipped_with_a_reason() {
        let file = read_fixture();
        let skips: Vec<_> = file
            .sessions
            .iter()
            .filter_map(|s| s.as_ref().err())
            .collect();
        let reason = |name: &str| {
            skips
                .iter()
                .find(|s| s.name == name)
                .unwrap_or_else(|| panic!("no skip {name}: {skips:#?}"))
        };
        assert_eq!(reason("desktop").reason, "Not an SSH session (RDP)");
        assert_eq!(reason("desktop").category, ImportSkipCategory::Unsupported);
        assert_eq!(reason("broken").category, ImportSkipCategory::Invalid);
        assert!(reason("two hops").reason.contains("2 SSH gateways"));
        assert!(reason("bad port").reason.contains("99999"));
        assert!(reason("socks").reason.contains("SOCKS5"));
        assert!(file.notices.iter().any(|n| n.message == PASSWORDS_NOTE));
        assert!(file
            .notices
            .iter()
            .any(|n| n.message.contains("PuTTY sessions")));
        assert!(file.notices.iter().any(|n| n.source.ends_with(":15")));
        assert!(!file.sessions.iter().flatten().any(|s| s.name == "imported"));
    }

    #[test]
    fn arbitrary_lines_never_panic() {
        let home = TempHome::new();
        for value in [
            "",
            "#",
            "##",
            "#109#",
            "#109#0",
            "#109#0%",
            "%%%%#%#%",
            "\u{0}#\u{FFFD}#0%%%%%%%%%%%%%%%%%%%%%%%%%",
        ] {
            let _ = session("x", value, None, &Source::default(), &home.0);
        }
    }
}
