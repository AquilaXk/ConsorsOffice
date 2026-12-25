#[cfg(feature = "embed-webui")]
use crate::http_server::MAX_HTTP_BODY_BYTES;
#[cfg(feature = "embed-webui")]
use crate::serve_http_on_listener;
use crate::{ConsorsOfficeIpcRouter, MAX_IPC_HTTP_BODY_BYTES};
#[cfg(feature = "embed-webui")]
use std::io::{Read, Write};
#[cfg(feature = "embed-webui")]
use std::net::{TcpListener, TcpStream};
#[cfg(feature = "embed-webui")]
use std::sync::atomic::{AtomicBool, Ordering};
#[cfg(feature = "embed-webui")]
use std::sync::Arc;
#[cfg(feature = "embed-webui")]
use std::thread;
#[cfg(feature = "embed-webui")]
use std::time::Duration;
use std::time::Instant;

const NUMBER_ROWS: u32 = 20_000;
const FORMULA_ROWS: u32 = 4_000;

fn build_large_recalc_payload() -> String {
    let mut cells = Vec::with_capacity((NUMBER_ROWS + FORMULA_ROWS) as usize);
    for r in 1..=NUMBER_ROWS {
        cells.push(format!(
            "{{\"sheet\":\"Sheet1\",\"cell\":\"A{r}\",\"value\":\"{r}\"}}"
        ));
    }
    let mut targets = Vec::with_capacity(FORMULA_ROWS as usize);
    for r in 1..=FORMULA_ROWS {
        cells.push(format!(
            "{{\"sheet\":\"Sheet1\",\"cell\":\"B{r}\",\"value\":\"=SUM($A$1:A{r})\"}}"
        ));
        targets.push(format!("{{\"sheet\":\"Sheet1\",\"cell\":\"B{r}\"}}"));
    }
    format!(
        "{{\"sheet\":\"Sheet1\",\"sheets\":[\"Sheet1\"],\"targets\":[{}],\"cells\":[{}]}}",
        targets.join(","),
        cells.join(",")
    )
}

#[cfg(feature = "embed-webui")]
fn send_raw_http_request(port: u16, raw_request: &[u8], timeout: Duration) -> String {
    let mut stream =
        TcpStream::connect(("127.0.0.1", port)).expect("connect to local test listener");
    stream.set_read_timeout(Some(timeout)).unwrap();
    stream.set_write_timeout(Some(timeout)).unwrap();
    let _ = stream.write_all(raw_request);
    let _ = stream.flush();
    let mut out = Vec::with_capacity(1 << 16);
    let _ = stream.read_to_end(&mut out);
    String::from_utf8_lossy(&out).into_owned()
}

#[cfg(feature = "embed-webui")]
fn ipc_post(port: u16, body: &[u8]) -> Vec<u8> {
    let mut raw = format!(
        "POST /api/ipc HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nOrigin: http://127.0.0.1:{port}\r\nX-ConsorsOffice-Ipc: 1\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
        body.len()
    )
    .into_bytes();
    raw.extend_from_slice(body);
    raw
}

#[test]
fn test_large_workbook_recalc_dispatch_over_one_mebibyte() {
    let payload = build_large_recalc_payload();
    assert!(
        payload.len() > 1_048_576,
        "payload must exceed the legacy 1 MiB limit ({} bytes)",
        payload.len()
    );
    let started = Instant::now();
    let res = ConsorsOfficeIpcRouter::dispatch("evaluate_sheet", &payload).unwrap();
    let elapsed = started.elapsed();
    eprintln!(
        "evaluate_sheet 20,000 numbers + 4,000 formulas ({} bytes) took {elapsed:?}",
        payload.len()
    );
    assert!(res.contains("\"targetValues\":[\"1\",\"3\",\"6\","));
    assert!(res.contains("\"Sheet1!B4000\":\"8002000\""));
    assert!(res.contains("\"circular\":false"));
}

