//! Comprehensive Step 5 integration tests for `sheet_engine::oss_backend`:
//! - 10-XLSX oracle corpus (`fixtures/engine-oracle/manifest.json`, `xlsx-01`..`xlsx-10`)
//! - 14+ distinct spreadsheet formulas including Korean sheet references
//! - Chart/pivot/drawing/CF/DV feature-loss audit metrics
//! - O(viewport) virtual grid windowing and `PageLayerTree` + `LayoutLedger` adapter
//! - `rust_xlsxwriter` round-trip and Fail-Closed write bounds
//! - Adversarial malformed ZIP, ZIP bomb, path traversal, XXE, deep XML, and oversized grid tests
//! - Multi-format `.ods` and `.xls` ingestion via the OSS reader backend

use std::fs;
use std::io::{Cursor, Write};
use std::path::{Path, PathBuf};

use consorsoffice_formats::sheet_engine::oss_backend::{
    viewport_to_page_layer_tree, workbook_to_page_layer_tree, write_workbook_xlsx_bytes,
    write_workbook_xlsx_bytes_with_limits, OssCellKind, OssPreflightLimits, OssWorkbookEngine,
    OssWriteLimits, SheetPaintOptions, SpreadsheetContainerKind, VirtualGridViewport,
    MAX_OSS_VIEWPORT_CELLS,
};
use consorsoffice_formats::sheet_engine::EvaluatedCellValue;
use consorsoffice_formats::{CellBox, ConsorsOfficeError};

fn repo_root() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .expect("crates dir")
        .parent()
        .expect("repo root")
        .to_path_buf()
}

fn load_fixture(rel_path: &str) -> Vec<u8> {
    let full = repo_root().join(rel_path);
    fs::read(&full).unwrap_or_else(|e| panic!("failed to read fixture {}: {e}", full.display()))
}

fn build_zip_bytes(entries: &[(&str, &[u8], zip::CompressionMethod)]) -> Vec<u8> {
    let mut cursor = Cursor::new(Vec::new());
    {
        let mut writer = zip::ZipWriter::new(&mut cursor);
        for &(name, data, method) in entries {
            let opts = zip::write::SimpleFileOptions::default().compression_method(method);
            writer.start_file(name, opts).expect("start zip entry");
            writer.write_all(data).expect("write zip entry");
        }
        writer.finish().expect("finish zip");
    }
    cursor.into_inner()
}

fn minimal_xlsx_with_sheet_xml(sheet1_xml: &str, workbook_xml_override: Option<&str>) -> Vec<u8> {
    let ct = br#"<?xml version="1.0" encoding="UTF-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
</Types>"#;
    let rels = br#"<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>"#;
    let default_wb = r#"<?xml version="1.0" encoding="UTF-8"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets>
</workbook>"#;
    let wb = workbook_xml_override.unwrap_or(default_wb);
    let wb_rels = br#"<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
</Relationships>"#;
    build_zip_bytes(&[
        ("[Content_Types].xml", ct, zip::CompressionMethod::Stored),
        ("_rels/.rels", rels, zip::CompressionMethod::Stored),
        (
            "xl/workbook.xml",
            wb.as_bytes(),
            zip::CompressionMethod::Stored,
        ),
        (
            "xl/_rels/workbook.xml.rels",
            wb_rels,
            zip::CompressionMethod::Stored,
        ),
        (
            "xl/worksheets/sheet1.xml",
            sheet1_xml.as_bytes(),
            zip::CompressionMethod::Stored,
        ),
    ])
}

