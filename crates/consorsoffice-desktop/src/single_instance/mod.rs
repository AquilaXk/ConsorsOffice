//! Clean-room cross-platform single-instance lock and launch-argument relay (PD-482).
//!
//! Replaces `tauri-plugin-single-instance` with direct OS primitives and zero extra crates:
//! - Windows: per-session/per-user Named Pipe (`FILE_FLAG_FIRST_PIPE_INSTANCE`,
//!   `PIPE_REJECT_REMOTE_CLIENTS`, `FILE_FLAG_OVERLAPPED`, `D:P(A;;GA;;;<user-sid>)` DACL).
//! - macOS: `confstr(_CS_DARWIN_USER_TEMP_DIR)` + `0700` dir + `flock(LOCK_EX|LOCK_NB)` +
//!   Unix domain socket verified with `getpeereid`.
//! - Linux: `$XDG_RUNTIME_DIR[/app/$FLATPAK_ID]/co-si` (or `/tmp/co-si-{uid}` with preemption
//!   isolation) + `0700` dir + `flock(LOCK_EX|LOCK_NB)` + Unix domain socket verified with
//!   `SO_PEERCRED`, carrying `XDG_ACTIVATION_TOKEN`/`DESKTOP_STARTUP_ID`.
//!
//! Fail-closed bounds apply on every platform: 64 KiB max payload, 256 max argv entries, 4 KiB
//! max activation token, and a 2-second I/O deadline per connection.

#[cfg(unix)]
mod unix;
mod windows;

use std::borrow::Cow;
use std::ffi::OsString;
use std::path::PathBuf;
use std::sync::{Arc, Mutex, PoisonError};
use std::time::Duration;

use serde::{Deserialize, Serialize};

/// Maximum serialized JSON payload accepted over the local IPC channel (64 KiB).
pub const MAX_PAYLOAD_BYTES: usize = 64 * 1024;
/// Maximum number of command-line arguments accepted in one launch message.
pub const MAX_ARGS: usize = 256;
/// Maximum byte length of a Linux compositor activation token (`XDG_ACTIVATION_TOKEN` / `DESKTOP_STARTUP_ID`).
pub const MAX_TOKEN_BYTES: usize = 4 * 1024;
/// Maximum buffered launch messages queued before the Tauri app attaches its handler.
const MAX_PRE_ATTACH_QUEUE: usize = 32;
/// Per-connection I/O timeout enforced by both primary and secondary instances.
pub const IO_TIMEOUT: Duration = Duration::from_secs(2);
/// Maximum time a secondary instance waits for a busy primary pipe/socket during launch bursts.
pub const CLIENT_CONNECT_TIMEOUT: Duration = Duration::from_secs(5);
/// Single-byte acknowledgement sent by the primary after accepting a valid launch message.
pub const ACK_BYTE: u8 = 0x06;
/// 4-byte little-endian payload length prefix size.
pub const FRAME_HEADER_BYTES: usize = 4;

/// Arguments and launch context relayed from a secondary launch to the running primary instance.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct LaunchMessage {
    pub args: Vec<String>,
    #[serde(default)]
    pub cwd: Option<String>,
    #[serde(default)]
    pub activation_token: Option<String>,
}

impl LaunchMessage {
    /// Captures the current process's argv, working directory, and (on Linux) compositor
    /// activation token (`XDG_ACTIVATION_TOKEN` or `DESKTOP_STARTUP_ID`) without panicking on
    /// non-UTF-8 arguments.
    pub fn collect_current() -> Self {
        Self::from_os_args(
            std::env::args_os(),
            std::env::current_dir().ok(),
            collect_activation_token(),
        )
    }

    pub(crate) fn from_os_args(
        raw_args: impl IntoIterator<Item = OsString>,
        cwd_path: Option<PathBuf>,
        activation_token: Option<String>,
    ) -> Self {
        let mut iter = raw_args.into_iter().take(MAX_ARGS + 1);
        let mut args = Vec::new();
        if let Some(exe) = iter.next() {
            args.push(exe.to_string_lossy().into_owned());
        }
        for arg in iter {
            if let Ok(text) = arg.into_string() {
                args.push(text);
            }
        }
        let cwd = cwd_path
            .and_then(|p| p.into_os_string().into_string().ok())
            .filter(|s| !s.is_empty() && !s.contains('\0'));
        Self {
            args,
            cwd,
            activation_token,
        }
    }

