use consorsoffice_formats::{ConsorsOfficeError, StrictJsonValue};
use std::borrow::Cow;
use std::io::{IoSlice, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::process::ExitCode;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::Arc;
use std::thread;
use std::time::{Duration, Instant};

use crate::convert_hwp::ShellWriters;
use crate::copilot::{
    CopilotEventSink, CopilotStreamClient, CopilotStreamEvent, CopilotStreamKind,
};
use crate::hwp_bundle;
use crate::webui_assets;
use crate::ConsorsOfficeIpcRouter;

const SERVE_DEV_ONLY_NOTICE: &str = "NOTICE: --serve is a developer/testing mode only, not for end users; install the ConsorsOffice desktop app instead.\n안내: --serve는 개발·테스트 전용 모드이며 일반 사용자용이 아닙니다. 설치형 ConsorsOffice 앱을 사용하세요.";

/// Body ceiling for static routes and the request-header block.
pub const MAX_HTTP_BODY_BYTES: usize = 1_048_576;
pub use crate::MAX_IPC_HTTP_BODY_BYTES;
pub const MAX_CONCURRENT_HTTP_THREADS: usize = 32;
pub const MAX_CONNECTION_DURATION: Duration = Duration::from_secs(3);
const MAX_KEEP_ALIVE_REQUESTS: usize = 128;
const KEEP_ALIVE_IDLE_TIMEOUT: Duration = Duration::from_millis(1100);
const HEADER_READ_STACK_BYTES: usize = 4096;
const SSE_WRITE_TIMEOUT: Duration = Duration::from_secs(15);
const NO_STORE_CACHE_CONTROL: &str = "no-store";
/// Static assets are immutable for a running server, so the browser stores them and revalidates
/// with `If-None-Match` (a 304 keeps the body out of the response). `max-age=0` still picks up a
/// rebuilt `--serve` binary on the next request.
const STATIC_CACHE_CONTROL: &str = "public, max-age=0, must-revalidate";

pub type IpcDispatchFn =
    dyn Fn(&str, &str) -> Result<String, ConsorsOfficeError> + Send + Sync + 'static;

pub struct ConnectionSlotGuard {
    active: Arc<AtomicUsize>,
}

impl ConnectionSlotGuard {
    pub fn try_acquire(active: &Arc<AtomicUsize>, max: usize) -> Option<Self> {
        let mut current = active.load(Ordering::Acquire);
        loop {
            if current >= max {
                return None;
            }
            match active.compare_exchange_weak(
                current,
                current + 1,
                Ordering::AcqRel,
                Ordering::Acquire,
            ) {
                Ok(_) => {
                    return Some(Self {
                        active: Arc::clone(active),
                    });
                }
                Err(observed) => current = observed,
            }
        }
    }
}

impl Drop for ConnectionSlotGuard {
    fn drop(&mut self) {
        self.active.fetch_sub(1, Ordering::Release);
    }
}

/// One parsed `POST /api/ipc` body. `parsed_payload` keeps a nested JSON object from the body's
/// root parse so a JSON command (such as `run_smart_assistant`) does not parse it again.
struct ParsedIpcRequest {
    command: String,
    payload: String,
    parsed_payload: Option<Vec<(String, StrictJsonValue)>>,
}

fn parse_ipc_http_request(body: &str) -> Result<ParsedIpcRequest, ConsorsOfficeError> {
    let trimmed = body.strip_prefix('\u{FEFF}').unwrap_or(body).trim();
    if trimmed.starts_with('{') {
        let root = StrictJsonValue::parse(trimmed)?;
        let entries = match root {
            StrictJsonValue::Object(entries) => entries,
            _ => {
                return Err(ConsorsOfficeError::InvalidArgument(
                    "IPC HTTP 요청 본문은 JSON 객체여야 합니다.".to_string(),
                ))
            }
        };
        let command = StrictJsonValue::get_str(&entries, "command")
            .ok_or_else(|| {
                ConsorsOfficeError::InvalidArgument(
                    "IPC JSON 요청에 문자열 'command' 필드가 필요합니다.".to_string(),
                )
            })?
            .to_string();
        let (payload, parsed_payload) = match entries.into_iter().find(|(key, _)| key == "payload")
        {
            Some((_, value)) => {
                let payload = value
                    .to_scalar_string()
                    .unwrap_or_else(|| value.to_json_string());
                let parsed_payload = match value {
                    StrictJsonValue::Object(entries) => Some(entries),
                    _ => None,
                };
                (payload, parsed_payload)
            }
            None => (String::new(), None),
        };
        Ok(ParsedIpcRequest {
            command,
            payload,
            parsed_payload,
        })
    } else if let Some((c, p)) = trimmed.split_once('|') {
        Ok(ParsedIpcRequest {
            command: c.trim().to_string(),
            payload: p.to_string(),
            parsed_payload: None,
        })
    } else {
        Ok(ParsedIpcRequest {
            command: trimmed.to_string(),
            payload: String::new(),
            parsed_payload: None,
        })
    }
}

pub fn parse_ipc_http_body(body: &str) -> Result<(String, String), ConsorsOfficeError> {
    parse_ipc_http_request(body).map(|request| (request.command, request.payload))
}

#[inline]
fn is_loopback_name(name: &str) -> bool {
    name == "127.0.0.1" || name == "[::1]" || name.eq_ignore_ascii_case("localhost")
}

pub fn is_allowed_host(host: &str, port: u16) -> bool {
    let h = host.trim();
    if is_loopback_name(h) {
        return true;
    }
    if let Some((name, port_str)) = h.rsplit_once(':') {
        is_loopback_name(name) && port_str.parse::<u16>() == Ok(port)
    } else {
        false
    }
}

pub fn is_allowed_origin(origin: &str, port: u16) -> bool {
    let o = origin.trim().trim_end_matches('/');
    if o.len() <= 7 || !o[..7].eq_ignore_ascii_case("http://") {
        return false;
    }
    let authority = &o[7..];
    if let Some((name, port_str)) = authority.rsplit_once(':') {
        is_loopback_name(name) && port_str.parse::<u16>() == Ok(port)
    } else {
        false
    }
}

/// CSP of the main page and every API/error response. A same-origin <iframe> is already allowed by
/// the `default-src` fallback (`frame-src` -> `child-src` -> `default-src`), so the editor frame
/// needs no relaxation here; only `/hwp-studio/*` gets its own policy (`hwp_bundle::STUDIO_CSP`).
/// The equation page (`/math-editor.html`, PD-405) has a policy of its own too, for the same reason: see
/// `hwp_bundle::MATH_EDITOR_CSP`. This one has no inline style and no inline script.
const MAIN_CSP: &str =
    "default-src 'self'; img-src 'self' data: blob:; media-src 'self' blob:; base-uri 'none'; object-src 'none'; form-action 'none'; frame-ancestors 'none'";

fn write_http_response(stream: &mut TcpStream, status: &str, content_type: &str, body: &str) {
    write_http_bytes_mode(
        stream,
        status,
        content_type,
        MAIN_CSP,
        "",
        body.as_bytes(),
        false,
    );
}

fn write_http_bytes(
    stream: &mut TcpStream,
    status: &str,
    content_type: &str,
    csp: &str,
    extra_headers: &str,
    body: &[u8],
) {
    write_http_bytes_mode(
        stream,
        status,
        content_type,
        csp,
        extra_headers,
        body,
        false,
    );
}

fn write_all_vectored(stream: &mut TcpStream, bufs: &mut [IoSlice<'_>]) -> std::io::Result<()> {
    let mut remaining = bufs;
    while !remaining.is_empty() {
        match stream.write_vectored(remaining) {
            Ok(0) => return Err(std::io::Error::from(std::io::ErrorKind::WriteZero)),
            Ok(n) => IoSlice::advance_slices(&mut remaining, n),
            Err(err) if err.kind() == std::io::ErrorKind::Interrupted => {}
            Err(err) => return Err(err),
        }
    }
    Ok(())
}

fn finish_http_write(stream: &mut TcpStream, wrote_ok: bool, keep_alive: bool) -> bool {
    let flushed_ok = wrote_ok && stream.flush().is_ok();
    if !keep_alive || !flushed_ok {
        let _ = stream.shutdown(std::net::Shutdown::Write);
        let _ = stream.set_nonblocking(true);
        let mut drain = [0u8; 1024];
        while let Ok(n) = stream.read(&mut drain) {
            if n == 0 {
                break;
            }
        }
        return false;
    }
    true
}

fn write_http_bytes_mode(
    stream: &mut TcpStream,
    status: &str,
    content_type: &str,
    csp: &str,
    extra_headers: &str,
    body: &[u8],
    keep_alive: bool,
) -> bool {
    write_http_bytes_with_cache(
        stream,
        status,
        content_type,
        csp,
        extra_headers,
        body,
        keep_alive,
        NO_STORE_CACHE_CONTROL,
        None,
    )
}

#[expect(
    clippy::too_many_arguments,
    reason = "HTTP response fields grouped on one write path"
)]
fn write_http_bytes_with_cache(
    stream: &mut TcpStream,
    status: &str,
    content_type: &str,
    csp: &str,
    extra_headers: &str,
    body: &[u8],
    keep_alive: bool,
    cache_control: &str,
    etag: Option<&str>,
) -> bool {
    let x_frame_options = if csp.contains("frame-ancestors 'none'") {
        "X-Frame-Options: DENY\r\n"
    } else {
        "X-Frame-Options: SAMEORIGIN\r\n"
    };
    let conn_header = if keep_alive {
        "Connection: keep-alive\r\nKeep-Alive: timeout=1, max=128\r\n"
    } else {
        "Connection: close\r\n"
    };
    let etag_header = etag.map_or_else(String::new, |value| format!("ETag: \"{value}\"\r\n"));
    let head = format!(
        "HTTP/1.1 {status}\r\nContent-Type: {content_type}\r\nContent-Length: {}\r\nContent-Security-Policy: {csp}\r\n{x_frame_options}X-Content-Type-Options: nosniff\r\nCache-Control: {cache_control}\r\n{etag_header}{extra_headers}{conn_header}\r\n",
        body.len()
    );
    let wrote_ok = if body.is_empty() {
        stream.write_all(head.as_bytes()).is_ok()
    } else {
        let mut slices = [IoSlice::new(head.as_bytes()), IoSlice::new(body)];
        write_all_vectored(stream, &mut slices).is_ok()
    };
    finish_http_write(stream, wrote_ok, keep_alive)
}

