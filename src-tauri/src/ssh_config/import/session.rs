//! A saved session of another client, in the terms every source can give, and
//! how it becomes rows of the plan. A source (`super::sources`) only fills
//! `Session`s; the rows, their checks, credentials and dedupe are the ones the
//! SSH config import uses.

use std::path::Path;

use super::{
    forward_connection, main_connection, ForwardFlavor, ImportNotice, ImportSkip,
    ImportSkipCategory, PlannedConnection, Refusal, Route, ServerPlan,
};
use super::{hides_text, CredentialSpec, ImportEnv, DEFAULT_SSH_PORT};
use crate::commands::connections::MAX_NAME_CHARS;
use crate::ssh_config::{valid_host, Source, Value};

/// One SSH server of a session: the host itself, or its jump host.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub(crate) struct Endpoint {
    pub(crate) host: String,
    /// `None` is 22.
    pub(crate) port: Option<u16>,
    /// `None` or blank: the client asks for it when it connects.
    pub(crate) user: Option<String>,
    pub(crate) key_path: Option<String>,
}

/// A forward as `ssh` takes it: `[bind:]port` then, but for SOCKS, `host:port`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Forward {
    pub(crate) flavor: ForwardFlavor,
    pub(crate) args: Vec<String>,
}

/// One saved session, as far as SSIX can use it.
#[derive(Debug, Clone, Default)]
pub(crate) struct Session {
    pub(crate) name: String,
    pub(crate) source: Source,
    pub(crate) server: Endpoint,
    /// Already decrypted; only mRemoteNG with its default key gives one.
    pub(crate) password: Option<String>,
    pub(crate) jump: Option<Endpoint>,
    pub(crate) forwards: Vec<Forward>,
    pub(crate) folder: Option<String>,
    pub(crate) tags: Vec<String>,
    /// Run on the host after login.
    pub(crate) login_command: Option<String>,
    /// What the source dropped or chose, shown on the row.
    pub(crate) notes: Vec<String>,
}

/// What a source read from its file or folder.
#[derive(Debug, Default)]
pub(crate) struct SessionFile {
    /// Every file read, for the preview to name.
    pub(crate) files: Vec<String>,
    pub(crate) notices: Vec<ImportNotice>,
    /// In the file's order; an entry that is not an SSH session is a skip.
    pub(crate) sessions: Vec<Result<Session, ImportSkip>>,
    /// Whether the file holds passwords SSIX can import.
    pub(crate) password_import: bool,
}

impl SessionFile {
    pub(crate) fn skip(&mut self, name: &str, source: &Source, refusal: Refusal) {
        self.sessions.push(Err(refusal.skip(name, source)));
    }

    pub(crate) fn notice(&mut self, message: impl Into<String>, source: &Source) {
        self.notices.push(ImportNotice {
            message: message.into(),
            source: source.to_string(),
        });
    }
}

/// The skip of an entry that is not an SSH session, naming what it is.
pub(crate) fn not_ssh(kind: &str) -> Refusal {
    Refusal::unsupported(format!("Not an SSH session ({kind})"))
}

fn blank_to_none(text: Option<&str>) -> Option<&str> {
    text.map(str::trim).filter(|text| !text.is_empty())
}

/// What a row should say about a key path SSIX may not be able to use.
fn key_notes(path: &str, notes: &mut Vec<String>) {
    if path.to_ascii_lowercase().ends_with(".ppk") {
        notes.push(format!(
            "{path} is a PuTTY key, and SSIX reads OpenSSH keys: export it as one (PuTTYgen, Conversions, Export OpenSSH key) and edit the credential"
        ));
    } else if !Path::new(path).is_absolute() {
        notes.push(format!(
            "The key path {path} is not a full path on this computer: edit the credential if the key is elsewhere"
        ));
    }
}

