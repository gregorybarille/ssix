# Backlog

Lesser notes left by the four audit rounds of 2026-11-29 (PRs #107, #108, #109). None is a confirmed "Must fix" under the stop rule in `AGENTS.md`; they are fixed when asked, not as a reason for a new audit.

- **Reproduced** means a reviewer ran code that showed it. Everything else was found by reading and must be reproduced, or shown by a test, before the code is changed.
- Line numbers are those of commit `fcc20b6` and will drift.
- Remove a note when it is fixed or found wrong.

## Look at first

1. **Agent with more keys than the server allows tries.** With 8 agent keys and `MaxAuthTries 6`, the server disconnects before the right key is offered, and the error says none of the 8 keys was accepted. There is no way to pick an agent key. `src-tauri/src/agent.rs` `offer_keys`. Reproduced.
2. **Git sync writes through a symlink.** A commit on the sync remote that replaces `.ssix-sync` with a symlink makes the next sync write its three files into the linked folder, with no question. Needs push access to the user's own repo. Fix: refuse when `.ssix-sync` or a generated file is a symlink, checked after the pull. `src-tauri/src/commands/git_sync.rs:692`. Reproduced.
3. **A backup dated in the future stops automatic backups.** After a clock jump, or with an archive copied in, `is_due` stays false until that date passes, with no message. `src-tauri/src/backup.rs:474`. Reproduced.
4. **Settings revert after a race.** An outside settings write (a sidebar reorder) within the 300 ms debounce after a panel edit is not adopted by the panel, so the next panel edit writes the old value back. Fix: `queueSave` marks dirty only the keys it was given. `src/components/SettingsPanel.tsx:49-52`, `:120-128`. Reproduced.
5. **Servers with certificate-only host keys cannot connect.** libssh2 fails the handshake with "Unable to exchange encryption keys", and the retry list treats that as retryable. `src-tauri/src/reconnect.rs`. Reproduced.
6. **One bad `known_hosts` line blocks every connection.** A malformed line or one over 4091 bytes makes the whole file unreadable; the error names the file but not the line. `src-tauri/src/known_hosts.rs`. Reproduced.
7. **Extra round trip per upload.** The sync probe added in #109 costs one call per uploaded file. Caching the answer per session would remove it for folder uploads. `src-tauri/src/commands/sftp/transfer.rs` `stage_upload`.

## SSH core and host keys

8. A `known_hosts` file with CRLF line ends (hand-edited) makes every recorded host fail with "is not base64". It fails closed; trimming `\r` in `recorded_keys` would fix it.
9. `@revoked`, `@cert-authority`, wildcard and negated lines in `known_hosts` are kept on save but never honoured. Only matters for hand-edited files; the docs could say so.
10. Comment and blank lines in `known_hosts` are dropped at the next save.
11. Host names are matched with their case (`Alpha` and `alpha` are two hosts); OpenSSH lowercases.
12. A connection host is only checked for being non-empty. A host containing `,` or starting with `#` is now refused at connect ("cannot be recorded under that host name"); applying `ssh_config::valid_host` on save would say so earlier.
13. The second `list_auth_methods` after a credential in `ssh.rs` `authenticate` may count as a failed try on OpenSSH, costing one of `MaxAuthTries` before a keyboard-interactive second factor.
14. If another instance is frozen while holding `known_hosts.lock`, each handshake waits the full 2 s in turn. `known_hosts.rs:58-65`.
15. Backup and restore take only the in-process `known_hosts` lock, not the cross-instance one. `backup.rs:154`.
16. A shell that ended with over 1 MB unacknowledged, on a server that closed TCP, can start a reconnect instead of closing. `ssh.rs:1629-1633`.
17. On Disconnect, if the channel close cannot be written within 2 s, libssh2 keeps the session memory. Shutting the socket first, as the watchdog path does, avoids it. `ssh.rs:1593-1596`.
18. `is_shell_safe` lets a host or user begin with `-`, so `%h` can read as an option to the proxy program. OpenSSH refuses such names. `proxy.rs:29-34`.
19. The proxy stderr logging thread lives as long as any process holds the pipe (for example `ssh` with ControlPersist). `proxy.rs:239-243`.
20. `ssh_connect` reads `data.json` on the async runtime thread before entering `blocking`. `commands/ssh.rs:294`.
21. The session log is written on the shell worker, so a hung log folder (network mount) freezes that terminal's output. `ssh.rs:1297`.
22. On older Windows, a connection named like `NUL.prod` or `CON.x` gives a session log file whose name is a device name. Not verified on Windows.

## File transfer and Files view

23. Two uploads to the same name running at once both pass the conflict check, so the second replaces the first without asking. `transfer.rs:897` `run_upload`.
24. A folder upload onto a symlink to a folder asks "already exists and is replaced", then merges into the linked folder. `transfer.rs:903`.
25. A server sending a directory entry with an empty name cuts a listing, a folder download or a delete walk short with no error (ssh2 `readdir`). Hostile or broken server only.
26. Confirming Discard on an edit while its upload runs can still commit that upload. `edit.rs:453-512`.
27. On Linux, Edit hands the copy to `xdg-open`, so Edit on a `.jar` or `.html` starts a runtime or a browser. Documented in `docs/sftp.md`.
28. A malformed sync reply leaves libssh2 waiting, so the next file's probe waits out the 30 s timeout. Hostile or broken server only; ends in a failed upload.
29. `keep_attributes` copies setuid/setgid bits from the replaced file onto the new content when the uploader owns the file.
30. After a connection switch with an edit open, the edit panel shows only the remote path while the header shows the new server. The upload goes to the right host. `sftp/EditPanel.tsx:85-86`.
31. The "Replace X?" question does not name the server.
32. After a typed folder fails, the path field keeps the typed text while rows, New folder and drops use the previous folder. `sftp/FilePane.tsx:164-165`.
33. Names and typed paths are trimmed, so a name with leading or trailing spaces cannot be typed, and Rename submitted unchanged on `"a "` renames it to `"a"`. `sftp/FileDialogs.tsx:17-21`.
34. The conflict confirm can appear over an open delete confirm, so a click aimed at "Delete" could land on "Replace". `sftp/FileDialogs.tsx:99`.
35. `mkdir` reads the pane's path at submit time, so a folder made while a slow listing loads lands in the folder still shown. `useSftpStore.ts:489-492`.

## Storage, import, sync and backups

36. The live config reached through a symlink or a `..` path is treated as another file, so hosts are stored expanded and `HostName %h…` applies twice at connect. Fix: compare canonical paths. `import_config.rs:218`. Reproduced.
37. `Include conf.d/*/` reads nothing in `ssh`, but the app drops the slash and reads the files. Reproduced; unlikely config.
38. Git sync exports `proxy_command`, `login_command` and `extra_args` as they are; `docs/git-sync.md` only warns about scripts and snippets.
39. `without_url_credentials` leaves `https://user:pa/ss@host/r` unredacted (a raw `/` in the password; such a URL is invalid). `git_sync.rs:718`.
40. `data.json` read-modify-write has no cross-instance lock.
41. `save_settings` replaces the whole settings object, so a second instance with stale settings reverts the first one's changes.
42. `save_settings` does not check `font_size`, `theme` or `default_open_mode`; a connection's `color`, `extra_args` and `tags` have no length limit.
43. `generate_ssh_key` does not refuse control characters in `comment`; a newline would make a two-line public key.
44. `write_key_files` leaves the private key on disk when the `.pub` write fails; the "refuse to overwrite" check is `exists()` followed by a rename.
45. A temp file stranded by a crash outside the data folder is never cleaned up; the one that matters is `.id_ed25519_*.tmp.*` in `~/.ssh` (0600, holds a private key).
46. `update_credential`: a crash between the secrets write and the `data.json` write leaves new secrets under the old row.
47. `split_secrets` accepts an empty password when `keep_secrets` is false; only the frontend checks this.
48. `apply_update` cleans an orphaned private credential for `credential_id` only, not the gateway one (the frontend never creates one today).
49. A `data.json` from a newer build that adds an enum variant would fail to parse instead of opening read-only. Hypothetical until such a variant exists.
50. A single log message has no length cap; only the entry count is bounded. `logs.rs`.
51. Stale comments: `apply_fields` in `connections.rs` says it leaves the folder alone; the `Agent` doc in `models.rs` may say "not implemented yet".

## Forms, panels and lists

52. Install panel on a jump connection prefills the stored mirrored host, not the target being edited, and is never offered on a new jump connection. `ConnectionForm.tsx:707-708`, `:789`.
53. Editing the form's host while an install runs makes the panel show the new host, and the success line then appears beside it. `InstallKeyDialog.tsx:152-158`.
54. In `ConnectionForm` and `CredentialForm`, a save that finishes after another item was opened closes that item's form, and a refused save's error stays visible on the next item.
55. An uncommitted tag in `TagInput` survives an item switch that causes no blur, and is added to the next connection.
56. Focus then blur on a Settings text field with no change still writes settings and shows "Settings saved!".
57. While script X runs, script Y's area shows "Running..." and a Cancel button that cancels X. `views/ScriptsView.tsx:149-152`, `:283`.
58. If `get_settings` fails once at startup, a later layout toggle or sidebar reorder saves defaults over the stored settings. `App.tsx:342-354`, `Sidebar.tsx:211`.
59. Enter in the snippet palette or Connect Picker does not check `isComposing`, so confirming an IME composition may choose the active row. `hooks/useListboxNavigation.ts:54`.
60. The placeholder pane id uses `Date.now()`; two connects to one connection in the same millisecond would share it. No UI path does this. `useTerminalsStore.ts:158-159`.
61. Copied `ssh` command for a jump host with a proxy command is wrong when the user's proxy command contains `$`, a backtick or a trailing backslash. `lib/ssh-command.ts:86-93`. Reproduced in `/bin/sh`.
62. Same lines: a `%` in the jump host (IPv6 zone id) is not doubled inside the nested `ProxyCommand`.

## Open question

In the install panel opened from the connection form, changing the form's Host keeps the one-time password already typed and follows the new host (`InstallKeyDialog.tsx:150-158`, asserted by `src/test/InstallKeyDialog.test.tsx`). Kept as is unless decided otherwise.
