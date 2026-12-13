//! Unix (macOS & Linux) single-instance transport using `flock(LOCK_EX|LOCK_NB)` and a
//! `0700`-protected Unix domain socket with kernel peer-UID verification (PD-482).

use std::ffi::CString;
use std::io::{self, Read, Write};
use std::net::Shutdown;
use std::os::fd::{AsRawFd, FromRawFd, OwnedFd, RawFd};
use std::os::unix::ffi::OsStrExt;
use std::os::unix::net::{UnixListener, UnixStream};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

use super::{
    parse_frame_len, AcquireOutcome, Dispatcher, LaunchMessage, SingleInstanceGuard, ACK_BYTE,
    CLIENT_CONNECT_TIMEOUT, FRAME_HEADER_BYTES, IO_TIMEOUT,
};

/// `sockaddr_un.sun_path` capacity minus trailing NUL byte (104 on macOS, 108 on Linux).
#[cfg(target_os = "macos")]
const MAX_SUN_PATH_BYTES: usize = 103;
#[cfg(not(target_os = "macos"))]
const MAX_SUN_PATH_BYTES: usize = 107;

const LOCK_FILE_NAME: &str = "lock";
const SOCKET_FILE_NAME: &str = "s";
const WAKE_STOP_MASK: i16 = libc::POLLIN | libc::POLLHUP | libc::POLLERR | libc::POLLNVAL;

#[derive(Debug, Clone, PartialEq, Eq)]
struct EndpointDir {
    path: PathBuf,
    create_parents: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum DirError {
    TamperedOrPreempted,
    Io,
}

/// Pure Linux endpoint directory selection, compiled on all Unix platforms for unit tests.
///
/// Prefers `$XDG_RUNTIME_DIR/app/$FLATPAK_ID/co-si` (Flatpak) or `$XDG_RUNTIME_DIR/co-si`,
/// falling back to `/tmp/co-si-{uid}` when `XDG_RUNTIME_DIR` is unset.
#[cfg_attr(
    not(target_os = "linux"),
    allow(dead_code, reason = "Linux path policy; unit-tested on all Unix hosts")
)]
fn resolve_linux_dir(
    xdg_runtime_dir: Option<&str>,
    flatpak_id: Option<&str>,
    uid: libc::uid_t,
) -> EndpointDir {
    if let Some(runtime_dir) = xdg_runtime_dir.filter(|s| is_valid_abs_dir(s)) {
        let base = PathBuf::from(runtime_dir);
        if let Some(app_id) = flatpak_id.filter(|id| is_safe_component(id)) {
            return EndpointDir {
                path: base.join("app").join(app_id).join("co-si"),
                create_parents: true,
            };
        }
        return EndpointDir {
            path: base.join("co-si"),
            create_parents: false,
        };
    }
    EndpointDir {
        path: PathBuf::from(format!("/tmp/co-si-{uid}")),
        create_parents: false,
    }
}

fn is_valid_abs_dir(value: &str) -> bool {
    !value.is_empty() && !value.contains('\0') && Path::new(value).is_absolute()
}

fn is_safe_component(value: &str) -> bool {
    !value.is_empty()
        && value != "."
        && value != ".."
        && !value.contains('/')
        && !value.contains('\\')
        && !value.contains('\0')
}

#[cfg(target_os = "macos")]
fn default_endpoint_dir(_uid: libc::uid_t) -> Option<EndpointDir> {
    // macOS must use `confstr(_CS_DARWIN_USER_TEMP_DIR)` with no `/tmp` fallback.
    let base = darwin_user_temp_dir()?;
    Some(EndpointDir {
        path: base.join("co-si"),
        create_parents: false,
    })
}

