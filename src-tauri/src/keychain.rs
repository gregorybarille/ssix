/// Secret storage for SSIX.
///
/// Secrets (passwords and SSH key passphrases) are stored in
/// `~/.ssix/secrets.json` with permissions `0600` (owner read/write only).
/// This avoids macOS Keychain code-signature issues that make the `keyring`
/// crate unreliable for unsigned development builds.
///
/// The file is a flat JSON object mapping a string key to a string secret:
///   { "<credential_id>": "password", "<credential_id>:passphrase": "pp" }
use crate::models::{Credential, CredentialKind, CredentialSecrets};
use std::collections::HashMap;
use std::fs;
use std::path::PathBuf;
use std::sync::Mutex;

static SECRETS_LOCK: Mutex<()> = Mutex::new(());

pub(crate) fn secrets_path() -> PathBuf {
    crate::storage::data_dir().join("secrets.json")
}

/// Read the secrets file. Returns:
///   * `Ok(map)` on success (or empty map if the file simply doesn't exist).
///   * `Err(msg)` if the file exists but is unreadable or unparseable.
///
/// **Audit-4 C1:** previously this function returned `HashMap::new()` on any
/// read or parse error, which caused `with_secrets_mut` to atomically
/// overwrite `~/.ssix/secrets.json` with `{just_one_entry}` — destroying
/// every other credential's secret on a transient EIO, half-written file
/// after a crash, or any future format change. Errors are now propagated
/// so the caller refuses to save and the user sees a real failure.
fn load_secrets() -> Result<HashMap<String, String>, String> {
    let path = secrets_path();
    let content = match fs::read_to_string(&path) {
        Err(e) if crate::storage::is_no_file(&path, &e) => return Ok(HashMap::new()),
        read => read.map_err(|e| {
            crate::logs::log_local(
                "error",
                "secrets",
                format!("failed to read secrets file: {}", e),
            );
            format!("failed to read secrets file: {}", e)
        })?,
    };
    serde_json::from_str(&content).map_err(|e| {
        crate::logs::log_local(
            "error",
            "secrets",
            format!("failed to parse secrets file: {}", e),
        );
        format!(
            "failed to parse secrets file (refusing to save and overwrite existing entries): {}",
            e
        )
    })
}

fn save_secrets(secrets: &HashMap<String, String>) -> Result<(), String> {
    let path = secrets_path();
    let content = serde_json::to_string_pretty(secrets).map_err(|e| e.to_string())?;
    // Audit-3 P1#4: route through `atomic_write` so `secrets.json` cannot
    // be torn by a crash mid-write, and so the 0600 mode is applied to
    // the temp file BEFORE the secret payload is flushed (preventing a
    // brief world-readable window if a crash leaves the temp behind).
    crate::storage::atomic_write(&path, content.as_bytes(), Some(0o600))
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
/// **Audit-4 C1:** this function MUST refuse to save when the prior load
/// failed. Otherwise a transient read error would cause us to overwrite
/// `~/.ssix/secrets.json` with `{ just_one_entry }`, deleting every other
/// credential's secret silently.
fn with_secrets_mut(f: impl FnOnce(&mut HashMap<String, String>)) -> Result<(), String> {
    let _lock = lock_secrets_for_change();
    let mut secrets = load_secrets().map_err(|e| {
        format!(
            "Refusing to write secrets: prior load failed ({}). The secrets file may be corrupted; \
             back up ~/.ssix/secrets.json and retry. No data was modified.",
            e
        )
    })?;
    f(&mut secrets);
    save_secrets(&secrets)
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

fn secrets_of(map: &HashMap<String, String>, credential_id: &str) -> CredentialSecrets {
    CredentialSecrets {
        password: map.get(&password_key(credential_id)).cloned(),
        passphrase: map.get(&passphrase_key(credential_id)).cloned(),
        private_key: map.get(&private_key_key(credential_id)).cloned(),
    }
}

/// The file's entries for one credential.
fn entries_of(credential_id: &str, secrets: &CredentialSecrets) -> [(String, Option<String>); 3] {
    [
        (password_key(credential_id), secrets.password.clone()),
        (passphrase_key(credential_id), secrets.passphrase.clone()),
        (private_key_key(credential_id), secrets.private_key.clone()),
    ]
}

/// Read all secrets for a credential in one pass over the file.
pub fn snapshot_for_credential(credential_id: &str) -> Result<CredentialSecrets, String> {
    with_secrets(|s| secrets_of(s, credential_id))
}

/// Replace every secret for a credential in one atomic write: entries not
/// present in `secrets` are removed. Used for updates (so the old and new
/// values never coexist on disk) and for rolling back a failed save.
pub fn replace_for_credential(
    credential_id: &str,
    secrets: &CredentialSecrets,
) -> Result<(), String> {
    with_secrets_mut(|s| {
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

/// Keep only the entries of a credential `credentials` holds.
pub(crate) fn retain_owned_secrets(
    secrets: &mut HashMap<String, String>,
    credentials: &[Credential],
) {
    secrets.retain(|key, _| {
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
    let pk = password_key(credential_id);
    let ppk = passphrase_key(credential_id);
    let pkk = private_key_key(credential_id);
    if let Err(e) = with_secrets_mut(|s| {
        s.remove(&pk);
        s.remove(&ppk);
        s.remove(&pkk);
    }) {
        crate::logs::log_local(
            "warn",
            "secrets",
            format!("Could not delete the secrets of credential {credential_id}: {e}"),
        );
    }
}

/// Remove the entries of every credential `credentials` does not hold, and
/// write the file only if one went. Call with the data file locked, so no
/// save is between storing a new credential's secrets and its row.
pub(crate) fn drop_orphan_secrets(credentials: &[Credential]) -> Result<(), String> {
    let _lock = lock_secrets_for_change();
    let mut secrets = load_secrets()?;
    let before = secrets.len();
    retain_owned_secrets(&mut secrets, credentials);
    if secrets.len() == before {
        return Ok(());
    }
    save_secrets(&secrets)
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
    with_secrets(|s| enrich_from(cred, s))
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
            save_secrets(&HashMap::from([("theirs".to_string(), "b".to_string())])).unwrap();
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
}
