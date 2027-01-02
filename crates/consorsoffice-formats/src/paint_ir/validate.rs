//! Fail-Closed structural validation for [`PageLayerTree`].

use std::collections::HashSet;

use crate::ConsorsOfficeError;

use super::{
    PageLayerTree, PageNode, PaintLayer, PaintOp, PathCommand, RectPt, SourceAnchor,
    PAINT_IR_SCHEMA_VERSION,
};

/// Upper bounds enforced by [`validate_bounds`].
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct PaintIrLimits {
    pub max_pages: usize,
    pub max_layers_per_page: usize,
    pub max_ops_per_page: usize,
    pub max_total_ops: usize,
    pub max_nesting_depth: usize,
    pub max_path_commands: usize,
    pub max_text_bytes_per_run: usize,
    pub max_id_bytes: usize,
    pub max_font_substitutions_per_page: usize,
    pub max_coord_abs_pt: f64,
    pub max_page_dim_pt: f64,
    pub max_byte_range_end: usize,
}

impl Default for PaintIrLimits {
    fn default() -> Self {
        Self {
            max_pages: 5_000,
            max_layers_per_page: 64,
            max_ops_per_page: 100_000,
            max_total_ops: 1_000_000,
            max_nesting_depth: 64,
            max_path_commands: 16_384,
            max_text_bytes_per_run: 65_536,
            max_id_bytes: 256,
            max_font_substitutions_per_page: 1_024,
            max_coord_abs_pt: 1_000_000.0,
            max_page_dim_pt: 14_400.0,
            max_byte_range_end: 512 * 1024 * 1024,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum NestKind {
    Clip,
    Group,
}

/// Validates `tree` against `limits`, rejecting any out-of-bounds, malformed, non-finite, or
/// unbalanced paint tree.
pub fn validate_bounds(
    tree: &PageLayerTree,
    limits: &PaintIrLimits,
) -> Result<(), ConsorsOfficeError> {
    if tree.schema_version != PAINT_IR_SCHEMA_VERSION {
        return Err(ConsorsOfficeError::InvalidArgument(format!(
            "paint_ir.schema_version({})이 지원 버전({})과 일치하지 않습니다.",
            tree.schema_version, PAINT_IR_SCHEMA_VERSION
        )));
    }
    if let Some(ref doc_id) = tree.document_id {
        validate_identifier(doc_id, "paint_ir.document_id", limits.max_id_bytes)?;
    }
    if tree.pages.len() > limits.max_pages {
        return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
            "paint_ir.pages({})가 최대 허용 페이지 수({})를 초과했습니다.",
            tree.pages.len(),
            limits.max_pages
        )));
    }

    let mut seen_pages = HashSet::with_capacity(tree.pages.len());
    let mut total_ops: usize = 0;

    for page in &tree.pages {
        if !seen_pages.insert(page.page_index) {
            return Err(ConsorsOfficeError::InvalidArgument(format!(
                "paint_ir.pages에 중복 page_index({})가 포함되어 있습니다.",
                page.page_index
            )));
        }
        validate_page(page, limits, &mut total_ops)?;
    }

    Ok(())
}

