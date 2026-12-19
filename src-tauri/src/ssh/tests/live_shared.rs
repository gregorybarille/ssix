//! Terminals on one login, against a real server. Ignored by a plain `cargo
//! test`: see `remote_script::live` for how to run them.

use super::live_io::{paste_of, shrink_buffers, LiveShell};
use super::*;
use crate::commands::sftp::live_tests::far_link_to;
use crate::ssh::remote_script::live::Target;
use crate::ssh::remote_script::{run_beside_terminals, ScriptResult};
use crate::storage::test_support::with_isolated_data_dir;
use std::sync::Mutex;

const SOON: Duration = Duration::from_secs(20);

/// A relay to the server that counts the connections made, one per login, and can
/// cut or hold them.
struct Gate {
    endpoint: Endpoint,
    made: Arc<AtomicUsize>,
    open: Arc<Mutex<Vec<TcpStream>>>,
    /// Nothing the client sends goes through.
    held: Arc<AtomicBool>,
    /// What the client sends goes through at about 200 KB a second.
    slow: Arc<AtomicBool>,
    /// What the server sends goes through at about 200 KB a second.
    slow_down: Arc<AtomicBool>,
    /// How much of what the client sent went through.
    passed: Arc<AtomicUsize>,
    /// The next thing the client sends ends the connection.
    armed: Arc<AtomicBool>,
}

impl Gate {
    fn to(server: &Endpoint) -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        // Before a connection is made: a window once offered is not taken back.
        shrink_buffers(&listener);
        let gate = Self {
            endpoint: Endpoint {
                host: "127.0.0.1".to_string(),
                port: listener.local_addr().unwrap().port(),
                ..server.clone()
            },
            made: Default::default(),
            open: Default::default(),
            held: Default::default(),
            slow: Default::default(),
            slow_down: Default::default(),
            passed: Default::default(),
            armed: Default::default(),
        };
        let (made, open) = (Arc::clone(&gate.made), Arc::clone(&gate.open));
        let (held, armed) = (Arc::clone(&gate.held), Arc::clone(&gate.armed));
        let slow = Arc::clone(&gate.slow);
        let slow_down = Arc::clone(&gate.slow_down);
        let passed = Arc::clone(&gate.passed);
        let server = server.addr();
        thread::spawn(move || {
            for client in listener.incoming().flatten() {
                made.fetch_add(1, Ordering::SeqCst);
                shrink_buffers(&client);
                let up = TcpStream::connect(&server).unwrap();
                let (mut from, mut to) = (up.try_clone().unwrap(), client.try_clone().unwrap());
                let slow_down = Arc::clone(&slow_down);
                thread::spawn(move || {
                    let mut buf = [0; 4096];
                    while let Ok(n @ 1..) = from.read(&mut buf) {
                        if slow_down.load(Ordering::SeqCst) {
                            thread::sleep(Duration::from_millis(20));
                        }
                        if to.write_all(&buf[..n]).is_err() {
                            break;
                        }
                    }
                    let _ = to.shutdown(Shutdown::Both);
                });
                let (mut from, mut to) = (client.try_clone().unwrap(), up);
                let (held, armed) = (Arc::clone(&held), Arc::clone(&armed));
                let slow = Arc::clone(&slow);
                let passed = Arc::clone(&passed);
                thread::spawn(move || {
                    let mut buf = [0; 4096];
                    while let Ok(n @ 1..) = from.read(&mut buf) {
                        while held.load(Ordering::SeqCst) {
                            thread::sleep(Duration::from_millis(5));
                        }
                        if slow.load(Ordering::SeqCst) {
                            thread::sleep(Duration::from_millis(20));
                        }
                        if armed.swap(false, Ordering::SeqCst) || to.write_all(&buf[..n]).is_err() {
                            break;
                        }
                        passed.fetch_add(n, Ordering::SeqCst);
                    }
                    let _ = to.shutdown(Shutdown::Both);
                });
                open.lock().unwrap().push(client);
            }
        });
        gate
    }

    fn logins(&self) -> usize {
        self.made.load(Ordering::SeqCst)
    }

    fn cut(&self) {
        for socket in self.open.lock().unwrap().drain(..) {
            let _ = socket.shutdown(Shutdown::Both);
        }
    }

    fn try_shell(&self, opts: &ShellOptions) -> Result<LiveShell, String> {
        open_shell(&self.endpoint, opts).map(LiveShell::start)
    }

    fn shell(&self) -> LiveShell {
        self.try_shell(&sharing()).unwrap()
    }

    /// Several terminals opened at the same moment.
    fn shells(&self, count: usize) -> Vec<LiveShell> {
        thread::scope(|scope| {
            let opening: Vec<_> = (0..count).map(|_| scope.spawn(|| self.shell())).collect();
            opening.into_iter().map(|t| t.join().unwrap()).collect()
        })
    }
}

fn sharing() -> ShellOptions {
    ShellOptions {
        share_login: true,
        keepalive_interval: 30,
        ..ShellOptions::default()
    }
}

/// The server's other port, where it renews its keys every megabyte.
fn renewing() -> String {
    std::env::var("SSIX_LIVE_RENEWS").expect(
        "SSIX_LIVE_RENEWS is not set: the host:port of a server that renews its keys every \
         megabyte, 127.0.0.1:2206 for `server-a`",
    )
}

/// The live server, reached at `addr`.
fn server_at(addr: &str) -> Endpoint {
    let (host, port) = addr.rsplit_once(':').unwrap();
    Endpoint {
        host: host.to_string(),
        port: port.parse().unwrap(),
        ..Target::from_env().endpoint
    }
}

fn live(test: impl FnOnce(Gate)) {
    let target = Target::from_env();
    with_isolated_data_dir(|| test(Gate::to(&target.endpoint)));
}

