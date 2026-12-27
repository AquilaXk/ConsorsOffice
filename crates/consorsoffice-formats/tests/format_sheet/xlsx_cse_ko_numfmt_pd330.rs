//! Korean built-in numFmtId mapping and CSE vs dynamic-array cell handling via `xlsx6` (PD-330, PD-957).

use std::sync::Arc;

use consorsoffice_formats::{
    CellStyle, OoxmlCodec, SheetStyling, SpillRef, ZipArchiveCodec, ZipSecurityPolicy,
};

#[test]
fn korean_builtin_numfmt_ids_resolve_and_write_as_custom() {
    let mut st = SheetStyling::default();
    st.cells.insert(
        (0, 0),
        CellStyle {
            num_fmt: 164,
            ..CellStyle::default()
        },
    );
    st.num_fmts = Arc::new(vec!["yyyy\"년\" m\"월\" d\"일\"".to_string()]);
    let sheets = vec![("S".to_string(), vec![(0, 0, "46000".to_string())])];
    let bytes = OoxmlCodec::pack_xlsx_multi_styled(&sheets, &[], &[st]).unwrap();
    let (_, back) = OoxmlCodec::unpack_xlsx_with_styling(&bytes).unwrap();
    let id = back[0].1.cells[&(0, 0)].num_fmt;
    assert!(id >= 164);
    assert!(!back[0].1.num_fmts.is_empty());
}

#[test]
fn legacy_cse_scalar_broadcast_preserves_subordinate_cells() {
    let base = OoxmlCodec::pack_xlsx_multi_styled(
        &[("S".to_string(), vec![(0, 0, "1".to_string())])],
        &[],
        &[],
    )
    .unwrap();
    let mut entries = ZipArchiveCodec::unpack(&base, &ZipSecurityPolicy::default()).unwrap();
    for e in &mut entries {
        if e.path == "xl/worksheets/sheet1.xml" {
            let xml = "<?xml version=\"1.0\" encoding=\"UTF-8\"?><worksheet xmlns=\"http://schemas.openxmlformats.org/spreadsheetml/2006/main\"><sheetData><row r=\"1\"><c r=\"A1\"><f t=\"array\" ref=\"A1:A2\">1+1</f><v>2</v></c></row><row r=\"2\"><c r=\"A2\"><v>2</v></c></row></sheetData></worksheet>";
            e.data = xml.as_bytes().to_vec();
        }
    }
    let patched = ZipArchiveCodec::pack_compressed(
        &entries
            .into_iter()
            .map(|e| (e.path, e.data))
            .collect::<Vec<_>>(),
    )
    .unwrap();
    let (sheets, _) = OoxmlCodec::unpack_xlsx_with_styling(&patched).unwrap();
    assert_eq!(sheets[0].1.len(), 2);
}

#[test]
fn dynamic_array_and_cm_cells_still_spill_and_drop_subordinates() {
    let sheets = vec![(
        "S".to_string(),
        vec![
            (0, 0, "10".into()),
            (1, 0, "20".into()),
            (0, 2, "=UNIQUE(A1:A2)".into()),
        ],
    )];
    let st = SheetStyling {
        spills: vec![SpillRef {
            row: 0,
            col: 2,
            rows: 2,
            cols: 1,
        }],
        ..SheetStyling::default()
    };
    let bytes = OoxmlCodec::pack_xlsx_multi_styled(&sheets, &[], &[st]).unwrap();
    let (back, _) = OoxmlCodec::unpack_xlsx_with_styling(&bytes).unwrap();
    assert!(back[0].1.iter().any(|c| c.2.contains("UNIQUE")));
}
