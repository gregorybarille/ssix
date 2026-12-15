//! How `secrets.json` is protected (see docs/secrets.md).
//!
//! The file is either the legacy plain map, or an envelope: the map as JSON,
//! sealed with AES-256-GCM under a key that comes from one of two places:
//!
//! * `keychain`: a random key kept in the OS keychain (Windows Credential
//!   Manager, the Secret Service on Linux, the macOS Keychain), one per data
//!   folder. Nothing to type; the default on Linux and Windows.
//! * `password`: a key derived from a master password with Argon2id. Asked once
//!   per launch; the default on macOS, where the keychain asks again after every
//!   update of an ad-hoc signed app.
//!
//! A master password key, once typed, lives in memory until the app quits.
//! Callers hold the secrets lock (`storage/keychain.rs`) around every read and write.
use aes_gcm::aead::{Aead, KeyInit};
use aes_gcm::{Aes256Gcm, Nonce};
use base64::engine::general_purpose::STANDARD;
use base64::Engine;
use rand_core::{OsRng, RngCore};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::sync::Mutex;
use zeroize::Zeroizing;

#[cfg(test)]
use ts_rs::TS;

/// Starts the error of anything that needs a secret while the master password
/// has not been typed in this run. `crate::error` turns it into an error code.
pub const LOCKED: &str = "SECRETS_LOCKED";
/// Starts the error of a restore whose secrets need the master password they
/// were saved under. `crate::error` turns it into an error code.
pub const BACKUP_LOCKED: &str = "BACKUP_SECRETS_LOCKED";
/// Starts the error of a file that will never open here: its keychain key is
/// gone, or it does not decrypt. Only such a file may be replaced by a restore;
/// a keychain that is only unreachable now is another error. `crate::error`
/// turns it into an error code.
pub const UNREADABLE: &str = "SECRETS_UNREADABLE";

const FORMAT: u32 = 1;
/// Argon2id at 64 MiB, 3 passes: about a third of a second on a laptop.
const M_COST: u32 = 64 * 1024;
const T_COST: u32 = 3;
const P_COST: u32 = 1;
/// Upper bounds for parameters read from a file (a hand edit, a backup from
/// elsewhere): at most 256 MiB and a few seconds per unlock.
const M_COST_MAX: u32 = 256 * 1024;
const T_COST_MAX: u32 = 8;
const P_COST_MAX: u32 = 4;
pub const PASSWORD_MIN: usize = 8;

#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Eq, Debug)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
#[serde(rename_all = "snake_case")]
pub enum StoreKind {
    /// The legacy file: readable by any program running as the user.
    Plain,
    Keychain,
    Password,
}

#[derive(Serialize, Deserialize, Clone, PartialEq, Eq, Debug)]
pub(crate) struct Kdf {
    salt: String,
    m_cost: u32,
    t_cost: u32,
    p_cost: u32,
}

#[derive(Serialize, Deserialize)]
struct Envelope {
    ssix_secrets: u32,
    store: StoreKind,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    kdf: Option<Kdf>,
    nonce: String,
    data: String,
}

type Key = Zeroizing<[u8; 32]>;

/// How a file was opened, and so how it is written back.
#[derive(Clone)]
pub(crate) enum Seal {
    Plain,
    Keychain(Key),
    Password { kdf: Kdf, key: Key },
}

/// The master password key typed in this run, with the parameters it was made with.
static UNLOCKED: Mutex<Option<(Kdf, Key)>> = Mutex::new(None);

fn unlocked() -> std::sync::MutexGuard<'static, Option<(Kdf, Key)>> {
    UNLOCKED.lock().unwrap_or_else(|e| e.into_inner())
}

pub(crate) fn forget_unlocked() {
    *unlocked() = None;
}

/// The keychain key read in this run, by data folder: the keychain is asked
/// once, so a Secret Service prompt never comes back at every connect.
static KEYCHAIN_KEY: Mutex<Option<(std::path::PathBuf, Key)>> = Mutex::new(None);
/// The keychain refused to keep a new key in this run (a locked collection):
/// not offered again until the next start.
static KEYCHAIN_REFUSED: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

