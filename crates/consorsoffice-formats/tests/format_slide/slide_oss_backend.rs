//! Step 6 PPTX open-source backend integration suite across all 10 oracle corpus presentations
//! (`pptx-01`..`pptx-10`), structural editing round-trips, and Fail-Closed adversarial inputs.

use std::collections::{BTreeMap, HashMap};
use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};

use consorsoffice_formats::paint_ir::{extract_layout_ledger, PaintLayerKind, PaintOp, RectPt};
use consorsoffice_formats::slide_engine::oss_backend::{
    open_pptx_oss, render_pptx_to_page_layer_tree, render_presentation_to_page_layer_tree,
    FillSpec, OssPresentation, SlideElement, SlideFeatureLossReport, SlideModel,
    SlideRenderOptions, SlideUnsupportedFeatureKind, TableCellBorders, TableCellModel, TableModel,
    TableRowModel, DEFAULT_SLIDE_HEIGHT_EMU, DEFAULT_SLIDE_WIDTH_EMU,
};
use consorsoffice_formats::{ConsorsOfficeError, ZipArchiveCodec};
use quick_xml::events::Event;
use quick_xml::Reader;
use serde::Deserialize;

#[derive(Debug, Deserialize)]
struct OracleManifest {
    documents: Vec<OracleDocument>,
}

#[derive(Debug, Deserialize)]
struct OracleDocument {
    id: String,
    format: String,
    path: String,
}

fn repo_root() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .and_then(Path::parent)
        .expect("workspace root")
        .to_path_buf()
}

fn load_pptx_manifest_entries() -> Vec<OracleDocument> {
    let manifest_path = repo_root().join("fixtures/engine-oracle/manifest.json");
    let raw = fs::read_to_string(&manifest_path).expect("read oracle manifest.json");
    let parsed: OracleManifest = serde_json::from_str(&raw).expect("parse oracle manifest.json");
    parsed
        .documents
        .into_iter()
        .filter(|d| d.format == "pptx")
        .collect()
}

