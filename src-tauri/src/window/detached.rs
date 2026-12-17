//! Detached windows: a terminal tab moved out of the main window gets a window
//! of its own (`docs/windows.md`). Its sessions stay connected: the new window
//! takes over their output (`ssh_attach_output`).

use crate::error::CommandError;
use std::sync::atomic::{AtomicU64, Ordering};

use tauri::{Manager, WebviewWindowBuilder};

use crate::ssh::{SshState, MAIN_WINDOW};

/// The start of every detached window's label; the capabilities name it too.
pub const DETACHED_PREFIX: &str = "detached-";

static NEXT: AtomicU64 = AtomicU64::new(1);

/// Open an empty detached window and return its label. The page asks the
/// window that opened it for its tab once it has loaded.
///
/// Async: a window made from a synchronous command deadlocks on Windows.
#[tauri::command]
pub async fn open_detached_window(app: tauri::AppHandle) -> Result<String, CommandError> {
    let label = format!("{DETACHED_PREFIX}{}", NEXT.fetch_add(1, Ordering::SeqCst));
    let (url, color) = super::first_look();
    let builder = WebviewWindowBuilder::new(&app, &label, url)
        .background_color(color)
        .title("SSIX")
        .inner_size(1000.0, 700.0)
        .min_inner_size(480.0, 320.0);
    // As the main window (`tauri.<os>.conf.json`): the page draws the title bar,
    // with the window's buttons on Linux and Windows, under the traffic lights on macOS.
    #[cfg(target_os = "macos")]
    let builder = builder
        .title_bar_style(tauri::TitleBarStyle::Overlay)
        .hidden_title(true);
    #[cfg(not(target_os = "macos"))]
    let builder = builder.decorations(false);
    builder
        .build()
        .map_err(|e| format!("Could not open a window: {e}"))?;
    Ok(label)
}

/// For `on_window_event`: `window` is gone. A detached window's sessions end
/// with it; the main window takes the app with it, as it always did.
pub fn destroyed(window: &tauri::Window) {
    if window.label() == MAIN_WINDOW {
        window.app_handle().exit(0);
    } else if let Some(state) = window.try_state::<SshState>() {
        state.disconnect_window(window.label());
    }
}
