//! PD-488 Batch 2 integration tests:
//! - Pages paragraph pagination (`keepNext`/`keepLines`/`widowControl`) DOCX/ODT roundtrip
//! - Slide shape effects (`ShapeEffects`: reflection, glow, soft edge, 3D bevel) PPTX/ODP roundtrip
//! - Slide selection pane group `name`/`hidden` PPTX/ODP roundtrip & PDF hiding
//! - Slide comments `p:pos`/`p188:pos`/ODP `svg:x`/`svg:y` roundtrip & PDF overlay
//! - Slide color-capable & extended animations + 8 classic transitions PPTX/ODP roundtrip
//! - Slide Grayscale/Black-and-White PDF export
//! - Slide Handout Master & Notes Master settings PPTX/ODP roundtrip
//! - Fail-Closed malicious input rejections

use easyoffice_formats::{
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
        blocks: vec![RichBlock::Paragraph(p1), RichBlock::Paragraph(p2)],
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

    // Blue fill (0x2563EB -> 0.145 0.388 0.922 rg) appears only in Color mode, never in Grayscale/BW.
    assert!(color_pdf.contains("0.145 0.388 0.922 rg"));
    assert!(!gray_pdf.contains("0.145 0.388 0.922 rg"));
    assert!(!bw_pdf.contains("0.145 0.388 0.922 rg"));
    assert!(bw_pdf.contains("0.000 0.000 0.000 rg"));

    // Hidden group members are not drawn; comment overlay adds extra ops when include_comments=true.
    assert!(!color_pdf.contains("hidden-a"));
    assert!(gray_pdf.len() > color_pdf.len());
}
