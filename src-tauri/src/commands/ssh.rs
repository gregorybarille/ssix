use crate::commands::blocking;
use crate::error::CommandError;
use crate::forwards::{listen_addr, start_port_forward};
use crate::models::{AppData, AppSettings, Connection, ConnectionKind, Credential, CredentialKind};
use crate::ssh::auth_prompt::PromptScope;
use crate::ssh::reconnect::ReconnectPolicy;
use crate::ssh::session_log::SessionLogPlan;
use crate::ssh::{
    build_startup_command, open_authenticated_session, open_authenticated_session_via,
    open_jump_shell, open_shell, start_shell_session, AuthMethod, Endpoint, OpenShell,
    SessionContext, SessionMsg, SessionOutput, ShellOptions, ShellResilience, SshState,
};
use crate::storage;
use crate::storage::keychain;
use tauri::ipc::{Channel, InvokeResponseBody};

/// Resolve a credential by id from the loaded data, enriching it with the
/// secret material from the keychain. Returns the username and `AuthMethod`.
pub(crate) fn resolve_credential(
    credentials: &[Credential],
    cred_id: &str,
) -> Result<(String, AuthMethod), String> {
    let mut cred = credentials
        .iter()
        .find(|c| c.id == cred_id)
        .ok_or_else(|| format!("Credential {} not found", cred_id))?
        .clone();
    keychain::enrich_credential(&mut cred)?;
    let username = cred.username.clone();
    let auth = match &cred.kind {
        CredentialKind::Password { password } => AuthMethod::Password(password.clone()),
        CredentialKind::SshKey {
            private_key_path,
            private_key,
            passphrase,
        } => match (private_key.as_deref(), private_key_path.as_deref()) {
            (Some(pk), _) => AuthMethod::KeyMemory {
                private_key: pk.to_string(),
                passphrase: passphrase.clone(),
            },
            // Saved as typed, so `~/` is only expanded here, as `ssh` does.
            (None, Some(path)) => AuthMethod::Key {
                path: crate::ssh_config::expand_home(path),
                passphrase: passphrase.clone(),
            },
            (None, None) => {
                return Err(format!(
                    "Credential {} (ssh_key) has neither a private_key_path nor inline key",
                    cred_id
                ));
            }
        },
        CredentialKind::Agent {
            key_fingerprint, ..
        } => AuthMethod::Agent {
            key_fingerprint: key_fingerprint.clone(),
        },
    };
    Ok((username, auth))
}

/// Build the SSH endpoint for `host:port` authenticated with credential `cred_id`.
pub(crate) fn resolve_endpoint(
    credentials: &[Credential],
    host: &str,
    port: u16,
    cred_id: &str,
) -> Result<Endpoint, String> {
    let (username, auth) = resolve_credential(credentials, cred_id)?;
    Ok(Endpoint {
        host: crate::ssh_config::host_name_of(host)?,
        port,
        username,
        auth,
        proxy_command: None,
        host_key_alias: None,
    })
}

/// Shared connection lookup used by ssh_connect, scp_upload and
/// scp_download. Returns `(AppData, Connection)` so callers don't have to
/// re-load the data when they also need credentials.
pub(crate) fn find_connection(
    connection_id: &str,
) -> Result<(crate::models::AppData, Connection), String> {
    let data = storage::load_data()?;
    let conn = data
        .connections
        .iter()
        .find(|c| c.id == connection_id)
        .ok_or_else(|| "Connection not found".to_string())?
        .clone();
    Ok((data, conn))
}

/// `find_connection`, with the folder a shell opened from the Files view starts
/// in instead of the connection's own. The folder goes through
/// `build_startup_command`, which quotes it; a line break in it would end that
/// command line early, so it is refused.
fn find_shell_connection(
    connection_id: &str,
    folder: Option<&str>,
) -> Result<(crate::models::AppData, Connection), String> {
    let (data, mut conn) = find_connection(connection_id)?;
    if let Some(folder) = folder {
        if folder.chars().any(char::is_control) {
            return Err(
                "A folder whose name holds a control character cannot be opened in a shell"
                    .to_string(),
            );
        }
        conn.remote_path = Some(folder.to_string());
    }
    Ok((data, conn))
}

/// The user name and password typed in the pane of a direct connection saved
/// without a credential. Kept only for the session's reconnects, never stored
/// or logged: no `Debug`, so it cannot be printed by accident.
#[derive(Clone, serde::Deserialize)]
pub struct AskedLogin {
    pub username: String,
    pub password: String,
}

