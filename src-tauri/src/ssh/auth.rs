//! Signing in: the methods a server offers, credentials, prompts and their failures.

use super::*;

/// The method names a server offers (`publickey,keyboard-interactive`). `None`
/// when it could not be asked, which offers nothing but rules nothing out. This
/// sends a "none" request, so a connection that fails here has lost nothing secret.
pub(super) fn list_auth_methods(
    session: &Session,
    username: &str,
    debug: &SshDebug,
) -> Result<Option<String>, LostConnection> {
    match crate::ssh::libssh2_ext::userauth_list(session, username) {
        Ok(methods) => {
            debug.at(1, || {
                format!("Authentications that can continue: {}", methods)
            });
            // An empty list goes with a server that just accepted "none".
            Ok((!methods.is_empty()).then_some(methods))
        }
        Err(e) => {
            debug.at(1, || {
                format!("Could not list authentication methods: {}", e)
            });
            if crate::ssh::login_wait::connection_failed(&e) {
                Err(LostConnection)
            } else {
                Ok(None)
            }
        }
    }
}

pub(crate) fn offers_method(methods: &str, method: &str) -> bool {
    methods.split(',').any(|offered| offered.trim() == method)
}

/// Why a credential did not finish the login.
#[derive(Debug)]
pub(crate) enum CredentialFailure {
    /// It never got to the server's judgement: no key file, a wrong passphrase,
    /// an agent out of reach, a connection that failed. Nothing the server could
    /// ask would help, and asking would hide what is actually wrong.
    Local(String),
    /// The server said no. libssh2 says the same for a first factor it accepted.
    Refused(String),
}

impl CredentialFailure {
    /// Sorted by what libssh2 reports. It also uses the two refusal codes for
    /// failures of its own, which only their text tells apart.
    pub(crate) fn from_error(error: &ssh2::Error, message: String) -> Self {
        let refusal_code = matches!(
            error.code(),
            ssh2::ErrorCode::Session(
                libssh2_sys::LIBSSH2_ERROR_AUTHENTICATION_FAILED
                    | libssh2_sys::LIBSSH2_ERROR_PUBLICKEY_UNVERIFIED
            )
        );
        let reason = error.message();
        if refusal_code
            && !reason.starts_with("Waiting for")
            && !reason.starts_with("Invalid public key")
            && reason != "Callback returned error"
        {
            Self::Refused(message)
        } else {
            Self::Local(message)
        }
    }

    pub(crate) fn into_message(self) -> String {
        match self {
            Self::Local(message) | Self::Refused(message) => message,
        }
    }
}

/// Whether two method lists name the same methods.
pub(super) fn same_methods(one: &str, other: &str) -> bool {
    let names = |list: &'_ str| {
        list.split(',')
            .map(|name| name.trim().to_string())
            .collect::<std::collections::BTreeSet<_>>()
    };
    names(one) == names(other)
}

/// Whether a refused credential was in fact accepted as a first factor, which
/// libssh2 cannot say. A server that took it moves on to other methods, while
/// one that refused it still offers what it offered before.
pub(super) fn accepted_as_first_factor(before: Option<&str>, after: Option<&str>) -> bool {
    matches!((before, after), (Some(before), Some(after)) if !same_methods(before, after))
}

/// What the pane says the server refused.
pub(super) fn credential_label(auth: &AuthMethod) -> String {
    match auth {
        // Saved, or typed in the pane for a connection that asks.
        AuthMethod::Password(_) => "the password".to_string(),
        AuthMethod::Key { path, .. } => format!("the key {}", path),
        AuthMethod::KeyMemory { .. } => "the stored key".to_string(),
        AuthMethod::Agent {
            key_fingerprint: Some(fingerprint),
        } => format!("the agent key {}", fingerprint),
        AuthMethod::Agent { .. } => "the keys in the SSH agent".to_string(),
    }
}

