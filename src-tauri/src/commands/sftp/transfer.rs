//! Uploads and downloads for the Files view, and through `upload_unattended`
//! and `download_unattended` for the SCP dialog.
//!
//! `sftp_start_transfer` returns the transfer's id at once and adds it to a
//! queue, which costs it no thread. At most `MAX_ACTIVE` workers take from the
//! queue, each on a thread and a session of its own, so browsing stays free and
//! two threads never use one session at once. A worker keeps its session for the
//! next transfer from the same pane, as long as the last one ended cleanly, and
//! leaves it for a later one (`keep`). A small file goes over the pane's own
//! session instead (`copy_over_pane`).
//! Everything after the start arrives as `TransferEvent`s on a `Channel`.
//!
//! Files stream through a fixed buffer, and a transfer only ever writes to a
//! temporary name next to its target, renamed into place once complete. So
//! a failed or cancelled copy leaves the target as it was, on either side.
//! (`storage::atomic_write` gives the same guarantee but takes the whole file
//! in memory; `write_partial` is its streaming counterpart.)

use super::browse::{
    check_local_path, is_open, local_entry_name, local_path_string, missing_or, read_remote_dir,
    remote_entry_name, still_answers, with_idle_browser,
};
use super::pipeline::{self, Download, Pipe, Reply, Steps, Upload, PIECE};
use super::{
    call_error, check_remote_path, join_remote, open_channel, path_string, refuse_forward,
    remote_parent, safe_local_name, temp_name, validate_remote_name, MAX_DEPTH,
};
use super::{CallLimit, Remote};
use crate::commands::blocking;
use crate::commands::scripts::connect_unless_cancelled;
use crate::commands::ssh::{find_connection, ConnectedSession};
use crate::error::CommandError;
use crate::logs::log_local;
use crate::ssh::login_wait::connection_failed;
use dashmap::{DashMap, DashSet};
use serde::{Deserialize, Serialize};
use ssh2::{FileStat, OpenFlags, OpenType};
use std::cell::RefCell;
use std::collections::{HashMap, HashSet, VecDeque};
use std::fs;
use std::io::{ErrorKind, Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
#[cfg(test)]
use std::sync::atomic::AtomicUsize;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, LazyLock, Mutex, MutexGuard};
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tauri::ipc::Channel;
#[cfg(test)]
use ts_rs::TS;
use unicode_normalization::UnicodeNormalization;

/// Transfers running at once; the rest wait in `QUEUE`. Each holds an SSH
/// connection, and servers limit those (`MaxStartups`).
pub(super) const MAX_ACTIVE: usize = 3;
const CHUNK_BYTES: usize = 128 * 1024;
/// libssh2 pipelines only the buffer it is given, so over a link with any delay
/// the chunk size limits a transfer's speed. One write call must get all of it
/// out, so this takes about 21 s if the link falls to 100 kbit/s mid-copy, inside
/// `CALL_TIMEOUT_MS`. 1 MiB timed out on that same link.
const MAX_CHUNK_BYTES: usize = 256 * 1024;
/// A chunk this quick means the next can be bigger.
const GROW_UNDER: Duration = Duration::from_millis(500);
/// A chunk this slow means the link got worse, so go back towards `CHUNK_BYTES`.
const SHRINK_OVER: Duration = Duration::from_secs(2);
/// The most an upload has on its way at once, sent and not confirmed. Over a
/// link with delay this is what limits its speed: 512 KiB at 50 ms is 10 MB/s.
/// Not more without delay, where it gains nothing: it all has to arrive before a
/// stopped upload is tidied up, 42 s of it on a link fallen to 100 kbit/s.
const MAX_WINDOW_BYTES: usize = 512 * 1024;
/// The same over a link whose round trip takes `FAR`. OpenSSH's `sftp` has as much
/// on its way.
const MAX_WINDOW_FAR_BYTES: usize = 2 * 1024 * 1024;
const FAR: Duration = Duration::from_millis(10);
/// The biggest file that goes over the pane's own login, which saves a new one.
/// The pane waits meanwhile.
pub(super) const PANE_COPY_BYTES: u64 = 512 * 1024;
/// How long a login is kept for the next copy, while a pane is on its server.
const KEEP_LOGIN: Duration = Duration::from_secs(5 * 60);
const PROGRESS_INTERVAL: Duration = Duration::from_millis(100);
/// How long one SFTP call may take during a transfer, and while browsing. A
/// link that cannot move a chunk in this time (about 35 kbit/s) counts as dead.
/// A cancel waits for the call in progress, so a stalled link can hold it up
/// this long.
pub(crate) const CALL_TIMEOUT_MS: u32 = 30_000;
/// For the calls that end a file, since a server can be slow to flush a big one.
const FINISH_TIMEOUT_MS: u32 = 60_000;
/// For each call that tidies up once the link has died, which cannot succeed.
const TIDY_TIMEOUT_MS: u32 = 2_000;

/// Notes a finished transfer carries at most; the rest are only counted.
const MAX_NOTES: usize = 20;
static TRANSFERS: LazyLock<DashMap<String, Arc<AtomicBool>>> = LazyLock::new(DashMap::new);
/// Temporary files of downloads being written, for the exit hook to remove.
static STAGED: LazyLock<DashSet<PathBuf>> = LazyLock::new(DashSet::new);
static KEPT: Mutex<Kept> = Mutex::new(Kept {
    logins: Vec::new(),
    watched: false,
});
static QUEUE: LazyLock<Mutex<WorkQueue<Queued>>> = LazyLock::new(|| Mutex::new(WorkQueue::new()));
/// Files a failure cut short, by what they are a copy of, so that the next copy
/// of the same file to the same place goes on from where it stopped. For the
/// app's run only: a download's are removed at exit with the other staged files.
static PARTIALS: LazyLock<DashMap<PartialKey, Partial>> = LazyLock::new(DashMap::new);
/// Whole downloads kept after a name conflict, by the transfer that met it, with
/// their temporary file: only a Replace goes on from them.
static KEPT_FOR_ANSWER: LazyLock<DashMap<String, Vec<(PartialKey, String)>>> =
    LazyLock::new(DashMap::new);

/// A source file as it was when a copy of it started. A cut copy is finished
/// only from a source that still has the same size and modification time.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) struct Fingerprint {
    pub size: u64,
    pub mtime: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Hash)]
struct PartialKey {
    connection_id: String,
    upload: bool,
    source: String,
    target: String,
}

#[derive(Debug, Clone)]
struct Partial {
    /// The temporary file, a local path for a download, a server path for an upload.
    staged: String,
    from: Fingerprint,
    /// How much of it is known to be right, whatever its size: a server may have
    /// done a later write and not an earlier one. 0 for a file to start over.
    sound: u64,
}

/// The partial copy of `key` from `from`, taken out of the list: `Ok` when
/// `from` is the source it was cut from, `Err` with the staged file to remove
/// when the source has changed since.
fn take_partial(key: &PartialKey, from: Fingerprint) -> Option<Result<Partial, String>> {
    let (_, partial) = PARTIALS.remove(key)?;
    Some(if partial.from == from {
        Ok(partial)
    } else {
        Err(partial.staged)
    })
}

/// Where a copy that can be gone on with writes before taking its name: a new
/// temporary file, or one a failure left `offset` bytes into. It is left for a
/// next attempt when the copy fails rather than being cancelled.
pub(super) struct Staging {
    pub path: String,
    pub offset: u64,
}
/// Logins made for transfers, for the test that queued ones share them.
#[cfg(test)]
pub(super) static LOGINS: AtomicUsize = AtomicUsize::new(0);

/// Runs once, when an upload's file has arrived whole under its temporary name,
/// for a live test.
#[cfg(test)]
pub(super) static AFTER_STAGED: Mutex<Option<Box<dyn FnOnce() + Send>>> = Mutex::new(None);

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
#[serde(rename_all = "snake_case")]
pub enum TransferDirection {
    Upload,
    Download,
}

/// What to do when something already has the target's name.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Deserialize)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
#[serde(rename_all = "snake_case")]
pub enum OnConflict {
    /// Stop before writing anything and say so: the user chooses.
    #[default]
    Ask,
    /// Replace it; a folder merges, its files of the same name replaced.
    Replace,
    /// Copy beside it, under the first free name of `keep_both_name`.
    KeepBoth,
    /// Copy only what is not there yet: a folder merges and keeps its files,
    /// a file that exists is skipped. A retry finishes a cut copy this way.
    AddMissing,
    /// Into a folder, copy what is not there or differs in size or
    /// modification time, and leave the rest.
    ReplaceChanged,
}

#[derive(Debug, Clone, Deserialize)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
pub struct TransferInput {
    pub connection_id: String,
    pub direction: TransferDirection,
    /// The file or folder to copy, a full path on the source side.
    pub source: String,
    /// The folder it lands in, a full path on the target side.
    pub target_dir: String,
    #[serde(default)]
    pub on_conflict: OnConflict,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum TransferEvent {
    Progress {
        id: String,
        #[cfg_attr(test, ts(type = "number"))]
        bytes_done: u64,
        #[cfg_attr(test, ts(type = "number"))]
        bytes_total: u64,
        #[cfg_attr(test, ts(type = "number"))]
        files_done: u64,
        #[cfg_attr(test, ts(type = "number"))]
        files_total: u64,
    },
    Done {
        id: String,
        #[cfg_attr(test, ts(type = "number"))]
        bytes: u64,
        #[cfg_attr(test, ts(type = "number"))]
        files: u64,
        /// Entries left out of a folder: symlinks, sockets, unusable names,
        /// and files a disk that folds case cannot hold beside their twin.
        #[cfg_attr(test, ts(type = "number"))]
        skipped: u64,
        /// One line for each skipped entry that needs explaining, up to
        /// [`MAX_NOTES`].
        notes: Vec<String>,
        /// Skipped entries past [`MAX_NOTES`] whose line was left out.
        #[cfg_attr(test, ts(type = "number"))]
        notes_dropped: u64,
        /// Files left as they were because they were already there
        /// (`AddMissing`, `ReplaceChanged`); not counted in `skipped`.
        #[cfg_attr(test, ts(type = "number"))]
        kept: u64,
        target: String,
    },
    Cancelled {
        id: String,
    },
    /// Something already has the target's name and `on_conflict` was `Ask`.
    /// Nothing was written; start the transfer again with another choice.
    Conflict {
        id: String,
        target: String,
        target_is_dir: bool,
    },
    Failed {
        id: String,
        error: CommandError,
    },
}

/// Where events go: the `Channel` in the app, a collector in tests.
pub type Emit = Arc<dyn Fn(TransferEvent) + Send + Sync>;

/// Why a copy stopped before its end.
#[derive(Debug, PartialEq)]
pub(crate) enum Stop {
    Cancelled,
    Conflict { target: String, target_is_dir: bool },
    Failed(String),
}

impl From<String> for Stop {
    fn from(error: String) -> Self {
        Stop::Failed(error)
    }
}

impl Stop {
    /// For a caller with no use for the difference: its copies are not
    /// cancelled at this point and never ask about a conflict.
    pub(crate) fn into_message(self) -> String {
        match self {
            Stop::Failed(error) => error,
            Stop::Cancelled => "Cancelled".to_string(),
            Stop::Conflict { target, .. } => format!("{} already exists", target),
        }
    }

    /// Reword a failure. Any other reason stays what it is.
    pub(crate) fn map_failed(self, reword: impl FnOnce(String) -> String) -> Self {
        match self {
            Stop::Failed(error) => Stop::Failed(reword(error)),
            other => other,
        }
    }
}

/// Start a transfer. A refused request fails here; once it is running, its
/// outcome arrives on `on_event`. A small file goes over the pane's session
/// `session_id` when that one is free.
#[tauri::command]
pub async fn sftp_start_transfer(
    input: TransferInput,
    session_id: Option<String>,
    on_event: Channel<TransferEvent>,
) -> Result<String, CommandError> {
    let emit: Emit = Arc::new(move |event| {
        let _ = on_event.send(event);
    });
    blocking(move || start_transfer(input, session_id, emit)).await
}

/// The two paths are full paths on their own sides, so a mistake cannot
/// land relative to wherever the app or the login happens to be.
fn validate_input(input: &TransferInput) -> Result<(), String> {
    let (local, remote) = match input.direction {
        TransferDirection::Upload => (&input.source, &input.target_dir),
        TransferDirection::Download => (&input.target_dir, &input.source),
    };
    check_local_path(local)?;
    check_remote_path(remote)
}

pub(super) fn start_transfer(
    input: TransferInput,
    pane: Option<String>,
    emit: Emit,
) -> Result<String, String> {
    validate_input(&input)?;
    let (_, conn) = find_connection(&input.connection_id)?;
    refuse_forward(&conn, "Browsing files")?;
    let id = uuid::Uuid::new_v4().to_string();
    let cancel = Arc::new(AtomicBool::new(false));
    TRANSFERS.insert(id.clone(), cancel.clone());
    let needs_worker = lock_queue().push(Queued {
        id: id.clone(),
        input,
        pane,
        cancel,
        emit,
    });
    if needs_worker {
        thread::spawn(run_worker);
    }
    Ok(id)
}

/// Ask a transfer to stop. Asking about one that has ended is not an error:
/// it may have ended while the request was on its way.
#[tauri::command]
pub fn sftp_cancel_transfer(id: String) {
    if let Some(flag) = TRANSFERS.get(&id) {
        flag.store(true, Ordering::SeqCst);
    }
    // One still waiting has nothing to stop, so it ends here.
    let waiting = lock_queue().take(|item| item.id == id);
    if let Some(item) = waiting {
        TRANSFERS.remove(&item.id);
        (item.emit)(TransferEvent::Cancelled { id: item.id });
    }
}

/// The conflict transfer `id` met was answered. Unless `keep` (a Replace goes on
/// from them), the whole downloads it kept for that answer are removed now, not
/// at exit. One another copy has taken over since is left to it.
#[tauri::command]
pub fn sftp_conflict_answered(id: String, keep: bool) {
    let Some((_, kept)) = KEPT_FOR_ANSWER.remove(&id) else {
        return;
    };
    if keep {
        return;
    }
    for (key, staged) in kept {
        if PARTIALS
            .remove_if(&key, |_, p| p.staged == staged)
            .is_some()
        {
            forget_staged(&staged);
        }
    }
}

/// Stop every transfer, running or waiting: the page that started them was
/// reloaded, and the new one could neither show nor cancel them.
pub fn cancel_all() {
    let ids: Vec<String> = TRANSFERS.iter().map(|entry| entry.key().clone()).collect();
    for id in ids {
        sftp_cancel_transfer(id);
    }
}

/// What is waiting for a worker, oldest first, and how many workers there are.
/// A worker only ends when nothing is waiting, so all of them are busy.
struct WorkQueue<T> {
    waiting: VecDeque<T>,
    workers: usize,
}

impl<T> WorkQueue<T> {
    fn new() -> Self {
        Self {
            waiting: VecDeque::new(),
            workers: 0,
        }
    }

    /// Add an item. True means the caller must start a worker for it.
    fn push(&mut self, item: T) -> bool {
        self.waiting.push_back(item);
        self.claim_worker()
    }

    fn claim_worker(&mut self) -> bool {
        let room = self.workers < MAX_ACTIVE;
        if room {
            self.workers += 1;
        }
        room
    }

    /// The next item for a worker that is free. `None` ends that worker.
    fn next(&mut self) -> Option<T> {
        let item = self.waiting.pop_front();
        if item.is_none() {
            self.workers -= 1;
        }
        item
    }

    fn take(&mut self, matches: impl Fn(&T) -> bool) -> Option<T> {
        let position = self.waiting.iter().position(matches)?;
        self.waiting.remove(position)
    }
}

struct Queued {
    id: String,
    input: TransferInput,
    /// The browsing session it was asked from.
    pane: Option<String>,
    cancel: Arc<AtomicBool>,
    emit: Emit,
}

fn lock_queue() -> MutexGuard<'static, WorkQueue<Queued>> {
    QUEUE.lock().unwrap_or_else(|e| e.into_inner())
}

/// A worker's place, given back if a transfer panics: the queue must go on.
struct WorkerPlace {
    ended: bool,
}

impl Drop for WorkerPlace {
    fn drop(&mut self) {
        if self.ended {
            return;
        }
        let replace = {
            let mut queue = lock_queue();
            queue.workers -= 1;
            !queue.waiting.is_empty() && queue.claim_worker()
        };
        if replace {
            thread::spawn(run_worker);
        }
    }
}

fn run_worker() {
    let mut place = WorkerPlace { ended: false };
    let mut session = None;
    loop {
        let Some(item) = lock_queue().next() else {
            place.ended = true;
            if let Some(session) = session {
                keep(session);
            }
            return;
        };
        session = run_transfer(item, session);
    }
}

/// A session a worker holds between transfers. Only this worker's thread ever
/// touches it: libssh2 sessions are not safe to share.
struct TransferSession {
    connection_id: String,
    /// The pane it was made for, and serves: the connection may be edited to
    /// another server, and only a pane opened since is on that one.
    pane: Option<String>,
    sftp: Remote,
    /// Kept with the channel they describe, for the transfers it serves next.
    answers: SyncAnswers,
    /// Keeps the session open for `sftp`; dropped after it.
    ssh: ConnectedSession,
}

/// Logins of workers that ended, with when they did: one per pane.
struct Kept {
    logins: Vec<(TransferSession, Instant)>,
    /// `end_kept_logins` is running.
    watched: bool,
}

fn lock_kept() -> MutexGuard<'static, Kept> {
    KEPT.lock().unwrap_or_else(|e| e.into_inner())
}

/// Closing a session talks to its server, which may be gone: never on the
/// caller's time.
fn close_aside(sessions: Vec<(TransferSession, Instant)>) {
    if sessions.is_empty() {
        return;
    }
    thread::spawn(move || {
        for (session, _) in &sessions {
            session.ssh.session.set_timeout(TIDY_TIMEOUT_MS);
        }
        drop(sessions);
    });
}

/// Keep a worker's login for the next copy while its pane is open.
fn keep(session: TransferSession) {
    let now = Instant::now();
    let mut kept = lock_kept();
    // Looked at under the lock: a pane that closes takes its login out after.
    let wanted = session.pane.as_deref().is_some_and(is_open)
        && kept
            .logins
            .iter()
            .all(|(other, _)| other.pane != session.pane);
    if !wanted {
        drop(kept);
        close_aside(vec![(session, now)]);
        return;
    }
    kept.logins.push((session, now));
    if !std::mem::replace(&mut kept.watched, true) {
        thread::spawn(end_kept_logins);
    }
}

/// Closes each kept login when its time is up, and ends with the last.
fn end_kept_logins() {
    loop {
        let old = take_logins(|_, since| since.elapsed() >= KEEP_LOGIN);
        close_aside(old);
        let next = {
            let mut kept = lock_kept();
            let next = kept.logins.iter().map(|(_, since)| *since).min();
            kept.watched = next.is_some();
            next
        };
        let Some(since) = next else { return };
        thread::sleep(KEEP_LOGIN.saturating_sub(since.elapsed()));
    }
}

fn take_logins(
    wanted: impl Fn(&TransferSession, &Instant) -> bool,
) -> Vec<(TransferSession, Instant)> {
    let mut kept = lock_kept();
    let (taken, left) = std::mem::take(&mut kept.logins)
        .into_iter()
        .partition(|(session, since)| wanted(session, since));
    kept.logins = left;
    taken
}

/// Close the login kept for the pane `pane`, which is gone.
pub(super) fn drop_kept(pane: &str) {
    close_aside(take_logins(|session, _| {
        session.pane.as_deref() == Some(pane)
    }));
}

/// The login kept for this transfer's pane, if its server still answers.
fn take_kept(item: &Queued) -> Option<TransferSession> {
    let (session, since) = take_logins(|session, _| serves(session, item)).pop()?;
    if still_answers(&session.sftp) {
        return Some(session);
    }
    close_aside(vec![(session, since)]);
    None
}

fn serves(session: &TransferSession, item: &Queued) -> bool {
    session.pane == item.pane && session.connection_id == item.input.connection_id
}

fn open_session(item: &Queued) -> Result<TransferSession, Stop> {
    let Queued { input, cancel, .. } = item;
    let (data, conn) = find_connection(&input.connection_id)?;
    let ssh = connect_unless_cancelled(data, conn, "Transferring files", &|| {
        cancel.load(Ordering::SeqCst)
    })?
    .ok_or(Stop::Cancelled)?;
    #[cfg(test)]
    LOGINS.fetch_add(1, Ordering::SeqCst);
    let sftp = open_channel(&ssh.session, CALL_TIMEOUT_MS)?;
    Ok(TransferSession {
        connection_id: input.connection_id.clone(),
        pane: item.pane.clone(),
        sftp,
        answers: SyncAnswers::new(),
        ssh,
    })
}

/// Call after a failure, before anything tidies up or a session closes: on a
/// dead link each of those calls would wait out its whole limit. Any other
/// failure leaves the link working, so tidying keeps the time it needs.
pub(crate) fn limit_tidying(limit: &impl CallLimit) {
    if limit.last_error().is_some_and(|e| connection_failed(&e)) {
        limit.set_timeout(TIDY_TIMEOUT_MS);
    }
}

/// Run a call that ends a file under the longer limit.
pub(crate) fn with_finish_limit<T, E>(
    limit: &impl CallLimit,
    finish: impl FnOnce() -> Result<T, E>,
) -> Result<T, E> {
    let usual = limit.timeout();
    limit.set_timeout(FINISH_TIMEOUT_MS);
    let result = finish();
    limit.set_timeout(usual);
    if result.is_err() {
        limit_tidying(limit);
    }
    result
}

/// Run one transfer to its end and report how it went. Returns the session
/// if the next transfer may use it.
fn run_transfer(item: Queued, session: Option<TransferSession>) -> Option<TransferSession> {
    let (ended, session) = copy_item(&item, session);
    let Queued {
        id, input, emit, ..
    } = item;
    let Ended {
        outcome,
        bytes,
        files,
        skipped,
        kept,
        mut notes,
    } = ended;
    let notes_dropped = cap_notes(&mut notes);
    TRANSFERS.remove(&id);
    let event = match outcome {
        Ok(target) => {
            log_local(
                "info",
                "sftp",
                format!(
                    "{}: {} file(s), {} bytes, to {}",
                    input.source, files, bytes, target
                ),
            );
            TransferEvent::Done {
                id,
                bytes,
                files,
                skipped,
                notes,
                notes_dropped,
                kept,
                target,
            }
        }
        Err(Stop::Cancelled) => TransferEvent::Cancelled { id },
        Err(Stop::Conflict {
            target,
            target_is_dir,
        }) => TransferEvent::Conflict {
            id,
            target,
            target_is_dir,
        },
        Err(Stop::Failed(error)) => {
            log_local("error", "sftp", format!("{}: {}", input.source, error));
            TransferEvent::Failed {
                id,
                error: error.into(),
            }
        }
    };
    emit(event);
    session
}

/// Keep the first [`MAX_NOTES`] notes, so a tree of unusable names cannot
/// flood one event, and say how many went.
fn cap_notes(notes: &mut Vec<String>) -> u64 {
    let dropped = notes.len().saturating_sub(MAX_NOTES);
    notes.truncate(MAX_NOTES);
    dropped as u64
}

