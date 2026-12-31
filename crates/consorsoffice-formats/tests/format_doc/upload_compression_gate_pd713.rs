//! Engine-layer upload compression gate and document invariant boundary (PD-541, PD-713).
//!
//! Holds the fail-closed rejection of decompression bombs, path traversal, duplicate entries,
//! entry-count/size limits and OLE2 header amplification alongside normal office documents, and
//! pins the save-side invariant gate on thumbnail, PDF and slide-deck paths.

use consorsoffice_formats::doc_invariants::check_rich_document_invariants;
use consorsoffice_formats::ingest_gate::{
    check_upload_compression_gate, IngestGatePolicy, MAX_OPEN_INPUT_BYTES,
};
use consorsoffice_formats::{
    ConsorsOfficeError, DocumentFormat, PdfWriteOptions, RichBlock, RichDocument, RichParagraph,
    RichRun, RichSlide, RichSlideDeck, UniversalDocumentModel, UniversalFormatConverter,
    ZipArchiveCodec, ZipSecurityPolicy, MAX_SLIDES_PER_DECK,
};

const MIB: usize = 1024 * 1024;
const LOCAL_SIG: [u8; 4] = [0x50, 0x4B, 0x03, 0x04];
const EOCD_SIG: [u8; 4] = [0x50, 0x4B, 0x05, 0x06];

fn u16_at(bytes: &[u8], at: usize) -> usize {
    usize::from(u16::from_le_bytes([bytes[at], bytes[at + 1]]))
}

fn u32_at(bytes: &[u8], at: usize) -> usize {
    u32::from_le_bytes(bytes[at..at + 4].try_into().unwrap()) as usize
}

fn put_u16(bytes: &mut [u8], at: usize, value: u16) {
    bytes[at..at + 2].copy_from_slice(&value.to_le_bytes());
}

/// Central directory record offsets in archive order.
fn central_offsets(archive: &[u8]) -> Vec<usize> {
    let eocd = archive
        .windows(4)
        .rposition(|w| w == EOCD_SIG)
        .expect("EOCD");
    let count = u16_at(archive, eocd + 10);
    let mut at = u32_at(archive, eocd + 16);
    let mut offsets = Vec::with_capacity(count);
    for _ in 0..count {
        offsets.push(at);
        let end = at
            + 46
            + u16_at(archive, at + 28)
            + u16_at(archive, at + 30)
            + u16_at(archive, at + 32);
        at = end;
    }
    offsets
}

/// Renames entry `index` in both headers without changing its length.
fn rename_entry(archive: &[u8], index: usize, bytes: &[u8]) -> Vec<u8> {
    let mut out = archive.to_vec();
    let central = central_offsets(archive)[index];
    let local = u32_at(archive, central + 42);
    assert_eq!(&archive[local..local + 4], &LOCAL_SIG);
    let central_name = central + 46;
    let local_name = local + 30;
    assert_eq!(
        &archive[central_name..central_name + bytes.len()],
        &archive[local_name..local_name + bytes.len()],
        "local and central names must agree before renaming"
    );
    out[central_name..central_name + bytes.len()].copy_from_slice(bytes);
    out[local_name..local_name + bytes.len()].copy_from_slice(bytes);
    out
}

fn pack_with_path(placeholder: &str, data: &[u8]) -> Vec<u8> {
    ZipArchiveCodec::pack(&[(placeholder.to_string(), data.to_vec())]).expect("pack stored zip")
}

#[test]
fn gate_input_and_container_limits_match_the_open_boundary() {
    assert_eq!(MAX_OPEN_INPUT_BYTES, 64 * MIB);
    let policy = IngestGatePolicy::for_open();
    assert_eq!(policy.max_input_bytes, 64 * MIB);
    assert_eq!(policy.max_entries, 4_096);
    assert_eq!(policy.max_single_entry_bytes, 128 * MIB as u64);
    assert_eq!(policy.max_total_uncompressed_bytes, 512 * MIB as u64);
    assert_eq!(policy.max_entry_ratio, 100.0);
    assert_eq!(policy.max_archive_ratio, 100.0);
}

