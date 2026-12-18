# SSIX — SSH Client

[![Test](https://github.com/gregorybarille/ssix/actions/workflows/test.yml/badge.svg?branch=main)](https://github.com/gregorybarille/ssix/actions/workflows/test.yml)

SSIX is a desktop SSH client for macOS, Windows and Linux, built with Tauri, React and Rust. It combines saved SSH connections, reusable credentials, tabbed and split terminals, port forwards, file browsing over SFTP and SCP transfers, snippets run on many hosts, and Git-backed config sync in one app.

**Documentation: <https://gregorybarille.github.io/ssix/>**

![Connections](docs/screenshots/connections.png)

| Split terminal | Files (SFTP) |
|---|---|
| ![Terminal](docs/screenshots/terminal.png) | ![Files](docs/screenshots/files.png) |

![Editing a connection in the side panel](docs/screenshots/connection-form.png)

## Highlights

- Direct SSH, jump host (`ssh -J`), and local, remote and dynamic forward (`ssh -L`, `-R`, `-D`) connections
- Host aliases from `~/.ssh/config` work when connecting, and whole hosts can be imported from it
- Saved credentials: password, key file, inline key, or the SSH agent (optionally one key from it); saved passwords encrypted with the system keychain or a master password
- One login per server: a second terminal, a command run with Results and the Files view open on the login a terminal has open, with no new password or code
- Terminal tabs and split panes, tabs in windows of their own, broadcast input, find, commands suggested as you type, a sign when a long command ends, keepalive, auto-reconnect and session logs
- Environment variables per connection, without changing anything on the server
- Files view (SFTP) with fast transfers, Add missing or Replace changed for folders, and edit in place, plus SCP upload/download
- Snippets and one-off commands to paste or run on several hosts, with their results kept in a run history; shell, Python and PowerShell code checked as you write it
- Connection folders, tags and colors, a command palette, several connections edited, exported or imported (JSON) at once, and undo of a delete
- SSH key generation and install, logs and search
- Git Sync: one button that sends your changes and brings in another computer's, with a history to undo or restore from; plus local backups

## Install

Download the latest release from the [releases page](https://github.com/gregorybarille/ssix/releases): a `.dmg` for macOS (Apple silicon), a portable `.exe` for Windows, a `.deb`, an `.rpm` and an AppImage for Linux, and a PKGBUILD for Arch.

To build from source:

- Rust stable
- Node.js 26 LTS
- npm 9+
- Perl (builds the vendored OpenSSL; on Windows, Strawberry Perl)
- On Linux, the Tauri system packages: see [docs/development.md](docs/development.md)

```bash
git clone https://github.com/gregorybarille/ssix
cd ssix
npm install
npm run tauri build
```

## Development

```bash
npm install
npm run tauri dev
npm test
cd src-tauri && cargo test
```

## Quick Start

1. Create a credential or use inline auth in the connection form.
2. Create a connection: direct, jump host, or a local, remote or dynamic forward.
3. Double-click it in the Connections view to connect, or press `Cmd/Ctrl+K` and type its name.
4. Optionally set a login command, environment variables and a remote path on the connection.
5. Use **Browse files** for SFTP, **Transfer files…** for SCP, **Run…** to run a command or snippet on several hosts, or **Git Sync** for sanitized config sync.

## Documentation

- [Changelog](CHANGELOG.md)
- [Features](docs/features.md)
- [Architecture](docs/architecture.md)
- [Development](docs/development.md)
- [SSH agent and login](docs/auth.md)
- [Saved passwords](docs/secrets.md)
- [Panes and windows](docs/windows.md)
- [Files (SFTP)](docs/sftp.md)
- [File Transfer (SCP)](docs/file-transfer.md)
- [Port forwards](docs/forwards.md)
- [Folders](docs/folders.md)
- [Snippets](docs/snippets.md)
- [Terminal](docs/terminal-ux.md)
- [Keepalive, reconnect and session logs](docs/session-resilience.md)
- [Git Sync](docs/git-sync.md)
- [Import from SSH config](docs/ssh-config-import.md)
- [Troubleshooting](docs/troubleshooting.md)

## Storage

- Runtime config: `~/.ssix/data.json`
- Secrets: `~/.ssix/secrets.json`, encrypted (see [docs/secrets.md](docs/secrets.md))
- Host keys: `~/.ssix/known_hosts`; backups: `~/.ssix/backups/`
- `SSIX_DATA_DIR` moves the whole folder
- Optional Git export: `.ssix-sync/` inside your configured sync repository

## License

MIT
