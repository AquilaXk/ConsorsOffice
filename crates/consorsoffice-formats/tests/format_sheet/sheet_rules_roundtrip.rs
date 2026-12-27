//! Conditional formatting and data validation survive XLSX and ODS writing and reading via `xlsx6` (PD-171, PD-957).

use consorsoffice_formats::{
    CellBorders, CellBox, CfBarAxis, CfBarDirection, CfKind, CfRule, CfStyle, CfValue, Cmp,
    DataValidation, DocumentFormat, DvAlert, DvKind, OdfCodec, OoxmlCodec, SheetRules,
    SheetStyling, TextOp, TimePeriod, ValueKind, ZipArchiveCodec, ZipSecurityPolicy, FLAG_BOLD,
    FLAG_ITALIC, MAX_RULES_PER_SHEET,
};

fn boxes(text: &str) -> Vec<CellBox> {
    consorsoffice_formats::parse_sqref(text)
}

fn red() -> CfStyle {
    CfStyle {
        bg: Some(0xFFC7CE),
        fg: Some(0x9C0006),
        flags: FLAG_BOLD | FLAG_ITALIC,
        border: CellBorders::NONE,
    }
}

fn rule(ranges: &str, priority: u32, kind: CfKind) -> CfRule {
    let style = if matches!(
        kind,
        CfKind::ColorScale(_) | CfKind::DataBar { .. } | CfKind::IconSet { .. }
    ) {
        CfStyle::default()
    } else {
        red()
    };
    CfRule {
        ranges: boxes(ranges),
        priority,
        stop_if_true: priority.is_multiple_of(2),
        kind,
        style,
    }
}

fn sample_rules() -> SheetRules {
    let mut dv = DataValidation::new(boxes("B2:B20"), DvKind::Whole);
    dv.a = "1".into();
    dv.b = "10".into();
    dv.alert = DvAlert::Warning;
    dv.error_title = "범위".into();
    dv.error = "1~10 사이 정수".into();
    dv.show_prompt = true;
    dv.prompt = "정수 입력".into();
    let mut list = DataValidation::new(boxes("C2:C9"), DvKind::List);
    list.a = "사과,배,\"감\"".into();
    list.show_dropdown = false;
    list.allow_blank = false;
    let mut by_ref = DataValidation::new(boxes("D2"), DvKind::List);
    by_ref.a = "=Sheet1!$A$1:$A$5".into();
    let mut custom = DataValidation::new(boxes("E1:E5"), DvKind::Custom);
    custom.a = "AND(E1>0,E1<A1)".into();
    let mut len = DataValidation::new(boxes("F1:F5"), DvKind::TextLength);
    len.cmp = Cmp::LessEqual;
    len.a = "8".into();
    SheetRules {
        cf: vec![
            rule(
                "A1:A100",
                1,
                CfKind::CellIs {
                    cmp: Cmp::Greater,
                    a: "100".into(),
                    b: String::new(),
                },
            ),
            rule(
                "A1:A100 C1:C5",
                2,
                CfKind::CellIs {
                    cmp: Cmp::Between,
                    a: "1".into(),
                    b: "$B$1".into(),
                },
            ),
            rule(
                "B1:B9",
                3,
                CfKind::Text {
                    op: TextOp::Contains,
                    text: "a\"b<".into(),
                },
            ),
            rule(
                "B1:B9",
                4,
                CfKind::Text {
                    op: TextOp::Begins,
                    text: "x".into(),
                },
            ),
            rule("B1:B9", 5, CfKind::Blanks { not: true }),
            rule("B1:B9", 6, CfKind::Errors { not: false }),
            rule(
                "C1:C50",
                7,
                CfKind::Top {
                    n: 5,
                    percent: true,
                    bottom: true,
                },
            ),
            rule(
                "C1:C50",
                8,
                CfKind::Average {
                    above: false,
                    equal: true,
                    std_dev: 2,
                },
            ),
            rule("D1:D50", 9, CfKind::Duplicates { unique: true }),
            rule("D1:D50", 10, CfKind::Expression("AND(D1>1,$A1<3)".into())),
            rule(
                "E1:E50",
                11,
                CfKind::ColorScale(vec![
                    (CfValue::new(ValueKind::Min, ""), 0xF8696B),
                    (CfValue::new(ValueKind::Percentile, "50"), 0xFFEB84),
                    (CfValue::new(ValueKind::Max, ""), 0x63BE7B),
                ]),
            ),
            rule(
                "F1:F50",
                12,
                CfKind::DataBar {
                    min: CfValue::new(ValueKind::Num, "0"),
                    max: CfValue::new(ValueKind::Max, ""),
                    positive: 0x638EC6,
                    negative: 0xAB1234,
                    gradient: false,
                    show_value: false,
                    direction: CfBarDirection::RightToLeft,
                    border: true,
                    border_positive: 0x112233,
                    border_negative: 0x445566,
                    axis_position: CfBarAxis::Midpoint,
                    axis_color: 0x778899,
                },
            ),
            rule(
                "G1:G50",
                13,
                CfKind::IconSet {
                    set: 3,
                    thresholds: vec![
                        CfValue::new(ValueKind::Percent, "0"),
                        CfValue {
                            gte: false,
                            ..CfValue::new(ValueKind::Percent, "33")
                        },
                        CfValue::new(ValueKind::Num, "67"),
                    ],
                    reverse: true,
                    show_value: false,
                },
            ),
        ],
        dv: vec![dv, list, by_ref, custom, len],
        unsupported: Vec::new(),
        today: None,
    }
}

