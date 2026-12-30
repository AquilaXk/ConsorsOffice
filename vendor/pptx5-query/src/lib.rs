#![forbid(unsafe_code)]
//! Rule-Based and Cost-Based Scene Graph Query Optimizer for pptx5 (Phase 4),
//! incorporating Hierarchical Group AABB Pushdown, Projection Bitmask Pushdown,
//! Bitwise Inheritance Short-Circuiting, SplitMix64 Geometry CSE,
//! 32-bit Packed SFNT Glyph Outline CSE, and `O(log R + log C)` Sub-Table Cell Pushdown.
//!
//! ## Example
//!
//! ```
//! use pptx5_query::{Projection, SceneQuery};
//!
//! let query = SceneQuery::full_render().with_projection(Projection::BOUNDS_ONLY);
//! assert!(query.projection.has(Projection::BOUNDS));
//! assert!(!query.projection.has(Projection::TEXT));
//! ```

mod chart_3d;
mod chart_analytics;
#[doc(hidden)]
pub mod chart_compile;
mod chart_layout;
#[doc(hidden)]
pub mod cost_optimizer;
mod spatial_exec;
mod table_compile;

pub use spatial_exec::{SpatialQueryExecution, SpatialSlideIndex};
mod text_search;

pub use chart_compile::compile_chart_node;
pub use chart_layout::{
    compute_adaptive_tick_stride, compute_box_whisker_stats, compute_squarified_treemap,
    compute_sunburst_arcs, fit_trendline, resolve_data_label_collisions, BoxWhiskerStats,
    FittedTrendline, LabelRect, SunburstArc, SunburstNode, TreemapTile, TrendlineModelKind,
};
pub use cost_optimizer::{
    CandidatePlanCost, CostBasedQueryOptimizer, CostExplainPlan, CostModel, DependencyKind,
    FlatRTree, MortonRangeIndex, OptimizationProfile, ShapeDependencyDag, SpatialLeafEntry,
    SpatialPlanKind, UniformSpatialGrid,
};
pub use pptx5_layout::{
    ChartPrimitive, CompiledChart, CompiledSceneNode, CompiledTable, CompiledTableBorderSegment,
    CompiledTableCell,
};
pub use table_compile::compile_table_node;

pub use text_search::{
    IndexedTextSpanRecord, SearchSourceKind, TextSearchIndex, TextSearchMatch, TextSearchOptions,
};

use pptx5_geom::{
    compile_custom_geometry, compile_preset_into_arena, compute_geom_cse_key, ArenaPathRef,
    PathArena, PresetId,
};
use pptx5_layout::{
    compile_shape_text_layout, FontRegistry, GlyphCacheKey, LayoutCseStats, TextStyleCascade,
};
use pptx5_model::{
    match_placeholder, AabbEmu, Affine2D, ChartSpaceModel, Emu, ExtraShapeEffects, FillStyle,
    GeometrySource, MasterTextStyles, NineLevelStyleSheet, PropMask, RawGroupNode, RawSceneNode,
    RawShapeStyle, RawTableStylesXml, ShapeFlags, TextBodyProps, ThemePalette,
};
use std::collections::{BTreeMap, HashMap};
use std::fmt;

/// Bitmask specifying which slide scene attributes to project during query execution.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(transparent)]
pub struct Projection(pub u8);

impl Projection {
    /// Project shape transforms and slide-space bounding boxes.
    pub const BOUNDS: u8 = 1 << 0;
    /// Project vector path geometry into the [`PathArena`].
    pub const GEOMETRY: u8 = 1 << 1;
    /// Project resolved shape fills, strokes, shadows, and effects.
    pub const FILL_STROKE: u8 = 1 << 2;
    /// Project rich text shaping, glyph outlines, and decorations.
    pub const TEXT: u8 = 1 << 3;
    /// Project embedded picture blip references.
    pub const MEDIA_BLIPS: u8 = 1 << 4;
    /// Project DrawingML table cell layouts and borders.
    pub const TABLES: u8 = 1 << 5;
    /// Project ChartML vector and label primitives.
    pub const CHARTS: u8 = 1 << 6;

    /// Minimal projection resolving only shape transforms and bounding boxes.
    pub const BOUNDS_ONLY: Self = Self(Self::BOUNDS);
    /// Projection sufficient for exact hit-testing without text glyph compilation.
    pub const HIT_TEST: Self =
        Self(Self::BOUNDS | Self::GEOMETRY | Self::FILL_STROKE | Self::TABLES | Self::CHARTS);
    /// Projection resolving only geometry outlines without fills, strokes, or text.
    pub const WIREFRAME: Self = Self(Self::BOUNDS | Self::GEOMETRY);
    /// Full visual projection excluding rich text glyph compilation.
    pub const SHAPES_NO_TEXT: Self = Self(
        Self::BOUNDS
            | Self::GEOMETRY
            | Self::FILL_STROKE
            | Self::MEDIA_BLIPS
            | Self::TABLES
            | Self::CHARTS,
    );
    /// Complete projection resolving all visual, text, media, table, and chart layers.
    pub const FULL_RENDER: Self = Self(
        Self::BOUNDS
            | Self::GEOMETRY
            | Self::FILL_STROKE
            | Self::TEXT
            | Self::MEDIA_BLIPS
            | Self::TABLES
            | Self::CHARTS,
    );

    /// Returns `true` if `bit` is enabled in this projection mask.
    #[inline(always)]
    pub const fn has(self, bit: u8) -> bool {
        (self.0 & bit) != 0
    }

    /// Translates this projection into the minimum [`PropMask`] bits needed during inheritance.
    #[inline]
    pub const fn required_prop_mask(self) -> u16 {
        let mut mask = PropMask::XFRM;
        if self.has(Self::GEOMETRY) {
            mask |= PropMask::GEOM;
        }
        if self.has(Self::FILL_STROKE) {
            mask |= PropMask::FILL | PropMask::STROKE;
        }
        if self.has(Self::TEXT) {
            mask |= PropMask::TEXT;
        }
        mask
    }
}

/// Declarative slide scene query specifying viewport bounds, projection, and shape filters.
#[non_exhaustive]
#[derive(Debug, Clone)]
pub struct SceneQuery {
    pub viewport: Option<AabbEmu>,
    pub projection: Projection,
    pub include_hidden: bool,
    pub only_pictures: bool,
    pub shape_id_filter: Option<u32>,
}

impl Default for SceneQuery {
    fn default() -> Self {
        Self {
            viewport: None,
            projection: Projection::FULL_RENDER,
            include_hidden: false,
            only_pictures: false,
            shape_id_filter: None,
        }
    }
}

impl SceneQuery {
    /// Constructs a query projecting all visual layers across the entire slide.
    pub fn full_render() -> Self {
        Self::default()
    }

