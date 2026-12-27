//! Phase 2 TDD & adversarial tests:
//! 1. Extended slide layout lint (`DensityBudgetExceeded`, `FontFloorViolation`, `MasterStyleDrift`)
//! 2. 5-part OOXML package integrity validator (`validate_ooxml_package`) for PPTX and DOCX
//! 3. PPTX `master_layout_id` and `placeholder_idx` XML emission & round-trip preservation

use consorsoffice_formats::slide_engine::open_pptx5_session;
use consorsoffice_formats::{
    deflate_raw, deflate_zlib, lint_slide_deck, lint_slide_deck_with_config,
    validate_ooxml_package, ColorScheme, ConsorsOfficeError, DeckSettings, DocumentFormat,
    ElementFx, IeeeCrc32, LayoutIssueKind, OoxmlCodec, OoxmlIntegrityCheck, OoxmlPackageKind,
    RichBlock, RichDocument, RichImage, RichParagraph, RichRun, RichSlide, RichSlideDeck,
    RichTable, SlideAspect, SlideBox, SlideElement, SlideExt, SlideLintConfig, SlideMasterLayout,
    SlideOrientation, SlidePlaceholderRole, SlideRichParagraph, SlideShapeType, SlideTextAlign,
    SlideTextRun, SlideTransition, ThemeFontScheme, UniversalFormatConverter, ZipArchiveCodec,
    ZipSecurityPolicy,
};

fn make_png(width: u32, height: u32) -> Vec<u8> {
    let chunk = |kind: &[u8; 4], data: &[u8]| {
        let mut out = (data.len() as u32).to_be_bytes().to_vec();
        out.extend_from_slice(kind);
        out.extend_from_slice(data);
        let crc = IeeeCrc32::update(IeeeCrc32::checksum(kind), data);
        out.extend_from_slice(&crc.to_be_bytes());
        out
    };
    let mut ihdr = Vec::with_capacity(13);
    ihdr.extend_from_slice(&width.to_be_bytes());
    ihdr.extend_from_slice(&height.to_be_bytes());
    ihdr.extend_from_slice(&[8, 2, 0, 0, 0]);
    let raw = vec![0u8; height as usize * (1 + width as usize * 3)];
    let mut png = vec![0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A];
    png.extend(chunk(b"IHDR", &ihdr));
    png.extend(chunk(b"IDAT", &deflate_zlib(&raw)));
    png.extend(chunk(b"IEND", &[]));
    png
}

fn textbox(
    id: &str,
    [x, y, w, h]: [f64; 4],
    text: &str,
    font_size_pt: f64,
    role: Option<SlidePlaceholderRole>,
) -> SlideElement {
    SlideElement::TextBox {
        id: id.to_string(),
        rect: SlideBox { x, y, w, h },
        text: text.to_string(),
        font_size_pt,
        bold: false,
        italic: false,
        underline: false,
        align: SlideTextAlign::Left,
        color: None,
        fill: None,
        role,
    }
}

fn rect_shape(id: &str, x: f64, y: f64, w: f64, h: f64, text: &str, pt: f64) -> SlideElement {
    SlideElement::Shape {
        id: id.to_string(),
        rect: SlideBox { x, y, w, h },
        shape_type: SlideShapeType::Rect,
        text: text.to_string(),
        fill: None,
        stroke: None,
        stroke_width_pt: 1.0,
        color: None,
        font_size_pt: pt,
        bold: false,
        italic: false,
        underline: false,
        align: SlideTextAlign::Center,
    }
}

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

fn mutate_zip(bytes: &[u8], edit: impl FnOnce(&mut Vec<(String, Vec<u8>)>)) -> Vec<u8> {
    let entries = ZipArchiveCodec::unpack(bytes, &ZipSecurityPolicy::default()).expect("unpack");
    let mut pairs: Vec<(String, Vec<u8>)> = entries.into_iter().map(|e| (e.path, e.data)).collect();
    edit(&mut pairs);
    ZipArchiveCodec::pack(&pairs).expect("repack")
}

fn rich_sample_pptx() -> Vec<u8> {
    let img = RichImage::new(make_png(64, 64), "샘플 그림").expect("png");
    let deck = RichSlideDeck {
        title: "무결성 검증 발표".to_string(),
        is_slideshow: false,
        aspect: SlideAspect::Widescreen16x9,
        orientation: SlideOrientation::Landscape,
        slides: vec![RichSlide {
            title: "개요".to_string(),
            bullets: vec!["핵심 지표 요약".to_string()],
            notes: "발표자 메모".to_string(),
            layout: SlideMasterLayout::TitleAndContent,
            transition: SlideTransition::Fade,
            elements: vec![
                SlideElement::Image {
                    id: "img-1".to_string(),
                    rect: SlideBox {
                        x: 560.0,
                        y: 120.0,
                        w: 180.0,
                        h: 180.0,
                    },
                    image: img,
                    alt: "로고".to_string(),
                },
                SlideElement::Table {
                    id: "tbl-1".to_string(),
                    rect: SlideBox {
                        x: 60.0,
                        y: 340.0,
                        w: 400.0,
                        h: 100.0,
                    },
                    rows: vec![
                        vec!["항목".into(), "값".into()],
                        vec!["매출".into(), "120".into()],
                    ],
                    header_row: true,
                    fill: None,
                },
            ],
            ext: SlideExt::default(),
        }],
        elements_rejected: 0,
        settings: DeckSettings::default(),
    };
    OoxmlCodec::pack_pptx_rich(&deck, false).expect("pack pptx")
}

fn rich_sample_docx() -> Vec<u8> {
    let img = RichImage::new(make_png(48, 48), "문서 그림").expect("png");
    let doc = RichDocument {
        title: "무결성 문서".to_string(),
        blocks: vec![
            RichBlock::Paragraph(Box::new(RichParagraph {
                runs: vec![RichRun::plain("1장 개요")],
                heading_level: 1,
                ..RichParagraph::default()
            })),
            RichBlock::Paragraph(Box::new(RichParagraph {
                runs: vec![RichRun::plain("본문 문단입니다.")],
                ..RichParagraph::default()
            })),
            RichBlock::Image(img),
            RichBlock::Table(RichTable::new(vec![
                vec!["구분".into(), "수치".into()],
                vec!["A".into(), "10".into()],
            ])),
        ],
        ..RichDocument::default()
    };
    UniversalFormatConverter::encode_rich(&doc, DocumentFormat::Docx, None).expect("pack docx")
}