fn etag_matches(if_none_match: Option<&str>, etag: &str) -> bool {
    let Some(header) = if_none_match else {
        return false;
    };
    header.split(',').any(|candidate| {
        let candidate = candidate.trim();
        if candidate == "*" {
            return true;
        }
        let candidate = candidate.strip_prefix("W/").unwrap_or(candidate).trim();
        candidate
            .strip_prefix('"')
            .and_then(|value| value.strip_suffix('"'))
            .is_some_and(|value| value == etag)
    })
}

struct StaticAsset<'a> {
    content_type: &'a str,
    csp: &'a str,
    extra_headers: &'a str,
    body: &'a [u8],
    etag: &'a str,
}

fn write_static_response(
    stream: &mut TcpStream,
    asset: StaticAsset<'_>,
    keep_alive: bool,
    if_none_match: Option<&str>,
) -> bool {
    if etag_matches(if_none_match, asset.etag) {
        let x_frame_options = if asset.csp.contains("frame-ancestors 'none'") {
            "X-Frame-Options: DENY\r\n"
        } else {
            "X-Frame-Options: SAMEORIGIN\r\n"
        };
        let conn_header = if keep_alive {
            "Connection: keep-alive\r\nKeep-Alive: timeout=1, max=128\r\n"
        } else {
            "Connection: close\r\n"
        };
        let head = format!(
            "HTTP/1.1 304 Not Modified\r\nContent-Security-Policy: {}\r\n{x_frame_options}X-Content-Type-Options: nosniff\r\nCache-Control: {STATIC_CACHE_CONTROL}\r\nETag: \"{}\"\r\n{}{conn_header}\r\n",
            asset.csp, asset.etag, asset.extra_headers
        );
        let wrote_ok = stream.write_all(head.as_bytes()).is_ok();
        return finish_http_write(stream, wrote_ok, keep_alive);
    }
    write_http_bytes_with_cache(
        stream,
        "200 OK",
        asset.content_type,
        asset.csp,
        asset.extra_headers,
        asset.body,
        keep_alive,
        STATIC_CACHE_CONTROL,
        Some(asset.etag),
    )
}

