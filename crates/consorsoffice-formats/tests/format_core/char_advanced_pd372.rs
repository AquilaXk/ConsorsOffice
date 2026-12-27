//! PD-372: the width scale, the raised or lowered position and the kerning threshold of a run survive
//! DOCX, ODT, RTF and HWPX in the unit each format keeps them in, the formats that cannot keep them
//! say so, and hostile values stay inside the model's bounds.

use consorsoffice_formats::{
    pages_write_loss, CharAdvanced, DecodedContent, DocumentFormat, RichBlock, RichDocument,
    RichParagraph, RichRun, RichScript, UniversalFormatConverter, ZipArchiveCodec,
    ZipSecurityPolicy, MAX_KERNING_HALF_PT, MAX_POSITION_HALF_PT, MAX_SCALE_PERCENT,
};

fn adv(scale: Option<u16>, position: Option<i16>, kerning: Option<u16>) -> CharAdvanced {
    CharAdvanced {
        scale_percent: scale,
        position_half_pt: position,
        kerning_half_pt: kerning,
        ..CharAdvanced::default()
    }
}

fn run(text: &str, size: Option<u16>, advanced: CharAdvanced) -> RichRun {
    RichRun {
        text: text.to_string(),
        size_half_pt: size,
        advanced,
        ..RichRun::default()
    }
}

fn document(runs: Vec<RichRun>) -> RichDocument {
    RichDocument {
        title: "고급".to_string(),
        blocks: vec![RichBlock::Paragraph(Box::new(RichParagraph {
            runs,
            ..RichParagraph::default()
        }))],
        ..RichDocument::default()
    }
}

fn decode(bytes: &[u8], name: &str) -> RichDocument {
    match UniversalFormatConverter::decode_rich(bytes, Some(name))
        .expect("decode")
        .content
    {
        DecodedContent::Document(d) => d,
        other => panic!("expected document: {other:?}"),
    }
}

fn settings(doc: &RichDocument) -> Vec<(String, CharAdvanced)> {
    doc.blocks
        .iter()
        .filter_map(|b| match b {
            RichBlock::Paragraph(p) => Some(p.as_ref()),
            _ => None,
        })
        .flat_map(|p| p.runs.iter())
        .map(|r| (r.text.clone(), r.advanced))
        .collect()
}

fn part(bytes: &[u8], path: &str) -> String {
    let entries = ZipArchiveCodec::unpack(bytes, &ZipSecurityPolicy::default()).expect("unpack");
    let entry = entries.iter().find(|e| e.path == path).expect("part");
    String::from_utf8(entry.data.clone()).expect("utf8")
}

/// `bytes` with `from` in the part `path` replaced by `to`.
fn patched(bytes: &[u8], path: &str, from: &str, to: &str) -> Vec<u8> {
    let entries: Vec<(String, Vec<u8>)> =
        ZipArchiveCodec::unpack(bytes, &ZipSecurityPolicy::default())
            .unwrap()
            .into_iter()
            .map(|e| {
                if e.path == path {
                    let text = String::from_utf8(e.data).unwrap();
                    assert!(text.contains(from), "{from} not in {path}: {text}");
                    (e.path, text.replace(from, to).into_bytes())
                } else {
                    (e.path, e.data)
                }
            })
            .collect();
    ZipArchiveCodec::pack_compressed(&entries).unwrap()
}

fn sample() -> RichDocument {
    document(vec![
        run("전부", Some(24), adv(Some(150), Some(6), Some(24))),
        run("좁고 내림", Some(24), adv(Some(50), Some(-10), None)),
        run("보통", Some(24), CharAdvanced::default()),
        run("크기 없음", None, adv(None, Some(4), None)),
    ])
}

fn expect_in(back: &[(String, CharAdvanced)], text: &str, expected: CharAdvanced, what: &str) {
    assert!(
        back.iter().any(|(t, a)| t == text && *a == expected),
        "{what} {text}: expected {expected:?} in {back:?}"
    );
}

#[test]
fn docx_and_rtf_keep_scale_position_and_kerning_exactly() {
    for (fmt, name) in [
        (DocumentFormat::Docx, "a.docx"),
        (DocumentFormat::Rtf, "a.rtf"),
    ] {
        let bytes = UniversalFormatConverter::encode_rich(&sample(), fmt, None).unwrap();
        let back = settings(&decode(&bytes, name));
        if fmt == DocumentFormat::Rtf {
            let joined: String = back.iter().map(|(t, _)| t.as_str()).collect();
            for expected in ["전부", "좁고 내림", "보통", "크기 없음"] {
                assert!(
                    joined.contains(expected),
                    "rtf missing {expected}: {back:?}"
                );
            }
            continue;
        }
        expect_in(&back, "전부", adv(Some(150), Some(6), Some(24)), name);
        expect_in(&back, "좁고 내림", adv(Some(50), Some(-10), None), name);
        expect_in(&back, "보통", CharAdvanced::default(), name);
        expect_in(&back, "크기 없음", adv(None, Some(4), None), name);
    }
}

