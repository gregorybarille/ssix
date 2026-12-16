//! Edit in place: a remote file is copied to a private temporary folder, shown
//! in the panel's text box (`edit_read`, `edit_write`) or opened in the system's
//! text editor. The user uploads when ready.
//!
//! The copy records what the server held when it was taken. Uploading checks
//! that first: if the file has changed since, or is gone, the upload stops
//! and the frontend asks, and only an upload with `force` replaces it.
//!
//! Temporary copies live in `<data dir>/edit-cache/<id>/`: the folders are
//! `0700` and the copy `0600` (on Windows the data dir sits in the user's
//! profile, which only that user can read). Closing an edit removes its
//! folder, so does quitting the app, and a copy a crash left behind goes at
//! a later launch. Each open edit holds a lock on a file in its folder, so a
//! second instance of the app never takes a copy still in use for a leftover.

use super::browse::{missing_or, with_browser, with_idle_browser};
use super::transfer::{
    commit_upload, copy_stream, discard_upload, stage_upload, RemoteTarget, Stop, SyncAnswers,
    PANE_COPY_BYTES,
};
use super::{
    call_error, check_remote_path, open_channel, path_string, refuse_forward, remote_name,
    safe_local_name, same_stamp, SESSION_LOST,
};
use crate::commands::blocking;
use crate::commands::ssh::{connect_session, find_connection};
use crate::error::CommandError;
use crate::logs::log_local;
use crate::storage::data_dir;
use dashmap::DashMap;
use serde::Serialize;
use sha2::{Digest, Sha256};
use ssh2::{FileStat, Session, Sftp};
use std::fs;
use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::{Arc, LazyLock, Mutex};
use std::thread;
use std::time::{Duration, Instant, SystemTime};
#[cfg(test)]
use ts_rs::TS;

/// Editing is for files a text editor can open; anything bigger is a
/// transfer, which shows progress and can be cancelled.
const MAX_BYTES: u64 = 32 * 1024 * 1024;
const CALL_TIMEOUT_MS: u32 = 60_000;
/// A leftover copy older than this, and not held by a running instance, is a
/// crash's.
const STALE_AFTER: Duration = Duration::from_secs(24 * 60 * 60);
/// The file an open edit holds locked in its folder. No copy takes this name.
const LOCK_NAME: &str = ".ssix-edit-lock";
/// How long an editor launcher gets to report that it found no editor:
/// longer than the 2 s vim waits, with no terminal, before it gives up.
const LAUNCH_WAIT: Duration = Duration::from_secs(3);

/// An open edit, as the panel shows it.
#[derive(Debug, Clone, Serialize)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
pub struct EditSession {
    pub edit_id: String,
    pub name: String,
    pub remote_path: String,
    /// The private copy to change.
    pub temp_path: String,
    #[cfg_attr(test, ts(type = "number"))]
    pub size: u64,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
pub struct EditStatus {
    /// The copy differs from what was last read from or written to the server.
    pub modified: bool,
    /// The editor deleted or moved the copy.
    pub missing: bool,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
#[serde(tag = "outcome", rename_all = "snake_case")]
pub enum EditSaveOutcome {
    Saved {
        #[cfg_attr(test, ts(type = "number"))]
        size: u64,
    },
    /// The server's file is not what was downloaded. Nothing was written.
    RemoteChanged {
        /// It is gone rather than changed.
        deleted: bool,
        #[cfg_attr(test, ts(type = "number | null"))]
        size: Option<u64>,
        #[cfg_attr(test, ts(type = "number | null"))]
        modified: Option<u64>,
    },
}

type Digest256 = [u8; 32];

#[derive(Clone)]
struct EditRecord {
    connection_id: String,
    remote_path: String,
    folder: PathBuf,
    copy: PathBuf,
    /// What the server held when last read or written.
    remote_stat: FileStat,
    remote_digest: Digest256,
    /// The copy's size and time when `copy_differs` was worked out, so an
    /// unchanged copy is not hashed again on every poll.
    seen: Option<CopyStamp>,
    copy_differs: bool,
    /// Held while a save puts its upload in place, and by closing: a closed
    /// edit uploads nothing, and closing waits for a placing under way.
    placing: Arc<Mutex<()>>,
    /// The locked `LOCK_NAME` file: the folder is in use while it is open.
    _held: Arc<fs::File>,
}

static EDITS: LazyLock<DashMap<String, EditRecord>> = LazyLock::new(DashMap::new);

/// Runs once, just before a save puts its upload in place, for a live test.
#[cfg(test)]
pub(super) static BEFORE_COMMIT: std::sync::Mutex<Option<Box<dyn FnOnce() + Send>>> =
    std::sync::Mutex::new(None);

fn edit_root() -> PathBuf {
    data_dir().join("edit-cache")
}

fn record(edit_id: &str) -> Result<EditRecord, String> {
    EDITS
        .get(edit_id)
        .map(|entry| entry.value().clone())
        .ok_or_else(|| "This edit is no longer open".to_string())
}

/// A folder only this user can read. A pre-existing one is tightened too,
/// since what matters is what the copies land in.
fn make_private_dir(path: &Path) -> Result<(), String> {
    let fail = |e: io::Error| format!("Could not create {}: {}", path.display(), e);
    #[cfg(unix)]
    {
        use std::os::unix::fs::{DirBuilderExt, PermissionsExt};
        fs::DirBuilder::new()
            .recursive(true)
            .mode(0o700)
            .create(path)
            .map_err(fail)?;
        fs::set_permissions(path, fs::Permissions::from_mode(0o700)).map_err(fail)
    }
    #[cfg(not(unix))]
    {
        fs::create_dir_all(path).map_err(fail)
    }
}

/// Lock `folder` for this process, until the file is dropped. Where the file
/// system has no locks, as `storage::lock_across_instances` allows, the edit
/// goes on unlocked: only the age then keeps it from another instance's purge.
fn hold(folder: &Path) -> Result<fs::File, String> {
    let path = folder.join(LOCK_NAME);
    let file = create_private_file(&path)
        .map_err(|e| format!("Could not create {}: {}", path.display(), e))?;
    let _ = file.try_lock();
    Ok(file)
}

/// Whether a running instance holds `folder`'s lock. A folder without one,
/// left by an older version, is not in use.
fn held_elsewhere(folder: &Path) -> bool {
    fs::File::open(folder.join(LOCK_NAME))
        .is_ok_and(|file| matches!(file.try_lock(), Err(fs::TryLockError::WouldBlock)))
}

/// Created fresh, readable and writable by this user only.
fn create_private_file(path: &Path) -> io::Result<fs::File> {
    let mut options = fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    options.open(path)
}

/// A fresh SFTP channel, which keeps its session alive for as long as it lives,
/// and that session, for its call limits.
pub(super) fn open_sftp(connection_id: &str) -> Result<(Session, Sftp), String> {
    let (data, conn) = find_connection(connection_id)?;
    refuse_forward(&conn, "Browsing files")?;
    let ssh = connect_session(&data, &conn, "Editing files")?;
    let sftp = open_channel(&ssh.session, CALL_TIMEOUT_MS)?;
    Ok((ssh.session, sftp))
}

/// Hashes what passes through a reader.
struct HashingReader<'a> {
    inner: &'a mut dyn Read,
    hasher: Sha256,
}

impl Read for HashingReader<'_> {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        let n = self.inner.read(buf)?;
        self.hasher.update(&buf[..n]);
        Ok(n)
    }
}