fn write_http_413(stream: &mut TcpStream) {
    let body = format!(
        "{{\"status\":\"payload_too_large\",\"message\":\"HTTP 본문 크기가 허용 한도(IPC {}MiB, 기타 1MiB)를 초과했습니다.\"}}",
        MAX_IPC_HTTP_BODY_BYTES / 1_048_576
    );
    write_http_response(
        stream,
        "413 Payload Too Large",
        "application/json; charset=utf-8",
        &body,
    );
}

fn write_http_400_framing(stream: &mut TcpStream) {
    write_http_response(
        stream,
        "400 Bad Request",
        "application/json; charset=utf-8",
        "{\"status\":\"bad_request\",\"message\":\"요청 헤더가 올바르지 않습니다.\"}",
    );
}

fn apply_remaining_read_timeout(stream: &TcpStream, deadline: Instant, max_step: Duration) -> bool {
    let Some(remaining) = deadline.checked_duration_since(Instant::now()) else {
        return false;
    };
    if remaining.is_zero() {
        return false;
    }
    let step_timeout = remaining.min(max_step);
    stream.set_read_timeout(Some(step_timeout)).is_ok()
}

/// CSP of the editor document. It names the origin the page was opened from instead of `'self'`:
/// the editor frame has an opaque origin and WebKit does not match `'self'` there, so it would
/// block the frame's scripts before any request (see `hwp_bundle::studio_csp_for_origin`). The
/// origin comes from the `Host` header, which `forbidden_header_message` already limited to
/// loopback names; without a usable one the page is taken to be at `127.0.0.1`.
fn studio_csp_for_host(host: Option<&str>, port: u16) -> String {
    hwp_bundle::studio_csp_for_origin(&origin_of_host(host, port))
        .unwrap_or_else(|| hwp_bundle::STUDIO_CSP.to_string())
}

/// CSP of the equation page (`hwp_bundle::MATH_EDITOR_CSP`) for the origin it was opened from.
fn math_editor_csp_for_host(host: Option<&str>, port: u16) -> String {
    hwp_bundle::math_editor_csp_for_origin(&origin_of_host(host, port))
        .unwrap_or_else(|| hwp_bundle::MATH_EDITOR_CSP.to_string())
}

/// The origin a page was opened from, taken from the `Host` header when it is a loopback name with this server's port.
fn origin_of_host(host: Option<&str>, port: u16) -> String {
    host.map(str::trim)
        .filter(|host| is_allowed_host(host, port) && host.ends_with(&format!(":{port}")))
        .map_or_else(
            || format!("http://127.0.0.1:{port}"),
            |host| format!("http://{host}"),
        )
}

/// Serves one file of the hwp-studio bundle (binary body, exact MIME type, iframe CSP). Anything
/// that is not a plain file path inside the bundle, or a bundle that is not present, is a 404.
fn write_bundle_file(
    stream: &mut TcpStream,
    request_path: &str,
    csp: &str,
    keep_alive: bool,
    if_none_match: Option<&str>,
) -> bool {
    let path_only = request_path.split(['?', '#']).next().unwrap_or("");
    let file =
        hwp_bundle::sanitize_relative_path(path_only).and_then(|rel| hwp_bundle::lookup(&rel));
    match file {
        Some(file) => write_static_response(
            stream,
            StaticAsset {
                content_type: file.content_type,
                csp,
                extra_headers: hwp_bundle::STUDIO_CORS_HEADER,
                body: &file.bytes,
                etag: &file.etag,
            },
            keep_alive,
            if_none_match,
        ),
        None => {
            write_http_bytes(
                stream,
                "404 Not Found",
                "application/json; charset=utf-8",
                csp,
                hwp_bundle::STUDIO_CORS_HEADER,
                b"{\"status\":\"not_found\"}",
            );
            false
        }
    }
}

/// Why reading a request stopped early.
enum ReadStop {
    /// Connection closed, timed out or failed: drop silently.
    Drop,
    /// Request exceeded the size budget: answer 413.
    TooLarge,
}