#[test]
fn slide_lint_detects_density_budget_exceeded_emu_area_and_text_density() {
    let words_85 = (1..=85)
        .map(|i| format!("word{i}"))
        .collect::<Vec<_>>()
        .join(" ");

    let deck = RichSlideDeck {
        title: "밀도 린트".to_string(),
        is_slideshow: false,
        aspect: SlideAspect::Widescreen16x9, // 960 x 540 = 518,400 pt^2
        orientation: SlideOrientation::Landscape,
        slides: vec![
            // Slide 1: Two non-background shapes occupying 2 * (420 * 400) = 336,000 / 518,400 = 64.8% > 60%
            RichSlide {
                title: "과밀 도형".to_string(),
                layout: SlideMasterLayout::TitleAndContent,
                elements: vec![
                    rect_shape("left-big", 40.0, 80.0, 420.0, 400.0, "좌측", 18.0),
                    rect_shape("right-big", 500.0, 80.0, 420.0, 400.0, "우측", 18.0),
                ],
                ..RichSlide::default()
            },
            // Slide 2: Full-bleed background shape (>=90%) excluded + compact content -> 0 density issues
            RichSlide {
                title: "배경 제외".to_string(),
                layout: SlideMasterLayout::TitleAndContent,
                elements: vec![
                    rect_shape("bg-full", 0.0, 0.0, 960.0, 540.0, "", 18.0),
                    textbox(
                        "compact",
                        [60.0, 120.0, 300.0, 80.0],
                        "간결한 본문",
                        18.0,
                        None,
                    ),
                ],
                ..RichSlide::default()
            },
            // Slide 3: >80 words on one slide (box occupies 700x360 = 48.6% < 60% so only word density fires)
            RichSlide {
                title: "장문 슬라이드".to_string(),
                layout: SlideMasterLayout::TitleAndContent,
                elements: vec![textbox(
                    "long-copy",
                    [40.0, 80.0, 700.0, 360.0],
                    &words_85,
                    16.0,
                    Some(SlidePlaceholderRole::Body),
                )],
                ..RichSlide::default()
            },
            // Slide 4: 8 bullets (>7)
            RichSlide {
                title: "글머리 과다".to_string(),
                layout: SlideMasterLayout::TitleAndContent,
                bullets: (1..=8).map(|i| format!("핵심 항목 {i}")).collect(),
                ..RichSlide::default()
            },
            // Slide 5: 7 bullets (at limit, allowed)
            RichSlide {
                title: "적정 글머리".to_string(),
                layout: SlideMasterLayout::TitleAndContent,
                bullets: (1..=7).map(|i| format!("핵심 항목 {i}")).collect(),
                ..RichSlide::default()
            },
        ],
        elements_rejected: 0,
        settings: DeckSettings::default(),
    };

    let report = lint_slide_deck(&deck);
    let density_slides: Vec<usize> = report
        .issues
        .iter()
        .filter(|i| i.kind == LayoutIssueKind::DensityBudgetExceeded)
        .map(|i| i.page_or_slide)
        .collect();
    assert_eq!(report.density_budget_count, 3, "{:?}", report.issues);
    assert_eq!(density_slides, vec![1, 3, 4], "{:?}", report.issues);
}

#[test]
fn slide_lint_detects_font_floor_violation_and_exempts_footer_placeholders() {
    let mut slide = RichSlide {
        title: "글꼴 하한".to_string(),
        layout: SlideMasterLayout::TitleAndContent,
        elements: vec![
            textbox(
                "body-small",
                [40.0, 100.0, 300.0, 60.0],
                "작은 본문",
                11.0,
                Some(SlidePlaceholderRole::Body),
            ),
            rect_shape("shape-small", 380.0, 100.0, 200.0, 60.0, "작은 도형", 12.0),
            textbox(
                "body-ok",
                [40.0, 200.0, 300.0, 60.0],
                "정상 14pt",
                14.0,
                Some(SlidePlaceholderRole::Body),
            ),
            textbox(
                "rich-small",
                [380.0, 200.0, 300.0, 60.0],
                "혼합 문단",
                18.0,
                None,
            ),
            textbox(
                "footer-ph",
                [40.0, 490.0, 240.0, 30.0],
                "기밀 문서",
                10.0,
                None,
            ),
            textbox("slide-number", [820.0, 490.0, 100.0, 30.0], "1", 9.0, None),
        ],
        ..RichSlide::default()
    };
    // Run-level 10pt font inside rich-small
    slide.ext.fx_mut("rich-small").paragraphs = vec![SlideRichParagraph {
        runs: vec![
            SlideTextRun {
                text: "큰 글씨 ".into(),
                font_size_pt: Some(18.0),
                ..SlideTextRun::default()
            },
            SlideTextRun {
                text: "각주 크기".into(),
                font_size_pt: Some(10.0),
                ..SlideTextRun::default()
            },
        ],
        ..SlideRichParagraph::default()
    }];
    // Bind footer-ph to ECMA-376 footer placeholder idx 11 (exempt)
    slide.ext.fx_mut("footer-ph").placeholder_idx = Some(11);

    let deck = RichSlideDeck {
        title: "글꼴 하한 검증".to_string(),
        slides: vec![slide],
        ..RichSlideDeck::default()
    };

    let report = lint_slide_deck(&deck);
    let flagged: Vec<&str> = report
        .issues
        .iter()
        .filter(|i| i.kind == LayoutIssueKind::FontFloorViolation)
        .map(|i| i.target_id.as_str())
        .collect();
    assert_eq!(report.font_floor_count, 3, "{:?}", report.issues);
    assert_eq!(flagged, vec!["body-small", "shape-small", "rich-small"]);

    // Configurable floor (16pt) also catches body-ok (14pt)
    let strict = lint_slide_deck_with_config(
        &deck,
        SlideLintConfig {
            min_font_pt: 16.0,
            ..SlideLintConfig::default()
        },
    );
    assert_eq!(strict.font_floor_count, 4, "{:?}", strict.issues);
    assert!(strict
        .issues
        .iter()
        .any(|i| i.kind == LayoutIssueKind::FontFloorViolation && i.target_id == "body-ok"));
}

