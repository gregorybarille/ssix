use crate::models::{AppData, AppSettings, CredentialKind};
use crate::storage;
use crate::storage::backup::{sha256_hex, MAX_FILE_BYTES};
use crate::storage::backup_diff::{ChangeKind, ItemChange};
use crate::storage::keychain;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::time::{Duration, Instant};
#[cfg(test)]
use ts_rs::TS;

pub(crate) mod askpass;
pub(crate) mod import;

pub(crate) const EXPORT_DIR: &str = ".ssix-sync";
pub(crate) const DATA_FILE: &str = "data.json";
pub(crate) const SUMMARY_FILE: &str = "README.md";
/// Without it, line ending conversion makes git report changes it won't commit.
pub(crate) const ATTRIBUTES_FILE: &str = ".gitattributes";
/// Longest subject of a commit: what hosts and `git log --oneline` show whole.
const SUBJECT_MAX_CHARS: usize = 72;
/// SHA-256 of what SSIX last wrote, per generated file, kept in the git directory.
pub(crate) const LAST_EXPORT_RECORD: &str = "ssix-sync-last-export";

#[derive(Debug, Serialize)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
pub struct GitSyncStatus {
    pub configured: bool,
    #[cfg_attr(test, ts(optional = nullable))]
    pub repo_path: Option<String>,
    #[cfg_attr(test, ts(optional = nullable))]
    pub branch: Option<String>,
    /// `None` when the repository has no remote: Sync then commits here only.
    #[cfg_attr(test, ts(optional = nullable))]
    pub remote: Option<String>,
    pub has_local_changes: bool,
    pub has_remote_changes: bool,
    pub ahead: u32,
    pub behind: u32,
    /// Changes pulled from the repository and not brought into SSIX yet.
    pub incoming: usize,
}

/// What a git command printed, once it succeeded.
#[derive(Debug)]
pub(crate) struct GitOutput {
    pub stdout: String,
}

#[derive(Debug, Default, Serialize)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
pub struct GitSyncRunResult {
    /// What was done, in words: empty when everything was up to date.
    pub steps: Vec<String>,
    /// Set when the action stopped for the user's answer: the files under
    /// `.ssix-sync/` whose edits it would lose. Nothing was changed.
    pub at_risk: Vec<String>,
    /// Pulled changes that wait for the user. An action that exports has
    /// stopped before it: its export would write over them.
    pub incoming: usize,
}

#[derive(Debug, Deserialize)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
pub struct GitSyncRunInput {
    /// The files the user agreed to lose edits in. Anything else at risk asks again.
    pub agreed: Vec<String>,
}

/// The repository, remote and branch typed in Settings, checked before they are
/// used: what is missing, so the panel can offer to create it.
#[derive(Debug, Deserialize)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
pub struct GitSyncRepoInput {
    pub repo_path: String,
    pub remote: String,
    /// Empty for the current branch.
    #[cfg_attr(test, ts(optional))]
    pub branch: Option<String>,
    /// Ask the remote whether it has the branch (`ls-remote`). Not on every
    /// opening of Settings: an SSH remote may want a key touched or approved.
    #[cfg_attr(test, ts(as = "Option<bool>", optional))]
    #[serde(default)]
    pub ask_remote: bool,
}

#[derive(Debug, Default, PartialEq, Serialize)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
pub struct GitSyncRepoCheck {
    /// The folder exists.
    pub path_exists: bool,
    /// The folder is a git checkout.
    pub is_repo: bool,
    /// The remote is a name this repository has no remote for. A URL or a path
    /// never is: only reaching it tells.
    pub remote_unknown: bool,
    /// The branch Sync uses: the override, else the current one (none on a
    /// detached HEAD or before the repository is created).
    #[cfg_attr(test, ts(optional = nullable))]
    pub branch: Option<String>,
    /// Whether the remote has that branch; `None` when it was not asked (no
    /// branch, unknown remote) or did not answer.
    #[cfg_attr(test, ts(optional = nullable))]
    pub branch_on_remote: Option<bool>,
    /// Why the remote did not answer: git's message, the command in it without
    /// a URL's credentials.
    #[cfg_attr(test, ts(optional = nullable))]
    pub remote_error: Option<String>,
    /// HEAD has a commit, so the branch can be created on the remote now.
    /// Before the first commit the first Sync creates it.
    pub has_commit: bool,
    /// The remote as the panel may show it: a URL's credentials left out.
    pub remote_shown: String,
}

/// How long the check waits for the remote. It runs while Settings is open, so
/// it gives up long before Sync would (`GIT_DEADLINE`).
pub(crate) const CHECK_DEADLINE: Duration = Duration::from_secs(20);

/// Reject a remote git could read as an option. A remote may be a name
/// (`origin`), a URL (`git@host:me/cfg.git`, `https://...`) or a local path
/// (which may contain spaces: it is passed as one argv element, never
/// through a shell), so only the option-injection shape and control
/// characters are refused.
pub(crate) fn validate_git_remote(value: &str) -> Result<(), String> {
    let v = value.trim();
    if v.is_empty() {
        return Err("Git remote is required.".to_string());
    }
    if v.starts_with('-') {
        return Err("Git remote must not start with '-'.".to_string());
    }
    if v.chars().any(char::is_control) {
        return Err("Git remote must not contain control characters.".to_string());
    }
    Ok(())
}

/// Reject a branch that is not a valid ref component or that git could
/// read as an option.
pub(crate) fn validate_git_branch(value: &str) -> Result<(), String> {
    let v = value.trim();
    if v.is_empty() {
        return Err("Git branch is required.".to_string());
    }
    if v.starts_with('-') {
        return Err("Git branch must not start with '-'.".to_string());
    }
    if v.contains("..") || v.ends_with(".lock") || v.ends_with('/') || v.ends_with('.') {
        return Err("Git branch is not a valid git ref name.".to_string());
    }
    if v.chars().any(|c| {
        c.is_control() || c.is_whitespace() || matches!(c, '~' | '^' | ':' | '?' | '*' | '[' | '\\')
    }) {
        return Err("Git branch contains characters git does not allow.".to_string());
    }
    Ok(())
}

pub(crate) fn configured_remote(settings: &AppSettings) -> Result<String, String> {
    let remote = settings.git_sync_remote.trim();
    validate_git_remote(remote)?;
    Ok(remote.to_string())
}

pub(crate) fn git_sync_status_sync() -> Result<GitSyncStatus, String> {
    let data = storage::load_data()?;
    let Some(repo_path) = configured_repo_path(&data.settings) else {
        return Ok(GitSyncStatus {
            configured: false,
            repo_path: None,
            branch: None,
            remote: None,
            has_local_changes: false,
            has_remote_changes: false,
            ahead: 0,
            behind: 0,
            incoming: 0,
        });
    };

    ensure_repo_exists(&repo_path)?;
    status_in(&repo_path, &data)
}

pub(crate) fn status_in(repo_path: &Path, data: &AppData) -> Result<GitSyncStatus, String> {
    let settings = &data.settings;
    let branch = sync_branch(repo_path, settings)?;
    let remote = configured_remote(settings)?;
    let has_local_changes = !snapshot_status(repo_path)?.stdout.trim().is_empty()
        || !unexported_files(repo_path, data).is_empty();
    let local_only = has_no_remote(repo_path, &remote)?;
    let (ahead, behind) = if local_only {
        (0, 0)
    } else {
        ahead_behind(repo_path, &remote, branch.as_deref())?
    };

    Ok(GitSyncStatus {
        configured: true,
        repo_path: Some(repo_path.display().to_string()),
        branch,
        remote: (!local_only).then(|| without_url_credentials(&remote)),
        has_local_changes,
        has_remote_changes: behind > 0,
        ahead,
        behind,
        // Why it could not be read is said by the action that needs it.
        incoming: import::waiting(repo_path, data).unwrap_or_default(),
    })
}

/// The generated files whose content on disk differs from what an export would
/// write now, without writing anything: the status must not touch the folder.
/// A file not exported yet counts. A hand edit SSIX recorded it did not write is
/// left out: git status lists it, and the config did not change. When the
/// snapshot cannot be built (secrets locked behind the master password) the list
/// is empty and the status still answers: the export says why when it runs. Not
/// logged, as the status is asked after every change.
pub(crate) fn unexported_files(repo_path: &Path, data: &AppData) -> Vec<String> {
    let Ok(files) = export_files(repo_path, data) else {
        return Vec::new();
    };
    let last_export = read_last_export(repo_path);
    files
        .into_iter()
        .filter(|(path, next)| match read_generated(&repo_path.join(path)) {
            Ok(Some(current)) => {
                let hand_edited = last_export
                    .get(path)
                    .is_some_and(|written| *written != sha256_hex(&current));
                current != next.as_bytes() && !hand_edited
            }
            Ok(None) | Err(_) => true,
        })
        .map(|(path, _)| path)
        .collect()
}

/// A file of the working tree's snapshot folder, which another clone may have
/// pushed as anything: `None` for what is no regular file (a link, a FIFO that
/// would never answer, a device) or past the size of a backup's file. Such a
/// file counts as changed and at risk, never as read.
pub(crate) fn read_generated(path: &Path) -> std::io::Result<Option<Vec<u8>>> {
    let meta = fs::symlink_metadata(path)?;
    if !meta.is_file() || meta.len() > MAX_FILE_BYTES {
        return Ok(None);
    }
    let mut bytes = Vec::new();
    fs::File::open(path)?
        .take(MAX_FILE_BYTES + 1)
        .read_to_end(&mut bytes)?;
    Ok((bytes.len() as u64 <= MAX_FILE_BYTES).then_some(bytes))
}

/// A committed file's bytes, `spec` as `commit:path`; `None` when missing or
/// past the size of a backup's file, which no snapshot of ours reaches.
pub(crate) fn committed_blob(repo_path: &Path, spec: &str) -> Option<String> {
    let size: u64 = git(repo_path, &["cat-file", "-s", spec])
        .ok()?
        .stdout
        .trim()
        .parse()
        .ok()?;
    if size > MAX_FILE_BYTES {
        return None;
    }
    // `cat-file blob`: the bytes as committed, whatever a textconv driver says.
    git(repo_path, &["cat-file", "blob", spec])
        .ok()
        .map(|blob| blob.stdout)
}

pub(crate) fn repo_input(
    input: &GitSyncRepoInput,
) -> Result<(PathBuf, String, Option<String>), String> {
    let path = input.repo_path.trim();
    if path.is_empty() {
        return Err("Repository path is required.".to_string());
    }
    // `~/cfg` or `cfg` would be a folder under wherever the app was started,
    // not the one meant: nothing is checked or created there.
    if !Path::new(path).is_absolute() {
        return Err(format!(
            "Type the full path of the repository, from the root of the disk: {path} is not one."
        ));
    }
    let remote = input.remote.trim();
    validate_git_remote(remote)?;
    let branch = input
        .branch
        .as_deref()
        .map(str::trim)
        .filter(|branch| !branch.is_empty());
    if let Some(branch) = branch {
        validate_git_branch(branch)?;
    }
    Ok((
        PathBuf::from(path),
        remote.to_string(),
        branch.map(str::to_string),
    ))
}

/// Reads only: with `ask_remote`, asks the remote for the branch (`ls-remote`).
pub(crate) fn check_repo(
    path: &Path,
    remote: &str,
    branch: Option<&str>,
    ask_remote: bool,
) -> Result<GitSyncRepoCheck, String> {
    if path.exists() && !path.is_dir() {
        return Err(format!("{} is a file, not a folder", path.display()));
    }
    let mut check = GitSyncRepoCheck {
        path_exists: path.is_dir(),
        remote_shown: without_url_credentials(remote),
        ..GitSyncRepoCheck::default()
    };
    check.is_repo = check.path_exists && ensure_repo_exists(path).is_ok();
    if !check.is_repo {
        check.branch = branch.map(str::to_string);
        return Ok(check);
    }
    check.branch = match branch {
        Some(branch) => Some(branch.to_string()),
        None => current_branch(path)?,
    };
    check.has_commit = ref_exists(path, "HEAD");
    // A name git does not know is not a URL either: it is a remote not added yet.
    check.remote_unknown = !is_named_remote(path, remote)? && !looks_like_url_or_path(remote);
    if check.remote_unknown || !ask_remote {
        return Ok(check);
    }
    if let Some(branch) = check.branch.as_deref() {
        let wanted = format!("refs/heads/{}", branch);
        match git_within(
            path,
            &["ls-remote", "--heads", remote, &wanted],
            CHECK_DEADLINE,
        ) {
            Ok(found) => check.branch_on_remote = Some(!found.stdout.trim().is_empty()),
            // The command in the message is already without credentials.
            Err(e) => check.remote_error = Some(e),
        }
    }
    Ok(check)
}

/// A remote setting that names a place rather than a configured remote:
/// `scheme://`, scp-like `user@host:path`, or a filesystem path.
pub(crate) fn looks_like_url_or_path(remote: &str) -> bool {
    remote.contains(':')
        || remote.contains('/')
        || remote.contains('\\')
        || remote.starts_with('.')
        || remote.starts_with('~')
}

pub(crate) fn create_repo(path: &Path, branch: Option<&str>) -> Result<(), String> {
    if ensure_repo_exists(path).is_ok() {
        return Err(format!("{} is already a git repository", path.display()));
    }
    fs::create_dir_all(path).map_err(|e| format!("Could not create {}: {}", path.display(), e))?;
    let initial = branch.map(|branch| format!("--initial-branch={}", branch));
    let mut args = vec!["init", "-q"];
    if let Some(initial) = initial.as_deref() {
        args.push(initial);
    }
    git(path, &args)?;
    Ok(())
}

pub(crate) fn create_branch(path: &Path, remote: &str, branch: &str) -> Result<(), String> {
    if !ref_exists(path, "HEAD") {
        return Err(
            "The repository has no commit yet: the first Sync creates the branch.".to_string(),
        );
    }
    let refspec = format!("HEAD:refs/heads/{}", branch);
    // As Sync pushes: the repository's pre-push hooks run.
    git(path, &["push", remote, &refspec])?;
    // As Sync after a push: a URL has no remote-tracking ref of its own.
    if !is_named_remote(path, remote)? {
        git(path, &["update-ref", &url_tracking_ref(branch), "HEAD"])?;
    }
    Ok(())
}

/// One commit of the sync repository that touched the snapshot.
#[derive(Debug, PartialEq, Serialize)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
pub struct GitSyncCommit {
    pub hash: String,
    pub subject: String,
    pub author: String,
    /// ISO 8601, as git prints `%aI`.
    pub date: String,
    /// The first snapshot has nothing before it to go back to.
    pub first: bool,
}

pub(crate) fn changes_in(repo_path: &Path, data: &AppData) -> Result<Vec<ItemChange>, String> {
    // Before the first commit, or one without the snapshot: every item is new.
    let committed = match import::own_base(repo_path, data) {
        Some(own) => Some(own),
        None => import::snapshot_at(repo_path, "HEAD"),
    };
    let committed = committed
        .map(|text| import::parse(&text).map(|(data, _)| data))
        .transpose()?;
    item_changes(committed.as_ref(), &sanitize_app_data(data)?)
}

