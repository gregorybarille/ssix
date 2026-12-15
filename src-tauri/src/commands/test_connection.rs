//! "Test" in the connection form: sign in with what the form holds, then
//! disconnect, without saving anything first. See `docs/features.md`.

use crate::commands::blocking;
use crate::commands::connections::check_host;
use crate::commands::ssh::resolve_endpoint;
use crate::error::CommandError;
use crate::ssh::{open_authenticated_session_via, AuthMethod, Endpoint};
use serde::{Deserialize, Serialize};
use std::time::Instant;
#[cfg(test)]
use ts_rs::TS;

/// How the tested server is signed in to: a saved credential, or what the
/// form's Password or SSH Key tab holds, which is not saved yet.
#[derive(Deserialize)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum TestAuth {
    Credential {
        credential_id: String,
    },
    Password {
        username: String,
        password: String,
    },
    Key {
        username: String,
        key_path: String,
        #[serde(default)]
        #[cfg_attr(test, ts(optional))]
        passphrase: Option<String>,
    },
}

/// Never prints a password or passphrase, whatever logs it.
impl std::fmt::Debug for TestAuth {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            TestAuth::Credential { credential_id } => f
                .debug_struct("Credential")
                .field("credential_id", credential_id)
                .finish(),
            TestAuth::Password { username, .. } => f
                .debug_struct("Password")
                .field("username", username)
                .field("password", &"<redacted>")
                .finish(),
            TestAuth::Key {
                username, key_path, ..
            } => f
                .debug_struct("Key")
                .field("username", username)
                .field("key_path", key_path)
                .field("passphrase", &"<redacted>")
                .finish(),
        }
    }
}

/// The jump host a jump connection goes through, signed in with its own saved
/// credential, as its shell is.
#[derive(Debug, Deserialize)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
pub struct TestJumpHost {
    pub host: String,
    pub port: u16,
    pub credential_id: String,
}

#[derive(Debug, Deserialize)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
pub struct TestConnectionInput {
    /// The SSH server signed in to: the host of a direct connection, the
    /// target of a jump connection, the SSH server of a forward.
    pub host: String,
    pub port: u16,
    pub auth: TestAuth,
    #[serde(default)]
    #[cfg_attr(test, ts(optional))]
    pub jump_host: Option<TestJumpHost>,
    /// Reaches the jump host when there is one, the server otherwise.
    #[serde(default)]
    #[cfg_attr(test, ts(optional))]
    pub proxy_command: Option<String>,
    /// The server's key is checked under this name.
    #[serde(default)]
    #[cfg_attr(test, ts(optional))]
    pub host_key_alias: Option<String>,
}

#[derive(Debug, Serialize)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
pub struct TestConnectionResult {
    /// From the first byte sent to a signed-in session.
    #[cfg_attr(test, ts(type = "number"))]
    pub elapsed_ms: u64,
}