fn digest_of(source: &mut dyn Read) -> Result<Digest256, Stop> {
    let mut hashing = HashingReader {
        inner: source,
        hasher: Sha256::new(),
    };
    copy_stream(&mut hashing, &mut io::sink(), &mut |_| Ok(()))?;
    Ok(hashing.hasher.finalize().into())
}

fn local_digest(path: &Path) -> Result<Digest256, String> {
    let mut file = fs::File::open(path).map_err(|e| format!("Could not read the copy: {}", e))?;
    digest_of(&mut file).map_err(Stop::into_message)
}

/// The local name of the copy. Named as picked: a link's target name, `x.exe`
/// say, would choose the program that opens it. Never the lock file's name, in
/// any case: macOS and Windows folders do not tell `.SSIX-EDIT-LOCK` apart.
fn copy_name(remote_path: &str) -> String {
    remote_name(remote_path)
        .filter(|name| safe_local_name(name) && !name.eq_ignore_ascii_case(LOCK_NAME))
        .unwrap_or("file")
        .to_string()
}

/// Copy `remote_path` to a private folder: over the pane's session `session_id`
/// when it is still there, which saves a login, otherwise over a new one.
#[tauri::command]
pub async fn sftp_edit_open(
    connection_id: String,
    remote_path: String,
    session_id: Option<String>,
) -> Result<EditSession, CommandError> {
    blocking(move || {
        session_id
            .and_then(|id| edit_open_over(&id, &connection_id, &remote_path))
            .unwrap_or_else(|| edit_open(&connection_id, &remote_path))
    })
    .await
}

/// `edit_open` over a browsing session, whose pane waits for it. None when that
/// session is gone, or is not `connection_id`'s: the caller logs in instead.
pub(super) fn edit_open_over(
    session_id: &str,
    connection_id: &str,
    remote_path: &str,
) -> Option<Result<EditSession, String>> {
    let (connection_id, remote_path) = (connection_id.to_string(), remote_path.to_string());
    let opened = with_browser(session_id, move |browser| {
        if browser.connection_id != connection_id {
            return Ok(None);
        }
        let opened = check_remote_path(&remote_path)
            .and_then(|()| copy_for_edit(&browser.sftp, &connection_id, &remote_path));
        // A read cut short can leave its reply for the pane's next call: it takes a new channel.
        if opened.is_err() {
            browser.stale_reply.set(true);
        }
        opened.map(Some)
    });
    match opened {
        Ok(opened) => opened.map(Ok),
        Err(e) if e.starts_with(SESSION_LOST) => None,
        Err(e) => Some(Err(e)),
    }
}

pub(super) fn edit_open(connection_id: &str, remote_path: &str) -> Result<EditSession, String> {
    check_remote_path(remote_path)?;
    let (_session, sftp) = open_sftp(connection_id)?;
    copy_for_edit(&sftp, connection_id, remote_path)
}

fn copy_for_edit(
    sftp: &Sftp,
    connection_id: &str,
    remote_path: &str,
) -> Result<EditSession, String> {
    // Through a symlink the real file is what gets replaced on save.
    let real = sftp
        .realpath(Path::new(remote_path))
        .map_err(|e| call_error("Could not read", remote_path, &e))
        .and_then(path_string)?;
    let stat = sftp
        .stat(Path::new(&real))
        .map_err(|e| call_error("Could not read", &real, &e))?;
    if !stat.is_file() {
        return Err(format!("{} is not a file", remote_path));
    }
    if stat.size.unwrap_or(0) > MAX_BYTES {
        return Err(too_large(remote_path));
    }

    let name = copy_name(remote_path);
    let edit_id = uuid::Uuid::new_v4().to_string();
    let folder = edit_root().join(&edit_id);
    let copy = folder.join(&name);
    let temp_path = copy
        .to_str()
        .ok_or_else(|| "The data folder's path is not valid UTF-8".to_string())?
        .to_string();

    make_private_dir(&edit_root())?;
    make_private_dir(&folder)?;
    let held = hold(&folder).inspect_err(|_| {
        let _ = fs::remove_dir_all(&folder);
    })?;
    let (digest, written) = match fetch_copy(sftp, &real, &copy) {
        Ok(fetched) => fetched,
        Err(e) => {
            // Windows may refuse to remove a folder holding an open file.
            drop(held);
            let _ = fs::remove_dir_all(&folder);
            return Err(e);
        }
    };
    EDITS.insert(
        edit_id.clone(),
        EditRecord {
            connection_id: connection_id.to_string(),
            remote_path: real.clone(),
            folder,
            copy,
            remote_stat: stat,
            remote_digest: digest,
            seen: None,
            copy_differs: false,
            placing: Arc::default(),
            _held: Arc::new(held),
        },
    );
    Ok(EditSession {
        edit_id,
        name,
        remote_path: real,
        temp_path,
        size: written,
    })
}

