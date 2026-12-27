//! The paragraph and block features of PD-401 (tab stops, borders, shading, drop cap, column look, text boxes, equations, styles
//! of the user) through the structured save and the open JSON of the shell.

use super::*;

fn save(payload: &str) -> Result<Vec<u8>, ConsorsOfficeError> {
    let saved = ConsorsOfficeIpcRouter::dispatch("convert_document_format", payload)?;
    Ok(ConsorsOfficeIpcRouter::decode_base64(json_field(&saved, "convertedBase64")).unwrap())
}

fn reopen(bytes: &[u8]) -> String {
    ConsorsOfficeIpcRouter::dispatch(
        "convert_document_format",
        &request(Some("decode"), "새 기능.docx", bytes, ""),
    )
    .unwrap()
}

const FRACTION: &str = "<m:oMath><m:f><m:num><m:r><m:t>1</m:t></m:r></m:num><m:den><m:r><m:t>2</m:t></m:r></m:den></m:f></m:oMath>";

fn payload() -> String {
    format!(
        concat!(
            "{{\"targetFormat\":\"docx\",\"title\":\"쓰기\",\"docColumns\":2,\"docColumnSeparator\":true,\"docColumnNarrow\":\"last\",",
            "\"styles\":[{{\"name\":\"본문 강조\",\"font\":\"함초롬바탕\",\"sizeHalfPt\":28,\"bold\":true,\"color\":\"1F4E79\",\"align\":\"center\",\"spaceAfterTwips\":240}}],",
            "\"blocks\":[",
            "{{\"type\":\"paragraph\",\"styleName\":\"본문 강조\",\"tabs\":[{{\"pos\":8000,\"align\":\"right\",\"leader\":\"dot\"}},{{\"pos\":2000,\"align\":\"center\"}}],",
            "\"border\":{{\"top\":{{\"style\":\"single\",\"eighths\":6,\"color\":\"FF0000\",\"space\":4}},\"bottom\":{{\"style\":\"double\",\"eighths\":12,\"space\":1}}}},",
            "\"shade\":\"FFFF00\",\"runs\":[{{\"text\":\"목차\\t1\"}}]}},",
            "{{\"type\":\"paragraph\",\"dropCap\":{{\"lines\":3,\"margin\":false}},\"runs\":[{{\"text\":\"가\"}}]}},",
            "{{\"type\":\"paragraph\",\"columnBreak\":true,\"runs\":[{{\"text\":\"둘째 단\"}}]}},",
            "{{\"type\":\"paragraph\",\"runs\":[{{\"text\":\"값 \"}},{{\"text\":\"12\",\"math\":\"{math}\"}}],",
            "\"textBoxes\":[{{\"widthEmu\":2143125,\"heightEmu\":714375,\"wrap\":\"square\",\"fill\":\"FFEEAA\",\"border\":true,",
            "\"paragraphs\":[{{\"type\":\"paragraph\",\"runs\":[{{\"text\":\"상자 글\"}}]}}]}}]}}",
            "]}}"
        ),
        math = FRACTION
    )
}

#[test]
fn the_paragraph_and_block_features_survive_a_docx_save_and_the_open_json() {
    let json = reopen(&save(&payload()).unwrap());
    for expected in [
        "\"tabs\":[{\"pos\":2000,\"align\":\"center\",\"leader\":\"none\"},{\"pos\":8000,\"align\":\"right\",\"leader\":\"dot\"}]",
        "\"border\":{\"top\":{\"style\":\"single\",\"eighths\":6,\"space\":4,\"color\":\"FF0000\"},\"bottom\":{\"style\":\"double\",\"eighths\":12,\"space\":1}}",
        "\"shade\":\"FFFF00\"",
        "\"dropCap\":{\"lines\":3,\"margin\":false}",
        "\"columnBreak\":true",
        "\"columnLook\":{\"separator\":true,\"narrow\":\"last\"}",
        "\"textBoxes\":[{\"widthEmu\":2143125,\"heightEmu\":714375,\"wrap\":\"square\",\"border\":true,\"fill\":\"FFEEAA\",\"paragraphs\":[",
        "\"text\":\"상자 글\"",
        "\"styleName\":\"본문 강조\"",
        "\"styles\":[{\"name\":\"본문 강조\",\"font\":\"함초롬바탕\",\"sizeHalfPt\":28",
        "\"math\":\"<m:oMath><m:f>",
    ] {
        assert!(json.contains(expected), "{expected}: {json}");
    }
}

