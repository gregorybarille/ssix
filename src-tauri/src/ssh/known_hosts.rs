//! Host-key verification (trust-on-first-use).
//!
//! Every SSH handshake — direct, jump host, the target behind it, a local
//! forward's SSH server, SCP and the key-install helper — passes through [`verify_session`] before any
//! credential is sent. The first time a `host:port` is seen its key is
//! recorded in `<data_dir>/known_hosts` (OpenSSH format, so it can be
//! inspected or edited with the usual tools). A later connection whose key
//! is not one of those recorded for that `host:port`, even a key of another
//! type, is refused with an error that starts with [`mismatch_marker`];
//! [`crate::error::CommandError`] reads that line into a `host_key_mismatch`
//! error, for which the page offers a "trust new host key" action, which
//! calls [`trust`] with the fingerprint it showed and reconnects. Only a key
//! with that fingerprint then replaces the recorded ones.
//!
//! A server may hold several keys and presents the type the client asks for
//! first, so [`prefer_recorded_key_types`] asks for the recorded types first.

use std::collections::{HashMap, VecDeque};
use std::path::{Path, PathBuf};
use std::sync::{LazyLock, Mutex};

use base64::engine::general_purpose::STANDARD_NO_PAD;
use base64::Engine;
use dashmap::DashMap;
use ssh2::{KnownHostFileKind, KnownHostKeyFormat, MethodType, Session};

/// Machine-readable marker at the start of a host-key mismatch error.
/// Format: `HOST_KEY_MISMATCH#<nonce> host=<host> port=<port> fingerprint=<fp>`
/// followed by a newline and a human-readable explanation.
///
/// The nonce is drawn once per run. An error can carry text a server chose (a
/// file name in "Could not read …"), and `crate::error` finds the marker
/// wherever a wrapping error put it: without the nonce, such text could pass
/// for a refusal here and offer to trust a key for any host it names.
pub fn mismatch_marker() -> &'static str {
    static MARKER: LazyLock<String> =
        LazyLock::new(|| format!("HOST_KEY_MISMATCH#{}", uuid::Uuid::new_v4().simple()));
    &MARKER
}

/// Serialises every read-modify-write of the known_hosts file: two
/// first-time handshakes on separate threads must not drop each other's
/// newly recorded key.
static KNOWN_HOSTS_LOCK: Mutex<()> = Mutex::new(());

/// Run `f` while no other thread, nor another instance, can read or write the
/// known_hosts file.
pub(crate) fn with_known_hosts_locked<T>(f: impl FnOnce() -> T) -> T {
    let _guard = KNOWN_HOSTS_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let _instances = crate::storage::lock_across_instances(&known_hosts_path());
    f()
}

/// The fingerprint the user agreed to, by known_hosts entry name, until the next
/// handshake with that `host:port`. In memory only: the agreement is for the
/// reconnect it was given for, and there is no key to write down until then.
static TRUSTED_FINGERPRINTS: LazyLock<DashMap<String, String>> = LazyLock::new(DashMap::new);

pub fn known_hosts_path() -> PathBuf {
    crate::storage::data_dir().join("known_hosts")
}

/// Check the key negotiated by `session` against the known_hosts file,
/// recording it when the host is new.
pub fn verify_session(session: &Session, host: &str, port: u16) -> Result<(), String> {
    let (key, key_type) = session
        .host_key()
        .ok_or_else(|| format!("{}:{} did not present a host key", host, port))?;
    let fingerprint = fingerprint(session);
    check_and_record(
        session,
        host,
        port,
        key,
        key_type.into(),
        &fingerprint,
        &known_hosts_path(),
    )
}

/// Make `session` propose the key types recorded for `host:port` first, the way
/// OpenSSH orders by known_hosts, so an honest server that also holds a key of
/// a type libssh2 prefers presents the key we can check. Call before the
/// handshake. Returns the new order, or `None` when no recorded type moved.
pub fn prefer_recorded_key_types(
    session: &Session,
    host: &str,
    port: u16,
) -> Result<Option<String>, String> {
    prefer_recorded_key_types_in(session, host, port, &known_hosts_path())
}

fn prefer_recorded_key_types_in(
    session: &Session,
    host: &str,
    port: u16,
    path: &Path,
) -> Result<Option<String>, String> {
    let recorded = {
        let _guard = KNOWN_HOSTS_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let known = load(session, path)?;
        recorded_keys(&known, &name_on_record(&known, host, port)?)?.keys
    };
    let supported = checkable(
        session
            .supported_algs(MethodType::HostKey)
            .map_err(|e| format!("Listing host key algorithms failed: {}", e))?,
    );
    let order = host_key_order(&recorded, &supported);
    session
        .method_pref(
            MethodType::HostKey,
            order.as_deref().unwrap_or(&supported.join(",")),
        )
        .map_err(|e| format!("Setting host key algorithms failed: {}", e))?;
    Ok(order)
}

/// The host key types libssh2 can finish a key exchange with. It also proposes
/// the certificate types, then fails the exchange when a server picks one, so
/// a server holding a plain key too would be lost for nothing.
pub(crate) fn checkable(supported: Vec<&str>) -> Vec<&str> {
    supported
        .into_iter()
        .filter(|method| !method.ends_with("-cert-v01@openssh.com"))
        .collect()
}

/// `supported` with the algorithms of the `recorded` keys moved to the front.
/// Everything else stays in the list, so a server without those types can still
/// connect far enough to be reported as a changed key.
fn host_key_order(recorded: &[Vec<u8>], supported: &[&str]) -> Option<String> {
    let (first, rest): (Vec<&str>, Vec<&str>) = supported.iter().partition(|method| {
        let key_type = key_type_of_method(method).as_bytes();
        recorded
            .iter()
            .any(|key| key_algorithm(key) == Some(key_type))
    });
    if first.is_empty() {
        return None;
    }
    Some([first, rest].concat().join(","))
}

/// The type at the front of a key blob negotiated under `method`: RSA keys are
/// `ssh-rsa` whichever hash signs with them.
fn key_type_of_method(method: &str) -> &str {
    match method {
        "rsa-sha2-256" | "rsa-sha2-512" => "ssh-rsa",
        other => other,
    }
}

/// The server key's fingerprint in OpenSSH's `SHA256:<base64>` form.
pub fn fingerprint(session: &Session) -> String {
    session
        .host_key_hash(ssh2::HashType::Sha256)
        .map(|h| format!("SHA256:{}", STANDARD_NO_PAD.encode(h)))
        .unwrap_or_else(|| "unknown".to_string())
}

/// OpenSSH spells non-default ports as `[host]:port`. So is a name of one or
/// two characters spelt here: libssh2 reads a line back only when its name is
/// longer, and a key that is not read back is never checked again. Lowercase,
/// as OpenSSH looks names up and hashes them; lines with capitals in them are
/// still found, since names are compared without their case.
fn entry_name(host: &str, port: u16) -> String {
    let host = host.to_ascii_lowercase();
    if port == 22 && host.len() > 2 {
        host
    } else {
        format!("[{}]:{}", host, port)
    }
}

/// The name to look `host:port` up by. A hashed line holds the plain name
/// whatever its length, and libssh2 reads it, so a short name recorded that way
/// (`ssh-keygen -H`) is still found under it.
fn name_on_record(known: &Known, host: &str, port: u16) -> Result<String, String> {
    let name = entry_name(host, port);
    let host = host.to_ascii_lowercase();
    if name != host && port == 22 && recorded_keys(known, &host)?.hashed {
        return Ok(host);
    }
    Ok(name)
}