/// The jump host (if any) and the server a test signs in to, as a shell on the
/// same connection would. Checks the form's values as a save does.
fn test_route(input: &TestConnectionInput) -> Result<(Option<Endpoint>, Endpoint), String> {
    // Trimmed as a save trims them.
    let host = input.host.trim();
    check_host("Host", host)?;
    let alias = input
        .host_key_alias
        .as_deref()
        .map(str::trim)
        .filter(|a| !a.is_empty());
    if let Some(alias) = alias {
        check_host("Host key alias", alias)?;
    }
    let proxy = input
        .proxy_command
        .as_deref()
        .map(str::trim)
        .filter(|c| !c.is_empty());
    if let Some(command) = proxy {
        crate::ssh::proxy::validate(command)?;
    }
    let ports = std::iter::once(input.port).chain(input.jump_host.as_ref().map(|j| j.port));
    if ports.into_iter().any(|p| p == 0) {
        return Err("Port must be between 1 and 65535".to_string());
    }

    let needs_data = matches!(input.auth, TestAuth::Credential { .. }) || input.jump_host.is_some();
    let credentials = if needs_data {
        crate::storage::load_data()?.credentials
    } else {
        Vec::new()
    };

    let target = match &input.auth {
        TestAuth::Credential { credential_id } => {
            resolve_endpoint(&credentials, host, input.port, credential_id)?
        }
        TestAuth::Password { username, password } => Endpoint {
            host: crate::ssh_config::host_name_of(host)?,
            port: input.port,
            username: required_username(username)?,
            auth: AuthMethod::Password(password.clone()),
            proxy_command: None,
            host_key_alias: None,
        },
        TestAuth::Key {
            username,
            key_path,
            passphrase,
        } => {
            let path = key_path.trim();
            if path.is_empty() {
                return Err("Private key path is required".to_string());
            }
            Endpoint {
                host: crate::ssh_config::host_name_of(host)?,
                port: input.port,
                username: required_username(username)?,
                auth: AuthMethod::Key {
                    // Typed as in a saved credential, so `~/` is expanded the same way.
                    path: crate::ssh_config::expand_home(path),
                    passphrase: passphrase.clone().filter(|p| !p.is_empty()),
                },
                proxy_command: None,
                host_key_alias: None,
            }
        }
    }
    .recorded_as(alias);

    let gateway = match &input.jump_host {
        Some(jump) => {
            let jump_host = jump.host.trim();
            check_host("Jump host", jump_host)?;
            Some(
                resolve_endpoint(&credentials, jump_host, jump.port, &jump.credential_id)?
                    .through(proxy),
            )
        }
        None => None,
    };
    let target = if gateway.is_some() {
        target
    } else {
        target.through(proxy)
    };
    Ok((gateway, target))
}

fn required_username(username: &str) -> Result<String, String> {
    let username = username.trim();
    crate::commands::credentials::check_username(username)?;
    Ok(username.to_string())
}

fn test_connection(input: &TestConnectionInput) -> Result<TestConnectionResult, String> {
    let (gateway, target) = test_route(input)?;
    let started = Instant::now();
    let session = open_authenticated_session_via(gateway.as_ref(), &target, 0, None)?;
    let elapsed_ms = started.elapsed().as_millis() as u64;
    // Best effort: the test has its answer, a failed goodbye changes nothing.
    let _ = session.disconnect(None, "SSIX connection test", None);
    Ok(TestConnectionResult { elapsed_ms })
}

/// Sign in with the form's values, then disconnect. Nothing is saved, except a
/// first-seen host key, which is recorded as a first connect would.
#[tauri::command]
pub async fn ssh_test_connection(
    input: TestConnectionInput,
) -> Result<TestConnectionResult, CommandError> {
    blocking(move || test_connection(&input)).await
}

#[cfg(test)]
mod tests {
    use super::*;

    fn password_input(host: &str, port: u16) -> TestConnectionInput {
        TestConnectionInput {
            host: host.to_string(),
            port,
            auth: TestAuth::Password {
                username: "alice".to_string(),
                password: "secret".to_string(),
            },
            jump_host: None,
            proxy_command: None,
            host_key_alias: None,
        }
    }

    #[test]
    fn a_password_test_goes_straight_to_the_host_with_the_typed_login() {
        let mut input = password_input("example.com", 2222);
        input.proxy_command = Some(" nc %h %p ".to_string());
        input.host_key_alias = Some("prod-db".to_string());
        let (gateway, target) = test_route(&input).unwrap();
        assert!(gateway.is_none());
        assert_eq!(target.addr(), "example.com:2222");
        assert_eq!(target.username, "alice");
        assert!(matches!(target.auth, AuthMethod::Password(ref p) if p == "secret"));
        assert_eq!(target.proxy_command.as_deref(), Some("nc %h %p"));
        assert_eq!(target.host_key_alias.as_deref(), Some("prod-db"));
    }

    #[test]
    fn hosts_are_trimmed_as_a_save_trims_them() {
        let mut input = password_input(" example.com ", 22);
        input.jump_host = Some(TestJumpHost {
            host: " bastion ".to_string(),
            port: 22,
            credential_id: "missing".to_string(),
        });
        // The jump host is trimmed and checked; its credential is looked up after.
        crate::storage::test_support::with_isolated_data_dir(|| {
            let err = test_route(&input).err().unwrap();
            assert!(!err.contains("host"), "{}", err);
        });
        input.jump_host = None;
        let (_, target) = test_route(&input).unwrap();
        assert_eq!(target.addr(), "example.com:22");
    }

