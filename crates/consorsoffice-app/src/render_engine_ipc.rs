//! Engine-identical deterministic page rendering IPC handler routed from
//! `convert_document_format` (`action = "render_engine_page"`), preserving `ipc_commands = 16`.
//!
//! Accepts DOC (DOCX/DOTX/DOC/ODT/RTF), SHEET (XLSX/XLSM/XLS/ODS), SLIDE (PPTX/PPSX/POTX/ODP/PPT),
//! HWP (HWPX/HWP/HWTX/HWT), and PAGES documents in Base64, builds a validated [`PageLayerTree`]
//! strictly under `FontResolutionMode::DeterministicBundledOnly`, and returns deterministic SVG,
//! PNG (Base64), `pixelSha256`, `pngSha256`, `svgSha256`, and `layoutLedger` for 100% UI-engine
//! parity across Windows, Linux, and macOS.

use std::fmt::Write as _;

use consorsoffice_formats::font_layer::FontResolutionMode;
use consorsoffice_formats::paint_ir::{
    document_bytes_to_page_layer_tree, render_single_page_png, render_single_page_svg,
    DeterministicRenderOptions, DEFAULT_RENDER_DPI, MAX_RENDER_DPI, MIN_RENDER_DPI,
};
use consorsoffice_formats::{ConsorsOfficeError, DocumentFormat, FormatDetector, StrictJsonValue};

use crate::convert_hwp::{EngineRasterizedPage, ShellWriters};
use crate::ConsorsOfficeIpcRouter;

/// PD-262 maximum decoded source document payload size (64 MiB).
pub(crate) const MAX_RENDER_SOURCE_BYTES: usize = 64 * 1_048_576;
const MAX_RENDER_SOURCE_BASE64_BYTES: usize = MAX_RENDER_SOURCE_BYTES / 3 * 4 + 16;
/// PD-262 maximum 0-based page index accepted by IPC (`PaintIrLimits::default().max_pages - 1`).
pub(crate) const MAX_RENDER_PAGE_INDEX: usize = 4_999;

