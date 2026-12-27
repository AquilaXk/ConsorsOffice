//! Conditional formatting (`CfRule`) and Data Validation (`DataValidation`) adapter
//! bridging ConsorsOffice [`SheetRules`] to `xlsx6`'s native CF/DXF/DV types.

use xlsx6::edit::{DataValidationKind, DataValidationRule, ValidationErrorStyle, WorkbookEngine};
use xlsx6::grid::{
    AboveAverageSpec, BorderKind, CellIsOperator, CellRect, CfRule as Xlsx6CfRule, CfRuleKind,
    CfTextOperator, CfTimePeriod, Cfvo, CfvoType, ColorScaleSpec, ColorSpec,
    ConditionalFormattingBlock, DataBarAxisPosition, DataBarDirection, DataBarSpec,
    DxfBorderOverride, DxfEdgeOverride, DxfFillOverride, DxfFontOverride, DxfSpec, IconSetKind,
    IconSetSpec, SheetId, Sqref, ThemePalette, Top10Spec,
};

use crate::{
    BorderEdge, BorderLine, CellBorders, CellBox, CfBarAxis, CfBarDirection, CfKind, CfRule,
    CfStyle, CfValue, Cmp, DataValidation, DvAlert, DvKind, SheetRules, TextOp, TimePeriod,
    ValueKind, DEFAULT_BAR_AXIS_COLOR, FLAG_BOLD, FLAG_ITALIC, FLAG_STRIKE, FLAG_UNDERLINE,
};

fn box_to_rect(b: CellBox) -> CellRect {
    CellRect {
        min_row: b.row0 + 1,
        max_row: b.row1 + 1,
        min_col: (b.col0 + 1) as u16,
        max_col: (b.col1 + 1) as u16,
    }
}

fn rect_to_box(r: CellRect) -> CellBox {
    CellBox {
        row0: r.min_row.saturating_sub(1),
        col0: u32::from(r.min_col.saturating_sub(1)),
        row1: r.max_row.saturating_sub(1),
        col1: u32::from(r.max_col.saturating_sub(1)),
    }
}

fn boxes_to_sqref(boxes: &[CellBox]) -> Sqref {
    Sqref(boxes.iter().copied().map(box_to_rect).collect())
}

fn sqref_to_boxes(sqref: &Sqref) -> Vec<CellBox> {
    sqref.0.iter().copied().map(rect_to_box).collect()
}

fn cmp_to_op(cmp: Cmp) -> CellIsOperator {
    match cmp {
        Cmp::Between => CellIsOperator::Between,
        Cmp::NotBetween => CellIsOperator::NotBetween,
        Cmp::Equal => CellIsOperator::Equal,
        Cmp::NotEqual => CellIsOperator::NotEqual,
        Cmp::Greater => CellIsOperator::GreaterThan,
        Cmp::GreaterEqual => CellIsOperator::GreaterThanOrEqual,
        Cmp::Less => CellIsOperator::LessThan,
        Cmp::LessEqual => CellIsOperator::LessThanOrEqual,
    }
}

fn op_to_cmp(op: CellIsOperator) -> Cmp {
    match op {
        CellIsOperator::Between => Cmp::Between,
        CellIsOperator::NotBetween => Cmp::NotBetween,
        CellIsOperator::Equal => Cmp::Equal,
        CellIsOperator::NotEqual => Cmp::NotEqual,
        CellIsOperator::GreaterThan => Cmp::Greater,
        CellIsOperator::GreaterThanOrEqual => Cmp::GreaterEqual,
        CellIsOperator::LessThan => Cmp::Less,
        CellIsOperator::LessThanOrEqual => Cmp::LessEqual,
    }
}

fn cf_val_to_cfvo(v: &CfValue) -> Cfvo {
    let kind = match v.kind {
        ValueKind::Min => CfvoType::Min,
        ValueKind::Max => CfvoType::Max,
        ValueKind::Num => CfvoType::Num,
        ValueKind::Percent => CfvoType::Percent,
        ValueKind::Percentile => CfvoType::Percentile,
        ValueKind::Formula => CfvoType::Formula,
    };
    let val = (!v.text.is_empty()).then(|| v.text.clone());
    Cfvo {
        kind,
        val,
        gte: v.gte,
    }
}