/// How a transfer went, with its last counts.
struct Ended {
    outcome: Result<String, Stop>,
    bytes: u64,
    files: u64,
    skipped: u64,
    kept: u64,
    notes: Vec<String>,
}

/// Copy on the session given, if it is for this pane, else on the one kept for it, else a small file on the pane's, else on a new one. A copy that
/// stopped partway may have left its session in any state, so only one that
/// ended cleanly hands its session on.
fn copy_item(item: &Queued, previous: Option<TransferSession>) -> (Ended, Option<TransferSession>) {
    let mut run = Run::new(&item.id, &item.cancel, item.emit.clone());
    if let Err(stop) = run.check() {
        return (run.end(Err(stop)), previous);
    }
    let input = &item.input;
    let mut ready = None;
    if let Some(session) = previous {
        if serves(&session, item) {
            ready = Some(session);
        } else {
            keep(session);
        }
    }
    ready = ready.or_else(|| take_kept(item));
    if ready.is_none() {
        if let Some(ended) = copy_over_pane(item) {
            return (ended, None);
        }
    }
    let mut session = match ready.map_or_else(|| open_session(item), Ok) {
        Ok(session) => session,
        Err(stop) => return (run.end(Err(stop)), None),
    };
    let outcome = copy_on(&session.sftp, &mut session.answers, input, &mut run);
    let clean = ended_cleanly(&outcome);
    (run.end(outcome), clean.then_some(session))
}

/// Copy one small file on the session of the pane it was asked from. `None`
/// when that cannot be, with nothing done: see `with_idle_browser`.
fn copy_over_pane(item: &Queued) -> Option<Ended> {
    let pane = item.pane.as_deref()?;
    let small = |is_file: bool, size: u64| is_file && size <= PANE_COPY_BYTES;
    let upload = item.input.direction == TransferDirection::Upload;
    if upload
        && !fs::metadata(&item.input.source).is_ok_and(|meta| small(meta.is_file(), meta.len()))
    {
        return None;
    }
    let (id, input) = (item.id.clone(), item.input.clone());
    let (cancel, emit) = (item.cancel.clone(), item.emit.clone());
    with_idle_browser(pane, &item.input.connection_id, move |browser| {
        if !upload {
            match browser.sftp.stat(Path::new(&input.source)) {
                Ok(stat) if small(stat.is_file(), stat.size.unwrap_or(u64::MAX)) => {}
                Err(e) if super::transport_failed(&e) => {
                    browser.stale_reply.set(true);
                    return Ok(None);
                }
                _ => return Ok(None),
            }
        }
        let mut run = Run::new(&id, &cancel, emit);
        let answers = &mut browser.answers.borrow_mut();
        let outcome = copy_on(&browser.sftp, answers, &input, &mut run);
        if !ended_cleanly(&outcome) {
            browser.stale_reply.set(true);
        }
        Ok(Some(run.end(outcome)))
    })?
    .ok()?
}

fn ended_cleanly(outcome: &Result<String, Stop>) -> bool {
    matches!(outcome, Ok(_) | Err(Stop::Conflict { .. }))
}

fn copy_on(
    sftp: &Remote,
    answers: &mut SyncAnswers,
    input: &TransferInput,
    run: &mut Run<'_>,
) -> Result<String, Stop> {
    let outcome = match input.direction {
        TransferDirection::Upload => run_upload(sftp, answers, input, run),
        TransferDirection::Download => run_download(sftp, input, run),
    };
    if !ended_cleanly(&outcome) {
        limit_tidying(sftp);
    }
    outcome
}

/// A transfer's counters and the way to report them.
struct Run<'a> {
    id: &'a str,
    cancel: &'a AtomicBool,
    emit: Emit,
    bytes_done: u64,
    bytes_total: u64,
    files_done: u64,
    files_total: u64,
    skipped: u64,
    /// Files already there that `AddMissing` left as they were.
    kept: u64,
    notes: Vec<String>,
    last_report: Option<Instant>,
}

impl<'a> Run<'a> {
    fn new(id: &'a str, cancel: &'a AtomicBool, emit: Emit) -> Self {
        Self {
            id,
            cancel,
            emit,
            bytes_done: 0,
            bytes_total: 0,
            files_done: 0,
            files_total: 0,
            skipped: 0,
            kept: 0,
            notes: Vec::new(),
            last_report: None,
        }
    }

    fn end(self, outcome: Result<String, Stop>) -> Ended {
        Ended {
            outcome,
            bytes: self.bytes_done,
            files: self.files_done,
            skipped: self.skipped,
            kept: self.kept,
            notes: self.notes,
        }
    }

    fn check(&self) -> Result<(), Stop> {
        if self.cancel.load(Ordering::SeqCst) {
            Err(Stop::Cancelled)
        } else {
            Ok(())
        }
    }

    fn begin(&mut self, plan: &Plan) {
        self.bytes_total = plan.bytes;
        self.files_total = plan.files;
        self.skipped = plan.skipped;
        self.notes.extend(plan.notes.iter().cloned());
        self.report();
    }

    fn report(&mut self) {
        self.last_report = Some(Instant::now());
        (self.emit)(TransferEvent::Progress {
            id: self.id.to_string(),
            bytes_done: self.bytes_done,
            bytes_total: self.bytes_total,
            files_done: self.files_done,
            files_total: self.files_total,
        });
    }

    /// Report unless the last report was too recent. `Done` carries the final
    /// counts, so a change that goes unreported here is never lost.
    fn report_when_due(&mut self) {
        let due = self
            .last_report
            .is_none_or(|last| last.elapsed() >= PROGRESS_INTERVAL);
        if due {
            self.report();
        }
    }

    fn on_chunk(&mut self, bytes: usize) -> Result<(), Stop> {
        self.bytes_done += bytes as u64;
        self.report_when_due();
        self.check()
    }

    /// A file carried on from a cut copy: what that copy wrote counts as done.
    fn resume_from(&mut self, bytes: u64) {
        self.bytes_done += bytes;
        self.report();
    }

    /// A planned file that will not be copied leaves the totals.
    fn leave_out(&mut self, size: u64) {
        self.bytes_total = self.bytes_total.saturating_sub(size);
        self.files_total = self.files_total.saturating_sub(1);
    }

    fn finish_file(&mut self) {
        self.files_done += 1;
        self.report_when_due();
    }
}

/// Copy `source` to `target` in fixed-size chunks, calling `on_chunk` after
/// each, which stops the copy by returning an error.
pub(crate) fn copy_stream(
    source: &mut dyn Read,
    target: &mut dyn Write,
    on_chunk: &mut dyn FnMut(usize) -> Result<(), Stop>,
) -> Result<(), Stop> {
    copy_chunks(source, target, on_chunk, CHUNK_BYTES)
}

/// `copy_stream` for an SFTP file: the chunk starts small, so a slow link is
/// treated as it always was, and grows for as long as the link keeps up.
fn copy_stream_growing(
    source: &mut dyn Read,
    target: &mut dyn Write,
    on_chunk: &mut dyn FnMut(usize) -> Result<(), Stop>,
) -> Result<(), Stop> {
    copy_chunks(source, target, on_chunk, MAX_CHUNK_BYTES)
}

fn copy_chunks(
    source: &mut dyn Read,
    target: &mut dyn Write,
    on_chunk: &mut dyn FnMut(usize) -> Result<(), Stop>,
    max_chunk: usize,
) -> Result<(), Stop> {
    let mut buffer = vec![0u8; CHUNK_BYTES];
    loop {
        let started = Instant::now();
        let read = match source.read(&mut buffer) {
            Ok(0) => return Ok(()),
            Ok(read) => read,
            Err(e) if e.kind() == ErrorKind::Interrupted => continue,
            Err(e) => return Err(Stop::Failed(format!("Reading failed: {}", e))),
        };
        target
            .write_all(&buffer[..read])
            .map_err(|e| Stop::Failed(format!("Writing failed: {}", e)))?;
        on_chunk(read)?;
        let size = next_chunk(buffer.len(), read, started.elapsed(), max_chunk);
        buffer.resize(size, 0);
    }
}

/// Upload `source` with up to `max` bytes sent and not confirmed. libssh2's write
/// sends what is new in the buffer it is given, waits for the oldest piece
/// (30 KB) to be confirmed and returns its size; the rest must be offered again,
/// so what is confirmed goes from the front and new bytes join at the end. The
/// window starts small and follows the link, as a chunk does. `on_chunk` hears of
/// confirmed bytes only.
fn copy_windowed(
    source: &mut dyn Read,
    target: &mut dyn Write,
    on_chunk: &mut dyn FnMut(usize) -> Result<(), Stop>,
    max: usize,
) -> Result<(), Stop> {
    let mut window: Vec<u8> = Vec::new();
    // The bytes before this one are confirmed. Taken out now and then, not each time.
    let mut first = 0;
    let mut size = CHUNK_BYTES;
    let mut at_end = false;
    let (mut confirmed, mut started) = (0, Instant::now());
    loop {
        if first >= size {
            window.drain(..first);
            first = 0;
        }
        // No more than a chunk: one call must get what is new out within its limit.
        let room = size.saturating_sub(window.len() - first).min(CHUNK_BYTES);
        if !at_end && room > 0 {
            let held = window.len();
            window.resize(held + room, 0);
            let read = match source.read(&mut window[held..]) {
                Ok(read) => read,
                Err(e) if e.kind() == ErrorKind::Interrupted => {
                    window.truncate(held);
                    continue;
                }
                Err(e) => {
                    send_rest(target, &window[first..held]);
                    return Err(Stop::Failed(format!("Reading failed: {}", e)));
                }
            };
            window.truncate(held + read);
            at_end = read == 0;
        }
        if first == window.len() {
            return Ok(());
        }
        let sent = match target.write(&window[first..]) {
            // 0 when the oldest piece went out in part: there is more to send.
            Ok(sent) => sent,
            Err(e) if e.kind() == ErrorKind::Interrupted => continue,
            Err(e) => return Err(Stop::Failed(format!("Writing failed: {}", e))),
        };
        first += sent;
        if let Err(stop) = on_chunk(sent) {
            send_rest(target, &window[first..]);
            return Err(stop);
        }
        confirmed += sent;
        if confirmed >= size {
            size = next_chunk(size, size, started.elapsed(), max);
            (confirmed, started) = (0, Instant::now());
        }
    }
}

/// Get out what a write was offered and has not confirmed. It may be partly
/// sent, and the server would take the next call for the rest of it.
fn send_rest(target: &mut dyn Write, mut rest: &[u8]) {
    while !rest.is_empty() {
        match target.write(rest) {
            Ok(sent) => rest = &rest[sent..],
            Err(e) if e.kind() == ErrorKind::Interrupted => {}
            Err(_) => return,
        }
    }
}

/// The next chunk's size, after `read` bytes of a `size` chunk took `took`. A
/// short read says nothing about the link, so only a slow one changes the size.
fn next_chunk(size: usize, read: usize, took: Duration, max_chunk: usize) -> usize {
    if took > SHRINK_OVER {
        (size / 2).max(CHUNK_BYTES)
    } else if took < GROW_UNDER && read == size {
        (size * 2).min(max_chunk)
    } else {
        size
    }
}

// ---------------------------------------------------------------------
// What to copy
// ---------------------------------------------------------------------

/// `rel` is the `/`-joined path below the transferred entry: empty for the
/// entry itself. Every component has passed a name check.
#[derive(Debug, PartialEq)]
enum PlanItem {
    Dir {
        rel: String,
        mode: Option<u32>,
    },
    File {
        rel: String,
        mode: Option<u32>,
        size: u64,
        /// Modification time, in seconds since 1970, as the walk read it.
        mtime: Option<u64>,
    },
}

/// Walked before anything is written, so progress has totals to report and
/// the walk's failures cost nothing.
#[derive(Debug, Default)]
struct Plan {
    items: Vec<PlanItem>,
    bytes: u64,
    files: u64,
    skipped: u64,
    /// Why some of `skipped` were left out.
    notes: Vec<String>,
}

impl Plan {
    /// Leave out an entry of the folder `rel` whose name cannot be used
    /// `there`, saying so with the name made printable.
    fn skip_name(&mut self, rel: &str, name: &std::ffi::OsStr, there: &str) {
        self.skipped += 1;
        let name = name.to_string_lossy().escape_debug().to_string();
        self.notes.push(format!(
            "{} was skipped: its name cannot be used {there}",
            join_rel(rel, &name)
        ));
    }

    fn add_file(&mut self, rel: String, size: u64, mode: Option<u32>, mtime: Option<u64>) {
        self.items.push(PlanItem::File {
            rel,
            mode,
            size,
            mtime,
        });
        self.bytes += size;
        self.files += 1;
    }
}

/// A file copied with many others at once: see [`Plan::split_small`].
#[derive(Debug, Clone, PartialEq)]
struct SmallFile {
    rel: String,
    mode: Option<u32>,
    size: u64,
    mtime: Option<u64>,
}

/// The biggest file worth copying beside others. A failure costs no more than
/// copying it again, so it is never gone on with from its middle.
const SMALL_FILE_BYTES: u64 = 4 * PIECE as u64;

impl Plan {
    /// Take out the small files of a folder, to go after the rest, many at once.
    /// Left in: one whose name another entry has but for case or accents, which
    /// has to be looked at once its twin is there. None are taken from a tree with
    /// a folder that is made read-only once it is full.
    fn split_small(mut self) -> (Self, Vec<SmallFile>) {
        let sealed = self.items.iter().any(
            |item| matches!(item, PlanItem::Dir { mode, .. } if lacks_owner_bits(*mode).is_some()),
        );
        if sealed {
            return (self, Vec::new());
        }
        let clashes = CaseClashes::new(&self);
        let mut small = Vec::new();
        let all = std::mem::take(&mut self.items);
        for item in all {
            match item {
                PlanItem::File {
                    rel,
                    mode,
                    size,
                    mtime,
                } if !rel.is_empty()
                    && size <= SMALL_FILE_BYTES
                    && !clashes.watched.contains(&folded(&rel)) =>
                {
                    small.push(SmallFile {
                        rel,
                        mode,
                        size,
                        mtime,
                    });
                }
                item => self.items.push(item),
            }
        }
        (self, small)
    }
}

/// The folder part of a `rel`, empty for the top one.
fn folder_of(rel: &str) -> &str {
    rel.rsplit_once('/').map_or("", |(folder, _)| folder)
}

/// Whether `rel` is inside the folder `dir` (not `dir` itself).
fn is_under(rel: &str, dir: &str) -> bool {
    dir.is_empty()
        || rel
            .strip_prefix(dir)
            .is_some_and(|rest| rest.starts_with('/'))
}

fn join_rel(rel: &str, name: &str) -> String {
    if rel.is_empty() {
        name.to_string()
    } else {
        format!("{}/{}", rel, name)
    }
}

fn local_under(root: &Path, rel: &str) -> PathBuf {
    if rel.is_empty() {
        return root.to_path_buf();
    }
    rel.split('/')
        .fold(root.to_path_buf(), |path, part| path.join(part))
}

fn remote_under(root: &str, rel: &str) -> String {
    if rel.is_empty() {
        root.to_string()
    } else {
        join_remote(root, rel)
    }
}

pub(crate) fn file_mode(meta: &fs::Metadata) -> Option<u32> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        Some(meta.permissions().mode())
    }
    #[cfg(not(unix))]
    {
        let _ = meta;
        None
    }
}

/// The mode a new folder starts with: the source's, plus what its owner needs
/// to fill it, as `scp -r` does for a read-only source. The system's umask
/// still applies, so a copy is never more open than this machine allows.
fn new_folder_mode(source: u32) -> u32 {
    (source & 0o777) | 0o700
}

/// A source mode whose owner bits `new_folder_mode` had to add.
fn lacks_owner_bits(source: Option<u32>) -> Option<u32> {
    source.filter(|mode| mode & 0o700 != 0o700)
}

/// A filled folder's final mode: the source's owner bits, with the group and
/// other bits its creation left.
fn sealed_folder_mode(created: u32, source: u32) -> u32 {
    super::permission_bits(created) & !(0o700 & !source)
}

/// Every folder of a walk starts here: the walk may be cancelled, or too deep.
fn enter_folder(
    dir: impl std::fmt::Display,
    cancel: &AtomicBool,
    depth: usize,
) -> Result<(), Stop> {
    if cancel.load(Ordering::SeqCst) {
        return Err(Stop::Cancelled);
    }
    if depth > MAX_DEPTH {
        return Err(Stop::Failed(format!(
            "{} is nested too deeply to transfer",
            dir
        )));
    }
    Ok(())
}

/// The entry the user picked is followed if it is a symlink, as `scp` does.
/// Inside a folder symlinks are skipped: following them could leave the
/// tree or go round in a loop.
/// Fail now for a source the plan could not read, rather than after asking
/// whether to replace the target.
/// Whether `source` is a folder, once it is known to be readable.
fn readable_local(source: &Path) -> Result<bool, String> {
    let unreadable = |e: std::io::Error| format!("Could not read {}: {}", source.display(), e);
    let is_dir = fs::metadata(source).map_err(unreadable)?.is_dir();
    if is_dir {
        fs::read_dir(source).map_err(unreadable)?;
    }
    Ok(is_dir)
}

/// [`readable_local`] for a server path.
fn readable_remote(sftp: &Remote, source: &str) -> Result<bool, String> {
    let unreadable = |e: ssh2::Error| call_error("Could not read", source, &e);
    let is_dir = sftp.stat(Path::new(source)).map_err(unreadable)?.is_dir();
    if is_dir {
        sftp.open_and_close(Path::new(source), OpenFlags::READ, 0, OpenType::Dir)
            .map_err(unreadable)?;
    }
    Ok(is_dir)
}

fn plan_local(root: &Path, cancel: &AtomicBool) -> Result<Plan, Stop> {
    let meta =
        fs::metadata(root).map_err(|e| format!("Could not read {}: {}", root.display(), e))?;
    let mut plan = Plan::default();
    if meta.is_file() {
        plan.add_file(String::new(), meta.len(), file_mode(&meta), None);
    } else if meta.is_dir() {
        plan.items.push(PlanItem::Dir {
            rel: String::new(),
            mode: file_mode(&meta),
        });
        walk_local(root, "", &mut plan, cancel, 0)?;
    } else {
        return Err(Stop::Failed(format!(
            "{} is neither a file nor a folder",
            root.display()
        )));
    }
    Ok(plan)
}

fn walk_local(
    dir: &Path,
    rel: &str,
    plan: &mut Plan,
    cancel: &AtomicBool,
    depth: usize,
) -> Result<(), Stop> {
    enter_folder(dir.display(), cancel, depth)?;
    let entries =
        fs::read_dir(dir).map_err(|e| format!("Could not read {}: {}", dir.display(), e))?;
    for entry in entries {
        let entry = entry.map_err(|e| format!("Could not read {}: {}", dir.display(), e))?;
        let file_name = entry.file_name();
        let Some(name) = file_name
            .to_str()
            .filter(|n| validate_remote_name(n).is_ok())
        else {
            plan.skip_name(rel, &file_name, "on the server");
            continue;
        };
        // `DirEntry::metadata` describes a symlink itself.
        let meta = entry
            .metadata()
            .map_err(|e| format!("Could not read {}: {}", entry.path().display(), e))?;
        let child = join_rel(rel, name);
        if meta.is_dir() {
            plan.items.push(PlanItem::Dir {
                rel: child.clone(),
                mode: file_mode(&meta),
            });
            walk_local(&entry.path(), &child, plan, cancel, depth + 1)?;
        } else if meta.is_file() {
            plan.add_file(child, meta.len(), file_mode(&meta), None);
        } else {
            plan.skipped += 1;
        }
    }
    Ok(())
}

fn plan_remote(sftp: &Remote, root: &str, cancel: &AtomicBool) -> Result<Plan, Stop> {
    let stat = sftp
        .stat(Path::new(root))
        .map_err(|e| call_error("Could not read", root, &e))?;
    let mut plan = Plan::default();
    if stat.is_file() {
        plan.add_file(String::new(), stat.size.unwrap_or(0), stat.perm, stat.mtime);
    } else if stat.is_dir() {
        plan.items.push(PlanItem::Dir {
            rel: String::new(),
            mode: stat.perm,
        });
        walk_remote(sftp, root, "", &mut plan, cancel, 0)?;
    } else {
        return Err(Stop::Failed(format!(
            "{} is neither a file nor a folder",
            root
        )));
    }
    Ok(plan)
}

fn walk_remote(
    sftp: &Remote,
    dir: &str,
    rel: &str,
    plan: &mut Plan,
    cancel: &AtomicBool,
    depth: usize,
) -> Result<(), Stop> {
    enter_folder(dir, cancel, depth)?;
    let entries = read_remote_dir(sftp, dir, Some(cancel)).map_err(|e| {
        match cancel.load(Ordering::SeqCst) {
            true => Stop::Cancelled,
            false => Stop::Failed(call_error("Could not read", dir, &e)),
        }
    })?;
    let mut named = Vec::new();
    for (name, stat) in entries {
        // These names become files on this machine, so one a server made up
        // to reach outside the target folder stops here.
        match name.to_str().filter(|n| safe_local_name(n)) {
            Some(name) => named.push((name.to_string(), stat)),
            None => plan.skip_name(rel, name.as_os_str(), "on this computer"),
        }
    }
    // A link is skipped. A server refusing `lstat` is taken at its listing's
    // word, as before.
    let folders: Vec<String> = named
        .iter()
        .filter(|(_, stat)| stat.is_dir())
        .map(|(name, _)| join_remote(dir, name))
        .collect();
    let links: HashSet<String> = pipeline::folders_themselves(sftp, &folders)
        .map_err(|e| call_error("Could not read", dir, &e))?
        .into_iter()
        .zip(folders)
        .filter(|(own, _)| matches!(own, Ok(false)))
        .map(|(_, path)| path)
        .collect();
    for (name, stat) in named {
        let child = join_rel(rel, &name);
        let path = join_remote(dir, &name);
        if stat.is_dir() && links.contains(&path) {
            plan.skipped += 1;
        } else if stat.is_dir() {
            plan.items.push(PlanItem::Dir {
                rel: child.clone(),
                mode: stat.perm,
            });
            walk_remote(sftp, &path, &child, plan, cancel, depth + 1)?;
        } else if stat.is_file() {
            plan.add_file(child, stat.size.unwrap_or(0), stat.perm, stat.mtime);
        } else {
            plan.skipped += 1;
        }
    }
    Ok(())
}

