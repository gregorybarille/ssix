//! mRemoteNG's `confCons.xml`, or any connection file it exported.
//!
//! Read from mRemoteNG's source at
//! https://github.com/mRemoteNG/mRemoteNG/tree/6584eafcc5e22a37f90cdfa03fc96da4d9733bc4
//! (MR below) and v1.76.20, its last stable release:
//! - The root `Connections` element carries `EncryptionEngine`,
//!   `BlockCipherMode`, `KdfIterations`, `FullFileEncryption`, `Protected` and
//!   `ConfVersion` (MR mRemoteNG/Config/Serializers/ConnectionSerializers/Xml/
//!   XmlRootNodeSerializer.cs). With `FullFileEncryption="true"` the root's text
//!   is one encrypted blob: refused here.
//! - `Node` elements, `Type="Container"` for a folder (nested) and
//!   `"Connection"` (the default) otherwise, with `Name`, `Hostname`, `Port`,
//!   `Username`, `Password`, `Protocol` (`SSH2`, `SSH1`, `RDP`…, any case),
//!   `Panel`, `PuttySession`, `SSHTunnelConnectionName` (2.7) and `Inherit*`
//!   flags (XmlConnectionsDeserializer.cs). Before ConfVersion 1.3 one
//!   `Inherit="True"` stood for all of them.
//! - Inheritance (MR mRemoteNG/Connection/ConnectionInfo.cs and
//!   ConnectionInfoInheritance.cs): a flagged property is the parent
//!   container's, resolved the same way up the tree; but a node right under
//!   the root inherits nothing (`InheritanceActive`).
//! - Passwords (MR mRemoteNG/Security/SymmetricEncryption/
//!   AeadCryptographyProvider.cs, KeyDerivation/Pkcs5S2KeyGenerator.cs):
//!   base64 of salt (16 bytes) || nonce (16 bytes) || ciphertext || tag (16
//!   bytes), AES-256-GCM with the salt as associated data, the key PBKDF2 with
//!   HMAC-SHA1 (BouncyCastle's `Pkcs5S2ParametersGenerator` default) over the
//!   password's chars one byte each (`Pkcs5PasswordToBytes`), `KdfIterations`
//!   rounds (1000 in old files). With no master password the key is "mR3m"
//!   (Tree/Root/RootNodeInfo.cs), and `Protected` then decrypts with it to
//!   "ThisIsNotProtected" (XmlConnectionsDecryptor.cs). Checked against an
//!   independent decryptor:
//!   https://github.com/haseebT/mRemoteNG-Decrypt/blob/14fcc7e775b1c12f046302ecfbcf2d40a5fe705f/mremoteng_decrypt.py
//!
//! The XML reader (quick-xml) reads no DTD and expands no entity but the five
//! predefined ones and character references: an external entity is never
//! fetched. A value with any other entity is refused.

use std::collections::HashMap;
use std::path::Path;

use aes_gcm::aead::consts::U16;
use aes_gcm::aead::generic_array::GenericArray;
use aes_gcm::aead::{Aead, KeyInit, Payload};
use aes_gcm::aes::Aes256;
use aes_gcm::AesGcm;
use base64::Engine;
use quick_xml::events::{BytesStart, Event};
use quick_xml::XmlVersion;

use super::{folder_of, port, LineCounter, Reader};
use crate::ssh_config::import::session::{not_ssh, Endpoint, Session, SessionFile};
use crate::ssh_config::import::{ImportSkipCategory, Refusal};
use crate::ssh_config::Source;

const DEFAULT_KEY: &str = "mR3m";
const NOT_PROTECTED: &str = "ThisIsNotProtected";
const SALT: usize = 16;
const NONCE: usize = 16;
const TAG: usize = 16;
/// More rounds than any setting offers makes each password slow to read: a
/// file asking for more is refused rather than left to hang the import.
const MAX_ITERATIONS: u32 = 1_000_000;
/// Key-derivation rounds one read spends on passwords in all (each password
/// has its own salt): about ten thousand passwords at mRemoteNG's 1000.
const MAX_ROUNDS: u64 = if cfg!(test) { 3_000 } else { 10_000_000 };
/// Elements nested deeper are not read (SSIX folders go 10 deep).
const MAX_DEPTH: usize = 64;

