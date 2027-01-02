//! PD-455: the animation effects `도형`, `바퀴`, `분할`, `올라오기`, `펄스`, `색 윤곽선` and `흔들기` with their effect options, and the
//! 동작 (jump to a slide on a click or when the pointer is over) of a slide object are saved to PPTX and read back. A preset,
//! subtype or action the editor does not offer is left out or read as the default; an ODP save says what it cannot hold.

use consorsoffice_formats::{
    odp_unsaved_extras_warnings, AnimClass, AnimDir, AnimEffect, AnimStart, ConsorsOfficeError,
    OdfCodec, OoxmlCodec, RichSlide, RichSlideDeck, SlideAction, SlideAnim, SlideBox, SlideElement,
    SlideExt, SlideJump, SlideTextAlign, ZipArchiveCodec, ZipSecurityPolicy,
};

fn text_box(id: &str) -> SlideElement {
    SlideElement::TextBox {
        id: id.into(),
        rect: SlideBox {
            x: 40.0,
            y: 40.0,
            w: 200.0,
            h: 60.0,
        },
        text: id.into(),
        font_size_pt: 18.0,
        bold: false,
        italic: false,
        underline: false,
        align: SlideTextAlign::Left,
        color: None,
        fill: None,
        role: None,
    }
}

fn anim(class: AnimClass, effect: AnimEffect, option: u8) -> SlideAnim {
    SlideAnim {
        target: "t1".into(),
        class,
        effect,
        start: AnimStart::OnClick,
        duration_ms: 700,
        delay_ms: 0,
        direction: AnimDir::default(),
        option,
        path: None,
        color: None,
        trigger: None,
        sound: None,
    }
}

fn deck_with(anims: Vec<SlideAnim>) -> RichSlideDeck {
    RichSlideDeck {
        title: "효과".into(),
        slides: vec![RichSlide {
            title: "제목".into(),
            elements: vec![text_box("t1")],
            ext: SlideExt {
                anims,
                ..SlideExt::default()
            },
            ..RichSlide::default()
        }],
        ..RichSlideDeck::default()
    }
}

fn part(bytes: &[u8], path: &str) -> String {
    ZipArchiveCodec::unpack(bytes, &ZipSecurityPolicy::default())
        .expect("unpack")
        .into_iter()
        .find(|e| e.path == path)
        .map(|e| String::from_utf8(e.data).expect("utf8"))
        .unwrap_or_else(|| panic!("missing {path}"))
}

fn repacked(bytes: &[u8], path: &str, edit: impl Fn(&str) -> String) -> Vec<u8> {
    let pairs: Vec<(String, Vec<u8>)> =
        ZipArchiveCodec::unpack(bytes, &ZipSecurityPolicy::default())
            .expect("unpack")
            .into_iter()
            .map(|e| {
                if e.path == path {
                    (
                        e.path,
                        edit(&String::from_utf8(e.data).expect("utf8")).into_bytes(),
                    )
                } else {
                    (e.path, e.data)
                }
            })
            .collect();
    ZipArchiveCodec::pack(&pairs).expect("repack")
}

const NEW_ENTRANCE: [(AnimEffect, u8); 12] = [
    (AnimEffect::Shape, 0),
    (AnimEffect::Shape, 1),
    (AnimEffect::Shape, 2),
    (AnimEffect::Shape, 3),
    (AnimEffect::Wheel, 1),
    (AnimEffect::Wheel, 4),
    (AnimEffect::Wheel, 8),
    (AnimEffect::Split, 0),
    (AnimEffect::Split, 1),
    (AnimEffect::Split, 2),
    (AnimEffect::Split, 3),
    (AnimEffect::Float, 0),
];

#[test]
fn every_new_entrance_and_exit_effect_survives_a_pptx_round_trip_with_its_option() {
    for class in [AnimClass::Entrance, AnimClass::Exit] {
        for (effect, option) in NEW_ENTRANCE {
            let d = deck_with(vec![anim(class, effect, option)]);
            let bytes = OoxmlCodec::pack_pptx_rich(&d, false).expect("pack");
            let back = OoxmlCodec::unpack_pptx_rich(&bytes).expect("unpack");
            let read = &back.slides[0].ext.anims;
            assert_eq!(read.len(), 1, "{class:?} {effect:?} {option}");
            assert_eq!(
                (read[0].class, read[0].effect, read[0].option),
                (class, effect, option),
                "{class:?}"
            );
        }
    }
}

