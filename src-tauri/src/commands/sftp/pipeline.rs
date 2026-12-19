//! SFTP requests sent without waiting for each answer. libssh2 waits out a round
//! trip per call, which over a link with delay is nearly all the time a folder of
//! small files takes. This frames its own requests on the channel libssh2 opened,
//! between libssh2's calls: every answer asked for is read before a function here
//! returns, so libssh2 finds the channel as it left it. After a transport failure
//! neither may use the channel again, as with any of libssh2's own calls.

use super::Remote;
use ssh2::{Error, ErrorCode, FileStat};
use std::collections::{HashMap, HashSet, VecDeque};
use std::io::{self, Read, Write};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::time::{Duration, Instant};

const OPEN: u8 = 3;
const CLOSE: u8 = 4;
const READ: u8 = 5;
const WRITE: u8 = 6;
const SETSTAT: u8 = 9;
const LSTAT: u8 = 7;
const OPENDIR: u8 = 11;
const READDIR: u8 = 12;
const REMOVE: u8 = 13;
const REALPATH: u8 = 16;
const STAT: u8 = 17;
const RENAME: u8 = 18;
const EXTENDED: u8 = 200;
const STATUS: u8 = 101;
const HANDLE: u8 = 102;
const DATA: u8 = 103;
const NAME: u8 = 104;
const ATTRS: u8 = 105;

const FX_OK: u32 = 0;
const FX_EOF: u32 = 1;
const FX_NO_SUCH_FILE: u32 = 2;
const FX_NO_SUCH_PATH: u32 = 10;
/// Stands for an answer too short to hold a status.
const FX_UNREADABLE: u32 = u32::MAX;

/// The largest answer taken: OpenSSH's own limit for a packet.
const MAX_REPLY: usize = 256 * 1024 + 1024;
/// libssh2's own size for a read or a write, which every server takes.
pub(super) const PIECE: usize = 30_000;
/// READDIRs under way at most. Each brings about 20 KB, and all of them have to
/// fit the channel's 2 MB window.
const MAX_READDIRS: usize = 64;
/// Files under way at once, each with one handle open on the server.
const MAX_FILES: usize = 64;
/// Bytes of files under way at once: from the first up to the second, as many as
/// the link moves in `FILES_DRAIN`. A stopped copy waits for them.
const MIN_FILE_BYTES: usize = 128 * 1024;
const MAX_FILE_BYTES: usize = 1024 * 1024;
const FILES_DRAIN: Duration = Duration::from_secs(5);

pub(super) enum Reply {
    Status(u32),
    Handle(Vec<u8>),
    Data(Vec<u8>),
    Names(Vec<(PathBuf, FileStat)>),
    Attrs(FileStat),
}

impl Reply {
    pub(super) fn is_ok(&self) -> bool {
        matches!(self, Reply::Status(FX_OK))
    }

    pub(super) fn is_eof(&self) -> bool {
        matches!(self, Reply::Status(FX_EOF))
    }

    pub(super) fn is_not_found(&self) -> bool {
        matches!(self, Reply::Status(FX_NO_SUCH_FILE | FX_NO_SUCH_PATH))
    }
}

fn protocol(message: &'static str) -> Error {
    Error::new(
        ErrorCode::Session(libssh2_sys::LIBSSH2_ERROR_SFTP_PROTOCOL),
        message,
    )
}

/// Takes a server's answer apart, never past its end.
struct Fields<'a>(&'a [u8]);

impl<'a> Fields<'a> {
    fn bytes(&mut self, n: usize) -> Result<&'a [u8], Error> {
        if n > self.0.len() {
            return Err(protocol("an SFTP answer was cut short"));
        }
        let (taken, rest) = self.0.split_at(n);
        self.0 = rest;
        Ok(taken)
    }

    fn u32(&mut self) -> Result<u32, Error> {
        let b = self.bytes(4)?;
        Ok(u32::from_be_bytes([b[0], b[1], b[2], b[3]]))
    }

    fn string(&mut self) -> Result<&'a [u8], Error> {
        let n = self.u32()? as usize;
        self.bytes(n)
    }

    fn attrs(&mut self) -> Result<FileStat, Error> {
        let flags = self.u32()?;
        let mut stat = FileStat {
            size: None,
            uid: None,
            gid: None,
            perm: None,
            atime: None,
            mtime: None,
        };
        if flags & 1 != 0 {
            stat.size = Some(u64::from(self.u32()?) << 32 | u64::from(self.u32()?));
        }
        if flags & 2 != 0 {
            stat.uid = Some(self.u32()?);
            stat.gid = Some(self.u32()?);
        }
        if flags & 4 != 0 {
            stat.perm = Some(self.u32()?);
        }
        if flags & 8 != 0 {
            stat.atime = Some(u64::from(self.u32()?));
            stat.mtime = Some(u64::from(self.u32()?));
        }
        if flags & 0x8000_0000 != 0 {
            for _ in 0..self.u32()? {
                self.string()?;
                self.string()?;
            }
        }
        Ok(stat)
    }
}

