//! Carrying a forward or a jump host's stream over a session.

use super::*;

/// Open the session to the jump host of a jump connection. `role` names it in
/// errors and debug lines.
pub(super) fn open_hop_unless_cancelled(
    hop: &Endpoint,
    role: &str,
    verbosity: u8,
    cancelled: Option<&AtomicBool>,
) -> Result<Session, String> {
    SshDebug::new(verbosity, hop.addr()).at(1, || {
        format!("Using {} {}", role.to_lowercase(), hop.addr())
    });
    connect_endpoint(hop, verbosity)
        .and_then(|tcp| open_session_unless_cancelled(tcp, hop, verbosity, None, cancelled))
        .map_err(|e| format!("{} {}: {}", role, hop.addr(), e))
}

/// What a tunnel has carried, counted once the other side has taken it.
#[derive(Default)]
pub(crate) struct Traffic {
    /// From the local side, into the SSH channel.
    pub(crate) sent: AtomicU64,
    /// From the SSH channel, to the local side.
    pub(crate) received: AtomicU64,
}

/// Forward bytes between a local TCP socket and an SSH `direct-tcpip` channel,
/// as `ssh -L` does. Each direction holds what its destination has not taken and
/// reads no more from its source until it has, so a side that stops reading slows
/// its sender down, however long for, and never holds up the other direction. The
/// thread sleeps in `poll(2)` on what it is waiting for, so a stalled or idle
/// forward costs no CPU.
///
/// There is no time limit. It ends when the local side closes or resets, the
/// channel ends, or the session fails, and whoever owns the session is the one to
/// notice a dead one: a forward's probes, or the keepalive of a jump host bridge,
/// which turns into a failure here once the operating system gives up on it.
/// `readers` are the threads sharing `session`: see [`SessionReaders`].
pub(crate) fn forward_bidi(
    mut local: TcpStream,
    mut channel: ssh2::Channel,
    session: &Session,
    readers: &SessionReaders,
    traffic: &Traffic,
) {
    local.set_nonblocking(true).ok();
    local.set_nodelay(true).ok();
    let local_fd = wake::fd_of(&local);
    let session_fd = wake::fd_of(session);
    let seat = readers
        .join(&channel)
        .map(|(id, wake)| TunnelSeat { readers, id, wake });
    let mut buf = vec![0u8; 64 * 1024];
    let mut up = Outgoing::default();
    let mut down = Outgoing::default();
    let mut last_moved = Instant::now();

    loop {
        let mut idle = true;
        // Whether this pass can take in packets for others: see below.
        let socket_had_input = seat.is_some() && wake::is_readable(session_fd);

        // local → channel. Local data read before the client closed still goes
        // out first, however long that takes.
        if up.is_empty() {
            match local.read(&mut buf) {
                Ok(0) => {
                    close_channel(&mut channel);
                    return;
                }
                Ok(n) => up.push(&buf[..n]),
                Err(ref e) if e.kind() == io::ErrorKind::WouldBlock => {}
                Err(_) => {
                    close_channel(&mut channel);
                    return;
                }
            }
        }
        match up.send(&mut channel) {
            Ok(0) => {}
            Ok(n) => {
                traffic.sent.fetch_add(n as u64, Ordering::Relaxed);
                idle = false;
            }
            Err(_) => {
                close_channel(&mut channel);
                return;
            }
        }

        // channel → local. The channel is closed even when the far side ended
        // it: on a non-blocking session libssh2 frees nothing until our close
        // has gone out, so a channel dropped without one leaks.
        if down.is_empty() {
            match channel.read(&mut buf) {
                Ok(0) => {
                    let _ = local.shutdown(Shutdown::Both);
                    close_channel(&mut channel);
                    return;
                }
                Ok(n) => down.push(&buf[..n]),
                Err(ref e) if e.kind() == io::ErrorKind::WouldBlock => {}
                Err(_) => {
                    let _ = local.shutdown(Shutdown::Both);
                    close_channel(&mut channel);
                    return;
                }
            }
        }
        match down.send(&mut local) {
            Ok(0) => {}
            Ok(n) => {
                traffic.received.fetch_add(n as u64, Ordering::Relaxed);
                idle = false;
            }
            Err(_) => {
                close_channel(&mut channel);
                return;
            }
        }

        if down.is_empty() && channel.eof() {
            let _ = local.shutdown(Shutdown::Both);
            close_channel(&mut channel);
            return;
        }

        // The far end is done and the client has not taken everything yet.
        // libssh2 reads nothing more for a channel at its end, so this tunnel
        // can no longer take packets in for the others: it must not be the one
        // watching the socket, or one packet left there wakes it for ever.
        // Unless it has data to send: a write takes in what is on the socket
        // first, and needs waking for the server opening its window again.
        let done_reading = !down.is_empty()
            && (up.is_empty() || send_blocked_on_socket(session))
            && server_sent_eof(&mut channel);

        // The watcher with output still to give its client does not read its
        // channel, but goes on taking packets in for the others. Its own are
        // bounded by its window.
        if let Some(seat) = &seat {
            if done_reading {
                readers.give_up_watch(seat.id);
            }
            let watching_blocked = !down.is_empty() && readers.is_watcher(seat.id);
            if watching_blocked && wake::is_readable(session_fd) && take_in(&mut channel).is_err() {
                let _ = local.shutdown(Shutdown::Both);
                close_channel(&mut channel);
                return;
            }
            // What this pass took in for the other tunnels, they hear of now.
            // An idle tunnel that is not the watcher, and found nothing on the
            // socket, took in nothing for anyone: it skips the look at every
            // other channel, which with hundreds of clients would cost more
            // than the polling this replaces.
            readers.caught_up(seat.id);
            if !idle || socket_had_input || readers.is_watcher(seat.id) {
                readers.wake_waiting(Some(seat.id));
            }
            if !idle && !done_reading {
                readers.take_watch(seat.id);
            }
        }

        if !idle {
            last_moved = Instant::now();
        } else {
            let send_blocked = send_blocked_on_socket(session);
            if !up.is_empty() || send_blocked {
                // A close with data still queued looks like more data, so only a
                // reset shows here. Closing leaves libssh2 no half-sent packet
                // that it would refuse the close for.
                if !send_blocked && was_reset(&local) {
                    close_channel(&mut channel);
                    return;
                }
                if send_due_keepalive(session, session_fd).is_err()
                    || take_in(&mut channel).is_err()
                {
                    let _ = local.shutdown(Shutdown::Both);
                    close_channel(&mut channel);
                    return;
                }
                // A write reads the socket too, so output may wait in libssh2
                // with nothing left on the socket to wake this thread.
                if !send_blocked && down.is_empty() && channel.read_window().available > 0 {
                    continue;
                }
            }
            // Taken in by another thread since this pass read the channel, and
            // already counted as seen: read it now, nothing would wake this.
            if seat.is_some()
                && !send_blocked
                && down.is_empty()
                && channel.read_window().available > 0
            {
                continue;
            }
            // Only the watcher sleeps on the socket.
            let watching = match &seat {
                None => down.is_empty(),
                Some(seat) => !done_reading && readers.watch(seat.id),
            };
            let wanted = |fd: wake::Fd, yes: bool| yes.then_some(fd);
            let readable: Vec<_> = [
                wanted(local_fd, up.is_empty()),
                wanted(session_fd, watching),
                seat.as_ref().map(|seat| seat.wake.fd()),
            ]
            .into_iter()
            .flatten()
            .collect();
            let writable: Vec<_> = [
                wanted(local_fd, !down.is_empty()),
                wanted(session_fd, send_blocked),
            ]
            .into_iter()
            .flatten()
            .collect();
            // Woken by whoever takes in its packets, a tunnel need not poll the
            // session; the bound only covers a wake lost some other way.
            let wait = match &seat {
                Some(_) => WAIT_MAX,
                None => tunnel_wait(readers.count(), last_moved.elapsed()),
            };
            #[cfg(test)]
            if last_moved.elapsed() > Duration::from_secs(1) {
                TUNNEL_WAITS.fetch_add(1, Ordering::Relaxed);
            }
            wake::wait_ready(&readable, &writable, wait);
            if let Some(seat) = &seat {
                seat.wake.drain();
            }
        }
    }
}

