//! One login for the terminals of one connection: a second one opens a channel
//! on the first one's SSH session instead of logging in again.
//!
//! Each terminal keeps its own worker thread, its own recovery and its own log;
//! only the session under them is shared. libssh2 hands whoever reads the socket
//! everybody's packets, so a worker wakes the others for theirs, as tunnels do
//! (see [`SessionReaders`]). What a terminal may not do here, because it would
//! end or stall the others: shut the socket while they use it, put the session in
//! blocking mode, free its channel outside the session's lock, or go while a packet
//! of its own is half sent, which libssh2 holds back every other one for.

use super::*;
use std::cell::Cell;
use std::collections::VecDeque;
use std::hash::{BuildHasher, RandomState};
use std::sync::{Condvar, Mutex, MutexGuard, OnceLock};

/// A login whose server has not answered an open for this long is left alone:
/// its link may be gone without a word, as after a sleep, and a new login says so.
const SLOW_OPEN: Duration = Duration::from_secs(3);
/// How often a terminal waiting for another's login looks whether it was cancelled.
const CANCEL_POLL: Duration = Duration::from_millis(50);

/// The most that is kept of what a short command prints.
const SHORT_OUTPUT: usize = 64 * 1024;

/// How lately the server must have been heard from for a lost session to be the
/// doing of the channel just asked for.
const JUST_HEARD: Duration = Duration::from_secs(5);

/// What two terminals must have in common to use one login, the secret included. A
/// hash with a key of this run, so that no secret is kept for it.
#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) struct LoginKey(u64);

impl LoginKey {
    pub(super) fn new(gateway: Option<&Endpoint>, target: &Endpoint, opts: &ShellOptions) -> Self {
        static HASHER: OnceLock<RandomState> = OnceLock::new();
        // The keepalive and the verbosity are the session's, not the terminal's.
        Self(HASHER.get_or_init(RandomState::new).hash_one((
            gateway,
            target,
            &opts.extra_args,
            opts.verbosity,
            opts.keepalive_interval,
        )))
    }
}

/// An SSH session that terminals share.
pub(super) struct Login {
    session: Session,
    pub(super) readers: SessionReaders,
    /// Held from asking for a channel until its shell runs. libssh2 keeps an open's
    /// progress in the session, so a second one would take over the first's, and
    /// takes the answer to one channel's request for a failure of another's.
    opens: Mutex<()>,
    /// The shortest seen, to size what the server may send ahead by: the first
    /// answer after the login, for one, comes late.
    round_trip: Mutex<Duration>,
    /// When the server last sent anything, whoever read it.
    heard: Mutex<Instant>,
    /// A terminal saw the link end. The others may not: libssh2 can refuse to read
    /// before something is sent.
    pub(super) ended: AtomicBool,
    pub(super) turns: Turns,
}

/// Who waits to send on a login, in order. One packet at a time goes out, and on a
/// full socket a terminal with a paste would begin the next as soon as one is
/// through: on Linux the others never find the gap between two, and a key typed
/// beside a paste waits for all of it.
#[derive(Default)]
pub(super) struct Turns {
    waiting: Mutex<VecDeque<u64>>,
}

impl Turns {
    /// Whether `id`, whose last packet is through, may begin another. If not, it
    /// waits for those who came before.
    pub(super) fn may_begin(&self, id: u64) -> bool {
        let mut waiting = lock(&self.waiting);
        match waiting.front() {
            None => true,
            Some(first) if *first == id => true,
            Some(_) => {
                if !waiting.contains(&id) {
                    waiting.push_back(id);
                }
                false
            }
        }
    }

    /// Whether `id` has something to send that does not go out. Returns who comes
    /// next when that changed.
    fn held_up(&self, id: u64, held_up: bool) -> Option<u64> {
        let mut waiting = lock(&self.waiting);
        let at = waiting.iter().position(|other| *other == id);
        match at {
            None if held_up => waiting.push_back(id),
            Some(at) if !held_up => {
                waiting.remove(at);
                return (at == 0).then(|| waiting.front().copied()).flatten();
            }
            _ => {}
        }
        None
    }
}

#[derive(Clone, Copy, PartialEq)]
enum Room {
    Yes,
    /// The server refused one more channel: until one closes.
    Full,
    /// Its link is gone, or may be.
    Never,
}

struct Entry {
    key: LoginKey,
    login: Arc<Login>,
    terminals: usize,
    /// How many of those only wait for their channel to close.
    closing: usize,
    room: Room,
}

/// A login being made, which the others of its key wait for: one prompt, not one
/// each.
#[derive(Default)]
struct Attempt {
    ended: Mutex<Option<Result<(), String>>>,
    told: Condvar,
}

#[derive(Default)]
struct Logins {
    open: Vec<Entry>,
    under_way: Vec<(LoginKey, Arc<Attempt>)>,
    /// Servers that hang up when asked for a second channel, as some devices do.
    /// Asked again at every reconnect, they would never stop.
    one_channel: Vec<LoginKey>,
}

static LOGINS: Mutex<Logins> = Mutex::new(Logins {
    open: Vec::new(),
    under_way: Vec::new(),
    one_channel: Vec::new(),
});

