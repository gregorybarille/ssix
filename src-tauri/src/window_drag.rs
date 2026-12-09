//! Moving a window by its title bar on macOS. The window has no native title
//! bar (`titleBarStyle: Overlay`), and Tauri's `data-tauri-drag-region` ends in
//! `performWindowDragWithEvent`, which recent macOS refuses for it ("Window move
//! completed without beginning"), even when called during the press itself. So
//! a single press on the empty title bar is kept from the page, and the window
//! follows the mouse until it is released. A double-click still reaches the
//! page, where Tauri's script zooms the window.

/// The title bar's height (`h-9` in `TitleBar.tsx`).
#[cfg(any(target_os = "macos", test))]
const BAR: f64 = 36.0;
/// The traffic lights' room on the left (`w-20` in `TitleBar.tsx`).
#[cfg(any(target_os = "macos", test))]
const LEFT: f64 = 80.0;
/// The Settings button's room on the right.
#[cfg(any(target_os = "macos", test))]
const RIGHT: f64 = 48.0;

/// Whether a press `x` points from the left and `from_top` from the top of a
/// window `width` wide lands on the empty part of the title bar.
#[cfg(any(target_os = "macos", test))]
fn on_empty_title_bar(x: f64, from_top: f64, width: f64) -> bool {
    (0.0..BAR).contains(&from_top) && x > LEFT && x < width - RIGHT
}

#[cfg(target_os = "macos")]
pub fn install() {
    use objc2::MainThreadMarker;
    use objc2_app_kit::{NSEvent, NSEventMask, NSEventType, NSWindowStyleMask};
    use objc2_foundation::NSPoint;
    use std::cell::Cell;
    use std::ptr::NonNull;

    /// A move under way: the window, and where the mouse (on screen) and the
    /// window's origin were when it began.
    #[derive(Clone, Copy)]
    struct Move {
        window: isize,
        mouse: NSPoint,
        origin: NSPoint,
    }

    thread_local! {
        static MOVING: Cell<Option<Move>> = const { Cell::new(None) };
    }

    // Returning null keeps an event from the window, and so from the page.
    let block = block2::RcBlock::new(|event: NonNull<NSEvent>| -> *mut NSEvent {
        let ev = unsafe { event.as_ref() };
        let ty = ev.r#type();
        // Ended wherever the mouse is let go.
        if ty == NSEventType::LeftMouseUp && MOVING.with(|m| m.take()).is_some() {
            return std::ptr::null_mut();
        }
        let Some(mtm) = MainThreadMarker::new() else {
            return event.as_ptr();
        };
        let Some(window) = ev.window(mtm) else {
            return event.as_ptr();
        };
        let mouse = NSEvent::mouseLocation();
        if ty == NSEventType::LeftMouseDown {
            let frame = window.frame();
            let at = ev.locationInWindow();
            let full_screen = window.styleMask().contains(NSWindowStyleMask::FullScreen);
            if ev.clickCount() == 1
                && !full_screen
                && on_empty_title_bar(at.x, frame.size.height - at.y, frame.size.width)
            {
                MOVING.with(|m| {
                    m.set(Some(Move {
                        window: window.windowNumber(),
                        mouse,
                        origin: frame.origin,
                    }))
                });
                return std::ptr::null_mut();
            }
        } else if let Some(moving) = MOVING.with(|m| m.get()) {
            if ty == NSEventType::LeftMouseDragged && window.windowNumber() == moving.window {
                window.setFrameOrigin(NSPoint::new(
                    moving.origin.x + mouse.x - moving.mouse.x,
                    moving.origin.y + mouse.y - moving.mouse.y,
                ));
                return std::ptr::null_mut();
            }
        }
        event.as_ptr()
    });
    let mask =
        NSEventMask::LeftMouseDown | NSEventMask::LeftMouseDragged | NSEventMask::LeftMouseUp;
    // For the app's whole run: the monitor is never removed.
    std::mem::forget(unsafe {
        NSEvent::addLocalMonitorForEventsMatchingMask_handler(mask, &block)
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_empty_title_bar_moves_the_window() {
        assert!(on_empty_title_bar(400.0, 10.0, 1200.0));
        assert!(
            !on_empty_title_bar(400.0, 36.0, 1200.0),
            "below the bar: the page"
        );
        assert!(
            !on_empty_title_bar(40.0, 10.0, 1200.0),
            "the traffic lights"
        );
        assert!(
            !on_empty_title_bar(1170.0, 10.0, 1200.0),
            "the Settings button"
        );
        assert!(!on_empty_title_bar(400.0, -1.0, 1200.0), "above the window");
    }
}

/// A platform's config replaces the whole `app.windows` list of `tauri.conf.json`
/// rather than merging into it, so each must repeat the shared window settings.
#[cfg(test)]
mod config_tests {
    fn window(file: &str) -> serde_json::Map<String, serde_json::Value> {
        let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join(file);
        let config: serde_json::Value =
            serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap();
        config["app"]["windows"][0].as_object().unwrap().clone()
    }

    #[test]
    fn every_platform_keeps_the_shared_window_settings() {
        let shared = window("tauri.conf.json");
        for file in [
            "tauri.macos.conf.json",
            "tauri.linux.conf.json",
            "tauri.windows.conf.json",
        ] {
            let own = window(file);
            for (key, value) in &shared {
                assert_eq!(own.get(key), Some(value), "{file} loses {key}");
            }
        }
    }
}
