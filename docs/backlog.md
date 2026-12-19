# Backlog

Lesser notes left by the audit rounds since 2026-11-29. The backlog was gone through item by item on 2026-12-02: what is fixed or found wrong is gone, and the numbers of what is left are kept. None is a confirmed "Must fix" under the stop rule in `AGENTS.md`; they are fixed when asked, not as a reason for a new audit.

- **Reproduced** means someone ran code that showed it. Everything else was found by reading and must be reproduced, or shown by a test, before the code is changed.
- Line numbers drift; search for the names given.
- Remove a note when it is fixed or found wrong.

## SSH core and host keys

Gone through again on 2026-12-15, after the architecture refactors: every name a note points at was checked against the code, ten notes were fixed or found already fixed and are gone, and the paths below are the current ones. What is left needs one of: a patched libssh2 (2, 8, the keepalive replies), a machine this was not run on (Windows, macOS), a running app to see it (the pane and picker notes, the moved-terminal notes), a crash failpoint (41), or was left by judgement, as its note says.

2. A server that offers only certificate host keys cannot connect: libssh2 cannot check them (its `*-cert-v01` host key methods have no verify function). The error says so and is not retried. Studied on 2026-12-02: `russh` 0.65 can negotiate certificate host keys, but moving to it rewrites the whole SSH layer (weeks of work, a young library with many recent advisories). The smaller path is to patch libssh2's cert host key methods (OpenSSL backend) and check the CA in Rust with `ssh-key`, which would also let `@cert-authority` and `@revoked` lines count. Parked until a real user needs it.
8. After a partial publickey success (`AuthenticationMethods publickey,password`), the client asks the server again which methods are left (a "none" request), which OpenSSH counts as a failed try. Reproduced on a local sshd with `MaxAuthTries 1`: the login is cut. libssh2 1.11 throws away the failure reply that holds the method list, so the only way round is to try keyboard-interactive without asking, which changes the "refused" messages and cannot be tested without PAM. `ssh/auth.rs` `authenticate`.

Small notes left by the fixes of 2026-12-02:

- Not reproduced, read only: a port forward whose server hangs up without resetting the connection, with a tunnel's packet half sent, may go unnoticed until the keepalive, as a terminal did. A terminal now asks the socket (`wake::hung_up`); tunnels do not.
- The send queue kept short for typing on a shared login (64 KB) stays short once the other terminals have gone: a paste on a far link is then slower than on a login never shared, until the next login.
- Log entries still queued when the app quits are lost. Left by judgement: on a working disk the queue is empty within milliseconds, so only a slow or hung log folder has any, and waiting for it would hold up every quit by as long as it hangs.
- A `known_hosts` line another process added between load and save, and that libssh2 refuses, is kept on save and then blocks connections with "unreadable at line N" (only when the cross-instance lock could not be had). Reproduced on 2026-12-03 and left by judgement: such a line can only be a hand edit (another SSIX writes what libssh2 wrote), it blocks the next load whether or not this save runs, and dropping it would throw that edit away. The error names the line.
- A session's log stops once it falls 8 MB behind its output (a slow but working network share under very fast output), where before the terminal slowed down instead.
- On Linux, Edit's **Editor** tries `$VISUAL` then `$EDITOR` before the desktop's text editor. A terminal editor that, with no terminal, neither exits nor opens a window within 3 s counts as opened, so nothing shows; vim gives up after about 2 s (each try adds that wait). `commands/sftp/edit.rs` `LAUNCH_WAIT`.
- Listing the agent's keys gives up after 5 s, but an agent that never answers keeps that thread blocked until it does or the app quits (`ssh/agent.rs` `list_keys_within`).

Notes left by the review of 2026-12-02 (second round):

