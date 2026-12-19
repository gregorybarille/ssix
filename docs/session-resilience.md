# Session resilience

Keepalive, auto-reconnect and session logs for shell sessions (direct and
jump host connections).

**Port forwards are out of scope.** A forward keeps its own session, does not
reconnect and writes no log, whatever these options say. It checks that its
session is alive on its own schedule ([forwards.md](forwards.md)).

Settings → Sessions holds the defaults. A connection's form can override the
keepalive, auto-reconnect and logging; the number of attempts and the log
folder are global, and a connection set to reconnect uses that number even with
the global switch off.

| Setting | Default | Per connection |
|---|---|---|
| Keepalive interval | 30 s (0 turns it off, 3600 at most) | `keepalive_interval` |
| Auto-reconnect | on | `auto_reconnect` |
| Reconnect attempts | 5 (1 to 20) | no |
| Share one login per server | on | no |
| Session log | off | `log_session` |
| Close a terminal when its shell exits | off | no |
| Session log folder | `session-logs/` in the data folder | no |

A stored setting outside these limits (a hand edit, a restored backup, an older
build) goes back to its default when SSIX loads it, as does any other setting a
save would refuse, so it never blocks saving an unrelated one such as the theme.

A connection's keepalive field takes whole seconds from 0 to 3600. Anything
else stays as typed, with "Enter whole seconds from 0 to 3600" under it (letters:
"Enter a number, or leave it empty"), and the connection is not saved until it is
fixed. Emptied, the connection follows the app setting.

## One login per server

A second terminal to a connection opens on the login of the first, as with OpenSSH's
`ControlMaster`: no new login, no one-time code again, and at 50 ms of delay about 0.1 s
instead of 0.5. Nothing is needed on the server.

- **Which terminals share.** Those of one address, user, secret, jump host, proxy
  command, host key alias, extra arguments, verbosity and keepalive. Terminals opened
  together wait for the first one's login. A connection saved without a credential still
  asks for the user name and password in each pane.
- **A command run with Results** uses the login a terminal has open to that connection: no
  login, no code asked again. **Stop** ends that command only, and a terminal closed meanwhile
  leaves it running. With no terminal open, or on a server that takes no more on that login,
  it logs in on its own as before.
- **The Files view** browses on it too, and copies small files and saves edits on it. Copies
  of bigger files log in on their own, so that they do not hold up typing.
- **Which do not.** A connection that forwards the SSH agent and port forwards each log in on
  their own. **Open with a new login**, in the
  menu of a connection with a terminal open, does so for one terminal and its reconnects:
  after a change of the user's groups, say, which the server reads at login. Settings ›
  Sessions turns sharing off.
- **Closing one** leaves the others alone. The login ends with its last terminal.
- **A lost link** is lost for all of them. Each one reconnects as below, on one new login.
- **A server that refuses one more** (OpenSSH takes 10 per login, `MaxSessions`) gets a new
  login, without a word. So does one that does not answer within 3 seconds. One that hangs
  up when asked, as some devices do, is not asked again until SSIX restarts: that first
  time costs the terminal that was open its connection, and what ran in it.
- **Typing beside a terminal that prints without end** stays quick: what the server may send
  ahead follows the speed of the link, instead of the 2 MB of a login of its own.
- **Typing beside a big paste** on a slow link waits for at most 64 KB of it, or twice that
  on Linux, once a second terminal has joined: one that was always alone on its login pastes at full speed. The terminals
  send in turn, one packet each, so the paste lets the key through. Through a jump host more of
  the paste can be on its way.
- **A server that hangs up while a paste is half sent** ends the terminal at once, shared or
  not. What was still to read counted as a sign of life.

## Keepalive

While a shell is open, SSIX sends an SSH keepalive every interval and asks the
server to answer, like `ssh -o ServerAliveInterval`. A connection that stays
silent for **three intervals** counts as lost, so at the default a dead
connection is noticed within about 90 seconds. An interval of 1 s counts as
2 s, the shortest libssh2 sends at.

An SSH server has to answer these, but a rare one does not. On such a server
an idle session counts as lost after three intervals, and the message says what
to do: set that connection's keepalive to 0.

With keepalive off, a network that silently drops packets is noticed only when
something is written and the operating system gives up on it, which can take
many minutes. A server that closes the connection is noticed either way.

A proxy command can hide a drop the same way. OpenBSD `nc`, the `nc` of Debian
and Ubuntu, stays alive after the server closes the connection, until something
is written to it. Through such a proxy, a cut connection is noticed at the next
keepalive or keystroke, not at once. It does not outlive the session: when a
session closes or reconnects, SSIX stops the proxy command and everything it
started, including each part of a pipeline and the `wsl.exe` and `nc` of **Through
WSL**.

