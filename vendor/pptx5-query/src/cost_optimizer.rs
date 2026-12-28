//! Trade-Off-Aware Cost-Based Scene Query Optimizer (`pptx5-query`):
//! - Explicit `CostModel` with tunable `OptimizationProfile` (`LowLatency`, `LowMemory`, `Balanced`, `InteractiveTile`)
//! - 3 Spatial Access Paths: Linear Z-Order Scan, 2D Uniform Spatial Grid, STR Bulk-Loaded Flat R-Tree, and Morton Z-Curve Range Index
//! - Shape Dependency DAG (`ShapeDependencyDag`) tracking group containment, placeholder inheritance, connector endpoints, and effect-halo overlap for minimal incremental invalidation
//! - Rich `CostExplainPlan` documenting chosen path, exact cost breakdown, memory footprint, and why each alternative plan was rejected

use crate::{PhysicalAccessPath, Projection, SceneQuery};
use pptx5_model::{morton_encode_2d, AabbEmu, Emu, RawSceneNode};
use std::collections::{HashMap, HashSet};
use std::fmt;

/// Optimization trade-off profile controlling CPU latency vs RAM footprint vs tile-invalidation weights.
#[non_exhaustive]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum OptimizationProfile {
    /// Minimize per-query CPU latency (favors R-Tree / Spatial Grid index builds even for moderate N).
    LowLatency,
    /// Minimize peak RAM overhead (favors linear scan / Morton range without secondary spatial allocations).
    LowMemory,
    /// Balanced latency vs memory trade-off (default).
    #[default]
    Balanced,
    /// Interactive 60+ FPS dirty-tile editor mode (heavily favors amortized grid/tile lookup & DAG pruning).
    InteractiveTile,
}

/// Explicit, inspectable cost model parameters (all costs normalized to relative microseconds).
#[derive(Debug, Clone, Copy)]
pub struct CostModel {
    pub profile: OptimizationProfile,
    /// Cost per candidate leaf scanned sequentially for AABB + flag filter.
    pub linear_leaf_scan_us: f64,
    /// Cost per spatial grid cell probe.
    pub grid_cell_probe_us: f64,
    /// Amortized cost per leaf to insert into the 2D uniform spatial grid.
    pub grid_build_per_leaf_us: f64,
    /// Cost per R-Tree internal bounding-box node test.
    pub rtree_node_visit_us: f64,
    /// Amortized cost per leaf to bulk-load the STR Flat R-Tree.
    pub rtree_build_per_leaf_us: f64,
    /// Cost per Morton Z-curve binary search / range probe.
    pub morton_probe_us: f64,
    /// Memory penalty weight (us equivalent per KiB of auxiliary index RAM).
    pub memory_penalty_per_kib: f64,
    /// Expected number of repeated viewport queries over which index build cost is amortized.
    pub amortization_queries: f64,
    /// Geometry compilation cost per surviving leaf.
    pub geom_compile_us: f64,
    /// Text shaping + glyph outline cost per surviving leaf with text.
    pub text_compile_us: f64,
    /// Table / Chart compilation cost per surviving complex frame.
    pub complex_frame_us: f64,
}

impl CostModel {
    pub fn for_profile(profile: OptimizationProfile) -> Self {
        match profile {
            OptimizationProfile::LowLatency => Self {
                profile,
                linear_leaf_scan_us: 0.45,
                grid_cell_probe_us: 0.18,
                grid_build_per_leaf_us: 0.35,
                rtree_node_visit_us: 0.25,
                rtree_build_per_leaf_us: 0.90,
                morton_probe_us: 0.30,
                memory_penalty_per_kib: 0.02,
                amortization_queries: 8.0,
                geom_compile_us: 12.0,
                text_compile_us: 28.0,
                complex_frame_us: 55.0,
            },
            OptimizationProfile::LowMemory => Self {
                profile,
                linear_leaf_scan_us: 0.45,
                grid_cell_probe_us: 0.20,
                grid_build_per_leaf_us: 0.60,
                rtree_node_visit_us: 0.30,
                rtree_build_per_leaf_us: 1.40,
                morton_probe_us: 0.32,
                memory_penalty_per_kib: 3.50,
                amortization_queries: 1.0,
                geom_compile_us: 12.0,
                text_compile_us: 28.0,
                complex_frame_us: 55.0,
            },
            OptimizationProfile::Balanced => Self {
                profile,
                linear_leaf_scan_us: 0.45,
                grid_cell_probe_us: 0.18,
                grid_build_per_leaf_us: 0.40,
                rtree_node_visit_us: 0.26,
                rtree_build_per_leaf_us: 1.00,
                morton_probe_us: 0.30,
                memory_penalty_per_kib: 0.35,
                amortization_queries: 4.0,
                geom_compile_us: 12.0,
                text_compile_us: 28.0,
                complex_frame_us: 55.0,
            },
            OptimizationProfile::InteractiveTile => Self {
                profile,
                linear_leaf_scan_us: 0.50,
                grid_cell_probe_us: 0.15,
                grid_build_per_leaf_us: 0.30,
                rtree_node_visit_us: 0.24,
                rtree_build_per_leaf_us: 0.85,
                morton_probe_us: 0.28,
                memory_penalty_per_kib: 0.05,
                amortization_queries: 30.0,
                geom_compile_us: 12.0,
                text_compile_us: 28.0,
                complex_frame_us: 55.0,
            },
        }
    }
}

