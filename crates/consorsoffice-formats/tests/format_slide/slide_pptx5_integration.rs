//! SLIDE engine integration & PD-262 adversarial test suite.
//!
//! Verifies end-to-end `.pptx`/`.ppsx`/`.potx`/`.odp`/`.ppt`/`.thmx` round-trips,
//! password-protected `.pptx` (`ooxml_crypto`), vector PDF export across layout/color modes,
//! isolated host fonts, first-slide PNG rasterization, and
//! Fail-Closed PD-262 security caps (ZIP entries, compression ratio, path traversal,
//! ASCII case-insensitive duplicates, and external relationship quarantine).

use std::sync::Arc;

use consorsoffice_formats::ooxml_crypto::encrypt_ooxml_agile;
use consorsoffice_formats::slide_engine::{
    apply_thmx_to_pptx, consorsoffice_slide_zip_policy, encode_slide_pdf_with_options,
    export_pptx_to_pdf_with_layout, open_pptx_oss, pack_legacy_ppt, ppt_legacy_slides_loss,
    ppt_save_loss, read_thmx_theme, register_host_slide_font, render_slide_first_png,
    unpack_legacy_ppt, unpack_slide_zip_with_quarantine, write_thmx_theme, ParsedTheme,
    SlideColorMode, SlidePdfLayout, SlidePdfOptions, MAX_SLIDE_COMPRESSION_RATIO,
    MAX_SLIDE_ENTRY_BYTES, MAX_SLIDE_TOTAL_BYTES, MAX_SLIDE_ZIP_ENTRIES,
};
use consorsoffice_formats::{
    deflate_raw, is_password_protected, ConsorsOfficeError, DocumentFormat, IeeeCrc32,
    LegacyPptPayload, LegacyPptSlide, OdfCodec, OoxmlCodec, PdfSerializer, RichSlide,
    RichSlideDeck, SlideAspect, SlideBox, SlideElement, SlideMasterLayout, SlideOrientation,
    SlideTextAlign, UniversalFormatConverter, ZipArchiveCodec, ZipSecurityPolicy,
};

fn sample_deck() -> RichSlideDeck {
    RichSlideDeck {
        title: "분기 실적 발표".to_string(),
        is_slideshow: false,
        aspect: SlideAspect::Widescreen16x9,
        orientation: SlideOrientation::Landscape,
        slides: vec![
            RichSlide {
                title: "핵심 요약".to_string(),
                layout: SlideMasterLayout::TitleSlide,
                notes: "첫 번째 슬라이드 발표자 노트입니다.".to_string(),
                elements: vec![
                    SlideElement::TextBox {
                        id: "title-1".to_string(),
                        rect: SlideBox {
                            x: 60.0,
                            y: 48.0,
                            w: 600.0,
                            h: 64.0,
                        },
                        text: "핵심 요약".to_string(),
                        font_size_pt: 28.0,
                        bold: true,
                        italic: false,
                        underline: false,
                        align: SlideTextAlign::Left,
                        color: Some("1E293B".to_string()),
                        fill: None,
                        role: None,
                    },
                    SlideElement::TextBox {
                        id: "body-1".to_string(),
                        rect: SlideBox {
                            x: 60.0,
                            y: 132.0,
                            w: 600.0,
                            h: 120.0,
                        },
                        text: "매출 24% 성장 및 영업이익 개선".to_string(),
                        font_size_pt: 18.0,
                        bold: false,
                        italic: false,
                        underline: false,
                        align: SlideTextAlign::Left,
                        color: Some("334155".to_string()),
                        fill: Some("EFF6FF".to_string()),
                        role: None,
                    },
                ],
                ..RichSlide::default()
            },
            RichSlide {
                title: "추진 계획".to_string(),
                layout: SlideMasterLayout::TitleAndContent,
                notes: "두 번째 슬라이드 세부 일정 설명.".to_string(),
                elements: vec![SlideElement::TextBox {
                    id: "body-2".to_string(),
                    rect: SlideBox {
                        x: 60.0,
                        y: 100.0,
                        w: 580.0,
                        h: 100.0,
                    },
                    text: "하반기 신규 제품 출시 준비".to_string(),
                    font_size_pt: 18.0,
                    bold: false,
                    italic: false,
                    underline: false,
                    align: SlideTextAlign::Left,
                    color: Some("0F172A".to_string()),
                    fill: None,
                    role: None,
                }],
                ..RichSlide::default()
            },
        ],
        elements_rejected: 0,
        settings: Default::default(),
    }
}

