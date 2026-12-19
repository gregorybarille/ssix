# Git Sync

Git Sync keeps a snapshot of SSIX's configuration, without passwords or keys, in a
local git repository chosen in Settings, and brings in what another computer
changed in it. With no repository chosen, the Git Sync view has a **Configure**
button that opens Settings on that field.

## What Gets Exported

Files are written under:

- `.ssix-sync/data.json`: connections, credentials (without secrets),
  settings and snippets
- `.ssix-sync/README.md`, whose first line says it is generated and where to edit instead
- `.ssix-sync/.gitattributes`, which turns off line ending conversion for the folder. With it on, as Git for Windows has by default, git reports the snapshot as changed after a pull and then has nothing to commit.

## What Does Not Get Exported

- password values
- a password or token inside a URL remote
- inline private key contents
- raw secret storage from `~/.ssix/secrets.json`
- the settings about this computer: the repository folder, its remote and branch,
  **Pull when SSIX starts** and the session log folder

Passphrases are represented as redacted markers when present, not as the original values.
A snapshot copied back over `~/.ssix/data.json` leaves those secrets empty: the
markers are never taken as a password or passphrase.

A password or token inside a URL remote is also left out of what the Git Sync view
shows: the remote in the status, the steps of a sync, and git's error messages.
A raw `/` in the password, even after digits (`https://me:2024/pw@host/r.git`),
counts as part of it, so everything up to the last `@` goes. A remote with a port
and an `@` later in its path reads the same way, so it is shown
shortened to what follows that `@`.

A connection's proxy command, login command, environment variables and extra SSH arguments, and snippets, are exported exactly as written, so keep secrets out of them. SSIX cannot tell a token in `sshpass -p …` from any other text, and leaving these fields out would change where a snapshot copied back connects.

