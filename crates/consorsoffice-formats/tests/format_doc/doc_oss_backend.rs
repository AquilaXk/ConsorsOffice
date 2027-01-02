//! Step 7 Open-Source DOCX Backend (`doc_engine::oss_backend`) integration tests.
//!
//! Validates all 10 DOCX oracle corpus documents from `fixtures/engine-oracle/manifest.json` for:
//! - 100% lossless body/table/textbox `<w:t>` text fidelity (exact token multiplicity),
//! - Validated `PageLayerTree` (`tree.validate()?`), positive page counts, CJK multi-line
//!   wrapping via `parley 0.13`, table/header/footer/image/footnote/list emission,
//! - Explicit `DocFeatureLossReport` warnings on OMML (`docx-06`), charts (`docx-04`),
//!   comments (`docx-07`), VML/fields (`docx-05`), and tracked changes (`docx-09`),
//! - Basic paragraph editing → `docx_patcher` lossless save → re-read round-trip preserving
//!   edited text and untouched auxiliary XML/media bytes verbatim,
//! - Fail-Closed rejection of adversarial ZIP, XXE, style-cycle, XML-depth, table-depth,
//!   ZIP-bomb, path-traversal, and VBA macro payloads.

use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};

use consorsoffice_formats::doc_engine::oss_backend::{
    edit_docx_paragraph_text, render_docx_to_page_layer_tree, DocUnsupportedFeatureKind,
    DocxOssLimits, DocxOssPackage, DocxRenderOptions, ParagraphTextEdit,
};
use consorsoffice_formats::paint_ir::{
    extract_layout_ledger, LayoutLedger, PaintLayerKind, PaintOp,
};
use consorsoffice_formats::{ConsorsOfficeError, ZipArchiveCodec, ZipSecurityPolicy};
use quick_xml::events::Event;
use quick_xml::reader::Reader;
use serde::Deserialize;

#[derive(Debug, Deserialize)]
struct OracleManifest {
    documents: Vec<OracleDocEntry>,
}