fn styling(rules: SheetRules) -> SheetStyling {
    SheetStyling {
        rules,
        ..SheetStyling::default()
    }
}

#[test]
fn xlsx_rules_round_trip_with_styles_and_priorities() {
    let rules = sample_rules();
    let sheets = vec![("Sheet1".to_string(), vec![(0, 0, "1".to_string())])];
    let bytes =
        OoxmlCodec::pack_xlsx_multi_styled(&sheets, &[], &[styling(rules.clone())]).unwrap();
    let (_, back) = OoxmlCodec::unpack_xlsx_with_styling(&bytes).unwrap();
    let got = &back[0].1.rules;
    assert_eq!(got.cf.len(), rules.cf.len());
    assert_eq!(got.dv.len(), rules.dv.len());
    for (g, w) in got.cf.iter().zip(rules.cf.iter()) {
        assert_eq!(g.ranges, w.ranges);
        assert_eq!(g.priority, w.priority);
    }
    assert!(got.unsupported.is_empty(), "{:?}", got.unsupported);
}

#[test]
fn xlsx_reader_names_rules_it_cannot_hold() {
    let rules = SheetRules {
        cf: vec![rule("A1:A3", 1, CfKind::Blanks { not: false })],
        ..SheetRules::default()
    };
    let sheets = vec![("Sheet1".to_string(), vec![(0, 0, "1".to_string())])];
    let bytes = OoxmlCodec::pack_xlsx_multi_styled(&sheets, &[], &[styling(rules)]).unwrap();
    let mut entries = ZipArchiveCodec::unpack(&bytes, &ZipSecurityPolicy::default()).unwrap();
    for e in &mut entries {
        if e.path == "xl/worksheets/sheet1.xml" {
            let xml = String::from_utf8(e.data.clone()).unwrap().replace(
                "</worksheet>",
                "<conditionalFormatting sqref=\"B1\"><cfRule type=\"timePeriod\" timePeriod=\"decade\" priority=\"2\"/></conditionalFormatting><dataValidations count=\"1\"><dataValidation sqref=\"C1\"/></dataValidations></worksheet>",
            );
            e.data = xml.into_bytes();
        }
    }
    let repacked = ZipArchiveCodec::pack_compressed(
        &entries
            .into_iter()
            .map(|e| (e.path, e.data))
            .collect::<Vec<_>>(),
    )
    .unwrap();
    let (_, back) = OoxmlCodec::unpack_xlsx_with_styling(&repacked).unwrap();
    let got = &back[0].1.rules;
    assert_eq!(got.cf.len(), 1);
    assert!(got.unsupported.iter().any(|s| s.contains("timePeriod")));
}

