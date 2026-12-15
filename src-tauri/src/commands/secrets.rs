//! Settings › Security and the unlock panel: where saved secrets are kept.
use crate::commands::blocking;
use crate::error::CommandError;
use crate::storage::keychain::{self, SecretsStatus};
use crate::storage::secret_store::StoreKind;

#[tauri::command]
pub async fn secrets_status() -> Result<SecretsStatus, CommandError> {
    blocking(keychain::status).await
}

/// Check the master password and keep its key until the app quits.
#[tauri::command]
pub async fn secrets_unlock(password: String) -> Result<SecretsStatus, CommandError> {
    blocking(move || {
        keychain::unlock(&password)?;
        // What waited for the secrets at launch (inline secrets of an old file).
        if let Err(e) = crate::storage::persist_migrations() {
            crate::logs::log_local(
                "warn",
                "migration",
                format!("Could not save the repaired data: {e}"),
            );
        }
        keychain::status()
    })
    .await
}

/// Seal the secrets with a (new) master password, or with the keychain.
#[tauri::command]
pub async fn secrets_change_store(
    store: StoreKind,
    password: Option<String>,
) -> Result<SecretsStatus, CommandError> {
    blocking(move || {
        keychain::change_store(store, password.as_deref())?;
        keychain::status()
    })
    .await
}

/// Remove every saved secret, for a lost master password.
#[tauri::command]
pub async fn secrets_forget_all() -> Result<SecretsStatus, CommandError> {
    blocking(|| {
        keychain::forget_all()?;
        keychain::status()
    })
    .await
}