    /// Restricts query results to shapes intersecting viewport `vp`.
    pub fn in_viewport(mut self, vp: AabbEmu) -> Self {
        self.viewport = Some(vp);
        self
    }

    /// Sets the [`Projection`] bitmask controlling compiled scene layers.
    pub fn with_projection(mut self, projection: Projection) -> Self {
        self.projection = projection;
        self
    }

    /// Controls whether shapes marked hidden (`p:cNvPr/@hidden="1"`) are included.
    pub fn include_hidden(mut self, yes: bool) -> Self {
        self.include_hidden = yes;
        self
    }

    /// Filters query output to a single shape matching `shape_id`.
    pub fn only_shape(mut self, shape_id: u32) -> Self {
        self.shape_id_filter = Some(shape_id);
        self
    }
}

/// Borrowed theme, font, relationship, and chart context passed into hierarchical scene compilation.
pub struct TextQueryContext<'a> {
    pub slide_number: u32,
    pub default_text_style: Option<&'a NineLevelStyleSheet>,
    pub master_tx_styles: Option<&'a MasterTextStyles>,
    pub slide_rels: Option<&'a BTreeMap<String, (String, String)>>,
    pub chart_models: Option<&'a HashMap<String, ChartSpaceModel>>,
    pub table_styles: Option<&'a RawTableStylesXml>,
    pub theme: Option<&'a ThemePalette>,
    pub color_map: Option<&'a BTreeMap<String, String>>,
    pub theme_minor_font: &'a str,
    pub theme_major_font: &'a str,
    pub fonts: &'a mut FontRegistry,
}

#[non_exhaustive]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PhysicalAccessPath {
    HierarchicalTreePushdown,
    SequentialZOrderScan,
    MortonZCurveRangeScan,
    DirectIdSeek,
}

#[derive(Debug, Clone)]
pub struct ExplainPlan {
    pub access_path: PhysicalAccessPath,
    pub projection: Projection,
    pub selectivity: f64,
    pub estimated_cost: f64,
    pub total_leaf_candidates: usize,
    pub groups_visited: usize,
    pub groups_pruned_by_bbox: usize,
    pub leaves_skipped_in_pruned_groups: usize,
    pub leaves_pruned_by_flags: usize,
    pub leaves_pruned_by_bbox: usize,
    pub inheritance_short_circuits: usize,
    pub inheritance_parent_lookups: usize,
    pub geom_cse_compiles: usize,
    pub geom_cse_hits: usize,
    pub geom_skipped_by_projection: usize,
    pub glyph_cse_compiles: usize,
    pub glyph_cse_hits: usize,
    pub positioned_glyphs: usize,
    pub text_skipped_by_projection: usize,
    pub table_cells_compiled: usize,
    pub table_cells_pruned_by_viewport: usize,
    pub tables_skipped_by_projection: usize,
    pub chart_points_compiled: usize,
    pub chart_points_pruned_by_viewport: usize,
    pub charts_skipped_by_projection: usize,
    pub output_rows: usize,
}

impl ExplainPlan {
    pub fn format_tree(&self) -> String {
        format!(
            "Project(mask=0x{:02X}) -> rows={} (cost={:.2}, selectivity={:.3})\n  \
             -> Access({:?}, candidates={})\n  \
             -> GroupPushdown(visited={}, pruned_groups={}, skipped_descendants={})\n  \
             -> LeafFilter(pruned_flags={}, pruned_bbox={})\n  \
             -> BitwiseInheritance(short_circuits={}, parent_lookups={})\n  \
             -> GeometryCSE(compiles={}, cache_hits={}, skipped_by_proj={})\n  \
             -> GlyphOutlineCSE(compiles={}, cache_hits={}, positioned={}, skipped_by_proj={})\n  \
             -> TableGridPushdown(compiled_cells={}, pruned_by_vp={}, skipped_by_proj={})\n  \
             -> ChartPushdown(compiled_pts={}, pruned_by_vp={}, skipped_by_proj={})",
            self.projection.0,
            self.output_rows,
            self.estimated_cost,
            self.selectivity,
            self.access_path,
            self.total_leaf_candidates,
            self.groups_visited,
            self.groups_pruned_by_bbox,
            self.leaves_skipped_in_pruned_groups,
            self.leaves_pruned_by_flags,
            self.leaves_pruned_by_bbox,
            self.inheritance_short_circuits,
            self.inheritance_parent_lookups,
            self.geom_cse_compiles,
            self.geom_cse_hits,
            self.geom_skipped_by_projection,
            self.glyph_cse_compiles,
            self.glyph_cse_hits,
            self.positioned_glyphs,
            self.text_skipped_by_projection,
            self.table_cells_compiled,
            self.table_cells_pruned_by_viewport,
            self.tables_skipped_by_projection,
            self.chart_points_compiled,
            self.chart_points_pruned_by_viewport,
            self.charts_skipped_by_projection
        )
    }
}

impl fmt::Display for ExplainPlan {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.format_tree())
    }
}

/// Output of executing a [`SceneQuery`]: compiled nodes, shared path arena, and explain telemetry.
#[derive(Debug, Clone)]
pub struct QueryOutput {
    pub nodes: Vec<CompiledSceneNode>,
    pub arena: PathArena,
    pub explain: ExplainPlan,
}

fn count_subtree_leaves(nodes: &[RawSceneNode]) -> usize {
    let mut c = 0;
    for n in nodes {
        match n {
            RawSceneNode::Leaf(_)
            | RawSceneNode::Table(_)
            | RawSceneNode::SmartArt(_)
            | RawSceneNode::Chart(_) => c += 1,
            RawSceneNode::Group(g) => c += count_subtree_leaves(&g.children),
        }
    }
    c
}

/// Executes a hierarchical slide scene query without text/theme context (geometry and bounds only).
pub fn execute_hierarchical_query(
    slide_size: (Emu, Emu),
    tree: &[RawSceneNode],
    layout_shapes: &[RawShapeStyle],
    master_shapes: &[RawShapeStyle],
    query: &SceneQuery,
) -> QueryOutput {
    execute_hierarchical_query_with_text(
        slide_size,
        tree,
        layout_shapes,
        master_shapes,
        query,
        None,
    )
}