/// Independent ground-truth extractor reading `ppt/presentation.xml`, `presentation.xml.rels`,
/// and every slide XML directly via `zip` + `quick-xml` (zero `oss_backend` code shared).
fn extract_ground_truth_slide_stats(bytes: &[u8]) -> (usize, (i64, i64), BTreeMap<String, usize>) {
    let mut archive = zip::ZipArchive::new(std::io::Cursor::new(bytes)).expect("open zip");
    let mut read_str = |path: &str| -> String {
        let mut f = archive.by_name(path).expect("missing zip entry");
        let mut buf = String::new();
        f.read_to_string(&mut buf).expect("read utf8");
        buf
    };

    let pres_xml = read_str("ppt/presentation.xml");
    let rels_xml = read_str("ppt/_rels/presentation.xml.rels");

    // Map rId -> target path from presentation.xml.rels.
    let mut rel_targets: HashMap<String, String> = HashMap::new();
    let mut r_reader = Reader::from_str(&rels_xml);
    r_reader.config_mut().check_end_names = false;
    loop {
        match r_reader.read_event().expect("parse rels") {
            Event::Start(e) | Event::Empty(e) if e.local_name().as_ref() == "Relationship" => {
                let mut id = None;
                let mut target = None;
                for attr in e.attributes().flatten() {
                    match attr.key.as_ref() {
                        "Id" => id = Some(attr.value.into_owned()),
                        "Target" => target = Some(attr.value.into_owned()),
                        _ => {}
                    }
                }
                if let (Some(id), Some(target)) = (id, target) {
                    let norm = if let Some(stripped) = target.strip_prefix('/') {
                        stripped.to_string()
                    } else {
                        format!("ppt/{}", target.trim_start_matches("./"))
                    };
                    rel_targets.insert(id, norm);
                }
            }
            Event::Eof => break,
            _ => {}
        }
    }

    // Read <p:sldSz> and ordered <p:sldId r:id="..."/>.
    let mut slide_paths = Vec::new();
    let mut sld_cx = 9_144_000_i64;
    let mut sld_cy = 6_858_000_i64;
    let mut p_reader = Reader::from_str(&pres_xml);
    p_reader.config_mut().check_end_names = false;
    loop {
        match p_reader.read_event().expect("parse presentation.xml") {
            Event::Start(e) | Event::Empty(e) => match e.local_name().as_ref() {
                "sldSz" => {
                    for attr in e.attributes().flatten() {
                        match attr.key.as_ref() {
                            "cx" => {
                                sld_cx = attr.value.parse().unwrap_or(sld_cx);
                            }
                            "cy" => {
                                sld_cy = attr.value.parse().unwrap_or(sld_cy);
                            }
                            _ => {}
                        }
                    }
                }
                "sldId" => {
                    for attr in e.attributes().flatten() {
                        if attr.key.as_ref() == "r:id" {
                            let rid = attr.value.into_owned();
                            let target = rel_targets
                                .get(&rid)
                                .expect("slide rId must exist in presentation.xml.rels");
                            slide_paths.push(target.clone());
                        }
                    }
                }
                _ => {}
            },
            Event::Eof => break,
            _ => {}
        }
    }

    // Collect every whitespace-separated token from every <a:t> inside every slide XML.
    let mut tokens: BTreeMap<String, usize> = BTreeMap::new();
    for slide_path in &slide_paths {
        let s_xml = read_str(slide_path);
        let mut s_reader = Reader::from_str(&s_xml);
        s_reader.config_mut().check_end_names = false;
        let mut in_a_t = false;
        let mut current = String::new();
        loop {
            match s_reader.read_event().expect("parse slide xml") {
                Event::Start(e) if e.name().as_ref() == "a:t" => {
                    in_a_t = true;
                    current.clear();
                }
                Event::End(e) if e.name().as_ref() == "a:t" => {
                    if in_a_t {
                        for tok in current.split_whitespace() {
                            *tokens.entry(tok.to_string()).or_insert(0) += 1;
                        }
                        in_a_t = false;
                    }
                }
                Event::Text(t) if in_a_t => {
                    current.push_str(t.as_ref());
                }
                Event::GeneralRef(r) if in_a_t => {
                    let raw: &str = r.as_ref();
                    match raw {
                        "amp" => current.push('&'),
                        "lt" => current.push('<'),
                        "gt" => current.push('>'),
                        "quot" => current.push('"'),
                        "apos" => current.push('\''),
                        other => {
                            if let Some(hex) = other.strip_prefix("#x") {
                                if let Ok(cp) = u32::from_str_radix(hex, 16) {
                                    if let Some(ch) = char::from_u32(cp) {
                                        current.push(ch);
                                    }
                                }
                            } else if let Some(dec) = other.strip_prefix('#') {
                                if let Ok(cp) = dec.parse::<u32>() {
                                    if let Some(ch) = char::from_u32(cp) {
                                        current.push(ch);
                                    }
                                }
                            }
                        }
                    }
                }
                Event::Eof => break,
                _ => {}
            }
        }
    }

    (slide_paths.len(), (sld_cx, sld_cy), tokens)
}

