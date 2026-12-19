/// Secret storage for SSIX.
///
/// Secrets (passwords, SSH key passphrases, inline private keys) are stored in
/// `~/.ssix/secrets.json` with permissions `0600` (owner read/write only),
/// sealed as `storage/secret_store.rs` describes: under a key kept in the OS keychain,
/// or one derived from a master password. A file from an older version is a
/// plain map, read as it is and sealed by `ensure_protected`.
///
/// The map is a flat JSON object mapping a string key to a string secret:
///   { "<credential_id>": "password", "<credential_id>:passphrase": "pp" }
use crate::models::{Credential, CredentialKind, CredentialSecrets};
use crate::storage::secret_store::{self, Seal, StoreKind};
use std::collections::HashMap;
use std::fs;
use std::path::PathBuf;
use std::sync::Mutex;

static SECRETS_LOCK: Mutex<()> = Mutex::new(());

pub(crate) fn secrets_path() -> PathBuf {
    crate::storage::data_dir().join("secrets.json")
}

/// The secrets file's bytes, `None` when there is none yet. A read failure is
/// an error, never "no secrets": a save after it would replace
/// every other credential's secret.
fn read_secrets_file() -> Result<Option<Vec<u8>>, String> {
    let path = secrets_path();
    match fs::read(&path) {
        Ok(bytes) => Ok(Some(bytes)),
        Err(e) if crate::storage::is_no_file(&path, &e) => Ok(None),
        Err(e) => {
            crate::logs::log_local(
                "error",
                "secrets",
                format!("failed to read secrets file: {}", e),
            );
            Err(format!("failed to read secrets file: {}", e))
        }
    }
}

/// Read the secrets, and how to write them back. Fails (rather than returning
/// an empty map) when the file is unreadable, damaged or locked, so that no
/// caller saves over it.
fn load_sealed() -> Result<(HashMap<String, String>, Seal), String> {
    let bytes = read_secrets_file()?;
    secret_store::open(bytes.as_deref()).map_err(|e| {
        if !e.starts_with(secret_store::LOCKED) {
            crate::logs::log_local(
                "error",
                "secrets",
                format!("failed to open secrets file: {e}"),
            );
        }
        if e.contains("failed to parse") {
            format!("{e} (refusing to save and overwrite existing entries)")
        } else {
            e
        }
    })
}

fn load_secrets() -> Result<HashMap<String, String>, String> {
    #[cfg(test)]
    READS.with(|reads| reads.set(reads.get() + 1));
    load_sealed().map(|(map, _)| map)
}

#[cfg(test)]
thread_local! {
    /// Reads of the secrets file for a lookup on this thread, for tests that count them.
    pub(crate) static READS: std::cell::Cell<usize> = const { std::cell::Cell::new(0) };
}

#[cfg(test)]
thread_local! {
    /// Writes of the secrets file on this thread, for tests that count them.
    pub(crate) static SAVES: std::cell::Cell<usize> = const { std::cell::Cell::new(0) };
}

/// Write `secrets` under `seal`; the caller holds the secrets lock.
pub(crate) fn save_secrets(secrets: &HashMap<String, String>, seal: &Seal) -> Result<(), String> {
    #[cfg(test)]
    SAVES.with(|saves| saves.set(saves.get() + 1));
    let path = secrets_path();
    let content = secret_store::seal(secrets, seal)?;
    // Route through `atomic_write` so `secrets.json` cannot
    // be torn by a crash mid-write, and so the 0600 mode is applied to
    // the temp file BEFORE the secret payload is flushed.
    crate::storage::atomic_write(&path, &content, Some(0o600))
}

/// `SECRETS_LOCK`, then the lock another instance of the app takes for the
/// secrets file, as `data.json` and `known_hosts` have: every change reads the
/// whole file and writes it back, so two instances interleaving would each drop
/// the other's entry. Taken after the data lock where both are held.
fn lock_secrets_for_change() -> (std::sync::MutexGuard<'static, ()>, Option<fs::File>) {
    let guard = SECRETS_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    (
        guard,
        crate::storage::lock_across_instances(&secrets_path()),
    )
}

/// Run `f` while no other thread, nor another instance, can change the secrets file.
pub(crate) fn with_secrets_file_locked<T>(f: impl FnOnce() -> T) -> T {
    let _lock = lock_secrets_for_change();
    f()
}

/// Run `f` with an exclusive lock on the secrets file.
///
/// A read or parse failure is propagated rather than treated as "no
/// entries": otherwise a corrupt secrets file would surface as a baffling
/// "Password auth failed" instead of naming the real problem.
fn with_secrets<T>(f: impl FnOnce(&HashMap<String, String>) -> T) -> Result<T, String> {
    let _guard = SECRETS_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let secrets = load_secrets()?;
    Ok(f(&secrets))
}

/// Run `f` with an exclusive lock, then save the (possibly mutated) map.
///
/// This function MUST refuse to save when the prior load
/// failed. Otherwise a transient read error would cause us to overwrite
/// `~/.ssix/secrets.json` with `{ just_one_entry }`, deleting every other
/// credential's secret silently.
fn with_secrets_mut(f: impl FnOnce(&mut HashMap<String, String>)) -> Result<(), String> {
    let _lock = lock_secrets_for_change();
    let (mut secrets, seal) = load_sealed().map_err(|e| {
        // Locked is not damage: say only that, so the app can ask to unlock.
        if e.starts_with(secret_store::LOCKED) {
            return e;
        }
        format!(
            "Refusing to write secrets: prior load failed ({}). The secrets file may be corrupted; \
             back up ~/.ssix/secrets.json and retry. No data was modified.",
            e
        )
    })?;
    f(&mut secrets);
    save_secrets(&secrets, &seal)
}

fn password_key(credential_id: &str) -> String {
    credential_id.to_string()
}

fn passphrase_key(credential_id: &str) -> String {
    format!("{}:passphrase", credential_id)
}

fn private_key_key(credential_id: &str) -> String {
    format!("{}:private_key", credential_id)
}

