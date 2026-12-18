//! Remmina's connection files: every `*.remmina` file of its data folder
//! (`~/.local/share/remmina`, the older `~/.remmina`, or the folder chosen).
//!
//! From Remmina's source (gitlab.com/Remmina/Remmina, commit 3f5fd6cd):
//! - A GLib key file with the group `[remmina]` (src/remmina_file.c), values
//!   with GLib's escapes (`\s`, `\n`, `\t`, `\r`, `\\`).
//! - `protocol=SSH` for the SSH plugin (src/remmina_ssh_plugin.c), `SFTP`,
//!   `RDP`, `VNC`… for the others; `name`; `group`, `/` between nested groups
//!   (src/remmina_file_manager.c); `server`, `host`, `host:port` or
//!   `[v6]:port` (src/remmina_public.c, 22 when absent); `username` (and
//!   before Remmina 1.4, `ssh_username`); `ssh_privatekey`, used when
//!   `ssh_auth` is 1 (src/remmina_file.h); `ssh_proxycommand`
//!   (src/remmina_ssh.c).
//! - The jump host: `ssh_tunnel_enabled=1`, `ssh_tunnel_server`,
//!   `ssh_tunnel_username`, `ssh_tunnel_privatekey` (src/remmina_ssh.c).
//!
//! Passwords are kept in the desktop's keyring or encrypted: not imported.

use std::path::Path;

use super::{ini, place, port, Reader};
use crate::ssh_config::import::session::{not_ssh, Endpoint, Session, SessionFile};
use crate::ssh_config::import::Refusal;
use crate::ssh_config::Source;

fn unescape(value: &str) -> String {
    let mut out = String::new();
    let mut chars = value.chars();
    while let Some(c) = chars.next() {
        if c != '\\' {
            out.push(c);
            continue;
        }
        match chars.next() {
            Some('s') => out.push(' '),
            Some('n') => out.push('\n'),
            Some('t') => out.push('\t'),
            Some('r') => out.push('\r'),
            Some(other) => out.push(other),
            None => {}
        }
    }
    out.trim().to_string()
}

/// `host`, `host:port`, `[v6]:port` or a bare IPv6 address.
fn server(text: &str) -> Result<(String, Option<u16>), String> {
    if let Some(rest) = text.strip_prefix('[') {
        let (host, after) = rest
            .split_once(']')
            .ok_or_else(|| format!("'{text}' is not a host and port"))?;
        let port = match after.strip_prefix(':') {
            Some(p) => Some(port(p)?),
            None if after.is_empty() => None,
            None => return Err(format!("'{text}' is not a host and port")),
        };
        return Ok((host.to_string(), port));
    }
    match text.split_once(':') {
        Some((host, p)) if !p.contains(':') => Ok((host.to_string(), Some(port(p)?))),
        _ => Ok((text.to_string(), None)),
    }
}

fn session(
    section: &ini::Section,
    at: &Source,
    fallback_name: &str,
) -> (String, Result<Session, Refusal>) {
    let get = |key: &str| section.get(key).map(unescape).filter(|v| !v.is_empty());
    // The key file counts only with `ssh_auth=1` (identity file, src/remmina_file.h).
    let uses_key = |auth: &str| matches!(get(auth).as_deref(), None | Some("1"));
    let name = get("name").unwrap_or_else(|| fallback_name.to_string());
    let protocol = get("protocol").unwrap_or_else(|| "unknown".to_string());
    if !protocol.eq_ignore_ascii_case("SSH") {
        return (name, Err(not_ssh(&protocol)));
    }
    if let Some(command) = get("ssh_proxycommand") {
        return (
            name,
            Err(Refusal::unsupported(format!(
                "It goes through the proxy command {command}, which SSIX does not import"
            ))),
        );
    }
    let outcome = (|| {
        let (host, server_port) =
            server(&get("server").unwrap_or_default()).map_err(Refusal::invalid)?;
        let jump = match get("ssh_tunnel_enabled").as_deref() {
            Some("1") | Some("true") => {
                let Some(text) = get("ssh_tunnel_server") else {
                    return Err(Refusal::unsupported(
                        "Its SSH tunnel has no server of its own, which SSIX does not import",
                    ));
                };
                let (host, port) =
                    server(&text).map_err(|why| Refusal::invalid(format!("SSH tunnel: {why}")))?;
                Some(Endpoint {
                    host,
                    port,
                    user: get("ssh_tunnel_username"),
                    key_path: get("ssh_tunnel_privatekey").filter(|_| uses_key("ssh_tunnel_auth")),
                })
            }
            _ => None,
        };
        let mut notes = Vec::new();
        if get("password").is_some() {
            notes.push("Its password is not imported".to_string());
        }
        Ok(Session {
            name: name.clone(),
            source: at.clone(),
            server: Endpoint {
                host,
                port: server_port,
                user: get("username").or_else(|| get("ssh_username")),
                key_path: get("ssh_privatekey").filter(|_| uses_key("ssh_auth")),
            },
            jump,
            folder: get("group").and_then(|g| {
                super::folder_of(&g.split('/').map(str::to_string).collect::<Vec<_>>())
            }),
            notes,
            ..Session::default()
        })
    })();
    (name, outcome)
}

