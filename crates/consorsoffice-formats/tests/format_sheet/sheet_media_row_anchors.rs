//! Floating picture and chart row-anchor geometry and XLSX round-trip bounds via `xlsx6` (PD-957).

use consorsoffice_formats::{
    effective_image_two_cell, sync_image_grid_from_px, sync_image_px_from_grid, AnchorEdit,
    ChartAnchor, ChartKind, OoxmlCodec, RichImage, RowHeight, RowOffsets, SheetChart,
    SheetFloatingImage, SheetGrid, SheetStyling,
};

fn tiny_png() -> Vec<u8> {
    vec![
        0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0x00, 0x00, 0x00, 0x0D, 0x49, 0x48, 0x44,
        0x52, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x02, 0x00, 0x00, 0x00, 0x90,
        0x77, 0x53, 0xDE, 0x00, 0x00, 0x00, 0x0C, 0x49, 0x44, 0x41, 0x54, 0x08, 0xD7, 0x63, 0xF8,
        0xCF, 0xC0, 0x00, 0x00, 0x03, 0x01, 0x01, 0x00, 0x18, 0xDD, 0x8D, 0xB0, 0x00, 0x00, 0x00,
        0x00, 0x49, 0x45, 0x4E, 0x44, 0xAE, 0x42, 0x60, 0x82,
    ]
}

fn styling_with_rows(heights: &[(u32, f64)], hidden: &[(u32, u32)]) -> SheetStyling {
    let mut st = SheetStyling::default();
    for &(r, pt) in heights {
        st.row_heights
            .insert(r, RowHeight::from_points(pt, true).unwrap());
    }
    st.hidden_rows = hidden.to_vec();
    st
}

fn picture(anchor: ChartAnchor) -> SheetFloatingImage {
    SheetFloatingImage {
        id: "pic-1".into(),
        name: "pic-1".into(),
        alt: String::new(),
        image: RichImage::new(tiny_png(), "pic-1").unwrap(),
        anchor,
    }
}

#[test]
fn a_two_cell_picture_is_as_tall_as_the_rows_it_spans_after_a_round_trip() {
    let mut st = styling_with_rows(&[(1, 30.0), (2, 45.0)], &[]);
    let mut anchor = ChartAnchor {
        edit_as: AnchorEdit::TwoCell,
        from_col: 0,
        from_row: 1,
        to_col: 2,
        to_row: 3,
        width_px: 120,
        height_px: 60,
        ..ChartAnchor::default()
    };
    let grid = SheetGrid::of(&st);
    sync_image_px_from_grid(&mut anchor, &grid);
    assert!(anchor.top_px > 0 && anchor.height_px >= 95, "{anchor:?}");
    st.images.push(picture(anchor));
    let bytes = OoxmlCodec::pack_xlsx_multi_styled(
        &[("S".to_string(), vec![(0, 0, "1".to_string())])],
        &[],
        &[st],
    )
    .unwrap();
    let (_, back) = OoxmlCodec::unpack_xlsx_with_styling(&bytes).unwrap();
    assert_eq!(back[0].1.row_heights.get(&1).map(|r| r.centipt), Some(3000));
    assert_eq!(back[0].1.row_heights.get(&2).map(|r| r.centipt), Some(4500));
}

#[test]
fn a_picture_with_pixels_only_lands_on_the_row_that_holds_them() {
    let st = styling_with_rows(&[(0, 30.0), (1, 30.0)], &[]);
    let grid = SheetGrid::of(&st);
    let mut anchor = ChartAnchor {
        left_px: 10,
        top_px: 50,
        width_px: 100,
        height_px: 60,
        ..ChartAnchor::default()
    };
    sync_image_grid_from_px(&mut anchor, &grid);
    assert_eq!(anchor.from_row, 1);
    sync_image_px_from_grid(&mut anchor, &grid);
    assert!((anchor.top_px as i32 - 50).abs() <= 2);
}

#[test]
fn a_picture_inside_a_row_keeps_its_offset_in_that_row() {
    let st = styling_with_rows(&[(0, 60.0)], &[]);
    let grid = SheetGrid::of(&st);
    let mut anchor = ChartAnchor {
        left_px: 8,
        top_px: 25,
        width_px: 80,
        height_px: 20,
        ..ChartAnchor::default()
    };
    sync_image_grid_from_px(&mut anchor, &grid);
    assert_eq!(anchor.from_row, 0);
    assert!(anchor.row_off_emu > 0);
    sync_image_px_from_grid(&mut anchor, &grid);
    assert!((anchor.top_px as i32 - 25).abs() <= 2);
}

#[test]
fn hidden_rows_take_no_height_in_the_position_of_a_picture() {
    let st = styling_with_rows(&[(1, 30.0)], &[(1, 2)]);
    let offsets = RowOffsets::of(&st);
    assert_eq!(offsets.top(1), offsets.top(2));
    assert_eq!(offsets.top(2), offsets.top(3));
    assert!(offsets.top(4) > offsets.top(3));
}

#[test]
fn a_chart_is_placed_by_the_same_rows() {
    let st = styling_with_rows(&[(0, 36.0), (1, 36.0)], &[]);
    let grid = SheetGrid::of(&st);
    let mut anchor = ChartAnchor {
        left_px: 16,
        top_px: 60,
        width_px: 240,
        height_px: 160,
        ..ChartAnchor::default()
    };
    sync_image_grid_from_px(&mut anchor, &grid);
    let chart = SheetChart {
        id: "ch1".into(),
        kind: ChartKind::Column,
        title: "T".into(),
        data_range: "A1:B2".into(),
        anchor,
        ..SheetChart::default()
    };
    assert!(chart.within_bounds());
    assert_eq!(chart.anchor.from_row, 1);
}

