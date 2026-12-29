//! 참조 구현: microsoft/FreeHand (MIT License, Copyright (c) Microsoft Corporation),
//! 커밋 `67a968330f376e5b3791e2778caf27cd908c5781`,
//! `src/freehand/runtime/providers.py:567-632` (`_StallWatch` HTTPS keep-alive 무시 유휴 타임아웃 개념).
//!
//! 데스크톱 HTTPS(OS `native-tls` + 직접 HTTP/1.1 소켓)·DNS 핀 고정·0-리다이렉트 모델 전송기 및 로컬 루프백 브리지.
//!
//! Desktop HTTP(S) model transport using direct pinned `TcpStream` + OS `native-tls` + clean-room
//! HTTP/1.1 wire exchange (`consorsoffice_app::copilot::wire`), zero-redirect enforcement,
//! `Accept-Encoding: identity`, an 8 MiB request ceiling, a 512 KiB non-streaming response ceiling,
//! and a 4 MiB streaming response ceiling.
//!
//! Cancellation: loopback HTTP attaches the TCP socket and polls with `CANCEL_POLL`, while remote
//! HTTPS attaches the TCP socket before the TLS handshake and uses the idle timeout (`60s`/`90s`)
//! rather than a short `SO_RCVTIMEO` so OS TLS record framing is never interrupted mid-record.
//! `copilot_cancel` shuts down the attached socket to unblock handshake, write, and read promptly.

use crate::enterprise_policy::{self, EnterprisePolicy, ProxyEndpoint};
use consorsoffice_app::copilot::cancel::CancelHandle;
use consorsoffice_app::copilot::llm_client::{
    send_local_http_streaming_with_lan, validate_wire_headers,
};
use consorsoffice_app::copilot::ssrf::{
    is_disallowed_internal_hostname, is_lan_or_loopback_ip, is_public_ip, validate_endpoint_query,
};
use consorsoffice_app::copilot::types::{
    ChunkSink, HttpMethod, NetworkMode, MAX_LLM_REQUEST_BYTES,
};
use consorsoffice_app::copilot::wire::{
    exchange_http_over_stream_with_config, StreamIoConfig, WireStream,
};
use consorsoffice_app::{
    CopilotLlmRequest, CopilotStreamEvent, CopilotStreamKind, WireTransportError,
};
use consorsoffice_formats::ConsorsOfficeError;
use std::io::{Read, Write};
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr, TcpStream, ToSocketAddrs};
use std::time::{Duration, Instant};

/// What the page receives for one piece of the answer (`requestId` ties it to the question, `seq` counts from 0).
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StreamPayload {
    request_id: String,
    seq: u32,
    text: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    kind: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    cursor_target: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    phase_label: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    affected_bounds: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    warning_cells: Option<Vec<String>>,
}

impl StreamPayload {
    /// Builds a wire payload from a [`CopilotStreamEvent`], preserving byte-identical JSON for text pieces.
    pub fn from_event(event: &CopilotStreamEvent<'_>) -> Self {
        match event.kind {
            CopilotStreamKind::Text => Self {
                request_id: event.request_id.to_string(),
                seq: event.seq,
                text: event.text.to_string(),
                kind: None,
                cursor_target: None,
                phase_label: None,
                affected_bounds: None,
                warning_cells: None,
            },
            CopilotStreamKind::Telemetry(t) => Self {
                request_id: event.request_id.to_string(),
                seq: event.seq,
                text: String::new(),
                kind: Some("telemetry"),
                cursor_target: t.cursor_target.map(ToString::to_string),
                phase_label: Some(t.phase_label.to_string()),
                affected_bounds: t.affected_bounds.map(ToString::to_string),
                warning_cells: (!t.warning_cells.is_empty()).then(|| {
                    t.warning_cells
                        .iter()
                        .take(64)
                        .map(|c| (*c).to_string())
                        .collect()
                }),
            },
        }
    }
}

/// The page's stream channel: a Tauri IPC channel the page names in the request (`onStream`). Pieces reach that
/// page only and in order, and the page needs no event permission to receive them.
pub type StreamChannel = tauri::ipc::Channel<StreamPayload>;

/// Sends one piece of the streamed answer or telemetry frame to the page that asked.
pub fn send_stream_piece(channel: &StreamChannel, event: &CopilotStreamEvent<'_>) {
    let _ = channel.send(StreamPayload::from_event(event));
}

const CONNECT_TIMEOUT: Duration = Duration::from_secs(15);
const WRITE_TIMEOUT: Duration = Duration::from_secs(15);

/// 오류 문구가 말하는 대로 `127.0.0.1`과 `::1`만 받는다(`127.0.0.0/8` 나머지는 받지 않는다).
fn is_exact_loopback(ip: IpAddr) -> bool {
    ip == IpAddr::V4(Ipv4Addr::LOCALHOST) || ip == IpAddr::V6(Ipv6Addr::LOCALHOST)
}

fn strip_ipv6_brackets(host: &str) -> &str {
    host.strip_prefix('[')
        .and_then(|rest| rest.strip_suffix(']'))
        .unwrap_or(host)
}

fn hosts_match(a: &str, b: &str) -> bool {
    if let (Ok(ip_a), Ok(ip_b)) = (a.parse::<IpAddr>(), b.parse::<IpAddr>()) {
        ip_a == ip_b
    } else {
        a.eq_ignore_ascii_case(b)
    }
}

fn is_safe_wire_token(text: &str) -> bool {
    !text.is_empty() && text.bytes().all(|b| (0x21..=0x7E).contains(&b))
}

#[cfg(test)]
fn validate_request_guards(req: &CopilotLlmRequest) -> Result<Vec<SocketAddr>, WireTransportError> {
    validate_request_guards_for_mode(req, NetworkMode::Cloud, false, false)
}

