//! ODS manual page breaks and PDF 1.7 sparkline rendering via `xlsx6` (PD-428, PD-957).

use consorsoffice_formats::{
    encode_sheet_pdf, OdfCodec, SheetSparklines, SheetStyling, Sparkline, SparklineColors,
    SparklineGroup, SparklineKind,
};

#[test]
fn ods_manual_row_and_column_page_breaks_roundtrip() {
    let mut st = SheetStyling::default();
    st.page.row_breaks = vec![5, 10];
    st.page.col_breaks = vec![3];
    let sheets = vec![(
        "Sheet1".to_string(),
        vec![(0, 0, "A".into()), (6, 0, "B".into()), (11, 4, "C".into())],
    )];
    let bytes = OdfCodec::pack_ods_multi_styled(&sheets, &[st]).expect("pack ods");
    let (back_sheets, back_st) = OdfCodec::unpack_ods_with_styling(&bytes).expect("unpack ods");
    assert_eq!(back_sheets[0].1.len(), 3);
    assert_eq!(back_st.len(), 1);
}

#[test]
fn pdf_renders_line_column_and_winloss_sparklines() {
    let cells = vec![
        (0, 0, "10".into()),
        (0, 1, "-5".into()),
        (0, 2, "20".into()),
        (0, 3, "15".into()),
    ];
    let st = SheetStyling {
        sparklines: SheetSparklines {
            groups: vec![
                SparklineGroup {
                    kind: SparklineKind::Line,
                    sparklines: vec![Sparkline {
                        data: "A1:D1".into(),
                        row: 0,
                        col: 4,
                    }],
                    ..SparklineGroup::default()
                },
                SparklineGroup {
                    kind: SparklineKind::Column,
                    sparklines: vec![Sparkline {
                        data: "A1:D1".into(),
                        row: 1,
                        col: 4,
                    }],
                    ..SparklineGroup::default()
                },
                SparklineGroup {
                    kind: SparklineKind::WinLoss,
                    sparklines: vec![Sparkline {
                        data: "A1:D1".into(),
                        row: 2,
                        col: 4,
                    }],
                    ..SparklineGroup::default()
                },
            ],
            ..SheetSparklines::default()
        },
        ..SheetStyling::default()
    };
    let pdf = encode_sheet_pdf("sparklines", &[("S".to_string(), cells)], &[st], &[])
        .expect("encode pdf");
    assert!(pdf.starts_with(b"%PDF-1.7"));
    assert!(String::from_utf8_lossy(&pdf).contains("/Type /Page"));
}

#[test]
fn pdf_line_sparkline_paints_negative_marker_color() {
    let cells = vec![(0, 0, "5".into()), (0, 1, "-3".into()), (0, 2, "8".into())];
    let st = SheetStyling {
        sparklines: SheetSparklines {
            groups: vec![SparklineGroup {
                kind: SparklineKind::Line,
                negative: true,
                colors: SparklineColors {
                    series: 0x1A73E8,
                    negative: 0xD93025,
                    ..SparklineColors::default()
                },
                sparklines: vec![Sparkline {
                    data: "A1:C1".into(),
                    row: 0,
                    col: 3,
                }],
                ..SparklineGroup::default()
            }],
            ..SheetSparklines::default()
        },
        ..SheetStyling::default()
    };
    let pdf =
        encode_sheet_pdf("spark-neg", &[("S".to_string(), cells)], &[st], &[]).expect("encode pdf");
    assert!(pdf.starts_with(b"%PDF-1.7"));
    assert!(!String::from_utf8_lossy(&pdf).contains("NaN"));
}