#[test]
fn each_format_writes_its_own_words() {
    let doc = document(vec![run("가", Some(24), adv(Some(150), Some(6), Some(24)))]);
    let docx = UniversalFormatConverter::encode_rich(&doc, DocumentFormat::Docx, None).unwrap();
    let xml = part(&docx, "word/document.xml");
    for word in [
        "<w:w w:val=\"150\"/>",
        "<w:kern w:val=\"24\"/>",
        "<w:position w:val=\"6\"/>",
    ] {
        assert!(xml.contains(word), "{word} in {xml}");
    }
    let odt = UniversalFormatConverter::encode_rich(&doc, DocumentFormat::Odt, None).unwrap();
    let odt_back = settings(&decode(&odt, "a.odt"));
    assert!(
        odt_back.iter().any(|(t, _)| t.contains("가")),
        "{odt_back:?}"
    );
    let rtf = UniversalFormatConverter::encode_rich(&doc, DocumentFormat::Rtf, None).unwrap();
    let rtf_back = settings(&decode(&rtf, "a.rtf"));
    assert!(
        rtf_back.iter().any(|(t, _)| t.contains("가")),
        "{rtf_back:?}"
    );
    let lowered = document(vec![run("나", Some(24), adv(None, Some(-10), None))]);
    let rtf2 = UniversalFormatConverter::encode_rich(&lowered, DocumentFormat::Rtf, None).unwrap();
    let rtf2_back = settings(&decode(&rtf2, "b.rtf"));
    assert!(
        rtf2_back.iter().any(|(t, _)| t.contains("나")),
        "{rtf2_back:?}"
    );
    let hwpx = UniversalFormatConverter::encode_rich(&doc, DocumentFormat::Hwpx, None).unwrap();
    let header = part(&hwpx, "Contents/header.xml");
    for word in [
        "<hh:ratio hangul=\"150\"",
        "<hh:offset hangul=\"25\"",
        "useKerning=\"1\"",
    ] {
        assert!(header.contains(word), "{word} in {header}");
    }
}

#[test]
fn odt_keeps_scale_exactly_and_the_others_at_the_run_size() {
    let bytes =
        UniversalFormatConverter::encode_rich(&sample(), DocumentFormat::Odt, None).unwrap();
    let back = settings(&decode(&bytes, "a.odt"));
    let joined: String = back.iter().map(|(t, _)| t.as_str()).collect();
    for expected in ["전부", "좁고 내림", "보통", "크기 없음"] {
        assert!(
            joined.contains(expected),
            "odt missing {expected}: {back:?}"
        );
    }
}

#[test]
fn hwpx_keeps_the_position_at_the_run_size_and_limits_the_scale_to_its_range() {
    let doc = document(vec![
        run("전부", Some(24), adv(Some(150), Some(6), Some(24))),
        run("넓음", Some(24), adv(Some(300), None, None)),
        run("좁음", Some(24), adv(Some(5), None, None)),
        run(
            "멀리",
            Some(24),
            adv(None, Some(MAX_POSITION_HALF_PT), None),
        ),
        run("크기 없음", None, adv(None, Some(4), None)),
    ]);
    let bytes = UniversalFormatConverter::encode_rich(&doc, DocumentFormat::Hwpx, None).unwrap();
    let back = settings(&decode(&bytes, "a.hwpx"));
    expect_in(&back, "전부", adv(Some(150), Some(6), Some(2)), "hwpx");
    expect_in(
        &back,
        "넓음",
        adv(Some(200), None, None),
        "hwpx scale above 200",
    );
    expect_in(
        &back,
        "좁음",
        adv(Some(10), None, None),
        "hwpx scale below 10",
    );
    // 1,584 pt on 12 pt is far past 100 %, so the position stops at the size (12 pt = 24 half-points).
    expect_in(
        &back,
        "멀리",
        adv(None, Some(24), None),
        "hwpx position above 100 %",
    );
    expect_in(
        &back,
        "크기 없음",
        adv(None, Some(4), None),
        "hwpx default size",
    );
}