#[test]
fn slide_lint_detects_master_style_drift_fonts_colors_and_placeholders() {
    let scheme = ColorScheme::checked(
        "Corp",
        &[
            "0F172A".into(),
            "FFFFFF".into(),
            "1E293B".into(),
            "F8FAFC".into(),
            "2563EB".into(),
            "0EA5E9".into(),
            "10B981".into(),
            "F59E0B".into(),
            "8B5CF6".into(),
            "EC4899".into(),
            "0284C7".into(),
            "7C3AED".into(),
        ],
    )
    .expect("color scheme");
    let fonts =
        ThemeFontScheme::checked("CorpFonts", "Pretendard", "맑은 고딕", "Inter", "맑은 고딕")
            .expect("font scheme");

    // Slide 1: Off-theme font, off-theme color, and 4 distinct font families
    let mut s1 = RichSlide {
        title: "스타일 이탈".to_string(),
        layout: SlideMasterLayout::TitleAndContent,
        elements: vec![
            SlideElement::TextBox {
                id: "off-font-color".into(),
                rect: SlideBox {
                    x: 40.0,
                    y: 100.0,
                    w: 200.0,
                    h: 60.0,
                },
                text: "이탈 텍스트".into(),
                font_size_pt: 18.0,
                bold: false,
                italic: false,
                underline: false,
                align: SlideTextAlign::Left,
                color: Some("FF00FF".into()), // off-theme!
                fill: None,
                role: Some(SlidePlaceholderRole::Body),
            },
            textbox("f2", [260.0, 100.0, 160.0, 60.0], "둘째", 18.0, None),
            textbox("f3", [440.0, 100.0, 160.0, 60.0], "셋째", 18.0, None),
            textbox("f4", [620.0, 100.0, 160.0, 60.0], "넷째", 18.0, None),
        ],
        ..RichSlide::default()
    };
    s1.ext.fx_mut("off-font-color").font = Some("Comic Sans MS".into());
    s1.ext.fx_mut("f2").font = Some("Arial".into());
    s1.ext.fx_mut("f3").font = Some("Georgia".into());
    s1.ext.fx_mut("f4").font = Some("Courier New".into());

    // Slide 2: Master layout ID mismatch + invalid placeholder_idx
    let mut s2 = RichSlide {
        title: "레이아웃 불일치".to_string(),
        layout: SlideMasterLayout::TwoColumn,
        elements: vec![textbox(
            "bad-ph",
            [40.0, 120.0, 300.0, 60.0],
            "본문",
            18.0,
            None,
        )],
        ..RichSlide::default()
    };
    s2.set_master_layout_id(Some("titleSlide".into())); // TitleSlide != TwoColumn
    s2.set_element_placeholder_idx("bad-ph", Some(9)); // invalid for TwoColumn

    // Slide 3: Standard layout claimed with master_layout_id but zero bound placeholders
    let mut s3 = RichSlide {
        title: String::new(),
        bullets: Vec::new(),
        layout: SlideMasterLayout::TitleAndContent,
        elements: vec![textbox(
            "free-tb",
            [40.0, 120.0, 300.0, 60.0],
            "미바인딩",
            18.0,
            None,
        )],
        ..RichSlide::default()
    };
    s3.set_master_layout_id(Some("titleAndContent".into()));

    // Slide 4: Clean on-theme slide with valid master layout & placeholder bindings
    let mut s4 = RichSlide {
        title: String::new(),
        bullets: Vec::new(),
        layout: SlideMasterLayout::TitleAndContent,
        elements: vec![
            SlideElement::TextBox {
                id: "clean-title".into(),
                rect: SlideBox {
                    x: 60.0,
                    y: 30.0,
                    w: 800.0,
                    h: 60.0,
                },
                text: "정상 제목".into(),
                font_size_pt: 28.0,
                bold: true,
                italic: false,
                underline: false,
                align: SlideTextAlign::Left,
                color: Some("0F172A".into()),
                fill: None,
                role: Some(SlidePlaceholderRole::Title),
            },
            SlideElement::TextBox {
                id: "clean-body".into(),
                rect: SlideBox {
                    x: 60.0,
                    y: 120.0,
                    w: 800.0,
                    h: 120.0,
                },
                text: "정상 본문".into(),
                font_size_pt: 18.0,
                bold: false,
                italic: false,
                underline: false,
                align: SlideTextAlign::Left,
                color: Some("2563EB".into()),
                fill: None,
                role: Some(SlidePlaceholderRole::Body),
            },
        ],
        ..RichSlide::default()
    };
    s4.set_master_layout_id(Some("titleAndContent".into()));
    s4.set_element_placeholder_idx("clean-title", Some(0));
    s4.set_element_placeholder_idx("clean-body", Some(1));
    s4.ext.fx_mut("clean-title").font = Some("Pretendard".into());
    s4.ext.fx_mut("clean-body").font = Some("Inter".into());

    let deck = RichSlideDeck {
        title: "마스터 드리프트 검증".to_string(),
        slides: vec![s1, s2, s3, s4],
        settings: DeckSettings {
            color_scheme: Some(scheme),
            font_scheme: Some(fonts),
            ..DeckSettings::default()
        },
        ..RichSlideDeck::default()
    };

    let report = lint_slide_deck(&deck);
    assert!(report.master_drift_count >= 5, "{:?}", report.issues);
    assert!(report.issues.iter().any(|i| {
        i.kind == LayoutIssueKind::MasterStyleDrift
            && i.page_or_slide == 1
            && i.target_id == "off-font-color"
    }));
    assert!(report.issues.iter().any(|i| {
        i.kind == LayoutIssueKind::MasterStyleDrift
            && i.page_or_slide == 1
            && i.target_id == "slide-1-fonts"
    }));
    assert!(report.issues.iter().any(|i| {
        i.kind == LayoutIssueKind::MasterStyleDrift
            && i.page_or_slide == 2
            && i.target_id == "slide-2-master"
    }));
    assert!(report.issues.iter().any(|i| {
        i.kind == LayoutIssueKind::MasterStyleDrift
            && i.page_or_slide == 2
            && i.target_id == "bad-ph"
    }));
    assert!(report
        .issues
        .iter()
        .any(|i| { i.kind == LayoutIssueKind::MasterStyleDrift && i.page_or_slide == 3 }));
    // Slide 4 must have ZERO MasterStyleDrift issues
    assert!(
        !report
            .issues
            .iter()
            .any(|i| i.kind == LayoutIssueKind::MasterStyleDrift && i.page_or_slide == 4),
        "clean slide 4 must not drift: {:?}",
        report.issues
    );
}

#[test]
fn validate_ooxml_package_accepts_valid_generated_pptx_and_docx() {
    let pptx = rich_sample_pptx();
    let pptx_report = validate_ooxml_package(&pptx).expect("validate valid pptx");
    assert!(pptx_report.valid, "{:?}", pptx_report.issues);
    assert_eq!(pptx_report.package_kind, OoxmlPackageKind::Pptx);
    assert!(pptx_report.issues.is_empty());
    assert!(pptx_report.media_part_count >= 1);
    assert_eq!(pptx_report.quarantined_external_rels, 0);

    let docx = rich_sample_docx();
    let docx_report = validate_ooxml_package(&docx).expect("validate valid docx");
    assert!(docx_report.valid, "{:?}", docx_report.issues);
    assert_eq!(docx_report.package_kind, OoxmlPackageKind::Docx);
    assert!(docx_report.issues.is_empty());
    assert!(docx_report.media_part_count >= 1);
    assert_eq!(docx_report.quarantined_external_rels, 0);
}

#[test]
fn validate_ooxml_package_catches_check1_zip_structure_and_pd262_bounds() {
    // 1. Corrupt non-ZIP bytes
    assert!(validate_ooxml_package(b"not a zip archive").is_err());

    // 2. Case-insensitive duplicate part names
    let tiny = b"<a/>".as_slice();
    let crc = pptx5::opc::crc32_checksum(tiny);
    let dup_zip = build_raw_zip(&[
        ("ppt/Slide1.xml", 0, tiny, tiny.len() as u32, crc),
        ("ppt/slide1.xml", 0, tiny, tiny.len() as u32, crc),
    ]);
    assert!(matches!(
        validate_ooxml_package(&dup_zip),
        Err(ConsorsOfficeError::SecurityViolation(_))
    ));

    // 3. Path traversal
    let trav_zip = build_raw_zip(&[("../escape.xml", 0, tiny, tiny.len() as u32, crc)]);
    assert!(matches!(
        validate_ooxml_package(&trav_zip),
        Err(ConsorsOfficeError::SecurityViolation(_))
    ));

    // 4. Compression ratio bomb (>100:1)
    let bomb_plain = vec![0u8; 512 * 1024];
    let bomb_comp = deflate_raw(&bomb_plain);
    let bomb_crc = pptx5::opc::crc32_checksum(&bomb_plain);
    let bomb_zip = build_raw_zip(&[(
        "ppt/slides/slide1.xml",
        8,
        &bomb_comp,
        bomb_plain.len() as u32,
        bomb_crc,
    )]);
    assert!(matches!(
        validate_ooxml_package(&bomb_zip),
        Err(ConsorsOfficeError::SecurityViolation(_))
    ));
}

