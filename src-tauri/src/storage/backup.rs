//! Local backups of the SSIX data directory, in the manner of HelixNotes:
//! timestamped ZIP archives in `<data_dir>/backups`, published by an atomic
//! rename only once complete, pruned automatically, and restored only
//! after every file in the archive has been checked.
//!
//! An archive holds `manifest.json` (format, app version, reason and a
//! SHA-256 per file) plus `data.json`, `secrets.json` and `known_hosts` as
//! they were on disk: `secrets.json` is as sealed, or not, as it is in the
//! data directory (`docs/secrets.md`). Archives are written 0600 inside a
//! 0700 directory and never leave the machine.

use std::collections::{HashMap, HashSet};
use std::fs;
use std::io::{Cursor, Read, Write};
use std::path::{Path, PathBuf};
use std::thread;
use std::time::{Duration, UNIX_EPOCH};

use crate::logs::now_ms;

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
#[cfg(test)]
use ts_rs::TS;
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipArchive, ZipWriter};

/// Bumped when the archive layout changes; newer archives are refused.
const FORMAT: u32 = 1;
pub(crate) const PREFIX: &str = "ssix-backup-";
const MANIFEST: &str = "manifest.json";
/// The files a backup holds, in archive order. `data.json` is required.
pub(crate) const FILES: [&str; 3] = ["data.json", "secrets.json", "known_hosts"];
/// File names with their contents, in `FILES` order.
type Files = Vec<(String, Vec<u8>)>;

