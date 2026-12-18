//! What restoring a backup would change, for the user to read before saying
//! yes: connections, credentials, scripts and snippets added, removed or
//! changed field by field, settings changed, credentials whose secrets differ,
//! and known hosts added or removed.
//!
//! Secrets never leave this module: a password, passphrase or private key is
//! reported as changed, never by value, whether it sits in `secrets.json` or
//! inline in an old `data.json`.

use serde::Serialize;
use serde_json::{Map, Value};
use std::collections::{BTreeMap, BTreeSet, HashMap};
#[cfg(test)]
use ts_rs::TS;

/// Fields that hold a secret in an old `data.json` (inline credentials).
const SECRET_FIELDS: [&str; 3] = ["password", "passphrase", "private_key"];
/// A value longer than this is cut in the preview.
const VALUE_MAX_CHARS: usize = 200;

#[derive(Debug, Clone, Serialize, PartialEq)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
pub struct FieldChange {
    pub field: String,
    /// The value now, as JSON; absent when the field is not set now.
    #[cfg_attr(test, ts(optional))]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub now: Option<String>,
    /// The value after the restore; absent when it would not be set.
    #[cfg_attr(test, ts(optional))]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub restored: Option<String>,
    /// A secret: `now` and `restored` are left out, only the change is said.
    pub secret: bool,
}

#[derive(Debug, Clone, Copy, Serialize, PartialEq, Eq)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
#[serde(rename_all = "snake_case")]
pub enum ChangeKind {
    /// In the backup, not now: the restore brings it back.
    Added,
    /// Here now, not in the backup: the restore removes it.
    Removed,
    Changed,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
pub struct ItemChange {
    /// `connections`, `credentials`, `scripts`, `snippets`, `settings`, or
    /// another list `data.json` holds.
    pub list: String,
    pub name: String,
    pub change: ChangeKind,
    /// For `changed`: what differs.
    pub fields: Vec<FieldChange>,
}

#[derive(Debug, Clone, Default, Serialize, PartialEq)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
pub struct RestoreDiff {
    pub items: Vec<ItemChange>,
    /// Credentials, by name, whose password, passphrase or key would change.
    pub secrets_changed: Vec<String>,
    /// `host key-type` of the known-hosts lines the restore brings back.
    pub known_hosts_added: Vec<String>,
    /// And of those it removes.
    pub known_hosts_removed: Vec<String>,
    /// The backup's secrets are sealed with a keychain key this machine does
    /// not have: a restore keeps the secrets saved now.
    pub secrets_unreadable: bool,
    /// The backup's secrets are sealed with another master password, which a
    /// restore needs (or it keeps the secrets saved now).
    pub secrets_need_password: bool,
}

#[cfg(test)]
impl RestoreDiff {
    pub fn is_empty(&self) -> bool {
        self.items.is_empty()
            && self.secrets_changed.is_empty()
            && self.known_hosts_added.is_empty()
            && self.known_hosts_removed.is_empty()
    }
}

/// The three files as text or absent, now and in the backup.
pub struct Sides<'a> {
    pub data: (&'a Value, &'a Value),
    pub secrets: (&'a HashMap<String, String>, &'a HashMap<String, String>),
    pub known_hosts: (&'a str, &'a str),
}

fn shown(value: &Value, max_chars: usize) -> String {
    let text = match value {
        Value::String(s) => s.clone(),
        other => other.to_string(),
    };
    if text.chars().count() <= max_chars {
        return text;
    }
    let cut: String = text.chars().take(max_chars).collect();
    format!("{}…", cut)
}

/// True when `value` holds a secret field anywhere inside it.
fn holds_secret(value: &Value) -> bool {
    match value {
        Value::Object(map) => map
            .iter()
            .any(|(key, v)| SECRET_FIELDS.contains(&key.as_str()) || holds_secret(v)),
        Value::Array(items) => items.iter().any(holds_secret),
        _ => false,
    }
}

