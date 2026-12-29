use super::*;
use std::io::{Read, Write};
use std::net::TcpStream;

#[test]
fn test_parse_ipc_http_body_unicode_escapes_and_host_origin_guards() {
    let json =
        r#"{"command":"evaluate_sheet","payload":"\uAC00\uB098\uB2E4\uD83D\uDE00\/A1=10\nB1=20"}"#;
    let (cmd, payload) = parse_ipc_http_body(json).unwrap();
    assert_eq!(cmd, "evaluate_sheet");
    assert_eq!(payload, "가나다😀/A1=10\nB1=20");

    let nested = r#"{"command":"evaluate_sheet","payload":{"sheet":"Sheet1","cells":[{"cell":"A1","value":42}],"expr":"A1"}}"#;
    let (nested_cmd, nested_payload) = parse_ipc_http_body(nested).unwrap();
    assert_eq!(nested_cmd, "evaluate_sheet");
    let dispatched = ConsorsOfficeIpcRouter::dispatch(&nested_cmd, &nested_payload).unwrap();
    assert!(dispatched.contains("\"value\":\"42\""));

    assert!(parse_ipc_http_body(r#"{"command":"scrub_pii","payload":"\ud83d"}"#).is_err());
    assert!(parse_ipc_http_body(r#"{"command":"evaluate_sheet","command":"dup"}"#).is_err());
    assert!(is_allowed_host("127.0.0.1:8787", 8787));
    assert!(is_allowed_host("[::1]:8787", 8787));
    assert!(is_allowed_host("[::1]", 8787));
    assert!(!is_allowed_host("evil.example.com", 8787));
    assert!(is_allowed_origin("http://localhost:8787/", 8787));
    assert!(is_allowed_origin("http://[::1]:8787/", 8787));
    assert!(!is_allowed_origin("http://evil.example.com", 8787));
}

#[test]
fn parse_ipc_http_request_keeps_nested_payload_object_and_entries() {
    let nested =
        r#"{"command":"run_smart_assistant","payload":{"action":"compare_documents","before":[]}}"#;
    let request = parse_ipc_http_request(nested).unwrap();
    assert_eq!(request.command, "run_smart_assistant");
    assert_eq!(
        request.payload,
        r#"{"action":"compare_documents","before":[]}"#
    );
    let entries = request
        .parsed_payload
        .as_deref()
        .expect("nested payload object is kept from the root parse");
    assert_eq!(
        StrictJsonValue::get_str(entries, "action"),
        Some("compare_documents")
    );

    let string_payload =
        r#"{"command":"run_smart_assistant","payload":"{\"action\":\"copilot_list_models\"}"}"#;
    let request = parse_ipc_http_request(string_payload).unwrap();
    assert!(request.parsed_payload.is_none());
    let entries = ConsorsOfficeIpcRouter::parse_smart_assistant_entries(&request.payload)
        .expect("payload string parses as a JSON object");
    assert_eq!(
        StrictJsonValue::get_str(&entries, "action"),
        Some("copilot_list_models")
    );
    assert!(ConsorsOfficeIpcRouter::parse_smart_assistant_entries("plain text").is_none());
    assert!(ConsorsOfficeIpcRouter::parse_smart_assistant_entries("{broken").is_none());
}

#[test]
fn static_assets_send_etag_cache_control_and_answer_if_none_match_with_304() {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port();
    let stop = Arc::new(AtomicBool::new(false));
    let server_stop = Arc::clone(&stop);
    let handle = std::thread::spawn(move || serve_http_on_listener(listener, server_stop));
    let fetch = |extra: &str| -> (String, Vec<u8>) {
        let raw = format!(
            "GET /tokens.css HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\n{extra}Connection: close\r\n\r\n"
        );
        let mut stream = TcpStream::connect(("127.0.0.1", port)).unwrap();
        stream
            .set_read_timeout(Some(Duration::from_secs(5)))
            .unwrap();
        stream.write_all(raw.as_bytes()).unwrap();
        let mut out = Vec::new();
        stream.read_to_end(&mut out).unwrap();
        let end = out
            .windows(4)
            .position(|w| w == b"\r\n\r\n")
            .expect("header end")
            + 4;
        (
            String::from_utf8_lossy(&out[..end]).into_owned(),
            out[end..].to_vec(),
        )
    };

    let (head, body) = fetch("");
    assert!(head.starts_with("HTTP/1.1 200 OK\r\n"), "{head}");
    assert!(
        head.contains("Cache-Control: public, max-age=0, must-revalidate\r\n"),
        "{head}"
    );
    assert!(!head.contains("Cache-Control: no-store"), "{head}");
    assert!(
        head.contains("Content-Security-Policy: default-src 'self'; img-src 'self' data: blob:;"),
        "{head}"
    );
    let etag = head
        .lines()
        .find_map(|line| line.strip_prefix("ETag: "))
        .expect("ETag header")
        .to_string();
    assert!(etag.starts_with('"') && etag.ends_with('"'), "{etag}");
    assert_eq!(etag.len(), 66, "{etag}");
    assert!(!body.is_empty());

    for validator in [etag.as_str(), "*"] {
        let (head, not_modified_body) = fetch(&format!("If-None-Match: {validator}\r\n"));
        assert!(head.starts_with("HTTP/1.1 304 Not Modified\r\n"), "{head}");
        assert!(head.contains(&format!("ETag: {etag}\r\n")), "{head}");
        assert!(
            head.contains("Cache-Control: public, max-age=0, must-revalidate\r\n"),
            "{head}"
        );
        assert!(
            head.contains(
                "Content-Security-Policy: default-src 'self'; img-src 'self' data: blob:;"
            ),
            "{head}"
        );
        assert!(not_modified_body.is_empty(), "304 must not carry a body");
    }
    let (head, not_modified_body) = fetch(&format!("If-None-Match: W/{etag}\r\n"));
    assert!(head.starts_with("HTTP/1.1 304 Not Modified\r\n"), "{head}");
    assert!(not_modified_body.is_empty());
    let (head, body_again) = fetch("If-None-Match: \"does-not-match\"\r\n");
    assert!(head.starts_with("HTTP/1.1 200 OK\r\n"), "{head}");
    assert_eq!(body_again, body);

    stop.store(true, Ordering::Release);
    handle.join().unwrap();
}

#[test]
fn requests_without_host_header_are_forbidden() {
    let headers = RequestHeaders {
        host: None,
        origin: None,
        content_length: 0,
        ipc_marker: false,
        wants_close: false,
        wants_sse: false,
        if_none_match: None,
    };
    let get_msg = forbidden_header_message(&headers, "GET", "/", 8787);
    assert!(
        get_msg.is_some_and(|m| m.contains("허용되지 않은 Host 헤더")),
        "missing Host header must be rejected for GET: {get_msg:?}"
    );

    let post_headers = RequestHeaders {
        host: None,
        origin: Some("http://127.0.0.1:8787".to_string()),
        content_length: 0,
        ipc_marker: true,
        wants_close: false,
        wants_sse: false,
        if_none_match: None,
    };
    let post_msg = forbidden_header_message(&post_headers, "POST", "/api/ipc", 8787);
    assert!(
        post_msg.is_some_and(|m| m.contains("허용되지 않은 Host 헤더")),
        "missing Host header must be rejected for POST /api/ipc: {post_msg:?}"
    );

    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port();
    let stop = Arc::new(AtomicBool::new(false));
    let server_stop = Arc::clone(&stop);
    let handle = std::thread::spawn(move || serve_http_on_listener(listener, server_stop));

    let mut stream = TcpStream::connect(("127.0.0.1", port)).unwrap();
    stream
        .write_all(b"GET / HTTP/1.1\r\nConnection: close\r\n\r\n")
        .unwrap();
    let mut resp = String::new();
    stream.read_to_string(&mut resp).unwrap();

    stop.store(true, Ordering::Release);
    handle.join().unwrap();

    assert!(resp.starts_with("HTTP/1.1 403 Forbidden\r\n"), "{resp}");
    assert!(resp.contains("허용되지 않은 Host 헤더"), "{resp}");
}

fn read_one_http_response(stream: &mut TcpStream) -> (String, Vec<u8>) {
    let mut raw = Vec::new();
    let mut buf = [0u8; 4096];
    let header_end = loop {
        let n = stream.read(&mut buf).unwrap();
        assert!(n > 0, "unexpected EOF before HTTP headers");
        let before = raw.len();
        raw.extend_from_slice(&buf[..n]);
        if let Some(end) = header_end_after(&raw, before) {
            break end;
        }
    };
    let head = String::from_utf8_lossy(&raw[..header_end]).into_owned();
    let content_len = head
        .lines()
        .find_map(|line| {
            let (k, v) = line.split_once(':')?;
            k.trim()
                .eq_ignore_ascii_case("content-length")
                .then(|| v.trim().parse::<usize>().unwrap())
        })
        .unwrap_or(0);
    while raw.len() < header_end + content_len {
        let n = stream.read(&mut buf).unwrap();
        assert!(n > 0, "unexpected EOF before HTTP body");
        raw.extend_from_slice(&buf[..n]);
    }
    (head, raw[header_end..header_end + content_len].to_vec())
}

#[test]
fn static_get_reuses_http11_keep_alive_and_revalidates_host_per_request() {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port();
    let stop = Arc::new(AtomicBool::new(false));
    let server_stop = Arc::clone(&stop);
    let handle = std::thread::spawn(move || serve_http_on_listener(listener, server_stop));

    let mut stream = TcpStream::connect(("127.0.0.1", port)).unwrap();
    stream
        .set_read_timeout(Some(Duration::from_secs(2)))
        .unwrap();
    stream
        .set_write_timeout(Some(Duration::from_secs(2)))
        .unwrap();

    // 1st static GET keeps the connection open.
    let req1 = format!("GET /tokens.css HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\n\r\n");
    stream.write_all(req1.as_bytes()).unwrap();
    let (head1, body1) = read_one_http_response(&mut stream);
    assert!(head1.starts_with("HTTP/1.1 200 OK\r\n"), "{head1}");
    assert!(head1.contains("Connection: keep-alive\r\n"), "{head1}");
    assert!(!body1.is_empty());

    // 2nd static GET succeeds on the same TCP socket.
    let req2 = format!("GET /styles.css HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\n\r\n");
    stream.write_all(req2.as_bytes()).unwrap();
    let (head2, body2) = read_one_http_response(&mut stream);
    assert!(head2.starts_with("HTTP/1.1 200 OK\r\n"), "{head2}");
    assert!(head2.contains("Connection: keep-alive\r\n"), "{head2}");
    assert!(!body2.is_empty());

    // 3rd request with bad Host on the reused socket is still rejected 403 and closes.
    let req3 = "GET / HTTP/1.1\r\nHost: evil.example.com\r\n\r\n";
    stream.write_all(req3.as_bytes()).unwrap();
    let mut rest = String::new();
    stream.read_to_string(&mut rest).unwrap();
    assert!(rest.starts_with("HTTP/1.1 403 Forbidden\r\n"), "{rest}");
    assert!(rest.contains("Connection: close\r\n"), "{rest}");

    stop.store(true, Ordering::Release);
    handle.join().unwrap();
}

#[test]
fn connection_close_and_pipelined_or_post_requests_never_keep_alive() {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port();
    let stop = Arc::new(AtomicBool::new(false));
    let server_stop = Arc::clone(&stop);
    let handle = std::thread::spawn(move || serve_http_on_listener(listener, server_stop));

    // Pipelined bytes after a GET must force Connection: close.
    let mut pipe = TcpStream::connect(("127.0.0.1", port)).unwrap();
    pipe.set_read_timeout(Some(Duration::from_secs(2))).unwrap();
    let pipelined = format!(
        "GET /tokens.css HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\n\r\nGET /styles.css HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\n\r\n"
    );
    pipe.write_all(pipelined.as_bytes()).unwrap();
    let mut pipe_resp = String::new();
    pipe.read_to_string(&mut pipe_resp).unwrap();
    assert!(pipe_resp.starts_with("HTTP/1.1 200 OK\r\n"));
    assert!(pipe_resp.contains("Connection: close\r\n"));

    // Explicit Connection: close is honored.
    let mut explicit = TcpStream::connect(("127.0.0.1", port)).unwrap();
    explicit
        .set_read_timeout(Some(Duration::from_secs(2)))
        .unwrap();
    let close_req =
        format!("GET /tokens.css HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nConnection: close\r\n\r\n");
    explicit.write_all(close_req.as_bytes()).unwrap();
    let mut close_resp = String::new();
    explicit.read_to_string(&mut close_resp).unwrap();
    assert!(close_resp.starts_with("HTTP/1.1 200 OK\r\n"));
    assert!(close_resp.contains("Connection: close\r\n"));

    // POST /api/ipc never keeps alive even without Connection: close.
    let body = r#"{"command":"evaluate_sheet","payload":{"sheet":"Sheet1","cells":[{"cell":"A1","value":42}],"expr":"A1"}}"#;
    let post_req = format!(
        "POST /api/ipc HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nOrigin: http://127.0.0.1:{port}\r\nX-ConsorsOffice-Ipc: 1\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\r\n{body}",
        body.len()
    );
    let mut post_stream = TcpStream::connect(("127.0.0.1", port)).unwrap();
    post_stream
        .set_read_timeout(Some(Duration::from_secs(2)))
        .unwrap();
    post_stream.write_all(post_req.as_bytes()).unwrap();
    let mut post_resp = String::new();
    post_stream.read_to_string(&mut post_resp).unwrap();
    assert!(post_resp.starts_with("HTTP/1.1 200 OK\r\n"), "{post_resp}");
    assert!(post_resp.contains("Connection: close\r\n"), "{post_resp}");

    stop.store(true, Ordering::Release);
    handle.join().unwrap();
}

#[test]
fn copilot_sse_ipc_streams_piece_and_result_events_and_errors_cleanly() {
    let upstream = TcpListener::bind("127.0.0.1:0").unwrap();
    let upstream_port = upstream.local_addr().unwrap().port();
    let upstream_handle = std::thread::spawn(move || {
        // 1st request: valid OpenAI SSE stream emitting incremental JSON reply chunks.
        if let Ok((mut conn, _)) = upstream.accept() {
            let mut req_buf = [0u8; 4096];
            let _ = conn.read(&mut req_buf);
            let sse_body = concat!(
                "data: {\"choices\":[{\"delta\":{\"content\":\"{\\\"reply\\\":\\\"안녕하세요 \"}}]}\n\n",
                "data: {\"choices\":[{\"delta\":{\"content\":\"코파일럿입니다\\\",\\\"operations\\\":[]}\"}}]}\n\n",
                "data: {\"choices\":[{\"delta\":{},\"finish_reason\":\"stop\"}]}\n\n",
                "data: [DONE]\n\n"
            );
            let resp = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{sse_body}",
                sse_body.len()
            );
            let _ = conn.write_all(resp.as_bytes());
        }
        // 2nd request: upstream error -> SSE must emit `event: error`.
        if let Ok((mut conn, _)) = upstream.accept() {
            let mut req_buf = [0u8; 4096];
            let _ = conn.read(&mut req_buf);
            let err_body = r#"{"error":{"message":"upstream failed"}}"#;
            let resp = format!(
                "HTTP/1.1 400 Bad Request\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{err_body}",
                err_body.len()
            );
            let _ = conn.write_all(resp.as_bytes());
        }
    });

    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port();
    let stop = Arc::new(AtomicBool::new(false));
    let server_stop = Arc::clone(&stop);
    let handle = std::thread::spawn(move || serve_http_on_listener(listener, server_stop));

    let send_ipc = |accept: &str, request_id: &str| {
        let payload = format!(
            "{{\"action\":\"copilot_run\",\"requestId\":\"{request_id}\",\"stream\":true,\"mode\":\"ask\",\"module\":\"DOC\",\"prompt\":\"요약\",\"history\":[],\"context\":{{\"module\":\"DOC\",\"paragraphs\":[]}},\"provider\":{{\"kind\":\"lm_studio\",\"baseUrl\":\"http://127.0.0.1:{upstream_port}/v1\",\"model\":\"test-model\"}}}}"
        );
        let body = format!(
            "{{\"command\":\"run_smart_assistant\",\"payload\":\"{}\"}}",
            ConsorsOfficeIpcRouter::escape_json_str(&payload)
        );
        let req = format!(
            "POST /api/ipc HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nOrigin: http://127.0.0.1:{port}\r\nX-ConsorsOffice-Ipc: 1\r\nAccept: {accept}\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\r\n{body}",
            body.len()
        );
        let mut s = TcpStream::connect(("127.0.0.1", port)).unwrap();
        s.set_read_timeout(Some(Duration::from_secs(5))).unwrap();
        s.write_all(req.as_bytes()).unwrap();
        let mut resp = String::new();
        s.read_to_string(&mut resp).unwrap();
        resp
    };

    let sse_resp = send_ipc("text/event-stream, application/json", "sse-ok-1");
    assert!(sse_resp.starts_with("HTTP/1.1 200 OK\r\n"), "{sse_resp}");
    assert!(
        sse_resp.contains("Content-Type: text/event-stream; charset=utf-8\r\n"),
        "{sse_resp}"
    );
    assert!(sse_resp.contains("event: piece\n"), "{sse_resp}");
    assert!(
        sse_resp.contains("\"requestId\":\"sse-ok-1\""),
        "{sse_resp}"
    );
    assert!(sse_resp.contains("event: result\n"), "{sse_resp}");
    assert!(sse_resp.contains("안녕하세요 코파일럿입니다"), "{sse_resp}");

    let err_resp = send_ipc("text/event-stream", "sse-err-1");
    assert!(
        err_resp.contains("Content-Type: text/event-stream; charset=utf-8\r\n"),
        "{err_resp}"
    );
    assert!(err_resp.contains("event: error\n"), "{err_resp}");

    stop.store(true, Ordering::Release);
    handle.join().unwrap();
    upstream_handle.join().unwrap();
}

#[test]
fn copilot_sse_client_disconnect_cancels_upstream_stream_and_releases_worker() {
    let upstream = TcpListener::bind("127.0.0.1:0").unwrap();
    let upstream_port = upstream.local_addr().unwrap().port();
    let upstream_closed = Arc::new(AtomicBool::new(false));
    let upstream_closed_flag = Arc::clone(&upstream_closed);
    let upstream_chunks = Arc::new(std::sync::atomic::AtomicUsize::new(0));
    let upstream_chunks_count = Arc::clone(&upstream_chunks);
    let upstream_handle = std::thread::spawn(move || {
        if let Ok((mut conn, _)) = upstream.accept() {
            let mut req_buf = [0u8; 4096];
            let _ = conn.read(&mut req_buf);
            let _ = conn.set_write_timeout(Some(Duration::from_secs(2)));
            let head =
                "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nConnection: close\r\n\r\n";
            let _ = conn.write_all(head.as_bytes());
            // Keep sending pieces until the server shuts down our connection on client disconnect.
            for idx in 0..200 {
                let chunk = format!(
                    "data: {{\"choices\":[{{\"delta\":{{\"content\":\"{}\"}}}}]}}\n\n",
                    if idx == 0 {
                        "{\\\"reply\\\":\\\"조각"
                    } else {
                        " 계속"
                    }
                );
                if conn.write_all(chunk.as_bytes()).is_err() || conn.flush().is_err() {
                    upstream_closed_flag.store(true, Ordering::Release);
                    return;
                }
                upstream_chunks_count.fetch_add(1, Ordering::AcqRel);
                std::thread::sleep(Duration::from_millis(15));
            }
        }
    });

    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port();
    let stop = Arc::new(AtomicBool::new(false));
    let server_stop = Arc::clone(&stop);
    let handle = std::thread::spawn(move || serve_http_on_listener(listener, server_stop));

    let payload = format!(
        "{{\"action\":\"copilot_run\",\"requestId\":\"sse-drop-1\",\"stream\":true,\"mode\":\"ask\",\"module\":\"DOC\",\"prompt\":\"요약\",\"history\":[],\"context\":{{\"module\":\"DOC\",\"paragraphs\":[]}},\"provider\":{{\"kind\":\"lm_studio\",\"baseUrl\":\"http://127.0.0.1:{upstream_port}/v1\",\"model\":\"test-model\"}}}}"
    );
    let body = format!(
        "{{\"command\":\"run_smart_assistant\",\"payload\":\"{}\"}}",
        ConsorsOfficeIpcRouter::escape_json_str(&payload)
    );
    let req = format!(
        "POST /api/ipc HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nOrigin: http://127.0.0.1:{port}\r\nX-ConsorsOffice-Ipc: 1\r\nAccept: text/event-stream\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\r\n{body}",
        body.len()
    );
    {
        let mut s = TcpStream::connect(("127.0.0.1", port)).unwrap();
        s.set_read_timeout(Some(Duration::from_secs(3))).unwrap();
        s.write_all(req.as_bytes()).unwrap();
        // Read just the response headers/first chunk, then drop the socket abruptly.
        let mut first = [0u8; 256];
        let n = s.read(&mut first).unwrap();
        assert!(n > 0);
        let _ = s.shutdown(std::net::Shutdown::Both);
    }

    stop.store(true, Ordering::Release);
    handle.join().unwrap();
    upstream_handle.join().unwrap();
    assert!(
        upstream_closed.load(Ordering::Acquire),
        "upstream stream must observe connection shutdown upon SSE client disconnect"
    );
    assert!(
        upstream_chunks.load(Ordering::Acquire) < 200,
        "upstream stream must stop before sending all 200 chunks once client disconnects"
    );
}

#[test]
fn post_api_ipc_hwp_session_roundtrip() {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port();
    let stop = Arc::new(AtomicBool::new(false));
    let server_stop = Arc::clone(&stop);
    let handle = std::thread::spawn(move || serve_http_on_listener(listener, server_stop));

    let post_ipc = |payload: serde_json::Value| -> serde_json::Value {
        let body = serde_json::json!({
            "command": "hwp_session",
            "payload": payload,
        })
        .to_string();
        let req = format!(
            "POST /api/ipc HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nOrigin: http://127.0.0.1:{port}\r\nX-ConsorsOffice-Ipc: 1\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
            body.len()
        );
        let mut s = TcpStream::connect(("127.0.0.1", port)).unwrap();
        s.set_read_timeout(Some(Duration::from_secs(10))).unwrap();
        s.write_all(req.as_bytes()).unwrap();
        let mut out = Vec::new();
        s.read_to_end(&mut out).unwrap();
        let end = out
            .windows(4)
            .position(|w| w == b"\r\n\r\n")
            .expect("HTTP header end")
            + 4;
        let head = String::from_utf8_lossy(&out[..end]);
        assert!(head.starts_with("HTTP/1.1 200 OK\r\n"), "{head}");
        serde_json::from_slice(&out[end..]).expect("JSON response body")
    };

    let created =
        post_ipc(serde_json::json!({ "op": "createBlank", "fileName": "http-test.hwpx" }));
    assert_eq!(created["ok"], true, "{created}");
    let sid = created["sessionId"]
        .as_str()
        .expect("sessionId")
        .to_string();

    let edited = post_ipc(serde_json::json!({
        "op": "executeCommand",
        "sessionId": sid,
        "command": {
            "InsertText": {
                "section": 0,
                "paragraph": 0,
                "char_offset": 0,
                "text": "HTTP IPC 왕복 검증"
            }
        },
        "includeDirtyPagesMax": 2
    }));
    assert_eq!(edited["ok"], true, "{edited}");
    assert_eq!(edited["canUndo"], true);
    assert!(edited["dirtyLayerTrees"].is_object(), "{edited}");

    let text = post_ipc(serde_json::json!({
        "op": "getTextRange",
        "sessionId": sid,
        "section": 0,
        "para": 0,
        "startChar": 0,
        "lenChars": 32
    }));
    assert_eq!(text["text"], "HTTP IPC 왕복 검증");

    let closed = post_ipc(serde_json::json!({ "op": "close", "sessionId": sid }));
    assert_eq!(closed["ok"], true);
    assert_eq!(closed["closed"], true);

    stop.store(true, Ordering::Release);
    let _ = TcpStream::connect(("127.0.0.1", port));
    handle.join().unwrap();
}

#[test]
fn copilot_sse_emits_telemetry_phase_frames_over_http() {
    let upstream = TcpListener::bind("127.0.0.1:0").unwrap();
    let upstream_port = upstream.local_addr().unwrap().port();
    let upstream_handle = std::thread::spawn(move || {
        if let Ok((mut conn, _)) = upstream.accept() {
            let mut req_buf = [0u8; 4096];
            let _ = conn.read(&mut req_buf);
            let head =
                "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nConnection: close\r\n\r\n";
            let _ = conn.write_all(head.as_bytes());
            for chunk in [
                "data: {\"choices\":[{\"delta\":{\"reasoning_content\":\"생각 중\"}}]}\n\n",
                "data: {\"choices\":[{\"delta\":{\"content\":\"{\\\"reply\\\":\\\"완료\\\"}\"}}]}\n\n",
                "data: {\"choices\":[{\"delta\":{},\"finish_reason\":\"stop\"}]}\n\n",
                "data: [DONE]\n\n",
            ] {
                let _ = conn.write_all(chunk.as_bytes());
                let _ = conn.flush();
            }
        }
    });

    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port();
    let stop = Arc::new(AtomicBool::new(false));
    let server_stop = Arc::clone(&stop);
    let handle = std::thread::spawn(move || serve_http_on_listener(listener, server_stop));

    let payload = format!(
        "{{\"action\":\"copilot_run\",\"requestId\":\"sse-tel-1\",\"stream\":true,\"mode\":\"ask\",\"module\":\"DOC\",\"prompt\":\"요약\",\"history\":[],\"selection\":{{\"paragraphIndex\":2}},\"context\":{{\"module\":\"DOC\",\"paragraphs\":[]}},\"provider\":{{\"kind\":\"lm_studio\",\"baseUrl\":\"http://127.0.0.1:{upstream_port}/v1\",\"model\":\"test-model\"}}}}"
    );
    let body = format!(
        "{{\"command\":\"run_smart_assistant\",\"payload\":\"{}\"}}",
        ConsorsOfficeIpcRouter::escape_json_str(&payload)
    );
    let req = format!(
        "POST /api/ipc HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nOrigin: http://127.0.0.1:{port}\r\nX-ConsorsOffice-Ipc: 1\r\nAccept: text/event-stream\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\r\n{body}",
        body.len()
    );
    let mut s = TcpStream::connect(("127.0.0.1", port)).unwrap();
    s.set_read_timeout(Some(Duration::from_secs(5))).unwrap();
    s.write_all(req.as_bytes()).unwrap();
    let mut resp = String::new();
    s.read_to_string(&mut resp).unwrap();

    assert!(resp.contains("\"kind\":\"telemetry\""), "{resp}");
    assert!(resp.contains("\"phaseLabel\":\"thinking\""), "{resp}");
    assert!(resp.contains("\"phaseLabel\":\"drafting\""), "{resp}");
    assert!(resp.contains("\"cursorTarget\":\"paragraph:2\""), "{resp}");
    assert!(resp.contains("event: result\n"), "{resp}");

    stop.store(true, Ordering::Release);
    let _ = TcpStream::connect(("127.0.0.1", port));
    handle.join().unwrap();
    upstream_handle.join().unwrap();
}
