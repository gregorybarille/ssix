//! Browsing: list, mkdir, rename, delete and chmod, on either side.
//!
//! A remote pane holds one session, owned by a thread of its own; commands
//! reach it through an mpsc queue like a shell's `SessionHandle`, and the
//! thread keeps the session alive while it idles. Every command names its
//! side with a `PaneTarget`.

use super::transfer::{drop_kept, SyncAnswers, CALL_TIMEOUT_MS};
use super::{
    call_error, check_remote_path, is_local_root, is_not_found, join_remote, open_channel,
    path_string, permission_bits, refuse_forward, remote_name, remote_parent, transport_failed,
    validate_name, validate_remote_name, FileEntry, FileKind, FileListing, MAX_DEPTH, SESSION_LOST,
};
use crate::commands::blocking;
use crate::commands::ssh::{connect_session, find_connection};
use crate::error::CommandError;
use crate::logs::log_local;
use dashmap::DashMap;
use serde::{Deserialize, Serialize};
use ssh2::{ErrorCode, FileStat, OpenFlags, OpenType, Session, Sftp};
use std::cell::{Cell, RefCell};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError, Sender};
use std::sync::{Arc, LazyLock};
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
#[cfg(test)]
use ts_rs::TS;

/// Rows one pane shows; a folder with more says so.
pub const LISTING_LIMIT: usize = 10_000;
/// Most symlinks in one remote folder whose targets a listing looks up, one
/// round trip each: about 4 s at 40 ms. Beyond it none are looked up.
const LINK_LOOKUP_LIMIT: usize = 100;
/// Longest the lookups of one listing take together. A link into a mount that
/// does not answer would otherwise cost a whole call timeout each.
const LINK_LOOKUP_BUDGET: Duration = Duration::from_secs(5);
/// How long a session left alone gets to show that it still works.
const STILL_THERE_MS: u32 = 5_000;
// ssh2's "no more entries" from `File::readdir`.
use libssh2_sys::LIBSSH2_ERROR_FILE;

/// What a remote pane needs to start.
#[derive(Debug, Clone, Serialize)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
pub struct SftpSessionInfo {
    pub session_id: String,
    /// The folder to open first: the connection's `remote_path` if it is a
    /// folder, otherwise the login folder.
    pub start_path: String,
    /// `user@host:port`, with the jump host if there is one.
    pub label: String,
}

/// The side a command acts on. A remote one cannot be built without its
/// session, so a missing session is a refused call and never means this
/// computer.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
#[serde(tag = "side", rename_all = "snake_case")]
pub enum PaneTarget {
    Local,
    Remote { session_id: String },
}

pub(super) struct Browser {
    pub(super) session: Session,
    pub(super) sftp: Sftp,
    /// The saved connection this session is to.
    pub(super) connection_id: String,
    /// The login folder, which `~` and relative paths resolve against.
    home: String,
    /// Set when a call's timeout was passed over. libssh2 then hands that
    /// call's late reply to the next `stat`, so `sftp` must not be used
    /// again: the worker opens a new SFTP channel after the job that set it.
    pub(super) stale_reply: Cell<bool>,
    /// What its server said about syncing files, for the small copies it carries.
    pub(super) answers: RefCell<SyncAnswers>,
}

/// A pane's worker, as the commands reach it.
struct Pane {
    sender: Sender<Job>,
    connection_id: String,
    /// Jobs sent and not ended yet.
    jobs: Arc<AtomicUsize>,
}

/// Counts a job for as long as it is held.
struct JobCount(Arc<AtomicUsize>);

impl Drop for JobCount {
    fn drop(&mut self) {
        self.0.fetch_sub(1, Ordering::SeqCst);
    }
}

/// Returns whether the session is gone, which ends the worker.
type Job = Box<dyn FnOnce(&Browser) -> bool + Send>;

static SESSIONS: LazyLock<DashMap<String, Pane>> = LazyLock::new(DashMap::new);

fn lost() -> String {
    format!("{}\nThe connection to the server was lost.", SESSION_LOST)
}

/// Run `f` on the thread that owns session `session_id`, and wait for it.
pub(super) fn with_browser<T, F>(session_id: &str, f: F) -> Result<T, String>
where
    T: Send + 'static,
    F: FnOnce(&Browser) -> Result<T, String> + Send + 'static,
{
    let (sender, count) = SESSIONS
        .get(session_id)
        .map(|pane| {
            pane.jobs.fetch_add(1, Ordering::SeqCst);
            (pane.sender.clone(), JobCount(pane.jobs.clone()))
        })
        .ok_or_else(lost)?;
    run_job(&sender, count, f)
}

/// [`with_browser`] for work that can be done elsewhere: `None`, at once, when
/// the pane is gone, busy or not on `connection_id`, and when its server no
/// longer answers. The pane waits for `f`, so it must be short.
pub(super) fn with_idle_browser<T, F>(
    session_id: &str,
    connection_id: &str,
    f: F,
) -> Option<Result<T, String>>
where
    T: Send + 'static,
    F: FnOnce(&Browser) -> Result<T, String> + Send + 'static,
{
    let (sender, count) = {
        let pane = SESSIONS.get(session_id)?;
        if pane.connection_id != connection_id {
            return None;
        }
        pane.jobs
            .compare_exchange(0, 1, Ordering::SeqCst, Ordering::SeqCst)
            .ok()?;
        (pane.sender.clone(), JobCount(pane.jobs.clone()))
    };
    let done = run_job(&sender, count, move |browser| {
        if !still_answers(&browser.session, &browser.sftp) {
            browser.stale_reply.set(true);
            return Ok(None);
        }
        f(browser).map(Some)
    });
    done.transpose()
}

/// Whether a session left alone for a while still works, for the price of one
/// round trip. `sftp` must not be used again when it does not: see `stale_reply`.
pub(super) fn still_answers(session: &Session, sftp: &Sftp) -> bool {
    let usual = session.timeout();
    session.set_timeout(STILL_THERE_MS);
    let answered = sftp.realpath(Path::new(".")).is_ok();
    session.set_timeout(usual);
    answered
}

pub(super) fn is_open(session_id: &str) -> bool {
    SESSIONS.contains_key(session_id)
}

fn run_job<T, F>(sender: &Sender<Job>, count: JobCount, f: F) -> Result<T, String>
where
    T: Send + 'static,
    F: FnOnce(&Browser) -> Result<T, String> + Send + 'static,
{
    let (reply, answer) = mpsc::channel();
    let job: Job = Box::new(move |browser| {
        let result = f(browser);
        let gone = matches!(&result, Err(e) if e.starts_with(SESSION_LOST));
        // Before the reply: who gets it may ask for the pane at once.
        drop(count);
        let _ = reply.send(result);
        gone
    });
    sender.send(job).map_err(|_| lost())?;
    answer.recv().map_err(|_| lost())?
}

/// What a link lookup that timed out leaves behind, for a test: such a link
/// needs a mount that does not answer.
#[cfg(test)]
pub(super) fn pass_over_a_timeout(session_id: &str) {
    with_browser(session_id, |browser| {
        browser.stale_reply.set(true);
        Ok(())
    })
    .unwrap();
}

fn run_worker(mut browser: Browser, jobs: Receiver<Job>, session_id: String, keepalive: u16) {
    browser.session.set_keepalive(false, u32::from(keepalive));
    let tick = (keepalive > 0).then(|| Duration::from_secs(u64::from(keepalive)));
    loop {
        let job = match tick {
            Some(tick) => match jobs.recv_timeout(tick) {
                Ok(job) => job,
                Err(RecvTimeoutError::Timeout) => {
                    if browser.session.keepalive_send().is_err() {
                        break;
                    }
                    continue;
                }
                Err(RecvTimeoutError::Disconnected) => break,
            },
            None => match jobs.recv() {
                Ok(job) => job,
                Err(_) => break,
            },
        };
        if job(&browser) {
            break;
        }
        if browser.stale_reply.take() {
            // The session is sound, and ending it would only bring the user
            // back to the folder whose link timed out.
            match browser.session.sftp() {
                Ok(fresh) => {
                    browser.session.set_timeout(CALL_TIMEOUT_MS);
                    browser.sftp = fresh;
                    // What they say of a reply is about the old channel.
                    browser.answers = RefCell::default();
                }
                Err(_) => break,
            }
        }
    }
    SESSIONS.remove(&session_id);
    SIZE_WALKS.remove(&session_id);
    drop_kept(&session_id);
    let Browser { session, sftp, .. } = browser;
    drop(sftp);
    let _ = session.disconnect(None, "Files view closed", None);
}