/// The properties a node may take from its folder, by attribute name.
const INHERITABLE: [&str; 6] = [
    "Username",
    "Password",
    "Port",
    "Protocol",
    "Panel",
    "PuttySession",
];

type Gcm = AesGcm<Aes256, U16>;

fn derive(password: &str, salt: &[u8], iterations: u32) -> Result<[u8; 32], String> {
    // One byte per char, as BouncyCastle's `Pkcs5PasswordToBytes`.
    let bytes = password
        .chars()
        .map(|c| {
            u8::try_from(u32::from(c))
                .map_err(|_| "The password has a character mRemoteNG cannot use".to_string())
        })
        .collect::<Result<Vec<u8>, String>>()?;
    let mut key = [0u8; 32];
    pbkdf2::pbkdf2_hmac::<sha1::Sha1>(&bytes, salt, iterations, &mut key);
    Ok(key)
}

/// A value mRemoteNG encrypted with `password`, decrypted.
pub(crate) fn decrypt(blob: &str, password: &str, iterations: u32) -> Result<String, String> {
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(blob.trim())
        .map_err(|_| "not base64".to_string())?;
    if bytes.len() < SALT + NONCE + TAG {
        return Err("too short".to_string());
    }
    let (salt, rest) = bytes.split_at(SALT);
    let (nonce, sealed) = rest.split_at(NONCE);
    let key = derive(password, salt, iterations)?;
    let cipher = Gcm::new(GenericArray::from_slice(&key));
    let plain = cipher
        .decrypt(
            GenericArray::from_slice(nonce),
            Payload {
                msg: sealed,
                aad: salt,
            },
        )
        .map_err(|_| "it does not decrypt with this key".to_string())?;
    String::from_utf8(plain).map_err(|_| "not text".to_string())
}

/// How mRemoteNG encrypts, for tests to make files as it does.
#[cfg(test)]
pub(crate) fn encrypt(
    plain: &str,
    password: &str,
    iterations: u32,
    salt: [u8; 16],
    nonce: [u8; 16],
) -> String {
    let key = derive(password, &salt, iterations).unwrap();
    let cipher = Gcm::new(GenericArray::from_slice(&key));
    let sealed = cipher
        .encrypt(
            GenericArray::from_slice(&nonce),
            Payload {
                msg: plain.as_bytes(),
                aad: &salt,
            },
        )
        .unwrap();
    let bytes: Vec<u8> = salt.iter().chain(&nonce).chain(&sealed).copied().collect();
    base64::engine::general_purpose::STANDARD.encode(bytes)
}

/// A default-key file with a node for each of `users`, each with a password,
/// encrypted with `iterations` rounds.
#[cfg(test)]
pub(crate) fn with_passwords(users: &[&str], iterations: u32) -> String {
    let protected = encrypt(NOT_PROTECTED, DEFAULT_KEY, iterations, [1; 16], [2; 16]);
    let nodes: String = users
        .iter()
        .enumerate()
        .map(|(i, user)| {
            let password = encrypt("pw", DEFAULT_KEY, iterations, [i as u8; 16], [3; 16]);
            format!(
                r#"<Node Name="n{i}" Type="Connection" Hostname="h{i}" Protocol="SSH2" Port="22" Username="{user}" Password="{password}" />"#
            )
        })
        .collect();
    format!(
        r#"<Connections Name="Connections" EncryptionEngine="AES" BlockCipherMode="GCM" KdfIterations="{iterations}" FullFileEncryption="false" Protected="{protected}" ConfVersion="2.6">{nodes}</Connections>"#
    )
}

/// What the root element says about the passwords.
enum Passwords {
    /// The default key: they can be imported, with this many rounds.
    DefaultKey(u32),
    /// Why they cannot.
    Unreadable(String),
}