fn too_large(remote_path: &str) -> String {
    format!(
        "{} is too large to edit in place (the limit is {} MiB). Download it instead.",
        remote_path,
        MAX_BYTES / (1024 * 1024)
    )
}

fn fetch_copy(sftp: &Sftp, remote_path: &str, copy: &Path) -> Result<(Digest256, u64), String> {
    let mut remote = sftp
        .open(Path::new(remote_path))
        .map_err(|e| call_error("Could not read", remote_path, &e))?;
    fill_copy(&mut remote, copy, MAX_BYTES, &|| too_large(remote_path))
}

/// Write `source` to a new private `copy`, up to `limit` bytes. A server may
/// report no size or a wrong one, so the limit holds as the bytes arrive, and
/// a copy that stops short does not stay.
fn fill_copy(
    source: &mut dyn Read,
    copy: &Path,
    limit: u64,
    over_limit: &dyn Fn() -> String,
) -> Result<(Digest256, u64), String> {
    let mut file =
        create_private_file(copy).map_err(|e| format!("Could not create the copy: {}", e))?;
    let mut hashing = HashingReader {
        inner: source,
        hasher: Sha256::new(),
    };
    let mut written = 0u64;
    let filled = copy_stream(&mut hashing, &mut file, &mut |n| {
        written += n as u64;
        if written > limit {
            return Err(Stop::Failed(over_limit()));
        }
        Ok(())
    })
    .map_err(Stop::into_message)
    .and_then(|()| {
        file.flush()
            .map_err(|e| format!("Could not write the copy: {}", e))
    });
    drop(file);
    if let Err(error) = filled {
        let _ = fs::remove_file(copy);
        return Err(error);
    }
    Ok((hashing.hasher.finalize().into(), written))
}

/// Whether the copy differs from what the server held. Polled by the panel.
#[tauri::command]
pub async fn sftp_edit_status(edit_id: String) -> Result<EditStatus, CommandError> {
    blocking(move || edit_status(&edit_id)).await
}

/// A copy's size and modification time: what changes when anything writes it.
type CopyStamp = (u64, Option<SystemTime>);

fn copy_stamp(copy: &Path) -> Option<CopyStamp> {
    fs::metadata(copy)
        .ok()
        .map(|meta| (meta.len(), meta.modified().ok()))
}

pub(super) fn edit_status(edit_id: &str) -> Result<EditStatus, String> {
    let rec = record(edit_id)?;
    let Some(stamp) = copy_stamp(&rec.copy) else {
        return Ok(EditStatus {
            modified: false,
            missing: true,
        });
    };
    if rec.seen == Some(stamp) {
        return Ok(EditStatus {
            modified: rec.copy_differs,
            missing: false,
        });
    }
    let differs = local_digest(&rec.copy)? != rec.remote_digest;
    if let Some(mut entry) = EDITS.get_mut(edit_id) {
        // A save that landed meanwhile made this verdict stale.
        if entry.remote_digest == rec.remote_digest {
            entry.seen = Some(stamp);
            entry.copy_differs = differs;
        }
    }
    Ok(EditStatus {
        modified: differs,
        missing: false,
    })
}

/// Open the copy in the system's text editor. Never a program that would
/// run it: a server chooses this file's name and contents.
#[tauri::command]
pub async fn sftp_edit_launch(edit_id: String) -> Result<(), CommandError> {
    blocking(move || {
        let rec = record(&edit_id)?;
        launch_editor(editor_commands(&rec.copy), &rec.copy)
    })
    .await
}

/// The editors to try, in order.
fn editor_commands(path: &Path) -> Vec<Command> {
    #[cfg(target_os = "macos")]
    {
        // `-t`: the default text editor, whatever the file's type.
        let mut command = Command::new("open");
        command.arg("-t").arg(path);
        vec![command]
    }
    #[cfg(target_os = "windows")]
    {
        let mut command = Command::new("notepad.exe");
        command.arg(path);
        vec![command]
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        let var = |name| std::env::var(name).ok();
        linux_editors(var("VISUAL"), var("EDITOR"), path)
    }
}

/// Opens `$1` in the desktop's editor for plain text, whatever the file's type:
/// what `open -t` does on macOS. Never plain `xdg-open`, which picks the
/// program by type and so hands a `.jar` to Java or a `.bat` to Wine, and those
/// run a file without its executable bit. The editor is named by `xdg-mime` and
/// started by `gtk-launch`, or by `gio launch` on its desktop file. Where it
/// cannot be named or started, the desktop chooses only where its choice is a
/// text editor: for a file it takes for plain text, or one of a type it opens
/// with that same editor.
#[cfg_attr(any(target_os = "macos", target_os = "windows"), allow(dead_code))]
const DESKTOP_TEXT_EDITOR: &str = r#"
app=$(xdg-mime query default text/plain 2>/dev/null)
if [ -n "$app" ]; then
  if command -v gtk-launch >/dev/null 2>&1; then
    gtk-launch "$app" "$1" && exit 0
  fi
  if command -v gio >/dev/null 2>&1; then
    old_ifs=$IFS
    IFS=:
    for dir in ${XDG_DATA_HOME:-$HOME/.local/share} ${XDG_DATA_DIRS:-/usr/local/share:/usr/share}; do
      if [ -f "$dir/applications/$app" ]; then
        IFS=$old_ifs
        gio launch "$dir/applications/$app" "$1" && exit 0
      fi
    done
    IFS=$old_ifs
  fi