/// What a direct connection without a credential says where nobody typed a login.
pub(crate) const NO_CREDENTIAL: &str =
    "This connection has no credential: it asks for a user name and password when a terminal \
     opens it. Transfers, the Files view and scripts need a saved credential: pick one in the \
     connection's form.";

/// The endpoint of a direct connection, through its proxy command if any. One
/// with no credential logs in with what was typed in its pane, if anything was.
fn direct_target(
    data: &AppData,
    conn: &Connection,
    login: Option<&AskedLogin>,
) -> Result<Endpoint, String> {
    let endpoint = match (
        conn.credential_id.as_deref().filter(|id| !id.is_empty()),
        login,
    ) {
        (Some(cred_id), _) => resolve_endpoint(&data.credentials, &conn.host, conn.port, cred_id)?,
        (None, Some(login)) => asked_endpoint(&conn.host, conn.port, login)?,
        (None, None) => return Err(NO_CREDENTIAL.to_string()),
    };
    Ok(endpoint
        .through(conn.proxy_command.as_deref())
        .recorded_as(conn.host_key_alias.as_deref()))
}

/// A password login as typed in the pane. A blank user name was refused there.
fn asked_endpoint(host: &str, port: u16, login: &AskedLogin) -> Result<Endpoint, String> {
    let username = login.username.trim();
    if username.is_empty() {
        return Err("Type a user name to log in".to_string());
    }
    Ok(Endpoint {
        host: crate::ssh_config::host_name_of(host)?,
        port,
        username: username.to_string(),
        auth: AuthMethod::Password(login.password.clone()),
        proxy_command: None,
        host_key_alias: None,
    })
}

/// The endpoint of `conn`'s jump host or SSH server, through its proxy command
/// if any: the proxy command always reaches the first hop.
fn gateway_endpoint(
    data: &AppData,
    conn: &Connection,
    host: &str,
    port: u16,
    cred_id: &str,
) -> Result<Endpoint, String> {
    Ok(resolve_endpoint(&data.credentials, host, port, cred_id)?
        .through(conn.proxy_command.as_deref()))
}

/// The jump host and target of a jump connection. The proxy command, if any,
/// reaches the jump host.
fn jump_endpoints(data: &AppData, conn: &Connection) -> Result<(Endpoint, Endpoint), String> {
    let ConnectionKind::JumpShell {
        gateway_host,
        gateway_port,
        gateway_credential_id,
        destination_host,
        destination_port,
    } = &conn.kind
    else {
        return Err("This is not a jump host connection".to_string());
    };
    let dest_cred_id = conn
        .credential_id
        .as_deref()
        .ok_or("Jump host connection requires a target credential")?;
    let gateway = gateway_endpoint(
        data,
        conn,
        gateway_host,
        *gateway_port,
        gateway_credential_id,
    )?;
    let destination = resolve_endpoint(
        &data.credentials,
        destination_host,
        *destination_port,
        dest_cred_id,
    )?
    .recorded_as(conn.host_key_alias.as_deref());
    Ok((gateway, destination))
}

/// An authenticated session to a connection's shell host: the host itself
/// for a direct connection, the target behind the jump host otherwise.
pub(crate) struct ConnectedSession {
    pub session: ssh2::Session,
    pub destination_label: String,
}

/// Open an authenticated session for SCP or a script run. `feature` names
/// the caller in the error a local forward gets.
pub(crate) fn connect_session(
    data: &crate::models::AppData,
    conn: &Connection,
    feature: &str,
) -> Result<ConnectedSession, String> {
    match &conn.kind {
        ConnectionKind::Direct => {
            let target = direct_target(data, conn, None)?;
            let session =
                open_authenticated_session(&target, conn.verbosity, conn.extra_args.as_deref())?;
            Ok(ConnectedSession {
                session,
                destination_label: destination_label(None, &target),
            })
        }
        ConnectionKind::JumpShell { .. } => {
            let (gateway, destination) = jump_endpoints(data, conn)?;
            let session = open_authenticated_session_via(
                Some(&gateway),
                &destination,
                conn.verbosity,
                conn.extra_args.as_deref(),
            )?;
            Ok(ConnectedSession {
                session,
                destination_label: destination_label(Some(&gateway), &destination),
            })
        }
        ConnectionKind::PortForward { .. }
        | ConnectionKind::RemoteForward { .. }
        | ConnectionKind::DynamicForward { .. }
        | ConnectionKind::LegacyTunnel { .. } => Err(format!(
            "{} is only available for direct and jump host connections",
            feature
        )),
    }
}

