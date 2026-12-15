//! A way out of a frozen page. With its close-requested listener
//! (`CloseWindowGuard.tsx`), the page decides whether the window closes, so a
//! page that hangs or crashed would keep it open for good. The page says it
//! heard each request; a second request while an earlier one went unheard for
//! [`UNHEARD`] closes the window from here.

use std::collections::HashMap;
use std::sync::Mutex;
use std::time::{Duration, Instant};

/// How long a request may go unheard before another one closes the window: a
/// page that is alive answers in milliseconds, and a quick double click on
/// the close button must still reach its question.
const UNHEARD: Duration = Duration::from_secs(1);

/// For each window, when the oldest request its page has not heard was made.
static ASKED: Mutex<Option<HashMap<String, Instant>>> = Mutex::new(None);

/// Whether a close request made `now` closes the window without the page.
fn closes_anyway(asked: &mut Option<Instant>, now: Instant) -> bool {
    match *asked {
        Some(at) if now.duration_since(at) >= UNHEARD => true,
        Some(_) => false,
        None => {
            *asked = Some(now);
            false
        }
    }
}

/// For `on_window_event`: a close request on `window`.
pub fn requested(window: &tauri::Window) {
    let mut all = ASKED.lock().unwrap_or_else(|e| e.into_inner());
    let windows = all.get_or_insert_with(HashMap::new);
    let mut asked = windows.get(window.label()).copied();
    let close = closes_anyway(&mut asked, Instant::now());
    match asked {
        Some(at) if !close => windows.insert(window.label().to_string(), at),
        _ => windows.remove(window.label()),
    };
    if close {
        let _ = window.destroy();
    }
}

/// The calling window's page heard its last close request.
#[tauri::command]
pub fn window_close_heard(window: tauri::Window) {
    let mut all = ASKED.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(windows) = all.as_mut() {
        windows.remove(window.label());
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_second_request_closes_only_once_the_first_went_unheard_long_enough() {
        let start = Instant::now();
        let mut asked = None;
        assert!(!closes_anyway(&mut asked, start), "the page decides first");
        assert!(
            !closes_anyway(&mut asked, start + Duration::from_millis(300)),
            "a double click still gets its question"
        );
        assert!(closes_anyway(
            &mut asked,
            start + Duration::from_millis(1500)
        ));

        // Heard: the next request is the page's again.
        let mut asked = None;
        assert!(!closes_anyway(&mut asked, start));
        asked = None;
        assert!(!closes_anyway(&mut asked, start + Duration::from_secs(5)));
    }
}