/// One server of a session. A blank user is left blank: the caller decides.
fn server(end: &Endpoint, password: Option<String>) -> Result<ServerPlan, Refusal> {
    let host = end.host.trim();
    if !valid_host(host) || host.starts_with('#') {
        return Err(Refusal::invalid(format!("'{host}' cannot be a host name")));
    }
    let user = blank_to_none(end.user.as_deref()).unwrap_or_default();
    let mut notes = Vec::new();
    let key_path = blank_to_none(end.key_path.as_deref()).map(|path| {
        key_notes(path, &mut notes);
        path.to_string()
    });
    if key_path.is_none() && password.is_none() && !user.is_empty() {
        notes.push("No key file in the session: signs in with the SSH agent".to_string());
    }
    Ok(ServerPlan {
        host: host.to_string(),
        host_name: host.to_string(),
        port: end.port.unwrap_or(DEFAULT_SSH_PORT),
        credential: CredentialSpec {
            username: user.to_string(),
            key_path,
            password,
        },
        host_key_alias: None,
        notes,
    })
}

const NO_USER: &str = "No username in the session: SSIX asks for the login when it connects";

/// Every row `session` asks for: the session, and one per forward.
pub(crate) fn plan_session(
    _env: &ImportEnv,
    session: &Session,
) -> Vec<Result<PlannedConnection, ImportSkip>> {
    // A tab is only spacing: a space shows the same name.
    let spaced = session.name.replace('\t', " ");
    let name = spaced.trim();
    let refuse = |refusal: Refusal| vec![Err(refusal.skip(name, &session.source))];
    if name.is_empty() {
        return refuse(Refusal::invalid("The session has no name"));
    }
    if hides_text(name) {
        let shown: String = crate::ssh_config::import::shown_text(name)
            .chars()
            .take(40)
            .collect();
        let refusal = Refusal::invalid("The name holds control or text-direction characters");
        return vec![Err(refusal.skip(&shown, &session.source))];
    }
    let folder = session.folder.as_ref().map(|f| f.replace('\t', " "));
    if folder.as_deref().is_some_and(hides_text) {
        return refuse(Refusal::invalid(
            "The folder holds control or text-direction characters",
        ));
    }
    if name.chars().count() > MAX_NAME_CHARS {
        let shown: String = name.chars().take(40).collect();
        let refusal = Refusal::invalid(format!(
            "The name is longer than {MAX_NAME_CHARS} characters"
        ));
        return vec![Err(refusal.skip(&format!("{shown}…"), &session.source))];
    }
    let asks_login = blank_to_none(session.server.user.as_deref()).is_none();
    let mut target = match server(&session.server, session.password.clone()) {
        Ok(target) => target,
        Err(refusal) => return refuse(refusal),
    };
    let route = match &session.jump {
        None => Route::Direct,
        Some(_) if asks_login => {
            return refuse(Refusal::unsupported(
                "No username in the session: SSIX needs one to go through a jump host",
            ))
        }
        Some(jump) => {
            let in_jump = |refusal: Refusal| Refusal {
                category: refusal.category,
                reason: format!("Jump host {}: {}", jump.host.trim(), refusal.reason),
            };
            if blank_to_none(jump.user.as_deref()).is_none() {
                return refuse(in_jump(Refusal::unsupported(
                    "it has no username, which SSIX needs to sign in to it",
                )));
            }
            match server(jump, None) {
                Ok(jump) => Route::Jump(jump),
                Err(refusal) => return refuse(in_jump(refusal)),
            }
        }
    };
    target.notes.splice(0..0, session.notes.iter().cloned());

    let mut main = main_connection(name, &session.source, &target, &route);
    if asks_login {
        main.target_credential = None;
        main.summary = format!("{}:{}", target.host, target.port);
        main.notes.push(NO_USER.to_string());
    }
    let mut rows = vec![Ok(main)];
    for forward in &session.forwards {
        let keyword = match forward.flavor {
            ForwardFlavor::Local => "LocalForward",
            ForwardFlavor::Remote => "RemoteForward",
            ForwardFlavor::Dynamic => "DynamicForward",
        };
        let value = Value {
            keyword,
            args: Ok(forward.args.clone()),
            raw: forward.args.join(" "),
            at: session.source.clone(),
        };
        let outcome = if asks_login {
            Err(Refusal {
                category: ImportSkipCategory::Unsupported,
                reason: "No username in the session: a forward needs one to sign in".to_string(),
            })
        } else {
            forward_connection(name, &value, forward.flavor, &target, &route)
        };
        rows.push(
            outcome
                .map_err(|refusal| refusal.skip(&format!("{name} ({keyword})"), &session.source)),
        );
    }
    for row in rows.iter_mut().flatten() {
        row.folder = folder.clone();
        row.tags = session.tags.clone();
    }
    if let Some(Ok(main)) = rows.first_mut() {
        main.login_command = session.login_command.clone();
    }
    rows
}

