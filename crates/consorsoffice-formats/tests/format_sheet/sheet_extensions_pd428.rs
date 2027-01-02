use consorsoffice_formats::{
    encode_sheet_pdf, AxisBound, EmptyCells, OdfCodec, SheetPage, SheetStyling, Sparkline,
    SparklineColors, SparklineGroup, SparklineKind,
};

#[test]
fn ods_manual_row_and_column_page_breaks_roundtrip() {
    let mut styling = SheetStyling {
        page: SheetPage {
            row_breaks: vec![2, 5],
            col_breaks: vec![1, 4],
            ..SheetPage::default()
        },
        ..SheetStyling::default()
    };
    styling.columns.insert(1, 120);
    let cells = vec![
        (0, 0, "Header".to_string()),
        (2, 0, "Page2".to_string()),
        (5, 4, "Page3".to_string()),
    ];
    let bytes = OdfCodec::pack_ods_multi_styled(&[("Sheet1".to_string(), cells)], &[styling])
        .expect("pack ODS with breaks");
    let (_, stylings) = OdfCodec::unpack_ods_with_styling(&bytes).expect("unpack ODS with breaks");
    assert_eq!(stylings.len(), 1);
    assert_eq!(stylings[0].1.page.row_breaks, vec![2, 5]);
    assert_eq!(stylings[0].1.page.col_breaks, vec![1, 4]);
    assert_eq!(stylings[0].1.columns.get(&1), Some(&120));
}

#[test]
fn pdf_renders_line_column_and_winloss_sparklines() {
    let mut styling = SheetStyling::default();
    styling.sparklines.groups.push(SparklineGroup {
        kind: SparklineKind::Line,
        line_weight: 1.0,
        empty_cells: EmptyCells::Zero,
        display_hidden: false,
        markers: true,
        high: true,
        low: true,
        first: false,
        last: false,
        negative: false,
        display_x_axis: true,
        right_to_left: false,
        min: AxisBound::Individual,
        max: AxisBound::Individual,
        date_axis: None,
        colors: SparklineColors::default(),
        sparklines: vec![Sparkline {
            data: "Sheet1!A1:D1".to_string(),
            row: 0,
            col: 4,
        }],
    });
    styling.sparklines.groups.push(SparklineGroup {
        kind: SparklineKind::Column,
        line_weight: 0.75,
        empty_cells: EmptyCells::Gap,
        display_hidden: false,
        markers: false,
        high: true,
        low: false,
        first: false,
        last: false,
        negative: true,
        display_x_axis: false,
        right_to_left: false,
        min: AxisBound::Group,
        max: AxisBound::Group,
        date_axis: None,
        colors: SparklineColors::default(),
        sparklines: vec![Sparkline {
            data: "Sheet1!A2:D2".to_string(),
            row: 1,
            col: 4,
        }],
    });
    styling.sparklines.groups.push(SparklineGroup {
        kind: SparklineKind::WinLoss,
        line_weight: 0.75,
        empty_cells: EmptyCells::Span,
        display_hidden: false,
        markers: false,
        high: false,
        low: false,
        first: false,
        last: false,
        negative: true,
        display_x_axis: false,
        right_to_left: false,
        min: AxisBound::Individual,
        max: AxisBound::Individual,
        date_axis: None,
        colors: SparklineColors::default(),
        sparklines: vec![Sparkline {
            data: "Sheet1!A2:D2".to_string(),
            row: 2,
            col: 4,
        }],
    });
    let cells = vec![
        (0, 0, "10".to_string()),
        (0, 1, "-5".to_string()),
        (0, 2, "25".to_string()),
        (0, 3, "15".to_string()),
        (1, 0, "3".to_string()),
        (1, 1, "-2".to_string()),
        (1, 2, "8".to_string()),
        (1, 3, "-4".to_string()),
    ];
    let pdf_without = encode_sheet_pdf(
        "SparkTest",
        &[("Sheet1".to_string(), cells.clone())],
        &[SheetStyling::default()],
        &[],
    )
    .expect("pdf baseline");
    let pdf_with = encode_sheet_pdf(
        "SparkTest",
        &[("Sheet1".to_string(), cells)],
        &[styling],
        &[],
    )
    .expect("pdf with sparklines");
    assert!(pdf_with.starts_with(b"%PDF-1."));
    assert!(
        pdf_with.len() > pdf_without.len(),
        "PDF with sparklines ({}) should include vector paths beyond baseline ({})",
        pdf_with.len(),
        pdf_without.len()
    );
}

