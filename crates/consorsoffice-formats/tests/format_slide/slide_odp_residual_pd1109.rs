//! PD-1109: ODP residual bundle. Motion paths (`anim:animateMotion`/`svg:path`), triggers
//! (`presentation:node-type="interactive-sequence"`), WordArt outline/shadow/reflection/glow
//! (reference `loext:glow-text-*`/`drawooo:fontwork-*` attrs plus `eo:` extensions) and equations
//! (`eo:omml` plus fallback picture) survive an ODP round trip, hostile values fail closed, and the
//! remaining loss warnings only name what ODP still cannot carry (sections, text fill/extrusion).

use consorsoffice_formats::{
    deflate_zlib, AnimClass, AnimDir, AnimEffect, AnimStart, DeckSection, ElementFx, IeeeCrc32,
    OdfCodec, OoxmlCodec, RichImage, RichSlide, RichSlideDeck, SlideAnim, SlideBox, SlideElement,
    SlideElementFill, SlideExt, SlideMath, SlideOutline, SlideShadow, SlideShapeType,
    SlideTextAlign, TextEffects, TextGlow, TextReflection, TextWarp, ZipArchiveCodec,
    ZipSecurityPolicy,
};

const FRACTION: &str = "<m:oMath><m:f><m:num><m:r><m:t>a</m:t></m:r></m:num><m:den><m:r><m:t>b</m:t></m:r></m:den></m:f></m:oMath>";

fn png_chunk(kind: &[u8; 4], data: &[u8]) -> Vec<u8> {
    let mut out = (data.len() as u32).to_be_bytes().to_vec();
    out.extend_from_slice(kind);
    out.extend_from_slice(data);
    let crc = IeeeCrc32::update(IeeeCrc32::checksum(kind), data);
    out.extend_from_slice(&crc.to_be_bytes());
    out
}

fn png() -> Vec<u8> {
    let raw: Vec<u8> = (0..2)
        .flat_map(|_| [0u8, 37, 99, 235, 255, 37, 99, 235, 255])
        .collect();
    let mut ihdr = Vec::new();
    ihdr.extend_from_slice(&2u32.to_be_bytes());
    ihdr.extend_from_slice(&2u32.to_be_bytes());
    ihdr.extend_from_slice(&[8, 6, 0, 0, 0]);
    let mut bytes = vec![0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A];
    bytes.extend_from_slice(&png_chunk(b"IHDR", &ihdr));
    bytes.extend_from_slice(&png_chunk(b"IDAT", &deflate_zlib(&raw)));
    bytes.extend_from_slice(&png_chunk(b"IEND", &[]));
    bytes
}

fn textbox(id: &str, text: &str) -> SlideElement {
    SlideElement::TextBox {
        id: id.into(),
        rect: SlideBox {
            x: 40.0,
            y: 60.0,
            w: 300.0,
            h: 80.0,
        },
        text: text.into(),
        font_size_pt: 28.0,
        bold: false,
        italic: false,
        underline: false,
        align: SlideTextAlign::Left,
        color: Some("1F2937".into()),
        fill: None,
        role: None,
    }
}

fn shape(id: &str) -> SlideElement {
    SlideElement::Shape {
        id: id.into(),
        rect: SlideBox {
            x: 400.0,
            y: 60.0,
            w: 300.0,
            h: 120.0,
        },
        shape_type: SlideShapeType::RoundRect,
        text: "WordArt".into(),
        fill: Some("EEF2FF".into()),
        stroke: Some("2563EB".into()),
        stroke_width_pt: 1.5,
        color: Some("111111".into()),
        font_size_pt: 20.0,
        bold: false,
        italic: false,
        underline: false,
        align: SlideTextAlign::Center,
    }
}

fn anim(target: &str, class: AnimClass, effect: AnimEffect) -> SlideAnim {
    SlideAnim {
        target: target.into(),
        class,
        effect,
        start: AnimStart::OnClick,
        duration_ms: 1500,
        delay_ms: 0,
        direction: AnimDir::default(),
        option: 0,
        path: None,
        color: None,
        trigger: None,
        sound: None,
    }
}

