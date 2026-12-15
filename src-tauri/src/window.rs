//! The app's windows: closing a window whose page froze, dragging by the title
//! bar, detached terminal windows, and WebKitGTK setup on Linux.

pub(crate) mod close;
pub(crate) mod detached;
pub(crate) mod drag;
#[cfg(target_os = "linux")]
pub(crate) mod linux_webview;