/// It runs commands, and its answer is the one of this moment.
fn answers(shell: &LiveShell, mark: u32) {
    shell.send(format!("echo mark$(({mark}+1))\n").as_bytes());
    shell.wait_for(&format!("mark{}", mark + 1), SOON);
}

fn exit_of(shell: &LiveShell) -> Option<i32> {
    match shell.ended.recv_timeout(SOON).expect("the shell ends") {
        ShellEnd::Closed(status) => status,
        ShellEnd::Dropped(reason) => panic!("dropped: {reason}"),
    }
}

#[test]
#[ignore]
fn live_terminals_opened_together_make_one_login_and_end_one_by_one() {
    live(|gate| {
        let shells = gate.shells(4);
        for (shell, mark) in shells.iter().zip(100..) {
            shell.wait_for_prompt();
            answers(shell, mark);
        }
        assert_eq!(gate.logins(), 1);

        // One ends by itself, one is closed, one is killed: the last one lives on.
        shells[0].send(b"exit 3\n");
        assert_eq!(exit_of(&shells[0]), Some(3));
        let _ = shells[1].handle.send(SessionMsg::Disconnect);
        exit_of(&shells[1]);
        shells[2].send(b"kill -9 $$\n");
        assert_eq!(exit_of(&shells[2]), None);
        answers(&shells[3], 200);
        let another = gate.shell();
        answers(&another, 300);
        assert_eq!(gate.logins(), 1);

        // With nobody left on it the login goes.
        for shell in [&another, &shells[3]] {
            shell.send(b"exit 4\n");
            assert_eq!(exit_of(shell), Some(4));
        }
        answers(&gate.shell(), 400);
        assert_eq!(gate.logins(), 2);
    });
}

#[test]
#[ignore]
fn live_terminals_closing_at_once_all_say_how_they_ended() {
    live(|gate| {
        for _ in 0..10 {
            let shells = gate.shells(3);
            for shell in &shells {
                shell.wait_for_prompt();
            }
            for shell in &shells {
                shell.send(b"exit 5\n");
            }
            for shell in &shells {
                assert_eq!(exit_of(shell), Some(5));
            }
        }
    });
}

#[test]
#[ignore]
fn live_a_login_is_shared_only_where_it_is_the_same_and_wanted() {
    live(|gate| {
        let first = gate.shell();
        let alone = ShellOptions {
            share_login: false,
            ..sharing()
        };
        let agent = ShellOptions {
            agent_forwarding: true,
            ..sharing()
        };
        let kept: Vec<_> = [alone, agent]
            .iter()
            .map(|opts| gate.try_shell(opts).unwrap())
            .collect();
        assert_eq!(gate.logins(), 3);
        // Nor with a wrong password: the server is asked, and says no.
        let mut wrong = gate.endpoint.clone();
        wrong.auth = AuthMethod::Password("wrong".to_string());
        assert!(open_shell(&wrong, &sharing()).is_err());
        assert_eq!(gate.logins(), 4);
        // What the terminal is for does not matter.
        let other = ShellOptions {
            startup_command: Some("echo started$((1+1))".to_string()),
            ..sharing()
        };
        let other = gate.try_shell(&other).unwrap();
        other.wait_for("started2", SOON);
        assert_eq!(gate.logins(), 4);
        for shell in kept.iter().chain([&first]) {
            answers(shell, 10);
        }
    });
}

#[test]
#[ignore]
fn live_a_refused_login_is_tried_once_for_those_waiting_for_it() {
    live(|mut gate| {
        gate.endpoint.auth = AuthMethod::Password("wrong".to_string());
        // Held, so that all are waiting by the time it is refused.
        gate.held.store(true, Ordering::SeqCst);
        thread::scope(|scope| {
            let opening: Vec<_> = (0..4)
                .map(|_| scope.spawn(|| open_shell(&gate.endpoint, &sharing()).map(|_| ())))
                .collect();
            thread::sleep(Duration::from_secs(1));
            gate.held.store(false, Ordering::SeqCst);
            for opened in opening {
                assert!(opened.join().unwrap().is_err());
            }
        });
        assert_eq!(gate.logins(), 1);
    });
}

#[test]
#[ignore]
fn live_a_lost_link_comes_back_as_one_login() {
    live(|gate| {
        let shells = gate.shells(3);
        for shell in &shells {
            shell.wait_for_prompt();
        }
        let start = Instant::now();
        gate.cut();
        for shell in &shells {
            let end = shell.ended.recv_timeout(SOON).unwrap();
            assert!(matches!(end, ShellEnd::Dropped(_)));
        }
        assert!(
            start.elapsed() < Duration::from_secs(2),
            "{:?}",
            start.elapsed()
        );
        for (shell, mark) in gate.shells(3).iter().zip(500..) {
            answers(shell, mark);
        }
        assert_eq!(gate.logins(), 2);
    });
}

/// libssh2 takes the answer to one channel's request for a failure of another's.
#[test]
#[ignore]
fn live_terminals_set_up_at_the_same_moment_do_not_mix_their_answers() {
    live(|gate| {
        let first = gate.shell();
        for _ in 0..20 {
            drop(gate.shells(7));
            // For the server to let go of them.
            thread::sleep(Duration::from_millis(200));
        }
        answers(&first, 990);
        assert_eq!(gate.logins(), 1);
    });
}

