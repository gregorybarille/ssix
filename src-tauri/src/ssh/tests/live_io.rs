//! A shell's I/O and a tunnel's against a real server, under load. Ignored by a
//! plain `cargo test`: see `remote_script::live` for how to run them. Each one
//! prints what it measured; `-- --nocapture` shows it. Not on Windows, whose
//! test container is about scripts.

use super::*;
use crate::ssh::remote_script::live::Target;
use crate::storage::test_support::with_isolated_data_dir;
use std::sync::mpsc::Receiver;
use std::sync::Mutex;

/// What a shell printed: all of it counted, the end of it kept.
#[derive(Default)]
struct Printed {
    total: AtomicUsize,
    tail: Mutex<Vec<u8>>,
    warnings: Mutex<Vec<String>>,
}

const TAIL_BYTES: usize = 256 * 1024;

/// Stands in for the terminal.
struct TestTerminal {
    printed: Arc<Printed>,
    handle: SessionHandle,
    /// Whether it keeps up, acknowledging everything at once.
    keeps_up: Arc<AtomicBool>,
}

impl ShellOutput for TestTerminal {
    fn output(&mut self, bytes: &[u8]) {
        // Every pass of the loop prints, mostly nothing, and an ack wakes it.
        if bytes.is_empty() {
            return;
        }
        self.printed.total.fetch_add(bytes.len(), Ordering::SeqCst);
        let mut tail = self.printed.tail.lock().unwrap();
        tail.extend_from_slice(bytes);
        let excess = tail.len().saturating_sub(TAIL_BYTES);
        tail.drain(..excess);
        if self.keeps_up.load(Ordering::SeqCst) {
            self.handle.ack_output(bytes.len() as u64);
        }
    }

    fn warn(&self, message: String) {
        self.printed.warnings.lock().unwrap().push(message);
    }
}

fn shell_through(relay: &Relay, target: &Target, keepalive_interval: u16) -> OpenShell {
    let opts = ShellOptions {
        keepalive_interval,
        ..ShellOptions::default()
    };
    open_shell_over_stream(relay.connect(), &target.endpoint, &opts).unwrap()
}

/// What the channel has now, after a short wait for more if that is nothing.
fn read_or_wait(channel: &mut ssh2::Channel, buf: &mut [u8], fd: wake::Fd) -> usize {
    match channel.read(buf) {
        Ok(n) => n,
        Err(e) if e.kind() == io::ErrorKind::WouldBlock => {
            wake::wait_readable(&[fd], Duration::from_millis(50));
            0
        }
        Err(e) => panic!("{e}"),
    }
}

/// [`run_io_loop`] on its own thread, as a shell worker runs it.
pub(super) struct LiveShell {
    pub(super) handle: SessionHandle,
    printed: Arc<Printed>,
    pub(super) keeps_up: Arc<AtomicBool>,
    pub(super) ended: Receiver<ShellEnd>,
    pub(super) fd: wake::Fd,
}

/// The terminal holds a handle too, so that alone would not end the worker.
impl Drop for LiveShell {
    fn drop(&mut self) {
        let _ = self.handle.send(SessionMsg::Disconnect);
    }
}

impl LiveShell {
    pub(super) fn start(shell: OpenShell) -> Self {
        let fd = wake::fd_of(&shell.session);
        let (handle, control) = control_channel().unwrap();
        let printed = Arc::new(Printed::default());
        let keeps_up = Arc::new(AtomicBool::new(true));
        let (ended_tx, ended) = mpsc::channel();
        let out = TestTerminal {
            printed: Arc::clone(&printed),
            handle: handle.clone(),
            keeps_up: Arc::clone(&keeps_up),
        };
        thread::spawn(move || {
            let mut io = ShellIo {
                out,
                control,
                pty_size: None,
            };
            let _ = ended_tx.send(run_io_loop(shell, &mut io));
        });
        Self {
            handle,
            printed,
            keeps_up,
            ended,
            fd,
        }
    }

    fn open(target: &Target, keepalive_interval: u16) -> Self {
        let opts = ShellOptions {
            keepalive_interval,
            ..ShellOptions::default()
        };
        Self::start(open_shell(&target.endpoint, &opts).unwrap())
    }

    pub(super) fn send(&self, bytes: &[u8]) {
        self.handle.send(SessionMsg::Write(bytes.to_vec())).unwrap();
    }

    pub(super) fn total(&self) -> usize {
        self.printed.total.load(Ordering::SeqCst)
    }

    pub(super) fn contains(&self, needle: &str) -> bool {
        let tail = self.printed.tail.lock().unwrap();
        String::from_utf8_lossy(&tail).contains(needle)
    }

    /// Fails at once if the shell ends first, saying why.
    pub(super) fn wait_for(&self, needle: &str, within: Duration) {
        let start = Instant::now();
        while !self.contains(needle) {
            match self.ended.try_recv() {
                Ok(ShellEnd::Dropped(reason)) => panic!(
                    "the session dropped after {:?} waiting for {needle:?}: {reason}",
                    start.elapsed()
                ),
                Ok(ShellEnd::Closed(_)) => panic!("the shell closed waiting for {needle:?}"),
                Err(_) => {}
            }
            assert!(
                start.elapsed() < within,
                "never saw {needle:?}; {} bytes printed, ending {:?}",
                self.total(),
                String::from_utf8_lossy(&self.printed.tail.lock().unwrap()),
            );
            thread::sleep(Duration::from_millis(20));
        }
    }

    pub(super) fn wait_for_prompt(&self) {
        self.send(b"echo ready$((6*7))\n");
        self.wait_for("ready42", Duration::from_secs(20));
    }
}

/// Lines of text, ending with an end of file for the program reading them.
pub(super) fn paste_of(bytes: usize) -> Vec<u8> {
    let line = b"0123456789012345678901234567890123456789012345678901234567890\n";
    let mut paste = line.repeat(bytes / line.len() + 1);
    paste.push(4);
    paste
}

