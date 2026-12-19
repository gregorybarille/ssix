# Authentication

A credential logs in with a password, an SSH key or the SSH agent. Whichever it
is, a server can still ask questions of its own, which SSIX shows in the
terminal pane.

## How a login goes

1. SSIX asks the server which methods it accepts, as `ssh -v` shows at its start.
2. If the server accepts the credential's method, SSIX tries it. If not, the
   credential is skipped, so a saved password never reaches a server that
   refuses passwords.
3. A credential that never reached the server's judgement ends the login there
   with its own error: a missing key file, a wrong passphrase, an agent out of
   reach. Nothing the server could ask would help.
4. If the login is not finished and the server offers keyboard-interactive, SSIX
   asks you in the pane. This covers a server that takes nothing else, a second
   factor after an accepted first one, and a refused credential. After a refusal
   the prompt says what was refused, and if you cancel or answer wrongly the
   error still names it.

Without a pane to ask in, a refused credential is reported as refused. Only when
the server took the credential as a first factor, or takes nothing else, does the
message say that opening the connection as a shell would help.

Set the connection's verbosity to `-v` to see these steps in the Logs view.

A key file path may start with `~/`, which stands for your home folder, as in
`ssh -i ~/.ssh/id_ed25519`. The path is stored as typed and expanded at login.

A key SSIX generates (in the credential form) is readable only by you: mode 0600
on macOS and Linux. On Windows, where a file takes its folder's permissions, the
private key's inherited permissions are removed and only your account keeps access
(with `icacls`); if that fails, the key is not kept and the error says why. A disk
without permissions (FAT, exFAT, some USB drives and shares) therefore cannot hold a
generated key on Windows: pick a folder on the system disk.

## A connection without a credential

A direct connection can be saved with **Ask when connecting** in place of a
credential. Nothing is saved for its login: each time a terminal opens it, the
pane asks for a user name and a password, as PuTTY's `login as:` does. They are
asked by SSIX, not by the server, so nothing goes to the server until both are
typed; a blank user name is refused there.

- The password is tried as a password credential's would be (see above). A
  server that asks questions of its own still asks them in the pane after.
- What was typed is kept in memory for that terminal's reconnects, never
  written to disk or logged. A new terminal, or **Retry** after a failed login,
  asks again. Cancel closes the pane.
- Transfers, the Files view, commands whose results show in the app and the form's **Test** have no pane to ask
  in: they say the connection needs a saved credential.
- Jump hosts and forwards still need a credential.
- It is a choice saved with the connection (`ask_login`). A connection whose
  credential was deleted does not start asking: it says its credential is
  required, and its form opens on the empty picker.
- When the server refuses the password, the pane says it refused "the
  password"; a dropped shell that cannot log in again with what was typed
  stops, and **Retry** ends it and asks afresh rather than sending it again.

## SSH agent

Choose **SSH Agent** when creating a credential. It stores a username and
nothing secret. SSIX offers each key in the agent in turn until the server
accepts one. A server counts each refused key as a failed try, so an agent with
more keys than the server's `MaxAuthTries` can be cut off before the right one;
the error then says how many were refused. When the server takes a key as the
first step of several, SSIX stops offering keys, unless the next step is another
key. A keyboard-interactive step (`AuthenticationMethods
publickey,keyboard-interactive`) then asks in the terminal pane; any other step
ends the login with an error that names it, as a saved password never answers a
second step.

**Use one key** (optional) pins the credential to one key, as `ssh` does with
`IdentitiesOnly` and an `IdentityFile`. The list shows the keys the agent holds
(their comment and type, and the chosen key's `SHA256:` fingerprint, as
`ssh-add -l` prints it; for a certificate the fingerprint is that of the whole
certificate, which `ssh-add -l` does not show); **Refresh** reads it again after
an `ssh-add`. Reading the list signs nothing. The default, **Any key in the agent**, offers every key
as above. With one key chosen:

- Only that key is offered, so the agent's other keys never use up the server's
  `MaxAuthTries`.
- The credential stores the key's fingerprint, plus its comment to name it, and
  nothing secret.
- If the agent does not hold that key at login, the login fails with an error
  saying so. SSIX does not fall back to the other keys. In the form, a chosen key
  the agent does not hold is marked **(not in the agent)** and stays chosen.