    /// Validates all Fail-Closed bounds on this message.
    pub fn validate(&self) -> Result<(), String> {
        if self.args.len() > MAX_ARGS {
            return Err(format!(
                "single_instance: argument count {} exceeds limit {MAX_ARGS}",
                self.args.len()
            ));
        }
        for arg in &self.args {
            if arg.contains('\0') {
                return Err("single_instance: argument contains NUL byte".to_string());
            }
        }
        if let Some(cwd) = &self.cwd {
            if cwd.contains('\0') {
                return Err("single_instance: cwd contains NUL byte".to_string());
            }
        }
        if let Some(token) = &self.activation_token {
            if !is_valid_activation_token(token) {
                return Err("single_instance: invalid activation token".to_string());
            }
        }
        Ok(())
    }

    /// Encodes `[u32 LE len][utf8 json]` while enforcing all Fail-Closed size and count limits.
    pub fn encode_frame(&self) -> Result<Vec<u8>, String> {
        self.validate()?;
        let body =
            serde_json::to_vec(self).map_err(|err| format!("single_instance: encode: {err}"))?;
        if body.is_empty() || body.len() > MAX_PAYLOAD_BYTES {
            return Err(format!(
                "single_instance: payload {} bytes exceeds limit {MAX_PAYLOAD_BYTES}",
                body.len()
            ));
        }
        let len = u32::try_from(body.len())
            .map_err(|_| "single_instance: payload length overflow".to_string())?;
        let mut frame = Vec::with_capacity(FRAME_HEADER_BYTES + body.len());
        frame.extend_from_slice(&len.to_le_bytes());
        frame.extend_from_slice(&body);
        Ok(frame)
    }

    /// Decodes a framed payload body after the caller has already verified its 4-byte length.
    pub fn decode_payload(body: &[u8]) -> Result<Self, String> {
        if body.is_empty() || body.len() > MAX_PAYLOAD_BYTES {
            return Err(format!(
                "single_instance: invalid payload length {}",
                body.len()
            ));
        }
        let msg: Self = serde_json::from_slice(body)
            .map_err(|err| format!("single_instance: decode: {err}"))?;
        msg.validate()?;
        Ok(msg)
    }
}

/// Validates a 4-byte little-endian frame length header before allocating any payload buffer.
pub fn parse_frame_len(header: [u8; FRAME_HEADER_BYTES]) -> Result<usize, String> {
    let len = u32::from_le_bytes(header) as usize;
    if len == 0 || len > MAX_PAYLOAD_BYTES {
        return Err(format!(
            "single_instance: rejected frame length {len} (limit {MAX_PAYLOAD_BYTES})"
        ));
    }
    Ok(len)
}

/// Validates an activation token (`XDG_ACTIVATION_TOKEN` / `DESKTOP_STARTUP_ID`): non-empty,
/// bounded to [`MAX_TOKEN_BYTES`], and free of ASCII control characters / NUL.
pub fn is_valid_activation_token(token: &str) -> bool {
    !token.is_empty()
        && token.len() <= MAX_TOKEN_BYTES
        && !token.bytes().any(|b| b < 0x20 || b == 0x7f)
}

/// Picks the preferred Linux compositor activation token from environment values.
#[cfg_attr(
    not(target_os = "linux"),
    allow(
        dead_code,
        reason = "called on Linux; compiled everywhere for unit tests"
    )
)]
pub fn select_activation_token(
    xdg_activation: Option<&str>,
    desktop_startup_id: Option<&str>,
) -> Option<String> {
    xdg_activation
        .filter(|s| is_valid_activation_token(s))
        .or_else(|| desktop_startup_id.filter(|s| is_valid_activation_token(s)))
        .map(str::to_owned)
}

#[cfg(target_os = "linux")]
fn collect_activation_token() -> Option<String> {
    let xdg = std::env::var("XDG_ACTIVATION_TOKEN").ok();
    let startup = std::env::var("DESKTOP_STARTUP_ID").ok();
    select_activation_token(xdg.as_deref(), startup.as_deref())
}

