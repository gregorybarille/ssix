use crate::commands::blocking;
use crate::commands::connections::{
    validate_color_scheme, validate_font_family, validate_font_size,
};
use crate::error::CommandError;
use crate::git_sync::{validate_git_branch, validate_git_remote};
use crate::models::{
    AppSettings, BACKUP_INTERVAL_HOURS, BACKUP_KEEP, FILES_SORTS, OPEN_MODES, RECONNECT_ATTEMPTS,
    THEMES,
};
use crate::storage::{load_data, with_data_mut};

#[tauri::command]
pub async fn get_settings() -> Result<AppSettings, CommandError> {
    // Off the main thread: it waits for the data lock, which a save holds through fsync.
    blocking(get_settings_sync).await
}

fn get_settings_sync() -> Result<AppSettings, String> {
    let data = load_data()?;
    Ok(data.settings)
}

/// `base` is the settings the caller's change started from. With it, only the
/// keys the caller changed are written, so another instance's changes since
/// then are kept; without it, `settings` replaces what is stored.
/// Every window hears what was saved: a detached window shows terminals in the
/// look the main window's Settings chose.
pub const SETTINGS_CHANGED_EVENT: &str = "ssix:settings:changed";

#[tauri::command]
pub async fn save_settings(
    app: tauri::AppHandle,
    settings: AppSettings,
    base: Option<AppSettings>,
) -> Result<AppSettings, CommandError> {
    let saved = blocking(move || save_settings_sync(settings, base)).await?;
    let _ = tauri::Emitter::emit(&app, SETTINGS_CHANGED_EVENT, &saved);
    Ok(saved)
}

/// 0 turns keepalive off, as with OpenSSH's `ServerAliveInterval`.
pub(crate) fn validate_keepalive_interval(seconds: u16) -> Result<(), String> {
    if seconds > 3600 {
        return Err("Keepalive interval must be at most 3600 seconds (0 turns it off)".to_string());
    }
    Ok(())
}

/// A relative folder would land wherever the app happens to run from.
pub(crate) fn validate_session_log_dir(dir: Option<&str>) -> Result<(), String> {
    match dir.map(str::trim).filter(|dir| !dir.is_empty()) {
        Some(dir) if !std::path::Path::new(dir).is_absolute() => {
            Err("The session log folder must be an absolute path".to_string())
        }
        _ => Ok(()),
    }
}

/// `stored` with every key that differs between `base` and `settings` taken
/// from `settings`. The two sidebar lists go together: one view moved
/// between them must not end up in both.
fn merge_changed(
    stored: &AppSettings,
    base: &AppSettings,
    settings: &AppSettings,
) -> Result<AppSettings, String> {
    let as_map = |s: &AppSettings| match serde_json::to_value(s) {
        Ok(serde_json::Value::Object(map)) => Ok(map),
        _ => Err("Settings could not be read".to_string()),
    };
    let (mut merged, base, settings) = (as_map(stored)?, as_map(base)?, as_map(settings)?);
    let changed = |key: &str| base.get(key) != settings.get(key);
    let sidebar = ["sidebar_top", "sidebar_bottom"];
    let sidebar_changed = sidebar.iter().any(|key| changed(key));
    for key in base.keys().chain(settings.keys()) {
        let take = changed(key) || (sidebar_changed && sidebar.contains(&key.as_str()));
        match settings.get(key) {
            _ if !take => {}
            Some(new) => {
                merged.insert(key.clone(), new.clone());
            }
            // A `None` left out of the JSON.
            None => {
                merged.remove(key);
            }
        }
    }
    serde_json::from_value(serde_json::Value::Object(merged)).map_err(|e| e.to_string())
}

fn save_settings_sync(
    settings: AppSettings,
    base: Option<AppSettings>,
) -> Result<AppSettings, String> {
    with_data_mut(|data| {
        // Checked once merged, so a key the caller did not change cannot
        // refuse the save: what is stored passed the same rules on load.
        let settings = match &base {
            Some(base) => merge_changed(&data.settings, base, &settings)?,
            None => settings,
        };
        check_settings(&settings)?;
        data.settings = settings.clone();
        Ok(settings)
    })
}