#[test]
fn every_new_emphasis_effect_survives_a_pptx_round_trip() {
    for effect in [AnimEffect::Pulse, AnimEffect::LineColor, AnimEffect::Teeter] {
        let bytes = OoxmlCodec::pack_pptx_rich(
            &deck_with(vec![anim(AnimClass::Emphasis, effect, 0)]),
            false,
        )
        .expect("pack");
        let back = OoxmlCodec::unpack_pptx_rich(&bytes).expect("unpack");
        assert_eq!(back.slides[0].ext.anims[0].effect, effect);
        assert_eq!(back.slides[0].ext.anims[0].class, AnimClass::Emphasis);
    }
}

#[test]
fn the_timing_part_carries_the_preset_numbers_and_the_filters_of_the_standard() {
    let cases = [
        (
            AnimClass::Entrance,
            AnimEffect::Shape,
            0,
            "presetID=\"6\" presetClass=\"entr\" presetSubtype=\"16\"",
            "circle(in)",
        ),
        (
            AnimClass::Exit,
            AnimEffect::Shape,
            3,
            "presetID=\"13\" presetClass=\"exit\" presetSubtype=\"32\"",
            "plus(out)",
        ),
        (
            AnimClass::Entrance,
            AnimEffect::Wheel,
            8,
            "presetID=\"21\" presetClass=\"entr\" presetSubtype=\"8\"",
            "wheel(8)",
        ),
        (
            AnimClass::Entrance,
            AnimEffect::Split,
            2,
            "presetID=\"16\" presetClass=\"entr\" presetSubtype=\"21\"",
            "barn(inVertical)",
        ),
        (
            AnimClass::Exit,
            AnimEffect::Split,
            1,
            "presetID=\"16\" presetClass=\"exit\" presetSubtype=\"42\"",
            "barn(outHorizontal)",
        ),
        (
            AnimClass::Entrance,
            AnimEffect::Float,
            0,
            "presetID=\"42\" presetClass=\"entr\"",
            "fade",
        ),
        (
            AnimClass::Emphasis,
            AnimEffect::Pulse,
            0,
            "presetID=\"26\" presetClass=\"emph\"",
            "<p:animScale>",
        ),
        (
            AnimClass::Emphasis,
            AnimEffect::LineColor,
            0,
            "presetID=\"7\" presetClass=\"emph\"",
            "stroke.color",
        ),
        (
            AnimClass::Emphasis,
            AnimEffect::Teeter,
            0,
            "presetID=\"32\" presetClass=\"emph\"",
            "<p:animRot",
        ),
    ];
    for (class, effect, option, preset, behavior) in cases {
        let bytes =
            OoxmlCodec::pack_pptx_rich(&deck_with(vec![anim(class, effect, option)]), false)
                .expect("pack");
        let xml = part(&bytes, "ppt/slides/slide1.xml");
        assert!(xml.contains(preset), "{effect:?}: {xml}");
        assert!(xml.contains(behavior), "{effect:?}: {behavior}");
    }
}

#[test]
fn a_subtype_or_preset_the_editor_does_not_know_reads_as_the_default_or_is_left_out() {
    let bytes = OoxmlCodec::pack_pptx_rich(
        &deck_with(vec![anim(AnimClass::Entrance, AnimEffect::Wheel, 8)]),
        false,
    )
    .expect("pack");
    for hostile in ["999", "0", "5", "-1", "4294967296", "x", ""] {
        let evil = repacked(&bytes, "ppt/slides/slide1.xml", |x| {
            x.replace(
                "presetSubtype=\"8\"",
                &format!("presetSubtype=\"{hostile}\""),
            )
        });
        let read = OoxmlCodec::unpack_pptx_rich(&evil).expect("opens");
        assert_eq!(
            read.slides[0].ext.anims[0].option, 4,
            "wheel subtype {hostile}"
        );
    }
    let split = OoxmlCodec::pack_pptx_rich(
        &deck_with(vec![anim(AnimClass::Entrance, AnimEffect::Split, 0)]),
        false,
    )
    .expect("pack");
    let evil = repacked(&split, "ppt/slides/slide1.xml", |x| {
        x.replace("presetSubtype=\"26\"", "presetSubtype=\"7\"")
    });
    assert_eq!(
        OoxmlCodec::unpack_pptx_rich(&evil).expect("opens").slides[0]
            .ext
            .anims[0]
            .option,
        2
    );
    // Preset 3 (Blinds) was added in PD-488; use unimplemented preset 11 to test unknown preset omission.
    for preset in ["11", "41", "43", "255", "4294967295", "-5"] {
        let evil = repacked(&bytes, "ppt/slides/slide1.xml", |x| {
            x.replace("presetID=\"21\"", &format!("presetID=\"{preset}\""))
        });
        let read = OoxmlCodec::unpack_pptx_rich(&evil).expect("opens");
        assert!(
            read.slides[0].ext.anims.is_empty(),
            "preset {preset} is not played"
        );
    }
}

