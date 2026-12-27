//! Sheet-to-PDF 1.7 and PNG raster export backed by `xlsx6::render` with an isolated
//! `SharedFontDb` (zero implicit disk probes).

use std::sync::{Arc, OnceLock, RwLock};

use xlsx6::render::{
    export_workbook_pdf_with_options, render_workbook_pages, PdfExportOptions, RenderPageOptions,
    SharedFontDb, SharedFontDbBuilder,
};

const MIN_SFNT_BYTES: usize = 12;

static HOST_SHEET_FONTS: OnceLock<RwLock<Vec<Arc<[u8]>>>> = OnceLock::new();

fn host_sheet_fonts_store() -> &'static RwLock<Vec<Arc<[u8]>>> {
    HOST_SHEET_FONTS.get_or_init(|| RwLock::new(Vec::new()))
}

/// Registers a bundled host TrueType/OpenType font buffer for `xlsx6::render` sheet PDF exports
/// (zero implicit filesystem probes; invoked once by desktop shell font registration).
pub fn register_host_sheet_font(data: Arc<[u8]>) {
    if data.len() < MIN_SFNT_BYTES {
        return;
    }
    if let Ok(mut guard) = host_sheet_fonts_store().write() {
        if !guard
            .iter()
            .any(|existing| existing.as_ptr() == data.as_ptr())
        {
            guard.push(data);
        }
    }
}

/// Builds an isolated [`SharedFontDb`] loaded with all registered bundled host fonts and standard
/// Korean/Latin family aliases (`Noto Sans KR`, `맑은 고딕`, `Malgun Gothic`, `Liberation Sans`).
pub fn host_sheet_font_db() -> SharedFontDb {
    let buffers: Vec<Arc<[u8]>> = host_sheet_fonts_store()
        .read()
        .map(|g| g.clone())
        .unwrap_or_default();
    let refs: Vec<&[u8]> = buffers.iter().map(|b| b.as_ref()).collect();
    let aliases: &[(&str, &str)] = if refs.is_empty() {
        &[]
    } else {
        &[
            ("맑은 고딕", "Noto Sans KR"),
            ("Malgun Gothic", "Noto Sans KR"),
            ("Calibri", "Noto Sans KR"),
            ("Liberation Sans", "Noto Sans KR"),
            ("Arial", "Noto Sans KR"),
        ]
    };
    build_isolated_font_db(&refs, aliases)
}

use crate::{ConsorsOfficeError, OdsUnpacked, SheetStyling};

use super::codec_xlsx::build_xlsx6_workbook;
use super::map_engine_error;

/// Options for Sheet → PDF 1.7 rendering via `xlsx6::render`.
#[derive(Debug, Clone)]
pub struct SheetPdfRenderOptions {
    pub title: String,
    pub compress_streams: bool,
    pub dpi: f64,
    pub print_gridlines: Option<bool>,
}

impl Default for SheetPdfRenderOptions {
    fn default() -> Self {
        Self {
            title: "ConsorsOffice Sheet".to_string(),
            compress_streams: true,
            dpi: 144.0,
            print_gridlines: None,
        }
    }
}

/// Builds an isolated [`SharedFontDb`] from caller-provided TrueType/TTC font buffers and family
/// aliases (e.g. ConsorsOffice bundled Korean Noto Sans KR / Malgun Gothic), performing zero
/// implicit filesystem probes.
pub fn build_isolated_font_db(font_buffers: &[&[u8]], aliases: &[(&str, &str)]) -> SharedFontDb {
    let mut builder = SharedFontDbBuilder::new();
    for buf in font_buffers {
        if buf.starts_with(b"ttcf") {
            let _ = builder.add_font_collection_bytes(buf);
        } else {
            let _ = builder.add_font_bytes(buf.to_vec(), 0);
        }
    }
    for &(alias, target) in aliases {
        let _ = builder.add_family_alias(alias, target);
    }
    builder.build()
}

/// Exports sheets and stylings to a multi-page PDF 1.7 document via `xlsx6::render` using an
/// explicit isolated [`SharedFontDb`].
pub fn export_sheet_pdf_via_xlsx6(
    sheets: &[OdsUnpacked],
    stylings: &[SheetStyling],
    font_db: &SharedFontDb,
    options: &SheetPdfRenderOptions,
) -> Result<Vec<u8>, ConsorsOfficeError> {
    let mut eng = build_xlsx6_workbook(sheets, &[], stylings)?;
    eng.recalculate_all();
    let mut fonts = font_db.to_registry();
    let mut page = RenderPageOptions::new().with_dpi(options.dpi);
    page.print_gridlines = options.print_gridlines;
    let pdf_opts = PdfExportOptions::new()
        .with_page(page)
        .with_embed_truetype_subsets(!font_db.is_empty())
        .with_compress_streams(options.compress_streams)
        .with_document_title(options.title.as_str());
    export_workbook_pdf_with_options(&mut eng, &mut fonts, &pdf_opts).map_err(map_engine_error)
}

