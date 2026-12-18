//! A shell session: opening it, its worker loop, keepalive, resize and close.

use super::*;
use crate::models::EnvVar;
use std::collections::VecDeque;

/// A shell ready for [`run_io_loop`].
pub struct OpenShell {
    pub(super) session: Session,
    pub(super) channel: ssh2::Channel,
    pub(super) keepalive_interval: u16,
    /// Shown in the terminal before the shell's own output; empty for none.
    pub(super) notice: String,
    /// What is still to be typed into it: the first one of a login is typed to
    /// before its session stops blocking.
    pub(super) typed: Vec<u8>,
    /// How long the server took to answer its open.
    pub(super) round_trip: Duration,
    /// On a login that other terminals may use; `None` for one of its own.
    pub(super) place: Option<shared::Place>,
}

impl crate::ssh::reconnect::Discard for OpenShell {
    /// On its non-blocking session, the channel's free would stop at EAGAIN
    /// waiting for the server and keep the whole session. With the socket shut
    /// it gives up and frees, as for a shell the watchdog drops.
    fn discard(self) {
        match self.place {
            None => wake::shutdown(wake::fd_of(&self.session)),
            Some(place) => {
                place.close(self.channel, shared::Unsent::default());
            }
        }
    }
}

/// Authenticate over `tcp` and start a shell.
#[cfg(test)]
pub(crate) fn open_shell_over_stream(
    tcp: TcpStream,
    endpoint: &Endpoint,
    opts: &ShellOptions,
) -> Result<OpenShell, String> {
    start_shell(log_in(tcp, endpoint, opts)?, endpoint, opts)
}

/// Request a PTY, start a shell and run the startup command. The session is
/// switched to non-blocking mode before returning.
pub(super) fn start_shell(
    session: Session,
    endpoint: &Endpoint,
    opts: &ShellOptions,
) -> Result<OpenShell, String> {
    let debug = SshDebug::new(opts.verbosity, endpoint.addr());
    debug.at(1, || "Opening a session channel.".to_string());
    let window = if opts.shared() {
        shared::Allowance::SMALLEST
    } else {
        libssh2_sys::LIBSSH2_CHANNEL_WINDOW_DEFAULT
    };
    let packet = libssh2_sys::LIBSSH2_CHANNEL_PACKET_DEFAULT;
    let asked = Instant::now();
    let mut channel = first_request(&session, |session| {
        session.channel_open("session", window, packet, None)
    })
    .map_err(|e| format!("Channel open failed: {}", e))?;
    let opened = asked.elapsed();
    let fd = wake::fd_of(&session);
    let asked = Instant::now();
    let set_up = set_up_shell(&session, &mut channel, opts, &debug, &|limit| {
        wait_for_socket(&session, fd, limit)
    })?;
    let round_trip = opened.min(asked.elapsed());
    // The login command can do anything, and nobody asked for it any more.
    stop_if_cancelled(opts.cancelled.as_deref())?;
    let _ = channel.write_all(&set_up.typed);

    if opts.keepalive_interval > 0 {
        debug.at(2, || {
            format!("Sending a keepalive every {} s.", opts.keepalive_interval)
        });
        session.set_keepalive(true, u32::from(opts.keepalive_interval));
    }
    session.set_blocking(false);
    Ok(OpenShell {
        session,
        channel,
        keepalive_interval: opts.keepalive_interval,
        notice: set_up.notice,
        typed: Vec::new(),
        round_trip,
        place: None,
    })
}

/// A shell that runs, and what it needs before the user has it.
pub(super) struct SetUp {
    pub(super) notice: String,
    /// The variables the server refused, then the login command.
    pub(super) typed: Vec<u8>,
}

/// Request a PTY and a shell on `channel`. `wait` waits for the session to move,
/// for no longer than it is given.
pub(super) fn set_up_shell(
    session: &Session,
    channel: &mut ssh2::Channel,
    opts: &ShellOptions,
    debug: &SshDebug,
    wait: &dyn Fn(Duration),
) -> Result<SetUp, String> {
    // A PTY merges stderr on the server, but a server may still send extended
    // data. Left queued on its own stream it would hide the end of the shell:
    // libssh2 reports no EOF while any data is unread.
    channel
        .handle_extended_data(ssh2::ExtendedData::Merge)
        .map_err(|e| format!("Channel open failed: {}", e))?;
    debug.at(1, || {
        "Requesting a PTY (xterm-256color, 80x24).".to_string()
    });
    let mut asks = vec![ShellAsk::Pty];
    if opts.agent_forwarding {
        request(session, channel, &asks, wait)?;
        asks.clear();
        crate::ssh::agent::request_forwarding(session, channel, debug);
    }
    asks.extend(opts.env.iter().map(ShellAsk::Env));
    asks.push(ShellAsk::Shell);
    debug.at(1, || "Requesting a shell.".to_string());
    let refused = request(session, channel, &asks, wait)?;
    if let Some(command) = opts.startup_command.as_deref() {
        debug.at(2, || format!("Sending startup command: {}", command));
    }
    let mut notice = String::new();
    let mut typed = Vec::new();
    if !refused.is_empty() {
        let names: Vec<_> = refused.iter().map(|var| var.name.as_str()).collect();
        let names = names.join(", ");
        // cmd and PowerShell each want their own words, and nothing says which it is.
        if session.banner().is_some_and(|b| b.contains("Windows")) {
            notice = format!(
                "\x1b[2m[SSIX] The server did not accept these variables: {names}\x1b[0m\r\n"
            );
        } else {
            debug.at(2, || {
                format!("Typing the variables the server refused: {names}")
            });
            typed.extend_from_slice(env::typed_exports(&refused).as_bytes());
        }
    }
    if let Some(command) = opts.startup_command.as_deref() {
        typed.extend_from_slice(command.as_bytes());
        typed.push(b'\n');
    }
    Ok(SetUp { notice, typed })
}

