//! The SFTP session every call of the Files view and of a copy goes through.
//!
//! On a login of its own the session blocks, and a call waits for its answer under
//! the session's time limit, as libssh2 does it. On the login terminals have open
//! ([`OnALogin`]) the session never blocks: a call that would wait is tried again,
//! a step at a time, up to a time limit of its own, while the terminals go on. A
//! file handle or the SFTP channel is closed the same way: `ssh2` would make the
//! session blocking to close them, and hold every terminal meanwhile.

use crate::ssh::{wake, OnALogin};
use ssh2::{Error, ErrorCode, File, FileStat, OpenFlags, OpenType, RenameFlags, Session, Sftp};
use std::cell::{Cell, RefCell};
use std::io::{self, Read};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

/// How long the SFTP channel of a shared login gets to close.
const SHUTDOWN_TIME: Duration = Duration::from_secs(2);

pub(crate) struct Remote {
    /// `None` once shut down.
    sftp: Option<Sftp>,
    session: Session,
    beside: Option<OnALogin>,
    /// The time limit of a call on a shared login, in ms, as `Session::timeout`.
    limit: Cell<u32>,
    /// On a shared login, the session's own last error is anyone's: the code of
    /// the last call of this one that failed for the session, until one succeeds.
    failed: Cell<Option<i32>>,
    /// Shut with a packet of its own half sent: the login is to end when it goes.
    left_half_sent: Cell<bool>,
}

impl Remote {
    /// On a login of its own, which blocks.
    pub(crate) fn own(session: &Session, sftp: Sftp) -> Self {
        Self {
            sftp: Some(sftp),
            session: session.clone(),
            beside: None,
            limit: Cell::new(0),
            failed: Cell::new(None),
            left_half_sent: Cell::new(false),
        }
    }

    /// On the login terminals have open. `None` when it gave no SFTP channel.
    pub(crate) fn beside(on: OnALogin, limit_ms: u32) -> Option<Self> {
        let (on, sftp) = on.open_sftp()?;
        Some(Self {
            sftp: Some(sftp),
            session: on.session().clone(),
            beside: Some(on),
            limit: Cell::new(limit_ms),
            failed: Cell::new(None),
            left_half_sent: Cell::new(false),
        })
    }

    pub(crate) fn is_shared(&self) -> bool {
        self.beside.is_some()
    }

    pub(crate) fn session(&self) -> &Session {
        &self.session
    }

    fn sftp(&self) -> Result<&Sftp, Error> {
        self.sftp.as_ref().ok_or_else(|| {
            Error::new(
                ErrorCode::Session(libssh2_sys::LIBSSH2_ERROR_BAD_USE),
                "SFTP is shut",
            )
        })
    }

    pub(crate) fn timeout(&self) -> u32 {
        match self.beside {
            Some(_) => self.limit.get(),
            None => self.session.timeout(),
        }
    }

    pub(crate) fn set_timeout(&self, ms: u32) {
        match self.beside {
            Some(_) => self.limit.set(ms),
            None => self.session.set_timeout(ms),
        }
    }

    fn deadline(&self) -> Option<Instant> {
        let limit = self.limit.get();
        (limit > 0).then(|| Instant::now() + Duration::from_millis(limit.into()))
    }

    /// Run `f` until libssh2 stops asking for it again. Only for a call that libssh2
    /// takes up where it left it when called again with the same arguments.
    fn call<T>(&self, mut f: impl FnMut(&Sftp) -> Result<T, Error>) -> Result<T, Error> {
        let sftp = self.sftp()?;
        match &self.beside {
            None => f(sftp),
            Some(on) => {
                self.noted(on.retry(self.deadline(), false, || sftp.half_sent(), || f(sftp)))
            }
        }
    }