#[test]
fn validate_ooxml_package_catches_check2_malformed_xml_and_doctype_xxe() {
    let base_pptx = rich_sample_pptx();

    // 1. DOCTYPE / XXE payload in slide1.xml
    let xxe_pptx = mutate_zip(&base_pptx, |pairs| {
        if let Some((_, data)) = pairs.iter_mut().find(|(p, _)| p == "ppt/slides/slide1.xml") {
            *data = br#"<?xml version="1.0" encoding="UTF-8"?><!DOCTYPE foo [<!ENTITY xxe SYSTEM "file:///etc/passwd">]><p:sld/>"#.to_vec();
        }
    });
    let r_xxe = validate_ooxml_package(&xxe_pptx).expect("xxe report");
    assert!(!r_xxe.valid);
    assert!(r_xxe.issues.iter().any(|i| {
        i.check == OoxmlIntegrityCheck::XmlWellFormedness && i.part_path == "ppt/slides/slide1.xml"
    }));

    // 2. Mismatched / unclosed XML tags in PPTX
    let broken_pptx = mutate_zip(&base_pptx, |pairs| {
        if let Some((_, data)) = pairs.iter_mut().find(|(p, _)| p == "ppt/slides/slide1.xml") {
            *data = b"<p:sld><p:cSld></p:wrong></p:sld>".to_vec();
        }
    });
    let r_broken = validate_ooxml_package(&broken_pptx).expect("broken xml report");
    assert!(!r_broken.valid);
    assert!(r_broken.issues.iter().any(|i| {
        i.check == OoxmlIntegrityCheck::XmlWellFormedness && i.part_path == "ppt/slides/slide1.xml"
    }));

    // 3. Unclosed XML in DOCX
    let base_docx = rich_sample_docx();
    let broken_docx = mutate_zip(&base_docx, |pairs| {
        if let Some((_, data)) = pairs.iter_mut().find(|(p, _)| p == "word/document.xml") {
            *data = b"<w:document><w:body><w:p>".to_vec();
        }
    });
    let r_docx = validate_ooxml_package(&broken_docx).expect("broken docx report");
    assert!(!r_docx.valid);
    assert!(r_docx.issues.iter().any(|i| {
        i.check == OoxmlIntegrityCheck::XmlWellFormedness && i.part_path == "word/document.xml"
    }));
}

#[test]
fn validate_ooxml_package_catches_check3_missing_content_types_mapping() {
    let base_pptx = rich_sample_pptx();

    // 1. Add unmapped binary part with extension not in [Content_Types].xml
    let unmapped = mutate_zip(&base_pptx, |pairs| {
        pairs.push(("ppt/custom/orphan.bin".to_string(), b"data".to_vec()));
    });
    let r_unmapped = validate_ooxml_package(&unmapped).expect("unmapped report");
    assert!(!r_unmapped.valid);
    assert!(r_unmapped.issues.iter().any(|i| {
        i.check == OoxmlIntegrityCheck::ContentTypes && i.part_path == "ppt/custom/orphan.bin"
    }));

    // 2. Remove [Content_Types].xml completely
    let no_ct = mutate_zip(&base_pptx, |pairs| {
        pairs.retain(|(p, _)| p != "[Content_Types].xml");
    });
    let r_no_ct = validate_ooxml_package(&no_ct).expect("no ct report");
    assert!(!r_no_ct.valid);
    assert!(r_no_ct
        .issues
        .iter()
        .any(|i| i.check == OoxmlIntegrityCheck::ContentTypes));
}

#[test]
fn validate_ooxml_package_catches_check4_rels_dangling_duplicate_and_external_quarantine() {
    let base_pptx = rich_sample_pptx();

    // 1. Dangling internal target + duplicate rId in slide1.xml.rels
    let bad_rels = mutate_zip(&base_pptx, |pairs| {
        if let Some((_, data)) = pairs
            .iter_mut()
            .find(|(p, _)| p == "ppt/slides/_rels/slide1.xml.rels")
        {
            let xml = String::from_utf8(data.clone()).unwrap();
            let injected = xml.replace(
                "</Relationships>",
                concat!(
                    "<Relationship Id=\"rId1\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/image\" Target=\"../media/missing.png\"/>",
                    "<Relationship Id=\"rId99\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide\" Target=\"../../../etc/passwd\"/>",
                    "</Relationships>"
                ),
            );
            *data = injected.into_bytes();
        }
    });
    let r_bad = validate_ooxml_package(&bad_rels).expect("bad rels report");
    assert!(!r_bad.valid);
    assert!(r_bad.issues.iter().any(|i| {
        i.check == OoxmlIntegrityCheck::Relationships && i.code == "duplicate_rel_id"
    }));
    assert!(r_bad.issues.iter().any(|i| {
        i.check == OoxmlIntegrityCheck::Relationships && i.code == "dangling_rel_target"
    }));
    assert!(r_bad.issues.iter().any(|i| {
        i.check == OoxmlIntegrityCheck::Relationships && i.code == "invalid_rel_target"
    }));

    // 2. Hostile external target quarantined (`file:///etc/passwd`)
    let hostile_ext = mutate_zip(&base_pptx, |pairs| {
        if let Some((_, data)) = pairs
            .iter_mut()
            .find(|(p, _)| p == "ppt/slides/_rels/slide1.xml.rels")
        {
            let xml = String::from_utf8(data.clone()).unwrap();
            let injected = xml.replace(
                "</Relationships>",
                "<Relationship Id=\"rIdExt1\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink\" Target=\"file:///etc/passwd\" TargetMode=\"External\"/></Relationships>",
            );
            *data = injected.into_bytes();
        }
    });
    let r_ext = validate_ooxml_package(&hostile_ext).expect("external quarantine report");
    assert!(!r_ext.valid);
    assert!(r_ext.quarantined_external_rels >= 1);
    assert!(r_ext.issues.iter().any(|i| {
        i.check == OoxmlIntegrityCheck::Relationships
            && i.code == "quarantined_external_relationship"
    }));
}