fn cfvo_to_cf_val(v: &Cfvo) -> CfValue {
    let kind = match v.kind {
        CfvoType::Min | CfvoType::AutoMin => ValueKind::Min,
        CfvoType::Max | CfvoType::AutoMax => ValueKind::Max,
        CfvoType::Num => ValueKind::Num,
        CfvoType::Percent => ValueKind::Percent,
        CfvoType::Percentile => ValueKind::Percentile,
        CfvoType::Formula => ValueKind::Formula,
    };
    CfValue {
        kind,
        text: v.val.clone().unwrap_or_default(),
        gte: v.gte,
    }
}

fn border_line_to_kind(line: BorderLine) -> Option<BorderKind> {
    match line {
        BorderLine::None => None,
        BorderLine::Thin => Some(BorderKind::Thin),
        BorderLine::Thick => Some(BorderKind::Thick),
        BorderLine::Dashed => Some(BorderKind::Dashed),
        BorderLine::Dotted => Some(BorderKind::Dotted),
        BorderLine::Double => Some(BorderKind::Double),
    }
}

fn border_kind_to_line(kind: Option<BorderKind>) -> BorderLine {
    match kind {
        None | Some(BorderKind::None) => BorderLine::None,
        Some(BorderKind::Thin) => BorderLine::Thin,
        Some(BorderKind::Medium) | Some(BorderKind::Thick) => BorderLine::Thick,
        Some(BorderKind::Dashed) => BorderLine::Dashed,
        Some(BorderKind::Dotted) => BorderLine::Dotted,
        Some(BorderKind::Double) => BorderLine::Double,
    }
}

fn dxf_edge(edge: BorderEdge) -> Option<DxfEdgeOverride> {
    let kind = border_line_to_kind(edge.line())?;
    Some(DxfEdgeOverride {
        kind: Some(kind),
        color: Some(ColorSpec::Argb(0xFF00_0000 | (edge.rgb() & 0x00FF_FFFF))),
    })
}

fn from_dxf_edge(edge: Option<DxfEdgeOverride>, theme: &ThemePalette) -> BorderEdge {
    let Some(e) = edge else {
        return BorderEdge::NONE;
    };
    let line = border_kind_to_line(e.kind);
    if line == BorderLine::None {
        return BorderEdge::NONE;
    }
    let rgb = e
        .color
        .and_then(|c| c.resolve_argb(theme))
        .map_or(0, |a| a & 0x00FF_FFFF);
    BorderEdge::new(line, rgb)
}

fn cf_style_to_dxf(style: &CfStyle) -> Option<DxfSpec> {
    if style.bg.is_none() && style.fg.is_none() && style.flags == 0 && style.border.is_none() {
        return None;
    }
    let font = if style.fg.is_some() || style.flags != 0 {
        Some(DxfFontOverride {
            name: None,
            size_half_pt: None,
            bold: ((style.flags & FLAG_BOLD) != 0).then_some(true),
            italic: ((style.flags & FLAG_ITALIC) != 0).then_some(true),
            underline: ((style.flags & FLAG_UNDERLINE) != 0).then_some(true),
            strike: ((style.flags & FLAG_STRIKE) != 0).then_some(true),
            color: style
                .fg
                .map(|c| ColorSpec::Argb(0xFF00_0000 | (c & 0x00FF_FFFF))),
        })
    } else {
        None
    };
    let fill = style
        .bg
        .map(|c| DxfFillOverride::solid_bg(ColorSpec::Argb(0xFF00_0000 | (c & 0x00FF_FFFF))));
    let border = if !style.border.is_none() {
        Some(DxfBorderOverride {
            left: dxf_edge(style.border.left),
            right: dxf_edge(style.border.right),
            top: dxf_edge(style.border.top),
            bottom: dxf_edge(style.border.bottom),
        })
    } else {
        None
    };
    Some(DxfSpec {
        font,
        fill,
        border,
        num_fmt: None,
        alignment: None,
    })
}