fn validate_request_guards_for_mode(
    req: &CopilotLlmRequest,
    network_mode: NetworkMode,
    allow_lan_local: bool,
    proxy_active: bool,
) -> Result<Vec<SocketAddr>, WireTransportError> {
    if req.body_json.len() > MAX_LLM_REQUEST_BYTES {
        return Err(WireTransportError::BudgetExceeded(
            "모델 요청 본문이 허용 상한(8 MiB)을 초과했습니다.".to_string(),
        ));
    }
    validate_wire_headers(&req.headers).map_err(|err| match err {
        ConsorsOfficeError::SecurityViolation(msg) => WireTransportError::Security(msg),
        ConsorsOfficeError::ResourceBudgetExceeded(msg) => WireTransportError::BudgetExceeded(msg),
        other => WireTransportError::Protocol(other.to_string()),
    })?;
    if !is_safe_wire_token(&req.host)
        || !is_safe_wire_token(&req.path)
        || !req.path.starts_with('/')
    {
        return Err(WireTransportError::Security(
            "보안 정책상 허용되지 않는 모델 엔드포인트 URL입니다.".to_string(),
        ));
    }

    let parsed = tauri::Url::parse(&req.url).map_err(|_| {
        WireTransportError::Protocol("모델 엔드포인트 URL을 해석할 수 없습니다.".to_string())
    })?;
    let expected_scheme = if req.is_https { "https" } else { "http" };
    let parsed_host = parsed.host_str().map(strip_ipv6_brackets).ok_or_else(|| {
        WireTransportError::Protocol("모델 엔드포인트 URL을 해석할 수 없습니다.".to_string())
    })?;
    let req_host = strip_ipv6_brackets(&req.host);
    let expected_path = match parsed.query() {
        Some(q) => {
            validate_endpoint_query(q).map_err(|err| match err {
                ConsorsOfficeError::SecurityViolation(msg) => WireTransportError::Security(msg),
                other => WireTransportError::Protocol(other.to_string()),
            })?;
            format!("{}?{q}", parsed.path())
        }
        None => parsed.path().to_string(),
    };
    if parsed.scheme() != expected_scheme
        || !parsed.username().is_empty()
        || parsed.password().is_some()
        || parsed.fragment().is_some()
        || !hosts_match(parsed_host, req_host)
        || parsed.port_or_known_default() != Some(req.port)
        || expected_path != req.path
    {
        return Err(WireTransportError::Security(
            "보안 정책상 허용되지 않는 모델 엔드포인트 URL입니다.".to_string(),
        ));
    }

    if req.resolved_addrs.is_empty() {
        let allow_proxy_deferral = req.is_https
            && proxy_active
            && network_mode == NetworkMode::Cloud
            && req_host.parse::<IpAddr>().is_err()
            && !is_disallowed_internal_hostname(req_host);
        if !allow_proxy_deferral {
            return Err(WireTransportError::Protocol(
                "확인된 모델 엔드포인트 IP 주소가 없습니다.".to_string(),
            ));
        }
    }

    for addr in &req.resolved_addrs {
        if addr.port() != req.port {
            return Err(WireTransportError::Security(
                "보안 정책상 허용되지 않는 모델 엔드포인트 URL입니다.".to_string(),
            ));
        }
        match network_mode {
            NetworkMode::Cloud => {
                if req.is_https {
                    if !(is_public_ip(addr.ip())
                        || (allow_lan_local && is_lan_or_loopback_ip(addr.ip())))
                    {
                        return Err(WireTransportError::Security(
                            "사설·루프백 또는 내부 네트워크 모델 엔드포인트는 차단되었습니다."
                                .to_string(),
                        ));
                    }
                } else if !(if allow_lan_local {
                    is_lan_or_loopback_ip(addr.ip())
                } else {
                    is_exact_loopback(addr.ip())
                }) {
                    return Err(WireTransportError::Security(if allow_lan_local {
                        "로컬 HTTP 엔드포인트는 루프백(127.0.0.1, [::1]) 또는 RFC1918·ULA 사내망 주소만 허용됩니다."
                            .to_string()
                    } else {
                        "로컬 HTTP 엔드포인트는 127.0.0.1 또는 [::1]만 허용됩니다.".to_string()
                    }));
                }
            }
            NetworkMode::LanOnly => {
                if req.is_https {
                    if !is_lan_or_loopback_ip(addr.ip()) {
                        return Err(WireTransportError::Security(
                            "사내망 전용(lan_only) 정책에서는 RFC1918·ULA·루프백 주소만 허용됩니다."
                                .to_string(),
                        ));
                    }
                } else if !(if allow_lan_local {
                    is_lan_or_loopback_ip(addr.ip())
                } else {
                    is_exact_loopback(addr.ip())
                }) {
                    return Err(WireTransportError::Security(if allow_lan_local {
                        "로컬 HTTP 엔드포인트는 루프백(127.0.0.1, [::1]) 또는 RFC1918·ULA 사내망 주소만 허용됩니다."
                            .to_string()
                    } else {
                        "로컬 HTTP 엔드포인트는 127.0.0.1 또는 [::1]만 허용됩니다.".to_string()
                    }));
                }
            }
            NetworkMode::LoopbackOnly => {
                if req.is_https || !is_exact_loopback(addr.ip()) {
                    return Err(WireTransportError::Security(
                        "루프백 전용(loopback_only) 정책에서는 127.0.0.1 또는 [::1] 로컬 요청만 허용됩니다."
                            .to_string(),
                    ));
                }
            }
        }
    }

    Ok(req.resolved_addrs.clone())
}

fn validate_locked_provider(
    req: &CopilotLlmRequest,
    policy: &EnterprisePolicy,
) -> Result<(), WireTransportError> {
    if !policy.copilot.lock_provider {
        return Ok(());
    }
    let (Some(locked_provider), Some(locked_base), Some(locked_model)) = (
        policy.copilot.provider.as_deref(),
        policy.copilot.base_url.as_deref(),
        policy.copilot.model.as_deref(),
    ) else {
        return Err(WireTransportError::Security(
            "잠긴 기업 정책에 제공자·엔드포인트·모델이 모두 설정되지 않았습니다.".to_string(),
        ));
    };
    let locked_url = tauri::Url::parse(locked_base).map_err(|_| {
        WireTransportError::Security(
            "잠긴 기업 정책의 엔드포인트 URL이 올바르지 않습니다.".to_string(),
        )
    })?;
    let locked_https = locked_url.scheme() == "https";
    let Some(locked_host) = locked_url.host_str().map(strip_ipv6_brackets) else {
        return Err(WireTransportError::Security(
            "잠긴 기업 정책의 엔드포인트 호스트가 올바르지 않습니다.".to_string(),
        ));
    };
    let req_host = strip_ipv6_brackets(&req.host);
    let (req_path_only, req_query) = match req.path.split_once('?') {
        Some((p, q)) => (p, Some(q)),
        None => (req.path.as_str(), None),
    };
    let locked_prefix = locked_url.path().trim_end_matches('/');
    let is_azure_locked = locked_provider.eq_ignore_ascii_case("azure_openai")
        || locked_provider.eq_ignore_ascii_case("azure");
    let azure_models_probe = is_azure_locked
        && req.method == HttpMethod::Get
        && locked_prefix.starts_with("/openai/deployments/")
        && req_path_only == "/openai/models";
    let path_matches = if azure_models_probe {
        true
    } else if locked_prefix.is_empty() {
        req_path_only.starts_with('/')
    } else {
        req_path_only == locked_prefix
            || req_path_only
                .strip_prefix(locked_prefix)
                .is_some_and(|rest| rest.starts_with('/') || rest.starts_with(':'))
    };
    let query_matches = req_query == locked_url.query();
    if req.is_https != locked_https
        || !hosts_match(req_host, locked_host)
        || locked_url.port_or_known_default() != Some(req.port)
        || !path_matches
        || !query_matches
    {
        return Err(WireTransportError::Security(
            "관리자 정책에 의해 고정된 모델 엔드포인트와 일치하지 않습니다.".to_string(),
        ));
    }
    if req.method == HttpMethod::Post && !req.body_json.is_empty() {
        if locked_provider.eq_ignore_ascii_case("google") {
            let model_seg = locked_model
                .trim()
                .strip_prefix("models/")
                .unwrap_or(locked_model.trim());
            let gen_suffix = format!("/models/{model_seg}:generateContent");
            let stream_suffix = format!("/models/{model_seg}:streamGenerateContent");
            if !(req_path_only.ends_with(&gen_suffix) || req_path_only.ends_with(&stream_suffix)) {
                return Err(WireTransportError::Security(
                    "관리자 정책에 의해 고정된 모델 ID와 일치하지 않습니다.".to_string(),
                ));
            }
        } else {
            let parsed: serde_json::Value = serde_json::from_str(&req.body_json).map_err(|_| {
                WireTransportError::Security(
                    "요청 본문의 모델 정보를 확인할 수 없습니다.".to_string(),
                )
            })?;
            let req_model = parsed
                .get("model")
                .and_then(serde_json::Value::as_str)
                .map(str::trim);
            if req_model != Some(locked_model.trim()) {
                return Err(WireTransportError::Security(
                    "관리자 정책에 의해 고정된 모델 ID와 일치하지 않습니다.".to_string(),
                ));
            }
        }
    }
    Ok(())
}

/// Attaches the TCP socket to `cancel`, enforces handshake timeouts, and runs the OS TLS handshake.
fn connect_tls_cancellable(
    tls: &native_tls::TlsConnector,
    dns_name: &str,
    tcp: TcpStream,
    cancel: &CancelHandle,
) -> Result<native_tls::TlsStream<TcpStream>, WireTransportError> {
    let sni_host = strip_ipv6_brackets(dns_name);
    cancel.attach(&tcp);
    if cancel.is_cancelled() {
        return Err(WireTransportError::Cancelled);
    }
    let _ = tcp.set_read_timeout(Some(CONNECT_TIMEOUT));
    let _ = tcp.set_write_timeout(Some(CONNECT_TIMEOUT));
    tls.connect(sni_host, tcp).map_err(|_| {
        if cancel.is_cancelled() {
            WireTransportError::Cancelled
        } else {
            WireTransportError::Tls(
                "모델 엔드포인트 요청에 실패했습니다 (TLS 연결에 실패했습니다).".to_string(),
            )
        }
    })
}

struct TlsWire(native_tls::TlsStream<TcpStream>);

impl Read for TlsWire {
    fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
        self.0.read(buf)
    }
}

impl Write for TlsWire {
    fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
        self.0.write(buf)
    }

    fn flush(&mut self) -> std::io::Result<()> {
        self.0.flush()
    }
}

