//! PD-1198: note-aware output paths for `renderPageSvg`, print pages, PNG/PDF Paint IR and
//! `exportPdf`. Documents whose notes carry only plain text never enter this path and keep the
//! original `hwp2x` output byte for byte; documents with typeset notes render the same augmented
//! page trees the editor shows through the public Paint IR v2 backends.

use crate::hwp_engine::rhwp_compat::{
    layout_document_to_paint_document, render_paint_document_to_pdf_with_fonts,
    render_paint_document_to_svg, render_paint_document_to_svg_with_options, PaintDocument,
    PdfRenderOptions, PdfTextMode, RenderProfile, SvgRenderOptions,
};

use super::object_render::has_visual_object_props;
use super::paint_bridge::paint_document_from_trees;
use super::render::host_hwp_font_env;
use super::session::{document_has_chart, map_session_command_error, HwpEditorSession};
use crate::ConsorsOfficeError;

const MAX_PRINT_PAGES_RANGE: usize = 128;

fn px_to_mm_rounded(px: f64) -> f64 {
    ((px * 25.4 / 96.0) * 10.0).round() / 10.0
}

fn profile_from_str(profile: Option<&str>) -> RenderProfile {
    match profile.map(|p| p.trim().to_ascii_lowercase()).as_deref() {
        Some("print") => RenderProfile::Print,
        _ => RenderProfile::Screen,
    }
}

impl HwpEditorSession {
    /// Builds the augmented Paint IR document when notes need typesetting; `None` means callers
    /// must keep the original `hwp2x` output untouched.
    pub(crate) fn augmented_paint_document(
        &self,
        profile: RenderProfile,
        include_debug: bool,
    ) -> Result<Option<PaintDocument>, ConsorsOfficeError> {
        let extras = self.layout_extras()?;
        if !extras.note_layout.has_typesetting()
            && !has_visual_object_props(&self.object_props)
            && !document_has_chart(self.inner.document())
        {
            return Ok(None);
        }
        let display = extras
            .note_layout
            .display_page_count(self.inner.page_count());
        let mut trees = Vec::with_capacity(display);
        for page_index in 0..display {
            let (tree, _) = self.build_page_layout(page_index)?;
            trees.push((page_index, tree));
        }
        let paint =
            paint_document_from_trees(&trees, self.inner.revision(), profile, include_debug)
                .map_err(ConsorsOfficeError::CorruptedContainer)?;
        Ok(Some(paint))
    }

    /// Paint IR document for the v2 SVG/PNG/PDF output helpers in `render.rs`.
    pub(crate) fn output_paint_document(
        &self,
        profile: RenderProfile,
    ) -> Result<PaintDocument, ConsorsOfficeError> {
        if let Some(paint) = self.augmented_paint_document(profile, false)? {
            return Ok(paint);
        }
        Ok(layout_document_to_paint_document(
            self.inner.document(),
            profile,
        ))
    }

    /// Renders one page to SVG for the editor IPC paths. Without typeset notes this delegates to
    /// `hwp2x` (byte-identical to the previous output).
    pub fn render_page_svg_output(
        &self,
        page_index: usize,
        debug_overlay: bool,
        profile: Option<&str>,
    ) -> Result<String, ConsorsOfficeError> {
        let extras = self.layout_extras()?;
        let inner_pages = self.inner.page_count();
        if !extras.note_layout.has_typesetting()
            && !has_visual_object_props(&self.object_props)
            && !document_has_chart(self.inner.document())
            && page_index < inner_pages
        {
            return match profile {
                Some(profile) => self
                    .inner
                    .render_page_svg_with_profile(page_index, profile)
                    .map_err(map_session_command_error),
                None => self
                    .inner
                    .render_page_svg(page_index, debug_overlay)
                    .map_err(map_session_command_error),
            };
        }
        let render_profile = profile_from_str(profile);
        let include_debug = debug_overlay && render_profile == RenderProfile::Screen;
        let paint = self
            .augmented_paint_document(render_profile, include_debug)?
            .ok_or_else(|| {
                ConsorsOfficeError::InvalidArgument(format!(
                    "유효하지 않은 쪽 번호입니다: {page_index}"
                ))
            })?;
        let page = paint.pages.get(page_index).cloned().ok_or_else(|| {
            ConsorsOfficeError::InvalidArgument(format!(
                "유효하지 않은 쪽 번호입니다: {page_index}"
            ))
        })?;
        let mut single = PaintDocument::new(paint.revision, paint.profile);
        single.pages.push(page);
        single.resources = paint.resources.clone();
        let mut svgs =
            render_paint_document_to_svg_with_options(&single, &SvgRenderOptions::default());
        svgs.pop().ok_or_else(|| {
            ConsorsOfficeError::CorruptedContainer(format!(
                "{}쪽을 그리지 못했습니다.",
                page_index + 1
            ))
        })
    }