pub(crate) fn read(reader: &mut Reader, path: &Path) -> Result<SessionFile, String> {
    let mut file = SessionFile::default();
    let paths = if path.is_dir() {
        reader
            .walk(path, ".remmina", &mut file)?
            .into_iter()
            .map(|(p, _)| p)
            .collect()
    } else {
        vec![path.to_path_buf()]
    };
    for one in paths {
        let shown = reader.shown(&one);
        let text = match reader.text(&one) {
            Ok(text) => text,
            Err(why) => {
                file.notice(why, &place(&shown));
                continue;
            }
        };
        let Some(section) = ini::parse(&text).into_iter().find(|s| s.name == "remmina") else {
            file.notice(
                "No [remmina] group: not a Remmina connection file",
                &place(&shown),
            );
            continue;
        };
        let at = Source {
            file: shown.clone(),
            line: section.line,
        };
        let stem = one
            .file_stem()
            .map(|s| s.to_string_lossy().into_owned())
            .unwrap_or_default();
        match session(&section, &at, &stem) {
            (_, Ok(session)) => file.sessions.push(Ok(session)),
            (name, Err(refusal)) => file.skip(&name, &at, refusal),
        }
    }
    if file.sessions.is_empty() {
        return Err(format!(
            "{} holds no Remmina connections",
            reader.shown(path)
        ));
    }
    Ok(file)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ssh_config::test_support::TempHome;

    #[test]
    fn ssh_files_with_groups_ports_and_tunnels_are_read_and_the_rest_skipped() {
        let home = TempHome::new();
        home.write(
            "remmina/group_ssh_web.remmina",
            "[remmina]\nname=web\\sserver\nprotocol=SSH\nserver=web.example.com:2222\nusername=deploy\nssh_privatekey=/home/me/.ssh/id_web\ngroup=Prod/EU\npassword=.\n",
        );
        home.write(
            "remmina/db.remmina",
            "[remmina]\nname=db\nprotocol=SSH\nserver=[fd00::1]\nusername=admin\nssh_tunnel_enabled=1\nssh_tunnel_server=bastion.example.com:22\nssh_tunnel_username=ops\n",
        );
        home.write(
            "remmina/desk.remmina",
            "[remmina]\nname=desk\nprotocol=RDP\nserver=w\n",
        );
        home.write(
            "remmina/bad.remmina",
            "[remmina]\nname=bad\nprotocol=SSH\nserver=h:99999\n",
        );
        home.write("remmina/notes.txt", "ignored");
        let file = read(&mut Reader::new(&home.0), &home.0.join("remmina")).unwrap();
        let sessions: Vec<_> = file.sessions.iter().flatten().collect();
        let web = sessions.iter().find(|s| s.name == "web server").unwrap();
        assert_eq!(web.server.host, "web.example.com");
        assert_eq!(web.server.port, Some(2222));
        assert_eq!(web.folder.as_deref(), Some("Prod/EU"));
        assert_eq!(web.server.key_path.as_deref(), Some("/home/me/.ssh/id_web"));
        assert!(web.notes.iter().any(|n| n.contains("password")));
        let db = sessions.iter().find(|s| s.name == "db").unwrap();
        assert_eq!(db.server.host, "fd00::1");
        assert_eq!(db.jump.as_ref().unwrap().user.as_deref(), Some("ops"));
        let skips: Vec<_> = file
            .sessions
            .iter()
            .filter_map(|s| s.as_ref().err())
            .collect();
        assert!(skips
            .iter()
            .any(|s| s.name == "desk" && s.reason == "Not an SSH session (RDP)"));
        assert!(skips
            .iter()
            .any(|s| s.name == "bad" && s.reason.contains("99999")));
        assert_eq!(file.sessions.len(), 4);
    }
}