/// The error for a login that ended at the prompt. `first_step` is why the
/// credential did not finish it, and `refused` whether the server turned it down.
/// A refusal is the thing to fix, so it stays in the message, and it must not be
/// retried: a reconnect would send that credential again, so a server going silent
/// does not use the wording that a reconnect takes for a network failure.
pub(super) fn prompt_failure_message(
    first_step: &str,
    refused: bool,
    failure: crate::ssh::auth_prompt::PromptFailure,
) -> String {
    use crate::ssh::auth_prompt::PromptFailure;
    use crate::ssh::login_wait::{LOST, STALLED};
    match failure {
        PromptFailure::NothingAsked => first_step.to_string(),
        PromptFailure::GaveUp(reason) if !refused => reason.to_string(),
        PromptFailure::ConnectionLost if !refused => LOST.to_string(),
        PromptFailure::GaveUp(STALLED) => {
            format!("{}. The server then stopped answering", first_step)
        }
        PromptFailure::ConnectionLost => format!("{}. The connection then closed", first_step),
        PromptFailure::GaveUp(reason) => format!("{}. {}", first_step, reason),
        PromptFailure::Refused(reason) if !refused => {
            format!("Keyboard-interactive auth failed: {}", reason)
        }
        PromptFailure::Refused(reason) => {
            format!(
                "{}. Keyboard-interactive auth failed: {}",
                first_step, reason
            )
        }
    }
}

/// Where a login goes once the credential left it unfinished. `error` says why,
/// `tried` whether the server got to judge the credential, and `offered` and
/// `remaining` are its methods before and after.
pub(super) fn continue_after_credential(
    session: &Session,
    endpoint: &Endpoint,
    debug: &SshDebug,
    error: String,
    tried: bool,
    offered: Option<&str>,
    remaining: Option<&str>,
) -> Result<(), String> {
    if !remaining.is_some_and(|methods| offers_method(methods, "keyboard-interactive")) {
        return Err(error);
    }
    let refused = tried && !accepted_as_first_factor(offered, remaining);
    let Some(pane) = crate::ssh::auth_prompt::current_pane() else {
        // A server that only turned the credential down has no question waiting:
        // saying a shell would help would send the user the wrong way.
        return Err(if refused {
            error
        } else {
            format!(
                "{}. The server asks for keyboard-interactive answers, which only a \
                 terminal pane can collect: open this connection as a shell",
                error
            )
        });
    };
    debug.at(1, || {
        format!(
            "Next authentication method: keyboard-interactive as {}",
            endpoint.username
        )
    });
    let note = refused.then(|| format!("The server refused {}.", credential_label(&endpoint.auth)));
    crate::ssh::auth_prompt::authenticate(pane, session, endpoint, debug, note.as_deref())
        .map_err(|failure| prompt_failure_message(&error, refused, failure))?;
    if session.authenticated() {
        Ok(())
    } else {
        Err("Authentication failed".to_string())
    }
}