/// Keep a socket's buffers small, as on a link slower than the machines at its
/// ends, so that a side that stops reading is felt by the other at once.
pub(super) fn shrink_buffers(socket: &impl std::os::fd::AsRawFd) {
    let size: libc::c_int = 16 * 1024;
    for option in [libc::SO_SNDBUF, libc::SO_RCVBUF] {
        // SAFETY: `size` outlives the call, and the length given is its size.
        let done = unsafe {
            libc::setsockopt(
                wake::fd_of(socket),
                libc::SOL_SOCKET,
                option,
                std::ptr::addr_of!(size).cast(),
                std::mem::size_of_val(&size) as libc::socklen_t,
            )
        };
        assert_eq!(done, 0, "{}", io::Error::last_os_error());
    }
}

/// CPU this process has used so far.
fn cpu_time() -> Duration {
    // SAFETY: `getrusage` fills in the zeroed struct it is given.
    let usage = unsafe {
        let mut usage: libc::rusage = std::mem::zeroed();
        libc::getrusage(libc::RUSAGE_SELF, &mut usage);
        usage
    };
    let of = |t: libc::timeval| {
        Duration::from_secs(t.tv_sec as u64) + Duration::from_micros(t.tv_usec as u64)
    };
    of(usage.ru_utime) + of(usage.ru_stime)
}

/// `what` must take under a fifth of one CPU over `over`.
pub(super) fn assert_idle(what: &str, over: Duration) {
    let before = cpu_time();
    thread::sleep(over);
    let used = cpu_time() - before;
    eprintln!("{what}: {used:?} of CPU in {over:?}");
    assert!(used < over / 5, "{what} used {used:?} of CPU in {over:?}");
}

/// A paste bigger than sshd's 2 MB window, under a program that reads none of
/// it for longer than writes used to be given. The channel's window shuts, and
/// waiting for it must cost nothing.
#[test]
#[ignore]
fn live_a_paste_above_the_window_waits_for_a_sleeping_program() {
    let target = Target::from_env();
    with_isolated_data_dir(|| {
        let shell = LiveShell::open(&target, 3);
        shell.wait_for_prompt();
        shell.send(b"sleep 14; stty -echo; cat >/dev/null; stty echo; echo done$((6*7))\n");
        thread::sleep(Duration::from_millis(500));
        let start = Instant::now();
        shell.send(&paste_of(3 * 1024 * 1024));
        thread::sleep(Duration::from_secs(2));
        assert_idle("waiting on a shut window", Duration::from_secs(8));
        shell.wait_for("done42", Duration::from_secs(60));
        eprintln!("the paste went through in {:?}", start.elapsed());
    });
}

/// A paste that comes back as output: reading must go on during it, or sshd's
/// output backs up, it stops reading, and neither side moves. The relay does what
/// sshd does, taking nothing from the client while its output is backed up, and
/// its small buffers leave no slack that hides the problem.
#[test]
#[ignore]
fn live_a_paste_echoed_back_above_the_window_does_not_deadlock() {
    let target = Target::from_env();
    with_isolated_data_dir(|| {
        let relay = Relay::start_with(&target.endpoint, shrink_buffers);
        let tcp = relay.connect();
        shrink_buffers(&tcp);
        let opts = ShellOptions {
            keepalive_interval: 5,
            ..ShellOptions::default()
        };
        let shell = LiveShell::start(open_shell_over_stream(tcp, &target.endpoint, &opts).unwrap());
        shell.wait_for_prompt();
        shell.send(b"cat; echo done$((6*7))\n");
        thread::sleep(Duration::from_millis(300));
        let size = 6 * 1024 * 1024;
        let start = Instant::now();
        shell.send(&paste_of(size));
        shell.wait_for("done42", Duration::from_secs(180));
        eprintln!(
            "{size} bytes pasted, {} printed, in {:?}",
            shell.total(),
            start.elapsed()
        );
        assert!(shell.total() > size, "the output went missing");
    });
}

/// `SSIX_SENT` is in the `AcceptEnv` of `docker/Dockerfile`; any other name is typed.
#[test]
#[ignore]
fn live_variables_are_sent_or_typed_before_the_login_command() {
    let target = Target::from_env();
    with_isolated_data_dir(|| {
        let var = |name: &str, value: &str| crate::models::EnvVar {
            name: name.into(),
            value: value.into(),
        };
        let long = "x".repeat(900);
        let opts = ShellOptions {
            env: vec![
                var("SSIX_SENT", "a 'b' $HOME"),
                var("SSIX_TYPED", "c 'd' $HOME \\ é"),
                var("SSIX_LONG", &long),
            ],
            startup_command: Some("echo \"[$SSIX_SENT|$SSIX_TYPED|${#SSIX_LONG}]\"".to_string()),
            ..ShellOptions::default()
        };
        let relay = Relay::start(&target.endpoint);
        let shell = open_shell_over_stream(relay.connect(), &target.endpoint, &opts).unwrap();
        let shell = LiveShell::start(shell);
        shell.wait_for(
            "[a 'b' $HOME|c 'd' $HOME \\ é|900]",
            Duration::from_secs(20),
        );
        let printed = shell.printed.tail.lock().unwrap();
        let printed = String::from_utf8_lossy(&printed);
        assert!(printed.contains("export SSIX_TYPED="), "{printed}");
        assert!(!printed.contains("export SSIX_SENT="), "{printed}");
    });
}