/// What a terminal of `conn` logs in with: the jump host if any, the target and the
/// options. For what would use the login such a terminal has open.
/// `user@host:port`, and the jump host it goes through.
pub(crate) fn destination_label(gateway: Option<&Endpoint>, target: &Endpoint) -> String {
    let label = format!("{}@{}", target.username, target.addr());
    match gateway {
        None => label,
        Some(gateway) => format!("{} via {}", label, gateway.addr()),
    }
}

pub(crate) fn terminal_login(
    data: &crate::models::AppData,
    conn: &Connection,
) -> Option<(Option<Endpoint>, Endpoint, ShellOptions)> {
    let opts = shell_options(conn, &data.settings, false);
    match &conn.kind {
        ConnectionKind::Direct => Some((None, direct_target(data, conn, None).ok()?, opts)),
        ConnectionKind::JumpShell { .. } => {
            let (gateway, destination) = jump_endpoints(data, conn).ok()?;
            Some((Some(gateway), destination, opts))
        }
        _ => None,
    }
}

/// A shell connection's options, with its overrides applied over `settings`.
/// `new_login` is for a terminal that is to have a login of its own.
fn shell_options(conn: &Connection, settings: &AppSettings, new_login: bool) -> ShellOptions {
    ShellOptions {
        verbosity: conn.verbosity,
        extra_args: conn.extra_args.clone(),
        startup_command: build_startup_command(
            conn.remote_path.as_deref(),
            conn.login_command.as_deref(),
        ),
        env: conn.env.clone(),
        keepalive_interval: conn
            .keepalive_interval
            .unwrap_or(settings.keepalive_interval),
        cancelled: None,
        agent_forwarding: conn.agent_forwarding,
        share_login: settings.share_logins && !new_login,
    }
}

fn reconnect_policy(conn: &Connection, settings: &AppSettings) -> ReconnectPolicy {
    ReconnectPolicy {
        enabled: conn.auto_reconnect.unwrap_or(settings.auto_reconnect),
        max_attempts: settings.reconnect_max_attempts,
    }
}

/// Open the shell of a saved connection again after it dropped. It reads the
/// connection and its credentials afresh, so a changed password or edited
/// host applies, and a connection deleted meanwhile stops the retries.
///
/// A login that needs answers asks in the session's pane again, on `output`.
/// The prompt belongs to this thread, the one `reconnect::run_attempt` started
/// for this attempt, and `cancelled` ends it.
fn reopen_shell(
    connection_id: &str,
    folder: Option<&str>,
    cancelled: std::sync::Arc<std::sync::atomic::AtomicBool>,
    output: &SessionOutput,
    login: Option<&AskedLogin>,
    new_login: bool,
) -> Result<OpenShell, String> {
    let _prompts = PromptScope::enter(output, Some(cancelled.clone()));
    let (data, conn) = find_shell_connection(connection_id, folder)?;
    let opts = ShellOptions {
        cancelled: Some(cancelled),
        ..shell_options(&conn, &data.settings, new_login)
    };
    match &conn.kind {
        ConnectionKind::Direct => open_shell(&direct_target(&data, &conn, login)?, &opts),
        ConnectionKind::JumpShell { .. } => {
            let (gateway, destination) = jump_endpoints(&data, &conn)?;
            open_jump_shell(&gateway, &destination, &opts)
        }
        _ => Err(format!(
            "{} is no longer a direct or jump host connection",
            conn.name
        )),
    }
}

/// What a shell session of `conn` does beyond its first connection.
fn shell_resilience(
    conn: &Connection,
    folder: Option<String>,
    settings: &AppSettings,
    session_id: &str,
    output: SessionOutput,
    login: Option<AskedLogin>,
    new_login: bool,
) -> ShellResilience {
    let (policy_id, reopen_id) = (conn.id.clone(), conn.id.clone());
    let fallback = reconnect_policy(conn, settings);
    ShellResilience {
        policy: std::sync::Arc::new(move || match find_connection(&policy_id) {
            Ok((data, conn)) => reconnect_policy(&conn, &data.settings),
            Err(_) => fallback,
        }),
        // A shell opened at a folder comes back there.
        reopen: std::sync::Arc::new(move |cancelled| {
            reopen_shell(
                &reopen_id,
                folder.as_deref(),
                cancelled,
                &output,
                login.as_ref(),
                new_login,
            )
        }),
        log: SessionLogPlan::resolve(conn, settings, session_id),
    }
}