/// Builds a raw ZIP archive with arbitrary entry names, compression methods, and raw payloads.
fn build_raw_zip(entries: &[(&str, u16, &[u8], u32, u32)]) -> Vec<u8> {
    let mut out = Vec::new();
    let mut cd = Vec::new();
    for &(name, method, comp, uncomp_len, crc) in entries {
        let name_b = name.as_bytes();
        let local_off = out.len() as u32;
        out.extend_from_slice(&0x0403_4B50u32.to_le_bytes());
        out.extend_from_slice(&20u16.to_le_bytes());
        out.extend_from_slice(&0u16.to_le_bytes());
        out.extend_from_slice(&method.to_le_bytes());
        out.extend_from_slice(&0u16.to_le_bytes());
        out.extend_from_slice(&0u16.to_le_bytes());
        out.extend_from_slice(&crc.to_le_bytes());
        out.extend_from_slice(&(comp.len() as u32).to_le_bytes());
        out.extend_from_slice(&uncomp_len.to_le_bytes());
        out.extend_from_slice(&(name_b.len() as u16).to_le_bytes());
        out.extend_from_slice(&0u16.to_le_bytes());
        out.extend_from_slice(name_b);
        out.extend_from_slice(comp);

        cd.extend_from_slice(&0x0201_4B50u32.to_le_bytes());
        cd.extend_from_slice(&20u16.to_le_bytes());
        cd.extend_from_slice(&20u16.to_le_bytes());
        cd.extend_from_slice(&0u16.to_le_bytes());
        cd.extend_from_slice(&method.to_le_bytes());
        cd.extend_from_slice(&0u16.to_le_bytes());
        cd.extend_from_slice(&0u16.to_le_bytes());
        cd.extend_from_slice(&crc.to_le_bytes());
        cd.extend_from_slice(&(comp.len() as u32).to_le_bytes());
        cd.extend_from_slice(&uncomp_len.to_le_bytes());
        cd.extend_from_slice(&(name_b.len() as u16).to_le_bytes());
        cd.extend_from_slice(&0u16.to_le_bytes());
        cd.extend_from_slice(&0u16.to_le_bytes());
        cd.extend_from_slice(&0u16.to_le_bytes());
        cd.extend_from_slice(&0u16.to_le_bytes());
        cd.extend_from_slice(&0u32.to_le_bytes());
        cd.extend_from_slice(&local_off.to_le_bytes());
        cd.extend_from_slice(name_b);
    }
    let cd_off = out.len() as u32;
    let cd_size = cd.len() as u32;
    out.extend_from_slice(&cd);
    out.extend_from_slice(&0x0605_4B50u32.to_le_bytes());
    out.extend_from_slice(&0u16.to_le_bytes());
    out.extend_from_slice(&0u16.to_le_bytes());
    out.extend_from_slice(&(entries.len() as u16).to_le_bytes());
    out.extend_from_slice(&(entries.len() as u16).to_le_bytes());
    out.extend_from_slice(&cd_size.to_le_bytes());
    out.extend_from_slice(&cd_off.to_le_bytes());
    out.extend_from_slice(&0u16.to_le_bytes());
    out
}