#[cfg(target_os = "macos")]
fn darwin_user_temp_dir() -> Option<PathBuf> {
    // SAFETY: `confstr` with a null buffer and 0 length queries the required buffer size.
    let needed = unsafe { libc::confstr(libc::_CS_DARWIN_USER_TEMP_DIR, std::ptr::null_mut(), 0) };
    if needed == 0 || needed > 4096 {
        return None;
    }
    let mut buf = vec![0u8; needed];
    // SAFETY: `buf` has `needed` writable bytes and outlives the `confstr` call.
    let written = unsafe {
        libc::confstr(
            libc::_CS_DARWIN_USER_TEMP_DIR,
            buf.as_mut_ptr().cast::<libc::c_char>(),
            buf.len(),
        )
    };
    if written == 0 || written > buf.len() {
        return None;
    }
    let end = buf.iter().position(|&b| b == 0).unwrap_or(written);
    let raw = std::str::from_utf8(&buf[..end]).ok()?;
    let trimmed = raw.trim_end_matches('/');
    if !is_valid_abs_dir(trimmed) {
        return None;
    }
    Some(PathBuf::from(trimmed))
}

#[cfg(not(target_os = "macos"))]
fn default_endpoint_dir(uid: libc::uid_t) -> Option<EndpointDir> {
    let xdg = std::env::var("XDG_RUNTIME_DIR").ok();
    let flatpak = std::env::var("FLATPAK_ID").ok();
    Some(resolve_linux_dir(xdg.as_deref(), flatpak.as_deref(), uid))
}

fn current_euid() -> libc::uid_t {
    // SAFETY: `geteuid` takes no arguments and has no preconditions.
    unsafe { libc::geteuid() }
}

fn path_to_cstring(path: &Path) -> Result<CString, DirError> {
    CString::new(path.as_os_str().as_bytes()).map_err(|_| DirError::TamperedOrPreempted)
}

fn lstat_path(path: &Path) -> Result<Option<libc::stat>, DirError> {
    let c_path = path_to_cstring(path)?;
    // SAFETY: `libc::stat` is a plain C struct safe to zero-initialize before `lstat` writes it.
    let mut st: libc::stat = unsafe { std::mem::zeroed() };
    // SAFETY: `c_path` is NUL-terminated and `st` is valid writable storage.
    let rc = unsafe { libc::lstat(c_path.as_ptr(), &raw mut st) };
    if rc == 0 {
        return Ok(Some(st));
    }
    if io::Error::last_os_error().raw_os_error() == Some(libc::ENOENT) {
        Ok(None)
    } else {
        Err(DirError::Io)
    }
}

fn mkdir_0700(path: &Path) -> Result<(), DirError> {
    let c_path = path_to_cstring(path)?;
    // SAFETY: `c_path` is NUL-terminated.
    let rc = unsafe { libc::mkdir(c_path.as_ptr(), 0o700) };
    if rc == 0 {
        return Ok(());
    }
    if io::Error::last_os_error().raw_os_error() == Some(libc::EEXIST) {
        return Ok(());
    }
    Err(DirError::Io)
}

/// Ensures `dir` exists as a real `0700` directory owned by `uid` (never following symlinks and
/// never `chmod`-ing a pre-existing directory that failed ownership/permission checks).
fn ensure_secure_dir(endpoint: &EndpointDir, uid: libc::uid_t) -> Result<(), DirError> {
    if endpoint.create_parents {
        if let Some(parent) = endpoint.path.parent() {
            if let Some(grand) = parent.parent() {
                let _ = mkdir_0700(grand);
            }
            let _ = mkdir_0700(parent);
        }
    }
    let existed = lstat_path(&endpoint.path)?.is_some();
    if !existed {
        mkdir_0700(&endpoint.path)?;
    }
    let Some(st) = lstat_path(&endpoint.path)? else {
        return Err(DirError::Io);
    };
    let is_dir = (st.st_mode & libc::S_IFMT) == libc::S_IFDIR;
    let owner_ok = st.st_uid == uid;
    let perms = st.st_mode & 0o777;
    if !is_dir || !owner_ok || (perms & 0o077) != 0 || (perms & 0o700) != 0o700 {
        return Err(DirError::TamperedOrPreempted);
    }
    Ok(())
}