const READ_CHUNK_BYTES: usize = 64 * 1024;
const HEADER_TERMINATOR: &[u8; 4] = b"\r\n\r\n";

/// The header length when `buf` holds the terminator; the first `before` bytes were searched already
/// (a terminator may begin up to three bytes before the new data), so a byte-at-a-time client costs one scan step per byte.
fn header_end_after(buf: &[u8], before: usize) -> Option<usize> {
    let from = before.saturating_sub(HEADER_TERMINATOR.len() - 1);
    buf[from..]
        .windows(HEADER_TERMINATOR.len())
        .position(|w| w == HEADER_TERMINATOR)
        .map(|pos| from + pos + HEADER_TERMINATOR.len())
}

/// Reads from `stream` until the header terminator arrives; returns the header length.
fn read_until_headers(
    stream: &mut TcpStream,
    deadline: Instant,
    max_step: Duration,
    buf: &mut Vec<u8>,
    chunk: &mut [u8],
) -> Result<usize, ReadStop> {
    loop {
        if !apply_remaining_read_timeout(stream, deadline, max_step) {
            return Err(ReadStop::Drop);
        }
        let n = match stream.read(chunk) {
            Ok(0) | Err(_) => return Err(ReadStop::Drop),
            Ok(n) => n,
        };
        let before = buf.len();
        buf.extend_from_slice(&chunk[..n]);
        if let Some(end) = header_end_after(buf, before) {
            return Ok(end);
        }
        if buf.len() > MAX_HTTP_BODY_BYTES {
            return Err(ReadStop::TooLarge);
        }
    }
}

/// Reads the body until `header_end + content_length` bytes are buffered.
fn read_request_body(
    stream: &mut TcpStream,
    deadline: Instant,
    buf: &mut Vec<u8>,
    (header_end, content_length, body_limit): (usize, usize, usize),
) -> Result<(), ReadStop> {
    if buf.len() >= header_end + content_length {
        return Ok(());
    }
    // Grow toward the declared length as bytes arrive; never pre-commit the full IPC budget
    // for a client that has only sent headers.
    buf.reserve(
        (header_end + content_length)
            .saturating_sub(buf.len())
            .min(MAX_HTTP_BODY_BYTES),
    );
    let mut chunk = vec![0u8; READ_CHUNK_BYTES.min(content_length.max(HEADER_READ_STACK_BYTES))];
    while buf.len() < header_end + content_length {
        if !apply_remaining_read_timeout(stream, deadline, Duration::from_millis(1500)) {
            return Err(ReadStop::Drop);
        }
        let n = match stream.read(&mut chunk) {
            Ok(0) | Err(_) => return Err(ReadStop::Drop),
            Ok(n) => n,
        };
        buf.extend_from_slice(&chunk[..n]);
        if buf.len() > header_end + body_limit {
            return Err(ReadStop::TooLarge);
        }
    }
    Ok(())
}

fn finish_read_stop(stream: &mut TcpStream, stop: ReadStop) {
    if matches!(stop, ReadStop::TooLarge) {
        write_http_413(stream);
    }
}

/// Request headers that influence routing and limits.
#[derive(Default)]
struct RequestHeaders {
    content_length: usize,
    host: Option<String>,
    origin: Option<String>,
    /// The page's IPC client sent [`IPC_REQUEST_HEADER`].
    ipc_marker: bool,
    /// Client requested `Connection: close`.
    wants_close: bool,
    /// Client accepts `text/event-stream` SSE responses.
    wants_sse: bool,
    /// `If-None-Match` validator sent by a cached client for static assets.
    if_none_match: Option<String>,
}

/// Why the header block was refused.
enum HeaderError {
    /// `Content-Length` above the body limit: 413.
    TooLarge,
    /// A bad or repeated `Content-Length`, a `Transfer-Encoding`, or a repeated `Host` or `Origin`
    /// (RFC 9112 3.2, 6.3): 400.
    BadFraming,
}

/// Header of a `POST /api/ipc` request that only the page's own IPC client sends. A script on
/// another origin cannot add a custom header without a CORS preflight, which this server never
/// answers, so a request without it (an Origin-less one from a plain HTTP client included) is
/// refused.
const IPC_REQUEST_HEADER: &str = "x-consorsoffice-ipc";

/// Parses the header lines. A repeated `Content-Length`, `Host` or `Origin` is refused even when the
/// values agree: the one to trust would be a guess. So is any `Transfer-Encoding`.
fn parse_request_headers<'a>(
    lines: impl Iterator<Item = &'a str>,
    body_limit: usize,
) -> Result<RequestHeaders, HeaderError> {
    let mut headers = RequestHeaders::default();
    let mut length_seen = false;
    for line in lines {
        let Some((k, v)) = line.split_once(':') else {
            continue;
        };
        let key = k.trim();
        let value = v.trim();
        if key.eq_ignore_ascii_case("content-length") {
            if length_seen || value.is_empty() || !value.bytes().all(|b| b.is_ascii_digit()) {
                return Err(HeaderError::BadFraming);
            }
            length_seen = true;
            headers.content_length = value
                .parse::<usize>()
                .ok()
                .filter(|&len| len <= body_limit)
                .ok_or(HeaderError::TooLarge)?;
        } else if key.eq_ignore_ascii_case("transfer-encoding") {
            // Only a body with a `Content-Length` is read; another framing is refused.
            return Err(HeaderError::BadFraming);
        } else if key.eq_ignore_ascii_case("host") {
            // The checks look at one value: with two, the one in use may be the unchecked one.
            if headers.host.replace(value.to_string()).is_some() {
                return Err(HeaderError::BadFraming);
            }
        } else if key.eq_ignore_ascii_case("origin") {
            if headers.origin.replace(value.to_string()).is_some() {
                return Err(HeaderError::BadFraming);
            }
        } else if key.eq_ignore_ascii_case(IPC_REQUEST_HEADER) {
            headers.ipc_marker = value == "1";
        } else if key.eq_ignore_ascii_case("connection")
            && value
                .split(',')
                .any(|tok| tok.trim().eq_ignore_ascii_case("close"))
        {
            headers.wants_close = true;
        } else if key.eq_ignore_ascii_case("accept")
            && value.split(',').any(|part| {
                part.split(';')
                    .next()
                    .is_some_and(|media| media.trim().eq_ignore_ascii_case("text/event-stream"))
            })
        {
            headers.wants_sse = true;
        } else if key.eq_ignore_ascii_case("if-none-match") {
            match &mut headers.if_none_match {
                Some(existing) => {
                    existing.push_str(", ");
                    existing.push_str(value);
                }
                None => headers.if_none_match = Some(value.to_string()),
            }
        }
    }
    Ok(headers)
}

