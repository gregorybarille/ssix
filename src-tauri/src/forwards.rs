//! Port forwards on top of the session helpers in `crate::ssh`.
//!
//! Three kinds share one engine:
//!
//! - **Local** (`ssh -L`, [`start_port_forward`]): a listener on
//!   `<bind_address>:<local_port>` whose every accepted connection goes through
//!   the SSH server over a `direct-tcpip` channel to a fixed destination.
//! - **Dynamic** (`ssh -D`, [`start_dynamic_forward`]): the same listener, but
//!   a SOCKS5 proxy: each client names its own destination (see [`socks5`]).
//! - **Remote** (`ssh -R`, [`start_remote_forward`]): the SSH server listens
//!   on its own loopback, and every connection it accepts comes back as a
//!   `forwarded-tcpip` channel that is connected to a target on this side.
//!
//! A forward is a session like any other: it registers a [`SessionHandle`]
//! in `SshState`, only `SessionMsg::Disconnect` means anything to it, and it
//! reports state changes to the frontend on `ssix:forward:status:{id}`
//! (see [`forward_status_event`], mirrored in `src/lib/events.ts`). How it
//! ended travels on the session's output channel like a shell's, so it is
//! never lost: an `error` when it was not asked to stop, then `closed`.
//!
//! Each forward has one supervisor thread ([`supervise`]) and one thread per
//! client. The supervisor accepts clients and watches the SSH session, which
//! nothing else reads while no client is connected: it answers what the
//! server sends (keepalives, rekeying) and notices when the session dies.
//! When the forward ends, for whatever reason, the supervisor closes the
//! port, shuts down every client's socket, and closes the session.

use std::io;
use std::net::{IpAddr, Ipv4Addr, Shutdown, SocketAddr, TcpListener, TcpStream};
use std::os::raw::{c_long, c_void};
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::sync::mpsc::TryRecvError;
use std::sync::{Arc, Mutex, TryLockError};
use std::thread;
use std::time::{Duration, Instant};

use dashmap::DashMap;
use serde::Serialize;
use ssh2::{Channel, ErrorCode, Session};
use tauri::Emitter;

use crate::ssh::debug::SshDebug;
use crate::ssh::{
    close_channel, connect_endpoint, connect_tcp, control_channel, forward_bidi, free_channel,
    is_eagain, open_authenticated_session_over_stream, wake, ControlRx, Endpoint, SessionContext,
    SessionHandle, SessionMsg, SessionReaders, Traffic, SESSION_TIMEOUT_MS, SHARED_WAIT_STEP,
};

mod socks5;

// The server's own refusal of a channel (`CHANNEL_OPEN_FAILURE`) or of a
// request (`REQUEST_FAILURE`), and no reply within the read timeout.
use libssh2_sys::{
    LIBSSH2_ERROR_CHANNEL_FAILURE, LIBSSH2_ERROR_REQUEST_DENIED, LIBSSH2_ERROR_TIMEOUT,
};

/// The address a remote forward asks the server to listen on. `ssh -R` sends
/// the same when it is given none: loopback only, unless the server's
/// `GatewayPorts yes` says otherwise.
const REMOTE_BIND_ADDRESS: &str = "localhost";

/// How long the server gets to answer a channel open; see [`SshUplink::open_direct`].
const OPEN_REPLY_TIMEOUT: Duration = Duration::from_millis(SESSION_TIMEOUT_MS as u64);
/// Backstop for an open whose request cannot even be sent (the socket's send
/// buffer stays full), which libssh2's reply timeout does not cover.
const OPEN_DEADLINE: Duration = Duration::from_secs(SESSION_TIMEOUT_MS as u64 / 1000 + 5);
/// What to tell the user about a remote forward's listen request that failed.
/// Only a denied request is the server's decision; the rest is the connection.
fn listen_error_message(server: &str, port: u16, error: &ssh2::Error) -> String {
    match error.code() {
        ErrorCode::Session(LIBSSH2_ERROR_REQUEST_DENIED) => format!(
            "SSH server {} refused to listen on port {}. The port may be in use, \
             or the server's AllowTcpForwarding may not allow it.",
            server, port
        ),
        ErrorCode::Session(LIBSSH2_ERROR_TIMEOUT) => format!(
            "Timed out asking SSH server {} to listen on port {}. Check the connection to it.",
            server, port
        ),
        _ => format!(
            "Lost the connection to SSH server {} while asking it to listen on port {}: {}",
            server, port, error
        ),
    }
}

/// What to tell the user about a channel open that failed. libssh2 gives
/// running out of time no message of its own ("Unexpected error").
fn open_error_message(error: &ssh2::Error, host: &str, port: u16) -> String {
    if error.code() == ErrorCode::Session(LIBSSH2_ERROR_TIMEOUT) {
        format!("timed out opening a channel to {}:{}", host, port)
    } else {
        error.to_string()
    }
}

/// A channel type no server implements, for [`Uplink::probe`].
const PROBE_CHANNEL_TYPE: &str = "ssix-probe@ssix.invalid";

/// Clients a forward serves at once, counted from when they are accepted. Each
/// costs a thread and two descriptors.
const MAX_CLIENTS: usize = 1024;

/// Clients a forward accepts before it looks for a stop again.
const ACCEPT_BATCH: usize = 64;

/// How long a forward stops accepting when no descriptor is free. On Linux the
/// connection stays queued and the listener readable, so the supervisor would spin.
const OUT_OF_DESCRIPTORS_PAUSE: Duration = Duration::from_millis(100);

/// The soft limit on open files the app asks for, room for several full forwards.
#[cfg(unix)]
const WANTED_OPEN_FILES: libc::rlim_t = 10_240;

/// How long a SOCKS client gets for its whole handshake.
const SOCKS_HANDSHAKE_TIMEOUT: Duration = Duration::from_secs(10);

/// Longest the supervisor sleeps while clients are connected, so it notices
/// the last one leaving and starts watching the session's socket.
const CLIENTS_TICK: Duration = Duration::from_millis(250);
/// The same for a remote forward, where a client's read can also pull in the
/// next `forwarded-tcpip` connection without the socket ever waking anyone.
const REMOTE_CLIENTS_TICK: Duration = Duration::from_millis(20);

/// How often a forward with clients reports its traffic.
const TRAFFIC_INTERVAL: Duration = Duration::from_secs(1);

/// How often a forward checks on its session, and how much silence it takes.
#[derive(Clone, Copy)]
struct Timing {
    probe_interval: Duration,
    /// Probes in a row the server may leave unanswered, like `ssh`'s
    /// `ServerAliveCountMax`: a short outage must not end a forward.
    max_missed_probes: u32,
    /// How long clients get to close their channels before the session goes.
    client_drain: Duration,
}

const TIMING: Timing = Timing {
    probe_interval: Duration::from_secs(30),
    max_missed_probes: 3,
    client_drain: Duration::from_secs(3),
};

/// Status payload a forward emits on `ssix:forward:status:{id}`. Mirrored by
/// `ForwardStatus` in `src/store/usePortForwardsStore.ts`.
#[derive(Serialize, Clone)]
pub struct ForwardStatus {
    /// "client_connected" | "client_closed" | "client_error"
    /// (one client could not be served; the forward goes on) | "traffic" (about
    /// once a second while bytes move, and once at zero when they stop or the
    /// last client has left) | "error" (the forward ended; the same message
    /// follows on the output channel).
    pub state: &'static str,
    pub message: Option<String>,
    pub active_clients: usize,
    /// Since this forward started: to the SSH server and from it.
    pub bytes_sent: u64,
    pub bytes_received: u64,
    /// Over the last sample, as of the latest "traffic" status.
    pub sent_per_second: u64,
    pub received_per_second: u64,
}

/// Event names are namespaced under `ssix:` and mirrored in
/// `src/lib/events.ts`; both sides MUST go through these helpers.
pub(crate) fn forward_status_event(session_id: &str) -> String {
    format!("ssix:forward:status:{}", session_id)
}

/// Where a forward reports to: the app, through [`SessionContext`], or a
/// recorder in tests, which have no Tauri runtime to build a context from.
pub(crate) trait ForwardEvents: Send + Sync + 'static {
    /// Put the session in the registry before its supervisor starts.
    fn register(&self, handle: SessionHandle) -> Result<(), String>;
    fn status(&self, status: ForwardStatus);
    fn log(&self, level: &str, message: String);
    /// The forward is over and nothing follows. `error` says why when it
    /// was not asked to stop.
    fn ended(&self, error: Option<String>);
}

impl ForwardEvents for SessionContext {
    fn register(&self, handle: SessionHandle) -> Result<(), String> {
        SessionContext::register(self, handle)
    }

    fn status(&self, status: ForwardStatus) {
        let _ = self
            .app
            .emit(&forward_status_event(&self.session_id), status);
    }

    fn log(&self, level: &str, message: String) {
        let message = format!("session {}: {}", self.session_id, message);
        SessionContext::log(self, level, "forward", message);
    }

    fn ended(&self, error: Option<String>) {
        if let Some(message) = error {
            self.emit_error(message);
        }
        self.finish(None);
    }
}

/// The local sockets of a forward's clients, so ending the forward can reach
/// clients busy on their own threads: shutting down its socket makes
/// [`forward_bidi`] see EOF, close the channel and return.
#[derive(Default)]
struct ClientSet {
    sockets: DashMap<u64, TcpStream>,
    next_id: AtomicU64,
    closed: AtomicBool,
}

/// A client's place in the [`ClientSet`], given up when the client is done.
struct ClientSlot<'a> {
    set: &'a ClientSet,
    id: u64,
}

impl Drop for ClientSlot<'_> {
    fn drop(&mut self) {
        self.set.sockets.remove(&self.id);
    }
}

impl ClientSet {
    /// Add a duplicate of a client's socket. `None` means the forward is
    /// ending: the caller drops the client.
    fn register(&self, clone: TcpStream) -> Option<ClientSlot<'_>> {
        let id = self.next_id.fetch_add(1, Ordering::SeqCst);
        self.sockets.insert(id, clone);
        // Checked after the insert: `close_all` sets the flag before walking
        // the set, so a client either is seen there or sees the flag here.
        if self.closed.load(Ordering::SeqCst) {
            self.sockets.remove(&id);
            return None;
        }
        Some(ClientSlot { set: self, id })
    }

    fn close_all(&self) {
        self.closed.store(true, Ordering::SeqCst);
        for socket in self.sockets.iter() {
            let _ = socket.shutdown(Shutdown::Both);
        }
    }
}

/// Close a channel no client will use.
fn discard_channel(session: &Session, mut channel: Channel) {
    close_channel(&mut channel);
    free_channel(session, channel);
}

/// Counts as reading the session for as long as it is held.
struct SessionReader<'a>(&'a SessionReaders);

impl Drop for SessionReader<'_> {
    fn drop(&mut self) {
        self.0.remove_reader();
    }
}

/// What a forward's supervisor and client threads share.
struct Hub {
    clients: ClientSet,
    /// Clients with a tunnel up, as reported to the frontend.
    active: AtomicUsize,
    /// How many read the session, for [`forward_bidi`], whose socket wait
    /// misses packets another reader took in: the tunnels, clients opening a
    /// channel, a probe, and the supervisor of a remote forward, which reads
    /// it to accept.
    session_readers: SessionReaders,
    /// Client threads still running, whatever stage they are at.
    in_flight: AtomicUsize,
    /// A client's open timed out. That may only be a destination the server
    /// cannot reach, so nothing is counted yet: new opens wait while the
    /// probe asks the server itself, which a stream of opens would otherwise
    /// keep `Busy`.
    probe_first: AtomicBool,
    events: Box<dyn ForwardEvents>,
    traffic: Traffic,
    sent_per_second: AtomicU64,
    received_per_second: AtomicU64,
}

impl Hub {
    fn new(events: Box<dyn ForwardEvents>, session_readers: usize) -> Self {
        Self {
            clients: ClientSet::default(),
            active: AtomicUsize::new(0),
            session_readers: SessionReaders::new(session_readers),
            in_flight: AtomicUsize::new(0),
            probe_first: AtomicBool::new(false),
            events,
            traffic: Traffic::default(),
            sent_per_second: AtomicU64::new(0),
            received_per_second: AtomicU64::new(0),
        }
    }

