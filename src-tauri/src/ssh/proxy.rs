//! `ProxyCommand` support: reach the first hop through a local command's
//! stdin/stdout instead of a direct TCP connection, as OpenSSH does. The
//! "Through WSL" preset (`wsl.exe -e nc %h %p`) uses it to reach hosts that
//! only a WSL distribution can see.
//!
//! `ssh2` needs a socket, so the command is bridged to a loopback
//! connection: one thread copies the socket to the child's stdin, another
//! the child's stdout to the socket, and a third logs its stderr. The child
//! and whatever it started are killed when the SSH session closes its end.

use std::ffi::OsString;
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{Shutdown, TcpListener, TcpStream};
use std::process::{Child, Command, Stdio};
use std::sync::LazyLock;
use std::thread;

use crate::ssh::debug::SshDebug;
use crate::ssh::Endpoint;
use crate::ssh_config::expand_tokens;

/// Keeps a console program from flashing a window of its own.
#[cfg(windows)]
pub(crate) const CREATE_NO_WINDOW: u32 = 0x0800_0000;

/// Characters a host or user name may contain to be put in a command line
/// as-is. Anything else (spaces, quotes, `;`, `$`…) is refused rather than
/// quoted, so a name can never change what the command does. A leading `-`
/// would make it an option to the program, so OpenSSH refuses that too.
fn is_shell_safe(value: &str) -> bool {
    !value.is_empty()
        && !value.starts_with('-')
        && value
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_' | ':' | '@'))
}

/// Check a template's `%` tokens without expanding it.
pub fn validate(template: &str) -> Result<(), String> {
    if template.trim().is_empty() {
        return Err("Proxy command is empty".to_string());
    }
    expand(template, "h", 22, "u").map(|_| ())
}

/// Expand OpenSSH's tokens: `%h` host, `%p` port, `%r` user, `%%` a `%`.
pub fn expand(template: &str, host: &str, port: u16, user: &str) -> Result<String, String> {
    expand_tokens(template, |token| {
        let (name, value) = match token {
            Some('h') => ("host", host.to_string()),
            Some('p') => ("port", port.to_string()),
            Some('r') => ("user", user.to_string()),
            Some(other) => {
                return Err(format!(
                    "Unknown token %{} in proxy command (use %h, %p, %r or %%)",
                    other
                ))
            }
            None => return Err("Proxy command ends with a lone %".to_string()),
        };
        if !is_shell_safe(&value) {
            return Err(format!(
                "The {} {:?} cannot be passed to a proxy command",
                name, value
            ));
        }
        Ok(value)
    })
}

/// A proxy command's `PATH` on macOS. An app started from Finder gets launchd's
/// short one, without Homebrew, so a command that works in Terminal is not found.
/// What is there stays first, so this never changes which program a name means.
fn path_with_homebrew(path: Option<OsString>) -> OsString {
    let mut path = path
        .filter(|path| !path.is_empty())
        .unwrap_or_else(|| "/usr/bin:/bin:/usr/sbin:/sbin".into());
    path.push(":/opt/homebrew/bin:/usr/local/bin");
    path
}

#[cfg(unix)]
fn shell(command: &str) -> Command {
    use std::os::unix::process::CommandExt;
    let mut cmd = Command::new("/bin/sh");
    // Its own group, so `kill_tree` reaches a pipeline as well as the shell.
    cmd.arg("-c").arg(command).process_group(0);
    cmd
}

#[cfg(windows)]
fn shell(command: &str) -> Command {
    use std::os::windows::process::CommandExt;
    let mut cmd = Command::new("cmd.exe");
    // `/S /C "…"` makes cmd take the line verbatim, whatever its quotes.
    cmd.raw_arg(format!("/S /C \"{}\"", command))
        .creation_flags(CREATE_NO_WINDOW);
    cmd
}

/// Kill the group `shell` made. `spawn` fails if the group could not be made, so
/// its id is the child's pid: never ours, and no one else's until `stop` reaps the
/// child. A group already gone only makes `kill` return an error, ignored here.
/// The guard is because 0 would mean our own group and -1 every process.
#[cfg(unix)]
fn kill_tree(pid: u32) {
    if let Ok(pid @ 2..) = libc::pid_t::try_from(pid) {
        // SAFETY: `kill` takes plain integers and touches no memory of ours.
        unsafe { libc::kill(-pid, libc::SIGKILL) };
    }
}