fn keychain_key() -> Result<Option<Key>, String> {
    let dir = crate::storage::data_dir();
    let mut cached = KEYCHAIN_KEY.lock().unwrap_or_else(|e| e.into_inner());
    if let Some((_, key)) = cached.as_ref().filter(|(known, _)| *known == dir) {
        return Ok(Some(key.clone()));
    }
    let key = os_keychain::get_key()?;
    if let Some(key) = &key {
        *cached = Some((dir, key.clone()));
    }
    Ok(key)
}

/// Forget the cached keychain key, as a new run would.
#[cfg(test)]
pub(crate) fn clear_keychain_cache() {
    *KEYCHAIN_KEY.lock().unwrap_or_else(|e| e.into_inner()) = None;
}

pub(crate) fn note_keychain_refused() {
    KEYCHAIN_REFUSED.store(true, std::sync::atomic::Ordering::SeqCst);
}

/// Every key and flag this run holds, as at a start.
#[cfg(test)]
pub(crate) fn reset() {
    forget_unlocked();
    *KEYCHAIN_KEY.lock().unwrap_or_else(|e| e.into_inner()) = None;
    KEYCHAIN_REFUSED.store(false, std::sync::atomic::Ordering::SeqCst);
    os_keychain::AVAILABLE.store(true, std::sync::atomic::Ordering::SeqCst);
    os_keychain::REFUSE_WRITES.store(false, std::sync::atomic::Ordering::SeqCst);
}

/// What a new data folder is protected with on this system.
pub fn default_store() -> StoreKind {
    if cfg!(target_os = "macos") {
        StoreKind::Password
    } else {
        StoreKind::Keychain
    }
}

fn locked_error() -> String {
    format!("{LOCKED}: Saved passwords and keys are locked. Unlock them with your master password in Settings › Security.")
}

fn random<const N: usize>() -> [u8; N] {
    let mut bytes = [0u8; N];
    OsRng.fill_bytes(&mut bytes);
    bytes
}

fn derive(password: &str, kdf: &Kdf) -> Result<Key, String> {
    if kdf.m_cost > M_COST_MAX
        || kdf.t_cost > T_COST_MAX
        || kdf.p_cost == 0
        || kdf.p_cost > P_COST_MAX
    {
        return Err("The secrets file asks for key settings this app does not accept".to_string());
    }
    let salt = STANDARD.decode(&kdf.salt).map_err(|_| damaged("salt"))?;
    let params = argon2::Params::new(kdf.m_cost, kdf.t_cost, kdf.p_cost, Some(32))
        .map_err(|e| format!("The secrets file asks for unusable key settings: {e}"))?;
    let argon = argon2::Argon2::new(argon2::Algorithm::Argon2id, argon2::Version::V0x13, params);
    let mut key: Key = Zeroizing::new([0u8; 32]);
    argon
        .hash_password_into(password.as_bytes(), &salt, key.as_mut())
        .map_err(|e| format!("Could not derive the key: {e}"))?;
    Ok(key)
}

fn new_kdf() -> Kdf {
    Kdf {
        salt: STANDARD.encode(random::<16>()),
        m_cost: M_COST,
        t_cost: T_COST,
        p_cost: P_COST,
    }
}

fn encrypt(key: &Key, plain: &[u8]) -> Result<(String, String), String> {
    let cipher = Aes256Gcm::new_from_slice(key.as_ref()).map_err(|e| e.to_string())?;
    let nonce = random::<12>();
    let data = cipher
        .encrypt(Nonce::from_slice(&nonce), plain)
        .map_err(|_| "Could not encrypt the secrets".to_string())?;
    Ok((STANDARD.encode(nonce), STANDARD.encode(data)))
}

