//! Git's questions (a user name, a password or token, an SSH key's passphrase,
//! an unknown host key), answered in SSIX.
//!
//! Every git command Git Sync runs gets `GIT_ASKPASS` and `SSH_ASKPASS` pointed
//! at the SSIX program itself. Run that way, with [`PORT_ENV`] set, it is a
//! helper ([`ran_as_helper`]): it connects to the app over loopback, hands it
//! the question and a token, and prints the answer for git, or exits 1 when
//! there is none. Each git command has its own [`Channel`]: a listener on
//! 127.0.0.1 and a random 256-bit token, given to git's processes in their
//! environment only, and gone once the command ends.
//!
//! The same program is also one more git credential helper
//! ([`CREDENTIAL_ARG`]), for one thing only: git tells its helpers to `erase` a
//! login the server turned down, and that, not any failure, is what makes SSIX
//! forget a remembered login.
//!
//! What comes over the channel is untrusted: a connection without the token
//! gets nothing, a question longer than [`MAX_PROMPT_BYTES`] or slower than
//! [`REQUEST_TIMEOUT`] is refused, and nobody answering ends the wait after
//! [`ANSWER_TIMEOUT`]. Answers are passed on and dropped: nothing here logs or
//! formats them, and [`Reply`] has no `Debug`.
//!
//! Who answers is the [`Session`] of the thread running git. A Sync or a Pull
//! the user started enters one that asks in the app ([`Asking`]); anything else
//! (the pull at start, the check in Settings) can only use a remembered login,
//! and fails with a hint to start a Sync. A remembered login is used before
//! asking, only for a question about the remote the command reaches, and
//! dropped when the server turns it down, so that the next question reaches the user.

use std::cell::RefCell;
use std::collections::{HashMap, HashSet};
use std::ffi::OsString;
use std::io::{Read, Write};
use std::net::{Ipv4Addr, TcpListener, TcpStream};
use std::path::PathBuf;
use std::sync::mpsc::{self, RecvTimeoutError, Sender};
use std::sync::{Arc, LazyLock, Mutex};
use std::time::{Duration, Instant};

use dashmap::DashMap;
use rand_core::{OsRng, RngCore};
use serde::Serialize;
#[cfg(test)]
use ts_rs::TS;
use zeroize::Zeroizing;

use crate::storage::keychain::{self, GIT_LOGIN_PREFIX};

/// The event the app gets for each question, and once it is no longer asked.
pub(crate) const PROMPT_EVENT: &str = "ssix:git-sync:prompt";
const PORT_ENV: &str = "SSIX_GIT_ASKPASS_PORT";
const TOKEN_ENV: &str = "SSIX_GIT_ASKPASS_TOKEN";
const TOKEN_BYTES: usize = 32;
/// The helper run as a git credential helper: `<program> --ssix-git-credential erase`.
const CREDENTIAL_ARG: &str = "--ssix-git-credential";
/// Starts what the credential helper sends: no question git or ssh asks holds a NUL.
const REFUSED: &str = "\0refused ";
/// How often a question waiting for the user looks whether git still runs.
const ALIVE_POLL: Duration = Duration::from_millis(100);
/// Longest question passed on. Git's and ssh's are one line.
pub(crate) const MAX_PROMPT_BYTES: usize = 4096;
/// Longest answer: a token, a password or a passphrase.
pub(crate) const MAX_ANSWER_BYTES: usize = 16 * 1024;
/// How long a helper has to send its question.
const REQUEST_TIMEOUT: Duration = Duration::from_secs(5);
/// How long the user has to answer.
pub(crate) const ANSWER_TIMEOUT: Duration = Duration::from_secs(300);

/// One question, as the app shows it.
#[derive(Clone, Serialize)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
pub struct GitPrompt {
    pub id: String,
    /// As git or ssh asked it, with no user or password in a URL:
    /// "Password for 'https://github.com': ".
    pub prompt: String,
    /// The git command that asks, without credentials: "git fetch origin".
    pub command: String,
    /// A password, token or passphrase: typed hidden.
    pub secret: bool,
    /// The answer can be remembered: a password or token for an HTTP(S) remote.
    pub can_remember: bool,
    /// Why it cannot be remembered now (the saved passwords are locked).
    pub remember_unavailable: Option<String>,
}

#[derive(Clone, Serialize)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum GitPromptEvent {
    Ask(GitPrompt),
    /// Answered, cancelled, timed out, or git ended: the question goes.
    Closed {
        id: String,
    },
    /// A login was kept with the saved passwords: the app offers to protect them.
    Remembered,
}

enum Reply {
    Answer {
        answer: Zeroizing<String>,
        remember: bool,
    },
    Cancel,
}

/// Questions waiting for the user, by id.
static PENDING: LazyLock<DashMap<String, Sender<Reply>>> = LazyLock::new(DashMap::new);

/// Hand the user's answer to the git command waiting on `id`.
pub fn answer(id: &str, answer: String, remember: bool) -> Result<(), String> {
    let answer = Zeroizing::new(answer);
    if answer.len() > MAX_ANSWER_BYTES {
        return Err("That answer is too long".to_string());
    }
    if answer.contains(['\n', '\r']) {
        return Err("An answer is one line".to_string());
    }
    let pending = PENDING
        .get(id)
        .ok_or("This question is no longer waiting for an answer")?;
    pending
        .send(Reply::Answer { answer, remember })
        .map_err(|_| "This question is no longer waiting for an answer".to_string())
}

/// The user would not answer: the git command fails.
pub fn cancel(id: &str) {
    if let Some(pending) = PENDING.get(id) {
        let _ = pending.send(Reply::Cancel);
    }
}

/// The program git runs to ask: SSIX itself. Another one in tests.
static HELPER: Mutex<Option<PathBuf>> = Mutex::new(None);

fn helper_program() -> Option<PathBuf> {
    let set = HELPER.lock().unwrap_or_else(|e| e.into_inner()).clone();
    // The unit tests' program is libtest, which nothing should run as a helper.
    #[cfg(test)]
    return set;
    #[cfg(not(test))]
    set.or_else(|| std::env::current_exe().ok())
}