/// Killing `cmd.exe` alone would leave "Through WSL"'s `wsl.exe` and `nc` running.
/// The handle `child` holds keeps the pid from going to anyone else.
#[cfg(windows)]
fn kill_tree(pid: u32) {
    use std::os::windows::process::CommandExt;
    let _ = Command::new("taskkill")
        .args(["/T", "/F", "/PID", &pid.to_string()])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .creation_flags(CREATE_NO_WINDOW)
        .status();
}

/// End the command and what it started. Reaping comes last, as `kill_tree` needs.
fn stop(mut child: Child) {
    // Off the list first: a pid on it has not been reaped, so it is still ours.
    RUNNING.remove(&child.id());
    kill_tree(child.id());
    let _ = child.kill();
    let _ = child.wait();
}

/// The commands carrying a session now, by pid.
static RUNNING: LazyLock<dashmap::DashSet<u32>> = LazyLock::new(dashmap::DashSet::new);

/// End every proxy command. For when the app quits: the threads that would
/// stop them die with it, and a command in a group of its own (`nc` holding
/// its connection open) would otherwise outlive the app, as it never does
/// with `ssh`.
pub fn stop_all() {
    kill_each(&RUNNING);
}

fn kill_each(running: &dashmap::DashSet<u32>) {
    // `stop` cannot take a pid off the list while this reads it.
    for pid in running.iter() {
        kill_tree(*pid);
    }
}

/// A connected loopback pair whose far end is accepted from our own
/// connect only: another local process racing to the ephemeral port is
/// turned away.
pub(crate) fn loopback_pair() -> Result<(TcpStream, TcpStream), String> {
    let listener = TcpListener::bind("127.0.0.1:0")
        .map_err(|e| format!("Failed to bind a loopback port: {}", e))?;
    let addr = listener
        .local_addr()
        .map_err(|e| format!("local_addr() failed: {}", e))?;
    let near = TcpStream::connect(addr)
        .map_err(|e| format!("Failed to connect a loopback pair: {}", e))?;
    let near_addr = near
        .local_addr()
        .map_err(|e| format!("local_addr() failed: {}", e))?;
    loop {
        let (far, peer) = listener
            .accept()
            .map_err(|e| format!("Failed to accept a loopback pair: {}", e))?;
        if peer == near_addr {
            // Keys are small writes: Nagle would hold one back until the last is
            // acknowledged, and direct connections already turn it off.
            near.set_nodelay(true).ok();
            far.set_nodelay(true).ok();
            return Ok((near, far));
        }
    }
}

/// Start `endpoint`'s proxy command and return the socket `ssh2` talks to.
pub(crate) fn connect(
    template: &str,
    endpoint: &Endpoint,
    debug: &SshDebug,
) -> Result<TcpStream, String> {
    let command = expand(template, &endpoint.host, endpoint.port, &endpoint.username)?;
    debug.at(1, || format!("Executing proxy command: {}", command));
    let mut cmd = shell(&command);
    if cfg!(target_os = "macos") {
        cmd.env("PATH", path_with_homebrew(std::env::var_os("PATH")));
    }
    let child = cmd
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("Proxy command {:?} failed to start: {}", command, e))?;
    let (near, far) = match loopback_pair() {
        Ok(pair) => pair,
        Err(e) => {
            stop(child);
            return Err(e);
        }
    };
    #[cfg(unix)]
    reset_on_close(&near);
    pump(child, far, endpoint.addr());
    Ok(near)
}

/// Make the session's close a reset. A plain close sends its end behind what is
/// still queued, which a command that stopped reading never lets through; a reset
/// reaches `pump` at once, behind what it has not read yet, which it still reads.
#[cfg(unix)]
fn reset_on_close(near: &TcpStream) {
    use std::os::fd::AsRawFd;
    let linger = libc::linger {
        l_onoff: 1,
        l_linger: 0,
    };
    // SAFETY: `linger` outlives the call, and the length given is its size.
    unsafe {
        libc::setsockopt(
            near.as_raw_fd(),
            libc::SOL_SOCKET,
            libc::SO_LINGER,
            std::ptr::addr_of!(linger).cast(),
            std::mem::size_of_val(&linger) as libc::socklen_t,
        );
    }
}