#[test]
fn gate_rejects_path_traversal_and_absolute_entries() {
    let hostile_paths: [&str; 6] = [
        "../evil.xml",
        "/abs/evil.xml",
        "word\\evil.xml",
        "C:evil.xml",
        "word/../../evil.xml",
        "word//evil.xml",
    ];
    for path in hostile_paths {
        let placeholder = "x".repeat(path.len());
        let mut zip = pack_with_path(&placeholder, b"<x/>");
        zip = rename_entry(&zip, 0, path.as_bytes());
        let result = check_upload_compression_gate(&zip, &IngestGatePolicy::for_open());
        assert!(
            matches!(result, Err(ConsorsOfficeError::SecurityViolation(_))),
            "path {path:?} must be rejected: {result:?}"
        );
    }
}

#[test]
fn gate_rejects_invalid_utf8_and_unsupported_compression_entries() {
    let mut bad_utf8 = pack_with_path("xxxxxx", b"<x/>");
    bad_utf8 = rename_entry(&bad_utf8, 0, b"a\xFF.xml");
    assert!(matches!(
        check_upload_compression_gate(&bad_utf8, &IngestGatePolicy::for_open()),
        Err(ConsorsOfficeError::InvalidUtf8(_))
    ));

    let mut bad_method = pack_with_path("a.xml", b"<x/>");
    let central = central_offsets(&bad_method)[0];
    let local = u32_at(&bad_method, central + 42);
    put_u16(&mut bad_method, local + 8, 12);
    put_u16(&mut bad_method, central + 10, 12);
    assert!(matches!(
        check_upload_compression_gate(&bad_method, &IngestGatePolicy::for_open()),
        Err(ConsorsOfficeError::CorruptedContainer(_))
    ));

    let mut empty = vec![0_u8; 22];
    empty[..4].copy_from_slice(&EOCD_SIG);
    assert!(matches!(
        check_upload_compression_gate(&empty, &IngestGatePolicy::for_open()),
        Err(ConsorsOfficeError::CorruptedContainer(_))
    ));
}

#[test]
fn gate_rejects_duplicate_entry_paths_not_a_silent_overwrite() {
    let zip = ZipArchiveCodec::pack(&[
        ("a.xml".to_string(), b"one".to_vec()),
        ("b.xml".to_string(), b"two".to_vec()),
    ])
    .expect("pack two entries");
    let duplicated = rename_entry(&zip, 1, b"a.xml");
    assert!(matches!(
        check_upload_compression_gate(&duplicated, &IngestGatePolicy::for_open()),
        Err(ConsorsOfficeError::SecurityViolation(_))
    ));
}

#[test]
fn gate_rejects_too_many_entries_and_oversized_entries() {
    let entries: Vec<(String, Vec<u8>)> = (0..3)
        .map(|i| (format!("part{i}.xml"), b"<x/>".to_vec()))
        .collect();
    let zip = ZipArchiveCodec::pack(&entries).expect("pack three entries");
    let count_policy = IngestGatePolicy {
        max_entries: 2,
        ..IngestGatePolicy::for_open()
    };
    assert!(matches!(
        check_upload_compression_gate(&zip, &count_policy),
        Err(ConsorsOfficeError::SecurityViolation(_))
    ));

    let large = pack_with_path("a.bin", &vec![0_u8; 2_049]);
    let single_policy = IngestGatePolicy {
        max_single_entry_bytes: 2_048,
        max_total_uncompressed_bytes: 1 << 20,
        max_entry_ratio: f64::INFINITY,
        max_archive_ratio: f64::INFINITY,
        ..IngestGatePolicy::for_open()
    };
    let err = check_upload_compression_gate(&large, &single_policy).unwrap_err();
    assert!(
        matches!(&err, ConsorsOfficeError::ResourceBudgetExceeded(msg) if msg.contains("a.bin") && msg.contains("2048 bytes")),
        "oversized entry must name the entry limit: {err:?}"
    );

    let two = ZipArchiveCodec::pack(&[
        ("a.bin".to_string(), vec![b'a'; 2_600]),
        ("b.bin".to_string(), vec![b'b'; 2_600]),
    ])
    .expect("pack two entries");
    let total_policy = IngestGatePolicy {
        max_single_entry_bytes: 4_096,
        max_total_uncompressed_bytes: 5_000,
        max_entry_ratio: f64::INFINITY,
        max_archive_ratio: f64::INFINITY,
        ..IngestGatePolicy::for_open()
    };
    let err = check_upload_compression_gate(&two, &total_policy).unwrap_err();
    assert!(
        matches!(&err, ConsorsOfficeError::ResourceBudgetExceeded(msg) if msg.contains("ZIP 컨테이너") && msg.contains("5000 bytes")),
        "aggregate size overrun must name the container limit: {err:?}"
    );
}

