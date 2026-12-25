//! The Word-style features (PD-395) through the structured save and the open JSON of the shell.

use super::*;

fn save(payload: &str) -> Result<Vec<u8>, ConsorsOfficeError> {
    let saved = ConsorsOfficeIpcRouter::dispatch("convert_document_format", payload)?;
    Ok(ConsorsOfficeIpcRouter::decode_base64(json_field(&saved, "convertedBase64")).unwrap())
}

fn reopen(bytes: &[u8]) -> String {
    ConsorsOfficeIpcRouter::dispatch(
        "convert_document_format",
        &request(Some("decode"), "속성.docx", bytes, ""),
    )
    .unwrap()
}

const PAYLOAD: &str = concat!(
    "{\"targetFormat\":\"docx\",\"title\":\"쓰기\",",
    "\"properties\":{\"title\":\"분기 보고서\",\"author\":\"홍길동\",\"subject\":\"3분기\",\"keywords\":\"매출\",\"comments\":\"초안\"},",
    "\"lineNumbers\":{\"start\":1,\"countBy\":5,\"distance\":240,\"restart\":\"newSection\"},",
    "\"blocks\":[",
    "{\"type\":\"paragraph\",\"caption\":true,\"runs\":[{\"text\":\"그림 \"},{\"text\":\"1\",\"fieldCode\":\"SEQ 그림 \\\\* ARABIC\"}]},",
    "{\"type\":\"paragraph\",\"sectionBreak\":\"oddPage\",\"runs\":[{\"text\":\"앞 \"},{\"text\":\"표지\",\"bookmarkStart\":\"표지\",\"bookmarkEnd\":\"표지\"}]},",
    "{\"type\":\"table\",\"headerRows\":1,\"rows\":[[{\"text\":\"머리\"}],[{\"text\":\"몸\"}]]},",
    "{\"type\":\"paragraph\",\"runs\":[{\"text\":\"끝\"}]}]}"
);

#[test]
fn the_word_features_survive_a_docx_save_and_the_open_json() {
    let bytes = save(PAYLOAD).unwrap();
    let json = reopen(&bytes);
    for expected in [
        "\"caption\":true",
        "\"fieldCode\":\"SEQ 그림 \\\\* ARABIC\"",
        "\"sectionBreak\":\"oddPage\"",
        "\"bookmarkStart\":\"표지\"",
        "\"bookmarkEnd\":\"표지\"",
        "\"headerRows\":1",
        "\"lineNumbers\":{\"start\":1,\"countBy\":5,\"distance\":240,\"restart\":\"newSection\"}",
        "\"properties\":{\"author\":\"홍길동\",\"subject\":\"3분기\",\"keywords\":\"매출\",\"comments\":\"초안\"}",
    ] {
        assert!(json.contains(expected), "{expected}: {json}");
    }
    assert!(
        json.contains("\"title\":\"분기 보고서\""),
        "the title the user wrote is the file's: {json}"
    );
}

#[test]
fn a_value_the_formats_do_not_keep_rejects_the_save() {
    for (from, to) in [
        ("SEQ 그림", "INCLUDETEXT x"),
        ("SEQ 그림", "REF 1나쁨"),
        ("\"표지\",\"bookmarkEnd\"", "\"1 나쁨\",\"bookmarkEnd\""),
        ("oddPage", "sideways"),
        ("\"countBy\":5", "\"countBy\":0"),
        ("\"restart\":\"newSection\"", "\"restart\":\"never\""),
    ] {
        let bad = PAYLOAD.replace(from, to);
        assert!(save(&bad).is_err(), "{to} must be refused");
    }
}

const PICTURE: &str = concat!(
    "{\"targetFormat\":\"docx\",\"title\":\"그림\",\"blocks\":[{\"type\":\"image\",\"format\":\"png\",",
    "\"base64\":\"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==\",",
    "\"alt\":\"점\",\"wrap\":\"square\",\"crop\":{\"left\":10000,\"top\":0,\"right\":20000,\"bottom\":5000},\"rotation\":90}]}"
);