    /// A client's place, or `None` to drop it: the forward is ending, or the
    /// socket could not be duplicated (no descriptor free), which is reported.
    fn admit(&self, stream: &TcpStream) -> Option<ClientSlot<'_>> {
        match stream.try_clone() {
            Ok(clone) => self.clients.register(clone),
            Err(e) => {
                self.status(
                    "client_error",
                    Some(format!("Could not accept a new client: {}", e)),
                );
                None
            }
        }
    }

    fn status(&self, state: &'static str, message: Option<String>) {
        self.events.status(ForwardStatus {
            state,
            message,
            active_clients: self.active.load(Ordering::SeqCst),
            bytes_sent: self.traffic.sent.load(Ordering::Relaxed),
            bytes_received: self.traffic.received.load(Ordering::Relaxed),
            sent_per_second: self.sent_per_second.load(Ordering::Relaxed),
            received_per_second: self.received_per_second.load(Ordering::Relaxed),
        });
    }

    /// Say how much has gone through, when `meter` says it is time.
    fn report_traffic(&self, meter: &mut TrafficMeter) {
        let totals = (
            self.traffic.sent.load(Ordering::Relaxed),
            self.traffic.received.load(Ordering::Relaxed),
        );
        let clients = self.in_flight.load(Ordering::SeqCst) > 0;
        let Some((sent, received)) = meter.sample(totals, clients, Instant::now()) else {
            return;
        };
        self.sent_per_second.store(sent, Ordering::Relaxed);
        self.received_per_second.store(received, Ordering::Relaxed);
        self.status("traffic", None);
    }

    /// Wait for the probe an open that timed out asked for. The supervisor
    /// clears the flag after the probe, and when the forward ends.
    fn wait_for_probe(&self) {
        while self.probe_first.load(Ordering::SeqCst) {
            thread::sleep(Duration::from_millis(10));
        }
    }

    /// Take `opens` for an open once no probe is wanted. An open that timed out
    /// asks for one while the opens queued behind it already wait for the lock,
    /// so each looks again once it has it: otherwise each would wait out its own
    /// timeout before the probe could run.
    fn lock_for_open<'a>(&self, opens: &'a Mutex<()>) -> std::sync::MutexGuard<'a, ()> {
        loop {
            self.wait_for_probe();
            let open = opens.lock().unwrap_or_else(|e| e.into_inner());
            if !self.probe_first.load(Ordering::SeqCst) {
                return open;
            }
        }
    }

    fn reading_session(&self) -> SessionReader<'_> {
        self.session_readers.add_reader();
        SessionReader(&self.session_readers)
    }

    /// Run `work` on a thread of its own. With no room for the client or no
    /// thread to give it, `work` is dropped with the client in it, and the forward
    /// goes on. A caller whose `work` holds a channel must hold the session's lock
    /// around this; see [`free_channel`].
    fn spawn_client(self: &Arc<Self>, work: impl FnOnce(&Hub) + Send + 'static) {
        self.start_client(work, |thread| {
            thread::Builder::new().spawn(thread).map(drop)
        });
    }

    /// Whether the forward already serves its limit of clients, saying so
    /// when it does.
    fn turn_away(&self) -> bool {
        if self.in_flight.load(Ordering::SeqCst) < MAX_CLIENTS {
            return false;
        }
        self.status(
            "client_error",
            Some(format!(
                "Closed a new client: this forward already serves {MAX_CLIENTS}, its limit"
            )),
        );
        true
    }

    fn start_client(
        self: &Arc<Self>,
        work: impl FnOnce(&Hub) + Send + 'static,
        spawn: impl FnOnce(Box<dyn FnOnce() + Send>) -> io::Result<()>,
    ) {
        if self.turn_away() {
            drop(work);
            return;
        }
        self.in_flight.fetch_add(1, Ordering::SeqCst);
        let hub = Arc::clone(self);
        let thread = Box::new(move || {
            work(&hub);
            hub.in_flight.fetch_sub(1, Ordering::SeqCst);
        });
        if let Err(e) = spawn(thread) {
            self.in_flight.fetch_sub(1, Ordering::SeqCst);
            self.status(
                "client_error",
                Some(format!(
                    "Closed a new client: could not start a thread: {e}"
                )),
            );
        }
    }

    /// Carry a client's bytes until either side closes or the forward ends.
    fn tunnel(&self, local: TcpStream, channel: Channel, session: &Session, label: String) {
        self.active.fetch_add(1, Ordering::SeqCst);
        let reading = self.reading_session();
        self.status("client_connected", Some(label.clone()));
        // `forward_bidi` takes the channel; this handle makes the free below
        // the one that counts.
        let last_handle = channel.clone();
        forward_bidi(
            local,
            channel,
            session,
            &self.session_readers,
            &self.traffic,
        );
        free_channel(session, last_handle);
        drop(reading);
        self.active.fetch_sub(1, Ordering::SeqCst);
        self.status("client_closed", Some(label));
    }
}

/// Turns running totals into speeds, for the supervisor to report.
struct TrafficMeter {
    since: Instant,
    totals: (u64, u64),
    speeds: (u64, u64),
}

impl TrafficMeter {
    fn new(now: Instant) -> Self {
        Self {
            since: now,
            totals: (0, 0),
            speeds: (0, 0),
        }
    }

    /// The speeds to report now, if any: every interval while bytes move (a
    /// trickle too slow to make a speed included, for its totals), then zero
    /// once when they stop or the clients are gone. With no
    /// clients the sample restarts, so that idle time does not dilute the next
    /// one more than the wait to wake up for a new client does.
    fn sample(&mut self, totals: (u64, u64), clients: bool, now: Instant) -> Option<(u64, u64)> {
        let elapsed = now.saturating_duration_since(self.since);
        if clients && elapsed < TRAFFIC_INTERVAL {
            return None;
        }
        let was_moving = self.speeds != (0, 0);
        let per_second = |total: u64, before: u64| {
            (total.saturating_sub(before) as f64 / elapsed.as_secs_f64().max(0.001)) as u64
        };
        self.speeds = if clients {
            (
                per_second(totals.0, self.totals.0),
                per_second(totals.1, self.totals.1),
            )
        } else {
            (0, 0)
        };
        // Under a byte a second rounds to a speed of zero, and the totals still
        // moved: they are reported, so the row does not lag behind what went through.
        let carried = totals != self.totals;
        self.since = now;
        self.totals = totals;
        (self.speeds != (0, 0) || was_moving || carried).then_some(self.speeds)
    }
}

/// Whether an `accept` failed only because this process or the system has no
/// descriptor or buffer memory free right now.
fn out_of_descriptors(error: &io::Error) -> bool {
    #[cfg(unix)]
    let codes = [libc::EMFILE, libc::ENFILE, libc::ENOBUFS, libc::ENOMEM];
    // WSAEMFILE and WSAENOBUFS; Winsock has no separate system-wide code.
    #[cfg(windows)]
    let codes = [10024, 10055];
    error
        .raw_os_error()
        .is_some_and(|code| codes.contains(&code))
}

/// Whether an `accept` failed for the one client it was taking, which the
/// listener drops before trying the next. Winsock reports a client that reset
/// while queued, and Linux a client a firewall refused or one whose network
/// went away (accept(2) says to retry on those).
fn one_client_failed(error: &io::Error) -> bool {
    use io::ErrorKind::{ConnectionAborted, ConnectionReset, Interrupted};
    #[cfg(target_os = "linux")]
    let codes = [
        libc::EPROTO,
        libc::EPERM,
        libc::ENETDOWN,
        libc::ENOPROTOOPT,
        libc::EHOSTDOWN,
        libc::ENONET,
        libc::EHOSTUNREACH,
        libc::EOPNOTSUPP,
        libc::ENETUNREACH,
    ];
    #[cfg(all(unix, not(target_os = "linux")))]
    let codes = [libc::EPROTO, libc::EPERM];
    #[cfg(windows)]
    let codes: [i32; 0] = [];
    matches!(
        error.kind(),
        Interrupted | ConnectionAborted | ConnectionReset
    ) || error
        .raw_os_error()
        .is_some_and(|code| codes.contains(&code))
}

/// The soft limit on open files to ask for, if it is more than the present one.
/// `RLIM_INFINITY` compares as the largest value, so an unlimited hard limit, which
/// macOS reports and refuses as a soft limit, is never what gets asked for.
#[cfg(unix)]
fn raised_open_file_limit(soft: libc::rlim_t, hard: libc::rlim_t) -> Option<libc::rlim_t> {
    let wanted = hard.min(WANTED_OPEN_FILES);
    (wanted > soft).then_some(wanted)
}

/// Make room for a forward's clients: an app started from Finder gets a soft
/// limit of 256 descriptors, which about 120 clients use up. A refusal costs only
/// that room, since a forward survives running out.
#[cfg(unix)]
pub(crate) fn raise_open_file_limit() {
    let mut limit = libc::rlimit {
        rlim_cur: 0,
        rlim_max: 0,
    };
    // SAFETY: both calls only access the struct they are given, for its duration.
    let failed = unsafe {
        libc::getrlimit(libc::RLIMIT_NOFILE, &mut limit) != 0
            || raised_open_file_limit(limit.rlim_cur, limit.rlim_max).is_some_and(|soft| {
                limit.rlim_cur = soft;
                libc::setrlimit(libc::RLIMIT_NOFILE, &limit) != 0
            })
    };
    if failed {
        crate::logs::log_local(
            "warn",
            "forward",
            format!(
                "Could not raise the limit on open files: {}",
                io::Error::last_os_error()
            ),
        );
    }
}

/// What the supervisor learned by asking the server for a reply.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Probe {
    Alive,
    /// The server did not answer in time. It may still come back.
    NoReply,
    /// The connection is gone.
    Dead,
    /// A client is opening a channel, which only one thread can do at a
    /// time, and which reads the session like a probe would.
    Busy,
    /// The frontend asked the forward to stop in the meantime.
    Stopped,
}

/// What the supervisor needs from the SSH session.
trait Uplink: Send + Sync + 'static {
    /// The session's socket, to sleep on while no client reads the session.
    fn fd(&self) -> wake::Fd;
    /// `host:port` of the server, for messages.
    fn server(&self) -> &str;
    /// Whether the server sent something nobody has read yet, EOF included.
    fn has_input(&self) -> bool;
    /// Make a round trip to the server, reading everything it sent so far.
    fn probe(&self, hub: &Hub, control: &ControlRx) -> Probe;
    /// End the connection, making every call still blocked on it return.
    fn close(&self);
}

/// Whether the peer sent data or closed the connection. Errors count too:
/// reading the socket is what reports them.
fn socket_has_input(socket: &TcpStream) -> bool {
    match socket.peek(&mut [0u8; 1]) {
        Err(e) => !matches!(
            e.kind(),
            io::ErrorKind::WouldBlock | io::ErrorKind::Interrupted
        ),
        Ok(_) => true,
    }
}

extern "C" {
    /// In libssh2 since 1.10.1; neither `ssh2` nor `libssh2-sys` wraps it.
    fn libssh2_session_set_read_timeout(session: *mut c_void, timeout: c_long);
}

/// Limit how long libssh2 waits for the reply to a request (60 s by default).
fn set_reply_timeout(session: &Session, timeout: Duration) {
    let mut raw = session.raw();
    // SAFETY: the guard keeps the session pointer valid and locked for the
    // call, which only stores the value in the session.
    unsafe {
        libssh2_session_set_read_timeout(
            &mut *raw as *mut _ as *mut c_void,
            timeout.as_secs() as c_long,
        );
    }
}

/// A forward's SSH session, shared by its supervisor and its client threads.
struct SshUplink {
    session: Session,
    /// The session's socket, for what `ssh2` does not offer: looking for
    /// input without consuming it, and cutting the connection.
    socket: TcpStream,
    /// Held while opening a channel. libssh2 keeps a channel open's progress
    /// in the session, not the channel, so a second open made on a
    /// non-blocking session while one is waiting takes over the first's
    /// request and returns its channel. For a SOCKS client that means
    /// getting connected to where another client asked to go.
    opens: Mutex<()>,
    server: String,
}

impl SshUplink {
    /// Connect and authenticate. The session is still in blocking mode.
    fn connect(gateway: &Endpoint, verbosity: u8) -> Result<Self, String> {
        let server = gateway.addr();
        let fail = |e: String| format!("SSH server {}: {}", server, e);
        SshDebug::new(verbosity, gateway.addr()).at(1, || format!("Using ssh server {}", server));
        let tcp = connect_endpoint(gateway, verbosity).map_err(fail)?;
        let socket = tcp.try_clone().map_err(|e| fail(e.to_string()))?;
        let session =
            open_authenticated_session_over_stream(tcp, gateway, verbosity, None).map_err(fail)?;
        socket
            .set_nonblocking(true)
            .map_err(|e| fail(e.to_string()))?;
        set_reply_timeout(&session, OPEN_REPLY_TIMEOUT);
        Ok(Self {
            session,
            socket,
            opens: Mutex::new(()),
            server,
        })
    }