#[test]
fn pptx_ppsx_potx_and_odp_roundtrip_via_slide_engine() {
    let deck = sample_deck();

    // .pptx round-trip + OSS parser verification
    let pptx = OoxmlCodec::pack_pptx_rich(&deck, false).expect("pack pptx");
    let decoded_pptx = OoxmlCodec::unpack_pptx_rich(&pptx).expect("unpack pptx");
    assert_eq!(decoded_pptx.slides.len(), 2);
    assert!(!decoded_pptx.is_slideshow);
    let pres = open_pptx_oss(&pptx).expect("open oss presentation");
    assert_eq!(pres.slide_count(), 2);

    // .ppsx slideshow flag round-trip
    let ppsx = OoxmlCodec::pack_pptx_rich(&deck, true).expect("pack ppsx");
    let decoded_ppsx = OoxmlCodec::unpack_pptx_rich(&ppsx).expect("unpack ppsx");
    assert!(decoded_ppsx.is_slideshow);
    assert_eq!(decoded_ppsx.slides.len(), 2);

    // .potx template content type opens cleanly
    let mut potx_entries =
        ZipArchiveCodec::unpack(&pptx, &ZipSecurityPolicy::default()).expect("unpack entries");
    for entry in &mut potx_entries {
        if entry.path == "[Content_Types].xml" {
            let xml = String::from_utf8(entry.data.clone()).expect("utf8");
            entry.data = xml
                .replace(
                    "presentationml.presentation.main+xml",
                    "presentationml.template.main+xml",
                )
                .into_bytes();
        }
    }
    let potx_pairs: Vec<(String, Vec<u8>)> =
        potx_entries.into_iter().map(|e| (e.path, e.data)).collect();
    let potx = ZipArchiveCodec::pack(&potx_pairs).expect("pack potx");
    let decoded_potx = OoxmlCodec::unpack_pptx_rich(&potx).expect("unpack potx");
    assert_eq!(decoded_potx.slides.len(), 2);
    assert_eq!(
        open_pptx_oss(&potx)
            .expect("open potx oss presentation")
            .slide_count(),
        2
    );

    // .odp round-trip
    let odp = OdfCodec::pack_odp_rich(&deck).expect("pack odp");
    let decoded_odp = OdfCodec::unpack_odp_rich(&odp).expect("unpack odp");
    assert_eq!(decoded_odp.slides.len(), 2);
    let (odp_title, odp_legacy) =
        consorsoffice_formats::slide_engine::unpack_odp(&odp).expect("unpack odp legacy");
    assert_eq!(odp_title, deck.title);
    assert_eq!(odp_legacy.len(), 2);
}

#[test]
fn legacy_ppt_roundtrip_and_loss_accounting_via_slide_engine() {
    let payload = LegacyPptPayload {
        title: "레거시 발표자료".to_string(),
        slides: vec![
            LegacyPptSlide {
                title: "1장 개요".to_string(),
                bullets: vec!["항목 가".to_string(), "항목 나".to_string()],
                notes: "첫 슬라이드 노트".to_string(),
                theme: "SignatureLavender".to_string(),
                transition: "Fade".to_string(),
            },
            LegacyPptSlide {
                title: "2장 결론".to_string(),
                bullets: vec!["최종 정리".to_string()],
                notes: String::new(),
                theme: "SignatureLavender".to_string(),
                transition: "Push".to_string(),
            },
        ],
    };
    let ppt = pack_legacy_ppt(&payload).expect("pack legacy ppt");
    assert_eq!(&ppt[..8], &[0xD0, 0xCF, 0x11, 0xE0, 0xA1, 0xB1, 0x1A, 0xE1]);
    let decoded = unpack_legacy_ppt(&ppt).expect("unpack legacy ppt");
    assert_eq!(decoded.title, "레거시 발표자료");
    assert_eq!(decoded.slides.len(), 2);
    assert_eq!(decoded.slides[0].title, "1장 개요");
    assert_eq!(decoded.slides[0].bullets, vec!["항목 가", "항목 나"]);
    assert_eq!(decoded.slides[1].title, "2장 결론");

    let deck = sample_deck();
    let loss = ppt_save_loss(&deck);
    assert_eq!(loss.notes, 2);
    assert!(!loss.is_empty());
    let legacy_loss = ppt_legacy_slides_loss(&[(
        "제목".to_string(),
        vec!["본문".to_string()],
        "노트".to_string(),
    )]);
    assert_eq!(legacy_loss.notes, 1);
}

#[test]
fn thmx_write_read_and_apply_to_pptx_via_slide_engine() {
    let theme = ParsedTheme {
        name: "오션 블루".to_string(),
        colors: [
            0x0F172A, 0xFFFFFF, 0x1E293B, 0xF8FAFC, 0x2563EB, 0x0EA5E9, 0x10B981, 0xF59E0B,
            0x8B5CF6, 0xEC4899, 0x0284C7, 0x7C3AED,
        ],
        major_font: "나눔스퀘어".to_string(),
        minor_font: "맑은 고딕".to_string(),
    };
    let thmx = write_thmx_theme(&theme).expect("write thmx");
    let read = read_thmx_theme(&thmx).expect("read thmx");
    assert_eq!(read.name, "오션 블루");
    assert_eq!(read.colors[4], 0x2563EB);
    assert_eq!(read.colors[11], 0x7C3AED);

    let pptx = OoxmlCodec::pack_pptx_rich(&sample_deck(), false).expect("pack pptx");
    let themed_pptx = apply_thmx_to_pptx(&pptx, &thmx).expect("apply thmx to pptx");
    let pres = open_pptx_oss(&themed_pptx).expect("open themed pptx");
    assert_eq!(pres.slide_count(), 2);
}

