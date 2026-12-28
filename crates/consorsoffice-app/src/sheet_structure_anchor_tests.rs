//! Floating pictures, charts and shapes across row, column and cell edits (PD-1100): every anchor kind
//! moves and sizes with the cells it is anchored to, and a cell shift touches only the moved rows or
//! columns.

use super::*;
use consorsoffice_formats::StrictJsonValue;

const COL_PX: u64 = 72;
const ROW_PX: u64 = 22;

fn call(body: &str) -> StrictJsonValue {
    let res = ConsorsOfficeIpcRouter::dispatch("evaluate_sheet", body).unwrap();
    StrictJsonValue::parse(&res).unwrap()
}

fn open_sheet() -> String {
    let res = call("{\"sessionAction\":\"open\",\"sheets\":[\"S\"]}");
    res.as_object().unwrap()[0].1.as_str().unwrap().to_string()
}

fn field<'a>(v: &'a StrictJsonValue, key: &str) -> &'a StrictJsonValue {
    StrictJsonValue::get_field(v.as_object().unwrap(), key).unwrap()
}

fn num(v: &StrictJsonValue, key: &str) -> u64 {
    StrictJsonValue::get_field(v.as_object().unwrap(), key)
        .and_then(StrictJsonValue::as_u64)
        .unwrap_or_else(|| panic!("no number {key} in {}", v.to_json_string()))
}

/// Geometry of one floating object on the 72 x 22 px default grid.
#[derive(Clone, Copy)]
struct Geom {
    from_col: u32,
    from_row: u32,
    to_col: u32,
    to_row: u32,
    left: u32,
    top: u32,
    width: u32,
    height: u32,
}

fn anchor_json(kind: &str, edit_as: &str, g: Geom) -> String {
    let size_keys = if kind == "chart" {
        format!(
            r#""left":{},"top":{},"width":{},"height":{}"#,
            g.left, g.top, g.width, g.height
        )
    } else {
        format!(
            r#""leftPx":{},"topPx":{},"widthPx":{},"heightPx":{}"#,
            g.left, g.top, g.width, g.height
        )
    };
    format!(
        r#"{{"fromCol":{},"fromRow":{},"colOffEmu":0,"rowOffEmu":0,"toCol":{},"toRow":{},"toColOffEmu":0,"toRowOffEmu":0,{size_keys},"editAs":"{edit_as}"}}"#,
        g.from_col, g.from_row, g.to_col, g.to_row
    )
}