#[test]
fn oss_backend_ingests_all_10_oracle_xlsx_corpus_and_audits_feature_loss() {
    let manifest_bytes = load_fixture("fixtures/engine-oracle/manifest.json");
    let manifest: serde_json::Value =
        serde_json::from_slice(&manifest_bytes).expect("parse oracle manifest");
    let docs = manifest["documents"]
        .as_array()
        .expect("documents array in manifest");

    let xlsx_docs: Vec<&serde_json::Value> = docs
        .iter()
        .filter(|d| d["format"].as_str() == Some("xlsx"))
        .collect();
    assert_eq!(xlsx_docs.len(), 10, "expected 10 XLSX oracle corpus files");

    let mut ok_count = 0usize;
    let mut fail_closed_count = 0usize;
    let mut total_charts = 0usize;
    let mut total_pivots = 0usize;
    let mut total_drawings = 0usize;
    let mut total_cf = 0usize;
    let mut total_dv = 0usize;
    let mut docs_with_warnings = 0usize;

    for doc in &xlsx_docs {
        let id = doc["id"].as_str().expect("doc id");
        let path = doc["path"].as_str().expect("doc path");
        let expect_status = doc["expectOracleStatus"].as_str().expect("status");
        let bytes = load_fixture(path);

        let res = OssWorkbookEngine::from_bytes(&bytes);
        if expect_status == "fail-closed" {
            assert_eq!(id, "xlsx-09", "only xlsx-09 is marked fail-closed");
            assert!(
                matches!(res, Err(ConsorsOfficeError::CorruptedContainer(_))),
                "{id} must fail-closed as CorruptedContainer, got: {:?}",
                res.err()
            );
            fail_closed_count += 1;
            continue;
        }

        let engine = res.unwrap_or_else(|e| panic!("{id} ({path}) failed to ingest: {e}"));
        ok_count += 1;
        assert!(engine.sheet_count() >= 1, "{id} must have >= 1 sheet");
        assert_eq!(engine.container_kind(), SpreadsheetContainerKind::Xlsx);

        let loss = engine.loss_report();
        total_charts += loss.charts_count;
        total_pivots += loss.pivot_tables_count;
        total_drawings += loss.drawings_count;
        total_cf += loss.conditional_formatting_count;
        total_dv += loss.data_validations_count;
        if !loss.warnings.is_empty() {
            docs_with_warnings += 1;
        }

        match id {
            "xlsx-01" => {
                assert_eq!(engine.sheet_names(), vec!["매출내역", "요약"]);
                assert!(!loss.has_loss(), "xlsx-01 should have zero feature loss");
                assert_eq!(engine.merged_ranges(0).len(), 1);
            }
            "xlsx-02" => {
                assert!(
                    loss.conditional_formatting_count >= 1,
                    "xlsx-02 must audit conditionalFormatting"
                );
                assert!(!loss.warnings.is_empty());
                assert!(!engine.merged_ranges(0).is_empty());
            }
            "xlsx-06" => {
                assert_eq!(engine.sheet_count(), 3);
                let total_merges: usize = (0..engine.sheet_count())
                    .map(|i| engine.merged_ranges(i).len())
                    .sum();
                assert_eq!(total_merges, 117, "xlsx-06 must preserve 117 merged ranges");
            }
            "xlsx-07" => {
                // Omitted <row r="..."> edge case handled cleanly by the resilient reader layer.
                let total_merges: usize = (0..engine.sheet_count())
                    .map(|i| engine.merged_ranges(i).len())
                    .sum();
                assert_eq!(total_merges, 25, "xlsx-07 must preserve 25 merged ranges");
                assert!(
                    loss.drawings_count >= 1,
                    "xlsx-07 must audit embedded drawing/image part"
                );
            }
            "xlsx-08" => {
                assert!(
                    loss.charts_count >= 1,
                    "xlsx-08 must detect embedded chart part"
                );
                assert!(
                    loss.warnings.iter().any(|w| w.contains("차트")),
                    "xlsx-08 must surface explicit Korean chart loss warning"
                );
                assert_eq!(engine.merged_ranges(0).len(), 7);
            }
            "xlsx-10" => {
                assert_eq!(engine.sheet_count(), 2);
                assert!(loss.drawings_count >= 1, "xlsx-10 must audit drawing part");
                assert!(
                    loss.data_validations_count >= 1,
                    "xlsx-10 must audit data validation rules"
                );
            }
            _ => {}
        }

        // Confirm PageLayerTree export + validation succeeds for every valid corpus workbook.
        let tree = workbook_to_page_layer_tree(
            &engine,
            &SheetPaintOptions {
                document_id: Some(id.to_string()),
                ..SheetPaintOptions::default()
            },
        )
        .unwrap_or_else(|e| panic!("{id} PageLayerTree failed: {e}"));
        assert_eq!(tree.pages.len(), engine.sheet_count());
    }

    assert_eq!(ok_count, 9, "9 valid XLSX corpus files must succeed");
    assert_eq!(
        fail_closed_count, 1,
        "1 corrupt pivot XLSX (xlsx-09) must fail-closed"
    );
    assert!(total_charts >= 1, "corpus must measure >= 1 chart");
    assert!(total_drawings >= 2, "corpus must measure >= 2 drawings");
    assert!(total_cf >= 1, "corpus must measure >= 1 CF block");
    assert!(total_dv >= 1, "corpus must measure >= 1 data validation");
    assert_eq!(
        total_pivots, 0,
        "valid corpus files have 0 healthy pivot tables (xlsx-09 fails closed before load)"
    );
    assert!(docs_with_warnings >= 4);
}

