//! Talking to a session's worker thread: its messages, handle and wake pipe.

use super::*;

pub enum SessionMsg {
    Write(Vec<u8>),
    Resize {
        cols: u32,
        rows: u32,
    },
    Disconnect,
    /// Retry a dropped shell now. Means nothing while the connection is up.
    Reconnect,
    /// Stop retrying a dropped shell. Means nothing while the connection is up.
    CancelReconnect,
}

/// Command-layer side of a session: queue a message and wake the worker.
/// Cloneable so the registry and the caller can both hold one.
#[derive(Clone)]
pub struct SessionHandle {
    pub(super) tx: Sender<SessionMsg>,
    pub(super) waker: Arc<wake::Waker>,
    pub(super) unacked_output: Arc<AtomicU64>,
    /// Where the output goes, once registered through a [`SessionContext`].
    pub(super) output: Option<SessionOutput>,
    /// The saved connection it was opened from, set with the output.
    pub(super) connection_id: String,
}

impl SessionHandle {
    pub(crate) fn with_output(self, output: SessionOutput, connection_id: &str) -> Self {
        Self {
            output: Some(output),
            connection_id: connection_id.to_string(),
            ..self
        }
    }

    /// The window the session belongs to: the one showing its output.
    pub fn window(&self) -> String {
        self.output
            .as_ref()
            .map_or_else(|| MAIN_WINDOW.to_string(), SessionOutput::window)
    }

    pub fn output(&self) -> Option<&SessionOutput> {
        self.output.as_ref()
    }

    pub fn send(&self, msg: SessionMsg) -> Result<(), String> {
        self.tx
            .send(msg)
            .map_err(|_| "Session is no longer running".to_string())?;
        self.waker.wake();
        Ok(())
    }

    /// The terminal has taken `bytes` of output. More than was sent only clears
    /// the count, at the cost of a pause that comes later.
    pub fn ack_output(&self, bytes: u64) {
        let _ = self
            .unacked_output
            .try_update(Ordering::SeqCst, Ordering::SeqCst, |unacked| {
                Some(unacked.saturating_sub(bytes))
            });
        self.waker.wake();
    }
}

/// Worker side of the control channel.
pub(crate) struct ControlRx {
    pub(crate) rx: Receiver<SessionMsg>,
    pub(crate) wake: wake::WakeReceiver,
    /// Output sent to the terminal and not acknowledged yet.
    pub(super) unacked_output: Arc<AtomicU64>,
}

pub(crate) fn control_channel() -> Result<(SessionHandle, ControlRx), String> {
    let (tx, rx) = mpsc::channel();
    let (waker, wake) = wake::pair().map_err(|e| format!("Failed to create wake pipe: {}", e))?;
    let unacked_output = Arc::new(AtomicU64::new(0));
    Ok((
        SessionHandle {
            tx,
            waker: Arc::new(waker),
            unacked_output: Arc::clone(&unacked_output),
            output: None,
            connection_id: String::new(),
        },
        ControlRx {
            rx,
            wake,
            unacked_output,
        },
    ))
}

/// Readiness waiting. A worker blocks in `poll(2)` (`WSAPoll` on Windows) on
/// the SSH socket and a wake pipe; the command layer writes a byte to the pipe
/// when it queues input. On Windows the pipe is a loopback UDP socket, since
/// `WSAPoll` takes only sockets.
#[cfg(unix)]
pub(crate) mod wake {
    use std::io::{self, Read, Write};
    use std::os::fd::{AsRawFd, RawFd};
    use std::os::unix::net::UnixStream;
    use std::time::Duration;

    pub type Fd = RawFd;

    pub struct Waker(UnixStream);
    pub struct WakeReceiver(UnixStream);

    pub fn pair() -> io::Result<(Waker, WakeReceiver)> {
        let (a, b) = UnixStream::pair()?;
        a.set_nonblocking(true)?;
        b.set_nonblocking(true)?;
        Ok((Waker(a), WakeReceiver(b)))
    }

    impl Waker {
        pub fn wake(&self) {
            // A full pipe already guarantees a wake-up; ignore WouldBlock.
            let _ = (&self.0).write(&[1u8]);
        }
    }

    impl WakeReceiver {
        pub fn fd(&self) -> Fd {
            self.0.as_raw_fd()
        }

        pub fn drain(&self) {
            let mut buf = [0u8; 64];
            while matches!((&self.0).read(&mut buf), Ok(n) if n > 0) {}
        }
    }