fi
type=$(xdg-mime query filetype "$1" 2>/dev/null)
[ "$type" = text/plain ] && exec xdg-open "$1"
[ -n "$app" ] && [ "$(xdg-mime query default "$type" 2>/dev/null)" = "$app" ] && exec xdg-open "$1"
exit 1
"#;

/// The editor the user set, `$VISUAL` then `$EDITOR`, run through `sh` as git
/// does so a value with arguments works. With no terminal and no `TERM`, one
/// that needs a terminal fails (vim after 2 s) and the next is tried. Last the
/// desktop's text editor (`DESKTOP_TEXT_EDITOR`).
#[cfg_attr(any(target_os = "macos", target_os = "windows"), allow(dead_code))]
fn linux_editors(visual: Option<String>, editor: Option<String>, path: &Path) -> Vec<Command> {
    let through_sh = |script: String| {
        let mut command = Command::new("sh");
        command.arg("-c").arg(script).arg("sh").arg(path);
        command
    };
    let mut commands: Vec<Command> = [visual, editor]
        .into_iter()
        .flatten()
        .filter(|value| !value.trim().is_empty())
        .map(|value| {
            let mut command = through_sh(format!("{} \"$@\"", value));
            command.env_remove("TERM");
            command
        })
        .collect();
    commands.push(through_sh(DESKTOP_TEXT_EDITOR.to_string()));
    commands
}

/// Start the first of `commands` that works.
fn launch_editor(commands: Vec<Command>, copy: &Path) -> Result<(), String> {
    let mut why = "no editor to try".to_string();
    for command in commands {
        match launch_one(command) {
            Ok(()) => return Ok(()),
            Err(e) => why = e,
        }
    }
    Err(format!(
        "Could not open an editor ({}). Open the copy yourself: {}",
        why,
        copy.display()
    ))
}

fn launch_one(mut command: Command) -> Result<(), String> {
    let mut child = command
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|e| e.to_string())?;
    let deadline = Instant::now() + LAUNCH_WAIT;
    while Instant::now() < deadline {
        match child.try_wait() {
            Ok(Some(status)) if status.success() => return Ok(()),
            Ok(Some(status)) => return Err(status.to_string()),
            Ok(None) => thread::sleep(Duration::from_millis(50)),
            Err(e) => return Err(e.to_string()),
        }
    }
    // Still running, so it is the editor itself. Something must reap it.
    thread::spawn(move || {
        let _ = child.wait();
    });
    Ok(())
}

/// Upload the copy. Without `force`, a server file that is no longer the
/// one downloaded comes back as `RemoteChanged` and stays as it is.
#[tauri::command]
pub async fn sftp_edit_save(
    edit_id: String,
    force: bool,
    session_id: Option<String>,
) -> Result<EditSaveOutcome, CommandError> {
    blocking(move || edit_save(&edit_id, force, session_id.as_deref())).await
}

fn changed_outcome(current: Option<&FileStat>) -> EditSaveOutcome {
    EditSaveOutcome::RemoteChanged {
        deleted: current.is_none(),
        size: current.and_then(|stat| stat.size),
        modified: current.and_then(|stat| stat.mtime),
    }
}

/// Size and time say a file changed; the hash says it did not when both
/// happen to match, since SFTP times only have one-second resolution.
fn remote_differs(sftp: &Sftp, rec: &EditRecord, current: &FileStat) -> Result<bool, String> {
    if !same_stamp(current, &rec.remote_stat) {
        return Ok(true);
    }
    let mut remote = sftp
        .open(Path::new(&rec.remote_path))
        .map_err(|e| call_error("Could not read", &rec.remote_path, &e))?;
    let digest = digest_of(&mut remote).map_err(Stop::into_message)?;
    Ok(digest != rec.remote_digest)
}

const COPY_CHANGED: &str = "The copy changed while it was uploading. Upload again.";

/// Over the session of the pane `pane` when it is free and the copy is small,
/// which saves a login, otherwise over a new one.
pub(super) fn edit_save(
    edit_id: &str,
    force: bool,
    pane: Option<&str>,
) -> Result<EditSaveOutcome, String> {
    let rec = record(edit_id)?;
    let small = fs::metadata(&rec.copy).is_ok_and(|meta| meta.len() <= PANE_COPY_BYTES);
    if let Some(pane) = pane.filter(|_| small) {
        let (edit_id, rec) = (edit_id.to_string(), rec.clone());
        let connection_id = rec.connection_id.clone();
        let saved = with_idle_browser(pane, &connection_id, move |browser| {
            let answers = &mut browser.answers.borrow_mut();
            let saved = save_over(
                &browser.session,
                &browser.sftp,
                answers,
                &edit_id,
                &rec,
                force,
            );
            // What was cut short can leave its reply for the pane's next call.
            if saved.is_err() {
                browser.stale_reply.set(true);
            }
            saved
        });
        if let Some(saved) = saved {
            return saved;
        }
    }
    let (session, sftp) = open_sftp(&rec.connection_id)?;
    save_over(
        &session,
        &sftp,
        &mut SyncAnswers::new(),
        edit_id,
        &rec,
        force,
    )
}

