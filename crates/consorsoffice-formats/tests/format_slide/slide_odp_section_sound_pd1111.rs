//! ODP sections, hidden objects, and transition sound names (PD-1111): our round trip keeps sections and sound
//! names in the `eo:deck-settings` extension of `settings.xml`, keeps hidden objects on `draw:display="none"`
//! (and reads the reference app's namespace rewrite), and warns honestly that other programs may ignore those.

use consorsoffice_formats::{
    odp_unsaved_extras_warnings, ConsorsOfficeError, DeckSection, DeckSettings, ElementFx,
    MediaClip, MediaFormat, OdfCodec, RichSlide, RichSlideDeck, SlideAnimSound, SlideBox,
    SlideElement, SlideGroup, SlideShapeType, SlideTextAlign, ZipArchiveCodec, ZipSecurityPolicy,
    MAX_SECTIONS,
};

fn wav() -> MediaClip {
    let mut buf = Vec::new();
    buf.extend_from_slice(b"RIFF");
    buf.extend_from_slice(&36u32.to_le_bytes());
    buf.extend_from_slice(b"WAVEfmt ");
    buf.extend_from_slice(&16u32.to_le_bytes());
    buf.extend_from_slice(&1u16.to_le_bytes());
    buf.extend_from_slice(&1u16.to_le_bytes());
    buf.extend_from_slice(&8000u32.to_le_bytes());
    buf.extend_from_slice(&16000u32.to_le_bytes());
    buf.extend_from_slice(&2u16.to_le_bytes());
    buf.extend_from_slice(&16u16.to_le_bytes());
    buf.extend_from_slice(b"data");
    buf.extend_from_slice(&4u32.to_le_bytes());
    buf.extend_from_slice(&[0u8; 4]);
    MediaClip::new(buf, MediaFormat::Wav).expect("valid wav")
}

fn text_box(id: &str, text: &str) -> SlideElement {
    SlideElement::TextBox {
        id: id.into(),
        rect: SlideBox {
            x: 40.0,
            y: 40.0,
            w: 300.0,
            h: 80.0,
        },
        text: text.into(),
        font_size_pt: 20.0,
        bold: false,
        italic: false,
        underline: false,
        align: SlideTextAlign::Left,
        color: None,
        fill: None,
        role: None,
    }
}

fn shape(id: &str) -> SlideElement {
    SlideElement::Shape {
        id: id.into(),
        rect: SlideBox {
            x: 60.0,
            y: 200.0,
            w: 200.0,
            h: 90.0,
        },
        shape_type: SlideShapeType::Rect,
        text: "도형".into(),
        fill: Some("2563EB".into()),
        stroke: None,
        stroke_width_pt: 1.0,
        color: None,
        font_size_pt: 16.0,
        bold: false,
        italic: false,
        underline: false,
        align: SlideTextAlign::Center,
    }
}

fn slide(title: &str) -> RichSlide {
    RichSlide {
        title: title.into(),
        ..RichSlide::default()
    }
}

fn section(name: &str, first: usize) -> DeckSection {
    DeckSection {
        name: name.into(),
        first,
    }
}

fn five_slides(settings: DeckSettings) -> RichSlideDeck {
    RichSlideDeck {
        title: "목록".into(),
        slides: (1..=5).map(|n| slide(&format!("슬라이드 {n}"))).collect(),
        settings,
        ..RichSlideDeck::default()
    }
}

fn part(bytes: &[u8], path: &str) -> String {
    ZipArchiveCodec::unpack(bytes, &ZipSecurityPolicy::default())
        .expect("unpack")
        .into_iter()
        .find(|e| e.path == path)
        .map(|e| String::from_utf8(e.data).expect("utf8"))
        .unwrap_or_else(|| panic!("{path} missing"))
}

