//! Integration and adversarial Fail-Closed test suite for the `xlsx6` SHEET engine adapter (PD-957).

use std::sync::atomic::AtomicBool;

use consorsoffice_formats::sheet_engine::codec_csv::{
    export_csv_bytes_via_xlsx6, import_csv_bytes_via_xlsx6, parse_csv_via_xlsx6,
};
use consorsoffice_formats::sheet_engine::codec_xlsx::{
    pack_encrypted_xlsx_via_xlsx6, unpack_encrypted_xlsx_via_xlsx6,
};
use consorsoffice_formats::sheet_engine::render::{
    build_isolated_font_db, export_sheet_pdf_via_xlsx6, render_workbook_first_page_png,
    SheetPdfRenderOptions,
};
use consorsoffice_formats::sheet_engine::whatif::{analysis, solver, CellAddr};
use consorsoffice_formats::sheet_engine::{
    EvaluatedCellValue, SheetEngine, WorkbookEngine, MAX_SHEET_SPIN_COUNT, MAX_SHEET_ZIP_ENTRIES,
    SUPPORTED_FUNCTION_COUNT,
};
use consorsoffice_formats::{
    CellBox, CellLink, CellStyle, ConsorsOfficeError, Freeze, LegacyOle2Codec, LegacyXlsPayload,
    OdfCodec, OoxmlCodec, SheetCellNote, SheetStyling, ZipArchiveCodec,
};

#[test]
fn xlsx_roundtrip_emits_standard_ecma376_without_xlsx6_metadata_json() {
    let sheets = vec![(
        "매출표".to_string(),
        vec![
            (0, 0, "품목".to_string()),
            (0, 1, "금액".to_string()),
            (1, 0, "노트북".to_string()),
            (1, 1, "1200000".to_string()),
            (2, 0, "합계".to_string()),
            (2, 1, "=SUM(B2:B2)".to_string()),
        ],
    )];
    let mut styling = SheetStyling::default();
    styling.cells.insert(
        (0, 0),
        CellStyle {
            bold: true,
            fill: Some(0xD9E1F2),
            ..CellStyle::default()
        },
    );
    styling.merges.push(CellBox {
        row0: 4,
        col0: 0,
        row1: 4,
        col1: 1,
    });
    styling.freeze = Freeze::new(1, 0);
    styling.links.insert(
        (1, 0),
        CellLink {
            target: "https://example.com/item".to_string(),
            tip: "상세 보기".to_string(),
        },
    );
    styling.notes.insert(
        consorsoffice_formats::pack_cell_pos(0, 1),
        SheetCellNote {
            author: "검토자".to_string(),
            text: "부가세 포함".to_string(),
            visible: false,
        },
    );

    let bytes = OoxmlCodec::pack_xlsx_multi_styled(&sheets, &[], &[styling]).unwrap();
    // Standard ECMA-376 package must NOT contain xl/xlsx6Metadata.json.
    let entries = ZipArchiveCodec::unpack(&bytes, &Default::default()).unwrap();
    assert!(
        !entries
            .iter()
            .any(|e| e.path.eq_ignore_ascii_case("xl/xlsx6Metadata.json")),
        "standard .xlsx output must not contain xl/xlsx6Metadata.json"
    );

    let (unpacked, stylings) = OoxmlCodec::unpack_xlsx_with_styling(&bytes).unwrap();
    assert_eq!(unpacked.len(), 1);
    assert_eq!(unpacked[0].0, "매출표");
    assert!(unpacked[0]
        .1
        .iter()
        .any(|(r, c, v)| *r == 1 && *c == 0 && v == "노트북"));
    assert!(unpacked[0]
        .1
        .iter()
        .any(|(r, c, v)| *r == 2 && *c == 1 && v.to_uppercase().contains("SUM")));
    assert_eq!(stylings[0].1.merges.len(), 1);
    assert_eq!(stylings[0].1.freeze, Freeze::new(1, 0));
    assert!(stylings[0].1.links.contains_key(&(1, 0)));
    assert!(stylings[0]
        .1
        .notes
        .contains_key(&consorsoffice_formats::pack_cell_pos(0, 1)));
}