    /// Open a `direct-tcpip` channel on the non-blocking session, waiting for
    /// the socket whenever libssh2 asks to be called again.
    ///
    /// An open is never given up half way, since the next one would inherit
    /// it (see `opens`). libssh2 ends it itself when the server takes longer
    /// than [`OPEN_REPLY_TIMEOUT`], and that bounds how long a destination
    /// that never answers holds up everyone else's opens. If even that does
    /// not end it, the session is unusable and is cut here.
    fn open_direct(
        &self,
        hub: &Hub,
        destination_host: &str,
        destination_port: u16,
        peer: SocketAddr,
    ) -> Result<Channel, ssh2::Error> {
        let _open = hub.lock_for_open(&self.opens);
        let _reading = hub.reading_session();
        let deadline = Instant::now() + OPEN_DEADLINE;
        let fds = [wake::fd_of(&self.socket)];
        let peer_ip = peer.ip().to_string();
        loop {
            match self.session.channel_direct_tcpip(
                destination_host,
                destination_port,
                Some((&peer_ip, peer.port())),
            ) {
                Err(e) if is_eagain(&e) => {
                    if Instant::now() >= deadline {
                        let _ = self.socket.shutdown(Shutdown::Both);
                        return Err(ssh2::Error::new(
                            ErrorCode::Session(LIBSSH2_ERROR_TIMEOUT),
                            "timed out",
                        ));
                    }
                    // What this turn took in for the tunnels, they hear of now.
                    hub.session_readers.wake_waiting(None);
                    // Short: tunnel threads read the same socket and usually
                    // take the reply first, which this wait would then sleep out.
                    wake::wait_readable(&fds, SHARED_WAIT_STEP);
                }
                Err(e) if e.code() == ErrorCode::Session(LIBSSH2_ERROR_TIMEOUT) => {
                    hub.probe_first.store(true, Ordering::SeqCst);
                    return Err(e);
                }
                result => return result,
            }
        }
    }
}

impl Uplink for SshUplink {
    fn fd(&self) -> wake::Fd {
        wake::fd_of(&self.socket)
    }

    fn server(&self) -> &str {
        &self.server
    }

    fn has_input(&self) -> bool {
        socket_has_input(&self.socket)
    }

    /// `ssh2` has no way to just read a session, and a global request's reply
    /// cannot be waited for, so this opens a channel of a type no server
    /// knows. RFC 4254 has the server refuse it with `CHANNEL_OPEN_FAILURE`:
    /// a round trip that leaves nothing behind on the server, unlike a
    /// session channel, which `MaxSessions 0` would also refuse. Waiting for
    /// the reply reads and handles everything the server sent before it.
    fn probe(&self, hub: &Hub, control: &ControlRx) -> Probe {
        let _open = match self.opens.try_lock() {
            Ok(guard) => guard,
            Err(TryLockError::Poisoned(e)) => e.into_inner(),
            Err(TryLockError::WouldBlock) => return Probe::Busy,
        };
        let deadline = Instant::now() + OPEN_DEADLINE;
        let fds = [self.fd(), control.wake.fd()];
        loop {
            match self
                .session
                .channel_open(PROBE_CHANNEL_TYPE, 2 * 1024 * 1024, 32 * 1024, None)
            {
                // A server that took it answered all the same.
                Ok(channel) => {
                    free_channel(&self.session, channel);
                    return Probe::Alive;
                }
                // What this turn took in for the tunnels, they hear of now.
                Err(e) if is_eagain(&e) => hub.session_readers.wake_waiting(None),
                Err(e) => {
                    return match e.code() {
                        ErrorCode::Session(LIBSSH2_ERROR_CHANNEL_FAILURE) => Probe::Alive,
                        ErrorCode::Session(LIBSSH2_ERROR_TIMEOUT) => Probe::NoReply,
                        _ => Probe::Dead,
                    }
                }
            }
            // Cannot even send: this open will never end, and the session
            // cannot be used again with one left behind.
            if Instant::now() >= deadline {
                return Probe::Dead;
            }
            // As short as an open's wait, for the same reason.
            wake::wait_readable(&fds, SHARED_WAIT_STEP);
            // In this order: a stop that lands after the drain leaves its wake
            // for the next wait, and one before it is seen by the check.
            control.wake.drain();
            if stop_requested(control) {
                return Probe::Stopped;
            }
        }
    }

    fn close(&self) {
        let deadline = Instant::now() + Duration::from_millis(500);
        while matches!(
            self.session.disconnect(None, "Forward stopped", None),
            Err(ref e) if is_eagain(e) && Instant::now() < deadline
        ) {
            wake::wait_writable(self.fd(), Duration::from_millis(50));
        }
        let _ = self.socket.shutdown(Shutdown::Both);
        // On a non-blocking session libssh2 gives up on freeing the session
        // the moment it would block, and leaks it. Nothing blocks any more:
        // the socket is shut down.
        self.session.set_blocking(true);
    }
}

type ServeTcp = Arc<dyn Fn(&Hub, TcpStream, SocketAddr) + Send + Sync>;
type ServeChannel = Arc<dyn Fn(&Hub, Channel) + Send + Sync>;

/// Runs once each look of `Incoming::Queued` is over, for what can happen right
/// after it.
#[cfg(test)]
type AfterLook = Box<dyn FnMut(&Arc<Hub>) + Send>;

/// Where a forward's clients come from, and what serves each one.
enum Incoming {
    /// A local or dynamic forward: a socket on this machine.
    Tcp {
        listener: TcpListener,
        serve: ServeTcp,
    },
    /// A remote forward: the server's port, through the session.
    Ssh {
        listener: ssh2::Listener,
        session: Session,
        serve: ServeChannel,
    },
    /// Clients found only by asking, like `Ssh`, which needs a real session.
    #[cfg(test)]
    Queued {
        waiting: Arc<AtomicUsize>,
        accepted: Arc<AtomicUsize>,
        after_look: AfterLook,
    },
}

impl Incoming {
    /// Start a thread for everyone waiting, `ACCEPT_BATCH` at most: the
    /// listener stays readable for the rest, and the supervisor gets to see a
    /// stop in between however fast clients arrive. An error ends the forward.
    fn accept_all(&mut self, hub: &Arc<Hub>) -> Result<(), String> {
        match self {
            Incoming::Tcp { listener, serve } => {
                for _ in 0..ACCEPT_BATCH {
                    match listener.accept() {
                        Ok((stream, peer)) => {
                            let serve = Arc::clone(serve);
                            hub.spawn_client(move |hub| serve(hub, stream, peer));
                        }
                        Err(e) if e.kind() == io::ErrorKind::WouldBlock => return Ok(()),
                        Err(e) if one_client_failed(&e) => {}
                        Err(e) if out_of_descriptors(&e) => {
                            hub.status(
                                "client_error",
                                Some(format!("Could not accept a new client: {}", e)),
                            );
                            thread::sleep(OUT_OF_DESCRIPTORS_PAUSE);
                            return Ok(());
                        }
                        Err(e) => return Err(format!("accept failed: {}", e)),
                    }
                }
                Ok(())
            }
            Incoming::Ssh {
                listener,
                session,
                serve,
            } => loop {
                match listener.accept() {
                    // Closed before it is freed, which a plain drop would not do.
                    // Only this thread adds clients, so the check below agrees.
                    Ok(channel) if hub.turn_away() => discard_channel(session, channel),
                    Ok(channel) => {
                        let serve = Arc::clone(serve);
                        // A client that cannot get a thread has its channel
                        // dropped in there, which like any free has to happen
                        // under this lock.
                        let _locked = session.raw();
                        hub.spawn_client(move |hub| serve(hub, channel));
                    }
                    // libssh2 only says "nothing queued", also when the read
                    // behind it failed; the probe decides about the session.
                    Err(_) => return Ok(()),
                }
            },
            #[cfg(test)]
            Incoming::Queued {
                waiting,
                accepted,
                after_look,
            } => {
                accepted.fetch_add(waiting.swap(0, Ordering::SeqCst), Ordering::SeqCst);
                after_look(hub);
                Ok(())
            }
        }
    }

    /// The socket that wakes the supervisor for a new client, if there is one
    /// of its own.
    fn fd(&self) -> Option<wake::Fd> {
        match self {
            Incoming::Tcp { listener, .. } => Some(wake::fd_of(listener)),
            _ => None,
        }
    }

    fn clients_tick(&self) -> Duration {
        match self {
            Incoming::Tcp { .. } => CLIENTS_TICK,
            _ => REMOTE_CLIENTS_TICK,
        }
    }
}

/// Whether the frontend asked this forward to stop, or dropped its handle.
fn stop_requested(control: &ControlRx) -> bool {
    loop {
        match control.rx.try_recv() {
            Ok(SessionMsg::Disconnect) | Err(TryRecvError::Disconnected) => return true,
            Ok(_) => {}
            Err(TryRecvError::Empty) => return false,
        }
    }
}

/// Accept clients and watch the session until the forward has to end, then
/// take everything down. See the module documentation.
fn supervise<U: Uplink>(
    hub: Arc<Hub>,
    uplink: Arc<U>,
    mut incoming: Incoming,
    control: ControlRx,
    timing: Timing,
) {
    let lost = || format!("Lost the connection to the SSH server {}", uplink.server());
    let mut next_probe = Instant::now() + timing.probe_interval;
    let mut missed_probes = 0;
    let mut traffic = TrafficMeter::new(Instant::now());
    let failure = loop {
        if stop_requested(&control) {
            break None;
        }
        // Counted before looking: a client can read the next connection in
        // from the session and leave right after the look, with nothing left
        // on the socket to wake this thread for it.
        let had_clients = hub.in_flight.load(Ordering::SeqCst) > 0;
        if let Err(e) = incoming.accept_all(&hub) {
            break Some(e);
        }
        // A remote forward's accept reads the session.
        hub.session_readers.wake_waiting(None);

        // While clients are connected they read the session, and they would
        // wake this thread for every packet: look at the socket only without
        // them, and at intervals otherwise.
        let idle = hub.in_flight.load(Ordering::SeqCst) == 0;
        let probe_first = hub.probe_first.load(Ordering::SeqCst);
        if probe_first || Instant::now() >= next_probe || (idle && uplink.has_input()) {
            let answer = {
                let _reading = hub.reading_session();
                uplink.probe(&hub, &control)
            };
            match answer {
                Probe::Alive => {
                    missed_probes = 0;
                    hub.probe_first.store(false, Ordering::SeqCst);
                    next_probe = Instant::now() + timing.probe_interval;
                }
                Probe::NoReply => {
                    missed_probes += 1;
                    next_probe = Instant::now();
                }
                Probe::Dead => break Some(lost()),
                Probe::Busy => {}
                Probe::Stopped => break None,
            }
            if missed_probes >= timing.max_missed_probes {
                break Some(format!(
                    "The SSH server {} stopped responding",
                    uplink.server()
                ));
            }
            // The probe read the session, which can have queued a remote
            // forward's connection with nothing left on the socket to wake
            // this thread for it.
            if let Err(e) = incoming.accept_all(&hub) {
                break Some(e);
            }
            hub.session_readers.wake_waiting(None);
        }

        hub.report_traffic(&mut traffic);

        // Looked at again: that can have started a client. Only a look with no
        // client around can have seen all there is, so one that had some is
        // followed by another before sleeping on the socket.
        let idle = !had_clients && hub.in_flight.load(Ordering::SeqCst) == 0;
        let mut fds = vec![control.wake.fd()];
        fds.extend(incoming.fd());
        let timeout = if idle {
            fds.push(uplink.fd());
            next_probe.saturating_duration_since(Instant::now())
        } else {
            incoming.clients_tick()
        };
        wake::wait_readable(&fds, timeout);
        control.wake.drain();
    };

    // Opens still waiting for a probe go on, and fail on the closing session.
    hub.probe_first.store(false, Ordering::SeqCst);
    // The port first, so nobody new arrives. For a remote forward this tells
    // the server to stop listening.
    drop(incoming);
    hub.clients.close_all();
    let drained = Instant::now() + timing.client_drain;
    while hub.in_flight.load(Ordering::SeqCst) > 0 && Instant::now() < drained {
        thread::sleep(Duration::from_millis(10));
    }
    uplink.close();

    if let Some(reason) = &failure {
        hub.events.log("error", reason.clone());
        hub.status("error", Some(reason.clone()));
    }
    hub.events.ended(failure);
}

/// Register the forward and start its supervisor.
fn launch<E: ForwardEvents>(
    uplink: Arc<SshUplink>,
    incoming: Incoming,
    session_readers: usize,
    events: E,
) -> Result<SessionHandle, String> {
    let (handle, control) = control_channel()?;
    events.register(handle.clone())?;
    // Non-blocking so one slow client can never stall the others: libssh2
    // serialises every call made on a session.
    uplink.session.set_blocking(false);
    let hub = Arc::new(Hub::new(Box::new(events), session_readers));
    thread::spawn(move || supervise(hub, uplink, incoming, control, TIMING));
    Ok(handle)
}

/// Where a local or dynamic forward listens: `bind_address`, an IP, or
/// loopback when it has none. Names are refused, because one that resolves to
/// a public address would open the forward to the network unseen.
pub(crate) fn listen_addr(bind_address: Option<&str>, port: u16) -> Result<SocketAddr, String> {
    let ip = match bind_address {
        None => IpAddr::V4(Ipv4Addr::LOCALHOST),
        Some(text) => text.parse().map_err(|_| {
            format!("The bind address '{text}' is not an IP address, such as 127.0.0.1")
        })?,
    };
    Ok(SocketAddr::new(ip, port))
}