/// Rejection message for a disallowed `Host` (any method) or `Origin` (POST only) header, or an IPC
/// request that lacks the page's marker header.
fn forbidden_header_message(
    headers: &RequestHeaders,
    method: &str,
    path: &str,
    port: u16,
) -> Option<&'static str> {
    if headers
        .host
        .as_deref()
        .is_none_or(|host| !is_allowed_host(host, port))
    {
        return Some("{\"status\":\"forbidden\",\"message\":\"허용되지 않은 Host 헤더입니다.\"}");
    }
    let bad_origin = method == "POST"
        && headers
            .origin
            .as_deref()
            .is_some_and(|origin| !is_allowed_origin(origin, port));
    if bad_origin {
        return Some("{\"status\":\"forbidden\",\"message\":\"허용되지 않은 Origin 헤더입니다.\"}");
    }
    (method == "POST" && is_ipc_path(path) && !headers.ipc_marker)
        .then_some("{\"status\":\"forbidden\",\"message\":\"IPC 요청 헤더가 없습니다.\"}")
}

/// Whether `path` addresses the IPC endpoint (launch parameters after `?` do not matter).
fn is_ipc_path(path: &str) -> bool {
    path.split('?').next() == Some("/api/ipc")
}

fn is_streaming_copilot_entries(entries: Option<&[(String, StrictJsonValue)]>) -> bool {
    let Some(entries) = entries else {
        return false;
    };
    StrictJsonValue::get_str(entries, "action") == Some("copilot_run")
        && StrictJsonValue::get_field(entries, "stream").and_then(StrictJsonValue::as_bool)
            == Some(true)
        && StrictJsonValue::get_str(entries, "requestId").is_some_and(|id| !id.is_empty())
}

fn write_sse_frame(stream: &mut TcpStream, event: &str, data: &str) -> bool {
    let mut frame = String::with_capacity(event.len() + data.len() + 24);
    frame.push_str("event: ");
    frame.push_str(event);
    frame.push('\n');
    for line in data.split('\n') {
        frame.push_str("data: ");
        frame.push_str(line.strip_suffix('\r').unwrap_or(line));
        frame.push('\n');
    }
    frame.push('\n');
    stream.write_all(frame.as_bytes()).is_ok() && stream.flush().is_ok()
}

/// Formats a [`CopilotStreamEvent`] as JSON for the SSE `piece` channel (text or telemetry).
pub(crate) fn format_sse_stream_event_json(ev: &CopilotStreamEvent<'_>) -> String {
    let req_id = ConsorsOfficeIpcRouter::escape_json_str(ev.request_id);
    match ev.kind {
        CopilotStreamKind::Text => {
            let text = ConsorsOfficeIpcRouter::escape_json_str(ev.text);
            format!(
                "{{\"requestId\":\"{req_id}\",\"seq\":{},\"text\":\"{text}\"}}",
                ev.seq
            )
        }
        CopilotStreamKind::Telemetry(t) => {
            let phase_clean = crate::copilot::types::sanitize_telemetry_field(
                t.phase_label,
                crate::copilot::types::MAX_TELEMETRY_LABEL_BYTES,
            );
            let phase = ConsorsOfficeIpcRouter::escape_json_str(&phase_clean);
            let mut out = format!(
                "{{\"requestId\":\"{req_id}\",\"seq\":{},\"text\":\"\",\"kind\":\"telemetry\",\"phaseLabel\":\"{phase}\"",
                ev.seq
            );
            if let Some(cursor) = t.cursor_target {
                let cursor_clean = crate::copilot::types::sanitize_telemetry_field(
                    cursor,
                    crate::copilot::types::MAX_TELEMETRY_TARGET_BYTES,
                );
                if !cursor_clean.is_empty() {
                    out.push_str(",\"cursorTarget\":\"");
                    ConsorsOfficeIpcRouter::escape_json_into(&mut out, &cursor_clean);
                    out.push('"');
                }
            }
            if let Some(bounds) = t.affected_bounds {
                let bounds_clean = crate::copilot::types::sanitize_telemetry_field(
                    bounds,
                    crate::copilot::types::MAX_TELEMETRY_TARGET_BYTES,
                );
                if !bounds_clean.is_empty() {
                    out.push_str(",\"affectedBounds\":\"");
                    ConsorsOfficeIpcRouter::escape_json_into(&mut out, &bounds_clean);
                    out.push('"');
                }
            }
            if !t.warning_cells.is_empty() {
                out.push_str(",\"warningCells\":[");
                for (i, cell) in t.warning_cells.iter().take(64).enumerate() {
                    if i > 0 {
                        out.push(',');
                    }
                    let cell_clean = crate::copilot::types::sanitize_telemetry_field(
                        cell,
                        crate::copilot::types::MAX_TELEMETRY_TARGET_BYTES,
                    );
                    out.push('"');
                    ConsorsOfficeIpcRouter::escape_json_into(&mut out, &cell_clean);
                    out.push('"');
                }
                out.push(']');
            }
            out.push('}');
            out
        }
    }
}