/// What a shell needs before it runs.
#[derive(Clone, Copy)]
enum ShellAsk<'a> {
    Pty,
    Env(&'a EnvVar),
    Shell,
}

impl ShellAsk<'_> {
    fn send(self, channel: &mut ssh2::Channel) -> Result<(), ssh2::Error> {
        match self {
            Self::Pty => channel.request_pty("xterm-256color", None, Some((80, 24, 0, 0))),
            Self::Env(var) => channel.setenv(&var.name, &var.value),
            Self::Shell => channel.shell(),
        }
    }
}

/// Make the requests of `asks`, each without waiting for the answer to the one
/// before, and return the variables the server refused: most accept only the names
/// in their `AcceptEnv`.
///
/// libssh2 keeps one request of each kind under way, so a variable waits for the one
/// before it. Answers come in the order of the requests and do not say which they
/// are for: whichever call takes one, it is for the oldest request.
fn request(
    session: &Session,
    channel: &mut ssh2::Channel,
    asks: &[ShellAsk],
    wait: &dyn Fn(Duration),
) -> Result<Vec<EnvVar>, String> {
    let denied = ssh2::ErrorCode::Session(libssh2_sys::LIBSSH2_ERROR_CHANNEL_REQUEST_DENIED);
    let limit = Duration::from_millis(u64::from(session.timeout()));
    // A session other terminals use is not blocking, and stays so.
    let blocking = session.is_blocking();
    let mut refused = Vec::new();
    // Positions in `asks`: the calls still open, and the requests not answered.
    let (mut calls, mut unanswered) = (Vec::new(), VecDeque::new());
    let (mut next, mut heard) = (0, Instant::now());
    session.set_blocking(false);
    let outcome = loop {
        // What is sent already, then new ones, as long as each goes out whole.
        let mut at = 0;
        let mut answer = None;
        loop {
            if at == calls.len() {
                let same_kind = |&open: &usize| {
                    std::mem::discriminant(&asks[open]) == std::mem::discriminant(&asks[next])
                };
                if next == asks.len() || calls.iter().any(same_kind) {
                    break;
                }
                calls.push(next);
                unanswered.push_back(next);
                next += 1;
            }
            match asks[calls[at]].send(channel) {
                Err(e) if would_block(&e) => {
                    if !matches!(session.block_directions(), ssh2::BlockDirections::Inbound) {
                        break;
                    }
                    at += 1;
                }
                ended => {
                    calls.remove(at);
                    answer = Some(ended);
                    break;
                }
            }
        }
        if let Some(ended) = answer {
            heard = Instant::now();
            let ask = unanswered.pop_front().map(|oldest| asks[oldest]);
            match (ask, ended) {
                (_, Ok(())) => {}
                (Some(ShellAsk::Env(var)), Err(e)) if e.code() == denied => {
                    refused.push(var.clone());
                }
                (Some(ShellAsk::Env(var)), Err(e)) => {
                    break Err(format!("Setting the variable {} failed: {}", var.name, e))
                }
                (Some(ShellAsk::Shell), Err(e)) => {
                    break Err(format!("Shell request failed: {}", e))
                }
                (_, Err(e)) => break Err(format!("PTY request failed: {}", e)),
            }
        } else if calls.is_empty() && next == asks.len() {
            break Ok(refused);
        } else {
            let left = limit.saturating_sub(heard.elapsed());
            if left.is_zero() {
                break Err("The server did not answer the request for a shell".to_string());
            }
            wait(left);
        }
    };
    session.set_blocking(blocking);
    outcome
}

pub(crate) fn open_shell(endpoint: &Endpoint, opts: &ShellOptions) -> Result<OpenShell, String> {
    on_a_login(None, endpoint, opts, || {
        let tcp = connect_endpoint(endpoint, opts.verbosity)?;
        log_in(tcp, endpoint, opts)
    })
}

/// A shell on the session `log_in` makes or, where `opts` lets it, on one that
/// other terminals have open to the same place.
fn on_a_login(
    gateway: Option<&Endpoint>,
    target: &Endpoint,
    opts: &ShellOptions,
    log_in: impl FnOnce() -> Result<Session, String>,
) -> Result<OpenShell, String> {
    if !opts.shared() {
        return start_shell(log_in()?, target, opts);
    }
    let key = shared::LoginKey::new(gateway, target, opts);
    shared::open_shell_on_a_login(key, target, opts, log_in)
}

fn log_in(tcp: TcpStream, endpoint: &Endpoint, opts: &ShellOptions) -> Result<Session, String> {
    open_session_unless_cancelled(
        tcp,
        endpoint,
        opts.verbosity,
        opts.extra_args.as_deref(),
        opts.cancelled.as_deref(),
    )
}

/// Open a shell on `destination` through the jump host `gateway`.
pub(crate) fn open_jump_shell(
    gateway: &Endpoint,
    destination: &Endpoint,
    opts: &ShellOptions,
) -> Result<OpenShell, String> {
    let at_target = |e| format!("Target connect via jump host failed: {}", e);
    let logged_in = std::cell::Cell::new(false);
    on_a_login(Some(gateway), destination, opts, || {
        let stream = bridge_unless_cancelled(
            gateway,
            &destination.host,
            destination.port,
            opts.verbosity,
            opts.cancelled.as_deref(),
        )?;
        // Said here, for the terminals that wait for this login to say it as well.
        let session = log_in(stream, destination, opts).map_err(at_target)?;
        logged_in.set(true);
        Ok(session)
    })
    .map_err(|e| if logged_in.get() { at_target(e) } else { e })
}

// ---------------------------------------------------------------------------
// Interactive shell sessions
// ---------------------------------------------------------------------------

