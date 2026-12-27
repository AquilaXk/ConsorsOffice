//! Writers that keep [`RichDocument`] block order and run/paragraph formatting for DOCX
//! (`w:rPr`/`w:pPr`/`w:pStyle` plus `word/styles.xml`), ODT (automatic styles), Markdown
//! (`**`/`*`/`~~`/`#`), TXT, and PDF (ordered text); RTF lives in `rich_rtf_writer.rs`. User text
//! is always escaped for the target syntax and never parsed.
use std::fmt::Write;

use crate::docx_default_xml::{docx_default_fonts, docx_default_paragraph};
use crate::docx_notes_writer::{
    build_docx_note_parts, push_docx_paragraph_runs, push_docx_text_tagged,
};
use crate::odt_notes_writer::{push_odt_paragraph_runs, OdtNotesContext};
use crate::rich_defaults::RichDefaults;
use crate::rich_doc_chart::{check_document_charts, DocxCharts};
use crate::rich_document::{
    RichAlignment, RichBlock, RichColumns, RichDocument, RichLineSpacing, RichListKind,
    RichParagraph, MAX_PARA_SPACING_TWIPS, TOC_BOOKMARK_PREFIX,
};
use crate::rich_external_image::check_document_external_images;
use crate::rich_image::check_document_images;
use crate::rich_image_writers::{
    docx_content_types, docx_external_image_paragraph, docx_external_image_relationship,
    docx_image_paragraph, docx_image_relationship, MediaParts, DOCX_PICTURE_NAMESPACES,
};
use crate::rich_link_writers::{DocxLinks, DOCX_LINK_STYLE_XML};
use crate::rich_list_writers::{
    docx_num_pr, docx_numbering_xml, has_docx_numbering, list_kind_of, plan_lists,
};
pub(crate) use crate::rich_markdown_writer::render_markdown_rich;
use crate::rich_page_frame::{
    docx_cols_xml, docx_frame_parts_and_refs, docx_line_numbers_xml, docx_page_number_start_xml,
    docx_paper, docx_section_flow_xml, docx_settings, page_text_width_twips, DocxFrameRefs,
    DOCX_SETTINGS_PART,
};
use crate::rich_page_look::{docx_body_open, docx_section_margins_and_border};
pub(crate) use crate::rich_plain_pdf::{render_plain_text, serialize_pdf_rich};
use crate::rich_rtf_writer::line_spacing_240ths;
use crate::rich_run_writers::OdtTextKey;
use crate::rich_table_writers::{push_docx_table, DocxTableContext};
use crate::rich_toc_writers::{
    docx_field_edges_cached, docx_toc_page, docx_toc_style_id, docx_toc_styles_xml, docx_toc_tabs,
    is_toc_block, odt_toc_page, odt_toc_paragraph_style, TocScope,
};
use crate::rich_word_blocks::{
    docx_borders_xml, docx_custom_style_id, docx_custom_styles_xml, docx_frame_pr_xml,
    docx_tab_stops_xml, docx_text_box_run, RichColumnLook, RichStyleDef, EO_STYLE_NS,
};
use crate::rich_word_features::RichSectionBreak;
use crate::{ConsorsOfficeError, XmlSanitizer, ZipArchiveCodec};

/// Heading font sizes in half-points for levels 1–6.
const HEADING_HALF_POINTS: [u32; 6] = [32, 28, 26, 24, 22, 22];

pub(crate) fn heading_half_points(level: u8) -> u32 {
    HEADING_HALF_POINTS[usize::from(level.clamp(1, 6)) - 1]
}

// ---------------------------------------------------------------- DOCX

const DOCX_NUMBERING_REL_ID: &str = "rIdNumbering";

/// The built-in caption style the captions of pictures, tables and figures use (9 pt italic, as the Word program's).
const DOCX_CAPTION_STYLE_XML: &str = "<w:style w:type=\"paragraph\" w:styleId=\"Caption\"><w:name w:val=\"caption\"/><w:basedOn w:val=\"Normal\"/><w:next w:val=\"Normal\"/><w:qFormat/><w:pPr><w:spacing w:after=\"200\" w:line=\"240\" w:lineRule=\"auto\"/></w:pPr><w:rPr><w:i/><w:iCs/><w:sz w:val=\"18\"/><w:szCs w:val=\"18\"/></w:rPr></w:style>";