#[test]
fn ods_xls_csv_roundtrips_work_via_xlsx6() {
    let sheets = vec![(
        "Sheet1".to_string(),
        vec![
            (0, 0, "이름".to_string()),
            (0, 1, "점수".to_string()),
            (1, 0, "김철수".to_string()),
            (1, 1, "95".to_string()),
            (2, 0, "합계".to_string()),
            (2, 1, "=SUM(B2:B2)".to_string()),
        ],
    )];

    // ODS round-trip
    let ods_bytes = OdfCodec::pack_ods_multi(&sheets).unwrap();
    let ods_back = OdfCodec::unpack_ods_multi(&ods_bytes).unwrap();
    assert_eq!(ods_back.len(), 1);
    assert!(ods_back[0]
        .1
        .iter()
        .any(|(r, c, v)| *r == 1 && *c == 0 && v == "김철수"));

    // Legacy BIFF8 XLS round-trip
    let xls_bytes = LegacyOle2Codec::pack_xls(&LegacyXlsPayload {
        sheet_name: "Sheet1".to_string(),
        cells: sheets[0].1.clone(),
    })
    .unwrap();
    let xls_back = LegacyOle2Codec::unpack_xls(&xls_bytes).unwrap();
    assert_eq!(xls_back.sheet_name, "Sheet1");
    assert!(xls_back
        .cells
        .iter()
        .any(|(r, c, v)| *r == 1 && *c == 0 && v == "김철수"));

    // CSV round-trip
    let csv_eng =
        import_csv_bytes_via_xlsx6("Sheet1", "이름,점수\n김철수,95\n".as_bytes(), ',').unwrap();
    let csv_bytes =
        export_csv_bytes_via_xlsx6(&csv_eng, "Sheet1", ',', xlsx6::formats::CsvEncoding::Utf8)
            .unwrap();
    let csv_text = String::from_utf8(csv_bytes).unwrap();
    let csv_rows = parse_csv_via_xlsx6(&csv_text, ',', 100, 100, 10_000).unwrap();
    assert!(csv_rows
        .iter()
        .any(|row| row.first().is_some_and(|v| v == "김철수")));
}

#[test]
fn encrypted_xlsx_roundtrip_and_wrong_password_rejected() {
    let sheets = vec![(
        "Secret".to_string(),
        vec![(0, 0, "기밀".to_string()), (0, 1, "42".to_string())],
    )];
    let enc = pack_encrypted_xlsx_via_xlsx6(&sheets, &[], &[], "s3cr3t-pw!").unwrap();
    assert!(enc.starts_with(&[0xD0, 0xCF, 0x11, 0xE0, 0xA1, 0xB1, 0x1A, 0xE1]));

    let (dec, _) = unpack_encrypted_xlsx_via_xlsx6(&enc, "s3cr3t-pw!", true).unwrap();
    assert_eq!(dec[0].0, "Secret");
    assert!(dec[0]
        .1
        .iter()
        .any(|(r, c, v)| *r == 0 && *c == 0 && v == "기밀"));

    let wrong = unpack_encrypted_xlsx_via_xlsx6(&enc, "wrong-password", false);
    assert!(wrong.is_err(), "wrong password must fail closed");
}

