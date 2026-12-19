mod commands;
mod error;
mod folder_path;
mod forwards;
mod git_sync;
pub mod lint;
mod logs;
mod models;
mod ssh;
mod ssh_config;
mod storage;
mod window;

use ssh::SshState;

/// In the process git started to ask its question (`git_sync::askpass`): the exit code.
pub use git_sync::askpass::ran_as_helper as ran_as_git_askpass;

/// What `tests/git_askpass.rs` drives: Git Sync's git, answered through `ask`.
#[doc(hidden)]
pub mod git_askpass_testing {
    pub use crate::git_sync::askpass::{
        answer, cancel, set_helper_program, GitPrompt, GitPromptEvent,
    };
    use std::path::Path;
    use std::sync::Arc;
    use std::time::Duration;

    pub fn git(
        repo: &Path,
        args: &[&str],
        ask: Option<Arc<dyn Fn(GitPromptEvent) + Send + Sync>>,
        answer_timeout: Duration,
    ) -> Result<String, String> {
        use crate::git_sync::askpass::{Asking, Session};
        let _asking = Asking::enter(Session::new(ask).with_answer_timeout(answer_timeout));
        crate::git_sync::git(repo, args).map(|output| output.stdout)
    }

    /// Remember a Git login, as Remember does: `password:<url>` or `user:<url>`.
    pub fn remember(key: &str, value: &str) {
        let key = format!("{}{key}", crate::storage::keychain::GIT_LOGIN_PREFIX);
        crate::storage::keychain::change_git_logins(&[(key, value.to_string())], &[]).unwrap();
    }

    pub fn remembered(key: &str) -> Option<String> {
        crate::storage::keychain::git_login(&format!(
            "{}{key}",
            crate::storage::keychain::GIT_LOGIN_PREFIX
        ))
    }
}

/// The id of the macOS app menu's Quit, which asks the window to close.
#[cfg(target_os = "macos")]
const QUIT_MENU_ID: &str = "ssix-quit";

