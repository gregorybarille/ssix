//! Reaching a server: TCP, the proxy, the handshake with its host-key check.

use super::*;

/// Resolve `host:port` and connect with a bounded timeout, trying each
/// resolved address in turn.
pub(crate) fn connect_tcp(host: &str, port: u16) -> Result<TcpStream, String> {
    let addrs: Vec<SocketAddr> = (host, port)
        .to_socket_addrs()
        .map_err(|e| format!("Failed to resolve {}:{}: {}", host, port, e))?
        .collect();
    if addrs.is_empty() {
        return Err(format!("No addresses resolved for {}:{}", host, port));
    }
    let mut last_err = None;
    for addr in addrs {
        match TcpStream::connect_timeout(&addr, CONNECT_TIMEOUT) {
            Ok(tcp) => {
                tcp.set_nodelay(true).ok();
                return Ok(tcp);
            }
            Err(e) => last_err = Some(e),
        }
    }
    Err(format!(
        "TCP connect to {}:{} failed: {}",
        host,
        port,
        last_err.map(|e| e.to_string()).unwrap_or_default()
    ))
}

/// Open the stream to `endpoint`: a TCP connection, or its proxy command.
pub(crate) fn connect_endpoint(endpoint: &Endpoint, verbosity: u8) -> Result<TcpStream, String> {
    let debug = SshDebug::new(verbosity, endpoint.addr());
    debug.at(1, || {
        format!("Connecting to {} port {}.", endpoint.host, endpoint.port)
    });
    let started = Instant::now();
    let tcp = match endpoint.proxy_command.as_deref() {
        Some(command) => crate::ssh::proxy::connect(command, endpoint, &debug)?,
        None => connect_tcp(&endpoint.host, endpoint.port)?,
    };
    debug.at(1, || "Connection established.".to_string());
    debug.at(2, || match tcp.peer_addr() {
        Ok(peer) => format!("Socket peer: {}", peer),
        Err(e) => format!("Socket peer unknown: {}", e),
    });
    debug.at(3, || {
        format!("TCP connect took {} ms", started.elapsed().as_millis())
    });
    Ok(tcp)
}

pub(crate) fn open_authenticated_session(
    endpoint: &Endpoint,
    verbosity: u8,
    extra_args: Option<&str>,
) -> Result<Session, String> {
    let tcp = connect_endpoint(endpoint, verbosity)?;
    open_authenticated_session_over_stream(tcp, endpoint, verbosity, extra_args)
}

/// [`open_authenticated_session`] on `target`, through the jump host `gateway`
/// when there is one.
pub(crate) fn open_authenticated_session_via(
    gateway: Option<&Endpoint>,
    target: &Endpoint,
    verbosity: u8,
    extra_args: Option<&str>,
) -> Result<Session, String> {
    let Some(gateway) = gateway else {
        return open_authenticated_session(target, verbosity, extra_args);
    };
    let stream = bridge_via_jump_host(gateway, &target.host, target.port, verbosity)?;
    open_authenticated_session_over_stream(stream, target, verbosity, extra_args)
}

/// Handshake, verify the host key, authenticate. The returned session is in
/// blocking mode with a setup timeout applied.
pub(crate) fn open_authenticated_session_over_stream(
    tcp: TcpStream,
    endpoint: &Endpoint,
    verbosity: u8,
    extra_args: Option<&str>,
) -> Result<Session, String> {
    open_session_unless_cancelled(tcp, endpoint, verbosity, extra_args, None)
}

/// What an attempt ends with once it was cancelled. Nobody reads it.
pub(super) const ATTEMPT_CANCELLED: &str = "The reconnect attempt was cancelled";

pub(super) fn stop_if_cancelled(cancelled: Option<&AtomicBool>) -> Result<(), String> {
    match cancelled {
        Some(flag) if flag.load(Ordering::SeqCst) => Err(ATTEMPT_CANCELLED.to_string()),
        _ => Ok(()),
    }
}