fn repack(bytes: &[u8], path: &str, edit: impl Fn(&str) -> String) -> Vec<u8> {
    let pairs: Vec<(String, Vec<u8>)> =
        ZipArchiveCodec::unpack(bytes, &ZipSecurityPolicy::default())
            .expect("unpack")
            .into_iter()
            .map(|e| {
                if e.path == path {
                    let text = String::from_utf8(e.data).expect("utf8");
                    (e.path, edit(&text).into_bytes())
                } else {
                    (e.path, e.data)
                }
            })
            .collect();
    ZipArchiveCodec::pack(&pairs).expect("repack")
}

#[test]
fn odp_sections_round_trip_in_loext_and_eo_extensions_pd1111() {
    let d = five_slides(DeckSettings {
        sections: vec![
            section("시작", 0),
            section("본론 <&> \"따옴표\"", 2),
            section("맺음", 4),
        ],
        ..DeckSettings::default()
    });
    assert!(
        odp_unsaved_extras_warnings(&d).is_empty(),
        "saved sections are not a loss"
    );
    let bytes = OdfCodec::pack_odp_rich(&d).expect("pack");
    let content = part(&bytes, "content.xml");
    assert!(content.contains("<loext:section-list>"), "{content}");
    assert!(
        content.contains("<loext:section loext:name=\"시작\" loext:identifier=\"{00000000-0000-4000-8000-000000000001}\">"),
        "{content}"
    );
    assert!(
        content.contains("<loext:section-slide loext:name=\"슬라이드 2\"/>"),
        "{content}"
    );
    let settings = part(&bytes, "settings.xml");
    assert!(settings.contains("eo:deck-settings"), "{settings}");
    assert!(
        settings.contains("config:name=\"EoSections\""),
        "{settings}"
    );
    assert!(
        !settings.contains("본론 <&>"),
        "the section name is escaped: {settings}"
    );
    let read = OdfCodec::unpack_odp_rich(&bytes).expect("unpack");
    assert_eq!(read.settings.sections, d.settings.sections);

    // The reference app drops our `eo:deck-settings` set when it rewrites `settings.xml`, but it keeps
    // `loext:section-list`; the reader takes the sections from that extension when EoSections is absent.
    let no_eo = repack(&bytes, "settings.xml", |xml| {
        let from = xml
            .find("<config:config-item config:name=\"EoSections\"")
            .expect("item");
        let close = from + xml[from..].find("</config:config-item>").expect("close");
        let end = close + "</config:config-item>".len();
        let mut out = xml.to_string();
        out.replace_range(from..end, "");
        out
    });
    let from_loext = OdfCodec::unpack_odp_rich(&no_eo).expect("unpack loext sections");
    assert_eq!(from_loext.settings.sections, d.settings.sections);

    // A second save keeps the sections again.
    let again = OdfCodec::unpack_odp_rich(&OdfCodec::pack_odp_rich(&read).expect("pack again"))
        .expect("unpack again");
    assert_eq!(again.settings.sections, d.settings.sections);
}

#[test]
fn odp_section_reader_drops_bad_lines_and_refuses_past_the_limit_pd1111() {
    let d = five_slides(DeckSettings {
        sections: vec![section("시작", 0)],
        ..DeckSettings::default()
    });
    let bytes = OdfCodec::pack_odp_rich(&d).expect("pack");
    let start = "<config:config-item config:name=\"EoSections\" config:type=\"string\">";
    let patched = repack(&bytes, "settings.xml", |xml| {
        let from = xml.find(start).expect("EoSections entry");
        let body_start = from + start.len();
        let end = body_start
            + xml[body_start..]
                .find("</config:config-item>")
                .expect("end");
        let mut out = xml.to_string();
        out.replace_range(body_start..end, "bad\n2\t둘째\nx\t이름\n999\t먼 곳\n");
        out
    });
    let read = OdfCodec::unpack_odp_rich(&patched).expect("unpack");
    assert_eq!(
        read.settings.sections,
        vec![section("기본 구역", 0), section("둘째", 2)]
    );

    let many: String = (0..=MAX_SECTIONS)
        .map(|i| format!("{}\ts{i}", i % 5))
        .collect::<Vec<_>>()
        .join("\n");
    let over = repack(&bytes, "settings.xml", |xml| {
        let from = xml.find(start).expect("EoSections entry");
        let body_start = from + start.len();
        let end = body_start
            + xml[body_start..]
                .find("</config:config-item>")
                .expect("end");
        let mut out = xml.to_string();
        out.replace_range(body_start..end, &many);
        out
    });
    assert!(matches!(
        OdfCodec::unpack_odp_rich(&over),
        Err(ConsorsOfficeError::ResourceBudgetExceeded(_))
    ));
}