#[cfg(feature = "embed-webui")]
#[test]
fn test_large_workbook_recalc_over_http_and_bounded_413() {
    let listener = TcpListener::bind("127.0.0.1:0").expect("bind ephemeral port");
    let port = listener.local_addr().unwrap().port();
    let stop = Arc::new(AtomicBool::new(false));
    let server_stop = Arc::clone(&stop);
    let server_handle = thread::spawn(move || serve_http_on_listener(listener, server_stop));

    let payload = build_large_recalc_payload();
    let body = format!(
        "{{\"command\":\"evaluate_sheet\",\"payload\":\"{}\"}}",
        ConsorsOfficeIpcRouter::escape_json_str(&payload)
    );
    assert!(body.len() > MAX_HTTP_BODY_BYTES);
    assert!(body.len() < MAX_IPC_HTTP_BODY_BYTES);
    let resp = send_raw_http_request(
        port,
        &ipc_post(port, body.as_bytes()),
        Duration::from_secs(60),
    );
    assert!(
        resp.starts_with("HTTP/1.1 200 OK\r\n"),
        "large recalc must succeed over HTTP: {}",
        &resp[..resp.len().min(300)]
    );
    assert!(resp.contains("\"Sheet1!B4000\":\"8002000\""));

    let oversized_ipc = format!(
        "POST /api/ipc HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nOrigin: http://127.0.0.1:{port}\r\nX-ConsorsOffice-Ipc: 1\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
        MAX_IPC_HTTP_BODY_BYTES + 1
    );
    let resp_413 = send_raw_http_request(port, oversized_ipc.as_bytes(), Duration::from_secs(5));
    assert!(
        resp_413.starts_with("HTTP/1.1 413 Payload Too Large\r\n"),
        "got: {resp_413}"
    );
    assert!(resp_413.contains(
        "Content-Security-Policy: default-src 'self'; img-src 'self' data: blob:; media-src 'self' blob:; base-uri 'none'; object-src 'none'; form-action 'none'; frame-ancestors 'none'\r\n"
    ));

    let oversized_static = format!(
        "POST /index.html HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
        MAX_HTTP_BODY_BYTES + 1
    );
    let resp_static =
        send_raw_http_request(port, oversized_static.as_bytes(), Duration::from_secs(5));
    assert!(
        resp_static.starts_with("HTTP/1.1 413 Payload Too Large\r\n"),
        "non-IPC routes keep the 1 MiB body ceiling: {resp_static}"
    );

    stop.store(true, Ordering::Release);
    server_handle.join().expect("join server thread");
}

#[test]
fn test_missing_sheet_reference_is_ref_without_demo_seed() {
    for payload in [
        r#"{"sheet":"Data","expr":"=Sheet2!A1","cells":[{"sheet":"Data","cell":"A1","value":5}]}"#,
        r#"{"sheet":"Data","sheets":["Data"],"expr":"=Sheet2!A1","cells":[]}"#,
        r#"{"sheet":"Data","expr":"=Sheet1!A1+Sheet1!B1"}"#,
    ] {
        let res = ConsorsOfficeIpcRouter::dispatch("evaluate_workbook_formula", payload).unwrap();
        assert!(
            res.contains("\"value\":\"#REF!\""),
            "payload={payload} res={res}"
        );
    }
    let sheet_res = ConsorsOfficeIpcRouter::dispatch(
        "evaluate_sheet",
        r#"{"sheet":"Data","expr":"=Sheet2!A1+50","cells":[{"sheet":"Data","cell":"A1","value":500}]}"#,
    )
    .unwrap();
    assert!(sheet_res.contains("\"value\":\"#REF!\""), "{sheet_res}");
}

#[test]
fn external_workbook_references_are_ref_errors_not_this_workbooks_sheets() {
    for expr in [
        "=[Book2]Sheet1!A1",
        "=[Book2.xlsx]Sheet1!A1",
        "='[Book2.xlsx]Sheet1'!A1",
        "=SUM([Book2.xlsx]Sheet1:Sheet2!A1)",
        "=[Book2]!MyName",
    ] {
        let payload = format!(
            r#"{{"sheet":"Sheet1","sheets":["Sheet1","Book2Sheet1","Book2"],"expr":"{expr}","cells":[{{"sheet":"Sheet1","cell":"A1","value":5}},{{"sheet":"Book2Sheet1","cell":"A1","value":42}},{{"sheet":"Book2","cell":"A1","value":99}}]}}"#
        );
        let res = ConsorsOfficeIpcRouter::dispatch("evaluate_workbook_formula", &payload).unwrap();
        assert!(res.contains("\"value\":\"#REF!\""), "expr={expr} res={res}");
    }
    let payload = r#"{"sheet":"Sheet1","sheets":["Sheet1","Book2"],"expr":"=Book2!A1","cells":[{"sheet":"Book2","cell":"A1","value":99}]}"#;
    let res = ConsorsOfficeIpcRouter::dispatch("evaluate_workbook_formula", payload).unwrap();
    assert!(res.contains("\"value\":\"99\""), "{res}");
}

