//! Windows single-instance transport using a per-session, per-user Named Pipe with a
//! protected DACL (`D:P(A;;GA;;;<user-sid>)`), `FILE_FLAG_FIRST_PIPE_INSTANCE`,
//! `PIPE_REJECT_REMOTE_CLIENTS`, and overlapped I/O cancellable across threads via `CancelIoEx`
//! (PD-482).
#![cfg_attr(
    not(windows),
    allow(
        dead_code,
        reason = "Windows transport; pure naming/SDDL/error logic is compiled everywhere for unit tests"
    )
)]

const WIN_ERROR_FILE_NOT_FOUND: u32 = 2;
const WIN_ERROR_ACCESS_DENIED: u32 = 5;
const WIN_ERROR_BROKEN_PIPE: u32 = 109;
const WIN_ERROR_PIPE_BUSY: u32 = 231;
const WIN_ERROR_NO_DATA: u32 = 232;
const WIN_ERROR_PIPE_NOT_CONNECTED: u32 = 233;
const WIN_ERROR_PIPE_CONNECTED: u32 = 535;
const WIN_ERROR_IO_PENDING: u32 = 997;

/// Validates a canonical Windows string SID (`S-1-5-21-...`) before embedding it in an SDDL rule.
pub(crate) fn is_valid_sid_string(sid: &str) -> bool {
    if !sid.starts_with("S-") || sid.len() > 184 {
        return false;
    }
    let mut parts = sid[2..].split('-');
    let mut count = 0usize;
    for part in &mut parts {
        if part.is_empty() || !part.bytes().all(|b| b.is_ascii_digit()) {
            return false;
        }
        count += 1;
    }
    count >= 2
}

/// Deterministic 16-hex-character hash of a user SID string (FNV-1a 64-bit + SplitMix64 avalanche).
pub(crate) fn sid_hash16(sid: &str) -> String {
    let mut h: u64 = 0xcbf2_9ce4_8422_2325;
    for &b in sid.as_bytes() {
        h ^= u64::from(b);
        h = h.wrapping_mul(0x0000_0100_0000_01b3);
    }
    h ^= h >> 30;
    h = h.wrapping_mul(0xbf58_476d_1ce4_e5b9);
    h ^= h >> 27;
    h = h.wrapping_mul(0x94d0_49bb_1331_11eb);
    h ^= h >> 31;
    format!("{h:016x}")
}

/// Builds the per-session, per-user pipe path `\\.\pipe\consorsoffice-si-s{session_id}-{sid_hash16}`.
pub(crate) fn pipe_name_for(session_id: u32, user_sid: &str) -> Result<String, String> {
    if !is_valid_sid_string(user_sid) {
        return Err("single_instance: invalid Windows SID string".to_string());
    }
    Ok(format!(
        r"\\.\pipe\consorsoffice-si-s{session_id}-{}",
        sid_hash16(user_sid)
    ))
}

/// Builds the protected DACL SDDL granting Generic All exclusively to `user_sid`.
pub(crate) fn user_dacl_sddl(user_sid: &str) -> Result<String, String> {
    if !is_valid_sid_string(user_sid) {
        return Err("single_instance: invalid Windows SID string".to_string());
    }
    Ok(format!("D:P(A;;GA;;;{user_sid})"))
}