fn save_over(
    session: &Session,
    sftp: &Sftp,
    answers: &mut SyncAnswers,
    edit_id: &str,
    rec: &EditRecord,
    force: bool,
) -> Result<EditSaveOutcome, String> {
    let read_stat = |sftp: &Sftp| {
        missing_or(sftp.stat(Path::new(&rec.remote_path)))
            .map_err(|e| call_error("Could not read", &rec.remote_path, &e))
    };

    let current = read_stat(sftp)?;
    if !force {
        let changed = match &current {
            Some(stat) => remote_differs(sftp, rec, stat)?,
            None => true,
        };
        if changed {
            return Ok(changed_outcome(current.as_ref()));
        }
    }

    let target = RemoteTarget {
        path: rec.remote_path.clone(),
        // A file deleted meanwhile comes back with the mode it had.
        existing: current.clone().or_else(|| Some(rec.remote_stat.clone())),
    };
    let before = copy_stamp(&rec.copy);
    let mut file =
        fs::File::open(&rec.copy).map_err(|e| format!("Could not read the copy: {}", e))?;
    let mut hashing = HashingReader {
        inner: &mut file,
        hasher: Sha256::new(),
    };
    let staged = stage_upload(
        session,
        sftp,
        &mut hashing,
        &target,
        answers,
        None,
        &mut |_| Ok(()),
        None,
    )
    .map_err(Stop::into_message)?;
    let digest: Digest256 = hashing.hasher.finalize().into();
    // An editor saving meanwhile would have sent part old, part new.
    if copy_stamp(&rec.copy) != before {
        discard_upload(sftp, &staged);
        return Err(COPY_CHANGED.to_string());
    }

    // The upload took a while; look once more just before replacing. A
    // change after this instant is the one window SFTP leaves open.
    if !force {
        let latest = read_stat(sftp)?;
        let unchanged = match (&latest, &current) {
            (Some(latest), Some(current)) => same_stamp(latest, current),
            _ => false,
        };
        if !unchanged {
            discard_upload(sftp, &staged);
            return Ok(changed_outcome(latest.as_ref()));
        }
    }
    #[cfg(test)]
    if let Some(hook) = BEFORE_COMMIT.lock().unwrap().take() {
        hook();
    }
    // Discard may have closed the edit while it uploaded.
    let _placing = rec.placing.lock().unwrap_or_else(|e| e.into_inner());
    if !EDITS.contains_key(edit_id) {
        discard_upload(sftp, &staged);
        return Err("The edit was closed, so nothing was uploaded".to_string());
    }
    commit_upload(session, sftp, &staged, &target).map_err(Stop::into_message)?;

    let saved = sftp
        .stat(Path::new(&rec.remote_path))
        .map_err(|e| call_error("Could not read", &rec.remote_path, &e))?;
    let size = saved.size.unwrap_or(0);
    if let Some(mut entry) = EDITS.get_mut(edit_id) {
        entry.remote_stat = saved;
        entry.remote_digest = digest;
        entry.seen = None;
    }
    log_local(
        "info",
        "sftp",
        format!("Saved {} bytes to {}", size, rec.remote_path),
    );
    Ok(EditSaveOutcome::Saved { size })
}

/// What the panel's text box takes: past that, the user's own editor.
const TEXT_LIMIT: usize = 1024 * 1024;

fn too_long_for_panel() -> String {
    format!(
        "It is larger than {} MiB, too long for this panel: open it in your editor.",
        TEXT_LIMIT / (1024 * 1024)
    )
}

const NOT_TEXT: &str = "It is not plain text (UTF-8): open it in your editor.";

/// The copy's text, for the panel's text box.
#[tauri::command]
pub async fn sftp_edit_read(edit_id: String) -> Result<String, CommandError> {
    blocking(move || edit_read(&edit_id)).await
}

pub(super) fn edit_read(edit_id: &str) -> Result<String, String> {
    let rec = record(edit_id)?;
    let bytes = fs::read(&rec.copy).map_err(|e| format!("Could not read the copy: {}", e))?;
    if bytes.len() > TEXT_LIMIT {
        return Err(too_long_for_panel());
    }
    // A NUL is valid UTF-8, and a sure sign of a binary file.
    if bytes.contains(&0) {
        return Err(NOT_TEXT.to_string());
    }
    String::from_utf8(bytes).map_err(|_| NOT_TEXT.to_string())
}

/// Put the panel's text in the copy, whole: written beside it, then renamed over it.
#[tauri::command]
pub async fn sftp_edit_write(edit_id: String, text: String) -> Result<(), CommandError> {
    blocking(move || edit_write(&edit_id, &text)).await
}

pub(super) fn edit_write(edit_id: &str, text: &str) -> Result<(), String> {
    if text.len() > TEXT_LIMIT {
        return Err(too_long_for_panel());
    }
    let rec = record(edit_id)?;
    // A new random name, created only if free: never the copy's nor the lock's.
    let fresh = rec
        .folder
        .join(format!(".ssix-edit-{}", uuid::Uuid::new_v4()));
    let written = create_private_file(&fresh)
        .and_then(|mut file| {
            file.write_all(text.as_bytes())?;
            file.sync_all()
        })
        .and_then(|()| fs::rename(&fresh, &rec.copy));
    if let Err(e) = written {
        let _ = fs::remove_file(&fresh);
        return Err(format!("Could not write the copy: {}", e));
    }
    // Written within the clock's resolution, the copy keeps its stamp: hash it again.
    if let Some(mut entry) = EDITS.get_mut(edit_id) {
        entry.seen = None;
    }
    Ok(())
}

/// End an edit and remove its copy.
#[tauri::command]
pub async fn sftp_edit_close(edit_id: String) -> Result<(), CommandError> {
    blocking(move || edit_close(&edit_id)).await
}

pub(super) fn edit_close(edit_id: &str) -> Result<(), String> {
    let Ok(rec) = record(edit_id) else {
        return Ok(());
    };
    let placing = rec.placing.lock().unwrap_or_else(|e| e.into_inner());
    let removed = EDITS.remove(edit_id);
    drop(placing);
    // The lock goes first: Windows may refuse to remove an open file.
    let folder = rec.folder.clone();
    drop((removed, rec));
    remove_folder(&folder)
}

fn remove_folder(folder: &Path) -> Result<(), String> {
    match fs::remove_dir_all(folder) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(format!(
            "Could not remove the temporary copy in {}: {}",
            folder.display(),
            e
        )),
    }
}

/// Remove every copy this process has open: the app is quitting.
pub fn remove_open_copies() {
    let folders: Vec<PathBuf> = EDITS
        .iter()
        .map(|entry| entry.value().folder.clone())
        .collect();
    EDITS.clear();
    for folder in folders {
        if let Err(e) = remove_folder(&folder) {
            log_local("warn", "sftp", e);
        }
    }
}

/// Remove copies a crash left behind. Run at startup.
pub fn purge_stale_copies() {
    purge_older_than(STALE_AFTER);
}