/// Opens the lock file without following symlinks and verifies it is a regular file owned by `uid`
/// with no group/other permissions.
fn open_lock_file(lock_path: &Path, uid: libc::uid_t) -> Result<OwnedFd, DirError> {
    let c_path = path_to_cstring(lock_path)?;
    // SAFETY: `c_path` is NUL-terminated; `open` with `O_CREAT` takes the mode argument.
    let raw = unsafe {
        libc::open(
            c_path.as_ptr(),
            libc::O_CREAT | libc::O_RDWR | libc::O_CLOEXEC | libc::O_NOFOLLOW,
            0o600 as libc::c_uint,
        )
    };
    if raw < 0 {
        return Err(DirError::TamperedOrPreempted);
    }
    // SAFETY: `raw` is a newly opened descriptor owned exclusively by this function.
    let fd = unsafe { OwnedFd::from_raw_fd(raw) };
    // SAFETY: `libc::stat` is plain C data written by `fstat`.
    let mut st: libc::stat = unsafe { std::mem::zeroed() };
    // SAFETY: `fd` is open and `st` is valid writable storage.
    if unsafe { libc::fstat(fd.as_raw_fd(), &raw mut st) } != 0 {
        return Err(DirError::Io);
    }
    let is_reg = (st.st_mode & libc::S_IFMT) == libc::S_IFREG;
    let owner_ok = st.st_uid == uid;
    let no_other_perms = (st.st_mode & 0o077) == 0;
    if !is_reg || !owner_ok || !no_other_perms {
        return Err(DirError::TamperedOrPreempted);
    }
    Ok(fd)
}

enum FlockResult {
    Acquired,
    Contended,
}

fn try_flock(fd: RawFd) -> io::Result<FlockResult> {
    // SAFETY: `fd` is a valid open file descriptor.
    if unsafe { libc::flock(fd, libc::LOCK_EX | libc::LOCK_NB) } == 0 {
        return Ok(FlockResult::Acquired);
    }
    let err = io::Error::last_os_error();
    if err.raw_os_error() == Some(libc::EWOULDBLOCK) || err.raw_os_error() == Some(libc::EAGAIN) {
        Ok(FlockResult::Contended)
    } else {
        Err(err)
    }
}

fn set_cloexec(fd: RawFd) -> io::Result<()> {
    // SAFETY: `fd` is an open descriptor.
    if unsafe { libc::fcntl(fd, libc::F_SETFD, libc::FD_CLOEXEC) } != 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(())
}

fn set_nonblocking(fd: RawFd) -> io::Result<()> {
    // SAFETY: `fd` is an open descriptor.
    let flags = unsafe { libc::fcntl(fd, libc::F_GETFL) };
    if flags < 0 {
        return Err(io::Error::last_os_error());
    }
    // SAFETY: `fd` is an open descriptor and `flags | O_NONBLOCK` preserves existing flags.
    if unsafe { libc::fcntl(fd, libc::F_SETFL, flags | libc::O_NONBLOCK) } != 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(())
}

fn make_wakeup_pipe() -> io::Result<(OwnedFd, OwnedFd)> {
    let mut fds: [RawFd; 2] = [-1; 2];
    // SAFETY: `fds` holds space for two file descriptors written by `pipe`.
    if unsafe { libc::pipe(fds.as_mut_ptr()) } != 0 {
        return Err(io::Error::last_os_error());
    }
    // SAFETY: both descriptors were just created by `pipe`.
    let read_fd = unsafe { OwnedFd::from_raw_fd(fds[0]) };
    // SAFETY: both descriptors were just created by `pipe`.
    let write_fd = unsafe { OwnedFd::from_raw_fd(fds[1]) };
    set_cloexec(read_fd.as_raw_fd())?;
    set_cloexec(write_fd.as_raw_fd())?;
    set_nonblocking(read_fd.as_raw_fd())?;
    set_nonblocking(write_fd.as_raw_fd())?;
    Ok((read_fd, write_fd))
}

