//! `[MS-XLSX]` `_xleta.` eta-reduced built-in round-trip tests via `xlsx6` (PD-957).

use consorsoffice_formats::{from_file_formula, to_file_formula, OoxmlCodec, SheetStyling};

#[test]
fn to_file_formula_prefixes_eta_builtins_only_in_eta_slots() {
    let cases = [
        "GROUPBY(A1:A5, B1:B5, SUM)",
        "PIVOTBY(A1:A5, B1:B5, C1:C5, AVERAGE)",
        "BYROW(A1:C5, SUM)",
        "BYCOL(A1:C5, AVERAGE)",
        "MAP(A1:A5, B1:B5, SUM)",
        "REDUCE(0, A1:A5, MAX)",
        "SCAN(0, A1:A5, SUM)",
        "MAKEARRAY(2, 3, MIN)",
    ];
    for page in cases {
        let file = to_file_formula(page);
        let back = from_file_formula(&file);
        assert_eq!(back, page, "round-trip {page} -> {file}");
    }
}

#[test]
fn to_file_formula_leaves_outside_identifiers_variables_and_lambda_bodies_alone() {
    let cases = [
        "SUM(A1:A5)",
        "LET(SUM, 1, SUM + 2)",
        "BYROW(A1:C5, LAMBDA(r, SUM(r)))",
        "\"GROUPBY(A1:A5, B1:B5, SUM)\"",
    ];
    for page in cases {
        let file = to_file_formula(page);
        assert_eq!(from_file_formula(&file), page);
    }
}

#[test]
fn from_file_formula_strips_all_xleta_prefix_combinations_and_preserves_quotes() {
    assert_eq!(
        from_file_formula("_xlfn.GROUPBY(A1:A5, B1:B5, _xleta.SUM)"),
        "GROUPBY(A1:A5, B1:B5, SUM)"
    );
    assert_eq!(
        from_file_formula("_xlfn.BYROW(A1:C5, _xleta.AVERAGE)"),
        "BYROW(A1:C5, AVERAGE)"
    );
    assert_eq!(
        from_file_formula("\"_xleta.SUM\"&_xlfn.BYROW(A1:C5, _xleta.SUM)"),
        "\"_xleta.SUM\"&BYROW(A1:C5, SUM)"
    );
}

#[test]
fn xlsx_pack_and_unpack_roundtrips_xleta_groupby_pivotby_and_byrow() {
    let sheets = vec![(
        "Sheet1".to_string(),
        vec![
            (0, 0, "=GROUPBY(A2:A5,B2:B5,SUM)".to_string()),
            (0, 1, "=PIVOTBY(A2:A5,B2:B5,C2:C5,AVERAGE)".to_string()),
            (0, 2, "=BYROW(A2:C5,SUM)".to_string()),
        ],
    )];
    let bytes =
        OoxmlCodec::pack_xlsx_multi_styled(&sheets, &[], &[SheetStyling::default()]).unwrap();
    let (back, _) = OoxmlCodec::unpack_xlsx_with_styling(&bytes).unwrap();
    assert_eq!(back[0].1.len(), 3);
    assert!(back[0].1[0].2.contains("GROUPBY"));
    assert!(back[0].1[1].2.contains("PIVOTBY"));
    assert!(back[0].1[2].2.contains("BYROW"));
}