#[test]
fn a_value_the_formats_do_not_keep_rejects_the_save() {
    let good = payload();
    for (from, to) in [
        ("\"pos\":8000", "\"pos\":99999"),
        ("\"align\":\"right\"", "\"align\":\"diagonal\""),
        ("\"eighths\":6", "\"eighths\":1"),
        ("\"space\":4", "\"space\":99"),
        ("\"lines\":3", "\"lines\":1"),
        ("\"widthEmu\":2143125", "\"widthEmu\":5"),
        (
            "\"docColumnNarrow\":\"last\"",
            "\"docColumnNarrow\":\"middle\"",
        ),
        ("\"name\":\"본문 강조\"", "\"name\":\"제목 1\""),
        ("<m:oMath><m:f>", "<w:p><m:f>"),
        ("\"shade\":\"FFFF00\"", "\"shade\":\"yellow\""),
    ] {
        let bad = good.replace(from, to);
        assert!(save(&bad).is_err(), "{to} must be refused");
    }
}

#[test]
fn a_text_box_inside_a_text_box_rejects_the_save() {
    let nested = payload().replace(
        "\"paragraphs\":[{\"type\":\"paragraph\",\"runs\":[{\"text\":\"상자 글\"}]}]",
        "\"paragraphs\":[{\"type\":\"paragraph\",\"runs\":[{\"text\":\"상자 글\"}],\"textBoxes\":[{\"widthEmu\":720000,\"heightEmu\":720000,\"paragraphs\":[]}]}]",
    );
    assert!(save(&nested).is_err());
}

#[test]
fn a_flood_of_tab_stops_equations_and_text_boxes_rejects_the_save() {
    let stops: String = (0..65)
        .map(|i| format!("{{\"pos\":{}}}", 100 + i))
        .collect::<Vec<_>>()
        .join(",");
    let flood = format!(
        "{{\"targetFormat\":\"docx\",\"blocks\":[{{\"type\":\"paragraph\",\"tabs\":[{stops}],\"runs\":[{{\"text\":\"x\"}}]}}]}}"
    );
    assert!(save(&flood).is_err());
    let boxes: String = (0..257)
        .map(|_| "{\"widthEmu\":720000,\"heightEmu\":720000,\"paragraphs\":[]}")
        .collect::<Vec<_>>()
        .join(",");
    let flood = format!(
        "{{\"targetFormat\":\"docx\",\"blocks\":[{{\"type\":\"paragraph\",\"textBoxes\":[{boxes}],\"runs\":[{{\"text\":\"x\"}}]}}]}}"
    );
    assert!(save(&flood).is_err());
}

fn math_payload(math: &str) -> String {
    format!(
        "{{\"targetFormat\":\"docx\",\"blocks\":[{{\"type\":\"paragraph\",\"runs\":[{{\"text\":\"x\",\"math\":\"{math}\"}}]}}]}}"
    )
}

#[test]
fn an_equation_that_closes_the_paragraph_or_the_body_rejects_the_save() {
    for broken in [
        "<m:oMath></m:oMath></w:p></w:body><m:oMath>",
        "<m:oMath><m:r></m:oMath></m:r>",
        "<m:oMath></m:oMath><m:oMath></m:oMath>",
    ] {
        assert!(save(&math_payload(broken)).is_err(), "{broken}");
    }
    let bytes = save(&math_payload("<m:oMath><m:r><m:t>x</m:t></m:r></m:oMath>")).unwrap();
    assert!(reopen(&bytes).contains("\"math\":\"<m:oMath><m:r><m:t>x</m:t></m:r></m:oMath>\""));
}

