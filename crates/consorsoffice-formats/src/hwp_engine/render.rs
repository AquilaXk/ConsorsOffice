//! `hwp2x` layout, SVG, PNG, and PDF 1.7 rendering helpers with isolated host font injection.

use std::collections::HashMap;
use std::sync::{Arc, Mutex, OnceLock};

use crate::font_layer::{FontResolver, FontSubstitutionBadge};
use crate::hwp_engine::rhwp_compat::{
    paint::{PaintPlane, SceneNode},
    render_paint_document_to_pdf_with_fonts, render_paint_document_to_pngs,
    render_paint_document_to_svg, render_paint_document_to_svg_with_options,
    render_paint_page_to_png_with_options, FontCategory, FontEnvironment, PaintDocument,
    PdfRenderOptions, RenderProfile, SharedFontDb, SvgRenderOptions,
};
use crate::paint_ir::{
    ClipPushOp, ColorRgba, FillRectOp, FontSubstitution, ImageRefOp, PageLayerTree, PageNode,
    PaintLayer, PaintLayerKind, PaintOp, PathCommand, PathOp, PointPt, RectPt, SourceAnchor,
    StrokeRectOp, StrokeStyle, TextRunOp,
};

use super::doc_meta::read_hwp_session_meta;
use super::preflight::{preflight_hwpx_limits, MAX_HWP_COMPRESSION_RATIO};
use super::{
    infer_hwp_format, map_hwp2x_error, parse_hwp_bytes_with_limits, render_parse_limits,
    MAX_HWP_RENDER_INPUT_BYTES,
};
use crate::{ConsorsOfficeError, FormatDetector, ZipArchiveCodec};

/// Maximum rasterized PNG pixel count per page (16 Mpixel = 4096 x 4096).
pub const MAX_HWP_PNG_PIXELS: u64 = 16_777_216;
/// Maximum distinct user-supplied host fonts accepted via IPC `registerHostFont`.
pub const MAX_HOST_HWP_FONTS: usize = 32;
/// Maximum cumulative bytes of user-supplied host fonts accepted via IPC `registerHostFont` (64 MiB).
pub const MAX_HOST_HWP_FONT_TOTAL_BYTES: usize = 64 * 1024 * 1024;
const PROTECTED_BUILTIN_FONT_FAMILIES: [&str; 3] = ["noto sans kr", "함초롬바탕", "맑은 고딕"];

#[derive(Default)]
struct UserHostFontTracker {
    entries: HashMap<(String, bool, bool), usize>,
    total_bytes: usize,
}

static HOST_HWP_FONT_DB: OnceLock<SharedFontDb> = OnceLock::new();
static HOST_HWP_FONT_ALIASES: OnceLock<Mutex<HashMap<String, String>>> = OnceLock::new();
static USER_HOST_FONT_TRACKER: OnceLock<Mutex<UserHostFontTracker>> = OnceLock::new();

fn host_font_db() -> SharedFontDb {
    HOST_HWP_FONT_DB.get_or_init(SharedFontDb::new).clone()
}

fn host_font_aliases() -> &'static Mutex<HashMap<String, String>> {
    HOST_HWP_FONT_ALIASES.get_or_init(|| Mutex::new(HashMap::new()))
}

fn user_host_font_tracker() -> &'static Mutex<UserHostFontTracker> {
    USER_HOST_FONT_TRACKER.get_or_init(|| Mutex::new(UserHostFontTracker::default()))
}

fn is_protected_builtin_family(family: &str) -> bool {
    let lower = family.trim().to_ascii_lowercase();
    PROTECTED_BUILTIN_FONT_FAMILIES.contains(&lower.as_str())
}

/// Registers trusted bundled/desktop TrueType or OpenType font bytes into the isolated `hwp2x`
/// [`SharedFontDb`] so layout and PDF rendering never probe the system filesystem implicitly.
pub fn register_host_hwp_font(family: &str, bold: bool, italic: bool, sfnt_bytes: &[u8]) {
    if sfnt_bytes.len() < 12 {
        return;
    }
    let db = host_font_db();
    let _ = db.register_font_bytes(family, bold, italic, sfnt_bytes.to_vec());
    for category in [
        FontCategory::CjkSerif,
        FontCategory::CjkSans,
        FontCategory::LatinSerif,
        FontCategory::LatinSans,
        FontCategory::Monospace,
    ] {
        if db.lookup_category(category, bold, italic).is_none() {
            let _ = db.register_category_bytes(category, bold, italic, sfnt_bytes.to_vec(), 0);
        }
    }
}

/// Registers an untrusted session/IPC-supplied host font into the shared [`SharedFontDb`] under
/// strict count (32), cumulative byte (64 MiB), and built-in family protection bounds.
pub fn register_user_host_hwp_font(
    family: &str,
    bold: bool,
    italic: bool,
    sfnt_bytes: &[u8],
) -> Result<(), ConsorsOfficeError> {
    if sfnt_bytes.len() < 12 {
        return Err(ConsorsOfficeError::InvalidArgument(
            "글꼴 데이터가 너무 작습니다.".to_string(),
        ));
    }
    let trimmed = family.trim();
    if is_protected_builtin_family(trimmed) {
        return Err(ConsorsOfficeError::SecurityViolation(
            "기본 내장 글꼴 패밀리는 덮어쓸 수 없습니다.".to_string(),
        ));
    }
    let key = (trimmed.to_ascii_lowercase(), bold, italic);
    let mut tracker = user_host_font_tracker()
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    let prev_bytes = tracker.entries.get(&key).copied().unwrap_or(0);
    if prev_bytes == 0 && tracker.entries.len() >= MAX_HOST_HWP_FONTS {
        return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
            "등록 가능한 사용자 글꼴 수 상한({MAX_HOST_HWP_FONTS}개)을 초과했습니다."
        )));
    }
    let projected = tracker
        .total_bytes
        .saturating_sub(prev_bytes)
        .saturating_add(sfnt_bytes.len());
    if projected > MAX_HOST_HWP_FONT_TOTAL_BYTES {
        return Err(ConsorsOfficeError::ResourceBudgetExceeded(
            "등록 가능한 사용자 글꼴 누적 메모리 상한(64 MiB)을 초과했습니다.".to_string(),
        ));
    }
    let db = host_font_db();
    let _ = db.register_font_bytes(trimmed, bold, italic, sfnt_bytes.to_vec());
    tracker.entries.insert(key, sfnt_bytes.len());
    tracker.total_bytes = projected;
    Ok(())
}