#[test]
fn odp_transition_sound_name_round_trips_and_falls_back_to_part_name_pd1111() {
    let mut first = slide("첫째");
    first.ext.transition_sound = Some(SlideAnimSound {
        name: "딩동".into(),
        audio: Some(wav()),
    });
    let mut second = slide("둘째");
    second.ext.transition_sound = Some(SlideAnimSound {
        name: "종".into(),
        audio: Some(wav()),
    });
    let d = RichSlideDeck {
        title: "소리".into(),
        slides: vec![first, second, slide("셋째")],
        ..RichSlideDeck::default()
    };
    let bytes = OdfCodec::pack_odp_rich(&d).expect("pack");
    let settings = part(&bytes, "settings.xml");
    assert!(
        settings.contains("config:name=\"EoSoundNames\""),
        "{settings}"
    );
    let read = OdfCodec::unpack_odp_rich(&bytes).expect("unpack");
    assert_eq!(
        read.slides[0]
            .ext
            .transition_sound
            .as_ref()
            .map(|s| s.name.as_str()),
        Some("딩동")
    );
    assert_eq!(
        read.slides[1]
            .ext
            .transition_sound
            .as_ref()
            .map(|s| s.name.as_str()),
        Some("종")
    );

    // Without the extension (a file from another program, or one the reference app rewrote) the name is the
    // media part's file stem, as PD-443 recorded.
    let no_ext = repack(&bytes, "settings.xml", |xml| {
        let from = xml
            .find("<config:config-item config:name=\"EoSoundNames\"")
            .expect("item");
        let close = from + xml[from..].find("</config:config-item>").expect("close");
        let end = close + "</config:config-item>".len();
        let mut out = xml.to_string();
        out.replace_range(from..end, "");
        out
    });
    let fallback = OdfCodec::unpack_odp_rich(&no_ext).expect("unpack");
    assert_eq!(
        fallback.slides[0]
            .ext
            .transition_sound
            .as_ref()
            .map(|s| s.name.as_str()),
        Some("media1")
    );
    assert_eq!(
        fallback.slides[1]
            .ext
            .transition_sound
            .as_ref()
            .map(|s| s.name.as_str()),
        Some("media2")
    );
}

#[test]
fn odp_sound_name_reader_ignores_hostile_or_stale_names_pd1111() {
    let mut first = slide("첫째");
    first.ext.transition_sound = Some(SlideAnimSound {
        name: "ding".into(),
        audio: Some(wav()),
    });
    let d = RichSlideDeck {
        title: "소리".into(),
        slides: vec![first],
        ..RichSlideDeck::default()
    };
    let bytes = OdfCodec::pack_odp_rich(&d).expect("pack");
    for (value, want) in [
        ("0\t&lt;b&gt;", "media1"),
        ("0\t", "media1"),
        ("9\tstale", "media1"),
        ("no-tab", "media1"),
        ("0\ta/b", "media1"),
        ("0\t괜찮은 이름", "괜찮은 이름"),
    ] {
        let start = "<config:config-item config:name=\"EoSoundNames\" config:type=\"string\">";
        let patched = repack(&bytes, "settings.xml", |xml| {
            let from = xml.find(start).expect("item");
            let body_start = from + start.len();
            let end = body_start
                + xml[body_start..]
                    .find("</config:config-item>")
                    .expect("end");
            let mut out = xml.to_string();
            out.replace_range(body_start..end, value);
            out
        });
        let read = OdfCodec::unpack_odp_rich(&patched).expect("unpack");
        assert_eq!(
            read.slides[0]
                .ext
                .transition_sound
                .as_ref()
                .map(|s| s.name.as_str()),
            Some(want),
            "{value}"
        );
    }
}

