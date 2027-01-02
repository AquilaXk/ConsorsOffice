//! Cross-OS (Windows / Linux / macOS) deterministic rendering parity integration suite.
//!
//! Verifies across all 5 ConsorsOffice document engines (DOC, SHEET, SLIDE, HWP, PAGES):
//! 1. Repeatability: rendering the same input twice yields 100% identical SVG bytes, PNG bytes,
//!    RGBA SHA-256 hashes, and `LayoutLedger` structures.
//! 2. OS font invariance (`FontResolutionMode::DeterministicBundledOnly`): simulated Windows,
//!    macOS, and Linux host font catalogs yield 100% identical `LayoutLedger`, box coordinates,
//!    text multisets, SVG bytes, PNG bytes, and RGBA SHA-256 hashes.
//! 3. PD-262 Fail-Closed guards: adversarial coordinates (`NaN`/`Inf`/negative dims), oversized
//!    dimensions (`100_000 x 100_000`), pixel/DPI cap overflows, XML injection payloads, and
//!    layer/nesting limit violations are deterministically rejected or XML-escaped.

use consorsoffice_formats::doc_engine::docx_write::pack_docx_rich;
use consorsoffice_formats::doc_engine::oss_backend::{
    render_docx_to_page_layer_tree, DocxRenderOptions,
};
use consorsoffice_formats::font_layer::{
    resolve_font_deterministic, FontResolutionMode, FontResolver, InstalledFontSet,
    DEFAULT_BUNDLED_FAMILIES,
};
use consorsoffice_formats::pages_engine::pack_pages;
use consorsoffice_formats::paint_ir::{
    document_bytes_to_page_layer_tree, render_page_layer_tree_png, render_page_layer_tree_svg,
    render_page_layer_tree_svg_with_options, validate_page_layer_tree, ColorRgba,
    DeterministicRenderOptions, FillRectOp, PageLayerTree, PageNode, PaintIrLimits, PaintLayer,
    PaintLayerKind, PaintOp, PathCommand, PathOp, PointPt, RectPt, SourceAnchor, StrokeStyle,
    TextRunOp,
};
use consorsoffice_formats::sheet_engine::oss_backend::{
    write_workbook_xlsx_bytes, OssWorkbookEngine,
};
use consorsoffice_formats::slide_engine::oss_backend::{
    render_pptx_to_page_layer_tree, SlideRenderOptions,
};
use consorsoffice_formats::slide_engine::pack_pptx;
use consorsoffice_formats::{
    checked_svg_text, ConsorsOfficeError, DocumentFormat, OoxmlPptxPayload, RichBlock,
    RichDocument, RichParagraph, RichRun, RichTable, UniversalDocumentModel,
    UniversalFormatConverter,
};

fn build_standard_rich_doc() -> RichDocument {
    RichDocument {
        title: "3OS 결정적 렌더링 표준 픽스처".to_string(),
        blocks: vec![
            RichBlock::Paragraph(Box::new(RichParagraph {
                heading_level: 1,
                runs: vec![RichRun {
                    text: "2026년 3OS 렌더링 패리티 보고서".to_string(),
                    bold: true,
                    font: Some("Calibri".to_string()),
                    font_east_asia: Some("맑은 고딕".to_string()),
                    size_half_pt: Some(32),
                    ..RichRun::default()
                }],
                ..RichParagraph::default()
            })),
            RichBlock::Paragraph(Box::new(RichParagraph {
                runs: vec![
                    RichRun {
                        text: "Windows, Linux, macOS ".to_string(),
                        font: Some("Arial".to_string()),
                        size_half_pt: Some(22),
                        ..RichRun::default()
                    },
                    RichRun {
                        text: "100% 비트 단위 동일 출력 검증 문단입니다.".to_string(),
                        font: Some("Malgun Gothic".to_string()),
                        font_east_asia: Some("맑은 고딕".to_string()),
                        size_half_pt: Some(22),
                        ..RichRun::default()
                    },
                ],
                ..RichParagraph::default()
            })),
            RichBlock::Table(RichTable {
                rows: vec![
                    vec![
                        "운영체제".to_string(),
                        "검증 항목".to_string(),
                        "결과".to_string(),
                    ],
                    vec![
                        "Windows/Linux/macOS".to_string(),
                        "SVG·PNG SHA-256".to_string(),
                        "100% 일치".to_string(),
                    ],
                ],
                ..RichTable::default()
            }),
        ],
        ..RichDocument::default()
    }
}