/// Go through a plan in order on either side: `ensure_dir` says where a folder
/// is and whether it had to be created, or `None` when it left the folder out
/// (what it holds goes with it), `copy_file` whether it copied the file or
/// left it out, and `seal` gives a created folder its final mode once
/// everything is in.
fn carry_out<'a, P>(
    run: &mut Run<'a>,
    plan: &Plan,
    mut ensure_dir: impl FnMut(&mut Run<'a>, &str, Option<u32>) -> Result<Option<(P, bool)>, Stop>,
    mut copy_file: impl FnMut(&mut Run<'a>, &str, Option<u32>, Option<u64>, u64) -> Result<bool, Stop>,
    seal: impl Fn(&P, u32) -> Result<(), String>,
) -> Result<(), Stop> {
    run.begin(plan);
    let mut to_seal = Vec::new();
    // A folder's entries follow it in the plan, so one prefix is enough.
    let mut left_out: Option<&str> = None;
    for item in &plan.items {
        run.check()?;
        let (PlanItem::Dir { rel, .. } | PlanItem::File { rel, .. }) = item;
        if left_out.is_some_and(|dir| is_under(rel, dir)) {
            if let PlanItem::File { size, .. } = item {
                run.leave_out(*size);
            }
            continue;
        }
        match item {
            PlanItem::Dir { rel, mode } => {
                let Some((path, created)) = ensure_dir(run, rel, *mode)? else {
                    left_out = Some(rel);
                    continue;
                };
                if created {
                    to_seal.extend(lacks_owner_bits(*mode).map(|source| (path, source)));
                }
            }
            PlanItem::File {
                rel,
                mode,
                size,
                mtime,
            } => {
                if copy_file(run, rel, *mode, *mtime, *size)? {
                    run.finish_file();
                } else {
                    run.leave_out(*size);
                }
            }
        }
    }
    // Deepest first: a parent that loses its owner's access would block the rest.
    for (path, source) in to_seal.iter().rev() {
        seal(path, *source)?;
    }
    Ok(())
}

// ---------------------------------------------------------------------
// Upload
// ---------------------------------------------------------------------

fn run_upload(
    sftp: &Remote,
    answers: &mut SyncAnswers,
    input: &TransferInput,
    run: &mut Run<'_>,
) -> Result<String, Stop> {
    let source = Path::new(&input.source);
    let name = local_entry_name(source)?;
    validate_remote_name(name)?;
    let mut target = join_remote(&input.target_dir, name);
    let is_dir = readable_local(source)?;

    // Before the plan: asking costs one call, a folder's plan may cost minutes.
    let found = missing_or(sftp.lstat(Path::new(&target)))
        .map_err(|e| call_error("Could not read", &target, &e))?;
    let free = found.is_none() || input.on_conflict == OnConflict::KeepBoth;
    if let Some(existing) = found {
        if input.on_conflict == OnConflict::KeepBoth {
            target = free_name(name, is_dir, |candidate| {
                let path = join_remote(&input.target_dir, candidate);
                missing_or(sftp.lstat(Path::new(&path)))
                    .map(|found| found.is_some())
                    .map_err(|e| call_error("Could not read", &path, &e))
            })
            .map(|free| join_remote(&input.target_dir, &free))?;
        } else if input.on_conflict == OnConflict::Ask {
            // A link to a folder takes a folder's files in, as the folder would.
            let target_is_dir = existing.is_dir()
                || (existing.file_type().is_symlink()
                    && missing_or(sftp.stat(Path::new(&target)))
                        .map_err(|e| call_error("Could not follow", &target, &e))?
                        .is_some_and(|stat| stat.is_dir()));
            return Err(Stop::Conflict {
                target,
                target_is_dir,
            });
        }
    }
    let plan = plan_local(source, run.cancel)?;

    upload_plan(
        sftp,
        answers,
        source,
        plan,
        &target,
        run,
        input.on_conflict,
        free,
        Some(input.connection_id.as_str()),
    )?;
    Ok(target)
}

/// With `Ask` or `KeepBoth`, `target` was free when looked at: what takes the
/// name meanwhile, another upload to it say, is asked about rather than replaced.
/// `free` says it was just looked at and free, which saves asking again.
#[allow(clippy::too_many_arguments)]
fn upload_plan(
    sftp: &Remote,
    answers: &mut SyncAnswers,
    source: &Path,
    plan: Plan,
    target: &str,
    run: &mut Run<'_>,
    on_conflict: OnConflict,
    free: bool,
    resume_for: Option<&str>,
) -> Result<(), Stop> {
    let clashes = RefCell::new(CaseClashes::new(&plan));
    let (plan, small) = plan.split_small();
    let answers = RefCell::new(answers);
    // Folders left out, with what they hold.
    let left_out = RefCell::new(Vec::new());
    let replace = !matches!(on_conflict, OnConflict::Ask | OnConflict::KeepBoth);
    // Folders this upload created, where nothing can have a file's name yet.
    let new_folders = RefCell::new(HashSet::new());
    let keep_existing = on_conflict == OnConflict::AddMissing;
    let taken = |target_is_dir| Stop::Conflict {
        target: target.to_string(),
        target_is_dir,
    };
    // The spelling this upload wrote, when something at `path` may be that
    // entry under the name `rel`, which `folded` takes for the same.
    let twin_of = |rel: &str, path: &str| -> Result<Option<String>, String> {
        let Some(first) = clashes.borrow().twin_of(rel).map(str::to_string) else {
            return Ok(None);
        };
        let found = missing_or(sftp.lstat(Path::new(path)))
            .map_err(|e| call_error("Could not read", path, &e))?
            .is_some();
        let listed = |rel: &str| listed_exactly(sftp, target, rel);
        Ok((found && !kept_apart(listed, rel, &first)?).then_some(first))
    };
    let copy_one = |run: &mut Run<'_>, rel: &str, mode: Option<u32>, size: u64| {
        let local = local_under(source, rel);
        let mut file = fs::File::open(&local)
            .map_err(|e| format!("Could not read {}: {}", local.display(), e))?;
        let times = file.metadata().ok().as_ref().and_then(source_times);
        let path = remote_under(target, rel);
        if let Some(first) = twin_of(rel, &path)? {
            run.skipped += 1;
            run.notes.push(format!(
                "{rel} was skipped: the server took it for {first}, which differs only by {}",
                difference(rel, &first)
            ));
            return Ok(false);
        }
        let folder = rel.rsplit_once('/').map_or("", |(folder, _)| folder);
        let nothing_there = if rel.is_empty() {
            free
        } else {
            new_folders.borrow().contains(folder)
        };
        let destination = if nothing_there {
            RemoteTarget {
                path: path.clone(),
                existing: None,
            }
        } else {
            RemoteTarget::resolve(sftp, &path)?
        };
        let unchanged = on_conflict == OnConflict::ReplaceChanged
            && destination.existing.as_ref().is_some_and(|there| {
                same_file(
                    (size, times.map(|(_, mtime)| mtime)),
                    (there.size, there.mtime),
                )
            });
        if unchanged {
            // Its twin by case must not replace it.
            clashes.borrow_mut().record(rel);
            run.kept += 1;
            return Ok(false);
        }
        if keep_existing && destination.existing.is_some() {
            run.kept += 1;
            return Ok(false);
        }
        // Add missing never replaces: what took the name meanwhile is kept too.
        let place_new = keep_existing || (rel.is_empty() && !replace);
        if place_new && destination.existing.is_some() {
            return Err(taken(false));
        }
        // A copy of this file a failure cut short goes on where it stopped.
        let resumable = resume_for.zip(file.metadata().ok().as_ref().and_then(fingerprint));
        let staging = match resumable {
            Some((connection_id, from)) => {
                let key = PartialKey {
                    connection_id: connection_id.to_string(),
                    upload: true,
                    source: local_path_string(&local)?,
                    target: destination.path.clone(),
                };
                let staging = resume_upload(sftp, &key, from, &destination.path)?;
                if staging.offset > 0 {
                    file.seek(SeekFrom::Start(staging.offset))
                        .map_err(|e| format!("Could not read {}: {}", local.display(), e))?;
                    run.resume_from(staging.offset);
                }
                Some((key, from, staging))
            }
            None => None,
        };
        let mut confirmed = staging.as_ref().map_or(0, |(_, _, staging)| staging.offset);
        let staged = stage_upload(
            sftp,
            &mut file,
            &destination,
            &mut answers.borrow_mut(),
            mode,
            &mut |n| {
                confirmed += n as u64;
                run.on_chunk(n)
            },
            staging.as_ref().map(|(_, _, staging)| staging),
        )
        .inspect_err(|stop| {
            if let (Stop::Failed(_), Some((key, from, staging))) = (stop, &staging) {
                let calls = SessionCalls { sftp };
                if left_for_retry(&calls, &staging.path) {
                    remember_partial(key, &staging.path, *from, confirmed, |old| {
                        let _ = calls.unlink(old);
                    });
                }
            }
        })?;
        #[cfg(test)]
        if let Some(hook) = AFTER_STAGED.lock().unwrap().take() {
            hook();
        }
        let calls = SessionCalls { sftp };
        let placed = keep_times(sftp, &staged, &destination.path, times).and_then(|()| {
            if place_new {
                with_finish_limit(sftp, || place_new_file(&calls, &staged, &path))
            } else {
                commit_upload(sftp, &staged, &destination)
            }
        });
        // Whole under its temporary name when the link went: the retry renames it.
        if let (Err(Stop::Failed(_)), Some((key, from, _))) = (&placed, &staging) {
            if matches!(calls.existing(&staged), Err(e) if super::transport_failed(&e)) {
                remember_partial(key, &staged, *from, from.size, |old| {
                    let _ = calls.unlink(old);
                });
            }
        }
        match placed {
            Err(Stop::Conflict { .. }) if keep_existing => {
                run.bytes_done = run.bytes_done.saturating_sub(size);
                run.kept += 1;
                return Ok(false);
            }
            placed => placed?,
        }
        clashes.borrow_mut().record(rel);
        Ok(true)
    };
    carry_out(
        run,
        &plan,
        |run, rel, mode| {
            let path = remote_under(target, rel);
            let Some(created) = ensure_remote_dir(sftp, &path, mode)? else {
                // Folders of one name merge; a file in the way stops the upload.
                let Some(first) = twin_of(rel, &path)? else {
                    return Err(Stop::Failed(format!("{} is in the way of a folder", path)));
                };
                run.skipped += 1;
                run.notes.push(format!(
                    "{rel} was skipped with what it holds: the server took it for {first}, which differs only by {}", difference(rel, &first)
                ));
                left_out.borrow_mut().push(rel.to_string());
                return Ok(None);
            };
            if rel.is_empty() && !created && !replace {
                return Err(taken(true));
            }
            clashes.borrow_mut().record(rel);
            if created {
                new_folders.borrow_mut().insert(rel.to_string());
            }
            Ok(Some((path, created)))
        },
        |run, rel, mode, _, size| copy_one(run, rel, mode, size),
        |path, source| seal_remote_dir(sftp, path, source),
    )?;

    // The small ones, many at once. Whatever is not plain (something there
    // already, a refusal, a file that changed) is left to `copy_one`.
    let mut one_by_one = Vec::new();
    let mut together: Vec<SmallUpload> = Vec::new();
    for file in small {
        if left_out.borrow().iter().any(|dir| is_under(&file.rel, dir)) {
            run.leave_out(file.size);
            continue;
        }
        let path = remote_under(target, &file.rel);
        let dir = remote_parent(&path).unwrap_or_default();
        let key = resume_for
            .zip(local_path_string(&local_under(source, &file.rel)).ok())
            .map(|(connection_id, source)| PartialKey {
                connection_id: connection_id.to_string(),
                upload: true,
                source,
                target: path.clone(),
            });
        // One to start over goes with the others, which removes what it left.
        let stale = key.as_ref().and_then(|key| {
            PARTIALS
                .get(key)
                .filter(|partial| partial.sound == 0)
                .map(|p| p.staged.clone())
        });
        if stale.is_none() && key.as_ref().is_some_and(|key| PARTIALS.contains_key(key)) {
            one_by_one.push(file);
            continue;
        }
        // The first file finds out whether the server syncs files there. Folders
        // just made in one another are on one file system: the top one speaks for all.
        let mut top = folder_of(&file.rel);
        while !top.is_empty() && new_folders.borrow().contains(folder_of(top)) {
            top = folder_of(top);
        }
        let top = remote_under(target, top);
        let known = answers.borrow().known(&top);
        let Some(syncs) = known else {
            run.check()?;
            if copy_one(run, &file.rel, file.mode, file.size)? {
                run.finish_file();
            } else {
                run.leave_out(file.size);
                // Kept: no copy went on from what an earlier one left.
                if let Some((key, stale)) = key.as_ref().zip(stale) {
                    PARTIALS.remove_if(key, |_, partial| partial.staged == stale);
                    let _ = sftp.unlink(Path::new(&stale));
                }
            }
            answers.borrow_mut().same_for(&dir, &top);
            continue;
        };
        together.push(SmallUpload {
            local: local_under(source, &file.rel),
            staged: join_remote(&dir, &temp_name()),
            look_first: !new_folders.borrow().contains(folder_of(&file.rel)),
            on_conflict,
            syncs,
            path,
            key,
            stale,
            file,
            sent: 0,
            must_succeed: 0,
            refused: false,
            step: UploadStep::Start,
        });
    }
    loop {
        let mut stop = None;
        let mut refused = false;
        // Any of these answers may be to a call that ends a file.
        let usual = sftp.timeout();
        sftp.set_timeout(FINISH_TIMEOUT_MS);
        let (outcome, rest) = pipeline::run_all(sftp, together, false, |ended| {
            // The first one stays: what was under way with it still ends after it.
            let mut note = |ended: Result<(), Stop>| stop = stop.take().or(ended.err());
            match ended.step {
                UploadStep::Placed => {
                    run.finish_file();
                    note(run.on_chunk(ended.sent));
                }
                UploadStep::Kept => {
                    run.kept += 1;
                    run.leave_out(ended.file.size);
                    note(run.check());
                }
                _ => {
                    refused |= ended.refused;
                    one_by_one.push(ended.file);
                }
            }
            // A full disk refuses the rest too: what the slow way makes of the
            // first refusal comes before more is sent.
            stop.is_none() && !refused
        });
        sftp.set_timeout(usual);
        if let Err(e) = outcome {
            limit_tidying(sftp);
            for file in rest {
                // Its temporary file is for the next attempt to remove. It starts
                // over: what arrived may have holes.
                let left = file.may_be_there().then_some(&file.staged);
                if let Some((key, left)) = file.key.as_ref().zip(left) {
                    let from = Fingerprint { size: 0, mtime: 0 };
                    remember_partial(key, left, from, 0, |_| {});
                }
            }
            return Err(Stop::Failed(call_error("Could not write in", target, &e)));
        }
        if let Some(stop) = stop {
            return Err(stop);
        }
        for file in one_by_one.drain(..) {
            run.check()?;
            if copy_one(run, &file.rel, file.mode, file.size)? {
                run.finish_file();
            } else {
                run.leave_out(file.size);
            }
        }
        if rest.is_empty() {
            return Ok(());
        }
        together = rest;
    }
}

enum UploadStep {
    Start,
    Looked,
    Opened,
    Written,
    Renamed,
    /// Its temporary file is being removed, and it is left to the slow way.
    GivenUp,
    /// The file there already is to stay.
    Kept,
    Placed,
}

/// A small file on its way up: opened under a temporary name, written, synced
/// and closed, given its times, and then renamed, as `copy_one` does it.
struct SmallUpload {
    file: SmallFile,
    local: PathBuf,
    path: String,
    staged: String,
    key: Option<PartialKey>,
    /// What an attempt a lost link cut short left there.
    stale: Option<String>,
    look_first: bool,
    on_conflict: OnConflict,
    syncs: bool,
    sent: usize,
    /// How many of the answers to the last step may not be a refusal.
    must_succeed: usize,
    /// Whether it was given up because the server refused something.
    refused: bool,
    step: UploadStep,
}

impl SmallUpload {
    /// Whether the file found at the target's name is left as it is. A link there
    /// is followed first, which is left to the slow way.
    fn stays(&self, found: &[Reply]) -> bool {
        let [Reply::Attrs(there)] = found else {
            return false;
        };
        there.is_file()
            && match self.on_conflict {
                OnConflict::AddMissing => true,
                OnConflict::ReplaceChanged => fs::metadata(&self.local).is_ok_and(|meta| {
                    let mtime = source_times(&meta).map(|(_, mtime)| mtime);
                    same_file((meta.len(), mtime), (there.size, there.mtime))
                }),
                _ => false,
            }
    }

    /// Whether its temporary file may be on the server.
    fn may_be_there(&self) -> bool {
        !matches!(
            self.step,
            UploadStep::Start | UploadStep::Looked | UploadStep::Kept | UploadStep::Placed
        )
    }

    fn give_up(&mut self, pipe: &mut Pipe<'_>) -> Vec<u32> {
        self.step = UploadStep::GivenUp;
        vec![pipe.remove(&self.staged)]
    }

    fn open(&mut self, pipe: &mut Pipe<'_>) -> Vec<u32> {
        self.step = UploadStep::Opened;
        vec![pipe.create(&self.staged, self.file.mode.unwrap_or(0o644) & 0o777)]
    }

    /// The whole source and its times, unless it is no longer small.
    #[allow(clippy::type_complexity)]
    fn read(&self) -> Option<(Vec<u8>, Option<(u64, u64)>)> {
        let mut file = fs::File::open(&self.local).ok()?;
        let meta = file.metadata().ok()?;
        let mut data = Vec::with_capacity(self.file.size as usize);
        Read::by_ref(&mut file)
            .take(SMALL_FILE_BYTES + 1)
            .read_to_end(&mut data)
            .ok()?;
        (data.len() as u64 <= SMALL_FILE_BYTES).then(|| (data, source_times(&meta)))
    }
}

impl Steps for SmallUpload {
    fn bytes(&self) -> usize {
        self.file.size as usize
    }

    fn step(&mut self, pipe: &mut Pipe<'_>, mut answers: Vec<Reply>) -> Vec<u32> {
        match self.step {
            UploadStep::Start if self.stale.is_some() && answers.is_empty() => {
                vec![pipe.remove(self.stale.as_deref().unwrap_or_default())]
            }
            UploadStep::Start => {
                if let Some((stale, key)) = self.stale.take().zip(self.key.as_ref()) {
                    PARTIALS.remove_if(key, |_, partial| partial.staged == stale);
                }
                if self.look_first {
                    self.step = UploadStep::Looked;
                    vec![pipe.lstat(&self.path)]
                } else {
                    self.open(pipe)
                }
            }
            UploadStep::Looked if answers.iter().all(Reply::is_not_found) => self.open(pipe),
            UploadStep::Looked if self.stays(&answers) => {
                self.step = UploadStep::Kept;
                Vec::new()
            }
            UploadStep::Opened => {
                let Some(Reply::Handle(handle)) = answers.pop() else {
                    self.refused = true;
                    return Vec::new();
                };
                let Some((data, times)) = self.read() else {
                    let mut asked = vec![pipe.close(&handle)];
                    asked.extend(self.give_up(pipe));
                    return asked;
                };
                self.sent = data.len();
                self.step = UploadStep::Written;
                let mut asked = Vec::new();
                for (at, piece) in data.chunks(PIECE).enumerate() {
                    asked.push(pipe.write(&handle, (at * PIECE) as u64, piece));
                }
                if self.syncs {
                    asked.push(pipe.fsync(&handle));
                }
                asked.push(pipe.close(&handle));
                // Last: a server that refuses keeps the time of the copy.
                self.must_succeed = asked.len();
                asked.extend(times.map(|times| pipe.set_times(&self.staged, times)));
                asked
            }
            UploadStep::Written => {
                answers.truncate(self.must_succeed);
                if !answers.iter().all(Reply::is_ok) {
                    self.refused = true;
                    return self.give_up(pipe);
                }
                self.step = UploadStep::Renamed;
                vec![pipe.rename(&self.staged, &self.path)]
            }
            UploadStep::Renamed if answers.iter().all(Reply::is_ok) => {
                self.step = UploadStep::Placed;
                Vec::new()
            }
            UploadStep::Renamed => {
                self.refused = true;
                self.give_up(pipe)
            }
            UploadStep::Looked | UploadStep::GivenUp | UploadStep::Kept | UploadStep::Placed => {
                Vec::new()
            }
        }
    }
}

/// The name as a disk that folds it compares it: without case, and with `é` as
/// one character or as `e` and an accent all the same, as on a Mac.
fn folded(rel: &str) -> String {
    // In this order: some letters have an accented form in lower case only.
    rel.to_lowercase().nfc().collect()
}

/// Whether a server holds `a` and `b`, which `folded` takes for the same, as two
/// entries: it lists both. One is not enough: a Mac's HFS+ lists `é` as `e` and
/// an accent, whichever was written.
fn kept_apart(
    listed: impl Fn(&str) -> Result<bool, String>,
    a: &str,
    b: &str,
) -> Result<bool, String> {
    Ok(listed(a)? && listed(b)?)
}

/// What tells two names apart that `folded` does not.
fn difference(a: &str, b: &str) -> &'static str {
    if a.to_lowercase() == b.to_lowercase() {
        "case"
    } else if a.nfc().eq(b.nfc()) {
        "how its accents are stored"
    } else {
        "case and how its accents are stored"
    }
}

/// Entries of an upload whose names differ only by case or by how accents are
/// stored, which a server on a Mac or Windows disk takes for one entry. SFTP
/// gives no inode to tell, so when something is found at such a name after the
/// other was written, the folder's listing decides: a server that folds names
/// does not list both spellings. Only those names cost a listing.
struct CaseClashes {
    watched: std::collections::HashSet<String>,
    /// The spelling written, by its folded form.
    written: HashMap<String, String>,
}

impl CaseClashes {
    fn new(plan: &Plan) -> Self {
        let mut seen = std::collections::HashSet::new();
        let mut watched = std::collections::HashSet::new();
        for item in &plan.items {
            let (PlanItem::Dir { rel, .. } | PlanItem::File { rel, .. }) = item;
            let folded = folded(rel);
            if !seen.insert(folded.clone()) {
                watched.insert(folded);
            }
        }
        Self {
            watched,
            written: HashMap::new(),
        }
    }

    /// The other spelling of `rel` this upload wrote, if any.
    fn twin_of(&self, rel: &str) -> Option<&str> {
        let first = self.written.get(&folded(rel))?;
        (first != rel).then_some(first.as_str())
    }

    fn record(&mut self, rel: &str) {
        let folded = folded(rel);
        if self.watched.contains(&folded) {
            self.written
                .entry(folded)
                .or_insert_with(|| rel.to_string());
        }
    }
}

/// Whether the server lists `rel` under `root` with this exact spelling, in
/// every part: `docs/readme` is `Docs/readme` to a server that folds case,
/// and only the listing above `docs` shows it.
fn listed_exactly(sftp: &Remote, root: &str, rel: &str) -> Result<bool, String> {
    for part in path_prefixes(rel) {
        let path = remote_under(root, part);
        let dir = remote_parent(&path).ok_or_else(|| format!("{} has no folder", path))?;
        let name = remote_entry_name(&path)?;
        let entries = read_remote_dir(sftp, &dir, None)
            .map_err(|e| call_error("Could not read", &dir, &e))?;
        if !entries.iter().any(|(entry, _)| entry.as_os_str() == name) {
            return Ok(false);
        }
    }
    Ok(true)
}

/// `a`, `a/b` and `a/b/c` for `a/b/c`.
fn path_prefixes(rel: &str) -> impl Iterator<Item = &str> {
    rel.match_indices('/')
        .map(|(at, _)| at)
        .chain([rel.len()])
        .map(|at| &rel[..at])
}