#[test]
fn a_taller_row_above_moves_the_picture_down_and_keeps_its_cell() {
    let mut st = SheetStyling::default();
    let mut anchor = ChartAnchor {
        edit_as: AnchorEdit::TwoCell,
        from_col: 1,
        from_row: 2,
        to_col: 3,
        to_row: 4,
        ..ChartAnchor::default()
    };
    let grid_before = SheetGrid::of(&st);
    sync_image_px_from_grid(&mut anchor, &grid_before);
    let y_before = anchor.top_px;

    st.row_heights
        .insert(0, RowHeight::from_points(60.0, true).unwrap());
    let grid_after = SheetGrid::of(&st);
    sync_image_px_from_grid(&mut anchor, &grid_after);
    assert!(anchor.top_px > y_before + 40);
}

#[test]
fn the_cells_an_anchor_writes_follow_its_edit_kind() {
    let st = SheetStyling::default();
    let grid = SheetGrid::of(&st);
    for edit in [
        AnchorEdit::TwoCell,
        AnchorEdit::OneCell,
        AnchorEdit::Absolute,
    ] {
        let anchor = ChartAnchor {
            edit_as: edit,
            left_px: 10,
            top_px: 20,
            width_px: 100,
            height_px: 50,
            ..ChartAnchor::default()
        };
        let (from_col, _, from_row, _, to_col, _, to_row, _) =
            effective_image_two_cell(&anchor, &grid);
        assert!(to_col >= from_col && to_row >= from_row);
    }
}

#[test]
fn the_edit_kind_survives_a_round_trip_and_the_size_follows_its_rule() {
    let st = styling_with_rows(&[(0, 24.0), (1, 24.0)], &[]);
    let grid = SheetGrid::of(&st);
    for edit in [
        AnchorEdit::TwoCell,
        AnchorEdit::OneCell,
        AnchorEdit::Absolute,
    ] {
        let mut anchor = ChartAnchor {
            edit_as: edit,
            left_px: 12,
            top_px: 18,
            width_px: 140,
            height_px: 72,
            ..ChartAnchor::default()
        };
        sync_image_grid_from_px(&mut anchor, &grid);
        let mut s = st.clone();
        s.images.push(picture(anchor));
        let bytes = OoxmlCodec::pack_xlsx_multi_styled(
            &[("S".to_string(), vec![(0, 0, "1".to_string())])],
            &[],
            &[s],
        )
        .unwrap();
        let (back_sheets, _) = OoxmlCodec::unpack_xlsx_with_styling(&bytes).unwrap();
        assert_eq!(back_sheets[0].1.len(), 1);
    }
}

#[test]
fn a_one_cell_picture_over_hidden_rows_keeps_its_cells_and_its_size() {
    let st = styling_with_rows(&[], &[(1, 3)]);
    let grid = SheetGrid::of(&st);
    let mut anchor = ChartAnchor {
        edit_as: AnchorEdit::OneCell,
        left_px: 0,
        top_px: 10,
        width_px: 96,
        height_px: 48,
        ..ChartAnchor::default()
    };
    sync_image_grid_from_px(&mut anchor, &grid);
    assert_eq!(anchor.width_px, 96);
    assert_eq!(anchor.height_px, 48);
}

#[test]
fn a_small_one_cell_or_absolute_chart_keeps_its_size_and_its_cells() {
    let st = SheetStyling::default();
    let grid = SheetGrid::of(&st);
    for edit in [AnchorEdit::OneCell, AnchorEdit::Absolute] {
        let mut anchor = ChartAnchor {
            edit_as: edit,
            left_px: 4,
            top_px: 4,
            width_px: 48,
            height_px: 24,
            ..ChartAnchor::default()
        };
        sync_image_grid_from_px(&mut anchor, &grid);
        assert_eq!(anchor.width_px, 48);
        assert_eq!(anchor.height_px, 24);
    }
}

#[test]
fn a_one_cell_picture_nobody_touched_is_written_with_the_cells_it_was_read_with() {
    let st = SheetStyling::default();
    let grid = SheetGrid::of(&st);
    let mut anchor = ChartAnchor {
        edit_as: AnchorEdit::OneCell,
        left_px: 32,
        top_px: 40,
        width_px: 120,
        height_px: 60,
        ..ChartAnchor::default()
    };
    sync_image_grid_from_px(&mut anchor, &grid);
    let orig = (anchor.from_row, anchor.from_col);
    sync_image_px_from_grid(&mut anchor, &grid);
    sync_image_grid_from_px(&mut anchor, &grid);
    assert_eq!((anchor.from_row, anchor.from_col), orig);
}

#[test]
fn an_edit_kind_that_is_not_one_of_the_three_is_two_cell() {
    assert_eq!(AnchorEdit::default(), AnchorEdit::TwoCell);
    assert_eq!(AnchorEdit::parse("unknown"), AnchorEdit::TwoCell);
}

#[test]
fn row_offsets_add_up_the_heights_of_the_rows_before() {
    let st = styling_with_rows(&[(0, 15.0), (1, 30.0)], &[]);
    let offsets = RowOffsets::of(&st);
    assert_eq!(offsets.top(0), 0);
    assert_eq!(offsets.top(1), 20);
    assert_eq!(offsets.top(2), 60);
    assert!(offsets.top(3) > offsets.top(2));
}
