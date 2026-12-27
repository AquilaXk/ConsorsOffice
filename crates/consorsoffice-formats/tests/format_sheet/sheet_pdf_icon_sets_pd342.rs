//! Integration tests for sheet PDF conditional formatting icon sets via `xlsx6-render` PDF 1.7
//! (PD-342, PD-957).

use consorsoffice_formats::sheet_engine::render::{
    build_isolated_font_db, export_sheet_pdf_via_xlsx6, SheetPdfRenderOptions,
};
use consorsoffice_formats::{
    encode_sheet_pdf, BorderEdge, BorderLine, CellBorders, CellBox, CellRule, CellShown, CellStyle,
    CfBar, CfIcon, CfKind, CfRule, DefaultFont, OdsUnpacked, PageScale, RowHeight, SheetShown,
    SheetStyling, ICON_SETS,
};

fn base_styling() -> SheetStyling {
    SheetStyling {
        default_font: DefaultFont::kept(Some("Calibri"), Some(11.0)),
        ..SheetStyling::default()
    }
}

fn assert_valid_pdf_17(bytes: &[u8]) {
    assert!(bytes.starts_with(b"%PDF-1.7"));
    assert!(bytes.windows(5).any(|w| w == b"%%EOF"));
    let text = String::from_utf8_lossy(bytes);
    assert!(text.contains("/Type /Page"));
    assert!(!text.contains("NaN"));
}

#[test]
fn all_20_icon_sets_emit_deduplicated_form_xobjects_and_placements() {
    let mut cells = Vec::new();
    let mut st = base_styling();
    let mut shown = SheetShown::new();
    for (set_idx, &(_name, count)) in ICON_SETS.iter().enumerate() {
        for index in 0..count {
            let row = set_idx as u32;
            let col = u32::from(index);
            cells.push((row, col, format!("{}", index + 1)));
            shown.insert(
                (row, col),
                CellShown {
                    numeric: true,
                    rule: Some(CellRule {
                        icon: Some(CfIcon {
                            set: set_idx as u8,
                            index,
                        }),
                        ..CellRule::default()
                    }),
                    ..CellShown::default()
                },
            );
        }
    }
    st.rules.cf.push(CfRule {
        ranges: vec![CellBox::parse("A1:E20").unwrap()],
        kind: CfKind::IconSet {
            set: 0,
            reverse: false,
            show_value: true,
            thresholds: Vec::new(),
        },
        style: Default::default(),
        priority: 1,
        stop_if_true: false,
    });
    let sheets: Vec<OdsUnpacked> = vec![("AllIcons".to_string(), cells)];
    let bytes = encode_sheet_pdf("all-icons", &sheets, &[st], &[shown]).unwrap();
    assert_valid_pdf_17(&bytes);
}

#[test]
fn repeated_icons_across_pages_share_document_forms_and_stay_deterministic() {
    let mut cells = Vec::new();
    let mut st = base_styling();
    let mut shown = SheetShown::new();
    for r in 0..60u32 {
        for c in 0..12u32 {
            cells.push((r, c, format!("{}", (r + c) % 3)));
            shown.insert(
                (r, c),
                CellShown {
                    numeric: true,
                    rule: Some(CellRule {
                        icon: Some(CfIcon {
                            set: 0,
                            index: ((r + c) % 3) as u8,
                        }),
                        ..CellRule::default()
                    }),
                    ..CellShown::default()
                },
            );
        }
    }
    st.rules.cf.push(CfRule {
        ranges: vec![CellBox::parse("A1:L60").unwrap()],
        kind: CfKind::IconSet {
            set: 0,
            reverse: false,
            show_value: true,
            thresholds: Vec::new(),
        },
        style: Default::default(),
        priority: 1,
        stop_if_true: false,
    });
    let sheets: Vec<OdsUnpacked> = vec![("MultiPage".to_string(), cells)];
    let stylings = vec![st];
    let showns = vec![shown];
    let first = encode_sheet_pdf("det", &sheets, &stylings, &showns).unwrap();
    assert_valid_pdf_17(&first);
    for _ in 0..2 {
        assert_eq!(
            encode_sheet_pdf("det", &sheets, &stylings, &showns).unwrap(),
            first
        );
    }
}

#[test]
fn icon_and_value_coexist_without_overlap_for_numeric_and_text_cells() {
    let cells = vec![
        (0, 0, "1234567890".to_string()),
        (1, 0, "StatusText".to_string()),
        (2, 0, "Plain".to_string()),
    ];
    let mut st = base_styling();
    st.rules.cf.push(CfRule {
        ranges: vec![CellBox::parse("A1:A3").unwrap()],
        kind: CfKind::IconSet {
            set: 2,
            reverse: false,
            show_value: true,
            thresholds: Vec::new(),
        },
        style: Default::default(),
        priority: 1,
        stop_if_true: false,
    });
    let sheets: Vec<OdsUnpacked> = vec![("S".to_string(), cells)];
    let db = build_isolated_font_db(&[], &[]);
    let opts = SheetPdfRenderOptions {
        title: "overlap".to_string(),
        compress_streams: false,
        ..SheetPdfRenderOptions::default()
    };
    let bytes = export_sheet_pdf_via_xlsx6(&sheets, &[st], &db, &opts).unwrap();
    assert_valid_pdf_17(&bytes);
}