/// [`open_authenticated_session_over_stream`] that does not log in once
/// `cancelled` is set: a cancelled attempt must not cost a login on the server.
pub(super) fn open_session_unless_cancelled(
    tcp: TcpStream,
    endpoint: &Endpoint,
    verbosity: u8,
    extra_args: Option<&str>,
    cancelled: Option<&AtomicBool>,
) -> Result<Session, String> {
    tcp.set_nonblocking(false).ok();

    let debug = SshDebug::new(verbosity, endpoint.addr());
    let mut session = Session::new().map_err(|e| format!("SSH session create failed: {}", e))?;
    session.set_timeout(SESSION_TIMEOUT_MS);

    if extra_args
        .map(|args| args.split_whitespace().any(|t| t == "-C"))
        .unwrap_or(false)
    {
        debug.at(2, || "Compression requested (-C).".to_string());
        session.set_compress(true);
    }

    let (known_host, known_port) = endpoint.known_host();
    let host_key_order =
        crate::ssh::known_hosts::prefer_recorded_key_types(&session, known_host, known_port)?;
    debug.proposal(&session);
    if let Some(order) = host_key_order {
        debug.at(3, || {
            format!("host key algorithms, recorded types first: {}", order)
        });
    }
    session.set_tcp_stream(tcp);
    debug.at(1, || "Starting key exchange.".to_string());
    let started = Instant::now();
    session
        .handshake()
        .map_err(|e| handshake_error(&endpoint.addr(), &e))?;
    debug.at(3, || {
        format!("Key exchange took {} ms", started.elapsed().as_millis())
    });
    debug.negotiated(&session);
    debug.at(1, || match session.host_key() {
        Some((_, kind)) => format!(
            "Server host key: {} {}",
            host_key_type_name(kind),
            crate::ssh::known_hosts::fingerprint(&session)
        ),
        None => "Server presented no host key.".to_string(),
    });

    crate::ssh::known_hosts::verify_session(&session, known_host, known_port)?;
    debug.at(1, || {
        format!(
            "Host key verified against {}",
            crate::ssh::known_hosts::known_hosts_path().display()
        )
    });

    stop_if_cancelled(cancelled)?;
    authenticate(&session, endpoint, &debug)?;
    Ok(session)
}

/// Make the first request after a login, such as opening a channel or SFTP.
///
/// Right after the login OpenSSH announces its host keys, and holds the next
/// small packet, the answer waited for here, until that one is acknowledged
/// (Nagle). This side's system delays the acknowledgement by 40 ms or more to
/// send it along with data. So some data is sent: a keepalive without an answer.
pub(crate) fn first_request<T>(
    session: &Session,
    mut ask: impl FnMut(&Session) -> Result<T, ssh2::Error>,
) -> Result<T, ssh2::Error> {
    let limit = Duration::from_millis(u64::from(session.timeout()));
    let started = Instant::now();
    let fd = wake::fd_of(session);
    session.set_blocking(false);
    session.set_keepalive(false, 1);
    let mut heard = false;
    let answer = loop {
        match ask(session) {
            Err(e) if would_block(&e) => {}
            answer => break answer,
        }
        if heard {
            let _ = session.keepalive_send();
        }
        let left = limit.saturating_sub(started.elapsed());
        if left.is_zero() {
            let timeout = ssh2::ErrorCode::Session(libssh2_sys::LIBSSH2_ERROR_TIMEOUT);
            break Err(ssh2::Error::from_errno(timeout));
        }
        wait_for_socket(session, fd, left);
        heard = true;
    };
    session.set_keepalive(false, 0);
    session.set_blocking(true);
    answer
}

pub(super) fn would_block(e: &ssh2::Error) -> bool {
    e.code() == ssh2::ErrorCode::Session(libssh2_sys::LIBSSH2_ERROR_EAGAIN)
}

/// Wait until the call that would have blocked can go on.
pub(super) fn wait_for_socket(session: &Session, fd: wake::Fd, limit: Duration) {
    match session.block_directions() {
        ssh2::BlockDirections::Outbound => wake::wait_ready(&[], &[fd], limit),
        ssh2::BlockDirections::Both => wake::wait_ready(&[fd], &[fd], limit),
        _ => wake::wait_readable(&[fd], limit),
    }
}

/// Why the handshake failed. No algorithm in common will not change on a second
/// try, so it is worded apart from the failures a reconnect retries.
pub(super) fn handshake_error(addr: &str, error: &ssh2::Error) -> String {
    if error.code() == ssh2::ErrorCode::Session(libssh2_sys::LIBSSH2_ERROR_KEX_FAILURE) {
        return format!(
            "{} and SSIX could not agree on a key exchange: they share no key exchange method, \
             cipher, MAC or host key type. A server that offers only certificate host keys is not \
             supported, nor an old one that offers only arcfour, 3des, blowfish, cast128 or \
             hmac-md5: enable an AES cipher and an SHA-2 MAC on it ({})",
            addr, error
        );
    }
    format!("SSH handshake with {} failed: {}", addr, error)
}

/// The connection failed while listing the methods.
pub(super) struct LostConnection;