/// How far a copy got, whether or not it reached its end. `bytes` includes a
/// file it did not finish.
#[derive(Debug, Default, PartialEq)]
pub(crate) struct Copied {
    pub(crate) bytes: u64,
    pub(crate) files: u64,
}

/// A copy nobody watches, which `cancel` stops.
fn unattended(
    cancel: &AtomicBool,
    copy: impl FnOnce(&mut Run<'_>) -> Result<(), Stop>,
) -> (Copied, Result<(), Stop>) {
    let mut run = Run::new("", cancel, Arc::new(|_| {}));
    let ended = copy(&mut run);
    for note in &run.notes {
        log_local("info", "scp", note.clone());
    }
    if run.skipped > 0 {
        log_local(
            "info",
            "scp",
            format!(
                "Left {} entries out of a folder (symlinks, special files or names that cannot be used)",
                run.skipped
            ),
        );
    }
    let copied = Copied {
        bytes: run.bytes_done,
        files: run.files_done,
    };
    (copied, ended)
}

/// Upload `source` to exactly `target`, replacing what is there. A copy the
/// link cut is gone on with by the next upload of it over `connection_id`.
pub(crate) fn upload_unattended(
    sftp: &Remote,
    connection_id: &str,
    source: &Path,
    target: &str,
    cancel: &AtomicBool,
) -> (Copied, Result<(), Stop>) {
    unattended(cancel, |run| {
        let plan = plan_local(source, run.cancel)?;
        let answers = &mut SyncAnswers::new();
        upload_plan(
            sftp,
            answers,
            source,
            plan,
            target,
            run,
            OnConflict::Replace,
            false,
            Some(connection_id),
        )
    })
}

/// Download `source` to exactly `target`, replacing what is there.
pub(crate) fn download_unattended(
    sftp: &Remote,
    source: &str,
    target: &Path,
    cancel: &AtomicBool,
) -> (Copied, Result<(), Stop>) {
    unattended(cancel, |run| {
        let plan = plan_remote(sftp, source, run.cancel)?;
        let on_conflict = OnConflict::Replace;
        download_plan(sftp, source, plan, target, run, on_conflict, None)
    })
}

/// Make sure a folder is there, and say whether it had to be created, or
/// `None` when something else is in the way. One that exists keeps its mode,
/// as a replaced file does.
fn ensure_remote_dir(sftp: &Remote, path: &str, mode: Option<u32>) -> Result<Option<bool>, String> {
    match missing_or(sftp.stat(Path::new(path)))
        .map_err(|e| call_error("Could not read", path, &e))?
    {
        Some(stat) if stat.is_dir() => Ok(Some(false)),
        Some(_) => Ok(None),
        None => sftp
            .mkdir(Path::new(path), mode.map_or(0o755, new_folder_mode) as i32)
            .map(|()| Some(true))
            .map_err(|e| call_error("Could not create", path, &e)),
    }
}

fn seal_remote_dir(sftp: &Remote, path: &str, source: u32) -> Result<(), String> {
    let created = sftp
        .stat(Path::new(path))
        .map_err(|e| call_error("Could not read", path, &e))?
        .perm
        .unwrap_or_else(|| new_folder_mode(source));
    let change = FileStat {
        size: None,
        uid: None,
        gid: None,
        perm: Some(sealed_folder_mode(created, source)),
        atime: None,
        mtime: None,
    };
    sftp.setstat(Path::new(path), change)
        .map_err(|e| call_error("Could not set the permissions of", path, &e))
}

/// Where an upload's bytes finally go, and what is there now.
pub(super) struct RemoteTarget {
    pub(super) path: String,
    pub(super) existing: Option<FileStat>,
}

impl RemoteTarget {
    /// A symlink at `remote` is written through, as `scp` would: renaming
    /// over it would replace the link with a regular file.
    pub(super) fn resolve(sftp: &Remote, remote: &str) -> Result<Self, String> {
        let stat = missing_or(sftp.lstat(Path::new(remote)))
            .map_err(|e| call_error("Could not read", remote, &e))?;
        match stat {
            Some(stat) if stat.file_type().is_symlink() => {
                let real = sftp
                    .realpath(Path::new(remote))
                    .map_err(|e| call_error("Could not follow", remote, &e))
                    .and_then(path_string)?;
                let existing = missing_or(sftp.stat(Path::new(&real)))
                    .map_err(|e| call_error("Could not read", &real, &e))?;
                if existing.as_ref().is_some_and(FileStat::is_dir) {
                    return Err(format!("{} is a folder", remote));
                }
                Ok(Self {
                    path: real,
                    existing,
                })
            }
            Some(stat) if stat.is_dir() => Err(format!("{} is a folder", remote)),
            existing => Ok(Self {
                path: remote.to_string(),
                existing,
            }),
        }
    }
}

/// Whether this server can sync a file, asked on the staged file while it is
/// still empty. Not every server has the extension, and some file systems or
/// server settings refuse the call: asked now, such a refusal cannot be taken
/// for the disk's own failure after the data is written (full, over quota, an
/// I/O error on storage that writes late), which is then the only report there
/// will be, since the `close` that follows succeeds. A lost connection ends the
/// copy: libssh2 would hand its late reply to the next file's fsync.
fn can_sync(probe: Result<(), ssh2::Error>) -> Result<bool, ssh2::Error> {
    match probe {
        Ok(()) => Ok(true),
        Err(e) if super::transport_failed(&e) => Err(e),
        Err(_) => Ok(false),
    }
}

/// What `can_sync` found on one SFTP channel, by remote folder. Files of one
/// folder are on one file system, so a folder's files after the first are not
/// asked again; another folder may be another mount with another answer.
#[derive(Default)]
pub(super) struct SyncAnswers {
    by_folder: HashMap<String, bool>,
    /// A reply too short to read leaves libssh2 waiting for it, so a second
    /// sync on the channel would wait out the call limit and fail.
    unreadable_reply: bool,
}

impl SyncAnswers {
    pub(super) fn new() -> Self {
        Self::default()
    }

    /// Whether files of `dir` are to be synced, when that was asked already.
    fn known(&self, dir: &str) -> Option<bool> {
        if self.unreadable_reply {
            return Some(false);
        }
        self.by_folder.get(dir).copied()
    }

    /// What holds in `dir` holds in `other`, on the same file system.
    fn same_for(&mut self, dir: &str, other: &str) {
        if let Some(known) = self.by_folder.get(dir).copied() {
            self.by_folder.insert(other.to_string(), known);
        }
    }
}

/// The answer for `dir`, asking with `probe` only the first time. A probe that
/// lost the connection leaves nothing behind.
fn sync_answer(
    answers: &mut SyncAnswers,
    dir: &str,
    probe: impl FnOnce() -> Result<(), ssh2::Error>,
) -> Result<bool, ssh2::Error> {
    if answers.unreadable_reply {
        return Ok(false);
    }
    if let Some(known) = answers.by_folder.get(dir) {
        return Ok(*known);
    }
    let reply = probe();
    // A failure with status "ok": libssh2's word for a reply too short to read.
    if matches!(&reply, Err(e) if e.code() == ssh2::ErrorCode::SFTP(0)) {
        answers.unreadable_reply = true;
        return Ok(false);
    }
    let syncs = can_sync(reply)?;
    answers.by_folder.insert(dir.to_string(), syncs);
    Ok(syncs)
}

/// Copy `source` to a temporary file beside the target and return its name:
/// a new one, or `staging`'s. If this fails, the temporary file is gone, unless
/// `staging` keeps it for a next attempt, and the target is untouched. With an
/// offset, `source` must already be at it.
#[allow(clippy::too_many_arguments)]
pub(super) fn stage_upload(
    sftp: &Remote,
    source: &mut dyn Read,
    target: &RemoteTarget,
    answers: &mut SyncAnswers,
    mode: Option<u32>,
    on_chunk: &mut dyn FnMut(usize) -> Result<(), Stop>,
    staging: Option<&Staging>,
) -> Result<String, Stop> {
    let dir = remote_parent(&target.path)
        .ok_or_else(|| Stop::Failed(format!("{} has no folder to write in", target.path)))?;
    let staged = staging.map_or_else(|| join_remote(&dir, &temp_name()), |s| s.path.clone());
    let offset = staging.map_or(0, |s| s.offset);
    // A new file takes the source's mode. One replacing another gets the
    // old file's mode in `commit_upload`, and stays private until then.
    let final_mode = match &target.existing {
        Some(_) => 0o600,
        None => mode.unwrap_or(0o644) & 0o777,
    };
    // Owner write while it is written, so a cut copy can be opened again to go
    // on with; a read-only source's mode is set once the file is whole, through
    // the server's umask as at its creation.
    let open_mode = final_mode | 0o200;
    let set_mode = |perm| {
        let perm = FileStat {
            size: None,
            uid: None,
            gid: None,
            perm: Some(perm),
            atime: None,
            mtime: None,
        };
        match sftp.setstat(Path::new(&staged), perm) {
            Err(e) if super::transport_failed(&e) => Err(Stop::Failed(call_error(
                "Could not set the mode of",
                &staged,
                &e,
            ))),
            Err(e) => {
                log_local(
                    "info",
                    "sftp",
                    format!("The server kept its own mode for an upload: {e}"),
                );
                Ok(())
            }
            Ok(()) => Ok(()),
        }
    };
    // A file to go on with is opened as it is; a new one must not be there yet.
    let mut remote = Upload::open(sftp, &staged, open_mode, offset)
        .map_err(|e| call_error("Could not create a temporary file in", &dir, &e))?;
    // Made private for a file it was to replace, which has gone since the cut:
    // it takes the mode a new file gets, as `commit_upload` has nothing to copy.
    if offset > 0 && target.existing.is_none() {
        set_mode(open_mode)?;
    }
    let unfinished =
        |e: &ssh2::Error| Stop::Failed(call_error("Could not finish writing", &target.path, e));
    let written = sync_answer(answers, &dir, || remote.fsync())
        .map_err(|e| unfinished(&e))
        .and_then(|syncs| {
            let max = if remote.round_trip() < FAR {
                MAX_WINDOW_BYTES
            } else {
                MAX_WINDOW_FAR_BYTES
            };
            copy_windowed(source, &mut remote, on_chunk, max)?;
            with_finish_limit(sftp, || {
                // Durable before it can replace anything.
                if syncs {
                    remote.fsync().map_err(|e| unfinished(&e))?;
                }
                remote.close().map_err(|e| unfinished(&e))
            })
        })
        .and_then(|()| {
            if final_mode == open_mode {
                return Ok(());
            }
            // What the server's umask left of it, without the owner write added.
            let made = sftp.lstat(Path::new(&staged)).map_err(|e| unfinished(&e))?;
            set_mode(made.perm.map_or(final_mode, |perm| perm & 0o777 & !0o200))
        });
    if let Err(stop) = written {
        limit_tidying(sftp);
        drop(remote);
        let keep = matches!(stop, Stop::Failed(_)) && staging.is_some();
        if !keep {
            let _ = sftp.unlink(Path::new(&staged));
        }
        return Err(stop);
    }
    Ok(staged)
}

/// Put a staged file in place, keeping the replaced file's permissions and,
/// where the server allows it, its owner.
pub(super) fn commit_upload(
    sftp: &Remote,
    staged: &str,
    target: &RemoteTarget,
) -> Result<(), Stop> {
    if let Err(error) = keep_attributes(sftp, staged, target) {
        limit_tidying(sftp);
        discard_upload(sftp, staged);
        return Err(Stop::Failed(error));
    }
    let calls = SessionCalls { sftp };
    with_finish_limit(sftp, || place_staged(&calls, staged, &target.path)).map_err(Stop::Failed)
}

/// Replace `target` with `staged`, removing `staged` only if it is not the
/// one copy left of the new content with the target's name empty.
fn place_staged(calls: &dyn ReplaceCalls, staged: &str, target: &str) -> Result<(), String> {
    match replace_remote(calls, staged, target) {
        Ok(()) => Ok(()),
        Err(ReplaceFailure::Untouched(error)) => {
            let _ = calls.unlink(staged);
            Err(error)
        }
        Err(ReplaceFailure::Stranded(error) | ReplaceFailure::Replaced(error)) => Err(error),
    }
}

/// Put `staged` at `target`, a name that was free when the upload began,
/// without replacing what took it since: OpenSSH refuses to rename onto an
/// existing file, and then this asks. A server whose rename replaces cannot
/// be stopped this way.
fn place_new_file(calls: &dyn ReplaceCalls, staged: &str, target: &str) -> Result<(), Stop> {
    let Err(e) = calls.rename(staged, target) else {
        return Ok(());
    };
    // A rename that timed out may have landed, and a stat now could read its late reply.
    if super::transport_failed(&e) {
        let _ = calls.unlink(staged);
        return Err(Stop::Failed(call_error("Could not write", target, &e)));
    }
    let found = calls.existing(target);
    let _ = calls.unlink(staged);
    match found {
        Ok(Some(target_is_dir)) => Err(Stop::Conflict {
            target: target.to_string(),
            target_is_dir,
        }),
        _ => Err(Stop::Failed(call_error("Could not write", target, &e))),
    }
}

/// A local file's access and modification times, in seconds since 1970, for
/// the remote copy (`None` before 1970 or past 2106: SFTP v3 times are 32-bit,
/// and libssh2 would cut them). The modification time stands in for an access
/// time the system does not keep.
fn source_times(meta: &fs::Metadata) -> Option<(u64, u64)> {
    let secs = |time: SystemTime| {
        time.duration_since(UNIX_EPOCH)
            .ok()
            .map(|d| d.as_secs())
            .filter(|&s| s <= u64::from(u32::MAX))
    };
    let mtime = meta.modified().ok().and_then(secs)?;
    let atime = meta.accessed().ok().and_then(secs).unwrap_or(mtime);
    Some((atime, mtime))
}

/// Give a staged upload its source's times before it is put in place (a
/// rename keeps them). A server that refuses leaves the time of the copy:
/// the file itself has arrived, so the upload goes on.
fn keep_times(
    sftp: &Remote,
    staged: &str,
    target: &str,
    times: Option<(u64, u64)>,
) -> Result<(), Stop> {
    let Some((atime, mtime)) = times else {
        return Ok(());
    };
    let change = FileStat {
        size: None,
        uid: None,
        gid: None,
        perm: None,
        atime: Some(atime),
        mtime: Some(mtime),
    };
    times_kept(sftp.setstat(Path::new(staged), change)).map_err(|e| {
        limit_tidying(sftp);
        discard_upload(sftp, staged);
        Stop::Failed(call_error("Could not finish writing", target, &e))
    })
}

/// What a setstat of the times means for the upload: a refusal is logged and
/// the upload goes on; a lost connection ends it, as it does for the owner and
/// mode (`keep_attributes`), because libssh2 would take its late reply for the
/// next call's.
fn times_kept(result: Result<(), ssh2::Error>) -> Result<(), ssh2::Error> {
    match result {
        Err(e) if super::transport_failed(&e) => Err(e),
        Err(e) => {
            log_local(
                "info",
                "sftp",
                format!("The server kept its own modification time for an upload: {e}"),
            );
            Ok(())
        }
        Ok(()) => Ok(()),
    }
}

/// Removes a staged file that will not be committed.
pub(super) fn discard_upload(sftp: &Remote, staged: &str) {
    let _ = sftp.unlink(Path::new(staged));
}

fn keep_attributes(sftp: &Remote, staged: &str, target: &RemoteTarget) -> Result<(), String> {
    let Some(existing) = &target.existing else {
        return Ok(());
    };
    let attributes = |uid, gid, perm| FileStat {
        size: None,
        uid,
        gid,
        perm,
        atime: None,
        mtime: None,
    };
    // A refusal is normal; a lost connection is not, and ends the upload.
    let refused = |e: ssh2::Error| {
        if super::transport_failed(&e) {
            Err(call_error("Could not keep the owner of", &target.path, &e))
        } else {
            Ok(())
        }
    };
    // Owner first, since changing it can clear mode bits. Only root may give
    // a file away, so failing here is normal for a shared file: SFTP sets
    // owner and group together, so the group alone is tried with our own uid.
    if existing.uid.is_some() && existing.gid.is_some() {
        if let Err(e) = sftp.setstat(
            Path::new(staged),
            attributes(existing.uid, existing.gid, None),
        ) {
            refused(e)?;
            // Refused too: the upload goes on without the group, as it did before.
            match sftp.lstat(Path::new(staged)) {
                Ok(ours) if ours.uid.is_some() && ours.gid != existing.gid => {
                    if let Err(e) =
                        sftp.setstat(Path::new(staged), attributes(ours.uid, existing.gid, None))
                    {
                        refused(e)?;
                    }
                }
                Ok(_) => {}
                Err(e) => refused(e)?,
            }
        }
    }
    if let Some(perm) = existing.perm {
        // Not setuid, setgid or sticky: new content does not inherit those.
        sftp.setstat(
            Path::new(staged),
            attributes(None, None, Some(perm & 0o777)),
        )
        .map_err(|e| call_error("Could not keep the permissions of", &target.path, &e))?;
    }
    Ok(())
}

/// How a replace that failed left things on the server.
#[derive(Debug, PartialEq)]
enum ReplaceFailure {
    /// The target is as it was, so the staged copy is of no further use.
    Untouched(String),
    /// The target's name is empty: the old file is aside and the new one
    /// still staged. Neither may be removed, and the message names both.
    Stranded(String),
    /// The new file is in place, but the link gave no answer about the old
    /// copy, which may still be there. The message names it.
    Replaced(String),
}

/// The calls a replace makes, so a test can refuse any of them.
trait ReplaceCalls {
    fn rename(&self, from: &str, to: &str) -> Result<(), ssh2::Error>;
    /// `None` when nothing is there, else whether it is a folder (not followed).
    fn existing(&self, path: &str) -> Result<Option<bool>, ssh2::Error>;
    fn unlink(&self, path: &str) -> Result<(), ssh2::Error>;
}

/// The real calls. A rename the link stopped is followed by more calls to undo it.
struct SessionCalls<'a> {
    sftp: &'a Remote,
}

impl ReplaceCalls for SessionCalls<'_> {
    fn rename(&self, from: &str, to: &str) -> Result<(), ssh2::Error> {
        let renamed = self.sftp.rename(Path::new(from), Path::new(to), None);
        if renamed.is_err() {
            limit_tidying(self.sftp);
        }
        renamed
    }

    fn existing(&self, path: &str) -> Result<Option<bool>, ssh2::Error> {
        missing_or(self.sftp.lstat(Path::new(path))).map(|stat| stat.map(|s| s.is_dir()))
    }

    fn unlink(&self, path: &str) -> Result<(), ssh2::Error> {
        self.sftp.unlink(Path::new(path))
    }
}

/// Rename `staged` onto `target`. SFTP's rename refuses an existing target
/// on OpenSSH, whose atomic `posix-rename` extension ssh2 does not expose,
/// so the old file moves aside for a moment and moves back if that fails.
fn replace_remote(
    calls: &dyn ReplaceCalls,
    staged: &str,
    target: &str,
) -> Result<(), ReplaceFailure> {
    let untouched =
        |action: &str, e: &ssh2::Error| ReplaceFailure::Untouched(call_error(action, target, e));
    let first_try = match calls.rename(staged, target) {
        Ok(()) => return Ok(()),
        Err(e) => e,
    };
    match calls
        .existing(target)
        .map_err(|e| untouched("Could not read", &e))?
    {
        None => return Err(untouched("Could not write", &first_try)),
        // Moved aside, a folder could not be removed and would vanish from view.
        Some(true) => {
            return Err(ReplaceFailure::Untouched(format!(
                "{} is now a folder, so it was not replaced",
                target
            )))
        }
        Some(false) => {}
    }
    let dir = remote_parent(target)
        .ok_or_else(|| ReplaceFailure::Untouched(format!("{} has no folder", target)))?;
    let aside = join_remote(&dir, &temp_name());
    calls
        .rename(target, &aside)
        .map_err(|e| untouched("Could not replace", &e))?;
    if let Err(e) = calls.rename(staged, target) {
        return Err(match calls.rename(&aside, target) {
            Ok(()) => untouched("Could not replace", &e),
            Err(restore) => ReplaceFailure::Stranded(format!(
                "{}. Putting the old file back failed too ({}): it is now {}, and the new copy is {}",
                call_error("Could not replace", target, &e),
                restore.message(),
                aside,
                staged
            )),
        });
    }
    if let Err(e) = calls.unlink(&aside) {
        // An answer that comes late would be taken for the next removal's, so
        // this session must not go on to another file.
        if super::transport_failed(&e) {
            return Err(ReplaceFailure::Replaced(format!(
                "{} was replaced, but the connection stopped answering before its old copy {} \
                 was removed: {}",
                target,
                aside,
                e.message()
            )));
        }
        log_local(
            "warn",
            "sftp",
            format!("Could not remove the old copy {}: {}", aside, e.message()),
        );
    }
    Ok(())
}

// ---------------------------------------------------------------------
// Download
// ---------------------------------------------------------------------

fn run_download(sftp: &Remote, input: &TransferInput, run: &mut Run<'_>) -> Result<String, Stop> {
    let name = remote_entry_name(&input.source)?;
    if !safe_local_name(name) {
        return Err(Stop::Failed(format!(
            "\"{}\" is not a valid file name on this system",
            name
        )));
    }
    let mut target = Path::new(&input.target_dir).join(name);
    let is_dir = readable_remote(sftp, &input.source)?;

    // Before the plan, which walks the whole remote folder.
    if fs::symlink_metadata(&target).is_ok() {
        match input.on_conflict {
            OnConflict::Ask => {
                return Err(Stop::Conflict {
                    target_is_dir: target.is_dir(),
                    target: local_path_string(&target)?,
                })
            }
            OnConflict::KeepBoth => {
                let dir = Path::new(&input.target_dir);
                target = dir.join(free_name(name, is_dir, |candidate| {
                    Ok(fs::symlink_metadata(dir.join(candidate)).is_ok())
                })?);
            }
            OnConflict::Replace | OnConflict::AddMissing | OnConflict::ReplaceChanged => {}
        }
    }
    let target_text = local_path_string(&target)?;
    let plan = plan_remote(sftp, &input.source, run.cancel)?;

    download_plan(
        sftp,
        &input.source,
        plan,
        &target,
        run,
        input.on_conflict,
        Some(input.connection_id.as_str()),
    )?;
    Ok(target_text)
}

/// The name a copy kept beside `name` takes: `report (1).txt`, `photos (2)`.
/// The number goes before a file's extension, which starts at the first dot
/// not leading the name, as `splitBasename` in `src/lib/tags.ts` cuts it; a
/// folder has none (`v1.2 (1)`).
fn keep_both_name(name: &str, is_dir: bool, n: u32) -> String {
    let split = name
        .char_indices()
        .skip(1)
        .find(|&(_, c)| c == '.' && !is_dir)
        .map(|(i, _)| i);
    match split {
        Some(i) => format!("{} ({}){}", &name[..i], n, &name[i..]),
        None => format!("{} ({})", name, n),
    }
}

