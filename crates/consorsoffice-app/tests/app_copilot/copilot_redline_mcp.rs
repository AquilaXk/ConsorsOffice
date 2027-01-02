//! Phase 2 integration tests: deterministic redlining (DOCX/HWPX), 4 MiB SSE/stream cap alignment,
//! and 5-tool MCP expansion with Fail-Closed 3-way write gate (dry-run + HMAC approval token).

use std::fs;
use std::path::PathBuf;
use std::time::{SystemTime, UNIX_EPOCH};

use consorsoffice_app::cli_args::{parse_cli_args, CliCommand, CliError, McpArgs};
use consorsoffice_app::copilot::op_serialize::write_operation_json;
use consorsoffice_app::copilot::operations::validate_operations;
use consorsoffice_app::copilot::pii::PiiVault;
use consorsoffice_app::copilot::redline::{
    apply_doc_redline_to_rich_document, apply_doc_redlines_to_rich_document,
    apply_template_fields_to_rich_document,
};
use consorsoffice_app::copilot::sse::SseParser;
use consorsoffice_app::copilot::stream::StreamAssembler;
use consorsoffice_app::copilot::types::{
    parse_run_request, CopilotOperation, ProviderKind, MAX_LLM_RESPONSE_BYTES,
    MAX_LLM_STREAM_BYTES, MAX_SINGLE_OPERATION_BYTES,
};
use consorsoffice_app::mcp::{McpAccessPolicy, McpServer};
use consorsoffice_formats::{
    DecodedContent, DocumentFormat, RichBlock, RichCellParagraph, RichDocument, RichParagraph,
    RichRevision, RichRevisionKind, RichRun, RichSlide, RichSlideDeck, RichTable,
    SlideMasterLayout, StrictJsonValue, TableCellParagraphs, UniversalFormatConverter,
    ZipArchiveCodec, ZipSecurityPolicy, MAX_REVISIONS_PER_DOCUMENT,
};
use serde_json::{json, Value};

fn temp_dir(tag: &str) -> PathBuf {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_nanos();
    let dir = std::env::temp_dir().join(format!(
        "consorsoffice-p2-{tag}-{}-{nanos}",
        std::process::id()
    ));
    fs::create_dir_all(&dir).unwrap();
    dir
}

fn unpack_zip_text(bytes: &[u8], entry_path: &str) -> String {
    let entries = ZipArchiveCodec::unpack(bytes, &ZipSecurityPolicy::default()).unwrap();
    let data = entries
        .iter()
        .find(|e| e.path == entry_path)
        .map(|e| e.data.as_slice())
        .unwrap_or_else(|| panic!("missing zip part {entry_path}"));
    String::from_utf8(data.to_vec()).unwrap()
}

fn init_mcp_server(policy: McpAccessPolicy) -> McpServer {
    let mut server = McpServer::new(policy);
    let init = server
        .handle_message(&json!({
            "jsonrpc": "2.0",
            "id": 1,
            "method": "initialize",
            "params": { "protocolVersion": "2025-03-26" }
        }))
        .unwrap();
    assert!(init.get("result").is_some(), "{init}");
    server
}

fn call_tool(server: &mut McpServer, id: i64, name: &str, arguments: Value) -> Value {
    server
        .handle_message(&json!({
            "jsonrpc": "2.0",
            "id": id,
            "method": "tools/call",
            "params": {
                "name": name,
                "arguments": arguments
            }
        }))
        .unwrap()
}

fn make_contract_100_paragraphs() -> RichDocument {
    let mut blocks = Vec::with_capacity(102);
    blocks.push(RichBlock::Paragraph(Box::new(RichParagraph {
        heading_level: 1,
        runs: vec![RichRun::plain("제1장 서비스 공급 계약서")],
        ..RichParagraph::default()
    })));
    for i in 1..=100usize {
        let mut run = RichRun::plain(format!(
            "제{i}조 본 계약의 지급 기한은 청구일로부터 {days}일 이내로 하며 지연 이자는 연 6%로 한다.",
            days = 30 + (i % 15)
        ));
        if i % 10 == 0 {
            run.bold = true;
        }
        blocks.push(RichBlock::Paragraph(Box::new(RichParagraph {
            runs: vec![run],
            ..RichParagraph::default()
        })));
    }
    blocks.push(RichBlock::Table(RichTable::from(vec![
        vec!["항목".to_string(), "금액".to_string()],
        vec!["기본료".to_string(), "1,000,000원".to_string()],
    ])));
    RichDocument {
        title: "표준 계약서".to_string(),
        blocks,
        ..RichDocument::default()
    }
}

