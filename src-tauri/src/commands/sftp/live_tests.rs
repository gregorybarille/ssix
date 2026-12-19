//! Against a real SSH server, so a plain `cargo test` skips them. Point them
//! at one the way `remote_script::live` is, one at a time:
//!
//! ```text
//! SSIX_LIVE_SSH=127.0.0.1:2201 SSIX_LIVE_USER=usera SSIX_LIVE_PASSWORD=passa \
//! SSIX_LIVE_PLATFORM=posix cargo test live_sftp -- --ignored --test-threads=1
//! ```
//!
//! CI's Linux job runs them with the script tests. They do nothing on its
//! Windows target, whose paths and permissions these checks do not cover.

use super::browse::{
    pass_over_a_timeout, sftp_chmod, sftp_connect_sync, sftp_delete, sftp_disconnect,
    sftp_folder_size, sftp_list, sftp_mkdir, sftp_new_file, sftp_rename, FolderSize, PaneTarget,
    TempDir,
};
use super::edit::{
    edit_close, edit_open, edit_open_over, edit_save, edit_status, open_sftp, EditSaveOutcome,
    BEFORE_COMMIT,
};
use super::transfer::{
    commit_upload, limit_tidying, sftp_cancel_transfer, stage_upload, start_transfer, Emit,
    OnConflict, RemoteTarget, Stop, TransferDirection, TransferEvent, TransferInput, AFTER_STAGED,
    LOGINS, MAX_ACTIVE,
};
use super::FileKind;
use crate::commands::ssh::{connect_session, find_connection};
use crate::models::{Connection, ConnectionKind, Credential, CredentialKind};
use crate::storage::test_support::with_isolated_data_dir;
use crate::storage::{data_dir, with_data_mut};
use std::fs;
use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{mpsc, Arc};
use std::thread;
use std::time::{Duration, Instant};
use tauri::async_runtime::block_on;

fn var(name: &str) -> String {
    std::env::var(name).unwrap_or_else(|_| panic!("{} is not set; see this module's doc", name))
}

/// Run `test` with a saved connection to the live server, or not at all on
/// a platform these tests do not cover.
pub(crate) fn with_connection(test: impl FnOnce(&str)) {
    if var("SSIX_LIVE_PLATFORM") != "posix" {
        return;
    }
    with_connection_at(&var("SSIX_LIVE_SSH"), test);
}

fn with_connection_at(addr: &str, test: impl FnOnce(&str)) {
    let (host, port) = addr.rsplit_once(':').expect("SSIX_LIVE_SSH is host:port");
    with_isolated_data_dir(|| {
        let cred = Credential::new(
            "live".to_string(),
            var("SSIX_LIVE_USER"),
            CredentialKind::Password {
                password: var("SSIX_LIVE_PASSWORD"),
            },
        );
        let conn = Connection::new(
            "live".to_string(),
            host.to_string(),
            port.parse().expect("SSIX_LIVE_SSH port"),
            Some(cred.id.clone()),
            ConnectionKind::Direct,
        );
        let id = conn.id.clone();
        with_data_mut(|data| {
            data.credentials.push(cred);
            data.connections.push(conn);
            Ok(())
        })
        .unwrap();
        test(&id);
    });
}

/// Run a command on the server, for what SFTP cannot set up itself.
pub(crate) fn sh(connection_id: &str, command: &str) -> String {
    let (data, conn) = find_connection(connection_id).unwrap();
    let ssh = connect_session(&data, &conn, "the live test").unwrap();
    let mut channel = ssh.session.channel_session().unwrap();
    channel.exec(command).unwrap();
    let mut output = String::new();
    channel.read_to_string(&mut output).unwrap();
    channel.wait_close().unwrap();
    assert_eq!(channel.exit_status().unwrap(), 0, "{}: {}", command, output);
    output
}

/// A fresh folder on the server, removed when the test ends.
pub(crate) struct RemoteDir {
    connection_id: String,
    pub(crate) path: String,
}

impl RemoteDir {
    pub(crate) fn new(connection_id: &str) -> Self {
        let path = format!("/tmp/ssix-live-{}", uuid::Uuid::new_v4().simple());
        sh(connection_id, &format!("mkdir {}", path));
        Self {
            connection_id: connection_id.to_string(),
            path,
        }
    }

    pub(crate) fn child(&self, name: &str) -> String {
        format!("{}/{}", self.path, name)
    }
}

impl Drop for RemoteDir {
    fn drop(&mut self) {
        sh(&self.connection_id, &format!("rm -rf {}", self.path));
    }
}

/// Run a transfer to its end and return its last event.
fn transfer(input: TransferInput) -> TransferEvent {
    transfer_with(input, |_, _| {})
}

/// As `transfer`, calling `on_progress` with the bytes copied so far.
fn transfer_with(
    input: TransferInput,
    on_progress: impl Fn(&str, u64) + Send + Sync + 'static,
) -> TransferEvent {
    transfer_from(None, input, on_progress)
}

/// As `transfer_with`, asked from the pane `pane`.
fn transfer_from(
    pane: Option<&str>,
    input: TransferInput,
    on_progress: impl Fn(&str, u64) + Send + Sync + 'static,
) -> TransferEvent {
    let (sender, events) = mpsc::channel();
    let emit: Emit = Arc::new(move |event| {
        if let TransferEvent::Progress { id, bytes_done, .. } = &event {
            on_progress(id, *bytes_done);
        } else {
            let _ = sender.send(event);
        }
    });
    start_transfer(input, pane.map(str::to_string), emit).expect("the transfer should start");
    events
        .recv_timeout(Duration::from_secs(120))
        .expect("the transfer should end")
}

/// Run a transfer and cancel it as soon as bytes have moved.
fn cancel_at_first_bytes(input: TransferInput) -> TransferEvent {
    let cancelled = AtomicBool::new(false);
    transfer_with(input, move |transfer_id, bytes| {
        if bytes > 0 && !cancelled.swap(true, Ordering::SeqCst) {
            sftp_cancel_transfer(transfer_id.to_string());
        }
    })
}

fn upload(
    connection_id: &str,
    source: &Path,
    target_dir: &str,
    on_conflict: OnConflict,
) -> TransferEvent {
    transfer(TransferInput {
        connection_id: connection_id.to_string(),
        direction: TransferDirection::Upload,
        source: source.to_str().unwrap().to_string(),
        target_dir: target_dir.to_string(),
        on_conflict,
    })
}

fn download(
    connection_id: &str,
    source: &str,
    target_dir: &Path,
    on_conflict: OnConflict,
) -> TransferEvent {
    transfer(TransferInput {
        connection_id: connection_id.to_string(),
        direction: TransferDirection::Download,
        source: source.to_string(),
        target_dir: target_dir.to_str().unwrap().to_string(),
        on_conflict,
    })
}

fn assert_done(event: TransferEvent) -> (u64, u64, u64) {
    match event {
        TransferEvent::Done {
            bytes,
            files,
            skipped,
            kept: 0,
            ..
        } => (bytes, files, skipped),
        other => panic!("expected the transfer to finish, got {:?}", other),
    }
}

/// Files copied, entries skipped and files kept as they were, of a finished transfer.
fn assert_kept(event: TransferEvent) -> (u64, u64, u64) {
    match event {
        TransferEvent::Done {
            files,
            skipped,
            kept,
            ..
        } => (files, skipped, kept),
        other => panic!("expected the transfer to finish, got {:?}", other),
    }
}

fn remote(session_id: &str) -> PaneTarget {
    PaneTarget::Remote {
        session_id: session_id.to_string(),
    }
}

/// Names in a remote folder, hidden ones included: temporary files show here.
fn remote_names(connection_id: &str, dir: &str) -> Vec<String> {
    let session = sftp_connect_sync(connection_id).unwrap();
    let listing = block_on(sftp_list(remote(&session.session_id), dir.to_string())).unwrap();
    sftp_disconnect(session.session_id);
    listing.entries.into_iter().map(|e| e.name).collect()
}

#[test]
#[ignore]
fn live_sftp_browses_and_changes_files() {
    with_connection(|id| {
        let dir = RemoteDir::new(id);
        let session = sftp_connect_sync(id).unwrap();
        let sid = || remote(&session.session_id);
        assert!(session.label.contains('@'), "{}", session.label);

        let made = block_on(sftp_mkdir(sid(), dir.path.clone(), "sub".to_string())).unwrap();
        assert_eq!(made, dir.child("sub"));
        let err = block_on(sftp_mkdir(sid(), dir.path.clone(), "sub".to_string())).unwrap_err();
        assert!(err.message.contains("already exists"), "{}", err);
        let err = block_on(sftp_mkdir(sid(), dir.path.clone(), "../up".to_string())).unwrap_err();
        assert!(err.message.contains("cannot contain"), "{}", err);

        sh(id, &format!("printf hello > {}", dir.child("a.txt")));
        sh(id, &format!("ln -s sub {}", dir.child("link")));

        let listing = block_on(sftp_list(sid(), dir.path.clone())).unwrap();
        let find = |name: &str| listing.entries.iter().find(|e| e.name == name).unwrap();
        assert_eq!(listing.path, dir.path);
        assert_eq!(listing.parent.as_deref(), Some("/tmp"));
        assert_eq!(find("sub").kind, FileKind::Dir);
        assert_eq!(find("a.txt").kind, FileKind::File);
        assert_eq!(find("a.txt").size, Some(5));
        assert_eq!(find("link").kind, FileKind::Symlink);
        assert_eq!(find("link").target_is_dir, Some(true));

        let renamed =
            block_on(sftp_rename(sid(), dir.child("a.txt"), "b.txt".to_string())).unwrap();
        assert_eq!(renamed, dir.child("b.txt"));
        let err = block_on(sftp_rename(sid(), dir.child("b.txt"), "sub".to_string())).unwrap_err();
        assert!(err.message.contains("already exists"), "{}", err);
        // A change of case onto another file, which a server that keeps case lists: refused.
        sh(id, &format!("printf other > {}", dir.child("B.txt")));
        let err =
            block_on(sftp_rename(sid(), dir.child("b.txt"), "B.txt".to_string())).unwrap_err();
        assert!(err.message.contains("already exists"), "{}", err);
        sh(id, &format!("rm {}", dir.child("B.txt")));
        // With nothing there, a change of case renames.
        let renamed =
            block_on(sftp_rename(sid(), dir.child("b.txt"), "B.txt".to_string())).unwrap();
        block_on(sftp_rename(sid(), renamed, "b.txt".to_string())).unwrap();

        block_on(sftp_chmod(sid(), dir.child("b.txt"), 0o640)).unwrap();
        let listing = block_on(sftp_list(sid(), dir.path.clone())).unwrap();
        let file = listing.entries.iter().find(|e| e.name == "b.txt").unwrap();
        assert_eq!(file.mode, Some(0o640));
        let err = block_on(sftp_chmod(sid(), dir.child("link"), 0o600)).unwrap_err();
        assert!(err.message.contains("symbolic link"), "{}", err);
        let err = block_on(sftp_chmod(sid(), dir.child("b.txt"), 0o10000)).unwrap_err();
        assert!(err.message.contains("not a valid file mode"), "{}", err);

        // The link to "sub" is not followed; "sub" holds a file of its own.
        sh(id, &format!("printf abc > {}", dir.child("sub/c.txt")));
        let size = block_on(sftp_folder_size(sid(), dir.path.clone())).unwrap();
        assert_eq!(
            size,
            FolderSize {
                bytes: 8,
                files: 2,
                unreadable: 0
            }
        );
        let err = block_on(sftp_folder_size(sid(), dir.child("missing"))).unwrap_err();
        assert!(
            err.code != crate::error::ErrorCode::SftpSessionLost,
            "{}",
            err
        );

        let err = block_on(sftp_list(sid(), dir.child("missing"))).unwrap_err();
        assert!(err.message.contains("Could not open"), "{}", err);
        assert!(
            err.code != crate::error::ErrorCode::SftpSessionLost,
            "{}",
            err
        );
        // A failed call leaves the session usable.
        assert!(block_on(sftp_list(sid(), dir.path.clone())).is_ok());

        sftp_disconnect(session.session_id.clone());
        let err = block_on(sftp_list(sid(), dir.path.clone())).unwrap_err();
        assert!(
            err.code == crate::error::ErrorCode::SftpSessionLost,
            "{}",
            err
        );
    });
}

