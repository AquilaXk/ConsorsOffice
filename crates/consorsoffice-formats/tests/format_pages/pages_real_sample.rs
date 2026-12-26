//! Structural check against a real, locally provided `.pages` file (never committed).
//!
//! Run with `CONSORSOFFICE_PAGES_SAMPLE=<path> cargo test -p consorsoffice-formats --test
//! pages_real_sample -- --ignored --nocapture`. Only counts are printed; no document text.

use std::collections::{BTreeMap, BTreeSet};
use std::time::Instant;

use consorsoffice_formats::pages_engine::{
    inspect_pages_package, FieldValue, InspectedPagesPackage, RawMessage,
};
use consorsoffice_formats::{
    DecodedContent, DocumentFormat, RichBlock, RichDocument, RichLineSpacing,
    UniversalFormatConverter,
};

#[derive(Default)]
struct TargetCoverage {
    model47_wrappers: usize,
    model47_pairs: usize,
    model47_nodes: usize,
    equations_2015: usize,
    equations_3005_ext: usize,
    number_attachments_2043: usize,
    sections: usize,
    sections_nondefault_flags: usize,
    header_footer_lists: usize,
    nonempty_header_footer_zones: usize,
    chart_types: BTreeSet<u64>,
    document_columns: usize,
    legacy_chart_objects: usize,
    legacy_chart_grids: usize,
    line_spacing_modes: [usize; 5],
    other_line_spacing_modes: usize,
}

fn is_equation_ext(field: u32) -> bool {
    (100..=103).contains(&field)
}

fn storage_has_text(pkg: &InspectedPagesPackage, id: u64) -> bool {
    pkg.object(id)
        .and_then(|o| o.primary_message())
        .is_some_and(|m| m.get_all_bytes(3).into_iter().any(|b| !b.is_empty()))
}