/// `None` when the key is not the one the file was sealed with (or the file was altered).
fn decrypt(key: &Key, envelope: &Envelope) -> Result<Option<Zeroizing<Vec<u8>>>, String> {
    let nonce = STANDARD
        .decode(&envelope.nonce)
        .ok()
        .filter(|n| n.len() == 12)
        .ok_or_else(|| damaged("nonce"))?;
    let data = STANDARD
        .decode(&envelope.data)
        .map_err(|_| damaged("data"))?;
    let cipher = Aes256Gcm::new_from_slice(key.as_ref()).map_err(|e| e.to_string())?;
    Ok(cipher
        .decrypt(Nonce::from_slice(&nonce), data.as_slice())
        .ok()
        .map(Zeroizing::new))
}

fn parse_map(bytes: &[u8]) -> Result<HashMap<String, String>, String> {
    serde_json::from_slice(bytes)
        .map_err(|e| format!("{UNREADABLE}: failed to parse secrets file: {e}"))
}

/// A file that cannot be read, so a restore may replace it.
fn damaged(part: &str) -> String {
    format!("{UNREADABLE}: The secrets file is damaged ({part})")
}

/// Whether a newer SSIX wrote this file: it is left alone, never replaced.
pub(crate) fn from_newer_version(bytes: &[u8]) -> bool {
    serde_json::from_slice::<serde_json::Value>(bytes)
        .ok()
        .and_then(|v| v.get("ssix_secrets")?.as_u64())
        .is_some_and(|format| format > u64::from(FORMAT))
}

/// The envelope, if `bytes` is one; `None` for the legacy plain map.
fn envelope_of(bytes: &[u8]) -> Result<Option<Envelope>, String> {
    let value: serde_json::Value = serde_json::from_slice(bytes)
        .map_err(|e| format!("{UNREADABLE}: failed to parse secrets file: {e}"))?;
    if value.get("ssix_secrets").is_none() {
        return Ok(None);
    }
    // Before the fields: a newer format may have others, and is never replaced.
    if from_newer_version(bytes) {
        return Err(format!(
            "The secrets file was written by a newer version of SSIX (format {})",
            value["ssix_secrets"]
        ));
    }
    let envelope: Envelope = serde_json::from_value(value)
        .map_err(|e| format!("{UNREADABLE}: failed to parse secrets file: {e}"))?;
    if envelope.ssix_secrets != FORMAT {
        return Err(damaged("format"));
    }
    match (envelope.store, &envelope.kdf) {
        (StoreKind::Plain, _) | (StoreKind::Password, None) => Err(damaged("store")),
        // Checked here, before any lock: a damaged file says so, and a restore
        // may replace it while its master password is not typed.
        (_, kdf) => {
            if kdf
                .as_ref()
                .is_some_and(|k| STANDARD.decode(&k.salt).is_err())
            {
                return Err(damaged("salt"));
            }
            if !STANDARD
                .decode(&envelope.nonce)
                .is_ok_and(|n| n.len() == 12)
            {
                return Err(damaged("nonce"));
            }
            if STANDARD.decode(&envelope.data).is_err() {
                return Err(damaged("data"));
            }
            Ok(Some(envelope))
        }
    }
}

/// Which store a file uses, read without opening it.
pub(crate) fn kind_of(bytes: Option<&[u8]>) -> Result<StoreKind, String> {
    match bytes {
        None => Ok(StoreKind::Plain),
        Some(bytes) => Ok(envelope_of(bytes)?.map_or(StoreKind::Plain, |e| e.store)),
    }
}

/// Whether the master password of this file has been typed in this run.
pub(crate) fn is_locked(bytes: Option<&[u8]>) -> Result<bool, String> {
    let Some(envelope) = bytes.map(envelope_of).transpose()?.flatten() else {
        return Ok(false);
    };
    Ok(envelope.store == StoreKind::Password
        && unlocked().as_ref().map(|(kdf, _)| kdf) != envelope.kdf.as_ref())
}