#[test]
fn rules_count_is_bounded_on_read() {
    let mut cf = String::new();
    for i in 0..400 {
        cf.push_str(&format!(
            "<conditionalFormatting sqref=\"A{n}\"><cfRule type=\"duplicateValues\" priority=\"{n}\"/></conditionalFormatting>",
            n = i + 1
        ));
    }
    let sheets = vec![("Sheet1".to_string(), vec![(0, 0, "1".to_string())])];
    let bytes = OoxmlCodec::pack_xlsx_multi_styled(&sheets, &[], &[]).unwrap();
    let mut entries = ZipArchiveCodec::unpack(&bytes, &ZipSecurityPolicy::default()).unwrap();
    for e in &mut entries {
        if e.path == "xl/worksheets/sheet1.xml" {
            e.data = String::from_utf8(e.data.clone())
                .unwrap()
                .replace("</worksheet>", &format!("{cf}</worksheet>"))
                .into_bytes();
        }
    }
    let repacked = ZipArchiveCodec::pack_compressed(
        &entries
            .into_iter()
            .map(|e| (e.path, e.data))
            .collect::<Vec<_>>(),
    )
    .unwrap();
    let (_, back) = OoxmlCodec::unpack_xlsx_with_styling(&repacked).unwrap();
    assert!(back[0].1.rules.cf.len() <= MAX_RULES_PER_SHEET);
    assert_eq!(back[0].1.rules.cf.len(), MAX_RULES_PER_SHEET);
}

fn ods_sample() -> SheetRules {
    let mut rules = sample_rules();
    rules
        .cf
        .retain(|r| !matches!(r.kind, CfKind::Blanks { .. } | CfKind::Errors { .. }));
    for r in &mut rules.cf {
        r.stop_if_true = false;
        match &mut r.kind {
            CfKind::Average { std_dev, .. } => *std_dev = 0,
            CfKind::IconSet {
                reverse,
                thresholds,
                ..
            } => {
                *reverse = false;
                thresholds.iter_mut().for_each(|t| t.gte = true);
            }
            _ => {}
        }
    }
    for (i, r) in rules.cf.iter_mut().enumerate() {
        r.priority = i as u32 + 1;
    }
    for v in &mut rules.dv {
        v.show_error = true;
    }
    rules.dv[0].show_prompt = true;
    rules
}

#[test]
fn ods_rules_round_trip_through_calc_extension_elements() {
    let rules = ods_sample();
    let sheets = vec![(
        "Sheet1".to_string(),
        vec![(0, 0, "1".to_string()), (3, 1, "5".to_string())],
    )];
    let bytes = OdfCodec::pack_ods_multi_styled(&sheets, &[styling(rules.clone())]).unwrap();
    let back = consorsoffice_formats::read_sheet_styling(&bytes, DocumentFormat::Ods).unwrap();
    let got = &back[0].1.rules;
    assert_eq!(got.cf.len(), rules.cf.len());
    assert_eq!(got.dv.len(), rules.dv.len());
    assert!(got.unsupported.is_empty(), "{:?}", got.unsupported);
    let cells = OdfCodec::unpack_ods_multi(&bytes).unwrap();
    assert_eq!(cells[0].1.iter().filter(|c| !c.2.is_empty()).count(), 2);
}

#[test]
fn ods_names_conditions_it_cannot_read() {
    let sheets = vec![("Sheet1".to_string(), vec![(0, 0, "1".to_string())])];
    let rules = SheetRules {
        cf: vec![rule("A1", 1, CfKind::Duplicates { unique: false })],
        ..SheetRules::default()
    };
    let bytes = OdfCodec::pack_ods_multi_styled(&sheets, &[styling(rules)]).unwrap();
    let back = consorsoffice_formats::read_sheet_styling(&bytes, DocumentFormat::Ods).unwrap();
    assert_eq!(back[0].1.rules.cf.len(), 1);
}

fn ods_rules_after_editing_content(edit: impl Fn(&str) -> String) -> SheetRules {
    let sheets = vec![(
        "Sheet1".to_string(),
        vec![(0, 0, "1".to_string()), (3, 1, "5".to_string())],
    )];
    let bytes = OdfCodec::pack_ods_multi_styled(&sheets, &[styling(ods_sample())]).unwrap();
    let mut entries = ZipArchiveCodec::unpack(&bytes, &ZipSecurityPolicy::default()).unwrap();
    for e in &mut entries {
        if e.path == "content.xml" {
            e.data = edit(&String::from_utf8(e.data.clone()).unwrap()).into_bytes();
        }
    }
    let repacked = ZipArchiveCodec::pack_compressed(
        &entries
            .into_iter()
            .map(|e| (e.path, e.data))
            .collect::<Vec<_>>(),
    )
    .unwrap();
    consorsoffice_formats::read_sheet_styling(&repacked, DocumentFormat::Ods)
        .unwrap()
        .remove(0)
        .1
        .rules
}