fn docx_styles_xml(
    has_toc: bool,
    defaults: &RichDefaults,
    custom: &[RichStyleDef],
    language: Option<crate::RichDocumentLanguage>,
) -> String {
    let lang_xml = match language {
        Some(lang) => lang.docx_lang_xml(),
        None => "<w:lang w:val=\"en-US\" w:eastAsia=\"ko-KR\" w:bidi=\"ar-SA\"/>".to_string(),
    };
    let mut xml = format!(
        concat!(
            "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>",
            "<w:styles xmlns:w=\"http://schemas.openxmlformats.org/wordprocessingml/2006/main\" xmlns:eo=\"{ns}\" xmlns:w14=\"http://schemas.microsoft.com/office/word/2010/wordml\">",
            "<w:docDefaults><w:rPrDefault><w:rPr>{fonts}",
            "<w:kern w:val=\"2\"/><w:sz w:val=\"{sz}\"/><w:szCs w:val=\"22\"/>{lang}</w:rPr></w:rPrDefault>",
            "<w:pPrDefault><w:pPr>{ppr}</w:pPr></w:pPrDefault></w:docDefaults>",
            "<w:style w:type=\"paragraph\" w:default=\"1\" w:styleId=\"Normal\"><w:name w:val=\"Normal\"/><w:qFormat/></w:style>"
        ),
        fonts = docx_default_fonts(defaults),
        sz = defaults.size_half_points,
        ppr = docx_default_paragraph(defaults),
        ns = EO_STYLE_NS,
        lang = lang_xml,
    );
    for level in 1..=6u8 {
        let size = heading_half_points(level);
        let _ = write!(xml,
            concat!(
                "<w:style w:type=\"paragraph\" w:styleId=\"Heading{l}\"><w:name w:val=\"heading {l}\"/>",
                "<w:basedOn w:val=\"Normal\"/><w:next w:val=\"Normal\"/><w:qFormat/>",
                "<w:pPr><w:keepNext/><w:spacing w:before=\"240\" w:after=\"120\"/><w:outlineLvl w:val=\"{o}\"/></w:pPr>",
                "<w:rPr><w:b/><w:bCs/><w:sz w:val=\"{s}\"/><w:szCs w:val=\"{s}\"/></w:rPr></w:style>"
            ),
            l = level,
            o = level - 1,
            s = size
        );
    }
    for (id, name) in [("ListBullet", "List Bullet"), ("ListNumber", "List Number")] {
        let _ = write!(xml,
            "<w:style w:type=\"paragraph\" w:styleId=\"{id}\"><w:name w:val=\"{name}\"/><w:basedOn w:val=\"Normal\"/><w:pPr><w:contextualSpacing/></w:pPr></w:style>"
        );
    }
    xml.push_str(DOCX_CAPTION_STYLE_XML);
    xml.push_str(DOCX_LINK_STYLE_XML);
    xml.push_str(&docx_custom_styles_xml(custom));
    if has_toc {
        xml.push_str(&docx_toc_styles_xml());
    }
    xml.push_str("<w:style w:type=\"table\" w:default=\"1\" w:styleId=\"TableNormal\"><w:name w:val=\"Normal Table\"/><w:pPr><w:spacing w:after=\"0\" w:line=\"240\" w:lineRule=\"auto\"/><w:jc w:val=\"left\"/></w:pPr><w:tblPr><w:tblInd w:w=\"0\" w:type=\"dxa\"/><w:tblCellMar><w:left w:w=\"108\" w:type=\"dxa\"/><w:right w:w=\"108\" w:type=\"dxa\"/></w:tblCellMar></w:tblPr></w:style>");
    xml.push_str("</w:styles>");
    xml
}

pub(crate) fn push_docx_text(out: &mut String, text: &str) {
    push_docx_text_tagged(out, text, "w:t");
}

/// `w:line` and `w:lineRule` of a line spacing: `auto` counts 240ths of a line, `atLeast` and
/// `exact` twips; the between-lines rule has no DOCX form and is written as its equal multiple.
pub(crate) fn docx_line_attributes(spacing: RichLineSpacing) -> String {
    let (line, rule) = match spacing {
        RichLineSpacing::AtLeast(twips) => (u32::from(twips), "atLeast"),
        RichLineSpacing::Exact(twips) => (u32::from(twips), "exact"),
        other => (line_spacing_240ths(other.multiple_percent()), "auto"),
    };
    format!(" w:line=\"{line}\" w:lineRule=\"{rule}\"")
}

/// WordprocessingML `w:spacing` (line height, 240 = single) and `w:ind` for a paragraph, in
/// schema order; empty when the paragraph inherits both.
pub(crate) fn docx_paragraph_layout(p: &RichParagraph) -> String {
    let mut xml = String::new();
    if p.space_before_twips.is_some() || p.space_after_twips.is_some() || p.line_spacing.is_some() {
        xml.push_str("<w:spacing");
        if let Some(before) = p.space_before_twips {
            xml.push_str(&format!(
                " w:before=\"{}\"",
                before.min(MAX_PARA_SPACING_TWIPS)
            ));
        }
        if let Some(after) = p.space_after_twips {
            xml.push_str(&format!(
                " w:after=\"{}\"",
                after.min(MAX_PARA_SPACING_TWIPS)
            ));
        }
        if let Some(spacing) = p.line_spacing {
            xml.push_str(&docx_line_attributes(spacing));
        }
        xml.push_str("/>");
    }
    if p.left_indent_twips.is_some()
        || p.right_indent_twips.is_some()
        || p.first_line_indent_twips.is_some()
    {
        xml.push_str("<w:ind");
        if let Some(left) = p.left_indent_twips {
            xml.push_str(&format!(" w:left=\"{left}\""));
        }
        if let Some(right) = p.right_indent_twips {
            xml.push_str(&format!(" w:right=\"{right}\""));
        }
        match p.first_line_indent_twips {
            Some(first) if first >= 0 => xml.push_str(&format!(" w:firstLine=\"{first}\"")),
            Some(hanging) => {
                xml.push_str(&format!(" w:hanging=\"{}\"", hanging.unsigned_abs()));
            }
            None => {}
        }
        xml.push_str("/>");
    }
    xml
}

