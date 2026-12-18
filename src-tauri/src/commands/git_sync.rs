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
    app: tauri::AppHandle,
    input: GitSyncRepoInput,
) -> Result<GitSyncRepoCheck, CommandError> {
    blocking(move || {
        let _asking = askpass::Asking::in_app(app);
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

/// What one commit of the history changed. Reads only.
#[tauri::command]
pub async fn git_sync_commit_changes(
    commit: String,
) -> Result<Vec<crate::storage::backup_diff::ItemChange>, CommandError> {
    blocking(move || {
        let (_, repo_path) = require_configured_repo()?;
        commit_changes_in(&repo_path, &commit)
    })
    .await
}

#[tauri::command]
pub async fn git_sync_run(
    app: tauri::AppHandle,
    input: GitSyncRunInput,
) -> Result<GitSyncRunResult, CommandError> {
    blocking(move || {
        let _asking = askpass::Asking::in_app(app);
        git_sync_run_sync(input)
    })
    .await
}

/// What was pulled and is not in SSIX yet, or what `past` would change, against
/// the data here. Reads only.
#[tauri::command]
pub async fn git_sync_incoming(
    past: Option<import::GitSyncPast>,
) -> Result<import::GitSyncIncoming, CommandError> {
    blocking(move || import::git_sync_incoming_sync(past)).await
}

/// Brings it in, after a backup, which it returns.
#[tauri::command]
pub async fn git_sync_apply(
    app: tauri::AppHandle,
    input: import::GitSyncApplyInput,
) -> Result<crate::storage::backup::BackupInfo, CommandError> {
    let backup = blocking(move || import::git_sync_apply_sync(input)).await?;
    // Detached windows follow the settings that came in.
    if let Ok(settings) = crate::commands::settings::get_settings().await {
        let _ = tauri::Emitter::emit(
            &app,
            crate::commands::settings::SETTINGS_CHANGED_EVENT,
            &settings,
        );
    }
    Ok(backup)
}

/// The pull of a Sync, alone: what "Pull when SSIX starts" runs. `ask`: the user
/// started it, so git's questions are asked; at start nobody is looking, and a
/// question fails it with a hint instead.
#[tauri::command]
pub async fn git_sync_pull(
    app: tauri::AppHandle,
    ask: Option<bool>,
) -> Result<GitSyncRunResult, CommandError> {
    blocking(move || {
        let _asking = ask.unwrap_or(false).then(|| askpass::Asking::in_app(app));
        git_sync_pull_sync()
    })
    .await
}

/// The user's answer to git's question `id`; with `remember`, kept with the saved
/// passwords once git accepts it. Never logged.
#[tauri::command]
pub fn git_sync_prompt_answer(
    id: String,
    answer: String,
    remember: bool,
) -> Result<(), CommandError> {
    Ok(askpass::answer(&id, answer, remember)?)
}

/// The user would not answer git's question `id`: the git command fails. A
/// question already gone is not an error.
#[tauri::command]
pub fn git_sync_prompt_cancel(id: String) {
    askpass::cancel(&id);
}

/// How many Git logins Git Sync remembers, for Settings › Git Sync.
#[tauri::command]
pub async fn git_sync_saved_logins() -> Result<usize, CommandError> {
    blocking(crate::storage::keychain::git_login_count).await
}

/// Forget every Git login Git Sync remembers: git asks again.
#[tauri::command]
pub async fn git_sync_forget_logins() -> Result<(), CommandError> {
    blocking(crate::storage::keychain::forget_git_logins).await
}