#[test]
fn the_validator_refuses_a_class_or_an_option_an_effect_does_not_take() {
    let bad = [
        anim(AnimClass::Emphasis, AnimEffect::Shape, 0),
        anim(AnimClass::Entrance, AnimEffect::Pulse, 0),
        anim(AnimClass::Exit, AnimEffect::Teeter, 0),
        anim(AnimClass::Entrance, AnimEffect::Shape, 4),
        anim(AnimClass::Entrance, AnimEffect::Wheel, 0),
        anim(AnimClass::Entrance, AnimEffect::Wheel, 5),
        anim(AnimClass::Entrance, AnimEffect::Wheel, 16),
        anim(AnimClass::Entrance, AnimEffect::Split, 4),
        anim(AnimClass::Entrance, AnimEffect::Fade, 1),
        anim(AnimClass::Emphasis, AnimEffect::Pulse, 255),
    ];
    for a in bad {
        let err = OoxmlCodec::pack_pptx_rich(&deck_with(vec![a.clone()]), false)
            .expect_err(&format!("{a:?}"));
        assert!(
            matches!(err, ConsorsOfficeError::InvalidArgument(_)),
            "{a:?}"
        );
    }
    assert_eq!(AnimEffect::Wheel.default_option(AnimClass::Entrance), 4);
    assert_eq!(AnimEffect::Split.default_option(AnimClass::Exit), 3);
}

#[test]
fn an_odp_save_round_trips_the_new_effects_and_actions_without_loss_warnings() {
    let mut d = deck_with(vec![
        anim(AnimClass::Entrance, AnimEffect::Fade, 0),
        anim(AnimClass::Entrance, AnimEffect::Wheel, 4),
        anim(AnimClass::Emphasis, AnimEffect::Pulse, 0),
    ]);
    d.slides[0].ext.fx_mut("t1").action = SlideAction {
        click: Some(SlideJump::Next),
        hover: None,
    };
    let warnings = odp_unsaved_extras_warnings(&d);
    assert!(warnings.is_empty(), "{warnings:?}");
    let bytes = OdfCodec::pack_odp_rich(&d).expect("odp");
    let back = OdfCodec::unpack_odp_rich(&bytes).expect("read");
    let effects: Vec<AnimEffect> = back.slides[0].ext.anims.iter().map(|a| a.effect).collect();
    assert_eq!(
        effects,
        vec![AnimEffect::Fade, AnimEffect::Wheel, AnimEffect::Pulse]
    );
    assert_eq!(back.slides[0].ext.anims[1].option, 4);
    assert_eq!(
        back.slides[0].ext.fx_of("t1").expect("fx").action.click,
        Some(SlideJump::Next)
    );
}

fn two_slide_deck(action: SlideAction) -> RichSlideDeck {
    let mut d = deck_with(Vec::new());
    d.slides.push(RichSlide {
        title: "둘".into(),
        ..RichSlide::default()
    });
    d.slides.push(RichSlide {
        title: "셋".into(),
        ..RichSlide::default()
    });
    d.slides[0].ext.fx_mut("t1").action = action;
    d
}

#[test]
fn every_jump_survives_a_pptx_round_trip_on_click_and_on_hover() {
    let jumps = [
        SlideJump::Next,
        SlideJump::Previous,
        SlideJump::First,
        SlideJump::Last,
        SlideJump::Slide(0),
        SlideJump::Slide(2),
    ];
    for click in jumps {
        for hover in [None, Some(SlideJump::Slide(1)), Some(SlideJump::Last)] {
            let d = two_slide_deck(SlideAction {
                click: Some(click),
                hover,
            });
            let bytes = OoxmlCodec::pack_pptx_rich(&d, false).expect("pack");
            let back = OoxmlCodec::unpack_pptx_rich(&bytes).expect("unpack");
            let action = back.slides[0].ext.fx_of("t1").expect("fx").action;
            assert_eq!((action.click, action.hover), (Some(click), hover));
        }
    }
}