/// `run` is the list (see `rich_list_writers`) a list paragraph belongs to.
#[expect(
    clippy::too_many_arguments,
    reason = "single-pass DOCX paragraph writer shares links, styles, and paraId dedup state"
)]
fn push_docx_paragraph(
    out: &mut String,
    p: &RichParagraph,
    run: Option<usize>,
    links: &mut DocxLinks,
    field: &(String, &str),
    sect_pr: Option<&str>,
    styles: &[RichStyleDef],
    seen_para_ids: &mut std::collections::HashSet<String>,
) {
    // Lossless preservation (PD-541): when the paragraph originated from DOCX, no semantic field
    // changed since read, no structural wrapper (list numbering, section break, TOC, bookmark,
    // text box) overrides it, and its `w14:paraId` has not already been emitted, re-emit the
    // validated verbatim `<w:p>...</w:p>` bytes.
    if run.is_none()
        && field.0.is_empty()
        && field.1.is_empty()
        && sect_pr.is_none()
        && p.toc.is_none()
        && p.bookmark.is_none()
        && p.word.text_boxes.is_empty()
        && p.word.style_name.is_none()
        && !p.word.column_break_before
    {
        if let Some(preserved) = p.word.source_xml.as_ref() {
            if preserved.fingerprint == crate::docx_lossless::docx_paragraph_fingerprint(p)
                && crate::docx_lossless::is_valid_preserved_docx_paragraph(&preserved.raw_xml)
            {
                let para_id = crate::docx_lossless::extract_docx_para_id(&preserved.raw_xml);
                let id_unique = para_id
                    .as_deref()
                    .is_none_or(|id| !seen_para_ids.contains(id));
                if id_unique {
                    if let Some(id) = para_id {
                        seen_para_ids.insert(id);
                    }
                    out.push_str(&preserved.raw_xml);
                    return;
                }
            }
        }
    }
    out.push_str("<w:p>");
    let list_kind = list_kind_of(p);
    let is_task = list_kind == Some(RichListKind::Task) && p.toc.is_none();
    let style = if let Some(role) = p.toc {
        Some(docx_toc_style_id(role, p.block_source()))
    } else if (1..=6).contains(&p.heading_level) {
        Some(format!("Heading{}", p.heading_level))
    } else if p.caption {
        Some("Caption".to_string())
    } else if let Some(id) = p
        .word
        .style_name
        .as_deref()
        .and_then(|n| docx_custom_style_id(styles, n))
    {
        Some(id)
    } else {
        list_kind.and_then(|kind| match kind {
            RichListKind::Bullet => Some("ListBullet".to_string()),
            RichListKind::Ordered => Some("ListNumber".to_string()),
            RichListKind::Task => None,
        })
    };
    let jc = p.alignment.map(|a| match a {
        RichAlignment::Left => "left",
        RichAlignment::Center => "center",
        RichAlignment::Right => "right",
        RichAlignment::Justify => "both",
        RichAlignment::Distribute => "distribute",
    });
    let mut layout = docx_paragraph_layout(p);
    if is_task && p.left_indent_twips.is_none() && p.first_line_indent_twips.is_none() {
        let left = 720 * (u32::from(p.list_level.min(8)) + 1);
        layout.push_str(&format!("<w:ind w:left=\"{left}\" w:hanging=\"360\"/>"));
    }
    let tabs = if p.toc.is_some() {
        docx_toc_tabs(p)
    } else {
        docx_tab_stops_xml(&p.word.tab_stops)
    };
    let frame_pr = docx_frame_pr_xml(p.word.drop_cap);
    let borders = docx_borders_xml(&p.word);
    let num_run = run.filter(|_| !is_task);
    if style.is_some()
        || num_run.is_some()
        || jc.is_some()
        || !layout.is_empty()
        || !tabs.is_empty()
        || !frame_pr.is_empty()
        || !borders.is_empty()
        || p.page_break_before
        || p.keep_next
        || p.keep_lines
        || p.widow_control
        || p.word.suppress_line_numbers
        || (1..=9).contains(&p.word.outline_level)
        || sect_pr.is_some()
    {
        out.push_str("<w:pPr>");
        if let Some(s) = style {
            out.push_str(&format!("<w:pStyle w:val=\"{s}\"/>"));
        }
        if p.keep_next {
            out.push_str("<w:keepNext/>");
        }
        if p.keep_lines {
            out.push_str("<w:keepLines/>");
        }
        if p.page_break_before {
            out.push_str("<w:pageBreakBefore/>");
        }
        out.push_str(&frame_pr);
        if p.widow_control {
            out.push_str("<w:widowControl/>");
        }
        if let Some(run) = num_run {
            out.push_str(&docx_num_pr(run, p));
        }
        if p.word.suppress_line_numbers {
            out.push_str("<w:suppressLineNumbers/>");
        }
        out.push_str(&borders);
        out.push_str(&tabs);
        out.push_str(&layout);
        if let Some(j) = jc {
            out.push_str(&format!("<w:jc w:val=\"{j}\"/>"));
        }
        if (1..=9).contains(&p.word.outline_level) {
            out.push_str(&format!(
                "<w:outlineLvl w:val=\"{}\"/>",
                p.word.outline_level - 1
            ));
        }
        if let Some(sp) = sect_pr {
            out.push_str(sp);
        }
        out.push_str("</w:pPr>");
    }
    out.push_str(&field.0);
    if p.word.column_break_before {
        out.push_str("<w:r><w:br w:type=\"column\"/></w:r>");
    }
    if let Some(number) = p.bookmark {
        out.push_str(&format!(
            "<w:bookmarkStart w:id=\"{number}\" w:name=\"{TOC_BOOKMARK_PREFIX}{number}\"/>"
        ));
    }
    if is_task {
        let (val, glyph) = if p.task_checked {
            ("1", "\u{2612}")
        } else {
            ("0", "\u{2610}")
        };
        out.push_str(&format!(
            concat!(
                "<w:sdt><w:sdtPr><w14:checkbox><w14:checked w14:val=\"{val}\"/>",
                "<w14:checkedState w14:val=\"2612\" w14:font=\"MS Gothic\"/>",
                "<w14:uncheckedState w14:val=\"2610\" w14:font=\"MS Gothic\"/>",
                "</w14:checkbox></w:sdtPr><w:sdtContent><w:r><w:t>{glyph}</w:t></w:r></w:sdtContent></w:sdt>",
                "<w:r><w:t xml:space=\"preserve\"> </w:t></w:r>"
            ),
            val = val,
            glyph = glyph,
        ));
    }
    push_docx_paragraph_runs(out, p, links);
    for text_box in &p.word.text_boxes {
        let index = links.next_text_box();
        let mut body = String::new();
        for inner in &text_box.paragraphs {
            push_docx_paragraph(
                &mut body,
                inner,
                None,
                links,
                &(String::new(), ""),
                None,
                styles,
                seen_para_ids,
            );
        }
        if text_box.paragraphs.is_empty() {
            body.push_str("<w:p/>");
        }
        out.push_str(&docx_text_box_run(index, text_box, &body));
    }
    out.push_str(&docx_toc_page(p));
    if let Some(number) = p.bookmark {
        out.push_str(&format!("<w:bookmarkEnd w:id=\"{number}\"/>"));
    }
    out.push_str(field.1);
    out.push_str("</w:p>");
}

