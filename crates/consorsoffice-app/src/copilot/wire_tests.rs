use super::*;
use crate::copilot::cancel::CancelHandle;
use std::cell::RefCell;

struct ScriptedStream {
    reads: Vec<Vec<u8>>,
    idx: usize,
    written: Vec<u8>,
    clamped_timeouts: RefCell<Vec<Duration>>,
    clamped_write_timeouts: RefCell<Vec<Duration>>,
}

impl ScriptedStream {
    fn new(reads: Vec<Vec<u8>>) -> Self {
        Self {
            reads,
            idx: 0,
            written: Vec::new(),
            clamped_timeouts: RefCell::new(Vec::new()),
            clamped_write_timeouts: RefCell::new(Vec::new()),
        }
    }
}

impl Read for ScriptedStream {
    fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
        if self.idx >= self.reads.len() {
            return Ok(0);
        }
        let chunk = &mut self.reads[self.idx];
        let n = chunk.len().min(buf.len());
        buf[..n].copy_from_slice(&chunk[..n]);
        chunk.drain(..n);
        if chunk.is_empty() {
            self.idx += 1;
        }
        Ok(n)
    }
}

impl Write for ScriptedStream {
    fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
        self.written.extend_from_slice(buf);
        Ok(buf.len())
    }
    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

impl WireStream for ScriptedStream {
    fn clamp_read_timeout(&self, timeout: Duration) {
        self.clamped_timeouts.borrow_mut().push(timeout);
    }

    fn clamp_write_timeout(&self, timeout: Duration) {
        self.clamped_write_timeouts.borrow_mut().push(timeout);
    }
}

fn sample_req(stream: bool) -> CopilotLlmRequest {
    CopilotLlmRequest {
        method: HttpMethod::Post,
        url: "http://127.0.0.1:11434/v1/chat/completions".to_string(),
        host: "127.0.0.1".to_string(),
        port: 11434,
        path: "/v1/chat/completions".to_string(),
        is_https: false,
        resolved_addrs: Vec::new(),
        headers: Vec::new(),
        body_json: "{}".to_string(),
        cancel: CancelHandle::default(),
        stream,
    }
}