pub fn execute_hierarchical_query_with_text(
    slide_size: (Emu, Emu),
    tree: &[RawSceneNode],
    layout_shapes: &[RawShapeStyle],
    master_shapes: &[RawShapeStyle],
    query: &SceneQuery,
    mut text_ctx: Option<&mut TextQueryContext<'_>>,
) -> QueryOutput {
    let total_candidates = count_subtree_leaves(tree);
    let slide_aabb = AabbEmu::new(0, 0, slide_size.0 .0, slide_size.1 .0);
    let selectivity = match &query.viewport {
        Some(vp) => {
            let s_area = slide_aabb.area().max(1) as f64;
            ((vp.area() as f64) / s_area).clamp(0.0, 1.0)
        }
        None => 1.0,
    };

    let mut arena =
        PathArena::with_capacity(total_candidates * 16 + 64, total_candidates * 48 + 128);
    let mut cse_cache: HashMap<u64, ArenaPathRef> = HashMap::with_capacity(total_candidates);
    let mut glyph_cse: HashMap<GlyphCacheKey, ArenaPathRef> = HashMap::with_capacity(128);
    let mut nodes = Vec::with_capacity((total_candidates as f64 * selectivity).ceil() as usize + 4);
    let mut z_counter: u32 = 0;

    let mut explain = ExplainPlan {
        access_path: if query.shape_id_filter.is_some() {
            PhysicalAccessPath::DirectIdSeek
        } else {
            PhysicalAccessPath::HierarchicalTreePushdown
        },
        projection: query.projection,
        selectivity,
        estimated_cost: (total_candidates as f64) * (0.25 + 0.75 * selectivity),
        total_leaf_candidates: total_candidates,
        groups_visited: 0,
        groups_pruned_by_bbox: 0,
        leaves_skipped_in_pruned_groups: 0,
        leaves_pruned_by_flags: 0,
        leaves_pruned_by_bbox: 0,
        inheritance_short_circuits: 0,
        inheritance_parent_lookups: 0,
        geom_cse_compiles: 0,
        geom_cse_hits: 0,
        geom_skipped_by_projection: 0,
        glyph_cse_compiles: 0,
        glyph_cse_hits: 0,
        positioned_glyphs: 0,
        text_skipped_by_projection: 0,
        table_cells_compiled: 0,
        table_cells_pruned_by_viewport: 0,
        tables_skipped_by_projection: 0,
        chart_points_compiled: 0,
        chart_points_pruned_by_viewport: 0,
        charts_skipped_by_projection: 0,
        output_rows: 0,
    };

    eval_node_list(
        tree,
        &Affine2D::IDENTITY,
        None,
        layout_shapes,
        master_shapes,
        query,
        &mut text_ctx,
        &mut z_counter,
        &mut arena,
        &mut cse_cache,
        &mut glyph_cse,
        &mut nodes,
        &mut explain,
    );

    explain.output_rows = nodes.len();
    QueryOutput {
        nodes,
        arena,
        explain,
    }
}