/// A slow link: the paste takes longer than writes used to be given, moving all
/// the while, and keepalives that starve must not count against the server.
#[test]
#[ignore]
fn live_a_slow_paste_outlasts_the_old_limit_and_the_watchdog() {
    let target = Target::from_env();
    with_isolated_data_dir(|| {
        let relay = Relay::start(&target.endpoint);
        let shell = LiveShell::start(shell_through(&relay, &target, 2));
        shell.wait_for_prompt();
        shell.send(b"stty -echo; cat >/dev/null; stty echo; echo done$((6*7))\n");
        thread::sleep(Duration::from_millis(300));
        relay.set_mode(RELAY_TRICKLE_UP);
        let start = Instant::now();
        shell.send(&paste_of(5 * 1024 * 1024 / 2));
        shell.wait_for("done42", Duration::from_secs(120));
        let took = start.elapsed();
        eprintln!("the slow paste took {took:?}");
        assert!(
            took > Duration::from_secs(11),
            "the link was not slow enough to prove anything: {took:?}"
        );
    });
}

/// A half-sent packet stops a read that needs a bigger window from reading at
/// all, which is why a blocked sender takes in what is on the socket itself.
#[test]
#[ignore]
fn live_take_in_reads_what_a_read_held_up_by_a_half_sent_packet_cannot() {
    let target = Target::from_env();
    with_isolated_data_dir(|| {
        let relay = Relay::start(&target.endpoint);
        let OpenShell {
            session,
            mut channel,
            ..
        } = shell_through(&relay, &target, 0);
        let fd = wake::fd_of(&session);
        wait_for_quiet(&mut channel, fd);

        // Read a flood until a read of `big` would want a bigger window: libssh2
        // asks when under 3/4 of the 2 MB window, plus what the read is for.
        write_all_nonblocking(&mut channel, b"yes\n", Some(fd)).unwrap();
        let mut buf = [0u8; 4096];
        let mut big = vec![0u8; 64 * 1024];
        let mut read = 0;
        let start = Instant::now();
        loop {
            let window = channel.read_window();
            if window.remaining + window.available < 3 * 512 * 1024 + 32 * 1024 {
                break;
            }
            assert!(
                start.elapsed() < Duration::from_secs(20),
                "no flood: {read}"
            );
            read += read_or_wait(&mut channel, &mut buf, fd);
        }

        // Half send a packet on a full socket. The relay takes nothing up.
        let filled = fill_session_socket(&relay, fd);
        assert_eq!(
            channel.write(b"\x03").unwrap_err().kind(),
            io::ErrorKind::WouldBlock
        );

        // More of the flood on the socket, which no read can reach.
        let before = channel.read_window().available;
        thread::sleep(Duration::from_millis(200));
        assert!(wake::is_readable(fd));
        assert_eq!(
            channel.read(&mut big).unwrap_err().kind(),
            io::ErrorKind::WouldBlock
        );
        assert!(wake::is_readable(fd), "the read read after all");
        assert_eq!(channel.read_window().available, before);

        take_in(&mut channel).unwrap();
        assert!(channel.read_window().available > before);
        relay.discard_up(filled);
        relay.set_mode(RELAY_FLOW);
    });
}

/// The shell's goodbye comes with the end of the connection, behind output the read
/// cannot get past: it asks for more window first, which a half-sent paste holds up.
#[test]
#[ignore]
fn live_a_goodbye_behind_a_half_sent_paste_counts_as_closed() {
    let target = Target::from_env();
    with_isolated_data_dir(|| {
        let relay = Relay::start(&target.endpoint);
        let shell = LiveShell::start(shell_through(&relay, &target, 0));
        shell.wait_for_prompt();
        // The first lot leaves the window just above where libssh2 asks for more, so
        // that the second, small enough to wait in the relay whole, takes it below.
        shell.send(
            b"stty -echo; head -c 430000 /dev/zero | tr '\\0' x; echo; echo mid$((6*7)); \
              sleep 2; head -c 100000 /dev/zero | tr '\\0' x; exit\n",
        );
        shell.wait_for("mid42", Duration::from_secs(10));
        fill_session_socket(&relay, shell.fd);
        relay.set_mode(RELAY_FROZEN);
        shell.send(&paste_of(256 * 1024));
        thread::sleep(Duration::from_secs(3));
        relay.set_mode(RELAY_LAST_WORDS);
        match shell.ended.recv_timeout(Duration::from_secs(20)) {
            Ok(ShellEnd::Closed(_)) => {}
            Ok(ShellEnd::Dropped(reason)) => panic!("counted as a lost connection: {reason}"),
            Err(_) => panic!("never ended; {} bytes printed", shell.total()),
        }
    });
}

/// With nothing moving at all, the keepalive watchdog is what ends the wait.
#[test]
#[ignore]
fn live_a_server_gone_silent_under_a_paste_is_judged_by_the_watchdog() {
    let target = Target::from_env();
    with_isolated_data_dir(|| {
        let relay = Relay::start(&target.endpoint);
        let shell = LiveShell::start(shell_through(&relay, &target, 2));
        shell.wait_for_prompt();
        relay.set_mode(RELAY_FROZEN);
        let start = Instant::now();
        shell.send(&paste_of(8 * 1024 * 1024));
        match shell.ended.recv_timeout(Duration::from_secs(30)) {
            Ok(ShellEnd::Dropped(reason)) => {
                eprintln!("dropped after {:?}: {reason}", start.elapsed());
                assert!(reason.contains("did not answer"), "{reason}");
            }
            Ok(ShellEnd::Closed(_)) => panic!("a frozen server reads as a closed shell"),
            Err(e) => panic!("the watchdog never ended it: {e}"),
        }
    });
}