/// What `commit` changed in the snapshot.
pub(crate) fn commit_changes_in(repo_path: &Path, commit: &str) -> Result<Vec<ItemChange>, String> {
    let after = import::snapshot_of(repo_path, commit)?;
    let before = import::snapshot_at(repo_path, &format!("{commit}^"))
        .map(|text| import::parse(&text).map(|(data, _)| data))
        .transpose()?;
    item_changes(before.as_ref(), &after)
}

/// Item by item, from one snapshot to the next; with no `before`, everything is new.
fn item_changes(before: Option<&AppData>, after: &AppData) -> Result<Vec<ItemChange>, String> {
    let value = |data: &AppData| -> Result<serde_json::Value, String> {
        let mut data = data.clone();
        // Snapshots made by older builds hold them.
        forget_this_computer(&mut data.settings);
        Ok(with_secret_markers(
            serde_json::to_value(&data).map_err(|e| e.to_string())?,
        ))
    };
    let now = value(after)?;
    let before_value = match before {
        Some(before) => value(before)?,
        None => empty_like(&now),
    };
    let (no_secrets, no_hosts) = (HashMap::new(), "");
    let mut items = crate::storage::backup_diff::diff(&crate::storage::backup_diff::Sides {
        data: (&before_value, &now),
        secrets: (&no_secrets, &no_secrets),
        known_hosts: (no_hosts, no_hosts),
    })
    .items;
    for item in items.iter_mut().filter(|item| item.list == "credentials") {
        let login = [Some(after), before]
            .into_iter()
            .flatten()
            .find_map(|data| {
                let credential = data.credentials.iter().find(|c| c.name == item.name)?;
                import::private_login_of(data, &credential.id)
            });
        if let Some(user) = login {
            item.name = format!("Login of {user}");
        }
    }
    Ok(items)
}

/// The message is an argument of git: Windows takes a command line of 32,767
/// characters at most, Linux one argument of 128 KiB.
const BODY_MAX_BYTES: usize = 10_000;

/// `sync: add web-01, web-02, remove old-db`, and the list under it.
pub(crate) fn commit_message(changes: &[ItemChange]) -> String {
    const VERBS: [(ChangeKind, &str); 3] = [
        (ChangeKind::Added, "add"),
        (ChangeKind::Changed, "change"),
        (ChangeKind::Removed, "remove"),
    ];
    let one_line = |name: &str| name.split_whitespace().collect::<Vec<_>>().join(" ");
    let named: Vec<(&str, String, &ItemChange)> = VERBS
        .iter()
        .flat_map(|(kind, verb)| {
            changes
                .iter()
                .filter(move |item| item.change == *kind)
                .map(move |item| (*verb, one_line(&item.name), item))
        })
        .collect();
    // Only the order of the items, or a generated file that was missing.
    if named.is_empty() {
        return "sync: update the snapshot".to_string();
    }
    let mut subject = "sync:".to_string();
    let mut last_verb = "";
    for (index, (verb, name, _)) in named.iter().enumerate() {
        let comma = if index > 0 { "," } else { "" };
        let part = if *verb == last_verb {
            format!("{comma} {name}")
        } else {
            format!("{comma} {verb} {name}")
        };
        let left = named.len() - index - 1;
        let more = |left: usize| format!(" and {left} more");
        let room = if left > 0 {
            more(left).chars().count()
        } else {
            0
        };
        // The first is always named, cut if it has to be.
        if index > 0 && subject.chars().count() + part.chars().count() + room > SUBJECT_MAX_CHARS {
            subject.push_str(&more(left + 1));
            break;
        }
        subject.push_str(&part);
        last_verb = verb;
    }
    if subject.chars().count() > SUBJECT_MAX_CHARS {
        subject = subject.chars().take(SUBJECT_MAX_CHARS - 1).collect();
        subject.push('…');
    }
    let body: Vec<String> = named
        .iter()
        .map(|(verb, name, item)| {
            let fields: Vec<&str> = item.fields.iter().map(|f| f.field.as_str()).collect();
            let fields = if fields.is_empty() || *verb != "change" {
                String::new()
            } else {
                format!(" ({})", fields.join(", "))
            };
            match item.list.as_str() {
                "settings" => format!("- {verb} settings{fields}"),
                list => format!("- {verb} {} {name}{fields}", list.trim_end_matches('s')),
            }
        })
        .collect();
    let mut size = 0;
    let shown = body
        .iter()
        .take_while(|line| {
            size += line.len() + 1;
            size <= BODY_MAX_BYTES
        })
        .count();
    let mut list = body[..shown].join("\n");
    if shown < body.len() {
        list.push_str(&format!("\n- and {} more", body.len() - shown));
    }
    format!("{subject}\n\n{list}")
}

/// The snapshot's redacted markers as fields the diff keeps: it drops a
/// credential's secret fields, so a passphrase added or removed would not show.
pub(crate) fn with_secret_markers(mut snapshot: serde_json::Value) -> serde_json::Value {
    let rows = snapshot
        .get_mut("credentials")
        .and_then(serde_json::Value::as_array_mut)
        .into_iter()
        .flatten()
        .filter_map(serde_json::Value::as_object_mut);
    for row in rows {
        if row.get("passphrase").and_then(serde_json::Value::as_str) == Some(keychain::REDACTED) {
            row.insert("has_passphrase".into(), serde_json::Value::Bool(true));
        }
    }
    snapshot
}

/// `snapshot` with every list empty and every object without fields.
pub(crate) fn empty_like(snapshot: &serde_json::Value) -> serde_json::Value {
    let fields = snapshot
        .as_object()
        .into_iter()
        .flatten()
        .filter_map(|(key, value)| match value {
            serde_json::Value::Array(_) => {
                Some((key.clone(), serde_json::Value::Array(Vec::new())))
            }
            serde_json::Value::Object(_) => Some((
                key.clone(),
                serde_json::Value::Object(serde_json::Map::new()),
            )),
            _ => None,
        })
        .collect();
    serde_json::Value::Object(fields)
}

pub(crate) fn history_in(repo_path: &Path, limit: usize) -> Result<Vec<GitSyncCommit>, String> {
    if !ref_exists(repo_path, "HEAD") {
        return Ok(Vec::new());
    }
    let path = format!("{EXPORT_DIR}/{DATA_FILE}");
    // Both sides of a merge, and not the merge, which only joins them.
    let log = |extra: &[&str]| {
        let args = [
            &[
                "log",
                "--no-show-signature",
                "--full-history",
                "--no-merges",
            ],
            extra,
            &["--", &path],
        ]
        .concat();
        git(repo_path, &args)
    };
    let firsts = log(&["--diff-filter=A", "--no-renames", "--format=%H"])?.stdout;
    let log = log(&[&format!("-n{limit}"), "--format=%H%x1f%s%x1f%an%x1f%aI%x1e"])?;
    Ok(log
        .stdout
        .split('\u{1e}')
        .filter_map(|record| {
            let mut parts = record.trim().split('\u{1f}');
            let hash = parts.next().filter(|hash| !hash.is_empty())?.to_string();
            Some(GitSyncCommit {
                first: firsts.lines().any(|first| first == hash),
                hash,
                subject: parts.next()?.to_string(),
                author: parts.next()?.to_string(),
                date: parts.next()?.to_string(),
            })
        })
        .collect())
}

pub(crate) fn git_sync_run_sync(input: GitSyncRunInput) -> Result<GitSyncRunResult, String> {
    let (data, repo_path) = require_configured_repo()?;
    sync_in(&repo_path, &data, &input.agreed)
}

/// The pull of a Sync, alone: nothing is exported, committed or pushed, and the
/// app's own data stays as it is: what came in waits for the user (`import`).
pub(crate) fn git_sync_pull_sync() -> Result<GitSyncRunResult, String> {
    let (data, repo_path) = require_configured_repo()?;
    let remote = configured_remote(&data.settings)?;
    let branch = branch_name(&repo_path, &data.settings)?;
    pull_only(&repo_path, &data, &remote, &branch)
}

fn pull_only(
    repo_path: &Path,
    data: &AppData,
    remote: &str,
    branch: &str,
) -> Result<GitSyncRunResult, String> {
    if has_no_remote(repo_path, remote)? {
        return Ok(GitSyncRunResult::default());
    }
    let mut result = pull_in(repo_path, data, (remote, branch), &[], false)?;
    // A hand edit is in the way of an export too, which a pull does not do.
    if result.incoming == 0 && ahead_behind(repo_path, remote, Some(branch))?.1 == 0 {
        result.at_risk.clear();
        result.incoming = import::settle(repo_path, data)?;
    }
    Ok(result)
}

/// No remote at all, and the setting names one: there is nowhere to send to.
/// A repository with other remotes has a wrong name in Settings instead.
fn has_no_remote(repo_path: &Path, remote: &str) -> Result<bool, String> {
    Ok(!looks_like_url_or_path(remote) && git(repo_path, &["remote"])?.stdout.trim().is_empty())
}

/// `1 commit`, `3 commits`.
fn commits(count: u32) -> String {
    format!("{count} commit{}", if count == 1 { "" } else { "s" })
}

/// Fetch, then bring the branch up to the remote's. Stops, changing nothing,
/// when an uncommitted file would be lost (`at_risk`). When both sides have
/// commits the other lacks, they are combined if `combine` says so.
pub(crate) fn pull_in(
    repo_path: &Path,
    data: &AppData,
    (remote, branch): (&str, &str),
    agreed: &[String],
    combine: bool,
) -> Result<GitSyncRunResult, String> {
    let files = export_files(repo_path, data)?;
    let mut result = GitSyncRunResult::default();
    fetch_remote(repo_path, remote, branch)?;
    // What the screen shows of the remote: a URL's token stays out of it.
    let shown = without_url_credentials(remote);

    let (ahead, behind) = ahead_behind(repo_path, remote, Some(branch))?;
    let diverged = ahead > 0 && behind > 0;
    if diverged && !combine {
        return Err(format!(
            "both this computer and {shown} have new commits. Sync combines them"
        ));
    }
    // Before anything is put back: the merge may hold another computer's snapshot.
    if behind > 0 && ref_exists(repo_path, "MERGE_HEAD") {
        return Err(
            "A merge is already under way in the sync repository. Finish or abort it there, \
             then Sync again."
                .to_string(),
        );
    }
    if diverged {
        // Combining takes the remote's snapshot and keeps what differs here as
        // this computer's change, so the one committed here must be in SSIX.
        result.incoming = import::settle(repo_path, data)?;
        if result.incoming > 0 {
            return Ok(result);
        }
    }
    result.at_risk = needing_agreement(files_at_risk(repo_path, &files, behind > 0)?, agreed);
    if behind == 0 || !result.at_risk.is_empty() {
        return Ok(result);
    }
    discard_snapshot(repo_path)?;
    if diverged {
        combine_branches(repo_path, remote, branch)?;
        result.steps.push(format!(
            "Combined {} from {shown}/{branch} with yours",
            commits(behind)
        ));
    } else {
        git(repo_path, &["pull", "--ff-only", remote, branch])?;
        result
            .steps
            .push(format!("Pulled {} from {shown}/{branch}", commits(behind)));
    }
    Ok(result)
}

/// Joins the two histories with a merge commit that holds the remote's snapshot,
/// from where they parted: what differs here then counts as changed here, item
/// by item, and the next export writes it. Other files are git's to merge; a
/// conflict in one leaves everything as it was.
fn combine_branches(repo_path: &Path, remote: &str, branch: &str) -> Result<(), String> {
    let theirs = remote_ref(repo_path, remote, branch)?;
    let fork = git(repo_path, &["merge-base", "HEAD", &theirs])
        .ok()
        .map(|found| found.stdout.trim().to_string());
    let folder = |rev: &str| {
        let path = format!("{rev}:{EXPORT_DIR}");
        git(repo_path, &["rev-parse", "--verify", "--quiet", &path])
            .ok()
            .map(|found| found.stdout)
    };
    // The remote's commits did not touch the snapshot: the one here stays.
    let only_here = fork
        .as_deref()
        .is_some_and(|fork| folder(fork) == folder(&theirs));
    let from = if only_here { "HEAD" } else { &theirs };
    if !only_here {
        // Before the merge: without it, this computer's changes would read as
        // undone by the other one.
        import::record_fork(repo_path, fork.as_deref())?;
    }
    let combined = merge_taking(repo_path, &theirs, from, fork.is_none());
    if combined.is_err() {
        // Only what this merge did: none was under way before it.
        if ref_exists(repo_path, "MERGE_HEAD") {
            git(repo_path, &["merge", "--abort"])?;
        }
        import::record_head(repo_path);
    }
    combined
}

/// Merges `theirs`, its snapshot folder taken whole from the revision `from`.
fn merge_taking(repo_path: &Path, theirs: &str, from: &str, unrelated: bool) -> Result<(), String> {
    let mut merge = vec!["merge", "-q", "--no-ff", "--no-commit"];
    if unrelated {
        merge.push("--allow-unrelated-histories");
    }
    merge.push(theirs);
    if let Err(e) = git(repo_path, &merge) {
        let unmerged = git(
            repo_path,
            &[
                "diff",
                "--name-only",
                "--diff-filter=U",
                "--no-relative",
                "-z",
            ],
        )?
        .stdout;
        let mut files = unmerged
            .split('\0')
            .filter(|file| !file.is_empty())
            .peekable();
        // It did not start, over changes in the repository that are not committed.
        if files.peek().is_none() {
            return Err(e);
        }
        let folder = format!("{EXPORT_DIR}/");
        let others: Vec<&str> = files
            .filter(|file| *file != EXPORT_DIR && !file.starts_with(&folder))
            .collect();
        if !others.is_empty() {
            return Err(format!(
                "Both computers changed {} in the sync repository, which SSIX does not write. \
                 Merge the two versions there with git, then Sync again. Nothing was changed.",
                others.join(", ")
            ));
        }
    }
    git(
        repo_path,
        &["rm", "-rfq", "--ignore-unmatch", "--", EXPORT_DIR],
    )?;
    if ref_exists(repo_path, &format!("{from}:{EXPORT_DIR}")) {
        git(repo_path, &["checkout", "-q", from, "--", EXPORT_DIR])?;
    }
    let message = "sync: combine the changes of two computers";
    git(repo_path, &["commit", "-q", "-m", message])?;
    Ok(())
}

pub(crate) fn sync_in(
    repo_path: &Path,
    data: &AppData,
    agreed: &[String],
) -> Result<GitSyncRunResult, String> {
    let remote = configured_remote(&data.settings)?;
    let branch = branch_name(repo_path, &data.settings)?;
    let local_only = has_no_remote(repo_path, &remote)?;
    let mut result = if local_only {
        let files = export_files(repo_path, data)?;
        GitSyncRunResult {
            at_risk: needing_agreement(files_at_risk(repo_path, &files, false)?, agreed),
            ..GitSyncRunResult::default()
        }
    } else {
        pull_in(repo_path, data, (&remote, &branch), agreed, true)?
    };
    if !result.at_risk.is_empty() || result.incoming > 0 {
        return Ok(result);
    }
    result.incoming = import::settle(repo_path, data)?;
    if result.incoming > 0 {
        return Ok(result);
    }
    let steps = &mut result.steps;

    // Read before the export, which the commit holds.
    let message = commit_message(&changes_in(repo_path, data)?);
    // Read after the pull, which brings in another last commit.
    export_snapshot(repo_path, &export_files(repo_path, data)?, &[])?;
    if !snapshot_status(repo_path)?.stdout.trim().is_empty() {
        git(repo_path, &["add", "--", EXPORT_DIR])?;
        commit_snapshot(repo_path, &message)?;
        let subject = message.lines().next().unwrap_or_default();
        steps.push(format!("Committed \"{subject}\""));
    }
    if local_only {
        if !steps.is_empty() {
            steps.push("The repository has no remote: nothing was sent".to_string());
        }
        return Ok(result);
    }

    let (ahead, _) = ahead_behind(repo_path, &remote, Some(&branch))?;
    if ahead > 0 {
        // A full refname: a detached HEAD cannot create a branch from a short one.
        let target = format!("HEAD:refs/heads/{}", branch);
        git(repo_path, &["push", &remote, &target])?;
        if !is_named_remote(repo_path, &remote)? {
            git(
                repo_path,
                &["update-ref", &url_tracking_ref(&branch), "HEAD"],
            )?;
        }
        let shown = without_url_credentials(&remote);
        steps.push(format!("Pushed {} to {shown}/{branch}", commits(ahead)));
    }
    Ok(result)
}

