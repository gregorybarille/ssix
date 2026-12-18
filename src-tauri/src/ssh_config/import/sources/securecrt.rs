//! SecureCRT sessions: its `Config/Sessions` folder (one `.ini` per session,
//! subfolders are folders), or an XML file from Tools, Export Settings.
//!
//! VanDyke publishes no specification. From its own scripts:
//! - https://vandyke.com/support/scripting/scripting-examples/scripts/IterateOverAllSessionsRecursively_ConfFileOutputFormat.vbs.txt
//!   (lines 115-156): sessions are the `.ini` files under `Sessions` but
//!   `__FolderData__.ini` and `Default.ini`, named by their path.
//! - https://vandyke.com/support/scripting/scripting-examples/scripts/ImportArbitraryDataFromFileToSecureCRTSessions.py.txt
//!   (header, lines 768-783, 1038-1063): lines are `S:"Name"=text` or
//!   `D:"Name"=<8 hex digits>`, with `Hostname`, `Username`, `[SSH2] Port`,
//!   `[SSH1] Port` and `Protocol Name` (`SSH2`, `SSH1`, `Telnet`, `Serial`,
//!   `RDP`…).
//! - `Identity Filename V2` is the key file (read by depau/shcrt, crt2foss.py,
//!   commit 2468473); a `::` suffix after the path is cut.
//! - Not confirmed by VanDyke, so used only to refuse: `Firewall Name`
//!   (`Session:<name>` sends the session through another; `None` is none),
//!   seen in a community fixture. A session with one is skipped rather than
//!   imported as a direct connection.
//! - The XML export (`<VanDyke><key name="Sessions"><key name="folder">
//!   <key name="session"><string name="Hostname">…</string><dword
//!   name="[SSH2] Port">22</dword>`, ports in decimal) is known from community
//!   fixtures only (VoltiusApp/voltius), not from VanDyke.
//!
//! Passwords are not imported.

use std::collections::HashMap;
use std::path::Path;

use quick_xml::events::Event;
use quick_xml::XmlVersion;

use super::{folder_of, place, LineCounter, Reader};
use crate::ssh_config::import::session::{not_ssh, Endpoint, Session, SessionFile};
use crate::ssh_config::import::Refusal;
use crate::ssh_config::Source;

pub(crate) const PASSWORDS_NOTE: &str =
    "SecureCRT passwords are not imported: sign in with a key, the SSH agent, or edit the credential";
const MAX_DEPTH: usize = 64;

/// One line of a session file: `S:"Name"=value`.
fn line_value(line: &str) -> Option<(char, String, String)> {
    let mut chars = line.chars();
    let kind = chars.next()?;
    let rest = chars.as_str().strip_prefix(":\"")?;
    let (name, value) = rest.split_once("\"=")?;
    Some((kind, name.to_ascii_lowercase(), value.to_string()))
}

fn number(kind: char, value: &str) -> Option<u32> {
    match kind {
        'D' => u32::from_str_radix(value.trim(), 16).ok(),
        _ => value.trim().parse().ok(),
    }
}

/// A session from its values (lower-case names), or why it is not one.
fn session(
    name: String,
    folder: Option<String>,
    source: Source,
    values: &HashMap<String, (char, String)>,
) -> Result<Session, Refusal> {
    let text = |key: &str| {
        values
            .get(key)
            .map(|(_, v)| v.trim().to_string())
            .filter(|v| !v.is_empty())
    };
    let protocol = text("protocol name").unwrap_or_else(|| "unknown".to_string());
    let ssh1 = protocol.eq_ignore_ascii_case("SSH1");
    if !protocol.eq_ignore_ascii_case("SSH2") && !ssh1 {
        return Err(not_ssh(&protocol));
    }
    if let Some(firewall) = text("firewall name").filter(|f| !f.eq_ignore_ascii_case("None")) {
        return Err(Refusal::unsupported(format!(
            "It goes through the firewall {firewall}, which SSIX does not import"
        )));
    }
    let port_key = if ssh1 { "[ssh1] port" } else { "[ssh2] port" };
    let port = match values.get(port_key) {
        None => None,
        Some((kind, value)) => match number(*kind, value).and_then(|n| u16::try_from(n).ok()) {
            Some(port) if port > 0 => Some(port),
            _ => return Err(Refusal::invalid(format!("'{value}' is not a port"))),
        },
    };
    let mut notes = Vec::new();
    if ssh1 {
        notes.push("SecureCRT says SSH1: SSIX connects with SSH2".to_string());
    }
    if text("password v2").is_some() || text("password").is_some() {
        notes.push("Its password is not imported".to_string());
    }
    let key_path = text("identity filename v2").map(|path| match path.split_once("::") {
        Some((path, _)) => path.to_string(),
        None => path,
    });
    Ok(Session {
        name,
        source,
        server: Endpoint {
            host: text("hostname").unwrap_or_default(),
            port,
            user: text("username"),
            key_path,
        },
        folder,
        notes,
        ..Session::default()
    })
}

