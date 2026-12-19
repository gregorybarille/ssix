//! Tabby's `config.yaml`.
//!
//! From Tabby's source (github.com/Eugeny/tabby, commit 4f0654da):
//! - `profiles:` entries with `id`, `type` (`ssh` for SSH), `name`, `group`
//!   (a group's id since config version 5, a name before; shown as written
//!   when it matches no group) and `options` (tabby-core/src/api/
//!   profileProvider.ts, services/config.service.ts, profiles.service.ts).
//! - `groups:` entries with `id`, `name` and `parentGroupId` for nesting.
//! - SSH options (tabby-ssh/src/api/interfaces.ts, profiles.ts): `host`,
//!   `port` (22), `user` (`root` when absent), `privateKeys` (`file://` and a
//!   path, or `vault://` for Tabby's vault), `jumpHost` (another profile's
//!   id), `proxyCommand`, `socksProxyHost`, `httpProxyHost`, and
//!   `forwardedPorts`: `type` `Local`, `Remote` or `Dynamic`, `host`, `port`,
//!   `targetAddress`, `targetPort`.
//! - A config saved with encryption on holds `encrypted: true`.
//!
//! shortcut: a group's `defaults` and the top-level `profileDefaults` are not
//! merged into its profiles (only a user or port set there would be missed);
//! merge them if users report it.

use std::collections::HashMap;
use std::path::Path;

use serde_norway::Value;

use super::{folder_of, place, Reader};
use crate::ssh_config::import::session::{not_ssh, Endpoint, Forward, Session, SessionFile};
use crate::ssh_config::import::{ForwardFlavor, Refusal};
use crate::ssh_config::Source;

/// Text of a scalar, whatever its YAML type.
fn text(value: &Value) -> Option<String> {
    match value {
        Value::String(s) => Some(s.trim().to_string()),
        Value::Number(n) => Some(n.to_string()),
        Value::Bool(b) => Some(b.to_string()),
        _ => None,
    }
    .filter(|s| !s.is_empty())
}

fn field(value: &Value, key: &str) -> Option<String> {
    value.get(key).and_then(text)
}

fn port_of(value: &Value, key: &str) -> Result<Option<u16>, String> {
    field(value, key).map(|p| super::port(&p)).transpose()
}

/// The group's path, from its id through its parents.
fn group_path(id: &str, groups: &HashMap<String, (String, Option<String>)>) -> Vec<String> {
    let mut parts = Vec::new();
    let mut next = Some(id.to_string());
    // A loop of parents stops at the number of groups.
    while let Some(id) = next.take() {
        if parts.len() > groups.len() {
            break;
        }
        match groups.get(&id) {
            Some((name, parent)) => {
                parts.push(name.clone());
                next = parent.clone();
            }
            None if parts.is_empty() => parts.push(id),
            None => {}
        }
    }
    parts.reverse();
    parts
}

fn endpoint(options: &Value, notes: &mut Vec<String>) -> Result<Endpoint, Refusal> {
    let mut keys = options
        .get("privateKeys")
        .and_then(Value::as_sequence)
        .into_iter()
        .flatten()
        .filter_map(text);
    let key_path = match keys.next() {
        Some(key) if key.starts_with("vault://") => {
            notes.push("Its key is in Tabby's vault, which is not imported".to_string());
            None
        }
        Some(key) => Some(key.strip_prefix("file://").unwrap_or(&key).to_string()),
        None => None,
    };
    if keys.next().is_some() {
        notes.push("It lists several keys: SSIX uses the first".to_string());
    }
    Ok(Endpoint {
        host: field(options, "host").unwrap_or_default(),
        port: port_of(options, "port").map_err(Refusal::invalid)?,
        user: Some(field(options, "user").unwrap_or_else(|| "root".to_string())),
        key_path,
    })
}

