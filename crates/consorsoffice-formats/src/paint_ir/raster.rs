//! Pure-Rust deterministic SVG and RGBA/PNG renderer for [`PageLayerTree`].
//!
//! Guarantees bit-for-bit identical output across Windows, Linux, and macOS (x86_64 and arm64):
//! - Zero host OS font probing: resolves text run families through
//!   [`FontResolutionMode::DeterministicBundledOnly`] by default.
//! - Fixed-point `0.01 pt` integer centi-point quantization (`-0.0` normalized to `0.00`) and
//!   pure integer (`i64`/`i128`) rasterization math to eliminate FMA / rounding drift across CPUs.
//! - PD-262 Fail-Closed validation before any allocation: [`validate_page_layer_tree`], bounded DPI
//!   (`1.0..=300.0`), bounded dimensions (`<= 4096x4096`), bounded pixel count (`<= 16_777_216`),
//!   and strict XML escaping on every SVG text node and attribute.

use std::fmt::Write as _;

use image::codecs::png::{CompressionType, FilterType, PngEncoder};
use image::{ExtendedColorType, ImageEncoder, Rgba, RgbaImage};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::font_layer::{resolve_font_deterministic, FontResolutionMode};
use crate::ConsorsOfficeError;

use super::{
    extract_layout_ledger, validate_bounds, ColorRgba, FillRectOp, ImageRefOp, LayoutLedger,
    PageLayerTree, PageNode, PaintIrLimits, PaintLayerKind, PaintOp, PathCommand, PathOp, RectPt,
    StrokeRectOp, TextRunOp,
};

/// Minimum allowed rasterization DPI (PD-262 Fail-Closed).
pub const MIN_RENDER_DPI: f64 = 1.0;
/// Maximum allowed rasterization DPI (PD-262 Fail-Closed).
pub const MAX_RENDER_DPI: f64 = 300.0;
/// Default deterministic screen DPI (`96.0`, 1:1 CSS pixel ratio).
pub const DEFAULT_RENDER_DPI: f64 = 96.0;
/// Maximum allowed rendered page width or height in pixels (PD-262 Fail-Closed).
pub const MAX_RENDER_DIM_PX: u32 = 4_096;
/// Maximum allowed rendered pixel count per page (`4096 * 4096`, PD-262 Fail-Closed).
pub const MAX_RENDER_PIXELS: u64 = 16_777_216;
/// Maximum allowed deterministic SVG output bytes for a single page (16 MiB, PD-262 Fail-Closed).
pub const MAX_SVG_PAGE_BYTES: usize = 16 * 1024 * 1024;
/// Maximum allowed cumulative deterministic SVG output bytes across a tree (64 MiB, PD-262).
pub const MAX_SVG_TOTAL_BYTES: usize = 64 * 1024 * 1024;
/// Maximum flattened segments allowed in a single rasterized path (PD-262 Fail-Closed).
pub const MAX_RASTER_SEGMENTS_PER_PATH: usize = 65_536;
/// Maximum cumulative flattened path segments allowed on a single page (PD-262 Fail-Closed).
pub const MAX_RASTER_SEGMENTS_PER_PAGE: usize = 262_144;
/// Maximum cumulative raster pixel/scanline work operations per page (PD-262 Fail-Closed).
pub const MAX_RASTER_PIXEL_OPS_PER_PAGE: u64 = 64_000_000;

const CENTI_PT_SCALE: f64 = 100.0;
const MAX_QUANT_COORD_ABS: f64 = 1_000_000_000.0;
const PX_DENOM_I128: i128 = 720_000; // 72 pt/in * 100 (centi-pt) * 100 (centi-dpi)
const SUBPX_SHIFT: i32 = 4; // 1/16 px fixed-point sub-pixel resolution for curves & polygons
const SUBPX_SCALE: i64 = 1 << SUBPX_SHIFT;
const MAX_LINE_STEPS: i32 = 16_384;
const BEZIER_SUBDIVISIONS: usize = 8;

const fn default_max_svg_page_bytes() -> usize {
    MAX_SVG_PAGE_BYTES
}

const fn default_max_svg_total_bytes() -> usize {
    MAX_SVG_TOTAL_BYTES
}

const fn default_max_raster_segments_per_page() -> usize {
    MAX_RASTER_SEGMENTS_PER_PAGE
}

const fn default_max_raster_pixel_ops_per_page() -> u64 {
    MAX_RASTER_PIXEL_OPS_PER_PAGE
}

/// Options controlling deterministic SVG and RGBA/PNG rendering of a [`PageLayerTree`].
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct DeterministicRenderOptions {
    /// Target rasterization DPI (`1.0..=300.0`, default `96.0`).
    pub dpi: f64,
    /// Maximum allowed output width or height in pixels (`1..=4096`, default `4096`).
    pub max_dim_px: u32,
    /// Maximum allowed total pixels per page (`1..=16_777_216`, default `16_777_216`).
    pub max_pixels: u64,
    /// Maximum allowed SVG output bytes for a single page (`1..=16 MiB`, default `16 MiB`).
    #[serde(default = "default_max_svg_page_bytes")]
    pub max_svg_page_bytes: usize,
    /// Maximum allowed cumulative SVG output bytes across all pages (`1..=64 MiB`, default `64 MiB`).
    #[serde(default = "default_max_svg_total_bytes")]
    pub max_svg_total_bytes: usize,
    /// Maximum cumulative flattened path segments per rasterized page (`1..=262_144`).
    #[serde(default = "default_max_raster_segments_per_page")]
    pub max_raster_segments_per_page: usize,
    /// Maximum cumulative raster pixel/scanline work operations per page (`1..=64_000_000`).
    #[serde(default = "default_max_raster_pixel_ops_per_page")]
    pub max_raster_pixel_ops_per_page: u64,
    /// Font policy applied to text runs (defaults to [`FontResolutionMode::DeterministicBundledOnly`]).
    pub font_mode: FontResolutionMode,
}

impl Default for DeterministicRenderOptions {
    fn default() -> Self {
        Self {
            dpi: DEFAULT_RENDER_DPI,
            max_dim_px: MAX_RENDER_DIM_PX,
            max_pixels: MAX_RENDER_PIXELS,
            max_svg_page_bytes: MAX_SVG_PAGE_BYTES,
            max_svg_total_bytes: MAX_SVG_TOTAL_BYTES,
            max_raster_segments_per_page: MAX_RASTER_SEGMENTS_PER_PAGE,
            max_raster_pixel_ops_per_page: MAX_RASTER_PIXEL_OPS_PER_PAGE,
            font_mode: FontResolutionMode::DeterministicBundledOnly,
        }
    }
}

#[derive(Debug, Clone, Copy)]
struct ValidatedRenderOptions {
    dpi_c: i64,
    max_dim_px: u32,
    max_pixels: u64,
    max_svg_page_bytes: usize,
    max_svg_total_bytes: usize,
    max_raster_segments_per_page: usize,
    max_raster_pixel_ops_per_page: u64,
    font_mode: FontResolutionMode,
}

/// Deterministic SVG output for a single page.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct RenderedPageSvg {
    pub page_index: u32,
    pub width_pt: f64,
    pub height_pt: f64,
    pub svg: String,
    pub svg_sha256: String,
}

/// Deterministic RGBA/PNG output for a single page.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct RenderedPagePng {
    pub page_index: u32,
    pub width_px: u32,
    pub height_px: u32,
    pub dpi: f64,
    pub png_bytes: Vec<u8>,
    pub pixel_sha256: String,
    pub png_sha256: String,
}

/// Complete deterministic SVG render result for a [`PageLayerTree`] paired with its [`LayoutLedger`].
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct RenderedTreeSvg {
    pub pages: Vec<RenderedPageSvg>,
    pub layout_ledger: LayoutLedger,
}

/// Complete deterministic PNG render result for a [`PageLayerTree`] paired with its [`LayoutLedger`].
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct RenderedTreePng {
    pub pages: Vec<RenderedPagePng>,
    pub layout_ledger: LayoutLedger,
}

/// Validates `tree` against PD-262 Fail-Closed [`PaintIrLimits::default`] before rendering.
pub fn validate_page_layer_tree(tree: &PageLayerTree) -> Result<(), ConsorsOfficeError> {
    validate_bounds(tree, &PaintIrLimits::default())
}

/// Renders every page of `tree` to deterministic, XML-escaped SVG with default bundled-only options.
pub fn render_page_layer_tree_svg(
    tree: &PageLayerTree,
) -> Result<RenderedTreeSvg, ConsorsOfficeError> {
    render_page_layer_tree_svg_with_options(tree, &DeterministicRenderOptions::default())
}

/// Renders every page of `tree` to deterministic, XML-escaped SVG using explicit `options`.
pub fn render_page_layer_tree_svg_with_options(
    tree: &PageLayerTree,
    options: &DeterministicRenderOptions,
) -> Result<RenderedTreeSvg, ConsorsOfficeError> {
    validate_page_layer_tree(tree)?;
    let validated = validate_render_options(options)?;
    let order = sorted_page_indices(tree);
    let mut pages = Vec::with_capacity(order.len());
    let mut cumulative_svg_bytes: usize = 0;
    for pos in order {
        let remaining = validated
            .max_svg_total_bytes
            .saturating_sub(cumulative_svg_bytes);
        if remaining == 0 {
            return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
                "누적 SVG 출력 크기가 보안 상한({} bytes)을 초과했습니다.",
                validated.max_svg_total_bytes
            )));
        }
        let page_cap = validated.max_svg_page_bytes.min(remaining);
        let rendered = render_page_node_svg(&tree.pages[pos], validated.font_mode, page_cap)?;
        cumulative_svg_bytes = cumulative_svg_bytes.saturating_add(rendered.svg.len());
        if cumulative_svg_bytes > validated.max_svg_total_bytes {
            return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
                "누적 SVG 출력 크기({cumulative_svg_bytes} bytes)가 보안 상한({} bytes)을 초과했습니다.",
                validated.max_svg_total_bytes
            )));
        }
        pages.push(rendered);
    }
    let layout_ledger = extract_layout_ledger(tree);
    Ok(RenderedTreeSvg {
        pages,
        layout_ledger,
    })
}

/// Renders a single sorted page (`sorted_page_pos`, 0-based) of `tree` to deterministic SVG.
pub fn render_single_page_svg(
    tree: &PageLayerTree,
    sorted_page_pos: usize,
    options: &DeterministicRenderOptions,
) -> Result<RenderedPageSvg, ConsorsOfficeError> {
    validate_page_layer_tree(tree)?;
    let validated = validate_render_options(options)?;
    let order = sorted_page_indices(tree);
    let &pos = order.get(sorted_page_pos).ok_or_else(|| {
        ConsorsOfficeError::InvalidArgument(format!(
            "유효하지 않은 페이지 인덱스({sorted_page_pos})입니다 (전체 {}쪽).",
            order.len()
        ))
    })?;
    let page_cap = validated
        .max_svg_page_bytes
        .min(validated.max_svg_total_bytes);
    render_page_node_svg(&tree.pages[pos], validated.font_mode, page_cap)
}

/// Renders every page of `tree` to deterministic pure-Rust software RGBA/PNG buffers, computing
/// pixel SHA-256 hashes and extracting [`LayoutLedger`].
pub fn render_page_layer_tree_png(
    tree: &PageLayerTree,
    options: &DeterministicRenderOptions,
) -> Result<RenderedTreePng, ConsorsOfficeError> {
    validate_page_layer_tree(tree)?;
    let validated = validate_render_options(options)?;
    let order = sorted_page_indices(tree);
    let mut pages = Vec::with_capacity(order.len());
    for pos in order {
        pages.push(render_page_node_png(&tree.pages[pos], validated)?);
    }
    let layout_ledger = extract_layout_ledger(tree);
    Ok(RenderedTreePng {
        pages,
        layout_ledger,
    })
}

/// Renders a single sorted page (`sorted_page_pos`, 0-based) of `tree` to deterministic PNG.
pub fn render_single_page_png(
    tree: &PageLayerTree,
    sorted_page_pos: usize,
    options: &DeterministicRenderOptions,
) -> Result<RenderedPagePng, ConsorsOfficeError> {
    validate_page_layer_tree(tree)?;
    let validated = validate_render_options(options)?;
    let order = sorted_page_indices(tree);
    let &pos = order.get(sorted_page_pos).ok_or_else(|| {
        ConsorsOfficeError::InvalidArgument(format!(
            "유효하지 않은 페이지 인덱스({sorted_page_pos})입니다 (전체 {}쪽).",
            order.len()
        ))
    })?;
    render_page_node_png(&tree.pages[pos], validated)
}

fn sorted_page_indices(tree: &PageLayerTree) -> Vec<usize> {
    let mut order: Vec<usize> = (0..tree.pages.len()).collect();
    order.sort_by_key(|&idx| (tree.pages[idx].page_index, idx));
    order
}

