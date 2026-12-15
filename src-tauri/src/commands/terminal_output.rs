//! Saving what a terminal shows to a file on this computer.

use std::path::Path;

use crate::commands::blocking;
use crate::storage::atomic_write;

/// Far more than a terminal holds (10,000 lines), so only a mistake is refused.
const MAX_OUTPUT_BYTES: usize = 64 * 1024 * 1024;

/// Writes a terminal's text to `path`, which the user picked in a save
/// dialog. Readable by its owner only, as a session log is: output can hold
/// secrets a command printed.
#[tauri::command]
pub async fn save_terminal_output(path: String, text: String) -> Result<(), String> {
    blocking(move || write_output(Path::new(&path), &text)).await
}

fn write_output(path: &Path, text: &str) -> Result<(), String> {
    if text.len() > MAX_OUTPUT_BYTES {
        return Err("The output is too large to save".to_string());
    }
    if !path.is_absolute() {
        return Err("Choose where to save the output".to_string());
    }
    atomic_write(path, text.as_bytes(), Some(0o600))
        .map_err(|e| format!("Could not save the output: {e}"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    /// A folder of its own under the system's temp folder, removed after.
    struct TempDir(PathBuf);
    impl TempDir {
        fn new() -> Self {
            let dir = std::env::temp_dir().join(format!("ssix-output-{}", uuid::Uuid::new_v4()));
            std::fs::create_dir_all(&dir).unwrap();
            TempDir(dir)
        }
        fn path(&self) -> &Path {
            &self.0
        }
    }
    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn writes_the_text_and_replaces_a_file_already_there() {
        let dir = TempDir::new();
        let path = dir.path().join("out.txt");
        std::fs::write(&path, "old").unwrap();
        write_output(&path, "line 1\nline 2\n").unwrap();
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "line 1\nline 2\n");
    }

    #[cfg(unix)]
    #[test]
    fn only_its_owner_can_read_it() {
        use std::os::unix::fs::PermissionsExt;
        let dir = TempDir::new();
        let path = dir.path().join("out.txt");
        write_output(&path, "secret\n").unwrap();
        let mode = std::fs::metadata(&path).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode, 0o600);
    }

    #[test]
    fn refuses_a_relative_path_and_too_much_text() {
        assert!(write_output(Path::new("out.txt"), "x").is_err());
        let dir = TempDir::new();
        let big = "x".repeat(MAX_OUTPUT_BYTES + 1);
        assert!(write_output(&dir.path().join("big.txt"), &big).is_err());
        assert!(!dir.path().join("big.txt").exists());
    }
}
