//! The app's windows: closing a window whose page froze, dragging by the title
//! bar, detached terminal windows, and WebKitGTK setup on Linux.

use tauri::utils::config::Color;
use tauri::WebviewUrl;

/// How a window starts, as the theme it will have: white until its page has
/// drawn, or dark until the page has read the settings, is a flash at every
/// launch. The page reads the theme of its address in `public/start-theme.js`.
pub(crate) fn first_look() -> (WebviewUrl, Color) {
    let light = crate::storage::load_data().is_ok_and(|data| data.settings.theme == "light");
    // `--background` of each theme: a test in `src/test/themeContrast.test.ts` compares them.
    if light {
        (
            WebviewUrl::App("index.html?theme=light".into()),
            Color(255, 255, 255, 255),
        )
    } else {
        (WebviewUrl::App("index.html".into()), Color(30, 35, 41, 255))
    }
}

pub(crate) mod close;
pub(crate) mod detached;
pub(crate) mod drag;
#[cfg(target_os = "linux")]
pub(crate) mod linux_webview;