/// Renders the first print page of a workbook to PNG bytes via `xlsx6::render` using an isolated
/// [`SharedFontDb`].
pub fn render_workbook_first_page_png(
    sheets: &[OdsUnpacked],
    stylings: &[SheetStyling],
    font_db: &SharedFontDb,
    dpi: f64,
) -> Result<Vec<u8>, ConsorsOfficeError> {
    let mut eng = build_xlsx6_workbook(sheets, &[], stylings)?;
    eng.recalculate_all();
    let mut fonts = font_db.to_registry();
    let page_opts = RenderPageOptions::new().with_dpi(dpi);
    let pages =
        render_workbook_pages(&mut eng, &mut fonts, &page_opts).map_err(map_engine_error)?;
    let first = pages.first().ok_or_else(|| {
        ConsorsOfficeError::CorruptedContainer(
            "렌더링할 스프레드시트 페이지가 없습니다.".to_string(),
        )
    })?;
    Ok(first.to_png_bytes())
}

const MAX_SHEET_PDF_CELLS: u64 = 200_000;

/// Drop-in compatibility entry point for [`crate::encode_sheet_pdf`], validating ConsorsOffice
/// page/print-area/chart/image/note budgets Fail-Closed before exporting PDF 1.7 via `xlsx6::render`
/// using an isolated [`SharedFontDb`].
pub fn encode_sheet_pdf_compat(
    title: &str,
    sheets: &[OdsUnpacked],
    stylings: &[SheetStyling],
    _shown: &[crate::SheetShown],
) -> Result<Vec<u8>, ConsorsOfficeError> {
    if !stylings.iter().all(|s| {
        crate::row_heights_within_bounds(
            &s.row_heights,
            s.default_row_height,
            crate::OoxmlCodec::MAX_XLSX_ROWS,
        )
    }) {
        return Err(ConsorsOfficeError::ResourceBudgetExceeded(
            "PDF 행 높이가 허용 범위를 초과하여 저장할 수 없습니다.".to_string(),
        ));
    }
    crate::sheet_styling::sheet_chart::validate_workbook_charts(stylings)?;
    crate::sheet_styling::sheet_media_notes::validate_workbook_sheet_images(stylings)?;
    crate::sheet_styling::sheet_media_notes::validate_workbook_notes(stylings)?;

    let mut printed_cells = 0u64;
    for st in stylings {
        if let crate::PageScale::Percent(0) = st.page.scale {
            return Err(ConsorsOfficeError::InvalidArgument(
                "인쇄 배율은 0%일 수 없습니다.".to_string(),
            ));
        }
        if let Some(m) = st.page.margins {
            // A4 width is ~8.27 in (8,270 mil); reject absurd margins that leave no printable area.
            let paper_w_mil = if st.page.landscape {
                11_693u32
            } else {
                8_268u32
            };
            let paper_h_mil = if st.page.landscape {
                8_268u32
            } else {
                11_693u32
            };
            if m.left.saturating_add(m.right) >= paper_w_mil
                || m.top.saturating_add(m.bottom) >= paper_h_mil
            {
                return Err(ConsorsOfficeError::InvalidArgument(
                    "페이지 여백이 용지 크기보다 커서 인쇄 영역을 만들 수 없습니다.".to_string(),
                ));
            }
        }
        for b in &st.page.print_area {
            if b.row0 > b.row1 || b.col0 > b.col1 {
                return Err(ConsorsOfficeError::ResourceBudgetExceeded(
                    "인쇄 범위가 올바르지 않아 PDF로 저장할 수 없습니다.".to_string(),
                ));
            }
            let Some(rows) = b.row1.checked_sub(b.row0).and_then(|d| d.checked_add(1)) else {
                return Err(ConsorsOfficeError::ResourceBudgetExceeded(
                    "인쇄 범위가 올바르지 않아 PDF로 저장할 수 없습니다.".to_string(),
                ));
            };
            let Some(cols) = b.col1.checked_sub(b.col0).and_then(|d| d.checked_add(1)) else {
                return Err(ConsorsOfficeError::ResourceBudgetExceeded(
                    "인쇄 범위가 올바르지 않아 PDF로 저장할 수 없습니다.".to_string(),
                ));
            };
            let Some(next) = u64::from(rows)
                .checked_mul(u64::from(cols))
                .and_then(|n| printed_cells.checked_add(n))
            else {
                return Err(ConsorsOfficeError::ResourceBudgetExceeded(
                    "인쇄 범위가 너무 커서 PDF로 저장할 수 없습니다.".to_string(),
                ));
            };
            printed_cells = next;
            if printed_cells > MAX_SHEET_PDF_CELLS {
                return Err(ConsorsOfficeError::ResourceBudgetExceeded(
                    "인쇄 범위가 너무 커서 PDF로 저장할 수 없습니다.".to_string(),
                ));
            }
        }
    }

    let font_db = host_sheet_font_db();
    let opts = SheetPdfRenderOptions {
        title: title.to_string(),
        ..SheetPdfRenderOptions::default()
    };
    export_sheet_pdf_via_xlsx6(sheets, stylings, &font_db, &opts)
}