#[test]
fn formula_514_korean_dates_3d_refs_dynamic_arrays_toolpak_and_solver() {
    assert_eq!(SUPPORTED_FUNCTION_COUNT, 514);
    assert_eq!(SheetEngine::supported_function_names().len(), 514);

    let mut wb = WorkbookEngine::new();
    wb.add_sheet("Q1");
    wb.add_sheet("Q2");
    wb.add_sheet("Summary");
    wb.set_cell("Q1", "A1", "10").unwrap();
    wb.set_cell("Q2", "A1", "25").unwrap();
    wb.set_cell("Summary", "A1", "=SUM(Q1:Q2!A1)").unwrap();
    wb.set_cell("Summary", "B1", "=DATEVALUE(\"2026년 12월 27일\")")
        .unwrap();
    wb.set_cell("Summary", "C1", "=SUM(SEQUENCE(4,1,1,1))")
        .unwrap();
    wb.set_cell(
        "Summary",
        "D1",
        "=XLOOKUP(20,{10,20,30},{\"가\",\"나\",\"다\"})",
    )
    .unwrap();

    assert_eq!(
        wb.evaluate_cell("Summary", "A1"),
        EvaluatedCellValue::Number(35.0)
    );
    assert!(
        matches!(wb.evaluate_cell("Summary", "B1"), EvaluatedCellValue::Number(n) if n > 46000.0),
        "Korean DATEVALUE must resolve to a valid serial number"
    );
    assert_eq!(
        wb.evaluate_cell("Summary", "C1"),
        EvaluatedCellValue::Number(10.0)
    );
    assert_eq!(
        wb.evaluate_cell("Summary", "D1"),
        EvaluatedCellValue::Text("나".to_string())
    );

    // Analysis ToolPak descriptive stats
    let mut awb = WorkbookEngine::new();
    awb.add_sheet("Data");
    for (idx, v) in [10, 20, 30, 40, 50].iter().enumerate() {
        awb.set_cell("Data", &format!("A{}", idx + 1), v.to_string())
            .unwrap();
    }
    let req = analysis::AnalysisRequest {
        tool: analysis::AnalysisTool::Descriptive,
        input_range: analysis::SheetRect {
            sheet: "Data".to_string(),
            r1: 0,
            c1: 0,
            r2: 4,
            c2: 0,
        },
        input_range_2: None,
        by_rows: false,
        labels: false,
        alpha: 0.05,
        confidence_pct: 95.0,
        interval: 3,
        damping: 0.3,
        hypothesized_mean_diff: 0.0,
        chart_output: false,
        rows_per_sample: 1,
        inverse: false,
        variance1: 1.0,
        variance2: 1.0,
        sample_method: "periodic".to_string(),
        sample_count: 1,
        rand_vars: 1,
        rand_count: 10,
        rand_dist: "uniform".to_string(),
        rand_param1: 0.0,
        rand_param2: 1.0,
        rand_param3: 1.0,
        rand_seed: Some(42),
    };
    let stats = analysis::run_analysis(&awb, &req, None).unwrap();
    assert!(!stats.rows.is_empty());
    assert!(stats.rows.iter().flatten().any(|c| matches!(
        c,
        analysis::AnalysisCell::Number(n) if (*n - 30.0).abs() < 1e-6
    )));

    // Simplex LP Solver: maximize 3*x + 2*y s.t. x + y <= 4, x >= 0, y >= 0 -> max at (4, 0) = 12
    let mut swb = WorkbookEngine::new();
    swb.add_sheet("Model");
    swb.set_cell("Model", "A1", "0").unwrap();
    swb.set_cell("Model", "A2", "0").unwrap();
    swb.set_cell("Model", "B1", "=3*A1+2*A2").unwrap();
    swb.set_cell("Model", "B2", "=A1+A2").unwrap();

    let problem = solver::SolverProblem {
        objective: CellAddr::new("Model", 0, 1).unwrap(),
        goal: solver::Goal::Max,
        variables: vec![
            CellAddr::new("Model", 0, 0).unwrap(),
            CellAddr::new("Model", 1, 0).unwrap(),
        ],
        constraints: vec![solver::Constraint {
            lhs: vec![CellAddr::new("Model", 1, 1).unwrap()],
            relation: solver::Relation::Le,
            rhs: solver::Rhs::Number(4.0),
        }],
        method: solver::Method::SimplexLp,
        assume_non_negative: true,
        options: solver::SolverOptions::default(),
        include_report: true,
    };
    let cancel = AtomicBool::new(false);
    let outcome = solver::solve(&swb, &problem, &cancel).unwrap();
    assert_eq!(outcome.status, solver::SolveStatus::Optimal);
    assert!((outcome.objective.unwrap_or(0.0) - 12.0).abs() < 1e-4);
}

#[test]
fn sheet_to_pdf_and_png_use_isolated_shared_font_db() {
    let sheets = vec![(
        "보고서".to_string(),
        vec![
            (0, 0, "항목".to_string()),
            (0, 1, "값".to_string()),
            (1, 0, "A".to_string()),
            (1, 1, "100".to_string()),
        ],
    )];
    // Isolated empty SharedFontDb performs zero implicit filesystem probes.
    let font_db = build_isolated_font_db(&[], &[]);
    let pdf = export_sheet_pdf_via_xlsx6(
        &sheets,
        &[],
        &font_db,
        &SheetPdfRenderOptions {
            title: "테스트".to_string(),
            ..SheetPdfRenderOptions::default()
        },
    )
    .unwrap();
    assert!(pdf.starts_with(b"%PDF-1."));
    assert!(pdf.len() > 200);

    let png = render_workbook_first_page_png(&sheets, &[], &font_db, 72.0).unwrap();
    assert!(png.starts_with(&[0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A]));
}

fn pack_raw_zip(entries: &[(String, Vec<u8>)]) -> Vec<u8> {
    let map: std::collections::BTreeMap<String, Vec<u8>> = entries.iter().cloned().collect();
    xlsx6::ooxml::write_opc_zip(&map)
}