/// Read a secrets file (`None`: there is none yet), and how to write it back.
pub(crate) fn open(bytes: Option<&[u8]>) -> Result<(HashMap<String, String>, Seal), String> {
    let Some(bytes) = bytes else {
        return Ok((HashMap::new(), Seal::Plain));
    };
    let Some(envelope) = envelope_of(bytes)? else {
        return Ok((parse_map(bytes)?, Seal::Plain));
    };
    let seal = match envelope.store {
        StoreKind::Keychain => Seal::Keychain(keychain_key()?.ok_or_else(|| {
            format!(
                "{UNREADABLE}: The key of the saved secrets is missing from the system keychain, \
                 or the data folder moved. Move the folder back, restore a backup made under \
                 a master password or before encryption, or forget the saved secrets in \
                 Settings › Security."
            )
        })?),
        StoreKind::Password => {
            let kdf = envelope.kdf.clone().expect("checked in envelope_of");
            let key = match unlocked().as_ref() {
                Some((known, key)) if *known == kdf => key.clone(),
                _ => return Err(locked_error()),
            };
            Seal::Password { kdf, key }
        }
        StoreKind::Plain => unreachable!("refused in envelope_of"),
    };
    let key = match &seal {
        Seal::Keychain(key) | Seal::Password { key, .. } => key,
        Seal::Plain => unreachable!(),
    };
    let plain = decrypt(key, &envelope)?.ok_or_else(|| {
        format!(
            "{UNREADABLE}: The saved secrets could not be decrypted: the file was changed or \
             its key is not this one"
        )
    })?;
    Ok((parse_map(&plain)?, seal))
}

/// The bytes to write for `map` under `seal`.
pub(crate) fn seal(map: &HashMap<String, String>, seal: &Seal) -> Result<Vec<u8>, String> {
    let plain = Zeroizing::new(serde_json::to_vec(map).map_err(|e| e.to_string())?);
    let (store, kdf, key) = match seal {
        Seal::Plain => {
            return serde_json::to_vec_pretty(map).map_err(|e| e.to_string());
        }
        Seal::Keychain(key) => (StoreKind::Keychain, None, key),
        Seal::Password { kdf, key } => (StoreKind::Password, Some(kdf.clone()), key),
    };
    let (nonce, data) = encrypt(key, &plain)?;
    serde_json::to_vec_pretty(&Envelope {
        ssix_secrets: FORMAT,
        store,
        kdf,
        nonce,
        data,
    })
    .map_err(|e| e.to_string())
}

/// Check `password` against a file sealed with a master password, and keep
/// its key for this run.
pub(crate) fn unlock(bytes: Option<&[u8]>, password: &str) -> Result<(), String> {
    let envelope = bytes
        .map(envelope_of)
        .transpose()?
        .flatten()
        .filter(|e| e.store == StoreKind::Password)
        .ok_or_else(|| "The saved secrets are not protected by a master password".to_string())?;
    let kdf = envelope.kdf.clone().expect("checked in envelope_of");
    let key = derive(password, &kdf)?;
    if decrypt(&key, &envelope)?.is_none() {
        // AES-GCM cannot tell a wrong key from an altered file.
        return Err("That is not the master password, or the file was damaged".to_string());
    }
    *unlocked() = Some((kdf, key));
    Ok(())
}

/// A new seal protected by `password`; `adopt` it once the file is written.
pub(crate) fn password_seal(password: &str) -> Result<Seal, String> {
    if password.chars().count() < PASSWORD_MIN {
        return Err(format!(
            "The master password needs at least {PASSWORD_MIN} characters"
        ));
    }
    let kdf = new_kdf();
    let key = derive(password, &kdf)?;
    Ok(Seal::Password { kdf, key })
}

/// A seal under the keychain key of this data folder, made if there is none.
/// The key is read back once written, which catches a keychain that accepts a
/// write and drops it. It cannot catch one that keeps the key only until
/// logout (a session-only collection): docs/secrets.md names that risk.
pub(crate) fn keychain_seal() -> Result<Seal, String> {
    if let Some(key) = keychain_key()? {
        return Ok(Seal::Keychain(key));
    }
    let key: Key = Zeroizing::new(random::<32>());
    os_keychain::set_key(&key)?;
    match keychain_key()? {
        Some(back) if back == key => Ok(Seal::Keychain(key)),
        _ => Err("The system keychain did not keep the key".to_string()),
    }
}