/// Registers a canonical bundled TrueType/OpenType font once into the isolated `hwp2x`
/// [`SharedFontDb`] and maps `aliases` via `FontEnvironment::add_substitution` so every alias
/// resolves to the single backing `Arc<Vec<u8>>` buffer without duplicating font bytes.
pub fn register_host_hwp_font_shared(
    family: &str,
    aliases: &[&str],
    bold: bool,
    italic: bool,
    sfnt_bytes: Arc<[u8]>,
) {
    if sfnt_bytes.len() < 12 {
        return;
    }
    let db = host_font_db();
    if db.lookup_family(family, bold, italic).is_none() {
        let _ = db.register_font_bytes(family, bold, italic, sfnt_bytes.to_vec());
    }
    let mut map = host_font_aliases()
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    for alias in aliases {
        if *alias != family {
            map.insert((*alias).to_string(), family.to_string());
        }
    }
}

/// Returns an isolated [`FontEnvironment`] backed by the registered host [`SharedFontDb`].
pub fn host_hwp_font_env() -> FontEnvironment {
    let db = host_font_db();
    let mut env = FontEnvironment::isolated().with_shared_font_db(db.clone());
    if let Some(aliases) = HOST_HWP_FONT_ALIASES.get() {
        let map = aliases
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        for (alias, target) in map.iter() {
            if is_protected_builtin_family(alias) || db.lookup_family(alias, false, false).is_none()
            {
                env.add_substitution(alias.as_str(), target.as_str());
            }
        }
    }
    env
}

/// Builds an isolated [`FontEnvironment`] populated with `ttf_bytes` across all font categories.
pub fn font_env_with_ttf(ttf_bytes: &[u8]) -> FontEnvironment {
    let db = SharedFontDb::new();
    let _ = db.register_font_bytes("Noto Sans KR", false, false, ttf_bytes.to_vec());
    let _ = db.register_font_bytes("함초롬바탕", false, false, ttf_bytes.to_vec());
    let _ = db.register_font_bytes("맑은 고딕", false, false, ttf_bytes.to_vec());
    for category in [
        FontCategory::CjkSerif,
        FontCategory::CjkSans,
        FontCategory::LatinSerif,
        FontCategory::LatinSans,
        FontCategory::Monospace,
    ] {
        let _ = db.register_category_bytes(category, false, false, ttf_bytes.to_vec(), 0);
    }
    FontEnvironment::isolated().with_shared_font_db(db)
}

