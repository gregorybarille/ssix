# Port Forwards

SSIX runs the three forwards OpenSSH has. All three authenticate to an SSH
server with the connection's SSH server credential, and open no shell.

| Kind (`data.json` value) | `ssh` equivalent | Listens on | Each connection goes to |
|---|---|---|---|
| Local forward (`port_forward`) | `ssh -L` | `<bind address>:<local port>` here | the remote host, dialled by the SSH server |
| Remote forward (`remote_forward`) | `ssh -R` | the SSH server's loopback, `<remote port>` | the local target, dialled by this machine |
| Dynamic forward (`dynamic_forward`) | `ssh -D` | `<bind address>:<SOCKS port>` here | whatever the SOCKS client asks for, dialled by the SSH server |

In the connection form, pick **Port forward** as the type, then its **Kind**: Local
unless you change it. The **?** beside Kind says what each one is for. **+ Forward**
opens the form there.

Forwards are started and stopped from the Port forwards view, or with Connect
on the connection. Starting one that is already running or starting only
brings it into view. Starting one that was just stopped shows Connecting until
the previous attempt has given back its port, rather than failing to bind.
Deleting a connection stops its forward first.

The SSH server can be an alias from `~/.ssh/config`, as for any connection (see
[Aliases when connecting](ssh-config-import.md#aliases-when-connecting)).

## Where A Forward Listens

- Local and dynamic forwards listen on their **Bind Address**. Empty means
  `127.0.0.1`, which other machines cannot reach. It takes an IP address, IPv4 or
  IPv6, and the form and the backend both refuse a name, because a name that
  resolves to a public address would open the forward to the network unseen.
  `0.0.0.0` means every network, and an address this computer does not have fails
  the start with the system's error.
- A forward has no password of its own, so anyone who can reach its address can
  use it, and a SOCKS forward becomes an open proxy to whatever the SSH server can
  reach. The form warns about any address that is not loopback, and once saved
  the forward carries an **open to the network** mark on its row in Connections
  and in Port forwards (there a yellow triangle beside the name, with the words on
  hover). There is no list
  of this computer's addresses to choose from: type the one you want.
- A remote forward asks the server for `localhost`, which is what `ssh -R`
  sends when it is given no address. The port is on the server's loopback
  unless the server's `GatewayPorts yes` overrides that. There is no field to
  choose another address. For `localhost` sshd binds both `127.0.0.1` and `::1`
  and reports success if either works, so a port taken on only one of them
  starts normally and is reachable only on the other, as with `ssh -R`.
- The server decides whether a remote forward may listen at all. A refusal
  (`AllowTcpForwarding`, a port already taken, a privileged port) fails the
  start with "refused to listen on port N", and the row shows it.

## The SOCKS5 Proxy

A dynamic forward accepts "no authentication" only, and the `CONNECT` command
with an IPv4, IPv6 or domain address. Names are resolved by the SSH server,
so names only it can resolve work, and the proxy looks nothing up on this
machine.

| Situation | Reply |
|---|---|
| Connected | `0x00` succeeded |
| The server's sshd forbids it (`administratively prohibited`) | `0x02` not allowed |
| The destination could not be connected to | `0x05` connection refused |
| No answer from the server within 15 s, or a host name that can never resolve (empty, spaces, not UTF-8) | `0x04` host unreachable |
| `BIND` or `UDP ASSOCIATE` | `0x07` command not supported |
| Unknown address type | `0x08` address type not supported |
| Anything else | `0x01` general failure |
| The client offers no "no authentication" method | method reply `0xFF`, then close |

SSH reports every failed dial as "connect failed" with no finer reason, so a
refused port, an unknown name and an unreachable host all reply `0x05`.

## What The Row Shows

A forward's right-click menu (or its **⋯**, or `Shift+F10` / `Menu` on its row)
has **Connect** while it is not running, **Disconnect…** while it is (**Cancel**
while it connects), then Copy SSH command, Edit…, Clone… and Delete…: the menu
the same forward has in Connections, without Move to folder…. The play button
says **Connect** and the stop button **Disconnect…**, as the menu does.

The rows take the keyboard as in Connections: `Tab` enters the list on one row,
`↑` / `↓` (and `←` / `→` in tiles) move between forwards, `Enter` starts the one focused, `Space` picks it or lets
it go, and `Delete` (`Cmd+Backspace` on macOS) asks to delete it. Forwards are
also picked with a click, Ctrl-click (Cmd-click), Shift-click, or Ctrl+A
(Cmd+A): with two or more, **Actions** beside the count has **Connect…**, and
on one of them the play button and `Enter` start them all after asking, a
right-click or `Shift+F10` opens the menu of them all, and `Delete` asks to
delete them all. A right-click on a forward not picked picks it alone first.

| Status | Meaning |
|---|---|
| Not connected (grey) | Not running; a forward that was stopped comes back to this |
| Connecting (amber, spinning) | Authenticating, or waiting for the server to accept the port. The button is **Cancel** (✕), which stops it without asking |
| Connected (green) | Listening |
| Error connecting (red) | It never started; a line under the row says why. When the SSH server's host key has changed, it shows the new fingerprint and **Trust**, which trusts it and starts the forward again (see [Host Key Has Changed](troubleshooting.md#host-key-has-changed)) |
| Connection lost (red) | It ran and then ended on its own; a line under the row says why |

A forward that is not running shows the play button (**Connect**); a double-click on its row starts it too, and leaves a running one as it is. A running one shows the stop button (**Disconnect**), which asks first because it drops every client. A connecting one shows a spinner and a ✕ button (**Cancel**), so it never looks like either.

A row is the name with the kind of forward, and under it where it listens, where it
goes, the SSH server and the credential. **Connecting…**, a running forward's speed and
the open to the network triangle show beside the name, so starting or stopping one never
moves the rows under it; only an error adds a line. There is nothing to expand. As tiles,
the SSH server and the credential have a line of their own, which says **Connecting…** or
the speed instead while there is one to say.

A running forward's row also shows its speed each way, measured over about a
second. Up is what goes to the SSH server and down is what comes from it, for
every kind: on a remote forward, what your local target answers counts as up.

Beside the speed is how many clients are connected; resting the pointer there shows how
much has gone up and down since the forward started. Why the last client could not be
served shows under the row. One client failing, for example a destination that refuses, does not end the forward.

These count the bytes a tunnel carries, not SSH's own overhead, and not a SOCKS
client's handshake with SSIX. There is no view of individual packets.

Both red states offer the start button again. Forwards do not reconnect on
their own.

The frontend hears about a forward in two ways:

- `ssix:forward:status:{id}` events carry the client count, client errors and
  traffic, with a `traffic` event about once a second while bytes move, and one
  at zero when they stop (idle clients send none)
  (`ForwardStatus` in `src-tauri/src/forwards.rs`, mirrored in
  `src/store/usePortForwardsStore.ts`). Events are not buffered, so one sent
  before the store subscribes is missed; the next one corrects the count.
- How it ended travels on the session's output channel like a shell's: an
  `error` if it was not asked to stop, then `closed`. The channel buffers until
  the store attaches, so a forward that ends straight away is still reported.

## How A Forward Ends

However it ends, its one supervisor thread does the same, in this order:
closes the port so nobody new arrives, shuts down every client's socket so they
stop tunnelling, gives them up to 3 s to close their channels, closes the
session, and reports.

Reloading the main window (Ctrl+F5 or Shift+F5 on Windows; F5 alone does nothing) ends every forward, as it ends its
terminals and every Files session: the new page knows none of them, and a
forward would keep its port. Forwards belong to the main window; a detached
window reloading leaves them running.

While no client is connected nothing else reads the session, so the supervisor
watches its socket:

- A connection that closes or resets is noticed at once.
- Every 30 s it also asks the server something, whether clients are connected or
  not. Three requests in a row without an answer end the forward, each waiting
  up to 15 s, so a session that goes silent is given up on within about 75 s. A
  short outage does not end it.
- A client's channel open that the server leaves unanswered for 15 s is not
  counted by itself. It may only be a destination the server is still trying to
  reach, since sshd answers an open only once its own connection attempt ends.
  New opens wait instead, and the request goes out at once, which a stream of
  opens would otherwise hold up. That includes an open that was already queued
  behind the one that timed out: it waits for the request too. If the server answers, the opens go on and
  nothing is counted. If not, it counts as a missed request, and the requests
  follow one another as above.

The request opens a channel of a type no server implements
(`ssix-probe@ssix.invalid`) and counts the refusal as an answer. `ssh2` offers
no way to send a global request, and libssh2's own keepalive does not wait for a
reply. A server that disconnects on an unknown channel type, against the
protocol, would end its forwards at the first request. This interval is fixed:
it does not read the connection's keepalive setting.

## Limits

- **1024 clients per forward at once.** The count starts when a client is accepted,
  so it includes clients still in their SOCKS handshake (10 s for the whole of it)
  or waiting for a channel, which the row's client count does not. A client above it is closed straight away
  with no SOCKS reply, the forward stays up, and a line under the row says "Closed a new
  client: this forward already serves 1024, its limit" as the last client error. A
  client the system will not give a thread to is treated the same way.
- **Open files.** Each client uses two file descriptors. At startup on macOS and
  Linux SSIX raises its soft limit to 10240, or the hard limit if that is lower, and
  programs it starts inherit that. If the raise is refused, the Logs view says so.
  If descriptors (or the system's socket buffers) still run out, the forward keeps
  running and its current clients are not touched: a line under the row says "Could not
  accept a new client", and new clients are served again once a descriptor is free.
  A client arriving meanwhile waits on Linux and is closed by the system on macOS.
  A client that fails on its own while it is accepted (it reset while queued, or a
  firewall refused it) is dropped, and the forward goes on.
- **One channel open at a time per session.** libssh2 keeps the state of an open
  on the session, so concurrent opens would get each other's replies. They are
  queued, which means a destination the server takes long to answer holds up
  other clients of the same forward, for up to 15 s each. Several unreachable
  destinations can therefore delay the others by several times 15 s, and a
  confirmation that arrives after its 15 s leaves a channel open on the server
  until the session ends.
  An open waiting for its reply looks again every 10 ms, as a busy client does: a
  client reading the same socket usually takes the reply in first, without waking it.
- **Closing is not half-closing.** When a client closes its side, the channel
  closes in both directions, so a protocol that keeps reading after sending EOF
  loses the rest. This is how `forward_bidi` has always worked.
- **A stalled tunnel waits, as with `ssh -L`.** A client that stops reading, such
  as a paused download or `curl --limit-rate`, slows the server down through the
  SSH window for as long as it likes, at no CPU cost, and neither direction holds
  up the other. Waiting costs nothing either once the server side has sent
  everything and ended while the client still has data to take. Only the forward's probes judge the session. So a client that
  closes normally while nothing on the server takes its last bytes keeps its
  tunnel, and its count in the view, until the server takes them or the forward
  stops. A client that aborts ends it at once. Stopping a forward can take up to
  3 s for such a client.
- **Idle clients sleep.** Clients share one SSH socket, and the thread that reads
  it can take in another client's packet without the socket waking the owner. So
  only one client, the one that last carried bytes, sleeps on the socket; the
  others sleep on a wake pipe of their own. Whichever thread reads the session
  then wakes just the clients it took data in for. An idle client still looks
  again every 250 ms, in case a wake was missed. Measured with eight idle SOCKS
  clients beside a busy download: from about 3,000 wake-ups in 5 s to about 130,
  and a line the server pushes every second still arrives within a few
  milliseconds. With 300 idle clients beside a download, in a debug build: from
  about 320% of a core to about 105% (the download alone takes about 60%); with
  300 idle clients and nothing else, from about 13% to 10%. If a client cannot
  get a wake pipe (the process is out of file descriptors), it falls back to looking on a timer: every 10 ms with 2 to 15
  clients, then 10 ms more per 8 clients, up to 250 ms; a client that carried
  bytes in the last 10 s keeps the 10 ms wait. On Windows a wait
  without a wake socket is at most 5 ms.
- **A remote forward polls while it has clients.** New connections arrive over
  the session itself, and reading one client's data can pull in the next one
  without the socket waking anyone, so the supervisor looks every 20 ms instead
  of the 250 ms a local or dynamic forward uses.

## For Contributors

`ssh2` frees a channel without taking the session's lock (`ChannelInner`'s
`Drop`), although `libssh2_channel_free` sends packets. On a session several
threads use, this corrupts the stream: sshd logs `Bad packet length` and
`Connection corrupted`, then drops the session and every client on it. Any
channel on a shared session must therefore end in `free_channel`, which holds the
lock for the drop. `Hub::tunnel` keeps its own handle across `forward_bidi` so
its free is the last one.

The live tests need a real sshd and are ignored by default. With server-a up:

```bash
cd src-tauri
SSIX_LIVE_SSH=127.0.0.1:2201 SSIX_LIVE_USER=usera SSIX_LIVE_PASSWORD=passa \
  SSIX_LIVE_PLATFORM=posix cargo test --lib forwards::live -- --ignored --test-threads=1
```

`live_concurrent_socks_clients_get_their_own_destinations` is the test that
catches a channel freed without the lock. It fails most runs rather than every
run, so run it several times after touching this code, and check the server's
log for the two messages above.

OpenSSH's `PerSourcePenalties` refuses a source that keeps connecting without
authenticating, with "Not allowed at this time". A test that uses sshd itself as
a destination counts towards this, so tests keep such connections few.

`e2e/specs/16-forwards.spec.ts` covers the three kinds through the UI, and
`e2e/specs/05-port-forward.spec.ts` a local forward and its port freed on reload.

Closing the window or quitting asks first while a forward runs. A forward uses
the connection's proxy command, Host Key Alias and verbosity, like a shell.

## Troubleshooting

- **"refused to listen on port N"**: see Where A Forward Listens. On the server,
  `ss -ltn` shows what holds the port.
- **SOCKS client gets `0x02`, or a local forward's clients are dropped at once**:
  the server has `AllowTcpForwarding no`, or a `PermitOpen` that excludes the
  destination.
- **SOCKS client gets `0x05`**: the destination is not reachable from the SSH
  server. Names are resolved there, not here.
- **A remote forward cannot be reached from other machines**: it listens on the
  server's loopback; see Where A Forward Listens.
- **"Could not accept a new client: Too many open files"**: SSIX or the system has no file
  descriptor free. See Limits. Close clients or other forwards, and check
  `ulimit -Hn` if it happens well below 10240 open files.
- **"Closed a new client: this forward already serves 1024"**: see Limits.
- **"Connection lost" or "stopped responding"**: the session died; the forward
  has already closed its port. Start it again once the server is back.