fn new_hosts(session: &Session) -> Result<ssh2::KnownHosts, String> {
    session
        .known_hosts()
        .map_err(|e| format!("known_hosts init failed: {}", e))
}

/// The file's lines, none if there is no file. A `\r` before the line end goes:
/// a file edited on Windows has them, and libssh2 would keep it in the key.
/// Bytes, so a line written back as it was keeps an encoding other than UTF-8.
fn file_lines(path: &Path) -> Result<Vec<Vec<u8>>, String> {
    match std::fs::read(path) {
        Ok(bytes) => {
            let mut lines: Vec<Vec<u8>> = bytes
                .split(|&b| b == b'\n')
                .map(|line| line.strip_suffix(b"\r").unwrap_or(line).to_vec())
                .collect();
            // What follows the last line end is not a line.
            if lines.last().is_some_and(Vec::is_empty) {
                lines.pop();
            }
            Ok(lines)
        }
        Err(e) if crate::storage::is_no_file(path, &e) => Ok(Vec::new()),
        Err(e) => Err(format!("{} is unreadable: {}", path.display(), e)),
    }
}

/// libssh2's `read_file` reads a line this many bytes at a time, and takes each
/// piece of a longer one for a line of its own.
const READ_AT_ONCE: usize = 4091;

/// Add one line's entries to `hosts`, as `read_file` would.
fn read_line(hosts: &mut ssh2::KnownHosts, line: &[u8]) -> Result<(), ssh2::Error> {
    for piece in line.chunks(READ_AT_ONCE) {
        hosts.read_str(&String::from_utf8_lossy(piece), KnownHostFileKind::OpenSSH)?;
    }
    Ok(())
}

/// The file as libssh2 reads it, and its hashed lines, whose names libssh2 does
/// not give back.
struct Known {
    hosts: ssh2::KnownHosts,
    hashed: Vec<Hashed>,
}

/// A hashed line (`ssh-keygen -H`): `|1|<salt>|<HMAC-SHA1 of the name>`, then its key.
struct Hashed {
    salt: Vec<u8>,
    hash: Vec<u8>,
    /// Base64, as `ssh2::Host::key` gives it.
    key: String,
}

impl Hashed {
    /// Whether the line's host is a hashed one, readable or not.
    fn is_hashed(line: &[u8]) -> bool {
        Self::fields(&String::from_utf8_lossy(line))
            .next()
            .is_some_and(|host| host.starts_with("|1|"))
    }

    /// The line's fields as libssh2 splits them: at spaces and tabs only, so a
    /// form feed stays inside its field (and fails the base64 check).
    fn fields(line: &str) -> impl Iterator<Item = &str> {
        line.split([' ', '\t']).filter(|field| !field.is_empty())
    }

    /// The line's hashed name and key, if it is a hashed line libssh2 read.
    fn of(line: &[u8]) -> Option<Self> {
        let line = String::from_utf8_lossy(line);
        let mut fields = Self::fields(&line);
        let (salt, hash) = fields.next()?.strip_prefix("|1|")?.split_once('|')?;
        let key = fields.nth(1)?.to_string();
        let decode = |text| base64::engine::general_purpose::STANDARD.decode(text).ok();
        Some(Self {
            salt: decode(salt)?,
            hash: decode(hash)?,
            key,
        })
    }

    /// Whether this line is `name`'s, as libssh2's check compares it: hashing
    /// here once per line, where that check hashes the name for every hashed
    /// line each time it is asked (1,000 lines took 0.8 s).
    fn names(&self, name: &str) -> bool {
        use pbkdf2::hmac::{Hmac, Mac};
        let Ok(mut mac) = Hmac::<sha1::Sha1>::new_from_slice(&self.salt) else {
            return false;
        };
        mac.update(name.as_bytes());
        mac.verify_slice(&self.hash).is_ok()
    }
}

/// Read line by line, so a line libssh2 refuses can be named: one bad line
/// fails the whole file.
fn load(session: &Session, path: &Path) -> Result<Known, String> {
    let mut hosts = new_hosts(session)?;
    let mut hashed = Vec::new();
    for (index, line) in file_lines(path)?.iter().enumerate() {
        let unreadable = |e: &dyn std::fmt::Display| {
            format!(
                "{} is unreadable at line {}: {}. Fix or remove that line",
                path.display(),
                index + 1,
                e
            )
        };
        read_line(&mut hosts, line).map_err(|e| unreadable(&e))?;
        match Hashed::of(line) {
            Some(line) => hashed.push(line),
            // libssh2 reads base64 more loosely: a line it took that this cannot
            // check would let any key in for its host.
            None if Hashed::is_hashed(line) => {
                return Err(unreadable(&"its hashed host name is not plain base64"))
            }
            None => {}
        }
    }
    Ok(Known { hosts, hashed })
}

/// Write `hosts` over `path`. Each entry takes the place of the line it was
/// read from, new ones go at the end, and the comment and blank lines libssh2
/// skips stay where they were.
fn persist(session: &Session, hosts: &ssh2::KnownHosts, path: &Path) -> Result<(), String> {
    let entries_of = |hosts: &ssh2::KnownHosts| {
        hosts
            .hosts()
            .map_err(|e| format!("known_hosts iteration failed: {}", e))
    };
    let write = |hosts: &ssh2::KnownHosts, host: &ssh2::Host| {
        hosts
            .write_string(host, KnownHostFileKind::OpenSSH)
            .map(|line| line.trim_end().to_string())
            .map_err(|e| format!("known_hosts serialisation failed: {}", e))
    };
    // libssh2 finds the entry to write by a pass over its list: each line's
    // own is written from that line's list, and only the new ones from
    // `hosts`. Where each (name, key) is in `unwritten`, first first: a lookup
    // per entry of the file, not a pass over all (8,000 lines took seconds).
    let mut unwritten: Vec<Option<ssh2::Host>> = Vec::new();
    let mut slots: HashMap<(Option<String>, String), VecDeque<usize>> = HashMap::new();
    for host in entries_of(hosts)? {
        let found = (host.name().map(str::to_string), host.key().to_string());
        slots.entry(found).or_default().push_back(unwritten.len());
        unwritten.push(Some(host));
    }
    let mut content = Vec::new();
    for line in file_lines(path)? {
        let mut on_line = new_hosts(session)?;
        // `load` read every line, so none fails here.
        let _ = read_line(&mut on_line, &line);
        let entries = entries_of(&on_line)?;
        if entries.is_empty() {
            content.extend_from_slice(&line);
            content.push(b'\n');
        }
        let kept: Vec<bool> = entries
            .iter()
            .map(|entry| {
                let found = (entry.name().map(str::to_string), entry.key().to_string());
                let slot = slots.get_mut(&found).and_then(VecDeque::pop_front);
                slot.and_then(|index| unwritten[index].take()).is_some()
            })
            .collect();
        // `a,b ssh-ed25519 KEY` all kept: as it was, not one line each in reverse.
        if entries.len() > 1 && kept.iter().all(|&kept| kept) {
            content.extend_from_slice(&line);
            content.push(b'\n');
            continue;
        }
        for (entry, kept) in entries.into_iter().zip(kept) {
            if kept {
                // A hashed line as it was: libssh2 writes every hashed line of
                // one key as the first, which would lose the names of the others.
                match entry.name() {
                    None => content.extend_from_slice(&line),
                    Some(_) => content.extend_from_slice(write(&on_line, &entry)?.as_bytes()),
                }
                content.push(b'\n');
            }
        }
    }
    for host in unwritten.into_iter().flatten() {
        content.extend_from_slice(write(hosts, &host)?.as_bytes());
        content.push(b'\n');
    }
    crate::storage::atomic_write(path, &content, Some(0o600))
}