impl Logins {
    /// A place on the open login of `key`, if it has room.
    fn join(&mut self, key: LoginKey) -> Option<Place> {
        let entry = (self.open.iter_mut()).find(|e| e.room == Room::Yes && e.key == key)?;
        entry.terminals += 1;
        Some(Place::new(Arc::clone(&entry.login)))
    }
}

/// A place beside the terminals of `key` for something that is no terminal, such as
/// a command whose output is collected. `None` when no login is open with room: it
/// is not worth making one that terminals would then share.
pub(super) fn join_open(key: LoginKey) -> Option<Place> {
    let mut logins = lock(&LOGINS);
    // A server that hangs up on a second channel.
    if logins.one_channel.contains(&key) {
        return None;
    }
    logins.join(key)
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(|e| e.into_inner())
}

enum Turn {
    Join(Place),
    Wait(Arc<Attempt>),
    Lead(Leading),
}

/// Join an open login if `may_join`, wait for one under way, or make it.
fn turn(key: LoginKey, may_join: bool) -> Turn {
    let mut logins = lock(&LOGINS);
    if let Some(place) = may_join.then(|| logins.join(key)).flatten() {
        return Turn::Join(place);
    }
    if let Some((_, attempt)) = logins.under_way.iter().find(|(other, _)| *other == key) {
        return Turn::Wait(Arc::clone(attempt));
    }
    let attempt = Arc::new(Attempt::default());
    logins.under_way.push((key, Arc::clone(&attempt)));
    Turn::Lead(Leading { attempt })
}

/// The terminal that logs in for the others. Dropped, it tells them.
struct Leading {
    attempt: Arc<Attempt>,
}

impl Leading {
    fn end(&self, result: Result<(), String>) {
        lock(&LOGINS)
            .under_way
            .retain(|(_, attempt)| !Arc::ptr_eq(attempt, &self.attempt));
        lock(&self.attempt.ended).get_or_insert(result);
        self.attempt.told.notify_all();
    }
}

impl Drop for Leading {
    fn drop(&mut self) {
        self.end(Err(auth_prompt::CANCELLED.to_string()));
    }
}

impl Attempt {
    /// Wait for it to end. A failure is everybody's, so that ten terminals do not
    /// try a wrong password ten times, unless someone gave up on that one only.
    fn wait(&self, cancelled: Option<&AtomicBool>) -> Result<(), String> {
        let mut ended = lock(&self.ended);
        loop {
            match &*ended {
                Some(Err(message)) if !was_cancelled(message) => return Err(message.clone()),
                Some(_) => return Ok(()),
                None => {}
            }
            stop_if_cancelled(cancelled)?;
            ended = self
                .told
                .wait_timeout(ended, CANCEL_POLL)
                .map_or_else(|e| e.into_inner().0, |(ended, _)| ended);
        }
    }
}

fn was_cancelled(message: &str) -> bool {
    message.contains(auth_prompt::CANCELLED) || message.contains(ATTEMPT_CANCELLED)
}

/// A terminal's place on a login, given up when it is dropped, or before when no
/// other terminal has one.
pub(super) struct Place {
    pub(super) login: Arc<Login>,
    /// Whether its shell ran: only then does leaving make room for another.
    has_shell: Cell<bool>,
    closing: Cell<bool>,
    left: Cell<bool>,
}

impl Place {
    fn new(login: Arc<Login>) -> Self {
        Self {
            login,
            has_shell: Cell::new(false),
            closing: Cell::new(false),
            left: Cell::new(false),
        }
    }

    /// Give the place up; only when it is the last one, if `only_last`. Returns
    /// whether the session has no terminal left, and can have none any more.
    fn leave(&self, only_last: bool) -> bool {
        let mut logins = lock(&LOGINS);
        let at = (logins.open.iter()).position(|entry| Arc::ptr_eq(&entry.login, &self.login));
        let Some(at) = at else {
            return true;
        };
        let entry = &mut logins.open[at];
        if self.left.get() || (only_last && entry.terminals > 1) {
            return false;
        }
        self.left.set(true);
        entry.terminals -= 1;
        entry.closing -= usize::from(self.closing.get());
        if entry.room == Room::Full && self.has_shell.get() {
            entry.room = Room::Yes;
        }
        if entry.terminals > 0 {
            return false;
        }
        logins.open.remove(at);
        true
    }

    fn begin_to_close(&self) {
        if self.closing.get() {
            return;
        }
        let mut logins = lock(&LOGINS);
        if let Some(entry) =
            (logins.open.iter_mut()).find(|entry| Arc::ptr_eq(&entry.login, &self.login))
        {
            entry.closing += 1;
            self.closing.set(true);
        }
    }

    /// Whether every terminal left is closing: then none can join either, and the
    /// session is nobody's.
    fn all_close(&self) -> bool {
        let mut logins = lock(&LOGINS);
        (logins.open.iter_mut())
            .find(|entry| Arc::ptr_eq(&entry.login, &self.login))
            .is_none_or(|entry| {
                let all = entry.terminals == entry.closing;
                if all {
                    entry.room = Room::Never;
                }
                all
            })
    }

    fn set_room(&self, room: Room) {
        let mut logins = lock(&LOGINS);
        for entry in &mut logins.open {
            if Arc::ptr_eq(&entry.login, &self.login) && entry.room != Room::Never {
                entry.room = room;
            }
        }
    }