    fn noted<T>(&self, result: Result<T, Error>) -> Result<T, Error> {
        match &result {
            Err(e) => match e.code() {
                ErrorCode::Session(code) => self.failed.set(Some(code)),
                // An answer: the session works.
                ErrorCode::SFTP(_) => self.failed.set(None),
            },
            Ok(_) => self.failed.set(None),
        }
        result
    }

    /// Send a keepalive when one is due. False when the session is gone.
    pub(crate) fn send_keepalive(&self) -> bool {
        match self.beside {
            None => self.session.keepalive_send().is_ok(),
            // Only on a socket with room, as the terminals do: never half sent.
            Some(_) => {
                crate::ssh::send_due_keepalive(&self.session, wake::fd_of(&self.session)).is_ok()
            }
        }
    }

    pub(crate) fn stat(&self, path: &Path) -> Result<FileStat, Error> {
        self.call(|sftp| sftp.stat(path))
    }

    pub(crate) fn lstat(&self, path: &Path) -> Result<FileStat, Error> {
        self.call(|sftp| sftp.lstat(path))
    }

    pub(crate) fn realpath(&self, path: &Path) -> Result<PathBuf, Error> {
        self.call(|sftp| sftp.realpath(path))
    }

    pub(crate) fn mkdir(&self, path: &Path, mode: i32) -> Result<(), Error> {
        self.call(|sftp| sftp.mkdir(path, mode))
    }

    pub(crate) fn rmdir(&self, path: &Path) -> Result<(), Error> {
        self.call(|sftp| sftp.rmdir(path))
    }

    pub(crate) fn unlink(&self, path: &Path) -> Result<(), Error> {
        self.call(|sftp| sftp.unlink(path))
    }

    pub(crate) fn rename(
        &self,
        from: &Path,
        to: &Path,
        flags: Option<RenameFlags>,
    ) -> Result<(), Error> {
        self.call(|sftp| sftp.rename(from, to, flags))
    }

    pub(crate) fn setstat(&self, path: &Path, stat: FileStat) -> Result<(), Error> {
        self.call(|sftp| sftp.setstat(path, stat.clone()))
    }

    /// Open a file to read.
    pub(crate) fn open(&self, path: &Path) -> Result<Reading<'_>, Error> {
        let file = self.call(|sftp| sftp.open(path))?;
        Ok(Reading {
            remote: self,
            file: Some(file),
        })
    }

    /// Open `path` and close it again, for what the opening itself does or says.
    pub(crate) fn open_and_close(
        &self,
        path: &Path,
        flags: OpenFlags,
        mode: i32,
        kind: OpenType,
    ) -> Result<(), Error> {
        let file = self.call(|sftp| sftp.open_mode(path, flags, mode, kind))?;
        self.close(file);
        Ok(())
    }

    /// Close a handle without making a shared session block. One that does not
    /// close in time is let go of, never dropped: `ssh2` would block for it.
    fn close(&self, mut file: File) {
        if self.beside.is_none() {
            return drop(file);
        }
        if self.call(|_| file.close()).is_err() {
            std::mem::forget(file);
        }
    }

    /// Send a part of `buf` on the SFTP channel, in turn with the terminals.
    pub(crate) fn channel_write(&self, buf: &[u8]) -> Result<usize, Error> {
        let sftp = self.sftp()?;
        match &self.beside {
            None => sftp.channel_write(buf),
            Some(on) => self.noted(on.retry(
                self.deadline(),
                true,
                || sftp.half_sent(),
                || sftp.channel_write(buf),
            )),
        }
    }

    pub(crate) fn channel_read(&self, buf: &mut [u8]) -> Result<usize, Error> {
        self.call(|sftp| sftp.channel_read(buf))
    }

    /// Open a new SFTP channel in place of this one, whose next answer may be one
    /// given up on. False when none could be opened: it is then of no more use.
    pub(crate) fn reopen(&mut self) -> bool {
        self.shut();
        // A packet of its own half sent: nothing more goes on this login from here,
        // and leaving it ends the login (`OnALogin::leave`).
        if self.left_half_sent.get() {
            return false;
        }
        let opened = match self.beside.take() {
            None => self.session.sftp().ok(),
            Some(on) => on.open_sftp().map(|(on, sftp)| {
                self.beside = Some(on);
                sftp
            }),
        };
        self.sftp = opened;
        self.sftp.is_some()
    }

    fn shut(&mut self) {
        let Some(sftp) = self.sftp.take() else {
            return;
        };
        let Some(on) = &self.beside else {
            return drop(sftp);
        };
        // A packet of its own half sent: libssh2 refuses the shutdown's own until it
        // goes, and only the call it was would finish it.
        if sftp.half_sent() {
            self.left_half_sent.set(true);
            return std::mem::forget(sftp);
        }
        // `Drop` would make the session block for it: shut down a step at a time.
        let deadline = Instant::now() + SHUTDOWN_TIME;
        let sftp = RefCell::new(sftp);
        let _ = on.retry(
            Some(deadline),
            false,
            || sftp.borrow().half_sent(),
            || sftp.borrow_mut().shutdown(),
        );
        let sftp = sftp.into_inner();
        self.left_half_sent.set(sftp.half_sent());
        // Shut, or never to be: either way not for `Drop`.
        std::mem::forget(sftp);
    }
}

