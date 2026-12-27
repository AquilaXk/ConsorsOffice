//! PD-488 Batch 2 integration tests:
//! - Pages paragraph pagination (`keepNext`/`keepLines`/`widowControl`) DOCX/ODT roundtrip
//! - Slide shape effects (`ShapeEffects`: reflection, glow, soft edge, 3D bevel) PPTX/ODP roundtrip
//! - Slide selection pane group `name`/`hidden` PPTX/ODP roundtrip & PDF hiding
//! - Slide comments `p:pos`/`p188:pos`/ODP `svg:x`/`svg:y` roundtrip & PDF overlay
//! - Slide color-capable & extended animations + 8 classic transitions PPTX/ODP roundtrip
//! - Slide Grayscale/Black-and-White PDF export
//! - Slide Handout Master & Notes Master settings PPTX/ODP roundtrip
//! - Fail-Closed malicious input rejections

use consorsoffice_formats::{
    encode_slide_pdf_with_options, AnimClass, AnimDir, AnimEffect, AnimStart, DeckSettings,
    DecodedContent, DocumentFormat, ElementFx, HandoutFooter, HandoutMasterSettings,
    NotesMasterSettings, OdfCodec, OoxmlCodec, RichBlock, RichDocument, RichParagraph, RichRun,
    RichSlide, RichSlideDeck, ShapeEffects, SlideAnim, SlideBox, SlideColorMode, SlideComment,
    SlideDate, SlideElement, SlideExt, SlideGroup, SlidePdfOptions, SlideShadow, SlideShapeType,
    SlideTextAlign, SlideTransition, TextGlow, TextReflection, UniversalFormatConverter,
    MAX_COMMENT_POS_EIGHTH_PT,
};

fn sample_shape(id: &str, x: f64, y: f64) -> SlideElement {
    SlideElement::Shape {
        id: id.into(),
        rect: SlideBox {
            x,
            y,
            w: 140.0,
            h: 80.0,
        },
        shape_type: SlideShapeType::RoundRect,
        text: id.into(),
        fill: Some("2563EB".into()),
        stroke: Some("1D4ED8".into()),
        stroke_width_pt: 1.5,
        color: Some("FFFFFF".into()),
        font_size_pt: 14.0,
        bold: false,
        italic: false,
        underline: false,
        align: SlideTextAlign::Center,
    }
}

#[test]
fn pages_paragraph_pagination_flags_roundtrip_docx_and_odt() {
    let p1 = RichParagraph {
        runs: vec![RichRun::plain("다음 단락과 함께 유지")],
        keep_next: true,
        keep_lines: true,
        widow_control: true,
        ..RichParagraph::default()
    };
    let p2 = RichParagraph {
        runs: vec![RichRun::plain("기본 단락")],
        widow_control: false,
        ..RichParagraph::default()
    };

    let doc = RichDocument {
        title: "단락 페이지 나누기".into(),
        blocks: vec![
            RichBlock::Paragraph(Box::new(p1)),
            RichBlock::Paragraph(Box::new(p2)),
        ],
        ..RichDocument::default()
    };

    let docx = UniversalFormatConverter::encode_rich(&doc, DocumentFormat::Docx, None)
        .expect("encode docx");
    let DecodedContent::Document(back_docx) =
        UniversalFormatConverter::decode_rich(&docx, Some("pag.docx"))
            .expect("decode docx")
            .content
    else {
        panic!("expected docx document");
    };
    let RichBlock::Paragraph(dp1) = &back_docx.blocks[0] else {
        panic!("expected paragraph 0");
    };
    let RichBlock::Paragraph(dp2) = &back_docx.blocks[1] else {
        panic!("expected paragraph 1");
    };
    assert!(dp1.keep_next, "docx keep_next");
    assert!(dp1.keep_lines, "docx keep_lines");
    assert!(dp1.widow_control, "docx widow_control=true");
    assert!(!dp2.keep_next);
    assert!(!dp2.keep_lines);
    assert!(!dp2.widow_control, "docx widow_control=false");

    let odt =
        UniversalFormatConverter::encode_rich(&doc, DocumentFormat::Odt, None).expect("encode odt");
    let DecodedContent::Document(back_odt) =
        UniversalFormatConverter::decode_rich(&odt, Some("pag.odt"))
            .expect("decode odt")
            .content
    else {
        panic!("expected odt document");
    };
    let RichBlock::Paragraph(op1) = &back_odt.blocks[0] else {
        panic!("expected odt paragraph 0");
    };
    let RichBlock::Paragraph(op2) = &back_odt.blocks[1] else {
        panic!("expected odt paragraph 1");
    };
    assert!(op1.keep_next, "odt keep_next");
    assert!(op1.keep_lines, "odt keep_lines");
    assert!(op1.widow_control, "odt widow_control=true");
    assert!(!op2.keep_next);
    assert!(!op2.keep_lines);
    assert!(!op2.widow_control, "odt widow_control=false");
}