/// Open a session for `connection_id`. Shell output is streamed to
/// `on_output` as raw bytes; errors and the close notification arrive on the
/// same channel as JSON `OutputEvent`s (see `crate::ssh::OutputEvent`), so
/// they stay ordered with the bytes.
///
/// Connecting does blocking network I/O (TCP connect, handshake, auth), so
/// it runs on the blocking thread pool rather than the async runtime.
#[tauri::command]
pub async fn ssh_connect(
    app: tauri::AppHandle,
    window: tauri::Window,
    connection_id: String,
    remote_path: Option<String>,
    on_output: Channel<InvokeResponseBody>,
    login: Option<AskedLogin>,
    new_login: Option<bool>,
) -> Result<String, CommandError> {
    let new_login = new_login.unwrap_or(false);
    let session_id = uuid::Uuid::new_v4().to_string();
    // The session belongs to the window that asked, until a move hands it on.
    let on_output = SessionOutput::new(on_output, window.label());
    let page = tauri::Manager::state::<SshState>(&app).page(window.label());
    let id = session_id.clone();

    // The session registers itself (via `SessionContext::register`) before
    // its worker thread starts, so nothing is inserted here. The data is read
    // in here too: loading waits for the data lock.
    blocking(move || {
        let (data, conn) = find_shell_connection(&connection_id, remote_path.as_deref())?;
        let opts = shell_options(&conn, &data.settings, new_login);
        let resilience = shell_resilience(
            &conn,
            remote_path,
            &data.settings,
            &id,
            on_output.clone(),
            login.clone(),
            new_login,
        );
        let ctx = SessionContext {
            app,
            connection_id,
            session_id: id,
            output: on_output,
            page,
        };
        match &conn.kind {
        ConnectionKind::Direct => {
            start_shell_session(None, direct_target(&data, &conn, login.as_ref())?, opts, ctx, resilience)
        }
        ConnectionKind::PortForward {
            gateway_host,
            gateway_port,
            gateway_credential_id,
            bind_address,
            local_port,
            destination_host,
            destination_port,
        } => {
            let gateway = gateway_endpoint(
                &data,
                &conn,
                gateway_host,
                *gateway_port,
                gateway_credential_id,
            )?
            .recorded_as(conn.host_key_alias.as_deref());
            start_port_forward(
                gateway,
                listen_addr(bind_address.as_deref(), *local_port)?,
                destination_host.clone(),
                *destination_port,
                conn.verbosity,
                ctx,
            )
        }
        ConnectionKind::JumpShell { .. } => {
            let (gateway, destination) = jump_endpoints(&data, &conn)?;
            start_shell_session(Some(gateway), destination, opts, ctx, resilience)
        }
        ConnectionKind::RemoteForward {
            gateway_host,
            gateway_port,
            gateway_credential_id,
            remote_port,
            destination_host,
            destination_port,
        } => {
            let gateway = gateway_endpoint(
                &data,
                &conn,
                gateway_host,
                *gateway_port,
                gateway_credential_id,
            )?
            .recorded_as(conn.host_key_alias.as_deref());
            crate::forwards::start_remote_forward(
                gateway,
                *remote_port,
                destination_host.clone(),
                *destination_port,
                conn.verbosity,
                ctx,
            )
        }
        ConnectionKind::DynamicForward {
            gateway_host,
            gateway_port,
            gateway_credential_id,
            bind_address,
            local_port,
        } => {
            let gateway = gateway_endpoint(
                &data,
                &conn,
                gateway_host,
                *gateway_port,
                gateway_credential_id,
            )?
            .recorded_as(conn.host_key_alias.as_deref());
            crate::forwards::start_dynamic_forward(
                gateway,
                listen_addr(bind_address.as_deref(), *local_port)?,
                conn.verbosity,
                ctx,
            )
        }
        ConnectionKind::LegacyTunnel { .. } => Err(
            "Legacy tunnel connection encountered after migration. Please re-save this connection."
                .to_string(),
        ),
    }
    })
    .await?;
    Ok(session_id)
}