pub(crate) fn check_and_record(
    session: &Session,
    host: &str,
    port: u16,
    key: &[u8],
    format: KnownHostKeyFormat,
    fingerprint: &str,
    path: &Path,
) -> Result<(), String> {
    let _guard = KNOWN_HOSTS_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let _instances = crate::storage::lock_across_instances(path);
    let trusted = TRUSTED_FINGERPRINTS
        .remove(&entry_name(host, port))
        .map(|(_, fp)| fp);
    let mut known = load(session, path)?;
    let name = name_on_record(&known, host, port)?;
    let refusal = match (lookup(&known, &name, key)?, trusted) {
        (Lookup::Match, _) => return Ok(()),
        // Trusting replaces entries by name, which a hashed line hides, so
        // the user is told how to remove it instead.
        (Lookup::HashedDiffers, _) => {
            return Err(format!(
                "The host key for {host}:{port} does not match a hashed entry for it in {path}. \
                 This happens when a server is reinstalled or re-keyed, but it can also mean \
                 the connection is being intercepted. New key: {fingerprint}. If you expect \
                 this change, remove the old entry with ssh-keygen -R {quoted_name} -f {quoted_path} \
                 and connect again.",
                path = path.display(),
                quoted_name = quote_arg(&name),
                quoted_path = quote_arg(&path.display().to_string()),
            ))
        }
        (_, Some(trusted)) if trusted == fingerprint => {
            remove_entries(&known.hosts, &name)?;
            crate::logs::log_local(
                "warn",
                "ssh",
                format!("replaced the host keys of {}:{} on request", host, port),
            );
            None
        }
        (_, Some(_)) => Some(format!(
            "The host key for {}:{} changed again, so it is not the key you chose to trust.",
            host, port
        )),
        (Lookup::Unknown, None) => None,
        (Lookup::Changed, None) => Some(format!("The host key for {}:{} has changed.", host, port)),
        (Lookup::NewKeyType { offered, recorded }, None) => Some(format!(
            "The host key for {}:{} has changed: the server presented a key of type {}, \
             and the keys on record are of type {}.",
            host, port, offered, recorded
        )),
    };
    if let Some(refusal) = refusal {
        return Err(format!(
            "{} host={} port={} fingerprint={}\n\
             {} This happens when a server is reinstalled or re-keyed, but it can also \
             mean the connection is being intercepted. New key: {}. If you expect this \
             change, trust the new key and reconnect: it replaces the keys recorded for \
             this host. If this is the connection's own server and another machine at \
             the same address, as behind a different jump host, give the connection a \
             host key alias instead.",
            mismatch_marker(),
            host,
            port,
            fingerprint,
            refusal,
            fingerprint
        ));
    }
    known
        .hosts
        .add(&name, key, "", format)
        .map_err(|e| format!("known_hosts add failed: {}", e))?;
    persist(session, &known.hosts, path)?;
    // A name the file cannot give back (a comma in it, say) would be a first use
    // every time, with any key accepted: no connection is better than that.
    if !matches!(lookup(&load(session, path)?, &name, key)?, Lookup::Match) {
        return Err(format!(
            "The host key for {}:{} cannot be recorded under that host name, so a changed \
             key would never be noticed. The connection was not made.",
            host, port
        ));
    }
    crate::logs::log_local(
        "info",
        "ssh",
        format!("recorded host key for {}:{} ({})", host, port, fingerprint),
    );
    Ok(())
}

enum Lookup {
    /// An entry of this name holds exactly this key.
    Match,
    /// No entry has this name.
    Unknown,
    /// An entry of this name and key type holds a different key.
    Changed,
    /// Entries of this name exist, none of this key's type. A server may have
    /// gained a key type, but an attacker with a fresh key looks the same, and
    /// accepting it would hand them the saved password.
    NewKeyType { offered: String, recorded: String },
    /// Entries of this name hold other keys, and one of them is a hashed line
    /// (`ssh-keygen -H`), which trusting a key cannot replace.
    HashedDiffers,
}

/// The keys recorded for exactly `name`, and whether a hashed line holds one.
struct Recorded {
    keys: Vec<Vec<u8>>,
    hashed: bool,
}

/// The key blobs of the entries named `name`, whatever its case. libssh2's own check
/// would fall back from `[host]:port` to the plain host entry, and trusting a key
/// replaces exact names only, so it could report a change that never clears.
/// A hashed line names no host, so its key counts when its hash is of exactly
/// `name`, as libssh2 compares it without a port.
fn recorded_keys(known: &Known, name: &str) -> Result<Recorded, String> {
    let decode = |key: &str| {
        base64::engine::general_purpose::STANDARD
            .decode(key)
            .map_err(|e| format!("known_hosts entry for {} is not base64: {}", name, e))
    };
    let mut recorded = Recorded {
        keys: Vec::new(),
        hashed: false,
    };
    for entry in known
        .hosts
        .hosts()
        .map_err(|e| format!("known_hosts iteration failed: {}", e))?
    {
        if entry
            .name()
            .is_some_and(|entry_name| entry_name.eq_ignore_ascii_case(name))
        {
            recorded.keys.push(decode(entry.key())?);
        }
    }
    for line in known.hashed.iter().filter(|line| line.names(name)) {
        recorded.keys.push(decode(&line.key)?);
        recorded.hashed = true;
    }
    Ok(recorded)
}

/// Compare `key` against the entries named exactly `name`. libssh2's own check
/// compares raw bytes against whatever key is stored, which tells nothing about
/// the key's type, so the type is read from the key itself.
fn lookup(known: &Known, name: &str, key: &[u8]) -> Result<Lookup, String> {
    let Recorded {
        keys: recorded,
        hashed,
    } = recorded_keys(known, name)?;
    if recorded.is_empty() {
        return Ok(Lookup::Unknown);
    }
    if recorded.iter().any(|stored| stored == key) {
        return Ok(Lookup::Match);
    }
    if hashed {
        return Ok(Lookup::HashedDiffers);
    }
    if recorded
        .iter()
        .any(|stored| key_algorithm(stored) == key_algorithm(key))
    {
        return Ok(Lookup::Changed);
    }
    let mut types: Vec<String> = recorded.iter().map(|k| key_type_name(k)).collect();
    types.sort();
    types.dedup();
    Ok(Lookup::NewKeyType {
        offered: key_type_name(key),
        recorded: types.join(" and "),
    })
}

/// `arg` quoted for the shell the user would paste a command into.
fn quote_arg(arg: &str) -> String {
    if cfg!(windows) {
        format!("\"{}\"", arg)
    } else {
        crate::commands::ssh_keygen::shell_single_quote(arg)
    }
}

fn key_type_name(blob: &[u8]) -> String {
    key_algorithm(blob).map_or_else(
        || "unknown".to_string(),
        |name| String::from_utf8_lossy(name).into_owned(),
    )
}

/// The algorithm name at the front of an SSH public key blob
/// (`string` = u32 big-endian length + bytes, e.g. `ssh-ed25519`).
fn key_algorithm(blob: &[u8]) -> Option<&[u8]> {
    crate::ssh::agent::ssh_string(blob).map(|(name, _)| name)
}