/// After a link lookup's timeout was passed over, the pane opens a new SFTP
/// channel on the same login and drops the old one. Both must leave the pane working.
#[test]
#[ignore]
fn live_sftp_goes_on_with_a_new_channel_after_a_passed_over_timeout() {
    with_connection(|id| {
        let dir = RemoteDir::new(id);
        let session = sftp_connect_sync(id).unwrap();
        let sid = || remote(&session.session_id);
        block_on(sftp_mkdir(sid(), dir.path.clone(), "before".to_string())).unwrap();

        for round in 0..2 {
            pass_over_a_timeout(&session.session_id);
            let name = format!("after{round}");
            block_on(sftp_mkdir(sid(), dir.path.clone(), name.clone())).unwrap();
            let listing = block_on(sftp_list(sid(), dir.path.clone())).unwrap();
            let names: Vec<_> = listing.entries.iter().map(|e| e.name.as_str()).collect();
            assert!(
                names.contains(&"before") && names.contains(&name.as_str()),
                "{names:?}"
            );
        }
        sftp_disconnect(session.session_id);
    });
}

#[test]
#[ignore]
fn live_sftp_delete_removes_links_and_keeps_what_they_point_to() {
    with_connection(|id| {
        let dir = RemoteDir::new(id);
        sh(
            id,
            &format!(
                "mkdir -p {keep} {victim}/deep && printf stay > {keep}/sentinel && \
                 printf gone > {victim}/deep/file && ln -s {keep} {victim}/link && \
                 ln -s {keep}/sentinel {victim}/deep/file-link && ln -s {keep} {direct}",
                keep = dir.child("keep"),
                victim = dir.child("victim"),
                direct = dir.child("direct"),
            ),
        );
        let session = sftp_connect_sync(id).unwrap();
        let sid = || remote(&session.session_id);

        block_on(sftp_delete(sid(), dir.child("victim"))).unwrap();
        block_on(sftp_delete(sid(), dir.child("direct"))).unwrap();
        assert_eq!(remote_names(id, &dir.path), ["keep"]);
        let sentinel = sh(id, &format!("cat {}/sentinel", dir.child("keep")));
        assert_eq!(sentinel, "stay", "a symlink's target must survive");

        for refused in ["/", "/tmp/../etc", "relative"] {
            assert!(
                block_on(sftp_delete(sid(), refused.to_string())).is_err(),
                "{}",
                refused
            );
        }
        let home = sh(id, "pwd").trim_end().to_string();
        let above = super::remote_parent(&home).unwrap();
        let name = super::remote_name(&home).unwrap();
        let sentinel = format!("{}/.ssix-live-{}", home, uuid::Uuid::new_v4().simple());
        sh(id, &format!("touch {}", sentinel));
        // The same folders reached through a link, as a listing could.
        sh(id, &format!("ln -s {} {}", above, dir.child("alias")));
        for refused in [
            home.clone(),
            above.clone(),
            format!("{}/{}", dir.child("alias"), name),
        ] {
            let err = block_on(sftp_delete(sid(), refused.clone())).unwrap_err();
            assert!(err.message.contains("login folder"), "{}: {}", refused, err);
        }
        sh(id, &format!("test -e {sentinel} && rm {sentinel}"));
        sftp_disconnect(session.session_id);
    });
}

#[test]
#[ignore]
fn live_sftp_round_trips_a_file_and_asks_before_replacing() {
    with_connection(|id| {
        let dir = RemoteDir::new(id);
        let local = TempDir::new("live-file");
        let payload: Vec<u8> = (0..1_000_000u32).flat_map(|i| i.to_le_bytes()).collect();
        let source = local.0.join("data.bin");
        fs::write(&source, &payload).unwrap();

        let (bytes, files, _) = assert_done(upload(id, &source, &dir.path, OnConflict::Ask));
        assert_eq!(bytes, payload.len() as u64);
        assert_eq!(files, 1);
        assert_eq!(
            remote_names(id, &dir.path),
            ["data.bin"],
            "no temporary left"
        );

        // A second upload stops at the existing file and writes nothing.
        fs::write(&source, b"replacement").unwrap();
        match upload(id, &source, &dir.path, OnConflict::Ask) {
            TransferEvent::Conflict {
                target,
                target_is_dir,
                ..
            } => {
                assert_eq!(target, dir.child("data.bin"));
                assert!(!target_is_dir);
            }
            other => panic!("expected a conflict, got {:?}", other),
        }
        sh(id, &format!("chmod 640 {}", dir.child("data.bin")));

        let down = TempDir::new("live-down");
        assert_done(download(
            id,
            &dir.child("data.bin"),
            &down.0,
            OnConflict::Ask,
        ));
        assert_eq!(fs::read(down.0.join("data.bin")).unwrap(), payload);

        // Asked and answered: the file is replaced, and keeps its mode.
        assert_done(upload(id, &source, &dir.path, OnConflict::Replace));
        assert_eq!(
            remote_names(id, &dir.path),
            ["data.bin"],
            "no old copy left"
        );
        assert_eq!(
            sh(id, &format!("cat {}", dir.child("data.bin"))),
            "replacement"
        );
        let mode = sh(id, &format!("stat -c %a {}", dir.child("data.bin")));
        assert_eq!(mode.trim(), "640");

        // The local side asks too, then replaces.
        assert!(matches!(
            download(id, &dir.child("data.bin"), &down.0, OnConflict::Ask),
            TransferEvent::Conflict { .. }
        ));
        assert_eq!(fs::read(down.0.join("data.bin")).unwrap(), payload);
        assert_done(download(
            id,
            &dir.child("data.bin"),
            &down.0,
            OnConflict::Replace,
        ));
        assert_eq!(fs::read(down.0.join("data.bin")).unwrap(), b"replacement");
    });
}

#[test]
#[ignore]
fn live_sftp_keeps_modification_times_both_ways() {
    with_connection(|id| {
        let dir = RemoteDir::new(id);
        let local = TempDir::new("live-mtime");
        let source = local.0.join("old.txt");
        fs::write(&source, b"from 2001").unwrap();
        let when = std::time::UNIX_EPOCH + Duration::from_secs(1_000_000_000);
        fs::File::options()
            .write(true)
            .open(&source)
            .unwrap()
            .set_modified(when)
            .unwrap();

        assert_done(upload(id, &source, &dir.path, OnConflict::Ask));
        let remote_mtime = sh(id, &format!("stat -c %Y {}", dir.child("old.txt")));
        assert_eq!(remote_mtime.trim(), "1000000000");
        // Replacing keeps the new source's time too.
        assert_done(upload(id, &source, &dir.path, OnConflict::Replace));
        let remote_mtime = sh(id, &format!("stat -c %Y {}", dir.child("old.txt")));
        assert_eq!(remote_mtime.trim(), "1000000000");

        sh(
            id,
            &format!("touch -d @1100000000 {}", dir.child("old.txt")),
        );
        let down = TempDir::new("live-mtime-down");
        assert_done(download(
            id,
            &dir.child("old.txt"),
            &down.0,
            OnConflict::Ask,
        ));
        let got = fs::metadata(down.0.join("old.txt"))
            .unwrap()
            .modified()
            .unwrap();
        assert_eq!(
            got,
            std::time::UNIX_EPOCH + Duration::from_secs(1_100_000_000)
        );
    });
}

#[test]
#[ignore]
fn live_sftp_writes_through_a_symlink_instead_of_replacing_it() {
    with_connection(|id| {
        let dir = RemoteDir::new(id);
        sh(
            id,
            &format!(
                "printf old > {real} && ln -s real.txt {link}",
                real = dir.child("real.txt"),
                link = dir.child("link.txt"),
            ),
        );
        let local = TempDir::new("live-link");
        let source = local.0.join("link.txt");
        fs::write(&source, b"new").unwrap();
        assert_done(upload(id, &source, &dir.path, OnConflict::Replace));
        assert_eq!(sh(id, &format!("cat {}", dir.child("real.txt"))), "new");
        let kind = sh(id, &format!("stat -c %F {}", dir.child("link.txt")));
        assert!(kind.contains("symbolic link"), "{}", kind);
    });
}

/// Folders are synced once at the end rather than after each file.
#[test]
#[ignore]
fn live_sftp_a_folder_download_ends_with_every_file() {
    with_connection(|id| {
        let dir = RemoteDir::new(id);
        let tree = dir.child("many");
        sh(
            id,
            &format!(
                "for d in a a/b c; do mkdir -p {tree}/$d; \
                 for f in 1 2 3 4 5; do echo $d$f > {tree}/$d/$f; done; done"
            ),
        );
        let down = TempDir::new("live-many-down");
        let (_, files, _) = assert_done(download(id, &tree, &down.0, OnConflict::Ask));
        assert_eq!(files, 15);
        for d in ["a", "a/b", "c"] {
            for f in 1..=5 {
                let path = down.0.join("many").join(d).join(f.to_string());
                assert_eq!(fs::read_to_string(&path).unwrap(), format!("{d}{f}\n"));
            }
        }
    });
}

/// On a disk that folds case, a file and a folder whose names differ only by
/// case are one name: the second is left out with a note, and the rest of the
/// download goes on. Elsewhere both arrive.
#[test]
#[ignore]
fn live_sftp_a_download_skips_a_file_and_a_folder_that_differ_only_by_case() {
    with_connection(|id| {
        let dir = RemoteDir::new(id);
        let tree = dir.child("tree");
        sh(
            id,
            &format!(
                "mkdir -p {tree}/Foo && echo x > {tree}/Foo/x && echo f > {tree}/foo \
                 && mkdir {tree}/bar && echo y > {tree}/bar/y && echo B > {tree}/Bar \
                 && echo k > {tree}/kept"
            ),
        );
        let down = TempDir::new("live-case-twin");
        let probe = down.0.join("probe");
        fs::write(&probe, "").unwrap();
        let folds_case = down.0.join("PROBE").exists();
        let event = download(id, &tree, &down.0, OnConflict::Ask);
        let TransferEvent::Done { skipped, notes, .. } = &event else {
            panic!("expected the download to finish, got {event:?}");
        };
        let local = down.0.join("tree");
        assert_eq!(fs::read_to_string(local.join("kept")).unwrap(), "k\n");
        if folds_case {
            assert_eq!(*skipped, 2, "{notes:?}");
            assert_eq!(notes.len(), 2, "{notes:?}");
            assert!(
                notes.iter().all(|n| n.contains("only by case here")),
                "{notes:?}"
            );
        } else {
            assert_eq!(*skipped, 0, "{notes:?}");
            assert_eq!(fs::read_to_string(local.join("Foo/x")).unwrap(), "x\n");
            assert_eq!(fs::read_to_string(local.join("foo")).unwrap(), "f\n");
        }
    });
}