/// The pathspec keeps whatever else the user has staged out of the commit.
pub(crate) fn commit_snapshot(repo_path: &Path, message: &str) -> Result<GitOutput, String> {
    let commit = git(repo_path, &["commit", "-m", message, "--", EXPORT_DIR])?;
    import::record_head(repo_path);
    Ok(commit)
}

/// The one decision on what would really be lost under `.ssix-sync/`, for every
/// path that writes there. `files` is what the export would write; `discarding`
/// means [`discard_snapshot`] runs too, which also takes everything else there.
///
/// Git status decides what is uncommitted, so line ending conversion cannot make
/// a clean file look changed. Without `--untracked-files=all` an untracked folder
/// is one entry, and `status.showUntrackedFiles=no` would hide what `clean` then
/// deletes. `-z` keeps paths unquoted, `--no-renames` keeps each entry one path.
/// `--ignored` because an export overwrites a generated file git ignores as well.
pub(crate) fn files_at_risk(
    repo_path: &Path,
    files: &[(String, String)],
    discarding: bool,
) -> Result<Vec<String>, String> {
    let status = git(
        repo_path,
        &[
            "status",
            "--porcelain",
            "-z",
            "--no-renames",
            "--untracked-files=all",
            "--ignored",
            "--",
            EXPORT_DIR,
        ],
    )?;
    let last_export = read_last_export(repo_path);
    let at_risk = status
        .stdout
        .split('\0')
        .filter_map(|entry| Some((entry.get(..2)?, entry.get(3..)?)))
        .filter(|(state, path)| {
            match files.iter().find(|(file, _)| file.as_str() == *path) {
                Some((_, next)) => match read_generated(&repo_path.join(path)) {
                    Ok(Some(current)) => {
                        current != next.as_bytes()
                            && last_export.get(*path) != Some(&sha256_hex(&current))
                    }
                    // No regular file, or too big to compare: assume something is lost.
                    Ok(None) => true,
                    // Already gone, so nothing is left to lose. Unreadable: assume there is.
                    Err(e) => e.kind() != std::io::ErrorKind::NotFound,
                },
                // A deletion the discard undoes loses nothing, and `clean` keeps ignored files.
                None => discarding && !matches!(*state, " D" | "D " | "!!"),
            }
        })
        .map(|(_, path)| path.to_string())
        .collect();
    Ok(at_risk)
}

/// The whole list when anything on it was not agreed to, so the user answers
/// for all of it again; nothing when the action may go ahead.
pub(crate) fn needing_agreement(at_risk: Vec<String>, agreed: &[String]) -> Vec<String> {
    if at_risk.iter().all(|file| agreed.contains(file)) {
        Vec::new()
    } else {
        at_risk
    }
}

pub(crate) fn last_export_path(repo_path: &Path) -> Result<PathBuf, String> {
    let output = git(repo_path, &["rev-parse", "--git-path", LAST_EXPORT_RECORD])?;
    Ok(repo_path.join(output.stdout.trim_end()))
}

/// A missing or unreadable record is an empty one: uncommitted files then count
/// as hand edits, and one extra question is better than a silent loss.
pub(crate) fn read_last_export(repo_path: &Path) -> HashMap<String, String> {
    last_export_path(repo_path)
        .ok()
        .and_then(|path| read_generated(&path).ok().flatten())
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .unwrap_or_default()
}

/// `git status` of the snapshot folder. `--untracked-files=all` overrides a
/// `status.showUntrackedFiles=no`, which would hide a first export.
pub(crate) fn snapshot_status(repo_path: &Path) -> Result<GitOutput, String> {
    git(
        repo_path,
        &[
            "status",
            "--porcelain",
            "--untracked-files=all",
            "--",
            EXPORT_DIR,
        ],
    )
}

/// Puts the snapshot back as HEAD has it, so a pull is not refused over it. Sync
/// exports the generated files again, and nothing outside the folder is touched.
/// [`files_at_risk`] has already asked about anything this would really lose.
pub(crate) fn discard_snapshot(repo_path: &Path) -> Result<(), String> {
    git(repo_path, &["reset", "-q", "--", EXPORT_DIR])?;
    // `checkout` fails on a pathspec that matches nothing, as before a first commit.
    if !git(repo_path, &["ls-files", "--", EXPORT_DIR])?
        .stdout
        .is_empty()
    {
        git(repo_path, &["checkout", "-q", "--", EXPORT_DIR])?;
    }
    git(repo_path, &["clean", "-fdq", "--", EXPORT_DIR])?;
    Ok(())
}

pub(crate) fn configured_repo_path(settings: &AppSettings) -> Option<PathBuf> {
    settings
        .git_sync_repo_path
        .as_deref()
        .map(str::trim)
        .filter(|path| !path.is_empty())
        .map(PathBuf::from)
}

/// Shared preamble for the 7 git-sync commands. Each one
/// loaded data, resolved the configured repo path, asserted the repo
/// exists with the same hard-coded message, then proceeded. Concentrating
/// the policy here means a future change (e.g. add a `repo_locked`
/// check, or relax the .git directory test for git worktrees) lands in
/// one place and we can't end up with 6 commands enforcing the new rule
/// and 1 forgotten.
pub(crate) fn require_configured_repo() -> Result<(crate::models::AppData, PathBuf), String> {
    let data = storage::load_current_data()?;
    let repo_path = configured_repo_path(&data.settings)
        .ok_or_else(|| "Configure a git sync repository path in Settings first".to_string())?;
    ensure_repo_exists(&repo_path)?;
    Ok((data, repo_path))
}

pub(crate) fn ensure_repo_exists(repo_path: &Path) -> Result<(), String> {
    if !repo_path.exists() {
        return Err(format!(
            "Git sync repository does not exist: {}",
            repo_path.display()
        ));
    }
    if !repo_path.join(".git").exists() {
        return Err(format!(
            "Directory is not a git repository: {}",
            repo_path.display()
        ));
    }
    Ok(())
}

pub(crate) fn branch_name(repo_path: &Path, settings: &AppSettings) -> Result<String, String> {
    sync_branch(repo_path, settings)?
        .ok_or_else(|| "Could not determine current git branch".to_string())
}

/// The override, else the current branch, which a detached HEAD does not have.
pub(crate) fn sync_branch(
    repo_path: &Path,
    settings: &AppSettings,
) -> Result<Option<String>, String> {
    if let Some(branch) = settings
        .git_sync_branch
        .as_deref()
        .map(str::trim)
        .filter(|branch| !branch.is_empty())
    {
        validate_git_branch(branch)?;
        return Ok(Some(branch.to_string()));
    }
    current_branch(repo_path)
}

pub(crate) fn current_branch(repo_path: &Path) -> Result<Option<String>, String> {
    let result = git(repo_path, &["branch", "--show-current"])?;
    let branch = result.stdout.trim();
    if branch.is_empty() {
        Ok(None)
    } else {
        Ok(Some(branch.to_string()))
    }
}

pub(crate) fn is_named_remote(repo_path: &Path, remote: &str) -> Result<bool, String> {
    let names = git(repo_path, &["remote"])?.stdout;
    Ok(names.lines().any(|name| name == remote))
}

/// A URL has no refs/remotes/ namespace, and FETCH_HEAD would not do: any other
/// fetch in the repo overwrites it, and status reads the ref long after Sync.
pub(crate) fn url_tracking_ref(branch: &str) -> String {
    format!("refs/ssix-sync/{}", branch)
}

pub(crate) fn fetch_remote(
    repo_path: &Path,
    remote: &str,
    branch: &str,
) -> Result<GitOutput, String> {
    if is_named_remote(repo_path, remote)? {
        return git(repo_path, &["fetch", remote]);
    }
    let tracking = url_tracking_ref(branch);
    let remote_branch = format!("refs/heads/{}", branch);
    // Fetching a branch the remote does not have is fatal. Asking first avoids
    // matching git's translated error text.
    let found = git(repo_path, &["ls-remote", remote, &remote_branch])?;
    if found.stdout.trim().is_empty() {
        return git(repo_path, &["update-ref", "-d", &tracking]);
    }
    let refspec = format!("+{}:{}", remote_branch, tracking);
    git(repo_path, &["fetch", "--no-tags", remote, &refspec])
}

pub(crate) fn ref_exists(repo_path: &Path, name: &str) -> bool {
    git(repo_path, &["rev-parse", "--verify", "--quiet", name]).is_ok()
}

pub(crate) fn commit_count(repo_path: &Path, rev: &str) -> Result<u32, String> {
    let result = git(repo_path, &["rev-list", "--count", rev])?;
    Ok(result.stdout.trim().parse().unwrap_or(0))
}

/// Where the last fetch left the remote branch.
fn remote_ref(repo_path: &Path, remote: &str, branch: &str) -> Result<String, String> {
    Ok(if is_named_remote(repo_path, remote)? {
        format!("refs/remotes/{}/{}", remote, branch)
    } else {
        url_tracking_ref(branch)
    })
}

/// Commits on HEAD and on the remote branch that the other lacks. A side that
/// does not exist yet (empty remote, new branch, unborn HEAD) has none.
pub(crate) fn ahead_behind(
    repo_path: &Path,
    remote: &str,
    branch: Option<&str>,
) -> Result<(u32, u32), String> {
    let Some(branch) = branch else {
        return Ok((0, 0));
    };
    let remote_ref = remote_ref(repo_path, remote, branch)?;
    match (
        ref_exists(repo_path, "HEAD"),
        ref_exists(repo_path, &remote_ref),
    ) {
        (false, false) => return Ok((0, 0)),
        (true, false) => return Ok((commit_count(repo_path, "HEAD")?, 0)),
        (false, true) => return Ok((0, commit_count(repo_path, &remote_ref)?)),
        (true, true) => {}
    }
    let result = git(
        repo_path,
        &[
            "rev-list",
            "--left-right",
            "--count",
            &format!("HEAD...{}", remote_ref),
        ],
    )?;
    let mut parts = result.stdout.split_whitespace();
    let ahead = parts.next().and_then(|n| n.parse().ok()).unwrap_or(0);
    let behind = parts.next().and_then(|n| n.parse().ok()).unwrap_or(0);
    Ok((ahead, behind))
}

/// What an export writes now. While the last commit says the same as `data`, that
/// is the commit's own text: another build of SSIX words it otherwise (a setting
/// this one added, at its default), and a commit for that would hold no change of
/// the user's, with each of two computers undoing the other's.
fn export_files(repo_path: &Path, data: &AppData) -> Result<Vec<(String, String)>, String> {
    let mut files = snapshot_files(data)?;
    let Some((committed, _)) =
        import::snapshot_at(repo_path, "HEAD").and_then(|text| import::parse(&text).ok())
    else {
        return Ok(files);
    };
    let value = |data: &AppData| serde_json::to_value(data).map_err(|e| e.to_string());
    if value(&committed)? == value(&sanitize_app_data(data)?)? {
        for (path, content) in &mut files {
            if let Some(blob) = committed_blob(repo_path, &format!("HEAD:{path}")) {
                *content = blob;
            }
        }
    }
    Ok(files)
}

/// The generated files as this build writes them: paths as git prints them, with their content.
pub(crate) fn snapshot_files(data: &AppData) -> Result<Vec<(String, String)>, String> {
    let sanitized = sanitize_app_data(data)?;
    let data_json = serde_json::to_string_pretty(&sanitized).map_err(|e| e.to_string())?;
    Ok([
        (ATTRIBUTES_FILE, "* -text\n".to_string()),
        (DATA_FILE, data_json),
        (SUMMARY_FILE, render_summary(&sanitized)),
    ]
    .map(|(name, content)| (format!("{}/{}", EXPORT_DIR, name), content))
    .into())
}

/// Writes `files` except `keep`, whose record entry stays too: a kept hand edit
/// must keep differing from what SSIX last wrote.
pub(crate) fn export_snapshot(
    repo_path: &Path,
    files: &[(String, String)],
    keep: &[String],
) -> Result<(), String> {
    // A pull can turn the folder into a link, and writing through it would put
    // the snapshot wherever the remote's last commit pointed. A file that is a
    // link is only replaced: `atomic_write` renames over it.
    let is_link = fs::symlink_metadata(repo_path.join(EXPORT_DIR))
        .map(|meta| meta.file_type().is_symlink())
        .unwrap_or(false);
    if is_link {
        return Err(format!(
            "{} in the sync repository is a symbolic link, and SSIX does not write through \
             one. Replace it with a real folder and sync again",
            EXPORT_DIR
        ));
    }
    let mut last_export = read_last_export(repo_path);
    for (path, content) in files.iter().filter(|(path, _)| !keep.contains(path)) {
        // `atomic_write`, so a crash during the export can't leave a
        // half-written file that subsequent git operations would commit as a
        // partial snapshot.
        storage::atomic_write(&repo_path.join(path), content.as_bytes(), None)?;
        last_export.insert(path.clone(), sha256_hex(content.as_bytes()));
    }
    // Losing the record costs one extra question at worst, never the export.
    if let Err(e) = write_last_export(repo_path, &last_export) {
        crate::logs::log_local(
            "warn",
            "git-sync",
            format!("Could not record the export: {e}"),
        );
    }
    Ok(())
}

pub(crate) fn write_last_export(
    repo_path: &Path,
    record: &HashMap<String, String>,
) -> Result<(), String> {
    let json = serde_json::to_vec(record).map_err(|e| e.to_string())?;
    storage::atomic_write(&last_export_path(repo_path)?, &json, None)
}

/// A URL remote can hold a password or token, and the snapshot gets pushed.
pub(crate) fn without_url_credentials(remote: &str) -> String {
    let Some((scheme, rest)) = remote.split_once("://") else {
        return remote.to_string();
    };
    let authority = &rest[..rest.find('/').unwrap_or(rest.len())];
    // `user:pa/ss@host` or `user:2024/ss@host`: a raw `/` in a password cuts
    // the authority short, so everything up to the last `@` goes. A port with
    // an `@` later in the path reads the same; less of the URL is shown then,
    // never a password. An authority that starts with an IPv6 address
    // (`[::1]:8443`) has no user part, so no password.
    let cut_short = authority.contains(':') && !authority.starts_with('[');
    let at = match authority.rfind('@') {
        None if cut_short => rest.rfind('@'),
        found => found,
    };
    match at {
        Some(at) => format!("{scheme}://{}", &rest[at + 1..]),
        None => remote.to_string(),
    }
}