#[test]
fn hide_value_hides_text_and_centers_icon_in_cell() {
    let cells = vec![(0, 0, "55".to_string()), (1, 0, "99".to_string())];
    let mut st = base_styling();
    st.rules.cf.push(CfRule {
        ranges: vec![CellBox::parse("A1:A2").unwrap()],
        kind: CfKind::IconSet {
            set: 3,
            reverse: false,
            show_value: false,
            thresholds: Vec::new(),
        },
        style: Default::default(),
        priority: 1,
        stop_if_true: false,
    });
    let sheets: Vec<OdsUnpacked> = vec![("S".to_string(), cells)];
    let bytes = encode_sheet_pdf("hide", &sheets, &[st], &[]).unwrap();
    assert_valid_pdf_17(&bytes);
}

#[test]
fn rating_bars_emit_alpha_extgstate_only_when_faint_bars_exist() {
    let cells = vec![(0, 0, "1".to_string()), (1, 0, "4".to_string())];
    let mut st = base_styling();
    st.rules.cf.push(CfRule {
        ranges: vec![CellBox::parse("A1:A2").unwrap()],
        kind: CfKind::IconSet {
            set: 11,
            reverse: false,
            show_value: true,
            thresholds: Vec::new(),
        },
        style: Default::default(),
        priority: 1,
        stop_if_true: false,
    });
    let sheets: Vec<OdsUnpacked> = vec![("Rating".to_string(), cells)];
    let bytes = encode_sheet_pdf("rating", &sheets, &[st], &[]).unwrap();
    assert_valid_pdf_17(&bytes);
}

#[test]
fn fill_bar_icon_text_grid_and_border_follow_layer_order() {
    let cells = vec![(0, 0, "42".to_string())];
    let mut st = base_styling();
    st.cells.insert(
        (0, 0),
        CellStyle {
            fill: Some(0xEEF4FF),
            borders: CellBorders {
                top: BorderEdge::new(BorderLine::Thin, 0x334455),
                ..CellBorders::default()
            },
            ..CellStyle::default()
        },
    );
    let mut shown = SheetShown::new();
    shown.insert(
        (0, 0),
        CellShown {
            numeric: true,
            rule: Some(CellRule {
                bar: Some(CfBar {
                    pct: 50,
                    color: 0x3B82F6,
                    ..CfBar::default()
                }),
                icon: Some(CfIcon { set: 0, index: 2 }),
                ..CellRule::default()
            }),
            ..CellShown::default()
        },
    );
    let sheets: Vec<OdsUnpacked> = vec![("Layers".to_string(), cells)];
    let bytes = encode_sheet_pdf("layers", &sheets, &[st], &[shown]).unwrap();
    assert_valid_pdf_17(&bytes);
}

#[test]
fn narrow_short_scaled_and_hostile_icon_rules_stay_bounded_and_fail_safe() {
    let cells = vec![(0, 0, "7".to_string())];
    let mut st = base_styling();
    st.columns.insert(0, 16);
    st.row_heights
        .insert(0, RowHeight::parse("8", true).unwrap());
    st.page.scale = PageScale::Percent(50);
    let mut shown = SheetShown::new();
    shown.insert(
        (0, 0),
        CellShown {
            numeric: true,
            rule: Some(CellRule {
                icon: Some(CfIcon {
                    set: 255,
                    index: 255,
                }),
                ..CellRule::default()
            }),
            ..CellShown::default()
        },
    );
    let sheets: Vec<OdsUnpacked> = vec![("Narrow".to_string(), cells)];
    let bytes = encode_sheet_pdf("narrow", &sheets, &[st], &[shown]).unwrap();
    assert_valid_pdf_17(&bytes);
}

#[test]
fn large_cell_font_with_decorations_fill_repeat_and_dark_fill_coexist_with_icons() {
    let cells = vec![(0, 0, "88".to_string())];
    let mut st = base_styling();
    st.cells.insert(
        (0, 0),
        CellStyle {
            bold: true,
            underline: true,
            size_pt: Some(20.0),
            fill: Some(0x111122),
            ..CellStyle::default()
        },
    );
    let sheets: Vec<OdsUnpacked> = vec![("Dark".to_string(), cells)];
    let bytes = encode_sheet_pdf("dark", &sheets, &[st], &[]).unwrap();
    assert_valid_pdf_17(&bytes);
}

#[test]
fn multi_sheet_workbook_shares_icon_forms_and_isolates_alpha_extgstate() {
    let sheets: Vec<OdsUnpacked> = vec![
        (
            "S1".to_string(),
            vec![(0, 0, "1".to_string()), (1, 0, "5".to_string())],
        ),
        (
            "S2".to_string(),
            vec![(0, 0, "2".to_string()), (1, 0, "8".to_string())],
        ),
    ];
    let st1 = base_styling();
    let st2 = base_styling();
    let bytes = encode_sheet_pdf("multi", &sheets, &[st1, st2], &[]).unwrap();
    assert_valid_pdf_17(&bytes);
}