    /// This terminal saw the link end, and leaves.
    pub(super) fn link_ended(&self) {
        self.lost();
        self.login.ended.store(true, Ordering::SeqCst);
    }

    fn is_lost(&self) -> bool {
        !lock(&LOGINS)
            .open
            .iter()
            .any(|entry| Arc::ptr_eq(&entry.login, &self.login) && entry.room != Room::Never)
    }

    /// The link is gone: new terminals are not to wait for it.
    fn lost(&self) {
        self.set_room(Room::Never);
    }

    /// Close this terminal's channel and give its place up, leaving the session to
    /// the others if there are any. Returns what the shell exited with, where the
    /// server said so in time.
    ///
    /// On a thread of its own, since nobody is to wait for a link that takes nothing,
    /// and libssh2 knows a half-sent end of input by its address on the stack: only
    /// the loop that began to close can go on with it.
    pub(super) fn close(self, channel: ssh2::Channel, unsent: Unsent) -> Option<i32> {
        self.close_and(channel, unsent, exit_status).flatten()
    }

    /// [`Self::close`], with what `read` finds on the channel once the server has
    /// closed it: `None` when that did not come in time.
    pub(super) fn close_and<T: Send + 'static>(
        self,
        mut channel: ssh2::Channel,
        mut unsent: Unsent,
        read: fn(&ssh2::Channel) -> T,
    ) -> Option<T> {
        let (tx, rx) = mpsc::channel();
        thread::spawn(move || {
            let closed = self.close_channel(&mut channel, &mut unsent);
            let _ = tx.send(closed.then(|| read(&channel)));
            self.free(channel);
        });
        rx.recv_timeout(CLOSE_TIMEOUT).ok().flatten()
    }

    /// Start `command` on a channel of its own beside the terminals. `None` when the
    /// server gave no channel or did not start it: the caller logs in for itself.
    pub(super) fn exec(self, key: LoginKey, command: &str) -> Option<(Self, ssh2::Channel)> {
        let login = Arc::clone(&self.login);
        let heard = login.last_heard().elapsed() < JUST_HEARD;
        match login.exec(self, command) {
            Ok(started) => Some(started),
            Err(NotOpened::HungUp) if heard => {
                lock(&LOGINS).one_channel.push(key);
                None
            }
            Err(_) => None,
        }
    }

    /// Run `command` to its end on one more channel and return what it printed, for
    /// a command that takes a moment. `None` when it could not be run or did not end
    /// within `limit`.
    pub(super) fn run_short(&self, command: &str, limit: Duration) -> Option<String> {
        let login = &self.login;
        let _turn = lock(&login.opens);
        let asking = login.asking();
        let deadline = Instant::now() + limit;
        let step = |call: &mut dyn FnMut() -> Result<(), ssh2::Error>| loop {
            match call() {
                Err(e) if is_eagain(&e) && Instant::now() < deadline => login.wait_a_step(&asking),
                result => return result.is_ok(),
            }
        };
        let mut channel = None;
        if !step(&mut || {
            login
                .ask_for_a_channel()
                .map(|opened| channel = Some(opened))
        }) {
            self.gone_if_half_sent();
            return None;
        }
        let mut channel = channel?;
        let mut out = Vec::new();
        let ran = step(&mut || channel.exec(command))
            && step(&mut || channel.send_eof())
            && loop {
                let mut buf = [0; 4096];
                match channel.read(&mut buf) {
                    Ok(0) => break true,
                    Ok(n) => out.extend_from_slice(&buf[..n.min(SHORT_OUTPUT - out.len())]),
                    Err(e)
                        if e.kind() == io::ErrorKind::WouldBlock && Instant::now() < deadline =>
                    {
                        login.wait_a_step(&asking)
                    }
                    Err(_) => break false,
                }
            }
            && step(&mut || channel.close().and_then(|()| channel.wait_close()));
        if !ran {
            // Closed before it is freed: the free would send the close itself, where a
            // half-sent close is never finished. The server's close also comes after
            // its last answers, so none is left for the next channel to take.
            let deadline = Instant::now() + CLOSE_TIMEOUT;
            let closed = loop {
                match channel.close().and_then(|()| channel.wait_close()) {
                    Err(e) if is_eagain(&e) && Instant::now() < deadline => {
                        login.wait_a_step(&asking)
                    }
                    result => break result.is_ok(),
                }
            };
            if !closed {
                self.gone_if_half_sent();
            }
        }
        login.readers.wake_waiting(None);
        free_channel(&login.session, channel);
        ran.then(|| String::from_utf8_lossy(&out).into_owned())
    }

    /// Leave with a channel that something went wrong on: closed if the link still
    /// works. Returns whether the server had hung up.
    pub(super) fn give_up(self, mut channel: ssh2::Channel) -> bool {
        let hung_up = matches!(take_in(&mut channel), Err(ref e) if !is_channels_own(e));
        if hung_up || send_blocked_on_socket(&self.login.session) {
            // Or a request is half sent, seconds later: the link is as good as gone.
            self.link_ended();
            wake::shutdown(wake::fd_of(&self.login.session));
            self.free(channel);
        } else {
            self.close(channel, Unsent::default());
        }
        hung_up
    }

    /// A request given up half sent holds every other one back: the link is as good
    /// as gone, and is ended for all.
    fn gone_if_half_sent(&self) {
        if send_blocked_on_socket(&self.login.session) {
            self.link_ended();
            wake::shutdown(wake::fd_of(&self.login.session));
        }
    }

    /// A seat among those who read the session, to be woken for what they took in.
    pub(super) fn seat(&self, channel: &ssh2::Channel) -> Option<TunnelSeat<'_>> {
        let readers = &self.login.readers;
        (readers.join(channel)).map(|(id, wake)| TunnelSeat { readers, id, wake })
    }

    /// Wait for the session to move, for at most `timeout`: `step` when something
    /// is still to be sent, since the leave to send may be taken in by another.
    pub(super) fn wait(
        &self,
        seat: Option<&TunnelSeat>,
        channel: &ssh2::Channel,
        sending: bool,
        timeout: Duration,
    ) {
        let fd = wake::fd_of(&self.login.session);
        let timeout = if sending {
            timeout.min(SHARED_WAIT_STEP)
        } else {
            timeout
        };
        let Some(seat) = seat else {
            self.login.readers.wake_waiting(None);
            wake::wait_readable(&[fd], timeout.min(SHARED_WAIT_STEP));
            return;
        };
        // What this pass took in for the others, they hear of now.
        seat.readers.caught_up(seat.id);
        seat.readers.wake_waiting(Some(seat.id));
        let mut readable = vec![seat.wake.fd()];
        if seat.readers.watch(seat.id) {
            readable.push(fd);
        }
        // Taken in by another thread since this pass read the channel, and already
        // counted as seen: nothing would wake this for it.
        if channel.read_window().available == 0 && !channel.eof() {
            wake::wait_readable(&readable, timeout);
        }
        seat.wake.drain();
        if wake::is_readable(fd) {
            self.login.hear();
        }
    }

    /// Whether the server's close arrived.
    fn close_channel(&self, channel: &mut ssh2::Channel, unsent: &mut Unsent) -> bool {
        let login = &self.login;
        let fd = wake::fd_of(&login.session);
        if self.leave(true) {
            return close_shell(channel, fd);
        }
        self.begin_to_close();
        let asking = login.asking();
        let blocked = || send_blocked_on_socket(&login.session);
        let deadline = Instant::now() + CLOSE_TIMEOUT;
        let mut begun = false;
        loop {
            begun = begun || !blocked() || unsent.push(channel);
            if begun {
                match channel.close().and_then(|()| channel.wait_close()) {
                    Ok(()) => return true,
                    Err(e) if is_eagain(&e) => {}
                    Err(_) => return false,
                }
            }
            // Never with a packet half sent, unless the others are closing or gone too.
            if Instant::now() >= deadline {
                if !blocked() {
                    return false;
                }
                if self.all_close() {
                    wake::shutdown(fd);
                    return false;
                }
            }
            login.wait_a_step(&asking);
        }
    }

    /// The last thing a terminal does with its channel.
    pub(super) fn free(self, channel: ssh2::Channel) {
        let login = Arc::clone(&self.login);
        login.readers.wake_waiting(None);
        // The last to go shuts the socket, which the frees would wait for.
        drop(self);
        free_channel(&login.session, channel);
    }
}