#[test]
fn encrypted_pptx_password_protection_and_wrong_password_refusal() {
    let deck = sample_deck();
    let plain_pptx = OoxmlCodec::pack_pptx_rich(&deck, false).expect("pack pptx");
    let encrypted = encrypt_ooxml_agile(&plain_pptx, "비밀번호!2026").expect("encrypt pptx");

    assert!(is_password_protected(DocumentFormat::Pptx, &encrypted));
    assert!(!is_password_protected(DocumentFormat::Pptx, &plain_pptx));

    // Unpacking without decrypting fails closed as EncryptedDocumentUnsupported.
    assert!(matches!(
        OoxmlCodec::unpack_pptx_rich(&encrypted),
        Err(ConsorsOfficeError::EncryptedDocumentUnsupported(
            DocumentFormat::Pptx
        ))
    ));
    assert!(matches!(
        open_pptx_oss(&encrypted),
        Err(ConsorsOfficeError::EncryptedDocumentUnsupported(
            DocumentFormat::Pptx
        ))
    ));

    // Wrong password fails closed.
    assert!(UniversalFormatConverter::decode_rich_full_with_password(
        &encrypted,
        Some("deck.pptx"),
        Some("틀린암호"),
    )
    .is_err());

    // Correct password unlocks and restores the full RichSlideDeck.
    let (_doc, _styling, rich_deck, was_encrypted) =
        UniversalFormatConverter::decode_rich_full_with_password(
            &encrypted,
            Some("deck.pptx"),
            Some("비밀번호!2026"),
        )
        .expect("decrypt and decode pptx");
    assert!(was_encrypted);
    let restored = rich_deck.expect("restored RichSlideDeck");
    assert_eq!(restored.slides.len(), 2);
}

#[test]
fn slide_pdf_export_modes_handouts_color_modes_and_isolated_fonts() {
    // Verify PD-262 ZIP caps enforced by slide_engine.
    let policy = consorsoffice_slide_zip_policy();
    assert_eq!(policy.max_entries, MAX_SLIDE_ZIP_ENTRIES);
    assert_eq!(
        policy.max_single_entry_uncompressed_bytes,
        MAX_SLIDE_ENTRY_BYTES as u64
    );
    assert_eq!(
        policy.max_total_uncompressed_bytes,
        MAX_SLIDE_TOTAL_BYTES as u64
    );
    assert_eq!(
        policy.max_compression_ratio,
        MAX_SLIDE_COMPRESSION_RATIO as f64
    );

    // Register a dummy buffer handle to verify isolated font registry wiring never panics.
    register_host_slide_font("TestIsolatedFace", false, false, Arc::from(&b""[..]));

    let deck = sample_deck();
    let pptx = OoxmlCodec::pack_pptx_rich(&deck, false).expect("pack pptx");

    // 1. Full slides across Color / Grayscale / BlackAndWhite
    for mode in [
        SlideColorMode::Color,
        SlideColorMode::Grayscale,
        SlideColorMode::BlackAndWhite,
    ] {
        let pdf = encode_slide_pdf_with_options(
            &deck,
            "모드 테스트",
            SlidePdfOptions {
                color_mode: mode,
                include_comments: false,
            },
        )
        .expect("encode slide pdf");
        assert!(pdf.starts_with(b"%PDF-1.7"));
        let report = PdfSerializer::inspect_readback(&pdf).expect("inspect pdf");
        assert_eq!(report.pages.len(), 2);
    }

    // 2. NotesPages layout (2 slides -> 2 portrait notes pages containing speaker notes)
    let notes_pdf = export_pptx_to_pdf_with_layout(
        &pptx,
        Some("발표자 노트"),
        SlideColorMode::Color,
        SlidePdfLayout::NotesPages,
        false,
        None,
    )
    .expect("notes pages pdf");
    let notes_report = PdfSerializer::inspect_readback(&notes_pdf).expect("inspect notes pdf");
    assert_eq!(notes_report.pages.len(), 2);
    assert!(
        notes_report.pages[0].height_pt > notes_report.pages[0].width_pt,
        "NotesPages must be portrait"
    );

    // 3. Handouts layouts (1, 2, 3, 4, 6, 9 slides per page)
    for per_page in [1u8, 2, 3, 4, 6, 9] {
        let handout_pdf = export_pptx_to_pdf_with_layout(
            &pptx,
            Some("유인물"),
            SlideColorMode::Grayscale,
            SlidePdfLayout::Handouts {
                slides_per_page: per_page,
                frame_slides: true,
            },
            false,
            None,
        )
        .expect("handout pdf");
        let report = PdfSerializer::inspect_readback(&handout_pdf).expect("inspect handout pdf");
        let expected_pages = if per_page == 1 { 2 } else { 1 };
        assert_eq!(
            report.pages.len(),
            expected_pages,
            "handout {per_page}-up page count"
        );
    }
}