/// sshd takes 10 sessions on a connection unless told otherwise.
#[test]
#[ignore]
fn live_one_terminal_too_many_for_the_server_logs_in_anew() {
    live(|gate| {
        let mut shells = gate.shells(12);
        assert_eq!(gate.logins(), 2);
        for (shell, mark) in shells.iter().zip(600..) {
            answers(shell, mark);
        }
        // Room again on the first login, and some left on the second: each
        // closed and seen to end, so the server has let go of it.
        for shell in shells.drain(6..) {
            let _ = shell.handle.send(SessionMsg::Disconnect);
            exit_of(&shell);
        }
        shells.extend(gate.shells(3));
        for (shell, mark) in shells.iter().zip(700..) {
            answers(shell, mark);
        }
        assert_eq!(gate.logins(), 2);
    });
}

#[test]
#[ignore]
fn live_a_server_that_hangs_up_on_a_second_channel_is_not_asked_again() {
    live(|gate| {
        let first = gate.shell();
        first.wait_for_prompt();
        thread::sleep(Duration::from_millis(300));
        gate.armed.store(true, Ordering::SeqCst);
        let second = gate.shell();
        second.wait_for_prompt();
        assert!(matches!(
            first.ended.recv_timeout(SOON).unwrap(),
            ShellEnd::Dropped(_)
        ));
        // The first comes back, and leaves the second alone.
        let first = gate.shell();
        first.wait_for_prompt();
        answers(&second, 800);
        assert_eq!(gate.logins(), 3);
        // A login of its own has its whole window: nothing would make it grow.
        let alone = open_shell(&gate.endpoint, &sharing()).unwrap();
        assert_eq!(
            alone.channel.read_window().window_size_initial,
            libssh2_sys::LIBSSH2_CHANNEL_WINDOW_DEFAULT
        );
    });
}

/// Every key waits behind what the paste has put in the system's send queue, which
/// would take in megabytes, and for a gap in the paste, which on Linux came only at its
/// end. How long that takes is up to the relay, so it is the bytes that are counted.
#[test]
#[ignore]
fn live_typing_beside_a_paste_on_a_slow_link() {
    live(|gate| {
        let [pasting, typing] = &gate.shells(2)[..] else {
            unreachable!()
        };
        pasting.wait_for_prompt();
        typing.wait_for_prompt();
        pasting.send(b"stty -echo; cat >/dev/null; stty echo; echo done$((6*7))\n");
        thread::sleep(Duration::from_millis(300));
        gate.slow.store(true, Ordering::SeqCst);
        pasting.send(&paste_of(12 * 1024 * 1024));
        thread::sleep(Duration::from_secs(1));
        for mark in 0..4 {
            let before = gate.passed.load(Ordering::SeqCst);
            answers(typing, 940 + 2 * mark);
            let passed = gate.passed.load(Ordering::SeqCst) - before;
            // The send queue, and what the relay's own buffers hold: on a Mac, half a
            // megabyte whatever it is asked for.
            assert!(passed < 1024 * 1024, "{passed} bytes went first");
        }
        assert!(!pasting.contains("done42"), "the paste was over too soon");
        let mut queue: libc::c_int = 0;
        let mut size = std::mem::size_of_val(&queue) as libc::socklen_t;
        // SAFETY: both outlive the call, and `size` is that of `queue`.
        let asked = unsafe {
            libc::getsockopt(
                pasting.fd,
                libc::SOL_SOCKET,
                libc::SO_SNDBUF,
                std::ptr::addr_of_mut!(queue).cast(),
                &mut size,
            )
        };
        assert_eq!(asked, 0);
        // Linux gives twice what it was asked for.
        assert!(queue <= 128 * 1024, "{queue}");
        gate.slow.store(false, Ordering::SeqCst);
        pasting.wait_for("done42", 2 * SOON);
    });
}

/// It is found out while others wait for the login of one that opened with them.
#[test]
#[ignore]
fn live_a_terminal_that_waits_hears_that_the_server_takes_one_channel() {
    live(|gate| {
        gate.held.store(true, Ordering::SeqCst);
        thread::scope(|scope| {
            let opening: Vec<_> = (0..3).map(|_| scope.spawn(|| gate.shell())).collect();
            thread::sleep(Duration::from_millis(300));
            assert_eq!(gate.logins(), 1);
            let key = shared::LoginKey::new(None, &gate.endpoint, &sharing());
            shared::hangs_up_on_a_second_channel(key);
            gate.held.store(false, Ordering::SeqCst);
            for (mark, shell) in opening.into_iter().enumerate() {
                answers(&shell.join().unwrap(), 860 + 2 * mark as u32);
            }
        });
        assert_eq!(gate.logins(), 3);
    });
}

/// Each must not wait for the others to go first.
#[test]
#[ignore]
fn live_terminals_all_closed_on_a_dead_link_leave_nothing_behind() {
    live(|gate| {
        let shells = gate.shells(3);
        for shell in &shells {
            shell.wait_for_prompt();
            shell.send(b"stty -echo; cat >/dev/null\n");
        }
        thread::sleep(Duration::from_millis(500));
        gate.held.store(true, Ordering::SeqCst);
        for shell in &shells {
            shell.send(&paste_of(1024 * 1024));
        }
        thread::sleep(Duration::from_millis(500));
        assert_eq!(shared::open_logins(), 1);
        for shell in &shells {
            let _ = shell.handle.send(SessionMsg::Disconnect);
        }
        let start = Instant::now();
        while shared::open_logins() > 0 {
            assert!(start.elapsed() < SOON, "still open");
            thread::sleep(Duration::from_millis(50));
        }
    });
}