#[test]
fn non_stream_stays_capped_at_512_kib_while_stream_allows_4_mib_and_fails_closed_above() {
    let mut non_stream_resp = b"HTTP/1.1 200 OK\r\nConnection: close\r\n\r\n".to_vec();
    non_stream_resp.resize(non_stream_resp.len() + MAX_LLM_RESPONSE_BYTES + 128, b'a');
    let mut s_non = ScriptedStream::new(non_stream_resp.chunks(4096).map(<[u8]>::to_vec).collect());
    let non_stream_err =
        exchange_http_over_stream(&mut s_non, &sample_req(false), None, None).unwrap_err();
    assert!(
        matches!(non_stream_err, WireTransportError::BudgetExceeded(_)),
        "{non_stream_err:?}"
    );
    assert!(
        non_stream_err.to_string().contains("512 KiB"),
        "{non_stream_err}"
    );

    let mut mid_stream_chunked = b"HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n".to_vec();
    let chunk_300k = vec![b'b'; 300 * 1024];
    for _ in 0..2 {
        mid_stream_chunked.extend_from_slice(format!("{:x}\r\n", chunk_300k.len()).as_bytes());
        mid_stream_chunked.extend_from_slice(&chunk_300k);
        mid_stream_chunked.extend_from_slice(b"\r\n");
    }
    mid_stream_chunked.extend_from_slice(b"0\r\n\r\n");
    let mut s_mid = ScriptedStream::new(
        mid_stream_chunked
            .chunks(4096)
            .map(<[u8]>::to_vec)
            .collect(),
    );
    let mut mid_delivered = 0usize;
    let mut mid_sink = |chunk: &[u8]| {
        mid_delivered += chunk.len();
        ChunkSinkAction::Progress
    };
    let mid_out =
        exchange_http_over_stream(&mut s_mid, &sample_req(true), None, Some(&mut mid_sink))
            .unwrap();
    assert_eq!(mid_out.len(), 600 * 1024);
    assert_eq!(mid_delivered, 600 * 1024);

    let mut resp = b"HTTP/1.1 200 OK\r\nConnection: close\r\n\r\n".to_vec();
    resp.resize(resp.len() + MAX_LLM_STREAM_BYTES + 128, b'a');
    let mut s = ScriptedStream::new(resp.chunks(4096).map(<[u8]>::to_vec).collect());
    let mut delivered = 0usize;
    let mut sink = |chunk: &[u8]| {
        delivered += chunk.len();
        ChunkSinkAction::Progress
    };
    let err =
        exchange_http_over_stream(&mut s, &sample_req(true), None, Some(&mut sink)).unwrap_err();
    assert!(
        matches!(err, WireTransportError::BudgetExceeded(_)),
        "{err:?}"
    );
    assert!(err.to_string().contains("4 MiB"), "{err}");
    assert!(delivered <= MAX_LLM_STREAM_BYTES, "{delivered}");

    let chunk_2m = vec![b'c'; 2 * 1024 * 1024 + 64 * 1024];
    let mut chunked = b"HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n".to_vec();
    for _ in 0..2 {
        chunked.extend_from_slice(format!("{:x}\r\n", chunk_2m.len()).as_bytes());
        chunked.extend_from_slice(&chunk_2m);
        chunked.extend_from_slice(b"\r\n");
    }
    chunked.extend_from_slice(b"0\r\n\r\n");
    let mut s2 = ScriptedStream::new(chunked.chunks(4096).map(<[u8]>::to_vec).collect());
    let mut delivered2 = 0usize;
    let mut sink2 = |chunk: &[u8]| {
        delivered2 += chunk.len();
        ChunkSinkAction::Progress
    };
    let err2 =
        exchange_http_over_stream(&mut s2, &sample_req(true), None, Some(&mut sink2)).unwrap_err();
    assert!(
        matches!(err2, WireTransportError::BudgetExceeded(_)),
        "{err2:?}"
    );
    assert!(delivered2 <= MAX_LLM_STREAM_BYTES, "{delivered2}");
}

#[test]
fn premature_eof_and_conflicting_content_length_are_rejected() {
    let mut short = ScriptedStream::new(vec![
        b"HTTP/1.1 200 OK\r\nContent-Length: 10\r\n\r\nabc".to_vec()
    ]);
    let err = exchange_http_over_stream(&mut short, &sample_req(false), None, None).unwrap_err();
    assert!(err.to_string().contains("불완전"), "{err}");

    let mut bad_cl = ScriptedStream::new(vec![
        b"HTTP/1.1 200 OK\r\nContent-Length: nope\r\n\r\nabc".to_vec(),
    ]);
    assert!(exchange_http_over_stream(&mut bad_cl, &sample_req(false), None, None).is_err());

    let mut dup_cl = ScriptedStream::new(vec![
        b"HTTP/1.1 200 OK\r\nContent-Length: 3\r\nContent-Length: 5\r\n\r\nabc".to_vec(),
    ]);
    assert!(exchange_http_over_stream(&mut dup_cl, &sample_req(false), None, None).is_err());

    let mut te_cl = ScriptedStream::new(vec![
        b"HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\nContent-Length: 5\r\n\r\n0\r\n\r\n"
            .to_vec(),
    ]);
    assert!(exchange_http_over_stream(&mut te_cl, &sample_req(false), None, None).is_err());
}

#[test]
fn chunked_split_across_single_byte_reads_and_trailers_succeeds() {
    let wire = b"HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n5;ext=1\r\nhello\r\n6\r\n world\r\n0\r\nX-Check: ok\r\n\r\n";
    let mut s = ScriptedStream::new(wire.iter().map(|&b| vec![b]).collect());
    let mut seen = Vec::new();
    let mut sink = |chunk: &[u8]| {
        seen.extend_from_slice(chunk);
        ChunkSinkAction::Progress
    };
    let out = exchange_http_over_stream(&mut s, &sample_req(true), Some("Test/1"), Some(&mut sink))
        .unwrap();
    assert_eq!(out, "hello world");
    assert_eq!(seen, b"hello world");
    assert!(String::from_utf8_lossy(&s.written).contains("User-Agent: Test/1"));
}

