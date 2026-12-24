//! One-pass `XmlReader` collection of the worksheet fragments the rule reader parses.

use crate::sheet_styling::sheet_rules::xlsx_rules::{
    parse_conditional_formatting, parse_validations, KIND_NS,
};
use crate::sheet_styling::sheet_rules::xlsx_rules_x14::{MAX_X14_BLOCKS, MAX_X14_RULES};
use crate::sheet_styling::sheet_rules::{CfStyle, SheetRules, MAX_RULES_PER_SHEET};
use crate::xml_stream::{XmlEvent, XmlReader};

#[derive(Default)]
pub(crate) struct RuleXmlFragments<'a> {
    pub(crate) cf_blocks: Vec<&'a str>,
    pub(crate) data_validations: Vec<&'a str>,
    pub(crate) eo_dv: Vec<&'a str>,
    pub(crate) x14_cf_blocks: Vec<&'a str>,
    pub(crate) x14_cf_rule_tags: Vec<&'a str>,
    pub(crate) x14_data_validations: usize,
}

#[derive(Clone, Copy)]
#[repr(usize)]
enum Capture {
    Cf = 0,
    Dv = 1,
    EoDv = 2,
    X14Cf = 3,
    X14CfRule = 4,
}

fn capture_of(name: &str) -> Option<Capture> {
    match name {
        "conditionalFormatting" => Some(Capture::Cf),
        "dataValidation" => Some(Capture::Dv),
        "eo:dv" => Some(Capture::EoDv),
        "x14:conditionalFormatting" => Some(Capture::X14Cf),
        "x14:cfRule" => Some(Capture::X14CfRule),
        _ => None,
    }
}

struct Open {
    capture: Option<Capture>,
    record: Option<Capture>,
    start: usize,
    start_end: usize,
    empty: bool,
}

/// Collects every rule-bearing element of a worksheet in one pass. Only the outermost element of
/// each kind is recorded, matching the balanced-tag extractors the rule reader used before.
pub(crate) fn collect_rule_fragments(sheet_xml: &str) -> RuleXmlFragments<'_> {
    let mut reader = XmlReader::new(sheet_xml);
    let mut out = RuleXmlFragments::default();
    let mut active = [0usize; 5];
    let mut stack: Vec<Open> = Vec::new();
    while let Ok(Some(ev)) = reader.next_event() {
        match ev {
            XmlEvent::Start { name, .. } => {
                let span = reader.last_event_span();
                let raw = &sheet_xml[span.start..span.end];
                if raw.starts_with("<x14:dataValidation ") {
                    out.x14_data_validations = out.x14_data_validations.saturating_add(1);
                }
                let capture = capture_of(name);
                let (record, kind) = if let Some(kind) = capture {
                    let idx = kind as usize;
                    let outer = active[idx] == 0;
                    let record = (outer
                        && !matches!(kind, Capture::X14CfRule)
                        && match kind {
                            Capture::Cf | Capture::Dv => {
                                (if matches!(kind, Capture::Cf) {
                                    out.cf_blocks.len()
                                } else {
                                    out.data_validations.len()
                                }) < MAX_RULES_PER_SHEET
                            }
                            Capture::X14Cf => out.x14_cf_blocks.len() < MAX_X14_BLOCKS,
                            Capture::EoDv | Capture::X14CfRule => true,
                        })
                    .then_some(kind);
                    if outer
                        && matches!(kind, Capture::X14CfRule)
                        && out.x14_cf_rule_tags.len() < MAX_X14_RULES
                    {
                        out.x14_cf_rule_tags.push(raw);
                    }
                    active[idx] += 1;
                    (record, Some(kind))
                } else {
                    (None, None)
                };
                stack.push(Open {
                    capture: kind,
                    record,
                    start: span.start,
                    start_end: span.end,
                    empty: reader.last_start_was_empty(),
                });
            }
            XmlEvent::End(_) => {
                let Some(open) = stack.pop() else {
                    continue;
                };
                if let Some(kind) = open.capture {
                    active[kind as usize] -= 1;
                }
                let Some(kind) = open.record else {
                    continue;
                };
                let fragment = if open.empty {
                    &sheet_xml[open.start..open.start_end]
                } else {
                    &sheet_xml[open.start..reader.last_event_span().end]
                };
                match kind {
                    Capture::Cf => out.cf_blocks.push(fragment),
                    Capture::Dv => out.data_validations.push(fragment),
                    Capture::EoDv => out.eo_dv.push(fragment),
                    Capture::X14Cf => out.x14_cf_blocks.push(fragment),
                    Capture::X14CfRule => {}
                }
            }
            XmlEvent::Text(_) => {}
        }
    }
    out
}

/// Rules of one worksheet; `dxf` is `parse_dxf_styles` of the workbook.
pub(crate) fn parse_worksheet_rules(sheet_xml: &str, dxf: &[CfStyle]) -> SheetRules {
    let mut rules = SheetRules::default();
    let has_cf = sheet_xml.contains("<conditionalFormatting") || sheet_xml.contains("x14:cfRule");
    let has_dv = sheet_xml.contains("<dataValidation") || sheet_xml.contains("x14:dataValidation");
    if !has_cf && !has_dv {
        return rules;
    }
    // Rule-bearing elements follow `<sheetData>` in a schema-ordered worksheet; scan only that
    // tail so large cell bodies do not become XML events, and keep the full part when a marker
    // appears before the tail.
    let tail = crate::sheet_styling::xlsx_drawings::sheet_post_data_tail(sheet_xml);
    let scan_xml = if tail.len() == sheet_xml.len() {
        sheet_xml
    } else {
        let prefix = &sheet_xml[..sheet_xml.len() - tail.len()];
        if prefix.contains("conditionalFormatting")
            || prefix.contains("dataValidation")
            || prefix.contains("<eo:dv")
        {
            sheet_xml
        } else {
            tail
        }
    };
    let fragments = collect_rule_fragments(scan_xml);
    if has_cf {
        parse_conditional_formatting(
            &fragments.cf_blocks,
            &fragments.x14_cf_blocks,
            &fragments.x14_cf_rule_tags,
            dxf,
            &mut rules,
        );
    }
    if has_dv {
        parse_validations(
            &fragments.data_validations,
            &fragments.eo_dv,
            sheet_xml.contains(KIND_NS),
            fragments.x14_data_validations,
            &mut rules,
        );
    }
    rules.cf.sort_by_key(|r| r.priority);
    rules
}
