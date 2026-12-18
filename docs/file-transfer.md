# File Transfer

SSIX supports SCP-based file transfer for:

- direct connections
- jump host connections

Port forwards are not valid SCP targets.

The [Files view](sftp.md) is the alternative for browsing a server, with progress; that page compares the two.

## Supported Operations

- upload a single file
- download a single file
- upload a directory recursively
- download a directory recursively

## Remote Path Behavior

- If a connection has `remote_path`, SSIX uses it as the default base path when possible.
- Relative download paths resolve against the connection `remote_path` when set.
- For an upload, the remote path is the folder the file goes into; it keeps its local
  name. With no remote path it goes to the connection's `remote_path`, else the login folder.
- For a download, the local path is the new file's full name; naming an existing folder
  is refused.
- `~` and `~/...` mean your login folder, in the path you type and in a connection's `remote_path`.
- The local path must be a full path, or start with `~/` for your home folder on this
  computer. A relative one is refused, as in the Files view, rather than landing in
  whatever folder the app runs in.

## Bulk Transfer

A tag's **Transfer…** button opens the same dialog for every
connection in the group, after a confirmation. It copies to one host at a time,
with the same remote path on each. A download saves `<name>-<connection name>`
in the chosen folder, with `-2`, `-3` when two names collide. Port forwards in
the group are listed as skipped.

When a host key has changed, both dialogs offer **Trust**; run the
transfer again after trusting it.

## How Files Are Copied

The dialog, and the bulk transfer that shares its commands, copy with the same
code as the [Files view](sftp.md#transfers):

- **Files stream in chunks of 128 KiB, growing to 256 KiB while the link keeps up**,
  since a bigger chunk moves faster over a link with delay. A copy keeps up to
  2 MiB on its way without waiting for each part to be confirmed (512 KiB on an upload
  whose server answers within 10 ms). A file of any size takes
  the same small amount of memory.
- **A transfer can take as long as it needs.** A dead link still fails: one chunk that
  gets nowhere for 30 seconds ends the transfer, and each tidying step on the dead link
  then gets 2 seconds, so the error took 36 seconds on a download and 38 on an upload
  when measured. A link too slow to move 128 KiB in 30 seconds (about 35 kbit/s)
  counts as dead, and a chunk that takes over 2 seconds makes the next one smaller. Closing a file and the final rename get 60 seconds each, since a
  server can be slow to flush a big file, so a link that dies at that very moment
  takes up to about two minutes to report.
- **Nothing partial under the real name.** A copy goes to a hidden `.ssix-part-<id>`
  beside its target and is renamed when complete, so a failed one leaves the old file
  as it was. If the connection is cut during an upload, that temporary file can stay
  on the server; the same upload over SFTP asked again in this run of the app goes
  on from it, as a Retry does in the Files view. Where the server can sync a file to disk, an upload is synced
  before it replaces anything, and a sync that fails (a full or failing disk that
  reports it late) ends the upload with the old file kept. Whether the server can
  is asked once per remote folder of a copy, on an empty file. A server whose answer
  is too short to read is not asked again on that connection, and its files are not
  synced: libssh2 would wait for that answer on every later sync.
- **Uploads need write permission on the target folder**, for the temporary file,
  even when the file itself is writable. Replacing a file also means renaming it, so a
  sticky folder such as `/tmp` refuses to replace another user's file.
- **Modification times are kept for files** over SFTP, both ways. Folders get
  the time of the copy, and so do legacy `scp` transfers: sending times switches
  the server's `scp` to `-p`, which would apply the file's mode without the
  server's umask, and `ssh2` does not pass on the time a download's header sends.
- **Modes are kept.** A new file or folder takes the source's mode, limited by the
  umask on the receiving side, so a `0600` file stays private in both directions. A
  file that already exists keeps its own mode, so a `0600` `.env` stays `0600` when
  a `0644` copy replaces it. A folder that exists keeps its own too. Setuid, setgid
  and sticky bits are never carried onto new content, from the source or from the
  file it replaces.

## Stopping a Transfer

While a transfer runs, both dialogs show **Stop**. It reaches every way a copy can go:
SFTP and legacy `scp`, either direction, files and folders, and a transfer still
connecting. Close, Escape and the X stay inert until the transfer has ended, so Stop
is the way out and the outcome is always shown.

- **It waits for the call in progress**, so the button says *Stopping…* and is
  disabled until then. When measured, a stop took under a second on a working link,
  including a 1 MiB/s one. On a link that fell to 100 kbit/s mid-copy it took about 40
  seconds on an upload, whose last 512 KiB must arrive before anything can be tidied up; over a link with delay that
  can be 2 MiB, so up to about three minutes (calculated, not measured), and a folder of many small files took 73 seconds. A download took 5. On a stalled link it took 29 to 33 seconds, since a chunk has a 30-second limit; small files going up many at once have 60.
- **A stopped copy leaves the target as it was** and removes its `.ssix-part-*` file on
  either side. A stop is not a link failure, so that tidying keeps the usual limit. On
  a link that has also stalled the file cannot be removed from the server, and the status
  says one may remain.
- **In a folder, finished files stay.** The status says how many. Folders the copy
  created stay too, and a source folder's missing owner permissions are not applied,
  since that happens only once everything is in.
- **The result is a neutral "Transfer stopped"** status with the bytes copied, not an
  error, and screen readers hear it from the same live region as a finished transfer.
- **A stop that comes after the last chunk is too late.** The file is put in place and
  the dialog says *Transferred*, which is what happened.
- **A connection copies one thing at a time here.** A second transfer on a connection
  already copying is refused. The Files view has its own sessions and is not affected.

In the bulk panel, Stop ends the current host's transfer, whose row says *Transfer
stopped*, and marks the hosts after it `skipped`. Hosts already done keep their
result, and the summary counts each: `Transfer stopped — 1 succeeded, 1 stopped, 1 skipped.`

## Servers Without SFTP

SFTP is used whenever the server offers it. Otherwise a single file travels over
legacy `scp`, streamed and with modes kept in the same way. Folders need SFTP.

Legacy `scp` has no rename, so an upload arrives under a temporary name and the
server's shell runs `mv` to put it in place. That needs a POSIX shell, so an account
limited to `scp` alone cannot upload this way. A target that is a symlink is refused
rather than written through, and the replaced file's owner is not kept.

## Recursive Mode

- Required for directory transfers
- Skips symlinks and special files inside a folder, as the Files view does; following
  them could leave the tree or go round in a loop. A symlink you name yourself is
  followed. Skipped entries are only noted in the app's log.
- Is not intended as a full rsync replacement

## Current Limitations

- No progress bar yet
- The dialog stays open until a running transfer ends, whatever closes it otherwise (Close, Escape), so its result or error is always shown. See [Stopping a Transfer](#stopping-a-transfer).
- While a transfer runs, opening SCP for another connection or a group does nothing, so the running transfer keeps its dialog and shows its result.
- No advanced sync semantics such as delta transfer