/// About this computer alone, and a remote can hold a token. Left in, two
/// computers would each commit their own after the other's.
fn forget_this_computer(settings: &mut AppSettings) {
    let defaults = AppSettings::default();
    settings.git_sync_repo_path = defaults.git_sync_repo_path;
    settings.git_sync_remote = defaults.git_sync_remote;
    settings.git_sync_branch = defaults.git_sync_branch;
    settings.git_sync_pull_on_start = defaults.git_sync_pull_on_start;
    settings.session_log_dir = defaults.session_log_dir;
}

fn sanitize_app_data(data: &AppData) -> Result<AppData, String> {
    let mut sanitized = data.clone();
    forget_this_computer(&mut sanitized.settings);
    // The file once for all: once per key took minutes for a few hundred.
    let keys: Vec<&str> = data
        .credentials
        .iter()
        .filter(|c| matches!(c.kind, CredentialKind::SshKey { .. }))
        .map(|c| c.id.as_str())
        .collect();
    let secrets = match keys.is_empty() {
        true => HashMap::new(),
        false => keychain::snapshot_for_credentials(&keys)?,
    };
    for cred in &mut sanitized.credentials {
        match &cred.kind {
            CredentialKind::Password { .. } => {
                cred.kind = CredentialKind::Password {
                    password: keychain::REDACTED.to_string(),
                };
            }
            CredentialKind::SshKey {
                private_key_path,
                private_key: _,
                passphrase: _,
            } => {
                cred.kind = CredentialKind::SshKey {
                    private_key_path: private_key_path.clone(),
                    private_key: None,
                    passphrase: secrets
                        .get(&cred.id)
                        .and_then(|found| found.passphrase.as_ref())
                        .map(|_| keychain::REDACTED.to_string()),
                };
            }
            // Nothing secret: the keys live in the agent.
            CredentialKind::Agent { .. } => {}
        }
    }
    Ok(sanitized)
}

fn render_summary(data: &AppData) -> String {
    let mut out = String::new();
    out.push_str(
        "Generated by SSIX. Edit the data in SSIX, not here: an edit that is not committed is overwritten.\n\n",
    );
    out.push_str("# SSIX Sync Snapshot\n\n");
    out.push_str("Sanitized export for git sync. Passwords, passphrases and inline private keys are omitted. Proxy commands, login commands, extra SSH arguments, scripts and snippets are exported as written.\n\n");
    out.push_str(&format!("- Connections: {}\n", data.connections.len()));
    out.push_str(&format!("- Credentials: {}\n", data.credentials.len()));
    out.push_str(&format!("- Scripts: {}\n", data.scripts.len()));
    out.push_str(&format!("- Snippets: {}\n", data.snippets.len()));
    out.push_str(&format!("- Theme: {}\n", data.settings.theme));
    out
}

/// How long one git command may run. A fetch or push of a snapshot takes a few
/// seconds; git itself has no limit, so a server that stops answering would hold
/// Sync until the app quits. Long enough for a first fetch of a large repository
/// on a slow link, or a slow hook: a command stopped while it works has to start over.
const GIT_DEADLINE: Duration = Duration::from_secs(600);

/// How long git gets to remove its lock files once it is told to stop.
#[cfg(unix)]
const GIT_STOP_GRACE: Duration = Duration::from_millis(500);

pub(crate) fn git(repo_path: &Path, args: &[&str]) -> Result<GitOutput, String> {
    git_within(repo_path, args, GIT_DEADLINE)
}

fn git_within(repo_path: &Path, args: &[&str], deadline: Duration) -> Result<GitOutput, String> {
    askpass::in_session(|session| {
        let result = git_once(repo_path, args, deadline, session);
        // A remembered login git turned down is forgotten: once more, asking.
        if result.is_err() && session.forget_refused() {
            return git_once(repo_path, args, deadline, session);
        }
        result
    })
}

fn git_once(
    repo_path: &Path,
    args: &[&str],
    deadline: Duration,
    session: &mut askpass::Session,
) -> Result<GitOutput, String> {
    // For messages: an argument can be a remote URL holding a token.
    let command = || {
        args.iter()
            .map(|arg| without_url_credentials(arg))
            .collect::<Vec<_>>()
            .join(" ")
    };
    // Without it git fails at a question, as it did before SSIX could answer.
    let channel = askpass::Channel::for_git();
    let mut cmd = Command::new("git");
    // Before the command's own: one more credential helper, told of a refused login.
    if let Some(helper) = channel
        .as_ref()
        .and_then(askpass::Channel::credential_helper)
    {
        cmd.arg("-c").arg(helper);
    }
    cmd.args(args)
        .current_dir(repo_path)
        // Nobody is at a terminal: git and ssh ask through `askpass` instead.
        .env("GIT_TERMINAL_PROMPT", "0")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    if let Some(env) = channel.as_ref().and_then(askpass::Channel::env) {
        cmd.envs(env);
    }
    session.start_command(repo_path, args);
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        // A session of its own. It is a group too, so stopping git also stops
        // the ssh or helper it started; and it has no terminal, so when the app
        // was started from one, ssh fails as it does from the desktop instead of
        // stopping at a prompt there (a background group may not read a terminal).
        // SAFETY: between fork and exec only async-signal-safe calls may run,
        // and `setsid` is one.
        unsafe {
            cmd.pre_exec(|| match libc::setsid() {
                -1 => Err(std::io::Error::last_os_error()),
                _ => Ok(()),
            });
        }
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(crate::ssh::proxy::CREATE_NO_WINDOW);
    }
    let mut child = cmd
        .spawn()
        .map_err(|e| format!("Failed to run git {}: {}", command(), e))?;
    // Read while it runs: git blocks on a pipe nobody empties.
    let stdout = read_in_background(child.stdout.take());
    let stderr = read_in_background(child.stderr.take());

    let mut until = Instant::now() + deadline;
    let shown = format!("git {}", command());
    let status = loop {
        if let Some(channel) = &channel {
            // The user's time to answer is not git's.
            until += channel.serve(session, &shown, &mut || {
                matches!(child.try_wait(), Ok(None))
            });
        }
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) if Instant::now() < until => std::thread::sleep(Duration::from_millis(5)),
            Ok(None) => {
                stop_git(&mut child);
                // The readers are left to end by themselves: something git
                // started may still hold the pipes.
                return Err(format!(
                    "git {} did not finish within {} seconds and was stopped. The remote may \
                     not be answering.",
                    command(),
                    deadline.as_secs()
                ));
            }
            Err(e) => {
                stop_git(&mut child);
                return Err(format!("Failed to run git {}: {}", command(), e));
            }
        }
    };
    let text = |reader: std::thread::JoinHandle<Vec<u8>>| {
        String::from_utf8_lossy(&reader.join().unwrap_or_default()).to_string()
    };
    if status.success() {
        session.succeeded();
        return Ok(GitOutput {
            stdout: text(stdout),
        });
    }
    let stderr = text(stderr);
    // curl's words, which git passes on untranslated: the server refused what it was sent.
    if stderr.contains("The requested URL returned error: 403") {
        session.forbidden();
    }
    Err(match session.stop.take() {
        Some(askpass::Stop::Cancelled) => {
            format!("git {} stopped: the login was cancelled.", command())
        }
        Some(askpass::Stop::TimedOut) => format!(
            "git {} stopped: git's question was not answered within {} minutes.",
            command(),
            askpass::ANSWER_TIMEOUT.as_secs() / 60
        ),
        Some(askpass::Stop::NotAsked { prompt, login }) => format!(
            "git {} needs {} (it asks \"{}\"). SSIX asks only during an action you start: \
             run a Sync from the Git Sync view.",
            command(),
            if login { "a login" } else { "an answer" },
            prompt
        ),
        None => format!("git {} failed: {}", command(), stderr.trim()),
    })
}

fn read_in_background(
    pipe: Option<impl Read + Send + 'static>,
) -> std::thread::JoinHandle<Vec<u8>> {
    std::thread::spawn(move || {
        let mut bytes = Vec::new();
        if let Some(mut pipe) = pipe {
            let _ = pipe.read_to_end(&mut bytes);
        }
        bytes
    })
}