#[cfg(not(target_os = "linux"))]
fn collect_activation_token() -> Option<String> {
    None
}

/// Converts OS command-line arguments without panicking on non-UTF-8 values while preserving
/// positional indices for startup flag detection (`--smoke`, `--pdf-edit-worker`, screenshot flags).
pub fn collect_lossy_args_os(args: impl IntoIterator<Item = OsString>) -> Vec<String> {
    args.into_iter()
        .map(|arg| arg.to_string_lossy().into_owned())
        .collect()
}

/// Returns true when CLI arguments indicate a helper/diagnostic mode that must not contend with
/// the interactive desktop instance (`--pdf-edit-worker`, `page_screenshot`, `--smoke`).
pub fn should_bypass_args(args: &[String]) -> bool {
    if args.get(1).map(String::as_str) == Some(crate::pdf_edit_wire::WORKER_ARG) {
        return true;
    }
    args.iter()
        .skip(1)
        .any(|arg| arg == "--smoke" || crate::page_screenshot::is_screenshot_flag(arg))
}

type Callback = Arc<dyn Fn(LaunchMessage) + Send + Sync>;

enum DispatchState {
    Buffering(Vec<LaunchMessage>),
    Attached(Callback),
}

/// Routes launch messages received by the listener thread. Messages that arrive between initial
/// lock acquisition and Tauri `setup()` are buffered (bounded) and flushed immediately on attach.
pub(crate) struct Dispatcher {
    state: Mutex<DispatchState>,
}

impl Dispatcher {
    pub(crate) fn new() -> Self {
        Self {
            state: Mutex::new(DispatchState::Buffering(Vec::new())),
        }
    }

    pub(crate) fn emit(&self, msg: LaunchMessage) {
        let dispatch = {
            let mut guard = self.state.lock().unwrap_or_else(PoisonError::into_inner);
            match &mut *guard {
                DispatchState::Buffering(queue) => {
                    if queue.len() < MAX_PRE_ATTACH_QUEUE {
                        queue.push(msg);
                    }
                    None
                }
                DispatchState::Attached(cb) => Some((Arc::clone(cb), msg)),
            }
        };
        if let Some((cb, msg)) = dispatch {
            cb(msg);
        }
    }

    pub(crate) fn attach(&self, callback: impl Fn(LaunchMessage) + Send + Sync + 'static) {
        let cb: Callback = Arc::new(callback);
        let pending = {
            let mut guard = self.state.lock().unwrap_or_else(PoisonError::into_inner);
            let old = std::mem::replace(&mut *guard, DispatchState::Attached(Arc::clone(&cb)));
            match old {
                DispatchState::Buffering(queue) => queue,
                DispatchState::Attached(_) => Vec::new(),
            }
        };
        for msg in pending {
            cb(msg);
        }
    }
}

#[cfg(unix)]
type PlatformServer = unix::UnixServer;
#[cfg(windows)]
type PlatformServer = windows::WindowsServer;

/// Owns the primary instance lock, listener socket/pipe, and background accept thread.
///
/// Registered in Tauri's `ResourceTable` so `cleanup_before_exit()` and `app.restart()` cleanly
/// signal, join, and release the OS lock from any thread before a restarted process launches.
pub struct SingleInstanceGuard {
    server: Mutex<Option<PlatformServer>>,
    dispatcher: Arc<Dispatcher>,
}

impl SingleInstanceGuard {
    pub(crate) fn new(server: PlatformServer, dispatcher: Arc<Dispatcher>) -> Self {
        Self {
            server: Mutex::new(Some(server)),
            dispatcher,
        }
    }

    /// Attaches the application callback and flushes any early second-instance messages.
    pub fn attach(&self, callback: impl Fn(LaunchMessage) + Send + Sync + 'static) {
        self.dispatcher.attach(callback);
    }

    /// Idempotently stops the listener thread, joins it, and releases the underlying OS lock.
    pub fn shutdown(&self) {
        let server = self
            .server
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .take();
        drop(server);
    }
}

impl Drop for SingleInstanceGuard {
    fn drop(&mut self) {
        self.shutdown();
    }
}