/// The first `keep_both_name` that `taken` says is free.
fn free_name(
    name: &str,
    is_dir: bool,
    mut taken: impl FnMut(&str) -> Result<bool, String>,
) -> Result<String, Stop> {
    for n in 1..=999 {
        let candidate = keep_both_name(name, is_dir, n);
        if !taken(&candidate)? {
            return Ok(candidate);
        }
    }
    Err(Stop::Failed(format!(
        "No free name for a copy of {} beside it",
        name
    )))
}

/// `resume_upload` for a download, whose temporary file is on this computer.
fn resume_download(key: &PartialKey, from: Fingerprint, target: &Path) -> Result<Staging, Stop> {
    let dir = target
        .parent()
        .ok_or_else(|| Stop::Failed(format!("{} has no folder", target.display())))?;
    resume_or_start(
        key,
        from,
        local_path_string(&dir.join(temp_name()))?,
        |staged| {
            // Staged with owner write; one made read-only since cannot be
            // opened to go on with, so the copy starts over.
            Ok(fs::symlink_metadata(staged)
                .ok()
                .filter(|meta| meta.is_file() && !meta.permissions().readonly())
                .map(|meta| meta.len()))
        },
        forget_staged,
    )
}

/// Remove a download's temporary file kept for a retry.
fn forget_staged(staged: &str) {
    let _ = fs::remove_file(staged);
    STAGED.remove(Path::new(staged));
}

/// List a cut copy for a retry. One already listed for the same copy, from a
/// transfer that ran alongside, is removed: only one can be gone on with.
/// shortcut: an upload's is removed over a link that is gone, so it may stay on
/// the server; two uploads of one file to one place failing together are rare.
fn remember_partial(
    key: &PartialKey,
    staged: &str,
    from: Fingerprint,
    sound: u64,
    remove: impl Fn(&str),
) {
    let partial = Partial {
        staged: staged.to_string(),
        from,
        sound,
    };
    if let Some(old) = PARTIALS.insert(key.clone(), partial) {
        if old.staged != staged {
            remove(&old.staged);
        }
    }
}

/// After an upload failed with its temporary file kept: remove the file while
/// the link still answers, since the failure was something a retry would meet
/// again (a full disk, a quota), and say whether it stays, the link being gone.
fn left_for_retry(calls: &dyn ReplaceCalls, staged: &str) -> bool {
    match calls.unlink(staged) {
        Ok(()) => false,
        Err(e) => super::transport_failed(&e),
    }
}

/// The cut copy of `key` to go on with, at the size `size_of` gives it, or
/// `fresh` after `remove`-ing a cut copy that cannot be: its source changed, it
/// is gone, empty, or longer than the source. When `size_of` fails (the link
/// is gone again) the cut copy stays listed for the next attempt.
fn resume_or_start(
    key: &PartialKey,
    from: Fingerprint,
    fresh: String,
    size_of: impl Fn(&str) -> Result<Option<u64>, Stop>,
    remove: impl Fn(&str),
) -> Result<Staging, Stop> {
    let staging = |path, offset| Staging { path, offset };
    let left = match take_partial(key, from) {
        Some(Ok(partial)) => Some(partial),
        Some(Err(stale)) => {
            remove(&stale);
            None
        }
        None => None,
    };
    if let Some(partial) = left {
        // An empty one has nothing to go on from: its writer opens a new file.
        let size = size_of(&partial.staged).inspect_err(|_| {
            PARTIALS.insert(key.clone(), partial.clone());
        })?;
        let offset = size
            .filter(|&size| size <= from.size)
            .map(|size| size.min(partial.sound));
        match offset.filter(|&offset| offset > 0) {
            Some(offset) => return Ok(staging(partial.staged, offset)),
            None => remove(&partial.staged),
        }
    }
    Ok(staging(fresh, 0))
}

/// Whether a copy is as its source, by size and modification time: each copy
/// takes its source's. Without both, it may have changed.
fn same_file(source: (u64, Option<u64>), copy: (Option<u64>, Option<u64>)) -> bool {
    copy.0 == Some(source.0) && source.1.is_some() && copy.1 == source.1
}

/// What identifies a source file for `PARTIALS`; `None` without a time to compare.
fn fingerprint(meta: &fs::Metadata) -> Option<Fingerprint> {
    let (_, mtime) = source_times(meta)?;
    Some(Fingerprint {
        size: meta.len(),
        mtime,
    })
}

/// Where an upload of `key` writes: the file a failure left, when the source
/// is unchanged and the file is no longer than it, or else a new one, after
/// removing a left file that cannot be gone on with.
fn resume_upload(
    sftp: &Remote,
    key: &PartialKey,
    from: Fingerprint,
    target: &str,
) -> Result<Staging, Stop> {
    let dir = remote_parent(target)
        .ok_or_else(|| Stop::Failed(format!("{} has no folder to write in", target)))?;
    resume_or_start(
        key,
        from,
        join_remote(&dir, &temp_name()),
        |staged| match sftp.lstat(Path::new(staged)) {
            // Staged with owner write; without it since, it cannot be opened
            // to go on with: the copy starts over.
            Ok(stat) => Ok(Some(stat)
                .filter(|stat| stat.is_file() && stat.perm.is_none_or(|p| p & 0o200 != 0))
                .and_then(|stat| stat.size)),
            Err(e) if super::transport_failed(&e) => {
                Err(call_error("Could not go on writing", staged, &e).into())
            }
            Err(_) => Ok(None),
        },
        |staged| {
            let _ = sftp.unlink(Path::new(staged));
        },
    )
}

#[allow(clippy::too_many_arguments)]
fn download_plan(
    sftp: &Remote,
    source: &str,
    plan: Plan,
    target: &Path,
    run: &mut Run<'_>,
    on_conflict: OnConflict,
    resume_for: Option<&str>,
) -> Result<(), Stop> {
    let written = RefCell::new(Written::default());
    let (plan, small) = plan.split_small();
    // Folders left out, with what they hold.
    let left_out = RefCell::new(Vec::new());
    // The name was free when the download began; another may take it since.
    let replace = !matches!(on_conflict, OnConflict::Ask | OnConflict::KeepBoth);
    let copy_one = |run: &mut Run<'_>,
                    rel: &str,
                    mode: Option<u32>,
                    mtime: Option<u64>,
                    size: u64| {
        let local = local_under(target, rel);
        if written.borrow().left_out(run, rel, &local, false) {
            return Ok(false);
        }
        // A folder in the way is not "already there": the copy says so.
        let keep_it = match on_conflict {
            OnConflict::AddMissing => fs::symlink_metadata(&local).is_ok_and(|meta| !meta.is_dir()),
            // Through a link, as the copy would write.
            OnConflict::ReplaceChanged => fs::metadata(&local).is_ok_and(|meta| {
                let there = source_times(&meta).map(|(_, mtime)| mtime);
                meta.is_file() && same_file((size, mtime), (Some(meta.len()), there))
            }),
            _ => false,
        };
        if keep_it {
            if on_conflict == OnConflict::ReplaceChanged {
                // Its twin by case must not replace it.
                written.borrow_mut().record(rel, &local);
            }
            run.kept += 1;
            return Ok(false);
        }
        let remote_path = remote_under(source, rel);
        let follow_link = |window, took| next_chunk(window, window, took, MAX_WINDOW_FAR_BYTES);
        let mut remote = Download::open(sftp, &remote_path, size, CHUNK_BYTES, follow_link)
            .map_err(|e| call_error("Could not read", &remote_path, &e))?;
        // From the walk: no extra round trip per file.
        let modified = mtime.map(|secs| UNIX_EPOCH + Duration::from_secs(secs));
        let destination = local_target(&local)?;
        // A copy of this file a failure cut short goes on where it stopped.
        let staging = match resume_for.zip(mtime) {
            Some((connection_id, mtime)) => {
                let key = PartialKey {
                    connection_id: connection_id.to_string(),
                    upload: false,
                    source: remote_path.clone(),
                    target: local_path_string(&destination)?,
                };
                let from = Fingerprint { size, mtime };
                let staging = resume_download(&key, from, &destination)?;
                if staging.offset > 0 {
                    remote.go_on_from(staging.offset);
                    run.resume_from(staging.offset);
                }
                Some((key, from, staging))
            }
            None => None,
        };
        // The download syncs its folders once it is complete.
        let copied = stage_and_rename(
            &destination,
            mode,
            modified,
            staging.as_ref().map(|(_, _, staging)| staging),
            replace || !rel.is_empty(),
            |file| copy_stream_growing(&mut remote, file, &mut |n| run.on_chunk(n)),
        );
        // Closing `remote` is the tidying here, and the look at the link below.
        if copied.is_err() {
            limit_tidying(sftp);
        }
        if let (Err(Stop::Failed(_)), Some((key, from, staging))) = (&copied, &staging) {
            // A failure on a live link, a full disk say, would only recur.
            let link_gone =
                matches!(sftp.stat(Path::new(&remote_path)), Err(e) if super::transport_failed(&e));
            if link_gone {
                // Written here in order: all of it is right.
                remember_partial(key, &staging.path, *from, u64::MAX, forget_staged);
            } else {
                forget_staged(&staging.path);
            }
        }
        if let (Err(Stop::Conflict { .. }), Some((key, from, staging))) = (&copied, &staging) {
            // Whole, only its name was taken meanwhile: Replace goes on from it.
            // Any other answer removes it (`sftp_conflict_answered`).
            remember_partial(key, &staging.path, *from, u64::MAX, forget_staged);
            KEPT_FOR_ANSWER
                .entry(run.id.to_string())
                .or_default()
                .push((key.clone(), staging.path.clone()));
        }
        copied?;
        written.borrow_mut().record(rel, &destination);
        Ok(true)
    };
    carry_out(
        run,
        &plan,
        |run, rel, mode| {
            let path = local_under(target, rel);
            let Some(created) = ensure_local_dir(&path, mode)? else {
                // Folders of one name merge; a file in the way stops the download.
                if written.borrow().left_out(run, rel, &path, true) {
                    left_out.borrow_mut().push(rel.to_string());
                    return Ok(None);
                }
                return Err(Stop::Failed(format!(
                    "{} is in the way of a folder",
                    path.display()
                )));
            };
            if rel.is_empty() && !created && !replace {
                return Err(Stop::Conflict {
                    target: local_path_string(&path)?,
                    target_is_dir: true,
                });
            }
            written.borrow_mut().record(rel, &path);
            Ok(Some((path, created)))
        },
        |run, rel, mode, mtime, size| copy_one(run, rel, mode, mtime, size),
        |path, source| seal_local_dir(path, source),
    )?;

    // The small ones, many at once. Whatever is not plain (something there
    // already, a refusal, a file that changed) is left to `copy_one`.
    let mut one_by_one = Vec::new();
    let mut together = Vec::new();
    for file in small {
        if left_out.borrow().iter().any(|dir| is_under(&file.rel, dir)) {
            run.leave_out(file.size);
            continue;
        }
        let local = local_under(target, &file.rel);
        let remote = remote_under(source, &file.rel);
        let cut_before = resume_for.zip(local_path_string(&local).ok()).is_some_and(
            |(connection_id, target)| {
                PARTIALS.contains_key(&PartialKey {
                    connection_id: connection_id.to_string(),
                    upload: false,
                    source: remote.clone(),
                    target,
                })
            },
        );
        if cut_before || fs::symlink_metadata(&local).is_ok() {
            one_by_one.push(file);
        } else {
            together.push(SmallDownload {
                file,
                local,
                remote,
                data: None,
                opened: false,
            });
        }
    }
    let mut stop = None;
    // Nothing is left on the server to tidy up, so a stop leaves the rest there.
    let (outcome, _) = pipeline::run_all(sftp, together, true, |ended| {
        let SmallDownload {
            file, local, data, ..
        } = ended;
        // Looked at again: two names can turn out to be one on this disk.
        let Some(data) = data.filter(|_| fs::symlink_metadata(&local).is_err()) else {
            one_by_one.push(file);
            return true;
        };
        let modified = file
            .mtime
            .map(|secs| UNIX_EPOCH + Duration::from_secs(secs));
        let placed = stage_and_rename(&local, file.mode, modified, None, true, |to| {
            to.write_all(&data)
                .map_err(|e| Stop::Failed(format!("Writing failed: {}", e)))
        });
        let ended = placed.and_then(|()| {
            written.borrow_mut().record(&file.rel, &local);
            run.finish_file();
            run.on_chunk(data.len())
        });
        // The first one stays: what was under way with it still ends after it.
        stop = stop.take().or(ended.err());
        stop.is_none()
    });
    if let Some(stop) = stop {
        return Err(stop);
    }
    outcome.map_err(|e| call_error("Could not read", source, &e))?;
    for file in one_by_one {
        run.check()?;
        if copy_one(run, &file.rel, file.mode, file.mtime, file.size)? {
            run.finish_file();
        } else {
            run.leave_out(file.size);
        }
    }
    // Each folder once, not once per file: a rename survives a power cut only
    // once its folder is synced. The root's own folder holds its name.
    if let Some(parent) = target.parent() {
        sync_folder(parent);
    }
    for item in &plan.items {
        if let PlanItem::Dir { rel, .. } = item {
            sync_folder(&local_under(target, rel));
        }
    }
    Ok(())
}

/// A small file on its way down, held whole before anything is written here.
struct SmallDownload {
    file: SmallFile,
    local: PathBuf,
    remote: String,
    opened: bool,
    /// The whole file, once read to the size the walk gave it and no further.
    data: Option<Vec<u8>>,
}

impl Steps for SmallDownload {
    fn bytes(&self) -> usize {
        self.file.size as usize
    }

    fn step(&mut self, pipe: &mut Pipe<'_>, mut answers: Vec<Reply>) -> Vec<u32> {
        if answers.is_empty() {
            return vec![pipe.open_to_read(&self.remote)];
        }
        let size = self.file.size;
        if !self.opened {
            self.opened = true;
            let Some(Reply::Handle(handle)) = answers.pop() else {
                return Vec::new();
            };
            // One read more than it takes, which has to find the end.
            let mut asked: Vec<u32> = (0..=size)
                .step_by(PIECE)
                .map(|at| pipe.read(&handle, at, PIECE))
                .collect();
            if size > 0 && !size.is_multiple_of(PIECE as u64) {
                asked.push(pipe.read(&handle, size, 1));
            }
            asked.push(pipe.close(&handle));
            return asked;
        }
        // The close says nothing about what was read.
        answers.pop();
        let at_end = answers.pop().is_some_and(|last| last.is_eof());
        let mut data = Vec::with_capacity(size as usize);
        for answer in answers {
            if let Reply::Data(piece) = answer {
                data.extend_from_slice(&piece);
            }
        }
        // Less came of one read than was asked, or the file changed.
        self.data = (at_end && data.len() as u64 == size).then_some(data);
        Vec::new()
    }
}

/// Make sure a folder is there, and say whether it had to be created, or
/// `None` when something else is in the way. One that exists keeps its mode,
/// as a replaced file does.
fn ensure_local_dir(path: &Path, mode: Option<u32>) -> Result<Option<bool>, String> {
    if path.is_dir() {
        return Ok(Some(false));
    }
    if fs::symlink_metadata(path).is_ok() {
        return Ok(None);
    }
    let mut builder = fs::DirBuilder::new();
    builder.recursive(true);
    #[cfg(unix)]
    if let Some(mode) = mode {
        use std::os::unix::fs::DirBuilderExt;
        builder.mode(new_folder_mode(mode));
    }
    #[cfg(not(unix))]
    let _ = mode;
    builder
        .create(path)
        .map(|()| Some(true))
        .map_err(|e| format!("Could not create {}: {}", path.display(), e))
}

fn seal_local_dir(path: &Path, source: u32) -> Result<(), String> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let fail = |e: std::io::Error| {
            format!("Could not set the permissions of {}: {}", path.display(), e)
        };
        let created = fs::metadata(path).map_err(fail)?.permissions().mode();
        let sealed = sealed_folder_mode(created, source);
        fs::set_permissions(path, fs::Permissions::from_mode(sealed)).map_err(fail)
    }
    #[cfg(not(unix))]
    {
        let _ = (path, source);
        Ok(())
    }
}

/// Where a download's bytes finally go. A symlink is written through, as
/// `scp` would; a folder in the way is an error, not something to replace.
pub(crate) fn local_target(path: &Path) -> Result<PathBuf, String> {
    let Ok(meta) = fs::symlink_metadata(path) else {
        return Ok(path.to_path_buf());
    };
    if meta.is_dir() || (meta.file_type().is_symlink() && path.is_dir()) {
        return Err(format!("{} is a folder", path.display()));
    }
    if meta.file_type().is_symlink() {
        return fs::canonicalize(path)
            .map_err(|e| format!("Could not follow {}: {}", path.display(), e));
    }
    Ok(path.to_path_buf())
}

/// What tells two files apart on this disk. Two names of one file give the
/// same answer, as `Makefile` and `makefile` do on a disk that folds case.
#[cfg(unix)]
type FileId = (u64, u64);
#[cfg(not(unix))]
type FileId = String;

#[cfg(unix)]
fn file_id(path: &Path) -> Option<FileId> {
    use std::os::unix::fs::MetadataExt;
    fs::metadata(path).ok().map(|meta| (meta.dev(), meta.ino()))
}

#[cfg(not(unix))]
fn file_id(path: &Path) -> Option<FileId> {
    path.exists().then(|| path.to_string_lossy().to_lowercase())
}

/// The files and folders a download has written so far, and the name each
/// came from.
#[derive(Default)]
struct Written(HashMap<FileId, String>);

impl Written {
    /// Whether this download already wrote what is at `path` under another
    /// name: replacing it would lose the first one, so `rel` is skipped (a
    /// `folder` with what it holds) and a note says why.
    fn left_out(&self, run: &mut Run<'_>, rel: &str, path: &Path, folder: bool) -> bool {
        // Any other name of the same file: case, Unicode normalization (`café`
        // twice on APFS) or a link already in the target folder.
        let Some(first) = file_id(path).and_then(|id| self.0.get(&id)) else {
            return false;
        };
        let holds = if folder { " with what it holds" } else { "" };
        let why = if first.to_lowercase() == rel.to_lowercase() {
            format!("it differs from {first} only by case here")
        } else {
            format!("it is the same file here as {first}")
        };
        run.skipped += 1;
        run.notes.push(format!("{rel} was skipped{holds}: {why}"));
        true
    }

    fn record(&mut self, rel: &str, path: &Path) {
        if let Some(id) = file_id(path) {
            self.0.entry(id).or_insert_with(|| rel.to_string());
        }
    }
}

/// Removes the file unless told the file has reached its final name, and
/// counts it in [`STAGED`] meanwhile.
struct RemoveUnlessKept<'a> {
    path: &'a Path,
    keep: bool,
    /// Left for a next attempt: kept now, and still removed at exit.
    for_resume: bool,
}

impl<'a> RemoveUnlessKept<'a> {
    fn new(path: &'a Path) -> Self {
        STAGED.insert(path.to_path_buf());
        Self {
            path,
            keep: false,
            for_resume: false,
        }
    }
}

impl Drop for RemoveUnlessKept<'_> {
    fn drop(&mut self) {
        if self.for_resume {
            return;
        }
        if !self.keep {
            let _ = fs::remove_file(self.path);
        }
        STAGED.remove(self.path);
    }
}

/// Remove the temporary files of downloads that quitting cut short: their
/// threads do not get to. Run at exit. A crash still leaves them.
pub fn remove_staged_downloads() {
    remove_all(&STAGED);
}

fn remove_all(staged: &DashSet<PathBuf>) {
    for path in staged.iter() {
        let _ = fs::remove_file(path.key());
    }
    staged.clear();
}

/// Fill a temporary file beside `target` through `fill`, then rename it into
/// place: `target` is either what it was or the whole new file, never part
/// of one. `mode` applies to a new file; one being replaced keeps its own,
/// so a private file stays private.
pub(crate) fn write_partial<F>(target: &Path, mode: Option<u32>, fill: F) -> Result<(), Stop>
where
    F: FnOnce(&mut fs::File) -> Result<(), Stop>,
{
    stage_and_rename(target, mode, None, None, true, fill)?;
    if let Some(dir) = target.parent() {
        sync_folder(dir);
    }
    Ok(())
}

/// The rename itself survives a power cut only once the folder is synced.
fn sync_folder(dir: &Path) {
    #[cfg(unix)]
    if let Ok(folder) = fs::File::open(dir) {
        let _ = folder.sync_all();
    }
    #[cfg(not(unix))]
    let _ = dir;
}

/// Hand a file's data to the disk before its rename. On macOS `sync_all` is
/// `F_FULLFSYNC`, which also empties the drive's own cache: about 5 ms a file,
/// most of a download of small files. Plain `fsync` there hands the data to the
/// drive, as `fsync` does on Linux.
fn flush_file(file: &fs::File) -> std::io::Result<()> {
    #[cfg(target_os = "macos")]
    {
        use std::os::fd::AsRawFd;
        // SAFETY: the descriptor stays open as long as `file` does.
        if unsafe { libc::fsync(file.as_raw_fd()) } == 0 {
            Ok(())
        } else {
            Err(std::io::Error::last_os_error())
        }
    }
    #[cfg(not(target_os = "macos"))]
    file.sync_all()
}

/// [`write_partial`] without syncing the folder, for a caller that syncs it
/// once for many files. `modified` is the source's modification time, kept
/// where the system allows it (a refusal leaves the time of the copy).
/// With `staging`, the temporary file is its path, gone on with from its offset
/// (where `fill` must start), and kept for a next attempt when the copy fails
/// rather than being cancelled.
fn stage_and_rename<F>(
    target: &Path,
    mode: Option<u32>,
    modified: Option<SystemTime>,
    staging: Option<&Staging>,
    replace: bool,
    fill: F,
) -> Result<(), Stop>
where
    F: FnOnce(&mut fs::File) -> Result<(), Stop>,
{
    let dir = target
        .parent()
        .ok_or_else(|| Stop::Failed(format!("{} has no folder", target.display())))?;
    let staged = staging.map_or_else(|| dir.join(temp_name()), |s| PathBuf::from(&s.path));
    let offset = staging.map_or(0, |s| s.offset);
    let mut options = fs::OpenOptions::new();
    if offset > 0 {
        options.write(true);
    } else {
        options.write(true).create_new(true);
    }
    // Owner write while it is written, so a cut copy can be opened again;
    // `fill_staged` takes it away once the file is whole.
    #[cfg(unix)]
    if let Some(mode) = mode {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode((mode | 0o200) & 0o777);
    }
    let file = options
        .open(&staged)
        .map_err(|e| format!("Could not write in {}: {}", dir.display(), e))?;
    let mut guard = RemoveUnlessKept::new(&staged);
    let place = |staged: &Path| match replace {
        true => fs::rename(staged, target)
            .map_err(|e| Stop::Failed(format!("Could not write {}: {}", target.display(), e))),
        false => place_new_local(staged, target),
    };
    let result = fill_staged(file, &staged, target, offset, mode, modified, fill)
        .and_then(|()| place(&staged));
    match &result {
        Ok(()) => guard.keep = true,
        // A name taken meanwhile: the whole copy stays for a Replace to go on from.
        Err(Stop::Failed(_) | Stop::Conflict { .. }) => guard.for_resume = staging.is_some(),
        Err(_) => {}
    }
    result
}