impl WireStream for TlsWire {
    fn clamp_read_timeout(&self, timeout: Duration) {
        let _ = self.0.get_ref().set_read_timeout(Some(timeout));
    }

    fn clamp_write_timeout(&self, timeout: Duration) {
        let _ = self.0.get_ref().set_write_timeout(Some(timeout));
    }
}

fn connect_pinned_tcp(
    pinned_addrs: &[SocketAddr],
    cancel: &CancelHandle,
) -> Result<TcpStream, WireTransportError> {
    let mut last_err: Option<std::io::Error> = None;
    for addr in pinned_addrs {
        if cancel.is_cancelled() {
            return Err(WireTransportError::Cancelled);
        }
        match TcpStream::connect_timeout(addr, CONNECT_TIMEOUT) {
            Ok(stream) => return Ok(stream),
            Err(err) => last_err = Some(err),
        }
    }
    if cancel.is_cancelled() {
        return Err(WireTransportError::Cancelled);
    }
    let message = "모델 엔드포인트 요청에 실패했습니다 (서버에 연결할 수 없습니다).".to_string();
    match last_err.map(|e| e.kind()) {
        Some(std::io::ErrorKind::ConnectionRefused) => {
            Err(WireTransportError::ConnectionRefused { message })
        }
        Some(std::io::ErrorKind::TimedOut | std::io::ErrorKind::WouldBlock) => {
            Err(WireTransportError::Timeout {
                message,
                is_total_deadline: false,
            })
        }
        _ => Err(WireTransportError::Network { message }),
    }
}

pub(crate) fn connect_proxy_tunnel(
    proxy: &ProxyEndpoint,
    target_host: &str,
    target_port: u16,
    deadline: Instant,
    cancel: &CancelHandle,
) -> Result<TcpStream, WireTransportError> {
    connect_proxy_tunnel_for_mode(
        proxy,
        target_host,
        target_port,
        deadline,
        cancel,
        NetworkMode::Cloud,
    )
}

pub(crate) fn connect_proxy_tunnel_for_mode(
    proxy: &ProxyEndpoint,
    target_host: &str,
    target_port: u16,
    deadline: Instant,
    cancel: &CancelHandle,
    network_mode: NetworkMode,
) -> Result<TcpStream, WireTransportError> {
    if network_mode == NetworkMode::LoopbackOnly {
        return Err(WireTransportError::Security(
            "루프백 전용 네트워크 정책에서는 프록시 터널이 차단됩니다.".to_string(),
        ));
    }
    let proxy_addrs: Vec<SocketAddr> = (proxy.host.as_str(), proxy.port)
        .to_socket_addrs()
        .map_err(|_| WireTransportError::Network {
            message: "사내 프록시 주소를 확인하지 못했습니다.".to_string(),
        })?
        .take(16)
        .collect();
    if proxy_addrs.is_empty() {
        return Err(WireTransportError::Network {
            message: "사내 프록시 주소를 확인하지 못했습니다.".to_string(),
        });
    }
    if network_mode == NetworkMode::LanOnly
        && proxy_addrs
            .iter()
            .any(|addr| !is_lan_or_loopback_ip(addr.ip()))
    {
        return Err(WireTransportError::Security(
            "사내망 전용(lan_only) 정책에서는 공인 IP 프록시를 사용할 수 없습니다.".to_string(),
        ));
    }
    let mut last_err = None;
    let mut stream = None;
    for addr in &proxy_addrs {
        if cancel.is_cancelled() {
            return Err(WireTransportError::Cancelled);
        }
        let remaining = deadline.saturating_duration_since(Instant::now());
        if remaining.is_zero() {
            return Err(WireTransportError::Timeout {
                message: "사내 프록시 연결 시간이 초과되었습니다.".to_string(),
                is_total_deadline: false,
            });
        }
        match TcpStream::connect_timeout(addr, remaining) {
            Ok(connected) => {
                stream = Some(connected);
                break;
            }
            Err(err) => last_err = Some(err),
        }
    }
    let mut tcp = stream.ok_or_else(|| {
        if cancel.is_cancelled() {
            WireTransportError::Cancelled
        } else {
            match last_err.map(|e| e.kind()) {
                Some(std::io::ErrorKind::ConnectionRefused) => {
                    WireTransportError::ConnectionRefused {
                        message: "사내 프록시 연결에 실패했습니다.".to_string(),
                    }
                }
                Some(std::io::ErrorKind::TimedOut | std::io::ErrorKind::WouldBlock) => {
                    WireTransportError::Timeout {
                        message: "사내 프록시 연결 시간이 초과되었습니다.".to_string(),
                        is_total_deadline: false,
                    }
                }
                _ => WireTransportError::Network {
                    message: "사내 프록시에 연결하지 못했습니다.".to_string(),
                },
            }
        }
    })?;
    cancel.attach(&tcp);
    let _ = tcp.set_read_timeout(Some(CONNECT_TIMEOUT));
    let _ = tcp.set_write_timeout(Some(CONNECT_TIMEOUT));
    let bare_target = strip_ipv6_brackets(target_host);
    let authority = if bare_target.contains(':') {
        format!("[{bare_target}]:{target_port}")
    } else {
        format!("{bare_target}:{target_port}")
    };
    let mut request = format!(
        "CONNECT {authority} HTTP/1.1\r\nHost: {authority}\r\nProxy-Connection: Keep-Alive\r\n"
    );
    if let Some(auth) = &proxy.authorization {
        request.push_str("Proxy-Authorization: ");
        request.push_str(auth);
        request.push_str("\r\n");
    }
    request.push_str("\r\n");
    tcp.write_all(request.as_bytes())
        .map_err(|_| WireTransportError::Network {
            message: "사내 프록시 터널 요청을 보내지 못했습니다.".to_string(),
        })?;
    let mut response = Vec::with_capacity(1024);
    let mut byte = [0u8; 1];
    while response.len() < 16 * 1024 {
        if cancel.is_cancelled() {
            return Err(WireTransportError::Cancelled);
        }
        if Instant::now() >= deadline {
            return Err(WireTransportError::Timeout {
                message: "사내 프록시 터널 응답 시간이 초과되었습니다.".to_string(),
                is_total_deadline: false,
            });
        }
        match tcp.read(&mut byte) {
            Ok(0) => break,
            Ok(_) => {
                response.push(byte[0]);
                if response.ends_with(b"\r\n\r\n") {
                    break;
                }
            }
            Err(err) if err.kind() == std::io::ErrorKind::Interrupted => continue,
            Err(_) => {
                return Err(WireTransportError::Network {
                    message: "사내 프록시 터널 응답을 읽지 못했습니다.".to_string(),
                })
            }
        }
    }
    if !response.ends_with(b"\r\n\r\n") {
        return Err(WireTransportError::Protocol(
            "사내 프록시 터널 응답이 올바르지 않습니다.".to_string(),
        ));
    }
    let head = String::from_utf8_lossy(&response);
    let status_line = head.lines().next().unwrap_or("");
    let mut parts = status_line.split_whitespace();
    let version = parts.next().unwrap_or("");
    let code = parts.next().unwrap_or("");
    if !version.starts_with("HTTP/") || code != "200" {
        return Err(WireTransportError::Protocol(
            "사내 프록시가 모델 엔드포인트 터널을 허용하지 않았습니다.".to_string(),
        ));
    }
    let _ = tcp.set_read_timeout(Some(CONNECT_TIMEOUT));
    let _ = tcp.set_write_timeout(Some(WRITE_TIMEOUT));
    Ok(tcp)
}

/// Executes a validated chat-completion request: loopback HTTP over the engine's socket client,
/// HTTPS over pinned TCP + OS `native-tls` + the same clean-room HTTP/1.1 wire exchange.
pub fn complete(req: &CopilotLlmRequest) -> Result<String, WireTransportError> {
    run(req, None)
}

/// Same as [`complete`] for a streamed answer: the body goes to `sink` as it arrives (only for a 2xx
/// response), the whole body is still returned at the end, and the 4 MiB streaming response ceiling,
/// the pinned address, the zero redirects and the cancel handle apply as before. A sink that returns
/// `ChunkSinkAction::Stop` stops the read.
pub fn complete_stream(
    req: &CopilotLlmRequest,
    sink: &mut ChunkSink<'_>,
) -> Result<String, WireTransportError> {
    run(req, Some(sink))
}