#[allow(clippy::too_many_arguments)]
fn eval_node_list<'g>(
    list: &'g [RawSceneNode],
    parent_affine: &Affine2D,
    inherited_group_fill: Option<(&'g FillStyle, Affine2D, (Emu, Emu))>,
    layout_shapes: &[RawShapeStyle],
    master_shapes: &[RawShapeStyle],
    query: &SceneQuery,
    text_ctx: &mut Option<&mut TextQueryContext<'_>>,
    z_counter: &mut u32,
    arena: &mut PathArena,
    cse_cache: &mut HashMap<u64, ArenaPathRef>,
    glyph_cse: &mut HashMap<GlyphCacheKey, ArenaPathRef>,
    out: &mut Vec<CompiledSceneNode>,
    explain: &mut ExplainPlan,
) {
    let required_props = query.projection.required_prop_mask();
    let need_text = query.projection.has(Projection::TEXT);

    for item in list {
        match item {
            RawSceneNode::Group(grp) => {
                eval_group(
                    grp,
                    parent_affine,
                    inherited_group_fill,
                    layout_shapes,
                    master_shapes,
                    query,
                    text_ctx,
                    z_counter,
                    arena,
                    cse_cache,
                    glyph_cse,
                    out,
                    explain,
                );
            }
            RawSceneNode::Table(tbl) => {
                let my_z = *z_counter;
                *z_counter += 1;

                if let Some(wanted_id) = query.shape_id_filter {
                    if tbl.id != wanted_id {
                        explain.leaves_pruned_by_flags += 1;
                        continue;
                    }
                }
                if !query.include_hidden && tbl.flags.has(ShapeFlags::HIDDEN) {
                    explain.leaves_pruned_by_flags += 1;
                    continue;
                }
                if query.only_pictures {
                    explain.leaves_pruned_by_flags += 1;
                    continue;
                }

                let mut local_xfrm = tbl.xfrm;
                let local_affine = Affine2D::from_shape_xfrm(&local_xfrm);
                let world_affine = parent_affine.compose(&local_affine);
                let est_aabb = world_affine
                    .world_aabb(
                        local_xfrm.cx.0,
                        local_xfrm.cy.0.max(228_600 * (tbl.rows as i64)),
                    )
                    .expand(114_300);

                if let Some(ref vp) = query.viewport {
                    if !est_aabb.intersects(vp) {
                        explain.leaves_pruned_by_bbox += 1;
                        continue;
                    }
                }

                let compiled_tbl = if query.projection.has(Projection::TABLES) {
                    let ct = compile_table_node(
                        tbl,
                        &world_affine,
                        query,
                        text_ctx,
                        arena,
                        glyph_cse,
                        explain,
                    );
                    local_xfrm.cx = Emu(ct.total_w_emu);
                    local_xfrm.cy = Emu(ct.total_h_emu);
                    Some(ct)
                } else {
                    explain.tables_skipped_by_projection += 1;
                    None
                };

                let exact_aabb = world_affine
                    .world_aabb(local_xfrm.cx.0, local_xfrm.cy.0)
                    .expand(76_200);

                out.push(CompiledSceneNode {
                    id: tbl.id,
                    z_order: my_z,
                    name: tbl.name.clone(),
                    flags: tbl.flags,
                    local_size: (local_xfrm.cx, local_xfrm.cy),
                    local_xfrm,
                    world_affine,
                    world_aabb: exact_aabb,
                    preset_name: "table".to_string(),
                    path_ref: None,
                    fill: FillStyle::None,
                    stroke: None,
                    shadow: None,
                    extra_effects: ExtraShapeEffects::default(),
                    fill_space_override: None,
                    body_props: TextBodyProps::default(),
                    paragraphs: Vec::new(),
                    text_layout: None,
                    table: compiled_tbl,
                    chart: None,
                });
            }
            RawSceneNode::Chart(ch_ref) => {
                let my_z = *z_counter;
                *z_counter += 1;

                if let Some(wanted_id) = query.shape_id_filter {
                    if ch_ref.id != wanted_id {
                        explain.leaves_pruned_by_flags += 1;
                        continue;
                    }
                }
                if !query.include_hidden && ch_ref.flags.has(ShapeFlags::HIDDEN) {
                    explain.leaves_pruned_by_flags += 1;
                    continue;
                }
                if query.only_pictures {
                    explain.leaves_pruned_by_flags += 1;
                    continue;
                }

                let local_affine = Affine2D::from_shape_xfrm(&ch_ref.xfrm);
                let world_affine = parent_affine.compose(&local_affine);
                let world_aabb = world_affine
                    .world_aabb(ch_ref.xfrm.cx.0, ch_ref.xfrm.cy.0)
                    .expand(76_200);

                if let Some(ref vp) = query.viewport {
                    if !world_aabb.intersects(vp) {
                        explain.leaves_pruned_by_bbox += 1;
                        continue;
                    }
                }

                let compiled_chart = if query.projection.has(Projection::CHARTS) {
                    let model_opt = text_ctx
                        .as_deref()
                        .and_then(|tc| tc.chart_models)
                        .and_then(|cm| cm.get(&ch_ref.rel_id))
                        .cloned();
                    model_opt.map(|m| {
                        compile_chart_node(
                            &m,
                            ((ch_ref.xfrm.cx.0, ch_ref.xfrm.cy.0), &world_affine),
                            query,
                            text_ctx,
                            arena,
                            glyph_cse,
                            explain,
                        )
                    })
                } else {
                    explain.charts_skipped_by_projection += 1;
                    None
                };

                out.push(CompiledSceneNode {
                    id: ch_ref.id,
                    z_order: my_z,
                    name: ch_ref.name.clone(),
                    flags: ch_ref.flags,
                    local_size: (ch_ref.xfrm.cx, ch_ref.xfrm.cy),
                    local_xfrm: ch_ref.xfrm,
                    world_affine,
                    world_aabb,
                    preset_name: "chart".to_string(),
                    path_ref: None,
                    fill: FillStyle::None,
                    stroke: None,
                    shadow: None,
                    extra_effects: ExtraShapeEffects::default(),
                    fill_space_override: None,
                    body_props: TextBodyProps::default(),
                    paragraphs: Vec::new(),
                    text_layout: None,
                    table: None,
                    chart: compiled_chart,
                });
            }
            RawSceneNode::SmartArt(sa) => {
                let my_z = *z_counter;
                *z_counter += 1;

                if let Some(wanted_id) = query.shape_id_filter {
                    if sa.id != wanted_id {
                        explain.leaves_pruned_by_flags += 1;
                        continue;
                    }
                }
                if !query.include_hidden && sa.flags.has(ShapeFlags::HIDDEN) {
                    explain.leaves_pruned_by_flags += 1;
                    continue;
                }
                if query.only_pictures {
                    explain.leaves_pruned_by_flags += 1;
                    continue;
                }

                let local_affine = Affine2D::from_shape_xfrm(&sa.xfrm);
                let world_affine = parent_affine.compose(&local_affine);
                let world_aabb = world_affine.world_aabb(sa.xfrm.cx.0, sa.xfrm.cy.0);
                if let Some(ref vp) = query.viewport {
                    if !world_aabb.intersects(vp) {
                        explain.leaves_pruned_by_bbox += 1;
                        continue;
                    }
                }

                out.push(CompiledSceneNode {
                    id: sa.id,
                    z_order: my_z,
                    name: sa.name.clone(),
                    flags: sa.flags,
                    local_size: (sa.xfrm.cx, sa.xfrm.cy),
                    local_xfrm: sa.xfrm,
                    world_affine,
                    world_aabb,
                    preset_name: "smartArt".to_string(),
                    path_ref: None,
                    fill: FillStyle::None,
                    stroke: None,
                    shadow: None,
                    extra_effects: ExtraShapeEffects::default(),
                    fill_space_override: None,
                    body_props: TextBodyProps::default(),
                    paragraphs: Vec::new(),
                    text_layout: None,
                    table: None,
                    chart: None,
                });
            }
            RawSceneNode::Leaf(raw) => {
                let my_z = *z_counter;
                *z_counter += 1;

                if let Some(wanted_id) = query.shape_id_filter {
                    if raw.id != wanted_id {
                        explain.leaves_pruned_by_flags += 1;
                        continue;
                    }
                }
                if !query.include_hidden && raw.flags.has(ShapeFlags::HIDDEN) {
                    explain.leaves_pruned_by_flags += 1;
                    continue;
                }
                if query.only_pictures && !raw.flags.has(ShapeFlags::IS_PIC) {
                    explain.leaves_pruned_by_flags += 1;
                    continue;
                }

                let missing = raw.prop_mask.missing_from(required_props);
                let need_ph_for_text = need_text && !raw.paragraphs.is_empty();
                let (layout_parent, master_parent) = if missing != 0 || need_ph_for_text {
                    if let Some(ref ph) = raw.placeholder {
                        explain.inheritance_parent_lookups += 1;
                        (
                            match_placeholder(ph, layout_shapes),
                            match_placeholder(ph, master_shapes),
                        )
                    } else {
                        explain.inheritance_short_circuits += 1;
                        (None, None)
                    }
                } else {
                    explain.inheritance_short_circuits += 1;
                    (None, None)
                };

                let mut local_xfrm = raw
                    .xfrm
                    .or_else(|| layout_parent.and_then(|p| p.xfrm))
                    .or_else(|| master_parent.and_then(|p| p.xfrm))
                    .unwrap_or_default();

                // Preserve a 1px (9_525 EMU) minimum extent for degenerate zero-height or
                // zero-width filled/stroked non-connector shapes (e.g. thin horizontal
                // divider polygons with `cy == 0, cx > 0`), without disturbing open line/connector
                // presets whose stroke already renders along the axis.
                if !raw.flags.has(ShapeFlags::IS_CONNECTOR)
                    && ((local_xfrm.cy.0 == 0 && local_xfrm.cx.0 > 0)
                        || (local_xfrm.cx.0 == 0 && local_xfrm.cy.0 > 0))
                {
                    let geom_src_hint = raw
                        .geom
                        .as_ref()
                        .or_else(|| layout_parent.and_then(|p| p.geom.as_ref()))
                        .or_else(|| master_parent.and_then(|p| p.geom.as_ref()));
                    let is_line_preset = matches!(
                        geom_src_hint,
                        Some(GeometrySource::Preset { preset, .. })
                            if preset.as_str() == "line"
                                || preset.as_str().contains("Connector")
                    );
                    if !is_line_preset {
                        let has_fill = raw
                            .fill
                            .as_ref()
                            .or_else(|| layout_parent.and_then(|p| p.fill.as_ref()))
                            .or_else(|| master_parent.and_then(|p| p.fill.as_ref()))
                            .is_some_and(|f| !matches!(f, FillStyle::None));
                        let has_stroke = raw
                            .stroke
                            .or_else(|| layout_parent.and_then(|p| p.stroke))
                            .or_else(|| master_parent.and_then(|p| p.stroke))
                            .is_some();
                        if has_fill || has_stroke {
                            if local_xfrm.cy.0 == 0 && local_xfrm.cx.0 > 0 {
                                local_xfrm.cy = Emu(9_525);
                            } else if local_xfrm.cx.0 == 0 && local_xfrm.cy.0 > 0 {
                                local_xfrm.cx = Emu(9_525);
                            }
                        }
                    }
                }

                let local_affine = Affine2D::from_shape_xfrm(&local_xfrm);
                let world_affine = parent_affine.compose(&local_affine);
                let stroke_margin = raw.stroke.as_ref().map(|s| s.width.0 * 2).unwrap_or(25_400);
                let shdw_margin = raw.shadow.map(|s| s.blur_rad.0 + s.dist.0).unwrap_or(0)
                    + raw.extra_effects.halo_margin_emu();
                let mut world_aabb = world_affine
                    .world_aabb(local_xfrm.cx.0, local_xfrm.cy.0)
                    .expand(stroke_margin + shdw_margin);

                if let Some(ref vp) = query.viewport {
                    if !world_aabb.intersects(vp) {
                        explain.leaves_pruned_by_bbox += 1;
                        continue;
                    }
                }

                let (preset_name, mut path_ref) = if query.projection.has(Projection::GEOMETRY) {
                    let geom_src = raw
                        .geom
                        .as_ref()
                        .or_else(|| layout_parent.and_then(|p| p.geom.as_ref()))
                        .or_else(|| master_parent.and_then(|p| p.geom.as_ref()));

                    match geom_src {
                        Some(GeometrySource::Custom(cust_xml)) => {
                            explain.geom_cse_compiles += 1;
                            let pref = compile_custom_geometry(
                                cust_xml,
                                local_xfrm.cx.0,
                                local_xfrm.cy.0,
                                arena,
                            )
                            .unwrap_or_default();
                            ("custGeom".to_string(), Some(pref))
                        }
                        Some(GeometrySource::Preset {
                            preset,
                            adjustments,
                        }) => {
                            let key = compute_geom_cse_key(
                                *preset,
                                local_xfrm.cx.0,
                                local_xfrm.cy.0,
                                adjustments,
                            );
                            let pref = if let Some(&cached) = cse_cache.get(&key) {
                                explain.geom_cse_hits += 1;
                                cached
                            } else {
                                explain.geom_cse_compiles += 1;
                                let compiled = compile_preset_into_arena(
                                    *preset,
                                    local_xfrm.cx.0,
                                    local_xfrm.cy.0,
                                    adjustments,
                                    arena,
                                );
                                cse_cache.insert(key, compiled);
                                compiled
                            };
                            (preset.as_str().to_string(), Some(pref))
                        }
                        None => {
                            let key = compute_geom_cse_key(
                                PresetId::RECT,
                                local_xfrm.cx.0,
                                local_xfrm.cy.0,
                                &[],
                            );
                            let pref = if let Some(&cached) = cse_cache.get(&key) {
                                explain.geom_cse_hits += 1;
                                cached
                            } else {
                                explain.geom_cse_compiles += 1;
                                let compiled = compile_preset_into_arena(
                                    PresetId::RECT,
                                    local_xfrm.cx.0,
                                    local_xfrm.cy.0,
                                    &[],
                                    arena,
                                );
                                cse_cache.insert(key, compiled);
                                compiled
                            };
                            ("rect".to_string(), Some(pref))
                        }
                    }
                } else {
                    explain.geom_skipped_by_projection += 1;
                    ("deferred".to_string(), None)
                };

                let mut fill_space_override = None;
                let fill = if query.projection.has(Projection::FILL_STROKE) {
                    let raw_f = raw
                        .fill
                        .clone()
                        .or_else(|| layout_parent.and_then(|p| p.fill.clone()))
                        .or_else(|| master_parent.and_then(|p| p.fill.clone()))
                        .unwrap_or(FillStyle::None);
                    let f = if matches!(raw_f, FillStyle::GroupInherited) {
                        if let Some((gf, g_aff, g_sz)) = inherited_group_fill {
                            fill_space_override = Some((g_aff, g_sz));
                            gf.clone()
                        } else {
                            FillStyle::None
                        }
                    } else {
                        raw_f
                    };
                    if !query.projection.has(Projection::MEDIA_BLIPS)
                        && matches!(f, FillStyle::Blip(_))
                    {
                        FillStyle::None
                    } else {
                        f
                    }
                } else {
                    FillStyle::None
                };

                let stroke = if query.projection.has(Projection::FILL_STROKE) {
                    raw.stroke
                        .or_else(|| layout_parent.and_then(|p| p.stroke))
                        .or_else(|| master_parent.and_then(|p| p.stroke))
                } else {
                    None
                };

                let shadow = if query.projection.has(Projection::FILL_STROKE) {
                    raw.shadow
                        .or_else(|| layout_parent.and_then(|p| p.shadow))
                        .or_else(|| master_parent.and_then(|p| p.shadow))
                } else {
                    None
                };

                let mut body_props = raw
                    .body_props
                    .or_else(|| layout_parent.and_then(|p| p.body_props))
                    .or_else(|| master_parent.and_then(|p| p.body_props))
                    .unwrap_or_default();

                // ECMA-376 presetShapeDefinitions.xml inner `<a:rect>` text rectangle insets:
                // - `<roundRect>`: `il = min(w, h) * (adj / 100000) * (1 - 1/sqrt(2))`
                // - `<plaque>`: `il = min(w, h) * (adj / 100000) * (1/sqrt(2))`
                if let Some(GeometrySource::Preset {
                    preset,
                    adjustments,
                }) = raw
                    .geom
                    .as_ref()
                    .or_else(|| layout_parent.and_then(|p| p.geom.as_ref()))
                    .or_else(|| master_parent.and_then(|p| p.geom.as_ref()))
                {
                    let inset_factor = match preset.as_str() {
                        "roundRect" => Some(1.0 - std::f64::consts::FRAC_1_SQRT_2),
                        "plaque" => Some(std::f64::consts::FRAC_1_SQRT_2),
                        _ => None,
                    };
                    if let Some(factor) = inset_factor {
                        let adj = adjustments
                            .iter()
                            .find(|(k, _)| k == "adj" || k == "adj1")
                            .map(|(_, v)| *v)
                            .unwrap_or(16_667)
                            .clamp(0, 50_000) as f64;
                        let ss = local_xfrm.cx.0.min(local_xfrm.cy.0).max(0) as f64;
                        let il = (ss * (adj / 100_000.0) * factor).round() as i64;
                        if il > 0 {
                            body_props.l_ins = Emu(body_props.l_ins.0.saturating_add(il));
                            body_props.r_ins = Emu(body_props.r_ins.0.saturating_add(il));
                            body_props.t_ins = Emu(body_props.t_ins.0.saturating_add(il));
                            body_props.b_ins = Emu(body_props.b_ins.0.saturating_add(il));
                        }
                    }
                }

                let (paragraphs, text_layout) = if need_text {
                    let paras = raw.paragraphs.clone();
                    let tl = if !paras.is_empty() {
                        if let Some(tctx) = text_ctx.as_deref_mut() {
                            let cascade = TextStyleCascade {
                                default_text_style: tctx.default_text_style,
                                master_tx_styles: tctx.master_tx_styles,
                                master_placeholder: master_parent,
                                layout_placeholder: layout_parent,
                                slide_shape: raw,
                                slide_rels: tctx.slide_rels,
                                theme_minor_font: tctx.theme_minor_font,
                                theme_major_font: tctx.theme_major_font,
                            };
                            let mut l_stats = LayoutCseStats::default();
                            let mut compiled_tl = compile_shape_text_layout(
                                tctx.slide_number,
                                (local_xfrm.cx, local_xfrm.cy),
                                body_props,
                                &paras,
                                &cascade,
                                tctx.fonts,
                                arena,
                                glyph_cse,
                                &mut l_stats,
                            );
                            if matches!(body_props.autofit, pptx5_model::AutofitMode::ShapeAutofit)
                                && matches!(body_props.vert, pptx5_model::TextVerticalMode::Horz)
                                && compiled_tl.content_height_emu > 0.0
                            {
                                let needed_cy = (compiled_tl.content_height_emu.ceil() as i64)
                                    + body_props.t_ins.0.max(0)
                                    + body_props.b_ins.0.max(0);
                                if needed_cy > local_xfrm.cy.0 {
                                    local_xfrm.cy = Emu(needed_cy);
                                    world_aabb = world_affine
                                        .world_aabb(local_xfrm.cx.0, local_xfrm.cy.0)
                                        .expand(stroke_margin + shdw_margin);
                                    if query.projection.has(Projection::GEOMETRY) {
                                        let geom_src = raw
                                            .geom
                                            .as_ref()
                                            .or_else(|| layout_parent.and_then(|p| p.geom.as_ref()))
                                            .or_else(|| {
                                                master_parent.and_then(|p| p.geom.as_ref())
                                            });
                                        path_ref = match geom_src {
                                            Some(GeometrySource::Custom(cust_xml)) => {
                                                compile_custom_geometry(
                                                    cust_xml,
                                                    local_xfrm.cx.0,
                                                    local_xfrm.cy.0,
                                                    arena,
                                                )
                                                .ok()
                                            }
                                            Some(GeometrySource::Preset {
                                                preset,
                                                adjustments,
                                            }) => Some(compile_preset_into_arena(
                                                *preset,
                                                local_xfrm.cx.0,
                                                local_xfrm.cy.0,
                                                adjustments,
                                                arena,
                                            )),
                                            None => Some(compile_preset_into_arena(
                                                PresetId::RECT,
                                                local_xfrm.cx.0,
                                                local_xfrm.cy.0,
                                                &[],
                                                arena,
                                            )),
                                        };
                                    }
                                    if !matches!(body_props.anchor, pptx5_model::TextAnchor::Top) {
                                        compiled_tl = compile_shape_text_layout(
                                            tctx.slide_number,
                                            (local_xfrm.cx, local_xfrm.cy),
                                            body_props,
                                            &paras,
                                            &cascade,
                                            tctx.fonts,
                                            arena,
                                            glyph_cse,
                                            &mut l_stats,
                                        );
                                    }
                                }
                            }
                            explain.glyph_cse_compiles += l_stats.glyph_compiles;
                            explain.glyph_cse_hits += l_stats.glyph_cache_hits;
                            explain.positioned_glyphs += l_stats.total_positioned_glyphs;
                            Some(compiled_tl)
                        } else {
                            None
                        }
                    } else {
                        None
                    };
                    (paras, tl)
                } else {
                    if !raw.paragraphs.is_empty() {
                        explain.text_skipped_by_projection += 1;
                    }
                    (Vec::new(), None)
                };

                out.push(CompiledSceneNode {
                    id: raw.id,
                    z_order: my_z,
                    name: raw.name.clone(),
                    flags: raw.flags,
                    local_size: (local_xfrm.cx, local_xfrm.cy),
                    local_xfrm,
                    world_affine,
                    world_aabb,
                    preset_name,
                    path_ref,
                    fill,
                    stroke,
                    shadow,
                    extra_effects: raw.extra_effects,
                    fill_space_override,
                    body_props,
                    paragraphs,
                    text_layout,
                    table: None,
                    chart: None,
                });
            }
        }
    }
}