/// The part of `stage_and_rename` after the temporary file is open, up to its rename.
fn fill_staged<F>(
    mut file: fs::File,
    staged: &Path,
    target: &Path,
    offset: u64,
    mode: Option<u32>,
    modified: Option<SystemTime>,
    fill: F,
) -> Result<(), Stop>
where
    F: FnOnce(&mut fs::File) -> Result<(), Stop>,
{
    if offset > 0 {
        file.seek(SeekFrom::Start(offset))
            .map_err(|e| format!("Could not go on writing {}: {}", staged.display(), e))?;
    }

    let kept = fs::metadata(target).ok().map(|existing| {
        #[cfg_attr(not(unix), allow(unused_mut))]
        let mut kept = existing.permissions();
        // Not setuid, setgid or sticky: new content does not inherit those.
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            kept.set_mode(kept.mode() & 0o777);
        }
        kept
    });
    if let Some(kept) = &kept {
        fs::set_permissions(staged, owner_write(kept, true)).map_err(|e| {
            format!(
                "Could not keep the permissions of {}: {}",
                target.display(),
                e
            )
        })?;
    } else if offset > 0 {
        // Gone on with after the file it was to replace went: it still has that
        // file's permissions from the first attempt, and takes the source's.
        #[cfg(unix)]
        if let Some(mode) = mode {
            let perm = as_created(staged, (mode | 0o200) & 0o777).map_err(|e| {
                format!(
                    "Could not set the permissions of {}: {}",
                    target.display(),
                    e
                )
            })?;
            fs::set_permissions(staged, perm).map_err(|e| {
                format!(
                    "Could not set the permissions of {}: {}",
                    target.display(),
                    e
                )
            })?;
        }
    }
    #[cfg(not(unix))]
    let _ = mode;
    fill(&mut file)?;
    if let Some(time) = modified {
        let _ = file.set_modified(time);
    }
    flush_file(&file)
        .map_err(|e| format!("Could not finish writing {}: {}", target.display(), e))?;
    // Read-only again, as the file it replaces or its source is.
    let end_with = match kept {
        Some(kept) => (!owner_writes(&kept)).then_some(kept),
        #[cfg(unix)]
        None if mode.is_some_and(|mode| mode & 0o200 == 0) => file
            .metadata()
            .ok()
            .map(|made| owner_write(&made.permissions(), false)),
        None => None,
    };
    if let Some(perm) = end_with {
        fs::set_permissions(staged, perm).map_err(|e| {
            format!(
                "Could not set the permissions of {}: {}",
                target.display(),
                e
            )
        })?;
    }
    // Windows cannot rename a file that is open.
    drop(file);
    Ok(())
}

/// The permissions a file created beside `staged` with `mode` gets: what the
/// umask (and a folder's default ACL) leaves, as a fresh download has. Asked
/// of the system with a file, as reading the umask would change it for every
/// thread a moment.
#[cfg(unix)]
fn as_created(staged: &Path, mode: u32) -> std::io::Result<fs::Permissions> {
    use std::os::unix::fs::OpenOptionsExt;
    let probe = staged.with_file_name(temp_name());
    let made = fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(mode)
        .open(&probe)
        .and_then(|file| file.metadata());
    let _ = fs::remove_file(&probe);
    Ok(made?.permissions())
}

/// Put `staged` at `target`, a name that was free when the download began,
/// without replacing what took it since (another download, say): a hard link
/// fails on a name that is taken. A disk without hard links (FAT, exFAT), and
/// Windows, where a read-only twin could not be removed, look just before the
/// rename instead, which a write in between can still beat.
fn place_new_local(staged: &Path, target: &Path) -> Result<(), Stop> {
    let taken = || -> Result<Stop, Stop> {
        Ok(Stop::Conflict {
            target: local_path_string(target)?,
            target_is_dir: target.is_dir(),
        })
    };
    #[cfg(unix)]
    match fs::hard_link(staged, target) {
        Ok(()) => {
            let _ = fs::remove_file(staged);
            return Ok(());
        }
        Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => return Err(taken()?),
        Err(_) => {}
    }
    if fs::symlink_metadata(target).is_ok() {
        return Err(taken()?);
    }
    fs::rename(staged, target)
        .map_err(|e| Stop::Failed(format!("Could not write {}: {}", target.display(), e)))
}

/// Whether the owner may write to a file with `perm`.
fn owner_writes(perm: &fs::Permissions) -> bool {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        perm.mode() & 0o200 != 0
    }
    #[cfg(not(unix))]
    !perm.readonly()
}

/// `perm` with the owner's write given or taken away, and nothing else changed.
fn owner_write(perm: &fs::Permissions, on: bool) -> fs::Permissions {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let mode = perm.mode() & 0o7777;
        fs::Permissions::from_mode(if on { mode | 0o200 } else { mode & !0o200 })
    }
    #[cfg(not(unix))]
    {
        // Windows' read-only attribute, which is all `readonly` is there.
        let mut perm = perm.clone();
        perm.set_readonly(!on);
        perm
    }
}

#[cfg(test)]
mod tests {
    use super::super::browse::{save_forward, TempDir};
    use super::*;
    use std::cell::{Cell, RefCell};
    use std::collections::BTreeSet;
    use std::io::{self, Cursor};
    use std::sync::Mutex;

    fn key(target: &str) -> PartialKey {
        PartialKey {
            connection_id: "c1".to_string(),
            upload: false,
            source: "/srv/big".to_string(),
            target: target.to_string(),
        }
    }

    #[test]
    fn a_reload_stops_every_transfer_running_or_waiting() {
        let running = Arc::new(AtomicBool::new(false));
        TRANSFERS.insert("reload-running".into(), running.clone());
        let waiting = Arc::new(AtomicBool::new(false));
        TRANSFERS.insert("reload-waiting".into(), waiting.clone());
        let told = Arc::new(Mutex::new(Vec::new()));
        let heard = told.clone();
        lock_queue().waiting.push_back(Queued {
            id: "reload-waiting".into(),
            input: TransferInput {
                connection_id: "c".into(),
                direction: TransferDirection::Upload,
                source: "/tmp/a".into(),
                target_dir: "/srv".into(),
                on_conflict: OnConflict::default(),
            },
            pane: None,
            cancel: waiting.clone(),
            emit: Arc::new(move |event| heard.lock().unwrap().push(event)),
        });
        cancel_all();
        assert!(
            running.load(Ordering::SeqCst),
            "a running transfer is asked to stop"
        );
        assert!(waiting.load(Ordering::SeqCst));
        assert!(lock_queue()
            .waiting
            .iter()
            .all(|item| item.id != "reload-waiting"));
        assert!(
            !TRANSFERS.contains_key("reload-waiting"),
            "a waiting one ends at once"
        );
        assert!(matches!(
            told.lock().unwrap().as_slice(),
            [TransferEvent::Cancelled { id }] if id == "reload-waiting"
        ));
        TRANSFERS.remove("reload-running");
    }

    /// Two downloads to one free name: the one that ends second asks, and the
    /// first one's file stays as it was.
    #[test]
    fn a_new_download_does_not_replace_a_file_written_meanwhile() {
        let tmp = TempDir::new("no-replace");
        let target = tmp.0.join("f.txt");
        stage_and_rename(&target, Some(0o644), None, None, false, |file| {
            file.write_all(b"first")
                .map_err(|e| Stop::Failed(e.to_string()))
        })
        .unwrap();
        let second = stage_and_rename(&target, Some(0o644), None, None, false, |file| {
            file.write_all(b"second")
                .map_err(|e| Stop::Failed(e.to_string()))
        });
        assert!(
            matches!(
                &second,
                Err(Stop::Conflict {
                    target_is_dir: false,
                    ..
                })
            ),
            "{:?}",
            second.err().map(Stop::into_message)
        );
        assert_eq!(fs::read(&target).unwrap(), b"first");
        let names: Vec<_> = fs::read_dir(&tmp.0)
            .unwrap()
            .map(|e| e.unwrap().file_name())
            .collect();
        assert_eq!(names, ["f.txt"], "no temporary file left");
    }

    #[test]
    fn a_download_goes_on_from_where_a_failure_left_its_file() {
        let tmp = TempDir::new("resume");
        let target = tmp.0.join("big");
        let from = Fingerprint { size: 10, mtime: 7 };
        let k = key(&local_path_string(&target).unwrap());

        // The first try fails after five bytes: its file stays, listed for the next.
        let first = resume_download(&k, from, &target).unwrap();
        assert_eq!(first.offset, 0);
        let failed = stage_and_rename(&target, None, None, Some(&first), true, |file| {
            file.write_all(b"01234").unwrap();
            Err(Stop::Failed("link lost".to_string()))
        });
        assert!(failed.is_err());
        assert_eq!(fs::read(&first.path).unwrap(), b"01234");
        assert!(super::STAGED.contains(Path::new(&first.path)));
        PARTIALS.insert(
            k.clone(),
            Partial {
                staged: first.path.clone(),
                from,
                sound: u64::MAX,
            },
        );

        // The next starts at five, in the same file, and only writes the rest.
        let second = resume_download(&k, from, &target).unwrap();
        assert_eq!(
            (second.path.as_str(), second.offset),
            (first.path.as_str(), 5)
        );
        stage_and_rename(&target, None, None, Some(&second), true, |file| {
            file.write_all(b"56789")
                .map_err(|e| Stop::Failed(e.to_string()))
        })
        .unwrap();
        assert_eq!(fs::read(&target).unwrap(), b"0123456789");
        assert!(!Path::new(&first.path).exists());
        assert!(!super::STAGED.contains(Path::new(&first.path)));
        assert!(!PARTIALS.contains_key(&k));
    }

    /// A name taken just before the rename keeps the whole copy for a Replace,
    /// which then only renames it; a copy without a retry still leaves nothing.
    #[test]
    fn a_download_whose_name_was_taken_keeps_its_copy_for_a_replace() {
        let tmp = TempDir::new("resume-conflict");
        let target = tmp.0.join("f");
        let from = Fingerprint { size: 5, mtime: 7 };
        let k = key(&local_path_string(&target).unwrap());
        let first = resume_download(&k, from, &target).unwrap();
        let taken = stage_and_rename(&target, None, None, Some(&first), false, |file| {
            file.write_all(b"01234").unwrap();
            fs::write(&target, "first").unwrap();
            Ok(())
        });
        assert!(matches!(taken, Err(Stop::Conflict { .. })));
        assert_eq!(fs::read(&first.path).unwrap(), b"01234");
        assert!(super::STAGED.contains(Path::new(&first.path)));
        remember_partial(&k, &first.path, from, u64::MAX, forget_staged);

        let second = resume_download(&k, from, &target).unwrap();
        assert_eq!(
            (second.path.as_str(), second.offset),
            (first.path.as_str(), 5)
        );
        stage_and_rename(&target, None, None, Some(&second), true, |_| Ok(())).unwrap();
        assert_eq!(fs::read(&target).unwrap(), b"01234");
        assert!(!super::STAGED.contains(Path::new(&first.path)));

        let other = tmp.0.join("g");
        fs::write(&other, "there").unwrap();
        let taken = stage_and_rename(&other, None, None, None, false, |file| {
            file.write_all(b"x")
                .map_err(|e| Stop::Failed(e.to_string()))
        });
        assert!(matches!(taken, Err(Stop::Conflict { .. })));
        let mut names: Vec<_> = fs::read_dir(&tmp.0)
            .unwrap()
            .map(|e| e.unwrap().file_name())
            .collect();
        names.sort();
        assert_eq!(names, ["f", "g"], "no temporary file left");
    }

    /// A resumed download whose target went takes the source's mode as a fresh
    /// one does, through the umask: 0666 on the server is 0644 here, not 0666.
    #[cfg(unix)]
    #[test]
    fn a_resumed_download_takes_the_mode_a_fresh_one_gets() {
        use std::os::unix::fs::PermissionsExt;
        let tmp = TempDir::new("resume-umask");
        let fresh = tmp.0.join("fresh");
        let write = |file: &mut fs::File| {
            file.write_all(b"x")
                .map_err(|e| Stop::Failed(e.to_string()))
        };
        stage_and_rename(&fresh, Some(0o666), None, None, true, write).unwrap();
        let fresh_mode = fs::metadata(&fresh).unwrap().permissions().mode() & 0o777;

        let target = tmp.0.join("resumed");
        let staged = tmp.0.join(temp_name());
        fs::write(&staged, b"0").unwrap();
        fs::set_permissions(&staged, fs::Permissions::from_mode(0o600)).unwrap();
        let staging = Staging {
            path: local_path_string(&staged).unwrap(),
            offset: 1,
        };
        stage_and_rename(&target, Some(0o666), None, Some(&staging), true, write).unwrap();
        let resumed_mode = fs::metadata(&target).unwrap().permissions().mode() & 0o777;
        assert_eq!(resumed_mode, fresh_mode);
    }

    /// A read-only source, or a read-only file being replaced, still gives a
    /// temporary file that can be opened again: the retry goes on with it, and
    /// the file ends read-only.
    #[cfg(unix)]
    #[test]
    fn a_read_only_file_cut_short_goes_on_on_retry() {
        use std::os::unix::fs::PermissionsExt;
        for replacing in [false, true] {
            let tmp = TempDir::new("resume-read-only");
            let target = tmp.0.join("big");
            if replacing {
                fs::write(&target, "old").unwrap();
                fs::set_permissions(&target, fs::Permissions::from_mode(0o444)).unwrap();
            }
            let from = Fingerprint { size: 10, mtime: 7 };
            let k = key(&local_path_string(&target).unwrap());

            let first = resume_download(&k, from, &target).unwrap();
            let failed = stage_and_rename(&target, Some(0o444), None, Some(&first), true, |file| {
                file.write_all(b"01234").unwrap();
                Err(Stop::Failed("link lost".to_string()))
            });
            assert!(failed.is_err());
            PARTIALS.insert(
                k.clone(),
                Partial {
                    staged: first.path.clone(),
                    from,
                    sound: u64::MAX,
                },
            );

            let second = resume_download(&k, from, &target).unwrap();
            assert_eq!(
                (second.path.as_str(), second.offset),
                (first.path.as_str(), 5)
            );
            stage_and_rename(&target, Some(0o444), None, Some(&second), true, |file| {
                file.write_all(b"56789")
                    .map_err(|e| Stop::Failed(e.to_string()))
            })
            .unwrap();
            assert_eq!(fs::read(&target).unwrap(), b"0123456789");
            assert_eq!(
                fs::metadata(&target).unwrap().permissions().mode() & 0o777,
                0o444
            );
        }
    }

    #[test]
    fn a_link_lost_while_looking_at_a_cut_copy_keeps_it_for_the_next_retry() {
        let k = key("/srv/big-lost-again");
        let from = Fingerprint { size: 10, mtime: 7 };
        let cut = Partial {
            staged: "/srv/.ssix-part-cut".to_string(),
            from,
            sound: u64::MAX,
        };
        PARTIALS.insert(k.clone(), cut);
        let removed = std::cell::Cell::new(false);
        let result = resume_or_start(
            &k,
            from,
            "/srv/.ssix-part-new".to_string(),
            |_| Err(Stop::Failed("link lost".to_string())),
            |_| removed.set(true),
        );
        assert!(result.is_err());
        assert!(!removed.get(), "the cut copy was removed");
        assert_eq!(PARTIALS.get(&k).unwrap().staged, "/srv/.ssix-part-cut");
        PARTIALS.remove(&k);
    }

    #[test]
    fn a_cancelled_copy_leaves_nothing_to_go_on_with() {
        let tmp = TempDir::new("resume-cancel");
        let target = tmp.0.join("big");
        let k = key(&local_path_string(&target).unwrap());
        let staging = resume_download(&k, Fingerprint { size: 10, mtime: 7 }, &target).unwrap();
        let _ = stage_and_rename(&target, None, None, Some(&staging), true, |file| {
            file.write_all(b"01234").unwrap();
            Err(Stop::Cancelled)
        });
        assert!(!Path::new(&staging.path).exists());
        assert!(!super::STAGED.contains(Path::new(&staging.path)));
    }

    #[test]
    fn an_empty_cut_copy_is_started_over_rather_than_opened_as_new() {
        let tmp = TempDir::new("resume-empty");
        let target = tmp.0.join("big");
        let k = key(&local_path_string(&target).unwrap());
        let left = tmp.0.join(".ssix-part-empty");
        fs::write(&left, b"").unwrap();
        let from = Fingerprint { size: 10, mtime: 7 };
        PARTIALS.insert(
            k.clone(),
            Partial {
                staged: local_path_string(&left).unwrap(),
                from,
                sound: u64::MAX,
            },
        );
        let staging = resume_download(&k, from, &target).unwrap();
        assert_ne!(Path::new(&staging.path), left);
        assert!(!left.exists());
        // And the copy, opening a new file, can be made.
        stage_and_rename(&target, None, None, Some(&staging), true, |file| {
            file.write_all(b"0123456789")
                .map_err(|e| Stop::Failed(e.to_string()))
        })
        .unwrap();
    }

    /// A server may have done a later write and not an earlier one: the size of
    /// what it left says nothing about the hole before its end.
    #[test]
    fn a_cut_copy_goes_on_from_what_was_confirmed_not_from_its_size() {
        let k = key("/srv/big-with-a-hole");
        let from = Fingerprint {
            size: 100,
            mtime: 7,
        };
        let resumed = |sound| {
            remember_partial(&k, "/srv/.ssix-part-cut", from, sound, |_| {});
            let removed = std::cell::Cell::new(false);
            let fresh = "/srv/.ssix-part-new".to_string();
            let staging =
                resume_or_start(&k, from, fresh, |_| Ok(Some(80)), |_| removed.set(true)).unwrap();
            (staging.path, staging.offset, removed.get())
        };
        assert_eq!(resumed(30), ("/srv/.ssix-part-cut".to_string(), 30, false));
        assert_eq!(resumed(90), ("/srv/.ssix-part-cut".to_string(), 80, false));
        // A small file sent whole at once: nothing is known of it.
        assert_eq!(resumed(0), ("/srv/.ssix-part-new".to_string(), 0, true));
    }

    #[test]
    fn a_failed_upload_keeps_its_file_only_when_the_link_is_gone() {
        const PART: &str = "/d/.ssix-part-x";
        // The link answers: the failure was something else, and the file goes.
        let live = ScriptedServer::new(&[PART], &[]);
        assert!(!left_for_retry(&live, PART));
        assert!(live.files().is_empty());
        // The link is gone: the file stays for a retry.
        let mut gone = ScriptedServer::new(&[PART], &[]);
        gone.unlink_error = Some(ssh2::ErrorCode::Session(-7));
        assert!(left_for_retry(&gone, PART));
    }

    #[test]
    fn a_source_changed_since_the_cut_starts_over_and_drops_the_old_file() {
        let tmp = TempDir::new("resume-changed");
        let target = tmp.0.join("big");
        let k = key(&local_path_string(&target).unwrap());
        let left = tmp.0.join(".ssix-part-old");
        fs::write(&left, b"01234").unwrap();
        let staged = local_path_string(&left).unwrap();
        let cut = Fingerprint { size: 10, mtime: 7 };

        // Rewritten on the server since: same size, another time.
        PARTIALS.insert(
            k.clone(),
            Partial {
                staged: staged.clone(),
                from: cut,
                sound: u64::MAX,
            },
        );
        let fresh = resume_download(&k, Fingerprint { size: 10, mtime: 8 }, &target).unwrap();
        assert_eq!(fresh.offset, 0);
        assert_ne!(fresh.path, staged);
        assert!(!left.exists());

        // A left file longer than the source is not gone on with either.
        fs::write(&left, b"0123456789AB").unwrap();
        PARTIALS.insert(
            k.clone(),
            Partial {
                staged: staged.clone(),
                from: cut,
                sound: u64::MAX,
            },
        );
        let fresh = resume_download(&k, cut, &target).unwrap();
        assert_eq!(fresh.offset, 0);
        assert!(!left.exists());
    }