/// Names a Mac takes for one are two files on this server: an upload brings
/// both, over the ones already there too. Needs a disk here that holds both.
#[test]
#[ignore]
fn live_sftp_an_upload_keeps_names_apart_that_differ_by_case_or_accents() {
    with_connection(|id| {
        let up = TempDir::new("live-upload-twins");
        let tree = up.0.join("tree");
        fs::create_dir(&tree).unwrap();
        let names = ["README", "readme", "caf\u{e9}", "cafe\u{301}"];
        let dir = RemoteDir::new(id);
        for round in ["first", "again"] {
            for name in names {
                fs::write(
                    tree.join(name),
                    format!("{round} {}", name.escape_unicode()),
                )
                .unwrap();
            }
            if fs::read_dir(&tree).unwrap().count() < names.len() {
                return;
            }
            let (_, files, skipped) =
                assert_done(upload(id, &tree, &dir.path, OnConflict::Replace));
            assert_eq!((files, skipped), (4, 0), "{round}");
            let down = TempDir::new("live-upload-twins-back");
            assert_done(download(id, &dir.child("tree"), &down.0, OnConflict::Ask));
            for name in names {
                assert_eq!(
                    fs::read_to_string(down.0.join("tree").join(name)).unwrap(),
                    format!("{round} {}", name.escape_unicode())
                );
            }
        }
    });
}

/// A file kept as unchanged is not replaced by its twin by case.
#[test]
#[ignore]
fn live_sftp_replace_changed_keeps_a_file_from_its_case_twin() {
    with_connection(|id| {
        let dir = RemoteDir::new(id);
        let tree = dir.child("tree");
        sh(
            id,
            &format!("mkdir {tree} && echo longer > {tree}/README && echo x > {tree}/readme"),
        );
        let down = TempDir::new("live-changed-twin");
        fs::write(down.0.join("probe"), "").unwrap();
        if !down.0.join("PROBE").exists() {
            return;
        }
        assert_done(download(id, &tree, &down.0, OnConflict::Ask));
        let first = fs::read_to_string(down.0.join("tree/readme")).unwrap();
        let again = assert_kept(download(id, &tree, &down.0, OnConflict::ReplaceChanged));
        assert_eq!(again, (0, 1, 1));
        let after = fs::read_to_string(down.0.join("tree/readme")).unwrap();
        assert_eq!(after, first);
    });
}

#[test]
#[ignore]
fn live_sftp_round_trips_a_folder_without_following_links() {
    with_connection(|id| {
        let dir = RemoteDir::new(id);
        let local = TempDir::new("live-tree");
        let tree = local.0.join("tree");
        fs::create_dir_all(tree.join("sub/deep")).unwrap();
        fs::write(tree.join("top.txt"), "top").unwrap();
        fs::write(tree.join("sub/deep/low.txt"), "low").unwrap();
        fs::write(local.0.join("outside.txt"), "secret").unwrap();
        #[cfg(unix)]
        std::os::unix::fs::symlink(local.0.join("outside.txt"), tree.join("escape")).unwrap();

        let (bytes, files, skipped) = assert_done(upload(id, &tree, &dir.path, OnConflict::Ask));
        assert_eq!((bytes, files), (6, 2));
        assert_eq!(skipped, 1, "the symlink");
        assert_eq!(
            sh(id, &format!("cat {}/sub/deep/low.txt", dir.child("tree"))),
            "low"
        );
        assert!(matches!(
            upload(id, &tree, &dir.path, OnConflict::Ask),
            TransferEvent::Conflict {
                target_is_dir: true,
                ..
            }
        ));

        sh(
            id,
            &format!("ln -s /etc/passwd {}/passwd-link", dir.child("tree")),
        );
        let down = TempDir::new("live-tree-down");
        let (_, files, skipped) =
            assert_done(download(id, &dir.child("tree"), &down.0, OnConflict::Ask));
        assert_eq!((files, skipped), (2, 1));
        let got = down.0.join("tree");
        assert_eq!(fs::read_to_string(got.join("top.txt")).unwrap(), "top");
        assert_eq!(
            fs::read_to_string(got.join("sub/deep/low.txt")).unwrap(),
            "low"
        );
        assert!(!got.join("passwd-link").exists());
    });
}

#[cfg(unix)]
#[test]
#[ignore]
fn live_sftp_carries_folder_modes_both_ways() {
    use std::os::unix::fs::PermissionsExt;
    with_connection(|id| {
        let dir = RemoteDir::new(id);
        let local = TempDir::new("live-modes");
        let tree = local.0.join("tree");
        fs::create_dir_all(tree.join("private")).unwrap();
        fs::create_dir(tree.join("sealed")).unwrap();
        fs::write(tree.join("private/f.txt"), "x").unwrap();
        fs::write(tree.join("sealed/f.txt"), "y").unwrap();
        let set_mode = |path: &Path, mode: u32| {
            fs::set_permissions(path, fs::Permissions::from_mode(mode)).unwrap()
        };
        let local_mode = |path: &Path| fs::metadata(path).unwrap().permissions().mode() & 0o777;
        set_mode(&tree, 0o750);
        set_mode(&tree.join("private"), 0o700);
        set_mode(&tree.join("sealed"), 0o500);

        assert_done(upload(id, &tree, &dir.path, OnConflict::Ask));
        let up = dir.child("tree");
        let remote_mode = |path: &str| {
            sh(id, &format!("stat -c %a {}", path))
                .trim_end()
                .to_string()
        };
        assert_eq!(remote_mode(&up), "750");
        assert_eq!(remote_mode(&format!("{}/private", up)), "700");
        assert_eq!(remote_mode(&format!("{}/sealed", up)), "500");
        assert_eq!(sh(id, &format!("cat {}/sealed/f.txt", up)), "y");

        let down = TempDir::new("live-modes-down");
        assert_done(download(id, &up, &down.0, OnConflict::Ask));
        let got = down.0.join("tree");
        assert_eq!(local_mode(&got), 0o750);
        assert_eq!(local_mode(&got.join("private")), 0o700);
        assert_eq!(local_mode(&got.join("sealed")), 0o500);
        assert_eq!(fs::read_to_string(got.join("sealed/f.txt")).unwrap(), "y");

        // Into folders that exist, each keeps its own mode.
        sh(id, &format!("chmod -R u+w {up} && chmod 755 {up}/private"));
        set_mode(&got.join("sealed"), 0o700);
        set_mode(&got.join("private"), 0o755);
        assert_done(upload(id, &tree, &dir.path, OnConflict::Replace));
        assert_eq!(remote_mode(&format!("{}/private", up)), "755");
        assert_done(download(id, &up, &down.0, OnConflict::Replace));
        assert_eq!(local_mode(&got.join("private")), 0o755);

        // Both temporary folders can be removed again.
        sh(id, &format!("chmod -R u+w {}", up));
        set_mode(&tree.join("sealed"), 0o700);
    });
}

/// Many transfers queued at once log in no more often than there are workers,
/// including when some of them stop to ask about a file that exists.
#[test]
#[ignore]
fn live_sftp_queued_transfers_share_their_logins() {
    with_connection(|id| {
        let dir = RemoteDir::new(id);
        let local = TempDir::new("live-queue");
        let count = 24;
        let (sender, ends) = mpsc::channel();
        let emit: Emit = Arc::new(move |event| {
            if !matches!(event, TransferEvent::Progress { .. }) {
                let _ = sender.send(event);
            }
        });
        let upload_all_expecting = |wanted: fn(&TransferEvent) -> bool| {
            let logins = LOGINS.load(Ordering::SeqCst);
            for i in 0..count {
                let source = local.0.join(format!("f{}.txt", i));
                fs::write(&source, format!("file {}", i)).unwrap();
                let input = TransferInput {
                    connection_id: id.to_string(),
                    direction: TransferDirection::Upload,
                    source: source.to_str().unwrap().to_string(),
                    target_dir: dir.path.clone(),
                    on_conflict: OnConflict::Ask,
                };
                start_transfer(input, None, emit.clone()).unwrap();
            }
            for _ in 0..count {
                let end = ends.recv_timeout(Duration::from_secs(60)).unwrap();
                assert!(wanted(&end), "{:?}", end);
            }
            let used = LOGINS.load(Ordering::SeqCst) - logins;
            assert!(used <= MAX_ACTIVE, "{} logins for {} files", used, count);
        };

        upload_all_expecting(|end| matches!(end, TransferEvent::Done { .. }));
        assert_eq!(remote_names(id, &dir.path).len(), count);
        assert_eq!(sh(id, &format!("cat {}", dir.child("f7.txt"))), "file 7");

        upload_all_expecting(|end| matches!(end, TransferEvent::Conflict { .. }));
    });
}

/// libssh2 sessions are not safe to share between threads. Here each worker
/// and the browsing pane have a session of their own, so running them all at
/// once must not disturb any of them.
#[test]
#[ignore]
fn live_sftp_transfers_and_browsing_at_once_keep_every_byte() {
    with_connection(|id| {
        let dir = RemoteDir::new(id);
        let up = TempDir::new("live-together-up");
        let down = TempDir::new("live-together-down");
        // Different lengths and bytes, so a mix-up cannot pass.
        let files: Vec<(String, Vec<u8>)> = (0..6usize)
            .map(|i| {
                let name = format!("f{}.bin", i);
                let content: Vec<u8> = (0..4 * 1024 * 1024 + i * 4099)
                    .map(|b| (b % 251) as u8 ^ i as u8)
                    .collect();
                fs::write(up.0.join(&name), &content).unwrap();
                (name, content)
            })
            .collect();

        let session = sftp_connect_sync(id).unwrap();
        let session_id = session.session_id.clone();
        let stop = Arc::new(AtomicBool::new(false));
        let browsing = {
            let (session_id, path, stop) = (session_id.clone(), dir.path.clone(), stop.clone());
            thread::spawn(move || {
                let mut listings = 0;
                while !stop.load(Ordering::SeqCst) {
                    block_on(sftp_list(remote(&session_id), path.clone()))
                        .expect("listing while transfers run");
                    listings += 1;
                }
                listings
            })
        };

        let uploads: Vec<_> = files
            .iter()
            .map(|(name, _)| {
                let (id, source, target) = (id.to_string(), up.0.join(name), dir.path.clone());
                thread::spawn(move || upload(&id, &source, &target, OnConflict::Ask))
            })
            .collect();
        for running in uploads {
            assert_done(running.join().unwrap());
        }
        let downloads: Vec<_> = files
            .iter()
            .map(|(name, _)| {
                let (id, source, target) = (id.to_string(), dir.child(name), down.0.clone());
                thread::spawn(move || download(&id, &source, &target, OnConflict::Ask))
            })
            .collect();
        for running in downloads {
            assert_done(running.join().unwrap());
        }

        stop.store(true, Ordering::SeqCst);
        assert!(browsing.join().unwrap() > 0, "the pane never listed");
        // The session that browsed through all of it still answers.
        let names = block_on(sftp_list(remote(&session_id), dir.path.clone()))
            .unwrap()
            .entries
            .len();
        assert_eq!(names, files.len());
        sftp_disconnect(session_id);
        for (name, content) in &files {
            assert!(
                fs::read(down.0.join(name)).unwrap() == *content,
                "{} changed on the way",
                name
            );
        }
    });
}

