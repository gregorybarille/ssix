//! WebKitGTK settings SSIX applies to itself on Linux before the webview starts.
//!
//! WebKitGTK hands each painted frame from its web process to the window
//! through DMA-BUF buffers. Where the GPU driver handles those badly (virtual
//! machines with a virtual GPU, some NVIDIA drivers), the window is not
//! redrawn after a change the user did not click on: text selected in a field
//! by dragging or with Shift+arrows is selected, but never shows as such.
//! `WEBKIT_DISABLE_DMABUF_RENDERER=1` turns that path off. Recent WebKitGTK
//! (2.46 and later) then draws without GPU compositing, through shared
//! memory, which every setup shows; older versions fall back to their X11 or
//! Wayland backing stores. The cost is more CPU when the window repaints; the
//! terminal's WebGL renderer, if it cannot start, gives way to the DOM one.
//!
//! The variable is set for the whole process, so programs SSIX starts (a link
//! opened in a browser built on WebKitGTK, say) inherit it.
//!
//! A value the user set is kept as it is: `WEBKIT_DISABLE_DMABUF_RENDERER=0`
//! turns the DMA-BUF renderer back on (WebKitGTK reads any value other than
//! `0` as "disable").

use std::ffi::OsStr;

pub(crate) const DMABUF_VAR: &str = "WEBKIT_DISABLE_DMABUF_RENDERER";

/// The value to set, given what the environment already holds: none when the
/// user set the variable themselves, empty included.
fn dmabuf_value(current: Option<&OsStr>) -> Option<&'static str> {
    match current {
        Some(_) => None,
        None => Some("1"),
    }
}

/// Sets the variable above. Called first thing in `run`, while SSIX has a
/// single thread and before WebKitGTK reads its environment.
pub(crate) fn prepare() {
    let current = std::env::var_os(DMABUF_VAR);
    if let Some(value) = dmabuf_value(current.as_deref()) {
        std::env::set_var(DMABUF_VAR, value);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::ffi::OsString;

    #[test]
    fn sets_the_variable_when_the_user_did_not() {
        assert_eq!(dmabuf_value(None), Some("1"));
    }

    #[test]
    fn keeps_a_value_the_user_set() {
        for value in ["0", "1", "", "yes"] {
            let value = OsString::from(value);
            assert_eq!(dmabuf_value(Some(value.as_os_str())), None, "{value:?}");
        }
    }
}