fn pump(mut child: Child, far: TcpStream, addr: String) {
    let (Some(mut stdin), Some(mut stdout), Some(stderr)) =
        (child.stdin.take(), child.stdout.take(), child.stderr.take())
    else {
        stop(child);
        return;
    };
    let Ok(mut to_socket) = far.try_clone() else {
        stop(child);
        return;
    };

    // Child stdout → socket. When the command exits, the SSH side sees EOF.
    thread::spawn(move || {
        let mut buf = [0u8; 32 * 1024];
        loop {
            match stdout.read(&mut buf) {
                Ok(0) | Err(_) => break,
                Ok(n) => {
                    if to_socket.write_all(&buf[..n]).is_err() {
                        break;
                    }
                }
            }
        }
        let _ = to_socket.shutdown(Shutdown::Write);
    });

    // Child stderr → Logs view, where "connection refused" and the like
    // explain an otherwise bare handshake failure.
    #[cfg(unix)]
    let (stderr, stop_log) = until_stopped(stderr);
    thread::spawn(move || {
        for_each_line(BufReader::new(stderr), |line| {
            crate::logs::log_local("warn", "proxy", format!("[{}] {}", addr, line));
        });
    });

    // Socket → child stdin; owns the child and ends it once the SSH session
    // has closed its side.
    RUNNING.insert(child.id());
    thread::spawn(move || {
        let mut from_socket = far;
        let mut buf = [0u8; 32 * 1024];
        loop {
            match from_socket.read(&mut buf) {
                Ok(0) | Err(_) => break,
                Ok(n) => {
                    if !write_to_command(&mut stdin, &buf[..n], &from_socket) {
                        break;
                    }
                }
            }
        }
        drop(stdin);
        let _ = from_socket.shutdown(Shutdown::Both);
        stop(child);
        #[cfg(unix)]
        if let Some(stop_log) = stop_log {
            stop_log.wake();
        }
    });
}

/// How long a command may take no input, once the session has hung up, before
/// it is ended.
#[cfg(unix)]
const STUCK: std::time::Duration = std::time::Duration::from_secs(1);

/// Write `bytes` to the command. `false` once it cannot take them, or has stopped
/// taking any after the session hung up: a command whose server froze (`nc` to a
/// host that stopped reading) would otherwise keep the write, and this thread
/// with the command, until it exits.
#[cfg(unix)]
fn write_to_command(
    stdin: &mut std::process::ChildStdin,
    mut bytes: &[u8],
    session: &TcpStream,
) -> bool {
    use crate::ssh::wake;
    use std::os::fd::AsRawFd;
    let fd = stdin.as_raw_fd();
    // SAFETY: `fcntl` on a descriptor `stdin` owns; flags only.
    unsafe {
        let flags = libc::fcntl(fd, libc::F_GETFL);
        if flags >= 0 && flags & libc::O_NONBLOCK == 0 {
            libc::fcntl(fd, libc::F_SETFL, flags | libc::O_NONBLOCK);
        }
    }
    while !bytes.is_empty() {
        match stdin.write(bytes) {
            Ok(0) => return false,
            Ok(n) => bytes = &bytes[n..],
            Err(e) if e.kind() == std::io::ErrorKind::Interrupted => {}
            Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                wake::wait_writable(fd, STUCK);
                if !wake::is_writable(fd) && wake::hung_up(wake::fd_of(session)) {
                    return false;
                }
            }
            Err(_) => return false,
        }
    }
    true
}

/// shortcut: a blocked pipe write has no portable way out on Windows, so a command
/// that stops reading outlives its session there until it exits or the app quits.
#[cfg(windows)]
fn write_to_command(
    stdin: &mut std::process::ChildStdin,
    bytes: &[u8],
    _session: &TcpStream,
) -> bool {
    stdin.write_all(bytes).is_ok()
}

/// `stderr`, read until the returned waker is woken, once the session is over:
/// a process the command left behind (a background `ssh` master, say) can
/// hold the pipe open for much longer, and the reading thread with it. Plain
/// `stderr` when there is no wake pipe to be had.
#[cfg(unix)]
fn until_stopped<R>(stderr: R) -> (Box<dyn Read + Send>, Option<crate::ssh::wake::Waker>)
where
    R: Read + std::os::fd::AsRawFd + Send + 'static,
{
    match crate::ssh::wake::pair() {
        Ok((waker, stop)) => (Box::new(UntilStopped { pipe: stderr, stop }), Some(waker)),
        Err(_) => (Box::new(stderr), None),
    }
}