/// An id SSIX never makes (it makes UUIDs), which would name another entry:
/// a Git login's, or with a `:` another credential's (`<id>:private_key` as a
/// password). A credential could then read, overwrite or delete it. One can
/// only come from a hand edit, a pull or a restore, and has no secrets here.
pub(crate) fn reserved(credential_id: &str) -> bool {
    // "git-login" itself too: its entries would be "git-login:password"…
    credential_id.contains(':') || credential_id == GIT_LOGIN_PREFIX.trim_end_matches(':')
}

fn secrets_of(map: &HashMap<String, String>, credential_id: &str) -> CredentialSecrets {
    if reserved(credential_id) {
        return CredentialSecrets::default();
    }
    CredentialSecrets {
        password: map.get(&password_key(credential_id)).cloned(),
        passphrase: map.get(&passphrase_key(credential_id)).cloned(),
        private_key: map.get(&private_key_key(credential_id)).cloned(),
    }
}

/// The file's entries for one credential: none for a `reserved` id.
fn entries_of(credential_id: &str, secrets: &CredentialSecrets) -> Vec<(String, Option<String>)> {
    if reserved(credential_id) {
        return Vec::new();
    }
    vec![
        (password_key(credential_id), secrets.password.clone()),
        (passphrase_key(credential_id), secrets.passphrase.clone()),
        (private_key_key(credential_id), secrets.private_key.clone()),
    ]
}

/// How many secrets the file holds, for tests that check none is left behind.
#[cfg(test)]
pub(crate) fn secret_count() -> usize {
    load_sealed().map_or(0, |(secrets, _)| secrets.len())
}

/// Read all secrets for a credential in one pass over the file.
pub fn snapshot_for_credential(credential_id: &str) -> Result<CredentialSecrets, String> {
    with_secrets(|s| secrets_of(s, credential_id))
}

/// `snapshot_for_credential` for several credentials, reading the file once.
pub(crate) fn snapshot_for_credentials(
    credential_ids: &[&str],
) -> Result<HashMap<String, CredentialSecrets>, String> {
    with_secrets(|s| {
        credential_ids
            .iter()
            .map(|id| (id.to_string(), secrets_of(s, id)))
            .collect()
    })
}

/// Replace every secret for a credential in one atomic write: entries not
/// present in `secrets` are removed. Used for updates (so the old and new
/// values never coexist on disk) and for rolling back a failed save.
pub fn replace_for_credential(
    credential_id: &str,
    secrets: &CredentialSecrets,
) -> Result<(), String> {
    replace_for_credentials(&[(credential_id, secrets)])
}

/// `replace_for_credential` for several credentials, in one write.
pub(crate) fn replace_for_credentials(
    credentials: &[(&str, &CredentialSecrets)],
) -> Result<(), String> {
    if credentials.iter().any(|(id, _)| reserved(id)) {
        return Err(
            "A credential id may not hold \":\" nor be \"git-login\": recreate this credential"
                .to_string(),
        );
    }
    with_secrets_mut(|s| {
        for (credential_id, secrets) in credentials {
            for (key, value) in entries_of(credential_id, secrets) {
                match value {
                    Some(v) if !v.is_empty() => {
                        s.insert(key, v);
                    }
                    _ => {
                        s.remove(&key);
                    }
                }
            }
        }
    })
}

/// What the Git Sync export writes in place of a password or passphrase.
pub(crate) const REDACTED: &str = "[redacted]";

/// What a `data.json` row holds in place of its placeholders.
fn inline_secrets(kind: &CredentialKind) -> CredentialSecrets {
    match kind {
        CredentialKind::Password { password } => CredentialSecrets {
            password: Some(password.clone()).filter(|p| !p.is_empty()),
            ..CredentialSecrets::default()
        },
        CredentialKind::SshKey {
            private_key,
            passphrase,
            ..
        } => CredentialSecrets {
            password: None,
            passphrase: passphrase.clone(),
            private_key: private_key.clone(),
        },
        CredentialKind::Agent { .. } => CredentialSecrets::default(),
    }
}

/// Copy the secrets legacy rows hold inline into the secrets file, in one
/// write, and blank those rows in `credentials` for the caller to save.
/// Returns whether any row changed. On an error the file is as it was and the
/// caller must drop `credentials`.
///
/// An entry already in the file wins: it is the same value when an earlier run
/// crashed before saving the rows, and otherwise it is the newer one.
pub(crate) fn move_inline_secrets(credentials: &mut [Credential]) -> Result<bool, String> {
    if credentials
        .iter()
        .all(|c| inline_secrets(&c.kind) == CredentialSecrets::default())
    {
        return Ok(false);
    }
    with_secrets_mut(|s| take_inline_secrets(credentials, s))?;
    Ok(true)
}

/// The in-memory half of `move_inline_secrets`: redact the rows and put their
/// secrets in `secrets` where its entry is empty. Also used by the restore
/// preview, on copies.
pub(crate) fn take_inline_secrets(
    credentials: &mut [Credential],
    secrets: &mut HashMap<String, String>,
) {
    for cred in credentials.iter_mut() {
        let inline = inline_secrets(&cred.kind);
        if inline == CredentialSecrets::default() {
            continue;
        }
        crate::commands::credentials::redact_secrets(cred);
        for (key, value) in entries_of(&cred.id, &inline) {
            // The marker leaves the row like a secret, and goes nowhere.
            if let Some(secret) = value.filter(|v| !v.is_empty() && v != REDACTED) {
                let stored = secrets.entry(key).or_default();
                if stored.is_empty() {
                    *stored = secret;
                }
            }
        }
    }
}

/// Starts the key of a login Git Sync remembered (`git_sync::askpass`): no credential's.
pub(crate) const GIT_LOGIN_PREFIX: &str = "git-login:";

/// A remembered Git login, `None` when there is none or the secrets cannot be read (locked).
pub(crate) fn git_login(key: &str) -> Option<String> {
    with_secrets(|s| s.get(key).cloned()).ok().flatten()
}

/// Why a Git login cannot be remembered now, `None` when it can.
pub(crate) fn git_logins_unavailable() -> Option<String> {
    match with_secrets(|_| ()) {
        Ok(()) => None,
        Err(e) if e.starts_with(secret_store::LOCKED) => Some(
            "Saved passwords are locked: unlock them in Settings › Security to remember a login."
                .to_string(),
        ),
        Err(_) => Some("Saved passwords cannot be read here: see Settings › Security.".to_string()),
    }
}