#[test]
#[ignore]
fn live_sftp_cancelled_transfers_leave_no_partial_file() {
    with_connection(|id| {
        let dir = RemoteDir::new(id);
        let local = TempDir::new("live-cancel");
        let big = local.0.join("big.bin");
        // Sparse, so the source takes no disk here.
        let file = fs::File::create(&big).unwrap();
        file.set_len(1024 * 1024 * 1024).unwrap();
        drop(file);

        // Cancelled from its own progress report, so it is mid-copy.
        let last = cancel_at_first_bytes(TransferInput {
            connection_id: id.to_string(),
            direction: TransferDirection::Upload,
            source: big.to_str().unwrap().to_string(),
            target_dir: dir.path.clone(),
            on_conflict: OnConflict::Ask,
        });
        assert!(
            matches!(last, TransferEvent::Cancelled { .. }),
            "{:?}",
            last
        );
        assert!(
            remote_names(id, &dir.path).is_empty(),
            "the upload must leave nothing behind"
        );

        sh(
            id,
            &format!(
                "dd if=/dev/zero of={} bs=1M count=0 seek=1024 2>/dev/null",
                dir.child("big.remote")
            ),
        );
        let down = TempDir::new("live-cancel-down");
        fs::write(down.0.join("big.remote"), "previous").unwrap();
        let last = cancel_at_first_bytes(TransferInput {
            connection_id: id.to_string(),
            direction: TransferDirection::Download,
            source: dir.child("big.remote"),
            target_dir: down.0.to_str().unwrap().to_string(),
            on_conflict: OnConflict::Replace,
        });
        assert!(
            matches!(last, TransferEvent::Cancelled { .. }),
            "{:?}",
            last
        );
        let names: Vec<_> = fs::read_dir(&down.0)
            .unwrap()
            .map(|e| e.unwrap().file_name())
            .collect();
        assert_eq!(names, ["big.remote"], "no partial file beside the target");
        assert_eq!(
            fs::read_to_string(down.0.join("big.remote")).unwrap(),
            "previous",
            "the old file must survive"
        );
    });
}

#[test]
#[ignore]
fn live_sftp_edit_detects_a_change_on_the_server_and_asks() {
    with_connection(|id| {
        let dir = RemoteDir::new(id);
        let path = dir.child("conf.txt");
        sh(id, &format!("printf one > {} && chmod 640 {}", path, path));

        let edit = edit_open(id, &path).unwrap();
        assert_eq!(edit.name, "conf.txt");
        assert_eq!(edit.size, 3);
        let copy = Path::new(&edit.temp_path).to_path_buf();
        assert!(copy.starts_with(data_dir()), "{}", copy.display());
        assert_eq!(fs::read_to_string(&copy).unwrap(), "one");
        assert!(!edit_status(&edit.edit_id).unwrap().modified);

        // An ordinary save.
        fs::write(&copy, "two!").unwrap();
        assert!(edit_status(&edit.edit_id).unwrap().modified);
        assert_eq!(
            edit_save(&edit.edit_id, false, None).unwrap(),
            EditSaveOutcome::Saved { size: 4 }
        );
        assert_eq!(sh(id, &format!("cat {}", path)), "two!");
        assert_eq!(sh(id, &format!("stat -c %a {}", path)).trim(), "640");
        assert!(!edit_status(&edit.edit_id).unwrap().modified);
        assert_eq!(remote_names(id, &dir.path), ["conf.txt"]);

        // Someone else changes it: the save stops, whatever the copy says.
        sh(id, &format!("printf server-side > {}", path));
        fs::write(&copy, "three").unwrap();
        match edit_save(&edit.edit_id, false, None).unwrap() {
            EditSaveOutcome::RemoteChanged { deleted, size, .. } => {
                assert!(!deleted);
                assert_eq!(size, Some(11));
            }
            other => panic!("expected a detected change, got {:?}", other),
        }
        assert_eq!(sh(id, &format!("cat {}", path)), "server-side");
        assert_eq!(remote_names(id, &dir.path), ["conf.txt"], "nothing staged");

        // The user said overwrite.
        assert_eq!(
            edit_save(&edit.edit_id, true, None).unwrap(),
            EditSaveOutcome::Saved { size: 5 }
        );
        assert_eq!(sh(id, &format!("cat {}", path)), "three");
        // And what was just saved is what the next save compares with.
        assert!(matches!(
            edit_save(&edit.edit_id, false, None).unwrap(),
            EditSaveOutcome::Saved { .. }
        ));

        // A change the size and time do not show: same length, time put back.
        let stamp = sh(id, &format!("stat -c %Y {}", path));
        sh(
            id,
            &format!(
                "printf THREE > {path} && touch -d @{stamp} {path}",
                path = path,
                stamp = stamp.trim()
            ),
        );
        assert!(matches!(
            edit_save(&edit.edit_id, false, None).unwrap(),
            EditSaveOutcome::RemoteChanged { deleted: false, .. }
        ));

        // Deleted on the server: also asks, and saving brings it back.
        sh(id, &format!("rm {}", path));
        assert_eq!(
            edit_save(&edit.edit_id, false, None).unwrap(),
            EditSaveOutcome::RemoteChanged {
                deleted: true,
                size: None,
                modified: None,
            }
        );
        assert!(matches!(
            edit_save(&edit.edit_id, true, None).unwrap(),
            EditSaveOutcome::Saved { .. }
        ));
        assert_eq!(sh(id, &format!("cat {}", path)), "three");
        assert_eq!(sh(id, &format!("stat -c %a {}", path)).trim(), "640");

        let folder = copy.parent().unwrap().to_path_buf();
        assert!(folder.exists());
        edit_close(&edit.edit_id).unwrap();
        assert!(!folder.exists(), "closing removes the copy");
    });
}

#[test]
#[ignore]
fn live_sftp_an_edit_opens_over_the_pane_session_without_a_login() {
    with_connection(|id| {
        let dir = RemoteDir::new(id);
        let path = dir.child("conf.txt");
        sh(id, &format!("printf one > {}", path));
        let session = sftp_connect_sync(id).unwrap();
        let set_port = |port: u16| {
            with_data_mut(|data| {
                data.connections[0].port = port;
                Ok(())
            })
            .unwrap()
        };
        let port = find_connection(id).unwrap().1.port;

        // No login can succeed now: only the session already open reaches the file.
        set_port(1);
        assert!(edit_open(id, &path).is_err());
        let edit = edit_open_over(&session.session_id, id, &path)
            .expect("the pane's session")
            .unwrap();
        assert_eq!(fs::read_to_string(&edit.temp_path).unwrap(), "one");
        edit_close(&edit.edit_id).unwrap();

        // A refusal is the answer, not a reason to log in, and the pane goes on after it.
        let err = edit_open_over(&session.session_id, id, &dir.path)
            .expect("the pane's session")
            .unwrap_err();
        assert!(err.contains("is not a file"), "{}", err);
        let listing = block_on(sftp_list(remote(&session.session_id), dir.path.clone())).unwrap();
        assert_eq!(listing.entries.len(), 1);

        // Another connection's session, or one that is gone: the caller logs in.
        assert!(edit_open_over(&session.session_id, "another", &path).is_none());
        sftp_disconnect(session.session_id.clone());
        assert!(edit_open_over(&session.session_id, id, &path).is_none());
        set_port(port);
    });
}

fn copy_input(id: &str, up: bool, source: &str, target_dir: &str) -> TransferInput {
    TransferInput {
        connection_id: id.to_string(),
        direction: if up {
            TransferDirection::Upload
        } else {
            TransferDirection::Download
        },
        source: source.to_string(),
        target_dir: target_dir.to_string(),
        on_conflict: OnConflict::Replace,
    }
}

/// Small copies and the save of an edit use the pane's login; a big copy makes
/// one, which the next uses, until the pane closes.
#[test]
#[ignore]
fn live_sftp_copies_share_the_panes_login_and_keep_their_own() {
    with_connection(|id| {
        let dir = RemoteDir::new(id);
        let local = TempDir::new("live-logins");
        let path = |name: &str| local.0.join(name).to_str().unwrap().to_string();
        let home = local.0.to_str().unwrap().to_string();
        fs::write(path("small"), vec![7u8; 300 * 1024]).unwrap();
        fs::write(path("big"), vec![8u8; 3 * 1024 * 1024]).unwrap();
        let session = sftp_connect_sync(id).unwrap();
        let pane = Some(session.session_id.as_str());
        let logins = |input: TransferInput, pane: Option<&str>| {
            let before = LOGINS.load(Ordering::SeqCst);
            assert_done(transfer_from(pane, input, |_, _| {}));
            // The worker keeps its login just after it reports.
            thread::sleep(Duration::from_millis(200));
            LOGINS.load(Ordering::SeqCst) - before
        };
        let up = |name: &str| copy_input(id, true, &path(name), &dir.path);

        assert_eq!(logins(up("small"), pane), 0);
        assert_eq!(
            sh(id, &format!("wc -c < {}", dir.child("small"))).trim(),
            "307200"
        );
        let down = copy_input(id, false, &dir.child("small"), &home);
        fs::remove_file(path("small")).unwrap();
        assert_eq!(logins(down, pane), 0);
        assert_eq!(fs::read(path("small")).unwrap(), vec![7u8; 300 * 1024]);

        assert_eq!(logins(up("big"), pane), 1);
        assert_eq!(logins(up("big"), pane), 0, "the login was kept");
        assert_eq!(logins(up("small"), pane), 0);
        // The connection may have been edited between the two.
        let later = sftp_connect_sync(id).unwrap();
        let other = Some(later.session_id.as_str());
        assert_eq!(logins(up("big"), other), 1, "each pane has its own");
        assert_eq!(logins(up("big"), pane), 0);
        sftp_disconnect(later.session_id.clone());

        // The pane still works, and an edit is saved without a login.
        let listing = block_on(sftp_list(remote(&session.session_id), dir.path.clone())).unwrap();
        assert_eq!(listing.entries.len(), 2);
        sh(id, &format!("printf one > {}", dir.child("conf")));
        let edit = edit_open(id, &dir.child("conf")).unwrap();
        fs::write(&edit.temp_path, "two").unwrap();
        let port = find_connection(id).unwrap().1.port;
        let set_port = |port: u16| {
            with_data_mut(|data| {
                data.connections[0].port = port;
                Ok(())
            })
            .unwrap()
        };
        // No login can succeed now.
        set_port(1);
        assert!(edit_save(&edit.edit_id, false, None).is_err());
        edit_save(&edit.edit_id, false, pane).unwrap();
        set_port(port);
        assert_eq!(sh(id, &format!("cat {}", dir.child("conf"))), "two");
        edit_close(&edit.edit_id).unwrap();

        sftp_disconnect(session.session_id.clone());
        thread::sleep(Duration::from_millis(500));
        assert_eq!(logins(up("small"), pane), 1, "closing the pane ends both");
        assert_eq!(logins(up("small"), pane), 1, "and keeps none");
    });
}

/// A copy stopped on the pane's session leaves the pane working, with nothing
/// of the copy left behind.
#[test]
#[ignore]
fn live_sftp_a_copy_stopped_on_the_panes_session_leaves_the_pane_working() {
    with_connection(|id| {
        let dir = RemoteDir::new(id);
        let local = TempDir::new("live-pane-stop");
        let source = local.0.join("f");
        fs::write(&source, vec![1u8; 512 * 1024]).unwrap();
        let session = sftp_connect_sync(id).unwrap();
        let input = || copy_input(id, true, source.to_str().unwrap(), &dir.path);
        let logins = LOGINS.load(Ordering::SeqCst);
        // Too quick for a progress report here, so stopped at one moment after another.
        let mut stopped = 0;
        for wait in 0..30 {
            let asked = AtomicBool::new(false);
            let end = transfer_from(Some(&session.session_id), input(), move |transfer, _| {
                if !asked.swap(true, Ordering::SeqCst) {
                    let transfer = transfer.to_string();
                    thread::spawn(move || {
                        thread::sleep(Duration::from_millis(wait));
                        sftp_cancel_transfer(transfer);
                    });
                }
            });
            stopped += usize::from(matches!(end, TransferEvent::Cancelled { .. }));
            let listing =
                block_on(sftp_list(remote(&session.session_id), dir.path.clone())).unwrap();
            assert!(
                listing.entries.iter().all(|entry| entry.name == "f"),
                "{:?}",
                listing.entries
            );
        }
        assert!(stopped > 0);
        assert_eq!(LOGINS.load(Ordering::SeqCst), logins);
        sftp_disconnect(session.session_id);
    });
}

