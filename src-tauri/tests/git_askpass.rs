//! Git's questions answered in SSIX, with real git, the real program as its
//! helper, and a server in the test that wants a Basic login.

use std::io::{BufRead, BufReader, Write};
use std::net::TcpListener;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use ssix_lib::git_askpass_testing::{self as askpass, GitPrompt, GitPromptEvent};

const SSIX: &str = env!("CARGO_BIN_EXE_ssix");
/// `alice:tok`.
const LOGIN: &str = "YWxpY2U6dG9r";
const HEAD: &str = "1111111111111111111111111111111111111111";

/// A folder git runs in, with the test's data folder and git config, all
/// removed after the test. It holds the lock that runs the tests one at a
/// time: they set the process's environment.
struct Repo {
    root: PathBuf,
    repo: PathBuf,
    _alone: std::sync::MutexGuard<'static, ()>,
}

impl Drop for Repo {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.root);
    }
}

impl std::ops::Deref for Repo {
    type Target = Path;
    fn deref(&self) -> &Path {
        &self.repo
    }
}

fn setup() -> Option<Repo> {
    static ALONE: Mutex<()> = Mutex::new(());
    let alone = ALONE.lock().unwrap_or_else(|e| e.into_inner());
    if Command::new("git").arg("--version").output().is_err() {
        eprintln!("skipping: git is not installed");
        return None;
    }
    askpass::set_helper_program(PathBuf::from(SSIX));
    let root = std::env::temp_dir().join(format!("ssix-askpass-{}", uuid()));
    let (data, repo) = (root.join("data"), root.join("repo"));
    std::fs::create_dir_all(&data).unwrap();
    std::fs::create_dir_all(&repo).unwrap();
    // Neither the system's nor the user's git config: a credential helper
    // there (osxkeychain) would keep the test's login in the real keychain.
    let global = root.join("gitconfig");
    std::fs::write(&global, "").unwrap();
    std::env::set_var("GIT_CONFIG_NOSYSTEM", "1");
    std::env::set_var("GIT_CONFIG_GLOBAL", global);
    // Nor a helper of the user's, which SSIX would leave in place.
    std::env::remove_var("GIT_ASKPASS");
    std::env::remove_var("SSH_ASKPASS");
    // Remembered logins go to this folder, never `~/.ssix`: with no secrets
    // file there, they are written unencrypted, without the system keychain.
    std::env::set_var("SSIX_DATA_DIR", data);
    Some(Repo {
        root,
        repo,
        _alone: alone,
    })
}

/// Unique within the run, which is one process.
fn uuid() -> String {
    use std::sync::atomic::{AtomicU64, Ordering};
    static N: AtomicU64 = AtomicU64::new(0);
    format!(
        "{}-{}",
        std::process::id(),
        N.fetch_add(1, Ordering::SeqCst)
    )
}

/// A dumb-HTTP remote at `/r.git` that answers 401 until it gets `alice:tok`,
/// 403 at `/forbidden.git` once it does, and 404 for any other path.
fn server() -> String {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!(
        "http://127.0.0.1:{}/r.git",
        listener.local_addr().unwrap().port()
    );
    std::thread::spawn(move || {
        for stream in listener.incoming() {
            let Ok(mut stream) = stream else { return };
            let mut reader = BufReader::new(stream.try_clone().unwrap());
            let mut authorized = false;
            let mut found = false;
            let mut forbidden = false;
            loop {
                let mut line = String::new();
                if reader.read_line(&mut line).unwrap_or(0) == 0 || line == "\r\n" {
                    break;
                }
                if line.starts_with("GET /r.git/") {
                    found = true;
                }
                if line.starts_with("GET /forbidden.git/") {
                    forbidden = true;
                }
                if line.to_ascii_lowercase().starts_with("authorization:") {
                    authorized = line.trim_end().ends_with(&format!("Basic {LOGIN}"));
                }
            }
            let response = if authorized && forbidden {
                "HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
                    .to_string()
            } else if authorized && !found {
                "HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
                    .to_string()
            } else if authorized {
                let body = format!("{HEAD}\trefs/heads/main\n");
                format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: text/plain\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                    body.len()
                )
            } else {
                "HTTP/1.1 401 Unauthorized\r\nWWW-Authenticate: Basic realm=\"r\"\r\nContent-Length: 0\r\nConnection: close\r\n\r\n".to_string()
            };
            let _ = stream.write_all(response.as_bytes());
        }
    });
    url
}

