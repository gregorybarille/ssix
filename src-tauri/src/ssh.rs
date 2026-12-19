//! SSH sessions on top of `ssh2`: interactive shells and jump host bridging.
//! Local forwards (`ssh -L`) build on the helpers here from `crate::forwards`.
//!
//! Every live terminal or forward is one OS thread. The command layer talks to it through
//! a [`SessionHandle`] — an mpsc queue plus a wake-up pipe — so a keystroke
//! wakes the worker immediately instead of waiting for a poll tick. Workers
//! sleep in `poll(2)` on the SSH socket and the wake pipe, so an idle session
//! costs nothing. Terminal output goes to the webview over a Tauri
//! [`Channel`] as raw bytes: no JSON on the hot path.
//!
//! All sessions (direct, jump host, target behind a jump host, SSH server of a
//! forward) go through
//! [`open_authenticated_session_over_stream`], which enforces a connect
//! timeout, a libssh2 setup timeout and host-key verification. A
//! connection's verbosity adds `ssh -v` style lines to the Logs view along
//! the way (see `crate::ssh::debug`).
//!
//! A shell's worker also watches for a dead connection (keepalives, see
//! [`KeepaliveWatchdog`]), reconnects in place (`crate::ssh::reconnect`) and writes
//! the session log (`crate::ssh::session_log`).

use std::io::{self, Read, Write};
use std::net::{Shutdown, SocketAddr, TcpStream, ToSocketAddrs};
use std::path::Path;
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError, Sender, TryRecvError};
use std::sync::Arc;
use std::thread;
use std::time::{Duration, Instant};

use ssh2::Session;

use crate::commands::ssh_keygen::{shell_single_quote, unix_single_quote};
use crate::ssh::debug::{host_key_type_name, SshDebug};
use crate::ssh::reconnect::{
    reconnect_delay, AttemptCount, OpenAttempt, ReconnectPolicy, Recovery,
};
use crate::ssh::session_log::{LogEntry, LogEvent, LogWriter, SessionLogPlan};
use tauri::ipc::{Channel, InvokeResponseBody};
use tauri::{AppHandle, Manager};

pub(crate) mod agent;
mod auth;
pub(crate) use auth::read_key_head;
pub(crate) mod auth_prompt;
mod control;
pub(crate) mod debug;
pub(crate) mod env;
pub(crate) mod known_hosts;
pub(crate) mod libssh2_ext;
pub(crate) mod login_wait;
mod output;
pub(crate) mod proxy;
pub(crate) mod reconnect;
pub(crate) mod remote_script;
pub(crate) mod session_log;
mod shared;
mod shell;
mod transport;
mod tunnel;

pub(crate) use auth::*;
pub use control::*;
pub use output::*;
pub(crate) use shared::{beside_terminals, OnALogin};
pub use shell::*;
pub(crate) use transport::*;
pub(crate) use tunnel::*;

/// Most bytes read from each output of a short command on a server: one that
/// never stops sending must not fill the memory.
pub(crate) const SHORT_OUTPUT_MAX: u64 = 64 * 1024;

/// Up to [`SHORT_OUTPUT_MAX`] bytes of `from`, as text. Past them the rest is
/// left unread: the channel has not reached its end then.
pub(crate) fn read_short(from: impl Read) -> String {
    let mut bytes = Vec::new();
    let _ = from.take(SHORT_OUTPUT_MAX).read_to_end(&mut bytes);
    String::from_utf8_lossy(&bytes).into_owned()
}

/// TCP connect timeout for every outbound connection (direct host or gateway).
const CONNECT_TIMEOUT: Duration = Duration::from_secs(10);
/// libssh2 timeout for blocking calls during setup (handshake, auth, channel open).
pub(crate) const SESSION_TIMEOUT_MS: u32 = 15_000;
/// Idle wait per [`SHARED_WAIT_READERS`] threads reading the same session.
pub(crate) const SHARED_WAIT_STEP: Duration = Duration::from_millis(10);
const SHARED_WAIT_READERS: usize = 8;
/// How long after its last byte a tunnel still counts as in use.
const TUNNEL_IN_USE_FOR: Duration = Duration::from_secs(10);
/// Longest an idle worker waits for socket readiness before re-checking its queue.
const WAIT_MAX: Duration = Duration::from_millis(250);
/// Cap on bytes coalesced into one output message.
const OUTPUT_COALESCE_MAX: usize = 256 * 1024;
/// Output the terminal has not caught up with, at which a shell stops reading
/// more. The SSH window then pushes back on the server. xterm throws away what it
/// is given above 50 MB; the frontend's own buffer adds up to 4 MB on top of this.
/// Kept small because all of it still scrolls past after a Ctrl+C.
const OUTPUT_PAUSE_BYTES: u64 = 1024 * 1024;
// "Call again later", and the answer to waiting for a channel to close
// before the server's EOF; ssh2 surfaces both as `ErrorCode::Session`.
use libssh2_sys::{LIBSSH2_ERROR_EAGAIN, LIBSSH2_ERROR_INVAL};
/// Unanswered keepalive intervals before a session counts as dead, as with
/// OpenSSH's default `ServerAliveCountMax`.
const KEEPALIVE_MAX_MISSED: u32 = 3;
/// How often a jump host bridge with bytes waiting sends a keepalive.
const BRIDGE_KEEPALIVE_SECS: u32 = 30;
/// libssh2 sends no more often than this, whatever the configured interval.
const KEEPALIVE_MIN_INTERVAL_SECS: u32 = 2;
/// Puts a terminal back to normal after a shell vanished mid-program: leaves
/// the alternate screen, resets modes and turns off mouse reporting. The
/// remote can no longer do any of it, and it would hide the error, the
/// scrollback and the new prompt.
///
/// xterm.js restores the saved cursor on `?1049l` even when the normal screen
/// is already showing, which would send the cursor to the top left of a plain
/// prompt. `ESC 7` first saves where it is: on the normal screen the restore
/// then goes nowhere, and on the alternate screen the save lands on that
/// screen's own record, so the normal screen's position still comes back.
const TERMINAL_RESTORE: &[u8] =
    b"\x1b7\x1b[?1049l\x1b[!p\x1b[?1000l\x1b[?1002l\x1b[?1003l\x1b[?1006l\x1b[?2004l";

#[derive(Clone, Hash)]
pub enum AuthMethod {
    Password(String),
    Key {
        path: String,
        passphrase: Option<String>,
    },
    KeyMemory {
        private_key: String,
        passphrase: Option<String>,
    },
    /// Keys held by the SSH agent, FIDO2 keys included (see `crate::ssh::agent`):
    /// only the one with this `SHA256:` fingerprint when set, else every one.
    Agent {
        key_fingerprint: Option<String>,
    },
}

/// Where to connect and as whom.
#[derive(Clone, Hash)]
pub struct Endpoint {
    pub host: String,
    pub port: u16,
    pub username: String,
    pub auth: AuthMethod,
    /// OpenSSH-style `ProxyCommand` used instead of a TCP connection; set
    /// on the first hop only (see `crate::ssh::proxy`).
    pub proxy_command: Option<String>,
    /// The connection's `host_key_alias`, on its own SSH server only.
    pub host_key_alias: Option<String>,
}

impl Endpoint {
    pub fn addr(&self) -> String {
        format!("{}:{}", self.host, self.port)
    }

    /// This endpoint with its host key recorded under `alias`, when there is one.
    pub fn recorded_as(mut self, alias: Option<&str>) -> Self {
        self.host_key_alias = alias
            .map(str::trim)
            .filter(|a| !a.is_empty())
            .map(str::to_string);
        self
    }

    /// The host and port known_hosts holds this server's key under. An alias
    /// stands for the whole address, as OpenSSH's `HostKeyAlias` does, so it is
    /// looked up as a name on the default port.
    pub(crate) fn known_host(&self) -> (&str, u16) {
        match &self.host_key_alias {
            Some(alias) => (alias, 22),
            None => (&self.host, self.port),
        }
    }

    /// This endpoint reached through `proxy_command`, when there is one.
    pub fn through(mut self, proxy_command: Option<&str>) -> Self {
        self.proxy_command = proxy_command
            .map(str::trim)
            .filter(|c| !c.is_empty())
            .map(str::to_string);
        self
    }
}