/// The bytes `ssh_write` sends. Input is text, except a mouse report in the
/// classic encoding: a coordinate past column 95 is a byte above 127, which is
/// not UTF-8, so xterm hands the report over as one char per byte (`binary`).
fn input_bytes(data: String, binary: bool) -> Result<Vec<u8>, String> {
    if !binary {
        return Ok(data.into_bytes());
    }
    data.chars()
        .map(|c| u8::try_from(c).map_err(|_| "Binary input must be one byte per character"))
        .collect::<Result<_, _>>()
        .map_err(str::to_string)
}

#[tauri::command]
pub fn ssh_write(
    state: tauri::State<'_, SshState>,
    session_id: String,
    data: String,
    binary: Option<bool>,
) -> Result<(), CommandError> {
    let bytes = input_bytes(data, binary.unwrap_or(false))?;
    let handle = state.sessions.get(&session_id).ok_or("Session not found")?;
    Ok(handle.send(SessionMsg::Write(bytes))?)
}

/// The terminal has taken `bytes` of a session's output. See `OUTPUT_PAUSE_BYTES`.
/// A number that is not a count is refused before it gets here, and one too big
/// only clears the count.
#[tauri::command]
pub fn ssh_output_ack(
    state: tauri::State<'_, SshState>,
    session_id: String,
    bytes: u64,
) -> Result<(), CommandError> {
    let handle = state.sessions.get(&session_id).ok_or("Session not found")?;
    handle.ack_output(bytes);
    Ok(())
}

#[tauri::command]
pub fn ssh_resize(
    state: tauri::State<'_, SshState>,
    session_id: String,
    cols: u32,
    rows: u32,
) -> Result<(), CommandError> {
    let handle = state.sessions.get(&session_id).ok_or("Session not found")?;
    Ok(handle.send(SessionMsg::Resize { cols, rows })?)
}

/// Send a session's output to `on_output`, made by the calling window, which
/// takes the session over: a tab moved to another window keeps its connection.
/// The old window's channel gets `moved` as its last message.
#[tauri::command]
pub fn ssh_attach_output(
    state: tauri::State<'_, SshState>,
    window: tauri::Window,
    session_id: String,
    on_output: Channel<InvokeResponseBody>,
) -> Result<(), CommandError> {
    let handle = state.sessions.get(&session_id).ok_or("Session not found")?;
    let output = handle.output().ok_or("This session's output cannot move")?;
    output.attach(on_output, window.label());
    Ok(())
}

/// The sessions windows other than the calling one hold, as the connection of each:
/// closing the main window ends them too, and Disconnect there closes them.
#[tauri::command]
pub fn ssh_sessions_elsewhere(
    state: tauri::State<'_, SshState>,
    window: tauri::Window,
) -> Vec<String> {
    state.sessions_elsewhere(window.label())
}

#[tauri::command]
pub fn ssh_disconnect(
    state: tauri::State<'_, SshState>,
    session_id: String,
) -> Result<(), CommandError> {
    if let Some((_, handle)) = state.sessions.remove(&session_id) {
        let _ = handle.send(SessionMsg::Disconnect);
    }
    Ok(())
}

/// Retry a dropped shell now, in its own pane. Does nothing while its
/// connection is up.
#[tauri::command]
pub fn ssh_reconnect(
    state: tauri::State<'_, SshState>,
    session_id: String,
) -> Result<(), CommandError> {
    let handle = state.sessions.get(&session_id).ok_or("Session not found")?;
    Ok(handle.send(SessionMsg::Reconnect)?)
}

/// Stop retrying a dropped shell. Its pane stays, and `ssh_reconnect` can
/// still bring it back.
#[tauri::command]
pub fn ssh_cancel_reconnect(
    state: tauri::State<'_, SshState>,
    session_id: String,
) -> Result<(), CommandError> {
    let handle = state.sessions.get(&session_id).ok_or("Session not found")?;
    Ok(handle.send(SessionMsg::CancelReconnect)?)
}