/// Relationship id offset of the first picture (`rId1` is the style sheet).
const DOCX_FIRST_IMAGE_REL: usize = 2;
const DOCX_MEDIA_DIR: &str = "word/media";

pub(crate) fn pack_docx_rich(doc: &RichDocument) -> Result<Vec<u8>, ConsorsOfficeError> {
    let entries = docx_rich_entries(doc)?;
    ZipArchiveCodec::pack_compressed(&entries)
}

#[expect(
    clippy::too_many_arguments,
    reason = "DOCX package finalization assembles section, note, theme, and citation parts"
)]
fn finish_docx_package(
    doc: &RichDocument,
    mut body: String,
    rels: &str,
    core_xml: String,
    styles: String,
    lists: &crate::rich_list_writers::ListPlan,
    links: DocxLinks,
    media: MediaParts,
    image_rels: String,
    mut frame: DocxFrameRefs,
    frame_entries: Vec<(String, Vec<u8>)>,
    charts: DocxCharts,
    last_cols: (
        Option<RichColumns>,
        Option<RichColumnLook>,
        Option<&[crate::rich_word_blocks::RichColumnSpec]>,
    ),
    cur_section_idx: usize,
    first_section_end: Option<usize>,
    page_num_type_xml: &str,
    section_start: Option<RichSectionBreak>,
    line_numbers_xml: &str,
) -> Result<Vec<(String, Vec<u8>)>, ConsorsOfficeError> {
    let defaults = RichDefaults::of(doc);
    let note_parts = build_docx_note_parts(doc)?;
    frame.relationships.push_str(&note_parts.relationships);
    frame.content_types.push_str(&note_parts.content_types);
    let pf = &doc.page_frame;
    let settings = docx_settings(
        pf.binding,
        pf.even_odd_different,
        doc.track_changes,
        defaults.tab_stop_twips,
        pf.hyphenation,
        pf.page_color.is_some() || pf.page_image.is_some() || pf.page_fill.is_some(),
        doc.protection.as_deref(),
        pf.drawing_grid,
    );
    frame.relationships.push_str(&settings.1);
    frame.content_types.push_str(&settings.2);
    let theme_xml = crate::rich_doc_design::register_docx_theme(
        doc.theme.as_deref(),
        &mut frame.relationships,
        &mut frame.content_types,
    );
    let (last_paper, last_margins, last_binding, last_border) =
        doc.page_frame.effective_section(cur_section_idx);
    let pg_sz = docx_paper(last_paper.as_ref());
    let pg_mar = docx_section_margins_and_border(last_margins.as_ref(), last_binding, last_border);
    let (last_source, last_direction, last_grid, last_text_direction) =
        doc.page_frame.effective_section_flow(cur_section_idx);
    let last_flow_xml = docx_section_flow_xml(
        last_source,
        last_direction,
        last_grid,
        last_text_direction,
        last_paper.as_ref(),
        last_margins.as_ref(),
    );
    let last_cols_xml = docx_cols_xml(
        last_cols.0,
        last_cols.1,
        last_cols.2,
        last_paper.as_ref(),
        last_margins.as_ref(),
    );
    let (refs, title_pg, pg_num_xml) = if first_section_end.is_none() {
        (frame.section.as_str(), frame.title_pg, page_num_type_xml)
    } else {
        ("", "", "")
    };
    let last_type = section_start.map_or(String::new(), |k| {
        format!("<w:type w:val=\"{}\"/>", k.wire_name())
    });
    body.push_str(&format!(
        "<w:sectPr>{refs}{last_type}{pg_sz}{pg_mar}{last_flow_xml}{line_numbers_xml}{pg_num_xml}{last_cols_xml}{title_pg}</w:sectPr>"
    ));
    body.push_str("</w:body></w:document>");

    let has_lists = has_docx_numbering(lists);
    let numbering = has_lists.then(|| docx_numbering_xml(lists));
    // The sources of the citations are a custom XML part with its own relationship and content type (PD-457).
    let bibliography = doc.bibliography.as_ref().map(|b| b.docx_parts());
    let content_types = docx_content_types(
        &media,
        has_lists,
        &format!(
            "{}{}{}",
            frame.content_types,
            charts.content_types,
            bibliography
                .as_ref()
                .map_or("", |b| b.content_type_override.as_str())
        ),
    );
    let numbering_rel = if has_lists {
        format!(
            "<Relationship Id=\"{DOCX_NUMBERING_REL_ID}\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering\" Target=\"numbering.xml\"/>"
        )
    } else {
        String::new()
    };
    let doc_rels = format!(
        concat!(
            "<?xml version=\"1.0\" encoding=\"UTF-8\"?>",
            "<Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\">",
            "<Relationship Id=\"rId1\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles\" Target=\"styles.xml\"/>",
            "{}{}{}{}{}{}</Relationships>"
        ),
        numbering_rel,
        image_rels,
        links.relationships(),
        frame.relationships,
        charts.relationships,
        bibliography
            .as_ref()
            .map_or("", |b| b.document_relationship.as_str())
    );

    for xml in [&body, &core_xml, &styles, &doc_rels]
        .into_iter()
        .chain(numbering.as_ref())
    {
        XmlSanitizer::validate_safe_xml(xml)?;
    }
    let bibliography_entries = bibliography.map(|b| b.entries).unwrap_or_default();
    for (_, part_bytes) in frame_entries.iter().chain(&bibliography_entries) {
        if let Ok(xml) = std::str::from_utf8(part_bytes) {
            XmlSanitizer::validate_safe_xml(xml)?;
        }
    }

    let mut entries = vec![
        (
            "[Content_Types].xml".to_string(),
            content_types.into_bytes(),
        ),
        ("_rels/.rels".to_string(), rels.as_bytes().to_vec()),
        ("word/document.xml".to_string(), body.into_bytes()),
        (
            "word/_rels/document.xml.rels".to_string(),
            doc_rels.into_bytes(),
        ),
        ("word/styles.xml".to_string(), styles.into_bytes()),
        ("docProps/core.xml".to_string(), core_xml.into_bytes()),
    ];
    if let Some(numbering) = numbering {
        entries.push(("word/numbering.xml".to_string(), numbering.into_bytes()));
    }
    // The settings part holds fixed flags only, so it needs no scan.
    entries.push((DOCX_SETTINGS_PART.to_string(), settings.0.into_bytes()));
    if let Some(xml) = theme_xml {
        XmlSanitizer::validate_safe_xml(&xml)?;
        entries.push((
            crate::rich_doc_design::DOCX_THEME_PART.to_string(),
            xml.into_bytes(),
        ));
    }
    entries.extend(note_parts.entries);
    entries.extend(frame_entries);
    entries.extend(bibliography_entries);
    entries.extend(charts.entries);
    entries.extend(media.into_entries());
    Ok(entries)
}