    /// `getPrintPages` JSON. Delegates to `hwp2x` when no notes need typesetting.
    pub fn get_print_pages_json_output(&self) -> Result<String, ConsorsOfficeError> {
        if !self.layout_extras()?.note_layout.has_typesetting()
            && !has_visual_object_props(&self.object_props)
            && !document_has_chart(self.inner.document())
        {
            return self
                .inner
                .get_print_pages_json()
                .map_err(map_session_command_error);
        }
        let paint = self
            .augmented_paint_document(RenderProfile::Screen, false)?
            .ok_or_else(|| {
                ConsorsOfficeError::CorruptedContainer(
                    "인쇄 쪽 레이아웃을 만들지 못했습니다.".to_string(),
                )
            })?;
        let svgs = render_paint_document_to_svg(&paint);
        let mut pages = Vec::with_capacity(paint.pages.len());
        for (page, svg) in paint.pages.iter().zip(svgs) {
            pages.push(serde_json::json!({
                "pageIndex": page.page_index,
                "widthPx": page.width_px,
                "heightPx": page.height_px,
                "svg": svg,
            }));
        }
        serde_json::to_string(&pages).map_err(|err| {
            ConsorsOfficeError::CorruptedContainer(format!("인쇄 쪽 JSON 오류: {err}"))
        })
    }

    /// `getPrintPagesRange` JSON (`{ pageCount, pages: [{ index, svg, widthMm, heightMm }] }`).
    pub fn get_print_pages_range_json_output(
        &self,
        from_page: usize,
        count: usize,
    ) -> Result<String, ConsorsOfficeError> {
        if !self.layout_extras()?.note_layout.has_typesetting()
            && !has_visual_object_props(&self.object_props)
            && !document_has_chart(self.inner.document())
        {
            return self
                .inner
                .get_print_pages_range_json(from_page, count)
                .map_err(map_session_command_error);
        }
        if count == 0 || count > MAX_PRINT_PAGES_RANGE {
            return Err(ConsorsOfficeError::InvalidArgument(format!(
                "Print page range count ({count}) must be in 1..={MAX_PRINT_PAGES_RANGE}"
            )));
        }
        let paint = self
            .augmented_paint_document(RenderProfile::Print, false)?
            .ok_or_else(|| {
                ConsorsOfficeError::CorruptedContainer(
                    "인쇄 쪽 레이아웃을 만들지 못했습니다.".to_string(),
                )
            })?;
        let page_count = paint.pages.len();
        if from_page >= page_count {
            return Err(ConsorsOfficeError::InvalidArgument(format!(
                "Start page index {from_page} out of range (page count: {page_count})"
            )));
        }
        let end_page = from_page.saturating_add(count).min(page_count);
        let svgs = render_paint_document_to_svg(&paint);
        let mut pages = Vec::with_capacity(end_page - from_page);
        for idx in from_page..end_page {
            let Some(page) = paint.pages.get(idx) else {
                continue;
            };
            let Some(svg) = svgs.get(idx) else {
                continue;
            };
            pages.push(serde_json::json!({
                "index": idx,
                "svg": svg,
                "widthMm": px_to_mm_rounded(page.width_px),
                "heightMm": px_to_mm_rounded(page.height_px),
            }));
        }
        serde_json::to_string(&serde_json::json!({
            "pageCount": page_count,
            "pages": pages,
        }))
        .map_err(|err| ConsorsOfficeError::CorruptedContainer(format!("인쇄 쪽 JSON 오류: {err}")))
    }

    /// `exportPdf` bytes. Documents without typeset notes use the original `hwp2x` export.
    pub fn export_pdf_output(&self, text_as_paths: bool) -> Vec<u8> {
        let paint = match self.augmented_paint_document(RenderProfile::default(), false) {
            Ok(Some(paint)) => paint,
            _ => return self.inner.export_pdf(text_as_paths),
        };
        let opts = PdfRenderOptions {
            text_as_paths,
            text_mode: if text_as_paths {
                PdfTextMode::TextAsPaths
            } else {
                PdfTextMode::EmbeddedSubset
            },
            compress_streams: true,
            ..PdfRenderOptions::default()
        };
        render_paint_document_to_pdf_with_fonts(&paint, &opts, &host_hwp_font_env())
            .unwrap_or_else(|_| self.inner.export_pdf(text_as_paths))
    }
}