impl Default for CostModel {
    fn default() -> Self {
        Self::for_profile(OptimizationProfile::Balanced)
    }
}

/// Candidate spatial access plan evaluated by the cost-based optimizer.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SpatialPlanKind {
    DirectIdHashSeek,
    SequentialLinearScan,
    HierarchicalGroupPushdown,
    UniformGridIndex,
    FlatRTreeBvh,
    MortonZCurveRange,
}

impl SpatialPlanKind {
    pub fn to_physical_access(self) -> PhysicalAccessPath {
        match self {
            Self::DirectIdHashSeek => PhysicalAccessPath::DirectIdSeek,
            Self::SequentialLinearScan => PhysicalAccessPath::SequentialZOrderScan,
            Self::HierarchicalGroupPushdown => PhysicalAccessPath::HierarchicalTreePushdown,
            Self::UniformGridIndex | Self::FlatRTreeBvh => {
                PhysicalAccessPath::HierarchicalTreePushdown
            }
            Self::MortonZCurveRange => PhysicalAccessPath::MortonZCurveRangeScan,
        }
    }
}

#[derive(Debug, Clone)]
pub struct CandidatePlanCost {
    pub plan: SpatialPlanKind,
    pub cpu_cost_us: f64,
    pub index_amortized_build_us: f64,
    pub memory_bytes: usize,
    pub memory_penalty_us: f64,
    pub total_cost_us: f64,
    pub rejection_reason: Option<String>,
}

/// Complete trade-off-aware explain output for `explain_plan()`.
#[derive(Debug, Clone)]
pub struct CostExplainPlan {
    pub profile: OptimizationProfile,
    pub chosen_plan: SpatialPlanKind,
    pub total_shapes: usize,
    pub group_count: usize,
    pub estimated_selectivity: f64,
    pub projection_cost_multiplier: f64,
    pub chosen_total_cost_us: f64,
    pub chosen_memory_bytes: usize,
    pub candidates: Vec<CandidatePlanCost>,
    pub dag_pruned_nodes: usize,
}

impl CostExplainPlan {
    pub fn format_detailed(&self) -> String {
        let mut s = format!(
            "CostBasedQueryPlan(profile={:?}, chosen={:?}, shapes={}, groups={}, selectivity={:.3}, proj_mult={:.2})\n  \
             -> ChosenCost: {:.2} us (aux_ram={} B, dag_pruned={})\n",
            self.profile,
            self.chosen_plan,
            self.total_shapes,
            self.group_count,
            self.estimated_selectivity,
            self.projection_cost_multiplier,
            self.chosen_total_cost_us,
            self.chosen_memory_bytes,
            self.dag_pruned_nodes
        );
        for c in &self.candidates {
            let status = match &c.rejection_reason {
                None => "SELECTED".to_string(),
                Some(r) => format!("REJECTED({})", r),
            };
            s.push_str(&format!(
                "  -> Candidate {:?}: total={:.2} us [cpu={:.2}, build={:.2}, mem_pen={:.2}, ram={} B] => {}\n",
                c.plan,
                c.total_cost_us,
                c.cpu_cost_us,
                c.index_amortized_build_us,
                c.memory_penalty_us,
                c.memory_bytes,
                status
            ));
        }
        s
    }
}