/// Per-connection knobs for interactive shells.
#[derive(Clone, Default)]
pub struct ShellOptions {
    pub verbosity: u8,
    pub extra_args: Option<String>,
    pub startup_command: Option<String>,
    /// Set in the shell before `startup_command` runs.
    pub env: Vec<crate::models::EnvVar>,
    /// Seconds between SSH keepalives, 0 for none.
    pub keepalive_interval: u16,
    /// Set by a reconnect attempt's owner once nobody wants the result.
    pub cancelled: Option<Arc<AtomicBool>>,
    /// Let this shell's server use the local SSH agent (`ssh -A`).
    pub agent_forwarding: bool,
    /// Use the login of another terminal to the same place, and let others use
    /// this one's.
    pub share_login: bool,
}

impl ShellOptions {
    /// Not with an agent forwarded: libssh2 has one listener for its channels per
    /// session, which lives and dies with the shell that asked.
    fn shared(&self) -> bool {
        self.share_login && !self.agent_forwarding
    }
}

/// The window that started a session when it has no other: the main one.
pub const MAIN_WINDOW: &str = "main";

/// Session registry keyed by the UUID handed to the frontend on `ssh_connect`.
/// `DashMap` shards internally so sessions never contend on one lock.
/// Workers remove their own entry when they exit.
pub struct SshState {
    pub sessions: dashmap::DashMap<String, SessionHandle>,
    /// Counts each window's page loads, so a connect that was still on its
    /// way when its page reloaded is refused rather than left running.
    pages: dashmap::DashMap<String, u64>,
}

impl SshState {
    pub fn new() -> Self {
        Self {
            sessions: dashmap::DashMap::new(),
            pages: dashmap::DashMap::new(),
        }
    }

    pub fn page(&self, window: &str) -> u64 {
        self.pages.get(window).map_or(0, |page| *page)
    }

    /// Add a session begun on `window`'s page `page`. Inserted before the
    /// check, so a reload either sees it in the map or is seen here.
    pub fn register(
        &self,
        id: String,
        handle: SessionHandle,
        window: &str,
        page: u64,
    ) -> Result<(), String> {
        self.sessions.insert(id.clone(), handle);
        if self.page(window) != page {
            self.sessions.remove(&id);
            return Err("The window was reloaded while connecting".to_string());
        }
        Ok(())
    }

    /// End every shell and forward of `window`. For a page reload or a window
    /// closed: nothing can reach them any more, and a forward would keep its port.
    pub fn disconnect_window(&self, window: &str) {
        *self.pages.entry(window.to_string()).or_insert(0) += 1;
        let ids: Vec<String> = self
            .sessions
            .iter()
            .filter(|e| e.value().window() == window)
            .map(|e| e.key().clone())
            .collect();
        for id in ids {
            if let Some((_, handle)) = self.sessions.remove(&id) {
                let _ = handle.send(SessionMsg::Disconnect);
            }
        }
    }

    /// The connection of each session that belongs to a window other than `window`.
    pub fn sessions_elsewhere(&self, window: &str) -> Vec<String> {
        self.sessions
            .iter()
            .filter(|e| e.value().window() != window)
            .map(|e| e.value().connection_id.clone())
            .collect()
    }
}

pub(crate) fn build_startup_command(
    remote_path: Option<&str>,
    login_command: Option<&str>,
) -> Option<String> {
    let mut parts = Vec::new();
    if let Some(path) = remote_path.map(str::trim).filter(|path| !path.is_empty()) {
        // `~` only expands outside quotes; SCP and SFTP read it the same way.
        parts.push(match path.strip_prefix("~") {
            Some("") => "cd".to_string(),
            Some(rest) if rest.starts_with('/') => {
                format!("cd ~/{}", shell_single_quote(&rest[1..]))
            }
            // Windows has no such path with a backslash in it.
            _ if path.starts_with('/') => format!("cd {}", unix_single_quote(path)),
            _ => format!("cd {}", shell_single_quote(path)),
        });
    }
    if let Some(command) = login_command
        .map(str::trim)
        .filter(|command| !command.is_empty())
    {
        parts.push(command.to_string());
    }

    if parts.is_empty() {
        None
    } else {
        Some(parts.join(" && "))
    }
}