#[test]
fn validate_ooxml_package_catches_check5_media_graph_and_duplicate_ids() {
    let base_pptx = rich_sample_pptx();

    // 1. Empty media part in PPTX
    let empty_media = mutate_zip(&base_pptx, |pairs| {
        if let Some((_, data)) = pairs.iter_mut().find(|(p, _)| p.starts_with("ppt/media/")) {
            data.clear();
        }
    });
    let r_media = validate_ooxml_package(&empty_media).expect("empty media report");
    assert!(!r_media.valid);
    assert!(r_media.issues.iter().any(|i| {
        i.check == OoxmlIntegrityCheck::MediaAndGraph && i.code == "empty_media_part"
    }));

    // 2. Broken slide -> slideLayout graph
    let no_layout_rel = mutate_zip(&base_pptx, |pairs| {
        if let Some((_, data)) = pairs
            .iter_mut()
            .find(|(p, _)| p == "ppt/slides/_rels/slide1.xml.rels")
        {
            *data = b"<?xml version=\"1.0\" encoding=\"UTF-8\"?><Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\"/>".to_vec();
        }
    });
    let r_graph = validate_ooxml_package(&no_layout_rel).expect("broken layout graph report");
    assert!(!r_graph.valid);
    assert!(r_graph.issues.iter().any(|i| {
        i.check == OoxmlIntegrityCheck::MediaAndGraph && i.code == "broken_slide_layout_graph"
    }));

    // 2b. Broken slideLayout -> slideMaster graph
    let no_master_rel = mutate_zip(&base_pptx, |pairs| {
        if let Some((_, data)) = pairs
            .iter_mut()
            .find(|(p, _)| p == "ppt/slideLayouts/_rels/slideLayout2.xml.rels")
        {
            *data = b"<?xml version=\"1.0\" encoding=\"UTF-8\"?><Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\"/>".to_vec();
        }
    });
    let r_master = validate_ooxml_package(&no_master_rel).expect("broken master graph report");
    assert!(!r_master.valid);
    assert!(r_master.issues.iter().any(|i| {
        i.check == OoxmlIntegrityCheck::MediaAndGraph && i.code == "broken_slide_master_graph"
    }));

    // 3. Duplicate p:sldId/@id and duplicate p:cNvPr/@id
    let dup_ids = mutate_zip(&base_pptx, |pairs| {
        if let Some((_, data)) = pairs.iter_mut().find(|(p, _)| p == "ppt/presentation.xml") {
            let xml = String::from_utf8(data.clone()).unwrap();
            let patched = xml.replace(
                "<p:sldId id=\"256\" r:id=\"rId1\"/>",
                "<p:sldId id=\"256\" r:id=\"rId1\"/><p:sldId id=\"256\" r:id=\"rId1\"/>",
            );
            *data = patched.into_bytes();
        }
        if let Some((_, data)) = pairs.iter_mut().find(|(p, _)| p == "ppt/slides/slide1.xml") {
            let xml = String::from_utf8(data.clone()).unwrap();
            let patched = xml.replace("id=\"3\"", "id=\"2\"");
            *data = patched.into_bytes();
        }
    });
    let r_dups = validate_ooxml_package(&dup_ids).expect("dup ids report");
    assert!(!r_dups.valid);
    assert!(r_dups.issues.iter().any(|i| {
        i.check == OoxmlIntegrityCheck::MediaAndGraph && i.code == "duplicate_slide_id"
    }));
    assert!(r_dups.issues.iter().any(|i| {
        i.check == OoxmlIntegrityCheck::MediaAndGraph && i.code == "duplicate_cnvpr_id"
    }));

    // 4. Empty media part in DOCX
    let base_docx = rich_sample_docx();
    let empty_docx_media = mutate_zip(&base_docx, |pairs| {
        if let Some((_, data)) = pairs.iter_mut().find(|(p, _)| p.starts_with("word/media/")) {
            data.clear();
        }
    });
    let r_docx_media = validate_ooxml_package(&empty_docx_media).expect("docx empty media");
    assert!(!r_docx_media.valid);
    assert!(r_docx_media.issues.iter().any(|i| {
        i.check == OoxmlIntegrityCheck::MediaAndGraph && i.code == "empty_media_part"
    }));
}

#[test]
fn pptx_master_layout_id_and_placeholder_idx_roundtrip() {
    let mut slide1 = RichSlide {
        title: String::new(),
        bullets: Vec::new(),
        notes: "마스터 바인딩 슬라이드".to_string(),
        layout: SlideMasterLayout::TwoColumn,
        transition: SlideTransition::None,
        elements: vec![
            textbox(
                "ph-title",
                [60.0, 28.0, 820.0, 64.0],
                "2단 비교 제목",
                28.0,
                Some(SlidePlaceholderRole::Title),
            ),
            textbox(
                "ph-left",
                [60.0, 140.0, 400.0, 260.0],
                "좌측 본문",
                18.0,
                Some(SlidePlaceholderRole::Body),
            ),
            textbox(
                "ph-right",
                [480.0, 140.0, 400.0, 260.0],
                "우측 본문",
                18.0,
                Some(SlidePlaceholderRole::Body),
            ),
        ],
        ext: SlideExt::default(),
    };
    slide1.set_master_layout_id(Some("twoColumn".into()));
    slide1.set_element_placeholder_idx("ph-title", Some(0));
    slide1.set_element_placeholder_idx("ph-left", Some(1));
    slide1.set_element_placeholder_idx("ph-right", Some(2));

    let mut slide2 = RichSlide {
        title: "도형 자리표시자".to_string(),
        bullets: Vec::new(),
        notes: String::new(),
        layout: SlideMasterLayout::TitleAndContent,
        transition: SlideTransition::None,
        elements: vec![rect_shape(
            "ph-shape",
            80.0,
            160.0,
            360.0,
            180.0,
            "핵심 강조",
            18.0,
        )],
        ext: SlideExt::default(),
    };
    slide2.set_master_layout_id(Some("titleAndContent".into()));
    slide2.ext.fx.push(ElementFx {
        id: "ph-shape".into(),
        placeholder_idx: Some(1),
        ..ElementFx::default()
    });

    let deck = RichSlideDeck {
        title: "마스터 바인딩 검증".to_string(),
        slides: vec![slide1, slide2],
        ..RichSlideDeck::default()
    };

    let pptx = OoxmlCodec::pack_pptx_rich(&deck, false).expect("pack pptx");

    // Inspect raw XML in package for <p:ph type="..." idx="..."/> and layout rel
    let entries =
        ZipArchiveCodec::unpack(&pptx, &ZipSecurityPolicy::default()).expect("unpack zip");
    let slide1_xml = std::str::from_utf8(
        &entries
            .iter()
            .find(|e| e.path == "ppt/slides/slide1.xml")
            .expect("slide1.xml")
            .data,
    )
    .expect("utf8");
    let slide1_rels = std::str::from_utf8(
        &entries
            .iter()
            .find(|e| e.path == "ppt/slides/_rels/slide1.xml.rels")
            .expect("slide1.xml.rels")
            .data,
    )
    .expect("utf8");
    assert!(
        slide1_rels.contains("../slideLayouts/slideLayout4.xml"),
        "expected TwoColumn layout rel, got: {slide1_rels}"
    );
    assert!(
        slide1_xml.contains("<p:ph type=\"title\" idx=\"0\"/>"),
        "missing title placeholder tag: {slide1_xml}"
    );
    assert!(
        slide1_xml.contains("<p:ph type=\"body\" idx=\"1\"/>"),
        "missing left body placeholder tag: {slide1_xml}"
    );
    assert!(
        slide1_xml.contains("<p:ph type=\"body\" idx=\"2\"/>"),
        "missing right body placeholder tag: {slide1_xml}"
    );

    // 5-part integrity & pptx5 session must both pass
    let integrity = validate_ooxml_package(&pptx).expect("integrity check");
    assert!(integrity.valid, "{:?}", integrity.issues);
    let sess = open_pptx5_session(&pptx).expect("open pptx5 session");
    assert_eq!(sess.slide_count(), 2);

    // Read-back preserves canonical master_layout_id and placeholder_idx
    let reopened = OoxmlCodec::unpack_pptx_rich(&pptx).expect("unpack pptx");
    assert_eq!(reopened.slides.len(), 2);
    assert_eq!(reopened.slides[0].layout, SlideMasterLayout::TwoColumn);
    assert_eq!(reopened.slides[0].master_layout_id(), Some("twoColumn"));
    assert_eq!(
        reopened.slides[0].element_placeholder_idx("ph-title"),
        Some(0)
    );
    assert_eq!(
        reopened.slides[0].element_placeholder_idx("ph-left"),
        Some(1)
    );
    assert_eq!(
        reopened.slides[0].element_placeholder_idx("ph-right"),
        Some(2)
    );

    assert_eq!(
        reopened.slides[1].layout,
        SlideMasterLayout::TitleAndContent
    );
    assert_eq!(
        reopened.slides[1].master_layout_id(),
        Some("titleAndContent")
    );
    assert_eq!(
        reopened.slides[1].element_placeholder_idx("ph-shape"),
        Some(1)
    );

    // Reopened deck passes extended layout lint with zero issues
    let lint = lint_slide_deck(&reopened);
    assert_eq!(lint.issues.len(), 0, "{:?}", lint.issues);
}