#[test]
fn oss_backend_evaluates_14_distinct_spreadsheet_formulas_and_korean_sheet_refs() {
    // Part A: Verify all 11 live formula groups in xlsx-01-kr-formulas-10fn.xlsx
    let bytes = load_fixture("fixtures/engine-oracle/corpus/xlsx/xlsx-01-kr-formulas-10fn.xlsx");
    let engine = OssWorkbookEngine::from_bytes(&bytes).expect("ingest xlsx-01");
    assert_eq!(engine.sheet_index("매출내역"), Some(0));
    assert_eq!(engine.sheet_index("요약"), Some(1));

    let num_checks: [(usize, u32, u32, f64, &str); 11] = [
        (0, 2, 4, 1_500_000.0, "C3*D3"),
        (0, 3, 4, 800_000.0, "C4*D4"),
        (0, 7, 4, 4_950_000.0, "SUM"),
        (0, 8, 4, 1_237_500.0, "AVERAGE"),
        (0, 9, 4, 3_700_000.0, "SUMIF"),
        (0, 10, 4, 3.0, "COUNTIF"),
        (0, 11, 4, 1_500_000.0, "MAX"),
        (0, 12, 4, 1_400_000.0, "VLOOKUP"),
        (0, 13, 4, 800_000.0, "INDEX/MATCH"),
        (0, 14, 4, 123.8, "ROUND"),
        (1, 1, 1, 4_950_000.0, "CrossSheet('매출내역'!E8)"),
    ];
    for (sheet, row, col, expected, label) in num_checks {
        let actual = engine.get_evaluated_value(sheet, row, col).expect(label);
        match actual {
            EvaluatedCellValue::Number(n) => {
                assert!(
                    (n - expected).abs() < 1e-6,
                    "{label}: expected {expected}, got {n}"
                );
            }
            other => panic!("{label}: expected Number({expected}), got {other:?}"),
        }
    }

    assert_eq!(
        engine.get_evaluated_value(0, 2, 5).expect("IF row3"),
        EvaluatedCellValue::Text("A".to_string())
    );
    assert_eq!(
        engine.get_evaluated_value(0, 3, 5).expect("IF row4"),
        EvaluatedCellValue::Text("B".to_string())
    );
    assert_eq!(
        engine.get_evaluated_value(0, 15, 4).expect("concat &"),
        EvaluatedCellValue::Text("문서엔진-A".to_string())
    );
    assert_eq!(
        engine.get_evaluated_value(1, 2, 1).expect("CrossSheet E10"),
        EvaluatedCellValue::Number(3_700_000.0)
    );

    // Part B: Verify LEFT, MID, IFERROR, and dynamic Korean cross-sheet recalculation
    let mut live =
        OssWorkbookEngine::new_with_sheets(&["분기실적", "집계표"]).expect("new workbook");
    live.set_cell_input(0, 0, 0, "코드").unwrap();
    live.set_cell_input(0, 0, 1, "매출").unwrap();
    live.set_cell_input(0, 1, 0, "KR-2027-SEOUL").unwrap();
    live.set_cell_input(0, 1, 1, "1200").unwrap();
    live.set_cell_input(0, 2, 0, "KR-2027-BUSAN").unwrap();
    live.set_cell_input(0, 2, 1, "800").unwrap();

    live.set_cell_input(1, 0, 0, "=LEFT('분기실적'!A2, 2)")
        .unwrap();
    live.set_cell_input(1, 1, 0, "=MID('분기실적'!A2, 4, 4)")
        .unwrap();
    live.set_cell_input(1, 2, 0, "=IFERROR(100/0, -1)").unwrap();
    live.set_cell_input(1, 3, 0, "=IFERROR(SUM('분기실적'!B2:B3)/2, 0)")
        .unwrap();
    live.evaluate();

    assert_eq!(
        live.get_evaluated_value(1, 0, 0).unwrap(),
        EvaluatedCellValue::Text("KR".to_string())
    );
    assert_eq!(
        live.get_evaluated_value(1, 1, 0).unwrap(),
        EvaluatedCellValue::Text("2027".to_string())
    );
    assert_eq!(
        live.get_evaluated_value(1, 2, 0).unwrap(),
        EvaluatedCellValue::Number(-1.0)
    );
    assert_eq!(
        live.get_evaluated_value(1, 3, 0).unwrap(),
        EvaluatedCellValue::Number(1000.0)
    );
}