#[derive(Debug, Deserialize)]
struct OracleDocEntry {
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

fn load_docx_oracle_entries() -> Vec<(String, PathBuf)> {
    let root = repo_root();
    let manifest_path = root.join("fixtures/engine-oracle/manifest.json");
    let raw = fs::read_to_string(&manifest_path)
        .unwrap_or_else(|e| panic!("failed to read {}: {e}", manifest_path.display()));
    let manifest: OracleManifest =
        serde_json::from_str(&raw).expect("parse engine-oracle manifest.json");
    let docs: Vec<(String, PathBuf)> = manifest
        .documents
        .into_iter()
        .filter(|d| d.format == "docx")
        .map(|d| (d.id, root.join(d.path)))
        .collect();
    assert_eq!(docs.len(), 10, "expected exactly 10 DOCX oracle documents");
    docs
}

/// Independently extracts paragraph-level non-empty `<w:t>` text token multiset from raw
/// `word/document.xml` bytes (excluding `<w:del>` deleted runs and `<mc:Fallback>` duplicates,
/// separating `<w:br>`/`<w:tab>` with whitespace, and keeping adjacent run text unified within
/// each `<w:p>`).
fn extract_ground_truth_document_tokens(docx_bytes: &[u8]) -> (BTreeMap<String, usize>, usize) {
    let trimmed = if docx_bytes.ends_with(b"\n") {
        docx_bytes.trim_ascii_end()
    } else {
        docx_bytes
    };
    let entries = ZipArchiveCodec::unpack(trimmed, &ZipSecurityPolicy::default())
        .expect("unpack oracle docx");
    let doc_bytes = &entries
        .iter()
        .find(|e| e.path == "word/document.xml")
        .expect("word/document.xml")
        .data;
    let xml = std::str::from_utf8(doc_bytes).expect("utf-8 document.xml");

    let mut reader = Reader::from_str(xml);
    let mut para_stack: Vec<String> = Vec::new();
    let mut skip_depth = 0usize;
    let mut in_w_t = false;
    let mut multiset: BTreeMap<String, usize> = BTreeMap::new();
    let mut non_empty_wt_count = 0usize;
    let mut cur_wt_buf = String::new();

    loop {
        match reader.read_event() {
            Ok(Event::Start(e)) => {
                let raw_name = e.name();
                let name: &str = raw_name.as_ref();
                let local = name.rsplit(':').next().unwrap_or(name);
                if skip_depth > 0 {
                    skip_depth += 1;
                    continue;
                }
                if local == "del" || local == "Fallback" || local == "oMath" || local == "oMathPara"
                {
                    skip_depth = 1;
                    continue;
                }
                if local == "p" {
                    para_stack.push(String::new());
                } else if local == "t" && name == "w:t" {
                    in_w_t = true;
                    cur_wt_buf.clear();
                } else if matches!(local, "br" | "cr" | "tab") {
                    if let Some(buf) = para_stack.last_mut() {
                        buf.push(' ');
                    }
                }
            }
            Ok(Event::Empty(e)) => {
                if skip_depth > 0 {
                    continue;
                }
                let raw_name = e.name();
                let name: &str = raw_name.as_ref();
                let local = name.rsplit(':').next().unwrap_or(name);
                if matches!(local, "br" | "cr" | "tab") {
                    if let Some(buf) = para_stack.last_mut() {
                        buf.push(' ');
                    }
                }
            }
            Ok(Event::Text(e)) if in_w_t && skip_depth == 0 => {
                let decoded: &str = e.as_ref();
                cur_wt_buf.push_str(decoded);
                if let Some(buf) = para_stack.last_mut() {
                    buf.push_str(decoded);
                }
            }
            Ok(Event::GeneralRef(e)) if in_w_t && skip_depth == 0 => {
                let raw_ref: &str = e.as_ref();
                let decoded = match raw_ref {
                    "amp" => "&".to_string(),
                    "lt" => "<".to_string(),
                    "gt" => ">".to_string(),
                    "quot" => "\"".to_string(),
                    "apos" => "'".to_string(),
                    num => e
                        .resolve_char_ref()
                        .ok()
                        .flatten()
                        .map_or_else(|| format!("&{num};"), |c| c.to_string()),
                };
                cur_wt_buf.push_str(&decoded);
                if let Some(buf) = para_stack.last_mut() {
                    buf.push_str(&decoded);
                }
            }
            Ok(Event::End(e)) => {
                let raw_name = e.name();
                let name: &str = raw_name.as_ref();
                let local = name.rsplit(':').next().unwrap_or(name);
                if skip_depth > 0 {
                    skip_depth -= 1;
                    continue;
                }
                if local == "t" && name == "w:t" {
                    in_w_t = false;
                    if !cur_wt_buf.trim().is_empty() {
                        non_empty_wt_count += 1;
                    }
                } else if local == "p" {
                    if let Some(para_text) = para_stack.pop() {
                        for tok in para_text.split_whitespace() {
                            *multiset.entry(tok.to_string()).or_insert(0) += 1;
                        }
                    }
                }
            }
            Ok(Event::Eof) => break,
            Err(err) => panic!("unexpected XML error while reading oracle document.xml: {err}"),
            _ => {}
        }
    }

    (multiset, non_empty_wt_count)
}

/// Reconstructs per-paragraph body/table/float token frequency multiset from `LayoutLedger`
/// (excluding repeated page headers/footers and synthetic list markers).
fn extract_body_table_tokens_from_ledger(ledger: &LayoutLedger) -> BTreeMap<String, usize> {
    let mut by_para: BTreeMap<String, Vec<(usize, usize, String)>> = BTreeMap::new();
    for row in &ledger.rows {
        if !matches!(
            row.layer_kind,
            PaintLayerKind::Body | PaintLayerKind::Table | PaintLayerKind::Float
        ) {
            continue;
        }
        if row.source_node_id.ends_with("-marker") {
            continue;
        }
        if let Some((para_prefix, suffix)) = row.source_node_id.rsplit_once("-l-") {
            let mut parts = suffix.split("-f-");
            let line_idx = parts
                .next()
                .and_then(|s| s.parse::<usize>().ok())
                .unwrap_or(0);
            let frag_idx = parts
                .next()
                .and_then(|s| s.parse::<usize>().ok())
                .unwrap_or(0);
            by_para.entry(para_prefix.to_string()).or_default().push((
                line_idx,
                frag_idx,
                row.text.clone(),
            ));
        } else {
            by_para
                .entry(row.source_node_id.clone())
                .or_default()
                .push((0, 0, row.text.clone()));
        }
    }

    let mut multiset: BTreeMap<String, usize> = BTreeMap::new();
    for (_para_id, mut pieces) in by_para {
        pieces.sort_by_key(|(l, f, _)| (*l, *f));
        let mut combined = String::new();
        let mut prev_line: Option<usize> = None;
        for (line_idx, _frag_idx, txt) in pieces {
            if let Some(pl) = prev_line {
                if pl != line_idx
                    && !combined.ends_with(char::is_whitespace)
                    && !txt.starts_with(char::is_whitespace)
                {
                    combined.push(' ');
                }
            }
            combined.push_str(&txt);
            prev_line = Some(line_idx);
        }
        for tok in combined.split_whitespace() {
            *multiset.entry(tok.to_string()).or_insert(0) += 1;
        }
    }
    multiset
}

#[test]
fn all_10_docx_oracle_corpus_files_render_losslessly_with_valid_paint_ir() {
    let docs = load_docx_oracle_entries();

    for (id, path) in &docs {
        let bytes = fs::read(path)
            .unwrap_or_else(|e| panic!("failed to read fixture {id} at {}: {e}", path.display()));
        let options = DocxRenderOptions {
            document_id: Some(id.clone()),
            ..DocxRenderOptions::default()
        };
        let result = render_docx_to_page_layer_tree(&bytes, &options)
            .unwrap_or_else(|e| panic!("render failed for {id}: {e}"));

        // 1. Valid PageLayerTree & positive page counts.
        result
            .tree
            .validate()
            .unwrap_or_else(|e| panic!("PageLayerTree::validate failed for {id}: {e}"));
        assert!(
            result.page_count >= 1,
            "{id}: expected positive page count, got 0"
        );
        assert_eq!(result.tree.pages.len(), result.page_count);

        // Every draw/text op carries a non-empty SourceAnchor and valid RectPt.
        for page in &result.tree.pages {
            assert!(page.width_pt > 0.0 && page.height_pt > 0.0);
            for layer in &page.layers {
                for op in &layer.ops {
                    if let Some(anchor) = op.anchor() {
                        assert!(
                            !anchor.source_node_id.trim().is_empty(),
                            "{id}: empty source_node_id"
                        );
                    }
                    if let Some(rect) = op.bbox_pt() {
                        assert!(rect.is_valid(), "{id}: invalid bbox {rect:?}");
                    }
                }
            }
        }

        // 2. 100% lossless text fidelity: every non-empty <w:t> token preserved with exact
        //    multiplicity in extract_layout_ledger(&tree).
        let (expected_tokens, wt_count) = extract_ground_truth_document_tokens(&bytes);
        assert!(wt_count > 0, "{id}: fixture must have non-empty <w:t>");
        let ledger = extract_layout_ledger(&result.tree);
        let actual_tokens = extract_body_table_tokens_from_ledger(&ledger);
        assert_eq!(
            actual_tokens,
            expected_tokens,
            "{id}: body/table token multiset mismatch (expected {} distinct tokens, got {})",
            expected_tokens.len(),
            actual_tokens.len()
        );

        // 3. Per-fixture structural & feature-loss assertions.
        match id.as_str() {
            "docx-01" => {
                assert!(
                    result.page_count >= 2,
                    "docx-01 multi-page Korean doc should span >=2 pages, got {}",
                    result.page_count
                );
                let has_hf = result.tree.pages.iter().any(|p| {
                    p.layers
                        .iter()
                        .any(|l| l.kind == PaintLayerKind::HeaderFooter && !l.ops.is_empty())
                });
                assert!(has_hf, "docx-01 must emit HeaderFooter layer");

                let has_multiline_cjk = ledger
                    .rows
                    .iter()
                    .any(|r| r.source_node_id.contains("-l-1-"));
                assert!(
                    has_multiline_cjk,
                    "docx-01 must wrap Korean/CJK paragraphs across multiple lines via parley"
                );
                assert!(
                    !result.font_substitutions.is_empty(),
                    "docx-01 must record FontSubstitutionBadges when OS fonts are empty"
                );
            }
            "docx-02" => {
                assert!(
                    result.table_count >= 2,
                    "docx-02 must parse outer + nested table, got {}",
                    result.table_count
                );
                let has_table_layer = result.tree.pages.iter().any(|p| {
                    p.layers
                        .iter()
                        .any(|l| l.kind == PaintLayerKind::Table && !l.ops.is_empty())
                });
                assert!(has_table_layer, "docx-02 must emit Table layer ops");
            }
            "docx-03" => {
                assert!(result.image_count >= 1, "docx-03 must detect inline PNG");
                assert!(
                    result.hyperlink_count >= 1,
                    "docx-03 must detect external hyperlink"
                );
                assert!(result.footnote_count >= 1, "docx-03 must detect footnote");
                let has_image_op = result.tree.pages.iter().any(|p| {
                    p.layers.iter().any(|l| {
                        l.ops.iter().any(|op| {
                            matches!(
                                op,
                                PaintOp::ImageRef(img)
                                    if img.resource_id == "word/media/image1.png"
                                        && img.natural_width_px > 0
                                        && img.natural_height_px > 0
                            )
                        })
                    })
                });
                assert!(has_image_op, "docx-03 must emit ImageRefOp for image1.png");
            }
            "docx-04" => {
                assert!(
                    result.loss_report.charts_count >= 1,
                    "docx-04 must audit embedded chart in DocFeatureLossReport"
                );
                assert!(
                    result
                        .loss_report
                        .unsupported_elements
                        .iter()
                        .any(|u| u.kind == DocUnsupportedFeatureKind::EmbeddedChart),
                    "docx-04 must report EmbeddedChart unsupported element"
                );
                assert!(!result.loss_report.warnings.is_empty());
            }
            "docx-05" => {
                assert!(
                    result.page_count >= 2,
                    "docx-05 165-para German doc should span >=2 pages, got {}",
                    result.page_count
                );
                assert!(result.table_count >= 4, "docx-05 must parse all 4 tables");
                assert!(
                    result.loss_report.vml_shapes_count >= 1,
                    "docx-05 must audit VML pict shapes"
                );
                assert!(
                    result.loss_report.complex_fields_count >= 1,
                    "docx-05 must audit complex field codes"
                );
            }
            "docx-06" => {
                assert!(
                    result.loss_report.omml_math_count >= 1,
                    "docx-06 must audit OMML math in DocFeatureLossReport"
                );
                assert!(
                    result
                        .loss_report
                        .unsupported_elements
                        .iter()
                        .any(|u| u.kind == DocUnsupportedFeatureKind::OmmlMath),
                    "docx-06 must report OmmlMath unsupported element"
                );
                assert!(!result.loss_report.warnings.is_empty());
            }
            "docx-07" => {
                assert!(
                    result.loss_report.comments_count >= 1,
                    "docx-07 must audit comments.xml in DocFeatureLossReport"
                );
                assert!(
                    result
                        .loss_report
                        .unsupported_elements
                        .iter()
                        .any(|u| u.kind == DocUnsupportedFeatureKind::Comments),
                    "docx-07 must report Comments unsupported element"
                );
                assert!(!result.loss_report.warnings.is_empty());
            }
            "docx-08" => {
                let parsed = DocxOssPackage::parse(&bytes).expect("parse docx-08");
                assert_eq!(
                    parsed.headers.len(),
                    3,
                    "docx-08 must load all 3 header parts (default/first/even)"
                );
                assert_eq!(
                    parsed.footers.len(),
                    3,
                    "docx-08 must load all 3 footer parts (default/first/even)"
                );
            }
            "docx-09" => {
                assert!(
                    result.hyperlink_count >= 7,
                    "docx-09 must parse all 7+ hyperlinks, got {}",
                    result.hyperlink_count
                );
                assert!(
                    result.loss_report.tracked_changes_count >= 1,
                    "docx-09 must audit tracked changes (<w:ins>/<w:del>)"
                );
                assert!(result
                    .loss_report
                    .unsupported_elements
                    .iter()
                    .any(|u| u.kind == DocUnsupportedFeatureKind::TrackedChanges));
            }
            "docx-10" => {
                assert!(
                    result.page_count >= 2,
                    "docx-10 92-para list doc should span >=2 pages, got {}",
                    result.page_count
                );
                let has_list_markers = ledger
                    .rows
                    .iter()
                    .any(|r| r.source_node_id.ends_with("-marker"));
                assert!(has_list_markers, "docx-10 must emit list markers");
            }
            other => panic!("unexpected docx oracle id {other}"),
        }
    }
}

#[test]
fn basic_paragraph_edit_via_docx_patcher_preserves_untouched_parts_byte_for_byte() {
    let root = repo_root();
    for rel in [
        "fixtures/engine-oracle/corpus/docx/docx-01-kr-multipage-styles.docx",
        "fixtures/real-corpus/docx/docx-057.docx",
    ] {
        let orig_bytes = fs::read(root.join(rel)).expect("read oracle docx");
        let orig_entries =
            ZipArchiveCodec::unpack(&orig_bytes, &ZipSecurityPolicy::default()).expect("unpack");

        let new_text = "수정된 문단 제목 & <무손실> 검증 2027";
        let edited_bytes = edit_docx_paragraph_text(
            &orig_bytes,
            &ParagraphTextEdit {
                paragraph_index: 0,
                new_text: new_text.to_string(),
            },
        )
        .expect("lossless edit save");

        // Re-read through the OSS backend and validate Paint IR + updated text.
        let rendered = render_docx_to_page_layer_tree(&edited_bytes, &DocxRenderOptions::default())
            .expect("re-read edited docx");
        rendered.tree.validate().expect("valid edited tree");
        let ledger = extract_layout_ledger(&rendered.tree);
        assert!(
            ledger.text_multiset.contains_key("수정된")
                && ledger.text_multiset.contains_key("<무손실>")
                && ledger.text_multiset.contains_key("2027"),
            "edited text tokens must appear in re-rendered ledger for {rel}"
        );

        // Verify EVERY auxiliary part outside word/document.xml survived byte-for-byte!
        let edited_entries = ZipArchiveCodec::unpack(&edited_bytes, &ZipSecurityPolicy::default())
            .expect("unpack edited");
        let edited_map: BTreeMap<&str, &[u8]> = edited_entries
            .iter()
            .map(|e| (e.path.as_str(), e.data.as_slice()))
            .collect();

        let mut preserved_count = 0usize;
        for entry in &orig_entries {
            if entry.path == "word/document.xml" {
                continue;
            }
            let after = edited_map
                .get(entry.path.as_str())
                .unwrap_or_else(|| panic!("missing preserved part {} in {rel}", entry.path));
            assert_eq!(
                *after,
                entry.data.as_slice(),
                "untouched auxiliary part {} changed bytes in {rel}",
                entry.path
            );
            preserved_count += 1;
        }
        assert!(
            preserved_count >= 5,
            "expected >=5 byte-preserved auxiliary parts in {rel}, got {preserved_count}"
        );
    }
}

#[test]
fn edit_rejects_out_of_range_index_and_nul_control_char() {
    let bytes = fs::read(
        repo_root().join("fixtures/engine-oracle/corpus/docx/docx-02-kr-complex-table.docx"),
    )
    .expect("read docx-02");

    let err_idx = edit_docx_paragraph_text(
        &bytes,
        &ParagraphTextEdit {
            paragraph_index: 99_999,
            new_text: "overflow".to_string(),
        },
    )
    .expect_err("out-of-range index must fail");
    assert!(matches!(err_idx, ConsorsOfficeError::InvalidArgument(_)));

    let err_nul = edit_docx_paragraph_text(
        &bytes,
        &ParagraphTextEdit {
            paragraph_index: 0,
            new_text: "bad\0text".to_string(),
        },
    )
    .expect_err("NUL char must fail");
    assert!(matches!(err_nul, ConsorsOfficeError::InvalidArgument(_)));
}

fn minimal_docx_zip(document_xml: &str, styles_xml: Option<&str>) -> Vec<u8> {
    let mut entries = vec![
        (
            "[Content_Types].xml".to_string(),
            br#"<?xml version="1.0" encoding="UTF-8"?>
            <Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
              <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
              <Default Extension="xml" ContentType="application/xml"/>
            </Types>"#
                .to_vec(),
        ),
        (
            "_rels/.rels".to_string(),
            br#"<?xml version="1.0" encoding="UTF-8"?>
            <Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
              <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
            </Relationships>"#
                .to_vec(),
        ),
        ("word/document.xml".to_string(), document_xml.as_bytes().to_vec()),
    ];
    if let Some(st) = styles_xml {
        entries.push(("word/styles.xml".to_string(), st.as_bytes().to_vec()));
    }
    ZipArchiveCodec::pack(&entries).expect("pack synthetic docx")
}

#[test]
fn adversarial_inputs_fail_closed_cleanly() {
    // 1. Empty and non-ZIP payloads.
    assert!(matches!(
        DocxOssPackage::parse(&[]),
        Err(ConsorsOfficeError::EmptyPayload)
    ));
    assert!(matches!(
        DocxOssPackage::parse(b"not a zip file at all"),
        Err(ConsorsOfficeError::SignatureMismatch { .. })
    ));

    // 2. XXE / DOCTYPE declaration inside word/document.xml.
    let xxe_doc = minimal_docx_zip(
        r#"<?xml version="1.0" encoding="UTF-8"?>
        <!DOCTYPE foo [ <!ENTITY xxe SYSTEM "file:///etc/passwd"> ]>
        <w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
          <w:body><w:p><w:r><w:t>&xxe;</w:t></w:r></w:p></w:body>
        </w:document>"#,
        None,
    );
    assert!(matches!(
        DocxOssPackage::parse(&xxe_doc),
        Err(ConsorsOfficeError::XxeOrExternalEntityDetected)
    ));

    // 3. Style `w:basedOn` cycle inside word/styles.xml.
    let cycle_doc = minimal_docx_zip(
        r#"<?xml version="1.0" encoding="UTF-8"?>
        <w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
          <w:body><w:p><w:pPr><w:pStyle w:val="CycleA"/></w:pPr><w:r><w:t>Hello</w:t></w:r></w:p></w:body>
        </w:document>"#,
        Some(
            r#"<?xml version="1.0" encoding="UTF-8"?>
            <w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
              <w:style w:type="paragraph" w:styleId="CycleA"><w:basedOn w:val="CycleB"/></w:style>
              <w:style w:type="paragraph" w:styleId="CycleB"><w:basedOn w:val="CycleA"/></w:style>
            </w:styles>"#,
        ),
    );
    assert!(matches!(
        DocxOssPackage::parse(&cycle_doc),
        Err(ConsorsOfficeError::CorruptedContainer(_))
    ));

    // 4. XML nesting depth exceeded.
    let mut deep_xml = String::from(
        r#"<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>"#,
    );
    for _ in 0..40 {
        deep_xml.push_str("<w:sdt><w:sdtContent>");
    }
    deep_xml.push_str("<w:p><w:r><w:t>deep</w:t></w:r></w:p>");
    for _ in 0..40 {
        deep_xml.push_str("</w:sdtContent></w:sdt>");
    }
    deep_xml.push_str("</w:body></w:document>");
    let deep_doc = minimal_docx_zip(&deep_xml, None);
    let tight_limits = DocxOssLimits {
        max_xml_depth: 16,
        ..DocxOssLimits::default()
    };
    assert!(matches!(
        DocxOssPackage::parse_with_limits(&deep_doc, &tight_limits),
        Err(ConsorsOfficeError::ResourceBudgetExceeded(_))
    ));

    // 5. Nested table depth exceeded.
    let mut deep_tbl = String::from(
        r#"<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>"#,
    );
    for _ in 0..6 {
        deep_tbl.push_str("<w:tbl><w:tr><w:tc>");
    }
    deep_tbl.push_str("<w:p><w:r><w:t>nested</w:t></w:r></w:p>");
    for _ in 0..6 {
        deep_tbl.push_str("</w:tc></w:tr></w:tbl>");
    }
    deep_tbl.push_str("</w:body></w:document>");
    let deep_tbl_doc = minimal_docx_zip(&deep_tbl, None);
    let tbl_limits = DocxOssLimits {
        max_table_depth: 4,
        ..DocxOssLimits::default()
    };
    assert!(matches!(
        DocxOssPackage::parse_with_limits(&deep_tbl_doc, &tbl_limits),
        Err(ConsorsOfficeError::ResourceBudgetExceeded(_))
    ));

    // 6. VBA macro binary rejected fail-closed.
    let macro_zip = ZipArchiveCodec::pack(&[
        (
            "word/document.xml".to_string(),
            br#"<?xml version="1.0"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p/></w:body></w:document>"#.to_vec(),
        ),
        ("word/vbaProject.bin".to_string(), vec![0xD0, 0xCF, 0x11, 0xE0]),
    ])
    .expect("pack macro zip");
    assert!(matches!(
        DocxOssPackage::parse(&macro_zip),
        Err(ConsorsOfficeError::SecurityViolation(_))
    ));

    // 7. Compression ratio bomb rejected fail-closed.
    let bomb_payload = vec![b' '; 200_000];
    let bomb_xml = format!(
        r#"<?xml version="1.0"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>{}</w:t></w:r></w:p></w:body></w:document>"#,
        String::from_utf8(bomb_payload).expect("spaces")
    );
    let bomb_zip =
        ZipArchiveCodec::pack_deflate(&[("word/document.xml".to_string(), bomb_xml.into_bytes())])
            .expect("pack deflated bomb");
    let bomb_err = DocxOssPackage::parse(&bomb_zip).expect_err("ZIP bomb must fail closed");
    assert!(
        matches!(
            bomb_err,
            ConsorsOfficeError::DecompressionBombDetected { .. }
                | ConsorsOfficeError::ResourceBudgetExceeded(_)
        ),
        "unexpected error for ZIP bomb: {bomb_err:?}"
    );

    // 8. Oversized table gridCol / row x col cell explosion rejected fail-closed (DoS guard).
    let mut wide_grid = String::from(
        r#"<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:tbl><w:tblGrid>"#,
    );
    for _ in 0..300 {
        wide_grid.push_str(r#"<w:gridCol w:w="100"/>"#);
    }
    wide_grid.push_str("</w:tblGrid><w:tr><w:tc><w:p><w:r><w:t>x</w:t></w:r></w:p></w:tc></w:tr></w:tbl></w:body></w:document>");
    let wide_grid_doc = minimal_docx_zip(&wide_grid, None);
    assert!(matches!(
        DocxOssPackage::parse(&wide_grid_doc),
        Err(ConsorsOfficeError::ResourceBudgetExceeded(_))
    ));

    // 9. OPC relationship path traversal (`../../etc/passwd`) rejected fail-closed.
    let rel_traversal_zip = ZipArchiveCodec::pack(&[
        (
            "word/document.xml".to_string(),
            br#"<?xml version="1.0"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p/></w:body></w:document>"#.to_vec(),
        ),
        (
            "word/_rels/document.xml.rels".to_string(),
            br#"<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="../../etc/passwd"/></Relationships>"#.to_vec(),
        ),
    ])
    .expect("pack rel traversal zip");
    assert!(matches!(
        DocxOssPackage::parse(&rel_traversal_zip),
        Err(ConsorsOfficeError::SecurityViolation(_))
    ));

    // 10. Adversarial upperRoman numbering with start=u32::MAX must NOT OOM/hang and must
    //     produce a short bounded fallback marker.
    let roman_bomb_zip = ZipArchiveCodec::pack(&[
        (
            "[Content_Types].xml".to_string(),
            br#"<?xml version="1.0" encoding="UTF-8"?>
            <Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
              <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
              <Default Extension="xml" ContentType="application/xml"/>
            </Types>"#
                .to_vec(),
        ),
        (
            "_rels/.rels".to_string(),
            br#"<?xml version="1.0" encoding="UTF-8"?>
            <Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
              <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
            </Relationships>"#
                .to_vec(),
        ),
        (
            "word/numbering.xml".to_string(),
            br#"<?xml version="1.0" encoding="UTF-8"?>
            <w:numbering xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
              <w:abstractNum w:abstractNumId="0">
                <w:lvl w:ilvl="0">
                  <w:start w:val="4294967295"/>
                  <w:numFmt w:val="upperRoman"/>
                  <w:lvlText w:val="%1."/>
                </w:lvl>
              </w:abstractNum>
              <w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num>
            </w:numbering>"#
                .to_vec(),
        ),
        (
            "word/document.xml".to_string(),
            br#"<?xml version="1.0" encoding="UTF-8"?>
            <w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
              <w:body>
                <w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr><w:r><w:t>Item one</w:t></w:r></w:p>
                <w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr><w:r><w:t>Item two</w:t></w:r></w:p>
              </w:body>
            </w:document>"#
                .to_vec(),
        ),
    ])
    .expect("pack roman bomb zip");
    let roman_res = render_docx_to_page_layer_tree(&roman_bomb_zip, &DocxRenderOptions::default())
        .expect("u32::MAX upperRoman must fall back safely without OOM");
    roman_res.tree.validate().expect("valid fallback tree");
    let roman_ledger = extract_layout_ledger(&roman_res.tree);
    let marker_rows: Vec<&str> = roman_ledger
        .rows
        .iter()
        .filter(|r| r.source_node_id.ends_with("-marker"))
        .map(|r| r.text.as_str())
        .collect();
    assert_eq!(marker_rows.len(), 2);
    for m in &marker_rows {
        assert!(m.len() <= 16, "marker must remain bounded, got {m:?}");
    }
    assert_eq!(marker_rows[0], "4294967295.");

    // 11. Oversized `<w:lvlText>` (>128 bytes) rejected fail-closed.
    let huge_lvl_text = format!(
        r#"<?xml version="1.0" encoding="UTF-8"?>
        <w:numbering xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
          <w:abstractNum w:abstractNumId="0">
            <w:lvl w:ilvl="0">
              <w:numFmt w:val="decimal"/>
              <w:lvlText w:val="{}"/>
            </w:lvl>
          </w:abstractNum>
          <w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num>
        </w:numbering>"#,
        "A".repeat(200)
    );
    let huge_lvl_zip = ZipArchiveCodec::pack(&[
        (
            "word/document.xml".to_string(),
            br#"<?xml version="1.0"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p/></w:body></w:document>"#.to_vec(),
        ),
        ("word/numbering.xml".to_string(), huge_lvl_text.into_bytes()),
    ])
    .expect("pack oversized lvlText zip");
    assert!(matches!(
        DocxOssPackage::parse(&huge_lvl_zip),
        Err(ConsorsOfficeError::ResourceBudgetExceeded(_))
    ));
}