fn validate_render_options(
    options: &DeterministicRenderOptions,
) -> Result<ValidatedRenderOptions, ConsorsOfficeError> {
    if !options.dpi.is_finite() || options.dpi < MIN_RENDER_DPI || options.dpi > MAX_RENDER_DPI {
        return Err(ConsorsOfficeError::InvalidArgument(format!(
            "렌더링 DPI({})가 허용 범위({MIN_RENDER_DPI}..={MAX_RENDER_DPI})를 벗어났습니다.",
            options.dpi
        )));
    }
    if options.max_dim_px == 0 || options.max_dim_px > MAX_RENDER_DIM_PX {
        return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
            "최대 출력 해상도({} px)가 보안 상한({MAX_RENDER_DIM_PX} px)을 벗어났습니다.",
            options.max_dim_px
        )));
    }
    if options.max_pixels == 0 || options.max_pixels > MAX_RENDER_PIXELS {
        return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
            "최대 출력 픽셀 수({})가 보안 상한({MAX_RENDER_PIXELS})을 벗어났습니다.",
            options.max_pixels
        )));
    }
    if options.max_svg_page_bytes == 0 || options.max_svg_page_bytes > MAX_SVG_PAGE_BYTES {
        return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
            "페이지당 최대 SVG 크기({} bytes)가 보안 상한({MAX_SVG_PAGE_BYTES} bytes)을 벗어났습니다.",
            options.max_svg_page_bytes
        )));
    }
    if options.max_svg_total_bytes == 0 || options.max_svg_total_bytes > MAX_SVG_TOTAL_BYTES {
        return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
            "누적 최대 SVG 크기({} bytes)가 보안 상한({MAX_SVG_TOTAL_BYTES} bytes)을 벗어났습니다.",
            options.max_svg_total_bytes
        )));
    }
    if options.max_raster_segments_per_page == 0
        || options.max_raster_segments_per_page > MAX_RASTER_SEGMENTS_PER_PAGE
    {
        return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
            "페이지당 최대 래스터 세그먼트 수({})가 보안 상한({MAX_RASTER_SEGMENTS_PER_PAGE})을 벗어났습니다.",
            options.max_raster_segments_per_page
        )));
    }
    if options.max_raster_pixel_ops_per_page == 0
        || options.max_raster_pixel_ops_per_page > MAX_RASTER_PIXEL_OPS_PER_PAGE
    {
        return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
            "페이지당 최대 래스터 픽셀 연산 수({})가 보안 상한({MAX_RASTER_PIXEL_OPS_PER_PAGE})을 벗어났습니다.",
            options.max_raster_pixel_ops_per_page
        )));
    }
    let dpi_c = (options.dpi * CENTI_PT_SCALE).round() as i64;
    Ok(ValidatedRenderOptions {
        dpi_c: dpi_c.max(100),
        max_dim_px: options.max_dim_px,
        max_pixels: options.max_pixels,
        max_svg_page_bytes: options.max_svg_page_bytes,
        max_svg_total_bytes: options.max_svg_total_bytes,
        max_raster_segments_per_page: options.max_raster_segments_per_page,
        max_raster_pixel_ops_per_page: options.max_raster_pixel_ops_per_page,
        font_mode: options.font_mode,
    })
}

#[inline]
fn quantize_pt_i64(value: f64, field: &str) -> Result<i64, ConsorsOfficeError> {
    if !value.is_finite() || value.abs() > MAX_QUANT_COORD_ABS {
        return Err(ConsorsOfficeError::InvalidArgument(format!(
            "{field}({value})가 유한 양자화 범위를 벗어났습니다."
        )));
    }
    let rounded = (value * CENTI_PT_SCALE).round();
    if rounded == 0.0 {
        Ok(0)
    } else {
        Ok(rounded as i64)
    }
}

#[inline]
fn quantize_non_neg_pt_i64(value: f64, field: &str) -> Result<i64, ConsorsOfficeError> {
    if !value.is_finite() || !(0.0..=MAX_QUANT_COORD_ABS).contains(&value) {
        return Err(ConsorsOfficeError::InvalidArgument(format!(
            "{field}({value})는 0 이상의 유한 값이어야 합니다."
        )));
    }
    let rounded = (value * CENTI_PT_SCALE).round();
    if rounded <= 0.0 {
        Ok(0)
    } else {
        Ok(rounded as i64)
    }
}

#[inline]
fn quantize_opacity_permille(opacity: f32, field: &str) -> Result<u16, ConsorsOfficeError> {
    if !opacity.is_finite() || !(0.0..=1.0).contains(&opacity) {
        return Err(ConsorsOfficeError::InvalidArgument(format!(
            "{field}({opacity})가 0.0..=1.0 범위를 벗어났습니다."
        )));
    }
    let scaled = (f64::from(opacity) * 1000.0).round();
    Ok((scaled.clamp(0.0, 1000.0)) as u16)
}

#[inline]
fn write_centi_pt(out: &mut String, centi: i64) {
    if centi < 0 {
        out.push('-');
    }
    let abs = centi.unsigned_abs();
    let whole = abs / 100;
    let frac = abs % 100;
    let _ = write!(out, "{whole}.{frac:02}");
}

#[inline]
fn write_permille_opacity(out: &mut String, permille: u16) {
    let clamped = permille.min(1000);
    let whole = clamped / 1000;
    let frac = clamped % 1000;
    let _ = write!(out, "{whole}.{frac:03}");
}

#[inline]
fn write_alpha_u8(out: &mut String, alpha: u8) {
    let permille = (u32::from(alpha) * 1000 + 127) / 255;
    write_permille_opacity(out, permille as u16);
}

#[inline]
fn write_hex_rgb(out: &mut String, color: ColorRgba) {
    let _ = write!(out, "#{:02x}{:02x}{:02x}", color.r, color.g, color.b);
}

#[inline]
fn check_svg_budget(
    current_bytes: usize,
    extra_bytes: usize,
    max_bytes: usize,
) -> Result<(), ConsorsOfficeError> {
    let next = current_bytes.saturating_add(extra_bytes);
    if next > max_bytes {
        return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
            "SVG 출력 크기({next} bytes)가 보안 상한({max_bytes} bytes)을 초과했습니다."
        )));
    }
    Ok(())
}

/// Escapes untrusted text or attribute data for safe XML 1.0 serialization while enforcing a
/// Fail-Closed PD-262 byte budget, stripping illegal control characters (`< 0x20` other than
/// `\t`, `\n`, `\r`) so generated SVG stays well-formed without unbounded growth.
fn push_xml_escaped_bounded(
    out: &mut String,
    raw: &str,
    reserved_bytes: usize,
    max_bytes: usize,
) -> Result<(), ConsorsOfficeError> {
    for ch in raw.chars() {
        let escaped_len = match ch {
            '&' => 5,
            '<' | '>' => 4,
            '"' | '\'' => 6,
            '\t' | '\n' | '\r' => 1,
            c if c.is_control() => 0,
            other => other.len_utf8(),
        };
        if escaped_len == 0 {
            continue;
        }
        check_svg_budget(
            out.len().saturating_add(reserved_bytes),
            escaped_len,
            max_bytes,
        )?;
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&apos;"),
            '\t' | '\n' | '\r' => out.push(ch),
            other => out.push(other),
        }
    }
    Ok(())
}

fn sha256_hex(bytes: &[u8]) -> String {
    let digest = Sha256::digest(bytes);
    let mut out = String::with_capacity(64);
    for byte in digest {
        let _ = write!(out, "{byte:02x}");
    }
    out
}

fn layer_kind_attr(kind: PaintLayerKind) -> &'static str {
    match kind {
        PaintLayerKind::Background => "background",
        PaintLayerKind::Body => "body",
        PaintLayerKind::Table => "table",
        PaintLayerKind::Float => "float",
        PaintLayerKind::HeaderFooter => "header_footer",
        PaintLayerKind::Overlay => "overlay",
    }
}

fn effective_font_family(run: &TextRunOp, font_mode: FontResolutionMode) -> (String, f32) {
    match font_mode {
        FontResolutionMode::DeterministicBundledOnly => {
            let resolved = resolve_font_deterministic(&run.font_family);
            let scale = if (run.width_scale - 1.0).abs() > 1e-4 {
                run.width_scale
            } else {
                resolved.width_scale
            };
            (resolved.resolved, scale)
        }
        FontResolutionMode::StandardThreeTier => (run.font_family.clone(), run.width_scale),
    }
}

// ---------------------------------------------------------------------------
// Deterministic SVG emitter
// ---------------------------------------------------------------------------