fn parse(kind: u8, body: &[u8]) -> Result<Reply, Error> {
    let mut fields = Fields(body);
    Ok(match kind {
        STATUS => Reply::Status(fields.u32().unwrap_or(FX_UNREADABLE)),
        HANDLE => Reply::Handle(fields.string()?.to_vec()),
        DATA => Reply::Data(fields.string()?.to_vec()),
        ATTRS => Reply::Attrs(fields.attrs()?),
        NAME => {
            let count = fields.u32()?;
            let mut names = Vec::new();
            for _ in 0..count {
                let name = ssh2::server_path(fields.string()?);
                fields.string()?;
                names.push((name, fields.attrs()?));
            }
            Reply::Names(names)
        }
        _ => return Err(protocol("an SFTP answer of an unknown kind")),
    })
}

/// Requests on one SFTP channel, answered in any order.
pub(super) struct Pipe<'a> {
    sftp: &'a Remote,
    out: Vec<u8>,
}

/// Request numbers. Their top bit keeps them away from libssh2's own, which count
/// from 0, and none is used twice: an answer to a request given up on can still
/// come, and is passed over.
static NEXT_ID: AtomicU32 = AtomicU32::new(0);
const OURS: u32 = 1 << 31;

impl<'a> Pipe<'a> {
    pub(super) fn new(sftp: &'a Remote) -> Self {
        Self {
            sftp,
            out: Vec::new(),
        }
    }

    /// Queue a request of `parts`, each sent as a string, around `fixed` bytes.
    fn request(&mut self, kind: u8, build: impl FnOnce(&mut Vec<u8>)) -> u32 {
        let id = NEXT_ID.fetch_add(1, Ordering::Relaxed) | OURS;
        let start = self.out.len();
        self.out.extend_from_slice(&[0; 4]);
        self.out.push(kind);
        self.out.extend_from_slice(&id.to_be_bytes());
        build(&mut self.out);
        let len = (self.out.len() - start - 4) as u32;
        self.out[start..start + 4].copy_from_slice(&len.to_be_bytes());
        id
    }

    /// A request that only names a path or a handle.
    fn named(&mut self, kind: u8, name: &[u8]) -> u32 {
        self.request(kind, |out| put_string(out, name))
    }

    pub(super) fn stat(&mut self, path: &str) -> u32 {
        self.named(STAT, path.as_bytes())
    }

    pub(super) fn lstat(&mut self, path: &str) -> u32 {
        self.named(LSTAT, path.as_bytes())
    }

    pub(super) fn close(&mut self, handle: &[u8]) -> u32 {
        self.named(CLOSE, handle)
    }

    pub(super) fn remove(&mut self, path: &str) -> u32 {
        self.named(REMOVE, path.as_bytes())
    }

    pub(super) fn fsync(&mut self, handle: &[u8]) -> u32 {
        self.request(EXTENDED, |out| {
            put_string(out, b"fsync@openssh.com");
            put_string(out, handle);
        })
    }

    pub(super) fn open_to_read(&mut self, path: &str) -> u32 {
        self.request(OPEN, |out| {
            put_string(out, path.as_bytes());
            out.extend_from_slice(&1u32.to_be_bytes());
            out.extend_from_slice(&0u32.to_be_bytes());
        })
    }

    /// Open a file to write in, as it is.
    fn open_to_go_on(&mut self, path: &str) -> u32 {
        self.request(OPEN, |out| {
            put_string(out, path.as_bytes());
            out.extend_from_slice(&2u32.to_be_bytes());
            out.extend_from_slice(&0u32.to_be_bytes());
        })
    }

    /// Open a file that must not be there yet.
    pub(super) fn create(&mut self, path: &str, mode: u32) -> u32 {
        self.request(OPEN, |out| {
            put_string(out, path.as_bytes());
            // WRITE, CREAT and EXCL.
            out.extend_from_slice(&0x2au32.to_be_bytes());
            out.extend_from_slice(&4u32.to_be_bytes());
            out.extend_from_slice(&mode.to_be_bytes());
        })
    }

    pub(super) fn read(&mut self, handle: &[u8], offset: u64, len: usize) -> u32 {
        self.request(READ, |out| {
            put_string(out, handle);
            out.extend_from_slice(&offset.to_be_bytes());
            out.extend_from_slice(&(len as u32).to_be_bytes());
        })
    }

    pub(super) fn write(&mut self, handle: &[u8], offset: u64, data: &[u8]) -> u32 {
        self.request(WRITE, |out| {
            put_string(out, handle);
            out.extend_from_slice(&offset.to_be_bytes());
            put_string(out, data);
        })
    }

