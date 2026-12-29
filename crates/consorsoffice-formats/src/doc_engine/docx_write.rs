//! DOCX writer for [`RichDocument`] and [`OoxmlDocxPayload`] backed by `docx4-xml` validation
//! and `docx4-opc` ZIP packaging.

use std::collections::HashSet;
use std::fmt::Write as _;

use crate::office_codecs::OoxmlDocxPayload;
use crate::rich_defaults::RichDefaults;
use crate::rich_doc_chart::{check_document_charts, DocxCharts};
use crate::rich_document::{
    RichAlignment, RichBlock, RichColumns, RichDocument, RichListKind, RichParagraph,
    TOC_BOOKMARK_PREFIX,
};
use crate::rich_external_image::check_document_external_images;
use crate::rich_image::check_document_images;
use crate::rich_image_writers::{
    docx_content_types, docx_external_image_paragraph, docx_external_image_relationship,
    docx_image_paragraph, docx_image_relationship, MediaParts, DOCX_PICTURE_NAMESPACES,
};
use crate::rich_link_writers::{DocxLinks, DOCX_LINK_STYLE_XML};
use crate::rich_list_writers::{
    docx_num_pr, docx_num_pr_with_id, docx_numbering_xml, has_docx_numbering, list_kind_of,
    plan_lists, push_docx_abstract_num_xml, push_docx_num_xml,
};
use crate::rich_page_frame::{
    docx_cols_xml, docx_frame_parts_and_refs_with_pool, docx_line_numbers_xml,
    docx_page_number_start_xml, docx_paper, docx_section_flow_xml, docx_settings,
    page_text_width_twips, DocxFrameRefs, DOCX_SETTINGS_PART,
};
use crate::rich_page_look::{docx_body_open, docx_section_margins_and_border};
use crate::rich_word_blocks::{
    docx_borders_xml, docx_custom_style_id, docx_custom_styles_xml, docx_frame_pr_xml,
    docx_tab_stops_xml, docx_text_box_run, RichColumnLook, RichStyleDef, EO_STYLE_NS,
};
use crate::rich_word_features::RichSectionBreak;
use crate::ZipArchiveCodec;
use crate::{ConsorsOfficeError, XmlSanitizer};

use super::consorsoffice_xml_limits;
use super::docx_write_helpers::{
    build_docx_note_parts, docx_default_fonts, docx_default_paragraph, docx_field_edges_cached,
    docx_paragraph_layout, docx_toc_page, docx_toc_style_id, docx_toc_styles_xml, docx_toc_tabs,
    heading_half_points, is_toc_block, paragraph_utf16_len, push_docx_paragraph_runs_with_perm,
    push_docx_table, table_utf16_len, DocxPermTracker, DocxTableContext, DocxTocScope,
};

const DOCX_NUMBERING_REL_ID: &str = "rIdNumbering";
const DOCX_FIRST_IMAGE_REL: usize = 2;
const DOCX_MEDIA_DIR: &str = "word/media";

const DOCX_CAPTION_STYLE_XML: &str = "<w:style w:type=\"paragraph\" w:styleId=\"Caption\"><w:name w:val=\"caption\"/><w:basedOn w:val=\"Normal\"/><w:next w:val=\"Normal\"/><w:qFormat/><w:pPr><w:spacing w:after=\"200\" w:line=\"240\" w:lineRule=\"auto\"/></w:pPr><w:rPr><w:i/><w:iCs/><w:sz w:val=\"18\"/><w:szCs w:val=\"18\"/></w:rPr></w:style>";

fn validate_docx_xml(xml: &str) -> Result<(), ConsorsOfficeError> {
    XmlSanitizer::validate_safe_xml(xml)?;
    docx4_xml::parse_xml_bytes(xml.as_bytes(), &consorsoffice_xml_limits())
        .map(|_| ())
        .map_err(super::map_xml_error)
}