#[test]
fn oracle_corpus_all_10_pptx_slide_count_and_100_percent_lossless_text_fidelity() {
    let entries = load_pptx_manifest_entries();
    assert_eq!(
        entries.len(),
        10,
        "oracle manifest must contain 10 PPTX files"
    );

    let expected_slide_counts: HashMap<&str, usize> = HashMap::from([
        ("pptx-01", 4),
        ("pptx-02", 2),
        ("pptx-03", 10),
        ("pptx-04", 1),
        ("pptx-05", 1),
        ("pptx-06", 1),
        ("pptx-07", 1),
        ("pptx-08", 1),
        ("pptx-09", 2),
        ("pptx-10", 3),
    ]);

    let root = repo_root();
    let mut total_slides_verified = 0usize;
    let mut total_tokens_verified = 0usize;

    for doc in &entries {
        let full_path = root.join(&doc.path);
        let bytes = fs::read(&full_path)
            .unwrap_or_else(|e| panic!("failed reading {} ({}): {e}", doc.id, full_path.display()));
        let (gt_slides, (gt_cx, gt_cy), gt_tokens) = extract_ground_truth_slide_stats(&bytes);
        assert_eq!(
            gt_slides,
            expected_slide_counts[doc.id.as_str()],
            "{}: ground-truth slide count mismatch",
            doc.id
        );

        let options = SlideRenderOptions {
            document_id: Some(doc.id.clone()),
            ..SlideRenderOptions::default()
        };
        let (tree, _loss) = render_pptx_to_page_layer_tree(&bytes, &options)
            .unwrap_or_else(|e| panic!("{} failed OSS PPTX render: {e}", doc.id));
        tree.validate()
            .unwrap_or_else(|e| panic!("{} failed PageLayerTree validate: {e}", doc.id));

        // 100% slide count accuracy.
        assert_eq!(
            tree.pages.len(),
            gt_slides,
            "{}: PageLayerTree page count mismatch",
            doc.id
        );
        total_slides_verified += tree.pages.len();

        // Exact EMU -> pt slide dimensions.
        let expected_w = gt_cx as f64 / 12_700.0;
        let expected_h = gt_cy as f64 / 12_700.0;
        for (idx, page) in tree.pages.iter().enumerate() {
            assert_eq!(page.page_index, idx as u32);
            assert!(
                (page.width_pt - expected_w).abs() < 1e-6,
                "{}: slide {idx} width {} != {expected_w}",
                doc.id,
                page.width_pt
            );
            assert!(
                (page.height_pt - expected_h).abs() < 1e-6,
                "{}: slide {idx} height {} != {expected_h}",
                doc.id,
                page.height_pt
            );
            // Every draw/text/push op carries mandatory non-empty SourceAnchor + valid RectPt.
            for layer in &page.layers {
                for op in &layer.ops {
                    if let Some(anchor) = op.anchor() {
                        assert!(!anchor.source_node_id.trim().is_empty());
                    }
                    if let Some(bbox) = op.bbox_pt() {
                        assert!(bbox.is_valid(), "{}: invalid bbox {:?}", doc.id, bbox);
                    }
                }
            }
        }

        // 100% lossless text fidelity: build multiset from slide-owned LayoutLedger rows.
        let ledger = extract_layout_ledger(&tree);
        assert_eq!(ledger.page_count, gt_slides);
        let mut slide_owned_multiset: BTreeMap<String, usize> = BTreeMap::new();
        for row in &ledger.rows {
            if row.source_node_id.contains(":master:") || row.source_node_id.contains(":layout:") {
                continue;
            }
            for tok in row.text.split_whitespace() {
                *slide_owned_multiset.entry(tok.to_string()).or_insert(0) += 1;
            }
        }
        assert_eq!(
            slide_owned_multiset, gt_tokens,
            "{}: slide-owned LayoutLedger text multiset diverged from slide XML <a:t> tokens",
            doc.id
        );

        // Also confirm full ledger multiset drops zero tokens (superset when master/layout text exists).
        for (tok, expected_count) in &gt_tokens {
            let actual = ledger.text_multiset.get(tok).copied().unwrap_or(0);
            assert!(
                actual >= *expected_count,
                "{}: token {:?} dropped (actual={actual}, expected>={expected_count})",
                doc.id,
                tok
            );
            total_tokens_verified += *expected_count;
        }
    }

    assert_eq!(
        total_slides_verified, 26,
        "10 corpus PPTX total slides = 26"
    );
    assert!(
        total_tokens_verified > 200,
        "expected substantial token count across 10 PPTX corpus, got {total_tokens_verified}"
    );
}

