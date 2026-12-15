//! The Git Sync commands; repository work, export and sync live in `crate::git_sync`.

use crate::commands::blocking;
use crate::error::CommandError;
use crate::git_sync::*;

#[tauri::command]
pub async fn git_sync_status() -> Result<GitSyncStatus, CommandError> {
    blocking(git_sync_status_sync).await
}

#[tauri::command]
pub async fn git_sync_check_repo(
    input: GitSyncRepoInput,
) -> Result<GitSyncRepoCheck, CommandError> {
    blocking(move || {
        let (path, remote, branch) = repo_input(&input)?;
        check_repo(&path, &remote, branch.as_deref(), input.ask_remote)
    })
    .await
}

/// Creates the folder if it is missing and makes it a git repository, its first
/// branch named as Sync will push it. Files already in the folder are kept.
#[tauri::command]
pub async fn git_sync_create_repo(
    input: GitSyncRepoInput,
) -> Result<GitSyncRepoCheck, CommandError> {
    blocking(move || {
        let (path, remote, branch) = repo_input(&input)?;
        create_repo(&path, branch.as_deref())?;
        check_repo(&path, &remote, branch.as_deref(), false)
    })
    .await
}

/// Pushes HEAD as the branch, which the remote does not have yet. Before the
/// first commit there is nothing to push: the first Sync creates the branch.
#[tauri::command]
pub async fn git_sync_create_branch(
    input: GitSyncRepoInput,
) -> Result<GitSyncRepoCheck, CommandError> {
    blocking(move || {
        let (path, remote, branch) = repo_input(&input)?;
        ensure_repo_exists(&path)?;
        let branch = match branch {
            Some(branch) => branch,
            None => current_branch(&path)?
                .ok_or_else(|| "Could not determine current git branch".to_string())?,
        };
        create_branch(&path, &remote, &branch)?;
        check_repo(&path, &remote, Some(&branch), true)
    })
    .await
}

/// What the config holds now that the last commit of the snapshot does not,
/// item by item (a connection added, a port changed), as a restore preview
/// says it: `now` is the commit's value, `restored` the config's. Reads only.
#[tauri::command]
pub async fn git_sync_changes() -> Result<Vec<crate::storage::backup_diff::ItemChange>, CommandError>
{
    blocking(|| {
        let (data, repo_path) = require_configured_repo()?;
        changes_in(&repo_path, &data)
    })
    .await
}

/// The latest commits of the snapshot folder, newest first. Reads only, from
/// the repository: nothing is fetched.
#[tauri::command]
pub async fn git_sync_history() -> Result<Vec<GitSyncCommit>, CommandError> {
    blocking(|| {
        let (_, repo_path) = require_configured_repo()?;
        history_in(&repo_path, 50)
    })
    .await
}

#[tauri::command]
pub async fn git_sync_export_snapshot(
    input: GitSyncRunInput,
) -> Result<GitSyncSnapshot, CommandError> {
    blocking(move || git_sync_export_snapshot_sync(input)).await
}

#[tauri::command]
pub async fn git_sync_diff() -> Result<GitSyncDiff, CommandError> {
    blocking(git_sync_diff_sync).await
}

#[tauri::command]
pub async fn git_sync_commit(input: GitSyncCommitInput) -> Result<GitSyncRunResult, CommandError> {
    blocking(move || git_sync_commit_sync(input)).await
}

#[tauri::command]
pub async fn git_sync_run(input: GitSyncRunInput) -> Result<GitSyncRunResult, CommandError> {
    blocking(move || git_sync_run_sync(input)).await
}