#[test]
fn oss_backend_virtual_grid_windowing_and_paint_ir_layout_ledger() {
    let bytes = load_fixture("fixtures/engine-oracle/corpus/xlsx/xlsx-01-kr-formulas-10fn.xlsx");
    let engine = OssWorkbookEngine::from_bytes(&bytes).expect("ingest xlsx-01");

    // O(viewport) query on rows 0..=3, cols 0..=5
    let vp = VirtualGridViewport::new(0, 0, 3, 0, 5).expect("valid viewport");
    let win = engine.query_viewport(vp).expect("query viewport");
    assert_eq!(win.sheet_name, "매출내역");
    assert!(!win.cells.is_empty());
    assert!(win.cells.iter().all(|c| c.row <= 3 && c.col <= 5));
    let a1 = win
        .cells
        .iter()
        .find(|c| c.a1 == "A1")
        .expect("A1 anchor present");
    assert_eq!(a1.merge_span, Some((1, 6)));
    assert_eq!(a1.kind, OssCellKind::Text);
    assert!(a1.display.contains("2027년"));

    // Fail-closed viewport validation (> MAX_OSS_VIEWPORT_CELLS and inverted range)
    assert!(matches!(
        VirtualGridViewport::new(0, 0, 100, 0, 100),
        Err(ConsorsOfficeError::ResourceBudgetExceeded(_))
    ));
    assert!(matches!(
        VirtualGridViewport::new(0, 10, 5, 0, 2),
        Err(ConsorsOfficeError::InvalidArgument(_))
    ));
    assert_eq!(MAX_OSS_VIEWPORT_CELLS, 4_096);

    // PageLayerTree & deterministic LayoutLedger check
    let tree = viewport_to_page_layer_tree(
        &engine,
        VirtualGridViewport::new(0, 0, 15, 0, 5).unwrap(),
        &SheetPaintOptions {
            document_id: Some("xlsx-01-vp".to_string()),
            ..SheetPaintOptions::default()
        },
    )
    .expect("viewport paint ir");
    tree.validate().expect("valid PageLayerTree");
    let ledger = tree.extract_layout_ledger();
    assert_eq!(ledger.page_count, 1);
    assert!(ledger
        .rows
        .iter()
        .any(|r| r.source_node_id == "sheet:0:cell:A1"));
    assert!(ledger.text_multiset.contains_key("매출내역"));
    assert!(ledger.text_multiset.contains_key("문서엔진"));

    // Chart warning overlay anchor emitted for xlsx-08 (4 embedded charts)
    let chart_bytes = load_fixture("fixtures/real-corpus/xlsx/xlsx-030.xlsx");
    let chart_engine = OssWorkbookEngine::from_bytes(&chart_bytes).expect("ingest xlsx-08");
    assert_eq!(chart_engine.loss_report().charts_count, 4);
    let chart_tree =
        workbook_to_page_layer_tree(&chart_engine, &SheetPaintOptions::default()).unwrap();
    let chart_ledger = chart_tree.extract_layout_ledger();
    assert!(chart_ledger
        .rows
        .iter()
        .any(|r| r.source_node_id == "sheet:0:loss-warning" && r.text.contains("차트 4")));
}