/// Bind the local end of a local or dynamic forward.
fn bind_listener(addr: SocketAddr) -> Result<TcpListener, String> {
    let fail = |e: io::Error| format!("Failed to bind {}: {}", addr, e);
    let listener = TcpListener::bind(addr).map_err(fail)?;
    listener.set_nonblocking(true).map_err(fail)?;
    Ok(listener)
}

/// Listen on `listen` and forward every accepted connection
/// through the SSH server `gateway` to `destination_host:destination_port`
/// (`ssh -L`). Bind and SSH server errors are returned synchronously.
pub(crate) fn start_port_forward<E: ForwardEvents>(
    gateway: Endpoint,
    listen: SocketAddr,
    destination_host: String,
    destination_port: u16,
    verbosity: u8,
    events: E,
) -> Result<SessionHandle, String> {
    let listener = bind_listener(listen)?;
    let uplink = Arc::new(SshUplink::connect(&gateway, verbosity)?);
    let debug = SshDebug::new(verbosity, gateway.addr());
    debug.at(1, || format!("Local forwarding listening on {listen}."));
    let serve: ServeTcp = {
        let uplink = Arc::clone(&uplink);
        Arc::new(move |hub, stream, peer| {
            let Some(_slot) = hub.admit(&stream) else {
                return;
            };
            debug.at(1, || {
                format!(
                    "Connection to port {} forwarding to {} port {} requested.",
                    listen.port(),
                    destination_host,
                    destination_port
                )
            });
            match uplink.open_direct(hub, &destination_host, destination_port, peer) {
                Ok(channel) => {
                    let label = format!("from {}", peer);
                    hub.tunnel(stream, channel, &uplink.session, label);
                    debug.at(2, || format!("Forwarded connection from {} closed.", peer));
                }
                Err(e) => hub.status(
                    "client_error",
                    Some(format!(
                        "channel_direct_tcpip failed: {}",
                        open_error_message(&e, &destination_host, destination_port)
                    )),
                ),
            }
        })
    };
    let incoming = Incoming::Tcp { listener, serve };
    launch(uplink, incoming, 0, events)
}

/// Run a SOCKS5 proxy on `listen` (`ssh -D`): each client names
/// a destination, which the SSH server `gateway` connects to and resolves if
/// it is a name. Bind and SSH server errors are returned synchronously.
pub(crate) fn start_dynamic_forward<E: ForwardEvents>(
    gateway: Endpoint,
    listen: SocketAddr,
    verbosity: u8,
    events: E,
) -> Result<SessionHandle, String> {
    let listener = bind_listener(listen)?;
    let uplink = Arc::new(SshUplink::connect(&gateway, verbosity)?);
    let debug = SshDebug::new(verbosity, gateway.addr());
    debug.at(1, || {
        format!("Dynamic forwarding (SOCKS5) listening on {listen}.")
    });
    let serve: ServeTcp = {
        let uplink = Arc::clone(&uplink);
        Arc::new(move |hub, stream, peer| serve_socks_client(hub, &uplink, stream, peer, &debug))
    };
    let incoming = Incoming::Tcp { listener, serve };
    launch(uplink, incoming, 0, events)
}

fn serve_socks_client(
    hub: &Hub,
    uplink: &SshUplink,
    mut stream: TcpStream,
    peer: SocketAddr,
    debug: &SshDebug,
) {
    let Some(_slot) = hub.admit(&stream) else {
        return;
    };
    // An accepted socket inherits a non-blocking listener's mode on BSD and
    // macOS, and the handshake reads it step by step.
    let blocking = stream
        .set_nonblocking(false)
        .and_then(|()| stream.set_write_timeout(Some(SOCKS_HANDSHAKE_TIMEOUT)));
    if blocking.is_err() {
        return;
    }

    let handshake = socks5::negotiate(&mut socks5::Deadline {
        stream: &stream,
        at: Instant::now() + SOCKS_HANDSHAKE_TIMEOUT,
    });
    let target = match handshake {
        Ok(target) => target,
        Err(why) => {
            debug.at(1, || format!("SOCKS client {}: {}", peer, why));
            hub.status("client_error", Some(format!("from {}: {}", peer, why)));
            socks5::close_gracefully(&stream);
            return;
        }
    };
    debug.at(1, || {
        format!("SOCKS client {} connecting to {}.", peer, target)
    });

    let channel = match uplink.open_direct(hub, &target.host, target.port, peer) {
        Ok(channel) => channel,
        Err(e) => {
            let _ = socks5::write_reply(&mut stream, socks5::reply_for_open_error(&e));
            hub.status(
                "client_error",
                Some(format!(
                    "from {} to {}: {}",
                    peer,
                    target,
                    open_error_message(&e, &target.host, target.port)
                )),
            );
            socks5::close_gracefully(&stream);
            return;
        }
    };
    if socks5::write_reply(&mut stream, socks5::Reply::Succeeded).is_err() {
        discard_channel(&uplink.session, channel);
        return;
    }
    let label = format!("from {} to {}", peer, target);
    hub.tunnel(stream, channel, &uplink.session, label);
    debug.at(2, || format!("SOCKS connection from {} closed.", peer));
}

/// Ask the SSH server `gateway` to listen on its loopback at `remote_port`
/// and connect every connection it accepts to
/// `destination_host:destination_port` on this side (`ssh -R`). The server's
/// refusal is returned synchronously, like `ExitOnForwardFailure`.
pub(crate) fn start_remote_forward<E: ForwardEvents>(
    gateway: Endpoint,
    remote_port: u16,
    destination_host: String,
    destination_port: u16,
    verbosity: u8,
    events: E,
) -> Result<SessionHandle, String> {
    let uplink = Arc::new(SshUplink::connect(&gateway, verbosity)?);
    let (listener, _) = uplink
        .session
        .channel_forward_listen(remote_port, Some(REMOTE_BIND_ADDRESS), None)
        .map_err(|e| listen_error_message(&gateway.addr(), remote_port, &e))?;
    let debug = SshDebug::new(verbosity, gateway.addr());
    debug.at(1, || {
        format!(
            "Remote forwarding listening on {} port {} of the server.",
            REMOTE_BIND_ADDRESS, remote_port
        )
    });
    let destination = format!("{}:{}", destination_host, destination_port);
    let serve: ServeChannel = {
        let uplink = Arc::clone(&uplink);
        Arc::new(move |hub, channel| {
            debug.at(1, || {
                format!(
                    "Connection on remote port {} forwarding to {}.",
                    remote_port, destination
                )
            });
            let local = match connect_tcp(&destination_host, destination_port) {
                Ok(local) => local,
                Err(e) => {
                    discard_channel(&uplink.session, channel);
                    hub.status("client_error", Some(e));
                    return;
                }
            };
            let Some(_slot) = hub.admit(&local) else {
                discard_channel(&uplink.session, channel);
                return;
            };
            let label = format!("to {}", destination);
            hub.tunnel(local, channel, &uplink.session, label);
            debug.at(2, || {
                format!("Connection on remote port {} closed.", remote_port)
            });
        })
    };
    let incoming = Incoming::Ssh {
        listener,
        session: uplink.session.clone(),
        serve,
    };
    // The supervisor reads the session to accept, even with no client on it.
    launch(uplink, incoming, 1, events)
}

/// A recorder in place of the app, for the tests here.
#[cfg(test)]
mod test_support {
    /// `127.0.0.1:port`, where a forward listens unless told otherwise.
    pub(super) fn loopback(port: u16) -> std::net::SocketAddr {
        std::net::SocketAddr::from(([127, 0, 0, 1], port))
    }

    use super::*;

    #[derive(Default)]
    pub(super) struct Recorder {
        pub(super) statuses: Mutex<Vec<ForwardStatus>>,
        pub(super) ended: Mutex<Option<Option<String>>>,
    }

    impl Recorder {
        pub(super) fn ended_with(&self) -> Option<Option<String>> {
            self.ended.lock().unwrap().clone()
        }

        pub(super) fn saw(&self, state: &str) -> bool {
            self.statuses
                .lock()
                .unwrap()
                .iter()
                .any(|s| s.state == state)
        }
    }

    impl ForwardEvents for Arc<Recorder> {
        fn register(&self, _handle: SessionHandle) -> Result<(), String> {
            Ok(())
        }
        fn status(&self, status: ForwardStatus) {
            self.statuses.lock().unwrap().push(status);
        }
        fn log(&self, _level: &str, _message: String) {}
        fn ended(&self, error: Option<String>) {
            *self.ended.lock().unwrap() = Some(error);
        }
    }

    /// Poll `condition` until it holds, or fail after `timeout`.
    pub(super) fn wait_for(what: &str, timeout: Duration, condition: impl Fn() -> bool) {
        let deadline = Instant::now() + timeout;
        while !condition() {
            assert!(Instant::now() < deadline, "timed out waiting for {}", what);
            thread::sleep(Duration::from_millis(5));
        }
    }

    pub(super) fn port_is_closed(port: u16) -> bool {
        TcpStream::connect(("127.0.0.1", port)).is_err()
    }
}

#[cfg(test)]
mod tests {
    use super::test_support::*;
    use super::*;
    use std::collections::VecDeque;
    use std::io::{Read, Write};

    const SOON: Duration = Duration::from_secs(5);
    /// Long enough that a test finishing in time did not rely on a probe.
    const NEVER: Duration = Duration::from_secs(3600);

    fn timing(probe_interval: Duration) -> Timing {
        Timing {
            probe_interval,
            max_missed_probes: 3,
            client_drain: Duration::from_secs(2),
        }
    }

