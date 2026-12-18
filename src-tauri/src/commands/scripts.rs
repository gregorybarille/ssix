//! Saved scripts and running them on connections.
//!
//! `run_script` runs one saved script on one connection; the frontend calls
//! it once per selected host, in parallel, the way bulk SCP does.
//! `run_command` does the same with a command that is not saved.
//!
//! A run gets a number of its own from `begin_script_run` and every host of
//! it passes that number; `cancel_script_run` marks the number cancelled,
//! so each host of the run, even one whose call arrives after the cancel,
//! sees it is cancelled, and no other run does.

use crate::commands::connections::normalize_tags;
use crate::commands::ssh::{connect_session, find_connection, terminal_login, ConnectedSession};
use crate::commands::{blocking, check_item_name};
use crate::error::CommandError;
use crate::logs::log_local;
use crate::models::{AppData, Connection, Script, ScriptPlatform};
use crate::ssh::remote_script::{self, ScriptResult, RUN_TIMEOUT};
use crate::storage::{load_data, with_data_mut};
use dashmap::DashSet;
use serde::Deserialize;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc::{self, RecvTimeoutError};
use std::sync::LazyLock;
use std::thread;
use std::time::Duration;
#[cfg(test)]
use ts_rs::TS;

const INTERPRETER_MAX_CHARS: usize = 256;
const BODY_MAX_BYTES: usize = 256 * 1024;

/// The number the next script run gets.
static NEXT_RUN: AtomicU64 = AtomicU64::new(0);
/// The runs cancelled so far: a few bytes per cancel, kept for the app's
/// lifetime so a host of the run that starts late still sees its cancel.
static CANCELLED: LazyLock<DashSet<u64>> = LazyLock::new(DashSet::new);
/// How often a run still connecting checks for its cancel.
const CANCEL_POLL: Duration = Duration::from_millis(100);

#[derive(Debug, Deserialize)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
pub struct ScriptInput {
    pub name: String,
    pub body: String,
    #[serde(default)]
    pub platform: ScriptPlatform,
    /// Blank means the platform's default: `sh -s` or `powershell`.
    #[serde(default)]
    pub interpreter: String,
    #[cfg_attr(test, ts(as = "Option<Vec<String>>", optional))]
    #[serde(default)]
    pub tags: Vec<String>,
}

/// A command to run once: a script with no name, which is not saved.
#[derive(Debug, Deserialize)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
pub struct CommandInput {
    pub body: String,
    #[serde(default)]
    pub platform: ScriptPlatform,
    /// Blank means the platform's default, as for a script.
    #[cfg_attr(test, ts(as = "Option<String>", optional))]
    #[serde(default)]
    pub interpreter: String,
}

/// Check `input` against the saved scripts (other than `own_id`) and
/// return it normalized: name and interpreter trimmed, the platform's
/// default interpreter filled in, tags cleaned.
fn check_script(
    scripts: &[Script],
    own_id: Option<&str>,
    input: ScriptInput,
) -> Result<ScriptInput, String> {
    // The app calls a script a snippet with an interpreter: so do the messages.
    let name = check_item_name(
        "Snippet",
        &input.name,
        scripts.iter().map(|s| (s.id.as_str(), s.name.as_str())),
        own_id,
    )?;
    let interpreter = check_runnable("Code", &input.body, input.platform, &input.interpreter)?;
    Ok(ScriptInput {
        name,
        body: input.body,
        platform: input.platform,
        interpreter,
        tags: normalize_tags(input.tags),
    })
}

/// What a script of `scripts` brought in from elsewhere must pass.
pub(crate) fn check_import(scripts: &[Script], script: &Script) -> Result<(), String> {
    let input = ScriptInput {
        name: script.name.clone(),
        body: script.body.clone(),
        platform: script.platform,
        interpreter: script.interpreter.clone(),
        tags: script.tags.clone(),
    };
    check_script(scripts, Some(&script.id), input).map(|_| ())
}

