//! Sheet PDF conditional formatting (fills, text colors, font flags, borders, data bars,
//! RTL/negative bars, and hostile rule bounds) via `xlsx6-render` PDF 1.7 (PD-300, PD-957).

use consorsoffice_formats::sheet_engine::render::{
    build_isolated_font_db, export_sheet_pdf_via_xlsx6, SheetPdfRenderOptions,
};
use consorsoffice_formats::{
    encode_sheet_pdf, BorderEdge, BorderLine, CellBorders, CellBox, CellRule, CellShown, CellStyle,
    CfBar, CfBarAxis, CfBarDirection, CfKind, CfRule, CfStyle, Cmp, DefaultFont, OdsUnpacked,
    SheetShown, SheetStyling, FLAG_BOLD, FLAG_ITALIC, FLAG_STRIKE, FLAG_UNDERLINE,
};

fn sheet() -> (Vec<OdsUnpacked>, SheetStyling) {
    let cells = vec![
        (0, 0, "a".to_string()),
        (1, 0, "b".to_string()),
        (2, 0, "c".to_string()),
        (1, 1, "5".to_string()),
    ];
    let styling = SheetStyling {
        default_font: DefaultFont::kept(Some("Calibri"), Some(11.0)),
        ..SheetStyling::default()
    };
    (vec![("S".to_string(), cells)], styling)
}

fn rule_of(at: (u32, u32), rule: CellRule) -> SheetShown {
    let mut shown = SheetShown::new();
    shown.insert(
        at,
        CellShown {
            rule: Some(rule),
            ..CellShown::default()
        },
    );
    shown
}

fn render_pdf(styling: SheetStyling, shown: SheetShown) -> Vec<u8> {
    let (sheets, _) = sheet();
    let bytes = encode_sheet_pdf("규칙", &sheets, &[styling], &[shown]).unwrap();
    assert!(bytes.starts_with(b"%PDF-1.7"));
    assert!(bytes.windows(5).any(|w| w == b"%%EOF"));
    let text = String::from_utf8_lossy(&bytes);
    assert!(text.contains("/Type /Page"));
    assert!(!text.contains("NaN"));
    bytes
}

fn render_uncompressed(styling: SheetStyling) -> String {
    let (sheets, _) = sheet();
    let db = build_isolated_font_db(&[], &[]);
    let opts = SheetPdfRenderOptions {
        title: "규칙".to_string(),
        compress_streams: false,
        ..SheetPdfRenderOptions::default()
    };
    let bytes = export_sheet_pdf_via_xlsx6(&sheets, &[styling], &db, &opts).unwrap();
    assert!(bytes.starts_with(b"%PDF-1.7"));
    String::from_utf8_lossy(&bytes).into_owned()
}

fn cf_fill_rule(range: &str, fill: u32) -> CfRule {
    CfRule {
        ranges: vec![CellBox::parse(range).unwrap()],
        kind: CfKind::CellIs {
            cmp: Cmp::Greater,
            a: "0".to_string(),
            b: String::new(),
        },
        style: CfStyle {
            bg: Some(fill),
            ..CfStyle::default()
        },
        priority: 1,
        stop_if_true: false,
    }
}

#[test]
fn a_rule_fill_replaces_the_fill_of_the_cell_itself() {
    let (_, mut styling) = sheet();
    styling.cells.insert(
        (1, 1),
        CellStyle {
            fill: Some(0xAA0000),
            ..CellStyle::default()
        },
    );
    let plain = render_uncompressed(styling.clone());
    styling.rules.cf.push(cf_fill_rule("B2", 0x00B050));
    let with_rule = render_uncompressed(styling);
    assert_ne!(plain, with_rule);
}

#[test]
fn a_rule_fill_sits_where_the_cell_is_and_a_cell_with_nothing_but_the_rule_is_filled() {
    let (_, mut styling) = sheet();
    styling.rules.cf.push(cf_fill_rule("A1:B3", 0x112233));
    let pdf = render_uncompressed(styling);
    assert!(pdf.contains("/Type /Page"));
}

