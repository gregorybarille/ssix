# SSIX — SSH Client

[![Test](https://github.com/gregorybarille/ssix/actions/workflows/test.yml/badge.svg?branch=main)](https://github.com/gregorybarille/ssix/actions/workflows/test.yml)

SSIX is a desktop SSH client built with Tauri, React, and Rust. It combines saved SSH connections, reusable credentials, tabbed and split terminals, port forwards, file browsing over SFTP and SCP transfers, diagnostics, screenshots, and Git-backed config sync in one app.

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
- Terminal tabs and split panes, tabs in windows of their own, broadcast input, find, keepalive, auto-reconnect and session logs
- Files view (SFTP) with transfers and edit in place, plus SCP upload/download
- Snippets to paste or run on several hosts, and connection folders
- SSH key generation and install, logs, screenshots, search, tags, and connection colors
- Sanitized Git sync with diff, commit, and one-click sync, plus local backups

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
3. Connect from the Connections view.
4. Optionally set a login command and remote path on the connection.
5. Use the Files view for SFTP, `Transfer files…` for SCP, or `Git Sync` for sanitized config sync.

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