/// The rules for what can run, saved or not: return the interpreter, trimmed
/// or the platform's default. `what` names the body in the errors.
fn check_runnable(
    what: &str,
    body: &str,
    platform: ScriptPlatform,
    interpreter: &str,
) -> Result<String, String> {
    let interpreter = match interpreter.trim() {
        "" => platform.default_interpreter().to_string(),
        other => other.to_string(),
    };
    if interpreter.chars().count() > INTERPRETER_MAX_CHARS {
        return Err(format!(
            "Interpreter must be {} characters or fewer",
            INTERPRETER_MAX_CHARS
        ));
    }
    if interpreter.chars().any(char::is_control) {
        return Err("Interpreter must be a single line".to_string());
    }
    // A Windows command line is read by cmd or PowerShell, depending on
    // the server's default shell, and they quote differently: allow only
    // what both read as one plain word.
    if platform == ScriptPlatform::Windows
        && !interpreter
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || "_.-:\\/".contains(c))
    {
        return Err("PowerShell must be a program name or a path without spaces".to_string());
    }

    if body.trim().is_empty() {
        return Err(format!("{} is empty", what));
    }
    if body.len() > BODY_MAX_BYTES {
        return Err(format!(
            "{} must be {} KiB or smaller",
            what,
            BODY_MAX_BYTES / 1024
        ));
    }
    Ok(interpreter)
}

#[tauri::command]
pub async fn get_scripts() -> Result<Vec<Script>, CommandError> {
    // Off the main thread: it waits for the data lock, which a save holds through fsync.
    blocking(get_scripts_sync).await
}

fn get_scripts_sync() -> Result<Vec<Script>, String> {
    Ok(load_data()?.scripts)
}

#[tauri::command]
pub async fn add_script(input: ScriptInput) -> Result<Script, CommandError> {
    blocking(move || add_script_sync(input)).await
}

fn add_script_sync(input: ScriptInput) -> Result<Script, String> {
    with_data_mut(|data| {
        let input = check_script(&data.scripts, None, input)?;
        let script = Script::new(
            input.name,
            input.body,
            input.platform,
            input.interpreter,
            input.tags,
        );
        data.scripts.push(script.clone());
        Ok(script)
    })
}

#[tauri::command]
pub async fn update_script(id: String, input: ScriptInput) -> Result<Script, CommandError> {
    blocking(move || update_script_sync(id, input)).await
}

fn update_script_sync(id: String, input: ScriptInput) -> Result<Script, String> {
    with_data_mut(|data| {
        let input = check_script(&data.scripts, Some(&id), input)?;
        let script = data
            .scripts
            .iter_mut()
            .find(|s| s.id == id)
            .ok_or_else(|| "Snippet not found".to_string())?;
        script.name = input.name;
        script.body = input.body;
        script.platform = input.platform;
        script.interpreter = input.interpreter;
        script.tags = input.tags;
        Ok(script.clone())
    })
}

#[tauri::command]
pub async fn delete_script(id: String) -> Result<(), CommandError> {
    blocking(move || {
        with_data_mut(|data| {
            data.scripts.retain(|s| s.id != id);
            Ok(())
        })
    })
    .await
}

/// Number a new run, to pass to `run_script` for each of its hosts.
#[tauri::command]
pub fn begin_script_run() -> u64 {
    NEXT_RUN.fetch_add(1, Ordering::SeqCst)
}

/// Stop every host of run `run` that is still going, and any that starts
/// later. Other runs, before or after it, carry on.
#[tauri::command]
pub fn cancel_script_run(run: u64) {
    CANCELLED.insert(run);
}

fn is_cancelled(run: u64) -> bool {
    CANCELLED.contains(&run)
}

#[tauri::command]
pub async fn run_script(
    script_id: String,
    connection_id: String,
    run: u64,
) -> Result<ScriptResult, CommandError> {
    blocking(move || run_script_sync(&script_id, &connection_id, run)).await
}

fn run_script_sync(script_id: &str, connection_id: &str, run: u64) -> Result<ScriptResult, String> {
    let (data, conn) = find_connection(connection_id)?;
    let script = data
        .scripts
        .iter()
        .find(|s| s.id == script_id)
        .cloned()
        .ok_or_else(|| "Snippet not found".to_string())?;
    run_on(
        data,
        conn,
        "Running a snippet",
        &format!("\"{}\"", script.name),
        script.platform,
        &script.interpreter,
        &script.body,
        run,
    )
}

/// Run a command on one connection, as `run_script` runs a saved script.
/// Nothing is saved.
#[tauri::command]
pub async fn run_command(
    input: CommandInput,
    connection_id: String,
    run: u64,
) -> Result<ScriptResult, CommandError> {
    blocking(move || run_command_sync(input, &connection_id, run)).await
}