fn dispatch_copilot_sse_request(
    stream: &mut TcpStream,
    cmd: &str,
    payload: &str,
    entries: Option<&[(String, StrictJsonValue)]>,
) {
    let _ = stream.set_write_timeout(Some(SSE_WRITE_TIMEOUT));
    let head = format!(
        "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream; charset=utf-8\r\nContent-Security-Policy: {MAIN_CSP}\r\nX-Frame-Options: DENY\r\nX-Content-Type-Options: nosniff\r\nCache-Control: no-store\r\nX-Accel-Buffering: no\r\nConnection: close\r\n\r\n"
    );
    if stream.write_all(head.as_bytes()).is_err() || stream.flush().is_err() {
        let _ = stream.shutdown(std::net::Shutdown::Write);
        return;
    }
    let shared_stream = std::cell::RefCell::new(stream);
    let write_failed = std::cell::Cell::new(false);
    let event_sink: &CopilotEventSink<'_> = &|ev| {
        if write_failed.get() {
            return;
        }
        let json = format_sse_stream_event_json(ev);
        if !write_sse_frame(*shared_stream.borrow_mut(), "piece", &json) {
            write_failed.set(true);
            let _ = crate::copilot::cancel::cancel_request(ev.request_id);
        }
    };
    let llm_stream: &CopilotStreamClient<'_> =
        &|req, sink| crate::copilot::llm_client::send_local_http_streaming(req, Some(sink));
    let writers = ShellWriters {
        llm_stream: Some(llm_stream),
        copilot_events: Some(event_sink),
        ..ShellWriters::default()
    };
    let result = ConsorsOfficeIpcRouter::dispatch_pre_parsed(cmd, payload, "", writers, entries);
    if !write_failed.get() {
        let mut s = shared_stream.borrow_mut();
        match result {
            Ok(json) => {
                let _ = write_sse_frame(*s, "result", &json);
            }
            Err(err) => {
                let escaped = ConsorsOfficeIpcRouter::escape_json_str(&err.to_string());
                let body = format!(
                    "{{\"status\":\"error\",\"error\":\"{escaped}\",\"message\":\"{escaped}\"}}"
                );
                let _ = write_sse_frame(*s, "error", &body);
            }
        }
    }
    let _ = shared_stream
        .borrow_mut()
        .shutdown(std::net::Shutdown::Write);
}

enum ServerIpcHandler {
    /// The default router: HTTP may hand over the parsed payload so it is parsed only once.
    Router,
    /// A caller-supplied `Fn(&str, &str)` handler receives the payload string as before.
    Custom(Arc<IpcDispatchFn>),
}

