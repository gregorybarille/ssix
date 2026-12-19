//! PuTTY and KiTTY sessions: from the registry (Windows, see `super::registry`),
//! a `.reg` export of it, or a folder of session files (PuTTY on Linux and
//! macOS, KiTTY in its portable `savemode=dir`).
//!
//! From PuTTY's source (git.tartarus.org/simon/putty.git, commit 19d56538):
//! - Sessions are the subkeys of `Software\SimonTatham\PuTTY\Sessions`
//!   (windows/storage.c), their names `%XX`-escaped (windows/utils/
//!   escape_registry_key.c); "Default Settings" holds the defaults.
//! - Values (settings.c, conf.h): `HostName` (may be `user@host`: the part
//!   before the last `@` is the user, utils/sessprep.c), `PortNumber`,
//!   `UserName`, `PublicKeyFile`, `Protocol` (`ssh`, `telnet`, `raw`,
//!   `rlogin`, `serial`, `supdup`, `ssh-connection`), `ProxyMethod` (0 none,
//!   1 SOCKS4, 2 SOCKS5, 3 HTTP, 4 Telnet, 5 local command, 6 SSH jump, 7 and
//!   8 SSH command or subsystem; conf-enums.h), `ProxyHost`, `ProxyPort`,
//!   `ProxyUsername`, and `PortForwardings`: comma-separated `key=value`, the
//!   key an optional `4`/`6`/`A`, then `L`, `R` or `D`, then `[bind:]port`,
//!   the value `host:port` (empty for `D`); `=`, `,` and `\` are escaped by a
//!   `\` (settings.c gppmap/wmap, ssh/portfwd.c).
//! - On Unix, one file per session in `~/.putty/sessions`, `Key=value` lines,
//!   the name `%XX`-escaped (unix/storage.c).
//! - KiTTY (github.com/cyd01/KiTTY, commit 75fa2abc) uses
//!   `Software\9bis.com\KiTTY\Sessions`, and in `savemode=dir` one file per
//!   session in `Sessions` (subfolders are folders), each line `Key\value\`
//!   with the value `%XX`-escaped (kitty_store.c, kitty_commun.c mungestr).

use std::collections::HashMap;
use std::path::Path;

use super::regfile::{self, RegKey, RegValue};
use super::{folder_of, percent_decode, place, port, Reader};
use crate::ssh_config::import::session::{not_ssh, Endpoint, Forward, Session, SessionFile};
use crate::ssh_config::import::{ForwardFlavor, Refusal};
use crate::ssh_config::Source;

const DEFAULT_SETTINGS: &str = "Default Settings";

/// One session, its values by lower-case name.
struct Saved {
    name: String,
    source: Source,
    folder: Option<String>,
    values: HashMap<String, String>,
}

impl Saved {
    fn get(&self, name: &str) -> Option<&str> {
        self.values
            .get(&name.to_ascii_lowercase())
            .map(|v| v.trim())
            .filter(|v| !v.is_empty())
    }
}

/// `user@host`, split at the last `@`; a single `:suffix` is dropped, as
/// PuTTY drops it (utils/sessprep.c).
fn split_host(raw: &str) -> (Option<String>, String) {
    let raw: String = raw.chars().filter(|c| !c.is_whitespace()).collect();
    let (user, host) = match raw.rsplit_once('@') {
        Some((user, host)) => (Some(user.to_string()), host.to_string()),
        None => (None, raw),
    };
    let host = match host.split_once(':') {
        Some((name, rest)) if !rest.contains(':') => name.to_string(),
        _ => host,
    };
    (user.filter(|u| !u.is_empty()), host)
}

/// `PortForwardings`, unescaped, as `(key, value)` pairs.
fn forward_pairs(text: &str) -> Vec<(String, String)> {
    let mut pairs = Vec::new();
    let (mut key, mut value, mut in_value) = (String::new(), String::new(), false);
    let mut chars = text.chars();
    while let Some(c) = chars.next() {
        let target = if in_value { &mut value } else { &mut key };
        match c {
            '\\' => {
                if let Some(next) = chars.next() {
                    target.push(next);
                }
            }
            '=' if !in_value => in_value = true,
            ',' => {
                pairs.push((std::mem::take(&mut key), std::mem::take(&mut value)));
                in_value = false;
            }
            c => target.push(c),
        }
    }
    if !key.is_empty() {
        pairs.push((key, value));
    }
    pairs
}