fn deck_of(elements: Vec<SlideElement>, ext: SlideExt) -> RichSlideDeck {
    RichSlideDeck {
        title: "PD-1109".into(),
        slides: vec![RichSlide {
            elements,
            ext,
            ..RichSlide::default()
        }],
        ..RichSlideDeck::default()
    }
}

fn fx_of(id: &str, edit: impl FnOnce(&mut ElementFx)) -> SlideExt {
    let mut fx = ElementFx::new(id);
    edit(&mut fx);
    SlideExt {
        fx: vec![fx],
        ..SlideExt::default()
    }
}

fn zip_part(bytes: &[u8], path: &str) -> Option<String> {
    ZipArchiveCodec::unpack(bytes, &ZipSecurityPolicy::default())
        .expect("unpack")
        .into_iter()
        .find(|e| e.path == path)
        .map(|e| String::from_utf8(e.data).expect("utf8"))
}

fn repack_mut(bytes: &[u8], path: &str, f: impl Fn(&str) -> String) -> Vec<u8> {
    let entries: Vec<(String, Vec<u8>)> =
        ZipArchiveCodec::unpack(bytes, &ZipSecurityPolicy::default())
            .expect("unpack")
            .into_iter()
            .map(|e| {
                if e.path == path {
                    let s = String::from_utf8(e.data).expect("utf8");
                    (e.path, f(&s).into_bytes())
                } else {
                    (e.path, e.data)
                }
            })
            .collect();
    ZipArchiveCodec::pack_compressed(&entries).expect("repack")
}

fn xml_escape(s: &str) -> String {
    s.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
}

