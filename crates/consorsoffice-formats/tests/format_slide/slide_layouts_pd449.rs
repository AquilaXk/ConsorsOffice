//! PD-449: the layouts `비교`, `제목만`, `캡션 있는 콘텐츠` and `캡션 있는 그림` are saved in PPTX (their own layout part
//! of the standard type) and in ODP, and read back as the same layout. A layout type a file names that the editor does not
//! offer, or an ODP layout name that is hostile, falls back to `제목 및 내용` instead of failing.

use consorsoffice_formats::{
    OdfCodec, OoxmlCodec, RichSlide, RichSlideDeck, SlideMasterLayout, ZipArchiveCodec,
    ZipSecurityPolicy,
};

const NEW_LAYOUTS: [(SlideMasterLayout, &str, &str, &str); 4] = [
    (
        SlideMasterLayout::Comparison,
        "comparison",
        "twoTxTwoObj",
        "비교",
    ),
    (
        SlideMasterLayout::TitleOnly,
        "titleOnly",
        "titleOnly",
        "제목만",
    ),
    (
        SlideMasterLayout::ContentWithCaption,
        "contentWithCaption",
        "objTx",
        "캡션 있는 콘텐츠",
    ),
    (
        SlideMasterLayout::PictureWithCaption,
        "pictureWithCaption",
        "picTx",
        "캡션 있는 그림",
    ),
];

fn deck_of(layout: SlideMasterLayout) -> RichSlideDeck {
    RichSlideDeck {
        title: "배치".into(),
        slides: vec![RichSlide {
            title: "제목 글".into(),
            bullets: vec!["첫째".into(), "둘째".into(), "셋째".into()],
            layout,
            ..RichSlide::default()
        }],
        ..RichSlideDeck::default()
    }
}

fn part(packed: &[u8], path: &str) -> String {
    ZipArchiveCodec::unpack(packed, &ZipSecurityPolicy::default())
        .expect("unpack")
        .into_iter()
        .find(|e| e.path == path)
        .map(|e| String::from_utf8_lossy(&e.data).into_owned())
        .unwrap_or_else(|| panic!("missing part {path}"))
}

#[test]
fn names_and_types_of_the_new_layouts_parse_back() {
    for (layout, name, ooxml, korean) in NEW_LAYOUTS {
        assert_eq!(layout.as_str(), name);
        assert_eq!(layout.ooxml_type(), ooxml);
        assert_eq!(layout.ooxml_name(), korean);
        assert_eq!(SlideMasterLayout::parse(name), Some(layout));
        assert_eq!(SlideMasterLayout::parse(ooxml), Some(layout));
        assert_eq!(SlideMasterLayout::from_ooxml_type(ooxml), layout);
    }
    let mut indexes: Vec<usize> = SlideMasterLayout::ALL
        .iter()
        .map(|l| l.layout_index())
        .collect();
    indexes.sort_unstable();
    assert_eq!(
        indexes,
        (1..=SlideMasterLayout::ALL.len()).collect::<Vec<_>>()
    );
    assert_eq!(SlideMasterLayout::THEME_REL_INDEX, 10);
}

#[test]
fn pptx_saves_each_new_layout_as_its_own_part_and_reads_it_back() {
    for (layout, _, ooxml, korean) in NEW_LAYOUTS {
        let packed = OoxmlCodec::pack_pptx_rich(&deck_of(layout), false).expect("pack");
        let layout_xml = part(
            &packed,
            &format!("ppt/slideLayouts/slideLayout{}.xml", layout.layout_index()),
        );
        assert!(
            layout_xml.contains(&format!("type=\"{ooxml}\"")),
            "{layout_xml}"
        );
        assert!(
            layout_xml.contains(&format!("<p:cSld name=\"{korean}\">")),
            "{layout_xml}"
        );
        let rels = part(&packed, "ppt/slides/_rels/slide1.xml.rels");
        assert!(
            rels.contains(&format!("slideLayout{}.xml", layout.layout_index())),
            "{rels}"
        );
        let master_rels = part(&packed, "ppt/slideMasters/_rels/slideMaster1.xml.rels");
        assert!(master_rels.contains("Id=\"rId10\""), "{master_rels}");
        assert!(master_rels.contains("theme1.xml"), "{master_rels}");
        let back = OoxmlCodec::unpack_pptx_rich(&packed).expect("unpack");
        assert_eq!(back.slides[0].layout, layout, "{korean}");
        assert_eq!(back.slides[0].title, "제목 글");
        assert_eq!(
            back.slides[0].bullets,
            vec!["첫째", "둘째", "셋째"],
            "{korean}"
        );
    }
}