/// For the tests that run the real program (`tests/git_askpass.rs`).
#[doc(hidden)]
pub fn set_helper_program(program: PathBuf) {
    *HELPER.lock().unwrap_or_else(|e| e.into_inner()) = Some(program);
}

/// In the helper process git started: ask the app, print its answer, and give
/// the exit code. `None` in any other process.
pub fn ran_as_helper() -> Option<i32> {
    let port = std::env::var_os(PORT_ENV)?;
    let token = std::env::var(TOKEN_ENV).unwrap_or_default();
    let mut args = std::env::args_os()
        .skip(1)
        .map(|arg| arg.to_string_lossy().into_owned());
    let prompt = args.next().unwrap_or_default();
    if prompt == CREDENTIAL_ARG {
        if args.next().as_deref() == Some("erase") {
            if let Some(url) = login_url(std::io::stdin().lock()) {
                let _ = ask_app(&port.to_string_lossy(), &token, &format!("{REFUSED}{url}"));
            }
        }
        // `get` and `store`: nothing, git asks the others or the user.
        return Some(0);
    }
    // ssh telling the user to touch a security key: nothing to answer, and ssh
    // ends the helper once it is touched.
    if std::env::var("SSH_ASKPASS_PROMPT").as_deref() == Ok("none") {
        return Some(0);
    }
    let Some(answer) = ask_app(&port.to_string_lossy(), &token, &prompt) else {
        return Some(1);
    };
    let mut out = std::io::stdout().lock();
    let written = out
        .write_all(answer.as_bytes())
        .and_then(|_| out.write_all(b"\n"))
        .and_then(|_| out.flush());
    Some(if written.is_ok() { 0 } else { 1 })
}

/// The login git describes to a credential helper, as its questions name it:
/// `https://alice@github.com`. The password it may hold is not read.
fn login_url(input: impl Read) -> Option<String> {
    let mut text = String::new();
    input
        .take(MAX_PROMPT_BYTES as u64)
        .read_to_string(&mut text)
        .ok()?;
    let field = |name: &str| {
        text.lines()
            .find_map(|line| line.strip_prefix(name)?.strip_prefix('='))
    };
    let user = field("username")
        .map(|u| format!("{u}@"))
        .unwrap_or_default();
    let path = field("path").map(|p| format!("/{p}")).unwrap_or_default();
    Some(format!(
        "{}://{user}{}{path}",
        field("protocol")?,
        field("host")?
    ))
}

/// The helper's side: `token`, a newline and the question, then the answer
/// back after a `+`. Anything else is no answer.
fn ask_app(port: &str, token: &str, prompt: &str) -> Option<Zeroizing<String>> {
    let port: u16 = port.parse().ok()?;
    let mut stream = TcpStream::connect((Ipv4Addr::LOCALHOST, port)).ok()?;
    // The app gives up first; this only ends a helper whose app is gone.
    let _ = stream.set_read_timeout(Some(ANSWER_TIMEOUT + Duration::from_secs(30)));
    let mut request = Vec::with_capacity(token.len() + 1 + prompt.len());
    request.extend_from_slice(token.as_bytes());
    request.push(b'\n');
    request.extend_from_slice(prompt.as_bytes());
    stream.write_all(&request).ok()?;
    stream.shutdown(std::net::Shutdown::Write).ok()?;
    let mut reply = Zeroizing::new(Vec::new());
    (&mut stream)
        .take(1 + MAX_ANSWER_BYTES as u64)
        .read_to_end(&mut reply)
        .ok()?;
    let (b'+', answer) = reply.split_first()? else {
        return None;
    };
    String::from_utf8(answer.to_vec()).ok().map(Zeroizing::new)
}

/// The listener one git command asks through.
pub(crate) struct Channel {
    listener: TcpListener,
    token: Zeroizing<String>,
}

impl Channel {
    pub(crate) fn open() -> std::io::Result<Self> {
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0))?;
        // Polled between looks at git: `serve` never waits for a helper to connect.
        listener.set_nonblocking(true)?;
        let mut bytes = Zeroizing::new([0u8; TOKEN_BYTES]);
        OsRng.fill_bytes(bytes.as_mut());
        let token = Zeroizing::new(bytes.iter().map(|b| format!("{b:02x}")).collect());
        Ok(Self { listener, token })
    }

    /// The channel for one git command, or `None` when the user set an
    /// `SSH_ASKPASS` of their own (ksshaskpass with KWallet, say): git asks it
    /// every question then, after their `GIT_ASKPASS` or `core.askPass`, as it
    /// did before SSIX asked, and SSIX sets nothing (its port, token and
    /// credential helper would serve nobody).
    pub(crate) fn for_git() -> Option<Self> {
        Self::unless_user_helper(std::env::var_os("SSH_ASKPASS").is_some())
    }

    fn unless_user_helper(user_ssh: bool) -> Option<Self> {
        if user_ssh {
            return None;
        }
        Self::open().ok()
    }

    /// What git is run with, so its questions come here. `None` when SSIX
    /// cannot name its own program: git then fails as it would without SSIX.
    /// Git asks `GIT_ASKPASS`, then `core.askPass`, then `SSH_ASKPASS`: setting
    /// only the last leaves a helper the user set for git's questions in place.
    pub(crate) fn env(&self) -> Option<Vec<(&'static str, OsString)>> {
        self.env_for(helper_program()?.into_os_string())
    }

    fn env_for(&self, program: OsString) -> Option<Vec<(&'static str, OsString)>> {
        let port = self.listener.local_addr().ok()?.port();
        let mut env = vec![
            ("SSH_ASKPASS", program),
            // OpenSSH 8.4 and later: ask through the helper even with no display.
            ("SSH_ASKPASS_REQUIRE", "force".into()),
            (PORT_ENV, port.to_string().into()),
            (TOKEN_ENV, self.token.as_str().into()),
        ];
        // An older ssh only asks the helper when there is a display. Not on
        // macOS, whose ssh is newer, and where gpg's pinentry would see it.
        if cfg!(all(unix, not(target_os = "macos"))) && std::env::var_os("DISPLAY").is_none() {
            env.push(("DISPLAY", ":0".into()));
        }
        Some(env)
    }

    /// The `credential.helper` that tells SSIX of a login the server turned
    /// down. Git runs it through its shell, so the path is quoted for sh.
    pub(crate) fn credential_helper(&self) -> Option<String> {
        let program = helper_program()?;
        let program = program.to_str()?;
        Some(format!(
            "credential.helper=!'{}' {CREDENTIAL_ARG}",
            program.replace('\'', "'\\''")
        ))
    }

    /// Answer one helper that connected, if any; returns how long the user
    /// took, which does not count against git's deadline. One per call, so a
    /// local program that connects and says nothing cannot hold off that deadline.
    /// `alive` says whether git still runs: a question it no longer waits for goes.
    pub(crate) fn serve(
        &self,
        session: &mut Session,
        command: &str,
        alive: &mut dyn FnMut() -> bool,
    ) -> Duration {
        match self.listener.accept() {
            Ok((stream, _)) => self.reply(stream, session, command, alive),
            Err(_) => Duration::ZERO,
        }
    }

    fn reply(
        &self,
        stream: TcpStream,
        session: &mut Session,
        command: &str,
        alive: &mut dyn FnMut() -> bool,
    ) -> Duration {
        let limit = self.token.len() + 1 + MAX_PROMPT_BYTES;
        let Some(request) = read_request(&stream, limit) else {
            return Duration::ZERO;
        };
        let Some(newline) = request.iter().position(|b| *b == b'\n') else {
            return Duration::ZERO;
        };
        let (token, prompt) = (&request[..newline], &request[newline + 1..]);
        // A wrong token gets nothing, not even whether it was wrong.
        if !same_bytes(token, self.token.as_bytes()) {
            return Duration::ZERO;
        }
        let started = Instant::now();
        let prompt = String::from_utf8_lossy(prompt);
        let answer = session.answer(&prompt, command, alive);
        let waited = started.elapsed();
        let reply = match answer {
            Some(answer) => Zeroizing::new([b"+", answer.as_bytes()].concat()),
            None => Zeroizing::new(Vec::new()),
        };
        let _ = stream.set_write_timeout(Some(REQUEST_TIMEOUT));
        let _ = (&stream).write_all(&reply);
        waited
    }
}

