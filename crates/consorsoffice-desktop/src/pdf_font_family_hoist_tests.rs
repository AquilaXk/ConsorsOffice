//! Font-family hoisting on `hwp2x` page SVGs (PD-403, PD-956): a page SVG carries the common
//! `font-family` list once on the root `<svg>` and the `<text>` elements drop their copy. The
//! hoisted page must convert to the exact same PDF bytes as the expanded per-text form.

use crate::pdf_export::{verify_exported_pdf, PdfAssembler};
use consorsoffice_formats::hwp_engine;
use hwp2x::{Document, RenderProfile};
use std::path::Path;
use std::sync::Arc;
use usvg::fontdb::Database;

const ATTR: &str = " font-family=\"";

fn fonts() -> Option<Arc<Database>> {
    crate::pdf_fonts::tests::bundled_only_db().map(Arc::new)
}

fn sample(name: &str) -> Vec<u8> {
    let dir = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../third_party/rhwp/rhwp-studio/public/samples");
    if let Ok(bytes) = std::fs::read(dir.join(name)) {
        return bytes;
    }
    let doc = Document::sample_demo();
    if name.ends_with(".hwpx") {
        hwp_engine::serialize_document_to_hwpx(&doc).expect("demo hwpx")
    } else {
        hwp_engine::serialize_document_to_hwp5(&doc).expect("demo hwp")
    }
}

/// The root list of `svg`, if the root tag has one.
fn root_list(svg: &str) -> Option<&str> {
    let start_svg = svg.find("<svg ")?;
    let root = &svg[start_svg..start_svg + svg[start_svg..].find('>')?];
    let start = root.find(ATTR)? + ATTR.len();
    Some(&root[start..start + root[start..].find('"')?])
}

fn is_transparent_overlay(tag: &str) -> bool {
    tag.contains(" fill-opacity=\"0\"") && !tag.contains(" stroke=")
}

/// Strips root `font-family` and copies it back onto every visible `<text>` without one.
fn expanded(svg: &str) -> String {
    let Some(list) = root_list(svg) else {
        return svg.to_string();
    };
    let start_svg = svg.find("<svg ").expect("root svg");
    let root_end = start_svg + svg[start_svg..].find('>').expect("root tag ends");
    let root = &svg[start_svg..root_end];
    let attr_rel = root.find(ATTR).expect("root font-family");
    let attr_start = start_svg + attr_rel;
    let attr_end = attr_start + ATTR.len() + list.len() + 1;
    let mut out = String::with_capacity(svg.len() * 3);
    out.push_str(&svg[..attr_start]);
    out.push_str(&svg[attr_end..root_end]);
    let mut rest = &svg[root_end..];
    while let Some(at) = rest.find("<text ") {
        let tag_end = at + rest[at..].find('>').expect("a text tag ends");
        let tag = &rest[at..tag_end];
        out.push_str(&rest[..at + "<text".len()]);
        if !tag.contains(ATTR) && !is_transparent_overlay(tag) {
            out.push_str(ATTR);
            out.push_str(list);
            out.push('"');
        }
        out.push_str(&rest[at + "<text".len()..tag_end]);
        rest = &rest[tag_end..];
    }
    out.push_str(rest);
    out
}

fn pdf(fonts: &Arc<Database>, pages: &[String]) -> Vec<u8> {
    let mut assembler = PdfAssembler::new(fonts, true);
    assembler.add_pages(pages).expect("pages");
    let pdf = assembler.finish().expect("pdf");
    verify_exported_pdf(&pdf, pages.len(), true).expect("verified");
    pdf
}

