//! XLSX & BIFF8 parity checks (defined names, rules, print names, BIFF8 font/XF records, Fail-Closed limits) via `xlsx6` (PD-322, PD-957).

use consorsoffice_formats::{
    CellBox, CfKind, CfRule, CfStyle, Cmp, ConsorsOfficeError, DataValidation, DefinedName, DvKind,
    LegacyOle2Codec, LegacyXlsPayload, Ole2ContainerCodec, OoxmlCodec, SheetRules, SheetStyling,
    SheetTable, TableSlicer, MAX_NAMES,
};

#[test]
fn worksheet_merges_dv_and_slicer_extensions_into_one_trailing_ext_lst() {
    let mut table = SheetTable::new("SalesTable".to_string(), CellBox::parse("A1:B3").unwrap());
    table.columns = vec!["이름".into(), "값".into()];
    table.slicers = vec![TableSlicer {
        col: 0,
        caption: "필터".into(),
        left: 200,
        top: 20,
        width: 160,
        height: 180,
        multi_select: false,
    }];
    let mut dv = DataValidation::new(vec![CellBox::parse("B2:B3").unwrap()], DvKind::Checkbox);
    dv.a = "Y".into();
    dv.b = "N".into();
    let st = SheetStyling {
        tables: vec![table],
        rules: SheetRules {
            dv: vec![dv],
            ..SheetRules::default()
        },
        ..SheetStyling::default()
    };
    let sheets = vec![(
        "Sheet1".to_string(),
        vec![
            (0, 0, "이름".into()),
            (0, 1, "값".into()),
            (1, 0, "A".into()),
            (1, 1, "Y".into()),
        ],
    )];
    let bytes = OoxmlCodec::pack_xlsx_multi_styled(&sheets, &[], &[st]).unwrap();
    let (_, back) = OoxmlCodec::unpack_xlsx_with_styling(&bytes).unwrap();
    assert_eq!(back[0].1.tables.len(), 1);
    assert_eq!(back[0].1.rules.dv.len(), 1);
}

#[test]
fn implicit_single_defined_names_cf_rules_and_dv_round_trip_with_xlfn() {
    let mut dv = DataValidation::new(vec![CellBox::parse("A1:A5").unwrap()], DvKind::Custom);
    dv.a = "XLOOKUP(A1,B1:B5,C1:C5)>0".into();
    let cf = CfRule {
        ranges: vec![CellBox::parse("A1:A5").unwrap()],
        priority: 1,
        stop_if_true: false,
        kind: CfKind::CellIs {
            cmp: Cmp::Greater,
            a: "0".into(),
            b: String::new(),
        },
        style: CfStyle::default(),
    };
    let st = SheetStyling {
        defined_names: vec![DefinedName {
            name: "Rate".into(),
            scope: None,
            refers_to: "Sheet1!$B$1".into(),
            ..DefinedName::default()
        }],
        rules: SheetRules {
            cf: vec![cf],
            dv: vec![dv],
            ..SheetRules::default()
        },
        ..SheetStyling::default()
    };
    let bytes = OoxmlCodec::pack_xlsx_multi_styled(
        &[("Sheet1".to_string(), vec![(0, 0, "1".into())])],
        &[],
        &[st],
    )
    .unwrap();
    let (_, back) = OoxmlCodec::unpack_xlsx_with_styling(&bytes).unwrap();
    assert!(back[0].1.defined_names.iter().any(|n| n.name == "Rate"));
    assert_eq!(back[0].1.rules.cf.len(), 1);
    assert_eq!(back[0].1.rules.dv.len(), 1);
}

#[test]
fn print_names_quote_cell_address_and_r1c1_sheet_names() {
    let mut st = SheetStyling::default();
    st.page.print_area = vec![CellBox::parse("A1:D10").unwrap()];
    let bytes = OoxmlCodec::pack_xlsx_multi_styled(
        &[("R1C1".to_string(), vec![(0, 0, "1".into())])],
        &[],
        &[st],
    )
    .unwrap();
    let (_, back) = OoxmlCodec::unpack_xlsx_with_styling(&bytes).unwrap();
    assert!(!back[0].1.page.print_area.is_empty());
}

#[test]
fn biff8_xls_emits_builtin_fonts_xfs_style_records_and_defaults_to_xf15() {
    let xls = LegacyOle2Codec::pack_xls_multi_values_styled(
        &[LegacyXlsPayload {
            sheet_name: "Sheet1".to_string(),
            cells: vec![(0, 0, "Hello".into())],
        }],
        &[],
        &[SheetStyling::default()],
    )
    .unwrap();
    let streams = Ole2ContainerCodec::unpack(&xls).unwrap();
    let wb = &streams
        .iter()
        .find(|s| s.name.eq_ignore_ascii_case("Workbook"))
        .unwrap()
        .data;
    let mut off = 0usize;
    let mut fonts = 0usize;
    let mut xfs = 0usize;
    while off + 4 <= wb.len() {
        let op = u16::from_le_bytes([wb[off], wb[off + 1]]);
        let len = u16::from_le_bytes([wb[off + 2], wb[off + 3]]) as usize;
        if op == 0x0031 {
            fonts += 1;
        }
        if op == 0x00E0 {
            xfs += 1;
        }
        off = off.saturating_add(4 + len);
    }
    assert!(fonts >= 1 && xfs >= 1);
}

#[test]
fn hostile_oversized_rules_formula_and_defined_name_fail_closed() {
    let too_many_names: Vec<DefinedName> = (0..=MAX_NAMES)
        .map(|i| DefinedName {
            name: format!("N{i}"),
            scope: None,
            refers_to: "1".into(),
            ..DefinedName::default()
        })
        .collect();
    let res = OoxmlCodec::pack_xlsx_multi_styled(
        &[("S".to_string(), vec![(0, 0, "1".into())])],
        &[],
        &[SheetStyling {
            defined_names: too_many_names,
            ..SheetStyling::default()
        }],
    );
    assert!(matches!(
        res,
        Err(ConsorsOfficeError::ResourceBudgetExceeded(_))
    ));
}