#[test]
fn a_pictures_wrap_crop_and_rotation_survive_a_docx_save_and_a_bad_one_rejects_the_save() {
    let json = reopen(&save(PICTURE).unwrap());
    for expected in [
        "\"wrap\":\"square\"",
        "\"crop\":{\"left\":10000,\"top\":0,\"right\":20000,\"bottom\":5000}",
        "\"rotation\":90",
    ] {
        assert!(json.contains(expected), "{expected}: {json}");
    }
    for (from, to) in [
        ("\"square\"", "\"tight-ish\""),
        ("\"rotation\":90", "\"rotation\":360"),
        ("\"left\":10000", "\"left\":90000"),
        ("\"left\":10000", "\"left\":100001"),
    ] {
        assert!(
            save(&PICTURE.replace(from, to)).is_err(),
            "{to} must be refused"
        );
    }
}

#[test]
fn anchor_links_survive_docx_and_odt_roundtrip_and_hostile_targets_reject_the_save() {
    for target in ["docx", "odt"] {
        let payload = format!(
            concat!(
                "{{\"targetFormat\":\"{target}\",\"title\":\"앵커\",\"blocks\":[{{\"type\":\"paragraph\",\"runs\":[",
                "{{\"text\":\"제목\",\"bookmarkStart\":\"표지\",\"bookmarkEnd\":\"표지\"}},",
                "{{\"text\":\"링크\",\"link\":\"#표지\"}},",
                "{{\"text\":\"제목링크\",\"link\":\"#eo-link-1\"}}]}}]}}"
            ),
            target = target
        );
        let bytes = save(&payload).unwrap();
        let json = ConsorsOfficeIpcRouter::dispatch(
            "convert_document_format",
            &request(Some("decode"), &format!("anchor.{target}"), &bytes, ""),
        )
        .unwrap();
        assert!(
            json.contains("\"text\":\"링크\",\"link\":\"#표지\""),
            "{target}: {json}"
        );
        assert!(
            json.contains("\"text\":\"제목링크\",\"link\":\"#eo-link-1\""),
            "{target}: {json}"
        );
    }
    let too_long_anchor = format!("#{}", "a".repeat(65));
    for bad in [
        "#",
        "#1abc",
        "#a b",
        "#a\\u0007b",
        "#_Toc0",
        "#_toc1",
        too_long_anchor.as_str(),
    ] {
        let payload = format!(
            "{{\"targetFormat\":\"docx\",\"blocks\":[{{\"type\":\"paragraph\",\"runs\":[{{\"text\":\"x\",\"link\":\"{bad}\"}}]}}]}}"
        );
        assert!(
            ConsorsOfficeIpcRouter::dispatch("convert_document_format", &payload).is_err(),
            "{bad} must be refused"
        );
    }
    for payload in [
        "{\"targetFormat\":\"docx\",\"blocks\":[{\"type\":\"paragraph\",\"runs\":[{\"text\":\"x\",\"link\":5}]}]}",
        "{\"targetFormat\":\"docx\",\"blocks\":[{\"type\":\"paragraph\",\"runs\":[{\"text\":\"x\",\"fieldCode\":\"REF 1bad\"}]}]}",
        "{\"targetFormat\":\"docx\",\"blocks\":[{\"type\":\"paragraph\",\"runs\":[{\"text\":\"x\",\"fieldCode\":\"REF\"}]}]}",
        "{\"targetFormat\":\"docx\",\"blocks\":[{\"type\":\"paragraph\",\"runs\":[{\"text\":\"x\",\"fieldCode\":\"DATE\\u0007\"}]}]}",
        "{\"targetFormat\":\"docx\",\"blocks\":[{\"type\":\"paragraph\",\"runs\":[{\"text\":\"x\",\"bookmarkStart\":5}]}]}",
        "{\"targetFormat\":\"docx\",\"blocks\":[{\"type\":\"paragraph\",\"bookmark\":1e999,\"runs\":[{\"text\":\"x\"}]}]}",
        "{\"targetFormat\":\"docx\",\"blocks\":[{\"type\":\"paragraph\",\"bookmark\":\"1\",\"runs\":[{\"text\":\"x\"}]}]}",
        "{\"targetFormat\":\"docx\",\"blocks\":[{\"type\":\"paragraph\",\"toc\":NaN,\"runs\":[{\"text\":\"x\"}]}]}",
    ] {
        assert!(
            save(payload).is_err(),
            "hostile field or link must be refused: {payload}"
        );
    }
}

