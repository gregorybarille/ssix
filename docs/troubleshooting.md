# Troubleshooting

## "SSIX is running outside its desktop app"

Older builds showed this as `TypeError: ... window.__TAURI_INTERNALS__ is undefined`.

- The frontend was opened in a regular browser, usually `npm run dev` at `http://localhost:1420`. Backend commands only exist inside the Tauri webview, so every view shows this message instead of data.
- Start the app with `npm run tauri dev`. The browser dev server is still fine for layout work that needs no backend.

## A View Shows "Could not load …"

- The backend could not read `data.json` (`~/.ssix/`, or `SSIX_DATA_DIR` when set). The banner names the file and the parse error.
- `data.json` is written atomically, so a corrupt file usually means a manual edit or a bad merge in a synced repository. Fix or restore the file, then click **Retry** in each view.
- Settings show their defaults while their load error is displayed, in every view. Until a retry loads them, no change to settings is saved (a layout toggle, a sidebar reorder, the Settings view), so the defaults never replace your stored settings. Fix the file and click **Retry**.

## Linux: The Window Does Not Redraw

Text selected in a field that does not show as selected, a view that only updates when the mouse moves, or a blank or flickering window, mostly in a virtual machine or with an NVIDIA driver.

- WebKitGTK, the webview SSIX uses on Linux, passes frames to the window through DMA-BUF buffers, which some GPU drivers handle badly. SSIX starts with `WEBKIT_DISABLE_DMABUF_RENDERER=1` (`src-tauri/src/window/linux_webview.rs`), which turns that path off: recent WebKitGTK then draws through shared memory, at some CPU cost when the window repaints. Programs SSIX starts, such as a browser opened from a link, inherit the variable.
- A value you set yourself is kept. `WEBKIT_DISABLE_DMABUF_RENDERER=0 ssix` goes back to the DMA-BUF renderer, for example to compare.
- If the window still misdraws, try `WEBKIT_DISABLE_COMPOSITING_MODE=1 ssix` and say in the issue whether it helped, with the distribution, Wayland or X11, and the GPU or VM.

## Connection Fails Immediately

