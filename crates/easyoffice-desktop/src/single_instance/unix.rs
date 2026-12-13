//! Unix (macOS & Linux) single-instance transport using `flock(LOCK_EX|LOCK_NB)` and a
//! `0700`-protected Unix domain socket with kernel peer-UID verification (PD-478).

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
/// Prefers `$XDG_RUNTIME_DIR/app/$FLATPAK_ID/eo-si` (Flatpak) or `$XDG_RUNTIME_DIR/eo-si`,
/// falling back to `/tmp/eo-si-{uid}` when `XDG_RUNTIME_DIR` is unset.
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
                path: base.join("app").join(app_id).join("eo-si"),
                create_parents: true,
            };
        }
        return EndpointDir {
            path: base.join("eo-si"),
            create_parents: false,
        };
    }
    EndpointDir {
        path: PathBuf::from(format!("/tmp/eo-si-{uid}")),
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
        path: base.join("eo-si"),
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

/// Reads exactly `buf.len()` bytes before `deadline`, adjusting `SO_RCVTIMEO` per chunk so a
/// slowloris peer cannot stretch a single connection past the total deadline.
fn read_exact_deadline(
    stream: &mut UnixStream,
    buf: &mut [u8],
    deadline: Instant,
) -> io::Result<()> {
    let mut offset = 0;
    while offset < buf.len() {
        let now = Instant::now();
        if now >= deadline {
            return Err(io::Error::new(io::ErrorKind::TimedOut, "read deadline"));
        }
        stream.set_read_timeout(Some(deadline.saturating_duration_since(now)))?;
        match stream.read(&mut buf[offset..]) {
            Ok(0) => return Err(io::Error::new(io::ErrorKind::UnexpectedEof, "eof")),
            Ok(n) => offset += n,
            Err(err) if err.kind() == io::ErrorKind::Interrupted => {}
            Err(err) => return Err(err),
        }
    }
    Ok(())
}

fn handle_client(
    mut stream: UnixStream,
    expected_uid: libc::uid_t,
    io_timeout: Duration,
    dispatcher: &Dispatcher,
) {
    let _ = set_cloexec(stream.as_raw_fd());
    if !verify_peer_uid(stream.as_raw_fd(), expected_uid) {
        return;
    }
    if stream.set_nonblocking(false).is_err() {
        return;
    }
    let deadline = Instant::now() + io_timeout;
    let mut header = [0u8; FRAME_HEADER_BYTES];
    if read_exact_deadline(&mut stream, &mut header, deadline).is_err() {
        return;
    }
    let Ok(len) = parse_frame_len(header) else {
        return;
    };
    let mut body = vec![0u8; len];
    if read_exact_deadline(&mut stream, &mut body, deadline).is_err() {
        return;
    }
    let Ok(msg) = LaunchMessage::decode_payload(&body) else {
        return;
    };
    let _ = stream.set_write_timeout(Some(io_timeout));
    let _ = stream.write_all(&[ACK_BYTE]);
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
        if stop.load(Ordering::Acquire) || (fds[1].revents & (libc::POLLIN | libc::POLLHUP)) != 0 {
            break;
        }
        if (fds[0].revents & libc::POLLIN) != 0 {
            loop {
                if stop.load(Ordering::Acquire) {
                    break;
                }
                match listener.accept() {
                    Ok((stream, _)) => handle_client(stream, expected_uid, io_timeout, &dispatcher),
                    Err(err) if err.kind() == io::ErrorKind::WouldBlock => break,
                    Err(err) if err.kind() == io::ErrorKind::Interrupted => continue,
                    Err(_) => break,
                }
            }
        }
    }
}