impl fmt::Display for CostExplainPlan {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.format_detailed())
    }
}

/// Leaf spatial descriptor indexed by `SpatialIndex`.
#[derive(Debug, Clone, Copy)]
pub struct SpatialLeafEntry {
    pub shape_id: u32,
    pub z_order: u32,
    pub aabb: AabbEmu,
    pub morton_code: u32,
}

/// 2D Uniform 8x8 Spatial Grid using 64-bit tile occupancy bitmasks (`u64`) for O(1) cell skipping.
#[derive(Debug, Clone)]
pub struct UniformSpatialGrid {
    pub slide_w: i64,
    pub slide_h: i64,
    pub occupied_mask: u64,
    cells: Vec<Vec<usize>>,
    entries: Vec<SpatialLeafEntry>,
}

impl UniformSpatialGrid {
    pub fn build(slide_size: (Emu, Emu), entries: Vec<SpatialLeafEntry>) -> Self {
        let sw = slide_size.0 .0.max(1);
        let sh = slide_size.1 .0.max(1);
        let mut cells = vec![Vec::new(); 64];
        let mut occupied_mask = 0u64;

        for (idx, e) in entries.iter().enumerate() {
            let (tx0, ty0, tx1, ty1) = aabb_to_tile_range(e.aabb, sw, sh);
            for ty in ty0..=ty1 {
                for tx in tx0..=tx1 {
                    let bit = (ty * 8 + tx) as usize;
                    occupied_mask |= 1u64 << bit;
                    cells[bit].push(idx);
                }
            }
        }

        Self {
            slide_w: sw,
            slide_h: sh,
            occupied_mask,
            cells,
            entries,
        }
    }

    /// Queries all entries intersecting `vp`, returning indices sorted in original `z_order`.
    pub fn query_viewport(&self, vp: AabbEmu) -> Vec<SpatialLeafEntry> {
        let (tx0, ty0, tx1, ty1) = aabb_to_tile_range(vp, self.slide_w, self.slide_h);
        let mut query_mask = 0u64;
        for ty in ty0..=ty1 {
            let row_bits = ((1u64 << (tx1 - tx0 + 1)) - 1) << tx0;
            query_mask |= row_bits << (ty * 8);
        }
        let mut active = query_mask & self.occupied_mask;
        let mut seen = vec![false; self.entries.len()];
        let mut hits = Vec::new();
        while active != 0 {
            let bit = active.trailing_zeros() as usize;
            for &idx in &self.cells[bit] {
                if !seen[idx] {
                    seen[idx] = true;
                    let e = self.entries[idx];
                    if e.aabb.intersects(&vp) {
                        hits.push(e);
                    }
                }
            }
            active &= active - 1;
        }
        hits.sort_unstable_by_key(|e| e.z_order);
        hits
    }

    pub fn memory_bytes(&self) -> usize {
        let cell_vec_bytes: usize = self
            .cells
            .iter()
            .map(|c| c.capacity() * std::mem::size_of::<usize>())
            .sum();
        cell_vec_bytes
            + self.cells.len() * std::mem::size_of::<Vec<usize>>()
            + self.entries.len() * std::mem::size_of::<SpatialLeafEntry>()
    }
}

#[inline]
fn aabb_to_tile_range(aabb: AabbEmu, sw: i64, sh: i64) -> (u32, u32, u32, u32) {
    let tx0 = ((aabb.min_x.max(0) * 8) / sw).clamp(0, 7) as u32;
    let ty0 = ((aabb.min_y.max(0) * 8) / sh).clamp(0, 7) as u32;
    let tx1 = ((aabb.max_x.max(0) * 8) / sw).clamp(0, 7) as u32;
    let ty1 = ((aabb.max_y.max(0) * 8) / sh).clamp(0, 7) as u32;
    (tx0.min(tx1), ty0.min(ty1), tx0.max(tx1), ty0.max(ty1))
}

/// STR (Sort-Tile-Recursive) Bulk-Loaded Flat R-Tree (BVH with branching factor 4).
#[derive(Debug, Clone)]
struct RTreeNode {
    aabb: AabbEmu,
    is_leaf: bool,
    start: usize,
    len: usize,
}

#[derive(Debug, Clone)]
pub struct FlatRTree {
    nodes: Vec<RTreeNode>,
    leaves: Vec<SpatialLeafEntry>,
}

impl FlatRTree {
    const LEAF_CAPACITY: usize = 4;