/// Accept a key with exactly this fingerprint at the next handshake with
/// `host:port`, replacing every key recorded for it. Any other key is refused
/// and ends the agreement. The recorded keys stay until then: they decide which
/// key type the server is asked for, so it presents the key the user saw.
pub fn trust(host: &str, port: u16, fingerprint: &str) -> Result<(), String> {
    if host.trim().is_empty() || port == 0 {
        return Err(format!("Invalid host to trust: {}:{}", host, port));
    }
    if !is_sha256_fingerprint(fingerprint) {
        return Err(format!(
            "Not a SHA256 host key fingerprint: {}",
            fingerprint
        ));
    }
    TRUSTED_FINGERPRINTS.insert(entry_name(host, port), fingerprint.to_string());
    Ok(())
}

/// Whether `fingerprint` is OpenSSH's `SHA256:<base64>` form of a key hash.
pub(crate) fn is_sha256_fingerprint(fingerprint: &str) -> bool {
    fingerprint
        .strip_prefix("SHA256:")
        .and_then(|hash| STANDARD_NO_PAD.decode(hash).ok())
        .is_some_and(|hash| hash.len() == 32)
}

fn remove_entries(hosts: &ssh2::KnownHosts, name: &str) -> Result<(), String> {
    for entry in hosts
        .hosts()
        .map_err(|e| format!("known_hosts iteration failed: {}", e))?
    {
        if entry
            .name()
            .is_some_and(|entry| entry.eq_ignore_ascii_case(name))
        {
            hosts
                .remove(&entry)
                .map_err(|e| format!("known_hosts remove failed: {}", e))?;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn temp_path(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "ssix-known-hosts-{}-{}-{}",
            tag,
            std::process::id(),
            uuid::Uuid::new_v4()
        ));
        fs::create_dir_all(&dir).unwrap();
        dir.join("known_hosts")
    }

    fn check(path: &Path, host: &str, port: u16, key: &[u8]) -> Result<(), String> {
        check_with(path, host, port, key, "SHA256:test")
    }

    fn check_with(
        path: &Path,
        host: &str,
        port: u16,
        key: &[u8],
        fingerprint: &str,
    ) -> Result<(), String> {
        let session = Session::new().unwrap();
        check_and_record(
            &session,
            host,
            port,
            key,
            KnownHostKeyFormat::Ed25519,
            fingerprint,
            path,
        )
    }

    /// A well-formed fingerprint, different for each `seed`.
    fn fingerprint_of(seed: u8) -> String {
        format!("SHA256:{}", STANDARD_NO_PAD.encode([seed; 32]))
    }

    /// A comment in another encoding than UTF-8 keeps its bytes on save.
    #[test]
    fn bytes_that_are_not_utf8_are_kept_on_save() {
        let path = temp_path("latin1");
        let comment = b"# caf\xe9 r\xe9seau\n".to_vec();
        fs::write(&path, &comment).unwrap();
        check(&path, "example.com", 22, b"key-one").unwrap();
        let saved = fs::read(&path).unwrap();
        assert!(
            saved.starts_with(&comment),
            "{:?}",
            String::from_utf8_lossy(&saved)
        );
    }

    /// A line naming several hosts stays one line, in its order, when another
    /// host is recorded, and still matches each of them.
    #[test]
    fn a_line_of_several_hosts_is_kept_as_it_was_on_save() {
        let path = temp_path("comma");
        let key = base64::engine::general_purpose::STANDARD.encode(wire_key("ssh-ed25519", b"x"));
        let line = format!("a.example,b.example ssh-ed25519 {key}\n");
        fs::write(&path, &line).unwrap();
        check(&path, "new.example", 22, b"key-one").unwrap();
        let saved = fs::read_to_string(&path).unwrap();
        assert!(saved.starts_with(&line), "{saved}");
        assert_eq!(saved.lines().count(), 2, "{saved}");
        for host in ["a.example", "b.example"] {
            check(&path, host, 22, &wire_key("ssh-ed25519", b"x")).unwrap();
        }
    }

    /// Recording a new host wrote the file back looking up every line's entry
    /// in all the others: 8,000 lines took seconds, with the file locked.
    #[test]
    fn recording_a_host_in_a_long_file_is_quick() {
        let path = temp_path("long");
        let key = |i: u32| {
            base64::engine::general_purpose::STANDARD
                .encode(wire_key("ssh-ed25519", &i.to_be_bytes()))
        };
        let mut lines: String = (0..8000)
            .map(|i| format!("host{i}.example ssh-ed25519 {}\n", key(i)))
            .collect();
        lines.insert_str(0, "# kept\n");
        fs::write(&path, &lines).unwrap();
        let started = std::time::Instant::now();
        check(&path, "new.example", 22, b"key-one").unwrap();
        let took = started.elapsed();
        let saved = fs::read_to_string(&path).unwrap();
        assert!(saved.starts_with(&lines), "every line stays where it was");
        assert_eq!(saved.lines().count(), 8002);
        assert!(took < std::time::Duration::from_secs(3), "took {took:?}");
    }

    #[test]
    fn first_use_records_key_and_second_check_matches() {
        let path = temp_path("tofu");
        assert!(!path.exists());
        check(&path, "example.com", 22, b"key-one").unwrap();
        assert!(path.exists(), "known_hosts must be created on first use");
        let content = fs::read_to_string(&path).unwrap();
        assert!(
            content.starts_with("example.com ssh-ed25519 "),
            "got: {}",
            content
        );
        check(&path, "example.com", 22, b"key-one").unwrap();
    }

    #[test]
    fn a_changed_key_is_refused_for_a_host_with_a_very_short_name() {
        for host in ["pi", "x"] {
            let path = temp_path(&format!("short-{host}"));
            check(&path, host, 22, b"key-one").unwrap();
            check(&path, host, 22, b"key-one").unwrap();
            let err = check(&path, host, 22, b"key-two").unwrap_err();
            assert!(err.starts_with(mismatch_marker()), "{host}: {err}");
        }
    }

    #[test]
    fn a_host_name_the_file_cannot_give_back_is_refused_not_trusted_every_time() {
        let path = temp_path("unreadable-name");
        let err = check(&path, "a,b", 22, b"key-one").unwrap_err();
        assert!(err.contains("cannot be recorded"), "got: {err}");
    }

    /// Two machines that share an address, each behind its own jump host, share
    /// the record under that address: each is a changed key to the other, and
    /// trusting one refuses the other. Under a name each (a connection's host
    /// key alias, see `Endpoint::known_host`) both are recorded and checked.
    #[test]
    fn two_machines_at_one_address_are_told_apart_by_a_name_each() {
        let path = temp_path("shared-address");
        check(&path, "10.0.1.10", 22, b"prod-key").unwrap();
        let err = check(&path, "10.0.1.10", 22, b"staging-key").unwrap_err();
        assert!(err.starts_with(mismatch_marker()), "{err}");

        check(&path, "prod-db", 22, b"prod-key").unwrap();
        check(&path, "staging-db", 22, b"staging-key").unwrap();
        check(&path, "prod-db", 22, b"prod-key").unwrap();
        check(&path, "staging-db", 22, b"staging-key").unwrap();
        // Each name still notices its own machine changing.
        let err = check(&path, "staging-db", 22, b"prod-key").unwrap_err();
        assert!(err.contains("host=staging-db port=22"), "{err}");
    }

    #[test]
    fn changed_key_is_refused_with_machine_readable_prefix() {
        let path = temp_path("mismatch");
        check(&path, "example.com", 22, b"key-one").unwrap();
        let err = check(&path, "example.com", 22, b"key-two").unwrap_err();
        assert!(err.starts_with(mismatch_marker()), "got: {}", err);
        assert!(err.contains("host=example.com port=22 fingerprint=SHA256:test"));
        // The stored key is left untouched so the user keeps the evidence.
        let content = fs::read_to_string(&path).unwrap();
        assert_eq!(content.lines().count(), 1);
    }

    #[test]
    fn a_second_instance_waits_for_the_first_to_finish_its_save() {
        let path = temp_path("instances");
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        let first = crate::storage::lock_across_instances(&path).expect("a lock");
        let (done, waited) = std::sync::mpsc::channel();
        let other = path.clone();
        let second = std::thread::spawn(move || {
            let _lock = crate::storage::lock_across_instances(&other).expect("a lock");
            done.send(()).unwrap();
        });
        assert!(
            waited
                .recv_timeout(std::time::Duration::from_millis(200))
                .is_err(),
            "the second did not wait"
        );
        drop(first);
        waited
            .recv_timeout(std::time::Duration::from_secs(10))
            .unwrap();
        second.join().unwrap();
    }

    #[test]
    fn after_one_wait_runs_out_the_next_ones_do_not_wait_again() {
        let path = temp_path("frozen");
        let frozen = crate::storage::lock_across_instances(&path).expect("a lock");
        assert!(crate::storage::lock_across_instances(&path).is_none());
        let again = std::time::Instant::now();
        assert!(crate::storage::lock_across_instances(&path).is_none());
        assert!(
            again.elapsed() < std::time::Duration::from_millis(500),
            "waited {:?} again",
            again.elapsed()
        );
        // Once it is free, it is waited for again.
        drop(frozen);
        // A process another test starts can hold a copy of the lock for a moment.
        let lock = (0..100)
            .find_map(|_| {
                std::thread::sleep(std::time::Duration::from_millis(50));
                crate::storage::lock_across_instances(&path)
            })
            .expect("a lock");
        let (done, waited) = std::sync::mpsc::channel();
        let other = path.clone();
        std::thread::spawn(move || {
            done.send(crate::storage::lock_across_instances(&other).is_some())
                .unwrap()
        });
        std::thread::sleep(std::time::Duration::from_millis(200));
        drop(lock);
        assert!(waited
            .recv_timeout(std::time::Duration::from_secs(10))
            .unwrap());
    }

    /// `ssh-keygen -H` lines name no host; their keys still count.
    #[test]
    fn hashed_entries_are_checked_too() {
        const SALT: &str = "|1|AAECAwQFBgcICQoLDA0ODxAREhM=|";
        let path = temp_path("hashed");
        fs::write(
            &path,
            format!(
                "{SALT}nnUK16ANsXd3hL31YfAkGOluSjU= ssh-ed25519 a2V5LW9uZQ==\n\
                 {SALT}Wgcx+Fm+LmaWwC7rQ80eIf2uHe0= ssh-ed25519 a2V5LW9uZQ==\n"
            ),
        )
        .unwrap();

        check(&path, "example.com", 22, b"key-one").unwrap();
        check(&path, "example.com", 2222, b"key-one").unwrap();
        let err = check(&path, "example.com", 22, b"key-two").unwrap_err();
        // Quoted for the system's shell: '…' or, on Windows, "…".
        assert!(err.contains("ssh-keygen -R "), "{err}");
        assert!(!err.starts_with(mismatch_marker()), "{err}");
        // Nothing was recorded over it, and a host it does not name is new.
        check(&path, "other.example", 22, b"key-two").unwrap();
        assert_eq!(fs::read_to_string(&path).unwrap().lines().count(), 3);
        // Saving that kept the hashed lines working.
        check(&path, "example.com", 22, b"key-one").unwrap();
        // So did the second line of the same key: it still names its own host.
        assert!(check(&path, "example.com", 2222, b"key-two").is_err());
    }

    /// A line as `ssh-keygen -H` writes it, for `name` with this salt.
    fn hashed_line(name: &str, salt: &[u8], key: &[u8]) -> String {
        use pbkdf2::hmac::{Hmac, Mac};
        let mut mac = Hmac::<sha1::Sha1>::new_from_slice(salt).unwrap();
        mac.update(name.as_bytes());
        let b64 = |bytes: &[u8]| base64::engine::general_purpose::STANDARD.encode(bytes);
        let hash = mac.finalize().into_bytes();
        format!("|1|{}|{} ssh-ed25519 {}", b64(salt), b64(&hash), b64(key))
    }

    /// libssh2 splits a line only at spaces and tabs: a form feed inside the
    /// hash is part of it there, so the line is refused, never read as another.
    #[test]
    fn a_form_feed_in_a_hashed_line_is_refused() {
        let path = temp_path("hashed-form-feed");
        let line = hashed_line("example.com", &[7; 20], b"key-one");
        let at = line.find(" ssh-ed25519").unwrap() - 4;
        fs::write(&path, format!("{}\x0C{}\n", &line[..at], &line[at..])).unwrap();
        let err = check(&path, "example.com", 22, b"key-two").unwrap_err();
        assert!(err.contains("at line 1"), "{err}");
        assert_eq!(fs::read_to_string(&path).unwrap().lines().count(), 1);
    }

    /// A copied file of many hashed lines: each name is hashed once per line,
    /// not once per line for every line (1,000 of them took 0.8 s, twice per
    /// connection).
    #[test]
    fn many_hashed_lines_are_looked_up_quickly() {
        let path = temp_path("hashed-many");
        let lines: Vec<String> = (0..1000u32)
            .map(|n| {
                let salt: Vec<u8> = (0..20).map(|i| (n as u8) ^ i).collect();
                hashed_line(
                    &format!("host-{n}.example"),
                    &salt,
                    format!("key-{n}").as_bytes(),
                )
            })
            .collect();
        fs::write(&path, lines.join("\n") + "\n").unwrap();
        let session = Session::new().unwrap();
        let known = load(&session, &path).unwrap();
        let started = std::time::Instant::now();
        let recorded = recorded_keys(&known, "host-500.example").unwrap();
        let took = started.elapsed();
        assert!(recorded.hashed);
        assert_eq!(recorded.keys, [b"key-500".to_vec()]);
        assert!(took < std::time::Duration::from_millis(300), "{took:?}");
        check(&path, "host-999.example", 22, b"key-999").unwrap();
        assert!(check(&path, "host-999.example", 22, b"key-x").is_err());
    }

    /// Two hashed lines of one key, each with its own salt, both survive a save.
    #[test]
    fn hashed_lines_of_one_key_keep_their_own_names_on_save() {
        let path = temp_path("hashed-one-key");
        let lines = [
            hashed_line("one.example", &[1; 20], b"key-one"),
            hashed_line("two.example", &[2; 20], b"key-one"),
        ];
        fs::write(&path, lines.join("\n") + "\n").unwrap();
        check(&path, "other.example", 22, b"key-two").unwrap();
        let saved = fs::read_to_string(&path).unwrap();
        assert!(saved.starts_with(&(lines.join("\n") + "\n")), "{saved}");
        assert!(check(&path, "two.example", 22, b"key-two").is_err());
    }

    /// A hashed line libssh2 reads but this check could not would let any key
    /// in for its host: the file is refused instead, naming the line.
    #[test]
    fn a_hashed_line_read_differently_is_refused_not_ignored() {
        let path = temp_path("hashed-unpadded");
        // The salt of `hashed_entries_are_checked_too` without its `=`.
        fs::write(
            &path,
            "|1|AAECAwQFBgcICQoLDA0ODxAREhM|nnUK16ANsXd3hL31YfAkGOluSjU= ssh-ed25519 a2V5LW9uZQ==\n",
        )
        .unwrap();
        let err = check(&path, "example.com", 22, b"key-two").unwrap_err();
        assert!(err.contains("unreadable at line 1"), "{err}");
    }

    /// A server asked for a hashed line's key type first presents the key
    /// that line holds, not one libssh2 happens to prefer.
    #[test]
    fn a_short_name_on_a_hashed_line_is_still_checked_against_it() {
        let path = temp_path("hashed-short");
        let line = "|1|AAECAwQFBgcICQoLDA0ODxAREhM=|8lhxvQJnQ8kvAILVoXVbhbWuP9A= ssh-ed25519 a2V5LW9uZQ==\n";
        fs::write(&path, line).unwrap();
        check(&path, "pi", 22, b"key-one").unwrap();
        let err = check(&path, "pi", 22, b"key-two").unwrap_err();
        assert!(err.contains("ssh-keygen -R "), "{err}");
        assert_eq!(fs::read_to_string(&path).unwrap(), line, "nothing recorded");
    }

    #[test]
    fn a_hashed_entry_puts_its_key_type_first() {
        let path = temp_path("hashed-order");
        fs::write(&path, "|1|AAECAwQFBgcICQoLDA0ODxAREhM=|nnUK16ANsXd3hL31YfAkGOluSjU= ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIAABAgMEBQYHCAkKCwwNDg8QERITFBUWFxgZGhscHR4f\n").unwrap();
        let session = Session::new().unwrap();
        let recorded = recorded_keys(&load(&session, &path).unwrap(), "example.com").unwrap();
        assert!(recorded.hashed);
        assert_eq!(recorded.keys.len(), 1);
        assert_eq!(
            host_key_order(&recorded.keys, &["ecdsa-sha2-nistp256", "ssh-ed25519"]).as_deref(),
            Some("ssh-ed25519,ecdsa-sha2-nistp256")
        );
        let other = recorded_keys(&load(&session, &path).unwrap(), "other.example").unwrap();
        assert!(other.keys.is_empty() && !other.hashed);
    }

    #[test]
    fn non_default_port_uses_bracket_syntax_and_is_distinct() {
        let path = temp_path("port");
        check(&path, "example.com", 2222, b"key-one").unwrap();
        let content = fs::read_to_string(&path).unwrap();
        assert!(
            content.starts_with("[example.com]:2222 "),
            "got: {}",
            content
        );
        // Same host on another port is a different entry, not a mismatch.
        check(&path, "example.com", 22, b"key-two").unwrap();
        assert_eq!(fs::read_to_string(&path).unwrap().lines().count(), 2);
    }

    // Trusting is global state keyed by host:port and tests run in parallel, so
    // each test that trusts has its own host.
    #[test]
    fn trusting_replaces_only_the_requested_host() {
        let path = temp_path("trust-other");
        check(&path, "trust-a.example", 22, b"key-a").unwrap();
        check(&path, "trust-b.example", 22, b"key-b").unwrap();
        trust("trust-a.example", 22, &fingerprint_of(1)).unwrap();
        check_with(&path, "trust-a.example", 22, b"key-a2", &fingerprint_of(1)).unwrap();

        let content = fs::read_to_string(&path).unwrap();
        assert_eq!(content.lines().count(), 2, "got: {}", content);
        check(&path, "trust-a.example", 22, b"key-a2").unwrap();
        check(&path, "trust-a.example", 22, b"key-a").unwrap_err();
        check(&path, "trust-b.example", 22, b"key-b").unwrap();
    }

    #[test]
    fn a_different_key_after_trusting_is_not_recorded_and_reports_its_own_fingerprint() {
        let path = temp_path("trust-swap");
        let host = "trust-swap.example";
        check(&path, host, 22, b"key-old").unwrap();
        let before = fs::read_to_string(&path).unwrap();
        let (shown, swapped) = (fingerprint_of(1), fingerprint_of(2));
        check_with(&path, host, 22, b"key-shown", &shown).unwrap_err();

        trust(host, 22, &shown).unwrap();
        let err = check_with(&path, host, 22, b"key-swapped", &swapped).unwrap_err();

        assert!(
            err.starts_with(&format!(
                "{} host={} port=22 fingerprint={}\n",
                mismatch_marker(),
                host,
                swapped
            )),
            "got: {}",
            err
        );
        assert!(
            err.contains("not the key you chose to trust"),
            "got: {}",
            err
        );
        assert_eq!(fs::read_to_string(&path).unwrap(), before);

        // That ended the agreement: the shown key needs trusting again, and the
        // key the user has just been shown is what they can trust now.
        check_with(&path, host, 22, b"key-shown", &shown).unwrap_err();
        trust(host, 22, &swapped).unwrap();
        check_with(&path, host, 22, b"key-swapped", &swapped).unwrap();
        check_with(&path, host, 22, b"key-swapped", &swapped).unwrap();
        check_with(&path, host, 22, b"key-old", &shown).unwrap_err();
    }

    #[test]
    fn trusting_a_fingerprint_binds_host_and_port() {
        let path = temp_path("trust-port");
        let host = "trust-port.example";
        check(&path, host, 2222, b"key-old").unwrap();
        trust(host, 22, &fingerprint_of(1)).unwrap();
        check_with(&path, host, 2222, b"key-new", &fingerprint_of(1)).unwrap_err();
    }

    #[test]
    fn a_host_without_a_record_still_only_takes_the_trusted_key() {
        let path = temp_path("trust-unknown");
        let host = "trust-unknown.example";
        trust(host, 22, &fingerprint_of(1)).unwrap();
        let err = check_with(&path, host, 22, b"key-other", &fingerprint_of(2)).unwrap_err();
        assert!(err.contains(&fingerprint_of(2)), "got: {}", err);
        assert!(!path.exists(), "nothing may be recorded");
    }

    #[test]
    fn a_recorded_key_still_matches_after_trusting_another() {
        let path = temp_path("trust-match");
        let host = "trust-match.example";
        check(&path, host, 22, b"key-old").unwrap();
        let before = fs::read_to_string(&path).unwrap();
        trust(host, 22, &fingerprint_of(1)).unwrap();
        check_with(&path, host, 22, b"key-old", &fingerprint_of(2)).unwrap();
        assert_eq!(fs::read_to_string(&path).unwrap(), before);
        // The handshake used the agreement up.
        check_with(&path, host, 22, b"key-new", &fingerprint_of(1)).unwrap_err();
    }

    #[test]
    fn only_a_real_fingerprint_can_be_trusted() {
        for bad in [
            "",
            "unknown",
            "SHA256:",
            "SHA256:abc",
            "SHA256:not base64!",
            "MD5:aa:bb",
        ] {
            trust("trust-bad.example", 22, bad).unwrap_err();
        }
        trust("", 22, &fingerprint_of(1)).unwrap_err();
        trust("trust-bad.example", 0, &fingerprint_of(1)).unwrap_err();
        assert!(!TRUSTED_FINGERPRINTS.contains_key("trust-bad.example"));
        // Well-formed, and tied to nothing else in this test.
        trust("trust-good.example", 22, &fingerprint_of(1)).unwrap();
    }

    /// Build a key blob the way SSH does: `string algorithm` + body.
    fn wire_key(algorithm: &str, body: &[u8]) -> Vec<u8> {
        let mut out = (algorithm.len() as u32).to_be_bytes().to_vec();
        out.extend_from_slice(algorithm.as_bytes());
        out.extend_from_slice(body);
        out
    }

    #[test]
    fn a_new_key_type_for_a_known_host_is_refused() {
        let path = temp_path("keytype");
        let ecdsa = wire_key("ecdsa-sha2-nistp256", b"ecdsa-body");
        check(&path, "example.com", 22, &ecdsa).unwrap();
        let before = fs::read_to_string(&path).unwrap();

        let err = check(
            &path,
            "example.com",
            22,
            &wire_key("ssh-ed25519", b"ed-body"),
        )
        .unwrap_err();
        assert!(
            err.starts_with(&format!(
                "{} host=example.com port=22 fingerprint=SHA256:test\n",
                mismatch_marker()
            )),
            "got: {}",
            err
        );
        assert!(
            err.contains("key of type ssh-ed25519")
                && err.contains("on record are of type ecdsa-sha2-nistp256"),
            "got: {}",
            err
        );
        // Nothing is recorded until the user decides.
        assert_eq!(fs::read_to_string(&path).unwrap(), before);
        check(&path, "example.com", 22, &ecdsa).unwrap();
    }

    #[test]
    fn trusting_the_shown_key_replaces_every_recorded_key_of_that_host() {
        let path = temp_path("keytype-trust");
        let host = "trust-keytype.example";
        let (rsa, ecdsa, ed) = (
            wire_key("ssh-rsa", b"rsa-body"),
            wire_key("ecdsa-sha2-nistp256", b"ecdsa-body"),
            wire_key("ssh-ed25519", b"ed-body"),
        );
        // Files written by earlier versions can hold several types for a host.
        let session = Session::new().unwrap();
        let mut known = load(&session, &path).unwrap();
        for key in [&rsa, &ecdsa] {
            known
                .hosts
                .add(
                    &entry_name(host, 2222),
                    key,
                    "",
                    KnownHostKeyFormat::Ed25519,
                )
                .unwrap();
        }
        known
            .hosts
            .add(host, &rsa, "", KnownHostKeyFormat::Ed25519)
            .unwrap();
        persist(&session, &known.hosts, &path).unwrap();
        // Both still match: a key only has to equal one recorded key.
        check(&path, host, 2222, &rsa).unwrap();
        check(&path, host, 2222, &ecdsa).unwrap();
        let shown = fingerprint_of(3);
        check_with(&path, host, 2222, &ed, &shown).unwrap_err();

        // What "Trust new host key" does: agree to the key shown, then connect again.
        trust(host, 2222, &shown).unwrap();
        // Until then the recorded keys stand, and they set the order of key types.
        assert_eq!(fs::read_to_string(&path).unwrap().lines().count(), 3);
        check_with(&path, host, 2222, &ed, &shown).unwrap();

        let content = fs::read_to_string(&path).unwrap();
        assert_eq!(content.lines().count(), 2, "got: {}", content);
        check(&path, host, 2222, &ed).unwrap();
        // The old keys are gone, so they now count as a change themselves.
        let err = check(&path, host, 2222, &rsa).unwrap_err();
        assert!(err.starts_with(mismatch_marker()), "got: {}", err);
        // The same host on another port is someone else's entry.
        check(&path, host, 22, &rsa).unwrap();
    }

    #[test]
    fn recorded_key_types_come_first_and_every_other_algorithm_stays() {
        let supported = [
            "ecdsa-sha2-nistp256",
            "ssh-ed25519",
            "rsa-sha2-512",
            "rsa-sha2-256",
            "ssh-rsa",
        ];
        let ed = wire_key("ssh-ed25519", b"x");
        assert_eq!(
            host_key_order(std::slice::from_ref(&ed), &supported).unwrap(),
            "ssh-ed25519,ecdsa-sha2-nistp256,rsa-sha2-512,rsa-sha2-256,ssh-rsa"
        );
        // An RSA key signs under the SHA-2 names too. Recorded types keep libssh2's order.
        assert_eq!(
            host_key_order(&[wire_key("ssh-rsa", b"x"), ed], &supported).unwrap(),
            "ssh-ed25519,rsa-sha2-512,rsa-sha2-256,ssh-rsa,ecdsa-sha2-nistp256"
        );
    }

    #[test]
    fn a_host_without_a_recorded_key_keeps_the_default_order() {
        let supported = ["ecdsa-sha2-nistp256", "ssh-ed25519"];
        assert_eq!(host_key_order(&[], &supported), None);
        // Nor does a recorded type libssh2 cannot use change anything.
        let dss = wire_key("ssh-dss", b"x");
        assert_eq!(host_key_order(&[dss], &supported), None);
    }

    #[test]
    fn an_unreadable_file_names_the_line_that_is_wrong() {
        let path = temp_path("bad-line");
        check(&path, "a.example", 22, &wire_key("ssh-ed25519", b"x")).unwrap();
        let good = fs::read_to_string(&path).unwrap();
        let session = Session::new().unwrap();

        fs::write(
            &path,
            format!("# mine\n{good}b.example ssh-ed25519 short\n"),
        )
        .unwrap();
        let err = load(&session, &path).map(|_| ()).unwrap_err();
        assert!(err.contains("at line 3"), "{err}");

        // The longest line libssh2 reads in one piece is not the one at fault.
        let long = format!(
            "{:c<width$}",
            format!("{} ", good.trim_end()),
            width = READ_AT_ONCE
        );
        fs::write(&path, format!("{long}\nb.example ssh-ed25519 short\n")).unwrap();
        let err = load(&session, &path).map(|_| ()).unwrap_err();
        assert!(err.contains("at line 2"), "{err}");
    }

    /// libssh2 proposes certificate types it cannot finish an exchange with.
    #[test]
    fn certificate_host_key_types_are_not_proposed() {
        let session = Session::new().unwrap();
        let all = session.supported_algs(MethodType::HostKey).unwrap();
        assert!(all.contains(&"ssh-ed25519-cert-v01@openssh.com"));

        let kept = checkable(all);

        assert!(kept.contains(&"ssh-ed25519"));
        assert!(
            !kept.iter().any(|method| method.contains("-cert-")),
            "{kept:?}"
        );
        // A certificate line added by hand does not bring its type back.
        let cert = wire_key("ssh-ed25519-cert-v01@openssh.com", b"x");
        assert_eq!(host_key_order(&[cert], &kept), None);
    }

    /// libssh2 1.11.2 compiles all of these out; .cargo/config.toml turns the kept ones
    /// back on. Guards that set against a build that misses or changes the defines.
    #[test]
    fn ssh_algorithms_are_the_chosen_set() {
        // Kept for older servers. Dropped: weak ciphers and MACs.
        let session = Session::new().unwrap();
        let kept: [(MethodType, &[&str]); 3] = [
            (
                MethodType::Kex,
                &[
                    "diffie-hellman-group14-sha1",
                    "diffie-hellman-group1-sha1",
                    "diffie-hellman-group-exchange-sha1",
                ],
            ),
            (
                MethodType::HostKey,
                &["ssh-rsa", "ssh-rsa-cert-v01@openssh.com"],
            ),
            (
                MethodType::MacCs,
                &[
                    "hmac-sha1",
                    "hmac-sha1-etm@openssh.com",
                    "hmac-sha1-96",
                    "hmac-ripemd160",
                    "hmac-ripemd160@openssh.com",
                ],
            ),
        ];
        for (kind, names) in kept {
            let offered = session.supported_algs(kind).unwrap();
            let missing: Vec<_> = names.iter().filter(|n| !offered.contains(n)).collect();
            assert!(missing.is_empty(), "missing {missing:?} from {offered:?}");
        }
        let dropped: [(MethodType, &[&str]); 2] = [
            (
                MethodType::CryptCs,
                &[
                    "blowfish-cbc",
                    "arcfour128",
                    "arcfour",
                    "cast128-cbc",
                    "3des-cbc",
                ],
            ),
            (MethodType::MacCs, &["hmac-md5", "hmac-md5-96"]),
        ];
        for (kind, names) in dropped {
            let offered = session.supported_algs(kind).unwrap();
            let present: Vec<_> = names.iter().filter(|n| offered.contains(n)).collect();
            assert!(present.is_empty(), "weak {present:?} still offered");
        }
    }

    #[test]
    fn preference_reads_only_this_hosts_entries_and_libssh2_accepts_it() {
        let path = temp_path("prefer");
        check(&path, "a.example", 22, &wire_key("ssh-ed25519", b"x")).unwrap();
        let session = Session::new().unwrap();
        let order = prefer_recorded_key_types_in(&session, "a.example", 22, &path)
            .unwrap()
            .unwrap();
        assert!(order.starts_with("ssh-ed25519,"), "got: {}", order);
        let supported = checkable(session.supported_algs(MethodType::HostKey).unwrap());
        assert_eq!(order.split(',').count(), supported.len());
        assert_eq!(
            prefer_recorded_key_types_in(&session, "b.example", 22, &path).unwrap(),
            None
        );
        assert_eq!(
            prefer_recorded_key_types_in(&session, "a.example", 2222, &path).unwrap(),
            None
        );
    }

    /// Against a real sshd holding several key types, which a plain `cargo test`
    /// does not have:
    ///
    /// ```text
    /// SSIX_LIVE_SSH=127.0.0.1:2201 cargo test live_a_server -- --ignored
    /// ```
    #[test]
    #[ignore]
    fn live_a_server_presents_the_recorded_key_type_of_every_type_it_holds() {
        let addr = std::env::var("SSIX_LIVE_SSH").expect("SSIX_LIVE_SSH is host:port");
        let (host, port) = addr.rsplit_once(':').unwrap();
        let port: u16 = port.parse().unwrap();
        let handshake = |prepare: &dyn Fn(&Session)| {
            let mut session = Session::new().unwrap();
            prepare(&session);
            session.set_tcp_stream(std::net::TcpStream::connect(&addr).unwrap());
            session.handshake().unwrap();
            session
        };
        for only in ["ssh-ed25519", "rsa-sha2-512", "ecdsa-sha2-nistp256"] {
            let session = handshake(&|s| s.method_pref(MethodType::HostKey, only).unwrap());
            let (key, kind) = session.host_key().unwrap();
            let path = temp_path("live");
            check_and_record(&session, host, port, key, kind.into(), "SHA256:x", &path).unwrap();

            // Without the preference libssh2's default pick would be refused.
            let session = handshake(&|s| {
                prefer_recorded_key_types_in(s, host, port, &path).unwrap();
            });
            let (again, kind) = session.host_key().unwrap();
            assert_eq!(again, key, "{}", only);
            check_and_record(&session, host, port, again, kind.into(), "SHA256:x", &path).unwrap();
        }
    }

    /// A file edited on Windows has `\r\n` line ends, which libssh2 keeps in the key.
    #[test]
    fn a_file_with_crlf_line_ends_is_still_read() {
        let path = temp_path("crlf");
        let key = wire_key("ssh-ed25519", b"x");
        let hashed_key = b"key-one";
        fs::write(
            &path,
            format!(
                "a.example ssh-ed25519 {}\r\n\
                 |1|AAECAwQFBgcICQoLDA0ODxAREhM=|nnUK16ANsXd3hL31YfAkGOluSjU= ssh-ed25519 a2V5LW9uZQ==\r\n",
                base64::engine::general_purpose::STANDARD.encode(&key)
            ),
        )
        .unwrap();
        check(&path, "a.example", 22, &key).unwrap();
        check(&path, "a.example", 22, &wire_key("ssh-ed25519", b"y")).unwrap_err();
        check(&path, "example.com", 22, hashed_key).unwrap();
        let err = check(&path, "example.com", 22, b"key-two").unwrap_err();
        assert!(err.contains("ssh-keygen -R "), "{err}");
    }

    /// libssh2 skips them when reading, and the file is written from what it read.
    #[test]
    fn comments_and_blank_lines_survive_a_save() {
        let path = temp_path("comments");
        check(&path, "a.example", 22, &wire_key("ssh-ed25519", b"x")).unwrap();
        let first = fs::read_to_string(&path).unwrap();
        fs::write(&path, format!("# work servers\n\n{first}  # indented\n")).unwrap();

        check(&path, "b.example", 22, &wire_key("ssh-ed25519", b"y")).unwrap();

        let content = fs::read_to_string(&path).unwrap();
        assert!(
            content.starts_with(&format!(
                "# work servers\n\n{first}  # indented\nb.example "
            )),
            "{content}"
        );
    }

    /// OpenSSH lowercases the host before looking it up.
    #[test]
    fn host_names_are_matched_without_their_case() {
        let path = temp_path("case");
        let (one, two) = (wire_key("ssh-ed25519", b"x"), wire_key("ssh-ed25519", b"y"));
        check(&path, "Alpha.example", 22, &one).unwrap();
        let err = check(&path, "alpha.example", 22, &two).unwrap_err();
        assert!(err.starts_with(mismatch_marker()), "{err}");
        check(&path, "ALPHA.example", 22, &one).unwrap();
        // A line written by OpenSSH, or by an earlier version with the case kept.
        fs::write(
            &path,
            format!(
                "Beta.example ssh-ed25519 {}\n",
                base64::engine::general_purpose::STANDARD.encode(&one)
            ),
        )
        .unwrap();
        let err = check(&path, "beta.example", 22, &two).unwrap_err();
        assert!(err.starts_with(mismatch_marker()), "{err}");
        // A hashed line holds the lowercase name, as `ssh-keygen -H` writes it.
        let path = temp_path("case-hashed");
        fs::write(&path, "|1|AAECAwQFBgcICQoLDA0ODxAREhM=|nnUK16ANsXd3hL31YfAkGOluSjU= ssh-ed25519 a2V5LW9uZQ==\n").unwrap();
        let err = check(&path, "Example.COM", 22, b"key-two").unwrap_err();
        assert!(err.contains("ssh-keygen -R "), "{err}");
    }

    #[test]
    fn key_algorithm_reads_the_leading_string() {
        assert_eq!(
            key_algorithm(&wire_key("ssh-ed25519", b"x")),
            Some(&b"ssh-ed25519"[..])
        );
        assert_eq!(key_algorithm(b"key-one"), None);
        assert_eq!(key_algorithm(b""), None);
    }
}