fn forwards(text: &str, notes: &mut Vec<String>) -> Vec<Forward> {
    let mut found = Vec::new();
    for (key, value) in forward_pairs(text) {
        let key = key.trim_start_matches(['4', '6', 'A']);
        let mut chars = key.chars();
        let flavor = match chars.next() {
            Some('L') => ForwardFlavor::Local,
            Some('R') => ForwardFlavor::Remote,
            Some('D') => ForwardFlavor::Dynamic,
            _ => {
                notes.push(format!("The forward {key}={value} cannot be read"));
                continue;
            }
        };
        let listen = chars.as_str().to_string();
        let args = match flavor {
            ForwardFlavor::Dynamic => vec![listen],
            _ => vec![listen, value],
        };
        found.push(Forward { flavor, args });
    }
    found
}

/// Every session of `saved`, which holds the whole file: a jump host may name
/// another session.
fn sessions(saved: Vec<Saved>, file: &mut SessionFile) {
    let by_name: HashMap<String, usize> = saved
        .iter()
        .enumerate()
        .map(|(index, s)| (s.name.clone(), index))
        .collect();
    let endpoint = |s: &Saved| {
        let (user, host) = split_host(s.get("HostName").unwrap_or_default());
        Endpoint {
            host,
            port: s.get("PortNumber").and_then(|p| port(p).ok()),
            user: user.or_else(|| s.get("UserName").map(str::to_string)),
            key_path: s.get("PublicKeyFile").map(str::to_string),
        }
    };
    for s in &saved {
        if s.name == DEFAULT_SETTINGS {
            continue;
        }
        let refuse = |file: &mut SessionFile, refusal| file.skip(&s.name, &s.source, refusal);
        let protocol = s.get("Protocol").unwrap_or("ssh");
        if !protocol.eq_ignore_ascii_case("ssh") {
            refuse(file, not_ssh(protocol));
            continue;
        }
        if let Some(text) = s.get("PortNumber") {
            if let Err(why) = port(text) {
                refuse(file, Refusal::invalid(why));
                continue;
            }
        }
        let mut notes = Vec::new();
        let jump = match s.get("ProxyMethod").unwrap_or("0") {
            "0" => None,
            "6" => {
                let proxy = s.get("ProxyHost").unwrap_or_default();
                // PuTTY takes the proxy host, as written, for a saved session's name first.
                match by_name.get(proxy).map(|&index| &saved[index]) {
                    Some(named) => {
                        let host = &named.name;
                        let protocol = named.get("Protocol").unwrap_or("ssh");
                        if !protocol.eq_ignore_ascii_case("ssh") {
                            refuse(
                                file,
                                Refusal::unsupported(format!(
                                    "Its jump host session {host} is not an SSH session ({protocol})"
                                )),
                            );
                            continue;
                        }
                        if named.get("ProxyMethod").unwrap_or("0") != "0" {
                            refuse(
                                file,
                                Refusal::unsupported(format!(
                                    "Its jump host session {host} goes through a proxy: SSIX connects through one jump host"
                                )),
                            );
                            continue;
                        }
                        Some(endpoint(named))
                    }
                    None => {
                        let (user, host) = split_host(proxy);
                        Some(Endpoint {
                            host,
                            port: s.get("ProxyPort").and_then(|p| port(p).ok()),
                            user: user.or_else(|| s.get("ProxyUsername").map(str::to_string)),
                            key_path: None,
                        })
                    }
                }
            }
            method => {
                let kind = match method {
                    "1" => "SOCKS4 proxy",
                    "2" => "SOCKS5 proxy",
                    "3" => "HTTP proxy",
                    "4" => "Telnet proxy",
                    "5" => "local proxy command",
                    _ => "SSH proxy that runs a command",
                };
                refuse(
                    file,
                    Refusal::unsupported(format!(
                        "It goes through a {kind}, which SSIX does not import"
                    )),
                );
                continue;
            }
        };
        if let Some(command) = s.get("RemoteCommand") {
            notes.push(format!(
                "The remote command ({command}) is not imported: PuTTY runs it instead of a shell"
            ));
        }
        let forwards = forwards(s.get("PortForwardings").unwrap_or_default(), &mut notes);
        file.sessions.push(Ok(Session {
            name: s.name.clone(),
            source: s.source.clone(),
            server: endpoint(s),
            jump,
            forwards,
            folder: s.folder.clone(),
            notes,
            ..Session::default()
        }));
    }
}