fn collect_coverage(bytes: &[u8], doc: &RichDocument) -> TargetCoverage {
    let mut out = TargetCoverage {
        document_columns: doc
            .blocks
            .iter()
            .filter(|b| matches!(b, RichBlock::Paragraph(p) if p.columns.is_some()))
            .count(),
        ..TargetCoverage::default()
    };
    let pkg = inspect_pages_package(bytes).expect("package loads for coverage");
    for obj in &pkg.objects {
        let Some(type_id) = obj.primary_type() else {
            continue;
        };
        let Some(msg) = obj.primary_message() else {
            continue;
        };
        if !matches!(
            type_id,
            6001 | 2015 | 3005 | 2043 | 10011 | 10143 | 5021 | 5000 | 5002 | 2022
        ) {
            continue;
        }
        match type_id {
            6001 => {
                if let Some(raw) = msg.get_bytes(47) {
                    out.model47_wrappers += 1;
                    if let Ok(owner) = RawMessage::decode(raw) {
                        if let Ok(Some(store)) = owner.get_submessage(2, 1) {
                            for pair_raw in store.get_all_bytes(3) {
                                if let Ok(pair) = RawMessage::decode(pair_raw) {
                                    out.model47_pairs += 1;
                                    if let Ok(Some(formula)) = pair.get_submessage(2, 1) {
                                        if let Ok(Some(nodes)) = formula.get_submessage(1, 1) {
                                            out.model47_nodes += nodes.get_all_bytes(1).len();
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }
            2015 => out.equations_2015 += 1,
            3005 => {
                if msg.fields.iter().any(|f| {
                    is_equation_ext(f.field_number)
                        && matches!(f.value, FieldValue::LengthDelimited(_))
                }) {
                    out.equations_3005_ext += 1;
                }
            }
            2043 => out.number_attachments_2043 += 1,
            10011 => {
                out.sections += 1;
                let flag = |n: u32| msg.get_varint(n).unwrap_or(0) != 0;
                if flag(18) || flag(19) || flag(28) {
                    out.sections_nondefault_flags += 1;
                }
            }
            10143 => {
                out.header_footer_lists += 1;
                for raw in msg.get_all_bytes(1).into_iter().chain(msg.get_all_bytes(2)) {
                    if let Ok(ref_msg) = RawMessage::decode(raw) {
                        if let Some(id) = ref_msg.get_varint(1).filter(|id| *id != 0) {
                            if storage_has_text(&pkg, id) {
                                out.nonempty_header_footer_zones += 1;
                            }
                        }
                    }
                }
            }
            5021 => {
                if let Ok(Some(ext)) = msg.get_submessage(10000, 1) {
                    out.chart_types.insert(ext.get_varint(1).unwrap_or(0));
                }
            }
            5000 => {
                out.legacy_chart_objects += 1;
                out.chart_types.insert(msg.get_varint(1).unwrap_or(0));
            }
            5002 => out.legacy_chart_grids += 1,
            2022 => {
                for (para_field, spacing_field) in [(12u32, 13u32), (3, 8)] {
                    if let Ok(Some(p)) = msg.get_submessage(para_field, 1) {
                        if let Ok(Some(spacing)) = p.get_submessage(spacing_field, 1) {
                            let mode = spacing.get_varint(1).unwrap_or(0);
                            match usize::try_from(mode) {
                                Ok(idx) if idx < out.line_spacing_modes.len() => {
                                    out.line_spacing_modes[idx] += 1;
                                }
                                _ => out.other_line_spacing_modes += 1,
                            }
                        }
                    }
                }
            }
            _ => {}
        }
    }
    out
}

fn line_spacing_counts(doc: &RichDocument) -> BTreeMap<&'static str, usize> {
    let mut counts = BTreeMap::new();
    for block in &doc.blocks {
        let RichBlock::Paragraph(p) = block else {
            continue;
        };
        if let Some(spacing) = &p.line_spacing {
            let key = match spacing {
                RichLineSpacing::Multiple(_) => "multiple",
                RichLineSpacing::AtLeast(_) => "at_least",
                RichLineSpacing::Exact(_) => "exact",
                RichLineSpacing::Between(_) => "between",
            };
            *counts.entry(key).or_default() += 1;
        }
    }
    counts
}

#[test]
#[ignore = "needs CONSORSOFFICE_PAGES_SAMPLE=<path to a real .pages file>"]
fn real_sample_decodes_structurally() {
    let Ok(path) = std::env::var("CONSORSOFFICE_PAGES_SAMPLE") else {
        eprintln!("CONSORSOFFICE_PAGES_SAMPLE is not set; nothing to check");
        return;
    };
    let bytes = std::fs::read(&path).expect("sample readable");
    let start = Instant::now();
    let doc = UniversalFormatConverter::decode_rich(&bytes, Some("sample.pages")).expect("decode");
    let elapsed = start.elapsed();
    assert_eq!(doc.format, DocumentFormat::Pages);
    let DecodedContent::Document(d) = doc.content else {
        panic!("expected a document");
    };
    let paragraphs = d
        .blocks
        .iter()
        .filter(|b| matches!(b, RichBlock::Paragraph(_)))
        .count();
    let tables: Vec<(usize, usize)> = d
        .blocks
        .iter()
        .filter_map(|b| match b {
            RichBlock::Table(t) => Some((t.rows.len(), t.rows.first().map_or(0, Vec::len))),
            RichBlock::Paragraph(_)
            | RichBlock::Image(_)
            | RichBlock::ExternalImage(_)
            | RichBlock::Chart(_) => None,
        })
        .collect();
    let runs: usize = d
        .blocks
        .iter()
        .map(|b| match b {
            RichBlock::Paragraph(p) => p.runs.len(),
            RichBlock::Table(_)
            | RichBlock::Image(_)
            | RichBlock::ExternalImage(_)
            | RichBlock::Chart(_) => 0,
        })
        .sum();
    let text_cells: usize = d
        .blocks
        .iter()
        .map(|b| match b {
            RichBlock::Table(t) => t.rows.iter().flatten().filter(|c| !c.is_empty()).count(),
            RichBlock::Paragraph(_)
            | RichBlock::Image(_)
            | RichBlock::ExternalImage(_)
            | RichBlock::Chart(_) => 0,
        })
        .sum();
    let headings = d
        .blocks
        .iter()
        .filter(|b| matches!(b, RichBlock::Paragraph(p) if p.heading_level > 0))
        .count();
    let columns = d
        .blocks
        .iter()
        .filter(|b| matches!(b, RichBlock::Paragraph(p) if p.columns.is_some()))
        .count();
    eprintln!(
        "paragraphs={paragraphs} runs={runs} headings={headings} tables={} (dims {tables:?}) non-empty table cells={text_cells} columns={columns} line_spacing={:?} warnings={} elapsed={elapsed:?}",
        tables.len(),
        line_spacing_counts(&d),
        doc.warnings.len()
    );
    let coverage = collect_coverage(&bytes, &d);
    eprintln!(
        "target_coverage: model47_wrappers={} model47_pairs={} model47_nodes={} equations_2015={} equations_3005_ext={} number_attachments_2043={} sections={} sections_nondefault_flags={} header_footer_lists={} nonempty_header_footer_zones={} chart_types={:?} document_columns={} legacy_chart_objects={} legacy_chart_grids={} line_spacing_modes={:?} other_line_spacing_modes={}",
        coverage.model47_wrappers,
        coverage.model47_pairs,
        coverage.model47_nodes,
        coverage.equations_2015,
        coverage.equations_3005_ext,
        coverage.number_attachments_2043,
        coverage.sections,
        coverage.sections_nondefault_flags,
        coverage.header_footer_lists,
        coverage.nonempty_header_footer_zones,
        coverage.chart_types,
        coverage.document_columns,
        coverage.legacy_chart_objects,
        coverage.legacy_chart_grids,
        coverage.line_spacing_modes,
        coverage.other_line_spacing_modes
    );
    for w in &doc.warnings {
        // warnings only contain kinds and counts
        eprintln!("warning: {w}");
    }
    assert!(paragraphs > 0, "no paragraphs decoded");
    assert!(runs > 0, "no runs decoded");
    assert!(elapsed.as_secs() < 30, "decode too slow: {elapsed:?}");
}