SSIX finds the agent through `SSH_AUTH_SOCK`, or the OpenSSH agent service and
Pageant on Windows. An app started from the Dock or a desktop launcher may not
have `SSH_AUTH_SOCK` set even though your terminal does; see
[troubleshooting](troubleshooting.md#agent-login-fails).

## Agent forwarding

**Forward SSH agent (`ssh -A`)** in the connection form lets programs on the
server use your local agent while you are connected, for example to `git pull`
or reach another host without copying a key there. It is off by default and
applies only to that connection. It is offered for direct and jump host
connections. On a jump host connection the agent reaches the final target, not
the jump host.

**The trade-off:** the keys stay on your computer and cannot be read from the
server, but anyone with root on that server, or who controls your account there,
can ask your agent to sign while you are connected, and so log in as you
wherever those keys work. Enable forwarding only for servers you trust. To limit
what a compromised server could do:

- Hold only the keys you need: `ssh-add` a dedicated key rather than all of them.
- Add keys with `ssh-add -c`, so your agent asks you to confirm each use.
- Use a security key that requires a touch for each signature.

SSIX decides nothing about signing. It relays bytes between the server and your
agent, so the agent's own confirmation prompts and constraints still apply.

If the server refuses forwarding or the local agent is unreachable, the shell
still opens and the Logs view says why. A reconnected shell asks for forwarding
again, and `$SSH_AUTH_SOCK` on the server changes with it. Agent traffic going out
does not count towards the keepalive: only what arrives from the server shows it
is there.

Forwarding is not available on Windows: a connection that enables it logs a
warning and opens without it. **Copy SSH command** adds `-A` when forwarding is on.

## Keyboard-interactive (2FA, OTP)

The server's questions appear in the pane that is connecting, one round at a
time. A field the server marks as hidden shows dots and has no reveal button.
Empty answers are allowed, since some servers only want Enter.

- The terminals of a connection share one login, so a second one asks nothing, and
  neither does a command run with Results or the Files view while one is open
  ([session resilience](session-resilience.md#one-login-per-server)).
- Answers go to the server and nowhere else. They are not logged or saved, and
  are cleared from the form when sent.
- A saved password never answers a prompt on its own. It could be the wrong
  thing to send, and each wrong answer can count against the account.
- A wrong answer ends in the failure view with **Retry**, which asks again.
- A prompt never takes the keyboard from somewhere else, since what you are typing
  there could be a password. It takes the focus only from its own pane or when
  nothing has it, and when you switch to its tab. Otherwise it waits to be clicked
  on, and closing leaves the focus alone in the same way.
- **Cancel**, or closing the pane or tab, ends the connection attempt by closing
  its socket rather than sending blank answers, so it costs no failed attempt
  on a server that locks accounts.
- A prompt left unanswered for five minutes ends the attempt. Most servers give
  up sooner (OpenSSH's `LoginGraceTime` is two minutes).
- A server that goes silent during the exchange ends it too, after 15 s before
  its first question and 55 s after an answer, which leaves time to approve a
  push on a phone. Time spent on your answer never counts.

### During a reconnect

A dropped shell that needs answers asks again in the same pane
([session resilience](session-resilience.md) covers the rest of a reconnect).

- While the prompt is open it has the whole pane. The status bar and the terminal
  step aside, and both come back when it closes, with the scrollback intact.
- **Cancel** stops the reconnect but keeps the pane: the status bar shows
  "Authentication cancelled" with **Retry**, which asks again. On a first
  connection Cancel closes the pane, as there is nothing to keep.
- A wrong answer, or a prompt left open for five minutes, stops the reconnect the
  same way. Nothing asks again until you press **Retry**, so walking away from a
  dropped session cannot lock an account or fill the pane with prompts. A failed
  agent login stops it too.
- A server that goes silent mid-login, or a connection that closes before any
  question, does not stop it: that is the network failing again, so the reconnect
  tries again, and asks again once it gets through. A connection that closes once
  a question has been asked does stop it, since a server can hang up on a wrong
  answer.
- Closing the pane or tab, or anything else that ends the attempt, closes a
  waiting prompt within a moment.
- A prompt in a background tab or behind another view waits there. A key on its
  tab and on the **Terminals** entry in the sidebar shows that one is waiting, and
  it gets the keyboard when you go there.

Only a shell has a pane to ask in, so it is the only thing that can answer. The
shell of a jump host connection can ask for either hop, and the pane says which
host is asking. SCP, commands whose results show in the app, port forwards and the Files view refuse such a server with
a message saying so; use a key or the agent for those.

## FIDO2 security keys

A `sk-ed25519` or `sk-ecdsa` key works through the agent: load it with `ssh-add`
and use an SSH Agent credential. The agent does the signing, and SSIX waits up
to two minutes for it, enough for a touch. That wait does not count as the server
going silent.

libssh2's own agent login cannot carry such a signature: it drops the flags and
counter that end one, and the server rejects the result. So SSIX asks the agent
to sign over its socket and passes the answer on whole.

**How far this has been tested:** Docker cannot exercise a hardware key, and no
hardware key has been used with SSIX. The login is verified against a real
OpenSSH server with a software `sk-ed25519` key and a stand-in agent, which
checks the wire format but not a real device, its PIN or touch handling, or a
real agent's behaviour with one. Security keys in the agent are not supported on
Windows.

## Tests

- `e2e/specs/14-auth.spec.ts` runs the whole flow against a real `ssh-agent`
  (`e2e/helpers/ssh-agent.ts`), `server-a` and `server-e`.
- The Rust live tests are ignored by a plain `cargo test`. With `server-a` and
  `server-e` running on the default ports:

  ```sh
  SSIX_LIVE_SSH=127.0.0.1:2201 SSIX_LIVE_USER=usera SSIX_LIVE_PASSWORD=passa \
  SSIX_LIVE_RENEWS=127.0.0.1:2206 \
  SSIX_LIVE_PLATFORM=posix SSIX_LIVE_KBDINT_SSH=127.0.0.1:2205 \
  SSIX_LIVE_KBDINT_USER=usere SSIX_LIVE_KBDINT_PASSWORD=passe \
  cargo test live_ -- --ignored --test-threads=1
  ```

  CI sets only the `server-a` variables, so `live_keyboard_*` and `live_reopen_*`
  skip there and the spec above covers `server-e`, reconnects included.
- The second-factor test needs a server that takes a password and then a prompt.
  See `live_keyboard_interactive_as_second_factor` in
  `src-tauri/src/ssh/auth_prompt.rs` for the container to start.