fn validate_page(
    page: &PageNode,
    limits: &PaintIrLimits,
    total_ops: &mut usize,
) -> Result<(), ConsorsOfficeError> {
    let page_idx = page.page_index;
    if !page.width_pt.is_finite()
        || !page.height_pt.is_finite()
        || page.width_pt <= 0.0
        || page.height_pt <= 0.0
        || page.width_pt > limits.max_page_dim_pt
        || page.height_pt > limits.max_page_dim_pt
    {
        return Err(ConsorsOfficeError::InvalidArgument(format!(
            "page[{page_idx}] 크기({}x{} pt)가 유효 범위(0 < dim <= {} pt)를 벗어났습니다.",
            page.width_pt, page.height_pt, limits.max_page_dim_pt
        )));
    }

    if page.layers.len() > limits.max_layers_per_page {
        return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
            "page[{page_idx}].layers({})가 최대 레이어 수({})를 초과했습니다.",
            page.layers.len(),
            limits.max_layers_per_page
        )));
    }

    if page.font_substitutions.len() > limits.max_font_substitutions_per_page {
        return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
            "page[{page_idx}].font_substitutions({})가 상한({})을 초과했습니다.",
            page.font_substitutions.len(),
            limits.max_font_substitutions_per_page
        )));
    }
    for (sub_idx, sub) in page.font_substitutions.iter().enumerate() {
        validate_identifier(
            &sub.requested,
            &format!("page[{page_idx}].font_substitutions[{sub_idx}].requested"),
            limits.max_id_bytes,
        )?;
        validate_identifier(
            &sub.resolved,
            &format!("page[{page_idx}].font_substitutions[{sub_idx}].resolved"),
            limits.max_id_bytes,
        )?;
        if !sub.width_scale.is_finite() || sub.width_scale <= 0.0 || sub.width_scale > 10.0 {
            return Err(ConsorsOfficeError::InvalidArgument(format!(
                "page[{page_idx}].font_substitutions[{sub_idx}].width_scale({})가 유효하지 않습니다.",
                sub.width_scale
            )));
        }
    }

    let mut page_ops: usize = 0;
    for (layer_idx, layer) in page.layers.iter().enumerate() {
        validate_layer(page_idx, layer_idx, layer, limits, &mut page_ops, total_ops)?;
    }

    Ok(())
}

fn validate_layer(
    page_idx: u32,
    layer_idx: usize,
    layer: &PaintLayer,
    limits: &PaintIrLimits,
    page_ops: &mut usize,
    total_ops: &mut usize,
) -> Result<(), ConsorsOfficeError> {
    let mut stack: Vec<NestKind> = Vec::new();

    for (op_idx, op) in layer.ops.iter().enumerate() {
        *page_ops = page_ops.saturating_add(1);
        if *page_ops > limits.max_ops_per_page {
            return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
                "page[{page_idx}] 연산 수({})가 페이지 상한({})을 초과했습니다.",
                *page_ops, limits.max_ops_per_page
            )));
        }
        *total_ops = total_ops.saturating_add(1);
        if *total_ops > limits.max_total_ops {
            return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
                "paint_ir 전체 연산 수({})가 상한({})을 초과했습니다.",
                *total_ops, limits.max_total_ops
            )));
        }

        validate_op(page_idx, layer_idx, op_idx, op, limits, &mut stack)?;
    }

    if !stack.is_empty() {
        return Err(ConsorsOfficeError::InvalidArgument(format!(
            "page[{page_idx}].layers[{layer_idx}]에 닫히지 않은 Clip/Group 스택({}개)이 남았습니다.",
            stack.len()
        )));
    }

    Ok(())
}