fn dxf_to_cf_style(dxf: &DxfSpec, theme: &ThemePalette) -> CfStyle {
    let mut style = CfStyle::default();
    if let Some(ref f) = dxf.font {
        if f.bold == Some(true) {
            style.flags |= FLAG_BOLD;
        }
        if f.italic == Some(true) {
            style.flags |= FLAG_ITALIC;
        }
        if f.underline == Some(true) {
            style.flags |= FLAG_UNDERLINE;
        }
        if f.strike == Some(true) {
            style.flags |= FLAG_STRIKE;
        }
        style.fg = f
            .color
            .and_then(|c| c.resolve_argb(theme))
            .map(|a| a & 0x00FF_FFFF);
    }
    if let Some(ref fill) = dxf.fill {
        if let Some(xlsx6::grid::FillSpec::Solid(c)) = fill.effective_fill_spec() {
            style.bg = c.resolve_argb(theme).map(|a| a & 0x00FF_FFFF);
        }
    }
    if let Some(ref b) = dxf.border {
        style.border = CellBorders {
            top: from_dxf_edge(b.top, theme),
            right: from_dxf_edge(b.right, theme),
            bottom: from_dxf_edge(b.bottom, theme),
            left: from_dxf_edge(b.left, theme),
        };
    }
    style
}

fn icon_set_to_xlsx6(set: u8) -> IconSetKind {
    let name = crate::ICON_SETS
        .get(set as usize)
        .map_or("3TrafficLights1", |(n, _)| *n);
    IconSetKind::from_ooxml_str(name).unwrap_or(IconSetKind::TrafficLights3Unrimmed)
}

fn xlsx6_to_icon_set(kind: IconSetKind) -> u8 {
    crate::icon_set_index(kind.as_ooxml_str()).unwrap_or(0)
}