#[test]
fn non_2xx_errors_and_strict_framing_boundaries_fail_closed() {
    let mut big_500 = ScriptedStream::new(vec![
        b"HTTP/1.1 500 Internal Server Error\r\nContent-Length: 9999999\r\n\r\nerr".to_vec(),
    ]);
    let e500 = exchange_http_over_stream(&mut big_500, &sample_req(false), None, None).unwrap_err();
    assert!(e500.to_string().contains("HTTP 500"), "{e500}");

    let mut short_401 = ScriptedStream::new(vec![
        b"HTTP/1.1 401 Unauthorized\r\nContent-Length: 50\r\n\r\n".to_vec(),
    ]);
    let e401 =
        exchange_http_over_stream(&mut short_401, &sample_req(false), None, None).unwrap_err();
    assert!(e401.to_string().contains("HTTP 401"), "{e401}");

    for bad in [
        b"HTTP/1.1 200 OK\r\nContent-Length: +3\r\n\r\nabc".as_slice(),
        b"HTTP/1.1 200 OK\r\nTransfer-Encoding: gzip\r\n\r\nabc".as_slice(),
        b"HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\nTransfer-Encoding: chunked\r\n\r\n0\r\n\r\n"
            .as_slice(),
        b"HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n+3\r\nabc\r\n0\r\n\r\n".as_slice(),
    ] {
        let mut s = ScriptedStream::new(vec![bad.to_vec()]);
        assert!(exchange_http_over_stream(&mut s, &sample_req(false), None, None).is_err());
    }

    let mut exact =
        format!("HTTP/1.1 200 OK\r\nContent-Length: {MAX_LLM_RESPONSE_BYTES}\r\n\r\n").into_bytes();
    exact.resize(exact.len() + MAX_LLM_RESPONSE_BYTES, b'z');
    let mut s_exact = ScriptedStream::new(vec![exact]);
    assert_eq!(
        exchange_http_over_stream(&mut s_exact, &sample_req(false), None, None)
            .unwrap()
            .len(),
        MAX_LLM_RESPONSE_BYTES
    );

    let mut long_line = b"HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n5;".to_vec();
    long_line.resize(long_line.len() + MAX_CHUNK_LINE_BYTES + 16, b'x');
    long_line.extend_from_slice(b"\r\nhello\r\n0\r\n\r\n");
    let mut s_line = ScriptedStream::new(vec![long_line]);
    assert!(exchange_http_over_stream(&mut s_line, &sample_req(false), None, None).is_err());

    let mut big_trailer =
        b"HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n0\r\nX-Pad: ".to_vec();
    big_trailer.resize(big_trailer.len() + MAX_HTTP_HEADER_BYTES + 64, b'y');
    big_trailer.extend_from_slice(b"\r\n\r\n");
    let mut s_trailer = ScriptedStream::new(vec![big_trailer]);
    assert!(matches!(
        exchange_http_over_stream(&mut s_trailer, &sample_req(false), None, None),
        Err(WireTransportError::BudgetExceeded(_))
    ));
}

