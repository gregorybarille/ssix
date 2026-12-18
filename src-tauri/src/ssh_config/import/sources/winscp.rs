//! WinSCP sites: from `WinSCP.ini`, the registry (Windows, see
//! `super::registry`), or a `.reg` export of it.
//!
//! From WinSCP's source (github.com/winscp/winscp, commit d31fc643,
//! source/core/) and https://winscp.net/eng/docs/config,
//! https://winscp.net/eng/docs/rawsettings:
//! - Sites are `[Sessions\<name>]` in the INI file and subkeys of
//!   `Software\Martin Prikryl\WinSCP 2\Sessions` in the registry. Names and
//!   string values are `%XX`-escaped as PuTTY escapes them, non-ASCII text as
//!   UTF-8 behind a byte order mark (HierarchicalStorage.cpp); `/` in a name
//!   separates folders (SessionData.cpp ExtractFolderName).
//! - A site stores only what differs from "Default Settings", over which it is
//!   loaded (SessionData.cpp): a missing value is the default site's.
//! - `HostName` (may be `user@host`), `PortNumber` (22), `UserName`,
//!   `PublicKeyFile`, `FSProtocol` (0 SCP, 1 SFTP with SCP fallback, 2 SFTP,
//!   5 FTP, 6 WebDAV, 7 S3; SessionData.h), `ProxyMethod` (0 none), and the
//!   jump host: `Tunnel`, `TunnelHostName`, `TunnelPortNumber` (22),
//!   `TunnelUserName`, `TunnelPublicKeyFile`.
//! - Passwords are obfuscated, not encrypted (Security.cpp): not imported in
//!   this version.

use std::collections::HashMap;
use std::path::Path;

use super::regfile::{self, RegKey};
use super::{folder_of, ini, percent_decode, place, port, Reader};
use crate::ssh_config::import::session::{not_ssh, Endpoint, Session, SessionFile};
use crate::ssh_config::import::Refusal;
use crate::ssh_config::Source;

const DEFAULT_SITE: &str = "Default Settings";
pub(crate) const PASSWORDS_NOTE: &str =
    "WinSCP passwords are not imported: sign in with a key, the SSH agent, or edit the credential";

struct Site {
    /// The decoded name, folders included (`a/b/site`).
    name: String,
    source: Source,
    values: HashMap<String, String>,
}

fn is_true(value: &str) -> bool {
    matches!(
        value.to_ascii_lowercase().as_str(),
        "1" | "true" | "on" | "yes"
    )
}

/// `user@host`, split at the last `@`.
fn split_user(raw: &str) -> (Option<String>, String) {
    match raw.trim().rsplit_once('@') {
        Some((user, host)) if !user.is_empty() => (Some(user.to_string()), host.to_string()),
        _ => (None, raw.trim().to_string()),
    }
}

fn sites(sites: Vec<Site>, shown: &str, file: &mut SessionFile) {
    let defaults = sites
        .iter()
        .find(|site| site.name == DEFAULT_SITE)
        .map(|site| site.values.clone())
        .unwrap_or_default();
    let mut any_password = false;
    for site in &sites {
        if site.name == DEFAULT_SITE {
            continue;
        }
        let get = |key: &str| {
            let key = key.to_ascii_lowercase();
            site.values
                .get(&key)
                .or_else(|| defaults.get(&key))
                .map(|v| v.trim().to_string())
                .filter(|v| !v.is_empty())
        };
        let (folder_parts, name) = match site.name.rsplit_once('/') {
            Some((folders, name)) => (folders.split('/').map(str::to_string).collect(), name),
            None => (Vec::new(), site.name.as_str()),
        };
        let refuse = |file: &mut SessionFile, refusal| file.skip(name, &site.source, refusal);
        match get("FSProtocol").as_deref().unwrap_or("1") {
            "0" | "1" | "2" => {}
            "5" => {
                refuse(file, not_ssh("FTP"));
                continue;
            }
            "6" => {
                refuse(file, not_ssh("WebDAV"));
                continue;
            }
            "7" => {
                refuse(file, not_ssh("S3"));
                continue;
            }
            other => {
                refuse(file, not_ssh(&format!("protocol {other}")));
                continue;
            }
        }
        if get("ProxyMethod").is_some_and(|m| m != "0") {
            refuse(
                file,
                Refusal::unsupported("It goes through a proxy, which SSIX does not import"),
            );
            continue;
        }
        let port_of = |key: &str| get(key).map(|text| port(&text)).transpose();
        let server_port = match port_of("PortNumber") {
            Ok(port) => port,
            Err(why) => {
                refuse(file, Refusal::invalid(why));
                continue;
            }
        };
        let jump = if get("Tunnel").is_some_and(|t| is_true(&t)) {
            let (user, host) = split_user(&get("TunnelHostName").unwrap_or_default());
            let tunnel_port = match port_of("TunnelPortNumber") {
                Ok(port) => port,
                Err(why) => {
                    refuse(file, Refusal::invalid(format!("Tunnel: {why}")));
                    continue;
                }
            };
            Some(Endpoint {
                host,
                port: tunnel_port,
                user: user.or_else(|| get("TunnelUserName")),
                key_path: get("TunnelPublicKeyFile"),
            })
        } else {
            None
        };
        let mut notes = Vec::new();
        if get("Password").is_some() || get("PasswordPlain").is_some() {
            any_password = true;
            notes.push("Its password is not imported".to_string());
        }
        let (user, host) = split_user(&get("HostName").unwrap_or_default());
        file.sessions.push(Ok(Session {
            name: name.to_string(),
            source: site.source.clone(),
            server: Endpoint {
                host,
                port: server_port,
                user: user.or_else(|| get("UserName")),
                key_path: get("PublicKeyFile"),
            },
            jump,
            folder: folder_of(&folder_parts),
            notes,
            ..Session::default()
        }));
    }
    if any_password {
        file.notice(PASSWORDS_NOTE, &place(shown));
    }
}