#[test]
fn slide_png_rasterization_works_for_pptx_odp_and_ppt() {
    let deck = sample_deck();
    let pptx = OoxmlCodec::pack_pptx_rich(&deck, false).expect("pack pptx");
    let odp = OdfCodec::pack_odp_rich(&deck).expect("pack odp");
    let ppt = pack_legacy_ppt(&LegacyPptPayload {
        title: "래스터 테스트".to_string(),
        slides: vec![LegacyPptSlide {
            title: "첫 슬라이드".to_string(),
            bullets: vec!["본문".to_string()],
            notes: String::new(),
            theme: "SignatureLavender".to_string(),
            transition: "Fade".to_string(),
        }],
    })
    .expect("pack ppt");

    for (label, bytes) in [("pptx", &pptx), ("odp", &odp), ("ppt", &ppt)] {
        let png = render_slide_first_png(bytes, 72.0, None).expect(label);
        assert!(
            png.len() > 24 && png.starts_with(&[0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A]),
            "{label}: expected valid PNG output"
        );
        let width = u32::from_be_bytes([png[16], png[17], png[18], png[19]]);
        let height = u32::from_be_bytes([png[20], png[21], png[22], png[23]]);
        assert!(width > 0 && height > 0, "{label}: non-zero PNG dimensions");
    }
}