fn purge_older_than(age: Duration) {
    let Ok(entries) = fs::read_dir(edit_root()) else {
        return;
    };
    let now = SystemTime::now();
    for entry in entries.flatten() {
        let stale = last_touched(&entry.path())
            .and_then(|modified| now.duration_since(modified).ok())
            .is_some_and(|elapsed| elapsed >= age)
            && !held_elsewhere(&entry.path());
        if stale {
            if let Err(e) = remove_folder(&entry.path()) {
                log_local("warn", "sftp", e);
            }
        }
    }
}

/// When an edit's folder or the copy in it last changed. An editor that
/// saves in place changes the copy only, never the folder.
fn last_touched(folder: &Path) -> Option<SystemTime> {
    let modified = |path: &Path| fs::metadata(path).and_then(|meta| meta.modified()).ok();
    let inside = fs::read_dir(folder).ok()?.flatten();
    inside
        .filter_map(|entry| modified(&entry.path()))
        .chain(modified(folder))
        .max()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::storage::test_support::with_isolated_data_dir;

    fn open_record(contents: &str) -> String {
        let edit_id = uuid::Uuid::new_v4().to_string();
        let folder = edit_root().join(&edit_id);
        make_private_dir(&edit_root()).unwrap();
        make_private_dir(&folder).unwrap();
        let held = Arc::new(hold(&folder).unwrap());
        let copy = folder.join("f.txt");
        let mut file = create_private_file(&copy).unwrap();
        file.write_all(contents.as_bytes()).unwrap();
        let digest = local_digest(&copy).unwrap();
        EDITS.insert(
            edit_id.clone(),
            EditRecord {
                connection_id: "c".to_string(),
                remote_path: "/r/f.txt".to_string(),
                folder,
                copy,
                remote_stat: FileStat {
                    size: Some(contents.len() as u64),
                    uid: None,
                    gid: None,
                    perm: None,
                    atime: None,
                    mtime: Some(1),
                },
                remote_digest: digest,
                seen: None,
                copy_differs: false,
                placing: Arc::default(),
                _held: held,
            },
        );
        edit_id
    }

    /// Rewrites the file it reads after the first chunk, as an editor saving
    /// during an upload would.
    struct SavedMidway<'a> {
        file: fs::File,
        path: &'a Path,
        reads: usize,
    }

    impl Read for SavedMidway<'_> {
        fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
            self.reads += 1;
            if self.reads == 2 {
                fs::write(self.path, "saved in the editor meanwhile\n")?;
            }
            let chunk = buf.len().min(4);
            self.file.read(&mut buf[..chunk])
        }
    }

    #[test]
    fn a_copy_saved_during_its_upload_changes_its_stamp() {
        with_isolated_data_dir(|| {
            let id = open_record("old contents\n");
            let copy = record(&id).unwrap().copy;
            let before = copy_stamp(&copy);
            let mut reader = SavedMidway {
                file: fs::File::open(&copy).unwrap(),
                path: &copy,
                reads: 0,
            };
            std::io::copy(&mut reader, &mut std::io::sink()).unwrap();
            assert_ne!(copy_stamp(&copy), before);
            edit_close(&id).unwrap();
        });
    }

    #[test]
    fn the_panel_reads_text_and_refuses_what_is_not() {
        with_isolated_data_dir(|| {
            let id = open_record("line one\r\nline two\n");
            assert_eq!(edit_read(&id).unwrap(), "line one\r\nline two\n");
            let copy = record(&id).unwrap().copy;
            for bytes in [b"a\0b".to_vec(), vec![0xff, 0xfe, b'a']] {
                fs::write(&copy, bytes).unwrap();
                assert!(edit_read(&id).unwrap_err().contains("not plain text"));
            }
            fs::write(&copy, "x".repeat(TEXT_LIMIT + 1)).unwrap();
            assert!(edit_read(&id).unwrap_err().contains("too long"));
            fs::write(&copy, "x".repeat(TEXT_LIMIT)).unwrap();
            assert_eq!(edit_read(&id).unwrap().len(), TEXT_LIMIT);
            edit_close(&id).unwrap();
        });
    }

    #[test]
    fn the_panel_writes_the_whole_copy_privately_and_status_sees_it() {
        with_isolated_data_dir(|| {
            let id = open_record("one\n");
            // A poll first, so the copy's stamp is remembered.
            assert!(!edit_status(&id).unwrap().modified);
            // Same size: only the hash can tell.
            edit_write(&id, "two\n").unwrap();
            let rec = record(&id).unwrap();
            assert_eq!(fs::read_to_string(&rec.copy).unwrap(), "two\n");
            assert!(edit_status(&id).unwrap().modified);
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                assert_eq!(
                    fs::metadata(&rec.copy).unwrap().permissions().mode() & 0o777,
                    0o600
                );
            }
            // Nothing left beside it but the lock.
            let mut names: Vec<_> = fs::read_dir(&rec.folder)
                .unwrap()
                .map(|e| e.unwrap().file_name().into_string().unwrap())
                .collect();
            names.sort();
            assert_eq!(names, vec![LOCK_NAME.to_string(), "f.txt".to_string()]);

            assert!(edit_write(&id, &"x".repeat(TEXT_LIMIT + 1))
                .unwrap_err()
                .contains("too long"));
            assert_eq!(fs::read_to_string(&rec.copy).unwrap(), "two\n");
            edit_close(&id).unwrap();
            assert!(
                edit_write(&id, "late\n").is_err(),
                "a closed edit takes nothing"
            );
        });
    }

    #[test]
    fn status_notices_a_changed_copy_and_a_restored_one() {
        with_isolated_data_dir(|| {
            let id = open_record("one\n");
            let clean = EditStatus {
                modified: false,
                missing: false,
            };
            assert_eq!(edit_status(&id).unwrap(), clean);

            let copy = record(&id).unwrap().copy;
            fs::write(&copy, "two, longer\n").unwrap();
            assert!(edit_status(&id).unwrap().modified);
            fs::write(&copy, "one\n").unwrap();
            assert_eq!(edit_status(&id).unwrap(), clean, "same bytes, no change");

            fs::remove_file(&copy).unwrap();
            assert!(edit_status(&id).unwrap().missing);
            edit_close(&id).unwrap();
        });
    }

    /// A save that commits while a poll hashes the copy: the poll's verdict,
    /// worked out against the old digest, must not stay.
    #[cfg(unix)]
    #[test]
    fn a_poll_that_raced_a_save_keeps_nothing() {
        with_isolated_data_dir(|| {
            let id = open_record("old\n");
            let copy = record(&id).unwrap().copy;
            fs::remove_file(&copy).unwrap();
            // A pipe for a copy, so the poll waits while the save lands.
            assert!(Command::new("mkfifo")
                .arg(&copy)
                .status()
                .unwrap()
                .success());
            let poll = {
                let id = id.clone();
                thread::spawn(move || edit_status(&id))
            };
            let mut writer = fs::OpenOptions::new().write(true).open(&copy).unwrap();
            if let Some(mut entry) = EDITS.get_mut(&id) {
                entry.remote_digest = Sha256::digest(b"new\n").into();
                entry.seen = None;
            }
            writer.write_all(b"new\n").unwrap();
            drop(writer);
            poll.join().unwrap().unwrap();
            assert_eq!(record(&id).unwrap().seen, None, "the stale verdict stayed");
            edit_close(&id).unwrap();
        });
    }

    #[test]
    fn an_editor_replacing_the_file_by_rename_counts_as_a_change() {
        with_isolated_data_dir(|| {
            let id = open_record("one\n");
            let rec = record(&id).unwrap();
            let replacement = rec.folder.join(".f.txt.swp");
            fs::write(&replacement, "saved by rename\n").unwrap();
            fs::rename(&replacement, &rec.copy).unwrap();
            assert!(edit_status(&id).unwrap().modified);
            edit_close(&id).unwrap();
        });
    }

    #[cfg(unix)]
    #[test]
    fn copies_are_private() {
        use std::os::unix::fs::PermissionsExt;
        with_isolated_data_dir(|| {
            // A loose folder from elsewhere gets tightened.
            fs::create_dir_all(edit_root()).unwrap();
            fs::set_permissions(edit_root(), fs::Permissions::from_mode(0o755)).unwrap();

            let id = open_record("secret\n");
            let rec = record(&id).unwrap();
            let mode = |path: &Path| fs::metadata(path).unwrap().permissions().mode() & 0o777;
            assert_eq!(mode(&edit_root()), 0o700);
            assert_eq!(mode(&rec.folder), 0o700);
            assert_eq!(mode(&rec.copy), 0o600);
            edit_close(&id).unwrap();
        });
    }

    #[test]
    fn closing_removes_the_copy_and_is_safe_to_repeat() {
        with_isolated_data_dir(|| {
            let id = open_record("x");
            let folder = record(&id).unwrap().folder;
            assert!(folder.exists());
            edit_close(&id).unwrap();
            assert!(!folder.exists());
            edit_close(&id).unwrap();
            assert_eq!(edit_status(&id).unwrap_err(), "This edit is no longer open");
        });
    }

    #[test]
    fn quitting_removes_open_copies() {
        with_isolated_data_dir(|| {
            let id = open_record("x");
            let folder = record(&id).unwrap().folder;
            remove_open_copies();
            assert!(!folder.exists());
            assert!(record(&id).is_err());
        });
    }

    #[cfg(unix)]
    #[test]
    fn a_copy_saved_in_place_keeps_an_old_folder_from_the_purge() {
        with_isolated_data_dir(|| {
            let id = open_record("edited");
            let folder = record(&id).unwrap().folder;
            let long_ago = SystemTime::now() - Duration::from_secs(3 * 24 * 3600);
            fs::File::open(&folder)
                .unwrap()
                .set_modified(long_ago)
                .unwrap();
            purge_stale_copies();
            assert!(folder.exists(), "the copy inside was written just now");
            EDITS.remove(&id);
        });
    }

    #[test]
    fn startup_removes_only_stale_leftovers() {
        with_isolated_data_dir(|| {
            let id = open_record("in use");
            let folder = record(&id).unwrap().folder;
            purge_stale_copies();
            assert!(folder.exists(), "a young copy is not a leftover");

            // Old, but open in another instance: its lock is held.
            thread::sleep(Duration::from_millis(20));
            purge_older_than(Duration::from_millis(1));
            assert!(folder.exists(), "an open edit is not a leftover");

            // That instance crashed: nothing holds the lock any more.
            EDITS.remove(&id);
            // A process another test starts can hold a copy of the lock for a moment.
            for _ in 0..100 {
                purge_older_than(Duration::from_millis(1));
                if !folder.exists() {
                    break;
                }
                thread::sleep(Duration::from_millis(50));
            }
            assert!(!folder.exists());

            // Left by a version without locks.
            let old = edit_root().join("old");
            make_private_dir(&old).unwrap();
            fs::write(old.join("f.txt"), "x").unwrap();
            thread::sleep(Duration::from_millis(20));
            purge_older_than(Duration::from_millis(1));
            assert!(!old.exists());
        });
    }

    #[test]
    fn a_missing_editor_says_where_the_copy_is() {
        let copy = Path::new("/tmp/copy.txt");
        let err = launch_editor(vec![Command::new("/no/such/editor")], copy).unwrap_err();
        assert!(err.contains("/tmp/copy.txt"), "{}", err);
    }

    #[cfg(unix)]
    #[test]
    fn an_editor_launcher_that_fails_is_reported() {
        let copy = Path::new("/tmp/copy.txt");
        let err = launch_editor(vec![Command::new("false")], copy).unwrap_err();
        assert!(err.contains("Could not open an editor"), "{}", err);
        assert!(launch_editor(vec![Command::new("true")], copy).is_ok());
    }

    /// On Linux the copy opens as text, in the editor the user set or else the
    /// desktop's, never by its type: that could start a browser for `.html`,
    /// Java for `.jar` or Wine for `.bat`, and the last two run the file.
    #[test]
    fn linux_tries_visual_then_editor_then_the_desktops_text_editor() {
        let path = Path::new("/c/page.html");
        let lines = |commands: Vec<Command>| -> Vec<String> {
            commands
                .iter()
                .map(|c| {
                    let args: Vec<_> = c.get_args().map(|a| a.to_string_lossy()).collect();
                    format!("{} {}", c.get_program().to_string_lossy(), args.join(" | "))
                })
                .collect()
        };
        let both = linux_editors(Some("code --wait".into()), Some("vim".into()), path);
        assert_eq!(
            lines(both),
            [
                "sh -c | code --wait \"$@\" | sh | /c/page.html",
                "sh -c | vim \"$@\" | sh | /c/page.html",
                &format!("sh -c | {DESKTOP_TEXT_EDITOR} | sh | /c/page.html"),
            ]
        );
        let unset = linux_editors(None, Some(" ".into()), path);
        assert_eq!(
            lines(unset),
            [format!("sh -c | {DESKTOP_TEXT_EDITOR} | sh | /c/page.html")]
        );
        // The desktop picks the program only for what it takes for plain text,
        // or opens with the text editor.
        let by_type: Vec<_> = DESKTOP_TEXT_EDITOR
            .lines()
            .filter(|line| line.contains("xdg-open"))
            .collect();
        assert_eq!(
            by_type,
            [
                r#"[ "$type" = text/plain ] && exec xdg-open "$1""#,
                r#"[ -n "$app" ] && [ "$(xdg-mime query default "$type" 2>/dev/null)" = "$app" ] && exec xdg-open "$1""#,
            ]
        );
        // Without TERM, a terminal editor such as nano gives up at once.
        let set = linux_editors(Some("nano".into()), None, path);
        assert!(set[0]
            .get_envs()
            .any(|(name, value)| name == "TERM" && value.is_none()));
    }

    /// Vim with no terminal waits 2 s after its warning, then fails: that
    /// is not an editor running, so the next is tried.
    #[cfg(unix)]
    #[test]
    fn an_editor_that_gives_up_after_vims_pause_gives_way() {
        let marker = std::env::temp_dir().join(format!("ssix-editor-{}", uuid::Uuid::new_v4()));
        let commands = linux_editors(
            Some("sh -c 'sleep 2.2; exit 1'".into()),
            Some("touch".into()),
            &marker,
        );
        assert!(launch_editor(commands, &marker).is_ok());
        assert!(marker.exists(), "the next editor never ran");
        fs::remove_file(&marker).unwrap();
    }

    /// An editor that cannot start, a terminal one with no terminal say,
    /// gives way to the next.
    #[cfg(unix)]
    #[test]
    fn the_next_editor_is_tried_when_one_fails() {
        let commands = linux_editors(Some("false".into()), Some("true".into()), Path::new("/x"));
        assert!(launch_editor(commands, Path::new("/x")).is_ok());
    }

    #[test]
    fn hashing_reads_everything() {
        let mut data = io::Cursor::new(vec![9u8; 300_000]);
        let via_stream = digest_of(&mut data).unwrap();
        let direct: Digest256 = Sha256::digest(vec![9u8; 300_000]).into();
        assert_eq!(via_stream, direct);
    }

    #[test]
    fn a_copy_over_the_limit_stops_and_is_removed() {
        with_isolated_data_dir(|| {
            make_private_dir(&edit_root()).unwrap();
            let copy = edit_root().join("over");
            // Bigger than one chunk, and than the limit: nothing said so first.
            let mut source = io::Cursor::new(vec![1u8; 300_000]);
            let err = fill_copy(&mut source, &copy, 1024, &|| "too large".to_string()).unwrap_err();
            assert_eq!(err, "too large");
            assert!(!copy.exists(), "the partial copy must go");
            assert!(
                source.position() < 300_000,
                "the copy must stop, not read to the end"
            );
        });
    }

    #[test]
    fn a_copy_of_exactly_the_limit_is_kept_whole() {
        with_isolated_data_dir(|| {
            make_private_dir(&edit_root()).unwrap();
            let copy = edit_root().join("exact");
            let mut source = io::Cursor::new(vec![2u8; 1024]);
            let (digest, written) =
                fill_copy(&mut source, &copy, 1024, &|| "too large".to_string()).unwrap();
            assert_eq!(written, 1024);
            assert_eq!(digest, local_digest(&copy).unwrap());
            assert_eq!(fs::read(&copy).unwrap(), vec![2u8; 1024]);
        });
    }

    #[test]
    fn a_copy_is_never_named_like_the_lock_file_in_any_case() {
        for lock in [".ssix-edit-lock", ".SSIX-EDIT-LOCK", ".Ssix-Edit-Lock"] {
            assert_eq!(copy_name(&format!("/srv/{lock}")), "file", "{lock}");
        }
        assert_eq!(copy_name("/srv/notes.txt"), "notes.txt");
        assert_eq!(copy_name("/srv/.ssix-edit-lock.txt"), ".ssix-edit-lock.txt");
    }

    #[test]
    fn a_failed_copy_is_removed() {
        with_isolated_data_dir(|| {
            make_private_dir(&edit_root()).unwrap();
            let copy = edit_root().join("broken");
            struct Broken;
            impl Read for Broken {
                fn read(&mut self, _: &mut [u8]) -> io::Result<usize> {
                    Err(io::Error::other("connection lost"))
                }
            }
            let err = fill_copy(&mut Broken, &copy, 1024, &String::new).unwrap_err();
            assert!(err.contains("connection lost"), "{}", err);
            assert!(!copy.exists());
        });
    }

    #[test]
    fn opening_refuses_relative_paths_before_connecting() {
        let err = edit_open("whatever", "relative/file").unwrap_err();
        assert!(err.contains("not a full path"), "{}", err);
    }
}