#[test]
fn odp_round_trips_motion_paths_and_triggers() {
    let mut path = anim("t1", AnimClass::Path, AnimEffect::MotionPath);
    path.path = Some("M 0 0 L 0.25 0.1 C 0.3 0.1 0.35 0.2 0.4 0.3 Z E".into());
    path.start = AnimStart::WithPrevious;
    path.duration_ms = 1250;
    path.delay_ms = 100;
    let mut triggered = anim("t2", AnimClass::Entrance, AnimEffect::Fade);
    triggered.trigger = Some("t1".into());
    triggered.duration_ms = 750;
    triggered.delay_ms = 50;
    let mut triggered_path = anim("t3", AnimClass::Path, AnimEffect::MotionPath);
    triggered_path.path = Some("M 0 0 L 0.1 -0.2 E".into());
    triggered_path.trigger = Some("t1".into());
    triggered_path.start = AnimStart::AfterPrevious;
    let ext = SlideExt {
        anims: vec![path.clone(), triggered.clone(), triggered_path.clone()],
        ..SlideExt::default()
    };
    let deck = deck_of(
        vec![
            textbox("t1", "경로"),
            textbox("t2", "트리거"),
            textbox("t3", "트리거 경로"),
        ],
        ext,
    );
    deck.validate().expect("valid");
    assert!(consorsoffice_formats::odp_unsaved_extras_warnings(&deck).is_empty());
    let odp = OdfCodec::pack_odp_rich(&deck).expect("pack odp");
    let xml = zip_part(&odp, "content.xml").expect("content.xml");
    assert!(xml.contains("<anim:animateMotion"), "{xml}");
    assert!(
        xml.contains("svg:path=\"M 0 0 L 0.25 0.1 C 0.3 0.1 0.35 0.2 0.4 0.3 Z\""),
        "{xml}"
    );
    assert!(
        xml.contains("presentation:preset-class=\"motion-path\""),
        "{xml}"
    );
    assert!(
        xml.contains("presentation:node-type=\"interactive-sequence\""),
        "{xml}"
    );
    assert!(xml.contains(".click+0s"), "{xml}");
    let back = OdfCodec::unpack_odp_rich(&odp).expect("unpack odp");
    let anims = &back.slides[0].ext.anims;
    assert_eq!(anims.len(), 3, "{anims:?}");
    assert_eq!(
        anims
            .iter()
            .find(|a| a.target == "t1" && a.effect == AnimEffect::MotionPath)
            .and_then(|a| a.path.clone()),
        path.path
    );
    let got_path = anims.iter().find(|a| a.target == "t1").unwrap();
    assert_eq!(got_path.class, AnimClass::Path);
    assert_eq!(got_path.start, AnimStart::WithPrevious);
    assert_eq!(got_path.duration_ms, 1250);
    assert_eq!(got_path.delay_ms, 100);
    let got_trigger = anims.iter().find(|a| a.target == "t2").unwrap();
    assert_eq!(got_trigger.effect, AnimEffect::Fade);
    assert_eq!(got_trigger.trigger.as_deref(), Some("t1"));
    assert_eq!(got_trigger.duration_ms, 750);
    assert_eq!(got_trigger.delay_ms, 50);
    let got_tpath = anims.iter().find(|a| a.target == "t3").unwrap();
    assert_eq!(got_tpath.path, triggered_path.path);
    assert_eq!(got_tpath.trigger.as_deref(), Some("t1"));
    assert_eq!(got_tpath.start, AnimStart::AfterPrevious);

    // Cross-format ODP -> PPTX -> ODP keeps the same path and trigger.
    let pptx = OoxmlCodec::pack_pptx_rich(&back, false).expect("pack pptx");
    let via_pptx = OoxmlCodec::unpack_pptx_rich(&pptx).expect("unpack pptx");
    let again =
        OdfCodec::unpack_odp_rich(&OdfCodec::pack_odp_rich(&via_pptx).expect("pack odp again"))
            .expect("unpack again");
    assert!(again.slides[0]
        .ext
        .anims
        .iter()
        .any(|a| a.path == path.path && a.trigger.is_none()));
    assert!(again.slides[0]
        .ext
        .anims
        .iter()
        .any(|a| a.trigger.as_deref() == Some("t1")));

    // Hostile paths (not canonical, missing, too long) and missing trigger ids are dropped fail-closed.
    let evil_path = repack_mut(&odp, "content.xml", |x| {
        x.replace(
            "svg:path=\"M 0 0 L 0.25 0.1 C 0.3 0.1 0.35 0.2 0.4 0.3 Z\"",
            "svg:path=\"M 0 0 L nan 0\"",
        )
    });
    let safe = OdfCodec::unpack_odp_rich(&evil_path).expect("opens");
    assert!(safe.slides[0]
        .ext
        .anims
        .iter()
        .all(|a| a.target != "t1" || a.effect != AnimEffect::MotionPath));
    let evil_missing = repack_mut(&odp, "content.xml", |x| {
        x.replace(" svg:path=\"M 0 0 L 0.1 -0.2\"", "")
    });
    let safe = OdfCodec::unpack_odp_rich(&evil_missing).expect("opens");
    assert!(safe.slides[0].ext.anims.iter().all(|a| a.target != "t3"));
    let evil_trigger = repack_mut(&odp, "content.xml", |x| {
        x.replace(
            "smil:begin=\"id1.click+0s\"",
            "smil:begin=\"missing.click+0s\"",
        )
    });
    let safe = OdfCodec::unpack_odp_rich(&evil_trigger).expect("opens");
    assert!(safe.slides[0].ext.anims.iter().all(|a| a.trigger.is_none()));

    let long = format!("M 0 0 {}E", "L 0.1 0.1 ".repeat(255));
    let mut max_path = anim("t1", AnimClass::Path, AnimEffect::MotionPath);
    max_path.path = Some(long.clone());
    let deck = deck_of(
        vec![textbox("t1", "최대")],
        SlideExt {
            anims: vec![max_path],
            ..SlideExt::default()
        },
    );
    deck.validate().expect("256 commands");
    let back =
        OdfCodec::unpack_odp_rich(&OdfCodec::pack_odp_rich(&deck).expect("pack")).expect("unpack");
    assert_eq!(
        back.slides[0].ext.anims[0].path.as_deref(),
        Some(long.as_str())
    );
}