/// Open the session behind a remote pane.
#[tauri::command]
pub async fn sftp_connect(connection_id: String) -> Result<SftpSessionInfo, CommandError> {
    blocking(move || sftp_connect_sync(&connection_id)).await
}

pub(super) fn sftp_connect_sync(connection_id: &str) -> Result<SftpSessionInfo, String> {
    let (data, conn) = find_connection(connection_id)?;
    refuse_forward(&conn, "Browsing files")?;
    let ssh = connect_session(&data, &conn, "Browsing files")?;
    let sftp = open_channel(&ssh.session, CALL_TIMEOUT_MS)?;
    let home = sftp
        .realpath(Path::new("."))
        .map_err(|e| {
            call_error(
                "Could not find the login folder of",
                &ssh.destination_label,
                &e,
            )
        })
        .and_then(path_string)?;
    let start_path = start_folder(&sftp, &home, conn.remote_path.as_deref())?;

    let session_id = uuid::Uuid::new_v4().to_string();
    let (sender, jobs) = mpsc::channel();
    SESSIONS.insert(
        session_id.clone(),
        Pane {
            sender,
            connection_id: connection_id.to_string(),
            jobs: Arc::default(),
        },
    );
    let keepalive = conn
        .keepalive_interval
        .unwrap_or(data.settings.keepalive_interval);
    let browser = Browser {
        session: ssh.session,
        sftp,
        connection_id: connection_id.to_string(),
        home,
        stale_reply: Cell::new(false),
        answers: RefCell::default(),
    };
    {
        let session_id = session_id.clone();
        thread::spawn(move || run_worker(browser, jobs, session_id, keepalive));
    }
    log_local(
        "info",
        "sftp",
        format!("Browsing {} ({})", ssh.destination_label, conn.name),
    );
    Ok(SftpSessionInfo {
        session_id,
        start_path,
        label: ssh.destination_label,
    })
}

/// A stored `remote_path` that is not a folder (any more) is no reason to
/// refuse the session: the pane opens on the login folder instead. A call
/// the connection failed under is: the session is not usable after it.
fn start_folder(sftp: &Sftp, home: &str, remote_path: Option<&str>) -> Result<String, String> {
    let Some(path) = remote_path.map(str::trim).filter(|path| !path.is_empty()) else {
        return Ok(home.to_string());
    };
    let path = absolute_remote(home, path);
    let found = sftp
        .stat(Path::new(&path))
        .and_then(|stat| Ok((stat.is_dir(), sftp.realpath(Path::new(&path))?)));
    match found {
        Ok((true, real)) => Ok(path_string(real).unwrap_or_else(|_| home.to_string())),
        Ok((false, _)) => Ok(home.to_string()),
        Err(e) if transport_failed(&e) => Err(call_error("Could not open", &path, &e)),
        Err(_) => Ok(home.to_string()),
    }
}

/// End a remote pane's session. A copy under way, on it or not, carries on.
#[tauri::command]
pub fn sftp_disconnect(session_id: String) {
    // The worker ends when the last sender goes, once its job is done: a size
    // walk must not keep it, and the session, busy for minutes.
    SESSIONS.remove(&session_id);
    sftp_cancel_sizes(PaneTarget::Remote { session_id });
}

/// End every remote pane's session, for a page reload.
pub(crate) fn disconnect_all() {
    SESSIONS.clear();
    // This computer's walks too: the page that asked for them is gone.
    for walk in SIZE_WALKS.iter() {
        walk.value().store(true, Ordering::SeqCst);
    }
    SIZE_WALKS.clear();
}

/// The home folder, where the local pane opens.
#[tauri::command]
pub fn sftp_local_home() -> Result<String, CommandError> {
    dirs::home_dir()
        .and_then(|home| home.to_str().map(str::to_string))
        .ok_or_else(|| "Could not find your home folder".into())
}

#[tauri::command]
pub async fn sftp_list(target: PaneTarget, path: String) -> Result<FileListing, CommandError> {
    blocking(move || match target {
        PaneTarget::Remote { session_id } => with_browser(&session_id, move |b| {
            list_remote(&b.sftp, &b.home, &path, &b.stale_reply)
        }),
        PaneTarget::Local => list_local(&path),
    })
    .await
}

#[tauri::command]
pub async fn sftp_mkdir(
    target: PaneTarget,
    dir: String,
    name: String,
) -> Result<String, CommandError> {
    blocking(move || match target {
        PaneTarget::Remote { session_id } => {
            with_browser(&session_id, move |b| mkdir_remote(&b.sftp, &dir, &name))
        }
        PaneTarget::Local => mkdir_local(&dir, &name),
    })
    .await
}

/// A new, empty file.
#[tauri::command]
pub async fn sftp_new_file(
    target: PaneTarget,
    dir: String,
    name: String,
) -> Result<String, CommandError> {
    blocking(move || match target {
        PaneTarget::Remote { session_id } => {
            with_browser(&session_id, move |b| new_file_remote(&b.sftp, &dir, &name))
        }
        PaneTarget::Local => new_file_local(&dir, &name),
    })
    .await
}

#[tauri::command]
pub async fn sftp_rename(
    target: PaneTarget,
    path: String,
    new_name: String,
) -> Result<String, CommandError> {
    blocking(move || match target {
        PaneTarget::Remote { session_id } => with_browser(&session_id, move |b| {
            rename_remote(&b.sftp, &path, &new_name)
        }),
        PaneTarget::Local => rename_local(&path, &new_name),
    })
    .await
}

/// Delete one entry, a folder with everything in it. Symlinks are removed,
/// never followed.
#[tauri::command]
pub async fn sftp_delete(target: PaneTarget, path: String) -> Result<(), CommandError> {
    blocking(move || match target {
        PaneTarget::Remote { session_id } => {
            with_browser(&session_id, move |b| delete_remote(&b.sftp, &b.home, &path))
        }
        PaneTarget::Local => delete_local(&path),
    })
    .await
}

#[tauri::command]
pub async fn sftp_chmod(target: PaneTarget, path: String, mode: u32) -> Result<(), CommandError> {
    blocking(move || {
        validate_mode(mode)?;
        match target {
            PaneTarget::Remote { session_id } => {
                with_browser(&session_id, move |b| chmod_remote(&b.sftp, &path, mode))
            }
            PaneTarget::Local => chmod_local(&path, mode),
        }
    })
    .await
}

/// What a folder holds: the bytes of its files, links not followed.
#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
pub struct FolderSize {
    #[cfg_attr(test, ts(type = "number"))]
    pub bytes: u64,
    #[cfg_attr(test, ts(type = "number"))]
    pub files: u64,
    /// Folders inside it that could not be read, so `bytes` is a lower bound.
    #[cfg_attr(test, ts(type = "number"))]
    pub unreadable: u64,
}

/// The stop flag of each side's size walks: `sftp_cancel_sizes` raises it,
/// and a walk asked for after that gets a fresh one.
static SIZE_WALKS: LazyLock<DashMap<String, Arc<AtomicBool>>> = LazyLock::new(DashMap::new);

const SIZE_CANCELLED: &str = "Cancelled";

fn size_walk_key(target: &PaneTarget) -> String {
    match target {
        PaneTarget::Local => String::new(),
        PaneTarget::Remote { session_id } => session_id.clone(),
    }
}

/// Add up a folder's files. A server's folders are walked one at a time on the
/// session's own thread, so its pane waits for this: the Files view cancels it
/// when another folder is asked for.
#[tauri::command]
pub async fn sftp_folder_size(
    target: PaneTarget,
    path: String,
) -> Result<FolderSize, CommandError> {
    let cancel = SIZE_WALKS
        .entry(size_walk_key(&target))
        .or_insert_with(|| Arc::new(AtomicBool::new(false)))
        .clone();
    blocking(move || match target {
        PaneTarget::Remote { session_id } => {
            let flag = cancel.clone();
            let walked = with_browser(&session_id, move |b| {
                check_remote_path(&path)?;
                let mut size = FolderSize::default();
                size_remote(&b.sftp, &path, &mut size, &cancel, 0)?;
                Ok(size)
            });
            // A session that is gone has no worker left to drop the flag
            // taken above: without this, one entry would stay per dead session.
            if !SESSIONS.contains_key(&session_id) {
                SIZE_WALKS.remove_if(&session_id, |_, kept| Arc::ptr_eq(kept, &flag));
            }
            walked
        }
        PaneTarget::Local => {
            check_local_path(&path)?;
            let mut size = FolderSize::default();
            size_local(Path::new(&path), &mut size, &cancel, 0)?;
            Ok(size)
        }
    })
    .await
}

/// Stop the size walks of a side, those running and those waiting their turn.
#[tauri::command]
pub fn sftp_cancel_sizes(target: PaneTarget) {
    if let Some((_, cancel)) = SIZE_WALKS.remove(&size_walk_key(&target)) {
        cancel.store(true, Ordering::SeqCst);
    }
}