#[test]
fn external_pptx_slide_layout5_comparison_preserves_layout_on_resave() {
    // External producers number slideLayout5.xml as Comparison (type="twoTxTwoObj"), whereas
    // ConsorsOffice's internal layout #5 is Blank. Unpacking and re-saving must preserve Comparison.
    let base_pptx = rich_sample_pptx();
    let external_pptx = mutate_zip(&base_pptx, |pairs| {
        if let Some((_, data)) = pairs
            .iter_mut()
            .find(|(p, _)| p == "ppt/slideLayouts/slideLayout5.xml")
        {
            let xml = String::from_utf8(data.clone()).unwrap();
            *data = xml
                .replace("type=\"blank\"", "type=\"twoTxTwoObj\"")
                .into_bytes();
        }
        if let Some((_, data)) = pairs
            .iter_mut()
            .find(|(p, _)| p == "ppt/slides/_rels/slide1.xml.rels")
        {
            let xml = String::from_utf8(data.clone()).unwrap();
            *data = xml
                .replace("slideLayout2.xml", "slideLayout5.xml")
                .into_bytes();
        }
    });

    let opened = OoxmlCodec::unpack_pptx_rich(&external_pptx).expect("unpack external pptx");
    assert_eq!(opened.slides[0].layout, SlideMasterLayout::Comparison);
    assert_eq!(opened.slides[0].master_layout_id(), Some("comparison"));
    let lint = lint_slide_deck(&opened);
    assert_eq!(lint.master_drift_count, 0, "{:?}", lint.issues);

    // Re-save must keep Comparison (not silently corrupt to Blank)
    let resaved = OoxmlCodec::pack_pptx_rich(&opened, false).expect("resave pptx");
    let integrity = validate_ooxml_package(&resaved).expect("validate resaved");
    assert!(integrity.valid, "{:?}", integrity.issues);
    let reopened = OoxmlCodec::unpack_pptx_rich(&resaved).expect("reopen resaved");
    assert_eq!(reopened.slides[0].layout, SlideMasterLayout::Comparison);
    assert_eq!(reopened.slides[0].master_layout_id(), Some("comparison"));
}