#[allow(clippy::too_many_arguments)]
fn eval_group<'g>(
    grp: &'g RawGroupNode,
    parent_affine: &Affine2D,
    inherited_group_fill: Option<(&'g FillStyle, Affine2D, (Emu, Emu))>,
    layout_shapes: &[RawShapeStyle],
    master_shapes: &[RawShapeStyle],
    query: &SceneQuery,
    text_ctx: &mut Option<&mut TextQueryContext<'_>>,
    z_counter: &mut u32,
    arena: &mut PathArena,
    cse_cache: &mut HashMap<u64, ArenaPathRef>,
    glyph_cse: &mut HashMap<GlyphCacheKey, ArenaPathRef>,
    out: &mut Vec<CompiledSceneNode>,
    explain: &mut ExplainPlan,
) {
    explain.groups_visited += 1;
    if !query.include_hidden && grp.flags.has(ShapeFlags::HIDDEN) {
        let skipped = count_subtree_leaves(&grp.children);
        *z_counter += skipped as u32;
        explain.leaves_pruned_by_flags += skipped;
        return;
    }

    let box_affine = Affine2D::from_shape_xfrm(&grp.xfrm);
    let grp_world_box = parent_affine
        .compose(&box_affine)
        .world_aabb(grp.xfrm.cx.0, grp.xfrm.cy.0)
        .expand(80_000);

    if let Some(ref vp) = query.viewport {
        if !grp_world_box.intersects(vp) {
            let skipped = count_subtree_leaves(&grp.children);
            *z_counter += skipped as u32;
            explain.groups_pruned_by_bbox += 1;
            explain.leaves_skipped_in_pruned_groups += skipped;
            return;
        }
    }

    let grp_box_world = parent_affine.compose(&box_affine);
    let next_group_fill = match grp.group_fill.as_ref() {
        Some(FillStyle::GroupInherited) | None => inherited_group_fill,
        Some(FillStyle::None) => None,
        Some(concrete) => Some((concrete, grp_box_world, (grp.xfrm.cx, grp.xfrm.cy))),
    };
    let child_to_grp = Affine2D::from_group_xfrm(&grp.xfrm, grp.ch_off, grp.ch_ext);
    let combined_affine = parent_affine.compose(&child_to_grp);
    eval_node_list(
        &grp.children,
        &combined_affine,
        next_group_fill,
        layout_shapes,
        master_shapes,
        query,
        text_ctx,
        z_counter,
        arena,
        cse_cache,
        glyph_cse,
        out,
        explain,
    );
}

