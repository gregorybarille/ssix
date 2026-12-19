# Import connections

The **Import** button in the Connections header turns hosts and sessions saved
elsewhere into SSIX connections. At the top of the panel, choose where they come
from:

| Source | What it reads | Usual place, filled in when it is there |
|---|---|---|
| OpenSSH config | An OpenSSH client config | `~/.ssh/config` |
| MobaXterm | `MobaXterm.ini`, or a `.mxtsessions` export | `%APPDATA%\MobaXterm\MobaXterm.ini`, `Documents\MobaXterm\MobaXterm.ini` |
| mRemoteNG | `confCons.xml`, or any connection file it exported | `%APPDATA%\mRemoteNG\confCons.xml` |
| PuTTY | The registry on Windows, a `.reg` export of it, or a folder of session files | `HKCU\Software\SimonTatham\PuTTY\Sessions`, `~/.config/putty/sessions`, `~/.putty/sessions` |
| KiTTY | The registry on Windows, a `.reg` export, or the `Sessions` folder of a portable KiTTY | `HKCU\Software\9bis.com\KiTTY\Sessions` |
| WinSCP | `WinSCP.ini`, the registry on Windows, or a `.reg` export | `%APPDATA%\WinSCP.ini`, then `HKCU\Software\Martin Prikryl\WinSCP 2\Sessions` |
| SecureCRT | The `Sessions` folder of its configuration, or an XML file from Tools › Export Settings | `%APPDATA%\VanDyke\Config\Sessions`, `~/.vandyke/SecureCRT/Config/Sessions`, `~/Library/Application Support/VanDyke/SecureCRT/Config/Sessions` |
| Remmina | A folder of `.remmina` files, or one of them | `~/.local/share/remmina`, its Flatpak folder, `~/.remmina` |
| Tabby | `config.yaml` | `~/Library/Application Support/tabby`, `~/.config/tabby`, `%APPDATA%\tabby` |
| Xshell | A folder of `.xsh` files, or one of them | `Documents\NetSarang Computer\<version>\Xshell\Sessions` |