#[test]
fn gate_rejects_compression_ratio_bomb_with_measured_ratio() {
    let bomb =
        ZipArchiveCodec::pack_deflate(&[("word/document.xml".to_string(), vec![0_u8; 512 * 1024])])
            .expect("pack deflated bomb");
    assert!(bomb.len() < 4_096, "bomb is {} bytes", bomb.len());
    let err = check_upload_compression_gate(&bomb, &IngestGatePolicy::for_open()).unwrap_err();
    match err {
        ConsorsOfficeError::DecompressionBombDetected { ratio, max_ratio } => {
            assert!(ratio > 100.0, "ratio {ratio} must exceed 100x");
            assert_eq!(max_ratio, 100.0);
        }
        other => panic!("expected decompression bomb rejection, got {other:?}"),
    }
}

#[test]
fn gate_rejects_nested_archive_flood_and_ole2_header_amplification() {
    let nested: Vec<(String, Vec<u8>)> = (0..9)
        .map(|i| (format!("nested/part{i}.zip"), b"PK\x05\x06".to_vec()))
        .collect();
    let zip = ZipArchiveCodec::pack_compressed(&nested).expect("pack nested archives");
    assert!(matches!(
        check_upload_compression_gate(&zip, &IngestGatePolicy::for_open()),
        Err(ConsorsOfficeError::SecurityViolation(_))
    ));

    let mut fake = vec![0_u8; 512];
    fake[..8].copy_from_slice(&[0xD0, 0xCF, 0x11, 0xE0, 0xA1, 0xB1, 0x1A, 0xE1]);
    fake[30..32].copy_from_slice(&9_u16.to_le_bytes());
    fake[44..48].copy_from_slice(&1_000_000_u32.to_le_bytes());
    assert!(matches!(
        check_upload_compression_gate(&fake, &IngestGatePolicy::for_open()),
        Err(ConsorsOfficeError::SecurityViolation(_))
    ));
}