#[test]
fn slide_shape_effects_roundtrip_pptx_and_odp_and_reject_invalid() {
    let sfx = ShapeEffects {
        reflection: Some(TextReflection {
            alpha_pct: 45,
            dist_pt: 4.0,
            size_pct: 50,
        }),
        glow: Some(TextGlow {
            color: "F59E0B".into(),
            alpha_pct: 70,
            radius_pt: 8.0,
        }),
        soft_edge_pt: Some(5.0),
        bevel_preset: Some("relaxedInset".into()),
        bevel_pt: Some(8.0),
    };
    let mut fx = ElementFx::new("s1");
    fx.shadow = Some(SlideShadow {
        color: "1E293B".into(),
        alpha_pct: 50,
        blur_pt: 4.0,
        dist_pt: 3.0,
        angle_deg: 45.0,
    });
    fx.shape_fx = Some(sfx.clone());

    let deck = RichSlideDeck {
        title: "도형 효과".into(),
        slides: vec![RichSlide {
            elements: vec![sample_shape("s1", 60.0, 60.0)],
            ext: SlideExt {
                fx: vec![fx],
                ..SlideExt::default()
            },
            ..RichSlide::default()
        }],
        ..RichSlideDeck::default()
    };

    let pptx = OoxmlCodec::pack_pptx_rich(&deck, false).expect("pack pptx");
    let back_pptx = OoxmlCodec::unpack_pptx_rich(&pptx).expect("unpack pptx");
    assert_eq!(
        back_pptx.slides[0]
            .ext
            .fx_of("s1")
            .and_then(|f| f.shape_fx.as_ref()),
        Some(&sfx)
    );

    let odp = OdfCodec::pack_odp_rich(&deck).expect("pack odp");
    let back_odp = OdfCodec::unpack_odp_rich(&odp).expect("unpack odp");
    assert_eq!(
        back_odp.slides[0]
            .ext
            .fx_of("s1")
            .and_then(|f| f.shape_fx.as_ref()),
        Some(&sfx)
    );

    // Fail-Closed validation on hostile shape effects.
    let bad_bevel = ShapeEffects {
        bevel_preset: Some("notABevel".into()),
        ..ShapeEffects::default()
    };
    assert!(bad_bevel.validate().is_err());

    let bad_soft = ShapeEffects {
        soft_edge_pt: Some(f64::NAN),
        ..ShapeEffects::default()
    };
    assert!(bad_soft.validate().is_err());

    let bad_glow = ShapeEffects {
        glow: Some(TextGlow {
            color: "ZZZZZZ".into(),
            alpha_pct: 50,
            radius_pt: 5.0,
        }),
        ..ShapeEffects::default()
    };
    assert!(bad_glow.validate().is_err());
}

#[test]
fn slide_group_name_and_hidden_roundtrip_and_hide_members() {
    let deck = RichSlideDeck {
        title: "그룹 이름 및 숨김".into(),
        slides: vec![RichSlide {
            elements: vec![
                sample_shape("s1", 40.0, 40.0),
                sample_shape("s2", 220.0, 40.0),
                sample_shape("s3", 400.0, 40.0),
            ],
            ext: SlideExt {
                groups: vec![SlideGroup {
                    id: "grp-1".into(),
                    name: Some("헤더 묶음".into()),
                    hidden: true,
                    members: vec!["s1".into(), "s2".into()],
                }],
                ..SlideExt::default()
            },
            ..RichSlide::default()
        }],
        ..RichSlideDeck::default()
    };

    assert!(deck.slides[0].ext.is_element_hidden("s1"));
    assert!(deck.slides[0].ext.is_element_hidden("s2"));
    assert!(!deck.slides[0].ext.is_element_hidden("s3"));

    for (label, back) in [
        (
            "pptx",
            OoxmlCodec::unpack_pptx_rich(&OoxmlCodec::pack_pptx_rich(&deck, false).expect("pptx"))
                .expect("unpack pptx"),
        ),
        (
            "odp",
            OdfCodec::unpack_odp_rich(&OdfCodec::pack_odp_rich(&deck).expect("odp"))
                .expect("unpack odp"),
        ),
    ] {
        assert_eq!(back.slides[0].ext.groups.len(), 1, "{label}");
        let g = &back.slides[0].ext.groups[0];
        assert_eq!(g.name.as_deref().unwrap_or(&g.id), "헤더 묶음", "{label}");
        assert!(g.hidden, "{label} hidden flag");
        assert!(back.slides[0].ext.is_element_hidden("s1"), "{label}");
        assert!(!back.slides[0].ext.is_element_hidden("s3"), "{label}");
    }
}