fn push(file: &mut SessionFile, name: String, outcome: Result<Session, Refusal>, at: &Source) {
    match outcome {
        Ok(session) => file.sessions.push(Ok(session)),
        Err(refusal) => file.skip(&name, at, refusal),
    }
}

fn read_folder(reader: &mut Reader, path: &Path, file: &mut SessionFile) -> Result<(), String> {
    for (session_path, parts) in reader.walk(path, ".ini", file)? {
        let file_name = session_path
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_default();
        if file_name.eq_ignore_ascii_case("__FolderData__.ini")
            || (parts.is_empty() && file_name.eq_ignore_ascii_case("Default.ini"))
        {
            continue;
        }
        let at = place(&reader.shown(&session_path));
        let text = match reader.text(&session_path) {
            Ok(text) => text,
            Err(why) => {
                file.notice(why, &at);
                continue;
            }
        };
        let mut values = HashMap::new();
        for line in text.lines() {
            if let Some((kind, name, value)) = line_value(line.trim_end_matches('\r')) {
                values.entry(name).or_insert((kind, value));
            }
        }
        let name = file_name[..file_name.len() - 4].to_string();
        let outcome = session(name.clone(), folder_of(&parts), at.clone(), &values);
        push(file, name, outcome, &at);
    }
    Ok(())
}

/// The XML export: `key` elements nest folders and sessions under `Sessions`;
/// a key with a `Protocol Name` or `Hostname` is a session.
fn read_xml(text: &str, shown: &str, file: &mut SessionFile) -> Result<(), String> {
    struct Key {
        name: String,
        line: usize,
        values: HashMap<String, (char, String)>,
    }
    let mut xml = quick_xml::Reader::from_str(text);
    let mut keys: Vec<Key> = Vec::new();
    // The value element open now: its kind, name and text so far.
    let mut value: Option<(char, String, String)> = None;
    let mut lines = LineCounter::new(text);
    // Where the `Sessions` key is in `keys`, while it is open.
    let mut sessions_at = None;
    loop {
        let start = xml.buffer_position() as usize;
        let event = xml
            .read_event()
            .map_err(|e| format!("{shown} is not a readable SecureCRT export: {e}"))?;
        match event {
            Event::Start(element) => {
                let attr = |name: &str| {
                    element
                        .attributes()
                        .flatten()
                        .find(|a| a.key.local_name().as_ref() == name)
                        .and_then(|a| a.normalized_value(XmlVersion::Implicit1_0).ok())
                        .map(|v| v.into_owned())
                };
                match element.local_name().as_ref() {
                    "key" => {
                        if keys.len() >= MAX_DEPTH {
                            return Err(format!("{shown} nests keys more than {MAX_DEPTH} deep"));
                        }
                        let name = attr("name").unwrap_or_default();
                        if sessions_at.is_none() && name == "Sessions" {
                            sessions_at = Some(keys.len());
                        }
                        keys.push(Key {
                            name,
                            line: lines.at(start),
                            values: HashMap::new(),
                        });
                    }
                    "string" => {
                        value = attr("name").map(|n| ('S', n.to_ascii_lowercase(), String::new()))
                    }
                    "dword" => {
                        value = attr("name").map(|n| ('N', n.to_ascii_lowercase(), String::new()))
                    }
                    _ => {}
                }
            }
            Event::Text(content) => {
                if let Some((_, _, buffer)) = &mut value {
                    buffer.push_str(&content.xml10_content());
                }
            }
            // `&amp;` and the like come apart from the text around them.
            Event::GeneralRef(reference) => {
                if let Some((_, _, buffer)) = &mut value {
                    let known = match reference.xml10_content().as_ref() {
                        "amp" => Some('&'),
                        "lt" => Some('<'),
                        "gt" => Some('>'),
                        "quot" => Some('"'),
                        "apos" => Some('\''),
                        _ => reference.resolve_char_ref().ok().flatten(),
                    };
                    buffer.extend(known);
                }
            }
            Event::End(element) => match element.local_name().as_ref() {
                "key" => {
                    let Some(key) = keys.pop() else { continue };
                    let Some(at) = sessions_at else { continue };
                    if keys.len() <= at {
                        if keys.len() == at {
                            sessions_at = None;
                        }
                        continue;
                    }
                    let is_session = key.values.contains_key("protocol name")
                        || key.values.contains_key("hostname");
                    if !is_session {
                        continue;
                    }
                    let parts: Vec<String> =
                        keys[at + 1..].iter().map(|k| k.name.clone()).collect();
                    let at = Source {
                        file: shown.to_string(),
                        line: key.line,
                    };
                    let outcome =
                        session(key.name.clone(), folder_of(&parts), at.clone(), &key.values);
                    push(file, key.name, outcome, &at);
                }
                _ => {
                    if let (Some((kind, name, text)), Some(key)) = (value.take(), keys.last_mut()) {
                        key.values.entry(name).or_insert((kind, text));
                    }
                }
            },
            Event::Eof => break,
            _ => {}
        }
    }
    Ok(())
}