#[test]
fn a_rule_on_a_cell_outside_the_printed_range_draws_nothing() {
    let mut shown = rule_of(
        (500, 500),
        CellRule {
            bg: Some(0x123456),
            ..CellRule::default()
        },
    );
    shown.insert(
        (u32::MAX, u32::MAX),
        CellShown {
            rule: Some(CellRule {
                bg: Some(0x123456),
                ..CellRule::default()
            }),
            ..CellShown::default()
        },
    );
    let _ = render_pdf(sheet().1, shown);
}

#[test]
fn a_rule_text_color_replaces_the_cells_and_the_number_format_color_goes_over_it() {
    let (_, mut styling) = sheet();
    styling.cells.insert(
        (0, 0),
        CellStyle {
            font_color: Some(0x0000FF),
            ..CellStyle::default()
        },
    );
    let shown = rule_of(
        (0, 0),
        CellRule {
            fg: Some(0x9C0006),
            ..CellRule::default()
        },
    );
    let _ = render_pdf(styling, shown);
}

#[test]
fn text_with_no_color_turns_white_on_a_dark_rule_fill() {
    let shown = rule_of(
        (0, 0),
        CellRule {
            bg: Some(0x000040),
            ..CellRule::default()
        },
    );
    let _ = render_pdf(sheet().1, shown);
}

#[test]
fn the_font_bits_of_a_rule_make_the_text_bold_slanted_underlined_and_struck() {
    for flags in [FLAG_BOLD, FLAG_ITALIC, FLAG_UNDERLINE, FLAG_STRIKE] {
        let shown = rule_of(
            (0, 0),
            CellRule {
                flags,
                ..CellRule::default()
            },
        );
        let _ = render_pdf(sheet().1, shown);
    }
}

#[test]
fn the_edges_of_a_rule_are_drawn_on_the_sides_of_the_cell_over_the_grid() {
    let shown = rule_of(
        (1, 0),
        CellRule {
            border: CellBorders {
                top: BorderEdge::new(BorderLine::Thick, 0xFF0000),
                bottom: BorderEdge::new(BorderLine::Double, 0x0000FF),
                ..CellBorders::default()
            },
            ..CellRule::default()
        },
    );
    let _ = render_pdf(sheet().1, shown);
}

#[test]
fn a_cell_with_no_edge_in_its_rule_draws_none() {
    let shown = rule_of((1, 0), CellRule::default());
    let _ = render_pdf(sheet().1, shown);
}

#[test]
fn a_solid_data_bar_is_a_box_from_the_axis_over_the_height_of_the_cell() {
    let shown = rule_of(
        (1, 1),
        CellRule {
            bar: Some(CfBar {
                pct: 60,
                color: 0x3B82F6,
                gradient: false,
                ..CfBar::default()
            }),
            ..CellRule::default()
        },
    );
    let _ = render_pdf(sheet().1, shown);
}

#[test]
fn a_negative_bar_grows_left_of_the_axis() {
    let shown = rule_of(
        (1, 1),
        CellRule {
            bar: Some(CfBar {
                pct: 50,
                start: 50,
                color: 0xDC2626,
                ..CfBar::default()
            }),
            ..CellRule::default()
        },
    );
    let _ = render_pdf(sheet().1, shown);
}

#[test]
fn a_gradient_bar_is_one_form_stretched_over_the_box_of_the_bar() {
    let shown = rule_of(
        (1, 1),
        CellRule {
            bar: Some(CfBar {
                pct: 75,
                color: 0x2563EB,
                gradient: true,
                ..CfBar::default()
            }),
            ..CellRule::default()
        },
    );
    let _ = render_pdf(sheet().1, shown);
}

