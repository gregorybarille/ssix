# Saved passwords and keys

The passwords, key passphrases and inline private keys saved with credentials
live in `~/.ssix/secrets.json` (or `$SSIX_DATA_DIR/secrets.json`), apart from
`data.json`, with the Git logins Git Sync was asked to
[remember](git-sync.md#logins) (keys starting `git-login:`, which belong to no
credential). A credential id holding `:` or being `git-login`, which SSIX never makes,
gets no secrets: it would name another entry, a Git login's or another credential's
(`<id>:private_key`). Git Sync refuses to bring one in. They are protected as the rest of the file is, and Settings › Git
Sync forgets them. The file is readable only by you (0600), and encrypted, so a copy
taken by another program, a backup tool or a stolen disk image does not give
the secrets away.

On Linux and Windows the keychain encrypts it from the start. On macOS, and
on Linux without a keyring, it stays unencrypted until you choose a master
password: SSIX offers one when the first password is saved and at each start,
and **Later** holds until the next start.

## Where the key is kept

A master password has at least 8 characters, typed twice.

Settings › **Security** shows which of these protects the file, and switches
between them:

| Store | Default on | Asks for anything | Key |
|---|---|---|---|
| System keychain | Linux, Windows | No | A random 256-bit key in the Secret Service (GNOME Keyring, KWallet) or the Windows Credential Manager, one per data folder |
| Master password | macOS | The master password, once per start | Derived from the password with Argon2id (64 MiB, 3 passes) |

Either way the file is sealed with AES-256-GCM. Changing the store, or the
master password, seals the file again under the new key.

- **macOS** does not offer the keychain for now. The macOS Keychain ties an
  item to the code signature of the app that made it. SSIX releases are
  ad-hoc signed, and that signature changes with every update, so after each
  update macOS asks again or refuses. The keychain can become the macOS
  default once releases carry a Developer ID signature. A data folder sealed
  with the keychain on Linux or Windows and copied to a Mac is left alone
  there: neither a restore nor a save replaces it.
- **Linux without a keyring** (no Secret Service on the session bus, or a
  locked collection that will not take the key) falls back to a master password.
  A keyring that refuses the key is not asked again until the next start.
- While the key cannot be had (the keychain is not running, or its entry is
  gone), connections that use an SSH agent credential, or an OpenSSH key file
  without a passphrase, still work: they need nothing from the file.
- A key read from the keychain is kept in memory until SSIX quits. A keyring
  that could not be reached at all stays unreachable until SSIX restarts. A keyring that asks to be unlocked
  holds every connect and save until its prompt is answered or dismissed.
- The keychain entry is named after the data folder (`ssix` /
  `secrets-key <folder>`). Moving or renaming that folder, or pointing
  `SSIX_DATA_DIR` elsewhere, looks for another entry: the secrets cannot be
  decrypted there, and a backup or a master password is the way back.
- A key written to a collection that is not kept on disk (a session-only
  keyring) reads back fine and is gone after logout. SSIX checks that the key
  reads back, not that it survives a logout.

## Locked

With a master password, SSIX starts locked. It asks for the password at start,
and **Later** leaves it locked. While it is locked:

- connecting with a password credential, a key saved inside the credential or
  a passphrase-protected key file fails with "Saved passwords and keys are
  locked". So does saving or renaming any credential other than an agent one,
  saving a new credential with a password or key, and duplicating a connection
  whose own credential is not an agent one. SCP, the Files view and Install
  key wait in the same way, and so does a restore that brings back the backup's
  secrets, and its preview.
  Unlock in Settings › Security, or with **Unlock…** beside the error.
- a credential row from a version before `secrets.json` that still holds its
  password waits for the unlock too: the unlock moves it into the encrypted file.
- connections that use an SSH agent credential, or an OpenSSH key file without
  a passphrase, work as usual. A key file in the older PEM format waits for the
  unlock: SSIX cannot tell whether it has a passphrase.
- Git Sync export waits for the unlock too: it reads which key credentials
  have a saved passphrase. A remembered Git login is not used, so git asks for
  it, and **Remember** is off with the reason.

A wrong password changes nothing. A lost one cannot be recovered:
**Forget…** deletes the secrets file. The credentials and
connections stay, without their passwords: type them again. A backup is
taken first ("Before forget" in Settings › Sync and backups), so a Forget can be undone
if the key or password turns up. The keychain key stays, so backups sealed
with it still restore. On Linux and Windows the next
secrets are sealed with the keychain again; where there is none, and on macOS,
SSIX asks for a new master password right away. A file written by a newer
version of SSIX is never forgotten, nor replaced by a restore.

## Upgrading from a version without encryption

The file of an older version is a plain JSON map. On Linux and Windows SSIX
seals it with the keychain at the first start. On macOS, or where there is no
keychain, it stays readable as it was, and SSIX offers to choose a master
password at each start until one is chosen. Nothing is lost if you decline.
Backups made before the upgrade keep the plain file they copied: delete them
in Settings › Sync and backups once newer ones exist, if that matters.

An older version cannot read the encrypted file: going back to one shows
"failed to parse secrets file" and saves nothing over it. Restore a backup
made before the upgrade, or type the passwords again after forgetting them.

## Backups

A backup copies `secrets.json` as it is on disk, so its secrets stay encrypted
in the archive. A restore writes them back under the store in use now, never
under the backup's:

- **Keychain:** a backup restores on the computer whose keychain holds the key.
  On another computer, or while the keychain cannot be reached, the restore
  preview says so and the restore keeps the secrets saved now.
- **A backup whose secrets file is damaged** (the copy taken before a restore
  keeps a damaged file as it was) restores the rest: the preview says its
  passwords cannot be decrypted, and the restore keeps the secrets saved now.
- A sealed backup is never written back unencrypted: restored where the
  secrets are not encrypted yet, it keeps its own key (and its master password).
- When the secrets saved now cannot be read (their keychain key is gone, or
  the file is damaged), a restore replaces them with the backup's. A file
  sealed with a master password and then altered cannot be told from a wrong
  password: forget the saved passwords, then restore. The
  copy taken before the restore keeps the unreadable file. A keychain that is
  only unreachable (its service not running) stops the restore instead.
- A typed backup password must be checked before Restore; clear it to restore
  without the backup's secrets.
- Logins Git Sync remembered are not restored: they stay as they are now, so
  one you forgot after the backup is not brought back. When the secrets saved now
  cannot be read, the backup's come back with the rest.
- **Master password:** a backup restores anywhere. One made under another
  master password asks for that password in the restore preview; without it,
  the restore keeps the secrets saved now.

## File format

```json
{
  "ssix_secrets": 1,
  "store": "password",
  "kdf": { "salt": "…", "m_cost": 65536, "t_cost": 3, "p_cost": 1 },
  "nonce": "…",
  "data": "…"
}
```

`data` is the encrypted map, base64; `kdf` is there for a master password
only. Key settings read from a file are capped (256 MiB, 8 passes, 4 lanes),
so a hand edit or a backup from elsewhere cannot make an unlock hang. A newer `ssix_secrets` than this version knows
is refused and left alone.

Code: `src-tauri/src/storage/secret_store.rs` (format, keys, keychain), with
`storage/keychain.rs` routing every read and write through it.