fn size_local(
    dir: &Path,
    size: &mut FolderSize,
    cancel: &AtomicBool,
    depth: usize,
) -> Result<(), String> {
    if cancel.load(Ordering::SeqCst) {
        return Err(SIZE_CANCELLED.to_string());
    }
    let entries = match fs::read_dir(dir) {
        Ok(entries) if depth <= MAX_DEPTH => entries,
        // Only the folder asked about must be readable; one inside counts as unread.
        Err(e) if depth == 0 => return Err(format!("Could not read {}: {}", dir.display(), e)),
        _ => {
            size.unreadable += 1;
            return Ok(());
        }
    };
    for entry in entries {
        let Ok(entry) = entry else {
            size.unreadable += 1;
            continue;
        };
        // `DirEntry::metadata` describes a symlink itself, so none is followed.
        match entry.metadata() {
            Ok(meta) if meta.is_dir() => size_local(&entry.path(), size, cancel, depth + 1)?,
            Ok(meta) if meta.is_file() => {
                size.bytes += meta.len();
                size.files += 1;
            }
            Ok(_) => {}
            Err(_) => size.unreadable += 1,
        }
    }
    Ok(())
}

fn size_remote(
    sftp: &Sftp,
    dir: &str,
    size: &mut FolderSize,
    cancel: &AtomicBool,
    depth: usize,
) -> Result<(), String> {
    if cancel.load(Ordering::SeqCst) {
        return Err(SIZE_CANCELLED.to_string());
    }
    if depth > MAX_DEPTH {
        size.unreadable += 1;
        return Ok(());
    }
    let entries = match read_remote_dir(sftp, dir) {
        Ok(entries) => entries,
        // A lost connection is never passed over (see `transport_failed`).
        Err(e) if depth == 0 || transport_failed(&e) => {
            return Err(call_error("Could not read", dir, &e))
        }
        Err(_) => {
            size.unreadable += 1;
            return Ok(());
        }
    };
    for (name, stat) in entries {
        let Some(name) = name.to_str().filter(|n| validate_name(n).is_ok()) else {
            size.unreadable += 1;
            continue;
        };
        let child = join_remote(dir, name);
        if stat.is_dir() {
            // As in `delete_remote_tree`: a server may describe a link by its
            // target in a listing, and following one could loop.
            match sftp.lstat(Path::new(&child)) {
                Ok(own) if own.is_dir() => size_remote(sftp, &child, size, cancel, depth + 1)?,
                Ok(_) => {}
                Err(e) if transport_failed(&e) => {
                    return Err(call_error("Could not read", &child, &e))
                }
                Err(_) => size.unreadable += 1,
            }
        } else if stat.is_file() {
            size.bytes += stat.size.unwrap_or(0);
            size.files += 1;
        }
    }
    Ok(())
}

/// `chmod` takes the permission bits and nothing else.
fn validate_mode(mode: u32) -> Result<(), String> {
    if mode > 0o7777 {
        return Err(format!("{:o} is not a valid file mode", mode));
    }
    Ok(())
}

fn sort_entries(entries: &mut [FileEntry]) {
    let folder_first = |e: &FileEntry| !(e.kind == FileKind::Dir || e.target_is_dir == Some(true));
    // Cached: lowercasing in the comparator allocates on every comparison.
    entries.sort_by_cached_key(|e| (folder_first(e), e.name.to_lowercase(), e.name.clone()));
}

fn finish_listing(
    path: String,
    parent: Option<String>,
    mut entries: Vec<FileEntry>,
    omitted: u32,
) -> FileListing {
    sort_entries(&mut entries);
    let truncated = entries.len() > LISTING_LIMIT;
    entries.truncate(LISTING_LIMIT);
    FileListing {
        path,
        parent,
        entries,
        omitted,
        truncated,
    }
}

// ---------------------------------------------------------------------
// Remote side
// ---------------------------------------------------------------------

/// What the user typed or a connection stores, as a full path.
pub(crate) fn absolute_remote(home: &str, path: &str) -> String {
    if path.is_empty() || path == "~" {
        home.to_string()
    } else if let Some(rest) = path.strip_prefix("~/") {
        join_remote(home, rest)
    } else if path.starts_with('/') {
        path.to_string()
    } else {
        join_remote(home, path)
    }
}

/// One folder's raw names, without `.` and `..`. Unlike `Sftp::readdir` this
/// does not join them to the folder, so a name a server made up (`../x`,
/// `/etc/passwd`) can be seen for what it is.
pub(super) fn read_remote_dir(
    sftp: &Sftp,
    dir: &str,
) -> Result<Vec<(PathBuf, FileStat)>, ssh2::Error> {
    let mut handle = sftp.opendir(Path::new(dir))?;
    collect_entries(|| handle.readdir())
}

/// The entries `next` reads until the folder's end. libssh2 answers an entry
/// with an empty name, or an empty batch, the way it answers the end, so the
/// end counts only when asking once more brings nothing either: one more round
/// trip per folder, so that a broken server cannot cut a listing short.
fn collect_entries(
    mut next: impl FnMut() -> Result<(PathBuf, FileStat), ssh2::Error>,
) -> Result<Vec<(PathBuf, FileStat)>, ssh2::Error> {
    let mut entries = Vec::new();
    let mut maybe_end = false;
    // The first name read, and whether an end was seen since: a server that
    // starts the folder over after its end sends that name again, and would
    // otherwise be listed forever. A folder holds no name twice.
    let mut first: Option<PathBuf> = None;
    let mut past_an_end = false;
    loop {
        match next() {
            Ok((name, stat)) => {
                if past_an_end && first.as_ref() == Some(&name) {
                    return Ok(entries);
                }
                first.get_or_insert_with(|| name.clone());
                maybe_end = false;
                if name != Path::new(".") && name != Path::new("..") {
                    entries.push((name, stat));
                }
            }
            Err(e) if e.code() == ErrorCode::Session(LIBSSH2_ERROR_FILE) => {
                if maybe_end {
                    return Ok(entries);
                }
                maybe_end = true;
                past_an_end = true;
            }
            // Refusing to be asked past the end is an end too; a lost link is not.
            Err(e) if maybe_end && !super::transport_failed(&e) => return Ok(entries),
            Err(e) => return Err(e),
        }
    }
}

fn remote_kind(stat: &FileStat) -> FileKind {
    let kind = stat.file_type();
    if kind.is_dir() {
        FileKind::Dir
    } else if kind.is_symlink() {
        FileKind::Symlink
    } else if kind.is_file() {
        FileKind::File
    } else {
        FileKind::Other
    }
}

/// A link lookup that times out sets `stale_reply`: the listing still shows,
/// and the caller must not use `sftp` again.
pub(super) fn list_remote(
    sftp: &Sftp,
    home: &str,
    path: &str,
    stale_reply: &Cell<bool>,
) -> Result<FileListing, String> {
    let requested = absolute_remote(home, path);
    let dir = sftp
        .realpath(Path::new(&requested))
        .map_err(|e| call_error("Could not open", &requested, &e))
        .and_then(path_string)?;
    let raw = read_remote_dir(sftp, &dir).map_err(|e| call_error("Could not open", &dir, &e))?;

    let mut entries = Vec::with_capacity(raw.len());
    let mut omitted = 0;
    for (name, stat) in raw {
        // A name that is not UTF-8 could not be sent back to name a file,
        // and a name with `/` is not one a real server has.
        let Some(name) = name.to_str().filter(|n| validate_name(n).is_ok()) else {
            omitted += 1;
            continue;
        };
        let path = join_remote(&dir, name);
        let kind = remote_kind(&stat);
        entries.push(FileEntry {
            name: name.to_string(),
            path,
            kind,
            target_is_dir: (kind != FileKind::Symlink).then_some(false),
            size: stat.size,
            modified: stat.mtime,
            mode: stat.perm.map(permission_bits),
        });
    }
    let started = Instant::now();
    look_up_link_targets(&mut entries, |path| {
        if started.elapsed() > LINK_LOOKUP_BUDGET {
            return None;
        }
        match sftp.stat(Path::new(path)) {
            Ok(target) => Some(target.is_dir()),
            // One that timed out says the rest may too.
            Err(e) if transport_failed(&e) => {
                stale_reply.set(true);
                None
            }
            Err(_) => Some(false),
        }
    });
    let parent = remote_parent(&dir);
    Ok(finish_listing(dir, parent, entries, omitted))
}