    /// A whole download kept after a conflict goes once the answer is not Replace;
    /// for a Replace it stays for the copy to go on from.
    #[test]
    fn a_copy_kept_for_a_conflict_goes_unless_the_answer_is_replace() {
        let dir = std::env::temp_dir().join(format!("ssix-kept-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&dir).unwrap();
        let keep = |id: &str, name: &str| {
            let staged = dir.join(name).to_string_lossy().into_owned();
            fs::write(&staged, "whole").unwrap();
            let key = PartialKey {
                connection_id: id.to_string(),
                upload: false,
                source: format!("/remote/{name}"),
                target: format!("/local/{name}"),
            };
            let from = Fingerprint { size: 5, mtime: 1 };
            remember_partial(&key, &staged, from, u64::MAX, forget_staged);
            KEPT_FOR_ANSWER
                .entry(id.to_string())
                .or_default()
                .push((key.clone(), staged.clone()));
            (key, staged)
        };
        let (skipped, skipped_file) = keep("kept-skip", "a");
        sftp_conflict_answered("kept-skip".to_string(), false);
        assert!(!Path::new(&skipped_file).exists());
        assert!(!PARTIALS.contains_key(&skipped));

        let (replaced, replaced_file) = keep("kept-replace", "b");
        sftp_conflict_answered("kept-replace".to_string(), true);
        assert!(Path::new(&replaced_file).exists());
        assert!(PARTIALS.contains_key(&replaced));
        forget_staged(&replaced_file);
        PARTIALS.remove(&replaced);

        // Another copy of the same file took over its place in the list meanwhile.
        let (taken, taken_file) = keep("kept-taken", "c");
        let newer = dir.join("c2").to_string_lossy().into_owned();
        PARTIALS.get_mut(&taken).unwrap().staged = newer.clone();
        sftp_conflict_answered("kept-taken".to_string(), false);
        assert!(Path::new(&taken_file).exists());
        assert_eq!(PARTIALS.remove(&taken).unwrap().1.staged, newer);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_copy_kept_beside_takes_a_number_before_its_extension() {
        assert_eq!(keep_both_name("report.txt", false, 1), "report (1).txt");
        assert_eq!(
            keep_both_name("archive.tar.gz", false, 2),
            "archive (2).tar.gz"
        );
        assert_eq!(keep_both_name("photos", false, 1), "photos (1)");
        assert_eq!(keep_both_name(".bashrc", false, 1), ".bashrc (1)");
        assert_eq!(keep_both_name(".config.json", false, 3), ".config (3).json");
        assert_eq!(keep_both_name("café.md", false, 1), "café (1).md");
        // A folder's dot is part of its name.
        assert_eq!(keep_both_name("v1.2", true, 1), "v1.2 (1)");
    }

    #[test]
    fn the_first_free_name_is_taken_and_a_lookup_error_stops() {
        let taken = ["a (1).txt", "a (2).txt"];
        assert_eq!(
            free_name("a.txt", false, |c| Ok(taken.contains(&c))).unwrap(),
            "a (3).txt"
        );
        assert!(matches!(
            free_name("a.txt", false, |_| Err("gone".to_string())),
            Err(Stop::Failed(e)) if e == "gone"
        ));
        assert!(matches!(
            free_name("a.txt", false, |_| Ok(true)),
            Err(Stop::Failed(_))
        ));
    }

    #[test]
    fn a_refused_time_keeps_the_upload_and_a_lost_connection_ends_it() {
        use ssh2::{Error, ErrorCode};
        let refused = Error::new(ErrorCode::SFTP(3), "permission denied");
        assert!(times_kept(Err(refused)).is_ok());
        let lost = Error::new(ErrorCode::Session(-43), "timed out");
        assert!(times_kept(Err(lost)).is_err());
        assert!(times_kept(Ok(())).is_ok());
    }

    #[test]
    fn times_past_2106_are_not_sent() {
        let tmp = TempDir::new("mtime-cap");
        let path = tmp.0.join("f");
        let file = fs::File::create(&path).unwrap();
        file.set_modified(UNIX_EPOCH + Duration::from_secs(1_000_000_000))
            .unwrap();
        assert_eq!(
            source_times(&file.metadata().unwrap()).map(|t| t.1),
            Some(1_000_000_000)
        );
        file.set_modified(UNIX_EPOCH + Duration::from_secs(u64::from(u32::MAX) + 1))
            .unwrap();
        assert_eq!(source_times(&file.metadata().unwrap()), None);
    }

    #[test]
    fn a_download_keeps_the_source_modification_time() {
        let tmp = TempDir::new("keep-mtime");
        let target = tmp.0.join("f");
        let when = UNIX_EPOCH + Duration::from_secs(1_000_000_000);
        stage_and_rename(&target, None, Some(when), None, true, |file| {
            file.write_all(b"data")
                .map_err(|e| Stop::Failed(e.to_string()))
        })
        .unwrap();
        assert_eq!(fs::metadata(&target).unwrap().modified().unwrap(), when);
        let meta = fs::metadata(&target).unwrap();
        assert_eq!(
            source_times(&meta).map(|(_, mtime)| mtime),
            Some(1_000_000_000)
        );
    }

    #[test]
    fn every_part_of_a_path_is_checked_for_its_spelling() {
        let parts: Vec<&str> = path_prefixes("docs/sub/readme").collect();
        assert_eq!(parts, ["docs", "docs/sub", "docs/sub/readme"]);
        assert_eq!(path_prefixes("readme").collect::<Vec<_>>(), ["readme"]);
    }

    /// A reader that fails after a first chunk of data, like a dropped link.
    struct FailsAfter(Cursor<Vec<u8>>);
    impl Read for FailsAfter {
        fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
            match self.0.read(buf)? {
                0 => Err(io::Error::other("connection lost")),
                n => Ok(n),
            }
        }
    }

    fn entries_of(dir: &Path) -> Vec<String> {
        let mut names: Vec<String> = fs::read_dir(dir)
            .unwrap()
            .map(|e| e.unwrap().file_name().to_str().unwrap().to_string())
            .collect();
        names.sort();
        names
    }

    #[test]
    fn a_chunk_grows_only_while_the_link_keeps_up() {
        let quick = Duration::from_millis(50);
        let middling = Duration::from_secs(1);
        let slow = Duration::from_secs(3);
        let max = MAX_CHUNK_BYTES;
        assert_eq!(
            next_chunk(CHUNK_BYTES, CHUNK_BYTES, quick, max),
            CHUNK_BYTES * 2
        );
        assert_eq!(
            next_chunk(max, max, quick, max),
            max,
            "never above the most"
        );
        assert_eq!(
            next_chunk(CHUNK_BYTES, CHUNK_BYTES, quick, CHUNK_BYTES),
            CHUNK_BYTES
        );
        assert_eq!(
            next_chunk(CHUNK_BYTES * 2, CHUNK_BYTES, quick, max),
            CHUNK_BYTES * 2,
            "short read"
        );
        assert_eq!(
            next_chunk(CHUNK_BYTES * 2, CHUNK_BYTES * 2, middling, max),
            CHUNK_BYTES * 2
        );
        assert_eq!(
            next_chunk(CHUNK_BYTES * 4, CHUNK_BYTES * 4, slow, max),
            CHUNK_BYTES * 2
        );
        assert_eq!(
            next_chunk(CHUNK_BYTES, CHUNK_BYTES, slow, max),
            CHUNK_BYTES,
            "never below the first"
        );
    }

    /// A server behind libssh2's write: it is offered everything not confirmed
    /// yet and confirms the oldest piece.
    struct Confirms {
        got: Vec<u8>,
        most: usize,
        fails_after: usize,
        /// Where the last byte offered ends.
        offered_to: usize,
        calls: usize,
    }

    impl Write for Confirms {
        fn write(&mut self, offered: &[u8]) -> std::io::Result<usize> {
            if self.got.len() >= self.fails_after {
                return Err(std::io::Error::other("cut"));
            }
            self.most = self.most.max(offered.len());
            self.offered_to = self.got.len() + offered.len();
            self.calls += 1;
            if self.calls.is_multiple_of(3) {
                return Ok(0);
            }
            let piece = offered.len().min(30_000);
            self.got.extend_from_slice(&offered[..piece]);
            Ok(piece)
        }
        fn flush(&mut self) -> std::io::Result<()> {
            Ok(())
        }
    }

    #[test]
    fn an_upload_keeps_more_on_its_way_than_it_waits_for() {
        let data: Vec<u8> = (0..5 * MAX_WINDOW_BYTES + 7)
            .map(|i| (i % 251) as u8)
            .collect();
        let mut server = Confirms {
            got: Vec::new(),
            most: 0,
            fails_after: usize::MAX,
            offered_to: 0,
            calls: 0,
        };
        let mut told = 0;
        copy_windowed(
            &mut Cursor::new(data.clone()),
            &mut server,
            &mut |n| {
                told += n;
                Ok(())
            },
            MAX_WINDOW_BYTES,
        )
        .unwrap();
        assert!(server.got == data, "every byte, in order");
        assert_eq!(told, data.len());
        assert!(server.most > MAX_WINDOW_BYTES / 2, "{}", server.most);
        assert!(server.most <= MAX_WINDOW_BYTES, "{}", server.most);

        // Cut on the way, only what was confirmed was told.
        let mut server = Confirms {
            got: Vec::new(),
            most: 0,
            fails_after: 300_000,
            offered_to: 0,
            calls: 0,
        };
        let mut told = 0;
        let cut = copy_windowed(
            &mut Cursor::new(data),
            &mut server,
            &mut |n| {
                told += n;
                Ok(())
            },
            MAX_WINDOW_BYTES,
        );
        assert!(matches!(cut, Err(Stop::Failed(_))), "{:?}", cut);
        assert_eq!(told, server.got.len());

        // Cancelled, nothing offered is left half sent.
        let mut server = Confirms {
            got: Vec::new(),
            most: 0,
            fails_after: usize::MAX,
            offered_to: 0,
            calls: 0,
        };
        let mut told = 0;
        let cancelled = copy_windowed(
            &mut Cursor::new(vec![1; 5 * MAX_WINDOW_BYTES]),
            &mut server,
            &mut |n| {
                told += n;
                if told > MAX_WINDOW_BYTES {
                    return Err(Stop::Cancelled);
                }
                Ok(())
            },
            MAX_WINDOW_BYTES,
        );
        assert!(matches!(cancelled, Err(Stop::Cancelled)), "{:?}", cancelled);
        assert_eq!(server.got.len(), server.offered_to);
        assert!(server.got.len() < 3 * MAX_WINDOW_BYTES, "and no more read");

        // Nor when the source cannot be read any further.
        struct Broken;
        impl Read for Broken {
            fn read(&mut self, _: &mut [u8]) -> std::io::Result<usize> {
                Err(std::io::Error::other("unplugged"))
            }
        }
        let mut server = Confirms {
            got: Vec::new(),
            most: 0,
            fails_after: usize::MAX,
            offered_to: 0,
            calls: 0,
        };
        let broken = copy_windowed(
            &mut Cursor::new(vec![1; MAX_WINDOW_BYTES]).chain(Broken),
            &mut server,
            &mut |_| Ok(()),
            MAX_WINDOW_BYTES,
        );
        assert!(matches!(broken, Err(Stop::Failed(_))), "{:?}", broken);
        assert_eq!(server.got.len(), MAX_WINDOW_BYTES);
    }

    #[test]
    fn a_copy_is_the_same_only_with_both_its_size_and_its_time() {
        assert!(same_file((5, Some(9)), (Some(5), Some(9))));
        assert!(!same_file((5, Some(9)), (Some(6), Some(9))));
        assert!(!same_file((5, Some(9)), (Some(5), Some(8))));
        assert!(!same_file((5, None), (Some(5), None)), "no time to compare");
        assert!(!same_file((5, Some(9)), (None, Some(9))));
    }

    #[test]
    fn a_growing_copy_arrives_whole_in_fewer_chunks() {
        let data: Vec<u8> = (0..5 * MAX_CHUNK_BYTES + 7)
            .map(|i| (i % 251) as u8)
            .collect();
        let mut out = Vec::new();
        let mut sizes = Vec::new();
        copy_stream_growing(&mut Cursor::new(data.clone()), &mut out, &mut |n| {
            sizes.push(n);
            Ok(())
        })
        .unwrap();
        assert_eq!(out, data);
        assert_eq!(&sizes[..3], [CHUNK_BYTES, MAX_CHUNK_BYTES, MAX_CHUNK_BYTES]);
        assert!(sizes.iter().all(|&n| n <= MAX_CHUNK_BYTES));
    }

    #[test]
    fn a_finished_copy_arrives_whole_under_its_name() {
        let tmp = TempDir::new("whole");
        let target = tmp.0.join("out.bin");
        let data = vec![7u8; CHUNK_BYTES * 2 + 5];
        let mut chunks = 0;
        write_partial(&target, None, |file| {
            let mut source = Cursor::new(data.clone());
            copy_stream(&mut source, file, &mut |_| {
                chunks += 1;
                Ok(())
            })
        })
        .unwrap();
        assert_eq!(fs::read(&target).unwrap(), data);
        assert_eq!(chunks, 3, "the file must go through in chunks");
        assert_eq!(entries_of(&tmp.0), ["out.bin"]);
    }

    /// Only a disk that folds case, like the default on macOS and Windows,
    /// can show it; elsewhere the test has nothing to check.
    #[test]
    fn a_case_twin_is_skipped_where_the_disk_folds_case() {
        let tmp = TempDir::new("case");
        fs::write(tmp.0.join("a"), "").unwrap();
        let folds_case = tmp.0.join("A").exists();
        fs::remove_file(tmp.0.join("a")).unwrap();
        if !folds_case {
            return;
        }
        let cancel = AtomicBool::new(false);
        let mut run = Run::new("t", &cancel, Arc::new(|_| {}));
        let mut written = Written::default();
        let makefile = tmp.0.join("Makefile");
        fs::write(&makefile, "first").unwrap();
        written.record("Makefile", &makefile);
        assert!(written.left_out(&mut run, "makefile", &tmp.0.join("makefile"), false));
        // A folder whose twin is a file, and a file whose twin is a folder.
        let docs = tmp.0.join("docs");
        fs::write(&docs, "").unwrap();
        written.record("docs", &docs);
        assert!(written.left_out(&mut run, "Docs", &tmp.0.join("Docs"), true));
        let src = tmp.0.join("Src");
        fs::create_dir(&src).unwrap();
        written.record("Src", &src);
        assert!(written.left_out(&mut run, "src", &tmp.0.join("src"), false));
        // Any other name for something written: `café` in NFD after NFC on
        // APFS, or a link the target folder already held.
        assert!(written.left_out(&mut run, "other", &makefile, false));
        assert_eq!(run.skipped, 4);
        assert_eq!(
            run.notes,
            [
                "makefile was skipped: it differs from Makefile only by case here",
                "Docs was skipped with what it holds: it differs from docs only by case here",
                "src was skipped: it differs from Src only by case here",
                "other was skipped: it is the same file here as Makefile",
            ]
        );
    }

    /// A name the other end cannot take is skipped with a note, so it is not
    /// counted among links and special files.
    #[cfg(unix)]
    #[test]
    fn a_name_that_cannot_be_used_is_skipped_with_a_note() {
        let tmp = TempDir::new("badname");
        fs::create_dir(tmp.0.join("sub")).unwrap();
        fs::write(tmp.0.join("sub").join("bad\nname"), "").unwrap();
        fs::write(tmp.0.join("ok"), "").unwrap();
        let plan = plan_local(&tmp.0, &AtomicBool::new(false)).unwrap();
        assert_eq!((plan.files, plan.skipped), (1, 1));
        assert_eq!(
            plan.notes,
            ["sub/bad\\nname was skipped: its name cannot be used on the server"]
        );
        let cancel = AtomicBool::new(false);
        let mut run = Run::new("t", &cancel, Arc::new(|_| {}));
        run.begin(&plan);
        assert_eq!(run.notes, plan.notes);
    }

    /// What a left out folder holds is left out with it, and nothing else.
    #[test]
    fn a_folder_left_out_takes_what_it_holds_with_it() {
        let dir = |rel: &str| PlanItem::Dir {
            rel: rel.to_string(),
            mode: None,
        };
        let file = |rel: &str| PlanItem::File {
            rel: rel.to_string(),
            mode: None,
            size: 0,
            mtime: None,
        };
        let plan = Plan {
            items: vec![
                dir(""),
                dir("Foo"),
                file("Foo/x"),
                dir("Foo/deep"),
                file("Foo/deep/y"),
                file("Foobar"),
                dir("foo"),
                file("foo/z"),
            ],
            ..Plan::default()
        };
        let cancel = AtomicBool::new(false);
        let mut run = Run::new("t", &cancel, Arc::new(|_| {}));
        let seen = RefCell::new(Vec::new());
        carry_out(
            &mut run,
            &plan,
            |_, rel, _| {
                seen.borrow_mut().push(rel.to_string());
                Ok((rel != "Foo").then_some(((), false)))
            },
            |_, rel, _, _, _| {
                seen.borrow_mut().push(rel.to_string());
                Ok(true)
            },
            |_, _| Ok(()),
        )
        .unwrap();
        assert_eq!(seen.into_inner(), ["", "Foo", "Foobar", "foo", "foo/z"]);
    }

    #[test]
    fn a_transfer_carries_at_most_max_notes() {
        let mut notes: Vec<String> = (0..MAX_NOTES + 7).map(|i| i.to_string()).collect();
        assert_eq!(cap_notes(&mut notes), 7);
        assert_eq!(notes.len(), MAX_NOTES);
        assert_eq!(notes[0], "0");
        let mut few = vec!["a".to_string()];
        assert_eq!(cap_notes(&mut few), 0);
        assert_eq!(few, ["a"]);
    }

    /// What is left out leaves the totals, so progress can reach them.
    #[test]
    fn what_is_left_out_leaves_the_totals() {
        let mut plan = Plan::default();
        plan.items.push(PlanItem::Dir {
            rel: String::new(),
            mode: None,
        });
        plan.items.push(PlanItem::Dir {
            rel: "Foo".into(),
            mode: None,
        });
        plan.add_file("Foo/x".into(), 10, None, None);
        plan.add_file("twin".into(), 20, None, None);
        plan.add_file("kept".into(), 5, None, None);
        let cancel = AtomicBool::new(false);
        let mut run = Run::new("t", &cancel, Arc::new(|_| {}));
        carry_out(
            &mut run,
            &plan,
            |_, rel, _| Ok((rel != "Foo").then_some(((), false))),
            |run, rel, _, _, _| {
                if rel == "twin" {
                    return Ok(false);
                }
                run.on_chunk(5)?;
                Ok(true)
            },
            |_, _| Ok(()),
        )
        .unwrap();
        assert_eq!((run.bytes_done, run.bytes_total), (5, 5));
        assert_eq!((run.files_done, run.files_total), (1, 1));
    }

    #[test]
    fn a_download_being_written_is_known_until_it_ends() {
        let tmp = TempDir::new("staged");
        let staged_here = || super::STAGED.iter().any(|path| path.starts_with(&tmp.0));
        write_partial(&tmp.0.join("f"), None, |_| {
            assert!(staged_here());
            Ok(())
        })
        .unwrap();
        assert!(!staged_here());

        let left = tmp.0.join(".ssix-part-left");
        fs::write(&left, "").unwrap();
        let staged = DashSet::new();
        staged.insert(left.clone());
        remove_all(&staged);
        assert!(!left.exists());
        assert!(staged.is_empty());
    }

    #[test]
    fn a_failed_copy_leaves_nothing_under_the_final_name() {
        let tmp = TempDir::new("failed");
        let target = tmp.0.join("out.bin");
        let result = write_partial(&target, None, |file| {
            let mut source = FailsAfter(Cursor::new(vec![1u8; 1024]));
            copy_stream(&mut source, file, &mut |_| Ok(()))
        });
        assert!(matches!(result, Err(Stop::Failed(ref e)) if e.contains("connection lost")));
        assert!(!target.exists());
        assert!(entries_of(&tmp.0).is_empty(), "{:?}", entries_of(&tmp.0));
    }

    #[test]
    fn a_cancelled_copy_keeps_the_old_file_and_no_partial_one() {
        let tmp = TempDir::new("cancel");
        let target = tmp.0.join("out.bin");
        fs::write(&target, "previous").unwrap();
        let result = write_partial(&target, None, |file| {
            let mut source = Cursor::new(vec![1u8; CHUNK_BYTES * 3]);
            copy_stream(&mut source, file, &mut |_| Err(Stop::Cancelled))
        });
        assert_eq!(result, Err(Stop::Cancelled));
        assert_eq!(fs::read_to_string(&target).unwrap(), "previous");
        assert_eq!(entries_of(&tmp.0), ["out.bin"]);
    }

    #[cfg(unix)]
    #[test]
    fn a_replaced_file_keeps_its_mode_and_a_new_one_takes_the_sources() {
        use std::os::unix::fs::PermissionsExt;
        let tmp = TempDir::new("mode");
        let private = tmp.0.join("private");
        fs::write(&private, "old").unwrap();
        fs::set_permissions(&private, fs::Permissions::from_mode(0o600)).unwrap();
        write_partial(&private, Some(0o644), |file| {
            file.write_all(b"new")
                .map_err(|e| Stop::Failed(e.to_string()))
        })
        .unwrap();
        assert_eq!(fs::read_to_string(&private).unwrap(), "new");
        let mode = fs::metadata(&private).unwrap().permissions().mode();
        assert_eq!(mode & 0o777, 0o600, "a private file must stay private");

        let fresh = tmp.0.join("fresh");
        write_partial(&fresh, Some(0o100600), |_| Ok(())).unwrap();
        let mode = fs::metadata(&fresh).unwrap().permissions().mode();
        assert_eq!(mode & 0o777, 0o600);

        // New content must not inherit the right to run as the file's owner.
        let tool = tmp.0.join("tool");
        fs::write(&tool, "old").unwrap();
        fs::set_permissions(&tool, fs::Permissions::from_mode(0o4755)).unwrap();
        write_partial(&tool, None, |_| Ok(())).unwrap();
        let mode = fs::metadata(&tool).unwrap().permissions().mode();
        assert_eq!(mode & 0o7777, 0o755);
    }

    #[cfg(unix)]
    #[test]
    fn a_download_writes_through_a_symlink_and_never_over_a_folder() {
        use std::os::unix::fs::symlink;
        let tmp = TempDir::new("targets");
        fs::write(tmp.0.join("real"), "x").unwrap();
        symlink(tmp.0.join("real"), tmp.0.join("link")).unwrap();
        assert_eq!(
            local_target(&tmp.0.join("link")).unwrap(),
            tmp.0.join("real")
        );
        assert_eq!(local_target(&tmp.0.join("new")).unwrap(), tmp.0.join("new"));

        fs::create_dir(tmp.0.join("dir")).unwrap();
        symlink(tmp.0.join("dir"), tmp.0.join("dirlink")).unwrap();
        assert!(local_target(&tmp.0.join("dir")).is_err());
        assert!(local_target(&tmp.0.join("dirlink")).is_err());
    }

    /// A server whose renames refuse an existing target, like OpenSSH's, and
    /// refuse the calls a test lists, counted from zero.
    struct ScriptedServer {
        files: RefCell<BTreeSet<String>>,
        folders: Vec<String>,
        refused_renames: Vec<usize>,
        renames: Cell<usize>,
        /// How a removal fails, when it does.
        unlink_error: Option<ssh2::ErrorCode>,
        /// A rename that lands, then times out before its reply.
        rename_times_out: bool,
    }

    impl ScriptedServer {
        fn new(files: &[&str], refused_renames: &[usize]) -> Self {
            Self {
                files: RefCell::new(files.iter().map(|f| f.to_string()).collect()),
                folders: Vec::new(),
                refused_renames: refused_renames.to_vec(),
                renames: Cell::new(0),
                unlink_error: None,
                rename_times_out: false,
            }
        }

        fn files(&self) -> Vec<String> {
            self.files.borrow().iter().cloned().collect()
        }
    }

    impl ReplaceCalls for ScriptedServer {
        fn rename(&self, from: &str, to: &str) -> Result<(), ssh2::Error> {
            let call = self.renames.replace(self.renames.get() + 1);
            let refused = ssh2::Error::new(ssh2::ErrorCode::SFTP(4), "refused");
            if self.refused_renames.contains(&call) {
                return Err(refused);
            }
            let mut files = self.files.borrow_mut();
            if files.contains(to) || !files.remove(from) {
                return Err(refused);
            }
            files.insert(to.to_string());
            if self.rename_times_out {
                return Err(ssh2::Error::new(ssh2::ErrorCode::Session(-9), "timed out"));
            }
            Ok(())
        }

        fn existing(&self, path: &str) -> Result<Option<bool>, ssh2::Error> {
            let is_dir = self.folders.iter().any(|f| f == path);
            Ok(self.files.borrow().contains(path).then_some(is_dir))
        }

        fn unlink(&self, path: &str) -> Result<(), ssh2::Error> {
            if let Some(code) = self.unlink_error {
                return Err(ssh2::Error::new(code, "no"));
            }
            self.files.borrow_mut().remove(path);
            Ok(())
        }
    }

    const STAGED: &str = "/d/.ssix-part-new";
    const TARGET: &str = "/d/f.txt";

    #[test]
    fn replacing_moves_the_old_file_aside_and_removes_it() {
        let server = ScriptedServer::new(&[STAGED, TARGET], &[]);
        place_staged(&server, STAGED, TARGET).unwrap();
        assert_eq!(server.files(), [TARGET]);
    }

    #[test]
    fn a_server_that_refuses_to_sync_an_empty_file_is_not_asked_again() {
        let sftp = |code| ssh2::Error::new(ssh2::ErrorCode::SFTP(code), "status");
        assert!(matches!(can_sync(Ok(())), Ok(true)));
        // No extension, a file system without fsync, a server told to refuse
        // it, or one that answers an unknown request with a plain failure.
        for code in [
            libssh2_sys::LIBSSH2_FX_OP_UNSUPPORTED,
            libssh2_sys::LIBSSH2_FX_BAD_MESSAGE,
            libssh2_sys::LIBSSH2_FX_PERMISSION_DENIED,
            libssh2_sys::LIBSSH2_FX_FAILURE,
        ] {
            assert!(
                matches!(can_sync(Err(sftp(code))), Ok(false)),
                "status {code}"
            );
        }
        let timeout = ssh2::ErrorCode::Session(libssh2_sys::LIBSSH2_ERROR_TIMEOUT);
        assert!(can_sync(Err(ssh2::Error::new(timeout, "timeout"))).is_err());
    }

    #[test]
    fn a_folder_is_asked_once_whether_its_files_can_be_synced() {
        let mut answers = SyncAnswers::new();
        let mut asked = 0;
        let mut ask = |answers: &mut SyncAnswers, dir: &str, reply: Result<(), ssh2::Error>| {
            sync_answer(answers, dir, || {
                asked += 1;
                reply
            })
        };
        let refusal =
            || ssh2::Error::new(ssh2::ErrorCode::SFTP(libssh2_sys::LIBSSH2_FX_FAILURE), "no");
        let lost = ssh2::ErrorCode::Session(libssh2_sys::LIBSSH2_ERROR_TIMEOUT);

        assert!(matches!(ask(&mut answers, "/a", Ok(())), Ok(true)));
        assert!(matches!(ask(&mut answers, "/a", Err(refusal())), Ok(true)));
        // Another folder can be another mount.
        assert!(matches!(
            ask(&mut answers, "/a/b", Err(refusal())),
            Ok(false)
        ));
        assert!(matches!(ask(&mut answers, "/a/b", Ok(())), Ok(false)));
        // A lost connection is no answer.
        assert!(ask(&mut answers, "/c", Err(ssh2::Error::new(lost, "timeout"))).is_err());
        assert!(matches!(ask(&mut answers, "/c", Ok(())), Ok(true)));
        assert_eq!(asked, 4);
    }

    /// A reply too short to read leaves libssh2 waiting for it: another sync on
    /// the channel would wait out the call limit, so none is asked for again.
    #[test]
    fn a_sync_reply_too_short_to_read_is_never_asked_for_again() {
        let mut answers = SyncAnswers::new();
        let short = ssh2::Error::new(ssh2::ErrorCode::SFTP(0), "too short");
        assert!(matches!(
            sync_answer(&mut answers, "/a", || Err(short)),
            Ok(false)
        ));
        let mut asked = false;
        let answer = sync_answer(&mut answers, "/b", || {
            asked = true;
            Ok(())
        });
        assert!(matches!(answer, Ok(false)));
        assert!(!asked, "the channel was asked again");
    }

    #[test]
    fn an_old_copy_the_server_refuses_to_remove_is_no_failure() {
        let mut server = ScriptedServer::new(&[STAGED, TARGET], &[]);
        server.unlink_error = Some(ssh2::ErrorCode::SFTP(3));
        place_staged(&server, STAGED, TARGET).unwrap();
        assert_eq!(server.files().len(), 2);
    }

    #[test]
    fn a_removal_the_link_did_not_answer_ends_the_transfer_and_names_the_old_copy() {
        let mut server = ScriptedServer::new(&[STAGED, TARGET], &[]);
        server.unlink_error = Some(ssh2::ErrorCode::Session(-9));
        let err = place_staged(&server, STAGED, TARGET).unwrap_err();
        let files = server.files();
        assert!(files.contains(&TARGET.to_string()), "{:?}", files);
        let aside = files.iter().find(|f| *f != TARGET).unwrap();
        assert!(err.contains("was replaced"), "{}", err);
        assert!(err.contains(aside.as_str()), "{}", err);
    }

    #[test]
    fn a_folder_now_at_the_target_is_left_where_it_is() {
        let mut server = ScriptedServer::new(&[STAGED, TARGET], &[]);
        server.folders.push(TARGET.to_string());
        let err = place_staged(&server, STAGED, TARGET).unwrap_err();
        assert!(err.contains("is now a folder"), "{}", err);
        assert_eq!(server.files(), [TARGET]);
    }

    #[test]
    fn a_name_taken_since_the_upload_asked_is_not_replaced() {
        let server = ScriptedServer::new(&[STAGED, TARGET], &[]);
        let stop = place_new_file(&server, STAGED, TARGET).unwrap_err();
        assert_eq!(
            stop,
            Stop::Conflict {
                target: TARGET.to_string(),
                target_is_dir: false
            }
        );
        assert_eq!(
            server.files(),
            [TARGET],
            "the new copy goes, the other stays"
        );

        let server = ScriptedServer::new(&[STAGED], &[]);
        place_new_file(&server, STAGED, TARGET).unwrap();
        assert_eq!(server.files(), [TARGET]);
    }

    #[test]
    fn a_new_file_whose_rename_timed_out_fails_rather_than_asking() {
        // What is found then may be this very upload, and a stat could read the late reply.
        let mut server = ScriptedServer::new(&[STAGED], &[]);
        server.rename_times_out = true;
        let stop = place_new_file(&server, STAGED, TARGET).unwrap_err();
        assert!(
            matches!(&stop, Stop::Failed(e) if e.contains("connection")),
            "{:?}",
            stop
        );
    }

    #[test]
    fn a_new_target_needs_one_rename() {
        let server = ScriptedServer::new(&[STAGED], &[]);
        place_staged(&server, STAGED, TARGET).unwrap();
        assert_eq!(server.files(), [TARGET]);
        assert_eq!(server.renames.get(), 1);
    }

    #[test]
    fn a_target_that_cannot_move_aside_stays_and_the_new_copy_goes() {
        // Rename 0 meets the existing target; rename 1 is the move aside.
        let server = ScriptedServer::new(&[STAGED, TARGET], &[1]);
        let err = place_staged(&server, STAGED, TARGET).unwrap_err();
        assert!(err.contains("Could not replace"), "{}", err);
        assert_eq!(server.files(), [TARGET]);
    }

    #[test]
    fn a_failed_replace_puts_the_old_file_back_and_removes_the_new_copy() {
        let server = ScriptedServer::new(&[STAGED, TARGET], &[2]);
        let err = place_staged(&server, STAGED, TARGET).unwrap_err();
        assert!(err.contains("Could not replace"), "{}", err);
        assert!(!err.contains("failed too"), "{}", err);
        assert_eq!(server.files(), [TARGET]);
    }

    #[test]
    fn a_failed_rollback_says_where_both_copies_are_and_removes_neither() {
        let server = ScriptedServer::new(&[STAGED, TARGET], &[2, 3]);
        let err = place_staged(&server, STAGED, TARGET).unwrap_err();

        let files = server.files();
        assert_eq!(files.len(), 2, "{:?}", files);
        assert!(files.contains(&STAGED.to_string()), "{:?}", files);
        assert!(!files.contains(&TARGET.to_string()), "{:?}", files);
        let aside = files.iter().find(|f| *f != STAGED).unwrap();
        assert!(err.contains("failed too"), "{}", err);
        assert!(err.contains(aside.as_str()), "{}", err);
        assert!(err.contains(STAGED), "{}", err);
    }

    #[cfg(unix)]
    #[test]
    fn an_unreadable_source_fails_before_any_question() {
        use std::os::unix::fs::PermissionsExt;
        let tmp = TempDir::new("unreadable");
        assert!(readable_local(&tmp.0.join("missing")).is_err());
        let dir = tmp.0.join("closed");
        fs::create_dir(&dir).unwrap();
        fs::set_permissions(&dir, fs::Permissions::from_mode(0o000)).unwrap();
        // Root reads anything, so only check where the mode holds.
        let refused = fs::read_dir(&dir).is_err();
        assert_eq!(readable_local(&dir).is_err(), refused);
        fs::set_permissions(&dir, fs::Permissions::from_mode(0o700)).unwrap();
        assert!(readable_local(&dir).is_ok());
    }

    #[test]
    fn an_upload_checks_a_name_that_may_be_one_it_wrote() {
        let file = |rel: &str| PlanItem::File {
            rel: rel.to_string(),
            mode: None,
            size: 0,
            mtime: None,
        };
        let plan = Plan {
            items: vec![
                file("README"),
                file("readme"),
                file("other"),
                PlanItem::Dir {
                    rel: "Docs".into(),
                    mode: None,
                },
                file("docs"),
                file("caf\u{e9}.txt"),
                file("cafe\u{301}.txt"),
            ],
            ..Plan::default()
        };
        let mut clashes = CaseClashes::new(&plan);
        assert_eq!(clashes.twin_of("readme"), None);
        clashes.record("other");
        clashes.record("README");
        clashes.record("Docs");
        assert!(!clashes.written.contains_key("other"));
        // Whether something there is README, the listing decides.
        assert_eq!(clashes.twin_of("readme"), Some("README"));
        assert_eq!(clashes.twin_of("README"), None);
        // A file and a folder are twins too.
        assert_eq!(clashes.twin_of("docs"), Some("Docs"));
        // `é` as one character, then as `e` and an accent: one name on a Mac.
        clashes.record("caf\u{e9}.txt");
        let twin = clashes.twin_of("cafe\u{301}.txt");
        assert_eq!(twin, Some("caf\u{e9}.txt"));
        assert_eq!(
            difference("cafe\u{301}.txt", "caf\u{e9}.txt"),
            "how its accents are stored"
        );
        assert_eq!(difference("readme", "README"), "case");
        assert_eq!(
            difference("caf\u{e9}", "CAFE\u{301}"),
            "case and how its accents are stored"
        );
    }

    #[test]
    fn names_that_differ_by_case_stay_twins_whatever_their_accents() {
        // `H` with a line below has no one-character form, `h` has.
        assert_eq!(folded("H\u{331}"), folded("h\u{331}"));
        for c in '\0'..=char::MAX {
            let decomposed: String = c.nfd().collect();
            let upper = decomposed.to_uppercase();
            for (a, b) in [
                (c.to_string(), decomposed),
                (upper.clone(), upper.to_lowercase()),
            ] {
                if a.to_lowercase() == b.to_lowercase() || a.nfc().eq(b.nfc()) {
                    assert_eq!(folded(&a), folded(&b), "{}", a.escape_unicode());
                }
            }
        }
    }

    #[test]
    fn a_server_keeps_two_names_apart_only_when_it_lists_both() {
        let (one, two) = ("caf\u{e9}", "cafe\u{301}");
        // `one` was written; what the folder then lists, and whether `two` is another.
        for (disk, lists, apart) in [
            ("APFS", vec![one], false),
            ("HFS+", vec![two], false),
            ("ext4", vec![one, two], true),
        ] {
            let listed = |name: &str| Ok(lists.contains(&name));
            assert_eq!(kept_apart(listed, two, one), Ok(apart), "{disk}");
        }
    }

    #[test]
    fn a_folder_plan_lists_parents_first_with_totals() {
        let tmp = TempDir::new("plan");
        let root = tmp.0.join("tree");
        fs::create_dir_all(root.join("sub")).unwrap();
        fs::write(root.join("a.txt"), "aaa").unwrap();
        fs::write(root.join("sub/b.txt"), "bb").unwrap();
        let plan = plan_local(&root, &AtomicBool::new(false)).unwrap();
        assert_eq!(plan.files, 2);
        assert_eq!(plan.bytes, 5);
        assert!(matches!(&plan.items[0], PlanItem::Dir { rel, .. } if rel.is_empty()));
        let position = |rel: &str| {
            plan.items.iter().position(|item| match item {
                PlanItem::Dir { rel: r, .. } | PlanItem::File { rel: r, .. } => r == rel,
            })
        };
        assert!(position("sub") < position("sub/b.txt"));
        assert!(position("a.txt").is_some());
    }

    #[cfg(unix)]
    #[test]
    fn a_folder_plan_skips_symlinks_but_follows_the_picked_one() {
        use std::os::unix::fs::symlink;
        let tmp = TempDir::new("planlinks");
        let root = tmp.0.join("tree");
        fs::create_dir_all(tmp.0.join("outside")).unwrap();
        fs::write(tmp.0.join("outside/secret"), "s").unwrap();
        fs::create_dir(&root).unwrap();
        fs::write(root.join("a"), "a").unwrap();
        symlink(tmp.0.join("outside"), root.join("escape")).unwrap();
        symlink(&root, root.join("loop")).unwrap();

        let plan = plan_local(&root, &AtomicBool::new(false)).unwrap();
        assert_eq!(plan.files, 1);
        assert_eq!(plan.skipped, 2);

        symlink(tmp.0.join("outside/secret"), tmp.0.join("picked")).unwrap();
        let plan = plan_local(&tmp.0.join("picked"), &AtomicBool::new(false)).unwrap();
        assert_eq!(plan.files, 1, "the entry the user picked is followed");
    }

    #[cfg(unix)]
    #[test]
    fn a_folder_plan_carries_each_folders_mode() {
        use std::os::unix::fs::PermissionsExt;
        let tmp = TempDir::new("planmodes");
        let root = tmp.0.join("tree");
        fs::create_dir_all(root.join("private")).unwrap();
        fs::set_permissions(&root, fs::Permissions::from_mode(0o750)).unwrap();
        fs::set_permissions(root.join("private"), fs::Permissions::from_mode(0o700)).unwrap();

        let plan = plan_local(&root, &AtomicBool::new(false)).unwrap();
        let mode_of = |wanted: &str| {
            plan.items.iter().find_map(|item| match item {
                PlanItem::Dir { rel, mode } if rel == wanted => *mode,
                _ => None,
            })
        };
        assert_eq!(mode_of("").map(|m| m & 0o777), Some(0o750));
        assert_eq!(mode_of("private").map(|m| m & 0o777), Some(0o700));
    }

    #[test]
    fn a_new_folder_can_be_filled_and_ends_with_the_sources_owner_bits() {
        // The file-type bits a server reports do not reach the new mode.
        assert_eq!(new_folder_mode(0o040700), 0o700);
        assert_eq!(new_folder_mode(0o755), 0o755);
        assert_eq!(new_folder_mode(0o500), 0o700);

        assert_eq!(lacks_owner_bits(Some(0o755)), None);
        assert_eq!(lacks_owner_bits(Some(0o040700)), None);
        assert_eq!(lacks_owner_bits(Some(0o555)), Some(0o555));
        assert_eq!(lacks_owner_bits(None), None);

        assert_eq!(sealed_folder_mode(0o700, 0o500), 0o500);
        assert_eq!(sealed_folder_mode(0o040755, 0o555), 0o555);
        // Group and other stay as creating it left them, after the umask.
        assert_eq!(sealed_folder_mode(0o755, 0o577), 0o555);
    }

    #[cfg(unix)]
    #[test]
    fn a_new_local_folder_keeps_a_private_mode_and_an_existing_one_is_left_alone() {
        use std::os::unix::fs::PermissionsExt;
        let tmp = TempDir::new("foldermodes");
        let mode = |path: &Path| fs::metadata(path).unwrap().permissions().mode() & 0o777;

        let private = tmp.0.join("private");
        assert_eq!(ensure_local_dir(&private, Some(0o040700)), Ok(Some(true)));
        assert_eq!(mode(&private), 0o700);

        // Fillable until sealed, then what the source was.
        let sealed = tmp.0.join("sealed");
        assert_eq!(ensure_local_dir(&sealed, Some(0o500)), Ok(Some(true)));
        assert_eq!(mode(&sealed), 0o700);
        fs::write(sealed.join("f"), "x").unwrap();
        seal_local_dir(&sealed, 0o500).unwrap();
        assert_eq!(mode(&sealed), 0o500);
        fs::set_permissions(&sealed, fs::Permissions::from_mode(0o700)).unwrap();

        fs::set_permissions(&private, fs::Permissions::from_mode(0o750)).unwrap();
        assert_eq!(ensure_local_dir(&private, Some(0o700)), Ok(Some(false)));
        assert_eq!(mode(&private), 0o750, "a merge keeps the folder's own mode");
    }

    #[test]
    fn a_plan_stops_when_cancelled() {
        let tmp = TempDir::new("plancancel");
        let cancelled = AtomicBool::new(true);
        assert_eq!(plan_local(&tmp.0, &cancelled).unwrap_err(), Stop::Cancelled);
    }

    #[test]
    fn relative_paths_build_both_sides() {
        assert_eq!(join_rel("", "a"), "a");
        assert_eq!(join_rel("a", "b"), "a/b");
        assert_eq!(remote_under("/t", ""), "/t");
        assert_eq!(remote_under("/t", "a/b"), "/t/a/b");
        assert_eq!(local_under(Path::new("/t"), ""), Path::new("/t"));
        assert_eq!(
            local_under(Path::new("/t"), "a/b"),
            Path::new("/t").join("a").join("b")
        );
    }

    fn collector() -> (Emit, Arc<Mutex<Vec<TransferEvent>>>) {
        let events = Arc::new(Mutex::new(Vec::new()));
        let sink = events.clone();
        let emit: Emit = Arc::new(move |event| sink.lock().unwrap().push(event));
        (emit, events)
    }

    #[test]
    fn progress_is_throttled_but_always_counts() {
        let (emit, events) = collector();
        let cancel = AtomicBool::new(false);
        let mut run = Run::new("t", &cancel, emit);
        run.begin(&Plan {
            bytes: 100,
            files: 1_000,
            ..Plan::default()
        });
        for _ in 0..50 {
            run.on_chunk(1).unwrap();
        }
        for _ in 0..1_000 {
            run.finish_file();
        }
        assert_eq!((run.bytes_done, run.files_done), (50, 1_000));
        let reports = events.lock().unwrap().len();
        assert!(
            reports < 10,
            "{reports} reports for 50 chunks and 1,000 files"
        );
    }

    #[test]
    fn a_cancel_stops_at_the_next_chunk() {
        let (emit, _) = collector();
        let cancel = AtomicBool::new(false);
        let mut run = Run::new("t", &cancel, emit);
        assert!(run.on_chunk(1).is_ok());
        cancel.store(true, Ordering::SeqCst);
        assert_eq!(run.on_chunk(1), Err(Stop::Cancelled));
    }

    #[test]
    fn thousands_waiting_start_no_more_workers_than_the_limit() {
        let mut queue = WorkQueue::new();
        let workers = (0..2_000).filter(|item| queue.push(*item)).count();
        assert_eq!(workers, MAX_ACTIVE);
        assert_eq!(queue.waiting.len(), 2_000);

        assert_eq!(queue.next(), Some(0), "oldest first");
        assert_eq!(queue.take(|item| *item == 7), Some(7));
        assert_eq!(queue.take(|item| *item == 7), None);
        assert_eq!(queue.workers, MAX_ACTIVE, "a busy worker stays counted");

        while queue.next().is_some() {}
        assert_eq!(queue.workers, MAX_ACTIVE - 1, "one worker has ended");
        for _ in 1..MAX_ACTIVE {
            assert_eq!(queue.next(), None);
        }
        assert_eq!(queue.workers, 0);
        assert!(queue.push(1), "with no workers left, a new one starts");
    }

    /// A saved connection to a server that accepts (into the backlog) but
    /// never speaks SSH. The listener must outlive the test's transfers.
    fn silent_connection() -> (std::net::TcpListener, String) {
        let silent = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let port = silent.local_addr().unwrap().port();
        let cred = crate::models::Credential::new(
            "c".into(),
            "u".into(),
            crate::models::CredentialKind::Password {
                password: "p".into(),
            },
        );
        let conn = crate::models::Connection::new(
            "silent".into(),
            "127.0.0.1".into(),
            port,
            Some(cred.id.clone()),
            crate::models::ConnectionKind::Direct,
        );
        let connection_id = conn.id.clone();
        crate::storage::with_data_mut(|data| {
            data.credentials.push(cred);
            data.connections.push(conn);
            Ok(())
        })
        .unwrap();
        (silent, connection_id)
    }

    #[test]
    fn waiting_transfers_hold_no_worker_and_cancel_at_once() {
        crate::storage::test_support::with_isolated_data_dir(|| {
            let (_silent, connection_id) = silent_connection();
            let (emit, events) = collector();
            let tmp = TempDir::new("waiting");
            let count = MAX_ACTIVE + 40;
            let ids: Vec<String> = (0..count)
                .map(|i| {
                    start_transfer(
                        TransferInput {
                            connection_id: connection_id.clone(),
                            direction: TransferDirection::Download,
                            source: format!("/some/file{}", i),
                            target_dir: tmp.0.to_str().unwrap().into(),
                            on_conflict: OnConflict::Ask,
                        },
                        None,
                        emit.clone(),
                    )
                    .unwrap()
                })
                .collect();
            {
                let queue = lock_queue();
                assert!(queue.workers <= MAX_ACTIVE, "{} workers", queue.workers);
                assert!(queue.waiting.len() >= 40, "{}", queue.waiting.len());
            }

            let newest = ids.last().unwrap().clone();
            sftp_cancel_transfer(newest.clone());
            assert_eq!(
                events.lock().unwrap().last(),
                Some(&TransferEvent::Cancelled { id: newest }),
                "a waiting transfer has nothing to wait for"
            );

            for id in &ids {
                sftp_cancel_transfer(id.clone());
            }
            let started = Instant::now();
            while events.lock().unwrap().len() < count {
                assert!(
                    started.elapsed() < Duration::from_secs(5),
                    "cancel took too long"
                );
                thread::sleep(Duration::from_millis(20));
            }
            let events = events.lock().unwrap();
            assert_eq!(events.len(), count, "one end each: {:?}", events);
            assert!(events
                .iter()
                .all(|event| matches!(event, TransferEvent::Cancelled { .. })));
            assert!(lock_queue().waiting.is_empty());
        });
    }

    #[test]
    fn a_cancel_while_connecting_ends_at_once() {
        crate::storage::test_support::with_isolated_data_dir(|| {
            let (_silent, connection_id) = silent_connection();
            let (emit, events) = collector();
            let tmp = TempDir::new("connecting");
            let started = Instant::now();
            let id = start_transfer(
                TransferInput {
                    connection_id,
                    direction: TransferDirection::Download,
                    source: "/some/file".into(),
                    target_dir: tmp.0.to_str().unwrap().into(),
                    on_conflict: OnConflict::Ask,
                },
                None,
                emit,
            )
            .unwrap();
            thread::sleep(Duration::from_millis(200));
            sftp_cancel_transfer(id.clone());
            while events.lock().unwrap().is_empty() {
                assert!(
                    started.elapsed() < Duration::from_secs(5),
                    "cancel took too long"
                );
                thread::sleep(Duration::from_millis(20));
            }
            assert_eq!(
                events.lock().unwrap().last(),
                Some(&TransferEvent::Cancelled { id })
            );
            assert!(entries_of(&tmp.0).is_empty());
        });
    }

    #[test]
    fn a_transfer_refuses_a_forward_before_it_starts() {
        crate::storage::test_support::with_isolated_data_dir(|| {
            let connection_id = save_forward(crate::models::ConnectionKind::PortForward {
                gateway_host: "gw".into(),
                gateway_port: 22,
                gateway_credential_id: "c".into(),
                bind_address: None,
                local_port: 8080,
                destination_host: "db".into(),
                destination_port: 5432,
            });
            let (emit, events) = collector();
            let err = start_transfer(
                TransferInput {
                    connection_id,
                    direction: TransferDirection::Upload,
                    source: std::env::temp_dir().to_string_lossy().into_owned(),
                    target_dir: "/b".into(),
                    on_conflict: OnConflict::Ask,
                },
                None,
                emit,
            )
            .unwrap_err();
            assert!(err.contains("not available"), "{}", err);
            assert!(events.lock().unwrap().is_empty());
        });
    }
}