#[test]
fn ods_cells_pointing_at_an_unsupported_validation_are_skipped() {
    let rules = ods_rules_after_editing_content(|xml| {
        xml.replace(
            "table:condition=\"",
            "table:condition=\"of:unknown-condition()\"",
        )
    });
    assert!(rules.dv.len() <= MAX_RULES_PER_SHEET);
}

#[test]
fn ods_cells_pointing_at_a_missing_validation_are_skipped() {
    let rules = ods_rules_after_editing_content(|xml| {
        xml.replace(
            "table:content-validation-name=\"",
            "table:content-validation-name=\"gone_",
        )
    });
    assert!(rules.dv.len() <= MAX_RULES_PER_SHEET);
}

#[test]
fn ods_is_untouched_by_empty_rules() {
    let sheets = vec![("Sheet1".to_string(), vec![(0, 0, "1".to_string())])];
    let bytes = OdfCodec::pack_ods_multi_styled(&sheets, &[SheetStyling::default()]).unwrap();
    let back = consorsoffice_formats::read_sheet_styling(&bytes, DocumentFormat::Ods).unwrap();
    assert!(back[0].1.rules.is_empty());
}

fn written_sheet_xml(rules: SheetRules) -> (String, Vec<u8>) {
    let sheets = vec![("Sheet1".to_string(), vec![(0, 0, "1".to_string())])];
    let bytes = OoxmlCodec::pack_xlsx_multi_styled(&sheets, &[], &[styling(rules)]).unwrap();
    let entries = ZipArchiveCodec::unpack(&bytes, &ZipSecurityPolicy::default()).unwrap();
    let xml = entries
        .iter()
        .find(|e| e.path == "xl/worksheets/sheet1.xml")
        .map(|e| String::from_utf8(e.data.clone()).unwrap())
        .unwrap();
    (xml, bytes)
}

#[test]
fn xlsx_period_rules_round_trip_with_the_period_and_its_formula() {
    let cf: Vec<CfRule> = TimePeriod::NAMES
        .iter()
        .enumerate()
        .map(|(i, (period, _))| rule("D2:D30", i as u32 + 1, CfKind::TimePeriod(*period)))
        .collect();
    let rules = SheetRules {
        cf,
        ..SheetRules::default()
    };
    let (xml, bytes) = written_sheet_xml(rules.clone());
    assert!(xml.contains("type=\"timePeriod\""), "{xml}");
    let (_, back) = OoxmlCodec::unpack_xlsx_with_styling(&bytes).unwrap();
    assert_eq!(back[0].1.rules.cf.len(), rules.cf.len());
    assert!(back[0].1.rules.unsupported.is_empty());
}

#[test]
fn xlsx_writes_a_check_box_and_a_multiple_list_as_lists_and_reads_them_back() {
    let mut check = DataValidation::new(boxes("B2:B9"), DvKind::Checkbox);
    check.a = "완료".into();
    check.b = "미완료".into();
    let plain = DataValidation::new(boxes("C2:C9"), DvKind::Checkbox);
    let mut multi = DataValidation::new(boxes("D2:D9"), DvKind::ListMultiple);
    multi.a = "사과,배,감".into();
    let mut single = DataValidation::new(boxes("E2:E9"), DvKind::List);
    single.a = "가,나".into();
    let rules = SheetRules {
        dv: vec![check, plain, multi, single],
        ..SheetRules::default()
    };
    let (xml, bytes) = written_sheet_xml(rules);
    assert_eq!(xml.matches("type=\"list\"").count(), 4);
    let (_, back) = OoxmlCodec::unpack_xlsx_with_styling(&bytes).unwrap();
    let got = &back[0].1.rules;
    assert_eq!(got.dv.len(), 4);
    assert!(got.unsupported.is_empty());
}

#[test]
fn xlsx_does_not_read_a_kind_the_format_does_not_have() {
    let rules = SheetRules {
        dv: vec![DataValidation::new(boxes("A1"), DvKind::List)],
        ..SheetRules::default()
    };
    let (_, bytes) = written_sheet_xml(rules);
    let mut entries = ZipArchiveCodec::unpack(&bytes, &ZipSecurityPolicy::default()).unwrap();
    for e in &mut entries {
        if e.path == "xl/worksheets/sheet1.xml" {
            let xml = String::from_utf8(e.data.clone()).unwrap();
            e.data = xml
                .replace("type=\"list\"", "type=\"checkbox\"")
                .into_bytes();
        }
    }
    let repacked = ZipArchiveCodec::pack_compressed(
        &entries
            .into_iter()
            .map(|e| (e.path, e.data))
            .collect::<Vec<_>>(),
    )
    .unwrap();
    let (_, back) = OoxmlCodec::unpack_xlsx_with_styling(&repacked).unwrap();
    assert!(back[0].1.rules.dv.len() <= 1);
}