#[test]
fn hostile_style_references_types_and_names_reject_the_save() {
    let payload_for = |styles: &str, paragraph_extra: &str| {
        format!(
            "{{\"targetFormat\":\"docx\",\"styles\":{styles},\"blocks\":[{{\"type\":\"paragraph\"{paragraph_extra},\"runs\":[{{\"text\":\"x\"}}]}}]}}"
        )
    };
    assert!(save(&payload_for(
        "[{\"name\":\"부모\",\"bold\":true},{\"name\":\"자식\",\"basedOn\":\"부모\",\"nextStyle\":\"표준\"}]",
        "",
    ))
    .is_ok());
    for bad in [
        payload_for("[{\"name\":\"자식\",\"basedOn\":\"없음\"}]", ""),
        payload_for("[{\"name\":\"자식\",\"nextStyle\":\"없음\"}]", ""),
        payload_for(
            "[{\"name\":\"A\",\"basedOn\":\"B\"},{\"name\":\"B\",\"basedOn\":\"A\"}]",
            "",
        ),
        payload_for("[{\"name\":\"A\",\"basedOn\":\"A\"}]", ""),
        payload_for("[{\"name\":\"A\",\"styleType\":\"table\"}]", ""),
        payload_for("[{\"name\":\"A\",\"styleType\":7}]", ""),
        payload_for("[{\"name\":\"통제\\u0001\"}]", ""),
        payload_for("[{\"name\":\"Alpha\"},{\"name\":\"alpha\"}]", ""),
        payload_for("[{\"name\":\"좋음\",\"leftIndentTwips\":288001}]", ""),
        payload_for("[]", ",\"styleName\":\"없는스타일\""),
        payload_for("[]", ",\"styleName\":\"나쁨\\u0001\""),
    ] {
        assert!(save(&bad).is_err(), "{bad}");
    }
}

#[test]
fn a_style_name_is_taken_without_the_white_space_around_it_and_a_reserved_one_rejects_the_save() {
    let styles = |name: &str| {
        format!(
            "{{\"targetFormat\":\"docx\",\"styles\":[{{\"name\":\"{name}\",\"lineSpacingKind\":\"exact\",\"lineSpacingTwips\":400}}],\"blocks\":[{{\"type\":\"paragraph\",\"runs\":[{{\"text\":\"x\"}}]}}]}}"
        )
    };
    let json = reopen(&save(&styles("  내 스타일  ")).unwrap());
    assert!(
        json.contains("\"styles\":[{\"name\":\"내 스타일\""),
        "{json}"
    );
    assert!(
        json.contains("\"lineSpacingKind\":\"exact\",\"lineSpacingTwips\":400"),
        "{json}"
    );
    for reserved in [
        "Title",
        "Outline 2",
        "Heading_1",
        "제목-1",
        "toc 3",
        "caption",
    ] {
        assert!(save(&styles(reserved)).is_err(), "{reserved}");
    }
}

/// PD-405: the distance of a drop cap and the outline and text direction of a text box.
fn formatted_payload() -> String {
    payload()
        .replace(
            "\"dropCap\":{\"lines\":3,\"margin\":false}",
            "\"dropCap\":{\"lines\":3,\"margin\":false,\"distance\":283}",
        )
        .replace(
            "\"fill\":\"FFEEAA\",\"border\":true,",
            "\"fill\":\"FFEEAA\",\"border\":true,\"outlineColor\":\"2563EB\",\"outlineEighths\":12,\"outlineDash\":\"dashed\",\"direction\":\"rotate270\",\"warp\":{\"preset\":\"textWave1\",\"adj\":{\"adj1\":18000,\"adj2\":5000}},",
        )
}