#[test]
fn odp_round_trips_equations_and_drops_hostile_omml_or_fallbacks() {
    let fallback = RichImage::new(png(), "").unwrap();
    for math in [
        SlideMath::checked(FRACTION, None).expect("checked"),
        SlideMath::checked(FRACTION, Some(fallback.clone())).expect("checked fallback"),
    ] {
        let deck = deck_of(
            vec![textbox("q1", &math.text)],
            fx_of("q1", |f| f.math = Some(math.clone())),
        );
        deck.validate().unwrap();
        assert!(consorsoffice_formats::odp_unsaved_extras_warnings(&deck).is_empty());
        let odp = OdfCodec::pack_odp_rich(&deck).expect("pack odp");
        let xml = zip_part(&odp, "content.xml").expect("content.xml");
        assert!(xml.contains("eo:omml=\""), "{xml}");
        assert_eq!(xml.contains("eo:omml-fallback=\""), math.fallback.is_some());
        let back = OdfCodec::unpack_odp_rich(&odp).expect("unpack odp");
        let got = back.slides[0]
            .ext
            .fx_of("q1")
            .and_then(|f| f.math.as_ref())
            .expect("equation kept");
        assert_eq!(got.omml, math.omml);
        assert_eq!(got.text, "ab");
        assert_eq!(
            got.fallback.as_ref().map(|i| i.bytes().to_vec()),
            math.fallback.as_ref().map(|i| i.bytes().to_vec())
        );
    }

    let math = SlideMath::checked(FRACTION, Some(fallback)).unwrap();
    let deck = deck_of(
        vec![textbox("q1", "ab")],
        fx_of("q1", |f| f.math = Some(math)),
    );
    let odp = OdfCodec::pack_odp_rich(&deck).expect("pack odp");
    let escaped = xml_escape(FRACTION);
    let hostile = repack_mut(&odp, "content.xml", |x| {
        x.replace(
            &format!("eo:omml=\"{escaped}\""),
            "eo:omml=\"&lt;x:evil/&gt;\"",
        )
    });
    let safe = OdfCodec::unpack_odp_rich(&hostile).expect("opens");
    assert!(safe.slides[0]
        .ext
        .fx_of("q1")
        .and_then(|f| f.math.as_ref())
        .is_none());
    assert_eq!(safe.slides[0].elements.len(), 1);
    let missing = repack_mut(&odp, "content.xml", |x| {
        x.replace(
            "eo:omml-fallback=\"Pictures/image1.png\"",
            "eo:omml-fallback=\"Pictures/nope.png\"",
        )
    });
    let safe = OdfCodec::unpack_odp_rich(&missing).expect("opens");
    let got = safe.slides[0]
        .ext
        .fx_of("q1")
        .and_then(|f| f.math.as_ref())
        .expect("math kept");
    assert!(got.fallback.is_none());
    let unsafe_path = repack_mut(&odp, "content.xml", |x| {
        x.replace(
            "eo:omml-fallback=\"Pictures/image1.png\"",
            "eo:omml-fallback=\"../evil.png\"",
        )
    });
    let safe = OdfCodec::unpack_odp_rich(&unsafe_path).expect("opens");
    assert!(safe.slides[0]
        .ext
        .fx_of("q1")
        .and_then(|f| f.math.as_ref())
        .is_some_and(|m| m.fallback.is_none()));

    // Cross-format ODP -> PPTX -> ODP keeps OMML and fallback.
    let via_pptx = OoxmlCodec::unpack_pptx_rich(
        &OoxmlCodec::pack_pptx_rich(&OdfCodec::unpack_odp_rich(&odp).unwrap(), false).unwrap(),
    )
    .unwrap();
    let again = OdfCodec::unpack_odp_rich(&OdfCodec::pack_odp_rich(&via_pptx).unwrap()).unwrap();
    assert!(again.slides[0]
        .ext
        .fx_of("q1")
        .and_then(|f| f.math.as_ref())
        .and_then(|m| m.fallback.as_ref())
        .is_some());
}