/// Let the next connection to `host:port` replace its recorded keys with the
/// key whose fingerprint the user was shown, and with no other.
#[tauri::command]
pub fn ssh_trust_host_key(
    host: String,
    port: u16,
    fingerprint: String,
) -> Result<(), CommandError> {
    Ok(crate::ssh::known_hosts::trust(&host, port, &fingerprint)?)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ssh::MAIN_WINDOW;

    fn direct() -> Connection {
        Connection::new(
            "web".to_string(),
            "web.example".to_string(),
            22,
            None,
            ConnectionKind::Direct,
        )
    }

    #[test]
    fn typed_input_is_sent_as_utf8_and_a_mouse_report_byte_for_byte() {
        assert_eq!(
            input_bytes("\u{e9}\r".to_string(), false).unwrap(),
            [0xc3, 0xa9, b'\r']
        );
        // A click at column 150: 150 + 32 = 182, one byte and not UTF-8's two.
        assert_eq!(
            input_bytes("\u{1b}[M \u{b6}$".to_string(), true).unwrap(),
            [0x1b, b'[', b'M', b' ', 0xb6, b'$']
        );
        assert_eq!(input_bytes("\u{ff}".to_string(), true).unwrap(), [0xff]);
        assert!(input_bytes("\u{100}".to_string(), true).is_err());
    }

    #[test]
    fn keepalive_comes_from_the_settings_unless_the_connection_overrides_it() {
        let settings = AppSettings {
            keepalive_interval: 45,
            ..AppSettings::default()
        };
        assert_eq!(
            shell_options(&direct(), &settings, false).keepalive_interval,
            45
        );
        for interval in [0, 10] {
            let conn = Connection {
                keepalive_interval: Some(interval),
                ..direct()
            };
            assert_eq!(
                shell_options(&conn, &settings, false).keepalive_interval,
                interval
            );
        }
    }

    #[test]
    fn a_terminal_shares_a_login_unless_the_setting_or_the_terminal_says_no() {
        for (share_logins, new_login, shares) in [
            (true, false, true),
            (true, true, false),
            (false, false, false),
        ] {
            let settings = AppSettings {
                share_logins,
                ..AppSettings::default()
            };
            assert_eq!(
                shell_options(&direct(), &settings, new_login).share_login,
                shares
            );
        }
    }

    #[test]
    fn auto_reconnect_comes_from_the_settings_unless_the_connection_overrides_it() {
        let on = AppSettings {
            auto_reconnect: true,
            reconnect_max_attempts: 7,
            ..AppSettings::default()
        };
        let off = AppSettings {
            auto_reconnect: false,
            ..on.clone()
        };
        assert!(reconnect_policy(&direct(), &on).enabled);
        assert!(!reconnect_policy(&direct(), &off).enabled);
        assert_eq!(reconnect_policy(&direct(), &on).max_attempts, 7);

        let forced = |auto_reconnect| Connection {
            auto_reconnect: Some(auto_reconnect),
            ..direct()
        };
        assert!(reconnect_policy(&forced(true), &off).enabled);
        assert!(!reconnect_policy(&forced(false), &on).enabled);
    }

    #[test]
    fn a_key_path_under_home_is_expanded_and_an_absolute_one_kept() {
        crate::storage::test_support::with_isolated_data_dir(|| {
            let key_path = |path: &str| {
                let cred = Credential::new(
                    "key".to_string(),
                    "me".to_string(),
                    CredentialKind::SshKey {
                        private_key_path: Some(path.to_string()),
                        private_key: None,
                        passphrase: None,
                    },
                );
                let id = cred.id.clone();
                match resolve_credential(&[cred], &id).unwrap().1 {
                    AuthMethod::Key { path, .. } => path,
                    _ => panic!("not a key file"),
                }
            };
            let home = dirs::home_dir().unwrap();
            assert_eq!(key_path("~/x"), home.join("x").to_string_lossy());
            assert_eq!(key_path("/keys/id_ed25519"), "/keys/id_ed25519");
        });
    }

    #[test]
    fn an_agent_credential_passes_on_its_pinned_key() {
        crate::storage::test_support::with_isolated_data_dir(|| {
            let pinned = |key_fingerprint: Option<&str>| {
                let cred = Credential::new(
                    "agent".to_string(),
                    "me".to_string(),
                    CredentialKind::Agent {
                        key_fingerprint: key_fingerprint.map(str::to_string),
                        key_comment: None,
                    },
                );
                let id = cred.id.clone();
                match resolve_credential(&[cred], &id).unwrap().1 {
                    AuthMethod::Agent { key_fingerprint } => key_fingerprint,
                    _ => panic!("not the agent"),
                }
            };
            assert_eq!(pinned(Some("SHA256:x")).as_deref(), Some("SHA256:x"));
            assert_eq!(pinned(None), None);
        });
    }

    #[test]
    fn a_shell_opened_at_a_folder_starts_there_and_refuses_a_control_character() {
        crate::storage::test_support::with_isolated_data_dir(|| {
            let mut conn = direct();
            conn.remote_path = Some("/srv/saved".to_string());
            conn.login_command = Some("tmux".to_string());
            let id = conn.id.clone();
            crate::storage::with_data_mut(|data| {
                data.connections.push(conn);
                Ok(())
            })
            .unwrap();
            let start = |folder: Option<&str>| {
                let (data, conn) = find_shell_connection(&id, folder)?;
                Ok::<_, String>(shell_options(&conn, &data.settings, false).startup_command)
            };
            assert_eq!(
                start(None).unwrap().as_deref(),
                Some("cd '/srv/saved' && tmux")
            );
            assert_eq!(
                start(Some("/var/log/it's here")).unwrap().as_deref(),
                Some("cd '/var/log/it'\\''s here' && tmux")
            );
            assert!(start(Some("/tmp/a\nrm -rf ~")).is_err());
            assert!(start(Some("/tmp/\u{1b}[2J")).is_err());
        });
    }

    #[test]
    fn a_reconnect_goes_back_to_the_folder_the_shell_was_opened_at() {
        crate::storage::test_support::with_isolated_data_dir(|| {
            let conn = direct();
            crate::storage::with_data_mut(|data| {
                data.connections.push(conn.clone());
                Ok(())
            })
            .unwrap();
            let settings = AppSettings::default();
            // Only the folder check refuses this one, so its message shows the folder reached the reopen.
            let resilience = shell_resilience(
                &conn,
                Some("/tmp/\u{7}".to_string()),
                &settings,
                "s1",
                SessionOutput::new(Channel::new(|_| Ok(())), MAIN_WINDOW),
                None,
                false,
            );
            match (resilience.reopen)(Default::default()) {
                Err(error) => assert!(error.contains("control character"), "{error}"),
                Ok(_) => panic!("reopened"),
            }
        });
    }

    #[test]
    fn a_deleted_connection_is_not_reopened() {
        crate::storage::test_support::with_isolated_data_dir(|| {
            let output = SessionOutput::new(Channel::new(|_| Ok(())), MAIN_WINDOW);
            let error = reopen_shell("gone", None, Default::default(), &output, None, false)
                .err()
                .unwrap();
            assert_eq!(error, "Connection not found");
            assert!(!crate::ssh::reconnect::is_retryable_connect_error(&error));
        });
    }
}