    pub(super) fn set_times(&mut self, path: &str, (atime, mtime): (u64, u64)) -> u32 {
        self.request(SETSTAT, |out| {
            put_string(out, path.as_bytes());
            out.extend_from_slice(&8u32.to_be_bytes());
            out.extend_from_slice(&(atime as u32).to_be_bytes());
            out.extend_from_slice(&(mtime as u32).to_be_bytes());
        })
    }

    pub(super) fn rename(&mut self, from: &str, to: &str) -> u32 {
        self.request(RENAME, |out| {
            put_string(out, from.as_bytes());
            put_string(out, to.as_bytes());
        })
    }

    fn flush(&mut self) -> Result<(), Error> {
        let mut sent = 0;
        while sent < self.out.len() {
            sent += self.sftp.channel_write(&self.out[sent..])?;
        }
        self.out.clear();
        Ok(())
    }

    /// Exactly `buf.len()` bytes: never into an answer that is not ours.
    fn fill(&mut self, buf: &mut [u8]) -> Result<(), Error> {
        let mut got = 0;
        while got < buf.len() {
            match self.sftp.channel_read(&mut buf[got..])? {
                0 => {
                    return Err(Error::new(
                        ErrorCode::Session(libssh2_sys::LIBSSH2_ERROR_CHANNEL_CLOSED),
                        "the server closed the SFTP channel",
                    ))
                }
                n => got += n,
            }
        }
        Ok(())
    }

    /// Send what is queued and take the next answer, with its request's number.
    fn next_reply(&mut self) -> Result<(u32, Reply), Error> {
        self.flush()?;
        loop {
            let mut head = [0u8; 9];
            self.fill(&mut head)?;
            let len = u32::from_be_bytes([head[0], head[1], head[2], head[3]]) as usize;
            let id = u32::from_be_bytes([head[5], head[6], head[7], head[8]]);
            if !(5..=MAX_REPLY).contains(&len) {
                return Err(protocol("an SFTP answer of an impossible size"));
            }
            let mut body = vec![0u8; len - 5];
            self.fill(&mut body)?;
            if id & OURS != 0 {
                return Ok((id, parse(head[4], &body)?));
            }
        }
    }

    /// The answers to `ids`, in that order.
    pub(super) fn replies(&mut self, ids: &[u32]) -> Result<Vec<Reply>, Error> {
        let mut found = HashMap::new();
        while found.len() < ids.len() {
            let (id, reply) = self.next_reply()?;
            if ids.contains(&id) {
                found.insert(id, reply);
            }
        }
        ids.iter()
            .map(|id| {
                found
                    .remove(id)
                    .ok_or_else(|| protocol("an SFTP answer to nothing asked"))
            })
            .collect()
    }
}

fn put_string(out: &mut Vec<u8>, s: &[u8]) {
    out.extend_from_slice(&(s.len() as u32).to_be_bytes());
    out.extend_from_slice(s);
}

fn status_error(reply: &Reply) -> Error {
    match reply {
        // As libssh2 says it.
        Reply::Status(FX_UNREADABLE) => Error::from_errno(ErrorCode::SFTP(0)),
        Reply::Status(code) if *code != FX_OK => Error::from_errno(ErrorCode::SFTP(*code as i32)),
        _ => protocol("an SFTP answer of the wrong kind"),
    }
}

/// How long reading what was asked for and is not wanted any more may take.
const DRAIN: Duration = Duration::from_secs(2);

/// An open file on the server. Dropped, it is closed there.
struct Opened<'a> {
    pipe: Pipe<'a>,
    handle: Vec<u8>,
    closed: bool,
    /// How long the server took to answer the open.
    round_trip: Duration,
}

impl<'a> Opened<'a> {
    fn new(mut pipe: Pipe<'a>, asked: u32) -> Result<Self, Error> {
        let started = Instant::now();
        match pipe.replies(&[asked])?.remove(0) {
            Reply::Handle(handle) => Ok(Self {
                pipe,
                handle,
                closed: false,
                round_trip: started.elapsed(),
            }),
            other => Err(status_error(&other)),
        }
    }

    fn ask(&mut self, build: impl FnOnce(&mut Pipe<'a>, &[u8]) -> u32) -> Result<(), Error> {
        let id = build(&mut self.pipe, &self.handle);
        match self.pipe.replies(&[id])?.remove(0) {
            reply if reply.is_ok() => Ok(()),
            reply => Err(status_error(&reply)),
        }
    }

    fn close(&mut self) -> Result<(), Error> {
        if std::mem::replace(&mut self.closed, true) {
            return Ok(());
        }
        self.ask(|pipe, handle| pipe.close(handle))
    }
}

/// A file being written with many writes on their way. As libssh2's own, a write
/// is offered everything not confirmed yet, sends what is new in it, and returns
/// the size of the oldest piece once that is confirmed.
pub(super) struct Upload<'a> {
    file: Opened<'a>,
    /// Where the next new byte goes.
    offset: u64,
    /// What is not confirmed, oldest first: its request, its size, its answer.
    sent: VecDeque<(u32, usize, Option<Reply>)>,
}