/// The same with one terminal that has its login for itself.
#[test]
#[ignore]
fn live_a_server_that_renews_its_keys_keeps_a_terminal_that_prints_and_pastes() {
    let server = server_at(&far_link_to(renewing(), Duration::from_millis(5)));
    with_isolated_data_dir(|| {
        let gate = Gate::to(&server);
        let shell = gate.try_shell(&ShellOptions::default()).unwrap();
        shell.wait_for_prompt();
        shell.send(
            b"stty -echo; head -c 30000000 /dev/zero | tr '\\0' x & cat >/dev/null; wait; stty echo; echo; echo done$((6*7))\n",
        );
        thread::sleep(Duration::from_millis(300));
        shell.send(&paste_of(9 * 1024 * 1024));
        shell.wait_for("done42", 6 * SOON);
    });
}

/// Cut the link with a packet of a paste half sent. `renewed`: on a server that asks
/// for new keys meanwhile, which takes a megabyte of output. `shut`: beside a terminal
/// whose program reads nothing of what was pasted into it. `closed`: the one that
/// pastes is being closed by then.
fn cut_half_sent(gate: Gate, renewed: bool, shut: bool, closed: bool) {
    let shells = gate.shells(4);
    for shell in &shells {
        shell.wait_for_prompt();
    }
    let [pasting, printing, also_printing, other] = &shells[..] else {
        unreachable!()
    };
    if shut {
        other.send(b"stty raw -echo; sleep 1000\n");
        thread::sleep(Duration::from_millis(500));
        other.send(&paste_of(5 * 1024 * 1024));
        thread::sleep(Duration::from_secs(4));
    }
    if renewed {
        // Nearly a megabyte now, and the rest once the paste is stopped half sent.
        printing.send(b"head -c 900000 /dev/zero | tr '\\0' x; echo done$((6*7))\n");
        printing.wait_for("done42", SOON);
    }
    for shell in [printing, also_printing] {
        shell.send(b"sleep 2; head -c 90000 /dev/zero | tr '\\0' x\n");
    }
    pasting.send(b"stty -echo; cat >/dev/null\n");
    thread::sleep(Duration::from_millis(500));
    gate.held.store(true, Ordering::SeqCst);
    pasting.send(&paste_of(4 * 1024 * 1024));
    thread::sleep(Duration::from_secs(3));
    if closed {
        let _ = pasting.handle.send(SessionMsg::Disconnect);
        thread::sleep(Duration::from_secs(1));
    }
    gate.cut();
    // The relay lets go of its end: held, it would look alive on Linux.
    gate.held.store(false, Ordering::SeqCst);
    let ended = shells
        .iter()
        .map(|shell| shell.ended.recv_timeout(SOON).is_ok());
    assert_eq!(ended.collect::<Vec<_>>(), [true; 4]);
}

#[test]
#[ignore]
fn live_a_link_cut_while_keys_are_renewed_ends_every_terminal() {
    for closed in [false, true] {
        with_isolated_data_dir(|| {
            cut_half_sent(Gate::to(&server_at(&renewing())), true, false, closed);
        });
    }
}

#[test]
#[ignore]
fn live_a_link_cut_beside_a_program_that_reads_nothing_ends_every_terminal() {
    live(|gate| cut_half_sent(gate, false, true, false));
}

/// The one that opens leaves last, and so does the one that closes.
#[test]
#[ignore]
fn live_an_opening_given_up_on_a_dead_link_leaves_nothing_behind() {
    live(|gate| {
        let open = gate.shell();
        open.wait_for_prompt();
        open.send(b"stty -echo; cat >/dev/null\n");
        thread::sleep(Duration::from_millis(500));
        gate.held.store(true, Ordering::SeqCst);
        thread::scope(|scope| {
            // It gives up on this login, and then logs in, which is held as well.
            scope.spawn(|| drop(gate.try_shell(&sharing())));
            thread::sleep(Duration::from_secs(1));
            open.send(&paste_of(1024 * 1024));
            thread::sleep(Duration::from_secs(4));
            let _ = open.handle.send(SessionMsg::Disconnect);
            let start = Instant::now();
            while shared::open_logins() > 0 && start.elapsed() < SOON {
                thread::sleep(Duration::from_millis(50));
            }
            let left = shared::open_logins();
            gate.cut();
            assert_eq!(left, 0);
        });
    });
}

/// libssh2 wrote to address zero here: see `vendor/libssh2-sys/README.md`. Only a
/// server with a low `RekeyLimit` renews its keys in so little data.
#[test]
#[ignore]
fn live_a_server_that_renews_its_keys_keeps_every_terminal() {
    // With some delay on the way, the next packet is often only half there.
    let server = server_at(&far_link_to(renewing(), Duration::from_millis(5)));
    with_isolated_data_dir(|| {
        let gate = Gate::to(&server);
        let shells = gate.shells(4);
        for shell in &shells {
            shell.wait_for_prompt();
        }
        let [printing, also_printing, pasting, typing] = &shells[..] else {
            unreachable!()
        };
        for shell in [printing, also_printing] {
            shell.send(b"head -c 30000000 /dev/zero | tr '\\0' x; echo; echo done$((6*7))\n");
        }
        pasting.send(b"stty -echo; cat >/dev/null; stty echo; echo done$((6*7))\n");
        thread::sleep(Duration::from_millis(300));
        pasting.send(&paste_of(9 * 1024 * 1024));
        for mark in 0..20 {
            answers(typing, 2000 + 2 * mark);
        }
        for shell in [printing, also_printing, pasting] {
            shell.wait_for("done42", 6 * SOON);
        }
        assert_eq!(gate.logins(), 1);
    });
}