pub(crate) fn docx_rich_entries(
    doc: &RichDocument,
) -> Result<Vec<(String, Vec<u8>)>, ConsorsOfficeError> {
    check_document_images(doc)?;
    check_document_external_images(doc)?;
    crate::rich_form_controls::check_document_form_controls(doc)?;
    crate::rich_word_blocks::check_document_text_boxes(doc)?;
    check_document_charts(doc)?;
    let rels = concat!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\"?>",
        "<Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\">",
        "<Relationship Id=\"rId1\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument\" Target=\"word/document.xml\"/>",
        "<Relationship Id=\"rId2\" Type=\"http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties\" Target=\"docProps/core.xml\"/>",
        "</Relationships>"
    );
    let core_xml = crate::ooxml_shared_parts::document_properties_xml(doc);
    let defaults = RichDefaults::of(doc);
    let styles = docx_styles_xml(
        doc.blocks.iter().any(is_toc_block),
        &defaults,
        &doc.styles,
        doc.language,
    );
    let lists = plan_lists(&doc.blocks);

    let mut body = String::with_capacity(1024);
    body.push_str("<?xml version=\"1.0\" encoding=\"UTF-8\"?>");
    body.push_str(
        "<w:document xmlns:w=\"http://schemas.openxmlformats.org/wordprocessingml/2006/main\" xmlns:w14=\"http://schemas.microsoft.com/office/word/2010/wordml\" xmlns:m=\"http://schemas.openxmlformats.org/officeDocument/2006/math\"",
    );
    body.push_str(DOCX_PICTURE_NAMESPACES);
    if doc.page_frame.page_image.is_some() || doc.page_frame.page_fill.is_some() {
        body.push_str(crate::rich_page_look::DOCX_BACKGROUND_NAMESPACES);
    }
    let mut media = MediaParts::new();
    let mut image_rels = String::new();
    let page_image_rel = doc.page_frame.page_image.as_ref().map(|img| {
        let picture = media.add(DOCX_MEDIA_DIR, img);
        let rel_id = format!("rId{}", picture.part + DOCX_FIRST_IMAGE_REL - 1);
        if picture.first_use {
            let target = picture.path.strip_prefix("word/").unwrap_or(&picture.path);
            image_rels.push_str(&docx_image_relationship(&rel_id, target));
        }
        rel_id
    });
    body.push_str(&docx_body_open(
        doc.page_frame.page_color,
        page_image_rel.as_deref(),
        doc.page_frame.page_image_tile,
        doc.page_frame.page_fill.as_ref(),
    ));
    let mut external_img_seq = 0usize;
    let mut charts = DocxCharts::default();
    let mut links = DocxLinks::default();
    let mut seen_para_ids = std::collections::HashSet::new();
    let mut toc_scope = TocScope::docx();
    let mut toc_field_cache = None;
    let section_page_xml = |section_idx: usize| -> (String, String) {
        let (paper, margins, binding, border) = doc.page_frame.effective_section(section_idx);
        (
            docx_paper(paper.as_ref()),
            docx_section_margins_and_border(margins.as_ref(), binding, border),
        )
    };
    // The column layout of a paragraph: the columns, their look and their individual widths and gaps (a change of any ends a section).
    type ColumnKey = (
        Option<RichColumns>,
        Option<RichColumnLook>,
        Option<Box<[crate::rich_word_blocks::RichColumnSpec]>>,
    );
    let column_key = |p: &RichParagraph| -> ColumnKey {
        (p.columns, p.word.column_look, p.word.column_specs.clone())
    };
    let mut section_end_cols: Vec<Option<ColumnKey>> = vec![None; doc.blocks.len()];
    let mut seen_later_para: Option<ColumnKey> = None;
    let mut last_para_cols: ColumnKey = (None, None, None);
    for (idx, block) in doc.blocks.iter().enumerate().rev() {
        if let RichBlock::Paragraph(p) = block {
            if seen_later_para.is_none() {
                last_para_cols = column_key(p);
            } else if seen_later_para != Some(column_key(p)) {
                section_end_cols[idx] = Some(column_key(p));
            }
            seen_later_para = Some(column_key(p));
        }
    }
    // A section break ends a section at its paragraph, as a change of columns does.
    for (idx, block) in doc.blocks.iter().enumerate() {
        if let RichBlock::Paragraph(p) = block {
            if p.section_break.is_some() && section_end_cols[idx].is_none() {
                section_end_cols[idx] = Some(column_key(p));
            }
        }
    }
    let line_numbers_xml = docx_line_numbers_xml(doc.page_frame.line_numbers);
    let page_num_type_xml = docx_page_number_start_xml(doc.page_frame.page_start);
    // How the section that the next `w:sectPr` closes began (the break before it); the first one starts the document.
    let mut section_start: Option<RichSectionBreak> = None;
    let mut cur_section_idx = 0usize;
    let text_width_twips = page_text_width_twips(&doc.page_frame);
    let (frame_entries, frame) = docx_frame_parts_and_refs(&doc.page_frame);
    // The frame belongs to the first section: its references and `titlePg` go on the `sectPr` that ends it, the later sections
    // inherit them (a section with none of its own would show no header at all).
    let first_section_end = section_end_cols.iter().position(Option::is_some);
    for (index, block) in doc.blocks.iter().enumerate() {
        toc_scope.enter(&mut body, &doc.blocks, index);
        match block {
            RichBlock::Paragraph(p) => {
                let edges = docx_field_edges_cached(&doc.blocks, index, &mut toc_field_cache);
                let inline_sect = section_end_cols[index].as_ref().map(|(cols, look, specs)| {
                    let (sec_paper, sec_margins, _, _) =
                        doc.page_frame.effective_section(cur_section_idx);
                    let (sec_source, sec_direction, sec_grid, sec_text_direction) =
                        doc.page_frame.effective_section_flow(cur_section_idx);
                    let flow_xml = docx_section_flow_xml(
                        sec_source,
                        sec_direction,
                        sec_grid,
                        sec_text_direction,
                        sec_paper.as_ref(),
                        sec_margins.as_ref(),
                    );
                    let (pg_sz, pg_mar) = section_page_xml(cur_section_idx);
                    let cols_xml = docx_cols_xml(
                        *cols,
                        *look,
                        specs.as_deref(),
                        sec_paper.as_ref(),
                        sec_margins.as_ref(),
                    );
                    let (refs, title_pg, pg_num_xml) = if first_section_end == Some(index) {
                        (
                            frame.section.as_str(),
                            frame.title_pg,
                            page_num_type_xml.as_str(),
                        )
                    } else {
                        ("", "", "")
                    };
                    // A section break names how the section after it begins, which the `w:type` of that section's own
                    // `w:sectPr` says: this one carries the type of the break before. A change of columns alone is continuous.
                    let kind = match p.section_break {
                        Some(next) => {
                            cur_section_idx += 1;
                            section_start.replace(next).map(RichSectionBreak::wire_name)
                        }
                        None => Some("continuous"),
                    };
                    let type_xml = kind.map_or(String::new(), |k| format!("<w:type w:val=\"{k}\"/>"));
                    format!("<w:sectPr>{refs}{type_xml}{pg_sz}{pg_mar}{flow_xml}{line_numbers_xml}{pg_num_xml}{cols_xml}{title_pg}</w:sectPr>")
                });
                push_docx_paragraph(
                    &mut body,
                    p,
                    lists.block_run[index],
                    &mut links,
                    &edges,
                    inline_sect.as_deref(),
                    &doc.styles,
                    &mut seen_para_ids,
                );
            }
            RichBlock::Image(img) => {
                let picture = media.add(DOCX_MEDIA_DIR, img);
                let rel_id = format!("rId{}", picture.part + DOCX_FIRST_IMAGE_REL - 1);
                if picture.first_use {
                    let target = picture.path.strip_prefix("word/").unwrap_or(&picture.path);
                    image_rels.push_str(&docx_image_relationship(&rel_id, target));
                }
                body.push_str(&docx_image_paragraph(img, picture.ordinal, &rel_id));
            }
            RichBlock::ExternalImage(ext) => {
                external_img_seq += 1;
                let rel_id = format!("rIdExtImg{external_img_seq}");
                image_rels.push_str(&docx_external_image_relationship(&rel_id, ext.target()));
                // Drawing IDs offset past embedded media ordinals to keep wp:docPr IDs unique.
                let drawing_id = 100_000 + external_img_seq;
                body.push_str(&docx_external_image_paragraph(ext, drawing_id, &rel_id));
            }
            RichBlock::Table(table) => {
                let mut ctx = DocxTableContext {
                    links: &mut links,
                    media: &mut media,
                    image_rels: &mut image_rels,
                    first_image_rel: DOCX_FIRST_IMAGE_REL,
                    media_dir: DOCX_MEDIA_DIR,
                    text_width_twips,
                };
                push_docx_table(&mut body, table, &mut ctx);
                // A table cannot end the body or touch another table without a paragraph.
                body.push_str("<w:p/>");
            }
            RichBlock::Chart(chart) => {
                body.push_str(&charts.add(chart)?);
            }
        }
    }
    toc_scope.enter(&mut body, &doc.blocks, doc.blocks.len());
    finish_docx_package(
        doc,
        body,
        rels,
        core_xml,
        styles,
        &lists,
        links,
        media,
        image_rels,
        frame,
        frame_entries,
        charts,
        (
            last_para_cols.0,
            last_para_cols.1,
            last_para_cols.2.as_deref(),
        ),
        cur_section_idx,
        first_section_end,
        &page_num_type_xml,
        section_start,
        &line_numbers_xml,
    )
}