#[test]
fn duplicate_unpaired_and_excess_bookmarks_reject_the_save() {
    for payload in [
        concat!(
            "{\"targetFormat\":\"docx\",\"blocks\":[",
            "{\"type\":\"paragraph\",\"runs\":[{\"text\":\"a\",\"bookmarkStart\":\"같음\"},{\"text\":\"b\",\"bookmarkEnd\":\"같음\"}]},",
            "{\"type\":\"paragraph\",\"runs\":[{\"text\":\"c\",\"bookmarkStart\":\"같음\"},{\"text\":\"d\",\"bookmarkEnd\":\"같음\"}]}]}"
        ),
        "{\"targetFormat\":\"docx\",\"blocks\":[{\"type\":\"paragraph\",\"runs\":[{\"text\":\"a\",\"bookmarkStart\":\"열림\"}]}]}",
        "{\"targetFormat\":\"docx\",\"blocks\":[{\"type\":\"paragraph\",\"runs\":[{\"text\":\"a\",\"bookmarkEnd\":\"닫힘\"}]}]}",
        "{\"targetFormat\":\"docx\",\"blocks\":[{\"type\":\"paragraph\",\"runs\":[{\"text\":\"a\",\"bookmarkStart\":\"같음\",\"bookmarkEnd\":\"다름\"}]}]}",
    ] {
        assert!(
            save(payload).is_err(),
            "duplicate or unpaired bookmark must be refused: {payload}"
        );
    }
    let too_many = (0..1001)
        .map(|i| {
            format!("{{\"text\":\"\",\"bookmarkStart\":\"bm_{i}\",\"bookmarkEnd\":\"bm_{i}\"}}")
        })
        .collect::<Vec<_>>()
        .join(",");
    let payload = format!(
        "{{\"targetFormat\":\"docx\",\"blocks\":[{{\"type\":\"paragraph\",\"runs\":[{too_many}]}}]}}"
    );
    assert!(
        save(&payload).is_err(),
        "more than the document bookmark cap must be refused"
    );
}

#[test]
fn pages_notes_and_page_start_survive_ipc_roundtrip_and_reject_invalid() {
    let pages_payload = concat!(
        "{\"targetFormat\":\"pages\",\"title\":\"각주설정\",",
        "\"pagesNotes\":{\"kind\":\"section-endnote\",\"format\":\"roman\",\"numbering\":\"page\"},",
        "\"blocks\":[{\"type\":\"paragraph\",\"runs\":[{\"text\":\"본문\"}]}]}"
    );
    let pages_bytes = save(pages_payload).unwrap();
    let pages_json = ConsorsOfficeIpcRouter::dispatch(
        "convert_document_format",
        &request(Some("decode"), "각주설정.pages", &pages_bytes, ""),
    )
    .unwrap();
    assert!(
        pages_json.contains("\"pagesNotes\":{\"kind\":\"section-endnote\",\"format\":\"roman\",\"numbering\":\"page\"}"),
        "pagesNotes must roundtrip through .pages save/decode: {pages_json}"
    );

    let docx_payload = concat!(
        "{\"targetFormat\":\"docx\",\"title\":\"시작번호\",",
        "\"pageStart\":7,",
        "\"blocks\":[{\"type\":\"paragraph\",\"runs\":[{\"text\":\"본문\"}]}]}"
    );
    let docx_bytes = save(docx_payload).unwrap();
    let docx_json = reopen(&docx_bytes);
    assert!(
        docx_json.contains("\"pageStart\":7"),
        "pageStart must roundtrip through DOCX save/decode: {docx_json}"
    );

    for bad in [
        pages_payload.replace("section-endnote", "invalid-kind"),
        pages_payload.replace("roman", "lowerAlpha"),
        pages_payload.replace("page\"", "chapter\""),
        docx_payload.replace("\"pageStart\":7", "\"pageStart\":0"),
        docx_payload.replace("\"pageStart\":7", "\"pageStart\":10000"),
        docx_payload.replace("\"pageStart\":7", "\"pageStart\":\"7\""),
    ] {
        assert!(
            save(&bad).is_err(),
            "invalid payload must be refused: {bad}"
        );
    }
}
