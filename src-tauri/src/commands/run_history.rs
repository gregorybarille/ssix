//! The last runs of commands and snippets, with what they printed.
//!
//! One file per run in `run-history/`, readable by its owner only: output can
//! hold secrets. It stays on this computer, out of backups and Git Sync.

use crate::commands::blocking;
use crate::error::CommandError;
use crate::logs::now_ms;
use crate::models::ScriptPlatform;
use crate::ssh::remote_script::ScriptResult;
use crate::storage::{atomic_write, data_dir};
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::PathBuf;
#[cfg(test)]
use ts_rs::TS;
use uuid::Uuid;

const RUNS_KEPT: usize = 100;
const BYTES_KEPT: u64 = 50 * 1024 * 1024;
/// Of each stream of each host.
const STREAM_KEPT: usize = 128 * 1024;
/// What the list shows of a command.
const PREVIEW_CHARS: usize = 200;

/// One host of a run.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
pub struct RunHost {
    pub connection_id: String,
    pub connection_name: String,
    /// How it went there. None for a run in a terminal, which is not followed.
    #[cfg_attr(test, ts(optional))]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub result: Option<ScriptResult>,
    /// Why it could not run there at all.
    #[cfg_attr(test, ts(optional))]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

/// What ran, as the app asks to keep it.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
pub struct RunInput {
    /// The saved snippet it was; none for a command typed once.
    #[cfg_attr(test, ts(optional))]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub snippet_id: Option<String>,
    #[cfg_attr(test, ts(optional))]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    /// As written: a snippet's `{{variables}}` without the values given.
    pub command: String,
    pub platform: ScriptPlatform,
    /// Set for a snippet an interpreter reads.
    #[cfg_attr(test, ts(optional))]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub interpreter: Option<String>,
    /// It ran in a terminal per host: what it printed is not kept.
    pub terminal: bool,
    pub hosts: Vec<RunHost>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
pub struct RunRecord {
    pub id: String,
    /// Unix timestamp in milliseconds.
    #[cfg_attr(test, ts(type = "number"))]
    pub saved_at: u64,
    #[serde(flatten)]
    pub run: RunInput,
}

pub(crate) fn runs_dir() -> PathBuf {
    data_dir().join("run-history")
}

/// The file of a run. An id comes back from the page: only one of ours names a file.
fn path_of(id: &str) -> Result<PathBuf, String> {
    let ours = id
        .split_once('-')
        .is_some_and(|(at, uuid)| at.parse::<u64>().is_ok() && Uuid::parse_str(uuid).is_ok());
    if !ours {
        return Err("Run not found".to_string());
    }
    Ok(runs_dir().join(format!("{id}.json")))
}

/// The saved runs' ids, newest first: an id starts with its time.
fn run_ids() -> Result<Vec<String>, String> {
    let entries = match fs::read_dir(runs_dir()) {
        Ok(entries) => entries,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(e) => return Err(format!("Could not read the run history: {e}")),
    };
    let mut ids: Vec<String> = entries
        .flatten()
        .filter_map(|entry| {
            let name = entry.file_name().into_string().ok()?;
            let id = name.strip_suffix(".json")?;
            path_of(id).ok()?;
            Some(id.to_string())
        })
        .collect();
    ids.sort_unstable_by(|a, b| b.cmp(a));
    Ok(ids)
}

fn cut(text: &mut String, max: usize) -> bool {
    if text.len() <= max {
        return false;
    }
    let mut end = max;
    while !text.is_char_boundary(end) {
        end -= 1;
    }
    text.truncate(end);
    true
}

fn record(run: RunInput, at: u64) -> Result<(), String> {
    // After the newest, though the clock was set back: the oldest are what goes.
    let newest = run_ids()?
        .first()
        .and_then(|id| id.split_once('-')?.0.parse::<u64>().ok());
    let order = newest.map_or(at, |newest| at.max(newest.saturating_add(1)));
    let id = format!("{order:013}-{}", Uuid::new_v4());
    let path = path_of(&id)?;
    let mut record = RunRecord {
        id,
        saved_at: at,
        run,
    };
    // As written, where a control character takes six bytes: one run never fills the history.
    let mut max = STREAM_KEPT;
    let json = loop {
        for result in record
            .run
            .hosts
            .iter_mut()
            .filter_map(|h| h.result.as_mut())
        {
            result.truncated |= cut(&mut result.stdout, max) | cut(&mut result.stderr, max);
        }
        let json = serde_json::to_vec(&record).map_err(|e| e.to_string())?;
        if json.len() as u64 <= BYTES_KEPT / 4 || max == 0 {
            break json;
        }
        max /= 2;
    };
    atomic_write(&path, &json, Some(0o600))?;
    prune()
}

/// Remove the oldest runs past `RUNS_KEPT` or `BYTES_KEPT`, never the newest.
fn prune() -> Result<(), String> {
    let mut total = 0;
    for (i, id) in run_ids()?.iter().enumerate() {
        let path = path_of(id)?;
        total += fs::metadata(&path).map(|m| m.len()).unwrap_or(0);
        if i > 0 && (i >= RUNS_KEPT || total > BYTES_KEPT) {
            remove(&path)?;
        }
    }
    Ok(())
}

fn remove(path: &std::path::Path) -> Result<(), String> {
    match fs::remove_file(path) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => {
            Err(format!("Could not delete the run: {e}"))
        }
        _ => Ok(()),
    }
}

/// Every run that can go goes; the first that cannot is the error.
fn clear() -> Result<(), String> {
    let results: Vec<_> = run_ids()?.iter().map(|id| remove(&path_of(id)?)).collect();
    results.into_iter().collect()
}

fn read(id: &str) -> Result<RunRecord, String> {
    let json = fs::read(path_of(id)?).map_err(|_| "Run not found".to_string())?;
    serde_json::from_slice(&json).map_err(|e| format!("This run cannot be read: {e}"))
}

/// shortcut: reads each file whole, 50 MB at most; keep an index if the list gets slow.
fn list() -> Result<Vec<RunRecord>, String> {
    let mut runs: Vec<RunRecord> = run_ids()?.iter().filter_map(|id| read(id).ok()).collect();
    for record in &mut runs {
        record.run.command = record.run.command.chars().take(PREVIEW_CHARS).collect();
        for result in record
            .run
            .hosts
            .iter_mut()
            .filter_map(|h| h.result.as_mut())
        {
            result.stdout.clear();
            result.stderr.clear();
        }
    }
    Ok(runs)
}

#[tauri::command]
pub async fn record_run(run: RunInput) -> Result<(), CommandError> {
    blocking(move || record(run, now_ms())).await
}

/// The runs, newest first, with the start of their command and no output: `get_run` has it all.
#[tauri::command]
pub async fn get_runs() -> Result<Vec<RunRecord>, CommandError> {
    blocking(list).await
}

#[tauri::command]
pub async fn get_run(id: String) -> Result<RunRecord, CommandError> {
    blocking(move || read(&id)).await
}

#[tauri::command]
pub async fn delete_run(id: String) -> Result<(), CommandError> {
    blocking(move || remove(&path_of(&id)?)).await
}

#[tauri::command]
pub async fn clear_runs() -> Result<(), CommandError> {
    blocking(clear).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::storage::test_support::with_isolated_data_dir;

    fn run(command: &str, stdout: String) -> RunInput {
        serde_json::from_value(serde_json::json!({
            "command": command, "platform": "posix", "terminal": false,
            "hosts": [{ "connection_id": "c1", "connection_name": "web", "result": {
                "stdout": stdout, "stderr": "", "exit_code": 0, "exit_signal": null,
                "duration_ms": 5, "truncated": false, "timed_out": false,
                "cancelled": false, "end": "exit 0" } }]
        }))
        .unwrap()
    }
    fn stdout(record: &RunRecord) -> &str {
        &record.run.hosts[0].result.as_ref().unwrap().stdout
    }

    #[test]
    fn lists_newest_first_without_output_and_reads_one_whole() {
        with_isolated_data_dir(|| {
            assert!(list().unwrap().is_empty());
            record(run("uptime", "up".into()), 1_000).unwrap();
            record(run(&"x".repeat(500), "out".into()), 2_000).unwrap();
            let runs = list().unwrap();
            assert_eq!(runs[0].run.command.len(), PREVIEW_CHARS);
            assert_eq!(runs[1].run.command, "uptime");
            assert_eq!(stdout(&runs[1]), "");
            let whole = read(&runs[0].id).unwrap();
            assert_eq!(whole.run.command.len(), 500);
            assert_eq!((stdout(&whole), whole.saved_at), ("out", 2_000));
        });
    }

    #[test]
    fn cuts_a_long_output_between_characters_and_says_so() {
        with_isolated_data_dir(|| {
            record(run("cat", "é".repeat(STREAM_KEPT)), 1).unwrap();
            record(run("cat", format!("a{}", "é".repeat(STREAM_KEPT))), 2).unwrap();
            for summary in list().unwrap() {
                let whole = read(&summary.id).unwrap();
                assert!(stdout(&whole).len() > STREAM_KEPT - 2);
                assert!(stdout(&whole).len() <= STREAM_KEPT);
                assert!(whole.run.hosts[0].result.as_ref().unwrap().truncated);
            }
        });
    }

    #[test]
    fn keeps_the_last_runs_within_both_limits() {
        with_isolated_data_dir(|| {
            for at in 0..RUNS_KEPT as u64 + 5 {
                record(run("true", String::new()), at).unwrap();
            }
            let runs = list().unwrap();
            assert_eq!(runs.len(), RUNS_KEPT);
            assert_eq!(runs.last().unwrap().saved_at, 5);

            // One file that takes the whole space leaves room for the newest only.
            let big = fs::File::options()
                .write(true)
                .open(path_of(&runs[0].id).unwrap())
                .unwrap();
            big.set_len(BYTES_KEPT).unwrap();
            record(run("last", String::new()), 1_000).unwrap();
            assert_eq!(run_ids().unwrap().len(), 1);
            assert_eq!(list().unwrap()[0].run.command, "last");
        });
    }

    #[test]
    fn a_run_on_many_hosts_fits_in_the_history() {
        with_isolated_data_dir(|| {
            let mut many = run("cat", "x".repeat(STREAM_KEPT));
            many.hosts = vec![many.hosts[0].clone(); 1000];
            record(many, 1).unwrap();
            let size = fs::metadata(path_of(&run_ids().unwrap()[0]).unwrap())
                .unwrap()
                .len();
            assert!(size < BYTES_KEPT, "{size}");
        });
    }

    #[test]
    fn output_that_grows_when_written_leaves_the_earlier_runs() {
        with_isolated_data_dir(|| {
            record(run("before", String::new()), 1).unwrap();
            let mut many = run("cat", "\u{1b}".repeat(STREAM_KEPT));
            many.hosts = vec![many.hosts[0].clone(); 100];
            record(many, 2).unwrap();
            assert_eq!(list().unwrap().len(), 2);
        });
    }

    #[test]
    fn a_run_saved_after_the_clock_went_back_is_the_newest() {
        with_isolated_data_dir(|| {
            for at in 0..RUNS_KEPT as u64 {
                record(run("later", String::new()), 10_000 + at).unwrap();
            }
            record(run("now", String::new()), 5).unwrap();
            record(run("next", String::new()), 6).unwrap();
            let runs = list().unwrap();
            assert_eq!(runs.len(), RUNS_KEPT);
            assert_eq!((runs[1].run.command.as_str(), runs[1].saved_at), ("now", 5));
        });
    }

    #[cfg(unix)]
    #[test]
    fn clearing_goes_on_past_a_run_it_cannot_remove() {
        with_isolated_data_dir(|| {
            record(run("a", String::new()), 1).unwrap();
            let stuck = runs_dir().join(format!("9-{}.json", Uuid::new_v4()));
            fs::create_dir(&stuck).unwrap();
            assert!(clear().is_err());
            assert!(list().unwrap().is_empty());
        });
    }

    #[test]
    fn deletes_one_or_all_and_only_its_own_files() {
        with_isolated_data_dir(|| {
            record(run("a", String::new()), 1).unwrap();
            record(run("b", String::new()), 2).unwrap();
            let other = runs_dir().join("notes.json");
            fs::write(&other, "mine").unwrap();
            let id = list().unwrap()[0].id.clone();
            tauri::async_runtime::block_on(delete_run(id.clone())).unwrap();
            assert!(read(&id).is_err());
            assert_eq!(list().unwrap().len(), 1);
            for bad in ["../data", "notes", "", "1-../../data"] {
                assert_eq!(path_of(bad).unwrap_err(), "Run not found", "{bad}");
            }
            tauri::async_runtime::block_on(clear_runs()).unwrap();
            assert!(list().unwrap().is_empty());
            assert!(other.exists());
        });
    }

    #[cfg(unix)]
    #[test]
    fn a_run_is_readable_by_its_owner_only() {
        use std::os::unix::fs::PermissionsExt;
        with_isolated_data_dir(|| {
            record(run("a", String::new()), 1).unwrap();
            let path = path_of(&run_ids().unwrap()[0]).unwrap();
            let mode = fs::metadata(path).unwrap().permissions().mode();
            assert_eq!(mode & 0o777, 0o600);
        });
    }
}
