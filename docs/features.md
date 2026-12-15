# Features

## Connections

SSIX supports five connection types, named after the OpenSSH options they
correspond to:

| Kind | `ssh` equivalent | Hosts |
|---|---|---|
| Direct (`direct`) | `ssh user@host` | the host |
| Local forward (`port_forward`) | `ssh -L local:remote:port user@server` | the **SSH server**, which forwards a local port to the **remote host** |
| Jump host (`jump_shell`) | `ssh -J user@jumphost user@target` | the **jump host**, which relays the session to the **target** |
| Remote forward (`remote_forward`) | `ssh -R remote:target:port user@server` | the **SSH server**, which forwards a port of its own back to the **local target** |
| Dynamic forward (`dynamic_forward`) | `ssh -D socks user@server` | the **SSH server**, which dials what the clients of a local SOCKS5 proxy ask for |

The names in backticks are the stored values in `data.json`; they predate
the OpenSSH wording and are kept so existing data loads unchanged. The
`gateway_*` fields hold the SSH server or jump host, and the
`destination_*` fields hold the remote host or target. `src/lib/sshTerms.ts`
maps each kind to the words the UI shows.

Each shell-capable connection can also define:

- `login_command`. **Keep with tmux** beside it fills in
  `tmux new-session -A -s ssix`, which starts the server's tmux session `ssix`
  or joins it if it runs, so programs survive a dropped connection (see
  [Session resilience](session-resilience.md)). The server needs tmux. The
  name is fixed: every tab, and every connection using it for the same account
  on that server, joins one session, which keeps the folder it started in (a
  second connection's remote path does not move it). Typing `exit` or
  detaching returns to the login shell rather than closing the tab. With
  broadcast input on, two panes in that session get each key twice.
- `remote_path`, the folder a shell starts in (`~` and `~/...` are the login folder) before `login_command` runs
- tags, at most 64 of 64 characters each
- color accent
- verbosity level (see [Diagnostics](#diagnostics))
- extra SSH arguments, at most 1024 characters
- a proxy command (see below)
- a host key alias (see [Host-key verification](#host-key-verification) below)
- SSH agent forwarding (see [Authentication](auth.md), which also covers agent login, keyboard-interactive prompts and FIDO2 keys)

### The connection form

The form shows what a connection needs: its kind, name, hosts and ports, and
how it signs in. Everything else (folder, tags, color, the SSH options above,
session and terminal overrides) sits in one **Advanced options** fold under
them. The fold is closed for a new connection, opens by itself when the
connection being edited or cloned uses any of its options, and opens when a
save is refused for a field inside it. Its fields stay in the page while it is
closed, so nothing typed there is lost.

**Test**, between Cancel and the button that saves, signs in with what the form holds and disconnects at
once, without saving. It runs the form's checks first (except the name,
which a test does not need) and then reports, in a box just above the
buttons, green "Test passed: connected in 0.4 s" or the server's refusal in
red; the box stays until a field changes; a changed host key offers **Trust new host
key** as a failed connect does. What it signs in to:

- Direct: the host, with the credential or the Password / SSH Key tab.
- Jump host: the target, through the jump host, as a shell would.
- A forward: the SSH server only, with its credential; no port is opened.

Limits:

- A server that asks keyboard-interactive questions (one-time codes) cannot be
  tested: its prompts need a terminal pane. Connect to try it.
- A host seen for the first time has its key recorded in `known_hosts`, as a
  first connect would. A key that changed is refused, never trusted silently.
- A test cannot be stopped; it ends at the connect timeout.

### Proxy command and WSL

A connection can reach its first hop — the host of a direct connection,
the jump host, or a port forward's SSH server — through a local
command instead of a TCP connection, like `ProxyCommand` in
`ssh_config`. SSIX runs the command (`/bin/sh -c` on macOS and Linux,
`cmd.exe /S /C` on Windows) and speaks SSH over its stdin and stdout.
`%h`, `%p` and `%r` expand to the hop's host (after any
[`~/.ssh/config` alias](ssh-config-import.md#aliases-when-connecting)), port
and user, and `%%` to `%`; other tokens are refused when the connection is saved. A host or
user containing anything but letters, digits and `. - _ : @`, or starting
with `-`, is refused rather than pasted into the command. Lines the command prints on stderr
appear in the Logs view (source `proxy`), and the command and whatever it
started are stopped when the session closes. On macOS and Linux the reading of
stderr stops then too, even if something the command started (an `ssh` with
`ControlPersist`, say) keeps the pipe open. On macOS the command's `PATH`
ends with `/opt/homebrew/bin` and `/usr/local/bin`, which an app started
from Finder would otherwise not have.

On Windows the **Through WSL** button fills in `wsl.exe -e nc %h %p`,
which connects from inside the default WSL distribution, so SSIX reaches
hosts only WSL can see (its own network, or a VPN running there). The
distribution needs `nc` (`netcat-openbsd` on Debian and Ubuntu). SCP and
port forwards use the proxy too; the copied `ssh` command carries it as
`-o ProxyCommand=…`. Quitting SSIX ends the proxy commands still running.

A host can be an alias from `~/.ssh/config`: when connecting, SSIX uses the `HostName` that applies to it, as `ssh` does. Whole hosts, with their port, user, key and forwards, can be imported: see [Import from SSH config](ssh-config-import.md).

Connections can be filed in nested folders and shown as a tree: see [Folders](folders.md).

In a narrow column, such as a small window with the side panel open, a view's header
buttons wrap under its title, the Connections header shows Import and the add button
as icons, and a connection row's actions go on a line of their own, so the name stays
readable.

## Credentials

Supported credential modes:

- password
- SSH key path
- inline SSH private key
- SSH agent: every key in the agent, or one key picked under **Use one key**
  (see [Authentication](auth.md#ssh-agent))

The connection form's **Advanced options** fold groups its fields into sections (Organize, SSH, Session, Terminal). An option that needs explaining has a **?** beside its label: hover it or focus it with Tab to read the explanation, and Escape closes it.

The connection form can create inline credentials and optionally save them as named credentials. The credential picker ends with **New credential…**, which opens the Password tab with *Save as a named credential* ticked and the cursor in **Username** (the SSH Key tab works the same way).
An inline credential that is not saved under a name belongs to its connection: deleting the connection deletes it too, with its secrets.

Spaces around a credential's name and username are removed when it is saved.
Spaces around a connection's name and hosts are removed the same way.

**Clone…** opens the connection form prefilled from a connection, and
everything in it (kind, jump host or SSH server, tags, color, options) is saved as the
new connection. The original's private inline credential is copied, so
the clone and the original never share one; inline auth entered in the
clone form makes a credential for the clone alone.

A credential that connections use cannot be deleted. Its delete
question lists the connections that use it, on their server or on their
jump host, and Delete stays greyed out while there are any. **Edit**
beside a connection opens its form in Connections, to give it another
credential; when that form closes, saved or not, the question comes back
in Credentials, with the connections still using the credential. It does
not come back when you go on to something else first: another view, or
another form opened from the list (New, Clone, Edit on another connection).

The credentials list only holds redacted credentials. Opening **Edit**
fetches that one credential's saved secrets (`get_credential_secrets`)
and prefills them; the secret fields and the **Save** button are
disabled with a "Loading saved secrets…" status until the fetch
settles. Saving sends the secret fields back only when the user changed
one of them; otherwise the update carries `keep_secrets` and the backend
leaves the stored secrets untouched. If the fetch fails the form shows
the error, locks the secret fields, and still lets the user save the
other fields with the stored secrets kept as they are. Closing the editor without edits never prompts to discard
changes, because the unsaved-changes baseline follows the fetched values.

## Terminals

- tabbed shell sessions: **+** at the end of the tab bar opens a new tab (the Connect picker); the arrow beside it offers Split right, Split down and New broadcast group…
- the tab on screen shows its close cross all the time, the others when the pointer is over them; `Delete` on a focused tab or `Mod+W` closes from the keyboard
- split right and split down, up to 8 panes per tab: each split splits the pane the keyboard was last in, so splits nest (see [More panes](windows.md))
- a split's divider keeps each pane at 15% of its split or more (less once more than 6 sit side by side)
- `Mod+Alt+Arrow` moves the keyboard to the pane that way
- When the tab bar runs out of room its tabs narrow before the bar scrolls: the name is cut with "…", down to a few letters, and shows in full when the pointer rests on the tab. When it does scroll, its scrollbar is a thin bar under the tabs, never over them
- **Move to new window** (the window button at the right of the tab bar, or a tab's right-click menu) puts a tab of live shells in a window of its own without reconnecting, and **Move back to the main window** returns it; the window button in a pane's header moves that pane of a split alone (see [Detached windows](windows.md#l2b-detached-windows))
- each pane of a split has a header with its connection's name, a window button that moves that pane alone to another window, and, set apart from it by a rule, a cross that closes that pane alone
- closing a pane gives its room to the other panes of its split, and the keyboard stays in the pane you were typing in, or goes to the tab's last pane with a shell, once any question about it is answered
- retry failed sessions
- edit source connection from failure UI
- a connection edited from a terminal opens in Connections; Cancel goes back to the terminals (not when the pane it closed was the last one), a save stays in Connections. From Port forwards the form opens beside its list instead; a forward saved as another kind goes to Connections, where it is listed
- GPU-accelerated rendering (xterm WebGL addon) when the WebView supports it, 10 000 lines of scrollback
- right-click pastes into the terminal under the cursor only
- keepalive, auto-reconnect in the same tab and session logs: see [Session resilience](session-resilience.md)
- select all of a terminal, or save its output to a text file, from the tab's menu: see [Terminal UX](terminal-ux.md#copy-and-paste)
- find in scrollback, clickable links, broadcast input, highlighted words, shell integration (Browse files at the shell's folder, jump between prompts, a long command's end), a look per connection, and terminals that keep their state across views: see [Terminal UX](terminal-ux.md)

### Host-key verification

Every SSH connection — direct, the jump host, the target behind it, a port forward's SSH server, SCP and the public-key installer — verifies the server's host key before a password or key is sent.

- The first time a `host:port` is seen its key is recorded in `~/.ssix/known_hosts` (OpenSSH format, so `ssh-keygen -F`/`-R` work on it). A host name of one or two characters is recorded as `[name]:22`. Host names are recorded in lowercase and looked up without their case, as OpenSSH does, so `Web` and `web` are one host. A host the file cannot hold, or that a proxy command would take for an option, is refused when the connection is saved (see "Connection host names" below).
- A hand-edited file keeps its comment and blank lines across the saves SSIX makes, and may have Windows line ends. Lines marked `@revoked` or `@cert-authority`, and wildcard (`*.example.com`) or negated (`!host`) patterns, are kept as they are but not honoured: such a line neither revokes a key nor matches any host.
- SSIX asks the server for the key types it has on record first, as OpenSSH does, so a server holding several keys presents the one that can be checked.
- If the key later differs the connection is refused, also when it is a key of a type not on record for that `host:port`: a fresh key of another type is what an attacker would present. The failure view names the host, shows the new SHA256 fingerprint and offers **Trust new host key**, which reconnects and accepts a key with that fingerprint and no other: that key replaces every key recorded for that `host:port`. If the server presents another key by then, nothing is recorded and the failure view shows the new fingerprint. Use it only when you know the server was reinstalled or re-keyed.
- A connection's **Host Key Alias** (Advanced) is the name its own server's key is recorded and checked under, in place of `host:port`, like `HostKeyAlias` in OpenSSH: `prod-db` is recorded as `prod-db`. It is for machines that share an address, such as `10.0.0.5` behind two different jump hosts, or one address that several machines take in turn; without it the second machine is refused as a changed key. It applies to the connection's own server (the target of a jump connection, the SSH server of a port forward), not to its jump host, and to shells, Files, SCP, scripts and Install key. It is checked like a host name, and the copied `ssh` command carries it as `-o HostKeyAlias=…`. The ssh-config import reads it from `HostKeyAlias`.
- A port forward refused for a changed key shows the same fingerprint and **Trust new host key** in its row's details, which trusts that key and starts the forward again. SCP and bulk SCP (on that host's row), a script run (on that host's card) and Install key show the same fingerprint and **Trust new host key**; once it is trusted, run the action again.
- Connections time out after 10 s (TCP) / 15 s (SSH setup) instead of hanging on a dead host.

### Terminal tab keyboard shortcuts

The terminal tab bar is a true WAI-ARIA tablist. With focus on a tab:

- **Arrow Left / Arrow Right** — move focus and selection between tabs. The
  keyboard stays on the tab reached, so the next arrow moves on; **Enter** or
  **Space** hands it to that tab's terminal. A tab shown with a click or a shortcut hands the
  keyboard to its terminal at once.
- **Home / End** — jump to first / last tab
- **Delete** — close the focused tab. **Cmd/Ctrl+W** closes the active tab while
  the Terminals view is showing (on Linux and Windows, not from inside a terminal
  or a field).
- The "x" affordance on tabs is mouse-only.

## Snippets

Saved commands with `{{variable}}` prompts, pasted into the active terminal and never run for you: see [Snippets](snippets.md).

## Port Forwards

- local forwards (`ssh -L`): SSIX listens on `<bind address>:<local port>` and
  forwards each connection through the SSH server to the remote host
- remote forwards (`ssh -R`): the SSH server listens on its own loopback and
  each connection comes back to a target on this machine's side
- dynamic forwards (`ssh -D`): a SOCKS5 proxy on `<bind address>:<SOCKS port>`
  whose connections the SSH server dials, resolving names itself
- local and dynamic forwards listen on `127.0.0.1` unless given another IP address,
  and the form warns when other machines could reach it
- one row per forward with status indicator: grey for not connected, an amber spinner while connecting,
  green for connected, red for connection errors and for a forward whose
  connection was lost
- a running forward's row shows its upload and download speed
- expandable inline detail panes beneath each forward, with the total uploaded and
  downloaded, its client count and last client error; multiple rows can stay
  expanded
- stopping a forward drops its clients, and a forward whose session dies closes
  its port and says so
- **+ Forward**, in the view's header and in the empty list, opens the
  connection form on a local forward (its type can still be changed)
- each row's `⋯` (or a right-click) has Edit…, Clone… and Delete…
- the connection form opens beside the list, in the panel column, as it does
  in Connections: the forward being edited stays in view, and the form closes
  back to Port forwards (`ConnectionFormPanel`, mounted by both views)

See [Port Forwards](forwards.md) for details.

## Creating Several Connections

In a new connection's form, with the type **Direct**, **Several connections
at once** (under the type) turns the name and host fields into a table, for
servers that share most of their settings, as a row of servers does.

- **Shared by all**: everything else in the form: the port, the
  authentication, tags, folder, color, login command and the advanced options,
  filled in once. A host key alias names a single host, so it is refused here.
- **One row per connection**: a name and a host, and the port and tags too when
  **Port varies** or **Tags vary** is ticked (a row's tags are added to the
  form's). Rows are typed, or pasted: one per line, the cells separated by tabs
  (as a spreadsheet copies them), commas or semicolons, in the order of the
  columns. A line with a host alone takes it as its name too; a first line
  reading `Name`, `Host` is taken for a header and skipped; a quoted cell loses
  its quotes. A line with more cells than the columns shown keeps them and is
  refused until **Port varies** or **Tags vary** places them (the port first),
  or the row is edited, which drops them.
- A password or key typed in the form (the **Password** or **SSH Key** tab) is
  saved once as a named credential, in the Credentials list, which every
  connection uses: a private one would belong to a single connection.
- **Test** and **Install on remote** are not offered: they go to one host.
  Open one of the connections to try it, or its form to install a key.
- **Create N connections** saves them all in one go. Each row is checked as
  the form checks one connection (name, host, port, the tags with the form's),
  a name used twice or already saved included; the message names the row and
  its cell is marked. If the save is refused, none is created and the message
  names the row.
- Not offered when editing or cloning a connection, or for the other types.

## Export And Import

The Connections header's **Import** menu holds three things: import from an
SSH config file ([SSH config import](ssh-config-import.md)), import from an
SSIX export, and export.

**Export connections…** lists every connection, all ticked. Untick the ones to
leave out, choose whether their **tags** (with the colors of those tags) and
**folders** go with them, then
**Copy JSON** to the clipboard or **Save to file…**. The JSON holds each
connection's own fields (name, host, kinds and ports, options, color) and no
credential: no credential id or name, no password, no key. A proxy command,
login command and extra SSH arguments go out as written, so keep secrets out of
them, as for [Git Sync](git-sync.md). It is marked
`"format": "ssix-connections"` with a version, so another JSON is refused on
import and an export from a newer SSIX says so.

**From an SSIX export…** takes the JSON pasted in its box or opened from a
file, and lists the connections in it. Nothing is saved until **Import**.

- Each row says what is already here that it matches: the same name (ignoring
  case), or the same kind going to the same host and port. A match starts on
  **Skip**; a new one on **Import**. **Keep both** adds it as `name (2)`,
  **Replace** writes it over the match, which keeps its id and its own
  credentials. Import of a name already taken, in any case, is reported, not
  saved, and two rows replacing the same connection replace it once.
- A connection that runs something on this computer or reaches past it says
  so under its name: a proxy command, a login command, extra SSH arguments, a
  forward listening for other computers. It starts on **Skip**, as in the SSH
  config import.
- Import sends the JSON as it was read: edited since, it asks to be read again.
- **Import tags** and **Import folders** leave those out when unticked. With
  the tags come their colors from the export, for a tag that has none here: a
  color set on this computer is kept.
- **Credential**: what the added and copied connections sign in with, through a jump
  host as well. With none picked, a direct connection asks for its login when
  it opens (see [A connection without a credential](auth.md)); a jump host or
  forward needs one, and Import waits until one is picked or they are skipped.
- One that cannot be saved is reported with its reason; the others are saved.

## Selecting Several Connections

In the list, tile and folder layouts, **Ctrl-click** (Cmd-click on macOS) picks a
connection without connecting, and **Shift-click** picks every row from the last
one picked, in the order shown. A plain click still connects. In the Tag groups
layout, Ctrl-click on a tile picks all of the tag's connections, and again lets
go of them; a tile whose connections are all picked is marked.

**Select** in the header turns on Select mode: each row shows a tick box and a
plain click picks it (a tile, its tag's connections) rather than connecting.
**Done** on the bar, Escape with nothing picked, or leaving Connections ends it.

A bar above the list says how many are picked and offers the actions every
group of connections has, from the one list a tag's and a folder's menu use too
(`GROUP_ACTIONS` in `src/services/groupActions.tsx`): the four most used as buttons,
the rest under **More…**. Enter or Space on a row in Select mode picks it too.

- **Connect…**, **Disconnect…** and **Delete…**: the same confirmation as a
  tag's, with the connections listed and ticked. Disconnect closes everything
  they have open, as a tag's does. Delete can be undone for a few seconds (see
  [Undo a delete](#undo-a-delete)).
- **Edit…**: a panel where each field has a tick; only the fields ticked change,
  on every connection picked: credential (a direct connection's, and a jump
  host's target; a forward keeps its own), port (direct connections), tags to add
  and tags to remove (ignoring case), folder, color, login command, remote
  folder. An empty text clears that field. Every connection is checked as its
  form would check it; if one is refused nothing is saved, and the message names
  it.
- **More…**: the rest of that list: Open as a broadcast group…, Transfer files…,
  Run a command…, Run a script… and Copy SSH commands, as in
  [the tag's menu](#the-tags-menu).
- **Clear**, or Escape in the list, lets go of the rows, as does a new search or
  another layout. Closing a folder lets go of the rows it hides. Letting go of a
  tag keeps the connections another picked tag holds too, so that tag stays
  picked whole; a tag that lies inside the one let go of (or holds the same
  connections) keeps nothing, and a tag's tile always lets go of all its
  connections when the other tags would keep every one.

A tag's menu has **Edit connections…** too, for all of the tag's connections,
and so does a folder's (see [Folders](folders.md)).

## Undo a delete

Deleting connections (one from its row, or several from a tag or the bar of
selected connections) still asks first. Once confirmed they leave the lists at
once, their running port forwards stop, a connection form open on one of them
closes (what was typed in it is not kept), and their terminals waiting to
reconnect stop trying (Retry stays). A toast at the bottom says **Deleted …**
with **Undo** for 8 seconds; the time stops while the pointer or the keyboard
is on it, and `Mod+Z` does the same as Undo outside a text field, a terminal or a dialog. Undo brings
them back as they are saved (nothing was deleted yet) and starts again the
forwards the delete stopped. The toast's **×** deletes them at once. They are deleted for good, with the private credential
only they used, when the time is up, when another delete starts, when the
window closes, and before anything that must agree with the screen: saving or
importing a connection, deleting a credential, a backup or its restore, an
export, a Git Sync commit (`src/lib/pendingDeletes.ts`). A delete that fails
puts them back and the toast says which and why
(`src/store/useUndoDeleteStore.ts`).

## Search, Tags, And Colors

- search filters the loaded list in the frontend (`src/lib/search.ts`); no backend call per keystroke
- query terms are AND-matched, case-insensitive
- in every tag field (connections, snippets), Enter, comma or Space adds the tag being typed, and pasted text is split on spaces and commas; Backspace in an empty field removes the last one. A tag saved earlier with a space in it is kept as it is
- matches run across connection name, host, jump host / SSH server, target / remote host, tags and folder path; the same matcher powers the Connect Picker
- color accents appear on connection cards and terminal tabs, as a short bar
  inside the left edge that takes no room, so colored and uncolored rows line up
- a tag can have a color (**Color…** in the tag's menu, in the Tag groups layout). A connection with no color of its own shows the color of its first tag that has one, in the order its tags were given; the connection form says so beside **None**. Tag colors are saved in Settings (`tag_colors`) and go with Git Sync

## SCP File Transfer

- upload files
- download files
- upload directories recursively
- download directories recursively
- direct and jump host connections supported
- port forwards are not SCP targets
- **Stop** ends a running transfer; the target stays as it was, and a folder keeps the files it finished

See [File Transfer](file-transfer.md) for behavior and limitations.

## Files

See [Files (SFTP)](sftp.md) for the two-pane browser: transfers with progress and cancel, file operations and edit in place.

## Scripts

The **Scripts** view (sidebar) keeps scripts you run on several hosts at
once, and runs a command you do not want to keep.

- **Command**, the first row of the list, is always there: a command to
  run once, which is not saved. Type it, choose what it **runs on**, tick
  hosts and **Run on N hosts**, as for a script. It runs with the default
  interpreter (`sh -s`, or `powershell` on Windows) and can be up to
  256 KiB. Run is off while the field is empty. The text stays while you
  visit other views, until the app closes. With no saved script the view
  opens on it, and after a run of it too.
- **Save as script…** under the command opens the script editor with the
  command and what it runs on filled in; once saved, the new script is
  selected. **Save as snippet…** opens the Snippets view with the form of a
  new snippet holding the command. Either way the text is kept: it is in the
  field again when **Command** is picked.
- The results of a run of the command say which text they are of, since the
  field can be changed after the run.
- The field takes the keyboard when **Command** is picked, in the list or from a
  connection's menu, not when the view merely opens on it.
- **Run a command…** in a connection's menu (`⋯` or a right click in the
  Connections view) opens this view on the command, with that connection as
  the one host ticked.
- **+ Script** opens the editor in the side panel: a name, what it
  **runs on**, the **interpreter** and the script itself. Names are
  unique; a script can be up to 256 KiB.
- **Linux, macOS, BSD** (the default): the interpreter is the command the
  server runs; it reads the script on its standard input, so nothing is
  copied to the host first. Presets cover `sh -s` (the default), `bash -s`
  and `python3 -`; any other command that reads a program from stdin works
  too. The interpreter is started through the host's POSIX `sh`.
- **Windows** (Windows OpenSSH servers): the script is PowerShell, run by
  `powershell` (Windows PowerShell, built in; the default) or `pwsh`
  (PowerShell 7), or a path to either without spaces. It works with
  either cmd or PowerShell as the server's default shell. The exit code
  is the script's `exit`, else the last program's exit code; an uncaught
  error exits 1. Errors that don't stop the script (`Write-Error`, a
  missing path in `Get-Item`) leave it at 0: use `exit 1`, or set
  `$ErrorActionPreference = 'Stop'`, to make them fail the host.
  Switching platform swaps a preset interpreter for the other platform's
  default; a command you typed stays. A Windows script starts a fraction
  of a second later than a POSIX one: PowerShell first compiles
  the small helper that lets Cancel stop it.
- Select a script to see its body and the hosts it can run on: every
  direct and jump host connection (port forwards cannot run scripts).
  Tick hosts, or **All hosts**, and **Run on N hosts**. **Tick tag…** and
  **Tick folder…** add the hosts of a tag, or of a folder and its subfolders,
  to those ticked, so a group means the same thing here as in Connections.
- **Run a script…** in a connection's menu (`⋯` or a right click in the
  Connections view) opens this view with that connection as the one host
  ticked. It stays ticked while you choose the script, until you leave the
  view. Nothing runs before **Run on 1 host**.
- The script starts on the picked hosts at the same time, up to 32 of
  them; past that, a host starts as another finishes, and its card says
  **waiting for its turn…** until then. Each host
  gets its own card as it finishes: success when it exits 0, otherwise
  the exit code, the signal that killed it, or the connection error, plus
  how long it took, its standard output and its standard error.
- One script runs at a time, the command included: while it runs, another
  script's **Run** is off and says **Another script is running.**
- **Cancel** (shown on the running script while it runs) stops every host that has not
  finished: the script and everything it started get SIGTERM (on Windows
  they are ended together, see below), and the
  card shows **cancelled** with the output printed so far. Hosts that had
  already finished keep their result.
- Each stream keeps the first 1 MiB of output; the card says when output
  was cut. A script still running after 10 minutes is stopped the same way
  as a cancel.
- The last run's results stay while you visit other views, and running
  again starts from the hosts you picked last time.
- Each run is also logged (source `script`) in the Logs view, and a
  connection's verbosity adds its `ssh -v` lines there as for a shell.
- Scripts are saved in `data.json`, so Local Backups and Git Sync carry
  them. Deleting one asks for confirmation first.

## Git Sync

- sanitized config export into `.ssix-sync/`
- exact diff view
- fetch, pull, commit, push
- one-click sync
- asks before an action would lose a hand edit in `.ssix-sync/`, and only then
- sidebar pending indicator for local or remote changes

See [Git Sync](git-sync.md) for details.

## Local Backups

Settings → **Backups** keeps ZIP copies of `~/.ssix` in `~/.ssix/backups`:
`data.json` (connections, credentials, settings), `secrets.json`
(passwords, passphrases and inline keys) and `known_hosts`. Unlike Git
Sync, a backup holds the secrets, so archives are created readable only by
you (0600, in a 0700 folder) and never leave the machine. The secrets stay encrypted in
the archive as they are on disk; restoring them on another computer needs
the master password they were saved under (see [secrets.md](secrets.md#backups)).

- **Back up automatically** (on by default) checks a minute after launch
  and then every ten minutes, and takes a backup once the chosen
  frequency (every hour to every week, default every day) has passed
  since the newest backup — unless nothing changed since then. A backup
  dated further in the future than that frequency (taken while the clock was
  ahead) is not counted.
- **Automatic backups kept** (default 10) prunes the oldest automatic
  backups. Manual, "before restore" and "before forget" backups stay until you
  delete them.
- **Back up now** takes a manual backup.
- **Restore** first shows what it would change, beside the list: connections,
  credentials, scripts and snippets that come back, go or change (field by
  field, old → new), settings that change, credentials whose password,
  passphrase or key differs (named only: no secret value leaves the backend)
  and known hosts added or removed. "Restore…" goes on to the confirmation;
  it stays available when the comparison itself fails, as with a damaged
  `data.json` the restore would replace.
- **Restore backup** (the confirmation, red as it replaces everything) checks the whole archive before it
  touches anything: only the expected files, each matching the size and
  SHA-256 in its `manifest.json`, contents SSIX can load, and a format no
  newer than this build. It then backs up the current files as a "before
  restore" backup, so a restore can itself be undone, and replaces the
  live files with the archive's; a file the archive does not hold is
  removed. Connections, credentials and settings reload at once.
- An archive SSIX cannot read is listed with the reason and can only be
  deleted. An empty `ssix-backup-*.zip` less than a minute old is not listed:
  it is a name a backup has claimed and is still writing. An older empty one
  (left by a crash) is listed as broken, so it can be deleted.

Each archive is written in full before it appears under its final name
(`ssix-backup-YYYYMMDD-HHMMSS-mmm.zip`, UTC), so a crash never leaves a
half-written backup in the list.

## Diagnostics

- backend logs
- frontend logs
- per-connection verbosity, modelled on `ssh -v`. Each level adds
  `debugN: [host:port] …` lines to the backend logs for every hop of the
  connection (jump host, SSH server, target), SCP included:
  - **-v**: connecting, server version, key exchange and host key
    algorithms, the server host key and its fingerprint, the
    authentication methods the server allows and which one succeeded,
    session channel, PTY and shell requests, `direct-tcpip` channels and
    forwarded connections
  - **-vv**: the socket peer, the negotiated cipher, MAC and compression
    in each direction, the startup command, closed forwarded connections
  - **-vvv**: the algorithms SSIX offers and how long the TCP connect,
    key exchange and authentication took
  From -v the terminal also starts with a "Connected to …" line.
  Passwords and key contents are never logged.
- screenshot capture with `Mod+Shift+P`, saved to the desktop, with a toast
  naming the file

## SSH Key Utilities

- generate keypairs
- choose storage mode for generated keys. A custom path must be absolute (`~` is
  not expanded), and generating is refused if that file or `<path>.pub` exists, a
  link included, even one whose target is gone. A
  folder SSIX has to create gets mode 700; one that exists keeps its mode. Each
  file is created exclusively and written in place, never through a temp file, so
  a crash leaves no hidden copy of the private key; if the `.pub` cannot be
  written, the private key is removed again. A comment with a control character
  is refused, since a newline would split the public key
- a passphrase set while generating fills in the credential's Passphrase field,
  so saving the credential is enough to log in with the encrypted key;
  generating a key with none clears the field
- install public key on remote hosts. From the connection form, **Install
  on remote** fills in the host being edited (on a jump host connection, its
  target, reached through its jump host, which signs in with its own saved
  credential; the one-time password is the target's) and follows the form until an install starts; the panel then stays
  on the host it installs on. If that install fails and the form was changed
  meanwhile, the panel moves to the form's host and empties the password, so
  the one typed for the failed server is not sent to the new one; it says so.
  The panel's fields are locked while an install runs. It uses the
  connection's proxy command as a shell does (to the jump host if there is
  one), and **Install on remote** first checks the hosts, ports, Host Key Alias and
  proxy command under their fields. The jump host, proxy command and Host Key
  Alias apply only while the panel's host and port are the form's (host names
  compared without case): another host typed in the panel is reached directly
  and its key checked under its own name, and the panel says so. The route is
  taken when Install is pressed: while the install runs and with its result,
  the panel describes the route that install used, whatever the form becomes
  meanwhile. The panel checks its Host as a save would, under the field, and
  refuses a retry through a jump host the form has emptied or left without a
  credential, or while a port field of the form it follows is in error (it
  never falls back to the saved port). Only the last attempt's errors are
  shown: a new submit clears the previous install's error. Once an install has
  been sent (a submit refused by these checks does not count), the panel stays
  until it is closed, even if the form's host, jump host or key is cleared
  meanwhile, so its result is shown
- **Browse for an existing private key** via the native file picker:
  the SSH Key tab in the credential form has a folder icon next to the
  Private Key Path input that opens the OS file dialog (powered by
  `@tauri-apps/plugin-dialog`). Selecting a file writes the absolute
  path back into the input and clears the "Private key path is
  required" inline error if it was showing. Cancelling the dialog
  leaves the existing value untouched, so users who prefer to type a
  path can still do so.

## Settings

Settings is split into tabs, listed down its left side: Appearance, Terminal,
Sessions, Files, Sync and backups (Git Sync and backups), Security, Shortcuts and About.
One tab shows at a time, and Settings opens at the tab it was left on while
the app runs. A tab holding a value refused under its field (a Git remote or branch,
a session log folder) carries a red dot, so the reason is found; a save the
backend refuses shows at the top of the panel, whichever tab is open. Every control auto-saves; there is no Save button. Writes are debounced
(300 ms after the last edit, `SETTINGS_SAVE_DEBOUNCE_MS` in
`SettingsPanel.tsx`) so toggling several switches or clicking through
swatches produces a single `save_settings` call carrying the final
state. The pending save is flushed immediately when the panel is
closed, when the window loses focus or is hidden, and on page unload,
so the persisted state always equals what the panel shows. Beside the
panel's title, "Saving…" shows from an edit until its write lands, then a
green "Settings saved" stays until the next edit. A text field saves when
it is left, on Enter, or when the panel closes. **Revert changes** puts
back every setting changed in the panel since it opened, and only those:
a change made elsewhere meanwhile (a sidebar reorder, the theme shortcut)
stays. It is greyed out while there is nothing to put back. A value the backend
would refuse (a relative session log folder, a Git remote or branch git
would read as an option) stays in its field with the reason under it and
is not sent, so the other settings keep saving; any other refusal is
shown at the top of the panel for the final state of the burst.

- theme (light / dark; switching previews immediately and auto-saves on
  change; terminal panes follow it too, swapping between the Tokyo Night
  and Tokyo Night Day colors, on the app's own background, live without
  reconnecting; the light theme uses the dark theme's slate;
  both themes are calibrated to meet WCAG AA — body text and
  tertiary metadata such as timestamps stay above the 4.5:1 contrast
  ratio on both themes)
- font family
- font size
- color scheme: the accent of buttons, focus rings and the active tab. Each
  of the twelve colors has a bright shade in the dark theme, with a dark label
  on a button, and a deeper one in the light theme, with a white label; a
  connection's or a tag's color follows the theme the same way
- list/tile layouts per section (the Connections view also offers
  **Tag groups** — see [Tag groups](#tag-groups) — and [Folders](folders.md))
- default terminal open mode
- copy selection to clipboard automatically (off by default; the whole app, not
  from anything editable: see [Terminal UX](terminal-ux.md#copy-and-paste))
- sidebar buttons shown or hidden (Appearance)
- highlighted words and colored timestamps (Terminal; see [Terminal UX](terminal-ux.md#highlighted-words))
- keepalive, auto-reconnect and session logs (Sessions; see [Session resilience](session-resilience.md))
- Files: show the Size column (on by default; see [Files (SFTP)](sftp.md))
- Git Sync repository settings, and backups (Sync and backups)
- where saved passwords are kept, and the master password (Security; see [Saved passwords](secrets.md))

### About

The About tab of Settings says which version this is, who makes SSIX, where
the source code is and its license (MIT). The links open in the default browser.
The version is the one the repository carries, which a release tag must
match, so a dev build shows the last release (see `docs/development.md`).

**Updates.** SSIX asks GitHub for its latest stable release
(`api.github.com/repos/gregorybarille/ssix/releases/latest`) when it starts,
and when **Check now** is pressed. When that release is newer, a dot marks the
Settings button at the foot of the sidebar and the About tab, which shows its notes and **Open download page**. Nothing is
downloaded or installed: the page opens in the browser. It is the app's only
request to the internet; it sends the app's name as its user agent and nothing
about the user, the machine or the connections. **Check for updates at start**
turns the start-up check off (`update_check` in settings). A failed check is
only logged, and shown under **Check now** when pressed.

**Show third-party licenses** lists what ships inside SSIX with the license each
part declares, and filters by name or license. It gives names and license
identifiers, not the full license texts. The list is the generated file
`src/lib/thirdPartyLicenses.json`: see `docs/development.md`.

## Sidebar

The left sidebar holds one icon button per view, in two groups. The top group
is for what you use every day: Connections, Files, Port forwards, Scripts and
Snippets. The bottom group is for what you use now and then: Credentials, Logs
and Git Sync. Terminals is first, above both, and always in its place: greyed
out (its name ends "none open") while no terminal is open, so opening the first
one moves no other button. Settings is last, under both groups, and carries the
update dot. An order saved while Snippets started the bottom group, with
Snippets still first there and Scripts last of the top group, moves it beside
Scripts once (schema 5); an order where it was moved is kept.

To reorder the groups, press and hold a button until it is outlined, then drag
it: within a group, or to the other one. A line shows where it will land, Escape
cancels, and letting go outside the sidebar leaves it where it was. A move before
the outline appears does nothing, and a hold released without moving is a click.
Right-clicking a button, or pressing `Shift+F10` on it, offers **Move up**,
**Move down**, **Hide** and **Reset order**; moving down from the end of the top group
enters the bottom one. The order is saved in settings. A refused save (or a
refused layout change) shows a banner with Retry, which makes that one move again
on the order as it is then; the banner goes once settings reload (a backup
restore, for instance), and a later save of the other kind leaves it. A view added by a later
version goes at the end of its group. Terminals and Settings do not move.

**Settings › Appearance › Sidebar** has **Show names under the icons**
(`sidebar_labels`, off by default), which widens the sidebar a little and writes
each button's name under it, and a switch per button to show or hide
it. Connections, Terminals and Settings are always shown.
A hidden view keeps its data and its place in the order: moves skip over it,
and shown again it comes back after the button it followed. Hidden views are stored as `sidebar_hidden` in settings.

Hovering a button, or focusing it from the keyboard, shows a
tooltip on its right with the view's name and one line on what it is for,
so the icons can be learned without trying each one. The tooltips share
one provider (`<TooltipProvider>` from `src/components/ui/tooltip.tsx`):
the first opens after 300 ms, and moving to the next one shows it at once.
Each button's accessible name stays its `aria-label`, which also carries
the terminal count and Git Sync's pending-changes state.

## Title Bar

The name sits in the middle of the bar, alone and larger than the app's text.
It is decorative and takes no clicks, so the bar can still be dragged from
there.

SSIX renders its own draggable title bar so it can host (on Windows / Linux)
the minimize / maximize / close window controls. Settings is at the foot of
the sidebar, not here.

- macOS uses the native traffic-light buttons and nothing is rendered on the
  right. The window is moved by the app itself while the empty
  bar is held (`src-tauri/src/window_drag.rs`): recent macOS refuses the system
  move Tauri's drag region asks for. Double-click still zooms it.
- Windows / Linux render Minimize, Maximize/Restore, and Close buttons.
  The Maximize button's icon and `aria-label` (`"Maximize window"` vs
  `"Restore window"`) are driven by an `onResized` subscription on the
  Tauri window so the OS — not optimistic local state — is the source of
  truth. This means the icon stays correct after double-clicking the
  title bar, after OS-level shortcuts (Win+Up, F11, Super+Up), and after
  window-snapping behaviour that bypasses our toggleMaximize handler.

## Side Panel

Editors (connection,
credential, script and snippet forms), the snippet palette, SCP and bulk SCP, key generation and key install open
in a panel column on the right of the app, beside the current view, so
the list you came from stays visible and usable. The column only takes room
while something is open in it.

- A panel stays open while you click or tab around the view beside it;
  Escape, **Cancel** or its close button close it.
- Opening another editor from the list (Edit on another row, **+
  Connection**) replaces the open one at once if it is unchanged, and
  asks first if it has unsaved changes (see
  [Unsaved-changes guard](#unsaved-changes-guard)).
- Two things do not use the column. The quick-connect picker (Cmd/Ctrl+K) is a
  centred palette, and confirmations appear in the middle of the window (see
  [Destructive-Action Confirmations](#destructive-action-confirmations)).

`<DialogContent>` portals into the column (`src/components/ui/panel-slot.tsx`,
mounted by `App`), and its `kind` prop picks `panel`, `confirm` or
`palette`.

## Destructive-Action Confirmations

SSIX shows an in-app confirmation before any destructive action:

- deleting a connection
- deleting a credential
- deleting a script, a snippet, a folder or a backup
- deleting files in the Files view
- disconnecting a port forward
- closing a live terminal pane
- closing a tab whose panes still hold a live SSH session
- closing the window (its close button, Alt+F4, Cmd+W, or Cmd+Q on macOS)
  while an edit is not uploaded, a transfer runs, a shell is open (in this
  window or a [detached one](windows.md)), a port forward runs or is starting,
  a script is running, or a connection, credential, script or snippet form has
  unsaved changes. The question names what would be lost; with none of these
  the window closes at once. Closing a detached window asks only about its own
  shells, and ends only them. On macOS the app menu's Quit asks the window to close instead of
  ending the app directly, so Cmd+Q goes through the same question. If the
  app's page is frozen and does not answer, closing again a second or more
  later closes the window anyway

A confirmation appears in the middle of the window and dims the app behind it,
which waits for the answer, including an open side panel. Escape, **Cancel** or
its close button dismiss it; a click outside does nothing, so a stray one cannot
answer it.

Confirmations default focus to the **Cancel** button so an
accidental Enter press never destroys data. The Left and Right arrow keys move
between the buttons of a confirmation, or of a panel's footer, as Tab and
Shift+Tab do, and stop at the first and the last. Failed sessions, ones
still connecting, and ones whose shell ended by itself can be dismissed without
confirmation, as a pane or as a whole tab, since there is nothing to lose. In the
pane of a shell that ended, **R** opens a new one; Settings → Sessions can close
such a pane by itself instead (see [session-resilience.md](session-resilience.md#a-shell-that-ended-by-itself)).

When a panel or confirmation closes — whether through Cancel, Confirm or the
Escape key — focus returns to the control that opened it. This holds even when the panel is opened from React state rather
than via `<DialogTrigger>` (the pattern used everywhere in SSIX), which
the stock Radix focus-restore can't always handle on its own. The
shared `<DialogContent>` primitive in `src/components/ui/dialog.tsx`
tracks the last interactive element the user touched outside any open
panel (via document-level `focusin` and `pointerdown` capture
listeners) and restores focus to it on close.

## Form Accessibility

The Connection and Credential forms surface submit/validation failures
in an `role="alert"` region with `aria-live="assertive"`, so screen
readers announce the error as soon as it appears. The submit button is
wired to that error via `aria-describedby`, giving keyboard users
context as they re-focus the action.

The Connection and Credential editors open in the side panel next to
their lists. Both use a sticky footer layout: the form body scrolls
inside the panel while the
**Cancel** / **Test** / **Create** (or **Save**) action row stays pinned to the bottom and never
disappears, regardless of viewport height or expanded panels (Advanced
options, inline credentials, etc.).

### Port validation

Port inputs (direct port, jump host / SSH server port, target / remote port, local port)
parse strictly via the `parsePort` helper in `src/lib/port.ts`:

- Empty input is treated as "missing" so callers can decide whether the
  field is required for the active connection type.
- Non-integer or non-numeric input shows the inline error
  *"Port must be a whole number"*.
- Values outside `1..65535` show *"Port must be between 1 and 65535"*.
- Invalid input never silently coerces to `22` (the previous
  `parseInt(...) || 22` behaviour); the form refuses to submit until
  every active port field validates, and each field individually gets
  `aria-invalid="true"` plus an `aria-describedby` link to its inline
  `role="alert"` error.

### Required field validation

Required text fields use the same per-field inline-error pattern as
ports. On submit the form collects every problem at once and surfaces
each one next to its input. The first field refused is scrolled into view
and focused, and the form's own message sits above the Save button rather
than at the end of the form. The forms set `noValidate`: the browser's own
"required" bubble would stop this check and point somewhere else.

- ConnectionForm: **Connection Name**, **Host** (direct), **Jump Host**
  + **Jump Host Credential** + **Target Host** (jump host), **SSH Server
  Host** + **SSH Server Credential** + **Remote Host** (local forward),
  and the target authentication for Direct and Jump host (a port
  forward only authenticates to its SSH server):
  - **Saved Credential**: a credential must be picked; "None" shows
    *"Credential is required"* (*"Target credential is required"*
    on a jump host connection).
  - **Password** / **SSH Key**: the inline fields get the same checks
    as the credential form (`credentialFieldErrors` in
    `src/lib/credentialValidation.ts`): **Username**, **Password** or
    **Private Key Path**, and, when *Save as a named credential* is
    ticked, a **Credential Name** that no saved credential already uses.
  Everything is checked before the inline credential is created. If the
  backend still refuses the connection (a name already taken, say), the
  form deletes the credential it made for it, so retries never leave
  unused credentials behind.
- CredentialForm: **Credential Name**, **Username**, and either
  **Private Key Path** or **Private Key Contents** when the SSH Key
  tab is active.

#### Connection host names

Every host a connection saves (**Host**, the jump host or SSH server, and
the target) must be a host name as OpenSSH takes it: at most 255
characters, no spaces, commas, quotes or shell characters (`` '`"$\;&<>|(){} ``),
and not starting with `-` or `#`. A comma or a leading `#` could not be
recorded in `known_hosts`, and a leading `-` would read as an option to a
proxy command. A **Username** cannot start with `-` either, for the same
reason. The form shows the error under the field (`hostError` in
`src/lib/host.ts`, `credentialFieldErrors`), and `add_connection`,
`update_connection`, `clone_connection`, `add_credential` and
`update_credential` refuse the same values. A proxy command refuses such a
host or username at connect too, for connections saved by older builds.

The offending input gets `aria-invalid="true"` and an
`aria-describedby` link to a sibling `role="alert"` message; typing
into the input clears the error immediately so the validation feels
responsive instead of nagging.

The backend enforces the credential rule too: `add_connection`,
`update_connection` and `clone_connection` refuse a Direct or Jump host
connection without a credential, a jump host or port forward without a
credential for its jump host or SSH server,
and any credential id that no longer exists. A connection never points
at a deleted credential: deleting a credential that connections still
use is refused with their names, and references that older builds left
behind are cleared when the data loads, so the form asks for a new
credential inline.

A refused save keeps everything the user entered. The forms submit
through `submitWithoutReset` (`src/lib/formSubmit.ts`) instead of
`<form action>`, because React resets an action form after every
submission and Radix Select, Checkbox and RadioGroup answer that reset
by returning to their initial value: a picked credential would silently
go back to "None".

## Connection List Actions

Every tile has the same size: its name, its address and its tags take one line
each, cut at the tile's edge, and the tags that do not fit show when the pointer
rests on them. The list layout shows every tag.

Each connection row and tile shows two buttons, always visible (no
hover reveal, so they work for keyboard and touch users too):

- **Connect** (green play icon), the one thing a row is for. A click
  on the row itself does the same.
- **More actions** (`⋯`), which opens the row's menu under the button.
  It is the same menu as a right click or Shift+F10 on the row; a
  second press on `⋯` closes it. Its items go from the host to the
  connection itself:
  - where to open it this once, whatever the default open mode: **Open in
    split** (beside the active terminal, while one is open) and **Open in new
    window** (a tab here, moved to a window of its own once its shell is live:
    a login question is answered here first; then the view it was opened
    from comes back);
  - on the host: Browse files, Transfer files…, Run a command…, Run a
    script…, Paste a snippet…, and while a terminal of it is open **Go to
    its terminal**; while anything of it is open here (a terminal, a port
    forward, the Files view), **Disconnect…**, which lists what it has open
    and closes it all once confirmed, as a tag's Disconnect… does;
  - Copy SSH command;
  - Edit…, Clone…, Move to folder… (folder layout);
  - Delete…, apart at the end.

  An item that asks for more before it acts (a form, a dialog, a
  confirmation) ends in "…".

Browse files, Transfer files…, Run a command…, Run a script… and Paste a
snippet… are left out of a port forward's menu, since a forward has no
shell. See [Scripts](#scripts) and [Snippets](snippets.md) for the last
three.

A row whose connection has a terminal open shows a green dot after its
name ("open in a terminal" in its name for a screen reader). A connection
that is not a plain one (a jump shell, a port forward) shows its kind as a
small capitalised word, not as a chip, so it is not taken for a tag. Rows
end with their two buttons: there is no arrow after them.

### Empty lists

An empty list says what goes in it and offers the way to fill it, under its
words: Connections (in every layout) has **+ Connection** and **Import from
SSH config**, which opens the same panel as the header's Import menu (not while
the list is loading or failed to load). The folder layout, which leaves port
forwards out, says so when they are all there is;
Credentials has **+ Credential**, Snippets **+ Snippet** and Scripts
**+ Script** (Credentials and Snippets, too, only once their list has
loaded). The words are a polite live region; the buttons sit outside it
(`EmptyState` in `src/components/ui/EmptyState.tsx`). Once the first item is
made, the button is gone: closing the form gives the keyboard to the list's
row instead.

### List Keyboard Navigation

The connection list and the credential list both implement a roving
tabindex pattern (via the shared `useRovingFocus` hook in
`src/hooks/useRovingFocus.ts`):

- Only one row is in the page tab order at a time. `Tab` enters the
  list onto the current row; `Tab` again moves out of the list to the
  next focusable element.
- `↑` / `↓` move the focused row, wrapping at the ends. `Home` / `End`
  jump to the first/last row. In tile layout `←` / `→` work as well.
- `↵`, `Space` or a click activates the row. On a connection this
  calls the selection handler when one is wired, otherwise it
  **connects** (the Connections tab wires no selection handler, so a
  click on a row opens a shell). On a credential it opens the **Edit**
  form.
- `Delete` (`Cmd+Backspace` on macOS) on a connection row asks to delete
  it, or the rows picked when it is one of them; the delete can be undone
  for a few seconds. On the row's own buttons the key is theirs. Settings ›
  Shortcuts says so under its table, as this works on a focused row only.
- The list layout and the folder tree are at most 64rem wide, so a row's
  buttons stay near its name on a wide window. A row's spoken name gives its kind when it is not a
  plain connection ("inner, jump host").
- The buttons inside a row (**Connect** and **More actions** `⋯`)
  keep their own focus and their own keyboard semantics: pressing `↵`
  on `⋯` opens the row's menu, not row selection.
- Each row exposes `role="listitem"` inside a `role="list"` container
  with an `aria-label` that includes the connection/credential name and
  any tags, so screen readers announce the row clearly.
- The focus ring uses the same `focus-visible:ring-2 ring-ring`
  treatment as the rest of the app, so keyboard users always see where
  they are.

### Right-click context menus

Right-clicking surfaces a contextual action menu rendered by the shared
`ContextMenu` primitive in `src/components/common/ContextMenu.tsx`. The
primitive is keyboard-navigable end-to-end:

- Opens at the cursor position (clamped inside the viewport so it never
  spawns off-screen) and moves keyboard focus to the first enabled item.
- **Keyboard alternative for opening the menu**: pressing `Shift+F10`
  or the dedicated `ContextMenu` key on a focused trigger opens the
  menu anchored to the bottom-left of the trigger element. This is the
  WCAG 2.1.1 keyboard-equivalent for the right-click gesture and is
  wired up on connection rows/tiles, credential, port forward, script and
  snippet rows, terminal tabs, sidebar buttons and the folder tree.
- `↑` / `↓` move between items, `Home` / `End` jump to ends, disabled
  items are skipped automatically.
- `↵` / `Space` activate the focused item; `Esc`, `Tab`, click-outside, or the
  window losing focus close the menu.
- When the menu closes, focus returns to whichever element had focus
  when it opened (so keyboard users land back on the row/tab they came
  from instead of `<body>`).
- Items can be marked `destructive: true` to render in the destructive
  color, or `disabled: true` to be skipped, and `{ separator: true }`
  inserts a visual divider with `role="separator"`.

Wired surfaces today:

- **Connection rows / tiles** (also opened by the row's `⋯` button) — Browse
  files, Transfer files…, Run a command…, Run a script… and Paste a snippet…
  (all five hidden for port forwards), Go to its terminal and Disconnect…
  (while something of it is open), separator, Copy SSH command, separator,
  Edit…, Clone…, Move to folder… (folder layout), separator, Delete…
  (destructive). "Copy SSH command" builds a portable `ssh` invocation
  from the connection + selected credential via `buildSshCommand` in
  `src/lib/ssh-command.ts` and writes it to the clipboard. Agent forwarding
  adds `-A`. An IPv6 address followed by a port, in `-L`, `-R` or `-J`, is
  written in brackets, as `ssh` needs.
- **Credentials, port forwards, scripts and snippets** — the same pattern as a
  connection row: right-click, Shift+F10 or the row's `⋯` button
  (`useItemMenu` in `src/components/common/ItemMenu.tsx`, built, as the connection rows' menu is, on `useAnchoredMenu` in `src/components/common/AnchoredMenu.tsx`) open one menu. A credential's
  has Install public key… (SSH keys only), Edit… and Delete…; a forward's
  Edit…, Clone… and Delete…; a script's and a snippet's Edit… and Delete….
  A forward's row keeps its Connect or Disconnect button beside the `⋯`; a
  script's row still picks the script to run.
- **Sidebar buttons** — Move up, Move down, Hide (not on Connections), Reset order (see
  [Sidebar](#sidebar)).
- **Terminal tabs** — Duplicate tab (main window only: the tab's hosts again,
  in a new tab; a split comes back tiled), Move to new window (in a detached window, Move back to
  the main window), Browse files, which opens the tab's server in the
  [Files view](sftp.md) (one item per server on a split; main window only), Select
  all and Save output… (of the pane the keyboard was last in, named on a split:
  see [Terminal UX](terminal-ux.md#copy-and-paste)), the
  broadcast items (see [Broadcast input](terminal-ux.md#broadcast-input)), Close
  tab, Close other tabs, Close tabs to the right (the latter two are disabled
  when they would be no-ops, and ask once for all the tabs that have a session).

For new consumers, prefer the `useContextMenu()` hook:

```tsx
const ctx = useContextMenu();
return (
  <>
    <div
      onContextMenu={ctx.open}
      onKeyDown={ctx.onKeyDown}
      tabIndex={0}
    >
      right-click or Shift+F10 me
    </div>
    {ctx.state && (
      <ContextMenu position={ctx.state} onClose={ctx.close} items={...} />
    )}
  </>
);
```

## Unsaved-changes guard

`ConnectionForm`, `CredentialForm`, `ScriptForm` and `SnippetForm` snapshot their initial state when
the app panel opens and watch for changes via the `useUnsavedChangesGuard`
hook (`src/hooks/useUnsavedChangesGuard.ts`). When the user attempts to
close the panel (Cancel button or `Esc`), to open another editor from
the list beside it, or to switch to another view, and the form state
differs from the baseline, a
destructive `<ConfirmDialog>` prompts:

> **Discard unsaved changes?** You have unsaved changes to this
> connection/credential. Discard them and close the form?
> [ Keep editing ]   [ Discard ]

Choosing **Keep editing** dismisses the prompt and returns focus to the
form; **Discard** confirms and closes the panel (or opens the editor
that was asked for). The open form registers this check in
`useDialogsStore` (`connFormGuard` / `credFormGuard`), which runs it
before `openEditConnection`, `openNewConnection`, `openCloneConnection`
and their credential counterparts swap the form; the Scripts and Snippets views keep
the same check for their editors (`useEditorFormGuard`). Each form also registers it as the
`useViewStore` leave guard (`useLeaveViewGuard`): `setView` to another
view, from the sidebar, a shortcut or a store, runs it first. A clean
form closes and the view changes at once; on **Keep editing** the app
stays on the form's view, and a shortcut that asked (`Mod+N`, `Mod+1`…`Mod+9`)
does nothing more: no form opens and no tab changes behind the form.

A successful save closes the form directly (`onOpenChange(false)`),
not through the guard, so users never see the discard prompt after
clicking Create or Save, and the next form opened still asks.

The dirty check uses a stable `JSON.stringify` of every tracked field
(including inline auth secrets in `ConnectionForm`), so typing a
password into the inline-credential tab and trying to close also
triggers the guard. Because the snapshot is captured one tick after
the form initializes, no spurious "dirty" state is detected when the
panel first opens against an existing connection.

## Global Keyboard Shortcuts

SSIX listens for a small set of platform shortcuts. `Mod` is `Cmd` on
macOS and `Ctrl` everywhere else. **Settings › Shortcuts** lists them all in
the app, with the keys of the platform it runs on; it is built from the table
the app runs them from (`shortcutHelp` in `src/hooks/useGlobalShortcuts.ts`).

| Shortcut       | Action                                                   |
| -------------- | -------------------------------------------------------- |
| `Mod+K`        | Open the Connect picker                                  |
| `Mod+N`        | Open the New Connection form. Works from any view: it goes to Connections and opens the form there. |
| `Mod+,`        | Open Settings                                            |
| `Mod+W`        | Close the active terminal tab (with confirm if live)     |
| `Mod+1`…`Mod+9`| Switch to terminal tab N (the digit row, on any layout)   |
| `Ctrl+Tab`, `Ctrl+Shift+Tab` (`Cmd+Shift+]`, `Cmd+Shift+[` on macOS) | Next and previous terminal tab, round the ends; works from inside a terminal |
| `Mod+Shift+E`, `Mod+Shift+O` | Split right, split down: the Connect picker opens a connection beside or under the pane; works from inside a terminal |
| `Mod+Shift+B` | New broadcast group: the Connect picker, to tick the hosts to open side by side and type into at once; works from inside a terminal |
| `Mod+Shift+S`  | Paste a snippet into the active terminal ([Snippets](snippets.md)) |
| `Mod+Shift+P`  | Save a screenshot of the window to the desktop           |
| `Mod+Z`        | Undo a delete of connections while its toast offers Undo, outside a text field, a terminal or a dialog |
| `Cmd+F` on macOS, `Ctrl+Shift+F` elsewhere | Find in the visible terminal: see [Terminal UX](terminal-ux.md#find) |
| `Cmd+C` on macOS, `Ctrl+Shift+C` elsewhere | Copy the terminal's selection: see [Terminal UX](terminal-ux.md#copy-and-paste) |
| `Cmd+A` on macOS, `Ctrl+Shift+A` elsewhere | Select everything in the terminal, scrollback included. Plain `Ctrl+A` goes to the program |
| `Cmd+V` on macOS, `Ctrl+Shift+V` elsewhere | Paste into the terminal. Plain `Ctrl+C` and `Ctrl+V` always go to the program |
| `Mod+Shift+Up`, `Mod+Shift+Down` | Scroll the focused terminal to the prompt above or below, when its shell marks them: see [Terminal UX](terminal-ux.md#shell-integration) |
| `Mod+Alt+Left/Right/Up/Down` | From a terminal, move the keyboard to the pane that way in its tab: see [More panes](windows.md) |

On macOS the shortcuts work everywhere, including while a terminal
has focus: `Cmd+K`, `Cmd+W` or `Cmd+1` are never consumed by the shell
or by a text field, so a Mac user can jump between tabs or open the
picker without clicking out of the terminal first. On Linux and
Windows, `Ctrl` combos are suppressed when focus is in an input,
textarea, `contenteditable` element, or anywhere inside an `xterm`
instance, because `Ctrl+K`, `Ctrl+W` and friends are readline bindings
inside the shell. `Mod+Shift+S`, `Mod+Shift+P`, the split, broadcast-group and next-tab shortcuts are the
exceptions and work everywhere: they are useful from inside a terminal, and
neither the shell nor a text field has a use for them: xterm sends nothing for
`Ctrl+Shift+E`, `Ctrl+Shift+O` or `Ctrl+Shift+B`, and the terminal lets `Ctrl+Tab` and
`Ctrl+Shift+Tab` through to the window rather than sending a Tab
(`src/components/terminal/windowKeys.ts`). The split shortcuts do nothing with
no tab open or a tab already full, as the menu's items are then greyed out. From
another view, next or previous tab first shows the tab that was on screen. To
avoid swallowing those bindings,
combos that mix `Ctrl` and `Cmd` simultaneously are ignored on every
platform.

While a centred confirmation ("Close terminal?", "Discard changes?") is open,
the shortcuts do nothing: it waits for its answer.

The find shortcut also works from inside a terminal, which is its whole point.
It is `Cmd+F` on macOS and `Ctrl+Shift+F` on Linux and Windows, so `Ctrl+F` stays
with the shell and any program in it.

The terminal tab strip itself also implements its own WAI-ARIA
keyboard model (Arrow keys, Home/End, Delete) — see the Terminals
section.

## Connect Picker (Command Palette)

`Cmd/Ctrl+K`, the tab bar's **+** (a new tab), or Split right or Split down in the arrow menu beside it, opens the
**Connect Picker**, a focused command-palette UI for jumping to any
saved connection without leaving the keyboard:

- A search input is autofocused; typing filters the list with
  AND-token matching across **name, hosts, tags and folder**, as the Connections search does (e.g. `prod db`
  matches connections tagged both `production` and `db`).
- `↑` / `↓` move the active row (wrap at the ends), `Home` / `End`
  jump to the first/last match, `↵` connects, `Esc` closes.
- The picker exposes a real ARIA listbox: the input owns the
  `aria-activedescendant`/`aria-controls` wiring and each row has
  `role="option"` with `aria-selected`, so screen readers announce the
  selected connection as the user navigates.
- The footer reminds users of the available keys
  (`↑↓ navigate · ↵ connect · Esc close`).

## Tag Groups

The Connections view also has a **Tag groups** layout,
that pivots the list around tags instead of hosts. Each tile
represents one distinct tag (with one trailing `Untagged` tile for
hosts that carry no tags) and offers two bulk actions:

- **Connect all** opens an SSH session, in its own tab, for every
  host left ticked in its confirmation. Sessions start in the same
  order as the connections list; SSH handshakes still run in
  parallel server-side.
- **Transfer files to all** opens the **bulk transfer panel** for the group:
  - **Upload** sends the same local file/directory to the same
    remote path on every host. Use absolute paths so per-host
    `remote_path` defaults don't shift the target.
  - **Download** fetches the same remote path from every host into
    a single local directory. Each downloaded file is suffixed
    with `-<connection-name>` (sanitized for filesystem use) so
    multiple hosts don't overwrite each other (e.g.
    `app.log` → `app-server-a.log`, `app-server-b.log`). Two names
    that would give the same file (`Prod` and `prod`, `a/b` and
    `a:b`) get `-2`, `-3` after the name. Recursive
    downloads suffix the top-level directory name only
    (`mydir-server-a/`).
  - Transfers run sequentially, one host at a time, with a live
    per-host progress list. Errors on one host don't abort the
    rest of the batch. **Stop** does: it ends the current host's
    transfer and skips the hosts after it, and hosts already done
    keep their result.
  - Connections that have multiple tags appear under each of their
    tags so bulk actions on `prod` really do hit every prod host
    even when some are also in `db`.
  - Port forwards are listed but greyed out — they can't
    do SCP and the SCP commands reject them server-side.
- Tags are grouped regardless of case: `Prod` and `prod` are one
  tile, labelled with the first spelling seen. A tile holding only
  port forwards has nothing to connect: its buttons are disabled and
  Enter does nothing, and the confirm counts only the hosts.
- The search bar in tag-groups mode filters tag labels only
  (case-insensitive substring), since the whole point of this view
  is to find tag groups, not individual hosts.
- The view mode is persisted per user via
  `AppSettings.connection_layout` (`"tags"`).

### Picking the hosts

Every action on a tag's hosts asks first, as it acts on several hosts at
once. The confirmation lists the hosts the action can use, each with a
tick, all ticked when it opens: untick the ones to leave out. Port
forwards take no part in sessions or transfers, so they are not listed
there (the transfer panel still shows them as skipped); Disconnect and Delete list them. Confirm is greyed out with nothing ticked.

### The tag's menu

Right-click a tile, press Shift+F10 or the context menu key on it, or use
its **⋯** button, for what a connection's menu offers, done for the
tag's hosts:

- **Connect…**, as the play button.
- **Open as a broadcast group…**: the hosts side by side in one tab, tiled,
  and what is typed in one goes to all of them, every one on screen (see
  [broadcast input](terminal-ux.md)). 8 hosts at most, as a tab holds 8 panes:
  with more ticked, the confirmation says how many to untick.
- **Transfer files…**, as the transfer button.
- **Run a command…** and **Run a script…** open the Scripts view with the
  tag's hosts picked, to untick there.
- **Disconnect…** closes everything the hosts left ticked have open, in one go:
  their terminals (in every window, panes still connecting included), their
  port forwards, and the Files view if it is on one of them. Each host says
  what it has open in this window. A transfer under way and files open for
  editing are left alone, as the Files view's own Disconnect leaves them.
- **Copy SSH commands** copies one `ssh` command per host, a line each.
- **Color…** picks the tag's color, which its connections with none of
  their own take (see [Search, Tags, And Colors](#search-tags-and-colors)).
  Not on the Untagged tile.
- **Delete connections…** deletes the hosts left ticked, after a warning;
  Undo is offered for a few seconds (see [Undo a delete](#undo-a-delete)). A
  connection that also carries other tags is deleted too. One that cannot be
  deleted comes back, and the toast names it.

There is no Paste a snippet here: the snippet list pastes in its own pane,
never through a broadcast group. Open the hosts as a broadcast group and
type, or paste a snippet in each tab.

With only port forwards in the tag, everything but Delete is greyed out.

## Reduced Motion

SSIX honors the OS-level **prefers-reduced-motion** preference. When
the user has enabled "Reduce motion" (System Settings → Accessibility
on macOS, Settings → Ease of Access → Display on Windows, GNOME/KDE
animation toggles on Linux), every CSS animation, transition, and
smooth-scroll behavior is reduced to ~0ms. This includes the Radix
Dialog open/close zoom, Select dropdown slide, terminal-tab hover
fades, and split-pane resize transitions.

The duration is set to `0.01ms` rather than `0` so that JavaScript
that listens for `transitionend` / `animationend` events (Radix
focus-scope teardown, our own dialog wiring) still fires reliably.
The rule lives in `src/styles/globals.css` and is asserted by
`src/test/reducedMotion.test.ts` — any change to the rule must keep
those assertions green.