#[test]
fn a_page_names_its_common_font_list_once_on_the_root_and_converts_like_the_modeled_expansion() {
    let fonts = fonts().expect("bundled font must be present");
    let mut hoisted_pages = 0usize;
    for (name, limit) in [
        ("biz_plan.hwp", usize::MAX),
        ("form-002.hwpx", 4),
        ("kps-ai.hwp", 12),
    ] {
        let bytes = sample(name);
        let paint = hwp_engine::layout_hwp_bytes(&bytes, RenderProfile::Print).expect("layout");
        let count = paint.pages.len().min(limit);
        let pages: Vec<String> = (0..count)
            .map(|page| hwp_engine::render_hwp_page_svg(&paint, page).expect("svg"))
            .collect();
        let full: Vec<String> = pages.iter().map(|svg| expanded(svg)).collect();
        let mut doc_hoisted = 0usize;
        for (page, (short, long)) in pages.iter().zip(&full).enumerate() {
            if root_list(short).is_none() {
                assert_eq!(short, long, "{name} page {page}: nothing to expand");
                continue;
            }
            doc_hoisted += 1;
            hoisted_pages += 1;
            assert!(
                long.len() > short.len(),
                "{name} page {page}: the expanded page is longer"
            );
            assert!(
                page_texts(long) == page_texts(short)
                    && long.matches(ATTR).count() > short.matches(ATTR).count(),
                "{name} page {page}: the same texts, more lists"
            );
        }
        assert!(
            doc_hoisted > 0,
            "{name}: pages hoist their common font-family"
        );
        assert_eq!(
            pdf(&fonts, &pages),
            pdf(&fonts, &full),
            "{name}: the same PDF"
        );
    }
    assert!(
        hoisted_pages >= 3,
        "hwp2x writes the common font list once on the root <svg> across all 3 documents"
    );

    // Also verify a hoisted page carrying an unstyled `fill-opacity="0"` overlay produces identical PDF bytes.
    let overlay_svg = concat!(
        r#"<svg xmlns="http://www.w3.org/2000/svg" width="200" height="200" font-family="Noto Sans KR, sans-serif">"#,
        r##"<rect x="0" y="0" width="200" height="200" fill="#ffffff"/>"##,
        r#"<text x="10" y="30" font-size="14">가나다</text>"#,
        r#"<text x="10" y="60" font-size="14" fill-opacity="0">hidden</text>"#,
        r#"</svg>"#,
    );
    assert!(has_transparent_text_without_font(overlay_svg));
    let overlay_expanded = expanded(overlay_svg);
    assert!(has_transparent_text_without_font(&overlay_expanded));
    assert_eq!(
        pdf(&fonts, &[overlay_svg.to_string()]),
        pdf(&fonts, &[overlay_expanded]),
        "hoisted page with transparent overlay produces identical PDF"
    );
}

fn has_transparent_text_without_font(svg: &str) -> bool {
    let mut rest = svg;
    while let Some(at) = rest.find("<text ") {
        let Some(end) = rest[at..].find('>') else {
            break;
        };
        let tag = &rest[at..at + end];
        if !tag.contains(ATTR) && is_transparent_overlay(tag) {
            return true;
        }
        rest = &rest[at + end..];
    }
    false
}

fn page_texts(svg: &str) -> usize {
    svg.matches("<text ").count()
}

#[test]
fn the_expansion_used_here_puts_the_root_list_on_texts_without_one_and_keeps_the_others() {
    let svg = concat!(
        r#"<svg font-family="A, B">"#,
        r#"<text x="1">a</text>"#,
        r#"<text x="1" fill-opacity="0">-</text>"#,
        r#"<text font-family="C" x="2">b</text>"#,
        r#"</svg>"#,
    );
    assert_eq!(
        expanded(svg),
        concat!(
            r#"<svg>"#,
            r#"<text font-family="A, B" x="1">a</text>"#,
            r#"<text x="1" fill-opacity="0">-</text>"#,
            r#"<text font-family="C" x="2">b</text>"#,
            r#"</svg>"#,
        )
    );
    let no_root = r#"<svg><text x="1">a</text></svg>"#;
    assert_eq!(expanded(no_root), no_root);
}