#[test]
fn comparison_splits_the_bullets_over_its_two_content_areas() {
    let packed =
        OoxmlCodec::pack_pptx_rich(&deck_of(SlideMasterLayout::Comparison), false).expect("pack");
    let slide = part(&packed, "ppt/slides/slide1.xml");
    let (left, right) = (
        slide.find("<p:ph idx=\"2\"/>").expect("left"),
        slide.find("<p:ph idx=\"4\"/>").expect("right"),
    );
    assert!(
        slide.find("둘째").unwrap() < right && left < slide.find("둘째").unwrap(),
        "{slide}"
    );
    assert!(right < slide.find("셋째").unwrap(), "{slide}");
}

#[test]
fn title_only_slide_without_bullets_writes_no_body_placeholder() {
    let mut deck = deck_of(SlideMasterLayout::TitleOnly);
    deck.slides[0].bullets.clear();
    let packed = OoxmlCodec::pack_pptx_rich(&deck, false).expect("pack");
    let slide = part(&packed, "ppt/slides/slide1.xml");
    assert!(slide.contains("<p:ph type=\"title\"/>"), "{slide}");
    assert!(!slide.contains("<p:ph idx=\"1\"/>"), "{slide}");
}

#[test]
fn odp_keeps_each_new_layout() {
    for (layout, _, _, korean) in NEW_LAYOUTS {
        let packed = OdfCodec::pack_odp_rich(&deck_of(layout)).expect("pack odp");
        let back = OdfCodec::unpack_odp_rich(&packed).expect("unpack odp");
        assert_eq!(back.slides[0].layout, layout, "{korean}");
        assert_eq!(
            back.slides[0].bullets,
            vec!["첫째", "둘째", "셋째"],
            "{korean}"
        );
    }
}

#[test]
fn layout_types_the_editor_does_not_offer_are_title_and_content() {
    for hostile in [
        "",
        "vertTx",
        "objOnly",
        "TWOTXTWOOBJ",
        "titleOnly ; drop",
        &"x".repeat(100_000),
    ] {
        assert_eq!(
            SlideMasterLayout::from_ooxml_type(hostile),
            SlideMasterLayout::TitleAndContent,
            "{hostile:.20}"
        );
    }
    assert_eq!(SlideMasterLayout::parse("pictureWithCaption2"), None);
    assert_eq!(
        SlideMasterLayout::from_ooxml_type("ctrTitle"),
        SlideMasterLayout::TitleSlide
    );
}

#[test]
fn odp_title_only_names_map_to_title_only_and_hostile_names_fall_back() {
    let packed = OdfCodec::pack_odp_rich(&deck_of(SlideMasterLayout::TitleOnly)).expect("pack");
    let base: Vec<(String, Vec<u8>)> =
        ZipArchiveCodec::unpack(&packed, &ZipSecurityPolicy::default())
            .expect("unpack")
            .into_iter()
            .map(|e| (e.path, e.data))
            .collect();
    for (label, expected) in [
        ("Title Only", SlideMasterLayout::TitleOnly),
        ("titleonly", SlideMasterLayout::TitleOnly),
        ("eo-titleOnly", SlideMasterLayout::TitleOnly),
        ("Title Slide", SlideMasterLayout::TitleSlide),
        ("Title, Content", SlideMasterLayout::TitleAndContent),
        ("TWO CONTENT", SlideMasterLayout::TwoColumn),
        ("Blank", SlideMasterLayout::Blank),
        ("titleOnly ; drop", SlideMasterLayout::TitleAndContent),
        ("", SlideMasterLayout::TitleAndContent),
    ] {
        let entries: Vec<(String, Vec<u8>)> = base
            .iter()
            .map(|(path, data)| {
                if path == "content.xml" {
                    let xml = String::from_utf8(data.clone()).expect("utf8");
                    let edited = xml.replace(
                        "presentation:presentation-page-layout-name=\"eo_titleOnly\"",
                        &format!("presentation:presentation-page-layout-name=\"{label}\""),
                    );
                    assert_ne!(edited, xml, "the layout name was rewritten");
                    (path.clone(), edited.into_bytes())
                } else {
                    (path.clone(), data.clone())
                }
            })
            .collect();
        let bytes = ZipArchiveCodec::pack_compressed(&entries).expect("repack");
        let back = OdfCodec::unpack_odp_rich(&bytes).expect("unpack edited");
        assert_eq!(back.slides[0].layout, expected, "layout name {label:?}");
    }
}