/// A neighbour prints without end, or has stopped drawing.
#[test]
#[ignore]
fn live_typing_beside_a_flood_or_a_stalled_terminal() {
    live(|gate| {
        let [flood, typing] = &gate.shells(2)[..] else {
            unreachable!()
        };
        flood.wait_for_prompt();
        typing.wait_for_prompt();
        flood.send(b"yes 0123456789012345678901234567890123456789\n");
        for mark in 900..920 {
            let start = Instant::now();
            answers(typing, mark);
            assert!(
                start.elapsed() < Duration::from_secs(1),
                "{:?}",
                start.elapsed()
            );
        }
        flood.keeps_up.store(false, Ordering::SeqCst);
        thread::sleep(Duration::from_secs(1));
        let stalled = flood.total();
        answers(typing, 930);
        assert_eq!(flood.total(), stalled);
        // Closed as it is, with output of its own on the way.
        let _ = flood.handle.send(SessionMsg::Disconnect);
        exit_of(flood);
        answers(typing, 940);
        assert_eq!(gate.logins(), 1);
    });
}

/// libssh2 holds back every packet while one is half sent. A terminal that goes
/// with one of its own in that state would silence the others for good.
#[test]
#[ignore]
fn live_a_terminal_closed_in_the_middle_of_a_paste_leaves_the_others_working() {
    live(|gate| {
        for held_for in [Duration::ZERO, CLOSE_TIMEOUT * 2] {
            let [pasting, typing] = &gate.shells(2)[..] else {
                unreachable!()
            };
            pasting.wait_for_prompt();
            typing.wait_for_prompt();
            pasting.send(b"stty -echo; cat >/dev/null\n");
            thread::sleep(Duration::from_millis(500));
            gate.held.store(true, Ordering::SeqCst);
            // Below the window, so that it is the socket that fills up.
            pasting.send(&paste_of(1024 * 1024));
            thread::sleep(Duration::from_millis(500));
            let _ = pasting.handle.send(SessionMsg::Disconnect);
            thread::sleep(held_for);
            gate.held.store(false, Ordering::SeqCst);
            exit_of(pasting);
            answers(typing, 950);
        }
        // The second pair may come while the first one's login is still closing.
        assert!(gate.logins() <= 2);
    });
}

/// A half-sent end of input holds every channel up: the close of a channel must be
/// tried again until it goes, however long that takes.
#[test]
#[ignore]
fn live_terminals_closed_on_a_full_link_leave_the_others_working() {
    live(|gate| {
        for mark in 970..976 {
            let shells = gate.shells(6);
            for shell in &shells {
                shell.wait_for_prompt();
            }
            shells[0].send(b"stty -echo; cat >/dev/null\n");
            thread::sleep(Duration::from_millis(500));
            gate.slow.store(true, Ordering::SeqCst);
            shells[0].send(&paste_of(1200 * 1024));
            for shell in &shells[2..] {
                thread::sleep(Duration::from_millis(130));
                let _ = shell.handle.send(SessionMsg::Disconnect);
            }
            for shell in &shells[2..] {
                exit_of(shell);
            }
            gate.slow.store(false, Ordering::SeqCst);
            answers(&shells[1], mark);
        }
    });
}

/// An idle login costs nothing, however many terminals are on it.
#[test]
#[ignore]
fn live_idle_terminals_on_one_login_cost_nothing() {
    live(|gate| {
        let shells = gate.shells(8);
        for shell in &shells {
            shell.wait_for_prompt();
        }
        super::live_io::assert_idle("8 terminals on a login", Duration::from_secs(5));
        for (shell, mark) in shells.iter().zip(960..) {
            let start = Instant::now();
            answers(shell, mark);
            assert!(
                start.elapsed() < Duration::from_millis(500),
                "{:?}",
                start.elapsed()
            );
        }
    });
}

/// Run `body` beside the terminals behind `gate`, if a login is open there.
fn run_beside(
    gate: &Gate,
    body: &str,
    cancelled: &dyn Fn() -> bool,
    own_login: &dyn Fn() -> Option<Session>,
) -> Option<Result<ScriptResult, String>> {
    let platform = crate::models::ScriptPlatform::Posix;
    run_beside_terminals(
        None,
        &gate.endpoint,
        &sharing(),
        platform,
        platform.default_interpreter(),
        &[],
        body,
        Duration::from_secs(60),
        cancelled,
        own_login,
    )
}

fn wait_for_no_login() {
    let start = Instant::now();
    while shared::open_logins() > 0 {
        assert!(start.elapsed() < SOON, "a login is left");
        thread::sleep(Duration::from_millis(20));
    }
}

/// A run that prints much does not hold up the terminal whose login it uses.
#[test]
#[ignore]
fn live_typing_beside_a_run_that_prints() {
    live(|gate| {
        let typing = gate.shell();
        typing.wait_for_prompt();
        thread::scope(|scope| {
            let running = scope.spawn(|| {
                let body = "head -c 900000 /dev/zero | tr '\\0' x\n";
                run_beside(&gate, body, &|| false, &|| None)
            });
            for mark in 0..4 {
                let start = Instant::now();
                answers(&typing, 970 + 2 * mark);
                assert!(
                    start.elapsed() < Duration::from_secs(2),
                    "{:?}",
                    start.elapsed()
                );
            }
            let ran = running.join().unwrap().expect("a login was open").unwrap();
            assert_eq!(ran.stdout.len(), 900_000);
            assert_eq!(ran.exit_code, Some(0));
        });
        assert_eq!(gate.logins(), 1);
    });
}

/// The login stays for the run, and goes with it.
#[test]
#[ignore]
fn live_a_terminal_closed_during_a_run_leaves_it_running() {
    live(|gate| {
        let shell = gate.shell();
        shell.wait_for_prompt();
        thread::scope(|scope| {
            let body = "sleep 2\necho done\nexit 6\n";
            let running = scope.spawn(|| run_beside(&gate, body, &|| false, &|| None));
            thread::sleep(Duration::from_millis(700));
            shell.handle.send(SessionMsg::Disconnect).unwrap();
            assert!(matches!(
                shell.ended.recv_timeout(SOON),
                Ok(ShellEnd::Closed(_))
            ));
            let ran = running.join().unwrap().expect("a login was open").unwrap();
            assert_eq!((ran.stdout.as_str(), ran.exit_code), ("done\n", Some(6)));
        });
        assert_eq!(gate.logins(), 1);
        wait_for_no_login();
    });
}