    pub fn bulk_load(mut leaves: Vec<SpatialLeafEntry>) -> Self {
        if leaves.is_empty() {
            return Self {
                nodes: Vec::new(),
                leaves,
            };
        }
        // Sort along 2D Morton curve for optimal spatial locality before STR partitioning
        leaves.sort_unstable_by_key(|e| e.morton_code);

        let mut nodes = Vec::with_capacity(leaves.len());
        let mut level_ranges: Vec<(usize, usize)> = Vec::new();

        // Build leaf nodes
        let mut i = 0usize;
        let leaf_node_start = 0usize;
        while i < leaves.len() {
            let end = (i + Self::LEAF_CAPACITY).min(leaves.len());
            let mut bbox = leaves[i].aabb;
            for item in &leaves[i + 1..end] {
                bbox = bbox.union(item.aabb);
            }
            nodes.push(RTreeNode {
                aabb: bbox,
                is_leaf: true,
                start: i,
                len: end - i,
            });
            i = end;
        }
        level_ranges.push((leaf_node_start, nodes.len()));

        // Build bottom-up internal levels until single root
        while let Some(&(l_start, l_end)) = level_ranges.last() {
            let count = l_end - l_start;
            if count <= 1 {
                break;
            }
            let next_start = nodes.len();
            let mut c = l_start;
            while c < l_end {
                let end = (c + Self::LEAF_CAPACITY).min(l_end);
                let mut bbox = nodes[c].aabb;
                for child in &nodes[c + 1..end] {
                    bbox = bbox.union(child.aabb);
                }
                nodes.push(RTreeNode {
                    aabb: bbox,
                    is_leaf: false,
                    start: c,
                    len: end - c,
                });
                c = end;
            }
            level_ranges.push((next_start, nodes.len()));
        }

        Self { nodes, leaves }
    }

    pub fn query_viewport(&self, vp: AabbEmu) -> (Vec<SpatialLeafEntry>, usize) {
        let mut hits = Vec::new();
        let mut nodes_visited = 0usize;
        if self.nodes.is_empty() {
            return (hits, 0);
        }
        let mut stack = Vec::with_capacity(32);
        stack.push(self.nodes.len() - 1);
        while let Some(ni) = stack.pop() {
            nodes_visited += 1;
            let node = &self.nodes[ni];
            if !node.aabb.intersects(&vp) {
                continue;
            }
            if node.is_leaf {
                for &leaf in &self.leaves[node.start..node.start + node.len] {
                    if leaf.aabb.intersects(&vp) {
                        hits.push(leaf);
                    }
                }
            } else {
                for ci in node.start..(node.start + node.len) {
                    stack.push(ci);
                }
            }
        }
        hits.sort_unstable_by_key(|e| e.z_order);
        (hits, nodes_visited)
    }

    pub fn memory_bytes(&self) -> usize {
        self.nodes.len() * std::mem::size_of::<RTreeNode>()
            + self.leaves.len() * std::mem::size_of::<SpatialLeafEntry>()
    }
}

/// Morton Z-Curve sorted range index (compact low-memory spatial acceleration).
#[derive(Debug, Clone)]
pub struct MortonRangeIndex {
    slide_w: i64,
    slide_h: i64,
    entries: Vec<SpatialLeafEntry>,
}

impl MortonRangeIndex {
    pub fn build(slide_size: (Emu, Emu), mut entries: Vec<SpatialLeafEntry>) -> Self {
        entries.sort_unstable_by_key(|e| e.morton_code);
        Self {
            slide_w: slide_size.0 .0.max(1),
            slide_h: slide_size.1 .0.max(1),
            entries,
        }
    }

    pub fn query_viewport(&self, vp: AabbEmu) -> Vec<SpatialLeafEntry> {
        // Compute Morton interval for viewport center/corners with margin
        let qx0 = ((vp.min_x.max(0) * 65_535) / self.slide_w).clamp(0, 65_535) as u16;
        let qy0 = ((vp.min_y.max(0) * 65_535) / self.slide_h).clamp(0, 65_535) as u16;
        let qx1 = ((vp.max_x.max(0) * 65_535) / self.slide_w).clamp(0, 65_535) as u16;
        let qy1 = ((vp.max_y.max(0) * 65_535) / self.slide_h).clamp(0, 65_535) as u16;
        let m_lo = morton_encode_2d(qx0.saturating_sub(2048), qy0.saturating_sub(2048));
        let m_hi = morton_encode_2d(qx1.saturating_add(2048), qy1.saturating_add(2048));

        let lo_idx = self.entries.partition_point(|e| e.morton_code < m_lo);
        let hi_idx = self.entries.partition_point(|e| e.morton_code <= m_hi);

        let mut hits = Vec::new();
        for &e in &self.entries[lo_idx..hi_idx] {
            if e.aabb.intersects(&vp) {
                hits.push(e);
            }
        }
        hits.sort_unstable_by_key(|e| e.z_order);
        hits
    }

