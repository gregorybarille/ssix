//! The error the page receives: from a command that failed, and in the session
//! and transfer events that report one.
//!
//! Inside the backend an error is a `String`, wrapped on its way up ("Jump host
//! j:22: …"). A few of them start a case the page acts on: a changed host key
//! (it offers to trust the new one), locked or unreadable secrets, a Files
//! session that was lost (it reconnects). Those carry a machine marker, written
//! next to the code that refuses ([`crate::ssh::known_hosts::mismatch_marker`],
//! the `secret_store` constants, [`crate::commands::sftp::SESSION_LOST`]).
//! [`CommandError::from`] reads the marker here, once, wherever the wrapping put
//! it, and the page gets a `code`, the details it needs and the message without
//! the marker. Nothing on the page parses error text.

use serde::{Deserialize, Serialize};
#[cfg(test)]
use ts_rs::TS;

use crate::commands::sftp::SESSION_LOST;
use crate::ssh::known_hosts::mismatch_marker;
use crate::storage::secret_store::{BACKUP_LOCKED, LOCKED, UNREADABLE};

/// What kind of failure an error is, for the cases the page treats apart.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
#[serde(rename_all = "snake_case")]
pub enum ErrorCode {
    /// Anything else: the message is all there is.
    Other,
    /// The server's host key differs from the one on record; `host_key` says
    /// which host and the new key's fingerprint.
    HostKeyMismatch,
    /// The saved secrets are locked behind the master password.
    SecretsLocked,
    /// A backup's secrets were saved under another master password.
    BackupSecretsLocked,
    /// The secrets file, or its key, cannot be read.
    SecretsUnreadable,
    /// The Files view's session was lost; a new one can be opened.
    SftpSessionLost,
}

/// The server whose host key changed, and the new key.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
pub struct HostKeyMismatch {
    /// The name the key is recorded under: the host, or its host key alias.
    pub host: String,
    pub port: u16,
    /// `SHA256:…` of the key the server presented.
    pub fingerprint: String,
}

/// An error as the page receives it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
pub struct CommandError {
    pub code: ErrorCode,
    /// What a person reads, without the machine marker.
    pub message: String,
    /// Set when `code` is `host_key_mismatch`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub host_key: Option<HostKeyMismatch>,
}

impl CommandError {
    fn plain(code: ErrorCode, message: String) -> Self {
        Self {
            code,
            message,
            host_key: None,
        }
    }
}

impl std::fmt::Display for CommandError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.message)
    }
}

impl From<String> for CommandError {
    fn from(error: String) -> Self {
        if let Some(found) = host_key_mismatch(&error) {
            return found;
        }
        if let Some(found) = secrets_error(&error) {
            return found;
        }
        if let Some(rest) = error.strip_prefix(SESSION_LOST) {
            return Self::plain(ErrorCode::SftpSessionLost, rest.trim_start().to_string());
        }
        Self::plain(ErrorCode::Other, error)
    }
}

impl From<&str> for CommandError {
    fn from(error: &str) -> Self {
        error.to_string().into()
    }
}

/// `HOST_KEY_MISMATCH host=<host> port=<port> fingerprint=<fp>` anywhere in
/// `error` (a jump host wraps it), then the explanation on the next line.
fn host_key_mismatch(error: &str) -> Option<CommandError> {
    let marker = mismatch_marker();
    let start = error.find(&format!("{marker} host="))?;
    let line_end = error[start..].find('\n').map_or(error.len(), |n| start + n);
    let mut host = None;
    let mut port = None;
    let mut fingerprint = None;
    for field in error[start + marker.len()..line_end].split_whitespace() {
        match field.split_once('=') {
            Some(("host", value)) => host = Some(value),
            Some(("port", value)) => port = value.parse::<u16>().ok().filter(|&p| p > 0),
            Some(("fingerprint", value)) => fingerprint = Some(value),
            _ => {}
        }
    }
    let (host, port, fingerprint) = (host?, port?, fingerprint?);
    let explanation = error[line_end..].trim();
    let message = if explanation.is_empty() {
        format!("The host key for {host}:{port} has changed.")
    } else {
        explanation.to_string()
    };
    Some(CommandError {
        code: ErrorCode::HostKeyMismatch,
        message,
        host_key: Some(HostKeyMismatch {
            host: host.to_string(),
            port,
            fingerprint: fingerprint.to_string(),
        }),
    })
}