#[test]
fn the_drop_cap_distance_and_the_text_box_look_survive_a_docx_save_and_the_open_json() {
    let json = reopen(&save(&formatted_payload()).unwrap());
    for expected in [
        "\"dropCap\":{\"lines\":3,\"margin\":false,\"distance\":283}",
        "\"fill\":\"FFEEAA\",\"outlineColor\":\"2563EB\",\"outlineEighths\":12,\"outlineDash\":\"dashed\",\"direction\":\"rotate270\",\"warp\":{\"preset\":\"textWave1\",\"adj\":{\"adj1\":18000,\"adj2\":5000}},\"paragraphs\":[",
    ] {
        assert!(json.contains(expected), "{expected}: {json}");
    }
    // A box and a drop cap with none of it write none of it.
    let plain = reopen(&save(&payload()).unwrap());
    for absent in [
        "\"distance\"",
        "outlineColor",
        "outlineEighths",
        "outlineDash",
        "\"direction\"",
        "\"warp\"",
    ] {
        assert!(!plain.contains(absent), "{absent}: {plain}");
    }
}

#[test]
fn a_distance_or_an_outline_past_the_bounds_rejects_the_save() {
    let good = formatted_payload();
    for (from, to) in [
        ("\"distance\":283", "\"distance\":2881"),
        ("\"distance\":283", "\"distance\":-1"),
        ("\"outlineEighths\":12", "\"outlineEighths\":1"),
        ("\"outlineEighths\":12", "\"outlineEighths\":97"),
        ("\"outlineColor\":\"2563EB\"", "\"outlineColor\":\"blue\""),
        ("\"outlineDash\":\"dashed\"", "\"outlineDash\":\"double\""),
        ("\"outlineDash\":\"dashed\"", "\"outlineDash\":\"wavy\""),
        ("\"direction\":\"rotate270\"", "\"direction\":\"upside\""),
        ("\"preset\":\"textWave1\"", "\"preset\":\"textEvil\""),
        ("\"adj1\":18000", "\"adj1\":1.5"),
        ("\"adj2\":5000", "\"adj2\":30000000"),
    ] {
        assert!(
            save(&good.replace(from, to)).is_err(),
            "{to} must be refused"
        );
    }
}

#[test]
fn three_column_widths_and_gaps_survive_save_and_open_json() {
    let payload = concat!(
        "{\"targetFormat\":\"docx\",\"docColumns\":3,\"docColumnGap\":454,",
        "\"docColumnWidths\":[2551,2835,3402],\"docColumnGaps\":[454,567,454],",
        "\"blocks\":[{\"type\":\"paragraph\",\"runs\":[{\"text\":\"세 단\"}]},",
        "{\"type\":\"paragraph\",\"columns\":{\"count\":2,\"equal\":false,\"gapTwips\":300,",
        "\"widthsTwips\":[1000,2000],\"gapsTwips\":[300,0]},\"runs\":[{\"text\":\"둘\"}]}]}"
    );
    let json = reopen(&save(payload).unwrap());
    for expected in [
        "\"columns\":{\"count\":3,\"equal\":false,\"gapTwips\":454,\"widthsTwips\":[2551,2835,3402],\"gapsTwips\":[454,567,454]}",
        "\"columns\":{\"count\":2,\"equal\":false,\"gapTwips\":300,\"widthsTwips\":[1000,2000],\"gapsTwips\":[300,0]}",
    ] {
        assert!(json.contains(expected), "{expected}: {json}");
    }
}