    fn socket_pair() -> (TcpStream, TcpStream) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let a = TcpStream::connect(listener.local_addr().unwrap()).unwrap();
        let (b, _) = listener.accept().unwrap();
        (a, b)
    }

    /// A session whose server is the other end of a socket pair: dropping
    /// that end looks like the server closing the connection. Probes answer
    /// from a script, then with `Alive`.
    struct FakeUplink {
        socket: TcpStream,
        script: Mutex<VecDeque<Probe>>,
        probes: AtomicUsize,
        closed: AtomicBool,
        /// Runs inside every probe, where the real one reads the session.
        on_probe: ProbeHook,
    }

    type ProbeHook = Mutex<Box<dyn FnMut(&TcpStream) + Send>>;

    impl FakeUplink {
        fn new(socket: TcpStream, script: &[Probe]) -> Self {
            socket.set_nonblocking(true).unwrap();
            Self {
                socket,
                script: Mutex::new(script.iter().copied().collect()),
                probes: AtomicUsize::new(0),
                closed: AtomicBool::new(false),
                on_probe: Mutex::new(Box::new(|_| {})),
            }
        }
    }

    /// Run `supervise` over `uplink` and `incoming`, for the tests that need
    /// more of either than a [`Fixture`] offers.
    fn supervised(
        uplink: &Arc<FakeUplink>,
        incoming: Incoming,
        timing: Timing,
    ) -> (Arc<Hub>, Arc<Recorder>, SessionHandle) {
        let events = Arc::new(Recorder::default());
        let hub = Arc::new(Hub::new(Box::new(Arc::clone(&events)), 0));
        let (handle, control) = control_channel().unwrap();
        {
            let hub = Arc::clone(&hub);
            let uplink = Arc::clone(uplink);
            thread::spawn(move || supervise(hub, uplink, incoming, control, timing));
        }
        (hub, events, handle)
    }

    impl Uplink for FakeUplink {
        fn fd(&self) -> wake::Fd {
            wake::fd_of(&self.socket)
        }
        fn server(&self) -> &str {
            "fake:22"
        }
        fn has_input(&self) -> bool {
            socket_has_input(&self.socket)
        }
        fn probe(&self, _hub: &Hub, _control: &ControlRx) -> Probe {
            self.probes.fetch_add(1, Ordering::SeqCst);
            (self.on_probe.lock().unwrap())(&self.socket);
            if matches!(self.socket.peek(&mut [0u8; 1]), Ok(0)) {
                return Probe::Dead;
            }
            self.script
                .lock()
                .unwrap()
                .pop_front()
                .unwrap_or(Probe::Alive)
        }
        fn close(&self) {
            self.closed.store(true, Ordering::SeqCst);
        }
    }

    /// A forward over a [`FakeUplink`]. Its clients behave like tunnels:
    /// they stay on their thread until their socket closes.
    struct Fixture {
        hub: Arc<Hub>,
        events: Arc<Recorder>,
        uplink: Arc<FakeUplink>,
        server_end: Option<TcpStream>,
        handle: Option<SessionHandle>,
        port: u16,
        clients_served: Arc<AtomicUsize>,
    }

    impl Fixture {
        fn start(timing: Timing, script: &[Probe]) -> Self {
            let listener = bind_listener(loopback(0)).unwrap();
            let port = listener.local_addr().unwrap().port();
            let (socket, server_end) = socket_pair();
            let uplink = Arc::new(FakeUplink::new(socket, script));
            let clients_served = Arc::new(AtomicUsize::new(0));
            let serve: ServeTcp = {
                let clients_served = Arc::clone(&clients_served);
                Arc::new(move |hub, mut stream, _peer| {
                    let Some(_slot) = hub.admit(&stream) else {
                        return;
                    };
                    stream.set_nonblocking(false).unwrap();
                    clients_served.fetch_add(1, Ordering::SeqCst);
                    let mut sink = [0u8; 64];
                    while matches!(stream.read(&mut sink), Ok(n) if n > 0) {}
                })
            };
            let events = Arc::new(Recorder::default());
            let hub = Arc::new(Hub::new(Box::new(Arc::clone(&events)), 0));
            let (handle, control) = control_channel().unwrap();
            {
                let hub = Arc::clone(&hub);
                let uplink = Arc::clone(&uplink);
                let incoming = Incoming::Tcp { listener, serve };
                thread::spawn(move || supervise(hub, uplink, incoming, control, timing));
            }
            Self {
                hub,
                events,
                uplink,
                server_end: Some(server_end),
                handle: Some(handle),
                port,
                clients_served,
            }
        }

        /// A client the forward has accepted and is now serving.
        fn connected_client(&self) -> TcpStream {
            let served = self.clients_served.load(Ordering::SeqCst);
            let client = TcpStream::connect(("127.0.0.1", self.port)).unwrap();
            client.set_read_timeout(Some(SOON)).unwrap();
            wait_for("the forward to serve the client", SOON, || {
                self.clients_served.load(Ordering::SeqCst) > served
            });
            client
        }

        fn wait_for_end(&self) -> Option<String> {
            wait_for("the forward to end", SOON, || {
                self.events.ended_with().is_some()
            });
            self.events.ended_with().unwrap()
        }

        fn kill_server(&mut self) {
            self.server_end = None;
        }
    }

    /// The bytes a client gets once the forward drops it: EOF, or a reset.
    fn assert_dropped(client: &mut TcpStream) {
        let mut buf = [0u8; 16];
        match client.read(&mut buf) {
            Ok(0) => {}
            Err(e) => assert!(
                !matches!(
                    e.kind(),
                    io::ErrorKind::WouldBlock | io::ErrorKind::TimedOut
                ),
                "the client is still connected: {}",
                e
            ),
            Ok(n) => panic!("unexpected {} bytes", n),
        }
    }

    /// Whether the caller is to run the rest of the test: it does, in a process
    /// of its own, because what it does to this process's descriptors would fail
    /// whatever else is running.
    #[cfg(unix)]
    fn in_own_process(test: &str) -> bool {
        const ALONE: &str = "SSIX_TEST_IN_OWN_PROCESS";
        if std::env::var_os(ALONE).is_some() {
            return true;
        }
        let output = std::process::Command::new(std::env::current_exe().unwrap())
            .args([
                "--exact",
                &format!("forwards::tests::{test}"),
                "--nocapture",
            ])
            .env(ALONE, "1")
            .output()
            .unwrap();
        let stdout = String::from_utf8_lossy(&output.stdout);
        assert!(
            output.status.success() && stdout.contains("1 passed"),
            "{stdout}{}",
            String::from_utf8_lossy(&output.stderr)
        );
        false
    }

    #[cfg(unix)]
    fn open_file_limit() -> libc::rlimit {
        let mut limit = libc::rlimit {
            rlim_cur: 0,
            rlim_max: 0,
        };
        assert_eq!(
            unsafe { libc::getrlimit(libc::RLIMIT_NOFILE, &mut limit) },
            0
        );
        limit
    }

    #[cfg(unix)]
    fn lower_open_file_limit(soft: libc::rlim_t) {
        let mut limit = open_file_limit();
        limit.rlim_cur = soft.min(limit.rlim_max);
        assert_eq!(unsafe { libc::setrlimit(libc::RLIMIT_NOFILE, &limit) }, 0);
    }

    #[cfg(unix)]
    #[test]
    fn running_out_of_descriptors_does_not_end_the_forward() {
        if !in_own_process("running_out_of_descriptors_does_not_end_the_forward") {
            return;
        }
        lower_open_file_limit(64);
        let f = Fixture::start(timing(NEVER), &[]);
        // Made first: a descriptor freed for it later could go to another thread.
        let client = unsafe { libc::socket(libc::AF_INET, libc::SOCK_STREAM, 0) };
        assert!(client >= 0);
        let _client = unsafe { <TcpStream as std::os::fd::FromRawFd>::from_raw_fd(client) };
        let mut hoard = Vec::new();
        while let Ok(file) = std::fs::File::open("/dev/null") {
            hoard.push(file);
        }
        // None left, so the forward's end of the client finds none.
        let mut server: libc::sockaddr_in = unsafe { std::mem::zeroed() };
        server.sin_family = libc::AF_INET as libc::sa_family_t;
        server.sin_port = f.port.to_be();
        server.sin_addr.s_addr = u32::from(std::net::Ipv4Addr::LOCALHOST).to_be();
        let connected = unsafe {
            libc::connect(
                client,
                (&raw const server).cast(),
                std::mem::size_of_val(&server) as libc::socklen_t,
            )
        };
        assert_eq!(connected, 0);

        wait_for("the forward to report it", SOON, || {
            f.events.saw("client_error")
        });
        // Long enough to have seen more than one look at the listener.
        thread::sleep(OUT_OF_DESCRIPTORS_PAUSE * 3);
        assert_eq!(f.events.ended_with(), None);
        assert_eq!(f.clients_served.load(Ordering::SeqCst), 0);

        // What became of that client is the system's choice: see docs/forwards.md.
        drop(hoard);
        let _still_accepting = f.connected_client();
        assert_eq!(f.events.ended_with(), None);
    }

    #[test]
    fn only_a_shortage_of_descriptors_counts_as_one() {
        #[cfg(unix)]
        let (short, other) = (
            vec![libc::EMFILE, libc::ENFILE, libc::ENOBUFS, libc::ENOMEM],
            [libc::EBADF, libc::EINVAL, libc::ENOTSOCK],
        );
        #[cfg(windows)]
        let (short, other) = (vec![10024, 10055], [10004, 10009, 10038]);
        for code in short {
            assert!(out_of_descriptors(&io::Error::from_raw_os_error(code)));
        }
        for code in other {
            assert!(!out_of_descriptors(&io::Error::from_raw_os_error(code)));
        }
        assert!(!out_of_descriptors(&io::Error::other("no OS code")));
    }

    /// A client that reset while queued must not end the forward: Winsock
    /// reports it from `accept`. A broken listener still does.
    #[test]
    fn only_a_failed_client_is_skipped_by_accept() {
        let reset = io::Error::from(io::ErrorKind::ConnectionReset);
        assert!(one_client_failed(&reset));
        #[cfg(unix)]
        {
            assert!(one_client_failed(&io::Error::from_raw_os_error(
                libc::EPROTO
            )));
            for code in [libc::EBADF, libc::EINVAL, libc::ENOTSOCK] {
                assert!(!one_client_failed(&io::Error::from_raw_os_error(code)));
            }
        }
        #[cfg(windows)]
        for code in [10009, 10022, 10038] {
            assert!(!one_client_failed(&io::Error::from_raw_os_error(code)));
        }
    }

    #[test]
    fn a_client_above_the_cap_is_closed_and_the_forward_stays_up() {
        let f = Fixture::start(timing(NEVER), &[]);
        f.hub.in_flight.store(MAX_CLIENTS - 1, Ordering::SeqCst);
        let last_with_room = f.connected_client();
        assert_eq!(f.hub.in_flight.load(Ordering::SeqCst), MAX_CLIENTS);

        let mut refused = TcpStream::connect(("127.0.0.1", f.port)).unwrap();
        refused.set_read_timeout(Some(SOON)).unwrap();
        assert_dropped(&mut refused);
        wait_for("the forward to report it", SOON, || {
            f.events.saw("client_error")
        });
        assert_eq!(f.hub.in_flight.load(Ordering::SeqCst), MAX_CLIENTS);
        assert_eq!(f.clients_served.load(Ordering::SeqCst), 1);
        let statuses = f.events.statuses.lock().unwrap();
        let reported = statuses.iter().find(|s| s.state == "client_error");
        assert!(reported.unwrap().message.as_ref().unwrap().contains("1024"));
        drop(statuses);

        drop(last_with_room);
        wait_for("the client to leave", SOON, || {
            f.hub.in_flight.load(Ordering::SeqCst) == MAX_CLIENTS - 1
        });
        let _room_again = f.connected_client();
        assert_eq!(f.events.ended_with(), None);
    }

    #[test]
    fn a_client_whose_thread_cannot_start_is_closed_and_not_counted() {
        let events = Arc::new(Recorder::default());
        let hub = Arc::new(Hub::new(Box::new(Arc::clone(&events)), 0));
        let (stream, mut peer) = socket_pair();
        peer.set_read_timeout(Some(SOON)).unwrap();

        hub.start_client(
            move |_| drop(stream),
            |_thread| Err(io::Error::other("no threads")),
        );

        assert_eq!(hub.in_flight.load(Ordering::SeqCst), 0);
        assert_dropped(&mut peer);
        assert!(events.saw("client_error"));
        assert_eq!(events.ended_with(), None);
    }

    #[cfg(unix)]
    #[test]
    fn the_open_file_limit_goes_up_to_what_is_wanted_and_never_down() {
        let wanted = WANTED_OPEN_FILES;
        assert_eq!(
            raised_open_file_limit(256, libc::RLIM_INFINITY),
            Some(wanted)
        );
        assert_eq!(raised_open_file_limit(256, wanted * 2), Some(wanted));
        assert_eq!(raised_open_file_limit(256, 4096), Some(4096));
        assert_eq!(raised_open_file_limit(4096, 4096), None);
        assert_eq!(raised_open_file_limit(wanted, libc::RLIM_INFINITY), None);
        assert_eq!(raised_open_file_limit(wanted * 2, wanted * 4), None);
        assert_eq!(
            raised_open_file_limit(libc::RLIM_INFINITY, libc::RLIM_INFINITY),
            None
        );
    }

    #[cfg(unix)]
    #[test]
    fn the_system_accepts_the_raised_open_file_limit() {
        if !in_own_process("the_system_accepts_the_raised_open_file_limit") {
            return;
        }
        lower_open_file_limit(256);
        raise_open_file_limit();
        let limit = open_file_limit();
        assert_eq!(limit.rlim_cur, limit.rlim_max.min(WANTED_OPEN_FILES));
    }

    #[test]
    fn stopping_drops_tunnelling_clients_and_closes_the_port() {
        let f = Fixture::start(timing(NEVER), &[]);
        let mut first = f.connected_client();
        let mut second = f.connected_client();

        let handle = f.handle.as_ref().unwrap();
        handle.send(SessionMsg::Disconnect).unwrap();

        assert_dropped(&mut first);
        assert_dropped(&mut second);
        assert_eq!(f.wait_for_end(), None);
        assert!(port_is_closed(f.port));
        assert!(f.uplink.closed.load(Ordering::SeqCst));
        assert!(!f.events.saw("error"));
    }

    #[test]
    fn messages_other_than_a_disconnect_mean_nothing_to_a_forward() {
        let f = Fixture::start(timing(NEVER), &[]);
        let handle = f.handle.as_ref().unwrap();
        handle
            .send(SessionMsg::Resize { cols: 1, rows: 1 })
            .unwrap();
        handle.send(SessionMsg::Write(vec![1])).unwrap();
        let _still_accepting = f.connected_client();
        assert_eq!(f.events.ended_with(), None);
    }

    #[test]
    fn a_dropped_handle_stops_the_forward_like_a_disconnect() {
        let mut f = Fixture::start(timing(NEVER), &[]);
        let mut client = f.connected_client();
        f.handle = None;
        assert_dropped(&mut client);
        assert_eq!(f.wait_for_end(), None);
    }

    /// With no client and no probe due, only the socket can wake the forward.
    #[test]
    fn an_idle_forward_ends_as_soon_as_the_server_closes_the_connection() {
        let mut f = Fixture::start(timing(NEVER), &[]);
        f.kill_server();

        let reason = f.wait_for_end().expect("a reason for the frontend");
        assert!(reason.contains("Lost the connection"), "{}", reason);
        assert!(port_is_closed(f.port));
        assert!(f.uplink.closed.load(Ordering::SeqCst));
        assert!(f.events.saw("error"));
    }

    #[test]
    fn a_forward_with_clients_notices_a_dead_session_at_the_next_probe() {
        let mut f = Fixture::start(timing(Duration::from_millis(50)), &[]);
        let mut client = f.connected_client();
        f.kill_server();

        let reason = f.wait_for_end().expect("a reason for the frontend");
        assert!(reason.contains("Lost the connection"), "{}", reason);
        assert_dropped(&mut client);
    }

    #[test]
    fn only_a_denied_listen_request_blames_the_server() {
        let message = |code: i32| {
            listen_error_message(
                "bastion:22",
                8080,
                &ssh2::Error::new(ErrorCode::Session(code), "libssh2's words"),
            )
        };
        assert!(message(LIBSSH2_ERROR_REQUEST_DENIED).contains("refused to listen on port 8080"));
        for code in [
            LIBSSH2_ERROR_TIMEOUT,
            -7,  // LIBSSH2_ERROR_SOCKET_SEND
            -13, // LIBSSH2_ERROR_SOCKET_DISCONNECT
            -43, // LIBSSH2_ERROR_SOCKET_RECV
        ] {
            let reason = message(code);
            assert!(!reason.contains("refused"), "{}", reason);
            assert!(reason.contains("bastion:22"), "{}", reason);
            assert!(reason.contains("8080"), "{}", reason);
        }
    }

    #[test]
    fn a_channel_open_that_ran_out_of_time_says_so_and_where_to() {
        let timeout = ssh2::Error::new(
            ErrorCode::Session(LIBSSH2_ERROR_TIMEOUT),
            "Unexpected error",
        );
        assert_eq!(
            open_error_message(&timeout, "db.internal", 5432),
            "timed out opening a channel to db.internal:5432"
        );
        let refused = ssh2::Error::new(
            ErrorCode::Session(LIBSSH2_ERROR_CHANNEL_FAILURE),
            "Channel open failure (connect failed)",
        );
        assert!(open_error_message(&refused, "db.internal", 5432).contains("connect failed"));
    }

    fn expect_accepted_then_stop(
        accepted: &AtomicUsize,
        events: &Recorder,
        handle: &SessionHandle,
    ) {
        wait_for("the connection to be accepted", SOON, || {
            accepted.load(Ordering::SeqCst) == 1
        });

        handle.send(SessionMsg::Disconnect).unwrap();
        wait_for("the forward to end", SOON, || events.ended_with().is_some());
    }

    #[test]
    fn a_connection_a_probe_read_is_accepted_without_waiting_for_the_next_probe() {
        let (socket, mut server_end) = socket_pair();
        let uplink = Arc::new(FakeUplink::new(socket, &[]));
        let waiting = Arc::new(AtomicUsize::new(0));
        let accepted = Arc::new(AtomicUsize::new(0));
        {
            // What libssh2 does in a probe: it reads the socket dry and queues
            // the connection, so the socket wakes nobody for it afterwards.
            let waiting = Arc::clone(&waiting);
            *uplink.on_probe.lock().unwrap() = Box::new(move |mut socket: &TcpStream| {
                let mut buf = [0u8; 16];
                while matches!(socket.read(&mut buf), Ok(n) if n > 0) {}
                waiting.store(1, Ordering::SeqCst);
            });
        }
        let incoming = Incoming::Queued {
            waiting,
            accepted: Arc::clone(&accepted),
            after_look: Box::new(|_| {}),
        };
        let (_hub, events, handle) = supervised(&uplink, incoming, timing(NEVER));

        server_end.write_all(b"x").unwrap();
        expect_accepted_then_stop(&accepted, &events, &handle);
    }

    #[test]
    fn a_connection_the_last_client_read_on_its_way_out_is_accepted() {
        let (socket, _server_end) = socket_pair();
        let uplink = Arc::new(FakeUplink::new(socket, &[]));
        let waiting = Arc::new(AtomicUsize::new(0));
        let accepted = Arc::new(AtomicUsize::new(0));
        let client_may_leave = Arc::new(AtomicUsize::new(0));
        let after_look = {
            let waiting = Arc::clone(&waiting);
            let mut looks = 0;
            Box::new(move |hub: &Arc<Hub>| {
                looks += 1;
                if looks == 1 {
                    let client_may_leave = Arc::clone(&client_may_leave);
                    hub.spawn_client(move |_| {
                        while client_may_leave.load(Ordering::SeqCst) == 0 {
                            thread::sleep(Duration::from_millis(1));
                        }
                    });
                } else if looks == 2 {
                    // The look found nothing. Now the client's last read queues
                    // a connection, draining the socket, and the client goes.
                    waiting.store(1, Ordering::SeqCst);
                    client_may_leave.store(1, Ordering::SeqCst);
                    while hub.in_flight.load(Ordering::SeqCst) > 0 {
                        thread::sleep(Duration::from_millis(1));
                    }
                }
            })
        };
        let incoming = Incoming::Queued {
            waiting,
            accepted: Arc::clone(&accepted),
            after_look,
        };
        let (_hub, events, handle) = supervised(&uplink, incoming, timing(NEVER));

        expect_accepted_then_stop(&accepted, &events, &handle);
    }

    #[test]
    fn a_probe_counts_as_reading_the_session_while_it_runs() {
        let (socket, _server_end) = socket_pair();
        let uplink = Arc::new(FakeUplink::new(socket, &[]));
        let incoming = Incoming::Tcp {
            listener: bind_listener(loopback(0)).unwrap(),
            serve: Arc::new(|_: &Hub, _: TcpStream, _: SocketAddr| {}),
        };
        let (hub, events, handle) = supervised(&uplink, incoming, timing(Duration::from_millis(1)));

        let seen = Arc::new(AtomicUsize::new(usize::MAX));
        {
            let hub = Arc::clone(&hub);
            let seen = Arc::clone(&seen);
            *uplink.on_probe.lock().unwrap() = Box::new(move |_| {
                seen.store(hub.session_readers.count(), Ordering::SeqCst);
            });
        }
        wait_for("a probe", SOON, || {
            seen.load(Ordering::SeqCst) != usize::MAX
        });
        assert_eq!(seen.load(Ordering::SeqCst), 1);

        handle.send(SessionMsg::Disconnect).unwrap();
        wait_for("the forward to end", SOON, || events.ended_with().is_some());
        assert_eq!(hub.session_readers.count(), 0);
    }

    #[test]
    fn a_silent_server_ends_the_forward_after_several_missed_probes() {
        let f = Fixture::start(
            timing(Duration::from_millis(5)),
            &[Probe::NoReply, Probe::NoReply, Probe::NoReply],
        );
        let reason = f.wait_for_end().expect("a reason for the frontend");
        assert!(reason.contains("stopped responding"), "{}", reason);
        assert_eq!(f.uplink.probes.load(Ordering::SeqCst), 3);
    }

    #[test]
    fn an_answer_forgives_earlier_missed_probes() {
        let f = Fixture::start(
            timing(Duration::from_millis(5)),
            &[
                Probe::NoReply,
                Probe::NoReply,
                Probe::Alive,
                Probe::NoReply,
                Probe::NoReply,
                Probe::Busy,
                Probe::Alive,
            ],
        );
        wait_for("the script to run out", SOON, || {
            f.uplink.probes.load(Ordering::SeqCst) > 8
        });
        assert_eq!(f.events.ended_with(), None);
        let _still_accepting = f.connected_client();
    }

    /// A destination the server cannot reach times opens out on a server that
    /// is fine: the probe asks the server itself before anything is counted.
    #[test]
    fn an_open_that_timed_out_on_a_live_server_does_not_end_the_forward() {
        let f = Fixture::start(timing(NEVER), &[]);
        // The client whose open timed out is still around.
        let _client = f.connected_client();
        for _ in 0..5 {
            f.hub.probe_first.store(true, Ordering::SeqCst);
            wait_for("the probe", SOON, || {
                !f.hub.probe_first.load(Ordering::SeqCst)
            });
        }
        assert_eq!(f.uplink.probes.load(Ordering::SeqCst), 5);
        assert_eq!(f.events.ended_with(), None);
    }

    /// Clients opening one after the other would keep every probe `Busy`; an
    /// open that timed out makes the probe run before the next one.
    #[test]
    fn after_an_open_times_out_a_silent_server_ends_the_forward() {
        let f = Fixture::start(
            timing(NEVER),
            &[
                Probe::Busy,
                Probe::Busy,
                Probe::NoReply,
                Probe::NoReply,
                Probe::NoReply,
            ],
        );
        let _client = f.connected_client();
        f.hub.probe_first.store(true, Ordering::SeqCst);
        let reason = f.wait_for_end().expect("a reason for the frontend");
        assert!(reason.contains("stopped responding"), "{}", reason);
    }

    #[test]
    fn an_open_waits_for_the_probe_an_earlier_timeout_asked_for() {
        let hub = Arc::new(Hub::new(Box::new(Arc::new(Recorder::default())), 0));
        hub.probe_first.store(true, Ordering::SeqCst);
        let waited = {
            let hub = Arc::clone(&hub);
            thread::spawn(move || hub.wait_for_probe())
        };
        thread::sleep(Duration::from_millis(50));
        assert!(!waited.is_finished());
        hub.probe_first.store(false, Ordering::SeqCst);
        waited.join().unwrap();
    }

    /// Opens queued behind one that timed out let the probe go first.
    #[test]
    fn an_open_queued_behind_one_that_timed_out_waits_for_the_probe() {
        let hub = Arc::new(Hub::new(Box::new(Arc::new(Recorder::default())), 0));
        let opens = Arc::new(Mutex::new(()));
        let first = opens.lock().unwrap();
        let queued = {
            let (hub, opens) = (Arc::clone(&hub), Arc::clone(&opens));
            thread::spawn(move || drop(hub.lock_for_open(&opens)))
        };
        thread::sleep(Duration::from_millis(50));
        // The first open times out: it asks for the probe and lets go.
        hub.probe_first.store(true, Ordering::SeqCst);
        drop(first);
        thread::sleep(Duration::from_millis(100));
        assert!(
            !queued.is_finished(),
            "the queued open went before the probe"
        );
        // The probe takes the lock without waiting.
        assert!(opens.try_lock().is_ok());
        hub.probe_first.store(false, Ordering::SeqCst);
        queued.join().unwrap();
    }

    #[test]
    fn a_stop_during_a_probe_is_not_a_failure() {
        let f = Fixture::start(timing(Duration::from_millis(5)), &[Probe::Stopped]);
        assert_eq!(f.wait_for_end(), None);
        assert!(port_is_closed(f.port));
    }

    #[test]
    fn a_client_arriving_after_the_end_is_not_registered() {
        let set = ClientSet::default();
        let (a, _keep_a) = socket_pair();
        let (b, mut b_peer) = socket_pair();
        b_peer.set_read_timeout(Some(SOON)).unwrap();

        let slot = set.register(b.try_clone().unwrap()).expect("still open");
        set.close_all();
        assert_dropped(&mut b_peer);
        assert!(set.register(a.try_clone().unwrap()).is_none());
        assert_eq!(set.sockets.len(), 1);
        drop(slot);
        assert!(set.sockets.is_empty());
    }

    #[test]
    fn a_taken_port_is_reported() {
        let taken = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = taken.local_addr().unwrap().port();
        let error = bind_listener(loopback(port)).unwrap_err();
        assert!(error.contains(&format!("127.0.0.1:{}", port)), "{}", error);
    }

    #[test]
    fn the_traffic_meter_reports_speeds_each_interval_while_traffic_moves() {
        let start = Instant::now();
        let mut meter = TrafficMeter::new(start);
        let at = |ms: u64| start + Duration::from_millis(ms);

        assert_eq!(meter.sample((0, 0), false, at(100)), None);
        // Too soon after the sample above.
        assert_eq!(meter.sample((500, 0), true, at(600)), None);
        // 2000 and 1000 bytes in the two seconds since the sample at 100 ms.
        assert_eq!(
            meter.sample((2000, 1000), true, at(2100)),
            Some((1000, 500))
        );
        // Stalled, with the clients still there, is a speed of zero, said once:
        // idle clients (keep-alive sockets) send nothing every second.
        assert_eq!(meter.sample((2000, 1000), true, at(3100)), Some((0, 0)));
        assert_eq!(meter.sample((2000, 1000), true, at(4100)), None);
        assert_eq!(meter.sample((3000, 1000), true, at(5100)), Some((1000, 0)));
        // The last client left: zero once, then quiet.
        assert_eq!(meter.sample((3000, 1000), false, at(5200)), Some((0, 0)));
        assert_eq!(meter.sample((3000, 1000), false, at(9000)), None);
    }

    #[test]
    fn the_traffic_meter_reports_the_totals_of_a_trickle_too_slow_for_a_speed() {
        let start = Instant::now();
        let mut meter = TrafficMeter::new(start);
        let at = |ms: u64| start + Duration::from_millis(ms);
        // One byte in two seconds: a speed of zero, and a total to show.
        assert_eq!(meter.sample((1, 0), true, at(2000)), Some((0, 0)));
        assert_eq!(meter.sample((1, 0), true, at(4000)), None);
        assert_eq!(meter.sample((1, 1), true, at(6000)), Some((0, 0)));
    }

    #[test]
    fn a_forward_with_clients_reports_its_traffic_and_stops_when_they_leave() {
        let fixture = Fixture::start(timing(NEVER), &[]);
        let events = Arc::clone(&fixture.events);
        let client = fixture.connected_client();
        fixture.hub.traffic.sent.fetch_add(4096, Ordering::Relaxed);
        fixture
            .hub
            .traffic
            .received
            .fetch_add(8192, Ordering::Relaxed);
        let traffic = |events: &Recorder| -> Vec<(u64, u64, u64, u64)> {
            events
                .statuses
                .lock()
                .unwrap()
                .iter()
                .filter(|s| s.state == "traffic")
                .map(|s| {
                    (
                        s.bytes_sent,
                        s.bytes_received,
                        s.sent_per_second,
                        s.received_per_second,
                    )
                })
                .collect()
        };
        wait_for("a traffic report", SOON, || {
            traffic(&events)
                .iter()
                .any(|t| t.0 == 4096 && t.1 == 8192 && t.2 > 0 && t.3 > 0)
        });
        drop(client);
        wait_for("the speed to return to zero", SOON, || {
            traffic(&events).last() == Some(&(4096, 8192, 0, 0))
        });
    }

    #[test]
    fn a_forward_listens_on_loopback_unless_given_an_ip() {
        assert_eq!(listen_addr(None, 80).unwrap().to_string(), "127.0.0.1:80");
        assert_eq!(
            listen_addr(Some("192.168.1.5"), 80).unwrap().to_string(),
            "192.168.1.5:80"
        );
        assert_eq!(
            listen_addr(Some("::1"), 80).unwrap().to_string(),
            "[::1]:80"
        );
        for refused in [
            "",
            "localhost",
            "example.com",
            "1.2.3",
            "127.0.0.1:80",
            "[::1]",
        ] {
            let error = listen_addr(Some(refused), 80).unwrap_err();
            assert!(error.contains("not an IP address"), "{refused}: {error}");
        }
    }

    #[test]
    fn a_listener_binds_the_address_it_is_given() {
        let any = SocketAddr::from(([0, 0, 0, 0], 0));
        let listener = bind_listener(any).unwrap();
        assert!(listener.local_addr().unwrap().ip().is_unspecified());
        // TEST-NET-1: assigned to nothing here, so the error names it.
        let absent = SocketAddr::from(([192, 0, 2, 1], 0));
        let error = bind_listener(absent).unwrap_err();
        assert!(error.contains("192.0.2.1:0"), "{error}");
    }

    #[test]
    fn the_status_event_name_matches_the_frontend() {
        assert_eq!(forward_status_event("abc"), "ssix:forward:status:abc");
    }
}