type Shown = Arc<Mutex<Vec<GitPrompt>>>;

/// A user who answers each question with `answer(question)`, `None` for
/// Cancel, or not at all when `answer` is `None`.
fn user(
    answer: Option<fn(&str) -> Option<String>>,
) -> (Arc<dyn Fn(GitPromptEvent) + Send + Sync>, Shown) {
    user_remembering(answer, false)
}

fn user_remembering(
    answer: Option<fn(&str) -> Option<String>>,
    remember: bool,
) -> (Arc<dyn Fn(GitPromptEvent) + Send + Sync>, Shown) {
    let shown: Shown = Arc::default();
    let seen = shown.clone();
    let ask = Arc::new(move |event: GitPromptEvent| {
        let GitPromptEvent::Ask(prompt) = event else {
            return;
        };
        seen.lock().unwrap().push(prompt.clone());
        let Some(answer) = answer else { return };
        let reply = answer(&prompt.prompt);
        // As the app does: another thread, through the command.
        std::thread::spawn(move || match reply {
            Some(text) => askpass::answer(&prompt.id, text, remember).unwrap(),
            None => askpass::cancel(&prompt.id),
        });
    });
    (ask, shown)
}

fn ls_remote(
    repo: &Path,
    url: &str,
    ask: Option<Arc<dyn Fn(GitPromptEvent) + Send + Sync>>,
    timeout: Duration,
) -> Result<String, String> {
    askpass::git(repo, &["ls-remote", url], ask, timeout)
}

#[test]
fn the_question_reaches_the_app_and_the_answer_logs_in() {
    let Some(repo) = setup() else { return };
    let url = server();
    let (ask, shown) = user(Some(|q| {
        Some(
            if q.starts_with("Username") {
                "alice"
            } else {
                "tok"
            }
            .to_string(),
        )
    }));
    let out = ls_remote(&repo, &url, Some(ask), Duration::from_secs(30)).unwrap();
    assert!(out.contains("refs/heads/main"), "{out}");
    let shown = shown.lock().unwrap();
    let port = url.split(':').nth(2).unwrap().split('/').next().unwrap();
    assert_eq!(shown.len(), 2);
    assert_eq!(
        shown[0].prompt,
        format!("Username for 'http://127.0.0.1:{port}': ")
    );
    assert!(!shown[0].secret);
    assert_eq!(
        shown[1].prompt,
        // The user git names in the URL is left out, as everywhere SSIX shows a URL.
        format!("Password for 'http://127.0.0.1:{port}': ")
    );
    assert!(shown[1].secret && shown[1].can_remember);
    assert!(shown[1].command.contains("ls-remote http://127.0.0.1"));
}

#[test]
fn a_wrong_answer_fails_as_git_says() {
    let Some(repo) = setup() else { return };
    let url = server();
    let (ask, _) = user(Some(|q| {
        Some(
            if q.starts_with("Username") {
                "alice"
            } else {
                "nope"
            }
            .to_string(),
        )
    }));
    let err = ls_remote(&repo, &url, Some(ask), Duration::from_secs(30)).unwrap_err();
    assert!(err.contains("ls-remote") && err.contains("failed"), "{err}");
}

#[test]
fn cancel_fails_with_a_clear_message() {
    let Some(repo) = setup() else { return };
    let url = server();
    let (ask, shown) = user(Some(|_| None));
    let err = ls_remote(&repo, &url, Some(ask), Duration::from_secs(30)).unwrap_err();
    assert!(err.ends_with("stopped: the login was cancelled."), "{err}");
    assert_eq!(shown.lock().unwrap().len(), 1);
}