/// Sessions from registry keys, read from the registry or a `.reg` file.
/// `shown` names the file a key's line is in.
pub(crate) fn from_keys(keys: Vec<RegKey>, shown: &str, file: &mut SessionFile) {
    let saved = keys
        .into_iter()
        .map(|key| Saved {
            name: percent_decode(&key.name),
            source: if key.line == 0 {
                place(&key.path)
            } else {
                Source {
                    file: shown.to_string(),
                    line: key.line,
                }
            },
            folder: None,
            values: key
                .values
                .into_iter()
                .map(|(name, value)| {
                    let text = match value {
                        RegValue::Text(text) => text,
                        RegValue::Dword(number) => number.to_string(),
                    };
                    (name.to_ascii_lowercase(), text)
                })
                .collect(),
        })
        .collect();
    sessions(saved, file);
}

/// One session file: PuTTY's `Key=value` lines or KiTTY's `Key\value\`.
fn file_values(text: &str) -> HashMap<String, String> {
    let mut values = HashMap::new();
    for line in text.lines() {
        let line = line.trim_end_matches('\r');
        let (key, value) = if let Some(rest) = line.strip_suffix('\\') {
            match rest.split_once('\\') {
                Some((key, value)) => (key, percent_decode(value)),
                None => continue,
            }
        } else {
            match line.split_once('=') {
                Some((key, value)) => (key, value.to_string()),
                None => continue,
            }
        };
        values
            .entry(key.trim().to_ascii_lowercase())
            .or_insert(value);
    }
    values
}