#[cfg(unix)]
struct UntilStopped<R> {
    pipe: R,
    stop: crate::ssh::wake::WakeReceiver,
}

#[cfg(unix)]
impl<R: Read + std::os::fd::AsRawFd> Read for UntilStopped<R> {
    fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
        use crate::ssh::wake;
        let fds = [wake::fd_of(&self.pipe), self.stop.fd()];
        // What the pipe holds goes first: a failed command's last words.
        while !wake::is_readable(fds[0]) {
            if wake::is_readable(fds[1]) {
                return Ok(0);
            }
            wake::wait_readable(&fds, std::time::Duration::from_secs(60));
        }
        self.pipe.read(buf)
    }
}

/// Longer lines are logged in pieces of this size: a progress bar redrawn
/// with `\r` never ends its line, and would grow the buffer for good.
const MAX_LINE: usize = 8 * 1024;

/// Calls `log` with each non-blank line of `reader`, trimmed. A line that is
/// not UTF-8 is logged as best it can be rather than ending the reading.
fn for_each_line(mut reader: impl BufRead, mut log: impl FnMut(&str)) {
    let mut buf = Vec::new();
    while matches!(
        reader.by_ref().take(MAX_LINE as u64).read_until(b'\n', &mut buf),
        Ok(n) if n > 0
    ) {
        let line = String::from_utf8_lossy(&buf);
        if !line.trim().is_empty() {
            log(line.trim());
        }
        buf.clear();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_line_with_no_end_is_logged_in_pieces() {
        // A progress bar redrawn with \r never ends its line.
        let input = [&b"\r50%".repeat(5_000)[..], b"\ndone\n"].concat();
        let mut lines = Vec::new();
        for_each_line(&input[..], |line| lines.push(line.len()));
        assert!(lines.len() > 2, "{lines:?}");
        assert!(lines.iter().all(|&len| len <= MAX_LINE), "{lines:?}");
    }

    #[test]
    fn a_line_that_is_not_utf8_does_not_end_the_log() {
        let mut lines = Vec::new();
        for_each_line(&b"ok\n\xE9\x00bad\n\n last\n"[..], |line| {
            lines.push(line.to_string())
        });
        assert_eq!(lines, ["ok", "\u{fffd}\0bad", "last"]);
    }

    /// The write end stays open, as with a process the command left behind.
    #[cfg(unix)]
    #[test]
    fn reading_stderr_ends_with_the_session_though_the_pipe_stays_open() {
        let (reader, mut writer) = std::io::pipe().unwrap();
        let (stderr, stop) = until_stopped(reader);
        let (done, ended) = std::sync::mpsc::channel();
        thread::spawn(move || {
            let mut lines = Vec::new();
            for_each_line(BufReader::new(stderr), |line| lines.push(line.to_string()));
            done.send(lines).unwrap();
        });
        writer.write_all(b"last words\n").unwrap();
        stop.expect("a wake pipe").wake();
        let lines = ended
            .recv_timeout(std::time::Duration::from_secs(5))
            .expect("the reading outlived the session");
        assert_eq!(lines, ["last words"]);
    }

    #[test]
    fn a_loopback_pair_is_connected_and_leaves_no_port_open() {
        let (mut near, mut far) = loopback_pair().unwrap();
        assert!(near.nodelay().unwrap() && far.nodelay().unwrap());
        near.write_all(b"x").unwrap();
        let mut got = [0u8; 1];
        far.read_exact(&mut got).unwrap();
        assert_eq!(&got, b"x");
        // A process another test is starting can hold the listener for a moment.
        let port = near.peer_addr().unwrap();
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(5);
        while TcpStream::connect(port).is_ok() && std::time::Instant::now() < deadline {
            thread::sleep(std::time::Duration::from_millis(20));
        }
        assert!(TcpStream::connect(port).is_err());
    }

    #[test]
    fn expands_openssh_tokens() {
        assert_eq!(
            expand("wsl.exe -e nc %h %p", "10.0.0.5", 2222, "me").unwrap(),
            "wsl.exe -e nc 10.0.0.5 2222"
        );
        assert_eq!(
            expand("echo %r@%h 100%%", "box", 22, "root").unwrap(),
            "echo root@box 100%"
        );
    }

    #[test]
    fn refuses_unknown_tokens_and_a_trailing_percent() {
        assert!(expand("nc %x", "h", 22, "u").unwrap_err().contains("%x"));
        assert!(expand("nc %", "h", 22, "u").is_err());
        assert!(validate("  ").is_err());
        assert!(validate("nc %h %p").is_ok());
    }

    #[test]
    fn refuses_names_that_could_change_the_command() {
        assert!(expand("nc %h %p", "box; rm -rf ~", 22, "u").is_err());
        assert!(expand("nc %h %p", "$(id)", 22, "u").is_err());
        assert!(expand("ssh %r@%h", "box", 22, "a b").is_err());
        // Brackets are shell globs; a bare IPv6 literal is fine.
        assert!(expand("nc %h %p", "[::1]", 22, "u").is_err());
        assert!(expand("nc %h %p", "::1", 22, "u").is_ok());
        assert!(expand("nc %h %p", "-V", 22, "u").is_err());
        assert!(expand("ssh %r@%h", "box", 22, "-oForwardAgent:yes").is_err());
        assert!(expand("nc %h %p", "a-b", 22, "u-v").is_ok());
    }

    #[test]
    fn homebrew_comes_after_the_path_already_there() {
        assert_eq!(
            path_with_homebrew(Some("/first:/usr/bin".into())),
            OsString::from("/first:/usr/bin:/opt/homebrew/bin:/usr/local/bin")
        );
        // Homebrew alone would lose the system's own tools.
        for missing in [None, Some(OsString::new())] {
            assert_eq!(
                path_with_homebrew(missing),
                OsString::from("/usr/bin:/bin:/usr/sbin:/sbin:/opt/homebrew/bin:/usr/local/bin")
            );
        }
    }

    fn endpoint() -> Endpoint {
        Endpoint {
            host: "localhost".into(),
            port: 22,
            username: "me".into(),
            auth: crate::ssh::AuthMethod::Password(String::new()),
            proxy_command: None,
            host_key_alias: None,
        }
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn a_proxy_command_runs_with_homebrew_on_its_path() {
        let mut sock = connect("echo \"$PATH\"", &endpoint(), &SshDebug::new(0, "t")).unwrap();
        let mut got = String::new();
        sock.read_to_string(&mut got).unwrap();
        assert!(got.contains("/opt/homebrew/bin:/usr/local/bin"), "{got}");
    }

    #[cfg(unix)]
    #[test]
    fn closing_the_socket_ends_all_of_a_compound_command() {
        // A pipeline, so the shell cannot `exec` its way out, and it says who `sleep` is.
        let sock = connect(
            "{ sleep 300 & echo $!; wait; } | cat",
            &endpoint(),
            &SshDebug::new(0, "t"),
        )
        .unwrap();
        sock.set_read_timeout(Some(std::time::Duration::from_secs(10)))
            .unwrap();
        let mut line = String::new();
        BufReader::new(&sock).read_line(&mut line).unwrap();
        let sleep: libc::pid_t = line.trim().parse().unwrap();
        // SAFETY: signal 0 only asks whether the process exists.
        let alive = || unsafe { libc::kill(sleep, 0) } == 0;
        assert!(alive());
        drop(sock);
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(10);
        while alive() && std::time::Instant::now() < deadline {
            thread::sleep(std::time::Duration::from_millis(20));
        }
        assert!(!alive(), "sleep {sleep} outlived the session");
    }

    #[cfg(windows)]
    #[test]
    fn closing_the_socket_ends_what_cmd_started() {
        // `cmd` stays as the parent, as it does for the "Through WSL" preset.
        let sock = connect(
            "powershell -NoProfile -Command \"Write-Output $PID; Start-Sleep 300\"",
            &endpoint(),
            &SshDebug::new(0, "t"),
        )
        .unwrap();
        sock.set_read_timeout(Some(std::time::Duration::from_secs(60)))
            .unwrap();
        let mut line = String::new();
        BufReader::new(&sock).read_line(&mut line).unwrap();
        let pid: u32 = line.trim().parse().unwrap();
        let alive = || {
            let output = Command::new("tasklist")
                .args(["/FI", &format!("PID eq {pid}"), "/NH"])
                .output()
                .unwrap();
            String::from_utf8_lossy(&output.stdout).contains(&pid.to_string())
        };
        assert!(alive());
        drop(sock);
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(20);
        while alive() && std::time::Instant::now() < deadline {
            thread::sleep(std::time::Duration::from_millis(200));
        }
        assert!(!alive(), "powershell {pid} outlived the session");
    }

    /// A command that stops reading, as `nc` does when its server freezes: what the
    /// session sent fills the pipe, and the write to it never comes back.
    #[cfg(unix)]
    #[test]
    fn a_command_that_stops_reading_ends_with_the_session() {
        let sock = connect(
            "echo $$; exec sleep 300",
            &endpoint(),
            &SshDebug::new(0, "t"),
        )
        .unwrap();
        sock.set_read_timeout(Some(std::time::Duration::from_secs(10)))
            .unwrap();
        let mut line = String::new();
        BufReader::new(&sock).read_line(&mut line).unwrap();
        let pid: libc::pid_t = line.trim().parse().unwrap();
        // Until the pipe and both sockets are full.
        sock.set_nonblocking(true).unwrap();
        let chunk = [0u8; 64 * 1024];
        let mut full_since = std::time::Instant::now();
        while full_since.elapsed() < std::time::Duration::from_millis(500) {
            match (&sock).write(&chunk) {
                Ok(n) if n > 0 => full_since = std::time::Instant::now(),
                _ => thread::sleep(std::time::Duration::from_millis(10)),
            }
        }
        drop(sock);
        // SAFETY: signal 0 only asks whether the process exists.
        let alive = || unsafe { libc::kill(pid, 0) } == 0;
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(10);
        while alive() && std::time::Instant::now() < deadline {
            thread::sleep(std::time::Duration::from_millis(20));
        }
        assert!(!alive(), "the command {pid} outlived the session");
    }

    /// The session's last words (its disconnect) are still read after the reset.
    #[cfg(unix)]
    #[test]
    fn what_the_session_sent_before_its_reset_is_still_read() {
        let (near, mut far) = loopback_pair().unwrap();
        reset_on_close(&near);
        (&near).write_all(b"goodbye").unwrap();
        drop(near);
        thread::sleep(std::time::Duration::from_millis(100));
        let mut got = [0u8; 16];
        let n = far.read(&mut got).unwrap();
        assert_eq!(&got[..n], b"goodbye");
        assert!(far
            .read(&mut got)
            .is_err_and(|e| e.kind() == std::io::ErrorKind::ConnectionReset));
    }

    /// If this reached the wrong group, the test run itself would die.
    #[cfg(unix)]
    #[test]
    fn stopping_a_command_that_already_exited_is_harmless() {
        let mut child = shell("exit 0").stdout(Stdio::piped()).spawn().unwrap();
        // End of its output, and it is left unreaped, as `pump` leaves it.
        let mut output = Vec::new();
        child
            .stdout
            .take()
            .unwrap()
            .read_to_end(&mut output)
            .unwrap();
        stop(child);
    }

    /// A list of its own: the real one holds the other tests' commands.
    #[cfg(unix)]
    #[test]
    fn quitting_ends_a_command_and_what_it_started() {
        let mut child = shell("sleep 60 | cat").spawn().unwrap();
        let running = dashmap::DashSet::new();
        running.insert(child.id());
        kill_each(&running);
        use std::os::unix::process::ExitStatusExt;
        assert_eq!(child.wait().unwrap().signal(), Some(libc::SIGKILL));
    }

    #[cfg(unix)]
    #[test]
    fn bridges_the_command_stdio_to_a_socket() {
        // `cat` echoes what the SSH side writes.
        let mut sock = connect("cat", &endpoint(), &SshDebug::new(0, "t")).unwrap();
        sock.write_all(b"ping").unwrap();
        let mut got = [0u8; 4];
        sock.read_exact(&mut got).unwrap();
        assert_eq!(&got, b"ping");
    }

    #[cfg(unix)]
    #[test]
    fn a_command_that_exits_closes_the_socket() {
        let mut sock = connect("printf SSH-2.0-x", &endpoint(), &SshDebug::new(0, "t")).unwrap();
        let mut got = String::new();
        sock.read_to_string(&mut got).unwrap();
        assert_eq!(got, "SSH-2.0-x");
    }
}