impl<'a> Upload<'a> {
    /// A new file that must not be there yet or, with an offset, one to go on with.
    pub(super) fn open(
        sftp: &'a Remote,
        path: &str,
        mode: u32,
        offset: u64,
    ) -> Result<Self, Error> {
        let mut pipe = Pipe::new(sftp);
        let asked = if offset > 0 {
            pipe.open_to_go_on(path)
        } else {
            pipe.create(path, mode)
        };
        Ok(Self {
            file: Opened::new(pipe, asked)?,
            offset,
            sent: VecDeque::new(),
        })
    }

    pub(super) fn round_trip(&self) -> Duration {
        self.file.round_trip
    }

    pub(super) fn fsync(&mut self) -> Result<(), Error> {
        self.file.ask(|pipe, handle| pipe.fsync(handle))
    }

    pub(super) fn close(&mut self) -> Result<(), Error> {
        self.file.close()
    }
}

impl Write for Upload<'_> {
    fn write(&mut self, offered: &[u8]) -> io::Result<usize> {
        let held: usize = self.sent.iter().map(|(_, len, _)| len).sum();
        for piece in offered[held.min(offered.len())..].chunks(PIECE) {
            let Opened { pipe, handle, .. } = &mut self.file;
            let id = pipe.write(handle, self.offset, piece);
            self.offset += piece.len() as u64;
            self.sent.push_back((id, piece.len(), None));
        }
        while matches!(self.sent.front(), Some((_, _, None))) {
            let (id, reply) = self.file.pipe.next_reply()?;
            if let Some(piece) = self.sent.iter_mut().find(|piece| piece.0 == id) {
                piece.2 = Some(reply);
            }
        }
        match self.sent.pop_front() {
            Some((_, len, Some(reply))) if reply.is_ok() => Ok(len),
            Some((_, _, Some(reply))) => Err(status_error(&reply).into()),
            _ => Ok(0),
        }
    }

    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

impl Drop for Upload<'_> {
    fn drop(&mut self) {
        let _ = self.file.close();
    }
}

/// A file being read with many reads on their way. How much follows the link,
/// through `next`: what is asked for at once, and how long that much last took.
pub(super) struct Download<'a> {
    file: Opened<'a>,
    size: u64,
    /// Where the next read starts.
    offset: u64,
    /// What was asked for and not taken, oldest first: its request, where it
    /// starts, its size, its answer.
    asked: VecDeque<(u32, u64, usize, Option<Reply>)>,
    /// The piece being handed out, and how much of it was.
    piece: (Vec<u8>, usize),
    window: usize,
    next: fn(usize, Duration) -> usize,
    came: usize,
    since: Instant,
    at_end: bool,
}

impl<'a> Download<'a> {
    pub(super) fn open(
        sftp: &'a Remote,
        path: &str,
        size: u64,
        window: usize,
        next: fn(usize, Duration) -> usize,
    ) -> Result<Self, Error> {
        let mut pipe = Pipe::new(sftp);
        let asked = pipe.open_to_read(path);
        Ok(Self {
            file: Opened::new(pipe, asked)?,
            size,
            offset: 0,
            asked: VecDeque::new(),
            piece: (Vec::new(), 0),
            window,
            next,
            came: 0,
            since: Instant::now(),
            at_end: false,
        })
    }

    /// Start at `offset`. Before the first read only.
    pub(super) fn go_on_from(&mut self, offset: u64) {
        self.offset = offset;
    }

    /// Ask for what the window has room for. Past the size the file had, for one
    /// piece at a time: it is there to find the end.
    fn ask_ahead(&mut self) {
        while self.asked.is_empty()
            || (self.offset <= self.size && (self.asked.len() + 1) * PIECE <= self.window)
        {
            let Opened { pipe, handle, .. } = &mut self.file;
            let id = pipe.read(handle, self.offset, PIECE);
            self.asked.push_back((id, self.offset, PIECE, None));
            self.offset += PIECE as u64;
        }
    }

    /// The next bytes of the file, none at its end.
    fn next_piece(&mut self) -> Result<Vec<u8>, Error> {
        self.ask_ahead();
        while matches!(self.asked.front(), Some((_, _, _, None))) {
            let (id, reply) = self.file.pipe.next_reply()?;
            if let Some(read) = self.asked.iter_mut().find(|read| read.0 == id) {
                read.3 = Some(reply);
            }
        }
        let Some((_, at, len, Some(reply))) = self.asked.pop_front() else {
            return Ok(Vec::new());
        };
        match reply {
            Reply::Data(data) if !data.is_empty() && data.len() <= len => {
                // Less than was asked for: the rest comes next.
                if data.len() < len {
                    let (at, len) = (at + data.len() as u64, len - data.len());
                    let Opened { pipe, handle, .. } = &mut self.file;
                    let id = pipe.read(handle, at, len);
                    self.asked.push_front((id, at, len, None));
                }
                self.came += data.len();
                if self.came >= self.window {
                    self.window = (self.next)(self.window, self.since.elapsed());
                    (self.came, self.since) = (0, Instant::now());
                }
                Ok(data)
            }
            Reply::Status(FX_EOF) => {
                self.at_end = true;
                Ok(Vec::new())
            }
            other => Err(status_error(&other)),
        }
    }
}