#[derive(Debug, Clone, Copy)]
struct MortonEntry {
    morton_center: u32,
    node_index: u32,
    z_order: u32,
    aabb: AabbEmu,
}

#[derive(Debug, Clone)]
pub struct MortonSpatialIndex {
    slide_w: i64,
    slide_h: i64,
    max_half_span_x: i64,
    max_half_span_y: i64,
    entries: Vec<MortonEntry>,
    id_map: HashMap<u32, usize>,
}

impl MortonSpatialIndex {
    pub fn build(slide_size: (Emu, Emu), nodes: &[CompiledSceneNode]) -> Self {
        let sw = slide_size.0 .0.max(1);
        let sh = slide_size.1 .0.max(1);
        let mut max_hx = 0i64;
        let mut max_hy = 0i64;
        let mut entries = Vec::with_capacity(nodes.len());
        let mut id_map = HashMap::with_capacity(nodes.len());

        for (idx, n) in nodes.iter().enumerate() {
            let hx = (n.world_aabb.max_x - n.world_aabb.min_x) / 2 + 1;
            let hy = (n.world_aabb.max_y - n.world_aabb.min_y) / 2 + 1;
            max_hx = max_hx.max(hx);
            max_hy = max_hy.max(hy);
            id_map.insert(n.id, idx);
            entries.push(MortonEntry {
                morton_center: n.world_aabb.center_morton(sw, sh),
                node_index: idx as u32,
                z_order: n.z_order,
                aabb: n.world_aabb,
            });
        }
        entries.sort_unstable_by_key(|e| e.morton_center);
        Self {
            slide_w: sw,
            slide_h: sh,
            max_half_span_x: max_hx,
            max_half_span_y: max_hy,
            entries,
            id_map,
        }
    }