#[test]
fn slide_comment_positions_roundtrip_pptx_odp_and_reject_overflow() {
    let comment = SlideComment {
        author: "김검토".into(),
        text: "도형 위치 확인".into(),
        date: "2026-12-14T09:00:00".into(),
        x_eighth_pt: Some(960), // 120 pt
        y_eighth_pt: Some(640), // 80 pt
    };
    let deck = RichSlideDeck {
        title: "메모 위치".into(),
        slides: vec![RichSlide {
            elements: vec![sample_shape("s1", 60.0, 60.0)],
            ext: SlideExt {
                comments: vec![comment.clone()],
                ..SlideExt::default()
            },
            ..RichSlide::default()
        }],
        ..RichSlideDeck::default()
    };

    let pptx = OoxmlCodec::pack_pptx_rich(&deck, false).expect("pack pptx");
    let back_pptx = OoxmlCodec::unpack_pptx_rich(&pptx).expect("unpack pptx");
    assert_eq!(back_pptx.slides[0].ext.comments[0], comment);

    let odp = OdfCodec::pack_odp_rich(&deck).expect("pack odp");
    let back_odp = OdfCodec::unpack_odp_rich(&odp).expect("unpack odp");
    assert_eq!(back_odp.slides[0].ext.comments[0], comment);

    // Fail-Closed validation on out-of-range comment position.
    let mut bad = deck.clone();
    bad.slides[0].ext.comments[0].x_eighth_pt = Some(-1);
    assert!(bad.validate().is_err());

    bad.slides[0].ext.comments[0].x_eighth_pt = Some(MAX_COMMENT_POS_EIGHTH_PT + 1);
    assert!(bad.validate().is_err());
}

