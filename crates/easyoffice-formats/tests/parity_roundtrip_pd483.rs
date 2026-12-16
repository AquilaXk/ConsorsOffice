//! Cross-format round-trip and Fail-Closed tests for PD-483 parity upgrades:
//! - Sheet: cell `indent` (0..=15) & vertical text rotation (`255`) across XLSX & ODS
//! - Doc: image `flip_h`/`flip_v` + arbitrary rotation degrees across DOCX
//! - Slide: `도형` animation inward (`AnimDir::In`) & outward (`AnimDir::Out`) across PPTX & ODP

use consorsoffice_formats::{
    normalize_text_rotation, read_sheet_styling, AnimClass, AnimDir, AnimEffect, AnimStart,
    CellStyle, ConsorsOfficeError, DecodedContent, DocumentFormat, IeeeCrc32, OdfCodec,
    OdsUnpacked, OoxmlCodec, RichBlock, RichDocument, RichImage, RichImageLayout, RichSlide,
    RichSlideDeck, SheetStyling, SlideAnim, SlideBox, SlideElement, SlideExt, SlideTextAlign,
    UniversalFormatConverter, MAX_CELL_INDENT, VERTICAL_TEXT_ROTATION,
};

fn minimal_png() -> Vec<u8> {
    fn chunk(kind: &[u8; 4], data: &[u8]) -> Vec<u8> {
        let mut out = (data.len() as u32).to_be_bytes().to_vec();
        out.extend_from_slice(kind);
        out.extend_from_slice(data);
        let crc = IeeeCrc32::update(IeeeCrc32::checksum(kind), data);
        out.extend_from_slice(&crc.to_be_bytes());
        out
    }
    let mut ihdr = 2u32.to_be_bytes().to_vec();
    ihdr.extend_from_slice(&2u32.to_be_bytes());
    ihdr.extend_from_slice(&[8, 2, 0, 0, 0]);
    let mut out = vec![0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A];
    out.extend(chunk(b"IHDR", &ihdr));
    out.extend(chunk(
        b"IDAT",
        &[0x78, 0x9C, 0x63, 0x60, 0x00, 0x00, 0x00, 0x02, 0x00, 0x01],
    ));
    out.extend(chunk(b"IEND", &[]));
    out
}

#[test]
fn sheet_indent_and_vertical_text_rotation_round_trip_xlsx_and_ods() {
    let sheets: Vec<OdsUnpacked> = vec![(
        "Sheet1".into(),
        vec![
            (0, 0, "들여쓰기".into()),
            (0, 1, "세로".into()),
            (0, 2, "각도".into()),
        ],
    )];
    let mut st = SheetStyling::default();
    st.cells.insert(
        (0, 0),
        CellStyle {
            indent: 5,
            ..CellStyle::default()
        },
    );
    st.cells.insert(
        (0, 1),
        CellStyle {
            text_rotation: VERTICAL_TEXT_ROTATION,
            ..CellStyle::default()
        },
    );
    st.cells.insert(
        (0, 2),
        CellStyle {
            text_rotation: 45,
            indent: MAX_CELL_INDENT,
            ..CellStyle::default()
        },
    );
    let styles = [st];

    let xlsx = OoxmlCodec::pack_xlsx_multi_styled(&sheets, &[], &styles).expect("pack xlsx");
    let sx = read_sheet_styling(&xlsx, DocumentFormat::Xlsx)
        .expect("read xlsx")
        .remove(0)
        .1;
    assert_eq!(sx.cells.get(&(0, 0)).unwrap().indent, 5);
    assert_eq!(
        sx.cells.get(&(0, 1)).unwrap().text_rotation,
        VERTICAL_TEXT_ROTATION
    );
    assert_eq!(sx.cells.get(&(0, 2)).unwrap().text_rotation, 45);
    assert_eq!(sx.cells.get(&(0, 2)).unwrap().indent, MAX_CELL_INDENT);

    let ods = OdfCodec::pack_ods_multi_styled(&sheets, &styles).expect("pack ods");
    let so = read_sheet_styling(&ods, DocumentFormat::Ods)
        .expect("read ods")
        .remove(0)
        .1;
    assert_eq!(so.cells.get(&(0, 0)).unwrap().indent, 5);
    assert_eq!(
        so.cells.get(&(0, 1)).unwrap().text_rotation,
        VERTICAL_TEXT_ROTATION
    );
    assert_eq!(so.cells.get(&(0, 2)).unwrap().indent, MAX_CELL_INDENT);

    // Fail-Closed normalization checks
    assert_eq!(normalize_text_rotation(255), VERTICAL_TEXT_ROTATION);
    assert_eq!(normalize_text_rotation(254), 90);
    assert_eq!(normalize_text_rotation(-120), -90);
    assert_eq!(normalize_text_rotation(120), 90);
}