#[test]
fn oracle_corpus_korean_table_group_gradient_image_and_font_substitution() {
    let root = repo_root();

    // pptx-01: Korean multi-slide theme (`Carlito` + `맑은 고딕` -> `Noto Sans KR` badge).
    let p01_bytes =
        fs::read(root.join("fixtures/engine-oracle/corpus/pptx/pptx-01-kr-multislide-theme.pptx"))
            .expect("read pptx-01");
    let (p01_tree, p01_loss) =
        render_pptx_to_page_layer_tree(&p01_bytes, &SlideRenderOptions::default())
            .expect("render pptx-01");
    assert_eq!(p01_tree.pages.len(), 4);
    assert!(!p01_loss.has_loss());
    assert!(
        p01_tree.pages[0]
            .font_substitutions
            .iter()
            .any(|s| s.requested == "맑은 고딕" && s.resolved == "Noto Sans KR"),
        "pptx-01 slide 1 must record 맑은 고딕 -> Noto Sans KR font substitution badge: {:?}",
        p01_tree.pages[0].font_substitutions
    );

    // pptx-02: Linear gradient, 3-col merged table (`gridSpan=3`), group shape affine mapping, PNG image.
    let p02_bytes =
        fs::read(root.join("fixtures/engine-oracle/corpus/pptx/pptx-02-kr-table-image-grad.pptx"))
            .expect("read pptx-02");
    let (p02_tree, p02_loss) =
        render_pptx_to_page_layer_tree(&p02_bytes, &SlideRenderOptions::default())
            .expect("render pptx-02");
    assert_eq!(p02_tree.pages.len(), 2);
    assert!(!p02_loss.has_loss());

    // Slide 0: gradient fill bands + Table layer with merged header cell.
    let s0_body = p02_tree.pages[0]
        .layers
        .iter()
        .find(|l| l.kind == PaintLayerKind::Body)
        .expect("pptx-02 slide 0 body");
    let grad_bands = s0_body
        .ops
        .iter()
        .filter(|op| matches!(op, PaintOp::FillRect(f) if f.anchor.source_node_id.contains(":g")))
        .count();
    assert!(
        grad_bands >= 2,
        "expected gradient FillRect bands on slide 0"
    );

    let s0_table = p02_tree.pages[0]
        .layers
        .iter()
        .find(|l| l.kind == PaintLayerKind::Table)
        .expect("pptx-02 slide 0 table layer");
    let merged_header = s0_table
        .ops
        .iter()
        .find_map(|op| match op {
            PaintOp::FillRect(f) if f.anchor.source_node_id.ends_with(":r0c0") => Some(f),
            _ => None,
        })
        .expect("merged header cell fill");
    assert!(
        merged_header.bbox_pt.width > 800.0,
        "gridSpan=3 header should span full table width (~888 pt), got {}",
        merged_header.bbox_pt.width
    );

    // Slide 1: GroupPush/GroupPop + affine-mapped BoxA/BoxB + ImageRefOp for embedded PNG.
    let s1_body = p02_tree.pages[1]
        .layers
        .iter()
        .find(|l| l.kind == PaintLayerKind::Body)
        .expect("pptx-02 slide 1 body");
    assert!(
        s1_body
            .ops
            .iter()
            .any(|op| matches!(op, PaintOp::GroupPush(_))),
        "pptx-02 slide 1 must emit GroupPush"
    );
    let box_b_fill = s1_body
        .ops
        .iter()
        .find_map(|op| match op {
            PaintOp::FillRect(f) if f.anchor.source_node_id.contains(":sp:4_") => Some(f),
            _ => None,
        })
        .expect("BoxB fill rect");
    // Group y = 914400 EMU = 72 pt; BoxB local y = 2000000 EMU = 157.48 pt -> mapped y = 229.48 pt.
    assert!(
        (box_b_fill.bbox_pt.y - (72.0 + 2_000_000.0 / 12_700.0)).abs() < 1e-3,
        "BoxB mapped y mismatch: {}",
        box_b_fill.bbox_pt.y
    );

    let s1_float = p02_tree.pages[1]
        .layers
        .iter()
        .find(|l| l.kind == PaintLayerKind::Float)
        .expect("pptx-02 slide 1 float layer");
    let img = s1_float
        .ops
        .iter()
        .find_map(|op| match op {
            PaintOp::ImageRef(i) => Some(i),
            _ => None,
        })
        .expect("pptx-02 slide 1 ImageRefOp");
    assert!(img.resource_id.ends_with(".png"));
    assert!(img.natural_width_px >= 1 && img.natural_height_px >= 1);
}

#[test]
fn oracle_corpus_pptx09_inherits_master_footer_bbox_and_layout_shape_text() {
    let bytes = fs::read(repo_root().join("fixtures/real-corpus/pptx/pptx-026.pptx"))
        .expect("read pptx-09");
    let (tree, loss) = render_pptx_to_page_layer_tree(&bytes, &SlideRenderOptions::default())
        .expect("render pptx-09");
    assert_eq!(tree.pages.len(), 2);
    assert!(!loss.has_loss());

    let ledger = extract_layout_ledger(&tree);

    // Slide 2 footer placeholder inherits non-zero bbox from slideMaster1.xml and renders in HeaderFooter.
    let footer_row = ledger
        .rows
        .iter()
        .find(|r| r.page_index == 1 && r.text.contains("Footer from the master slide"))
        .expect("pptx-09 slide 2 footer text must appear in LayoutLedger");
    assert_eq!(footer_row.layer_kind, PaintLayerKind::HeaderFooter);
    assert!(
        footer_row.bbox_pt.y > 400.0,
        "master footer placeholder should inherit bottom-of-slide y coordinate, got {}",
        footer_row.bbox_pt.y
    );

    // Both slides inherit the layout non-placeholder shape text "This text comes from the Master Slide".
    for page_idx in 0..2u32 {
        let inherited = ledger.rows.iter().find(|r| {
            r.page_index == page_idx
                && r.layer_kind == PaintLayerKind::HeaderFooter
                && r.text.contains("This text comes from the Master Slide")
        });
        assert!(
            inherited.is_some(),
            "pptx-09 slide {page_idx} must inherit layout non-placeholder master text"
        );
    }
}

