//! End-to-end subprocess integration test for `consorsoffice-app --mcp` (PD-540).
//!
//! Spawns the real compiled `consorsoffice-app` binary over OS stdin/stdout pipes and exercises
//! all 7 shared MCP tools (`inspect_document`, `read_doc_blocks`, `read_sheet_range`,
//! `find_sheet_cells`, `search_pdf_pages`, `read_slides`, `read_base_records`), JSON Schema
//! rejection, and `--allowed-root` confinement.

use std::fs;
use std::io::Write;
use std::path::PathBuf;
use std::process::{Command, Stdio};
use std::time::{SystemTime, UNIX_EPOCH};

use consorsoffice_app::ConsorsOfficeIpcRouter;
use serde_json::{json, Value};

fn temp_dir(tag: &str) -> PathBuf {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_nanos();
    let dir = std::env::temp_dir().join(format!(
        "consorsoffice-mcp-e2e-{tag}-{}-{nanos}",
        std::process::id()
    ));
    fs::create_dir_all(&dir).unwrap();
    dir
}

fn convert_bytes(payload: &str) -> Vec<u8> {
    let raw = ConsorsOfficeIpcRouter::dispatch("convert_document_format", payload).unwrap();
    let parsed: Value = serde_json::from_str(&raw).unwrap();
    let b64 = parsed["convertedBase64"].as_str().unwrap();
    ConsorsOfficeIpcRouter::decode_base64(b64).unwrap()
}