fn forwards(options: &Value, notes: &mut Vec<String>) -> Vec<Forward> {
    let mut found = Vec::new();
    for forward in options
        .get("forwardedPorts")
        .and_then(Value::as_sequence)
        .into_iter()
        .flatten()
    {
        // An IPv6 address goes in brackets, as `ssh -L` takes it.
        let end = |host: String, port: &str| {
            let port = field(forward, port).unwrap_or_default();
            match host.contains(':') && !host.starts_with('[') {
                true => format!("[{host}]:{port}"),
                false => format!("{host}:{port}"),
            }
        };
        let listen = end(
            field(forward, "host").unwrap_or_else(|| "127.0.0.1".to_string()),
            "port",
        );
        let target = end(
            field(forward, "targetAddress").unwrap_or_default(),
            "targetPort",
        );
        let (flavor, args) = match field(forward, "type").as_deref() {
            Some("Local") => (ForwardFlavor::Local, vec![listen, target]),
            Some("Remote") => (ForwardFlavor::Remote, vec![listen, target]),
            Some("Dynamic") => (ForwardFlavor::Dynamic, vec![listen]),
            other => {
                notes.push(format!(
                    "A forward of type {} cannot be read",
                    other.unwrap_or("none")
                ));
                continue;
            }
        };
        found.push(Forward { flavor, args });
    }
    found
}

/// Deepest nesting of lists and maps a config may have: Tabby's own stay under 10.
const MAX_FLOW_DEPTH: usize = 64;

/// Most events a config may stand for once its aliases are copied out: serde_norway
/// copies an anchored node at every alias, so one anchor of 1000 items used 4000
/// times, a 41 KB file, took 411 MB and half a minute. Tabby's own are far smaller.
/// A scalar counts one more for every 64 bytes of its text.
const MAX_EXPANDED_EVENTS: usize = 1_000_000;

/// Why `text` is refused before serde_norway reads it, if it is: lists or maps
/// nested deeper than [`MAX_FLOW_DEPTH`] (serde_norway takes time quadratic in
/// that depth before it refuses: a 1 MB file, minutes), or aliases that expand
/// past [`MAX_EXPANDED_EVENTS`]. Counted from the events of libyaml, the parser
/// serde_norway itself runs, so nothing a string or a comment holds can hide
/// from it; it stops at the first level or event too many, and leaves a broken
/// file to serde_norway's message. Aliases stay allowed: Tabby writes `&ref_0`.
fn refusal(text: &str) -> Option<String> {
    use std::collections::HashMap;
    use std::ffi::CStr;
    use std::mem::MaybeUninit;
    use unsafe_libyaml_norway::*;
    let deep = format!("its lists and maps nest more than {MAX_FLOW_DEPTH} deep");
    let wide = format!("its aliases expand past {MAX_EXPANDED_EVENTS} items");
    // SAFETY: the parser and event are initialized by libyaml before use and
    // deleted once each; an anchor is copied out before its event is deleted;
    // `text` outlives the parser that reads it.
    unsafe {
        let mut parser = MaybeUninit::<yaml_parser_t>::uninit();
        if !yaml_parser_initialize(parser.as_mut_ptr()).ok {
            return Some(deep);
        }
        let parser = parser.as_mut_ptr();
        yaml_parser_set_input_string(parser, text.as_ptr(), text.len() as _);
        let mut event = MaybeUninit::<yaml_event_t>::uninit();
        // The open lists and maps: each one's anchor and the total when it started.
        let mut open: Vec<(Option<Vec<u8>>, usize)> = Vec::new();
        // Events each anchor stands for, and all events so far with aliases copied out.
        let mut sizes: HashMap<Vec<u8>, usize> = HashMap::new();
        let mut total = 0usize;
        let anchor = |ptr: *mut u8| {
            (!ptr.is_null()).then(|| CStr::from_ptr(ptr as *const _).to_bytes().to_vec())
        };
        let verdict = loop {
            if !yaml_parser_parse(parser, event.as_mut_ptr()).ok {
                break None;
            }
            let e = &*event.as_ptr();
            let kind = e.type_;
            // A scalar weighs by its length too: serde_norway copies its whole
            // text at each alias, so one long anchored string must not count as 1.
            let weight = if kind == YAML_SCALAR_EVENT {
                1 + e.data.scalar.length as usize / 64
            } else {
                1
            };
            let named = match kind {
                YAML_SEQUENCE_START_EVENT => anchor(e.data.sequence_start.anchor),
                YAML_MAPPING_START_EVENT => anchor(e.data.mapping_start.anchor),
                YAML_SCALAR_EVENT => anchor(e.data.scalar.anchor),
                YAML_ALIAS_EVENT => anchor(e.data.alias.anchor),
                _ => None,
            };
            yaml_event_delete(event.as_mut_ptr());
            total = total.saturating_add(weight);
            match kind {
                YAML_SEQUENCE_START_EVENT | YAML_MAPPING_START_EVENT => {
                    if open.len() == MAX_FLOW_DEPTH {
                        break Some(deep);
                    }
                    open.push((named, total - 1));
                }
                YAML_SEQUENCE_END_EVENT | YAML_MAPPING_END_EVENT => {
                    if let Some((Some(name), started)) = open.pop() {
                        sizes.insert(name, total - started);
                    }
                }
                YAML_SCALAR_EVENT => {
                    if let Some(name) = named {
                        sizes.insert(name, weight);
                    }
                }
                // An unknown anchor is serde_norway's error to give.
                YAML_ALIAS_EVENT => {
                    let size = named.and_then(|name| sizes.get(&name).copied());
                    total = total.saturating_add(size.unwrap_or(1).saturating_sub(1));
                }
                YAML_STREAM_END_EVENT => break None,
                _ => {}
            }
            if total > MAX_EXPANDED_EVENTS {
                break Some(wide);
            }
        };
        yaml_parser_delete(parser);
        verdict
    }
}