#[test]
fn slide_color_animations_and_new_transitions_roundtrip() {
    let anims = vec![
        SlideAnim {
            target: "s1".into(),
            class: AnimClass::Emphasis,
            effect: AnimEffect::LineColor,
            start: AnimStart::OnClick,
            duration_ms: 600,
            delay_ms: 0,
            direction: AnimDir::Bottom,
            option: 0,
            path: None,
            color: Some("E11D48".into()),
            trigger: None,
            sound: None,
        },
        SlideAnim {
            target: "s1".into(),
            class: AnimClass::Emphasis,
            effect: AnimEffect::FillColor,
            start: AnimStart::AfterPrevious,
            duration_ms: 500,
            delay_ms: 0,
            direction: AnimDir::Bottom,
            option: 0,
            path: None,
            color: Some("10B981".into()),
            trigger: None,
            sound: None,
        },
        SlideAnim {
            target: "s1".into(),
            class: AnimClass::Emphasis,
            effect: AnimEffect::Transparency,
            start: AnimStart::WithPrevious,
            duration_ms: 400,
            delay_ms: 0,
            direction: AnimDir::Bottom,
            option: 0,
            path: None,
            color: None,
            trigger: None,
            sound: None,
        },
        SlideAnim {
            target: "s1".into(),
            class: AnimClass::Entrance,
            effect: AnimEffect::Bounce,
            start: AnimStart::OnClick,
            duration_ms: 700,
            delay_ms: 0,
            direction: AnimDir::Bottom,
            option: 0,
            path: None,
            color: None,
            trigger: None,
            sound: None,
        },
    ];

    let transitions = [
        SlideTransition::Blinds,
        SlideTransition::Checker,
        SlideTransition::Comb,
        SlideTransition::Clock,
        SlideTransition::Wedge,
        SlideTransition::Shape,
        SlideTransition::Dissolve,
        SlideTransition::Newsflash,
    ];
    let slides: Vec<RichSlide> = transitions
        .iter()
        .enumerate()
        .map(|(i, &tr)| RichSlide {
            title: format!("슬라이드 {}", i + 1),
            transition: tr,
            elements: if i == 0 {
                vec![sample_shape("s1", 80.0, 80.0)]
            } else {
                vec![]
            },
            ext: SlideExt {
                anims: if i == 0 { anims.clone() } else { vec![] },
                ..SlideExt::default()
            },
            ..RichSlide::default()
        })
        .collect();

    let deck = RichSlideDeck {
        title: "전환과 애니메이션".into(),
        slides,
        ..RichSlideDeck::default()
    };

    let pptx = OoxmlCodec::pack_pptx_rich(&deck, false).expect("pack pptx");
    let back_pptx = OoxmlCodec::unpack_pptx_rich(&pptx).expect("unpack pptx");
    for (i, &tr) in transitions.iter().enumerate() {
        assert_eq!(back_pptx.slides[i].transition, tr, "pptx transition {i}");
    }
    assert_eq!(
        back_pptx.slides[0].ext.anims[0].color.as_deref(),
        Some("E11D48")
    );
    assert_eq!(
        back_pptx.slides[0].ext.anims[1].color.as_deref(),
        Some("10B981")
    );
    assert_eq!(
        back_pptx.slides[0].ext.anims[2].effect,
        AnimEffect::Transparency
    );
    assert_eq!(back_pptx.slides[0].ext.anims[3].effect, AnimEffect::Bounce);

    let odp = OdfCodec::pack_odp_rich(&deck).expect("pack odp");
    let back_odp = OdfCodec::unpack_odp_rich(&odp).expect("unpack odp");
    for (i, &tr) in transitions.iter().enumerate() {
        assert_eq!(back_odp.slides[i].transition, tr, "odp transition {i}");
    }
    assert_eq!(
        back_odp.slides[0].ext.anims[0].color.as_deref(),
        Some("E11D48")
    );
    assert_eq!(
        back_odp.slides[0].ext.anims[1].color.as_deref(),
        Some("10B981")
    );

    // Fail-Closed invalid animation color.
    let mut bad = deck;
    bad.slides[0].ext.anims[0].color = Some("NOTHEX".into());
    assert!(bad.validate().is_err());
}

#[test]
fn slide_handout_and_notes_masters_roundtrip_and_reject_invalid() {
    let hm = HandoutMasterSettings {
        slides_per_page: 4,
        landscape: true,
        background_hex: Some("F1F5F9".into()),
        show_header: true,
        show_date: false,
        show_footer: true,
        show_page_number: true,
    };
    let nm = NotesMasterSettings {
        landscape: true,
        background_hex: Some("FFFBEB".into()),
        font: Some("나눔고딕".into()),
        font_size_pt: Some(14.0),
        color_hex: Some("1E293B".into()),
        show_header: false,
        show_date: true,
        show_footer: true,
        show_page_number: false,
    };
    let deck = RichSlideDeck {
        title: "마스터".into(),
        slides: vec![RichSlide {
            title: "표지".into(),
            notes: "발표자 메모".into(),
            ..RichSlide::default()
        }],
        settings: DeckSettings {
            handout_footer: HandoutFooter {
                date: SlideDate::Fixed("2026-12-14".into()),
                header: Some("유인물 머리글".into()),
                footer: Some("유인물 바닥글".into()),
                page_number: true,
            },
            handout_master: hm.clone(),
            notes_master: nm.clone(),
            ..DeckSettings::default()
        },
        ..RichSlideDeck::default()
    };

    let pptx = OoxmlCodec::pack_pptx_rich(&deck, false).expect("pack pptx");
    let back_pptx = OoxmlCodec::unpack_pptx_rich(&pptx).expect("unpack pptx");
    assert_eq!(back_pptx.settings.handout_master, hm);
    assert_eq!(back_pptx.settings.notes_master, nm);

    let odp = OdfCodec::pack_odp_rich(&deck).expect("pack odp");
    let back_odp = OdfCodec::unpack_odp_rich(&odp).expect("unpack odp");
    assert_eq!(back_odp.settings.handout_master, hm);
    assert_eq!(back_odp.settings.notes_master, nm);

    // Fail-Closed validation.
    let bad_hm = HandoutMasterSettings {
        slides_per_page: 5,
        ..HandoutMasterSettings::default()
    };
    assert!(bad_hm.validate().is_err());

    let bad_nm = NotesMasterSettings {
        font_size_pt: Some(200.0),
        ..NotesMasterSettings::default()
    };
    assert!(bad_nm.validate().is_err());
}

