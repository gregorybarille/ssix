//! SSH key generation and remote installation (`ssh-copy-id` equivalent).
//!
//! - `generate_ssh_key`: creates an ed25519 keypair, optionally written to disk
//!   under `~/.ssh/` or a user-supplied path, or kept inline (returned as text
//!   only) so it can be stored in SSIX's secrets file.
//! - `ssh_install_public_key_by_credential`: opens a one-shot ssh2 password
//!   session to the target host (through its jump host, which signs in with its
//!   own saved credential, and checking the host key under the connection's
//!   alias) and idempotently appends a public key line to
//!   `~/.ssh/authorized_keys` with the standard 700/600 permission setup.

use crate::commands::blocking;
use crate::commands::ssh::resolve_endpoint;
use crate::error::CommandError;
use crate::ssh::{open_authenticated_session_via, read_short, AuthMethod, Endpoint};
use rand_core::OsRng;
use serde::{Deserialize, Serialize};
use ssh_key::{LineEnding, PrivateKey};
use std::path::{Path, PathBuf};

/// The form shows this as it is, so the rule has one wording.
const RELATIVE_PATH_ERROR: &str = "Custom path must be an absolute path; ~ is not expanded";

#[derive(Debug, Deserialize)]
#[serde(rename_all = "snake_case", tag = "storage")]
pub enum KeyStorage {
    /// Write to `~/.ssh/<derived_name>` and `<derived_name>.pub`.
    Default,
    /// Write to the given absolute path (and `<path>.pub`).
    CustomPath { path: String },
    /// Don't write to disk; return the key contents only.
    Inline,
}

#[derive(Debug, Deserialize)]
pub struct GenerateSshKeyInput {
    #[serde(flatten)]
    pub storage: KeyStorage,
    /// Used to derive the default filename (e.g. credential name, "my-server"
    /// becomes `id_ed25519_my-server`). Required for `Default` storage; ignored
    /// otherwise.
    #[serde(default)]
    pub name_hint: Option<String>,
    #[serde(default)]
    pub passphrase: Option<String>,
    /// Optional comment for the public key line. Defaults to `ssix@<hostname>`.
    #[serde(default)]
    pub comment: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct GeneratedKey {
    /// Path to the private key on disk, if it was written.
    pub private_key_path: Option<String>,
    /// The private key in OpenSSH PEM form when it is kept inline, for the
    /// credential form to save. Empty when it was written to disk: the file
    /// is the only copy, and none crosses to the webview.
    pub private_key: String,
    /// Public key as a single line, e.g. `ssh-ed25519 AAAA... comment`.
    pub public_key: String,
}

/// Sanitise a free-form name to safe filename characters (alnum, `-`, `_`).
fn sanitise_name(input: &str) -> String {
    let cleaned: String = input
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '-' || c == '_' {
                c
            } else {
                '_'
            }
        })
        .collect();
    let trimmed = cleaned.trim_matches('_').to_string();
    if trimmed.is_empty() {
        "ssix".to_string()
    } else {
        trimmed
    }
}

/// Pick a non-existing path under `~/.ssh/id_ed25519_<name>`, suffixing with
/// `_2`, `_3`, ... if the file already exists.
fn default_key_path(name_hint: Option<&str>) -> Result<PathBuf, String> {
    let home = dirs::home_dir().ok_or_else(|| "Could not resolve home directory".to_string())?;
    let ssh_dir = home.join(".ssh");
    let base = match name_hint {
        Some(s) if !s.trim().is_empty() => format!("id_ed25519_{}", sanitise_name(s)),
        _ => "id_ed25519_ssix".to_string(),
    };
    let mut candidate = ssh_dir.join(&base);
    let mut counter: u32 = 2;
    // A link counts even when its target is gone: the create would refuse it.
    let taken = |path: &Path| path.symlink_metadata().is_ok();
    while taken(&candidate) || taken(&public_key_path(&candidate)) {
        candidate = ssh_dir.join(format!("{}_{}", base, counter));
        counter += 1;
        if counter > 1000 {
            return Err("Could not find a free filename under ~/.ssh".to_string());
        }
    }
    Ok(candidate)
}

/// Where a key's public half goes: `<path>.pub`, as ssh-keygen does and as
/// `derive_public_key_for_credential` reads it, whatever `path` ends in.
fn public_key_path(path: &Path) -> PathBuf {
    let mut public = path.as_os_str().to_os_string();
    public.push(".pub");
    public.into()
}

fn write_key_files(path: &Path, private_pem: &str, public_line: &str) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        #[cfg(unix)]
        let created = !parent.exists();
        std::fs::create_dir_all(parent).map_err(|e| format!("create dir: {}", e))?;
        // A folder that was already there is not ours to tighten.
        #[cfg(unix)]
        if created {
            use std::os::unix::fs::PermissionsExt;
            let _ = std::fs::set_permissions(parent, std::fs::Permissions::from_mode(0o700));
        }
    }
    // Each half is created exclusively, never `exists()` then a rename, so a
    // file or link already there is refused, even one made a moment ago. The
    // key goes straight into its own 0600 file: no temp copy of it is left
    // behind by a crash (nothing cleans up temp files outside the data
    // folder), and there is no older file a partial write could replace.
    create_new_file(path, private_pem.as_bytes(), 0o600)?;
    let pub_path = public_key_path(path);
    if let Err(e) = create_new_file(&pub_path, public_line.as_bytes(), 0o644) {
        // Half a pair is no use, and the private half is a secret.
        let _ = std::fs::remove_file(path);
        return Err(e);
    }
    #[cfg(unix)]
    if let Some(dir) = path.parent().and_then(|p| std::fs::File::open(p).ok()) {
        let _ = dir.sync_all();
    }
    Ok(())
}