/// All of a helper's request, or `None` when it is longer than `limit` or does
/// not end within `REQUEST_TIMEOUT` (a reader that trickles counts too).
fn read_request(stream: &TcpStream, limit: usize) -> Option<Vec<u8>> {
    // Accepted from a non-blocking listener, which some systems pass on.
    stream.set_nonblocking(false).ok()?;
    let until = Instant::now() + REQUEST_TIMEOUT;
    let mut request = Vec::new();
    let mut chunk = [0u8; 1024];
    loop {
        let left = until.saturating_duration_since(Instant::now());
        if left.is_zero() {
            return None;
        }
        stream.set_read_timeout(Some(left)).ok()?;
        match (&*stream).read(&mut chunk) {
            Ok(0) => return Some(request),
            Ok(n) => {
                request.extend_from_slice(&chunk[..n]);
                if request.len() > limit {
                    return None;
                }
            }
            Err(e) if e.kind() == std::io::ErrorKind::Interrupted => {}
            Err(_) => return None,
        }
    }
}

/// Equal, in a time that does not tell how much of `given` matched.
fn same_bytes(given: &[u8], expected: &[u8]) -> bool {
    given.len() == expected.len()
        && given
            .iter()
            .zip(expected)
            .fold(0u8, |diff, (a, b)| diff | (a ^ b))
            == 0
}

/// How the questions of one git command ended, when they stopped it.
pub(crate) enum Stop {
    Cancelled,
    TimedOut,
    /// Nobody to ask: no Sync or Pull the user started.
    NotAsked {
        prompt: String,
        login: bool,
    },
}

/// Who shows a question to the user.
pub type Asker = Arc<dyn Fn(GitPromptEvent) + Send + Sync>;

/// The answers of one action (a Sync: its fetch and its push), and what the
/// git command running now was answered with.
pub struct Session {
    asker: Option<Asker>,
    answer_timeout: Duration,
    /// Typed during this action, by question: a Sync's push is not asked again after its fetch.
    typed: HashMap<String, Zeroizing<String>>,
    /// Of the command running now: the questions asked, the remembered logins
    /// used, and what to remember once it succeeds.
    asked: HashSet<String>,
    used_saved: Vec<String>,
    to_save: Vec<(String, Zeroizing<String>)>,
    /// The server turned down a remembered login (git's `erase`).
    refused: bool,
    /// Where the command runs and its arguments, to find the remote it reaches.
    command: Option<(PathBuf, Vec<String>)>,
    /// That remote's `scheme://host[:port]`, once looked up.
    remote: Option<Option<String>>,
    pub(crate) stop: Option<Stop>,
}

impl Session {
    pub fn new(asker: Option<Asker>) -> Self {
        Self {
            asker,
            answer_timeout: ANSWER_TIMEOUT,
            typed: HashMap::new(),
            asked: HashSet::new(),
            used_saved: Vec::new(),
            to_save: Vec::new(),
            refused: false,
            command: None,
            remote: None,
            stop: None,
        }
    }

    #[doc(hidden)]
    pub fn with_answer_timeout(mut self, timeout: Duration) -> Self {
        self.answer_timeout = timeout;
        self
    }

    /// Before each git command: `args` run in `dir`.
    pub(crate) fn start_command(&mut self, dir: &std::path::Path, args: &[&str]) {
        self.asked.clear();
        self.used_saved.clear();
        self.to_save.clear();
        self.refused = false;
        self.command = Some((
            dir.to_path_buf(),
            args.iter().map(|a| a.to_string()).collect(),
        ));
        self.remote = None;
        self.stop = None;
    }