#[test]
fn redline_100_paragraph_contract_roundtrips_to_docx_and_hwpx() {
    let base_doc = make_contract_100_paragraphs();
    let redlines = vec![
        CopilotOperation::DocSuggestRedline {
            paragraph_index: 10,
            target_span: "40일 이내".to_string(),
            replacement: "15영업일 이내".to_string(),
            rationale_comment: Some("지급 기한을 표준 15영업일로 단축 제안".to_string()),
            author: Some("법무검토팀".to_string()),
        },
        CopilotOperation::DocSuggestRedline {
            paragraph_index: 85,
            target_span: "연 6%".to_string(),
            replacement: "연 12%".to_string(),
            rationale_comment: Some("상사법정이율 상향 반영".to_string()),
            author: Some("법무검토팀".to_string()),
        },
        CopilotOperation::DocAddComment {
            paragraph_index: 50,
            target_span: "지연 이자".to_string(),
            text: "세부 산정 기준 확인 필요".to_string(),
            author: Some("김변호사".to_string()),
        },
    ];

    // 1. Fresh DOCX + Phase 1 surgical round-trip DOCX
    let initial_docx =
        UniversalFormatConverter::encode_rich(&base_doc, DocumentFormat::Docx, None).unwrap();
    let decoded_initial =
        UniversalFormatConverter::decode_rich(&initial_docx, Some("contract.docx")).unwrap();
    let DecodedContent::Document(mut docx_doc) = decoded_initial.content else {
        panic!("expected DOCX document");
    };
    let summaries = apply_doc_redlines_to_rich_document(&mut docx_doc, &redlines).unwrap();
    assert_eq!(summaries.len(), 3);
    assert!(docx_doc.track_changes);

    let patched_docx =
        UniversalFormatConverter::encode_rich(&docx_doc, DocumentFormat::Docx, None).unwrap();
    let doc_xml = unpack_zip_text(&patched_docx, "word/document.xml");
    let comments_xml = unpack_zip_text(&patched_docx, "word/comments.xml");
    assert!(doc_xml.contains("<w:del "), "missing w:del in DOCX");
    assert!(doc_xml.contains("<w:ins "), "missing w:ins in DOCX");
    assert!(doc_xml.contains("40일 이내"));
    assert!(doc_xml.contains("15영업일 이내"));
    assert!(doc_xml.contains("<w:commentRangeStart "));
    assert!(doc_xml.contains("<w:commentRangeEnd "));
    assert!(doc_xml.contains("<w:commentReference "));
    assert!(comments_xml.contains("지급 기한을 표준 15영업일로 단축 제안"));
    assert!(comments_xml.contains("세부 산정 기준 확인 필요"));

    let redecoded_docx =
        UniversalFormatConverter::decode_rich(&patched_docx, Some("contract-redlined.docx"))
            .unwrap();
    let DecodedContent::Document(back_docx) = redecoded_docx.content else {
        panic!("expected redecoded DOCX");
    };
    assert_eq!(back_docx.blocks.len(), base_doc.blocks.len());
    assert!(back_docx.track_changes);
    assert_eq!(back_docx.comments.len(), 3);
    let RichBlock::Paragraph(p10) = &back_docx.blocks[10] else {
        panic!("expected paragraph 10");
    };
    assert!(p10.runs.iter().any(|r| {
        r.text == "40일 이내"
            && r.revision
                .as_ref()
                .is_some_and(|rev| rev.kind == RichRevisionKind::Delete)
    }));
    assert!(p10.runs.iter().any(|r| {
        r.text == "15영업일 이내"
            && r.revision
                .as_ref()
                .is_some_and(|rev| rev.kind == RichRevisionKind::Insert)
    }));

    // 2. HWPX KS X 6101 lossless round-trip
    let initial_hwpx =
        UniversalFormatConverter::encode_rich(&base_doc, DocumentFormat::Hwpx, None).unwrap();
    let decoded_hwpx =
        UniversalFormatConverter::decode_rich(&initial_hwpx, Some("contract.hwpx")).unwrap();
    let DecodedContent::Document(mut hwpx_doc) = decoded_hwpx.content else {
        panic!("expected HWPX document");
    };
    apply_doc_redlines_to_rich_document(&mut hwpx_doc, &redlines).unwrap();
    let patched_hwpx =
        UniversalFormatConverter::encode_rich(&hwpx_doc, DocumentFormat::Hwpx, None).unwrap();
    let header_xml = unpack_zip_text(&patched_hwpx, "Contents/header.xml");
    let section_xml = unpack_zip_text(&patched_hwpx, "Contents/section0.xml");
    assert!(header_xml.contains("<hh:trackChanges "), "{header_xml}");
    assert!(header_xml.contains("type=\"DELETE\""));
    assert!(header_xml.contains("type=\"INSERT\""));
    assert!(section_xml.contains("<hp:trackChangeBegin "));
    assert!(section_xml.contains("<hp:trackChangeEnd "));
    assert!(section_xml.contains("type=\"MEMO\""));

    let redecoded_hwpx =
        UniversalFormatConverter::decode_rich(&patched_hwpx, Some("contract-redlined.hwpx"))
            .unwrap();
    let DecodedContent::Document(back_hwpx) = redecoded_hwpx.content else {
        panic!("expected redecoded HWPX");
    };
    assert!(back_hwpx.track_changes);
    assert_eq!(back_hwpx.comments.len(), 3);

    // 3. Fail-Closed span checks: missing span, ambiguous span, non-paragraph block
    let mut err_doc = RichDocument {
        blocks: vec![RichBlock::Paragraph(Box::new(RichParagraph {
            runs: vec![RichRun::plain("중복 단어 그리고 중복 단어")],
            ..RichParagraph::default()
        }))],
        ..RichDocument::default()
    };
    assert!(apply_doc_redline_to_rich_document(
        &mut err_doc,
        &CopilotOperation::DocSuggestRedline {
            paragraph_index: 0,
            target_span: "없는 문구".to_string(),
            replacement: "수정".to_string(),
            rationale_comment: None,
            author: None,
        }
    )
    .is_err());
    assert!(apply_doc_redline_to_rich_document(
        &mut err_doc,
        &CopilotOperation::DocSuggestRedline {
            paragraph_index: 0,
            target_span: "중복 단어".to_string(),
            replacement: "수정".to_string(),
            rationale_comment: None,
            author: None,
        }
    )
    .is_err());
    assert!(apply_doc_redline_to_rich_document(
        &mut err_doc,
        &CopilotOperation::DocSuggestRedline {
            paragraph_index: 99,
            target_span: "중복".to_string(),
            replacement: "수정".to_string(),
            rationale_comment: None,
            author: None,
        }
    )
    .is_err());
}