/// Sites from registry keys, read from the registry or a `.reg` file.
pub(crate) fn from_keys(keys: Vec<RegKey>, shown: &str, file: &mut SessionFile) {
    let list = keys
        .into_iter()
        .map(|key| Site {
            name: percent_decode(&key.name),
            source: match key.line {
                0 => place(&key.path),
                line => Source {
                    file: shown.to_string(),
                    line,
                },
            },
            values: key
                .values
                .into_iter()
                .map(|(name, value)| (name.to_ascii_lowercase(), percent_decode(&value.text())))
                .collect(),
        })
        .collect();
    sites(list, shown, file);
}

pub(crate) fn read(reader: &mut Reader, path: &Path) -> Result<SessionFile, String> {
    let text = reader.text(path)?;
    let shown = reader.shown(path);
    let mut file = SessionFile::default();
    if text.trim_start().starts_with("REGEDIT4")
        || text.trim_start().starts_with("Windows Registry Editor")
    {
        let (keys, _) = regfile::parse(&text);
        let keys = regfile::children_of(keys, r"\Martin Prikryl\WinSCP 2\Sessions");
        if keys.is_empty() {
            return Err(format!(
                "{shown} holds no WinSCP sites: export HKEY_CURRENT_USER\\Software\\Martin Prikryl\\WinSCP 2\\Sessions with regedit"
            ));
        }
        from_keys(keys, &shown, &mut file);
        return Ok(file);
    }
    let list: Vec<Site> = ini::parse(&text)
        .into_iter()
        .filter_map(|section| {
            let name = section
                .name
                .strip_prefix("Sessions\\")
                .filter(|name| !name.is_empty())?;
            Some(Site {
                name: percent_decode(name),
                source: Source {
                    file: shown.clone(),
                    line: section.line,
                },
                values: section
                    .entries
                    .into_iter()
                    .map(|entry| {
                        (
                            percent_decode(&entry.key).to_ascii_lowercase(),
                            percent_decode(&entry.value),
                        )
                    })
                    .collect(),
            })
        })
        .collect();
    if list.is_empty() {
        return Err(format!("{shown} holds no WinSCP sites"));
    }
    sites(list, &shown, &mut file);
    Ok(file)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ssh_config::test_support::TempHome;

    const INI: &str = include_str!("../../../../tests/fixtures/import/WinSCP.ini");

    fn found<'a>(file: &'a SessionFile, name: &str) -> &'a Session {
        file.sessions
            .iter()
            .flatten()
            .find(|s| s.name == name)
            .unwrap_or_else(|| panic!("no session {name}: {:#?}", file.sessions))
    }

    #[test]
    fn sites_folders_defaults_and_tunnels_are_read_from_the_ini() {
        let home = TempHome::new();
        let path = home.write("WinSCP.ini", INI);
        let file = read(&mut Reader::new(&home.0), &path).unwrap();
        let web = found(&file, "web server");
        assert_eq!(web.folder.as_deref(), Some("Prod/EU"));
        assert_eq!(web.server.host, "web.example.com");
        assert_eq!(web.server.user.as_deref(), Some("deploy"));
        // From Default Settings.
        assert_eq!(web.server.port, Some(2200));
        assert_eq!(web.server.key_path.as_deref(), Some(r"C:\keys\web.ppk"));
        assert!(web.notes.iter().any(|n| n.contains("password")));

        let db = found(&file, "db");
        assert_eq!(db.server.user.as_deref(), Some("admin"));
        let jump = db.jump.as_ref().unwrap();
        assert_eq!(
            (jump.host.as_str(), jump.port, jump.user.as_deref()),
            ("bastion.example.com", None, Some("ops"))
        );

        let skips: Vec<_> = file
            .sessions
            .iter()
            .filter_map(|s| s.as_ref().err())
            .collect();
        assert!(skips
            .iter()
            .any(|s| s.name == "files" && s.reason == "Not an SSH session (FTP)"));
        assert!(skips
            .iter()
            .any(|s| s.name == "dav" && s.reason == "Not an SSH session (WebDAV)"));
        assert!(file.notices.iter().any(|n| n.message == PASSWORDS_NOTE));
        assert!(!file
            .sessions
            .iter()
            .flatten()
            .any(|s| s.name == DEFAULT_SITE));
        assert_eq!(found(&file, "Ünïcode").server.host, "u.example.com");
    }

    #[test]
    fn a_reg_export_is_read_too() {
        let home = TempHome::new();
        let path = home.write(
            "winscp.reg",
            "REGEDIT4\r\n\r\n[HKEY_CURRENT_USER\\Software\\Martin Prikryl\\WinSCP 2\\Sessions\\a/b%20c]\r\n\"HostName\"=\"me@h.example.com\"\r\n\"FSProtocol\"=dword:00000002\r\n",
        );
        let file = read(&mut Reader::new(&home.0), &path).unwrap();
        let site = found(&file, "b c");
        assert_eq!(site.folder.as_deref(), Some("a"));
        assert_eq!(site.server.user.as_deref(), Some("me"));
        assert_eq!(site.source.line, 3);
    }
}