    #[test]
    fn a_username_a_save_refuses_is_refused_here_too() {
        for (username, expected) in [
            ("-oProxyCommand=x", "cannot start with -"),
            (&"u".repeat(257)[..], "256"),
        ] {
            let mut input = password_input("example.com", 22);
            input.auth = TestAuth::Password {
                username: username.to_string(),
                password: "secret".to_string(),
            };
            let err = test_route(&input).err().unwrap();
            assert!(err.contains(expected), "{}", err);
        }
    }

    #[test]
    fn debug_never_prints_a_secret() {
        let printed = format!("{:?}", password_input("h", 22));
        assert!(!printed.contains("secret"), "{}", printed);
    }

    #[test]
    fn a_key_test_expands_the_home_folder_and_drops_an_empty_passphrase() {
        let mut input = password_input("example.com", 22);
        input.auth = TestAuth::Key {
            username: " bob ".to_string(),
            key_path: "~/.ssh/id_ed25519".to_string(),
            passphrase: Some(String::new()),
        };
        let (_, target) = test_route(&input).unwrap();
        assert_eq!(target.username, "bob");
        match target.auth {
            AuthMethod::Key { path, passphrase } => {
                assert!(!path.starts_with('~'), "{}", path);
                assert!(path.ends_with(".ssh/id_ed25519"), "{}", path);
                assert_eq!(passphrase, None);
            }
            _ => panic!("expected a key login"),
        }
    }

    #[test]
    fn refuses_what_a_save_would_refuse_before_any_network() {
        let cases: Vec<(TestConnectionInput, &str)> = vec![
            (password_input("-oProxyCommand=x", 22), "Host"),
            (password_input("example.com", 0), "Port"),
            (
                {
                    let mut i = password_input("example.com", 22);
                    i.proxy_command = Some("nc %Z".to_string());
                    i
                },
                "%",
            ),
            (
                {
                    let mut i = password_input("example.com", 22);
                    i.auth = TestAuth::Password {
                        username: "  ".to_string(),
                        password: "x".to_string(),
                    };
                    i
                },
                "Username is required",
            ),
            (
                {
                    let mut i = password_input("example.com", 22);
                    i.auth = TestAuth::Key {
                        username: "bob".to_string(),
                        key_path: " ".to_string(),
                        passphrase: None,
                    };
                    i
                },
                "Private key path is required",
            ),
        ];
        for (input, expected) in cases {
            let err = test_route(&input)
                .err()
                .unwrap_or_else(|| panic!("accepted {:?}", input));
            assert!(err.contains(expected), "{:?}: {}", input, err);
        }
    }

    #[test]
    fn a_closed_port_fails_with_the_connect_error() {
        // Port 1 on loopback has nothing listening: refused at once, no sshd involved.
        let err = test_connection(&password_input("127.0.0.1", 1)).unwrap_err();
        assert!(err.to_lowercase().contains("connect"), "{}", err);
    }

    #[test]
    #[ignore]
    fn live_a_password_test_signs_in_and_reports_the_time() {
        let addr = std::env::var("SSIX_LIVE_SSH").expect("SSIX_LIVE_SSH is host:port");
        let (host, port) = addr.rsplit_once(':').unwrap();
        let input = TestConnectionInput {
            host: host.to_string(),
            port: port.parse().unwrap(),
            auth: TestAuth::Password {
                username: std::env::var("SSIX_LIVE_USER").unwrap(),
                password: std::env::var("SSIX_LIVE_PASSWORD").unwrap(),
            },
            jump_host: None,
            proxy_command: None,
            host_key_alias: None,
        };
        let result = test_connection(&input).unwrap();
        assert!(result.elapsed_ms < 60_000, "{:?}", result);
    }
}