#[test]
fn validate_ooxml_package_hardened_xml_entities_root_text_external_and_graph_bypasses() {
    let base_pptx = rich_sample_pptx();

    // 1. Unknown entity ref & NUL char ref rejected; root text rejected
    let unknown_ent = mutate_zip(&base_pptx, |pairs| {
        if let Some((_, data)) = pairs.iter_mut().find(|(p, _)| p == "ppt/slides/slide1.xml") {
            let xml = String::from_utf8(data.clone()).unwrap();
            *data = xml.replace("개요", "개요 &unknownEntity;").into_bytes();
        }
    });
    let r_ent = validate_ooxml_package(&unknown_ent).expect("unknown entity report");
    assert!(!r_ent.valid);
    assert!(r_ent.issues.iter().any(|i| {
        i.check == OoxmlIntegrityCheck::XmlWellFormedness && i.code == "invalid_entity_ref"
    }));

    let nul_ref = mutate_zip(&base_pptx, |pairs| {
        if let Some((_, data)) = pairs.iter_mut().find(|(p, _)| p == "ppt/slides/slide1.xml") {
            let xml = String::from_utf8(data.clone()).unwrap();
            *data = xml.replace("개요", "개요 &#0;").into_bytes();
        }
    });
    let r_nul = validate_ooxml_package(&nul_ref).expect("nul ref report");
    assert!(!r_nul.valid);
    assert!(r_nul.issues.iter().any(|i| {
        i.check == OoxmlIntegrityCheck::XmlWellFormedness && i.code == "invalid_entity_ref"
    }));

    // Leading '+' in numeric character references (`&#+65;`, `&#x+41;`) is invalid XML 1.0
    for bad_ref in ["&#+65;", "&#x+41;"] {
        let plus_ref = mutate_zip(&base_pptx, |pairs| {
            if let Some((_, data)) = pairs.iter_mut().find(|(p, _)| p == "ppt/slides/slide1.xml") {
                let xml = String::from_utf8(data.clone()).unwrap();
                *data = xml.replace("개요", &format!("개요 {bad_ref}")).into_bytes();
            }
        });
        let r_plus = validate_ooxml_package(&plus_ref).expect("plus char ref report");
        assert!(!r_plus.valid, "must reject {bad_ref}");
        assert!(r_plus.issues.iter().any(|i| {
            i.check == OoxmlIntegrityCheck::XmlWellFormedness && i.code == "invalid_entity_ref"
        }));
    }

    let root_text = mutate_zip(&base_pptx, |pairs| {
        if let Some((_, data)) = pairs.iter_mut().find(|(p, _)| p == "ppt/slides/slide1.xml") {
            data.extend_from_slice(b"trailing_junk");
        }
    });
    let r_root = validate_ooxml_package(&root_text).expect("root text report");
    assert!(!r_root.valid);
    assert!(r_root.issues.iter().any(|i| {
        i.check == OoxmlIntegrityCheck::XmlWellFormedness && i.code == "malformed_xml"
    }));

    // 2. Obfuscated external target (control char in scheme + local absolute/Windows paths) rejected,
    //    while valid https URL with `..` path segment is allowed.
    let obfuscated_ext = mutate_zip(&base_pptx, |pairs| {
        if let Some((_, data)) = pairs
            .iter_mut()
            .find(|(p, _)| p == "ppt/slides/_rels/slide1.xml.rels")
        {
            let xml = String::from_utf8(data.clone()).unwrap();
            let patched = xml.replace(
                "</Relationships>",
                concat!(
                    "<Relationship Id=\"rExtJs\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink\" Target=\"java&#9;script:alert(1)\" TargetMode=\"External\"/>",
                    "<Relationship Id=\"rExtAbs\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink\" Target=\"/etc/passwd\" TargetMode=\"External\"/>",
                    "<Relationship Id=\"rExtWin\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink\" Target=\"C:\\Windows\\win.ini\" TargetMode=\"External\"/>",
                    "</Relationships>"
                ),
            );
            *data = patched.into_bytes();
        }
    });
    let r_obf = validate_ooxml_package(&obfuscated_ext).expect("obfuscated ext report");
    assert!(!r_obf.valid);
    let unsafe_ext_count = r_obf
        .issues
        .iter()
        .filter(|i| {
            i.check == OoxmlIntegrityCheck::Relationships
                && (i.code == "unsafe_external_target"
                    || i.code == "quarantined_external_relationship")
        })
        .count();
    assert!(unsafe_ext_count >= 3, "{:?}", r_obf.issues);

    let safe_https_url = mutate_zip(&base_pptx, |pairs| {
        if let Some((_, data)) = pairs
            .iter_mut()
            .find(|(p, _)| p == "ppt/slides/_rels/slide1.xml.rels")
        {
            let xml = String::from_utf8(data.clone()).unwrap();
            let patched = xml.replace(
                "</Relationships>",
                "<Relationship Id=\"rExtHttps\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink\" Target=\"https://example.com/a/../b\" TargetMode=\"External\"/></Relationships>",
            );
            *data = patched.into_bytes();
        }
    });
    let r_https = validate_ooxml_package(&safe_https_url).expect("safe https report");
    assert!(r_https.valid, "{:?}", r_https.issues);

    // 3. Missing Relationship/@Type rejected; missing /officeDocument in _rels/.rels rejected;
    //    duplicate slide target with distinct sldId rejected; numeric cNvPr/@id ("02" == "2") rejected.
    let missing_rel_type = mutate_zip(&base_pptx, |pairs| {
        if let Some((_, data)) = pairs
            .iter_mut()
            .find(|(p, _)| p == "ppt/slides/_rels/slide1.xml.rels")
        {
            let xml = String::from_utf8(data.clone()).unwrap();
            let patched = xml.replace(
                "</Relationships>",
                "<Relationship Id=\"rNoType\" Target=\"../slides/slide1.xml\"/></Relationships>",
            );
            *data = patched.into_bytes();
        }
    });
    let r_notype = validate_ooxml_package(&missing_rel_type).expect("missing rel type");
    assert!(!r_notype.valid);
    assert!(r_notype.issues.iter().any(|i| {
        i.check == OoxmlIntegrityCheck::Relationships && i.code == "missing_rel_type"
    }));

    let no_office_doc = mutate_zip(&base_pptx, |pairs| {
        if let Some((_, data)) = pairs.iter_mut().find(|(p, _)| p == "_rels/.rels") {
            *data = b"<?xml version=\"1.0\" encoding=\"UTF-8\"?><Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\"/>".to_vec();
        }
    });
    let r_no_doc = validate_ooxml_package(&no_office_doc).expect("no officeDocument");
    assert!(!r_no_doc.valid);
    assert!(r_no_doc.issues.iter().any(|i| {
        i.check == OoxmlIntegrityCheck::MediaAndGraph && i.code == "missing_office_document_rel"
    }));

    let dup_target_and_zero_padded_id = mutate_zip(&base_pptx, |pairs| {
        if let Some((_, data)) = pairs.iter_mut().find(|(p, _)| p == "ppt/presentation.xml") {
            let xml = String::from_utf8(data.clone()).unwrap();
            let patched = xml.replace(
                "<p:sldId id=\"256\" r:id=\"rId1\"/>",
                "<p:sldId id=\"256\" r:id=\"rId1\"/><p:sldId id=\"257\" r:id=\"rId1\"/>",
            );
            *data = patched.into_bytes();
        }
        if let Some((_, data)) = pairs.iter_mut().find(|(p, _)| p == "ppt/slides/slide1.xml") {
            let xml = String::from_utf8(data.clone()).unwrap();
            let patched = xml.replace("id=\"3\"", "id=\"02\"");
            *data = patched.into_bytes();
        }
    });
    let r_dup = validate_ooxml_package(&dup_target_and_zero_padded_id).expect("dup target report");
    assert!(!r_dup.valid);
    assert!(r_dup.issues.iter().any(|i| {
        i.check == OoxmlIntegrityCheck::MediaAndGraph && i.code == "duplicate_slide_target"
    }));
    assert!(r_dup.issues.iter().any(|i| {
        i.check == OoxmlIntegrityCheck::MediaAndGraph && i.code == "duplicate_cnvpr_id"
    }));
}

#[test]
fn validate_ooxml_package_checks_xlsx_and_rejects_unknown_packages() {
    // 1. Valid generated XLSX passes Check 5
    let xlsx = UniversalFormatConverter::encode(
        &consorsoffice_formats::UniversalDocumentModel {
            title: "시트 무결성".into(),
            sheet_cells: vec![
                (0, 0, "항목".into()),
                (0, 1, "값".into()),
                (1, 0, "A".into()),
                (1, 1, "42".into()),
            ],
            ..consorsoffice_formats::UniversalDocumentModel::default()
        },
        DocumentFormat::Xlsx,
    )
    .expect("pack xlsx");
    let r_xlsx = validate_ooxml_package(&xlsx).expect("validate valid xlsx");
    assert!(r_xlsx.valid, "{:?}", r_xlsx.issues);
    assert_eq!(r_xlsx.package_kind, OoxmlPackageKind::Xlsx);

    // 2. XLSX with broken worksheet graph fails Check 5
    let broken_xlsx = mutate_zip(&xlsx, |pairs| {
        if let Some((_, data)) = pairs
            .iter_mut()
            .find(|(p, _)| p == "xl/_rels/workbook.xml.rels")
        {
            *data = b"<?xml version=\"1.0\" encoding=\"UTF-8\"?><Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\"/>".to_vec();
        }
    });
    let r_broken = validate_ooxml_package(&broken_xlsx).expect("broken xlsx report");
    assert!(!r_broken.valid);
    assert!(r_broken.issues.iter().any(|i| {
        i.check == OoxmlIntegrityCheck::MediaAndGraph && i.code == "broken_worksheet_graph"
    }));

    // 3. Unknown OOXML package fails closed (never reports valid: true)
    let unknown_zip = ZipArchiveCodec::pack(&[
        (
            "[Content_Types].xml".into(),
            br#"<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/></Types>"#.to_vec(),
        ),
        (
            "_rels/.rels".into(),
            br#"<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="custom.xml"/></Relationships>"#.to_vec(),
        ),
        ("custom.xml".into(), b"<root/>".to_vec()),
    ])
    .expect("pack unknown zip");
    let r_unknown = validate_ooxml_package(&unknown_zip).expect("unknown package report");
    assert!(!r_unknown.valid);
    assert_eq!(r_unknown.package_kind, OoxmlPackageKind::Unknown);
    assert!(r_unknown.issues.iter().any(|i| {
        i.check == OoxmlIntegrityCheck::MediaAndGraph && i.code == "unknown_package_kind"
    }));
}