#[test]
fn adversarial_pd262_zip_caps_traversal_duplicates_and_external_rel_quarantine() {
    // 1. ZIP > 4,096 entries rejected fail-closed
    let names: Vec<String> = (0..=MAX_SLIDE_ZIP_ENTRIES)
        .map(|i| format!("ppt/extra/item_{i}.xml"))
        .collect();
    let tiny = b"<a/>".as_slice();
    let tiny_crc = IeeeCrc32::checksum(tiny);
    let many_entries: Vec<(&str, u16, &[u8], u32, u32)> = names
        .iter()
        .map(|n| (n.as_str(), 0u16, tiny, tiny.len() as u32, tiny_crc))
        .collect();
    let too_many_zip = build_raw_zip(&many_entries);
    let err = OoxmlCodec::unpack_pptx_rich(&too_many_zip).expect_err("over 4096 entries");
    assert!(matches!(err, ConsorsOfficeError::ResourceBudgetExceeded(_)));
    assert!(
        !err.to_string().contains("pptx5"),
        "neutral Korean error must not leak internal engine name"
    );

    // 2. DEFLATE compression ratio > 100:1 bomb rejected
    let bomb_plain = vec![0u8; 512 * 1024];
    let bomb_comp = deflate_raw(&bomb_plain);
    assert!(
        bomb_plain.len() / bomb_comp.len().max(1) > MAX_SLIDE_COMPRESSION_RATIO,
        "fixture must exceed 100:1 ratio"
    );
    let bomb_crc = IeeeCrc32::checksum(&bomb_plain);
    let bomb_zip = build_raw_zip(&[(
        "ppt/slides/slide1.xml",
        8,
        &bomb_comp,
        bomb_plain.len() as u32,
        bomb_crc,
    )]);
    assert!(matches!(
        OoxmlCodec::unpack_pptx_rich(&bomb_zip),
        Err(ConsorsOfficeError::SecurityViolation(_))
    ));

    // 3. Path traversal (`../evil.xml`) rejected
    let trav_zip = build_raw_zip(&[("../evil.xml", 0, tiny, tiny.len() as u32, tiny_crc)]);
    assert!(matches!(
        OoxmlCodec::unpack_pptx_rich(&trav_zip),
        Err(ConsorsOfficeError::SecurityViolation(_))
    ));

    // 4. ASCII case-insensitive duplicate part (`ppt/Slide1.xml` + `ppt/slide1.xml`) rejected
    let dup_zip = build_raw_zip(&[
        ("ppt/Slide1.xml", 0, tiny, tiny.len() as u32, tiny_crc),
        ("ppt/slide1.xml", 0, tiny, tiny.len() as u32, tiny_crc),
    ]);
    assert!(matches!(
        OoxmlCodec::unpack_pptx_rich(&dup_zip),
        Err(ConsorsOfficeError::SecurityViolation(_))
    ));

    // 5. External relationship quarantine (`file:`, `smb:`, UNC `\\server\share`)
    let pptx = OoxmlCodec::pack_pptx_rich(&sample_deck(), false).expect("pack base pptx");
    let mut entries =
        ZipArchiveCodec::unpack(&pptx, &ZipSecurityPolicy::default()).expect("unpack base");
    let hostile_rels = concat!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\"?>",
        "<Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\">",
        "<Relationship Id=\"rId901\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink\" Target=\"file:///etc/passwd\" TargetMode=\"External\"/>",
        "<Relationship Id=\"rId902\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink\" Target=\"smb://corp.local/secret\" TargetMode=\"External\"/>",
        "<Relationship Id=\"rId903\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink\" Target=\"\\\\fileserver\\share\\doc.pptx\" TargetMode=\"External\"/>",
        "</Relationships>"
    );
    if let Some(rel_entry) = entries
        .iter_mut()
        .find(|e| e.path == "ppt/slides/_rels/slide1.xml.rels")
    {
        rel_entry.data = hostile_rels.as_bytes().to_vec();
    } else {
        entries.push(consorsoffice_formats::ZipArchiveEntry {
            path: "ppt/slides/_rels/slide1.xml.rels".to_string(),
            data: hostile_rels.as_bytes().to_vec(),
            crc32: IeeeCrc32::checksum(hostile_rels.as_bytes()),
        });
    }
    let pairs: Vec<(String, Vec<u8>)> = entries.into_iter().map(|e| (e.path, e.data)).collect();
    let hostile_pptx = ZipArchiveCodec::pack(&pairs).expect("pack hostile rels pptx");

    let (sanitized_entries, quarantined) =
        unpack_slide_zip_with_quarantine(&hostile_pptx, &consorsoffice_slide_zip_policy(), true)
            .expect("quarantine policy opens safely while neutralizing hostile external targets");
    assert_eq!(
        quarantined.len(),
        3,
        "all three file:/smb:/UNC external targets must be quarantined"
    );
    let sanitized_entry = sanitized_entries
        .iter()
        .find(|e| e.path == "ppt/slides/_rels/slide1.xml.rels")
        .expect("sanitized rels entry");
    let sanitized_rels = std::str::from_utf8(&sanitized_entry.data).expect("utf8 rels");
    assert!(!sanitized_rels.contains("file:///etc/passwd"));
    assert!(!sanitized_rels.contains("smb://corp.local/secret"));
    assert!(!sanitized_rels.contains("\\\\fileserver\\share"));
}