#[test]
fn wire_entry_points_validate_crlf_headers_and_request_size_before_io() {
    let ok_resp = b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nok".to_vec();

    // CR/LF in path, host, headers, or user_agent must fail before writing any wire bytes.
    let mut bad_path = sample_req(false);
    bad_path.path = "/v1/chat\r\nX-Injected: 1".to_string();
    let mut s1 = ScriptedStream::new(vec![ok_resp.clone()]);
    assert!(matches!(
        exchange_http_over_stream(&mut s1, &bad_path, None, None),
        Err(WireTransportError::Security(_))
    ));
    assert!(s1.written.is_empty());
    assert!(matches!(
        send_local_http(&bad_path),
        Err(WireTransportError::Security(_))
    ));

    let mut bad_host = sample_req(false);
    bad_host.host = "127.0.0.1\r\nHost: evil".to_string();
    let mut s2 = ScriptedStream::new(vec![ok_resp.clone()]);
    assert!(matches!(
        exchange_http_over_stream(&mut s2, &bad_host, None, None),
        Err(WireTransportError::Security(_))
    ));
    assert!(s2.written.is_empty());
    assert!(matches!(
        send_local_http_streaming(&bad_host, None),
        Err(WireTransportError::Security(_))
    ));

    let mut bad_hdr = sample_req(false);
    bad_hdr.headers = vec![("x-api-key".to_string(), "ok\r\nX-Bad: 1".to_string())];
    let mut s3 = ScriptedStream::new(vec![ok_resp.clone()]);
    assert!(matches!(
        exchange_http_over_stream(&mut s3, &bad_hdr, None, None),
        Err(WireTransportError::Security(_))
    ));
    assert!(s3.written.is_empty());

    let mut s4 = ScriptedStream::new(vec![ok_resp.clone()]);
    assert!(matches!(
        exchange_http_over_stream(
            &mut s4,
            &sample_req(false),
            Some("ConsorsOffice/1\r\nX: y"),
            None
        ),
        Err(WireTransportError::Security(_))
    ));
    assert!(s4.written.is_empty());

    // Oversized request body (> 512 KiB) must fail closed before writing or connecting.
    let mut huge = sample_req(false);
    huge.body_json = "x".repeat(MAX_LLM_REQUEST_BYTES + 1);
    let mut s5 = ScriptedStream::new(vec![ok_resp]);
    assert!(matches!(
        exchange_http_over_stream(&mut s5, &huge, None, None),
        Err(WireTransportError::BudgetExceeded(_))
    ));
    assert!(s5.written.is_empty());
    assert!(matches!(
        send_local_http(&huge),
        Err(WireTransportError::BudgetExceeded(_))
    ));
}

#[test]
fn read_timeout_is_clamped_to_remaining_total_limit_deadline() {
    // When idle_limit (60s) exceeds total_limit (5s), SO_RCVTIMEO must clamp to <= 5s.
    let mut s = ScriptedStream::new(vec![
        b"HTTP/1.1 200 OK\r\nContent-Length: 5\r\n\r\n".to_vec(),
        b"hello".to_vec(),
    ]);
    let cfg = StreamIoConfig {
        user_agent: None,
        idle_limit: Duration::from_secs(60),
        stall_limit: Duration::from_secs(240),
        total_limit: Duration::from_secs(5),
        retry_on_timeout: false,
    };
    let out = exchange_http_over_stream_with_config(&mut s, &sample_req(true), cfg, None).unwrap();
    assert_eq!(out, "hello");
    let recorded = s.clamped_timeouts.borrow();
    assert!(!recorded.is_empty(), "clamp_read_timeout must be invoked");
    assert!(
        recorded.iter().all(|&d| d <= Duration::from_secs(5)),
        "read timeout exceeded total_limit: {recorded:?}"
    );

    // Deterministic unit checks on compute_read_timeout / should_update_read_timeout.
    let tls_cfg = StreamIoConfig {
        user_agent: None,
        idle_limit: Duration::from_secs(60),
        stall_limit: Duration::from_secs(240),
        total_limit: Duration::from_secs(600),
        retry_on_timeout: false,
    };
    assert_eq!(
        compute_read_timeout(tls_cfg, Duration::from_secs(300)),
        Duration::from_secs(60)
    );
    assert_eq!(
        compute_read_timeout(tls_cfg, Duration::from_secs(12)),
        Duration::from_secs(12)
    );
    assert_eq!(
        compute_read_timeout(tls_cfg, Duration::from_micros(100)),
        MIN_SOCKET_READ_TIMEOUT
    );
    assert!(!should_update_read_timeout(
        Some(Duration::from_secs(60)),
        Duration::from_secs(60)
    ));
    assert!(should_update_read_timeout(
        Some(Duration::from_secs(60)),
        Duration::from_secs(58)
    ));
    let write_timeouts = s.clamped_write_timeouts.borrow();
    assert_eq!(write_timeouts.as_slice(), &[Duration::from_secs(5)]);
}