/// Replaces `<hp:autoNum ... numType="PAGE|TOTAL_PAGE">...</hp:autoNum>` direct children inside
/// `<hp:ctrl>` with `<hp:t>{PAGE}</hp:t>` / `<hp:t>{NUMPAGES}</hp:t>` tokens so `hwp2x`'s
/// header/footer pagination pass resolves dynamic page numbers on every page while preserving all
/// sibling elements inside `<hp:ctrl>`.
fn rewrite_hwpx_autonum_tokens(xml: &str) -> Option<String> {
    if !xml.contains("autoNum") || (!xml.contains("PAGE") && !xml.contains("TOTAL_PAGE")) {
        return None;
    }

    struct CtrlFrame {
        depth: usize,
        open_start: usize,
        open_end: usize,
        open_tag: String,
        autonums: Vec<(usize, usize, &'static str)>,
        open_autonum: Option<(usize, usize, &'static str)>,
    }

    fn autonum_token(e: &quick_xml::events::BytesStart<'_>) -> Option<&'static str> {
        for attr in e.attributes().flatten() {
            if attr.key.local_name().as_ref() == "numType" {
                if let Ok(val) = attr.normalized_value(quick_xml::XmlVersion::Implicit1_0) {
                    if val == "TOTAL_PAGE" {
                        return Some("{NUMPAGES}");
                    }
                    if val == "PAGE" {
                        return Some("{PAGE}");
                    }
                }
            }
        }
        None
    }

    let mut reader = quick_xml::reader::Reader::from_str(xml);
    let mut elem_depth: usize = 0;
    let mut ctrl_stack: Vec<CtrlFrame> = Vec::new();
    let mut replacements: Vec<(usize, usize, String)> = Vec::new();

    loop {
        let prev_pos = reader.buffer_position() as usize;
        let event = match reader.read_event() {
            Ok(quick_xml::events::Event::Eof) => break,
            Ok(ev) => ev,
            Err(_) => return None,
        };
        let event_end = reader.buffer_position() as usize;
        let tag_start = prev_pos + xml[prev_pos..event_end].find('<').unwrap_or(0);

        match event {
            quick_xml::events::Event::Start(e) => {
                elem_depth = elem_depth.saturating_add(1);
                let local = e.local_name();
                if local.as_ref() == "ctrl" {
                    ctrl_stack.push(CtrlFrame {
                        depth: elem_depth,
                        open_start: tag_start,
                        open_end: event_end,
                        open_tag: xml[tag_start..event_end].to_string(),
                        autonums: Vec::new(),
                        open_autonum: None,
                    });
                } else if local.as_ref() == "autoNum" {
                    if let Some(frame) = ctrl_stack.last_mut() {
                        if elem_depth == frame.depth + 1 {
                            if let Some(token) = autonum_token(&e) {
                                frame.open_autonum = Some((tag_start, elem_depth, token));
                            }
                        }
                    }
                }
            }
            quick_xml::events::Event::Empty(e) => {
                if e.local_name().as_ref() == "autoNum" {
                    if let Some(frame) = ctrl_stack.last_mut() {
                        if elem_depth == frame.depth {
                            if let Some(token) = autonum_token(&e) {
                                frame.autonums.push((tag_start, event_end, token));
                            }
                        }
                    }
                }
            }
            quick_xml::events::Event::End(_) => {
                let mut finished_ctrl = false;
                if let Some(frame) = ctrl_stack.last_mut() {
                    if let Some((an_start, an_depth, token)) = frame.open_autonum {
                        if elem_depth == an_depth {
                            frame.open_autonum = None;
                            frame.autonums.push((an_start, event_end, token));
                        }
                    } else if elem_depth == frame.depth {
                        finished_ctrl = true;
                    }
                }
                if finished_ctrl {
                    if let Some(frame) = ctrl_stack.pop() {
                        if !frame.autonums.is_empty() {
                            let close_tag = &xml[tag_start..event_end];
                            let mut piece = String::with_capacity(event_end - frame.open_start);
                            let mut cursor = frame.open_end;
                            for (an_start, an_end, token) in frame.autonums {
                                let before = &xml[cursor..an_start];
                                if !before.trim().is_empty() {
                                    piece.push_str(&frame.open_tag);
                                    piece.push_str(before);
                                    piece.push_str(close_tag);
                                }
                                piece.push_str("<hp:t>");
                                piece.push_str(token);
                                piece.push_str("</hp:t>");
                                cursor = an_end;
                            }
                            let after = &xml[cursor..tag_start];
                            if !after.trim().is_empty() {
                                piece.push_str(&frame.open_tag);
                                piece.push_str(after);
                                piece.push_str(close_tag);
                            }
                            replacements.push((frame.open_start, event_end, piece));
                        }
                    }
                }
                elem_depth = elem_depth.saturating_sub(1);
            }
            _ => {}
        }
    }

    if replacements.is_empty() {
        return None;
    }
    replacements.sort_by_key(|(start, _, _)| *start);
    let mut out = String::with_capacity(xml.len());
    let mut cursor = 0usize;
    for (start, end, piece) in replacements {
        if start < cursor {
            continue;
        }
        out.push_str(&xml[cursor..start]);
        out.push_str(&piece);
        cursor = end;
    }
    out.push_str(&xml[cursor..]);
    Some(out)
}

/// Returns HWPX bytes with header/footer `autoNum` page tokens normalized for `hwp2x` layout,
/// or `Ok(None)` when no rewrite is needed. Propagates PD-262 preflight and ZIP errors Fail-Closed.
fn prepare_hwpx_for_layout(bytes: &[u8]) -> Result<Option<Vec<u8>>, ConsorsOfficeError> {
    if !bytes.starts_with(&FormatDetector::ZIP_MAGIC) {
        return Ok(None);
    }
    let limits = render_parse_limits();
    let _ = preflight_hwpx_limits(bytes, None, &limits)?;
    let policy = crate::ZipSecurityPolicy {
        max_entries: limits.max_entries,
        max_single_entry_uncompressed_bytes: limits.max_entry_bytes as u64,
        max_total_uncompressed_bytes: limits.max_total_uncompressed_bytes as u64,
        max_compression_ratio: MAX_HWP_COMPRESSION_RATIO,
        binary_budget: None,
    };
    let entries = ZipArchiveCodec::unpack(bytes, &policy)?;
    let mut changed = false;
    let mut rebuilt = Vec::with_capacity(entries.len());
    let mut mimetype_entry: Option<(String, Vec<u8>)> = None;
    for entry in entries {
        let lower = entry.path.to_ascii_lowercase();
        if lower.starts_with("contents/section") && lower.ends_with(".xml") {
            if let Ok(xml) = std::str::from_utf8(&entry.data) {
                if let Some(updated) = rewrite_hwpx_autonum_tokens(xml) {
                    changed = true;
                    rebuilt.push((entry.path, updated.into_bytes()));
                    continue;
                }
            }
        }
        if entry.path == "mimetype" {
            mimetype_entry = Some((entry.path, entry.data));
        } else {
            rebuilt.push((entry.path, entry.data));
        }
    }
    if !changed {
        return Ok(None);
    }
    if let Some(mime) = mimetype_entry {
        rebuilt.insert(0, mime);
    }
    Ok(Some(ZipArchiveCodec::pack_compressed(&rebuilt)?))
}

fn ensure_white_page_background(svg: &mut String) {
    if svg.contains("fill=\"#ffffff\"") || svg.contains("fill=\"#FFFFFF\"") {
        return;
    }
    let Some(svg_start) = svg.find("<svg") else {
        return;
    };
    let Some(svg_end_rel) = svg[svg_start..].find('>') else {
        return;
    };
    let tag = &svg[svg_start..svg_start + svg_end_rel];
    let extract = |name: &str| -> Option<String> {
        let key = format!(" {name}=\"");
        let from = tag.find(&key)? + key.len();
        let len = tag[from..].find('"')?;
        Some(tag[from..from + len].to_string())
    };
    let (Some(w), Some(h)) = (extract("width"), extract("height")) else {
        return;
    };
    let insert_at = svg
        .find("  <g data-plane=\"master-background\"")
        .or_else(|| svg.find("<g data-plane="))
        .unwrap_or(svg_start + svg_end_rel + 1);
    let rect = format!("  <rect x=\"0\" y=\"0\" width=\"{w}\" height=\"{h}\" fill=\"#ffffff\"/>\n");
    svg.insert_str(insert_at, &rect);
}

/// Parses and lays out HWP 5.0 / HWPX bytes into a Paint IR v2 [`PaintDocument`].
pub fn layout_hwp_bytes(
    bytes: &[u8],
    profile: RenderProfile,
) -> Result<PaintDocument, ConsorsOfficeError> {
    if bytes.is_empty() {
        return Err(ConsorsOfficeError::EmptyPayload);
    }
    if bytes.len() > MAX_HWP_RENDER_INPUT_BYTES {
        return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
            "한글 문서 크기({} 바이트)가 렌더링 보안 상한({} 바이트)을 초과했습니다.",
            bytes.len(),
            MAX_HWP_RENDER_INPUT_BYTES
        )));
    }
    let props = read_hwp_session_meta(bytes)
        .ok()
        .flatten()
        .map(|meta| meta.object_props)
        .unwrap_or_default();
    let rewritten = prepare_hwpx_for_layout(bytes)?;
    let effective = rewritten.as_deref().unwrap_or(bytes);
    let doc = parse_hwp_bytes_with_limits(effective, None, &render_parse_limits())?;
    let note_props = super::note_props::read_note_meta(effective, None)?;
    let session =
        super::session::HwpEditorSession::from_document_for_layout(doc, note_props, props);
    session.output_paint_document(profile)
}