#[test]
fn encrypted_slide_entry_points_and_repetitive_self_save_ratio_guard_work() {
    // 1. Encrypted PPTX must return EncryptedDocumentUnsupported(Pptx) across PDF/PNG/THMX entry points.
    let base_pptx = OoxmlCodec::pack_pptx_rich(&sample_deck(), false).expect("pack pptx");
    let enc_pptx = encrypt_ooxml_agile(&base_pptx, "pw-slide-2026").expect("encrypt pptx");
    assert!(matches!(
        consorsoffice_formats::slide_engine::export_pptx_to_pdf(
            &enc_pptx,
            None,
            consorsoffice_formats::slide_engine::SlideColorMode::Color,
            None,
        ),
        Err(ConsorsOfficeError::EncryptedDocumentUnsupported(
            consorsoffice_formats::DocumentFormat::Pptx
        ))
    ));
    assert!(matches!(
        consorsoffice_formats::slide_engine::render_slide_first_png(&enc_pptx, 72.0, None),
        Err(ConsorsOfficeError::EncryptedDocumentUnsupported(
            consorsoffice_formats::DocumentFormat::Pptx
        ))
    ));
    let theme = consorsoffice_formats::slide_engine::ParsedTheme {
        name: "T".to_string(),
        colors: [0; 12],
        major_font: "맑은 고딕".to_string(),
        minor_font: "맑은 고딕".to_string(),
    };
    let thmx = consorsoffice_formats::slide_engine::write_thmx_theme(&theme).expect("write thmx");
    assert!(matches!(
        consorsoffice_formats::slide_engine::apply_thmx_to_pptx(&enc_pptx, &thmx),
        Err(ConsorsOfficeError::EncryptedDocumentUnsupported(
            consorsoffice_formats::DocumentFormat::Pptx
        ))
    ));

    // 2. Encrypted ODP (META-INF/manifest.xml with <manifest:encryption-data>) must fail closed as
    // EncryptedDocumentUnsupported(Odp) on unpack_odp_rich and render_slide_first_png.
    let odp_mime = b"application/vnd.oasis.opendocument.presentation";
    let enc_manifest = br#"<?xml version="1.0" encoding="UTF-8"?>
<manifest:manifest xmlns:manifest="urn:oasis:names:tc:opendocument:xmlns:manifest:1.0">
  <manifest:file-entry manifest:full-path="/" manifest:media-type="application/vnd.oasis.opendocument.presentation"/>
  <manifest:file-entry manifest:full-path="content.xml" manifest:media-type="text/xml">
    <manifest:encryption-data manifest:checksum-type="SHA1/1K" manifest:checksum="AAAA">
      <manifest:algorithm manifest:algorithm-name="http://www.w3.org/2001/04/xmlenc#aes256-cbc"/>
    </manifest:encryption-data>
  </manifest:file-entry>
</manifest:manifest>"#;
    let enc_odp = ZipArchiveCodec::pack(&[
        ("mimetype".to_string(), odp_mime.to_vec()),
        ("META-INF/manifest.xml".to_string(), enc_manifest.to_vec()),
        ("content.xml".to_string(), b"ciphertext".to_vec()),
    ])
    .expect("pack encrypted odp");
    assert!(matches!(
        OdfCodec::unpack_odp_rich(&enc_odp),
        Err(ConsorsOfficeError::EncryptedDocumentUnsupported(
            consorsoffice_formats::DocumentFormat::Odp
        ))
    ));
    assert!(matches!(
        consorsoffice_formats::slide_engine::render_slide_first_png(&enc_odp, 72.0, None),
        Err(ConsorsOfficeError::EncryptedDocumentUnsupported(
            consorsoffice_formats::DocumentFormat::Odp
        ))
    ));

    // 3. Large highly-repetitive deck (>64 KiB repetitive slide XML) packed by ConsorsOffice must
    // reopen cleanly without triggering the 100:1 decompression bomb guard.
    let mut big_deck = sample_deck();
    let repeated_chunk = "A".repeat(4_000);
    for idx in 0..24 {
        big_deck.slides[0]
            .elements
            .push(consorsoffice_formats::SlideElement::TextBox {
                id: format!("rep-{idx}"),
                rect: consorsoffice_formats::SlideBox {
                    x: 10.0,
                    y: 10.0 + (idx as f64) * 10.0,
                    w: 400.0,
                    h: 20.0,
                },
                text: repeated_chunk.clone(),
                font_size_pt: 12.0,
                bold: false,
                italic: false,
                underline: false,
                color: None,
                fill: None,
                align: consorsoffice_formats::SlideTextAlign::Left,
                role: None,
            });
    }
    let rep_pptx = OoxmlCodec::pack_pptx_rich(&big_deck, false).expect("pack repetitive pptx");
    let reopened = OoxmlCodec::unpack_pptx_rich(&rep_pptx)
        .expect("self-saved repetitive pptx must reopen without hitting 100:1 bomb guard");
    assert!(reopened.slides[0].elements.len() >= 24);
}