/// Create `path`, which must not exist, holding `content` with `mode`. A
/// failure after the create removes the file.
fn create_new_file(path: &Path, content: &[u8], mode: u32) -> Result<(), String> {
    use std::io::Write;
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(mode);
    }
    #[cfg(not(unix))]
    let _ = mode;
    let mut file = options.open(path).map_err(|e| match e.kind() {
        std::io::ErrorKind::AlreadyExists => {
            format!("Refusing to overwrite existing file at {}", path.display())
        }
        _ => format!("create {}: {}", path.display(), e),
    })?;
    // Windows ignores the mode: the file takes its folder's ACL, which can let
    // other accounts read a private key. Locked to this account before it is written.
    #[cfg(windows)]
    if mode & 0o077 == 0 {
        if let Err(e) = lock_to_owner(path) {
            drop(file);
            let _ = std::fs::remove_file(path);
            return Err(e);
        }
    }
    let written = (|| {
        // The umask only takes bits away: 0644 stays 0644 under a 077 umask.
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            file.set_permissions(std::fs::Permissions::from_mode(mode))?;
        }
        file.write_all(content)?;
        file.sync_all()
    })();
    written.map_err(|e| {
        let _ = std::fs::remove_file(path);
        format!("write {}: {}", path.display(), e)
    })
}

/// `icacls` with arguments, no shell: inherited entries removed and every
/// other grant replaced by full control for `account` alone.
#[cfg(any(windows, test))]
fn owner_only_command(icacls: &Path, path: &Path, account: &str) -> std::process::Command {
    let mut command = std::process::Command::new(icacls);
    command
        .arg(path)
        .arg("/inheritance:r")
        .arg("/grant:r")
        .arg(format!("{account}:F"));
    command
}

#[cfg(windows)]
fn lock_to_owner(path: &Path) -> Result<(), String> {
    use std::os::windows::process::CommandExt;
    let refused = |why: String| {
        format!(
            "Could not make {} readable only by you ({why}), so it was not kept",
            path.display()
        )
    };
    let user = std::env::var("USERNAME").map_err(|_| refused("no USERNAME".to_string()))?;
    let account = match std::env::var("USERDOMAIN") {
        Ok(domain) if !domain.is_empty() => format!("{domain}\\{user}"),
        _ => user,
    };
    // By its full path: a search would look in the app's own folder first.
    let root = std::env::var_os("SystemRoot").unwrap_or_else(|| r"C:\Windows".into());
    let icacls = Path::new(&root).join(r"System32\icacls.exe");
    let output = owner_only_command(&icacls, path, &account)
        .creation_flags(crate::ssh::proxy::CREATE_NO_WINDOW)
        .output()
        .map_err(|e| refused(e.to_string()))?;
    if output.status.success() {
        Ok(())
    } else {
        let said = [output.stdout, output.stderr].concat();
        Err(refused(String::from_utf8_lossy(&said).trim().to_string()))
    }
}

#[tauri::command]
pub async fn generate_ssh_key(input: GenerateSshKeyInput) -> Result<GeneratedKey, CommandError> {
    blocking(move || generate_ssh_key_sync(input)).await
}

pub(crate) fn generate_ssh_key_sync(input: GenerateSshKeyInput) -> Result<GeneratedKey, String> {
    let mut private = PrivateKey::random(&mut OsRng, ssh_key::Algorithm::Ed25519)
        .map_err(|e| format!("Key generation failed: {}", e))?;

    // A newline would make the public key two lines.
    if input
        .comment
        .as_deref()
        .is_some_and(|c| c.chars().any(char::is_control))
    {
        return Err("Key comment must not contain control characters".to_string());
    }
    let comment = input.comment.unwrap_or_else(|| {
        let host = hostname().unwrap_or_else(|| "ssix".to_string());
        format!("ssix@{}", host)
    });
    private.set_comment(comment);

    // Optionally encrypt with a passphrase.
    let private_owned: PrivateKey = if let Some(pp) = input.passphrase.as_deref() {
        if pp.is_empty() {
            private
        } else {
            private
                .encrypt(&mut OsRng, pp)
                .map_err(|e| format!("Failed to encrypt key with passphrase: {}", e))?
        }
    } else {
        private
    };

    let private_pem = private_owned
        .to_openssh(LineEnding::LF)
        .map_err(|e| format!("Serialise private key: {}", e))?
        .to_string();
    let public_line = private_owned
        .public_key()
        .to_openssh()
        .map_err(|e| format!("Serialise public key: {}", e))?;

    let path_written: Option<String> = match input.storage {
        KeyStorage::Inline => None,
        KeyStorage::Default => {
            let p = default_key_path(input.name_hint.as_deref())?;
            write_key_files(&p, &private_pem, &public_line)?;
            Some(p.to_string_lossy().to_string())
        }
        KeyStorage::CustomPath { path } => {
            let p = PathBuf::from(&path);
            // Nothing expands `~`, so it would be a folder of that name in the
            // app's working directory.
            if !p.is_absolute() {
                return Err(RELATIVE_PATH_ERROR.to_string());
            }
            write_key_files(&p, &private_pem, &public_line)?;
            Some(p.to_string_lossy().to_string())
        }
    };

    Ok(GeneratedKey {
        private_key: match path_written {
            Some(_) => String::new(),
            None => private_pem,
        },
        private_key_path: path_written,
        public_key: public_line,
    })
}