#[test]
fn oss_backend_rust_xlsxwriter_roundtrip_and_write_limits() {
    let mut engine = OssWorkbookEngine::new_with_sheets(&["매출집계", "지점요약"]).unwrap();
    engine.set_cell_input(0, 0, 0, "2027년 실적 보고").unwrap();
    engine
        .add_merge_range(
            0,
            CellBox {
                row0: 0,
                col0: 0,
                row1: 0,
                col1: 3,
            },
        )
        .unwrap();
    engine.set_cell_input(0, 1, 0, "품목").unwrap();
    engine.set_cell_input(0, 1, 1, "금액").unwrap();
    engine.set_cell_input(0, 2, 0, "문서엔진").unwrap();
    engine.set_cell_input(0, 2, 1, "1500000").unwrap();
    engine
        .set_cell_number_format(0, 2, 1, "#,##0\"원\"")
        .unwrap();
    engine.set_cell_input(0, 3, 0, "시트엔진").unwrap();
    engine.set_cell_input(0, 3, 1, "900000").unwrap();
    engine.set_cell_input(0, 4, 0, "합계").unwrap();
    engine.set_cell_input(0, 4, 1, "=SUM(B3:B4)").unwrap();
    engine.set_cell_input(0, 5, 0, "승인").unwrap();
    engine.set_cell_input(0, 5, 1, "TRUE").unwrap();

    engine.set_cell_input(1, 0, 0, "총매출").unwrap();
    engine.set_cell_input(1, 0, 1, "='매출집계'!B5").unwrap();
    engine.evaluate();

    let saved = write_workbook_xlsx_bytes(&engine).expect("write xlsx via rust_xlsxwriter");
    assert!(saved.starts_with(b"PK"));

    // Round-trip back through preflight + OSS reader + formula engine
    let reloaded = OssWorkbookEngine::from_bytes(&saved).expect("re-ingest written xlsx");
    assert_eq!(reloaded.sheet_names(), vec!["매출집계", "지점요약"]);
    assert_eq!(reloaded.merged_ranges(0).len(), 1);
    assert_eq!(
        reloaded.get_evaluated_value(0, 0, 0).unwrap(),
        EvaluatedCellValue::Text("2027년 실적 보고".to_string())
    );
    assert_eq!(
        reloaded.get_evaluated_value(0, 4, 1).unwrap(),
        EvaluatedCellValue::Number(2_400_000.0)
    );
    assert_eq!(
        reloaded.get_evaluated_value(0, 5, 1).unwrap(),
        EvaluatedCellValue::Boolean(true)
    );
    assert_eq!(
        reloaded.get_evaluated_value(1, 0, 1).unwrap(),
        EvaluatedCellValue::Number(2_400_000.0)
    );

    // Fail-closed write limits
    let tiny_cell_cap = OssWriteLimits {
        max_total_cells: 3,
        ..OssWriteLimits::default()
    };
    assert!(matches!(
        write_workbook_xlsx_bytes_with_limits(&engine, &tiny_cell_cap),
        Err(ConsorsOfficeError::ResourceBudgetExceeded(_))
    ));
    let tiny_byte_cap = OssWriteLimits {
        max_output_bytes: 128,
        ..OssWriteLimits::default()
    };
    assert!(matches!(
        write_workbook_xlsx_bytes_with_limits(&engine, &tiny_byte_cap),
        Err(ConsorsOfficeError::ResourceBudgetExceeded(_))
    ));
}

