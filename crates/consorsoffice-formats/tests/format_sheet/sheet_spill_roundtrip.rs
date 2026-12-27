//! Dynamic array (spill) formulas, future prefixes, and Fail-Closed bounds via `xlsx6` (PD-957).

use consorsoffice_formats::{
    spills_within_bounds, ConsorsOfficeError, OdfCodec, OdsUnpacked, OoxmlCodec, SheetStyling,
    SpillRef, XlsxCachedValue, XlsxFormulaCache, ZipArchiveCodec, ZipSecurityPolicy,
};

fn spill_sheets() -> Vec<OdsUnpacked> {
    vec![(
        "Sheet1".to_string(),
        vec![
            (0, 0, "10".into()),
            (1, 0, "20".into()),
            (2, 0, "10".into()),
            (0, 2, "=UNIQUE(A1:A3)".into()),
        ],
    )]
}

#[test]
fn xlsx_writes_a_dynamic_array_formula_and_reads_it_back_as_a_spill() {
    let mut cache = XlsxFormulaCache::new();
    cache.insert((0, 2), XlsxCachedValue::Number(10.0));
    let styling = SheetStyling {
        spills: vec![SpillRef {
            row: 0,
            col: 2,
            rows: 2,
            cols: 1,
        }],
        ..SheetStyling::default()
    };
    let bytes = OoxmlCodec::pack_xlsx_multi_styled(&spill_sheets(), &[cache], &[styling]).unwrap();
    let (back, _) = OoxmlCodec::unpack_xlsx_with_styling(&bytes).unwrap();
    let f = back[0]
        .1
        .iter()
        .find(|c| c.0 == 0 && c.1 == 2)
        .map(|c| c.2.as_str())
        .unwrap();
    assert!(f.contains("UNIQUE"), "{f}");
}

#[test]
fn a_file_of_another_program_with_prefixed_names_reads_as_page_formulas() {
    let base = OoxmlCodec::pack_xlsx_multi_styled(
        &[("S".to_string(), vec![(0, 0, "=1+1".to_string())])],
        &[],
        &[],
    )
    .unwrap();
    let mut entries = ZipArchiveCodec::unpack(&base, &ZipSecurityPolicy::default()).unwrap();
    for e in &mut entries {
        if e.path == "xl/worksheets/sheet1.xml" {
            let xml = String::from_utf8(e.data.clone()).unwrap().replace(
                "<f>1+1</f>",
                "<f>_xlfn.LET(_xlpm.x,1,_xlfn.UNIQUE(A1:A3))</f>",
            );
            e.data = xml.into_bytes();
        }
    }
    let patched = ZipArchiveCodec::pack_compressed(
        &entries
            .into_iter()
            .map(|e| (e.path, e.data))
            .collect::<Vec<_>>(),
    )
    .unwrap();
    let (back, _) = OoxmlCodec::unpack_xlsx_with_styling(&patched).unwrap();
    let f = &back[0].1[0].2;
    assert!(f.contains("LET") && f.contains("UNIQUE"), "{f}");
}

#[test]
fn ods_writes_a_matrix_formula_and_reads_it_back_as_a_spill() {
    let styling = SheetStyling {
        spills: vec![SpillRef {
            row: 0,
            col: 2,
            rows: 2,
            cols: 1,
        }],
        ..SheetStyling::default()
    };
    let bytes = OdfCodec::pack_ods_multi_styled(&spill_sheets(), &[styling]).unwrap();
    let (back, _) = OdfCodec::unpack_ods_with_styling(&bytes).unwrap();
    assert!(back[0]
        .1
        .iter()
        .any(|c| c.0 == 0 && c.1 == 2 && c.2.contains("UNIQUE")));
}

#[test]
fn functions_that_came_after_the_first_file_format_are_written_with_the_future_prefix() {
    let sheets = vec![(
        "S".to_string(),
        vec![
            (0, 0, "=XLOOKUP(1,A2:A4,B2:B4)".into()),
            (0, 1, "=FILTER(A2:A4,A2:A4>0)".into()),
            (0, 2, "=SORT(A2:A4)".into()),
            (0, 3, "=SUM(A2:A4)".into()),
        ],
    )];
    let bytes = OoxmlCodec::pack_xlsx_multi_styled(&sheets, &[], &[]).unwrap();
    let (back, _) = OoxmlCodec::unpack_xlsx_with_styling(&bytes).unwrap();
    assert_eq!(back[0].1.len(), 4);
    assert!(back[0].1[0].2.contains("XLOOKUP"));
    assert!(back[0].1[1].2.contains("FILTER"));
    assert!(back[0].1[2].2.contains("SORT"));
    assert!(back[0].1[3].2.contains("SUM"));
}

#[test]
fn damaged_or_overlapping_spill_lists_are_refused_by_xlsx_and_ods_writers() {
    let overlapping = vec![
        SpillRef {
            row: 0,
            col: 0,
            rows: 3,
            cols: 2,
        },
        SpillRef {
            row: 2,
            col: 1,
            rows: 2,
            cols: 2,
        },
    ];
    assert!(!spills_within_bounds(&overlapping, 1_048_576, 16_384));
    let zero_sized = vec![SpillRef {
        row: 0,
        col: 0,
        rows: 0,
        cols: 1,
    }];
    assert!(!spills_within_bounds(&zero_sized, 1_048_576, 16_384));

    let sheets = spill_sheets();
    for bad in [overlapping, zero_sized] {
        let st = SheetStyling {
            spills: bad,
            ..SheetStyling::default()
        };
        assert!(matches!(
            OoxmlCodec::pack_xlsx_multi_styled(&sheets, &[], std::slice::from_ref(&st)),
            Err(ConsorsOfficeError::ResourceBudgetExceeded(_))
        ));
        assert!(matches!(
            OdfCodec::pack_ods_multi_styled(&sheets, &[st]),
            Err(ConsorsOfficeError::ResourceBudgetExceeded(_))
        ));
    }
}