/// Applies ConsorsOffice [`SheetRules`] onto an `xlsx6` [`WorkbookEngine`] worksheet.
pub(crate) fn apply_rules_to_xlsx6(eng: &mut WorkbookEngine, sid: SheetId, rules: &SheetRules) {
    for rule in &rules.cf {
        let sqref = boxes_to_sqref(&rule.ranges);
        if sqref.is_empty() {
            continue;
        }
        let dxf_id = cf_style_to_dxf(&rule.style).map(|d| eng.register_dxf(d));
        let kind = match &rule.kind {
            CfKind::CellIs { cmp, a, b } => {
                let mut formulas = vec![a.clone()];
                if matches!(cmp, Cmp::Between | Cmp::NotBetween) {
                    formulas.push(b.clone());
                }
                CfRuleKind::CellIs {
                    operator: cmp_to_op(*cmp),
                    formulas,
                }
            }
            CfKind::Text { op, text } => CfRuleKind::TextRule {
                operator: match op {
                    TextOp::Contains => CfTextOperator::ContainsText,
                    TextOp::NotContains => CfTextOperator::NotContainsText,
                    TextOp::Begins => CfTextOperator::BeginsWith,
                    TextOp::Ends => CfTextOperator::EndsWith,
                },
                text: text.clone(),
                formula: None,
            },
            CfKind::Blanks { not } => CfRuleKind::BlankErrorRule {
                blanks: true,
                errors: false,
                negated: *not,
                formula: None,
            },
            CfKind::Errors { not } => CfRuleKind::BlankErrorRule {
                blanks: false,
                errors: true,
                negated: *not,
                formula: None,
            },
            CfKind::Top { n, percent, bottom } => CfRuleKind::Top10(Top10Spec {
                rank: *n,
                percent: *percent,
                bottom: *bottom,
            }),
            CfKind::Average {
                above,
                equal,
                std_dev,
            } => CfRuleKind::AboveAverage(AboveAverageSpec {
                above: *above,
                equal_average: *equal,
                std_dev: (*std_dev > 0).then_some(*std_dev),
            }),
            CfKind::Duplicates { unique } => {
                if *unique {
                    CfRuleKind::UniqueValues
                } else {
                    CfRuleKind::DuplicateValues
                }
            }
            CfKind::TimePeriod(p) => CfRuleKind::TimePeriod {
                period: match p {
                    TimePeriod::Today => CfTimePeriod::Today,
                    TimePeriod::Yesterday => CfTimePeriod::Yesterday,
                    TimePeriod::Tomorrow => CfTimePeriod::Tomorrow,
                    TimePeriod::Last7Days => CfTimePeriod::Last7Days,
                    TimePeriod::ThisWeek => CfTimePeriod::ThisWeek,
                    TimePeriod::LastWeek => CfTimePeriod::LastWeek,
                    TimePeriod::NextWeek => CfTimePeriod::NextWeek,
                    TimePeriod::ThisMonth => CfTimePeriod::ThisMonth,
                    TimePeriod::LastMonth => CfTimePeriod::LastMonth,
                    TimePeriod::NextMonth => CfTimePeriod::NextMonth,
                },
                formula: None,
            },
            CfKind::Expression(expr) => CfRuleKind::Expression {
                formula: expr.clone(),
            },
            CfKind::ColorScale(stops) => CfRuleKind::ColorScale(ColorScaleSpec {
                cfvos: stops.iter().map(|(v, _)| cf_val_to_cfvo(v)).collect(),
                colors: stops
                    .iter()
                    .map(|(_, c)| ColorSpec::Argb(0xFF00_0000 | (*c & 0x00FF_FFFF)))
                    .collect(),
            }),
            CfKind::DataBar {
                min,
                max,
                positive,
                negative,
                gradient,
                border,
                border_positive,
                border_negative,
                direction,
                axis_position,
                axis_color,
                show_value,
            } => {
                let mut spec = DataBarSpec::new(
                    cf_val_to_cfvo(min),
                    cf_val_to_cfvo(max),
                    ColorSpec::Argb(0xFF00_0000 | (*positive & 0x00FF_FFFF)),
                );
                spec.negative_fill_color =
                    Some(ColorSpec::Argb(0xFF00_0000 | (*negative & 0x00FF_FFFF)));
                spec.gradient = *gradient;
                spec.border = *border;
                spec.border_color = Some(ColorSpec::Argb(
                    0xFF00_0000 | (*border_positive & 0x00FF_FFFF),
                ));
                spec.negative_border_color = Some(ColorSpec::Argb(
                    0xFF00_0000 | (*border_negative & 0x00FF_FFFF),
                ));
                spec.direction = match direction {
                    CfBarDirection::Context => DataBarDirection::Context,
                    CfBarDirection::LeftToRight => DataBarDirection::LeftToRight,
                    CfBarDirection::RightToLeft => DataBarDirection::RightToLeft,
                };
                spec.axis_position = match axis_position {
                    CfBarAxis::Automatic => DataBarAxisPosition::Automatic,
                    CfBarAxis::Midpoint => DataBarAxisPosition::Midpoint,
                    CfBarAxis::None => DataBarAxisPosition::None,
                };
                spec.axis_color = Some(ColorSpec::Argb(0xFF00_0000 | (*axis_color & 0x00FF_FFFF)));
                spec.show_value = *show_value;
                CfRuleKind::DataBar(spec)
            }
            CfKind::IconSet {
                set,
                thresholds,
                reverse,
                show_value,
            } => CfRuleKind::IconSet(IconSetSpec {
                set: icon_set_to_xlsx6(*set),
                cfvos: thresholds.iter().map(cf_val_to_cfvo).collect(),
                reverse: *reverse,
                show_value: *show_value,
                custom_icons: Vec::new(),
            }),
        };
        let xrule =
            Xlsx6CfRule::new(rule.priority, kind, dxf_id).with_stop_if_true(rule.stop_if_true);
        let _ = eng.add_conditional_formatting(
            sid,
            ConditionalFormattingBlock {
                sqref,
                rules: vec![xrule],
                is_x14_only: false,
            },
        );
    }

    for dv in &rules.dv {
        let sqref = boxes_to_sqref(&dv.ranges);
        if sqref.is_empty() {
            continue;
        }
        let (kind, formula1, formula2, prompt_title) = match dv.kind {
            DvKind::Whole => (
                DataValidationKind::Whole,
                Some(dv.a.clone()),
                (!dv.b.is_empty()).then(|| dv.b.clone()),
                (!dv.prompt_title.is_empty()).then(|| dv.prompt_title.clone()),
            ),
            DvKind::Decimal => (
                DataValidationKind::Decimal,
                Some(dv.a.clone()),
                (!dv.b.is_empty()).then(|| dv.b.clone()),
                (!dv.prompt_title.is_empty()).then(|| dv.prompt_title.clone()),
            ),
            DvKind::List => {
                let f1 = if dv.a.starts_with('=') {
                    dv.a.clone()
                } else {
                    format!("\"{}\"", dv.a)
                };
                (
                    DataValidationKind::List,
                    Some(f1),
                    None,
                    (!dv.prompt_title.is_empty()).then(|| dv.prompt_title.clone()),
                )
            }
            DvKind::ListMultiple => {
                let f1 = if dv.a.starts_with('=') {
                    dv.a.clone()
                } else {
                    format!("\"{}\"", dv.a)
                };
                (
                    DataValidationKind::List,
                    Some(f1),
                    Some("\"_co_multi\"".to_string()),
                    (!dv.prompt_title.is_empty()).then(|| dv.prompt_title.clone()),
                )
            }
            DvKind::Checkbox => (
                DataValidationKind::List,
                Some(format!("\"{},{}\"", dv.a, dv.b)),
                Some("\"_co_checkbox\"".to_string()),
                (!dv.prompt_title.is_empty()).then(|| dv.prompt_title.clone()),
            ),
            DvKind::Date => (
                DataValidationKind::Date,
                Some(dv.a.clone()),
                (!dv.b.is_empty()).then(|| dv.b.clone()),
                (!dv.prompt_title.is_empty()).then(|| dv.prompt_title.clone()),
            ),
            DvKind::Time => (
                DataValidationKind::Time,
                Some(dv.a.clone()),
                (!dv.b.is_empty()).then(|| dv.b.clone()),
                (!dv.prompt_title.is_empty()).then(|| dv.prompt_title.clone()),
            ),
            DvKind::TextLength => (
                DataValidationKind::TextLength,
                Some(dv.a.clone()),
                (!dv.b.is_empty()).then(|| dv.b.clone()),
                (!dv.prompt_title.is_empty()).then(|| dv.prompt_title.clone()),
            ),
            DvKind::Custom => (
                DataValidationKind::Custom,
                Some(dv.a.clone()),
                None,
                (!dv.prompt_title.is_empty()).then(|| dv.prompt_title.clone()),
            ),
        };
        let rule = DataValidationRule {
            sqref,
            kind,
            operator: cmp_to_op(dv.cmp),
            formula1,
            formula2,
            allow_blank: dv.allow_blank,
            show_dropdown: dv.show_dropdown,
            show_input_message: dv.show_prompt,
            show_error_message: dv.show_error,
            error_style: match dv.alert {
                DvAlert::Stop => ValidationErrorStyle::Stop,
                DvAlert::Warning => ValidationErrorStyle::Warning,
                DvAlert::Information => ValidationErrorStyle::Information,
            },
            prompt_title,
            prompt_body: (!dv.prompt.is_empty()).then(|| dv.prompt.clone()),
            error_title: (!dv.error_title.is_empty()).then(|| dv.error_title.clone()),
            error_body: (!dv.error.is_empty()).then(|| dv.error.clone()),
        };
        let _ = eng.add_data_validation(sid, rule);
    }
}