/// Handles `convert_document_format` with `{"action": "render_engine_page", ...}`.
pub(crate) fn handle_render_engine_page(
    entries: &[(String, StrictJsonValue)],
    writers: ShellWriters<'_>,
) -> Result<String, ConsorsOfficeError> {
    let b64 = ConsorsOfficeIpcRouter::optional_json_str(entries, "sourceBase64")?
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| {
            ConsorsOfficeError::InvalidArgument(
                "render_engine_page 요청에는 sourceBase64가 필요합니다.".to_string(),
            )
        })?;
    if b64.len() > MAX_RENDER_SOURCE_BASE64_BYTES {
        return Err(ConsorsOfficeError::PayloadTooLarge {
            actual: b64.len() / 4 * 3,
            max: MAX_RENDER_SOURCE_BYTES,
        });
    }
    let bytes = ConsorsOfficeIpcRouter::decode_base64(b64).ok_or_else(|| {
        ConsorsOfficeError::InvalidArgument("유효하지 않은 Base64 문서 데이터입니다.".to_string())
    })?;
    if bytes.is_empty() {
        return Err(ConsorsOfficeError::EmptyPayload);
    }
    if bytes.len() > MAX_RENDER_SOURCE_BYTES {
        return Err(ConsorsOfficeError::PayloadTooLarge {
            actual: bytes.len(),
            max: MAX_RENDER_SOURCE_BYTES,
        });
    }

    let page_index = parse_page_index(entries)?;
    let dpi = parse_dpi(entries)?;
    let include_svg = parse_optional_bool(entries, "includeSvg", true)?;
    let include_png = parse_optional_bool(entries, "includePng", true)?;
    let format = resolve_request_format(entries, &bytes)?;
    let doc_id = ConsorsOfficeIpcRouter::optional_json_str(entries, "fileName")?
        .map(str::trim)
        .filter(|s| !s.is_empty() && s.len() <= 200 && !s.chars().any(char::is_control))
        .map(ToString::to_string);

    let tree = document_bytes_to_page_layer_tree(&bytes, format, doc_id)?;
    let page_count = tree.pages.len();
    if page_count == 0 {
        return Err(ConsorsOfficeError::CorruptedContainer(
            "렌더링할 페이지가 존재하지 않습니다.".to_string(),
        ));
    }
    if page_index >= page_count {
        return Err(ConsorsOfficeError::InvalidArgument(format!(
            "요청한 pageIndex({page_index})가 전체 페이지 수({page_count}) 범위를 벗어났습니다."
        )));
    }

    let opts = DeterministicRenderOptions {
        dpi,
        font_mode: FontResolutionMode::DeterministicBundledOnly,
        ..DeterministicRenderOptions::default()
    };

    let use_host_rasterizer = include_png && writers.engine_svg_rasterizer.is_some();
    let rendered_svg = if include_svg || use_host_rasterizer {
        Some(render_single_page_svg(&tree, page_index, &opts)?)
    } else {
        None
    };
    let png_page: Option<EngineRasterizedPage> = if include_png {
        if let Some(rasterizer) = writers.engine_svg_rasterizer {
            let s = rendered_svg.as_ref().expect("svg built for rasterizer");
            Some(
                rasterizer(&s.svg, s.width_pt, s.height_pt, dpi)
                    .map_err(ConsorsOfficeError::CorruptedContainer)?,
            )
        } else {
            let fallback = render_single_page_png(&tree, page_index, &opts)?;
            Some(EngineRasterizedPage {
                png_bytes: fallback.png_bytes,
                width_px: fallback.width_px,
                height_px: fallback.height_px,
                pixel_sha256: fallback.pixel_sha256,
                png_sha256: fallback.png_sha256,
            })
        }
    } else {
        None
    };
    let svg_page = if include_svg { rendered_svg } else { None };
    let ledger = tree.extract_layout_ledger();
    let ledger_json = serde_json::to_string(&ledger).map_err(|e| {
        eprintln!("render engine layout ledger serialize error: {e}");
        ConsorsOfficeError::CorruptedContainer(
            "페이지 배치 정보를 처리하지 못했습니다.".to_string(),
        )
    })?;

    let (width_pt, height_pt) = if let Some(ref s) = svg_page {
        (s.width_pt, s.height_pt)
    } else {
        let mut order: Vec<usize> = (0..tree.pages.len()).collect();
        order.sort_by_key(|&i| (tree.pages[i].page_index, i));
        let p = &tree.pages[order[page_index]];
        (p.width_pt, p.height_pt)
    };

    let extra_cap = svg_page.as_ref().map_or(0, |s| s.svg.len())
        + png_page
            .as_ref()
            .map_or(0, |p| p.png_bytes.len().div_ceil(3) * 4)
        + ledger_json.len()
        + 512;
    let mut out = String::with_capacity(extra_cap);
    out.push_str("{\"status\":\"OK\",\"action\":\"render_engine_page\",\"format\":\"");
    out.push_str(format.extension());
    out.push_str("\",\"fontResolutionMode\":\"deterministic_bundled_only\"");
    let _ = write!(
        out,
        ",\"pageIndex\":{page_index},\"pageCount\":{page_count},\"widthPt\":{width_pt:.2},\"heightPt\":{height_pt:.2},\"dpi\":{dpi:.2}"
    );
    if let Some(ref s) = svg_page {
        out.push_str(",\"svg\":\"");
        ConsorsOfficeIpcRouter::escape_json_into(&mut out, &s.svg);
        out.push_str("\",\"svgSha256\":\"");
        out.push_str(&s.svg_sha256);
        out.push('"');
    } else {
        out.push_str(",\"svg\":null,\"svgSha256\":null");
    }
    if let Some(ref p) = png_page {
        let _ = write!(
            out,
            ",\"widthPx\":{},\"heightPx\":{},\"pngBase64\":\"",
            p.width_px, p.height_px
        );
        consorsoffice_formats::base64_codec::encode_into(&p.png_bytes, &mut out);
        out.push_str("\",\"pngSha256\":\"");
        out.push_str(&p.png_sha256);
        out.push_str("\",\"pixelSha256\":\"");
        out.push_str(&p.pixel_sha256);
        out.push('"');
    } else {
        out.push_str(",\"widthPx\":null,\"heightPx\":null,\"pngBase64\":null,\"pngSha256\":null,\"pixelSha256\":null");
    }
    out.push_str(",\"layoutLedger\":");
    out.push_str(&ledger_json);
    out.push('}');
    Ok(out)
}