#[test]
fn pdf_line_sparkline_paints_negative_marker_color() {
    let mut styling = SheetStyling::default();
    let colors = SparklineColors {
        series: 0x11_22_33,
        negative: 0xFE_01_02,
        ..SparklineColors::default()
    };
    styling.sparklines.groups.push(SparklineGroup {
        kind: SparklineKind::Line,
        line_weight: 0.75,
        empty_cells: EmptyCells::Zero,
        display_hidden: false,
        markers: false,
        high: false,
        low: false,
        first: false,
        last: false,
        negative: true,
        display_x_axis: false,
        right_to_left: false,
        min: AxisBound::Individual,
        max: AxisBound::Individual,
        date_axis: None,
        colors,
        sparklines: vec![Sparkline {
            data: "Sheet1!A1:D1".to_string(),
            row: 1,
            col: 4,
        }],
    });
    let cells = vec![
        (0, 0, "10".to_string()),
        (0, 1, "-5".to_string()),
        (0, 2, "25".to_string()),
        (0, 3, "15".to_string()),
    ];
    let pdf_no_neg = {
        let mut s = styling.clone();
        s.sparklines.groups[0].negative = false;
        encode_sheet_pdf(
            "NegTest",
            &[("Sheet1".to_string(), cells.clone())],
            &[s],
            &[],
        )
        .expect("pdf without negative markers")
    };
    let pdf_with_neg =
        encode_sheet_pdf("NegTest", &[("Sheet1".to_string(), cells)], &[styling], &[])
            .expect("pdf with negative markers");
    assert!(
        pdf_with_neg.len() > pdf_no_neg.len(),
        "line sparkline with negative=true ({}) must emit negative marker beyond negative=false ({})",
        pdf_with_neg.len(),
        pdf_no_neg.len()
    );
}