impl Read for Download<'_> {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        if self.piece.1 == self.piece.0.len() {
            if self.at_end {
                return Ok(0);
            }
            self.piece = (self.next_piece()?, 0);
        }
        let (data, taken) = &mut self.piece;
        let n = buf.len().min(data.len() - *taken);
        buf[..n].copy_from_slice(&data[*taken..*taken + n]);
        *taken += n;
        Ok(n)
    }
}

impl Drop for Download<'_> {
    /// Reads what is still on its way, so it does not wait in libssh2's memory;
    /// not for long, as a stopped copy ends at once.
    fn drop(&mut self) {
        let started = Instant::now();
        let mut left = self.asked.iter().filter(|read| read.3.is_none()).count();
        while left > 0 && started.elapsed() < DRAIN {
            match self.file.pipe.next_reply() {
                Ok((id, _)) => left -= usize::from(self.asked.iter().any(|read| read.0 == id)),
                Err(_) => return,
            }
        }
        // The answer to a close would come behind all that is left. The channel
        // goes after a stopped copy, and the file with it.
        if left == 0 {
            let _ = self.file.close();
        }
    }
}

/// The most entries a folder listing holds: past it, a server sending new
/// names without end would fill the memory.
const MAX_ENTRIES: usize = 1_000_000;

/// The most bytes of names a folder listing holds: a server may send few names,
/// each of them huge, without end.
const MAX_NAME_BYTES: usize = 256 << 20;

/// Why a listing was given up on this side, never retried.
const ENDLESS: &str = "the server sends the same names over and over";
const TOO_MANY: &str = "it holds more than 1,000,000 entries, too many to list";
const TOO_LONG: &str = "its names add up to more than 256 MiB, too many to list";
const LISTING_CANCELLED: &str = "Cancelled";

fn given_up(why: &'static str) -> Error {
    Error::new(ErrorCode::SFTP(4), why)
}

/// A folder's entries as its batches come in, up to its end.
#[derive(Default)]
struct Listing {
    entries: Vec<(PathBuf, FileStat)>,
    /// A folder holds no name twice: a server that starts over after the end
    /// sends them again.
    seen: HashSet<PathBuf>,
    /// Empty batches in a row: a server may never say it is at the end.
    empty: usize,
    /// Batches of names in a row all seen already, `.` and `..` included: a
    /// server sending the same names again and again.
    stale: usize,
    /// Bytes of the names in `seen`.
    bytes: usize,
    max: usize,
    end: Option<Result<(), Error>>,
}

impl Listing {
    fn new() -> Self {
        Self {
            max: MAX_ENTRIES,
            ..Self::default()
        }
    }

    /// Names count after the end too: a server may answer out of order, and what
    /// it leaves out here a copy or a delete of the folder would miss.
    fn take(&mut self, reply: Reply) {
        match reply {
            Reply::Names(names) => {
                self.empty = if names.is_empty() { self.empty + 1 } else { 0 };
                let mut new = false;
                // `.` and `..` go in `seen` too, so a server sending only them
                // again and again is stale, but never in the entries.
                for (name, stat) in names {
                    if self.seen.insert(name.clone()) {
                        new = true;
                        self.bytes += name.as_os_str().len();
                        if !["", ".", ".."].iter().any(|own| name.as_os_str() == *own) {
                            self.entries.push((name, stat));
                        }
                    }
                }
                if new {
                    self.stale = 0;
                } else if self.empty == 0 {
                    self.stale += 1;
                }
                if self.entries.len() > self.max {
                    self.end = Some(Err(given_up(TOO_MANY)));
                } else if self.bytes > MAX_NAME_BYTES {
                    self.end = Some(Err(given_up(TOO_LONG)));
                } else if self.empty == 2 {
                    self.end.get_or_insert(Ok(()));
                } else if self.stale == 2 {
                    self.end.get_or_insert(Err(given_up(ENDLESS)));
                }
            }
            _ if self.end.is_some() => {}
            Reply::Status(FX_EOF) => self.end = Some(Ok(())),
            other => self.end = Some(Err(status_error(&other))),
        }
    }
}