fn run_command_sync(
    input: CommandInput,
    connection_id: &str,
    run: u64,
) -> Result<ScriptResult, String> {
    let interpreter = check_runnable("Command", &input.body, input.platform, &input.interpreter)?;
    let (data, conn) = find_connection(connection_id)?;
    run_on(
        data,
        conn,
        "Running a command",
        "A command",
        input.platform,
        &interpreter,
        &input.body,
        run,
    )
}

/// Connect to `conn`, run `body` there and log how it ended. `feature` names
/// the action in a refusal, `label` what ran in the log.
#[allow(clippy::too_many_arguments)]
fn run_on(
    data: AppData,
    conn: Connection,
    feature: &'static str,
    label: &str,
    platform: ScriptPlatform,
    interpreter: &str,
    body: &str,
    run: u64,
) -> Result<ScriptResult, String> {
    let name = conn.name.clone();
    let env = conn.env.clone();
    // On the login a terminal has open to it, if there is one: no login, no prompt.
    let beside = terminal_login(&data, &conn).and_then(|(gateway, target, opts)| {
        remote_script::run_beside_terminals(
            gateway.as_ref(),
            &target,
            &opts,
            platform,
            interpreter,
            &env,
            body,
            RUN_TIMEOUT,
            &|| is_cancelled(run),
            &|| (connect_session(&data, &conn, feature).ok()).map(|ssh| ssh.session),
        )
    });
    let outcome = beside.unwrap_or_else(|| {
        connect_unless_cancelled(data, conn, feature, &|| is_cancelled(run)).and_then(|ssh| {
            match ssh {
                None => Ok(ScriptResult::cancelled_before_start()),
                Some(ssh) => remote_script::run(
                    &ssh.session,
                    platform,
                    interpreter,
                    &env,
                    body,
                    RUN_TIMEOUT,
                    &|| is_cancelled(run),
                ),
            }
        })
    });
    match &outcome {
        Ok(result) => log_local(
            if result.exit_code == Some(0) {
                "info"
            } else {
                "warn"
            },
            "snippet",
            format!(
                "{} on {}: {} in {} ms",
                label, name, result.end, result.duration_ms
            ),
        ),
        Err(e) => log_local("error", "snippet", format!("{} on {}: {}", label, name, e)),
    }
    outcome
}