    pub fn query_indices(&self, viewport: &AabbEmu) -> (PhysicalAccessPath, f64, Vec<usize>) {
        let n = self.entries.len();
        if n == 0 {
            return (PhysicalAccessPath::SequentialZOrderScan, 0.0, Vec::new());
        }
        let slide_area = (self.slide_w as i128 * self.slide_h as i128).max(1) as f64;
        let padded = AabbEmu::new(
            viewport.min_x.saturating_sub(self.max_half_span_x),
            viewport.min_y.saturating_sub(self.max_half_span_y),
            viewport.max_x.saturating_add(self.max_half_span_x),
            viewport.max_y.saturating_add(self.max_half_span_y),
        );
        let sel = ((padded.area() as f64) / slide_area).clamp(0.0, 1.0);
        let cost_seq = n as f64;
        let cost_morton = (n as f64).log2().max(1.0) * 2.5 + (n as f64) * sel * 1.25;

        if n >= 24 && cost_morton < cost_seq {
            let (m_lo, m_hi) = padded.morton_range(self.slide_w, self.slide_h);
            let start_idx = self.entries.partition_point(|e| e.morton_center < m_lo);
            let end_idx = self.entries.partition_point(|e| e.morton_center <= m_hi);
            let mut hits: Vec<(u32, usize)> = Vec::new();
            for e in &self.entries[start_idx..end_idx] {
                if e.aabb.intersects(viewport) {
                    hits.push((e.z_order, e.node_index as usize));
                }
            }
            hits.sort_unstable_by_key(|h| h.0);
            (
                PhysicalAccessPath::MortonZCurveRangeScan,
                cost_morton,
                hits.into_iter().map(|h| h.1).collect(),
            )
        } else {
            let mut hits: Vec<(u32, usize)> = Vec::new();
            for e in &self.entries {
                if e.aabb.intersects(viewport) {
                    hits.push((e.z_order, e.node_index as usize));
                }
            }
            hits.sort_unstable_by_key(|h| h.0);
            (
                PhysicalAccessPath::SequentialZOrderScan,
                cost_seq,
                hits.into_iter().map(|h| h.1).collect(),
            )
        }
    }

