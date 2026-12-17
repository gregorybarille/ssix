//! Saving what a terminal shows to a file on this computer.

use crate::error::CommandError;
use std::path::{Path, PathBuf};

use crate::commands::blocking;
use crate::storage::atomic_write;

/// Far more than a terminal holds (10,000 lines), so only a mistake is refused.
const MAX_OUTPUT_BYTES: usize = 64 * 1024 * 1024;

/// Writes a terminal's text to `path`, which the user picked in a save
/// dialog. Readable by its owner only, as a session log is: output can hold
/// secrets a command printed.
#[tauri::command]
pub async fn save_terminal_output(path: String, text: String) -> Result<(), CommandError> {
    blocking(move || write_output(Path::new(&path), &text)).await
}

fn write_output(path: &Path, text: &str) -> Result<(), String> {
    if text.len() > MAX_OUTPUT_BYTES {
        return Err("The output is too large to save".to_string());
    }
    if !path.is_absolute() {
        return Err("Choose where to save the output".to_string());
    }
    let target = through_link(path);
    atomic_write(&target, text.as_bytes(), Some(0o600))
        .map_err(|e| format!("Could not save the output: {}", reason(&e)))
}

/// A link picked in the dialog is saved through, to the file it points at,
/// not replaced by a file of its own.
pub(crate) fn through_link(path: &Path) -> PathBuf {
    let is_link = std::fs::symlink_metadata(path)
        .map(|meta| meta.file_type().is_symlink())
        .unwrap_or(false);
    if is_link {
        if let Ok(target) = std::fs::canonicalize(path) {
            return target;
        }
    }
    path.to_path_buf()
}

/// The system's reason, without the temporary file's path that `atomic_write`
/// names: "Permission denied (os error 13)".
fn reason(error: &str) -> &str {
    error.rsplit(": ").next().unwrap_or(error)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::commands::sftp::browse::TempDir;

    #[test]
    fn writes_the_text_and_replaces_a_file_already_there() {
        let dir = TempDir::new("output");
        let path = dir.0.join("out.txt");
        std::fs::write(&path, "old").unwrap();
        write_output(&path, "line 1\nline 2\n").unwrap();
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "line 1\nline 2\n");
    }

    #[cfg(unix)]
    #[test]
    fn only_its_owner_can_read_it() {
        use std::os::unix::fs::PermissionsExt;
        let dir = TempDir::new("output");
        let path = dir.0.join("out.txt");
        write_output(&path, "secret\n").unwrap();
        let mode = std::fs::metadata(&path).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode, 0o600);
    }

    #[cfg(unix)]
    #[test]
    fn saves_through_a_link_and_keeps_it() {
        let dir = TempDir::new("output");
        let real = dir.0.join("real.txt");
        let link = dir.0.join("link.txt");
        std::fs::write(&real, "old").unwrap();
        std::os::unix::fs::symlink(&real, &link).unwrap();
        write_output(&link, "new\n").unwrap();
        assert!(std::fs::symlink_metadata(&link)
            .unwrap()
            .file_type()
            .is_symlink());
        assert_eq!(std::fs::read_to_string(&real).unwrap(), "new\n");
    }

    #[test]
    fn refuses_a_relative_path_and_too_much_text() {
        assert!(write_output(Path::new("out.txt"), "x").is_err());
        let dir = TempDir::new("output");
        let big = "x".repeat(MAX_OUTPUT_BYTES + 1);
        assert!(write_output(&dir.0.join("big.txt"), &big).is_err());
        assert!(!dir.0.join("big.txt").exists());
    }

    #[test]
    fn says_why_without_the_temporary_file() {
        assert_eq!(
            reason("open temp file /x/.out.txt.tmp.1: Permission denied (os error 13)"),
            "Permission denied (os error 13)"
        );
        assert_eq!(reason("no colon"), "no colon");
    }

    #[cfg(unix)]
    #[test]
    fn a_folder_it_cannot_write_to_gives_the_reason() {
        use std::os::unix::fs::PermissionsExt;
        let dir = TempDir::new("output");
        let locked = dir.0.join("locked");
        std::fs::create_dir(&locked).unwrap();
        std::fs::set_permissions(&locked, std::fs::Permissions::from_mode(0o500)).unwrap();
        let result = write_output(&locked.join("out.txt"), "x");
        std::fs::set_permissions(&locked, std::fs::Permissions::from_mode(0o700)).unwrap();
        // Root writes anywhere: only check the wording when it was refused.
        if let Err(message) = result {
            assert!(
                message.starts_with("Could not save the output: "),
                "{message}"
            );
            assert!(!message.contains(".tmp"), "{message}");
        }
    }
}