/// The threads reading one session, for the tunnels among them. libssh2 reads
/// whatever packet comes next whoever asks, so a thread can take in a packet for
/// another tunnel and leave nothing on the socket to wake it. Each thread that
/// read wakes the tunnels with data now waiting ([`Self::wake_waiting`]), so an
/// idle tunnel sleeps instead of polling the session every few milliseconds.
pub(crate) struct SessionReaders {
    /// Everyone reading, tunnels included: see [`idle_wait`], for a tunnel
    /// that could not get a wake pipe.
    pub(super) count: AtomicUsize,
    pub(super) tunnels: std::sync::Mutex<Vec<WaitingTunnel>>,
    pub(super) next_id: AtomicU64,
    /// The one tunnel that sleeps on the session socket, so packets that come
    /// while nobody reads are taken in and handed on; [`NO_WATCHER`] for none.
    /// The others sleep on their own wake pipe alone, rather than all waking
    /// for every packet of a busy neighbour.
    pub(super) watcher: AtomicU64,
}

pub(super) const NO_WATCHER: u64 = u64::MAX;

pub(super) struct WaitingTunnel {
    pub(super) id: u64,
    pub(super) channel: ssh2::Channel,
    pub(super) waker: wake::Waker,
    /// What it had waiting when last woken, so data it has not read yet (its
    /// client is slow) does not wake it again on every other thread's pass.
    pub(super) seen: (u32, bool),
}