A jump host connection sends its keepalives to the target, through the tunnel,
so it also notices a dead jump host.

The interval in use is read when a session connects, and again at each
reconnect.

## Big pastes

A paste can be far larger than a program takes at once: the server holds about
2 MB for a program that is not reading, and the rest waits in SSIX. Waiting costs
no CPU and has no time limit, so a paste into a program that sleeps for a minute
simply arrives afterwards, and output and keepalives go on meanwhile. As with
`ssh`, what you type next queues behind the paste, Ctrl+C too.

Only the keepalive decides that a server is gone. With keepalive off, a paste into
a dead connection waits until the operating system gives up on it. What was still
unsent when a session drops is discarded, like
anything else typed then: it is not sent to the new shell.

## Fast output

A program can print faster than the terminal can show it, and the terminal throws
away what it is given above 50 MB. So SSIX stops reading once about 1 MB has been
sent to a terminal and not processed yet, and carries on as it catches up. The
server feels this as a slow connection and the program slows down, as under any
terminal, and no output is lost.

Everything else goes on during the pause: keepalives, typing, resizing. Ctrl+C
reaches the program at once. What the program had already printed still has to
scroll past, about 1 MB at most.

If the shell ends during a pause, the session closes, even when the server hangs
up before the keepalive gets its answer: an ended shell is not a lost network, so
it is not reconnected. When the server hangs up that fast, the output still
waiting to be read is lost with the connection.

A terminal off screen goes on processing what it is sent, so a program printing in
a hidden tab is not held up by that. If the whole window is hidden and the system
slows it down, the program slows with it, and a session whose terminal has not
appeared yet keeps only the last 4 MB of output instead of waiting.

## Auto-reconnect

A session counts as dropped when its connection fails under a live shell: a
read or write error, a failed keepalive, or too long a silence. It reconnects
**in the same tab**: the session keeps its id and the terminal keeps its
scrollback, with the failure and `[SSIX] Reconnected.` marked in it.

Attempts wait 2, 4, 8, 16 and 32 s, doubling up to 60 s. A status bar at the
top of the pane shows the attempt and the countdown, with **Cancel**. The
Logs view has a line for each step.

**Cancel** does not wait for a running attempt. The attempt stops before it logs
in, while a login prompt waits and before it runs the login command, and if it
got further, its shell is closed.

The count survives a reconnect until the new shell has stayed up for a minute,
so a server that accepts the login and drops it straight away uses up the
attempts instead of being retried forever. **Retry** starts the count over.

It never retries:

- **a failed login or a changed host key.** Anything but a known network
  failure stops the retries at once (the allow-list is `RETRYABLE_ERRORS` in
  `src-tauri/src/ssh/reconnect.rs`), so a server is never hammered with a bad
  password, and a changed key is never quietly tried again;
- **a session that was closed**: closing the pane or tab, or a shell that ended
  by itself, such as `exit`, or a program killed on the server;
- **after Cancel, or when attempts run out.**

Once it stops, the bar shows why, with **Close**, **Edit** (the connection) and
**Retry** (one more attempt), on one line; for a changed host key, **Close** and
**Trust** only. The pane stays until you close it. With auto-reconnect off, a dropped
session goes straight to this state.

**Edit** keeps the session and its scrollback: save, go back to
Terminals and press **Retry** to use the new values.

### A shell that ended by itself

After `exit`, or when the server closes the shell, the terminal prints
"Connection closed." and a bar along the top of the pane says **Connection to
_name_ closed**, with **Reconnect** and **Close terminal**. Nothing is asked: the
pane stays, with what it showed, until you choose. It is the same however the
shell ended: `exit` with any status, from a script or typed, a shell killed or
replaced by a program that ended, or one that leaves on Ctrl+C. What is typed
into the pane afterwards goes nowhere, except **R**, which reconnects like the
button (the terminal must have the keyboard; Ctrl+R and the like do nothing).
**Reconnect** opens a new shell
in the same pane, which starts empty (the scrollback of the shell that ended goes
with it). Closing the pane, or its tab, asks no question either, since no shell is
left to end; a tab with another pane still live asks about that one.

With **Close a terminal when its shell exits** on (Settings → Sessions), the
pane closes by itself instead when the shell exited on its own: `exit`, `logout`,
Ctrl+D, or a program that took the shell's place and ended. The pane still stays,
as above, when:

- the shell was **killed** by a signal, or the server hung up without saying how
  the shell ended;
- the shell exited with an error **before any key was pressed** in it. That is a
  login command that failed, or an account with no shell, and closing the pane
  would take the message with it. Once a key was pressed the status no longer
  matters: `exit` after a command that failed carries that command's status, and
  the pane closes all the same. Text that broadcast input typed into the pane
  counts as pressed there; keys pressed while it was reconnecting do not, and a
  shell that came back after a drop starts with no key pressed.