/// `ReplaceChanged`, both ways: a file of another size or time is copied, one
/// that is the same or only on the other side stays.
#[test]
#[ignore]
fn live_sftp_replace_changed_copies_what_differs() {
    with_connection(|id| {
        let dir = RemoteDir::new(id);
        let here = TempDir::new("live-changed");
        let tree = here.0.join("tree");
        fs::create_dir_all(tree.join("sub")).unwrap();
        for name in ["same", "size", "time", "sub/same"] {
            fs::write(tree.join(name), "one").unwrap();
        }
        let source = tree.to_str().unwrap();
        let run = |input: TransferInput| {
            assert_kept(transfer(TransferInput {
                on_conflict: OnConflict::ReplaceChanged,
                ..input
            }))
        };
        assert_eq!(run(copy_input(id, true, source, &dir.path)), (4, 0, 0));
        assert_eq!(run(copy_input(id, true, source, &dir.path)), (0, 0, 4));

        let later = std::time::SystemTime::now() + Duration::from_secs(60);
        let touch = |name: &str, text: &str| {
            fs::write(tree.join(name), text).unwrap();
            let file = fs::File::options()
                .write(true)
                .open(tree.join(name))
                .unwrap();
            file.set_modified(later).unwrap();
        };
        touch("time", "two");
        touch("size", "longer");
        fs::write(tree.join("new"), "new").unwrap();
        sh(
            id,
            &format!("printf there > {}", dir.child("tree/only-there")),
        );
        assert_eq!(run(copy_input(id, true, source, &dir.path)), (3, 0, 2));
        assert_eq!(
            sh(
                id,
                &format!("cd {}; cat time size new only-there", dir.child("tree"))
            ),
            "twolongernewthere"
        );

        // Back down: all the same but the file that is only there.
        let home = here.0.to_str().unwrap();
        let down = || copy_input(id, false, &dir.child("tree"), home);
        assert_eq!(run(down()), (1, 0, 5));
        fs::write(tree.join("size"), "x").unwrap();
        assert_eq!(run(down()), (1, 0, 5));
        assert_eq!(fs::read_to_string(tree.join("size")).unwrap(), "longer");
    });
}

#[test]
#[ignore]
fn live_sftp_a_new_file_is_empty_and_never_replaces_what_is_there() {
    with_connection(|id| {
        let dir = RemoteDir::new(id);
        let session = sftp_connect_sync(id).unwrap();
        let sid = || remote(&session.session_id);

        let made = block_on(sftp_new_file(sid(), dir.path.clone(), "a.txt".to_string())).unwrap();
        assert_eq!(made, dir.child("a.txt"));
        assert_eq!(sh(id, &format!("stat -c %s:%a {}", made)).trim(), "0:644");

        sh(id, &format!("printf kept > {}", made));
        let err =
            block_on(sftp_new_file(sid(), dir.path.clone(), "a.txt".to_string())).unwrap_err();
        assert!(err.message.contains("already exists"), "{}", err);
        assert_eq!(sh(id, &format!("cat {}", made)), "kept");
        let err =
            block_on(sftp_new_file(sid(), dir.path.clone(), "../up".to_string())).unwrap_err();
        assert!(err.message.contains("cannot contain"), "{}", err);
        sftp_disconnect(session.session_id.clone());
    });
}

#[test]
#[ignore]
fn live_sftp_edit_refuses_folders_and_a_missing_file_and_saves_through_a_link() {
    with_connection(|id| {
        let dir = RemoteDir::new(id);
        let err = edit_open(id, &dir.path).unwrap_err();
        assert!(err.contains("not a file"), "{}", err);
        assert!(edit_open(id, &dir.child("missing")).is_err());

        sh(
            id,
            &format!(
                "printf x > {real} && ln -s real {link}",
                real = dir.child("real"),
                link = dir.child("link"),
            ),
        );
        let edit = edit_open(id, &dir.child("link")).unwrap();
        assert_eq!(edit.remote_path, dir.child("real"));
        // Named as picked, not after the link's target.
        let copy_name = Path::new(&edit.temp_path).file_name().unwrap();
        assert_eq!(copy_name, "link");
        let mut file = fs::OpenOptions::new()
            .append(true)
            .open(&edit.temp_path)
            .unwrap();
        file.write_all(b"y").unwrap();
        drop(file);
        edit_save(&edit.edit_id, false, None).unwrap();
        assert_eq!(sh(id, &format!("cat {}", dir.child("real"))), "xy");
        let kind = sh(id, &format!("stat -c %F {}", dir.child("link")));
        assert!(kind.contains("symbolic link"), "{}", kind);
        edit_close(&edit.edit_id).unwrap();
    });
}

/// Only a dead link cuts tidying short: after any other failure the temporary
/// file has to be removed, however slow the server is about it.
#[test]
#[ignore]
fn live_sftp_tidying_after_other_failures_keeps_its_limit() {
    struct Unreadable;
    impl Read for Unreadable {
        fn read(&mut self, _: &mut [u8]) -> std::io::Result<usize> {
            Err(std::io::Error::other("disk error"))
        }
    }

    with_connection(|id| {
        let dir = RemoteDir::new(id);
        let (session, sftp) = open_sftp(id).unwrap();
        let limit = session.timeout();

        let target = RemoteTarget {
            path: dir.child("f"),
            existing: None,
        };
        let mut source = (&[1u8; 1024][..]).chain(Unreadable);
        let result = stage_upload(
            &sftp,
            &mut source,
            &target,
            &mut super::transfer::SyncAnswers::new(),
            None,
            &mut |_| Ok(()),
            None,
        );
        assert!(matches!(result, Err(Stop::Failed(_))), "{:?}", result);
        assert_eq!(session.timeout(), limit);
        assert!(remote_names(id, &dir.path).is_empty());

        assert!(sftp.stat(Path::new(&dir.child("missing"))).is_err());
        limit_tidying(&session);
        assert_eq!(
            session.timeout(),
            limit,
            "a refused call is not a dead link"
        );
    });
}

/// Every path into the server goes through host-key verification.
#[test]
#[ignore]
fn live_sftp_refuses_a_changed_host_key_on_every_path() {
    with_connection(|id| {
        // One entry per algorithm, so whichever the server presents differs.
        let addr = var("SSIX_LIVE_SSH");
        let (host, port) = addr.rsplit_once(':').unwrap();
        let body = base64_blob();
        let planted: String = [
            "ssh-ed25519",
            "ssh-rsa",
            "ecdsa-sha2-nistp256",
            "ecdsa-sha2-nistp384",
            "ecdsa-sha2-nistp521",
        ]
        .iter()
        .map(|algorithm| format!("[{}]:{} {} {}\n", host, port, algorithm, body(algorithm)))
        .collect();
        fs::write(data_dir().join("known_hosts"), planted).unwrap();

        let marker = crate::ssh::known_hosts::mismatch_marker();
        let err = sftp_connect_sync(id).unwrap_err();
        assert!(err.contains(marker), "{}", err);
        let err = open_sftp(id).err().unwrap();
        assert!(err.contains(marker), "{}", err);
        let err = edit_open(id, "/etc/hostname").unwrap_err();
        assert!(err.contains(marker), "{}", err);
        let local = TempDir::new("live-hostkey");
        match download(id, "/etc/hostname", &local.0, OnConflict::Ask) {
            TransferEvent::Failed { error, .. } => assert_eq!(
                error.code,
                crate::error::ErrorCode::HostKeyMismatch,
                "{}",
                error
            ),
            other => panic!("expected a refusal, got {:?}", other),
        }
    });
}

/// A syntactically valid key blob no real server has.
fn base64_blob() -> impl Fn(&str) -> String {
    use base64::engine::general_purpose::STANDARD;
    use base64::Engine;
    |algorithm: &str| {
        let mut blob = (algorithm.len() as u32).to_be_bytes().to_vec();
        blob.extend_from_slice(algorithm.as_bytes());
        blob.extend_from_slice(&[0x42; 32]);
        STANDARD.encode(blob)
    }
}

/// Upload `source` answering a conflict with `on_conflict`, calling
/// `meanwhile` at its first progress report that `starts` accepts, and return
/// how it ended.
fn upload_meanwhile(
    connection_id: &str,
    source: &Path,
    target_dir: &str,
    on_conflict: OnConflict,
    starts: fn(u64) -> bool,
    meanwhile: impl Fn() + Send + Sync + 'static,
) -> (TransferEvent, bool) {
    let called = Arc::new(AtomicBool::new(false));
    let seen = called.clone();
    let event = transfer_with(
        TransferInput {
            connection_id: connection_id.to_string(),
            direction: TransferDirection::Upload,
            source: source.to_str().unwrap().to_string(),
            target_dir: target_dir.to_string(),
            on_conflict,
        },
        move |_, bytes| {
            if starts(bytes) && !seen.swap(true, Ordering::SeqCst) {
                meanwhile();
            }
        },
    );
    (event, called.load(Ordering::SeqCst))
}

/// Two uploads to one name both find it free when they start; the one that
/// finishes second must ask rather than replace the first.
#[test]
#[ignore]
fn live_sftp_an_upload_whose_name_was_taken_meanwhile_asks() {
    with_connection(|id| {
        let dir = RemoteDir::new(id);
        let local = TempDir::new("live-race");
        let source = local.0.join("f.bin");
        // Big enough for a progress report before the copy ends.
        fs::write(&source, vec![7u8; 48 * 1024 * 1024]).unwrap();
        let (conn, target) = (id.to_string(), dir.child("f.bin"));
        let (event, called) = upload_meanwhile(
            id,
            &source,
            &dir.path,
            OnConflict::Ask,
            |b| b > 0,
            move || {
                sh(&conn, &format!("printf first > {}", target));
            },
        );
        assert!(called, "the copy ended before its first report");
        match event {
            TransferEvent::Conflict { target_is_dir, .. } => assert!(!target_is_dir),
            other => panic!("expected a conflict, got {:?}", other),
        }
        assert_eq!(sh(id, &format!("cat {}", dir.child("f.bin"))), "first");
        assert_eq!(remote_names(id, &dir.path), ["f.bin"], "no temporary left");

        // Add missing, as a retry uses, keeps a file made meanwhile too.
        sh(id, &format!("rm {}", dir.child("f.bin")));
        let (conn, target) = (id.to_string(), dir.child("f.bin"));
        let (event, called) = upload_meanwhile(
            id,
            &source,
            &dir.path,
            OnConflict::AddMissing,
            |b| b > 0,
            move || {
                sh(&conn, &format!("printf first > {}", target));
            },
        );
        assert!(called, "the copy ended before its first report");
        assert_eq!(assert_kept(event), (0, 0, 1));
        assert_eq!(sh(id, &format!("cat {}", dir.child("f.bin"))), "first");
        assert_eq!(remote_names(id, &dir.path), ["f.bin"], "no temporary left");

        // A folder made meanwhile asks too, rather than taking the files in.
        let tree = local.0.join("tree");
        fs::create_dir(&tree).unwrap();
        fs::write(tree.join("a"), b"a").unwrap();
        let (conn, target) = (id.to_string(), dir.child("tree"));
        let (event, _) = upload_meanwhile(
            id,
            &tree,
            &dir.path,
            OnConflict::Ask,
            |_| true,
            move || {
                sh(&conn, &format!("mkdir {}", target));
            },
        );
        match event {
            TransferEvent::Conflict { target_is_dir, .. } => assert!(target_is_dir),
            other => panic!("expected a conflict, got {:?}", other),
        }
        assert_eq!(sh(id, &format!("ls -A {}", dir.child("tree"))), "");
    });
}