/// Extracts ConsorsOffice [`SheetRules`] from an `xlsx6` [`WorkbookEngine`] worksheet.
pub(crate) fn extract_rules_from_xlsx6(eng: &WorkbookEngine, sid: SheetId) -> SheetRules {
    let mut out = SheetRules::default();
    let theme = &eng.styles().theme;
    let dxfs = eng.dxfs();

    if let Some(sh) = eng.sheets_slice().get(sid.0 as usize) {
        for block in &sh.conditional_formats {
            let ranges = sqref_to_boxes(&block.sqref);
            if ranges.is_empty() {
                continue;
            }
            for rule in &block.rules {
                let style = rule
                    .dxf_id
                    .and_then(|id| dxfs.get(id.0 as usize))
                    .map(|d| dxf_to_cf_style(d, theme))
                    .unwrap_or_default();
                let kind = match &rule.kind {
                    CfRuleKind::CellIs { operator, formulas } => CfKind::CellIs {
                        cmp: op_to_cmp(*operator),
                        a: formulas.first().cloned().unwrap_or_default(),
                        b: formulas.get(1).cloned().unwrap_or_default(),
                    },
                    CfRuleKind::Expression { formula } => CfKind::Expression(formula.clone()),
                    CfRuleKind::ColorScale(cs) => CfKind::ColorScale(
                        cs.cfvos
                            .iter()
                            .zip(cs.colors.iter())
                            .map(|(v, c)| {
                                (
                                    cfvo_to_cf_val(v),
                                    c.resolve_argb(theme).map_or(0, |a| a & 0x00FF_FFFF),
                                )
                            })
                            .collect(),
                    ),
                    CfRuleKind::DataBar(db) => CfKind::DataBar {
                        min: cfvo_to_cf_val(&db.min_cfvo),
                        max: cfvo_to_cf_val(&db.max_cfvo),
                        positive: db
                            .fill_color
                            .resolve_argb(theme)
                            .map_or(0x638EC6, |a| a & 0x00FF_FFFF),
                        negative: db
                            .negative_fill_color
                            .and_then(|c| c.resolve_argb(theme))
                            .map_or(0xFF0000, |a| a & 0x00FF_FFFF),
                        gradient: db.gradient,
                        border: db.border,
                        border_positive: db
                            .border_color
                            .and_then(|c| c.resolve_argb(theme))
                            .map_or(0x638EC6, |a| a & 0x00FF_FFFF),
                        border_negative: db
                            .negative_border_color
                            .and_then(|c| c.resolve_argb(theme))
                            .map_or(0xFF0000, |a| a & 0x00FF_FFFF),
                        direction: match db.direction {
                            DataBarDirection::Context => CfBarDirection::Context,
                            DataBarDirection::LeftToRight => CfBarDirection::LeftToRight,
                            DataBarDirection::RightToLeft => CfBarDirection::RightToLeft,
                        },
                        axis_position: match db.axis_position {
                            DataBarAxisPosition::Automatic => CfBarAxis::Automatic,
                            DataBarAxisPosition::Midpoint => CfBarAxis::Midpoint,
                            DataBarAxisPosition::None => CfBarAxis::None,
                        },
                        axis_color: db
                            .axis_color
                            .and_then(|c| c.resolve_argb(theme))
                            .map_or(DEFAULT_BAR_AXIS_COLOR, |a| a & 0x00FF_FFFF),
                        show_value: db.show_value,
                    },
                    CfRuleKind::IconSet(is) => CfKind::IconSet {
                        set: xlsx6_to_icon_set(is.set),
                        thresholds: is.cfvos.iter().map(cfvo_to_cf_val).collect(),
                        reverse: is.reverse,
                        show_value: is.show_value,
                    },
                    CfRuleKind::Top10(t) => CfKind::Top {
                        n: t.rank,
                        percent: t.percent,
                        bottom: t.bottom,
                    },
                    CfRuleKind::AboveAverage(aa) => CfKind::Average {
                        above: aa.above,
                        equal: aa.equal_average,
                        std_dev: aa.std_dev.unwrap_or(0),
                    },
                    CfRuleKind::DuplicateValues => CfKind::Duplicates { unique: false },
                    CfRuleKind::UniqueValues => CfKind::Duplicates { unique: true },
                    CfRuleKind::TextRule { operator, text, .. } => CfKind::Text {
                        op: match operator {
                            CfTextOperator::ContainsText => TextOp::Contains,
                            CfTextOperator::NotContainsText => TextOp::NotContains,
                            CfTextOperator::BeginsWith => TextOp::Begins,
                            CfTextOperator::EndsWith => TextOp::Ends,
                        },
                        text: text.clone(),
                    },
                    CfRuleKind::BlankErrorRule {
                        blanks,
                        errors,
                        negated,
                        ..
                    } => {
                        if *errors && !*blanks {
                            CfKind::Errors { not: *negated }
                        } else {
                            CfKind::Blanks { not: *negated }
                        }
                    }
                    CfRuleKind::TimePeriod { period, .. } => CfKind::TimePeriod(match period {
                        CfTimePeriod::Today => TimePeriod::Today,
                        CfTimePeriod::Yesterday => TimePeriod::Yesterday,
                        CfTimePeriod::Tomorrow => TimePeriod::Tomorrow,
                        CfTimePeriod::Last7Days => TimePeriod::Last7Days,
                        CfTimePeriod::ThisWeek => TimePeriod::ThisWeek,
                        CfTimePeriod::LastWeek => TimePeriod::LastWeek,
                        CfTimePeriod::NextWeek => TimePeriod::NextWeek,
                        CfTimePeriod::ThisMonth => TimePeriod::ThisMonth,
                        CfTimePeriod::LastMonth => TimePeriod::LastMonth,
                        CfTimePeriod::NextMonth => TimePeriod::NextMonth,
                    }),
                };
                out.cf.push(CfRule {
                    ranges: ranges.clone(),
                    priority: rule.priority.max(1),
                    stop_if_true: rule.stop_if_true,
                    kind,
                    style,
                });
            }
        }
    }

    if let Ok(dvs) = eng.data_validations(sid) {
        for dv in dvs {
            let ranges = sqref_to_boxes(&dv.sqref);
            if ranges.is_empty() {
                continue;
            }
            let f1 = dv.formula1.clone().unwrap_or_default();
            let f2 = dv.formula2.clone().unwrap_or_default();
            let unquote_csv = |s: &str| -> String {
                let t = s.trim();
                if t.len() >= 2 && t.starts_with('"') && t.ends_with('"') {
                    t[1..t.len() - 1].to_string()
                } else {
                    t.to_string()
                }
            };
            let (kind, a, b) = match dv.kind {
                DataValidationKind::Whole => (DvKind::Whole, f1, f2),
                DataValidationKind::Decimal => (DvKind::Decimal, f1, f2),
                DataValidationKind::List => {
                    if unquote_csv(&f2) == "_co_checkbox" {
                        let inner = unquote_csv(&f1);
                        let (checked, unchecked) = inner.split_once(',').unwrap_or((&inner, ""));
                        (DvKind::Checkbox, checked.to_string(), unchecked.to_string())
                    } else if unquote_csv(&f2) == "_co_multi" {
                        (DvKind::ListMultiple, unquote_csv(&f1), String::new())
                    } else {
                        (DvKind::List, unquote_csv(&f1), String::new())
                    }
                }
                DataValidationKind::Date => (DvKind::Date, f1, f2),
                DataValidationKind::Time => (DvKind::Time, f1, f2),
                DataValidationKind::TextLength => (DvKind::TextLength, f1, f2),
                DataValidationKind::Custom | DataValidationKind::Any => {
                    (DvKind::Custom, f1, String::new())
                }
            };
            out.dv.push(DataValidation {
                ranges,
                kind,
                cmp: op_to_cmp(dv.operator),
                a,
                b,
                allow_blank: dv.allow_blank,
                show_dropdown: dv.show_dropdown,
                alert: match dv.error_style {
                    ValidationErrorStyle::Stop => DvAlert::Stop,
                    ValidationErrorStyle::Warning => DvAlert::Warning,
                    ValidationErrorStyle::Information => DvAlert::Information,
                },
                show_prompt: dv.show_input_message,
                prompt_title: dv.prompt_title.clone().unwrap_or_default(),
                prompt: dv.prompt_body.clone().unwrap_or_default(),
                show_error: dv.show_error_message,
                error_title: dv.error_title.clone().unwrap_or_default(),
                error: dv.error_body.clone().unwrap_or_default(),
            });
        }
    }

    out.cf.truncate(crate::MAX_RULES_PER_SHEET);
    out.dv.truncate(crate::MAX_RULES_PER_SHEET);
    out
}