    pub fn lookup_by_id(&self, shape_id: u32) -> Option<usize> {
        self.id_map.get(&shape_id).copied()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use pptx5_model::{
        Angle60k, BorderSet, CellFlags, ParagraphModel, RawTableCell, RawTableNode, RgbColor,
        RunStylePatch, TableFlags, TextAnchor, TextLevelStyle, TextRunModel, TextVerticalMode,
        Transform2D,
    };

    fn make_leaf(id: u32, x: i64, y: i64, cx: i64, cy: i64, preset: PresetId) -> RawSceneNode {
        let mut mask = PropMask::default();
        mask.set(
            PropMask::XFRM | PropMask::GEOM | PropMask::FILL | PropMask::STROKE | PropMask::TEXT,
        );
        RawSceneNode::leaf(RawShapeStyle {
            id,
            name: format!("Shape {}", id),
            prop_mask: mask,
            flags: ShapeFlags::default(),
            placeholder: None,
            xfrm: Some(Transform2D {
                x: Emu(x),
                y: Emu(y),
                cx: Emu(cx),
                cy: Emu(cy),
                rot: Angle60k(0),
                flip_h: false,
                flip_v: false,
            }),
            geom: Some(GeometrySource::Preset {
                preset,
                adjustments: Vec::new(),
            }),
            fill: Some(FillStyle::solid_opaque(RgbColor::BLACK)),
            stroke: None,
            shadow: None,
            extra_effects: ExtraShapeEffects::default(),
            style_font_color: None,
            style_font_family: None,
            body_props: Some(TextBodyProps::default()),
            lst_style: None,
            paragraphs: vec![ParagraphModel {
                level: 0,
                p_style: TextLevelStyle::default(),
                end_rpr: None,
                runs: vec![TextRunModel {
                    text: "EEE".to_string(),
                    is_line_break: false,
                    field_type: None,
                    style: RunStylePatch::default(),
                    math_ast: None,
                }],
            }],
        })
    }

    #[test]
    fn optimizer_prunes_disjoint_group_subtrees_and_deduplicates_geom_and_glyph_cse() {
        let offscreen_group = RawSceneNode::Group(RawGroupNode {
            id: 100,
            name: "Offscreen Group".to_string(),
            flags: ShapeFlags::default(),
            xfrm: Transform2D {
                x: Emu(8_000_000),
                y: Emu(5_000_000),
                cx: Emu(1_000_000),
                cy: Emu(1_000_000),
                rot: Angle60k(0),
                flip_h: false,
                flip_v: false,
            },
            ch_off: (Emu(0), Emu(0)),
            ch_ext: (Emu(1_000_000), Emu(1_000_000)),
            group_fill: None,
            children: vec![
                make_leaf(
                    101,
                    0,
                    0,
                    400_000,
                    400_000,
                    PresetId::from_name_or_rect("star5"),
                ),
                make_leaf(
                    102,
                    500_000,
                    500_000,
                    400_000,
                    400_000,
                    PresetId::from_name_or_rect("star5"),
                ),
            ],
        });

        let star = PresetId::from_name_or_rect("star5");
        let tree = vec![
            make_leaf(1, 100_000, 100_000, 500_000, 500_000, star),
            make_leaf(2, 700_000, 100_000, 500_000, 500_000, star),
            make_leaf(3, 1_300_000, 100_000, 500_000, 500_000, star),
            offscreen_group,
        ];

        let mut fonts = FontRegistry::new();
        let mut tctx = TextQueryContext {
            slide_number: 1,
            default_text_style: None,
            master_tx_styles: None,
            slide_rels: None,
            chart_models: None,
            table_styles: None,
            theme: None,
            color_map: None,
            theme_minor_font: "Calibri",
            theme_major_font: "Calibri Light",
            fonts: &mut fonts,
        };

        let query = SceneQuery::full_render().in_viewport(AabbEmu::new(0, 0, 3_000_000, 2_000_000));
        let out = execute_hierarchical_query_with_text(
            (Emu(9_144_000), Emu(6_858_000)),
            &tree,
            &[],
            &[],
            &query,
            Some(&mut tctx),
        );

        assert_eq!(out.nodes.len(), 3);
        assert_eq!(out.explain.groups_pruned_by_bbox, 1);
        assert_eq!(out.explain.leaves_skipped_in_pruned_groups, 2);
        assert_eq!(out.explain.geom_cse_compiles, 1);
        assert_eq!(out.explain.geom_cse_hits, 2);
        assert_eq!(out.explain.glyph_cse_compiles, 1);
        assert_eq!(out.explain.glyph_cse_hits, 8);
    }

    #[test]
    fn cost_based_morton_index_and_text_projection_pushdown() {
        let mut tree = Vec::new();
        for i in 0..100u32 {
            let gx = ((i % 10) as i64) * 900_000;
            let gy = ((i / 10) as i64) * 650_000;
            tree.push(make_leaf(i + 1, gx, gy, 200_000, 200_000, PresetId::RECT));
        }
        let full = execute_hierarchical_query(
            (Emu(9_144_000), Emu(6_858_000)),
            &tree,
            &[],
            &[],
            &SceneQuery::full_render().with_projection(Projection::BOUNDS_ONLY),
        );
        assert_eq!(full.explain.geom_skipped_by_projection, 100);
        assert_eq!(full.explain.text_skipped_by_projection, 100);

        let index = MortonSpatialIndex::build((Emu(9_144_000), Emu(6_858_000)), &full.nodes);
        let small_vp = AabbEmu::new(0, 0, 1_100_000, 800_000);
        let (path, _cost, hits) = index.query_indices(&small_vp);
        assert_eq!(path, PhysicalAccessPath::MortonZCurveRangeScan);
        assert_eq!(hits.len(), 4);
    }

    #[test]
    fn sub_table_prefix_sum_viewport_culling_and_zero_height_row_expansion() {
        let rows = 20usize;
        let cols = 10usize;
        let mut cells = Vec::with_capacity(rows * cols);
        for r in 0..rows {
            for c in 0..cols {
                cells.push(RawTableCell {
                    grid_span: 1,
                    row_span: 1,
                    flags: CellFlags::default(),
                    mar_l: Emu(91_440),
                    mar_r: Emu(91_440),
                    mar_t: Emu(100_000),
                    mar_b: Emu(100_000),
                    anchor: TextAnchor::Top,
                    vert: TextVerticalMode::Horz,
                    fill: None,
                    borders: BorderSet::default(),
                    body_props: Some(TextBodyProps::default()),
                    lst_style: None,
                    paragraphs: vec![ParagraphModel {
                        level: 0,
                        p_style: TextLevelStyle::default(),
                        end_rpr: None,
                        runs: vec![TextRunModel {
                            text: format!("R{}C{}", r, c),
                            is_line_break: false,
                            field_type: None,
                            style: RunStylePatch::default(),
                            math_ast: None,
                        }],
                    }],
                });
            }
        }
        let mut row_heights = vec![Emu(300_000); rows];
        row_heights[0] = Emu(0);
        let tbl_node = RawSceneNode::Table(RawTableNode {
            id: 50,
            name: "BigTable".to_string(),
            flags: ShapeFlags::default(),
            table_flags: TableFlags(TableFlags::FIRST_ROW | TableFlags::BAND_ROW),
            xfrm: Transform2D {
                x: Emu(0),
                y: Emu(0),
                cx: Emu(6_000_000),
                cy: Emu(6_000_000),
                rot: Angle60k(0),
                flip_h: false,
                flip_v: false,
            },
            style_id: Some("{5C22544A-7EE6-4342-B048-85BDC9FD1C3A}".to_string()),
            rows,
            cols,
            col_widths: vec![Emu(600_000); cols],
            row_heights,
            cells,
        });
        let tree = vec![tbl_node];
        let theme = ThemePalette::default();
        let cmap = BTreeMap::new();
        let mut fonts = FontRegistry::new();
        let mut tctx = TextQueryContext {
            slide_number: 1,
            default_text_style: None,
            master_tx_styles: None,
            slide_rels: None,
            chart_models: None,
            table_styles: None,
            theme: Some(&theme),
            color_map: Some(&cmap),
            theme_minor_font: "Calibri",
            theme_major_font: "Calibri Light",
            fonts: &mut fonts,
        };

        let tile_q = SceneQuery::full_render().in_viewport(AabbEmu::new(0, 0, 1_100_000, 550_000));
        let out = execute_hierarchical_query_with_text(
            (Emu(9_144_000), Emu(6_858_000)),
            &tree,
            &[],
            &[],
            &tile_q,
            Some(&mut tctx),
        );

        assert_eq!(out.nodes.len(), 1);
        let ct = out.nodes[0].table.as_ref().unwrap();
        assert!(ct.row_y_offsets[1] > 350_000);
        assert!(out.explain.table_cells_compiled <= 6);
        assert!(out.explain.table_cells_pruned_by_viewport >= 194);

        let bounds_only = execute_hierarchical_query(
            (Emu(9_144_000), Emu(6_858_000)),
            &tree,
            &[],
            &[],
            &SceneQuery::full_render().with_projection(Projection::BOUNDS_ONLY),
        );
        assert_eq!(bounds_only.explain.tables_skipped_by_projection, 1);
        assert!(bounds_only.nodes[0].table.is_none());
    }
}