    pub fn fd_of<T: AsRawFd>(t: &T) -> Fd {
        t.as_raw_fd()
    }

    /// Block until one of `readable` can be read, one of `writable` can be
    /// written, or `timeout` elapses.
    pub fn wait_ready(readable: &[Fd], writable: &[Fd], timeout: Duration) {
        let polls_of = |fds: &[Fd], events| {
            fds.iter()
                .map(|&fd| libc::pollfd {
                    fd,
                    events,
                    revents: 0,
                })
                .collect::<Vec<_>>()
        };
        let mut polls = polls_of(readable, libc::POLLIN);
        polls.extend(polls_of(writable, libc::POLLOUT));
        let ms = timeout.as_millis().min(i32::MAX as u128) as libc::c_int;
        // SAFETY: `polls` is a valid, initialised array of `pollfd` that
        // outlives the call, and `len` matches its length.
        unsafe {
            libc::poll(polls.as_mut_ptr(), polls.len() as libc::nfds_t, ms);
        }
    }

    /// Block until one of `fds` is readable or `timeout` elapses.
    pub fn wait_readable(fds: &[Fd], timeout: Duration) {
        wait_ready(fds, &[], timeout);
    }

    /// Block until `fd` is writable or `timeout` elapses.
    pub fn wait_writable(fd: Fd, timeout: Duration) {
        wait_ready(&[], &[fd], timeout);
    }

    fn ready_now(fd: Fd, events: libc::c_short) -> bool {
        let mut polls = [libc::pollfd {
            fd,
            events,
            revents: 0,
        }];
        // SAFETY: `polls` is a valid, initialised one-element array of
        // `pollfd` that outlives the call.
        let ready = unsafe { libc::poll(polls.as_mut_ptr(), 1, 0) };
        ready > 0
    }

    /// Whether `fd` has something to read (or was closed), without waiting.
    pub fn is_readable(fd: Fd) -> bool {
        ready_now(fd, libc::POLLIN)
    }

    /// Whether a send on `fd` can go out now (or would fail), without waiting.
    pub fn is_writable(fd: Fd) -> bool {
        ready_now(fd, libc::POLLOUT)
    }

    /// Whether the other end of `fd` has stopped sending, or the connection is gone,
    /// whatever is still there to read.
    pub fn hung_up(fd: Fd) -> bool {
        // Linux says a stream's hang-up apart, and only when asked.
        #[cfg(any(target_os = "linux", target_os = "android"))]
        const STOPPED: libc::c_short = libc::POLLRDHUP;
        #[cfg(not(any(target_os = "linux", target_os = "android")))]
        const STOPPED: libc::c_short = 0;
        let mut polls = [libc::pollfd {
            fd,
            // A Mac says it only to one that asked what there is to read.
            events: libc::POLLIN | STOPPED,
            revents: 0,
        }];
        // SAFETY: `polls` is a valid, initialised one-element array of
        // `pollfd` that outlives the call.
        unsafe { libc::poll(polls.as_mut_ptr(), 1, 0) };
        polls[0].revents & (STOPPED | libc::POLLHUP | libc::POLLERR) != 0
    }

    /// How much may wait in the system to be sent on a session that terminals share:
    /// a keystroke waits behind it. What they send is typed or pasted, and needs no more.
    static SEND_QUEUE: libc::c_int = 64 * 1024;

    /// Keep what waits behind `fd` short. Where it cannot be set, all still works.
    pub fn keep_send_queue_short(fd: Fd) {
        // SAFETY: `SEND_QUEUE` outlives the call, and the length given is its size.
        unsafe {
            libc::setsockopt(
                fd,
                libc::SOL_SOCKET,
                libc::SO_SNDBUF,
                std::ptr::addr_of!(SEND_QUEUE).cast(),
                std::mem::size_of_val(&SEND_QUEUE) as libc::socklen_t,
            );
        }
    }

    /// End the connection behind `fd` both ways, keeping the descriptor open
    /// for whoever owns it.
    pub fn shutdown(fd: Fd) {
        // SAFETY: `shutdown` takes a descriptor by value and does not close it;
        // on one that is no longer a socket it only returns an error.
        unsafe {
            libc::shutdown(fd, libc::SHUT_RDWR);
        }
    }
}

#[cfg(windows)]
pub(crate) mod wake {
    use std::io;
    use std::net::UdpSocket;
    use std::os::windows::io::{AsRawSocket, RawSocket};
    use std::time::Duration;

    pub type Fd = RawSocket;

