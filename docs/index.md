# SSIX

SSIX is a desktop SSH client for macOS, Windows and Linux. It keeps your
connections and credentials, opens them in tabbed and split terminals, browses
and copies files over SFTP, runs port forwards, and syncs its settings through
Git. It is built with Tauri, React and Rust.

![Connections](screenshots/connections.png)

| Split terminal | Files (SFTP) |
|---|---|
| ![Terminal](screenshots/terminal.png) | ![Files](screenshots/files.png) |

![Editing a connection in the side panel](screenshots/connection-form.png)

## Download

Every release on the [releases page](https://github.com/gregorybarille/ssix/releases)
has a `.dmg` for macOS (Apple silicon), a portable `.exe` for Windows, a `.deb`, an
`.rpm` and an AppImage for Linux, and a PKGBUILD for Arch. To build it yourself,
see [Building and testing](development.md).

## What it does

- Direct SSH, jump host (`ssh -J`), and local, remote and dynamic forwards (`ssh -L`, `-R`, `-D`)
- Host aliases from `~/.ssh/config` when connecting, and whole hosts imported from it
- Saved credentials: password, key file, inline key, or the SSH agent; passwords encrypted with the system keychain or a master password
- Terminal tabs and split panes, tabs in windows of their own, broadcast input, find, keepalive, auto-reconnect and session logs
- A Files view over SFTP with transfers and edit in place, plus SCP upload and download
- Snippets, scripts run on many hosts at once, and connection folders
- SSH key generation and install, tags and colours, logs
- Sanitized Git sync with diff and commit, plus local backups

## Where to start

- [Features and shortcuts](features.md): every view and every keyboard shortcut
- [Files (SFTP)](sftp.md): browsing, transfers, conflicts and edit in place
- [Port forwards](forwards.md): local, remote and SOCKS forwards
- [Logging in](auth.md): the SSH agent, keyboard-interactive prompts and FIDO2 keys
- [Saved passwords](secrets.md): how secrets are encrypted and backed up
- [Troubleshooting](troubleshooting.md): common failures and their fixes

SSIX keeps its data in `~/.ssix`: `data.json` for connections and settings,
`secrets.json` (encrypted) for passwords and keys, `known_hosts` and `backups/`.