fn send_to_primary(
    socket_path: &Path,
    uid: libc::uid_t,
    frame: &[u8],
    connect_timeout: Duration,
    io_timeout: Duration,
) -> Result<(), String> {
    let deadline = Instant::now() + connect_timeout;
    let mut backoff = Duration::from_millis(20);
    loop {
        match verify_socket_inode(socket_path, uid) {
            Ok(true) => match UnixStream::connect(socket_path) {
                Ok(mut stream) => {
                    let _ = set_cloexec(stream.as_raw_fd());
                    if !verify_peer_uid(stream.as_raw_fd(), uid) {
                        return Err("single_instance: peer UID mismatch".to_string());
                    }
                    stream
                        .set_write_timeout(Some(io_timeout))
                        .map_err(|err| format!("single_instance: set_write_timeout: {err}"))?;
                    stream
                        .set_read_timeout(Some(io_timeout))
                        .map_err(|err| format!("single_instance: set_read_timeout: {err}"))?;
                    stream
                        .write_all(frame)
                        .and_then(|()| stream.flush())
                        .map_err(|err| format!("single_instance: write: {err}"))?;
                    let mut ack = [0u8; 1];
                    read_exact_deadline(&mut stream, &mut ack, Instant::now() + io_timeout)
                        .map_err(|err| format!("single_instance: ack read: {err}"))?;
                    if ack[0] != ACK_BYTE {
                        return Err("single_instance: invalid ack byte".to_string());
                    }
                    return Ok(());
                }
                Err(err) => {
                    if Instant::now() >= deadline {
                        return Err(format!("single_instance: connect timed out: {err}"));
                    }
                }
            },
            Ok(false) => {
                if Instant::now() >= deadline {
                    return Err("single_instance: socket did not appear in time".to_string());
                }
            }
            Err(_) => {
                return Err("single_instance: socket inode verification failed".to_string());
            }
        }
        let sleep_for = backoff.min(deadline.saturating_duration_since(Instant::now()));
        if sleep_for.is_zero() {
            return Err("single_instance: connect deadline expired".to_string());
        }
        thread::sleep(sleep_for);
        backoff = (backoff * 2).min(Duration::from_millis(100));
    }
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
    match try_flock(lock_fd.as_raw_fd()) {
        Ok(FlockResult::Acquired) => start_primary(lock_fd, socket_path, uid, io_timeout),
        Ok(FlockResult::Contended) => {
            let frame = msg.encode_frame()?;
            match send_to_primary(&socket_path, uid, &frame, connect_timeout, io_timeout) {
                Ok(()) => Ok(AcquireOutcome::SecondaryHandled),
                Err(first_err) => {
                    // Zombie recovery: if the previous holder exited during our retry window,
                    // claim the lock now instead of failing.
                    if matches!(try_flock(lock_fd.as_raw_fd()), Ok(FlockResult::Acquired)) {
                        start_primary(lock_fd, socket_path, uid, io_timeout)
                    } else {
                        Err(first_err)
                    }
                }
            }
        }
        Err(err) => Err(format!("single_instance: flock: {err}")),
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
    set_cloexec(listener.as_raw_fd()).map_err(|err| format!("single_instance: cloexec: {err}"))?;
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
    let server = UnixServer {
        stop,
        wake_write,
        thread: Some(thread),
        socket_path,
        _lock_fd: lock_fd,
    };
    Ok(AcquireOutcome::Primary(SingleInstanceGuard::new(
        server, dispatcher,
    )))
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
mod tests {
    use super::*;
    use std::os::unix::fs::PermissionsExt;
    use std::sync::{Barrier, Mutex};

    fn test_endpoint(temp: &tempfile::TempDir) -> EndpointDir {
        EndpointDir {
            path: temp.path().join("eo-si"),
            create_parents: false,
        }
    }

    fn short_temp_dir() -> tempfile::TempDir {
        // Keep test paths short so macOS 104-byte `sun_path` is never exceeded.
        tempfile::Builder::new()
            .prefix("eo-")
            .tempdir_in("/tmp")
            .unwrap()
    }

    #[test]
    fn linux_endpoint_resolution_covers_xdg_flatpak_and_tmp_fallback() {
        assert_eq!(
            resolve_linux_dir(Some("/run/user/1000"), None, 1000),
            EndpointDir {
                path: PathBuf::from("/run/user/1000/eo-si"),
                create_parents: false,
            }
        );
        assert_eq!(
            resolve_linux_dir(
                Some("/run/user/1000"),
                Some("io.github.AquilaXk.EasyOffice"),
                1000
            ),
            EndpointDir {
                path: PathBuf::from("/run/user/1000/app/io.github.AquilaXk.EasyOffice/eo-si"),
                create_parents: true,
            }
        );
        // Path-traversal FLATPAK_ID is ignored rather than escaping XDG_RUNTIME_DIR.
        assert_eq!(
            resolve_linux_dir(Some("/run/user/1000"), Some("../escape"), 1000),
            EndpointDir {
                path: PathBuf::from("/run/user/1000/eo-si"),
                create_parents: false,
            }
        );
        assert_eq!(
            resolve_linux_dir(None, None, 1000),
            EndpointDir {
                path: PathBuf::from("/tmp/eo-si-1000"),
                create_parents: false,
            }
        );
        assert_eq!(
            resolve_linux_dir(Some("relative/path"), None, 1000),
            EndpointDir {
                path: PathBuf::from("/tmp/eo-si-1000"),
                create_parents: false,
            }
        );
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn macos_endpoint_uses_darwin_user_temp_dir_and_never_tmp() {
        let ep = default_endpoint_dir(current_euid()).expect("darwin temp dir");
        assert!(!ep.path.starts_with("/tmp"));
        assert!(ep.path.ends_with("eo-si"));
    }

    #[test]
    fn multi_instance_contention_elects_one_primary_and_delivers_all_secondaries() {
        let temp = short_temp_dir();
        let endpoint = test_endpoint(&temp);
        let workers = 8usize;
        let barrier = Arc::new(Barrier::new(workers));
        let primaries = Arc::new(Mutex::new(Vec::<SingleInstanceGuard>::new()));
        let secondaries = Arc::new(std::sync::atomic::AtomicUsize::new(0));

        let mut handles = Vec::new();
        for idx in 0..workers {
            let ep = endpoint.clone();
            let b = Arc::clone(&barrier);
            let p = Arc::clone(&primaries);
            let s = Arc::clone(&secondaries);
            handles.push(thread::spawn(move || {
                let msg = LaunchMessage {
                    args: vec!["EasyOffice".into(), format!("doc-{idx}.docx")],
                    cwd: Some("/work".into()),
                    activation_token: Some(format!("tok-{idx}")),
                };
                b.wait();
                match acquire_at(&ep, msg, CLIENT_CONNECT_TIMEOUT, IO_TIMEOUT).unwrap() {
                    AcquireOutcome::Primary(guard) => p.lock().unwrap().push(guard),
                    AcquireOutcome::SecondaryHandled => {
                        s.fetch_add(1, Ordering::SeqCst);
                    }
                    AcquireOutcome::Isolated => panic!("unexpected isolation"),
                }
            }));
        }
        for h in handles {
            h.join().unwrap();
        }
        assert_eq!(primaries.lock().unwrap().len(), 1);
        assert_eq!(secondaries.load(Ordering::SeqCst), workers - 1);

        let received = Arc::new(Mutex::new(Vec::new()));
        let sink = Arc::clone(&received);
        primaries.lock().unwrap()[0].attach(move |msg| {
            sink.lock().unwrap().push(msg);
        });
        assert_eq!(received.lock().unwrap().len(), workers - 1);

        // Cross-thread shutdown releases lock cleanly so a fresh primary can immediately acquire.
        let guard = primaries.lock().unwrap().pop().unwrap();
        thread::spawn(move || drop(guard)).join().unwrap();
        let next = acquire_at(
            &endpoint,
            LaunchMessage {
                args: vec!["EasyOffice".into()],
                cwd: None,
                activation_token: None,
            },
            CLIENT_CONNECT_TIMEOUT,
            IO_TIMEOUT,
        )
        .unwrap();
        assert!(matches!(next, AcquireOutcome::Primary(_)));
    }

    #[test]
    fn burst_secondaries_stale_socket_recovery_and_oversized_payload_rejection() {
        let temp = short_temp_dir();
        let endpoint = test_endpoint(&temp);

        // Simulate a stale/zombie socket left behind with no lock holder.
        std::fs::create_dir_all(&endpoint.path).unwrap();
        std::fs::set_permissions(&endpoint.path, std::fs::Permissions::from_mode(0o700)).unwrap();
        let stale_sock = endpoint.path.join(SOCKET_FILE_NAME);
        let stale_listener = UnixListener::bind(&stale_sock).unwrap();
        drop(stale_listener);
        assert!(stale_sock.exists());

        let guard = match acquire_at(
            &endpoint,
            LaunchMessage {
                args: vec!["EasyOffice".into()],
                cwd: None,
                activation_token: None,
            },
            CLIENT_CONNECT_TIMEOUT,
            IO_TIMEOUT,
        )
        .unwrap()
        {
            AcquireOutcome::Primary(g) => g,
            _ => panic!("expected primary recovery over stale socket"),
        };

        let received = Arc::new(Mutex::new(Vec::new()));
        let sink = Arc::clone(&received);
        guard.attach(move |msg| sink.lock().unwrap().push(msg.args[1].clone()));

        // Oversized (>64 KiB) raw frame is rejected with no ACK and leaves the server healthy.
        {
            let mut bad = UnixStream::connect(&stale_sock).unwrap();
            bad.set_read_timeout(Some(IO_TIMEOUT)).unwrap();
            let oversized_len = (super::super::MAX_PAYLOAD_BYTES as u32) + 1;
            bad.write_all(&oversized_len.to_le_bytes()).unwrap();
            let mut ack = [0u8; 1];
            assert!(
                bad.read_exact(&mut ack).is_err(),
                "oversized payload must not be ACKed"
            );
        }

        // Slow/truncated client writing only 2 header bytes times out without blocking later launches.
        {
            let short_temp = short_temp_dir();
            let short_ep = test_endpoint(&short_temp);
            let short_timeout = Duration::from_millis(80);
            let short_guard = match acquire_at(
                &short_ep,
                LaunchMessage {
                    args: vec!["EasyOffice".into()],
                    cwd: None,
                    activation_token: None,
                },
                CLIENT_CONNECT_TIMEOUT,
                short_timeout,
            )
            .unwrap()
            {
                AcquireOutcome::Primary(g) => g,
                _ => panic!("expected primary"),
            };
            let mut stalled = UnixStream::connect(short_ep.path.join(SOCKET_FILE_NAME)).unwrap();
            stalled.write_all(&[0x04, 0x00]).unwrap();
            let mut ack = [0u8; 1];
            assert!(
                stalled.read_exact(&mut ack).is_err(),
                "stalled partial client must be closed on I/O timeout"
            );
            let next = acquire_at(
                &short_ep,
                LaunchMessage {
                    args: vec!["EasyOffice".into(), "after-stall.docx".into()],
                    cwd: None,
                    activation_token: None,
                },
                CLIENT_CONNECT_TIMEOUT,
                short_timeout,
            )
            .unwrap();
            assert!(matches!(next, AcquireOutcome::SecondaryHandled));
            drop(short_guard);
        }

        // Burst of 20 rapid secondary connections all succeed after the rejected malicious client.
        for idx in 0..20 {
            let outcome = acquire_at(
                &endpoint,
                LaunchMessage {
                    args: vec!["EasyOffice".into(), format!("burst-{idx}.hwpx")],
                    cwd: Some("/docs".into()),
                    activation_token: None,
                },
                CLIENT_CONNECT_TIMEOUT,
                IO_TIMEOUT,
            )
            .unwrap();
            assert!(matches!(outcome, AcquireOutcome::SecondaryHandled));
        }
        assert_eq!(received.lock().unwrap().len(), 20);
        drop(guard);
    }

    #[test]
    fn tampered_permissions_and_symlink_fail_closed_into_isolation() {
        let temp = short_temp_dir();

        // 1. World-writable directory (0777) -> Isolated, permissions untouched.
        let bad_perms_dir = temp.path().join("bad-perms");
        std::fs::create_dir(&bad_perms_dir).unwrap();
        std::fs::set_permissions(&bad_perms_dir, std::fs::Permissions::from_mode(0o777)).unwrap();
        let outcome = acquire_at(
            &EndpointDir {
                path: bad_perms_dir.clone(),
                create_parents: false,
            },
            LaunchMessage {
                args: vec!["EasyOffice".into()],
                cwd: None,
                activation_token: None,
            },
            CLIENT_CONNECT_TIMEOUT,
            IO_TIMEOUT,
        )
        .unwrap();
        assert!(matches!(outcome, AcquireOutcome::Isolated));
        assert_eq!(
            std::fs::symlink_metadata(&bad_perms_dir)
                .unwrap()
                .permissions()
                .mode()
                & 0o777,
            0o777,
            "preempted directory must not be mutated"
        );

        // 2. Symlink in place of endpoint directory -> Isolated.
        let real_target = temp.path().join("real");
        std::fs::create_dir(&real_target).unwrap();
        std::fs::set_permissions(&real_target, std::fs::Permissions::from_mode(0o700)).unwrap();
        let sym_dir = temp.path().join("sym-dir");
        std::os::unix::fs::symlink(&real_target, &sym_dir).unwrap();
        let outcome = acquire_at(
            &EndpointDir {
                path: sym_dir,
                create_parents: false,
            },
            LaunchMessage {
                args: vec!["EasyOffice".into()],
                cwd: None,
                activation_token: None,
            },
            CLIENT_CONNECT_TIMEOUT,
            IO_TIMEOUT,
        )
        .unwrap();
        assert!(matches!(outcome, AcquireOutcome::Isolated));

        // 3. Symlink in place of lock file -> Isolated (`O_NOFOLLOW`).
        let sym_lock_dir = temp.path().join("sym-lock");
        std::fs::create_dir(&sym_lock_dir).unwrap();
        std::fs::set_permissions(&sym_lock_dir, std::fs::Permissions::from_mode(0o700)).unwrap();
        let decoy = temp.path().join("decoy");
        std::fs::write(&decoy, b"x").unwrap();
        std::os::unix::fs::symlink(&decoy, sym_lock_dir.join(LOCK_FILE_NAME)).unwrap();
        let outcome = acquire_at(
            &EndpointDir {
                path: sym_lock_dir,
                create_parents: false,
            },
            LaunchMessage {
                args: vec!["EasyOffice".into()],
                cwd: None,
                activation_token: None,
            },
            CLIENT_CONNECT_TIMEOUT,
            IO_TIMEOUT,
        )
        .unwrap();
        assert!(matches!(outcome, AcquireOutcome::Isolated));
    }
}