/// Field by field, one level deep; nested values are compared whole.
pub(crate) fn field_changes(
    now: &Map<String, Value>,
    restored: &Map<String, Value>,
) -> Vec<FieldChange> {
    field_changes_within(now, restored, VALUE_MAX_CHARS)
}

/// [`field_changes`], each value cut at `max_chars`.
pub(crate) fn field_changes_within(
    now: &Map<String, Value>,
    restored: &Map<String, Value>,
    max_chars: usize,
) -> Vec<FieldChange> {
    let keys: BTreeSet<&String> = now.keys().chain(restored.keys()).collect();
    keys.into_iter()
        .filter(|key| now.get(*key) != restored.get(*key))
        // A login Git Sync remembered belongs to no credential.
        .filter(|key| !key.starts_with(crate::storage::keychain::GIT_LOGIN_PREFIX))
        .map(|key| {
            let secret = SECRET_FIELDS.contains(&key.as_str())
                || now.get(key).is_some_and(holds_secret)
                || restored.get(key).is_some_and(holds_secret);
            FieldChange {
                field: key.clone(),
                now: if secret {
                    None
                } else {
                    now.get(key).map(|value| shown(value, max_chars))
                },
                restored: if secret {
                    None
                } else {
                    restored.get(key).map(|value| shown(value, max_chars))
                },
                secret,
            }
        })
        .collect()
}

fn name_of(item: &Map<String, Value>, id: &str) -> String {
    item.get("name")
        .and_then(Value::as_str)
        .map(str::to_string)
        .unwrap_or_else(|| id.to_string())
}

/// A list of objects with an `id`, item by item.
pub(crate) fn list_changes(list: &str, now: &[Value], restored: &[Value]) -> Vec<ItemChange> {
    let by_id = |items: &[Value]| -> BTreeMap<String, Map<String, Value>> {
        let mut rows = BTreeMap::new();
        for (index, item) in items.iter().enumerate() {
            let object = match item {
                Value::Object(object) => object.clone(),
                other => Map::from_iter([("value".to_string(), other.clone())]),
            };
            let id = object.get("id").and_then(Value::as_str).map(str::to_string);
            let key = match id {
                Some(id) if !rows.contains_key(&id) => id,
                _ => format!("#{}", index),
            };
            rows.insert(key, object);
        }
        rows
    };
    let (now, restored) = (by_id(now), by_id(restored));
    let mut changes = Vec::new();
    for (id, item) in &restored {
        match now.get(id) {
            None => changes.push(ItemChange {
                list: list.to_string(),
                name: name_of(item, id),
                change: ChangeKind::Added,
                fields: Vec::new(),
            }),
            Some(current) if current != item => changes.push(ItemChange {
                list: list.to_string(),
                name: name_of(item, id),
                change: ChangeKind::Changed,
                fields: field_changes(current, item),
            }),
            Some(_) => {}
        }
    }
    for (id, item) in &now {
        if !restored.contains_key(id) {
            changes.push(ItemChange {
                list: list.to_string(),
                name: name_of(item, id),
                change: ChangeKind::Removed,
                fields: Vec::new(),
            });
        }
    }
    changes
}

/// The data as compared: the caller passes each side already migrated as a
/// restore leaves it (`backup::preview`), so its secrets are in the maps. Any
/// secret field still in a credential row is dropped here all the same, and
/// the schema version, which the restore sets, is left out.
fn compared(data: &Value) -> Value {
    let mut data = data.clone();
    if let Some(object) = data.as_object_mut() {
        object.remove("schema_version");
    }
    let rows = data
        .get_mut("credentials")
        .and_then(Value::as_array_mut)
        .into_iter()
        .flatten()
        .filter_map(Value::as_object_mut);
    for row in rows {
        for field in SECRET_FIELDS {
            row.remove(field);
        }
    }
    data
}