/// What a shell worker does beyond its first connection.
pub struct ShellResilience {
    /// Read when the connection drops, so a settings change made since the
    /// session opened applies.
    pub policy: Arc<dyn Fn() -> ReconnectPolicy + Send + Sync>,
    /// Open the shell again, from the saved connection as it is by then.
    pub reopen: OpenAttempt<OpenShell>,
    pub log: Option<SessionLogPlan>,
}

/// Open an interactive shell on `target`, through the jump host `gateway`
/// when there is one (`ssh -J`), and start its worker.
pub fn start_shell_session(
    gateway: Option<Endpoint>,
    target: Endpoint,
    opts: ShellOptions,
    ctx: SessionContext,
    resilience: ShellResilience,
) -> Result<SessionHandle, String> {
    let _prompts = crate::ssh::auth_prompt::PromptScope::enter(&ctx.output, None);
    let shell = match &gateway {
        Some(gateway) => open_jump_shell(gateway, &target, &opts)?,
        None => open_shell(&target, &opts)?,
    };
    // A shell dropped on its non-blocking session would never be freed.
    let registered = control_channel()
        .and_then(|(handle, control)| ctx.register(handle.clone()).map(|()| (handle, control)));
    let (handle, control) = match registered {
        Ok(pair) => pair,
        Err(e) => {
            crate::ssh::reconnect::Discard::discard(shell);
            return Err(e);
        }
    };
    let (source, via) = match &gateway {
        Some(gateway) => ("jump_host", format!(" via jump host {}", gateway.addr())),
        None => ("ssh", String::new()),
    };
    ctx.log(
        "info",
        source,
        format!(
            "session {} opened to {}@{}{}",
            ctx.session_id,
            target.username,
            target.addr(),
            via
        ),
    );
    let banner = if opts.verbosity >= 1 {
        format!(
            "\x1b[2m[SSIX] Connected to {}{} as {}\x1b[0m\r\n",
            target.addr(),
            via,
            target.username
        )
    } else {
        String::new()
    };
    spawn_shell_worker(shell, ctx, control, banner, source, resilience);
    Ok(handle)
}

pub(super) fn spawn_shell_worker(
    shell: OpenShell,
    ctx: SessionContext,
    control: ControlRx,
    banner: String,
    source: &'static str,
    resilience: ShellResilience,
) {
    thread::spawn(move || {
        ctx.send_output(banner.as_bytes());
        let mut io = ShellIo {
            out: AppOutput {
                log: resilience.log.as_ref().map(|plan| open_log(&ctx, plan)),
                ctx,
            },
            control,
            pty_size: None,
        };
        let mut shell = shell;
        let mut attempts = AttemptCount::default();
        let exit_status = loop {
            let opened = Instant::now();
            io.out.ctx.send_output(shell.notice.as_bytes());
            let reason = match run_io_loop(shell, &mut io) {
                ShellEnd::Closed(exit_status) => break exit_status,
                ShellEnd::Dropped(reason) => reason,
            };
            attempts.shell_ended(opened.elapsed());
            io.out.report_lost(source, &reason);
            let ctx = &io.out.ctx;
            let emit = |event: OutputEvent| {
                log_recovery(ctx, source, &event);
                ctx.send_event(event);
            };
            let reopened = Recovery {
                policy: (resilience.policy)(),
                open: Arc::clone(&resilience.reopen),
                control: &io.control,
                pty_size: &mut io.pty_size,
                attempts: &mut attempts,
                delay: reconnect_delay,
                emit: &emit,
            }
            .run(reason);
            match reopened {
                Some(next) => {
                    io.out.report_reconnected(source);
                    shell = next;
                }
                None => break None,
            }
        };
        io.out.ctx.finish(exit_status);
    });
}

/// The Logs view's record of a recovery.
pub(super) fn log_recovery(ctx: &SessionContext, source: &str, event: &OutputEvent) {
    match event {
        OutputEvent::Reconnecting {
            attempt,
            max_attempts,
            delay_ms,
            ..
        } => ctx.log(
            "info",
            source,
            format!(
                "session {}: reconnect attempt {}/{} in {} ms",
                ctx.session_id, attempt, max_attempts, delay_ms
            ),
        ),
        OutputEvent::ReconnectStopped(error) => ctx.log(
            "warn",
            source,
            format!(
                "session {}: stopped reconnecting: {}",
                ctx.session_id, error.message
            ),
        ),
        _ => {}
    }
}

/// Open the session's log. A session never fails because of its log: the
/// reason shows in the terminal and the Logs view, and the shell goes on.
pub(super) fn open_log(ctx: &SessionContext, plan: &SessionLogPlan) -> LogWriter {
    let ctx = ctx.clone();
    LogWriter::start(plan.clone(), move |event| match event {
        LogEvent::Opened(path) => ctx.log(
            "info",
            "session_log",
            format!("session {}: logging to {}", ctx.session_id, path.display()),
        ),
        LogEvent::Stopped(reason) => ctx.log(
            "warn",
            "session_log",
            format!("session {}: {}", ctx.session_id, reason),
        ),
    })
}

/// Where a shell's output and troubles go. A trait so that tests can run
/// [`run_io_loop`] against a real server without a Tauri app.
pub(super) trait ShellOutput {
    fn output(&mut self, bytes: &[u8]);
    fn warn(&self, message: String);
}

/// A shell worker's state that survives a reconnect.
pub(super) struct ShellIo<O> {
    pub(super) out: O,
    pub(super) control: ControlRx,
    /// The terminal's last known size, for the next shell.
    pub(super) pty_size: Option<(u32, u32)>,
}

impl<O: ShellOutput> ShellIo<O> {
    /// Hand over shell output, counted first so that an ack cannot beat it.
    pub(super) fn print(&mut self, bytes: &[u8]) {
        self.control
            .unacked_output
            .fetch_add(bytes.len() as u64, Ordering::SeqCst);
        self.out.output(bytes);
    }
}