pub(crate) fn check_settings(settings: &AppSettings) -> Result<(), String> {
    validate_font_size(Some(settings.font_size))?;
    validate_font_size(settings.terminal_font_size)?;
    validate_font_family(settings.terminal_font_family.as_deref())?;
    validate_color_scheme(settings.terminal_color_scheme.as_deref())?;
    if !THEMES.contains(&settings.theme.as_str()) {
        return Err("Theme must be dark or light".to_string());
    }
    if !OPEN_MODES.contains(&settings.default_open_mode.as_str()) {
        return Err("Default open mode must be tab, split_right or split_down".to_string());
    }
    if !FILES_SORTS.contains(&settings.files_sort.as_str()) {
        return Err("Files can be sorted by name, size or modified".to_string());
    }
    settings.check_layouts()?;
    settings.check_sidebar_order()?;
    settings.check_highlight_rules()?;
    settings.check_tag_colors()?;
    validate_git_remote(&settings.git_sync_remote)?;
    validate_keepalive_interval(settings.keepalive_interval)?;
    if !RECONNECT_ATTEMPTS.contains(&settings.reconnect_max_attempts) {
        return Err("Reconnect attempts must be between 1 and 20".to_string());
    }
    validate_session_log_dir(settings.session_log_dir.as_deref())?;
    if !BACKUP_INTERVAL_HOURS.contains(&settings.backup_interval_hours) {
        return Err("Backup interval must be between 1 and 720 hours".to_string());
    }
    if !BACKUP_KEEP.contains(&settings.backup_keep) {
        return Err("Keep between 1 and 100 automatic backups".to_string());
    }
    if let Some(branch) = settings.git_sync_branch.as_deref() {
        if !branch.trim().is_empty() {
            validate_git_branch(branch)?;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::storage::test_support::with_isolated_data_dir;

    #[test]
    fn test_default_settings() {
        let settings = AppSettings::default();
        assert_eq!(settings.font_size, 14);
        assert_eq!(settings.color_scheme, "blue");
        assert_eq!(settings.theme, "dark");
    }

    #[test]
    fn test_settings_serialize() {
        let settings = AppSettings::default();
        let json = serde_json::to_string(&settings).unwrap();
        assert!(json.contains("font_size"));
        assert!(json.contains("color_scheme"));
    }

    /// Another instance saved a theme after this one loaded its settings: a
    /// change of the font here keeps that theme.
    #[test]
    fn a_save_keeps_what_another_instance_changed_since() {
        with_isolated_data_dir(|| {
            let seen = AppSettings::default();
            save_settings_sync(
                AppSettings {
                    theme: "light".into(),
                    ..seen.clone()
                },
                Some(seen.clone()),
            )
            .unwrap();

            let saved = save_settings_sync(
                AppSettings {
                    font_size: 16,
                    // Absolute on every system, as the folder must be.
                    session_log_dir: Some(std::env::temp_dir().join("logs").display().to_string()),
                    ..seen.clone()
                },
                Some(seen.clone()),
            )
            .unwrap();
            assert_eq!((saved.theme.as_str(), saved.font_size), ("light", 16));
            let json = |s: &AppSettings| serde_json::to_value(s).unwrap();
            assert_eq!(json(&load_data().unwrap().settings), json(&saved));

            // Clearing an optional key clears it.
            let cleared = save_settings_sync(seen, Some(saved.clone())).unwrap();
            assert_eq!(cleared.session_log_dir, None);
            assert_eq!(cleared.font_size, AppSettings::default().font_size);
        });
    }

    /// A stored value the save would refuse (a hand edit or an older build)
    /// is reset on load, and a save from a copy that still holds it goes
    /// through when the change is elsewhere: a theme toggle here.
    #[test]
    fn a_stored_value_out_of_bounds_does_not_block_other_saves() {
        with_isolated_data_dir(|| {
            let stale = AppSettings {
                reconnect_max_attempts: 50,
                keepalive_interval: 9999,
                backup_interval_hours: 0,
                backup_keep: 500,
                git_sync_remote: String::new(),
                git_sync_branch: Some("-x".into()),
                session_log_dir: Some("logs".into()),
                ..AppSettings::default()
            };
            let data = crate::models::AppData {
                settings: stale.clone(),
                ..Default::default()
            };
            std::fs::write(
                crate::storage::get_data_path(),
                serde_json::to_vec(&data).unwrap(),
            )
            .unwrap();

            let saved = save_settings_sync(
                AppSettings {
                    theme: "light".into(),
                    ..stale.clone()
                },
                Some(stale),
            )
            .unwrap();
            let defaults = AppSettings::default();
            assert_eq!(saved.theme, "light");
            assert_eq!(
                saved.reconnect_max_attempts,
                defaults.reconnect_max_attempts
            );
            assert_eq!(saved.keepalive_interval, defaults.keepalive_interval);
            assert_eq!(saved.backup_interval_hours, defaults.backup_interval_hours);
            assert_eq!(saved.backup_keep, defaults.backup_keep);
            assert_eq!(saved.git_sync_remote, defaults.git_sync_remote);
            assert_eq!(saved.git_sync_branch, None);
            assert_eq!(saved.session_log_dir, None);
        });
    }

    /// Another instance moved a view to the bottom group; this one reorders
    /// the top group from what it saw. The view is in one group, not both.
    #[test]
    fn the_two_sidebar_groups_are_saved_together() {
        with_isolated_data_dir(|| {
            let seen = AppSettings {
                sidebar_top: vec!["logs".into(), "scripts".into()],
                sidebar_bottom: vec!["git_sync".into()],
                ..AppSettings::default()
            };
            save_settings_sync(seen.clone(), None).unwrap();
            save_settings_sync(
                AppSettings {
                    sidebar_top: vec!["logs".into()],
                    sidebar_bottom: vec!["git_sync".into(), "scripts".into()],
                    ..seen.clone()
                },
                Some(seen.clone()),
            )
            .unwrap();
            let saved = save_settings_sync(
                AppSettings {
                    sidebar_top: vec!["scripts".into(), "logs".into()],
                    ..seen.clone()
                },
                Some(seen),
            )
            .unwrap();
            assert_eq!(saved.sidebar_top, ["scripts", "logs"]);
            assert_eq!(saved.sidebar_bottom, ["git_sync"]);
        });
    }

    #[test]
    fn save_settings_refuses_a_font_size_theme_or_open_mode_the_app_has_not() {
        // A save that went through would write to the real data folder.
        with_isolated_data_dir(|| {
            for s in [
                AppSettings {
                    font_size: 7,
                    ..AppSettings::default()
                },
                AppSettings {
                    font_size: 33,
                    ..AppSettings::default()
                },
                AppSettings {
                    theme: "solarized".into(),
                    ..AppSettings::default()
                },
                AppSettings {
                    default_open_mode: "window".into(),
                    ..AppSettings::default()
                },
                AppSettings {
                    files_sort: "type".into(),
                    ..AppSettings::default()
                },
                AppSettings {
                    highlight_rules: vec![crate::models::HighlightRule {
                        word: "error".into(),
                        color: "orange".into(),
                    }],
                    ..AppSettings::default()
                },
            ] {
                assert!(save_settings_sync(s, None).is_err());
            }
            assert!(check_settings(&AppSettings {
                font_size: 20,
                theme: "light".into(),
                default_open_mode: "split_down".into(),
                files_sort: "modified".into(),
                ..AppSettings::default()
            })
            .is_ok());
        });
    }

    #[test]
    fn save_settings_bounds_the_backup_schedule() {
        // A save that went through would write to the real data folder.
        with_isolated_data_dir(|| {
            for (hours, keep) in [(0, 10), (721, 10), (24, 0), (24, 101)] {
                let s = AppSettings {
                    backup_interval_hours: hours,
                    backup_keep: keep,
                    ..AppSettings::default()
                };
                assert!(save_settings_sync(s, None).is_err(), "{hours}h keep {keep}");
            }
        });
    }

    #[test]
    fn the_session_log_folder_must_be_absolute_or_blank() {
        assert!(validate_session_log_dir(None).is_ok());
        assert!(validate_session_log_dir(Some("  ")).is_ok());
        let absolute = if cfg!(windows) {
            "C:\\logs"
        } else {
            "/var/tmp/logs"
        };
        assert!(validate_session_log_dir(Some(absolute)).is_ok());
        for relative in ["logs", "./logs", "../logs", "~/logs"] {
            assert!(
                validate_session_log_dir(Some(relative)).is_err(),
                "{relative}"
            );
        }
    }

    #[test]
    fn saves_a_sidebar_order_and_refuses_one_that_is_not_a_list_of_views() {
        with_isolated_data_dir(|| {
            let order = AppSettings {
                sidebar_top: vec!["logs".to_string(), "connections".to_string()],
                sidebar_bottom: vec!["git_sync".to_string()],
                ..AppSettings::default()
            };
            let saved = save_settings_sync(order, None).unwrap();
            assert_eq!(saved.sidebar_top, ["logs", "connections"]);
            assert_eq!(saved.sidebar_bottom, ["git_sync"]);
            assert_eq!(
                load_data().unwrap().settings.sidebar_top,
                ["logs", "connections"]
            );

            let too_many = vec!["logs".to_string(); 65];
            for bad in [
                AppSettings {
                    sidebar_top: too_many.clone(),
                    ..AppSettings::default()
                },
                AppSettings {
                    sidebar_bottom: too_many,
                    ..AppSettings::default()
                },
                AppSettings {
                    sidebar_top: vec![String::new()],
                    ..AppSettings::default()
                },
                AppSettings {
                    sidebar_bottom: vec!["../logs".to_string()],
                    ..AppSettings::default()
                },
                AppSettings {
                    sidebar_top: vec!["x".repeat(65)],
                    ..AppSettings::default()
                },
            ] {
                assert!(save_settings_sync(bad, None).is_err());
            }
            // Refused, so what was saved before is still there.
            assert_eq!(
                load_data().unwrap().settings.sidebar_top,
                ["logs", "connections"]
            );
        });
    }

    #[test]
    fn only_the_connection_list_can_store_the_folders_layout() {
        with_isolated_data_dir(|| {
            for layout in ["list", "tile", "folders"] {
                let s = AppSettings {
                    connection_layout: layout.to_string(),
                    ..AppSettings::default()
                };
                assert_eq!(
                    save_settings_sync(s, None).unwrap().connection_layout,
                    layout
                );
            }
            for layout in ["list", "tile"] {
                let s = AppSettings {
                    credential_layout: layout.to_string(),
                    tunnel_layout: layout.to_string(),
                    snippet_layout: layout.to_string(),
                    ..AppSettings::default()
                };
                assert!(save_settings_sync(s, None).is_ok(), "{layout}");
            }
            for s in [
                AppSettings {
                    credential_layout: "folders".to_string(),
                    ..AppSettings::default()
                },
                AppSettings {
                    tunnel_layout: "folders".to_string(),
                    ..AppSettings::default()
                },
                AppSettings {
                    snippet_layout: "folders".to_string(),
                    ..AppSettings::default()
                },
                AppSettings {
                    connection_layout: "matrix".to_string(),
                    ..AppSettings::default()
                },
            ] {
                assert!(save_settings_sync(s, None).is_err());
            }
            assert_eq!(load_data().unwrap().settings.credential_layout, "tile");
            assert_eq!(load_data().unwrap().settings.tunnel_layout, "tile");
            assert_eq!(load_data().unwrap().settings.snippet_layout, "tile");
        });
    }

    #[test]
    fn save_settings_bounds_keepalive_and_reconnect() {
        // A save that went through would write to the real data folder.
        with_isolated_data_dir(|| {
            for (keepalive_interval, reconnect_max_attempts) in [(3601, 5), (30, 0), (30, 21)] {
                let s = AppSettings {
                    keepalive_interval,
                    reconnect_max_attempts,
                    ..AppSettings::default()
                };
                assert!(
                    save_settings_sync(s, None).is_err(),
                    "keepalive {keepalive_interval} attempts {reconnect_max_attempts}"
                );
            }
            assert!(validate_keepalive_interval(0).is_ok());
            assert!(validate_keepalive_interval(3600).is_ok());
        });
    }

    /// A remote or branch that git would parse as an option must never be
    /// persisted: it would be passed to `git fetch`/`push` verbatim.
    #[test]
    fn save_settings_rejects_option_like_git_names() {
        // A save that went through would write to the real data folder.
        with_isolated_data_dir(|| {
            let s = AppSettings {
                git_sync_remote: "--upload-pack=touch /tmp/pwned".into(),
                ..AppSettings::default()
            };
            let err = save_settings_sync(s, None).unwrap_err();
            assert!(err.contains("Git remote"), "got: {}", err);

            let s = AppSettings {
                git_sync_branch: Some("-feature".into()),
                ..AppSettings::default()
            };
            let err = save_settings_sync(s, None).unwrap_err();
            assert!(err.contains("Git branch"), "got: {}", err);
        });
    }

    /// URL remotes are valid `git fetch` arguments and must keep working.
    #[test]
    fn save_settings_accepts_url_remotes() {
        for remote in ["git@github.com:me/cfg.git", "https://github.com/me/cfg.git"] {
            assert!(
                validate_git_remote(remote).is_ok(),
                "{} should be accepted",
                remote
            );
        }
    }

    #[test]
    fn save_settings_refuses_a_tag_coloured_twice() {
        let mut settings = AppSettings::default();
        let entry = |tag: &str| crate::models::TagColor {
            tag: tag.into(),
            color: "red".into(),
        };
        settings.tag_colors = vec![entry("prod"), entry("db")];
        assert!(check_settings(&settings).is_ok());
        settings.tag_colors.push(entry("Prod"));
        assert!(check_settings(&settings).unwrap_err().contains("twice"));
        settings.tag_colors = vec![entry(" prod")];
        assert!(check_settings(&settings).is_err());
        settings.tag_colors = vec![crate::models::TagColor {
            tag: "prod".into(),
            color: "purple".into(),
        }];
        assert!(check_settings(&settings).is_err());
    }
}