fn parse_page_index(entries: &[(String, StrictJsonValue)]) -> Result<usize, ConsorsOfficeError> {
    match StrictJsonValue::get_field(entries, "pageIndex") {
        None | Some(StrictJsonValue::Null) => Ok(0),
        Some(v) => {
            let idx = v.as_u64().ok_or_else(|| {
                ConsorsOfficeError::InvalidArgument(
                    "pageIndex는 0 이상의 정수여야 합니다.".to_string(),
                )
            })?;
            let idx_usize = usize::try_from(idx).map_err(|_| {
                ConsorsOfficeError::ResourceBudgetExceeded(format!(
                    "pageIndex({idx})가 허용 상한({MAX_RENDER_PAGE_INDEX})을 초과했습니다."
                ))
            })?;
            if idx_usize > MAX_RENDER_PAGE_INDEX {
                return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
                    "pageIndex({idx_usize})가 허용 상한({MAX_RENDER_PAGE_INDEX})을 초과했습니다."
                )));
            }
            Ok(idx_usize)
        }
    }
}

fn parse_dpi(entries: &[(String, StrictJsonValue)]) -> Result<f64, ConsorsOfficeError> {
    match StrictJsonValue::get_field(entries, "dpi") {
        None | Some(StrictJsonValue::Null) => Ok(DEFAULT_RENDER_DPI),
        Some(StrictJsonValue::Number(raw)) => {
            let parsed = raw.parse::<f64>().map_err(|_| {
                ConsorsOfficeError::InvalidArgument(format!("유효하지 않은 dpi 값입니다: {raw}"))
            })?;
            if !parsed.is_finite() || !(MIN_RENDER_DPI..=MAX_RENDER_DPI).contains(&parsed) {
                return Err(ConsorsOfficeError::InvalidArgument(format!(
                    "dpi({parsed})가 허용 범위({MIN_RENDER_DPI}..={MAX_RENDER_DPI})를 벗어났습니다."
                )));
            }
            Ok(parsed)
        }
        Some(_) => Err(ConsorsOfficeError::InvalidArgument(
            "dpi는 숫자여야 합니다.".to_string(),
        )),
    }
}

fn parse_optional_bool(
    entries: &[(String, StrictJsonValue)],
    key: &str,
    default: bool,
) -> Result<bool, ConsorsOfficeError> {
    match StrictJsonValue::get_field(entries, key) {
        None | Some(StrictJsonValue::Null) => Ok(default),
        Some(v) => v.as_bool().ok_or_else(|| {
            ConsorsOfficeError::InvalidArgument(format!("'{key}'는 불리언 값이어야 합니다."))
        }),
    }
}

fn resolve_request_format(
    entries: &[(String, StrictJsonValue)],
    bytes: &[u8],
) -> Result<DocumentFormat, ConsorsOfficeError> {
    let explicit = ConsorsOfficeIpcRouter::optional_json_str(entries, "format")?
        .or(ConsorsOfficeIpcRouter::optional_json_str(
            entries,
            "sourceFormat",
        )?)
        .map(str::trim)
        .filter(|s| !s.is_empty());
    if let Some(ext) = explicit {
        return DocumentFormat::from_extension(ext).ok_or_else(|| {
            ConsorsOfficeError::InvalidArgument(format!("지원하지 않는 문서 포맷입니다: {ext}"))
        });
    }
    let file_ext = ConsorsOfficeIpcRouter::optional_json_str(entries, "fileName")?
        .and_then(|name| name.rsplit_once('.').map(|(_, e)| e.trim()))
        .filter(|e| !e.is_empty());
    FormatDetector::detect(bytes, file_ext).map_err(|_| {
        ConsorsOfficeError::InvalidArgument(
            "문서 포맷을 판별할 수 없습니다. format 또는 fileName을 지정해 주세요.".to_string(),
        )
    })
}