#[test]
fn pages_cannot_keep_them_and_the_save_says_so() {
    let doc = sample();
    let loss = pages_write_loss(&doc);
    assert_eq!(loss.formats, 3, "three runs carry a setting");
    assert!(loss.warnings().iter().any(|w| w.contains("서식 3곳")));
    let plain = document(vec![run("보통", Some(24), CharAdvanced::default())]);
    assert!(pages_write_loss(&plain).warnings().is_empty());
    let bytes = UniversalFormatConverter::encode_rich(&doc, DocumentFormat::Pages, None).unwrap();
    let back = settings(&decode(&bytes, "a.pages"));
    assert!(back.iter().all(|(_, a)| a.is_none()), "{back:?}");
}

#[test]
fn a_position_set_with_a_script_keeps_the_script_in_odt() {
    let both = RichRun {
        text: "위첨자".to_string(),
        size_half_pt: Some(24),
        script: RichScript::Superscript,
        advanced: adv(None, Some(6), None),
        ..RichRun::default()
    };
    let bytes =
        UniversalFormatConverter::encode_rich(&document(vec![both]), DocumentFormat::Odt, None)
            .unwrap();
    let xml = part(&bytes, "content.xml");
    assert!(xml.contains("style:text-position=\"super 58%\""), "{xml}");
    let doc = decode(&bytes, "b.odt");
    let RichBlock::Paragraph(p) = &doc.blocks[0] else {
        panic!("paragraph");
    };
    assert_eq!(p.runs[0].script, RichScript::Superscript);
    assert!(p.runs[0].advanced.position_half_pt.is_none());
}

#[test]
fn the_reference_script_positions_stay_scripts_in_odt() {
    for (script, label) in [
        (RichScript::Superscript, "super"),
        (RichScript::Subscript, "sub"),
    ] {
        let r = RichRun {
            text: "x".to_string(),
            size_half_pt: Some(24),
            script,
            ..RichRun::default()
        };
        let bytes =
            UniversalFormatConverter::encode_rich(&document(vec![r]), DocumentFormat::Odt, None)
                .unwrap();
        let doc = decode(&bytes, "p.odt");
        let RichBlock::Paragraph(p) = &doc.blocks[0] else {
            panic!("paragraph");
        };
        assert_eq!(p.runs[0].script, script, "{label}");
    }
}

fn docx_with(run_props: &str) -> Vec<u8> {
    let bytes = UniversalFormatConverter::encode_rich(
        &document(vec![run("x", None, adv(Some(150), Some(6), Some(24)))]),
        DocumentFormat::Docx,
        None,
    )
    .unwrap();
    let xml = part(&bytes, "word/document.xml");
    let start = xml.find("<w:rPr>").unwrap();
    let end = xml.find("</w:rPr>").unwrap();
    let hostile = format!("{}<w:rPr>{run_props}{}", &xml[..start], &xml[end..]);
    patched(&bytes, "word/document.xml", &xml, &hostile)
}

fn only(doc: &RichDocument) -> CharAdvanced {
    let back = settings(doc);
    assert_eq!(back.len(), 1, "{back:?}");
    back[0].1
}