fn render_page_node_svg(
    page: &PageNode,
    font_mode: FontResolutionMode,
    max_svg_bytes: usize,
) -> Result<RenderedPageSvg, ConsorsOfficeError> {
    const SVG_FOOTER: &str = "</svg>\n";
    const DEFS_WRAPPER_LEN: usize = "  <defs>\n  </defs>\n".len();

    let w_c = quantize_non_neg_pt_i64(page.width_pt, "page.width_pt")?;
    let h_c = quantize_non_neg_pt_i64(page.height_pt, "page.height_pt")?;
    if w_c == 0 || h_c == 0 {
        return Err(ConsorsOfficeError::InvalidArgument(
            "페이지 폭과 높이는 양수여야 합니다.".to_string(),
        ));
    }

    let mut header = String::with_capacity(160);
    header.push_str("<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"");
    write_centi_pt(&mut header, w_c);
    header.push_str("pt\" height=\"");
    write_centi_pt(&mut header, h_c);
    header.push_str("pt\" viewBox=\"0.00 0.00 ");
    write_centi_pt(&mut header, w_c);
    header.push(' ');
    write_centi_pt(&mut header, h_c);
    let _ = writeln!(header, "\" data-page-index=\"{}\">", page.page_index);

    let wrapper_overhead = header.len().saturating_add(SVG_FOOTER.len());
    check_svg_budget(wrapper_overhead, 0, max_svg_bytes)?;

    let mut defs = String::new();
    let mut body = String::new();
    let mut clip_seq: usize = 0;

    for layer in &page.layers {
        let defs_overhead = if defs.is_empty() { 0 } else { DEFS_WRAPPER_LEN };
        check_svg_budget(
            wrapper_overhead
                .saturating_add(defs.len())
                .saturating_add(defs_overhead)
                .saturating_add(body.len()),
            48,
            max_svg_bytes,
        )?;
        let _ = writeln!(body, "  <g data-layer=\"{}\">", layer_kind_attr(layer.kind));
        for op in &layer.ops {
            let reserved =
                wrapper_overhead.saturating_add(if defs.is_empty() { 0 } else { DEFS_WRAPPER_LEN });
            emit_op_svg(
                op,
                &mut body,
                &mut defs,
                &mut clip_seq,
                font_mode,
                reserved,
                max_svg_bytes,
            )?;
        }
        let defs_overhead = if defs.is_empty() { 0 } else { DEFS_WRAPPER_LEN };
        check_svg_budget(
            wrapper_overhead
                .saturating_add(defs.len())
                .saturating_add(defs_overhead)
                .saturating_add(body.len()),
            7,
            max_svg_bytes,
        )?;
        body.push_str("  </g>\n");
    }

    let defs_block_len = if defs.is_empty() {
        0
    } else {
        DEFS_WRAPPER_LEN.saturating_add(defs.len())
    };
    let final_len = wrapper_overhead
        .saturating_add(defs_block_len)
        .saturating_add(body.len());
    check_svg_budget(final_len, 0, max_svg_bytes)?;

    let mut svg = String::with_capacity(final_len);
    svg.push_str(&header);
    if !defs.is_empty() {
        svg.push_str("  <defs>\n");
        svg.push_str(&defs);
        svg.push_str("  </defs>\n");
    }
    svg.push_str(&body);
    svg.push_str(SVG_FOOTER);

    let svg_sha256 = sha256_hex(svg.as_bytes());
    Ok(RenderedPageSvg {
        page_index: page.page_index,
        width_pt: w_c as f64 / CENTI_PT_SCALE,
        height_pt: h_c as f64 / CENTI_PT_SCALE,
        svg,
        svg_sha256,
    })
}

fn emit_op_svg(
    op: &PaintOp,
    body: &mut String,
    defs: &mut String,
    clip_seq: &mut usize,
    font_mode: FontResolutionMode,
    wrapper_reserved: usize,
    max_svg_bytes: usize,
) -> Result<(), ConsorsOfficeError> {
    let reserved = wrapper_reserved.saturating_add(defs.len());
    match op {
        PaintOp::FillRect(fill) => emit_fill_rect_svg(fill, body, reserved, max_svg_bytes),
        PaintOp::StrokeRect(stroke) => emit_stroke_rect_svg(stroke, body, reserved, max_svg_bytes),
        PaintOp::Path(path) => emit_path_svg(path, body, reserved, max_svg_bytes),
        PaintOp::TextRun(run) => emit_text_run_svg(run, body, font_mode, reserved, max_svg_bytes),
        PaintOp::ImageRef(img) => emit_image_ref_svg(img, body, reserved, max_svg_bytes),
        PaintOp::ClipPush(clip) => {
            const DEFS_WRAPPER_LEN: usize = "  <defs>\n  </defs>\n".len();
            let extra_defs_wrapper = if defs.is_empty() { DEFS_WRAPPER_LEN } else { 0 };
            check_svg_budget(
                body.len()
                    .saturating_add(reserved)
                    .saturating_add(extra_defs_wrapper),
                192,
                max_svg_bytes,
            )?;
            *clip_seq += 1;
            let clip_id = format!("clip-{}", *clip_seq);
            let x = quantize_pt_i64(clip.bbox_pt.x, "clip.x")?;
            let y = quantize_pt_i64(clip.bbox_pt.y, "clip.y")?;
            let w = quantize_non_neg_pt_i64(clip.bbox_pt.width, "clip.width")?;
            let h = quantize_non_neg_pt_i64(clip.bbox_pt.height, "clip.height")?;
            let _ = write!(defs, "    <clipPath id=\"{clip_id}\"><rect x=\"");
            write_centi_pt(defs, x);
            defs.push_str("\" y=\"");
            write_centi_pt(defs, y);
            defs.push_str("\" width=\"");
            write_centi_pt(defs, w);
            defs.push_str("\" height=\"");
            write_centi_pt(defs, h);
            defs.push_str("\"/></clipPath>\n");
            let _ = writeln!(body, "    <g clip-path=\"url(#{clip_id})\">");
            check_svg_budget(
                body.len()
                    .saturating_add(wrapper_reserved)
                    .saturating_add(defs.len())
                    .saturating_add(extra_defs_wrapper),
                0,
                max_svg_bytes,
            )
        }
        PaintOp::ClipPop | PaintOp::GroupPop => {
            check_svg_budget(body.len().saturating_add(reserved), 9, max_svg_bytes)?;
            body.push_str("    </g>\n");
            Ok(())
        }
        PaintOp::GroupPush(group) => {
            let op_pm = quantize_opacity_permille(group.opacity, "group.opacity")?;
            check_svg_budget(body.len().saturating_add(reserved), 64, max_svg_bytes)?;
            body.push_str("    <g data-node-id=\"");
            push_xml_escaped_bounded(body, &group.anchor.source_node_id, reserved, max_svg_bytes)?;
            body.push('"');
            if let Some(ref label) = group.label {
                check_svg_budget(body.len().saturating_add(reserved), 16, max_svg_bytes)?;
                body.push_str(" data-label=\"");
                push_xml_escaped_bounded(body, label, reserved, max_svg_bytes)?;
                body.push('"');
            }
            if op_pm < 1000 {
                check_svg_budget(body.len().saturating_add(reserved), 20, max_svg_bytes)?;
                body.push_str(" opacity=\"");
                write_permille_opacity(body, op_pm);
                body.push('"');
            }
            check_svg_budget(body.len().saturating_add(reserved), 2, max_svg_bytes)?;
            body.push_str(">\n");
            Ok(())
        }
    }
}

fn emit_fill_rect_svg(
    fill: &FillRectOp,
    body: &mut String,
    reserved: usize,
    max_svg_bytes: usize,
) -> Result<(), ConsorsOfficeError> {
    let x = quantize_pt_i64(fill.bbox_pt.x, "fill_rect.x")?;
    let y = quantize_pt_i64(fill.bbox_pt.y, "fill_rect.y")?;
    let w = quantize_non_neg_pt_i64(fill.bbox_pt.width, "fill_rect.width")?;
    let h = quantize_non_neg_pt_i64(fill.bbox_pt.height, "fill_rect.height")?;
    let rx = quantize_non_neg_pt_i64(fill.corner_radius_pt, "fill_rect.corner_radius_pt")?;
    check_svg_budget(body.len().saturating_add(reserved), 32, max_svg_bytes)?;
    body.push_str("    <rect data-node-id=\"");
    push_xml_escaped_bounded(body, &fill.anchor.source_node_id, reserved, max_svg_bytes)?;
    check_svg_budget(body.len().saturating_add(reserved), 200, max_svg_bytes)?;
    body.push_str("\" x=\"");
    write_centi_pt(body, x);
    body.push_str("\" y=\"");
    write_centi_pt(body, y);
    body.push_str("\" width=\"");
    write_centi_pt(body, w);
    body.push_str("\" height=\"");
    write_centi_pt(body, h);
    if rx > 0 {
        body.push_str("\" rx=\"");
        write_centi_pt(body, rx);
        body.push_str("\" ry=\"");
        write_centi_pt(body, rx);
    }
    body.push_str("\" fill=\"");
    write_hex_rgb(body, fill.color);
    if fill.color.a < 255 {
        body.push_str("\" fill-opacity=\"");
        write_alpha_u8(body, fill.color.a);
    }
    body.push_str("\"/>\n");
    check_svg_budget(body.len().saturating_add(reserved), 0, max_svg_bytes)
}

fn emit_stroke_rect_svg(
    stroke: &StrokeRectOp,
    body: &mut String,
    reserved: usize,
    max_svg_bytes: usize,
) -> Result<(), ConsorsOfficeError> {
    let x = quantize_pt_i64(stroke.bbox_pt.x, "stroke_rect.x")?;
    let y = quantize_pt_i64(stroke.bbox_pt.y, "stroke_rect.y")?;
    let w = quantize_non_neg_pt_i64(stroke.bbox_pt.width, "stroke_rect.width")?;
    let h = quantize_non_neg_pt_i64(stroke.bbox_pt.height, "stroke_rect.height")?;
    let sw = quantize_non_neg_pt_i64(stroke.stroke_width_pt, "stroke_rect.stroke_width_pt")?;
    check_svg_budget(body.len().saturating_add(reserved), 32, max_svg_bytes)?;
    body.push_str("    <rect data-node-id=\"");
    push_xml_escaped_bounded(body, &stroke.anchor.source_node_id, reserved, max_svg_bytes)?;
    check_svg_budget(body.len().saturating_add(reserved), 224, max_svg_bytes)?;
    body.push_str("\" x=\"");
    write_centi_pt(body, x);
    body.push_str("\" y=\"");
    write_centi_pt(body, y);
    body.push_str("\" width=\"");
    write_centi_pt(body, w);
    body.push_str("\" height=\"");
    write_centi_pt(body, h);
    body.push_str("\" fill=\"none\" stroke=\"");
    write_hex_rgb(body, stroke.color);
    body.push_str("\" stroke-width=\"");
    write_centi_pt(body, sw.max(1));
    if stroke.color.a < 255 {
        body.push_str("\" stroke-opacity=\"");
        write_alpha_u8(body, stroke.color.a);
    }
    body.push_str("\"/>\n");
    check_svg_budget(body.len().saturating_add(reserved), 0, max_svg_bytes)
}

fn emit_path_svg(
    path: &PathOp,
    body: &mut String,
    reserved: usize,
    max_svg_bytes: usize,
) -> Result<(), ConsorsOfficeError> {
    if path.commands.is_empty() {
        return Ok(());
    }
    check_svg_budget(body.len().saturating_add(reserved), 40, max_svg_bytes)?;
    body.push_str("    <path data-node-id=\"");
    push_xml_escaped_bounded(body, &path.anchor.source_node_id, reserved, max_svg_bytes)?;
    check_svg_budget(body.len().saturating_add(reserved), 8, max_svg_bytes)?;
    body.push_str("\" d=\"");

    for (idx, cmd) in path.commands.iter().enumerate() {
        let cmd_max_bytes = match *cmd {
            PathCommand::MoveTo { .. } | PathCommand::LineTo { .. } => 36,
            PathCommand::QuadTo { .. } => 68,
            PathCommand::CubicTo { .. } => 100,
            PathCommand::Close => 4,
        };
        check_svg_budget(
            body.len().saturating_add(reserved),
            cmd_max_bytes,
            max_svg_bytes,
        )?;
        if idx > 0 {
            body.push(' ');
        }
        match *cmd {
            PathCommand::MoveTo { to } => {
                body.push('M');
                write_centi_pt(body, quantize_pt_i64(to.x, "path.move_to.x")?);
                body.push(' ');
                write_centi_pt(body, quantize_pt_i64(to.y, "path.move_to.y")?);
            }
            PathCommand::LineTo { to } => {
                body.push('L');
                write_centi_pt(body, quantize_pt_i64(to.x, "path.line_to.x")?);
                body.push(' ');
                write_centi_pt(body, quantize_pt_i64(to.y, "path.line_to.y")?);
            }
            PathCommand::QuadTo { ctrl, to } => {
                body.push('Q');
                write_centi_pt(body, quantize_pt_i64(ctrl.x, "path.quad_to.ctrl.x")?);
                body.push(' ');
                write_centi_pt(body, quantize_pt_i64(ctrl.y, "path.quad_to.ctrl.y")?);
                body.push(' ');
                write_centi_pt(body, quantize_pt_i64(to.x, "path.quad_to.to.x")?);
                body.push(' ');
                write_centi_pt(body, quantize_pt_i64(to.y, "path.quad_to.to.y")?);
            }
            PathCommand::CubicTo { ctrl1, ctrl2, to } => {
                body.push('C');
                write_centi_pt(body, quantize_pt_i64(ctrl1.x, "path.cubic_to.ctrl1.x")?);
                body.push(' ');
                write_centi_pt(body, quantize_pt_i64(ctrl1.y, "path.cubic_to.ctrl1.y")?);
                body.push(' ');
                write_centi_pt(body, quantize_pt_i64(ctrl2.x, "path.cubic_to.ctrl2.x")?);
                body.push(' ');
                write_centi_pt(body, quantize_pt_i64(ctrl2.y, "path.cubic_to.ctrl2.y")?);
                body.push(' ');
                write_centi_pt(body, quantize_pt_i64(to.x, "path.cubic_to.to.x")?);
                body.push(' ');
                write_centi_pt(body, quantize_pt_i64(to.y, "path.cubic_to.to.y")?);
            }
            PathCommand::Close => body.push('Z'),
        }
    }

    check_svg_budget(body.len().saturating_add(reserved), 160, max_svg_bytes)?;
    if let Some(fill) = path.fill {
        body.push_str("\" fill=\"");
        write_hex_rgb(body, fill);
        if fill.a < 255 {
            body.push_str("\" fill-opacity=\"");
            write_alpha_u8(body, fill.a);
        }
    } else {
        body.push_str("\" fill=\"none");
    }
    if let Some(stroke) = path.stroke {
        let sw = quantize_non_neg_pt_i64(stroke.width_pt, "path.stroke.width_pt")?;
        body.push_str("\" stroke=\"");
        write_hex_rgb(body, stroke.color);
        body.push_str("\" stroke-width=\"");
        write_centi_pt(body, sw.max(1));
        if stroke.color.a < 255 {
            body.push_str("\" stroke-opacity=\"");
            write_alpha_u8(body, stroke.color.a);
        }
    }
    body.push_str("\"/>\n");
    check_svg_budget(body.len().saturating_add(reserved), 0, max_svg_bytes)
}

fn emit_text_run_svg(
    run: &TextRunOp,
    body: &mut String,
    font_mode: FontResolutionMode,
    reserved: usize,
    max_svg_bytes: usize,
) -> Result<(), ConsorsOfficeError> {
    let x = quantize_pt_i64(run.bbox_pt.x, "text_run.x")?;
    let baseline = quantize_pt_i64(run.baseline_y_pt, "text_run.baseline_y_pt")?;
    let font_size = quantize_non_neg_pt_i64(run.font_size_pt, "text_run.font_size_pt")?;
    let (family, width_scale) = effective_font_family(run, font_mode);
    let scale_c = quantize_non_neg_pt_i64(f64::from(width_scale), "text_run.width_scale")?;

    check_svg_budget(body.len().saturating_add(reserved), 32, max_svg_bytes)?;
    body.push_str("    <text data-node-id=\"");
    push_xml_escaped_bounded(body, &run.anchor.source_node_id, reserved, max_svg_bytes)?;
    check_svg_budget(body.len().saturating_add(reserved), 80, max_svg_bytes)?;
    body.push_str("\" x=\"");
    write_centi_pt(body, x);
    body.push_str("\" y=\"");
    write_centi_pt(body, baseline);
    body.push_str("\" font-family=\"");
    push_xml_escaped_bounded(body, &family, reserved, max_svg_bytes)?;
    check_svg_budget(body.len().saturating_add(reserved), 160, max_svg_bytes)?;
    body.push_str("\" font-size=\"");
    write_centi_pt(body, font_size.max(100));
    let _ = write!(body, "\" font-weight=\"{}\"", run.weight.clamp(100, 900));
    if run.italic {
        body.push_str(" font-style=\"italic\"");
    }
    if scale_c != 100 {
        body.push_str(" data-width-scale=\"");
        write_centi_pt(body, scale_c);
        body.push('"');
    }
    body.push_str(" fill=\"");
    write_hex_rgb(body, run.color);
    if run.color.a < 255 {
        body.push_str("\" fill-opacity=\"");
        write_alpha_u8(body, run.color.a);
    }
    body.push_str("\" xml:space=\"preserve\">");
    push_xml_escaped_bounded(body, &run.text, reserved, max_svg_bytes)?;
    check_svg_budget(body.len().saturating_add(reserved), 8, max_svg_bytes)?;
    body.push_str("</text>\n");
    Ok(())
}

fn emit_image_ref_svg(
    img: &ImageRefOp,
    body: &mut String,
    reserved: usize,
    max_svg_bytes: usize,
) -> Result<(), ConsorsOfficeError> {
    let x = quantize_pt_i64(img.bbox_pt.x, "image_ref.x")?;
    let y = quantize_pt_i64(img.bbox_pt.y, "image_ref.y")?;
    let w = quantize_non_neg_pt_i64(img.bbox_pt.width, "image_ref.width")?;
    let h = quantize_non_neg_pt_i64(img.bbox_pt.height, "image_ref.height")?;
    let op_pm = quantize_opacity_permille(img.opacity, "image_ref.opacity")?;
    check_svg_budget(body.len().saturating_add(reserved), 32, max_svg_bytes)?;
    body.push_str("    <rect data-node-id=\"");
    push_xml_escaped_bounded(body, &img.anchor.source_node_id, reserved, max_svg_bytes)?;
    check_svg_budget(body.len().saturating_add(reserved), 24, max_svg_bytes)?;
    body.push_str("\" data-resource-id=\"");
    push_xml_escaped_bounded(body, &img.resource_id, reserved, max_svg_bytes)?;
    check_svg_budget(body.len().saturating_add(reserved), 200, max_svg_bytes)?;
    body.push_str("\" x=\"");
    write_centi_pt(body, x);
    body.push_str("\" y=\"");
    write_centi_pt(body, y);
    body.push_str("\" width=\"");
    write_centi_pt(body, w);
    body.push_str("\" height=\"");
    write_centi_pt(body, h);
    body.push_str("\" fill=\"#e2e8f0\" stroke=\"#94a3b8\" stroke-width=\"0.75\"");
    if op_pm < 1000 {
        body.push_str(" opacity=\"");
        write_permille_opacity(body, op_pm);
        body.push('"');
    }
    body.push_str("/>\n");
    check_svg_budget(body.len().saturating_add(reserved), 0, max_svg_bytes)
}

// ---------------------------------------------------------------------------
// Deterministic pure-Rust integer software RGBA rasterizer + PNG encoder
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy)]
struct ClipRectPx {
    x0: i32,
    y0: i32,
    x1: i32,
    y1: i32,
}