#[cfg(test)]
mod tests {
    use consorsoffice_formats::doc_engine::docx_write::pack_docx_rich;
    use consorsoffice_formats::pages_engine::pack_pages;
    use consorsoffice_formats::sheet_engine::oss_backend::{
        write_workbook_xlsx_bytes, OssWorkbookEngine,
    };
    use consorsoffice_formats::slide_engine::pack_pptx;
    use consorsoffice_formats::{
        DocumentFormat, OoxmlPptxPayload, RichBlock, RichDocument, RichParagraph, RichRun,
        UniversalDocumentModel, UniversalFormatConverter,
    };
    use serde_json::Value;

    use crate::ConsorsOfficeIpcRouter;

    fn sample_rich_doc() -> RichDocument {
        RichDocument {
            title: "3OS 렌더링 일치 검증".to_string(),
            blocks: vec![
                RichBlock::Paragraph(Box::new(RichParagraph {
                    runs: vec![RichRun {
                        text: "한글 보고서 제목".to_string(),
                        bold: true,
                        font: Some("Malgun Gothic".to_string()),
                        font_east_asia: Some("맑은 고딕".to_string()),
                        size_half_pt: Some(32),
                        ..RichRun::default()
                    }],
                    ..RichParagraph::default()
                })),
                RichBlock::Paragraph(Box::new(RichParagraph {
                    runs: vec![RichRun {
                        text: "Cross-OS deterministic body text 2026.".to_string(),
                        font: Some("Calibri".to_string()),
                        size_half_pt: Some(22),
                        ..RichRun::default()
                    }],
                    ..RichParagraph::default()
                })),
            ],
            ..RichDocument::default()
        }
    }

    fn sample_xlsx_bytes() -> Vec<u8> {
        let mut engine = OssWorkbookEngine::new_with_sheets(&["요약"]).expect("init sheet");
        engine.set_cell_input(0, 0, 0, "항목").expect("A1");
        engine.set_cell_input(0, 0, 1, "금액").expect("B1");
        engine.set_cell_input(0, 1, 0, "매출").expect("A2");
        engine.set_cell_input(0, 1, 1, "12500").expect("B2");
        engine.set_cell_input(0, 2, 0, "합계").expect("A3");
        engine.set_cell_input(0, 2, 1, "=B2*2").expect("B3");
        engine.evaluate();
        write_workbook_xlsx_bytes(&engine).expect("write xlsx")
    }

    fn sample_pptx_bytes() -> Vec<u8> {
        pack_pptx(&OoxmlPptxPayload {
            title: "경영 브리핑".to_string(),
            slides: vec![(
                "분기 성과 요약".to_string(),
                vec!["매출 성장 18%".to_string(), "3OS 결정적 렌더링".to_string()],
                String::new(),
            )],
            is_slideshow: false,
        })
        .expect("pack pptx")
    }

    fn sample_hwpx_bytes() -> Vec<u8> {
        let model = UniversalDocumentModel {
            title: "기안문".to_string(),
            paragraphs: vec![
                "행정안전부 표준 기안문".to_string(),
                "Windows·Linux·macOS 동일 렌더링 검증".to_string(),
            ],
            tables: vec![vec![
                vec!["구분".to_string(), "상태".to_string()],
                vec!["렌더링".to_string(), "일치".to_string()],
            ]],
            sheet_cells: vec![],
            slides: vec![],
            official_agency: Some("테스트기관".to_string()),
        };
        UniversalFormatConverter::encode(&model, DocumentFormat::Hwpx).expect("encode hwpx")
    }