#[test]
fn hostile_column_width_lists_reject_the_save() {
    let good = concat!(
        "{\"targetFormat\":\"docx\",\"docColumns\":3,\"docColumnWidths\":[2551,2835,3402],",
        "\"docColumnGaps\":[454,567,454],\"blocks\":[{\"type\":\"paragraph\",\"runs\":[{\"text\":\"세 단\"}]}]}"
    );
    for (from, to) in [
        (
            "\"docColumnWidths\":[2551,2835,3402]",
            "\"docColumnWidths\":[2551,2835]",
        ),
        (
            "\"docColumnWidths\":[2551,2835,3402]",
            "\"docColumnWidths\":[0,2835,3402]",
        ),
        (
            "\"docColumnWidths\":[2551,2835,3402]",
            "\"docColumnWidths\":[31681,2835,3402]",
        ),
        (
            "\"docColumnGaps\":[454,567,454]",
            "\"docColumnGaps\":[70000,567,454]",
        ),
        ("\"docColumnGaps\":[454,567,454],", ""),
    ] {
        let bad = good.replace(from, to);
        assert!(save(&bad).is_err(), "{to} must be refused");
    }
}

#[test]
fn style_auto_update_scope_type_and_gallery_flags_round_trip_through_docx() {
    let payload = concat!(
        "{\"targetFormat\":\"docx\",\"styles\":[",
        "{\"name\":\"자동 갱신\",\"bold\":true,\"autoUpdate\":true,\"scope\":\"template\",\"styleType\":\"character\"},",
        "{\"name\":\"숨김 스타일\",\"qFormat\":false},",
        "{\"name\":\"연결 스타일\",\"styleType\":\"linked\"}",
        "],\"blocks\":[{\"type\":\"paragraph\",\"runs\":[{\"text\":\"본문\"}]}]}"
    );
    let bytes = save(payload).unwrap();
    let entries = consorsoffice_formats::ZipArchiveCodec::unpack(
        &bytes,
        &consorsoffice_formats::ZipSecurityPolicy::default(),
    )
    .unwrap();
    let styles = entries
        .iter()
        .find(|e| e.path == "word/styles.xml")
        .map(|e| String::from_utf8(e.data.clone()).unwrap())
        .unwrap();
    assert!(
        styles.contains("xmlns:eo=\"urn:consorsoffice:wordprocessingml:1\""),
        "{styles}"
    );
    assert!(styles.contains("w:type=\"character\""), "{styles}");
    assert!(styles.contains("w:type=\"linked\""), "{styles}");
    assert!(styles.contains("w:autoRedefine"), "{styles}");
    assert!(styles.contains("eo:scope=\"template\""), "{styles}");
    let block = |name: &str| {
        let marker = format!("<w:name w:val=\"{name}\"/>");
        let tail = styles.split(&marker).nth(1).unwrap_or("");
        tail.split("</w:style>").next().unwrap_or("").to_string()
    };
    assert!(!block("숨김 스타일").contains("w:qFormat"), "{styles}");
    assert!(block("자동 갱신").contains("w:qFormat"), "{styles}");
    assert!(block("연결 스타일").contains("w:qFormat"), "{styles}");

    let json = reopen(&bytes);
    assert!(json.contains("\"styleType\":\"character\""), "{json}");
    assert!(json.contains("\"autoUpdate\":true"), "{json}");
    assert!(json.contains("\"scope\":\"template\""), "{json}");
    assert!(json.contains("\"qFormat\":false"), "{json}");
    assert!(json.contains("\"styleType\":\"linked\""), "{json}");

    for bad in [
        payload.replace("\"styleType\":\"character\"", "\"styleType\":\"table\""),
        payload.replace("\"scope\":\"template\"", "\"scope\":\"global\""),
        payload.replace("\"qFormat\":false", "\"qFormat\":\"no\""),
    ] {
        assert!(save(&bad).is_err(), "{bad}");
    }
}
#[test]
fn style_format_subdialogs_round_trip_through_docx() {
    let payload = concat!(
        "{\"targetFormat\":\"docx\",\"language\":\"en-US\",\"styles\":[",
        "{\"name\":\"서식 번들\",\"tabs\":[{\"pos\":4000,\"align\":\"right\",\"leader\":\"dot\"},{\"pos\":5000,\"align\":\"bar\",\"leader\":\"none\"}],",
        "\"border\":{\"top\":{\"style\":\"single\",\"eighths\":8,\"color\":\"FF0000\",\"space\":4}},",
        "\"shade\":\"FFFF00\",",
        "\"frame\":{\"wrap\":\"around\",\"top\":100,\"bottom\":120,\"left\":140,\"right\":160,\"width\":2000,\"height\":900,\"hAnchor\":\"text\",\"vAnchor\":\"text\",\"hAlign\":\"left\",\"vAlign\":\"top\"},",
        "\"numbering\":{\"kind\":\"ordered\",\"numStyle\":\"decimal\",\"format\":\"%1.\",\"start\":3,\"indentTwips\":720},",
        "\"language\":\"ja-JP\",\"shortcut\":\"Ctrl+Alt+1\",\"underline\":true,\"textFx\":163,\"underlineColor\":\"112233\",",
        "\"textFill\":\"445566\",\"textOutline\":\"778899\",\"textOutlineWidth\":8,\"textShadow\":true,\"textGlow\":\"AABBCC\",\"textReflection\":true}",
        "],\"blocks\":[{\"type\":\"paragraph\",\"runs\":[{\"text\":\"본문\"}]}]}"
    );
    let bytes = save(payload).unwrap();
    let json = reopen(&bytes);
    for needle in [
        "\"tabs\":[{\"pos\":4000,\"align\":\"right\",\"leader\":\"dot\"},{\"pos\":5000,\"align\":\"bar\",\"leader\":\"none\"}]",
        "\"border\":{\"top\":{\"style\":\"single\",\"eighths\":8,\"space\":4,\"color\":\"FF0000\"}}",
        "\"shade\":\"FFFF00\"",
        "\"frame\":{\"wrap\":\"around\",\"top\":100,\"bottom\":120,\"left\":140,\"right\":160,\"hAnchor\":\"text\",\"vAnchor\":\"text\",\"hAlign\":\"left\",\"vAlign\":\"top\",\"width\":2000,\"height\":900}",
        "\"numbering\":{\"kind\":\"ordered\",\"numStyle\":\"decimal\",\"format\":\"%1.\",\"start\":3,\"indentTwips\":720}",
        "\"language\":\"ja-JP\"",
        "\"shortcut\":\"Ctrl+Alt+1\"",
        "\"textFx\":163",
        "\"underlineColor\":\"112233\"",
        "\"textFill\":\"445566\"",
        "\"textOutline\":\"778899\"",
        "\"textOutlineWidth\":8",
        "\"textShadow\":true",
        "\"textGlow\":\"AABBCC\"",
        "\"textReflection\":true",
        "\"language\":\"en-US\"",
    ] {
        assert!(json.contains(needle), "missing {needle} in {json}");
    }
    let entries = consorsoffice_formats::ZipArchiveCodec::unpack(
        &bytes,
        &consorsoffice_formats::ZipSecurityPolicy::default(),
    )
    .unwrap();
    let styles = entries
        .iter()
        .find(|e| e.path == "word/styles.xml")
        .map(|e| String::from_utf8(e.data.clone()).unwrap())
        .unwrap();
    for needle in [
        "<w:framePr",
        "<w:pBdr>",
        "<w:shd w:val=\"clear\"",
        "<w:tabs>",
        "<w:tab w:val=\"bar\" w:pos=\"5000\"/>",
        "eo:shortcut=\"Ctrl+Alt+1\"",
        "eo:numKind=\"ordered\"",
        "<w:lang w:val=\"ja-JP\"",
        "w14:textOutline",
    ] {
        assert!(styles.contains(needle), "missing {needle} in {styles}");
    }
}