/// Runs against a real SSH server, so a plain `cargo test` skips them; see
/// `remote_script::live` for how to run them. Not on Windows, whose test
/// container is about scripts and whose sockets cannot wake the supervisor.
#[cfg(all(test, unix))]
mod live {
    use super::test_support::*;
    use super::*;
    use crate::ssh::AuthMethod;
    use crate::storage::test_support::with_isolated_data_dir;
    use std::io::{Read, Write};
    use std::net::Ipv6Addr;

    const SOON: Duration = Duration::from_secs(10);
    /// The SSH server's own sshd, as a destination every server can reach.
    const SSHD: (&str, u16) = ("127.0.0.1", 22);

    fn server() -> Endpoint {
        let var = |name: &str| {
            std::env::var(name)
                .unwrap_or_else(|_| panic!("{} is not set; see `remote_script::live`", name))
        };
        let addr = var("SSIX_LIVE_SSH");
        let (host, port) = addr.rsplit_once(':').expect("SSIX_LIVE_SSH is host:port");
        Endpoint {
            host: host.to_string(),
            port: port.parse().expect("SSIX_LIVE_SSH port"),
            username: var("SSIX_LIVE_USER"),
            auth: AuthMethod::Password(var("SSIX_LIVE_PASSWORD")),
            proxy_command: None,
            host_key_alias: None,
        }
    }