fn validate_op(
    page_idx: u32,
    layer_idx: usize,
    op_idx: usize,
    op: &PaintOp,
    limits: &PaintIrLimits,
    stack: &mut Vec<NestKind>,
) -> Result<(), ConsorsOfficeError> {
    let ctx = format!("page[{page_idx}].layers[{layer_idx}].ops[{op_idx}]");
    match op {
        PaintOp::TextRun(run) => {
            validate_anchor(&run.anchor, &ctx, limits)?;
            validate_rect(run.bbox_pt, &ctx, limits)?;
            if run.text.len() > limits.max_text_bytes_per_run {
                return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
                    "{ctx}.text({} bytes)가 상한({} bytes)을 초과했습니다.",
                    run.text.len(),
                    limits.max_text_bytes_per_run
                )));
            }
            validate_identifier(
                &run.font_family,
                &format!("{ctx}.font_family"),
                limits.max_id_bytes,
            )?;
            validate_positive_finite(
                run.font_size_pt,
                &format!("{ctx}.font_size_pt"),
                limits.max_coord_abs_pt,
            )?;
            validate_coord(
                run.baseline_y_pt,
                &format!("{ctx}.baseline_y_pt"),
                limits.max_coord_abs_pt,
            )?;
            if !run.width_scale.is_finite() || run.width_scale <= 0.0 || run.width_scale > 10.0 {
                return Err(ConsorsOfficeError::InvalidArgument(format!(
                    "{ctx}.width_scale({})가 유효하지 않습니다.",
                    run.width_scale
                )));
            }
            if run.glyph_advances_pt.len() > limits.max_text_bytes_per_run {
                return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
                    "{ctx}.glyph_advances_pt({})가 상한({})을 초과했습니다.",
                    run.glyph_advances_pt.len(),
                    limits.max_text_bytes_per_run
                )));
            }
            for &adv in &run.glyph_advances_pt {
                if !adv.is_finite() || adv < 0.0 || adv > limits.max_coord_abs_pt {
                    return Err(ConsorsOfficeError::InvalidArgument(format!(
                        "{ctx}.glyph_advances_pt 값({adv})이 유효하지 않습니다."
                    )));
                }
            }
        }
        PaintOp::FillRect(fill) => {
            validate_anchor(&fill.anchor, &ctx, limits)?;
            validate_rect(fill.bbox_pt, &ctx, limits)?;
            if !fill.corner_radius_pt.is_finite()
                || fill.corner_radius_pt < 0.0
                || fill.corner_radius_pt > limits.max_coord_abs_pt
            {
                return Err(ConsorsOfficeError::InvalidArgument(format!(
                    "{ctx}.corner_radius_pt({})가 유효하지 않습니다.",
                    fill.corner_radius_pt
                )));
            }
        }
        PaintOp::StrokeRect(stroke) => {
            validate_anchor(&stroke.anchor, &ctx, limits)?;
            validate_rect(stroke.bbox_pt, &ctx, limits)?;
            validate_positive_finite(
                stroke.stroke_width_pt,
                &format!("{ctx}.stroke_width_pt"),
                limits.max_coord_abs_pt,
            )?;
        }
        PaintOp::Path(path) => {
            validate_anchor(&path.anchor, &ctx, limits)?;
            validate_rect(path.bbox_pt, &ctx, limits)?;
            if path.commands.len() > limits.max_path_commands {
                return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
                    "{ctx}.commands({})가 상한({})을 초과했습니다.",
                    path.commands.len(),
                    limits.max_path_commands
                )));
            }
            for cmd in &path.commands {
                validate_path_command(*cmd, &ctx, limits.max_coord_abs_pt)?;
            }
            if let Some(stroke) = path.stroke {
                validate_positive_finite(
                    stroke.width_pt,
                    &format!("{ctx}.stroke.width_pt"),
                    limits.max_coord_abs_pt,
                )?;
            }
        }
        PaintOp::ImageRef(img) => {
            validate_anchor(&img.anchor, &ctx, limits)?;
            validate_rect(img.bbox_pt, &ctx, limits)?;
            validate_identifier(
                &img.resource_id,
                &format!("{ctx}.resource_id"),
                limits.max_id_bytes,
            )?;
            validate_opacity(img.opacity, &format!("{ctx}.opacity"))?;
        }
        PaintOp::ClipPush(clip) => {
            validate_anchor(&clip.anchor, &ctx, limits)?;
            validate_rect(clip.bbox_pt, &ctx, limits)?;
            push_nest(stack, NestKind::Clip, &ctx, limits.max_nesting_depth)?;
        }
        PaintOp::ClipPop => {
            pop_nest(stack, NestKind::Clip, &ctx)?;
        }
        PaintOp::GroupPush(group) => {
            validate_anchor(&group.anchor, &ctx, limits)?;
            validate_rect(group.bbox_pt, &ctx, limits)?;
            validate_opacity(group.opacity, &format!("{ctx}.opacity"))?;
            if let Some(ref label) = group.label {
                validate_identifier(label, &format!("{ctx}.label"), limits.max_id_bytes)?;
            }
            push_nest(stack, NestKind::Group, &ctx, limits.max_nesting_depth)?;
        }
        PaintOp::GroupPop => {
            pop_nest(stack, NestKind::Group, &ctx)?;
        }
    }
    Ok(())
}

fn push_nest(
    stack: &mut Vec<NestKind>,
    kind: NestKind,
    ctx: &str,
    max_depth: usize,
) -> Result<(), ConsorsOfficeError> {
    if stack.len() >= max_depth {
        return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
            "{ctx} 중첩 깊이({})가 상한({max_depth})을 초과했습니다.",
            stack.len() + 1
        )));
    }
    stack.push(kind);
    Ok(())
}