/// A keyboard-interactive login surviving a reconnect, against a real server.
/// A plain `cargo test` skips these, and CI's live job has no such server: the
/// E2E suite covers this path there (spec 14). Needs `server-e` from
/// `docker/docker-compose.yml`:
///
/// ```text
/// SSIX_LIVE_KBDINT_SSH=127.0.0.1:2205 SSIX_LIVE_KBDINT_USER=usere \
/// SSIX_LIVE_KBDINT_PASSWORD=passe cargo test live_reopen -- --ignored --test-threads=1
/// ```
#[cfg(test)]
mod live {
    use super::*;
    use crate::ssh::auth_prompt;
    use crate::ssh::reconnect::is_retryable_connect_error;
    use crate::ssh::MAIN_WINDOW;
    use crate::storage::test_support::with_isolated_data_dir;
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::{Arc, Mutex};
    use std::time::{Duration, Instant};

    /// `Some` when a keyboard-interactive server is configured: its address
    /// and the user and answer it wants.
    fn server() -> Option<(String, u16, String, String)> {
        let addr = std::env::var("SSIX_LIVE_KBDINT_SSH").ok()?;
        let (host, port) = addr.rsplit_once(':').expect("host:port");
        Some((
            host.to_string(),
            port.parse().expect("port"),
            std::env::var("SSIX_LIVE_KBDINT_USER").ok()?,
            std::env::var("SSIX_LIVE_KBDINT_PASSWORD").ok()?,
        ))
    }

    /// Save a connection to that server, with a password it would never see.
    fn save_connection(host: String, port: u16, username: String) -> String {
        let credential = Credential::new(
            "kbdint".to_string(),
            username,
            CredentialKind::Password {
                password: "not-the-answer".to_string(),
            },
        );
        let connection = Connection::new(
            "kbdint".to_string(),
            host,
            port,
            Some(credential.id.clone()),
            ConnectionKind::Direct,
        );
        let id = connection.id.clone();
        crate::storage::with_data_mut(|data| {
            data.credentials.push(credential);
            data.connections.push(connection);
            Ok(())
        })
        .unwrap();
        id
    }