/// Closing the pane does not wait for a paste nobody takes.
#[test]
#[ignore]
fn live_closing_a_session_does_not_wait_for_a_stuck_paste() {
    let target = Target::from_env();
    with_isolated_data_dir(|| {
        let shell = LiveShell::open(&target, 0);
        shell.wait_for_prompt();
        shell.send(b"sleep 60\n");
        thread::sleep(Duration::from_millis(300));
        shell.send(&paste_of(3 * 1024 * 1024));
        thread::sleep(Duration::from_secs(1));
        shell.handle.send(SessionMsg::Disconnect).unwrap();
        assert!(matches!(
            shell.ended.recv_timeout(CLOSE_TIMEOUT * 2),
            Ok(ShellEnd::Closed(_))
        ));
    });
}

/// Closing the pane while the socket is full: a close left half sent would keep
/// libssh2 from ever freeing the session (about 80 KB each), and it used to be
/// waited for 2 s first. The socket is shut instead, at once.
#[test]
#[ignore]
fn live_closing_a_session_on_a_full_socket_ends_it_at_once() {
    let target = Target::from_env();
    with_isolated_data_dir(|| {
        let relay = Relay::start(&target.endpoint);
        let shell = LiveShell::start(shell_through(&relay, &target, 0));
        shell.wait_for_prompt();
        fill_session_socket(&relay, shell.fd);
        let start = Instant::now();
        shell.handle.send(SessionMsg::Disconnect).unwrap();
        assert!(matches!(
            shell.ended.recv_timeout(CLOSE_TIMEOUT * 2),
            Ok(ShellEnd::Closed(_))
        ));
        assert!(
            start.elapsed() < CLOSE_TIMEOUT / 2,
            "waited {:?} for a close that could not go out",
            start.elapsed()
        );
        relay.set_mode(RELAY_CUT);
    });
}

/// Closing the pane after the network went silent: the socket still takes the
/// close, but no reply comes, and libssh2 then refuses to free the session
/// (about 80 KB a pane) unless the socket is shut.
#[test]
#[ignore]
fn live_closing_a_session_on_a_silent_network_frees_it() {
    let target = Target::from_env();
    with_isolated_data_dir(|| {
        let relay = Relay::start(&target.endpoint);
        let OpenShell {
            session,
            mut channel,
            ..
        } = shell_through(&relay, &target, 0);
        relay.set_mode(RELAY_FROZEN);
        close_shell(&mut channel, wake::fd_of(&session));
        drop(channel);
        // SAFETY: the channel is gone and `session` is forgotten right after,
        // so nothing uses the freed handle.
        let freed = unsafe { libssh2_sys::libssh2_session_free(&mut *session.raw()) };
        std::mem::forget(session);
        relay.set_mode(RELAY_CUT);
        assert_eq!(freed, 0, "libssh2 kept the session");
    });
}

/// Fill the session's socket behind libssh2's back, with bytes the relay is told
/// to drop so that the encrypted stream it carries stays intact. Returns how many
/// to give [`Relay::discard_up`].
fn fill_session_socket(relay: &Relay, fd: wake::Fd) -> usize {
    use std::mem::ManuallyDrop;
    use std::os::fd::FromRawFd;

    relay.set_mode(RELAY_HOLD_UP);
    thread::sleep(Duration::from_millis(100));
    // SAFETY: `fd` is the session's open socket. `ManuallyDrop` keeps this
    // temporary view of it from closing the socket.
    let socket = ManuallyDrop::new(unsafe { TcpStream::from_raw_fd(fd) });
    let mut filled = fill_socket(&socket, fd);
    assert!(!wake::is_writable(fd));
    // A socket that reports no room can still take a small packet, and an
    // acknowledgement on its way makes room after a write was refused.
    let mut refused_since = Instant::now();
    while refused_since.elapsed() < Duration::from_millis(200) {
        if (&*socket).write(&[0]).is_ok() {
            filled += 1;
            refused_since = Instant::now();
        } else {
            thread::sleep(Duration::from_millis(5));
        }
    }
    filled
}

/// A resize that does not fit on the socket has to go out later, or it jams the
/// session: libssh2 refuses every other packet until it has been retried.
#[test]
#[ignore]
fn live_a_resize_on_a_full_socket_goes_out_later_and_jams_nothing() {
    let target = Target::from_env();
    with_isolated_data_dir(|| {
        let relay = Relay::start(&target.endpoint);
        let shell = LiveShell::start(shell_through(&relay, &target, 0));
        shell.wait_for_prompt();

        let filled = fill_session_socket(&relay, shell.fd);
        shell
            .handle
            .send(SessionMsg::Resize {
                cols: 123,
                rows: 45,
            })
            .unwrap();
        thread::sleep(Duration::from_millis(300));
        relay.discard_up(filled);
        relay.set_mode(RELAY_FLOW);

        shell.send(b"stty size\n");
        shell.wait_for("45 123", Duration::from_secs(10));
        assert!(shell.printed.warnings.lock().unwrap().is_empty());
    });
}

/// A client leaving while the socket is full: the channel's EOF has to be retried
/// by the call that started it. libssh2 knows a half-sent packet by its address,
/// and the EOF's is on the stack.
#[test]
#[ignore]
fn live_a_tunnel_ending_on_a_full_socket_leaves_the_session_usable() {
    let target = Target::from_env();
    with_isolated_data_dir(|| {
        let relay = Relay::start(&target.endpoint);
        let OpenShell {
            session,
            mut channel,
            ..
        } = shell_through(&relay, &target, 0);
        session.set_blocking(true);
        let tunnel = session.channel_direct_tcpip("127.0.0.1", 22, None).unwrap();
        session.set_blocking(false);
        let fd = wake::fd_of(&session);
        wait_for_quiet(&mut channel, fd);

        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let client = TcpStream::connect(listener.local_addr().unwrap()).unwrap();
        let (far, _) = listener.accept().unwrap();
        let forwarder = {
            let session = session.clone();
            thread::spawn(move || {
                forward_bidi(
                    far,
                    tunnel,
                    &session,
                    &crate::ssh::SessionReaders::new(1),
                    &Traffic::default(),
                );
            })
        };

        // All of sshd's banner read, or closing would be a reset, not an EOF.
        let mut banner = [0u8; 64];
        let mut got = (&client).read(&mut banner).unwrap();
        while !banner[..got].contains(&b'\n') {
            got += (&client).read(&mut banner[got..]).unwrap();
        }

        let filled = fill_session_socket(&relay, fd);
        drop(client);
        thread::sleep(Duration::from_millis(300));
        relay.discard_up(filled);
        relay.set_mode(RELAY_FLOW);
        forwarder.join().unwrap();

        write_all_nonblocking(&mut channel, b"echo alive$((6*7))\n", Some(fd))
            .expect("the session is jammed");
        let mut printed = Vec::new();
        let mut buf = [0u8; 4096];
        let start = Instant::now();
        while !String::from_utf8_lossy(&printed).contains("alive42") {
            assert!(start.elapsed() < Duration::from_secs(10), "no answer");
            let n = read_or_wait(&mut channel, &mut buf, fd);
            printed.extend_from_slice(&buf[..n]);
        }
    });
}

