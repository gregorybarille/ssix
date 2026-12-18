//! Xshell's session files: every `*.xsh` under its `Sessions` folder (by
//! default `Documents\NetSarang Computer\<version>\Xshell\Sessions`), the
//! subfolders being folders.
//!
//! NetSarang publishes no format. Read by open-source tools that read it:
//! HyperSine/how-does-Xmanager-encrypt-password, python3/SessionXTSReader.py
//! lines 41-46 (commit d9d0f0f1), and dzxs/Xdecrypt, Xdecrypt.py lines 58-67
//! (commit e6d713d9): an INI file, UTF-8 or UTF-16, with `[CONNECTION]`
//! `Host` and `Port`, and `[CONNECTION:AUTHENTICATION]` `UserName`.
//! Not confirmed by them, so used only to refuse: `[CONNECTION] Protocol`
//! and `[CONNECTION:PROXY] Proxy` (the name of a proxy, empty for none)
//! (a session whose protocol is set and is not SSH is skipped).
//! `UserKey` names a key of Xshell's own key store, not a file: not imported.
//! Passwords are not imported.

use std::path::Path;

use super::{folder_of, ini, place, port, Reader};
use crate::ssh_config::import::session::{not_ssh, Endpoint, Session, SessionFile};
use crate::ssh_config::import::Refusal;
use crate::ssh_config::Source;

pub(crate) const PASSWORDS_NOTE: &str =
    "Xshell passwords are not imported: sign in with a key, the SSH agent, or edit the credential";

fn session(
    sections: &[ini::Section],
    name: &str,
    folder: Option<String>,
    at: &Source,
) -> Result<Session, Refusal> {
    let get = |section: &str, key: &str| {
        sections
            .iter()
            .find(|s| s.name.eq_ignore_ascii_case(section))
            .and_then(|s| s.get(key))
            .map(str::trim)
            .filter(|v| !v.is_empty())
            .map(str::to_string)
    };
    if let Some(protocol) = get("CONNECTION", "Protocol").filter(|p| !p.eq_ignore_ascii_case("SSH"))
    {
        return Err(not_ssh(&protocol));
    }
    if let Some(proxy) = get("CONNECTION:PROXY", "Proxy") {
        return Err(Refusal::unsupported(format!(
            "It goes through the proxy {proxy}, which SSIX cannot import"
        )));
    }
    let port = get("CONNECTION", "Port")
        .map(|p| port(&p))
        .transpose()
        .map_err(Refusal::invalid)?;
    let mut notes = Vec::new();
    if let Some(key) = get("CONNECTION:AUTHENTICATION", "UserKey") {
        notes.push(format!(
            "It signs in with {key} from Xshell's key store: export the key and edit the credential"
        ));
    }
    if get("CONNECTION:AUTHENTICATION", "Password").is_some() {
        notes.push("Its password is not imported".to_string());
    }
    Ok(Session {
        name: name.to_string(),
        source: at.clone(),
        server: Endpoint {
            host: get("CONNECTION", "Host").unwrap_or_default(),
            port,
            user: get("CONNECTION:AUTHENTICATION", "UserName"),
            key_path: None,
        },
        folder,
        notes,
        ..Session::default()
    })
}

pub(crate) fn read(reader: &mut Reader, path: &Path) -> Result<SessionFile, String> {
    let mut file = SessionFile::default();
    let found = if path.is_dir() {
        reader.walk(path, ".xsh", &mut file)?
    } else {
        vec![(path.to_path_buf(), Vec::new())]
    };
    for (one, parts) in found {
        let shown = reader.shown(&one);
        let text = match reader.text(&one) {
            Ok(text) => text,
            Err(why) => {
                file.notice(why, &place(&shown));
                continue;
            }
        };
        let sections = ini::parse(&text);
        let at = Source {
            file: shown,
            line: sections
                .iter()
                .find(|s| s.name.eq_ignore_ascii_case("CONNECTION"))
                .map_or(0, |s| s.line),
        };
        let name = one
            .file_stem()
            .map(|s| s.to_string_lossy().into_owned())
            .unwrap_or_default();
        match session(&sections, &name, folder_of(&parts), &at) {
            Ok(session) => file.sessions.push(Ok(session)),
            Err(refusal) => file.skip(&name, &at, refusal),
        }
    }
    if file.sessions.is_empty() {
        return Err(format!("{} holds no Xshell sessions", reader.shown(path)));
    }
    file.notice(PASSWORDS_NOTE, &place(&reader.shown(path)));
    Ok(file)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ssh_config::test_support::TempHome;

    #[test]
    fn utf16_and_utf8_session_files_in_folders_are_read() {
        let home = TempHome::new();
        let utf16: Vec<u8> = [0xFF, 0xFE]
            .into_iter()
            .chain(
                "[SessionInfo]\r\nVersion=7.0\r\n[CONNECTION]\r\nHost=web.example.com\r\nPort=2222\r\nProtocol=SSH\r\n[CONNECTION:AUTHENTICATION]\r\nUserName=deploy\r\nUserKey=id_rsa_2048\r\nPassword=abc\r\n"
                    .encode_utf16()
                    .flat_map(u16::to_le_bytes),
            )
            .collect();
        std::fs::create_dir_all(home.0.join("Sessions/Prod")).unwrap();
        std::fs::write(home.0.join("Sessions/Prod/web.xsh"), utf16).unwrap();
        home.write(
            "Sessions/router.xsh",
            "[CONNECTION]\nHost=10.0.0.1\nProtocol=TELNET\n",
        );
        home.write(
            "Sessions/plain.xsh",
            "[CONNECTION]\nHost=plain.example.com\n",
        );
        home.write("Sessions/bad.xsh", "[CONNECTION]\nHost=b\nPort=0\n");
        home.write(
            "Sessions/proxied.xsh",
            "[CONNECTION]\nHost=p\n[CONNECTION:PROXY]\nProxy=corp\n",
        );
        home.write("Sessions/.hidden.xsh", "[CONNECTION]\nHost=h\n");
        let file = read(&mut Reader::new(&home.0), &home.0.join("Sessions")).unwrap();
        let sessions: Vec<_> = file.sessions.iter().flatten().collect();
        let web = sessions.iter().find(|s| s.name == "web").unwrap();
        assert_eq!(web.server.host, "web.example.com");
        assert_eq!(web.server.port, Some(2222));
        assert_eq!(web.server.user.as_deref(), Some("deploy"));
        assert_eq!(web.folder.as_deref(), Some("Prod"));
        assert_eq!(web.source.line, 3);
        assert!(web.notes.iter().any(|n| n.contains("id_rsa_2048")));
        assert!(sessions
            .iter()
            .any(|s| s.name == "plain" && s.server.user.is_none()));
        let skips: Vec<_> = file
            .sessions
            .iter()
            .filter_map(|s| s.as_ref().err())
            .collect();
        assert!(skips
            .iter()
            .any(|s| s.name == "router" && s.reason == "Not an SSH session (TELNET)"));
        assert!(skips.iter().any(|s| s.name == "bad"));
        assert!(skips
            .iter()
            .any(|s| s.name == "proxied" && s.reason.contains("corp")));
        assert!(!sessions.iter().any(|s| s.server.host == "h"));
        assert!(file.notices.iter().any(|n| n.message == PASSWORDS_NOTE));
    }
}