// ---------------------------------------------------------------- ODT

/// Interned automatic-style keys, in first-use order.
pub(crate) struct StyleTable<K: Eq + std::hash::Hash + Clone> {
    pub(crate) keys: Vec<K>,
    pub(crate) index: std::collections::HashMap<K, usize>,
}

impl<K: Eq + std::hash::Hash + Clone> StyleTable<K> {
    pub(crate) fn new() -> Self {
        Self {
            keys: Vec::new(),
            index: std::collections::HashMap::new(),
        }
    }

    pub(crate) fn intern(&mut self, key: &K) -> usize {
        if let Some(&pos) = self.index.get(key) {
            return pos;
        }
        self.keys.push(key.clone());
        let pos = self.keys.len();
        self.index.insert(key.clone(), pos);
        pos
    }
}

/// Automatic paragraph style identity.
#[derive(Clone, PartialEq, Eq, Hash, Default)]
pub(crate) struct OdtParaKey {
    pub(crate) align: Option<RichAlignment>,
    pub(crate) level: u8,
    pub(crate) left_twips: Option<u32>,
    pub(crate) right_twips: Option<u32>,
    pub(crate) first_line_twips: Option<i32>,
    pub(crate) line_spacing: Option<RichLineSpacing>,
    pub(crate) space_before_twips: Option<u32>,
    pub(crate) space_after_twips: Option<u32>,
    pub(crate) page_break: bool,
    pub(crate) keep_next: bool,
    pub(crate) keep_lines: bool,
    pub(crate) widow_control: bool,
    /// Optional 1-based section master-page switch (`style:master-page-name="Section{n}"`; PD-474).
    pub(crate) master_page: Option<usize>,
}