/// Fill in where the symlinks lead, unless there are more than
/// `LINK_LOOKUP_LIMIT`: then they all stay unknown. `is_dir` returning `None`
/// gives up, leaving that link and the rest unknown.
fn look_up_link_targets(entries: &mut [FileEntry], is_dir: impl Fn(&str) -> Option<bool>) {
    let links = entries.iter().filter(|e| e.target_is_dir.is_none()).count();
    if links > LINK_LOOKUP_LIMIT {
        return;
    }
    for entry in entries.iter_mut().filter(|e| e.target_is_dir.is_none()) {
        match is_dir(&entry.path) {
            Some(found) => entry.target_is_dir = Some(found),
            None => return,
        }
    }
}

/// Whether something has this name. A failed connection is an error, not a
/// "no": passing it over would leave libssh2 with a stale reply.
fn remote_exists(sftp: &Sftp, path: &str) -> Result<bool, String> {
    match sftp.lstat(Path::new(path)) {
        Ok(_) => Ok(true),
        Err(e) if transport_failed(&e) => Err(call_error("Could not read", path, &e)),
        Err(_) => Ok(false),
    }
}

fn mkdir_remote(sftp: &Sftp, dir: &str, name: &str) -> Result<String, String> {
    check_remote_path(dir)?;
    validate_remote_name(name)?;
    let path = join_remote(dir, name);
    if remote_exists(sftp, &path)? {
        return Err(format!("{} already exists", name));
    }
    sftp.mkdir(Path::new(&path), 0o755)
        .map_err(|e| call_error("Could not create", &path, &e))?;
    Ok(path)
}

fn new_file_remote(sftp: &Sftp, dir: &str, name: &str) -> Result<String, String> {
    check_remote_path(dir)?;
    validate_remote_name(name)?;
    let path = join_remote(dir, name);
    if remote_exists(sftp, &path)? {
        return Err(format!("{} already exists", name));
    }
    // Exclusive: a file that appeared since the check is never emptied.
    sftp.open_mode(
        Path::new(&path),
        OpenFlags::WRITE | OpenFlags::CREATE | OpenFlags::EXCLUSIVE,
        0o644,
        OpenType::File,
    )
    .map_err(|e| call_error("Could not create", &path, &e))?;
    Ok(path)
}

fn rename_remote(sftp: &Sftp, path: &str, new_name: &str) -> Result<String, String> {
    check_remote_path(path)?;
    validate_remote_name(new_name)?;
    let dir = remote_parent(path).ok_or_else(|| "The root cannot be renamed".to_string())?;
    let target = join_remote(&dir, new_name);
    if remote_exists(sftp, &target)?
        && !is_the_source(remote_entry_name(path)?, new_name, || {
            let entries =
                read_remote_dir(sftp, &dir).map_err(|e| call_error("Could not read", &dir, &e))?;
            Ok(entries
                .into_iter()
                .map(|(entry, _)| entry.to_string_lossy().into_owned())
                .collect())
        })?
    {
        return Err(format!("{} already exists", new_name));
    }
    sftp.rename(Path::new(path), Path::new(&target), None)
        .map_err(|e| call_error("Could not rename", path, &e))?;
    Ok(target)
}

fn delete_remote(sftp: &Sftp, home: &str, path: &str) -> Result<(), String> {
    check_remote_path(path)?;
    let target = path.trim_end_matches('/');
    if target.is_empty() {
        return Err("The root folder cannot be deleted".to_string());
    }
    if holds_remote_home(target, home) || holds_remote_home(&above_resolved(sftp, target)?, home) {
        return Err(
            "Your login folder, and the folders that hold it, cannot be deleted".to_string(),
        );
    }
    delete_remote_tree(sftp, target, 0)
}

/// Whether `target` is `home` or a folder above it, component by component.
fn holds_remote_home(target: &str, home: &str) -> bool {
    let (target, home) = (target.trim_end_matches('/'), home.trim_end_matches('/'));
    home.strip_prefix(target)
        .is_some_and(|rest| rest.is_empty() || rest.starts_with('/'))
}

/// `target` with the symlinks above it resolved. `target` itself is not
/// followed: a link is removed, and what it points to stays.
fn above_resolved(sftp: &Sftp, target: &str) -> Result<String, String> {
    let (Some(parent), Some(name)) = (remote_parent(target), remote_name(target)) else {
        return Ok(target.to_string());
    };
    let real = sftp
        .realpath(Path::new(&parent))
        .map_err(|e| call_error("Could not read", &parent, &e))
        .and_then(path_string)?;
    Ok(join_remote(&real, name))
}

/// Depth first, with an `lstat` of its own for every entry rather than
/// trusting the attributes `readdir` sent: a server that reports a symlink's
/// target there must not get its target's contents deleted.
pub(super) fn delete_remote_tree(sftp: &Sftp, path: &str, depth: usize) -> Result<(), String> {
    if depth > MAX_DEPTH {
        return Err(format!("{} is nested too deeply to delete", path));
    }
    let stat = sftp
        .lstat(Path::new(path))
        .map_err(|e| call_error("Could not read", path, &e))?;
    if !stat.is_dir() {
        // A symlink lands here: the link goes and what it points to stays.
        return sftp
            .unlink(Path::new(path))
            .map_err(|e| call_error("Could not delete", path, &e));
    }
    let children =
        read_remote_dir(sftp, path).map_err(|e| call_error("Could not read", path, &e))?;
    for (name, _) in children {
        let name = name
            .to_str()
            .filter(|n| validate_name(n).is_ok())
            .ok_or_else(|| format!("{} holds a name that cannot be deleted from here", path))?;
        delete_remote_tree(sftp, &join_remote(path, name), depth + 1)?;
    }
    sftp.rmdir(Path::new(path))
        .map_err(|e| call_error("Could not delete", path, &e))
}

fn chmod_remote(sftp: &Sftp, path: &str, mode: u32) -> Result<(), String> {
    check_remote_path(path)?;
    let stat = sftp
        .lstat(Path::new(path))
        .map_err(|e| call_error("Could not read", path, &e))?;
    // SFTP's setstat follows a link, which would change the target's mode.
    if stat.file_type().is_symlink() {
        return Err(symlink_chmod_refusal(path));
    }
    let change = FileStat {
        size: None,
        uid: None,
        gid: None,
        perm: Some(mode),
        atime: None,
        mtime: None,
    };
    sftp.setstat(Path::new(path), change)
        .map_err(|e| call_error("Could not change the permissions of", path, &e))
}

fn symlink_chmod_refusal(path: &str) -> String {
    format!(
        "{} is a symbolic link. Change the permissions of what it points to instead.",
        path
    )
}

// ---------------------------------------------------------------------
// Local side
// ---------------------------------------------------------------------

pub(super) fn local_path_string(path: &Path) -> Result<String, String> {
    path.to_str()
        .map(str::to_string)
        .ok_or_else(|| format!("{} is not valid UTF-8", path.display()))
}

/// `fs::canonicalize` for showing to a person: Windows' version returns
/// `\\?\C:\...`, which is the same folder written in a way nobody reads.
fn canonical_local(path: &Path) -> std::io::Result<PathBuf> {
    let canonical = fs::canonicalize(path)?;
    if cfg!(windows) {
        if let Some(plain) = canonical
            .to_str()
            .and_then(|text| text.strip_prefix(r"\\?\"))
            .filter(|plain| !plain.starts_with("UNC\\"))
        {
            return Ok(PathBuf::from(plain));
        }
    }
    Ok(canonical)
}

pub(crate) fn expand_local(path: &str) -> Result<PathBuf, String> {
    let home = || dirs::home_dir().ok_or_else(|| "Could not find your home folder".to_string());
    if path.is_empty() || path == "~" {
        return home();
    }
    if let Some(rest) = path.strip_prefix("~/") {
        return Ok(home()?.join(rest));
    }
    Ok(PathBuf::from(path))
}

fn local_mode(meta: &fs::Metadata) -> Option<u32> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        Some(permission_bits(meta.permissions().mode()))
    }
    #[cfg(not(unix))]
    {
        let _ = meta;
        None
    }
}

fn local_mtime(meta: &fs::Metadata) -> Option<u64> {
    meta.modified()
        .ok()
        .and_then(|time: SystemTime| time.duration_since(UNIX_EPOCH).ok())
        .map(|elapsed| elapsed.as_secs())
}

