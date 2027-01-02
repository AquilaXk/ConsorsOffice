//! Sheet-to-PDF 1.7 and PNG raster export backed by `pdf_laid_sheet` (`pdf-writer`) and
//! `oss_backend::paint_ir_adapter` + `image` with an isolated in-memory font registry (zero
//! implicit disk probes).

use std::sync::{Arc, OnceLock, RwLock};

use image::{ImageEncoder, Rgba, RgbaImage};

use crate::paint_ir::PaintOp;
use crate::{ConsorsOfficeError, OdsUnpacked, SheetStyling};

use super::oss_backend::{workbook_to_page_layer_tree, OssWorkbookEngine, SheetPaintOptions};

const MIN_SFNT_BYTES: usize = 12;
const MAX_RASTER_DIM_PX: u32 = 4_096;

static HOST_SHEET_FONTS: OnceLock<RwLock<Vec<Arc<[u8]>>>> = OnceLock::new();

fn host_sheet_fonts_store() -> &'static RwLock<Vec<Arc<[u8]>>> {
    HOST_SHEET_FONTS.get_or_init(|| RwLock::new(Vec::new()))
}

/// Isolated in-memory sheet font database (zero implicit filesystem probes).
#[derive(Debug, Clone, Default)]
pub struct IsolatedSheetFontDb {
    fonts: Vec<Arc<[u8]>>,
    aliases: Vec<(String, String)>,
}

impl IsolatedSheetFontDb {
    pub fn is_empty(&self) -> bool {
        self.fonts.is_empty()
    }

    pub fn font_count(&self) -> usize {
        self.fonts.len()
    }

    pub fn aliases(&self) -> &[(String, String)] {
        &self.aliases
    }
}

/// Registers a bundled host TrueType/OpenType font buffer for sheet PDF exports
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