/// Log in with the endpoint's credential; a server may then still ask for a
/// second factor. Keyboard-interactive covers both a server that takes nothing
/// else and that second step, as it does with `ssh`, and may follow a refused
/// credential in a shell, whose user can still answer. A method the server does
/// not offer is skipped, so a saved password never goes to a server that
/// refuses passwords, and a saved password never answers a prompt: only the
/// user does, in the pane (see `crate::ssh::auth_prompt`).
pub(crate) fn authenticate(
    session: &Session,
    endpoint: &Endpoint,
    debug: &SshDebug,
) -> Result<(), String> {
    let username = &endpoint.username;
    // Listing the methods sends a "none" request, as `ssh -v` does. A
    // server that accepts it leaves nothing else to do.
    let offered = list_auth_methods(session, username, debug)
        .map_err(|LostConnection| crate::ssh::login_wait::LOST.to_string())?;
    if session.authenticated() {
        debug.at(1, || "Authentication succeeded (none).".to_string());
        return Ok(());
    }

    let (wire_name, method) = match &endpoint.auth {
        AuthMethod::Password(_) => ("password", "password".to_string()),
        AuthMethod::Key { path, .. } => ("publickey", format!("publickey ({})", path)),
        AuthMethod::KeyMemory { .. } => ("publickey", "publickey (stored key)".to_string()),
        AuthMethod::Agent { .. } => ("publickey", "publickey (agent)".to_string()),
    };
    let started = Instant::now();
    // Why the credential left the login unfinished, and whether the server
    // got to judge it. `None` when it finished the login.
    let unfinished = match offered.as_deref() {
        Some(methods) if !offers_method(methods, wire_name) => Some((
            format!(
                "The server does not accept {} authentication (it offers: {})",
                wire_name, methods
            ),
            false,
        )),
        _ => {
            debug.at(1, || {
                format!("Next authentication method: {} as {}", method, username)
            });
            match authenticate_with_credential(session, endpoint, debug) {
                Ok(()) if session.authenticated() => None,
                Ok(()) => Some(("Authentication failed".to_string(), true)),
                Err(CredentialFailure::Refused(error)) => Some((error, true)),
                Err(CredentialFailure::Local(error)) => return Err(error),
            }
        }
    };
    let method = match unfinished {
        None => method,
        Some((error, tried)) => {
            // A connection lost here stays what the credential came to.
            let remaining = list_auth_methods(session, username, debug).unwrap_or(None);
            if session.authenticated() {
                method
            } else {
                continue_after_credential(
                    session,
                    endpoint,
                    debug,
                    error,
                    tried,
                    offered.as_deref(),
                    remaining.as_deref(),
                )?;
                "keyboard-interactive".to_string()
            }
        }
    };
    debug.at(1, || format!("Authentication succeeded ({}).", method));
    debug.at(3, || {
        format!("Authentication took {} ms", started.elapsed().as_millis())
    });
    Ok(())
}

pub(super) fn authenticate_with_credential(
    session: &Session,
    endpoint: &Endpoint,
    debug: &SshDebug,
) -> Result<(), CredentialFailure> {
    let username = &endpoint.username;
    let key_failure = |e: ssh2::Error, key: &dyn Fn() -> Option<String>| {
        let dropped = (e.code() == ssh2::ErrorCode::Session(libssh2_sys::LIBSSH2_ERROR_FILE))
            .then(|| key().as_deref().and_then(dropped_key_cipher))
            .flatten();
        match dropped {
            Some(cipher) => CredentialFailure::Local(format!(
                "Key auth failed: the key is encrypted with {}, which SSIX no longer supports. \
                 Encrypt it again with a supported cipher: ssh-keygen -p -Z aes256-ctr -f <key>",
                cipher
            )),
            None => CredentialFailure::from_error(&e, format!("Key auth failed: {}", e)),
        }
    };
    match &endpoint.auth {
        AuthMethod::Password(pw) => session
            .userauth_password(username, pw)
            .map_err(|e| CredentialFailure::from_error(&e, format!("Password auth failed: {}", e))),
        // libssh2 opens the file as it is: a pipe would hold the login up for good.
        AuthMethod::Key { path, .. }
            if std::fs::metadata(path).is_ok_and(|meta| !meta.is_file()) =>
        {
            Err(CredentialFailure::Local(format!(
                "Key auth failed: {} is not a file",
                path
            )))
        }
        AuthMethod::Key { path, passphrase } => session
            .userauth_pubkey_file(username, None, Path::new(path), passphrase.as_deref())
            .map_err(|e| key_failure(e, &|| read_key_head(path))),
        AuthMethod::KeyMemory {
            private_key,
            passphrase,
        } => session
            .userauth_pubkey_memory(username, None, private_key, passphrase.as_deref())
            .map_err(|e| key_failure(e, &|| Some(private_key.clone()))),
        AuthMethod::Agent { key_fingerprint } => {
            crate::ssh::agent::authenticate(session, username, key_fingerprint.as_deref(), debug)
        }
    }
}