impl Drop for Place {
    fn drop(&mut self) {
        if self.leave(false) {
            wake::shutdown(wake::fd_of(&self.login.session));
        }
    }
}

/// What a terminal still has to send.
#[derive(Default)]
pub(super) struct Unsent {
    pub(super) input: Outgoing,
    pub(super) resize: PtyResize,
    pub(super) allowance: Option<Allowance>,
}

impl Unsent {
    /// Offer again what may be half sent. Whether a packet went out whole.
    fn push(&mut self, channel: &mut ssh2::Channel) -> bool {
        if self.resize.wanted.is_some() {
            let _ = self
                .resize
                .send(|cols, rows| channel.request_pty_size(cols, rows, None, None));
            if self.resize.wanted.is_none() {
                return true;
            }
        }
        let rest = &self.input.data[self.input.sent..];
        if !rest.is_empty() {
            match channel.write(rest) {
                Err(e) if e.kind() == io::ErrorKind::WouldBlock => {}
                Err(_) => return true,
                Ok(sent) => {
                    self.input.sent += sent;
                    return true;
                }
            }
        }
        if let Some(allowance) = self.allowance.as_mut().filter(|a| a.owed.is_some()) {
            if allowance.settle(channel) {
                return true;
            }
        }
        // It asks for a bigger window by itself.
        let _ = channel.read(&mut [0; 4096]);
        false
    }
}