    pub fn memory_bytes(&self) -> usize {
        self.entries.len() * std::mem::size_of::<SpatialLeafEntry>()
    }
}

/// Dependency edge kinds between slide scene nodes.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DependencyKind {
    GroupContainment,
    PlaceholderInherit,
    ConnectorAttachment,
    EffectHaloOverlap,
}

/// Directed acyclic dependency graph for minimal dirty invalidation and dead-branch pruning.
#[derive(Debug, Clone, Default)]
pub struct ShapeDependencyDag {
    /// parent_id -> Vec<(dependent_id, kind)>
    edges: HashMap<u32, Vec<(u32, DependencyKind)>>,
    /// node_id -> AABB
    bounds: HashMap<u32, AabbEmu>,
}

impl ShapeDependencyDag {
    pub fn build_from_entries(entries: &[SpatialLeafEntry], halo_emu: i64) -> Self {
        let mut dag = Self::default();
        for &e in entries {
            dag.bounds.insert(e.shape_id, e.aabb);
        }
        // Link shapes whose expanded effect halos intersect in Z-order (higher z depends on lower z compositing)
        let n = entries.len();
        if n <= 256 {
            for i in 0..n {
                let a = entries[i].aabb.expand(halo_emu);
                for j in (i + 1)..n {
                    if a.intersects(&entries[j].aabb) {
                        dag.add_edge(
                            entries[i].shape_id,
                            entries[j].shape_id,
                            DependencyKind::EffectHaloOverlap,
                        );
                    }
                }
            }
        }
        dag
    }

    pub fn add_edge(&mut self, upstream: u32, downstream: u32, kind: DependencyKind) {
        if upstream != downstream {
            self.edges
                .entry(upstream)
                .or_default()
                .push((downstream, kind));
        }
    }

    /// Computes minimal transitive closure of invalidated shapes when `mutated_ids` change.
    pub fn compute_invalidation_closure(&self, mutated_ids: &[u32]) -> HashSet<u32> {
        let mut dirty = HashSet::new();
        let mut queue = Vec::new();
        for &id in mutated_ids {
            if dirty.insert(id) {
                queue.push(id);
            }
        }
        while let Some(cur) = queue.pop() {
            if let Some(deps) = self.edges.get(&cur) {
                for &(dst, _) in deps {
                    if dirty.insert(dst) {
                        queue.push(dst);
                    }
                }
            }
        }
        dirty
    }

    /// Counts how many nodes in the slide are completely independent of `mutated_ids` (pruned!).
    pub fn pruned_independent_count(&self, mutated_ids: &[u32]) -> usize {
        let dirty = self.compute_invalidation_closure(mutated_ids);
        self.bounds.len().saturating_sub(dirty.len())
    }

    pub fn edge_count(&self) -> usize {
        self.edges.values().map(|v| v.len()).sum()
    }
}

/// Counts leaf shapes and group containers inside a raw scene tree.
fn collect_tree_stats(nodes: &[RawSceneNode]) -> (usize, usize) {
    let mut leaves = 0usize;
    let mut groups = 0usize;
    for n in nodes {
        match n {
            RawSceneNode::Leaf(_)
            | RawSceneNode::Table(_)
            | RawSceneNode::SmartArt(_)
            | RawSceneNode::Chart(_) => leaves += 1,
            RawSceneNode::Group(g) => {
                groups += 1;
                let (cl, cg) = collect_tree_stats(&g.children);
                leaves += cl;
                groups += cg;
            }
        }
    }
    (leaves, groups)
}

/// Trade-off-aware Cost-Based Query Optimizer choosing the lowest-cost physical access path
/// across all candidate plans given `CostModel`, `SceneQuery`, and slide statistics.
pub struct CostBasedQueryOptimizer {
    pub model: CostModel,
}