/// The real path of the folder `dir` and what it holds, without `.` and `..`.
/// More batches are asked for at once the longer the folder turns out to be.
/// `cancel`, when set, stops it with an error whose message is "Cancelled".
pub(super) fn read_dir(
    sftp: &Remote,
    dir: &str,
    cancel: Option<&AtomicBool>,
) -> Result<(PathBuf, Vec<(PathBuf, FileStat)>), Error> {
    match read_dir_by(sftp, dir, MAX_READDIRS, cancel) {
        Err(e) if retried_one_at_a_time(&e) => read_dir_by(sftp, dir, 1, cancel),
        read => read,
    }
}

/// It may be the asking ahead that this server refuses; not what this side gave up on.
/// A listing given up as endless is asked again: a server may repeat batches only
/// when asked ahead, and a hostile one costs only a second wait.
fn retried_one_at_a_time(e: &Error) -> bool {
    matches!(e.code(), ErrorCode::SFTP(_))
        && ![TOO_MANY, TOO_LONG, LISTING_CANCELLED].contains(&e.message())
}

fn read_dir_by(
    sftp: &Remote,
    dir: &str,
    at_once: usize,
    cancel: Option<&AtomicBool>,
) -> Result<(PathBuf, Vec<(PathBuf, FileStat)>), Error> {
    let mut pipe = Pipe::new(sftp);
    let ids = [
        pipe.named(REALPATH, dir.as_bytes()),
        pipe.named(OPENDIR, dir.as_bytes()),
    ];
    let mut replies = pipe.replies(&ids)?;
    let opened = replies.remove(1);
    let Reply::Handle(handle) = opened else {
        return Err(status_error(&opened));
    };
    let mut listing = Listing::new();
    let (mut asked, mut wanted) = (HashSet::new(), at_once.min(2));
    loop {
        if cancel.is_some_and(|cancel| cancel.load(Ordering::SeqCst)) {
            listing.end.get_or_insert(Err(given_up(LISTING_CANCELLED)));
        }
        while listing.end.is_none() && asked.len() < wanted {
            asked.insert(pipe.named(READDIR, &handle));
        }
        if asked.is_empty() {
            break;
        }
        let (id, reply) = pipe.next_reply()?;
        if !asked.remove(&id) {
            continue;
        }
        listing.take(reply);
        wanted = (wanted * 2).min(at_once);
    }
    let id = pipe.close(&handle);
    pipe.replies(&[id])?;
    listing.end.unwrap_or(Ok(()))?;
    match replies.remove(0) {
        Reply::Names(mut names) if !names.is_empty() => Ok((names.remove(0).0, listing.entries)),
        other => Err(status_error(&other)),
    }
}

/// Requests in one round trip of [`ask_all`] at most: they and their answers must
/// fit the channel's windows, or each side would wait for the other to read.
const BATCH: usize = 256;