#[test]
fn test_circular_reference_reports_standard_error_and_flag() {
    let res = ConsorsOfficeIpcRouter::dispatch(
        "evaluate_sheet",
        r#"{"sheet":"Sheet1","targets":[{"cell":"A1"},{"cell":"C1"}],"cells":[{"cell":"A1","value":"=B1+1"},{"cell":"B1","value":"=A1+1"},{"cell":"C1","value":"=5"}]}"#,
    )
    .unwrap();
    assert!(res.contains("\"targetValues\":[\"#NUM!\",\"5\"]"), "{res}");
    assert!(res.contains("\"circular\":true"), "{res}");
    assert!(!res.contains("#CYCLE!"));

    let wb_res = ConsorsOfficeIpcRouter::dispatch(
        "evaluate_workbook_formula",
        r#"{"sheet":"Sheet1","expr":"A1","cells":[{"cell":"A1","value":"=A1"}]}"#,
    )
    .unwrap();
    assert!(wb_res.contains("\"value\":\"#NUM!\""), "{wb_res}");
    assert!(wb_res.contains("\"circular\":true"), "{wb_res}");
}

/// The desktop shell calls `dispatch` directly, without the HTTP server's body ceiling: the router
/// holds the same ceiling, so no command Base64-decodes or parses a payload larger than the server
/// would have accepted.
#[test]
fn a_payload_over_the_ipc_ceiling_is_refused_by_every_command() {
    use consorsoffice_formats::ConsorsOfficeError;
    let over = " ".repeat(MAX_IPC_HTTP_BODY_BYTES + 1);
    for command in [
        "detect_format",
        "audit_security",
        "convert_document_format",
        "scrub_pii",
        "evaluate_sheet",
        "get_workspace_bootstrap",
    ] {
        let err = ConsorsOfficeIpcRouter::dispatch(command, &over).unwrap_err();
        assert_eq!(
            err,
            ConsorsOfficeError::PayloadTooLarge {
                actual: over.len(),
                max: MAX_IPC_HTTP_BODY_BYTES
            },
            "{command}"
        );
    }
    let at = " ".repeat(MAX_IPC_HTTP_BODY_BYTES);
    let reached = ConsorsOfficeIpcRouter::dispatch("scrub_pii", &at);
    assert!(
        !matches!(reached, Err(ConsorsOfficeError::PayloadTooLarge { .. })),
        "a payload at the ceiling still reaches the command"
    );
}