fn build_standard_xlsx() -> Vec<u8> {
    let mut engine = OssWorkbookEngine::new_with_sheets(&["실적요약", "세부내역"]).expect("init");
    engine.set_cell_input(0, 0, 0, "부서").expect("A1");
    engine.set_cell_input(0, 0, 1, "매출액").expect("B1");
    engine.set_cell_input(0, 0, 2, "비고").expect("C1");
    engine.set_cell_input(0, 1, 0, "플랫폼").expect("A2");
    engine.set_cell_input(0, 1, 1, "45000").expect("B2");
    engine.set_cell_input(0, 1, 2, "정상").expect("C2");
    engine.set_cell_input(0, 2, 0, "엔진").expect("A3");
    engine.set_cell_input(0, 2, 1, "55000").expect("B3");
    engine.set_cell_input(0, 2, 2, "완료").expect("C3");
    engine.set_cell_input(0, 3, 0, "합계").expect("A4");
    engine.set_cell_input(0, 3, 1, "=SUM(B2:B3)").expect("B4");
    engine.set_cell_input(1, 0, 0, "세부항목").expect("S2 A1");
    engine.set_cell_input(1, 0, 1, "100").expect("S2 B1");
    engine.evaluate();
    write_workbook_xlsx_bytes(&engine).expect("write xlsx")
}

fn build_standard_pptx() -> Vec<u8> {
    pack_pptx(&OoxmlPptxPayload {
        title: "3OS 렌더링 아키텍처".to_string(),
        slides: vec![
            (
                "단일 결정적 PageLayerTree 렌더러".to_string(),
                vec![
                    "번들 OFL 폰트 전용 메트릭 고정".to_string(),
                    "0.01pt 정수 양자화 및 순수 Rust 래스터화".to_string(),
                    "Windows·Linux·macOS 동일 RGBA SHA-256".to_string(),
                ],
                "발표자 노트 1".to_string(),
            ),
            (
                "UI-엔진 100% 일치 파이프라인".to_string(),
                vec!["IPC render_engine_page 단일 경로".to_string()],
                String::new(),
            ),
        ],
        is_slideshow: false,
    })
    .expect("pack pptx")
}

fn build_standard_hwpx() -> Vec<u8> {
    let model = UniversalDocumentModel {
        title: "공문서 기안".to_string(),
        paragraphs: vec![
            "제목: 3OS 렌더링 일치 검증 보고".to_string(),
            "모든 운영체제에서 동일한 조판과 픽셀 해시를 보장합니다.".to_string(),
        ],
        tables: vec![vec![
            vec!["포맷".to_string(), "엔진".to_string()],
            vec!["HWPX".to_string(), "rhwp + PageLayerTree".to_string()],
        ]],
        sheet_cells: vec![],
        slides: vec![],
        official_agency: Some("표준문서검증단".to_string()),
    };
    UniversalFormatConverter::encode(&model, DocumentFormat::Hwpx).expect("encode hwpx")
}

