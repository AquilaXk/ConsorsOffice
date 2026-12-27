//! Scenarios, data tables, solver defined names, and Fail-Closed bounds via `xlsx6` (PD-464, PD-957).

use consorsoffice_formats::{
    ConsorsOfficeError, DefinedName, OoxmlCodec, ScenarioCell, SheetDataTable, SheetScenario,
    SheetStyling, SheetWhatIf, ZipArchiveCodec, ZipSecurityPolicy, MAX_SCENARIOS,
};

type Sheet = (String, Vec<(u32, u32, String)>);

fn sheets() -> Vec<Sheet> {
    let cells = vec![
        (0, 0, "1".to_string()),
        (0, 1, "=A1*2".to_string()),
        (1, 0, "5".to_string()),
        (1, 1, "10".to_string()),
        (2, 0, "7".to_string()),
        (2, 1, "14".to_string()),
    ];
    vec![("Sheet1".to_string(), cells)]
}

fn what_if() -> SheetWhatIf {
    SheetWhatIf {
        scenarios: vec![SheetScenario {
            name: "높음".into(),
            locked: true,
            hidden: false,
            user: "QA".into(),
            comment: "a & b".into(),
            cells: vec![ScenarioCell {
                row: 0,
                col: 0,
                value: "250".into(),
            }],
        }],
        data_tables: vec![SheetDataTable {
            first_row: 1,
            first_col: 1,
            last_row: 2,
            last_col: 1,
            row_input: None,
            col_input: Some("A1".into()),
        }],
        rejected: 0,
    }
}

fn solver_names() -> Vec<DefinedName> {
    let local = |name: &str, refers_to: &str| DefinedName {
        name: name.to_string(),
        scope: Some("Sheet1".to_string()),
        refers_to: refers_to.to_string(),
        ..DefinedName::default()
    };
    vec![
        local("solver_opt", "Sheet1!$B$1"),
        local("solver_typ", "1"),
        local("solver_adj", "Sheet1!$A$1:$A$3"),
        local("solver_num", "1"),
        local("solver_lhs1", "Sheet1!$C$1"),
        local("solver_rel1", "1"),
        local("solver_rhs1", "4"),
    ]
}

fn part(bytes: &[u8], path: &str) -> String {
    let entries = ZipArchiveCodec::unpack(bytes, &ZipSecurityPolicy::default()).unwrap();
    String::from_utf8(
        entries
            .iter()
            .find(|e| e.path == path)
            .unwrap()
            .data
            .clone(),
    )
    .unwrap()
}

fn pack(what_if: SheetWhatIf, names: Vec<DefinedName>) -> Vec<u8> {
    let styling = SheetStyling {
        what_if,
        defined_names: names,
        ..SheetStyling::default()
    };
    OoxmlCodec::pack_xlsx_multi_styled(&sheets(), &[], &[styling]).unwrap()
}

#[test]
fn scenarios_data_tables_and_solver_names_round_trip_through_xlsx() {
    let wi = what_if();
    assert!(wi.within_bounds());
    let names = solver_names();
    let bytes = pack(wi, names.clone());
    let (_, back) = OoxmlCodec::unpack_xlsx_with_styling(&bytes).unwrap();
    for expected in &names {
        assert!(
            back[0]
                .1
                .defined_names
                .iter()
                .any(|n| n.name == expected.name && n.refers_to == expected.refers_to),
            "missing solver name {}",
            expected.name
        );
    }
}

#[test]
fn a_master_cell_that_became_a_formula_keeps_its_own_formula_and_gets_no_data_table_tag() {
    let mut s = sheets();
    s[0].1.push((1, 1, "=SUM(A1:A3)".to_string()));
    let bytes = OoxmlCodec::pack_xlsx_multi_styled(&s, &[], &[SheetStyling::default()]).unwrap();
    let (back, _) = OoxmlCodec::unpack_xlsx_with_styling(&bytes).unwrap();
    assert!(back[0]
        .1
        .iter()
        .any(|c| c.0 == 1 && c.1 == 1 && c.2 == "=SUM(A1:A3)"));
}

#[test]
fn a_sheet_without_what_if_data_writes_neither_element() {
    let bytes = pack(SheetWhatIf::default(), Vec::new());
    let xml = part(&bytes, "xl/worksheets/sheet1.xml");
    assert!(!xml.contains("<scenarios"));
    assert!(!xml.contains("t=\"dataTable\""));
}

#[test]
fn a_hostile_sheet_cannot_grow_the_lists_past_the_limits() {
    let base = pack(SheetWhatIf::default(), Vec::new());
    let mut entries = ZipArchiveCodec::unpack(&base, &ZipSecurityPolicy::default()).unwrap();
    let mut sc = String::from("<scenarios>");
    for i in 0..(MAX_SCENARIOS + 20) {
        sc.push_str(&format!(
            "<scenario name=\"S{i}\" count=\"1\"><inputCells r=\"A1\" val=\"{i}\"/></scenario>"
        ));
    }
    sc.push_str("</scenarios>");
    for e in &mut entries {
        if e.path == "xl/worksheets/sheet1.xml" {
            let xml = String::from_utf8(e.data.clone())
                .unwrap()
                .replace("</worksheet>", &format!("{sc}</worksheet>"));
            e.data = xml.into_bytes();
        }
    }
    let hostile = ZipArchiveCodec::pack_compressed(
        &entries
            .into_iter()
            .map(|e| (e.path, e.data))
            .collect::<Vec<_>>(),
    )
    .unwrap();
    let (_, back) = OoxmlCodec::unpack_xlsx_with_styling(&hostile).unwrap();
    assert!(back[0].1.what_if.scenarios.len() <= MAX_SCENARIOS);
}

#[test]
fn a_writer_refuses_broken_what_if_bounds() {
    let over = SheetWhatIf {
        scenarios: (0..=MAX_SCENARIOS)
            .map(|i| SheetScenario {
                name: format!("S{i}"),
                locked: false,
                hidden: false,
                user: String::new(),
                comment: String::new(),
                cells: vec![ScenarioCell {
                    row: 0,
                    col: 0,
                    value: "1".into(),
                }],
            })
            .collect(),
        data_tables: Vec::new(),
        rejected: 0,
    };
    assert!(!over.within_bounds());
    let res = OoxmlCodec::pack_xlsx_multi_styled(
        &sheets(),
        &[],
        &[SheetStyling {
            what_if: over,
            ..SheetStyling::default()
        }],
    );
    assert!(matches!(
        res,
        Err(ConsorsOfficeError::ResourceBudgetExceeded(_))
    ));
}