#[test]
fn slide_pdf_applies_grayscale_bw_hidden_group_and_comments() {
    let deck = RichSlideDeck {
        title: "PDF 색상과 메모".into(),
        slides: vec![RichSlide {
            elements: vec![
                sample_shape("visible-box", 60.0, 60.0),
                sample_shape("hidden-a", 240.0, 60.0),
                sample_shape("hidden-b", 400.0, 60.0),
            ],
            ext: SlideExt {
                groups: vec![SlideGroup {
                    id: "g-hide".into(),
                    name: Some("숨긴 그룹".into()),
                    hidden: true,
                    members: vec!["hidden-a".into(), "hidden-b".into()],
                }],
                comments: vec![SlideComment {
                    author: "리뷰어".into(),
                    text: "PDF 메모 반영 확인".into(),
                    date: "2026-12-14T10:00:00".into(),
                    x_eighth_pt: Some(800),
                    y_eighth_pt: Some(400),
                }],
                ..SlideExt::default()
            },
            ..RichSlide::default()
        }],
        ..RichSlideDeck::default()
    };

    let color_pdf = String::from_utf8_lossy(
        &encode_slide_pdf_with_options(
            &deck,
            "색상",
            SlidePdfOptions {
                color_mode: SlideColorMode::Color,
                include_comments: false,
            },
        )
        .expect("color pdf"),
    )
    .into_owned();
    let gray_pdf = String::from_utf8_lossy(
        &encode_slide_pdf_with_options(
            &deck,
            "회색조",
            SlidePdfOptions {
                color_mode: SlideColorMode::Grayscale,
                include_comments: true,
            },
        )
        .expect("gray pdf"),
    )
    .into_owned();
    let bw_pdf = String::from_utf8_lossy(
        &encode_slide_pdf_with_options(
            &deck,
            "흑백",
            SlidePdfOptions {
                color_mode: SlideColorMode::BlackAndWhite,
                include_comments: false,
            },
        )
        .expect("bw pdf"),
    )
    .into_owned();

    // Blue fill (0x2563EB -> 0.1451 0.3882 0.9216 rg) appears only in Color mode, never in Grayscale/BW.
    assert!(color_pdf.contains("0.1451 0.3882 0.9216 rg"));
    assert!(!gray_pdf.contains("0.1451 0.3882 0.9216 rg"));
    assert!(!bw_pdf.contains("0.1451 0.3882 0.9216 rg"));
    assert!(bw_pdf.contains("0.0000 0.0000 0.0000 rg"));

    // Hidden group members are not drawn; comment overlay adds extra ops when include_comments=true.
    assert!(!color_pdf.contains("hidden-a"));
    assert!(gray_pdf.len() > color_pdf.len());
}