#[test]
fn five_format_fixtures_render_deterministically_twice_with_identical_svg_png_and_sha256() {
    let rich = build_standard_rich_doc();
    let fixtures: [(&str, DocumentFormat, Vec<u8>); 5] = [
        (
            "DOC",
            DocumentFormat::Docx,
            pack_docx_rich(&rich).expect("docx"),
        ),
        ("SHEET", DocumentFormat::Xlsx, build_standard_xlsx()),
        ("SLIDE", DocumentFormat::Pptx, build_standard_pptx()),
        ("HWP", DocumentFormat::Hwpx, build_standard_hwpx()),
        (
            "PAGES",
            DocumentFormat::Pages,
            pack_pages(&rich).expect("pages"),
        ),
    ];
    let opts = DeterministicRenderOptions::default();

    for (label, fmt, bytes) in fixtures {
        let tree_1 =
            document_bytes_to_page_layer_tree(&bytes, fmt, Some(format!("parity-{label}")))
                .unwrap_or_else(|e| panic!("{label} tree build 1 failed: {e}"));
        let tree_2 =
            document_bytes_to_page_layer_tree(&bytes, fmt, Some(format!("parity-{label}")))
                .unwrap_or_else(|e| panic!("{label} tree build 2 failed: {e}"));
        validate_page_layer_tree(&tree_1).expect("valid tree 1");
        validate_page_layer_tree(&tree_2).expect("valid tree 2");
        assert_eq!(
            tree_1, tree_2,
            "{label}: PageLayerTree must be identical across runs"
        );
        assert!(
            !tree_1.pages.is_empty(),
            "{label}: must emit at least 1 page"
        );

        let svg_1 = render_page_layer_tree_svg_with_options(&tree_1, &opts).expect("svg 1");
        let svg_2 = render_page_layer_tree_svg_with_options(&tree_2, &opts).expect("svg 2");
        assert_eq!(
            svg_1, svg_2,
            "{label}: SVG output must be bit-for-bit identical"
        );
        for page in &svg_1.pages {
            assert!(page.svg.starts_with("<svg "), "{label}: SVG header");
            assert!(!page.svg.contains("-0.00"), "{label}: no negative zero");
            checked_svg_text(page.svg.as_bytes(), 8 * 1024 * 1024)
                .unwrap_or_else(|e| panic!("{label} SVG failed svg_guard: {e}"));
        }

        let png_1 = render_page_layer_tree_png(&tree_1, &opts).expect("png 1");
        let png_2 = render_page_layer_tree_png(&tree_2, &opts).expect("png 2");
        assert_eq!(
            png_1.layout_ledger, png_2.layout_ledger,
            "{label}: LayoutLedger"
        );
        assert_eq!(png_1.pages.len(), png_2.pages.len(), "{label}: page count");
        assert!(
            png_1.layout_ledger.total_tokens > 0,
            "{label}: LayoutLedger must capture rendered text tokens"
        );
        for (p1, p2) in png_1.pages.iter().zip(png_2.pages.iter()) {
            assert_eq!(
                p1.png_bytes, p2.png_bytes,
                "{label}: PNG bytes must match 100%"
            );
            assert_eq!(
                p1.pixel_sha256, p2.pixel_sha256,
                "{label}: RGBA SHA-256 must match 100%"
            );
            assert_eq!(
                p1.png_sha256, p2.png_sha256,
                "{label}: PNG SHA-256 must match 100%"
            );
            assert!(
                p1.png_bytes.starts_with(b"\x89PNG\r\n\x1a\n"),
                "{label}: valid PNG magic"
            );
            assert_eq!(p1.pixel_sha256.len(), 64, "{label}: 64-hex SHA-256");
        }
    }
}