impl ClipRectPx {
    fn full(w: u32, h: u32) -> Self {
        Self {
            x0: 0,
            y0: 0,
            x1: w as i32,
            y1: h as i32,
        }
    }

    fn intersect(self, other: Self) -> Self {
        let x0 = self.x0.max(other.x0);
        let y0 = self.y0.max(other.y0);
        let x1 = self.x1.min(other.x1).max(x0);
        let y1 = self.y1.min(other.y1).max(y0);
        Self { x0, y0, x1, y1 }
    }

    fn is_empty(self) -> bool {
        self.x0 >= self.x1 || self.y0 >= self.y1
    }
}

#[inline]
fn pt_c_to_px_round(pt_c: i64, dpi_c: i64) -> i32 {
    let num = i128::from(pt_c) * i128::from(dpi_c);
    let rounded = if num >= 0 {
        (num + PX_DENOM_I128 / 2) / PX_DENOM_I128
    } else {
        (num - PX_DENOM_I128 / 2) / PX_DENOM_I128
    };
    rounded.clamp(i128::from(i32::MIN / 4), i128::from(i32::MAX / 4)) as i32
}

#[inline]
fn pt_c_to_px_floor(pt_c: i64, dpi_c: i64) -> i32 {
    let num = i128::from(pt_c) * i128::from(dpi_c);
    let floored = num.div_euclid(PX_DENOM_I128);
    floored.clamp(i128::from(i32::MIN / 4), i128::from(i32::MAX / 4)) as i32
}

#[inline]
fn pt_c_to_px_ceil(pt_c: i64, dpi_c: i64) -> i32 {
    let num = i128::from(pt_c) * i128::from(dpi_c);
    let ceiled = -((-num).div_euclid(PX_DENOM_I128));
    ceiled.clamp(i128::from(i32::MIN / 4), i128::from(i32::MAX / 4)) as i32
}

#[inline]
fn pt_c_to_subpx(pt_c: i64, dpi_c: i64) -> i64 {
    let num = i128::from(pt_c) * i128::from(dpi_c) * i128::from(SUBPX_SCALE);
    let rounded = if num >= 0 {
        (num + PX_DENOM_I128 / 2) / PX_DENOM_I128
    } else {
        (num - PX_DENOM_I128 / 2) / PX_DENOM_I128
    };
    rounded.clamp(i128::from(i32::MIN), i128::from(i32::MAX)) as i64
}

fn rect_to_px_bounds(rect: RectPt, dpi_c: i64) -> Result<(i32, i32, i32, i32), ConsorsOfficeError> {
    let x_c = quantize_pt_i64(rect.x, "rect.x")?;
    let y_c = quantize_pt_i64(rect.y, "rect.y")?;
    let w_c = quantize_non_neg_pt_i64(rect.width, "rect.width")?;
    let h_c = quantize_non_neg_pt_i64(rect.height, "rect.height")?;
    let x0 = pt_c_to_px_floor(x_c, dpi_c);
    let y0 = pt_c_to_px_floor(y_c, dpi_c);
    let x1 = pt_c_to_px_ceil(x_c.saturating_add(w_c), dpi_c);
    let y1 = pt_c_to_px_ceil(y_c.saturating_add(h_c), dpi_c);
    Ok((x0, y0, x1, y1))
}

#[expect(
    clippy::too_many_arguments,
    reason = "exact integer Liang-Barsky clipping operates on segment endpoints and inclusive clip bounds"
)]
fn clip_segment_to_rect(
    x0: i32,
    y0: i32,
    x1: i32,
    y1: i32,
    min_x: i32,
    min_y: i32,
    max_x: i32,
    max_y: i32,
) -> Option<(i32, i32, i32, i32)> {
    if min_x > max_x || min_y > max_y {
        return None;
    }
    let dx = i128::from(x1) - i128::from(x0);
    let dy = i128::from(y1) - i128::from(y0);
    let mut n0: i128 = 0;
    let mut d0: i128 = 1;
    let mut n1: i128 = 1;
    let mut d1: i128 = 1;

    let planes = [
        (-dx, i128::from(x0) - i128::from(min_x)),
        (dx, i128::from(max_x) - i128::from(x0)),
        (-dy, i128::from(y0) - i128::from(min_y)),
        (dy, i128::from(max_y) - i128::from(y0)),
    ];
    for (p, q) in planes {
        if p == 0 {
            if q < 0 {
                return None;
            }
        } else if p < 0 {
            let rn = -q;
            let rd = -p;
            if rn * d1 > n1 * rd {
                return None;
            }
            if rn * d0 > n0 * rd {
                n0 = rn;
                d0 = rd;
            }
        } else {
            let rn = q;
            let rd = p;
            if rn * d0 < n0 * rd {
                return None;
            }
            if rn * d1 < n1 * rd {
                n1 = rn;
                d1 = rd;
            }
        }
    }

    let cx0 = (i128::from(x0) + (dx * n0) / d0).clamp(i128::from(min_x), i128::from(max_x)) as i32;
    let cy0 = (i128::from(y0) + (dy * n0) / d0).clamp(i128::from(min_y), i128::from(max_y)) as i32;
    let cx1 = (i128::from(x0) + (dx * n1) / d1).clamp(i128::from(min_x), i128::from(max_x)) as i32;
    let cy1 = (i128::from(y0) + (dy * n1) / d1).clamp(i128::from(min_y), i128::from(max_y)) as i32;
    Some((cx0, cy0, cx1, cy1))
}

struct RasterCanvas {
    img: RgbaImage,
    dpi_c: i64,
    clip_stack: Vec<ClipRectPx>,
    opacity_stack: Vec<u16>,
    segments_used: usize,
    max_segments: usize,
    pixel_ops_used: u64,
    max_pixel_ops: u64,
}

impl RasterCanvas {
    fn new(
        width_px: u32,
        height_px: u32,
        dpi_c: i64,
        max_segments: usize,
        max_pixel_ops: u64,
    ) -> Self {
        Self {
            img: RgbaImage::from_pixel(width_px, height_px, Rgba([255, 255, 255, 255])),
            dpi_c,
            clip_stack: vec![ClipRectPx::full(width_px, height_px)],
            opacity_stack: vec![1000],
            segments_used: 0,
            max_segments,
            pixel_ops_used: 0,
            max_pixel_ops,
        }
    }