/// How many Git logins are remembered: their passwords, each with a user name or not.
pub(crate) fn git_login_count() -> Result<usize, String> {
    let passwords = format!("{GIT_LOGIN_PREFIX}password:");
    with_secrets(|s| s.keys().filter(|k| k.starts_with(&passwords)).count())
}

/// Forget every remembered Git login, in one write.
pub(crate) fn forget_git_logins() -> Result<(), String> {
    with_secrets_mut(|s| s.retain(|key, _| !key.starts_with(GIT_LOGIN_PREFIX)))
}

/// Save Git logins (`set`) and remove others (`remove`), in one write.
pub(crate) fn change_git_logins(set: &[(String, String)], remove: &[String]) -> Result<(), String> {
    with_secrets_mut(|s| {
        for key in remove {
            s.remove(key);
        }
        for (key, value) in set {
            s.insert(key.clone(), value.clone());
        }
    })
}

/// Keep only the entries of a credential `credentials` holds, and Git logins.
pub(crate) fn retain_owned_secrets(
    secrets: &mut HashMap<String, String>,
    credentials: &[Credential],
) {
    secrets.retain(|key, _| {
        if key.starts_with(GIT_LOGIN_PREFIX) {
            return true;
        }
        let id = key
            .strip_suffix(":passphrase")
            .or_else(|| key.strip_suffix(":private_key"))
            .unwrap_or(key);
        credentials.iter().any(|c| c.id == id)
    });
}

/// Delete all secret entries associated with a credential ID. A failure is
/// logged, and `drop_orphan_secrets` removes what is left at the next launch.
pub fn delete_all_for_credential(credential_id: &str) {
    delete_all_for_credentials(&[credential_id]);
}

/// `delete_all_for_credential` for several credentials, in one write.
pub(crate) fn delete_all_for_credentials(credential_ids: &[&str]) {
    let keys: Vec<String> = credential_ids
        .iter()
        .flat_map(|id| entries_of(id, &CredentialSecrets::default()))
        .map(|(key, _)| key)
        .collect();
    if keys.is_empty() {
        return;
    }
    if let Err(e) = with_secrets_mut(|s| {
        for key in &keys {
            s.remove(key);
        }
    }) {
        crate::logs::log_local(
            "warn",
            "secrets",
            format!(
                "Could not delete the secrets of credential {}: {e}",
                credential_ids.join(", ")
            ),
        );
    }
}

/// Remove the entries of every credential `credentials` does not hold, and
/// write the file only if one went. Call with the data file locked, so no
/// save is between storing a new credential's secrets and its row.
pub(crate) fn drop_orphan_secrets(credentials: &[Credential]) -> Result<(), String> {
    let _lock = lock_secrets_for_change();
    let (mut secrets, seal) = load_sealed()?;
    let before = secrets.len();
    retain_owned_secrets(&mut secrets, credentials);
    if secrets.len() == before {
        return Ok(());
    }
    save_secrets(&secrets, &seal)
}

/// How the saved secrets are kept, for Settings › Security.
#[derive(Debug, Clone, serde::Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
pub struct SecretsStatus {
    pub store: StoreKind,
    /// A master password protects them and has not been typed in this run.
    pub locked: bool,
    pub keychain_available: bool,
    /// What this system uses for a new data folder.
    pub default_store: StoreKind,
    /// Any secret is saved (or cannot be told: locked, or unreadable).
    pub has_secrets: bool,
    /// The file is encrypted and will not open here: its key is missing from
    /// the keychain (a keyring that was reset, a data folder from another
    /// machine), or it does not decrypt. Never set while `locked`.
    #[cfg_attr(test, ts(as = "Option<bool>", optional))]
    pub unreadable: bool,
}

/// Seal a plain file (an older version's, or none yet) with the keychain where
/// that is this system's default and the keychain works. A plain file stays
/// as it is otherwise: macOS waits for a master password to be chosen.
pub fn ensure_protected() -> Result<(), String> {
    let _lock = lock_secrets_for_change();
    let bytes = read_secrets_file()?;
    if secret_store::kind_of(bytes.as_deref())? != StoreKind::Plain
        || secret_store::default_store() != StoreKind::Keychain
        || !secret_store::keychain_available()
    {
        return Ok(());
    }
    let (secrets, _) = secret_store::open(bytes.as_deref())?;
    let seal = match secret_store::keychain_seal() {
        Ok(seal) => seal,
        Err(e) => {
            crate::logs::log_local("warn", "secrets", format!("Secrets stay unsealed: {e}"));
            // Not again this run: a locked keyring would ask at every status read,
            // and Settings offers a master password instead.
            secret_store::note_keychain_refused();
            return Ok(());
        }
    };
    save_secrets(&secrets, &seal)
}

pub fn status() -> Result<SecretsStatus, String> {
    if let Err(e) = ensure_protected() {
        crate::logs::log_local(
            "warn",
            "secrets",
            format!("Could not seal the secrets: {e}"),
        );
    }
    let _guard = SECRETS_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let bytes = read_secrets_file()?;
    let store = secret_store::kind_of(bytes.as_deref())?;
    let locked = secret_store::is_locked(bytes.as_deref())?;
    // Locked: unknown, and a sealed file is there for a reason. Unreadable
    // (the keychain lost its key): there is something to forget.
    let opened = (!locked).then(|| secret_store::open(bytes.as_deref()));
    let has_secrets = match &opened {
        None | Some(Err(_)) => true,
        Some(Ok((map, _))) => !map.is_empty(),
    };
    // Of an encrypted file only: a damaged unencrypted one is another matter,
    // and Settings would say "encrypted" of it.
    let unreadable = store != StoreKind::Plain
        && matches!(&opened, Some(Err(e)) if e.starts_with(secret_store::UNREADABLE));
    Ok(SecretsStatus {
        store,
        has_secrets,
        unreadable,
        locked,
        keychain_available: secret_store::keychain_available(),
        default_store: secret_store::default_store(),
    })
}

/// Type the master password: the secrets can be read until the app quits.
pub fn unlock(password: &str) -> Result<(), String> {
    let _guard = SECRETS_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let bytes = read_secrets_file()?;
    secret_store::unlock(bytes.as_deref(), password)
}