/// Renders all pages of an HWP 5.0 / HWPX document to layered SVG strings.
pub fn render_hwp_to_svgs(
    bytes: &[u8],
    profile: RenderProfile,
) -> Result<Vec<String>, ConsorsOfficeError> {
    let paint = layout_hwp_bytes(bytes, profile)?;
    if paint.pages.is_empty() {
        return Err(ConsorsOfficeError::CorruptedContainer(
            "문서에 그릴 쪽이 없습니다.".to_string(),
        ));
    }
    let mut svgs = render_paint_document_to_svg(&paint);
    for svg in &mut svgs {
        ensure_white_page_background(svg);
    }
    Ok(svgs)
}

/// Renders a single page (`page_index`, 0-based) of a [`PaintDocument`] to SVG.
pub fn render_hwp_page_svg(
    paint: &PaintDocument,
    page_index: usize,
) -> Result<String, ConsorsOfficeError> {
    let page = paint.pages.get(page_index).ok_or_else(|| {
        ConsorsOfficeError::InvalidArgument(format!("유효하지 않은 쪽 번호입니다: {page_index}"))
    })?;
    let mut single = PaintDocument::new(paint.revision, paint.profile);
    single.pages.push(page.clone());
    single.resources = paint.resources.clone();
    let mut svgs = render_paint_document_to_svg_with_options(&single, &SvgRenderOptions::default());
    let mut svg = svgs.pop().ok_or_else(|| {
        ConsorsOfficeError::CorruptedContainer(format!("{}쪽을 그리지 못했습니다.", page_index + 1))
    })?;
    ensure_white_page_background(&mut svg);
    Ok(svg)
}

/// Renders all pages of an HWP 5.0 / HWPX document to anti-aliased RGBA PNG byte buffers at `dpi`.
pub fn render_hwp_to_pngs(bytes: &[u8], dpi: f32) -> Result<Vec<Vec<u8>>, ConsorsOfficeError> {
    let fmt = infer_hwp_format(bytes);
    let paint = layout_hwp_bytes(bytes, RenderProfile::Print)?;
    if paint.pages.is_empty() {
        return Err(ConsorsOfficeError::CorruptedContainer(
            "문서에 그릴 쪽이 없습니다.".to_string(),
        ));
    }
    render_paint_document_to_pngs(&paint, dpi).map_err(|err| map_hwp2x_error(err, fmt))
}

/// Renders the first page of an HWP 5.0 / HWPX document directly to PNG with a pixel budget cap.
pub fn render_hwp_first_page_png(
    bytes: &[u8],
    dpi: f32,
    max_pixels: u64,
) -> Result<Vec<u8>, ConsorsOfficeError> {
    let fmt = infer_hwp_format(bytes);
    let paint = layout_hwp_bytes(bytes, RenderProfile::Print)?;
    let first = paint.pages.first().ok_or_else(|| {
        ConsorsOfficeError::CorruptedContainer("문서에 그릴 쪽이 없습니다.".to_string())
    })?;
    render_paint_page_to_png_with_options(first, &paint.resources, dpi, max_pixels)
        .map_err(|err| map_hwp2x_error(err, fmt))
}

/// Renders an HWP 5.0 / HWPX document directly to PDF 1.7 bytes using `hwp2x` and an explicit
/// [`FontEnvironment`].
pub fn render_hwp_to_pdf(
    bytes: &[u8],
    options: &PdfRenderOptions,
    font_env: &FontEnvironment,
) -> Result<Vec<u8>, ConsorsOfficeError> {
    let fmt = infer_hwp_format(bytes);
    let paint = layout_hwp_bytes(bytes, RenderProfile::Print)?;
    if paint.pages.is_empty() {
        return Err(ConsorsOfficeError::CorruptedContainer(
            "문서에 그릴 쪽이 없습니다.".to_string(),
        ));
    }
    render_paint_document_to_pdf_with_fonts(&paint, options, font_env)
        .map_err(|err| map_hwp2x_error(err, fmt))
}