impl SessionReaders {
    pub(crate) fn new(count: usize) -> Self {
        Self {
            count: AtomicUsize::new(count),
            tunnels: Default::default(),
            next_id: AtomicU64::new(0),
            watcher: AtomicU64::new(NO_WATCHER),
        }
    }

    /// Whether tunnel `id` is to watch the socket: it is the watcher, or there is
    /// none and it becomes it.
    pub(super) fn watch(&self, id: u64) -> bool {
        match self
            .watcher
            .compare_exchange(NO_WATCHER, id, Ordering::SeqCst, Ordering::SeqCst)
        {
            Ok(_) => true,
            Err(current) => current == id,
        }
    }

    pub(super) fn is_watcher(&self, id: u64) -> bool {
        self.watcher.load(Ordering::SeqCst) == id
    }

    /// A tunnel moving bytes reads the session anyway: it watches from now on.
    pub(super) fn take_watch(&self, id: u64) {
        self.watcher.store(id, Ordering::SeqCst);
    }

    /// Tunnel `id` ended: if it watched, wake them all, so one takes over.
    pub(super) fn give_up_watch(&self, id: u64) {
        if self
            .watcher
            .compare_exchange(id, NO_WATCHER, Ordering::SeqCst, Ordering::SeqCst)
            .is_ok()
        {
            for tunnel in self.lock().iter() {
                tunnel.waker.wake();
            }
        }
    }

    pub(crate) fn count(&self) -> usize {
        self.count.load(Ordering::SeqCst)
    }

    pub(crate) fn add_reader(&self) {
        self.count.fetch_add(1, Ordering::SeqCst);
    }

    /// One reader is done: the tunnels it took packets in for hear of them.
    pub(crate) fn remove_reader(&self) {
        self.count.fetch_sub(1, Ordering::SeqCst);
        self.wake_waiting(None);
    }

    pub(super) fn lock(&self) -> std::sync::MutexGuard<'_, Vec<WaitingTunnel>> {
        self.tunnels.lock().unwrap_or_else(|e| e.into_inner())
    }

    pub(super) fn new_id(&self) -> u64 {
        self.next_id.fetch_add(1, Ordering::Relaxed)
    }

    pub(super) fn wake(&self, id: u64) {
        if let Some(tunnel) = self.lock().iter().find(|tunnel| tunnel.id == id) {
            tunnel.waker.wake();
        }
    }

    /// Register a tunnel. `None` when no wake pipe could be made (out of file
    /// descriptors): it then polls, as before.
    pub(super) fn join(&self, channel: &ssh2::Channel) -> Option<(u64, wake::WakeReceiver)> {
        let (waker, receiver) = wake::pair().ok()?;
        let id = self.new_id();
        self.lock().push(WaitingTunnel {
            id,
            channel: channel.clone(),
            waker,
            seen: (0, false),
        });
        Some((id, receiver))
    }

    pub(super) fn leave(&self, id: u64) {
        self.lock().retain(|tunnel| tunnel.id != id);
    }

    /// Wake each tunnel, other than `except`, whose channel has more waiting
    /// than when it was last woken. Asking leaves the socket alone.
    pub(crate) fn wake_waiting(&self, except: Option<u64>) {
        for tunnel in self.lock().iter_mut() {
            if Some(tunnel.id) == except {
                continue;
            }
            let now = (tunnel.channel.read_window().available, tunnel.channel.eof());
            if now != tunnel.seen {
                let more = now.0 > tunnel.seen.0 || (now.1 && !tunnel.seen.1);
                tunnel.seen = now;
                if more {
                    tunnel.waker.wake();
                }
            }
        }
    }

    /// The tunnel read its channel: what is waiting now is old news to it.
    pub(super) fn caught_up(&self, id: u64) {
        if let Some(tunnel) = self.lock().iter_mut().find(|tunnel| tunnel.id == id) {
            tunnel.seen = (tunnel.channel.read_window().available, tunnel.channel.eof());
        }
    }
}

/// Waits of tunnels idle for over a second, for the live test of how often they wake.
#[cfg(test)]
pub(crate) static TUNNEL_WAITS: AtomicUsize = AtomicUsize::new(0);