    #[inline]
    fn charge_pixel_ops(&mut self, ops: u64) -> Result<(), ConsorsOfficeError> {
        let next = self.pixel_ops_used.saturating_add(ops);
        if next > self.max_pixel_ops {
            return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
                "래스터 픽셀 연산 수({next})가 페이지 보안 상한({})을 초과했습니다.",
                self.max_pixel_ops
            )));
        }
        self.pixel_ops_used = next;
        Ok(())
    }

    #[inline]
    fn charge_segments(&mut self, count: usize) -> Result<(), ConsorsOfficeError> {
        let next = self.segments_used.saturating_add(count);
        if next > self.max_segments {
            return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
                "래스터 경로 세그먼트 수({next})가 페이지 보안 상한({})을 초과했습니다.",
                self.max_segments
            )));
        }
        self.segments_used = next;
        Ok(())
    }

    #[inline]
    fn active_clip(&self) -> ClipRectPx {
        self.clip_stack
            .last()
            .copied()
            .unwrap_or_else(|| ClipRectPx::full(self.img.width(), self.img.height()))
    }

    #[inline]
    fn active_opacity(&self) -> u16 {
        self.opacity_stack.last().copied().unwrap_or(1000)
    }

    #[inline]
    fn blend_pixel(&mut self, x: i32, y: i32, color: ColorRgba, extra_opacity_pm: u16) {
        let clip = self.active_clip();
        if x < clip.x0 || x >= clip.x1 || y < clip.y0 || y >= clip.y1 {
            return;
        }
        let group_pm = u32::from(self.active_opacity());
        let combined_pm = (group_pm * u32::from(extra_opacity_pm) + 500) / 1000;
        let a = (u32::from(color.a) * combined_pm + 500) / 1000;
        if a == 0 {
            return;
        }
        let ux = x as u32;
        let uy = y as u32;
        if a >= 255 {
            self.img
                .put_pixel(ux, uy, Rgba([color.r, color.g, color.b, 255]));
            return;
        }
        let dst = self.img.get_pixel(ux, uy).0;
        let inv = 255 - a;
        let out_r = (u32::from(color.r) * a + u32::from(dst[0]) * inv + 127) / 255;
        let out_g = (u32::from(color.g) * a + u32::from(dst[1]) * inv + 127) / 255;
        let out_b = (u32::from(color.b) * a + u32::from(dst[2]) * inv + 127) / 255;
        let out_a = (a + (u32::from(dst[3]) * inv + 127) / 255).min(255);
        self.img.put_pixel(
            ux,
            uy,
            Rgba([out_r as u8, out_g as u8, out_b as u8, out_a as u8]),
        );
    }

    #[expect(
        clippy::too_many_arguments,
        reason = "integer rounded-rectangle fill takes explicit pixel bounds, corner radius, color, and opacity"
    )]
    fn fill_rect_px(
        &mut self,
        x0: i32,
        y0: i32,
        x1: i32,
        y1: i32,
        radius_px: i32,
        color: ColorRgba,
        extra_opacity_pm: u16,
    ) -> Result<(), ConsorsOfficeError> {
        let clip = self.active_clip();
        if clip.is_empty() || x0 >= x1 || y0 >= y1 {
            return Ok(());
        }
        let rx0 = x0.max(clip.x0);
        let ry0 = y0.max(clip.y0);
        let rx1 = x1.min(clip.x1);
        let ry1 = y1.min(clip.y1);
        if rx0 >= rx1 || ry0 >= ry1 {
            return Ok(());
        }
        let visible_ops =
            u64::from((rx1 - rx0) as u32).saturating_mul(u64::from((ry1 - ry0) as u32));
        self.charge_pixel_ops(visible_ops)?;

        let w = x1 - x0;
        let h = y1 - y0;
        let r = radius_px.max(0).min(w / 2).min(h / 2);
        if r <= 0 {
            for py in ry0..ry1 {
                for px in rx0..rx1 {
                    self.blend_pixel(px, py, color, extra_opacity_pm);
                }
            }
            return Ok(());
        }
        let r_sq = i64::from(r) * i64::from(r);
        let left_cx = x0 + r;
        let right_cx = x1 - r - 1;
        let top_cy = y0 + r;
        let bot_cy = y1 - r - 1;
        for py in ry0..ry1 {
            let dy = if py < top_cy {
                i64::from(top_cy - py)
            } else if py > bot_cy {
                i64::from(py - bot_cy)
            } else {
                0
            };
            for px in rx0..rx1 {
                let dx = if px < left_cx {
                    i64::from(left_cx - px)
                } else if px > right_cx {
                    i64::from(px - right_cx)
                } else {
                    0
                };
                if dx == 0 || dy == 0 || dx * dx + dy * dy <= r_sq {
                    self.blend_pixel(px, py, color, extra_opacity_pm);
                }
            }
        }
        Ok(())
    }

    fn stroke_rect_px(
        &mut self,
        x0: i32,
        y0: i32,
        x1: i32,
        y1: i32,
        stroke_px: i32,
        color: ColorRgba,
    ) -> Result<(), ConsorsOfficeError> {
        if x0 >= x1 || y0 >= y1 {
            return Ok(());
        }
        let sw = stroke_px.clamp(1, 64);
        let top_end = (y0 + sw).min(y1);
        let bot_start = (y1 - sw).max(top_end);
        // Top and bottom horizontal edges.
        self.fill_rect_px(x0, y0, x1, top_end, 0, color, 1000)?;
        if bot_start < y1 {
            self.fill_rect_px(x0, bot_start, x1, y1, 0, color, 1000)?;
        }
        // Left and right vertical edges (non-overlapping middle band).
        if top_end < bot_start {
            let left_end = (x0 + sw).min(x1);
            let right_start = (x1 - sw).max(left_end);
            self.fill_rect_px(x0, top_end, left_end, bot_start, 0, color, 1000)?;
            if right_start < x1 {
                self.fill_rect_px(right_start, top_end, x1, bot_start, 0, color, 1000)?;
            }
        }
        Ok(())
    }

    fn stroke_line_subpx(
        &mut self,
        x0_s: i64,
        y0_s: i64,
        x1_s: i64,
        y1_s: i64,
        stroke_px: i32,
        color: ColorRgba,
    ) -> Result<(), ConsorsOfficeError> {
        let clip = self.active_clip();
        if clip.is_empty() {
            return Ok(());
        }
        let radius = ((stroke_px.clamp(1, 64) - 1) / 2).clamp(0, 32);
        let x0 = (x0_s >> SUBPX_SHIFT) as i32;
        let y0 = (y0_s >> SUBPX_SHIFT) as i32;
        let x1 = (x1_s >> SUBPX_SHIFT) as i32;
        let y1 = (y1_s >> SUBPX_SHIFT) as i32;

        let min_x = clip.x0.saturating_sub(radius);
        let min_y = clip.y0.saturating_sub(radius);
        let max_x = clip.x1.saturating_sub(1).saturating_add(radius);
        let max_y = clip.y1.saturating_sub(1).saturating_add(radius);
        let Some((cx0, cy0, cx1, cy1)) =
            clip_segment_to_rect(x0, y0, x1, y1, min_x, min_y, max_x, max_y)
        else {
            return Ok(());
        };

        // Fast exact axis-aligned stroke avoids redundant brush overdraw.
        if cx0 == cx1 || cy0 == cy1 {
            return self.fill_rect_px(
                cx0.min(cx1).saturating_sub(radius),
                cy0.min(cy1).saturating_sub(radius),
                cx0.max(cx1).saturating_add(radius).saturating_add(1),
                cy0.max(cy1).saturating_add(radius).saturating_add(1),
                0,
                color,
                1000,
            );
        }

        let dx = i64::from(cx1) - i64::from(cx0);
        let dy = i64::from(cy1) - i64::from(cy0);
        let steps = dx.abs().max(dy.abs()).clamp(1, i64::from(MAX_LINE_STEPS)) as i32;
        for step in 0..=steps {
            let px =
                cx0 + ((dx * i64::from(step) + i64::from(steps) / 2) / i64::from(steps)) as i32;
            let py =
                cy0 + ((dy * i64::from(step) + i64::from(steps) / 2) / i64::from(steps)) as i32;
            let bx0 = px.saturating_sub(radius).max(clip.x0);
            let by0 = py.saturating_sub(radius).max(clip.y0);
            let bx1 = px.saturating_add(radius).saturating_add(1).min(clip.x1);
            let by1 = py.saturating_add(radius).saturating_add(1).min(clip.y1);
            if bx0 >= bx1 || by0 >= by1 {
                continue;
            }
            let area = u64::from((bx1 - bx0) as u32).saturating_mul(u64::from((by1 - by0) as u32));
            self.charge_pixel_ops(area)?;
            for oy in by0..by1 {
                for ox in bx0..bx1 {
                    self.blend_pixel(ox, oy, color, 1000);
                }
            }
        }
        Ok(())
    }

    fn fill_polygon_edges(
        &mut self,
        edges: &[(i64, i64, i64, i64)],
        color: ColorRgba,
    ) -> Result<(), ConsorsOfficeError> {
        if edges.is_empty() {
            return Ok(());
        }
        let clip = self.active_clip();
        if clip.is_empty() {
            return Ok(());
        }
        let mut min_y = i64::MAX;
        let mut max_y = i64::MIN;
        for &(_, y0, _, y1) in edges {
            min_y = min_y.min(y0).min(y1);
            max_y = max_y.max(y0).max(y1);
        }
        let y_start = ((min_y >> SUBPX_SHIFT) as i32).max(clip.y0);
        let y_end = (((max_y + SUBPX_SCALE - 1) >> SUBPX_SHIFT) as i32).min(clip.y1);
        if y_start >= y_end {
            return Ok(());
        }

        let scanline_work = u64::from((y_end - y_start) as u32).saturating_mul(edges.len() as u64);
        self.charge_pixel_ops(scanline_work)?;

        let mut intersections: Vec<i32> = Vec::with_capacity(16);
        for py in y_start..y_end {
            intersections.clear();
            let scan_y = (i64::from(py) << SUBPX_SHIFT) + (SUBPX_SCALE / 2);
            for &(x0, y0, x1, y1) in edges {
                if (y0 <= scan_y && y1 > scan_y) || (y1 <= scan_y && y0 > scan_y) {
                    let dy = y1 - y0;
                    let num = i128::from(scan_y - y0) * i128::from(x1 - x0);
                    let ix_s = x0 + (num / i128::from(dy)) as i64;
                    intersections.push((ix_s >> SUBPX_SHIFT) as i32);
                }
            }
            intersections.sort_unstable();
            for pair in intersections.chunks_exact(2) {
                let sx0 = pair[0].max(clip.x0);
                let sx1 = pair[1].min(clip.x1);
                if sx0 >= sx1 {
                    continue;
                }
                self.charge_pixel_ops(u64::from((sx1 - sx0) as u32))?;
                for px in sx0..sx1 {
                    self.blend_pixel(px, py, color, 1000);
                }
            }
        }
        Ok(())
    }

    fn draw_path(&mut self, path: &PathOp) -> Result<(), ConsorsOfficeError> {
        let remaining_page_segments = self.max_segments.saturating_sub(self.segments_used);
        let mut edges: Vec<(i64, i64, i64, i64)> = Vec::new();
        let mut cur: Option<(i64, i64)> = None;
        let mut subpath_start: Option<(i64, i64)> = None;

        for cmd in &path.commands {
            match *cmd {
                PathCommand::MoveTo { to } => {
                    let pt = (
                        pt_c_to_subpx(quantize_pt_i64(to.x, "path.x")?, self.dpi_c),
                        pt_c_to_subpx(quantize_pt_i64(to.y, "path.y")?, self.dpi_c),
                    );
                    cur = Some(pt);
                    subpath_start = Some(pt);
                }
                PathCommand::LineTo { to } => {
                    let next = (
                        pt_c_to_subpx(quantize_pt_i64(to.x, "path.x")?, self.dpi_c),
                        pt_c_to_subpx(quantize_pt_i64(to.y, "path.y")?, self.dpi_c),
                    );
                    if let Some(prev) = cur {
                        push_path_edge(
                            &mut edges,
                            (prev.0, prev.1, next.0, next.1),
                            remaining_page_segments,
                        )?;
                    } else {
                        subpath_start = Some(next);
                    }
                    cur = Some(next);
                }
                PathCommand::QuadTo { ctrl, to } => {
                    let c = (
                        pt_c_to_subpx(quantize_pt_i64(ctrl.x, "path.ctrl.x")?, self.dpi_c),
                        pt_c_to_subpx(quantize_pt_i64(ctrl.y, "path.ctrl.y")?, self.dpi_c),
                    );
                    let end = (
                        pt_c_to_subpx(quantize_pt_i64(to.x, "path.to.x")?, self.dpi_c),
                        pt_c_to_subpx(quantize_pt_i64(to.y, "path.to.y")?, self.dpi_c),
                    );
                    if let Some(start) = cur {
                        flatten_quad_fixed(start, c, end, &mut edges, remaining_page_segments)?;
                    } else {
                        subpath_start = Some(end);
                    }
                    cur = Some(end);
                }
                PathCommand::CubicTo { ctrl1, ctrl2, to } => {
                    let c1 = (
                        pt_c_to_subpx(quantize_pt_i64(ctrl1.x, "path.ctrl1.x")?, self.dpi_c),
                        pt_c_to_subpx(quantize_pt_i64(ctrl1.y, "path.ctrl1.y")?, self.dpi_c),
                    );
                    let c2 = (
                        pt_c_to_subpx(quantize_pt_i64(ctrl2.x, "path.ctrl2.x")?, self.dpi_c),
                        pt_c_to_subpx(quantize_pt_i64(ctrl2.y, "path.ctrl2.y")?, self.dpi_c),
                    );
                    let end = (
                        pt_c_to_subpx(quantize_pt_i64(to.x, "path.to.x")?, self.dpi_c),
                        pt_c_to_subpx(quantize_pt_i64(to.y, "path.to.y")?, self.dpi_c),
                    );
                    if let Some(start) = cur {
                        flatten_cubic_fixed(
                            start,
                            c1,
                            c2,
                            end,
                            &mut edges,
                            remaining_page_segments,
                        )?;
                    } else {
                        subpath_start = Some(end);
                    }
                    cur = Some(end);
                }
                PathCommand::Close => {
                    if let (Some(prev), Some(start)) = (cur, subpath_start) {
                        if prev != start {
                            push_path_edge(
                                &mut edges,
                                (prev.0, prev.1, start.0, start.1),
                                remaining_page_segments,
                            )?;
                        }
                        cur = Some(start);
                    }
                }
            }
        }

        self.charge_segments(edges.len())?;

        if let Some(fill) = path.fill {
            self.fill_polygon_edges(&edges, fill)?;
        }
        if let Some(stroke) = path.stroke {
            let sw_c = quantize_non_neg_pt_i64(stroke.width_pt, "path.stroke.width_pt")?;
            let sw_px = pt_c_to_px_round(sw_c, self.dpi_c).max(1);
            for &(x0, y0, x1, y1) in &edges {
                self.stroke_line_subpx(x0, y0, x1, y1, sw_px, stroke.color)?;
            }
        }
        Ok(())
    }

    fn draw_text_run(
        &mut self,
        run: &TextRunOp,
        font_mode: FontResolutionMode,
    ) -> Result<(), ConsorsOfficeError> {
        if run.text.is_empty() {
            return Ok(());
        }
        let clip = self.active_clip();
        if clip.is_empty() {
            return Ok(());
        }
        let (_family, width_scale) = effective_font_family(run, font_mode);
        let scale_pm = ((f64::from(width_scale) * 1000.0)
            .round()
            .clamp(250.0, 4000.0)) as i64;
        let x_c = quantize_pt_i64(run.bbox_pt.x, "text.x")?;
        let w_c = quantize_non_neg_pt_i64(run.bbox_pt.width, "text.width")?;
        let base_c = quantize_pt_i64(run.baseline_y_pt, "text.baseline_y_pt")?;
        let fs_c = quantize_non_neg_pt_i64(run.font_size_pt, "text.font_size_pt")?;

        let start_x = pt_c_to_px_round(x_c, self.dpi_c);
        let raw_max_x = pt_c_to_px_ceil(x_c.saturating_add(w_c), self.dpi_c).max(start_x + 4);
        let baseline_y = pt_c_to_px_round(base_c, self.dpi_c);
        let fs_px = pt_c_to_px_round(fs_c, self.dpi_c).clamp(5, 256);
        let glyph_h = ((fs_px * 72) / 100).max(5);
        let glyph_top = baseline_y.saturating_sub(glyph_h);
        let bold_extra = i32::from(run.weight >= 600);
        let max_shear = if run.italic { (glyph_h - 1) / 4 } else { 0 };

        // Early vertical and horizontal culling against the active clip rectangle.
        if glyph_top >= clip.y1 || glyph_top.saturating_add(glyph_h) <= clip.y0 {
            return Ok(());
        }
        let max_x = raw_max_x.min(clip.x1);
        if start_x >= max_x
            || raw_max_x
                .saturating_add(max_shear)
                .saturating_add(bold_extra)
                <= clip.x0
        {
            return Ok(());
        }

        let mut cursor_x = start_x;
        for (idx, ch) in run.text.chars().enumerate() {
            let adv_px = if let Some(&raw_adv) = run.glyph_advances_pt.get(idx) {
                let adv_c = quantize_non_neg_pt_i64(raw_adv, "text.glyph_advance")?;
                pt_c_to_px_round(adv_c, self.dpi_c).max(1)
            } else {
                let base_adv = if ch.is_ascii() {
                    ((i64::from(fs_px) * 560) / 1000).max(3)
                } else {
                    ((i64::from(fs_px) * 960) / 1000).max(5)
                };
                ((base_adv * scale_pm + 500) / 1000).max(2) as i32
            };

            if cursor_x >= max_x {
                break;
            }
            if !ch.is_whitespace() {
                if ch.is_ascii() {
                    let gw = ((i64::from(fs_px) * 460 * scale_pm) / 1_000_000).max(3) as i32;
                    if cursor_x
                        .saturating_add(gw)
                        .saturating_add(max_shear)
                        .saturating_add(bold_extra)
                        > clip.x0
                    {
                        let bitmap = ascii_5x7_bitmap(ch);
                        self.blit_bitmap(
                            cursor_x, glyph_top, gw, glyph_h, 5, 7, &bitmap, run.color, run.italic,
                            bold_extra,
                        )?;
                    }
                } else {
                    let gw = ((i64::from(fs_px) * 840 * scale_pm) / 1_000_000).max(5) as i32;
                    if cursor_x
                        .saturating_add(gw)
                        .saturating_add(max_shear)
                        .saturating_add(bold_extra)
                        > clip.x0
                    {
                        let bitmap = unicode_7x7_bitmap(ch);
                        self.blit_bitmap(
                            cursor_x, glyph_top, gw, glyph_h, 7, 7, &bitmap, run.color, run.italic,
                            bold_extra,
                        )?;
                    }
                }
            }
            cursor_x = cursor_x.saturating_add(adv_px);
        }
        Ok(())
    }

    #[expect(
        clippy::too_many_arguments,
        reason = "integer bitmap glyph blitter takes explicit source/dest dimensions and style flags"
    )]
    fn blit_bitmap(
        &mut self,
        dst_x: i32,
        dst_y: i32,
        dst_w: i32,
        dst_h: i32,
        src_w: i32,
        src_h: i32,
        rows: &[u8],
        color: ColorRgba,
        italic: bool,
        bold_extra: i32,
    ) -> Result<(), ConsorsOfficeError> {
        let clip = self.active_clip();
        if clip.is_empty() || dst_w <= 0 || dst_h <= 0 || src_w <= 0 || src_h <= 0 {
            return Ok(());
        }
        let py_start = clip.y0.saturating_sub(dst_y).max(0);
        let py_end = clip.y1.saturating_sub(dst_y).min(dst_h);
        if py_start >= py_end {
            return Ok(());
        }
        let bold_factor = u64::from(1 + u32::from(bold_extra > 0));
        for py in py_start..py_end {
            let sy = ((py * src_h) / dst_h).clamp(0, src_h - 1) as usize;
            let row_bits = rows.get(sy).copied().unwrap_or(0);
            if row_bits == 0 {
                continue;
            }
            let shear = if italic { (dst_h - 1 - py) / 4 } else { 0 };
            let row_x = dst_x.saturating_add(shear);
            let px_start = clip
                .x0
                .saturating_sub(bold_extra)
                .saturating_sub(row_x)
                .max(0);
            let px_end = clip.x1.saturating_sub(row_x).min(dst_w);
            if px_start >= px_end {
                continue;
            }
            self.charge_pixel_ops(
                u64::from((px_end - px_start) as u32).saturating_mul(bold_factor),
            )?;
            let oy = dst_y + py;
            for px in px_start..px_end {
                let sx = ((px * src_w) / dst_w).clamp(0, src_w - 1);
                let bit_idx = (src_w - 1 - sx) as u32;
                if (row_bits >> bit_idx) & 1 != 0 {
                    let ox = row_x + px;
                    self.blend_pixel(ox, oy, color, 1000);
                    if bold_extra > 0 {
                        self.blend_pixel(ox + 1, oy, color, 1000);
                    }
                }
            }
        }
        Ok(())
    }

    fn draw_image_ref(&mut self, img: &ImageRefOp) -> Result<(), ConsorsOfficeError> {
        let (x0, y0, x1, y1) = rect_to_px_bounds(img.bbox_pt, self.dpi_c)?;
        let op_pm = quantize_opacity_permille(img.opacity, "image_ref.opacity")?;
        self.fill_rect_px(x0, y0, x1, y1, 0, ColorRgba::rgb(226, 232, 240), op_pm)?;
        self.stroke_rect_px(x0, y0, x1, y1, 1, ColorRgba::rgb(148, 163, 184))
    }
}

