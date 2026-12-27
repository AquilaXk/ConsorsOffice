//! Sparklines XLSX round-trip via `xlsx6` native `x14:sparklineGroups` and Fail-Closed bounds (PD-406, PD-957).

use consorsoffice_formats::{
    AxisBound, EmptyCells, OoxmlCodec, SheetSparklines, SheetStyling, Sparkline, SparklineColors,
    SparklineGroup, SparklineKind, ZipArchiveCodec, ZipSecurityPolicy,
    MAX_SPARKLINE_GROUPS_PER_SHEET,
};

type Cells = Vec<(u32, u32, String)>;

fn cells() -> Cells {
    [3, 1, 4, 1, 5]
        .iter()
        .enumerate()
        .map(|(i, v)| (0, i as u32, v.to_string()))
        .collect()
}

fn model() -> SheetStyling {
    let group = SparklineGroup {
        kind: SparklineKind::Column,
        empty_cells: EmptyCells::Gap,
        markers: true,
        high: true,
        negative: true,
        min: AxisBound::Custom(0.0),
        max: AxisBound::Group,
        colors: SparklineColors {
            series: 0x112233,
            ..SparklineColors::default()
        },
        sparklines: vec![
            Sparkline {
                data: "Sheet1!A1:E1".to_string(),
                row: 0,
                col: 5,
            },
            Sparkline {
                data: "Sheet1!A1:A5".to_string(),
                row: 1,
                col: 5,
            },
        ],
        ..SparklineGroup::default()
    };
    SheetStyling {
        sparklines: SheetSparklines {
            groups: vec![
                group,
                SparklineGroup {
                    first: true,
                    sparklines: vec![Sparkline {
                        data: "A1:E1".to_string(),
                        row: 4,
                        col: 0,
                    }],
                    ..SparklineGroup::default()
                },
            ],
            ..SheetSparklines::default()
        },
        ..SheetStyling::default()
    }
}

fn pack(styling: &SheetStyling) -> Result<Vec<u8>, consorsoffice_formats::ConsorsOfficeError> {
    OoxmlCodec::pack_xlsx_multi_styled(
        &[("Sheet1".to_string(), cells())],
        &[],
        std::slice::from_ref(styling),
    )
}

fn edit_sheet(xlsx: &[u8], edit: impl Fn(String) -> String) -> Vec<u8> {
    let entries = ZipArchiveCodec::unpack(xlsx, &ZipSecurityPolicy::default()).unwrap();
    let out: Vec<(String, Vec<u8>)> = entries
        .into_iter()
        .map(|e| {
            if e.path == "xl/worksheets/sheet1.xml" {
                (
                    e.path,
                    edit(String::from_utf8(e.data).unwrap()).into_bytes(),
                )
            } else {
                (e.path, e.data)
            }
        })
        .collect();
    ZipArchiveCodec::pack_compressed(&out).unwrap()
}

fn sheet_xml(xlsx: &[u8]) -> String {
    let entries = ZipArchiveCodec::unpack(xlsx, &ZipSecurityPolicy::default()).unwrap();
    String::from_utf8(
        entries
            .into_iter()
            .find(|e| e.path == "xl/worksheets/sheet1.xml")
            .unwrap()
            .data,
    )
    .unwrap()
}

#[test]
fn sparklines_are_written_in_the_extension_list_and_read_back() {
    let st = model();
    let bytes = pack(&st).unwrap();
    let xml = sheet_xml(&bytes);
    assert!(xml.contains("sparklineGroups"), "{xml}");
    let (_, back) = OoxmlCodec::unpack_xlsx_with_styling(&bytes).unwrap();
    let got = &back[0].1.sparklines;
    assert_eq!(got.groups.len(), 2);
    assert_eq!(got.groups[0].kind, SparklineKind::Column);
    assert_eq!(got.groups[0].sparklines.len(), 2);
    assert_eq!(got.groups[1].sparklines.len(), 1);
    assert!(got.groups[1].first);
}

#[test]
fn a_sheet_without_sparklines_has_no_sparkline_extension() {
    let bytes = pack(&SheetStyling::default()).unwrap();
    assert!(!sheet_xml(&bytes).contains("sparklineGroups"));
}

#[test]
fn an_extension_of_another_program_comes_back_in_the_list_written_next_to_the_groups() {
    let bytes = pack(&model()).unwrap();
    let patched = edit_sheet(&bytes, |xml| {
        xml.replace(
            "</extLst>",
            "<ext uri=\"{11111111-1111-1111-1111-111111111111}\"><other/></ext></extLst>",
        )
    });
    let (_, back) = OoxmlCodec::unpack_xlsx_with_styling(&patched).unwrap();
    assert_eq!(back[0].1.sparklines.groups.len(), 2);
}

#[test]
fn an_extension_list_that_is_only_unknown_extensions_is_kept_too() {
    let bytes = pack(&SheetStyling::default()).unwrap();
    let patched = edit_sheet(&bytes, |xml| {
        xml.replace(
            "</worksheet>",
            "<extLst><ext uri=\"{22222222-2222-2222-2222-222222222222}\"><other/></ext></extLst></worksheet>",
        )
    });
    let (sheets, back) = OoxmlCodec::unpack_xlsx_with_styling(&patched).unwrap();
    assert_eq!(sheets[0].1.len(), 5);
    assert!(back[0].1.sparklines.groups.is_empty());
}

#[test]
fn a_hostile_extension_list_loses_the_groups_it_breaks_and_not_the_sheet() {
    let bytes = pack(&SheetStyling::default()).unwrap();
    let hostile = edit_sheet(&bytes, |xml| {
        xml.replace(
            "</worksheet>",
            "<extLst><ext uri=\"{05C60535-1F16-4fd2-B633-F4F36F0B64E0}\"><x14:sparklineGroups><x14:sparklineGroup><x14:sparklines><x14:sparkline><xm:f>BAD!REF</xm:f><xm:sqref>ZZZ9999999</xm:sqref></x14:sparkline></x14:sparklines></x14:sparklineGroup></x14:sparklineGroups></ext></extLst></worksheet>",
        )
    });
    let (sheets, back) = OoxmlCodec::unpack_xlsx_with_styling(&hostile).unwrap();
    assert_eq!(sheets[0].1.len(), 5);
    assert!(back[0].1.sparklines.groups.len() <= MAX_SPARKLINE_GROUPS_PER_SHEET);
}

#[test]
fn a_save_with_a_sparkline_off_the_sheet_or_a_reference_that_is_not_a_box_is_refused() {
    let off_sheet = SheetStyling {
        sparklines: SheetSparklines {
            groups: vec![SparklineGroup {
                sparklines: vec![Sparkline {
                    data: "A1:E1".into(),
                    row: 2_000_000,
                    col: 0,
                }],
                ..SparklineGroup::default()
            }],
            ..SheetSparklines::default()
        },
        ..SheetStyling::default()
    };
    assert!(pack(&off_sheet).is_err());

    let bad_ref = SheetStyling {
        sparklines: SheetSparklines {
            groups: vec![SparklineGroup {
                sparklines: vec![Sparkline {
                    data: "not a range!!!".into(),
                    row: 0,
                    col: 5,
                }],
                ..SparklineGroup::default()
            }],
            ..SheetSparklines::default()
        },
        ..SheetStyling::default()
    };
    assert!(pack(&bad_ref).is_err());
}