    /// The origin of the remote the command reaches: a URL among its arguments,
    /// or the URL of a remote it names. Looked up only when a remembered login
    /// could answer, as it takes a git command per name.
    fn remote_origin(&mut self) -> Option<String> {
        if let Some(known) = &self.remote {
            return known.clone();
        }
        let (dir, args) = self.command.as_ref()?;
        // As git reaches it: `insteadOf` applied, and a push to its `pushurl`,
        // whatever its form: an ssh one has no origin, so no remembered login.
        let get_url = |arg: &str| -> Option<String> {
            let ask = |cmd: &[&str]| {
                super::git_within(dir, cmd, Duration::from_secs(10))
                    .ok()
                    .map(|out| out.stdout.trim().to_string())
                    .filter(|url| !url.is_empty())
            };
            let pushes = args.first().is_some_and(|a| a == "push");
            pushes
                .then(|| ask(&["remote", "get-url", "--push", arg]))
                .flatten()
                .or_else(|| ask(&["ls-remote", "--get-url", arg]))
        };
        let url = args
            .iter()
            .skip(1)
            .filter(|arg| !arg.starts_with('-'))
            .find_map(|arg| get_url(arg));
        let origin = url.as_deref().and_then(origin_of);
        self.remote = Some(origin.clone());
        origin
    }

    /// The git command succeeded: remember what the user asked to.
    pub(crate) fn succeeded(&mut self) {
        let save: Vec<(String, String)> = self
            .to_save
            .drain(..)
            .map(|(key, value)| (key, value.to_string()))
            .collect();
        if save.is_empty() {
            return;
        }
        let saved = keychain::change_git_logins(&save, &[]);
        drop(Zeroizing::new(save));
        match saved {
            Ok(()) => {
                if let Some(asker) = &self.asker {
                    asker(GitPromptEvent::Remembered);
                }
            }
            Err(e) => crate::logs::log_local(
                "warn",
                "git_sync",
                format!("Could not remember the Git login: {e}"),
            ),
        }
    }

    /// The server answered 403 to a command a remembered password logged in:
    /// it is turned down as surely as with a 401 (a token without the scope).
    pub(crate) fn forbidden(&mut self) {
        let prefix = format!("{GIT_LOGIN_PREFIX}password:");
        self.refused |= self.used_saved.iter().any(|key| key.starts_with(&prefix));
    }

    /// The server turned down a remembered login: forget it, so that the next
    /// try asks. True when it did. Any other failure (a repository not found, a
    /// hook, the network) keeps it.
    pub(crate) fn forget_refused(&mut self) -> bool {
        if !self.refused || self.used_saved.is_empty() {
            return false;
        }
        let keys = std::mem::take(&mut self.used_saved);
        forget(&keys);
        true
    }

    fn answer(
        &mut self,
        prompt: &str,
        command: &str,
        alive: &mut dyn FnMut() -> bool,
    ) -> Option<Zeroizing<String>> {
        if let Some(url) = prompt.strip_prefix(REFUSED) {
            let refused = format!("{GIT_LOGIN_PREFIX}password:{url}");
            self.refused |= self.used_saved.contains(&refused);
            return None;
        }
        // One question gone unanswered ends the command: ssh would go on to the next.
        if self.stop.is_some() {
            return None;
        }
        let key = saved_key(prompt);
        if self.asked.insert(prompt.to_string()) {
            if let Some(typed) = self.typed.get(prompt) {
                return Some(typed.clone());
            }
            // Only for the remote this command reaches: an ssh server asking in
            // git's words during a push elsewhere gets nothing remembered.
            let saved = key.as_deref().and_then(keychain::git_login);
            if let Some(saved) = saved {
                let asked = quoted_url(prompt, "Username")
                    .or_else(|| quoted_url(prompt, "Password"))
                    .and_then(origin_of);
                if asked.is_some() && asked == self.remote_origin() {
                    self.used_saved.extend(key);
                    return Some(Zeroizing::new(saved));
                }
            }
        } else {
            // Asked again by the same command (ssh, for a passphrase): the last answer was wrong.
            self.typed.remove(prompt);
            if let Some(key) = key.filter(|key| self.used_saved.contains(key)) {
                self.used_saved.retain(|used| *used != key);
                forget(&[key]);
            }
        }
        let Some(asker) = self.asker.clone() else {
            self.stop = Some(Stop::NotAsked {
                prompt: shown(prompt).trim().to_string(),
                login: is_login(prompt),
            });
            return None;
        };
        let remember_key = remember_key(prompt);
        let remember_unavailable = remember_key
            .as_ref()
            .and_then(|_| keychain::git_logins_unavailable());
        let id = uuid::Uuid::new_v4().to_string();
        let (sender, replies) = mpsc::channel();
        PENDING.insert(id.clone(), sender);
        asker(GitPromptEvent::Ask(GitPrompt {
            id: id.clone(),
            prompt: shown(prompt),
            command: command.to_string(),
            secret: is_secret(prompt),
            can_remember: remember_key.is_some(),
            remember_unavailable: remember_unavailable.clone(),
        }));
        let until = Instant::now() + self.answer_timeout;
        let reply = loop {
            match replies
                .recv_timeout(ALIVE_POLL.min(until.saturating_duration_since(Instant::now())))
            {
                Err(RecvTimeoutError::Timeout) if Instant::now() >= until => {
                    break Err(RecvTimeoutError::Timeout)
                }
                // Git ended without the answer: nothing to stop, nobody to answer.
                Err(RecvTimeoutError::Timeout) if !alive() => break Ok(None),
                Err(RecvTimeoutError::Timeout) => {}
                Err(RecvTimeoutError::Disconnected) => break Ok(Some(Reply::Cancel)),
                Ok(reply) => break Ok(Some(reply)),
            }
        };
        PENDING.remove(&id);
        asker(GitPromptEvent::Closed { id });
        match reply {
            Ok(None) => None,
            Ok(Some(Reply::Answer { answer, remember })) => {
                if let Some(key) =
                    remember_key.filter(|_| remember && remember_unavailable.is_none())
                {
                    self.to_save.push((key, answer.clone()));
                    // With the user name typed for it: the next Sync asks neither.
                    if let Some((user_prompt, user)) = username_prompt_for(prompt)
                        .and_then(|p| self.typed.get(&p).map(|user| (p, user.clone())))
                    {
                        self.to_save
                            .push((saved_key(&user_prompt).expect("a user name question"), user));
                    }
                }
                self.typed.insert(prompt.to_string(), answer.clone());
                Some(answer)
            }
            Ok(Some(Reply::Cancel)) | Err(RecvTimeoutError::Disconnected) => {
                self.stop = Some(Stop::Cancelled);
                None
            }
            Err(RecvTimeoutError::Timeout) => {
                self.stop = Some(Stop::TimedOut);
                None
            }
        }
    }
}