#[cfg(target_os = "macos")]
fn verify_peer_uid(fd: RawFd, expected_uid: libc::uid_t) -> bool {
    let mut euid: libc::uid_t = libc::uid_t::MAX;
    let mut egid: libc::gid_t = libc::gid_t::MAX;
    // SAFETY: `fd` is a connected Unix domain socket and `euid`/`egid` are valid writable pointers.
    unsafe { libc::getpeereid(fd, &raw mut euid, &raw mut egid) == 0 && euid == expected_uid }
}

#[cfg(target_os = "linux")]
fn verify_peer_uid(fd: RawFd, expected_uid: libc::uid_t) -> bool {
    // SAFETY: `libc::ucred` is plain C data written by `getsockopt(SO_PEERCRED)`.
    let mut cred: libc::ucred = unsafe { std::mem::zeroed() };
    let mut len = std::mem::size_of::<libc::ucred>() as libc::socklen_t;
    // SAFETY: `fd` is a connected Unix domain socket; `cred` and `len` match `SO_PEERCRED`.
    let rc = unsafe {
        libc::getsockopt(
            fd,
            libc::SOL_SOCKET,
            libc::SO_PEERCRED,
            (&raw mut cred).cast::<libc::c_void>(),
            &raw mut len,
        )
    };
    rc == 0 && len as usize == std::mem::size_of::<libc::ucred>() && cred.uid == expected_uid
}

#[cfg(not(any(target_os = "macos", target_os = "linux")))]
fn verify_peer_uid(_fd: RawFd, _expected_uid: libc::uid_t) -> bool {
    false
}

fn verify_socket_inode(socket_path: &Path, uid: libc::uid_t) -> Result<bool, DirError> {
    let Some(st) = lstat_path(socket_path)? else {
        return Ok(false);
    };
    let is_sock = (st.st_mode & libc::S_IFMT) == libc::S_IFSOCK;
    if !is_sock || st.st_uid != uid {
        return Err(DirError::TamperedOrPreempted);
    }
    Ok(true)
}

fn unlink_path(path: &Path) {
    if let Ok(c_path) = path_to_cstring(path) {
        // SAFETY: `c_path` is NUL-terminated.
        unsafe {
            libc::unlink(c_path.as_ptr());
        }
    }
}

fn chmod_0600(path: &Path) {
    if let Ok(c_path) = path_to_cstring(path) {
        // SAFETY: `c_path` is NUL-terminated.
        unsafe {
            libc::chmod(c_path.as_ptr(), 0o600);
        }
    }
}

/// Waits until `stream_fd` is readable or `wake_read` signals shutdown, bounded by `deadline`.
fn poll_readable(
    stream_fd: RawFd,
    wake_read: Option<RawFd>,
    stop: Option<&AtomicBool>,
    deadline: Instant,
) -> io::Result<()> {
    loop {
        if stop.is_some_and(|flag| flag.load(Ordering::Acquire)) {
            return Err(io::Error::new(
                io::ErrorKind::ConnectionAborted,
                "single_instance: server shutting down",
            ));
        }
        let now = Instant::now();
        if now >= deadline {
            return Err(io::Error::new(io::ErrorKind::TimedOut, "read deadline"));
        }
        let rem_ms = i32::try_from(deadline.saturating_duration_since(now).as_millis())
            .unwrap_or(i32::MAX)
            .max(1);
        let mut fds = [
            libc::pollfd {
                fd: stream_fd,
                events: libc::POLLIN,
                revents: 0,
            },
            libc::pollfd {
                fd: wake_read.unwrap_or(-1),
                events: libc::POLLIN,
                revents: 0,
            },
        ];
        let nfds: libc::nfds_t = if wake_read.is_some() { 2 } else { 1 };
        // SAFETY: `fds` holds `nfds` valid open file descriptors (`1` or `2`).
        let ready = unsafe { libc::poll(fds.as_mut_ptr(), nfds, rem_ms) };
        if ready < 0 {
            let err = io::Error::last_os_error();
            if err.kind() == io::ErrorKind::Interrupted {
                continue;
            }
            return Err(err);
        }
        if ready == 0 {
            return Err(io::Error::new(io::ErrorKind::TimedOut, "read deadline"));
        }
        if stop.is_some_and(|flag| flag.load(Ordering::Acquire))
            || (nfds == 2 && (fds[1].revents & WAKE_STOP_MASK) != 0)
        {
            return Err(io::Error::new(
                io::ErrorKind::ConnectionAborted,
                "single_instance: server shutting down",
            ));
        }
        if (fds[0].revents & libc::POLLNVAL) != 0 {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "single_instance: invalid stream descriptor",
            ));
        }
        if (fds[0].revents & (libc::POLLIN | libc::POLLHUP | libc::POLLERR)) != 0 {
            return Ok(());
        }
    }
}