#[test]
fn adversarial_malformed_hostile_rels_and_ppt_persist_directory_fail_closed() {
    // 1. Hostile external relationship followed by malformed XML must FAIL CLOSED (never return
    //    unsanitized XML containing `file:`/`smb:`/UNC).
    let base_pptx = OoxmlCodec::pack_pptx_rich(&sample_deck(), false).expect("pack base pptx");
    let mut entries =
        ZipArchiveCodec::unpack(&base_pptx, &ZipSecurityPolicy::default()).expect("unpack base");
    let hostile_malformed_rels = concat!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\"?>",
        "<Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\">",
        "<Relationship Id=\"rBad1\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink\" Target=\"file:///etc/passwd\" TargetMode=\"External\"/>",
        "<Relationship Id=\"rBroken\" Target=\"broken"
    );
    if let Some(rel_entry) = entries
        .iter_mut()
        .find(|e| e.path == "ppt/slides/_rels/slide1.xml.rels")
    {
        rel_entry.data = hostile_malformed_rels.as_bytes().to_vec();
    } else {
        entries.push(consorsoffice_formats::ZipArchiveEntry::new(
            "ppt/slides/_rels/slide1.xml.rels",
            hostile_malformed_rels.as_bytes().to_vec(),
        ));
    }
    let pairs: Vec<(String, Vec<u8>)> = entries.into_iter().map(|e| (e.path, e.data)).collect();
    let bad_pptx = ZipArchiveCodec::pack(&pairs).expect("pack hostile malformed rels pptx");
    assert!(matches!(
        unpack_slide_zip_with_quarantine(&bad_pptx, &consorsoffice_slide_zip_policy(), true),
        Err(ConsorsOfficeError::SecurityViolation(_))
    ));
    assert!(matches!(
        OoxmlCodec::unpack_pptx_rich(&bad_pptx),
        Err(ConsorsOfficeError::SecurityViolation(_))
    ));

    // 2. Truncated PersistDirectoryAtom with oversized count must NOT read past `dir.end`, and
    //    a UserEditAtom chain repeatedly referencing a large PersistDirectoryAtom must fail
    //    closed with ResourceBudgetExceeded instead of spinning unboundedly.
    let mut doc = Vec::new();
    // Large PersistDirectoryAtom at offset 0 with 2048 entries.
    let entry_count = 2048u32;
    let mut dir_body = Vec::with_capacity(4 + (entry_count as usize) * 4);
    let header_word = 1u32 | (entry_count << 20);
    dir_body.extend_from_slice(&header_word.to_le_bytes());
    for i in 0..entry_count {
        dir_body.extend_from_slice(&(i * 8).to_le_bytes());
    }
    doc.extend_from_slice(&0x0000u16.to_le_bytes());
    doc.extend_from_slice(&0x1772u16.to_le_bytes()); // RT_PersistDirectoryAtom
    doc.extend_from_slice(&(dir_body.len() as u32).to_le_bytes());
    doc.extend_from_slice(&dir_body);

    // Chain 150 distinct UserEditAtoms all pointing to dir_off=0 (150 * 2048 = 307,200 > 262,144).
    let mut prev_edit_off = 0u32;
    for _ in 0..150 {
        let this_off = doc.len() as u32;
        let mut ue_body = [0u8; 28];
        ue_body[0..4].copy_from_slice(&256u32.to_le_bytes());
        ue_body[4..8].copy_from_slice(&0x0003_0000u32.to_le_bytes());
        ue_body[8..12].copy_from_slice(&prev_edit_off.to_le_bytes());
        ue_body[12..16].copy_from_slice(&0u32.to_le_bytes()); // dir_off = 0
        ue_body[16..20].copy_from_slice(&1u32.to_le_bytes());
        ue_body[20..24].copy_from_slice(&4096u32.to_le_bytes());
        doc.extend_from_slice(&0x0000u16.to_le_bytes());
        doc.extend_from_slice(&0x0FF5u16.to_le_bytes()); // RT_UserEditAtom
        doc.extend_from_slice(&(ue_body.len() as u32).to_le_bytes());
        doc.extend_from_slice(&ue_body);
        prev_edit_off = this_off;
    }

    let mut cu_body = [0u8; 24];
    cu_body[0..4].copy_from_slice(&0x14u32.to_le_bytes());
    cu_body[4..8].copy_from_slice(&0xE391_C05Fu32.to_le_bytes());
    cu_body[8..12].copy_from_slice(&prev_edit_off.to_le_bytes());
    let mut cu = Vec::with_capacity(32);
    cu.extend_from_slice(&0x0000u16.to_le_bytes());
    cu.extend_from_slice(&0x0FF6u16.to_le_bytes()); // RT_CurrentUserAtom
    cu.extend_from_slice(&(cu_body.len() as u32).to_le_bytes());
    cu.extend_from_slice(&cu_body);

    let bomb_ppt = consorsoffice_formats::Ole2ContainerCodec::pack(&[
        ("Current User".to_string(), cu),
        (["Power", "Point Document"].concat(), doc),
    ])
    .expect("pack persist bomb ppt");
    assert!(matches!(
        unpack_legacy_ppt(&bomb_ppt),
        Err(ConsorsOfficeError::ResourceBudgetExceeded(_))
    ));
}