#[inline]
fn push_path_edge(
    edges: &mut Vec<(i64, i64, i64, i64)>,
    edge: (i64, i64, i64, i64),
    remaining_page_segments: usize,
) -> Result<(), ConsorsOfficeError> {
    if edges.len() >= MAX_RASTER_SEGMENTS_PER_PATH {
        return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
            "단일 경로의 평탄화 세그먼트 수가 보안 상한({MAX_RASTER_SEGMENTS_PER_PATH})을 초과했습니다."
        )));
    }
    if edges.len() >= remaining_page_segments {
        return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
            "페이지 누적 래스터 경로 세그먼트 수가 보안 상한을 초과했습니다 (남은 허용치: {remaining_page_segments})."
        )));
    }
    edges.push(edge);
    Ok(())
}

fn flatten_quad_fixed(
    p0: (i64, i64),
    p1: (i64, i64),
    p2: (i64, i64),
    edges: &mut Vec<(i64, i64, i64, i64)>,
    remaining_page_segments: usize,
) -> Result<(), ConsorsOfficeError> {
    let n = BEZIER_SUBDIVISIONS as i128;
    let denom = n * n;
    let mut prev = p0;
    for i in 1..=BEZIER_SUBDIVISIONS {
        let t = i as i128;
        let inv = n - t;
        let w0 = inv * inv;
        let w1 = 2 * inv * t;
        let w2 = t * t;
        let x = ((w0 * i128::from(p0.0) + w1 * i128::from(p1.0) + w2 * i128::from(p2.0)) / denom)
            as i64;
        let y = ((w0 * i128::from(p0.1) + w1 * i128::from(p1.1) + w2 * i128::from(p2.1)) / denom)
            as i64;
        push_path_edge(edges, (prev.0, prev.1, x, y), remaining_page_segments)?;
        prev = (x, y);
    }
    Ok(())
}

fn flatten_cubic_fixed(
    p0: (i64, i64),
    p1: (i64, i64),
    p2: (i64, i64),
    p3: (i64, i64),
    edges: &mut Vec<(i64, i64, i64, i64)>,
    remaining_page_segments: usize,
) -> Result<(), ConsorsOfficeError> {
    let n = BEZIER_SUBDIVISIONS as i128;
    let denom = n * n * n;
    let mut prev = p0;
    for i in 1..=BEZIER_SUBDIVISIONS {
        let t = i as i128;
        let inv = n - t;
        let w0 = inv * inv * inv;
        let w1 = 3 * inv * inv * t;
        let w2 = 3 * inv * t * t;
        let w3 = t * t * t;
        let x = ((w0 * i128::from(p0.0)
            + w1 * i128::from(p1.0)
            + w2 * i128::from(p2.0)
            + w3 * i128::from(p3.0))
            / denom) as i64;
        let y = ((w0 * i128::from(p0.1)
            + w1 * i128::from(p1.1)
            + w2 * i128::from(p2.1)
            + w3 * i128::from(p3.1))
            / denom) as i64;
        push_path_edge(edges, (prev.0, prev.1, x, y), remaining_page_segments)?;
        prev = (x, y);
    }
    Ok(())
}

fn render_page_node_png(
    page: &PageNode,
    validated: ValidatedRenderOptions,
) -> Result<RenderedPagePng, ConsorsOfficeError> {
    let dpi_c = validated.dpi_c;
    let max_dim_px = validated.max_dim_px;
    let max_pixels = validated.max_pixels;
    let font_mode = validated.font_mode;

    let w_c = quantize_non_neg_pt_i64(page.width_pt, "page.width_pt")?;
    let h_c = quantize_non_neg_pt_i64(page.height_pt, "page.height_pt")?;
    let w_i32 = pt_c_to_px_round(w_c, dpi_c);
    let h_i32 = pt_c_to_px_round(h_c, dpi_c);
    if w_i32 <= 0 || h_i32 <= 0 {
        return Err(ConsorsOfficeError::InvalidArgument(
            "렌더링 출력 픽셀 크기가 1 미만입니다.".to_string(),
        ));
    }
    let width_px = w_i32 as u32;
    let height_px = h_i32 as u32;
    if width_px > max_dim_px || height_px > max_dim_px {
        return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
            "렌더링 해상도({width_px}x{height_px} px)가 최대 상한({max_dim_px}x{max_dim_px} px)을 초과했습니다."
        )));
    }
    let total_pixels = u64::from(width_px).saturating_mul(u64::from(height_px));
    if total_pixels > max_pixels {
        return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
            "렌더링 픽셀 수({total_pixels})가 최대 상한({max_pixels})을 초과했습니다."
        )));
    }

    let mut canvas = RasterCanvas::new(
        width_px,
        height_px,
        dpi_c,
        validated.max_raster_segments_per_page,
        validated.max_raster_pixel_ops_per_page,
    );
    for layer in &page.layers {
        for op in &layer.ops {
            match op {
                PaintOp::FillRect(fill) => {
                    let (x0, y0, x1, y1) = rect_to_px_bounds(fill.bbox_pt, dpi_c)?;
                    let r_c = quantize_non_neg_pt_i64(fill.corner_radius_pt, "fill.corner_radius")?;
                    let r_px = pt_c_to_px_round(r_c, dpi_c);
                    canvas.fill_rect_px(x0, y0, x1, y1, r_px, fill.color, 1000)?;
                }
                PaintOp::StrokeRect(stroke) => {
                    let (x0, y0, x1, y1) = rect_to_px_bounds(stroke.bbox_pt, dpi_c)?;
                    let sw_c =
                        quantize_non_neg_pt_i64(stroke.stroke_width_pt, "stroke.stroke_width")?;
                    let sw_px = pt_c_to_px_round(sw_c, dpi_c).max(1);
                    canvas.stroke_rect_px(x0, y0, x1, y1, sw_px, stroke.color)?;
                }
                PaintOp::Path(path) => {
                    canvas.draw_path(path)?;
                }
                PaintOp::TextRun(run) => {
                    canvas.draw_text_run(run, font_mode)?;
                }
                PaintOp::ImageRef(img) => {
                    canvas.draw_image_ref(img)?;
                }
                PaintOp::ClipPush(clip) => {
                    let (x0, y0, x1, y1) = rect_to_px_bounds(clip.bbox_pt, dpi_c)?;
                    let next = canvas
                        .active_clip()
                        .intersect(ClipRectPx { x0, y0, x1, y1 });
                    canvas.clip_stack.push(next);
                }
                PaintOp::ClipPop => {
                    if canvas.clip_stack.len() > 1 {
                        canvas.clip_stack.pop();
                    }
                }
                PaintOp::GroupPush(group) => {
                    let op_pm = quantize_opacity_permille(group.opacity, "group.opacity")?;
                    let combined =
                        (u32::from(canvas.active_opacity()) * u32::from(op_pm) + 500) / 1000;
                    canvas.opacity_stack.push(combined as u16);
                }
                PaintOp::GroupPop => {
                    if canvas.opacity_stack.len() > 1 {
                        canvas.opacity_stack.pop();
                    }
                }
            }
        }
    }

    let pixel_sha256 = sha256_hex(canvas.img.as_raw());
    let mut png_bytes = Vec::new();
    let encoder =
        PngEncoder::new_with_quality(&mut png_bytes, CompressionType::Default, FilterType::Sub);
    encoder
        .write_image(&canvas.img, width_px, height_px, ExtendedColorType::Rgba8)
        .map_err(|e| {
            ConsorsOfficeError::CorruptedContainer(format!("결정적 PNG 인코딩 실패: {e}"))
        })?;
    let png_sha256 = sha256_hex(&png_bytes);

    Ok(RenderedPagePng {
        page_index: page.page_index,
        width_px,
        height_px,
        dpi: dpi_c as f64 / CENTI_PT_SCALE,
        png_bytes,
        pixel_sha256,
        png_sha256,
    })
}

// ---------------------------------------------------------------------------
// Built-in deterministic bitmap glyph tables (zero OS font dependency)
// ---------------------------------------------------------------------------

