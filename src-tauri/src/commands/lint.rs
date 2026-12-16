use crate::commands::blocking;
use crate::error::CommandError;
use crate::lint::{check, LintFinding};

/// Mistakes in shell code being written. Reads the text given and nothing else.
#[tauri::command]
pub async fn lint_shell(source: String, shell: String) -> Result<Vec<LintFinding>, CommandError> {
    blocking(move || {
        let program = std::env::current_exe().map_err(|e| e.to_string())?;
        check(&program, &source, &shell)
    })
    .await
}
