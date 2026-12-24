//! The hidden state of an XLS sheet follows the worksheet it belongs to, not the position of its `BOUNDSHEET`
//! record: a hidden chart or macro sheet before the worksheets does not take their names or states (PD-209).
//! XLSX keeps the same boundary: macro, chart and dialog sheets are skipped while worksheet-local names keep
//! pointing at the worksheet that owns them.

use consorsoffice_formats::{
    LegacyOle2Codec, LegacyXlsPayload, Ole2ContainerCodec, OoxmlCodec, SheetState, SheetStyling,
    ZipArchiveCodec,
};

const BOUNDSHEET: u16 = 0x0085;

fn payload(name: &str) -> LegacyXlsPayload {
    LegacyXlsPayload {
        sheet_name: name.to_string(),
        cells: vec![(0, 0, name.to_string())],
    }
}

fn state(state: SheetState) -> SheetStyling {
    let mut styling = SheetStyling::default();
    state.apply(&mut styling);
    styling
}

/// A `BOUNDSHEET` record of kind `dt` named `name` with `hs_state`.
fn record(name: &str, dt: u8, hs_state: u8) -> Vec<u8> {
    let units: Vec<u16> = name.encode_utf16().collect();
    let mut out = BOUNDSHEET.to_le_bytes().to_vec();
    out.extend(((8 + units.len() * 2) as u16).to_le_bytes());
    out.extend(0u32.to_le_bytes());
    out.extend([hs_state, dt, units.len() as u8, 1]);
    for unit in units {
        out.extend(unit.to_le_bytes());
    }
    out
}

/// `xls` with `extra` written before its first `BOUNDSHEET`.
fn with_record_before_first_sheet(xls: &[u8], extra: &[u8]) -> Vec<u8> {
    let mut streams = Ole2ContainerCodec::unpack(xls).unwrap();
    let wb = streams
        .iter_mut()
        .find(|s| s.name == "Workbook" || s.name == "Book")
        .unwrap();
    let mut at = 0;
    while at + 4 <= wb.data.len() {
        let opcode = u16::from_le_bytes([wb.data[at], wb.data[at + 1]]);
        let len = u16::from_le_bytes([wb.data[at + 2], wb.data[at + 3]]) as usize;
        if opcode == BOUNDSHEET {
            wb.data.splice(at..at, extra.iter().copied());
            break;
        }
        at += 4 + len;
    }
    let entries: Vec<(String, Vec<u8>)> = streams.into_iter().map(|s| (s.name, s.data)).collect();
    Ole2ContainerCodec::pack(&entries).unwrap()
}

#[test]
fn a_hidden_non_worksheet_before_the_sheets_leaves_their_names_and_states_alone() {
    let sheets = [payload("첫째"), payload("둘째"), payload("셋째")];
    let stylings = [
        state(SheetState::Visible),
        state(SheetState::Hidden),
        state(SheetState::VeryHidden),
    ];
    let xls = LegacyOle2Codec::pack_xls_multi_values_styled(&sheets, &[], &stylings).unwrap();
    let read = |bytes: &[u8]| -> Vec<(String, SheetState)> {
        LegacyOle2Codec::unpack_xls_with_styling(bytes)
            .unwrap()
            .1
            .into_iter()
            .map(|(name, styling)| (name, SheetState::of(&styling)))
            .collect()
    };
    let want = vec![
        ("첫째".to_string(), SheetState::Visible),
        ("둘째".to_string(), SheetState::Hidden),
        ("셋째".to_string(), SheetState::VeryHidden),
    ];
    assert_eq!(read(&xls), want);
    // A hidden chart sheet (dt 2), a macro sheet (dt 1) and a module (dt 6) first.
    for dt in [1u8, 2, 6] {
        let patched = with_record_before_first_sheet(&xls, &record("매크로", dt, 2));
        assert_eq!(read(&patched), want, "dt {dt}");
    }
}

#[test]
fn xlsx_skips_macro_chart_and_dialog_sheets_and_keeps_worksheet_name_scopes() {
    let workbook = r#"<?xml version="1.0"?><workbook xmlns="urn:eo:xlsx" xmlns:r="urn:eo:rel"><sheets><sheet name="매크로" sheetId="1" r:id="rIdM"/><sheet name="첫째" sheetId="2" r:id="rId1"/><sheet name="차트" sheetId="3" r:id="rIdC"/><sheet name="둘째" sheetId="4" r:id="rId2" state="hidden"/></sheets><definedNames><definedName name="MacroScoped" localSheetId="0">매크로!$A$1</definedName><definedName name="FirstCell" localSheetId="1">첫째!$A$1</definedName><definedName name="SecondCell" localSheetId="3">둘째!$A$1</definedName><definedName name="MacroName" function="1">1</definedName></definedNames></workbook>"#;
    let rels = r#"<?xml version="1.0"?><Relationships xmlns="urn:eo:pkgrel"><Relationship Id="rIdM" Type="urn:eo:rel/xlMacrosheet" Target="macrosheets/sheet1.xml"/><Relationship Id="rId1" Type="urn:eo:rel/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rIdC" Type="urn:eo:rel/chartsheet" Target="chartsheets/sheet1.xml"/><Relationship Id="rId2" Type="urn:eo:rel/worksheet" Target="worksheets/sheet2.xml"/></Relationships>"#;
    let worksheet = |cell: &str| {
        format!(
            r#"<?xml version="1.0"?><worksheet xmlns="urn:eo:xlsx"><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>{cell}</t></is></c></row></sheetData></worksheet>"#
        )
    };
    let macro_xml = r#"<?xml version="1.0"?><xm:macrosheet xmlns:xm="urn:eo:macro"><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>RUN</t></is></c></row></sheetData></xm:macrosheet>"#;
    let pkg = ZipArchiveCodec::pack_compressed(&[
        ("xl/workbook.xml".to_string(), workbook.as_bytes().to_vec()),
        ("xl/_rels/workbook.xml.rels".to_string(), rels.as_bytes().to_vec()),
        ("xl/macrosheets/sheet1.xml".to_string(), macro_xml.as_bytes().to_vec()),
        ("xl/worksheets/sheet1.xml".to_string(), worksheet("첫째 값").into_bytes()),
        ("xl/chartsheets/sheet1.xml".to_string(), br#"<?xml version="1.0"?><chartsheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"/>"#.to_vec()),
        ("xl/worksheets/sheet2.xml".to_string(), worksheet("둘째 값").into_bytes()),
    ])
    .expect("pack xlsx fixture");

    let (sheets, stylings) = OoxmlCodec::unpack_xlsx_with_styling(&pkg).expect("xlsx opens");
    assert_eq!(
        sheets
            .iter()
            .map(|(name, cells)| (name.as_str(), cells.as_slice()))
            .collect::<Vec<_>>(),
        vec![
            ("첫째", vec![(0, 0, "첫째 값".to_string())].as_slice()),
            ("둘째", vec![(0, 0, "둘째 값".to_string())].as_slice()),
        ]
    );
    let first = &stylings[0].1;
    let names: Vec<(&str, Option<&str>)> = first
        .defined_names
        .iter()
        .map(|name| (name.name.as_str(), name.scope.as_deref()))
        .collect();
    assert_eq!(
        names,
        vec![("FirstCell", Some("첫째")), ("SecondCell", Some("둘째"))]
    );
    assert_eq!(
        first.names_rejected, 1,
        "the macro-sheet-scoped name is not kept"
    );
    assert_eq!(SheetState::of(&stylings[1].1), SheetState::Hidden);
}