fn pop_nest(
    stack: &mut Vec<NestKind>,
    expected: NestKind,
    ctx: &str,
) -> Result<(), ConsorsOfficeError> {
    match stack.pop() {
        Some(actual) if actual == expected => Ok(()),
        Some(actual) => Err(ConsorsOfficeError::InvalidArgument(format!(
            "{ctx} 스택 교차 불일치: 기대={expected:?}, 실제={actual:?}"
        ))),
        None => Err(ConsorsOfficeError::InvalidArgument(format!(
            "{ctx} 대응되는 Push 없이 Pop({expected:?})이 호출되었습니다."
        ))),
    }
}

fn validate_anchor(
    anchor: &SourceAnchor,
    ctx: &str,
    limits: &PaintIrLimits,
) -> Result<(), ConsorsOfficeError> {
    validate_identifier(
        &anchor.source_node_id,
        &format!("{ctx}.anchor.source_node_id"),
        limits.max_id_bytes,
    )?;
    if let Some((start, end)) = anchor.byte_range {
        if start > end || end > limits.max_byte_range_end {
            return Err(ConsorsOfficeError::InvalidArgument(format!(
                "{ctx}.anchor.byte_range({start}..{end})가 유효하지 않습니다 (상한 {}).",
                limits.max_byte_range_end
            )));
        }
    }
    Ok(())
}

fn validate_identifier(
    value: &str,
    field: &str,
    max_bytes: usize,
) -> Result<(), ConsorsOfficeError> {
    let trimmed = value.trim();
    if trimmed.is_empty() {
        return Err(ConsorsOfficeError::InvalidArgument(format!(
            "{field}가 비어 있습니다."
        )));
    }
    if value.len() > max_bytes {
        return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
            "{field} 길이({} bytes)가 상한({max_bytes} bytes)을 초과했습니다.",
            value.len()
        )));
    }
    if value.chars().any(char::is_control) {
        return Err(ConsorsOfficeError::InvalidArgument(format!(
            "{field}에 제어 문자가 포함되어 있습니다."
        )));
    }
    Ok(())
}

fn validate_rect(
    rect: RectPt,
    ctx: &str,
    limits: &PaintIrLimits,
) -> Result<(), ConsorsOfficeError> {
    if !rect.is_valid() {
        return Err(ConsorsOfficeError::InvalidArgument(format!(
            "{ctx}.bbox_pt({rect:?})에 비유한 좌표 또는 음수 크기가 포함되어 있습니다."
        )));
    }
    validate_coord(rect.x, &format!("{ctx}.bbox_pt.x"), limits.max_coord_abs_pt)?;
    validate_coord(rect.y, &format!("{ctx}.bbox_pt.y"), limits.max_coord_abs_pt)?;
    validate_coord(
        rect.width,
        &format!("{ctx}.bbox_pt.width"),
        limits.max_coord_abs_pt,
    )?;
    validate_coord(
        rect.height,
        &format!("{ctx}.bbox_pt.height"),
        limits.max_coord_abs_pt,
    )?;
    Ok(())
}

fn validate_coord(value: f64, field: &str, max_abs: f64) -> Result<(), ConsorsOfficeError> {
    if !value.is_finite() || value.abs() > max_abs {
        return Err(ConsorsOfficeError::InvalidArgument(format!(
            "{field}({value})가 유한 좌표 상한(±{max_abs} pt)을 벗어났습니다."
        )));
    }
    Ok(())
}

fn validate_positive_finite(
    value: f64,
    field: &str,
    max_val: f64,
) -> Result<(), ConsorsOfficeError> {
    if !value.is_finite() || value <= 0.0 || value > max_val {
        return Err(ConsorsOfficeError::InvalidArgument(format!(
            "{field}({value})가 양의 유한 범위(0 < v <= {max_val})를 벗어났습니다."
        )));
    }
    Ok(())
}

fn validate_opacity(opacity: f32, field: &str) -> Result<(), ConsorsOfficeError> {
    if !opacity.is_finite() || !(0.0..=1.0).contains(&opacity) {
        return Err(ConsorsOfficeError::InvalidArgument(format!(
            "{field}({opacity})가 0.0..=1.0 범위를 벗어났습니다."
        )));
    }
    Ok(())
}