/// Open a shell for `key` on a login that is open, or on a new one by `log_in`.
pub(super) fn open_shell_on_a_login(
    key: LoginKey,
    target: &Endpoint,
    opts: &ShellOptions,
    log_in: impl FnOnce() -> Result<Session, String>,
) -> Result<OpenShell, String> {
    let cancelled = opts.cancelled.as_deref();
    let mut may_join = true;
    let leading = loop {
        stop_if_cancelled(cancelled)?;
        // Looked up at each turn: it may be found out while this one waits.
        if lock(&LOGINS).one_channel.contains(&key) {
            let alone = ShellOptions {
                share_login: false,
                ..opts.clone()
            };
            return start_shell(log_in()?, target, &alone);
        }
        match turn(key, may_join) {
            Turn::Join(place) => {
                let login = Arc::clone(&place.login);
                let heard = login.last_heard().elapsed() < JUST_HEARD;
                match login.open_shell(place, target, opts) {
                    Ok(shell) => return Ok(shell),
                    Err(NotOpened::HungUp) if heard => {
                        lock(&LOGINS).one_channel.push(key);
                    }
                    // A login of its own works, or says what is wrong.
                    Err(_) => {}
                }
                may_join = false;
            }
            Turn::Wait(attempt) => {
                attempt.wait(cancelled)?;
                may_join = true;
            }
            Turn::Lead(leading) => break leading,
        }
    };
    let opened = log_in()
        .and_then(|session| start_shell(session, target, opts))
        .map(|mut shell| {
            let login = Arc::new(Login::new(&shell));
            lock(&LOGINS).open.push(Entry {
                key,
                login: Arc::clone(&login),
                terminals: 1,
                closing: 0,
                room: Room::Yes,
            });
            let place = Place::new(login);
            place.has_shell.set(true);
            shell.place = Some(place);
            shell
        });
    leading.end(opened.as_ref().map(|_| ()).map_err(String::clone));
    opened
}

#[cfg(test)]
pub(super) fn open_logins() -> usize {
    lock(&LOGINS).open.len()
}

#[cfg(test)]
pub(super) fn hangs_up_on_a_second_channel(key: LoginKey) {
    lock(&LOGINS).one_channel.push(key);
}

/// One that sends on a login, and gives its turn up when dropped: left in the line, it
/// would hold up all behind it.
pub(super) struct Asking<'a> {
    login: &'a Login,
    id: u64,
}

impl Drop for Asking<'_> {
    fn drop(&mut self) {
        self.login.held_up(self.id, false);
    }
}

/// A place on the login terminals have open, for work that has no terminal and
/// opens a channel of its own, such as the Files view's SFTP. It never makes the
/// session blocking: [`Self::retry`] is how it waits for an answer.
pub(crate) struct OnALogin {
    place: Place,
    key: LoginKey,
    /// Its place in the line of those who send.
    id: u64,
    /// A call of its own was given up while a packet was on its way: it may be
    /// one of its own, half sent, which nobody else can finish.
    half_sent: Cell<bool>,
}

/// How long the SFTP subsystem gets to start: the server starts a program for it,
/// through the user's shell.
const SLOW_SFTP: Duration = Duration::from_secs(10);

/// How much longer than its own limit a call waits while a packet is on the socket.
/// Whose it is cannot be told: a terminal's goes within a packet's time, and one of
/// its own must not be left half sent. Past this the link is taken for gone.
const HALF_SENT_GRACE: Duration = Duration::from_secs(60);

/// [`OnALogin`] on the login terminals have open with `opts` to `target`, if there
/// is one with room. Never makes one.
pub(crate) fn beside_terminals(
    gateway: Option<&Endpoint>,
    target: &Endpoint,
    opts: &ShellOptions,
) -> Option<OnALogin> {
    if !opts.shared() {
        return None;
    }
    let key = LoginKey::new(gateway, target, opts);
    let place = join_open(key)?;
    let id = place.login.readers.new_id();
    Some(OnALogin {
        place,
        key,
        id,
        half_sent: Cell::new(false),
    })
}

impl OnALogin {
    pub(crate) fn session(&self) -> &Session {
        &self.place.login.session
    }

    /// Open the SFTP subsystem on a channel of its own. `None` when the server gave
    /// none: the caller logs in for itself. A failure of the subsystem itself says
    /// nothing about the login, which the terminals go on sharing.
    pub(crate) fn open_sftp(self) -> Option<(Self, ssh2::Sftp)> {
        let login = Arc::clone(&self.place.login);
        // As `Login::open_channel`: an open given up half way, the next would take.
        if self.place.is_lost() || send_blocked_on_socket(&login.session) {
            return None;
        }
        let heard = login.last_heard().elapsed() < JUST_HEARD;
        let opens = lock(&login.opens);
        let asking = login.asking();
        let asked = Instant::now();
        let opened = loop {
            match login.session.sftp() {
                Err(e) if would_block(&e) && asked.elapsed() < SLOW_SFTP => {
                    login.wait_a_step(&asking)
                }
                Ok(sftp) => break Ok(sftp),
                Err(e) => break Err(e),
            }
        };
        login.readers.wake_waiting(None);
        drop(asking);
        drop(opens);
        match opened {
            Ok(sftp) => {
                self.place.has_shell.set(true);
                Some((self, sftp))
            }
            Err(e) if would_block(&e) => {
                // Left half way, the next open would take it up: no one joins this
                // login any more, and with a packet of it half sent, it is gone.
                self.place.lost();
                self.place.gone_if_half_sent();
                None
            }
            Err(_) => {
                // A server that hangs up when asked for one more, as some devices
                // do, is not asked again.
                if wake::hung_up(wake::fd_of(&login.session)) {
                    self.place.lost();
                    if heard {
                        lock(&LOGINS).one_channel.push(self.key);
                    }
                }
                None
            }
        }
    }