pub(crate) fn read(reader: &mut Reader, path: &Path) -> Result<SessionFile, String> {
    let text_in = reader.text(path)?;
    let shown = reader.shown(path);
    if let Some(why) = refusal(&text_in) {
        return Err(format!("{shown} is not a readable Tabby config: {why}"));
    }
    let config: Value = serde_norway::from_str(&text_in)
        .map_err(|e| format!("{shown} is not a readable Tabby config: {e}"))?;
    if config.get("encrypted").and_then(Value::as_bool) == Some(true) {
        return Err(format!(
            "{shown} is encrypted: turn off config encryption in Tabby (Settings, Vault), then import again"
        ));
    }
    let groups: HashMap<String, (String, Option<String>)> = config
        .get("groups")
        .and_then(Value::as_sequence)
        .into_iter()
        .flatten()
        .filter_map(|g| {
            Some((
                field(g, "id")?,
                (field(g, "name")?, field(g, "parentGroupId")),
            ))
        })
        .collect();
    let profiles: Vec<&Value> = config
        .get("profiles")
        .and_then(Value::as_sequence)
        .into_iter()
        .flatten()
        .collect();
    let by_id: HashMap<String, &Value> = profiles
        .iter()
        .filter_map(|p| Some((field(p, "id")?, *p)))
        .collect();
    let mut file = SessionFile::default();
    for (index, profile) in profiles.iter().enumerate() {
        let name = field(profile, "name").unwrap_or_else(|| format!("profile {}", index + 1));
        let at = place(&format!("{shown}, profile {name}"));
        let kind = field(profile, "type").unwrap_or_else(|| "unknown".to_string());
        if kind != "ssh" {
            file.skip(&name, &at, not_ssh(&kind));
            continue;
        }
        match session(profile, &name, &at, &groups, &by_id) {
            Ok(session) => file.sessions.push(Ok(session)),
            Err(refusal) => file.skip(&name, &at, refusal),
        }
    }
    if file.sessions.is_empty() {
        return Err(format!("{shown} holds no Tabby profiles"));
    }
    Ok(file)
}

/// The proxy a profile's options go through, if any.
fn proxy_of(options: &Value) -> Option<&'static str> {
    [
        ("proxyCommand", "proxy command"),
        ("socksProxyHost", "SOCKS proxy"),
        ("httpProxyHost", "HTTP proxy"),
    ]
    .into_iter()
    .find(|(key, _)| field(options, key).is_some())
    .map(|(_, kind)| kind)
}