/// Builds an isolated [`IsolatedSheetFontDb`] loaded with all registered bundled host fonts and
/// standard Korean/Latin family aliases (`Noto Sans KR`, `맑은 고딕`, `Malgun Gothic`, `Liberation Sans`).
pub fn host_sheet_font_db() -> IsolatedSheetFontDb {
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

/// Options for Sheet → PDF 1.7 rendering.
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

/// Builds an isolated [`IsolatedSheetFontDb`] from caller-provided TrueType/TTC font buffers and
/// family aliases, performing zero implicit filesystem probes.
pub fn build_isolated_font_db(
    font_buffers: &[&[u8]],
    aliases: &[(&str, &str)],
) -> IsolatedSheetFontDb {
    let fonts = font_buffers
        .iter()
        .filter(|b| b.len() >= MIN_SFNT_BYTES)
        .map(|b| Arc::<[u8]>::from(*b))
        .collect();
    let alias_list = aliases
        .iter()
        .map(|&(a, t)| (a.to_string(), t.to_string()))
        .collect();
    IsolatedSheetFontDb {
        fonts,
        aliases: alias_list,
    }
}

/// Exports sheets and stylings to a multi-page PDF 1.7 document via our pure-Rust `pdf-writer`
/// sheet layout renderer (`crate::encode_sheet_pdf`).
pub fn export_sheet_pdf(
    sheets: &[OdsUnpacked],
    stylings: &[SheetStyling],
    _font_db: &IsolatedSheetFontDb,
    options: &SheetPdfRenderOptions,
) -> Result<Vec<u8>, ConsorsOfficeError> {
    let mut adjusted_stylings: Vec<SheetStyling> = if stylings.is_empty() {
        vec![SheetStyling::default(); sheets.len().max(1)]
    } else {
        stylings.to_vec()
    };
    if let Some(gridlines) = options.print_gridlines {
        for st in &mut adjusted_stylings {
            st.page.grid_lines = gridlines;
        }
    }
    crate::encode_sheet_pdf(&options.title, sheets, &adjusted_stylings, &[])
}

/// Renders the first print page of a workbook to PNG bytes via `oss_backend::paint_ir_adapter`
/// and `image` (zero implicit disk probes, bounded raster dimensions).
pub fn render_workbook_first_page_png(
    sheets: &[OdsUnpacked],
    _stylings: &[SheetStyling],
    _font_db: &IsolatedSheetFontDb,
    dpi: f64,
) -> Result<Vec<u8>, ConsorsOfficeError> {
    let eff_dpi = if dpi.is_finite() {
        dpi.clamp(36.0, 300.0)
    } else {
        72.0
    };
    let names: Vec<&str> = if sheets.is_empty() {
        vec!["Sheet1"]
    } else {
        sheets.iter().map(|(n, _)| n.as_str()).collect()
    };
    let mut oss = OssWorkbookEngine::new_with_sheets(&names)?;
    for (s_idx, (_, cells)) in sheets.iter().enumerate() {
        for (r, c, raw) in cells {
            if !raw.is_empty() {
                let _ = oss.set_cell_input(s_idx, *r, *c, raw);
            }
        }
    }
    oss.evaluate();
    let tree = workbook_to_page_layer_tree(&oss, &SheetPaintOptions::default())?;
    let first = tree.pages.first().ok_or_else(|| {
        ConsorsOfficeError::CorruptedContainer(
            "렌더링할 스프레드시트 페이지가 없습니다.".to_string(),
        )
    })?;
    let scale = eff_dpi / 72.0;
    let w_px = ((first.width_pt * scale).round() as u32).clamp(1, MAX_RASTER_DIM_PX);
    let h_px = ((first.height_pt * scale).round() as u32).clamp(1, MAX_RASTER_DIM_PX);

    let mut img = RgbaImage::from_pixel(w_px, h_px, Rgba([255, 255, 255, 255]));
    for layer in &first.layers {
        for op in &layer.ops {
            match op {
                PaintOp::FillRect(op) => {
                    let c = Rgba([op.color.r, op.color.g, op.color.b, op.color.a]);
                    let x0 = ((op.bbox_pt.x * scale).floor().max(0.0) as u32).min(w_px);
                    let y0 = ((op.bbox_pt.y * scale).floor().max(0.0) as u32).min(h_px);
                    let x1 = (((op.bbox_pt.x + op.bbox_pt.width) * scale).ceil().max(0.0) as u32)
                        .min(w_px);
                    let y1 = (((op.bbox_pt.y + op.bbox_pt.height) * scale).ceil().max(0.0) as u32)
                        .min(h_px);
                    for y in y0..y1 {
                        for x in x0..x1 {
                            img.put_pixel(x, y, c);
                        }
                    }
                }
                PaintOp::StrokeRect(op) => {
                    let c = Rgba([op.color.r, op.color.g, op.color.b, op.color.a]);
                    let x0 = ((op.bbox_pt.x * scale).floor().max(0.0) as u32)
                        .min(w_px.saturating_sub(1));
                    let y0 = ((op.bbox_pt.y * scale).floor().max(0.0) as u32)
                        .min(h_px.saturating_sub(1));
                    let x1 = (((op.bbox_pt.x + op.bbox_pt.width) * scale).ceil().max(0.0) as u32)
                        .min(w_px.saturating_sub(1));
                    let y1 = (((op.bbox_pt.y + op.bbox_pt.height) * scale).ceil().max(0.0) as u32)
                        .min(h_px.saturating_sub(1));
                    for x in x0..=x1 {
                        img.put_pixel(x, y0, c);
                        img.put_pixel(x, y1, c);
                    }
                    for y in y0..=y1 {
                        img.put_pixel(x0, y, c);
                        img.put_pixel(x1, y, c);
                    }
                }
                PaintOp::TextRun(op) if !op.text.is_empty() => {
                    // Draw a subtle deterministic ink indicator inside the text bbox when rasterizing
                    // without a system font probe.
                    let c = Rgba([op.color.r, op.color.g, op.color.b, op.color.a]);
                    let x0 = ((op.bbox_pt.x * scale).floor().max(0.0) as u32).min(w_px);
                    let y0 = ((op.bbox_pt.y * scale).floor().max(0.0) as u32).min(h_px);
                    let bar_w = ((op.text.chars().count() as f64 * 5.0 * scale) as u32)
                        .min(((op.bbox_pt.width * scale) as u32).max(1));
                    let bar_h = ((op.font_size_pt * 0.6 * scale) as u32).clamp(1, 8);
                    let x1 = x0.saturating_add(bar_w).min(w_px);
                    let y1 = y0.saturating_add(bar_h).min(h_px);
                    for y in y0..y1 {
                        for x in x0..x1 {
                            img.put_pixel(x, y, c);
                        }
                    }
                }
                _ => {}
            }
        }
    }

    let mut png_bytes = Vec::new();
    let encoder = image::codecs::png::PngEncoder::new(&mut png_bytes);
    encoder
        .write_image(&img, w_px, h_px, image::ExtendedColorType::Rgba8)
        .map_err(|e| {
            ConsorsOfficeError::CorruptedContainer(format!("시트 PNG 인코딩 실패: {e}"))
        })?;
    Ok(png_bytes)
}

const MAX_SHEET_PDF_CELLS: u64 = 200_000;

/// Drop-in compatibility entry point for [`crate::encode_sheet_pdf`], validating ConsorsOffice
/// page/print-area/chart/image/note budgets Fail-Closed before exporting PDF 1.7.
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
    export_sheet_pdf(sheets, stylings, &font_db, &opts)
}