impl tauri::Resource for SingleInstanceGuard {
    fn name(&self) -> Cow<'_, str> {
        Cow::Borrowed("SingleInstanceGuard")
    }

    fn close(self: Arc<Self>) {
        self.shutdown();
    }
}

/// Result of attempting to acquire the desktop shell's single-instance lock.
pub enum AcquireOutcome {
    /// This process is the primary instance and owns the returned guard.
    Primary(SingleInstanceGuard),
    /// A running primary instance accepted the launch arguments (or a higher-privilege Windows
    /// primary rejected access); this secondary process should exit cleanly with code 0.
    SecondaryHandled,
    /// Single-instance IPC was unavailable or isolated (for example, Linux `/tmp/co-si-{uid}`
    /// preemption); continue running safely as a standalone process.
    Isolated,
}

/// Acquires the platform default single-instance lock or forwards current launch arguments to the
/// running primary instance.
pub fn acquire_default() -> AcquireOutcome {
    let msg = LaunchMessage::collect_current();
    #[cfg(unix)]
    {
        unix::acquire_default(msg)
    }
    #[cfg(windows)]
    {
        windows::acquire_default(msg)
    }
}

#[cfg(test)]
pub(crate) fn wait_for_len<T>(
    state: &(Mutex<Vec<T>>, std::sync::Condvar),
    expected: usize,
    timeout: Duration,
) -> usize {
    let deadline = std::time::Instant::now() + timeout;
    let mut guard = state.0.lock().unwrap();
    while guard.len() < expected {
        let rem = deadline.saturating_duration_since(std::time::Instant::now());
        if rem.is_zero() {
            break;
        }
        let (next, _) = state.1.wait_timeout(guard, rem).unwrap();
        guard = next;
    }
    guard.len()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn wire_frame_roundtrips_and_enforces_fail_closed_limits() {
        let msg = LaunchMessage {
            args: vec!["ConsorsOffice".into(), "보고서.docx".into()],
            cwd: Some("/Users/test/Documents".into()),
            activation_token: Some("xdg-token-123".into()),
        };
        let frame = msg.encode_frame().expect("valid message encodes");
        let len = parse_frame_len(frame[..4].try_into().unwrap()).expect("valid header");
        assert_eq!(len, frame.len() - 4);
        let decoded = LaunchMessage::decode_payload(&frame[4..]).expect("valid payload decodes");
        assert_eq!(decoded, msg);

        // Zero and >64 KiB frame lengths are rejected before allocating.
        assert!(parse_frame_len(0u32.to_le_bytes()).is_err());
        assert!(parse_frame_len(((MAX_PAYLOAD_BYTES + 1) as u32).to_le_bytes()).is_err());
        assert_eq!(
            parse_frame_len((MAX_PAYLOAD_BYTES as u32).to_le_bytes()).unwrap(),
            MAX_PAYLOAD_BYTES
        );

        // Over 256 args is rejected on both encode and decode.
        let too_many = LaunchMessage {
            args: vec!["a".into(); MAX_ARGS + 1],
            cwd: None,
            activation_token: None,
        };
        assert!(too_many.encode_frame().is_err());
        let raw_too_many = serde_json::to_vec(&too_many).unwrap();
        assert!(LaunchMessage::decode_payload(&raw_too_many).is_err());

        // Over 64 KiB payload is rejected on both encode and decode.
        let huge = LaunchMessage {
            args: vec!["x".repeat(MAX_PAYLOAD_BYTES)],
            cwd: None,
            activation_token: None,
        };
        assert!(huge.encode_frame().is_err());
        let raw_huge = serde_json::to_vec(&huge).unwrap();
        assert!(raw_huge.len() > MAX_PAYLOAD_BYTES);
        assert!(LaunchMessage::decode_payload(&raw_huge).is_err());

        // NUL bytes in args/cwd and control chars in activation tokens are rejected.
        let bad_nul = LaunchMessage {
            args: vec!["a\0b".into()],
            cwd: None,
            activation_token: None,
        };
        assert!(bad_nul.encode_frame().is_err());
        let bad_cwd = LaunchMessage {
            args: vec![],
            cwd: Some("/tmp/\0x".into()),
            activation_token: None,
        };
        assert!(bad_cwd.encode_frame().is_err());
        let bad_token = LaunchMessage {
            args: vec![],
            cwd: None,
            activation_token: Some("bad\ntoken".into()),
        };
        assert!(bad_token.encode_frame().is_err());
    }

    #[test]
    fn activation_token_prefers_xdg_and_falls_back_when_empty_or_invalid() {
        assert_eq!(
            select_activation_token(Some("xdg-1"), Some("startup-1")).as_deref(),
            Some("xdg-1")
        );
        assert_eq!(
            select_activation_token(None, Some("startup-1")).as_deref(),
            Some("startup-1")
        );
        // Empty or control-char XDG_ACTIVATION_TOKEN falls back to a valid DESKTOP_STARTUP_ID.
        assert_eq!(
            select_activation_token(Some(""), Some("startup-1")).as_deref(),
            Some("startup-1")
        );
        assert_eq!(
            select_activation_token(Some("bad\ntoken"), Some("startup-1")).as_deref(),
            Some("startup-1")
        );
        assert_eq!(select_activation_token(Some(""), Some("")), None);
        assert_eq!(select_activation_token(Some("ok\r\n"), None), None);
        let long = "a".repeat(MAX_TOKEN_BYTES + 1);
        assert_eq!(select_activation_token(Some(&long), None), None);
    }

    #[test]
    fn bypass_modes_skip_single_instance() {
        assert!(should_bypass_args(&[
            "ConsorsOffice".into(),
            crate::pdf_edit_wire::WORKER_ARG.into()
        ]));
        assert!(should_bypass_args(&[
            "ConsorsOffice".into(),
            "--smoke".into()
        ]));
        for flag in [
            "--render-pages",
            "--screenshot",
            "--out-dir=/tmp/out",
            "--pages=1-2",
            "--dpi=144",
        ] {
            assert!(
                should_bypass_args(&["ConsorsOffice".into(), flag.into(), "a.hwp".into()]),
                "expected screenshot flag {flag} to bypass single-instance"
            );
        }
        assert!(!should_bypass_args(&[
            "ConsorsOffice".into(),
            "report.docx".into()
        ]));
    }

    #[test]
    fn dispatcher_buffers_early_messages_and_flushes_on_attach() {
        let dispatcher = Dispatcher::new();
        for idx in 0..3 {
            dispatcher.emit(LaunchMessage {
                args: vec![format!("doc-{idx}.docx")],
                cwd: None,
                activation_token: None,
            });
        }
        let received = Arc::new(Mutex::new(Vec::new()));
        let sink = Arc::clone(&received);
        dispatcher.attach(move |msg| {
            sink.lock().unwrap().push(msg.args[0].clone());
        });
        dispatcher.emit(LaunchMessage {
            args: vec!["doc-3.docx".into()],
            cwd: None,
            activation_token: None,
        });
        assert_eq!(
            *received.lock().unwrap(),
            vec!["doc-0.docx", "doc-1.docx", "doc-2.docx", "doc-3.docx"]
        );
    }

    #[cfg(unix)]
    #[test]
    fn non_utf8_os_args_do_not_panic_and_preserve_flag_positions() {
        use std::os::unix::ffi::OsStringExt;

        let bad_exe = OsString::from_vec(vec![b'e', b'o', 0xff, 0xfe]);
        let bad_arg = OsString::from_vec(vec![b'b', b'a', b'd', 0x80]);

        let lossy =
            collect_lossy_args_os([bad_exe.clone(), OsString::from("--smoke"), bad_arg.clone()]);
        assert_eq!(lossy.len(), 3);
        assert!(should_bypass_args(&lossy));
        assert!(lossy.iter().skip(1).any(|arg| arg == "--smoke"));

        let msg = LaunchMessage::from_os_args(
            [bad_exe, bad_arg, OsString::from("보고서.docx")],
            Some(PathBuf::from("/tmp")),
            None,
        );
        assert_eq!(msg.args.len(), 2);
        assert_eq!(msg.args[1], "보고서.docx");
        assert_eq!(msg.cwd.as_deref(), Some("/tmp"));
        assert!(msg.validate().is_ok());
    }
}