    /// Call `f` until libssh2 stops asking for it again, waiting on the login in
    /// between, for an answer another thread may take in. `sends`: `f` may send much,
    /// so it begins in turn with the terminals; once refused, it goes on first, as a
    /// packet may be half sent. Past `deadline`, gives up with a time-out, unless a
    /// packet is on the socket: then only after `HALF_SENT_GRACE` more.
    pub(crate) fn retry<T>(
        &self,
        deadline: Option<Instant>,
        sends: bool,
        mut f: impl FnMut() -> Result<T, ssh2::Error>,
    ) -> Result<T, ssh2::Error> {
        let login = &self.place.login;
        let asking = login.in_turn(self.id);
        let mut begun = false;
        let mut refused = false;
        loop {
            if !sends || begun || login.turns.may_begin(self.id) {
                match f() {
                    Err(e) if is_eagain(&e) => {
                        begun = sends;
                        refused = true;
                    }
                    Ok(done) => {
                        // Whatever it had half sent went before this.
                        self.half_sent.set(false);
                        return Ok(done);
                    }
                    failed => return failed,
                }
            }
            let gave_up = if self.ended() {
                Some((
                    libssh2_sys::LIBSSH2_ERROR_SOCKET_DISCONNECT,
                    "The connection was lost",
                ))
            } else if let Some(deadline) = deadline.filter(|deadline| Instant::now() >= *deadline) {
                let blocked = refused && send_blocked_on_socket(&login.session);
                (!blocked || Instant::now() >= deadline + HALF_SENT_GRACE).then_some((
                    libssh2_sys::LIBSSH2_ERROR_TIMEOUT,
                    "Timed out waiting for the server",
                ))
            } else {
                None
            };
            if let Some((code, message)) = gave_up {
                if refused && send_blocked_on_socket(&login.session) {
                    self.half_sent.set(true);
                }
                return Err(ssh2::Error::new(ssh2::ErrorCode::Session(code), message));
            }
            login.wait_a_step(&asking);
        }
    }

    /// Whether a terminal saw the link end.
    pub(crate) fn ended(&self) -> bool {
        self.place.login.ended.load(Ordering::SeqCst)
    }

    /// Whether a call of its own was given up with a packet that may be its own
    /// half sent: then nothing more is to be sent on its channel.
    pub(crate) fn may_have_left_half_sent(&self) -> bool {
        self.half_sent.get()
    }

    /// Leave a packet of its own half sent only by ending the login: the next packet
    /// of anyone would go out inside it. A packet of a terminal's is the terminal's.
    pub(crate) fn leave(self) {
        if self.half_sent.get() {
            self.place.gone_if_half_sent();
        }
    }
}

/// Why a login has no shell for one more terminal.
enum NotOpened {
    /// It went with the attempt.
    HungUp,
    Other,
}

impl Login {
    fn new(shell: &OpenShell) -> Self {
        Self {
            session: shell.session.clone(),
            readers: SessionReaders::new(0),
            opens: Mutex::new(()),
            round_trip: Mutex::new(shell.round_trip),
            heard: Mutex::new(Instant::now()),
            ended: AtomicBool::new(false),
            turns: Turns::default(),
        }
    }