pub(crate) fn keychain_available() -> bool {
    !KEYCHAIN_REFUSED.load(std::sync::atomic::Ordering::SeqCst) && os_keychain::available()
}

/// Keep a backup's master password key as the one typed in this run, when a
/// restore writes the secrets under it.
pub(crate) fn adopt(seal: &Seal) {
    if let Seal::Password { kdf, key } = seal {
        *unlocked() = Some((kdf.clone(), key.clone()));
    }
}

/// What a restore does with a backup's secrets file.
pub(crate) enum BackupSecrets {
    /// Readable: the map, and the seal the backup was made with.
    Map(HashMap<String, String>, Seal),
    /// Sealed with a key this machine does not have (another machine's keychain).
    Unreadable,
}

/// Open a backup's secrets file. A file sealed with a master password other
/// than the one typed in this run needs `password`; without it the error
/// starts with `BACKUP_LOCKED`.
pub(crate) fn open_backup(bytes: &[u8], password: Option<&str>) -> Result<BackupSecrets, String> {
    let Some(envelope) = envelope_of(bytes)? else {
        return Ok(BackupSecrets::Map(parse_map(bytes)?, Seal::Plain));
    };
    let key = match envelope.store {
        // Missing or unreachable: the restore keeps the live secrets either way,
        // so the backup's data still restores.
        StoreKind::Keychain => match keychain_key() {
            Ok(Some(key)) => key,
            _ => return Ok(BackupSecrets::Unreadable),
        },
        StoreKind::Password => {
            let kdf = envelope.kdf.as_ref().expect("checked in envelope_of");
            let known = unlocked()
                .as_ref()
                .filter(|(k, _)| k == kdf)
                .map(|(_, key)| key.clone());
            match (known, password) {
                (Some(key), _) => key,
                (None, Some(password)) => derive(password, kdf)?,
                (None, None) => {
                    return Err(format!(
                        "{BACKUP_LOCKED}: This backup's passwords were saved under another master password."
                    ))
                }
            }
        }
        StoreKind::Plain => unreachable!("refused in envelope_of"),
    };
    match decrypt(&key, &envelope)? {
        Some(plain) => {
            let seal = match (envelope.store, envelope.kdf) {
                (StoreKind::Password, Some(kdf)) => Seal::Password { kdf, key },
                _ => Seal::Keychain(key),
            };
            Ok(BackupSecrets::Map(parse_map(&plain)?, seal))
        }
        None if envelope.store == StoreKind::Password && password.is_some() => {
            Err("That is not the master password of this backup".to_string())
        }
        None => Ok(BackupSecrets::Unreadable),
    }
}

/// Whether `bytes` is a secrets file this build can read the shape of.
pub(crate) fn check_shape(bytes: &[u8]) -> Result<(), String> {
    match envelope_of(bytes)? {
        Some(_) => Ok(()),
        None => parse_map(bytes).map(|_| ()),
    }
}

/// The OS keychain entry that holds this data folder's key.
#[cfg(not(test))]
mod os_keychain {
    use super::Key;
    use keyring::v1::{Entry, Error};
    use zeroize::Zeroizing;

    const SERVICE: &str = "ssix";

    fn entry() -> Result<Entry, String> {
        // One key per data folder, so a test folder never touches the real one.
        let account = format!("secrets-key {}", crate::storage::data_dir().display());
        Entry::new(SERVICE, &account)
            .map_err(|e| format!("The system keychain is not available: {e}"))
    }

    /// shortcut: never on macOS, where the Keychain ties an item to the app's
    /// code signature and an ad-hoc signed build changes it with every update
    /// (docs/secrets.md). Offer it once releases carry a Developer ID signature.
    pub fn available() -> bool {
        !cfg!(target_os = "macos") && Entry::store_status().is_ok()
    }