/// Scans worksheet XML for unsupported `<cfRule>` types or unknown `timePeriod` values so
/// ConsorsOffice can report open warnings instead of silently dropping them.
pub(crate) fn scan_unsupported_cf_rules(sheet_xml: &str) -> Vec<String> {
    use crate::xml_stream::{local_name, XmlEvent, XmlReader};
    let mut unsupported = Vec::new();
    let mut reader = XmlReader::new(sheet_xml);
    while let Ok(Some(ev)) = reader.next_event() {
        if let XmlEvent::Start { name, attrs } = ev {
            if local_name(name) != "cfRule" {
                continue;
            }
            let rtype = attrs.get("type").unwrap_or_default();
            if rtype == "timePeriod" {
                let tp = attrs.get("timePeriod").unwrap_or_default();
                if CfTimePeriod::from_ooxml_str(&tp).is_none() {
                    let msg = "조건부 서식 timePeriod".to_string();
                    if !unsupported.contains(&msg) {
                        unsupported.push(msg);
                    }
                }
            } else if !matches!(
                rtype.as_ref(),
                "cellIs"
                    | "expression"
                    | "colorScale"
                    | "dataBar"
                    | "iconSet"
                    | "top10"
                    | "aboveAverage"
                    | "duplicateValues"
                    | "uniqueValues"
                    | "containsText"
                    | "notContainsText"
                    | "beginsWith"
                    | "endsWith"
                    | "containsBlanks"
                    | "notContainsBlanks"
                    | "containsErrors"
                    | "notContainsErrors"
            ) && !rtype.is_empty()
            {
                let tag = format!("조건부 서식 {rtype}");
                if !unsupported.contains(&tag) {
                    unsupported.push(tag);
                }
            }
        }
    }
    unsupported
}