impl CostBasedQueryOptimizer {
    pub fn new(profile: OptimizationProfile) -> Self {
        Self {
            model: CostModel::for_profile(profile),
        }
    }

    pub fn with_model(model: CostModel) -> Self {
        Self { model }
    }

    /// Evaluates every candidate access path and returns a full `CostExplainPlan`.
    pub fn plan_query(
        &self,
        slide_size: (Emu, Emu),
        tree: &[RawSceneNode],
        query: &SceneQuery,
        dag_pruned_nodes: usize,
    ) -> CostExplainPlan {
        let (total_shapes, group_count) = collect_tree_stats(tree);
        let n = total_shapes.max(1) as f64;
        let slide_area =
            ((slide_size.0 .0.max(1) as f64) * (slide_size.1 .0.max(1) as f64)).max(1.0);

        let selectivity = if query.shape_id_filter.is_some() {
            (1.0 / n).clamp(0.001, 1.0)
        } else if let Some(ref vp) = query.viewport {
            let vp_area =
                ((vp.max_x - vp.min_x).max(0) as f64) * ((vp.max_y - vp.min_y).max(0) as f64);
            (vp_area / slide_area).clamp(0.01, 1.0)
        } else {
            1.0
        };

        let mut proj_mult = 0.08f64;
        if query.projection.has(Projection::GEOMETRY) {
            proj_mult += 0.25;
        }
        if query.projection.has(Projection::TEXT) {
            proj_mult += 0.45;
        }
        if query.projection.has(Projection::TABLES) || query.projection.has(Projection::CHARTS) {
            proj_mult += 0.22;
        }

        let surviving_work = n
            * selectivity
            * (self.model.geom_compile_us
                * if query.projection.has(Projection::GEOMETRY) {
                    1.0
                } else {
                    0.0
                }
                + self.model.text_compile_us
                    * if query.projection.has(Projection::TEXT) {
                        0.45
                    } else {
                        0.0
                    }
                + self.model.complex_frame_us
                    * if query.projection.has(Projection::TABLES)
                        || query.projection.has(Projection::CHARTS)
                    {
                        0.08
                    } else {
                        0.0
                    });

        let mut candidates = Vec::with_capacity(6);

        // 1. Direct ID Hash Seek (applicable ONLY when shape_id_filter is present)
        if query.shape_id_filter.is_some() {
            let mem = total_shapes * 16;
            let cpu = 0.60 + surviving_work;
            let build = (n * 0.12) / self.model.amortization_queries;
            let mem_pen = (mem as f64 / 1024.0) * self.model.memory_penalty_per_kib;
            candidates.push(CandidatePlanCost {
                plan: SpatialPlanKind::DirectIdHashSeek,
                cpu_cost_us: cpu,
                index_amortized_build_us: build,
                memory_bytes: mem,
                memory_penalty_us: mem_pen,
                total_cost_us: cpu + build + mem_pen,
                rejection_reason: None,
            });
        }

        // 2. Sequential Linear Scan (0 auxiliary RAM)
        {
            let cpu = n * self.model.linear_leaf_scan_us + surviving_work;
            candidates.push(CandidatePlanCost {
                plan: SpatialPlanKind::SequentialLinearScan,
                cpu_cost_us: cpu,
                index_amortized_build_us: 0.0,
                memory_bytes: 0,
                memory_penalty_us: 0.0,
                total_cost_us: cpu,
                rejection_reason: None,
            });
        }

        // 3. Hierarchical Group AABB Pushdown (beneficial when groups exist and viewport is selective)
        if group_count > 0 && query.viewport.is_some() {
            let pruned_frac = (1.0 - selectivity) * 0.65;
            let cpu = (group_count as f64) * 0.35
                + n * (1.0 - pruned_frac) * self.model.linear_leaf_scan_us
                + surviving_work;
            candidates.push(CandidatePlanCost {
                plan: SpatialPlanKind::HierarchicalGroupPushdown,
                cpu_cost_us: cpu,
                index_amortized_build_us: 0.0,
                memory_bytes: 0,
                memory_penalty_us: 0.0,
                total_cost_us: cpu,
                rejection_reason: None,
            });
        }

        // 4. 2D Uniform 8x8 Spatial Grid (bitmask-accelerated)
        if query.viewport.is_some() {
            let probed_cells = (selectivity * 64.0).ceil().clamp(1.0, 64.0);
            let cpu = probed_cells * self.model.grid_cell_probe_us
                + n * selectivity * 1.15 * self.model.linear_leaf_scan_us
                + surviving_work;
            let build = (n * self.model.grid_build_per_leaf_us) / self.model.amortization_queries;
            let mem = 64 * 24 + total_shapes * 48;
            let mem_pen = (mem as f64 / 1024.0) * self.model.memory_penalty_per_kib;
            candidates.push(CandidatePlanCost {
                plan: SpatialPlanKind::UniformGridIndex,
                cpu_cost_us: cpu,
                index_amortized_build_us: build,
                memory_bytes: mem,
                memory_penalty_us: mem_pen,
                total_cost_us: cpu + build + mem_pen,
                rejection_reason: None,
            });
        }

        // 5. Flat STR R-Tree BVH (O(log N + K), excels at high N & low selectivity)
        if query.viewport.is_some() {
            let tree_depth = (n.log2() / 2.0).max(1.0);
            let visited = (tree_depth * (1.0 + selectivity * 6.0)).min(n);
            let cpu = visited * self.model.rtree_node_visit_us
                + n * selectivity * 1.05 * self.model.linear_leaf_scan_us
                + surviving_work;
            let build = (n * self.model.rtree_build_per_leaf_us) / self.model.amortization_queries;
            let mem = total_shapes * 96;
            let mem_pen = (mem as f64 / 1024.0) * self.model.memory_penalty_per_kib;
            candidates.push(CandidatePlanCost {
                plan: SpatialPlanKind::FlatRTreeBvh,
                cpu_cost_us: cpu,
                index_amortized_build_us: build,
                memory_bytes: mem,
                memory_penalty_us: mem_pen,
                total_cost_us: cpu + build + mem_pen,
                rejection_reason: None,
            });
        }

        // 6. Morton Z-Curve Range Index (compact RAM, O(log N) binary search)
        if query.viewport.is_some() {
            let cpu = (n.log2().max(1.0) * self.model.morton_probe_us)
                + n * (selectivity * 1.35).min(1.0) * self.model.linear_leaf_scan_us
                + surviving_work;
            let build = (n * 0.50) / self.model.amortization_queries;
            let mem = total_shapes * 36;
            let mem_pen = (mem as f64 / 1024.0) * self.model.memory_penalty_per_kib;
            candidates.push(CandidatePlanCost {
                plan: SpatialPlanKind::MortonZCurveRange,
                cpu_cost_us: cpu,
                index_amortized_build_us: build,
                memory_bytes: mem,
                memory_penalty_us: mem_pen,
                total_cost_us: cpu + build + mem_pen,
                rejection_reason: None,
            });
        }

        // Pick lowest total cost plan
        let mut best_idx = 0usize;
        for i in 1..candidates.len() {
            if candidates[i].total_cost_us < candidates[best_idx].total_cost_us {
                best_idx = i;
            }
        }
        let best_cost = candidates[best_idx].total_cost_us;
        let chosen_plan = candidates[best_idx].plan;
        let chosen_mem = candidates[best_idx].memory_bytes;

        for (i, c) in candidates.iter_mut().enumerate() {
            if i != best_idx {
                let delta = c.total_cost_us - best_cost;
                let reason = if c.memory_penalty_us > delta * 0.5 && c.memory_penalty_us > 0.1 {
                    format!(
                        "+{:.2}us higher (RAM penalty {:.2}us for {}B)",
                        delta, c.memory_penalty_us, c.memory_bytes
                    )
                } else if c.index_amortized_build_us > delta * 0.5
                    && c.index_amortized_build_us > 0.1
                {
                    format!(
                        "+{:.2}us higher (build overhead {:.2}us)",
                        delta, c.index_amortized_build_us
                    )
                } else {
                    format!("+{:.2}us higher CPU cost than {:?}", delta, chosen_plan)
                };
                c.rejection_reason = Some(reason);
            }
        }

        CostExplainPlan {
            profile: self.model.profile,
            chosen_plan,
            total_shapes,
            group_count,
            estimated_selectivity: selectivity,
            projection_cost_multiplier: proj_mult,
            chosen_total_cost_us: best_cost,
            chosen_memory_bytes: chosen_mem,
            candidates,
            dag_pruned_nodes,
        }
    }
}