/// What a copy's calls wait under: a session's own time limit, or that of a
/// [`Remote`], which on a shared login is not the session's.
pub(crate) trait CallLimit {
    fn timeout(&self) -> u32;
    fn set_timeout(&self, ms: u32);
    /// What the last call that failed for the session failed with.
    fn last_error(&self) -> Option<Error>;
}

impl CallLimit for Session {
    fn timeout(&self) -> u32 {
        Session::timeout(self)
    }
    fn set_timeout(&self, ms: u32) {
        Session::set_timeout(self, ms)
    }
    fn last_error(&self) -> Option<Error> {
        Error::last_session_error(self)
    }
}

impl CallLimit for Remote {
    fn timeout(&self) -> u32 {
        Remote::timeout(self)
    }
    fn set_timeout(&self, ms: u32) {
        Remote::set_timeout(self, ms)
    }
    fn last_error(&self) -> Option<Error> {
        match self.beside {
            None => Error::last_session_error(&self.session),
            Some(_) => (self.failed.get())
                .map(|code| Error::new(ErrorCode::Session(code), "the last call failed")),
        }
    }
}

impl Drop for Remote {
    fn drop(&mut self) {
        self.shut();
        if let Some(on) = self.beside.take() {
            on.leave(self.left_half_sent.get());
        }
    }
}

/// A remote file open for reading, closed when dropped without making a shared
/// session block.
pub(crate) struct Reading<'a> {
    remote: &'a Remote,
    file: Option<File>,
}

impl Read for Reading<'_> {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        let file = self.file.as_mut().expect("open until dropped");
        let Some(on) = &self.remote.beside else {
            return file.read(buf);
        };
        let mut failed = None;
        let sftp = self.remote.sftp.as_ref();
        let half_sent = || sftp.is_some_and(Sftp::half_sent);
        let read = on.retry(self.remote.deadline(), false, half_sent, || {
            match file.read(buf) {
                Err(e) if e.kind() == io::ErrorKind::WouldBlock => Err(Error::new(
                    ErrorCode::Session(libssh2_sys::LIBSSH2_ERROR_EAGAIN),
                    "would block",
                )),
                Err(e) => {
                    failed = Some(e);
                    Ok(0)
                }
                Ok(n) => Ok(n),
            }
        });
        match (failed, read) {
            (Some(e), _) => Err(e),
            (None, read) => read.map_err(io::Error::from),
        }
    }
}

impl Drop for Reading<'_> {
    fn drop(&mut self) {
        if let Some(file) = self.file.take() {
            self.remote.close(file);
        }
    }
}