/// The preview and apply of each source, through the shared plan.
#[cfg(test)]
mod tests {
    use super::super::*;
    use crate::models::{AppData, CredentialKind};
    use crate::ssh_config::test_support::TempHome;
    use crate::storage::test_support::with_isolated_data_dir;

    const FIXTURES: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/tests/fixtures/import/");

    struct Fixture {
        home: TempHome,
        env: ImportEnv,
    }

    impl Fixture {
        fn new() -> Self {
            let home = TempHome::new();
            let env = ImportEnv {
                home: home.0.clone(),
                local_user: Some("localme".to_string()),
                live_config: home.0.join(".ssh/config"),
                store_alias: false,
            };
            Self { home, env }
        }

        /// A copy of the fixture `name`, by its path.
        fn copy(&self, name: &str) -> String {
            let path = self.home.0.join(name);
            std::fs::copy(format!("{FIXTURES}{name}"), &path).unwrap();
            path.to_string_lossy().into_owned()
        }

        fn preview(
            &self,
            path: &str,
            source: ImportSource,
            import_passwords: bool,
        ) -> ImportPreview {
            let request = ImportRequest {
                path: Some(path),
                source,
                import_passwords,
            };
            preview_sync(&request, &self.env).unwrap()
        }

        fn apply_all(
            &self,
            preview: &ImportPreview,
            source: ImportSource,
            import_passwords: bool,
        ) -> Result<ImportResult, String> {
            let input = ImportApplyInput {
                path: Some(preview.path.replace('~', &self.home.0.to_string_lossy())),
                source,
                import_passwords,
                keys: preview.items.iter().map(|item| item.key.clone()).collect(),
            };
            apply_sync(&input, &self.env)
        }
    }

    /// A `\\\\host\\share` key from another program's session, as Windows writes it.
    #[test]
    fn a_session_key_on_a_network_share_starts_unticked() {
        with_isolated_data_dir(|| {
            let f = Fixture::new();
            let path = f.home.0.join("config.yaml");
            std::fs::write(
                &path,
                "profiles:\n  - type: ssh\n    name: share\n    options:\n      host: a\n      user: u\n      privateKeys: ['\\\\files\\keys\\id']\n  - type: ssh\n    name: local\n    options:\n      host: b\n      user: u\n      privateKeys: ['/home/u/.ssh/id']\n",
            )
            .unwrap();
            let preview = f.preview(&path.to_string_lossy(), ImportSource::Tabby, false);
            let ticked: Vec<&str> = preview
                .items
                .iter()
                .filter(|i| i.preselected)
                .map(|i| i.name.as_str())
                .collect();
            assert_eq!(ticked, ["local"], "{:#?}", preview);
            let share = preview.items.iter().find(|i| i.name == "share").unwrap();
            assert!(share
                .notes
                .iter()
                .any(|n| n == super::super::NETWORK_KEY_NOTE));
        });
    }

    #[test]
    fn names_with_control_or_direction_characters_are_refused() {
        with_isolated_data_dir(|| {
            let f = Fixture::new();
            let path = f.home.0.join("confCons.xml");
            std::fs::write(
                &path,
                r#"<Connections ConfVersion="2.7"><Node Name="nl&#10;name" Type="Connection" Protocol="SSH2" Hostname="a" Username="u"/><Node Name="rtl&#x202E;txt" Type="Connection" Protocol="SSH2" Hostname="b" Username="u"/><Node Name="esc&#27;[31m" Type="Connection" Protocol="SSH2" Hostname="c" Username="u"/><Node Name="ls&#x2028;sep" Type="Connection" Protocol="SSH2" Hostname="e" Username="u"/><Node Name="r&#27;d&#x202E;p" Type="Connection" Protocol="RDP" Hostname="f"/><Node Name="fine" Type="Connection" Protocol="SSH2" Hostname="d" Username="u"/></Connections>"#,
            )
            .unwrap();
            let preview = f.preview(&path.to_string_lossy(), ImportSource::Mremoteng, false);
            let names: Vec<&str> = preview.items.iter().map(|i| i.name.as_str()).collect();
            assert_eq!(names, ["fine"]);
            let refused = preview
                .skipped
                .iter()
                .filter(|s| s.reason.contains("text-direction"))
                .count();
            assert_eq!(refused, 4, "{:#?}", preview.skipped);
            assert!(preview.skipped.iter().any(|s| s.name == "rtltxt"));
            // Skipped before it is planned (not SSH), it shows clean too.
            assert!(
                preview.skipped.iter().any(|s| s.name == "rdp"),
                "{:#?}",
                preview.skipped
            );
        });
    }