fn forget(keys: &[String]) {
    if let Err(e) = keychain::change_git_logins(&[], keys) {
        crate::logs::log_local(
            "warn",
            "git_sync",
            format!("Could not forget a Git login it turned down: {e}"),
        );
    }
}

/// The URL in git's own question for a login: `<what> for '<url>': `. Git
/// writes it without a password, and these words are not translated.
fn quoted_url<'a>(prompt: &'a str, what: &str) -> Option<&'a str> {
    prompt
        .strip_prefix(what)?
        .strip_prefix(" for '")?
        .strip_suffix("': ")
}

/// `scheme://host[:port]` of a URL, without user or password, in lower case.
fn origin_of(url: &str) -> Option<String> {
    let bare = super::without_url_credentials(url);
    let (scheme, rest) = bare.split_once("://")?;
    let host = &rest[..rest.find('/').unwrap_or(rest.len())];
    (!host.is_empty()).then(|| format!("{scheme}://{host}").to_lowercase())
}

/// Where the answer to `prompt` is remembered: by the remote's URL, with the
/// user name for a password.
fn saved_key(prompt: &str) -> Option<String> {
    if let Some(url) = quoted_url(prompt, "Username") {
        return Some(format!("{GIT_LOGIN_PREFIX}user:{url}"));
    }
    remember_key(prompt)
}

/// A password or token for a remote, which the user may ask to remember.
fn remember_key(prompt: &str) -> Option<String> {
    quoted_url(prompt, "Password").map(|url| format!("{GIT_LOGIN_PREFIX}password:{url}"))
}

/// The question git asked for the user name of a password's URL.
fn username_prompt_for(password_prompt: &str) -> Option<String> {
    let url = quoted_url(password_prompt, "Password")?;
    let without_user = super::without_url_credentials(url);
    (without_user != url).then(|| format!("Username for '{without_user}': "))
}

/// The question as the user sees it: the URL git names, without its user.
fn shown(prompt: &str) -> String {
    match quoted_url(prompt, "Username").or_else(|| quoted_url(prompt, "Password")) {
        Some(url) => prompt.replacen(url, &super::without_url_credentials(url), 1),
        None => prompt.to_string(),
    }
}

/// A user name, password, token or passphrase, not ssh's yes/no about a host key.
fn is_login(prompt: &str) -> bool {
    !prompt.contains("(yes/no")
}

/// Typed hidden unless it is a user name or ssh's yes/no about a host key.
fn is_secret(prompt: &str) -> bool {
    !(prompt.starts_with("Username for ") || prompt.contains("(yes/no"))
}

thread_local! {
    static SESSION: RefCell<Option<Session>> = const { RefCell::new(None) };
}

/// While this lives, git commands on this thread ask in the app.
pub struct Asking(());

impl Asking {
    pub fn enter(session: Session) -> Self {
        SESSION.with(|current| *current.borrow_mut() = Some(session));
        Self(())
    }

    /// Ask through `app`'s windows: the main one shows the question.
    pub(crate) fn in_app(app: tauri::AppHandle) -> Self {
        Self::enter(Session::new(Some(Arc::new(move |event| {
            let _ = tauri::Emitter::emit(&app, PROMPT_EVENT, event);
        }))))
    }
}

impl Drop for Asking {
    fn drop(&mut self) {
        SESSION.with(|current| *current.borrow_mut() = None);
    }
}

