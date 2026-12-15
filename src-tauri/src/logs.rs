//! In-memory ring buffer of backend log entries.
//!
//! Each call to [`log`] appends an entry and emits an `app-log` Tauri event
//! so the frontend can stream updates live. The buffer is capped at
//! [`MAX_ENTRIES`]; the oldest entry is evicted when full.

use crate::error::CommandError;
use std::collections::VecDeque;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};
#[cfg(test)]
use ts_rs::TS;

use serde::{Deserialize, Serialize};
use std::sync::{LazyLock, OnceLock};
use tauri::{AppHandle, Emitter};

pub const MAX_ENTRIES: usize = 1000;
/// Longest message kept, in characters: a server's banner or a command's
/// output must not make 1000 entries hold gigabytes.
const MAX_MESSAGE_CHARS: usize = 8192;
const CUT_MARK: &str = " … (cut)";

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
pub struct LogEntry {
    /// Rises by one per entry: two entries alike in every other field differ here.
    #[cfg_attr(test, ts(as = "Option<u32>", optional))]
    pub seq: u64,
    /// Unix timestamp in milliseconds.
    #[cfg_attr(test, ts(type = "number"))]
    pub ts: u64,
    /// "info", "warn", "error", or "debug".
    pub level: String,
    /// Logical source (e.g. "ssh", "forward", "system").
    pub source: String,
    pub message: String,
}

static NEXT_SEQ: AtomicU64 = AtomicU64::new(0);

static BUFFER: LazyLock<Mutex<VecDeque<LogEntry>>> =
    LazyLock::new(|| Mutex::new(VecDeque::with_capacity(MAX_ENTRIES)));

/// Set once at startup so [`log_local`] can stream its entries too.
static APP: OnceLock<AppHandle> = OnceLock::new();

/// Remember the app handle; called from the Tauri `setup` hook.
pub fn init(app: AppHandle) {
    let _ = APP.set(app);
}

pub(crate) fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

/// Push an entry onto the ring buffer and emit `app-log`.
///
/// Safe to call from any thread, including SSH worker threads.
pub fn log(app: &AppHandle, level: &str, source: &str, message: impl Into<String>) {
    let entry = new_entry(level, source, message.into());
    push(entry.clone());
    let _ = app.emit("app-log", entry);
}

fn new_entry(level: &str, source: &str, mut message: String) -> LogEntry {
    if let Some((cut, _)) = message.char_indices().nth(MAX_MESSAGE_CHARS) {
        message.truncate(cut);
        message.push_str(CUT_MARK);
    }
    LogEntry {
        seq: NEXT_SEQ.fetch_add(1, Ordering::Relaxed),
        ts: now_ms(),
        level: level.to_string(),
        source: source.to_string(),
        message,
    }
}

/// Variant for code paths that don't have an `AppHandle` (helpers below
/// the command layer, such as the SSH handshake). Emits through the handle
/// recorded by [`init`]; before that (and in tests) the entry is only stored.
pub fn log_local(level: &str, source: &str, message: impl Into<String>) {
    match APP.get() {
        Some(app) => log(app, level, source, message),
        None => push(new_entry(level, source, message.into())),
    }
}

fn push(entry: LogEntry) {
    push_into(&mut BUFFER.lock().unwrap_or_else(|e| e.into_inner()), entry);
}

fn push_into(buf: &mut VecDeque<LogEntry>, entry: LogEntry) {
    if buf.len() >= MAX_ENTRIES {
        buf.pop_front();
    }
    buf.push_back(entry);
}

#[tauri::command]
pub fn get_logs() -> Result<Vec<LogEntry>, CommandError> {
    let buf = BUFFER.lock().map_err(|e| e.to_string())?;
    Ok(buf.iter().cloned().collect())
}

#[tauri::command]
pub fn clear_logs() -> Result<(), CommandError> {
    let mut buf = BUFFER.lock().map_err(|e| e.to_string())?;
    buf.clear();
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    // Tests in other modules log through the same global buffer while these
    // run, so these only look at their own entries (by source) or use a
    // local buffer. `test_clear` empties the buffer, so the tests that read
    // it take turns through `SHARED`.
    static SHARED: Mutex<()> = Mutex::new(());

    fn own_entries(source: &str) -> Vec<LogEntry> {
        get_logs()
            .unwrap()
            .into_iter()
            .filter(|e| e.source == source)
            .collect()
    }

    #[test]
    fn test_push_and_get() {
        let _turn = SHARED.lock().unwrap_or_else(|e| e.into_inner());
        log_local("info", "test-push-and-get", "hello");
        log_local("warn", "test-push-and-get", "world");
        let logs = own_entries("test-push-and-get");
        assert_eq!(logs.len(), 2);
        assert_eq!(logs[0].message, "hello");
        assert_eq!(logs[1].level, "warn");
    }

    #[test]
    fn test_ring_buffer_evicts_oldest() {
        let mut buf = VecDeque::new();
        for i in 0..(MAX_ENTRIES + 50) {
            push_into(
                &mut buf,
                LogEntry {
                    seq: 0,
                    ts: 0,
                    level: "info".to_string(),
                    source: "test".to_string(),
                    message: format!("msg-{i}"),
                },
            );
        }
        assert_eq!(buf.len(), MAX_ENTRIES);
        assert_eq!(buf.front().unwrap().message, format!("msg-{}", 50));
        assert_eq!(
            buf.back().unwrap().message,
            format!("msg-{}", MAX_ENTRIES + 49)
        );
    }

    #[test]
    fn a_long_message_is_cut_to_the_limit() {
        let _turn = SHARED.lock().unwrap_or_else(|e| e.into_inner());
        log_local(
            "warn",
            "test-long-message",
            "é".repeat(MAX_MESSAGE_CHARS * 4),
        );
        let message = &own_entries("test-long-message")[0].message;
        assert!(
            message.ends_with(CUT_MARK),
            "{}",
            &message[message.len() - 40..]
        );
        assert_eq!(
            message.chars().count(),
            MAX_MESSAGE_CHARS + CUT_MARK.chars().count()
        );
        log_local("info", "test-long-message", "short");
        assert_eq!(own_entries("test-long-message")[1].message, "short");
    }

    #[test]
    fn identical_lines_get_distinct_rising_numbers() {
        let a = new_entry("info", "test-seq", "same".to_string());
        let b = new_entry("info", "test-seq", "same".to_string());
        assert!(b.seq > a.seq);
    }

    #[test]
    fn test_clear() {
        let _turn = SHARED.lock().unwrap_or_else(|e| e.into_inner());
        log_local("info", "test-clear", "x");
        clear_logs().unwrap();
        assert!(own_entries("test-clear").is_empty());
    }
}