/// A program on the server, for as long as this lives.
struct Service {
    _session: Session,
    _channel: ssh2::Channel,
}

/// Run `command`, which should listen on a port of the server's loopback.
fn run_service(target: &Target, command: &str) -> Service {
    let session = open_authenticated_session(&target.endpoint, 0, None).unwrap();
    let mut channel = session.channel_session().unwrap();
    channel.exec(command).unwrap();
    session.set_blocking(false);
    thread::sleep(Duration::from_millis(500));
    Service {
        _session: session,
        _channel: channel,
    }
}

fn free_service_port() -> u16 {
    static NEXT: AtomicUsize = AtomicUsize::new(0);
    31_000 + (std::process::id() % 1_000) as u16 + NEXT.fetch_add(1, Ordering::SeqCst) as u16
}

/// A tunnel to `port` on the server's loopback: the client's end and the thread
/// forwarding it.
fn open_tunnel(target: &Target, port: u16) -> (TcpStream, thread::JoinHandle<()>) {
    open_tunnel_beside(target, port, None)
}

/// [`open_tunnel`] with `neighbour` running on the same session, its output
/// read by nobody: packets that are not the tunnel's keep coming.
fn open_tunnel_beside(
    target: &Target,
    port: u16,
    neighbour: Option<&str>,
) -> (TcpStream, thread::JoinHandle<()>) {
    let session = open_authenticated_session(&target.endpoint, 0, None).unwrap();
    let channel = session
        .channel_direct_tcpip("127.0.0.1", port, None)
        .unwrap();
    let neighbour = neighbour.map(|command| {
        let mut channel = session.channel_session().unwrap();
        channel.exec(command).unwrap();
        channel
    });
    session.set_blocking(false);
    let (client, far) = crate::ssh::proxy::loopback_pair().unwrap();
    let forwarder = thread::spawn(move || {
        let _neighbour = neighbour;
        forward_bidi(
            far,
            channel,
            &session,
            &crate::ssh::SessionReaders::new(1),
            &Traffic::default(),
        );
    });
    (client, forwarder)
}

fn assert_ends(forwarder: thread::JoinHandle<()>) {
    let start = Instant::now();
    while !forwarder.is_finished() {
        assert!(
            start.elapsed() < Duration::from_secs(10),
            "the forwarder is still running"
        );
        thread::sleep(Duration::from_millis(20));
    }
    forwarder.join().unwrap();
}

/// A paused download: the client reads nothing for longer than a write used to be
/// given. Everything still has to arrive, and waiting has to cost nothing.
#[test]
#[ignore]
fn live_a_client_that_stops_reading_keeps_its_tunnel() {
    let target = Target::from_env();
    with_isolated_data_dir(|| {
        let port = free_service_port();
        let size = 30_000_000;
        let _service = run_service(
            &target,
            &format!("head -c {size} /dev/zero | nc -l -p {port}"),
        );
        let (mut client, forwarder) = open_tunnel(&target, port);
        client
            .set_read_timeout(Some(Duration::from_secs(10)))
            .unwrap();
        let mut buf = vec![0u8; 64 * 1024];
        client.read_exact(&mut buf).unwrap();

        thread::sleep(Duration::from_secs(3));
        assert_idle("a tunnel its client left unread", Duration::from_secs(10));

        let mut total = buf.len();
        while total < size {
            let n = client.read(&mut buf).unwrap();
            assert!(n > 0, "the tunnel closed after {total} bytes");
            total += n;
        }
        eprintln!("all {total} bytes arrived after the stall");

        drop(client);
        assert_ends(forwarder);
    });
}

/// The far end has sent everything and ended, and the client reads none of it
/// yet (a download piped into a pager). Other packets still come on the
/// session; waiting for the client has to cost nothing all the same.
#[test]
#[ignore]
fn live_a_tunnel_whose_far_end_is_done_waits_for_its_client_at_no_cost() {
    let target = Target::from_env();
    with_isolated_data_dir(|| {
        let port = free_service_port();
        // Under the channel's window, so the end arrives while data waits.
        let size = 1_500_000;
        let _service = run_service(
            &target,
            &format!("head -c {size} /dev/zero | nc -l -p {port}"),
        );
        let (mut client, forwarder) =
            open_tunnel_beside(&target, port, Some("while :; do echo x; sleep 0.1; done"));
        shrink_buffers(&client);

        thread::sleep(Duration::from_secs(3));
        assert_idle(
            "a tunnel whose far end is done and whose client reads nothing",
            Duration::from_secs(5),
        );

        client
            .set_read_timeout(Some(Duration::from_secs(10)))
            .unwrap();
        let mut all = Vec::new();
        client.read_to_end(&mut all).unwrap();
        assert_eq!(all.len(), size);
        assert_ends(forwarder);
    });
}

