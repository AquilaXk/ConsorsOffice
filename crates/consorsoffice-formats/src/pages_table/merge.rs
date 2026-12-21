//! Table merge-region decoder for Pages IWA tables.
//!
//! Reads merged cell spans from the primary region map (`store.13`) and falls back to
//! the merge-owner formula store (`model.47`) when the region map yields no entries.
//! Both paths stream nested messages with `for_each_sub` and enforce a fail-closed cap
//! of `MAX_TABLE_CELLS / 2` regions.

use super::{reference, MAX_TABLE_CELLS};
use crate::pages_proto::{zigzag_decode, Message, ObjectTable};
use crate::pages_schema::table;
use crate::CellMerge;

const PACKED_LOW_MASK: u64 = 0xFFFF;
const PACKED_SHIFT: u32 = 16;
const PACKED_MAX: u64 = u32::MAX as u64;
const NODE_SINGLE_CELL: u64 = 36;
const NODE_COLON_TRACT: u64 = 67;
/// Every valid merge covers at least two cells, bounding valid merge count at half the cell cap.
const MAX_REGIONS: usize = MAX_TABLE_CELLS / 2;

/// Unpacks `(high_u16, low_u16)` from a 32-bit packed coordinate varint.
fn unpack_pair(packed: u64) -> Option<(u32, u32)> {
    (packed <= PACKED_MAX).then_some((
        (packed >> PACKED_SHIFT) as u32,
        (packed & PACKED_LOW_MASK) as u32,
    ))
}

fn decode_region_entry(range: &Message<'_>) -> Option<CellMerge> {
    let (row, col) = unpack_pair(range.varint(table::RANGE_ORIGIN)?)?;
    let (row_span, col_span) = unpack_pair(range.varint(table::RANGE_SIZE)?)?;
    Some(CellMerge {
        row,
        col,
        row_span,
        col_span,
    })
}

fn read_region_map(objects: &ObjectTable, store: &Message<'_>) -> Vec<CellMerge> {
    let Some(map) = reference(store, table::STORE_MERGE_REGION_MAP)
        .and_then(|id| objects.get(id))
        .and_then(|obj| Message::parse(&obj.payload).ok())
    else {
        return Vec::new();
    };
    let mut regions = Vec::new();
    let mut seen = 0usize;
    let res = map.for_each_sub(table::MERGE_RANGES, |entry| {
        if seen < MAX_REGIONS {
            seen += 1;
            if let Some(merge) = decode_region_entry(&entry) {
                regions.push(merge);
            }
        }
        Ok(())
    });
    if res.is_err() {
        return Vec::new();
    }
    regions
}

fn decode_axis_span(tract: &Message<'_>, field: u32) -> Option<(u64, u64)> {
    let range = tract.sub(field).ok().flatten()?;
    let begin = range.varint(table::TRACT_BEGIN)?;
    let end = range.varint(table::TRACT_END).unwrap_or(begin);
    (end >= begin).then_some((begin, end))
}

fn decode_zigzag_coord(node: &Message<'_>, field: u32) -> Option<u32> {
    let raw = node.sub(field).ok().flatten()?.varint(1)?;
    u32::try_from(zigzag_decode(raw)).ok()
}

fn decode_ast_node(node: &Message<'_>) -> Option<CellMerge> {
    match node.varint(table::NODE_KIND)? {
        NODE_COLON_TRACT => {
            let tract = node.sub(table::NODE_COLON_TRACT).ok().flatten()?;
            let cols = decode_axis_span(&tract, table::TRACT_COLUMNS)?;
            let rows = decode_axis_span(&tract, table::TRACT_ROWS)?;
            let row_span = (rows.1 - rows.0).checked_add(1)?;
            let col_span = (cols.1 - cols.0).checked_add(1)?;
            Some(CellMerge {
                row: u32::try_from(rows.0).ok()?,
                col: u32::try_from(cols.0).ok()?,
                row_span: u32::try_from(row_span).ok()?,
                col_span: u32::try_from(col_span).ok()?,
            })
        }
        NODE_SINGLE_CELL => Some(CellMerge {
            row: decode_zigzag_coord(node, table::NODE_ROW)?,
            col: decode_zigzag_coord(node, table::NODE_COLUMN)?,
            row_span: 1,
            col_span: 1,
        }),
        _ => None,
    }
}

fn decode_formula_pair(pair: &Message<'_>) -> Option<CellMerge> {
    let node_container = pair
        .sub(table::OWNER_PAIR_FORMULA)
        .ok()
        .flatten()?
        .sub(table::FORMULA_NODES)
        .ok()
        .flatten()?;
    let mut found = None;
    node_container
        .for_each_sub(table::NODE_LIST, |node| {
            if found.is_none() {
                found = decode_ast_node(&node);
            }
            Ok(())
        })
        .ok()?;
    found
}

fn read_owner_formulas(model: &Message<'_>) -> Vec<CellMerge> {
    let Some(formula_store) = model
        .sub(table::MODEL_MERGE_OWNER)
        .ok()
        .flatten()
        .and_then(|owner| owner.sub(table::OWNER_FORMULA_STORE).ok().flatten())
    else {
        return Vec::new();
    };
    let mut regions = Vec::new();
    let mut seen = 0usize;
    let res = formula_store.for_each_sub(table::OWNER_STORE_PAIRS, |pair| {
        if seen < MAX_REGIONS {
            seen += 1;
            if let Some(merge) = decode_formula_pair(&pair) {
                regions.push(merge);
            }
        }
        Ok(())
    });
    if res.is_err() {
        return Vec::new();
    }
    regions
}

/// Decodes merged cell regions from the region map first, falling back to owner formulas.
pub(super) fn read_merges(
    objects: &ObjectTable,
    model: &Message,
    store: &Message,
) -> Vec<CellMerge> {
    let primary = read_region_map(objects, store);
    if primary.is_empty() {
        read_owner_formulas(model)
    } else {
        primary
    }
}