pub(crate) fn push_odt_text(out: &mut String, text: &str) {
    for (l_idx, line) in text.split('\n').enumerate() {
        if l_idx > 0 {
            out.push_str("<text:line-break/>");
        }
        for (t_idx, seg) in line.split('\t').enumerate() {
            if t_idx > 0 {
                out.push_str("<text:tab/>");
            }
            out.push_str(&XmlSanitizer::escape(seg));
        }
    }
}

pub(crate) fn push_odt_paragraph(
    body: &mut String,
    p: &RichParagraph,
    para_styles: &mut StyleTable<OdtParaKey>,
    text_styles: &mut StyleTable<OdtTextKey>,
    notes_ctx: &mut OdtNotesContext,
) {
    let mut unused_toc_masters = Vec::new();
    push_odt_paragraph_with_master(
        body,
        p,
        None,
        &mut unused_toc_masters,
        para_styles,
        text_styles,
        notes_ctx,
    );
}

pub(crate) fn push_odt_paragraph_with_master(
    body: &mut String,
    p: &RichParagraph,
    master_page: Option<usize>,
    toc_master_styles: &mut Vec<(String, String, usize)>,
    para_styles: &mut StyleTable<OdtParaKey>,
    text_styles: &mut StyleTable<OdtTextKey>,
    notes_ctx: &mut OdtNotesContext,
) {
    let outline_level = if (1..=9).contains(&p.word.outline_level) {
        p.word.outline_level
    } else if (1..=6).contains(&p.heading_level) {
        p.heading_level
    } else {
        0
    };
    let level = if (1..=6).contains(&p.heading_level) {
        p.heading_level
    } else {
        0
    };
    let key = OdtParaKey {
        align: p.alignment,
        level,
        left_twips: p.left_indent_twips,
        right_twips: p.right_indent_twips,
        first_line_twips: p.first_line_indent_twips,
        line_spacing: p.line_spacing,
        space_before_twips: p.space_before_twips.map(|v| v.min(MAX_PARA_SPACING_TWIPS)),
        space_after_twips: p.space_after_twips.map(|v| v.min(MAX_PARA_SPACING_TWIPS)),
        page_break: p.page_break_before,
        keep_next: p.keep_next,
        keep_lines: p.keep_lines,
        widow_control: p.widow_control,
        master_page,
    };
    let style_attr = if let Some(role) = p.toc {
        let base = odt_toc_paragraph_style(role, p);
        if let Some(n) = master_page {
            let derived = format!("{base}_20_Sec{n}");
            if !toc_master_styles
                .iter()
                .any(|(name, _, _)| *name == derived)
            {
                toc_master_styles.push((derived.clone(), base, n));
            }
            format!(" text:style-name=\"{derived}\"")
        } else {
            format!(" text:style-name=\"{base}\"")
        }
    } else if key == OdtParaKey::default() {
        String::new()
    } else {
        format!(" text:style-name=\"P{}\"", para_styles.intern(&key))
    };
    if outline_level > 0 {
        body.push_str(&format!(
            "<text:h text:outline-level=\"{outline_level}\"{style_attr}>"
        ));
    } else {
        body.push_str(&format!("<text:p{style_attr}>"));
    }
    if let Some(number) = p.bookmark {
        body.push_str(&format!(
            "<text:bookmark-start text:name=\"{TOC_BOOKMARK_PREFIX}{number}\"/>"
        ));
    }
    push_odt_paragraph_runs(body, p, text_styles, notes_ctx);
    body.push_str(&odt_toc_page(p));
    if let Some(number) = p.bookmark {
        body.push_str(&format!(
            "<text:bookmark-end text:name=\"{TOC_BOOKMARK_PREFIX}{number}\"/>"
        ));
    }
    body.push_str(if level > 0 { "</text:h>" } else { "</text:p>" });
}