#[test]
fn adversarial_zip_entry_count_ratio_traversal_and_duplicate_parts_fail_closed() {
    // 1. >4096 entries
    let mut many_entries = Vec::with_capacity(MAX_SHEET_ZIP_ENTRIES + 5);
    for i in 0..=(MAX_SHEET_ZIP_ENTRIES + 2) {
        many_entries.push((format!("xl/extra/f{i}.txt"), b"x".to_vec()));
    }
    let bomb_entries = pack_raw_zip(&many_entries);
    let err = OoxmlCodec::unpack_xlsx_multi(&bomb_entries).unwrap_err();
    assert!(matches!(
        err,
        ConsorsOfficeError::ResourceBudgetExceeded(_)
            | ConsorsOfficeError::SecurityViolation(_)
            | ConsorsOfficeError::CorruptedContainer(_)
    ));

    // 2. Compression ratio > 100:1 bomb
    let zeros = vec![0u8; 2 * 1024 * 1024]; // compresses > 500:1
    let bomb_ratio = pack_raw_zip(&[("xl/workbook.xml".to_string(), zeros)]);
    assert!(
        OoxmlCodec::unpack_xlsx_multi(&bomb_ratio).is_err(),
        "compression ratio >100:1 must fail closed"
    );

    // 3. Path traversal
    let trav = pack_raw_zip(&[("../evil.xml".to_string(), b"<workbook/>".to_vec())]);
    assert!(
        OoxmlCodec::unpack_xlsx_multi(&trav).is_err(),
        "zip path traversal must fail closed"
    );

    // 4. Case-insensitive duplicate part
    let dup = pack_raw_zip(&[
        ("xl/workbook.xml".to_string(), b"<workbook/>".to_vec()),
        ("XL/WORKBOOK.XML".to_string(), b"<workbook/>".to_vec()),
    ]);
    assert!(
        OoxmlCodec::unpack_xlsx_multi(&dup).is_err(),
        "case-insensitive duplicate part must fail closed"
    );
}

#[test]
fn adversarial_agile_spincount_and_ods_dtd_deep_nesting_fail_closed() {
    // 1. PBKDF2 / Agile spinCount > 1_000_000
    let evil_info_xml = format!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\
         <encryption xmlns=\"http://schemas.microsoft.com/office/2006/encryption\" \
         xmlns:p=\"http://schemas.microsoft.com/office/2006/keyEncryptor/password\">\
         <keyData saltSize=\"16\" blockSize=\"16\" keyBits=\"256\" hashSize=\"64\" \
         cipherAlgorithm=\"AES\" cipherChaining=\"ChainingModeCBC\" hashAlgorithm=\"SHA512\" \
         saltValue=\"AAAAAAAAAAAAAAAAAAAAAA==\"/>\
         <keyEncryptors><keyEncryptor uri=\"http://schemas.microsoft.com/office/2006/keyEncryptor/password\">\
         <p:encryptedKey spinCount=\"{}\" saltSize=\"16\" blockSize=\"16\" keyBits=\"256\" hashSize=\"64\" \
         cipherAlgorithm=\"AES\" cipherChaining=\"ChainingModeCBC\" hashAlgorithm=\"SHA512\" \
         saltValue=\"AAAAAAAAAAAAAAAAAAAAAA==\" encryptedVerifierHashInput=\"AAAAAAAAAAAAAAAAAAAAAA==\" \
         encryptedVerifierHashValue=\"AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA==\" \
         encryptedKeyValue=\"AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=\"/>\
         </keyEncryptor></keyEncryptors></encryption>",
        MAX_SHEET_SPIN_COUNT + 1
    );
    let mut info_stream = Vec::new();
    info_stream.extend_from_slice(&4u16.to_le_bytes());
    info_stream.extend_from_slice(&4u16.to_le_bytes());
    info_stream.extend_from_slice(&0x0000_0040u32.to_le_bytes());
    info_stream.extend_from_slice(evil_info_xml.as_bytes());
    let ole2 = consorsoffice_formats::Ole2ContainerCodec::pack(&[
        ("EncryptionInfo".to_string(), info_stream),
        ("EncryptedPackage".to_string(), vec![0u8; 32]),
    ])
    .unwrap();
    assert!(
        unpack_encrypted_xlsx_via_xlsx6(&ole2, "any", false).is_err(),
        "Agile spinCount > 1_000_000 must fail closed"
    );

    // 2. ODS XML DTD / XXE
    let dtd_ods = ZipArchiveCodec::pack_compressed(&[
        (
            "mimetype".to_string(),
            b"application/vnd.oasis.opendocument.spreadsheet".to_vec(),
        ),
        (
            "content.xml".to_string(),
            b"<?xml version=\"1.0\"?><!DOCTYPE office:document-content [<!ENTITY x \"boom\">]><office:document-content/>".to_vec(),
        ),
    ])
    .unwrap();
    assert!(
        OdfCodec::unpack_ods_multi(&dtd_ods).is_err(),
        "ODS with DTD/ENTITY must fail closed"
    );

    // 3. ODS deep XML nesting (> 256 levels)
    let mut deep = String::from("<?xml version=\"1.0\"?>");
    for _ in 0..300 {
        deep.push_str("<a>");
    }
    for _ in 0..300 {
        deep.push_str("</a>");
    }
    let deep_ods = ZipArchiveCodec::pack_compressed(&[
        (
            "mimetype".to_string(),
            b"application/vnd.oasis.opendocument.spreadsheet".to_vec(),
        ),
        ("content.xml".to_string(), deep.into_bytes()),
    ])
    .unwrap();
    assert!(
        OdfCodec::unpack_ods_multi(&deep_ods).is_err(),
        "ODS with deep XML nesting must fail closed"
    );
}