    #[test]
    fn mremoteng_passwords_are_saved_in_one_write() {
        with_isolated_data_dir(|| {
            let f = Fixture::new();
            let users: Vec<String> = (0..300).map(|i| format!("u{i}")).collect();
            let users: Vec<&str> = users.iter().map(String::as_str).collect();
            let path = f.home.0.join("confCons.xml");
            // One round each, so the test budget of rounds decrypts them all.
            std::fs::write(
                &path,
                crate::ssh_config::import::sources::mremoteng::with_passwords(&users, 1),
            )
            .unwrap();
            let preview = f.preview(&path.to_string_lossy(), ImportSource::Mremoteng, true);
            assert_eq!(preview.items.len(), 300);
            let saves = || crate::storage::keychain::SAVES.with(|s| s.get());
            let before = saves();
            // 300 writes took 2.9 s in a debug build; one takes 80 ms.
            f.apply_all(&preview, ImportSource::Mremoteng, true)
                .unwrap();
            assert_eq!(saves() - before, 1);
            let stored = data();
            assert_eq!(stored.connections.len(), 300);
            for credential in &stored.credentials {
                let secrets =
                    crate::storage::keychain::snapshot_for_credential(&credential.id).unwrap();
                assert_eq!(secrets.password.as_deref(), Some("pw"));
            }
            assert_eq!(crate::storage::keychain::secret_count(), 300);
        });
    }

    #[test]
    fn a_refused_row_leaves_no_imported_password_behind() {
        with_isolated_data_dir(|| {
            let f = Fixture::new();
            let path = f.home.0.join("confCons.xml");
            let file =
                crate::ssh_config::import::sources::mremoteng::with_passwords(&["a", "b"], 1);
            std::fs::write(&path, file).unwrap();
            let path = path.to_string_lossy().into_owned();
            let request = ImportRequest {
                path: Some(&path),
                source: ImportSource::Mremoteng,
                import_passwords: true,
            };
            let (read, _, env) = super::super::read_source(&request, &f.env).unwrap();
            let plan = read.plan(&AppData::default(), &env);
            let saves = || crate::storage::keychain::SAVES.with(|s| s.get());
            let before = saves();
            // The first row again, last: its name is taken by then.
            let rows = plan.items.iter().chain([&plan.items[0]]);
            let error = crate::storage::with_data_mut(|data| {
                super::super::store_items(data, rows, &env.home)
            })
            .unwrap_err();
            assert!(error.contains("already exists"), "{error}");
            assert_eq!(saves(), before, "the secrets file was written");
            assert_eq!(crate::storage::keychain::secret_count(), 0);
        });
    }

    #[test]
    fn aliases_and_folders_with_direction_characters_are_refused() {
        with_isolated_data_dir(|| {
            let f = Fixture::new();
            std::fs::create_dir_all(f.home.0.join(".ssh")).unwrap();
            let config = f.home.0.join(".ssh/config");
            std::fs::write(&config, "Host rtl\u{202E}txt ok\n  HostName a\n  User u\n").unwrap();
            let preview = f.preview(&config.to_string_lossy(), ImportSource::SshConfig, false);
            let names: Vec<&str> = preview.items.iter().map(|i| i.name.as_str()).collect();
            assert_eq!(names, ["ok"]);
            assert!(preview
                .skipped
                .iter()
                .any(|s| s.name == "rtltxt" && s.reason.contains("text-direction")));

            let path = f.home.0.join("confCons.xml");
            std::fs::write(
                &path,
                r#"<Connections ConfVersion="2.7"><Node Name="dir&#x202E;txt" Type="Container"><Node Name="a" Type="Connection" Protocol="SSH2" Hostname="a" Username="u"/></Node><Node Name="d&#x200F;ir" Type="Container"><Node Name="b" Type="Connection" Protocol="SSH2" Hostname="b" Username="u"/></Node></Connections>"#,
            )
            .unwrap();
            let preview = f.preview(&path.to_string_lossy(), ImportSource::Mremoteng, false);
            let names: Vec<&str> = preview.items.iter().map(|i| i.name.as_str()).collect();
            // A direction mark alone is kept, as in a name.
            assert_eq!(names, ["b"]);
            assert!(
                preview
                    .skipped
                    .iter()
                    .any(|s| s.name == "a" && s.reason.contains("folder holds")),
                "{:#?}",
                preview.skipped
            );
        });
    }