/// A tunnel's place in its [`SessionReaders`], given up when it ends: before
/// its channel is freed, as the list holds a handle to it.
pub(super) struct TunnelSeat<'a> {
    pub(super) readers: &'a SessionReaders,
    pub(super) id: u64,
    pub(super) wake: wake::WakeReceiver,
}

impl Drop for TunnelSeat<'_> {
    fn drop(&mut self) {
        self.readers.leave(self.id);
        self.readers.give_up_watch(self.id);
    }
}

/// Whether the peer of a non-blocking socket has aborted the connection. macOS
/// goes on returning bytes it already had, so a failed read alone would not say.
pub(super) fn was_reset(socket: &TcpStream) -> bool {
    matches!(socket.take_error(), Ok(Some(_)))
        || matches!(
            socket.peek(&mut [0u8; 1]),
            Err(e) if !matches!(e.kind(), io::ErrorKind::WouldBlock | io::ErrorKind::Interrupted)
        )
}

/// Bridge a loopback TCP stream to `destination_host:destination_port`
/// through the jump host `gateway`. Returns the local end once the `direct-tcpip` channel
/// is open, so an SSH handshake on it cannot race the bridge. The jump host
/// session lives as long as the forwarder thread.
pub(crate) fn bridge_via_jump_host(
    gateway: &Endpoint,
    destination_host: &str,
    destination_port: u16,
    verbosity: u8,
) -> Result<TcpStream, String> {
    bridge_unless_cancelled(gateway, destination_host, destination_port, verbosity, None)
}

pub(super) fn bridge_unless_cancelled(
    gateway: &Endpoint,
    destination_host: &str,
    destination_port: u16,
    verbosity: u8,
    cancelled: Option<&AtomicBool>,
) -> Result<TcpStream, String> {
    let gateway_session = open_hop_unless_cancelled(gateway, "Jump host", verbosity, cancelled)?;
    let debug = SshDebug::new(verbosity, gateway.addr());
    // Past the jump host's login, so no port is open while that takes its time.
    let (stream, local_stream) = crate::ssh::proxy::loopback_pair()
        .map_err(|e| format!("Failed to connect inner SSH session: {}", e))?;
    let peer = local_stream
        .peer_addr()
        .map_err(|e| format!("Failed to connect inner SSH session: {}", e))?;

    let (ready_tx, ready_rx) = mpsc::channel::<Result<(), String>>();
    {
        let session = gateway_session.clone();
        let destination_host = destination_host.to_string();
        thread::spawn(move || {
            debug.at(1, || {
                format!(
                    "Opening a direct-tcpip channel to {}:{}.",
                    destination_host, destination_port
                )
            });
            // Blocking open (single channel, nothing else to stall), then
            // non-blocking for the forwarding loop.
            match session.channel_direct_tcpip(
                &destination_host,
                destination_port,
                Some((&peer.ip().to_string(), peer.port())),
            ) {
                Ok(channel) => {
                    debug.at(2, || format!("direct-tcpip channel open for {}", peer));
                    session.set_blocking(false);
                    // Nobody watches this session. Once the jump host dies under
                    // bytes waiting for its window, something has to go out for
                    // the operating system to give up on. No reply, so nothing
                    // piles up in libssh2.
                    session.set_keepalive(false, BRIDGE_KEEPALIVE_SECS);
                    let _ = ready_tx.send(Ok(()));
                    forward_bidi(
                        local_stream,
                        channel,
                        &session,
                        &SessionReaders::new(1),
                        &Traffic::default(),
                    );
                    // A close the jump host never answered keeps libssh2 from
                    // freeing the session until its socket is shut. Nothing
                    // else uses this session.
                    wake::shutdown(wake::fd_of(&session));
                }
                Err(e) => {
                    let _ = ready_tx.send(Err(format!("channel_direct_tcpip failed: {}", e)));
                    let _ = local_stream.shutdown(Shutdown::Both);
                }
            }
        });
    }

    let budget = CONNECT_TIMEOUT + Duration::from_millis(SESSION_TIMEOUT_MS as u64);
    match ready_rx.recv_timeout(budget) {
        Ok(Ok(())) => Ok(stream),
        Ok(Err(e)) => Err(format!("Target connect via jump host failed: {}", e)),
        Err(RecvTimeoutError::Timeout) => Err(format!(
            "Target connect via jump host timed out after {}s",
            budget.as_secs()
        )),
        Err(RecvTimeoutError::Disconnected) => {
            Err("Target connect via jump host failed: forwarder exited".to_string())
        }
    }
}