/// Run `f` with this thread's session, or one that cannot ask.
pub(crate) fn in_session<T>(f: impl FnOnce(&mut Session) -> T) -> T {
    let entered = SESSION.with(|current| current.borrow_mut().take());
    let asks = entered.is_some();
    let mut session = entered.unwrap_or_else(|| Session::new(None));
    let result = f(&mut session);
    if asks {
        SESSION.with(|current| *current.borrow_mut() = Some(session));
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::storage::test_support::with_isolated_data_dir;
    use std::path::Path;

    const USER_Q: &str = "Username for 'https://git.example': ";
    const PASS_Q: &str = "Password for 'https://alice@git.example': ";
    /// A command that reaches the remote the questions are about.
    const FETCH: [&str; 2] = ["fetch", "https://git.example/r.git"];

    /// A session whose user answers with `answers` in turn, `None` for Cancel,
    /// and the questions it was shown.
    fn answering(
        answers: Vec<Option<(&'static str, bool)>>,
    ) -> (Session, Arc<Mutex<Vec<GitPrompt>>>) {
        let shown = Arc::new(Mutex::new(Vec::new()));
        let answers = Mutex::new(answers.into_iter());
        let seen = shown.clone();
        let asker: Asker = Arc::new(move |event| {
            let GitPromptEvent::Ask(prompt) = event else {
                return;
            };
            seen.lock().unwrap().push(prompt.clone());
            let next = answers.lock().unwrap().next().flatten();
            let id = prompt.id.clone();
            // From another thread, as the app's command does.
            std::thread::spawn(move || match next {
                Some((text, remember)) => answer(&id, text.to_string(), remember).unwrap(),
                None => cancel(&id),
            });
        });
        (Session::new(Some(asker)), shown)
    }

    fn ask(session: &mut Session, prompt: &str) -> Option<String> {
        session
            .answer(prompt, "git fetch origin", &mut || true)
            .map(|a| a.to_string())
    }

    #[test]
    fn questions_are_read_as_git_asks_them() {
        assert_eq!(
            saved_key(USER_Q).as_deref(),
            Some("git-login:user:https://git.example")
        );
        assert_eq!(
            saved_key(PASS_Q).as_deref(),
            Some("git-login:password:https://alice@git.example")
        );
        assert_eq!(username_prompt_for(PASS_Q).as_deref(), Some(USER_Q));
        assert!(remember_key(USER_Q).is_none());
        let passphrase = "Enter passphrase for key '/home/a/.ssh/id_ed25519': ";
        assert!(saved_key(passphrase).is_none());
        assert!(is_secret(passphrase) && is_secret(PASS_Q) && !is_secret(USER_Q));
        assert!(!is_secret(
            "Are you sure you want to continue connecting (yes/no/[fingerprint])? "
        ));
    }

    #[test]
    fn a_remembered_login_is_saved_after_success_and_answers_the_next_time() {
        with_isolated_data_dir(|| {
            let (mut session, shown) = answering(vec![Some(("alice", false)), Some(("tok", true))]);
            session.start_command(Path::new("."), &FETCH);
            assert_eq!(ask(&mut session, USER_Q).as_deref(), Some("alice"));
            assert_eq!(ask(&mut session, PASS_Q).as_deref(), Some("tok"));
            let asked = shown.lock().unwrap().clone();
            assert!(!asked[0].secret && !asked[0].can_remember);
            assert!(asked[1].secret && asked[1].can_remember);
            assert!(asked[1].remember_unavailable.is_none());
            // Not before git said it worked.
            assert!(keychain::git_login("git-login:password:https://alice@git.example").is_none());
            session.succeeded();

            // A new action, which nobody can be asked in.
            let mut later = Session::new(None);
            later.start_command(Path::new("."), &FETCH);
            assert_eq!(ask(&mut later, USER_Q).as_deref(), Some("alice"));
            assert_eq!(ask(&mut later, PASS_Q).as_deref(), Some("tok"));
            assert!(later.stop.is_none());
        });
    }

    #[test]
    fn a_login_git_turned_down_is_forgotten_and_asked_again() {
        with_isolated_data_dir(|| {
            keychain::change_git_logins(
                &[
                    ("git-login:user:https://git.example".into(), "alice".into()),
                    (
                        "git-login:password:https://alice@git.example".into(),
                        "old".into(),
                    ),
                ],
                &[],
            )
            .unwrap();
            let (mut session, shown) = answering(vec![Some(("bob", false)), Some(("new", false))]);
            session.start_command(Path::new("."), &FETCH);
            assert_eq!(ask(&mut session, USER_Q).as_deref(), Some("alice"));
            assert_eq!(ask(&mut session, PASS_Q).as_deref(), Some("old"));
            assert!(shown.lock().unwrap().is_empty());
            // A failure the server did not say was the login (a 404, a hook) keeps it.
            assert!(!session.forget_refused());
            assert!(keychain::git_login("git-login:user:https://git.example").is_some());
            // Git's `erase` of another login changes nothing either.
            assert!(ask(&mut session, &format!("{REFUSED}https://bob@git.example")).is_none());
            assert!(!session.forget_refused());
            // The server refused this one: forget, and try again.
            assert!(ask(&mut session, &format!("{REFUSED}https://alice@git.example")).is_none());
            assert!(session.forget_refused());
            assert!(keychain::git_login("git-login:user:https://git.example").is_none());
            assert!(keychain::git_login("git-login:password:https://alice@git.example").is_none());
            session.start_command(Path::new("."), &FETCH);
            assert_eq!(ask(&mut session, USER_Q).as_deref(), Some("bob"));
            assert_eq!(shown.lock().unwrap().len(), 1);
            assert!(!session.forget_refused());
        });
    }

    #[test]
    fn a_remembered_login_answers_only_for_the_remote_of_the_command() {
        with_isolated_data_dir(|| {
            keychain::change_git_logins(
                &[(
                    "git-login:password:https://alice@git.example".into(),
                    "tok".into(),
                )],
                &[],
            )
            .unwrap();
            let mut session = Session::new(None);
            // A hook, or an ssh server, asking in git's words during a push elsewhere.
            session.start_command(Path::new("."), &["push", "https://other.example/r.git"]);
            assert!(ask(&mut session, PASS_Q).is_none());
            assert!(matches!(session.stop, Some(Stop::NotAsked { .. })));
            // Same host, other port: another origin.
            session.start_command(Path::new("."), &["fetch", "https://git.example:8443/r.git"]);
            assert!(ask(&mut session, PASS_Q).is_none());
            session.start_command(Path::new("."), &["fetch", "HTTPS://Git.Example/r.git"]);
            assert_eq!(ask(&mut session, PASS_Q).as_deref(), Some("tok"));
        });
    }

    /// The remote as git reaches it: `insteadOf` applied, and a push to its `pushurl`.
    #[test]
    fn the_remote_of_a_named_remote_is_the_one_git_reaches() {
        let Some(fx) = super::super::tests::Fixture::new(true) else {
            return;
        };
        let run = |args: &[&str]| super::super::tests::run(&fx.repo, args);
        run(&["config", "url.https://git.example/.insteadOf", "ex:"]);
        run(&["remote", "set-url", "origin", "ex:r.git"]);
        run(&[
            "remote",
            "set-url",
            "--push",
            "origin",
            "https://push.example/r.git",
        ]);
        with_isolated_data_dir(|| {
            keychain::change_git_logins(
                &[(
                    "git-login:password:https://alice@git.example".into(),
                    "tok".into(),
                )],
                &[],
            )
            .unwrap();
            let mut session = Session::new(None);
            session.start_command(&fx.repo, &["fetch", "origin"]);
            assert_eq!(ask(&mut session, PASS_Q).as_deref(), Some("tok"));
            session.start_command(&fx.repo, &["push", "origin", "HEAD:main"]);
            assert!(ask(&mut session, PASS_Q).is_none());
        });
    }

    /// A push to an ssh `pushurl` is not given the https fetch URL's login.
    #[test]
    fn a_push_to_an_ssh_pushurl_gets_no_remembered_https_login() {
        let Some(fx) = super::super::tests::Fixture::new(true) else {
            return;
        };
        let run = |args: &[&str]| super::super::tests::run(&fx.repo, args);
        run(&["remote", "set-url", "origin", "https://git.example/r.git"]);
        run(&[
            "remote",
            "set-url",
            "--push",
            "origin",
            "git@git.example:r.git",
        ]);
        with_isolated_data_dir(|| {
            keychain::change_git_logins(
                &[(
                    "git-login:password:https://alice@git.example".into(),
                    "tok".into(),
                )],
                &[],
            )
            .unwrap();
            let mut session = Session::new(None);
            session.start_command(&fx.repo, &["fetch", "origin"]);
            assert_eq!(ask(&mut session, PASS_Q).as_deref(), Some("tok"));
            session.start_command(&fx.repo, &["push", "origin", "HEAD:main"]);
            assert!(ask(&mut session, PASS_Q).is_none());
        });
    }

    #[test]
    fn the_credential_helper_names_the_login_as_the_questions_do() {
        let erase = "protocol=https\nhost=git.example:8443\nusername=alice\npassword=tok\n";
        assert_eq!(
            login_url(erase.as_bytes()).as_deref(),
            Some("https://alice@git.example:8443")
        );
        assert_eq!(
            login_url("protocol=https\nhost=h\npath=r.git\n".as_bytes()).as_deref(),
            Some("https://h/r.git")
        );
        assert!(login_url("host=h\n".as_bytes()).is_none());
        assert_eq!(
            origin_of("https://alice:pw@Host:1/r").as_deref(),
            Some("https://host:1")
        );
        assert!(origin_of("origin").is_none());
    }

    #[test]
    fn a_question_asked_twice_by_one_command_is_asked_again() {
        with_isolated_data_dir(|| {
            let q = "Enter passphrase for key '/k': ";
            let (mut session, shown) =
                answering(vec![Some(("wrong", false)), Some(("right", false))]);
            session.start_command(Path::new("."), &FETCH);
            assert_eq!(ask(&mut session, q).as_deref(), Some("wrong"));
            assert_eq!(ask(&mut session, q).as_deref(), Some("right"));
            // The next command of the action gets the last answer without asking.
            session.start_command(Path::new("."), &FETCH);
            assert_eq!(ask(&mut session, q).as_deref(), Some("right"));
            assert_eq!(shown.lock().unwrap().len(), 2);
        });
    }

    #[test]
    fn cancel_stops_every_question_of_the_command() {
        with_isolated_data_dir(|| {
            let (mut session, shown) = answering(vec![None]);
            session.start_command(Path::new("."), &FETCH);
            assert!(ask(&mut session, USER_Q).is_none());
            assert!(matches!(session.stop, Some(Stop::Cancelled)));
            assert!(ask(&mut session, "user@host's password: ").is_none());
            assert_eq!(shown.lock().unwrap().len(), 1);
        });
    }

    #[test]
    fn nobody_to_ask_fails_with_the_question() {
        with_isolated_data_dir(|| {
            let mut session = Session::new(None);
            session.start_command(Path::new("."), &FETCH);
            assert!(ask(&mut session, USER_Q).is_none());
            assert!(
                matches!(&session.stop, Some(Stop::NotAsked { prompt, login: true }) if prompt == USER_Q.trim())
            );
            // Named by its kind, and with no user in what is shown.
            let host_key = "Are you sure you want to continue connecting (yes/no/[fingerprint])? ";
            session.start_command(Path::new("."), &FETCH);
            assert!(ask(&mut session, host_key).is_none());
            assert!(matches!(
                &session.stop,
                Some(Stop::NotAsked { login: false, .. })
            ));
            session.start_command(Path::new("."), &FETCH);
            assert!(ask(&mut session, PASS_Q).is_none());
            assert!(
                matches!(&session.stop, Some(Stop::NotAsked { prompt, .. }) if prompt == "Password for 'https://git.example':")
            );
        });
    }

    #[test]
    fn an_answer_nobody_gives_times_out() {
        with_isolated_data_dir(|| {
            let ids = Arc::new(Mutex::new(Vec::new()));
            let seen = ids.clone();
            let mut session = Session::new(Some(Arc::new(move |event| {
                if let GitPromptEvent::Ask(prompt) = event {
                    seen.lock().unwrap().push(prompt.id);
                }
            })))
            .with_answer_timeout(Duration::from_millis(50));
            session.start_command(Path::new("."), &FETCH);
            assert!(ask(&mut session, USER_Q).is_none());
            assert!(matches!(session.stop, Some(Stop::TimedOut)));
            let id = ids.lock().unwrap()[0].clone();
            assert!(!PENDING.contains_key(&id));
            assert!(answer(&id, "late".into(), false).is_err());
        });
    }

    #[test]
    fn a_question_git_no_longer_waits_for_goes() {
        with_isolated_data_dir(|| {
            let ids = Arc::new(Mutex::new(Vec::new()));
            let seen = ids.clone();
            let mut session = Session::new(Some(Arc::new(move |event| {
                seen.lock()
                    .unwrap()
                    .push(matches!(event, GitPromptEvent::Closed { .. }));
            })));
            session.start_command(Path::new("."), &FETCH);
            let started = Instant::now();
            assert!(session.answer(USER_Q, "git fetch", &mut || false).is_none());
            assert!(started.elapsed() < Duration::from_secs(5));
            // Not a cancel: git ended by itself, and the question was closed.
            assert!(session.stop.is_none());
            assert_eq!(*ids.lock().unwrap(), [false, true]);
        });
    }

    #[test]
    fn the_question_shown_has_no_user_in_its_url() {
        assert_eq!(shown(PASS_Q), "Password for 'https://git.example': ");
        assert_eq!(shown(USER_Q), USER_Q);
        let passphrase = "Enter passphrase for key '/home/a/.ssh/id_ed25519': ";
        assert_eq!(shown(passphrase), passphrase);
    }

    #[test]
    fn a_login_kept_tells_the_app_which_offers_to_protect_it() {
        with_isolated_data_dir(|| {
            let remembered = Arc::new(Mutex::new(0));
            let seen = remembered.clone();
            let mut session = Session::new(Some(Arc::new(move |event| {
                if matches!(event, GitPromptEvent::Remembered) {
                    *seen.lock().unwrap() += 1;
                }
            })));
            session.start_command(Path::new("."), &FETCH);
            session.succeeded();
            assert_eq!(*remembered.lock().unwrap(), 0, "nothing was kept");
            session.to_save.push((
                "git-login:password:https://alice@git.example".into(),
                Zeroizing::new("tok".into()),
            ));
            session.succeeded();
            assert_eq!(*remembered.lock().unwrap(), 1);
        });
    }

    #[test]
    fn a_403_forgets_only_a_remembered_password() {
        let mut session = Session::new(None);
        session.start_command(Path::new("."), &FETCH);
        session.forbidden();
        assert!(!session.forget_refused());
        session
            .used_saved
            .push("git-login:user:https://git.example".into());
        session.forbidden();
        assert!(!session.refused);
        session
            .used_saved
            .push("git-login:password:https://alice@git.example".into());
        session.forbidden();
        assert!(session.refused);
    }

    #[test]
    fn a_helper_the_user_set_is_left_in_place() {
        // The user's `SSH_ASKPASS` answers everything: SSIX sets nothing.
        assert!(Channel::unless_user_helper(true).is_none());
        // Otherwise only `SSH_ASKPASS`, after any `GIT_ASKPASS` or `core.askPass` of the user's.
        let channel = Channel::unless_user_helper(false).unwrap();
        let env = channel.env_for("ssix".into()).unwrap();
        let names: Vec<_> = env.iter().map(|(name, _)| *name).collect();
        assert!(names.contains(&"SSH_ASKPASS"));
        assert!(!names.contains(&"GIT_ASKPASS"));
    }

    #[test]
    fn answers_are_checked() {
        assert!(answer("nobody", "x".into(), false).is_err());
        let (sender, replies) = mpsc::channel();
        PENDING.insert("checked".into(), sender);
        assert_eq!(
            answer("checked", "a\nb".into(), false).unwrap_err(),
            "An answer is one line"
        );
        assert!(answer("checked", "x".repeat(MAX_ANSWER_BYTES + 1), false).is_err());
        answer("checked", "ok".into(), false).unwrap();
        PENDING.remove("checked");
        assert!(matches!(replies.try_recv(), Ok(Reply::Answer { .. })));
    }

    /// A raw client on the channel: what it gets back for `request`.
    fn exchange(channel: &Channel, session: &mut Session, request: Vec<u8>) -> Vec<u8> {
        let port = channel.listener.local_addr().unwrap().port();
        let client = std::thread::spawn(move || {
            let mut client = TcpStream::connect((Ipv4Addr::LOCALHOST, port)).unwrap();
            // A peer that sends its whole request: the server may close first on a long one.
            let _ = client.write_all(&request);
            let _ = client.shutdown(std::net::Shutdown::Write);
            let mut reply = Vec::new();
            let _ = client.read_to_end(&mut reply);
            reply
        });
        while !client.is_finished() {
            channel.serve(session, "git fetch", &mut || true);
            std::thread::sleep(Duration::from_millis(5));
        }
        client.join().unwrap()
    }

    #[test]
    fn the_channel_answers_only_its_token() {
        with_isolated_data_dir(|| {
            let channel = Channel::open().unwrap();
            let (mut session, shown) = answering(vec![Some(("alice", false))]);
            session.start_command(Path::new("."), &FETCH);
            let wrong = format!("{}\n{USER_Q}", "0".repeat(TOKEN_BYTES * 2));
            assert!(exchange(&channel, &mut session, wrong.into_bytes()).is_empty());
            assert!(shown.lock().unwrap().is_empty());
            let right = format!("{}\n{USER_Q}", channel.token.as_str());
            assert_eq!(
                exchange(&channel, &mut session, right.into_bytes()),
                b"+alice"
            );
        });
    }

    #[test]
    fn a_question_too_long_is_refused_unasked() {
        with_isolated_data_dir(|| {
            let channel = Channel::open().unwrap();
            let (mut session, shown) = answering(vec![Some(("alice", false))]);
            session.start_command(Path::new("."), &FETCH);
            let long = format!(
                "{}\n{}",
                channel.token.as_str(),
                "x".repeat(MAX_PROMPT_BYTES + 1)
            );
            assert!(exchange(&channel, &mut session, long.into_bytes()).is_empty());
            assert!(shown.lock().unwrap().is_empty());
        });
    }

    #[test]
    fn one_serve_answers_one_connection_so_git_s_deadline_is_looked_at() {
        let channel = Channel::open().unwrap();
        let port = channel.listener.local_addr().unwrap().port();
        let mut session = Session::new(None);
        // Two local programs that connect and say nothing.
        let silent: Vec<_> = (0..2)
            .map(|_| TcpStream::connect((Ipv4Addr::LOCALHOST, port)).unwrap())
            .collect();
        std::thread::sleep(Duration::from_millis(50));
        let started = Instant::now();
        channel.serve(&mut session, "git fetch", &mut || true);
        let took = started.elapsed();
        assert!(
            took >= REQUEST_TIMEOUT && took < REQUEST_TIMEOUT * 2,
            "{took:?}"
        );
        drop(silent);
    }

    #[test]
    fn a_helper_that_never_sends_its_question_is_dropped() {
        let channel = Channel::open().unwrap();
        let port = channel.listener.local_addr().unwrap().port();
        let mut session = Session::new(None);
        let started = Instant::now();
        // Sends part of a token, then nothing, and waits.
        let client = std::thread::spawn(move || {
            let mut client = TcpStream::connect((Ipv4Addr::LOCALHOST, port)).unwrap();
            client.write_all(b"00").unwrap();
            let mut reply = Vec::new();
            let _ = client.read_to_end(&mut reply);
            reply
        });
        while !client.is_finished() && started.elapsed() < REQUEST_TIMEOUT * 3 {
            channel.serve(&mut session, "git fetch", &mut || true);
            std::thread::sleep(Duration::from_millis(5));
        }
        assert!(client.join().unwrap().is_empty());
        let took = started.elapsed();
        assert!(
            took >= REQUEST_TIMEOUT && took < REQUEST_TIMEOUT * 2,
            "{took:?}"
        );
        assert!(session.stop.is_none());
    }
}