fn data_changes(now: &Value, restored: &Value) -> Vec<ItemChange> {
    let empty = Map::new();
    let now = now.as_object().unwrap_or(&empty);
    let restored = restored.as_object().unwrap_or(&empty);
    let keys: BTreeSet<&String> = now.keys().chain(restored.keys()).collect();
    let mut changes = Vec::new();
    let mut loose = (Map::new(), Map::new());
    for key in keys {
        let (a, b) = (now.get(key), restored.get(key));
        if a == b {
            continue;
        }
        match (a.unwrap_or(&Value::Null), b.unwrap_or(&Value::Null)) {
            (Value::Array(a), Value::Array(b)) => changes.extend(list_changes(key, a, b)),
            (Value::Array(a), Value::Null) => changes.extend(list_changes(key, a, &[])),
            (Value::Null, Value::Array(b)) => changes.extend(list_changes(key, &[], b)),
            (Value::Object(a), Value::Object(b)) => {
                let fields = field_changes(a, b);
                if !fields.is_empty() {
                    changes.push(ItemChange {
                        list: key.clone(),
                        name: key.clone(),
                        change: ChangeKind::Changed,
                        fields,
                    });
                }
            }
            _ => {
                if let Some(a) = a {
                    loose.0.insert(key.clone(), a.clone());
                }
                if let Some(b) = b {
                    loose.1.insert(key.clone(), b.clone());
                }
            }
        }
    }
    let fields = field_changes(&loose.0, &loose.1);
    if !fields.is_empty() {
        changes.push(ItemChange {
            list: "data".to_string(),
            name: "data.json".to_string(),
            change: ChangeKind::Changed,
            fields,
        });
    }
    changes
}

/// The credential a `secrets.json` key belongs to: `<id>`, `<id>:passphrase`
/// or `<id>:private_key`.
fn credential_of(key: &str) -> &str {
    key.split(':').next().unwrap_or(key)
}

/// Every credential, by name, whose secrets differ (after `migrated`).
fn secrets_changed(
    data: (&Value, &Value),
    secrets: (&HashMap<String, String>, &HashMap<String, String>),
) -> Vec<String> {
    let (now, restored) = secrets;
    let names = |data: &Value| -> HashMap<String, String> {
        data.get("credentials")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
            .filter_map(|c| {
                let object = c.as_object()?;
                let id = object.get("id")?.as_str()?.to_string();
                Some((id.clone(), name_of(object, &id)))
            })
            .collect()
    };
    let (a, b) = (names(data.0), names(data.1));
    now.keys()
        .chain(restored.keys())
        .filter(|key| now.get(*key) != restored.get(*key))
        // A login Git Sync remembered belongs to no credential.
        .filter(|key| !key.starts_with(crate::storage::keychain::GIT_LOGIN_PREFIX))
        .map(|key| {
            let id = credential_of(key);
            // Named as the restored data names it, else as now, else by id.
            b.get(id)
                .or_else(|| a.get(id))
                .cloned()
                .unwrap_or_else(|| id.to_string())
        })
        .collect::<BTreeSet<_>>()
        .into_iter()
        .collect()
}

/// `host key-type …<key end>` for each entry line, comments and blanks left out.
fn host_lines(text: &str) -> BTreeMap<String, String> {
    text.lines()
        .map(str::trim)
        .filter(|line| !line.is_empty() && !line.starts_with('#'))
        .map(|line| {
            let mut parts = line.split_whitespace();
            let first = parts.next().unwrap_or("");
            // A marker (@cert-authority, @revoked) comes before the host.
            let host = if first.starts_with('@') {
                parts.next().unwrap_or("")
            } else {
                first
            };
            let kind = parts.next().unwrap_or("");
            let key = parts.next().unwrap_or("");
            let end: String = key
                .chars()
                .rev()
                .take(8)
                .collect::<Vec<_>>()
                .into_iter()
                .rev()
                .collect();
            (line.to_string(), format!("{} {} …{}", host, kind, end))
        })
        .collect()
}