#[test]
fn odp_round_trips_wordart_effects_and_keeps_shape_fx_apart() {
    let effects = TextEffects {
        warp: TextWarp::checked("textArchUp", &[("adj".into(), 10_800_000)]),
        outline: Some(SlideOutline {
            color: "C00000".into(),
            width_pt: 1.5,
        }),
        shadow: Some(SlideShadow {
            color: "000000".into(),
            alpha_pct: 40,
            blur_pt: 4.0,
            dist_pt: 3.0,
            angle_deg: 45.0,
        }),
        reflection: Some(TextReflection {
            alpha_pct: 50,
            size_pct: 55,
            dist_pt: 2.0,
        }),
        glow: Some(TextGlow {
            color: "FFC000".into(),
            radius_pt: 10.0,
            alpha_pct: 60,
        }),
        ..TextEffects::default()
    };
    let ext = SlideExt {
        fx: vec![
            {
                let mut f = ElementFx::new("w1");
                f.outline = Some(SlideOutline {
                    color: "0000FF".into(),
                    width_pt: 2.0,
                });
                f.text_fx = Some(effects.clone());
                f
            },
            {
                let mut f = ElementFx::new("s1");
                f.text_fx = Some(effects.clone());
                f
            },
        ],
        ..SlideExt::default()
    };
    let deck = deck_of(vec![textbox("w1", "WordArt"), shape("s1")], ext);
    deck.validate().expect("valid");
    assert!(consorsoffice_formats::odp_unsaved_extras_warnings(&deck).is_empty());
    let odp = OdfCodec::pack_odp_rich(&deck).expect("pack odp");
    let xml = zip_part(&odp, "content.xml").expect("content.xml");
    for needle in [
        "drawooo:fontwork-outline=\"true\"",
        "eo:text-outline-color=\"#C00000\"",
        "eo:text-outline-width=\"1.500pt\"",
        "drawooo:fontwork-shadow-color=\"#000000\"",
        "drawooo:fontwork-shadow-transparence=\"60%\"",
        "eo:text-shadow-blur=\"4.000pt\"",
        "eo:text-reflection-opacity=\"50%\"",
        "eo:text-reflection-size=\"55%\"",
        "eo:text-reflection-distance=\"2.000pt\"",
        "loext:glow-text-radius=\"10.000pt\"",
        "loext:glow-text-color=\"#FFC000\"",
        "loext:glow-text-transparency=\"40%\"",
    ] {
        assert!(xml.contains(needle), "missing {needle}: {xml}");
    }
    let back = OdfCodec::unpack_odp_rich(&odp).expect("unpack odp");
    for id in ["w1", "s1"] {
        let fx = back.slides[0].ext.fx_of(id).expect(id);
        assert_eq!(fx.text_fx.as_ref(), Some(&effects), "{id}");
    }
    let wfx = back.slides[0].ext.fx_of("w1").unwrap();
    assert_eq!(
        wfx.outline.as_ref().map(|o| o.color.as_str()),
        Some("0000FF")
    );

    // Cross-format ODP -> PPTX -> ODP keeps the text effects (and the PPTX reader keeps the shape outline apart).
    let via_pptx =
        OoxmlCodec::unpack_pptx_rich(&OoxmlCodec::pack_pptx_rich(&back, false).unwrap()).unwrap();
    let again = OdfCodec::unpack_odp_rich(&OdfCodec::pack_odp_rich(&via_pptx).unwrap()).unwrap();
    assert_eq!(
        again.slides[0]
            .ext
            .fx_of("w1")
            .and_then(|f| f.text_fx.as_ref()),
        Some(&effects)
    );

    // Reference-suite shape: `drawooo:fontwork-outline` alone (no eo width/color) reads with a bounded default,
    // and a shadow color without the boolean still identifies the shadow.
    let lo_style = repack_mut(&odp, "content.xml", |x| {
        x.replace(
            " drawooo:fontwork-outline=\"true\" eo:text-outline-color=\"#C00000\" eo:text-outline-width=\"1.500pt\"",
            " drawooo:fontwork-outline=\"true\"",
        )
    });
    let safe = OdfCodec::unpack_odp_rich(&lo_style).expect("opens");
    let sfx = safe.slides[0].ext.fx_of("s1").unwrap();
    let outline = sfx
        .text_fx
        .as_ref()
        .and_then(|t| t.outline.as_ref())
        .unwrap();
    assert_eq!(outline.color, "000000");
    assert_eq!(outline.width_pt, 1.0);
    assert!(sfx
        .text_fx
        .as_ref()
        .and_then(|t| t.shadow.as_ref())
        .is_some());

    // Hostile values are clamped or ignored so the file opens and validates.
    let hostile = repack_mut(&odp, "content.xml", |x| {
        x.replace(
            "loext:glow-text-radius=\"10.000pt\"",
            "loext:glow-text-radius=\"99999pt\"",
        )
        .replace(
            "eo:text-reflection-opacity=\"50%\"",
            "eo:text-reflection-opacity=\"250%\"",
        )
        .replace(
            "eo:text-outline-color=\"#C00000\"",
            "eo:text-outline-color=\"#zzzzzz\"",
        )
        .replace(
            "drawooo:fontwork-shadow-offset-x=\"2.121pt\"",
            "drawooo:fontwork-shadow-offset-x=\"1e308pt\"",
        )
    });
    let safe = OdfCodec::unpack_odp_rich(&hostile).expect("opens");
    safe.validate().expect("clamped model validates");
    let fx = safe.slides[0].ext.fx_of("s1").unwrap();
    let te = fx.text_fx.as_ref().unwrap();
    assert_eq!(te.glow.as_ref().unwrap().radius_pt, 150.0);
    assert_eq!(te.reflection.as_ref().unwrap().alpha_pct, 100);
    assert_eq!(te.outline.as_ref().unwrap().color, "000000");
    assert!(te.shadow.as_ref().unwrap().dist_pt <= 100.0);
}