/// The terminal and the session log.
pub(super) struct AppOutput {
    pub(super) ctx: SessionContext,
    pub(super) log: Option<LogWriter>,
}

impl ShellOutput for AppOutput {
    fn output(&mut self, bytes: &[u8]) {
        if bytes.is_empty() {
            return;
        }
        self.ctx.send_output(bytes);
        self.write_log(LogEntry::Output(bytes.to_vec()));
    }

    fn warn(&self, message: String) {
        self.ctx.log(
            "warn",
            "ssh",
            format!("session {}: {}", self.ctx.session_id, message),
        );
    }
}

impl AppOutput {
    pub(super) fn write_log(&mut self, entry: LogEntry) {
        let Some(log) = self.log.as_ref() else { return };
        if let Err(stopped) = log.send(entry) {
            self.log = None;
            // From this thread, so that it never lands inside the shell's output.
            if let Some(reason) = stopped {
                self.ctx.send_output(
                    format!(
                        "\r\n\x1b[33m[SSIX] This session is not being logged: {reason}\x1b[0m\r\n"
                    )
                    .as_bytes(),
                );
            }
        }
    }

    pub(super) fn report_lost(&mut self, source: &str, reason: &str) {
        self.ctx.log(
            "warn",
            source,
            format!(
                "session {}: connection lost: {}",
                self.ctx.session_id, reason
            ),
        );
        self.write_log(LogEntry::Note(format!("Connection lost: {reason}")));
        self.ctx.send_output(TERMINAL_RESTORE);
        self.ctx.emit_error(reason.to_string());
    }

    pub(super) fn report_reconnected(&mut self, source: &str) {
        self.ctx.log(
            "info",
            source,
            format!("session {}: reconnected", self.ctx.session_id),
        );
        self.write_log(LogEntry::Note("Reconnected".to_string()));
        self.ctx
            .send_output(b"\r\n\x1b[2m[SSIX] Reconnected.\x1b[0m\r\n");
        self.ctx.send_event(OutputEvent::Reconnected);
    }
}

/// Longest we wait for a channel close to go out on a non-blocking session.
pub(super) const CLOSE_TIMEOUT: Duration = Duration::from_secs(2);

pub(crate) fn is_eagain(e: &ssh2::Error) -> bool {
    e.code() == ssh2::ErrorCode::Session(LIBSSH2_ERROR_EAGAIN)
}

/// Close a channel, retrying on `EAGAIN`: on a non-blocking session a
/// single `close()` may only queue the request, and dropping the channel
/// then leaks it in libssh2 (and half-open on the server) until the
/// session ends. Returns whether the server's close arrived; OpenSSH sends
/// a command's exit status just before it, so only then is the status known.
pub(crate) fn close_channel(channel: &mut ssh2::Channel) -> bool {
    let deadline = Instant::now() + CLOSE_TIMEOUT;
    let retry = |step: &mut dyn FnMut() -> Result<(), ssh2::Error>| loop {
        match step() {
            Err(e) if is_eagain(&e) && Instant::now() < deadline => {
                thread::sleep(Duration::from_millis(1));
            }
            result => return result.is_ok(),
        }
    };
    retry(&mut || channel.close());
    retry(&mut || channel.wait_close())
}

/// Free a channel under the session's lock. `ssh2` frees channels without
/// taking it (see `ChannelInner`'s `Drop`), yet `libssh2_channel_free` sends
/// packets and changes the session's state. On a session other threads are
/// using, that corrupts the stream: the server reports "Bad packet length"
/// and drops the connection, and every client with it.
pub(crate) fn free_channel(session: &Session, channel: ssh2::Channel) {
    let _locked = session.raw();
    drop(channel);
}

/// Close a shell's channel just before its session goes. On a full socket the
/// close would be left half sent, and libssh2 then never frees the session,
/// shut socket or not, since every later packet waits for it. So the socket is
/// shut first, as for a shell the watchdog drops, and the frees finish. A close
/// that got no reply (a network gone silent) holds the frees up the same way,
/// so the socket is shut then too; the session goes right after either way.
pub(super) fn close_shell(channel: &mut ssh2::Channel, fd: wake::Fd) -> bool {
    if !wake::is_writable(fd) {
        wake::shutdown(fd);
    }
    let closed = close_channel(channel);
    if !closed {
        wake::shutdown(fd);
    }
    closed
}

/// What a shell exited with, read once its channel has closed both ways: the
/// server sends it before its close. `None` for a shell that a signal killed.
/// libssh2 answers 0 for a server that sent no status at all.
pub(super) fn exit_status(channel: &ssh2::Channel) -> Option<i32> {
    let killed = channel
        .exit_signal()
        .map_or(true, |signal| signal.exit_signal.is_some());
    if killed {
        None
    } else {
        channel.exit_status().ok()
    }
}

/// Bytes read from one side that the other has not taken yet. Offered once per
/// pass of a loop, so that whatever is slow here holds up nothing else.
#[derive(Default)]
pub(super) struct Outgoing {
    pub(super) data: Vec<u8>,
    pub(super) sent: usize,
}

impl Outgoing {
    pub(super) fn is_empty(&self) -> bool {
        self.sent == self.data.len()
    }

    pub(super) fn push(&mut self, bytes: &[u8]) {
        self.data.extend_from_slice(bytes);
    }