#[test]
fn the_package_carries_the_standard_action_values_and_a_relationship_per_slide_jump() {
    let d = two_slide_deck(SlideAction {
        click: Some(SlideJump::Next),
        hover: Some(SlideJump::Slide(2)),
    });
    let bytes = OoxmlCodec::pack_pptx_rich(&d, false).expect("pack");
    let xml = part(&bytes, "ppt/slides/slide1.xml");
    assert!(
        xml.contains(
            "<a:hlinkClick r:id=\"\" action=\"ppaction://hlinkshowjump?jump=nextslide\"/>"
        ),
        "{xml}"
    );
    assert!(xml.contains("action=\"ppaction://hlinksldjump\""), "{xml}");
    let rels = part(&bytes, "ppt/slides/_rels/slide1.xml.rels");
    assert!(
        rels.contains("slide3.xml") && rels.contains("/relationships/slide\""),
        "{rels}"
    );
    let plain =
        OoxmlCodec::pack_pptx_rich(&two_slide_deck(SlideAction::default()), false).expect("pack");
    assert!(!part(&plain, "ppt/slides/slide1.xml").contains("hlink"));
}

#[test]
fn an_action_a_file_asks_for_beyond_the_listed_jumps_is_never_read() {
    let d = two_slide_deck(SlideAction {
        click: Some(SlideJump::Next),
        hover: Some(SlideJump::Slide(1)),
    });
    let bytes = OoxmlCodec::pack_pptx_rich(&d, false).expect("pack");
    for hostile in [
        "ppaction://program",
        "ppaction://hlinkfile",
        "ppaction://macro?name=Run",
        "ppaction://hlinkshowjump?jump=endshow",
        "ppaction://hlinkshowjump?jump=nextslide&x=1",
        "ppaction://hlinkshowjump?jump=NEXTSLIDE",
        "ppaction://hlinkshowjump?jump=",
        "PPACTION://hlinkshowjump?jump=nextslide",
        "https://example.test/",
        "javascript:alert(1)",
        "file:///etc/passwd",
        "",
    ] {
        let evil = repacked(&bytes, "ppt/slides/slide1.xml", |x| {
            x.replace("ppaction://hlinkshowjump?jump=nextslide", hostile)
        });
        let read = OoxmlCodec::unpack_pptx_rich(&evil).expect("opens");
        let action = read.slides[0]
            .ext
            .fx_of("t1")
            .map(|f| f.action)
            .unwrap_or_default();
        assert_eq!(action.click, None, "{hostile}");
        assert_eq!(
            action.hover,
            Some(SlideJump::Slide(1)),
            "the other action is kept: {hostile}"
        );
    }
}

#[test]
fn a_slide_jump_that_names_no_slide_of_the_deck_is_not_read() {
    let d = two_slide_deck(SlideAction {
        click: None,
        hover: Some(SlideJump::Slide(1)),
    });
    let bytes = OoxmlCodec::pack_pptx_rich(&d, false).expect("pack");
    let rels = part(&bytes, "ppt/slides/_rels/slide1.xml.rels");
    assert!(rels.contains("slide2.xml"));
    for target in [
        "slide99.xml",
        "../media/image1.png",
        "../slideLayouts/slideLayout1.xml",
        "../../etc/passwd",
    ] {
        let evil = repacked(&bytes, "ppt/slides/_rels/slide1.xml.rels", |r| {
            r.replace("Target=\"slide2.xml\"", &format!("Target=\"{target}\""))
        });
        if let Ok(read) = OoxmlCodec::unpack_pptx_rich(&evil) {
            let action = read.slides[0]
                .ext
                .fx_of("t1")
                .map(|f| f.action)
                .unwrap_or_default();
            assert_eq!(action.hover, None, "{target}");
        }
    }
    let evil = repacked(&bytes, "ppt/slides/slide1.xml", |x| {
        x.replace("<a:hlinkHover r:id=\"rId", "<a:hlinkHover r:id=\"rIdX")
    });
    let read = OoxmlCodec::unpack_pptx_rich(&evil).expect("opens");
    assert_eq!(
        read.slides[0]
            .ext
            .fx_of("t1")
            .map(|f| f.action.hover)
            .unwrap_or(None),
        None
    );
}

#[test]
fn the_validator_refuses_a_jump_to_a_slide_the_deck_does_not_have() {
    for place in [3u16, 4, 100, u16::MAX] {
        let d = two_slide_deck(SlideAction {
            click: Some(SlideJump::Slide(place)),
            hover: None,
        });
        assert!(
            matches!(
                OoxmlCodec::pack_pptx_rich(&d, false),
                Err(ConsorsOfficeError::InvalidArgument(_))
            ),
            "{place}"
        );
    }
    assert!(OoxmlCodec::pack_pptx_rich(
        &two_slide_deck(SlideAction {
            click: Some(SlideJump::Slide(2)),
            hover: None
        }),
        false
    )
    .is_ok());
}