/// A client that reads nothing until it has written everything, to an echo: both
/// directions stall at once, and neither may stop the other for good.
#[test]
#[ignore]
fn live_a_full_duplex_peer_gets_everything_back_when_the_client_reads_late() {
    let target = Target::from_env();
    with_isolated_data_dir(|| {
        let port = free_service_port();
        let _service = run_service(&target, &format!("nc -l -p {port} -e /bin/cat"));
        let (mut client, forwarder) = open_tunnel(&target, port);
        let size = 8 * 1024 * 1024;
        let sent: Vec<u8> = (0..size).map(|i| (i % 251) as u8).collect();

        let writer = {
            let mut client = client.try_clone().unwrap();
            let sent = sent.clone();
            thread::spawn(move || client.write_all(&sent))
        };
        thread::sleep(Duration::from_secs(12));
        client
            .set_read_timeout(Some(Duration::from_secs(20)))
            .unwrap();
        let mut got = vec![0u8; size];
        client.read_exact(&mut got).unwrap();
        writer.join().unwrap().unwrap();
        assert!(got == sent, "the bytes came back changed");

        drop(client);
        assert_ends(forwarder);
    });
}

/// Nothing on the server reads: the channel's window shuts under the client's
/// bytes. That costs no CPU, and a client that aborts still ends the tunnel.
#[test]
#[ignore]
fn live_a_shut_window_costs_nothing_and_a_client_that_aborts_ends_it() {
    let target = Target::from_env();
    with_isolated_data_dir(|| {
        let port = free_service_port();
        let _service = run_service(&target, &format!("nc -l -p {port} | sleep 600"));
        let (client, forwarder) = open_tunnel(&target, port);
        client.set_nonblocking(true).unwrap();
        let chunk = vec![0u8; 64 * 1024];
        let mut moved = Instant::now();
        let mut written = 0;
        // Until the far side has stopped taking anything at all.
        while moved.elapsed() < Duration::from_secs(2) {
            match (&client).write(&chunk) {
                Ok(n) => {
                    written += n;
                    moved = Instant::now();
                }
                Err(e) if e.kind() == io::ErrorKind::WouldBlock => {
                    thread::sleep(Duration::from_millis(20));
                }
                Err(e) => panic!("the tunnel failed after {written} bytes: {e}"),
            }
        }
        eprintln!("the window shut after {written} bytes");

        assert_idle("a tunnel on a shut window", Duration::from_secs(12));
        assert!(!forwarder.is_finished(), "the tunnel gave up on its client");

        let linger = libc::linger {
            l_onoff: 1,
            l_linger: 0,
        };
        // SAFETY: `linger` outlives the call, and the length given is its size.
        let done = unsafe {
            libc::setsockopt(
                wake::fd_of(&client),
                libc::SOL_SOCKET,
                libc::SO_LINGER,
                std::ptr::addr_of!(linger).cast(),
                std::mem::size_of_val(&linger) as libc::socklen_t,
            )
        };
        assert_eq!(done, 0, "{}", io::Error::last_os_error());
        drop(client);
        assert_ends(forwarder);
    });
}

/// What `command` prints on the server, in a session of its own.
fn remote_output(target: &Target, command: &str) -> String {
    let session = open_authenticated_session(&target.endpoint, 0, None).unwrap();
    let mut channel = session.channel_session().unwrap();
    channel.exec(command).unwrap();
    let mut output = String::new();
    channel.read_to_string(&mut output).unwrap();
    output
}

/// A terminal that cannot keep up: reading stops at the limit and the server
/// feels it, at no CPU cost. Keepalives, input and a resize all still work, a
/// Ctrl+C stops the flood at once, and output resumes as the terminal catches up.
#[test]
#[ignore]
fn live_a_flood_pauses_at_the_limit_stays_controllable_and_resumes() {
    let target = Target::from_env();
    with_isolated_data_dir(|| {
        let shell = LiveShell::open(&target, 2);
        shell.wait_for_prompt();
        shell.keeps_up.store(false, Ordering::SeqCst);
        shell.send(b"yes ssixflood\n");

        let limit = OUTPUT_PAUSE_BYTES as usize;
        let start = Instant::now();
        while shell.total() < limit {
            assert!(
                start.elapsed() < Duration::from_secs(30),
                "no flood: {} bytes",
                shell.total()
            );
            thread::sleep(Duration::from_millis(20));
        }
        eprintln!("reached the limit in {:?}", start.elapsed());
        thread::sleep(Duration::from_millis(500));
        let held = shell.total();
        assert!(held < limit + OUTPUT_COALESCE_MAX, "read on to {held}");

        // Longer than the watchdog's 6 s: it must not take this for silence.
        assert_idle("a paused flood", Duration::from_secs(8));
        assert_eq!(shell.total(), held, "output went on while paused");
        assert!(shell.ended.try_recv().is_err(), "the session ended");

        // Part of the backlog taken: as much more comes through, and no more.
        shell.handle.ack_output(1024 * 1024);
        let start = Instant::now();
        while shell.total() < held + 1024 * 1024 {
            assert!(
                start.elapsed() < Duration::from_secs(5),
                "did not resume: {} bytes",
                shell.total()
            );
            thread::sleep(Duration::from_millis(20));
        }
        thread::sleep(Duration::from_millis(500));
        let held = shell.total();
        thread::sleep(Duration::from_secs(1));
        assert_eq!(shell.total(), held, "did not pause again");

        // Still paused: input and a resize go out, and Ctrl+C reaches the program.
        shell
            .handle
            .send(SessionMsg::Resize {
                cols: 123,
                rows: 45,
            })
            .unwrap();
        shell.send(b"\x03");
        let start = Instant::now();
        while !remote_output(&target, "pgrep -f '[s]sixflood' || true")
            .trim()
            .is_empty()
        {
            assert!(
                start.elapsed() < Duration::from_secs(10),
                "Ctrl+C did not stop the flood"
            );
            thread::sleep(Duration::from_millis(100));
        }
        eprintln!("Ctrl+C stopped the flood in {:?}", start.elapsed());
        assert_eq!(shell.total(), held, "output went on while paused");

        shell.send(b"stty size; echo done$((6*7))\n");
        shell.keeps_up.store(true, Ordering::SeqCst);
        shell.handle.ack_output(u64::MAX);
        shell.wait_for("done42", Duration::from_secs(20));
        assert!(shell.contains("45 123"));
    });
}