/// Largest file read back from an archive; the real files are far smaller,
/// so anything bigger is a damaged or hostile archive.
pub(crate) const MAX_FILE_BYTES: u64 = 64 * 1024 * 1024;
/// First automatic check after launch, then the interval between checks.
const SCHEDULER_START_DELAY: Duration = Duration::from_secs(60);
const SCHEDULER_PERIOD: Duration = Duration::from_secs(10 * 60);
/// How long an empty archive counts as a name another backup is still writing.
const CLAIM_FRESH: Duration = Duration::from_secs(60);

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
#[serde(rename_all = "snake_case")]
pub enum BackupReason {
    Manual,
    Automatic,
    /// Taken by a restore just before it replaces the live files.
    BeforeRestore,
    /// Taken by Forget saved passwords, which cannot be undone otherwise.
    BeforeForget,
    /// Taken before changes pulled by Git Sync are brought in.
    BeforeImport,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
struct ManifestFile {
    name: String,
    size: u64,
    sha256: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct Manifest {
    format: u32,
    app_version: String,
    /// Unix time in milliseconds.
    created_at: u64,
    reason: BackupReason,
    files: Vec<ManifestFile>,
}

/// One archive in the backups folder, as the Settings list shows it.
#[derive(Debug, Clone, Serialize)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
pub struct BackupInfo {
    /// File name, which is also the id passed to restore and delete.
    pub name: String,
    /// Unix time in milliseconds; the file's mtime when it has no manifest.
    #[cfg_attr(test, ts(type = "number"))]
    pub created_at: u64,
    #[cfg_attr(test, ts(type = "number"))]
    pub size: u64,
    #[cfg_attr(test, ts(optional = nullable))]
    pub reason: Option<BackupReason>,
    pub files: Vec<String>,
    /// Why the archive cannot be restored, when it cannot.
    #[cfg_attr(test, ts(optional = nullable))]
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
pub struct BackupList {
    pub dir: String,
    /// Newest first.
    pub backups: Vec<BackupInfo>,
}

pub fn backups_dir() -> PathBuf {
    crate::storage::data_dir().join("backups")
}

pub(crate) fn sha256_hex(bytes: &[u8]) -> String {
    Sha256::digest(bytes)
        .iter()
        .map(|b| format!("{:02x}", b))
        .collect()
}

/// `YYYYMMDD-HHMMSS-mmm` in UTC, so names sort in creation order.
pub(crate) fn timestamp(ms: u64) -> String {
    let secs = ms / 1000;
    let (h, m, s) = (secs / 3600 % 24, secs / 60 % 60, secs % 60);
    // Civil date from days since 1970-01-01 (Howard Hinnant's algorithm).
    let z = (secs / 86_400) as i64 + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = yoe + era * 400 + i64::from(month <= 2);
    format!(
        "{:04}{:02}{:02}-{:02}{:02}{:02}-{:03}",
        year,
        month,
        day,
        h,
        m,
        s,
        ms % 1000
    )
}

/// A name `list` produced: no path parts, so it cannot point outside the
/// backups folder.
fn check_name(name: &str) -> Result<(), String> {
    let plain = name
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '.');
    if plain && name.starts_with(PREFIX) && name.ends_with(".zip") && !name.contains("..") {
        Ok(())
    } else {
        Err(format!("{:?} is not an SSIX backup", name))
    }
}

/// Run `f` while every file a backup covers is locked, so the copy is
/// consistent and a restore never interleaves with a save. The order
/// (data, secrets, known_hosts) matches the order other code nests them.
fn with_files_locked<T>(f: impl FnOnce() -> T) -> T {
    crate::storage::with_data_file_locked(|| {
        crate::storage::keychain::with_secrets_file_locked(|| {
            crate::ssh::known_hosts::with_known_hosts_locked(f)
        })
    })
}

/// The files present in the data directory now. Call with the files locked.
fn read_live_files() -> Result<Files, String> {
    let dir = crate::storage::data_dir();
    let mut files = Vec::new();
    for name in FILES {
        let path = dir.join(name);
        match fs::read(&path) {
            Ok(bytes) => files.push((name.to_string(), bytes)),
            Err(e) if crate::storage::is_no_file(&path, &e) => {}
            Err(e) => return Err(format!("Could not read {}: {}", name, e)),
        }
    }
    Ok(files)
}

fn has_data(files: &[(String, Vec<u8>)]) -> bool {
    files.iter().any(|(name, _)| name == "data.json")
}

fn manifest_files(files: &[(String, Vec<u8>)]) -> Vec<ManifestFile> {
    files
        .iter()
        .map(|(name, bytes)| ManifestFile {
            name: name.clone(),
            size: bytes.len() as u64,
            sha256: sha256_hex(bytes),
        })
        .collect()
}

#[cfg(unix)]
pub(crate) fn ensure_private_dir(dir: &Path) -> Result<(), String> {
    use std::os::unix::fs::PermissionsExt;
    fs::create_dir_all(dir).map_err(|e| format!("Could not create {}: {}", dir.display(), e))?;
    fs::set_permissions(dir, fs::Permissions::from_mode(0o700))
        .map_err(|e| format!("Could not protect {}: {}", dir.display(), e))
}

#[cfg(not(unix))]
pub(crate) fn ensure_private_dir(dir: &Path) -> Result<(), String> {
    fs::create_dir_all(dir).map_err(|e| format!("Could not create {}: {}", dir.display(), e))
}

fn info_from(name: String, size: u64, manifest: &Manifest) -> BackupInfo {
    BackupInfo {
        name,
        created_at: manifest.created_at,
        size,
        reason: Some(manifest.reason),
        files: manifest.files.iter().map(|f| f.name.clone()).collect(),
        error: None,
    }
}

/// Zip `files` into `dir` under a fresh name. The archive is built in
/// memory and written with `atomic_write`, so a half-written backup is
/// never visible under its final name.
fn write_archive(
    dir: &Path,
    files: &[(String, Vec<u8>)],
    reason: BackupReason,
    created_at: u64,
) -> Result<BackupInfo, String> {
    ensure_private_dir(dir)?;
    let manifest = Manifest {
        format: FORMAT,
        app_version: env!("CARGO_PKG_VERSION").to_string(),
        created_at,
        reason,
        files: manifest_files(files),
    };
    let zip_err = |e: zip::result::ZipError| format!("Could not build the backup: {}", e);
    let io_err = |e: std::io::Error| format!("Could not build the backup: {}", e);
    let options = SimpleFileOptions::default()
        .compression_method(CompressionMethod::Deflated)
        .unix_permissions(0o600);
    let mut zip = ZipWriter::new(Cursor::new(Vec::new()));
    zip.start_file(MANIFEST, options).map_err(zip_err)?;
    let manifest_json = serde_json::to_vec_pretty(&manifest).map_err(|e| e.to_string())?;
    zip.write_all(&manifest_json).map_err(io_err)?;
    for (name, bytes) in files {
        zip.start_file(name.as_str(), options).map_err(zip_err)?;
        zip.write_all(bytes).map_err(io_err)?;
    }
    let bytes = zip.finish().map_err(zip_err)?.into_inner();

    let stamp = timestamp(created_at);
    let mut name = format!("{}{}.zip", PREFIX, stamp);
    let mut n = 2;
    // Claimed with `create_new`, not checked with `exists`: the rename below
    // replaces, so a backup in the same millisecond (another instance, or the
    // scheduler and the button) would otherwise overwrite this one.
    loop {
        match fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(dir.join(&name))
        {
            Ok(_) => break,
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {
                name = format!("{}{}-{}.zip", PREFIX, stamp, n);
                n += 1;
            }
            Err(e) => return Err(format!("Could not create {}: {}", name, e)),
        }
    }
    let path = dir.join(&name);
    if let Err(e) = crate::storage::atomic_write(&path, &bytes, Some(0o600)) {
        let _ = fs::remove_file(&path);
        return Err(e);
    }
    Ok(info_from(name, bytes.len() as u64, &manifest))
}

/// Read one archive entry, refusing anything implausibly large.
fn read_entry(zip: &mut ZipArchive<fs::File>, name: &str) -> Result<Vec<u8>, String> {
    let entry = zip
        .by_name(name)
        .map_err(|e| format!("{} is missing: {}", name, e))?;
    if entry.size() > MAX_FILE_BYTES {
        return Err(format!("{} is too large", name));
    }
    let mut bytes = Vec::new();
    entry
        .take(MAX_FILE_BYTES + 1)
        .read_to_end(&mut bytes)
        .map_err(|e| format!("{} is unreadable: {}", name, e))?;
    if bytes.len() as u64 > MAX_FILE_BYTES {
        return Err(format!("{} is too large", name));
    }
    Ok(bytes)
}

fn open_zip(path: &Path) -> Result<ZipArchive<fs::File>, String> {
    let file = fs::File::open(path).map_err(|e| format!("Could not open the backup: {}", e))?;
    ZipArchive::new(file).map_err(|e| format!("Not a readable ZIP archive: {}", e))
}

fn read_manifest(zip: &mut ZipArchive<fs::File>) -> Result<Manifest, String> {
    let manifest: Manifest = serde_json::from_slice(&read_entry(zip, MANIFEST)?)
        .map_err(|e| format!("The manifest is invalid: {}", e))?;
    if manifest.format > FORMAT {
        return Err("This backup was made by a newer version of SSIX".to_string());
    }
    Ok(manifest)
}

/// Every check a restore needs before it touches a live file: only the
/// expected entries, each listed once with a matching size and SHA-256,
/// and contents that SSIX can load.
fn read_verified(path: &Path) -> Result<Files, String> {
    let mut zip = open_zip(path)?;
    let manifest = read_manifest(&mut zip)?;

    let mut listed = HashSet::new();
    for file in &manifest.files {
        if !FILES.contains(&file.name.as_str()) {
            return Err(format!(
                "The manifest lists an unexpected file {:?}",
                file.name
            ));
        }
        if !listed.insert(file.name.as_str()) {
            return Err(format!("The manifest lists {} twice", file.name));
        }
    }
    if !listed.contains("data.json") {
        return Err("The backup has no data.json".to_string());
    }
    for name in zip.file_names() {
        let name = name.map_err(|e| format!("An entry name is unreadable: {}", e))?;
        if name != MANIFEST && !listed.contains(name.as_ref()) {
            return Err(format!("The archive holds an unexpected file {:?}", name));
        }
    }

    let mut files = Vec::new();
    for file in &manifest.files {
        let bytes = read_entry(&mut zip, &file.name)?;
        if bytes.len() as u64 != file.size || sha256_hex(&bytes) != file.sha256 {
            return Err(format!("{} does not match its checksum", file.name));
        }
        files.push((file.name.clone(), bytes));
    }

    // Restored, data this version cannot save would refuse every save after. The
    // copy kept before a restore is let through: it puts back what was there.
    let data = (files.iter()).find(|(name, _)| name == "data.json");
    let version = data
        .and_then(|(_, bytes)| serde_json::from_slice::<serde_json::Value>(bytes).ok())
        .and_then(|data| data.get("schema_version")?.as_u64());
    if version.is_some_and(|v| v > u64::from(crate::models::CURRENT_SCHEMA_VERSION))
        && !matches!(manifest.reason, BackupReason::BeforeRestore)
    {
        return Err("This backup was made by a newer version of SSIX".to_string());
    }

    for (name, bytes) in &files {
        let parsed = match name.as_str() {
            "data.json" => serde_json::from_slice::<crate::models::AppData>(bytes)
                .map(|_| ())
                .map_err(|e| e.to_string()),
            // A damaged one (as the copy before a restore keeps it) leaves the
            // secrets saved now in place; the rest of the backup still restores.
            "secrets.json" => match crate::storage::secret_store::check_shape(bytes) {
                Err(e) if e.starts_with(crate::storage::secret_store::UNREADABLE) => Ok(()),
                checked => checked,
            },
            _ => std::str::from_utf8(bytes)
                .map(|_| ())
                .map_err(|e| e.to_string()),
        };
        parsed.map_err(|e| format!("{} in the backup is not usable: {}", name, e))?;
    }
    Ok(files)
}

fn describe(path: &Path, name: String) -> BackupInfo {
    let meta = fs::metadata(path).ok();
    let size = meta.as_ref().map(|m| m.len()).unwrap_or(0);
    match open_zip(path).and_then(|mut zip| read_manifest(&mut zip)) {
        Ok(manifest) => info_from(name, size, &manifest),
        Err(error) => BackupInfo {
            name,
            created_at: meta
                .and_then(|m| m.modified().ok())
                .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                .map(|d| d.as_millis() as u64)
                .unwrap_or(0),
            size,
            reason: None,
            files: Vec::new(),
            error: Some(error),
        },
    }
}

fn list_in(dir: &Path) -> Result<Vec<BackupInfo>, String> {
    let entries = match fs::read_dir(dir) {
        Ok(entries) => entries,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(e) => return Err(format!("Could not read {}: {}", dir.display(), e)),
    };
    let mut backups: Vec<BackupInfo> = entries
        .filter_map(Result::ok)
        .filter_map(|entry| {
            let name = entry.file_name().into_string().ok()?;
            check_name(&name).ok()?;
            // A name `write_archive` claimed and is still writing: no backup is
            // empty. An older empty one (a crash in between) is listed as
            // broken, so it can be deleted.
            let writing = entry.metadata().is_ok_and(|m| {
                m.len() == 0
                    && m.modified()
                        .ok()
                        .and_then(|t| t.elapsed().ok())
                        .is_some_and(|age| age < CLAIM_FRESH)
            });
            if writing {
                return None;
            }
            Some(describe(&entry.path(), name))
        })
        .collect();
    backups.sort_by(|a, b| b.created_at.cmp(&a.created_at).then(b.name.cmp(&a.name)));
    Ok(backups)
}

pub fn list() -> Result<BackupList, String> {
    let dir = backups_dir();
    Ok(BackupList {
        backups: list_in(&dir)?,
        dir: dir.display().to_string(),
    })
}

/// Back up the data directory now.
pub fn create(reason: BackupReason) -> Result<BackupInfo, String> {
    let files = with_files_locked(read_live_files)?;
    if !has_data(&files) {
        return Err("There is nothing to back up yet".to_string());
    }
    write_archive(&backups_dir(), &files, reason, now_ms())
}

/// What a restore would do with a backup's secrets.
enum RestoredSecrets {
    /// Readable, with the seal the backup was made with (see `restore_seal`).
    Map(HashMap<String, String>, crate::storage::secret_store::Seal),
    /// Left as they are now: the backup's cannot be read here.
    KeepLive { need_password: bool },
}

fn restored_secrets(files: &Files, password: Option<&str>) -> Result<RestoredSecrets, String> {
    let Some((_, bytes)) = files.iter().find(|(name, _)| name == "secrets.json") else {
        return Ok(RestoredSecrets::Map(
            HashMap::new(),
            crate::storage::secret_store::Seal::Plain,
        ));
    };
    match crate::storage::secret_store::open_backup(bytes, password) {
        Ok(crate::storage::secret_store::BackupSecrets::Map(map, seal)) => {
            Ok(RestoredSecrets::Map(map, seal))
        }
        Ok(crate::storage::secret_store::BackupSecrets::Unreadable) => {
            Ok(RestoredSecrets::KeepLive {
                need_password: false,
            })
        }
        Err(e) if e.starts_with(crate::storage::secret_store::BACKUP_LOCKED) => {
            Ok(RestoredSecrets::KeepLive {
                need_password: true,
            })
        }
        Err(e) if e.starts_with(crate::storage::secret_store::UNREADABLE) => {
            Ok(RestoredSecrets::KeepLive {
                need_password: false,
            })
        }
        Err(e) => Err(e),
    }
}

/// What a restore writes the backup's secrets under. The live store's seal,
/// so a restore never changes how secrets are kept; but never unencrypted when
/// the backup was sealed, and never under a key that is gone. A live file that
/// cannot be opened (its keychain key lost) is replaced: the safety backup
/// keeps a copy. Locked stops the restore.
fn restore_seal(
    backup_seal: crate::storage::secret_store::Seal,
) -> Result<crate::storage::secret_store::Seal, String> {
    use crate::storage::secret_store::Seal;
    let live = match crate::storage::keychain::live_seal() {
        Err(e) if !e.starts_with(crate::storage::secret_store::UNREADABLE) => return Err(e),
        live => live,
    };
    Ok(match (live, backup_seal) {
        (Ok(Seal::Plain), Seal::Plain) => Seal::Plain,
        (Ok(Seal::Plain) | Err(_), sealed @ (Seal::Keychain(_) | Seal::Password { .. })) => {
            crate::storage::secret_store::adopt(&sealed);
            sealed
        }
        (Err(_), Seal::Plain) if crate::storage::secret_store::keychain_available() => {
            crate::storage::secret_store::keychain_seal()?
        }
        (Err(_), Seal::Plain) => Seal::Plain,
        (Ok(live), _) => live,
    })
}

/// The secrets of the live `files`, `None` when unreadable (a lost keychain key).
fn live_secrets(files: &Files) -> Result<Option<HashMap<String, String>>, String> {
    let bytes = files
        .iter()
        .find(|(n, _)| n == "secrets.json")
        .map(|(_, b)| b.as_slice());
    match crate::storage::secret_store::open(bytes) {
        Ok((map, _)) => Ok(Some(map)),
        Err(e) if e.starts_with(crate::storage::secret_store::UNREADABLE) => Ok(None),
        Err(e) => Err(e),
    }
}

/// What `restore(name)` would change, from the same checked archive, without
/// changing anything. Secrets are named, never shown (see `backup_diff`).
pub fn preview(
    name: &str,
    password: Option<&str>,
) -> Result<crate::storage::backup_diff::RestoreDiff, String> {
    check_name(name)?;
    let restored = read_verified(&backups_dir().join(name))?;
    let live = with_files_locked(read_live_files)?;
    // Unreadable: what a restore replaces counts as empty.
    let now_secrets_raw = live_secrets(&live)?.unwrap_or_default();
    let backup_secrets = restored_secrets(&restored, password)?;
    let file = |files: &Files, wanted: &str| {
        files
            .iter()
            .find(|(name, _)| name == wanted)
            .map(|(_, bytes)| bytes.clone())
    };
    // Each side as a restore leaves it (`storage::persist_migrations`): inline
    // secrets moved out, the data migrated, secrets of no credential dropped.
    let side = |files: &Files,
                mut secrets: HashMap<String, String>|
     -> Result<(serde_json::Value, HashMap<String, String>), String> {
        // Read as the app reads it (rows a newer build added are left out). A
        // live file that does not parse counts as empty, as a missing one does:
        // it is what a restore replaces (the backup's own was checked on read).
        let parsed = file(files, "data.json").and_then(|bytes| {
            let text = String::from_utf8_lossy(&bytes);
            serde_json::from_str::<crate::models::AppData>(&text)
                .ok()
                .or_else(|| crate::storage::newer_file_without_unknown_rows(&text))
        });
        let Some(mut data) = parsed else {
            return Ok((serde_json::Value::Null, secrets));
        };
        if data.schema_version <= crate::models::CURRENT_SCHEMA_VERSION {
            crate::storage::keychain::take_inline_secrets(&mut data.credentials, &mut secrets);
            data.migrate_to_current();
            crate::storage::keychain::retain_owned_secrets(&mut secrets, &data.credentials);
        }
        let value = serde_json::to_value(&data).map_err(|e| e.to_string())?;
        Ok((value, secrets))
    };
    let hosts = |files: &Files| {
        String::from_utf8_lossy(&file(files, "known_hosts").unwrap_or_default()).into_owned()
    };
    let (kept, need_password, restored_raw) = match backup_secrets {
        RestoredSecrets::Map(map, _) => (false, false, map),
        RestoredSecrets::KeepLive { need_password } => {
            (true, need_password, now_secrets_raw.clone())
        }
    };
    let (now_data, now_secrets) = side(&live, now_secrets_raw)?;
    let (restored_data, restored_secrets) = side(&restored, restored_raw)?;
    let (now_hosts, restored_hosts) = (hosts(&live), hosts(&restored));
    let mut diff = crate::storage::backup_diff::diff(&crate::storage::backup_diff::Sides {
        data: (&now_data, &restored_data),
        secrets: (&now_secrets, &restored_secrets),
        known_hosts: (&now_hosts, &restored_hosts),
    });
    diff.secrets_unreadable = kept && !need_password;
    diff.secrets_need_password = need_password;
    Ok(diff)
}

/// Replace the live files with the archive's, after checking all of it.
/// The current files are backed up first; that backup is returned. A file
/// the archive does not hold is removed, so the result is exactly the
/// state that was backed up.
///
/// The backup's secrets are written under the seal of the live file, so a
/// restore never changes how secrets are kept. Sealed with another master
/// password they need `password`, or `keep_secrets` to leave the secrets saved
/// now as they are; sealed with a keychain key this machine lacks, they are
/// left as they are.
pub fn restore(
    name: &str,
    password: Option<&str>,
    keep_secrets: bool,
) -> Result<Option<BackupInfo>, String> {
    check_name(name)?;
    let dir = backups_dir();
    let files = read_verified(&dir.join(name))?;
    let data_dir = crate::storage::data_dir();
    // Kept as they are now: the backup's own are not read at all, so one whose
    // secrets do not open (a wrong password, a damaged entry) still restores the rest.
    let secrets = if keep_secrets {
        None
    } else {
        match restored_secrets(&files, password)? {
            RestoredSecrets::KeepLive {
                need_password: true,
            } => {
                return Err(format!(
                    "{}: This backup's passwords were saved under another master password.",
                    crate::storage::secret_store::BACKUP_LOCKED
                ))
            }
            RestoredSecrets::KeepLive { .. } => None,
            RestoredSecrets::Map(map, seal) => Some((map, seal)),
        }
    };
    let safety = with_files_locked(|| {
        let live = read_live_files()?;
        // Chosen before anything is written: a locked store stops the restore here.
        let secrets = match secrets {
            Some((mut map, seal)) => {
                // Git logins stay as they are now: one forgotten since the
                // backup is not brought back (the preview does not list them).
                // Read before `restore_seal`, which can take the backup's key.
                let git =
                    |key: &String| key.starts_with(crate::storage::keychain::GIT_LOGIN_PREFIX);
                // Unreadable now (a lost keychain key): the backup's are all there is.
                let now = live_secrets(&live)?;
                let seal = restore_seal(seal)?;
                if let Some(now) = now {
                    map.retain(|key, _| !git(key));
                    map.extend(now.into_iter().filter(|(key, _)| git(key)));
                }
                Some((map, seal))
            }
            None => None,
        };
        let safety = if has_data(&live) {
            Some(write_archive(
                &dir,
                &live,
                BackupReason::BeforeRestore,
                now_ms(),
            )?)
        } else {
            None
        };
        let keep_note = |e: String| match &safety {
            Some(b) => format!("{} The previous files are in {}.", e, b.name),
            None => e,
        };
        for target in FILES {
            let path = data_dir.join(target);
            if target == "secrets.json" {
                if let Some((map, seal)) = &secrets {
                    crate::storage::keychain::save_secrets(map, seal).map_err(keep_note)?;
                }
                continue;
            }
            match files.iter().find(|(name, _)| name == target) {
                Some((_, bytes)) => {
                    crate::storage::atomic_write(&path, bytes, Some(0o600)).map_err(keep_note)?;
                }
                None => match fs::remove_file(&path) {
                    Ok(()) => {}
                    Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
                    Err(e) => return Err(keep_note(format!("Could not remove {}: {}", target, e))),
                },
            }
        }
        Ok(safety)
    })?;
    // An old archive can bring back rows holding secrets inline, which the
    // next edit would wipe if they stayed that way until the next launch.
    if let Err(e) = crate::storage::persist_migrations() {
        crate::logs::log_local(
            "warn",
            "backup",
            format!("Could not repair the restored data: {}", e),
        );
    }
    Ok(safety)
}

pub fn delete(name: &str) -> Result<(), String> {
    check_name(name)?;
    fs::remove_file(backups_dir().join(name))
        .map_err(|e| format!("Could not delete {}: {}", name, e))
}

/// Delete the oldest automatic backups beyond `keep` from `backups`, the
/// folder's listing newest first; manual, before-restore and before-forget
/// backups are left for the user to delete.
fn prune(dir: &Path, backups: Vec<BackupInfo>, keep: usize) -> Result<Vec<String>, String> {
    let removed: Vec<String> = backups
        .into_iter()
        .filter(|b| b.reason == Some(BackupReason::Automatic))
        .skip(keep.max(1))
        .map(|b| b.name)
        .collect();
    for name in &removed {
        match fs::remove_file(dir.join(name)) {
            // Another instance pruning the same folder got there first.
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => {
                return Err(format!("Could not delete {}: {}", name, e))
            }
            _ => {}
        }
    }
    Ok(removed)
}

fn is_due(now: u64, latest: Option<u64>, interval_hours: u32) -> bool {
    let interval = u64::from(interval_hours.max(1)) * 3_600_000;
    latest.is_none_or(|t| now.saturating_sub(t) >= interval)
}

/// Take an automatic backup when one is due and something changed since
/// the newest backup. Returns the backup taken, if any.
fn run_due(dir: &Path, now: u64) -> Result<Option<BackupInfo>, String> {
    let settings = crate::storage::load_data()?.settings;
    if !settings.backup_enabled {
        return Ok(None);
    }
    let backups = list_in(dir)?;
    // A backup dated well after `now` (the clock was ahead, or the archive was
    // copied in) would hold every later one back until its date passes. One
    // within the interval is another machine's clock, and counts.
    let ahead = u64::from(settings.backup_interval_hours.max(1)) * 3_600_000;
    // Nor do those count for pruning: kept, they would take the places of the
    // backups made since and leave only the newest of them.
    let (backups, _ahead_of_now): (Vec<_>, Vec<_>) = backups
        .into_iter()
        .partition(|b| b.created_at <= now.saturating_add(ahead));
    let newest = backups.iter().find(|b| b.error.is_none());
    if !is_due(
        now,
        newest.as_ref().map(|b| b.created_at),
        settings.backup_interval_hours,
    ) {
        return Ok(None);
    }
    let files = with_files_locked(read_live_files)?;
    if !has_data(&files) {
        return Ok(None);
    }
    if let Some(newest) = newest {
        let unchanged = open_zip(&dir.join(&newest.name))
            .and_then(|mut zip| read_manifest(&mut zip))
            .map(|m| m.files == manifest_files(&files))
            .unwrap_or(false);
        if unchanged {
            return Ok(None);
        }
    }
    let info = write_archive(dir, &files, BackupReason::Automatic, now)?;
    // Being due means `now` is past every backup that counts, so the new one leads.
    let backups = std::iter::once(info.clone()).chain(backups).collect();
    prune(dir, backups, settings.backup_keep as usize)?;
    Ok(Some(info))
}

/// Check for a due automatic backup shortly after launch and then every
/// few minutes, for the life of the app.
pub fn spawn_scheduler() {
    thread::spawn(|| {
        thread::sleep(SCHEDULER_START_DELAY);
        loop {
            match run_due(&backups_dir(), now_ms()) {
                Ok(Some(info)) => crate::logs::log_local(
                    "info",
                    "backup",
                    format!("automatic backup {} created", info.name),
                ),
                Ok(None) => {}
                Err(e) => crate::logs::log_local(
                    "warn",
                    "backup",
                    format!("automatic backup failed: {}", e),
                ),
            }
            thread::sleep(SCHEDULER_PERIOD);
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::storage::test_support::with_isolated_data_dir;

    fn write_live(name: &str, content: &str) {
        let dir = crate::storage::data_dir();
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join(name), content).unwrap();
    }

    fn live(name: &str) -> Option<String> {
        fs::read_to_string(crate::storage::data_dir().join(name)).ok()
    }

    /// Data holding credential `c1`, so its secrets are not orphans.
    fn data_json(font_size: u8) -> String {
        let mut data = crate::models::AppData::default();
        data.settings.font_size = font_size;
        data.credentials.push(crate::models::Credential {
            id: "c1".into(),
            name: "c1".into(),
            username: "u".into(),
            kind: crate::models::CredentialKind::Password {
                password: String::new(),
            },
            is_private: false,
        });
        serde_json::to_string(&data).unwrap()
    }

    #[test]
    fn timestamps_are_utc_and_sortable() {
        assert_eq!(timestamp(0), "19700101-000000-000");
        // 2026-10-30T15:45:12.345Z
        assert_eq!(timestamp(1_793_375_112_345), "20261030-154512-345");
        assert_eq!(timestamp(951_782_400_000), "20000229-000000-000");
    }

    #[test]
    fn names_outside_the_backups_folder_are_refused() {
        assert!(check_name("ssix-backup-20261030-154512-345.zip").is_ok());
        assert!(check_name("../data.json").is_err());
        assert!(check_name("ssix-backup-../../x.zip").is_err());
        assert!(check_name("ssix-backup-a/b.zip").is_err());
        assert!(check_name("other.zip").is_err());
    }

    #[test]
    fn a_restore_brings_folders_back_and_repairs_a_path_the_rules_refuse() {
        with_isolated_data_dir(|| {
            let mut data = crate::models::AppData::default();
            for (name, folder) in [("kept", "prod/eu"), ("repaired", "prod/../eu")] {
                let mut connection = crate::models::Connection::new(
                    name.into(),
                    "h".into(),
                    22,
                    None,
                    crate::models::ConnectionKind::Direct,
                );
                connection.folder = Some(folder.into());
                data.connections.push(connection);
            }
            write_live("data.json", &serde_json::to_string(&data).unwrap());
            let backup = create(BackupReason::Manual).unwrap();
            write_live("data.json", &data_json(20));

            restore(&backup.name, None, false).unwrap();
            let restored = crate::storage::load_data().unwrap();
            let folder = |index: usize| restored.connections[index].folder.as_deref();
            assert_eq!(folder(0), Some("prod/eu"));
            assert_eq!(folder(1), Some("prod/eu"));
        });
    }

    #[test]
    fn a_restore_moves_secrets_an_old_archive_holds_inline() {
        with_isolated_data_dir(|| {
            let mut data = crate::models::AppData::default();
            data.credentials.push(crate::models::Credential {
                id: "old".into(),
                name: "old".into(),
                username: "u".into(),
                kind: crate::models::CredentialKind::Password {
                    password: "plain-password".into(),
                },
                is_private: false,
            });
            write_live("data.json", &serde_json::to_string(&data).unwrap());
            let backup = create(BackupReason::Manual).unwrap();

            restore(&backup.name, None, false).unwrap();

            assert!(!live("data.json").unwrap().contains("plain-password"));
            assert_eq!(
                crate::storage::keychain::snapshot_for_credential("old")
                    .unwrap()
                    .password
                    .as_deref(),
                Some("plain-password")
            );
        });
    }

    /// Another instance holds the lock across instances while it records a key.
    #[test]
    fn a_backup_waits_for_another_instance_writing_known_hosts() {
        with_isolated_data_dir(|| {
            write_live("data.json", &data_json(15));
            let other =
                crate::storage::lock_across_instances(&crate::ssh::known_hosts::known_hosts_path())
                    .expect("a lock");
            let (done, finished) = std::sync::mpsc::channel();
            std::thread::spawn(move || {
                done.send(create(BackupReason::Manual).map(|_| ())).unwrap()
            });
            assert!(
                finished
                    .recv_timeout(std::time::Duration::from_millis(300))
                    .is_err(),
                "the backup did not wait"
            );
            drop(other);
            finished
                .recv_timeout(std::time::Duration::from_secs(10))
                .unwrap()
                .unwrap();
        });
    }

    #[test]
    fn a_preview_says_what_a_restore_changes_and_changes_nothing() {
        crate::storage::test_support::with_isolated_data_dir(|| {
            write_live("data.json", &data_json(14));
            write_live("secrets.json", r#"{"c1":"old-secret"}"#);
            let backup = create(BackupReason::Manual).unwrap();
            write_live("data.json", &data_json(18));
            write_live("secrets.json", r#"{"c1":"new-secret"}"#);
            write_live("known_hosts", "added.example ssh-ed25519 AAAA\n");

            let diff = preview(&backup.name, None).unwrap();
            let settings = diff.items.iter().find(|i| i.list == "settings").unwrap();
            let font = settings
                .fields
                .iter()
                .find(|f| f.field == "font_size")
                .unwrap();
            assert_eq!(
                (font.now.as_deref(), font.restored.as_deref()),
                (Some("18"), Some("14"))
            );
            assert_eq!(diff.secrets_changed, ["c1"]);
            assert_eq!(
                diff.known_hosts_removed,
                ["added.example ssh-ed25519 …AAAA"]
            );
            let printed = serde_json::to_string(&diff).unwrap();
            assert!(
                !printed.contains("old-secret") && !printed.contains("new-secret"),
                "{}",
                printed
            );
            // Nothing was restored.
            assert!(live("data.json").unwrap().contains("18"));
            assert_eq!(
                live("secrets.json").as_deref(),
                Some(r#"{"c1":"new-secret"}"#)
            );
            assert!(preview("../escape.zip", None).is_err());
        });
    }

    #[test]
    fn a_preview_compares_an_old_backup_as_the_restore_leaves_it() {
        crate::storage::test_support::with_isolated_data_dir(|| {
            // An old build: the password inline, schema 0, and the secret of a
            // credential that no longer exists.
            let mut old = crate::models::AppData::default();
            old.credentials.push(crate::models::Credential {
                id: "c1".into(),
                name: "c1".into(),
                username: "u".into(),
                kind: crate::models::CredentialKind::Password {
                    password: "PW".into(),
                },
                is_private: false,
            });
            write_live("data.json", &serde_json::to_string(&old).unwrap());
            write_live("secrets.json", r#"{"ghost":"orphan"}"#);
            let backup = create(BackupReason::Manual).unwrap();
            // Now: the same data after its migration.
            write_live("data.json", &data_json(old.settings.font_size));
            write_live("secrets.json", r#"{"c1":"PW"}"#);
            crate::storage::persist_migrations().unwrap();

            let diff = preview(&backup.name, None).unwrap();
            assert!(diff.secrets_changed.is_empty(), "{:?}", diff);
            assert!(diff.items.is_empty(), "{:?}", diff.items);
        });
    }

    #[test]
    fn a_live_file_that_does_not_parse_previews_as_empty() {
        crate::storage::test_support::with_isolated_data_dir(|| {
            write_live("data.json", &data_json(14));
            let backup = create(BackupReason::Manual).unwrap();
            write_live(
                "data.json",
                r#"{"credentials":[{"id":"c","name":"c","username":"u","type":"password","password":987654}]}"#,
            );
            let diff = preview(&backup.name, None).unwrap();
            assert!(!format!("{diff:?}").contains("987654"), "{diff:?}");
        });
    }

    #[test]
    fn backup_then_restore_brings_every_file_back() {
        with_isolated_data_dir(|| {
            write_live("data.json", &data_json(15));
            write_live("secrets.json", r#"{"c1":"pw"}"#);
            write_live("known_hosts", "host ssh-ed25519 AAAA\n");
            let backup = create(BackupReason::Manual).unwrap();
            assert_eq!(
                backup.files,
                vec!["data.json", "secrets.json", "known_hosts"]
            );

            write_live("data.json", &data_json(20));
            write_live("secrets.json", r#"{"c1":"changed"}"#);
            fs::remove_file(crate::storage::data_dir().join("known_hosts")).unwrap();

            let safety = restore(&backup.name, None, false).unwrap().unwrap();
            assert_eq!(safety.reason, Some(BackupReason::BeforeRestore));
            assert_eq!(crate::storage::load_data().unwrap().settings.font_size, 15);
            // Written under the live store's seal (plain here), so compared as a map.
            let secrets: HashMap<String, String> =
                serde_json::from_str(&live("secrets.json").unwrap()).unwrap();
            assert_eq!(
                secrets,
                HashMap::from([("c1".to_string(), "pw".to_string())])
            );
            assert_eq!(live("known_hosts").unwrap(), "host ssh-ed25519 AAAA\n");

            // The state the restore replaced is kept and restorable.
            restore(&safety.name, None, false).unwrap();
            assert_eq!(crate::storage::load_data().unwrap().settings.font_size, 20);
            assert_eq!(live("known_hosts"), None);
        });
    }

    #[cfg(unix)]
    #[test]
    fn archives_are_private() {
        use std::os::unix::fs::PermissionsExt;
        with_isolated_data_dir(|| {
            write_live("data.json", &data_json(14));
            let backup = create(BackupReason::Manual).unwrap();
            let mode = |p: &Path| fs::metadata(p).unwrap().permissions().mode() & 0o777;
            assert_eq!(mode(&backups_dir().join(&backup.name)), 0o600);
            assert_eq!(mode(&backups_dir()), 0o700);
        });
    }

    #[cfg(unix)]
    #[test]
    fn a_restore_over_a_dangling_link_is_refused() {
        with_isolated_data_dir(|| {
            write_live("data.json", &data_json(14));
            let backup = create(BackupReason::Manual).unwrap();
            let link = crate::storage::data_dir().join("data.json");
            fs::remove_file(&link).unwrap();
            // The target may be on a volume that is not mounted: no safety
            // backup can be taken, so the restore must not replace the link.
            std::os::unix::fs::symlink("/nonexistent/ssix/data.json", &link).unwrap();

            assert!(restore(&backup.name, None, false).is_err());
            assert!(fs::symlink_metadata(&link)
                .unwrap()
                .file_type()
                .is_symlink());
        });
    }

    #[cfg(unix)]
    #[test]
    fn a_restore_writes_every_file_private() {
        use std::os::unix::fs::PermissionsExt;
        with_isolated_data_dir(|| {
            write_live("data.json", &data_json(14));
            write_live("secrets.json", "{}");
            write_live("known_hosts", "");
            let backup = create(BackupReason::Manual).unwrap();
            restore(&backup.name, None, false).unwrap();
            for name in FILES {
                let path = crate::storage::data_dir().join(name);
                let mode = fs::metadata(path).unwrap().permissions().mode() & 0o777;
                assert_eq!(mode, 0o600, "{}", name);
            }
        });
    }

    #[test]
    fn nothing_to_back_up_before_the_first_save() {
        with_isolated_data_dir(|| {
            assert!(create(BackupReason::Manual).is_err());
        });
    }

    type Edit = Box<dyn FnOnce(&mut Manifest, &mut Files)>;

    fn rewrite(path: &Path, edit: Edit) {
        let mut zip = open_zip(path).unwrap();
        let mut manifest = read_manifest(&mut zip).unwrap();
        let mut files: Files = manifest
            .files
            .iter()
            .map(|f| (f.name.clone(), read_entry(&mut zip, &f.name).unwrap()))
            .collect();
        edit(&mut manifest, &mut files);
        let options = SimpleFileOptions::default();
        let mut out = ZipWriter::new(Cursor::new(Vec::new()));
        out.start_file(MANIFEST, options).unwrap();
        out.write_all(&serde_json::to_vec(&manifest).unwrap())
            .unwrap();
        for (name, bytes) in &files {
            out.start_file(name.as_str(), options).unwrap();
            out.write_all(bytes).unwrap();
        }
        fs::write(path, out.finish().unwrap().into_inner()).unwrap();
    }

    /// A `data.json` saved by a newer SSIX, as the backup holds it.
    fn newer_data(m: &mut Manifest, files: &mut Files) {
        let mut data: serde_json::Value = serde_json::from_slice(&files[0].1).unwrap();
        data["schema_version"] = (crate::models::CURRENT_SCHEMA_VERSION + 1).into();
        files[0].1 = serde_json::to_vec(&data).unwrap();
        m.files[0].size = files[0].1.len() as u64;
        m.files[0].sha256 = sha256_hex(&files[0].1);
    }

    /// Restoring an older backup over newer data keeps that data in a copy, which
    /// must restore: it only puts back what was there.
    #[test]
    fn the_copy_of_newer_data_kept_before_a_restore_restores() {
        with_isolated_data_dir(|| {
            write_live("data.json", &data_json(15));
            let backup = create(BackupReason::Manual).unwrap();
            rewrite(
                &backups_dir().join(&backup.name),
                Box::new(|m, files| {
                    newer_data(m, files);
                    m.reason = BackupReason::BeforeRestore;
                }),
            );
            restore(&backup.name, None, false).unwrap();
            let live: serde_json::Value =
                serde_json::from_slice(&fs::read(crate::storage::get_data_path()).unwrap())
                    .unwrap();
            assert_eq!(
                live["schema_version"],
                crate::models::CURRENT_SCHEMA_VERSION + 1
            );
        });
    }

    #[test]
    fn a_damaged_or_foreign_archive_is_refused_before_anything_changes() {
        with_isolated_data_dir(|| {
            write_live("data.json", &data_json(15));
            let cases: Vec<(&str, Edit)> = vec![
                ("checksum", Box::new(|_, files| files[0].1.push(b' '))),
                (
                    "unexpected file",
                    Box::new(|_, files| files.push(("../evil".into(), b"x".to_vec()))),
                ),
                ("newer version", Box::new(|m, _| m.format = FORMAT + 1)),
                ("newer version", Box::new(newer_data)),
                (
                    "not usable",
                    Box::new(|m, files| {
                        files[0].1 = b"not json".to_vec();
                        m.files[0].size = 8;
                        m.files[0].sha256 = sha256_hex(b"not json");
                    }),
                ),
            ];
            for (expected, edit) in cases {
                let backup = create(BackupReason::Manual).unwrap();
                rewrite(&backups_dir().join(&backup.name), edit);
                write_live("data.json", &data_json(30));
                let err = restore(&backup.name, None, false).unwrap_err();
                assert!(err.contains(expected), "{expected}: {err}");
                assert_eq!(crate::storage::load_data().unwrap().settings.font_size, 30);
                write_live("data.json", &data_json(15));
            }
        });
    }

    #[test]
    fn a_backup_dated_in_the_future_does_not_stop_automatic_backups() {
        with_isolated_data_dir(|| {
            let dir = backups_dir();
            write_live("data.json", &data_json(15));
            let hour = 3_600_000;
            let t0 = 1_793_375_112_345;
            let files = with_files_locked(read_live_files).unwrap();
            write_archive(&dir, &files, BackupReason::Manual, t0 + 9_000 * hour).unwrap();
            write_live("data.json", &data_json(16));

            assert!(run_due(&dir, t0).unwrap().is_some());
            // And the one just taken is what the next is measured against.
            assert!(run_due(&dir, t0 + hour).unwrap().is_none());
            assert!(run_due(&dir, t0 + 25 * hour).unwrap().is_none());
        });
    }

    /// Automatic backups from a clock that was ahead are kept, but do not take
    /// the places of the backups made since.
    #[test]
    fn backups_dated_in_the_future_do_not_crowd_out_new_ones() {
        with_isolated_data_dir(|| {
            let dir = backups_dir();
            let hour = 3_600_000;
            let day = 24 * hour;
            let t0 = 1_793_375_112_345;
            let mut data: crate::models::AppData = serde_json::from_str(&data_json(10)).unwrap();
            data.settings.backup_keep = 2;
            let mut write = |marker: u8| {
                data.settings.font_size = marker;
                write_live("data.json", &serde_json::to_string(&data).unwrap());
            };
            for (marker, at) in [(10, t0 + 9_000 * hour), (11, t0 + 9_001 * hour)] {
                write(marker);
                let files = with_files_locked(read_live_files).unwrap();
                write_archive(&dir, &files, BackupReason::Automatic, at).unwrap();
            }

            for n in 0..4u8 {
                write(20 + n);
                assert!(run_due(&dir, t0 + u64::from(n) * day).unwrap().is_some());
            }

            let present = list_in(&dir)
                .unwrap()
                .into_iter()
                .filter(|b| b.created_at < t0 + 9_000 * hour)
                .count();
            assert_eq!(present, 2);
            assert_eq!(list_in(&dir).unwrap().len(), 4);
        });
    }

    #[test]
    fn automatic_backups_wait_for_the_interval_and_a_change() {
        with_isolated_data_dir(|| {
            let dir = backups_dir();
            write_live("data.json", &data_json(15));
            let hour = 3_600_000;
            let t0 = 1_793_375_112_345;
            assert!(run_due(&dir, t0).unwrap().is_some());
            // Due again only after 24 h, and only if something changed.
            assert!(run_due(&dir, t0 + hour).unwrap().is_none());
            assert!(run_due(&dir, t0 + 25 * hour).unwrap().is_none());
            write_live("data.json", &data_json(16));
            assert!(run_due(&dir, t0 + 26 * hour).unwrap().is_some());
        });
    }

    #[test]
    fn retention_only_prunes_automatic_backups() {
        with_isolated_data_dir(|| {
            let dir = backups_dir();
            let files = vec![("data.json".to_string(), data_json(14).into_bytes())];
            let manual = write_archive(&dir, &files, BackupReason::Manual, 1_000).unwrap();
            for i in 0..4 {
                write_archive(&dir, &files, BackupReason::Automatic, 2_000 + i).unwrap();
            }
            let removed = prune(&dir, list_in(&dir).unwrap(), 2).unwrap();
            assert_eq!(removed.len(), 2);
            let left = list_in(&dir).unwrap();
            assert_eq!(left.len(), 3);
            assert!(left.iter().any(|b| b.name == manual.name));
            assert_eq!(left[0].created_at, 2_003);
        });
    }

    /// Two instances pruning one folder: the archive the other already
    /// deleted is gone, which is what pruning wanted, and the rest still go.
    #[test]
    fn pruning_an_archive_another_instance_removed_carries_on() {
        with_isolated_data_dir(|| {
            let dir = backups_dir();
            let files = vec![("data.json".to_string(), data_json(14).into_bytes())];
            for i in 0..4 {
                write_archive(&dir, &files, BackupReason::Automatic, 2_000 + i).unwrap();
            }
            let listing = list_in(&dir).unwrap();
            fs::remove_file(dir.join(&listing[2].name)).unwrap();
            assert_eq!(prune(&dir, listing, 1).unwrap().len(), 3);
            let left = list_in(&dir).unwrap();
            assert_eq!(left.len(), 1);
            assert_eq!(left[0].created_at, 2_003);
        });
    }

    /// Backups taken in the same millisecond (the scheduler and the button,
    /// or two instances) each keep their own archive.
    #[test]
    fn backups_in_the_same_millisecond_do_not_overwrite_each_other() {
        with_isolated_data_dir(|| {
            let dir = backups_dir();
            let writers = 8;
            let start = std::sync::Barrier::new(writers);
            let names: HashSet<String> = std::thread::scope(|scope| {
                let handles: Vec<_> = (0..writers)
                    .map(|i| {
                        let (dir, start) = (&dir, &start);
                        scope.spawn(move || {
                            let files = vec![(
                                "data.json".to_string(),
                                data_json(10 + i as u8).into_bytes(),
                            )];
                            start.wait();
                            write_archive(dir, &files, BackupReason::Manual, 5_000)
                                .unwrap()
                                .name
                        })
                    })
                    .collect();
                handles.into_iter().map(|h| h.join().unwrap()).collect()
            });
            assert_eq!(names.len(), writers);
            let listed = list_in(&dir).unwrap();
            assert_eq!(listed.len(), writers);
            assert!(listed.iter().all(|b| b.error.is_none()), "{listed:?}");
        });
    }

    #[test]
    fn a_disabled_schedule_takes_no_backup() {
        with_isolated_data_dir(|| {
            let mut data = crate::models::AppData::default();
            data.settings.backup_enabled = false;
            write_live("data.json", &serde_json::to_string(&data).unwrap());
            assert!(run_due(&backups_dir(), 1_000).unwrap().is_none());
        });
    }

    /// A name claimed but not yet written (another instance mid-write) is
    /// empty: no backup is, so it is not listed while fresh.
    #[test]
    fn a_claimed_name_not_yet_written_is_not_listed() {
        with_isolated_data_dir(|| {
            fs::create_dir_all(backups_dir()).unwrap();
            fs::write(
                backups_dir().join("ssix-backup-20261203-120000-000.zip"),
                b"",
            )
            .unwrap();
            assert!(list().unwrap().backups.is_empty());
        });
    }

    /// An empty archive older than a write takes (a crash between claiming
    /// and writing) is listed as broken, so it can be deleted.
    #[test]
    fn an_old_empty_archive_is_listed_as_broken() {
        with_isolated_data_dir(|| {
            fs::create_dir_all(backups_dir()).unwrap();
            let path = backups_dir().join("ssix-backup-20261203-120000-000.zip");
            fs::File::create(&path)
                .unwrap()
                .set_modified(std::time::SystemTime::now() - Duration::from_secs(600))
                .unwrap();
            let listed = list().unwrap().backups;
            assert_eq!(listed.len(), 1);
            assert!(listed[0].error.is_some());
        });
    }

    #[test]
    fn an_unreadable_file_is_listed_with_its_error() {
        with_isolated_data_dir(|| {
            fs::create_dir_all(backups_dir()).unwrap();
            fs::write(backups_dir().join("ssix-backup-broken.zip"), b"nope").unwrap();
            fs::write(backups_dir().join("notes.txt"), b"ignored").unwrap();
            let list = list().unwrap();
            assert_eq!(list.backups.len(), 1);
            assert!(list.backups[0].error.is_some());
        });
    }

    fn live_secret(id: &str) -> Option<String> {
        crate::storage::keychain::snapshot_for_credential(id)
            .unwrap()
            .password
    }

    fn set_live_secret(value: &str) {
        crate::storage::keychain::replace_for_credential(
            "c1",
            &crate::models::CredentialSecrets {
                password: Some(value.into()),
                ..Default::default()
            },
        )
        .unwrap();
    }

    #[test]
    fn a_backup_under_another_master_password_asks_for_it_or_keeps_the_live_secrets() {
        with_isolated_data_dir(|| {
            use crate::storage::secret_store::StoreKind;
            write_live("data.json", &data_json(15));
            set_live_secret("old-secret");
            crate::storage::keychain::change_store(StoreKind::Password, Some("first password"))
                .unwrap();
            let backup = create(BackupReason::Manual).unwrap();
            assert!(!live("secrets.json").unwrap().contains("old-secret"));

            crate::storage::keychain::change_store(StoreKind::Password, Some("second password"))
                .unwrap();
            set_live_secret("new-secret");

            let diff = preview(&backup.name, None).unwrap();
            assert!(
                diff.secrets_need_password && diff.secrets_changed.is_empty(),
                "{diff:?}"
            );
            let err = restore(&backup.name, None, false).unwrap_err();
            assert!(
                err.starts_with(crate::storage::secret_store::BACKUP_LOCKED),
                "{err}"
            );
            assert!(restore(&backup.name, Some("wrong password"), false).is_err());
            assert_eq!(live_secret("c1").as_deref(), Some("new-secret"));

            let diff = preview(&backup.name, Some("first password")).unwrap();
            assert_eq!(diff.secrets_changed, ["c1"]);
            restore(&backup.name, Some("first password"), false).unwrap();
            // Restored under the live seal: the second password still opens it.
            crate::storage::secret_store::forget_unlocked();
            crate::storage::keychain::unlock("second password").unwrap();
            assert_eq!(live_secret("c1").as_deref(), Some("old-secret"));

            set_live_secret("newer-secret");
            restore(&backup.name, None, true).unwrap();
            assert_eq!(live_secret("c1").as_deref(), Some("newer-secret"));
            // Keeping them does not read the backup's: a password that does not
            // open those stops nothing.
            restore(&backup.name, Some("wrong password"), true).unwrap();
            assert_eq!(live_secret("c1").as_deref(), Some("newer-secret"));
        });
    }

    /// The preview is where the backup's password is typed: it must come up
    /// when the live file is the broken one a restore is for.
    #[test]
    fn a_broken_live_file_still_previews_a_backup_that_needs_its_password() {
        with_isolated_data_dir(|| {
            use crate::storage::secret_store::StoreKind;
            write_live("data.json", &data_json(15));
            set_live_secret("old-secret");
            crate::storage::keychain::change_store(StoreKind::Password, Some("first password"))
                .unwrap();
            let backup = create(BackupReason::Manual).unwrap();
            crate::storage::keychain::change_store(StoreKind::Password, Some("second password"))
                .unwrap();
            write_live("data.json", "{ not json");

            let diff = preview(&backup.name, None).unwrap();
            assert!(diff.secrets_need_password, "{diff:?}");
            restore(&backup.name, Some("first password"), false).unwrap();
            assert_eq!(live_secret("c1").as_deref(), Some("old-secret"));
        });
    }

    #[test]
    fn a_backup_sealed_with_a_keychain_key_this_machine_lacks_keeps_the_live_secrets() {
        with_isolated_data_dir(|| {
            use crate::storage::secret_store::StoreKind;
            write_live("data.json", &data_json(15));
            set_live_secret("theirs");
            crate::storage::keychain::change_store(StoreKind::Keychain, None).unwrap();
            let backup = create(BackupReason::Manual).unwrap();

            // Another machine: no key in its keychain, its own secrets.
            crate::storage::keychain::forget_all().unwrap();
            crate::storage::secret_store::os_keychain::delete_key().unwrap();
            set_live_secret("mine");
            crate::storage::keychain::change_store(StoreKind::Keychain, None).unwrap();

            let diff = preview(&backup.name, None).unwrap();
            assert!(
                diff.secrets_unreadable && !diff.secrets_need_password,
                "{diff:?}"
            );
            restore(&backup.name, None, false).unwrap();
            assert_eq!(live_secret("c1").as_deref(), Some("mine"));
            assert_eq!(crate::storage::load_data().unwrap().settings.font_size, 15);
        });
    }

    #[test]
    fn a_restore_while_locked_changes_nothing() {
        with_isolated_data_dir(|| {
            use crate::storage::secret_store::StoreKind;
            write_live("data.json", &data_json(15));
            set_live_secret("pw");
            let backup = create(BackupReason::Manual).unwrap();
            crate::storage::keychain::change_store(StoreKind::Password, Some("correct horse"))
                .unwrap();
            write_live("data.json", &data_json(20));
            crate::storage::secret_store::forget_unlocked();

            let err = restore(&backup.name, None, false).unwrap_err();
            assert!(
                err.starts_with(crate::storage::secret_store::LOCKED),
                "{err}"
            );
            assert_eq!(crate::storage::load_data().unwrap().settings.font_size, 20);
        });
    }

    #[test]
    fn forgetting_keeps_the_keychain_key_so_backups_still_restore() {
        with_isolated_data_dir(|| {
            use crate::storage::secret_store::StoreKind;
            write_live("data.json", &data_json(15));
            set_live_secret("saved");
            crate::storage::keychain::change_store(StoreKind::Keychain, None).unwrap();
            let backup = create(BackupReason::Manual).unwrap();
            crate::storage::keychain::forget_all().unwrap();

            assert!(!preview(&backup.name, None).unwrap().secrets_unreadable);
            restore(&backup.name, None, false).unwrap();
            assert_eq!(live_secret("c1").as_deref(), Some("saved"));
        });
    }

    #[test]
    fn a_restore_keeps_the_git_logins_of_now() {
        use crate::storage::keychain::{change_git_logins, forget_git_logins, git_login};
        with_isolated_data_dir(|| {
            write_live("data.json", &data_json(15));
            set_live_secret("from-backup");
            change_git_logins(
                &[("git-login:password:https://a@old".into(), "old".into())],
                &[],
            )
            .unwrap();
            let backup = create(BackupReason::Manual).unwrap();
            forget_git_logins().unwrap();
            change_git_logins(
                &[("git-login:password:https://a@new".into(), "new".into())],
                &[],
            )
            .unwrap();
            set_live_secret("newer");

            restore(&backup.name, None, false).unwrap();
            assert_eq!(live_secret("c1").as_deref(), Some("from-backup"));
            // Forgotten stays forgotten; remembered since stays remembered.
            assert!(git_login("git-login:password:https://a@old").is_none());
            assert_eq!(
                git_login("git-login:password:https://a@new").as_deref(),
                Some("new")
            );
        });
    }

    #[test]
    fn an_unencrypted_backup_restored_into_an_encrypted_store_stays_encrypted() {
        use crate::storage::secret_store::StoreKind;
        for (store, password) in [
            (StoreKind::Keychain, None),
            (StoreKind::Password, Some("correct horse")),
        ] {
            with_isolated_data_dir(|| {
                write_live("data.json", &data_json(15));
                set_live_secret("from-backup");
                let backup = create(BackupReason::Manual).unwrap();
                crate::storage::keychain::change_store(store, password).unwrap();
                set_live_secret("newer");

                restore(&backup.name, None, false).unwrap();
                assert_eq!(live_secret("c1").as_deref(), Some("from-backup"));
                assert!(!live("secrets.json").unwrap().contains("from-backup"));
                assert_eq!(crate::storage::keychain::status().unwrap().store, store);
            });
        }
    }

    #[test]
    fn a_backup_restores_when_the_live_keychain_key_is_gone() {
        with_isolated_data_dir(|| {
            use crate::storage::secret_store::StoreKind;
            write_live("data.json", &data_json(15));
            set_live_secret("from-backup");
            crate::storage::keychain::change_git_logins(
                &[("git-login:password:https://a@h".into(), "tok".into())],
                &[],
            )
            .unwrap();
            let backup = create(BackupReason::Manual).unwrap();
            crate::storage::keychain::change_store(StoreKind::Keychain, None).unwrap();
            crate::storage::secret_store::os_keychain::delete_key().unwrap();
            crate::storage::secret_store::forget_unlocked();

            preview(&backup.name, None).unwrap();
            restore(&backup.name, None, false).unwrap();
            assert_eq!(live_secret("c1").as_deref(), Some("from-backup"));
            assert!(!live("secrets.json").unwrap().contains("from-backup"));
            // The Git logins of now cannot be read: the backup's come back.
            assert_eq!(
                crate::storage::keychain::git_login("git-login:password:https://a@h").as_deref(),
                Some("tok")
            );
        });
    }

    #[test]
    fn a_sealed_backup_is_not_restored_unencrypted_into_a_plain_store() {
        with_isolated_data_dir(|| {
            use crate::storage::secret_store::StoreKind;
            write_live("data.json", &data_json(15));
            set_live_secret("sealed");
            crate::storage::keychain::change_store(StoreKind::Password, Some("first password"))
                .unwrap();
            let backup = create(BackupReason::Manual).unwrap();
            fs::remove_file(crate::storage::data_dir().join("secrets.json")).unwrap();
            crate::storage::secret_store::forget_unlocked();

            restore(&backup.name, Some("first password"), false).unwrap();
            assert!(!live("secrets.json").unwrap().contains("sealed"));
            assert_eq!(live_secret("c1").as_deref(), Some("sealed"));
        });
    }
    #[test]
    fn a_restore_never_writes_over_secrets_whose_keychain_is_only_unreachable() {
        with_isolated_data_dir(|| {
            use crate::storage::secret_store::StoreKind;
            write_live("data.json", &data_json(15));
            set_live_secret("old");
            let backup = create(BackupReason::Manual).unwrap();
            crate::storage::keychain::change_store(StoreKind::Keychain, None).unwrap();
            set_live_secret("newer");
            let sealed = live("secrets.json").unwrap();
            // A new run whose keyring is not up.
            crate::storage::secret_store::reset();
            crate::storage::secret_store::os_keychain::AVAILABLE
                .store(false, std::sync::atomic::Ordering::SeqCst);

            assert!(preview(&backup.name, None).is_err());
            assert!(restore(&backup.name, None, false).is_err());
            assert_eq!(live("secrets.json").unwrap(), sealed);
        });
    }
    #[test]
    fn a_keychain_backup_restores_without_its_secrets_where_the_keychain_is_unreachable() {
        with_isolated_data_dir(|| {
            use crate::storage::secret_store::StoreKind;
            write_live("data.json", &data_json(15));
            set_live_secret("theirs");
            crate::storage::keychain::change_store(StoreKind::Keychain, None).unwrap();
            let backup = create(BackupReason::Manual).unwrap();
            // This machine: a master password, and no keyring running.
            crate::storage::keychain::change_store(StoreKind::Password, Some("correct horse"))
                .unwrap();
            set_live_secret("mine");
            write_live("data.json", &data_json(20));
            crate::storage::secret_store::os_keychain::AVAILABLE
                .store(false, std::sync::atomic::Ordering::SeqCst);
            crate::storage::secret_store::clear_keychain_cache();

            assert!(preview(&backup.name, None).unwrap().secrets_unreadable);
            restore(&backup.name, None, false).unwrap();
            assert_eq!(live_secret("c1").as_deref(), Some("mine"));
            assert_eq!(crate::storage::load_data().unwrap().settings.font_size, 15);
        });
    }
    #[test]
    fn a_damaged_secrets_file_is_repaired_by_a_restore() {
        with_isolated_data_dir(|| {
            write_live("data.json", &data_json(15));
            set_live_secret("theirs");
            let backup = create(BackupReason::Manual).unwrap();
            for torn in [
                r#"{"c1":"pw"#,
                r#"{"ssix_secrets":1,"store":"keychain","nonce":"!!","data":"x"}"#,
            ] {
                write_live("secrets.json", torn);
                preview(&backup.name, None).unwrap();
                restore(&backup.name, None, false).unwrap();
                assert_eq!(live_secret("c1").as_deref(), Some("theirs"));
            }
        });
    }
    /// The copy a restore takes first keeps a damaged secrets file as it was: the
    /// rest of it can still be restored, keeping the secrets saved now.
    #[test]
    fn a_backup_with_damaged_secrets_restores_the_rest() {
        with_isolated_data_dir(|| {
            write_live("data.json", &data_json(15));
            set_live_secret("theirs");
            let backup = create(BackupReason::Manual).unwrap();
            for torn in [
                r#"{"c1":"pw"#,
                r#"{"ssix_secrets":1,"store":"keychain","nonce":"!!","data":"x"}"#,
            ] {
                write_live("data.json", &data_json(13));
                write_live("secrets.json", torn);
                let safety = restore(&backup.name, None, false).unwrap().unwrap();
                set_live_secret("mine");
                let diff = preview(&safety.name, None).unwrap();
                assert!(
                    diff.secrets_unreadable && !diff.secrets_need_password,
                    "{diff:?}"
                );
                for keep_secrets in [false, true] {
                    restore(&safety.name, None, keep_secrets).unwrap();
                    assert_eq!(crate::storage::load_data().unwrap().settings.font_size, 13);
                    assert_eq!(live_secret("c1").as_deref(), Some("mine"));
                    write_live("data.json", &data_json(15));
                }
            }
        });
    }

    #[test]
    fn a_restore_leaves_a_newer_versions_secrets_alone() {
        with_isolated_data_dir(|| {
            write_live("data.json", &data_json(15));
            set_live_secret("theirs");
            let backup = create(BackupReason::Manual).unwrap();
            let newer = r#"{"ssix_secrets":2,"store":"keychain","nonce":"","data":""}"#;
            write_live("secrets.json", newer);
            assert!(restore(&backup.name, None, false).is_err());
            assert_eq!(live("secrets.json").as_deref(), Some(newer));
        });
    }
    #[test]
    fn a_restore_leaves_a_newer_versions_new_store_alone() {
        with_isolated_data_dir(|| {
            write_live("data.json", &data_json(15));
            set_live_secret("theirs");
            let backup = create(BackupReason::Manual).unwrap();
            let newer = r#"{"ssix_secrets":2,"store":"fido2","sealed":"x"}"#;
            write_live("secrets.json", newer);
            assert!(restore(&backup.name, None, false).is_err());
            assert_eq!(live("secrets.json").as_deref(), Some(newer));
        });
    }

    #[test]
    fn a_damaged_master_password_file_is_repaired_by_a_restore() {
        with_isolated_data_dir(|| {
            use crate::storage::secret_store::StoreKind;
            write_live("data.json", &data_json(15));
            set_live_secret("theirs");
            crate::storage::keychain::change_store(StoreKind::Password, Some("correct horse"))
                .unwrap();
            let backup = create(BackupReason::Manual).unwrap();
            crate::storage::secret_store::forget_unlocked();
            let mut file: serde_json::Value =
                serde_json::from_str(&live("secrets.json").unwrap()).unwrap();
            file["nonce"] = "!!".into();
            write_live("secrets.json", &file.to_string());
            preview(&backup.name, None).unwrap();
            restore(&backup.name, Some("correct horse"), false).unwrap();
            assert_eq!(live_secret("c1").as_deref(), Some("theirs"));
        });
    }
    #[test]
    fn forget_keeps_a_backup_to_undo_it() {
        with_isolated_data_dir(|| {
            write_live("data.json", &data_json(15));
            set_live_secret("theirs");
            crate::storage::keychain::forget_all().unwrap();
            assert_eq!(live_secret("c1"), None);
            let kept = list()
                .unwrap()
                .backups
                .into_iter()
                .find(|b| b.reason == Some(BackupReason::BeforeForget))
                .expect("a backup taken before forgetting");
            restore(&kept.name, None, false).unwrap();
            assert_eq!(live_secret("c1").as_deref(), Some("theirs"));
        });
    }
}