    pub fn get_key() -> Result<Option<Key>, String> {
        // Never the macOS Keychain (see `available`), even for a file sealed
        // elsewhere: unreachable, not missing, so such a file is never replaced.
        if cfg!(target_os = "macos") {
            return Err("The system keychain is not used on macOS".to_string());
        }
        match entry()?.get_secret() {
            Ok(bytes) => {
                let bytes = Zeroizing::new(bytes);
                let key: [u8; 32] = bytes
                    .as_slice()
                    .try_into()
                    .map_err(|_| "The keychain entry of SSIX is not a key".to_string())?;
                Ok(Some(Zeroizing::new(key)))
            }
            Err(Error::NoEntry) => Ok(None),
            Err(e) => Err(format!(
                "Could not read the key from the system keychain: {e}"
            )),
        }
    }

    pub fn set_key(key: &Key) -> Result<(), String> {
        if cfg!(target_os = "macos") {
            return Err("The system keychain is not used on macOS".to_string());
        }
        entry()?
            .set_secret(key.as_ref())
            .map_err(|e| format!("Could not save the key in the system keychain: {e}"))
    }
}

/// A keychain in memory: unit tests never touch the real one.
#[cfg(test)]
pub(crate) mod os_keychain {
    use super::Key;
    use std::collections::HashMap;
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::Mutex;

    static KEYS: Mutex<Option<HashMap<String, Key>>> = Mutex::new(None);
    pub static AVAILABLE: AtomicBool = AtomicBool::new(true);
    /// Reachable, but refusing to store (a locked collection).
    pub static REFUSE_WRITES: AtomicBool = AtomicBool::new(false);

    fn account() -> String {
        crate::storage::data_dir().display().to_string()
    }

    pub fn available() -> bool {
        AVAILABLE.load(Ordering::SeqCst)
    }

    fn check() -> Result<(), String> {
        if available() {
            Ok(())
        } else {
            Err("The system keychain is not available: test".to_string())
        }
    }

    pub fn get_key() -> Result<Option<Key>, String> {
        check()?;
        let keys = KEYS.lock().unwrap_or_else(|e| e.into_inner());
        Ok(keys.as_ref().and_then(|k| k.get(&account()).cloned()))
    }

    pub fn set_key(key: &Key) -> Result<(), String> {
        check()?;
        if REFUSE_WRITES.load(Ordering::SeqCst) {
            return Err("Could not save the key in the system keychain: locked".to_string());
        }
        let mut keys = KEYS.lock().unwrap_or_else(|e| e.into_inner());
        keys.get_or_insert_with(HashMap::new)
            .insert(account(), key.clone());
        Ok(())
    }

    pub fn delete_key() -> Result<(), String> {
        check()?;
        let mut keys = KEYS.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(k) = keys.as_mut() {
            k.remove(&account());
        }
        // Gone from the keychain is gone from this run too.
        *super::KEYCHAIN_KEY
            .lock()
            .unwrap_or_else(|e| e.into_inner()) = None;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::storage::test_support::with_isolated_data_dir;

    #[test]
    fn a_keychain_backup_carrying_a_kdf_is_still_a_keychain_backup() {
        with_isolated_data_dir(|| {
            let Seal::Keychain(key) = keychain_seal().unwrap() else {
                panic!("not a keychain seal");
            };
            let map = HashMap::from([("c1".to_string(), "pw".to_string())]);
            let bytes = seal(&map, &Seal::Keychain(key)).unwrap();
            let mut envelope: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
            envelope["kdf"] = serde_json::to_value(new_kdf()).unwrap();
            let edited = serde_json::to_vec(&envelope).unwrap();
            match open_backup(&edited, None).unwrap() {
                BackupSecrets::Map(found, Seal::Keychain(_)) => assert_eq!(found, map),
                _ => panic!("expected the keychain seal"),
            }
        });
    }

    #[test]
    fn the_cached_keychain_key_belongs_to_its_data_folder() {
        with_isolated_data_dir(|| {
            keychain_seal().unwrap();
            assert!(keychain_key().unwrap().is_some());
            let other = crate::storage::data_dir().join("other");
            std::env::set_var("SSIX_DATA_DIR", &other);
            assert!(keychain_key().unwrap().is_none(), "another folder's key");
        });
    }
}