    /// A local forward to `port` on the server's loopback, which is the only
    /// way in to what a remote forward listens on.
    fn forward_to_server_port(port: u16) -> (u16, SessionHandle, Arc<Recorder>) {
        let events = Arc::new(Recorder::default());
        let local_port = free_port();
        let handle = start_port_forward(
            server(),
            loopback(local_port),
            "127.0.0.1".to_string(),
            port,
            0,
            Arc::clone(&events),
        )
        .unwrap();
        (local_port, handle, events)
    }

    fn free_port() -> u16 {
        TcpListener::bind("127.0.0.1:0")
            .unwrap()
            .local_addr()
            .unwrap()
            .port()
    }

    /// A port for the server to listen on, below the ephemeral ranges of Linux
    /// (from 32768) and of macOS and Windows (from 49152). `free_port` only asks
    /// this machine, and a server's own TIME_WAIT sockets can take a port from
    /// 127.0.0.1 while sshd still binds ::1 and reports success.
    fn free_server_port() -> u16 {
        static NEXT: std::sync::atomic::AtomicU16 = std::sync::atomic::AtomicU16::new(0);
        let run = (std::process::id() % 1_000) as u16 * 10;
        20_000 + run + NEXT.fetch_add(1, std::sync::atomic::Ordering::Relaxed)
    }

    fn connect(port: u16) -> TcpStream {
        let stream = TcpStream::connect(("127.0.0.1", port)).unwrap();
        stream.set_read_timeout(Some(SOON)).unwrap();
        stream
    }

    fn read_ssh_banner(stream: &mut TcpStream) -> String {
        let mut banner = Vec::new();
        let mut buf = [0u8; 256];
        while !banner.contains(&b'\n') {
            let n = stream.read(&mut buf).expect("the SSH banner");
            assert!(n > 0, "closed before the SSH banner");
            banner.extend_from_slice(&buf[..n]);
        }
        let banner = String::from_utf8_lossy(&banner).to_string();
        assert!(banner.starts_with("SSH-2.0"), "{}", banner);
        banner
    }

    /// EOF or a reset, once a tunnel has been torn down.
    fn assert_closed(stream: &mut TcpStream) {
        let mut buf = [0u8; 4096];
        loop {
            match stream.read(&mut buf) {
                Ok(0) => return,
                Ok(_) => {}
                Err(e) => {
                    assert!(
                        !matches!(
                            e.kind(),
                            io::ErrorKind::WouldBlock | io::ErrorKind::TimedOut
                        ),
                        "the client is still connected"
                    );
                    return;
                }
            }
        }
    }

    fn stop(handle: &SessionHandle, events: &Arc<Recorder>) {
        handle.send(SessionMsg::Disconnect).unwrap();
        wait_for("the forward to end", SOON, || events.ended_with().is_some());
        assert_eq!(events.ended_with().unwrap(), None);
    }

    /// Send a SOCKS5 CONNECT for `address` (type, bytes, port); returns the
    /// reply code and the connection.
    fn socks_request(port: u16, command: u8, address: &[u8]) -> (u8, TcpStream) {
        let mut stream = connect(port);
        stream.write_all(&[5, 1, 0]).unwrap();
        let mut chosen = [0u8; 2];
        stream.read_exact(&mut chosen).unwrap();
        assert_eq!(chosen, [5, 0]);
        stream.write_all(&[5, command, 0]).unwrap();
        stream.write_all(address).unwrap();
        let mut reply = [0u8; 10];
        stream.read_exact(&mut reply).unwrap();
        assert_eq!(reply[0], 5);
        (reply[1], stream)
    }

    fn ipv4_address(ip: [u8; 4], port: u16) -> Vec<u8> {
        let mut address = vec![1];
        address.extend_from_slice(&ip);
        address.extend_from_slice(&port.to_be_bytes());
        address
    }

    /// The probe has to work on a real server, and leave the session usable:
    /// libssh2 keeps a channel open's state in the session.
    #[test]
    #[ignore]
    fn live_probe_gets_a_reply_and_leaves_the_session_usable() {
        with_isolated_data_dir(|| {
            let uplink = SshUplink::connect(&server(), 0).unwrap();
            uplink.session.set_blocking(false);
            let (_handle, control) = control_channel().unwrap();
            let hub = Hub::new(Box::new(Arc::new(Recorder::default())), 0);
            for _ in 0..3 {
                assert_eq!(uplink.probe(&hub, &control), Probe::Alive);
            }
            let peer = "127.0.0.1:1".parse().unwrap();
            let channel = uplink.open_direct(&hub, SSHD.0, SSHD.1, peer);
            assert!(channel.is_ok());
            assert_eq!(hub.session_readers.count(), 0);
            assert_eq!(uplink.probe(&hub, &control), Probe::Alive);
        });
    }

    #[test]
    #[ignore]
    fn live_stopping_a_local_forward_drops_a_tunnelling_client() {
        with_isolated_data_dir(|| {
            let events = Arc::new(Recorder::default());
            let port = free_port();
            let handle = start_port_forward(
                server(),
                loopback(port),
                SSHD.0.to_string(),
                SSHD.1,
                0,
                Arc::clone(&events),
            )
            .unwrap();
            let mut client = connect(port);
            read_ssh_banner(&mut client);
            wait_for("the tunnel", SOON, || events.saw("client_connected"));

            stop(&handle, &events);

            assert_closed(&mut client);
            assert!(port_is_closed(port));
        });
    }

    /// A client whose bytes nothing on the server takes is not reading its socket,
    /// so the shutdown that stops a forward cannot reach it. Ending the session does.
    #[test]
    #[ignore]
    fn live_stopping_a_forward_ends_a_client_stuck_on_a_shut_window() {
        with_isolated_data_dir(|| {
            let port = free_server_port();
            let service = crate::ssh::open_authenticated_session(&server(), 0, None).unwrap();
            let mut listener = service.channel_session().unwrap();
            listener
                .exec(&format!("nc -l -p {port} | sleep 600"))
                .unwrap();
            service.set_blocking(false);
            thread::sleep(Duration::from_millis(500));

            let (local_port, handle, events) = forward_to_server_port(port);
            let mut client = connect(local_port);
            client.set_nonblocking(true).unwrap();
            let chunk = vec![0u8; 64 * 1024];
            let mut moved = Instant::now();
            while moved.elapsed() < Duration::from_secs(2) {
                match client.write(&chunk) {
                    Ok(_) => moved = Instant::now(),
                    Err(e) if e.kind() == io::ErrorKind::WouldBlock => {
                        thread::sleep(Duration::from_millis(20));
                    }
                    Err(e) => panic!("the tunnel failed: {e}"),
                }
            }
            assert!(!events.saw("client_closed"));

            stop(&handle, &events);
            wait_for("the client's thread to end", SOON, || {
                events.saw("client_closed")
            });
        });
    }

    /// A TCP relay to the server, to cut the connection under a session, or to hold
    /// what the client sends.
    struct Relay {
        port: u16,
        sockets: Arc<DashMap<u64, TcpStream>>,
        held: Arc<AtomicBool>,
    }

    impl Relay {
        fn to(server: &Endpoint) -> Self {
            let listener = TcpListener::bind("127.0.0.1:0").unwrap();
            let port = listener.local_addr().unwrap().port();
            let upstream = server.addr();
            let sockets: Arc<DashMap<u64, TcpStream>> = Arc::new(DashMap::new());
            let open = Arc::clone(&sockets);
            let held = Arc::new(AtomicBool::new(false));
            let hold = Arc::clone(&held);
            thread::spawn(move || {
                let mut next = 0;
                for down in listener.incoming().flatten() {
                    let up = TcpStream::connect(&upstream).unwrap();
                    for (mut from, mut to, held) in [
                        (
                            down.try_clone().unwrap(),
                            up.try_clone().unwrap(),
                            Arc::clone(&hold),
                        ),
                        (
                            up.try_clone().unwrap(),
                            down.try_clone().unwrap(),
                            Default::default(),
                        ),
                    ] {
                        thread::spawn(move || {
                            let mut buf = [0; 8192];
                            while let Ok(n @ 1..) = from.read(&mut buf) {
                                while held.load(Ordering::SeqCst) {
                                    thread::sleep(Duration::from_millis(5));
                                }
                                if to.write_all(&buf[..n]).is_err() {
                                    break;
                                }
                            }
                            let _ = to.shutdown(Shutdown::Both);
                        });
                    }
                    open.insert(next, down);
                    open.insert(next + 1, up);
                    next += 2;
                }
            });
            Self {
                port,
                sockets,
                held,
            }
        }

        fn cut(&self) {
            for socket in self.sockets.iter() {
                let _ = socket.shutdown(Shutdown::Both);
            }
            // Held, a socket would look alive on Linux.
            self.sockets.clear();
            self.held.store(false, Ordering::SeqCst);
        }

        fn endpoint(&self, server: &Endpoint) -> Endpoint {
            Endpoint {
                host: "127.0.0.1".to_string(),
                port: self.port,
                ..server.clone()
            }
        }
    }