pub(crate) fn read(reader: &mut Reader, path: &Path) -> Result<SessionFile, String> {
    let shown = reader.shown(path);
    let mut file = SessionFile::default();
    if path.is_dir() {
        let mut saved = Vec::new();
        for (session, parts) in reader.walk(path, "", &mut file)? {
            let text = match reader.text(&session) {
                Ok(text) => text,
                Err(why) => {
                    file.notice(why, &place(&reader.shown(&session)));
                    continue;
                }
            };
            let values = file_values(&text);
            let name = session
                .file_name()
                .map(|n| percent_decode(&n.to_string_lossy()))
                .unwrap_or_default();
            // KiTTY's own folder setting, when the files are not in folders.
            let folder = folder_of(&parts).or_else(|| {
                values
                    .get("folder")
                    .map(|f| f.trim().to_string())
                    .filter(|f| !f.is_empty() && f != DEFAULT_SETTINGS)
            });
            saved.push(Saved {
                name,
                source: place(&reader.shown(&session)),
                folder,
                values,
            });
        }
        sessions(saved, &mut file);
        return Ok(file);
    }
    let text = reader.text(path)?;
    let (keys, unreadable) = regfile::parse(&text);
    for line in unreadable {
        file.notice(
            "This line cannot be read: it was passed over",
            &Source {
                file: shown.clone(),
                line,
            },
        );
    }
    let keys: Vec<RegKey> = [r"\SimonTatham\PuTTY\Sessions", r"\9bis.com\KiTTY\Sessions"]
        .iter()
        .flat_map(|parent| regfile::children_of(keys.clone(), parent))
        .collect();
    if keys.is_empty() {
        return Err(format!(
            "{shown} holds no PuTTY or KiTTY sessions: export HKEY_CURRENT_USER\\Software\\SimonTatham\\PuTTY\\Sessions (or 9bis.com\\KiTTY\\Sessions) with regedit"
        ));
    }
    from_keys(keys, &shown, &mut file);
    Ok(file)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ssh_config::import::ImportSkipCategory;
    use crate::ssh_config::test_support::TempHome;

    const REG: &[u8] = include_bytes!("../../../../tests/fixtures/import/putty.reg");

    fn found<'a>(file: &'a SessionFile, name: &str) -> &'a Session {
        file.sessions
            .iter()
            .flatten()
            .find(|s| s.name == name)
            .unwrap_or_else(|| panic!("no session {name}: {:#?}", file.sessions))
    }

    fn skip<'a>(file: &'a SessionFile, name: &str) -> &'a crate::ssh_config::import::ImportSkip {
        file.sessions
            .iter()
            .filter_map(|s| s.as_ref().err())
            .find(|s| s.name == name)
            .unwrap_or_else(|| panic!("no skip {name}"))
    }

    #[test]
    fn a_utf16_reg_export_gives_sessions_forwards_and_jump_hosts() {
        let home = TempHome::new();
        let path = home.0.join("putty.reg");
        std::fs::write(&path, REG).unwrap();
        let file = read(&mut Reader::new(&home.0), &path).unwrap();
        let web = found(&file, "My Server");
        assert_eq!(web.server.host, "web.example.com");
        assert_eq!(web.server.user.as_deref(), Some("deploy"));
        assert_eq!(web.server.port, Some(2222));
        assert_eq!(
            web.server.key_path.as_deref(),
            Some(r"C:\Users\me\.ssh\web.ppk")
        );
        assert_eq!(
            web.forwards,
            vec![
                Forward {
                    flavor: ForwardFlavor::Local,
                    args: vec!["8080".into(), "localhost:80".into()]
                },
                Forward {
                    flavor: ForwardFlavor::Remote,
                    args: vec!["127.0.0.1:9000".into(), "db:5432".into()]
                },
                Forward {
                    flavor: ForwardFlavor::Dynamic,
                    args: vec!["1080".into()]
                },
            ]
        );
        assert!(
            web.source.to_string().ends_with("putty.reg:3"),
            "{}",
            web.source
        );

        let db = found(&file, "db");
        assert_eq!(db.server.user.as_deref(), Some("admin"));
        let jump = db.jump.as_ref().unwrap();
        // The proxy host names the saved session "bastion".
        assert_eq!(jump.host, "bastion.example.com");
        assert_eq!(jump.user.as_deref(), Some("ops"));

        assert_eq!(skip(&file, "router").reason, "Not an SSH session (telnet)");
        assert!(skip(&file, "socks").reason.contains("SOCKS5"));
        assert_eq!(
            skip(&file, "bad port").category,
            ImportSkipCategory::Invalid
        );
        assert!(!file
            .sessions
            .iter()
            .flatten()
            .any(|s| s.name == DEFAULT_SETTINGS));
        assert!(file
            .notices
            .iter()
            .any(|n| n.message.contains("passed over")));
    }

    #[test]
    fn a_folder_of_putty_or_kitty_session_files_is_read() {
        let home = TempHome::new();
        home.write(
            "putty/sessions/web%20one",
            "HostName=web.example.com\nUserName=me\nPortNumber=22\nProtocol=ssh\n",
        );
        home.write("kitty/Sessions/Prod/kit", "HostName\\me@kit.example.com\\\nPortNumber\\2200\\\nPublicKeyFile\\C%3A%5Ckeys%5Ckit.ppk\\\n");
        home.write("putty/sessions/Default%20Settings", "HostName=x\n");
        let file = read(&mut Reader::new(&home.0), &home.0.join("putty/sessions")).unwrap();
        assert_eq!(found(&file, "web one").server.user.as_deref(), Some("me"));
        assert_eq!(file.sessions.len(), 1);
        let file = read(&mut Reader::new(&home.0), &home.0.join("kitty/Sessions")).unwrap();
        let kit = found(&file, "kit");
        assert_eq!(kit.server.host, "kit.example.com");
        assert_eq!(kit.server.port, Some(2200));
        assert_eq!(kit.server.key_path.as_deref(), Some(r"C:\keys\kit.ppk"));
        assert_eq!(kit.folder.as_deref(), Some("Prod"));
    }

    #[test]
    fn a_jump_session_that_is_not_ssh_or_has_a_proxy_is_refused() {
        let home = TempHome::new();
        let jump = |name: &str, via: &str| {
            home.write(
                &format!("s/{name}"),
                &format!("HostName=db.internal\nUserName=me\nProxyMethod=6\nProxyHost={via}\n"),
            );
        };
        home.write(
            "s/telnet",
            "HostName=t.example.com\nUserName=me\nProtocol=telnet\n",
        );
        home.write(
            "s/socks",
            "HostName=s.example.com\nUserName=me\nProxyMethod=2\nProxyHost=p\n",
        );
        home.write("s/hop", "HostName=hop.example.com\nUserName=me\n");
        jump("via%20telnet", "telnet");
        jump("via%20socks", "socks");
        jump("via%20hop", "hop");
        let file = read(&mut Reader::new(&home.0), &home.0.join("s")).unwrap();
        let reason = |name: &str| {
            file.sessions
                .iter()
                .filter_map(|s| s.as_ref().err())
                .find(|s| s.name == name)
                .map(|s| s.reason.clone())
                .unwrap_or_else(|| panic!("{name} was not skipped"))
        };
        assert!(reason("via telnet").contains("not an SSH session"));
        assert!(reason("via socks").contains("goes through"));
        assert_eq!(
            found(&file, "via hop").jump.as_ref().unwrap().host,
            "hop.example.com"
        );
    }

    #[test]
    fn a_jump_session_is_found_by_its_name_as_written() {
        let home = TempHome::new();
        home.write("s/My%20Jump", "HostName=jump.example.com\nUserName=ops\n");
        home.write("s/MyJump", "HostName=wrong.example.com\nUserName=ops\n");
        home.write("s/bastion", "HostName=bastion.example.com\nUserName=ops\n");
        home.write(
            "s/db",
            "HostName=db.internal\nUserName=me\nProxyMethod=6\nProxyHost=My Jump\n",
        );
        home.write(
            "s/app",
            "HostName=app.internal\nUserName=me\nProxyMethod=6\nProxyHost=admin@bastion\n",
        );
        let file = read(&mut Reader::new(&home.0), &home.0.join("s")).unwrap();
        let jump = found(&file, "db").jump.clone().unwrap();
        assert_eq!(jump.host, "jump.example.com");
        // `admin@bastion` names no session: it is a host, as PuTTY reads it.
        let jump = found(&file, "app").jump.clone().unwrap();
        assert_eq!(jump.host, "bastion");
        assert_eq!(jump.user.as_deref(), Some("admin"));
    }

    #[test]
    fn hosts_and_forwards_are_split_as_putty_does() {
        assert_eq!(
            split_host(" me@a@host:22 "),
            (Some("me@a".into()), "host".into())
        );
        assert_eq!(split_host("::1"), (None, "::1".into()));
        assert_eq!(
            forward_pairs(r"L80=a\,b:1,D1080=,L\=x"),
            vec![
                ("L80".into(), "a,b:1".into()),
                ("D1080".into(), String::new()),
                ("L=x".into(), String::new())
            ]
        );
        let mut notes = Vec::new();
        assert!(forwards("X1=y", &mut notes).is_empty());
        assert_eq!(notes.len(), 1);
    }

    #[test]
    fn a_reg_file_without_sessions_says_what_to_export() {
        let home = TempHome::new();
        let path = home.write(
            "other.reg",
            "REGEDIT4\n\n[HKEY_CURRENT_USER\\Software\\Other]\n\"a\"=\"b\"\n",
        );
        let error = read(&mut Reader::new(&home.0), &path).unwrap_err();
        assert!(error.contains("no PuTTY or KiTTY sessions"), "{error}");
    }
}