fn validate_path_command(
    cmd: PathCommand,
    ctx: &str,
    max_abs: f64,
) -> Result<(), ConsorsOfficeError> {
    let points: &[super::PointPt] = match cmd {
        PathCommand::MoveTo { to } | PathCommand::LineTo { to } => &[to],
        PathCommand::QuadTo { ctrl, to } => &[ctrl, to],
        PathCommand::CubicTo { ctrl1, ctrl2, to } => &[ctrl1, ctrl2, to],
        PathCommand::Close => &[],
    };
    for pt in points {
        if !pt.is_finite() || pt.x.abs() > max_abs || pt.y.abs() > max_abs {
            return Err(ConsorsOfficeError::InvalidArgument(format!(
                "{ctx}.path 좌표({pt:?})가 유한 상한(±{max_abs} pt)을 벗어났습니다."
            )));
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::paint_ir::tests::sample_valid_tree;
    use crate::paint_ir::{ClipPushOp, ColorRgba, FillRectOp, GroupPushOp, PaintLayerKind};

    #[test]
    fn rejects_unsupported_schema_version() {
        let mut tree = sample_valid_tree();
        tree.schema_version = 99;
        assert!(matches!(
            tree.validate(),
            Err(ConsorsOfficeError::InvalidArgument(_))
        ));
    }

    #[test]
    fn rejects_nan_and_infinity_coordinates() {
        for bad in [f64::NAN, f64::INFINITY, f64::NEG_INFINITY] {
            let mut tree = sample_valid_tree();
            if let PaintOp::FillRect(ref mut fill) = tree.pages[0].layers[0].ops[0] {
                fill.bbox_pt.x = bad;
            }
            assert!(
                matches!(tree.validate(), Err(ConsorsOfficeError::InvalidArgument(_))),
                "must reject {bad}"
            );
        }
    }

    #[test]
    fn rejects_negative_bbox_dimensions() {
        let mut tree = sample_valid_tree();
        if let PaintOp::FillRect(ref mut fill) = tree.pages[0].layers[0].ops[0] {
            fill.bbox_pt.width = -1.0;
        }
        assert!(matches!(
            tree.validate(),
            Err(ConsorsOfficeError::InvalidArgument(_))
        ));
    }

    #[test]
    fn rejects_inverted_or_oversized_byte_range() {
        let mut tree = sample_valid_tree();
        if let PaintOp::TextRun(ref mut run) = tree.pages[0].layers[1].ops[2] {
            run.anchor.byte_range = Some((50, 10));
        }
        assert!(matches!(
            tree.validate(),
            Err(ConsorsOfficeError::InvalidArgument(_))
        ));

        let mut tree2 = sample_valid_tree();
        if let PaintOp::TextRun(ref mut run) = tree2.pages[0].layers[1].ops[2] {
            run.anchor.byte_range = Some((0, usize::MAX));
        }
        assert!(matches!(
            tree2.validate(),
            Err(ConsorsOfficeError::InvalidArgument(_))
        ));
    }

    #[test]
    fn rejects_empty_or_control_char_source_node_id() {
        let mut tree = sample_valid_tree();
        if let PaintOp::FillRect(ref mut fill) = tree.pages[0].layers[0].ops[0] {
            fill.anchor.source_node_id = "   ".to_string();
        }
        assert!(matches!(
            tree.validate(),
            Err(ConsorsOfficeError::InvalidArgument(_))
        ));

        let mut tree2 = sample_valid_tree();
        if let PaintOp::FillRect(ref mut fill) = tree2.pages[0].layers[0].ops[0] {
            fill.anchor.source_node_id = "node\n1".to_string();
        }
        assert!(matches!(
            tree2.validate(),
            Err(ConsorsOfficeError::InvalidArgument(_))
        ));
    }

    #[test]
    fn rejects_nesting_depth_overflow_and_mismatched_stacks() {
        let limits = PaintIrLimits {
            max_nesting_depth: 2,
            ..PaintIrLimits::default()
        };
        let mut deep_ops = Vec::new();
        for i in 0..3 {
            deep_ops.push(PaintOp::ClipPush(ClipPushOp {
                anchor: SourceAnchor::new(format!("c-{i}"), None),
                bbox_pt: RectPt::new(0.0, 0.0, 100.0, 100.0),
            }));
        }
        for _ in 0..3 {
            deep_ops.push(PaintOp::ClipPop);
        }
        let tree = PageLayerTree::new(
            None,
            vec![PageNode {
                page_index: 0,
                width_pt: 595.0,
                height_pt: 842.0,
                font_substitutions: vec![],
                layers: vec![PaintLayer {
                    kind: PaintLayerKind::Body,
                    ops: deep_ops,
                }],
            }],
        );
        assert!(matches!(
            tree.validate_with_limits(&limits),
            Err(ConsorsOfficeError::ResourceBudgetExceeded(_))
        ));

        // Interleaved ClipPush -> GroupPush -> ClipPop must fail.
        let crossed = PageLayerTree::new(
            None,
            vec![PageNode {
                page_index: 0,
                width_pt: 595.0,
                height_pt: 842.0,
                font_substitutions: vec![],
                layers: vec![PaintLayer {
                    kind: PaintLayerKind::Body,
                    ops: vec![
                        PaintOp::ClipPush(ClipPushOp {
                            anchor: SourceAnchor::new("c1", None),
                            bbox_pt: RectPt::new(0.0, 0.0, 10.0, 10.0),
                        }),
                        PaintOp::GroupPush(GroupPushOp {
                            anchor: SourceAnchor::new("g1", None),
                            bbox_pt: RectPt::new(0.0, 0.0, 10.0, 10.0),
                            opacity: 1.0,
                            label: None,
                        }),
                        PaintOp::ClipPop,
                        PaintOp::GroupPop,
                    ],
                }],
            }],
        );
        assert!(matches!(
            crossed.validate(),
            Err(ConsorsOfficeError::InvalidArgument(_))
        ));

        // Unclosed push at end of layer must fail.
        let unclosed = PageLayerTree::new(
            None,
            vec![PageNode {
                page_index: 0,
                width_pt: 595.0,
                height_pt: 842.0,
                font_substitutions: vec![],
                layers: vec![PaintLayer {
                    kind: PaintLayerKind::Body,
                    ops: vec![PaintOp::ClipPush(ClipPushOp {
                        anchor: SourceAnchor::new("c1", None),
                        bbox_pt: RectPt::new(0.0, 0.0, 10.0, 10.0),
                    })],
                }],
            }],
        );
        assert!(matches!(
            unclosed.validate(),
            Err(ConsorsOfficeError::InvalidArgument(_))
        ));
    }

    #[test]
    fn rejects_page_count_and_op_count_budget_overflow() {
        let limits = PaintIrLimits {
            max_pages: 1,
            max_ops_per_page: 2,
            ..PaintIrLimits::default()
        };

        let mut two_pages = sample_valid_tree();
        let mut p1 = two_pages.pages[0].clone();
        p1.page_index = 1;
        two_pages.pages.push(p1);
        assert!(matches!(
            two_pages.validate_with_limits(&limits),
            Err(ConsorsOfficeError::ResourceBudgetExceeded(_))
        ));

        let three_ops = PageLayerTree::new(
            None,
            vec![PageNode {
                page_index: 0,
                width_pt: 595.0,
                height_pt: 842.0,
                font_substitutions: vec![],
                layers: vec![PaintLayer {
                    kind: PaintLayerKind::Body,
                    ops: (0..3)
                        .map(|i| {
                            PaintOp::FillRect(FillRectOp {
                                anchor: SourceAnchor::new(format!("r-{i}"), None),
                                bbox_pt: RectPt::new(0.0, 0.0, 10.0, 10.0),
                                color: ColorRgba::BLACK,
                                corner_radius_pt: 0.0,
                            })
                        })
                        .collect(),
                }],
            }],
        );
        assert!(matches!(
            three_ops.validate_with_limits(&limits),
            Err(ConsorsOfficeError::ResourceBudgetExceeded(_))
        ));
    }

    #[test]
    fn rejects_duplicate_page_index() {
        let mut dup = sample_valid_tree();
        let copy = dup.pages[0].clone();
        dup.pages.push(copy);
        assert!(matches!(
            dup.validate(),
            Err(ConsorsOfficeError::InvalidArgument(_))
        ));
    }
}