fn run(
    req: &CopilotLlmRequest,
    sink: Option<&mut ChunkSink<'_>>,
) -> Result<String, WireTransportError> {
    let policy = enterprise_policy::runtime_policy().map_err(|message| {
        WireTransportError::Security(format!("기업 정책 설정을 적용하지 못했습니다: {message}"))
    })?;
    let (allow_lan_local, use_system_proxy) = crate::copilot_shared::current_network_prefs();
    run_with_options(req, sink, &policy, allow_lan_local, use_system_proxy)
}

#[cfg(test)]
fn run_with_policy(
    req: &CopilotLlmRequest,
    sink: Option<&mut ChunkSink<'_>>,
    policy: &EnterprisePolicy,
) -> Result<String, WireTransportError> {
    run_with_options(req, sink, policy, false, true)
}

fn run_with_options(
    req: &CopilotLlmRequest,
    sink: Option<&mut ChunkSink<'_>>,
    policy: &EnterprisePolicy,
    allow_lan_local: bool,
    use_system_proxy: bool,
) -> Result<String, WireTransportError> {
    let effective_allow_lan = allow_lan_local && policy.network_mode != NetworkMode::LoopbackOnly;
    let proxy_active =
        policy.https_proxy.is_some() && (policy.proxy_from_admin || use_system_proxy);
    let pinned_addrs = validate_request_guards_for_mode(
        req,
        policy.network_mode,
        effective_allow_lan,
        proxy_active,
    )?;
    validate_locked_provider(req, policy)?;
    if !policy.copilot_host_allowed(&req.host) {
        return Err(WireTransportError::Security(
            "관리자 정책에서 허용하지 않는 모델 호스트입니다.".to_string(),
        ));
    }
    policy
        .copilot_guard()
        .validate_zdr_host_and_addrs(&req.host, &pinned_addrs)
        .map_err(|err| WireTransportError::Security(err.to_string()))?;
    if req.cancel.is_cancelled() {
        return Err(WireTransportError::Cancelled);
    }
    if !req.is_https {
        return send_local_http_streaming_with_lan(req, sink, effective_allow_lan);
    }
    complete_https(req, &pinned_addrs, sink, policy, use_system_proxy)
}

fn proxy_connect_target_for_mode(
    req_host: &str,
    req_port: u16,
    pinned_addrs: &[SocketAddr],
    network_mode: NetworkMode,
) -> Result<(String, u16), WireTransportError> {
    if network_mode == NetworkMode::LanOnly {
        let pinned = pinned_addrs.first().ok_or_else(|| {
            WireTransportError::Protocol("확인된 모델 엔드포인트 IP 주소가 없습니다.".to_string())
        })?;
        return Ok((pinned.ip().to_string(), pinned.port()));
    }
    Ok((req_host.to_string(), req_port))
}

fn complete_https(
    req: &CopilotLlmRequest,
    pinned_addrs: &[SocketAddr],
    sink: Option<&mut ChunkSink<'_>>,
    policy: &EnterprisePolicy,
    use_system_proxy: bool,
) -> Result<String, WireTransportError> {
    if policy.network_mode == NetworkMode::LoopbackOnly {
        return Err(WireTransportError::Security(
            "루프백 전용 네트워크 정책에서는 원격 HTTPS 연결이 차단됩니다.".to_string(),
        ));
    }
    let proxy = policy
        .effective_proxy_for(&req.host, req.port, true, use_system_proxy)
        .map_err(|message| {
            WireTransportError::Security(format!("사내 프록시 설정이 올바르지 않습니다: {message}"))
        })?;
    if proxy.is_none() && pinned_addrs.is_empty() {
        return Err(WireTransportError::Protocol(
            "확인된 모델 엔드포인트 IP 주소가 없습니다.".to_string(),
        ));
    }
    let tls = enterprise_policy::build_tls_connector(policy).map_err(WireTransportError::Tls)?;
    let tcp = match proxy {
        Some(proxy) => {
            let (connect_host, connect_port) = proxy_connect_target_for_mode(
                &req.host,
                req.port,
                pinned_addrs,
                policy.network_mode,
            )?;
            connect_proxy_tunnel_for_mode(
                &proxy,
                &connect_host,
                connect_port,
                Instant::now() + CONNECT_TIMEOUT,
                &req.cancel,
                policy.network_mode,
            )?
        }
        None => connect_pinned_tcp(pinned_addrs, &req.cancel)?,
    };
    let tls_host = strip_ipv6_brackets(&req.host);
    let tls_stream = connect_tls_cancellable(&tls, tls_host, tcp, &req.cancel)?;
    let ua = format!("ConsorsOffice/{}", env!("CARGO_PKG_VERSION"));
    let cfg = StreamIoConfig::for_request(req, Some(&ua), false);
    // Keep OS TLS record reads intact: use the idle timeout clamped to the total deadline rather
    // than 200ms polling, while `cancel.attach(&tcp)` shuts down the socket on cancellation.
    let initial_read_timeout = cfg
        .idle_limit
        .min(cfg.total_limit)
        .max(Duration::from_millis(1));
    let _ = tls_stream
        .get_ref()
        .set_read_timeout(Some(initial_read_timeout));
    let initial_write_timeout = WRITE_TIMEOUT
        .min(cfg.total_limit)
        .max(Duration::from_millis(1));
    let _ = tls_stream
        .get_ref()
        .set_write_timeout(Some(initial_write_timeout));

    let mut wire_stream = TlsWire(tls_stream);
    exchange_http_over_stream_with_config(&mut wire_stream, req, cfg, sink)
}

#[cfg(test)]
mod tests {
    use super::*;
    use consorsoffice_app::copilot::types::{
        HttpMethod, MAX_LLM_RESPONSE_BYTES, MAX_LLM_STREAM_BYTES,
    };
    use consorsoffice_app::copilot::wire::{exchange_http_over_stream, STREAM_STOPPED_MESSAGE};
    use consorsoffice_app::ChunkSinkAction;
    use std::net::TcpListener;
    use std::thread;