#[test]
fn layout_lint_union_occupancy_background_image_strict_footer_and_no_dup_ph() {
    let bg_img = RichImage::new(make_png(64, 36), "배경 사진").expect("png");

    let deck = RichSlideDeck {
        title: "정밀도 회귀".to_string(),
        aspect: SlideAspect::Widescreen16x9, // 960 x 540 = 518,400 pt^2
        orientation: SlideOrientation::Landscape,
        slides: vec![
            // Slide 1: Two overlapping shapes on the EXACT same 40% area -> union is 40% (<=60%), NOT 80%!
            RichSlide {
                title: "겹친 도형 합집합".into(),
                layout: SlideMasterLayout::TitleAndContent,
                elements: vec![
                    rect_shape("ov-1", 40.0, 80.0, 520.0, 400.0, "앞", 18.0),
                    rect_shape("ov-2", 40.0, 80.0, 520.0, 400.0, "뒤", 18.0),
                ],
                ..RichSlide::default()
            },
            // Slide 2: Full-bleed background Image (>=90%) excluded + small "footer-disclaimer" at 10pt CAUGHT
            RichSlide {
                title: "배경 그림과 비면제 각주".into(),
                layout: SlideMasterLayout::TitleAndContent,
                elements: vec![
                    SlideElement::Image {
                        id: "bg-photo".into(),
                        rect: SlideBox {
                            x: 0.0,
                            y: 0.0,
                            w: 960.0,
                            h: 540.0,
                        },
                        image: bg_img,
                        alt: "전체 배경".into(),
                    },
                    textbox(
                        "footer-disclaimer",
                        [40.0, 460.0, 500.0, 40.0],
                        "투자 유의사항 안내 문구",
                        10.0,
                        None,
                    ),
                ],
                ..RichSlide::default()
            },
        ],
        ..RichSlideDeck::default()
    };

    let report = lint_slide_deck(&deck);
    assert_eq!(report.density_budget_count, 0, "{:?}", report.issues);
    assert_eq!(report.font_floor_count, 1, "{:?}", report.issues);
    assert!(report.issues.iter().any(|i| {
        i.kind == LayoutIssueKind::FontFloorViolation && i.target_id == "footer-disclaimer"
    }));

    // Coexisting legacy bullets + element with placeholder_idx: Some(1) must preserve BOTH legacy
    // bullets AND the element while emitting at most one idx="1" placeholder (zero data loss!).
    let mut s_nodup = RichSlide {
        title: "중복 방지".into(),
        bullets: vec!["레거시 항목".into()],
        layout: SlideMasterLayout::TitleAndContent,
        elements: vec![textbox(
            "bound-body",
            [60.0, 140.0, 600.0, 200.0],
            "바인딩 본문",
            18.0,
            Some(SlidePlaceholderRole::Body),
        )],
        ..RichSlide::default()
    };
    s_nodup.set_element_placeholder_idx("bound-body", Some(1));

    // PictureWithCaption: legacy body occupies idx="2", so a picture element with placeholder_idx: Some(1)
    // must keep BOTH legacy bullets (idx="2") AND <p:ph type="pic" idx="1"/> with zero data loss!
    let pic_img = RichImage::new(make_png(40, 40), "캡션 그림").expect("png");
    let mut s_pic_cap = RichSlide {
        title: "그림 캡션".into(),
        bullets: vec!["캡션 설명 문구".into()],
        layout: SlideMasterLayout::PictureWithCaption,
        elements: vec![SlideElement::Image {
            id: "cap-pic".into(),
            rect: SlideBox {
                x: 410.0,
                y: 80.0,
                w: 460.0,
                h: 360.0,
            },
            image: pic_img,
            alt: "캡션 그림".into(),
        }],
        ..RichSlide::default()
    };
    s_pic_cap.set_element_placeholder_idx("cap-pic", Some(1));

    let nodup_deck = RichSlideDeck {
        title: "중복 자리표시자 방지".into(),
        slides: vec![s_nodup, s_pic_cap],
        ..RichSlideDeck::default()
    };
    let pptx = OoxmlCodec::pack_pptx_rich(&nodup_deck, false).expect("pack nodup");
    let integrity = validate_ooxml_package(&pptx).expect("validate nodup");
    assert!(integrity.valid, "{:?}", integrity.issues);

    let entries = ZipArchiveCodec::unpack(&pptx, &ZipSecurityPolicy::default()).expect("unpack");
    let s1_xml = std::str::from_utf8(
        &entries
            .iter()
            .find(|e| e.path == "ppt/slides/slide1.xml")
            .unwrap()
            .data,
    )
    .unwrap();
    assert_eq!(
        s1_xml.matches("idx=\"1\"").count(),
        1,
        "must emit at most one idx=1 placeholder: {s1_xml}"
    );
    let s2_xml = std::str::from_utf8(
        &entries
            .iter()
            .find(|e| e.path == "ppt/slides/slide2.xml")
            .unwrap()
            .data,
    )
    .unwrap();
    assert!(
        s2_xml.contains("<p:ph type=\"pic\" idx=\"1\"/>"),
        "PictureWithCaption image must keep pic idx=1: {s2_xml}"
    );
    assert!(
        s2_xml.contains("idx=\"2\""),
        "PictureWithCaption body must keep idx=2: {s2_xml}"
    );
    assert_eq!(s2_xml.matches("idx=\"1\"").count(), 1);
    assert_eq!(s2_xml.matches("idx=\"2\"").count(), 1);

    let reopened = OoxmlCodec::unpack_pptx_rich(&pptx).expect("unpack nodup");
    assert_eq!(reopened.slides[0].title, "중복 방지");
    assert_eq!(reopened.slides[0].bullets, vec!["레거시 항목".to_string()]);
    assert!(reopened.slides[0].elements.iter().any(|el| {
        matches!(el, SlideElement::TextBox { id, text, .. } if id == "bound-body" && text == "바인딩 본문")
    }));
    assert_eq!(reopened.slides[1].title, "그림 캡션");
    assert_eq!(
        reopened.slides[1].bullets,
        vec!["캡션 설명 문구".to_string()]
    );
    assert_eq!(
        reopened.slides[1].element_placeholder_idx("cap-pic"),
        Some(1)
    );

    // Padded whitespace in master_layout_id must fail validation closed
    let mut bad_deck = nodup_deck;
    bad_deck.slides[0].set_master_layout_id(Some(" titleAndContent ".into()));
    assert!(bad_deck.validate().is_err());
}