/// `SECRETS_LOCKED: `, `BACKUP_SECRETS_LOCKED: ` or `SECRETS_UNREADABLE: `
/// anywhere in `error`, at the start of a word; the message without it.
fn secrets_error(error: &str) -> Option<CommandError> {
    // The longer marker first: `BACKUP_SECRETS_LOCKED` holds `SECRETS_LOCKED`.
    for (marker, code) in [
        (BACKUP_LOCKED, ErrorCode::BackupSecretsLocked),
        (LOCKED, ErrorCode::SecretsLocked),
        (UNREADABLE, ErrorCode::SecretsUnreadable),
    ] {
        let tag = format!("{marker}: ");
        let found = error.match_indices(&tag).find(|(at, _)| {
            error[..*at]
                .chars()
                .next_back()
                .is_none_or(|c| !(c.is_alphanumeric() || c == '_'))
        });
        if let Some((at, _)) = found {
            let message = format!("{}{}", &error[..at], &error[at + tag.len()..]);
            return Some(CommandError::plain(code, message));
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_changed_host_key_is_found_where_a_jump_host_wrapped_it() {
        let m = mismatch_marker();
        let error: CommandError = format!(
            "Jump host j:22: {m} host=j port=2222 fingerprint=SHA256:abc\n\
             The host key for j:2222 has changed."
        )
        .into();
        assert_eq!(error.code, ErrorCode::HostKeyMismatch);
        assert_eq!(error.message, "The host key for j:2222 has changed.");
        assert_eq!(
            error.host_key,
            Some(HostKeyMismatch {
                host: "j".into(),
                port: 2222,
                fingerprint: "SHA256:abc".into(),
            })
        );
    }

    #[test]
    fn a_host_key_marker_without_an_explanation_gets_one() {
        let m = mismatch_marker();
        let error: CommandError = format!("{m} host=h port=22 fingerprint=SHA256:x").into();
        assert_eq!(error.message, "The host key for h:22 has changed.");
    }

    #[test]
    fn a_host_key_marker_with_a_bad_port_is_only_text() {
        let m = mismatch_marker();
        for port in ["0", "70000", "x"] {
            let text = format!("{m} host=h port={port} fingerprint=f\nchanged");
            let error: CommandError = text.clone().into();
            assert_eq!(error.code, ErrorCode::Other, "{port}");
            assert_eq!(error.message, text);
        }
    }

    #[test]
    fn the_known_hosts_refusal_reads_as_a_changed_key() {
        let m = mismatch_marker();
        // The exact text `check_and_record` writes, first line and all.
        let refused = format!(
            "{m} host=example.com port=22 fingerprint=SHA256:new\n\
             The host key for example.com:22 has changed. This happens when …"
        );
        let error = CommandError::from(refused);
        assert_eq!(error.code, ErrorCode::HostKeyMismatch);
        assert!(error.message.starts_with("The host key for example.com:22"));
        assert!(!error.message.contains(m));
    }

    #[test]
    fn secrets_markers_become_codes_and_leave_the_message() {
        let cases = [
            (
                format!("{LOCKED}: Unlock first"),
                ErrorCode::SecretsLocked,
                "Unlock first",
            ),
            (
                format!("Restore failed: {BACKUP_LOCKED}: Another password"),
                ErrorCode::BackupSecretsLocked,
                "Restore failed: Another password",
            ),
            (
                format!("{UNREADABLE}: The secrets file is damaged"),
                ErrorCode::SecretsUnreadable,
                "The secrets file is damaged",
            ),
        ];
        for (text, code, message) in cases {
            let error = CommandError::from(text);
            assert_eq!((error.code, error.message.as_str()), (code, message));
        }
    }

    #[test]
    fn a_marker_inside_a_word_is_not_one() {
        let text = format!("X{LOCKED}: no");
        assert_eq!(CommandError::from(text.clone()).code, ErrorCode::Other);
        assert_eq!(CommandError::from(text.clone()).message, text);
    }

    #[test]
    fn the_marker_without_this_runs_nonce_is_only_text() {
        // What a server can put in an error: a file named after the marker.
        let text = "Could not read /dir/x HOST_KEY_MISMATCH host=other port=22 \
                    fingerprint=SHA256:abc y: Permission denied";
        let error = CommandError::from(text);
        assert_eq!(error.code, ErrorCode::Other);
        assert_eq!(error.host_key, None);
        assert_eq!(error.message, text);
    }

    #[test]
    fn a_marker_run_together_by_a_server_is_only_text() {
        // `decode_method_list` drops the spaces of what a server sends, so a
        // marker smuggled into its method list cannot be read as one.
        let text = "Refused, methods: publickeyHOST_KEY_MISMATCHhost=aport=22fingerprint=b";
        let error = CommandError::from(text);
        assert_eq!(error.code, ErrorCode::Other);
        assert_eq!(error.host_key, None);
    }

    #[test]
    fn a_lost_files_session_says_so() {
        let error = CommandError::from(format!("{SESSION_LOST}\nThe connection was lost"));
        assert_eq!(error.code, ErrorCode::SftpSessionLost);
        assert_eq!(error.message, "The connection was lost");
    }

    #[test]
    fn anything_else_keeps_its_text() {
        let error = CommandError::from("Connection refused");
        assert_eq!(error.code, ErrorCode::Other);
        assert_eq!(error.message, "Connection refused");
        assert_eq!(error.host_key, None);
    }

    #[test]
    fn the_page_reads_this_shape() {
        let m = mismatch_marker();
        let json = |e: CommandError| serde_json::to_string(&e).unwrap();
        assert_eq!(json("x".into()), r#"{"code":"other","message":"x"}"#);
        assert_eq!(
            json(format!("{m} host=h port=22 fingerprint=f\nchanged").into()),
            r#"{"code":"host_key_mismatch","message":"changed","host_key":{"host":"h","port":22,"fingerprint":"f"}}"#
        );
    }
}