/// This machine's name. Not from `HOSTNAME`, which a shell sets but an app
/// started from the desktop does not have.
#[cfg(unix)]
fn hostname() -> Option<String> {
    let mut buf = [0u8; 256];
    // SAFETY: libc writes at most the length given, which leaves the last byte
    // a NUL even when the name is cut short.
    if unsafe { libc::gethostname(buf.as_mut_ptr().cast(), buf.len() - 1) } != 0 {
        return None;
    }
    let name = std::ffi::CStr::from_bytes_until_nul(&buf)
        .ok()?
        .to_str()
        .ok()?;
    (!name.is_empty()).then(|| name.to_string())
}

#[cfg(not(unix))]
fn hostname() -> Option<String> {
    ["COMPUTERNAME", "HOSTNAME", "HOST"]
        .iter()
        .find_map(|name| std::env::var(name).ok())
}

/// Single-quote-escape a string for a POSIX shell: `'` becomes `'\''`. The
/// backslashes before a quote go outside as well: fish would take the last for
/// an escape, and run what follows. Any other stays, as PowerShell, which gets
/// `cd 'C:\data'`, reads no other form.
pub fn shell_single_quote(s: &str) -> String {
    let mut pieces = s.split('\'').peekable();
    let mut quoted = String::from("'");
    while let Some(piece) = pieces.next() {
        if pieces.peek().is_none() {
            quoted.push_str(piece);
            break;
        }
        let text = piece.trim_end_matches('\\');
        quoted.push_str(text);
        quoted.push('\'');
        quoted.push_str(&r"\\".repeat(piece.len() - text.len()));
        quoted.push_str(r"\''");
    }
    quoted + "'"
}

/// [`shell_single_quote`] with every `\` outside the quotes: the same text to
/// any POSIX shell and to fish, whatever it holds. Not for PowerShell.
pub fn unix_single_quote(s: &str) -> String {
    let mut quoted = String::from("'");
    for c in s.chars() {
        match c {
            '\'' => quoted.push_str(r"'\''"),
            '\\' => quoted.push_str(r"'\\'"),
            _ => quoted.push(c),
        }
    }
    quoted + "'"
}

/// Build the idempotent shell command that installs `public_key` into
/// `~/.ssh/authorized_keys`. Extracted as a pure function so it can be
/// unit-tested without a real SSH connection.
///
/// Properties:
/// - **Idempotent.** `grep -qxF` checks for the exact line before
///   appending; running the script repeatedly never produces duplicate
///   entries.
/// - **Newline-safe at EOF.** If `authorized_keys` exists but lacks a
///   trailing newline, the script prepends one before appending so the
///   new entry is not concatenated onto the previous (otherwise valid)
///   key. We use `tail -c1` rather than `wc -l` because the latter
///   reports the count of complete lines, hiding the missing-newline
///   case.
/// - **CRLF / trailing-whitespace tolerant on input.** The supplied
///   public key is trimmed of trailing `\r` and `\n` so a key copied
///   from a Windows clipboard or read from a file with CRLF line
///   endings is still recognised as the same line by `grep -qxF`.
/// - **Permissions enforced.** `~/.ssh` is chmod 700, the file 600
///   (matching ssh-copy-id), so a freshly created file passes the
///   default sshd `StrictModes` check.
pub fn build_install_script(public_key: &str) -> String {
    // Trim trailing newlines AND carriage returns so the literal we
    // append is exactly one line (and CRLF input matches LF entries).
    let key_line = public_key.trim_end_matches(['\n', '\r']);
    let q = shell_single_quote(key_line);
    format!(
        "set -e; \
         mkdir -p \"$HOME/.ssh\"; \
         chmod 700 \"$HOME/.ssh\"; \
         touch \"$HOME/.ssh/authorized_keys\"; \
         chmod 600 \"$HOME/.ssh/authorized_keys\"; \
         if ! grep -qxF -- {q} \"$HOME/.ssh/authorized_keys\"; then \
           if [ -s \"$HOME/.ssh/authorized_keys\" ] \
              && [ \"$(tail -c1 \"$HOME/.ssh/authorized_keys\" | od -An -c | tr -d ' ')\" != \"\\n\" ]; then \
             printf '\\n' >> \"$HOME/.ssh/authorized_keys\"; \
           fi; \
           printf '%s\\n' {q} >> \"$HOME/.ssh/authorized_keys\"; \
         fi"
    )
}

/// The install script as a command for any login shell: a csh or fish one
/// would stop at its `$(...)` or `[ ... ]`.
fn install_command(public_key: &str) -> String {
    format!(
        "exec sh -c {}",
        unix_single_quote(&build_install_script(public_key))
    )
}

/// The jump host an install goes through: signed in with its own saved
/// credential, as a jump connection's shell is.
#[derive(Debug, Deserialize)]
pub struct InstallJumpHost {
    pub host: String,
    pub port: u16,
    pub credential_id: String,
}

#[derive(Debug, Deserialize)]
pub struct InstallPublicKeyByCredentialInput {
    pub credential_id: String,
    pub host: String,
    pub port: u16,
    pub username: String,
    pub password: String,
    /// The connection's host key alias: the target's key is checked under it.
    #[serde(default)]
    pub host_key_alias: Option<String>,
    /// The jump host of a jump connection. The password is the target's only.
    #[serde(default)]
    pub jump_host: Option<InstallJumpHost>,
    /// The connection's proxy command: it reaches the jump host if there is
    /// one, the target otherwise, as for a shell.
    #[serde(default)]
    pub proxy_command: Option<String>,
}

