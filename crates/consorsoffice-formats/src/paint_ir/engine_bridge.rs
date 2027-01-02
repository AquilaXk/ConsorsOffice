//! Unified 5-format bridge producing deterministic bundled-font [`PageLayerTree`] instances from
//! DOC, SHEET, SLIDE, HWP, and PAGES document bytes.

use crate::doc_engine::docx_write::pack_docx_rich;
use crate::doc_engine::oss_backend::{render_docx_to_page_layer_tree, DocxRenderOptions};
use crate::hwp_engine::hwp_bytes_to_page_layer_tree;
use crate::pages_engine::read_pages;
use crate::sheet_engine::oss_backend::{
    workbook_to_page_layer_tree, OssWorkbookEngine, SheetPaintOptions,
};
use crate::slide_engine::oss_backend::{render_pptx_to_page_layer_tree, SlideRenderOptions};
use crate::slide_engine::pack_pptx;
use crate::{
    ConsorsOfficeError, DecodedContent, DocumentFormat, OoxmlPptxPayload, UniversalFormatConverter,
};

use super::PageLayerTree;

/// Converts raw document bytes of any supported ConsorsOffice format (DOC, SHEET, SLIDE, HWP,
/// PAGES) into a validated, cross-OS deterministic [`PageLayerTree`] using only bundled OFL font
/// metrics (`FontResolutionMode::DeterministicBundledOnly`).
pub fn document_bytes_to_page_layer_tree(
    bytes: &[u8],
    format: DocumentFormat,
    document_id: Option<String>,
) -> Result<PageLayerTree, ConsorsOfficeError> {
    if bytes.is_empty() {
        return Err(ConsorsOfficeError::EmptyPayload);
    }
    match format {
        DocumentFormat::Docx => {
            let mut opts = DocxRenderOptions::deterministic_bundled();
            opts.document_id = document_id;
            Ok(render_docx_to_page_layer_tree(bytes, &opts)?.tree)
        }
        DocumentFormat::Doc | DocumentFormat::Odt | DocumentFormat::Rtf => {
            let decoded = UniversalFormatConverter::decode_rich(bytes, Some(format.extension()))?;
            match decoded.content {
                DecodedContent::Document(rich) => {
                    let docx_bytes = pack_docx_rich(&rich)?;
                    let mut opts = DocxRenderOptions::deterministic_bundled();
                    opts.document_id = document_id;
                    Ok(render_docx_to_page_layer_tree(&docx_bytes, &opts)?.tree)
                }
                _ => Err(ConsorsOfficeError::CorruptedContainer(format!(
                    ".{} 문서를 워드 본문으로 해석하지 못했습니다.",
                    format.extension()
                ))),
            }
        }
        DocumentFormat::Xlsx | DocumentFormat::Xls | DocumentFormat::Ods => {
            let engine = OssWorkbookEngine::from_bytes(bytes)?;
            let opts = SheetPaintOptions {
                document_id,
                ..SheetPaintOptions::default()
            };
            workbook_to_page_layer_tree(&engine, &opts)
        }
        DocumentFormat::Pptx | DocumentFormat::Ppsx => {
            let mut opts = SlideRenderOptions::deterministic_bundled();
            opts.document_id = document_id;
            let (tree, _loss) = render_pptx_to_page_layer_tree(bytes, &opts)?;
            Ok(tree)
        }
        DocumentFormat::Odp | DocumentFormat::Ppt => {
            let decoded = UniversalFormatConverter::decode_rich(bytes, Some(format.extension()))?;
            match decoded.content {
                DecodedContent::Slides(slides) => {
                    let pptx_bytes = pack_pptx(&OoxmlPptxPayload {
                        title: decoded.title,
                        slides,
                        is_slideshow: false,
                    })?;
                    let mut opts = SlideRenderOptions::deterministic_bundled();
                    opts.document_id = document_id;
                    let (tree, _loss) = render_pptx_to_page_layer_tree(&pptx_bytes, &opts)?;
                    Ok(tree)
                }
                _ => Err(ConsorsOfficeError::CorruptedContainer(format!(
                    ".{} 문서를 슬라이드 덱으로 해석하지 못했습니다.",
                    format.extension()
                ))),
            }
        }
        DocumentFormat::Hwpx | DocumentFormat::Hwp | DocumentFormat::Hwtx | DocumentFormat::Hwt => {
            hwp_bytes_to_page_layer_tree(bytes, document_id)
        }
        DocumentFormat::Pages => {
            let (rich, _warnings) = read_pages(bytes)?;
            let docx_bytes = pack_docx_rich(&rich)?;
            let mut opts = DocxRenderOptions::deterministic_bundled();
            opts.document_id = document_id;
            Ok(render_docx_to_page_layer_tree(&docx_bytes, &opts)?.tree)
        }
        other => Err(ConsorsOfficeError::InvalidArgument(format!(
            "엔진 페이지 레이어 렌더링을 지원하지 않는 포맷입니다: .{}",
            other.extension()
        ))),
    }
}