    /// Ask the server for something, in turn with the terminals that send.
    fn asking(&self) -> Asking<'_> {
        self.in_turn(self.readers.new_id())
    }

    /// The turns of the one known as `id`, for as long as this is kept.
    pub(super) fn in_turn(&self, id: u64) -> Asking<'_> {
        Asking { login: self, id }
    }

    pub(super) fn session(&self) -> &Session {
        &self.session
    }

    pub(super) fn round_trip(&self) -> Duration {
        *lock(&self.round_trip)
    }

    fn measured(&self, round_trip: Duration) {
        let mut shortest = lock(&self.round_trip);
        *shortest = round_trip.min(*shortest);
    }

    pub(super) fn hear(&self) {
        *lock(&self.heard) = Instant::now();
    }

    pub(super) fn last_heard(&self) -> Instant {
        *lock(&self.heard)
    }

    /// Let the others know that `id` has nothing held up any more, or that it has.
    pub(super) fn held_up(&self, id: u64, held_up: bool) {
        if let Some(next) = self.turns.held_up(id, held_up) {
            self.readers.wake(next);
        }
    }

    /// Wait a little for the session to move. The answer waited for may be taken
    /// in by another terminal's thread, and what this one took in is for them.
    fn wait_a_step(&self, asking: &Asking) {
        let fd = wake::fd_of(&self.session);
        self.held_up(asking.id, send_blocked_on_socket(&self.session));
        self.readers.wake_waiting(None);
        wait_for_socket(&self.session, fd, SHARED_WAIT_STEP);
        if wake::is_readable(fd) {
            self.hear();
        }
    }

    /// Open one more shell beside those running.
    fn open_shell(
        &self,
        place: Place,
        target: &Endpoint,
        opts: &ShellOptions,
    ) -> Result<OpenShell, NotOpened> {
        let debug = SshDebug::new(opts.verbosity, target.addr());
        debug.at(1, || {
            "Opening a session channel on the login that is open.".to_string()
        });
        let _turn = lock(&self.opens);
        let asking = self.asking();
        let (place, mut channel, round_trip) = self.open_channel(place)?;
        // Now that it is shared. It stays short when this one has gone again.
        wake::keep_send_queue_short(wake::fd_of(&self.session));
        self.measured(round_trip);
        let set_up = set_up_shell(&self.session, &mut channel, opts, &debug, &|_| {
            self.wait_a_step(&asking)
        });
        self.readers.wake_waiting(None);
        // Before a close that can take seconds: nobody is to wait behind this one.
        drop(asking);
        let Ok(set_up) = set_up else {
            return Err(self.not_set_up(place, channel));
        };
        place.has_shell.set(true);
        Ok(OpenShell {
            session: self.session.clone(),
            channel,
            keepalive_interval: opts.keepalive_interval,
            notice: set_up.notice,
            typed: set_up.typed,
            round_trip: self.round_trip(),
            place: Some(place),
        })
    }

    fn ask_for_a_channel(&self) -> Result<ssh2::Channel, ssh2::Error> {
        self.session.channel_open(
            "session",
            Allowance::SMALLEST,
            libssh2_sys::LIBSSH2_CHANNEL_PACKET_DEFAULT,
            None,
        )
    }

    /// Give up a channel whose set-up failed, and say why.
    fn not_set_up(&self, place: Place, channel: ssh2::Channel) -> NotOpened {
        place.set_room(Room::Full);
        if place.give_up(channel) {
            NotOpened::HungUp
        } else {
            NotOpened::Other
        }
    }

    /// Start `command` on one more channel, beside those running.
    fn exec(&self, place: Place, command: &str) -> Result<(Place, ssh2::Channel), NotOpened> {
        let _turn = lock(&self.opens);
        let asking = self.asking();
        let (place, mut channel, round_trip) = self.open_channel(place)?;
        self.measured(round_trip);
        let asked = Instant::now();
        let started = loop {
            match channel.exec(command) {
                Err(e) if is_eagain(&e) && asked.elapsed() < SLOW_OPEN => self.wait_a_step(&asking),
                result => break result.is_ok(),
            }
        };
        self.readers.wake_waiting(None);
        drop(asking);
        if !started {
            // Not a full login: a server may refuse a command and take a shell.
            return Err(if place.give_up(channel) {
                NotOpened::HungUp
            } else {
                NotOpened::Other
            });
        }
        place.has_shell.set(true);
        Ok((place, channel))
    }

    fn open_channel(&self, place: Place) -> Result<(Place, ssh2::Channel, Duration), NotOpened> {
        // An open given up half way: the next would take its channel. And where a
        // terminal is sending much, a turn may be long in coming.
        if place.is_lost() || send_blocked_on_socket(&self.session) {
            return Err(NotOpened::Other);
        }
        let asked = Instant::now();
        let asking = self.asking();
        loop {
            match self.ask_for_a_channel() {
                Err(e) if would_block(&e) && asked.elapsed() < SLOW_OPEN => {
                    self.wait_a_step(&asking)
                }
                Err(e) if would_block(&e) => {
                    place.lost();
                    Self::finish_asking(place);
                    return Err(NotOpened::Other);
                }
                Err(e) if is_channels_own(&e) => {
                    place.set_room(Room::Full);
                    return Err(NotOpened::Other);
                }
                Err(_) => {
                    place.lost();
                    return Err(NotOpened::HungUp);
                }
                Ok(channel) => return Ok((place, channel, asked.elapsed())),
            }
        }
    }

    /// See that an open nobody waits for any more is not left half sent.
    fn finish_asking(place: Place) {
        thread::spawn(move || {
            let login = Arc::clone(&place.login);
            place.begin_to_close();
            let asking = login.asking();
            let deadline = Instant::now() + CLOSE_TIMEOUT;
            while send_blocked_on_socket(&login.session)
                && !place.leave(true)
                && !(Instant::now() >= deadline && place.all_close())
            {
                match login.ask_for_a_channel() {
                    Err(e) if would_block(&e) => login.wait_a_step(&asking),
                    Err(_) => break,
                    Ok(channel) => {
                        place.close(channel, Unsent::default());
                        return;
                    }
                }
            }
        });
    }
}

/// Whether an error is about one channel, and the session goes on.
fn is_channels_own(e: &ssh2::Error) -> bool {
    use libssh2_sys::{
        LIBSSH2_ERROR_CHANNEL_CLOSED, LIBSSH2_ERROR_CHANNEL_EOF_SENT,
        LIBSSH2_ERROR_CHANNEL_FAILURE, LIBSSH2_ERROR_CHANNEL_REQUEST_DENIED,
    };
    matches!(
        e.code(),
        ssh2::ErrorCode::Session(
            LIBSSH2_ERROR_CHANNEL_CLOSED
                | LIBSSH2_ERROR_CHANNEL_EOF_SENT
                | LIBSSH2_ERROR_CHANNEL_FAILURE
                | LIBSSH2_ERROR_CHANNEL_REQUEST_DENIED
        )
    )
}