/// Two downloads to one name both find it free when they start; the one that
/// finishes second must ask rather than replace the first.
#[test]
#[ignore]
fn live_sftp_a_download_whose_name_was_taken_meanwhile_asks() {
    with_connection(|id| {
        let dir = RemoteDir::new(id);
        let local = TempDir::new("live-download-race");
        sh(
            id,
            &format!("head -c 50331648 /dev/zero > {}", dir.child("f.bin")),
        );
        let meanwhile = |input: TransferInput, made: Box<dyn Fn() + Send + Sync>| {
            let called = Arc::new(AtomicBool::new(false));
            let seen = called.clone();
            let event = transfer_with(input, move |_, _| {
                if !seen.swap(true, Ordering::SeqCst) {
                    made();
                }
            });
            assert!(
                called.load(Ordering::SeqCst),
                "the copy ended before its first report"
            );
            event
        };
        let input = |source: String| TransferInput {
            connection_id: id.to_string(),
            direction: TransferDirection::Download,
            source,
            target_dir: local.0.to_str().unwrap().to_string(),
            on_conflict: OnConflict::Ask,
        };
        let target = local.0.join("f.bin");
        let written = target.clone();
        let event = meanwhile(
            input(dir.child("f.bin")),
            Box::new(move || fs::write(&written, "first").unwrap()),
        );
        match event {
            TransferEvent::Conflict { target_is_dir, .. } => assert!(!target_is_dir),
            other => panic!("expected a conflict, got {:?}", other),
        }
        assert_eq!(fs::read_to_string(&target).unwrap(), "first");
        // The whole copy stays for a Replace, which goes on from it and leaves nothing.
        let names = || -> Vec<_> {
            fs::read_dir(&local.0)
                .unwrap()
                .map(|e| e.unwrap().file_name())
                .collect()
        };
        assert_eq!(names().len(), 2, "the copy is kept: {:?}", names());
        assert_done(transfer(TransferInput {
            on_conflict: OnConflict::Replace,
            ..input(dir.child("f.bin"))
        }));
        assert_eq!(fs::metadata(&target).unwrap().len(), 50331648);
        assert_eq!(names(), ["f.bin"], "no temporary left");
        // Any other answer removes the kept copy at once.
        fs::remove_file(&target).unwrap();
        let written = target.clone();
        let event = meanwhile(
            input(dir.child("f.bin")),
            Box::new(move || fs::write(&written, "first").unwrap()),
        );
        let TransferEvent::Conflict { id: answered, .. } = event else {
            panic!("expected a conflict, got {:?}", event);
        };
        assert_eq!(names().len(), 2, "the copy is kept: {:?}", names());
        super::transfer::sftp_conflict_answered(answered, false);
        assert_eq!(names(), ["f.bin"], "no temporary left");
        assert_eq!(fs::read_to_string(&target).unwrap(), "first");

        // A folder made meanwhile asks too, rather than taking the files in.
        sh(
            id,
            &format!("mkdir {0} && printf a > {0}/a", dir.child("tree")),
        );
        let tree = local.0.join("tree");
        let made = tree.clone();
        let event = meanwhile(
            input(dir.child("tree")),
            Box::new(move || fs::create_dir(&made).unwrap()),
        );
        match event {
            TransferEvent::Conflict { target_is_dir, .. } => assert!(target_is_dir),
            other => panic!("expected a conflict, got {:?}", other),
        }
        assert_eq!(fs::read_dir(&tree).unwrap().count(), 0);
    });
}

/// A link to a folder takes a folder upload's files in, so the question must
/// say so rather than offer to replace it.
#[test]
#[ignore]
fn live_sftp_a_folder_upload_onto_a_link_to_a_folder_asks_about_a_folder() {
    with_connection(|id| {
        let dir = RemoteDir::new(id);
        sh(
            id,
            &format!(
                "mkdir {real} && ln -s real {link}",
                real = dir.child("real"),
                link = dir.child("site")
            ),
        );
        let local = TempDir::new("live-linked");
        let source = local.0.join("site");
        fs::create_dir(&source).unwrap();
        fs::write(source.join("a.txt"), "a").unwrap();
        match upload(id, &source, &dir.path, OnConflict::Ask) {
            TransferEvent::Conflict { target_is_dir, .. } => assert!(target_is_dir),
            other => panic!("expected a conflict, got {:?}", other),
        }
        assert_done(upload(id, &source, &dir.path, OnConflict::Replace));
        assert_eq!(sh(id, &format!("cat {}/a.txt", dir.child("real"))), "a");
        sh(id, &format!("test -L {}", dir.child("site")));
    });
}

/// New content must not inherit the right to run as the replaced file's owner.
#[test]
#[ignore]
fn live_sftp_a_replaced_file_keeps_its_mode_without_setuid() {
    with_connection(|id| {
        let dir = RemoteDir::new(id);
        sh(
            id,
            &format!("printf old > {f} && chmod 4755 {f}", f = dir.child("tool")),
        );
        let local = TempDir::new("live-setuid");
        let source = local.0.join("tool");
        fs::write(&source, b"new").unwrap();
        assert_done(upload(id, &source, &dir.path, OnConflict::Replace));
        let (_session, sftp) = open_sftp(id).unwrap();
        let stat = sftp.stat(Path::new(&dir.child("tool"))).unwrap();
        assert_eq!(stat.perm.unwrap() & 0o7777, 0o755);
    });
}

/// Only root may give a file away, but a group the uploader belongs to can
/// still be kept: `www-data:www-data 0660` must stay in group `www-data`.
#[test]
#[ignore]
fn live_sftp_a_replaced_file_keeps_its_group_when_its_owner_cannot_be_kept() {
    with_connection(|id| {
        let primary = sh(id, "id -g").trim().to_string();
        let groups = sh(id, "id -G");
        let Some(other) = groups.split_whitespace().find(|g| *g != primary) else {
            return; // One group only: nothing to show.
        };
        if sh(id, "id -u").trim() == "0" {
            return; // Root may give a file to anyone.
        }
        let gid: u32 = other.parse().unwrap();
        let dir = RemoteDir::new(id);
        let (_session, sftp) = open_sftp(id).unwrap();
        let target = RemoteTarget {
            path: dir.child("f"),
            existing: Some(ssh2::FileStat {
                size: None,
                uid: Some(0),
                gid: Some(gid),
                perm: Some(0o100660),
                atime: None,
                mtime: None,
            }),
        };
        let staged = stage_upload(
            &sftp,
            &mut &b"new"[..],
            &target,
            &mut super::transfer::SyncAnswers::new(),
            None,
            &mut |_| Ok(()),
            None,
        )
        .unwrap();
        commit_upload(&sftp, &staged, &target).unwrap();
        let stat = sftp.stat(Path::new(&dir.child("f"))).unwrap();
        assert_eq!(stat.gid, Some(gid));
        assert_eq!(stat.perm.unwrap() & 0o7777, 0o660);
    });
}

/// Discard on an edit whose upload still runs: nothing may reach the server.
#[test]
#[ignore]
fn live_sftp_an_edit_closed_before_its_upload_is_placed_uploads_nothing() {
    with_connection(|id| {
        let dir = RemoteDir::new(id);
        sh(id, &format!("printf old > {}", dir.child("f")));
        let edit = edit_open(id, &dir.child("f")).unwrap();
        fs::write(&edit.temp_path, "new").unwrap();
        let edit_id = edit.edit_id.clone();
        *BEFORE_COMMIT.lock().unwrap() = Some(Box::new(move || edit_close(&edit_id).unwrap()));
        let saved = edit_save(&edit.edit_id, false, None);
        assert!(saved.is_err(), "{:?}", saved);
        assert_eq!(sh(id, &format!("cat {}", dir.child("f"))), "old");
        assert_eq!(remote_names(id, &dir.path), ["f"], "no temporary left");
    });
}

/// A file whose bytes all differ from their neighbours', so a resumed copy
/// written at the wrong offset cannot match.
fn patterned(path: &Path, len: usize) -> Vec<u8> {
    let payload: Vec<u8> = (0..len).map(|i| (i % 251) as u8).collect();
    fs::write(path, &payload).unwrap();
    payload
}

/// The server runs SFTP inside sshd, so every sshd of the user but the one
/// running this command goes.
fn end_other_sessions(connection_id: &str) {
    sh(
        connection_id,
        r#"for p in $(pgrep -u "$(id -u)" sshd); do [ "$p" = "$PPID" ] || kill "$p"; done; true"#,
    );
}

/// Run a transfer, ending its server session once a megabyte has moved, as a
/// dropped link would. Returns its last event.
fn cut_after_a_megabyte(connection_id: &str, input: TransferInput) -> TransferEvent {
    let id = connection_id.to_string();
    let cut = AtomicBool::new(false);
    transfer_with(input, move |_, bytes| {
        if bytes > 1024 * 1024 && !cut.swap(true, Ordering::SeqCst) {
            end_other_sessions(&id);
        }
    })
}

/// As `transfer`, also returning the bytes of its first progress report past
/// zero: a resumed copy reports what it carries on from before copying more.
fn transfer_noting_start(input: TransferInput) -> (TransferEvent, u64) {
    let first = Arc::new(std::sync::Mutex::new(None));
    let seen = first.clone();
    let last = transfer_with(input, move |_, bytes| {
        if bytes > 0 {
            seen.lock().unwrap().get_or_insert(bytes);
        }
    });
    let start = first.lock().unwrap().unwrap_or(0);
    (last, start)
}

/// As `transfer`, also telling whether the cut copy `part` was still in `dir`
/// at the first progress report past zero. A retry that carries on reports
/// before it writes, with its cut copy in place; one that starts over removed
/// it first. No report past zero also means it started over: `resume_from`
/// always reports. The bytes of that report cannot tell the two apart: a copy
/// started over reports whole chunks, at times as many as the cut one left.
fn transfer_noting_part(
    connection_id: &str,
    dir: &str,
    part: &str,
    input: TransferInput,
) -> (TransferEvent, bool) {
    let (id, dir, part) = (connection_id.to_string(), dir.to_string(), part.to_string());
    let there = Arc::new(std::sync::Mutex::new(None));
    let seen = there.clone();
    let last = transfer_with(input, move |_, bytes| {
        if bytes > 0 {
            seen.lock()
                .unwrap()
                .get_or_insert_with(|| remote_names(&id, &dir).contains(&part));
        }
    });
    let there = there.lock().unwrap().unwrap_or(false);
    (last, there)
}

use sha2::{Digest, Sha256};

/// The one temporary file in `names`, which must hold exactly one.
fn the_part_file(names: &[String]) -> String {
    let parts: Vec<_> = names
        .iter()
        .filter(|n| n.starts_with(".ssix-part-"))
        .collect();
    assert_eq!(parts.len(), 1, "the cut copy stays: {:?}", names);
    parts[0].clone()
}

fn remote_size(connection_id: &str, path: &str) -> u64 {
    sh(connection_id, &format!("stat -c %s '{}'", path))
        .trim()
        .parse()
        .unwrap()
}