/// A shell that ends behind output the terminal has not caught up with. What
/// follows the server's EOF stays unread on the socket: waiting on that must
/// cost nothing, and the rest of the output still arrives before the close.
#[test]
#[ignore]
fn live_a_shell_that_ends_during_a_pause_waits_idle_and_closes_with_its_last_output() {
    shell_ends_during_a_pause(false);
}

/// A server that hangs up once the shell has ended, without waiting for the
/// client's close: keepalives and reads then fail while the terminal catches
/// up, and that is no lost connection to reconnect.
#[test]
#[ignore]
fn live_a_shell_that_ends_during_a_pause_on_a_server_that_hangs_up_closes_too() {
    shell_ends_during_a_pause(true);
}

fn shell_ends_during_a_pause(hang_up: bool) {
    let target = Target::from_env();
    with_isolated_data_dir(|| {
        let shell = LiveShell::open(&target, if hang_up { 2 } else { 0 });
        shell.wait_for_prompt();
        // The server process of this session, which sshd waits in for the close.
        shell.send(b"echo sshd$((0))=$PPID\n");
        shell.wait_for("sshd0=", Duration::from_secs(10));
        let server: u32 = {
            let tail = shell.printed.tail.lock().unwrap();
            let text = String::from_utf8_lossy(&tail);
            let after = &text[text.rfind("sshd0=").unwrap() + 6..];
            let digits: String = after.chars().take_while(char::is_ascii_digit).collect();
            digits.parse().unwrap()
        };
        shell.keeps_up.store(false, Ordering::SeqCst);
        // Past the limit by less than the SSH window, so the end of the output,
        // the EOF and the close all get here while reading is paused.
        let limit = OUTPUT_PAUSE_BYTES as usize;
        let bytes = limit + 256 * 1024;
        shell.send(format!("yes ssixline | head -c {bytes}; echo last$((6*7)); exit\n").as_bytes());
        let start = Instant::now();
        while shell.total() < limit {
            assert!(
                start.elapsed() < Duration::from_secs(30),
                "no output: {} bytes",
                shell.total()
            );
            thread::sleep(Duration::from_millis(20));
        }
        thread::sleep(Duration::from_secs(2));
        let held = shell.total();
        if hang_up {
            remote_output(&target, &format!("kill -9 {server}"));
        }

        assert_idle("a shell that ended during a pause", Duration::from_secs(5));
        assert_eq!(shell.total(), held, "output went on while paused");
        match shell.ended.try_recv() {
            Ok(ShellEnd::Dropped(reason)) => {
                panic!("dropped before its output was shown: {reason}")
            }
            Ok(ShellEnd::Closed(_)) => panic!("closed before its output was shown"),
            Err(_) => {}
        }

        shell.keeps_up.store(true, Ordering::SeqCst);
        shell.handle.ack_output(u64::MAX);
        match shell.ended.recv_timeout(Duration::from_secs(20)) {
            Ok(ShellEnd::Closed(_)) => {}
            Ok(ShellEnd::Dropped(reason)) => panic!("counted as a lost connection: {reason}"),
            Err(_) => panic!("never closed; {} bytes printed", shell.total()),
        }
        if hang_up {
            // libssh2 gives out nothing more once its socket has failed.
            return;
        }
        assert!(
            shell.total() > bytes,
            "only {} of {bytes} bytes",
            shell.total()
        );
        assert!(shell.contains("last42"), "the last line is missing");
    });
}

/// The status a shell exited with comes back with its end: it is what closes
/// the pane by itself, or keeps it, under "Close a terminal when its shell exits".
#[test]
#[ignore]
fn live_a_shell_that_exits_says_with_what_and_a_killed_one_does_not() {
    let target = Target::from_env();
    if target.windows() {
        return;
    }
    with_isolated_data_dir(|| {
        for (input, expected) in [
            ("exit\n", Some(0)),
            ("exit 3\n", Some(3)),
            ("kill -9 $$\n", None),
        ] {
            let shell = LiveShell::open(&target, 0);
            shell.wait_for_prompt();
            shell.send(input.as_bytes());
            match shell.ended.recv_timeout(Duration::from_secs(20)) {
                Ok(ShellEnd::Closed(status)) => assert_eq!(status, expected, "after {input:?}"),
                Ok(ShellEnd::Dropped(reason)) => {
                    panic!("{input:?} counted as a lost connection: {reason}")
                }
                Err(_) => panic!("{input:?} never closed the shell"),
            }
        }
    });
}

/// A connection that fails during a pause does not wait for the terminal.
#[test]
#[ignore]
fn live_a_connection_lost_during_a_pause_is_noticed() {
    let target = Target::from_env();
    with_isolated_data_dir(|| {
        let relay = Relay::start(&target.endpoint);
        let shell = LiveShell::start(shell_through(&relay, &target, 0));
        shell.wait_for_prompt();
        shell.keeps_up.store(false, Ordering::SeqCst);
        shell.send(b"yes\n");
        let start = Instant::now();
        while shell.total() < OUTPUT_PAUSE_BYTES as usize {
            assert!(start.elapsed() < Duration::from_secs(60), "no flood");
            thread::sleep(Duration::from_millis(20));
        }
        thread::sleep(Duration::from_secs(1));

        relay.set_mode(RELAY_CUT);
        let cut = Instant::now();
        match shell.ended.recv_timeout(Duration::from_secs(5)) {
            Ok(ShellEnd::Dropped(reason)) => {
                println!("dropped {:?} after the cut: {reason}", cut.elapsed())
            }
            Ok(ShellEnd::Closed(_)) => panic!("a lost connection counted as a closed shell"),
            Err(_) => panic!("not noticed within 5 s"),
        }
    });
}