/// Seal the secrets in another store. They must be readable now: a locked
/// store is unlocked first. The keychain key is kept when leaving the
/// keychain, so backups sealed with it still restore.
pub fn change_store(target: StoreKind, password: Option<&str>) -> Result<(), String> {
    let _lock = lock_secrets_for_change();
    let (secrets, _) = load_sealed()?;
    let seal = match target {
        StoreKind::Password => {
            secret_store::password_seal(password.ok_or("A master password is needed")?)?
        }
        // Not where it is not offered: macOS, or a keychain that refused this run.
        StoreKind::Keychain if !secret_store::keychain_available() => {
            return Err("The system keychain is not available here".to_string())
        }
        StoreKind::Keychain => secret_store::keychain_seal()?,
        StoreKind::Plain => return Err("Secrets are not saved unprotected".to_string()),
    };
    save_secrets(&secrets, &seal)?;
    // Only now: a failed write leaves the old file, and the key that opens it.
    secret_store::adopt(&seal);
    Ok(())
}

/// Remove every saved secret, for a master password that is lost. The
/// credentials stay, without their passwords and keys. The keychain key stays:
/// backups sealed with it must still restore.
pub fn forget_all() -> Result<(), String> {
    let newer = || -> Result<(), String> {
        if read_secrets_file()?.is_some_and(|b| secret_store::from_newer_version(&b)) {
            return Err("The secrets file was written by a newer version of SSIX: \
                        use that version, or remove the file yourself"
                .to_string());
        }
        Ok(())
    };
    // Before the backup too: this version could not restore that one.
    newer()?;
    // A copy first: the key may only be out of reach (another folder path, a
    // closed keyring). Before the secrets lock: a backup takes the data lock first.
    if secrets_path().exists() && crate::storage::data_dir().join("data.json").exists() {
        crate::storage::backup::create(crate::storage::backup::BackupReason::BeforeForget)
            .map_err(|e| format!("Could not back up the saved passwords first: {e}"))?;
    }
    let _lock = lock_secrets_for_change();
    newer()?;
    let path = secrets_path();
    match fs::remove_file(&path) {
        Ok(()) => {}
        Err(e) if crate::storage::is_no_file(&path, &e) => {}
        Err(e) => return Err(format!("Could not remove the secrets file: {e}")),
    }
    secret_store::forget_unlocked();
    Ok(())
}

/// The seal the live file was written with, for a restore to write under.
pub(crate) fn live_seal() -> Result<Seal, String> {
    load_sealed().map(|(_, seal)| seal)
}

fn enrich_from(cred: &mut Credential, secrets: &HashMap<String, String>) {
    apply_secrets(cred, &secrets_of(secrets, &cred.id));
}

/// Fill the placeholders in `cred.kind` from `found`, without touching the
/// secrets file.
fn apply_secrets(cred: &mut Credential, found: &CredentialSecrets) {
    match &cred.kind {
        CredentialKind::Password { password } if password.is_empty() => {
            if let Some(pw) = &found.password {
                cred.kind = CredentialKind::Password {
                    password: pw.clone(),
                };
            }
        }
        CredentialKind::SshKey {
            private_key_path,
            private_key,
            passphrase,
        } => {
            cred.kind = CredentialKind::SshKey {
                private_key_path: private_key_path.clone(),
                private_key: private_key.clone().or_else(|| found.private_key.clone()),
                passphrase: passphrase.clone().or_else(|| found.passphrase.clone()),
            };
        }
        _ => {}
    }
}

/// Fill in a credential's secrets from the secrets file.
///
/// The JSON data file stores empty-string placeholders for passwords and
/// `None` for passphrases / inline keys. One read of the file serves all
/// three lookups. Backend-only: the result must never be returned over IPC
/// (see `commands::credentials::redact_secrets`).
pub fn enrich_credential(cred: &mut Credential) -> Result<(), String> {
    // An agent login has no secret here: it must not wait for a master password.
    if matches!(cred.kind, CredentialKind::Agent { .. }) {
        return Ok(());
    }
    match with_secrets(|s| enrich_from(cred, s)) {
        // A key file with no passphrase needs nothing from the store, whether
        // it is locked or cannot be read (its keychain key gone).
        Err(_) if is_unencrypted_key_file(cred) => Ok(()),
        result => result,
    }
}

/// An OpenSSH key file that opens without a passphrase. Other formats (PEM)
/// count as needing one: they wait for the unlock.
fn is_unencrypted_key_file(cred: &Credential) -> bool {
    let CredentialKind::SshKey {
        private_key_path: Some(path),
        private_key: None,
        ..
    } = &cred.kind
    else {
        return false;
    };
    crate::ssh::read_key_head(&crate::ssh_config::expand_home(path))
        .and_then(|text| ssh_key::PrivateKey::from_openssh(&text).ok())
        .is_some_and(|key| !key.is_encrypted())
}