/// 5x7 crisp bitmap for printable ASCII (`0x20..=0x7E`), 5 MSB bits per row (`0b10000`..`0b00001`).
fn ascii_5x7_bitmap(ch: char) -> [u8; 7] {
    match ch {
        '!' => [0x04, 0x04, 0x04, 0x04, 0x04, 0x00, 0x04],
        '"' => [0x0A, 0x0A, 0x00, 0x00, 0x00, 0x00, 0x00],
        '#' => [0x0A, 0x1F, 0x0A, 0x0A, 0x1F, 0x0A, 0x00],
        '$' => [0x04, 0x0F, 0x14, 0x0E, 0x05, 0x1E, 0x04],
        '%' => [0x18, 0x19, 0x02, 0x04, 0x08, 0x13, 0x03],
        '&' => [0x08, 0x14, 0x14, 0x08, 0x15, 0x12, 0x0D],
        '\'' => [0x04, 0x04, 0x00, 0x00, 0x00, 0x00, 0x00],
        '(' => [0x02, 0x04, 0x08, 0x08, 0x08, 0x04, 0x02],
        ')' => [0x08, 0x04, 0x02, 0x02, 0x02, 0x04, 0x08],
        '*' => [0x00, 0x0A, 0x04, 0x1F, 0x04, 0x0A, 0x00],
        '+' => [0x00, 0x04, 0x04, 0x1F, 0x04, 0x04, 0x00],
        ',' => [0x00, 0x00, 0x00, 0x00, 0x04, 0x04, 0x08],
        '-' => [0x00, 0x00, 0x00, 0x1F, 0x00, 0x00, 0x00],
        '.' => [0x00, 0x00, 0x00, 0x00, 0x00, 0x04, 0x04],
        '/' => [0x01, 0x01, 0x02, 0x04, 0x08, 0x10, 0x10],
        '0' => [0x0E, 0x11, 0x13, 0x15, 0x19, 0x11, 0x0E],
        '1' => [0x04, 0x0C, 0x04, 0x04, 0x04, 0x04, 0x0E],
        '2' => [0x0E, 0x11, 0x01, 0x06, 0x08, 0x10, 0x1F],
        '3' => [0x1F, 0x02, 0x04, 0x06, 0x01, 0x11, 0x0E],
        '4' => [0x02, 0x06, 0x0A, 0x12, 0x1F, 0x02, 0x02],
        '5' => [0x1F, 0x10, 0x1E, 0x01, 0x01, 0x11, 0x0E],
        '6' => [0x06, 0x08, 0x10, 0x1E, 0x11, 0x11, 0x0E],
        '7' => [0x1F, 0x01, 0x02, 0x04, 0x08, 0x08, 0x08],
        '8' => [0x0E, 0x11, 0x11, 0x0E, 0x11, 0x11, 0x0E],
        '9' => [0x0E, 0x11, 0x11, 0x0F, 0x01, 0x02, 0x0C],
        ':' => [0x00, 0x04, 0x04, 0x00, 0x04, 0x04, 0x00],
        ';' => [0x00, 0x04, 0x04, 0x00, 0x04, 0x04, 0x08],
        '<' => [0x02, 0x04, 0x08, 0x10, 0x08, 0x04, 0x02],
        '=' => [0x00, 0x00, 0x1F, 0x00, 0x1F, 0x00, 0x00],
        '>' => [0x08, 0x04, 0x02, 0x01, 0x02, 0x04, 0x08],
        '?' => [0x0E, 0x11, 0x01, 0x02, 0x04, 0x00, 0x04],
        '@' => [0x0E, 0x11, 0x17, 0x15, 0x17, 0x10, 0x0E],
        'A' => [0x0E, 0x11, 0x11, 0x1F, 0x11, 0x11, 0x11],
        'B' => [0x1E, 0x11, 0x11, 0x1E, 0x11, 0x11, 0x1E],
        'C' => [0x0E, 0x11, 0x10, 0x10, 0x10, 0x11, 0x0E],
        'D' => [0x1C, 0x12, 0x11, 0x11, 0x11, 0x12, 0x1C],
        'E' => [0x1F, 0x10, 0x10, 0x1E, 0x10, 0x10, 0x1F],
        'F' => [0x1F, 0x10, 0x10, 0x1E, 0x10, 0x10, 0x10],
        'G' => [0x0E, 0x11, 0x10, 0x17, 0x11, 0x11, 0x0F],
        'H' => [0x11, 0x11, 0x11, 0x1F, 0x11, 0x11, 0x11],
        'I' => [0x0E, 0x04, 0x04, 0x04, 0x04, 0x04, 0x0E],
        'J' => [0x07, 0x02, 0x02, 0x02, 0x02, 0x12, 0x0C],
        'K' => [0x11, 0x12, 0x14, 0x18, 0x14, 0x12, 0x11],
        'L' => [0x10, 0x10, 0x10, 0x10, 0x10, 0x10, 0x1F],
        'M' => [0x11, 0x1B, 0x15, 0x15, 0x11, 0x11, 0x11],
        'N' => [0x11, 0x19, 0x15, 0x13, 0x11, 0x11, 0x11],
        'O' => [0x0E, 0x11, 0x11, 0x11, 0x11, 0x11, 0x0E],
        'P' => [0x1E, 0x11, 0x11, 0x1E, 0x10, 0x10, 0x10],
        'Q' => [0x0E, 0x11, 0x11, 0x11, 0x15, 0x12, 0x0D],
        'R' => [0x1E, 0x11, 0x11, 0x1E, 0x14, 0x12, 0x11],
        'S' => [0x0F, 0x10, 0x10, 0x0E, 0x01, 0x01, 0x1E],
        'T' => [0x1F, 0x04, 0x04, 0x04, 0x04, 0x04, 0x04],
        'U' => [0x11, 0x11, 0x11, 0x11, 0x11, 0x11, 0x0E],
        'V' => [0x11, 0x11, 0x11, 0x11, 0x11, 0x0A, 0x04],
        'W' => [0x11, 0x11, 0x11, 0x15, 0x15, 0x1B, 0x11],
        'X' => [0x11, 0x11, 0x0A, 0x04, 0x0A, 0x11, 0x11],
        'Y' => [0x11, 0x11, 0x0A, 0x04, 0x04, 0x04, 0x04],
        'Z' => [0x1F, 0x01, 0x02, 0x04, 0x08, 0x10, 0x1F],
        '[' => [0x0E, 0x08, 0x08, 0x08, 0x08, 0x08, 0x0E],
        '\\' => [0x10, 0x10, 0x08, 0x04, 0x02, 0x01, 0x01],
        ']' => [0x0E, 0x02, 0x02, 0x02, 0x02, 0x02, 0x0E],
        '^' => [0x04, 0x0A, 0x11, 0x00, 0x00, 0x00, 0x00],
        '_' => [0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x1F],
        '`' => [0x08, 0x04, 0x00, 0x00, 0x00, 0x00, 0x00],
        'a' => [0x00, 0x00, 0x0E, 0x01, 0x0F, 0x11, 0x0F],
        'b' => [0x10, 0x10, 0x1E, 0x11, 0x11, 0x11, 0x1E],
        'c' => [0x00, 0x00, 0x0E, 0x10, 0x10, 0x11, 0x0E],
        'd' => [0x01, 0x01, 0x0F, 0x11, 0x11, 0x11, 0x0F],
        'e' => [0x00, 0x00, 0x0E, 0x11, 0x1F, 0x10, 0x0E],
        'f' => [0x06, 0x08, 0x1C, 0x08, 0x08, 0x08, 0x08],
        'g' => [0x00, 0x0F, 0x11, 0x11, 0x0F, 0x01, 0x0E],
        'h' => [0x10, 0x10, 0x1E, 0x11, 0x11, 0x11, 0x11],
        'i' => [0x04, 0x00, 0x0C, 0x04, 0x04, 0x04, 0x0E],
        'j' => [0x02, 0x00, 0x06, 0x02, 0x02, 0x12, 0x0C],
        'k' => [0x10, 0x10, 0x12, 0x14, 0x18, 0x14, 0x12],
        'l' => [0x0C, 0x04, 0x04, 0x04, 0x04, 0x04, 0x0E],
        'm' => [0x00, 0x00, 0x1A, 0x15, 0x15, 0x11, 0x11],
        'n' => [0x00, 0x00, 0x1E, 0x11, 0x11, 0x11, 0x11],
        'o' => [0x00, 0x00, 0x0E, 0x11, 0x11, 0x11, 0x0E],
        'p' => [0x00, 0x1E, 0x11, 0x11, 0x1E, 0x10, 0x10],
        'q' => [0x00, 0x0F, 0x11, 0x11, 0x0F, 0x01, 0x01],
        'r' => [0x00, 0x00, 0x16, 0x19, 0x10, 0x10, 0x10],
        's' => [0x00, 0x00, 0x0F, 0x10, 0x0E, 0x01, 0x1E],
        't' => [0x08, 0x08, 0x1C, 0x08, 0x08, 0x09, 0x06],
        'u' => [0x00, 0x00, 0x11, 0x11, 0x11, 0x13, 0x0D],
        'v' => [0x00, 0x00, 0x11, 0x11, 0x11, 0x0A, 0x04],
        'w' => [0x00, 0x00, 0x11, 0x11, 0x15, 0x15, 0x0A],
        'x' => [0x00, 0x00, 0x11, 0x0A, 0x04, 0x0A, 0x11],
        'y' => [0x00, 0x11, 0x11, 0x0F, 0x01, 0x11, 0x0E],
        'z' => [0x00, 0x00, 0x1F, 0x02, 0x04, 0x08, 0x1F],
        '{' => [0x02, 0x04, 0x04, 0x08, 0x04, 0x04, 0x02],
        '|' => [0x04, 0x04, 0x04, 0x04, 0x04, 0x04, 0x04],
        '}' => [0x08, 0x04, 0x04, 0x02, 0x04, 0x04, 0x08],
        '~' => [0x00, 0x00, 0x08, 0x15, 0x02, 0x00, 0x00],
        _ => [0x1F, 0x11, 0x11, 0x11, 0x11, 0x11, 0x1F],
    }
}