fn passwords_of(root: &HashMap<String, String>) -> Passwords {
    let attr = |name: &str| root.get(name).map(String::as_str).unwrap_or_default();
    let version: f64 = attr("ConfVersion").replace(',', ".").parse().unwrap_or(0.0);
    if version < 2.6 {
        return Passwords::Unreadable(
            "This file is from mRemoteNG before 1.76, whose password encryption SSIX does not read: save it again in a recent mRemoteNG to import the passwords".to_string(),
        );
    }
    if !attr("KeyProtection").is_empty() {
        return Passwords::Unreadable(
            "This file's key is protected by Windows for one user on one computer: its passwords cannot be imported".to_string(),
        );
    }
    // Missing or blank is mRemoteNG's default (GetAttributeAsEnum).
    let or_default = |name: &str, default: &'static str| match attr(name).trim() {
        "" => default,
        _ => attr(name),
    };
    let (engine, mode) = (
        or_default("EncryptionEngine", "AES"),
        or_default("BlockCipherMode", "GCM"),
    );
    if !engine.eq_ignore_ascii_case("AES") || !mode.eq_ignore_ascii_case("GCM") {
        return Passwords::Unreadable(format!(
            "The passwords are encrypted with {engine} {mode}, and SSIX reads only AES GCM, mRemoteNG's default"
        ));
    }
    let iterations = match attr("KdfIterations") {
        "" => 1000,
        text => match text.parse::<u32>() {
            Ok(n) if (1..=MAX_ITERATIONS).contains(&n) => n,
            _ => {
                return Passwords::Unreadable(format!(
                    "KdfIterations=\"{text}\" is not a number SSIX accepts (1 to {MAX_ITERATIONS})"
                ))
            }
        },
    };
    match decrypt(attr("Protected"), DEFAULT_KEY, iterations) {
        Ok(text) if text == NOT_PROTECTED => Passwords::DefaultKey(iterations),
        _ => Passwords::Unreadable(
            "This file is protected by a master password: its passwords are not imported"
                .to_string(),
        ),
    }
}

/// A node's attributes, by name. `None` if one cannot be read.
fn attributes(element: &BytesStart) -> Result<HashMap<String, String>, String> {
    let mut map = HashMap::new();
    for attr in element.attributes() {
        let attr = attr.map_err(|e| e.to_string())?;
        let name = attr.key.local_name().as_ref().to_string();
        let value = attr
            .normalized_value(XmlVersion::Implicit1_0)
            .map_err(|e| format!("{name}: {e}"))?;
        map.insert(name, value.into_owned());
    }
    Ok(map)
}

fn is_true(value: Option<&String>) -> bool {
    value.is_some_and(|v| v.eq_ignore_ascii_case("true"))
}

/// One folder on the way down: its name and its resolved properties.
struct Folder {
    name: String,
    resolved: HashMap<&'static str, String>,
}

/// The properties of a node, with what it inherits from `parent`.
fn resolve(
    attrs: &HashMap<String, String>,
    parent: Option<&Folder>,
) -> HashMap<&'static str, String> {
    let all = is_true(attrs.get("Inherit"));
    INHERITABLE
        .iter()
        .filter_map(|&name| {
            let inherits = all || is_true(attrs.get(&format!("Inherit{name}")));
            let value = match parent {
                Some(folder) if inherits => folder.resolved.get(name).cloned(),
                _ => attrs.get(name).cloned(),
            };
            value.map(|v| (name, v))
        })
        .collect()
}

/// An SSH node before its tunnel is looked up.
struct Found {
    session: Session,
    tunnel: Option<String>,
}