    fn spawn_once(raw_response: String) -> (u16, thread::JoinHandle<String>) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let handle = thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let _ = stream.set_read_timeout(Some(Duration::from_secs(2)));
            let mut buf = Vec::new();
            let mut chunk = [0u8; 4096];
            loop {
                match stream.read(&mut chunk) {
                    Ok(0) => break,
                    Ok(n) => {
                        buf.extend_from_slice(&chunk[..n]);
                        if let Some(hdr_end) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
                            let hdr_str = String::from_utf8_lossy(&buf[..hdr_end]);
                            let content_len = hdr_str
                                .lines()
                                .find_map(|l| {
                                    let (k, v) = l.split_once(':')?;
                                    if k.trim().eq_ignore_ascii_case("content-length") {
                                        v.trim().parse::<usize>().ok()
                                    } else {
                                        None
                                    }
                                })
                                .unwrap_or(0);
                            if buf.len() >= hdr_end + 4 + content_len {
                                break;
                            }
                        }
                    }
                    Err(_) => break,
                }
            }
            let _ = stream.write_all(raw_response.as_bytes());
            let _ = stream.flush();
            String::from_utf8_lossy(&buf).into_owned()
        });
        (port, handle)
    }

    fn base_local_req(port: u16) -> CopilotLlmRequest {
        CopilotLlmRequest {
            method: HttpMethod::Post,
            url: format!("http://127.0.0.1:{port}/v1/chat/completions"),
            host: "127.0.0.1".to_string(),
            port,
            path: "/v1/chat/completions".to_string(),
            is_https: false,
            resolved_addrs: vec![SocketAddr::new(IpAddr::V4(Ipv4Addr::LOCALHOST), port)],
            headers: vec![("Authorization".to_string(), "Bearer secret-key".to_string())],
            body_json: r#"{"model":"m1","messages":[]}"#.to_string(),
            cancel: CancelHandle::default(),
            stream: false,
        }
    }

    #[test]
    fn local_http_accepts_only_127_0_0_1_and_ipv6_loopback() {
        for (ip, accepted) in [
            (IpAddr::V4(Ipv4Addr::LOCALHOST), true),
            (IpAddr::V6(Ipv6Addr::LOCALHOST), true),
            (IpAddr::V4(Ipv4Addr::new(127, 0, 0, 2)), false),
            (IpAddr::V4(Ipv4Addr::new(127, 255, 255, 254)), false),
            (IpAddr::V6(Ipv4Addr::LOCALHOST.to_ipv6_mapped()), false),
        ] {
            let mut req = base_local_req(11434);
            req.resolved_addrs = vec![SocketAddr::new(ip, 11434)];
            let verdict = validate_request_guards(&req);
            assert_eq!(verdict.is_ok(), accepted, "{ip}: {verdict:?}");
            if !accepted {
                assert!(verdict
                    .unwrap_err()
                    .to_string()
                    .contains("127.0.0.1 또는 [::1]만"));
            }
        }
    }

    #[test]
    fn desktop_http_complete_roundtrip_and_security_rejections() {
        let ok_body = r#"{"choices":[{"message":{"content":"ok"}}]}"#;
        let ok_resp = format!(
            "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
            ok_body.len(),
            ok_body
        );
        let (port, handle) = spawn_once(ok_resp);
        let out = complete(&base_local_req(port)).unwrap();
        let captured = handle.join().unwrap();
        assert_eq!(out, ok_body);
        assert!(captured
            .to_ascii_lowercase()
            .contains("accept-encoding: identity"));
        assert!(captured.contains("Authorization: Bearer secret-key"));

        // Redirect 302 must be rejected.
        let (r_port, r_handle) = spawn_once(
            "HTTP/1.1 302 Found\r\nLocation: https://example.com\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
                .to_string(),
        );
        let r_err = complete(&base_local_req(r_port)).unwrap_err().to_string();
        let _ = r_handle.join();
        assert!(r_err.contains("리다이렉트"), "{r_err}");

        // Non-identity encoding must be rejected.
        let (g_port, g_handle) = spawn_once(
            "HTTP/1.1 200 OK\r\nContent-Encoding: gzip\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{}"
                .to_string(),
        );
        let g_err = complete(&base_local_req(g_port)).unwrap_err().to_string();
        let _ = g_handle.join();
        assert!(g_err.contains("인코딩"), "{g_err}");

        // Body > 512 KiB must be rejected.
        let big = "a".repeat(MAX_LLM_RESPONSE_BYTES + 16);
        let big_resp = format!(
            "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
            big.len(),
            big
        );
        let (b_port, b_handle) = spawn_once(big_resp);
        let b_err = complete(&base_local_req(b_port)).unwrap_err().to_string();
        let _ = b_handle.join();
        assert!(b_err.contains("512 KiB"), "{b_err}");

        // Private IP pinned onto HTTPS request must be rejected.
        let mut https_private = base_local_req(443);
        https_private.url = "https://api.example.com/v1/chat/completions".to_string();
        https_private.host = "api.example.com".to_string();
        https_private.is_https = true;
        https_private.resolved_addrs =
            vec![SocketAddr::new(IpAddr::V4(Ipv4Addr::new(10, 0, 0, 1)), 443)];
        assert!(complete(&https_private).is_err());

        // Non-ASCII / control-char header must be rejected without leaking the secret in the error.
        let mut bad_key = base_local_req(443);
        bad_key.headers = vec![(
            "x-api-key".to_string(),
            "sk-secret-\u{200B}leak".to_string(),
        )];
        let k_err = complete(&bad_key).unwrap_err().to_string();
        assert!(!k_err.contains("sk-secret"), "{k_err}");

        // GET /v1/models roundtrip with Anthropic headers
        let models_body =
            r#"{"data":[{"id":"claude-sonnet-4-6","display_name":"Claude Sonnet 4.6"}]}"#;
        let models_resp = format!(
            "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
            models_body.len(),
            models_body
        );
        let (m_port, m_handle) = spawn_once(models_resp);
        let get_req = CopilotLlmRequest {
            method: HttpMethod::Get,
            url: format!("http://127.0.0.1:{m_port}/v1/models"),
            host: "127.0.0.1".to_string(),
            port: m_port,
            path: "/v1/models".to_string(),
            is_https: false,
            resolved_addrs: vec![SocketAddr::new(IpAddr::V4(Ipv4Addr::LOCALHOST), m_port)],
            headers: vec![
                ("x-api-key".to_string(), "ant-key".to_string()),
                ("anthropic-version".to_string(), "2023-06-01".to_string()),
            ],
            body_json: String::new(),
            cancel: CancelHandle::default(),
            stream: false,
        };
        let get_out = complete(&get_req).unwrap();
        let get_cap = m_handle.join().unwrap();
        assert_eq!(get_out, models_body);
        assert!(get_cap.starts_with("GET /v1/models HTTP/1.1"));
        assert!(get_cap.contains("x-api-key: ant-key"));
        assert!(get_cap.contains("anthropic-version: 2023-06-01"));
    }

    /// A server that accepts the connection and never answers; `accepted` fires once it is connected.
    fn spawn_silent_server() -> (u16, std::sync::mpsc::Receiver<()>, thread::JoinHandle<()>) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let (tx, rx) = std::sync::mpsc::channel();
        let handle = thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let _ = tx.send(());
            let _ = stream.set_read_timeout(Some(Duration::from_secs(10)));
            let mut buf = [0u8; 4096];
            while matches!(stream.read(&mut buf), Ok(n) if n > 0) {}
        });
        (port, rx, handle)
    }

    #[test]
    fn cancel_unblocks_a_loopback_request_that_never_gets_an_answer() {
        let (port, accepted, server) = spawn_silent_server();
        let req = base_local_req(port);
        let cancel = req.cancel.clone();
        let worker = thread::spawn(move || complete(&req));
        accepted.recv_timeout(Duration::from_secs(5)).unwrap();
        let started = std::time::Instant::now();
        cancel.cancel();
        let err = worker.join().unwrap().unwrap_err();
        assert_eq!(err, WireTransportError::Cancelled);
        assert!(err.to_string().contains("취소"), "{err}");
        assert!(started.elapsed() < Duration::from_secs(5));
        server.join().unwrap();

        let done = base_local_req(1);
        done.cancel.cancel();
        assert_eq!(
            complete(&done).unwrap_err(),
            WireTransportError::Cancelled,
            "a cancelled request never connects"
        );
    }

    #[test]
    fn cancel_unblocks_a_tls_handshake_through_the_connector_hook() {
        let (port, accepted, server) = spawn_silent_server();
        let client = TcpStream::connect(("127.0.0.1", port)).unwrap();
        let cancel = CancelHandle::default();
        let tls = native_tls::TlsConnector::new().unwrap();
        let cancel_worker = cancel.clone();
        let (done_tx, done_rx) = std::sync::mpsc::channel();
        let worker = thread::spawn(move || {
            let outcome = connect_tls_cancellable(&tls, "example.com", client, &cancel_worker);
            let _ = done_tx.send(outcome.err());
        });
        accepted.recv_timeout(Duration::from_secs(5)).unwrap();
        // The handshake waits for a server hello that never comes.
        assert!(done_rx.recv_timeout(Duration::from_millis(300)).is_err());
        cancel.cancel();
        let err = done_rx
            .recv_timeout(Duration::from_secs(5))
            .unwrap()
            .expect("cancelled handshake must fail");
        assert_eq!(err, WireTransportError::Cancelled);
        assert!(err.to_string().contains("취소"), "{err}");
        worker.join().unwrap();
        server.join().unwrap();
    }

    #[test]
    fn a_streamed_answer_reaches_the_sink_in_pieces_and_is_still_returned_whole() {
        let body = "data: {\"a\":1}\n\ndata: [DONE]\n\n";
        let resp = format!(
            "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
            body.len()
        );
        let (port, handle) = spawn_once(resp);
        let mut req = base_local_req(port);
        req.stream = true;
        let mut pieces = Vec::new();
        let mut sink = |chunk: &[u8]| {
            pieces.push(chunk.to_vec());
            ChunkSinkAction::Progress
        };
        let out = complete_stream(&req, &mut sink).unwrap();
        let captured = handle.join().unwrap();
        assert_eq!(out, body);
        assert_eq!(pieces.concat(), body.as_bytes());
        assert!(captured
            .to_ascii_lowercase()
            .contains("accept: text/event-stream"));

        // Streamed response between 512 KiB and 4 MiB (e.g. 1 MiB) passes cleanly over complete_stream.
        let one_mib_body = format!("data: {}\n\ndata: [DONE]\n\n", "x".repeat(1024 * 1024));
        let one_mib_resp = format!(
            "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{one_mib_body}",
            one_mib_body.len()
        );
        let (big_port, big_handle) = spawn_once(one_mib_resp);
        let mut big_req = base_local_req(big_port);
        big_req.stream = true;
        let mut big_seen = 0usize;
        let mut big_sink = |chunk: &[u8]| {
            big_seen += chunk.len();
            ChunkSinkAction::Progress
        };
        let big_out = complete_stream(&big_req, &mut big_sink).unwrap();
        let _ = big_handle.join();
        assert_eq!(big_out.len(), one_mib_body.len());
        assert_eq!(big_seen, one_mib_body.len());
        assert!(big_out.len() > MAX_LLM_RESPONSE_BYTES);
    }

    #[test]
    fn a_stream_the_sink_stops_ends_with_the_stop_reason() {
        let body = "data: x\n\n".repeat(50);
        let resp = format!(
            "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
            body.len()
        );
        let (port, handle) = spawn_once(resp);
        let mut req = base_local_req(port);
        req.stream = true;
        let err = complete_stream(&req, &mut |_| ChunkSinkAction::Stop).unwrap_err();
        let _ = handle.join();
        assert_eq!(err, WireTransportError::StreamStopped);
        assert!(err.to_string().contains("멈췄습니다"), "{err}");
    }

    struct MemoryStream<R>(R);

    impl<R: std::io::Read> std::io::Read for MemoryStream<R> {
        fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
            self.0.read(buf)
        }
    }

    impl<R> Write for MemoryStream<R> {
        fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
            Ok(buf.len())
        }
        fn flush(&mut self) -> std::io::Result<()> {
            Ok(())
        }
    }

    impl<R: std::io::Read> WireStream for MemoryStream<R> {}

    #[test]
    fn url_fields_must_match_parsed_url_and_reject_crlf() {
        let mut host_mismatch = base_local_req(11434);
        host_mismatch.host = "evil.example".to_string();
        assert!(validate_request_guards(&host_mismatch).is_err());

        let mut port_mismatch = base_local_req(11434);
        port_mismatch.port = 11435;
        assert!(validate_request_guards(&port_mismatch).is_err());

        let mut path_mismatch = base_local_req(11434);
        path_mismatch.path = "/v1/other".to_string();
        assert!(validate_request_guards(&path_mismatch).is_err());

        let mut crlf_path = base_local_req(11434);
        crlf_path.path = "/v1/chat\r\nX-Injected: 1".to_string();
        assert!(validate_request_guards(&crlf_path).is_err());

        let mut crlf_host = base_local_req(11434);
        crlf_host.host = "127.0.0.1\r\nX-Injected: 1".to_string();
        assert!(validate_request_guards(&crlf_host).is_err());

        let mut ipv6_expanded = base_local_req(11434);
        ipv6_expanded.url = "http://[0:0:0:0:0:0:0:1]:11434/v1/chat/completions".to_string();
        ipv6_expanded.host = "0:0:0:0:0:0:0:1".to_string();
        ipv6_expanded.resolved_addrs =
            vec![SocketAddr::new(IpAddr::V6(Ipv6Addr::LOCALHOST), 11434)];
        assert!(validate_request_guards(&ipv6_expanded).is_ok());
    }

    #[test]
    fn the_wire_exchange_stops_at_the_ceiling_and_hands_pieces_to_the_sink() {
        let mut ok_stream_600k = b"HTTP/1.1 200 OK\r\nConnection: close\r\n\r\n".to_vec();
        ok_stream_600k.resize(ok_stream_600k.len() + 600 * 1024, b'y');
        let mut s_ok_600k = MemoryStream(std::io::Cursor::new(ok_stream_600k));
        let mut req_ok = base_local_req(11434);
        req_ok.stream = true;
        let mut seen_600k = 0usize;
        let mut sink_600k = |chunk: &[u8]| {
            seen_600k += chunk.len();
            ChunkSinkAction::Progress
        };
        let body_600k =
            exchange_http_over_stream(&mut s_ok_600k, &req_ok, None, Some(&mut sink_600k)).unwrap();
        assert_eq!(body_600k.len(), 600 * 1024);
        assert_eq!(seen_600k, 600 * 1024);

        let mut resp = b"HTTP/1.1 200 OK\r\nConnection: close\r\n\r\n".to_vec();
        resp.resize(resp.len() + MAX_LLM_STREAM_BYTES + 10_000, b'x');
        let mut stream = MemoryStream(std::io::Cursor::new(resp));
        let mut req = base_local_req(11434);
        req.stream = true;
        let mut seen = 0usize;
        let mut sink = |chunk: &[u8]| {
            seen += chunk.len();
            ChunkSinkAction::Progress
        };
        let err = exchange_http_over_stream(&mut stream, &req, None, Some(&mut sink)).unwrap_err();
        assert!(err.to_string().contains("4 MiB"), "{err}");
        assert!(
            seen <= MAX_LLM_STREAM_BYTES,
            "no piece over the ceiling reaches the page: {seen}"
        );

        let mut ok_stream = MemoryStream(std::io::Cursor::new(
            b"HTTP/1.1 200 OK\r\nContent-Length: 3\r\n\r\nabc".to_vec(),
        ));
        let stopped = exchange_http_over_stream(
            &mut ok_stream,
            &req,
            None,
            Some(&mut |_: &[u8]| ChunkSinkAction::Stop),
        )
        .unwrap_err();
        assert_eq!(stopped, WireTransportError::StreamStopped);
        assert_eq!(stopped.to_string(), STREAM_STOPPED_MESSAGE);
    }

    #[test]
    fn a_stream_past_its_total_limit_ends_even_while_data_keeps_coming() {
        // 조각이 끊기지 않고 계속 와도(유휴 타임아웃에 걸리지 않아도) 전체 상한을 넘으면 끝낸다.
        let header = std::io::Cursor::new(b"HTTP/1.1 200 OK\r\nConnection: close\r\n\r\n".to_vec());
        let endless = std::io::Read::chain(header, std::io::repeat(b'x'));
        let mut stream = MemoryStream(endless);
        let mut req = base_local_req(11434);
        req.stream = true;
        let expired = StreamIoConfig {
            user_agent: None,
            idle_limit: Duration::from_secs(60),
            stall_limit: Duration::from_secs(240),
            total_limit: Duration::ZERO,
            retry_on_timeout: false,
        };
        let err = exchange_http_over_stream_with_config(
            &mut stream,
            &req,
            expired,
            Some(&mut |_: &[u8]| ChunkSinkAction::Progress),
        )
        .unwrap_err();
        assert!(err.to_string().contains("허용 시간"), "{err}");

        let mut ok_stream = MemoryStream(std::io::Cursor::new(
            b"HTTP/1.1 200 OK\r\nContent-Length: 3\r\n\r\nabc".to_vec(),
        ));
        let generous = StreamIoConfig {
            user_agent: None,
            idle_limit: Duration::from_secs(60),
            stall_limit: Duration::from_secs(240),
            total_limit: Duration::from_secs(60),
            retry_on_timeout: false,
        };
        let body =
            exchange_http_over_stream_with_config(&mut ok_stream, &req, generous, None).unwrap();
        assert_eq!(body, "abc");
    }

    #[test]
    fn bracketed_ipv6_host_is_stripped_for_tls_sni_and_matches_request_guards() {
        assert_eq!(
            strip_ipv6_brackets("[2001:4860:4860::8888]"),
            "2001:4860:4860::8888"
        );
        assert_eq!(strip_ipv6_brackets("api.example.com"), "api.example.com");

        let mut req = base_local_req(443);
        req.is_https = true;
        req.url = "https://[2001:4860:4860::8888]/v1/chat/completions".to_string();
        req.host = "[2001:4860:4860::8888]".to_string();
        req.resolved_addrs = vec![SocketAddr::new(
            "2001:4860:4860::8888".parse::<IpAddr>().unwrap(),
            443,
        )];
        assert!(validate_request_guards(&req).is_ok());
        assert_eq!(strip_ipv6_brackets(&req.host), "2001:4860:4860::8888");

        // Oversized request headers (> 16 KiB) must fail in validate_request_guards before TCP/TLS.
        req.headers = vec![(
            "Authorization".to_string(),
            format!("Bearer secret-{}", "a".repeat(20_000)),
        )];
        let err = validate_request_guards(&req).unwrap_err().to_string();
        assert!(err.contains("허용 상한"), "{err}");
        assert!(!err.contains("secret-"), "{err}");
    }

    #[test]
    fn request_guards_enforce_network_mode_and_backend_lock_provider() {
        use consorsoffice_app::copilot::types::NetworkMode;

        // LanOnly accepts RFC1918 & ULA HTTPS, rejects public / IMDS / CGNAT / IPv4-mapped IPv6.
        let mut lan_req = base_local_req(8443);
        lan_req.is_https = true;
        lan_req.url = "https://10.10.0.5:8443/v1/chat/completions".to_string();
        lan_req.host = "10.10.0.5".to_string();
        lan_req.resolved_addrs = vec![SocketAddr::new(
            IpAddr::V4(Ipv4Addr::new(10, 10, 0, 5)),
            8443,
        )];
        assert!(
            validate_request_guards_for_mode(&lan_req, NetworkMode::LanOnly, false, false).is_ok()
        );
        assert!(
            validate_request_guards_for_mode(&lan_req, NetworkMode::Cloud, false, false).is_err()
        );
        assert!(validate_request_guards_for_mode(
            &lan_req,
            NetworkMode::LoopbackOnly,
            false,
            false
        )
        .is_err());

        for blocked_ip in [
            IpAddr::V4(Ipv4Addr::new(1, 1, 1, 1)),
            IpAddr::V4(Ipv4Addr::new(169, 254, 169, 254)),
            IpAddr::V4(Ipv4Addr::new(100, 64, 0, 1)),
            IpAddr::V6("fe80::1".parse().unwrap()),
            IpAddr::V6("::ffff:10.0.0.1".parse().unwrap()),
        ] {
            let mut r = lan_req.clone();
            r.resolved_addrs = vec![SocketAddr::new(blocked_ip, 8443)];
            assert!(
                validate_request_guards_for_mode(&r, NetworkMode::LanOnly, false, false).is_err(),
                "LanOnly must reject {blocked_ip}"
            );
        }

        // Backend lock_provider enforcement in run_with_policy closes UI-only bypass.
        let mut locked = EnterprisePolicy::default();
        locked.copilot.provider = Some("openai".to_string());
        locked.copilot.base_url = Some("https://1.1.1.1/v1".to_string());
        locked.copilot.model = Some("gpt-4o".to_string());
        locked.copilot.lock_provider = true;

        // Mismatched model in request body must be rejected before any socket connect.
        let mut bad_model = base_local_req(443);
        bad_model.is_https = true;
        bad_model.url = "https://1.1.1.1/v1/chat/completions".to_string();
        bad_model.host = "1.1.1.1".to_string();
        bad_model.resolved_addrs =
            vec![SocketAddr::new(IpAddr::V4(Ipv4Addr::new(1, 1, 1, 1)), 443)];
        bad_model.body_json = r#"{"model":"gpt-other","messages":[]}"#.to_string();
        let err = run_with_policy(&bad_model, None, &locked).unwrap_err();
        assert!(matches!(err, WireTransportError::Security(_)), "{err:?}");

        // Mismatched host must be rejected even if allowed_hosts is empty.
        let mut bad_host = bad_model.clone();
        bad_host.url = "https://8.8.8.8/v1/chat/completions".to_string();
        bad_host.host = "8.8.8.8".to_string();
        bad_host.resolved_addrs = vec![SocketAddr::new(IpAddr::V4(Ipv4Addr::new(8, 8, 8, 8)), 443)];
        bad_host.body_json = r#"{"model":"gpt-4o","messages":[]}"#.to_string();
        let err = run_with_policy(&bad_host, None, &locked).unwrap_err();
        assert!(matches!(err, WireTransportError::Security(_)), "{err:?}");

        // LanOnly with proxy configured must still block public targets before tunneling.
        let lan_proxy_policy = EnterprisePolicy {
            network_mode: NetworkMode::LanOnly,
            https_proxy: Some("http://127.0.0.1:8080".to_string()),
            ..EnterprisePolicy::default()
        };
        let err = run_with_policy(&bad_host, None, &lan_proxy_policy).unwrap_err();
        assert!(matches!(err, WireTransportError::Security(_)), "{err:?}");

        // LanOnly proxy CONNECT must send the verified pinned IP literal (never the unpinned hostname).
        let (target_v4, port_v4) = proxy_connect_target_for_mode(
            "llm.corp.internal",
            8443,
            &[SocketAddr::new(
                IpAddr::V4(Ipv4Addr::new(10, 10, 0, 5)),
                8443,
            )],
            NetworkMode::LanOnly,
        )
        .unwrap();
        assert_eq!(target_v4, "10.10.0.5");
        assert_eq!(port_v4, 8443);

        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let proxy_addr = listener.local_addr().unwrap();
        let srv = thread::spawn(move || {
            let (mut sock, _) = listener.accept().unwrap();
            let _ = sock.set_read_timeout(Some(Duration::from_secs(2)));
            let mut buf = [0u8; 512];
            let n = sock.read(&mut buf).unwrap_or(0);
            let _ = sock.write_all(b"HTTP/1.1 200 Connection Established\r\n\r\n");
            String::from_utf8_lossy(&buf[..n]).into_owned()
        });
        let proxy = ProxyEndpoint {
            host: "127.0.0.1".to_string(),
            port: proxy_addr.port(),
            authorization: None,
        };
        let (ipv6_target, ipv6_port) = proxy_connect_target_for_mode(
            "llm.corp.internal",
            8443,
            &[SocketAddr::new(
                IpAddr::V6("fd12::1".parse().unwrap()),
                8443,
            )],
            NetworkMode::LanOnly,
        )
        .unwrap();
        let _sock = connect_proxy_tunnel_for_mode(
            &proxy,
            &ipv6_target,
            ipv6_port,
            Instant::now() + Duration::from_secs(3),
            &CancelHandle::default(),
            NetworkMode::LanOnly,
        )
        .unwrap();
        let wire = srv.join().unwrap();
        assert!(
            wire.starts_with("CONNECT [fd12::1]:8443 HTTP/1.1\r\n"),
            "LanOnly CONNECT must pin IP literal: {wire:?}"
        );
        assert!(!wire.contains("llm.corp.internal"));

        // Google lock_provider must require exact :generateContent / :streamGenerateContent suffix.
        let mut google_locked = EnterprisePolicy::default();
        google_locked.copilot.provider = Some("google".to_string());
        google_locked.copilot.base_url =
            Some("https://generativelanguage.googleapis.com/v1beta".to_string());
        google_locked.copilot.model = Some("gemini-2.5-pro".to_string());
        google_locked.copilot.lock_provider = true;

        let mut g_ok = base_local_req(443);
        g_ok.is_https = true;
        g_ok.host = "generativelanguage.googleapis.com".to_string();
        g_ok.path = "/v1beta/models/gemini-2.5-pro:generateContent".to_string();
        g_ok.url = format!("https://{}{}", g_ok.host, g_ok.path);
        assert!(validate_locked_provider(&g_ok, &google_locked).is_ok());

        let mut g_stream_ok = g_ok.clone();
        g_stream_ok.path = "/v1beta/models/gemini-2.5-pro:streamGenerateContent".to_string();
        g_stream_ok.url = format!("https://{}{}", g_stream_ok.host, g_stream_ok.path);
        assert!(validate_locked_provider(&g_stream_ok, &google_locked).is_ok());

        for bad_path in [
            "/v1beta/models/gemini-2.5-pro:generateContent/extra",
            "/v1beta/models/gemini-2.5-pro:otherAction",
            "/v1beta/models/gemini-2.5-flash:generateContent",
        ] {
            let mut g_bad = g_ok.clone();
            g_bad.path = bad_path.to_string();
            g_bad.url = format!("https://{}{}", g_bad.host, g_bad.path);
            assert!(
                validate_locked_provider(&g_bad, &google_locked).is_err(),
                "must reject {bad_path}"
            );
        }
    }

    #[test]
    fn stream_payload_preserves_legacy_text_json_and_forwards_telemetry() {
        let text_payload = StreamPayload::from_event(&CopilotStreamEvent::text("req-7", 0, "hi"));
        let text_json = serde_json::to_string(&text_payload).unwrap();
        assert_eq!(text_json, r#"{"requestId":"req-7","seq":0,"text":"hi"}"#);

        let warns = ["A2", "B9"];
        let tel_payload = StreamPayload::from_event(&CopilotStreamEvent::telemetry(
            "req-7",
            1,
            consorsoffice_app::CopilotStreamTelemetry {
                cursor_target: Some("Sheet1!A1:B10"),
                phase_label: "수식 적용",
                affected_bounds: Some("Sheet1!A1:C10"),
                warning_cells: &warns,
            },
        ));
        let tel_val: serde_json::Value =
            serde_json::from_str(&serde_json::to_string(&tel_payload).unwrap()).unwrap();
        assert_eq!(tel_val["requestId"], "req-7");
        assert_eq!(tel_val["seq"], 1);
        assert_eq!(tel_val["kind"], "telemetry");
        assert_eq!(tel_val["phaseLabel"], "수식 적용");
        assert_eq!(tel_val["cursorTarget"], "Sheet1!A1:B10");
        assert_eq!(tel_val["affectedBounds"], "Sheet1!A1:C10");
        assert_eq!(tel_val["warningCells"], serde_json::json!(["A2", "B9"]));
    }

    #[test]
    fn azure_api_version_query_api_key_header_proxy_deferral_and_lan_opt_in() {
        use consorsoffice_app::copilot::types::NetworkMode;

        // 1. Azure OpenAI request with ?api-version= and api-key header passes guards; arbitrary query rejected.
        let mut azure_req = base_local_req(443);
        azure_req.is_https = true;
        azure_req.host = "1.1.1.1".to_string();
        azure_req.path =
            "/openai/deployments/gpt-4o/chat/completions?api-version=2024-10-21".to_string();
        azure_req.url = format!("https://1.1.1.1{}", azure_req.path);
        azure_req.headers = vec![("api-key".to_string(), "az-key-123".to_string())];
        azure_req.resolved_addrs =
            vec![SocketAddr::new(IpAddr::V4(Ipv4Addr::new(1, 1, 1, 1)), 443)];
        assert!(
            validate_request_guards_for_mode(&azure_req, NetworkMode::Cloud, false, false).is_ok()
        );

        let mut bad_query = azure_req.clone();
        bad_query.path = "/openai/deployments/gpt-4o/chat/completions?key=secret".to_string();
        bad_query.url = format!("https://1.1.1.1{}", bad_query.path);
        assert!(
            validate_request_guards_for_mode(&bad_query, NetworkMode::Cloud, false, false).is_err()
        );

        let mut mismatch_query = azure_req.clone();
        mismatch_query.path =
            "/openai/deployments/gpt-4o/chat/completions?api-version=2024-12-01-preview"
                .to_string();
        assert!(validate_request_guards_for_mode(
            &mismatch_query,
            NetworkMode::Cloud,
            false,
            false
        )
        .is_err());

        // 2. Locked Azure policy enforces matching path prefix AND exact query.
        let mut azure_locked = EnterprisePolicy::default();
        azure_locked.copilot.provider = Some("azure_openai".to_string());
        azure_locked.copilot.base_url =
            Some("https://1.1.1.1/openai/deployments/gpt-4o?api-version=2024-10-21".to_string());
        azure_locked.copilot.model = Some("gpt-4o".to_string());
        azure_locked.copilot.lock_provider = true;
        azure_req.body_json = r#"{"model":"gpt-4o","messages":[]}"#.to_string();
        assert!(validate_locked_provider(&azure_req, &azure_locked).is_ok());

        let mut wrong_ver = azure_req.clone();
        wrong_ver.path =
            "/openai/deployments/gpt-4o/chat/completions?api-version=2023-05-15".to_string();
        wrong_ver.url = format!("https://1.1.1.1{}", wrong_ver.path);
        assert!(validate_locked_provider(&wrong_ver, &azure_locked).is_err());

        // Locked Azure deployment permits GET /openai/models with matching ?api-version= for connection check,
        // while rejecting POST /openai/models, mismatched query, or extra query on queryless locked policy.
        let mut azure_models_get = azure_req.clone();
        azure_models_get.method = HttpMethod::Get;
        azure_models_get.path = "/openai/models?api-version=2024-10-21".to_string();
        azure_models_get.url = format!("https://1.1.1.1{}", azure_models_get.path);
        azure_models_get.body_json.clear();
        assert!(validate_locked_provider(&azure_models_get, &azure_locked).is_ok());

        let mut azure_models_post = azure_models_get.clone();
        azure_models_post.method = HttpMethod::Post;
        azure_models_post.body_json = r#"{"model":"gpt-4o"}"#.to_string();
        assert!(validate_locked_provider(&azure_models_post, &azure_locked).is_err());

        let mut azure_models_bad_q = azure_models_get.clone();
        azure_models_bad_q.path = "/openai/models?api-version=2023-05-15".to_string();
        azure_models_bad_q.url = format!("https://1.1.1.1{}", azure_models_bad_q.path);
        assert!(validate_locked_provider(&azure_models_bad_q, &azure_locked).is_err());

        let mut queryless_locked = azure_locked.clone();
        queryless_locked.copilot.base_url =
            Some("https://1.1.1.1/openai/deployments/gpt-4o".to_string());
        assert!(validate_locked_provider(&azure_req, &queryless_locked).is_err());

        // 3. Proxy DNS deferral allows empty resolved_addrs ONLY when proxy_active && Cloud && non-IP hostname.
        let mut deferred = azure_req.clone();
        deferred.host = "myres.openai.azure.com".to_string();
        deferred.url = format!("https://myres.openai.azure.com{}", deferred.path);
        deferred.resolved_addrs = Vec::new();
        assert!(
            validate_request_guards_for_mode(&deferred, NetworkMode::Cloud, false, false).is_err()
        );
        assert!(
            validate_request_guards_for_mode(&deferred, NetworkMode::Cloud, false, true).is_ok()
        );
        assert!(
            validate_request_guards_for_mode(&deferred, NetworkMode::LanOnly, true, true).is_err()
        );
        assert!(
            validate_request_guards_for_mode(&deferred, NetworkMode::LoopbackOnly, true, true)
                .is_err()
        );

        // If NO_PROXY bypasses proxy when resolved_addrs is empty, complete_https must fail closed.
        let no_proxy_policy = EnterprisePolicy {
            https_proxy: Some("http://127.0.0.1:8080".to_string()),
            no_proxy: vec!["myres.openai.azure.com".to_string()],
            ..EnterprisePolicy::default()
        };
        let err = run_with_options(&deferred, None, &no_proxy_policy, false, true).unwrap_err();
        assert!(matches!(err, WireTransportError::Protocol(_)), "{err:?}");

        // 4. Opt-in LAN local HTTP guard rejects 192.168.1.50 when disabled, allows when enabled (unless LoopbackOnly).
        let mut lan_http = base_local_req(11434);
        lan_http.host = "192.168.1.50".to_string();
        lan_http.url = "http://192.168.1.50:11434/v1/chat/completions".to_string();
        lan_http.resolved_addrs = vec![SocketAddr::new(
            IpAddr::V4(Ipv4Addr::new(192, 168, 1, 50)),
            11434,
        )];
        assert!(
            validate_request_guards_for_mode(&lan_http, NetworkMode::Cloud, false, false).is_err()
        );
        assert!(
            validate_request_guards_for_mode(&lan_http, NetworkMode::Cloud, true, false).is_ok()
        );
        assert!(validate_request_guards_for_mode(
            &lan_http,
            NetworkMode::LoopbackOnly,
            true,
            false
        )
        .is_err());
    }
}