#[test]
fn zero_total_limit_writes_nothing_and_extreme_durations_do_not_panic() {
    let mut s_zero = ScriptedStream::new(vec![
        b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nok".to_vec()
    ]);
    let mut req = sample_req(true);
    req.headers = vec![("Authorization".to_string(), "Bearer top-secret".to_string())];
    let zero_cfg = StreamIoConfig {
        user_agent: None,
        idle_limit: Duration::from_secs(60),
        stall_limit: Duration::from_secs(240),
        total_limit: Duration::ZERO,
        retry_on_timeout: false,
    };
    let err = exchange_http_over_stream_with_config(&mut s_zero, &req, zero_cfg, None).unwrap_err();
    assert!(err.to_string().contains("허용 시간"), "{err}");
    assert!(
        s_zero.written.is_empty(),
        "zero total_limit must fail before writing credentials onto the wire"
    );

    let mut s_max = ScriptedStream::new(vec![
        b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nok".to_vec()
    ]);
    let max_cfg = StreamIoConfig {
        user_agent: None,
        idle_limit: Duration::from_secs(60),
        stall_limit: Duration::from_secs(240),
        total_limit: Duration::MAX,
        retry_on_timeout: false,
    };
    assert_eq!(
        exchange_http_over_stream_with_config(&mut s_max, &req, max_cfg, None).unwrap(),
        "ok"
    );
}

#[test]
fn wire_rejects_malformed_hosts_oversized_headers_and_non_loopback_local_http() {
    let ok_resp = b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nok".to_vec();

    for bad_host in [
        "127.0.0.1/evil",
        "127.0.0.1@evil",
        "127.0.0.1:8080",
        "[::1",
        "[evil.com]",
        "evil.com?x=1",
    ] {
        let mut req = sample_req(false);
        req.host = bad_host.to_string();
        let mut s = ScriptedStream::new(vec![ok_resp.clone()]);
        assert!(
            matches!(
                exchange_http_over_stream(&mut s, &req, None, None),
                Err(WireTransportError::Security(_))
            ),
            "{bad_host}"
        );
        assert!(s.written.is_empty(), "{bad_host}");
    }

    for good_host in [
        "::1",
        "[::1]",
        "2001:4860:4860::8888",
        "[2001:4860:4860::8888]",
    ] {
        let mut req = sample_req(false);
        req.host = good_host.to_string();
        let mut s = ScriptedStream::new(vec![ok_resp.clone()]);
        assert_eq!(
            exchange_http_over_stream(&mut s, &req, None, None).unwrap(),
            "ok",
            "{good_host}"
        );
    }

    // Oversized header (> 16 KiB) must fail closed before writing.
    let mut big_hdr = sample_req(false);
    big_hdr.headers = vec![(
        "Authorization".to_string(),
        format!("Bearer {}", "a".repeat(MAX_HTTP_HEADER_BYTES + 1)),
    )];
    let mut s_hdr = ScriptedStream::new(vec![ok_resp]);
    assert!(matches!(
        exchange_http_over_stream(&mut s_hdr, &big_hdr, None, None),
        Err(WireTransportError::BudgetExceeded(_))
    ));
    assert!(s_hdr.written.is_empty());

    // send_local_http* must refuse non-loopback IPs, port mismatches, and is_https=true before connecting.
    for (ip, port, is_https) in [
        (IpAddr::V4(Ipv4Addr::new(169, 254, 169, 254)), 11434, false),
        (IpAddr::V4(Ipv4Addr::new(127, 0, 0, 2)), 11434, false),
        (IpAddr::V4(Ipv4Addr::LOCALHOST), 11435, false),
        (IpAddr::V4(Ipv4Addr::LOCALHOST), 11434, true),
    ] {
        let mut req = sample_req(false);
        req.is_https = is_https;
        req.resolved_addrs = vec![SocketAddr::new(ip, port)];
        assert!(
            matches!(send_local_http(&req), Err(WireTransportError::Security(_))),
            "{ip}:{port} https={is_https}"
        );
    }
}