/// Reads exactly `buf.len()` bytes before `deadline`, polling `wake_read` (when supplied by the
/// server) so shutdown cancels even a stalled slowloris peer immediately.
fn read_exact_deadline(
    stream: &mut UnixStream,
    buf: &mut [u8],
    deadline: Instant,
    wake_read: Option<RawFd>,
    stop: Option<&AtomicBool>,
) -> io::Result<()> {
    let mut offset = 0;
    while offset < buf.len() {
        poll_readable(stream.as_raw_fd(), wake_read, stop, deadline)?;
        match stream.read(&mut buf[offset..]) {
            Ok(0) => return Err(io::Error::new(io::ErrorKind::UnexpectedEof, "eof")),
            Ok(n) => offset += n,
            Err(err) if err.kind() == io::ErrorKind::Interrupted => {}
            Err(err) if err.kind() == io::ErrorKind::WouldBlock => {}
            Err(err) => return Err(err),
        }
    }
    Ok(())
}

fn handle_client(
    mut stream: UnixStream,
    expected_uid: libc::uid_t,
    io_timeout: Duration,
    wake_read: RawFd,
    stop: &AtomicBool,
    dispatcher: &Dispatcher,
) {
    let _ = set_cloexec(stream.as_raw_fd());
    if !verify_peer_uid(stream.as_raw_fd(), expected_uid) {
        return;
    }
    if stream.set_nonblocking(true).is_err() {
        return;
    }
    let deadline = Instant::now() + io_timeout;
    let mut header = [0u8; FRAME_HEADER_BYTES];
    if read_exact_deadline(
        &mut stream,
        &mut header,
        deadline,
        Some(wake_read),
        Some(stop),
    )
    .is_err()
    {
        return;
    }
    let Ok(len) = parse_frame_len(header) else {
        return;
    };
    let mut body = vec![0u8; len];
    if read_exact_deadline(
        &mut stream,
        &mut body,
        deadline,
        Some(wake_read),
        Some(stop),
    )
    .is_err()
    {
        return;
    }
    let Ok(msg) = LaunchMessage::decode_payload(&body) else {
        return;
    };
    if stop.load(Ordering::Acquire) || stream.set_nonblocking(false).is_err() {
        return;
    }
    let _ = stream.set_write_timeout(Some(io_timeout));
    if stream.write_all(&[ACK_BYTE]).is_err() {
        return;
    }
    let _ = stream.flush();
    let _ = stream.shutdown(Shutdown::Write);
    drop(stream);
    dispatcher.emit(msg);
}

pub(crate) struct UnixServer {
    stop: Arc<AtomicBool>,
    wake_write: OwnedFd,
    thread: Option<JoinHandle<()>>,
    socket_path: PathBuf,
    // Held until Drop finishes unlinking the socket so no new primary can race cleanup.
    _lock_fd: OwnedFd,
}

impl Drop for UnixServer {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Release);
        let byte: u8 = 1;
        // SAFETY: `wake_write` is a valid non-blocking pipe write end and `byte` lives across the call.
        unsafe {
            libc::write(
                self.wake_write.as_raw_fd(),
                (&raw const byte).cast::<libc::c_void>(),
                1,
            );
        }
        if let Some(handle) = self.thread.take() {
            let _ = handle.join();
        }
        unlink_path(&self.socket_path);
    }
}