/// Deterministic 7x7 glyph bitmap for Hangul syllables and non-ASCII Unicode characters.
/// Decomposes Hangul syllables (`U+AC00..=U+D7A3`) into initial (choseong), medial (jungseong),
/// and final (jongseong) stroke regions so distinct Korean words produce distinct pixel hashes.
fn unicode_7x7_bitmap(ch: char) -> [u8; 7] {
    let cp = ch as u32;
    if (0xAC00..=0xD7A3).contains(&cp) {
        let s = cp - 0xAC00;
        let cho = (s / 588) as u8;
        let jung = ((s % 588) / 28) as u8;
        let jong = (s % 28) as u8;
        let mut rows = [0u8; 7];
        // Initial consonant (top-left 4x3 block, bits 6..=3).
        rows[0] |= 0x40 | ((cho & 0x07) << 3);
        rows[1] |= 0x40 | (((cho >> 2) & 0x07) << 3);
        rows[2] |= 0x20 | ((cho.wrapping_mul(3) & 0x07) << 3);
        // Medial vowel (right vertical bar bits 2..=0 or horizontal bar row 3).
        let vertical_vowel = matches!(jung, 0..=7 | 20);
        if vertical_vowel {
            rows[0] |= 0x02;
            rows[1] |= 0x02 | (jung & 1);
            rows[2] |= 0x02 | (((jung >> 1) & 1) << 2);
            rows[3] |= 0x02 | ((jung >> 2) & 1);
            rows[4] |= 0x02;
        } else {
            rows[3] |= 0x7E;
            rows[4] |= 0x10 | ((jung & 0x07) << 1);
        }
        // Final consonant (bottom 2 rows 5..=6) when present.
        if jong > 0 {
            rows[5] |= 0x3C | ((jong & 1) << 6) | ((jong >> 1) & 1);
            rows[6] |= 0x24 | (((jong >> 2) & 0x07) << 2);
        }
        return rows;
    }
    // Deterministic 7x7 glyph pattern for CJK ideographs and other Unicode scripts.
    let h = cp.wrapping_mul(0x9E37_79B1) ^ (cp >> 7);
    [
        0x7F,
        0x41 | (((h & 0x1F) as u8) << 1),
        0x41 | ((((h >> 5) & 0x1F) as u8) << 1),
        0x7F,
        0x41 | ((((h >> 10) & 0x1F) as u8) << 1),
        0x41 | ((((h >> 15) & 0x1F) as u8) << 1),
        0x7F,
    ]
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::paint_ir::tests::sample_valid_tree;
    use crate::paint_ir::{ClipPushOp, GroupPushOp, PaintLayer, SourceAnchor};
    use crate::svg_guard::checked_svg_text;

    #[test]
    fn renders_deterministic_svg_and_png_with_identical_hashes_across_runs() {
        let tree = sample_valid_tree();
        let opts = DeterministicRenderOptions::default();

        let svg_a = render_page_layer_tree_svg_with_options(&tree, &opts).expect("svg run 1");
        let svg_b = render_page_layer_tree_svg_with_options(&tree, &opts).expect("svg run 2");
        assert_eq!(svg_a, svg_b);
        assert_eq!(svg_a.pages.len(), 1);
        assert!(svg_a.pages[0].svg.contains("한글 문서 테스트"));
        assert!(svg_a.pages[0].svg.contains("font-family=\"Noto Sans KR\""));
        checked_svg_text(svg_a.pages[0].svg.as_bytes(), 1024 * 1024)
            .expect("generated SVG must pass svg_guard");

        let png_a = render_page_layer_tree_png(&tree, &opts).expect("png run 1");
        let png_b = render_page_layer_tree_png(&tree, &opts).expect("png run 2");
        assert_eq!(png_a, png_b);
        assert_eq!(png_a.pages.len(), 1);
        assert!(png_a.pages[0].png_bytes.starts_with(b"\x89PNG\r\n\x1a\n"));
        assert_eq!(png_a.pages[0].pixel_sha256.len(), 64);
        assert_eq!(png_a.layout_ledger, tree.extract_layout_ledger());
    }

    #[test]
    fn quantizes_negative_zero_and_escapes_xml_injection_in_svg() {
        let tree = PageLayerTree::new(
            Some("xml-escape-test".to_string()),
            vec![PageNode {
                page_index: 0,
                width_pt: 200.0,
                height_pt: 100.0,
                font_substitutions: vec![],
                layers: vec![PaintLayer {
                    kind: PaintLayerKind::Body,
                    ops: vec![
                        PaintOp::FillRect(FillRectOp {
                            anchor: SourceAnchor::new("node-\"quote\"<tag>", None),
                            bbox_pt: RectPt::new(-0.0, -0.0, 200.0, 100.0),
                            color: ColorRgba::WHITE,
                            corner_radius_pt: 4.0,
                        }),
                        PaintOp::TextRun(TextRunOp {
                            anchor: SourceAnchor::new("t-xml", None),
                            bbox_pt: RectPt::new(10.0, 10.0, 180.0, 20.0),
                            text: "<script>alert(\"a&b'c\")</script>".to_string(),
                            font_family: "Malgun Gothic".to_string(),
                            font_size_pt: 12.0,
                            weight: 700,
                            italic: true,
                            color: ColorRgba::BLACK,
                            baseline_y_pt: 22.0,
                            width_scale: 1.0,
                            glyph_advances_pt: Vec::new(),
                        }),
                    ],
                }],
            }],
        );

        let svg = render_page_layer_tree_svg(&tree).expect("render xml escaped svg");
        let raw = &svg.pages[0].svg;
        assert!(
            !raw.contains("-0.00"),
            "negative zero must normalize to 0.00"
        );
        assert!(
            !raw.contains("<script>"),
            "raw <script> tag must be escaped"
        );
        assert!(raw.contains("&lt;script&gt;alert(&quot;a&amp;b&apos;c&quot;)&lt;/script&gt;"));
        assert!(raw.contains("font-family=\"Noto Sans KR\""));
        checked_svg_text(raw.as_bytes(), 1024 * 1024).expect("escaped SVG passes svg_guard");
    }

    #[test]
    fn rejects_adversarial_dpi_resolution_nan_and_unbalanced_trees_fail_closed() {
        let valid = sample_valid_tree();
        for bad_dpi in [0.0, -72.0, 300.01, f64::NAN, f64::INFINITY] {
            let opts = DeterministicRenderOptions {
                dpi: bad_dpi,
                ..DeterministicRenderOptions::default()
            };
            assert!(
                render_page_layer_tree_png(&valid, &opts).is_err(),
                "must reject DPI {bad_dpi}"
            );
        }

        // Valid page pt (5000 x 5000 pt) at 144 DPI = 10000 x 10000 px > 4096 px cap.
        let huge_px_tree = PageLayerTree::new(
            None,
            vec![PageNode {
                page_index: 0,
                width_pt: 5000.0,
                height_pt: 5000.0,
                font_substitutions: vec![],
                layers: vec![],
            }],
        );
        let hi_dpi = DeterministicRenderOptions {
            dpi: 144.0,
            ..DeterministicRenderOptions::default()
        };
        assert!(matches!(
            render_page_layer_tree_png(&huge_px_tree, &hi_dpi),
            Err(ConsorsOfficeError::ResourceBudgetExceeded(_))
        ));

        // 100,000 x 100,000 pt rejected by validate_page_layer_tree.
        let huge_pt_tree = PageLayerTree::new(
            None,
            vec![PageNode {
                page_index: 0,
                width_pt: 100_000.0,
                height_pt: 100_000.0,
                font_substitutions: vec![],
                layers: vec![],
            }],
        );
        assert!(render_page_layer_tree_svg(&huge_pt_tree).is_err());
        assert!(
            render_page_layer_tree_png(&huge_pt_tree, &DeterministicRenderOptions::default())
                .is_err()
        );

        // NaN coordinate rejected.
        let mut nan_tree = sample_valid_tree();
        if let PaintOp::FillRect(ref mut f) = nan_tree.pages[0].layers[0].ops[0] {
            f.bbox_pt.x = f64::NAN;
        }
        assert!(render_page_layer_tree_svg(&nan_tree).is_err());
        assert!(
            render_page_layer_tree_png(&nan_tree, &DeterministicRenderOptions::default()).is_err()
        );

        // Unbalanced clip/group rejected.
        let unbalanced = PageLayerTree::new(
            None,
            vec![PageNode {
                page_index: 0,
                width_pt: 100.0,
                height_pt: 100.0,
                font_substitutions: vec![],
                layers: vec![PaintLayer {
                    kind: PaintLayerKind::Body,
                    ops: vec![
                        PaintOp::ClipPush(ClipPushOp {
                            anchor: SourceAnchor::new("c1", None),
                            bbox_pt: RectPt::new(0.0, 0.0, 50.0, 50.0),
                        }),
                        PaintOp::GroupPush(GroupPushOp {
                            anchor: SourceAnchor::new("g1", None),
                            bbox_pt: RectPt::new(0.0, 0.0, 50.0, 50.0),
                            opacity: 0.5,
                            label: None,
                        }),
                    ],
                }],
            }],
        );
        assert!(
            render_page_layer_tree_png(&unbalanced, &DeterministicRenderOptions::default())
                .is_err()
        );
    }

    #[test]
    fn enforces_pd262_svg_page_and_cumulative_byte_budgets_fail_closed() {
        let single = sample_valid_tree();
        // Per-page SVG byte cap exceeded -> ResourceBudgetExceeded.
        let tight_page = DeterministicRenderOptions {
            max_svg_page_bytes: 256,
            max_svg_total_bytes: 4_096,
            ..DeterministicRenderOptions::default()
        };
        assert!(matches!(
            render_page_layer_tree_svg_with_options(&single, &tight_page),
            Err(ConsorsOfficeError::ResourceBudgetExceeded(_))
        ));
        assert!(matches!(
            render_single_page_svg(&single, 0, &tight_page),
            Err(ConsorsOfficeError::ResourceBudgetExceeded(_))
        ));

        // Multi-page cumulative SVG cap exceeded while each page individually fits.
        let rendered_one = render_page_layer_tree_svg(&single).expect("baseline single page");
        let one_len = rendered_one.pages[0].svg.len();
        let mut p2 = single.pages[0].clone();
        p2.page_index = 1;
        let mut p3 = single.pages[0].clone();
        p3.page_index = 2;
        let three_pages = PageLayerTree::new(
            Some("svg-total-cap".to_string()),
            vec![single.pages[0].clone(), p2, p3],
        );
        let tight_total = DeterministicRenderOptions {
            max_svg_page_bytes: one_len + 128,
            max_svg_total_bytes: one_len * 2 + 16,
            ..DeterministicRenderOptions::default()
        };
        assert!(matches!(
            render_page_layer_tree_svg_with_options(&three_pages, &tight_total),
            Err(ConsorsOfficeError::ResourceBudgetExceeded(_))
        ));

        // Escaped text amplification (< -> &lt;, " -> &quot;) hits byte cap fail-closed.
        let mut amp_tree = sample_valid_tree();
        amp_tree.pages[0].layers[0]
            .ops
            .push(PaintOp::TextRun(TextRunOp {
                anchor: SourceAnchor::new("amp", None),
                bbox_pt: RectPt::new(10.0, 40.0, 200.0, 20.0),
                text: "\"".repeat(200),
                font_family: "Arial".to_string(),
                font_size_pt: 12.0,
                weight: 400,
                italic: false,
                color: ColorRgba::BLACK,
                baseline_y_pt: 52.0,
                width_scale: 1.0,
                glyph_advances_pt: Vec::new(),
            }));
        let amp_cap = DeterministicRenderOptions {
            max_svg_page_bytes: one_len + 400,
            ..DeterministicRenderOptions::default()
        };
        assert!(matches!(
            render_page_layer_tree_svg_with_options(&amp_tree, &amp_cap),
            Err(ConsorsOfficeError::ResourceBudgetExceeded(_))
        ));
    }

    #[test]
    fn enforces_pd262_raster_segment_work_caps_and_offscreen_clip_culling() {
        use crate::paint_ir::{PointPt, StrokeStyle};

        // 1. Single path exceeding MAX_RASTER_SEGMENTS_PER_PATH fails closed (never silently truncated).
        let mut cmds = Vec::with_capacity(9_001);
        cmds.push(PathCommand::MoveTo {
            to: PointPt::new(1.0, 1.0),
        });
        for i in 0..9_000 {
            let x = 2.0 + f64::from(i % 30);
            cmds.push(PathCommand::CubicTo {
                ctrl1: PointPt::new(x, 3.0),
                ctrl2: PointPt::new(x + 1.0, 5.0),
                to: PointPt::new(x + 2.0, 7.0),
            });
        }
        let seg_tree = PageLayerTree::new(
            None,
            vec![PageNode {
                page_index: 0,
                width_pt: 100.0,
                height_pt: 100.0,
                font_substitutions: vec![],
                layers: vec![PaintLayer {
                    kind: PaintLayerKind::Body,
                    ops: vec![PaintOp::Path(PathOp {
                        anchor: SourceAnchor::new("p-seg", None),
                        bbox_pt: RectPt::new(0.0, 0.0, 100.0, 100.0),
                        commands: cmds,
                        fill: None,
                        stroke: Some(StrokeStyle {
                            color: ColorRgba::BLACK,
                            width_pt: 1.0,
                        }),
                    })],
                }],
            }],
        );
        assert!(matches!(
            render_page_layer_tree_png(&seg_tree, &DeterministicRenderOptions::default()),
            Err(ConsorsOfficeError::ResourceBudgetExceeded(_))
        ));

        // 2. Per-page pixel-op work cap rejects excessive overdraw fail-closed.
        let overdraw_tree = PageLayerTree::new(
            None,
            vec![PageNode {
                page_index: 0,
                width_pt: 72.0,
                height_pt: 72.0,
                font_substitutions: vec![],
                layers: vec![PaintLayer {
                    kind: PaintLayerKind::Body,
                    ops: (0..20)
                        .map(|i| {
                            PaintOp::FillRect(FillRectOp {
                                anchor: SourceAnchor::new(format!("r-{i}"), None),
                                bbox_pt: RectPt::new(0.0, 0.0, 72.0, 72.0),
                                color: ColorRgba::rgba(10, 20, 30, 128),
                                corner_radius_pt: 0.0,
                            })
                        })
                        .collect(),
                }],
            }],
        );
        let tight_ops = DeterministicRenderOptions {
            max_raster_pixel_ops_per_page: 25_000,
            ..DeterministicRenderOptions::default()
        };
        assert!(matches!(
            render_page_layer_tree_png(&overdraw_tree, &tight_ops),
            Err(ConsorsOfficeError::ResourceBudgetExceeded(_))
        ));

        // 3. Offscreen giant strokes & offscreen text runs are culled without burning pixel ops.
        let offscreen_tree = PageLayerTree::new(
            None,
            vec![PageNode {
                page_index: 0,
                width_pt: 72.0,
                height_pt: 72.0,
                font_substitutions: vec![],
                layers: vec![PaintLayer {
                    kind: PaintLayerKind::Body,
                    ops: vec![
                        PaintOp::Path(PathOp {
                            anchor: SourceAnchor::new("offscreen-stroke", None),
                            bbox_pt: RectPt::new(-50_000.0, -50_000.0, 100_000.0, 100.0),
                            commands: vec![
                                PathCommand::MoveTo {
                                    to: PointPt::new(-50_000.0, -50_000.0),
                                },
                                PathCommand::LineTo {
                                    to: PointPt::new(50_000.0, -50_000.0),
                                },
                                PathCommand::LineTo {
                                    to: PointPt::new(50_000.0, -40_000.0),
                                },
                                PathCommand::MoveTo {
                                    to: PointPt::new(-50_000.0, 50_000.0),
                                },
                                PathCommand::LineTo {
                                    to: PointPt::new(50_000.0, 40_000.0),
                                },
                            ],
                            fill: None,
                            stroke: Some(StrokeStyle {
                                color: ColorRgba::BLACK,
                                width_pt: 48.0,
                            }),
                        }),
                        PaintOp::TextRun(TextRunOp {
                            anchor: SourceAnchor::new("offscreen-text", None),
                            bbox_pt: RectPt::new(10_000.0, 10_000.0, 50_000.0, 40.0),
                            text: "OFFSCREEN ".repeat(500),
                            font_family: "Arial".to_string(),
                            font_size_pt: 32.0,
                            weight: 700,
                            italic: true,
                            color: ColorRgba::BLACK,
                            baseline_y_pt: 10_030.0,
                            width_scale: 1.0,
                            glyph_advances_pt: Vec::new(),
                        }),
                    ],
                }],
            }],
        );
        // Even with a tiny 100-op pixel budget, completely offscreen ops must succeed cleanly!
        let minimal_budget = DeterministicRenderOptions {
            max_raster_pixel_ops_per_page: 100,
            ..DeterministicRenderOptions::default()
        };
        let rendered = render_page_layer_tree_png(&offscreen_tree, &minimal_budget)
            .expect("offscreen ops must be culled before consuming pixel ops");
        assert_eq!(rendered.pages.len(), 1);
        assert!(rendered.pages[0]
            .png_bytes
            .starts_with(b"\x89PNG\r\n\x1a\n"));

        // 4. Cumulative per-page segment cap rejects multiple paths exceeding max_raster_segments_per_page.
        let small_path = PaintOp::Path(PathOp {
            anchor: SourceAnchor::new("cum-seg", None),
            bbox_pt: RectPt::new(1.0, 1.0, 50.0, 50.0),
            commands: vec![
                PathCommand::MoveTo {
                    to: PointPt::new(1.0, 1.0),
                },
                PathCommand::CubicTo {
                    ctrl1: PointPt::new(10.0, 5.0),
                    ctrl2: PointPt::new(20.0, 15.0),
                    to: PointPt::new(30.0, 25.0),
                },
            ],
            fill: None,
            stroke: Some(StrokeStyle {
                color: ColorRgba::BLACK,
                width_pt: 1.0,
            }),
        });
        let cum_seg_tree = PageLayerTree::new(
            None,
            vec![PageNode {
                page_index: 0,
                width_pt: 72.0,
                height_pt: 72.0,
                font_substitutions: vec![],
                layers: vec![PaintLayer {
                    kind: PaintLayerKind::Body,
                    ops: vec![small_path.clone(), small_path.clone(), small_path],
                }],
            }],
        );
        let tight_seg_opts = DeterministicRenderOptions {
            max_raster_segments_per_page: 16,
            ..DeterministicRenderOptions::default()
        };
        assert!(matches!(
            render_page_layer_tree_png(&cum_seg_tree, &tight_seg_opts),
            Err(ConsorsOfficeError::ResourceBudgetExceeded(_))
        ));

        // 5. Giant diagonal stroke clipped by Liang-Barsky to a small page renders deterministically.
        let clipped_diag = PageLayerTree::new(
            None,
            vec![PageNode {
                page_index: 0,
                width_pt: 72.0,
                height_pt: 72.0,
                font_substitutions: vec![],
                layers: vec![PaintLayer {
                    kind: PaintLayerKind::Body,
                    ops: vec![PaintOp::Path(PathOp {
                        anchor: SourceAnchor::new("diag-clip", None),
                        bbox_pt: RectPt::new(-100_000.0, -100_000.0, 200_000.0, 200_000.0),
                        commands: vec![
                            PathCommand::MoveTo {
                                to: PointPt::new(-100_000.0, -100_000.0),
                            },
                            PathCommand::LineTo {
                                to: PointPt::new(100_000.0, 100_000.0),
                            },
                        ],
                        fill: None,
                        stroke: Some(StrokeStyle {
                            color: ColorRgba::BLACK,
                            width_pt: 2.0,
                        }),
                    })],
                }],
            }],
        );
        let diag_budget = DeterministicRenderOptions {
            max_raster_pixel_ops_per_page: 10_000,
            ..DeterministicRenderOptions::default()
        };
        let diag_png = render_page_layer_tree_png(&clipped_diag, &diag_budget)
            .expect("giant diagonal stroke clipped to viewport fits small op budget");
        assert!(diag_png.pages[0]
            .png_bytes
            .starts_with(b"\x89PNG\r\n\x1a\n"));
    }
}