pub(crate) fn read(reader: &mut Reader, path: &Path) -> Result<SessionFile, String> {
    let shown = reader.shown(path);
    let mut file = SessionFile::default();
    if path.is_dir() {
        read_folder(reader, path, &mut file)?;
    } else {
        let text = reader.text(path)?;
        read_xml(&text, &shown, &mut file)?;
    }
    if file.sessions.is_empty() {
        return Err(format!("{shown} holds no SecureCRT sessions"));
    }
    file.notice(PASSWORDS_NOTE, &place(&shown));
    Ok(file)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ssh_config::test_support::TempHome;

    fn found<'a>(file: &'a SessionFile, name: &str) -> &'a Session {
        file.sessions
            .iter()
            .flatten()
            .find(|s| s.name == name)
            .unwrap_or_else(|| panic!("no session {name}: {:#?}", file.sessions))
    }

    fn skip_reason(file: &SessionFile, name: &str) -> String {
        file.sessions
            .iter()
            .filter_map(|s| s.as_ref().err())
            .find(|s| s.name == name)
            .unwrap_or_else(|| panic!("no skip {name}"))
            .reason
            .clone()
    }

    #[test]
    fn a_sessions_folder_gives_sessions_in_their_folders() {
        let home = TempHome::new();
        home.write(
            "Sessions/Prod/web.ini",
            "\u{FEFF}S:\"Protocol Name\"=SSH2\r\nS:\"Hostname\"=web.example.com\r\nS:\"Username\"=deploy\r\nD:\"[SSH2] Port\"=00000016\r\nS:\"Identity Filename V2\"=C:\\keys\\id_web::rawkey\r\nS:\"Password V2\"=02:abcdef\r\nZ:\"Description\"=00000001\r\n multi line\r\n",
        );
        home.write("Sessions/Prod/__FolderData__.ini", "S:\"Folder List\"=\n");
        home.write(
            "Sessions/Default.ini",
            "S:\"Protocol Name\"=SSH2\nS:\"Hostname\"=x\n",
        );
        home.write(
            "Sessions/router.ini",
            "S:\"Protocol Name\"=Telnet\nS:\"Hostname\"=10.0.0.1\n",
        );
        home.write(
            "Sessions/inner.ini",
            "S:\"Protocol Name\"=SSH2\nS:\"Hostname\"=in\nS:\"Firewall Name\"=Session:bastion\n",
        );
        home.write(
            "Sessions/bad.ini",
            "S:\"Protocol Name\"=SSH2\nS:\"Hostname\"=b\nD:\"[SSH2] Port\"=zz\n",
        );
        let file = read(&mut Reader::new(&home.0), &home.0.join("Sessions")).unwrap();
        let web = found(&file, "web");
        assert_eq!(web.folder.as_deref(), Some("Prod"));
        assert_eq!(web.server.host, "web.example.com");
        assert_eq!(web.server.port, Some(22));
        assert_eq!(web.server.user.as_deref(), Some("deploy"));
        assert_eq!(web.server.key_path.as_deref(), Some(r"C:\keys\id_web"));
        assert!(web.notes.iter().any(|n| n.contains("password")));
        assert_eq!(file.sessions.len(), 4);
        assert_eq!(skip_reason(&file, "router"), "Not an SSH session (Telnet)");
        assert!(skip_reason(&file, "inner").contains("firewall"));
        assert!(skip_reason(&file, "bad").contains("not a port"));
    }

    #[test]
    fn an_xml_export_gives_sessions_in_their_folders() {
        let home = TempHome::new();
        let path = home.write(
            "export.xml",
            r#"<?xml version="1.0" encoding="UTF-8"?>
<VanDyke version="3.0">
  <key name="Sessions">
    <key name="Prod">
      <key name="web">
        <dword name="Is Session">1</dword>
        <string name="Protocol Name">SSH2</string>
        <string name="Hostname">web.example.com</string>
        <string name="Username">deploy&amp;co</string>
        <dword name="[SSH2] Port">2222</dword>
      </key>
    </key>
    <key name="rdp">
      <string name="Protocol Name">RDP</string>
      <string name="Hostname">w</string>
    </key>
  </key>
  <key name="Other">
    <key name="ignored"><string name="Hostname">x</string></key>
  </key>
</VanDyke>"#,
        );
        let file = read(&mut Reader::new(&home.0), &path).unwrap();
        let web = found(&file, "web");
        assert_eq!(web.folder.as_deref(), Some("Prod"));
        assert_eq!(web.server.port, Some(2222));
        assert_eq!(web.server.user.as_deref(), Some("deploy&co"));
        assert_eq!(web.source.line, 5);
        assert_eq!(skip_reason(&file, "rdp"), "Not an SSH session (RDP)");
        assert_eq!(file.sessions.len(), 2);
        assert!(read(&mut Reader::new(&home.0), &home.write("x.xml", "<a><b>")).is_err());
    }
}