#[test]
fn oracle_corpus_chart_and_animation_feature_loss_warnings_reported_explicitly() {
    let root = repo_root();

    // pptx-04 (bar chart), pptx-05 (radar chart), pptx-06 (chart).
    for (id, rel_path) in [
        ("pptx-04", "fixtures/real-corpus/pptx/pptx-024.pptx"),
        ("pptx-05", "fixtures/real-corpus/pptx/pptx-023.pptx"),
        ("pptx-06", "fixtures/real-corpus/pptx/pptx-029.pptx"),
    ] {
        let bytes = fs::read(root.join(rel_path)).expect("read chart pptx");
        let (tree, loss) = render_pptx_to_page_layer_tree(&bytes, &SlideRenderOptions::default())
            .unwrap_or_else(|e| panic!("{id} render failed: {e}"));
        assert_eq!(tree.pages.len(), 1);
        assert!(loss.has_loss(), "{id}: must report feature loss");
        assert!(
            loss.charts_count >= 1,
            "{id}: expected charts_count >= 1, got {}",
            loss.charts_count
        );
        assert!(
            loss.unsupported_features
                .iter()
                .any(|f| f.kind == SlideUnsupportedFeatureKind::Chart),
            "{id}: unsupported_features must contain Chart"
        );
        assert!(
            !loss.warnings.is_empty(),
            "{id}: warnings must be non-empty"
        );
    }

    // pptx-07 (animation p:timing + blipFill image on AutoShape).
    let p07_bytes =
        fs::read(root.join("fixtures/real-corpus/pptx/pptx-025.pptx")).expect("read pptx-07");
    let (p07_tree, p07_loss) =
        render_pptx_to_page_layer_tree(&p07_bytes, &SlideRenderOptions::default())
            .expect("render pptx-07");
    assert_eq!(p07_tree.pages.len(), 1);
    assert!(p07_loss.has_loss());
    assert!(
        p07_loss.animations_count >= 1,
        "pptx-07 must report p:timing animation loss"
    );
    assert!(p07_loss
        .unsupported_features
        .iter()
        .any(|f| f.kind == SlideUnsupportedFeatureKind::Animation));
    assert!(!p07_loss.warnings.is_empty());

    // Confirm AutoShape blipFill image was emitted on pptx-07 slide 0.
    let has_blip_img = p07_tree.pages[0]
        .layers
        .iter()
        .flat_map(|l| l.ops.iter())
        .any(|op| matches!(op, PaintOp::ImageRef(_)));
    assert!(
        has_blip_img,
        "pptx-07 AutoShape blipFill must emit ImageRefOp"
    );
}

#[test]
fn structural_editing_text_update_shape_move_and_slide_reorder_roundtrip() {
    let bytes = fs::read(
        repo_root().join("fixtures/engine-oracle/corpus/pptx/pptx-01-kr-multislide-theme.pptx"),
    )
    .expect("read pptx-01");
    let mut pres = open_pptx_oss(&bytes).expect("open pptx-01");
    assert_eq!(pres.slide_count(), 4);

    // Locate first shape & first text run on slide 0, plus original slide 3 first text.
    let (shape_id, run_id, orig_slide0_text) = match &pres.slides[0].elements[0] {
        SlideElement::Shape(sp) => (
            sp.source_node_id.clone(),
            sp.paragraphs[0].runs[0].source_node_id.clone(),
            sp.paragraphs[0].runs[0].text.clone(),
        ),
        other => panic!("expected shape on slide 0, got {other:?}"),
    };
    let orig_slide3_text = match &pres.slides[3].elements[0] {
        SlideElement::Shape(sp) => sp.paragraphs[0].runs[0].text.clone(),
        other => panic!("expected shape on slide 3, got {other:?}"),
    };
    assert_ne!(orig_slide0_text, orig_slide3_text);

    // 1. Update text run by source_node_id.
    pres.update_text_run(&run_id, "편집된 한국어 슬라이드 제목")
        .expect("update text run");

    // 2. Move/resize shape bbox.
    let new_box = RectPt::new(100.0, 80.0, 500.0, 90.0);
    pres.set_element_bbox(&shape_id, new_box)
        .expect("set shape bbox");
    pres.move_element_by(&shape_id, 12.5, -5.0)
        .expect("move shape");

    // 3. Reorder slides (reverse order [3, 2, 1, 0]).
    pres.reorder_slides(&[3, 2, 1, 0]).expect("reorder slides");

    let tree = render_presentation_to_page_layer_tree(&pres, &SlideRenderOptions::default())
        .expect("re-emit edited PageLayerTree");
    tree.validate().expect("edited tree must validate");
    assert_eq!(tree.pages.len(), 4);

    let ledger = extract_layout_ledger(&tree);
    // Original slide 3 is now page 0.
    assert!(
        ledger
            .rows
            .iter()
            .any(|r| r.page_index == 0 && r.text == orig_slide3_text),
        "reordered page 0 must hold original slide 3 text"
    );
    // Original slide 0 (with edited title & moved bbox) is now page 3.
    let edited_row = ledger
        .rows
        .iter()
        .find(|r| r.page_index == 3 && r.source_node_id == run_id)
        .expect("edited run must appear on page 3");
    assert_eq!(edited_row.text, "편집된 한국어 슬라이드 제목");
    assert!(
        (edited_row.bbox_pt.x - (112.5 + 4.0)).abs() < 1e-3,
        "edited run should inherit moved shape x=112.5 + pad 4.0, got {}",
        edited_row.bbox_pt.x
    );
    assert!(
        (edited_row.bbox_pt.y - (75.0 + 3.0)).abs() < 1e-3,
        "edited run should inherit moved shape y=75.0 + pad 3.0, got {}",
        edited_row.bbox_pt.y
    );

    // Invalid edits fail closed.
    assert!(matches!(
        pres.update_text_run("nonexistent:id", "x"),
        Err(ConsorsOfficeError::InvalidArgument(_))
    ));
    assert!(matches!(
        pres.set_element_bbox(&shape_id, RectPt::new(f64::NAN, 0.0, 10.0, 10.0)),
        Err(ConsorsOfficeError::InvalidArgument(_))
    ));
    assert!(matches!(
        pres.move_element_by(&shape_id, 2_000_000.0, 0.0),
        Err(ConsorsOfficeError::InvalidArgument(_))
    ));
    assert!(matches!(
        pres.move_element_by("   ", 1.0, 1.0),
        Err(ConsorsOfficeError::InvalidArgument(_))
    ));
    assert!(matches!(
        pres.reorder_slides(&[0, 0, 1, 2]),
        Err(ConsorsOfficeError::InvalidArgument(_))
    ));
    assert!(matches!(
        pres.reorder_slides(&[0, 1]),
        Err(ConsorsOfficeError::InvalidArgument(_))
    ));
}