fn handle_http_connection(
    stream: &mut TcpStream,
    port: u16,
    ipc_handler: &ServerIpcHandler,
    allow_copilot_sse: bool,
    stop: &AtomicBool,
) {
    let deadline = Instant::now() + MAX_CONNECTION_DURATION;
    let _ = stream.set_write_timeout(Some(Duration::from_millis(1500)));

    let mut buf = Vec::with_capacity(2048);
    let mut header_chunk = [0u8; HEADER_READ_STACK_BYTES];

    for req_index in 0..MAX_KEEP_ALIVE_REQUESTS {
        if stop.load(Ordering::Acquire) {
            break;
        }
        buf.clear();
        let header_step_timeout = if req_index == 0 {
            Duration::from_millis(1500)
        } else {
            KEEP_ALIVE_IDLE_TIMEOUT
        };
        let header_end = match read_until_headers(
            stream,
            deadline,
            header_step_timeout,
            &mut buf,
            &mut header_chunk,
        ) {
            Ok(end) => end,
            Err(stop_reason) => return finish_read_stop(stream, stop_reason),
        };

        let header_str = String::from_utf8_lossy(&buf[..header_end]).into_owned();
        let mut lines = header_str.lines();
        let Some(req_line) = lines.next() else {
            return;
        };
        let mut parts = req_line.split_whitespace();
        let method = parts.next().unwrap_or("GET");
        let path = parts.next().unwrap_or("/");
        let version = parts.next().unwrap_or("HTTP/1.0");
        let body_limit = if method == "POST" && is_ipc_path(path) {
            MAX_IPC_HTTP_BODY_BYTES
        } else {
            MAX_HTTP_BODY_BYTES
        };

        let headers = match parse_request_headers(lines, body_limit) {
            Ok(headers) => headers,
            Err(HeaderError::TooLarge) => return write_http_413(stream),
            Err(HeaderError::BadFraming) => return write_http_400_framing(stream),
        };
        if let Some(message) = forbidden_header_message(&headers, method, path, port) {
            return write_http_response(
                stream,
                "403 Forbidden",
                "application/json; charset=utf-8",
                message,
            );
        }
        let content_length = headers.content_length;
        if let Err(stop_reason) = read_request_body(
            stream,
            deadline,
            &mut buf,
            (header_end, content_length, body_limit),
        ) {
            return finish_read_stop(stream, stop_reason);
        }

        // Only reuse the socket for clean, non-pipelined HTTP/1.1 static GETs while enough
        // connection lifetime remains to honor the advertised `Keep-Alive: timeout=1` window.
        let allow_keep_alive = version == "HTTP/1.1"
            && method == "GET"
            && content_length == 0
            && buf.len() == header_end
            && !headers.wants_close
            && req_index + 1 < MAX_KEEP_ALIVE_REQUESTS
            && deadline.saturating_duration_since(Instant::now()) > KEEP_ALIVE_IDLE_TIMEOUT
            && !stop.load(Ordering::Acquire);

        let body_slice = &buf[header_end..header_end + content_length];

        if method == "GET" && path.starts_with(hwp_bundle::BUNDLE_URL_PREFIX) {
            let kept = write_bundle_file(
                stream,
                path,
                &studio_csp_for_host(headers.host.as_deref(), port),
                allow_keep_alive,
                headers.if_none_match.as_deref(),
            );
            if kept {
                continue;
            }
            return;
        }

        // Document windows are addressed with launch parameters (`/?module=DOC&win=...`); routing ignores them.
        let route = path.split('?').next().unwrap_or("/");
        if method == "GET" {
            if let Some((ct, etag, bytes)) = webui_assets::static_binary_asset(route) {
                let extra = if hwp_bundle::is_math_font_request_path(route) {
                    hwp_bundle::STUDIO_CORS_HEADER
                } else {
                    ""
                };
                let kept = write_static_response(
                    stream,
                    StaticAsset {
                        content_type: ct,
                        csp: MAIN_CSP,
                        extra_headers: extra,
                        body: bytes,
                        etag,
                    },
                    allow_keep_alive,
                    headers.if_none_match.as_deref(),
                );
                if kept {
                    continue;
                }
                return;
            }
            if let Some((ct, etag, body)) = webui_assets::static_asset(route) {
                let math_csp;
                let csp = if route == hwp_bundle::MATH_EDITOR_ROUTE {
                    math_csp = math_editor_csp_for_host(headers.host.as_deref(), port);
                    math_csp.as_str()
                } else {
                    MAIN_CSP
                };
                let kept = write_static_response(
                    stream,
                    StaticAsset {
                        content_type: ct,
                        csp,
                        extra_headers: "",
                        body: body.as_bytes(),
                        etag,
                    },
                    allow_keep_alive,
                    headers.if_none_match.as_deref(),
                );
                if kept {
                    continue;
                }
                return;
            }
        }
        let (status, content_type, response_body) = match (method, route) {
            ("POST", "/api/ipc") => {
                let parsed = std::str::from_utf8(body_slice)
                    .map_err(|_| {
                        ConsorsOfficeError::InvalidArgument(
                            "HTTP 본문이 유효한 UTF-8 문자열이 아닙니다.".to_string(),
                        )
                    })
                    .and_then(parse_ipc_http_request);
                let dispatched = match parsed {
                    Err(err) => Err(err),
                    Ok(mut request) => {
                        let entries = if request.command == "run_smart_assistant"
                            && matches!(ipc_handler, ServerIpcHandler::Router)
                        {
                            request.parsed_payload.take().or_else(|| {
                                ConsorsOfficeIpcRouter::parse_smart_assistant_entries(
                                    &request.payload,
                                )
                            })
                        } else {
                            None
                        };
                        if allow_copilot_sse
                            && headers.wants_sse
                            && request.command == "run_smart_assistant"
                            && is_streaming_copilot_entries(entries.as_deref())
                        {
                            dispatch_copilot_sse_request(
                                stream,
                                &request.command,
                                &request.payload,
                                entries.as_deref(),
                            );
                            return;
                        }
                        match ipc_handler {
                            ServerIpcHandler::Router => {
                                ConsorsOfficeIpcRouter::dispatch_pre_parsed(
                                    &request.command,
                                    &request.payload,
                                    "",
                                    ShellWriters::default(),
                                    entries.as_deref(),
                                )
                            }
                            ServerIpcHandler::Custom(handler) => {
                                handler(&request.command, &request.payload)
                            }
                        }
                    }
                };
                match dispatched {
                    Ok(json) => (
                        "200 OK",
                        "application/json; charset=utf-8",
                        Cow::Owned(json),
                    ),
                    Err(err) => {
                        let escaped = ConsorsOfficeIpcRouter::escape_json_str(&err.to_string());
                        (
                            "400 Bad Request",
                            "application/json; charset=utf-8",
                            Cow::Owned(format!(
                                "{{\"status\":\"error\",\"error\":\"{escaped}\",\"message\":\"{escaped}\"}}"
                            )),
                        )
                    }
                }
            }
            _ => (
                "404 Not Found",
                "application/json; charset=utf-8",
                Cow::Borrowed("{\"status\":\"not_found\"}"),
            ),
        };

        let keep_static = allow_keep_alive && status == "200 OK";
        let kept = write_http_bytes_mode(
            stream,
            status,
            content_type,
            MAIN_CSP,
            "",
            response_body.as_bytes(),
            keep_static,
        );
        if !kept {
            return;
        }
    }
}

pub fn serve_http_on_listener(listener: TcpListener, stop: Arc<AtomicBool>) {
    serve_http_on_listener_inner(listener, stop, ServerIpcHandler::Router, true);
}