/// A lost link ends the run at once, with the terminal.
#[test]
#[ignore]
fn live_a_link_cut_during_a_run_ends_it() {
    live(|gate| {
        let shell = gate.shell();
        shell.wait_for_prompt();
        thread::scope(|scope| {
            let running = scope.spawn(|| run_beside(&gate, "sleep 30\n", &|| false, &|| None));
            thread::sleep(Duration::from_millis(700));
            let start = Instant::now();
            gate.cut();
            let ran = running.join().unwrap().expect("a login was open");
            assert!(ran.is_err(), "{ran:?}");
            assert!(
                start.elapsed() < Duration::from_secs(3),
                "{:?}",
                start.elapsed()
            );
        });
        assert!(matches!(
            shell.ended.recv_timeout(SOON),
            Ok(ShellEnd::Dropped(_))
        ));
        wait_for_no_login();
    });
}

/// 2 MB of a script that does nothing, to keep its input on its way on a slow link.
fn long_script(before: &str, after: &str) -> String {
    format!(
        "{before}{}{after}",
        format!("#{}\n", "x".repeat(99)).repeat(20_000)
    )
}

/// A script that ends before it read all its input, with a packet of it half sent:
/// that packet goes out whole before the channel is let go, or no terminal could
/// send again.
#[test]
#[ignore]
fn live_a_script_that_ends_before_its_input_keeps_the_login() {
    live(|gate| {
        let typing = gate.shell();
        typing.wait_for_prompt();
        gate.slow.store(true, Ordering::SeqCst);
        let ran = run_beside(
            &gate,
            &long_script("sleep 2\nexit 3\n", ""),
            &|| false,
            &|| None,
        );
        gate.slow.store(false, Ordering::SeqCst);
        answers(&typing, 980);
        let ran = ran.expect("a login was open").expect("it ran");
        assert_eq!(ran.exit_code, Some(3), "{ran:?}");
    });
}

/// A stop while the script's input is on its way waits for the packet of it that
/// may be half sent, and leaves the terminals' login working.
#[test]
#[ignore]
fn live_a_cancel_while_the_input_goes_keeps_the_login() {
    live(|gate| {
        let typing = gate.shell();
        typing.wait_for_prompt();
        gate.slow.store(true, Ordering::SeqCst);
        let start = Instant::now();
        let cancelled = || start.elapsed() > Duration::from_millis(1500);
        let body = long_script("echo started\n", "sleep 30\n");
        let ran = run_beside(&gate, &body, &cancelled, &|| None);
        gate.slow.store(false, Ordering::SeqCst);
        answers(&typing, 980);
        let ran = ran.expect("a login was open").expect("it ran");
        assert!(ran.cancelled, "{ran:?}");
    });
}

/// A stop takes one more channel. Where the server has none left, it goes by a
/// login of its own, and still ends the script.
#[test]
#[ignore]
fn live_a_stop_on_a_login_with_no_channel_left_takes_its_own() {
    live(|gate| {
        // OpenSSH gives a login 10: nine terminals and the run.
        let shells = gate.shells(9);
        for shell in &shells {
            shell.wait_for_prompt();
        }
        let start = Instant::now();
        let own_logins = AtomicUsize::new(0);
        let ran = run_beside(
            &gate,
            "echo started\nsleep 32\n",
            &|| start.elapsed() > Duration::from_secs(2),
            &|| {
                own_logins.fetch_add(1, Ordering::SeqCst);
                crate::ssh::open_authenticated_session(&gate.endpoint, 0, None).ok()
            },
        );
        let ran = ran.expect("a login was open").unwrap();
        assert!(ran.cancelled, "{ran:?}");
        assert_eq!(own_logins.load(Ordering::SeqCst), 1);
        assert_eq!(gate.logins(), 2);
        // sshd frees the closed channel on its next pass: an open in the same read is refused.
        answers(&shells[0], 989);
        let check = "ps | grep -q '[s]leep 32' && exit 1\nexit 0\n";
        let check = run_beside(&gate, check, &|| false, &|| None);
        assert_eq!(check.expect("room again").unwrap().exit_code, Some(0));
        answers(&shells[0], 990);
    });
}

/// libssh2 sent the first amount and counted the second: see
/// `vendor/libssh2-sys/README.md`.
#[test]
#[ignore]
fn live_what_the_server_may_send_is_counted_as_it_was_told() {
    live(|gate| {
        let mut shell = open_shell(&gate.endpoint, &sharing()).unwrap();
        // So that it is the socket that is full, not what the server lets one send.
        wake::keep_send_queue_short(wake::fd_of(&shell.session));
        let channel = &mut shell.channel;
        let before = channel.read_window().remaining;
        gate.held.store(true, Ordering::SeqCst);
        let data = vec![b' '; 4096];
        while channel.write(&data).is_ok() {}
        assert!(is_eagain(
            &channel.adjust_receive_window(10_000, true).unwrap_err()
        ));
        gate.held.store(false, Ordering::SeqCst);
        let start = Instant::now();
        while channel.write(&data).is_err() {
            assert!(start.elapsed() < SOON);
            thread::sleep(Duration::from_millis(5));
        }
        while let Err(e) = channel.adjust_receive_window(50_000, true) {
            assert!(is_eagain(&e) && start.elapsed() < SOON, "{e}");
            thread::sleep(Duration::from_millis(5));
        }
        assert_eq!(channel.read_window().remaining, before + 10_000);
    });
}