    /// Offer what is left to `w`, once, and return how much it took. libssh2
    /// must be offered the same bytes again after a refusal, which this does.
    /// A channel with no window left may answer 0 instead of refusing.
    ///
    /// Never `flush`: nothing is buffered on the way out, and an ssh2 channel's
    /// flush throws away what libssh2 has queued to read. For a queued packet
    /// under four bytes, such as the echo of a keystroke, it also sends a window
    /// adjust of about 2^32 and OpenSSH drops the connection over it.
    pub(super) fn send<W: Write>(&mut self, w: &mut W) -> io::Result<usize> {
        if self.is_empty() {
            return Ok(0);
        }
        match w.write(&self.data[self.sent..]) {
            Ok(n) => {
                self.sent += n;
                if self.is_empty() {
                    // A big paste's buffer is given back, not kept for the session.
                    if self.data.capacity() > 64 * 1024 {
                        self.data = Vec::new();
                    } else {
                        self.data.clear();
                    }
                    self.sent = 0;
                }
                Ok(n)
            }
            Err(ref e)
                if matches!(
                    e.kind(),
                    io::ErrorKind::WouldBlock | io::ErrorKind::Interrupted
                ) =>
            {
                Ok(0)
            }
            Err(e) => Err(e),
        }
    }
}

/// Whether a packet is waiting for room on the socket, rather than for the
/// server to open the channel's window.
pub(super) fn send_blocked_on_socket(session: &Session) -> bool {
    matches!(
        session.block_directions(),
        ssh2::BlockDirections::Outbound | ssh2::BlockDirections::Both
    )
}

/// Move what the server has sent from the socket into libssh2's queue, without
/// sending anything. `channel.read` cannot be relied on for it: when the channel
/// needs a bigger window it asks for that first, and libssh2 refuses a new packet
/// while another is half sent, so the read returns without reading. A server with
/// its own output backed up stops reading us, the half-sent packet stays, and
/// neither side moves again. `wait_eof` only reads. The server cannot send more
/// than the window, so the queue is bounded by that.
pub(super) fn take_in(channel: &mut ssh2::Channel) -> Result<(), ssh2::Error> {
    match channel.wait_eof() {
        Err(e) if !is_eagain(&e) => Err(e),
        _ => Ok(()),
    }
}

/// Notices a connection that has gone silent. libssh2 sends keepalives but
/// never checks that they are answered, and a network that drops packets
/// gives TCP nothing to report for many minutes. With `want_reply` set a
/// server must answer each one, so a healthy connection is never quiet for
/// long, whatever the shell is doing.
pub(super) struct KeepaliveWatchdog {
    /// How long a connection may stay quiet; `None` when keepalive is off.
    pub(super) limit: Option<Duration>,
    pub(super) last_heard: Instant,
}

impl KeepaliveWatchdog {
    pub(super) fn new(keepalive_interval: u16, now: Instant) -> Self {
        let interval = u32::from(keepalive_interval).max(KEEPALIVE_MIN_INTERVAL_SECS);
        Self {
            limit: (keepalive_interval > 0)
                .then(|| Duration::from_secs(u64::from(interval * KEEPALIVE_MAX_MISSED))),
            last_heard: now,
        }
    }

    pub(super) fn enabled(&self) -> bool {
        self.limit.is_some()
    }

    pub(super) fn heard(&mut self, now: Instant) {
        self.last_heard = now;
    }

    /// The silence so far, once it exceeds the limit.
    pub(super) fn silence(&self, now: Instant) -> Option<Duration> {
        let silence = now.saturating_duration_since(self.last_heard);
        (silence >= self.limit?).then_some(silence)
    }
}

/// How a shell's connection ended.
pub(super) enum ShellEnd {
    /// The shell exited or the user closed the session: nothing to reconnect.
    /// With the status the shell exited with, where it did and the server said
    /// so (see [`exit_status`]).
    Closed(Option<i32>),
    /// The connection died under a live shell.
    Dropped(String),
}

/// A failed read or write means the connection died, unless the shell had
/// already ended: then only its last goodbye was lost.
pub(super) fn after_io_error(
    channel: &mut ssh2::Channel,
    shared: bool,
    reason: String,
) -> ShellEnd {
    if server_sent_eof(channel) {
        if !shared {
            close_channel(channel);
        }
        ShellEnd::Closed(None)
    } else {
        ShellEnd::Dropped(reason)
    }
}

/// Whether the server has ended the channel, with or without unread data.
/// `Channel::eof` says no while data is queued, and when the server's last
/// output, EOF and close arrive with the end of the connection, that data can
/// no longer be read. `wait_close` refuses without any I/O until EOF is in.
pub(super) fn server_sent_eof(channel: &mut ssh2::Channel) -> bool {
    !matches!(
        channel.wait_close(),
        Err(e) if e.code() == ssh2::ErrorCode::Session(LIBSSH2_ERROR_INVAL)
    )
}

/// Pump shell output to the frontend and frontend input to the shell until
/// the channel closes, the frontend disconnects or the connection dies.
pub(super) fn run_io_loop<O: ShellOutput>(shell: OpenShell, io: &mut ShellIo<O>) -> ShellEnd {
    let OpenShell {
        session,
        mut channel,
        keepalive_interval,
        typed,
        place,
        ..
    } = shell;
    let mut unsent = shared::Unsent {
        allowance: place.is_some().then(shared::Allowance::new),
        ..Default::default()
    };
    // Input the server's side has not taken yet. Never waited for here: the
    // loop has to go on reading, and the watchdog judges a server that stops.
    unsent.input.push(&typed);
    // A reconnected shell starts at the PTY's default size; the terminal only
    // reports a size when it changes.
    unsent.resize.wanted = io.pty_size;
    let end = pump_shell(
        &session,
        &mut channel,
        keepalive_interval,
        &mut unsent,
        place.as_ref(),
        io,
    );
    let Some(place) = place else {
        return end;
    };
    if matches!(end, ShellEnd::Dropped(_)) {
        place.link_ended();
        place.free(channel);
        return end;
    }
    let exited = server_sent_eof(&mut channel);
    let status = place.close(channel, unsent);
    ShellEnd::Closed(status.filter(|_| exited))
}