const ACCEPT_ERROR_BACKOFF_MS: u64 = 50;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum AcceptPollAction {
    /// Stop the accept loop because shutdown was signaled or a monitored fd hit an error/hangup.
    Stop,
    /// Listener socket is readable; drain pending connections.
    Accept,
    /// Neither stop nor readable (spurious wakeup); keep polling.
    Continue,
}

fn classify_accept_poll_revents(listener_revents: i16, wake_revents: i16) -> AcceptPollAction {
    const LISTENER_FATAL_MASK: i16 = libc::POLLERR | libc::POLLHUP | libc::POLLNVAL;
    if (wake_revents & WAKE_STOP_MASK) != 0 || (listener_revents & LISTENER_FATAL_MASK) != 0 {
        AcceptPollAction::Stop
    } else if (listener_revents & libc::POLLIN) != 0 {
        AcceptPollAction::Accept
    } else {
        AcceptPollAction::Continue
    }
}

/// Waits briefly on `wake_read` after a non-`WouldBlock` `accept()` error (such as `EMFILE`) so a
/// persistently readable listener socket cannot spin the CPU while still waking immediately on
/// shutdown. Returns `true` when shutdown was signaled or the wakeup pipe became unusable.
fn wait_accept_error_backoff(wake_read: RawFd, stop: &AtomicBool, backoff_ms: u64) -> bool {
    let deadline = Instant::now() + Duration::from_millis(backoff_ms);
    loop {
        if stop.load(Ordering::Acquire) {
            return true;
        }
        let now = Instant::now();
        if now >= deadline {
            return false;
        }
        let rem_ms = i32::try_from(deadline.saturating_duration_since(now).as_millis())
            .unwrap_or(i32::MAX)
            .max(1);
        let mut wake_fd = libc::pollfd {
            fd: wake_read,
            events: libc::POLLIN,
            revents: 0,
        };
        // SAFETY: `wake_fd` holds a valid open pipe read descriptor with count 1.
        let ready = unsafe { libc::poll(&raw mut wake_fd, 1, rem_ms) };
        if ready < 0 {
            if io::Error::last_os_error().kind() == io::ErrorKind::Interrupted {
                continue;
            }
            return true;
        }
        if stop.load(Ordering::Acquire) || (wake_fd.revents & WAKE_STOP_MASK) != 0 {
            return true;
        }
        if ready == 0 {
            return false;
        }
    }
}

fn run_accept_loop(
    listener: UnixListener,
    wake_read: OwnedFd,
    stop: Arc<AtomicBool>,
    expected_uid: libc::uid_t,
    io_timeout: Duration,
    dispatcher: Arc<Dispatcher>,
) {
    let mut fds = [
        libc::pollfd {
            fd: listener.as_raw_fd(),
            events: libc::POLLIN,
            revents: 0,
        },
        libc::pollfd {
            fd: wake_read.as_raw_fd(),
            events: libc::POLLIN,
            revents: 0,
        },
    ];
    while !stop.load(Ordering::Acquire) {
        fds[0].revents = 0;
        fds[1].revents = 0;
        // SAFETY: `fds` contains two valid open descriptors and has length 2.
        let ready = unsafe { libc::poll(fds.as_mut_ptr(), 2, -1) };
        if ready < 0 {
            if io::Error::last_os_error().kind() == io::ErrorKind::Interrupted {
                continue;
            }
            break;
        }
        if stop.load(Ordering::Acquire) {
            break;
        }
        match classify_accept_poll_revents(fds[0].revents, fds[1].revents) {
            AcceptPollAction::Stop => break,
            AcceptPollAction::Continue => continue,
            AcceptPollAction::Accept => {}
        }
        loop {
            if stop.load(Ordering::Acquire) {
                break;
            }
            match listener.accept() {
                Ok((stream, _)) => handle_client(
                    stream,
                    expected_uid,
                    io_timeout,
                    wake_read.as_raw_fd(),
                    &stop,
                    &dispatcher,
                ),
                Err(err) if err.kind() == io::ErrorKind::WouldBlock => break,
                Err(err) if err.kind() == io::ErrorKind::Interrupted => continue,
                Err(_) => {
                    if wait_accept_error_backoff(
                        wake_read.as_raw_fd(),
                        &stop,
                        ACCEPT_ERROR_BACKOFF_MS,
                    ) {
                        return;
                    }
                    break;
                }
            }
        }
    }
}