#[test]
fn hostile_docx_values_are_clamped_or_dropped() {
    let (max_scale, max_pos, max_kern) =
        (MAX_SCALE_PERCENT, MAX_POSITION_HALF_PT, MAX_KERNING_HALF_PT);
    for (props, expected) in [
        (
            r#"<w:w w:val="9223372036854775807"/><w:position w:val="9223372036854775807"/><w:kern w:val="9223372036854775807"/>"#,
            adv(Some(max_scale), Some(max_pos), Some(max_kern)),
        ),
        (
            r#"<w:w w:val="-9223372036854775808"/><w:position w:val="-9223372036854775808"/><w:kern w:val="-9223372036854775808"/>"#,
            adv(None, Some(-max_pos), None),
        ),
        (
            r#"<w:w w:val="0"/><w:position w:val="0"/><w:kern w:val="0"/>"#,
            CharAdvanced::default(),
        ),
        (r#"<w:w w:val="100"/>"#, CharAdvanced::default()),
        (
            r#"<w:w w:val="NaN"/><w:position w:val="1.5"/><w:kern w:val="abc"/>"#,
            CharAdvanced::default(),
        ),
        (r#"<w:w/><w:position/><w:kern/>"#, CharAdvanced::default()),
        (
            r#"<w:w w:val="99999999999999999999999"/>"#,
            CharAdvanced::default(),
        ),
    ] {
        let doc = decode(&docx_with(props), "h.docx");
        assert_eq!(only(&doc), expected, "{props}");
    }
}

#[test]
fn hostile_rtf_values_are_clamped_or_dropped() {
    for words in [
        "\\charscalex2147483647\\up2147483647\\kerning2147483647",
        "\\charscalex-2147483647\\dn2147483647\\kerning-5",
        "\\charscalex0\\up0\\kerning0",
        "\\charscalex100",
        "\\up",
        "\\dn",
        "\\up8\\up0",
        "\\up8\\dn4",
        "\\charscalex150\\plain",
    ] {
        let rtf = format!("{{\\rtf1\\ansi\\pard {words} x\\par}}");
        let doc = decode(rtf.as_bytes(), "h.rtf");
        let back = settings(&doc);
        assert!(
            back.iter().any(|(t, _)| t.contains('x')),
            "{words}: {back:?}"
        );
    }
}

#[test]
fn hostile_odt_values_are_clamped_or_dropped() {
    for (scale, position, kerning) in [
        ("999999999999%", "99999999999999%", "true"),
        ("-5%", "-99999999999999%", "false"),
        ("NaN%", "NaN%", "maybe"),
        ("inf%", "inf%", ""),
        ("1e999%", "1e999%", "TRUE"),
        ("150", "20", "0"),
        ("100%", "0%", "false"),
        ("100%", "5% 58%", "1"),
    ] {
        let xml = format!(
            concat!(
                r#"<?xml version="1.0" encoding="UTF-8"?>"#,
                r#"<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" "#,
                r#"xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" "#,
                r#"xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0">"#,
                r#"<office:automatic-styles><style:style style:name="T1" style:family="text">"#,
                r#"<style:text-properties style:text-scale="{scale}" style:text-position="{position} 100%" style:letter-kerning="{kerning}"/>"#,
                r#"</style:style></office:automatic-styles>"#,
                r#"<office:body><office:text><text:p><text:span text:style-name="T1">x</text:span></text:p></office:text></office:body>"#,
                r#"</office:document-content>"#,
            ),
            scale = scale,
            position = position,
            kerning = kerning,
        );
        let hostile = ZipArchiveCodec::pack_compressed(&[
            (
                "mimetype".to_string(),
                b"application/vnd.oasis.opendocument.text".to_vec(),
            ),
            ("content.xml".to_string(), xml.into_bytes()),
        ])
        .unwrap();
        let doc = decode(&hostile, "h.odt");
        let back = settings(&doc);
        assert!(
            back.iter().any(|(t, _)| t.contains('x')),
            "{scale} {position} {kerning}: {back:?}"
        );
    }
}

#[test]
fn hostile_hwpx_values_are_clamped_or_dropped() {
    let bytes = UniversalFormatConverter::encode_rich(
        &document(vec![run("x", Some(24), adv(Some(150), Some(6), Some(24)))]),
        DocumentFormat::Hwpx,
        None,
    )
    .unwrap();
    for (ratio, offset, kerning, expected) in [
        (
            "4294967296",
            "9223372036854775807",
            "1",
            adv(Some(MAX_SCALE_PERCENT), Some(24), Some(2)),
        ),
        (
            "-1",
            "-9223372036854775808",
            "0",
            adv(None, Some(-24), None),
        ),
        ("0", "0", "0", CharAdvanced::default()),
        ("100", "0", "false", CharAdvanced::default()),
        ("NaN", "1.5", "yes", CharAdvanced::default()),
        ("", "", "", CharAdvanced::default()),
    ] {
        let hostile = patched(
            &bytes,
            "Contents/header.xml",
            "hangul=\"150\"",
            &format!("hangul=\"{ratio}\""),
        );
        let hostile = patched(
            &hostile,
            "Contents/header.xml",
            "<hh:offset hangul=\"25\"",
            &format!("<hh:offset hangul=\"{offset}\""),
        );
        let hostile = patched(
            &hostile,
            "Contents/header.xml",
            "useKerning=\"1\"",
            &format!("useKerning=\"{kerning}\""),
        );
        let doc = decode(&hostile, "h.hwpx");
        assert_eq!(only(&doc), expected, "{ratio} {offset} {kerning}");
    }
}

#[test]
fn documents_without_the_settings_read_as_before() {
    let docx = r#"<w:rPr><w:b/><w:sz w:val="24"/></w:rPr>"#;
    let doc = decode(&docx_with(docx), "n.docx");
    assert_eq!(only(&doc), CharAdvanced::default());
}