pub(crate) fn to_wide_nul(text: &str) -> Vec<u16> {
    text.encode_utf16().chain([0]).collect()
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum ServerCreateAction {
    SwitchToClient,
    Fatal,
}

pub(crate) fn classify_server_create_error(err: u32) -> ServerCreateAction {
    match err {
        WIN_ERROR_ACCESS_DENIED | WIN_ERROR_PIPE_BUSY => ServerCreateAction::SwitchToClient,
        _ => ServerCreateAction::Fatal,
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum ClientOpenAction {
    /// Elevated (High-IL) primary owns the pipe; exit the secondary process cleanly.
    HighIlSafeExit,
    WaitAndRetry,
    PrimaryGone,
    Fatal,
}

pub(crate) fn classify_client_open_error(err: u32) -> ClientOpenAction {
    match err {
        WIN_ERROR_ACCESS_DENIED => ClientOpenAction::HighIlSafeExit,
        WIN_ERROR_PIPE_BUSY => ClientOpenAction::WaitAndRetry,
        WIN_ERROR_FILE_NOT_FOUND => ClientOpenAction::PrimaryGone,
        _ => ClientOpenAction::Fatal,
    }
}

/// Returns true when a Win32 pipe I/O error indicates the server closed/disconnected the pipe
/// mid-handoff (so the secondary should retry `CreateNamedPipeW` rather than falling back).
pub(crate) fn is_pipe_disconnected_error(err: u32) -> bool {
    matches!(
        err,
        WIN_ERROR_BROKEN_PIPE | WIN_ERROR_NO_DATA | WIN_ERROR_PIPE_NOT_CONNECTED
    )
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum ConnectPipeOutcome {
    /// Client connected synchronously before `ConnectNamedPipe` was called.
    Connected,
    /// Overlapped `ConnectNamedPipe` is in progress; wait on `io_event` / `stop_event`.
    Pending,
    /// Client connected and closed before `ConnectNamedPipe` (for example `ERROR_NO_DATA`);
    /// reset the pipe back to listening state via `DisconnectNamedPipe` before retrying.
    ResetAndRetry,
    /// Unrecoverable error on the server pipe; stop the listener loop rather than spinning.
    Abort,
}

pub(crate) fn classify_connect_pipe_error(err: u32) -> ConnectPipeOutcome {
    match err {
        WIN_ERROR_PIPE_CONNECTED => ConnectPipeOutcome::Connected,
        WIN_ERROR_IO_PENDING => ConnectPipeOutcome::Pending,
        _ if is_pipe_disconnected_error(err) => ConnectPipeOutcome::ResetAndRetry,
        _ => ConnectPipeOutcome::Abort,
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum WaitConnectOutcome {
    /// Pipe transitioned to disconnected/closing while waiting; reset via `DisconnectNamedPipe`.
    ResetAndRetry,
    /// Unrecoverable completion error; stop the listener loop rather than spinning.
    Abort,
}

pub(crate) fn classify_connect_wait_error(code: Option<u32>) -> WaitConnectOutcome {
    if code.is_some_and(is_pipe_disconnected_error) {
        WaitConnectOutcome::ResetAndRetry
    } else {
        WaitConnectOutcome::Abort
    }
}

pub(crate) const MAX_CONSECUTIVE_RESET_FAILURES: u32 = 16;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum ResetRetryAction {
    /// `DisconnectNamedPipe` succeeded; clear failure counter and immediately retry.
    RetryNow,
    /// `DisconnectNamedPipe` failed transiently; back off interruptibly before retrying.
    BackoffAndRetry,
    /// Exceeded consecutive failed resets; stop the listener loop rather than looping forever.
    Abort,
}

pub(crate) fn classify_reset_result(
    reset_ok: bool,
    consecutive_failures: &mut u32,
) -> ResetRetryAction {
    if reset_ok {
        *consecutive_failures = 0;
        ResetRetryAction::RetryNow
    } else {
        *consecutive_failures = consecutive_failures.saturating_add(1);
        if *consecutive_failures >= MAX_CONSECUTIVE_RESET_FAILURES {
            ResetRetryAction::Abort
        } else {
            ResetRetryAction::BackoffAndRetry
        }
    }
}

#[cfg(windows)]
pub(crate) use native::{acquire_default, WindowsServer};

#[cfg(windows)]
mod native {
    use std::ffi::c_void;
    use std::ptr;
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::Arc;
    use std::thread::{self, JoinHandle};
    use std::time::{Duration, Instant};

    use windows_sys::Win32::Foundation::{
        CloseHandle, GetLastError, LocalFree, ERROR_INSUFFICIENT_BUFFER, ERROR_IO_PENDING,
        GENERIC_READ, GENERIC_WRITE, HANDLE, HLOCAL, INVALID_HANDLE_VALUE, WAIT_OBJECT_0,
    };
    use windows_sys::Win32::Security::Authorization::{
        ConvertSidToStringSidW, ConvertStringSecurityDescriptorToSecurityDescriptorW,
        SDDL_REVISION_1,
    };
    use windows_sys::Win32::Security::{
        GetTokenInformation, TokenUser, PSECURITY_DESCRIPTOR, SECURITY_ATTRIBUTES, TOKEN_QUERY,
        TOKEN_USER,
    };
    use windows_sys::Win32::Storage::FileSystem::{
        CreateFileW, ReadFile, WriteFile, FILE_FLAG_FIRST_PIPE_INSTANCE, FILE_FLAG_OVERLAPPED,
        OPEN_EXISTING, PIPE_ACCESS_DUPLEX, SECURITY_IDENTIFICATION, SECURITY_SQOS_PRESENT,
    };
    use windows_sys::Win32::System::Pipes::{
        ConnectNamedPipe, CreateNamedPipeW, DisconnectNamedPipe, GetNamedPipeServerProcessId,
        WaitNamedPipeW, PIPE_READMODE_BYTE, PIPE_REJECT_REMOTE_CLIENTS, PIPE_TYPE_BYTE, PIPE_WAIT,
    };
    use windows_sys::Win32::System::RemoteDesktop::ProcessIdToSessionId;
    use windows_sys::Win32::System::Threading::{
        CreateEventW, GetCurrentProcess, GetCurrentProcessId, OpenProcessToken, ResetEvent,
        SetEvent, WaitForMultipleObjects, WaitForSingleObject, INFINITE,
    };
    use windows_sys::Win32::System::IO::{CancelIoEx, GetOverlappedResult, OVERLAPPED};
    use windows_sys::Win32::UI::WindowsAndMessaging::AllowSetForegroundWindow;

    use super::{
        classify_client_open_error, classify_connect_pipe_error, classify_connect_wait_error,
        classify_reset_result, classify_server_create_error, is_pipe_disconnected_error,
        pipe_name_for, to_wide_nul, user_dacl_sddl, ClientOpenAction, ConnectPipeOutcome,
        ResetRetryAction, ServerCreateAction, WaitConnectOutcome, MAX_CONSECUTIVE_RESET_FAILURES,
    };
    use crate::single_instance::{
        parse_frame_len, AcquireOutcome, Dispatcher, LaunchMessage, SingleInstanceGuard, ACK_BYTE,
        CLIENT_CONNECT_TIMEOUT, FRAME_HEADER_BYTES, IO_TIMEOUT, MAX_PAYLOAD_BYTES,
    };

    const MAX_HANDOFF_RETRIES: usize = 3;

    struct OwnedHandle(HANDLE);

    // SAFETY: Win32 kernel handles (pipes, events, tokens) are safe to transfer and reference
    // across threads; `CloseHandle` is invoked once when the last owner drops.
    unsafe impl Send for OwnedHandle {}
    // SAFETY: Win32 kernel handles are thread-safe OS objects (`CancelIoEx`/`SetEvent`).
    unsafe impl Sync for OwnedHandle {}

    impl OwnedHandle {
        fn new(raw: HANDLE) -> Option<Self> {
            if raw.is_null() || raw == INVALID_HANDLE_VALUE {
                None
            } else {
                Some(Self(raw))
            }
        }

        fn raw(&self) -> HANDLE {
            self.0
        }
    }

    impl Drop for OwnedHandle {
        fn drop(&mut self) {
            // SAFETY: `self.0` is a valid non-null owned Win32 handle closed exactly once.
            unsafe {
                CloseHandle(self.0);
            }
        }
    }

    struct LocalMemGuard(HLOCAL);

    impl Drop for LocalMemGuard {
        fn drop(&mut self) {
            if !self.0.is_null() {
                // SAFETY: `self.0` was allocated by a Win32 API documented to be freed with `LocalFree`.
                unsafe {
                    LocalFree(self.0);
                }
            }
        }
    }

    fn current_session_id() -> Result<u32, String> {
        let mut session_id = 0u32;
        // SAFETY: `GetCurrentProcessId` takes no arguments and `session_id` is valid writable storage.
        let ok = unsafe { ProcessIdToSessionId(GetCurrentProcessId(), &raw mut session_id) };
        if ok == 0 {
            return Err("single_instance: ProcessIdToSessionId failed".to_string());
        }
        Ok(session_id)
    }

    pub(super) fn current_user_sid_string() -> Result<String, String> {
        let mut raw_token: HANDLE = ptr::null_mut();
        // SAFETY: `GetCurrentProcess` returns the pseudo-handle for this process; `raw_token` receives the opened handle.
        let opened =
            unsafe { OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &raw mut raw_token) };
        if opened == 0 {
            return Err("single_instance: OpenProcessToken failed".to_string());
        }
        let token = OwnedHandle::new(raw_token)
            .ok_or_else(|| "single_instance: invalid process token handle".to_string())?;

        let mut needed = 0u32;
        // SAFETY: probing required buffer size with null pointer and 0 length is documented Win32 usage.
        unsafe {
            GetTokenInformation(token.raw(), TokenUser, ptr::null_mut(), 0, &raw mut needed);
        }
        // SAFETY: `GetLastError` reads thread-local error state with no preconditions.
        let probe_err = unsafe { GetLastError() };
        if probe_err != ERROR_INSUFFICIENT_BUFFER || needed == 0 || needed > 64 * 1024 {
            return Err("single_instance: GetTokenInformation size probe failed".to_string());
        }

        // Allocate aligned u64 words so `TOKEN_USER` alignment is guaranteed.
        let words = (needed as usize).div_ceil(std::mem::size_of::<u64>());
        let mut buf = vec![0u64; words];
        let mut written = 0u32;
        // SAFETY: `buf` has at least `needed` writable bytes aligned to 8 bytes.
        let ok = unsafe {
            GetTokenInformation(
                token.raw(),
                TokenUser,
                buf.as_mut_ptr().cast::<c_void>(),
                needed,
                &raw mut written,
            )
        };
        if ok == 0 || (written as usize) < std::mem::size_of::<TOKEN_USER>() {
            return Err("single_instance: GetTokenInformation failed".to_string());
        }
        // SAFETY: `buf` is aligned and populated with a valid `TOKEN_USER` header by `GetTokenInformation`.
        let user = unsafe { &*buf.as_ptr().cast::<TOKEN_USER>() };
        let mut wide_ptr: *mut u16 = ptr::null_mut();
        // SAFETY: `user.User.Sid` points into `buf` which stays live; `ConvertSidToStringSidW` allocates via `LocalAlloc`.
        let sid_ok = unsafe { ConvertSidToStringSidW(user.User.Sid, &raw mut wide_ptr) };
        if sid_ok == 0 || wide_ptr.is_null() {
            return Err("single_instance: ConvertSidToStringSidW failed".to_string());
        }
        let _guard = LocalMemGuard(wide_ptr.cast::<c_void>());
        let mut len = 0usize;
        while len < 256 {
            // SAFETY: `ConvertSidToStringSidW` guarantees a NUL-terminated UTF-16 string; bound at 256 u16s.
            let unit = unsafe { *wide_ptr.add(len) };
            if unit == 0 {
                break;
            }
            len += 1;
        }
        // SAFETY: `wide_ptr` points to `len` valid initialized UTF-16 code units.
        let slice = unsafe { std::slice::from_raw_parts(wide_ptr, len) };
        String::from_utf16(slice).map_err(|_| "single_instance: invalid UTF-16 SID".to_string())
    }

    fn build_security_descriptor(sddl: &str) -> Result<LocalMemGuard, String> {
        let wide = to_wide_nul(sddl);
        let mut sd: PSECURITY_DESCRIPTOR = ptr::null_mut();
        // SAFETY: `wide` is NUL-terminated UTF-16; `sd` receives a `LocalAlloc`-allocated descriptor.
        let ok = unsafe {
            ConvertStringSecurityDescriptorToSecurityDescriptorW(
                wide.as_ptr(),
                SDDL_REVISION_1,
                &raw mut sd,
                ptr::null_mut(),
            )
        };
        if ok == 0 || sd.is_null() {
            return Err(
                "single_instance: ConvertStringSecurityDescriptorToSecurityDescriptorW failed"
                    .to_string(),
            );
        }
        Ok(LocalMemGuard(sd))
    }

    fn create_manual_event() -> Result<OwnedHandle, String> {
        // SAFETY: creating an unnamed manual-reset initially-unsignaled event with default security.
        let raw = unsafe { CreateEventW(ptr::null(), 1, 0, ptr::null()) };
        OwnedHandle::new(raw).ok_or_else(|| "single_instance: CreateEventW failed".to_string())
    }

    /// Cancels an in-flight overlapped operation and waits for the kernel to finish using
    /// `overlapped` before the caller's stack frame can be unwound.
    fn cancel_and_reclaim(handle: HANDLE, overlapped: &OVERLAPPED) {
        // SAFETY: `handle` is open and `overlapped` is the active overlapped structure on this stack.
        unsafe {
            CancelIoEx(handle, overlapped);
            let mut ignored = 0u32;
            GetOverlappedResult(handle, overlapped, &raw mut ignored, 1);
        }
    }

    struct OverlappedIoError {
        code: Option<u32>,
        message: String,
    }

    impl OverlappedIoError {
        fn win32(op: &str, code: u32) -> Self {
            Self {
                code: Some(code),
                message: format!("single_instance: {op} error {code}"),
            }
        }

        fn other(message: impl Into<String>) -> Self {
            Self {
                code: None,
                message: message.into(),
            }
        }

        fn is_disconnected(&self) -> bool {
            self.code.is_some_and(is_pipe_disconnected_error)
        }
    }

    fn wait_overlapped(
        handle: HANDLE,
        io_event: HANDLE,
        stop_event: Option<HANDLE>,
        overlapped: &OVERLAPPED,
        timeout_ms: u32,
    ) -> Result<u32, OverlappedIoError> {
        let ready = if let Some(stop) = stop_event {
            let handles = [stop, io_event];
            // SAFETY: both handles are valid event handles and `handles.len() == 2`.
            let wait = unsafe { WaitForMultipleObjects(2, handles.as_ptr(), 0, timeout_ms) };
            wait == WAIT_OBJECT_0 + 1
        } else {
            // SAFETY: `io_event` is a valid event handle.
            let wait = unsafe { WaitForSingleObject(io_event, timeout_ms) };
            wait == WAIT_OBJECT_0
        };
        if ready {
            let mut transferred = 0u32;
            // SAFETY: `io_event` signaled completion of `overlapped`.
            let ok = unsafe { GetOverlappedResult(handle, overlapped, &raw mut transferred, 0) };
            if ok != 0 {
                return Ok(transferred);
            }
            // SAFETY: `GetLastError` reads thread-local error state.
            let err = unsafe { GetLastError() };
            return Err(OverlappedIoError::win32("GetOverlappedResult", err));
        }
        cancel_and_reclaim(handle, overlapped);
        Err(OverlappedIoError::other(
            "single_instance: overlapped I/O cancelled or timed out",
        ))
    }

    fn remaining_ms(deadline: Instant) -> Option<u32> {
        let rem = deadline.saturating_duration_since(Instant::now());
        if rem.is_zero() {
            None
        } else {
            Some(u32::try_from(rem.as_millis()).unwrap_or(u32::MAX).max(1))
        }
    }

    fn finish_overlapped_op(
        pipe: HANDLE,
        io_event: HANDLE,
        stop_event: Option<HANDLE>,
        overlapped: &OVERLAPPED,
        ok: i32,
        timeout_ms: u32,
        op_name: &str,
    ) -> Result<usize, OverlappedIoError> {
        if ok != 0 {
            let mut transferred = 0u32;
            // SAFETY: Win32 overlapped I/O completed synchronously on `overlapped`; fetch exact byte count.
            let res = unsafe { GetOverlappedResult(pipe, overlapped, &raw mut transferred, 1) };
            if res == 0 {
                // SAFETY: `GetLastError` reads thread-local error state.
                let err = unsafe { GetLastError() };
                return Err(OverlappedIoError::win32("GetOverlappedResult", err));
            }
            return Ok(transferred as usize);
        }
        // SAFETY: `GetLastError` reads thread-local error state.
        let err = unsafe { GetLastError() };
        if err != ERROR_IO_PENDING {
            return Err(OverlappedIoError::win32(op_name, err));
        }
        Ok(wait_overlapped(pipe, io_event, stop_event, overlapped, timeout_ms)? as usize)
    }

    fn read_exact_overlapped(
        pipe: HANDLE,
        io_event: HANDLE,
        stop_event: Option<HANDLE>,
        buf: &mut [u8],
        deadline: Instant,
    ) -> Result<(), OverlappedIoError> {
        let mut offset = 0usize;
        while offset < buf.len() {
            let timeout_ms = remaining_ms(deadline)
                .ok_or_else(|| OverlappedIoError::other("single_instance: read deadline"))?;
            // SAFETY: `io_event` is a valid manual-reset event.
            unsafe { ResetEvent(io_event) };
            let mut overlapped = OVERLAPPED {
                hEvent: io_event,
                ..Default::default()
            };
            let to_read = u32::try_from(buf.len() - offset)
                .map_err(|_| OverlappedIoError::other("single_instance: read size overflow"))?;
            // SAFETY: `buf[offset..]` is valid writable memory of length `to_read`; `lpNumberOfBytesRead`
            // is NULL as required for overlapped I/O and `overlapped` stays live until completion/cancel.
            let ok = unsafe {
                ReadFile(
                    pipe,
                    buf[offset..].as_mut_ptr(),
                    to_read,
                    ptr::null_mut(),
                    &raw mut overlapped,
                )
            };
            let n = finish_overlapped_op(
                pipe,
                io_event,
                stop_event,
                &overlapped,
                ok,
                timeout_ms,
                "ReadFile",
            )?;
            if n == 0 {
                return Err(OverlappedIoError::other("single_instance: unexpected EOF"));
            }
            offset += n;
        }
        Ok(())
    }

    fn write_all_overlapped(
        pipe: HANDLE,
        io_event: HANDLE,
        stop_event: Option<HANDLE>,
        buf: &[u8],
        deadline: Instant,
    ) -> Result<(), OverlappedIoError> {
        let mut offset = 0usize;
        while offset < buf.len() {
            let timeout_ms = remaining_ms(deadline)
                .ok_or_else(|| OverlappedIoError::other("single_instance: write deadline"))?;
            // SAFETY: `io_event` is a valid manual-reset event.
            unsafe { ResetEvent(io_event) };
            let mut overlapped = OVERLAPPED {
                hEvent: io_event,
                ..Default::default()
            };
            let to_write = u32::try_from(buf.len() - offset)
                .map_err(|_| OverlappedIoError::other("single_instance: write size overflow"))?;
            // SAFETY: `buf[offset..]` is valid readable memory of length `to_write`; `lpNumberOfBytesWritten`
            // is NULL as required for overlapped I/O and `overlapped` stays live until completion/cancel.
            let ok = unsafe {
                WriteFile(
                    pipe,
                    buf[offset..].as_ptr(),
                    to_write,
                    ptr::null_mut(),
                    &raw mut overlapped,
                )
            };
            let n = finish_overlapped_op(
                pipe,
                io_event,
                stop_event,
                &overlapped,
                ok,
                timeout_ms,
                "WriteFile",
            )?;
            if n == 0 {
                return Err(OverlappedIoError::other("single_instance: zero-byte write"));
            }
            offset += n;
        }
        Ok(())
    }

    pub(crate) struct WindowsServer {
        stop: Arc<AtomicBool>,
        stop_event: Arc<OwnedHandle>,
        pipe: Arc<OwnedHandle>,
        thread: Option<JoinHandle<()>>,
    }

    impl Drop for WindowsServer {
        fn drop(&mut self) {
            self.stop.store(true, Ordering::Release);
            // SAFETY: `stop_event` and `pipe` stay valid until after `thread.join()` completes.
            unsafe {
                SetEvent(self.stop_event.raw());
                CancelIoEx(self.pipe.raw(), ptr::null());
            }
            if let Some(handle) = self.thread.take() {
                let _ = handle.join();
            }
        }
    }

    /// Resets a server named pipe back to listening state after an early disconnect. Returns
    /// `true` when the listener loop should retry and `false` when shutdown was signaled or
    /// consecutive reset failures reached the fail-closed cap.
    fn reset_pipe_for_retry(
        pipe: HANDLE,
        stop_event: HANDLE,
        consecutive_failures: &mut u32,
    ) -> bool {
        // SAFETY: `pipe` is a valid server handle; reset to listening state after disconnect.
        let reset_ok = unsafe { DisconnectNamedPipe(pipe) } != 0;
        match classify_reset_result(reset_ok, consecutive_failures) {
            ResetRetryAction::RetryNow => true,
            ResetRetryAction::BackoffAndRetry => {
                // SAFETY: `stop_event` is a valid event handle; brief interruptible wait prevents spinning.
                let wait = unsafe { WaitForSingleObject(stop_event, 50) };
                wait != WAIT_OBJECT_0
            }
            ResetRetryAction::Abort => {
                eprintln!(
                    "single_instance: DisconnectNamedPipe failed {MAX_CONSECUTIVE_RESET_FAILURES} consecutive times; stopping Windows listener"
                );
                false
            }
        }
    }

    fn run_server_loop(
        pipe: Arc<OwnedHandle>,
        stop_event: Arc<OwnedHandle>,
        stop: Arc<AtomicBool>,
        io_timeout: Duration,
        dispatcher: Arc<Dispatcher>,
    ) {
        let Ok(io_event) = create_manual_event() else {
            return;
        };
        let mut consecutive_reset_failures = 0u32;
        while !stop.load(Ordering::Acquire) {
            // SAFETY: `io_event` is a valid manual-reset event.
            unsafe { ResetEvent(io_event.raw()) };
            let mut overlapped = OVERLAPPED {
                hEvent: io_event.raw(),
                ..Default::default()
            };
            // SAFETY: `pipe` was created with `FILE_FLAG_OVERLAPPED` and `overlapped` outlives wait/cancel.
            let connected = unsafe { ConnectNamedPipe(pipe.raw(), &raw mut overlapped) };
            let outcome = if connected != 0 {
                ConnectPipeOutcome::Connected
            } else {
                // SAFETY: `GetLastError` reads thread-local error state.
                let err = unsafe { GetLastError() };
                classify_connect_pipe_error(err)
            };
            let ready = match outcome {
                ConnectPipeOutcome::Connected => true,
                ConnectPipeOutcome::Pending => {
                    match wait_overlapped(
                        pipe.raw(),
                        io_event.raw(),
                        Some(stop_event.raw()),
                        &overlapped,
                        INFINITE,
                    ) {
                        Ok(_) => true,
                        Err(err) => {
                            if stop.load(Ordering::Acquire) {
                                break;
                            }
                            match classify_connect_wait_error(err.code) {
                                WaitConnectOutcome::ResetAndRetry => {
                                    if !reset_pipe_for_retry(
                                        pipe.raw(),
                                        stop_event.raw(),
                                        &mut consecutive_reset_failures,
                                    ) {
                                        break;
                                    }
                                    false
                                }
                                WaitConnectOutcome::Abort => {
                                    eprintln!("{}; stopping Windows listener", err.message);
                                    break;
                                }
                            }
                        }
                    }
                }
                ConnectPipeOutcome::ResetAndRetry => {
                    if !reset_pipe_for_retry(
                        pipe.raw(),
                        stop_event.raw(),
                        &mut consecutive_reset_failures,
                    ) {
                        break;
                    }
                    false
                }
                ConnectPipeOutcome::Abort => {
                    if !stop.load(Ordering::Acquire) {
                        eprintln!("single_instance: unrecoverable ConnectNamedPipe failure");
                    }
                    break;
                }
            };
            if stop.load(Ordering::Acquire) {
                break;
            }
            if !ready {
                continue;
            }
            consecutive_reset_failures = 0;
            let accepted = serve_one_client(
                pipe.raw(),
                io_event.raw(),
                stop_event.raw(),
                &stop,
                io_timeout,
            );
            // SAFETY: `pipe` is a valid server named-pipe handle; disconnect before dispatching asynchronously.
            unsafe {
                DisconnectNamedPipe(pipe.raw());
            }
            if let Some(msg) = accepted {
                dispatcher.emit(msg);
            }
        }
    }

    /// Waits up to `deadline` (or until `stop_event` signals) for the client to read the ACK byte
    /// and close its handle (observed as 0-byte EOF or `ERROR_BROKEN_PIPE`) using a cancellable
    /// 1-byte overlapped `ReadFile` instead of blocking synchronously on pipe flush.
    fn wait_client_close_overlapped(
        pipe: HANDLE,
        io_event: HANDLE,
        stop_event: HANDLE,
        deadline: Instant,
    ) {
        let Some(timeout_ms) = remaining_ms(deadline) else {
            return;
        };
        // SAFETY: `io_event` is a valid manual-reset event.
        unsafe { ResetEvent(io_event) };
        let mut overlapped = OVERLAPPED {
            hEvent: io_event,
            ..Default::default()
        };
        let mut drain = [0u8; 1];
        // SAFETY: `drain` is valid 1-byte writable storage, `lpNumberOfBytesRead` is NULL as
        // required for overlapped I/O, and both `drain` and `overlapped` outlive completion/cancel.
        let ok = unsafe {
            ReadFile(
                pipe,
                drain.as_mut_ptr(),
                1,
                ptr::null_mut(),
                &raw mut overlapped,
            )
        };
        let _ = finish_overlapped_op(
            pipe,
            io_event,
            Some(stop_event),
            &overlapped,
            ok,
            timeout_ms,
            "ReadFile(ack-drain)",
        );
    }

    fn serve_one_client(
        pipe: HANDLE,
        io_event: HANDLE,
        stop_event: HANDLE,
        stop: &AtomicBool,
        io_timeout: Duration,
    ) -> Option<LaunchMessage> {
        let deadline = Instant::now() + io_timeout;
        let mut header = [0u8; FRAME_HEADER_BYTES];
        read_exact_overlapped(pipe, io_event, Some(stop_event), &mut header, deadline).ok()?;
        let len = parse_frame_len(header).ok()?;
        let mut body = vec![0u8; len];
        read_exact_overlapped(pipe, io_event, Some(stop_event), &mut body, deadline).ok()?;
        let msg = LaunchMessage::decode_payload(&body).ok()?;
        let ack_deadline = Instant::now() + io_timeout;
        write_all_overlapped(pipe, io_event, Some(stop_event), &[ACK_BYTE], ack_deadline).ok()?;
        if stop.load(Ordering::Acquire) {
            return None;
        }
        wait_client_close_overlapped(pipe, io_event, stop_event, ack_deadline);
        if stop.load(Ordering::Acquire) {
            return None;
        }
        Some(msg)
    }

    enum ClientAttempt {
        Delivered,
        HighIlSafeExit,
        PrimaryGone,
    }

    fn send_to_primary(
        pipe_name_w: &[u16],
        frame: &[u8],
        connect_timeout: Duration,
        io_timeout: Duration,
    ) -> Result<ClientAttempt, String> {
        let deadline = Instant::now() + connect_timeout;
        let handle = loop {
            // SAFETY: `pipe_name_w` is NUL-terminated UTF-16.
            let raw = unsafe {
                CreateFileW(
                    pipe_name_w.as_ptr(),
                    GENERIC_READ | GENERIC_WRITE,
                    0,
                    ptr::null(),
                    OPEN_EXISTING,
                    FILE_FLAG_OVERLAPPED | SECURITY_SQOS_PRESENT | SECURITY_IDENTIFICATION,
                    ptr::null_mut(),
                )
            };
            if let Some(h) = OwnedHandle::new(raw) {
                break h;
            }
            // SAFETY: `GetLastError` reads thread-local error state.
            let err = unsafe { GetLastError() };
            match classify_client_open_error(err) {
                ClientOpenAction::HighIlSafeExit => return Ok(ClientAttempt::HighIlSafeExit),
                ClientOpenAction::PrimaryGone => return Ok(ClientAttempt::PrimaryGone),
                ClientOpenAction::WaitAndRetry => {
                    let Some(rem) = remaining_ms(deadline) else {
                        return Err("single_instance: WaitNamedPipeW timed out".to_string());
                    };
                    // SAFETY: `pipe_name_w` is NUL-terminated UTF-16.
                    let waited = unsafe { WaitNamedPipeW(pipe_name_w.as_ptr(), rem.min(500)) };
                    if waited == 0 {
                        // SAFETY: `GetLastError` reads thread-local error state.
                        let wait_err = unsafe { GetLastError() };
                        match classify_client_open_error(wait_err) {
                            ClientOpenAction::HighIlSafeExit => {
                                return Ok(ClientAttempt::HighIlSafeExit);
                            }
                            ClientOpenAction::PrimaryGone => {
                                return Ok(ClientAttempt::PrimaryGone);
                            }
                            ClientOpenAction::WaitAndRetry | ClientOpenAction::Fatal => {
                                thread::sleep(Duration::from_millis(25));
                            }
                        }
                    }
                }
                ClientOpenAction::Fatal => {
                    return Err(format!("single_instance: CreateFileW error {err}"));
                }
            }
        };

        let mut server_pid = 0u32;
        // SAFETY: `handle` is an open client named-pipe handle and `server_pid` is writable storage.
        let pid_ok = unsafe { GetNamedPipeServerProcessId(handle.raw(), &raw mut server_pid) };
        if pid_ok != 0 && server_pid != 0 {
            // SAFETY: grants foreground activation permission to the primary ConsorsOffice PID.
            unsafe {
                AllowSetForegroundWindow(server_pid);
            }
        }

        let io_event = create_manual_event()?;
        let write_deadline = Instant::now() + io_timeout;
        if let Err(err) =
            write_all_overlapped(handle.raw(), io_event.raw(), None, frame, write_deadline)
        {
            if err.is_disconnected() {
                return Ok(ClientAttempt::PrimaryGone);
            }
            return Err(err.message);
        }
        let mut ack = [0u8; 1];
        let read_deadline = Instant::now() + io_timeout;
        if let Err(err) =
            read_exact_overlapped(handle.raw(), io_event.raw(), None, &mut ack, read_deadline)
        {
            if err.is_disconnected() {
                return Ok(ClientAttempt::PrimaryGone);
            }
            return Err(err.message);
        }
        if ack[0] != ACK_BYTE {
            return Err("single_instance: invalid ack byte".to_string());
        }
        Ok(ClientAttempt::Delivered)
    }

    pub(crate) fn acquire_named(
        pipe_name: &str,
        sddl: &str,
        msg: LaunchMessage,
        connect_timeout: Duration,
        io_timeout: Duration,
    ) -> Result<AcquireOutcome, String> {
        let pipe_name_w = to_wide_nul(pipe_name);
        let sd = build_security_descriptor(sddl)?;
        let sa = SECURITY_ATTRIBUTES {
            nLength: std::mem::size_of::<SECURITY_ATTRIBUTES>() as u32,
            lpSecurityDescriptor: sd.0,
            bInheritHandle: 0,
        };
        let in_buf_size = (FRAME_HEADER_BYTES + MAX_PAYLOAD_BYTES) as u32;
        let default_timeout_ms = u32::try_from(io_timeout.as_millis()).unwrap_or(u32::MAX);
        for _ in 0..MAX_HANDOFF_RETRIES {
            // SAFETY: `pipe_name_w` is NUL-terminated UTF-16 and `sa` points to live `sd`.
            let raw_pipe = unsafe {
                CreateNamedPipeW(
                    pipe_name_w.as_ptr(),
                    PIPE_ACCESS_DUPLEX | FILE_FLAG_FIRST_PIPE_INSTANCE | FILE_FLAG_OVERLAPPED,
                    PIPE_TYPE_BYTE | PIPE_READMODE_BYTE | PIPE_WAIT | PIPE_REJECT_REMOTE_CLIENTS,
                    1,
                    4096,
                    in_buf_size,
                    default_timeout_ms,
                    &raw const sa,
                )
            };
            if let Some(pipe_handle) = OwnedHandle::new(raw_pipe) {
                let pipe = Arc::new(pipe_handle);
                let stop_event = Arc::new(create_manual_event()?);
                let stop = Arc::new(AtomicBool::new(false));
                let dispatcher = Arc::new(Dispatcher::new());
                let t_pipe = Arc::clone(&pipe);
                let t_stop_event = Arc::clone(&stop_event);
                let t_stop = Arc::clone(&stop);
                let t_dispatcher = Arc::clone(&dispatcher);
                let thread = thread::Builder::new()
                    .name("single-instance".to_string())
                    .spawn(move || {
                        run_server_loop(t_pipe, t_stop_event, t_stop, io_timeout, t_dispatcher);
                    })
                    .map_err(|err| format!("single_instance: spawn: {err}"))?;
                let server = WindowsServer {
                    stop,
                    stop_event,
                    pipe,
                    thread: Some(thread),
                };
                return Ok(AcquireOutcome::Primary(SingleInstanceGuard::new(
                    server, dispatcher,
                )));
            }
            // SAFETY: `GetLastError` reads thread-local error state.
            let err = unsafe { GetLastError() };
            match classify_server_create_error(err) {
                ServerCreateAction::SwitchToClient => {
                    let frame = msg.encode_frame()?;
                    match send_to_primary(&pipe_name_w, &frame, connect_timeout, io_timeout)? {
                        ClientAttempt::Delivered | ClientAttempt::HighIlSafeExit => {
                            return Ok(AcquireOutcome::SecondaryHandled);
                        }
                        ClientAttempt::PrimaryGone => continue,
                    }
                }
                ServerCreateAction::Fatal => {
                    return Err(format!("single_instance: CreateNamedPipeW error {err}"));
                }
            }
        }
        Err("single_instance: exceeded primary/client handoff retries".to_string())
    }

    pub(crate) fn acquire_default(msg: LaunchMessage) -> AcquireOutcome {
        let resolved = (|| -> Result<(String, String), String> {
            let session_id = current_session_id()?;
            let sid = current_user_sid_string()?;
            Ok((pipe_name_for(session_id, &sid)?, user_dacl_sddl(&sid)?))
        })();
        let (pipe_name, sddl) = match resolved {
            Ok(pair) => pair,
            Err(err) => {
                eprintln!("{err}; running isolated");
                return AcquireOutcome::Isolated;
            }
        };
        match acquire_named(&pipe_name, &sddl, msg, CLIENT_CONNECT_TIMEOUT, IO_TIMEOUT) {
            Ok(outcome) => outcome,
            Err(err) => {
                eprintln!("{err}; running isolated");
                AcquireOutcome::Isolated
            }
        }
    }
}

#[cfg(test)]
#[path = "windows_tests.rs"]
mod tests;