/// Close a shell that has its session for itself, and say what it exited with.
/// A shared one is closed by [`run_io_loop`].
fn end_shell(channel: &mut ssh2::Channel, fd: wake::Fd, shared: bool) -> Option<i32> {
    (!shared && close_shell(channel, fd))
        .then(|| exit_status(channel))
        .flatten()
}

/// [`run_io_loop`], up to the end of the shell.
fn pump_shell<O: ShellOutput>(
    session: &Session,
    channel: &mut ssh2::Channel,
    keepalive_interval: u16,
    unsent: &mut shared::Unsent,
    place: Option<&shared::Place>,
    io: &mut ShellIo<O>,
) -> ShellEnd {
    let shared = place.is_some();
    let login = place.map(|place| &*place.login);
    // Where the others on this session wake this thread for what they took in.
    let seat = login.and_then(|login| {
        let readers = &login.readers;
        readers
            .join(channel)
            .map(|(id, wake)| TunnelSeat { readers, id, wake })
    });
    let _in_turn = (login.zip(seat.as_ref())).map(|(login, seat)| login.in_turn(seat.id));
    // Serves a forwarded agent for as long as this shell's connection lives.
    let agent_pump = crate::ssh::agent::ForwardPump::start(session);
    let mut buf = vec![0u8; 32 * 1024];
    let mut pending: Vec<u8> = Vec::with_capacity(OUTPUT_COALESCE_MAX);
    let fds = [wake::fd_of(session), io.control.wake.fd()];
    let mut watchdog = KeepaliveWatchdog::new(keepalive_interval, Instant::now());
    let mut send_blocked = false;
    // What was refused is offered again, whoever waits: it may be half sent.
    let mut refused = false;
    // The pump's last pass over a finished agent channel can pull this shell's
    // next packet into libssh2: a pass after it stopped serving reads that first.
    let mut pump_was_serving = false;

    loop {
        let mut active = false;
        let mut eof = false;
        pending.clear();

        // Bytes on the socket prove the server is there, even when libssh2
        // consumes them without producing shell output (a keepalive reply). The
        // agent pump may have got to them first, and says so. Asked every pass,
        // so that what it says is never old news.
        let pump_heard = agent_pump
            .as_ref()
            .is_some_and(crate::ssh::agent::ForwardPump::take_heard);
        // Asked before this pass reads: what came before the hang-up is there by then.
        let hung_up = send_blocked && wake::hung_up(fds[0]);
        let socket_had_input = wake::is_readable(fds[0]);
        if watchdog.enabled() && (pump_heard || socket_had_input) {
            watchdog.heard(Instant::now());
        }
        // Whichever terminal reads them, they prove it for all.
        if let Some(login) = login {
            if socket_had_input {
                login.hear();
            }
            if login.last_heard() > watchdog.last_heard {
                watchdog.heard(login.last_heard());
            }
        }

        // Above the limit, leave the output where it is: unread, it keeps the SSH
        // window shut. Everything else in this loop goes on, so a Ctrl+C gets
        // through to stop a flood.
        let paused = io.control.unacked_output.load(Ordering::SeqCst) >= OUTPUT_PAUSE_BYTES;

        // Drain everything the remote has for us. Extended data arrives here
        // too: `set_up_shell` merges it into this stream.
        let may_read = unsent
            .allowance
            .as_mut()
            .is_none_or(|allowance| allowance.settle(channel));
        if !may_read {
            if let Err(e) = take_in(channel) {
                return after_io_error(channel, shared, format!("SSH read error: {}", e));
            }
        }
        if !paused && may_read {
            loop {
                match channel.read(&mut buf) {
                    Ok(0) => {
                        eof = true;
                        break;
                    }
                    Ok(n) => {
                        pending.extend_from_slice(&buf[..n]);
                        active = true;
                        watchdog.heard(Instant::now());
                        if pending.len() >= OUTPUT_COALESCE_MAX {
                            break;
                        }
                    }
                    Err(ref e) if e.kind() == io::ErrorKind::WouldBlock => break,
                    Err(e) => {
                        io.print(&pending);
                        return after_io_error(channel, shared, format!("SSH read error: {}", e));
                    }
                }
            }
        }
        if !pending.is_empty() {
            if let Some((allowance, login)) = unsent.allowance.as_mut().zip(login) {
                allowance.received(session, channel, pending.len(), login.round_trip());
            }
            if let Some(login) = login {
                login.hear();
            }
        }
        io.print(&pending);

        // Apply everything the frontend queued.
        loop {
            match io.control.rx.try_recv() {
                Ok(SessionMsg::Write(data)) => unsent.input.push(&data),
                Ok(SessionMsg::Resize { cols, rows }) => {
                    io.pty_size = Some((cols, rows));
                    unsent.resize.wanted = io.pty_size;
                }
                Ok(SessionMsg::Disconnect) | Err(TryRecvError::Disconnected) => {
                    end_shell(channel, fds[0], shared);
                    return ShellEnd::Closed(None);
                }
                Ok(SessionMsg::Reconnect | SessionMsg::CancelReconnect) => {}
                Err(TryRecvError::Empty) => break,
            }
        }

        let resizing = unsent.resize.wanted.is_some();
        if let Err(e) = unsent
            .resize
            .send(|cols, rows| channel.request_pty_size(cols, rows, None, None))
        {
            io.out.warn(format!("resize failed: {}", e));
        }
        let may_begin = refused
            || unsent.input.is_empty()
            || (login.zip(seat.as_ref()))
                .is_none_or(|(login, seat)| login.turns.may_begin(seat.id));
        match if may_begin {
            unsent.input.send(channel)
        } else {
            Ok(0)
        } {
            Ok(0) => refused = may_begin && !unsent.input.is_empty(),
            Ok(_) => {
                refused = false;
                active = true;
                // A full socket that has room again was emptied by the server's
                // TCP acknowledging it. Keepalives can starve while input fills
                // every gap, so this is what says the server is there.
                if send_blocked {
                    watchdog.heard(Instant::now());
                }
            }
            Err(e) => return after_io_error(channel, shared, format!("SSH write error: {}", e)),
        }

        // libssh2 reports a lost connection as a failed read, so a read of 0
        // always comes from the server's own EOF or close.
        if eof || channel.eof() {
            return ShellEnd::Closed(end_shell(channel, fds[0], shared));
        }

        // Before giving up on the connection, end it: while the socket still
        // counts as connected, the frees wait for a server reply and give up
        // without freeing, as `SshUplink::close` explains for forwards. Once
        // the server has sent EOF while paused, all the output is in and only
        // the terminal is awaited: a server may hang up meanwhile, and that is
        // no lost connection.
        let mut keepalive_due_in = None;
        if watchdog.enabled() && !(paused && server_sent_eof(channel)) {
            match send_due_keepalive(session, fds[0]) {
                Ok(due_in) => keepalive_due_in = due_in,
                Err(e) => {
                    wake::shutdown(fds[0]);
                    return ShellEnd::Dropped(format!("SSH keepalive failed: {}", e));
                }
            }
            if let Some(silence) = watchdog.silence(Instant::now()) {
                wake::shutdown(fds[0]);
                return ShellEnd::Dropped(format!(
                    "The server did not answer for {} s. If it ignores keepalives, \
                     set this connection's keepalive to 0.",
                    silence.as_secs()
                ));
            }
        }

        let sending = !unsent.input.is_empty() || unsent.resize.wanted.is_some();
        send_blocked = !active && send_blocked_on_socket(session);
        if let Some((login, seat)) = login.zip(seat.as_ref()) {
            let wants = sending
                || (unsent.allowance.as_ref()).is_some_and(shared::Allowance::is_owed)
                || channel.read_window().remaining < shared::Allowance::SMALLEST / 4 * 3;
            // One kept waiting above is in line already, and stays.
            if may_begin {
                login.held_up(seat.id, wants && send_blocked);
            }
        }
        if let Some(seat) = &seat {
            // What this pass took in for the others, they hear of now.
            seat.readers.caught_up(seat.id);
            seat.readers.wake_waiting(Some(seat.id));
            if active {
                seat.readers.take_watch(seat.id);
            }
        }
        // What had come before is printed by then. A server that hung up takes no
        // more, and with a packet half sent libssh2 may read nothing that would say
        // so: what waits on the socket would count as a sign of life for ever.
        let gone = hung_up && send_blocked && !paused;
        if !active && gone {
            // The shell's goodbye may have come with the hang-up: then it ended, and
            // nothing is to reconnect it.
            let _ = take_in(channel);
        }
        if !active && (gone || login.is_some_and(|login| login.ended.load(Ordering::SeqCst))) {
            return after_io_error(channel, shared, "The connection was lost.".to_string());
        }
        if !active {
            // While paused this also keeps the watchdog's view of the socket true
            // and notices a lost connection, and sshd, its output moving, goes on
            // reading what is sent to it.
            if sending || send_blocked || paused {
                if let Err(e) = take_in(channel) {
                    return after_io_error(channel, shared, format!("SSH read error: {}", e));
                }
                if let Some(seat) = &seat {
                    seat.readers.wake_waiting(Some(seat.id));
                }
                // A write reads the socket too, so output may wait in libssh2
                // with nothing left on the socket to wake this thread.
                if !paused && !send_blocked && channel.read_window().available > 0 {
                    continue;
                }
            }
            let serving = agent_pump
                .as_ref()
                .is_some_and(crate::ssh::agent::ForwardPump::serving);
            let readers = 1 + usize::from(serving || pump_was_serving);
            pump_was_serving = serving;
            // A shut window has to wait for the server: the socket is writable
            // all along, and waiting on that would spin.
            let socket = [fds[0]];
            let writable: &[wake::Fd] = if send_blocked { &socket } else { &[] };
            // Once the server has sent EOF `take_in` reads nothing, so what
            // came behind it (exit status, close) keeps the socket readable
            // and a wait on it would spin until the terminal catches up. Its
            // ack comes through the wake pipe, which is enough to wait on.
            // Before EOF the socket stays in the wait: a flood has to go on
            // being read, or the server stops taking what is sent to it.
            let unread = paused && wake::is_readable(fds[0]) && server_sent_eof(channel);
            let mut readable = vec![fds[1]];
            // Of the terminals on one session, one sleeps on its socket and wakes
            // the others. It must be one that reads.
            let watching = match &seat {
                None => true,
                Some(seat) if unread => {
                    seat.readers.give_up_watch(seat.id);
                    false
                }
                Some(seat) => seat.readers.watch(seat.id),
            };
            if watching && !unread {
                readable.push(fds[0]);
            }
            if let Some(seat) = &seat {
                readable.push(seat.wake.fd());
                // Taken in by another thread since this pass read the channel, and
                // already counted as seen: nothing would wake this for it.
                if !paused && !send_blocked && channel.read_window().available > 0 {
                    continue;
                }
            }
            // Alone on its session with nothing on its way, every event wakes it:
            // only the keepalive has a time. Not after a pass that sent a keepalive
            // or a resize: sending can read the socket (a rekey resumed), and leave
            // output queued in libssh2 with nothing on the socket to wake this.
            let keepalive_sent = keepalive_due_in
                .is_some_and(|due_in| due_in.as_secs() >= u64::from(keepalive_interval));
            let resized = resizing && unsent.resize.wanted.is_none();
            let wait = if readers <= 1
                && !sending
                && !send_blocked
                && !paused
                && !keepalive_sent
                && !resized
            {
                quiet_wait(watchdog.enabled().then_some(keepalive_due_in))
            } else if login.is_some() && sending {
                // The server's leave to send more may be taken in by another terminal,
                // which has no way to tell.
                idle_wait(2)
            } else {
                idle_wait(readers)
            };
            // Without a place to be woken at, look often.
            let wait = if login.is_some() && seat.is_none() {
                idle_wait(2)
            } else {
                wait
            };
            wake::wait_ready(&readable, writable, wait);
            io.control.wake.drain();
            if let Some(seat) = &seat {
                seat.wake.drain();
            }
        }
    }
}

