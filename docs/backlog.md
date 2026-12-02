# Backlog

Lesser notes left by the audit rounds of 2026-11-29 and 2026-12-01. The backlog was gone through item by item on 2026-12-02: what is fixed or found wrong is gone, and the numbers of what is left are kept. None is a confirmed "Must fix" under the stop rule in `AGENTS.md`; they are fixed when asked, not as a reason for a new audit.

- **Reproduced** means someone ran code that showed it. Everything else was found by reading and must be reproduced, or shown by a test, before the code is changed.
- Line numbers drift; search for the names given.
- Remove a note when it is fixed or found wrong.

## SSH core and host keys

2. A server that offers only certificate host keys cannot connect: libssh2 cannot check them (its `*-cert-v01` host key methods have no verify function). The error says so and is not retried. Studied on 2026-12-02: `russh` 0.65 can negotiate certificate host keys, but moving to it rewrites the whole SSH layer (weeks of work, a young library with many recent advisories). The smaller path is to patch libssh2's cert host key methods (OpenSSL backend) and check the CA in Rust with `ssh-key`, which would also let `@cert-authority` and `@revoked` lines count. Parked until a real user needs it.
8. After a partial publickey success (`AuthenticationMethods publickey,password`), the client asks the server again which methods are left (a "none" request), which OpenSSH counts as a failed try. Reproduced on a local sshd with `MaxAuthTries 1`: the login is cut. libssh2 1.11 throws away the failure reply that holds the method list, so the only way round is to try keyboard-interactive without asking, which changes the "refused" messages and cannot be tested without PAM. `ssh.rs` `authenticate`.
15. `ssh_connect` reads `data.json` on the async runtime thread before entering `blocking`. Not reproduced: no effect was seen, so the code is unchanged. `commands/ssh.rs` `ssh_connect`.

Small notes left by the fixes of 2026-12-02:

- When a hung log write later fails, the terminal can show two warnings; a failed log open is reported from the log thread, so its warning can land inside shell output; log entries still queued when the app quits are lost.
- A `known_hosts` line another process added between load and save, and that libssh2 refuses, is kept on save and then blocks connections with "unreadable at line N" (only when the cross-instance lock could not be had). Bytes that are not UTF-8 in `known_hosts` become U+FFFD on save.
- A session's log stops once it falls 8 MB behind its output (a slow but working network share under very fast output), where before the terminal slowed down instead.
- On Linux, Edit tries `$VISUAL` then `$EDITOR` before the desktop's text editor. A terminal editor that, with no terminal, neither exits nor opens a window within 3 s counts as opened, so nothing shows; vim gives up after about 2 s (each try adds that wait). `sftp/edit.rs` `LAUNCH_WAIT`.
- A folder listing reads on past the end until it sees two ends in a row; a server that rewinds a folder after its end would list forever. None known does. `sftp/browse.rs` `collect_entries`.
- A credential pinned to one agent key loses the pin if an older build saves the data file (it drops fields it does not know); the schema version was not raised for it.
- While settings failed to load (the banner shows), a sidebar reorder snaps back but its screen-reader message still says the view moved, and the layout toggles do nothing; the refusal goes only to the Logs view. `Sidebar.tsx`, `App.tsx`.
- Install key on a jump connection connects straight to the target, not through the jump host, so it only works when the target is reachable directly. New jump connections now offer it too. `ConnectionForm.tsx` `installTarget`.
- Listing the agent's keys gives up after 5 s, but an agent that never answers keeps that thread blocked until it does or the app quits (`agent.rs` `list_keys_within`).

Notes left by the review of 2026-12-02 (second round):

- **Windows: an idle session wakes every 5 ms.** `ssh.rs` `wake` (windows): `wait_ready` sleeps `min(timeout, 5 ms)` and `Waker` does nothing, so every shell, forward and transfer loop polls 200 times a second while idle, where Unix sleeps in `poll` until a socket or the wake pipe is ready. Not reproduced: found by reading, and no Windows machine was at hand to measure CPU or to run a changed loop. A fix: `WSAPoll` over the session's sockets plus a loopback UDP socket connected to itself as the waker (`Waker::wake` sends one byte, `WakeReceiver::drain` reads them), falling back to the 5 ms sleep when `WSAPoll` fails; tests for the `wake` contract that run on every system (a wake ends a wait early, a ready socket ends it, a timeout is kept). It changes the I/O loop of every session on Windows, so it wants a branch checked by the Windows CI job and a run of the real app there.
- A host key alias is not read from `~/.ssh/config` on import (`HostKeyAlias` is ignored like other directives), Install key does not use it (`ssh_keygen.rs`), and an older build that saves the data file drops it (as it does the pinned agent key).
- A changed host key shows as raw `HOST_KEY_MISMATCH …` text in the SCP dialogs, a script's result and Install key; only the failed terminal and a port forward's row offer **Trust new host key**.
- On Linux, when the desktop's text editor is started through `gtk-launch` or `gio launch` and then fails on its own, nothing shows: the launcher has already reported success. Not reproduced.
- When a git command is stopped at its deadline on Windows, `taskkill /T /F` ends it at once, so git cannot remove its `index.lock`; a later Sync then says so. Not run on Windows.
- On macOS, the whole live run (`cargo test live_ -- --ignored --test-threads=1`) fails the six idle checks in `ssh/tests/live_io.rs`: by then the test process burns two cores ("19.99 s of CPU in 10 s"). Reproduced on `main` at 1d6f98d; the `ssh::tests` live tests pass when run alone, so an earlier live test in another module leaves two threads spinning. Which one, and whether the app can do the same, is not known. CI (Linux) passes.
- The vendored `ssh2` (`src-tauri/vendor/ssh2`) is outside `cargo audit` and `cargo update`. Drop it when upstream stops unwrapping in `util::mkpath` (still there in 0.9.7).

## Storage, import, sync and backups

41. `update_credential`: a crash between the secrets write and the `data.json` write leaves new secrets under the old row. Not reproduced: it needs a crash failpoint. A fix would write old and new secrets together first, save `data.json`, then drop the old ones.

## Open question

In the install panel opened from the connection form, changing the form's Host keeps the one-time password already typed and follows the new host (`InstallKeyDialog.tsx`, asserted by `src/test/InstallKeyDialog.test.tsx`). While an install runs, the panel now keeps the host it started with; after that install fails, a retry still goes to that host until the form's Host is edited again. Kept as is unless decided otherwise.