pub fn serve_http_on_listener_with_handler(
    listener: TcpListener,
    stop: Arc<AtomicBool>,
    ipc_handler: Arc<IpcDispatchFn>,
) {
    serve_http_on_listener_inner(listener, stop, ServerIpcHandler::Custom(ipc_handler), false);
}

fn serve_http_on_listener_inner(
    listener: TcpListener,
    stop: Arc<AtomicBool>,
    ipc_handler: ServerIpcHandler,
    allow_copilot_sse: bool,
) {
    let bound_port = listener.local_addr().map(|a| a.port()).unwrap_or(8787);
    let _ = listener.set_nonblocking(true);
    let ipc_handler = Arc::new(ipc_handler);
    let active_threads = Arc::new(AtomicUsize::new(0));
    let mut workers: Vec<thread::JoinHandle<()>> = Vec::new();
    let mut idle_sleep_ms: u64 = 1;

    while !stop.load(Ordering::Acquire) {
        let mut idx = 0usize;
        while idx < workers.len() {
            if workers[idx].is_finished() {
                let _ = workers.swap_remove(idx).join();
            } else {
                idx += 1;
            }
        }

        match listener.accept() {
            Ok((mut stream, _)) => {
                idle_sleep_ms = 1;
                // BSD/macOS sockets inherit O_NONBLOCK from the listener; restore blocking mode so timeouts apply.
                let _ = stream.set_nonblocking(false);
                let _ = stream.set_nodelay(true);
                if let Some(slot_guard) =
                    ConnectionSlotGuard::try_acquire(&active_threads, MAX_CONCURRENT_HTTP_THREADS)
                {
                    let handler = Arc::clone(&ipc_handler);
                    let worker_stop = Arc::clone(&stop);
                    workers.push(thread::spawn(move || {
                        let _guard = slot_guard;
                        let outcome = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                            handle_http_connection(
                                &mut stream,
                                bound_port,
                                handler.as_ref(),
                                allow_copilot_sse,
                                &worker_stop,
                            );
                        }));
                        if outcome.is_err() {
                            let _ = stream.set_write_timeout(Some(Duration::from_millis(500)));
                            write_http_response(
                                &mut stream,
                                "500 Internal Server Error",
                                "application/json; charset=utf-8",
                                "{\"status\":\"internal_error\",\"message\":\"내부 요청 처리 중 오류가 발생했습니다.\"}",
                            );
                        }
                    }));
                } else {
                    let _ = stream.set_write_timeout(Some(Duration::from_millis(500)));
                    write_http_response(
                        &mut stream,
                        "503 Service Unavailable",
                        "application/json; charset=utf-8",
                        "{\"status\":\"service_unavailable\",\"message\":\"동시 요청 한도를 초과했습니다.\"}",
                    );
                }
            }
            Err(ref err) if err.kind() == std::io::ErrorKind::WouldBlock => {
                thread::sleep(Duration::from_millis(idle_sleep_ms));
                idle_sleep_ms = (idle_sleep_ms * 2).min(15);
            }
            Err(_) => {
                thread::sleep(Duration::from_millis(15));
            }
        }
    }

    for worker in workers {
        let _ = worker.join();
    }
}

/// Binds the loopback listener. A user-specified port (`allow_fallback == false`)
/// is bound exactly or the error is returned; only the default port may move to
/// 8788..=8800 and finally an ephemeral port.
pub(crate) fn bind_with_fallback(
    preferred_port: u16,
    allow_fallback: bool,
) -> std::io::Result<TcpListener> {
    let first = TcpListener::bind(format!("127.0.0.1:{preferred_port}"));
    if first.is_ok() || !allow_fallback {
        return first;
    }
    for candidate in 8788..=8800 {
        if let Ok(listener) = TcpListener::bind(format!("127.0.0.1:{candidate}")) {
            return Ok(listener);
        }
    }
    TcpListener::bind("127.0.0.1:0")
}

fn try_open_desktop_browser(url: &str) {
    #[cfg(target_os = "windows")]
    {
        let _ = std::process::Command::new("cmd")
            .args(["/C", "start", "", url])
            .spawn();
    }
    #[cfg(target_os = "macos")]
    {
        let _ = std::process::Command::new("open").arg(url).spawn();
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        let _ = std::process::Command::new("xdg-open").arg(url).spawn();
    }
}

pub fn serve_webui(port: crate::cli_args::ServePort, open_browser: bool) -> ExitCode {
    let preferred_port = port.port();
    let listener = match bind_with_fallback(preferred_port, port.allows_fallback()) {
        Ok(l) => l,
        Err(err) if !port.allows_fallback() => {
            eprintln!(
                "error: port {preferred_port} on 127.0.0.1 is unavailable ({err}). \
                 Choose another port with --serve <PORT>, or use --serve without a port \
                 to try the default {} with automatic fallback.",
                crate::cli_args::DEFAULT_SERVE_PORT
            );
            return ExitCode::FAILURE;
        }
        Err(err) => {
            eprintln!("Failed to bind 127.0.0.1:{preferred_port}: {err}");
            return ExitCode::FAILURE;
        }
    };
    let bound_port = listener
        .local_addr()
        .map(|a| a.port())
        .unwrap_or(preferred_port);
    let url = format!("http://127.0.0.1:{bound_port}");
    println!("ConsorsOffice WebUI Server listening on {url}");
    println!("{SERVE_DEV_ONLY_NOTICE}");
    if open_browser {
        try_open_desktop_browser(&url);
    }
    serve_http_on_listener(listener, Arc::new(AtomicBool::new(false)));
    ExitCode::SUCCESS
}

#[cfg(test)]
#[path = "http_server_tests.rs"]
mod tests;