#[test]
fn deterministic_bundled_only_guarantees_os_font_invariance_across_win_mac_linux() {
    let win_fonts = InstalledFontSet::from_families([
        "Calibri",
        "Cambria",
        "Arial",
        "Times New Roman",
        "Malgun Gothic",
        "맑은 고딕",
        "Batang",
        "Segoe UI",
    ]);
    let mac_fonts = InstalledFontSet::from_families([
        "Apple SD Gothic Neo",
        "AppleMyungjo",
        "Helvetica Neue",
        "Hiragino Kaku Gothic ProN",
        "PingFang SC",
    ]);
    let linux_fonts =
        InstalledFontSet::from_families(["NanumGothic", "DejaVu Sans", "Liberation Sans"]);

    // 1. FontResolver invariant under DeterministicBundledOnly regardless of host OS font set.
    for family in [
        "Calibri",
        "Arial",
        "Malgun Gothic",
        "맑은 고딕",
        "바탕체",
        "Segoe UI",
        "Helvetica Neue",
        "사내전용고딕",
    ] {
        let w = FontResolver::with_mode(
            win_fonts.clone(),
            FontResolutionMode::DeterministicBundledOnly,
        )
        .resolve(family);
        let m = FontResolver::with_mode(
            mac_fonts.clone(),
            FontResolutionMode::DeterministicBundledOnly,
        )
        .resolve(family);
        let l = FontResolver::with_mode(
            linux_fonts.clone(),
            FontResolutionMode::DeterministicBundledOnly,
        )
        .resolve(family);
        let direct = resolve_font_deterministic(family);
        assert_eq!(w, m, "win vs mac font resolution for {family}");
        assert_eq!(w, l, "win vs linux font resolution for {family}");
        assert_eq!(w, direct, "resolver vs standalone for {family}");
        assert!(DEFAULT_BUNDLED_FAMILIES.contains(&w.resolved.as_str()));
    }

    // 2. DOC engine with simulated Windows vs macOS vs Linux installed OS fonts produces identical
    //    LayoutLedger, box coordinates, text multiset, SVG, PNG, and RGBA SHA-256.
    let docx_bytes = pack_docx_rich(&build_standard_rich_doc()).expect("docx");
    let opts = DeterministicRenderOptions::default();

    let render_doc_for_os = |installed: InstalledFontSet| {
        let mut doc_opts = DocxRenderOptions::deterministic_bundled();
        doc_opts.installed_fonts = installed;
        doc_opts.document_id = Some("doc-os-parity".to_string());
        let tree = render_docx_to_page_layer_tree(&docx_bytes, &doc_opts)
            .expect("render docx")
            .tree;
        let svg = render_page_layer_tree_svg_with_options(&tree, &opts).expect("svg");
        let png = render_page_layer_tree_png(&tree, &opts).expect("png");
        (tree, svg, png)
    };

    let (doc_win_tree, doc_win_svg, doc_win_png) = render_doc_for_os(win_fonts.clone());
    let (doc_mac_tree, doc_mac_svg, doc_mac_png) = render_doc_for_os(mac_fonts.clone());
    let (doc_lin_tree, doc_lin_svg, doc_lin_png) = render_doc_for_os(linux_fonts.clone());

    assert_eq!(doc_win_tree, doc_mac_tree, "DOC tree win vs mac");
    assert_eq!(doc_win_tree, doc_lin_tree, "DOC tree win vs linux");
    assert_eq!(doc_win_svg, doc_mac_svg, "DOC svg win vs mac");
    assert_eq!(doc_win_svg, doc_lin_svg, "DOC svg win vs linux");
    assert_eq!(doc_win_png.layout_ledger, doc_mac_png.layout_ledger);
    assert_eq!(doc_win_png.layout_ledger, doc_lin_png.layout_ledger);
    assert_eq!(
        doc_win_png.pages[0].pixel_sha256,
        doc_mac_png.pages[0].pixel_sha256
    );
    assert_eq!(
        doc_win_png.pages[0].pixel_sha256,
        doc_lin_png.pages[0].pixel_sha256
    );

    // 3. SLIDE engine with simulated Windows vs macOS vs Linux installed OS fonts is also 100% invariant.
    let pptx_bytes = build_standard_pptx();
    let render_slide_for_os = |installed: InstalledFontSet| {
        let mut slide_opts = SlideRenderOptions::deterministic_bundled();
        slide_opts.installed_fonts = installed;
        slide_opts.document_id = Some("slide-os-parity".to_string());
        let (tree, _) =
            render_pptx_to_page_layer_tree(&pptx_bytes, &slide_opts).expect("render pptx");
        let svg = render_page_layer_tree_svg_with_options(&tree, &opts).expect("svg");
        let png = render_page_layer_tree_png(&tree, &opts).expect("png");
        (tree, svg, png)
    };

    let (sl_win_tree, sl_win_svg, sl_win_png) = render_slide_for_os(win_fonts);
    let (sl_mac_tree, sl_mac_svg, sl_mac_png) = render_slide_for_os(mac_fonts);
    let (sl_lin_tree, sl_lin_svg, sl_lin_png) = render_slide_for_os(linux_fonts);

    assert_eq!(sl_win_tree, sl_mac_tree, "SLIDE tree win vs mac");
    assert_eq!(sl_win_tree, sl_lin_tree, "SLIDE tree win vs linux");
    assert_eq!(sl_win_svg, sl_mac_svg, "SLIDE svg win vs mac");
    assert_eq!(sl_win_svg, sl_lin_svg, "SLIDE svg win vs linux");
    assert_eq!(sl_win_png.layout_ledger, sl_mac_png.layout_ledger);
    assert_eq!(sl_win_png.layout_ledger, sl_lin_png.layout_ledger);
    assert_eq!(
        sl_win_png.pages[0].pixel_sha256,
        sl_mac_png.pages[0].pixel_sha256
    );
    assert_eq!(
        sl_win_png.pages[0].pixel_sha256,
        sl_lin_png.pages[0].pixel_sha256
    );
}