#[test]
#[ignore]
fn live_sftp_a_failed_upload_goes_on_from_where_it_stopped() {
    with_connection(|id| {
        let dir = RemoteDir::new(id);
        let local = TempDir::new("live-resume-up");
        let source = local.0.join("big.bin");
        let payload = patterned(&source, 24 * 1024 * 1024);
        let input = || TransferInput {
            connection_id: id.to_string(),
            direction: TransferDirection::Upload,
            source: source.to_str().unwrap().to_string(),
            target_dir: dir.path.clone(),
            on_conflict: OnConflict::Ask,
        };

        let last = cut_after_a_megabyte(id, input());
        assert!(matches!(last, TransferEvent::Failed { .. }), "{:?}", last);
        let part = the_part_file(&remote_names(id, &dir.path));
        let left = remote_size(id, &dir.child(&part));
        assert!(left > 0 && left < payload.len() as u64, "{}", left);

        let (last, start) = transfer_noting_start(input());
        let (bytes, files, _) = assert_done(last);
        assert_eq!((bytes, files), (payload.len() as u64, 1));
        // From what the server had confirmed, which may be less than it had written.
        assert!(
            start > 0 && start <= left,
            "carried on from {start} of {left}"
        );
        assert_eq!(remote_names(id, &dir.path), ["big.bin"]);
        let remote = sh(id, &format!("sha256sum {}", dir.child("big.bin")));
        let expected = format!("{:x}", Sha256::digest(&payload));
        assert!(remote.starts_with(&expected), "{} vs {}", remote, expected);

        // A source changed since the cut starts over, and drops the old copy.
        sh(id, &format!("rm {}", dir.child("big.bin")));
        let last = cut_after_a_megabyte(id, input());
        assert!(matches!(last, TransferEvent::Failed { .. }), "{:?}", last);
        let part = the_part_file(&remote_names(id, &dir.path));
        let changed = patterned(&source, 3 * 1024 * 1024 + 7);
        let (last, carried_on) = transfer_noting_part(id, &dir.path, &part, input());
        assert_done(last);
        assert!(!carried_on, "a changed source is copied from its start");
        assert_eq!(remote_names(id, &dir.path), ["big.bin"]);
        let remote = sh(id, &format!("sha256sum {}", dir.child("big.bin")));
        assert!(remote.starts_with(&format!("{:x}", Sha256::digest(&changed))));
    });
}

/// A read-only source is staged writable, so its cut copy can be gone on with,
/// and takes the source's mode once it is whole.
#[cfg(unix)]
#[test]
#[ignore]
fn live_sftp_a_read_only_upload_cut_short_goes_on_on_retry() {
    use std::os::unix::fs::PermissionsExt;
    with_connection(|id| {
        let dir = RemoteDir::new(id);
        let local = TempDir::new("live-resume-read-only");
        let source = local.0.join("big.bin");
        let payload = patterned(&source, 24 * 1024 * 1024);
        fs::set_permissions(&source, fs::Permissions::from_mode(0o444)).unwrap();
        let input = || TransferInput {
            connection_id: id.to_string(),
            direction: TransferDirection::Upload,
            source: source.to_str().unwrap().to_string(),
            target_dir: dir.path.clone(),
            on_conflict: OnConflict::Ask,
        };

        let last = cut_after_a_megabyte(id, input());
        assert!(matches!(last, TransferEvent::Failed { .. }), "{:?}", last);
        let part = the_part_file(&remote_names(id, &dir.path));
        let (last, carried_on) = transfer_noting_part(id, &dir.path, &part, input());
        let (bytes, files, _) = assert_done(last);
        assert_eq!((bytes, files), (payload.len() as u64, 1));
        assert!(carried_on, "a read-only cut copy is gone on with");
        assert_eq!(remote_names(id, &dir.path), ["big.bin"]);
        let remote = sh(id, &format!("sha256sum {}", dir.child("big.bin")));
        assert!(remote.starts_with(&format!("{:x}", Sha256::digest(&payload))));
        assert_eq!(
            sh(id, &format!("stat -c %a {}", dir.child("big.bin"))).trim(),
            "444"
        );
    });
}

/// A link lost once the file is whole under its temporary name, before it takes
/// its own, leaves that file for the retry to finish rather than a second copy.
#[test]
#[ignore]
fn live_sftp_an_upload_cut_before_its_rename_is_finished_on_retry() {
    with_connection(|id| {
        let dir = RemoteDir::new(id);
        let local = TempDir::new("live-cut-last-step");
        let source = local.0.join("big.bin");
        let payload = patterned(&source, 3 * 1024 * 1024);
        let input = || TransferInput {
            connection_id: id.to_string(),
            direction: TransferDirection::Upload,
            source: source.to_str().unwrap().to_string(),
            target_dir: dir.path.clone(),
            on_conflict: OnConflict::Ask,
        };

        let by = id.to_string();
        *AFTER_STAGED.lock().unwrap() = Some(Box::new(move || end_other_sessions(&by)));
        let last = transfer(input());
        // Unused if the upload failed before its end, it must not cut the next test's.
        AFTER_STAGED.lock().unwrap().take();
        assert!(matches!(last, TransferEvent::Failed { .. }), "{:?}", last);
        let part = the_part_file(&remote_names(id, &dir.path));
        assert_eq!(remote_size(id, &dir.child(&part)), payload.len() as u64);

        let (last, carried_on) = transfer_noting_part(id, &dir.path, &part, input());
        let (bytes, files, _) = assert_done(last);
        assert_eq!((bytes, files), (payload.len() as u64, 1));
        assert!(carried_on);
        assert_eq!(remote_names(id, &dir.path), ["big.bin"], "no second copy");
        let remote = sh(id, &format!("sha256sum {}", dir.child("big.bin")));
        assert!(remote.starts_with(&format!("{:x}", Sha256::digest(&payload))));
    });
}

#[test]
#[ignore]
fn live_sftp_a_failed_download_goes_on_from_where_it_stopped() {
    with_connection(|id| {
        let dir = RemoteDir::new(id);
        let up = TempDir::new("live-resume-src");
        let payload = patterned(&up.0.join("big.bin"), 24 * 1024 * 1024);
        assert_done(upload(
            id,
            &up.0.join("big.bin"),
            &dir.path,
            OnConflict::Ask,
        ));

        let down = TempDir::new("live-resume-down");
        let input = || TransferInput {
            connection_id: id.to_string(),
            direction: TransferDirection::Download,
            source: dir.child("big.bin"),
            target_dir: down.0.to_str().unwrap().to_string(),
            on_conflict: OnConflict::Ask,
        };
        let local_names = || -> Vec<String> {
            fs::read_dir(&down.0)
                .unwrap()
                .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
                .collect()
        };

        let last = cut_after_a_megabyte(id, input());
        assert!(matches!(last, TransferEvent::Failed { .. }), "{:?}", last);
        let part = the_part_file(&local_names());
        let left = fs::metadata(down.0.join(&part)).unwrap().len();
        assert!(left > 0 && left < payload.len() as u64, "{}", left);

        let (last, start) = transfer_noting_start(input());
        assert_eq!(assert_done(last).0, payload.len() as u64);
        assert_eq!(start, left, "the retry carries on from the cut copy");
        assert_eq!(local_names(), ["big.bin"]);
        assert!(fs::read(down.0.join("big.bin")).unwrap() == payload);
    });
}

/// A copy cut while replacing a file, retried after that file was removed, ends
/// with the source's mode, not the private mode or the old file's it was staged with.
#[cfg(unix)]
#[test]
#[ignore]
fn live_sftp_a_resumed_copy_whose_target_went_takes_the_source_mode() {
    use std::os::unix::fs::PermissionsExt;
    with_connection(|id| {
        // Up: staged 0600 to replace big.bin, which is gone by the retry.
        let dir = RemoteDir::new(id);
        let local = TempDir::new("live-resume-mode-up");
        let source = local.0.join("big.bin");
        patterned(&source, 24 * 1024 * 1024);
        fs::set_permissions(&source, fs::Permissions::from_mode(0o755)).unwrap();
        sh(
            id,
            &format!("echo -n old > {0} && chmod 644 {0}", dir.child("big.bin")),
        );
        let up = || TransferInput {
            connection_id: id.to_string(),
            direction: TransferDirection::Upload,
            source: source.to_str().unwrap().to_string(),
            target_dir: dir.path.clone(),
            on_conflict: OnConflict::Replace,
        };
        let last = cut_after_a_megabyte(id, up());
        assert!(matches!(last, TransferEvent::Failed { .. }), "{:?}", last);
        the_part_file(&remote_names(id, &dir.path));
        sh(id, &format!("rm {}", dir.child("big.bin")));
        assert_done(transfer(up()));
        assert_eq!(
            sh(id, &format!("stat -c %a {}", dir.child("big.bin"))).trim(),
            "755"
        );

        // Down: staged with the old local file's 0600, which is gone by the retry.
        let down = TempDir::new("live-resume-mode-down");
        let target = down.0.join("big.bin");
        fs::write(&target, "old").unwrap();
        fs::set_permissions(&target, fs::Permissions::from_mode(0o600)).unwrap();
        let get = || TransferInput {
            connection_id: id.to_string(),
            direction: TransferDirection::Download,
            source: dir.child("big.bin"),
            target_dir: down.0.to_str().unwrap().to_string(),
            on_conflict: OnConflict::Replace,
        };
        let last = cut_after_a_megabyte(id, get());
        assert!(matches!(last, TransferEvent::Failed { .. }), "{:?}", last);
        fs::remove_file(&target).unwrap();
        assert_done(transfer(get()));
        assert_eq!(
            fs::metadata(&target).unwrap().permissions().mode() & 0o777,
            0o755
        );
    });
}

#[test]
#[ignore]
fn live_sftp_keeps_both_or_adds_only_what_is_missing() {
    with_connection(|id| {
        let dir = RemoteDir::new(id);
        let local = TempDir::new("live-keep-both");
        let file = local.0.join("notes.txt");
        fs::write(&file, "new").unwrap();
        sh(id, &format!("echo -n old > {}", dir.child("notes.txt")));
        sh(
            id,
            &format!("echo -n other > '{}'", dir.child("notes (1).txt")),
        );

        // Keep both: the first free number, beside the old file.
        assert_done(upload(id, &file, &dir.path, OnConflict::KeepBoth));
        assert_eq!(sh(id, &format!("cat {}", dir.child("notes.txt"))), "old");
        assert_eq!(
            sh(id, &format!("cat '{}'", dir.child("notes (2).txt"))),
            "new"
        );

        // Add missing, a file: what is there stays.
        let kept = assert_kept(upload(id, &file, &dir.path, OnConflict::AddMissing));
        assert_eq!(kept, (0, 0, 1));
        assert_eq!(sh(id, &format!("cat {}", dir.child("notes.txt"))), "old");

        // Add missing, a folder: merged, its existing files kept.
        let tree = local.0.join("tree");
        fs::create_dir_all(tree.join("sub")).unwrap();
        fs::write(tree.join("a"), "new a").unwrap();
        fs::write(tree.join("sub/b"), "new b").unwrap();
        sh(
            id,
            &format!("mkdir {0} && echo -n old a > {0}/a", dir.child("tree")),
        );
        let kept = assert_kept(upload(id, &tree, &dir.path, OnConflict::AddMissing));
        assert_eq!(kept, (1, 0, 1));
        assert_eq!(sh(id, &format!("cat {}/a", dir.child("tree"))), "old a");
        assert_eq!(sh(id, &format!("cat {}/sub/b", dir.child("tree"))), "new b");

        // The same both ways down.
        let down = TempDir::new("live-keep-both-down");
        fs::write(down.0.join("notes.txt"), "mine").unwrap();
        assert_done(download(
            id,
            &dir.child("notes.txt"),
            &down.0,
            OnConflict::KeepBoth,
        ));
        assert_eq!(
            fs::read_to_string(down.0.join("notes.txt")).unwrap(),
            "mine"
        );
        assert_eq!(
            fs::read_to_string(down.0.join("notes (1).txt")).unwrap(),
            "old"
        );
        fs::create_dir(down.0.join("tree")).unwrap();
        fs::write(down.0.join("tree/a"), "mine a").unwrap();
        let kept = assert_kept(download(
            id,
            &dir.child("tree"),
            &down.0,
            OnConflict::AddMissing,
        ));
        assert_eq!(kept, (1, 0, 1));
        assert_eq!(fs::read_to_string(down.0.join("tree/a")).unwrap(), "mine a");
        assert_eq!(
            fs::read_to_string(down.0.join("tree/sub/b")).unwrap(),
            "new b"
        );
    });
}