- Verify host, port, username, and credential choice.
- Check whether a jump host connection has credentials for both the jump host and the target.
- A host that is an alias in `~/.ssh/config` takes only its `HostName` from the file. Set a custom `Port` on the connection, or import the host to take everything. A `HostName` with a token other than `%h` or `%%`, or inside a `Match` block, is not used (see [Aliases when connecting](import.md#aliases-when-connecting)).
- "SSIX cannot tell where 'x' leads": an `Include` line of `~/.ssh/config` that could apply to the host was not read (the message names the line and why), and no `HostName` was found for the host (an IP address still connects). It could apply when it is at the top of the file, in a `Host` block matching the host, or in a `Match` block. Fix that line, or stay under the import's limits of 64 files and 1 MiB across includes; giving the host a `HostName` before the line also works.
- "… and SSIX could not agree on a key exchange" means the server and SSIX share no key exchange method, cipher, MAC or host key type, so it is not retried. One known case is a server that offers only certificate host keys (`HostKeyAlgorithms` limited to `…-cert-v01@openssh.com`): SSIX checks plain host keys only. A server that holds a certificate and its plain key, the usual setup, connects. Another is a server that offers only the weak ciphers or MACs SSIX no longer offers (arcfour, 3des, blowfish, cast128, hmac-md5): enable an AES cipher and an SHA-2 MAC on it, as any OpenSSH from the last ten years has. A private key encrypted with one of those ciphers (`ssh-keygen -Z 3des-cbc`) does not load either: the login says "the key is encrypted with 3des-cbc, which SSIX no longer supports". Re-encrypt it with `ssh-keygen -p -Z aes256-ctr -f <key>`. Old PEM keys (`BEGIN RSA PRIVATE KEY` with `DEK-Info: DES-EDE3-CBC`) still load.
- Set the connection's verbosity to -v (or -vv) and reconnect: the Logs view shows each step of the connection, like `ssh -v`, so the last line before the error tells you where it failed.

## Agent Login Fails

- "Could not reach an SSH agent" means SSIX cannot see the agent. An app started from the Dock or a desktop launcher may not have the `SSH_AUTH_SOCK` your terminal has. Start SSIX from that terminal, or set the variable for your desktop session.
- "The SSH agent holds no keys" means the agent is running but empty: add a key with `ssh-add`, and check with `ssh-add -l`.
- "The connection closed after the server refused N of the M key(s) in the SSH agent" usually means the server allows fewer login tries (`MaxAuthTries`, 6 by default) than the agent holds keys, and hung up before SSIX reached the right one. Pick the right key under **Use one key** in the agent credential, so only that key is offered ([Authentication](auth.md#ssh-agent)), remove keys from the agent (`ssh-add -d <key>`), or use an SSH key credential for that connection.
- "The SSH agent does not hold the key this credential uses" means the credential is pinned to one agent key and the agent lacks it: `ssh-add` that key, or choose another key (or any key) in the credential.
- With a forwarded agent, an empty `$SSH_AUTH_SOCK` on the server means forwarding did not start. The Logs view says why; the server may have `AllowAgentForwarding no`. See [Authentication](auth.md) before enabling forwarding.

## Proxy Command Or WSL Connection Fails

- Look in the Logs view for `proxy` entries: they are what the command printed on stderr (for example `nc: command not found`).
- On macOS, an SSIX started from Finder does not get the `PATH` your shell sets up. SSIX adds `/opt/homebrew/bin` and `/usr/local/bin` after what it has. A tool anywhere else (`~/.local/bin`, for example) needs its full path in the command.
- For **WSL**, check `wsl.exe -e nc -h` works in a Windows terminal, and install `netcat-openbsd` in the distribution if it does not.
- Set the connection's verbosity to -v: the Logs view then shows the expanded command that was run.

## Restoring A Backup

- A restore that is refused leaves every file as it was; the message names the file that failed its check.
- To undo a restore, restore the "Before restore" backup it created.
- A file in `~/.ssix` that is a link to a missing target (say, on a volume that is not mounted) stops a restore and a backup: nothing can be backed up first, so the link is left alone. Mount the volume or remove the link.
- Backups live in `~/.ssix/backups` (or `$SSIX_DATA_DIR/backups`). Copy one elsewhere to keep it safe from a lost disk, and remember that it contains your secrets.

## "Saved By A Newer Version Of SSIX"

- `data.json` was written by a newer SSIX, after a downgrade or a restore of a newer backup. This version can read it but refuses every change, because saving would drop what it does not understand.
- Update SSIX, or restore a backup made by this version.

## Host Key Has Changed

- SSIX refuses to connect when a server's host key differs from the one recorded on first use. The failure view says so in a line (with how the refusal differs, when the key changed again or is of a new type), shows the new SHA256 fingerprint on one line (cut short in a narrow pane; select it to copy it whole, or hover it), and keeps the full explanation behind the **?** beside its title. Its buttons are **Dismiss** and **Trust** (orange, on the right): retrying would meet the same key, and editing the connection does not change it.
- That includes a key of another type, for example an Ed25519 key when an ECDSA key is on record. The message names both types. SSIX asks for the recorded type first, so this means the server did not offer that type at all: it dropped the key, or it is not the same server.
- Confirm out of band (hosting console, admin) that the server really was reinstalled or re-keyed, then click **Trust**. Check the fingerprint shown first: only a key with that fingerprint is accepted, and it replaces every key recorded for that `host:port`. If the key changes again before the reconnect, nothing is recorded and SSIX shows the new fingerprint with "not the key you chose to trust". If nobody changed the server, do not trust the key: the connection may be intercepted.
- Two machines that share an address, such as the same private IP behind two different jump hosts, are one `host:port` to SSIX, so the second is refused as a changed key. Do not trust back and forth: give each connection a **Host Key Alias** (Advanced), and each machine's key is recorded under its own name.
- A port forward shows the fingerprint and **Trust** under its row. SCP, bulk SCP, the Files view, a snippet's result, Install key and the connection form's **Test** show them too; after trusting, run the action again.
- Recorded keys live in `~/.ssix/known_hosts` (OpenSSH format). `ssh-keygen -R <host> -f ~/.ssix/known_hosts` removes an entry by hand; for a non-default port, or a host name of one or two characters, use `-R '[host]:port'` (`'[pi]:22'`). Hashed lines (`ssh-keygen -H`) are checked too, and their key types are asked for first like any recorded key's. A changed key where a hashed line is recorded cannot be trusted from the app: the error gives the `ssh-keygen -R` command that removes it, quoted for the system's shell.
- "`known_hosts` is unreadable at line N" stops every connection, because a file SSIX cannot read whole is not one it can check keys against. A hashed line whose salt or hash is not plain, padded base64 counts as unreadable too. Fix or delete that line.

## A Port Forward Does Not Work

- Confirm the local port is free.
- Confirm the remote service is reachable from the SSH server.
- Check the Port forwards view for status updates or errors; an error, or the last client's, shows under the row.
- A remote forward listens on the SSH server's loopback, so other machines cannot reach it unless the server has `GatewayPorts yes`.
- See [Port Forwards](forwards.md#troubleshooting) for what SOCKS replies, "refused to listen" and "Could not accept a new client" mean.

## SCP Transfer Fails

- Make sure the connection is a Direct or Jump host connection.
- Use recursive mode when the source or target is a directory.
- Check whether the remote path exists or whether the remote user has permission to write there. An upload writes a temporary file first, so it needs write permission on the folder and not only on the file.
- An upload that was cut off can leave a hidden `.ssix-part-*` file on the server. It is safe to delete, and the file it was replacing is untouched.
- "Could not put the new copy in place" on a server without SFTP means the shell refused the final `mv`: the target is a folder or a symlink, or the account has no shell. See [File Transfer](file-transfer.md#servers-without-sftp).

## A Snippet With An Interpreter Fails On Some Hosts

- Exit 127 usually means the interpreter (or a command the script calls) is not installed on that host, for example `bash` on a minimal Alpine image. Pick `sh -s` or install it.
- The script runs without a terminal and with the remote user's non-login environment, so `PATH` additions from `.bash_profile` and commands that prompt (`sudo` asking for a password) do not work; use full paths and `sudo -n`.
- "only available for direct and jump host connections" means the host is a port forward.
- On a Windows OpenSSH server, save the snippet with **Runs on: Windows** and write it in PowerShell; a Linux, macOS, BSD script is started through `sh` and fails there with a shell error. The other way round, a Windows script on a Linux host fails with "powershell: not found" (exit 127).
- Cancel on Windows ends the script and everything it started together (a job object). On a Windows too old to nest job objects (before Windows 8 / Server 2012), only PowerShell stops and the programs it started run on.
- A Windows script that shows errors but succeeds: errors that don't stop a PowerShell script keep its exit code at 0. End with `exit 1` on failure, or set `$ErrorActionPreference = 'Stop'` at the top.
- Connection errors appear on the card; raise the connection's verbosity to see the `ssh -v` lines in the Logs view.

## Git Sync Fails

- "The snapshot in the repository cannot be read": the committed `.ssix-sync/data.json` is damaged, often by a conflict committed with its markers. Put back a good version (`git checkout <commit> -- .ssix-sync/data.json`), commit it, then Sync again.
- "made by a newer version of SSIX": update SSIX on this computer.
- Confirm the configured repository path exists and contains `.git/`.
- Confirm the configured remote is a remote name of that repository, or a URL or path. A name it does not know, such as a missing `origin`, is tried as a path and fails with "does not appear to be a git repository". An empty remote is fine: the first Sync creates the branch.
- "Both computers changed … in the sync repository, which SSIX does not write": the two sides changed the same lines of a file of your own. Merge it in the repository (`git merge` the remote branch), then Sync again. For a conflict in `.ssix-sync/data.json`, take the remote's version: what you changed here is still in SSIX.
- "A merge is already under way": finish or abort it in the repository (`git merge --abort`).
- If the pull is refused because of local changes, those are your own files outside `.ssix-sync/`: commit or restore them and retry. Sync only touches `.ssix-sync/`, and asks first when that would lose an edit there.
- If a dialog lists a file you never edited, it is usually the first export after updating: SSIX has no record of what it last wrote yet, so an uncommitted file that differs counts as a hand edit. A conflict in `.ssix-sync/` is listed too. Confirm, or commit the file first. See [Hand Edits In The Folder](git-sync.md#hand-edits-in-the-folder).
- "`.ssix-sync` in the sync repository is a symbolic link": SSIX does not write the snapshot through a link, which a pulled commit could point anywhere. Replace it with a real folder and sync again.
- If push fails, read git's message in the Git Sync view.

## Credentials Seem Missing

- Remember that secrets are stored separately from `data.json`.
- "Saved passwords and keys are locked": a master password protects them and has not been typed since SSIX started. Unlock in Settings › Security. A lost master password cannot be recovered: **Forget…** there removes them so you can type them again (see [secrets.md](secrets.md)).
- "The key of the saved secrets is missing from the system keychain": the keychain entry `ssix` / `secrets-key <data folder>` was removed, the data folder moved, or it was copied from another computer. Move the folder back if it moved. Otherwise the file cannot be decrypted: backups sealed with the keychain here use the same lost key, so restore one made under a master password or before the upgrade (the restore replaces the unreadable file), or forget the saved passwords. Forget takes a backup first, so it can be undone if the key comes back.
- "That is not the master password, or the file was damaged": encryption cannot tell the two apart. If the password is right, forget the saved passwords, then restore a backup.
- On Linux, a keyring that refuses the key (a locked collection) leaves the old unencrypted file as it is. SSIX does not ask the keyring again until the next start, and Settings › Security offers a master password.
- "could not be read" or "failed to read secrets file" means the file is there but SSIX cannot read it, for example because of its permissions, a failing disk, or a link to a volume that is not mounted. SSIX shows the error instead of an empty list and saves nothing over the file: fix the cause and try again.
- `~/.ssix/secrets.json` is encrypted: the passwords cannot be read from it by hand, and none are in `~/.ssix/data.json`.
- A secret from an old `data.json` moves to `secrets.json` the next time SSIX starts. If `secrets.json` is corrupt, the move waits and the Logs view has a `migration` warning: fix or restore the file, then restart.