#[test]
fn non_2xx_parses_bounded_error_body_retry_after_and_masks_keys() {
    let body = r#"{"error":{"code":"rate_limit_exceeded","message":"Slow down for Bearer sk-secret-1234567890"}}"#;
    let resp = format!(
        "HTTP/1.1 429 Too Many Requests\r\nRetry-After: 7\r\nContent-Length: {}\r\n\r\n{body}",
        body.len()
    );
    let mut s = ScriptedStream::new(vec![resp.into_bytes()]);
    let err = exchange_http_over_stream(&mut s, &sample_req(false), None, None).unwrap_err();
    match err {
        WireTransportError::HttpStatus {
            status,
            detail,
            error_code,
            retry_after,
        } => {
            assert_eq!(status, 429);
            assert_eq!(error_code.as_deref(), Some("rate_limit_exceeded"));
            assert_eq!(retry_after, Some(Duration::from_secs(7)));
            assert!(detail.contains("Slow down"), "{detail}");
            assert!(!detail.contains("sk-secret"), "{detail}");
        }
        other => panic!("expected HttpStatus, got {other:?}"),
    }

    // Chunked 503 with nested gateway JSON
    let chunk_body =
        r#"{"error":{"message":"gw error {\"error\":{\"message\":\"Upstream overloaded\"}}"}}"#;
    let chunked = format!(
        "HTTP/1.1 503 Service Unavailable\r\nTransfer-Encoding: chunked\r\n\r\n{:x}\r\n{chunk_body}\r\n0\r\n\r\n",
        chunk_body.len()
    );
    let mut s2 = ScriptedStream::new(vec![chunked.into_bytes()]);
    let err2 = exchange_http_over_stream(&mut s2, &sample_req(false), None, None).unwrap_err();
    assert!(err2.to_string().contains("Upstream overloaded"), "{err2}");
}

#[test]
fn keepalive_only_stream_triggers_threadless_stall_timeout_on_http_and_https_modes() {
    for retry_on_timeout in [true, false] {
        let mut chunks = vec![b"HTTP/1.1 200 OK\r\nConnection: close\r\n\r\n".to_vec()];
        for _ in 0..20 {
            chunks.push(b": keepalive\n\n".to_vec());
        }
        let mut s = ScriptedStream::new(chunks);
        let cfg = StreamIoConfig {
            user_agent: None,
            idle_limit: Duration::from_secs(60),
            stall_limit: Duration::ZERO,
            total_limit: Duration::from_secs(60),
            retry_on_timeout,
        };
        let mut sink = |_chunk: &[u8]| ChunkSinkAction::KeepAlive;
        let err =
            exchange_http_over_stream_with_config(&mut s, &sample_req(true), cfg, Some(&mut sink))
                .unwrap_err();
        assert!(
            matches!(
                err,
                WireTransportError::Timeout {
                    is_total_deadline: false,
                    ..
                }
            ),
            "retry_on_timeout={retry_on_timeout}: {err:?}"
        );
        assert!(err.to_string().contains("keep-alive"), "{err}");
    }
}

struct TimedOutOnceStream {
    steps: std::collections::VecDeque<std::io::Result<Vec<u8>>>,
    clamped_timeouts: std::cell::RefCell<Vec<Duration>>,
}

impl TimedOutOnceStream {
    fn new(steps: Vec<std::io::Result<Vec<u8>>>) -> Self {
        Self {
            steps: steps.into(),
            clamped_timeouts: std::cell::RefCell::new(Vec::new()),
        }
    }
}

impl Read for TimedOutOnceStream {
    fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
        match self.steps.pop_front() {
            None => Ok(0),
            Some(Err(e)) => Err(e),
            Some(Ok(chunk)) => {
                let n = chunk.len().min(buf.len());
                buf[..n].copy_from_slice(&chunk[..n]);
                if n < chunk.len() {
                    self.steps.push_front(Ok(chunk[n..].to_vec()));
                }
                Ok(n)
            }
        }
    }
}