/// The answer to `ask` of each path, in order, a batch per round trip. An error
/// is the transport's.
pub(super) fn ask_all(
    sftp: &Remote,
    paths: &[String],
    ask: impl Fn(&mut Pipe<'_>, &str) -> u32,
) -> Result<Vec<Reply>, Error> {
    let mut replies = Vec::with_capacity(paths.len());
    for batch in paths.chunks(BATCH) {
        let mut pipe = Pipe::new(sftp);
        let ids: Vec<u32> = batch.iter().map(|path| ask(&mut pipe, path)).collect();
        replies.extend(pipe.replies(&ids)?);
    }
    Ok(replies)
}

/// Whether each of `folders`, which a listing called folders, is one itself, a
/// link not followed: a server may describe a link by its target in a listing,
/// and following one could loop. `Err` where the server refused to say.
pub(super) fn folders_themselves(
    sftp: &Remote,
    folders: &[String],
) -> Result<Vec<Result<bool, Error>>, Error> {
    Ok(ask_all(sftp, folders, |pipe, path| pipe.lstat(path))?
        .into_iter()
        .map(|own| match own {
            Reply::Attrs(own) => Ok(own.is_dir()),
            other => Err(status_error(&other)),
        })
        .collect())
}

/// Remove each of `files`, a batch per round trip; `Err` where the server refused.
pub(super) fn remove_all(sftp: &Remote, files: &[String]) -> Result<Vec<Result<(), Error>>, Error> {
    Ok(ask_all(sftp, files, |pipe, path| pipe.remove(path))?
        .into_iter()
        .map(|reply| match reply.is_ok() {
            true => Ok(()),
            false => Err(status_error(&reply)),
        })
        .collect())
}

/// Say what each path leads to, links followed; `None` for a refusal. Past `limit`
/// it gives up with answers still to come: `sftp` must not be used again.
pub(super) fn stat_all(
    sftp: &Remote,
    paths: &[String],
    limit: Duration,
    mut found: impl FnMut(&str, Option<FileStat>),
) -> Result<(), Error> {
    let mut pipe = Pipe::new(sftp);
    let mut asked: HashMap<u32, &String> =
        paths.iter().map(|path| (pipe.stat(path), path)).collect();
    let started = Instant::now();
    while !asked.is_empty() {
        if started.elapsed() > limit {
            return Err(Error::from_errno(ErrorCode::Session(
                libssh2_sys::LIBSSH2_ERROR_TIMEOUT,
            )));
        }
        let (id, reply) = pipe.next_reply()?;
        if let Some(path) = asked.remove(&id) {
            found(
                path,
                match reply {
                    Reply::Attrs(stat) => Some(stat),
                    _ => None,
                },
            );
        }
    }
    Ok(())
}

/// One file's steps. Each call gets the answers to what the last one asked, in
/// order, and asks for more; the file is done when it asks for nothing.
pub(super) trait Steps {
    fn bytes(&self) -> usize;
    fn step(&mut self, pipe: &mut Pipe<'_>, answers: Vec<Reply>) -> Vec<u32>;
}

/// How many bytes to have under way on a link that moved `moved` in `took`.
fn room_for(moved: usize, took: Duration) -> usize {
    let in_time = moved as f64 * FILES_DRAIN.as_secs_f64() / took.as_secs_f64().max(0.001);
    (in_time as usize).clamp(MIN_FILE_BYTES, MAX_FILE_BYTES)
}

/// Take every file through its steps, many at once. `done` hears of each as it
/// ends, and answers whether to start more. Those under way still finish, unless
/// `abandon` says to leave them: `sftp` must not be used again then.
/// Returns the files not started or, with an error, those it cut short. An error
/// is the transport's: nothing more can be asked on this channel.
pub(super) fn run_all<S: Steps>(
    sftp: &Remote,
    files: Vec<S>,
    abandon: bool,
    mut done: impl FnMut(S) -> bool,
) -> (Result<(), Error>, Vec<S>) {
    struct Active<S> {
        file: S,
        ids: Vec<u32>,
        answers: HashMap<u32, Reply>,
    }
    let mut pipe = Pipe::new(sftp);
    let mut waiting = files.into_iter().peekable();
    let mut active: HashMap<usize, Active<S>> = HashMap::new();
    let mut owner: HashMap<u32, usize> = HashMap::new();
    let (mut next, mut bytes, mut go_on) = (0, 0, true);
    let (mut room, mut moved, mut since) = (MIN_FILE_BYTES, 0, Instant::now());
    let failed = loop {
        while go_on
            && active.len() < MAX_FILES
            && waiting
                .peek()
                .is_some_and(|file| active.is_empty() || bytes + file.bytes() <= room)
        {
            let Some(mut file) = waiting.next() else {
                break;
            };
            bytes += file.bytes();
            let ids = file.step(&mut pipe, Vec::new());
            owner.extend(ids.iter().map(|id| (*id, next)));
            active.insert(
                next,
                Active {
                    file,
                    ids,
                    answers: HashMap::new(),
                },
            );
            next += 1;
        }
        if active.is_empty() || (abandon && !go_on) {
            break None;
        }
        let (id, reply) = match pipe.next_reply() {
            Ok(got) => got,
            Err(e) => break Some(e),
        };
        let Some(key) = owner.remove(&id) else {
            continue;
        };
        let Some(one) = active.get_mut(&key) else {
            continue;
        };
        one.answers.insert(id, reply);
        if one.answers.len() < one.ids.len() {
            continue;
        }
        let answers = one
            .ids
            .iter()
            .filter_map(|id| one.answers.remove(id))
            .collect();
        one.ids = one.file.step(&mut pipe, answers);
        if one.ids.is_empty() {
            if let Some(ended) = active.remove(&key) {
                bytes -= ended.file.bytes();
                moved += ended.file.bytes();
                if moved >= room {
                    room = room_for(moved, since.elapsed());
                    (moved, since) = (0, Instant::now());
                }
                go_on &= done(ended.file);
            }
        } else {
            owner.extend(one.ids.iter().map(|id| (*id, key)));
        }
    };
    match failed {
        None => (Ok(()), waiting.collect()),
        Some(e) => (Err(e), active.into_values().map(|one| one.file).collect()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_slow_link_has_few_files_under_way() {
        let second = Duration::from_secs(1);
        assert_eq!(room_for(12_500, second), MIN_FILE_BYTES);
        assert_eq!(room_for(100_000, second), 500_000);
        assert_eq!(room_for(10_000_000, second), MAX_FILE_BYTES);
        assert_eq!(room_for(1, Duration::ZERO), MIN_FILE_BYTES);
    }

    fn name(name: &str) -> (PathBuf, FileStat) {
        let mut body = Vec::new();
        body.extend_from_slice(&1u32.to_be_bytes());
        put_string(&mut body, name.as_bytes());
        put_string(&mut body, b"-rw-r--r-- long name");
        // A size, a mode and an extension nobody knows.
        body.extend_from_slice(&0x8000_0005u32.to_be_bytes());
        body.extend_from_slice(&5_000_000_000u64.to_be_bytes());
        body.extend_from_slice(&0o100644u32.to_be_bytes());
        body.extend_from_slice(&1u32.to_be_bytes());
        put_string(&mut body, b"x@y");
        put_string(&mut body, b"z");
        for cut in 0..body.len() {
            assert!(parse(NAME, &body[..cut]).is_err(), "cut at {cut}");
        }
        match parse(NAME, &body).unwrap() {
            Reply::Names(mut names) => names.remove(0),
            _ => panic!("not names"),
        }
    }

    #[test]
    fn an_entry_is_read_whole_and_a_cut_one_refused() {
        let (path, stat) = name("a.txt");
        assert_eq!(path, PathBuf::from("a.txt"));
        assert_eq!(stat.size, Some(5_000_000_000));
        assert_eq!(stat.perm, Some(0o100644));
        assert_eq!(stat.mtime, None);
    }

    #[test]
    fn a_listing_ends_at_the_servers_word_or_at_two_empty_batches() {
        let mut listing = Listing::new();
        listing.take(Reply::Names(vec![name("."), name("a")]));
        listing.take(Reply::Names(vec![]));
        assert!(listing.end.is_none(), "one empty batch is no end");
        listing.take(Reply::Names(vec![name("b")]));
        listing.take(Reply::Status(FX_EOF));
        // A server that starts the folder over, and one that answers out of order.
        listing.take(Reply::Names(vec![name("a"), name("c")]));
        listing.take(Reply::Status(4));
        let names: Vec<_> = listing.entries.iter().map(|(name, _)| name).collect();
        assert_eq!(names, ["a", "b", "c"].map(PathBuf::from).each_ref());
        assert!(matches!(listing.end, Some(Ok(()))));

        let mut endless = Listing::new();
        endless.take(Reply::Names(vec![]));
        endless.take(Reply::Names(vec![]));
        assert!(matches!(endless.end, Some(Ok(()))));

        let mut refused = Listing::new();
        refused.take(Reply::Status(4));
        assert!(matches!(refused.end, Some(Err(_))));
    }

    /// A server that sends the same names again and again, or new ones without
    /// end, stops the listing with a reason instead of holding it forever.
    #[test]
    fn a_listing_that_repeats_or_grows_without_end_is_given_up() {
        // One name a batch, the folder itself first, is no repeat.
        let mut one_by_one = Listing::new();
        for one in [".", "..", "a", "b"] {
            one_by_one.take(Reply::Names(vec![name(one)]));
        }
        one_by_one.take(Reply::Status(FX_EOF));
        assert!(matches!(one_by_one.end, Some(Ok(()))));
        assert_eq!(one_by_one.entries.len(), 2);

        // Only the folder itself, without end: 10,000 answers once never stopped.
        let mut itself = Listing::new();
        for _ in 0..10_000 {
            itself.take(Reply::Names(vec![name("."), name(".."), name("")]));
        }
        match &itself.end {
            Some(Err(e)) => assert_eq!(e.message(), ENDLESS),
            _ => panic!("the listing should stop"),
        }
        assert!(itself.entries.is_empty());

        let mut repeating = Listing::new();
        repeating.take(Reply::Names(vec![name("a"), name("b")]));
        repeating.take(Reply::Names(vec![name("a"), name("b")]));
        assert!(repeating.end.is_none(), "one batch seen already is no end");
        repeating.take(Reply::Names(vec![name("b"), name("a")]));
        match &repeating.end {
            Some(Err(e)) => assert_eq!(e.message(), ENDLESS),
            _ => panic!("the listing should stop"),
        }

        let mut growing = Listing {
            max: 3,
            ..Listing::new()
        };
        growing.take(Reply::Names(vec![name("a"), name("b"), name("c")]));
        assert!(growing.end.is_none());
        growing.take(Reply::Names(vec![name("d")]));
        match &growing.end {
            Some(Err(e)) => assert_eq!(e.message(), TOO_MANY),
            _ => panic!("the listing should stop"),
        }
        assert_eq!(Listing::new().max, 1_000_000);

        // One new name of 250 KB a batch: 2,000 batches once held 1,000 MB.
        let mut huge = Listing::new();
        let stat = name("a").1;
        for i in 0..2_000 {
            let long = PathBuf::from(format!("{i:06}{}", "x".repeat(250_000)));
            huge.take(Reply::Names(vec![(long, stat.clone())]));
            if huge.end.is_some() {
                break;
            }
        }
        match &huge.end {
            Some(Err(e)) => assert_eq!(e.message(), TOO_LONG),
            _ => panic!("the listing should stop"),
        }
        // What this side gave up on is not asked again one batch at a time.
        for why in [TOO_MANY, TOO_LONG, LISTING_CANCELLED] {
            assert!(!retried_one_at_a_time(&given_up(why)), "{why}");
        }
        assert!(retried_one_at_a_time(&given_up(ENDLESS)));
        assert!(retried_one_at_a_time(&Error::new(
            ErrorCode::SFTP(4),
            "Failure"
        )));
    }
}