/// The target was never reached: no terminal is to blame it, also not one that only
/// waited for the login.
#[test]
fn a_jump_host_that_fails_is_named_to_every_terminal() {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port();
    let (made, count) = (Arc::new(AtomicUsize::new(0)), 3);
    let seen = Arc::clone(&made);
    thread::spawn(move || {
        for client in listener.incoming().flatten() {
            seen.fetch_add(1, Ordering::SeqCst);
            thread::sleep(Duration::from_millis(500));
            drop(client);
        }
    });
    let host = |port| Endpoint {
        host: "127.0.0.1".to_string(),
        port,
        username: "nobody".to_string(),
        auth: AuthMethod::Password("none".to_string()),
        proxy_command: None,
        host_key_alias: None,
    };
    thread::scope(|scope| {
        let opening: Vec<_> = (0..count)
            .map(|_| scope.spawn(|| open_jump_shell(&host(port), &host(1), &sharing()).err()))
            .collect();
        for failed in opening {
            let message = failed.join().unwrap().unwrap();
            assert!(!message.contains("Target connect"), "{message}");
        }
    });
    assert_eq!(made.load(Ordering::SeqCst), 1);
}

fn files_beside(gate: &Gate) -> Option<crate::commands::sftp::Remote> {
    let on = crate::ssh::beside_terminals(None, &gate.endpoint, &sharing())?;
    crate::commands::sftp::Remote::beside(on, 60_000)
}

/// A folder of its own in the login folder, for one test.
fn files_dir(files: &crate::commands::sftp::Remote, name: &str) -> std::path::PathBuf {
    let home = files.realpath(std::path::Path::new(".")).unwrap();
    let dir = home.join(format!("ssix-{name}-{}", std::process::id()));
    files.mkdir(&dir, 0o755).unwrap();
    dir
}

/// The Files view on a terminal's login: no login of its own, its calls answer, and
/// it leaves the terminal working when it goes.
#[test]
#[ignore]
fn live_files_beside_a_terminal_use_its_login() {
    live(|gate| {
        let typing = gate.shell();
        typing.wait_for_prompt();
        let files = files_beside(&gate).expect("an SFTP channel on the login");
        let dir = files_dir(&files, "files");
        assert!(files.stat(&dir).unwrap().is_dir());
        let file = dir.join("f");
        typing.send(
            format!(
                "head -c 300000 /dev/zero > {}; echo wrote$((1+1))\n",
                file.display()
            )
            .as_bytes(),
        );
        typing.wait_for("wrote2", SOON);
        let mut read = Vec::new();
        files.open(&file).unwrap().read_to_end(&mut read).unwrap();
        assert_eq!(read.len(), 300_000);
        files.rename(&file, &dir.join("g"), None).unwrap();
        files.unlink(&dir.join("g")).unwrap();
        files.rmdir(&dir).unwrap();
        answers(&typing, 10);
        assert_eq!(gate.logins(), 1);
        drop(files);
        answers(&typing, 20);
    });
}

/// A read through Files on a slow link does not hold the terminal's echo up for long.
#[test]
#[ignore]
fn live_typing_beside_a_files_download() {
    live(|gate| {
        let typing = gate.shell();
        typing.wait_for_prompt();
        let files = files_beside(&gate).expect("an SFTP channel on the login");
        let dir = files_dir(&files, "download");
        let file = dir.join("big");
        typing.send(
            format!(
                "head -c 1000000 /dev/urandom > {}; echo made$((1+1))\n",
                file.display()
            )
            .as_bytes(),
        );
        typing.wait_for("made2", SOON);
        gate.slow_down.store(true, Ordering::SeqCst);
        thread::scope(|scope| {
            let file = &file;
            let reading = scope.spawn(move || {
                let mut read = Vec::new();
                files.open(file).unwrap().read_to_end(&mut read).unwrap();
                (files, read.len())
            });
            for mark in 0..4 {
                let start = Instant::now();
                answers(&typing, 970 + 2 * mark);
                // 70 to 190 ms when measured, on a Mac.
                assert!(
                    start.elapsed() < Duration::from_secs(1),
                    "{:?}",
                    start.elapsed()
                );
            }
            let (files, read) = reading.join().unwrap();
            gate.slow_down.store(false, Ordering::SeqCst);
            assert_eq!(read, 1_000_000);
            files.unlink(file).unwrap();
            files.rmdir(&dir).unwrap();
        });
        assert_eq!(gate.logins(), 1);
    });
}

/// The login stays for Files when the terminal closes, and goes with it.
#[test]
#[ignore]
fn live_a_terminal_closed_leaves_files_working() {
    live(|gate| {
        let shell = gate.shell();
        shell.wait_for_prompt();
        let files = files_beside(&gate).expect("an SFTP channel on the login");
        shell.handle.send(SessionMsg::Disconnect).unwrap();
        assert!(matches!(
            shell.ended.recv_timeout(SOON),
            Ok(ShellEnd::Closed(_))
        ));
        let dir = files_dir(&files, "closed");
        files.rmdir(&dir).unwrap();
        assert_eq!(shared::open_logins(), 1);
        drop(files);
        wait_for_no_login();
        assert_eq!(gate.logins(), 1);
    });
}