#[test]
fn pptx_effect_list_and_docx_ppr_honor_ecma376_element_order() {
    let mut fx = ElementFx::new("s1");
    fx.shadow = Some(SlideShadow {
        color: "1E293B".into(),
        alpha_pct: 50,
        blur_pt: 4.0,
        dist_pt: 3.0,
        angle_deg: 45.0,
    });
    fx.shape_fx = Some(ShapeEffects {
        reflection: Some(TextReflection {
            alpha_pct: 40,
            dist_pt: 2.0,
            size_pct: 35,
        }),
        glow: Some(TextGlow {
            color: "F59E0B".into(),
            alpha_pct: 65,
            radius_pt: 6.0,
        }),
        soft_edge_pt: Some(3.0),
        bevel_preset: Some("circle".into()),
        bevel_pt: Some(5.0),
    });
    let deck = RichSlideDeck {
        title: "OOXML 순서".into(),
        slides: vec![RichSlide {
            elements: vec![sample_shape("s1", 60.0, 60.0)],
            ext: SlideExt {
                fx: vec![fx],
                ..SlideExt::default()
            },
            ..RichSlide::default()
        }],
        ..RichSlideDeck::default()
    };
    let pptx = OoxmlCodec::pack_pptx_rich(&deck, false).expect("pack pptx");
    let entries = consorsoffice_formats::ZipArchiveCodec::unpack(
        &pptx,
        &consorsoffice_formats::ZipSecurityPolicy::default(),
    )
    .expect("unpack zip");
    let slide_xml = entries
        .iter()
        .find(|e| e.path == "ppt/slides/slide1.xml")
        .map(|e| String::from_utf8_lossy(&e.data).into_owned())
        .expect("slide1.xml");
    let i_glow = slide_xml.find("<a:glow ").expect("glow");
    let i_shdw = slide_xml.find("<a:outerShdw ").expect("outerShdw");
    let i_refl = slide_xml.find("<a:reflection ").expect("reflection");
    let i_soft = slide_xml.find("<a:softEdge ").expect("softEdge");
    assert!(
        i_glow < i_shdw && i_shdw < i_refl && i_refl < i_soft,
        "CT_EffectList sequence violated: glow={i_glow}, outerShdw={i_shdw}, reflection={i_refl}, softEdge={i_soft}"
    );

    // DOCX CT_PPrBase sequence: keepNext < keepLines < pageBreakBefore < framePr < widowControl.
    let mut p = RichParagraph {
        runs: vec![RichRun::plain("첫 글자 확대 + 분리 방지")],
        keep_next: true,
        keep_lines: true,
        page_break_before: true,
        widow_control: true,
        ..RichParagraph::default()
    };
    p.word.drop_cap = Some(consorsoffice_formats::rich_word_blocks::RichDropCap {
        lines: 3,
        in_margin: false,
        distance_twips: 0,
    });
    let doc = RichDocument {
        title: "pPr 순서".into(),
        blocks: vec![RichBlock::Paragraph(Box::new(p))],
        ..RichDocument::default()
    };
    let docx = UniversalFormatConverter::encode_rich(&doc, DocumentFormat::Docx, None)
        .expect("encode docx");
    let docx_entries = consorsoffice_formats::ZipArchiveCodec::unpack(
        &docx,
        &consorsoffice_formats::ZipSecurityPolicy::default(),
    )
    .expect("unpack docx zip");
    let doc_xml = docx_entries
        .iter()
        .find(|e| e.path == "word/document.xml")
        .map(|e| String::from_utf8_lossy(&e.data).into_owned())
        .expect("word/document.xml");
    let i_kn = doc_xml.find("<w:keepNext/>").expect("keepNext");
    let i_kl = doc_xml.find("<w:keepLines/>").expect("keepLines");
    let i_pb = doc_xml
        .find("<w:pageBreakBefore/>")
        .expect("pageBreakBefore");
    let i_fp = doc_xml.find("<w:framePr ").expect("framePr");
    let i_wc = doc_xml.find("<w:widowControl/>").expect("widowControl");
    assert!(
        i_kn < i_kl && i_kl < i_pb && i_pb < i_fp && i_fp < i_wc,
        "CT_PPrBase sequence violated: keepNext={i_kn}, keepLines={i_kl}, pageBreakBefore={i_pb}, framePr={i_fp}, widowControl={i_wc}"
    );
}