/// Renders an HWP 5.0 / HWPX document to PDF 1.7 bytes using the registered host [`FontEnvironment`].
pub fn render_hwp_to_pdf_default(bytes: &[u8]) -> Result<Vec<u8>, ConsorsOfficeError> {
    let opts = PdfRenderOptions {
        compress_streams: true,
        ..PdfRenderOptions::default()
    };
    render_hwp_to_pdf(bytes, &opts, &host_hwp_font_env())
}

const HWP_PX_TO_PT: f64 = 72.0 / 96.0;
const MAX_HWP_SCENE_DEPTH: usize = 64;

/// Parses and lays out HWP 5.0 / HWPX bytes into a validated, cross-OS deterministic
/// [`PageLayerTree`] using bundled OFL font resolution only.
pub fn hwp_bytes_to_page_layer_tree(
    bytes: &[u8],
    document_id: Option<String>,
) -> Result<PageLayerTree, ConsorsOfficeError> {
    let paint = layout_hwp_bytes(bytes, RenderProfile::Print)?;
    hwp_paint_document_to_page_layer_tree(&paint, document_id)
}

/// Converts a laid-out HWP Paint IR v2 [`PaintDocument`] into a validated [`PageLayerTree`],
/// converting 96-DPI CSS pixel coordinates to 72-DPI PDF points and resolving all text run font
/// families via [`FontResolver::deterministic_bundled`].
pub fn hwp_paint_document_to_page_layer_tree(
    paint: &PaintDocument,
    document_id: Option<String>,
) -> Result<PageLayerTree, ConsorsOfficeError> {
    if paint.pages.is_empty() {
        return Err(ConsorsOfficeError::CorruptedContainer(
            "변환할 한글 페이지가 없습니다.".to_string(),
        ));
    }
    let resolver = FontResolver::deterministic_bundled();
    let mut pages = Vec::with_capacity(paint.pages.len());

    for (pos, page) in paint.pages.iter().enumerate() {
        let width_pt = (page.width_px * HWP_PX_TO_PT).clamp(1.0, 14_400.0);
        let height_pt = (page.height_px * HWP_PX_TO_PT).clamp(1.0, 14_400.0);
        let page_index = u32::try_from(pos).unwrap_or(u32::MAX);
        let mut badges: Vec<FontSubstitutionBadge> = Vec::new();
        let mut layers: Vec<PaintLayer> = Vec::with_capacity(page.tree.planes.len() + 1);
        layers.push(PaintLayer {
            kind: PaintLayerKind::Background,
            ops: vec![PaintOp::FillRect(FillRectOp {
                anchor: SourceAnchor::new(format!("hwp-p{page_index}-bg"), None),
                bbox_pt: RectPt::new(0.0, 0.0, width_pt, height_pt),
                color: ColorRgba::WHITE,
                corner_radius_pt: 0.0,
            })],
        });

        for (plane_idx, plane) in page.tree.planes.iter().enumerate() {
            let kind = match plane.plane {
                PaintPlane::MasterBackground => PaintLayerKind::Background,
                PaintPlane::FlowContent => PaintLayerKind::Body,
                PaintPlane::FloatOverlay => PaintLayerKind::Float,
                PaintPlane::PageForeground => PaintLayerKind::Overlay,
            };
            let mut ops = Vec::new();
            let mut clip_depth = 0usize;
            let mut seq = 0usize;
            collect_hwp_scene_nodes(
                &plane.nodes,
                page_index,
                plane_idx,
                &resolver,
                &mut badges,
                &mut ops,
                &mut clip_depth,
                &mut seq,
                0,
            );
            while clip_depth > 0 {
                ops.push(PaintOp::ClipPop);
                clip_depth -= 1;
            }
            if !ops.is_empty() {
                layers.push(PaintLayer { kind, ops });
            }
        }

        let font_substitutions = badges.iter().map(FontSubstitution::from).collect();
        pages.push(PageNode {
            page_index,
            width_pt,
            height_pt,
            layers,
            font_substitutions,
        });
    }

    let tree = PageLayerTree::new(document_id, pages);
    tree.validate()?;
    Ok(tree)
}

#[expect(
    clippy::too_many_arguments,
    reason = "recursive HWP scene-tree walker tracks page/plane indices, clip balance, and font badges"
)]
fn collect_hwp_scene_nodes(
    nodes: &[SceneNode],
    page_index: u32,
    plane_idx: usize,
    resolver: &FontResolver<crate::font_layer::InstalledFontSet>,
    badges: &mut Vec<FontSubstitutionBadge>,
    ops: &mut Vec<PaintOp>,
    clip_depth: &mut usize,
    seq: &mut usize,
    depth: usize,
) {
    if depth >= MAX_HWP_SCENE_DEPTH {
        return;
    }
    for node in nodes {
        match node {
            SceneNode::Leaf { commands } => {
                for cmd in commands {
                    convert_hwp_cmd(
                        cmd, page_index, plane_idx, resolver, badges, ops, clip_depth, seq,
                    );
                }
            }
            SceneNode::Group { children } => {
                collect_hwp_scene_nodes(
                    children,
                    page_index,
                    plane_idx,
                    resolver,
                    badges,
                    ops,
                    clip_depth,
                    seq,
                    depth + 1,
                );
            }
        }
    }
}

fn hwp_val_f64(val: &serde_json::Value, key: &str) -> f64 {
    val.get(key)
        .and_then(serde_json::Value::as_f64)
        .filter(|v| v.is_finite())
        .unwrap_or(0.0)
}