/// Twips as a point length with at most two decimals (`36pt`, `7.5pt`).
pub(crate) fn odt_twips_to_pt(twips: i64) -> String {
    let sign = if twips < 0 { "-" } else { "" };
    let abs = twips.unsigned_abs();
    let (whole, tenths_of_twip) = (abs / 20, abs % 20 * 5);
    if tenths_of_twip == 0 {
        format!("{sign}{whole}pt")
    } else {
        format!("{sign}{whole}.{tenths_of_twip:02}pt")
    }
}

/// `style:style` XML of one paragraph style (1-based `number`).
pub(crate) fn odt_para_style_xml(number: usize, key: &OdtParaKey) -> String {
    let OdtParaKey {
        align,
        level,
        left_twips,
        right_twips,
        first_line_twips,
        line_spacing,
        space_before_twips,
        space_after_twips,
        page_break,
        keep_next,
        keep_lines,
        widow_control,
        master_page,
    } = key;
    let master_attr = master_page.map_or_else(String::new, |n| {
        format!(" style:master-page-name=\"Section{n}\"")
    });
    let mut styles = format!(
        "<style:style style:name=\"P{number}\" style:family=\"paragraph\"{master_attr}><style:paragraph-properties"
    );
    if let Some(a) = align {
        let (v, justify_single_word) = match a {
            RichAlignment::Left => ("start", false),
            RichAlignment::Center => ("center", false),
            RichAlignment::Right => ("end", false),
            RichAlignment::Justify => ("justify", false),
            RichAlignment::Distribute => ("justify", true),
        };
        styles.push_str(&format!(" fo:text-align=\"{v}\""));
        if justify_single_word {
            styles.push_str(" style:justify-single-word=\"true\"");
        }
    }
    if let Some(before) = space_before_twips {
        styles.push_str(&format!(
            " fo:margin-top=\"{}\"",
            odt_twips_to_pt(i64::from((*before).min(MAX_PARA_SPACING_TWIPS)))
        ));
    }
    if let Some(after) = space_after_twips {
        styles.push_str(&format!(
            " fo:margin-bottom=\"{}\"",
            odt_twips_to_pt(i64::from((*after).min(MAX_PARA_SPACING_TWIPS)))
        ));
    }
    if let Some(left) = left_twips {
        styles.push_str(&format!(
            " fo:margin-left=\"{}\"",
            odt_twips_to_pt(i64::from(*left))
        ));
    }
    if let Some(right) = right_twips {
        styles.push_str(&format!(
            " fo:margin-right=\"{}\"",
            odt_twips_to_pt(i64::from(*right))
        ));
    }
    if let Some(first) = first_line_twips {
        styles.push_str(&format!(
            " fo:text-indent=\"{}\"",
            odt_twips_to_pt(i64::from(*first))
        ));
    }
    match line_spacing {
        Some(RichLineSpacing::Multiple(percent)) => {
            styles.push_str(&format!(" fo:line-height=\"{percent}%\""));
        }
        Some(RichLineSpacing::Exact(twips)) => styles.push_str(&format!(
            " fo:line-height=\"{}\"",
            odt_twips_to_pt(i64::from(*twips))
        )),
        Some(RichLineSpacing::AtLeast(twips)) => styles.push_str(&format!(
            " style:line-height-at-least=\"{}\"",
            odt_twips_to_pt(i64::from(*twips))
        )),
        Some(RichLineSpacing::Between(twips)) => styles.push_str(&format!(
            " style:line-spacing=\"{}\"",
            odt_twips_to_pt(i64::from(*twips))
        )),
        None => {}
    }
    if *page_break {
        styles.push_str(" fo:break-before=\"page\"");
    }
    if *keep_next {
        styles.push_str(" fo:keep-with-next=\"always\"");
    }
    if *keep_lines {
        styles.push_str(" fo:keep-together=\"always\"");
    }
    if *widow_control {
        styles.push_str(" fo:orphans=\"2\" fo:widows=\"2\"");
    }
    styles.push_str("/>");
    if *level > 0 {
        styles.push_str(&format!(
            "<style:text-properties fo:font-size=\"{}pt\" fo:font-weight=\"bold\"/>",
            heading_half_points(*level) / 2
        ));
    }
    styles.push_str("</style:style>");
    styles
}

pub(crate) use crate::odt_rich_writer::pack_odt_rich;