#[test]
fn odp_warnings_report_only_sections_and_wordart_fill_or_extrusion() {
    let mut deck = deck_of(
        vec![textbox("w1", "입체"), textbox("w2", "채우기")],
        SlideExt {
            fx: vec![
                {
                    let mut f = ElementFx::new("w1");
                    f.text_fx = Some(TextEffects {
                        extrusion_pt: Some(4.0),
                        ..TextEffects::default()
                    });
                    f
                },
                {
                    let mut f = ElementFx::new("w2");
                    f.text_fx = Some(TextEffects {
                        fill: Some(SlideElementFill::Gradient {
                            from: "FF0000".into(),
                            to: "0000FF".into(),
                            angle_deg: 0,
                        }),
                        ..TextEffects::default()
                    });
                    f
                },
            ],
            ..SlideExt::default()
        },
    );
    deck.settings.sections = vec![DeckSection {
        name: "구역".into(),
        first: 0,
    }];
    // After PD-1111 saves sections in ODP, only WordArt fill/extrusion warns here.
    let warnings = consorsoffice_formats::odp_unsaved_extras_warnings(&deck);
    assert_eq!(warnings.len(), 1, "{warnings:?}");
    assert!(
        warnings.iter().all(|w| !w.contains("구역")),
        "{warnings:?}"
    );
    assert!(
        warnings.iter().any(|w| w.contains("워드아트")),
        "{warnings:?}"
    );
    // The full path/trigger/text-effect/equation deck warns for none of those.
    assert!(consorsoffice_formats::odp_unsaved_extras_warnings(&deck_of(
        vec![textbox("t1", "가")],
        SlideExt::default()
    ))
    .is_empty());
}