    #[test]
    fn render_engine_page_ipc_renders_all_five_formats_deterministically() {
        let rich = sample_rich_doc();
        let cases: [(&str, &str, Vec<u8>); 5] = [
            ("docx", "report.docx", pack_docx_rich(&rich).expect("docx")),
            ("xlsx", "budget.xlsx", sample_xlsx_bytes()),
            ("pptx", "deck.pptx", sample_pptx_bytes()),
            ("hwpx", "draft.hwpx", sample_hwpx_bytes()),
            ("pages", "memo.pages", pack_pages(&rich).expect("pages")),
        ];

        for (fmt, file_name, bytes) in cases {
            let b64 = ConsorsOfficeIpcRouter::encode_base64(&bytes);
            let req = format!(
                r#"{{"action":"render_engine_page","format":"{fmt}","fileName":"{file_name}","sourceBase64":"{b64}","pageIndex":0,"dpi":96}}"#
            );
            let resp1 = ConsorsOfficeIpcRouter::dispatch("convert_document_format", &req)
                .unwrap_or_else(|e| panic!("{fmt} render_engine_page failed: {e}"));
            let resp2 = ConsorsOfficeIpcRouter::dispatch("convert_document_format", &req)
                .unwrap_or_else(|e| panic!("{fmt} second run failed: {e}"));
            assert_eq!(resp1, resp2, "{fmt} IPC output must be 100% deterministic");

            let parsed: Value = serde_json::from_str(&resp1).expect("valid JSON response");
            assert_eq!(parsed["status"], "OK");
            assert_eq!(parsed["action"], "render_engine_page");
            assert_eq!(parsed["format"], fmt);
            assert_eq!(parsed["fontResolutionMode"], "deterministic_bundled_only");
            assert!(parsed["pageCount"].as_u64().unwrap_or(0) >= 1);
            assert!(parsed["svg"]
                .as_str()
                .is_some_and(|s| s.starts_with("<svg")));
            assert_eq!(parsed["svgSha256"].as_str().map(str::len), Some(64));
            assert_eq!(parsed["pixelSha256"].as_str().map(str::len), Some(64));
            assert_eq!(parsed["pngSha256"].as_str().map(str::len), Some(64));
            let png_b64 = parsed["pngBase64"].as_str().expect("pngBase64");
            let png_bytes =
                ConsorsOfficeIpcRouter::decode_base64(png_b64).expect("valid png base64");
            assert!(
                png_bytes.starts_with(b"\x89PNG\r\n\x1a\n"),
                "{fmt} PNG signature missing"
            );
            assert!(parsed["layoutLedger"]["page_count"].as_u64().unwrap_or(0) >= 1);
        }
    }

    #[test]
    fn render_engine_page_ipc_enforces_pd262_fail_closed_bounds() {
        let rich = sample_rich_doc();
        let b64 = ConsorsOfficeIpcRouter::encode_base64(&pack_docx_rich(&rich).expect("docx"));

        // Missing sourceBase64.
        assert!(ConsorsOfficeIpcRouter::dispatch(
            "convert_document_format",
            r#"{"action":"render_engine_page","format":"docx"}"#
        )
        .is_err());

        // DPI above 300.0 or <= 0.
        for bad_dpi in ["0", "-96", "301", "9999"] {
            let req = format!(
                r#"{{"action":"render_engine_page","format":"docx","sourceBase64":"{b64}","dpi":{bad_dpi}}}"#
            );
            assert!(
                ConsorsOfficeIpcRouter::dispatch("convert_document_format", &req).is_err(),
                "must reject dpi={bad_dpi}"
            );
        }

        // Out-of-bounds pageIndex (above pageCount and above MAX_RENDER_PAGE_INDEX).
        for bad_page in ["99", "5000", "999999", "-1"] {
            let req = format!(
                r#"{{"action":"render_engine_page","format":"docx","sourceBase64":"{b64}","pageIndex":{bad_page}}}"#
            );
            assert!(
                ConsorsOfficeIpcRouter::dispatch("convert_document_format", &req).is_err(),
                "must reject pageIndex={bad_page}"
            );
        }

        // Invalid Base64.
        assert!(ConsorsOfficeIpcRouter::dispatch(
            "convert_document_format",
            r#"{"action":"render_engine_page","format":"docx","sourceBase64":"!!!not-base64!!!"}"#
        )
        .is_err());
    }