#[test]
fn oss_backend_adversarial_malformed_zip_xxe_and_oversized_grid_fail_closed() {
    // 1. Empty & garbage bytes
    assert!(matches!(
        OssWorkbookEngine::from_bytes(b""),
        Err(ConsorsOfficeError::CorruptedContainer(_))
    ));
    assert!(matches!(
        OssWorkbookEngine::from_bytes(b"NOT_A_ZIP_OR_OLE2_STREAM"),
        Err(ConsorsOfficeError::SignatureMismatch { .. })
    ));

    // 2. ZIP path traversal (`../escape.xml`)
    let traversal_zip = build_zip_bytes(&[
        ("../escape.xml", b"<x/>", zip::CompressionMethod::Stored),
        (
            "xl/workbook.xml",
            b"<workbook/>",
            zip::CompressionMethod::Stored,
        ),
    ]);
    assert!(matches!(
        OssWorkbookEngine::from_bytes(&traversal_zip),
        Err(ConsorsOfficeError::SecurityViolation(_))
    ));

    // 3. ZIP bomb (high compression ratio > 100:1)
    let zeros = vec![b'A'; 4 * 1024 * 1024];
    let bomb_zip = build_zip_bytes(&[(
        "xl/worksheets/sheet1.xml",
        &zeros,
        zip::CompressionMethod::Deflated,
    )]);
    assert!(matches!(
        OssWorkbookEngine::from_bytes(&bomb_zip),
        Err(ConsorsOfficeError::DecompressionBombDetected { .. })
    ));

    // 4. XXE / DOCTYPE in workbook.xml
    let xxe_wb = r#"<?xml version="1.0"?>
<!DOCTYPE foo [<!ENTITY xxe SYSTEM "file:///etc/passwd">]>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheets><sheet name="S" sheetId="1"/></sheets></workbook>"#;
    let xxe_xlsx = minimal_xlsx_with_sheet_xml(
        r#"<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData/></worksheet>"#,
        Some(xxe_wb),
    );
    assert!(matches!(
        OssWorkbookEngine::from_bytes(&xxe_xlsx),
        Err(ConsorsOfficeError::XxeOrExternalEntityDetected)
    ));

    // 5. Deeply nested XML exceeding max_xml_depth
    let mut deep_xml = String::from(
        r#"<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">"#,
    );
    for _ in 0..40 {
        deep_xml.push_str("<a>");
    }
    for _ in 0..40 {
        deep_xml.push_str("</a>");
    }
    deep_xml.push_str("</worksheet>");
    let deep_xlsx = minimal_xlsx_with_sheet_xml(&deep_xml, None);
    let strict_depth = OssPreflightLimits {
        max_xml_depth: 16,
        ..OssPreflightLimits::default()
    };
    assert!(matches!(
        OssWorkbookEngine::from_bytes_with_limits(&deep_xlsx, &strict_depth),
        Err(ConsorsOfficeError::ResourceBudgetExceeded(_))
    ));

    // 6. Oversized grid dimension (`ref="A1:XFD9999999"`)
    let oversized_sheet = r#"<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><dimension ref="A1:XFD9999999"/><sheetData/></worksheet>"#;
    let oversized_xlsx = minimal_xlsx_with_sheet_xml(oversized_sheet, None);
    assert!(matches!(
        OssWorkbookEngine::from_bytes(&oversized_xlsx),
        Err(ConsorsOfficeError::ResourceBudgetExceeded(_))
    ));

    // 7. Encrypted OOXML ZIP package rejected as EncryptedDocumentUnsupported
    let encrypted_zip = build_zip_bytes(&[
        ("EncryptionInfo", b"fake", zip::CompressionMethod::Stored),
        ("EncryptedPackage", b"fake", zip::CompressionMethod::Stored),
    ]);
    assert!(matches!(
        OssWorkbookEngine::from_bytes(&encrypted_zip),
        Err(ConsorsOfficeError::EncryptedDocumentUnsupported(_))
    ));
}

#[test]
fn oss_backend_ingests_ods_and_xls_containers_via_oss_reader() {
    // ods-001.ods is a <text:s> space-bomb fixture and must be rejected Fail-Closed.
    let bomb_ods = load_fixture("fixtures/real-corpus/ods/ods-001.ods");
    assert!(matches!(
        OssWorkbookEngine::from_bytes(&bomb_ods),
        Err(ConsorsOfficeError::ResourceBudgetExceeded(_))
    ));

    let ods_bytes = load_fixture("fixtures/real-corpus/ods/ods-002.ods");
    let ods = OssWorkbookEngine::from_bytes(&ods_bytes).expect("ingest ods-002");
    assert_eq!(ods.container_kind(), SpreadsheetContainerKind::Ods);
    assert!(ods.sheet_count() >= 1);

    // xls-001.xls has a malformed OLE2 mini-sector shift header and must fail-closed.
    let bad_xls = load_fixture("fixtures/real-corpus/xls/xls-001.xls");
    assert!(matches!(
        OssWorkbookEngine::from_bytes(&bad_xls),
        Err(ConsorsOfficeError::CorruptedContainer(_))
    ));

    let xls_bytes = load_fixture("fixtures/real-corpus/xls/xls-002.xls");
    let xls = OssWorkbookEngine::from_bytes(&xls_bytes).expect("ingest xls-002");
    assert_eq!(xls.container_kind(), SpreadsheetContainerKind::Xls);
    assert!(xls.sheet_count() >= 1);
}