/// Hands on what `from` sends to `to`, each piece `delay` after it came.
fn lag(mut from: TcpStream, mut to: TcpStream, delay: Duration) {
    let (sender, pieces) = mpsc::channel::<(Instant, Vec<u8>)>();
    thread::spawn(move || {
        for (came, piece) in pieces {
            thread::sleep(delay.saturating_sub(came.elapsed()));
            if to.write_all(&piece).is_err() {
                break;
            }
        }
        let _ = to.shutdown(std::net::Shutdown::Both);
    });
    thread::spawn(move || {
        let mut buffer = vec![0u8; 64 * 1024];
        while let Ok(n @ 1..) = from.read(&mut buffer) {
            if sender.send((Instant::now(), buffer[..n].to_vec())).is_err() {
                break;
            }
        }
    });
}

/// The address of a link to the live server whose round trip is twice `delay` longer.
pub(crate) fn far_link(delay: Duration) -> String {
    far_link_to(var("SSIX_LIVE_SSH"), delay)
}

pub(crate) fn far_link_to(server: String, delay: Duration) -> String {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let addr = listener.local_addr().unwrap().to_string();
    thread::spawn(move || {
        for client in listener.incoming() {
            let client = client.unwrap();
            let server = TcpStream::connect(&server).unwrap();
            for stream in [&client, &server] {
                stream.set_nodelay(true).unwrap();
            }
            lag(
                client.try_clone().unwrap(),
                server.try_clone().unwrap(),
                delay,
            );
            lag(server, client, delay);
        }
    });
    addr
}

/// One after the other, 100 files take 28 s up and 12 s down over this link,
/// 10,000 names 4 s to list, and a folder of 400 files 47 s to delete.
#[test]
#[ignore]
fn live_sftp_small_files_and_listings_do_not_wait_for_each_answer() {
    if var("SSIX_LIVE_PLATFORM") != "posix" {
        return;
    }
    with_connection_at(&far_link(Duration::from_millis(20)), |id| {
        let dir = RemoteDir::new(id);
        let local = TempDir::new("live-far");
        let source = local.0.join("many");
        fs::create_dir(&source).unwrap();
        for i in 0..100 {
            fs::write(source.join(format!("f{i}")), format!("file {i}")).unwrap();
        }
        let timed = |what: &str, limit: u64, f: &dyn Fn()| {
            let started = Instant::now();
            f();
            let took = started.elapsed();
            assert!(took < Duration::from_secs(limit), "{what} took {took:?}");
        };
        timed("the upload", 8, &|| {
            let ended = upload(id, &source, &dir.path, OnConflict::Ask);
            assert_eq!(assert_done(ended).1, 100);
        });
        let back = local.0.join("back");
        fs::create_dir(&back).unwrap();
        timed("the download", 6, &|| {
            let ended = download(id, &dir.child("many"), &back, OnConflict::Ask);
            assert_eq!(assert_done(ended).1, 100);
        });
        for i in 0..100 {
            let copy = fs::read_to_string(back.join(format!("many/f{i}"))).unwrap();
            assert_eq!(copy, format!("file {i}"));
        }
        let long = dir.child("long");
        sh(
            id,
            &format!("mkdir {long} && cd {long} && seq 10000 | xargs touch"),
        );
        let session = sftp_connect_sync(id).unwrap();
        timed("the listing", 2, &|| {
            let listing = block_on(sftp_list(remote(&session.session_id), long.clone())).unwrap();
            assert_eq!(listing.entries.len(), 10_000);
        });
        // One round trip per entry took 47 s to delete these over this link.
        let wide = dir.child("wide");
        sh(
            id,
            &format!(
                "mkdir {wide} && cd {wide} && seq 400 | xargs touch && mkdir d1 d2 d3 && \
                 touch d1/x d2/y && ln -s {long} link"
            ),
        );
        timed("the delete", 6, &|| {
            block_on(sftp_delete(remote(&session.session_id), wide.clone())).unwrap();
        });
        assert_eq!(sh(id, &format!("ls {long} | wc -l")).trim(), "10000");
        sftp_disconnect(session.session_id);
    });
}

/// A file that cannot be written here ends the download with an error, also
/// when others under way with it end well after it.
#[test]
#[ignore]
fn live_sftp_a_download_with_a_file_it_cannot_write_is_not_called_done() {
    with_connection(|id| {
        let dir = RemoteDir::new(id);
        let long = "n".repeat(200);
        sh(
            id,
            &format!(
                "mkdir {0} && cd {0} && touch {long} && for i in $(seq 40); do echo $i > f$i; done",
                dir.child("some")
            ),
        );
        let local = TempDir::new("live-no-room");
        // Deep enough that the long name makes a path the system refuses.
        let limit = if cfg!(target_os = "linux") {
            4096
        } else {
            1024
        };
        let mut deep = local.0.clone();
        while deep.as_os_str().len() + 160 < limit {
            deep.push("d".repeat(60.min(limit - 160 - deep.as_os_str().len()).max(1)));
        }
        fs::create_dir_all(&deep).unwrap();
        let ended = download(id, &dir.child("some"), &deep, OnConflict::Ask);
        assert!(matches!(ended, TransferEvent::Failed { .. }), "{ended:?}");
    });
}

/// Each of the files under way when the link went has a temporary file on the
/// server. The retry removes them, and starts those files over. Cut as well, it
/// leaves what it had not removed yet to the next.
#[test]
#[ignore]
fn live_sftp_small_files_cut_short_leave_nothing_behind_after_a_retry() {
    if var("SSIX_LIVE_PLATFORM") != "posix" {
        return;
    }
    with_connection_at(&far_link(Duration::from_millis(20)), |id| {
        let dir = RemoteDir::new(id);
        let local = TempDir::new("live-cut-small");
        let source = local.0.join("many");
        for i in 0..120 {
            let folder = source.join(format!("d{}", i / 30));
            fs::create_dir_all(&folder).unwrap();
            fs::write(folder.join(format!("f{i}")), vec![i as u8; 100_000]).unwrap();
        }
        let input = |on_conflict| TransferInput {
            on_conflict,
            ..copy_input(id, true, source.to_str().unwrap(), &dir.path)
        };
        let parts = || {
            let found = sh(id, &format!("find {} -name '.ssix-part-*'", dir.path));
            found.lines().count()
        };
        // The copy goes on while the cut is made: the files under way are in every state.
        // One that falls between two batches leaves nothing: the next comes a bit later.
        let cut_the_first = || {
            (0..8).any(|attempt| {
                sh(id, &format!("rm -rf {}", dir.child("many")));
                let (cut, by) = (AtomicBool::new(false), id.to_string());
                let last = transfer_with(input(OnConflict::Ask), move |_, bytes| {
                    if bytes > 2 * 1024 * 1024 && !cut.swap(true, Ordering::SeqCst) {
                        let by = by.clone();
                        thread::spawn(move || {
                            thread::sleep(Duration::from_millis(attempt * 15));
                            end_other_sessions(&by);
                        });
                    }
                });
                assert!(matches!(last, TransferEvent::Failed { .. }), "{last:?}");
                parts() > 1
            })
        };
        assert!(cut_the_first());
        // The files got there another way: kept, and what was left goes all the same.
        let there = format!(
            "cd {} && for i in $(seq 0 119); do echo mine > d$((i / 30))/f$i; done",
            dir.child("many")
        );
        sh(id, &there);
        let last = transfer(input(OnConflict::AddMissing));
        assert!(matches!(last, TransferEvent::Done { .. }), "{last:?}");
        assert_eq!(parts(), 0);

        assert!(cut_the_first());
        // In the first file of the last folder, which goes before the many at once.
        let (cut, by) = (AtomicBool::new(false), id.to_string());
        let last = transfer_with(input(OnConflict::Replace), move |_, bytes| {
            if bytes > 300_000 && !cut.swap(true, Ordering::SeqCst) {
                end_other_sessions(&by);
            }
        });
        assert!(matches!(last, TransferEvent::Failed { .. }), "{last:?}");
        let last = transfer(input(OnConflict::ReplaceChanged));
        assert!(matches!(last, TransferEvent::Done { .. }), "{last:?}");
        assert_eq!(parts(), 0);
        let sizes = sh(
            id,
            &format!(
                "cat {}/*/* | wc -c; find {0} -type f | wc -l",
                dir.child("many")
            ),
        );
        let sizes: Vec<_> = sizes.split_whitespace().collect();
        assert_eq!(sizes, ["12000000", "120"]);
    });
}

/// A link that falls to 12.5 KB/s once `slow` is set, with little held on the way.
#[cfg(unix)]
fn collapsing_link(slow: Arc<AtomicBool>) -> String {
    use std::os::fd::AsRawFd;
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let addr = listener.local_addr().unwrap().to_string();
    thread::spawn(move || {
        for client in listener.incoming() {
            let client = client.unwrap();
            let server = TcpStream::connect(var("SSIX_LIVE_SSH")).unwrap();
            for stream in [&client, &server] {
                let size: libc::c_int = 32 * 1024;
                for buffer in [libc::SO_RCVBUF, libc::SO_SNDBUF] {
                    // SAFETY: the option's value is an int that outlives the call.
                    let set = unsafe {
                        libc::setsockopt(
                            stream.as_raw_fd(),
                            libc::SOL_SOCKET,
                            buffer,
                            std::ptr::from_ref(&size).cast(),
                            std::mem::size_of_val(&size) as libc::socklen_t,
                        )
                    };
                    assert_eq!(set, 0);
                }
            }
            for (mut from, mut to) in [
                (client.try_clone().unwrap(), server.try_clone().unwrap()),
                (server, client),
            ] {
                let slow = Arc::clone(&slow);
                thread::spawn(move || {
                    let mut buffer = [0u8; 4096];
                    while let Ok(n @ 1..) = from.read(&mut buffer) {
                        if slow.load(Ordering::SeqCst) {
                            thread::sleep(Duration::from_micros(n as u64 * 80));
                        }
                        if to.write_all(&buffer[..n]).is_err() {
                            break;
                        }
                    }
                    let _ = to.shutdown(std::net::Shutdown::Both);
                });
            }
        }
    });
    addr
}

/// Nothing is to be tidied up on the server, so what was asked for is left there.
/// Waiting for it took 152 s.
#[cfg(unix)]
#[test]
#[ignore]
fn live_sftp_stopping_a_download_does_not_wait_for_what_is_on_its_way() {
    if var("SSIX_LIVE_PLATFORM") != "posix" {
        return;
    }
    let slow = Arc::new(AtomicBool::new(false));
    with_connection_at(&collapsing_link(Arc::clone(&slow)), |id| {
        let dir = RemoteDir::new(id);
        let local = TempDir::new("live-stop-slow");
        let big = dir.child("big");
        sh(id, &format!("head -c 60000000 /dev/zero > {big}"));
        let stopped = Arc::new(std::sync::Mutex::new(None));
        let (at, link) = (Arc::clone(&stopped), Arc::clone(&slow));
        let input = copy_input(id, false, &big, local.0.to_str().unwrap());
        let last = transfer_with(input, move |transfer_id, bytes| {
            let mut at = at.lock().unwrap();
            if bytes > 20_000_000 && at.is_none() {
                *at = Some(Instant::now());
                link.store(true, Ordering::SeqCst);
                sftp_cancel_transfer(transfer_id.to_string());
            }
        });
        slow.store(false, Ordering::SeqCst);
        assert!(matches!(last, TransferEvent::Cancelled { .. }), "{last:?}");
        let took = stopped.lock().unwrap().unwrap().elapsed();
        assert!(took < Duration::from_secs(20), "stopping took {took:?}");
    });
}