/// A port left open would hand the tunnel to whichever local process got there
/// first, past the login to the jump host.
#[test]
#[ignore]
fn live_a_jump_tunnel_leaves_no_port_to_connect_to() {
    let target = Target::from_env();
    with_isolated_data_dir(|| {
        let stream = bridge_unless_cancelled(&target.endpoint, "127.0.0.1", 22, 0, None).unwrap();
        let far_end = stream.peer_addr().unwrap();
        assert!(
            TcpStream::connect(far_end).is_err(),
            "the tunnel's port still takes connections"
        );

        let opts = ShellOptions::default();
        let shell =
            LiveShell::start(open_shell_over_stream(stream, &target.endpoint, &opts).unwrap());
        shell.wait_for_prompt();
    });
}

/// Tunnels sharing a session sleep while idle, and still get what the server
/// sends at once, while another tunnel on the session keeps reading it.
#[test]
#[ignore]
fn live_idle_tunnels_on_a_busy_session_sleep_and_still_hear_at_once() {
    let target = Target::from_env();
    with_isolated_data_dir(|| {
        let busy_port = free_service_port();
        let push_port = free_service_port();
        let idle_port = free_service_port();
        let _busy = run_service(
            &target,
            &format!("head -c 200000000 /dev/zero | nc -l -p {busy_port}"),
        );
        let _push = run_service(
            &target,
            &format!(
                "printf '#!/bin/sh\\nwhile true; do sleep 1; echo push; done\\n' > /tmp/ssix-push-{push_port}; \
                 chmod +x /tmp/ssix-push-{push_port}; nc -l -p {push_port} -e /tmp/ssix-push-{push_port}"
            ),
        );
        let _idle = run_service(&target, &format!("nc -lk -p {idle_port} -e /bin/cat"));

        let session = open_authenticated_session(&target.endpoint, 0, None).unwrap();
        let readers = Arc::new(crate::ssh::SessionReaders::new(0));
        // Every channel opened before any forwarder runs: opening blocks the session.
        session.set_blocking(true);
        let ports: Vec<u16> = std::iter::repeat_n(idle_port, 8)
            .chain([busy_port, push_port])
            .collect();
        let channels: Vec<_> = ports
            .iter()
            .map(|&port| {
                session
                    .channel_direct_tcpip("127.0.0.1", port, None)
                    .unwrap()
            })
            .collect();
        session.set_blocking(false);
        let mut clients: Vec<TcpStream> = channels
            .into_iter()
            .map(|channel| {
                let (client, far) = crate::ssh::proxy::loopback_pair().unwrap();
                let (session, readers) = (session.clone(), readers.clone());
                thread::spawn(move || {
                    forward_bidi(far, channel, &session, &readers, &Traffic::default());
                });
                client
            })
            .collect();
        let push = clients.pop().unwrap();
        let mut busy = clients.pop().unwrap();
        let idle = clients;
        // The busy download runs on, reading the session for everyone.
        thread::spawn(move || {
            let mut buf = vec![0u8; 64 * 1024];
            while matches!(busy.read(&mut buf), Ok(n) if n > 0) {
                thread::sleep(Duration::from_millis(2));
            }
        });

        let waits_before = crate::ssh::TUNNEL_WAITS.load(Ordering::Relaxed);
        let mut arrivals = Vec::new();
        let mut reader = std::io::BufReader::new(&push);
        // The first line may have waited for the setup.
        for _ in 0..5 {
            let mut line = String::new();
            std::io::BufRead::read_line(&mut reader, &mut line).unwrap();
            assert_eq!(line, "push\n");
            arrivals.push(Instant::now());
        }
        let waits = crate::ssh::TUNNEL_WAITS.load(Ordering::Relaxed) - waits_before;

        // About a second apart: a wake lost would add up to 250 ms.
        for pair in arrivals[1..].windows(2) {
            let gap = pair[1] - pair[0];
            assert!(
                gap > Duration::from_millis(850) && gap < Duration::from_millis(1150),
                "{gap:?}"
            );
        }
        // Eight idle tunnels for about five seconds. Polling, they waited about
        // 3,000 times; asleep, about 130 (4 a second each, at most).
        assert!(waits < 500, "{waits} waits");
        drop(idle);
    });
}

/// With a round trip of 200 ms, one request after the other takes 1.6 s: the channel,
/// the terminal, five variables and the shell. The variables still wait for each other.
#[test]
#[ignore]
fn live_a_shell_does_not_wait_for_each_answer_on_a_far_link() {
    let target = Target::from_env();
    with_isolated_data_dir(|| {
        let addr = crate::commands::sftp::live_tests::far_link(Duration::from_millis(100));
        let stream = TcpStream::connect(addr).unwrap();
        let session =
            open_authenticated_session_over_stream(stream, &target.endpoint, 0, None).unwrap();
        let opts = ShellOptions {
            env: (0..5)
                .map(|i| crate::models::EnvVar {
                    name: format!("SSIX_FAR_{i}"),
                    value: "x".into(),
                })
                .collect(),
            ..ShellOptions::default()
        };
        let started = Instant::now();
        let shell = start_shell(session, &target.endpoint, &opts).unwrap();
        let took = started.elapsed();
        assert!(took < Duration::from_millis(1400), "took {took:?}");
        drop(shell);
    });
}
