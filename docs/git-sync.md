# Git Sync

Git Sync exports a sanitized snapshot of SSIX configuration into a local git repository chosen in Settings.

## What Gets Exported

Files are written under:

- `.ssix-sync/data.json`: connections, credentials (without secrets),
  settings, saved scripts and snippets
- `.ssix-sync/README.md`, whose first line says it is generated and that edits in this folder are overwritten
- `.ssix-sync/.gitattributes`, which turns off line ending conversion for the folder. With it on, as Git for Windows has by default, git reports the snapshot as changed after a pull and then has nothing to commit.

## What Does Not Get Exported

- password values
- a password or token inside a URL remote
- inline private key contents
- raw secret storage from `~/.ssix/secrets.json`

Passphrases are represented as redacted markers when present, not as the original values.
A snapshot copied back over `~/.ssix/data.json` leaves those secrets empty: the
markers are never taken as a password or passphrase.

A password or token inside a URL remote is also left out of what the Git Sync view
shows: the remote in the status, the steps of a sync, and git's error messages.
A raw `/` in the password, even after digits (`https://me:2024/pw@host/r.git`),
counts as part of it, so everything up to the last `@` goes. A remote with a port
and an `@` later in its path reads the same way, so it is shown and exported
shortened to what follows that `@`.

A connection's proxy command, login command and extra SSH arguments, and scripts and snippets, are exported exactly as written, so keep secrets out of them. SSIX cannot tell a token in `sshpass -p …` from any other text, and leaving these fields out would change where a snapshot copied back connects.

For a full local copy that includes the secrets, use [Local Backups](features.md#local-backups) instead.

## Status

The Git Sync view counts two kinds of local change:

- **Changed files**: what `git status` reports in `.ssix-sync/`, such as an export
  not committed yet.
- **Not exported yet**: your config changed since the last export, so the next
  Sync or Export rewrites these files. Asking for the status compares the config
  with the files on disk and writes nothing. A file with a hand edit is not listed
  here, as the config did not change: it shows under Changed files. While saved
  secrets are locked behind the master password this list stays empty: the export
  says why when it runs.

The status is asked again whenever anything it exports changes: a connection,
credential, script, snippet or setting.

## The Git Sync View

- **Changes since the last commit**: item by item, grouped by list (connections,
  credentials, scripts, snippets, settings), each **Added**, **Removed** or
  **Changed** with its fields as `before → after`. It compares your config now,
  sanitized as it is exported, with the snapshot the last commit holds
  (`git cat-file blob HEAD:.ssix-sync/data.json`), and writes nothing. Passwords
  and keys are never in the snapshot; a passphrase added or removed shows as
  `has_passphrase`. Before the first commit, every item is added and every
  setting changed from not set. When the commit cannot be read, the list says why
  rather than "no changes".
- The commit message and **Commit** sit under that list, so a commit is read
  before it is made. **Sync** commits as "sync ssix config snapshot".
- **History**: the latest 50 commits that touched `.ssix-sync/`, newest first,
  with their author, date and short hash. Read from the repository: nothing is
  fetched for it.
- **Files**: the files git sees changed, those the next export rewrites, and the
  exact diff, as before.
- In the connection list, a connection changed since the last commit has an
  orange dot beside its name ("changed since the last Git Sync commit" to a
  screen reader), and the sidebar's Git Sync button its dot while anything is
  to sync.

## Manual Actions

The Git Sync view supports:

- Export sanitized snapshot
- Refresh diff
- Commit, with a message you type (**Sync** commits as "sync ssix config snapshot")
- One-click bidirectional **Sync** (see below)

Fetch, pull and push exist only as steps of `Sync`: there is no separate
button or backend command for them.

## One-Click Sync

The primary `Sync` action performs these steps:

1. Fetch remote updates
2. If the branch is behind: put `.ssix-sync/` back to its last commit, then fast-forward pull
3. Export sanitized snapshot
4. Stage `.ssix-sync/`
5. Commit if there are local exported changes
6. Push if the branch is ahead

The sync flow stops on the first failing git step and surfaces the git output.

SSIX has no terminal for git to ask in. Git is run with `GIT_TERMINAL_PROMPT=0` and no input, so a remote that needs a password fails with git's own message instead of waiting; use a credential helper, or an SSH key in the agent. Git and the `ssh` it starts also run without the terminal SSIX may have been started from, so an SSH key passphrase or a host key question fails at once there too. Any git command still running after ten minutes (a remote that stopped answering) is stopped, with the programs it started, and the step fails saying so.

Exporting comes after the pull because a pull is refused when it would overwrite a changed snapshot, and exporting first would hit that on every retry.

Sync and Commit commit `.ssix-sync/` and nothing else. Anything else you have staged stays staged and is not pushed by Sync's commit.

Sync only fast-forwards. If the branch and the remote have diverged, for example after a Commit that was not pushed while another machine pushed, it stops and changes nothing. Rebase or merge in the repository, then Sync again. A conflict in `.ssix-sync/` can be resolved either way, because Sync exports over it.

## Hand Edits In The Folder

SSIX never reads `.ssix-sync/` back, so every export writes over the generated files (`data.json`, `README.md`, `.gitattributes`). **Export sanitized snapshot**, **Commit** and **Sync** stop first when that would really lose something: nothing changes, nothing is committed, pulled or pushed, and a dialog lists the files. Confirm runs the same action again with your agreement to those files, and Cancel leaves everything as it was. If the rerun finds a file you were not asked about, it asks again.

| File | At risk? |
|---|---|
| Generated, only ever written by SSIX, even uncommitted or older than the current data | No: SSIX writes it again |
| Clean in `git status`, including a hand edit you committed | No: git still has it |
| Identical to what the export would write | No |
| Generated, with an uncommitted edit | Yes |
| Any other uncommitted file in the folder, on a Sync that pulls | Yes: pulling puts the folder back to its last commit and deletes untracked files there |
| Any other uncommitted file in the folder, otherwise | No: exports leave it alone, and Commit and Sync commit it |

To tell its own output from an edit, each export records a SHA-256 per generated file in the repository's git directory (`git rev-parse --git-path ssix-sync-last-export`), never in the snapshot. Without a record, as right after updating to this version, an uncommitted file that differs from the new export counts as at risk, so you may get one extra question. Changing a file by hand and back to what SSIX wrote is not an edit.

**Refresh diff** never overwrites an at-risk file and never asks. It exports the other files, shows the diff of what is on disk, and names the files it held back under the diff. They stay at risk until you commit them, restore them, or agree to lose them through one of the other actions.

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
- Your own git settings do not change what SSIX sees: the status lists untracked files even with `status.showUntrackedFiles=no`, and the diff is plain text with `a/` and `b/` prefixes whatever `color.ui`, `diff.external`, `diff.noprefix`, `diff.mnemonicPrefix`, `diff.relative` or a textconv driver say.
- On Windows, git runs without opening a console window.

## First Sync And New Branches

The remote may be empty, and the branch may not exist on it yet. The status then counts every local commit as ahead (none when the repository has no commit yet), and Sync creates the branch with its push.

## URL Remotes

A URL has no `refs/remotes/` tracking ref, so Sync keeps its own, `refs/ssix-sync/<branch>`, updated by each fetch and push. The status reads it without going to the network, so it reflects the last Sync: before the first one, the remote branch counts as not existing yet. Sync does not bring the remote's tags into the repository.