#[test]
fn normal_office_documents_pass_the_gate_and_decode_with_invariants() {
    let doc = RichDocument {
        title: "정상 문서".to_string(),
        blocks: vec![RichBlock::Paragraph(Box::new(RichParagraph {
            runs: vec![RichRun::plain("정상 본문 텍스트입니다.")],
            heading_level: 1,
            ..RichParagraph::default()
        }))],
        ..RichDocument::default()
    };
    assert!(check_rich_document_invariants(&doc).is_ok());
    for (format, name) in [
        (DocumentFormat::Docx, "normal.docx"),
        (DocumentFormat::Odt, "normal.odt"),
        (DocumentFormat::Hwpx, "normal.hwpx"),
    ] {
        let bytes = UniversalFormatConverter::encode_rich(&doc, format, None).expect("encode");
        let report = check_upload_compression_gate(&bytes, &IngestGatePolicy::for_open())
            .expect("normal document must pass gate");
        assert_eq!(report.container_kind, "zip");
        assert!(report.entry_count >= 2, "{name}: {:?}", report);
        assert!(report.total_uncompressed_bytes > 0);
        let decoded = UniversalFormatConverter::decode_rich(&bytes, Some(name)).expect("decode");
        assert!(!decoded.title.is_empty() || !decoded.warnings.is_empty());
    }

    let sheet_model = UniversalDocumentModel {
        title: "정상 시트".to_string(),
        sheet_cells: vec![(0, 0, "10".to_string()), (0, 1, "=A1*2".to_string())],
        ..UniversalDocumentModel::default()
    };
    let xlsx = UniversalFormatConverter::encode(&sheet_model, DocumentFormat::Xlsx).expect("xlsx");
    let sheet_report = check_upload_compression_gate(&xlsx, &IngestGatePolicy::for_open())
        .expect("xlsx must pass gate");
    assert_eq!(sheet_report.container_kind, "zip");
    UniversalFormatConverter::decode_rich(&xlsx, Some("normal.xlsx")).expect("decode xlsx");

    let deck = RichSlideDeck {
        title: "정상 발표".to_string(),
        slides: vec![RichSlide::default()],
        ..RichSlideDeck::default()
    };
    let pptx =
        UniversalFormatConverter::encode_rich_slides(&deck, DocumentFormat::Pptx).expect("pptx");
    let slide_report = check_upload_compression_gate(&pptx, &IngestGatePolicy::for_open())
        .expect("pptx must pass gate");
    assert_eq!(slide_report.container_kind, "zip");
    UniversalFormatConverter::decode_rich(&pptx, Some("normal.pptx")).expect("decode pptx");

    // A stored archive round-trips intact through the normal reader policy too.
    let stored = ZipArchiveCodec::pack(&[("a.xml".to_string(), b"<a/>".to_vec())]).unwrap();
    assert!(
        ZipArchiveCodec::unpack(&stored, &ZipSecurityPolicy::default())
            .expect("stored archive")
            .len()
            == 1
    );
    let flat = check_upload_compression_gate(b"plain text", &IngestGatePolicy::for_open()).unwrap();
    assert_eq!(flat.container_kind, "flat");
}

#[test]
fn save_boundaries_reject_broken_documents_on_thumbnail_pdf_and_slide_paths() {
    let broken = RichDocument {
        blocks: vec![RichBlock::Paragraph(Box::new(RichParagraph {
            runs: vec![RichRun::plain("깨진 제목")],
            heading_level: 9,
            ..RichParagraph::default()
        }))],
        ..RichDocument::default()
    };
    assert!(matches!(
        UniversalFormatConverter::encode_rich_with_thumbnail(
            &broken,
            DocumentFormat::Docx,
            None,
            Some(b"not-a-png"),
        ),
        Err(ConsorsOfficeError::CorruptedContainer(_))
    ));
    assert!(matches!(
        UniversalFormatConverter::encode_rich_pdf_checked(&broken, &PdfWriteOptions::default()),
        Err(ConsorsOfficeError::CorruptedContainer(_))
    ));

    let good = RichDocument {
        title: "정상".to_string(),
        blocks: vec![RichBlock::Paragraph(Box::new(RichParagraph {
            runs: vec![RichRun::plain("본문")],
            ..RichParagraph::default()
        }))],
        ..RichDocument::default()
    };
    assert!(
        UniversalFormatConverter::encode_rich_pdf_checked(&good, &PdfWriteOptions::default())
            .is_ok()
    );

    let too_many = RichSlideDeck {
        slides: vec![RichSlide::default(); MAX_SLIDES_PER_DECK + 1],
        ..RichSlideDeck::default()
    };
    assert!(matches!(
        UniversalFormatConverter::encode_rich_slides(&too_many, DocumentFormat::Ppt),
        Err(ConsorsOfficeError::ResourceBudgetExceeded(_))
    ));
}