    #[test]
    fn render_engine_page_ipc_delegates_png_rasterization_to_host_callback_and_reuses_svg() {
        use crate::{EngineRasterizedPage, ShellWriters};
        use std::cell::Cell;

        let rich = sample_rich_doc();
        let b64 = ConsorsOfficeIpcRouter::encode_base64(&pack_docx_rich(&rich).expect("docx"));
        let calls = Cell::new(0usize);
        let seen_svg = std::cell::RefCell::new(String::new());
        let stub_png = b"\x89PNG\r\n\x1a\nstub-raster".to_vec();
        let rasterizer = |svg: &str, w_pt: f64, h_pt: f64, dpi: f64| {
            calls.set(calls.get() + 1);
            assert!(svg.starts_with("<svg"));
            assert!(w_pt > 0.0 && h_pt > 0.0 && (dpi - 144.0).abs() < 1e-6);
            *seen_svg.borrow_mut() = svg.to_string();
            Ok(EngineRasterizedPage {
                png_bytes: stub_png.clone(),
                width_px: 1190,
                height_px: 1684,
                pixel_sha256: "a".repeat(64),
                png_sha256: "b".repeat(64),
            })
        };
        let writers = ShellWriters {
            engine_svg_rasterizer: Some(&rasterizer),
            ..ShellWriters::default()
        };

        let req_both = format!(
            r#"{{"action":"render_engine_page","format":"docx","sourceBase64":"{b64}","dpi":144,"includeSvg":true,"includePng":true}}"#
        );
        let resp = ConsorsOfficeIpcRouter::dispatch_for_owner_with_shell_writers(
            "convert_document_format",
            &req_both,
            "",
            writers,
        )
        .expect("host rasterizer response");
        assert_eq!(calls.get(), 1);
        let parsed: Value = serde_json::from_str(&resp).expect("json");
        assert_eq!(parsed["svg"].as_str(), Some(seen_svg.borrow().as_str()));
        assert_eq!(parsed["widthPx"], 1190);
        assert_eq!(parsed["heightPx"], 1684);
        assert_eq!(parsed["pixelSha256"], "a".repeat(64));
        assert_eq!(parsed["pngSha256"], "b".repeat(64));

        // When includeSvg is false, SVG is still built for rasterizer but omitted from JSON.
        let req_png_only = format!(
            r#"{{"action":"render_engine_page","format":"docx","sourceBase64":"{b64}","dpi":144,"includeSvg":false,"includePng":true}}"#
        );
        let resp2 = ConsorsOfficeIpcRouter::dispatch_for_owner_with_shell_writers(
            "convert_document_format",
            &req_png_only,
            "",
            writers,
        )
        .expect("png-only host response");
        assert_eq!(calls.get(), 2);
        let parsed2: Value = serde_json::from_str(&resp2).expect("json2");
        assert!(parsed2["svg"].is_null());
        assert!(parsed2["svgSha256"].is_null());
        assert_eq!(parsed2["widthPx"], 1190);

        // Host rasterizer failure propagates Fail-Closed.
        let fail_raster = |_: &str, _: f64, _: f64, _: f64| Err("host raster refused".to_string());
        let fail_writers = ShellWriters {
            engine_svg_rasterizer: Some(&fail_raster),
            ..ShellWriters::default()
        };
        assert!(
            ConsorsOfficeIpcRouter::dispatch_for_owner_with_shell_writers(
                "convert_document_format",
                &req_both,
                "",
                fail_writers,
            )
            .is_err()
        );
    }
}
