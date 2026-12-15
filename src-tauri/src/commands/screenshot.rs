use crate::error::CommandError;
use std::path::Path;
use std::time::{SystemTime, UNIX_EPOCH};

use base64::{engine::general_purpose::STANDARD, Engine};

#[tauri::command]
pub async fn take_screenshot(image_data: String) -> Result<String, CommandError> {
    crate::commands::blocking(move || {
        let desktop =
            dirs::desktop_dir().ok_or_else(|| "Could not locate Desktop directory".to_string())?;
        take_screenshot_into_dir(&desktop, &image_data, SystemTime::now())
    })
    .await
}

fn take_screenshot_into_dir(
    dir: &Path,
    image_data: &str,
    now: SystemTime,
) -> Result<String, String> {
    // Strip the data-URL prefix if the caller included it.
    let b64 = image_data
        .strip_prefix("data:image/png;base64,")
        .unwrap_or(image_data);

    let bytes = STANDARD
        .decode(b64)
        .map_err(|e| format!("Failed to decode image: {}", e))?;

    std::fs::create_dir_all(dir)
        .map_err(|e| format!("Failed to create screenshot directory: {}", e))?;

    let ms = now
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64;
    let stamp = crate::storage::backup::timestamp(ms);
    // Never over an earlier file: two shots in one millisecond, or a clock set back.
    let path = (1..)
        .map(|n| match n {
            1 => dir.join(format!("ssix-screenshot-{stamp}.png")),
            n => dir.join(format!("ssix-screenshot-{stamp}-{n}.png")),
        })
        .find(|path| !path.exists())
        .expect("an unused name");

    // Route through atomic_write so a crash mid-write
    // can't leave a torn PNG on the user's Desktop. Screenshots are
    // user-visible artefacts; a half-written file would silently
    // corrupt the workflow ("why won't this image open?"). No mode
    // override needed — atomic_write defaults to the platform default
    // (0644 on Unix), which matches the previous fs::write behaviour.
    crate::storage::atomic_write(&path, &bytes, None)
        .map_err(|e| format!("Failed to write screenshot: {}", e))?;

    path.to_str()
        .map(|s| s.to_string())
        .ok_or_else(|| "Screenshot path contains invalid UTF-8".to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use base64::{engine::general_purpose::STANDARD, Engine};
    use std::fs;
    use std::time::Duration;

    const PNG_BYTES: &[u8] = &[
        0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44,
        0x52, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x02, 0x00, 0x00, 0x00, 0x90,
        0x77, 0x53, 0xde, 0x00, 0x00, 0x00, 0x0c, 0x49, 0x44, 0x41, 0x54, 0x08, 0xd7, 0x63, 0xf8,
        0xcf, 0xc0, 0x00, 0x00, 0x00, 0x02, 0x00, 0x01, 0xe2, 0x21, 0xbc, 0x33, 0x00, 0x00, 0x00,
        0x00, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82,
    ];

    fn png_b64() -> String {
        STANDARD.encode(PNG_BYTES)
    }

    #[test]
    fn take_screenshot_creates_directory_and_writes_file() {
        let base = std::env::temp_dir().join("ssix_screenshot_missing_dir");
        if base.exists() {
            fs::remove_dir_all(&base).unwrap();
        }
        let now = UNIX_EPOCH + Duration::from_secs(1713776400) + Duration::from_millis(42);
        let data_url = format!("data:image/png;base64,{}", png_b64());

        let path_str = take_screenshot_into_dir(&base, &data_url, now).unwrap();
        let expected = base.join("ssix-screenshot-20240422-090000-042.png");

        assert_eq!(expected.to_str().unwrap(), path_str);
        assert!(expected.exists());
        let on_disk = fs::read(&expected).unwrap();
        assert_eq!(on_disk, PNG_BYTES);

        fs::remove_dir_all(&base).unwrap();
    }

    #[test]
    fn a_second_screenshot_in_the_same_millisecond_keeps_the_first() {
        let base = std::env::temp_dir().join("ssix_screenshot_same_ms");
        let _ = fs::remove_dir_all(&base);
        let now = UNIX_EPOCH + Duration::from_secs(1713776400);
        let data_url = format!("data:image/png;base64,{}", png_b64());
        let first = take_screenshot_into_dir(&base, &data_url, now).unwrap();
        let second = take_screenshot_into_dir(&base, &data_url, now).unwrap();
        assert_ne!(first, second);
        assert!(Path::new(&first).exists() && Path::new(&second).exists());
        fs::remove_dir_all(&base).unwrap();
    }

    #[test]
    fn take_screenshot_rejects_invalid_base64() {
        let base = std::env::temp_dir().join("ssix_screenshot_invalid_b64");
        let err = take_screenshot_into_dir(&base, "notbase64", SystemTime::now()).unwrap_err();
        assert!(
            err.starts_with("Failed to decode image"),
            "unexpected error: {}",
            err
        );
    }
}