    #[test]
    fn a_tab_in_a_name_becomes_a_space() {
        with_isolated_data_dir(|| {
            let f = Fixture::new();
            let path = f.home.0.join("confCons.xml");
            std::fs::write(
                &path,
                r#"<Connections ConfVersion="2.7"><Node Name="f&#9;g" Type="Container"><Node Name="web&#9;eu&#9;" Type="Connection" Protocol="SSH2" Hostname="a" Username="u"/></Node></Connections>"#,
            )
            .unwrap();
            let preview = f.preview(&path.to_string_lossy(), ImportSource::Mremoteng, false);
            let names: Vec<&str> = preview.items.iter().map(|i| i.name.as_str()).collect();
            assert_eq!(names, ["web eu"], "{:#?}", preview.skipped);
            f.apply_all(&preview, ImportSource::Mremoteng, false)
                .unwrap();
            assert_eq!(stored("web eu").folder.as_deref(), Some("f g"));
        });
    }

    /// mRemoteNG `Prod/web` and `Staging/web`: the second is named after its folder.
    #[test]
    fn same_named_sessions_in_other_folders_take_their_folder_s_name() {
        with_isolated_data_dir(|| {
            let f = Fixture::new();
            let path = f.home.0.join("confCons.xml");
            let node = |host: &str| {
                format!(
                    r#"<Node Name="web" Type="Connection" Protocol="SSH2" Hostname="{host}" Username="u"/>"#
                )
            };
            std::fs::write(
                &path,
                format!(
                    r#"<Connections ConfVersion="2.7"><Node Name="Prod" Type="Container">{}</Node><Node Name="Staging" Type="Container">{}{}</Node></Connections>"#,
                    node("prod.example"),
                    node("staging.example"),
                    node("other.example"),
                ),
            )
            .unwrap();
            let path = path.to_string_lossy();
            let preview = f.preview(&path, ImportSource::Mremoteng, false);
            let names: Vec<&str> = preview.items.iter().map(|i| i.name.as_str()).collect();
            assert_eq!(names, ["web", "web (Staging)"], "{:#?}", preview.skipped);
            assert!(item(&preview, "web (Staging)")
                .target
                .contains("staging.example"));
            // A third in the same folder: its name is taken too.
            let skip = preview
                .skipped
                .iter()
                .find(|s| s.name == "web (Staging)")
                .unwrap_or_else(|| panic!("{:#?}", preview.skipped));
            assert_eq!(skip.category, ImportSkipCategory::Duplicate);
            assert_eq!(
                skip.reason,
                "Another session in this file has this name: rename one to import both"
            );
            f.apply_all(&preview, ImportSource::Mremoteng, false)
                .unwrap();
            assert_eq!(stored("web (Staging)").folder.as_deref(), Some("Staging"));
            assert_reimport_finds_everything(&f, &path, ImportSource::Mremoteng, false);
            let again = f.preview(&path, ImportSource::Mremoteng, false);
            assert_eq!(
                again
                    .skipped
                    .iter()
                    .filter(|s| s.category == ImportSkipCategory::AlreadyImported)
                    .count(),
                2,
                "{:#?}",
                again.skipped
            );
        });
    }

    /// A first session that cannot be planned leaves its name to the next.
    #[test]
    fn a_refused_session_leaves_its_name_free() {
        with_isolated_data_dir(|| {
            let f = Fixture::new();
            let path = f.home.0.join("confCons.xml");
            std::fs::write(
                &path,
                r#"<Connections ConfVersion="2.7"><Node Name="Prod" Type="Container"><Node Name="web" Type="Connection" Protocol="SSH2" Hostname="" Username="u"/></Node><Node Name="Staging" Type="Container"><Node Name="web" Type="Connection" Protocol="SSH2" Hostname="s.example" Username="u"/></Node></Connections>"#,
            )
            .unwrap();
            let preview = f.preview(&path.to_string_lossy(), ImportSource::Mremoteng, false);
            let names: Vec<&str> = preview.items.iter().map(|i| i.name.as_str()).collect();
            assert_eq!(names, ["web"], "{:#?}", preview.skipped);
        });
    }