fn session(
    profile: &Value,
    name: &str,
    at: &Source,
    groups: &HashMap<String, (String, Option<String>)>,
    by_id: &HashMap<String, &Value>,
) -> Result<Session, Refusal> {
    let options = profile.get("options").unwrap_or(&Value::Null);
    if let Some(kind) = proxy_of(options) {
        return Err(Refusal::unsupported(format!(
            "It goes through a {kind}, which SSIX does not import"
        )));
    }
    let mut notes = Vec::new();
    let server = endpoint(options, &mut notes)?;
    let jump = match field(options, "jumpHost") {
        None => None,
        Some(id) => {
            let Some(jump) = by_id.get(&id) else {
                return Err(Refusal::unsupported(
                    "Its jump host is not a profile of this config",
                ));
            };
            let kind = field(jump, "type").unwrap_or_else(|| "unknown".to_string());
            if kind != "ssh" {
                return Err(Refusal::unsupported(format!(
                    "Its jump host is not an SSH profile ({kind})"
                )));
            }
            let jump_options = jump.get("options").unwrap_or(&Value::Null);
            if let Some(kind) = proxy_of(jump_options) {
                return Err(Refusal::unsupported(format!(
                    "Its jump host goes through a {kind}, which SSIX does not import"
                )));
            }
            if field(jump_options, "jumpHost").is_some() {
                return Err(Refusal::unsupported(
                    "Its jump host goes through another: SSIX connects through one jump host",
                ));
            }
            let mut jump_notes = Vec::new();
            Some(endpoint(jump_options, &mut jump_notes)?)
        }
    };
    let forwards = forwards(options, &mut notes);
    Ok(Session {
        name: name.to_string(),
        source: at.clone(),
        server,
        jump,
        forwards,
        folder: field(profile, "group").and_then(|g| folder_of(&group_path(&g, groups))),
        notes,
        ..Session::default()
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ssh_config::test_support::TempHome;

    pub(crate) const FIXTURE: &str =
        include_str!("../../../../tests/fixtures/import/tabby-config.yaml");

    fn read_text(text: &str) -> Result<SessionFile, String> {
        let home = TempHome::new();
        let path = home.write("config.yaml", text);
        read(&mut Reader::new(&home.0), &path)
    }

    #[test]
    fn ssh_profiles_groups_keys_jump_hosts_and_forwards_are_read() {
        let file = read_text(FIXTURE).unwrap();
        let found = |name: &str| {
            file.sessions
                .iter()
                .flatten()
                .find(|s| s.name == name)
                .unwrap()
        };
        let web = found("web");
        assert_eq!(web.server.host, "web.example.com");
        assert_eq!(web.server.port, Some(2222));
        assert_eq!(web.server.user.as_deref(), Some("deploy"));
        assert_eq!(web.server.key_path.as_deref(), Some("/home/me/.ssh/id_web"));
        assert_eq!(web.folder.as_deref(), Some("Prod/EU"));
        assert_eq!(
            web.forwards,
            vec![
                Forward {
                    flavor: ForwardFlavor::Local,
                    args: vec!["127.0.0.1:8080".into(), "localhost:80".into()]
                },
                Forward {
                    flavor: ForwardFlavor::Dynamic,
                    args: vec!["127.0.0.1:1080".into()]
                },
            ]
        );
        let db = found("db");
        assert_eq!(db.server.user.as_deref(), Some("root"));
        assert_eq!(db.jump.as_ref().unwrap().host, "bastion.example.com");
        assert_eq!(db.folder.as_deref(), Some("Old group name"));
        let skips: Vec<_> = file
            .sessions
            .iter()
            .filter_map(|s| s.as_ref().err())
            .collect();
        assert!(skips
            .iter()
            .any(|s| s.name == "shell" && s.reason == "Not an SSH session (local)"));
        assert!(skips
            .iter()
            .any(|s| s.name == "socks" && s.reason.contains("SOCKS")));
    }

    #[test]
    fn a_jump_profile_that_is_not_ssh_or_has_a_proxy_is_refused() {
        let file = read_text(
            "profiles:
  - {type: telnet, name: t, id: t, options: {host: t.example.com}}
  - {type: ssh, name: s, id: s, options: {host: s.example.com, user: me, socksProxyHost: p}}
  - {type: ssh, name: a, options: {host: a, user: me, jumpHost: t}}
  - {type: ssh, name: b, options: {host: b, user: me, jumpHost: s}}
",
        )
        .unwrap();
        let reason = |name: &str| {
            file.sessions
                .iter()
                .filter_map(|s| s.as_ref().err())
                .find(|s| s.name == name)
                .map(|s| s.reason.clone())
                .unwrap_or_else(|| panic!("{name} was not skipped"))
        };
        assert!(reason("a").contains("not an SSH"), "{}", reason("a"));
        assert!(reason("b").contains("goes through"), "{}", reason("b"));
    }

    #[test]
    fn an_ipv6_forward_address_is_bracketed() {
        let file = read_text(
            "profiles:\n  - type: ssh\n    name: v6\n    options:\n      host: h\n      forwardedPorts:\n        - type: Dynamic\n          host: '::'\n          port: 1080\n        - type: Local\n          host: 127.0.0.1\n          port: 8080\n          targetAddress: '::1'\n          targetPort: 80\n",
        )
        .unwrap();
        let v6 = file.sessions.iter().flatten().next().unwrap();
        assert_eq!(v6.forwards[0].args, vec!["[::]:1080".to_string()]);
        assert_eq!(v6.forwards[1].args[1], "[::1]:80");
        for arg in v6.forwards.iter().flat_map(|f| &f.args) {
            assert!(crate::ssh_config::parse_forward_end(arg).is_ok(), "{arg}");
        }
    }

    #[test]
    fn broken_encrypted_and_hostile_yaml_is_refused_without_hanging() {
        assert!(read_text("profiles: [").is_err());
        assert!(read_text("encrypted: true\nprofiles: []\n")
            .unwrap_err()
            .contains("encrypted"));
        assert!(read_text("profiles: 3\n").is_err());
        let bomb = "a: &a [x,x,x,x,x,x,x,x,x]\nb: &b [*a,*a,*a,*a,*a,*a,*a,*a,*a]\nc: &c [*b,*b,*b,*b,*b,*b,*b,*b,*b]\nd: &d [*c,*c,*c,*c,*c,*c,*c,*c,*c]\ne: &e [*d,*d,*d,*d,*d,*d,*d,*d,*d]\nf: &f [*e,*e,*e,*e,*e,*e,*e,*e,*e]\ng: &g [*f,*f,*f,*f,*f,*f,*f,*f,*f]\nh: &h [*g,*g,*g,*g,*g,*g,*g,*g,*g]\ni: &i [*h,*h,*h,*h,*h,*h,*h,*h,*h]\nprofiles: []\n";
        let started = std::time::Instant::now();
        assert!(read_text(bomb).is_err());
        assert!(started.elapsed() < std::time::Duration::from_secs(5));
        let groups = HashMap::from([
            ("a".to_string(), ("A".to_string(), Some("b".to_string()))),
            ("b".to_string(), ("B".to_string(), Some("a".to_string()))),
        ]);
        assert!(group_path("a", &groups).len() <= 3);
    }

    #[test]
    fn deep_nesting_is_refused_at_once() {
        // 200k levels took serde_yaml a minute before it gave up.
        for deep in [
            format!("profiles: {}", "[".repeat(200_000)),
            format!("profiles: {}{}", "[".repeat(200_000), "]".repeat(200_000)),
            format!("a: {}", "{b: ".repeat(200_000)),
            // A quote YAML reads as text, or a `]` in a string, hides nothing.
            format!("x: a \"\ny: {}\nz: \"", "[".repeat(200_000)),
            format!("y: {}", "[\"]\", ".repeat(200_000)),
            format!("y: {}", "[&a ".repeat(200_000)),
        ] {
            let started = std::time::Instant::now();
            assert!(read_text(&deep).unwrap_err().contains("nest more than"));
            assert!(started.elapsed() < std::time::Duration::from_secs(1));
        }
        // A `:"` YAML takes as text ends the file at once.
        let started = std::time::Instant::now();
        assert!(read_text(&format!("x:\"\ny: {}\nz: \"", "[".repeat(200_000))).is_err());
        assert!(started.elapsed() < std::time::Duration::from_secs(1));
        // Brackets in words, strings and comments are not nesting.
        let mut plain = String::new();
        for i in 0..100 {
            plain.push_str(&format!(
                "w{i}: srv[1\ns{i}: '[[ '' [{{'\nd{i}: \"[{{\\\"[\"\n# [[[\n"
            ));
        }
        plain.push_str("z: [[a], {b: [c]}]\nprofiles: []\n");
        assert_eq!(refusal(&plain), None);
        // Read past the nesting check, as far as finding no profile.
        assert!(read_text(&plain).unwrap_err().contains("no Tabby profiles"));
    }

    /// One anchor of 1000 items used 4000 times: a 41 KB file serde_norway
    /// copied out to 411 MB, in half a minute.
    #[test]
    fn aliases_that_expand_past_the_bound_are_refused_at_once() {
        let mut wide = format!("a: &a [{}x]\n", "x,".repeat(999));
        for i in 0..4000 {
            wide.push_str(&format!("b{i}: *a\n"));
        }
        wide.push_str("profiles: []\n");
        let started = std::time::Instant::now();
        let err = read_text(&wide).unwrap_err();
        assert!(err.contains("aliases expand past"), "{err}");
        assert!(started.elapsed() < std::time::Duration::from_secs(1));
        // A chain, each anchor holding the one before: linear in size, quadratic expanded.
        let mut chain = String::from("a0: &a0 [x]\n");
        for i in 1..10_000 {
            chain.push_str(&format!("a{i}: &a{i} [*a{}]\n", i - 1));
        }
        assert!(read_text(&chain)
            .unwrap_err()
            .contains("aliases expand past"));
    }

    /// One anchored string of 1 MB used 1001 times: a 1.05 MB file serde_norway
    /// copied out to 1.07 GB, while each alias counted as one event.
    #[test]
    fn a_long_anchored_string_aliased_many_times_is_refused_at_once() {
        let mut bomb = format!(
            "a: &a {}
b: [",
            "x".repeat(1 << 20)
        );
        bomb.push_str(&vec!["*a"; 1001].join(", "));
        bomb.push_str(
            "]
profiles: []
",
        );
        let started = std::time::Instant::now();
        let err = read_text(&bomb).unwrap_err();
        assert!(err.contains("aliases expand past"), "{err}");
        assert!(started.elapsed() < std::time::Duration::from_secs(1));
    }

    /// A key pasted inline and a long note still import, an anchored one aliased too.
    #[test]
    fn a_config_with_long_strings_still_imports() {
        let key = "A".repeat(16 * 1024);
        let file = read_text(&format!(
            "profiles:\n  - type: ssh\n    name: one\n    options: &ref_0\n      host: one.example\n      user: me\n      privateKeys: [&k \"{key}\"]\n  - type: ssh\n    name: two\n    options: *ref_0\n    note: *k\n"
        ))
        .unwrap();
        assert_eq!(file.sessions.iter().flatten().count(), 2);
    }

    /// Tabby itself (js-yaml) writes a shared value once and aliases it after.
    #[test]
    fn a_config_with_a_few_aliases_still_imports() {
        let file = read_text(
            "profiles:\n  - type: ssh\n    name: one\n    options: &ref_0\n      host: one.example\n      user: me\n  - type: ssh\n    name: two\n    options: *ref_0\n",
        )
        .unwrap();
        let hosts: Vec<_> = file
            .sessions
            .iter()
            .flatten()
            .map(|s| s.server.host.as_str())
            .collect();
        assert_eq!(hosts, ["one.example", "one.example"]);
    }
}