#[test]
fn doc_image_flip_and_free_rotation_round_trip_docx() {
    let mut img = RichImage::new(minimal_png(), "대칭 테스트").expect("png");
    img.set_layout(RichImageLayout {
        rotation_degrees: 37,
        ..RichImageLayout::default()
    })
    .expect("valid angle");
    img.set_flip(true, true);

    // Out-of-bounds angle 360 rejected Fail-Closed
    let mut bad = img.clone();
    assert!(matches!(
        bad.set_layout(RichImageLayout {
            rotation_degrees: 360,
            ..RichImageLayout::default()
        }),
        Err(ConsorsOfficeError::InvalidArgument(_))
    ));

    let doc = RichDocument {
        title: "대칭 문서".into(),
        blocks: vec![RichBlock::Image(img)],
        ..RichDocument::default()
    };
    let docx = UniversalFormatConverter::encode_rich(&doc, DocumentFormat::Docx, None)
        .expect("encode docx");
    let decoded =
        UniversalFormatConverter::decode_rich(&docx, Some("flip.docx")).expect("decode docx");
    let DecodedContent::Document(back) = decoded.content else {
        panic!("expected document");
    };
    let RichBlock::Image(read_img) = &back.blocks[0] else {
        panic!("expected image block");
    };
    assert_eq!(read_img.layout().rotation_degrees, 37);
    assert!(read_img.flip_h());
    assert!(read_img.flip_v());
}

#[test]
fn slide_shape_animation_inward_and_outward_round_trip_pptx_and_odp() {
    let anims = vec![
        SlideAnim {
            target: "t1".into(),
            class: AnimClass::Entrance,
            effect: AnimEffect::Shape,
            start: AnimStart::OnClick,
            duration_ms: 600,
            delay_ms: 0,
            direction: AnimDir::In,
            option: 0,
            path: None,
            color: None,
            trigger: None,
            sound: None,
        },
        SlideAnim {
            target: "t1".into(),
            class: AnimClass::Entrance,
            effect: AnimEffect::Shape,
            start: AnimStart::AfterPrevious,
            duration_ms: 600,
            delay_ms: 0,
            direction: AnimDir::Out,
            option: 1,
            path: None,
            color: None,
            trigger: None,
            sound: None,
        },
        SlideAnim {
            target: "t1".into(),
            class: AnimClass::Exit,
            effect: AnimEffect::Shape,
            start: AnimStart::OnClick,
            duration_ms: 600,
            delay_ms: 0,
            direction: AnimDir::In,
            option: 2,
            path: None,
            color: None,
            trigger: None,
            sound: None,
        },
        SlideAnim {
            target: "t1".into(),
            class: AnimClass::Exit,
            effect: AnimEffect::Shape,
            start: AnimStart::AfterPrevious,
            duration_ms: 600,
            delay_ms: 0,
            direction: AnimDir::Out,
            option: 3,
            path: None,
            color: None,
            trigger: None,
            sound: None,
        },
    ];
    let deck = RichSlideDeck {
        title: "도형 방향".into(),
        slides: vec![RichSlide {
            title: "도형".into(),
            elements: vec![SlideElement::TextBox {
                id: "t1".into(),
                rect: SlideBox {
                    x: 100.0,
                    y: 100.0,
                    w: 300.0,
                    h: 80.0,
                },
                text: "도형 효과".into(),
                font_size_pt: 24.0,
                bold: false,
                italic: false,
                underline: false,
                align: SlideTextAlign::Left,
                color: Some("111827".into()),
                fill: None,
                role: None,
            }],
            ext: SlideExt {
                anims,
                ..SlideExt::default()
            },
            ..RichSlide::default()
        }],
        ..RichSlideDeck::default()
    };

    let pptx = OoxmlCodec::pack_pptx_rich(&deck, false).expect("pack pptx");
    let back_pptx = OoxmlCodec::unpack_pptx_rich(&pptx).expect("unpack pptx");
    let got_pptx: Vec<(AnimClass, u8, AnimDir)> = back_pptx.slides[0]
        .ext
        .anims
        .iter()
        .map(|a| (a.class, a.option, a.direction))
        .collect();
    assert_eq!(
        got_pptx,
        vec![
            (AnimClass::Entrance, 0, AnimDir::In),
            (AnimClass::Entrance, 1, AnimDir::Out),
            (AnimClass::Exit, 2, AnimDir::In),
            (AnimClass::Exit, 3, AnimDir::Out),
        ]
    );

    let odp = OdfCodec::pack_odp_rich(&deck).expect("pack odp");
    let back_odp = OdfCodec::unpack_odp_rich(&odp).expect("unpack odp");
    let got_odp: Vec<(AnimClass, u8, AnimDir)> = back_odp.slides[0]
        .ext
        .anims
        .iter()
        .map(|a| (a.class, a.option, a.direction))
        .collect();
    assert_eq!(got_odp, got_pptx);
}