#[test]
fn cell_type_tags_round_trip_through_ipc_and_reject_hostile_tags_fail_closed() {
    use consorsoffice_formats::ConsorsOfficeError;

    // 1. Stateless `evaluate_sheet`: `t:"s"` keeps `"123"` and `"=1+1"` as text.
    let eval_res = ConsorsOfficeIpcRouter::dispatch(
        "evaluate_sheet",
        r#"{"sheet":"Sheet1","targets":[{"cell":"B1"},{"cell":"B2"},{"cell":"B3"}],"cells":[{"cell":"A1","value":"123","t":"s"},{"cell":"A2","value":"=1+1","t":"s"},{"cell":"B1","value":"=SUM(A1:A2)"},{"cell":"B2","value":"=ISTEXT(A1)"},{"cell":"B3","value":"=A2"}]}"#,
    )
    .unwrap();
    assert!(
        eval_res.contains(r#""targetValues":["0","TRUE","=1+1"]"#),
        "{eval_res}"
    );

    // 2. Stateful session `apply` (borrowed fast-path): flipping `t` recomputes dependents.
    let open = ConsorsOfficeIpcRouter::dispatch_for_owner(
        "evaluate_sheet",
        r#"{"sessionAction":"open","sheets":["Sheet1"]}"#,
        "win-ct",
    )
    .unwrap();
    let sid_start = open.find("\"ss").unwrap() + 1;
    let sid_end = sid_start + open[sid_start..].find('"').unwrap();
    let sid = &open[sid_start..sid_end];

    let step1 = ConsorsOfficeIpcRouter::dispatch_for_owner(
        "evaluate_sheet",
        &format!(
            r#"{{"sessionAction":"apply","session":"{sid}","changes":[{{"sheet":"Sheet1","cell":"A1","value":"123"}},{{"sheet":"Sheet1","cell":"B1","value":"=SUM(A1)"}}]}}"#
        ),
        "win-ct",
    )
    .unwrap();
    assert!(step1.contains(r#""cell":"B1","value":"123""#), "{step1}");

    let step2 = ConsorsOfficeIpcRouter::dispatch_for_owner(
        "evaluate_sheet",
        &format!(
            r#"{{"sessionAction":"apply","session":"{sid}","changes":[{{"sheet":"Sheet1","cell":"A1","value":"123","t":"s"}}]}}"#
        ),
        "win-ct",
    )
    .unwrap();
    assert!(step2.contains(r#""cell":"B1","value":"0""#), "{step2}");

    // 3. Structured save -> decode round-trip across xlsx, ods, xls preserves `t:"s"`.
    for fmt in ["xlsx", "ods", "xls"] {
        let save = ConsorsOfficeIpcRouter::dispatch(
            "convert_document_format",
            &format!(
                r##"{{"sourceFormat":"xlsx","targetFormat":"{fmt}","forSave":true,"sheets":[{{"name":"Sheet1","cells":[{{"ref":"A1","raw":"123","t":"s"}},{{"ref":"A2","raw":"=1+1","t":"s"}},{{"ref":"A3","raw":"TRUE"}},{{"ref":"A4","raw":"#N/A"}}]}}]}}"##
            ),
        )
        .unwrap();
        let marker = "\"convertedBase64\":\"";
        let start = save.find(marker).unwrap() + marker.len();
        let b64 = &save[start..start + save[start..].find('"').unwrap()];
        let reopen = ConsorsOfficeIpcRouter::dispatch(
            "convert_document_format",
            &format!(r#"{{"action":"decode","fileName":"book.{fmt}","sourceBase64":"{b64}"}}"#),
        )
        .unwrap();
        assert!(
            reopen.contains(r#"{"ref":"A1","raw":"123","t":"s"}"#),
            "{fmt}: {reopen}"
        );
        assert!(
            reopen.contains(r#"{"ref":"A2","raw":"=1+1","t":"s"}"#),
            "{fmt}: {reopen}"
        );
        assert!(
            reopen.contains(r#"{"ref":"A3","raw":"TRUE"}"#),
            "{fmt}: {reopen}"
        );
        assert!(
            reopen.contains(r##"{"ref":"A4","raw":"#N/A"}"##),
            "{fmt}: {reopen}"
        );
    }

    // 4. Hostile `"t"` tags fail closed with InvalidArgument across every IPC entry point.
    for bad in [
        r#"{"sheet":"Sheet1","targets":[{"cell":"A1"}],"cells":[{"cell":"A1","value":"1","t":"bogus"}]}"#,
        r#"{"sheet":"Sheet1","targets":[{"cell":"A1"}],"cells":[{"cell":"A1","value":"1","t":123}]}"#,
        r#"{"sheet":"Sheet1","targets":[{"cell":"A1"}],"cells":[{"cell":"A1","value":"1","t":""}]}"#,
    ] {
        assert!(
            matches!(
                ConsorsOfficeIpcRouter::dispatch("evaluate_sheet", bad),
                Err(ConsorsOfficeError::InvalidArgument(_))
            ),
            "{bad}"
        );
    }
    let bad_session = format!(
        r#"{{"sessionAction":"apply","session":"{sid}","changes":[{{"sheet":"Sheet1","cell":"A1","value":"1","t":"evil"}}]}}"#
    );
    assert!(matches!(
        ConsorsOfficeIpcRouter::dispatch_for_owner("evaluate_sheet", &bad_session, "win-ct"),
        Err(ConsorsOfficeError::InvalidArgument(_))
    ));
    let bad_save = r#"{"sourceFormat":"xlsx","targetFormat":"xlsx","sheets":[{"name":"Sheet1","cells":[{"ref":"A1","raw":"1","t":"evil"}]}]}"#;
    assert!(matches!(
        ConsorsOfficeIpcRouter::dispatch("convert_document_format", bad_save),
        Err(ConsorsOfficeError::InvalidArgument(_))
    ));

    let _ = ConsorsOfficeIpcRouter::dispatch_for_owner(
        "evaluate_sheet",
        &format!(r#"{{"sessionAction":"close","session":"{sid}"}}"#),
        "win-ct",
    );
}