pub fn diff(sides: &Sides) -> RestoreDiff {
    let (now_hosts, restored_hosts) = (
        host_lines(sides.known_hosts.0),
        host_lines(sides.known_hosts.1),
    );
    let (now_data, restored_data) = (compared(sides.data.0), compared(sides.data.1));
    RestoreDiff {
        items: data_changes(&now_data, &restored_data),
        secrets_changed: secrets_changed((&now_data, &restored_data), sides.secrets),
        known_hosts_added: restored_hosts
            .iter()
            .filter(|(line, _)| !now_hosts.contains_key(*line))
            .map(|(_, shown)| shown.clone())
            .collect(),
        known_hosts_removed: now_hosts
            .iter()
            .filter(|(line, _)| !restored_hosts.contains_key(*line))
            .map(|(_, shown)| shown.clone())
            .collect(),
        ..RestoreDiff::default()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn run(now: Value, restored: Value) -> RestoreDiff {
        let empty = HashMap::new();
        diff(&Sides {
            data: (&now, &restored),
            secrets: (&empty, &empty),
            known_hosts: ("", ""),
        })
    }

    #[test]
    fn the_same_files_change_nothing() {
        let data =
            json!({"connections": [{"id": "1", "name": "a"}], "settings": {"theme": "dark"}});
        assert!(run(data.clone(), data).is_empty());
    }

    #[test]
    fn connections_come_back_go_and_change_field_by_field() {
        let now = json!({"connections": [
            {"id": "1", "name": "web", "host": "10.0.0.1", "port": 22},
            {"id": "2", "name": "new-one", "host": "h"},
        ]});
        let restored = json!({"connections": [
            {"id": "1", "name": "web", "host": "10.0.0.9", "port": 22, "tags": ["prod"]},
            {"id": "3", "name": "old-one", "host": "h"},
        ]});
        let d = run(now, restored);
        assert_eq!(d.items.len(), 3, "{:?}", d.items);
        let web = &d.items[0];
        assert_eq!(
            (web.name.as_str(), web.change),
            ("web", ChangeKind::Changed)
        );
        assert_eq!(
            web.fields,
            vec![
                FieldChange {
                    field: "host".into(),
                    now: Some("10.0.0.1".into()),
                    restored: Some("10.0.0.9".into()),
                    secret: false
                },
                FieldChange {
                    field: "tags".into(),
                    now: None,
                    restored: Some("[\"prod\"]".into()),
                    secret: false
                },
            ]
        );
        assert_eq!(
            (d.items[1].name.as_str(), d.items[1].change),
            ("old-one", ChangeKind::Added)
        );
        assert_eq!(
            (d.items[2].name.as_str(), d.items[2].change),
            ("new-one", ChangeKind::Removed)
        );
    }

    #[test]
    fn settings_change_by_key() {
        let d = run(
            json!({"settings": {"theme": "dark", "font_size": 14}}),
            json!({"settings": {"theme": "light", "font_size": 14}}),
        );
        assert_eq!(d.items.len(), 1);
        assert_eq!(d.items[0].list, "settings");
        assert_eq!(d.items[0].fields[0].field, "theme");
        assert_eq!(d.items[0].fields[0].restored.as_deref(), Some("light"));
    }

    #[test]
    fn no_secret_value_ever_appears_only_that_it_changed() {
        let now_data = json!({"credentials": [
            {"id": "c1", "name": "deploy", "type": "password", "password": "inline-now-secret"},
            {"id": "c2", "name": "db", "type": "password"},
        ]});
        let restored_data = json!({"credentials": [
            {"id": "c1", "name": "deploy", "type": "password", "password": "inline-old-secret"},
            {"id": "c2", "name": "db", "type": "password"},
        ]});
        let now_secrets: HashMap<String, String> = [
            ("c2".to_string(), "file-now-secret".to_string()),
            ("c2:passphrase".to_string(), "pp-now".to_string()),
        ]
        .into();
        let restored_secrets: HashMap<String, String> =
            [("c2".to_string(), "file-old-secret".to_string())].into();
        let d = diff(&Sides {
            data: (&now_data, &restored_data),
            secrets: (&now_secrets, &restored_secrets),
            known_hosts: ("", ""),
        });
        // `backup::preview` moves inline secrets into the maps first; one left in
        // a row is dropped, never shown.
        assert_eq!(d.secrets_changed, ["db"]);
        assert!(d.items.is_empty(), "{:?}", d.items);
        let printed = serde_json::to_string(&d).unwrap();
        for secret in [
            "inline-now-secret",
            "inline-old-secret",
            "file-now-secret",
            "file-old-secret",
            "pp-now",
        ] {
            assert!(!printed.contains(secret), "{} leaked: {}", secret, printed);
        }
    }

    #[test]
    fn known_hosts_lines_come_and_go_by_host_and_key_type() {
        let empty = HashMap::new();
        let data = json!({});
        let d = diff(&Sides {
            data: (&data, &data),
            secrets: (&empty, &empty),
            known_hosts: (
                "# comment\nkept ssh-ed25519 AAAA\n[new.example]:2222 ssh-rsa BBBB\n",
                "kept ssh-ed25519 AAAA\n@cert-authority *.corp ssh-ed25519 CCCC\n",
            ),
        });
        assert_eq!(d.known_hosts_added, ["*.corp ssh-ed25519 …CCCC"]);
        assert_eq!(d.known_hosts_removed, ["[new.example]:2222 ssh-rsa …BBBB"]);
    }

    #[test]
    fn long_values_are_cut() {
        let long = "x".repeat(VALUE_MAX_CHARS + 50);
        let d = run(
            json!({"settings": {"dir": "a"}}),
            json!({"settings": {"dir": long}}),
        );
        let shown = d.items[0].fields[0].restored.clone().unwrap();
        assert_eq!(shown.chars().count(), VALUE_MAX_CHARS + 1);
        assert!(shown.ends_with('…'));
    }

    #[test]
    fn a_list_that_changed_type_never_shows_a_secret() {
        let d = run(
            json!({"credentials": [{"id": "c", "name": "x", "password": "hunter2"}]}),
            json!({"credentials": {"weird": {"passphrase": "pp-secret"}}}),
        );
        let printed = serde_json::to_string(&d).unwrap();
        assert!(
            !printed.contains("hunter2") && !printed.contains("pp-secret"),
            "{}",
            printed
        );
        let field = &d.items.iter().find(|i| i.list == "data").unwrap().fields[0];
        assert!(field.secret && field.now.is_none() && field.restored.is_none());
    }

    #[test]
    fn a_nested_secret_field_hides_the_whole_value() {
        let d = run(
            json!({"settings": {"x": {"private_key": "KEY-NOW"}}}),
            json!({"settings": {"x": {"private_key": "KEY-OLD"}}}),
        );
        let field = &d.items[0].fields[0];
        assert!(field.secret);
        assert!(!serde_json::to_string(&d).unwrap().contains("KEY-"));
    }

    #[test]
    fn rows_without_an_id_or_sharing_one_are_not_lost() {
        let d = run(
            json!({"snippets": [{"name": "a"}, {"id": "s", "name": "one"}, {"id": "s", "name": "two"}]}),
            json!({"snippets": [{"name": "b"}, {"id": "s", "name": "one"}]}),
        );
        let names: Vec<_> = d
            .items
            .iter()
            .map(|i| (i.name.as_str(), i.change))
            .collect();
        assert!(names.contains(&("b", ChangeKind::Changed)), "{:?}", names);
        assert!(names.contains(&("two", ChangeKind::Removed)), "{:?}", names);
    }

    #[test]
    fn a_changed_host_key_reads_as_two_different_lines() {
        let empty = HashMap::new();
        let data = json!({});
        let d = diff(&Sides {
            data: (&data, &data),
            secrets: (&empty, &empty),
            known_hosts: ("h ssh-ed25519 AAAAnewkey1\n", "h ssh-ed25519 AAAAoldkey2\n"),
        });
        assert_eq!(d.known_hosts_added, ["h ssh-ed25519 …Aoldkey2"]);
        assert_eq!(d.known_hosts_removed, ["h ssh-ed25519 …Anewkey1"]);
    }
}