/// The default macOS menu, but with a Quit (Cmd+Q) that asks the main window
/// to close, as its close button does, instead of ending the app at once. The
/// frontend hears every close request and asks first when an edit is not
/// uploaded, a transfer runs or a shell is open (`CloseWindowGuard.tsx`).
#[cfg(target_os = "macos")]
fn macos_menu(app: &tauri::AppHandle) -> tauri::Result<tauri::menu::Menu<tauri::Wry>> {
    use tauri::menu::{Menu, MenuItem, MenuItemKind};
    let menu = Menu::default(app)?;
    if let Some(MenuItemKind::Submenu(app_menu)) = menu.items()?.into_iter().next() {
        // Tauri's default app menu ends with its predefined Quit.
        let items = app_menu.items()?;
        if let Some(MenuItemKind::Predefined(_)) = items.last() {
            app_menu.remove_at(items.len() - 1)?;
        }
        let label = format!("Quit {}", app.package_info().name);
        app_menu.append(&MenuItem::with_id(
            app,
            QUIT_MENU_ID,
            label,
            true,
            Some("CmdOrCtrl+Q"),
        )?)?;
    }
    Ok(menu)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // Before anything else, while SSIX is one thread and WebKitGTK has not
    // read its environment.
    #[cfg(target_os = "linux")]
    window::linux_webview::prepare();
    let mut context = tauri::generate_context!();
    for window in &mut context.config_mut().app.windows {
        let (url, color) = window::first_look();
        window.url = url;
        window.background_color = Some(color);
    }
    let builder = tauri::Builder::default();
    #[cfg(target_os = "macos")]
    let builder = builder.menu(macos_menu).on_menu_event(|app, event| {
        use tauri::Manager;
        if event.id() == QUIT_MENU_ID {
            match app.get_webview_window("main") {
                Some(window) => {
                    // A question asked in a minimized window would not be seen.
                    let _ = window.unminimize();
                    let _ = window.set_focus();
                    let _ = window.close();
                }
                None => app.exit(0),
            }
        }
    });
    builder
        .on_window_event(|window, event| match event {
            tauri::WindowEvent::CloseRequested { .. } => window::close::requested(window),
            tauri::WindowEvent::Destroyed => window::detached::destroyed(window),
            _ => {}
        })
        .on_page_load(|webview, payload| {
            // A reload (F5 in WebView2) starts a page that knows no session:
            // end that window's old ones so their ports and connections are freed.
            if payload.event() == tauri::webview::PageLoadEvent::Started {
                use tauri::Manager;
                if let Some(state) = webview.try_state::<SshState>() {
                    state.disconnect_window(webview.label());
                }
                // The Files view lives in the main window only: its sessions, its edits'
                // private copies and its transfers would go on with nothing to show them.
                if webview.label() == ssh::MAIN_WINDOW {
                    commands::sftp::browse::disconnect_all();
                    commands::sftp::edit::remove_open_copies();
                    commands::sftp::transfer::cancel_all();
                }
            }
        })
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_dialog::init())
        .manage(SshState::new())
        .setup(|app| {
            logs::init(app.handle().clone());
            #[cfg(target_os = "macos")]
            window::drag::install();
            #[cfg(unix)]
            forwards::raise_open_file_limit();
            storage::backup::spawn_scheduler();
            tauri::async_runtime::spawn_blocking(commands::sftp::edit::purge_stale_copies);
            // Write any load-time repair once, off the UI thread.
            tauri::async_runtime::spawn_blocking(|| {
                storage::restrict_data_dir();
                // Seal an older version's plain secrets with the keychain, where
                // that is the default; macOS asks for a master password instead.
                if let Err(e) = storage::keychain::ensure_protected() {
                    logs::log_local(
                        "warn",
                        "secrets",
                        format!("Could not seal the secrets: {e}"),
                    );
                }
                if let Err(e) = storage::persist_migrations() {
                    logs::log_local(
                        "warn",
                        "migration",
                        format!("Could not save the repaired data: {e}"),
                    );
                }
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            window::close::window_close_heard,
            window::detached::open_detached_window,
            commands::credentials::get_credentials,
            commands::credentials::get_credential_secrets,
            commands::credentials::list_agent_keys,
            commands::credentials::add_credential,
            commands::credentials::update_credential,
            commands::credentials::delete_credential,
            commands::connections::get_connections,
            commands::connection_transfer::export_connections,
            commands::connection_transfer::export_connections_to_file,
            commands::connection_transfer::read_connections_export,
            commands::connection_transfer::import_connections_preview,
            commands::connection_transfer::import_connections_apply,
            commands::connections::add_connection,
            commands::connections::add_connections,
            commands::connections::update_connection,
            commands::bulk_edit::update_connections,
            commands::connections::delete_connection,
            commands::connections::clone_connection,
            commands::backup::list_backups,
            commands::backup::create_backup,
            commands::backup::restore_backup,
            commands::backup::preview_restore,
            commands::backup::delete_backup,
            commands::secrets::secrets_status,
            commands::secrets::secrets_unlock,
            commands::secrets::secrets_change_store,
            commands::secrets::secrets_forget_all,
            commands::settings::get_settings,
            commands::settings::save_settings,
            commands::git_sync::git_sync_status,
            commands::git_sync::git_sync_commit_changes,
            commands::git_sync::git_sync_run,
            commands::git_sync::git_sync_pull,
            commands::git_sync::git_sync_incoming,
            commands::git_sync::git_sync_apply,
            commands::git_sync::git_sync_changes,
            commands::git_sync::git_sync_history,
            commands::git_sync::git_sync_check_repo,
            commands::git_sync::git_sync_create_repo,
            commands::git_sync::git_sync_create_branch,
            commands::git_sync::git_sync_prompt_answer,
            commands::git_sync::git_sync_prompt_cancel,
            commands::git_sync::git_sync_saved_logins,
            commands::git_sync::git_sync_forget_logins,
            commands::ssh::ssh_connect,
            commands::ssh::ssh_write,
            commands::ssh::ssh_output_ack,
            commands::ssh::ssh_resize,
            commands::ssh::ssh_disconnect,
            commands::ssh::ssh_attach_output,
            commands::ssh::ssh_sessions_elsewhere,
            commands::ssh::ssh_trust_host_key,
            commands::scp::scp_upload,
            commands::scp::scp_download,
            commands::scp::scp_stop,
            commands::scripts::get_scripts,
            commands::scripts::add_script,
            commands::scripts::update_script,
            commands::scripts::delete_script,
            commands::scripts::begin_script_run,
            commands::scripts::cancel_script_run,
            commands::scripts::run_script,
            commands::scripts::run_command,
            commands::run_history::record_run,
            commands::run_history::get_runs,
            commands::run_history::get_run,
            commands::run_history::delete_run,
            commands::run_history::clear_runs,
            commands::typed_commands::get_typed_commands,
            commands::typed_commands::add_typed_command,
            commands::typed_commands::clear_typed_commands,
            commands::ssh_keygen::generate_ssh_key,
            commands::ssh_keygen::ssh_install_public_key_by_credential,
            commands::update::check_for_update,
            commands::test_connection::ssh_test_connection,
            commands::screenshot::take_screenshot,
            commands::terminal_output::save_terminal_output,
            logs::get_logs,
            logs::clear_logs,
            // Roadmap streams append their commands under their anchor
            // (see docs/roadmap.md); keep each block together.
            // roadmap:auth
            commands::auth::ssh_auth_answer,
            commands::auth::ssh_auth_cancel,
            // roadmap:resilience
            commands::ssh::ssh_reconnect,
            commands::ssh::ssh_cancel_reconnect,
            // roadmap:forwards
            // roadmap:sftp
            commands::sftp::browse::sftp_connect,
            commands::sftp::browse::sftp_disconnect,
            commands::sftp::browse::sftp_local_home,
            commands::sftp::browse::sftp_list,
            commands::sftp::browse::sftp_mkdir,
            commands::sftp::browse::sftp_new_file,
            commands::sftp::browse::sftp_rename,
            commands::sftp::browse::sftp_delete,
            commands::sftp::browse::sftp_chmod,
            commands::sftp::browse::sftp_folder_size,
            commands::sftp::browse::sftp_cancel_sizes,
            commands::sftp::transfer::sftp_start_transfer,
            commands::sftp::transfer::sftp_cancel_transfer,
            commands::sftp::transfer::sftp_conflict_answered,
            commands::sftp::edit::sftp_edit_open,
            commands::sftp::edit::sftp_edit_status,
            commands::sftp::edit::sftp_edit_launch,
            commands::sftp::edit::sftp_edit_read,
            commands::sftp::edit::sftp_edit_write,
            commands::sftp::edit::sftp_edit_save,
            commands::sftp::edit::sftp_edit_close,
            // roadmap:snippets
            commands::snippets::get_snippets,
            commands::snippets::add_snippet,
            commands::snippets::update_snippet,
            commands::snippets::delete_snippet,
            commands::lint::lint_shell,
            // roadmap:import
            commands::import_config::import_ssh_config_preview,
            commands::import_config::import_ssh_config_apply,
            commands::import_config::import_default_path,
            // roadmap:terminal-ux
            // roadmap:folders
            commands::folders::move_connection_to_folder,
            commands::folders::rename_folder,
            commands::folders::delete_folder,
        ])
        .build(context)
        .expect("error while running tauri application")
        .run(|_app, event| {
            if matches!(event, tauri::RunEvent::Exit) {
                commands::sftp::edit::remove_open_copies();
                commands::sftp::transfer::remove_staged_downloads();
                ssh::proxy::stop_all();
            }
        });
}