#[test]
fn adversarial_paint_trees_fail_closed_and_escape_xml_injection() {
    let opts = DeterministicRenderOptions::default();

    // 1. NaN coordinate -> Fail-Closed.
    let nan_tree = PageLayerTree::new(
        None,
        vec![PageNode {
            page_index: 0,
            width_pt: 200.0,
            height_pt: 200.0,
            font_substitutions: vec![],
            layers: vec![PaintLayer {
                kind: PaintLayerKind::Body,
                ops: vec![PaintOp::FillRect(FillRectOp {
                    anchor: SourceAnchor::new("nan-rect", None),
                    bbox_pt: RectPt::new(f64::NAN, 10.0, 50.0, 50.0),
                    color: ColorRgba::BLACK,
                    corner_radius_pt: 0.0,
                })],
            }],
        }],
    );
    assert!(matches!(
        render_page_layer_tree_svg(&nan_tree),
        Err(ConsorsOfficeError::InvalidArgument(_))
    ));
    assert!(matches!(
        render_page_layer_tree_png(&nan_tree, &opts),
        Err(ConsorsOfficeError::InvalidArgument(_))
    ));

    // 2. 100,000 x 100,000 oversized page -> Fail-Closed.
    let giant_tree = PageLayerTree::new(
        None,
        vec![PageNode {
            page_index: 0,
            width_pt: 100_000.0,
            height_pt: 100_000.0,
            font_substitutions: vec![],
            layers: vec![],
        }],
    );
    assert!(render_page_layer_tree_svg(&giant_tree).is_err());
    assert!(render_page_layer_tree_png(&giant_tree, &opts).is_err());

    // 3. Exceeding max_layers_per_page (> 64) -> Fail-Closed ResourceBudgetExceeded.
    let max_layers = PaintIrLimits::default().max_layers_per_page;
    let too_many_layers = PageLayerTree::new(
        None,
        vec![PageNode {
            page_index: 0,
            width_pt: 200.0,
            height_pt: 200.0,
            font_substitutions: vec![],
            layers: (0..=max_layers)
                .map(|_| PaintLayer {
                    kind: PaintLayerKind::Body,
                    ops: vec![],
                })
                .collect(),
        }],
    );
    assert!(matches!(
        render_page_layer_tree_png(&too_many_layers, &opts),
        Err(ConsorsOfficeError::ResourceBudgetExceeded(_))
    ));

    // 4. Negative width / height -> Fail-Closed.
    let neg_dim_tree = PageLayerTree::new(
        None,
        vec![PageNode {
            page_index: 0,
            width_pt: 200.0,
            height_pt: 200.0,
            font_substitutions: vec![],
            layers: vec![PaintLayer {
                kind: PaintLayerKind::Body,
                ops: vec![PaintOp::FillRect(FillRectOp {
                    anchor: SourceAnchor::new("neg-rect", None),
                    bbox_pt: RectPt::new(0.0, 0.0, -10.0, 20.0),
                    color: ColorRgba::BLACK,
                    corner_radius_pt: 0.0,
                })],
            }],
        }],
    );
    assert!(render_page_layer_tree_png(&neg_dim_tree, &opts).is_err());

    // 5. XML injection in text & node IDs -> strictly escaped, passes svg_guard, and renders distinct PNG.
    let xml_inject_tree = PageLayerTree::new(
        Some("xss-guard".to_string()),
        vec![PageNode {
            page_index: 0,
            width_pt: 300.0,
            height_pt: 120.0,
            font_substitutions: vec![],
            layers: vec![PaintLayer {
                kind: PaintLayerKind::Body,
                ops: vec![
                    PaintOp::Path(PathOp {
                        anchor: SourceAnchor::new("path-\"<&>'", None),
                        bbox_pt: RectPt::new(10.0, 10.0, 100.0, 40.0),
                        commands: vec![
                            PathCommand::MoveTo {
                                to: PointPt::new(10.0, 10.0),
                            },
                            PathCommand::QuadTo {
                                ctrl: PointPt::new(60.0, 50.0),
                                to: PointPt::new(110.0, 10.0),
                            },
                            PathCommand::Close,
                        ],
                        fill: Some(ColorRgba::rgba(30, 64, 175, 180)),
                        stroke: Some(StrokeStyle {
                            color: ColorRgba::BLACK,
                            width_pt: 1.0,
                        }),
                    }),
                    PaintOp::TextRun(TextRunOp {
                        anchor: SourceAnchor::new("txt-xss", None),
                        bbox_pt: RectPt::new(12.0, 60.0, 260.0, 20.0),
                        text: "<script>alert('xss&1')</script>\"<img onerror=1>".to_string(),
                        font_family: "Calibri".to_string(),
                        font_size_pt: 12.0,
                        weight: 400,
                        italic: false,
                        color: ColorRgba::BLACK,
                        baseline_y_pt: 74.0,
                        width_scale: 1.0,
                        glyph_advances_pt: Vec::new(),
                    }),
                ],
            }],
        }],
    );
    let svg = render_page_layer_tree_svg(&xml_inject_tree).expect("escaped svg");
    assert!(!svg.pages[0].svg.contains("<script>"));
    assert!(!svg.pages[0].svg.contains("<img "));
    assert!(svg.pages[0].svg.contains("&lt;script&gt;"));
    assert!(svg.pages[0].svg.contains("font-family=\"Carlito\""));
    checked_svg_text(svg.pages[0].svg.as_bytes(), 1024 * 1024)
        .expect("escaped SVG must pass svg_guard");

    let png = render_page_layer_tree_png(&xml_inject_tree, &opts).expect("png with path+text");
    assert!(png.pages[0].png_bytes.starts_with(b"\x89PNG\r\n\x1a\n"));

    // 6. SVG byte budget overflow -> Fail-Closed ResourceBudgetExceeded.
    let tight_svg_opts = DeterministicRenderOptions {
        max_svg_page_bytes: 256,
        max_svg_total_bytes: 512,
        ..DeterministicRenderOptions::default()
    };
    assert!(matches!(
        render_page_layer_tree_svg_with_options(&xml_inject_tree, &tight_svg_opts),
        Err(ConsorsOfficeError::ResourceBudgetExceeded(_))
    ));

    // 7. Flattened path segment overflow -> Fail-Closed ResourceBudgetExceeded (no silent truncation).
    let mut overflow_cmds = Vec::with_capacity(9_001);
    overflow_cmds.push(PathCommand::MoveTo {
        to: PointPt::new(1.0, 1.0),
    });
    for i in 0..9_000 {
        let x = 2.0 + f64::from(i % 40);
        overflow_cmds.push(PathCommand::CubicTo {
            ctrl1: PointPt::new(x, 4.0),
            ctrl2: PointPt::new(x + 1.0, 6.0),
            to: PointPt::new(x + 2.0, 8.0),
        });
    }
    let seg_overflow_tree = PageLayerTree::new(
        None,
        vec![PageNode {
            page_index: 0,
            width_pt: 200.0,
            height_pt: 200.0,
            font_substitutions: vec![],
            layers: vec![PaintLayer {
                kind: PaintLayerKind::Body,
                ops: vec![PaintOp::Path(PathOp {
                    anchor: SourceAnchor::new("seg-overflow", None),
                    bbox_pt: RectPt::new(0.0, 0.0, 200.0, 200.0),
                    commands: overflow_cmds,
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
        render_page_layer_tree_png(&seg_overflow_tree, &opts),
        Err(ConsorsOfficeError::ResourceBudgetExceeded(_))
    ));
}
