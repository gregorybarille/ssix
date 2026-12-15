//! "Check for updates": ask GitHub for the latest stable release and compare it
//! with this build. Nothing is downloaded or installed; the user gets a link.
//! This is the app's only request to the internet, and it sends nothing about
//! the user: see `docs/features.md`.

use crate::commands::blocking;
use crate::error::CommandError;
use serde::{Deserialize, Serialize};
use std::time::Duration;
#[cfg(test)]
use ts_rs::TS;

/// GitHub leaves drafts and pre-releases out of "latest".
const LATEST_RELEASE_API: &str = "https://api.github.com/repos/gregorybarille/ssix/releases/latest";
/// Where a release page must be, so the link offered can only open a release.
const RELEASES_PAGE: &str = "https://github.com/gregorybarille/ssix/releases/";
/// Release notes can be long; About shows the start.
const NOTES_MAX_CHARS: usize = 4000;

#[derive(Debug, Serialize, PartialEq)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
pub struct UpdateCheck {
    /// This build's version.
    pub current: String,
    /// The latest stable release.
    pub latest: String,
    /// Whether `latest` is newer than `current`.
    pub newer: bool,
    /// The latest release's page on GitHub.
    pub url: String,
    /// Its release notes, cut to the first few thousand characters.
    pub notes: String,
}

#[derive(Deserialize)]
struct Release {
    tag_name: String,
    html_url: String,
    #[serde(default)]
    body: Option<String>,
    #[serde(default)]
    draft: bool,
    #[serde(default)]
    prerelease: bool,
}

fn version_of(text: &str, what: &str) -> Result<semver::Version, String> {
    semver::Version::parse(text.trim().trim_start_matches('v'))
        .map_err(|_| format!("{} is not a version: {}", what, text))
}

/// What GitHub answered, compared with `current`.
fn interpret(current: &str, answer: &str) -> Result<UpdateCheck, String> {
    let release: Release = serde_json::from_str(answer)
        .map_err(|_| "GitHub's answer could not be read".to_string())?;
    if release.draft || release.prerelease {
        return Err("GitHub named a release that is not stable".to_string());
    }
    let latest = version_of(&release.tag_name, "The latest release")?;
    let running = version_of(current, "This build")?;
    let url = if release.html_url.starts_with(RELEASES_PAGE) {
        release.html_url
    } else {
        format!("{}latest", RELEASES_PAGE)
    };
    let notes: String = release
        .body
        .unwrap_or_default()
        .chars()
        .take(NOTES_MAX_CHARS)
        .collect();
    Ok(UpdateCheck {
        current: running.to_string(),
        newer: latest > running,
        latest: latest.to_string(),
        url,
        notes,
    })
}

fn fetch_latest() -> Result<String, String> {
    use ureq::tls::{RootCerts, TlsConfig, TlsProvider};
    let agent: ureq::Agent = ureq::Agent::config_builder()
        .timeout_global(Some(Duration::from_secs(15)))
        // The system's certificates, so a company root CA installed on the machine is trusted.
        .tls_config(
            TlsConfig::builder()
                .provider(TlsProvider::NativeTls)
                .root_certs(RootCerts::PlatformVerifier)
                .build(),
        )
        .build()
        .into();
    agent
        .get(LATEST_RELEASE_API)
        // GitHub requires a user agent; this one names the app, not the user.
        .header("User-Agent", "ssix-update-check")
        .header("Accept", "application/vnd.github+json")
        .call()
        .map_err(|e| format!("Could not reach GitHub: {}", e))?
        .body_mut()
        .read_to_string()
        .map_err(|e| format!("Could not read GitHub's answer: {}", e))
}

#[tauri::command]
pub async fn check_for_update() -> Result<UpdateCheck, CommandError> {
    blocking(|| interpret(env!("CARGO_PKG_VERSION"), &fetch_latest()?)).await
}

#[cfg(test)]
mod tests {
    use super::*;

    fn answer(tag: &str, url: &str) -> String {
        serde_json::json!({
            "tag_name": tag,
            "html_url": url,
            "body": "Fixed: things",
            "draft": false,
            "prerelease": false,
        })
        .to_string()
    }

    #[test]
    fn a_newer_release_is_offered_with_its_page_and_notes() {
        let page = "https://github.com/gregorybarille/ssix/releases/tag/v1.10.0";
        let check = interpret("1.9.2", &answer("v1.10.0", page)).unwrap();
        // Compared as versions: 1.10.0 is newer than 1.9.2, though not as text.
        assert_eq!(
            check,
            UpdateCheck {
                current: "1.9.2".into(),
                latest: "1.10.0".into(),
                newer: true,
                url: page.into(),
                notes: "Fixed: things".into(),
            }
        );
    }

    #[test]
    fn the_same_or_an_older_release_is_not_newer() {
        let page = "https://github.com/gregorybarille/ssix/releases/tag/v1.1.0";
        assert!(!interpret("1.1.0", &answer("v1.1.0", page)).unwrap().newer);
        assert!(!interpret("1.2.0", &answer("v1.1.0", page)).unwrap().newer);
    }

    #[test]
    fn a_link_elsewhere_is_replaced_by_the_releases_page() {
        let check = interpret("1.0.0", &answer("v2.0.0", "https://evil.example/ssix")).unwrap();
        assert_eq!(
            check.url,
            "https://github.com/gregorybarille/ssix/releases/latest"
        );
    }

    #[test]
    fn refuses_what_is_not_a_stable_release() {
        let page = "https://github.com/gregorybarille/ssix/releases/tag/x";
        assert!(interpret("1.0.0", &answer("nightly", page)).is_err());
        assert!(interpret("1.0.0", "not json").is_err());
        let pre = serde_json::json!({"tag_name": "v2.0.0", "html_url": page, "prerelease": true});
        assert!(interpret("1.0.0", &pre.to_string()).is_err());
    }

    #[test]
    fn long_notes_are_cut() {
        let body = "é".repeat(NOTES_MAX_CHARS + 10);
        let json =
            serde_json::json!({"tag_name": "v9.0.0", "html_url": RELEASES_PAGE, "body": body});
        assert_eq!(
            interpret("1.0.0", &json.to_string())
                .unwrap()
                .notes
                .chars()
                .count(),
            NOTES_MAX_CHARS
        );
    }

    /// By hand only (not `live_`, which CI runs): it asks the real GitHub.
    #[test]
    #[ignore]
    fn github_names_a_stable_release() {
        let check = interpret("0.0.1", &fetch_latest().unwrap()).unwrap();
        assert!(check.newer, "{:?}", check);
        assert!(check.url.starts_with(RELEASES_PAGE), "{:?}", check);
    }
}