    fn item<'a>(preview: &'a ImportPreview, name: &str) -> &'a ImportItem {
        preview
            .items
            .iter()
            .find(|item| item.name == name)
            .unwrap_or_else(|| panic!("no item {name}: {preview:#?}"))
    }

    fn data() -> AppData {
        crate::storage::load_data().unwrap()
    }

    fn stored(name: &str) -> crate::models::Connection {
        data()
            .connections
            .into_iter()
            .find(|c| c.name == name)
            .unwrap_or_else(|| panic!("no connection {name}"))
    }

    /// Everything a second preview offers again: nothing, once imported.
    fn assert_reimport_finds_everything(
        f: &Fixture,
        path: &str,
        source: ImportSource,
        passwords: bool,
    ) {
        let again = f.preview(path, source, passwords);
        assert!(again.items.is_empty(), "{:#?}", again.items);
        assert!(again
            .skipped
            .iter()
            .any(|s| s.category == ImportSkipCategory::AlreadyImported));
    }

    #[test]
    fn mobaxterm_sessions_become_connections_in_their_folders() {
        with_isolated_data_dir(|| {
            let f = Fixture::new();
            let path = f.copy("MobaXterm.ini");
            let preview = f.preview(&path, ImportSource::Mobaxterm, false);
            assert!(!preview.password_import);
            assert_eq!(item(&preview, "db; main").kind, "jump_shell");
            // It runs `uptime` at each login: read before it is ticked.
            assert!(!item(&preview, "db; main").preselected);
            // Shown, so it can be read.
            assert_eq!(
                item(&preview, "db; main").login_command.as_deref(),
                Some("uptime")
            );
            assert!(item(&preview, "db; main")
                .notes
                .iter()
                .any(|n| n == crate::ssh_config::import::LOGIN_COMMAND_NOTE));
            assert!(item(&preview, "web").preselected);
            assert!(item(&preview, "asks").credentials.is_empty());
            assert!(item(&preview, "web")
                .notes
                .iter()
                .any(|n| n.contains("X11")));
            f.apply_all(&preview, ImportSource::Mobaxterm, false)
                .unwrap();

            let web = stored("web");
            assert_eq!(web.folder.as_deref(), Some("Prod/EU"));
            assert_eq!((web.host.as_str(), web.port), ("web.example.com", 2222));
            let db = stored("db; main");
            assert_eq!(db.login_command.as_deref(), Some("uptime"));
            assert!(stored("asks").ask_login);
            assert_eq!(stored("asks").credential_id, None);
            assert_reimport_finds_everything(&f, &path, ImportSource::Mobaxterm, false);
        });
    }

    #[test]
    fn mremoteng_passwords_go_to_the_secrets_store_only_when_asked() {
        with_isolated_data_dir(|| {
            let f = Fixture::new();
            let path = f.copy("confCons.xml");
            let without = f.preview(&path, ImportSource::Mremoteng, false);
            assert!(without.password_import);
            let credential = &item(&without, "web").credentials[0];
            assert!(!credential.password);
            assert_eq!(credential.private_key_path, None);

            let with = f.preview(&path, ImportSource::Mremoteng, true);
            let credential = &item(&with, "web").credentials[0];
            assert!(credential.password);
            assert!(!serde_json::to_string(&with).unwrap().contains("hunter2"));
            // A key from the preview without passwords is not one of these.
            let stale = ImportApplyInput {
                path: Some(path.clone()),
                source: ImportSource::Mremoteng,
                import_passwords: true,
                keys: vec![item(&without, "web").key.clone()],
            };
            assert_eq!(apply_sync(&stale, &f.env).unwrap_err(), STALE_PREVIEW);

            let result = f.apply_all(&with, ImportSource::Mremoteng, true).unwrap();
            // Its own password is no credential the Credentials view lists.
            assert!(!result
                .credentials
                .iter()
                .any(|name| name.starts_with("inline-")));
            let web = stored("web");
            assert_eq!(web.folder.as_deref(), Some("Servers/Prod"));
            assert_eq!(web.tags, vec!["Production".to_string()]);
            let stored_credential = data()
                .credentials
                .into_iter()
                .find(|c| Some(&c.id) == web.credential_id.as_ref())
                .unwrap();
            assert!(stored_credential.is_private);
            assert_eq!(stored_credential.username, "deploy");
            assert!(
                matches!(&stored_credential.kind, CredentialKind::Password { password } if password.is_empty())
            );
            let secret =
                crate::storage::keychain::snapshot_for_credential(&stored_credential.id).unwrap();
            assert_eq!(secret.password.as_deref(), Some("hunter2"));
            let json = std::fs::read_to_string(crate::storage::get_data_path()).unwrap();
            assert!(!json.contains("hunter2"));
            assert!(stored("db").kind.gateway_credential_id().is_some());
            assert_reimport_finds_everything(&f, &path, ImportSource::Mremoteng, true);
        });
    }

    #[test]
    fn a_failed_save_takes_the_imported_passwords_back() {
        with_isolated_data_dir(|| {
            let f = Fixture::new();
            let path = f.copy("confCons.xml");
            let preview = f.preview(&path, ImportSource::Mremoteng, true);
            assert_eq!(crate::storage::keychain::secret_count(), 0);
            crate::storage::FAIL_SAVES.with(|fail| fail.set(true));
            let error = f
                .apply_all(&preview, ImportSource::Mremoteng, true)
                .unwrap_err();
            crate::storage::FAIL_SAVES.with(|fail| fail.set(false));
            assert!(error.contains("No space"), "{error}");
            assert_eq!(crate::storage::keychain::secret_count(), 0);
            assert!(data().credentials.is_empty());
        });
    }

    #[test]
    fn putty_sessions_bring_their_forwards() {
        with_isolated_data_dir(|| {
            let f = Fixture::new();
            let path = f.copy("putty.reg");
            let preview = f.preview(&path, ImportSource::Putty, false);
            let web = item(&preview, "My Server");
            assert!(web.notes.iter().any(|n| n.contains("PuTTY key")));
            assert_eq!(item(&preview, "My Server (-L 8080)").kind, "port_forward");
            assert_eq!(item(&preview, "My Server (-R 9000)").kind, "remote_forward");
            assert_eq!(
                item(&preview, "My Server (-D 1080)").kind,
                "dynamic_forward"
            );
            assert_eq!(item(&preview, "db").kind, "jump_shell");
            f.apply_all(&preview, ImportSource::Putty, false).unwrap();
            assert_reimport_finds_everything(&f, &path, ImportSource::Putty, false);
        });
    }

    #[test]
    fn winscp_and_tabby_files_round_trip() {
        with_isolated_data_dir(|| {
            let f = Fixture::new();
            for (name, source, expected) in [
                ("WinSCP.ini", ImportSource::Winscp, "web server"),
                ("tabby-config.yaml", ImportSource::Tabby, "web"),
            ] {
                let path = f.copy(name);
                let preview = f.preview(&path, source, false);
                item(&preview, expected);
                f.apply_all(&preview, source, false).unwrap();
                assert_reimport_finds_everything(&f, &path, source, false);
            }
            assert_eq!(stored("web server").folder.as_deref(), Some("Prod/EU"));
            assert_eq!(stored("web (-L 8080)").folder.as_deref(), Some("Prod/EU"));
        });
    }

    #[test]
    fn a_source_with_no_usual_place_asks_for_a_file() {
        with_isolated_data_dir(|| {
            let f = Fixture::new();
            let request = ImportRequest {
                source: ImportSource::Xshell,
                ..ImportRequest::default()
            };
            let error = preview_sync(&request, &f.env).unwrap_err();
            assert_eq!(error, "Choose the file or folder to read");
            assert_eq!(
                sources::default_path(ImportSource::SshConfig, &f.env.home).as_deref(),
                Some("~/.ssh/config")
            );
            f.home.write(".config/tabby/config.yaml", "profiles: []\n");
            assert_eq!(
                sources::default_path(ImportSource::Tabby, &f.env.home).as_deref(),
                Some("~/.config/tabby/config.yaml")
            );
        });
    }
}