#[test]
fn pptx_txbody_defrpr_effects_and_i64_max_modern_comment_pos_fail_closed() {
    let deck = RichSlideDeck {
        title: "경계 입력".into(),
        slides: vec![RichSlide {
            elements: vec![sample_shape("s1", 60.0, 60.0)],
            ext: SlideExt {
                comments: vec![SlideComment {
                    author: "리뷰어".into(),
                    text: "오버플로 테스트".into(),
                    date: "2026-12-14T09:00:00".into(),
                    x_eighth_pt: Some(800),
                    y_eighth_pt: Some(400),
                }],
                ..SlideExt::default()
            },
            ..RichSlide::default()
        }],
        ..RichSlideDeck::default()
    };
    let pptx = OoxmlCodec::pack_pptx_rich(&deck, false).expect("pack pptx");
    let mut entries: Vec<(String, Vec<u8>)> = consorsoffice_formats::ZipArchiveCodec::unpack(
        &pptx,
        &consorsoffice_formats::ZipSecurityPolicy::default(),
    )
    .expect("unpack zip")
    .into_iter()
    .map(|e| (e.path, e.data))
    .collect();

    // 1) Inject a text-level <a:defRPr><a:effectLst><a:glow .../></a:effectLst></a:defRPr> inside <p:txBody>.
    let mut patched_slide = false;
    let mut patched_modern = false;
    for (path, data) in &mut entries {
        if path == "ppt/slides/slide1.xml" {
            let xml = String::from_utf8_lossy(data).into_owned();
            let patched = xml.replacen(
                "<a:lstStyle/>",
                "<a:lstStyle><a:lvl1pPr><a:defRPr><a:effectLst><a:glow rad=\"101600\"><a:srgbClr val=\"FF0000\"/></a:glow></a:effectLst></a:defRPr></a:lvl1pPr></a:lstStyle>",
                1,
            );
            assert_ne!(xml, patched, "slide1.xml patched");
            *data = patched.into_bytes();
            patched_slide = true;
        }
        // 2) Replace modern comment pos with i64::MAX (overflow attack) and remove legacy comment1.xml
        //    so unpack reads modern comments.
        if path == "ppt/comments/modernComment1.xml" {
            let xml = String::from_utf8_lossy(data).into_owned();
            let patched = xml.replacen(
                "<p188:pos x=\"1270000\" y=\"635000\"/>",
                "<p188:pos x=\"9223372036854775807\" y=\"100\"/>",
                1,
            );
            assert_ne!(xml, patched, "modernComment1.xml patched");
            *data = patched.into_bytes();
            patched_modern = true;
        }
    }
    assert!(
        patched_slide && patched_modern,
        "both XML entries must be patched"
    );
    entries.retain(|(p, _)| p != "ppt/comments/comment1.xml");
    let mutated =
        consorsoffice_formats::ZipArchiveCodec::pack_compressed(&entries).expect("repack");
    let back = OoxmlCodec::unpack_pptx_rich(&mutated).expect("unpack mutated pptx without panic");

    // Text defRPr glow must NOT leak into shape_fx.
    assert!(
        back.slides[0]
            .ext
            .fx_of("s1")
            .and_then(|f| f.shape_fx.as_ref())
            .is_none(),
        "txBody defRPr glow leaked into shape_fx"
    );
    // Overflowing p188:pos must fail closed to None without panicking.
    assert_eq!(back.slides[0].ext.comments.len(), 1);
    assert_eq!(back.slides[0].ext.comments[0].x_eighth_pt, None);
    assert_eq!(back.slides[0].ext.comments[0].y_eighth_pt, None);
}

fn minimal_rgb_png_2x1() -> Vec<u8> {
    fn chunk(kind: &[u8; 4], data: &[u8]) -> Vec<u8> {
        let mut out = Vec::with_capacity(12 + data.len());
        out.extend_from_slice(&(data.len() as u32).to_be_bytes());
        out.extend_from_slice(kind);
        out.extend_from_slice(data);
        let mut h = crc32fast::Hasher::new();
        h.update(kind);
        h.update(data);
        out.extend_from_slice(&h.finalize().to_be_bytes());
        out
    }
    let mut png = vec![137, 80, 78, 71, 13, 10, 26, 10];
    // 2x1, 8-bit, RGB (color_type=2)
    let ihdr = [0, 0, 0, 2, 0, 0, 0, 1, 8, 2, 0, 0, 0];
    png.extend_from_slice(&chunk(b"IHDR", &ihdr));
    // Scanline: filter=0, pixel0=(255,0,0) red (luma=76), pixel1=(240,240,240) light gray (luma=240)
    let raw = [0u8, 255, 0, 0, 240, 240, 240];
    let z = miniz_oxide::deflate::compress_to_vec_zlib(&raw, 6);
    png.extend_from_slice(&chunk(b"IDAT", &z));
    png.extend_from_slice(&chunk(b"IEND", &[]));
    png
}