/// Connect to `conn`, or `None` once `cancelled` returns true: a connection
/// can take a while to fail. An abandoned attempt ends on its own connect
/// and handshake timeouts.
pub(crate) fn connect_unless_cancelled(
    data: AppData,
    conn: Connection,
    feature: &'static str,
    cancelled: &dyn Fn() -> bool,
) -> Result<Option<ConnectedSession>, String> {
    let (tx, rx) = mpsc::channel();
    thread::spawn(move || {
        let _ = tx.send(connect_session(&data, &conn, feature));
    });
    loop {
        match rx.recv_timeout(CANCEL_POLL) {
            Ok(connected) => return connected.map(Some),
            Err(RecvTimeoutError::Timeout) if cancelled() => return Ok(None),
            Err(RecvTimeoutError::Timeout) => {}
            Err(RecvTimeoutError::Disconnected) => {
                return Err("The connection attempt stopped unexpectedly".to_string())
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::storage::test_support::with_isolated_data_dir;

    fn input(name: &str, body: &str, interpreter: &str) -> ScriptInput {
        ScriptInput {
            name: name.to_string(),
            body: body.to_string(),
            platform: ScriptPlatform::Posix,
            interpreter: interpreter.to_string(),
            tags: Vec::new(),
        }
    }

    fn command(body: &str, interpreter: &str) -> CommandInput {
        CommandInput {
            body: body.to_string(),
            platform: ScriptPlatform::Posix,
            interpreter: interpreter.to_string(),
        }
    }

    fn windows(interpreter: &str) -> ScriptInput {
        ScriptInput {
            platform: ScriptPlatform::Windows,
            ..input("w", "Get-Date", interpreter)
        }
    }

    #[test]
    fn add_trims_and_fills_the_default_interpreter() {
        with_isolated_data_dir(|| {
            let s = add_script_sync(input("  uptime  ", "uptime\n", " ")).unwrap();
            assert_eq!(s.name, "uptime");
            assert_eq!(s.interpreter, "sh -s");
            assert_eq!(get_scripts_sync().unwrap().len(), 1);
        });
    }

    #[test]
    fn tags_are_cleaned_saved_and_left_out_when_there_are_none() {
        with_isolated_data_dir(|| {
            let tagged = |tags: &[&str]| ScriptInput {
                tags: tags.iter().map(|t| t.to_string()).collect(),
                ..input("clean", "true", "")
            };
            let s = add_script_sync(tagged(&[" ops ", "OPS", "", "db"])).unwrap();
            assert_eq!(s.tags, ["ops", "db"]);
            update_script_sync(s.id.clone(), tagged(&["new"])).unwrap();
            assert_eq!(get_scripts_sync().unwrap()[0].tags, ["new"]);

            // As before scripts had tags: a git repository shows no change.
            let bare = update_script_sync(s.id, tagged(&[])).unwrap();
            let stored = serde_json::to_value(&bare).unwrap();
            assert!(stored.get("tags").is_none(), "got: {}", stored);
            assert!(serde_json::from_value::<Script>(stored)
                .unwrap()
                .tags
                .is_empty());
        });
    }

    #[test]
    fn names_are_unique_but_a_script_keeps_its_own() {
        with_isolated_data_dir(|| {
            let a = add_script_sync(input("a", "true", "")).unwrap();
            add_script_sync(input("b", "true", "")).unwrap();
            let err = add_script_sync(input("a", "true", "")).unwrap_err();
            assert!(err.contains("already exists"), "got: {}", err);
            let err = update_script_sync(a.id.clone(), input("b", "true", "")).unwrap_err();
            assert!(err.contains("already exists"), "got: {}", err);

            let renamed = update_script_sync(a.id.clone(), input("a", "id", "bash -s")).unwrap();
            assert_eq!(renamed.body, "id");
            assert_eq!(renamed.interpreter, "bash -s");
        });
    }

    #[test]
    fn rejects_bad_fields() {
        let cases = [
            (input(" ", "true", ""), "name is required"),
            (input(&"n".repeat(129), "true", ""), "128 characters"),
            (input("x", " \n", ""), "empty"),
            (input("x", &"a".repeat(BODY_MAX_BYTES + 1), ""), "KiB"),
            (input("x", "true", "sh -s\nrm -rf /"), "single line"),
            (input("x", "true", &"s".repeat(257)), "256 characters"),
        ];
        for (case, needle) in cases {
            let err = check_script(&[], None, case).err().unwrap();
            assert!(err.contains(needle), "{} not in {}", needle, err);
        }
    }

    #[test]
    fn windows_scripts_default_to_powershell_and_take_one_word() {
        let s = check_script(&[], None, windows("")).unwrap();
        assert_eq!(s.interpreter, "powershell");
        assert_eq!(s.platform, ScriptPlatform::Windows);
        for ok in ["pwsh", r"C:\tools\pwsh.exe", "C:/PS7/pwsh.exe"] {
            assert!(check_script(&[], None, windows(ok)).is_ok(), "{}", ok);
        }
        for bad in [
            r"C:\Program Files\PowerShell\7\pwsh.exe",
            "pwsh & calc",
            "\"pwsh\"",
            "pwsh;calc",
        ] {
            let err = check_script(&[], None, windows(bad)).unwrap_err();
            assert!(err.contains("without spaces"), "{}: {}", bad, err);
        }
        // A POSIX interpreter may still be any command line.
        assert!(check_script(&[], None, input("p", "true", "sudo -u 'a b' sh -s")).is_ok());
    }

    #[test]
    fn update_and_delete_a_script() {
        with_isolated_data_dir(|| {
            let err = update_script_sync("missing".into(), input("x", "true", "")).unwrap_err();
            assert_eq!(err, "Snippet not found");
            let s = add_script_sync(input("x", "true", "")).unwrap();
            tauri::async_runtime::block_on(delete_script(s.id)).unwrap();
            assert!(get_scripts_sync().unwrap().is_empty());
        });
    }

    #[test]
    fn run_refuses_unknown_scripts_and_local_forwards() {
        with_isolated_data_dir(|| {
            let err = run_script_sync("s", "missing", 0).unwrap_err();
            assert_eq!(err, "Connection not found");

            let forward = crate::models::Connection::new(
                "fwd".into(),
                "h".into(),
                22,
                None,
                crate::models::ConnectionKind::PortForward {
                    gateway_host: "gw".into(),
                    gateway_port: 22,
                    gateway_credential_id: "c".into(),
                    bind_address: None,
                    local_port: 8080,
                    destination_host: "db".into(),
                    destination_port: 5432,
                },
            );
            let conn_id = forward.id.clone();
            with_data_mut(|data| {
                data.connections.push(forward);
                Ok(())
            })
            .unwrap();
            let err = run_script_sync("missing", &conn_id, 0).unwrap_err();
            assert_eq!(err, "Snippet not found");

            let script = add_script_sync(input("x", "true", "")).unwrap();
            let err = run_script_sync(&script.id, &conn_id, 0).unwrap_err();
            assert!(err.contains("only available for direct"), "got: {}", err);

            let err = run_command_sync(command("true", ""), &conn_id, 0).unwrap_err();
            assert_eq!(
                err,
                "Running a command is only available for direct and jump host connections"
            );
            assert!(
                get_scripts_sync()
                    .unwrap()
                    .iter()
                    .all(|s| s.id == script.id),
                "a command is not saved"
            );
        });
    }

    #[test]
    fn a_command_follows_the_rules_of_a_script_body_and_interpreter() {
        with_isolated_data_dir(|| {
            let cases = [
                (command(" \n", ""), "Command is empty"),
                (
                    command(&"a".repeat(BODY_MAX_BYTES + 1), ""),
                    "Command must be 256 KiB or smaller",
                ),
                (command("true", "sh -s\nrm -rf /"), "single line"),
                (
                    CommandInput {
                        platform: ScriptPlatform::Windows,
                        ..command("Get-Date", "pwsh & calc")
                    },
                    "without spaces",
                ),
            ];
            for (case, needle) in cases {
                // Refused before the connection is looked up.
                let err = run_command_sync(case, "missing", 0).unwrap_err();
                assert!(err.contains(needle), "{} not in {}", needle, err);
            }
            let err = run_command_sync(command("true", ""), "missing", 0).unwrap_err();
            assert_eq!(err, "Connection not found");
        });
    }

    /// The frontend sends only what the user typed: the platform and the
    /// interpreter have defaults.
    #[test]
    fn a_command_needs_only_its_body() {
        let input: CommandInput = serde_json::from_str(r#"{"body":"uptime"}"#).unwrap();
        assert_eq!(input.platform, ScriptPlatform::Posix);
        let interpreter =
            check_runnable("Command", &input.body, input.platform, &input.interpreter).unwrap();
        assert_eq!(interpreter, "sh -s");
    }

    /// Cancelling reaches every host of the run, including one that starts
    /// after the cancel, and never another run, even one begun at the same
    /// time.
    #[test]
    fn cancel_stops_only_its_own_run() {
        let run = begin_script_run();
        let other = begin_script_run();
        assert_ne!(run, other);
        assert!(!is_cancelled(run));
        cancel_script_run(run);
        assert!(is_cancelled(run));
        assert!(!is_cancelled(other), "a cancel must not stop another run");
        let next = begin_script_run();
        cancel_script_run(run);
        assert!(
            !is_cancelled(next),
            "a stale cancel must not stop the next run"
        );
    }

    /// A run cancelled while its host is still connecting ends at once,
    /// not when the connection attempt gives up.
    #[test]
    fn cancel_ends_a_run_still_connecting() {
        with_isolated_data_dir(|| {
            // Accepts connections (into the backlog) but never speaks SSH.
            let silent = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
            let port = silent.local_addr().unwrap().port();
            let cred = crate::models::Credential::new(
                "c".into(),
                "u".into(),
                crate::models::CredentialKind::Password {
                    password: "p".into(),
                },
            );
            let conn = Connection::new(
                "silent".into(),
                "127.0.0.1".into(),
                port,
                Some(cred.id.clone()),
                crate::models::ConnectionKind::Direct,
            );
            let conn_id = conn.id.clone();
            with_data_mut(|data| {
                data.credentials.push(cred);
                data.connections.push(conn);
                Ok(())
            })
            .unwrap();
            let script = add_script_sync(input("x", "true", "")).unwrap();

            let run = begin_script_run();
            let started = std::time::Instant::now();
            let canceller = thread::spawn(move || {
                thread::sleep(Duration::from_millis(300));
                cancel_script_run(run);
            });
            let result = run_script_sync(&script.id, &conn_id, run).unwrap();
            canceller.join().unwrap();
            assert!(result.cancelled, "{:?}", result);
            assert_eq!(result.end, "cancelled");
            assert!(
                started.elapsed() < Duration::from_secs(3),
                "took {:?}",
                started.elapsed()
            );
        });
    }
}