// ---------------------------------------------------------------------------
// Connecting and authenticating
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;
    use std::net::TcpListener;
    use std::sync::atomic::AtomicU8;

    /// A server that keeps sending is read up to the cap, not to its end.
    #[test]
    fn a_short_output_stops_at_its_cap() {
        let long = read_short(io::repeat(b'x').take(10 << 20));
        assert_eq!(long.len() as u64, SHORT_OUTPUT_MAX);
        assert_eq!(read_short(&b"ok\xff"[..]), "ok\u{fffd}");
    }

    #[cfg(unix)]
    mod live_io;
    #[cfg(unix)]
    mod live_shared;

    /// Nothing in common is the same on every try; a cut connection is not.
    #[test]
    fn a_handshake_with_no_algorithm_in_common_is_not_retried() {
        let error = |code| ssh2::Error::new(ssh2::ErrorCode::Session(code), "x");

        let none = handshake_error("h:22", &error(libssh2_sys::LIBSSH2_ERROR_KEX_FAILURE));
        let cut = handshake_error("h:22", &error(libssh2_sys::LIBSSH2_ERROR_SOCKET_DISCONNECT));

        assert!(none.contains("certificate host keys"), "{none}");
        assert!(
            none.contains("only arcfour, 3des, blowfish, cast128 or hmac-md5"),
            "{none}"
        );
        assert!(!crate::ssh::reconnect::is_retryable_connect_error(&none));
        assert!(crate::ssh::reconnect::is_retryable_connect_error(&cut));
    }

    #[test]
    fn test_ssh_state_new() {
        let state = SshState::new();
        assert!(state.sessions.is_empty());
    }

    #[test]
    fn test_ssh_state_insert_and_remove() {
        let state = SshState::new();
        let (handle, _control) = control_channel().unwrap();

        state.sessions.insert("test-session".to_string(), handle);
        assert_eq!(state.sessions.len(), 1);
        assert!(state.sessions.contains_key("test-session"));

        state.sessions.remove("test-session");
        assert!(state.sessions.is_empty());
    }

    /// An output whose messages land in the returned list, as text.
    fn recorded_output(window: &str) -> (SessionOutput, Arc<std::sync::Mutex<Vec<String>>>) {
        let seen = Arc::new(std::sync::Mutex::new(Vec::new()));
        let into = Arc::clone(&seen);
        let channel = Channel::new(move |body| {
            let text = match body {
                InvokeResponseBody::Json(json) => json,
                InvokeResponseBody::Raw(bytes) => String::from_utf8_lossy(&bytes).into_owned(),
            };
            into.lock().unwrap().push(text);
            Ok(())
        });
        (SessionOutput::new(channel, window), seen)
    }

    #[test]
    fn a_window_reloaded_or_closed_ends_only_its_own_sessions() {
        let state = SshState::new();
        let (a, control_a) = control_channel().unwrap();
        let (b, control_b) = control_channel().unwrap();
        let (detached, control_detached) = control_channel().unwrap();
        let (output, _) = recorded_output("detached-1");
        state.sessions.insert("a".to_string(), a);
        state.sessions.insert("b".to_string(), b);
        state.sessions.insert(
            "d".to_string(),
            detached.with_output(output.clone(), "conn-d"),
        );
        assert_eq!(state.sessions_elsewhere(MAIN_WINDOW), ["conn-d"]);
        assert_eq!(state.sessions_elsewhere("detached-1").len(), 2);

        state.disconnect_window(MAIN_WINDOW);

        assert!(matches!(
            control_a.rx.recv().unwrap(),
            SessionMsg::Disconnect
        ));
        assert!(matches!(
            control_b.rx.recv().unwrap(),
            SessionMsg::Disconnect
        ));
        assert!(
            state.sessions.contains_key("d"),
            "another window's session stays"
        );
        assert!(control_detached.rx.try_recv().is_err());

        // Moved back to the main window, it is the main window's to end.
        let (channel, _) = recorded_output(MAIN_WINDOW);
        output.attach(channel.target().channel.clone(), MAIN_WINDOW);
        state.disconnect_window("detached-1");
        assert!(state.sessions.contains_key("d"));
        state.disconnect_window(MAIN_WINDOW);
        assert!(state.sessions.is_empty());
        assert!(matches!(
            control_detached.rx.recv().unwrap(),
            SessionMsg::Disconnect
        ));
    }

    #[test]
    fn a_moved_output_ends_the_old_channel_with_moved_and_goes_on_in_the_new_one() {
        let (output, old) = recorded_output(MAIN_WINDOW);
        output.send(InvokeResponseBody::Raw(b"before".to_vec()));
        let (next, new) = recorded_output("detached-1");
        output.attach(next.target().channel.clone(), "detached-1");
        output.send(InvokeResponseBody::Raw(b"after".to_vec()));

        assert_eq!(*old.lock().unwrap(), vec!["before", r#"{"kind":"moved"}"#]);
        assert_eq!(*new.lock().unwrap(), vec!["after"]);
        assert_eq!(output.window(), "detached-1");
    }

    #[test]
    fn a_connect_begun_before_a_reload_is_refused() {
        let state = SshState::new();
        let page = state.page(MAIN_WINDOW);
        let other = state.page("detached-1");
        state.disconnect_window(MAIN_WINDOW);
        let (handle, _control) = control_channel().unwrap();
        assert!(state
            .register("late".to_string(), handle, MAIN_WINDOW, page)
            .is_err());
        assert!(state.sessions.is_empty());
        let (handle, _control) = control_channel().unwrap();
        assert!(state
            .register(
                "new".to_string(),
                handle,
                MAIN_WINDOW,
                state.page(MAIN_WINDOW)
            )
            .is_ok());
        // Another window's reload is not this one's.
        let (handle, _control) = control_channel().unwrap();
        assert!(state
            .register("there".to_string(), handle, "detached-1", other)
            .is_ok());
    }

    #[test]
    fn outgoing_gives_back_a_big_buffer_once_sent() {
        let mut outgoing = Outgoing::default();
        outgoing.push(&vec![b'x'; 1 << 20]);
        let mut sink = Vec::new();
        while !outgoing.is_empty() {
            outgoing.send(&mut sink).unwrap();
        }
        assert_eq!(sink.len(), 1 << 20);
        assert!(
            outgoing.data.capacity() <= 64 * 1024,
            "{}",
            outgoing.data.capacity()
        );
    }

    #[test]
    fn a_quiet_shell_sleeps_until_its_keepalive() {
        assert_eq!(quiet_wait(None), QUIET_WAIT_MAX);
        assert_eq!(quiet_wait(Some(None)), WAIT_MAX);
        assert_eq!(
            quiet_wait(Some(Some(Duration::from_secs(2)))),
            Duration::from_secs(2)
        );
        assert_eq!(quiet_wait(Some(Some(Duration::ZERO))), WAIT_MAX);
        assert_eq!(
            quiet_wait(Some(Some(Duration::from_secs(60)))),
            QUIET_WAIT_MAX
        );
    }

    #[test]
    fn handle_send_queues_messages_in_order() {
        let (handle, control) = control_channel().unwrap();

        handle.send(SessionMsg::Write(b"hello".to_vec())).unwrap();
        handle
            .send(SessionMsg::Resize { cols: 80, rows: 24 })
            .unwrap();
        handle.send(SessionMsg::Disconnect).unwrap();

        match control.rx.recv().unwrap() {
            SessionMsg::Write(data) => assert_eq!(data, b"hello"),
            _ => panic!("expected Write"),
        }
        match control.rx.recv().unwrap() {
            SessionMsg::Resize { cols, rows } => {
                assert_eq!(cols, 80);
                assert_eq!(rows, 24);
            }
            _ => panic!("expected Resize"),
        }
        assert!(matches!(control.rx.recv().unwrap(), SessionMsg::Disconnect));
    }

    #[test]
    fn handle_send_fails_once_worker_is_gone() {
        let (handle, control) = control_channel().unwrap();
        drop(control);
        assert!(handle.send(SessionMsg::Disconnect).is_err());
    }

    #[test]
    fn dropped_handle_is_seen_as_disconnected() {
        let (handle, control) = control_channel().unwrap();
        drop(handle);
        assert!(matches!(
            control.rx.try_recv(),
            Err(TryRecvError::Disconnected)
        ));
    }

    /// A queued message must wake a worker parked in `wait_readable`
    /// immediately rather than after the full timeout, and with nothing queued
    /// the worker sleeps the whole timeout (on every system: Windows used to
    /// wake every 5 ms).
    #[test]
    fn wake_pipe_interrupts_wait_readable() {
        let (handle, control) = control_channel().unwrap();
        let fds = [control.wake.fd()];

        // Nothing queued: the wait runs to its timeout. The margin is for
        // Windows, whose waits can end a timer tick (15.6 ms) early.
        let start = Instant::now();
        wake::wait_readable(&fds, Duration::from_millis(100));
        assert!(start.elapsed() >= Duration::from_millis(50));

        // Queue from another thread after a delay; the wait must return early.
        // The handle is returned from the thread so it stays alive: dropping
        // it would close the pipe, which also reads as "readable".
        let waker = thread::spawn(move || {
            thread::sleep(Duration::from_millis(20));
            handle.send(SessionMsg::Write(b"x".to_vec())).unwrap();
            handle
        });
        let start = Instant::now();
        wake::wait_readable(&fds, Duration::from_secs(5));
        assert!(
            start.elapsed() < Duration::from_secs(2),
            "wait did not wake on input"
        );
        let _handle = waker.join().unwrap();

        control.wake.drain();
        // Drained pipe: a wait with no pending wake times out again.
        let start = Instant::now();
        wake::wait_readable(&fds, Duration::from_millis(100));
        assert!(start.elapsed() >= Duration::from_millis(50));
    }

    /// Write all of `data` to a non-blocking writer, giving up after 10 s
    /// without progress.
    fn write_all_nonblocking<W: Write>(
        w: &mut W,
        data: &[u8],
        fd: Option<wake::Fd>,
    ) -> io::Result<()> {
        let mut outgoing = Outgoing::default();
        outgoing.push(data);
        let mut moved = Instant::now();
        while !outgoing.is_empty() {
            if outgoing.send(w)? > 0 {
                moved = Instant::now();
                continue;
            }
            if moved.elapsed() > Duration::from_secs(10) {
                return Err(io::Error::new(
                    io::ErrorKind::TimedOut,
                    "peer stopped reading",
                ));
            }
            match fd {
                Some(fd) => wake::wait_writable(fd, Duration::from_millis(50)),
                None => thread::sleep(Duration::from_millis(1)),
            }
        }
        Ok(())
    }

    #[test]
    fn an_ack_lowers_the_count_never_below_zero_and_wakes_the_worker() {
        let (handle, control) = control_channel().unwrap();
        control.unacked_output.store(100, Ordering::SeqCst);
        handle.ack_output(30);
        assert_eq!(control.unacked_output.load(Ordering::SeqCst), 70);
        handle.ack_output(u64::MAX);
        assert_eq!(control.unacked_output.load(Ordering::SeqCst), 0);
        assert!(wake::is_readable(control.wake.fd()));
    }

    /// A worker whose handles are all gone wakes at once and finds its queue
    /// disconnected, instead of sleeping out its wait.
    #[test]
    fn dropping_every_handle_wakes_the_worker() {
        let (handle, control) = control_channel().unwrap();
        let dropper = thread::spawn(move || {
            thread::sleep(Duration::from_millis(20));
            drop(handle);
        });
        let start = Instant::now();
        wake::wait_readable(&[control.wake.fd()], Duration::from_secs(5));
        assert!(
            start.elapsed() < Duration::from_secs(2),
            "the drop did not wake it"
        );
        dropper.join().unwrap();
        assert!(matches!(
            control.rx.try_recv(),
            Err(TryRecvError::Disconnected)
        ));
    }

    /// What every session loop relies on: a quiet socket keeps the wait to its
    /// timeout, one with something to read ends it, and so does room to write.
    #[test]
    fn a_hang_up_shows_behind_what_is_left_to_read() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let client = TcpStream::connect(listener.local_addr().unwrap()).unwrap();
        let (mut server, _) = listener.accept().unwrap();
        let fd = wake::fd_of(&client);
        server.write_all(b"unread").unwrap();
        thread::sleep(Duration::from_millis(100));
        assert!(!wake::hung_up(fd));

        server.shutdown(std::net::Shutdown::Write).unwrap();

        let start = Instant::now();
        while !wake::hung_up(fd) {
            assert!(start.elapsed() < Duration::from_secs(5), "never seen");
            thread::sleep(Duration::from_millis(5));
        }
    }

    #[test]
    fn a_wait_ends_when_a_socket_is_ready_and_not_before() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let mut client = TcpStream::connect(listener.local_addr().unwrap()).unwrap();
        let (server, _) = listener.accept().unwrap();
        server.set_nonblocking(true).unwrap();
        let fd = wake::fd_of(&server);
        let lasts = |wait: &dyn Fn()| {
            let start = Instant::now();
            wait();
            start.elapsed()
        };

        let quiet = lasts(&|| wake::wait_readable(&[fd], Duration::from_millis(100)));
        assert!(quiet >= Duration::from_millis(50), "woke after {quiet:?}");
        assert!(!wake::is_readable(fd));
        // Nothing to wait on is a plain sleep, as `poll(2)` makes it.
        let none = lasts(&|| wake::wait_ready(&[], &[], Duration::from_millis(100)));
        assert!(none >= Duration::from_millis(50), "woke after {none:?}");

        client.write_all(b"x").unwrap();
        let ready = lasts(&|| wake::wait_readable(&[fd], Duration::from_secs(5)));
        assert!(ready < Duration::from_secs(2), "waited {ready:?}");
        assert!(wake::is_readable(fd));

        let room = lasts(&|| wake::wait_writable(fd, Duration::from_secs(5)));
        assert!(room < Duration::from_secs(2), "waited {room:?}");
        assert!(wake::is_writable(fd));
    }

    /// A socket whose sending is blocked and whose peer has stopped sending
    /// (a client that half-closed and stopped reading) is waited on for
    /// writing only. That must not wake the wait at once on every turn:
    /// Winsock reports the peer's end as a hang-up, `poll(2)` does not.
    #[test]
    fn a_full_socket_whose_peer_stopped_sending_is_not_a_spin() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let client = TcpStream::connect(listener.local_addr().unwrap()).unwrap();
        let (mut server, _) = listener.accept().unwrap();
        server.set_nonblocking(true).unwrap();
        let chunk = [0u8; 64 * 1024];
        while server.write(&chunk).is_ok() {}
        client.shutdown(std::net::Shutdown::Write).unwrap();
        thread::sleep(Duration::from_millis(50));
        // Loopback moves what was sent into the peer's buffer as it goes:
        // fill again until nothing more fits, and stays so.
        let fd = wake::fd_of(&server);
        loop {
            while server.write(&chunk).is_ok() {}
            thread::sleep(Duration::from_millis(50));
            if !wake::is_writable(fd) {
                break;
            }
        }
        // As a session loop does: whatever room a wake brings is used.
        let start = Instant::now();
        let mut turns = 0;
        while start.elapsed() < Duration::from_millis(300) {
            wake::wait_writable(fd, Duration::from_millis(100));
            while server.write(&chunk).is_ok() {}
            turns += 1;
        }
        // A wait of its full length is 3 turns; the 5 ms floor of old is 60.
        assert!(turns <= 100, "{turns} turns in 300 ms");
        drop(client);
    }

    /// Where loopback UDP is refused there is no wake socket. Sessions still
    /// start, and their waits are cut to 5 ms, as they all were before.
    #[cfg(windows)]
    #[test]
    fn without_a_wake_socket_a_wait_is_short() {
        let (waker, receiver) = (wake::Waker(None), wake::WakeReceiver(None));
        waker.wake();
        receiver.drain();
        let start = Instant::now();
        wake::wait_readable(&[receiver.fd()], Duration::from_secs(5));
        assert!(start.elapsed() < Duration::from_secs(1));
    }

    /// A writer that takes `step` bytes every other call and refuses the rest.
    struct Trickle {
        out: Vec<u8>,
        step: usize,
        calls: usize,
    }

    impl Write for Trickle {
        fn write(&mut self, data: &[u8]) -> io::Result<usize> {
            self.calls += 1;
            if self.calls.is_multiple_of(2) {
                return Err(io::Error::new(io::ErrorKind::WouldBlock, "later"));
            }
            let n = data.len().min(self.step);
            self.out.extend_from_slice(&data[..n]);
            Ok(n)
        }

        fn flush(&mut self) -> io::Result<()> {
            panic!("a channel's flush discards what it has queued to read");
        }
    }

    #[test]
    fn outgoing_offers_once_per_call_and_keeps_its_place_and_order() {
        let mut w = Trickle {
            out: Vec::new(),
            step: 2,
            calls: 0,
        };
        let mut outgoing = Outgoing::default();
        outgoing.push(b"hello");
        assert_eq!(outgoing.send(&mut w).unwrap(), 2);
        assert_eq!(w.calls, 1);
        // Refused: nothing moves, and the same bytes are offered next time.
        assert_eq!(outgoing.send(&mut w).unwrap(), 0);
        assert!(!outgoing.is_empty());
        // What arrives meanwhile goes behind it.
        outgoing.push(b" world");
        while !outgoing.is_empty() {
            outgoing.send(&mut w).unwrap();
        }
        assert_eq!(w.out, b"hello world");
        assert_eq!(outgoing.send(&mut w).unwrap(), 0, "nothing left to offer");
    }

    #[test]
    fn outgoing_takes_a_write_of_nothing_as_no_room_and_passes_on_real_errors() {
        struct Answers(Vec<io::Result<usize>>);
        impl Write for Answers {
            fn write(&mut self, _data: &[u8]) -> io::Result<usize> {
                self.0.remove(0)
            }
            fn flush(&mut self) -> io::Result<()> {
                Ok(())
            }
        }
        let mut w = Answers(vec![
            Ok(0),
            Err(io::Error::from(io::ErrorKind::Interrupted)),
            Err(io::Error::from(io::ErrorKind::BrokenPipe)),
        ]);
        let mut outgoing = Outgoing::default();
        outgoing.push(b"x");
        assert_eq!(outgoing.send(&mut w).unwrap(), 0);
        assert_eq!(outgoing.send(&mut w).unwrap(), 0);
        assert!(outgoing.send(&mut w).is_err());
        assert!(!outgoing.is_empty());
    }

    fn eagain() -> ssh2::Error {
        ssh2::Error::new(ssh2::ErrorCode::Session(LIBSSH2_ERROR_EAGAIN), "later")
    }

    #[test]
    fn a_refused_resize_is_retried_until_it_goes() {
        let mut resize = PtyResize {
            wanted: Some((80, 24)),
            ..PtyResize::default()
        };
        assert!(resize.send(|_, _| Err(eagain())).is_ok());
        assert_eq!(resize.wanted, Some((80, 24)));
        assert!(resize.send(|_, _| Err(eagain())).is_ok());

        let mut sent = None;
        let done = resize.send(|cols, rows| {
            sent = Some((cols, rows));
            Ok(())
        });
        assert!(done.is_ok());
        assert_eq!(sent, Some((80, 24)));
        assert_eq!(resize.wanted, None);

        let mut asked = false;
        resize
            .send(|_, _| {
                asked = true;
                Ok(())
            })
            .unwrap();
        assert!(!asked, "nothing left to send");
    }

    /// libssh2 finishes the packet it kept and ignores the new numbers, so the
    /// newer size needs a send of its own.
    #[test]
    fn a_size_that_arrives_during_a_retry_goes_out_after_it() {
        let mut resize = PtyResize {
            wanted: Some((80, 24)),
            ..PtyResize::default()
        };
        resize.send(|_, _| Err(eagain())).unwrap();
        resize.wanted = Some((100, 30));
        resize.send(|_, _| Ok(())).unwrap();
        assert_eq!(resize.wanted, Some((100, 30)));
        resize.send(|_, _| Ok(())).unwrap();
        assert_eq!(resize.wanted, None);
    }

    #[test]
    fn a_resize_that_really_failed_is_reported_and_forgotten() {
        let mut resize = PtyResize {
            wanted: Some((80, 24)),
            ..PtyResize::default()
        };
        let failed = ssh2::Error::new(ssh2::ErrorCode::Session(-7), "gone");
        assert!(resize.send(|_, _| Err(failed)).is_err());
        assert_eq!(resize.wanted, None);
    }

    #[test]
    fn test_build_startup_command_combines_remote_path_and_login_command() {
        assert_eq!(
            build_startup_command(Some("/srv/app"), Some("sudo su - deploy")),
            Some("cd '/srv/app' && sudo su - deploy".into())
        );
    }

    #[test]
    fn test_build_startup_command_expands_a_leading_tilde() {
        assert_eq!(
            build_startup_command(Some("~/my app"), Some("tmux attach")),
            Some("cd ~/'my app' && tmux attach".into())
        );
        assert_eq!(build_startup_command(Some("~"), None), Some("cd".into()));
        let cd = |path| build_startup_command(Some(path), None).unwrap();
        assert_eq!(cd(r"C:\data\"), r"cd 'C:\data\'");
        assert_eq!(cd(r"/srv/a\"), r"cd '/srv/a'\\''");
        // `~user` is not the login folder, so it stays quoted.
        assert_eq!(
            build_startup_command(Some("~bob/x"), None),
            Some("cd '~bob/x'".into())
        );
    }

    #[test]
    fn test_build_startup_command_handles_quotes() {
        assert_eq!(
            build_startup_command(Some("/srv/it's"), None),
            Some("cd '/srv/it'\\''s'".into())
        );
    }

    #[test]
    fn output_events_have_the_shape_the_frontend_reads() {
        let json = |event: OutputEvent| serde_json::to_string(&event).unwrap();
        assert_eq!(
            json(OutputEvent::Error("x".into())),
            r#"{"kind":"error","code":"other","message":"x"}"#
        );
        assert_eq!(
            json(OutputEvent::Closed { exit_status: None }),
            r#"{"kind":"closed","exit_status":null}"#
        );
        assert_eq!(
            json(OutputEvent::Closed {
                exit_status: Some(3)
            }),
            r#"{"kind":"closed","exit_status":3}"#
        );
        assert_eq!(
            json(OutputEvent::Reconnecting {
                attempt: 2,
                max_attempts: 5,
                delay_ms: 4000,
                message: "gone".into()
            }),
            r#"{"kind":"reconnecting","attempt":2,"max_attempts":5,"delay_ms":4000,"message":"gone"}"#
        );
        assert_eq!(json(OutputEvent::Reconnected), r#"{"kind":"reconnected"}"#);
        assert_eq!(
            json(OutputEvent::ReconnectStopped("no".into())),
            r#"{"kind":"reconnect_stopped","code":"other","message":"no"}"#
        );
    }

    #[test]
    fn watchdog_is_off_at_interval_zero() {
        let start = Instant::now();
        let watchdog = KeepaliveWatchdog::new(0, start);
        assert!(!watchdog.enabled());
        assert_eq!(watchdog.silence(start + Duration::from_secs(86_400)), None);
    }

    #[test]
    fn watchdog_gives_up_after_three_silent_intervals() {
        let start = Instant::now();
        let mut watchdog = KeepaliveWatchdog::new(30, start);
        assert!(watchdog.enabled());
        assert_eq!(watchdog.silence(start + Duration::from_secs(89)), None);
        assert_eq!(
            watchdog.silence(start + Duration::from_secs(90)),
            Some(Duration::from_secs(90))
        );

        // Anything from the server starts the count over.
        watchdog.heard(start + Duration::from_secs(89));
        assert_eq!(watchdog.silence(start + Duration::from_secs(120)), None);
        assert!(watchdog.silence(start + Duration::from_secs(179)).is_some());
    }

    /// libssh2 raises an interval of 1 to 2, so 1 must not leave room for a
    /// single unanswered keepalive only.
    #[test]
    fn watchdog_follows_the_shortest_interval_libssh2_sends_at() {
        let start = Instant::now();
        let watchdog = KeepaliveWatchdog::new(1, start);
        assert_eq!(watchdog.silence(start + Duration::from_secs(5)), None);
        assert!(watchdog.silence(start + Duration::from_secs(6)).is_some());
    }

    #[test]
    fn is_readable_reports_waiting_bytes_without_consuming_them() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let mut near = TcpStream::connect(listener.local_addr().unwrap()).unwrap();
        let (mut far, _) = listener.accept().unwrap();
        far.set_nonblocking(true).unwrap();
        let fd = wake::fd_of(&far);

        assert!(!wake::is_readable(fd));
        near.write_all(b"x").unwrap();
        near.flush().unwrap();
        let start = Instant::now();
        while !wake::is_readable(fd) {
            assert!(start.elapsed() < Duration::from_secs(5), "never readable");
            thread::sleep(Duration::from_millis(1));
        }
        // Still there: the check consumed nothing.
        assert!(wake::is_readable(fd));
        let mut byte = [0u8; 1];
        far.read_exact(&mut byte).unwrap();
        assert_eq!(&byte, b"x");
        assert!(!wake::is_readable(fd));

        // A closed peer reads as readable, so the worker goes on to find out.
        drop(near);
        let start = Instant::now();
        while !wake::is_readable(fd) {
            assert!(start.elapsed() < Duration::from_secs(5), "close not seen");
            thread::sleep(Duration::from_millis(1));
        }
    }

    #[test]
    fn is_writable_turns_false_when_the_socket_is_full() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let near = TcpStream::connect(listener.local_addr().unwrap()).unwrap();
        let (mut far, _) = listener.accept().unwrap();
        near.set_nonblocking(true).unwrap();
        far.set_nonblocking(true).unwrap();
        let fd = wake::fd_of(&near);

        assert!(wake::is_writable(fd));
        fill_socket(&near, fd);
        assert!(!wake::is_writable(fd));

        let mut buf = [0u8; 64 * 1024];
        let start = Instant::now();
        while !wake::is_writable(fd) {
            assert!(start.elapsed() < Duration::from_secs(10), "never writable");
            let _ = far.read(&mut buf);
        }
    }

    /// Write to a non-blocking socket until it reports no room. Returns the
    /// bytes it took. A socket can refuse a large write and still have room
    /// for a smaller one, so the writes shrink as they are refused.
    fn fill_socket(mut socket: &TcpStream, fd: wake::Fd) -> usize {
        let junk = [0u8; 16 * 1024];
        let mut size = junk.len();
        let mut filled = 0;
        let start = Instant::now();
        loop {
            assert!(
                start.elapsed() < Duration::from_secs(30),
                "the socket reports room but takes nothing"
            );
            match socket.write(&junk[..size]) {
                Ok(n) => filled += n,
                // The kernel may still be moving bytes along.
                Err(e) if e.kind() == io::ErrorKind::WouldBlock => {
                    thread::sleep(Duration::from_millis(20));
                    if !wake::is_writable(fd) {
                        return filled;
                    }
                    size = (size / 2).max(1);
                }
                Err(e) => panic!("filling the socket failed: {e}"),
            }
        }
    }

    #[test]
    fn a_host_key_is_looked_up_under_the_alias_when_there_is_one() {
        let endpoint = Endpoint {
            host: "10.0.1.10".into(),
            port: 2222,
            username: "u".into(),
            auth: AuthMethod::Password("p".into()),
            proxy_command: None,
            host_key_alias: None,
        };
        assert_eq!(endpoint.known_host(), ("10.0.1.10", 2222));
        assert_eq!(
            endpoint.clone().recorded_as(Some(" prod-db ")).known_host(),
            ("prod-db", 22)
        );
        for none in [None, Some(""), Some("  ")] {
            assert_eq!(
                endpoint.clone().recorded_as(none).known_host(),
                ("10.0.1.10", 2222)
            );
        }
        // The address it connects to is the host's all the same.
        assert_eq!(
            endpoint.recorded_as(Some("prod-db")).addr(),
            "10.0.1.10:2222"
        );
    }

    /// A real handshake records the key under the alias, and not under the address.
    #[test]
    #[ignore]
    fn live_a_host_key_alias_is_the_name_on_record() {
        let target = crate::ssh::remote_script::live::Target::from_env();
        crate::storage::test_support::with_isolated_data_dir(|| {
            let aliased = target.endpoint.clone().recorded_as(Some("alias-of-a"));
            drop(open_authenticated_session(&aliased, 0, None).unwrap());
            let record = |path| std::fs::read_to_string(path).unwrap();
            let names = |text: &str| -> Vec<String> {
                text.lines()
                    .filter_map(|line| line.split(' ').next().map(str::to_string))
                    .collect()
            };
            let path = crate::ssh::known_hosts::known_hosts_path();
            assert_eq!(names(&record(&path)), ["alias-of-a"]);
            // Checked under it the second time, and the address is its own record.
            drop(open_authenticated_session(&aliased, 0, None).unwrap());
            assert_eq!(names(&record(&path)), ["alias-of-a"]);
            drop(open_authenticated_session(&target.endpoint, 0, None).unwrap());
            assert_eq!(names(&record(&path)).len(), 2);
        });
    }

    /// A throwaway ed25519 key, passphrase "pw", from `ssh-keygen -Z 3des-cbc`.
    const KEY_3DES: &str = "-----BEGIN OPENSSH PRIVATE KEY-----
b3BlbnNzaC1rZXktdjEAAAAACDNkZXMtY2JjAAAABmJjcnlwdAAAABgAAAAQI2cvvg0+mF
V6zE6gvyHiQwAAABgAAAABAAAAMwAAAAtzc2gtZWQyNTUxOQAAACD6EVOXIRqBVPsQkDCT
T+b6PCHxbDWi2lw/jjp+kdGulgAAAJgCl9lDrYVFLL0zCPiJz/Vxu7/3jYYv4kwulvNI7W
ICs48az64erIhnUaEXIxG6aWtoJB0GPzPo57dUw/xmVSnnKXm6vomomToP8D7wYZ0orp6a
xJzLZJaGJ8CCdiRrQnAqlA4Y/CTIgjf1BgHExl6U7B4/kzwoS9Z5JhqecfjqJdYE9sIFyg
Pv4aLitteKRQNKvBk3xAE+aA==
-----END OPENSSH PRIVATE KEY-----
";

    #[test]
    fn a_key_in_a_dropped_cipher_is_named() {
        use base64::Engine;
        let key_in = |cipher: &str| {
            let mut bytes = b"openssh-key-v1\0".to_vec();
            bytes.extend((cipher.len() as u32).to_be_bytes());
            bytes.extend(cipher.as_bytes());
            bytes.extend(b"\0\0\0\x06bcrypt and the rest of the key");
            let body = base64::engine::general_purpose::STANDARD.encode(bytes);
            format!(
                "-----BEGIN OPENSSH PRIVATE KEY-----\n{body}\n-----END OPENSSH PRIVATE KEY-----\n"
            )
        };
        for cipher in [
            "3des-cbc",
            "blowfish-cbc",
            "cast128-cbc",
            "arcfour",
            "arcfour128",
            "arcfour256",
        ] {
            assert_eq!(dropped_key_cipher(&key_in(cipher)), Some(cipher));
        }
        for kept in [
            "none",
            "aes256-ctr",
            "aes128-cbc",
            "chacha20-poly1305@openssh.com",
            "3des-cbcx",
            "",
        ] {
            assert_eq!(dropped_key_cipher(&key_in(kept)), None, "{kept}");
        }
        assert_eq!(dropped_key_cipher(KEY_3DES), Some("3des-cbc"));
        assert_eq!(
            dropped_key_cipher(&KEY_3DES.replace('\n', "\r\n")),
            Some("3des-cbc")
        );
        // OpenSSL decrypts PEM keys itself, 3DES included.
        let pem = "-----BEGIN RSA PRIVATE KEY-----\nProc-Type: 4,ENCRYPTED\nDEK-Info: DES-EDE3-CBC,AD15886D0177B024\n\nAAAA\n-----END RSA PRIVATE KEY-----\n";
        for other in [
            pem,
            "",
            "not a key",
            "-----BEGIN OPENSSH PRIVATE KEY-----\né€ü\n-----END OPENSSH PRIVATE KEY-----",
        ] {
            assert_eq!(dropped_key_cipher(other), None, "{other}");
        }
    }

    /// libssh2 refuses such a key with LIBSSH2_ERROR_FILE, which is what the
    /// check above hangs on, before anything goes to the server.
    #[test]
    #[ignore]
    fn live_a_key_in_a_dropped_cipher_says_so() {
        let target = crate::ssh::remote_script::live::Target::from_env();
        crate::storage::test_support::with_isolated_data_dir(|| {
            let path = crate::storage::data_dir().join("id_3des");
            std::fs::write(&path, KEY_3DES).unwrap();
            for auth in [
                AuthMethod::Key {
                    path: path.display().to_string(),
                    passphrase: Some("pw".into()),
                },
                AuthMethod::KeyMemory {
                    private_key: KEY_3DES.into(),
                    passphrase: Some("pw".into()),
                },
            ] {
                let mut endpoint = target.endpoint.clone();
                endpoint.auth = auth;
                let error = open_authenticated_session(&endpoint, 0, None)
                    .err()
                    .unwrap();
                assert!(
                    error.contains("encrypted with 3des-cbc, which SSIX no longer supports"),
                    "{error}"
                );
            }
        });
    }

    /// The first attempts of a reconnect meet these real failures, so their
    /// wording has to stay on `reconnect`'s allow-list.
    #[test]
    fn real_network_failures_are_retryable() {
        use crate::ssh::reconnect::is_retryable_connect_error;
        let endpoint = |port| Endpoint {
            host: "127.0.0.1".into(),
            port,
            username: "u".into(),
            auth: AuthMethod::Password("p".into()),
            proxy_command: None,
            host_key_alias: None,
        };
        let closed = {
            let listener = TcpListener::bind("127.0.0.1:0").unwrap();
            listener.local_addr().unwrap().port()
        };
        let refused = open_authenticated_session(&endpoint(closed), 0, None)
            .err()
            .unwrap();
        assert!(is_retryable_connect_error(&refused), "{refused}");

        let unknown = connect_tcp("host.invalid", 22).err().unwrap();
        assert!(is_retryable_connect_error(&unknown), "{unknown}");

        // A server that hangs up before the handshake finishes.
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        thread::spawn(move || drop(listener.accept()));
        let hung_up = open_authenticated_session(&endpoint(port), 0, None)
            .err()
            .unwrap();
        assert!(is_retryable_connect_error(&hung_up), "{hung_up}");
    }

    /// The watchdog relies on a keepalive's reply reaching the socket while
    /// leaving the shell's stream alone. Needs a real server, so a plain
    /// `cargo test` skips it: see `remote_script::live` for how to run it.
    #[test]
    #[ignore]
    fn live_keepalive_replies_show_on_the_socket_only() {
        let target = crate::ssh::remote_script::live::Target::from_env();
        crate::storage::test_support::with_isolated_data_dir(|| {
            let opts = ShellOptions {
                keepalive_interval: 2,
                ..ShellOptions::default()
            };
            let OpenShell {
                session,
                mut channel,
                ..
            } = open_shell(&target.endpoint, &opts).unwrap();
            let fd = wake::fd_of(&session);
            wait_for_quiet(&mut channel, fd);

            session.keepalive_send().unwrap();
            let sent = Instant::now();
            while !wake::is_readable(fd) {
                assert!(
                    sent.elapsed() < Duration::from_secs(20),
                    "the server never answered the keepalive"
                );
                thread::sleep(Duration::from_millis(20));
            }

            // The reply is consumed without producing output or ending the shell.
            read_available(&mut channel);
            assert!(!wake::is_readable(fd));
            assert!(!channel.eof());
        });
    }

    /// Typing as fast as the echo comes back, so an echo is often queued in
    /// libssh2 by the write that follows it.
    #[test]
    #[ignore]
    fn live_fast_typing_keeps_the_session() {
        let target = crate::ssh::remote_script::live::Target::from_env();
        crate::storage::test_support::with_isolated_data_dir(|| {
            let OpenShell {
                session,
                mut channel,
                ..
            } = open_shell(&target.endpoint, &ShellOptions::default()).unwrap();
            let fd = wake::fd_of(&session);
            wait_for_quiet(&mut channel, fd);

            for _ in 0..5000 {
                write_all_nonblocking(&mut channel, b"x", Some(fd)).unwrap();
                read_available(&mut channel);
            }

            // A server that took offence has closed the connection by now.
            wait_for_quiet(&mut channel, fd);
            assert!(!channel.eof());
        });
    }

    /// With the socket full, a keepalive must not get in the way of the writes
    /// that follow once it has room again.
    #[cfg(unix)]
    #[test]
    #[ignore]
    fn live_a_due_keepalive_on_a_full_socket_holds_nothing_up() {
        use std::mem::ManuallyDrop;
        use std::os::fd::FromRawFd;

        let target = crate::ssh::remote_script::live::Target::from_env();
        crate::storage::test_support::with_isolated_data_dir(|| {
            let relay = Relay::start(&target.endpoint);
            let opts = ShellOptions {
                keepalive_interval: 2,
                ..ShellOptions::default()
            };
            let OpenShell {
                session,
                mut channel,
                ..
            } = open_shell_over_stream(relay.connect(), &target.endpoint, &opts).unwrap();
            let fd = wake::fd_of(&session);
            wait_for_quiet(&mut channel, fd);

            // Fill the socket behind libssh2's back, with bytes the relay will
            // drop so that the encrypted stream it carries stays intact.
            relay.set_mode(RELAY_HOLD_UP);
            thread::sleep(Duration::from_millis(100));
            // SAFETY: `fd` is the session's open socket. `ManuallyDrop` keeps
            // this temporary view of it from closing the socket.
            let socket = ManuallyDrop::new(unsafe { TcpStream::from_raw_fd(fd) });
            let filled = fill_socket(&socket, fd);
            assert!(!wake::is_writable(fd));

            send_due_keepalive(&session, fd).unwrap();

            relay.discard_up(filled);
            relay.set_mode(RELAY_FLOW);
            write_all_nonblocking(&mut channel, b"x", Some(fd))
                .expect("the keepalive held up the write");
            let sent = Instant::now();
            while read_available(&mut channel) == 0 {
                assert!(
                    sent.elapsed() < Duration::from_secs(10),
                    "the shell never echoed"
                );
                thread::sleep(Duration::from_millis(20));
            }
        });
    }

    /// A cancelled attempt stops before the login, where a wrong password
    /// would show that it tried, and before the login command.
    #[test]
    #[ignore]
    fn live_a_cancelled_attempt_neither_logs_in_nor_starts_the_login_command() {
        let target = crate::ssh::remote_script::live::Target::from_env();
        crate::storage::test_support::with_isolated_data_dir(|| {
            let opts = ShellOptions {
                startup_command: Some("true".to_string()),
                cancelled: Some(Arc::new(AtomicBool::new(true))),
                ..ShellOptions::default()
            };
            let wrong_password = Endpoint {
                auth: AuthMethod::Password("not-the-password".into()),
                ..target.endpoint.clone()
            };
            let error = open_shell(&wrong_password, &opts).err().unwrap();
            assert_eq!(error, ATTEMPT_CANCELLED);

            let session = open_authenticated_session(&target.endpoint, 0, None).unwrap();
            let error = start_shell(session, &target.endpoint, &opts).err().unwrap();
            assert_eq!(error, ATTEMPT_CANCELLED);
        });
    }

    /// A saved password and a stored key.
    fn credentials_for_a_lost_login() -> Vec<Endpoint> {
        use crate::commands::ssh_keygen::{generate_ssh_key_sync, GenerateSshKeyInput, KeyStorage};
        let password = crate::ssh::remote_script::live::Target::from_env().endpoint;
        let key = generate_ssh_key_sync(GenerateSshKeyInput {
            storage: KeyStorage::Inline,
            name_hint: None,
            passphrase: None,
            comment: None,
        })
        .unwrap();
        let mut with_key = password.clone();
        with_key.auth = AuthMethod::KeyMemory {
            private_key: key.private_key,
            passphrase: None,
        };
        vec![password, with_key]
    }

    fn assert_stops_the_retries(failure: CredentialFailure) {
        assert!(matches!(failure, CredentialFailure::Local(_)));
        let error = failure.into_message();
        assert!(
            error.starts_with("Password auth failed") || error.starts_with("Key auth failed"),
            "{error}"
        );
        assert!(!crate::ssh::reconnect::is_retryable_connect_error(&error));
    }

    /// Once a credential went out, a close can be a server hanging up on it, and
    /// sending it again could lock the account.
    #[test]
    #[ignore]
    fn live_a_connection_closed_after_the_credential_went_out_is_not_retried() {
        use crate::ssh::login_wait::test_support::FreezingProxy;
        for endpoint in credentials_for_a_lost_login() {
            let proxy = FreezingProxy::to(&endpoint.addr());
            let session = proxy.session();
            proxy.freeze();
            proxy.cut_after(Duration::from_millis(300));
            let debug = SshDebug::new(0, "live-test");
            let failure = authenticate_with_credential(&session, &endpoint, &debug).unwrap_err();
            assert_stops_the_retries(failure);
        }
    }

    /// No reply in time can be a server still judging the credential.
    #[test]
    #[ignore]
    fn live_a_credential_with_no_reply_in_time_is_not_retried() {
        use crate::ssh::login_wait::test_support::FreezingProxy;
        for endpoint in credentials_for_a_lost_login() {
            let proxy = FreezingProxy::to(&endpoint.addr());
            let session = proxy.session();
            session.set_timeout(1_000);
            proxy.freeze();
            let debug = SshDebug::new(0, "live-test");
            let failure = authenticate_with_credential(&session, &endpoint, &debug).unwrap_err();
            assert_stops_the_retries(failure);
        }
    }

    /// Every kind of credential, none of which leaves on a connection already lost.
    fn every_credential_kind() -> Vec<Endpoint> {
        let mut endpoints = credentials_for_a_lost_login();
        let mut agent = endpoints[0].clone();
        agent.auth = AuthMethod::Agent {
            key_fingerprint: None,
        };
        endpoints.push(agent);
        endpoints
    }

    fn assert_lost(error: String) {
        assert_eq!(error, crate::ssh::login_wait::LOST);
        assert!(crate::ssh::reconnect::is_retryable_connect_error(&error));
    }

    #[test]
    #[ignore]
    fn live_a_connection_closed_before_the_credential_went_out_can_be_retried() {
        use crate::ssh::login_wait::test_support::FreezingProxy;
        for endpoint in every_credential_kind() {
            let proxy = FreezingProxy::to(&endpoint.addr());
            let session = proxy.session();
            proxy.cut();
            let debug = SshDebug::new(0, "live-test");
            assert_lost(authenticate(&session, &endpoint, &debug).unwrap_err());
        }
    }

    #[test]
    #[ignore]
    fn live_a_network_stalled_before_the_credential_went_out_can_be_retried() {
        use crate::ssh::login_wait::test_support::FreezingProxy;
        for endpoint in every_credential_kind() {
            let proxy = FreezingProxy::to(&endpoint.addr());
            let session = proxy.session();
            session.set_timeout(1_000);
            proxy.freeze();
            let debug = SshDebug::new(0, "live-test");
            assert_lost(authenticate(&session, &endpoint, &debug).unwrap_err());
        }
    }

    /// A network that dies under a live shell surfaces as a failed read, never
    /// as a read of 0: the loop's clean-close path depends on that.
    #[test]
    #[ignore]
    fn live_a_lost_connection_is_a_failed_read_and_counts_as_dropped() {
        let target = crate::ssh::remote_script::live::Target::from_env();
        crate::storage::test_support::with_isolated_data_dir(|| {
            let relay = Relay::start(&target.endpoint);
            let OpenShell {
                session,
                mut channel,
                ..
            } = open_shell_over_stream(relay.connect(), &target.endpoint, &ShellOptions::default())
                .unwrap();
            let fd = wake::fd_of(&session);
            wait_for_quiet(&mut channel, fd);

            relay.set_mode(RELAY_CUT);
            let error = read_until_it_fails(&mut channel);

            let ShellEnd::Dropped(reason) = after_io_error(&mut channel, false, error.to_string())
            else {
                panic!("a lost connection counted as the shell ending");
            };
            assert!(!reason.is_empty());
        });
    }

    /// libssh2's own Windows backend (WinCNG) has no curve25519, ed25519 or
    /// ECDSA, and loses about 1 login in 256: it keeps a leading zero on the
    /// Diffie-Hellman secret, so its exchange hash differs from the server's.
    /// A login that negotiates curve25519 is not on that backend.
    #[test]
    #[ignore]
    fn live_logins_use_curve25519_and_know_ed25519_on_every_platform() {
        let target = crate::ssh::remote_script::live::Target::from_env();
        crate::storage::test_support::with_isolated_data_dir(|| {
            let session = open_authenticated_session(&target.endpoint, 0, None).unwrap();
            let kex = session.methods(ssh2::MethodType::Kex).unwrap_or_default();
            // libssh2 1.11.2 prefers the hybrid exchange, built on x25519 too.
            assert!(
                kex.starts_with("curve25519-sha256") || kex == "mlkem768x25519-sha256",
                "negotiated {kex}"
            );
            let host_keys = session.supported_algs(ssh2::MethodType::HostKey).unwrap();
            assert!(host_keys.contains(&"ssh-ed25519"), "{host_keys:?}");
        });
    }

    /// A shell that exits over a healthy connection reads as 0.
    #[test]
    #[ignore]
    fn live_a_shell_that_exits_reads_as_zero() {
        let target = crate::ssh::remote_script::live::Target::from_env();
        if target.windows() {
            return;
        }
        crate::storage::test_support::with_isolated_data_dir(|| {
            let OpenShell {
                session,
                mut channel,
                ..
            } = open_shell(&target.endpoint, &ShellOptions::default()).unwrap();
            let fd = wake::fd_of(&session);
            wait_for_quiet(&mut channel, fd);

            write_all_nonblocking(&mut channel, b"exit\n", Some(fd)).unwrap();
            let mut buf = [0u8; 4096];
            let start = Instant::now();
            loop {
                assert!(
                    start.elapsed() < Duration::from_secs(10),
                    "the shell never ended"
                );
                match channel.read(&mut buf) {
                    Ok(0) => return,
                    Ok(_) => {}
                    Err(e) if e.kind() == io::ErrorKind::WouldBlock => {
                        thread::sleep(Duration::from_millis(20));
                    }
                    Err(e) => panic!("the shell's end read as a failure: {e}"),
                }
            }
        });
    }

    /// What a shell does with extended data. A PTY keeps a real server from
    /// sending any to a shell, so this runs a command without one.
    #[test]
    #[ignore]
    fn live_merged_extended_data_leaves_the_end_visible() {
        let target = crate::ssh::remote_script::live::Target::from_env();
        if target.windows() {
            return;
        }
        crate::storage::test_support::with_isolated_data_dir(|| {
            let session = open_authenticated_session(&target.endpoint, 0, None).unwrap();
            let mut channel = session.channel_session().unwrap();
            channel
                .handle_extended_data(ssh2::ExtendedData::Merge)
                .unwrap();
            channel.exec("echo err >&2").unwrap();

            let mut output = String::new();
            channel.read_to_string(&mut output).unwrap();

            assert_eq!(output, "err\n");
            assert!(channel.eof());
        });
    }

    /// A server that hangs up in one go: last output, EOF, close and the end
    /// of the TCP stream all arrive together. libssh2 fails the read before
    /// the queued output can be read, and that output is lost, but the shell
    /// did end and nothing should reconnect it.
    #[test]
    #[ignore]
    fn live_a_goodbye_that_arrives_with_the_connection_end_counts_as_closed() {
        let target = crate::ssh::remote_script::live::Target::from_env();
        if target.windows() {
            return;
        }
        crate::storage::test_support::with_isolated_data_dir(|| {
            let relay = Relay::start(&target.endpoint);
            let OpenShell {
                session,
                mut channel,
                ..
            } = open_shell_over_stream(relay.connect(), &target.endpoint, &ShellOptions::default())
                .unwrap();
            let fd = wake::fd_of(&session);
            wait_for_quiet(&mut channel, fd);

            relay.set_mode(RELAY_HOLD_DOWN);
            write_all_nonblocking(&mut channel, b"exit\n", Some(fd)).unwrap();
            // Time for the server's goodbye to pile up behind the relay.
            thread::sleep(Duration::from_millis(1500));
            relay.set_mode(RELAY_LAST_WORDS);
            let start = Instant::now();
            while relay.mode() != RELAY_DONE {
                assert!(
                    start.elapsed() < Duration::from_secs(10),
                    "the relay never finished"
                );
                thread::sleep(Duration::from_millis(10));
            }

            let error = read_until_it_fails(&mut channel);
            assert!(!channel.eof(), "the output should still be masking EOF");
            assert!(
                matches!(
                    after_io_error(&mut channel, false, error.to_string()),
                    ShellEnd::Closed(None)
                ),
                "the shell ended, so nothing should reconnect it"
            );
        });
    }

    /// Read until a read fails, returning the failure. A read of 0 fails the
    /// test: it would say the shell ended.
    fn read_until_it_fails(channel: &mut ssh2::Channel) -> io::Error {
        let mut buf = [0u8; 4096];
        let start = Instant::now();
        loop {
            assert!(
                start.elapsed() < Duration::from_secs(10),
                "no read ever failed"
            );
            match channel.read(&mut buf) {
                Ok(0) => panic!("the read reported a clean end"),
                Ok(_) => {}
                Err(e) if e.kind() == io::ErrorKind::WouldBlock => {
                    thread::sleep(Duration::from_millis(20));
                }
                Err(e) => return e,
            }
        }
    }

    const RELAY_FLOW: u8 = 0;
    /// Leave what the client sends unread.
    const RELAY_HOLD_UP: u8 = 1;
    /// Leave what the server sends unread.
    const RELAY_HOLD_DOWN: u8 = 2;
    /// Pass on all the server has sent so far in one go, then end the stream
    /// towards the client and become `RELAY_DONE`.
    const RELAY_LAST_WORDS: u8 = 3;
    const RELAY_DONE: u8 = 4;
    /// End the connection at once on both sides.
    const RELAY_CUT: u8 = 5;
    /// Leave what either side sends unread.
    const RELAY_FROZEN: u8 = 6;
    /// Pass on what the client sends at about 128 KB/s at most.
    const RELAY_TRICKLE_UP: u8 = 7;

    /// A loopback relay to a real server, so that a test can control what the
    /// client's socket sees.
    struct Relay {
        port: u16,
        mode: Arc<AtomicU8>,
        discard_up: Arc<AtomicUsize>,
    }

    impl Relay {
        fn start(server: &Endpoint) -> Self {
            Self::start_with(server, |_| {})
        }

        /// `prepare` gets the relay's socket towards the client.
        fn start_with(server: &Endpoint, prepare: fn(&TcpStream)) -> Self {
            let listener = TcpListener::bind("127.0.0.1:0").unwrap();
            let port = listener.local_addr().unwrap().port();
            let mode = Arc::new(AtomicU8::new(RELAY_FLOW));
            let discard_up = Arc::new(AtomicUsize::new(0));
            let (relay_mode, relay_discard) = (Arc::clone(&mode), Arc::clone(&discard_up));
            let server = server.addr();
            thread::spawn(move || {
                let (client, _) = listener.accept().unwrap();
                prepare(&client);
                let server = TcpStream::connect(server).unwrap();
                client.set_nonblocking(true).unwrap();
                server.set_nonblocking(true).unwrap();
                let mut buf = vec![0u8; 16 * 1024];
                loop {
                    let mode = relay_mode.load(Ordering::SeqCst);
                    match mode {
                        RELAY_CUT => {
                            let _ = client.shutdown(Shutdown::Both);
                            let _ = server.shutdown(Shutdown::Both);
                            return;
                        }
                        RELAY_LAST_WORDS => {
                            while let Some(n) = relay_read(&server, &mut buf) {
                                if n == 0 {
                                    break;
                                }
                                relay_write(&client, &buf[..n]);
                            }
                            let _ = client.shutdown(Shutdown::Write);
                            relay_mode.store(RELAY_DONE, Ordering::SeqCst);
                        }
                        RELAY_DONE => {
                            thread::sleep(Duration::from_millis(10));
                            continue;
                        }
                        _ => {}
                    }
                    if mode == RELAY_FROZEN {
                        thread::sleep(Duration::from_millis(10));
                        continue;
                    }
                    if mode != RELAY_HOLD_UP {
                        let room = if mode == RELAY_TRICKLE_UP {
                            128
                        } else {
                            buf.len()
                        };
                        let Some(n) = relay_read(&client, &mut buf[..room]) else {
                            return;
                        };
                        let skip = relay_discard.load(Ordering::SeqCst).min(n);
                        relay_discard.fetch_sub(skip, Ordering::SeqCst);
                        relay_write(&server, &buf[skip..n]);
                    }
                    if mode != RELAY_HOLD_DOWN {
                        let Some(n) = relay_read(&server, &mut buf) else {
                            return;
                        };
                        relay_write(&client, &buf[..n]);
                    }
                    thread::sleep(Duration::from_millis(1));
                }
            });
            Self {
                port,
                mode,
                discard_up,
            }
        }

        fn connect(&self) -> TcpStream {
            TcpStream::connect(("127.0.0.1", self.port)).unwrap()
        }

        fn set_mode(&self, mode: u8) {
            self.mode.store(mode, Ordering::SeqCst);
        }

        fn mode(&self) -> u8 {
            self.mode.load(Ordering::SeqCst)
        }

        /// Drop the next `bytes` that the client sends.
        fn discard_up(&self, bytes: usize) {
            self.discard_up.store(bytes, Ordering::SeqCst);
        }
    }

    /// The bytes waiting on a relay's socket, `None` once it has closed.
    fn relay_read(mut from: &TcpStream, buf: &mut [u8]) -> Option<usize> {
        match from.read(buf) {
            Ok(0) => None,
            Ok(n) => Some(n),
            Err(e) if e.kind() == io::ErrorKind::WouldBlock => Some(0),
            Err(_) => None,
        }
    }

    fn relay_write(mut to: &TcpStream, data: &[u8]) {
        let _ = write_all_nonblocking(&mut to, data, None);
    }

    /// The bytes the shell had for us: 0 when nothing was waiting.
    fn read_available(channel: &mut ssh2::Channel) -> usize {
        let mut buf = [0u8; 4096];
        let mut total = 0;
        loop {
            match channel.read(&mut buf) {
                Ok(0) => panic!("the shell ended"),
                Ok(n) => total += n,
                Err(e) if e.kind() == io::ErrorKind::WouldBlock => return total,
                Err(e) => panic!("read failed: {e}"),
            }
        }
    }

    fn wait_for_quiet(channel: &mut ssh2::Channel, fd: wake::Fd) {
        let mut quiet_since = Instant::now();
        while quiet_since.elapsed() < Duration::from_secs(3) {
            if wake::is_readable(fd) {
                read_available(channel);
                quiet_since = Instant::now();
            }
            thread::sleep(Duration::from_millis(50));
        }
    }

    #[test]
    fn endpoint_addr_formats_host_and_port() {
        let ep = Endpoint {
            host: "example.com".into(),
            port: 2222,
            username: "u".into(),
            auth: AuthMethod::Password("p".into()),
            proxy_command: None,
            host_key_alias: None,
        };
        assert_eq!(ep.addr(), "example.com:2222");
    }
}