/// The start of a key file, enough for its header: a path to a big file or a
/// pipe must not hold the login up (opening a pipe blocks, so only a regular
/// file is opened).
pub(crate) fn read_key_head(path: &str) -> Option<String> {
    use std::io::Read;
    if !std::fs::metadata(path).ok()?.is_file() {
        return None;
    }
    let mut head = String::new();
    std::fs::File::open(path)
        .ok()?
        .take(64 * 1024)
        .read_to_string(&mut head)
        .ok()?;
    Some(head)
}

/// The cipher an OpenSSH-format private key is encrypted with, when it is one
/// SSIX no longer builds in (`.cargo/config.toml`). libssh2 reports such a key
/// as an unsupported format, the same as for a wrong passphrase. Old PEM keys
/// are left out: OpenSSL decrypts those, 3DES included.
pub(super) fn dropped_key_cipher(key: &str) -> Option<&'static str> {
    use base64::Engine;
    const DROPPED: [&str; 6] = [
        "3des-cbc",
        "blowfish-cbc",
        "cast128-cbc",
        "arcfour",
        "arcfour128",
        "arcfour256",
    ];
    let body: String = key
        .lines()
        .map(str::trim)
        .skip_while(|line| *line != "-----BEGIN OPENSSH PRIVATE KEY-----")
        .skip(1)
        .take_while(|line| !line.starts_with("-----END"))
        .collect();
    // The cipher name comes first: 64 characters decode to 48 bytes, enough for it.
    let head = base64::engine::general_purpose::STANDARD
        .decode(&body.as_bytes()[..body.len().min(64)])
        .ok()?;
    let rest = head.strip_prefix(b"openssh-key-v1\0")?;
    let len = u32::from_be_bytes(rest.get(..4)?.try_into().ok()?) as usize;
    let name = rest.get(4..)?.get(..len)?;
    DROPPED
        .into_iter()
        .find(|dropped| dropped.as_bytes() == name)
}

#[cfg(test)]
mod credential_failure_tests {
    use super::*;
    use crate::ssh::auth_prompt::{PromptFailure, CANCELLED, TIMED_OUT};
    use crate::ssh::login_wait::{LOST, STALLED};
    use crate::ssh::reconnect::is_retryable_connect_error;

    fn failure(code: i32, reason: &'static str) -> CredentialFailure {
        let error = ssh2::Error::new(ssh2::ErrorCode::Session(code), reason);
        CredentialFailure::from_error(&error, reason.to_string())
    }

    /// libssh2 would open a pipe named as the key and wait on it for good.
    #[cfg(unix)]
    #[test]
    fn a_key_path_that_is_a_pipe_fails_at_once() {
        let fifo = std::env::temp_dir().join(format!("ssix-pipe-{}", uuid::Uuid::new_v4()));
        let made = std::process::Command::new("mkfifo")
            .arg(&fifo)
            .status()
            .unwrap();
        assert!(made.success());
        let endpoint = crate::ssh::Endpoint {
            host: "127.0.0.1".into(),
            port: 22,
            username: "u".into(),
            auth: AuthMethod::Key {
                path: fifo.display().to_string(),
                passphrase: None,
            },
            proxy_command: None,
            host_key_alias: None,
        };
        let (tx, rx) = std::sync::mpsc::channel();
        std::thread::spawn(move || {
            let session = Session::new().unwrap();
            let debug = crate::ssh::SshDebug::new(0, "test");
            let _ = tx.send(authenticate_with_credential(&session, &endpoint, &debug).err());
        });
        let failure = rx.recv_timeout(std::time::Duration::from_secs(5));
        // Let a blocked open return; without a reader, this open fails at once.
        {
            use std::os::unix::fs::OpenOptionsExt;
            let _ = (std::fs::OpenOptions::new().write(true))
                .custom_flags(libc::O_NONBLOCK)
                .open(&fifo);
        }
        let _ = std::fs::remove_file(&fifo);
        let failure = failure.expect("the login waited on the pipe").unwrap();
        assert!(matches!(failure, CredentialFailure::Local(_)));
        assert!(failure.into_message().ends_with("is not a file"));
    }