/// A lost link fails a Files call at once, as it ends the terminal.
#[test]
#[ignore]
fn live_a_link_cut_fails_files_at_once() {
    live(|gate| {
        let shell = gate.shell();
        shell.wait_for_prompt();
        let files = files_beside(&gate).expect("an SFTP channel on the login");
        let dir = files_dir(&files, "cut");
        files.rmdir(&dir).unwrap();
        gate.cut();
        let start = Instant::now();
        assert!(files.stat(&dir).is_err());
        assert!(
            start.elapsed() < Duration::from_secs(3),
            "{:?}",
            start.elapsed()
        );
        assert!(matches!(
            shell.ended.recv_timeout(SOON),
            Ok(ShellEnd::Dropped(_))
        ));
        drop(files);
        wait_for_no_login();
    });
}

/// Files closed while a terminal's paste is on its way leaves the login to the
/// terminals: the packet half sent is the terminal's, not its own.
#[test]
#[ignore]
fn live_files_closed_during_a_paste_leaves_the_terminals() {
    live(|gate| {
        let [pasting, typing] = &gate.shells(2)[..] else {
            unreachable!()
        };
        pasting.wait_for_prompt();
        typing.wait_for_prompt();
        let files = files_beside(&gate).expect("an SFTP channel on the login");
        files.realpath(std::path::Path::new(".")).unwrap();
        pasting.send(b"stty -echo; cat >/dev/null\n");
        thread::sleep(Duration::from_millis(500));
        gate.held.store(true, Ordering::SeqCst);
        pasting.send(&paste_of(1024 * 1024));
        thread::sleep(Duration::from_millis(500));
        thread::scope(|scope| {
            // Past the 2 s its close is given: it waits for the paste's packet.
            scope.spawn(|| {
                thread::sleep(Duration::from_secs(3));
                gate.held.store(false, Ordering::SeqCst);
            });
            drop(files);
        });
        answers(typing, 940);
        answers(pasting, 945);
    });
}

/// A write of Files past its time limit with a packet on its way waits for it rather
/// than leave it half sent, which would hold every terminal up for good.
#[test]
#[ignore]
fn live_files_waits_past_its_limit_for_a_packet_on_its_way() {
    live(|gate| {
        let shell = gate.shell();
        shell.wait_for_prompt();
        let on = crate::ssh::beside_terminals(None, &gate.endpoint, &sharing()).unwrap();
        let files = crate::commands::sftp::Remote::beside(on, 1_000).unwrap();
        gate.held.store(true, Ordering::SeqCst);
        let big = vec![0u8; 1_200_000];
        thread::scope(|scope| {
            scope.spawn(|| {
                thread::sleep(Duration::from_secs(3));
                gate.held.store(false, Ordering::SeqCst);
            });
            // The write that meets the full link is past its limit when the hold ends.
            let start = Instant::now();
            let mut sent = 0;
            while start.elapsed() < Duration::from_secs(2) {
                sent += files
                    .channel_write(&big[sent..])
                    .expect("it waits for the link");
            }
        });
        answers(&shell, 930);
    });
}

/// A Files call the server never answers, given up while a terminal's paste is half
/// sent, then Files closed: the packet on its way is the terminal's, and the login
/// stays.
#[test]
#[ignore]
fn live_files_given_up_beside_a_paste_leaves_the_login() {
    live(|gate| {
        let [pasting, typing] = &gate.shells(2)[..] else {
            unreachable!()
        };
        pasting.wait_for_prompt();
        typing.wait_for_prompt();
        let fifo = "/tmp/ssix-live-files-fifo";
        typing.send(format!("rm -f {fifo}; mkfifo {fifo}; echo mark{}\n", 800).as_bytes());
        typing.wait_for("mark800", SOON);
        pasting.send(b"stty -echo; cat >/dev/null\n");
        thread::sleep(Duration::from_millis(500));
        let on = crate::ssh::beside_terminals(None, &gate.endpoint, &sharing()).unwrap();
        let files = crate::commands::sftp::Remote::beside(on, 3_000).unwrap();
        files.realpath(std::path::Path::new(".")).unwrap();
        thread::scope(|scope| {
            let files = scope.spawn(move || {
                // The server's SFTP waits on the pipe for a writer: no answer comes.
                assert!(files.open(std::path::Path::new(fifo)).is_err());
                drop(files);
            });
            thread::sleep(Duration::from_millis(500));
            gate.held.store(true, Ordering::SeqCst);
            pasting.send(&paste_of(1024 * 1024));
            files.join().unwrap();
        });
        gate.held.store(false, Ordering::SeqCst);
        answers(typing, 810);
        answers(pasting, 815);
        typing.send(format!("(echo x > {fifo} &); sleep 1; rm -f {fifo}\n").as_bytes());
        answers(typing, 820);
    });
}

/// An SFTP start given up while a terminal's paste is half sent leaves the login to
/// the terminals.
#[test]
#[ignore]
fn live_files_opened_slowly_beside_a_paste_leaves_the_login() {
    live(|gate| {
        let [pasting, typing] = &gate.shells(2)[..] else {
            unreachable!()
        };
        pasting.wait_for_prompt();
        typing.wait_for_prompt();
        pasting.send(b"stty -echo; cat >/dev/null\n");
        thread::sleep(Duration::from_millis(500));
        gate.held.store(true, Ordering::SeqCst);
        let on = crate::ssh::beside_terminals(None, &gate.endpoint, &sharing()).unwrap();
        thread::scope(|scope| {
            let start = Instant::now();
            let opening = scope.spawn(|| crate::commands::sftp::Remote::beside(on, 3_000));
            thread::sleep(Duration::from_millis(300));
            pasting.send(&paste_of(1024 * 1024));
            assert!(opening.join().unwrap().is_none());
            // Given up at its own limit: the packet on its way is not its own.
            assert!(
                start.elapsed() < Duration::from_secs(15),
                "{:?}",
                start.elapsed()
            );
        });
        gate.held.store(false, Ordering::SeqCst);
        answers(typing, 830);
        answers(pasting, 835);
    });
}