The last pane of a tab takes the tab with it. With the last tab gone, the app goes
to Connections if Terminals was on screen, and stays where it is otherwise. A server that sends no exit status
at all counts as a clean exit.

Each attempt reads the connection and its credentials again, so a password or
host edited meanwhile applies, and a deleted connection stops the retries. The
choice of whether to reconnect and how many times is read when the session
drops.

The new shell is a **new login**: nothing that ran in the old one comes back,
its environment variables are set and the login command runs again, at the
folder the shell was opened in (the connection's remote path, or the folder a
shell was opened at from Files). To keep programs across a drop, run them in `tmux` or `screen` on the server: **Keep
with tmux** beside the connection's Login Command fills in
`tmux new-session -A -s ssix`, so each reconnect joins the session it left.

**Keystrokes typed while disconnected are discarded**, because replaying them
into a new shell could run something you no longer want. The terminal is reset
out of any full-screen program on a drop, so the error and the scrollback stay
readable.

## Session logs

With logging on, what a session prints goes to a new file:

```text
<log folder>/<connection name>_<YYYYMMDD-HHMMSS-mmm in UTC>_<session id start>.log
```

- The default folder is `session-logs/` under the SSIX data folder (`~/.ssix`,
  or `SSIX_DATA_DIR`). A custom folder must be an absolute path.
- A file holds the raw terminal stream, as `script(1)` would, including escape
  sequences: `less -R` reads it well. Lines of SSIX's own, such as a lost
  connection or a reconnect, start with `[SSIX <time>]`.
- A session keeps one file across reconnects.
- **On Unix the folder is created as 0700 and each file as 0600.** The default
  folder is set back to 0700 if it was loosened; a folder you picked keeps its
  permissions, and its files are still 0600. On Windows, logs inherit the
  folder's access rules, and those of the default folder keep them to your user.
- A connection name can never leave the folder: anything but letters, digits,
  `-`, `_` and `.` becomes `_`. A name Windows keeps for a device (`CON`, `PRN`,
  `AUX`, `NUL`, `COM1`-`COM9`, `LPT1`-`LPT9`, in any case, with or without an
  extension) gets a leading `_`, on every system, so a log never opens a device.
- The log is written on a thread of its own, so a slow or hung log folder (a
  network share, say) never holds up the terminal. A short stall is taken up;
  if the log falls 8 MB behind, logging stops for that session.
- If a log cannot be created or written, the session carries on without it and
  says so in the Logs view at once, and in the terminal once, with the shell's next
  output (a session that prints nothing more shows it in the Logs view only).

> **Warning: a log can capture secrets.** Your keystrokes are not logged, but
> everything the remote prints is, and that includes anything it echoes: a
> password typed where the terminal echoes it, a token printed by a command, a
> secret shown by `cat` or `env`. Turn logging on only where that is acceptable.

Logs are never rotated or deleted by SSIX, are not part of backups, and are not
exported by Git Sync. Clean up the folder yourself. Logging decisions are made
when a session opens: changing the settings does not affect open sessions.

## Known limits

- libssh2 keeps each keepalive answer in memory until the session ends, about
  100 bytes each: some 300 KB a day per session at the default interval.
  Reconnecting or reopening a session frees it.
- A server that ends a shell and hangs up in one go can lose its last output:
  libssh2 fails the read before those bytes can be read. The session still
  counts as ended by the server and does not reconnect.
- A connection whose login needs a one-time code cannot reconnect unattended:
  each attempt asks in the pane and waits for you. Cancelling, a wrong answer or
  five minutes without one stops the retries and leaves **Retry**
  ([details](auth.md#during-a-reconnect)).
- A network loss during a login is retried only while nothing secret has gone
  out: a connection that fails before the password or key is sent, or before a
  keyboard-interactive question. Once the password or key is on its way, a
  connection that closes or a reply that takes over 15 s stops the retries and
  leaves **Retry**. It can be a server hanging up on a wrong password or still
  checking it, and sending it again could lock an account or send another push.
  So a network that fails in that moment, one round trip long, still needs **Retry**.
- A connection that closes once a keyboard-interactive question has been asked
  stops the retries the same way: it cannot be told from a server hanging up on a
  wrong answer. An agent login that closes while keys are being offered stops too,
  because that is how `MaxAuthTries` ends. A server that goes silent during a
  keyboard-interactive or agent login is retried: nothing is sent again without
  you, or only public keys are.
- On Windows a session waits on its socket as on other systems; only where a
  loopback UDP socket cannot be opened does it look again every 5 ms.