enum SendAttempt {
    Delivered,
    Tampered,
    Transient(String),
}

fn try_send_once(
    socket_path: &Path,
    uid: libc::uid_t,
    frame: &[u8],
    io_timeout: Duration,
) -> SendAttempt {
    match verify_socket_inode(socket_path, uid) {
        Ok(false) => {
            return SendAttempt::Transient("single_instance: socket did not appear in time".into());
        }
        Err(DirError::TamperedOrPreempted) => return SendAttempt::Tampered,
        Err(DirError::Io) => {
            return SendAttempt::Transient("single_instance: socket lstat failed".into());
        }
        Ok(true) => {}
    }
    let mut stream = match UnixStream::connect(socket_path) {
        Ok(stream) => stream,
        Err(err) => return SendAttempt::Transient(format!("single_instance: connect: {err}")),
    };
    let _ = set_cloexec(stream.as_raw_fd());
    if !verify_peer_uid(stream.as_raw_fd(), uid) {
        return SendAttempt::Tampered;
    }
    if let Err(err) = stream.set_write_timeout(Some(io_timeout)) {
        return SendAttempt::Transient(format!("single_instance: set_write_timeout: {err}"));
    }
    if let Err(err) = stream.write_all(frame).and_then(|()| stream.flush()) {
        return SendAttempt::Transient(format!("single_instance: write: {err}"));
    }
    if let Err(err) = stream.set_nonblocking(true) {
        return SendAttempt::Transient(format!("single_instance: set_nonblocking: {err}"));
    }
    let mut ack = [0u8; 1];
    if let Err(err) = read_exact_deadline(
        &mut stream,
        &mut ack,
        Instant::now() + io_timeout,
        None,
        None,
    ) {
        return SendAttempt::Transient(format!("single_instance: ack read: {err}"));
    }
    if ack[0] != ACK_BYTE {
        return SendAttempt::Transient("single_instance: invalid ack byte".to_string());
    }
    SendAttempt::Delivered
}

fn acquire_at(
    endpoint: &EndpointDir,
    msg: LaunchMessage,
    connect_timeout: Duration,
    io_timeout: Duration,
) -> Result<AcquireOutcome, String> {
    let uid = current_euid();
    match ensure_secure_dir(endpoint, uid) {
        Ok(()) => {}
        Err(DirError::TamperedOrPreempted) => return Ok(AcquireOutcome::Isolated),
        Err(DirError::Io) => return Err("single_instance: failed to prepare directory".to_string()),
    }
    let lock_path = endpoint.path.join(LOCK_FILE_NAME);
    let socket_path = endpoint.path.join(SOCKET_FILE_NAME);
    if socket_path.as_os_str().as_bytes().len() > MAX_SUN_PATH_BYTES {
        return Err("single_instance: socket path exceeds sun_path limit".to_string());
    }
    let lock_fd = match open_lock_file(&lock_path, uid) {
        Ok(fd) => fd,
        Err(DirError::TamperedOrPreempted) => return Ok(AcquireOutcome::Isolated),
        Err(DirError::Io) => return Err("single_instance: failed to open lock file".to_string()),
    };

    let deadline = Instant::now() + connect_timeout;
    let mut backoff = Duration::from_millis(20);
    let mut cached_frame: Option<Vec<u8>> = None;

    loop {
        match try_flock(lock_fd.as_raw_fd()) {
            Ok(FlockResult::Acquired) => {
                return start_primary(lock_fd, socket_path, uid, io_timeout);
            }
            Err(err) => return Err(format!("single_instance: flock: {err}")),
            Ok(FlockResult::Contended) => {
                let frame = match &cached_frame {
                    Some(existing) => existing.as_slice(),
                    None => cached_frame.insert(msg.encode_frame()?).as_slice(),
                };
                match try_send_once(&socket_path, uid, frame, io_timeout) {
                    SendAttempt::Delivered => return Ok(AcquireOutcome::SecondaryHandled),
                    SendAttempt::Tampered => return Ok(AcquireOutcome::Isolated),
                    SendAttempt::Transient(reason) => {
                        let rem = deadline.saturating_duration_since(Instant::now());
                        if rem.is_zero() {
                            if matches!(try_flock(lock_fd.as_raw_fd()), Ok(FlockResult::Acquired)) {
                                return start_primary(lock_fd, socket_path, uid, io_timeout);
                            }
                            return Err(reason);
                        }
                        thread::sleep(backoff.min(rem));
                        backoff = (backoff * 2).min(Duration::from_millis(100));
                    }
                }
            }
        }
    }
}

