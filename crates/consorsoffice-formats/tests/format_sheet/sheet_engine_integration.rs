//! Integration and adversarial Fail-Closed test suite for the ConsorsOffice SHEET engine (PD-958).

use std::io::{Cursor, Write as _};
use std::sync::atomic::AtomicBool;
use std::time::Duration;

use consorsoffice_formats::sheet_engine::codec_csv::{
    decode_cp949_bytes, encode_cp949_bytes, export_csv_bytes, import_csv_bytes, parse_csv,
    CsvEncoding,
};
use consorsoffice_formats::sheet_engine::codec_xlsx::{pack_encrypted_xlsx, unpack_encrypted_xlsx};
use consorsoffice_formats::sheet_engine::render::{
    build_isolated_font_db, export_sheet_pdf, render_workbook_first_page_png, SheetPdfRenderOptions,
};
use consorsoffice_formats::sheet_engine::whatif::{analysis, solver, CellAddr};
use consorsoffice_formats::sheet_engine::{
    Budget, EvaluatedCellValue, FormulaError, RecalcSession, RuleRuntime, SheetEngine,
    WorkbookEngine, EXPECTED_SUPPORTED_FUNCTION_COUNT, MAX_SHEET_SPIN_COUNT, MAX_SHEET_ZIP_ENTRIES,
    SUPPORTED_FUNCTION_COUNT,
};
use consorsoffice_formats::{
    CellBox, CellLink, CellStyle, CfKind, CfRule, CfStyle, Cmp, ConsorsOfficeError, DocumentFormat,
    Freeze, LegacyOle2Codec, LegacyXlsPayload, OdfCodec, Ole2ContainerCodec, OoxmlCodec,
    SheetCellNote, SheetRules, SheetStyling, ZipArchiveCodec,
};