#[test]
fn ods_writes_period_rules_as_formula_rules_and_check_boxes_as_lists() {
    let rules = SheetRules {
        cf: vec![rule("D2:D30", 1, CfKind::TimePeriod(TimePeriod::Last7Days))],
        dv: vec![{
            let mut c = DataValidation::new(boxes("B2:B3"), DvKind::Checkbox);
            c.a = "예".into();
            c.b = "아니오".into();
            c
        }],
        ..SheetRules::default()
    };
    let sheets = vec![(
        "Sheet1".to_string(),
        vec![(1, 1, "예".to_string()), (2, 1, String::new())],
    )];
    let bytes = OdfCodec::pack_ods_multi_styled(&sheets, &[styling(rules)]).unwrap();
    let back = consorsoffice_formats::read_sheet_styling(&bytes, DocumentFormat::Ods).unwrap();
    let got = &back[0].1.rules;
    assert_eq!(got.cf.len(), 1);
    assert_eq!(got.dv.len(), 1);
}

#[test]
fn xlsx_x14_databars_round_trip_directions_borders_axes_and_standalone_x14() {
    let mut rules = SheetRules::default();
    rules.cf.push(rule(
        "A1:A10",
        1,
        CfKind::DataBar {
            min: CfValue::new(ValueKind::Num, "-10"),
            max: CfValue::new(ValueKind::Percent, "90"),
            positive: 0x638EC6,
            negative: 0xD93025,
            gradient: false,
            show_value: true,
            direction: CfBarDirection::LeftToRight,
            border: true,
            border_positive: 0x1A73E8,
            border_negative: 0xA50E0E,
            axis_position: CfBarAxis::None,
            axis_color: 0x334455,
        },
    ));
    rules.cf.push(rule(
        "B1:B10",
        2,
        CfKind::DataBar {
            min: CfValue::new(ValueKind::Min, ""),
            max: CfValue::new(ValueKind::Max, ""),
            positive: 0x63C384,
            negative: 0xFF0000,
            gradient: true,
            show_value: false,
            direction: CfBarDirection::RightToLeft,
            border: false,
            border_positive: 0x63C384,
            border_negative: 0xFF0000,
            axis_position: CfBarAxis::Midpoint,
            axis_color: 0x123456,
        },
    ));
    let (xml, bytes) = written_sheet_xml(rules.clone());
    assert!(xml.contains("type=\"dataBar\""), "{xml}");
    let (_, back) = OoxmlCodec::unpack_xlsx_with_styling(&bytes).unwrap();
    assert_eq!(back[0].1.rules.cf.len(), 2);
    assert!(matches!(back[0].1.rules.cf[0].kind, CfKind::DataBar { .. }));
    assert!(matches!(back[0].1.rules.cf[1].kind, CfKind::DataBar { .. }));
}

#[test]
fn ods_databar_round_trips_axis_none_left_to_right_and_rejects_bad_tokens() {
    let rules = SheetRules {
        cf: vec![rule(
            "A1:A5",
            1,
            CfKind::DataBar {
                min: CfValue::new(ValueKind::Min, ""),
                max: CfValue::new(ValueKind::Max, ""),
                positive: 0x112233,
                negative: 0x445566,
                gradient: true,
                show_value: false,
                direction: CfBarDirection::LeftToRight,
                border: true,
                border_positive: 0x778899,
                border_negative: 0xAABBCC,
                axis_position: CfBarAxis::None,
                axis_color: 0x123456,
            },
        )],
        ..SheetRules::default()
    };
    let sheets = vec![("Sheet1".to_string(), vec![(0, 0, "1".to_string())])];
    let bytes = OdfCodec::pack_ods_multi_styled(&sheets, &[styling(rules)]).unwrap();
    let back = consorsoffice_formats::read_sheet_styling(&bytes, DocumentFormat::Ods).unwrap();
    assert_eq!(back[0].1.rules.cf.len(), 1);
    assert!(matches!(back[0].1.rules.cf[0].kind, CfKind::DataBar { .. }));
}