impl Write for TimedOutOnceStream {
    fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
        Ok(buf.len())
    }
    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

impl WireStream for TimedOutOnceStream {
    fn clamp_read_timeout(&self, timeout: Duration) {
        self.clamped_timeouts.borrow_mut().push(timeout);
    }
}

#[test]
fn non_2xx_error_body_survives_poll_timeout_and_preserves_tls_timeout_and_deadline_reason() {
    // 1. Plain TCP (retry_on_timeout=true): WouldBlock between headers and error body must continue reading.
    let err_body =
        r#"{"error":{"code":"insufficient_quota","message":"quota gone","retry_after_ms":4000}}"#;
    let hdr = format!(
        "HTTP/1.1 429 Too Many Requests\r\nContent-Length: {}\r\n\r\n",
        err_body.len()
    );
    let mut s_plain = TimedOutOnceStream::new(vec![
        Ok(hdr.into_bytes()),
        Err(std::io::Error::new(
            std::io::ErrorKind::WouldBlock,
            "poll tick",
        )),
        Ok(err_body.as_bytes().to_vec()),
    ]);
    let err = exchange_http_over_stream(&mut s_plain, &sample_req(false), None, None).unwrap_err();
    match err {
        WireTransportError::HttpStatus {
            status,
            detail,
            error_code,
            retry_after,
        } => {
            assert_eq!(status, 429);
            assert!(detail.contains("quota gone"), "{detail}");
            assert_eq!(error_code.as_deref(), Some("insufficient_quota"));
            assert_eq!(retry_after, Some(Duration::from_secs(4)));
        }
        other => panic!("expected HttpStatus, got {other:?}"),
    }

    // 2. TLS (retry_on_timeout=false): non-2xx error read must NOT clamp SO_RCVTIMEO to 200ms CANCEL_POLL.
    let mut s_tls = TimedOutOnceStream::new(vec![
        Ok(b"HTTP/1.1 500 Internal Server Error\r\nContent-Length: 4\r\n\r\n".to_vec()),
        Ok(b"oops".to_vec()),
    ]);
    let tls_cfg = StreamIoConfig {
        user_agent: None,
        idle_limit: Duration::from_secs(60),
        stall_limit: Duration::from_secs(240),
        total_limit: Duration::from_secs(600),
        retry_on_timeout: false,
    };
    let _ = exchange_http_over_stream_with_config(&mut s_tls, &sample_req(false), tls_cfg, None);
    let tls_timeouts = s_tls.clamped_timeouts.borrow();
    assert!(
        tls_timeouts.iter().all(|&d| d > CANCEL_POLL),
        "TLS mode must never clamp SO_RCVTIMEO to CANCEL_POLL (200ms): {tls_timeouts:?}"
    );

    // 3. TLS (retry_on_timeout=false): when total_limit < idle_limit governs SO_RCVTIMEO, an early
    //    OS TimedOut wakeup must still classify as is_total_deadline=true (non-retryable).
    let mut s_dl = TimedOutOnceStream::new(vec![
        Ok(b"HTTP/1.1 200 OK\r\nConnection: close\r\n\r\n".to_vec()),
        Err(std::io::Error::new(
            std::io::ErrorKind::TimedOut,
            "early os wakeup",
        )),
    ]);
    let dl_cfg = StreamIoConfig {
        user_agent: None,
        idle_limit: Duration::from_secs(60),
        stall_limit: Duration::from_secs(240),
        total_limit: Duration::from_secs(10),
        retry_on_timeout: false,
    };
    let mut sink = |_chunk: &[u8]| ChunkSinkAction::Progress;
    let dl_err = exchange_http_over_stream_with_config(
        &mut s_dl,
        &sample_req(true),
        dl_cfg,
        Some(&mut sink),
    )
    .unwrap_err();
    assert!(
        matches!(
            dl_err,
            WireTransportError::Timeout {
                is_total_deadline: true,
                ..
            }
        ),
        "expected is_total_deadline=true, got {dl_err:?}"
    );
}