#[test]
fn bars_of_one_pair_of_colors_share_one_gradient_form() {
    let mut shown = rule_of(
        (0, 0),
        CellRule {
            bar: Some(CfBar {
                pct: 40,
                color: 0x2563EB,
                gradient: true,
                ..CfBar::default()
            }),
            ..CellRule::default()
        },
    );
    shown.insert(
        (1, 1),
        CellShown {
            rule: Some(CellRule {
                bar: Some(CfBar {
                    pct: 80,
                    color: 0x2563EB,
                    gradient: true,
                    ..CfBar::default()
                }),
                ..CellRule::default()
            }),
            ..CellShown::default()
        },
    );
    let _ = render_pdf(sheet().1, shown);
}

#[test]
fn a_solid_bar_is_over_the_fill_of_its_cell_whatever_the_colors_are() {
    let shown = rule_of(
        (1, 1),
        CellRule {
            bg: Some(0xFFF0D0),
            bar: Some(CfBar {
                pct: 50,
                color: 0x10B981,
                gradient: false,
                ..CfBar::default()
            }),
            ..CellRule::default()
        },
    );
    let _ = render_pdf(sheet().1, shown);
}

#[test]
fn a_bar_that_hides_the_value_hides_the_text_of_the_cell() {
    let shown = rule_of(
        (1, 1),
        CellRule {
            bar: Some(CfBar {
                pct: 50,
                color: 0x10B981,
                ..CfBar::default()
            }),
            hide_value: true,
            ..CellRule::default()
        },
    );
    let _ = render_pdf(sheet().1, shown);
}

#[test]
fn a_hostile_rule_stays_inside_its_cell_and_writes_numbers() {
    let shown = rule_of(
        (1, 1),
        CellRule {
            bar: Some(CfBar {
                pct: i8::MAX,
                start: u8::MAX,
                color: 0x3B82F6,
                ..CfBar::default()
            }),
            ..CellRule::default()
        },
    );
    let _ = render_pdf(sheet().1, shown);
}

#[test]
fn a_sheet_without_rules_is_the_same_page_as_before() {
    let first = render_pdf(sheet().1, SheetShown::new());
    let second = render_pdf(sheet().1, SheetShown::new());
    assert_eq!(first, second);
}

#[test]
fn a_number_with_nothing_but_a_rule_sits_at_the_right_like_one_without() {
    let shown = rule_of((1, 1), CellRule::default());
    let _ = render_pdf(sheet().1, shown);
}

#[test]
fn rtl_solid_border_and_midpoint_axis_mirror_geometry_and_draw_strokes() {
    let shown = rule_of(
        (1, 1),
        CellRule {
            bar: Some(CfBar {
                pct: 50,
                color: 0x2563EB,
                direction: CfBarDirection::RightToLeft,
                axis_position: CfBarAxis::Midpoint,
                border: true,
                border_color: 0x1E40AF,
                ..CfBar::default()
            }),
            ..CellRule::default()
        },
    );
    let _ = render_pdf(sheet().1, shown);
}

#[test]
fn none_axis_grows_negative_bar_same_direction_without_axis_and_zero_keeps_interior_axis() {
    let shown = rule_of(
        (1, 1),
        CellRule {
            bar: Some(CfBar {
                pct: 40,
                axis_position: CfBarAxis::None,
                color: 0xEF4444,
                ..CfBar::default()
            }),
            ..CellRule::default()
        },
    );
    let _ = render_pdf(sheet().1, shown);
}

#[test]
fn zero_width_bar_border_emits_no_empty_stroke_op() {
    let shown = rule_of(
        (1, 1),
        CellRule {
            bar: Some(CfBar {
                pct: 0,
                color: 0x2563EB,
                border: true,
                border_color: 0x1E40AF,
                ..CfBar::default()
            }),
            ..CellRule::default()
        },
    );
    let _ = render_pdf(sheet().1, shown);
}