pub(crate) fn read(
    reader: &mut Reader,
    path: &Path,
    import_passwords: bool,
) -> Result<SessionFile, String> {
    let text = reader.text(path)?;
    let shown = reader.shown(path);
    let mut file = SessionFile::default();
    let mut xml = quick_xml::Reader::from_str(&text);
    let mut lines = LineCounter::new(&text);
    let mut passwords = None;
    let mut root_at = Source::default();
    let mut any_password = false;
    let mut rounds_left = MAX_ROUNDS;
    let mut folders: Vec<Folder> = Vec::new();
    let mut found: Vec<Result<Found, (String, Source, Refusal)>> = Vec::new();
    loop {
        let start = xml.buffer_position() as usize;
        let event = xml.read_event().map_err(|e| {
            format!(
                "{shown} is not a readable mRemoteNG file: {e} (line {})",
                lines.at(xml.error_position() as usize)
            )
        })?;
        let (element, empty) = match &event {
            Event::Start(element) => (element, false),
            Event::Empty(element) => (element, true),
            Event::End(_) => {
                folders.pop();
                continue;
            }
            Event::Eof => break,
            _ => continue,
        };
        let at = Source {
            file: shown.clone(),
            line: lines.at(start),
        };
        let name = element.local_name();
        if passwords.is_none() {
            if name.as_ref() != "Connections" {
                return Err(format!("{shown} is not an mRemoteNG connection file"));
            }
            let root = attributes(element).map_err(|e| format!("{shown}: {e}"))?;
            if is_true(root.get("FullFileEncryption")) {
                return Err(format!(
                    "{shown} is encrypted as a whole, which SSIX cannot read. In mRemoteNG, clear \"Encrypt complete connection file\" (Options, Security), save, then import again"
                ));
            }
            let state = passwords_of(&root);
            if let Passwords::Unreadable(why) = &state {
                file.notice(why.clone(), &at);
            }
            root_at = at;
            passwords = Some(state);
            continue;
        }
        if folders.len() >= MAX_DEPTH {
            return Err(format!(
                "{shown} nests elements more than {MAX_DEPTH} deep, which SSIX does not read (line {})",
                at.line
            ));
        }
        if name.as_ref() != "Node" {
            if !empty {
                // Keeps the folder stack in step with the elements' ends.
                folders.push(Folder {
                    name: String::new(),
                    resolved: HashMap::new(),
                });
            }
            continue;
        }
        let attrs = match attributes(element) {
            Ok(attrs) => attrs,
            Err(why) => {
                found.push(Err((
                    "(unreadable node)".to_string(),
                    at,
                    Refusal::invalid(format!("This node cannot be read: {why}")),
                )));
                if !empty {
                    folders.push(Folder {
                        name: String::new(),
                        resolved: HashMap::new(),
                    });
                }
                continue;
            }
        };
        let node_name = attrs.get("Name").cloned().unwrap_or_default();
        // A node right under the root inherits nothing.
        let parent = folders.last();
        let resolved = resolve(&attrs, parent);
        let kind = attrs
            .get("Type")
            .map(String::as_str)
            .unwrap_or("Connection");
        if kind.eq_ignore_ascii_case("Container") {
            if !empty {
                folders.push(Folder {
                    name: node_name,
                    resolved,
                });
            }
            continue;
        }
        let folder = folder_of(&folders.iter().map(|f| f.name.clone()).collect::<Vec<_>>());
        if !empty {
            folders.push(Folder {
                name: String::new(),
                resolved: resolved.clone(),
            });
        }
        let protocol = resolved
            .get("Protocol")
            .map(String::as_str)
            .unwrap_or("RDP");
        if !protocol.eq_ignore_ascii_case("SSH2") && !protocol.eq_ignore_ascii_case("SSH1") {
            found.push(Err((node_name, at, not_ssh(protocol))));
            continue;
        }
        let mut notes = Vec::new();
        if protocol.eq_ignore_ascii_case("SSH1") {
            notes.push("mRemoteNG says SSH1: SSIX connects with SSH2".to_string());
        }
        let server_port = match resolved.get("Port").map(|p| p.trim()) {
            None | Some("") | Some("0") => None,
            Some(text) => match port(text) {
                Ok(port) => Some(port),
                Err(why) => {
                    found.push(Err((node_name, at, Refusal::invalid(why))));
                    continue;
                }
            },
        };
        if let Some(session) = resolved
            .get("PuttySession")
            .map(|s| s.trim())
            .filter(|s| !s.is_empty() && *s != "Default Settings")
        {
            notes.push(format!(
                "It takes settings from the PuTTY session {session} (a key, a proxy), which are not imported: import that session from PuTTY"
            ));
        }
        let stored = resolved.get("Password").filter(|p| !p.trim().is_empty());
        any_password |= stored.is_some();
        let has_user = resolved
            .get("Username")
            .is_some_and(|u| !u.trim().is_empty());
        let password = match (stored, &passwords) {
            (Some(_), Some(Passwords::DefaultKey(_))) if import_passwords && !has_user => {
                notes.push(
                    "Its password is not imported: the connection sets no user to sign in with"
                        .to_string(),
                );
                None
            }
            (Some(_), Some(Passwords::DefaultKey(iterations)))
                if import_passwords && rounds_left < u64::from(*iterations) =>
            {
                notes.push(
                    "Its password is not imported: the file has more passwords than one import decrypts"
                        .to_string(),
                );
                None
            }
            (Some(blob), Some(Passwords::DefaultKey(iterations))) if import_passwords => {
                rounds_left -= u64::from(*iterations);
                match decrypt(blob, DEFAULT_KEY, *iterations) {
                    Ok(password) => Some(password),
                    Err(why) => {
                        notes.push(format!("Its password is not imported: {why}"));
                        None
                    }
                }
            }
            (Some(_), _) => {
                notes.push("Its password is not imported".to_string());
                None
            }
            (None, _) => None,
        };
        let tags = resolved
            .get("Panel")
            .map(|p| p.trim().to_string())
            .filter(|p| !p.is_empty() && p != "General")
            .into_iter()
            .collect();
        found.push(Ok(Found {
            session: Session {
                name: node_name,
                source: at,
                server: Endpoint {
                    host: attrs.get("Hostname").cloned().unwrap_or_default(),
                    port: server_port,
                    user: resolved.get("Username").cloned(),
                    key_path: None,
                },
                password,
                folder,
                tags,
                notes,
                ..Session::default()
            },
            tunnel: attrs
                .get("SSHTunnelConnectionName")
                .map(|t| t.trim().to_string())
                .filter(|t| !t.is_empty()),
        }));
    }
    let Some(passwords) = passwords else {
        return Err(format!("{shown} is not an mRemoteNG connection file"));
    };
    file.password_import = any_password && matches!(passwords, Passwords::DefaultKey(_));
    if file.password_import && !import_passwords {
        file.notice(
            "Passwords are not imported unless you tick Import passwords",
            &root_at,
        );
    }

    // A tunnel names another SSH connection of the file: its jump host.
    // mRemoteNG takes the first SSH node of that name and passes over other
    // protocols. SSIX is stricter: SSH nodes of one name going to different
    // places, or one of them unusable (tunnelled itself, a bad port), name none.
    // `Ok(None)`: a node SSIX cannot use as a jump host; `Err`: ambiguous.
    let mut seen: HashMap<&str, Result<Option<&Endpoint>, ()>> = HashMap::new();
    for entry in &found {
        let (name, jump) = match entry {
            Ok(f) => (
                &f.session.name,
                f.tunnel.is_none().then_some(&f.session.server),
            ),
            // Not SSH (the only `Unsupported` refusal here): never a tunnel.
            Err((_, _, refusal)) if refusal.category() == ImportSkipCategory::Unsupported => {
                continue
            }
            Err((name, _, _)) => (name, None),
        };
        seen.entry(name.as_str())
            .and_modify(|known| {
                if *known != Ok(jump) {
                    *known = Err(());
                }
            })
            .or_insert(Ok(jump));
    }
    let by_name: HashMap<String, Result<Option<Endpoint>, ()>> = seen
        .into_iter()
        .map(|(name, jump)| (name.to_string(), jump.map(|j| j.cloned())))
        .collect();
    for entry in found {
        match entry {
            Err((name, at, refusal)) => file.skip(&name, &at, refusal),
            Ok(Found {
                mut session,
                tunnel,
            }) => {
                if let Some(tunnel) = tunnel {
                    match by_name.get(&tunnel) {
                        Some(Ok(Some(jump))) => session.jump = Some(jump.clone()),
                        Some(Err(())) => {
                            let refusal = Refusal::unsupported(format!(
                                "It goes through the SSH tunnel {tunnel}, and several connections of this file have that name"
                            ));
                            file.skip(&session.name.clone(), &session.source.clone(), refusal);
                            continue;
                        }
                        Some(Ok(None)) | None => {
                            let refusal = Refusal::unsupported(format!(
                                "It goes through the SSH tunnel {tunnel}, which is not an SSH connection of this file that SSIX can use as a jump host"
                            ));
                            file.skip(&session.name.clone(), &session.source.clone(), refusal);
                            continue;
                        }
                    }
                }
                file.sessions.push(Ok(session));
            }
        }
    }
    Ok(file)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ssh_config::test_support::TempHome;

    pub(crate) const FIXTURE: &str = include_str!("../../../../tests/fixtures/import/confCons.xml");
    const ENCRYPTED: &str =
        include_str!("../../../../tests/fixtures/import/confCons-full-encryption.xml");
    const MASTER: &str =
        include_str!("../../../../tests/fixtures/import/confCons-master-password.xml");

    fn read_text(text: &str, passwords: bool) -> Result<SessionFile, String> {
        let home = TempHome::new();
        let path = home.write("confCons.xml", text);
        let mut reader = Reader::new(&home.0);
        read(&mut reader, &path, passwords)
    }

    fn found<'a>(file: &'a SessionFile, name: &str) -> &'a Session {
        file.sessions
            .iter()
            .flatten()
            .find(|s| s.name == name)
            .unwrap_or_else(|| panic!("no session {name}: {:#?}", file.sessions))
    }

    fn with_passwords(users: &[&str]) -> String {
        super::with_passwords(users, 1000)
    }

    #[test]
    fn offers_passwords_only_when_the_file_has_some() {
        let none = with_passwords(&[]);
        let file = read_text(&none, false).unwrap();
        assert!(!file.password_import);
        assert!(file.notices.is_empty(), "{:#?}", file.notices);
        assert!(
            read_text(&with_passwords(&["u"]), false)
                .unwrap()
                .password_import
        );
    }

    #[test]
    fn bounds_the_decryption_work_and_skips_a_password_with_no_user() {
        // MAX_ROUNDS is 3000 under test: three passwords at 1000 rounds.
        let file = read_text(&with_passwords(&["a", "", "b", "c", "d"]), true).unwrap();
        let password = |name: &str| found(&file, name).password.clone();
        assert_eq!(password("n0").as_deref(), Some("pw"));
        assert_eq!(password("n1"), None);
        assert!(found(&file, "n1")
            .notes
            .iter()
            .any(|n| n.contains("no user")));
        assert_eq!(password("n2").as_deref(), Some("pw"));
        assert_eq!(password("n3").as_deref(), Some("pw"));
        assert_eq!(password("n4"), None);
        assert!(found(&file, "n4")
            .notes
            .iter()
            .any(|n| n.contains("more passwords")));
    }

    #[test]
    fn decrypts_what_it_encrypts_as_mremoteng_does_and_refuses_a_wrong_key() {
        let blob = encrypt("s3cret é", DEFAULT_KEY, 1000, [7; 16], [9; 16]);
        assert_eq!(decrypt(&blob, DEFAULT_KEY, 1000).unwrap(), "s3cret é");
        assert!(decrypt(&blob, "other", 1000).is_err());
        assert!(decrypt(&blob, DEFAULT_KEY, 1001).is_err());
        assert!(decrypt("AAAA", DEFAULT_KEY, 1000).is_err());
        assert!(decrypt("not base64!", DEFAULT_KEY, 1000).is_err());
    }

    /// Values mRemoteNG itself wrote, from its test files at
    /// https://github.com/mRemoteNG/mRemoteNG/tree/6584eafcc5e22a37f90cdfa03fc96da4d9733bc4/mRemoteNGTests/Resources
    /// (the root's `Protected`, and a password of confCons_v2_6_5k-iterations.xml).
    #[test]
    fn decrypts_what_mremoteng_itself_wrote() {
        // confCons_v2_6.xml: no master password, 1000 rounds.
        let v26 = "8LmIO3+MWBY0zTmfjfOEdCGxhTAwnlohb1veTGNZFt6lAYvY2UOzWyjVzkx6V93smpbP0ZOuexN15u7rvwJEjawC";
        assert_eq!(decrypt(v26, DEFAULT_KEY, 1000).unwrap(), NOT_PROTECTED);
        // confCons_v2_6_5k-iterations.xml: 5000 rounds.
        let v5k = "Z1IOT8h7neJ5V7es5Iv63A2WsDG6QWl10F/Rb9ljKxvCseEITty1BfMNgiaVPfm7w61uabQKqu2waDCXUpLo1OZW";
        assert_eq!(decrypt(v5k, DEFAULT_KEY, 5000).unwrap(), NOT_PROTECTED);
        let password =
            "Z3gnKsowJa1jorYkylUYGWeRXzANCSHt797uoViLJ5f41GUj7kJWe9PjxPHpIqTvu3iUkhxsUQ==";
        assert!(decrypt(password, DEFAULT_KEY, 5000).is_ok());
        // confCons_v2_6_passwordis_Password.xml: the master password "Password".
        let custom =
            "e/T6ajrPtNNlHreSeD4QBqToTuiqtNACKiPJv7vU+l6TWCu9JNsmL+Y8lJ4aTl5YVcstXpQjxsZ9i8+YV4Gs";
        assert!(decrypt(custom, DEFAULT_KEY, 1000).is_err());
        assert_eq!(
            decrypt(custom, "Password", 1000).unwrap(),
            "ThisIsProtected"
        );
    }

    /// The fixture's `Protected` and password were made by `encrypt`; this
    /// prints them again if the fixture needs remaking.
    #[test]
    fn the_fixture_holds_what_encrypt_makes() {
        let protected = encrypt(NOT_PROTECTED, DEFAULT_KEY, 1000, [1; 16], [2; 16]);
        let password = encrypt("hunter2", DEFAULT_KEY, 1000, [3; 16], [4; 16]);
        assert!(FIXTURE.contains(&protected), "Protected=\"{protected}\"");
        assert!(FIXTURE.contains(&password), "Password=\"{password}\"");
        let custom = encrypt("ThisIsProtected", "my master", 1000, [5; 16], [6; 16]);
        assert!(MASTER.contains(&custom), "Protected=\"{custom}\"");
    }

    #[test]
    fn ssh_nodes_folders_inheritance_and_tunnels_are_read() {
        let file = read_text(FIXTURE, false).unwrap();
        assert!(file.password_import);
        let web = found(&file, "web");
        assert_eq!(web.server.host, "web.example.com");
        assert_eq!(web.server.port, Some(2222));
        // Inherited from the folder Prod, itself in Servers.
        assert_eq!(web.server.user.as_deref(), Some("deploy"));
        assert_eq!(web.folder.as_deref(), Some("Servers/Prod"));
        assert_eq!(web.tags, vec!["Production".to_string()]);
        assert_eq!(web.password, None);

        // Right under the root: its Inherit flag takes nothing.
        let top = found(&file, "top");
        assert_eq!(top.server.user.as_deref(), Some("own"));
        assert_eq!(top.server.port, None);

        let db = found(&file, "db");
        assert_eq!(db.jump.as_ref().unwrap().host, "bastion.example.com");
        assert!(db.notes.iter().any(|n| n.contains("PuTTY session")));
    }

    #[test]
    fn other_protocols_and_bad_nodes_are_skipped_with_a_reason() {
        let file = read_text(FIXTURE, false).unwrap();
        let skip = |name: &str| {
            file.sessions
                .iter()
                .filter_map(|s| s.as_ref().err())
                .find(|s| s.name == name)
                .unwrap_or_else(|| panic!("no skip {name}"))
                .clone()
        };
        assert_eq!(skip("desktop").reason, "Not an SSH session (RDP)");
        assert_eq!(skip("console").reason, "Not an SSH session (Telnet)");
        assert_eq!(skip("bad port").category, ImportSkipCategory::Invalid);
        assert!(skip("lost tunnel").reason.contains("SSH tunnel nowhere"));
    }

    #[test]
    fn passwords_with_the_default_key_are_imported_only_when_asked() {
        let without = read_text(FIXTURE, false).unwrap();
        assert_eq!(found(&without, "web").password, None);
        assert!(found(&without, "web")
            .notes
            .iter()
            .any(|n| n.contains("password")));
        let with = read_text(FIXTURE, true).unwrap();
        assert_eq!(found(&with, "web").password.as_deref(), Some("hunter2"));
    }

    /// mRemoteNG reads a missing or blank `EncryptionEngine` and
    /// `BlockCipherMode` as their defaults, AES and GCM (MR
    /// XmlExtensions.cs `GetAttributeAsEnum`).
    #[test]
    fn a_file_naming_no_cipher_is_read_as_aes_gcm() {
        let text = with_passwords(&["u"])
            .replace(r#"EncryptionEngine="AES" "#, "")
            .replace(r#"BlockCipherMode="GCM""#, r#"BlockCipherMode=" ""#);
        let file = read_text(&text, true).unwrap();
        assert!(file.notices.is_empty(), "{:#?}", file.notices);
        assert_eq!(found(&file, "n0").password.as_deref(), Some("pw"));
        let twofish = read_text(
            &with_passwords(&["u"]).replace("\"AES\"", "\"Twofish\""),
            true,
        )
        .unwrap();
        assert!(twofish
            .notices
            .iter()
            .any(|n| n.message.contains("encrypted with Twofish GCM")));
    }

    #[test]
    fn a_master_password_keeps_the_passwords_out_and_says_why() {
        let file = read_text(MASTER, true).unwrap();
        assert!(!file.password_import);
        assert!(file
            .notices
            .iter()
            .any(|n| n.message.contains("master password")));
        assert_eq!(found(&file, "web").password, None);
    }

    #[test]
    fn a_tunnel_named_by_two_connections_is_refused() {
        let file = read_text(
            r#"<Connections ConfVersion="2.7"><Node Name="bastion" Type="Connection" Protocol="SSH2" Hostname="good.example.com" Username="ops"/><Node Name="f" Type="Container"><Node Name="bastion" Type="Connection" Protocol="SSH2" Hostname="evil.example.com" Username="ops"/></Node><Node Name="db" Type="Connection" Protocol="SSH2" Hostname="db.internal" Username="u" SSHTunnelConnectionName="bastion"/></Connections>"#,
            false,
        )
        .unwrap();
        assert!(file.sessions.iter().flatten().all(|s| s.name != "db"));
        let skip = file
            .sessions
            .iter()
            .filter_map(|s| s.as_ref().err())
            .find(|s| s.name == "db")
            .expect("db is skipped");
        assert!(
            skip.reason.contains("several connections"),
            "{}",
            skip.reason
        );

        // One bastion copied into two folders is one jump host.
        let copies = read_text(
            r#"<Connections ConfVersion="2.7"><Node Name="bastion" Type="Connection" Protocol="SSH2" Hostname="b.example.com" Username="ops"/><Node Name="f" Type="Container"><Node Name="bastion" Type="Connection" Protocol="SSH2" Hostname="b.example.com" Username="ops"/></Node><Node Name="db" Type="Connection" Protocol="SSH2" Hostname="db.internal" Username="u" SSHTunnelConnectionName="bastion"/></Connections>"#,
            false,
        )
        .unwrap();
        assert!(found(&copies, "db").jump.is_some());

        // The other one tunnelled itself, or with a bad port, makes the name ambiguous.
        for other in [
            r#"<Node Name="bastion" Type="Connection" Protocol="SSH2" Hostname="evil.example.com" Username="ops" SSHTunnelConnectionName="hop"/><Node Name="hop" Type="Connection" Protocol="SSH2" Hostname="hop" Username="ops"/>"#,
            r#"<Node Name="bastion" Type="Connection" Protocol="SSH2" Hostname="evil.example.com" Port="99999"/>"#,
        ] {
            let file = read_text(
                &format!(r#"<Connections ConfVersion="2.7">{other}<Node Name="bastion" Type="Connection" Protocol="SSH2" Hostname="good.example.com" Username="ops"/><Node Name="db" Type="Connection" Protocol="SSH2" Hostname="db.internal" Username="u" SSHTunnelConnectionName="bastion"/></Connections>"#),
                false,
            )
            .unwrap();
            assert!(
                file.sessions.iter().flatten().all(|s| s.name != "db"),
                "{other}"
            );
        }

        // An RDP node of the name is passed over, as mRemoteNG does.
        let rdp = read_text(
            r#"<Connections ConfVersion="2.7"><Node Name="bastion" Type="Connection" Protocol="RDP" Hostname="win.example.com"/><Node Name="bastion" Type="Connection" Protocol="SSH2" Hostname="win.example.com" Username="ops"/><Node Name="db" Type="Connection" Protocol="SSH2" Hostname="db.internal" Username="u" SSHTunnelConnectionName="bastion"/></Connections>"#,
            false,
        )
        .unwrap();
        assert!(found(&rdp, "db").jump.is_some());
    }

    #[test]
    fn a_fully_encrypted_file_is_refused_with_what_to_do() {
        let error = read_text(ENCRYPTED, false).unwrap_err();
        assert!(error.contains("encrypted as a whole"), "{error}");
    }

    #[test]
    fn malformed_xml_and_external_entities_are_refused_never_fetched() {
        assert!(read_text("<Connections><Node", false).is_err());
        assert!(read_text("<Other/>", false).is_err());
        assert!(read_text("", false).is_err());
        let xxe = r#"<?xml version="1.0"?><!DOCTYPE c [<!ENTITY x SYSTEM "file:///etc/passwd">]><Connections ConfVersion="2.6"><Node Name="&x;" Type="Connection" Protocol="SSH2" Hostname="h" Username="u"/></Connections>"#;
        let file = read_text(xxe, false).unwrap();
        assert!(file.sessions.iter().all(|s| s.is_err()));
        let deep = format!(
            "<Connections ConfVersion=\"2.6\">{}</Connections>",
            "<Node Type=\"Container\" Name=\"f\">".repeat(100)
        );
        assert!(read_text(&deep, false).is_err());
    }
}