pub(super) fn list_local(path: &str) -> Result<FileListing, String> {
    let requested = expand_local(path)?;
    let dir = canonical_local(&requested)
        .map_err(|e| format!("Could not open {}: {}", requested.display(), e))?;
    let read =
        fs::read_dir(&dir).map_err(|e| format!("Could not open {}: {}", dir.display(), e))?;

    let mut entries = Vec::new();
    let mut omitted = 0;
    for entry in read {
        let entry = entry.map_err(|e| format!("Could not read {}: {}", dir.display(), e))?;
        let file_name = entry.file_name();
        let Some(name) = file_name.to_str().map(str::to_string) else {
            omitted += 1;
            continue;
        };
        let child = entry.path();
        let Ok(path) = local_path_string(&child) else {
            omitted += 1;
            continue;
        };
        // `DirEntry::metadata` describes a symlink itself, not its target.
        // An entry that vanished since the folder was read is simply gone.
        let Ok(meta) = entry.metadata() else {
            continue;
        };
        let file_type = meta.file_type();
        let kind = if file_type.is_dir() {
            FileKind::Dir
        } else if file_type.is_symlink() {
            FileKind::Symlink
        } else if file_type.is_file() {
            FileKind::File
        } else {
            FileKind::Other
        };
        entries.push(FileEntry {
            name,
            path,
            kind,
            target_is_dir: Some(kind == FileKind::Symlink && child.is_dir()),
            size: Some(meta.len()),
            modified: local_mtime(&meta),
            mode: local_mode(&meta),
        });
    }
    let parent = dir.parent().map(local_path_string).transpose()?;
    Ok(finish_listing(
        local_path_string(&dir)?,
        parent,
        entries,
        omitted,
    ))
}

/// A full path as a listing reports it, as `check_remote_path` is for the
/// remote side.
pub(crate) fn check_local_path(path: &str) -> Result<(), String> {
    let target = Path::new(path);
    let has_dots = target.components().any(|part| {
        matches!(
            part,
            std::path::Component::CurDir | std::path::Component::ParentDir
        )
    });
    if !target.is_absolute() || has_dots {
        return Err(format!("{} is not a full path", path));
    }
    Ok(())
}

fn mkdir_local(dir: &str, name: &str) -> Result<String, String> {
    check_local_path(dir)?;
    validate_local_name(name)?;
    let path = Path::new(dir).join(name);
    if fs::symlink_metadata(&path).is_ok() {
        return Err(format!("{} already exists", name));
    }
    fs::create_dir(&path).map_err(|e| format!("Could not create {}: {}", path.display(), e))?;
    local_path_string(&path)
}

fn new_file_local(dir: &str, name: &str) -> Result<String, String> {
    check_local_path(dir)?;
    validate_local_name(name)?;
    let path = Path::new(dir).join(name);
    // `create_new` never opens what is there, a link included.
    fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&path)
        .map_err(|e| {
            // Windows answers "Access is denied" when the name is a folder's.
            if e.kind() == std::io::ErrorKind::AlreadyExists || fs::symlink_metadata(&path).is_ok()
            {
                format!("{} already exists", name)
            } else {
                format!("Could not create {}: {}", path.display(), e)
            }
        })?;
    local_path_string(&path)
}

fn validate_local_name(name: &str) -> Result<(), String> {
    validate_name(name)?;
    if !super::safe_local_name(name) {
        return Err(format!("\"{}\" is not a valid name on this system", name));
    }
    Ok(())
}

/// Whether a rename's target, found to exist, is only its source under another
/// case: a change of case alone on a system that folds case, which is left to
/// that system. It is when the names differ by case alone and the folder's
/// names (`listed`) hold no other entry that matches the new name in any case:
/// in a folder that keeps case, or one whose system folds a character Rust does
/// not (the Kelvin sign and `K`), that other entry is never replaced.
fn is_the_source(
    old_name: &str,
    new_name: &str,
    listed: impl FnOnce() -> Result<Vec<String>, String>,
) -> Result<bool, String> {
    let folded = new_name.to_lowercase();
    if old_name == new_name || old_name.to_lowercase() != folded {
        return Ok(false);
    }
    Ok(!listed()?
        .iter()
        .any(|entry| entry != old_name && entry.to_lowercase() == folded))
}

/// Whether `a` and `b` are one directory entry, which a case-only rename on
/// a case-insensitive disk looks like: that target "exists" but is the source.
fn same_entry(a: &Path, b: &Path) -> bool {
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        match (fs::symlink_metadata(a), fs::symlink_metadata(b)) {
            (Ok(x), Ok(y)) => x.dev() == y.dev() && x.ino() == y.ino(),
            _ => false,
        }
    }
    #[cfg(not(unix))]
    {
        match (a.to_str(), b.to_str()) {
            (Some(x), Some(y)) => x.eq_ignore_ascii_case(y),
            _ => false,
        }
    }
}

/// Whether a rename's existing target is its source. On Windows there is no
/// file identity in stable Rust, and comparing paths would say yes for two
/// files of a folder that keeps case (as WSL's do) and no for `é` and `É`: the
/// folder's listing says which spelling is there.
fn renames_itself(source: &Path, target: &Path) -> Result<bool, String> {
    #[cfg(unix)]
    {
        Ok(same_entry(source, target))
    }
    #[cfg(not(unix))]
    {
        let (Some(old_name), Some(new_name), Some(dir)) = (
            source.file_name().and_then(|n| n.to_str()),
            target.file_name().and_then(|n| n.to_str()),
            target.parent(),
        ) else {
            return Ok(false);
        };
        is_the_source(old_name, new_name, || {
            let entries = fs::read_dir(dir)
                .map_err(|e| format!("Could not read {}: {}", dir.display(), e))?;
            Ok(entries
                .filter_map(|entry| entry.ok())
                .map(|entry| entry.file_name().to_string_lossy().into_owned())
                .collect())
        })
    }
}

fn rename_local(path: &str, new_name: &str) -> Result<String, String> {
    check_local_path(path)?;
    validate_local_name(new_name)?;
    let source = Path::new(path);
    let dir = source
        .parent()
        .ok_or_else(|| "The root cannot be renamed".to_string())?;
    let target = dir.join(new_name);
    if fs::symlink_metadata(&target).is_ok() && !renames_itself(source, &target)? {
        return Err(format!("{} already exists", new_name));
    }
    fs::rename(source, &target).map_err(|e| format!("Could not rename {}: {}", path, e))?;
    local_path_string(&target)
}

/// Whether deleting `target` would take `home` with it: `target` is that
/// folder or one above it, however either path is spelled. A symlink named by
/// `target` is only removed, so its own target does not count.
fn holds_local_home(target: &Path, home: &Path) -> bool {
    let resolved = match (target.parent(), target.file_name()) {
        (Some(parent), Some(name)) => canonical_local(parent)
            .map(|real| real.join(name))
            .unwrap_or_else(|_| target.to_path_buf()),
        _ => target.to_path_buf(),
    };
    let real_home = canonical_local(home).unwrap_or_else(|_| home.to_path_buf());
    let reaches = |home: &Path| {
        home.ancestors()
            .any(|above| above == target || above == resolved || same_entry(above, &resolved))
    };
    reaches(home) || reaches(&real_home)
}

fn delete_local(path: &str) -> Result<(), String> {
    delete_local_keeping(path, dirs::home_dir().as_deref())
}

/// `fs::remove_dir_all` removes a symlink it meets and never follows it.
fn delete_local_keeping(path: &str, home: Option<&Path>) -> Result<(), String> {
    check_local_path(path)?;
    let target = Path::new(path);
    if is_local_root(target) {
        return Err("The root folder cannot be deleted".to_string());
    }
    if home.is_some_and(|home| holds_local_home(target, home)) {
        return Err(
            "Your home folder, and the folders that hold it, cannot be deleted".to_string(),
        );
    }
    let meta =
        fs::symlink_metadata(target).map_err(|e| format!("Could not read {}: {}", path, e))?;
    if meta.is_dir() {
        fs::remove_dir_all(target)
    } else {
        fs::remove_file(target)
    }
    .map_err(|e| format!("Could not delete {}: {}", path, e))
}

fn chmod_local(path: &str, mode: u32) -> Result<(), String> {
    check_local_path(path)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let meta =
            fs::symlink_metadata(path).map_err(|e| format!("Could not read {}: {}", path, e))?;
        if meta.file_type().is_symlink() {
            return Err(symlink_chmod_refusal(path));
        }
        fs::set_permissions(path, fs::Permissions::from_mode(mode))
            .map_err(|e| format!("Could not change the permissions of {}: {}", path, e))
    }
    #[cfg(not(unix))]
    {
        let _ = (path, mode, symlink_chmod_refusal);
        Err("This system has no file modes to change".to_string())
    }
}

/// The file name of a local path, for a transfer's target name.
pub(super) fn local_entry_name(path: &Path) -> Result<&str, String> {
    path.file_name()
        .and_then(|name| name.to_str())
        .ok_or_else(|| format!("{} has no usable file name", path.display()))
}

/// The file name of a remote path, for a transfer's target name.
pub(super) fn remote_entry_name(path: &str) -> Result<&str, String> {
    remote_name(path).ok_or_else(|| format!("{} has no file name", path))
}