#[test]
fn slide_pdf_converts_png_images_and_picture_backgrounds_in_grayscale_and_bw_modes() {
    let img = consorsoffice_formats::RichImage::new(minimal_rgb_png_2x1(), "sample.png")
        .expect("valid rgb png");
    let deck = RichSlideDeck {
        title: "PNG 회색조·흑백".into(),
        slides: vec![RichSlide {
            elements: vec![SlideElement::Image {
                id: "img1".into(),
                rect: SlideBox {
                    x: 40.0,
                    y: 40.0,
                    w: 120.0,
                    h: 60.0,
                },
                image: img.clone(),
                alt: "색상 PNG".into(),
            }],
            ext: SlideExt {
                background: Some(consorsoffice_formats::SlideBackground::Picture(img)),
                ..SlideExt::default()
            },
            ..RichSlide::default()
        }],
        ..RichSlideDeck::default()
    };

    let color_pdf = String::from_utf8_lossy(
        &encode_slide_pdf_with_options(
            &deck,
            "색상",
            SlidePdfOptions {
                color_mode: SlideColorMode::Color,
                include_comments: false,
            },
        )
        .expect("color pdf"),
    )
    .into_owned();
    let gray_pdf = String::from_utf8_lossy(
        &encode_slide_pdf_with_options(
            &deck,
            "회색조",
            SlidePdfOptions {
                color_mode: SlideColorMode::Grayscale,
                include_comments: false,
            },
        )
        .expect("gray pdf"),
    )
    .into_owned();
    let bw_pdf = String::from_utf8_lossy(
        &encode_slide_pdf_with_options(
            &deck,
            "흑백",
            SlidePdfOptions {
                color_mode: SlideColorMode::BlackAndWhite,
                include_comments: false,
            },
        )
        .expect("bw pdf"),
    )
    .into_owned();

    assert!(color_pdf.contains("/ColorSpace /DeviceRGB"));
    assert!(!color_pdf.contains("/ColorSpace /DeviceGray"));
    assert!(gray_pdf.contains("/ColorSpace /DeviceGray"));
    assert!(!gray_pdf.contains("/ColorSpace /DeviceRGB"));
    assert!(bw_pdf.contains("/ColorSpace /DeviceGray"));
    assert!(!bw_pdf.contains("/ColorSpace /DeviceRGB"));
    assert_ne!(
        gray_pdf, bw_pdf,
        "grayscale and black-and-white streams differ"
    );

    // 8-bit RGBA PNG also converts to /DeviceGray and preserves /SMask in Grayscale and B&W modes.
    let mut rgba_png = vec![137, 80, 78, 71, 13, 10, 26, 10];
    let mk_chunk = |kind: &[u8; 4], data: &[u8]| {
        let mut out = Vec::with_capacity(12 + data.len());
        out.extend_from_slice(&(data.len() as u32).to_be_bytes());
        out.extend_from_slice(kind);
        out.extend_from_slice(data);
        let mut h = crc32fast::Hasher::new();
        h.update(kind);
        h.update(data);
        out.extend_from_slice(&h.finalize().to_be_bytes());
        out
    };
    rgba_png.extend_from_slice(&mk_chunk(b"IHDR", &[0, 0, 0, 2, 0, 0, 0, 1, 8, 6, 0, 0, 0]));
    let raw_rgba = [0u8, 255, 0, 0, 128, 240, 240, 240, 255];
    let z_rgba = miniz_oxide::deflate::compress_to_vec_zlib(&raw_rgba, 6);
    rgba_png.extend_from_slice(&mk_chunk(b"IDAT", &z_rgba));
    rgba_png.extend_from_slice(&mk_chunk(b"IEND", &[]));
    let rgba_img =
        consorsoffice_formats::RichImage::new(rgba_png, "alpha.png").expect("valid rgba png");
    let rgba_deck = RichSlideDeck {
        title: "RGBA 회색조".into(),
        slides: vec![RichSlide {
            elements: vec![SlideElement::Image {
                id: "rgba1".into(),
                rect: SlideBox {
                    x: 20.0,
                    y: 20.0,
                    w: 100.0,
                    h: 50.0,
                },
                image: rgba_img,
                alt: "투명 PNG".into(),
            }],
            ..RichSlide::default()
        }],
        ..RichSlideDeck::default()
    };
    let rgba_gray = String::from_utf8_lossy(
        &encode_slide_pdf_with_options(
            &rgba_deck,
            "RGBA 회색조",
            SlidePdfOptions {
                color_mode: SlideColorMode::Grayscale,
                include_comments: false,
            },
        )
        .expect("rgba gray pdf"),
    )
    .into_owned();
    assert!(rgba_gray.contains("/ColorSpace /DeviceGray"));
    assert!(!rgba_gray.contains("/ColorSpace /DeviceRGB"));
    assert!(rgba_gray.contains("/SMask "), "RGBA soft mask preserved");
}
