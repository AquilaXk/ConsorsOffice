//! PD-1104: complete slide transitions (52 variants: ECMA-376 §19.5 classic + `p14:*` + `p15:prstTrans` + `p159:morph`),
//! transition sound preset/loop/stop (`p:stSnd loop="1"`, `p:endSnd`), and extended animations (`Checkerboard`, `RandomBar`,
//! `Wedge`, `Bounce`, `GrowAndTurn`) PPTX and ODP round-trips with fail-closed validation.

use consorsoffice_formats::{
    AnimClass, AnimDir, AnimEffect, AnimStart, ConsorsOfficeError, OdfCodec, OoxmlCodec, RichSlide,
    RichSlideDeck, SlideAnim, SlideBox, SlideElement, SlideExt, SlideMasterLayout, SlideShapeType,
    SlideTextAlign, SlideTransition, ANIM_SOUND_PRESETS,
};

fn base_slide(transition: SlideTransition, ext: SlideExt) -> RichSlide {
    RichSlide {
        title: "전환 테스트".to_string(),
        bullets: vec![],
        notes: String::new(),
        layout: SlideMasterLayout::Blank,
        transition,
        elements: vec![SlideElement::Shape {
            id: "s1".to_string(),
            shape_type: SlideShapeType::Rect,
            rect: SlideBox {
                x: 60.0,
                y: 80.0,
                w: 240.0,
                h: 120.0,
            },
            fill: Some("4472C4".to_string()),
            stroke: Some("1D4ED8".to_string()),
            stroke_width_pt: 1.5,
            text: "도형".to_string(),
            font_size_pt: 18.0,
            bold: false,
            italic: false,
            underline: false,
            color: Some("FFFFFF".to_string()),
            align: SlideTextAlign::Center,
        }],
        ext,
    }
}

fn dir_for(t: SlideTransition) -> Option<AnimDir> {
    if t.has_lr() {
        Some(AnimDir::Right)
    } else if t.has_axis() {
        Some(AnimDir::Top)
    } else if t.has_side() {
        Some(AnimDir::Bottom)
    } else {
        None
    }
}

#[test]
fn all_52_transitions_round_trip_pptx_and_odp() {
    assert_eq!(SlideTransition::ALL.len(), 52);
    let slides: Vec<RichSlide> = SlideTransition::ALL
        .into_iter()
        .enumerate()
        .map(|(i, t)| {
            let ext = SlideExt {
                transition_dir: dir_for(t),
                transition_ms: Some(if i % 3 == 0 {
                    0
                } else if i % 3 == 1 {
                    750
                } else {
                    2500
                }),
                ..SlideExt::default()
            };
            base_slide(t, ext)
        })
        .collect();
    let deck = RichSlideDeck {
        slides: slides.clone(),
        ..RichSlideDeck::default()
    };

    let pptx = OoxmlCodec::pack_pptx_rich(&deck, false).expect("write pptx");
    let back_pptx = OoxmlCodec::unpack_pptx_rich(&pptx).expect("read pptx");
    assert_eq!(back_pptx.slides.len(), 52);
    for (i, (orig, back)) in slides.iter().zip(back_pptx.slides.iter()).enumerate() {
        assert_eq!(back.transition, orig.transition, "pptx s{i} transition");
        assert_eq!(
            back.ext.transition_dir, orig.ext.transition_dir,
            "pptx s{i} dir ({:?})",
            orig.transition
        );
        assert_eq!(
            back.ext.transition_ms, orig.ext.transition_ms,
            "pptx s{i} ms ({:?})",
            orig.transition
        );
    }

    let odp = OdfCodec::pack_odp_rich(&deck).expect("write odp");
    let back_odp = OdfCodec::unpack_odp_rich(&odp).expect("read odp");
    assert_eq!(back_odp.slides.len(), 52);
    for (i, (orig, back)) in slides.iter().zip(back_odp.slides.iter()).enumerate() {
        assert_eq!(back.transition, orig.transition, "odp s{i} transition");
        let expected_odp_dir = if orig.transition == SlideTransition::Wipe {
            Some(AnimDir::Top)
        } else {
            orig.ext.transition_dir
        };
        assert_eq!(
            back.ext.transition_dir, expected_odp_dir,
            "odp s{i} dir ({:?})",
            orig.transition
        );
        assert_eq!(
            back.ext.transition_ms, orig.ext.transition_ms,
            "odp s{i} ms ({:?})",
            orig.transition
        );
    }
}