/// Whether the file an error describes is simply absent.
pub(super) fn missing_or(
    sftp_result: Result<FileStat, ssh2::Error>,
) -> Result<Option<FileStat>, ssh2::Error> {
    match sftp_result {
        Ok(stat) => Ok(Some(stat)),
        Err(e) if is_not_found(&e) => Ok(None),
        Err(e) => Err(e),
    }
}

#[cfg(test)]
pub(crate) use tests::{save_forward, TempDir};

#[cfg(test)]
mod tests {
    use super::*;

    /// libssh2 answers an entry with an empty name, or an empty batch, as it
    /// answers the folder's end. A broken server sending one must not cut the
    /// listing, a folder download or a delete walk short.
    #[test]
    fn an_empty_name_from_the_server_does_not_end_the_listing() {
        let end = || ssh2::Error::new(ErrorCode::Session(LIBSSH2_ERROR_FILE), "no more files");
        let stat = FileStat {
            size: None,
            uid: None,
            gid: None,
            perm: None,
            atime: None,
            mtime: None,
        };
        let entry = |name: &str| Ok((PathBuf::from(name), stat.clone()));
        let mut replies =
            vec![entry("a"), Err(end()), entry("b"), Err(end()), Err(end())].into_iter();
        let names: Vec<_> = collect_entries(|| replies.next().unwrap())
            .unwrap()
            .into_iter()
            .map(|(name, _)| name)
            .collect();
        assert_eq!(names, [PathBuf::from("a"), PathBuf::from("b")]);
        assert!(replies.next().is_none(), "the end is asked twice");

        // A server that starts the folder over after its end is listed once.
        let mut asked = 0;
        let names: Vec<_> = collect_entries(|| {
            asked += 1;
            assert!(asked < 20, "listed forever");
            match asked % 4 {
                1 => entry("."),
                2 => entry("a"),
                3 => entry("b"),
                _ => Err(end()),
            }
        })
        .unwrap()
        .into_iter()
        .map(|(name, _)| name)
        .collect();
        assert_eq!(names, [PathBuf::from("a"), PathBuf::from("b")]);

        // A server that refuses to be asked past its end still lists.
        let refused = || ssh2::Error::new(ErrorCode::SFTP(4), "failure");
        let mut replies = vec![entry("a"), Err(end()), Err(refused())].into_iter();
        assert_eq!(
            collect_entries(|| replies.next().unwrap()).unwrap().len(),
            1
        );
    }

    /// Save a forward of this kind and return its id.
    pub(crate) fn save_forward(kind: crate::models::ConnectionKind) -> String {
        let forward = crate::models::Connection::new("fwd".into(), "h".into(), 22, None, kind);
        let id = forward.id.clone();
        crate::storage::with_data_mut(|data| {
            data.connections.push(forward);
            Ok(())
        })
        .unwrap();
        id
    }

