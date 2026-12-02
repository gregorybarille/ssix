# Backlog

Lesser notes left by the four audit rounds of 2026-11-29 (PRs #107, #108, #109). The seven listed first were fixed the same day and are gone from this list. None is a confirmed "Must fix" under the stop rule in `AGENTS.md`; they are fixed when asked, not as a reason for a new audit.

- **Reproduced** means a reviewer ran code that showed it. Everything else was found by reading and must be reproduced, or shown by a test, before the code is changed.
- Line numbers are those of commit `fcc20b6` and will drift.
- Remove a note when it is fixed or found wrong.

## SSH core and host keys

1. There is no way to pick one agent key. With more keys than the server's `MaxAuthTries`, the login is cut off before the right one; the error says so since the fix of 2026-11-29, but the only ways out are fewer keys in the agent or a key credential.
2. A server that offers only certificate host keys cannot connect: libssh2 cannot check them. The error says so and is not retried.
3. A `known_hosts` file with CRLF line ends (hand-edited) makes every recorded host fail with "is not base64". It fails closed; trimming `\r` in `recorded_keys` would fix it.
4. `@revoked`, `@cert-authority`, wildcard and negated lines in `known_hosts` are kept on save but never honoured. Only matters for hand-edited files; the docs could say so.
5. Comment and blank lines in `known_hosts` are dropped at the next save.
6. Host names are matched with their case (`Alpha` and `alpha` are two hosts); OpenSSH lowercases.
7. A connection host is only checked for being non-empty. A host containing `,` or starting with `#` is now refused at connect ("cannot be recorded under that host name"); applying `ssh_config::valid_host` on save would say so earlier.
8. The second `list_auth_methods` after a credential in `ssh.rs` `authenticate` may count as a failed try on OpenSSH, costing one of `MaxAuthTries` before a keyboard-interactive second factor.
9. If another instance is frozen while holding `known_hosts.lock`, each handshake waits the full 2 s in turn. `known_hosts.rs:58-65`.
10. Backup and restore take only the in-process `known_hosts` lock, not the cross-instance one. `backup.rs:154`.
11. A shell that ended with over 1 MB unacknowledged, on a server that closed TCP, can start a reconnect instead of closing. `ssh.rs:1629-1633`.
12. On Disconnect, if the channel close cannot be written within 2 s, libssh2 keeps the session memory. Shutting the socket first, as the watchdog path does, avoids it. `ssh.rs:1593-1596`.
13. `is_shell_safe` lets a host or user begin with `-`, so `%h` can read as an option to the proxy program. OpenSSH refuses such names. `proxy.rs:29-34`.
14. The proxy stderr logging thread lives as long as any process holds the pipe (for example `ssh` with ControlPersist). `proxy.rs:239-243`.
15. `ssh_connect` reads `data.json` on the async runtime thread before entering `blocking`. `commands/ssh.rs:294`.
16. The session log is written on the shell worker, so a hung log folder (network mount) freezes that terminal's output. `ssh.rs:1297`.
17. On older Windows, a connection named like `NUL.prod` or `CON.x` gives a session log file whose name is a device name. Not verified on Windows.

## File transfer and Files view

18. Two uploads to the same name running at once both pass the conflict check, so the second replaces the first without asking. `transfer.rs:897` `run_upload`.
19. A folder upload onto a symlink to a folder asks "already exists and is replaced", then merges into the linked folder. `transfer.rs:903`.
20. A server sending a directory entry with an empty name cuts a listing, a folder download or a delete walk short with no error (ssh2 `readdir`). Hostile or broken server only.
21. Confirming Discard on an edit while its upload runs can still commit that upload. `edit.rs:453-512`.
22. On Linux, Edit hands the copy to `xdg-open`, so Edit on a `.jar` or `.html` starts a runtime or a browser. Documented in `docs/sftp.md`.
23. A malformed sync reply leaves libssh2 waiting, so the next file's probe waits out the 30 s timeout. Hostile or broken server only; ends in a failed upload.
24. `keep_attributes` copies setuid/setgid bits from the replaced file onto the new content when the uploader owns the file.
25. After a connection switch with an edit open, the edit panel shows only the remote path while the header shows the new server. The upload goes to the right host. `sftp/EditPanel.tsx:85-86`.
26. The "Replace X?" question does not name the server.
27. After a typed folder fails, the path field keeps the typed text while rows, New folder and drops use the previous folder. `sftp/FilePane.tsx:164-165`.
28. Names and typed paths are trimmed, so a name with leading or trailing spaces cannot be typed, and Rename submitted unchanged on `"a "` renames it to `"a"`. `sftp/FileDialogs.tsx:17-21`.
29. The conflict confirm can appear over an open delete confirm, so a click aimed at "Delete" could land on "Replace". `sftp/FileDialogs.tsx:99`.
30. `mkdir` reads the pane's path at submit time, so a folder made while a slow listing loads lands in the folder still shown. `useSftpStore.ts:489-492`.

## Storage, import, sync and backups

31. The live config reached through a symlink or a `..` path is treated as another file, so hosts are stored expanded and `HostName %h…` applies twice at connect. Fix: compare canonical paths. `import_config.rs:218`. Reproduced.
32. `Include conf.d/*/` reads nothing in `ssh`, but the app drops the slash and reads the files. Reproduced; unlikely config.
33. Git sync exports `proxy_command`, `login_command` and `extra_args` as they are; `docs/git-sync.md` only warns about scripts and snippets.
34. `without_url_credentials` leaves `https://user:pa/ss@host/r` unredacted (a raw `/` in the password; such a URL is invalid). `git_sync.rs:718`.
35. `data.json` read-modify-write has no cross-instance lock.
36. `save_settings` replaces the whole settings object, so a second instance with stale settings reverts the first one's changes.
37. `save_settings` does not check `font_size`, `theme` or `default_open_mode`; a connection's `color`, `extra_args` and `tags` have no length limit.
38. `generate_ssh_key` does not refuse control characters in `comment`; a newline would make a two-line public key.
39. `write_key_files` leaves the private key on disk when the `.pub` write fails; the "refuse to overwrite" check is `exists()` followed by a rename.
40. A temp file stranded by a crash outside the data folder is never cleaned up; the one that matters is `.id_ed25519_*.tmp.*` in `~/.ssh` (0600, holds a private key).
41. `update_credential`: a crash between the secrets write and the `data.json` write leaves new secrets under the old row.
42. `split_secrets` accepts an empty password when `keep_secrets` is false; only the frontend checks this.
43. `apply_update` cleans an orphaned private credential for `credential_id` only, not the gateway one (the frontend never creates one today).
44. A `data.json` from a newer build that adds an enum variant would fail to parse instead of opening read-only. Hypothetical until such a variant exists.
45. A single log message has no length cap; only the entry count is bounded. `logs.rs`.
46. Stale comments: `apply_fields` in `connections.rs` says it leaves the folder alone; the `Agent` doc in `models.rs` may say "not implemented yet".

## Forms, panels and lists

47. Install panel on a jump connection prefills the stored mirrored host, not the target being edited, and is never offered on a new jump connection. `ConnectionForm.tsx:707-708`, `:789`.
48. Editing the form's host while an install runs makes the panel show the new host, and the success line then appears beside it. `InstallKeyDialog.tsx:152-158`.
49. In `ConnectionForm` and `CredentialForm`, a save that finishes after another item was opened closes that item's form.
50. An uncommitted tag in `TagInput` survives an item switch that causes no blur, and is added to the next connection.
51. Focus then blur on a Settings text field with no change still writes settings and shows "Settings saved!".
52. While script X runs, script Y's area shows "Running..." and a Cancel button that cancels X. `views/ScriptsView.tsx:149-152`, `:283`.
53. If `get_settings` fails once at startup, a later layout toggle or sidebar reorder saves defaults over the stored settings. `App.tsx:342-354`, `Sidebar.tsx:211`.
54. Enter in the snippet palette or Connect Picker does not check `isComposing`, so confirming an IME composition may choose the active row. `hooks/useListboxNavigation.ts:54`.
55. The placeholder pane id uses `Date.now()`; two connects to one connection in the same millisecond would share it. No UI path does this. `useTerminalsStore.ts:158-159`.
56. Copied `ssh` command for a jump host with a proxy command is wrong when the user's proxy command contains `$`, a backtick or a trailing backslash. `lib/ssh-command.ts:86-93`. Reproduced in `/bin/sh`.
57. Same lines: a `%` in the jump host (IPv6 zone id) is not doubled inside the nested `ProxyCommand`.

## Left by the audit of 2026-12-01

Not reproduced on real code, or not worth the change; line numbers of commit `274bff5`.

58. Closing the window asks nothing, while closing a tab or an edit panel does: an edit saved in the editor but not uploaded is lost with its local copy, and every shell closes. A close-requested listener with a `<ConfirmDialog>` would ask; Cmd+Q on macOS needs the Rust side too. `TitleBar.tsx:69-86`, `lib.rs:133-139`.
59. An upload over a file owned by someone else sets owner and group in one call, which fails as a whole, so `www-data:www-data 0660` may become `you:you 0660`. Retrying with the group only would keep it. Needs a second account on a server to reproduce. `transfer.rs:1286-1318`.
60. After one tunnel open times out, opens already queued each wait their own 15 s before the probe is asked, so with 20 queued a forward stays green for minutes instead of the 75 s in `docs/forwards.md`. Shown in a scaled model only. `forwards.rs:679-737`.
61. A drag whose pointer release is lost drops on the next click. Reproduced with synthetic events only. `usePointerDrag.ts:113-137`.
62. Stopping a script frees the channel right after the stop command is sent; on a Windows server the stop may not finish. `remote_script.rs:499-508`.
63. The release job publishes the release before uploading its files, so a failed upload leaves an incomplete public release until rerun. `release.yml:279-287`.
64. `InstallKeyDialog` and `ScpDialog` each keep their own guard against an old result after reopening; the two forms share `useOpeningError` since this audit.
65. Small copies: `refuse_forward` in `commands/sftp.rs` and `commands/scp.rs` (different messages), the name check in `commands/mod.rs`, `connections.rs` and `credentials.rs`, remote folder creation in `scp.rs:612` and `transfer.rs:1097`.

Found by the second audit of 2026-12-01, all in older code:

67. The import compares a stored key path with the config's expanded `IdentityFile` without expanding `~` in the stored one, so `~/.ssh/id_ed25519` never matches and a duplicate credential is planned. `import_config.rs:306-319`.
68. The edit status poll writes back a verdict computed on the digest it read, even if `edit_save` committed a new one meanwhile. Millisecond window. `sftp/edit.rs:362-369`.
69. `directory_creation_sequence` trims spaces from each path part, so a folder upload to `/srv/my dir /x` creates `/srv/my dir`. `scp.rs:650-651`.

## Open question

In the install panel opened from the connection form, changing the form's Host keeps the one-time password already typed and follows the new host (`InstallKeyDialog.tsx:150-158`, asserted by `src/test/InstallKeyDialog.test.tsx`). Kept as is unless decided otherwise.