When the program keeps nothing in its usual place, the path stays empty: type
it, or pick it with the buttons beside the field (a file, or a folder for the
programs that keep one file per session). A registry key is typed as it is shown
above (`HKEY_CURRENT_USER\` works for `HKCU\`), and is read on Windows only;
elsewhere, export it with `regedit` and read the `.reg` file. Another key, such
as KiTTY's while PuTTY is picked, is refused under the field with the key that
program is read from.

Reading saves nothing. The side panel shows what can be created and what is
skipped, each with a reason and the `file:line` (or file, or registry key) it
came from. Rows start ticked unless the row says otherwise; above them, the
panel counts the rows ticked, as in "3 of 5 ticked". Change the ticks and choose
**Import**. Nothing else writes to your data, and what a row creates never
depends on a row you left unticked. Every source goes through the same rules:
[credentials](#credentials), [duplicates](#duplicates-and-name-clashes) and
[forwards and jump hosts](#forwards-and-jump-hosts) below apply to all of them.

## Aliases when connecting

Separately from an import, every connection, jump host, forward's SSH server and
key install looks up its host in `~/.ssh/config` each time it connects. If a
`HostName` applies, that is the address used and the one its host key is checked
against, as with `ssh`. So `dev-front1` works with this in the file:

```
Host dev-front1
    Hostname my-real-host.domain.com
```

Only `HostName` is taken. Port, user, key and proxy stay as set on the connection,
because those fields always hold a value and SSIX cannot tell a default from a
choice. To take them from the file too, import the host. `Match` blocks are not
evaluated. A `HostName` with a token other than `%h` or `%%`, or one `ssh` would
refuse, stops the connection with an error naming it, as `ssh` does: dialling the
alias instead could reach another machine. For the same reason a host the file
gives no `HostName` stops with an error when an `Include` that could apply to it
was not read: one at the top of the file, in a `Host` block that matches the host,
or in a `Match` block (not evaluated, so it could apply to any host). The unread
file may be the one that names the host. This covers an `Include` SSIX cannot
expand (see the `Include` row below) and one past the limits below, which `ssh`
would still read. An `Include` in a `Host` block that does not match the host
changes nothing, as for `ssh`, and so does one naming a folder or a file that is
not a regular file such as `/dev/null`, from which `ssh` reads nothing, or one
using an unset `${VAR}`, which `ssh` warns about and passes over. A host that is an IP address still connects: no search domain can
turn it into another machine. A missing or unreadable `~/.ssh/config` changes
nothing, as `ssh` passes over a file it cannot open; one over 1 MiB is passed over
too, though `ssh` would read it. The file is never read for a forward's remote host or local
target, because `ssh -L` does not read it for those either.

## OpenSSH config: what is read

An import of `~/.ssh/config`, or of a path that leads to it through a symlink or `..`, stores each host, jump host and forward's SSH server
by its alias. Connecting looks the alias up in that file, so `HostName` applies
once, as with `ssh`. Storing the expanded name would apply it twice: with `Host *`
and `HostName %h.corp.example.com`, `web` would go to
`web.corp.example.com.corp.example.com`. Another file is not read when connecting,
so its hosts are stored as it expands them. A later edit of `~/.ssh/config`
therefore changes where an imported connection goes, as it does for `ssh`.

| Directive | Result |
|---|---|
| `Host a b` | One connection per literal name, named after it |
| `HostName` | From `~/.ssh/config`, the host stays the alias, and the `HostName` applies when connecting (see [Aliases when connecting](#aliases-when-connecting)). From any other file, the host is the `HostName`, with `%h` and `%%` expanded. Without one, the name is the host |
| `Port` | The port, 22 by default |
| `User` | The credential's username |
| `IdentityFile` | An SSH key credential holding only the path |
| `ProxyJump` | A jump host connection, when it is one hop SSIX can resolve |
| `ProxyCommand` | The connection's proxy command |
| `HostKeyAlias` | The connection's Host Key Alias, on the server it signs in to: the host, the target of a jump connection, the SSH server of a forward. A jump host's own `HostKeyAlias` has no field to go in: the row says so, and the jump host's key is checked under its host and port |
| `LocalForward`, `RemoteForward`, `DynamicForward` | One forward connection each |
| `Include` | Relative paths from `~/.ssh`, `~`, `*` and `?`, up to 16 levels deep. Files a pattern matches are read in the order of their whole path, as `ssh` does (`prod-eu/config` before `prod/config`). `${VAR}` is replaced by the environment variable and `%d` by the home folder, as `ssh` does. A token that names the host (`%h`, `%r`, `%p` and the like, which SSIX cannot know while reading the file once for every host), a character class written in the line or `~user` leaves the file unread (see below). A path with an unset variable is passed over with a notice, as `ssh` does; SSIX started from the desktop may not see variables set in your shell profile, so set the variable where SSIX can see it if the import names it |

Every other directive is ignored, including `ForwardAgent` and
`ClearAllForwardings`.

OpenSSH's rules apply as written. The first value of an option wins, reading
top to bottom, so `Host *` defaults fill in only what is still unset, and a
`Host *` block at the top of the file beats the blocks below it. `IdentityFile`
and the forward directives collect every value. `ProxyJump` and `ProxyCommand`
share one slot, and the first value holds it. `none` counts as a value, with one
exception that `ssh -G` confirms: a later `ProxyCommand` still replaces
`ProxyJump none`, so `ProxyJump none` above a `Host *` block with a `ProxyCommand`
does not make a host direct. `ProxyCommand none` does.

## OpenSSH config: what is skipped

- **Wildcard and negated patterns** (`Host *`, `*.example.com`, `!prod`) only
  supply options. They are listed, never imported.
- **`Match` blocks are not evaluated**, because their conditions depend on the
  machine and the connection. Their options are not applied, the preview says
  where each block is, and every row starts unticked (see below).
- **`ProxyJump` beyond one hop**: a list of hops, or a jump host that itself
  goes through a `ProxyJump` or `ProxyCommand`.
- **Forwards SSIX cannot represent**: a forward on a host that goes through a
  `ProxyJump`, a Unix socket, or a `RemoteForward` with no destination (a
  reverse SOCKS proxy). Any end holding a `/` is a socket path, as OpenSSH reads
  it: `LocalForward 127.0.0.1/8081 db/5432` is skipped, not imported as TCP.
- **A `ProxyCommand` that would fail on connect**: SSIX expands `%h`, `%p`, `%r`
  and `%%` and refuses any other token, as the connection form does. A token whose
  host or user holds characters that are not safe in a command line is refused too.
  The preview expands the command with this host's real values to find out.
- **Bad values**: a port that is not 1 to 65535, a host name or `HostKeyAlias` holding shell
  characters or starting with `-`, a line over 4096 bytes, an unbalanced quote,
  control characters, or text that is not UTF-8; a `Host` name with a
  text-direction override, as for other programs (below). An unreadable line takes the
  place of the option it holds, so the host is skipped instead of quietly
  connecting on a default.
- **A relative `IdentityFile`**, which depends on the directory `ssh` runs in,
  one using a token other than `%d %h %n %p %r %u %%`, and one using `${VAR}`.
- **A token or `${VAR}` in a username**, in `User` or in `ProxyJump %r@bastion`: a
  credential stores a username as written, so it would sign in as `%r`. A bare `$`
  is kept, because `ssh` keeps it and `HOST$` is a real account name.

`${VAR}` in a `ProxyCommand` is left as written: `ssh` hands it to the shell, and
so does SSIX.

An import reads at most 1 MiB across 64 files and expands at most 256 `Include`
paths. It plans at most 2000 hosts, or
fewer when a very large file makes each one slow to work out, and offers at most
2000 connections, with at most 64 forwards per host. It lists at most 2000 skipped
entries and 200 passed-over lines. `Include` cycles stop at the file that would
repeat. An `Include` whose `*` or `?` matches more than 65 folders on the way to
its files is not read at all; files beside those folders do not count. Each limit is reported once in the panel under **Passed over**.
An `Include` left unread by a limit also stops connecting to a host it could apply
to and that has no `HostName` (see [Aliases when connecting](#aliases-when-connecting)): SSIX
does not know what the file holds.

## When part of a config is not applied

A `Match` block, an `Include` that could not be read, that uses a `%` token other
than `%d` or an unset `${VAR}` or that is past the limit above, and an unreadable `Host` line can each change what any host does. A
dropped `Match` may be the very line that sends a host through its bastion, and
importing that host as a direct connection would connect straight to it. SSIX
cannot tell which hosts they touch, so if a file has any of these:

- every row says so, and starts unticked;
- **Passed over** lists what was left out, with its `file:line`;
- you can still tick any row, once you have checked it against the config.

The rule is deliberately simple. It also applies to a `Match` block that sets
nothing SSIX reads, which only costs you the extra tick. Two things do not count:
an `Include` that matches no file, or whose `*` or `?` matches a folder, because
`ssh` reads nothing from those either, and an unreadable option, which skips the hosts it applies to and leaves the others
alone.

## Hosts with no `User` or `IdentityFile`

Connections need a credential, so these get the default `ssh` itself would use,
and the preview says so on the row:

- **No `User`:** your login name. If it cannot be determined, the host is skipped.
- **No `IdentityFile`:** an agent credential, which signs in with the keys in the
  SSH agent. This is the first thing `ssh` tries. `ssh` also falls back to default
  files such as `~/.ssh/id_ed25519` and then to a password; SSIX does not guess,
  so if your key is not in the agent, point the credential at the file.

A host with several `IdentityFile` lines uses the first, since a credential holds
one key. The rest are named in a note on the row.

## Other programs

Only SSH sessions are imported. Every other kind (RDP, VNC, Telnet, FTP,
serial…) is listed as skipped, "Not an SSH session". A session in a folder goes
into the folder of that name in SSIX. A session that sets no user signs in as
asked: SSIX asks for the username and password when connecting, as a connection
with **Ask at login** does. A key file is imported as its path, as from an SSH
config; a PuTTY key (`.ppk`) is imported too, with a note that SSIX needs an
OpenSSH key, which PuTTYgen can export. A jump host of one hop becomes a jump
host connection; more hops, and a proxy (SOCKS, HTTP, a proxy command), skip the
session with the reason, as does a jump host named by another session or profile
that is not SSH or has a proxy of its own. A name, or a folder, with a line break, a control
character or a text-direction override is skipped: it could make the row show
something it is not. A tab in a name or a folder becomes a space; a direction mark alone
(as Hebrew and Arabic names hold) is kept.

| Program | Read | Not read |
|---|---|---|
| MobaXterm | Host, port, user, private key, the command to run after login (as the connection's login command, so the row starts unticked until you have read it), one SSH gateway with its user and key; folders. MobaXterm keeps no format document, so the fields follow open-source converters (cited in `sources/mobaxterm.rs`) | Passwords; X11 forwarding (a note says so); sessions MobaXterm copied from PuTTY or SecureCRT (import those from their own program); a user typed as `[name]`, MobaXterm's saved credential, signs in as asked |
| mRemoteNG | SSH1 and SSH2 nodes: host, port, user, password (see below), the panel as a tag, `SSHTunnelConnectionName` as a jump host (an RDP or other node of that name is passed over, as in mRemoteNG; the session is skipped when SSH nodes going to different places have the name, where mRemoteNG takes the first in the file); the folder tree, with inherited user, port, protocol and panel resolved as mRemoteNG does | A PuTTY session it names (a note says so); a file encrypted as a whole |
| PuTTY, KiTTY | `HostName` (`user@host` too), `PortNumber`, `UserName`, `PublicKeyFile`, an SSH jump host (`ProxyMethod` 6, by host or saved session), `PortForwardings` as forward connections. "Default Settings" is not a session | Passwords (PuTTY keeps none); `RemoteCommand` (a note) |
| WinSCP | SFTP and SCP sites (both SSH), with `HostName`, `PortNumber`, `UserName`, `PublicKeyFile` and the tunnel as a jump host; values a site leaves out come from its "Default Settings", as in WinSCP; `/` in a name makes folders | Passwords, which WinSCP only obfuscates; FTP, WebDAV and S3 sites |
| SecureCRT | `Hostname`, `[SSH2] Port`, `Username`, `Identity Filename V2`; subfolders as folders | Passwords; a session that goes through another (`Firewall Name`) is skipped rather than imported without it |
| Remmina | `server` (with its port), `username`, `ssh_privatekey`, the SSH tunnel as a jump host, `group` as the folder | Passwords, kept in the desktop's keyring |
| Tabby | `ssh` profiles: host, port, user (`root` when unset, as in Tabby), key files, a jump host profile, forwarded ports; groups as folders | A config saved encrypted; keys in Tabby's vault; defaults set on a group or for all profiles |
| Xshell | `Host`, `Port`, `UserName`; subfolders as folders | Passwords; `UserKey`, which names a key in Xshell's own store, not a file; a session with a proxy is skipped |

One import reads at most 16 MiB in all, and a folder up to 5,000 files and 10
levels deep, hidden files left out: past that, a notice says what was left. Text is read as UTF-8 or
UTF-16 (with or without a byte order mark), and as Windows-1252 otherwise,
which is what MobaXterm writes. XML is read without a DTD and expands no entity
but XML's own, so an export cannot make SSIX fetch or read anything else. A
Tabby config whose lists and maps nest more than 64 deep, or whose aliases
(`*ref_0`) expand past 1,000,000 items, is refused before it is read. A name skipped shows without control characters or text-direction marks.

## Passwords

Only mRemoteNG passwords can be imported, and only when you ask: when a file
has some that SSIX can read, the panel shows **Import passwords**, unticked. Ticking it reads the
file again; each row then signs in with a password of its own, saved encrypted
in the secrets store like any password typed in SSIX (see [secrets](secrets.md)),
and never in `data.json`. A connection that sets no user keeps no password,
and one import decrypts at most ten million key-derivation rounds in all (ten
thousand passwords at mRemoteNG's usual 1000): the rows past that say so. The
passwords are written to the secrets store together, once every row is stored;
if saving the connections then fails, they are taken back out.

mRemoteNG (1.76 and later) encrypts each password with AES-256-GCM, a key
derived from the master password with PBKDF2-HMAC-SHA1 over a random salt, and
the salt as associated data; with no master password set, the key comes from
the built-in password `mR3m`, which the file's `Protected` value confirms
(mRemoteNG's `AeadCryptographyProvider.cs`, `Pkcs5S2KeyGenerator.cs` and
`RootNodeInfo.cs`). SSIX decrypts only that case. A file that names no cipher
(`EncryptionEngine`, `BlockCipherMode`) is read as AES-GCM, as mRemoteNG reads it. A file protected by a master
password of your own, by Windows (`KeyProtection`), written before mRemoteNG
1.76 (`ConfVersion` under 2.6), or encrypted as a whole
(`FullFileEncryption`) says so in a notice; for the last, clear "Encrypt
complete connection file" in mRemoteNG's Options › Security and save again.

Other programs keep their passwords encrypted with a master password or the
desktop's keyring (MobaXterm, Remmina, Xshell, SecureCRT), or only obfuscated
(WinSCP): they are not imported, and the panel says so. Those connections sign
in with their key, the SSH agent, or ask.

## Credentials

A key credential holds a username and an absolute path, with `~` and tokens
expanded. Import never opens the key file and writes nothing to the secrets
file. A key with a passphrase therefore fails to connect until you edit the
credential and add the passphrase.

A key path on a network share (one that starts with two slashes or backslashes of either kind: `\\host\share\…`, `//host/share/…`, `\\?\UNC\…`, `\\.\…`) starts its
row unticked, with a note: on Windows, reading the key makes the computer sign in
to that host with your account at each Connect, which a file from elsewhere must
not do by default.

A credential is shared when one with the same username and the same path (or,
for the agent, the same username) already exists. A stored path typed with `~`
counts as the path it expands to, as it does when connecting. Private credentials, which
belong to one connection, are never shared, nor is an agent credential pinned to
one key: a config host without `IdentityFile` offers every agent key. New ones are named `user@keyfile` or
`user (agent)`. Only the credentials that the rows you ticked use are created.

A number is added if the name is taken. Numbers follow the rows you ticked, in
order, so unticking `/a/id` leaves `/b/id` with the plain `user@id`. Because the
ticks can change, the preview shows a number only for a name that a stored
credential holds. A row that would need one because of a row above it says so.

## Duplicates and name clashes

Connections are compared by destination: the kind, the hosts and ports, the proxy
command, and who signs in, meaning each username with its key path or the SSH
agent. The Host Key Alias does not count. Two hosts on one server with different keys are therefore two accounts, as
in the usual `github-work` and `github-personal`, and both are imported.

The name does not count, so renaming an imported connection does not make it new.
The key does: a stored connection answers with its credential's path, so one you
moved to a password or another key no longer matches the config. Under its own
name it shows as a name clash and stays as it is. Under a new name, the host is
offered again.

| The config has | SSIX has | Result |
|---|---|---|
| A name and destination | The same name and destination | Skipped: already imported |
| A name and destination | That destination under another name | Skipped: already imported as that name |
| A name and destination | That name, with another destination or key | Skipped: **name clash**. The existing connection is left as it is |
| Two aliases with one destination | | Both are offered. The first starts ticked and the second unticked, so you can pick either or both. From `~/.ssh/config` each alias is stored as its host, so two aliases are two destinations and both start ticked |
| Two aliases with one name | | The first is offered and the second skipped as a duplicate. Spaces around a name do not count, because they are not stored: `Host " web"` and `Host web` are one name. From `~/.ssh/config` itself, where the alias is what gets stored, a name with a space is refused: saved without it, it would match no `Host` block |
| Two sessions of another program with one name, in different folders (`Prod/web`, `Staging/web`) | | The first keeps the name; a later one takes its folder's last part: `web (Staging)`. A later one in the same folder, or at the top (no folder), or whose new name another session of the file has too, is skipped: "Another session in this file has this name: rename one to import both". A connection already in SSIX under the new name is a name clash, or already imported, as above |

Importing the same file again therefore creates nothing. To import a host whose
name clashes, rename the connection or the `Host`.

Connections imported from `~/.ssh/config` before hosts were stored by alias hold
the expanded name. They no longer match the file by destination, so they show as
a name clash, never as a duplicate.

## Forwards and jump hosts

A forward becomes its own connection, named after its host and flag:
`web (-L 8080)`, `web (-R 9000)`, `web (-D 1080)`. It signs in with the host's
credential and uses the host's `ProxyCommand`.

A local or SOCKS forward keeps the IP address its config binds to, and `*` becomes
`0.0.0.0` as it means for `ssh`. When other machines could reach the result, the
row says so and starts unticked. SSIX takes IP addresses only, so a name other than `localhost` is dropped
with a note and the forward listens on `127.0.0.1`. So does an empty address
(`:8080`), which `ssh` would open to every network: the row says so, and stays
on loopback, the safer of the two. A remote forward listens
wherever the server chooses, and a row whose config named an address says so.

A jump host connection copies the jump host's address and credential, so it does
not depend on the jump host's own connection being imported. The parts written in
`ProxyJump user@host:port` win over the jump host's own `Host` block.

A `ProxyCommand` runs on your machine every time you connect. The preview shows
each one in full, and its row and its forwards' rows say so and start unticked: a
config you did not write should not run anything until you have read it. Select
every host still ticks them.

## How it is built

`src-tauri/src/ssh_config.rs` reads an SSH config and answers "what applies to
this host?". Each other program has its reader in
`src-tauri/src/ssh_config/import/sources/`, which gives the sessions it found
(`session.rs`), each cited to the program's source or to the tools its format is
known from. `src-tauri/src/ssh_config/import.rs` turns either into a plan, with
`import_ssh_config_preview(path, source, importPasswords)` and
`import_ssh_config_apply({ path, source, import_passwords, keys })`;
`import_default_path(source)` finds the usual place.
Both run the plan on a copy of the data through the checks every saved connection
passes (`check_connection`), so a preview cannot promise what a save would refuse.

Each row's `key` is a hash of what it would create. Apply reads the file again and
plans again under the data lock, then stores the picked rows in one transaction. A
key the new plan does not contain means the file or your connections changed since
the preview: the whole import is refused, nothing is saved, and the panel shows the
fresh preview. `path` exists for this panel and for `e2e/specs/19-import.spec.ts`,
which needs a config it controls.

An import under way cannot be stopped, so the panel cannot be closed from its
buttons or with Escape until it ends. If it closes some other way, as when you
leave the view, the import still finishes and the connection lists update, but its
result never reaches a panel opened since.
