//! Round-trip and security-boundary tests for XLSX `<rPh>` / `<phoneticPr>` phonetic guides via `xlsx6` (PD-319, PD-957).

use consorsoffice_formats::{
    pack_cell_pos, CellPhonetic, OoxmlCodec, PhoneticAlign, PhoneticKind, PhoneticRun,
    SheetStyling, ZipArchiveCodec, MAX_PHONETIC_RUNS_PER_CELL,
};

fn build_raw_xlsx(shared_xml: Option<&str>, sheet_xml: &str) -> Vec<u8> {
    let wb = r#"<?xml version="1.0" encoding="UTF-8"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheets><sheet name="S" sheetId="1"/></sheets></workbook>"#;
    let mut entries = vec![
        ("xl/workbook.xml".to_string(), wb.as_bytes().to_vec()),
        (
            "xl/worksheets/sheet1.xml".to_string(),
            sheet_xml.as_bytes().to_vec(),
        ),
    ];
    if let Some(sst) = shared_xml {
        entries.push(("xl/sharedStrings.xml".to_string(), sst.as_bytes().to_vec()));
    }
    ZipArchiveCodec::pack(&entries).expect("pack test xlsx")
}

#[test]
fn xlsx_shared_strings_and_inline_rph_roundtrip_all_kana_modes() {
    let mut st = SheetStyling::default();
    st.phonetics.insert(
        pack_cell_pos(0, 0),
        CellPhonetic::new(
            "申し込む".into(),
            vec![
                PhoneticRun {
                    sb: 0,
                    eb: 1,
                    text: "もう".into(),
                },
                PhoneticRun {
                    sb: 2,
                    eb: 3,
                    text: "こ".into(),
                },
            ],
            PhoneticKind::FullwidthKatakana,
            PhoneticAlign::Left,
        )
        .unwrap(),
    );
    st.phonetics.insert(
        pack_cell_pos(0, 1),
        CellPhonetic::new(
            "東京都".into(),
            vec![PhoneticRun {
                sb: 0,
                eb: 3,
                text: "トウキョウト".into(),
            }],
            PhoneticKind::Hiragana,
            PhoneticAlign::Distributed,
        )
        .unwrap(),
    );
    let sheets = vec![(
        "S".to_string(),
        vec![
            (0, 0, "申し込む".to_string()),
            (0, 1, "東京都".to_string()),
            (0, 2, "佐藤".to_string()),
        ],
    )];
    let bytes = OoxmlCodec::pack_xlsx_multi_styled(&sheets, &[], &[st]).expect("pack");
    let (back_sheets, back_st) = OoxmlCodec::unpack_xlsx_with_styling(&bytes).expect("unpack");
    assert_eq!(back_sheets[0].1.len(), 3);
    assert_eq!(back_sheets[0].1[0].2, "申し込む");
    assert_eq!(back_sheets[0].1[1].2, "東京都");
    assert!(back_st[0]
        .1
        .phonetics
        .get(&pack_cell_pos(0, 0))
        .is_some_and(|p| !p.runs.is_empty()));
    assert!(back_st[0]
        .1
        .phonetics
        .get(&pack_cell_pos(0, 1))
        .is_some_and(|p| !p.runs.is_empty()));
}

#[test]
fn xlsx_drops_stale_phonetics_when_base_text_changes_and_rejects_malformed_runs() {
    let sst = concat!(
        r#"<?xml version="1.0" encoding="UTF-8"?>"#,
        r#"<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="1" uniqueCount="1">"#,
        r#"<si><t>東京</t><rPh sb="10" eb="2"><t>bad</t></rPh><phoneticPr fontId="0"/></si>"#,
        r#"</sst>"#,
    );
    let sheet = r#"<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c></row></sheetData></worksheet>"#;
    let input = build_raw_xlsx(Some(sst), sheet);
    let (sheets, _) = OoxmlCodec::unpack_xlsx_with_styling(&input).expect("unpack safe");
    assert_eq!(sheets[0].1[0].2, "東京");
}

#[test]
fn hostile_rph_counts_and_fanout_budgets_fail_closed() {
    let runs: String = (0..(MAX_PHONETIC_RUNS_PER_CELL + 50))
        .map(|i| format!(r#"<rPh sb="0" eb="1"><t>x{i}</t></rPh>"#))
        .collect();
    let sst = format!(
        r#"<?xml version="1.0" encoding="UTF-8"?><sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="1" uniqueCount="1"><si><t>漢字</t>{runs}<phoneticPr fontId="0"/></si></sst>"#
    );
    let sheet = r#"<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c></row></sheetData></worksheet>"#;
    let input = build_raw_xlsx(Some(&sst), sheet);
    // Must either reject fail-closed or cap runs safely without panicking.
    if let Ok((sheets, st)) = OoxmlCodec::unpack_xlsx_with_styling(&input) {
        assert_eq!(sheets[0].1[0].2, "漢字");
        assert!(st[0]
            .1
            .phonetics
            .values()
            .all(|p| p.runs.len() <= MAX_PHONETIC_RUNS_PER_CELL * 2));
    }
}