#[test]
fn a_question_nobody_answers_times_out() {
    let Some(repo) = setup() else { return };
    let url = server();
    let (ask, shown) = user(None);
    let started = Instant::now();
    let err = ls_remote(&repo, &url, Some(ask), Duration::from_millis(500)).unwrap_err();
    assert!(err.contains("was not answered"), "{err}");
    assert!(
        started.elapsed() < Duration::from_secs(20),
        "{:?}",
        started.elapsed()
    );
    assert_eq!(shown.lock().unwrap().len(), 1);
}

#[test]
fn without_anyone_to_ask_it_fails_with_a_hint() {
    let Some(repo) = setup() else { return };
    let url = server();
    let err = ls_remote(&repo, &url, None, Duration::from_secs(30)).unwrap_err();
    assert!(
        err.contains("needs a login") && err.contains("Git Sync view"),
        "{err}"
    );
}

/// The helper as git's own child runs it, once with the command's token and
/// once with another: only the first is answered, and the other never asks.
#[test]
fn only_the_token_of_the_command_is_answered() {
    let Some(repo) = setup() else { return };
    let (ask, shown) = user(Some(|_| Some("yes".to_string())));
    let right = askpass::git(
        &repo,
        &["-c", "alias.q=!\"$SSH_ASKPASS\" 'Question? '", "q"],
        Some(ask.clone()),
        Duration::from_secs(30),
    )
    .unwrap();
    assert_eq!(right.trim(), "yes");
    let wrong = askpass::git(
        &repo,
        &[
            "-c",
            "alias.q=!SSIX_GIT_ASKPASS_TOKEN=0000 \"$SSH_ASKPASS\" 'Question? '",
            "q",
        ],
        Some(ask),
        Duration::from_secs(30),
    );
    assert!(wrong.is_err(), "{wrong:?}");
    assert_eq!(shown.lock().unwrap().len(), 1);
}

fn login(question: &str) -> Option<String> {
    Some(
        if question.starts_with("Username") {
            "alice"
        } else {
            "tok"
        }
        .to_string(),
    )
}

/// `user:<origin>` and `password:<origin with alice>` of a server's URL.
fn keys(url: &str) -> (String, String) {
    let origin = url.trim_end_matches("/r.git");
    (
        format!("user:{origin}"),
        format!("password:{}", origin.replace("http://", "http://alice@")),
    )
}

#[test]
fn remember_keeps_the_login_once_git_took_it_and_it_answers_the_next_time() {
    let Some(repo) = setup() else { return };
    let url = server();
    let (ask, _) = user_remembering(Some(login), true);
    ls_remote(&repo, &url, Some(ask), Duration::from_secs(30)).unwrap();
    let (user_key, password_key) = keys(&url);
    assert_eq!(askpass::remembered(&user_key).as_deref(), Some("alice"));
    assert_eq!(askpass::remembered(&password_key).as_deref(), Some("tok"));
    // The pull at start: nobody to ask, and nothing needs to be.
    let out = ls_remote(&repo, &url, None, Duration::from_secs(30)).unwrap();
    assert!(out.contains("refs/heads/main"), "{out}");
}

#[test]
fn a_remembered_login_the_server_refuses_is_forgotten_and_asked_again() {
    let Some(repo) = setup() else { return };
    let url = server();
    let (user_key, password_key) = keys(&url);
    askpass::remember(&user_key, "alice");
    askpass::remember(&password_key, "revoked");
    let (ask, shown) = user(Some(login));
    let out = ls_remote(&repo, &url, Some(ask), Duration::from_secs(30)).unwrap();
    assert!(out.contains("refs/heads/main"), "{out}");
    // Asked once the remembered login was turned down, both questions.
    assert_eq!(shown.lock().unwrap().len(), 2);
    assert!(askpass::remembered(&user_key).is_none());
    assert!(askpass::remembered(&password_key).is_none());
}