#[test]
fn wire_names_parse_back_and_foreign_names_do_not() {
    for jump in [
        SlideJump::Next,
        SlideJump::Previous,
        SlideJump::First,
        SlideJump::Last,
        SlideJump::Slide(0),
        SlideJump::Slide(41),
    ] {
        assert_eq!(SlideJump::from_wire(&jump.to_wire()), Some(jump));
    }
    for hostile in [
        "",
        "Next",
        "next ",
        "slide",
        "slide:",
        "slide:0",
        "slide:-1",
        "slide: 1",
        "slide:1.5",
        "slide:+1",
        "slide:65537",
        "slide:99999",
        "slide:１",
        "slide:1;2",
        "program",
        "file:///x",
    ] {
        assert_eq!(SlideJump::from_wire(hostile), None, "{hostile:?}");
    }
}

#[test]
fn ole_verb_and_action_sound_round_trip_through_pptx() {
    use consorsoffice_formats::{MediaClip, MediaFormat, SlideActionSound, SlideAnimSound};

    let custom_wav = [
        b"RIFF".as_slice(),
        &[68, 0, 0, 0],
        b"WAVEfmt ",
        &[16, 0, 0, 0, 1, 0, 1, 0],
        &[0x40, 0x1F, 0, 0, 0x80, 0x3E, 0, 0, 2, 0, 16, 0],
        b"data",
        &[32, 0, 0, 0],
        &[0x11; 32],
    ]
    .concat();
    let audio_clip = MediaClip::new(custom_wav, MediaFormat::Wav).expect("valid wav");

    // 1. OLE verb + click custom audio + hover preset sound (sound-only on hover)
    let mut d = two_slide_deck(SlideAction {
        click: Some(SlideJump::OleVerb(0)),
        hover: None,
    });
    d.slides[0].ext.fx_mut("t1").action_sound = SlideActionSound {
        click: Some(SlideAnimSound {
            name: "custom_cue".to_string(),
            audio: Some(audio_clip.clone()),
        }),
        hover: Some(SlideAnimSound {
            name: "chime".to_string(),
            audio: None,
        }),
    };

    let bytes = OoxmlCodec::pack_pptx_rich(&d, false).expect("pack ole+sound");
    let xml = part(&bytes, "ppt/slides/slide1.xml");
    assert!(xml.contains("action=\"ppaction://ole\""), "{xml}");
    assert!(xml.contains("action=\"ppaction://noaction\""), "{xml}");
    assert!(xml.contains("<a:snd r:embed=\"rId"), "{xml}");
    assert!(xml.contains("name=\"custom_cue\""), "{xml}");
    assert!(xml.contains("name=\"chime\""), "{xml}");

    let back = OoxmlCodec::unpack_pptx_rich(&bytes).expect("unpack ole+sound");
    let fx = back.slides[0].ext.fx_of("t1").expect("fx");
    assert_eq!(fx.action.click, Some(SlideJump::OleVerb(0)));
    assert_eq!(fx.action.hover, None);
    let click_snd = fx.action_sound.click.as_ref().expect("click sound");
    assert_eq!(click_snd.name, "custom_cue");
    assert_eq!(click_snd.audio.as_ref(), Some(&audio_clip));
    let hover_snd = fx.action_sound.hover.as_ref().expect("hover sound");
    assert_eq!(hover_snd.name, "chime");
    assert_eq!(hover_snd.audio, None);

    // 2. Non-zero OLE verb (`ppaction://ole?verb=2`) round-trips cleanly.
    let d2 = two_slide_deck(SlideAction {
        click: Some(SlideJump::OleVerb(2)),
        hover: Some(SlideJump::OleVerb(0)),
    });
    let bytes2 = OoxmlCodec::pack_pptx_rich(&d2, false).expect("pack ole verb 2");
    let xml2 = part(&bytes2, "ppt/slides/slide1.xml");
    assert!(xml2.contains("action=\"ppaction://ole?verb=2\""), "{xml2}");
    let back2 = OoxmlCodec::unpack_pptx_rich(&bytes2).expect("unpack ole verb 2");
    let a2 = back2.slides[0].ext.fx_of("t1").expect("fx").action;
    assert_eq!(a2.click, Some(SlideJump::OleVerb(2)));
    assert_eq!(a2.hover, Some(SlideJump::OleVerb(0)));

    // 3. `<p:sndAc><p:stSnd><p:snd .../></p:stSnd></p:sndAc>` inside `hlinkClick` is also read safely.
    let with_sndac = repacked(&bytes, "ppt/slides/slide1.xml", |x| {
        x.replace("<a:snd ", "<p:sndAc><p:stSnd><p:snd ").replace(
            "name=\"custom_cue\"/>",
            "name=\"custom_cue\"/></p:stSnd></p:sndAc>",
        )
    });
    let back3 = OoxmlCodec::unpack_pptx_rich(&with_sndac).expect("unpack sndAc");
    assert_eq!(
        back3.slides[0]
            .ext
            .fx_of("t1")
            .expect("fx")
            .action_sound
            .click
            .as_ref()
            .map(|s| s.name.as_str()),
        Some("custom_cue")
    );
}