#[test]
fn odp_hidden_objects_keep_draw_display_read_namespace_rewrite_and_warn_pd1111() {
    let mut s = slide("숨김");
    s.elements = vec![text_box("t1", "보임"), shape("s1")];
    s.ext.fx = vec![{
        let mut fx = ElementFx::new("s1");
        fx.hidden = true;
        fx
    }];
    let d = RichSlideDeck {
        title: "숨김".into(),
        slides: vec![s],
        ..RichSlideDeck::default()
    };
    let bytes = OdfCodec::pack_odp_rich(&d).expect("pack");
    let xml = part(&bytes, "content.xml");
    assert!(xml.contains("draw:display=\"none\""), "{xml}");
    let read = OdfCodec::unpack_odp_rich(&bytes).expect("unpack");
    assert!(read.slides[0].ext.fx_of("s1").expect("fx").hidden);
    assert!(!read.slides[0].ext.fx_of("t1").is_some_and(|fx| fx.hidden));

    // The reference app reads our `draw:display="none"` as hidden and rewrites it under its own extension
    // namespace on save; the reader follows any namespace's `display="none"` on an object.
    let rewritten = repack(&bytes, "content.xml", |x| {
        x.replace("draw:display=\"none\"", "loext:display=\"none\"")
    });
    let back = OdfCodec::unpack_odp_rich(&rewritten).expect("unpack rewritten");
    assert!(back.slides[0].ext.fx_of("s1").expect("fx").hidden);

    let warnings = odp_unsaved_extras_warnings(&d);
    assert_eq!(warnings.len(), 1, "{warnings:?}");
    assert!(warnings[0].contains("숨긴 개체 1개"), "{warnings:?}");
    assert!(warnings[0].contains("draw:display"), "{warnings:?}");
    assert!(warnings[0].contains("다른 프로그램"), "{warnings:?}");

    let visible = five_slides(DeckSettings::default());
    assert!(odp_unsaved_extras_warnings(&visible).is_empty());
}

#[test]
fn odp_hidden_groups_also_warn_and_round_trip_pd1111() {
    let mut s = slide("그룹");
    s.elements = vec![text_box("a", "하나"), text_box("b", "둘")];
    s.ext.groups = vec![SlideGroup {
        id: "g1".into(),
        members: vec!["a".into(), "b".into()],
        name: Some("숨긴 그룹".into()),
        hidden: true,
    }];
    let d = RichSlideDeck {
        title: "그룹".into(),
        slides: vec![s],
        ..RichSlideDeck::default()
    };
    let bytes = OdfCodec::pack_odp_rich(&d).expect("pack");
    let xml = part(&bytes, "content.xml");
    assert!(
        xml.contains("<draw:g draw:name=\"숨긴 그룹\" draw:display=\"none\">"),
        "{xml}"
    );
    let read = OdfCodec::unpack_odp_rich(&bytes).expect("unpack");
    assert_eq!(read.slides[0].ext.groups.len(), 1);
    assert_eq!(read.slides[0].ext.groups[0].id, "숨긴 그룹");
    assert_eq!(read.slides[0].ext.groups[0].members, vec!["a", "b"]);
    assert!(read.slides[0].ext.groups[0].hidden);
    let warnings = odp_unsaved_extras_warnings(&d);
    assert!(warnings[0].contains("숨긴 개체 1개"), "{warnings:?}");
}