    /// One loopback UDP socket connected to itself: a datagram sent on it makes
    /// it readable, as a byte in the pipe does on Unix. `None` when it could not
    /// be made: a wait that holds it is then cut to 5 ms, as all waits were
    /// before, so a session still starts where loopback UDP is refused.
    pub struct Waker(pub(in crate::ssh) Option<UdpSocket>);
    pub struct WakeReceiver(pub(in crate::ssh) Option<UdpSocket>);

    /// `INVALID_SOCKET` in `winsock2.h`: what a missing wake socket stands as.
    const NO_SOCKET: Fd = !0;
    /// How often a wait without a wake socket looks again.
    const NO_WAKE_STEP: Duration = Duration::from_millis(5);

    fn udp_pair() -> io::Result<(UdpSocket, UdpSocket)> {
        let socket = UdpSocket::bind("127.0.0.1:0")?;
        socket.connect(socket.local_addr()?)?;
        socket.set_nonblocking(true)?;
        Ok((socket.try_clone()?, socket))
    }

    pub fn pair() -> io::Result<(Waker, WakeReceiver)> {
        Ok(match udp_pair() {
            Ok((send, receive)) => (Waker(Some(send)), WakeReceiver(Some(receive))),
            Err(_) => (Waker(None), WakeReceiver(None)),
        })
    }

    impl Waker {
        pub fn wake(&self) {
            // A full buffer already guarantees a wake-up; ignore WouldBlock.
            if let Some(socket) = &self.0 {
                let _ = socket.send(&[1u8]);
            }
        }
    }

    /// On Unix the closed pipe reads as readable, so a worker whose handles are
    /// all gone wakes and finds its queue disconnected. Same here.
    impl Drop for Waker {
        fn drop(&mut self) {
            self.wake();
        }
    }

    impl WakeReceiver {
        pub fn fd(&self) -> Fd {
            self.0
                .as_ref()
                .map_or(NO_SOCKET, |socket| socket.as_raw_socket())
        }

        pub fn drain(&self) {
            let mut buf = [0u8; 64];
            if let Some(socket) = &self.0 {
                while socket.recv(&mut buf).is_ok() {}
            }
        }
    }

    pub fn fd_of<T: AsRawSocket>(t: &T) -> Fd {
        t.as_raw_socket()
    }

    #[repr(C)]
    struct WsaPollFd {
        fd: usize,
        events: i16,
        revents: i16,
    }
    /// From `winsock2.h`. `WSAPoll` refuses `POLLPRI`, and reports the last
    /// three whether asked or not.
    const POLLRDNORM: i16 = 0x0100;
    const POLLWRNORM: i16 = 0x0010;
    const POLLERR: i16 = 0x0001;
    const POLLHUP: i16 = 0x0002;
    const POLLNVAL: i16 = 0x0004;
    #[link(name = "ws2_32")]
    extern "system" {
        fn WSAPoll(fds: *mut WsaPollFd, count: u32, timeout: i32) -> i32;
    }

    /// `WSAPoll` on the sockets: whether one is ready, `None` when it failed.
    ///
    /// A hang-up alone does not make a socket that is only waited on for
    /// writing ready. Winsock reports one when the peer has only stopped
    /// sending, which `poll(2)` does not for `POLLOUT`, and a loop with that
    /// socket's sending blocked would wake at once on every turn.
    fn poll(readable: &[Fd], writable: &[Fd], timeout: Duration) -> Option<bool> {
        let with = |events| {
            move |&fd: &Fd| WsaPollFd {
                fd: fd as usize,
                events,
                revents: 0,
            }
        };
        let mut polls: Vec<_> = readable
            .iter()
            .map(with(POLLRDNORM))
            .chain(writable.iter().map(with(POLLWRNORM)))
            .collect();
        let ms = timeout.as_millis().min(i32::MAX as u128) as i32;
        // SAFETY: `polls` is a valid, initialised array that outlives the
        // call, and the count matches its length.
        if unsafe { WSAPoll(polls.as_mut_ptr(), polls.len() as u32, ms) } < 0 {
            return None;
        }
        Some(polls.iter().any(|p| {
            let counts = p.events | POLLERR | POLLNVAL;
            let counts = if p.events == POLLRDNORM {
                counts | POLLHUP
            } else {
                counts
            };
            p.revents & counts != 0
        }))
    }