#[test]
fn doc_image_flip_and_free_rotation_round_trip_odt() {
    let mut img = RichImage::new(minimal_png(), "ODT 회전 대칭").expect("png");
    img.set_layout(RichImageLayout {
        rotation_degrees: 37,
        ..RichImageLayout::default()
    })
    .expect("valid angle");
    img.set_flip(true, true);

    let doc = RichDocument {
        title: "ODT 대칭 문서".into(),
        blocks: vec![RichBlock::Image(img)],
        ..RichDocument::default()
    };
    let odt =
        UniversalFormatConverter::encode_rich(&doc, DocumentFormat::Odt, None).expect("encode odt");
    let decoded =
        UniversalFormatConverter::decode_rich(&odt, Some("flip.odt")).expect("decode odt");
    let DecodedContent::Document(back) = decoded.content else {
        panic!("expected document");
    };
    let RichBlock::Image(read_img) = &back.blocks[0] else {
        panic!("expected image block");
    };
    assert_eq!(read_img.layout().rotation_degrees, 37);
    assert!(read_img.flip_h());
    assert!(read_img.flip_v());
}

#[test]
fn xlsx_indent_above_255_clamps_to_max_cell_indent() {
    use consorsoffice_formats::{ZipArchiveCodec, ZipSecurityPolicy};
    let sheets: Vec<OdsUnpacked> = vec![("Sheet1".into(), vec![(0, 0, "A".into())])];
    let mut st = SheetStyling::default();
    st.cells.insert(
        (0, 0),
        CellStyle {
            indent: 3,
            ..CellStyle::default()
        },
    );
    let xlsx = OoxmlCodec::pack_xlsx_multi_styled(&sheets, &[], &[st]).expect("pack xlsx");
    let mut entries =
        ZipArchiveCodec::unpack(&xlsx, &ZipSecurityPolicy::default()).expect("unpack");
    let mut patched = false;
    for entry in &mut entries {
        if entry.path == "xl/styles.xml" {
            let xml = String::from_utf8(entry.data.clone()).expect("utf8");
            assert!(xml.contains("indent=\"3\""));
            entry.data = xml.replace("indent=\"3\"", "indent=\"300\"").into_bytes();
            patched = true;
        }
    }
    assert!(patched);
    let mut pairs: Vec<(String, Vec<u8>)> = entries.into_iter().map(|e| (e.path, e.data)).collect();
    let mutated = ZipArchiveCodec::pack(&pairs).expect("repack");
    pairs.clear();
    let sx = read_sheet_styling(&mutated, DocumentFormat::Xlsx)
        .expect("read xlsx")
        .remove(0)
        .1;
    assert_eq!(sx.cells.get(&(0, 0)).unwrap().indent, MAX_CELL_INDENT);
}

#[test]
fn ods_child_style_direction_ltr_clears_inherited_vertical_text() {
    use consorsoffice_formats::{ZipArchiveCodec, ZipSecurityPolicy};
    let sheets: Vec<OdsUnpacked> = vec![("Sheet1".into(), vec![(0, 0, "A".into())])];
    let mut st = SheetStyling::default();
    st.cells.insert(
        (0, 0),
        CellStyle {
            text_rotation: VERTICAL_TEXT_ROTATION,
            ..CellStyle::default()
        },
    );
    let ods = OdfCodec::pack_ods_multi_styled(&sheets, &[st]).expect("pack ods");
    let mut entries =
        ZipArchiveCodec::unpack(&ods, &ZipSecurityPolicy::default()).expect("unpack ods");
    let mut patched = false;
    for entry in &mut entries {
        if entry.path == "styles.xml" {
            let xml = String::from_utf8(entry.data.clone()).expect("utf8");
            let injected = concat!(
                "<style:style style:name=\"VertParent\" style:display-name=\"VertParent\" style:family=\"table-cell\">",
                "<style:table-cell-properties style:direction=\"ttb\"/>",
                "</style:style>",
                "<style:style style:name=\"LtrChild\" style:display-name=\"LtrChild\" style:family=\"table-cell\" style:parent-style-name=\"VertParent\">",
                "<style:table-cell-properties style:direction=\"ltr\"/>",
                "</style:style>"
            );
            assert!(xml.contains("</office:styles>"));
            entry.data = xml
                .replace("</office:styles>", &format!("{injected}</office:styles>"))
                .into_bytes();
            patched = true;
        }
    }
    assert!(patched);
    let pairs: Vec<(String, Vec<u8>)> = entries.into_iter().map(|e| (e.path, e.data)).collect();
    let mutated = ZipArchiveCodec::pack(&pairs).expect("repack ods");
    let so = read_sheet_styling(&mutated, DocumentFormat::Ods)
        .expect("read ods")
        .remove(0)
        .1;
    let parent = so
        .cell_styles
        .iter()
        .find(|s| s.name == "VertParent")
        .expect("parent style");
    let child = so
        .cell_styles
        .iter()
        .find(|s| s.name == "LtrChild")
        .expect("child style");
    assert_eq!(parent.style.text_rotation, VERTICAL_TEXT_ROTATION);
    assert_eq!(child.style.text_rotation, 0);
}