#[test]
fn adversarial_malformed_zip_xxe_group_depth_and_missing_rels_fail_closed() {
    // 1. Empty payload.
    assert!(matches!(
        open_pptx_oss(&[]),
        Err(ConsorsOfficeError::EmptyPayload)
    ));

    // 2. Non-ZIP garbage.
    assert!(matches!(
        open_pptx_oss(b"NOT_A_ZIP_CONTAINER"),
        Err(ConsorsOfficeError::SignatureMismatch { .. })
    ));

    // 3. Truncated / corrupted ZIP.
    assert!(matches!(
        open_pptx_oss(&[0x50, 0x4B, 0x03, 0x04, 0x00, 0x00]),
        Err(ConsorsOfficeError::CorruptedContainer(_)
            | ConsorsOfficeError::SignatureMismatch { .. })
    ));

    // 3b. Missing referenced slide part in package.
    let missing_slide = ZipArchiveCodec::pack(&[
        (
            "ppt/presentation.xml".to_string(),
            br#"<?xml version="1.0"?><p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><p:sldIdLst><p:sldId id="256" r:id="rId1"/></p:sldIdLst></p:presentation>"#.to_vec(),
        ),
        (
            "ppt/_rels/presentation.xml.rels".to_string(),
            br#"<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/missing.xml"/></Relationships>"#.to_vec(),
        ),
    ])
    .expect("pack missing slide");
    assert!(matches!(
        open_pptx_oss(&missing_slide),
        Err(ConsorsOfficeError::CorruptedContainer(_))
    ));

    // 4. XXE DOCTYPE inside slide XML.
    let xxe_slide = ZipArchiveCodec::pack(&[
        (
            "ppt/presentation.xml".to_string(),
            br#"<?xml version="1.0"?><p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><p:sldIdLst><p:sldId id="256" r:id="rId1"/></p:sldIdLst></p:presentation>"#.to_vec(),
        ),
        (
            "ppt/_rels/presentation.xml.rels".to_string(),
            br#"<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide1.xml"/></Relationships>"#.to_vec(),
        ),
        (
            "ppt/slides/slide1.xml".to_string(),
            br#"<?xml version="1.0"?><!DOCTYPE sld [<!ENTITY boom "evil">]><p:sld/>"#.to_vec(),
        ),
    ])
    .expect("pack xxe slide");
    assert!(matches!(
        open_pptx_oss(&xxe_slide),
        Err(ConsorsOfficeError::XxeOrExternalEntityDetected)
    ));

    // 5. Missing presentation.xml.rels.
    let missing_rels = ZipArchiveCodec::pack(&[(
        "ppt/presentation.xml".to_string(),
        br#"<?xml version="1.0"?><p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><p:sldIdLst><p:sldId id="256" r:id="rId1"/></p:sldIdLst></p:presentation>"#.to_vec(),
    )])
    .expect("pack missing rels");
    assert!(matches!(
        open_pptx_oss(&missing_rels),
        Err(ConsorsOfficeError::CorruptedContainer(_))
    ));

    // 6. Path traversal inside .rels target.
    let traversal_rels = ZipArchiveCodec::pack(&[
        (
            "ppt/presentation.xml".to_string(),
            br#"<?xml version="1.0"?><p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><p:sldIdLst><p:sldId id="256" r:id="rId1"/></p:sldIdLst></p:presentation>"#.to_vec(),
        ),
        (
            "ppt/_rels/presentation.xml.rels".to_string(),
            br#"<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="../../../etc/passwd"/></Relationships>"#.to_vec(),
        ),
    ])
    .expect("pack traversal rels");
    assert!(matches!(
        open_pptx_oss(&traversal_rels),
        Err(ConsorsOfficeError::SecurityViolation(_))
    ));

    // 7. Excessive p:grpSp nesting depth (> 32).
    let mut deep_grp = String::from(
        r#"<?xml version="1.0"?><p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><p:cSld><p:spTree>"#,
    );
    for _ in 0..36 {
        deep_grp.push_str("<p:grpSp><p:grpSpPr/>");
    }
    for _ in 0..36 {
        deep_grp.push_str("</p:grpSp>");
    }
    deep_grp.push_str("</p:spTree></p:cSld></p:sld>");
    let deep_grp_zip = ZipArchiveCodec::pack(&[
        (
            "ppt/presentation.xml".to_string(),
            br#"<?xml version="1.0"?><p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><p:sldIdLst><p:sldId id="256" r:id="rId1"/></p:sldIdLst></p:presentation>"#.to_vec(),
        ),
        (
            "ppt/_rels/presentation.xml.rels".to_string(),
            br#"<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide1.xml"/></Relationships>"#.to_vec(),
        ),
        ("ppt/slides/slide1.xml".to_string(), deep_grp.into_bytes()),
    ])
    .expect("pack deep grp");
    assert!(matches!(
        open_pptx_oss(&deep_grp_zip),
        Err(ConsorsOfficeError::ResourceBudgetExceeded(_))
    ));

    // 8. Excessive XML element nesting depth (> 128).
    let mut deep_xml = String::from(r#"<?xml version="1.0"?>"#);
    for _ in 0..140 {
        deep_xml.push_str("<a>");
    }
    for _ in 0..140 {
        deep_xml.push_str("</a>");
    }
    let deep_xml_zip = ZipArchiveCodec::pack(&[
        (
            "ppt/presentation.xml".to_string(),
            br#"<?xml version="1.0"?><p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><p:sldIdLst><p:sldId id="256" r:id="rId1"/></p:sldIdLst></p:presentation>"#.to_vec(),
        ),
        (
            "ppt/_rels/presentation.xml.rels".to_string(),
            br#"<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide1.xml"/></Relationships>"#.to_vec(),
        ),
        ("ppt/slides/slide1.xml".to_string(), deep_xml.into_bytes()),
    ])
    .expect("pack deep xml");
    assert!(matches!(
        open_pptx_oss(&deep_xml_zip),
        Err(ConsorsOfficeError::ResourceBudgetExceeded(_))
    ));

    // 9. Quadratic table grid/span DoS (`gridCol` * `tr` / `gridSpan` * `rowSpan`) fails closed at parse.
    let mut bomb_tbl = String::from(
        r#"<?xml version="1.0"?><p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><p:cSld><p:spTree><p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="2" name="BombTbl"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr><p:xfrm><a:off x="0" y="0"/><a:ext cx="9144000" cy="6858000"/></p:xfrm><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table"><a:tbl><a:tblGrid>"#,
    );
    for _ in 0..300 {
        bomb_tbl.push_str(r#"<a:gridCol w="10000"/>"#);
    }
    bomb_tbl.push_str(r#"</a:tblGrid><a:tr h="10000"><a:tc gridSpan="300" rowSpan="300"><a:txBody><a:bodyPr/><a:lstStyle/><a:p/></a:txBody><a:tcPr/></a:tc></a:tr></a:tbl></a:graphicData></a:graphic></p:graphicFrame></p:spTree></p:cSld></p:sld>"#);
    let bomb_tbl_zip = ZipArchiveCodec::pack(&[
        (
            "ppt/presentation.xml".to_string(),
            br#"<?xml version="1.0"?><p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><p:sldIdLst><p:sldId id="256" r:id="rId1"/></p:sldIdLst></p:presentation>"#.to_vec(),
        ),
        (
            "ppt/_rels/presentation.xml.rels".to_string(),
            br#"<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide1.xml"/></Relationships>"#.to_vec(),
        ),
        ("ppt/slides/slide1.xml".to_string(), bomb_tbl.into_bytes()),
    ])
    .expect("pack bomb tbl");
    assert!(matches!(
        open_pptx_oss(&bomb_tbl_zip),
        Err(ConsorsOfficeError::ResourceBudgetExceeded(_))
    ));

    // 9b. Logical grid exceeding `max_table_cells` (250 cols x 250 rows = 62,500 > 50,000) fails closed.
    let mut wide_tall_tbl = String::from(
        r#"<?xml version="1.0"?><p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><p:cSld><p:spTree><p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="2" name="WideTall"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr><p:xfrm><a:off x="0" y="0"/><a:ext cx="9144000" cy="6858000"/></p:xfrm><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table"><a:tbl><a:tblGrid>"#,
    );
    for _ in 0..250 {
        wide_tall_tbl.push_str(r#"<a:gridCol w="10000"/>"#);
    }
    wide_tall_tbl.push_str("</a:tblGrid>");
    for _ in 0..250 {
        wide_tall_tbl.push_str(r#"<a:tr h="10000"><a:tc gridSpan="250" rowSpan="250"><a:txBody><a:bodyPr/><a:lstStyle/><a:p/></a:txBody><a:tcPr/></a:tc></a:tr>"#);
    }
    wide_tall_tbl.push_str(
        "</a:tbl></a:graphicData></a:graphic></p:graphicFrame></p:spTree></p:cSld></p:sld>",
    );
    let wide_tall_zip = ZipArchiveCodec::pack(&[
        (
            "ppt/presentation.xml".to_string(),
            br#"<?xml version="1.0"?><p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><p:sldIdLst><p:sldId id="256" r:id="rId1"/></p:sldIdLst></p:presentation>"#.to_vec(),
        ),
        (
            "ppt/_rels/presentation.xml.rels".to_string(),
            br#"<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide1.xml"/></Relationships>"#.to_vec(),
        ),
        (
            "ppt/slides/slide1.xml".to_string(),
            wide_tall_tbl.into_bytes(),
        ),
    ])
    .expect("pack wide tall tbl");
    assert!(matches!(
        open_pptx_oss(&wide_tall_zip),
        Err(ConsorsOfficeError::ResourceBudgetExceeded(_))
    ));

    // 10. Defense-in-depth: synthetic TableModel with oversized span fails closed in emit_table.
    let synth_pres = OssPresentation {
        document_id: Some("synth-bomb".to_string()),
        slide_width_emu: DEFAULT_SLIDE_WIDTH_EMU,
        slide_height_emu: DEFAULT_SLIDE_HEIGHT_EMU,
        slides: vec![SlideModel {
            slide_id: 256,
            part_path: "ppt/slides/slide1.xml".to_string(),
            background: None,
            elements: vec![SlideElement::Table(TableModel {
                source_node_id: "slide:0:tbl:1_0".to_string(),
                byte_range: None,
                name: "SynthBomb".to_string(),
                bbox_pt: RectPt::new(0.0, 0.0, 720.0, 540.0),
                col_widths_emu: vec![10_000; 250],
                rows: (0..250)
                    .map(|r| TableRowModel {
                        height_emu: 10_000,
                        cells: vec![TableCellModel {
                            source_node_id: format!("slide:0:tbl:1_0:r{r}c0"),
                            byte_range: None,
                            grid_span: 250,
                            row_span: 250,
                            h_merge: false,
                            v_merge: false,
                            fill: FillSpec::None,
                            borders: TableCellBorders::default(),
                            paragraphs: Vec::new(),
                        }],
                    })
                    .collect(),
            })],
            inherited_elements: Vec::new(),
            notes_text: Vec::new(),
        }],
        media: HashMap::new(),
        loss_report: SlideFeatureLossReport::default(),
    };
    assert!(matches!(
        render_presentation_to_page_layer_tree(&synth_pres, &SlideRenderOptions::default()),
        Err(ConsorsOfficeError::ResourceBudgetExceeded(_))
    ));
}