/// How long an idle reader of a session may sleep. Another thread reading the
/// same session can pull its packet into libssh2's queue without the socket ever
/// turning readable for the sleeper, so then it cannot sleep for long. That is the
/// usual case with company, not a rare race: poll looks at the socket again after
/// waking, so the first thread's read sends the others back to sleep.
///
/// Each expiry costs a pass over the session's lock, which is why the wait stretches
/// with the readers: 300 clients at 10 ms would be 30,000 passes a second.
pub(super) fn idle_wait(readers: usize) -> Duration {
    if readers <= 1 {
        return WAIT_MAX;
    }
    // 25 steps is WAIT_MAX.
    SHARED_WAIT_STEP * (readers / SHARED_WAIT_READERS).clamp(1, 25) as u32
}

/// Longest a reader alone on its session sleeps with nothing to do. Every event
/// wakes it anyway; this bounds one missed some other way.
pub(super) const QUIET_WAIT_MAX: Duration = Duration::from_secs(5);

/// How long a reader alone on its session, with nothing on its way, may sleep:
/// until the next keepalive is due (`Some(due_in)`, `None` inside when the socket
/// was full), or `QUIET_WAIT_MAX` with keepalives off (`None`).
pub(super) fn quiet_wait(keepalive: Option<Option<Duration>>) -> Duration {
    match keepalive {
        None => QUIET_WAIT_MAX,
        Some(None) => WAIT_MAX,
        Some(Some(due_in)) => due_in.clamp(WAIT_MAX, QUIET_WAIT_MAX),
    }
}