/// A credential's saved secrets; an agent credential has none, so it is
/// readable while a master password is not typed.
pub fn snapshot_of(cred: &Credential) -> Result<CredentialSecrets, String> {
    if matches!(cred.kind, CredentialKind::Agent { .. }) {
        return Ok(CredentialSecrets::default());
    }
    snapshot_for_credential(&cred.id)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::CredentialKind;
    use crate::storage::test_support::with_isolated_data_dir;

    #[test]
    fn secrets_path_honors_ssix_data_dir_env_override() {
        // Sibling of crate::storage::data_dir tests — secrets must
        // live alongside data.json in the override directory so E2E
        // runs are fully isolated from `~/.ssix`.
        crate::storage::test_support::with_isolated_data_dir(|| {
            let dir = std::path::PathBuf::from(std::env::var("SSIX_DATA_DIR").unwrap());
            assert_eq!(secrets_path(), dir.join("secrets.json"));
        });
    }

    /// Another instance holding the secrets lock is in the middle of its own
    /// read, change and write. A write here made from what the file held before
    /// would drop the entry that instance is adding.
    #[test]
    fn a_change_waits_for_another_instance_and_keeps_what_it_wrote() {
        let password = |value: &str| CredentialSecrets {
            password: Some(value.to_string()),
            ..CredentialSecrets::default()
        };
        with_isolated_data_dir(|| {
            let other_instance =
                crate::storage::lock_across_instances(&secrets_path()).expect("a lock");
            let (done, finished) = std::sync::mpsc::channel();
            let change = std::thread::spawn(move || {
                replace_for_credential("mine", &password("a")).unwrap();
                done.send(()).unwrap();
            });
            assert!(
                finished
                    .recv_timeout(std::time::Duration::from_millis(200))
                    .is_err(),
                "the change did not wait"
            );
            // What the other instance saves before it lets go of the lock.
            save_secrets(
                &HashMap::from([("theirs".to_string(), "b".to_string())]),
                &Seal::Plain,
            )
            .unwrap();
            drop(other_instance);
            finished
                .recv_timeout(std::time::Duration::from_secs(10))
                .unwrap();
            change.join().unwrap();
            assert_eq!(snapshot_for_credential("theirs").unwrap(), password("b"));
            assert_eq!(snapshot_for_credential("mine").unwrap(), password("a"));
        });
    }

    fn make_password_cred(id: &str, password: &str) -> Credential {
        Credential {
            id: id.to_string(),
            name: "test".to_string(),
            username: "user".to_string(),
            kind: CredentialKind::Password {
                password: password.to_string(),
            },
            is_private: false,
        }
    }

    fn make_ssh_key_cred(id: &str, passphrase: Option<&str>) -> Credential {
        Credential {
            id: id.to_string(),
            name: "key-test".to_string(),
            username: "user".to_string(),
            kind: CredentialKind::SshKey {
                private_key_path: Some("/home/user/.ssh/id_rsa".to_string()),
                private_key: None,
                passphrase: passphrase.map(str::to_string),
            },
            is_private: false,
        }
    }

    #[test]
    fn enrich_credential_keeps_non_empty_password() {
        with_isolated_data_dir(|| {
            let mut cred = make_password_cred("id-1", "already-set");
            enrich_credential(&mut cred).unwrap();
            if let CredentialKind::Password { password } = &cred.kind {
                assert_eq!(password, "already-set");
            } else {
                panic!("unexpected kind");
            }
        });
    }

    #[test]
    fn enrich_credential_keeps_existing_passphrase() {
        with_isolated_data_dir(|| {
            let mut cred = make_ssh_key_cred("id-2", Some("existing-pp"));
            enrich_credential(&mut cred).unwrap();
            if let CredentialKind::SshKey { passphrase, .. } = &cred.kind {
                assert_eq!(passphrase.as_deref(), Some("existing-pp"));
            } else {
                panic!("unexpected kind");
            }
        });
    }

    #[test]
    fn enrich_credential_empty_password_stays_empty_when_no_entry() {
        with_isolated_data_dir(|| {
            let mut cred = make_password_cred(
                "ssix-test-no-entry-da7e3f8c-8e1b-4a2d-9b3e-1234567890ab",
                "",
            );
            enrich_credential(&mut cred).unwrap();
            if let CredentialKind::Password { password } = &cred.kind {
                assert!(
                    password.is_empty(),
                    "password should stay empty when no entry exists"
                );
            } else {
                panic!("unexpected CredentialKind variant after enrich");
            }
        });
    }

    fn store(id: &str, secrets: CredentialSecrets) {
        replace_for_credential(id, &secrets).unwrap();
    }

    /// A Git Sync snapshot used as `data.json` holds the export's marker, not
    /// a secret: the row loses it, and nothing is stored in its place.
    #[test]
    fn the_snapshot_marker_is_never_moved_in_as_a_secret() {
        with_isolated_data_dir(|| {
            let mut creds = vec![
                make_password_cred("pw", REDACTED),
                make_ssh_key_cred("key", Some(REDACTED)),
            ];

            assert!(move_inline_secrets(&mut creds).unwrap());

            assert!(load_secrets().unwrap().is_empty());
            for cred in &mut creds {
                enrich_credential(cred).unwrap();
            }
            assert!(
                matches!(&creds[0].kind, CredentialKind::Password { password } if password.is_empty())
            );
            assert!(matches!(
                &creds[1].kind,
                CredentialKind::SshKey {
                    passphrase: None,
                    ..
                }
            ));
        });
    }

    #[test]
    fn store_and_retrieve_each_secret_kind() {
        with_isolated_data_dir(|| {
            let id = "ssix-test-store-da7e3f8c";
            let all = CredentialSecrets {
                password: Some("hunter2".into()),
                passphrase: Some("mypassphrase".into()),
                private_key: Some("INLINE-KEY".into()),
            };
            store(id, all.clone());
            assert_eq!(snapshot_for_credential(id).unwrap(), all);
            // Another credential's entries are untouched and invisible here.
            assert_eq!(
                snapshot_for_credential("someone-else").unwrap(),
                CredentialSecrets::default()
            );
        });
    }

    #[test]
    fn delete_all_removes_every_entry() {
        with_isolated_data_dir(|| {
            let id = "ssix-test-delete-all-da7e3f8c";
            store(
                id,
                CredentialSecrets {
                    password: Some("pw".into()),
                    passphrase: Some("pp".into()),
                    private_key: Some("key-data".into()),
                },
            );
            delete_all_for_credential(id);
            assert_eq!(
                snapshot_for_credential(id).unwrap(),
                CredentialSecrets::default()
            );
        });
    }

    #[test]
    fn replace_drops_empty_values() {
        with_isolated_data_dir(|| {
            let id = "ssix-test-empty-da7e3f8c";
            store(
                id,
                CredentialSecrets {
                    password: Some(String::new()),
                    passphrase: None,
                    private_key: Some("k".into()),
                },
            );
            let snap = snapshot_for_credential(id).unwrap();
            assert!(snap.password.is_none(), "empty password must not be stored");
            assert_eq!(snap.private_key.as_deref(), Some("k"));
        });
    }

    #[test]
    fn enrich_credential_loads_inline_private_key_from_secrets() {
        with_isolated_data_dir(|| {
            let id = "ssix-test-enrich-pk-da7e3f8c";
            store(
                id,
                CredentialSecrets {
                    private_key: Some("SECRET-KEY-BODY".into()),
                    ..CredentialSecrets::default()
                },
            );
            let mut cred = Credential {
                id: id.to_string(),
                name: "k".to_string(),
                username: "u".to_string(),
                kind: CredentialKind::SshKey {
                    private_key_path: None,
                    private_key: None,
                    passphrase: None,
                },
                is_private: false,
            };
            enrich_credential(&mut cred).unwrap();
            delete_all_for_credential(id);
            if let CredentialKind::SshKey { private_key, .. } = &cred.kind {
                assert_eq!(private_key.as_deref(), Some("SECRET-KEY-BODY"));
            } else {
                panic!("unexpected kind");
            }
        });
    }

    #[test]
    fn replace_for_credential_swaps_all_entries_atomically_and_snapshot_reads_them() {
        with_isolated_data_dir(|| {
            let id = "ssix-test-replace-da7e3f8c";
            store(
                id,
                CredentialSecrets {
                    password: Some("old-pw".into()),
                    passphrase: Some("old-pp".into()),
                    private_key: None,
                },
            );

            let next = CredentialSecrets {
                password: None,
                passphrase: Some("new-pp".into()),
                private_key: Some("KEY".into()),
            };
            replace_for_credential(id, &next).unwrap();

            let snap = snapshot_for_credential(id).unwrap();
            assert_eq!(snap, next, "old password gone, new entries present");

            // Restoring the previous snapshot is the rollback path.
            replace_for_credential(
                id,
                &CredentialSecrets {
                    password: Some("old-pw".into()),
                    passphrase: Some("old-pp".into()),
                    private_key: None,
                },
            )
            .unwrap();
            let restored = snapshot_for_credential(id).unwrap();
            assert_eq!(restored.password.as_deref(), Some("old-pw"));
            assert!(restored.private_key.is_none());
        });
    }

    #[test]
    fn corrupt_secrets_file_is_reported_not_treated_as_empty() {
        with_isolated_data_dir(|| {
            let path = secrets_path();
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(&path, b"{ not json").unwrap();
            let err = snapshot_for_credential("anything").unwrap_err();
            assert!(err.contains("parse"), "got: {}", err);
            let mut cred = make_password_cred("x", "");
            assert!(enrich_credential(&mut cred).is_err());
        });
    }

    fn pw(value: &str) -> CredentialSecrets {
        CredentialSecrets {
            password: Some(value.into()),
            ..Default::default()
        }
    }

    fn raw() -> String {
        fs::read_to_string(secrets_path()).unwrap()
    }

    #[test]
    fn the_keychain_store_seals_the_file_and_reads_it_back() {
        with_isolated_data_dir(|| {
            replace_for_credential("c1", &pw("hunter2")).unwrap();
            change_store(StoreKind::Keychain, None).unwrap();
            assert!(!raw().contains("hunter2"), "{}", raw());
            assert_eq!(status().unwrap().store, StoreKind::Keychain);
            // A later write keeps the seal.
            replace_for_credential("c2", &pw("swordfish")).unwrap();
            assert!(!raw().contains("swordfish"));
            assert_eq!(snapshot_for_credential("c1").unwrap(), pw("hunter2"));
            assert_eq!(snapshot_for_credential("c2").unwrap(), pw("swordfish"));
        });
    }

    #[test]
    fn a_master_password_locks_reads_and_writes_until_it_is_typed() {
        with_isolated_data_dir(|| {
            replace_for_credential("c1", &pw("hunter2")).unwrap();
            change_store(StoreKind::Password, Some("correct horse")).unwrap();
            assert!(!raw().contains("hunter2"));
            assert!(!status().unwrap().locked, "typed in this run");

            secret_store::forget_unlocked();
            let sealed = raw();
            assert!(status().unwrap().locked);
            let err = snapshot_for_credential("c1").unwrap_err();
            assert!(err.starts_with(secret_store::LOCKED), "{err}");
            let err = replace_for_credential("c2", &pw("x")).unwrap_err();
            assert!(err.starts_with(secret_store::LOCKED), "{err}");
            assert_eq!(raw(), sealed, "a locked write changes nothing");

            let err = unlock("wrong horse").unwrap_err();
            assert!(err.contains("not the master password"), "{err}");
            unlock("correct horse").unwrap();
            assert_eq!(snapshot_for_credential("c1").unwrap(), pw("hunter2"));
        });
    }

    #[test]
    fn a_short_master_password_is_refused_and_the_file_kept() {
        with_isolated_data_dir(|| {
            replace_for_credential("c1", &pw("hunter2")).unwrap();
            let before = raw();
            assert!(change_store(StoreKind::Password, Some("short")).is_err());
            assert_eq!(raw(), before);
        });
    }

    #[test]
    fn an_altered_sealed_file_is_an_error_not_an_empty_store() {
        with_isolated_data_dir(|| {
            replace_for_credential("c1", &pw("hunter2")).unwrap();
            change_store(StoreKind::Keychain, None).unwrap();
            let mut envelope: serde_json::Value = serde_json::from_str(&raw()).unwrap();
            let data = envelope["data"].as_str().unwrap().to_string();
            let flipped = if data.starts_with('A') { "B" } else { "A" };
            envelope["data"] = format!("{flipped}{}", &data[1..]).into();
            fs::write(secrets_path(), envelope.to_string()).unwrap();
            assert!(snapshot_for_credential("c1").is_err());
            assert!(replace_for_credential("c2", &pw("x")).is_err());
        });
    }

    #[test]
    fn key_settings_a_hand_edit_inflates_are_refused() {
        with_isolated_data_dir(|| {
            replace_for_credential("c1", &pw("hunter2")).unwrap();
            change_store(StoreKind::Password, Some("correct horse")).unwrap();
            secret_store::forget_unlocked();
            let mut envelope: serde_json::Value = serde_json::from_str(&raw()).unwrap();
            envelope["kdf"]["m_cost"] = (64u32 * 1024 * 1024).into();
            fs::write(secrets_path(), envelope.to_string()).unwrap();
            let err = unlock("correct horse").unwrap_err();
            assert!(err.contains("does not accept"), "{err}");
        });
    }

    #[test]
    fn forgetting_removes_the_secrets_and_keeps_the_keychain_key() {
        with_isolated_data_dir(|| {
            replace_for_credential("c1", &pw("hunter2")).unwrap();
            change_store(StoreKind::Keychain, None).unwrap();
            forget_all().unwrap();
            assert!(!secrets_path().exists());
            // Kept: backups sealed with it must still restore.
            assert!(secret_store::os_keychain::get_key().unwrap().is_some());
            assert_eq!(
                snapshot_for_credential("c1").unwrap(),
                CredentialSecrets::default()
            );
        });
    }

    #[test]
    fn an_old_plain_file_is_sealed_where_the_keychain_is_the_default() {
        with_isolated_data_dir(|| {
            replace_for_credential("c1", &pw("hunter2")).unwrap();
            ensure_protected().unwrap();
            let sealed = !raw().contains("hunter2");
            assert_eq!(sealed, secret_store::default_store() == StoreKind::Keychain);
            assert_eq!(snapshot_for_credential("c1").unwrap(), pw("hunter2"));
        });
    }

    #[test]
    fn without_a_keychain_an_old_plain_file_stays_readable() {
        with_isolated_data_dir(|| {
            replace_for_credential("c1", &pw("hunter2")).unwrap();
            secret_store::os_keychain::AVAILABLE.store(false, std::sync::atomic::Ordering::SeqCst);
            ensure_protected().unwrap();
            assert!(raw().contains("hunter2"));
            assert!(change_store(StoreKind::Keychain, None).is_err());
            assert_eq!(snapshot_for_credential("c1").unwrap(), pw("hunter2"));
        });
    }

    #[test]
    fn an_agent_credential_resolves_while_the_store_is_locked() {
        with_isolated_data_dir(|| {
            replace_for_credential("c1", &pw("hunter2")).unwrap();
            change_store(StoreKind::Password, Some("correct horse")).unwrap();
            secret_store::forget_unlocked();
            let mut agent = Credential {
                id: "a1".into(),
                name: "a1".into(),
                username: "u".into(),
                kind: serde_json::from_value(serde_json::json!({"type": "agent"})).unwrap(),
                is_private: false,
            };
            enrich_credential(&mut agent).unwrap();
            let mut password = Credential {
                id: "c1".into(),
                kind: CredentialKind::Password {
                    password: String::new(),
                },
                ..agent
            };
            let err = enrich_credential(&mut password).unwrap_err();
            assert!(err.starts_with(secret_store::LOCKED), "{err}");
        });
    }

    fn key_file(passphrase: Option<&str>) -> String {
        use rand_core::OsRng;
        let mut key = ssh_key::PrivateKey::random(&mut OsRng, ssh_key::Algorithm::Ed25519).unwrap();
        if let Some(pp) = passphrase {
            key = key.encrypt(&mut OsRng, pp).unwrap();
        }
        let path = crate::storage::data_dir().join(format!("id-{}", passphrase.is_some()));
        fs::write(
            &path,
            key.to_openssh(ssh_key::LineEnding::LF).unwrap().as_bytes(),
        )
        .unwrap();
        path.display().to_string()
    }

    #[test]
    fn an_unencrypted_key_file_resolves_while_locked_and_an_encrypted_one_waits() {
        with_isolated_data_dir(|| {
            replace_for_credential("c1", &pw("hunter2")).unwrap();
            change_store(StoreKind::Password, Some("correct horse")).unwrap();
            secret_store::forget_unlocked();
            let cred = |path: String| Credential {
                id: "k1".into(),
                name: "k1".into(),
                username: "u".into(),
                kind: CredentialKind::SshKey {
                    private_key_path: Some(path),
                    private_key: None,
                    passphrase: None,
                },
                is_private: false,
            };
            enrich_credential(&mut cred(key_file(None))).unwrap();
            let err = enrich_credential(&mut cred(key_file(Some("pp")))).unwrap_err();
            assert!(err.starts_with(secret_store::LOCKED), "{err}");
        });
    }

    /// A key path from an import or a pull may name a pipe: opening it would
    /// block Connect for good while the store is locked.
    #[cfg(unix)]
    #[test]
    fn a_key_path_that_is_a_pipe_waits_for_the_unlock_without_blocking() {
        with_isolated_data_dir(|| {
            replace_for_credential("c1", &pw("hunter2")).unwrap();
            change_store(StoreKind::Password, Some("correct horse")).unwrap();
            secret_store::forget_unlocked();
            let fifo = crate::storage::data_dir().join("pipe");
            let made = std::process::Command::new("mkfifo")
                .arg(&fifo)
                .status()
                .unwrap();
            assert!(made.success());
            let mut cred = Credential {
                id: "k1".into(),
                name: "k1".into(),
                username: "u".into(),
                kind: CredentialKind::SshKey {
                    private_key_path: Some(fifo.display().to_string()),
                    private_key: None,
                    passphrase: None,
                },
                is_private: false,
            };
            let (tx, rx) = std::sync::mpsc::channel();
            std::thread::spawn(move || tx.send(enrich_credential(&mut cred)).unwrap());
            let answer = rx.recv_timeout(std::time::Duration::from_secs(5));
            // Let a blocked open return, so the test thread does not outlive the folder;
            // without a reader, a non-blocking open fails at once instead of waiting.
            {
                use std::os::unix::fs::OpenOptionsExt;
                let _ = (std::fs::OpenOptions::new().write(true))
                    .custom_flags(libc::O_NONBLOCK)
                    .open(&fifo);
            }
            let err = answer.expect("Connect blocked on a pipe").unwrap_err();
            assert!(err.starts_with(secret_store::LOCKED), "{err}");
        });
    }

    #[test]
    fn an_unencrypted_key_file_resolves_when_the_keychain_key_cannot_be_had() {
        let cred = |path: String| Credential {
            id: "k1".into(),
            name: "k1".into(),
            username: "u".into(),
            kind: CredentialKind::SshKey {
                private_key_path: Some(path),
                private_key: None,
                passphrase: None,
            },
            is_private: false,
        };
        // The keychain is gone (no Secret Service in this session).
        with_isolated_data_dir(|| {
            replace_for_credential("c1", &pw("hunter2")).unwrap();
            change_store(StoreKind::Keychain, None).unwrap();
            secret_store::reset(); // a new start, which holds no key yet
            secret_store::os_keychain::AVAILABLE.store(false, std::sync::atomic::Ordering::SeqCst);
            enrich_credential(&mut cred(key_file(None))).unwrap();
            assert!(enrich_credential(&mut cred(key_file(Some("pp")))).is_err());
        });
        // The keychain answers, without the key (a keyring that was reset).
        with_isolated_data_dir(|| {
            replace_for_credential("c1", &pw("hunter2")).unwrap();
            change_store(StoreKind::Keychain, None).unwrap();
            assert!(!status().unwrap().unreadable);
            secret_store::os_keychain::delete_key().unwrap();
            enrich_credential(&mut cred(key_file(None))).unwrap();
            assert!(enrich_credential(&mut cred(key_file(Some("pp")))).is_err());
            // Settings says so, in place of "encrypted, with the key in the keychain".
            let status = status().unwrap();
            assert!(status.unreadable && status.has_secrets && !status.locked);
            assert_eq!(status.store, StoreKind::Keychain);
        });
    }

    #[test]
    fn a_keychain_that_refuses_the_key_is_not_offered_again_this_run() {
        with_isolated_data_dir(|| {
            replace_for_credential("c1", &pw("hunter2")).unwrap();
            secret_store::os_keychain::REFUSE_WRITES
                .store(true, std::sync::atomic::Ordering::SeqCst);
            let status = status().unwrap();
            assert_eq!(status.store, StoreKind::Plain);
            assert_eq!(snapshot_for_credential("c1").unwrap(), pw("hunter2"));
            if secret_store::default_store() == StoreKind::Keychain {
                // The seal at start failed: Settings offers a master password instead.
                assert!(!status.keychain_available);
            }
            assert!(change_store(StoreKind::Keychain, None).is_err());
            assert!(raw().contains("hunter2"), "a refused move changes nothing");
        });
    }
    #[test]
    fn the_keychain_store_is_refused_where_it_is_not_offered() {
        with_isolated_data_dir(|| {
            replace_for_credential("c1", &pw("hunter2")).unwrap();
            let before = raw();
            secret_store::note_keychain_refused();
            assert!(change_store(StoreKind::Keychain, None).is_err());
            assert_eq!(raw(), before);
        });
    }
    #[cfg(unix)]
    #[test]
    fn a_master_password_change_that_cannot_be_written_keeps_the_store_open() {
        use std::os::unix::fs::PermissionsExt;
        with_isolated_data_dir(|| {
            replace_for_credential("c1", &pw("hunter2")).unwrap();
            change_store(StoreKind::Password, Some("first password")).unwrap();
            let dir = crate::storage::data_dir();
            fs::set_permissions(&dir, fs::Permissions::from_mode(0o500)).unwrap();
            let failed = change_store(StoreKind::Password, Some("second password"));
            fs::set_permissions(&dir, fs::Permissions::from_mode(0o700)).unwrap();
            assert!(failed.is_err());
            assert!(
                !status().unwrap().locked,
                "the first password still opens the file"
            );
            assert_eq!(snapshot_for_credential("c1").unwrap(), pw("hunter2"));
        });
    }
    #[test]
    fn forget_leaves_a_file_from_a_newer_version_alone() {
        with_isolated_data_dir(|| {
            let newer = r#"{"ssix_secrets":2,"store":"keychain","nonce":"","data":""}"#;
            fs::create_dir_all(crate::storage::data_dir()).unwrap();
            fs::write(secrets_path(), newer).unwrap();
            fs::write(crate::storage::data_dir().join("data.json"), "{}").unwrap();
            assert!(forget_all().is_err());
            assert_eq!(fs::read_to_string(secrets_path()).unwrap(), newer);
            // Refused before any backup: one this version could not restore.
            assert!(crate::storage::backup::list().unwrap().backups.is_empty());
        });
    }
    #[test]
    fn a_torn_file_refuses_a_save_and_says_why() {
        with_isolated_data_dir(|| {
            fs::create_dir_all(crate::storage::data_dir()).unwrap();
            fs::write(secrets_path(), r#"{"c1":"pw"#).unwrap();
            let e = replace_for_credential("c2", &pw("x")).unwrap_err();
            assert!(e.contains("refusing to save"), "{e}");
            assert_eq!(fs::read_to_string(secrets_path()).unwrap(), r#"{"c1":"pw"#);
        });
    }

    /// A remembered Git login belongs to no credential: the cleanup at launch keeps it.
    #[test]
    fn git_logins_survive_the_orphan_cleanup() {
        with_isolated_data_dir(|| {
            let key = format!("{GIT_LOGIN_PREFIX}password:https://alice@git.example");
            change_git_logins(
                &[(key.clone(), "tok".into()), ("gone".into(), "pw".into())],
                &[],
            )
            .unwrap();
            drop_orphan_secrets(&[]).unwrap();
            assert_eq!(git_login(&key).as_deref(), Some("tok"));
            assert!(git_login("gone").is_none());
            change_git_logins(&[], std::slice::from_ref(&key)).unwrap();
            assert!(git_login(&key).is_none());
        });
    }

    /// A credential whose id names a Git login's entry (from a pull, a restore
    /// or a hand edit) can neither read, overwrite nor delete that login.
    #[test]
    fn a_credential_id_cannot_reach_a_git_login() {
        with_isolated_data_dir(|| {
            let key = format!("{GIT_LOGIN_PREFIX}password:https://alice@git.example");
            change_git_logins(&[(key.clone(), "tok".into())], &[]).unwrap();
            assert!(snapshot_for_credential(&key).unwrap().password.is_none());
            let other = CredentialSecrets {
                password: Some("attacker".into()),
                ..CredentialSecrets::default()
            };
            assert!(replace_for_credential(&key, &other).is_err());
            // Nor the id "git-login", whose entries would start "git-login:" too.
            assert!(replace_for_credential("git-login", &other).is_err());
            assert_eq!(git_login_count().unwrap(), 1);
            delete_all_for_credential(&key);
            assert_eq!(git_login(&key).as_deref(), Some("tok"));
            let mut rows = vec![Credential {
                id: key.clone(),
                name: "synced".into(),
                username: "u".into(),
                kind: CredentialKind::Password {
                    password: "inline".into(),
                },
                is_private: false,
            }];
            forget_git_logins().unwrap();
            assert_eq!(git_login_count().unwrap(), 0);
            change_git_logins(&[(key.clone(), "tok".into())], &[]).unwrap();
            move_inline_secrets(&mut rows).unwrap();
            assert_eq!(git_login(&key).as_deref(), Some("tok"));
            assert_eq!(git_login_count().unwrap(), 1);
        });
    }
}
