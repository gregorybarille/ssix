# Files (SFTP)

The **Files** view (sidebar) shows this computer on the left (**Local**) and a
connection's files on the right (**Remote**, with the list that picks the
connection and the server's `user@host:port` beside it, and the jump host after it when there is one), with what is being copied between them underneath. Open it
with **Browse files** on a connection (the folder button on its row, or its ⋯
menu), or right-click a terminal tab and choose **Browse files** to see the server
you are logged in to (in a split tab, **Browse files on <name>**, one per server;
main window only). Port forwards (local, remote and SOCKS) have no shell or
files of their own, so they are not offered. The **Files** button in the sidebar
is the way back: it is greyed out until something is open there (a session, a
failed login, a transfer in the list or a file being edited), and the list
beside **Remote** then switches to another connection. **Disconnect** in the header ends
the session.

A pane's toolbar shows **Rename…** (a text cursor), **Permissions…** (a shield)
and **Delete…**, greyed out until a row is picked. Rename… and Permissions… are greyed out with more than one
row picked, and Permissions… also on a symlink or where the system has no
permission bits.

A row's menu (right-click, or `Shift+F10`) has the toolbar's buttons for it in the
toolbar's order, in the same words: Open (a folder), Download or Upload, Edit (a
server file), Rename…, Permissions…; then Calculate size and, with the server's pane
alone, the uploads into that folder; Delete… last. A right-click beside the rows
(or `Shift+F10` on the **..** row or an empty folder) opens the folder's menu:
**Refresh**, **Upload files…** and **Upload a folder…** (server pane alone),
**Show hidden files** (ticked while they show), **New file…** and **New folder…**.
**Calculate size** stays in the menu alone: the toolbar has no room for a button
used that seldom.

**Browse files** shows the server's pane alone, full width. Its row menu then
offers **Download to…**, which asks for a folder on this computer, and on a
folder **Upload files here…** and **Upload a folder here…**, which ask for what
to send into that folder; the toolbar's **Upload…** and **Folder…** (**Upload
files…** and **Upload a folder…**, as the folder's menu says) send into the folder
shown. **Local** (a laptop) beside the Remote pane's Refresh brings this
computer's pane back, and the **✕** beside the Local pane's Refresh hides it again,
as two-pane file managers do on the panes themselves. Leaving the view ends this: opened again from
the sidebar, both panes show. Files dropped from the desktop still go up either way.

Drag the gap between the two panes, or focus it and use the arrow keys, to give one
more room; neither goes narrower than 272 pixels, and a narrow pane's toolbar wraps.
Double-click the gap, or press Enter on it, to put them back half and half. Where
it was left is kept until the app quits. The Modified and Permissions columns show once a
pane is wide enough, whatever the window's width. Every column has one width in every
row, under its title, and a date always has two digits for its month, day and time, so
values line up to be compared. A folder, or a link to one, has a filled icon and a bold
name.

## What you can do