#[test]
fn transition_sound_preset_loop_and_stop_round_trip_pptx_and_reject_invalid() {
    let preset_slide = base_slide(
        SlideTransition::Morph,
        SlideExt {
            transition_ms: Some(1200),
            transition_sound_preset: Some(ANIM_SOUND_PRESETS[0].to_string()),
            transition_sound_loop: true,
            ..SlideExt::default()
        },
    );
    let stop_slide = base_slide(
        SlideTransition::Cut,
        SlideExt {
            transition_sound_stop: true,
            ..SlideExt::default()
        },
    );
    let deck = RichSlideDeck {
        slides: vec![preset_slide, stop_slide],
        ..RichSlideDeck::default()
    };

    let pptx = OoxmlCodec::pack_pptx_rich(&deck, false).expect("write pptx");
    let back = OoxmlCodec::unpack_pptx_rich(&pptx).expect("read pptx");
    assert_eq!(back.slides[0].transition, SlideTransition::Morph);
    assert_eq!(
        back.slides[0].ext.transition_sound_preset.as_deref(),
        Some("chime")
    );
    assert!(back.slides[0].ext.transition_sound.is_none());
    assert!(back.slides[0].ext.transition_sound_loop);
    assert_eq!(back.slides[1].transition, SlideTransition::Cut);
    assert!(back.slides[1].ext.transition_sound_stop);

    // Invalid preset name must fail closed.
    let bad = RichSlideDeck {
        slides: vec![base_slide(
            SlideTransition::Fade,
            SlideExt {
                transition_sound_preset: Some("nonexistent-bell".to_string()),
                ..SlideExt::default()
            },
        )],
        ..RichSlideDeck::default()
    };
    assert!(matches!(
        OoxmlCodec::pack_pptx_rich(&bad, false),
        Err(ConsorsOfficeError::InvalidArgument(_))
    ));
}

#[test]
fn random_bar_and_grow_and_turn_animations_round_trip_pptx_and_odp() {
    let anims = vec![
        SlideAnim {
            target: "s1".to_string(),
            class: AnimClass::Entrance,
            effect: AnimEffect::RandomBar,
            start: AnimStart::OnClick,
            duration_ms: 800,
            delay_ms: 100,
            direction: AnimDir::Bottom,
            option: 0,
            path: None,
            trigger: None,
            sound: None,
            color: None,
        },
        SlideAnim {
            target: "s1".to_string(),
            class: AnimClass::Exit,
            effect: AnimEffect::GrowAndTurn,
            start: AnimStart::AfterPrevious,
            duration_ms: 900,
            delay_ms: 0,
            direction: AnimDir::Bottom,
            option: 0,
            path: None,
            trigger: None,
            sound: None,
            color: None,
        },
        SlideAnim {
            target: "s1".to_string(),
            class: AnimClass::Entrance,
            effect: AnimEffect::Checkerboard,
            start: AnimStart::WithPrevious,
            duration_ms: 600,
            delay_ms: 0,
            direction: AnimDir::Left,
            option: 0,
            path: None,
            trigger: None,
            sound: None,
            color: None,
        },
        SlideAnim {
            target: "s1".to_string(),
            class: AnimClass::Entrance,
            effect: AnimEffect::Wedge,
            start: AnimStart::OnClick,
            duration_ms: 700,
            delay_ms: 0,
            direction: AnimDir::Bottom,
            option: 0,
            path: None,
            trigger: None,
            sound: None,
            color: None,
        },
        SlideAnim {
            target: "s1".to_string(),
            class: AnimClass::Entrance,
            effect: AnimEffect::Bounce,
            start: AnimStart::OnClick,
            duration_ms: 1000,
            delay_ms: 0,
            direction: AnimDir::Bottom,
            option: 0,
            path: None,
            trigger: None,
            sound: None,
            color: None,
        },
    ];
    let deck = RichSlideDeck {
        slides: vec![base_slide(
            SlideTransition::None,
            SlideExt {
                anims: anims.clone(),
                ..SlideExt::default()
            },
        )],
        ..RichSlideDeck::default()
    };

    let pptx = OoxmlCodec::pack_pptx_rich(&deck, false).expect("write pptx");
    let back_pptx = OoxmlCodec::unpack_pptx_rich(&pptx).expect("read pptx");
    assert_eq!(back_pptx.slides[0].ext.anims.len(), anims.len());
    for (orig, back) in anims.iter().zip(back_pptx.slides[0].ext.anims.iter()) {
        assert_eq!(back.class, orig.class);
        assert_eq!(back.effect, orig.effect);
        assert_eq!(back.start, orig.start);
        assert_eq!(back.duration_ms, orig.duration_ms);
    }

    let odp = OdfCodec::pack_odp_rich(&deck).expect("write odp");
    let back_odp = OdfCodec::unpack_odp_rich(&odp).expect("read odp");
    assert_eq!(back_odp.slides[0].ext.anims.len(), anims.len());
    for (orig, back) in anims.iter().zip(back_odp.slides[0].ext.anims.iter()) {
        assert_eq!(back.class, orig.class);
        assert_eq!(back.effect, orig.effect);
        assert_eq!(back.start, orig.start);
        assert_eq!(back.duration_ms, orig.duration_ms);
    }
}