    #[test]
    fn only_the_servers_judgement_counts_as_a_refusal() {
        for (code, reason) in [
            (-18, "Authentication failed (username/password)"),
            (-18, "Username/PublicKey combination invalid"),
            (-19, "Invalid signature for supplied public key"),
        ] {
            assert!(
                matches!(failure(code, reason), CredentialFailure::Refused(_)),
                "{reason}"
            );
        }
        for (code, reason) in [
            (-16, "Unable to extract public key from private key file"),
            (-15, "Password expired, and callback failed"),
            (-13, "socket disconnect"),
            (-9, "Timed out waiting on socket"),
            (-19, "Waiting for USERAUTH response"),
            (-19, "Callback returned error"),
            (-19, "Invalid public key, too short"),
        ] {
            assert!(
                matches!(failure(code, reason), CredentialFailure::Local(_)),
                "{reason}"
            );
        }
    }

    #[test]
    fn a_method_list_that_changed_means_the_first_factor_was_accepted() {
        let accepted = |before, after| accepted_as_first_factor(before, after);
        assert!(accepted(Some("password"), Some("keyboard-interactive")));
        assert!(accepted(
            Some("publickey,password"),
            Some("keyboard-interactive")
        ));
        assert!(!accepted(
            Some("publickey,keyboard-interactive"),
            Some("keyboard-interactive, publickey")
        ));
        assert!(!accepted(None, Some("keyboard-interactive")));
        assert!(!accepted(Some("password"), None));
    }

    #[test]
    fn a_refusal_stays_in_the_message_whatever_ends_the_prompt() {
        let first = "Key auth failed: combination invalid";
        let with_refusal = |failure| prompt_failure_message(first, true, failure);
        assert_eq!(with_refusal(PromptFailure::NothingAsked), first);
        for reason in [CANCELLED, TIMED_OUT] {
            let message = with_refusal(PromptFailure::GaveUp(reason));
            assert!(
                message.starts_with(first) && message.contains(reason),
                "{message}"
            );
            assert!(!is_retryable_connect_error(&message));
        }
        let wrong = with_refusal(PromptFailure::Refused("no".to_string()));
        assert!(wrong.starts_with(first), "{wrong}");
        assert!(
            wrong.contains("Keyboard-interactive auth failed: no"),
            "{wrong}"
        );
    }

    /// A retry would send the credential the server just refused.
    #[test]
    fn a_silent_server_after_a_refusal_is_not_retried() {
        let first = "Key auth failed: combination invalid";
        for failure in [
            PromptFailure::GaveUp(STALLED),
            PromptFailure::ConnectionLost,
        ] {
            let message = prompt_failure_message(first, true, failure);
            assert!(message.starts_with(first), "{message}");
            assert!(!is_retryable_connect_error(&message), "{message}");
        }
    }

    #[test]
    fn a_connection_lost_after_a_refusal_says_so_and_is_not_retried() {
        let first = "Key auth failed: combination invalid";
        let message = prompt_failure_message(first, true, PromptFailure::ConnectionLost);
        assert_eq!(message, format!("{first}. The connection then closed"));
    }

    #[test]
    fn without_a_refusal_the_prompt_speaks_for_itself() {
        let first = "The server does not accept password authentication (it offers: publickey)";
        let on_its_own = |failure| prompt_failure_message(first, false, failure);
        assert_eq!(on_its_own(PromptFailure::GaveUp(CANCELLED)), CANCELLED);
        assert_eq!(on_its_own(PromptFailure::GaveUp(STALLED)), STALLED);
        assert_eq!(on_its_own(PromptFailure::ConnectionLost), LOST);
        assert!(is_retryable_connect_error(&on_its_own(
            PromptFailure::GaveUp(STALLED)
        )));
        assert_eq!(
            on_its_own(PromptFailure::Refused("no".to_string())),
            "Keyboard-interactive auth failed: no"
        );
        assert_eq!(on_its_own(PromptFailure::NothingAsked), first);
    }
}