Each pane lists one folder, with its path under the pane's name. Type a path and
press Enter (spaces before it are dropped, one at its end is kept, since a folder's
name can end with one). As a folder's name is typed, the field completes it with the
first folder that starts that way, the added part selected: type on to replace it,
press Backspace to remove it, or Right or End to keep it and type the next name. Only
the case typed is matched, and a folder that cannot be listed completes nothing. Click the **..** row at the top of the list to go to the
parent folder, or open a folder by double-clicking it or pressing Enter on it. Double-clicking
a file on the server opens it for editing ([Edit in place](#edit-in-place)). A typed folder that
does not open leaves the field showing the folder still listed, which is where new
folders and drops go; the refusal shows above the rows with **Dismiss**, since the
folder listed has nothing to try again. A folder that fails to load when it is
refreshed, or the first one of a session, shows **Retry**, which asks for that
folder again.

From the keyboard, a pane's list works like a file manager's:

| Key | Does |
|---|---|
| Tab into the list | Focuses a row, and selects it when nothing in the pane is selected |
| Up, Down, Home, End | Move, and the selection moves with the focus |
| Shift with those | Stretches the selection |
| Ctrl/Cmd with those | Moves without changing the selection |
| Space | Adds the focused row to the selection, or takes it out |
| Enter | What a double-click does: opens a folder, the focus staying in the list on its first row; on the server, opens a file to edit. A local file is only picked |
| Backspace | Goes to the parent folder, with the focus on the folder just left |
| Up on the first row | Reaches the **..** row; Enter on it goes to the parent folder, Down comes back. There F2, F5, F8 and Delete act on a selection made by hand, but not on the first row when Up left it selected alone. Enter or Space on it goes to the parent folder |
| Letters | Jump to the next name starting with what is typed; a pause starts a new word |
| F2 | Renames the selected row, or the focused one when nothing is selected, in the row itself |
| F5 | Copies the selection (or the focused row) to the other pane; with the server's pane alone, it asks for a folder on this computer. Elsewhere in the app F5 does nothing, so it never reloads the window |
| F7 | New folder |
| F8 or Delete (`Cmd+Backspace` on macOS) | Deletes the selection (or the focused row), after asking |

| Action | How | Notes |
|---|---|---|
| Select | Click, Ctrl/Cmd-click, Shift-click, the keyboard (below), or drag a rectangle over the rows | The rectangle starts anywhere in the list but on a name or its icon, and picks every row it touches; with Shift, Ctrl or Cmd held it adds them to the selection. Over no row it clears the selection. The list scrolls after a pointer taken past its top or bottom |
| Upload, download | The pane's button, the row's menu (right-click or Shift+F10), or drag rows by a name or its icon onto the other pane | Drop on a folder row to copy into it. Escape cancels a drag. With the server's pane alone, **Download to…**, **Upload…** and **Folder…** ask where on this computer |
| Upload from the desktop | Drop files on the server's pane | |
| New folder, rename | Pane toolbar, the folder's menu (new folder) or row menu (rename) | A name is taken as typed, spaces at its ends included; a blank one is refused. A name the folder already shows is refused under the field (a change of case alone is left to the system). On Windows, the local pane also refuses what Windows cannot store (`\ : * ? " < > |`, a name ending in a dot or space, the device names `CON`, `PRN`, `AUX`, `NUL`, `COM0`–`COM9`, `LPT0`–`LPT9` (and `COM¹`–`COM³`, `LPT¹`–`LPT³`), `CONIN$`, `CONOUT$`, also with an extension (`nul.txt`) or a space before it (`CON .txt`)). On both sides a name cannot hold `/` or a control character, be `.` or `..`, or pass 255 bytes; on the server it also cannot have `.` or `..` between backslashes (`..\x`, which a Windows server reads as a path out of the folder). A new folder goes in the folder the dialog names, the one shown when it opened. Rename turns the row's name into a field, its name before the extension picked: Enter renames, Escape puts the name back, and so does leaving the field unchanged; leaving it changed keeps it open. A refusal shows under it. A name left unchanged renames nothing |
| New file | Pane toolbar or the folder's menu | An empty file, in the folder the dialog names, its name checked as a new folder's. A name already there is refused: an existing file is never emptied |
| Permissions | Pane toolbar or row menu | In the row, where its mode is: three or four octal digits, with a preview beside them; Enter applies, Escape puts it back. Not available on symlinks, or on systems with no permission bits. The row keeps its height while its name or mode is a field, so the rows under it do not move |
| Delete | Pane toolbar or row menu | Always asks first |
| Edit | The server pane's **Edit** button, the row menu, a double-click on the file, or Enter on it | See [Edit in place](#edit-in-place) |
| Sort | Click a column title: Name, Modified or Size; again to reverse | Folders stay first. A row with no size or date goes last either way. Saved, and the same in both panes. The Modified title shows only in a wide pane, or while the rows are sorted by it. |
| Filter | Type in the pane's **Filter** box | Shows the names that contain the text, in any case. Escape clears it, Down moves into the rows. Each pane has its own. It clears when another folder is opened, and comes back if that folder does not open |
| Folder size | **Calculate size** in a folder's menu (several folders picked: all of them) | Adds up the files inside, one folder after another; the Size cell shows "…" meanwhile. Links are not followed: the folders of each folder are asked about together (`lstat`), in one round trip. A "+" after the total means some folders inside could not be read, so it holds more (the cell's tooltip says how many). Not done for every folder by itself: on a server it walks the whole tree, and the pane waits for it. Opening another folder stops it and forgets the sizes; a refresh keeps them |
| Size column | Settings › Files › **Show the Size column** | Off hides the sizes and the Size title (which stays while the rows are sorted by size, so the sort can be changed); **Calculate size** goes with them |
| Hidden files | The eye button | Shows or hides names that start with a dot (on Windows too: its hidden attribute is not read). Each pane has its own choice, and both are saved (`files_show_hidden` for this computer, `files_show_hidden_remote` for the server's pane, whichever server it shows). Data from before the two were separate gives the server's pane the choice both had |
| Open a shell | **Terminal** in the header | A new terminal tab on the server, at the folder on screen; terminals already open stay as they are. See [Shell integration](terminal-ux.md#shell-integration), which also opens this view at a shell's folder |

Rows that the filter or the hidden-files button leave out are never part of a
selection: they are unpicked when they go, so no action reaches a row you cannot
see. The footer then counts the rows shown out of the folder's, as in "3 of 40 items".

Folder operations work on both panes. A listing shows at most 10,000 entries and
says so when there are more. A name that cannot be represented safely (not valid
UTF-8, for example) is left out of the listing, and the pane counts how many, on
every system (on Windows this needs the patched `ssh2` in `src-tauri/vendor/ssh2`). An
empty name, which only a broken server sends, is left out without being counted, and
does not end the listing early: only the server's word, or two empty answers in a row, do.
A server that sends the same names again and again (two answers in a row with nothing
new), a folder of more than 1,000,000 entries, or one whose names add up to more than
256 MiB, stops the listing with an error saying so, rather than waiting or filling the memory. Cancel stops a copy or a folder size while
a long folder is still being read.
A long folder is read with up to 64 requests on their way at once; a server that refuses
that is asked again one request at a time.

The view keeps its session and transfers when you switch to another view.

## Connections and security

Every session goes through the same connect path as a terminal, on direct and
jump host connections alike, so host keys are checked the same way. A changed
key refuses the connection and the view offers **Trust**, which
accepts only the fingerprint shown.

With a terminal open to the connection, the view browses on that terminal's
login ([one login per server](session-resilience.md#one-login-per-server)): it opens
at once and asks nothing, one-time codes included. Copies other than small files
still log in on their own, so that a long one does not hold up typing.

Otherwise it logs in for itself. Only a terminal pane can answer a server's
keyboard-interactive questions, so the view then refuses such a server with a
message saying so: open a terminal to it first, or use a key or the agent
([auth.md](auth.md)).

A browsing session of its own uses the connection's keepalive interval, or the app's
default; on a terminal's login the terminal keeps it alive. If it is lost, the view connects again to the same folder; should the new
session be lost too, it stops and shows the error with a **Retry** button.

Opening a file for editing uses the browsing session, so it does not log in again;
the pane waits while the copy comes down (32 MiB at most). If that session is gone,
the edit logs in by itself. A single file of up to 512 KiB, and the upload of an edited one
of that size, go over the browsing session too when it is free. Everything else uses
sessions of its own, so a long copy does not hold up browsing.
At most three transfers run at once. The others wait in a queue, which takes no
thread or connection however many files you select, and can be cancelled while
waiting. Transfers started in one session of the view share their logins. Once the queue is empty,
one login is kept for the session's next copy for 5 minutes, or until the Files view leaves that
server; if it no longer answers by then, the copy logs in again. A transfer that fails
or is cancelled gives up its session, and the next one logs in again.

## Transfers

Copies do not wait for the server's answer to each part, which is what takes the time over a
link with delay. A big file keeps up to 2 MiB on its way (512 KiB on an upload whose server
answers within 10 ms, where more gains nothing).
The small files of a folder (up to 117 KiB each) go up to 64 at once, after its big ones, on the
same login: 500 files of 2 KB at 50 ms of delay took 2.6 s up and 2.1 s down, instead of 164 s
and 81 s. Fewer go at once on a slow link, so that a stop does not wait long. A file that is
not plain (its name is taken, the server refused something, it changed meanwhile) is copied on
its own after them, with the steps below. `commands/sftp/pipeline.rs` sends these requests on
the SFTP channel libssh2 opened, between libssh2's own calls.

Files stream in chunks with progress shown as they go, as a bar and a percentage,
and any transfer can be cancelled. A row's **Retry**, **Cancel** and **Dismiss**
buttons are in its menu too (right-click, or `Shift+F10` on one of its buttons),
whatever it can do now. A row keeps its bar once it has ended: full and
green when done, red where it failed, grey where it was cancelled. So a small file,
done before its bar could be seen moving, still shows one. The list keeps the last 200 finished transfers, dropping the oldest as
new ones finish; failed and cancelled ones stay until you dismiss or clear them.

- **Nothing partial under the real name.** A file is written to a hidden
  `.ssix-part-<id>` beside its target and renamed when complete. A cancelled copy
  removes that temporary file, and so does one that failed while the connection
  still answered (a full disk, a quota), since a retry would fail the same way;
  one cut off by a lost connection keeps it for a retry (below). Either way an
  existing target stays as it was. This applies to uploads as well as
  downloads. Quitting the app removes a download's temporary files, kept ones
  included.
- **Retry goes on where a lost connection stopped.** A failed transfer has a
  **Retry** button. A file the lost connection cut short carries on from the
  bytes already copied (for an upload, those the server confirmed), if its source still has the
  size and modification time
  it had when the copy started; otherwise it is copied again from the start and the old temporary file
  removed. The small files of a folder that were under way always start over. Files a folder transfer had already finished are left as they are
  (**Add missing**, below), unless the transfer was a **Replace**. A transfer
  that failed before it looked at the target's name, on a refused connection
  say, asks again on a retry if that name is taken. Only the app's
  own run remembers what can be resumed: after a restart a retry starts over. A
  cancelled copy cannot be resumed; it is copied from the start. A copy of a
  read-only file, or over one, is written with owner write and made read-only
  once it is whole, so it can be gone on with too. An upload cut after its last
  byte, while it was being put in place, is put in place by the retry without
  copying it again, unless it was to be read-only: that one is copied again. An upload's kept temporary file stays on the
  server until a retry finishes it; one never retried has to be deleted by hand
  (show hidden files to see it). Uploads from the SCP dialog go on in the same
  way when the same upload is asked again; its downloads start over.
- **A downloaded file is flushed to disk before it takes its name**, and each
  folder once the download is complete, so a power cut leaves either the old file
  or the whole new one. On macOS a file is flushed with plain `fsync`, which hands
  its data to the drive as `fsync` does on Linux, not `F_FULLFSYNC`, which also
  empties the drive's own cache and made a download of many small files about 20
  times slower. So on a Mac, the old-or-whole guarantee against a power cut holds
  once the download is complete (its folders are then flushed with `F_FULLFSYNC`);
  a power cut in the middle can leave a file renamed before its data reached the
  disk.
- **A name already taken asks first.** When the target exists, the transfer stops
  before writing anything and asks, naming the computer it is on:
  - **Skip** (the default, and Escape) copies nothing. The second click of a
    double-click is ignored, so it never answers the next question too.
  - **Keep both** copies it beside, under the first free name: `report (1).txt`,
    `photos (2)`. The number goes before a file's extension, which starts at the
    first dot not leading the name (`archive (1).tar.gz`, `.bashrc (1)`); a
    folder's name keeps its dots (`v1.2 (1)`).
  - **Add missing**, for a folder, merges into it and copies only the files not
    there yet; those already there are counted as such when it ends. It never
    replaces what was there when it looked. An upload also keeps a file that
    appears while it copies (on OpenSSH, whose rename refuses an existing
    name); a download does not check again before writing.
  - **Replace changed**, for a folder, is **Add missing** that also writes over the files
    whose size or modification time differs, whichever side is newer. Files that are
    only at the target stay: nothing is deleted there. Every copy takes its source's
    time, which is what makes a second run quick; on a server that refuses to set it,
    every file counts as changed.
  - **Replace** writes over it. For a folder, files with the same name are
    replaced and the others stay.

  A link to a folder counts as a folder, and its files go into the folder it
  points to. With other transfers running or waiting, **Do the same for the
  others** gives the same answer to the other questions waiting, and to those
  the transfers already running come to later; a transfer started after it is
  asked. Escape skips only the question on screen, even with that box ticked.
  The question waits for any other dialog to close. An upload whose name something took while it ran,
  another upload to the same name say, asks then rather than replacing it (on
  OpenSSH, whose rename refuses an existing name). A download does the same: a file
  or folder another download (or program) put at its name meanwhile is never replaced
  or merged into, also after **Keep both**; it asks again. Its whole copy is kept: **Replace**
  only puts it in place (a read-only one, whose copy is already read-only, is copied again). **Keep both** writes to another name, so it copies again; any answer but
  **Replace** removes the kept copy at once. On a disk without hard links
  (FAT, exFAT) and on Windows, the name is looked at just before the rename, so a file
  written in that instant can still be replaced.
- **A replaced file keeps its permission bits, without setuid, setgid or sticky**,
  so new content never runs as the old file's owner. Its owner is kept where the
  server allows it (as root); otherwise its group is, if you belong to it.
- **Replacing a file on the server takes two renames.** OpenSSH refuses to rename
  onto an existing file, and `ssh2` does not expose its `posix-rename` extension,
  so the old file moves aside, the new one takes its name, and the old one is
  removed. A rename that fails puts the old file back, but there is a brief
  moment when the name does not exist. If putting it back fails too, the error
  names where the old file and the new copy are, and neither is removed.
  If the connection stops answering while the old file is being removed, the
  transfer ends with an error that names it: the new file is in place by then.
  A folder found at the name by then (one put there during the transfer, or
  where an edited file was) is never moved aside: the upload stops and says so.
- **A target that is a symlink is written through**, so the link stays and the
  file it points to changes.
- **Names that differ only by case are kept apart.** A server folder can hold
  `Makefile` and `makefile`, which a Mac or Windows disk takes for one file. A
  folder download writes the first and skips the second, counting it in the
  result and naming both, rather than replacing one with the other. A folder upload
  to a server on such a disk does the same: SFTP gives no file ids, so when something
  is found at the second name, the folder's listing decides; a server that folds case
  does not list both spellings. Names that differ only by how an accent is stored (`é`
  as one character, or as `e` and an accent), which a Mac takes for one, go the same way. Every part of the path is checked that way, so
  `Docs/readme` and `docs/readme` are kept apart too. A file and a folder that
  differ only by case (`foo` and `Foo/`) go the same way: the second is skipped,
  a folder with everything in it, and the rest of the transfer goes on. Two
  folders of one name merge, their files kept apart as above.
- **A name the other side cannot use is skipped with a note** naming it, control
  characters shown escaped: a `/` or control character for the server, or `.` or
  `..` between backslashes (a file named `..\x` on Linux or macOS, which a Windows
  server would put outside the folder), and on
  Windows also `\ : * ? " < > |`, a trailing dot or space, or a reserved name
  such as `CON`. A finished transfer shows the first 20 notes and counts the
  rest ("N more skipped").
- **What is skipped leaves the totals**, so progress reaches the end: a skipped
  file, or a skipped folder with everything in it.
- **Files keep their modification time**, both ways, as `scp -p` does, so a
  sync tool or a build that compares dates sees the source's date. A server
  that refuses to set it keeps the time of the upload (the Logs view says so).
  A download takes the time read when the transfer was planned, so a file
  rewritten on the server during a long transfer keeps its earlier date.
  Times after 2106, which SFTP cannot carry, are not sent.
  Folders get the time of the copy, and saving an edited file gives it the time
  of the save.
- **Folders keep their permissions**, as files do and as `scp -r` does, so a `0700`
  folder stays private on the other side. A read-only source folder stays writable
  until its contents are in, and if the transfer stops first it keeps its owner's
  write access. The target's umask still applies, and a setgid parent still passes its
  bit on to a new folder. A folder that already exists keeps
  its own mode, as a replaced file does.
- **A dead link fails the transfer in about 35 seconds.** One chunk (128 to 256 KiB, or the
  oldest part of an upload not confirmed yet) that gets nowhere for 30 seconds ends it, about 35 kbit/s being the slowest link that
  counts as alive, and each tidying step then gets 2 seconds. Measured over a link
  that stops moving: 38 seconds on an upload, 36 on a download. A cancel waits for
  the call in progress, so a stalled link can hold it up for the same 30 seconds
  (60 for small files going up many at once), and an
  upload on a link that just fell to 100 kbit/s for about 40, or up to about three minutes
  (calculated) when 2 MiB were on their way. A download leaves what is on its way: 5 seconds
  on that same link.
  Closing a file and the final rename get 60 seconds each, and so does every step of the
  small files that go many at once, since a server can be slow
  to flush a big file, so a link that dies at that very moment takes up to about two
  minutes to report, and one that dies during a folder listing about a minute. Any
  other failure leaves tidying its usual limit, so the temporary file does go.

### Symlinks

| Situation | Behaviour |
|---|---|
| You picked a symlink to copy | Followed, as `scp` does |
| A symlink inside a folder being copied | Skipped and counted in the result. Following it could leave the tree or go round in a loop. A server that lists a link to a folder as the folder is asked about each folder again (`lstat`), so its links are skipped too |
| A symlink inside a folder being deleted | The link is removed; what it points to is untouched. What the listing calls a folder is asked about again (`lstat`), all of a folder's at once, so a link listed as its target is removed, not followed. The rest is removed as the listing says, many at once: a slow link no longer waits a round trip per file |
| A server folder holding more than 100 symlinks | Where they lead is not looked up, so they show a plain link icon and sort with the files. Opening one tries it as a folder; on a file that fails and says so. Lookups also stop after 5 s in all, or at the first that times out (a link into a mount that does not answer), and the links left show the same way. After such a timeout the listing shows and the pane opens a new SFTP channel on the same connection before anything else, because the server's late answer would otherwise be taken for the answer to the next action |

Deleting the root, your home or login folder, or any folder that holds it, is
refused on both panes, however the path reaches it through symlinks. Names a server
sends are checked before they become local paths, so a hostile listing cannot reach outside
the target folder.

## Edit in place

**Edit** downloads a copy and opens it in the side panel, in a plain text box, with
the connection it came from. Nothing reaches the server until you press **Upload
changes**, which writes the text box to the copy and uploads it.

- The text box takes UTF-8 text up to 1 MiB. Lines ending in CRLF are written back
  as CRLF. A file it cannot hold without changing it (not text, larger, a lone CR,
  or CRLF mixed with LF) says why, and offers your own editor.
- **Editor** writes what you typed to the copy and hands it to your text
  editor: from then on the panel shows the copy's path and its status, and saving in
  the editor only changes the copy, until **Upload**.
- Closing the panel, or the window, asks first when the text box holds what was
  not uploaded. What you typed stays in the panel when you leave the Files view.

- If the server's file changed since the copy was made, or was deleted, the upload
  stops and asks. **Cancel** leaves everything as it is; **Overwrite** replaces
  the server's version. Size and time are compared first, then the content.
- If you save in your editor while the upload runs, the upload stops before it
  replaces anything and says to upload again: what was sent could be part old,
  part new.
- **Discard** while an upload runs stops it before it replaces anything. One
  already putting the file in place finishes first.
- The copy takes the name you picked, also through a symlink, so a link's target
  name cannot choose the program that opens it. Uploads go to the real file.
- The copy lives in `<data dir>/edit-cache/<id>/`, readable only by you (`0700` on
  the folder, `0600` on the file). Closing the panel removes it, and first looks at
  the copy again and asks if it holds changes that were not uploaded, or if it cannot
  tell. Quitting the app removes open copies, and so does a reload of its window,
  which also stops the transfers it started. Escape closes the panel when the
  focus is in it; in a rename field or the Filter box beside it, Escape is theirs.
- The editor is the default text editor on macOS (`open -t`) and Notepad on Windows.
  On Linux it is `$VISUAL`, else `$EDITOR`, run through `sh` so a value with
  arguments (`code --wait`) works, as git does. The app has no terminal, so one that
  needs a terminal fails and the next is tried: it starts without `TERM`, and gets 3
  seconds to fail, past the 2 seconds `vim` waits before giving up. Last comes the
  desktop's text editor, the default application for `text/plain` (`xdg-mime query
  default text/plain`), started with `gtk-launch` or `gio launch`, for every file
  whatever its type: an `.html` opens as text, not in a browser. The file is never
  handed to `xdg-open` by its own type, which would run a `.jar` with Java or a `.bat`
  with Wine where those are set up; `xdg-open` is used only when neither launcher
  works, and then only for a file that is plain text to the desktop or of a type it
  opens with that same text editor. A desktop launcher may not pass
  your shell's variables to the app. The copy is not executable. If nothing can be
  started, the panel says so and you can open the path yourself.
- Files up to 32 MiB can be edited this way, counted as the bytes arrive as well as
  from the size the server reports. Opening and uploading show no progress and cannot
  be cancelled.

## Files view and SCP

The **Transfer files…** row action (SCP) copies with the same code as this view, so
the rules under [Transfers](#transfers) for temporary files and permissions apply to
it too. See [File Transfer](file-transfer.md).

| | Files view | SCP dialog |
|---|---|---|
| Purpose | Browse and manage files | Copy one path you already know |
| See the server's files | Yes | No, you type the path |
| Protocol | SFTP only | SFTP when the server offers it, otherwise legacy `scp` |
| Large files | Streamed | Streamed |
| Progress | Yes | No |
| Stop a running copy | Cancel, per transfer | Stop; in a bulk transfer it also skips the hosts left |
| Existing target | Asks first | Replaced |
| Rename, delete, permissions, edit | Yes | No |

Use the SCP dialog to copy a single file on a server with the SFTP subsystem turned
off, which the Files view cannot browse. Folders need SFTP.

## Known gaps

- **Hosts that ask for a one-time code** cannot prompt from this view: the prompt
  belongs to terminals, and a transfer may open a session of its own.
- **Windows** is covered by unit tests only: CI builds and runs them on Windows,
  but the live SFTP tests run only against POSIX servers, so a Windows server's
  files are untested.
- **An upload cut by a lost connection** leaves a hidden `.ssix-part-*` file on
  the server when it is never retried, or when the retry finds the file already
  there (see "Retry" above). A crash of the app during a download leaves one on
  this computer.
- **Keep both after a failed folder copy**: a retry picks the next free name again,
  so it starts a new copy beside the partial one rather than finishing it.
- **Uploads need write permission on the target folder** for the temporary file, so
  they fail where only the file itself is writable.
- **After a crash**, a leftover edit copy is removed at a later launch, once it is
  more than 24 hours old, counted from the last change to the copy or its folder.
  A copy open in another running instance is never removed, however old: each
  open edit holds a lock on a file in its folder.
- **Automated coverage** does not reach dropping files from the desktop or starting
  a real editor. Unit tests cover the first; the end-to-end spec edits the temporary
  copy directly in place of an editor.