fn hwp_val_color(val: Option<&serde_json::Value>) -> ColorRgba {
    let ch = |k: &str, default: u64| -> u8 {
        val.and_then(|c| c.get(k))
            .and_then(serde_json::Value::as_u64)
            .unwrap_or(default)
            .min(255) as u8
    };
    ColorRgba::rgba(ch("r", 0), ch("g", 0), ch("b", 0), ch("a", 255))
}

fn hwp_brush_color(brush: Option<&serde_json::Value>) -> Option<ColorRgba> {
    let b = brush?;
    match b.get("brush").and_then(serde_json::Value::as_str) {
        Some("solid") => Some(hwp_val_color(b.get("data"))),
        Some("linearGradient") | Some("radialGradient") => b
            .get("data")
            .and_then(|d| d.get("stops"))
            .and_then(serde_json::Value::as_array)
            .and_then(|s| s.first())
            .map(|st| hwp_val_color(st.get("color"))),
        Some("hatchPattern") => Some(hwp_val_color(b.get("data").and_then(|d| d.get("fg")))),
        _ => None,
    }
}

fn hwp_rect_pt(val: &serde_json::Value) -> RectPt {
    let x = (hwp_val_f64(val, "x") * HWP_PX_TO_PT).clamp(-1_000_000.0, 1_000_000.0);
    let y = (hwp_val_f64(val, "y") * HWP_PX_TO_PT).clamp(-1_000_000.0, 1_000_000.0);
    let w = (hwp_val_f64(val, "width") * HWP_PX_TO_PT).clamp(0.0, 1_000_000.0);
    let h = (hwp_val_f64(val, "height") * HWP_PX_TO_PT).clamp(0.0, 1_000_000.0);
    RectPt::new(x, y, w, h)
}

fn hwp_path_commands(path_val: &serde_json::Value) -> (Vec<PathCommand>, RectPt) {
    let Some(verbs) = path_val.get("verbs").and_then(serde_json::Value::as_array) else {
        return (Vec::new(), RectPt::new(0.0, 0.0, 0.0, 0.0));
    };
    let mut cmds = Vec::with_capacity(verbs.len().min(16_384));
    let mut min_x = f64::INFINITY;
    let mut min_y = f64::INFINITY;
    let mut max_x = f64::NEG_INFINITY;
    let mut max_y = f64::NEG_INFINITY;
    let mut record = |x: f64, y: f64| -> PointPt {
        let px = (x * HWP_PX_TO_PT).clamp(-1_000_000.0, 1_000_000.0);
        let py = (y * HWP_PX_TO_PT).clamp(-1_000_000.0, 1_000_000.0);
        min_x = min_x.min(px);
        min_y = min_y.min(py);
        max_x = max_x.max(px);
        max_y = max_y.max(py);
        PointPt::new(px, py)
    };
    for v in verbs.iter().take(16_384) {
        match v.get("v").and_then(serde_json::Value::as_str) {
            Some("moveTo") => cmds.push(PathCommand::MoveTo {
                to: record(hwp_val_f64(v, "x"), hwp_val_f64(v, "y")),
            }),
            Some("lineTo") => cmds.push(PathCommand::LineTo {
                to: record(hwp_val_f64(v, "x"), hwp_val_f64(v, "y")),
            }),
            Some("quadTo") => cmds.push(PathCommand::QuadTo {
                ctrl: record(hwp_val_f64(v, "x1"), hwp_val_f64(v, "y1")),
                to: record(hwp_val_f64(v, "x"), hwp_val_f64(v, "y")),
            }),
            Some("cubicTo") => cmds.push(PathCommand::CubicTo {
                ctrl1: record(hwp_val_f64(v, "x1"), hwp_val_f64(v, "y1")),
                ctrl2: record(hwp_val_f64(v, "x2"), hwp_val_f64(v, "y2")),
                to: record(hwp_val_f64(v, "x"), hwp_val_f64(v, "y")),
            }),
            Some("close") => cmds.push(PathCommand::Close),
            _ => {}
        }
    }
    let bbox = if min_x.is_finite() && min_y.is_finite() {
        RectPt::new(
            min_x,
            min_y,
            (max_x - min_x).max(0.0),
            (max_y - min_y).max(0.0),
        )
    } else {
        RectPt::new(0.0, 0.0, 0.0, 0.0)
    };
    (cmds, bbox)
}