fn start_primary(
    lock_fd: OwnedFd,
    socket_path: PathBuf,
    uid: libc::uid_t,
    io_timeout: Duration,
) -> Result<AcquireOutcome, String> {
    match verify_socket_inode(&socket_path, uid) {
        Ok(true) => unlink_path(&socket_path),
        Ok(false) => {}
        Err(_) => return Ok(AcquireOutcome::Isolated),
    }
    let listener =
        UnixListener::bind(&socket_path).map_err(|err| format!("single_instance: bind: {err}"))?;
    chmod_0600(&socket_path);
    let init = (|| -> Result<(UnixServer, Arc<Dispatcher>), String> {
        set_cloexec(listener.as_raw_fd())
            .map_err(|err| format!("single_instance: cloexec: {err}"))?;
        listener
            .set_nonblocking(true)
            .map_err(|err| format!("single_instance: nonblocking: {err}"))?;
        let (wake_read, wake_write) =
            make_wakeup_pipe().map_err(|err| format!("single_instance: pipe: {err}"))?;
        let stop = Arc::new(AtomicBool::new(false));
        let dispatcher = Arc::new(Dispatcher::new());
        let thread_stop = Arc::clone(&stop);
        let thread_dispatcher = Arc::clone(&dispatcher);
        let thread = thread::Builder::new()
            .name("single-instance".to_string())
            .spawn(move || {
                run_accept_loop(
                    listener,
                    wake_read,
                    thread_stop,
                    uid,
                    io_timeout,
                    thread_dispatcher,
                );
            })
            .map_err(|err| format!("single_instance: spawn: {err}"))?;
        Ok((
            UnixServer {
                stop,
                wake_write,
                thread: Some(thread),
                socket_path: socket_path.clone(),
                _lock_fd: lock_fd,
            },
            dispatcher,
        ))
    })();
    match init {
        Ok((server, dispatcher)) => Ok(AcquireOutcome::Primary(SingleInstanceGuard::new(
            server, dispatcher,
        ))),
        Err(err) => {
            unlink_path(&socket_path);
            Err(err)
        }
    }
}

pub(crate) fn acquire_default(msg: LaunchMessage) -> AcquireOutcome {
    let uid = current_euid();
    let Some(endpoint) = default_endpoint_dir(uid) else {
        eprintln!("single_instance: platform temp directory unavailable; running isolated");
        return AcquireOutcome::Isolated;
    };
    match acquire_at(&endpoint, msg, CLIENT_CONNECT_TIMEOUT, IO_TIMEOUT) {
        Ok(outcome) => outcome,
        Err(err) => {
            eprintln!("{err}; running isolated");
            AcquireOutcome::Isolated
        }
    }
}

#[cfg(test)]
#[path = "unix_tests.rs"]
mod tests;