#[test]
fn program_and_macro_actions_fail_closed_and_suppress_attached_sounds() {
    use consorsoffice_formats::{
        is_forbidden_action_uri, parse_action_uri_strict, SlideActionSound, SlideAnimSound,
    };
    use std::collections::HashMap;

    let empty_rels = HashMap::new();
    for forbidden in [
        "ppaction://program",
        "ppaction://program?cmd=calc.exe",
        "PPACTION://PROGRAM",
        "ppaction://macro",
        "ppaction://macro?name=AutoRun",
        "PPACTION://MACRO?name=Evil",
        "ppaction://hlinkfile",
        "javascript:alert(1)",
        "file:///etc/passwd",
    ] {
        assert!(is_forbidden_action_uri(forbidden), "{forbidden}");
        assert!(
            matches!(
                parse_action_uri_strict(forbidden, None, &empty_rels, &[]),
                Err(ConsorsOfficeError::SecurityViolation(_))
            ),
            "{forbidden} must fail closed with SecurityViolation"
        );
    }

    // Valid safe OLE URIs pass strict validation while malformed OLE queries fail closed.
    assert_eq!(
        parse_action_uri_strict("ppaction://ole", None, &empty_rels, &[]).unwrap(),
        Some(SlideJump::OleVerb(0))
    );
    assert_eq!(
        parse_action_uri_strict("ppaction://ole?verb=3", None, &empty_rels, &[]).unwrap(),
        Some(SlideJump::OleVerb(3))
    );
    assert!(parse_action_uri_strict("ppaction://ole?verb=99999", None, &empty_rels, &[]).is_err());
    assert!(parse_action_uri_strict("ppaction://ole?cmd=x", None, &empty_rels, &[]).is_err());

    // Attached `<a:snd>` on a forbidden `ppaction://program` or `ppaction://macro` is also dropped.
    let mut d = two_slide_deck(SlideAction {
        click: Some(SlideJump::OleVerb(0)),
        hover: None,
    });
    d.slides[0].ext.fx_mut("t1").action_sound = SlideActionSound {
        click: Some(SlideAnimSound {
            name: "chime".to_string(),
            audio: None,
        }),
        hover: None,
    };
    let bytes = OoxmlCodec::pack_pptx_rich(&d, false).expect("pack");
    for hostile in ["ppaction://program", "ppaction://macro?name=Evil"] {
        let evil = repacked(&bytes, "ppt/slides/slide1.xml", |x| {
            x.replace("ppaction://ole", hostile)
        });
        let read = OoxmlCodec::unpack_pptx_rich(&evil).expect("opens safely");
        let fx = read.slides[0].ext.fx_of("t1");
        assert!(
            fx.is_none_or(|f| f.action.click.is_none() && f.action_sound.click.is_none()),
            "{hostile} must drop both action and sound"
        );
    }

    // Wire round-trip for safe OLE verbs and Fail-Closed rejection of program/macro wire strings.
    assert_eq!(SlideJump::from_wire("ole"), Some(SlideJump::OleVerb(0)));
    assert_eq!(SlideJump::from_wire("ole:3"), Some(SlideJump::OleVerb(3)));
    assert_eq!(SlideJump::OleVerb(0).to_wire(), "ole");
    assert_eq!(SlideJump::OleVerb(3).to_wire(), "ole:3");
    for bad_wire in ["macro", "program", "ole:", "ole:-1", "ole:9999"] {
        assert_eq!(SlideJump::from_wire(bad_wire), None, "{bad_wire}");
    }
}