#[test]
fn a_remembered_login_is_kept_when_git_fails_for_another_reason() {
    let Some(repo) = setup() else { return };
    let url = server();
    let (user_key, password_key) = keys(&url);
    askpass::remember(&user_key, "alice");
    askpass::remember(&password_key, "tok");
    let (ask, shown) = user(Some(login));
    // Logged in, then the repository is not there.
    let missing = url.replace("/r.git", "/typo.git");
    let err = ls_remote(&repo, &missing, Some(ask), Duration::from_secs(30)).unwrap_err();
    assert!(err.contains("failed"), "{err}");
    assert!(shown.lock().unwrap().is_empty());
    assert_eq!(askpass::remembered(&password_key).as_deref(), Some("tok"));
}

#[test]
fn a_remembered_login_refused_with_403_is_forgotten_too() {
    let Some(repo) = setup() else { return };
    let url = server();
    let (user_key, password_key) = keys(&url);
    askpass::remember(&user_key, "alice");
    askpass::remember(&password_key, "tok");
    let (ask, shown) = user(Some(login));
    let forbidden = url.replace("/r.git", "/forbidden.git");
    let err = ls_remote(&repo, &forbidden, Some(ask), Duration::from_secs(30)).unwrap_err();
    assert!(err.contains("403"), "{err}");
    // Forgotten, and asked again once: the user may have a token with the scope.
    assert!(askpass::remembered(&password_key).is_none());
    assert_eq!(shown.lock().unwrap().len(), 2);
}

/// A helper of the user's that answers the test server's login.
#[cfg(unix)]
fn users_helper(repo: &Path) -> PathBuf {
    use std::os::unix::fs::PermissionsExt;
    let script = repo.join("askpass.sh");
    std::fs::write(
        &script,
        "#!/bin/sh\ncase \"$1\" in Username*) echo alice;; *) echo tok;; esac\n",
    )
    .unwrap();
    std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755)).unwrap();
    script
}

/// The user's own `core.askPass` answers, as it did before SSIX asked.
#[cfg(unix)]
#[test]
fn the_users_own_askpass_keeps_answering() {
    let Some(repo) = setup() else { return };
    let url = server();
    let core = format!("core.askPass={}", users_helper(&repo).display());
    let (ask, shown) = user(Some(|_| None));
    let out = askpass::git(
        &repo,
        &["-c", &core, "ls-remote", &url],
        Some(ask),
        Duration::from_secs(30),
    )
    .unwrap();
    assert!(out.contains("refs/heads/main"), "{out}");
    assert!(shown.lock().unwrap().is_empty());
}

/// An `SSH_ASKPASS` of the user's (ksshaskpass with KWallet, say) answers
/// git's questions too, as it did before SSIX asked, and SSIX sets nothing:
/// no helper, no port or token, no credential helper.
#[cfg(unix)]
#[test]
fn the_users_ssh_askpass_answers_everything() {
    let Some(repo) = setup() else { return };
    let url = server();
    let helper = users_helper(&repo);
    std::env::set_var("SSH_ASKPASS", &helper);
    let (ask, shown) = user(Some(|_| None));
    let seen = askpass::git(
        &repo,
        &[
            "-c",
            "alias.env=!printf '%s|%s|%s|%s' \"$SSH_ASKPASS\" \"$GIT_ASKPASS\" \
             \"$SSIX_GIT_ASKPASS_PORT\" \"$(git config --get-all credential.helper)\"",
            "env",
        ],
        None,
        Duration::from_secs(30),
    );
    let out = ls_remote(&repo, &url, Some(ask), Duration::from_secs(30));
    std::env::remove_var("SSH_ASKPASS");
    assert_eq!(seen.unwrap(), format!("{}|||", helper.display()));
    assert!(out.unwrap().contains("refs/heads/main"));
    assert!(shown.lock().unwrap().is_empty());
}