fn pack_opc_entries(entries: Vec<(String, Vec<u8>)>) -> Result<Vec<u8>, ConsorsOfficeError> {
    ZipArchiveCodec::pack_compressed(&entries)
}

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
        let _ = write!(
            xml,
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
        let _ = write!(
            xml,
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

struct SurgicalParagraphContext<'a> {
    pkg: &'a crate::docx_patcher::DocxPreservedPackage,
    preservation_ctx: &'a crate::docx_lossless::DocxPreservationContext<'a>,
    lists: &'a crate::rich_list_writers::ListPlan,
    run_num_ids: std::collections::HashMap<usize, u32>,
    def_abstract_ids: std::collections::HashMap<usize, u32>,
    extra_numbering_abstract: String,
    extra_numbering_nums: String,
    new_custom_style_ids: std::collections::HashMap<String, String>,
    extra_custom_styles_xml: String,
}

impl<'a> SurgicalParagraphContext<'a> {
    fn resolve_num_id(&mut self, run_idx: usize, links: &mut DocxLinks) -> u32 {
        if let Some(&id) = self.run_num_ids.get(&run_idx) {
            return id;
        }
        let def_idx = self.lists.runs[run_idx];
        let def = &self.lists.defs[def_idx];
        let abstract_id = if let Some(&aid) = self.def_abstract_ids.get(&def_idx) {
            aid
        } else {
            let aid = links.id_pool_mut().map_or(
                (def_idx + 1) as u32,
                crate::docx_patcher::DocxIdPool::alloc_abstract_num_id,
            );
            push_docx_abstract_num_xml(&mut self.extra_numbering_abstract, aid, def);
            self.def_abstract_ids.insert(def_idx, aid);
            aid
        };
        let num_id = links.id_pool_mut().map_or(
            (run_idx + 1) as u32,
            crate::docx_patcher::DocxIdPool::alloc_num_id,
        );
        push_docx_num_xml(
            &mut self.extra_numbering_nums,
            num_id,
            abstract_id,
            def.kind == RichListKind::Ordered,
        );
        self.run_num_ids.insert(run_idx, num_id);
        num_id
    }

    fn resolve_heading_style_id(&self, level: u8) -> String {
        let canonical = format!("Heading{level}");
        if self.preservation_ctx.preserved_style_ids.is_none()
            || self.pkg.style_ids.contains(&canonical)
        {
            return canonical;
        }
        let name_key = format!("heading {level}");
        self.pkg
            .style_name_to_id
            .get(&name_key)
            .cloned()
            .unwrap_or(canonical)
    }

    fn resolve_custom_style_id(
        &mut self,
        styles: &[RichStyleDef],
        name: &str,
        links: &mut DocxLinks,
    ) -> Option<String> {
        if self.preservation_ctx.preserved_style_ids.is_none() {
            return docx_custom_style_id(styles, name);
        }
        let lower = name.to_ascii_lowercase();
        if let Some(existing) = self.pkg.style_name_to_id.get(&lower) {
            return Some(existing.clone());
        }
        if let Some(created) = self.new_custom_style_ids.get(&lower) {
            return Some(created.clone());
        }
        let def = styles.iter().find(|s| s.name.eq_ignore_ascii_case(name))?;
        let sid = links.id_pool_mut().map_or_else(
            || docx_custom_style_id(styles, name).unwrap_or_else(|| "EoStyle1".to_string()),
            crate::docx_patcher::DocxIdPool::alloc_style_id,
        );
        let single_xml = docx_custom_styles_xml(std::slice::from_ref(def));
        let patched =
            single_xml.replacen("w:styleId=\"EoStyle1\"", &format!("w:styleId=\"{sid}\""), 1);
        self.extra_custom_styles_xml.push_str(&patched);
        self.new_custom_style_ids.insert(lower, sid.clone());
        Some(sid)
    }
}

#[expect(
    clippy::too_many_arguments,
    reason = "single-pass DOCX paragraph writer shares links, styles, surgical context, and paraId dedup state"
)]
fn push_docx_paragraph(
    out: &mut String,
    p: &RichParagraph,
    run: Option<usize>,
    links: &mut DocxLinks,
    field: &(String, &str),
    sect_pr: Option<&str>,
    styles: &[RichStyleDef],
    seen_para_ids: &mut HashSet<String>,
    mut surgical: Option<&mut SurgicalParagraphContext<'_>>,
    mut perm: Option<&mut DocxPermTracker<'_>>,
) {
    let para_u16 = perm
        .as_deref()
        .filter(|t| t.is_active())
        .map_or(0, |_| paragraph_utf16_len(p));
    let perm_touches = perm.as_deref().is_some_and(|t| t.touches_span(para_u16));
    let (allow_run, allow_style_name, allow_bookmark) = match surgical.as_deref() {
        Some(sc) => (
            sc.preservation_ctx.has_numbering,
            sc.preservation_ctx.preserved_style_ids.is_some(),
            sc.preservation_ctx.has_preserved_package(),
        ),
        None => (false, false, false),
    };
    if !perm_touches
        && (run.is_none() || allow_run)
        && field.0.is_empty()
        && field.1.is_empty()
        && sect_pr.is_none()
        && p.toc.is_none()
        && (p.bookmark.is_none() || allow_bookmark)
        && p.word.text_boxes.is_empty()
        && (p.word.style_name.is_none() || allow_style_name)
        && !p.word.column_break_before
    {
        if let Some(preserved) = p.word.source_xml.as_ref() {
            let valid = match surgical.as_deref() {
                Some(sc) => crate::docx_lossless::is_valid_preserved_docx_paragraph_with_context(
                    &preserved.raw_xml,
                    sc.preservation_ctx,
                ),
                None => crate::docx_lossless::is_valid_preserved_docx_paragraph(&preserved.raw_xml),
            };
            if preserved.fingerprint == crate::docx_lossless::docx_paragraph_fingerprint(p) && valid
            {
                let para_id = crate::docx_lossless::extract_docx_para_id(&preserved.raw_xml);
                let id_unique = para_id
                    .as_deref()
                    .is_none_or(|id| !seen_para_ids.contains(id));
                if id_unique {
                    if let Some(id) = para_id {
                        seen_para_ids.insert(id);
                    }
                    if let Some(tracker) = perm.as_deref_mut().filter(|t| t.is_active()) {
                        tracker.advance(para_u16);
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
        Some(match surgical.as_deref() {
            Some(sc) => sc.resolve_heading_style_id(p.heading_level),
            None => format!("Heading{}", p.heading_level),
        })
    } else if p.caption {
        Some("Caption".to_string())
    } else if let Some(name) = p.word.style_name.as_deref() {
        match surgical.as_deref_mut() {
            Some(sc) => sc.resolve_custom_style_id(styles, name, links),
            None => docx_custom_style_id(styles, name),
        }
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
        let _ = write!(layout, "<w:ind w:left=\"{left}\" w:hanging=\"360\"/>");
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
            let _ = write!(out, "<w:pStyle w:val=\"{s}\"/>");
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
            let num_pr = match surgical {
                Some(sc) if sc.pkg.has_numbering => {
                    let nid = sc.resolve_num_id(run, links);
                    docx_num_pr_with_id(nid, p)
                }
                _ => docx_num_pr(run, p),
            };
            out.push_str(&num_pr);
        }
        if p.word.suppress_line_numbers {
            out.push_str("<w:suppressLineNumbers/>");
        }
        out.push_str(&borders);
        out.push_str(&tabs);
        out.push_str(&layout);
        if let Some(j) = jc {
            let _ = write!(out, "<w:jc w:val=\"{j}\"/>");
        }
        if (1..=9).contains(&p.word.outline_level) {
            let _ = write!(
                out,
                "<w:outlineLvl w:val=\"{}\"/>",
                p.word.outline_level - 1
            );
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
        let _ = write!(
            out,
            "<w:bookmarkStart w:id=\"{number}\" w:name=\"{TOC_BOOKMARK_PREFIX}{number}\"/>"
        );
    }
    if is_task {
        let (val, glyph) = if p.task_checked {
            ("1", "\u{2612}")
        } else {
            ("0", "\u{2610}")
        };
        let _ = write!(
            out,
            concat!(
                "<w:sdt><w:sdtPr><w14:checkbox><w14:checked w14:val=\"{val}\"/>",
                "<w14:checkedState w14:val=\"2612\" w14:font=\"MS Gothic\"/>",
                "<w14:uncheckedState w14:val=\"2610\" w14:font=\"MS Gothic\"/>",
                "</w14:checkbox></w:sdtPr><w:sdtContent><w:r><w:t>{glyph}</w:t></w:r></w:sdtContent></w:sdt>",
                "<w:r><w:t xml:space=\"preserve\"> </w:t></w:r>"
            ),
            val = val,
            glyph = glyph,
        );
    }
    push_docx_paragraph_runs_with_perm(out, p, links, perm);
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
                None,
                None,
            );
        }
        if text_box.paragraphs.is_empty() {
            body.push_str("<w:p/>");
        }
        out.push_str(&docx_text_box_run(index, text_box, &body));
    }
    out.push_str(&docx_toc_page(p));
    if let Some(number) = p.bookmark {
        let _ = write!(out, "<w:bookmarkEnd w:id=\"{number}\"/>");
    }
    out.push_str(field.1);
    out.push_str("</w:p>");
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
    let (align_borders_and_edges, do_not_surround_header, do_not_surround_footer) =
        pf.page_border.as_ref().map_or((false, false, false), |b| {
            (
                b.align_borders_and_edges,
                !b.surround_header,
                !b.surround_footer,
            )
        });
    let settings = docx_settings(
        pf.binding,
        pf.even_odd_different,
        doc.track_changes,
        defaults.tab_stop_twips,
        pf.hyphenation,
        pf.page_color.is_some() || pf.page_image.is_some() || pf.page_fill.is_some(),
        doc.protection.as_deref(),
        pf.drawing_grid,
        align_borders_and_edges,
        do_not_surround_header,
        do_not_surround_footer,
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
    let _ = write!(
        body,
        "<w:sectPr>{refs}{last_type}{pg_sz}{pg_mar}{last_flow_xml}{line_numbers_xml}{pg_num_xml}{last_cols_xml}{title_pg}</w:sectPr></w:body></w:document>"
    );

    let has_lists = has_docx_numbering(lists);
    let numbering = has_lists.then(|| docx_numbering_xml(lists));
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
        validate_docx_xml(xml)?;
    }
    let bibliography_entries = bibliography.map(|b| b.entries).unwrap_or_default();
    for (_, part_bytes) in frame_entries.iter().chain(&bibliography_entries) {
        if let Ok(xml) = std::str::from_utf8(part_bytes) {
            validate_docx_xml(xml)?;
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
    entries.push((DOCX_SETTINGS_PART.to_string(), settings.0.into_bytes()));
    if let Some(xml) = theme_xml {
        validate_docx_xml(&xml)?;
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

/// Builds all validated OPC entries of a [`RichDocument`] as a `.docx` package.
pub fn docx_rich_entries(doc: &RichDocument) -> Result<Vec<(String, Vec<u8>)>, ConsorsOfficeError> {
    check_document_images(doc)?;
    check_document_external_images(doc)?;
    crate::rich_form_controls::check_document_form_controls(doc)?;
    crate::rich_word_blocks::check_document_text_boxes(doc)?;
    check_document_charts(doc)?;
    let preserved_pkg = doc.source_docx_package.as_deref();
    if let Some(pkg) = preserved_pkg {
        pkg.validate()?;
    }
    let rels = concat!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\"?>",
        "<Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\">",
        "<Relationship Id=\"rId1\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument\" Target=\"word/document.xml\"/>",
        "<Relationship Id=\"rId2\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/metadata/core-properties\" Target=\"docProps/core.xml\"/>",
        "</Relationships>"
    );
    let core_xml = crate::ooxml_shared_parts::document_properties_xml(doc);
    let defaults = RichDefaults::of(doc);
    let has_toc = doc.blocks.iter().any(is_toc_block);
    let styles = docx_styles_xml(has_toc, &defaults, &doc.styles, doc.language);
    let lists = plan_lists(&doc.blocks);

    let (mut links, mut media) = match preserved_pkg {
        Some(pkg) => {
            let pool = crate::docx_patcher::DocxIdPool::scan(pkg, doc);
            let next_media = pool.next_media_num();
            (
                DocxLinks::with_id_pool(pool),
                MediaParts::with_start_index(next_media),
            )
        }
        None => (DocxLinks::default(), MediaParts::new()),
    };

    let mut body = String::with_capacity(1024);
    body.push_str("<?xml version=\"1.0\" encoding=\"UTF-8\"?>");
    body.push_str(
        "<w:document xmlns:w=\"http://schemas.openxmlformats.org/wordprocessingml/2006/main\" xmlns:w14=\"http://schemas.microsoft.com/office/word/2010/wordml\" xmlns:m=\"http://schemas.openxmlformats.org/officeDocument/2006/math\"",
    );
    body.push_str(DOCX_PICTURE_NAMESPACES);
    if let Some(pkg) = preserved_pkg {
        for (k, v) in &pkg.document_namespaces {
            let _ = write!(body, " {k}=\"{}\"", XmlSanitizer::escape(v));
        }
        if let Some(ign) = pkg.mc_ignorable.as_deref() {
            let _ = write!(body, " mc:Ignorable=\"{}\"", XmlSanitizer::escape(ign));
        }
    }
    if (doc.page_frame.page_image.is_some() || doc.page_frame.page_fill.is_some())
        && !preserved_pkg.is_some_and(|p| p.document_namespaces.iter().any(|(k, _)| k == "xmlns:v"))
    {
        body.push_str(crate::rich_page_look::DOCX_BACKGROUND_NAMESPACES);
    }
    let mut image_rels = String::new();
    let page_image_rel = doc.page_frame.page_image.as_ref().map(|img| {
        let picture = media.add(DOCX_MEDIA_DIR, img);
        let rel_id = links.image_rel_id(picture.part, DOCX_FIRST_IMAGE_REL);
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
    let mut seen_para_ids = HashSet::new();
    let cur_fp = preserved_pkg.map(|_| crate::docx_patcher::DocxPackageFingerprint::of(doc));
    let preservation_ctx_owned = preserved_pkg.map(|pkg| {
        let mut pctx = pkg.preservation_context();
        // When `doc.defaults` or `doc.styles` changed, `word/styles.xml` will be regenerated;
        // clear `preserved_style_ids` so paragraphs/tables referencing non-builtin styles are
        // regenerated cleanly with valid style IDs instead of dangling.
        if cur_fp
            .as_ref()
            .is_some_and(|fp| fp.styles_fp != pkg.source_fingerprint.styles_fp)
        {
            pctx.preserved_style_ids = None;
        }
        pctx
    });
    let mut surgical_ctx = preserved_pkg
        .zip(preservation_ctx_owned.as_ref())
        .map(|(pkg, pctx)| SurgicalParagraphContext {
            pkg,
            preservation_ctx: pctx,
            lists: &lists,
            run_num_ids: std::collections::HashMap::new(),
            def_abstract_ids: std::collections::HashMap::new(),
            extra_numbering_abstract: String::new(),
            extra_numbering_nums: String::new(),
            new_custom_style_ids: std::collections::HashMap::new(),
            extra_custom_styles_xml: String::new(),
        });
    let mut toc_scope = DocxTocScope::new();
    let mut toc_field_cache = None;
    let section_page_xml = |section_idx: usize| -> (String, String) {
        let (paper, margins, binding, border) = doc.page_frame.effective_section(section_idx);
        (
            docx_paper(paper.as_ref()),
            docx_section_margins_and_border(margins.as_ref(), binding, border),
        )
    };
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
    for (idx, block) in doc.blocks.iter().enumerate() {
        if let RichBlock::Paragraph(p) = block {
            if p.section_break.is_some() && section_end_cols[idx].is_none() {
                section_end_cols[idx] = Some(column_key(p));
            }
        }
    }
    let line_numbers_xml = docx_line_numbers_xml(doc.page_frame.line_numbers);
    let page_num_type_xml = docx_page_number_start_xml(doc.page_frame.page_start);
    let mut section_start: Option<RichSectionBreak> = None;
    let mut cur_section_idx = 0usize;
    let text_width_twips = page_text_width_twips(&doc.page_frame);
    let first_section_end = section_end_cols.iter().position(Option::is_some);
    let sect_unchanged = preserved_pkg.zip(cur_fp.as_ref()).is_some_and(|(pkg, fp)| {
        fp.page_frame_fp == pkg.source_fingerprint.page_frame_fp
            && fp.section_breaks_fp == pkg.source_fingerprint.section_breaks_fp
    });
    let needs_fresh_frame_parts = match preserved_pkg {
        None => true,
        Some(pkg) => {
            !sect_unchanged || first_section_end.is_some() || pkg.source_trailing_sect_pr.is_none()
        }
    };
    let (frame_entries, frame) = if needs_fresh_frame_parts {
        docx_frame_parts_and_refs_with_pool(&doc.page_frame, links.id_pool_mut())
    } else {
        (
            Vec::new(),
            DocxFrameRefs {
                section: String::new(),
                title_pg: "",
                relationships: String::new(),
                content_types: String::new(),
            },
        )
    };
    let emitted_frame_refs = needs_fresh_frame_parts && !frame.section.is_empty();

    let perm_exceptions = doc
        .protection
        .as_deref()
        .map_or(&[][..], |prot| prot.exceptions.as_slice());
    let mut perm_tracker = DocxPermTracker::new(perm_exceptions);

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
                    let kind = match p.section_break {
                        Some(next) => {
                            cur_section_idx += 1;
                            section_start.replace(next).map(RichSectionBreak::wire_name)
                        }
                        None => Some("continuous"),
                    };
                    let type_xml =
                        kind.map_or(String::new(), |k| format!("<w:type w:val=\"{k}\"/>"));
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
                    surgical_ctx.as_mut(),
                    perm_tracker.is_active().then_some(&mut perm_tracker),
                );
            }
            RichBlock::Image(img) => {
                let picture = media.add(DOCX_MEDIA_DIR, img);
                let rel_id = links.image_rel_id(picture.part, DOCX_FIRST_IMAGE_REL);
                let drawing_id = links.alloc_doc_pr_id(picture.ordinal);
                if picture.first_use {
                    let target = picture.path.strip_prefix("word/").unwrap_or(&picture.path);
                    image_rels.push_str(&docx_image_relationship(&rel_id, target));
                }
                body.push_str(&docx_image_paragraph(img, drawing_id, &rel_id));
            }
            RichBlock::ExternalImage(ext) => {
                external_img_seq += 1;
                let rel_id = links.external_image_rel_id(external_img_seq);
                image_rels.push_str(&docx_external_image_relationship(&rel_id, ext.target()));
                let drawing_id = links.alloc_doc_pr_id(100_000 + external_img_seq);
                body.push_str(&docx_external_image_paragraph(ext, drawing_id, &rel_id));
            }
            RichBlock::Table(table) => {
                if perm_tracker.is_active() {
                    perm_tracker.emit_starts_at_cursor(&mut body);
                }
                let mut ctx = DocxTableContext {
                    links: &mut links,
                    media: &mut media,
                    image_rels: &mut image_rels,
                    first_image_rel: DOCX_FIRST_IMAGE_REL,
                    media_dir: DOCX_MEDIA_DIR,
                    text_width_twips,
                    preservation_ctx: preservation_ctx_owned.as_ref(),
                    seen_para_ids: &mut seen_para_ids,
                };
                push_docx_table(&mut body, table, &mut ctx);
                if perm_tracker.is_active() {
                    perm_tracker.advance(table_utf16_len(table));
                    perm_tracker.emit_ends_at_cursor(&mut body);
                }
                let needs_trailing_p = preserved_pkg.is_none()
                    || index + 1 == doc.blocks.len()
                    || matches!(doc.blocks.get(index + 1), Some(RichBlock::Table(_)));
                if needs_trailing_p {
                    body.push_str("<w:p/>");
                }
            }
            RichBlock::Chart(chart) => {
                body.push_str(&charts.add_with_pool(chart, links.id_pool_mut())?);
            }
        }
    }
    perm_tracker.close_all(&mut body);
    toc_scope.enter(&mut body, &doc.blocks, doc.blocks.len());
    if let (Some(pkg), Some(sc)) = (preserved_pkg, surgical_ctx) {
        if let Some(raw_sect_pr) = pkg
            .source_trailing_sect_pr
            .as_deref()
            .filter(|_| sect_unchanged)
        {
            body.push_str(raw_sect_pr);
        } else {
            let (last_paper, last_margins, last_binding, last_border) =
                doc.page_frame.effective_section(cur_section_idx);
            let pg_sz = docx_paper(last_paper.as_ref());
            let pg_mar =
                docx_section_margins_and_border(last_margins.as_ref(), last_binding, last_border);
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
                last_para_cols.0,
                last_para_cols.1,
                last_para_cols.2.as_deref(),
                last_paper.as_ref(),
                last_margins.as_ref(),
            );
            let (refs, title_pg, pg_num_xml) = if first_section_end.is_none() {
                (
                    frame.section.as_str(),
                    frame.title_pg,
                    page_num_type_xml.as_str(),
                )
            } else {
                ("", "", "")
            };
            let last_type = section_start.map_or(String::new(), |k| {
                format!("<w:type w:val=\"{}\"/>", k.wire_name())
            });
            let _ = write!(
                body,
                "<w:sectPr>{refs}{last_type}{pg_sz}{pg_mar}{line_numbers_xml}{pg_num_xml}{last_cols_xml}{title_pg}{last_flow_xml}</w:sectPr>"
            );
        }
        body.push_str("</w:body></w:document>");
        let pf = &doc.page_frame;
        let (align_borders_and_edges, do_not_surround_header, do_not_surround_footer) =
            pf.page_border.as_ref().map_or((false, false, false), |b| {
                (
                    b.align_borders_and_edges,
                    !b.surround_header,
                    !b.surround_footer,
                )
            });
        let settings = docx_settings(
            pf.binding,
            pf.even_odd_different,
            doc.track_changes,
            defaults.tab_stop_twips,
            pf.hyphenation,
            pf.page_color.is_some() || pf.page_image.is_some() || pf.page_fill.is_some(),
            doc.protection.as_deref(),
            pf.drawing_grid,
            align_borders_and_edges,
            do_not_surround_header,
            do_not_surround_footer,
        );
        let mut dummy_rels = String::new();
        let mut dummy_ct = String::new();
        let theme_xml = crate::rich_doc_design::register_docx_theme(
            doc.theme.as_deref(),
            &mut dummy_rels,
            &mut dummy_ct,
        );
        return crate::docx_patcher::assemble_preserved_docx_entries(
            crate::docx_patcher::PreservedDocxFinish {
                doc,
                pkg,
                body_xml: body,
                fallback_root_rels: rels,
                fallback_core_xml: core_xml,
                fallback_styles_xml: styles,
                fallback_settings_xml: settings.0,
                fallback_theme_xml: theme_xml,
                lists: &lists,
                extra_numbering_abstract: sc.extra_numbering_abstract,
                extra_numbering_nums: sc.extra_numbering_nums,
                extra_custom_styles_xml: sc.extra_custom_styles_xml,
                has_toc,
                links,
                media,
                image_rels,
                frame_entries,
                frame_rels: frame.relationships,
                frame_content_types: frame.content_types,
                emitted_frame_refs,
                charts,
            },
        );
    }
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

/// Encodes a [`RichDocument`] into `.docx` bytes with DEFLATE and PD-262 ratio guard.
pub fn pack_docx_rich(doc: &RichDocument) -> Result<Vec<u8>, ConsorsOfficeError> {
    let entries = docx_rich_entries(doc)?;
    pack_opc_entries(entries)
}

/// Encodes a flat [`OoxmlDocxPayload`] into `.docx` bytes via `docx4-opc` ZIP packing.
pub fn pack_docx_flat(payload: &OoxmlDocxPayload) -> Result<Vec<u8>, ConsorsOfficeError> {
    let content_types = concat!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\"?>",
        "<Types xmlns=\"http://schemas.openxmlformats.org/package/2006/content-types\">",
        "<Default Extension=\"rels\" ContentType=\"application/vnd.openxmlformats-package.relationships+xml\"/>",
        "<Default Extension=\"xml\" ContentType=\"application/xml\"/>",
        "<Override PartName=\"/word/document.xml\" ContentType=\"application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml\"/>",
        "<Override PartName=\"/docProps/core.xml\" ContentType=\"application/vnd.openxmlformats-package.core-properties+xml\"/>",
        "</Types>"
    );
    let rels = concat!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\"?>",
        "<Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\">",
        "<Relationship Id=\"rId1\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument\" Target=\"word/document.xml\"/>",
        "<Relationship Id=\"rId2\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/metadata/core-properties\" Target=\"docProps/core.xml\"/>",
        "</Relationships>"
    );
    let core_xml = crate::ooxml_shared_parts::core_properties_xml(&payload.title);

    let mut body = String::with_capacity(512);
    body.push_str("<?xml version=\"1.0\" encoding=\"UTF-8\"?>");
    body.push_str(
        "<w:document xmlns:w=\"http://schemas.openxmlformats.org/wordprocessingml/2006/main\"><w:body>",
    );
    for p in &payload.paragraphs {
        body.push_str("<w:p><w:r><w:t xml:space=\"preserve\">");
        body.push_str(&XmlSanitizer::escape(p));
        body.push_str("</w:t></w:r></w:p>");
    }
    for tbl in &payload.tables {
        body.push_str("<w:tbl>");
        crate::ooxml_shared_parts::push_docx_table_properties(&mut body, tbl);
        for row in tbl {
            body.push_str("<w:tr>");
            for cell in row {
                body.push_str("<w:tc><w:p><w:r><w:t>");
                body.push_str(&XmlSanitizer::escape(cell));
                body.push_str("</w:t></w:r></w:p></w:tc>");
            }
            body.push_str("</w:tr>");
        }
        body.push_str("</w:tbl>");
    }
    body.push_str(
        "<w:sectPr><w:pgSz w:w=\"11906\" w:h=\"16838\"/></w:sectPr></w:body></w:document>",
    );

    validate_docx_xml(&body)?;
    validate_docx_xml(&core_xml)?;

    pack_opc_entries(vec![
        (
            "[Content_Types].xml".to_string(),
            content_types.as_bytes().to_vec(),
        ),
        ("_rels/.rels".to_string(), rels.as_bytes().to_vec()),
        ("word/document.xml".to_string(), body.into_bytes()),
        ("docProps/core.xml".to_string(), core_xml.into_bytes()),
    ])
}