    /// A fresh folder, removed when the test ends.
    pub(crate) struct TempDir(pub PathBuf);
    impl TempDir {
        pub(crate) fn new(tag: &str) -> Self {
            let dir = std::env::temp_dir().join(format!(
                "ssix-sftp-{}-{}",
                tag,
                uuid::Uuid::new_v4().simple()
            ));
            fs::create_dir_all(&dir).unwrap();
            // macOS's temp dir sits behind a symlink, which listings resolve.
            Self(canonical_local(&dir).unwrap())
        }
        fn path(&self, name: &str) -> String {
            self.0.join(name).to_str().unwrap().to_string()
        }
    }
    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn a_folder_size_adds_up_files_inside_without_following_links() {
        use tauri::async_runtime::block_on;
        let dir = TempDir::new("size");
        fs::create_dir_all(dir.0.join("a/b")).unwrap();
        fs::write(dir.0.join("one.txt"), "12345").unwrap();
        fs::write(dir.0.join("a/b/two.txt"), "123").unwrap();
        let outside = TempDir::new("size-outside");
        fs::write(outside.0.join("big.bin"), vec![0u8; 4096]).unwrap();
        #[cfg(unix)]
        std::os::unix::fs::symlink(&outside.0, dir.0.join("link")).unwrap();
        let size = || {
            block_on(sftp_folder_size(
                PaneTarget::Local,
                dir.0.to_str().unwrap().to_string(),
            ))
        };
        assert_eq!(
            size().unwrap(),
            FolderSize {
                bytes: 8,
                files: 2,
                unreadable: 0
            }
        );
        // The folder asked about must exist; nothing is counted otherwise.
        let err = block_on(sftp_folder_size(PaneTarget::Local, dir.path("missing"))).unwrap_err();
        assert!(err.message.contains("Could not read"), "{}", err);
        // A folder inside that cannot be read leaves the total a lower bound.
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let locked = dir.0.join("a/b");
            fs::set_permissions(&locked, fs::Permissions::from_mode(0o000)).unwrap();
            let readable = fs::read_dir(&locked).is_ok(); // root reads it anyway
            let got = size();
            fs::set_permissions(&locked, fs::Permissions::from_mode(0o755)).unwrap();
            if !readable {
                assert_eq!(
                    got.unwrap(),
                    FolderSize {
                        bytes: 5,
                        files: 1,
                        unreadable: 1
                    }
                );
            }
        }
    }

    #[test]
    fn cancelling_stops_size_walks_and_a_later_one_runs() {
        use tauri::async_runtime::block_on;
        let dir = TempDir::new("size-cancel");
        fs::write(dir.0.join("f"), "x").unwrap();
        // A key of its own: tests that walk this computer run alongside.
        let target = || PaneTarget::Remote {
            session_id: "size-cancel-test".into(),
        };
        let cancel = SIZE_WALKS
            .entry(size_walk_key(&target()))
            .or_insert_with(|| Arc::new(AtomicBool::new(false)))
            .clone();
        sftp_cancel_sizes(target());
        assert!(cancel.load(Ordering::SeqCst));
        let mut size = FolderSize::default();
        let err = size_local(&dir.0, &mut size, &cancel, 0).unwrap_err();
        assert_eq!(err, SIZE_CANCELLED);
        let size = block_on(sftp_folder_size(
            PaneTarget::Local,
            dir.0.to_str().unwrap().to_string(),
        ))
        .unwrap();
        assert_eq!(size.files, 1);
    }

    #[test]
    fn a_size_asked_of_a_session_that_is_gone_leaves_no_stop_flag() {
        use tauri::async_runtime::block_on;
        let session_id = "size-gone-test".to_string();
        let target = PaneTarget::Remote {
            session_id: session_id.clone(),
        };
        let err = block_on(sftp_folder_size(target, "/".to_string())).unwrap_err();
        assert_eq!(
            err.code,
            crate::error::ErrorCode::SftpSessionLost,
            "{}",
            err
        );
        assert!(!SIZE_WALKS.contains_key(&session_id));
    }

    #[test]
    fn closing_a_server_pane_stops_its_size_walk() {
        let session_id = "size-disconnect-test".to_string();
        let cancel = SIZE_WALKS
            .entry(session_id.clone())
            .or_insert_with(|| Arc::new(AtomicBool::new(false)))
            .clone();
        sftp_disconnect(session_id.clone());
        assert!(cancel.load(Ordering::SeqCst));
        assert!(!SIZE_WALKS.contains_key(&session_id));
    }

    fn names(listing: &FileListing) -> Vec<&str> {
        listing.entries.iter().map(|e| e.name.as_str()).collect()
    }

    #[test]
    fn local_listing_puts_folders_first_and_resolves_the_path() {
        let tmp = TempDir::new("list");
        fs::write(tmp.0.join("b.txt"), "bb").unwrap();
        fs::write(tmp.0.join("A.txt"), "a").unwrap();
        fs::create_dir(tmp.0.join("zdir")).unwrap();

        let dotted = format!("{}/zdir/..", tmp.0.display());
        let listing = list_local(&dotted).unwrap();
        assert_eq!(listing.path, tmp.0.to_str().unwrap());
        assert_eq!(names(&listing), ["zdir", "A.txt", "b.txt"]);
        assert_eq!(listing.parent.as_deref(), tmp.0.parent().unwrap().to_str());
        let file = &listing.entries[2];
        assert_eq!(file.kind, FileKind::File);
        assert_eq!(file.size, Some(2));
        assert_eq!(file.path, tmp.path("b.txt"));
        assert!(file.modified.is_some());
    }

    #[cfg(unix)]
    #[test]
    fn local_listing_reports_symlinks_as_links_and_where_they_lead() {
        use std::os::unix::fs::symlink;
        let tmp = TempDir::new("links");
        fs::create_dir(tmp.0.join("real")).unwrap();
        symlink(tmp.0.join("real"), tmp.0.join("to-dir")).unwrap();
        symlink(tmp.0.join("gone"), tmp.0.join("dangling")).unwrap();

        let listing = list_local(tmp.0.to_str().unwrap()).unwrap();
        let find = |name: &str| listing.entries.iter().find(|e| e.name == name).unwrap();
        assert_eq!(find("to-dir").kind, FileKind::Symlink);
        assert_eq!(find("to-dir").target_is_dir, Some(true));
        assert_eq!(find("dangling").kind, FileKind::Symlink);
        assert_eq!(find("dangling").target_is_dir, Some(false));
    }

    fn link(name: &str) -> FileEntry {
        FileEntry {
            name: name.to_string(),
            path: format!("/d/{name}"),
            kind: FileKind::Symlink,
            target_is_dir: None,
            size: None,
            modified: None,
            mode: None,
        }
    }

    #[test]
    fn link_targets_are_looked_up_only_up_to_the_limit() {
        let mut few: Vec<FileEntry> = vec![link("to-dir"), link("to-file")];
        look_up_link_targets(&mut few, |path| Some(path.ends_with("dir")));
        assert_eq!(few[0].target_is_dir, Some(true));
        assert_eq!(few[1].target_is_dir, Some(false));

        let mut many: Vec<FileEntry> = (0..=LINK_LOOKUP_LIMIT)
            .map(|i| link(&format!("l{i}")))
            .collect();
        look_up_link_targets(&mut many, |_| panic!("one round trip per link"));
        assert!(many.iter().all(|e| e.target_is_dir.is_none()));

        // A lookup that gives up (a timeout, the time budget) ends them all.
        let mut stuck: Vec<FileEntry> = vec![link("a"), link("b"), link("c")];
        look_up_link_targets(&mut stuck, |path| (path == "/d/a").then_some(true));
        let found: Vec<_> = stuck.iter().map(|e| e.target_is_dir).collect();
        assert_eq!(found, [Some(true), None, None]);
    }

    #[test]
    fn local_listing_stops_at_the_limit_and_says_so() {
        let mut entries: Vec<FileEntry> = (0..LISTING_LIMIT + 5)
            .map(|i| FileEntry {
                name: format!("f{:06}", i),
                path: format!("/f{:06}", i),
                kind: FileKind::File,
                target_is_dir: Some(false),
                size: None,
                modified: None,
                mode: None,
            })
            .collect();
        entries.reverse();
        let listing = finish_listing("/".into(), None, entries, 0);
        assert!(listing.truncated);
        assert_eq!(listing.entries.len(), LISTING_LIMIT);
        assert_eq!(listing.entries[0].name, "f000000");
    }

    #[test]
    fn a_missing_folder_is_an_error_not_an_empty_listing() {
        let tmp = TempDir::new("missing");
        let err = list_local(&tmp.path("nope")).unwrap_err();
        assert!(err.contains("Could not open"), "{}", err);
    }

    #[test]
    fn mkdir_and_rename_stay_inside_the_folder() {
        let tmp = TempDir::new("names");
        let dir = tmp.0.to_str().unwrap();
        let made = mkdir_local(dir, "sub").unwrap();
        assert!(Path::new(&made).is_dir());
        assert!(mkdir_local(dir, "sub")
            .unwrap_err()
            .contains("already exists"));
        for bad in ["../up", "a/b", "..", ""] {
            assert!(mkdir_local(dir, bad).is_err(), "{}", bad);
        }

        fs::write(tmp.0.join("a.txt"), "a").unwrap();
        fs::write(tmp.0.join("b.txt"), "b").unwrap();
        let err = rename_local(&tmp.path("a.txt"), "b.txt").unwrap_err();
        assert!(err.contains("already exists"), "{}", err);
        assert_eq!(fs::read_to_string(tmp.0.join("b.txt")).unwrap(), "b");
        assert!(rename_local(&tmp.path("a.txt"), "../c.txt").is_err());

        let renamed = rename_local(&tmp.path("a.txt"), "c.txt").unwrap();
        assert_eq!(renamed, tmp.path("c.txt"));
        assert_eq!(fs::read_to_string(tmp.0.join("c.txt")).unwrap(), "a");
    }

    #[test]
    fn only_a_change_of_case_alone_with_no_other_match_is_the_source() {
        let listed = |names: &[&str]| {
            let names: Vec<String> = names.iter().map(|n| n.to_string()).collect();
            move || Ok(names)
        };
        // A system that folds case: only the source is listed.
        assert!(is_the_source("readme.txt", "README.txt", listed(&["readme.txt", "b"])).unwrap());
        assert!(is_the_source("école.txt", "École.txt", listed(&["école.txt"])).unwrap());
        // A folder that keeps case holds both: the other one is never replaced.
        assert!(!is_the_source("readme", "README", listed(&["readme", "README"])).unwrap());
        // Another spelling a folding system matches: Kelvin sign to `k`, with `K.txt` there.
        assert!(
            !is_the_source("\u{212A}.txt", "k.txt", listed(&["\u{212A}.txt", "K.txt"])).unwrap()
        );
        // Another name, which a folding system matched to another file.
        assert!(!is_the_source("a.txt", "B.txt", listed(&["a.txt", "b.txt"])).unwrap());
        assert!(!is_the_source("a.txt", "a.txt", listed(&["a.txt"])).unwrap());
        // The listing is read only for a change of case.
        assert!(!is_the_source("a", "b", || panic!("listed")).unwrap());
        assert!(is_the_source("a", "A", || Err("gone".to_string())).is_err());
    }

    /// Windows folds case on NTFS: a change of case is allowed, another file is not replaced.
    #[cfg(windows)]
    #[test]
    fn a_change_of_case_renames_on_a_disk_that_folds_case() {
        let tmp = TempDir::new("case");
        fs::write(tmp.0.join("readme.txt"), "a").unwrap();
        fs::write(tmp.0.join("école.txt"), "e").unwrap();
        fs::write(tmp.0.join("b.txt"), "b").unwrap();
        assert_eq!(
            rename_local(&tmp.path("readme.txt"), "README.txt").unwrap(),
            tmp.path("README.txt")
        );
        rename_local(&tmp.path("école.txt"), "École.txt").unwrap();
        let names: Vec<_> = fs::read_dir(&tmp.0)
            .unwrap()
            .map(|e| e.unwrap().file_name().into_string().unwrap())
            .collect();
        assert!(names.contains(&"README.txt".to_string()), "{:?}", names);
        assert!(names.contains(&"École.txt".to_string()), "{:?}", names);
        assert!(rename_local(&tmp.path("README.txt"), "B.txt")
            .unwrap_err()
            .contains("already exists"));
        assert_eq!(fs::read_to_string(tmp.0.join("b.txt")).unwrap(), "b");
    }

    #[test]
    fn a_new_file_is_empty_and_never_replaces_what_is_there() {
        let tmp = TempDir::new("new-file");
        let dir = tmp.0.to_str().unwrap();
        let made = new_file_local(dir, "notes.txt").unwrap();
        assert_eq!(made, tmp.path("notes.txt"));
        assert_eq!(fs::read(&made).unwrap(), b"");

        fs::write(&made, "kept").unwrap();
        let err = new_file_local(dir, "notes.txt").unwrap_err();
        assert_eq!(err, "notes.txt already exists");
        assert_eq!(fs::read_to_string(&made).unwrap(), "kept");
        fs::create_dir(tmp.0.join("sub")).unwrap();
        assert_eq!(
            new_file_local(dir, "sub").unwrap_err(),
            "sub already exists"
        );
        for bad in ["../up", "a/b", "..", ""] {
            assert!(new_file_local(dir, bad).is_err(), "{}", bad);
        }
    }

    #[cfg(unix)]
    #[test]
    fn local_delete_removes_a_link_and_keeps_what_it_points_to() {
        use std::os::unix::fs::symlink;
        let tmp = TempDir::new("delete");
        fs::create_dir(tmp.0.join("keep")).unwrap();
        fs::write(tmp.0.join("keep/sentinel"), "stay").unwrap();
        fs::create_dir(tmp.0.join("victim")).unwrap();
        fs::write(tmp.0.join("victim/file"), "gone").unwrap();
        symlink(tmp.0.join("keep"), tmp.0.join("victim/link")).unwrap();
        symlink(tmp.0.join("keep"), tmp.0.join("direct-link")).unwrap();

        delete_local(&tmp.path("victim")).unwrap();
        assert!(!tmp.0.join("victim").exists());
        assert_eq!(
            fs::read_to_string(tmp.0.join("keep/sentinel")).unwrap(),
            "stay"
        );

        delete_local(&tmp.path("direct-link")).unwrap();
        assert!(fs::symlink_metadata(tmp.0.join("direct-link")).is_err());
        assert_eq!(
            fs::read_to_string(tmp.0.join("keep/sentinel")).unwrap(),
            "stay"
        );
    }

    #[test]
    fn local_delete_refuses_what_it_should_never_touch() {
        for bad in ["relative/path", "/tmp/../etc"] {
            assert!(
                delete_local(bad).unwrap_err().contains("not a full path"),
                "{}",
                bad
            );
        }
        assert!(is_local_root(Path::new("/")));
    }

    /// A made-up home in a temporary tree: if this guard ever breaks, the
    /// test must not take the real one with it.
    #[test]
    fn local_delete_refuses_home_and_every_folder_above_it() {
        let tmp = TempDir::new("home");
        let home = tmp.0.join("users/me");
        fs::create_dir_all(&home).unwrap();
        fs::write(home.join("sentinel"), "stay").unwrap();
        fs::create_dir(tmp.0.join("users/me2")).unwrap();
        fs::create_dir(home.join("sub")).unwrap();

        for refused in [tmp.path("users/me"), tmp.path("users")] {
            let err = delete_local_keeping(&refused, Some(&home)).unwrap_err();
            assert!(err.contains("home folder"), "{}", err);
        }
        assert_eq!(fs::read_to_string(home.join("sentinel")).unwrap(), "stay");

        // A name that merely starts the same, and what is inside, can go.
        delete_local_keeping(&tmp.path("users/me2"), Some(&home)).unwrap();
        delete_local_keeping(&tmp.path("users/me/sub"), Some(&home)).unwrap();
        assert!(!home.join("sub").exists());
    }

    #[cfg(unix)]
    #[test]
    fn local_delete_sees_through_a_symlinked_home_and_a_symlinked_path() {
        use std::os::unix::fs::symlink;
        let tmp = TempDir::new("linkedhome");
        let real = tmp.0.join("data/me");
        fs::create_dir_all(&real).unwrap();
        fs::write(real.join("sentinel"), "stay").unwrap();
        // $HOME names the link, and listings show the real folder.
        let linked = tmp.0.join("home-link");
        symlink(&real, &linked).unwrap();
        // A second way to reach the real folder.
        symlink(tmp.0.join("data"), tmp.0.join("alias")).unwrap();

        for refused in [
            tmp.path("data/me"),
            tmp.path("data"),
            tmp.path("home-link"),
            tmp.path("alias/me"),
        ] {
            let err = delete_local_keeping(&refused, Some(&linked)).unwrap_err();
            assert!(err.contains("home folder"), "{}: {}", refused, err);
        }
        assert_eq!(fs::read_to_string(real.join("sentinel")).unwrap(), "stay");

        // Another link to home is only a link: removing it costs nothing.
        symlink(&real, tmp.0.join("shortcut")).unwrap();
        delete_local_keeping(&tmp.path("shortcut"), Some(&linked)).unwrap();
        assert!(fs::symlink_metadata(tmp.0.join("shortcut")).is_err());
        assert_eq!(fs::read_to_string(real.join("sentinel")).unwrap(), "stay");
    }

    #[test]
    fn remote_delete_refuses_the_login_folder_and_every_folder_above_it() {
        for held in ["/home/me", "/home/me/", "/home", "/"] {
            assert!(holds_remote_home(held, "/home/me"), "{}", held);
        }
        for free in ["/home/me2", "/home/me/sub", "/ho", "/tmp", "/home/m"] {
            assert!(!holds_remote_home(free, "/home/me"), "{}", free);
        }
    }

    #[test]
    fn chmod_takes_permission_bits_only() {
        for ok in [0, 0o644, 0o755, 0o4755, 0o7777] {
            assert!(validate_mode(ok).is_ok(), "{:o}", ok);
        }
        for bad in [0o10000, 0o100644, u32::MAX] {
            assert!(validate_mode(bad).is_err(), "{:o}", bad);
        }
    }

    #[cfg(unix)]
    #[test]
    fn local_chmod_changes_the_file_and_refuses_a_link() {
        use std::os::unix::fs::{symlink, PermissionsExt};
        let tmp = TempDir::new("chmod");
        fs::write(tmp.0.join("f"), "x").unwrap();
        chmod_local(&tmp.path("f"), 0o640).unwrap();
        let mode = fs::metadata(tmp.0.join("f")).unwrap().permissions().mode();
        assert_eq!(mode & 0o7777, 0o640);

        symlink(tmp.0.join("f"), tmp.0.join("l")).unwrap();
        let err = chmod_local(&tmp.path("l"), 0o600).unwrap_err();
        assert!(err.contains("symbolic link"), "{}", err);
        let mode = fs::metadata(tmp.0.join("f")).unwrap().permissions().mode();
        assert_eq!(mode & 0o7777, 0o640, "the target must not change");
    }

    #[test]
    fn typed_remote_paths_resolve_against_the_login_folder() {
        assert_eq!(absolute_remote("/home/u", ""), "/home/u");
        assert_eq!(absolute_remote("/home/u", "~"), "/home/u");
        assert_eq!(absolute_remote("/home/u", "~/x"), "/home/u/x");
        assert_eq!(absolute_remote("/home/u", "x/y"), "/home/u/x/y");
        assert_eq!(absolute_remote("/home/u", "/etc"), "/etc");
    }

    #[test]
    fn a_session_that_is_gone_says_so() {
        let err = tauri::async_runtime::block_on(sftp_list(
            PaneTarget::Remote {
                session_id: "no-such-session".to_string(),
            },
            "/".to_string(),
        ))
        .unwrap_err();
        assert!(
            err.code == crate::error::ErrorCode::SftpSessionLost,
            "{}",
            err
        );
    }

    #[test]
    fn a_remote_target_needs_a_session_and_nothing_defaults_to_this_computer() {
        use serde_json::{from_value, json};
        for refused in [
            json!({ "side": "remote" }),
            json!({ "side": "remote", "session_id": null }),
            json!({ "session_id": null }),
            json!({ "session_id": "s1" }),
            json!({}),
            json!(null),
        ] {
            assert!(
                from_value::<PaneTarget>(refused.clone()).is_err(),
                "{}",
                refused
            );
        }
        assert_eq!(
            from_value::<PaneTarget>(json!({ "side": "local" })).unwrap(),
            PaneTarget::Local
        );
        assert_eq!(
            from_value::<PaneTarget>(json!({ "side": "remote", "session_id": "s1" })).unwrap(),
            PaneTarget::Remote {
                session_id: "s1".to_string()
            }
        );
    }

    /// The same path exists on this computer: a remote command with no
    /// session behind it must fail, and leave that path as it is.
    #[test]
    fn a_remote_change_with_no_session_leaves_this_computer_alone() {
        use tauri::async_runtime::block_on;
        let tmp = TempDir::new("no-session");
        fs::create_dir(tmp.0.join("victim")).unwrap();
        fs::write(tmp.0.join("victim/sentinel"), "stay").unwrap();
        let dir = tmp.0.to_str().unwrap().to_string();
        let victim = tmp.path("victim");
        let target = || PaneTarget::Remote {
            session_id: "no-such-session".to_string(),
        };

        let refusals = [
            block_on(sftp_delete(target(), victim.clone())).unwrap_err(),
            block_on(sftp_rename(target(), victim.clone(), "moved".to_string())).unwrap_err(),
            block_on(sftp_mkdir(target(), dir, "made".to_string())).unwrap_err(),
            block_on(sftp_chmod(target(), victim, 0o700)).unwrap_err(),
        ];
        for err in refusals {
            assert!(
                err.code == crate::error::ErrorCode::SftpSessionLost,
                "{}",
                err
            );
        }
        let left: Vec<_> = fs::read_dir(&tmp.0)
            .unwrap()
            .map(|e| e.unwrap().file_name())
            .collect();
        assert_eq!(left, ["victim"]);
        assert_eq!(
            fs::read_to_string(tmp.0.join("victim/sentinel")).unwrap(),
            "stay"
        );
    }

    #[test]
    fn forwards_have_no_files_to_browse() {
        crate::storage::test_support::with_isolated_data_dir(|| {
            let id = save_forward(crate::models::ConnectionKind::DynamicForward {
                gateway_host: "gw".into(),
                gateway_port: 22,
                gateway_credential_id: "c".into(),
                bind_address: None,
                local_port: 1080,
            });
            let err = sftp_connect_sync(&id).unwrap_err();
            assert!(err.contains("not available"), "{}", err);
            assert_eq!(
                sftp_connect_sync("missing").unwrap_err(),
                "Connection not found"
            );
        });
    }
}