    /// A pane's channel: its events land in a list, and `respond` sees each
    /// prompt's id.
    fn pane(
        respond: impl Fn(String) + Send + Sync + 'static,
    ) -> (SessionOutput, Arc<Mutex<Vec<serde_json::Value>>>) {
        let events = Arc::new(Mutex::new(Vec::new()));
        let seen = events.clone();
        let channel = Channel::new(move |body| {
            if let InvokeResponseBody::Json(json) = body {
                let event: serde_json::Value = serde_json::from_str(&json).unwrap();
                if event["kind"] == "auth_prompt" {
                    respond(event["prompt_id"].as_str().unwrap().to_string());
                }
                seen.lock().unwrap().push(event);
            }
            Ok(())
        });
        (SessionOutput::new(channel, MAIN_WINDOW), events)
    }

    fn kinds(events: &Mutex<Vec<serde_json::Value>>) -> Vec<String> {
        events
            .lock()
            .unwrap()
            .iter()
            .map(|event| event["kind"].as_str().unwrap().to_string())
            .collect()
    }

    /// `reopen_shell` runs on whatever thread `run_attempt` starts, so a thread
    /// of its own here is the real situation, not a convenience.
    #[test]
    #[ignore = "needs a keyboard-interactive server (SSIX_LIVE_KBDINT_SSH)"]
    fn live_reopen_asks_in_the_pane_again() {
        let Some((host, port, username, answer)) = server() else {
            return;
        };
        with_isolated_data_dir(|| {
            let id = save_connection(host, port, username);
            let (output, events) = pane(move |prompt_id| {
                let answer = answer.clone();
                std::thread::spawn(move || {
                    auth_prompt::answer(&prompt_id, vec![answer]).unwrap();
                });
            });
            let shell = std::thread::spawn(move || {
                reopen_shell(&id, None, Default::default(), &output, None, false)
            })
            .join()
            .unwrap();
            assert!(shell.is_ok(), "{:?}", shell.err());
            assert_eq!(kinds(&events), ["auth_prompt", "auth_prompt_closed"]);
        });
    }

    /// What Cancel on the reconnect bar and closing the pane do: nothing else
    /// answers this prompt, so a wait that did not notice would last minutes.
    #[test]
    #[ignore = "needs a keyboard-interactive server (SSIX_LIVE_KBDINT_SSH)"]
    fn live_reopen_ends_a_waiting_prompt_when_cancelled() {
        let Some((host, port, username, _)) = server() else {
            return;
        };
        with_isolated_data_dir(|| {
            let id = save_connection(host, port, username);
            let cancelled = Arc::new(AtomicBool::new(false));
            let flag = cancelled.clone();
            let (output, events) = pane(move |_| flag.store(true, Ordering::SeqCst));
            let started = Instant::now();
            let error = std::thread::spawn(move || {
                reopen_shell(&id, None, cancelled, &output, None, false)
            })
            .join()
            .unwrap()
            .err()
            .expect("cancelled");
            assert_eq!(error, auth_prompt::CANCELLED);
            assert!(!is_retryable_connect_error(&error));
            assert!(started.elapsed() < Duration::from_secs(10));
            assert_eq!(kinds(&events), ["auth_prompt", "auth_prompt_closed"]);
        });
    }

    /// The prompt's own Cancel button, and a wrong answer: both stop the
    /// reconnect rather than asking again.
    #[test]
    #[ignore = "needs a keyboard-interactive server (SSIX_LIVE_KBDINT_SSH)"]
    fn live_reopen_fails_for_good_on_cancel_and_on_a_wrong_answer() {
        let Some((host, port, username, _)) = server() else {
            return;
        };
        with_isolated_data_dir(|| {
            let id = save_connection(host, port, username);
            let (output, _) = pane(|prompt_id| auth_prompt::cancel(&prompt_id));
            let cancel_id = id.clone();
            let error = std::thread::spawn(move || {
                reopen_shell(&cancel_id, None, Default::default(), &output, None, false)
            })
            .join()
            .unwrap()
            .err()
            .expect("cancelled");
            assert_eq!(error, auth_prompt::CANCELLED);

            let (output, _) = pane(|prompt_id| {
                std::thread::spawn(move || {
                    auth_prompt::answer(&prompt_id, vec!["wrong".to_string()]).unwrap();
                });
            });
            let error = std::thread::spawn(move || {
                reopen_shell(&id, None, Default::default(), &output, None, false)
            })
            .join()
            .unwrap()
            .err()
            .expect("refused");
            assert!(error.to_lowercase().contains("auth"), "{error}");
            assert!(!is_retryable_connect_error(&error), "{error}");
        });
    }
}