#[test]
fn redline_and_comment_operations_validate_serialize_and_pii_roundtrip() {
    let raw_req = r#"{"action":"copilot_run","mode":"edit","module":"DOC","prompt":"계약 검토","selection":{"paragraphIndex":0},"provider":{"kind":"openai","baseUrl":"https://93.184.216.34/v1","model":"gpt-4o"},"context":{"doc":{"paragraphs":["연락처 kim@example.com 으로 통지한다.","중복 중복 문장"]}}}"#;
    let parsed_req = StrictJsonValue::parse(raw_req).unwrap();
    let req = parse_run_request(parsed_req.as_object().unwrap()).unwrap();

    let ops_json = StrictJsonValue::parse(
        r#"[
            {"kind":"doc.suggest_redline","paragraphIndex":0,"targetSpan":"kim@example.com","replacement":"legal@example.com","rationaleComment":"담당자 변경(010-1234-5678)","author":"park@example.com"},
            {"kind":"doc.add_comment","paragraphIndex":0,"targetSpan":"통지한다","text":"회신처 kim@example.com 확인","author":"park@example.com"},
            {"kind":"doc.suggest_redline","paragraphIndex":1,"targetSpan":"중복","replacement":"유일"},
            {"kind":"doc.suggest_redline","paragraphIndex":0,"targetSpan":"없는구간","replacement":"교체"}
        ]"#,
    )
    .unwrap();
    let validated = validate_operations(&req, ops_json.as_array().unwrap());
    assert_eq!(
        validated.operations.len(),
        2,
        "{:?}",
        validated.dropped_reasons
    );
    assert_eq!(validated.dropped, 2);
    assert!(validated
        .dropped_reasons
        .iter()
        .any(|r| r.contains("모호합니다")));
    assert!(validated
        .dropped_reasons
        .iter()
        .any(|r| r.contains("일치하지 않습니다")));

    let mut ser = String::new();
    write_operation_json(&mut ser, &validated.operations[0]);
    assert!(ser.contains(r#""kind":"doc.suggest_redline""#), "{ser}");
    assert!(ser.contains(r#""paragraphIndex":0"#), "{ser}");
    assert!(ser.contains(r#""rationaleComment":"#), "{ser}");

    let mut ser_comment = String::new();
    write_operation_json(&mut ser_comment, &validated.operations[1]);
    assert!(
        ser_comment.contains(r#""kind":"doc.add_comment""#),
        "{ser_comment}"
    );

    // PiiVault symmetric redact & restore across all redline & comment fields
    let mut vault = PiiVault::new();
    let mut redline_op = validated.operations[0].clone();
    vault.redact_operation(&mut redline_op);
    if let CopilotOperation::DocSuggestRedline {
        ref target_span,
        ref replacement,
        ref rationale_comment,
        ref author,
        ..
    } = redline_op
    {
        assert!(!target_span.contains("kim@example.com"));
        assert!(!replacement.contains("legal@example.com"));
        assert!(!rationale_comment
            .as_deref()
            .unwrap()
            .contains("010-1234-5678"));
        assert!(!author.as_deref().unwrap().contains("park@example.com"));
    } else {
        panic!("expected DocSuggestRedline");
    }
    vault.restore_operation(&mut redline_op);
    assert_eq!(redline_op, validated.operations[0]);

    let mut comment_op = validated.operations[1].clone();
    vault.redact_operation(&mut comment_op);
    if let CopilotOperation::DocAddComment {
        ref text,
        ref author,
        ..
    } = comment_op
    {
        assert!(!text.contains("kim@example.com"));
        assert!(!author.as_deref().unwrap().contains("park@example.com"));
    } else {
        panic!("expected DocAddComment");
    }
    vault.restore_operation(&mut comment_op);
    assert_eq!(comment_op, validated.operations[1]);
}

#[test]
fn streaming_assembler_and_sse_allow_4_mib_and_fail_closed_above() {
    // 1. SSE accumulation > 512 KiB (~700 KiB) passes without premature 512 KiB truncation.
    let mut asm = StreamAssembler::new(ProviderKind::OpenAi);
    let chunk_text = "a".repeat(64 * 1024);
    let frame =
        format!("data: {{\"choices\":[{{\"delta\":{{\"content\":\"{chunk_text}\"}}}}]}}\n\n");
    for _ in 0..11 {
        asm.feed(frame.as_bytes());
        assert!(asm.failure().is_none(), "{:?}", asm.failure());
    }
    asm.feed(
        b"data: {\"choices\":[{\"delta\":{},\"finish_reason\":\"stop\"}]}\n\ndata: [DONE]\n\n",
    );
    let out = asm.finish_outcome("").unwrap();
    assert_eq!(out.content.len(), 11 * 64 * 1024);
    assert!(out.content.len() > MAX_LLM_RESPONSE_BYTES);

    // 2. Single SSE event > 512 KiB (up to 4 MiB) passes in SseParser::new(), while > 4 MiB fails closed.
    let mut parser = SseParser::new();
    let big_ok = format!("data: {}\n\n", "x".repeat(MAX_LLM_RESPONSE_BYTES + 4096));
    let mut got = Vec::new();
    parser
        .push(big_ok.as_bytes(), |m| {
            got.push(m.data.len());
            true
        })
        .unwrap();
    assert_eq!(got, vec![MAX_LLM_RESPONSE_BYTES + 4096]);

    let mut over_parser = SseParser::new();
    let too_big = format!("data: {}\n\n", "x".repeat(MAX_LLM_STREAM_BYTES + 128));
    assert!(over_parser.push(too_big.as_bytes(), |_| true).is_err());

    // 3. StreamAssembler > 4 MiB fails closed.
    let mut over_asm = StreamAssembler::new(ProviderKind::OpenAi);
    let piece = "b".repeat(256 * 1024);
    let over_frame =
        format!("data: {{\"choices\":[{{\"delta\":{{\"content\":\"{piece}\"}}}}]}}\n\n");
    for _ in 0..18 {
        over_asm.feed(over_frame.as_bytes());
        if over_asm.failure().is_some() {
            break;
        }
    }
    assert!(
        over_asm.failure().is_some_and(|msg| msg.contains("4 MiB")),
        "{:?}",
        over_asm.failure()
    );

    // 4. Individual operation JSON size ceiling stays bounded even with 4 MiB streams.
    let raw_req = r#"{"action":"copilot_run","mode":"edit","module":"DOC","prompt":"추가","selection":{},"provider":{"kind":"openai","baseUrl":"https://93.184.216.34/v1","model":"gpt-4o"},"context":{"doc":{"paragraphs":["본문"]}}}"#;
    let parsed_req = StrictJsonValue::parse(raw_req).unwrap();
    let req = parse_run_request(parsed_req.as_object().unwrap()).unwrap();
    let huge_text = "z".repeat(MAX_SINGLE_OPERATION_BYTES + 1024);
    let huge_op = StrictJsonValue::Object(vec![
        (
            "kind".to_string(),
            StrictJsonValue::Str("doc.append".to_string()),
        ),
        ("text".to_string(), StrictJsonValue::Str(huge_text)),
    ]);
    let validated = validate_operations(&req, &[huge_op]);
    assert_eq!(validated.operations.len(), 0);
    assert_eq!(validated.dropped, 1);
}

#[test]
fn mcp_read_tools_outline_range_and_layout_lint() {
    let dir = temp_dir("mcp-read");
    let docx_path = dir.join("guide.docx");
    let doc = RichDocument {
        title: "운영 가이드".to_string(),
        blocks: vec![
            RichBlock::Paragraph(Box::new(RichParagraph {
                heading_level: 1,
                runs: vec![RichRun::plain("1. 개요")],
                ..RichParagraph::default()
            })),
            RichBlock::Paragraph(Box::new(RichParagraph {
                runs: vec![RichRun::plain("첫 번째 본문 {{company_name}} 입니다.")],
                ..RichParagraph::default()
            })),
            RichBlock::Paragraph(Box::new(RichParagraph {
                heading_level: 2,
                runs: vec![RichRun::plain("1.1 세부 절차")],
                ..RichParagraph::default()
            })),
            RichBlock::Table(RichTable::from(vec![
                vec!["단계".to_string(), "담당".to_string()],
                vec!["검토".to_string(), "법무팀".to_string()],
            ])),
            RichBlock::Paragraph(Box::new(RichParagraph {
                runs: vec![RichRun::plain("마지막 문단입니다.")],
                ..RichParagraph::default()
            })),
        ],
        ..RichDocument::default()
    };
    let docx_bytes =
        UniversalFormatConverter::encode_rich(&doc, DocumentFormat::Docx, None).unwrap();
    fs::write(&docx_path, docx_bytes).unwrap();

    let pptx_path = dir.join("deck.pptx");
    let deck = RichSlideDeck {
        slides: vec![
            RichSlide {
                title: "분기 보고".to_string(),
                bullets: vec!["매출 20% 성장".to_string()],
                layout: SlideMasterLayout::TitleAndContent,
                ..RichSlide::default()
            },
            RichSlide {
                title: String::new(),
                bullets: Vec::new(),
                layout: SlideMasterLayout::TitleAndContent,
                ..RichSlide::default()
            },
        ],
        ..RichSlideDeck::default()
    };
    let (pptx_bytes, _) =
        UniversalFormatConverter::encode_rich_slides_with_warnings(&deck, DocumentFormat::Pptx)
            .unwrap();
    fs::write(&pptx_path, pptx_bytes).unwrap();

    let mut server = init_mcp_server(McpAccessPolicy {
        pinned_document: None,
        allowed_root: Some(dir.clone()),
        allow_write: false,
    });

    // Check tools/list exposes all 12 tools with dynamic per-tool annotations
    let listed = server
        .handle_message(&json!({ "jsonrpc": "2.0", "id": 2, "method": "tools/list" }))
        .unwrap();
    let tools = listed["result"]["tools"].as_array().unwrap();
    assert_eq!(tools.len(), 12, "{tools:?}");
    let find_tool = |name: &str| tools.iter().find(|t| t["name"] == name).unwrap();
    assert_eq!(
        find_tool("list_outline")["annotations"]["readOnlyHint"],
        true
    );
    assert_eq!(find_tool("read_range")["annotations"]["readOnlyHint"], true);
    assert_eq!(
        find_tool("run_layout_lint")["annotations"]["readOnlyHint"],
        true
    );
    assert_eq!(
        find_tool("suggest_redlines")["annotations"]["readOnlyHint"],
        false
    );
    assert_eq!(
        find_tool("fill_template_fields")["annotations"]["readOnlyHint"],
        false
    );

    // 1. list_outline on DOCX
    let outline_res = call_tool(
        &mut server,
        3,
        "list_outline",
        json!({ "path": docx_path.to_str().unwrap() }),
    );
    assert_eq!(outline_res["result"]["isError"], false, "{outline_res}");
    let outline: Value = serde_json::from_str(
        outline_res["result"]["content"][0]["text"]
            .as_str()
            .unwrap(),
    )
    .unwrap();
    let items = outline["items"].as_array().unwrap();
    assert_eq!(items.len(), 3, "2 headings + 1 table: {outline}");
    assert_eq!(items[0]["kind"], "heading");
    assert_eq!(items[0]["level"], 1);
    assert_eq!(items[2]["kind"], "table");

    // 2. read_range pagination on DOCX
    let page1_res = call_tool(
        &mut server,
        4,
        "read_range",
        json!({ "path": docx_path.to_str().unwrap(), "start": 0, "limit": 2 }),
    );
    assert_eq!(page1_res["result"]["isError"], false, "{page1_res}");
    let page1: Value =
        serde_json::from_str(page1_res["result"]["content"][0]["text"].as_str().unwrap()).unwrap();
    assert_eq!(page1["total"], 5);
    assert_eq!(page1["items"].as_array().unwrap().len(), 2);
    assert_eq!(page1["has_more"], true);
    assert_eq!(page1["next_start"], 2);

    let page2_res = call_tool(
        &mut server,
        5,
        "read_range",
        json!({ "path": docx_path.to_str().unwrap(), "start": 2, "limit": 10 }),
    );
    let page2: Value =
        serde_json::from_str(page2_res["result"]["content"][0]["text"].as_str().unwrap()).unwrap();
    assert_eq!(page2["items"].as_array().unwrap().len(), 3);
    assert_eq!(page2["has_more"], false);
    assert_eq!(page2["next_start"], Value::Null);

    // 3. run_layout_lint on DOCX (detects unfilled {{company_name}}) and PPTX (detects empty slide 2)
    let doc_lint_res = call_tool(
        &mut server,
        6,
        "run_layout_lint",
        json!({ "path": docx_path.to_str().unwrap() }),
    );
    assert_eq!(doc_lint_res["result"]["isError"], false, "{doc_lint_res}");
    let doc_lint: Value = serde_json::from_str(
        doc_lint_res["result"]["content"][0]["text"]
            .as_str()
            .unwrap(),
    )
    .unwrap();
    assert!(doc_lint["issueCount"].as_u64().unwrap() >= 1, "{doc_lint}");

    let ppt_lint_res = call_tool(
        &mut server,
        7,
        "run_layout_lint",
        json!({ "path": pptx_path.to_str().unwrap() }),
    );
    assert_eq!(ppt_lint_res["result"]["isError"], false, "{ppt_lint_res}");
    let ppt_lint: Value = serde_json::from_str(
        ppt_lint_res["result"]["content"][0]["text"]
            .as_str()
            .unwrap(),
    )
    .unwrap();
    assert!(
        ppt_lint["emptyPlaceholderCount"].as_u64().unwrap() >= 1,
        "{ppt_lint}"
    );

    // 4. run_layout_lint with onnara_preflight: true flags non-embedded font & 16-row table without header_rows
    let onnara_docx = dir.join("onnara-check.docx");
    let mut table_rows = Vec::new();
    for r in 0..16 {
        table_rows.push(vec![format!("항목 {r}"), format!("금액 {r}")]);
    }
    let onnara_doc = RichDocument {
        title: "온나라검증".to_string(),
        blocks: vec![
            RichBlock::Paragraph(Box::new(RichParagraph {
                runs: vec![RichRun {
                    text: "커스텀 글꼴 테스트".to_string(),
                    font: Some("CustomAgencyDisplay".to_string()),
                    ..RichRun::default()
                }],
                ..RichParagraph::default()
            })),
            RichBlock::Table(RichTable::new(table_rows)),
        ],
        ..RichDocument::default()
    };
    fs::write(
        &onnara_docx,
        UniversalFormatConverter::encode_rich(&onnara_doc, DocumentFormat::Docx, None).unwrap(),
    )
    .unwrap();
    let onnara_res = call_tool(
        &mut server,
        8,
        "run_layout_lint",
        json!({ "path": onnara_docx.to_str().unwrap(), "onnara_preflight": true }),
    );
    assert_eq!(onnara_res["result"]["isError"], false, "{onnara_res}");
    let onnara_json: Value =
        serde_json::from_str(onnara_res["result"]["content"][0]["text"].as_str().unwrap()).unwrap();
    let pf = &onnara_json["onnaraPreflight"];
    assert_eq!(pf["ok"], false, "{onnara_json}");
    assert_eq!(pf["attachmentBudgetExceeded"], false, "{onnara_json}");
    assert_eq!(
        pf["nonEmbeddedFonts"],
        json!(["CustomAgencyDisplay"]),
        "{onnara_json}"
    );
    assert_eq!(pf["missingRepeatHeaderTables"], json!([1]), "{onnara_json}");

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn mcp_suggest_redlines_enforces_three_way_gate_and_writes_docx_and_hwpx() {
    // Verify CLI flag parsing for --allow-write
    assert_eq!(
        parse_cli_args(&["--mcp", "--allow-write"]),
        Ok(CliCommand::Mcp(McpArgs {
            document: None,
            allowed_root: None,
            allow_write: true,
        }))
    );
    assert_eq!(
        parse_cli_args(&["--allow-write"]),
        Err(CliError::McpModifierWithoutTarget(
            "--allow-write".to_string()
        ))
    );

    let dir = temp_dir("mcp-redline");
    let docx_in = dir.join("msa.docx");
    let docx_out = dir.join("msa-redlined.docx");
    let hwpx_in = dir.join("msa.hwpx");
    let hwpx_out = dir.join("msa-redlined.hwpx");

    let doc = RichDocument {
        title: "MSA".to_string(),
        blocks: vec![RichBlock::Paragraph(Box::new(RichParagraph {
            runs: vec![RichRun::plain("손해배상 상한은 총 계약금액의 100%로 한다.")],
            ..RichParagraph::default()
        }))],
        ..RichDocument::default()
    };
    let docx_bytes =
        UniversalFormatConverter::encode_rich(&doc, DocumentFormat::Docx, None).unwrap();
    fs::write(&docx_in, &docx_bytes).unwrap();
    let hwpx_bytes =
        UniversalFormatConverter::encode_rich(&doc, DocumentFormat::Hwpx, None).unwrap();
    fs::write(&hwpx_in, &hwpx_bytes).unwrap();

    let ops = json!([{
        "paragraph_index": 0,
        "target_span": "100%",
        "replacement": "50%",
        "rationale_comment": "배상 한도 조정 제안",
        "author": "법무팀"
    }]);

    // 1. Read-only server (--allow-write=false): dry_run works, write rejected!
    let mut ro_server = init_mcp_server(McpAccessPolicy {
        pinned_document: None,
        allowed_root: Some(dir.clone()),
        allow_write: false,
    });
    let dry_res = call_tool(
        &mut ro_server,
        2,
        "suggest_redlines",
        json!({
            "path": docx_in.to_str().unwrap(),
            "output_path": docx_out.to_str().unwrap(),
            "operations": ops
        }),
    );
    assert_eq!(dry_res["result"]["isError"], false, "{dry_res}");
    let dry_body: Value =
        serde_json::from_str(dry_res["result"]["content"][0]["text"].as_str().unwrap()).unwrap();
    assert_eq!(dry_body["status"], "dry_run");
    assert_eq!(dry_body["applied"], false);
    assert!(!docx_out.exists(), "dry_run must not write output file");
    let ro_token = dry_body["approvalToken"].as_str().unwrap().to_string();
    assert!(ro_token.len() >= 32);

    let blocked_write = call_tool(
        &mut ro_server,
        3,
        "suggest_redlines",
        json!({
            "path": docx_in.to_str().unwrap(),
            "output_path": docx_out.to_str().unwrap(),
            "operations": ops,
            "dry_run": false,
            "approval_token": ro_token
        }),
    );
    assert_eq!(blocked_write["result"]["isError"], true);
    assert!(blocked_write["result"]["content"][0]["text"]
        .as_str()
        .unwrap()
        .contains("--allow-write"));
    assert!(!docx_out.exists());

    // 2. Write-enabled server (--allow-write=true)
    let mut rw_server = init_mcp_server(McpAccessPolicy {
        pinned_document: None,
        allowed_root: Some(dir.clone()),
        allow_write: true,
    });

    // Wrong token rejected
    let bad_tok = call_tool(
        &mut rw_server,
        4,
        "suggest_redlines",
        json!({
            "path": docx_in.to_str().unwrap(),
            "output_path": docx_out.to_str().unwrap(),
            "operations": ops,
            "dry_run": false,
            "approval_token": "00000000000000000000000000000000"
        }),
    );
    assert_eq!(bad_tok["result"]["isError"], true);
    assert!(!docx_out.exists());

    // In-place overwrite rejected (even on dry_run!)
    let overwrite = call_tool(
        &mut rw_server,
        5,
        "suggest_redlines",
        json!({
            "path": docx_in.to_str().unwrap(),
            "output_path": docx_in.to_str().unwrap(),
            "operations": ops,
            "dry_run": true
        }),
    );
    assert_eq!(overwrite["result"]["isError"], true);

    // Path traversal rejected
    let traversal = call_tool(
        &mut rw_server,
        6,
        "suggest_redlines",
        json!({
            "path": docx_in.to_str().unwrap(),
            "output_path": dir.join("../escape.docx").to_str().unwrap(),
            "operations": ops,
            "dry_run": true
        }),
    );
    assert_eq!(traversal["result"]["isError"], true);

    // Valid dry-run -> apply for DOCX
    let rw_dry_docx = call_tool(
        &mut rw_server,
        7,
        "suggest_redlines",
        json!({
            "path": docx_in.to_str().unwrap(),
            "output_path": docx_out.to_str().unwrap(),
            "operations": ops
        }),
    );
    let rw_dry_docx_body: Value = serde_json::from_str(
        rw_dry_docx["result"]["content"][0]["text"]
            .as_str()
            .unwrap(),
    )
    .unwrap();
    let docx_token = rw_dry_docx_body["approvalToken"].as_str().unwrap();

    let apply_docx = call_tool(
        &mut rw_server,
        8,
        "suggest_redlines",
        json!({
            "path": docx_in.to_str().unwrap(),
            "output_path": docx_out.to_str().unwrap(),
            "operations": ops,
            "dry_run": false,
            "approval_token": docx_token
        }),
    );
    assert_eq!(apply_docx["result"]["isError"], false, "{apply_docx}");
    assert!(docx_out.exists());
    assert_eq!(fs::read(&docx_in).unwrap(), docx_bytes, "input untouched");
    let out_docx_xml = unpack_zip_text(&fs::read(&docx_out).unwrap(), "word/document.xml");
    assert!(out_docx_xml.contains("<w:del "));
    assert!(out_docx_xml.contains("<w:ins "));
    assert!(out_docx_xml.contains("50%"));

    // Valid dry-run -> apply for HWPX
    let rw_dry_hwpx = call_tool(
        &mut rw_server,
        9,
        "suggest_redlines",
        json!({
            "path": hwpx_in.to_str().unwrap(),
            "output_path": hwpx_out.to_str().unwrap(),
            "operations": ops
        }),
    );
    let rw_dry_hwpx_body: Value = serde_json::from_str(
        rw_dry_hwpx["result"]["content"][0]["text"]
            .as_str()
            .unwrap(),
    )
    .unwrap();
    let hwpx_token = rw_dry_hwpx_body["approvalToken"].as_str().unwrap();

    let apply_hwpx = call_tool(
        &mut rw_server,
        10,
        "suggest_redlines",
        json!({
            "path": hwpx_in.to_str().unwrap(),
            "output_path": hwpx_out.to_str().unwrap(),
            "operations": ops,
            "dry_run": false,
            "approval_token": hwpx_token
        }),
    );
    assert_eq!(apply_hwpx["result"]["isError"], false, "{apply_hwpx}");
    assert!(hwpx_out.exists());
    let out_hwpx_sec = unpack_zip_text(&fs::read(&hwpx_out).unwrap(), "Contents/section0.xml");
    assert!(out_hwpx_sec.contains("<hp:trackChangeBegin "));
    assert!(out_hwpx_sec.contains("type=\"MEMO\""));

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn mcp_fill_template_fields_fills_placeholders_and_hwpx_click_here_with_gate() {
    let dir = temp_dir("mcp-template");
    let docx_in = dir.join("tpl.docx");
    let docx_out = dir.join("tpl-filled.docx");
    let hwpx_in = dir.join("tpl.hwpx");
    let hwpx_out = dir.join("tpl-filled.hwpx");

    let docx_doc = RichDocument {
        title: "템플릿".to_string(),
        blocks: vec![RichBlock::Paragraph(Box::new(RichParagraph {
            runs: vec![
                RichRun::plain("수신: "),
                RichRun {
                    text: "{{company}}".to_string(),
                    bold: true,
                    ..RichRun::default()
                },
                RichRun::plain(" / 작성일: {{"),
                RichRun::plain("date"),
                RichRun::plain("}}"),
            ],
            ..RichParagraph::default()
        }))],
        ..RichDocument::default()
    };
    fs::write(
        &docx_in,
        UniversalFormatConverter::encode_rich(&docx_doc, DocumentFormat::Docx, None).unwrap(),
    )
    .unwrap();

    let hwpx_doc = RichDocument {
        title: "신청서".to_string(),
        blocks: vec![RichBlock::Paragraph(Box::new(RichParagraph {
            runs: vec![
                RichRun::plain("신청인: "),
                RichRun {
                    text: "이름 입력".to_string(),
                    bold: true,
                    field_code: Some("CLICK_HERE 성명".to_string()),
                    ..RichRun::default()
                },
                RichRun::plain(" / 일자: "),
                RichRun {
                    text: String::new(),
                    field_code: Some("CLICK_HERE 날짜".to_string()),
                    ..RichRun::default()
                },
                RichRun::plain(" / 소속: {{dept}}"),
            ],
            ..RichParagraph::default()
        }))],
        ..RichDocument::default()
    };
    fs::write(
        &hwpx_in,
        UniversalFormatConverter::encode_rich(&hwpx_doc, DocumentFormat::Hwpx, None).unwrap(),
    )
    .unwrap();

    let mut server = init_mcp_server(McpAccessPolicy {
        pinned_document: None,
        allowed_root: Some(dir.clone()),
        allow_write: true,
    });

    // DOCX mustache fill (including split run {{date}})
    let docx_fields = json!({ "company": "콘소시오 주식회사", "date": "2026-12-27" });
    let dry_docx = call_tool(
        &mut server,
        2,
        "fill_template_fields",
        json!({
            "path": docx_in.to_str().unwrap(),
            "output_path": docx_out.to_str().unwrap(),
            "fields": docx_fields
        }),
    );
    assert_eq!(dry_docx["result"]["isError"], false, "{dry_docx}");
    let dry_docx_body: Value =
        serde_json::from_str(dry_docx["result"]["content"][0]["text"].as_str().unwrap()).unwrap();
    assert_eq!(dry_docx_body["applied"], false);
    assert_eq!(dry_docx_body["matchedCount"], 2);
    let docx_tok = dry_docx_body["approvalToken"].as_str().unwrap();

    let apply_docx = call_tool(
        &mut server,
        3,
        "fill_template_fields",
        json!({
            "path": docx_in.to_str().unwrap(),
            "output_path": docx_out.to_str().unwrap(),
            "fields": docx_fields,
            "dry_run": false,
            "approval_token": docx_tok
        }),
    );
    assert_eq!(apply_docx["result"]["isError"], false, "{apply_docx}");
    let decoded_docx = UniversalFormatConverter::decode_rich(
        &fs::read(&docx_out).unwrap(),
        Some("tpl-filled.docx"),
    )
    .unwrap();
    let DecodedContent::Document(filled_docx) = decoded_docx.content else {
        panic!("expected DOCX");
    };
    let RichBlock::Paragraph(p0) = &filled_docx.blocks[0] else {
        panic!("expected paragraph");
    };
    assert_eq!(
        p0.plain_text(),
        "수신: 콘소시오 주식회사 / 작성일: 2026-12-27"
    );
    assert!(p0
        .runs
        .iter()
        .any(|r| r.text == "콘소시오 주식회사" && r.bold));

    // HWPX CLICK_HERE (both styled & empty) + {{dept}} fill
    let hwpx_fields = json!({ "성명": "홍길동", "날짜": "2026-12-27", "dept": "기획실" });
    let dry_hwpx = call_tool(
        &mut server,
        4,
        "fill_template_fields",
        json!({
            "path": hwpx_in.to_str().unwrap(),
            "output_path": hwpx_out.to_str().unwrap(),
            "fields": hwpx_fields
        }),
    );
    assert_eq!(dry_hwpx["result"]["isError"], false, "{dry_hwpx}");
    let dry_hwpx_body: Value =
        serde_json::from_str(dry_hwpx["result"]["content"][0]["text"].as_str().unwrap()).unwrap();
    assert_eq!(dry_hwpx_body["matchedCount"], 3);
    let hwpx_tok = dry_hwpx_body["approvalToken"].as_str().unwrap();

    let apply_hwpx = call_tool(
        &mut server,
        5,
        "fill_template_fields",
        json!({
            "path": hwpx_in.to_str().unwrap(),
            "output_path": hwpx_out.to_str().unwrap(),
            "fields": hwpx_fields,
            "dry_run": false,
            "approval_token": hwpx_tok
        }),
    );
    assert_eq!(apply_hwpx["result"]["isError"], false, "{apply_hwpx}");
    let decoded_hwpx = UniversalFormatConverter::decode_rich(
        &fs::read(&hwpx_out).unwrap(),
        Some("tpl-filled.hwpx"),
    )
    .unwrap();
    let DecodedContent::Document(filled_hwpx) = decoded_hwpx.content else {
        panic!("expected HWPX");
    };
    let RichBlock::Paragraph(hp0) = &filled_hwpx.blocks[0] else {
        panic!("expected paragraph");
    };
    assert_eq!(
        hp0.plain_text(),
        "신청인: 홍길동 / 일자: 2026-12-27 / 소속: 기획실"
    );
    assert!(hp0.runs.iter().any(|r| {
        r.text == "홍길동" && r.bold && r.field_code.as_deref() == Some("CLICK_HERE 성명")
    }));
    assert!(hp0.runs.iter().any(|r| {
        r.text == "2026-12-27" && r.field_code.as_deref() == Some("CLICK_HERE 날짜")
    }));

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn security_hardening_mcp_write_gates_case_overwrite_replay_pinned_and_schema() {
    let dir = temp_dir("mcp-sec-gates");
    let outside_dir = temp_dir("mcp-sec-outside");

    let mut doc = RichDocument::default();
    doc.blocks
        .push(RichBlock::Paragraph(Box::new(RichParagraph {
            runs: vec![RichRun::plain("갑은 계약 금액 100만원을 지급한다.")],
            ..Default::default()
        })));
    let docx_bytes =
        UniversalFormatConverter::encode_rich(&doc, DocumentFormat::Docx, None).unwrap();
    let input_path = dir.join("contract.docx");
    fs::write(&input_path, &docx_bytes).unwrap();

    // Pre-existing distinct file must never be overwritten (destructiveHint: false)
    let existing_other = dir.join("existing.docx");
    fs::write(&existing_other, &docx_bytes).unwrap();

    let mut server = init_mcp_server(McpAccessPolicy {
        pinned_document: None,
        allowed_root: Some(dir.clone()),
        allow_write: true,
    });

    // Schema check: fill_template_fields must bound fields with maxProperties: 256
    let list_res = server
        .handle_message(&json!({
            "jsonrpc": "2.0",
            "id": 99,
            "method": "tools/list",
            "params": {}
        }))
        .unwrap();
    let tools = list_res["result"]["tools"].as_array().unwrap();
    let tpl_tool = tools
        .iter()
        .find(|t| t["name"] == "fill_template_fields")
        .unwrap();
    assert_eq!(
        tpl_tool["inputSchema"]["properties"]["fields"]["maxProperties"],
        256
    );

    let ops = json!([{
        "paragraph_index": 0,
        "target_span": "100만원",
        "replacement": "150만원"
    }]);

    // 1. Case-variant overwrite attempt (CONTRACT.DOCX vs contract.docx) rejected Fail-Closed
    let upper_path = dir.join("CONTRACT.DOCX");
    let upper_res = call_tool(
        &mut server,
        10,
        "suggest_redlines",
        json!({
            "path": input_path.to_str().unwrap(),
            "output_path": upper_path.to_str().unwrap(),
            "operations": ops
        }),
    );
    if cfg!(any(target_os = "macos", target_os = "windows")) {
        assert_eq!(upper_res["result"]["isError"], true, "{upper_res}");
    }

    // 2. Existing distinct file rejected Fail-Closed (no silent overwrite)
    let existing_res = call_tool(
        &mut server,
        11,
        "suggest_redlines",
        json!({
            "path": input_path.to_str().unwrap(),
            "output_path": existing_other.to_str().unwrap(),
            "operations": ops
        }),
    );
    assert_eq!(existing_res["result"]["isError"], true, "{existing_res}");
    assert!(existing_res["result"]["content"][0]["text"]
        .as_str()
        .unwrap()
        .contains("이미 존재"));

    // 3. Approval token format (v2.<exp>.<nonce32>.<mac64>) + single-use replay rejection
    let fresh_out = dir.join("contract-v2.docx");
    let dry_res = call_tool(
        &mut server,
        12,
        "suggest_redlines",
        json!({
            "path": input_path.to_str().unwrap(),
            "output_path": fresh_out.to_str().unwrap(),
            "operations": ops
        }),
    );
    assert_eq!(dry_res["result"]["isError"], false, "{dry_res}");
    let dry_body: Value =
        serde_json::from_str(dry_res["result"]["content"][0]["text"].as_str().unwrap()).unwrap();
    let token = dry_body["approvalToken"].as_str().unwrap();
    let parts: Vec<&str> = token.split('.').collect();
    assert_eq!(parts.len(), 4, "token must be v2.exp.nonce.mac: {token}");
    assert_eq!(parts[0], "v2");
    assert_eq!(parts[2].len(), 32);
    assert_eq!(parts[3].len(), 64);
    assert!(dry_body["approvalExpiresAt"].as_u64().unwrap() > 0);

    // First apply succeeds
    let apply_ok = call_tool(
        &mut server,
        13,
        "suggest_redlines",
        json!({
            "path": input_path.to_str().unwrap(),
            "output_path": fresh_out.to_str().unwrap(),
            "operations": ops,
            "dry_run": false,
            "approval_token": token
        }),
    );
    assert_eq!(apply_ok["result"]["isError"], false, "{apply_ok}");

    // Remove output file and attempt to replay the exact same token -> MUST fail closed!
    fs::remove_file(&fresh_out).unwrap();
    let replay_res = call_tool(
        &mut server,
        14,
        "suggest_redlines",
        json!({
            "path": input_path.to_str().unwrap(),
            "output_path": fresh_out.to_str().unwrap(),
            "operations": ops,
            "dry_run": false,
            "approval_token": token
        }),
    );
    assert_eq!(replay_res["result"]["isError"], true, "{replay_res}");
    assert!(replay_res["result"]["content"][0]["text"]
        .as_str()
        .unwrap()
        .contains("이미 사용되었거나 만료된"));
    assert!(!fresh_out.exists(), "replayed token must not write output");

    // 4. Pinned document without --allowed-root confines output_path to pinned parent dir
    let mut pinned_server = init_mcp_server(McpAccessPolicy {
        pinned_document: Some(input_path.clone()),
        allowed_root: None,
        allow_write: true,
    });
    let escaped_out = outside_dir.join("escape.docx");
    let escape_res = call_tool(
        &mut pinned_server,
        15,
        "suggest_redlines",
        json!({
            "output_path": escaped_out.to_str().unwrap(),
            "operations": ops
        }),
    );
    assert_eq!(escape_res["result"]["isError"], true, "{escape_res}");
    assert!(escape_res["result"]["content"][0]["text"]
        .as_str()
        .unwrap()
        .contains("상위 디렉터리"));

    let sibling_out = dir.join("pinned-sibling.docx");
    let sibling_dry = call_tool(
        &mut pinned_server,
        16,
        "suggest_redlines",
        json!({
            "output_path": sibling_out.to_str().unwrap(),
            "operations": ops
        }),
    );
    assert_eq!(sibling_dry["result"]["isError"], false, "{sibling_dry}");

    let _ = fs::remove_dir_all(&dir);
    let _ = fs::remove_dir_all(&outside_dir);
}

#[test]
fn security_hardening_redline_template_dos_table_diffs_overlap_control_and_budget() {
    // 1. Self-referential / cyclic / exponential / secondary-injection template values terminate in 1 pass
    let mut dos_doc = RichDocument::default();
    let mut click_run = RichRun::plain("초기값");
    click_run.field_code = Some("CLICK_HERE fieldA".to_string());
    dos_doc
        .blocks
        .push(RichBlock::Paragraph(Box::new(RichParagraph {
            runs: vec![
                RichRun::plain("self={{a}} cyc={{b}} exp={{c}} ch="),
                click_run,
            ],
            ..Default::default()
        })));
    let mut tbl = RichTable {
        rows: vec![vec![
            "plain {{a}}".to_string(),
            "rich {{secret}}".to_string(),
        ]],
        ..Default::default()
    };
    tbl.cell_paragraphs.push(TableCellParagraphs {
        row: 0,
        col: 1,
        paragraphs: vec![RichCellParagraph {
            runs: vec![
                RichRun::plain("rich "),
                RichRun {
                    text: "{{".to_string(),
                    bold: true,
                    ..Default::default()
                },
                RichRun {
                    text: "secret}}".to_string(),
                    bold: true,
                    ..Default::default()
                },
            ],
            ..Default::default()
        }],
    });
    dos_doc.blocks.push(RichBlock::Table(tbl));

    let fields = vec![
        ("a".to_string(), "{{a}}".to_string()),
        ("b".to_string(), "{{a}}".to_string()),
        ("c".to_string(), "{{c}}{{c}}".to_string()),
        ("fieldA".to_string(), "{{secret}}".to_string()),
        ("secret".to_string(), "TOP_SECRET".to_string()),
    ];
    let diffs = apply_template_fields_to_rich_document(&mut dos_doc, &fields).unwrap();

    let RichBlock::Paragraph(p0) = &dos_doc.blocks[0] else {
        panic!("expected paragraph");
    };
    // Every replacement happened at most once; CLICK_HERE "{{secret}}" was NOT re-scanned!
    assert_eq!(
        p0.plain_text(),
        "self={{a}} cyc={{a}} exp={{c}}{{c}} ch={{secret}}"
    );
    // Table cell_paragraphs diff MUST be recorded (never discarded into sink!) and synced to table.rows
    let RichBlock::Table(t1) = &dos_doc.blocks[1] else {
        panic!("expected table");
    };
    assert_eq!(t1.rows[0][0], "plain {{a}}");
    assert_eq!(t1.rows[0][1], "rich TOP_SECRET");
    assert!(
        diffs.iter().any(|d| d.location == "table[1].cell[0,1]"
            && d.field_key == "secret"
            && d.after == "TOP_SECRET"),
        "table.cell_paragraphs replacement must be recorded in diffs: {diffs:?}"
    );

    // 2. Duplicate trimmed keys rejected Fail-Closed
    let dup_err = apply_template_fields_to_rich_document(
        &mut dos_doc,
        &[
            ("k".to_string(), "1".to_string()),
            (" k ".to_string(), "2".to_string()),
        ],
    );
    assert!(
        dup_err.is_err(),
        "duplicate trimmed template keys must fail closed"
    );

    // 3. Overlapping ambiguous span ("aa" in "aaa") rejected in both operations.rs and redline.rs
    let overlap_req_json = json!({
        "action": "copilot_run",
        "mode": "edit",
        "module": "DOC",
        "prompt": "검토",
        "provider": {
            "kind": "openai",
            "baseUrl": "https://93.184.216.34/v1",
            "model": "gpt-4o"
        },
        "context": {
            "doc": {
                "paragraphs": ["aaa"]
            }
        }
    });
    let overlap_req_val = StrictJsonValue::parse(&overlap_req_json.to_string()).unwrap();
    let overlap_req = parse_run_request(overlap_req_val.as_object().unwrap()).unwrap();
    let overlap_ops = StrictJsonValue::parse(
        &json!([
            {
                "kind": "doc.suggest_redline",
                "paragraphIndex": 0,
                "targetSpan": "aa",
                "replacement": "bb"
            },
            {
                "kind": "doc.suggest_redline",
                "paragraphIndex": 0,
                "targetSpan": "aaa",
                "replacement": "bad\u{000B}ctrl"
            }
        ])
        .to_string(),
    )
    .unwrap();
    let validated = validate_operations(&overlap_req, overlap_ops.as_array().unwrap());
    assert!(
        validated.operations.is_empty(),
        "overlapping span and XML control chars in replacement must be rejected: {:?}",
        validated.operations
    );

    let mut overlap_doc = RichDocument::default();
    overlap_doc
        .blocks
        .push(RichBlock::Paragraph(Box::new(RichParagraph {
            runs: vec![RichRun::plain("aaa")],
            ..Default::default()
        })));
    assert!(apply_doc_redline_to_rich_document(
        &mut overlap_doc,
        &CopilotOperation::DocSuggestRedline {
            paragraph_index: 0,
            target_span: "aa".to_string(),
            replacement: "bb".to_string(),
            rationale_comment: None,
            author: None,
        },
    )
    .is_err());
    assert!(apply_doc_redline_to_rich_document(
        &mut overlap_doc,
        &CopilotOperation::DocSuggestRedline {
            paragraph_index: 0,
            target_span: "aaa".to_string(),
            replacement: "bad\u{000B}ctrl".to_string(),
            rationale_comment: None,
            author: None,
        },
    )
    .is_err());

    // 4. MAX_REVISIONS_PER_DOCUMENT enforced including multi-run expansion BEFORE mutating
    let mut cap_doc = RichDocument::default();
    let mut existing_runs = Vec::with_capacity(MAX_REVISIONS_PER_DOCUMENT);
    for i in 0..(MAX_REVISIONS_PER_DOCUMENT - 1) {
        let mut r = RichRun::plain("x");
        r.revision = Some(RichRevision {
            id: (i as u32) + 1,
            kind: RichRevisionKind::Insert,
            author: "A".to_string(),
            date: "2026-01-01T00:00:00Z".to_string(),
        });
        existing_runs.push(r);
    }
    cap_doc
        .blocks
        .push(RichBlock::Paragraph(Box::new(RichParagraph {
            runs: existing_runs,
            ..Default::default()
        })));
    cap_doc
        .blocks
        .push(RichBlock::Paragraph(Box::new(RichParagraph {
            runs: vec![RichRun::plain("foo"), RichRun::plain("bar")],
            ..Default::default()
        })));
    let cap_before = cap_doc.clone();
    // Replacing "foobar" across 2 runs creates 2 del runs + 1 ins run = 3 revisions -> exceeds MAX_REVISIONS_PER_DOCUMENT
    let cap_err = apply_doc_redline_to_rich_document(
        &mut cap_doc,
        &CopilotOperation::DocSuggestRedline {
            paragraph_index: 1,
            target_span: "foobar".to_string(),
            replacement: "baz".to_string(),
            rationale_comment: None,
            author: None,
        },
    );
    assert!(
        cap_err.is_err(),
        "multi-run revision expansion exceeding MAX_REVISIONS_PER_DOCUMENT must fail closed"
    );
    assert_eq!(
        cap_doc, cap_before,
        "rejected redline must not partially mutate doc"
    );
}