/// End a git that ran out of time, with the ssh or helper it started.
fn stop_git(child: &mut Child) {
    #[cfg(unix)]
    {
        let group = -(child.id() as libc::pid_t);
        // SAFETY: `kill` only sends a signal. The group is the child's own
        // (`setsid`), and the child is not reaped before the last
        // signal, so its id cannot have gone to another process.
        unsafe {
            // SIGTERM first: git removes its lock files on it, and a lock left
            // behind would fail every later command in the repository.
            libc::kill(group, libc::SIGTERM);
            std::thread::sleep(GIT_STOP_GRACE);
            libc::kill(group, libc::SIGKILL);
        }
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        // `Child::kill` ends git alone; this ends what it started too.
        let _ = Command::new("taskkill")
            .args(["/T", "/F", "/PID", &child.id().to_string()])
            .creation_flags(crate::ssh::proxy::CREATE_NO_WINDOW)
            .output();
    }
    let _ = child.kill();
    let _ = child.wait();
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use crate::models::{Connection, ConnectionKind, Credential, CredentialKind};

    #[test]
    fn test_sanitize_app_data_redacts_passwords_and_inline_keys() {
        let mut data = AppData::default();
        data.credentials.push(Credential {
            id: "cred-1".into(),
            name: "pw".into(),
            username: "root".into(),
            kind: CredentialKind::Password {
                password: "secret".into(),
            },
            is_private: false,
        });
        data.credentials.push(Credential {
            id: "cred-2".into(),
            name: "key".into(),
            username: "root".into(),
            kind: CredentialKind::SshKey {
                private_key_path: Some("~/.ssh/id_ed25519".into()),
                private_key: Some("INLINE".into()),
                passphrase: Some("secret".into()),
            },
            is_private: false,
        });

        let sanitized = sanitize_app_data(&data).unwrap();
        match &sanitized.credentials[0].kind {
            CredentialKind::Password { password } => assert_eq!(password, "[redacted]"),
            _ => panic!("expected password credential"),
        }
        match &sanitized.credentials[1].kind {
            CredentialKind::SshKey { private_key, .. } => assert!(private_key.is_none()),
            _ => panic!("expected ssh key credential"),
        }
    }

    /// Each key credential read and decrypted the secrets file again: 300 took
    /// two minutes, at every status check.
    #[test]
    fn the_export_reads_the_secrets_once_for_every_key() {
        crate::storage::test_support::with_isolated_data_dir(|| {
            let mut data = AppData::default();
            for i in 0..3 {
                let id = format!("key-{i}");
                data.credentials.push(Credential {
                    id: id.clone(),
                    name: id.clone(),
                    username: "root".into(),
                    kind: CredentialKind::SshKey {
                        private_key_path: Some("~/.ssh/id_ed25519".into()),
                        private_key: None,
                        passphrase: None,
                    },
                    is_private: false,
                });
                let secrets = crate::models::CredentialSecrets {
                    passphrase: (i != 1).then(|| format!("pp-{i}")),
                    ..Default::default()
                };
                keychain::replace_for_credential(&id, &secrets).unwrap();
            }
            let before = keychain::READS.with(|reads| reads.get());
            let sanitized = sanitize_app_data(&data).unwrap();
            assert_eq!(keychain::READS.with(|reads| reads.get()) - before, 1);
            let passphrases: Vec<_> = sanitized
                .credentials
                .iter()
                .map(|c| match &c.kind {
                    CredentialKind::SshKey { passphrase, .. } => passphrase.clone(),
                    _ => panic!("expected a key"),
                })
                .collect();
            let redacted = Some(keychain::REDACTED.to_string());
            assert_eq!(passphrases, [redacted.clone(), None, redacted]);
        });
    }

    #[test]
    fn url_credentials_are_left_out_even_with_a_slash_in_the_password() {
        for (remote, shown) in [
            ("https://user:tok@host/r.git", "https://host/r.git"),
            ("https://user:p@ss@host/r", "https://host/r"),
            ("https://user:pa/ss@host/r", "https://host/r"),
            ("https://me:2024/Secret@host/r.git", "https://host/r.git"),
            // Reads the same as the line above: less of the URL, never a password.
            ("https://host:8443/team@x/r", "https://x/r"),
            ("https://host:8443/r.git", "https://host:8443/r.git"),
            ("https://host/team@x/r.git", "https://host/team@x/r.git"),
            ("https://[::1]/team@x/r", "https://[::1]/team@x/r"),
            ("https://[::1]:8443/r", "https://[::1]:8443/r"),
            ("https://[::1]:8443/team@x/r", "https://[::1]:8443/team@x/r"),
            ("ssh://git@host/r.git", "ssh://host/r.git"),
            ("git@host:r.git", "git@host:r.git"),
            ("origin", "origin"),
        ] {
            assert_eq!(without_url_credentials(remote), shown, "{remote}");
        }
    }

    #[test]
    fn test_the_export_keeps_a_connections_folder() {
        let mut data = AppData::default();
        let mut connection = Connection::new(
            "prod".into(),
            "host".into(),
            22,
            None,
            ConnectionKind::Direct,
        );
        connection.folder = Some("prod/eu".into());
        data.connections.push(connection);
        let sanitized = sanitize_app_data(&data).unwrap();
        assert_eq!(sanitized.connections[0].folder.as_deref(), Some("prod/eu"));
        let exported = serde_json::to_string_pretty(&sanitized).unwrap();
        assert!(exported.contains(r#""folder": "prod/eu""#), "{exported}");
    }

    #[test]
    fn test_render_summary_mentions_counts() {
        let mut data = AppData::default();
        data.connections.push(Connection::new(
            "prod".into(),
            "host".into(),
            22,
            None,
            ConnectionKind::Direct,
        ));
        let summary = render_summary(&data);
        let first_line = summary.lines().next().unwrap();
        assert!(first_line.contains("Generated by SSIX"), "{first_line}");
        assert!(first_line.contains("overwritten"), "{first_line}");
        assert!(summary.contains("Connections: 1"));
        assert!(summary.contains("Snippets: 0"));
    }

    #[test]
    fn test_configured_repo_path_trims_whitespace() {
        let settings = AppSettings {
            git_sync_repo_path: Some(" /tmp/repo ".into()),
            ..AppSettings::default()
        };
        assert_eq!(
            configured_repo_path(&settings),
            Some(PathBuf::from("/tmp/repo"))
        );
    }

    #[test]
    fn validate_git_remote_accepts_names_and_urls() {
        for ok in [
            "origin",
            "upstream",
            "git@github.com:me/cfg.git",
            "https://github.com/me/cfg.git",
            "ssh://git@host:2222/me/cfg.git",
            "/srv/git/cfg.git",
            "/Users/Greg B/sync.git",
        ] {
            assert!(validate_git_remote(ok).is_ok(), "{} should be valid", ok);
        }
    }

    #[test]
    fn validate_git_remote_rejects_options_and_control_characters() {
        for bad in [
            "",
            "   ",
            "-f",
            "--upload-pack=evil",
            "tab\there",
            "nl\nhere",
        ] {
            assert!(
                validate_git_remote(bad).is_err(),
                "{:?} should be rejected",
                bad
            );
        }
    }

    #[test]
    fn validate_git_branch_accepts_ordinary_names() {
        for ok in ["main", "feature/x-1", "release-2.0", "user@host"] {
            assert!(validate_git_branch(ok).is_ok(), "{} should be valid", ok);
        }
    }

    #[test]
    fn validate_git_branch_rejects_options_and_bad_refs() {
        for bad in [
            "",
            "   ",
            "-f",
            "--upload-pack=evil",
            "a b",
            "a..b",
            "x.lock",
            "trailing/",
            "has:colon",
            "star*",
            "tab\there",
        ] {
            assert!(
                validate_git_branch(bad).is_err(),
                "{:?} should be rejected",
                bad
            );
        }
    }

    /// A working repo, a bare remote and a second clone that plays the other
    /// machine, all driven with real git.
    pub(super) struct Fixture {
        pub(super) root: PathBuf,
        pub(super) repo: PathBuf,
        pub(super) remote: PathBuf,
    }

    impl Drop for Fixture {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.root);
        }
    }

    impl Fixture {
        /// `None` (the test then skips) only when git is not installed. The
        /// repo knows the bare remote as `origin` when `add_origin` is true;
        /// otherwise it can only be reached by URL.
        pub(super) fn new(add_origin: bool) -> Option<Self> {
            if Command::new("git").arg("--version").output().is_err() {
                eprintln!("skipping: git is not installed");
                return None;
            }
            let root = std::env::temp_dir().join(format!("ssix-git-sync-{}", uuid::Uuid::new_v4()));
            let (repo, remote) = (root.join("repo"), root.join("remote.git"));
            fs::create_dir_all(&repo).unwrap();
            fs::create_dir_all(&remote).unwrap();
            run(&remote, &["init", "-q", "--bare", "--initial-branch=main"]);
            run(&repo, &["init", "-q", "--initial-branch=main"]);
            configure_identity(&repo);
            if add_origin {
                run(
                    &repo,
                    &["remote", "add", "origin", remote.to_str().unwrap()],
                );
            }
            Some(Self { root, repo, remote })
        }

        fn url(&self) -> String {
            format!("file://{}", self.remote.display())
        }

        /// Push a commit from another clone, which is what a second machine does.
        pub(super) fn remote_commit(&self, branch: &str, path: &str, content: &str) {
            let other = self.root.join(format!("other-{}", uuid::Uuid::new_v4()));
            run(
                &self.root,
                &[
                    "clone",
                    "-q",
                    self.remote.to_str().unwrap(),
                    other.to_str().unwrap(),
                ],
            );
            configure_identity(&other);
            run(&other, &["checkout", "-q", "-B", branch]);
            write(&other, path, content);
            run(&other, &["add", "--", path]);
            run(&other, &["commit", "-q", "-m", "from the other machine"]);
            run(
                &other,
                &["push", "-q", "origin", &format!("HEAD:{}", branch)],
            );
        }

        fn remote_has(&self, branch: &str, path: &str) -> bool {
            git(
                &self.remote,
                &["cat-file", "-e", &format!("refs/heads/{}:{}", branch, path)],
            )
            .is_ok()
        }

        fn remote_subjects(&self, branch: &str) -> String {
            run(&self.remote, &["log", "--format=%s", branch])
        }
    }

    pub(super) fn run(dir: &Path, args: &[&str]) -> String {
        git(dir, args).unwrap().stdout
    }

    fn write(dir: &Path, path: &str, content: &str) {
        let target = dir.join(path);
        fs::create_dir_all(target.parent().unwrap()).unwrap();
        fs::write(target, content).unwrap();
    }

    /// A server that takes the connection and never answers, as a stalled
    /// network looks to git: without a deadline `git()` never came back.
    #[test]
    fn a_git_command_that_never_ends_is_stopped_at_its_deadline() {
        let Some(fixture) = Fixture::new(false) else {
            return;
        };
        let silent = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!(
            "git://127.0.0.1:{}/x.git",
            silent.local_addr().unwrap().port()
        );
        let started = Instant::now();
        let err = git_within(&fixture.repo, &["ls-remote", &url], Duration::from_secs(1))
            .expect_err("it cannot have an answer");
        assert!(err.contains("did not finish within 1 seconds"), "{err}");
        assert!(
            started.elapsed() < Duration::from_secs(20),
            "{:?}",
            started.elapsed()
        );
        // Stopped, not left behind: the repository takes the next command.
        assert_eq!(
            run(&fixture.repo, &["rev-parse", "--is-inside-work-tree"]).trim(),
            "true"
        );
    }

    #[test]
    fn git_is_told_not_to_ask_at_a_terminal() {
        let Some(fixture) = Fixture::new(false) else {
            return;
        };
        let seen = run(
            &fixture.repo,
            &["-c", "alias.prompt=!echo $GIT_TERMINAL_PROMPT", "prompt"],
        );
        assert_eq!(seen.trim(), "0");
    }

    /// Started from a terminal, as `npm run tauri dev` is, git could reach that
    /// terminal, and a read from it in a group of its own stops the process
    /// there until the deadline. Shows only when the tests have a terminal.
    #[cfg(unix)]
    #[test]
    fn git_has_no_terminal_to_wait_at() {
        let Some(fixture) = Fixture::new(false) else {
            return;
        };
        let asked = ["-c", "alias.ask=!head -c1 </dev/tty", "ask"];
        let err = git_within(&fixture.repo, &asked, Duration::from_secs(3))
            .expect_err("there is no terminal to read");
        assert!(!err.contains("did not finish"), "{err}");
    }

    /// More than a pipe holds: git must not block writing it while we wait.
    #[test]
    fn a_long_output_is_read_whole() {
        let Some(fixture) = Fixture::new(false) else {
            return;
        };
        write(&fixture.repo, "big.txt", &"line\n".repeat(100_000));
        run(&fixture.repo, &["add", "--", "big.txt"]);
        let diff = run(&fixture.repo, &["diff", "--cached"]);
        assert_eq!(diff.matches("+line").count(), 100_000);
    }

    pub(super) fn configure_identity(dir: &Path) {
        run(dir, &["config", "user.email", "test@ssix.test"]);
        run(dir, &["config", "user.name", "test"]);
        run(dir, &["config", "commit.gpgsign", "false"]);
    }

    /// App data whose snapshot differs for each `marker`.
    pub(super) fn data_with(marker: &str, remote: &str, branch: Option<&str>) -> AppData {
        let mut data = AppData::default();
        data.settings.theme = marker.into();
        data.settings.git_sync_remote = remote.into();
        data.settings.git_sync_branch = branch.map(str::to_string);
        data
    }

    const README: &str = ".ssix-sync/README.md";
    pub(super) const DATA: &str = ".ssix-sync/data.json";

    fn export_all(repo: &Path, data: &AppData) {
        export_snapshot(repo, &snapshot_files(data).unwrap(), &[]).unwrap();
    }

    /// This computer's snapshot of `data` committed under `message`, not pushed:
    /// what a Sync leaves when its push fails.
    pub(super) fn commit_here(repo: &Path, data: &AppData, message: &str) {
        export_all(repo, data);
        run(repo, &["add", "--", EXPORT_DIR]);
        commit_snapshot(repo, message).unwrap();
    }

    /// What a commit on the remote can leave behind after a pull.
    #[cfg(unix)]
    #[test]
    fn the_snapshot_is_not_written_through_a_symbolic_link() {
        let root = std::env::temp_dir().join(format!("ssix-git-link-{}", uuid::Uuid::new_v4()));
        let (repo, elsewhere) = (root.join("repo"), root.join("elsewhere"));
        fs::create_dir_all(&repo).unwrap();
        fs::create_dir_all(&elsewhere).unwrap();
        let files = snapshot_files(&AppData::default()).unwrap();

        std::os::unix::fs::symlink(&elsewhere, repo.join(EXPORT_DIR)).unwrap();
        let err = export_snapshot(&repo, &files, &[]).unwrap_err();
        assert!(err.contains("symbolic link"), "{err}");
        assert_eq!(fs::read_dir(&elsewhere).unwrap().count(), 0);

        let _ = fs::remove_dir_all(&root);
    }

    /// Another clone can push the snapshot as a link to a FIFO: reading it
    /// followed the link and never came back, at every launch.
    #[cfg(unix)]
    #[test]
    fn a_snapshot_pushed_as_a_link_to_a_fifo_does_not_hang_the_status() {
        let Some(fx) = Fixture::new(true) else { return };
        let data = data_with("one", "origin", None);
        sync_in(&fx.repo, &data, &[]).unwrap();
        let fifo = fx.root.join("fifo");
        let c_path = std::ffi::CString::new(fifo.to_str().unwrap()).unwrap();
        assert_eq!(unsafe { libc::mkfifo(c_path.as_ptr(), 0o600) }, 0);
        fs::remove_file(fx.repo.join(DATA)).unwrap();
        std::os::unix::fs::symlink(&fifo, fx.repo.join(DATA)).unwrap();

        let (tx, rx) = std::sync::mpsc::channel();
        let (repo, sent) = (fx.repo.clone(), data.clone());
        std::thread::spawn(move || {
            let status = status_in(&repo, &sent).map(|s| s.has_local_changes);
            let risk = files_at_risk(&repo, &snapshot_files(&sent).unwrap(), false);
            let _ = tx.send((status, risk));
        });
        let (status, risk) = rx
            .recv_timeout(Duration::from_secs(30))
            .expect("the status hung on the FIFO");
        assert_eq!(status, Ok(true));
        assert_eq!(risk.unwrap(), vec![DATA.to_string()]);
        // Unblock a reader left behind by a failure above, so the test process can end.
        use std::os::unix::fs::OpenOptionsExt;
        let _ = fs::OpenOptions::new()
            .write(true)
            .custom_flags(libc::O_NONBLOCK)
            .open(&fifo);
    }

    #[test]
    fn a_file_or_blob_past_the_size_limit_is_not_read() {
        let Some(fx) = Fixture::new(true) else { return };
        let big = fx.root.join("big");
        fs::File::create(&big)
            .unwrap()
            .set_len(MAX_FILE_BYTES + 1)
            .unwrap();
        assert!(read_generated(&big).unwrap().is_none());
        let small = fx.root.join("small");
        fs::write(&small, "ok").unwrap();
        assert_eq!(read_generated(&small).unwrap(), Some(b"ok".to_vec()));

        let big_blob = run(&fx.repo, &["hash-object", "-w", big.to_str().unwrap()]);
        assert_eq!(committed_blob(&fx.repo, big_blob.trim()), None);
        let small_blob = run(&fx.repo, &["hash-object", "-w", small.to_str().unwrap()]);
        assert_eq!(
            committed_blob(&fx.repo, small_blob.trim()).as_deref(),
            Some("ok")
        );
    }

    fn at_risk(fixture: &Fixture, data: &AppData, discarding: bool) -> Vec<String> {
        files_at_risk(&fixture.repo, &snapshot_files(data).unwrap(), discarding).unwrap()
    }

    fn agreed(files: &[&str]) -> Vec<String> {
        files.iter().map(|file| file.to_string()).collect()
    }

    fn assert_in_step(fixture: &Fixture, data: &AppData) {
        let status = status_in(&fixture.repo, data).unwrap();
        assert_eq!((status.ahead, status.behind), (0, 0), "{status:?}");
    }

    #[test]
    fn first_sync_into_an_empty_remote_commits_and_pushes() {
        let Some(fx) = Fixture::new(true) else { return };
        let data = data_with("one", "origin", None);
        let status = status_in(&fx.repo, &data).unwrap();
        assert_eq!((status.ahead, status.behind), (0, 0));

        let result = sync_in(&fx.repo, &data, &[]).unwrap();

        assert!(result
            .steps
            .iter()
            .any(|s| s.starts_with("Pushed 1 commit")));
        assert_eq!(fx.remote_subjects("main").trim(), "sync: change settings");
        assert!(fx.remote_has("main", ".ssix-sync/data.json"));
        assert_in_step(&fx, &data);
    }

    /// `status.branch` adds a `## main` line to `--short` and colour codes
    /// change its lines; `--porcelain` ignores both.
    #[test]
    fn the_users_status_settings_do_not_count_as_changes() {
        let Some(fx) = Fixture::new(true) else { return };
        run(&fx.repo, &["config", "status.branch", "true"]);
        run(&fx.repo, &["config", "color.status", "always"]);
        let data = data_with("one", "origin", None);
        sync_in(&fx.repo, &data, &[]).unwrap();

        let status = status_in(&fx.repo, &data).unwrap();
        assert!(!status.has_local_changes, "{status:?}");
        assert!(sync_in(&fx.repo, &data, &[]).unwrap().steps.is_empty());
    }

    /// A connection added after the last sync is a change before anything is
    /// exported again, and asking for the status writes nothing.
    #[test]
    fn a_config_change_since_the_last_export_is_a_local_change() {
        let Some(fx) = Fixture::new(true) else { return };
        let data = data_with("one", "origin", None);
        sync_in(&fx.repo, &data, &[]).unwrap();
        let synced = status_in(&fx.repo, &data).unwrap();
        assert!(!synced.has_local_changes, "{synced:?}");

        let mut changed = data.clone();
        changed.connections.push(Connection::new(
            "web-01".into(),
            "10.0.0.1".into(),
            22,
            None,
            ConnectionKind::Direct,
        ));
        let before = fs::read(fx.repo.join(DATA)).unwrap();
        let status = status_in(&fx.repo, &changed).unwrap();
        assert!(status.has_local_changes, "{status:?}");
        assert_eq!(fs::read(fx.repo.join(DATA)).unwrap(), before);

        sync_in(&fx.repo, &changed, &[]).unwrap();
        let again = status_in(&fx.repo, &changed).unwrap();
        assert!(!again.has_local_changes, "{again:?}");
        assert!(fx.remote_has("main", DATA));
    }

    /// An update of SSIX writes a setting the last commit has not, at its default:
    /// nothing of the user's changed. Nor when another computer's build is newer.
    #[test]
    fn a_snapshot_of_another_build_that_says_the_same_is_not_a_change() {
        let Some(fx) = Fixture::new(true) else { return };
        let data = data_with("dark", "origin", None);
        sync_in(&fx.repo, &data, &[]).unwrap();
        let written = fs::read_to_string(fx.repo.join(DATA)).unwrap();
        let line = "    \"show_addresses\": true,\n";
        assert!(written.contains(line));
        for other_build in [
            written.replace(line, ""),
            written.replace(line, &format!("{line}    \"from_a_newer_build\": 1,\n")),
        ] {
            fx.remote_commit("main", DATA, &other_build);
            let readme = format!("Worded by a build that wrote {}", other_build.len());
            fx.remote_commit("main", README, &readme);
            let steps = sync_in(&fx.repo, &data, &[]).unwrap().steps;
            assert!(steps.iter().all(|s| s.starts_with("Pulled")), "{steps:?}");
            let status = status_in(&fx.repo, &data).unwrap();
            assert!(!status.has_local_changes, "{status:?}");
            assert_eq!(status.ahead, 0);
            assert!(sync_in(&fx.repo, &data, &[]).unwrap().steps.is_empty());
        }

        // A real change still goes, in this build's words.
        sync_in(&fx.repo, &with_hosts(&data, &["web-01"]), &[]).unwrap();
        let history = history_in(&fx.repo, 1).unwrap();
        assert_eq!(history[0].subject, "sync: add web-01");
        let committed = run(&fx.repo, &["show", &format!("HEAD:{DATA}")]);
        assert!(committed.contains(line) && !committed.contains("from_a_newer_build"));
    }

    #[test]
    fn changes_are_said_item_by_item_since_the_last_commit() {
        let Some(fx) = Fixture::new(true) else { return };
        let data = data_with("dark", "origin", None);
        // Nothing committed yet: the settings are new.
        assert!(!changes_in(&fx.repo, &data).unwrap().is_empty());
        sync_in(&fx.repo, &data, &[]).unwrap();
        assert!(changes_in(&fx.repo, &data).unwrap().is_empty());

        let mut changed = data.clone();
        changed.connections.push(Connection::new(
            "web-01".into(),
            "10.0.0.1".into(),
            22,
            None,
            ConnectionKind::Direct,
        ));
        changed.settings.theme = "light".into();
        let changes = changes_in(&fx.repo, &changed).unwrap();
        let web = changes.iter().find(|c| c.list == "connections").unwrap();
        assert_eq!(web.name, "web-01");
        assert_eq!(web.change, crate::storage::backup_diff::ChangeKind::Added);
        let settings = changes.iter().find(|c| c.list == "settings").unwrap();
        assert!(settings.fields.iter().any(|f| f.field == "theme"
            && f.now.as_deref() == Some("dark")
            && f.restored.as_deref() == Some("light")));
    }

    #[test]
    fn before_the_first_commit_each_item_is_new_and_a_passphrase_shows() {
        let Some(fx) = Fixture::new(true) else { return };
        let data = data_with("one", "origin", None);
        let changes = changes_in(&fx.repo, &data).unwrap();
        // Settings against nothing set: a change to settings, not a loose "data" item.
        assert!(changes.iter().all(|c| c.list != "data"), "{changes:?}");
        assert!(changes.iter().any(|c| c.list == "settings"));

        let marked = with_secret_markers(serde_json::json!({
            "credentials": [{"name": "k", "passphrase": keychain::REDACTED}, {"name": "p"}]
        }));
        assert_eq!(
            marked["credentials"][0]["has_passphrase"],
            serde_json::json!(true)
        );
        assert!(marked["credentials"][1].get("has_passphrase").is_none());
    }

    #[test]
    fn the_history_lists_the_snapshot_commits_newest_first() {
        let Some(fx) = Fixture::new(true) else { return };
        assert!(history_in(&fx.repo, 10).unwrap().is_empty());
        run(
            &fx.repo,
            &[
                "commit",
                "-q",
                "--allow-empty",
                "-m",
                "outside the snapshot",
            ],
        );
        sync_in(&fx.repo, &data_with("one", "origin", None), &[]).unwrap();
        commit_here(
            &fx.repo,
            &data_with("two", "origin", None),
            "second | with a bar",
        );
        let history = history_in(&fx.repo, 10).unwrap();
        assert_eq!(history.len(), 2, "{history:?}");
        assert_eq!(history[0].subject, "second | with a bar");
        assert_eq!(history[1].subject, "sync: change settings");
        assert_eq!([history[0].first, history[1].first], [false, true]);
        assert_eq!(history[0].author, "test");
        assert_eq!(history[0].hash.len(), 40);
        assert!(history[0].date.contains('T'));
    }

    /// Before the first export every generated file is still to be written.
    #[test]
    fn a_repository_never_exported_to_has_something_to_send() {
        let Some(fx) = Fixture::new(false) else {
            return;
        };
        let data = data_with("one", "origin", None);
        let status = status_in(&fx.repo, &data).unwrap();
        assert!(status.has_local_changes, "{status:?}");
    }

    #[test]
    fn a_missing_folder_and_a_plain_folder_are_told_apart_and_created() {
        let Some(fx) = Fixture::new(false) else {
            return;
        };
        let missing = fx.root.join("not-yet");
        let check = check_repo(&missing, "origin", Some("snapshots"), true).unwrap();
        assert!(!check.path_exists && !check.is_repo, "{check:?}");
        assert_eq!(check.branch.as_deref(), Some("snapshots"));

        let plain = fx.root.join("plain");
        fs::create_dir_all(&plain).unwrap();
        fs::write(plain.join("keep.txt"), "mine").unwrap();
        let check = check_repo(&plain, "origin", None, true).unwrap();
        assert!(check.path_exists && !check.is_repo, "{check:?}");

        for path in [&missing, &plain] {
            create_repo(path, Some("snapshots")).unwrap();
            let check = check_repo(path, "origin", None, true).unwrap();
            assert!(check.is_repo, "{check:?}");
            assert_eq!(check.branch.as_deref(), Some("snapshots"));
            assert!(!check.has_commit);
            assert!(check.remote_unknown, "{check:?}");
        }
        assert_eq!(fs::read_to_string(plain.join("keep.txt")).unwrap(), "mine");
        assert!(create_repo(&plain, None)
            .unwrap_err()
            .contains("already a git repository"));
    }

    #[test]
    fn the_check_asks_the_remote_for_the_branch_and_creates_it() {
        let Some(fx) = Fixture::new(true) else { return };
        let check = check_repo(&fx.repo, "origin", Some("snapshots"), true).unwrap();
        assert!(!check.remote_unknown, "{check:?}");
        assert_eq!(check.branch_on_remote, Some(false), "{check:?}");
        assert!(!check.has_commit);
        // Nothing to push before the first commit.
        assert!(create_branch(&fx.repo, "origin", "snapshots").is_err());

        run(&fx.repo, &["commit", "-q", "--allow-empty", "-m", "first"]);
        create_branch(&fx.repo, "origin", "snapshots").unwrap();
        let check = check_repo(&fx.repo, "origin", Some("snapshots"), true).unwrap();
        assert_eq!(check.branch_on_remote, Some(true), "{check:?}");
        assert!(fx.remote_subjects("snapshots").contains("first"));
        assert_in_step(&fx, &data_with("one", "origin", Some("snapshots")));
    }

    #[test]
    fn a_url_remote_is_asked_too_and_keeps_its_tracking_ref() {
        let Some(fx) = Fixture::new(false) else {
            return;
        };
        let url = fx.url();
        let check = check_repo(&fx.repo, &url, Some("main"), true).unwrap();
        assert!(!check.remote_unknown, "{check:?}");
        assert_eq!(check.branch_on_remote, Some(false));

        run(&fx.repo, &["commit", "-q", "--allow-empty", "-m", "first"]);
        create_branch(&fx.repo, &url, "main").unwrap();
        assert_eq!(
            check_repo(&fx.repo, &url, Some("main"), true)
                .unwrap()
                .branch_on_remote,
            Some(true)
        );
        assert!(ref_exists(&fx.repo, &url_tracking_ref("main")));
    }

    #[test]
    fn an_unreachable_remote_is_reported_not_failed() {
        let Some(fx) = Fixture::new(false) else {
            return;
        };
        let gone = format!("file://{}", fx.root.join("nowhere.git").display());
        let check = check_repo(&fx.repo, &gone, Some("main"), true).unwrap();
        assert_eq!(check.branch_on_remote, None);
        assert!(check.remote_error.is_some(), "{check:?}");
    }

    #[test]
    fn the_remote_is_asked_only_when_asked_and_a_relative_path_is_refused() {
        let Some(fx) = Fixture::new(true) else { return };
        let quiet = check_repo(&fx.repo, "origin", Some("snapshots"), false).unwrap();
        assert_eq!(quiet.branch_on_remote, None, "{quiet:?}");
        assert_eq!(quiet.remote_shown, "origin");

        let token = "https://me:secret@127.0.0.1:1/r.git";
        let shown = check_repo(&fx.repo, token, Some("main"), false).unwrap();
        assert_eq!(shown.remote_shown, "https://127.0.0.1:1/r.git");

        let input = |path: &str| GitSyncRepoInput {
            repo_path: path.into(),
            remote: "origin".into(),
            branch: None,
            ask_remote: false,
        };
        for relative in ["~/cfg", "cfg", "./cfg"] {
            let err = repo_input(&input(relative)).unwrap_err();
            assert!(err.contains("full path"), "{relative}: {err}");
        }
        assert!(repo_input(&input(fx.repo.to_str().unwrap())).is_ok());

        let file = fx.root.join("a-file");
        fs::write(&file, "x").unwrap();
        let err = check_repo(&file, "origin", None, false).unwrap_err();
        assert!(err.contains("is a file"), "{err}");
    }

    #[test]
    fn a_remote_setting_is_a_name_unless_it_names_a_place() {
        for remote in [
            "https://h/r.git",
            "git@h:r.git",
            "/srv/r.git",
            "../r.git",
            "~/r.git",
            "C:\\r",
        ] {
            assert!(looks_like_url_or_path(remote), "{remote}");
        }
        for remote in ["origin", "backup", "my-remote"] {
            assert!(!looks_like_url_or_path(remote), "{remote}");
        }
    }

    #[test]
    fn hidden_untracked_files_still_get_synced() {
        let Some(fx) = Fixture::new(true) else { return };
        run(&fx.repo, &["config", "status.showUntrackedFiles", "no"]);
        let data = data_with("one", "origin", None);
        export_all(&fx.repo, &data);
        let status = status_in(&fx.repo, &data).unwrap();
        assert!(status.has_local_changes, "{status:?}");

        sync_in(&fx.repo, &data, &[]).unwrap();
        assert!(fx.remote_has("main", DATA));
    }

    #[test]
    fn a_token_in_the_remote_url_is_never_shown() {
        let Some(fx) = Fixture::new(false) else {
            return;
        };
        let secret_url = "https://me:secret@example.invalid/r.git";
        // git goes to the bare remote instead, so the sync itself succeeds.
        run(
            &fx.repo,
            &["config", &format!("url.{}.insteadOf", fx.url()), secret_url],
        );
        let data = data_with("one", secret_url, None);
        let synced = sync_in(&fx.repo, &data, &[]).unwrap();
        let status = status_in(&fx.repo, &data).unwrap();
        for shown in &synced.steps {
            assert!(!shown.contains("secret"), "{shown}");
        }
        assert_eq!(
            status.remote.as_deref(),
            Some("https://example.invalid/r.git")
        );

        let failing = data_with("two", "https://me:secret@127.0.0.1:1/r.git", None);
        let error = sync_in(&fx.repo, &failing, &[]).unwrap_err();
        assert!(error.contains("127.0.0.1:1"), "{error}");
        assert!(!error.contains("secret"), "{error}");
    }

    #[test]
    fn a_local_commit_counts_as_ahead_while_the_remote_branch_does_not_exist() {
        let Some(fx) = Fixture::new(true) else { return };
        let data = data_with("one", "origin", None);
        run(&fx.repo, &["commit", "-q", "--allow-empty", "-m", "first"]);
        let status = status_in(&fx.repo, &data).unwrap();
        assert_eq!((status.ahead, status.behind), (1, 0));

        sync_in(&fx.repo, &data, &[]).unwrap();
        assert!(fx.remote_subjects("main").contains("first"));
    }

    #[test]
    fn an_unborn_head_takes_the_commits_a_remote_already_has() {
        let Some(fx) = Fixture::new(true) else { return };
        fx.remote_commit("main", "from-other.txt", "x");
        let data = data_with("one", "origin", None);
        run(&fx.repo, &["fetch", "-q", "origin"]);
        let status = status_in(&fx.repo, &data).unwrap();
        assert_eq!((status.ahead, status.behind), (0, 1));

        sync_in(&fx.repo, &data, &[]).unwrap();
        assert!(fx.repo.join("from-other.txt").exists());
        assert!(fx.remote_has("main", ".ssix-sync/data.json"));
    }

    #[test]
    fn a_url_remote_syncs_both_ways_and_status_stays_right() {
        let Some(fx) = Fixture::new(false) else {
            return;
        };
        let url = fx.url();
        let data = data_with("one", &url, None);

        sync_in(&fx.repo, &data, &[]).unwrap();
        assert!(fx.remote_has("main", ".ssix-sync/data.json"));
        assert_in_step(&fx, &data);

        fx.remote_commit("main", "from-other.txt", "x");
        let second = sync_in(&fx.repo, &data_with("two", &url, None), &[]).unwrap();
        assert!(second
            .steps
            .iter()
            .any(|s| s.starts_with("Pulled 1 commit")));
        assert!(fx.repo.join("from-other.txt").exists());
        assert!(run(&fx.remote, &["show", "main:.ssix-sync/data.json"]).contains("two"));
        assert_in_step(&fx, &data);
    }

    #[test]
    fn a_url_remote_does_not_bring_in_its_tags() {
        let Some(fx) = Fixture::new(false) else {
            return;
        };
        fx.remote_commit("main", "from-other.txt", "x");
        run(&fx.remote, &["tag", "v1", "main"]);

        sync_in(&fx.repo, &data_with("one", &fx.url(), None), &[]).unwrap();

        assert!(fx.repo.join("from-other.txt").exists());
        assert_eq!(run(&fx.repo, &["tag", "--list"]), "");
    }

    #[test]
    fn a_url_remote_recreates_a_branch_deleted_on_the_remote() {
        let Some(fx) = Fixture::new(false) else {
            return;
        };
        let data = data_with("one", &fx.url(), None);
        sync_in(&fx.repo, &data, &[]).unwrap();
        run(&fx.remote, &["update-ref", "-d", "refs/heads/main"]);

        sync_in(&fx.repo, &data, &[]).unwrap();
        assert!(fx.remote_has("main", ".ssix-sync/data.json"));
    }

    #[test]
    fn an_unknown_remote_name_fails_sync_but_not_status() {
        let Some(fx) = Fixture::new(false) else {
            return;
        };
        run(&fx.repo, &["remote", "add", "github", &fx.url()]);
        let data = data_with("one", "origin", None);
        assert!(status_in(&fx.repo, &data).is_ok());
        let err = sync_in(&fx.repo, &data, &[]).err().unwrap();
        assert!(err.contains("origin"), "{err}");
    }

    #[test]
    fn a_branch_override_is_what_status_compares_and_sync_pushes() {
        let Some(fx) = Fixture::new(true) else { return };
        run(&fx.repo, &["commit", "-q", "--allow-empty", "-m", "first"]);
        run(&fx.repo, &["push", "-q", "origin", "main"]);
        // Remote main moves on: only a status looking at the wrong branch sees it.
        fx.remote_commit("main", "from-other.txt", "x");
        run(&fx.repo, &["fetch", "-q", "origin"]);
        let data = data_with("one", "origin", Some("snapshots"));

        let status = status_in(&fx.repo, &data).unwrap();
        assert_eq!(status.branch.as_deref(), Some("snapshots"));
        assert_eq!((status.ahead, status.behind), (1, 0));

        sync_in(&fx.repo, &data, &[]).unwrap();
        assert!(fx.remote_has("snapshots", ".ssix-sync/data.json"));
        assert!(!fx.remote_has("main", ".ssix-sync/data.json"));
        assert_in_step(&fx, &data);
    }

    #[test]
    fn a_branch_override_can_be_created_from_a_detached_head() {
        let Some(fx) = Fixture::new(true) else { return };
        run(&fx.repo, &["commit", "-q", "--allow-empty", "-m", "first"]);
        run(&fx.repo, &["checkout", "-q", "--detach"]);

        sync_in(
            &fx.repo,
            &data_with("one", "origin", Some("snapshots")),
            &[],
        )
        .unwrap();
        assert!(fx.remote_has("snapshots", ".ssix-sync/data.json"));
    }

    #[test]
    fn status_without_a_branch_still_works_on_a_detached_head() {
        let Some(fx) = Fixture::new(true) else { return };
        run(&fx.repo, &["commit", "-q", "--allow-empty", "-m", "first"]);
        run(&fx.repo, &["checkout", "-q", "--detach"]);
        let data = data_with("one", "origin", None);
        let status = status_in(&fx.repo, &data).unwrap();
        assert_eq!(status.branch, None);
    }

    #[test]
    fn a_remote_commit_and_a_changed_snapshot_sync_without_getting_stuck() {
        let Some(fx) = Fixture::new(true) else { return };
        sync_in(&fx.repo, &data_with("one", "origin", None), &[]).unwrap();
        // The other machine changes the very file this one has pending, the
        // case where a pull over an exported snapshot is refused.
        let same_data = snapshot_files(&data_with("one", "origin", None)).unwrap()[1]
            .1
            .clone();
        fx.remote_commit("main", DATA, &(same_data + "\n"));
        let data = data_with("two", "origin", None);
        export_all(&fx.repo, &data);

        sync_in(&fx.repo, &data, &[]).unwrap();

        let subjects = fx.remote_subjects("main");
        assert!(subjects.contains("from the other machine"), "{subjects}");
        assert!(run(&fx.remote, &["show", "main:.ssix-sync/data.json"]).contains("two"));
        assert_in_step(&fx, &data);
    }

    #[test]
    fn behind_with_a_hand_edit_stops_and_lists_it_until_the_user_agrees() {
        let Some(fx) = Fixture::new(true) else { return };
        sync_in(&fx.repo, &data_with("one", "origin", None), &[]).unwrap();
        fx.remote_commit("main", "from-other.txt", "x");
        let head = run(&fx.repo, &["rev-parse", "HEAD"]);
        // Uncommitted, but SSIX's own: this one is not listed.
        let data = data_with("two", "origin", None);
        export_all(&fx.repo, &data);
        write(&fx.repo, README, "edited by hand\n");
        let note = ".ssix-sync/mine/note.txt";
        write(&fx.repo, note, "added by hand\n");

        let stopped = sync_in(&fx.repo, &data, &[]).unwrap();

        assert_eq!(stopped.at_risk, [README, note]);
        let readme = fs::read_to_string(fx.repo.join(".ssix-sync/README.md")).unwrap();
        assert_eq!(readme, "edited by hand\n");
        assert!(fx.repo.join(".ssix-sync/mine/note.txt").exists());
        assert_eq!(run(&fx.repo, &["rev-parse", "HEAD"]), head);
        assert!(!fx.repo.join("from-other.txt").exists());

        let synced = sync_in(&fx.repo, &data, &stopped.at_risk).unwrap();

        assert!(synced.at_risk.is_empty());
        assert!(fx.repo.join("from-other.txt").exists());
        assert!(!fx.repo.join(".ssix-sync/mine/note.txt").exists());
        let readme = fs::read_to_string(fx.repo.join(".ssix-sync/README.md")).unwrap();
        assert_ne!(readme, "edited by hand\n");
        assert_in_step(&fx, &data);
    }

    #[test]
    fn a_pull_alone_brings_the_commits_and_exports_commits_and_pushes_nothing() {
        let Some(fx) = Fixture::new(true) else { return };
        sync_in(&fx.repo, &data_with("one", "origin", None), &[]).unwrap();
        let changed = data_with("two", "origin", None);

        // Nothing to pull: a hand edit is no reason to say anything.
        write(&fx.repo, README, "edited by hand\n");
        let idle = pull_only(&fx.repo, &changed, "origin", "main").unwrap();
        assert_eq!((idle.steps.len(), idle.at_risk.len()), (0, 0));

        // Something to pull, over that edit: it stays, and is named.
        fx.remote_commit("main", "from-other.txt", "x");
        let stopped = pull_only(&fx.repo, &changed, "origin", "main").unwrap();
        assert_eq!(stopped.at_risk, [README]);
        assert!(!fx.repo.join("from-other.txt").exists());

        run(&fx.repo, &["checkout", "-q", "--", README]);
        let pulled = pull_only(&fx.repo, &changed, "origin", "main").unwrap();
        assert!(pulled.at_risk.is_empty());
        assert!(pulled.steps[0].starts_with("Pulled 1 commit from"));
        assert!(fx.repo.join("from-other.txt").exists());
        assert_eq!(run(&fx.repo, &["status", "--short"]), "");
        let head = run(&fx.repo, &["rev-parse", "HEAD"]);
        assert_eq!(run(&fx.remote, &["rev-parse", "main"]), head);
        assert!(run(&fx.repo, &["show", "HEAD:.ssix-sync/data.json"]).contains("one"));
    }

    /// Git for Windows converts line endings by default: a checkout writes CRLF,
    /// the next export writes LF, and git reports a change it then won't commit.
    #[test]
    fn line_ending_conversion_cannot_make_a_snapshot_look_changed() {
        let Some(fx) = Fixture::new(true) else { return };
        run(&fx.repo, &["config", "core.autocrlf", "true"]);
        let data = data_with("one", "origin", None);
        sync_in(&fx.repo, &data, &[]).unwrap();
        fx.remote_commit("main", "from-other.txt", "x");
        write(&fx.repo, README, "edited by hand\n");

        sync_in(&fx.repo, &data, &agreed(&[README])).unwrap();
        assert_in_step(&fx, &data);

        export_all(&fx.repo, &data);
        assert_eq!(run(&fx.repo, &["status", "--short"]), "");
    }

    /// Worktree bytes differ from both the blob and the export, and no record
    /// exists, so only git's own answer stops this from looking like a hand edit.
    #[test]
    fn a_clean_file_with_converted_line_endings_is_not_at_risk() {
        let Some(fx) = Fixture::new(true) else { return };
        run(&fx.repo, &["config", "core.autocrlf", "true"]);
        write(&fx.repo, DATA, "{\n  \"old\": true\n}\n");
        run(&fx.repo, &["add", "--", EXPORT_DIR]);
        run(&fx.repo, &["commit", "-q", "-m", "older export"]);
        fs::remove_file(fx.repo.join(DATA)).unwrap();
        run(&fx.repo, &["checkout", "-q", "--", EXPORT_DIR]);
        assert!(fs::read_to_string(fx.repo.join(DATA))
            .unwrap()
            .contains("\r\n"));

        let data = data_with("one", "origin", None);
        assert!(at_risk(&fx, &data, false).is_empty());
        assert!(at_risk(&fx, &data, true).is_empty());
    }

    #[test]
    fn a_clean_snapshot_or_a_branch_not_behind_never_asks() {
        let Some(fx) = Fixture::new(true) else { return };
        let data = data_with("one", "origin", None);
        sync_in(&fx.repo, &data, &[]).unwrap();
        // Behind, snapshot clean.
        fx.remote_commit("main", "from-other.txt", "x");
        assert!(sync_in(&fx.repo, &data, &[]).unwrap().at_risk.is_empty());
        assert!(fx.repo.join("from-other.txt").exists());
        // Snapshot changed, not behind.
        let data = data_with("two", "origin", None);
        export_all(&fx.repo, &data);
        assert!(sync_in(&fx.repo, &data, &[]).unwrap().at_risk.is_empty());
        assert!(run(&fx.remote, &["show", "main:.ssix-sync/data.json"]).contains("two"));
        // Behind, with SSIX's own uncommitted output: regenerated, so no question.
        fx.remote_commit("main", "from-other-2.txt", "x");
        let data = data_with("three", "origin", None);
        export_all(&fx.repo, &data);
        assert!(sync_in(&fx.repo, &data, &[]).unwrap().at_risk.is_empty());
        assert!(fx.repo.join("from-other-2.txt").exists());
        assert!(run(&fx.remote, &["show", "main:.ssix-sync/data.json"]).contains("three"));
    }

    #[test]
    fn an_added_file_is_kept_and_asks_nothing_when_no_pull_is_needed() {
        let Some(fx) = Fixture::new(true) else { return };
        let data = data_with("one", "origin", None);
        sync_in(&fx.repo, &data, &[]).unwrap();
        write(&fx.repo, ".ssix-sync/mine.txt", "added by hand\n");

        assert!(sync_in(&fx.repo, &data, &[]).unwrap().at_risk.is_empty());

        assert!(fx.repo.join(".ssix-sync/mine.txt").exists());
    }

    #[test]
    fn output_only_ever_written_by_ssix_is_not_at_risk() {
        let Some(fx) = Fixture::new(true) else { return };
        export_all(&fx.repo, &data_with("one", "origin", None));

        let newer = data_with("two", "origin", None);
        assert!(at_risk(&fx, &newer, false).is_empty());
        assert!(at_risk(&fx, &newer, true).is_empty());
    }

    #[test]
    fn a_committed_hand_edit_is_not_at_risk() {
        let Some(fx) = Fixture::new(true) else { return };
        let data = data_with("one", "origin", None);
        sync_in(&fx.repo, &data, &[]).unwrap();
        write(&fx.repo, README, "edited by hand\n");
        run(&fx.repo, &["commit", "-q", "-am", "my edit"]);

        assert!(at_risk(&fx, &data, false).is_empty());
        assert!(at_risk(&fx, &data, true).is_empty());
    }

    #[test]
    fn a_file_identical_to_the_export_is_not_at_risk() {
        let Some(fx) = Fixture::new(true) else { return };
        let data = data_with("one", "origin", None);
        // No record, never committed: only the content can clear these.
        for (path, content) in snapshot_files(&data).unwrap() {
            write(&fx.repo, &path, &content);
        }

        assert!(at_risk(&fx, &data, false).is_empty());
    }

    #[test]
    fn with_no_usable_record_an_uncommitted_file_that_differs_is_at_risk() {
        let Some(fx) = Fixture::new(true) else { return };
        export_all(&fx.repo, &data_with("one", "origin", None));
        let record = last_export_path(&fx.repo).unwrap();
        let newer = data_with("two", "origin", None);
        // `.gitattributes` never changes between exports, so it stays off the list.
        fs::remove_file(&record).unwrap();
        assert_eq!(at_risk(&fx, &newer, false), [README, DATA]);

        fs::write(&record, "not json").unwrap();
        assert_eq!(at_risk(&fx, &newer, false), [README, DATA]);

        // Once committed, git has them, record or not.
        run(&fx.repo, &["add", "--", EXPORT_DIR]);
        run(&fx.repo, &["commit", "-q", "-m", "snapshot"]);
        assert!(at_risk(&fx, &newer, false).is_empty());
    }

    #[test]
    fn a_hand_edit_changed_back_is_not_at_risk() {
        let Some(fx) = Fixture::new(true) else { return };
        let data = data_with("one", "origin", None);
        export_all(&fx.repo, &data);
        let exported = fs::read_to_string(fx.repo.join(README)).unwrap();
        let newer = data_with("two", "origin", None);

        write(&fx.repo, README, "edited by hand\n");
        assert_eq!(at_risk(&fx, &newer, false), [README]);

        write(&fx.repo, README, &exported);
        assert!(at_risk(&fx, &newer, false).is_empty());
    }

    #[test]
    fn git_ignoring_a_file_changes_nothing_about_what_is_lost() {
        let Some(fx) = Fixture::new(true) else { return };
        let data = data_with("one", "origin", None);
        let kept = ".ssix-sync/kept.log";
        fs::write(
            fx.repo.join(".git/info/exclude"),
            format!("{README}\n{kept}\n"),
        )
        .unwrap();
        write(&fx.repo, README, "edited by hand\n");
        write(&fx.repo, kept, "git clean leaves this alone\n");

        assert_eq!(at_risk(&fx, &data, false), [README]);
        assert_eq!(at_risk(&fx, &data, true), [README]);
    }

    #[test]
    fn work_outside_the_generated_files_is_at_risk_only_when_discarding() {
        let Some(fx) = Fixture::new(true) else { return };
        let data = data_with("one", "origin", None);
        let committed = ".ssix-sync/committed.txt";
        write(&fx.repo, committed, "kept in git\n");
        let gone = ".ssix-sync/gone.txt";
        write(&fx.repo, gone, "kept in git\n");
        sync_in(&fx.repo, &data, &[]).unwrap();

        // An untracked path with a space, and a tracked file with a new edit: the
        // discard takes both. A deletion it just undoes loses nothing.
        let added = ".ssix-sync/my notes/added.txt";
        write(&fx.repo, added, "added by hand\n");
        write(&fx.repo, committed, "edited, not committed\n");
        fs::remove_file(fx.repo.join(gone)).unwrap();

        assert!(at_risk(&fx, &data, false).is_empty());
        assert_eq!(at_risk(&fx, &data, true), [committed, added]);
    }

    #[test]
    fn a_sync_that_does_not_pull_stops_for_a_hand_edit_until_the_user_agrees() {
        let Some(fx) = Fixture::new(true) else { return };
        sync_in(&fx.repo, &data_with("one", "origin", None), &[]).unwrap();
        let subjects = fx.remote_subjects("main");
        let head = run(&fx.repo, &["rev-parse", "HEAD"]);
        write(&fx.repo, README, "edited by hand\n");
        let newer = data_with("two", "origin", None);

        let stopped = sync_in(&fx.repo, &newer, &[]).unwrap();

        assert_eq!(stopped.at_risk, [README]);
        assert_eq!(run(&fx.repo, &["rev-parse", "HEAD"]), head);
        assert_eq!(fx.remote_subjects("main"), subjects);
        let readme = fs::read_to_string(fx.repo.join(README)).unwrap();
        assert_eq!(readme, "edited by hand\n");

        sync_in(&fx.repo, &newer, &stopped.at_risk).unwrap();

        assert!(run(&fx.remote, &["show", "main:.ssix-sync/data.json"]).contains("two"));
        assert!(!run(&fx.remote, &["show", "main:.ssix-sync/README.md"]).contains("by hand"));
    }

    #[test]
    fn agreeing_covers_only_what_was_listed() {
        let Some(fx) = Fixture::new(true) else { return };
        let data = data_with("one", "origin", None);
        sync_in(&fx.repo, &data, &[]).unwrap();
        write(&fx.repo, README, "edited by hand\n");
        write(&fx.repo, DATA, "also edited by hand\n");
        let only_readme = agreed(&[README]);

        let sync = sync_in(&fx.repo, &data, &only_readme).unwrap();

        assert_eq!(sync.at_risk, [README, DATA]);
        let readme = fs::read_to_string(fx.repo.join(README)).unwrap();
        assert_eq!(readme, "edited by hand\n");

        // Sync on the discard path, where a file added since the answer shows up.
        fx.remote_commit("main", "from-other.txt", "x");
        write(&fx.repo, ".ssix-sync/mine.txt", "added by hand\n");
        let asked = sync_in(&fx.repo, &data, &agreed(&[README, DATA])).unwrap();
        assert_eq!(asked.at_risk, [README, DATA, ".ssix-sync/mine.txt"]);
        assert!(!fx.repo.join("from-other.txt").exists());
    }

    #[test]
    fn the_record_stays_out_of_the_snapshot_and_works_in_a_linked_worktree() {
        let Some(fx) = Fixture::new(true) else { return };
        run(&fx.repo, &["commit", "-q", "--allow-empty", "-m", "first"]);
        let linked = fx.root.join("linked");
        run(
            &fx.repo,
            &[
                "worktree",
                "add",
                "-q",
                "-b",
                "linked",
                linked.to_str().unwrap(),
            ],
        );

        let data = data_with("one", "origin", None);
        export_all(&linked, &data);

        assert!(fx
            .repo
            .join(".git/worktrees/linked")
            .join(LAST_EXPORT_RECORD)
            .exists());
        assert!(!linked.join(EXPORT_DIR).join(LAST_EXPORT_RECORD).exists());
        let newer = snapshot_files(&data_with("two", "origin", None)).unwrap();
        assert!(files_at_risk(&linked, &newer, false).unwrap().is_empty());
    }

    #[test]
    fn failing_to_write_the_record_does_not_fail_the_export() {
        let Some(fx) = Fixture::new(true) else { return };
        // A directory where the file belongs: the rename onto it cannot succeed.
        let record = last_export_path(&fx.repo).unwrap();
        fs::create_dir_all(record.join("in-the-way")).unwrap();
        let data = data_with("one", "origin", None);

        export_all(&fx.repo, &data);

        assert!(fs::read_to_string(fx.repo.join(DATA))
            .unwrap()
            .contains("one"));
        assert!(record.is_dir());
    }

    /// A second machine's first Sync: no commit yet, its own snapshot already
    /// staged, and the remote has the same files.
    #[test]
    fn a_new_machine_with_a_pending_snapshot_takes_the_remote_history() {
        let Some(fx) = Fixture::new(true) else { return };
        let data = data_with("two", "origin", None);
        let same_data = snapshot_files(&data).unwrap()[1].1.clone();
        fx.remote_commit("main", DATA, &(same_data + "\n"));
        export_all(&fx.repo, &data);
        run(&fx.repo, &["add", "--", EXPORT_DIR]);

        sync_in(&fx.repo, &data, &[]).unwrap();

        let subjects = fx.remote_subjects("main");
        assert!(subjects.contains("from the other machine"), "{subjects}");
        assert!(run(&fx.remote, &["show", "main:.ssix-sync/data.json"]).contains("two"));
    }

    #[test]
    fn sync_discards_only_the_snapshot_before_pulling() {
        let Some(fx) = Fixture::new(true) else { return };
        write(&fx.repo, "notes.txt", "committed\n");
        run(&fx.repo, &["add", "--", "notes.txt"]);
        run(&fx.repo, &["commit", "-q", "-m", "notes"]);
        sync_in(&fx.repo, &data_with("one", "origin", None), &[]).unwrap();
        fx.remote_commit("main", "from-other.txt", "x");

        write(&fx.repo, "notes.txt", "edited, not staged\n");
        write(&fx.repo, "-rf", "untracked, named like an option\n");
        write(
            &fx.repo,
            ".ssix-sync-keep/mine.txt",
            "untracked, similar name\n",
        );
        let data = data_with("two", "origin", None);
        export_all(&fx.repo, &data);
        let stray = ".ssix-sync/--stray";
        write(&fx.repo, stray, "added by hand\n");

        sync_in(&fx.repo, &data, &agreed(&[stray])).unwrap();

        let notes = fs::read_to_string(fx.repo.join("notes.txt")).unwrap();
        assert_eq!(notes, "edited, not staged\n");
        assert!(fx.repo.join("-rf").exists());
        assert!(fx.repo.join(".ssix-sync-keep/mine.txt").exists());
        assert!(!fx.remote_has("main", "-rf"));
        assert!(!fx.remote_has("main", ".ssix-sync/--stray"));
        assert!(run(&fx.remote, &["show", "main:.ssix-sync/data.json"]).contains("two"));
    }

    #[test]
    fn a_refused_pull_loses_nothing_and_the_next_sync_exports_again() {
        let Some(fx) = Fixture::new(true) else { return };
        write(&fx.repo, "notes.txt", "committed\n");
        run(&fx.repo, &["add", "--", "notes.txt"]);
        run(&fx.repo, &["commit", "-q", "-m", "notes"]);
        sync_in(&fx.repo, &data_with("one", "origin", None), &[]).unwrap();
        fx.remote_commit("main", "notes.txt", "from the other machine\n");
        write(&fx.repo, "notes.txt", "my edit\n");
        let data = data_with("two", "origin", None);

        assert!(sync_in(&fx.repo, &data, &[]).is_err());
        let notes = fs::read_to_string(fx.repo.join("notes.txt")).unwrap();
        assert_eq!(notes, "my edit\n");

        run(&fx.repo, &["checkout", "-q", "--", "notes.txt"]);
        sync_in(&fx.repo, &data, &[]).unwrap();
        assert!(run(&fx.remote, &["show", "main:.ssix-sync/data.json"]).contains("two"));
    }

    fn with_hosts(data: &AppData, hosts: &[&str]) -> AppData {
        let mut data = data.clone();
        for name in hosts {
            let mut host = Connection::new(
                name.to_string(),
                "h".into(),
                22,
                None,
                ConnectionKind::Direct,
            );
            host.id = name.to_string();
            data.connections.push(host);
        }
        data
    }

    /// The remote's commits are about another file: nothing to ask, and the
    /// commit made here is not made a second time.
    #[test]
    fn diverged_over_another_file_is_combined_without_a_question() {
        let Some(fx) = Fixture::new(true) else { return };
        let base = data_with("dark", "origin", None);
        sync_in(&fx.repo, &base, &[]).unwrap();
        let mine = with_hosts(&base, &["mine"]);
        commit_here(&fx.repo, &mine, "my commit");
        fx.remote_commit("main", "from-other.txt", "x");

        let synced = sync_in(&fx.repo, &mine, &[]).unwrap();

        assert_eq!((synced.incoming, synced.at_risk.len()), (0, 0));
        assert!(
            synced.steps[0].starts_with("Combined 1 commit"),
            "{synced:?}"
        );
        assert_in_step(&fx, &mine);
        let subjects = fx.remote_subjects("main");
        assert!(subjects.contains("my commit"), "{subjects}");
        assert!(subjects.contains("from the other machine"), "{subjects}");
        assert!(!subjects.contains("sync: add mine"), "{subjects}");
        assert!(fx.remote_has("main", "from-other.txt"));
        assert!(run(&fx.remote, &["show", &format!("main:{DATA}")]).contains("\"mine\""));
        // The merge itself is not a row of the history; both sides are.
        let history = history_in(&fx.repo, 10).unwrap();
        assert_eq!(history.len(), 2, "{history:?}");
        // And a pull alone never makes a commit.
        commit_here(&fx.repo, &with_hosts(&mine, &["more"]), "more");
        fx.remote_commit("main", "again.txt", "x");
        let err = pull_only(&fx.repo, &mine, "origin", "main").unwrap_err();
        assert!(err.contains("Sync combines them"), "{err}");
    }

    /// Both changed a file that is not SSIX's: git's question, not SSIX's.
    #[test]
    fn a_conflict_outside_the_snapshot_leaves_everything_as_it_was() {
        let Some(fx) = Fixture::new(true) else { return };
        let data = data_with("dark", "origin", None);
        write(&fx.repo, "notes.txt", "first\n");
        run(&fx.repo, &["add", "--", "notes.txt"]);
        run(&fx.repo, &["commit", "-q", "-m", "notes"]);
        sync_in(&fx.repo, &data, &[]).unwrap();
        write(&fx.repo, "notes.txt", "mine\n");
        run(&fx.repo, &["commit", "-q", "-am", "my notes"]);
        fx.remote_commit("main", "notes.txt", "theirs\n");
        let head = run(&fx.repo, &["rev-parse", "HEAD"]);

        let err = sync_in(&fx.repo, &data, &[]).unwrap_err();

        assert!(err.contains("notes.txt"), "{err}");
        assert_eq!(run(&fx.repo, &["rev-parse", "HEAD"]), head);
        assert!(!ref_exists(&fx.repo, "MERGE_HEAD"));
        assert_eq!(run(&fx.repo, &["status", "--short"]), "");
        let notes = fs::read_to_string(fx.repo.join("notes.txt")).unwrap();
        // Git for Windows checks it out with CRLF.
        assert_eq!(notes.replace("\r\n", "\n"), "mine\n");

        // A merge of the user's own is never aborted.
        git(&fx.repo, &["merge", "-q", "origin/main"])
            .err()
            .unwrap();
        let err = sync_in(&fx.repo, &data, &[]).unwrap_err();
        assert!(err.contains("already under way"), "{err}");
        assert!(ref_exists(&fx.repo, "MERGE_HEAD"));
    }

    /// Staged work of the user's own: git refuses to merge over it, and it stays.
    #[test]
    fn combining_never_takes_staged_work_along() {
        let Some(fx) = Fixture::new(true) else { return };
        let data = data_with("dark", "origin", None);
        sync_in(&fx.repo, &data, &[]).unwrap();
        commit_here(&fx.repo, &with_hosts(&data, &["mine"]), "my commit");
        fx.remote_commit("main", "from-other.txt", "x");
        write(&fx.repo, ".env", "TOKEN=secret\n");
        run(&fx.repo, &["add", "--", ".env"]);

        sync_in(&fx.repo, &with_hosts(&data, &["mine"]), &[])
            .err()
            .unwrap();

        assert_only_env_stays_staged(&fx);
        assert!(!fx.remote_has("main", ".env"));
    }

    #[test]
    fn without_a_remote_sync_commits_here_and_says_so() {
        let Some(fx) = Fixture::new(false) else {
            return;
        };
        let data = data_with("dark", "origin", None);
        let synced = sync_in(&fx.repo, &data, &[]).unwrap();
        assert!(synced.steps[1].contains("no remote"), "{synced:?}");
        assert!(run(&fx.repo, &["log", "--format=%s"]).starts_with("sync: "));
        let status = status_in(&fx.repo, &data).unwrap();
        assert_eq!(status.remote, None);
        assert_eq!((status.ahead, status.has_local_changes), (0, false));
        assert!(sync_in(&fx.repo, &data, &[]).unwrap().steps.is_empty());
        let pulled = pull_only(&fx.repo, &data, "origin", "main").unwrap();
        assert!(pulled.steps.is_empty());
    }

    #[test]
    fn the_message_of_a_commit_says_what_changed() {
        let item = |list: &str, name: &str, change, fields: &[&str]| ItemChange {
            list: list.into(),
            name: name.into(),
            change,
            fields: fields
                .iter()
                .map(|field| crate::storage::backup_diff::FieldChange {
                    field: field.to_string(),
                    now: None,
                    restored: None,
                    secret: false,
                })
                .collect(),
        };
        let message = commit_message(&[
            item("connections", "old-db", ChangeKind::Removed, &[]),
            item("connections", "web\n-01", ChangeKind::Added, &[]),
            item("snippets", "disk", ChangeKind::Added, &[]),
            item("settings", "settings", ChangeKind::Changed, &["theme"]),
        ]);
        assert_eq!(
            message,
            "sync: add web -01, disk, change settings, remove old-db\n\n\
             - add connection web -01\n- add snippet disk\n- change settings (theme)\n\
             - remove connection old-db"
        );
        let many: Vec<_> = (0..40)
            .map(|n| {
                item(
                    "connections",
                    &format!("server-{n}"),
                    ChangeKind::Added,
                    &[],
                )
            })
            .collect();
        let message = commit_message(&many);
        let subject = message.lines().next().unwrap();
        assert!(subject.chars().count() <= SUBJECT_MAX_CHARS, "{subject}");
        let named = subject.matches("server-").count();
        assert!(subject.ends_with(&format!(" and {} more", 40 - named)));
        assert_eq!(message.lines().count(), 42);
        let long = commit_message(&[item(
            "connections",
            &"é".repeat(200),
            ChangeKind::Added,
            &[],
        )]);
        assert_eq!(
            long.lines().next().unwrap().chars().count(),
            SUBJECT_MAX_CHARS
        );
        assert_eq!(commit_message(&[]), "sync: update the snapshot");
        // Windows takes a command line of 32,767 characters, and refuses a longer one.
        let thousand: Vec<ItemChange> = (0..1000)
            .map(|n| {
                item(
                    "connections",
                    &format!("prod-eu-west-web-{n:05}"),
                    ChangeKind::Added,
                    &[],
                )
            })
            .collect();
        let message = commit_message(&thousand);
        assert!(message.len() < 12_000, "{}", message.len());
        assert!(message.lines().last().unwrap().ends_with(" more"));
    }

    #[test]
    fn a_commit_says_what_it_changed_and_only_a_commit_is_asked() {
        let Some(fx) = Fixture::new(true) else { return };
        let data = data_with("dark", "origin", None);
        sync_in(&fx.repo, &data, &[]).unwrap();
        sync_in(&fx.repo, &with_hosts(&data, &["web-01"]), &[]).unwrap();
        let history = history_in(&fx.repo, 10).unwrap();
        assert_eq!(history[0].subject, "sync: add web-01");
        let changes = commit_changes_in(&fx.repo, &history[0].hash).unwrap();
        assert_eq!(changes.len(), 1, "{changes:?}");
        assert_eq!(changes[0].name, "web-01");
        assert!(!commit_changes_in(&fx.repo, &history[1].hash)
            .unwrap()
            .is_empty());
        for not_a_commit in ["HEAD", "--output=x", ""] {
            assert!(commit_changes_in(&fx.repo, not_a_commit).is_err());
        }
    }

    fn assert_only_env_stays_staged(fx: &Fixture) {
        let staged = run(&fx.repo, &["diff", "--cached", "--name-only"]);
        assert_eq!(staged.trim(), ".env");
        let committed = run(&fx.repo, &["ls-tree", "-r", "--name-only", "HEAD"]);
        assert!(!committed.contains(".env"), "{committed}");
    }

    #[test]
    fn sync_leaves_another_staged_file_staged_and_unpushed() {
        let Some(fx) = Fixture::new(true) else { return };
        write(&fx.repo, ".env", "TOKEN=secret\n");
        run(&fx.repo, &["add", "--", ".env"]);

        sync_in(&fx.repo, &data_with("one", "origin", None), &[]).unwrap();
        assert_only_env_stays_staged(&fx);
        assert!(!fx.remote_has("main", ".env"));

        // Same again with a pull on top of a repo that now has history.
        fx.remote_commit("main", "from-other.txt", "x");
        sync_in(&fx.repo, &data_with("two", "origin", None), &[]).unwrap();
        assert_only_env_stays_staged(&fx);
        assert!(!fx.remote_has("main", ".env"));
    }

    /// The remote of one can also hold a token, and the snapshot gets pushed.
    #[test]
    fn what_is_about_this_computer_alone_stays_out_of_the_snapshot() {
        let mut data = AppData::default();
        data.settings.git_sync_repo_path = Some("/Users/me/s3cret-repo".into());
        data.settings.git_sync_remote = "https://me:s3cret@github.com/me/cfg.git".into();
        data.settings.git_sync_branch = Some("s3cret-branch".into());
        data.settings.session_log_dir = Some("/Users/me/s3cret-logs".into());
        data.settings.git_sync_pull_on_start = true;
        let exported = serde_json::to_string(&sanitize_app_data(&data).unwrap()).unwrap();
        assert!(!exported.contains("s3cret"), "leaked: {exported}");
        assert!(exported.contains("\"git_sync_pull_on_start\":false"));
    }
}