For a full local copy that includes the secrets, use [Local Backups](features.md#local-backups) instead.

## The Git Sync View

One button, **Sync**, receives what your other computers sent and sends what changed
here. The page follows by itself: it reads the repository again whenever something it
exports changes, after a Sync, and when you come back to the window. Reading never
writes to the folder and never asks the remote.

- Beside the title: the repository's folder, the branch and the remote, or **no remote**.
- **Changes to send**: what changed since the last commit, one line per kind
  (Connections "5 added, 1 removed", Credentials, Snippets, Settings). A click
  opens the line on its items, each **Added** (green), **Removed** (red) or
  **Changed** (amber) with its fields as `before → after`. Passwords and keys are never
  in it; a passphrase added or removed shows as `has_passphrase`. Before the first
  commit, every item is added. When the commit cannot be read, the page says why rather
  than "no changes".
- **History**: the latest 50 commits that changed the snapshot, newest first. A click
  opens a commit on what it changed; its ⋯ menu has
  [**Undo…** and **Restore…**](#undo-and-restore).
  A merge that only joins two computers' commits is left out.

Several lines can be open at once. The line of an open one stays at the top while you
scroll through what is under it, so a click on it always closes it.

What waits also shows where you make the changes: a connection, port forward,
credential or snippet changed since the last commit has an orange dot
beside its name ("changed since the last Git Sync commit" to a screen reader).
The sidebar's Git Sync button has its dot while anything is to sync, and its
tooltip says what ("1 pulled change to review, 2 changes to send").

## Commit Messages

Sync writes them. The subject says what changed, `sync: add web-01, web-02, remove
old-db`, cut at 72 characters with "and 9 more"; the body lists everything, one line per
item, with the names of the fields changed (never their values):

```text
sync: add web-01, change settings, remove old-db

- add connection web-01
- change settings (theme)
- remove connection old-db
```

A connection's own login, which has no name, is called `Login of web-01`.

## Undo And Restore

In a commit's ⋯ menu (or a right-click on it). While a sync runs, neither can be done, and the ⋯ is greyed out:

- **Undo…** takes back what that one commit changed and keeps what came after it. What
  was changed again since is a question, item by item: yours stays unless you pick
  **Undo**. The first commit has nothing before it, so it cannot be undone.
- **Restore…** brings everything back as it was at that commit: what was added since is
  removed, changes not sent yet included.

Both first list what would change here, compared with now, in the side panel, and change nothing until
**Apply**, which makes a backup first ("Before Git changes" in Settings › Sync and
backups). They change SSIX's data only: the next Sync sends the result as a new commit, so
the history is never rewritten and the other computers receive it as any change.

Passwords and keys are not in Git. Those saved here for an item that stays are kept; a
credential that had been deleted comes back without its password, and the list says so.
The settings about this computer never change.

## Pull When SSIX Starts

A switch in Settings › Git Sync, off by default. When SSIX opens, it fetches and
fast-forwards the repository: the first steps of [Sync](#what-sync-does), with
nothing exported, committed or pushed. A message says what came in, or why it
could not be pulled (no network; commits on both computers, which **Sync** combines;
a hand edit it would lose, which **Sync** asks about; a [login](#logins) that is not
remembered, which **Sync** asks for). With nothing to pull it says nothing.

It updates the repository only. When another computer's changes came in with it,
the message has **Review…**, which opens the list below; nothing comes into SSIX
by itself. **Pull from Git** in the [command palette](features.md#command-palette)
does the same at any time, and opens the list at once.

## Bringing In Another Computer's Changes

**Sync** and a pull compare three versions of every connection,
credential, snippet and setting: the snapshot this computer last had in
common with the repository, the one just pulled, and what is in SSIX here.

| Changed | What happens |
|---|---|
| Only on the other computer | It comes in: added, changed or removed |
| Only here | It stays, and the next Sync sends it |
| On both, to the same thing | Nothing |
| On both, differently (or deleted on one and changed on the other) | You choose. Yours stays unless you pick the other |

The settings are compared one by one; everything else is compared whole.

When something is to come in, a panel lists it before anything changes. **Apply**
makes a backup ("Before Git changes" in Settings › Sync and backups), brings the
changes in, and goes on with the Sync that stopped for them. **Cancel**
changes nothing; the Git Sync view keeps saying that changes wait, with
**Review…**. Until then Sync stops there, as its export would write this computer's
data over the other's. With several changed on both, **Keep mine for all** and **Take
theirs for all** answer for all of them at once.

- **Read it before Apply**: whoever can write to the repository can change what comes in.
  Code and commands are shown whole, and a new item with everything it has set, such as
  its host and the credential it logs in with.
- **Passwords and keys stay as they are here.** A credential that is new here comes
  without its password, and the panel says so: type it in Credentials.
  One that changed kind there, such as a pasted key that became a key file, loses
  what was saved for the old kind here, which would be used in its place. Apply asks
  for saved passwords to be unlocked first.
- **A proxy command** that comes in is shown in full, as it runs on this computer.
- **A key file on a network share** that comes in (a path that starts with two slashes or
  backslashes) is pointed out: on Windows, opening it signs in to that computer and sends
  your login hash every time you connect.
- A credential removed on the other computer stays while a connection here uses it.
- A name already used here by another item gets a number: `web (2)`.
- Each item passes the checks of its form. If one is refused, nothing comes in and
  the message names it: fix it on the computer it came from. A credential whose id
  holds `:` or is `git-login` is refused too: SSIX never makes one, and it would name
  another credential's saved secret (see [Saved passwords](secrets.md)).
- A snapshot made by a newer SSIX, or one that cannot be read, is refused whole.
- If your data or the repository changed while the panel was open, Apply is refused
  and the list is made again.

**The first time**, nothing is known to have been in common, so nothing is removed and
every difference is a question. The same goes for a snapshot written by SSIX 2.1
or older: those versions do not read the snapshot and write their own data over
it, so what is missing from it was not deleted. Update SSIX on every computer that
syncs to the same repository.

The commit last brought in or written is recorded in the repository's git directory
(`ssix-sync-last-import`), never in the snapshot.

## What Sync Does

1. Fetches the remote.
2. If the branch is behind: puts `.ssix-sync/` back to its last commit, then fast-forwards,
   or [combines the two histories](#when-both-computers-committed).
3. Stops for [your answer](#bringing-in-another-computers-changes) if another computer's
   changes are to come in; once applied, it goes on.
4. Writes the snapshot, and commits it if it changed.
5. Pushes if the branch is ahead.

It stops at the first git command that fails and shows git's message. When there was nothing to do it says "Everything is up to date." A
snapshot another version of SSIX wrote counts as the same when it says the same: a setting
that version lacks, at its default, makes no commit, and neither does a README worded
otherwise.

**With no remote** in the repository, steps 1, 2 and 5 are left out: Sync commits there, and says that nothing was sent. A remote named in Settings that the repository does not know, while it has others, is an error.

Git asks its questions in SSIX: see [Logins](#logins). Git and the `ssh` it starts run without the terminal SSIX may have been started from, so nothing waits at that terminal. Any git command still running after ten minutes (a remote that stopped answering) is stopped, with the programs it started, and the step fails saying so; the time you take to answer a question does not count.

Writing the snapshot comes after the pull because a pull is refused when it would overwrite a changed snapshot, and writing first would hit that on every retry.

Sync commits `.ssix-sync/` and nothing else. Anything else you have staged stays staged and is not pushed by Sync's commit.

### When Both Computers Committed

A push that failed, or a commit made by hand, can leave commits here that the remote lacks while another computer sent its own. Sync joins the two with a merge commit. Nothing is decided by git for your data: the changes are compared [item by item](#bringing-in-another-computers-changes) from where the two histories parted, so both sides' changes are kept and only what both changed differently is a question. Two repositories begun apart and given the same remote are joined too; nothing is known to have been in common then, so nothing is removed.

Other files in the repository are merged by git. If both sides changed the same lines of one, Sync puts everything back as it was and names the file: merge it yourself in the repository, then Sync again. It also stops, leaving them alone, when a merge of your own is under way or you have staged changes.

## Logins

A remote that wants a login asks for it in a panel: git's question as git asked
it ("Username for 'https://github.com': ", "Password for 'https://github.com': ";
a user name git puts in the URL is left out, as everywhere SSIX shows a URL,
since a token is sometimes put there: the question does not say which user),
one field, **Cancel** and **Send**. A password, token or passphrase is typed
hidden. ssh's questions come the same way: a key's passphrase, a password, or
whether to trust a host key it does not know (type `yes`). **Cancel** stops the
git command, and the step fails with "the login was cancelled". A question
nobody answers within five minutes fails the same way.

Your own credential helper (`osxkeychain`, Git Credential Manager, `store`) is
asked first, as git always does: a login it has is not asked for. Once git
logs in with a login you typed, it hands it to that helper to keep, as it
does from a terminal, whether or not you ticked **Remember**: `store` keeps it
in `~/.git-credentials`, unencrypted. An answer
typed during a Sync is used by every git command of that Sync, so its push does
not ask again after its fetch.

**Remember**, under a password or token for an HTTPS remote, keeps it with
SSIX's [saved passwords](secrets.md), with the user name typed for it, once git
accepted them. It is protected as they are: encrypted under the system keychain
or a master password. Where the keychain is not used (macOS, whose default is a
master password; or a system whose keychain does not work), until you choose a
master password they are in a file only you can read, unencrypted, and in the
backups: remembering a login offers a master password then, as saving a
credential's password does. A backup's restore leaves them as they are now. The next time git asks for that remote they are
answered without asking, but only for a question about the remote that git
command reaches (same scheme, host and port), never for one an ssh server
asks in git's words. When the server turns it down (git tells its
credential helpers to `erase` it; SSIX is one more of them, for that alone),
the remembered login is forgotten and the command runs again once, which asks
you. A 403 (a token without the scope for a push, say) does the same: git
reports it in curl's words, "The requested URL returned error: 403", which are
not translated. A 403 for another reason (a repository the account may not
reach, a server's own rule) forgets it too. Any other failure (a repository not found, a hook, the network)
keeps it. Settings › Git Sync shows how many logins are remembered, and
**Forget…** forgets them all.
While the saved passwords are locked, **Remember** is off and says why. A
remembered login is keyed by the remote as git names it (`https://alice@github.com`),
never with a password in it; a key's passphrase and ssh's questions are not
remembered.

Only a Sync, a Pull from Git or a **Create it on the remote** you started asks. The
pull at start and the check in Settings run with nobody looking: they use a
remembered login, and otherwise fail with "needs a login" ("needs an answer" for
ssh's question about a host key), naming the question, and a hint to run a Sync
from the Git Sync view.

A helper of your own keeps answering what it answered. With `GIT_ASKPASS` set
where SSIX was started, or `core.askPass` in git's config, it answers git's
questions and SSIX asks ssh's. With `SSH_ASKPASS` set where SSIX was started
(ksshaskpass with KWallet, say), it answers every question, git's included, as
before: SSIX then sets nothing, so it neither asks in a panel nor uses a
remembered login.

How it works: git asks `GIT_ASKPASS`, then `core.askPass`, then `SSH_ASKPASS`.
SSIX sets only `SSH_ASKPASS`, to its own program (with `SSH_ASKPASS_REQUIRE=force`,
and on Linux `DISPLAY=:0` when there is none, for ssh before 8.4), unless you
set one. ssh's "touch your
security key" notice shows nothing in SSIX: touch the key. A question git no
longer waits for (it ended) closes by itself. Started that way, SSIX opens no window: it hands the question to the
app over a connection on 127.0.0.1, made for that one git command, with a random
256-bit token only git's processes get in their environment, and prints the
answer for git. A connection without the token gets nothing; a question longer
than 4 KiB, or one not sent within five seconds, is refused; an answer is one
line of at most 16 KiB. Answers are never logged. A program running as you
that reads git's environment while it runs (a hook of the repository does) can
ask through it: you see its question, and it gets the remembered login of the
remote git is reaching, as it could from git's own helpers. Other users cannot.

## Hand Edits In The Folder

An edit in `.ssix-sync/` counts only once it is committed, as [another computer's change](#bringing-in-another-computers-changes) would. Every export writes over the generated files (`data.json`, `README.md`, `.gitattributes`). **Sync** stops first when that would really lose something: nothing changes, nothing is committed, pulled or pushed, and a dialog lists the files. Confirm runs the Sync again with your agreement to those files, and Cancel leaves everything as it was. If the rerun finds a file you were not asked about, it asks again.

| File | At risk? |
|---|---|
| Generated, only ever written by SSIX, even uncommitted or older than the current data | No: SSIX writes it again |
| Clean in `git status`, including a hand edit you committed | No: git still has it |
| Identical to what the export would write | No |
| Generated, with an uncommitted edit | Yes |
| Any other uncommitted file in the folder, on a Sync that pulls | Yes: pulling puts the folder back to its last commit and deletes untracked files there |
| Any other uncommitted file in the folder, otherwise | No: the export leaves it alone, and Sync commits it |

To tell its own output from an edit, each export records a SHA-256 per generated file in the repository's git directory (`git rev-parse --git-path ssix-sync-last-export`), never in the snapshot. Without a record, as right after updating to this version, an uncommitted file that differs from the new export counts as at risk, so you may get one extra question. Changing a file by hand and back to what SSIX wrote is not an edit.

An edit is only noticed in the working tree: a hand edit that is staged while the file on disk holds SSIX's output is not listed, and an agreement is per file, so a further edit made while the dialog is open is lost with the one you agreed to.

## Checking The Repository In Settings

Once the repository path, remote and branch are saved, Settings checks them
and says under the fields what is missing, with a button where SSIX can
create it. Nothing is created without the button.

| Found | Offered |
|---|---|
| The folder does not exist | **Create folder and repository**: the folder, then `git init`, its first branch named after the branch override |
| The folder is not a git repository | **Make it a repository**: `git init` there; files already in it stay |
| The remote is a name the repository has no remote for | Nothing: add it with `git remote add`, or type the remote's URL |
| The remote does not have the branch, and the repository has a commit | **Create it on the remote**: pushes the current commit as that branch, the repository's pre-push hooks run as for Sync |
| The remote does not have the branch, and there is no commit yet | Nothing: the first Sync creates it |
| The remote does not answer within 20 seconds, or refuses | git's message |
| The remote wants a login that is not [remembered](#logins) | "needs a login": run a Sync, which asks |

The path must be a full one, from the root of the disk: `~/cfg` or `cfg` is
refused rather than made a folder under wherever SSIX was started. A path
that is a file is refused too.

What is on disk is checked each time Settings opens. The remote is asked for
the branch (`git ls-remote`, which changes nothing) only after the path,
remote or branch was changed, or on **Check "branch" on remote**: an SSH
remote may want a key touched or a request approved, which opening Settings
should not cause. It waits 20 seconds at most. A URL remote is shown without
the credentials it may hold.

## Notes

- Sync needs the repository to exist and be a valid git checkout: Settings offers to create it.
- A `data.json` saved by a newer version of SSIX is not exported: this version would leave out what it does not know.
- The configured remote defaults to `origin`. It is either the name of a remote of that repository or a URL or path; anything else fails when Sync tries to reach it.
- Branch override is optional; otherwise the current branch is used. The status and Sync use the same branch.
- Empty commits are not created.
- If `.ssix-sync` is a symbolic link, as a commit pulled from the remote can make it, nothing is exported and the action fails with a message.
- A file of `.ssix-sync` that is not a plain file (a link, a FIFO), or is past 64 MB, as a commit pulled from the remote can make it, is never read: it counts as changed, and as at risk before an action that would overwrite it. A committed snapshot past 64 MB is not read either.
- Your own git settings do not change what SSIX sees: untracked files are seen even with `status.showUntrackedFiles=no`, and the snapshot is read as committed whatever a textconv driver says.
- On Windows, git runs without opening a console window.

## First Sync And New Branches

The remote may be empty, and the branch may not exist on it yet. The page then counts every local commit as one to send (none when the repository has no commit yet), and Sync creates the branch with its push.

## URL Remotes

A URL has no `refs/remotes/` tracking ref, so Sync keeps its own, `refs/ssix-sync/<branch>`, updated by each fetch and push. The status reads it without going to the network, so it reflects the last Sync: before the first one, the remote branch counts as not existing yet. Sync does not bring the remote's tags into the repository.

## Trying It

`npm run git-demo` (from the source) makes a remote and a repository in
`~/.ssix-dev/git-demo`, on this machine only, and prints the folder to type in
Settings › Git Sync. Running it again starts from nothing.

- Change a connection: the dots and the list of changes have something to show. Sync a few
  times to have a history to undo and restore.
- `npm run git-demo -- incoming` pushes a connection added on "another computer", for
  Sync or the pull at start: the panel lists it, and Apply brings it in.
- `npm run git-demo -- conflict` changes the host of the first connection there. Change it
  here too, then Sync: the panel asks which one to keep.
- `npm run git-demo -- diverge` makes a commit in each of the two repositories, for Sync to
  combine.
- `npm run git-demo -- edit` edits the snapshot by hand: the next Sync asks
  before it loses the edit.

It never touches SSIX's own data.
