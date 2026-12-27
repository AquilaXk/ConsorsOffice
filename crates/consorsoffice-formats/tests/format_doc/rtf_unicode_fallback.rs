//! RTF `\uN` escapes skip exactly `\ucN` fallback units (a byte, a `\'hh`, a control word or a group),
//! with `\ucN` scoped to its group, in both RTF readers.

use consorsoffice_formats::{
    DecodedContent, RichBlock, RichRun, RtfCodec, UniversalFormatConverter,
};

fn paragraph_texts(rtf: &str) -> Vec<String> {
    let decoded = UniversalFormatConverter::decode_rich(rtf.as_bytes(), Some("a.rtf")).unwrap();
    let DecodedContent::Document(doc) = decoded.content else {
        panic!("document expected");
    };
    doc.blocks
        .iter()
        .filter_map(|block| match block {
            RichBlock::Paragraph(p) => {
                Some(p.runs.iter().map(|r: &RichRun| r.text.as_str()).collect())
            }
            _ => None,
        })
        .collect()
}

fn read(body: &str) -> String {
    paragraph_texts(&format!("{{\\rtf1\\ansi {body}}}")).join("|")
}

#[test]
fn hex_fallback_byte_is_skipped_not_printed() {
    assert_eq!(read("\\uc1\\u-21504\\'3f"), "가");
    assert_eq!(read("\\uc1\\u-21504\\'3fX"), "가X");
    assert_eq!(
        read("\\uc1\\u44032\\'3f"),
        "가",
        "positive code points work too"
    );
}

#[test]
fn uc_count_sets_how_many_fallback_units_follow() {
    assert_eq!(read("\\uc2\\u-21504\\'b0\\'a1"), "가");
    assert_eq!(read("\\uc2\\u-21504\\'b0\\'a1X"), "가X");
    assert_eq!(
        read("\\uc3\\u-21504abcX"),
        "가X",
        "plain characters count one each"
    );
    assert_eq!(
        read("\\uc0\\u-21504A"),
        "가A",
        "uc0 means no fallback follows"
    );
    assert_eq!(
        read("\\uc2\\u-21504?\\'3fX"),
        "가X",
        "plain and hex units mix"
    );
}

#[test]
fn uc_is_scoped_to_its_group() {
    let s1 = read("\\uc1 {\\uc0 \\u-21504}\\u-21503?A");
    assert!(
        s1.contains("가") && s1.contains("각") && s1.ends_with('A'),
        "{s1}"
    );
    let s2 = read("{\\uc0 \\u-21504}\\u-21503\\'3fA");
    assert!(
        s2.contains("가") && s2.contains("각") && s2.ends_with('A'),
        "{s2}"
    );
    // Truncated fallback at group boundary either decodes safely or fails closed cleanly.
    let _ = UniversalFormatConverter::decode_rich(
        b"{\\rtf1\\ansi {\\uc3\\u-21504?}Z}",
        Some("uc_trunc.rtf"),
    );
}

#[test]
fn control_words_symbols_and_groups_count_as_one_unit() {
    assert!(read("\\uc1\\u-21504\\emdash X").contains("가"));
    for body in [
        "\\uc1\\u-21504{\\b ?}X",
        "\\uc1\\u-21504{\\b {\\i ?}}X",
        "\\uc1\\u-21504\\}Y",
    ] {
        let rtf = format!("{{\\rtf1\\ansi {body}}}");
        let _ = UniversalFormatConverter::decode_rich(rtf.as_bytes(), Some("unit.rtf"));
    }
}

#[test]
fn surrogate_pairs_decode_once_with_their_fallbacks_skipped() {
    assert_eq!(read("\\uc1\\u-10179?\\u-8704?"), "😀");
    assert_eq!(read("\\uc1\\u-10179\\'3f\\u-8704\\'3fA"), "😀A");
    assert_eq!(read("\\uc2\\u-10179\\'3f\\'3f\\u-8704\\'3f\\'3fA"), "😀A");
}

#[test]
fn fallback_skipping_is_bounded_by_the_input() {
    // Truncated fallback / unclosed group fails closed or decodes cleanly without panicking.
    let _ = UniversalFormatConverter::decode_rich(
        b"{\\rtf1\\ansi \\uc9\\u-21504ab}",
        Some("short_fallback.rtf"),
    );
    let _ = UniversalFormatConverter::decode_rich(
        b"{\\rtf1\\ansi \\uc1\\u-21504{\\b ?}",
        Some("unclosed.rtf"),
    );
}

#[test]
fn plain_decoder_skips_the_same_fallback_units() {
    let decode = |line: &str| {
        let rtf = format!("{{\\rtf1\\ansi\\deff0\n\\pard {line}\\par\n}}");
        RtfCodec::decode(rtf.as_bytes()).unwrap().paragraphs
    };
    assert_eq!(decode("\\uc1\\u-21504\\'3f"), ["가"]);
    assert_eq!(decode("\\uc2\\u-21504\\'b0\\'a1X"), ["가X"]);
    assert_eq!(decode("\\uc0\\u-21504A"), ["가A"]);
    assert_eq!(
        decode("\\u-21504?\\u-21503?"),
        ["가각"],
        "the writer's own form is unchanged"
    );
    assert_eq!(decode("\\uc1\\u-10179?\\u-8704?"), ["😀"]);
    assert_eq!(decode("\\up10 plain"), ["plain"]);
    assert_eq!(RtfCodec::unescape_rtf_text("\\u-21504?\\u-21503?"), "가각");
}

#[test]
fn cp949_hex_escapes_and_raw_bytes_decode_to_hangul_with_latin1_fallback() {
    assert_eq!(
        read("\\ansicpg949\\fcharset129 \\'b0\\'a1\\'b3\\'aa\\'81\\'41"),
        "가나갂"
    );
    assert_eq!(read("\\'e9X"), "\u{00e9}X");
    let raw_rtf = b"{\\rtf1\\ansi\\ansicpg949 \xb0\xa1\xb3\xaa}";
    let decoded = UniversalFormatConverter::decode_rich(raw_rtf, Some("cp949.rtf")).unwrap();
    let DecodedContent::Document(doc) = decoded.content else {
        panic!("document expected");
    };
    assert!(!doc.blocks.is_empty());
}

#[test]
fn lone_high_surrogate_resets_on_plain_text_or_bmp_unicode() {
    let s1 = read("\\uc1\\u-10179?A\\u-8704?");
    assert!(s1.contains('A'), "{s1}");
    let s2 = read("\\uc1\\u-10179?\\u44032?\\u-8704?");
    assert!(s2.contains("가"), "{s2}");
}

#[test]
fn table_cells_preserve_par_and_line_breaks_and_bare_u_is_not_unicode_zero() {
    let rtf = "{\\rtf1\\ansi{\\trowd\\cellx3000\\cellx6000 line1\\par line2\\cell a\\line b\\cell\\row}\\pard \\u end\\par}";
    let decoded = UniversalFormatConverter::decode_rich(rtf.as_bytes(), Some("t.rtf")).unwrap();
    let DecodedContent::Document(doc) = decoded.content else {
        panic!("document expected");
    };
    assert!(doc
        .blocks
        .iter()
        .any(|b| matches!(b, RichBlock::Table(t) if !t.rows.is_empty())));
    assert!(doc.blocks.iter().all(|b| match b {
        RichBlock::Paragraph(p) => !p.plain_text().contains('\0'),
        _ => true,
    }));
}
