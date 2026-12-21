# Changelog

What changed for people using SSIX, newest first. Each release page on
[GitHub Releases](https://github.com/gregorybarille/ssix/releases) also lists
every commit since the release before it.

## [Unreleased]

## [2.3.0] - 2026-12-21

### Added

- **Import from other programs**: the import panel reads the SSH sessions of MobaXterm,
  mRemoteNG, PuTTY, KiTTY, WinSCP, SecureCRT, Remmina, Tabby and Xshell, besides an
  OpenSSH config, with their folders, keys and jump hosts, and lists what it skips and
  why. mRemoteNG passwords saved without a master password can be imported on request,
  into the encrypted passwords; other programs' passwords are not read.
- **Several port forwards at once**: in Port forwards, select them with a click,
  Ctrl/Cmd-click or Shift-click, and use **Actions › Connect…** or the play button.
  Connect… on a tag, a folder, or connections selected in Connections, starts the port
  forwards not running too, where it used to leave them out and be greyed out with
  forwards alone.
- **A connection row opens on its details** again, with the triangle at its start or the
  Right arrow: everything about it, its folder, remote folder, login command, environment
  variable names, proxy command and session settings included. A tile keeps the tooltip,
  which now says the same.
- **Connect in a port forward's right-click menu**, in Connections and Port forwards,
  and **Disconnect…** in Port forwards.
- **Git Sync asks for a login.** A remote that wants a user name, a password or token,
  or an SSH key's passphrase, asks in a panel during a Sync or a Pull, where it used to
  fail with "terminal prompts disabled". **Remember** keeps a password or token with the
  saved passwords, and forgets it if the server turns it down later (401 or 403);
  Settings › Git Sync forgets them all. A helper of your own (`GIT_ASKPASS`,
  `core.askPass`, `SSH_ASKPASS`) keeps answering. The pull at start, with nobody looking, uses a
  remembered login only and otherwise says to run a Sync.

### Changed

- **The main window is at least 640 px wide**, the width every button row is checked at.
- **New connection…, New port forward…, New credential… and New snippet…** end in "…" in
  the command palette and on the buttons' hints, as they open a form first.
- **A changed host key offers Dismiss and Trust only**, on one line, Trust on the right in
  orange (a warning, not red): retrying meets the same key again. The failed pane says it
  in a title and one sentence (and how this refusal differs, when the key changed again or
  is of a new type), keeps the new key's fingerprint on one line to compare, and puts the
  whole explanation behind the **?** beside the title. Moving to the pane with the keyboard
  lands on its main action. A failed connection's
  other buttons follow the same order: Dismiss, Edit, then Retry on the right; a long
  error shows in two lines, whole behind its **?**.
- **Buttons never wrap onto a second line**: dialog footers, the failed pane, the run
  history, Settings › Security, the edit panel of Files and the login prompt keep their
  buttons on one line in a narrow window, narrower or as icons where room runs out; the
  Files toolbar shows its buttons as icons, then scrolls. A dialog's footer no longer
  stacks its buttons below 640 px, and a folder's "already exists" question is wider, for
  its five answers. The login prompt's Cancel has a border, left of Continue.
- **The Logs view is more compact**, and its levels are the app's status chips: error in
  the error color, warn in the warning color, info and debug quiet, readable in both themes.
- **View headers stay on one line** beside a side panel: the buttons with words, such as
  Import, **+ Connection** and Clear, show their icon alone when the view is narrow, in
  every view, where Connections and Port forwards went onto two lines.
- **The Logs view draws its lines in one box**, a line between each, as every other list.
- **Run in: Results brings the results up**: the Run panel scrolls to them when a run
  starts, where they began under the bottom of the panel.
- **Menus follow their buttons.** A folder's menu starts with Rename folder…, as its buttons
  do, with Delete folder… still last. A right-click anywhere in a port forward's row opens
  its menu, its edges included (not on its error, whose selected text keeps the app's Copy).
- **Menus and buttons line up**: a connection's menu starts with **Connect**, then
  Browse files, as its buttons; a port forward's menu in Port forwards has **Copy SSH
  command**, and its rows take the keyboard as Connections do (arrows, Enter, Space,
  Delete, `Shift+F10`, the group's menu on one of several picked); a folder row takes
  `F2` for Rename folder… and `Delete` for Delete folder…; a tag's bar opens its menu on
  a right-click; Transfer files… comes before Open as a broadcast group…; tooltips say
  what the menus say ("Disconnect…", "Rename folder…", "Transfer files…").
- **Files: folders stand out and columns line up.** A folder has a filled icon and a bold
  name. Permissions has its title, and Permissions, Modified and Size keep one width in
  every row, with digits of one width and two-digit dates, so values can be compared.
- **A right-click inside a terminal opens a menu**: Copy, Paste, Select all, Copy last
  output, Copy last command and Save output…, for the pane right-clicked. It used to
  paste at once; Paste is now the menu's. The menu key and `Shift+F10` open it too, so a
  program in the terminal no longer gets `Shift+F10`.
- **More right-click menus, in the words of the buttons**: a snippet's menu runs it or
  pastes it into the terminal; a run in Run history has Run again…, Save as snippet… and
  Delete…; a backup has Restore… and Delete…; a highlighted word has Remove; and a
  right-click on text selected outside a terminal offers Copy. `Delete` on a credential,
  a snippet or a run in focus asks to delete it. A Git Sync commit's ⋯ is greyed out
  while a sync runs, where it opened an empty menu.
- **Terminal and Files menus line up with their buttons**: a split pane's header has a
  right-click menu (Maximize pane, Move to new window, Close pane), which the terminal's
  menu offers in a split too, with Find…; the command palette has Close tab (`Mod+W`)
  and says Maximize pane or Show every pane as the header does; broadcast says the same
  words everywhere (Broadcast in all tabs, Stop broadcasting in all tabs or in this
  group, New broadcast group…); Split right…, Split down… and New tab… say they ask. In Files, Rename…,
  Permissions…, Delete…, New file… and New folder… say they ask, Enter on a server file
  opens it to edit as a double-click does, a right-click beside the rows opens the
  folder's menu, and a transfer's Retry, Cancel and Dismiss are in its right-click menu.
- **Build tools updated for security advisories** (Vite, the YAML reader of the Tabby
  import, the docs site's tools pinned with their hashes).

### Fixed

- **A backup made by a newer SSIX is refused before it is restored.** Restored, its data could
  not be saved by this version, so every change after it failed. The copy kept before a restore
  still restores, as it only puts back what was there.
- **Switching the theme from the command palette keeps the other settings.** A setting changed
  after the palette opened was put back to its old value.
- **A key path that names a pipe or a device no longer stops Connect.** A pipe froze Connect for
  good, and with saved passwords locked, an endless file such as `/dev/zero` used up memory. Such
  a path now fails at once with "is not a file".
- **Git Sync Apply stays busy until it ends.** A status check ending during Apply no longer
  enabled the buttons before Apply was done.
- **Opening many terminals at once no longer logs in one time too many.** When the server refused
  one more terminal on a login, the next one now joins the other open logins instead of starting a
  new one.
- **Install key keeps its result.** While a key is being installed, the connection form's
  Cancel and Save are greyed out, and switching view says to wait for the install to end,
  where it used to drop the install's result with the panel.
- **Install key's form shows its errors under the fields.** A missing username or
  password is said under its field, and Install is no longer greyed out while the port
  is wrong: pressing it says what to fix.
- **A Tabby config of one long string repeated through aliases is refused at once.** A
  1 MB file could make the import use over a gigabyte of memory; strings now count by
  their length too.
- **A folder whose names add up to more than 256 MiB stops its listing with an error**, where
  a server sending one huge new name at a time could fill the memory.
- **Delete and Calculate size are faster over a slow link.** A server folder's files are
  removed many at once, and its folders checked for links together, rather than one round
  trip each: 400 files over a 40 ms link took 47 s to delete, now about a second.
- **Installing a public key, and the Windows shell check of Run on a server, read at most
  64 KB of what the server prints**, where a server that never stopped could fill the memory.
- **A download whose name was taken meanwhile no longer keeps its copy until exit** when the
  question is answered with anything but Replace.
- **Git Sync points out a key file on a network share** coming in, as an import does: on
  Windows, opening it signs in to that computer and sends your login hash.
- **Bulk edit's changes kept when the connection form closes.** Cancelling Edit… on one
  connection while bulk edit was open let a view switch drop the bulk edit's changes
  without asking. Each open form now asks in turn.
- **Cmd+Backspace deletes in Files** on macOS, as in the other lists; it did nothing there.
- **Bulk edit says what is wrong under the field**: a port or folder refused shows under
  it, and Save stays enabled and refuses, where it was greyed out with the reason at the
  bottom.
- **A backup just made could vanish from the list** when the list asked for on opening
  answered after it. The newer list now wins.
- **Git Sync's status hung or ran out of memory** when another computer pushed the
  snapshot as a link (to a FIFO or `/dev/zero`), at every launch. A snapshot file that is
  not a plain file, or is past 64 MB, now counts as changed and is never read.
- **A Tabby config whose aliases expand without end** (one list used thousands of times)
  took hundreds of MB and half a minute to import. It is now refused at once.
- **A folder listing of only `.` and `..` over and over** held the copy or the pane forever;
  it now stops after two such answers, as other repeats do.
- **A download whose name was taken just as it ended** threw the copy away: Replace then
  downloaded it all again. It now goes on from the finished copy.
- **An imported key on a network share** (starting with two slashes or backslashes: `\\host\share`, `//host/share`, `\\?\UNC\…`) starts unticked
  with a note: on Windows, reading it makes the computer sign in to that host.
- **Recording a new host split a line of several hosts in `known_hosts`** (`a,b ssh-ed25519
  …`) into one line each, in reverse order. It now stays as it was.
- **A key generated to a custom path on Windows** took the folder's permissions, which can
  let other accounts read it. It is now readable by your account only, or not kept.
- **Connection import: Replace after Add of the same name** replaced the connection just
  added instead of the one the preview showed.
- **Git Sync could hand one credential's secret to another.** A credential pulled in with
  an id such as `<another>:private_key` read that credential's inline key as its password,
  and sent it to its connection's host. An id holding `:` now gets no secrets, and Git Sync
  refuses to bring one in, saying why.
- **Two downloads to one name**: the one that ended second replaced the file the first had
  just written, or merged into its folder. It now asks again.
- **A folder listing that never ends**: a server sending the same names over and over held
  the copy or the pane forever, and one sending new names without end filled the memory.
  The listing now stops with an error after two answers with nothing new, or past 1,000,000
  entries, and Cancel stops a copy or a folder size while a folder is being read.
- **A folder download followed links to folders** on a server that lists a link as what it
  points to. Each folder is now looked at again, and links are skipped as documented.
- **Recording a new host key was slow with a long `known_hosts`**: 8,000 lines took several
  seconds, during which no other connection could check its key. It now takes a fraction of
  a second.
- **Git Sync's status and Sync slowed with many key credentials**: the saved secrets were
  decrypted once per key (300 keys took two minutes). They are now read once.
- **A resumed download ignored the umask**: a file the server marks 0666 came out 0666,
  where a fresh download gives 0644. It now gets what a fresh download gets.

- **Edit connections… checks the tags before sending them**: a tag over 64 characters, or
  tags to add that would take a connection past 64 tags, show under Add tags, naming
  that connection, where Save used to be refused with a banner.
- **Edit connections… asks before dropping what was ticked**: Cancel, Escape, another
  view or closing the window asked nothing and lost every field ticked and typed.
- **Run on many hosts stays quick as results come in**: each host's update redrew every
  host and every result, close to a second each with 1,000 hosts; now only that host's
  result.
- **Typing in a large bulk create table is quick again**: each key checked every row's
  name against every saved name.
- **Close the terminal if it succeeds is greyed out for a command with a `#` comment**,
  which took the `&& exit` as part of the comment, so the terminal never closed.
- **Copy last command** keeps a wide (CJK) character that ends a row exactly when the
  next row starts with one: it lost it after a Tab completion, and gave nothing when typed.
- **Import from PuTTY** finds a jump host session by its name as written, spaces
  included (`My Jump`), as PuTTY does, and no longer takes `admin@bastion` for the session
  `bastion`.
- **Import from other programs** names a session after its folder (`web (Staging)`)
  when an earlier one in another folder has its name, where it skipped it: mRemoteNG
  `Prod/web` and `Staging/web`, Tabby groups.
- **Git Sync's login questions** can no longer be held up by a local program that
  connects and says nothing: git's time limit is checked between questions.
- **A Git Sync push to an SSH push URL** is no longer answered with the login
  remembered for the HTTPS fetch URL.
- **Restoring a backup** keeps the Git logins as they are now: one forgotten since the
  backup is not brought back.
- **A hashed `known_hosts` line with a form feed in it** makes the file refused with the
  line named, where SSIX read it otherwise than libssh2 and could record a key it should
  have refused as changed.
- **A right-click on text selected in a connection's details** shows Copy, where it
  opened the row's menu.
- **A proxy command whose server froze** is ended with its session, on macOS and Linux.
  It stayed, with three threads of SSIX, until it exited or SSIX quit.
- **A session log that stops** says so once in the terminal, with the shell's next output.
  A log folder that could not be opened printed its warning from another thread, which
  could cut into the shell's output, and one that fell behind and then failed warned twice.
- **A backup whose passwords file is damaged can be restored.** The copy taken before a
  restore keeps a damaged file as it was, and could then be neither previewed nor
  restored; now the rest of it restores, keeping the passwords saved now, as the preview says.
- **Import of an OpenSSH config** skips a `Host` name holding a text-direction override
  (U+202A–U+202E, U+2066–U+2069) or a line or paragraph separator (U+2028, U+2029), as it
  skips control characters: the row could read as something it is not.
- **Cancel on a run over many hosts** marks the hosts still waiting their turn cancelled at
  once, where each was still sent to the backend to be told so.
- **A command run in a new terminal that could not be typed** (the connection dropped as the
  shell opened) says so in a message, where only the Logs did.
- **Copy last output and Copy last command** work in more cases: a command with a `!` in
  single quotes (`awk '!seen[$0]++'`), after a line typed, erased and entered empty, a
  command wrapped at a wide (CJK) character, a wrapped command after the window was made
  wider, and a prompt that is a path moving to a folder of the same name elsewhere.
- **A terminal moved to another window keeps the scroll region** a program set (a status
  line kept in place, as in irssi or mutt), and the cursor where it was.
- **An arrow typed while a terminal moves to another window** reaches `vim` or `less` in the
  form they asked for, and **a paste made then that could not be sent** says so.
- **A failed pane too small for its message** (many panes stacked, or a long connection
  name in a narrow pane) scrolls to its top and left edge, where they were cut off.
- **A host key recorded for a new host could make SSIX forget another one** in a
  `known_hosts` holding hashed lines (`ssh-keygen -H`): of two hashed lines with the same
  key, the second was rewritten as a copy of the first, so its host counted as new on
  the next connection. Hashed lines are now kept as they are, and looking a host up among
  1,000 of them takes milliseconds rather than most of a second, twice per connection.
- **Retry goes on with a read-only file cut short** (a copy of a read-only file, or a
  download over one) in the Files view, where it started over.
- **An upload whose connection was lost while it was being put in place** is put in
  place by Retry, where it copied the whole file again and left the first copy on the
  server. One that was to be read-only is still copied again, without the leftover.
- **The SCP dialog and bulk transfer remember an upload cut by a lost connection**: the
  same upload asked again goes on from it, where it left its temporary files (up to 64
  for a folder) on the server.

## [2.2.0] - 2026-12-18

### Added

- **Git Sync brings in what another computer changed.** It used to write this
  computer's data over it. Sync now stops to list what came in: what changed only
  there comes in, what changed only here stays, and you choose for what changed on
  both. A backup is made first, passwords stay as they are here, and Cancel changes
  nothing. Update SSIX on every computer that shares the repository: an older
  one still writes over the others' changes.
- **Git Sync is one button.** Sync receives, commits and sends; Export, Refresh, Commit and
  the message to type are gone. Each commit says what it changed (`sync: add web-01, remove
  old-db`), and the page lists your changes by kind instead of files and diffs. Without a
  remote, Sync commits in the repository and says so. An update of SSIX that adds a setting
  no longer makes a commit of its own.
- **Git Sync combines two computers that both committed.** It used to stop and send you to
  git; now it asks only about what both changed, one by one or all at once.
- **Undo and Restore in Git Sync's history.** Click a commit to see what it changed. **Undo…**
  takes back that one and keeps what came after; **Restore…** brings everything back as it was
  then. Both show what would change first, and make a backup.
- **Run history.** The last 100 runs of commands and snippets, with what each host printed, to
  read again, run again, save as a snippet or delete: **History** in the Run panel, or Cmd/Ctrl+K.
  It stays on this computer, out of backups and Git Sync.
- **Python and PowerShell snippets are checked** while you write them, as shell ones are: syntax
  errors in Python, what is left open in PowerShell.
- **Commands suggested in the terminal.** The rest of a command you typed before shows in grey
  behind the cursor; Right arrow takes it. Up to 2,000 are remembered, on this computer only and
  unencrypted; start a line with a space to keep it out. Settings › Terminal turns it off or clears them.
- **Suggestions as you type**: snippets and commands run before in the Run panel, saved hosts
  and remote paths in a connection, saved usernames in a credential.
- **Environment variables on a connection**, in its advanced options: set when a terminal opens
  and for commands run in the background. Nothing to change on the server: one that refuses them
  has them typed in the terminal instead. Not for passwords, which would be saved as plain text.
- **Replace changed**, when a folder copied in the Files view already exists: copies what is
  not there and what has another size or date, and leaves the rest. Nothing is deleted.
- **Copy last output** (Cmd/Ctrl+Shift+L, a tab's menu or Cmd/Ctrl+K) copies what the last
  command printed, and **Copy last command** the command. Nothing is needed on the server.
- **See when a long command ends.** One of 10 seconds or more that ends while you are on
  another tab or page colors its tab, the Terminals button and its connection until you look.
  Settings › Terminal has the color, and a sound if you want one. This needed a line in the
  server's shell setup before, and marked only the tab and the button.
- **Command palette.** Cmd/Ctrl+K now finds actions and snippets beside your
  connections; start with `>` for actions only.
- **A font with icons comes with SSIX**: MesloLGS Nerd Font, the new default, for prompts
  such as oh-my-zsh's. It also fills in for a chosen font that is not installed.
- **Terminals have a look of their own**: font, font size and color scheme, with a preview, in
  Settings › Terminal. They follow the app until you change them, and a connection's own look
  still comes first.
- **System, a choice of font for the app**: the font your system's own apps use. Terminals
  keep a fixed-width one.
- **Snippets are checked as you write them**: a quote never closed, a path
  that breaks on a space. A click on a rule's code opens the page that explains it. It only
  advises, runs on this computer, and can be turned off in Settings › Terminal.
- **Show one type of connection** (direct, jump host, port forward) with the list beside
  the search box.
- **Added is green, Removed red and Changed amber** in the lists of changes: Git Sync, and
  the preview before a backup is restored.
- **Configure** in the Git Sync page opens its settings when no repository is chosen.
- **Run a command without leaving the list.** **Run…** opens a panel beside
  your connections. On one host it runs in a terminal, which stays open (or
  closes when the command succeeds, if you tick that); on several the results
  show in the panel, host by host. **Save…** keeps the command as a snippet.
- **Any snippet can run on your hosts**: pick it in the same panel, which asks for its
  variables. **Terminal, I press Enter** types it in a new terminal without running it. This
  one **Run…** replaces **Run a command…**, **Run a script…** and **Paste a snippet…** in a connection's menu;
  Cmd/Ctrl+Shift+S still pastes in the terminal you are in.
- **Git Sync: pull when SSIX starts**, a switch in Settings, off by default. When
  another computer's changes came in, the message offers to review them.
- **Git Sync's orange dot** marks credentials, snippets and port forwards
  changed since the last commit too, and the sidebar's tooltip says what waits.
- **Unlock from where it failed.** A connection, copy or test refused because
  the saved passwords are locked now shows **Unlock…** beside the message,
  which opens the master password panel (in the main window).
- **Save a terminal's output, select all of it.** A tab's menu has **Save
  output…**, which writes the terminal's scrollback and screen to a text file
  you choose, and **Select all** (also `Cmd+A` on macOS, `Ctrl+Shift+A`
  elsewhere), so the copy key takes everything. Nothing changes on the server.
- **Open in split, Open in new window** in a connection's row menu, for the
  one time the default open mode is not wanted.
- **Delete key on a connection row** asks to delete it, or the rows picked.
- **Names under the sidebar icons**, as an option in Settings › Appearance ›
  Sidebar.
- **Tag… and Folder…** in a run's hosts tick a tag's or a folder's hosts beside
  those a snippet or command runs on.
- **Duplicate tab** in a terminal tab's menu opens its hosts again in a new
  tab (leaving out a host deleted since). **Mod+Shift+B** opens a new
  broadcast group.
- **Undo a delete.** Deleted connections leave the lists at once (their port
  forwards stop, and start again on Undo) and a toast offers **Undo**, or
  Mod+Z, for 8 seconds before they are deleted for good; its × deletes at once.
  Closing SSIX, or saving a connection meanwhile, deletes them first.
- **+ Forward** in the Port forwards view opens the connection form on a new
  local forward.
- **Select several connections as in a file manager**, in the list, the tiles and
  the folder tree: click one, Ctrl-click (Cmd on macOS) to add another,
  Shift-click for a range, Ctrl/Cmd+A for all. A right-click on the selection, or
  the **Actions** menu beside the search box, acts on all of them; so do Enter and
  the play button on a selected row, which ask first. A folder's menu
  offers what a tag's menu does, for the folder's connections.
- **Recent connections first in the Connect picker** (Mod+K and the tab bar's
  **+**): the five opened last on this computer, until you type.
- **Maximize a pane of a split** with the button in its header or
  Mod+Shift+Enter; the same brings the other panes back.
- **Search in Settings**, across every tab.
- **Settings › Shortcuts** lists every keyboard shortcut, with the keys of
  your platform.
- **Next and previous tab**: Ctrl+Tab and Ctrl+Shift+Tab (Cmd+Shift+] and
  Cmd+Shift+[ on macOS). **Split right** and **split down**: Mod+Shift+E and
  Mod+Shift+O. All four work from inside a terminal.
- **Disconnect one connection from its row.** Its row menu has **Disconnect…**
  and **Go to its terminal**; with a terminal open, a green dot follows its name.
- **Disconnect several hosts at once.** A tag's menu and the bar of selected
  connections have **Disconnect…**, the counterpart of Connect…: it closes the
  hosts' terminals in every window, their port forwards and the Files view's
  session, after listing what each has open.
- **Create several connections at once.** In a new direct connection's form,
  **Several connections at once** replaces the name and host with a table, a
  row per connection (and its port or tags when they vary); everything else in
  the form is shared. Rows can be pasted from a spreadsheet; all are created in
  one save, or none.
- **Export and import connections as JSON.** The Import menu of the
  Connections view exports the connections ticked, with or without their tags
  (and those tags' colours) and folders, to the clipboard or a file, and
  imports such an export: each
  connection shows what it matches here, by name or address, and can be
  imported, kept as a copy, written over the match, or skipped. No credential
  or secret is in the export; an import picks the credential to use, or leaves
  direct connections to ask for their login. A tag colour imported never
  replaces one set here.
- **A connection without a credential.** In a direct connection's form,
  **Ask when connecting** saves no credential: each time a terminal opens it,
  the pane asks for a user name and password, used for that login and its
  reconnects and never stored. Transfers, the Files view and commands whose results show in the app still need
  a saved credential.
- **Edit or delete several connections at once**, those selected in the list.
  Edit changes only the fields ticked (credential, port, tags to
  add or remove, folder, color, login command, remote folder), on all of them in
  one save. A tag's menu offers Edit connections… for its hosts.
- **Tag colors.** Give a tag a color from its menu, with the tag picked in the tag filter. A
  connection with no color of its own takes the color of its first tag that
  has one, on its row, in the connect picker and on its terminal tabs.
- **A menu on each tag**, its ⋯
  button, with a connection's actions done for all the tag's hosts:
  connect, open as a broadcast group, transfer files, run a command or a
  snippet, copy the SSH commands, and delete.
- **Actions on a tag: pick the hosts.** Connecting to a tag, or any other action on
  its hosts, now lists them with a tick each in the confirmation, so some can
  be left out.
- **Git Sync settings check the repository.** Once a repository path, remote
  and branch are saved, Settings says what is missing: a folder that does not
  exist or is not a git repository, a remote name the repository does not
  have, a branch the remote does not have yet. Where it can, it offers to
  create it: the folder and `git init`, or the branch on the remote.
- **Settings: Revert.** A button beside the title puts back every
  setting you changed since Settings opened, and leaves alone what changed
  elsewhere meanwhile.

### Changed

- **A faster interface.** Connections, its folders and Cmd/Ctrl+K open about as fast with 1,000
  connections as with 20. A folder of 10,000 files in Files shows, sorts and scrolls at once.
  Snippets, Logs, Files, Git Sync and Settings no longer wait a third of a second the first time.
- **A cleaner command palette**, and connect picker: a taller header the search field is part of,
  with no box around it, a rounded highlight, and more room at the bottom.
- **A second terminal to a server opens at once**: it uses the login of the first, without logging in or
  asking for a code again. Nothing is needed on the server. **Open with a new login** in a connection's
  menu makes one anyway, and Settings › Sessions turns sharing off.
- **A command run with Results uses the login a terminal has open** to that connection: it
  starts at once, and a one-time code is not asked again. **Stop** ends that command only.
- **The Files view uses the login a terminal has open** to that connection: it opens at once,
  and a server that asks a one-time code at every login can now be browsed.
- **Copies in the Files view start sooner and big uploads go faster.** A small file, and the
  save of an edited one, use the login the view already has, and the login made for a big
  copy is kept for the next. With 50 ms of delay to the server, a 300 KB upload took 0.8 s
  instead of 1.4 s, and a 50 MB one 7 s instead of 13 s.
- **Folders of small files copy many times faster** over a link with delay: 500 files at 50 ms
  took 2.6 s up and 2.1 s down, instead of 164 s and 81 s. Big files go up in under half the time and come
  down faster, and a folder of 10,000 entries lists in 0.7 s instead of 6.
- **A terminal opens a little sooner**, by one or two round trips to the server, and by 40 ms more on Linux.
- **Port forward is one connection type**: pick it, then Local, Remote or Dynamic, with a
  **?** that says what each is for.
- **Git Sync no longer exports settings about one computer**: the repository folder, remote
  and branch, the pull at start, and the session log folder.
- **Example text in empty fields is in italics**, so it does not pass for a value.
- **Scripts are snippets now, in one page.** A snippet **runs with** the host's shell, or
  with an interpreter (sh, bash, python3, PowerShell), which is what a script was; yours are
  all there. The page has the list or tiles, search and tag filter of Connections, and only
  manages them: run or paste one from a connection's menu, Cmd/Ctrl+K or Cmd/Ctrl+Shift+S.
  One with an interpreter can have tags too, which scripts could not.
- **A button that cannot be used now is greyed out**, where it was hidden or did
  nothing: pasting a snippet with no terminal, Clear in empty logs, a commit with no
  change, and more. Right-click and ⋯ menus list only what can be done: no
  Disconnect with nothing connected.
- **A click on a connection selects it; a double-click connects.** A single click
  used to connect. Enter and the row's play button still do; Space now selects.
- **Files opens from a connection**, with the new **Browse files** button on its
  row. The sidebar's Files button is greyed out until something is open there,
  then leads back to it, as Terminals does.
- **A simpler Files header**: the list of connections is beside **Remote**, the
  pane it changes, and the server's address shows there only.
- **Connection tiles are more compact**: the kind, the tags and the buttons share
  one line, and the kind no longer cuts the name short.
- **Colors reviewed.** Every accent button has a white label, as the red ones
  have, on a shade deep enough to read it, in both themes.
  A connection's or tag's color is a short straight bar inside the row that
  no longer pushes the row to the right. The Connect buttons and the Files
  view's trash icon stay neutral until hover; green, yellow and orange keep to
  status, and INFO log lines are no longer colored. The form's tabs show the picked choice as the list views do. The
  light theme uses the dark theme's slate, with visible borders and three
  steps of gray text in order. A terminal without its own scheme sits on the
  app's background, and menus lift off the panels they open over.

- **Connection rows.** The list is at most 64rem wide, so a row's buttons stay
  near its name; a row's spoken name includes its kind; the open-terminal and
  Git Sync dots are darker, for contrast; a row's Disconnect… confirms with
  "Disconnect".
- **One word per button.** Buttons say Edit, Trust, Run, Import or Delete, and
  the question, the title or a hint says the rest; a count stands beside its
  button. The buttons of a terminal that failed to connect have one width, and
  Dismiss is drawn as a button.
- **Settings tabs stay in place** with the title while the open tab scrolls.
- **The count on the sidebar's Terminals button** uses the system's font,
  where a 1 does not look like an l.
- **Small things.** The Files header's two buttons take the width of the other
  headers' buttons.
- **Picks follow what is on screen.** Closing a folder lets go of the rows it
  hides.
- **Shorter broadcast items.** "Broadcast in tabs tagged web" is now
  "Broadcast to tag web".
- **Port forwards keeps its own form.** Edit…, Clone… and + Forward open the
  connection form beside the Port forwards list instead of switching to
  Connections.
- **One menu per row everywhere.** Credentials, port forwards and
  snippets have the row menu connections have: right-click, Shift+F10 or the
  row's **⋯**. It replaces the Edit and Delete icons (and a key credential's
  Install public key icon, all shown only on hover for credentials) and the
  Edit, Clone and Delete buttons in a forward's details.
- **Port forwards have nothing to expand.** The row shows the SSH server, the credential and,
  while it runs, its clients; the totals show on hover, and an error shows under the row
  with **Trust** for a changed host key. Before, you had to expand the row to see it.
- **One look for every list.** Connections, credentials and port forwards sit in one box
  with a line between the rows, and each starts with its icon in a square of its color.
  Tiles are lower and wider, so more fit, and Port forwards can be shown as tiles too. The
  search box above Connections is narrower, with the filters beside it.
- **A double-click works in every list**: it starts a port forward in Port forwards, as in
  Connections, and edits a credential. A double-click on a forward's play button no longer
  cancels what it started.
- **An icon for each type of connection**, in the lists, the form and Cmd/Ctrl+K, in place
  of the words JUMP HOST or LOCAL FORWARD in Connections. Local, remote and dynamic
  forwards used to share one icon.
- **Item size.** The View options button, beside the layout buttons, makes the rows and
  tiles of Connections, Credentials and Port forwards Compact, Normal or Large. It is in
  Settings › Appearance too.
- **Show or hide addresses in Connections and Cmd/Ctrl+K**, in the same menu. Rest the pointer on a
  connection for all its details, shown or not; the row itself now leaves out port 22 and
  the credential.
- **Tags are a filter, not a layout.** Pick a tag, or Untagged, beside the search box: its
  connections show in the list, the tiles or the folders, with **Connect…**, **Transfer…**
  and the tag's other actions above them, which act on the connections shown. If Tag
  groups was your layout, Connections opens as the list.
- **A steadier sidebar.** Terminals keeps its place at the top, greyed out
  while no terminal is open, so opening the first one no longer pushes every
  button down. Settings moved from the title bar to the foot of the sidebar,
  with the update dot. The data file's schema is 5: older builds open it
  read-only.
- **One list of actions on several connections.** A tag's menu, a folder's
  menu and the bar of selected connections offer the same actions, in the same
  order.
- **Terminal tab bar**: **+** opens a new tab at once; the arrow beside it
  holds Split right, Split down and New broadcast group. The tab on screen
  always shows its close cross. In a split, a pane's move and close buttons
  are set apart, so a press a little off doesn't do the other.
- **Files toolbar.** Rename and Permissions have icons of their own (no
  longer a credential's key and an edit pencil), and show with Delete only
  once a row is picked. Disconnect is quieter and set apart from New terminal
  here.
- **Connection rows.** The row menu starts with what to do on the host and
  ends with Edit…, Clone…, Move to folder… and, apart, Delete…; items that
  ask more before acting end in "…". A connection's kind is no longer drawn
  like a tag, and the arrow at the end of each row is gone.
- **Clearer buttons.** Confirmation buttons say what they act on ("Delete 3
  connections", "Disconnect 2 connections", "Delete backup", "Close terminal"),
  a form saving what exists says **Save** (was Update), busy labels all end in
  "…", and the app spells color and license the American way throughout.
  Disconnecting a group, and restoring a backup, now ask with a red button like
  the other actions that end something.
- **A new broadcast group opens side by side.** Open as a broadcast group (a
  tag's menu), New broadcast group… and New group from saved connections… now
  open the hosts tiled in one tab, instead of a tab each, so every host you type
  to is on screen. As a tab holds 8 panes, a new group is 8 hosts at most.
  Groups made from tabs already open, and saved connections added to a group,
  work as before.
- **Git Sync view: changes item by item, and the history.** It lists what
  changed since the last commit by connection, credential, snippet and
  setting, with each field before and after, beside the latest commits of the
  snapshot. The commit message box sits under the changes. Connections changed
  since the last commit get a dot in the list. The files and the exact diff
  stay below.
- **Settings: you can see that a change is saved.** "Saving…" and then
  "Settings saved" now show beside the title and stay until the next edit,
  instead of a message at the bottom of the panel that went away after two
  seconds.
- **Space adds a tag**, as Enter and comma do, in every tag field (connections
  and snippets), so `web prod eu` typed in one go gives three tags. Pasted text
  is split on spaces and commas the same way. Tags saved earlier with a space in
  them are kept as they are.

### Fixed

- **A crash when the server renewed its keys** (OpenSSH does after about a gigabyte) while a
  terminal was printing and being pasted into.
- **A busy port forward that loses its connection** says so at once. It could take most of a
  minute, with the processor busy all along.
- **A server that hangs up in the middle of a paste** ends the terminal at once. The terminal
  could stay open, with the processor busy.
- **On macOS, closing a form or Cmd/Ctrl+K could freeze SSIX for seconds** with several hundred connections.
- **Output in many terminals off screen slowed the whole app**, down to a few frames a second with 30 of them.
- SSIX no longer flashes white when it opens, nor dark first in the light theme. A terminal's new window neither.
- **Git Sync asks git once at launch**, not once for each list that loads.
- A form that got shorter could stay scrolled on Linux, with its first fields out of reach.
- Uploading a folder to a Mac server could lose a file when two names differed only in how an
  accent is stored (`é` as one character, or as `e` and an accent). The second is now skipped and named.
- **The font size in Settings changes the whole app.** It changed almost nothing
  before. At large sizes the tabs of a form go to a second line rather than past
  the panel's edge.
- A file on a server named after SSIX's "host key changed" marker could make a
  failed download show that prompt, with **Trust new host key**, for a host it
  chose. The marker now carries a random value of the run, which no server
  text can hold.
- **Settings › Security says when the encrypted secrets cannot be read** (their
  key is gone from the system keychain, or the file was changed), and then
  offers only what still works: restoring a backup or forgetting them. It used
  to say "Encrypted, with the key in the system keychain".
- **The Port forwards layout in Settings › Appearance works.** It did nothing.
- **Browse files** in a tab's menu opens at the folder of the pane the keyboard
  is in, when that pane is on the server, not always the first pane's.
- **Files:** a drop on the **..** row goes to the parent folder, and Tab reaches
  that row in an empty folder. A size still being added up for a server you
  left no longer makes the Files view reconnect. A server that starts a
  folder's listing over after its end is listed once, not forever.
- **Port forwards:** a bind address of `::ffff:127.0.0.1` (IPv4's loopback
  written as IPv6) is no longer marked as open to the network, and the totals
  of a forward carrying under a byte a second keep up.
- **Git Sync: a change made since the last export shows at once.** Adding or
  editing a connection, credential or snippet used to show "no changes"
  until **Export** or **Refresh diff** wrote the snapshot again. The status now
  compares your config with the snapshot on disk, without writing it, and lists
  the files the next Sync or Export will change.
- **Linux: text selected in a field now shows as selected.** In some virtual
  machines (seen on CachyOS) and with some GPU drivers, the window was not
  redrawn when dragging over text or using Shift+arrows, so the selection
  stayed invisible. SSIX now starts WebKitGTK with
  `WEBKIT_DISABLE_DMABUF_RENDERER=1`, unless you set that variable yourself
  (`=0` keeps the previous renderer).

## [2.1.0] - 2026-12-13

### Added

- **Dialogs: the Left and Right arrow keys move between the buttons** of a
  confirmation or a panel's footer, as Tab and Shift+Tab do.
- **R reconnects a shell that ended.** In the pane of a shell that ended by
  itself, pressing R in the terminal opens a new one, like the Reconnect button.
- **Close a terminal when its shell exits** (Settings → Sessions, off by
  default). On, the pane closes by itself after `exit`; it stays when the shell
  was killed, or exited with an error before any key was pressed, so a login
  command that failed can still be read.
- **Files: New file.** A button beside New folder creates an empty file in the
  folder shown, on either side. A name already there is refused.
- **Files: a double-click opens a file on the server for editing**, as the Edit
  button does.
- **Files: drag a rectangle over the rows to select them.** It starts anywhere in
  the list but on a name or its icon, shows as it is drawn, and picks every row it
  touches; Shift, Ctrl or Cmd adds to the selection.
- **Files: a path being typed is completed** with the first folder that starts
  that way, the added part selected.

### Changed

- **Port forwards: a row keeps its height.** "Connecting…" and a running
  forward's speed now show beside the name instead of on a line of their own,
  which made the row higher and moved the rows under it. The **open to the
  network** warning is a yellow triangle beside the name there, with its words
  on hover.
- **A shell that ended asks nothing.** After `exit`, or when the server closes
  the shell, the pane used to ask "Close terminal?". It now stays, with a bar
  along its top: **Reconnect** opens a new shell in the same pane, **Close
  terminal** closes it. Closing a pane or a tab whose shells all ended no longer
  asks for confirmation.
- **Files: opening a file for editing no longer logs in again.** The copy comes
  down over the connection the pane already has, so it opens at once; the pane
  waits meanwhile.
- **Files: hidden files are shown or hidden on each pane by itself.** Both
  choices are saved; the server's pane starts with the choice both panes had.
- **Files: every transfer keeps a bar**, with a percentage while it runs: full and
  green when done, red where it failed, grey where it was cancelled. A small file
  was done before its bar could be seen.
- **Files: Disconnect is a button that says so**, in place of a bare square.
- **Files: a row is dragged to the other pane by its name or icon.** A press on
  the rest of the row now starts the selection rectangle.
- Files: a pane goes no narrower than 272 pixels (256 before), which fits the
  toolbar's new button.
- The data file's schema version is now 4, for the two new settings above (the
  server pane's hidden files, and closing a terminal when its shell exits), so
  version 2.0.0 opens it read-only.

### Fixed

- **A key pressed in a shell that ended says nothing.** It printed "Input
  dropped — SSH session lost: Session not found" in red under "Connection
  closed.", as a second Ctrl+C did on a shell that leaves on the first.
- **Connections: every tile has the same size.** A tile whose tags took two
  lines, or that showed a forward's badge, was higher than the others, and so
  was its whole row; a long tag ran out of its tile, and a long name squeezed
  the icon. A tile now shows its tags on one line, cut at its edge, with the
  whole list on hover. A tile off screen also kept the height of the list row
  it had been after a switch from the list, so its row could be too low for
  the buttons at the bottom of its tiles: it now takes a tile's room from the
  start.
- **Files: Retry after a folder refused to open only hid the refusal.** It listed
  the folder still on screen again. A refusal to open another folder now shows
  **Dismiss**; Retry stays for a folder that failed to load, and asks for that
  folder.
- **Files: renaming a row or changing its mode moved the rows under it.** The
  field was higher than the row.
- **Files: a name with `.` or `..` between backslashes is refused on the
  server.** A file named `..\x`, which Linux and macOS allow, could land outside
  the folder it was uploaded to on a Windows server. Such a file is now refused
  when uploaded, and skipped with a note inside a folder upload.
- **Files: a change of case alone renames on a Windows server.** Renaming
  `readme.txt` to `README.txt` there was refused as "already exists".
- **Files, on Windows: a change of case alone is judged by the folder's listing.**
  In a folder that keeps case (a WSL folder, say), renaming `readme` to `README`
  replaced the other `README` without a question; and `école.txt` could not be
  renamed `École.txt`.

## [2.0.0] - 2026-12-09

### Added

- **A documentation site**, built from `docs/` and published on GitHub Pages at
  <https://gregorybarille.github.io/ssix/>, with new screenshots of the
  connections, a split terminal, the Files view and the connection form.
- **Run a command without saving it.** The Scripts view starts with a
  **Command** row: type a command, tick hosts and press Run, and each host
  shows its output as for a script. Nothing is saved. **Run a command…** in a
  connection's menu (`⋯` or a right click) opens it with that connection
  ticked. **Save as script…** and **Save as snippet…** keep the command for
  later: each opens the form of a new script or snippet with the command
  filled in. Not on port forwards.

- **Detached windows.** **Move to new window**, a button at the right of the
  tab bar and an item of a terminal tab's menu, puts
  the tab in a window of its own, and **Move back to the main window** returns
  it. The sessions stay connected, with their scrollback and screen. One pane
  of a split moves alone with the window button in its header, and becomes a
  tab of its own there; the other panes stay. Closing
  the main window asks about shells in other windows too. See docs/windows.md.

- **Files: a folder's size, on request.** **Calculate size** in a folder's menu
  adds up the files inside and shows the total in its Size cell, with a "+" when
  some folders inside could not be read. Settings › Files can hide the Size
  column.

- **More panes in a tab.** Split right and Split down now split the pane you
  are in, so splits nest, up to 8 panes per tab. `Mod+Alt+Arrow` moves the
  keyboard to the pane that way, and closing a pane gives its room to the
  other panes of its split. Each pane of a split has a header with its name and
  a cross that closes that pane alone. See docs/windows.md.

- **Retry a failed transfer, and choose what to do with a name already taken.**
  A failed transfer in the Files view has a **Retry** button, and a file a
  lost connection cut short carries on from where it stopped when its source
  has not changed. When the target exists, the question now offers **Skip**, **Keep
  both** (saves `name (1).ext`), **Add missing** for a folder and **Replace**,
  with **Do the same for the others** when several transfers wait. See
  docs/sftp.md.

- **Shell integration.** A shell set up with the one line given in
  docs/terminal-ux.md for bash or zsh reports its folder and its prompts:
  **Browse files** in a tab's menu then opens at the shell's folder,
  `Mod+Shift+Up` and `Mod+Shift+Down` jump between prompts, and a command of
  10 seconds or more that ends off screen marks its tab and the Terminals
  button. **New terminal here** in the Files view opens a terminal at the
  folder on screen, with any shell.

- **Type into many tabs at once.** Broadcast input now works on a group of tabs,
  not only the two panes of a split: **Broadcast** in the tab bar puts the tab on
  screen in the group, the arrow beside it lists the open tabs to tick, and a
  tab's right-click menu broadcasts in all tabs, in the
  tabs of one of its tags, or stops it everywhere. Each tab in the group shows a
  red frame and icon; the button counts the panes receiving. Pastes follow the
  same rules as before in every pane. **New broadcast group…**, in the tab
  bar's **+** menu and in the arrow's list, shows the saved connections to tick:
  each one ticked opens in a tab, and those tabs are a group of their own.
  **Several groups** can be on at once: what is typed in one stays in it, each
  tab shows its group's number, and the button and its list are about the group
  of the tab on screen. **Add saved connections to this group…** in the arrow's
  list opens more connections into it. A group is **two panes at least**: one
  left alone ends, and with more than two tabs open and no group, **Broadcast**
  opens the list to tick the tabs instead of turning on in one. It opens the
  list too, rather than put a tab at one press in a group other than the one it
  was last in, and the list has **Start another group with this tab**. See
  docs/terminal-ux.md.

- **Highlighted words** in Settings › Terminal: words and phrases such as
  `error` or `permission denied` are coloured wherever they appear in terminal
  output, as whole words and ignoring case, in a colour of the terminal's
  scheme. The list starts with log levels and failure words (`error`, `fatal`,
  `failed`, `denied`, `refused`, `warning`, …), and **Colour timestamps**
  colours dates and times such as `2026-12-07T10:15:00Z` or `Dec  7 10:15:00`.
  Only the screen changes: what is sent and logged stays as it was. See
  docs/terminal-ux.md.
- **Keep with tmux**, beside a connection's Login Command, fills in
  `tmux new-session -A -s ssix`: programs run in the server's tmux session,
  and a reconnect joins it again, so they survive a dropped connection.
- **Saved passwords and keys are encrypted.** `secrets.json` is sealed with
  AES-256-GCM, under a key kept in the system keychain on Linux and Windows,
  or a master password asked once per start on macOS (and anywhere you choose
  it, or where there is no keychain). Settings › Security shows and switches
  the store, changes the master password, and forgets the saved passwords when
  the master password is lost. Backups keep the secrets encrypted; a backup
  made under another master password asks for it when restored. An older
  unencrypted file is sealed at the first start on Linux and Windows; on macOS
  SSIX offers a master password. An older version cannot read the encrypted
  file: going back to one needs a backup made before the upgrade. See
  docs/secrets.md.
- **Transfers keep a file's modification time**, in the Files view and the SCP
  dialog, as `scp -p` does. Folders, legacy `scp` transfers and saved edits get
  the time of the copy.
- **Sort, filter and hidden files in the Files view.** Click a column title
  (Name, Modified, Size) to sort, again to reverse; type in a pane's
  **Filter** box to narrow its rows; the eye button shows or hides names that
  start with a dot. Sort and hidden files are remembered. F2 renames, F5
  copies to the other pane, F7 makes a folder, F8 or Delete deletes.
- **SSIX tells you when a new version is out.** It asks GitHub for the latest
  stable release at start (Settings › About › Check for updates at start) or
  on **Check now**; a newer one puts a dot on the Settings gear, with its notes
  and a link to the download page. Nothing is installed by itself.
- **Hide sidebar buttons** you do not use: **Hide** in a button's right-click
  menu, or the switches in Settings › Appearance › Sidebar. Connections is
  always shown.
- **Test in the connection form**, between Cancel and the button that saves.
  It signs in with what the form holds,
  before saving, and disconnects: "Test passed: connected in 0.4 s" or why
  not, in a green or red box just above the buttons. A forward
  tests its SSH server; a server that asks keyboard-interactive questions
  cannot be tested.
- **New credential… in the connection form's credential picker.** It opens
  the Password tab with "Save as a named credential" ticked, so a
  credential can be made without leaving the form.
- **See what a restore would change before you confirm it.** Restore in
  Settings › Backups lists the connections, credentials, scripts, snippets,
  settings and known hosts that would come back, go or change, field by
  field. A changed password or key is named, never shown.

### Changed

- **A new app icon:** a bold yellow `>` and a white `_`, a shell prompt, on
  the same navy, in place of the terminal window with wings. It stays clear in
  the Dock, the taskbar and a window's corner.
- **Files: double-click the gap between the panes** (or press Enter on it) to
  put them back half and half. In a narrow pane the toolbar wraps instead of
  squeezing the filter and hiding buttons.
- **Files: Edit opens the file in the side panel**, in a plain text box, instead
  of in your text editor. **Upload changes** sends what you typed, with the
  server's file checked first as before; **Open in editor** still hands it to
  your own editor. Text files up to 1 MiB; others offer your editor.
- **Files: the panes take the room you give them.** Drag the gap between Local
  and Remote (or use the arrow keys on it) to widen one. The header's
  **Local** button is gone: the Local pane hides with the ✕ in its own header,
  and the Remote pane, alone, shows it again with **Local** in its header. The Modified and mode
  columns now show by the pane's width, not the window's.
- **Files: Rename and Permissions change the row in place.** The name, or
  the mode, becomes a field in the row itself instead of a side panel: Enter
  applies, Escape puts it back, and a refusal shows under the field.
- **Import from SSH config:** the button says **Import**, whatever is ticked
  (it said "Import 3 connections"), and the count of rows ticked is above the
  list, as in "3 of 5 ticked".
- **Terminal tabs narrow before the tab bar scrolls.** With many tabs, or a
  small window, each tab gives up some of its width (the name is cut with "…",
  down to a few letters, and shows in full on hover) before the bar needs a
  scrollbar, which lay over the tabs.

- **Run a script or paste a snippet from a connection's menu.** The `⋯` and
  right-click menu of a connection has **Run a script…**, which opens Scripts
  with that connection ticked as the host, and **Paste a snippet…**, which
  opens a terminal on it in a new tab and the list of snippets. Nothing runs until you
  press Run, or Enter in the terminal. Not on port forwards.

- **Deleting a credential that connections use shows which ones.** The
  question lists them, each with **Edit**, which opens the connection's form
  and brings the question back once that form closes. Delete is greyed out
  until no connection uses the credential, instead of failing after the click.

- **Browse files shows the server alone.** Opened from a connection or a
  terminal tab, the Files view shows only the server's pane, with **Download
  to…** and **Upload files here…** (or a folder) in its menus and toolbar, which
  ask where on this computer. **Local** in the Remote pane's header brings
  both panes back; from the sidebar both show as before.

- **Settings has tabs.** Its options are grouped in tabs down the left side
  (Appearance, Terminal, Sessions, Files, Sync and backups, Security, About)
  instead of one long page, and it opens at the tab it was left on while the app
  runs. A tab holding a value refused under its field carries a red dot, and About
  a dot when an update is out.

- **Forwards open to the network are marked where they are listed.** A forward
  saved on an address other machines can reach, such as `0.0.0.0`, is marked
  **open to the network** on its row in Connections and in Port
  forwards, not only in its form. See docs/forwards.md.

- **Cancel goes back where you were.** A connection edited from a terminal
  or from Port forwards opens in Connections, as before; Cancel now returns to
  the view you came from (unless the pane it closed was the last terminal), and
  a save stays in Connections.

- **Files: Local and Remote, the whole path, and a .. row.** The panes are
  named Local and Remote, with the server's address beside Remote; the
  folder's path has a line of its own under the name; the parent folder is a
  **..** row at the top of the list, reached with Up from the first row, instead
  of a button beside the path.

- **The Files view works from the keyboard.** Opening a folder with Enter
  keeps the focus in the list, on its first row, and Backspace goes back up
  onto the folder you left. The arrows move the selection (Shift stretches
  it, Ctrl or Cmd moves without it), entering the list selects its row when
  nothing is selected, and typing letters jumps to a name, as in the
  connection tree. While you use the keys, a row that ends up under the
  resting mouse pointer no longer shows the hover gray, which looked like a
  second selection.
- **A script on many hosts starts on 32 at a time.** It used to start on every
  picked host at once, and with several hundred hosts every other action
  (saving a connection, opening a terminal) waited until they were done. A
  host past the first 32 starts as another finishes; its card says "waiting
  for its turn…" until then.
- **Idle SOCKS and port-forward clients stop polling.** A client with nothing
  to carry used to wake every 10 ms to look at the shared SSH session; it now
  sleeps until another client takes in data for it, and still gets that data
  at once. With eight idle clients, about 25 times fewer wake-ups.

- **Sidebar order: Terminals first, Snippets above Credentials.** Open
  terminals show at the top while there are any, and Snippets moved to the
  bottom group. An order you set yourself is kept.
- **The connection form shows what a connection needs first.** Folder, tags,
  color, SSH options, session and terminal overrides are in one **Advanced
  options** fold, which opens by itself when the connection uses one of them
  or when a save is refused for a field inside it.
- **Settings and the other forms explain options behind a ?** too, like the connection form: Sessions, Backups, Git Sync, the terminal copy option, the script interpreter, SCP paths, a generated key's path, a pasted private key and the agent key choice. Warnings stay in sight: a session log holds any secret the remote echoes, Git Sync exports commands as written, and where bulk downloads land. The Settings page lost its outdated subtitle.
- **Broadcast input is now "Type in both panes"**, shown only on a split tab, where it does something, with a tooltip saying what it does. While on it reads "Typing in 2 of 2 panes".
- **Buttons in a row have one width**: every dialog footer and the actions of a terminal that failed to connect (Retry, Edit Connection, Dismiss).
- **Two separate settings no longer share a line**: Auto-reconnect and Session log in the connection form, Frequency and Backups kept in Settings, are stacked. Pairs that are one value (Host and Port, Font and Font size) stay side by side.
- **Forms are easier to read.** The connection form is split into sections (Organize, SSH, Session, Terminal), and the explanation of an option moved from a paragraph under the field to a **?** beside its label: hover it, or reach it with Tab. A screen reader still hears it with the field. The Tags field lost its hint: its placeholder says how to add one. The snippet form does the same for its `{{variable}}` syntax.
- **Example text in an empty field is dimmer**, so it no longer reads like a value you typed (dark theme: from 6.8:1 to 4.6:1 against the field, with typed text at 12.6:1). The Tags field has the same look as every other field.
- **A refused save shows what to fix.** The connection and credential forms
  scroll to the first field that needs fixing and focus it, and the form's
  message now sits above the Save button instead of at the end of the form.
- **Keepalive seconds out of range are refused, not changed.** A connection's
  keepalive of `-5`, `5000` or `1.5` used to be saved as `0`, `3600` or `1`;
  the field now keeps what was typed and says "Enter whole seconds from 0 to
  3600" under it.
- **Connecting looks different from connected.** A port forward that is
  connecting shows a spinning amber icon and "Connecting…", and its button is
  Cancel (✕), which stops it without asking, instead of the same stop
  square as a running forward. The Files view's Disconnect button uses the
  same stop square, instead of an unplugged plug.
- **A connection row shows Connect and a ⋯ menu.** Edit, Clone, Transfer
  files, Browse files and Delete moved from the row into the menu behind
  ⋯, the same menu a right click opens. The menu no longer repeats Connect:
  the row and its play button do that.
- **Icon buttons name themselves at once.** The hint of an icon button (the
  Files toolbar, the layout switch, Settings and others, and the buttons at the
  end of a row: Connect, More actions, Edit, Delete) shows after a third of a
  second on hover, instead of the system tooltip that took over a second, or
  none at all on the rows.
- **Buttons are one size.** A button with words is as high as a field,
  where the ones in view headers, Settings and the Files and Port forwards
  views were a little lower; only the small ones inside a compact bar or list
  (terminal tabs, the Files panes, transfers, the interpreter presets of a
  script) keep their own height. The buttons of a view's header (Import, Paste,
  Clear, Sync and the one that adds) are the same width in every view. The
  button that adds is a plus and the thing: **+ Connection**, **+ Credential**,
  **+ Snippet**, **+ Script** (it was New Connection and so on).
- The title bar shows the name alone, larger: the logo beside it is gone.

### Fixed

- **macOS: the window can be dragged by its title bar again**, the main window
  and detached ones. Recent macOS refused the move Tauri asks for, so SSIX moves
  the window itself while the bar is held. The main window also opens at its
  intended 1200×800 with its title again, on every system (a platform's settings
  replaced the shared ones).
- **Files: Escape in a rename field or the Filter box no longer closes the
  edit panel** (and with it the temporary copy). A double-click on a conflict
  question's button answers that question only, not the next one. A rename left
  open in the Local pane no longer holds back conflict questions once Local is
  hidden. A name the folder already has, and every Windows device name the
  backend refuses (`COM0`, `CONIN$`, `CON .txt`…), are now refused under the
  field. A reload of the window removes open edit copies and stops its
  transfers. A copy resumed after the file it was replacing went takes the
  source's permissions.
- **Terminals:** a tab just moved to another window cannot move on before its
  scrollback has come (its output was lost); closing a pane that had already
  moved away no longer ends its session in the other window.
- **Forms:** the script and snippet editors show "Name is required" under the
  field instead of the browser's bubble; letters typed in a connection's
  keepalive field are refused instead of quietly clearing it; the permissions
  field is marked required. A password check in the backup restore preview no
  longer lands on another backup's preview.
- **A crowded terminal tab bar takes clicks again.** With more tabs than fit,
  the bar scrolls, and its scrollbar lay over the lower half of the tabs and of
  the buttons beside them (seen on Linux). It is now a thin bar under them, on
  every system.
- **F5 no longer reloads the window**, which ended every terminal and
  forward (WebView2 on Windows). A terminal still receives F5; Ctrl+F5 still
  reloads.
- **Less CPU and memory over a long day.**
  - An idle terminal wakes about once per keepalive instead of four times a
    second, and an idle forwarded agent sleeps until it is needed.
  - A forward with idle clients no longer sends a traffic update every second.
  - A big paste's memory is given back once it is sent.
  - The window no longer waits for a save to finish before it can read your
    connections, credentials, settings, scripts or snippets.
  - In big lists, only the rows that change are redrawn: an arrow key in the
    quick-connect picker, a folder listed again after a transfer, dragging in
    Files or in the folder tree, a new line in Logs, and the terminals when
    anything else in the window changes.
- **Reloading the window ends its sessions.** After a reload (F5 on Windows),
  the old terminals, Files sessions and forwards were still connected with
  nothing on screen to reach them, and a forward kept its port. A connection
  still being made when the window reloads is dropped too.
- **Git Sync's buttons stay off until an action ends.** A status refresh that
  finished first turned them back on in the middle of an export or a sync.
- **The Git Sync dot follows a changed repository at once.** Changing the repo
  path, remote or branch asked for the status before the new settings were
  saved, so the dot described the old repository.
- **A failed credential save no longer brings back an old password** that a
  second open SSIX had saved meanwhile.
- **A save no longer undoes another open SSIX's change** on a disk whose clock
  counts whole seconds (FAT, HFS+, some network shares).
- **Two screenshots in the same millisecond are both kept**, and a screenshot
  never replaces an earlier file.
- **A proxy command that never ends its error lines** (a progress bar) no longer
  makes SSIX's memory grow: its output is logged in 8 KiB pieces.
- **Test refuses a username that Save refuses** (one starting with `-`, or longer
  than 256 characters).
- **Settings › About shows the real version** in every build, not 1.0.0.
- The arrows of a number field (Keepalive interval, Backups kept) were black on the dark theme. Native controls now follow the theme.
- A double-click on a connection's Connect button opens one session, not
  two, as a double-click on the row already did.
- Starting a second SSIX no longer removes an edit-in-place copy that another
  running SSIX still has open, however long it has been open. An edit not yet
  uploaded could be lost.
- A connection moved while the list reloads (after an import or a backup
  restore) no longer jumps back to where it was.
- The "Could not save the layout" banner and its Retry stay until that list's
  layout is saved: saving another list's layout no longer hides them.
- A forward's bind address with a tab or line break inside is refused under
  the field, instead of by the backend after saving.
- Windows: names such as `CONIN$`, `CONOUT$`, `COM0`, `LPT0`, `COM¹` and
  `CON .txt` coming from a server are refused for downloads and edit copies,
  like `CON` and `NUL` already were.
- Arch and CachyOS: `makepkg` no longer builds an empty `ssix-bin-debug`
  package from the release `PKGBUILD`.
- Settings added since 1.1.0 (the update check, hidden sidebar buttons, the
  Files view's sort and columns, highlighted words) went back to their
  defaults if SSIX 1.1.0 or older saved the same data folder afterwards. The
  file's schema version is now 3, so versions 1.0.1 to 1.1.0 open it read-only.
- Files: a file whose date is beyond what a date can show (possible on btrfs,
  ZFS and network shares) no longer blanks the window; its Modified cell is
  empty.
- A tag refused when saving a connection (longer than 64 characters, or more
  than 64 tags) opens Advanced options and marks the Tags field, instead of
  "Please fix the highlighted fields" with nothing highlighted.
- Install key checks the form's Host Key Alias and proxy command again when
  it is sent: a bad value typed while the panel was open is named there,
  not refused by the backend.
- Import from SSH config: a config file path that is neither a full path nor
  one starting with `~/` is refused under the field before anything is read.

## [1.1.0] - 2026-12-04

### Added

- **Use one key from the SSH agent.** An SSH Agent credential can pin one of
  the agent's keys ("Use one key"), like `IdentitiesOnly` in OpenSSH. Only
  that key is offered, so a server with a low `MaxAuthTries` no longer
  refuses the login before the right key. Keys that share a comment show the
  end of their fingerprint. (#114)
- **Closing the window asks first** when an edited file is not uploaded, a
  transfer is running, a shell is open, a port forward runs or a script is
  running, or a form has unsaved changes. This covers the title bar, Alt+F4
  and Cmd+Q. If the window is frozen, a second close shuts it anyway. (#114,
  #116)
- **Forms check every rule the backend applies** (host, username, tags, extra
  SSH arguments, key comment, file names; a name's length and whether it is
  taken, a script's interpreter and size, a snippet's size, a proxy command's
  `%` tokens, a full local path for SCP) before saving, with the error under
  the field. (#113, #114, #116)
- **Host key alias.** A connection can record and check its host key under a
  name of its own, like `HostKeyAlias` in OpenSSH. Use it for two machines
  that share an address, such as `10.0.0.5` behind two different jump hosts,
  which were otherwise refused as a changed host key. (#116)
- **Trust a new host key from a port forward's row.** A forward whose SSH
  server changed its host key shows the fingerprint and a "Trust new host
  key" button, where before it showed a raw error with nothing to click. (#116)
- **Trust a new host key from SCP, bulk SCP, a script's result and Install
  key.** They show the fingerprint and a "Trust new host key" button, where
  before they showed a raw `HOST_KEY_MISMATCH` error; trust it, then run the
  action again.
- **The ssh-config import reads `HostKeyAlias`** into the connection's Host Key
  Alias.

### Security

- SSIX no longer offers the weak ciphers and MACs arcfour, 3des, blowfish,
  cast128 and hmac-md5. ssh-rsa, the SHA-1 key exchanges and hmac-sha1 stay
  on for older servers. A server that speaks only the dropped ones now fails
  with "could not agree on a key exchange", which now names the dropped
  algorithms. An OpenSSH private key encrypted with 3des, blowfish or cast128
  no longer loads, and the login says so instead of looking like a wrong
  passphrase: re-encrypt it with `ssh-keygen -p -Z aes256-ctr -f <key>`.
- Host keys were never checked for hosts with a one- or two-character name
  (such as `pi`); any key was accepted. They are now recorded as `[pi]:22`
  and checked, and every newly recorded key is read back. (#109)
- Hashed `known_hosts` lines are checked, and a changed key in one is
  refused. (#103, #104)
- `known_hosts` stays readable and intact across saves and across several
  open copies of the app. A broken line is named in the error. (#106, #111, #114)
- Edit in place names its local copy after the path you picked, not a
  symlink's target. (#103)
- Temporary files are created with their final permissions. Key generation
  no longer hands back a private key it wrote to disk. (#105)
- Windows key logins no longer go through a temporary key file. (#103)
- A password you revealed no longer shows as plain text when you open the
  next credential. (#108)
- The Install Key panel could install the previous connection's key, or use
  its password, on another host. (#106–#109)
- Git Sync refuses to export through a symlinked `.ssix-sync` folder, and
  never imports the "[redacted]" marker as a secret. (#111, #113)
- On Linux without `$VISUAL` or `$EDITOR`, Edit opens the desktop's text
  editor for every file. It used to hand the copy to `xdg-open`, which runs a
  `.jar` with Java or a `.bat` with Wine where those are set up. (#116)

### Fixed

**Found by the audit of 2026-12-03, and backlog fixes**

- SSH agent: an agent that hangs up without answering is reported as an
  error, instead of keeping one CPU core busy until SSIX quits (libssh2-sys
  0.3.4).

- Folder transfers: progress reaches the end when a folder or file is
  skipped, and a finished transfer lists at most 20 skip notes, then
  "N more skipped".
- Backups: an archive another backup is still writing is no longer listed as
  broken in its first minute.
- `known_hosts`: lines that are not UTF-8 keep their bytes when SSIX saves the
  file.
- A refused sidebar reorder or layout change now says it was not saved, in a
  banner with Retry (the screen-reader message no longer claims the view
  moved).
- The Logs view no longer drops one of two identical backend lines logged as
  it opens.
- `~/.ssh/config`: an `Include` using `${VAR}` or `%d` is read as `ssh` reads
  it, so hosts defined there connect to their `HostName`. A host with no
  `HostName` now stops with an error when an `Include` that could apply to it
  was not read (at the top of the file, in a matching `Host` block or in a
  `Match` block), instead of dialling the alias, which could reach another
  machine. An IP address still connects, and so does a host whose `Include`
  uses an unset variable or names `/dev/null`, which `ssh` also passes over.
- Install key: another host typed in the panel no longer goes through the
  form's jump host or proxy command, or has its key recorded under the form's
  host key alias; the panel says so. The panel checks its Host field as the
  backend does, Install on remote refuses a port with an error instead of
  using the saved one, and clearing the route during an install no longer
  closes the panel before its result shows.
- A terminal link whose host is an international (punycode) name asks before
  it opens.
- Cmd/Ctrl+N and Cmd/Ctrl+1…9 do nothing after "Keep editing", and no
  shortcut runs while a confirmation such as "Close terminal?" is open.
- Connect all can no longer give two terminal tabs the same id, nor two
  attempts of one forward the same id.
- The folder field leaves the arrow keys to the input method (IME) while it
  composes.
- Two backups taken in the same millisecond no longer overwrite each other,
  and an automatic backup no longer fails when another window already pruned
  an old archive.
- Install key on a jump connection goes through the jump host, signed in with
  its own credential, so a target reachable only through it works. It checks
  the host key under the connection's Host Key Alias and uses the connection's
  proxy command, as a shell does.
- A pinned agent key or a Host Key Alias could be dropped if an older SSIX
  saved the data file. The file's schema version is now 2, so older versions
  (1.0.1 and later) open it read-only.
- Closing a terminal after the network went silent, or losing a jump host,
  no longer leaves the SSH session behind in memory.
- A Git Sync remote whose password has a `/` after digits
  (`https://me:2024/pw@host/r.git`) no longer shows or exports that password.
- A folder transfer no longer stops halfway when a file and a folder have
  names that differ only by case on a disk that ignores case: the second is
  skipped with a note, a folder with everything in it. A file skipped because
  its name cannot be used on the other side is named in a note, not counted
  as a symbolic link.
- In Files, a delete that stops partway leaves only what is left in its
  dialog, so trying again deletes the rest. A dialog open on the local pane
  stays open when the server pane reconnects. A file edited in place no
  longer shows as modified again just after an upload.
- Downloading many small files on macOS is about 20 times faster (each file
  is flushed with `fsync`, not a full drive-cache flush).
- A stored setting out of range (hand edit, older build, restored backup)
  goes back to its default on load, so it no longer blocks every settings
  save.
- Tags that differ only in case (`Prod`, `prod`) make one tag group, so
  Connect all reaches every host in it. A group of port forwards only
  connects nothing on Enter, and the confirm counts only the hosts.
- More form checks under the field: a credential's name length, username
  length and a name another credential has; a key's custom path that is not
  absolute; on Windows, a local file name Windows cannot store; a folder
  rename that would push a connection past the depth or length limit.
- The import list and the folder tree redraw only the rows that change, so
  ticking a host among thousands stays quick.
- Install key, opened from the connection form: when an install fails after
  the form's host was changed, a retry goes to the form's host, with the
  password emptied so the one typed for the failed server is not sent to the
  new one. The panel's fields are locked while an install runs.
- The Logs view no longer drops a line logged while it opens. Tab closes a
  right-click menu, so the next Escape is not swallowed. Backups of 1 GB or
  more show their size in GB.

**SSH and connections**

- Agent logins stop offering keys once one is accepted as one step of a
  multi-step login. When the server cuts the login off after too many
  refused keys, the error says so. Listing the agent's keys gives up after
  5 s. (#111, #113, #114)
- Certificate host key types that cannot be checked are no longer proposed.
  "No algorithm in common" gets its own message. (#111)
- An unusable `HostName` in `~/.ssh/config` stops the connection with an
  error, as `ssh` does, instead of connecting to the alias. (#113)
- `Include` with wildcard folders reads files in the same order as `ssh`. (#107)
- A `remote_path` of `~` or `~/dir` is expanded, so `login_command` runs
  after it. (#103)
- A forward keeps running after one client fails to connect. A flood of
  clients or a slow SOCKS handshake can no longer stall it. (#103, #105)
- Quitting ends running proxy commands. (#105)
- On Windows, an idle session, forward or tunnel sleeps until something
  arrives, as on macOS and Linux, instead of waking 200 times a second. (#117)
- Mouse clicks reach programs that use the classic mouse protocol (older
  `mc`, `vim` with `ttymouse=xterm`). They were dropped. (#116)
- A slow session-log folder no longer slows the terminal. If the log falls
  8 MB behind, logging stops for that session. (#114)
- A shell that arrives after you cancelled the reconnect is closed. Closing a
  pane asks only while it is really reconnecting. (#105)

**Files and transfers**

- An upload whose final sync to disk fails now fails, and the old file is
  kept. (#109)
- Folder uploads to servers that ignore case no longer skip or overwrite the
  wrong files. (#103, #104, #105)
- Folders with many symlinks list quickly. A slow lookup no longer blocks
  the connection. (#103, #104, #105)
- Bulk downloads give `-2`, `-3` names to hosts whose files would clash. (#105)
- An upload asks before replacing a file that appeared while it ran.
  Replaced files lose setuid, setgid and sticky bits, and keep their group
  when the owner cannot be kept. (#114)
- On Linux, edit in place opens `$VISUAL`, then `$EDITOR`, then the
  desktop's text editor. Names keep their spaces, in the Files view and in
  SCP. (#114, #116)
- On Windows, a folder holding a name that is not UTF-8 no longer closes the
  app when listed. The name is left out and counted, as on macOS and Linux. (#116)

**Settings, storage and backups**

- Settings saves go one at a time and never undo each other. A value the
  backend would refuse stays in its field with the reason. Text you typed is
  saved when the panel closes. (#111, #113, #114)
- A backup dated in the future no longer blocks new ones or pushes them out
  of the kept count. (#111, #113)
- Two open copies of the app that save a credential at the same moment no
  longer lose one of the two passwords. (#116)
- Git Sync no longer waits forever on a remote that does not answer or a git
  that asks for a password: a git command is stopped after ten minutes, and
  git cannot ask at a terminal. (#116)

**Interface**

- Cmd/Ctrl+1–9 work on AZERTY keyboards. (#113)
- Cmd+W on a tab no longer runs twice. Arrow keys on a terminal tab stay on
  the tabs. (#106)
- Escape in a context menu no longer closes the side panel too. (#113)
- The Logs view shows local time. (#113)
- Forms ask before discarding edits again after an earlier save. (#103)
- A New folder, Rename or Move dialog cannot be cancelled while its action
  runs. (#113)

### Changed

- An unusable `HostName` under `Host *` now stops every connection, as with
  `ssh`. (#113)
- A release is held back until the tests, `npm audit`, `cargo audit` and the
  live SSH tests pass on its tag. (#106, #114)

## [1.0.6] - 2026-11-23

- Arch Linux: each release has a `PKGBUILD` that installs its `.deb`. (#100, #102)
- Security updates for `cookie`, `libz-sys` and `url`. (#101)

## [1.0.5] - 2026-11-12

- A shell that reconnects after you pressed Cancel or closed its pane is
  closed instead of left running. (#98)

## [1.0.4] - 2026-11-12

- **SSH:** the install-key script runs through `sh` whatever the login shell
  is. A `~/` key path is expanded at login. A forwarded channel the far end
  closed is closed too. (#92)
- **Transfers:** downloads skip files that differ only by case. An edit copy
  that changed while it was sent is refused. Progress updates are lighter,
  and the transfer list keeps the last 200. (#93)
- **Git Sync:** git status is read the same way whatever your git config is.
  A token in the remote URL stays off the screen. (#94)
- **Import from `~/.ssh/config`:** hosts are stored by alias.
  `ProxyJump none` and Unix socket forwards are read as `ssh` reads them. (#94)
- **Interface:** Connect all opens every host at once. Cmd/Ctrl+K opens in a
  new tab. IPv6 hosts are bracketed in a copied SSH command. (#96)

## [1.0.3] - 2026-11-04

- Connect to a host alias from `~/.ssh/config`. (#89)
- A running port forward shows a stop icon. (#89)

## [1.0.2] - 2026-11-04

- Faster SFTP over slow links, and Ctrl+C works during heavy output. (#88)
- The connection list and menus stay responsive with many connections. (#83)
- The Settings page fills the window. (#87)

## [1.0.1] - 2026-11-04

The first release after the betas. Linux packages now upgrade in place,
including over an installed beta.

- Trusting a new host key accepts only the fingerprint you saw. (#77)
- Saves are refused over a newer data file. (#77)
- Git Sync asks before it discards snapshot changes or loses a hand edit.
  (#77, #78)
- SCP dialogs can stop a running transfer, and stay on it until it
  ends. (#77, #78)
- Key generation no longer touches other keys or existing folders. (#77)

## 1.0.0 betas (2026-04-29 to 2026-11-04)

Pre-releases `v1.0.0-beta.4` to `v1.0.0-beta.18`. See
[GitHub Releases](https://github.com/gregorybarille/ssix/releases).

[Unreleased]: https://github.com/gregorybarille/ssix/compare/v2.3.0...main
[2.3.0]: https://github.com/gregorybarille/ssix/releases/tag/v2.3.0
[2.2.0]: https://github.com/gregorybarille/ssix/releases/tag/v2.2.0
[2.1.0]: https://github.com/gregorybarille/ssix/releases/tag/v2.1.0
[2.0.0]: https://github.com/gregorybarille/ssix/releases/tag/v2.0.0
[1.1.0]: https://github.com/gregorybarille/ssix/releases/tag/v1.1.0
[1.0.6]: https://github.com/gregorybarille/ssix/releases/tag/v1.0.6
[1.0.5]: https://github.com/gregorybarille/ssix/releases/tag/v1.0.5
[1.0.4]: https://github.com/gregorybarille/ssix/releases/tag/v1.0.4
[1.0.3]: https://github.com/gregorybarille/ssix/releases/tag/v1.0.3
[1.0.2]: https://github.com/gregorybarille/ssix/releases/tag/v1.0.2
[1.0.1]: https://github.com/gregorybarille/ssix/releases/tag/v1.0.1