/// The jump host (if any) and target an install signs in to, as a shell on the
/// same connection would.
fn install_route(
    input: &InstallPublicKeyByCredentialInput,
) -> Result<(Option<Endpoint>, Endpoint), String> {
    let alias = input
        .host_key_alias
        .as_deref()
        .map(str::trim)
        .filter(|a| !a.is_empty());
    use crate::commands::connections::check_host;
    if let Some(alias) = alias {
        check_host("Host key alias", alias)?;
    }
    check_host("Host", &input.host)?;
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
    let target = Endpoint {
        host: crate::ssh_config::host_name_of(&input.host)?,
        port: input.port,
        username: input.username.clone(),
        auth: AuthMethod::Password(input.password.clone()),
        proxy_command: None,
        host_key_alias: None,
    }
    .recorded_as(alias);
    let gateway = match &input.jump_host {
        Some(jump) => {
            check_host("Jump host", &jump.host)?;
            Some(
                resolve_endpoint(
                    &crate::storage::load_data()?.credentials,
                    &jump.host,
                    jump.port,
                    &jump.credential_id,
                )?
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

// Behind `ssh_install_public_key_by_credential`, which derives the public key
// from the stored credential so the frontend never handles it.
fn install_public_key(
    input: &InstallPublicKeyByCredentialInput,
    public_key: &str,
) -> Result<(), String> {
    if public_key.trim().is_empty() {
        return Err("Public key is empty".to_string());
    }

    let (gateway, target) = install_route(input)?;
    let session = open_authenticated_session_via(gateway.as_ref(), &target, 0, None)?;

    let mut channel = session
        .channel_session()
        .map_err(|e| format!("Channel open failed: {}", e))?;

    channel
        .exec(&install_command(public_key))
        .map_err(|e| format!("exec failed: {}", e))?;

    let stdout = read_short(&mut channel);
    // At the cap: reading stderr could wait behind the stdout left unread.
    if stdout.len() as u64 >= crate::ssh::SHORT_OUTPUT_MAX {
        return Err(
            "The server sent more output than expected; check its authorized_keys by hand"
                .to_string(),
        );
    }
    let stderr = read_short(channel.stderr());

    channel
        .wait_close()
        .map_err(|e| format!("wait_close failed: {}", e))?;
    let exit = channel.exit_status().unwrap_or(-1);
    if exit != 0 {
        return Err(format!(
            "Remote install failed (exit {}): {}",
            exit,
            if stderr.is_empty() { stdout } else { stderr }
        ));
    }
    Ok(())
}

/// Derive the public key for a stored ssh_key credential and install it on
/// the remote host. Convenience wrapper used by the frontend so it doesn't
/// need to pass the public key text around.
#[tauri::command]
pub async fn ssh_install_public_key_by_credential(
    input: InstallPublicKeyByCredentialInput,
) -> Result<(), CommandError> {
    blocking(move || {
        let public_key = derive_public_key_for_credential(&input.credential_id)?;
        install_public_key(&input, &public_key)
    })
    .await
}

/// Look up an ssh_key credential by id and produce the corresponding public
/// key as a single OpenSSH-format line.
///
/// Resolution order:
/// 1. Inline private key (from secrets.json) → derive public key in memory.
/// 2. Path-based key with a sibling `<path>.pub` file → read it.
/// 3. Path-based key without sibling `.pub` → derive from the private key file
///    (only works for unencrypted keys; otherwise returns an error asking the
///    user to provide a `.pub` file).
fn derive_public_key_for_credential(credential_id: &str) -> Result<String, String> {
    use crate::models::CredentialKind;
    let mut data = crate::storage::load_data()?;
    let cred = data
        .credentials
        .iter_mut()
        .find(|c| c.id == credential_id)
        .ok_or_else(|| format!("Credential {} not found", credential_id))?;
    crate::storage::keychain::enrich_credential(cred)?;
    match &cred.kind {
        CredentialKind::Password { .. } => {
            Err("This credential is a password, not an SSH key".to_string())
        }
        CredentialKind::Agent { .. } => {
            Err("This credential uses the SSH agent; its public key is not stored here".to_string())
        }
        CredentialKind::SshKey {
            private_key,
            private_key_path,
            passphrase,
        } => {
            if let Some(pk) = private_key.as_deref() {
                public_key_from_private_text(pk, passphrase.as_deref())
            } else if let Some(path) = private_key_path.as_deref() {
                // Saved as typed, as for logging in (`resolve_credential`).
                let path = &crate::ssh_config::expand_home(path);
                let pub_path = format!("{}.pub", path);
                if let Ok(contents) = std::fs::read_to_string(&pub_path) {
                    let line = contents.lines().next().unwrap_or("").trim().to_string();
                    if line.is_empty() {
                        Err(format!("Public key file {} is empty", pub_path))
                    } else {
                        Ok(line)
                    }
                } else {
                    let priv_text = std::fs::read_to_string(path)
                        .map_err(|e| format!("Could not read {}: {}", path, e))?;
                    public_key_from_private_text(&priv_text, passphrase.as_deref())
                }
            } else {
                Err("Credential has neither inline key nor path".to_string())
            }
        }
    }
}

fn public_key_from_private_text(
    private_text: &str,
    passphrase: Option<&str>,
) -> Result<String, String> {
    let parsed = PrivateKey::from_openssh(private_text)
        .map_err(|e| format!("Could not parse private key: {}", e))?;
    let unlocked = if parsed.is_encrypted() {
        let pp = passphrase.ok_or_else(|| {
            "Private key is encrypted; cannot derive public key without passphrase".to_string()
        })?;
        parsed
            .decrypt(pp)
            .map_err(|e| format!("Failed to decrypt private key: {}", e))?
    } else {
        parsed
    };
    unlocked
        .public_key()
        .to_openssh()
        .map_err(|e| format!("Failed to serialise public key: {}", e))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// What locks a private key to its owner on Windows: run there only, so
    /// here the command is checked as built.
    #[test]
    fn a_private_key_on_windows_is_locked_to_its_owner_by_icacls() {
        let command =
            owner_only_command(Path::new("icacls"), Path::new("C:\\keys\\id x"), "PC\\me");
        assert_eq!(command.get_program(), "icacls");
        let args: Vec<_> = command.get_args().collect();
        assert_eq!(
            args,
            ["C:\\keys\\id x", "/inheritance:r", "/grant:r", "PC\\me:F"]
        );
    }

    #[test]
    fn sanitise_name_strips_unsafe_chars() {
        assert_eq!(sanitise_name("my server!"), "my_server");
        assert_eq!(sanitise_name("../etc/passwd"), "etc_passwd");
        assert_eq!(sanitise_name(""), "ssix");
        assert_eq!(sanitise_name("ok-name_1"), "ok-name_1");
    }

    #[cfg(unix)]
    #[test]
    fn the_hostname_comes_from_the_system() {
        assert!(hostname().is_some_and(|name| !name.is_empty()));
    }

    #[test]
    fn shell_single_quote_escapes_quotes() {
        assert_eq!(shell_single_quote("abc"), "'abc'");
        assert_eq!(shell_single_quote("a'b"), "'a'\\''b'");
        assert_eq!(shell_single_quote("'"), "''\\'''");
        assert_eq!(shell_single_quote(r"C:\data"), r"'C:\data'");
        assert_eq!(shell_single_quote(r"a\\'; id #"), r"'a'\\\\\''; id #'");
        assert_eq!(unix_single_quote(r"a\"), r"'a'\\''");
        assert_eq!(unix_single_quote(r"\'; id"), r"''\\''\''; id'");
    }

    #[test]
    fn build_install_script_quotes_key_and_uses_grep_qxf() {
        let key = "ssh-ed25519 AAAA test@host";
        let script = build_install_script(key);
        assert!(script.contains("grep -qxF"));
        assert!(script.contains("authorized_keys"));
        assert!(script.contains("'ssh-ed25519 AAAA test@host'"));
        assert!(script.contains("chmod 700"));
        assert!(script.contains("chmod 600"));
    }

    #[test]
    fn build_install_script_handles_quotes_in_key_comment() {
        // Highly unusual but nothing should break shell parsing.
        let key = "ssh-ed25519 AAAA user's@host";
        let script = build_install_script(key);
        // The escaped form should appear; no unescaped single quote inside the
        // key literal.
        assert!(script.contains("user'\\''s@host"));
    }

    #[cfg(unix)]
    #[test]
    fn the_install_command_runs_under_sh_and_keeps_a_quoted_comment() {
        let key = "ssh-ed25519 AAAA user's@host";
        let command = install_command(key);
        assert!(command.starts_with("exec sh -c '"), "{command}");
        let home = temp_dir();
        let status = std::process::Command::new("sh")
            .arg("-c")
            .arg(&command)
            .env("HOME", &home)
            .status()
            .unwrap();
        assert!(status.success());
        let installed = std::fs::read_to_string(home.join(".ssh/authorized_keys")).unwrap();
        let _ = std::fs::remove_dir_all(&home);
        assert_eq!(installed, format!("{key}\n"));
    }

    #[test]
    fn build_install_script_strips_trailing_newline() {
        let key = "ssh-ed25519 AAAA x\n";
        let script = build_install_script(key);
        assert!(!script.contains("x\n'"));
        assert!(script.contains("'ssh-ed25519 AAAA x'"));
    }

    #[test]
    fn build_install_script_strips_trailing_crlf_for_grep_match() {
        // A key copied from a Windows clipboard or read from a CRLF
        // file should match the same literal that grep -qxF compares
        // against the (LF-only) line in authorized_keys.
        let key = "ssh-ed25519 AAAA x\r\n";
        let script = build_install_script(key);
        assert!(script.contains("'ssh-ed25519 AAAA x'"));
        assert!(!script.contains("\\r"));
    }

    #[test]
    fn build_install_script_uses_grep_qxf_for_idempotency() {
        // Re-asserts the property: running this script twice must not
        // produce duplicate authorized_keys entries. We check the
        // exact-line, fixed-string match flags rather than running the
        // shell.
        let script = build_install_script("ssh-ed25519 AAAA test@host");
        // -q (quiet), -x (whole-line), -F (fixed string).
        assert!(
            script.contains("grep -qxF"),
            "missing exact-line guard; running twice would duplicate entries"
        );
        // The append is gated by the negated grep result.
        assert!(script.contains("if ! grep -qxF"));
    }

    #[test]
    fn build_install_script_prepends_newline_when_authorized_keys_lacks_eof_lf() {
        // If authorized_keys exists with no trailing newline, appending
        // a new entry would concatenate it onto the previous line and
        // corrupt the previous entry. The script must detect this and
        // emit a leading '\n' before the new entry.
        let script = build_install_script("ssh-ed25519 AAAA new@host");
        assert!(
            script.contains("tail -c1"),
            "must inspect the last byte of authorized_keys to detect missing EOF newline"
        );
        // Guards: the file must exist AND be non-empty before we look.
        assert!(script.contains("[ -s \"$HOME/.ssh/authorized_keys\" ]"));
        // The corrective newline is a literal printf '\n'.
        assert!(script.contains("printf '\\n' >> \"$HOME/.ssh/authorized_keys\""));
    }

    #[test]
    fn build_install_script_enforces_ssh_dir_and_file_modes() {
        let script = build_install_script("ssh-ed25519 AAAA x");
        assert!(script.contains("chmod 700 \"$HOME/.ssh\""));
        assert!(script.contains("chmod 600 \"$HOME/.ssh/authorized_keys\""));
    }

    #[test]
    fn generate_ssh_key_inline_returns_parseable_keypair() {
        let out = generate_ssh_key_sync(GenerateSshKeyInput {
            storage: KeyStorage::Inline,
            name_hint: None,
            passphrase: None,
            comment: Some("test@ssix".into()),
        })
        .unwrap();
        assert!(out.private_key_path.is_none());
        assert!(out.private_key.contains("BEGIN OPENSSH PRIVATE KEY"));
        assert!(out.public_key.starts_with("ssh-ed25519 "));
        assert!(out.public_key.contains("test@ssix"));
        // Round-trip parse.
        let parsed = PrivateKey::from_openssh(&out.private_key).unwrap();
        assert!(matches!(parsed.algorithm(), ssh_key::Algorithm::Ed25519));
    }

    #[test]
    fn generate_ssh_key_custom_path_writes_files_and_refuses_overwrite() {
        let dir = std::env::temp_dir().join(format!("ssix-keygen-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("id_test");
        let out = generate_ssh_key_sync(GenerateSshKeyInput {
            storage: KeyStorage::CustomPath {
                path: path.to_string_lossy().to_string(),
            },
            name_hint: None,
            passphrase: None,
            comment: None,
        })
        .unwrap();
        assert_eq!(
            out.private_key_path.as_deref(),
            Some(path.to_string_lossy().as_ref())
        );
        assert!(path.exists());
        assert!(out.private_key.is_empty(), "a key on disk stays there");
        assert!(path.with_extension("pub").exists());
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = std::fs::metadata(&path).unwrap().permissions().mode() & 0o777;
            assert_eq!(mode, 0o600);
            // Also pin the public-key mode. The
            // atomic_write helper applies the requested mode to the
            // temp BEFORE the payload is written, so a mid-write
            // crash never leaks a private key as world-readable.
            // The .pub file is always 0o644 (world-readable is
            // intentional — it's the public half).
            let pub_mode = std::fs::metadata(path.with_extension("pub"))
                .unwrap()
                .permissions()
                .mode()
                & 0o777;
            assert_eq!(pub_mode, 0o644);
        }
        // Refuse to overwrite.
        let err = generate_ssh_key_sync(GenerateSshKeyInput {
            storage: KeyStorage::CustomPath {
                path: path.to_string_lossy().to_string(),
            },
            name_hint: None,
            passphrase: None,
            comment: None,
        })
        .unwrap_err();
        assert!(err.contains("Refusing to overwrite"));
        let _ = std::fs::remove_dir_all(&dir);
    }

    fn generate_at(path: &Path) -> Result<GeneratedKey, String> {
        generate_ssh_key_sync(GenerateSshKeyInput {
            storage: KeyStorage::CustomPath {
                path: path.to_string_lossy().to_string(),
            },
            name_hint: None,
            passphrase: None,
            comment: None,
        })
    }

    fn temp_dir() -> PathBuf {
        let dir = std::env::temp_dir().join(format!("ssix-keygen-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn a_dotted_key_name_leaves_another_keys_public_half_alone() {
        let dir = temp_dir();
        let other_public = dir.join("id_ed25519.pub");
        std::fs::write(&other_public, "other key").unwrap();

        let out = generate_at(&dir.join("id_ed25519.work")).unwrap();

        assert_eq!(std::fs::read_to_string(&other_public).unwrap(), "other key");
        assert_eq!(
            std::fs::read_to_string(dir.join("id_ed25519.work.pub")).unwrap(),
            out.public_key
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn an_existing_public_key_refuses_the_whole_generation() {
        let dir = temp_dir();
        let path = dir.join("id_x");
        let public = dir.join("id_x.pub");
        std::fs::write(&public, "other key").unwrap();

        let err = generate_at(&path).unwrap_err();

        assert!(err.contains("Refusing to overwrite"), "{err}");
        assert!(err.contains("id_x.pub"), "{err}");
        assert_eq!(std::fs::read_to_string(&public).unwrap(), "other key");
        assert!(!path.exists());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_key_path_under_home_is_read_from_home() {
        crate::storage::test_support::with_isolated_data_dir(|| {
            let typed = format!("~/.ssix-missing-test-key-{}", uuid::Uuid::new_v4());
            let cred = crate::models::Credential::new(
                "key".to_string(),
                "me".to_string(),
                crate::models::CredentialKind::SshKey {
                    private_key_path: Some(typed.clone()),
                    private_key: None,
                    passphrase: None,
                },
            );
            let id = cred.id.clone();
            crate::storage::with_data_mut(|data| {
                data.credentials.push(cred);
                Ok(())
            })
            .unwrap();

            let err = derive_public_key_for_credential(&id).unwrap_err();
            let home = dirs::home_dir().unwrap();
            let expanded = home.join(&typed[2..]);
            assert!(
                err.contains(&*expanded.to_string_lossy()),
                "{err} should name {}",
                expanded.display()
            );
        });
    }

    #[test]
    fn a_comment_with_a_control_character_is_refused() {
        for comment in ["me\nssh-rsa AAAA other", "tab\there", "nul\0"] {
            let err = generate_ssh_key_sync(GenerateSshKeyInput {
                storage: KeyStorage::Inline,
                name_hint: None,
                passphrase: None,
                comment: Some(comment.into()),
            })
            .unwrap_err();
            assert!(err.contains("control characters"), "{err}");
        }
    }

    /// A link counts as a file there, even one whose target is gone: the check
    /// and the write are one exclusive create, never `exists()` then a rename.
    /// When the public half cannot be created, the private one is not left.
    #[cfg(unix)]
    #[test]
    fn an_existing_link_is_never_written_over_and_no_half_pair_is_left() {
        let dir = temp_dir();
        for (link, other) in [("id_a", "id_a.pub"), ("id_b.pub", "id_b")] {
            std::os::unix::fs::symlink(dir.join("gone"), dir.join(link)).unwrap();
            let private = dir.join(link.trim_end_matches(".pub"));
            let err = generate_at(&private).unwrap_err();
            assert!(err.contains("Refusing to overwrite"), "{err}");
            assert!(std::fs::symlink_metadata(dir.join(link))
                .unwrap()
                .file_type()
                .is_symlink());
            assert!(
                std::fs::symlink_metadata(dir.join(other)).is_err(),
                "{other} left"
            );
        }
        // Nothing else, a temp copy of the key included, is left in the folder.
        let mut names: Vec<_> = std::fs::read_dir(&dir)
            .unwrap()
            .map(|e| e.unwrap().file_name().into_string().unwrap())
            .collect();
        names.sort();
        assert_eq!(names, ["id_a", "id_b.pub"]);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_path_that_is_not_absolute_is_refused() {
        for path in ["id_ssix_relative_test", "~/id_ssix_relative_test"] {
            assert_eq!(
                generate_at(Path::new(path)).unwrap_err(),
                RELATIVE_PATH_ERROR
            );
            assert!(!Path::new(path).exists());
        }
    }

    #[cfg(unix)]
    #[test]
    fn only_a_folder_it_created_is_tightened() {
        use std::os::unix::fs::PermissionsExt;
        let mode = |p: &Path| std::fs::metadata(p).unwrap().permissions().mode() & 0o777;
        let dir = temp_dir();
        std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o755)).unwrap();

        generate_at(&dir.join("id_x")).unwrap();
        assert_eq!(mode(&dir), 0o755);

        let created = dir.join("new");
        generate_at(&created.join("id_x")).unwrap();
        assert_eq!(mode(&created), 0o700);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn generate_ssh_key_with_passphrase_encrypts_key() {
        let out = generate_ssh_key_sync(GenerateSshKeyInput {
            storage: KeyStorage::Inline,
            name_hint: None,
            passphrase: Some("test-pass".into()),
            comment: None,
        })
        .unwrap();
        let parsed = PrivateKey::from_openssh(&out.private_key).unwrap();
        assert!(parsed.is_encrypted());
        let decrypted = parsed.decrypt("test-pass").unwrap();
        assert!(matches!(decrypted.algorithm(), ssh_key::Algorithm::Ed25519));
    }

    #[test]
    fn public_key_from_private_text_unencrypted_matches_generation() {
        let out = generate_ssh_key_sync(GenerateSshKeyInput {
            storage: KeyStorage::Inline,
            name_hint: None,
            passphrase: None,
            comment: Some("derive@test".into()),
        })
        .unwrap();
        let derived = public_key_from_private_text(&out.private_key, None).unwrap();
        assert_eq!(derived, out.public_key);
    }

    #[test]
    fn public_key_from_private_text_encrypted_requires_passphrase() {
        let out = generate_ssh_key_sync(GenerateSshKeyInput {
            storage: KeyStorage::Inline,
            name_hint: None,
            passphrase: Some("p4ss".into()),
            comment: None,
        })
        .unwrap();
        let err = public_key_from_private_text(&out.private_key, None).unwrap_err();
        assert!(err.contains("encrypted"));
        let derived = public_key_from_private_text(&out.private_key, Some("p4ss")).unwrap();
        // Compare algorithm + key body (ignore optional trailing comment).
        let parts = |s: &str| {
            s.split_whitespace()
                .take(2)
                .map(String::from)
                .collect::<Vec<_>>()
        };
        assert_eq!(parts(&derived), parts(&out.public_key));
    }

    /// A saved password credential, its secret in the secrets file.
    fn saved_password_credential(username: &str, password: &str) -> String {
        use crate::models::{Credential, CredentialKind, CredentialSecrets};
        let credential = Credential::new(
            "jump".into(),
            username.into(),
            CredentialKind::Password {
                password: String::new(),
            },
        );
        let id = credential.id.clone();
        crate::storage::keychain::replace_for_credential(
            &id,
            &CredentialSecrets {
                password: Some(password.into()),
                ..CredentialSecrets::default()
            },
        )
        .unwrap();
        crate::storage::with_data_mut(|data| {
            data.credentials.push(credential);
            Ok(())
        })
        .unwrap();
        id
    }

    fn install_input(
        jump_host: Option<InstallJumpHost>,
        alias: Option<&str>,
    ) -> InstallPublicKeyByCredentialInput {
        InstallPublicKeyByCredentialInput {
            credential_id: String::new(),
            host: "10.0.0.5".into(),
            port: 2200,
            username: "deploy".into(),
            password: "once".into(),
            host_key_alias: alias.map(str::to_string),
            jump_host,
            proxy_command: None,
        }
    }

    #[test]
    fn an_install_takes_the_proxy_command_and_refuses_what_a_shell_would() {
        crate::storage::test_support::with_isolated_data_dir(|| {
            let jump_credential = saved_password_credential("ops", "jump-secret");
            let jump = || InstallJumpHost {
                host: "198.51.100.7".into(),
                port: 2222,
                credential_id: jump_credential.clone(),
            };
            let mut input = install_input(Some(jump()), None);
            input.proxy_command = Some(" nc %h %p ".into());
            let (gateway, target) = install_route(&input).unwrap();
            assert_eq!(gateway.unwrap().proxy_command.as_deref(), Some("nc %h %p"));
            assert_eq!(target.proxy_command, None);
            input.jump_host = None;
            let (_, target) = install_route(&input).unwrap();
            assert_eq!(target.proxy_command.as_deref(), Some("nc %h %p"));

            let refused = |input: InstallPublicKeyByCredentialInput| {
                install_route(&input).map(|_| ()).unwrap_err()
            };
            let mut bad = install_input(None, None);
            bad.proxy_command = Some("nc %x".into());
            assert!(refused(bad).contains("%x"));
            let mut bad = install_input(None, None);
            bad.host = "a b".into();
            assert!(refused(bad).starts_with("Host must be"));
            let mut bad = install_input(Some(jump()), None);
            bad.jump_host.as_mut().unwrap().host = "-oProxyCommand=x".into();
            assert!(refused(bad).starts_with("Jump host must be"));
            let mut bad = install_input(None, None);
            bad.port = 0;
            assert_eq!(refused(bad), "Port must be between 1 and 65535");
        });
    }

    #[test]
    fn an_install_checks_the_host_key_under_the_alias_and_signs_in_to_the_jump_host_with_its_credential(
    ) {
        crate::storage::test_support::with_isolated_data_dir(|| {
            let jump_credential = saved_password_credential("ops", "jump-secret");
            let input = install_input(
                Some(InstallJumpHost {
                    host: "198.51.100.7".into(),
                    port: 2222,
                    credential_id: jump_credential,
                }),
                Some(" db-key "),
            );
            let (gateway, target) = install_route(&input).unwrap();
            assert_eq!(target.known_host(), ("db-key", 22));
            assert_eq!(target.addr(), "10.0.0.5:2200");
            assert!(matches!(&target.auth, AuthMethod::Password(p) if p == "once"));
            let gateway = gateway.expect("a jump host");
            assert_eq!(gateway.addr(), "198.51.100.7:2222");
            assert_eq!(gateway.username, "ops");
            assert!(matches!(&gateway.auth, AuthMethod::Password(p) if p == "jump-secret"));
            assert_eq!(gateway.known_host(), ("198.51.100.7", 2222));

            let (gateway, target) = install_route(&install_input(None, Some("  "))).unwrap();
            assert!(gateway.is_none());
            assert_eq!(target.known_host(), ("10.0.0.5", 2200));
            let err = install_route(&install_input(None, Some("a b")))
                .map(|_| ())
                .unwrap_err();
            assert!(err.contains("Host key alias"), "{err}");
        });
    }

    /// Needs the docker fixtures: server-d is only reachable through server-b
    /// (`docker/docker-compose.yml`), named by `SSIX_LIVE_JUMP_SSH`. CI only
    /// starts one server for the live tests, so without it the test does nothing:
    ///
    /// ```text
    /// SSIX_LIVE_JUMP_SSH=127.0.0.1:2202 cargo test live_an_install -- --ignored
    /// ```
    ///
    /// The key is removed again afterwards.
    #[test]
    #[ignore = "needs server-b and server-d (SSIX_LIVE_JUMP_SSH)"]
    fn live_an_install_reaches_a_target_only_its_jump_host_can_reach() {
        let Ok(jump_addr) = std::env::var("SSIX_LIVE_JUMP_SSH") else {
            println!("skipped: SSIX_LIVE_JUMP_SSH does not name server-b");
            return;
        };
        let (jump_host, jump_port) = jump_addr
            .rsplit_once(':')
            .expect("SSIX_LIVE_JUMP_SSH is host:port");
        let jump_port: u16 = jump_port.parse().expect("SSIX_LIVE_JUMP_SSH port");
        crate::storage::test_support::with_isolated_data_dir(|| {
            let key = generate_ssh_key_sync(GenerateSshKeyInput {
                storage: KeyStorage::Inline,
                passphrase: None,
                comment: Some("ssix-live-install-via-jump".into()),
                name_hint: None,
            })
            .unwrap();
            let jump = || InstallJumpHost {
                host: jump_host.into(),
                port: jump_port,
                credential_id: saved_password_credential("userb", "passb"),
            };
            let input = InstallPublicKeyByCredentialInput {
                credential_id: String::new(),
                host: "server-d".into(),
                port: 22,
                username: "userd".into(),
                password: "passd".into(),
                host_key_alias: Some("ssix-live-d".into()),
                jump_host: Some(jump()),
                proxy_command: None,
            };
            install_public_key(&input, &key.public_key).unwrap();
            // The target's key went on record under the alias, as a shell's does.
            let known =
                std::fs::read_to_string(crate::ssh::known_hosts::known_hosts_path()).unwrap();
            assert!(
                known.lines().any(|l| l.starts_with("ssix-live-d ")),
                "{known}"
            );
            assert!(!known.contains("server-d"), "{known}");

            // The key now signs in, through the same jump host.
            let (gateway, mut target) = install_route(&input).unwrap();
            target.auth = AuthMethod::KeyMemory {
                private_key: key.private_key.clone(),
                passphrase: None,
            };
            let session = open_authenticated_session_via(gateway.as_ref(), &target, 0, None)
                .expect("the installed key signs in");
            let mut channel = session.channel_session().unwrap();
            channel
                .exec("sed -i '/ssix-live-install-via-jump/d' ~/.ssh/authorized_keys")
                .unwrap();
            let _ = read_short(&mut channel);
            channel.wait_close().unwrap();
            assert_eq!(channel.exit_status().unwrap(), 0);
        });
    }
}