- On Linux, when the desktop's text editor is started through `gtk-launch` or `gio launch` and then fails on its own, nothing shows: the launcher has already reported success. Not reproduced.
- When a git command is stopped at its deadline on Windows, `taskkill /T /F` ends it at once, so git cannot remove its `index.lock`; a later Sync then says so. Not run on Windows.
- The vendored libssh2 (`src-tauri/vendor/libssh2-sys`) is outside `cargo audit` and `cargo update` too, and others have proposed fixes for two of its three faults upstream ([#2754](https://github.com/libssh2/libssh2/pull/2754), [#2763](https://github.com/libssh2/libssh2/pull/2763), both open on 2026-12-17). A weekly workflow (`vendored-libssh2.yml`) fails when a newer `libssh2-sys` is out; the folder's `README.md` says how to drop the copy then.
- The vendored `ssh2` (`src-tauri/vendor/ssh2`) is outside `cargo audit` and `cargo update`. Drop it when upstream stops unwrapping in `util::mkpath` (still there in 0.9.7) and gives access to the channel under an `Sftp`, which `commands/sftp/pipeline.rs` writes to.

Notes left by the audit fixes of 2026-12-03:

- A Git Sync remote with a port and an `@` later in its path (`https://host:8443/team@x/r`) is shown and exported as `https://x/r`: it reads the same as a password holding `/` after digits, and hiding a password wins. Never passed to git. `git_sync.rs` `without_url_credentials`.
- A crash between claiming a backup name and writing it leaves a 0-byte `ssix-backup-*.zip`; it is hidden for its first minute (another instance may be writing it), then listed as broken until deleted. On Windows the rename over the claimed file can fail with access denied while another process holds it open (the same pattern as `data.json`). `storage/backup.rs`.
- Not reproduced (audit of 2026-12-03, round 3): a settings preview that keeps an old value after a change. Left as it is until a test shows it.
- Without a `HostName`, a host stops when an `Include` that may apply to it is past the 64-file or 1 MiB limit; `ssh` would read it. `ssh_config.rs`.

Notes left by the backlog fixes of 2026-12-03:

- A `HostKeyAlias` added to `~/.ssh/config` for a host already imported does nothing on re-import: the alias is not part of the dedupe signature, so the host counts as existing (and two config hosts that differ only by alias count as one). Reproduced on 2026-12-03 and left by judgement: import only adds, so with the alias in the signature the host would still not be updated (it would be a "name clash" skip instead), and every connection given an alias in SSIX, as the changed-host-key error advises, would stop matching its config host, so a host of another name at that address would be offered again as a second connection. The fix is a re-import that updates. `ssh_config/import.rs` `signature`.
- Install key from an unsaved form records the target's key under the form's alias even if that alias is never saved.

Notes left by the audit of 2026-12-04:

- A shell's keepalive asks for a reply, and libssh2 keeps every reply (a 1-byte `REQUEST_FAILURE`) in the session's packet list until the session ends: `_libssh2_channel_read` skips them without freeing them, and `channel_eof`, `channel_read` and `window_read` walk the whole list on each call. Reproduced on 2026-12-04 against server-b: after about 120 replies, one `channel.eof()` took 152 ns instead of 24 ns (about 1 ns per reply kept); without keepalives it stayed at 25 ns. At the default 30 s that is about 3 µs per call after a day and 20 µs after a week, per open tab, plus a small allocation per reply (worst at the 2 s minimum: 43,200 a day). Left out of the fix batch because the only ways round it change how every shell notices a dead server: send keepalives without a reply and prove liveness by opening a channel of an unknown type inside the shell's non-blocking loop (as `forwards.rs` `Uplink::probe` does), or patch libssh2 to drop an unawaited reply (it is vendored by now). `ssh/shell.rs` `start_shell`, `run_io_loop`.

Notes left by the secret store reviews of 2026-12-07 (not reproduced, traced only):

- On macOS, restoring an unencrypted backup over a damaged live file writes the backup's secrets unencrypted (they were unencrypted in the backup); the next start offers a master password again.


Notes left by the more-panes work of 2026-12-07:

- Opening the tab bar's New menu and choosing a split while the connect picker is still fading out from the last choice opens no picker: seen in E2E spec 29 (`e2e/specs/29-windows.spec.ts`, which now waits for the picker to go). Two quick New tab choices should do the same, so it is not from the layout tree. `useDialogsStore` `openPicker`, `ConnectPicker.tsx`.
- Not reproduced, traced only: while a divider is dragged, a pane two levels deep may show a scrollbar for one frame on WebViews with classic scrollbars (Windows), because the ResizeObserver delivers the slot before the terminal; `overflow-hidden` on the terminal container in `Terminal.tsx` would avoid it. The divider's grab area also covers the outer 4px of such a scrollbar.


Notes left by the folder size review (2026-12-07, not reproduced):

- A cancel sent before a size walk has taken its stop flag (the walk's command body has not started yet) stops nothing, and the walk then holds up the server pane's next listing until it ends. Timing only; a person can hardly hit it. Taking the flag before the command goes async would close it. `commands/sftp/browse.rs` `sftp_folder_size`.
- A server whose listing describes a link to a file by its target gets that target's bytes counted: only links to folders are checked with `lstat`, to keep one round trip per file off the walk. OpenSSH describes the link itself. `commands/sftp/browse.rs` `size_remote`.
- On Windows, whether `DirEntry::metadata` follows a junction was not checked; a junction followed would be counted in the folder's size. `commands/sftp/browse.rs` `size_local`.

Notes left by the audit of 2026-12-07:

- A tunnel whose far end is done, and whose client has data left to take, no longer watches the session socket (it could not read it, and span a CPU core). When it is the session's only tunnel and it has nothing to send, packets that come meanwhile (a server's keepalive, say) wait until the client reads on or the forward's next probe, 30 s at most. While its client drains, each refill takes the watch and gives it up again, which wakes the session's other tunnels (about 32 times at most). Not taking the watch at all once the far end is done would end that. Two rarer cases cost a tunnel one 250 ms wait: the look at the far end's close reads the socket, and a packet it takes in for another tunnel on an idle pass is not announced; and another tunnel's send filling the socket makes a tunnel waiting on its window give up the watch for one pass. `ssh/tunnel.rs` `forward_bidi`, `done_reading`.
- A run with Results beside a terminal on a Windows host takes the host for `cmd` when the probe of its shell gets no answer in 5 s; a host whose shell is PowerShell then reports exit code 1 for any failure. Read only, not reproduced.
- Stop on a login with no channel left logs in for the stop command inside the run, which adds that login's time to the cancel.
- Files on a terminal's login: a file whose close got no answer in time is let go of, and from then on the SFTP channel cannot be shut down either (`ssh2` refuses while a file holds it), so it stays open on the server until the login ends. Read only, after a call past its time limit.
- Files on a terminal's login: a call past its time limit with a packet of its own half sent waits up to 60 s more, then ends the login (the terminals log in again). That end has no test of its own, for its length; that the wait is for its own packet only is tested.
- A window adjust for the SFTP channel's ignored error output, sent by whichever thread reads (`packet.c`), counts as the Files view's own: if it is left half sent when Files goes, the login ends where another reader could have finished it. Needs `sftp-server` to write to its error output. Read only.
- libssh2 answers a channel request it does not know (`packet.c`, `CHANNEL_FAILURE`) from a buffer on its stack: left half sent, nobody can finish it and nobody counts it as theirs. Read only, from before the shared login.
- A keepalive sent when the socket had room may still be cut short by a terminal filling it in between, as in the terminals (`send_due_keepalive`); only the sender's next keepalive finishes it. Read only.
- Files on a terminal's login waits up to 10 ms more per answer that another thread took in (no seat among the readers, unlike a run). Not measured on long recursive deletes.
- libssh2's `sftp_init`, when the subsystem fails after its channel opened, frees that channel in a loop on `EAGAIN` under the session's lock: on a shared login the terminals wait for that close to go out. Read only.
- A run beside terminals: a window adjust its own read left half sent is not counted as its own before a stop (tried, not reproduced); libssh2 clears the outbound flag when any channel meets a closed window, so a half-sent packet can read as none (vendored `channel.c`). Read only.
- Copies of bigger files in the Files view log in on their own. Terminals, runs with Results and browsing share one ([session-resilience.md](session-resilience.md#one-login-per-server)); a big copy on it would compete with typing.
- A folder's small files get their modification time in the same round trip as their contents. A server that does a file's requests out of order, which the SFTP drafts do not allow, can leave the time of the copy on some (shown on a made-up server only; OpenSSH and SFTPGo keep the order). A step of its own for it would cost every file a round trip. `commands/sftp/transfer.rs` `SmallUpload`.
- A tunnel's connections open one at a time, as libssh2 keeps one open under way per session: 20 at once took 2.3 s at 50 ms (OpenSSH 0.2), and a destination that never answers holds the others up to 15 s. It needs a patched libssh2. `forwards.rs`.
- A key typed in the moment a moved terminal waits for its scrollback is kept and sent after, in the form of a terminal without modes, but for the cursor keys (arrows, Home, End), which are put in application cursor mode's form when the program asked for it. A paste of one character or of one escape sequence is sent as the key it looks like (one line break as Enter), and typed text of several characters at once (an input method) as a paste: telling them apart needs pastes marked at their source. `terminal/pasteGuard.ts` `keepUntilModes`.
- A moved terminal released without its scrollback (it did not come in 10 s, or the old window could not send it) never learns the shell's modes: a scrollback that comes later is thrown away (`OutputSink.release`), and every later paste of several lines goes out without brackets. Traced, not reproduced; it was so before input was kept. `services/windowMove.ts`, `terminalOutput.ts`.
- A paste shaped exactly like an answer of xterm's (a color, a DECRQSS reply) that lands while the scrollback is being read (tens of ms for a full one) goes on as typed keys; in vim that is an edit one can undo. Keys kept for a shell that dropped and came back during the wait go to the new shell. `terminal/pasteGuard.ts` `ANSWER`.

Notes left by the review of 2026-12-13:

- On Windows, a proxy command whose server stops reading (frozen, not closed) can outlive its session: the thread that ends it is blocked writing to the command's stdin, and a blocked pipe write has no portable way out there. The command and its three threads stay until the command exits or the app quits (`stop_all`). Fixed on macOS and Linux (`ssh/proxy.rs` `write_to_command`, `reset_on_close`); not run on Windows.

Notes left by the review of 2026-12-16 (traced, not reproduced):

- **Close the terminal if it succeeds** still counts after its command failed: typing `exit` later, with a last status of 0, closes the pane. Leaving it out once the user typed would break a command that asks for a `sudo` password. `terminal/endedShell.ts` `shellEnded`.
- A long command's mark can come though its end was seen: when the tab is left within the 200 ms the prompt is given to settle, or when the shell setup says it ended and the prompt itself takes over a second to show. `terminal/commandWatch.ts`.
- **Copy last output** reads a `!` in single quotes as text, as bash and zsh do; tcsh and csh expand it there too, so in them `echo '!!'` is copied as typed though the shell ran something else. Read only (review of 2026-12-18). `lib/commandWatch.ts` `recalls`.
- **Copy last output**: on a connection slower than 200 ms, a key typed just before the prompt shows could cost the copied command its first letter (not reproduced). `lib/commandWatch.ts` `end`.
- **Copy last output** stops following a prompt with no `@` after a bare `#` or `$` (`#` to `/ #`) until Enter on an empty line: `/ # ` reads exactly as output `/ ` with no line break and then the known `# `, and taking it for a prompt would learn such output as one. Reproduced on 2026-12-18 and left by judgement. After output with no line break behind a short prompt or one with a clock, the next command is refused too (reproduced): taking the last line entered behind such a prompt for the command also takes a line typed in a program whose prompt ends like the shell's (`postgres=# ` after `# `, `other:~$ ` after `$ `), which gives a wrong command where "unsure" is right now. Not reproduced: output such as `me@x.com` behind `$ `, or a lone `1` before a clock (`9:59`), learned as part of the prompt. `lib/commandWatch.ts` `canEndWith`.
- A run history file that cannot be parsed is not listed, though it counts for the limits; with no other run, **Clear…** is greyed out while the file stays on disk. Files are written whole, so it takes a damaged disk or a newer SSIX. `commands/run_history.rs` `list`.

## Storage, import, sync and backups

Notes left by the review of the import from other programs (2026-12-18):

- PuTTY's folder mode reads every file in the folder, of any extension, up to the 16 MiB limit: PuTTY and KiTTY session files have no extension to tell them by, and a file that is no session becomes a skipped row; a large one can use up the 16 MiB, and the sessions after it are then reported as not read. Left: only a folder picked by mistake does this, and the notice says what was left.

41. `update_credential`: a crash between the secrets write and the `data.json` write leaves new secrets under the old row. Reproduced (2026-12-19) with a panic injected into the `data.json` save: the row keeps its old username, the secrets file holds the new password. Left: the fix (write the new secrets beside the old, save `data.json`, then drop the old) needs secrets keyed by something other than the credential id, a new id or a version on every edit, which reaches connections, Git Sync's merge by id and backups; the window is one save, and the user sees the edit did not stick and makes it again.

## Audit rounds 4 and 5 (2026-12-20)

Left by the owner's rule (no confirmed must-fix left); reproduce before changing code.

Frontend:

- **Deleting many connections saves `data.json` once per connection** when the Undo time runs out (`useUndoDeleteStore` `commit`): 1000 connections are 1000 saves and 1001 list updates (reproduced with a mocked `invoke`), several seconds during which saves and closing the window wait. Fix: one `delete_connections(ids)` in a single `with_data_mut`.
- The Delete buttons of folder rows (`FolderTree.tsx`) and backup rows (`BackupsList.tsx`) are red all the time; the backup row's Delete is a `ghost` beside an outlined Restore…. Read only.
- `SavedLogins`' disabled button is named "Forget the null remembered Git logins…" while the count is unknown.
- Copy SSH commands from a group fails without a message.
- `BulkEditDialog` checks `ids.includes` for every connection on each render (1000 × 1000 at most).
- The import preview and the transfer list do not draw through `useFirstScreen`.
- Deleting the only credential while a key is being installed with it; "Install" beside "Install public key…" in wording; the transfer list's Clear is labelled "Clear finished".
- `cancelRun` does nothing before `begin_script_run` has answered.

Backend:

- **A remote forward's accept loop has no limit per pass** (`forwards.rs` `Incoming::accept_all`, the `Ssh` branch), unlike local and SOCKS forwards (`ACCEPT_BATCH`): a server opening channels faster than one pass handles them keeps Stop from being seen, and each refused channel above the cap sends a status event (`Hub::turn_away`). Read only.
- A key path is not checked when a credential is saved, and `~\` is not expanded on Windows (`ssh_config.rs` `expand_tilde`): a relative or `~\` path saves, then fails at every connect. Read only.
- On Windows, a key path naming a named pipe (`\\.\pipe\…`) may read as a file to the round-4 check. Not run.
- Key install judges its 64 KB cap after lossy UTF-8 decoding (`ssh_keygen.rs`): a rare false error.
- Bulk edit accepts a private credential's id; `run_short` has no deadline of its own; WinSCP import defaults.
- Smaller: a `urn:uuid:` run id makes a `:` file name on Windows (the page only sends ids SSIX made); a connection's unknown `color` hides its tag's color; `verbosity` is not bounded at the IPC boundary; `connect_unless_cancelled` leaves a password prompt open after a cancel.

Tests:

- Flaky, seen once (PR #290, run 50554789610): `live_sftp_queued_transfers_share_their_logins` counted 6 logins for 24 queued uploads, more than `MAX_ACTIVE`; it passes otherwise. Not looked into: it may be a real extra login when many copies start at once (a kept copy login, or one replaced after it died). `commands/sftp/live_tests.rs`.
- Spec 20's copy toast can fail when WebKitGTK refuses `navigator.clipboard.writeText` (NotAllowedError); the failure now reports `document.hasFocus()`. Copying through the backend would need a new dependency (`tauri-plugin-clipboard-manager` or `arboard`), the owner's choice.