#[test]
fn xlsx_roundtrip_emits_standard_ecma376_without_custom_metadata_json() {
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
    // Standard ECMA-376 package must NOT contain non-standard JSON metadata sidecars.
    let entries = ZipArchiveCodec::unpack(&bytes, &Default::default()).unwrap();
    assert!(
        !entries
            .iter()
            .any(|e| e.path.to_ascii_lowercase().ends_with("metadata.json")),
        "standard .xlsx output must not contain custom metadata.json sidecars"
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
fn ods_xls_csv_roundtrips_work_via_sheet_engine() {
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
    let csv_eng = import_csv_bytes("Sheet1", "이름,점수\n김철수,95\n".as_bytes(), ',').unwrap();
    let csv_bytes = export_csv_bytes(&csv_eng, "Sheet1", ',', CsvEncoding::Utf8).unwrap();
    let csv_text = String::from_utf8(csv_bytes).unwrap();
    let csv_rows = parse_csv(&csv_text, ',', 100, 100, 10_000).unwrap();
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
    let enc = pack_encrypted_xlsx(&sheets, &[], &[], "s3cr3t-pw!").unwrap();
    assert!(enc.starts_with(&[0xD0, 0xCF, 0x11, 0xE0, 0xA1, 0xB1, 0x1A, 0xE1]));

    let (dec, _) = unpack_encrypted_xlsx(&enc, "s3cr3t-pw!", true).unwrap();
    assert_eq!(dec[0].0, "Secret");
    assert!(dec[0]
        .1
        .iter()
        .any(|(r, c, v)| *r == 0 && *c == 0 && v == "기밀"));

    let wrong = unpack_encrypted_xlsx(&enc, "wrong-password", false);
    assert!(wrong.is_err(), "wrong password must fail closed");
}

#[test]
fn formula_catalog_korean_dates_3d_refs_dynamic_arrays_toolpak_and_solver() {
    assert_eq!(SUPPORTED_FUNCTION_COUNT, EXPECTED_SUPPORTED_FUNCTION_COUNT);
    assert_eq!(
        SheetEngine::supported_function_names().len(),
        SUPPORTED_FUNCTION_COUNT
    );
    for added in [
        "CALL",
        "CUBEKPIMEMBER",
        "CUBEMEMBER",
        "CUBEMEMBERPROPERTY",
        "CUBERANKEDMEMBER",
        "CUBESET",
        "CUBESETCOUNT",
        "CUBEVALUE",
        "DETECTLANGUAGE",
        "IMAGE",
        "REGISTER.ID",
        "STOCKHISTORY",
        "TRANSLATE",
        "WON",
    ] {
        assert!(
            SheetEngine::supported_function_names().contains(&added),
            "{added}"
        );
    }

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
    wb.set_cell("Summary", "E1", "=WON(1234.5)").unwrap();
    assert_eq!(
        wb.evaluate_cell("Summary", "E1"),
        EvaluatedCellValue::Text("₩1,234.50".to_string())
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
    // Isolated empty font DB performs zero implicit filesystem probes.
    let font_db = build_isolated_font_db(&[], &[]);
    let pdf = export_sheet_pdf(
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
    let mut cursor = Cursor::new(Vec::new());
    {
        let mut writer = zip::ZipWriter::new(&mut cursor);
        let opts = zip::write::SimpleFileOptions::default()
            .compression_method(zip::CompressionMethod::Deflated);
        for (name, data) in entries {
            writer.start_file(name, opts).unwrap();
            writer.write_all(data).unwrap();
        }
        writer.finish().unwrap();
    }
    cursor.into_inner()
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
        unpack_encrypted_xlsx(&ole2, "any", false).is_err(),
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

#[test]
fn defect_01_ods_manifest_encryption_fails_closed_as_ods() {
    let manifest = r#"<?xml version="1.0" encoding="UTF-8"?>
<manifest:manifest xmlns:manifest="urn:oasis:names:tc:opendocument:xmlns:manifest:1.0">
  <manifest:file-entry manifest:full-path="/" manifest:media-type="application/vnd.oasis.opendocument.spreadsheet"/>
  <manifest:file-entry manifest:full-path="content.xml" manifest:media-type="text/xml">
    <manifest:encryption-data manifest:checksum-type="SHA256" manifest:checksum="AAAA">
      <manifest:algorithm manifest:algorithm-name="http://www.w3.org/2009/xmlenc11#aes256-gcm" manifest:initialisation-vector="AAAA"/>
    </manifest:encryption-data>
  </manifest:file-entry>
</manifest:manifest>"#;
    let encrypted_ods = ZipArchiveCodec::pack_compressed(&[
        (
            "mimetype".to_string(),
            OdfCodec::MIMETYPE_ODS.as_bytes().to_vec(),
        ),
        (
            "META-INF/manifest.xml".to_string(),
            manifest.as_bytes().to_vec(),
        ),
        ("content.xml".to_string(), vec![0xFF, 0xFE, 0x00, 0x01]),
    ])
    .unwrap();
    let err = OdfCodec::unpack_ods_multi(&encrypted_ods).unwrap_err();
    assert!(
        matches!(
            err,
            ConsorsOfficeError::EncryptedDocumentUnsupported(DocumentFormat::Ods)
        ),
        "expected EncryptedDocumentUnsupported(Ods), got {err:?}"
    );
}

#[test]
fn defect_02_xls_filepass_and_offcrypto_fail_closed_as_xls() {
    // 1. BIFF8 FILEPASS (0x002F) inside Workbook stream.
    let mut wb = Vec::new();
    // BOF (0x0809, len 16)
    wb.extend_from_slice(&0x0809u16.to_le_bytes());
    wb.extend_from_slice(&16u16.to_le_bytes());
    wb.extend_from_slice(&[0u8; 16]);
    // FILEPASS (0x002F, len 6)
    wb.extend_from_slice(&0x002Fu16.to_le_bytes());
    wb.extend_from_slice(&6u16.to_le_bytes());
    wb.extend_from_slice(&[1, 0, 1, 0, 0, 0]);
    // EOF (0x000A, len 0)
    wb.extend_from_slice(&0x000Au16.to_le_bytes());
    wb.extend_from_slice(&0u16.to_le_bytes());
    let filepass_xls = Ole2ContainerCodec::pack(&[("Workbook".to_string(), wb)]).unwrap();
    let err = LegacyOle2Codec::unpack_xls(&filepass_xls).unwrap_err();
    assert!(
        matches!(
            err,
            ConsorsOfficeError::EncryptedDocumentUnsupported(DocumentFormat::Xls)
        ),
        "BIFF8 FILEPASS must report DocumentFormat::Xls, got {err:?}"
    );

    // 2. Root MS-OFFCRYPTO EncryptionInfo / EncryptedPackage inside OLE2 .xls container.
    let offcrypto_xls = Ole2ContainerCodec::pack(&[
        (
            "EncryptionInfo".to_string(),
            vec![4, 0, 4, 0, 0x40, 0, 0, 0],
        ),
        ("EncryptedPackage".to_string(), vec![0u8; 32]),
    ])
    .unwrap();
    let err2 = LegacyOle2Codec::unpack_xls(&offcrypto_xls).unwrap_err();
    assert!(
        matches!(
            err2,
            ConsorsOfficeError::EncryptedDocumentUnsupported(DocumentFormat::Xls)
        ),
        "OLE2 MS-OFFCRYPTO .xls must report DocumentFormat::Xls, got {err2:?}"
    );

    // 3. Truncated BIFF8 record fails closed.
    let mut trunc_wb = Vec::new();
    trunc_wb.extend_from_slice(&0x0809u16.to_le_bytes());
    trunc_wb.extend_from_slice(&100u16.to_le_bytes());
    trunc_wb.extend_from_slice(&[0u8; 4]);
    let trunc_xls = Ole2ContainerCodec::pack(&[("Workbook".to_string(), trunc_wb)]).unwrap();
    assert!(
        LegacyOle2Codec::unpack_xls(&trunc_xls).is_err(),
        "truncated BIFF8 record must fail closed"
    );
}

#[test]
fn defect_03_ods_styles_dtd_and_corrupt_sidecar_fail_closed() {
    let valid_content = r#"<?xml version="1.0" encoding="UTF-8"?>
<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0">
  <office:body><office:spreadsheet><table:table table:name="Sheet1"><table:table-row><table:table-cell><text:p>ok</text:p></table:table-cell></table:table-row></table:table></office:spreadsheet></office:body>
</office:document-content>"#;

    // 1. DTD/XXE in styles.xml must fail closed.
    let dtd_styles = ZipArchiveCodec::pack_compressed(&[
        ("mimetype".to_string(), OdfCodec::MIMETYPE_ODS.as_bytes().to_vec()),
        ("content.xml".to_string(), valid_content.as_bytes().to_vec()),
        (
            "styles.xml".to_string(),
            b"<?xml version=\"1.0\"?><!DOCTYPE office:document-styles [<!ENTITY x \"boom\">]><office:document-styles/>".to_vec(),
        ),
    ])
    .unwrap();
    assert!(
        OdfCodec::unpack_ods_with_styling(&dtd_styles).is_err(),
        "DTD in ODS styles.xml must fail closed"
    );

    // 2. Corrupt META-INF/co-rules.xlsx sidecar must fail closed (never swallowed).
    let bad_sidecar = ZipArchiveCodec::pack_compressed(&[
        (
            "mimetype".to_string(),
            OdfCodec::MIMETYPE_ODS.as_bytes().to_vec(),
        ),
        ("content.xml".to_string(), valid_content.as_bytes().to_vec()),
        (
            "META-INF/co-rules.xlsx".to_string(),
            b"not-a-valid-zip".to_vec(),
        ),
    ])
    .unwrap();
    assert!(
        OdfCodec::unpack_ods_with_styling(&bad_sidecar).is_err(),
        "corrupt META-INF/co-rules.xlsx sidecar must fail closed"
    );
}

#[test]
fn defect_05_ods_mimetype_is_entry_zero_stored_and_validated() {
    let sheets = vec![("Sheet1".to_string(), vec![(0, 0, "hello".to_string())])];
    let ods_bytes = OdfCodec::pack_ods_multi(&sheets).unwrap();
    let mut archive = zip::ZipArchive::new(Cursor::new(&ods_bytes)).unwrap();
    let first = archive.by_index(0).unwrap();
    assert_eq!(
        first.name().unwrap(),
        "mimetype",
        "mimetype must be ZIP entry 0"
    );
    assert_eq!(
        first.compression(),
        zip::CompressionMethod::Stored,
        "mimetype must be STORED (method 0)"
    );
    drop(first);

    // Mismatched mimetype value must be rejected Fail-Closed on open.
    let bad_mime = ZipArchiveCodec::pack_compressed(&[
        (
            "mimetype".to_string(),
            b"application/vnd.oasis.opendocument.text".to_vec(),
        ),
        (
            "content.xml".to_string(),
            b"<?xml version=\"1.0\"?><office:document-content/>".to_vec(),
        ),
    ])
    .unwrap();
    assert!(
        OdfCodec::unpack_ods_multi(&bad_mime).is_err(),
        "mismatched ODS mimetype must fail closed"
    );
}

#[test]
fn defect_07_leading_apostrophe_preserved_losslessly_on_xlsx_roundtrip() {
    let sheets = vec![(
        "Sheet1".to_string(),
        vec![
            (0, 0, "'abc".to_string()),
            (0, 1, "''hello".to_string()),
            (0, 2, "'00123".to_string()),
        ],
    )];
    let bytes = OoxmlCodec::pack_xlsx_multi_styled(&sheets, &[], &[]).unwrap();
    let (back, _) = OoxmlCodec::unpack_xlsx_with_styling(&bytes).unwrap();
    let cells = &back[0].1;
    assert!(cells
        .iter()
        .any(|(r, c, v)| *r == 0 && *c == 0 && v == "'abc"));
    assert!(cells
        .iter()
        .any(|(r, c, v)| *r == 0 && *c == 1 && v == "''hello"));
    assert!(cells
        .iter()
        .any(|(r, c, v)| *r == 0 && *c == 2 && v == "'00123"));
}

#[test]
fn defect_08_csv_streaming_limits_and_cp949_roundtrip() {
    // Streaming row/col/cell limits fail closed during parse.
    assert!(parse_csv("a,b\nc,d\ne,f\n", ',', 2, 10, 100).is_err());
    assert!(parse_csv("a,b,c\n", ',', 10, 2, 100).is_err());
    assert!(parse_csv("a,b\nc,d\n", ',', 10, 10, 3).is_err());

    // CP949 Korean round-trip via table-driven EUC-KR/CP949 codec.
    let cp949_bytes = encode_cp949_bytes("한글,똠방각하\n");
    assert_eq!(decode_cp949_bytes(&cp949_bytes).unwrap(), "한글,똠방각하\n");
    let reimported = import_csv_bytes("Sheet1", &cp949_bytes, ',').unwrap();
    let utf8_back = export_csv_bytes(&reimported, "Sheet1", ',', CsvEncoding::Utf8).unwrap();
    let rows = parse_csv(std::str::from_utf8(&utf8_back).unwrap(), ',', 10, 10, 100).unwrap();
    assert_eq!(rows[0][0], "한글");
    assert_eq!(rows[0][1], "똠방각하");
}

#[test]
fn defect_09_and_11_deadline_cycle_code_stop_if_true_and_calcpr() {
    // FormulaError::Cycle serializes as ECMA-376 "#NUM!" while parsing legacy "#CYCLE!".
    assert_eq!(FormulaError::Cycle.code(), "#NUM!");
    assert_eq!(
        FormulaError::from_code("#CYCLE!"),
        Some(FormulaError::Cycle)
    );

    // Cooperative recalculation deadline enforced with zero budget.
    let mut wb_dl = WorkbookEngine::new();
    wb_dl.add_sheet("Sheet1");
    wb_dl.set_cell("Sheet1", "A1", "1").unwrap();
    wb_dl.set_cell("Sheet1", "B1", "=A1+1").unwrap();
    let mut sess = RecalcSession::with_budget(
        wb_dl,
        Budget {
            max_time: Duration::ZERO,
            ..Budget::default()
        },
    )
    .unwrap();
    let out = sess.recalculate();
    assert!(
        out.timed_out,
        "zero time budget must stop recalculation cooperatively"
    );

    // stop_if_true halts lower-priority conditional formatting rules on matched cells.
    let mut wb = WorkbookEngine::new();
    wb.add_sheet("S");
    wb.set_cell("S", "A1", "10").unwrap();
    let rules = SheetRules {
        cf: vec![
            CfRule {
                ranges: vec![CellBox {
                    row0: 0,
                    col0: 0,
                    row1: 0,
                    col1: 0,
                }],
                priority: 1,
                stop_if_true: true,
                kind: CfKind::CellIs {
                    cmp: Cmp::Greater,
                    a: "5".to_string(),
                    b: String::new(),
                },
                style: CfStyle {
                    bg: Some(0x112233),
                    ..CfStyle::default()
                },
            },
            CfRule {
                ranges: vec![CellBox {
                    row0: 0,
                    col0: 0,
                    row1: 0,
                    col1: 0,
                }],
                priority: 2,
                stop_if_true: false,
                kind: CfKind::CellIs {
                    cmp: Cmp::Greater,
                    a: "0".to_string(),
                    b: String::new(),
                },
                style: CfStyle {
                    bg: Some(0xAABBCC),
                    ..CfStyle::default()
                },
            },
        ],
        ..SheetRules::default()
    };
    let mut rt = RuleRuntime::new(rules);
    let (visuals, complete) = rt.evaluate_all(&wb, "S", None);
    assert!(complete);
    assert_eq!(visuals.len(), 1);
    assert_eq!(
        visuals[0].bg,
        Some(0x112233),
        "stop_if_true on priority 1 must prevent priority 2 from overwriting bg"
    );

    // Packed XLSX <calcPr> never emits duplicate fullCalcOnLoad attributes.
    let xlsx = OoxmlCodec::pack_xlsx_multi_styled(
        &[("Sheet1".to_string(), vec![(0, 0, "=1+1".to_string())])],
        &[],
        &[],
    )
    .unwrap();
    let entries = ZipArchiveCodec::unpack(&xlsx, &Default::default()).unwrap();
    let wb_xml = std::str::from_utf8(
        &entries
            .iter()
            .find(|e| e.path == "xl/workbook.xml")
            .unwrap()
            .data,
    )
    .unwrap();
    assert!(
        wb_xml.matches("fullCalcOnLoad").count() <= 1,
        "workbook.xml must not emit duplicate fullCalcOnLoad attributes: {wb_xml}"
    );
}

#[test]
fn adversarial_pd262_formula_depth_csv_export_broadcast_groupby_anova_fail_closed() {
    // 1. Formula parser depth caps: unary chains, postfix chains, and binary operator chains
    //    must fail closed without stack overflow.
    let deep_unary = format!("={}1", "-".repeat(256));
    assert!(
        consorsoffice_formats::sheet_engine::validate_formula_syntax(&deep_unary).is_err(),
        "deep unary chain must fail closed"
    );
    let deep_postfix = format!("=1{}", "%".repeat(256));
    assert!(
        consorsoffice_formats::sheet_engine::validate_formula_syntax(&deep_postfix).is_err(),
        "deep postfix chain must fail closed"
    );
    let deep_binary = format!("=1{}", "+1".repeat(256));
    assert!(
        consorsoffice_formats::sheet_engine::validate_formula_syntax(&deep_binary).is_err(),
        "deep binary chain must fail closed"
    );

    // 2. CSV export of a sparse sheet with a far bottom-right cell (`XFD1048576`) must fail
    //    closed with ResourceBudgetExceeded instead of dense OOM expansion.
    let mut far_wb = WorkbookEngine::new();
    far_wb.add_sheet("Sparse");
    far_wb.set_cell("Sparse", "XFD1048576", "x").unwrap();
    let csv_err = export_csv_bytes(&far_wb, "Sparse", ',', CsvEncoding::Utf8).unwrap_err();
    assert!(
        matches!(csv_err, ConsorsOfficeError::ResourceBudgetExceeded(_)),
        "sparse far-corner CSV export must fail closed with ResourceBudgetExceeded, got {csv_err:?}"
    );

    // 3. Matrix binary broadcast OOM, jagged array literals, and non-finite arithmetic fail closed.
    let mut mwb = WorkbookEngine::new();
    mwb.add_sheet("M");
    mwb.set_cell("M", "A1", "East").unwrap();
    mwb.set_cell("M", "B1", "10").unwrap();
    // Broadcast 50_000 x 1 with 1 x 50_000 = 2.5e9 cells > 200_000 cap -> #NUM!
    let oom_bcast =
        mwb.evaluate_formula_on_sheet("M", "=GROUPBY(A1:A1,B1:B1,SUM,0,0,,A1:A50000=A1:XFD1)");
    assert!(
        matches!(
            oom_bcast,
            EvaluatedCellValue::Error(FormulaError::Num | FormulaError::Value)
        ),
        "over-budget matrix broadcast must fail closed, got {oom_bcast:?}"
    );
    // Non-finite binary arithmetic inside matrix binary op -> #NUM!
    let overflow_num = mwb.evaluate_formula_on_sheet("M", "=XLOOKUP(1,{1},{1e308}*{1e308})");
    assert_eq!(
        overflow_num,
        EvaluatedCellValue::Error(FormulaError::Num),
        "overflowing matrix binary op must return #NUM!"
    );
    let nan_pow = mwb.evaluate_formula_on_sheet("M", "=XLOOKUP(1,{1},{-1}^{0.5})");
    assert_eq!(
        nan_pow,
        EvaluatedCellValue::Error(FormulaError::Num),
        "NaN power in matrix binary op must return #NUM!"
    );

    // 4. GROUPBY & PIVOTBY reject jagged ArrayLit inputs Fail-Closed without panicking.
    let jagged_gb = mwb.evaluate_formula_on_sheet("M", "=GROUPBY({1,2;3},{10;20},SUM,0,0)");
    assert_eq!(
        jagged_gb,
        EvaluatedCellValue::Error(FormulaError::Value),
        "jagged GROUPBY array literal must return #VALUE!"
    );
    let jagged_pb =
        mwb.evaluate_formula_on_sheet("M", "=PIVOTBY({1;2},{1,2;3},{10;20},SUM,0,0,,0)");
    assert_eq!(
        jagged_pb,
        EvaluatedCellValue::Error(FormulaError::Value),
        "jagged PIVOTBY array literal must return #VALUE!"
    );

    // 5. Two-factor ANOVA with unequal numeric column lengths returns Invalid instead of panicking.
    let mut anova_wb = WorkbookEngine::new();
    anova_wb.add_sheet("A");
    anova_wb.set_cell("A", "A1", "10").unwrap();
    anova_wb.set_cell("A", "A2", "20").unwrap();
    anova_wb.set_cell("A", "A3", "30").unwrap();
    anova_wb.set_cell("A", "B1", "15").unwrap();
    anova_wb.set_cell("A", "B2", "25").unwrap();
    anova_wb.set_cell("A", "B3", "not-a-number").unwrap();
    let req = analysis::AnalysisRequest {
        tool: analysis::AnalysisTool::AnovaTwoWithoutReplication,
        input_range: analysis::SheetRect {
            sheet: "A".to_string(),
            r1: 0,
            c1: 0,
            r2: 2,
            c2: 1,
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
        rand_seed: Some(1),
    };
    let anova_err = analysis::run_analysis(&anova_wb, &req, None).unwrap_err();
    assert!(
        matches!(
            anova_err,
            consorsoffice_formats::sheet_engine::whatif::WhatIfError::Invalid(_)
        ),
        "unequal-length two-factor ANOVA must return Invalid, got {anova_err:?}"
    );
}