#[expect(
    clippy::too_many_arguments,
    reason = "HWP command translator updates page op list, clip stack depth, and font badges"
)]
fn convert_hwp_cmd(
    cmd: &serde_json::Value,
    page_index: u32,
    plane_idx: usize,
    resolver: &FontResolver<crate::font_layer::InstalledFontSet>,
    badges: &mut Vec<FontSubstitutionBadge>,
    ops: &mut Vec<PaintOp>,
    clip_depth: &mut usize,
    seq: &mut usize,
) {
    let Some(tag) = cmd.get("cmd").and_then(serde_json::Value::as_str) else {
        return;
    };
    let next_anchor = |seq: &mut usize| -> SourceAnchor {
        *seq += 1;
        SourceAnchor::new(format!("hwp-p{page_index}-l{plane_idx}-op{}", *seq), None)
    };

    match tag {
        "fillRect" => {
            if let (Some(rect), Some(color)) = (cmd.get("rect"), hwp_brush_color(cmd.get("brush")))
            {
                ops.push(PaintOp::FillRect(FillRectOp {
                    anchor: next_anchor(seq),
                    bbox_pt: hwp_rect_pt(rect),
                    color,
                    corner_radius_pt: 0.0,
                }));
            }
        }
        "strokeRect" => {
            if let Some(rect) = cmd.get("rect") {
                let sw = cmd
                    .get("stroke")
                    .map(|s| hwp_val_f64(s, "width") * HWP_PX_TO_PT)
                    .unwrap_or(0.75)
                    .clamp(0.1, 1000.0);
                ops.push(PaintOp::StrokeRect(StrokeRectOp {
                    anchor: next_anchor(seq),
                    bbox_pt: hwp_rect_pt(rect),
                    color: hwp_val_color(cmd.get("color")),
                    stroke_width_pt: sw,
                }));
            }
        }
        "strokeLine" => {
            let x1 = (hwp_val_f64(cmd, "x1") * HWP_PX_TO_PT).clamp(-1_000_000.0, 1_000_000.0);
            let y1 = (hwp_val_f64(cmd, "y1") * HWP_PX_TO_PT).clamp(-1_000_000.0, 1_000_000.0);
            let x2 = (hwp_val_f64(cmd, "x2") * HWP_PX_TO_PT).clamp(-1_000_000.0, 1_000_000.0);
            let y2 = (hwp_val_f64(cmd, "y2") * HWP_PX_TO_PT).clamp(-1_000_000.0, 1_000_000.0);
            let sw = cmd
                .get("stroke")
                .map(|s| hwp_val_f64(s, "width") * HWP_PX_TO_PT)
                .unwrap_or(0.75)
                .clamp(0.1, 1000.0);
            ops.push(PaintOp::Path(PathOp {
                anchor: next_anchor(seq),
                bbox_pt: RectPt::new(x1.min(x2), y1.min(y2), (x2 - x1).abs(), (y2 - y1).abs()),
                commands: vec![
                    PathCommand::MoveTo {
                        to: PointPt::new(x1, y1),
                    },
                    PathCommand::LineTo {
                        to: PointPt::new(x2, y2),
                    },
                ],
                fill: None,
                stroke: Some(StrokeStyle {
                    color: hwp_val_color(cmd.get("color")),
                    width_pt: sw,
                }),
            }));
        }
        "fillPath" => {
            if let (Some(path_val), Some(color)) =
                (cmd.get("path"), hwp_brush_color(cmd.get("brush")))
            {
                let (commands, bbox_pt) = hwp_path_commands(path_val);
                if !commands.is_empty() {
                    ops.push(PaintOp::Path(PathOp {
                        anchor: next_anchor(seq),
                        bbox_pt,
                        commands,
                        fill: Some(color),
                        stroke: None,
                    }));
                }
            }
        }
        "strokePath" => {
            if let Some(path_val) = cmd.get("path") {
                let (commands, bbox_pt) = hwp_path_commands(path_val);
                let sw = cmd
                    .get("stroke")
                    .map(|s| hwp_val_f64(s, "width") * HWP_PX_TO_PT)
                    .unwrap_or(0.75)
                    .clamp(0.1, 1000.0);
                if !commands.is_empty() {
                    ops.push(PaintOp::Path(PathOp {
                        anchor: next_anchor(seq),
                        bbox_pt,
                        commands,
                        fill: None,
                        stroke: Some(StrokeStyle {
                            color: hwp_val_color(cmd.get("color")),
                            width_pt: sw,
                        }),
                    }));
                }
            }
        }
        "drawEllipse" => {
            let cx = (hwp_val_f64(cmd, "cx") * HWP_PX_TO_PT).clamp(-1_000_000.0, 1_000_000.0);
            let cy = (hwp_val_f64(cmd, "cy") * HWP_PX_TO_PT).clamp(-1_000_000.0, 1_000_000.0);
            let rx = (hwp_val_f64(cmd, "rx") * HWP_PX_TO_PT).clamp(0.5, 100_000.0);
            let ry = (hwp_val_f64(cmd, "ry") * HWP_PX_TO_PT).clamp(0.5, 100_000.0);
            let kx = rx * 0.552_284_75;
            let ky = ry * 0.552_284_75;
            let fill = hwp_brush_color(cmd.get("fill").filter(|v| !v.is_null()));
            let stroke = cmd
                .get("stroke")
                .and_then(serde_json::Value::as_array)
                .map(|arr| {
                    let sw = arr
                        .first()
                        .map(|s| hwp_val_f64(s, "width") * HWP_PX_TO_PT)
                        .unwrap_or(0.75)
                        .clamp(0.1, 1000.0);
                    let color = hwp_val_color(arr.get(1));
                    StrokeStyle {
                        color,
                        width_pt: sw,
                    }
                });
            if fill.is_some() || stroke.is_some() {
                ops.push(PaintOp::Path(PathOp {
                    anchor: next_anchor(seq),
                    bbox_pt: RectPt::new(cx - rx, cy - ry, rx * 2.0, ry * 2.0),
                    commands: vec![
                        PathCommand::MoveTo {
                            to: PointPt::new(cx + rx, cy),
                        },
                        PathCommand::CubicTo {
                            ctrl1: PointPt::new(cx + rx, cy + ky),
                            ctrl2: PointPt::new(cx + kx, cy + ry),
                            to: PointPt::new(cx, cy + ry),
                        },
                        PathCommand::CubicTo {
                            ctrl1: PointPt::new(cx - kx, cy + ry),
                            ctrl2: PointPt::new(cx - rx, cy + ky),
                            to: PointPt::new(cx - rx, cy),
                        },
                        PathCommand::CubicTo {
                            ctrl1: PointPt::new(cx - rx, cy - ky),
                            ctrl2: PointPt::new(cx - kx, cy - ry),
                            to: PointPt::new(cx, cy - ry),
                        },
                        PathCommand::CubicTo {
                            ctrl1: PointPt::new(cx + kx, cy - ry),
                            ctrl2: PointPt::new(cx + rx, cy - ky),
                            to: PointPt::new(cx + rx, cy),
                        },
                        PathCommand::Close,
                    ],
                    fill,
                    stroke,
                }));
            }
        }
        "drawInlineImage" => {
            if let Some(rect) = cmd.get("rect") {
                let bbox_pt = hwp_rect_pt(rect);
                let opacity = cmd
                    .get("opacity")
                    .and_then(serde_json::Value::as_f64)
                    .filter(|v| v.is_finite())
                    .unwrap_or(1.0)
                    .clamp(0.0, 1.0) as f32;
                let anchor = next_anchor(seq);
                let resource_id = format!("hwp-img-{}", anchor.source_node_id);
                ops.push(PaintOp::ImageRef(ImageRefOp {
                    anchor,
                    bbox_pt,
                    resource_id,
                    natural_width_px: (bbox_pt.width / HWP_PX_TO_PT).round().max(1.0) as u32,
                    natural_height_px: (bbox_pt.height / HWP_PX_TO_PT).round().max(1.0) as u32,
                    opacity,
                }));
            }
        }
        "drawText" => {
            let text = cmd
                .get("text")
                .and_then(serde_json::Value::as_str)
                .unwrap_or("");
            if text.is_empty() || text.len() > 60_000 {
                return;
            }
            let x_pt = (hwp_val_f64(cmd, "x") * HWP_PX_TO_PT).clamp(-1_000_000.0, 1_000_000.0);
            let baseline_pt =
                (hwp_val_f64(cmd, "y") * HWP_PX_TO_PT).clamp(-1_000_000.0, 1_000_000.0);
            let font_size_pt =
                (hwp_val_f64(cmd, "font_size_px").max(4.0) * HWP_PX_TO_PT).clamp(1.0, 1000.0);
            let width_pt = (hwp_val_f64(cmd, "width_px") * HWP_PX_TO_PT)
                .max(text.chars().count() as f64 * font_size_pt * 0.55)
                .clamp(1.0, 1_000_000.0);
            let raw_family = cmd
                .get("font_family")
                .and_then(serde_json::Value::as_str)
                .unwrap_or("Noto Serif KR");
            let resolved = resolver.resolve_and_record(raw_family, badges);
            let bold = cmd
                .get("bold")
                .and_then(serde_json::Value::as_bool)
                .unwrap_or(false);
            let italic = cmd
                .get("italic")
                .and_then(serde_json::Value::as_bool)
                .unwrap_or(false);
            ops.push(PaintOp::TextRun(TextRunOp {
                anchor: next_anchor(seq),
                bbox_pt: RectPt::new(
                    x_pt,
                    (baseline_pt - font_size_pt * 0.85).clamp(-1_000_000.0, 1_000_000.0),
                    width_pt,
                    (font_size_pt * 1.15).max(1.0),
                ),
                text: text.to_string(),
                font_family: resolved.resolved,
                font_size_pt,
                weight: if bold { 700 } else { 400 },
                italic,
                color: hwp_val_color(cmd.get("color")),
                baseline_y_pt: baseline_pt,
                width_scale: resolved.width_scale,
                glyph_advances_pt: Vec::new(),
            }));
        }
        "pushClip" => {
            if *clip_depth < 60 {
                if let Some(rect) = cmd
                    .get("shape")
                    .filter(|s| s.get("kind").and_then(serde_json::Value::as_str) == Some("rect"))
                    .and_then(|s| s.get("data"))
                {
                    ops.push(PaintOp::ClipPush(ClipPushOp {
                        anchor: next_anchor(seq),
                        bbox_pt: hwp_rect_pt(rect),
                    }));
                    *clip_depth += 1;
                }
            }
        }
        "popClip" => {
            if *clip_depth > 0 {
                ops.push(PaintOp::ClipPop);
                *clip_depth -= 1;
            }
        }
        _ => {}
    }
}