    /// Block until one of `readable` can be read, one of `writable` can be
    /// written, or `timeout` elapses.
    pub fn wait_ready(readable: &[Fd], writable: &[Fd], timeout: Duration) {
        let started = std::time::Instant::now();
        let no_wake = readable.contains(&NO_SOCKET);
        let readable: Vec<Fd> = readable
            .iter()
            .copied()
            .filter(|&fd| fd != NO_SOCKET)
            .collect();
        let timeout = if no_wake {
            timeout.min(NO_WAKE_STEP)
        } else {
            timeout
        };
        if readable.is_empty() && writable.is_empty() {
            // `WSAPoll` refuses an empty list; `poll(2)` sleeps.
            std::thread::sleep(timeout);
            return;
        }
        match poll(&readable, writable, timeout) {
            Some(true) => {}
            // Woken by a hang-up that does not count: sleep out what is left,
            // at most 5 ms, as every wait did before.
            Some(false) => {
                std::thread::sleep(timeout.saturating_sub(started.elapsed()).min(NO_WAKE_STEP))
            }
            // It fails at once (a socket closed under the wait, say): a short
            // sleep keeps a loop that calls it again from spinning.
            None => std::thread::sleep(timeout.min(NO_WAKE_STEP)),
        }
    }

    pub fn wait_readable(fds: &[Fd], timeout: Duration) {
        wait_ready(fds, &[], timeout);
    }

    pub fn wait_writable(fd: Fd, timeout: Duration) {
        wait_ready(&[], &[fd], timeout);
    }

    /// Whether `fd` has something to read (or was closed), without waiting
    /// or consuming it. libssh2 keeps its socket non-blocking.
    pub fn is_readable(fd: Fd) -> bool {
        use std::mem::ManuallyDrop;
        use std::net::TcpStream;
        use std::os::windows::io::FromRawSocket;
        // SAFETY: `fd` is the session's open socket. `ManuallyDrop` keeps
        // this temporary view of it from closing the socket.
        let stream = ManuallyDrop::new(unsafe { TcpStream::from_raw_socket(fd) });
        let mut byte = [0u8; 1];
        !matches!(stream.peek(&mut byte), Err(e) if e.kind() == io::ErrorKind::WouldBlock)
    }

    /// Whether a send on `fd` can go out now (or would fail), without waiting.
    pub fn is_writable(fd: Fd) -> bool {
        poll(&[], &[fd], Duration::ZERO) == Some(true)
    }

    /// Whether the other end of `fd` has stopped sending, or the connection is gone,
    /// whatever is still there to read.
    pub fn hung_up(fd: Fd) -> bool {
        let mut polls = [WsaPollFd {
            fd: fd as usize,
            events: POLLRDNORM,
            revents: 0,
        }];
        // SAFETY: `polls` is a valid, initialised one-element array that outlives the call.
        unsafe { WSAPoll(polls.as_mut_ptr(), 1, 0) };
        polls[0].revents & (POLLHUP | POLLERR) != 0
    }

    /// How much may wait in the system to be sent on a session that terminals share:
    /// a keystroke waits behind it. What they send is typed or pasted, and needs no more.
    static SEND_QUEUE: i32 = 64 * 1024;

    /// Keep what waits behind `fd` short. Where it cannot be set, all still works.
    pub fn keep_send_queue_short(fd: Fd) {
        /// From `winsock2.h`.
        const SOL_SOCKET: i32 = 0xffff;
        const SO_SNDBUF: i32 = 0x1001;
        #[link(name = "ws2_32")]
        extern "system" {
            fn setsockopt(
                socket: usize,
                level: i32,
                name: i32,
                value: *const i32,
                length: i32,
            ) -> i32;
        }
        // SAFETY: `SEND_QUEUE` outlives the call, and the length given is its size.
        unsafe {
            setsockopt(
                fd as usize,
                SOL_SOCKET,
                SO_SNDBUF,
                &SEND_QUEUE,
                std::mem::size_of_val(&SEND_QUEUE) as i32,
            );
        }
    }

    /// End the connection behind `fd` both ways, keeping the socket open for
    /// whoever owns it.
    pub fn shutdown(fd: Fd) {
        /// `SD_BOTH` in `winsock2.h`.
        const SD_BOTH: i32 = 2;
        #[link(name = "ws2_32")]
        extern "system" {
            fn shutdown(socket: usize, how: i32) -> i32;
        }
        // SAFETY: `shutdown` takes a socket handle by value and does not close
        // it; on a handle that is no longer a socket it only returns an error.
        unsafe {
            shutdown(fd as usize, SD_BOTH);
        }
    }
}