/// How far ahead the server may send for one terminal: what the link carries in a
/// round trip and a little more. All of it lies in the way of the other terminals'
/// echoes, so on a slow link the 2 MiB of a login of its own would hold a keystroke
/// up for seconds. Doubles while a windowful comes as fast as the round trip allows.
pub(super) struct Allowance {
    size: u32,
    got: u32,
    since: Instant,
    /// A growth half sent: libssh2 must be asked for the same again.
    owed: Option<u32>,
}

impl Allowance {
    pub(super) const SMALLEST: u32 = 64 * 1024;
    const LARGEST: u32 = 2 * 1024 * 1024;
    /// What a windowful may take beyond the round trip. About how much longer a
    /// keystroke takes beside a terminal that prints without end.
    const SLACK: Duration = Duration::from_millis(40);

    pub(super) fn new() -> Self {
        Self {
            size: Self::SMALLEST,
            got: 0,
            since: Instant::now(),
            owed: None,
        }
    }

    pub(super) fn is_owed(&self) -> bool {
        self.owed.is_some()
    }

    /// Count `bytes` read, and resize when a windowful has come.
    fn count(&mut self, bytes: usize, now: Instant, round_trip: Duration) {
        self.got = self.got.saturating_add(bytes as u32);
        if self.got < self.size {
            return;
        }
        let took = now.saturating_duration_since(self.since);
        if took < round_trip + Self::SLACK {
            self.size = (self.size * 2).min(Self::LARGEST);
        } else if took > round_trip + 2 * Self::SLACK {
            self.size = (self.size / 2).max(Self::SMALLEST);
        }
        (self.got, self.since) = (0, now);
    }

    /// `bytes` were read from `channel`: let the server send as much again.
    /// libssh2 keeps the window at its first size; this is for what is above.
    pub(super) fn received(
        &mut self,
        session: &Session,
        channel: &mut ssh2::Channel,
        bytes: usize,
        round_trip: Duration,
    ) {
        self.count(bytes, Instant::now(), round_trip);
        let open = channel.read_window().remaining;
        if self.size > Self::SMALLEST
            && open < self.size / 4 * 3
            && !send_blocked_on_socket(session)
        {
            self.owed = Some(self.size - open);
            self.settle(channel);
        }
    }

    /// Send what is owed. `false` while the socket has no room for it: nothing may
    /// be read from the channel until then.
    pub(super) fn settle(&mut self, channel: &mut ssh2::Channel) -> bool {
        if let Some(owed) = self.owed {
            if matches!(channel.adjust_receive_window(u64::from(owed), true), Err(e) if is_eagain(&e))
            {
                return false;
            }
            self.owed = None;
        }
        true
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_allowance_grows_with_the_link_and_not_past_it() {
        let round_trip = Duration::from_millis(50);
        // Bytes a second, and what the allowance settles on.
        for (speed, settles) in [
            (600_000, 64 * 1024),
            (2_400_000, 256 * 1024),
            (40_000_000, Allowance::LARGEST),
        ] {
            let mut allowance = Allowance::new();
            let mut now = Instant::now();
            for turn in 0..40 {
                // The first terminal's was measured too long, until another opened.
                let measured = if turn < 20 {
                    2 * round_trip
                } else {
                    round_trip
                };
                let window = allowance.size;
                let sending = Duration::from_secs_f64(f64::from(window) / f64::from(speed));
                now += sending.max(round_trip);
                allowance.count(window as usize, now, measured);
            }
            assert!(
                (settles / 2..=settles).contains(&allowance.size),
                "{speed} B/s: {}",
                allowance.size
            );
        }
    }

    #[test]
    fn a_paste_lets_those_who_wait_go_first() {
        let turns = Turns::default();
        let (paste, typing, other_paste) = (1, 2, 3);
        assert!(turns.may_begin(paste));
        assert_eq!(turns.held_up(typing, true), None);
        assert!(!turns.may_begin(paste));
        assert!(!turns.may_begin(other_paste));
        assert!(turns.may_begin(typing));
        // Through: those who waited go on in the order they came.
        assert_eq!(turns.held_up(typing, false), Some(paste));
        assert!(turns.may_begin(paste));
        assert!(!turns.may_begin(other_paste));
        // One that gives up in the middle is nobody's turn.
        assert_eq!(turns.held_up(other_paste, false), None);
        assert_eq!(turns.held_up(paste, false), None);
        assert!(turns.may_begin(other_paste));
    }

    #[test]
    fn a_failed_login_is_everybodys_unless_it_was_given_up() {
        let ended = |message: &str| {
            let attempt = Attempt::default();
            *lock(&attempt.ended) = Some(Err(message.to_string()));
            attempt.wait(None)
        };
        assert_eq!(
            ended("Password auth failed"),
            Err("Password auth failed".into())
        );
        assert_eq!(ended(auth_prompt::CANCELLED), Ok(()));
        assert_eq!(ended(ATTEMPT_CANCELLED), Ok(()));
        // And one that waits can itself be cancelled.
        let cancelled = AtomicBool::new(true);
        assert_eq!(
            Attempt::default().wait(Some(&cancelled)),
            Err(ATTEMPT_CANCELLED.to_string())
        );
    }
}