/// How long a tunnel may sleep, `since_moved` after it last carried a byte. One in
/// use keeps the short wait however many others there are, since a client that
/// sent something expects an answer, and that answer would otherwise take the
/// whole of a long wait, as [`idle_wait`] says.
pub(super) fn tunnel_wait(readers: usize, since_moved: Duration) -> Duration {
    idle_wait(if since_moved < TUNNEL_IN_USE_FOR {
        readers.min(2)
    } else {
        readers
    })
}

/// Send a keepalive if one is due and the socket can take it now. On a full
/// socket libssh2 reports success, counts the keepalive as sent and leaves it
/// queued, and until the next one comes due every other packet is refused as
/// "try again". A write waiting on that would never see the next one, and
/// would time out on a healthy connection.
/// `Some` says how long until the next one is due; `None` when the socket was full.
pub(crate) fn send_due_keepalive(
    session: &Session,
    fd: wake::Fd,
) -> Result<Option<Duration>, ssh2::Error> {
    if !wake::is_writable(fd) {
        return Ok(None);
    }
    session
        .keepalive_send()
        .map(|secs| Some(Duration::from_secs(u64::from(secs))))
}

/// A PTY size on its way to the server. libssh2 keeps a window-change it could
/// not finish sending and refuses every other packet until it is retried, so one
/// left behind jams the session. It cannot be retried in a loop on the spot
/// either: while input is half sent the refusal lasts until the input goes, and
/// that needs the worker's loop. So it is offered once per pass, like input.
#[derive(Default)]
pub(super) struct PtyResize {
    pub(super) wanted: Option<(u32, u32)>,
    /// The size libssh2 has kept: a retry sends this, whatever it is asked for.
    pub(super) kept: Option<(u32, u32)>,
}

impl PtyResize {
    pub(super) fn send(
        &mut self,
        send: impl FnOnce(u32, u32) -> Result<(), ssh2::Error>,
    ) -> Result<(), ssh2::Error> {
        let Some(size) = self.wanted else {
            return Ok(());
        };
        match send(size.0, size.1) {
            Err(e) if is_eagain(&e) => {
                self.kept.get_or_insert(size);
                Ok(())
            }
            result => {
                // A newer size that came in meanwhile has still to go.
                if self.kept.take().is_none_or(|kept| kept == size) {
                    self.wanted = None;
                }
                result
            }
        }
    }
}

// ---------------------------------------------------------------------------
// Hops: jump hosts (ssh -J)
// ---------------------------------------------------------------------------

#[cfg(test)]
mod idle_wait_tests {
    use super::*;

    #[test]
    fn a_reader_with_company_cannot_sleep_for_long() {
        assert_eq!(idle_wait(1), WAIT_MAX);
        assert_eq!(idle_wait(2), SHARED_WAIT_STEP);
        assert!(SHARED_WAIT_STEP < WAIT_MAX);
    }

    #[test]
    fn the_idle_wait_stretches_with_the_readers_up_to_the_longest_wait() {
        assert_eq!(idle_wait(15), Duration::from_millis(10));
        assert_eq!(idle_wait(16), Duration::from_millis(20));
        assert_eq!(idle_wait(300), WAIT_MAX);
        assert_eq!(idle_wait(1024), WAIT_MAX);
    }

    #[test]
    fn a_tunnel_in_use_keeps_the_short_wait_among_idle_ones() {
        let long_ago = TUNNEL_IN_USE_FOR;
        assert_eq!(tunnel_wait(300, Duration::ZERO), SHARED_WAIT_STEP);
        assert_eq!(tunnel_wait(300, long_ago), WAIT_MAX);
        assert_eq!(tunnel_wait(1, Duration::ZERO), WAIT_MAX);
    }
}