#[test]
fn filterxml_supports_xpath_subset_scalar_and_vertical_spill() {
    use consorsoffice_formats::sheet_engine::{
        EvaluatedCellValue, FormulaError, SheetEngine, WorkbookEngine,
    };

    assert!(SheetEngine::supported_function_names().contains(&"FILTERXML"));

    let xml = r#"<catalog><book id="10" lang="ko"><title>Rust</title><price>32000</price></book><book id="20" lang="en"><title>Sheet</title><price>18000</price></book></catalog>"#;

    let mut wb = WorkbookEngine::new();
    wb.add_sheet("Sheet1");
    wb.set_cell("Sheet1", "A1", xml).expect("set xml");
    // /a/b and [n] 1-based position
    wb.set_cell(
        "Sheet1",
        "B1",
        r#"=FILTERXML(A1, "/catalog/book[1]/title")"#,
    )
    .expect("set B1");
    // //tag and [@attr='val']
    wb.set_cell(
        "Sheet1",
        "B2",
        r#"=FILTERXML(A1, "//book[@lang='en']/price")"#,
    )
    .expect("set B2");
    // text()
    wb.set_cell(
        "Sheet1",
        "B3",
        r#"=FILTERXML(A1, "//book[2]/title/text()")"#,
    )
    .expect("set B3");
    // /@attr multi-match vertical spill into D1:D2
    wb.set_cell("Sheet1", "D1", r#"=FILTERXML(A1, "//book/@id")"#)
        .expect("set D1");
    // Union `|` vertical spill into E1:E2
    wb.set_cell(
        "Sheet1",
        "E1",
        r#"=FILTERXML(A1, "/catalog/book[1]/title | /catalog/book[2]/title")"#,
    )
    .expect("set E1");
    // Nested aggregate over FILTERXML result
    wb.set_cell("Sheet1", "F1", r#"=SUM(FILTERXML(A1, "//price"))"#)
        .expect("set F1");
    // Blocked spill produces #SPILL!
    wb.set_cell("Sheet1", "G2", "BLOCKER").expect("set G2");
    wb.set_cell("Sheet1", "G1", r#"=FILTERXML(A1, "//book/@id")"#)
        .expect("set G1");
    // No match / invalid XML / invalid XPath -> #VALUE!
    wb.set_cell("Sheet1", "H1", r#"=FILTERXML(A1, "//nonexistent")"#)
        .expect("set H1");
    wb.set_cell("Sheet1", "H2", r#"=FILTERXML("<broken>", "//a")"#)
        .expect("set H2");
    wb.set_cell("Sheet1", "H3", r#"=FILTERXML(A1, "///bad[[")"#)
        .expect("set H3");

    assert_eq!(
        wb.evaluate_cell("Sheet1", "B1"),
        EvaluatedCellValue::Text("Rust".to_string())
    );
    assert_eq!(
        wb.evaluate_cell("Sheet1", "B2"),
        EvaluatedCellValue::Number(18000.0)
    );
    assert_eq!(
        wb.evaluate_cell("Sheet1", "B3"),
        EvaluatedCellValue::Text("Sheet".to_string())
    );
    assert_eq!(
        wb.evaluate_cell("Sheet1", "D1"),
        EvaluatedCellValue::Number(10.0)
    );
    assert_eq!(
        wb.evaluate_cell("Sheet1", "D2"),
        EvaluatedCellValue::Number(20.0)
    );
    assert_eq!(
        wb.evaluate_cell("Sheet1", "E1"),
        EvaluatedCellValue::Text("Rust".to_string())
    );
    assert_eq!(
        wb.evaluate_cell("Sheet1", "E2"),
        EvaluatedCellValue::Text("Sheet".to_string())
    );
    assert_eq!(
        wb.evaluate_cell("Sheet1", "F1"),
        EvaluatedCellValue::Number(50000.0)
    );
    assert_eq!(
        wb.evaluate_cell("Sheet1", "G1"),
        EvaluatedCellValue::Error(FormulaError::Spill)
    );
    for bad_cell in ["H1", "H2", "H3"] {
        assert_eq!(
            wb.evaluate_cell("Sheet1", bad_cell),
            EvaluatedCellValue::Error(FormulaError::Value),
            "{bad_cell}"
        );
    }
}

#[test]
fn filterxml_enforces_pd262_xxe_depth_oversize_and_xpath_limits_fail_closed() {
    use consorsoffice_formats::sheet_engine::filterxml::{
        evaluate_filterxml, MAX_FILTERXML_DEPTH, MAX_FILTERXML_INPUT_BYTES, MAX_FILTERXML_RESULTS,
        MAX_FILTERXML_XPATH_STEPS,
    };
    use consorsoffice_formats::sheet_engine::{EvaluatedCellValue, FormulaError, WorkbookEngine};

    let xxe = r#"<?xml version="1.0"?><!DOCTYPE r [<!ENTITY secret SYSTEM "file:///etc/passwd">]><r>&secret;</r>"#;
    let entity_bomb =
        r#"<!DOCTYPE lolz [<!ENTITY lol "lol"><!ENTITY lol2 "&lol;&lol;">]><r>&lol2;</r>"#;
    let custom_entity = "<r>&undeclared;</r>";

    let mut wb = WorkbookEngine::new();
    wb.add_sheet("Sheet1");
    wb.set_cell("Sheet1", "A1", xxe).expect("set xxe");
    wb.set_cell("Sheet1", "A2", entity_bomb).expect("set bomb");
    wb.set_cell("Sheet1", "A3", custom_entity)
        .expect("set custom");
    wb.set_cell("Sheet1", "B1", r#"=FILTERXML(A1, "//r")"#)
        .expect("set B1");
    wb.set_cell("Sheet1", "B2", r#"=FILTERXML(A2, "//r")"#)
        .expect("set B2");
    wb.set_cell("Sheet1", "B3", r#"=FILTERXML(A3, "//r")"#)
        .expect("set B3");

    for cell in ["B1", "B2", "B3"] {
        assert_eq!(
            wb.evaluate_cell("Sheet1", cell),
            EvaluatedCellValue::Error(FormulaError::Value),
            "XXE/entity input at {cell} must return #VALUE!"
        );
    }

    // Nesting depth > 64 fails closed.
    let mut deep_xml = String::new();
    for _ in 0..=MAX_FILTERXML_DEPTH {
        deep_xml.push_str("<n>");
    }
    deep_xml.push_str("ok");
    for _ in 0..=MAX_FILTERXML_DEPTH {
        deep_xml.push_str("</n>");
    }
    assert!(evaluate_filterxml(&deep_xml, "//n").is_err());

    // Input bytes > 256 KiB fails closed.
    let huge_xml = format!("<r>{}</r>", "x".repeat(MAX_FILTERXML_INPUT_BYTES));
    assert!(evaluate_filterxml(&huge_xml, "//r").is_err());

    // Result count > 10,000 fails closed.
    let mut many_xml = String::from("<r>");
    for _ in 0..=MAX_FILTERXML_RESULTS {
        many_xml.push_str("<i/>");
    }
    many_xml.push_str("</r>");
    assert!(evaluate_filterxml(&many_xml, "//i").is_err());

    // XPath steps > 64 fails closed.
    let long_xpath = "/a".repeat(MAX_FILTERXML_XPATH_STEPS + 1);
    assert!(evaluate_filterxml("<a><b/></a>", &long_xpath).is_err());

    // Deeply nested mutually recursive predicates `a[a[a[...1300...]]]` (< 4 KiB) must fail closed
    // without overflowing the call stack or bypassing MAX_FILTERXML_PREDICATE_DEPTH / XPATH_STEPS.
    let nested_depth = 1_300;
    let mut nested_xpath = String::with_capacity(nested_depth * 3 + 1);
    for _ in 0..nested_depth {
        nested_xpath.push_str("a[");
    }
    nested_xpath.push('a');
    for _ in 0..nested_depth {
        nested_xpath.push(']');
    }
    assert!(nested_xpath.len() <= 4096);
    assert!(evaluate_filterxml("<a><b>1</b></a>", &nested_xpath).is_err());

    // Quadratic node-set comparison (`//r[a = b]` with 600x600 distinct strings = 360,000 pairs)
    // must hit MAX_FILTERXML_OPS = 200,000 and fail closed with #VALUE!.
    let mut quad_xml = String::from("<r>");
    for i in 0..600 {
        quad_xml.push_str(&format!("<a>L{i}</a>"));
    }
    for i in 0..600 {
        quad_xml.push_str(&format!("<b>R{i}</b>"));
    }
    quad_xml.push_str("</r>");
    assert!(evaluate_filterxml(&quad_xml, "//r[a = b]").is_err());
}