#[test]
fn real_mcp_subprocess_executes_all_seven_tools_and_enforces_schema_and_root() {
    let dir = temp_dir("all-tools");
    let outside = temp_dir("outside");

    let doc_path = dir.join("note.md");
    fs::write(&doc_path, "# 보고서\n\n첫째 문단\n\n둘째 문단\n").unwrap();

    let csv_path = dir.join("budget.csv");
    fs::write(&csv_path, "Item,Cost\nServer,4200\nStorage,1800\n").unwrap();

    let pdf_bytes = convert_bytes(
        r#"{"sourceFormat":"pdf","targetFormat":"pdf","title":"계획서","blocks":[{"type":"paragraph","runs":[{"text":"분기 목표 달성 전략"}]}]}"#,
    );
    let pdf_path = dir.join("plan.pdf");
    fs::write(&pdf_path, &pdf_bytes).unwrap();

    let pptx_bytes = convert_bytes(
        r#"{"sourceFormat":"pptx","targetFormat":"pptx","title":"발표","slides":[{"title":"개요","bullets":["핵심 지표","일정"],"notes":"발표자 노트 1"},{"title":"마무리","bullets":["질의응답"],"notes":""}]}"#,
    );
    let pptx_path = dir.join("deck.pptx");
    fs::write(&pptx_path, &pptx_bytes).unwrap();

    let base_path = dir.join("tasks.json");
    fs::write(
        &base_path,
        json!({
            "records": [
                { "id": "r1", "title": "보안 점검", "status": "진행 중" },
                { "id": "r2", "title": "릴리스 준비", "status": "완료" },
                { "id": "r3", "title": "보안 보고서", "status": "대기" }
            ]
        })
        .to_string(),
    )
    .unwrap();

    let secret_path = outside.join("secret.md");
    fs::write(&secret_path, "outside root").unwrap();

    let requests = [
        json!({
            "jsonrpc": "2.0",
            "id": 1,
            "method": "initialize",
            "params": { "protocolVersion": "2025-03-26", "clientInfo": { "name": "e2e", "version": "1.0" } }
        }),
        json!({ "jsonrpc": "2.0", "method": "notifications/initialized" }),
        json!({ "jsonrpc": "2.0", "id": 2, "method": "tools/list" }),
        json!({
            "jsonrpc": "2.0",
            "id": 3,
            "method": "tools/call",
            "params": { "name": "inspect_document", "arguments": { "path": doc_path.to_str().unwrap() } }
        }),
        json!({
            "jsonrpc": "2.0",
            "id": 4,
            "method": "tools/call",
            "params": { "name": "read_doc_blocks", "arguments": { "path": doc_path.to_str().unwrap(), "startIndex": 1, "endIndex": 2 } }
        }),
        json!({
            "jsonrpc": "2.0",
            "id": 5,
            "method": "tools/call",
            "params": { "name": "read_sheet_range", "arguments": { "path": csv_path.to_str().unwrap(), "range": "A1:B3" } }
        }),
        json!({
            "jsonrpc": "2.0",
            "id": 6,
            "method": "tools/call",
            "params": { "name": "find_sheet_cells", "arguments": { "path": csv_path.to_str().unwrap(), "query": "Storage" } }
        }),
        json!({
            "jsonrpc": "2.0",
            "id": 7,
            "method": "tools/call",
            "params": { "name": "search_pdf_pages", "arguments": { "path": pdf_path.to_str().unwrap(), "query": "전략" } }
        }),
        json!({
            "jsonrpc": "2.0",
            "id": 8,
            "method": "tools/call",
            "params": { "name": "read_slides", "arguments": { "path": pptx_path.to_str().unwrap(), "start": 0.0, "count": 2.0 } }
        }),
        json!({
            "jsonrpc": "2.0",
            "id": 9,
            "method": "tools/call",
            "params": { "name": "read_base_records", "arguments": { "path": base_path.to_str().unwrap(), "offset": 0, "limit": 10, "query": "보안" } }
        }),
        json!({
            "jsonrpc": "2.0",
            "id": 10,
            "method": "tools/call",
            "params": { "name": "inspect_document", "arguments": { "path": secret_path.to_str().unwrap() } }
        }),
        json!({
            "jsonrpc": "2.0",
            "id": 11,
            "method": "tools/call",
            "params": { "name": "read_doc_blocks", "arguments": { "path": doc_path.to_str().unwrap(), "startIndex": 1e30, "endIndex": 1e30 } }
        }),
    ];

    let mut child = Command::new(env!("CARGO_BIN_EXE_consorsoffice-app"))
        .arg("--mcp")
        .arg("--allowed-root")
        .arg(&dir)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .expect("spawn consorsoffice-app --mcp");

    {
        let stdin = child.stdin.as_mut().expect("child stdin");
        for req in &requests {
            writeln!(stdin, "{req}").unwrap();
        }
    }

    let output = child.wait_with_output().expect("wait consorsoffice-app");
    assert!(
        output.status.success(),
        "consorsoffice-app --mcp failed: stderr={}",
        String::from_utf8_lossy(&output.stderr)
    );

    let stdout = String::from_utf8(output.stdout).unwrap();
    let responses: Vec<Value> = stdout
        .lines()
        .map(|line| serde_json::from_str(line).expect("valid JSON-RPC response line"))
        .collect();
    // 12 messages - 1 notification = 11 responses
    assert_eq!(responses.len(), 11);

    // id 1: initialize
    assert_eq!(
        responses[0]["result"]["serverInfo"]["name"],
        "consorsoffice"
    );
    // id 2: tools/list has all 12 tools (7 original + 5 Phase 2 tools)
    assert_eq!(
        responses[1]["result"]["tools"].as_array().unwrap().len(),
        12
    );
    // id 3: inspect_document
    assert_eq!(responses[2]["result"]["isError"], false);
    assert!(responses[2]["result"]["content"][0]["text"]
        .as_str()
        .unwrap()
        .contains("\"kind\":\"document\""));
    // id 4: read_doc_blocks
    assert_eq!(responses[3]["result"]["isError"], false);
    assert!(responses[3]["result"]["content"][0]["text"]
        .as_str()
        .unwrap()
        .contains("첫째 문단"));
    // id 5: read_sheet_range
    assert_eq!(responses[4]["result"]["isError"], false);
    assert!(responses[4]["result"]["content"][0]["text"]
        .as_str()
        .unwrap()
        .contains("Server"));
    // id 6: find_sheet_cells
    assert_eq!(responses[5]["result"]["isError"], false);
    assert!(responses[5]["result"]["content"][0]["text"]
        .as_str()
        .unwrap()
        .contains("Storage"));
    // id 7: search_pdf_pages
    assert_eq!(responses[6]["result"]["isError"], false);
    let pdf_hit: Value = serde_json::from_str(
        responses[6]["result"]["content"][0]["text"]
            .as_str()
            .unwrap(),
    )
    .unwrap();
    assert_eq!(pdf_hit["matchCount"], json!(1));
    assert_eq!(pdf_hit["matches"][0]["page"], json!(1));
    // id 8: read_slides (with exact integral floats 0.0, 2.0)
    assert_eq!(responses[7]["result"]["isError"], false);
    let slide_res: Value = serde_json::from_str(
        responses[7]["result"]["content"][0]["text"]
            .as_str()
            .unwrap(),
    )
    .unwrap();
    assert_eq!(slide_res["totalSlides"], json!(2));
    assert_eq!(slide_res["slides"][0]["title"], json!("개요"));
    assert_eq!(slide_res["slides"][0]["notes"], json!("발표자 노트 1"));
    // id 9: read_base_records (filtered by "보안")
    assert_eq!(responses[8]["result"]["isError"], false);
    let base_res: Value = serde_json::from_str(
        responses[8]["result"]["content"][0]["text"]
            .as_str()
            .unwrap(),
    )
    .unwrap();
    assert_eq!(base_res["totalRecords"], json!(2));
    // id 10: outside allowed_root rejected
    assert_eq!(responses[9]["result"]["isError"], true);
    assert!(responses[9]["result"]["content"][0]["text"]
        .as_str()
        .unwrap()
        .contains("allowed-root"));
    // id 11: 1e30 rejected by JSON Schema validation (-32602)
    assert_eq!(responses[10]["error"]["code"], json!(-32602));

    let _ = fs::remove_dir_all(&dir);
    let _ = fs::remove_dir_all(&outside);
}