fn object_json(kind: &str, id: &str, edit_as: &str, g: Geom) -> String {
    let anchor = anchor_json(kind, edit_as, g);
    match kind {
        "image" => format!(
            r#"{{"id":"{id}","name":"{id}","mime":"image/png","imageId":"x","anchor":{anchor}}}"#
        ),
        "chart" => format!(
            r#"{{"id":"{id}","chartType":"column","title":"t","dataRange":"A1:B3","series":[{{"name":"s","valuesRef":"S!$B$2:$B$3"}}],"anchor":{anchor}}}"#
        ),
        "shape" => format!(r#"{{"id":"{id}","kind":"rect","text":"A","anchor":{anchor}}}"#),
        other => panic!("unknown kind {other}"),
    }
}

/// The anchor kind's geometry for C4:E7 (zero-based columns 2..4, rows 3..6) on the default grid.
fn base_geom(edit_as: &str) -> Geom {
    match edit_as {
        "twoCell" => Geom {
            from_col: 2,
            from_row: 3,
            to_col: 4,
            to_row: 6,
            left: 2 * COL_PX as u32,
            top: 3 * ROW_PX as u32,
            width: (4 - 2) * COL_PX as u32,
            height: (6 - 3) * ROW_PX as u32,
        },
        "oneCell" => Geom {
            from_col: 2,
            from_row: 3,
            to_col: 4,
            to_row: 6,
            left: 2 * COL_PX as u32,
            top: 3 * ROW_PX as u32,
            width: 100,
            height: 80,
        },
        "absolute" => Geom {
            from_col: 1,
            from_row: 4,
            to_col: 2,
            to_row: 8,
            left: 100,
            top: 100,
            width: 100,
            height: 80,
        },
        other => panic!("unknown edit kind {other}"),
    }
}

fn outside_geom(edit_as: &str, rows_scope: bool) -> Geom {
    let (from_col, from_row, to_col, to_row) = if rows_scope {
        // Rows 0..=1 lie outside the rows [3, 6] of a column cell shift.
        (2, 0, 4, 1)
    } else {
        // Columns 6..=8 lie outside the columns [2, 4] of a row cell shift.
        (6, 3, 8, 6)
    };
    match edit_as {
        "twoCell" => Geom {
            from_col,
            from_row,
            to_col,
            to_row,
            left: from_col * COL_PX as u32,
            top: from_row * ROW_PX as u32,
            width: (to_col - from_col) * COL_PX as u32,
            height: (to_row - from_row) * ROW_PX as u32,
        },
        "oneCell" => Geom {
            from_col,
            from_row,
            to_col,
            to_row,
            left: from_col * COL_PX as u32,
            top: from_row * ROW_PX as u32,
            width: 100,
            height: 80,
        },
        "absolute" => base_geom(edit_as),
        other => panic!("unknown edit kind {other}"),
    }
}

#[derive(Clone, Copy, Debug)]
enum Path {
    RowInsert,
    RowDelete,
    ColInsert,
    ColDelete,
    CellInsertRight,
    CellInsertDown,
    CellDeleteLeft,
    CellDeleteUp,
}

impl Path {
    fn request(self, id: &str, field: &str, value: &str) -> String {
        let (axis, op, at, count, extra) = match self {
            Self::RowInsert => ("row", "insert", 3, 2, ""),
            Self::RowDelete => ("row", "delete", 2, 2, ""),
            Self::ColInsert => ("col", "insert", 3, 1, ""),
            Self::ColDelete => ("col", "delete", 1, 1, ""),
            Self::CellInsertRight => ("col", "insert", 3, 1, r#","rows":[4,7]"#),
            Self::CellInsertDown => ("row", "insert", 3, 1, r#","cols":[3,5]"#),
            Self::CellDeleteLeft => ("col", "delete", 2, 1, r#","rows":[4,7]"#),
            Self::CellDeleteUp => ("row", "delete", 2, 1, r#","cols":[3,5]"#),
        };
        format!(
            r#"{{"sessionAction":"structure","session":"{id}","sheet":"S","axis":"{axis}","op":"{op}","at":{at},"count":{count}{extra},"{field}":{value}}}"#
        )
    }

    fn is_scoped(self) -> bool {
        matches!(
            self,
            Self::CellInsertRight
                | Self::CellInsertDown
                | Self::CellDeleteLeft
                | Self::CellDeleteUp
        )
    }

    /// Whether this scoped path limits rows (a column cell shift) rather than columns.
    fn scopes_rows(self) -> bool {
        matches!(self, Self::CellInsertRight | Self::CellDeleteLeft)
    }

    /// The new corners of C4:E7 after the edit.
    fn moved_corners(self) -> (u32, u32, u32, u32) {
        match self {
            Self::RowInsert => (2, 5, 4, 8),
            Self::RowDelete => (2, 1, 4, 4),
            Self::ColInsert | Self::CellInsertRight => (3, 3, 5, 6),
            Self::ColDelete | Self::CellDeleteLeft => (1, 3, 3, 6),
            Self::CellInsertDown => (2, 4, 4, 7),
            Self::CellDeleteUp => (2, 2, 4, 5),
        }
    }
}

fn pixels(kind: &str, anchor: &StrictJsonValue) -> (u64, u64, u64, u64) {
    let (left, top, width, height) = if kind == "chart" {
        ("left", "top", "width", "height")
    } else {
        ("leftPx", "topPx", "widthPx", "heightPx")
    };
    (
        num(anchor, left),
        num(anchor, top),
        num(anchor, width),
        num(anchor, height),
    )
}

fn response_anchors(res: &StrictJsonValue, kind: &str) -> Vec<StrictJsonValue> {
    let key = match kind {
        "image" => "images",
        "chart" => "charts",
        "shape" => "shapes",
        other => panic!("unknown kind {other}"),
    };
    field(res, key)
        .as_array()
        .unwrap()
        .iter()
        .map(|item| field(item, "anchor").clone())
        .collect()
}

fn edit_as_of(anchor: &StrictJsonValue) -> &str {
    StrictJsonValue::get_field(anchor.as_object().unwrap(), "editAs")
        .and_then(StrictJsonValue::as_str)
        .unwrap_or("twoCell")
}

#[test]
fn every_anchor_kind_follows_row_column_and_cell_edits() {
    let id = open_sheet();
    let paths = [
        Path::RowInsert,
        Path::RowDelete,
        Path::ColInsert,
        Path::ColDelete,
        Path::CellInsertRight,
        Path::CellInsertDown,
        Path::CellDeleteLeft,
        Path::CellDeleteUp,
    ];
    for path in paths {
        for kind in ["image", "chart", "shape"] {
            let mut objects = Vec::new();
            for edit_as in ["twoCell", "oneCell", "absolute"] {
                objects.push(object_json(
                    kind,
                    &format!("{kind}-in-{edit_as}"),
                    edit_as,
                    base_geom(edit_as),
                ));
            }
            if path.is_scoped() {
                for edit_as in ["twoCell", "oneCell", "absolute"] {
                    objects.push(object_json(
                        kind,
                        &format!("{kind}-out-{edit_as}"),
                        edit_as,
                        outside_geom(edit_as, path.scopes_rows()),
                    ));
                }
            }
            let field_key = match kind {
                "image" => "images",
                "chart" => "charts",
                "shape" => "shapes",
                _ => unreachable!(),
            };
            let body = path.request(&id, field_key, &format!("[{}]", objects.join(",")));
            let res = call(&body);
            let anchors = response_anchors(&res, kind);
            assert_eq!(anchors.len(), objects.len(), "{kind} {path:?}");

            let (nc, nr, tc, tr) = path.moved_corners();
            let two = &anchors[0];
            assert_eq!(edit_as_of(two), "twoCell");
            assert_eq!(
                (
                    num(two, "fromCol"),
                    num(two, "fromRow"),
                    num(two, "toCol"),
                    num(two, "toRow")
                ),
                (u64::from(nc), u64::from(nr), u64::from(tc), u64::from(tr)),
                "{kind} {path:?} two-cell cells"
            );
            assert_eq!(
                pixels(kind, two),
                (
                    u64::from(nc) * COL_PX,
                    u64::from(nr) * ROW_PX,
                    u64::from(tc - nc) * COL_PX,
                    u64::from(tr - nr) * ROW_PX,
                ),
                "{kind} {path:?} two-cell pixels"
            );

            let one = &anchors[1];
            assert_eq!(edit_as_of(one), "oneCell");
            assert_eq!(
                (num(one, "fromCol"), num(one, "fromRow")),
                (u64::from(nc), u64::from(nr)),
                "{kind} {path:?} one-cell start"
            );
            assert_eq!(
                pixels(kind, one),
                (u64::from(nc) * COL_PX, u64::from(nr) * ROW_PX, 100, 80,),
                "{kind} {path:?} one-cell pixels keep their size"
            );

            let abs = &anchors[2];
            assert_eq!(edit_as_of(abs), "absolute");
            assert_eq!(
                pixels(kind, abs),
                (100, 100, 100, 80),
                "{kind} {path:?} absolute keeps its place and size"
            );

            if path.is_scoped() {
                for (idx, edit_as) in ["twoCell", "oneCell", "absolute"].into_iter().enumerate() {
                    let outside = &anchors[3 + idx];
                    let g = outside_geom(edit_as, path.scopes_rows());
                    assert_eq!(edit_as_of(outside), edit_as);
                    assert_eq!(
                        pixels(kind, outside),
                        (
                            u64::from(g.left),
                            u64::from(g.top),
                            u64::from(g.width),
                            u64::from(g.height)
                        ),
                        "{kind} {path:?} {edit_as} outside the moved band does not move"
                    );
                }
            }
        }
    }
}

/// A cell shift maps each anchor corner only when that corner's row (a column edit) or column (a row
/// edit) is inside the moved band: the start corner moves and the end corner outside the band stays.
#[test]
fn a_scoped_cell_shift_moves_each_anchor_corner_on_its_own_row_or_column() {
    let id = open_sheet();
    let mut images = Vec::new();
    for edit_as in ["twoCell", "oneCell", "absolute"] {
        images.push(object_json(
            "image",
            &format!("partial-{edit_as}"),
            edit_as,
            base_geom(edit_as),
        ));
    }
    // Shift cells right on row 4 only (zero-based row 3): only the start corner C4 is in the band.
    let res = call(&format!(
        r#"{{"sessionAction":"structure","session":"{id}","sheet":"S","axis":"col","op":"insert","at":3,"count":1,"rows":[4,4],"images":[{}]}}"#,
        images.join(",")
    ));
    let anchors = response_anchors(&res, "image");
    let two = &anchors[0];
    assert_eq!(
        (
            num(two, "fromCol"),
            num(two, "fromRow"),
            num(two, "toCol"),
            num(two, "toRow")
        ),
        (3, 3, 4, 6),
        "the moved row start corner moves, the row outside the band keeps its end"
    );
    assert_eq!(
        pixels("image", two),
        (3 * COL_PX, 3 * ROW_PX, COL_PX, 3 * ROW_PX)
    );
    let one = &anchors[1];
    assert_eq!((num(one, "fromCol"), num(one, "fromRow")), (3, 3));
    assert_eq!(pixels("image", one), (3 * COL_PX, 3 * ROW_PX, 100, 80));
    let abs = &anchors[2];
    assert_eq!(pixels("image", abs), (100, 100, 100, 80));
}