    #[test]
    #[ignore]
    fn live_an_idle_forward_notices_the_session_dying() {
        with_isolated_data_dir(|| {
            let server = server();
            let relay = Relay::to(&server);
            let events = Arc::new(Recorder::default());
            let port = free_port();
            let _handle = start_port_forward(
                relay.endpoint(&server),
                loopback(port),
                SSHD.0.to_string(),
                SSHD.1,
                0,
                Arc::clone(&events),
            )
            .unwrap();

            relay.cut();

            wait_for("the forward to end", SOON, || events.ended_with().is_some());
            let reason = events.ended_with().unwrap().expect("a failure");
            assert!(reason.contains("Lost the connection"), "{}", reason);
            assert!(port_is_closed(port));
        });
    }

    /// What one tunnel sends is stopped half sent when the link goes: only that one
    /// could go on with it, and the others were refused until then.
    #[test]
    #[ignore]
    fn live_a_busy_forward_notices_the_session_dying() {
        with_isolated_data_dir(|| {
            // Reads what it gets, or sends without end to one that begins with an S.
            let far_end = TcpListener::bind("127.0.0.1:0").unwrap();
            let far_port = far_end.local_addr().unwrap().port();
            thread::spawn(move || {
                for mut stream in far_end.incoming().flatten() {
                    thread::spawn(move || {
                        let mut first = [0];
                        let _ = stream.read_exact(&mut first);
                        if first == *b"S" {
                            thread::sleep(Duration::from_millis(1500));
                            while stream.write_all(&[7; 32 * 1024]).is_ok() {}
                        } else {
                            let _ = io::copy(&mut stream, &mut io::sink());
                        }
                    });
                }
            });
            let remote_port = free_server_port();
            let _back = start_remote_forward(
                server(),
                remote_port,
                "127.0.0.1".to_string(),
                far_port,
                0,
                Arc::new(Recorder::default()),
            )
            .unwrap();

            let server = server();
            let relay = Relay::to(&server);
            let events = Arc::new(Recorder::default());
            let port = free_port();
            let _handle = start_port_forward(
                relay.endpoint(&server),
                loopback(port),
                "127.0.0.1".to_string(),
                remote_port,
                0,
                Arc::clone(&events),
            )
            .unwrap();
            let mut sending = connect(port);
            sending.write_all(b"x").unwrap();
            for _ in 0..3 {
                let mut receiving = connect(port);
                receiving.write_all(b"S").unwrap();
                thread::spawn(move || io::copy(&mut receiving, &mut io::sink()));
            }
            thread::sleep(Duration::from_millis(700));
            relay.held.store(true, Ordering::SeqCst);
            thread::spawn(move || while sending.write_all(&[8; 32 * 1024]).is_ok() {});
            thread::sleep(Duration::from_secs(3));

            relay.cut();

            wait_for("the forward to end", SOON, || events.ended_with().is_some());
        });
    }

    /// A one-connection-at-a-time echo server on this side of the session.
    fn echo_server() -> u16 {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        thread::spawn(move || {
            for stream in listener.incoming().flatten() {
                thread::spawn(move || {
                    let (mut from, mut to) = (stream.try_clone().unwrap(), stream);
                    let _ = io::copy(&mut from, &mut to);
                });
            }
        });
        port
    }

    #[test]
    #[ignore]
    fn live_a_remote_forward_carries_connections_back_here() {
        with_isolated_data_dir(|| {
            let events = Arc::new(Recorder::default());
            let remote_port = free_server_port();
            let handle = start_remote_forward(
                server(),
                remote_port,
                "127.0.0.1".to_string(),
                echo_server(),
                0,
                Arc::clone(&events),
            )
            .unwrap();

            // The port is on the server's loopback, so the way in is a local
            // forward through the same server.
            let (client_port, client_handle, client_events) = forward_to_server_port(remote_port);

            for round in 0..3 {
                let mut client = connect(client_port);
                let message = format!("round {}", round);
                client.write_all(message.as_bytes()).unwrap();
                let mut echoed = vec![0u8; message.len()];
                client.read_exact(&mut echoed).unwrap();
                assert_eq!(echoed, message.as_bytes());
            }
            wait_for("the tunnel", SOON, || events.saw("client_connected"));

            // Listening on a taken port is refused up front.
            let refused = start_remote_forward(
                server(),
                remote_port,
                "127.0.0.1".to_string(),
                1,
                0,
                Arc::new(Recorder::default()),
            );
            let error = refused.err().expect("the port is taken");
            assert!(error.contains("refused to listen"), "{}", error);

            let mut held = connect(client_port);
            held.write_all(b"x").unwrap();
            let mut one = [0u8; 1];
            held.read_exact(&mut one).unwrap();

            stop(&handle, &events);

            assert_closed(&mut held);
            // The server stopped listening: nothing gets through any more.
            let mut late = connect(client_port);
            assert_closed(&mut late);
            stop(&client_handle, &client_events);
        });
    }

    #[test]
    #[ignore]
    fn live_a_remote_forward_survives_an_unreachable_target() {
        with_isolated_data_dir(|| {
            let events = Arc::new(Recorder::default());
            let remote_port = free_server_port();
            let closed_port = free_port();
            let handle = start_remote_forward(
                server(),
                remote_port,
                "127.0.0.1".to_string(),
                closed_port,
                0,
                Arc::clone(&events),
            )
            .unwrap();
            let (client_port, client_handle, client_events) = forward_to_server_port(remote_port);

            let mut client = connect(client_port);
            assert_closed(&mut client);
            wait_for("the failure", SOON, || events.saw("client_error"));
            assert_eq!(events.ended_with(), None);

            stop(&client_handle, &client_events);
            stop(&handle, &events);
        });
    }

    #[test]
    #[ignore]
    fn live_a_dynamic_forward_speaks_socks5() {
        with_isolated_data_dir(|| {
            let events = Arc::new(Recorder::default());
            let port = free_port();
            let handle =
                start_dynamic_forward(server(), loopback(port), 0, Arc::clone(&events)).unwrap();

            // CONNECT to an IPv4 address.
            let (reply, mut stream) = socks_request(port, 1, &ipv4_address([127, 0, 0, 1], 22));
            assert_eq!(reply, 0);
            read_ssh_banner(&mut stream);

            // CONNECT to a name, which only the server resolves here.
            let mut name = vec![3, 9];
            name.extend_from_slice(b"localhost");
            name.extend_from_slice(&22u16.to_be_bytes());
            let (reply, mut named) = socks_request(port, 1, &name);
            assert_eq!(reply, 0);
            read_ssh_banner(&mut named);

            // CONNECT to an IPv6 address. Whether the server has `::1` depends
            // on its network, but the request must get as far as the server.
            let mut ipv6 = vec![4];
            ipv6.extend_from_slice(&Ipv6Addr::LOCALHOST.octets());
            ipv6.extend_from_slice(&22u16.to_be_bytes());
            let (reply, _) = socks_request(port, 1, &ipv6);
            assert!(matches!(reply, 0 | 5), "reply {}", reply);

            // The server's refusal reaches the client as such.
            let (reply, mut refused) = socks_request(port, 1, &ipv4_address([127, 0, 0, 1], 1));
            assert_eq!(reply, 5);
            assert_closed(&mut refused);

            // BIND and UDP ASSOCIATE.
            for command in [2, 3] {
                let (reply, mut unsupported) =
                    socks_request(port, command, &ipv4_address([127, 0, 0, 1], 22));
                assert_eq!(reply, 7);
                assert_closed(&mut unsupported);
            }

            // A client that only speaks username/password.
            let mut auth = connect(port);
            auth.write_all(&[5, 1, 2]).unwrap();
            let mut chosen = [0u8; 2];
            auth.read_exact(&mut chosen).unwrap();
            assert_eq!(chosen, [5, 0xFF]);
            assert_closed(&mut auth);

            // An established tunnel goes down with the forward.
            stop(&handle, &events);
            assert_closed(&mut stream);
            assert_closed(&mut named);
            assert!(port_is_closed(port));
        });
    }

    /// Through a real tunnel to sshd, which speaks first: what it says arrives
    /// as received, and what the client answers goes out as sent.
    #[test]
    #[ignore]
    fn live_a_local_forward_counts_what_it_carries() {
        with_isolated_data_dir(|| {
            let events = Arc::new(Recorder::default());
            let port = free_port();
            let handle = start_port_forward(
                server(),
                loopback(port),
                SSHD.0.to_string(),
                SSHD.1,
                0,
                Arc::clone(&events),
            )
            .unwrap();
            let mut client = connect(port);
            read_ssh_banner(&mut client);
            let hello = b"SSH-2.0-counting\r\n";
            client.write_all(hello).unwrap();

            wait_for("the counts", SOON, || {
                events
                    .statuses
                    .lock()
                    .unwrap()
                    .iter()
                    .any(|s| s.bytes_received > 0 && s.bytes_sent >= hello.len() as u64)
            });
            stop(&handle, &events);
        });
    }

    /// A tunnel whose far side ends first still closes its channel. sshd sends
    /// its close only once ours or our EOF arrives, and libssh2's free on a
    /// non-blocking session gives up while waiting for it, leaking the
    /// channel. A close that answers at once shows ours already went out.
    #[test]
    #[ignore]
    fn live_a_tunnel_the_far_side_ends_closes_its_channel() {
        with_isolated_data_dir(|| {
            // Writes and hangs up, reached through a remote forward.
            let destination = TcpListener::bind("127.0.0.1:0").unwrap();
            let destination_port = destination.local_addr().unwrap().port();
            thread::spawn(move || {
                for mut stream in destination.incoming().flatten() {
                    let _ = stream.write_all(b"bye");
                }
            });
            let events = Arc::new(Recorder::default());
            let remote_port = free_server_port();
            let handle = start_remote_forward(
                server(),
                remote_port,
                "127.0.0.1".to_string(),
                destination_port,
                0,
                Arc::clone(&events),
            )
            .unwrap();

            let uplink = SshUplink::connect(&server(), 0).unwrap();
            uplink.session.set_blocking(false);
            let hub = Hub::new(Box::new(Arc::new(Recorder::default())), 0);
            let peer = "127.0.0.1:1".parse().unwrap();
            for round in 0..5 {
                let channel = uplink
                    .open_direct(&hub, "127.0.0.1", remote_port, peer)
                    .unwrap();
                let mut last_handle = channel.clone();
                let listener = TcpListener::bind("127.0.0.1:0").unwrap();
                let mut client = connect(listener.local_addr().unwrap().port());
                let (local, _) = listener.accept().unwrap();
                forward_bidi(
                    local,
                    channel,
                    &uplink.session,
                    &SessionReaders::new(1),
                    &Traffic::default(),
                );
                let mut got = Vec::new();
                client.read_to_end(&mut got).unwrap();
                assert_eq!(got, b"bye");
                let closed = last_handle.close();
                assert!(closed.is_ok(), "round {round}: not closed yet: {closed:?}");
                free_channel(&uplink.session, last_handle);
            }
            stop(&handle, &events);
        });
    }

    /// libssh2 keeps a channel open's state in the session: without the lock
    /// in `open_direct`, clients opening at the same time get each other's
    /// channels and end up talking to the wrong host. The destinations are an
    /// echo server, through a remote forward, and a closed port; hammering
    /// sshd itself would get this address penalised (`PerSourcePenalties`).
    #[test]
    #[ignore]
    fn live_concurrent_socks_clients_get_their_own_destinations() {
        with_isolated_data_dir(|| {
            let echo_events = Arc::new(Recorder::default());
            let remote_port = free_server_port();
            let echo_handle = start_remote_forward(
                server(),
                remote_port,
                "127.0.0.1".to_string(),
                echo_server(),
                0,
                Arc::clone(&echo_events),
            )
            .unwrap();

            let events = Arc::new(Recorder::default());
            let port = free_port();
            let handle =
                start_dynamic_forward(server(), loopback(port), 0, Arc::clone(&events)).unwrap();

            let clients: Vec<_> = (0..16)
                .map(|i| {
                    thread::spawn(move || {
                        for round in 0..8 {
                            if i % 2 == 0 {
                                let address = ipv4_address([127, 0, 0, 1], remote_port);
                                let (reply, mut stream) = socks_request(port, 1, &address);
                                assert_eq!(reply, 0);
                                let message = format!("client {} round {}", i, round);
                                stream.write_all(message.as_bytes()).unwrap();
                                let mut echoed = vec![0u8; message.len()];
                                stream.read_exact(&mut echoed).unwrap();
                                assert_eq!(echoed, message.as_bytes());
                            } else {
                                let address = ipv4_address([127, 0, 0, 1], 1);
                                let (reply, _) = socks_request(port, 1, &address);
                                assert_eq!(reply, 5);
                            }
                        }
                    })
                })
                .collect();
            let results: Vec<_> = clients.into_iter().map(|client| client.join()).collect();
            let failures: Vec<_> = events
                .statuses
                .lock()
                .unwrap()
                .iter()
                .filter(|s| s.state == "client_error")
                .filter_map(|s| s.message.clone())
                .filter(|m| !m.contains("connect failed"))
                .collect();
            assert!(failures.is_empty(), "{:?}", failures);
            assert!(results.iter().all(Result::is_ok));

            stop(&handle, &events);
            stop(&echo_handle, &echo_events);
        });
    }
}