#[cfg(test)]
mod tests {
    use super::rewrite_hwpx_autonum_tokens;

    #[test]
    fn rewrite_hwpx_autonum_preserves_siblings_and_nested_ctrls() {
        let solo = r#"<hp:run><hp:ctrl><hp:autoNum num="1" numType="PAGE"><hp:autoNumFormat type="DIGIT"/></hp:autoNum></hp:ctrl></hp:run>"#;
        assert_eq!(
            rewrite_hwpx_autonum_tokens(solo).as_deref(),
            Some(r#"<hp:run><hp:t>{PAGE}</hp:t></hp:run>"#)
        );

        let siblings = r#"<hp:run><hp:ctrl><hp:colPr id="1"/><hp:autoNum numType="TOTAL_PAGE"/><hp:fieldBegin id="2"/></hp:ctrl></hp:run>"#;
        assert_eq!(
            rewrite_hwpx_autonum_tokens(siblings).as_deref(),
            Some(
                r#"<hp:run><hp:ctrl><hp:colPr id="1"/></hp:ctrl><hp:t>{NUMPAGES}</hp:t><hp:ctrl><hp:fieldBegin id="2"/></hp:ctrl></hp:run>"#
            )
        );

        let nested = r#"<hp:ctrl><hp:header><hp:subList><hp:p><hp:run><hp:ctrl><hp:autoNum numType="PAGE"/></hp:ctrl></hp:run></hp:p></hp:subList></hp:header></hp:ctrl>"#;
        assert_eq!(
            rewrite_hwpx_autonum_tokens(nested).as_deref(),
            Some(
                r#"<hp:ctrl><hp:header><hp:subList><hp:p><hp:run><hp:t>{PAGE}</hp:t></hp:run></hp:p></hp:subList></hp:header></hp:ctrl>"#
            )
        );
    }
}
