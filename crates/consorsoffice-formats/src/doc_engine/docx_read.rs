//! DOCX reader backed by `docx4` (`OpcPackage`, `WordDocument`, `StyleSheet`, `NumberingSheet`,
//! `DocumentSettings`, `HeaderFooterStory`, `NotesStory`, `CommentsStory`).
//!
//! Enforces ConsorsOffice PD-262 Fail-Closed security bounds through `docx4-opc` and maps
//! `docx4` AST nodes into ConsorsOffice's [`RichDocument`] IR while preserving untouched
//! top-level `<w:p>` raw XML slices for lossless round-trip (PD-541 / PD-710).

use std::collections::{BTreeSet, HashMap, HashSet};

use docx4::{
    Block, Docx, HeaderFooterSlot, HeaderFooterStory, InlineNode, NotesStory, Paragraph, Run,
    RunItem, Table, VMergeState,
};
use docx4_model::ModelBorderEdge;
use docx4_xml::XmlElement;

use crate::decode_budget::DecodeBudget;
use crate::docx_lossless::{
    docx_paragraph_fingerprint, is_valid_preserved_docx_paragraph_with_context,
    validate_preserved_docx_paragraph, validate_preserved_docx_paragraph_with_context,
    DocxPreservationContext, RichPreservedParagraphXml, MAX_PRESERVED_DOC_XML_BYTES,
};
use crate::docx_patcher::{
    docx_table_cell_fingerprints, docx_table_full_fingerprint, docx_table_structure_fingerprint,
    is_valid_preserved_docx_table, validate_preserved_docx_table, DocxPreservedPackage,
    RichPreservedTableXml, MAX_PRESERVED_TABLE_XML_BYTES,
};
use crate::hex_codec::parse_rgb;
use crate::office_codecs::OoxmlDocxPayload;
use crate::rich_bibliography::read_docx_bibliography;
use crate::rich_doc_design::read_docx_theme;
use crate::rich_document::{
    normalize_hex_color, safe_link_target, toc_bookmark_number, RichBlock, RichColumns,
    RichDocument, RichField, RichListKind, RichPageFrame, RichParagraph, RichRun, RichSectionSetup,
    RichToc, RichTocSource, MAX_PAGE_FRAME_PARAGRAPHS, MAX_PARA_SPACING_TWIPS, MAX_TOC_PAGE,
};
use crate::rich_form_controls::DocxFormReaderState;
use crate::rich_notes::{
    RichComment, RichNote, RichNoteKind, RichRevision, RichRevisionKind, MAX_COMMENTS_PER_DOCUMENT,
    MAX_NOTES_PER_DOCUMENT,
};
use crate::rich_page_frame::field_of_instruction;
use crate::rich_page_setup::derive_doc_grid;
use crate::rich_table::{RichCellParagraph, RichTable, TableAssembler, TableCellLink};
use crate::rich_table_style::{
    CellFill, TableBorderEdge, TableBorderKind, TableCellBorders, TableCellImage,
    MAX_COL_WIDTH_TWIPS, MIN_COL_WIDTH_TWIPS,
};
use crate::rich_toc_source::parse_block_instruction;
use crate::rich_word_blocks::{
    RichColumnLook, RichColumnSpec, RichTextBox, MAX_MATHS, MAX_TEXT_BOXES, MAX_TEXT_BOX_PARAGRAPHS,
};
use crate::rich_word_features::{
    safe_bookmark_name, safe_field_code, MAX_BOOKMARKS, MAX_INDEX_MARKS,
};
use crate::xml_stream::XmlReader;
use crate::ConsorsOfficeError;

pub use super::docx_read_helpers::checked_omml;
pub(crate) use super::docx_read_helpers::read_math;

use super::docx_read_helpers::{
    binding_of, classify_style_role, extract_header_watermark, extract_top_level_body_slices,
    find_descendant, fitting_setup, map_drop_cap, map_justification, map_line_spacing,
    map_para_borders_with_raw, map_run_props, map_tab_stops, omml_element_to_checked,
    parse_sect_pr, parse_style_names_and_customs, parse_textbox_props, read_core_properties,
    read_document_background, read_document_language, read_docx_defaults, read_settings_extras,
    resolve_numbering_level, sdt_checkbox_state, xml_element_text, DocxMediaResolver,
    DrawingImageResult, ParsedSection, StyleNameMeta,
};
use super::open_docx_checked;

/// Decodes a `.docx` or `.dotx` container into a [`RichDocument`] via `docx4` under PD-262 caps.
pub fn read_docx(bytes: &[u8]) -> Result<(RichDocument, Vec<String>), ConsorsOfficeError> {
    let docx = open_docx_checked(bytes)?;
    let main_part = docx.package.main_document_part_name();
    let main_xml_str = docx
        .package
        .part_bytes(&main_part)
        .and_then(|b| std::str::from_utf8(b).ok())
        .unwrap_or("");
    let (raw_p_slices, raw_tbl_slices) = extract_top_level_body_slices(main_xml_str);

    let styles_xml = docx.package.part_bytes("word/styles.xml");
    let style_meta = parse_style_names_and_customs(styles_xml, &docx.styles);
    let defaults = read_docx_defaults(&docx.styles, &docx.settings, styles_xml.is_some());
    let language = read_document_language(styles_xml);
    let settings_extras = read_settings_extras(&docx.settings);
    let (title, properties) = read_core_properties(&docx.package);

    let theme = match docx.package.part_bytes("word/theme/theme1.xml") {
        Some(tb) => match std::str::from_utf8(tb) {
            Ok(xml) => read_docx_theme(xml)?,
            Err(_) => None,
        },
        None => None,
    };

    let mut media = DocxMediaResolver::new(&docx.package);
    let mut warnings = Vec::new();
    warnings.extend(style_meta.warnings.iter().cloned());
    for w in &docx.warnings {
        if w.detail.contains("quarantined external") {
            let note = "보안 정책에 따라 안전하지 않은 외부 참조를 차단했습니다.".to_string();
            if !warnings.contains(&note) {
                warnings.push(note);
            }
        }
    }

    let mut preserved_pkg = match DocxPreservedPackage::from_part_slices_strict(
        docx.package
            .entries
            .iter()
            .map(|(p, v)| (p.as_str(), v.bytes())),
        main_xml_str,
        media.initial_external_rel_ids(),
        &BTreeSet::new(),
    ) {
        Ok(pkg) => Some(pkg),
        Err(ConsorsOfficeError::ResourceBudgetExceeded(_)) => None,
        Err(e) => return Err(e),
    };
    let preservation_ctx_owned = preserved_pkg
        .as_ref()
        .map(DocxPreservedPackage::preservation_context);

    let (bibliography, bib_warnings) = read_docx_bibliography_from_pkg(&docx);
    warnings.extend(bib_warnings);

    let mut ctx = ReadCtx {
        docx: &docx,
        style_meta: &style_meta,
        media: &mut media,
        warnings: &mut warnings,
        blocks: Vec::new(),
        raw_p_slices: &raw_p_slices,
        top_p_cursor: 0,
        raw_tbl_slices: &raw_tbl_slices,
        top_tbl_cursor: 0,
        preservation_ctx: preservation_ctx_owned.as_ref(),
        preserved_xml_bytes: 0,
        pending_page_break: false,
        pending_column_break: false,
        bookmark_total: 0,
        bookmark_names: HashMap::new(),
        text_box_total: 0,
        math_total: 0,
        index_marks_kept: 0,
        index_marks_dropped: 0,
        section_records: Vec::new(),
        section_break_para_indices: Vec::new(),
        sect_block_start: 0,
    };

    ctx.convert_blocks(&docx.document.body.blocks, None, true)?;
    if ctx.index_marks_dropped > 0 {
        ctx.warnings.push(format!(
            "색인 항목 {}개는 문서 한도({MAX_INDEX_MARKS})를 넘어 건너뛰었습니다.",
            ctx.index_marks_dropped
        ));
    }

    // Process final_sect_pr
    let final_sect = docx.document.body.final_sect_pr.as_ref().map(parse_sect_pr);
    let sect_end = ctx.blocks.len();
    if let Some(ref fs) = final_sect {
        apply_section_cols_to_range(
            &mut ctx.blocks[ctx.sect_block_start..sect_end],
            fs.cols,
            fs.col_look,
            fs.col_specs.as_deref(),
        );
    }

    let mut all_sections: Vec<ParsedSection> = ctx.section_records;
    if let Some(fs) = final_sect {
        all_sections.push(fs);
    }

    let mut blocks = ctx.blocks;
    // ECMA-376 §17.6.17: section i+1's w:type specifies how the section AFTER break i begins.
    // Cap preserved section breaks to the document budget (`MAX_SECTION_BREAKS = 1_000`).
    const MAX_SECTION_BREAKS: usize = 1_000;
    for (i, &para_idx) in ctx.section_break_para_indices.iter().enumerate() {
        if let Some(RichBlock::Paragraph(p)) = blocks.get_mut(para_idx) {
            if i < MAX_SECTION_BREAKS {
                let next_break = all_sections
                    .get(i + 1)
                    .map_or(crate::RichSectionBreak::NextPage, |s| s.break_kind);
                p.section_break = Some(next_break);
            } else {
                p.section_break = None;
            }
        }
    }

    // Build page frame from sections + headers/footers + background
    let mut page_frame = RichPageFrame {
        even_odd_different: docx.settings.even_and_odd_headers,
        hyphenation: settings_extras.hyphenation,
        drawing_grid: settings_extras.drawing_grid,
        ..RichPageFrame::default()
    };

    let all_sect_prs: Vec<&docx4::SectPr> = docx
        .document
        .body
        .blocks
        .iter()
        .filter_map(|b| match b {
            Block::Paragraph(p) => p.props.sect_pr.as_ref(),
            _ => None,
        })
        .chain(docx.document.body.final_sect_pr.iter())
        .collect();

    if let Some(&sp) = all_sect_prs.first() {
        page_frame.first_page_different = sp.title_pg;
        populate_headers_footers(&docx, sp, &style_meta, &mut page_frame, &mut warnings);
    }
    if all_sect_prs.len() > 1 {
        let has_extra_hf = all_sect_prs[1..]
            .iter()
            .any(|sp| !sp.header_footer_refs.is_empty());
        if has_extra_hf {
            warnings.push(
                "구역마다 다른 머리글·바닥글은 첫 구역만 유지하고 나머지는 건너뛰었습니다."
                    .to_string(),
            );
        }
    }

    if let Some(s0) = all_sections.first() {
        let binding = binding_of(
            s0.gutter,
            settings_extras.mirror_margins,
            settings_extras.gutter_at_top,
            settings_extras.book_fold,
        );
        (page_frame.margins, page_frame.paper) = fitting_setup(s0.margins, s0.paper, binding);
        if page_frame.margins.is_some() {
            page_frame.binding = binding;
        }
        page_frame.line_numbers = s0.line_numbers;
        page_frame.page_start = s0.page_start;
        page_frame.page_border = s0.page_border.clone().map(|mut b| {
            b.surround_header = !settings_extras.do_not_surround_header;
            b.surround_footer = !settings_extras.do_not_surround_footer;
            b.align_borders_and_edges = settings_extras.align_borders_and_edges;
            b
        });
        page_frame.paper_source = s0.paper_source;
        page_frame.direction = s0.direction;
        page_frame.doc_grid = derive_doc_grid(s0.doc_grid, page_frame.paper, page_frame.margins);
        page_frame.text_direction = s0.text_direction;
    }

    if all_sections.len() > 1 {
        let mut setups = Vec::with_capacity(all_sections.len());
        let mut any_diff = false;
        for s in &all_sections {
            let b = binding_of(
                s.gutter,
                settings_extras.mirror_margins,
                settings_extras.gutter_at_top,
                settings_extras.book_fold,
            );
            let (m, p) = fitting_setup(s.margins, s.paper, b);
            let b_opt = m.map(|_| b);
            let section_border = s.page_border.clone().map(|mut b| {
                b.surround_header = !settings_extras.do_not_surround_header;
                b.surround_footer = !settings_extras.do_not_surround_footer;
                b.align_borders_and_edges = settings_extras.align_borders_and_edges;
                b
            });
            let pb_opt = if section_border == page_frame.page_border {
                None
            } else {
                Some(section_border)
            };
            let p_opt = (p != page_frame.paper).then_some(p).flatten();
            let m_opt = (m != page_frame.margins).then_some(m).flatten();
            let b_diff = (b_opt.is_some() && b != page_frame.binding).then_some(b);
            let grid = derive_doc_grid(s.doc_grid, p, m);
            let ps_diff = (s.paper_source != page_frame.paper_source).then_some(s.paper_source);
            let dir_diff = (s.direction != page_frame.direction).then_some(s.direction);
            let grid_diff = (grid != page_frame.doc_grid).then_some(grid);
            let td_diff =
                (s.text_direction != page_frame.text_direction).then_some(s.text_direction);
            let setup = RichSectionSetup {
                paper: p_opt,
                margins: m_opt,
                binding: b_diff,
                page_border: pb_opt,
                background_color: None,
                paper_source: ps_diff,
                direction: dir_diff,
                doc_grid: grid_diff,
                text_direction: td_diff,
            };
            if !setup.is_empty() {
                any_diff = true;
            }
            setups.push(setup);
        }
        if any_diff {
            page_frame.section_setups = setups;
        }
    }

    let (bg_color, bg_image, bg_tile, bg_fill, bg_notes) = read_document_background(
        &docx.document.pre_body_elements,
        settings_extras.display_background,
        &mut media,
    );
    page_frame.page_color = bg_color;
    page_frame.page_image = bg_image;
    page_frame.page_image_tile = bg_tile;
    page_frame.page_fill = bg_fill;
    warnings.extend(bg_notes);
    let (blocked_rels, blocked_media) = media.blocked_exclusions();
    warnings.extend(media.warnings);

    // Notes & comments
    let mut notes = Vec::new();
    if let Some(ref fns) = docx.footnotes {
        collect_notes(fns, RichNoteKind::Footnote, &mut notes);
    }
    if let Some(ref ens) = docx.endnotes {
        collect_notes(ens, RichNoteKind::Endnote, &mut notes);
    }
    let comments = collect_comments(&docx);

    let mut protection = settings_extras.protection;
    if let Some(ref mut prot) = protection {
        prot.exceptions = crate::rich_doc_design::parse_docx_perm_exceptions(main_xml_str);
    }

    let mut doc = RichDocument {
        title,
        blocks,
        official_agency: None,
        page_frame,
        notes,
        comments,
        track_changes: settings_extras.track_changes,
        defaults,
        properties,
        styles: style_meta.custom_styles,
        bibliography,
        theme: theme.map(Box::new),
        protection: protection.map(Box::new),
        language,
        source_hwpx_package: None,
        source_docx_package: None,
    };
    if let Some(mut pkg) = preserved_pkg.take() {
        pkg.exclude_blocked(blocked_rels, &blocked_media);
        if !pkg.excluded_rel_ids.is_empty() {
            let final_ctx = pkg.preservation_context();
            for block in &mut doc.blocks {
                match block {
                    RichBlock::Paragraph(p) => {
                        if p.word.source_xml.as_ref().is_some_and(|s| {
                            !is_valid_preserved_docx_paragraph_with_context(&s.raw_xml, &final_ctx)
                        }) {
                            p.word.source_xml.clear();
                        }
                    }
                    RichBlock::Table(t)
                        if t.source_xml.as_ref().is_some_and(|s| {
                            !is_valid_preserved_docx_table(&s.raw_xml, Some(&final_ctx))
                        }) =>
                    {
                        t.source_xml.clear();
                    }
                    _ => {}
                }
            }
        }
        pkg.record_decoded_state(&doc);
        doc.source_docx_package = Some(Box::new(pkg));
    }
    Ok((doc, warnings))
}

/// Unpacks a `.docx` file into flat [`OoxmlDocxPayload`] via `docx4`.
pub fn unpack_docx_flat(bytes: &[u8]) -> Result<OoxmlDocxPayload, ConsorsOfficeError> {
    let docx = open_docx_checked(bytes)?;
    let (title, _) = read_core_properties(&docx.package);
    let mut paragraphs = Vec::new();
    let mut tables = Vec::new();
    for blk in &docx.document.body.blocks {
        match blk {
            Block::Paragraph(p) => {
                let text = p.plain_text();
                if !text.is_empty() {
                    paragraphs.push(text);
                }
            }
            Block::Table(t) => {
                let rows: Vec<Vec<String>> = t
                    .rows
                    .iter()
                    .map(|r| {
                        r.cells
                            .iter()
                            .map(|c| {
                                c.blocks
                                    .iter()
                                    .filter_map(|cb| match cb {
                                        Block::Paragraph(cp) => Some(cp.plain_text()),
                                        _ => None,
                                    })
                                    .collect::<Vec<_>>()
                                    .join("\n")
                            })
                            .collect()
                    })
                    .collect();
                if !rows.is_empty() {
                    tables.push(rows);
                }
            }
            Block::Sdt(sdt) => {
                for inner in &sdt.blocks {
                    if let Block::Paragraph(p) = inner {
                        let text = p.plain_text();
                        if !text.is_empty() {
                            paragraphs.push(text);
                        }
                    }
                }
            }
            Block::Opaque(_) => {}
        }
    }
    Ok(OoxmlDocxPayload {
        title: if title.is_empty() {
            "문서".to_string()
        } else {
            title
        },
        paragraphs,
        tables,
    })
}

fn read_docx_bibliography_from_pkg(
    docx: &Docx,
) -> (
    Option<crate::rich_bibliography::RichBibliography>,
    Vec<String>,
) {
    let mut parts: Vec<(&str, &str)> = Vec::new();
    for (path, payload) in &docx.package.entries {
        if path.starts_with("customXml/") && path.ends_with(".xml") {
            if let Ok(xml) = std::str::from_utf8(payload.bytes()) {
                parts.push((path.as_str(), xml));
            }
        }
    }
    if parts.is_empty() {
        return (None, Vec::new());
    }
    let (bib, warning) = read_docx_bibliography(&parts);
    (bib, warning.into_iter().collect())
}

fn collect_notes(story: &NotesStory, kind: RichNoteKind, out: &mut Vec<RichNote>) {
    for entry in story.notes.values() {
        if entry.id <= 0 || out.len() >= MAX_NOTES_PER_DOCUMENT {
            continue;
        }
        let text = entry
            .blocks
            .iter()
            .filter_map(|b| match b {
                Block::Paragraph(p) => Some(p.plain_text()),
                _ => None,
            })
            .collect::<Vec<_>>()
            .join("\n");
        let trimmed = text.strip_prefix(' ').unwrap_or(&text).to_string();
        out.push(RichNote {
            kind,
            id: entry.id as u32,
            text: trimmed,
        });
    }
}

fn collect_comments(docx: &Docx) -> Vec<RichComment> {
    let Some(ref story) = docx.comments else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for c in story.comments.values() {
        if out.len() >= MAX_COMMENTS_PER_DOCUMENT {
            break;
        }
        let Ok(id) = c.id.parse::<u32>() else {
            continue;
        };
        let text = c
            .blocks
            .iter()
            .filter_map(|b| match b {
                Block::Paragraph(p) => Some(p.plain_text()),
                _ => None,
            })
            .collect::<Vec<_>>()
            .join("\n");
        out.push(RichComment {
            id,
            author: c.author.clone(),
            date: c.date.clone().unwrap_or_default(),
            text,
        });
    }
    out
}

fn populate_headers_footers(
    docx: &Docx,
    sect: &docx4::SectPr,
    style_meta: &StyleNameMeta,
    frame: &mut RichPageFrame,
    warnings: &mut Vec<String>,
) {
    let main_part = docx.package.main_document_part_name();
    let rels_key = docx4_opc::rels_path_for_part(&main_part);
    let base_dir = docx4_opc::source_dir_for_rels(&rels_key);
    for hf_ref in &sect.header_footer_refs {
        let story = if hf_ref.is_footer {
            docx.footers.get(&hf_ref.rel_id)
        } else {
            docx.headers.get(&hf_ref.rel_id)
        };
        let Some(story) = story else {
            continue;
        };
        if !hf_ref.is_footer && frame.watermark.is_none() {
            let raw_part_xml = docx
                .package
                .rels
                .get(&rels_key)
                .and_then(|s| s.resolve_target_for_id(&base_dir, &hf_ref.rel_id))
                .and_then(|p| docx.package.part_bytes(&p))
                .and_then(|b| std::str::from_utf8(b).ok());
            frame.watermark = extract_header_watermark(story, raw_part_xml);
        }
        let paras = convert_hf_story(docx, story, style_meta, warnings);
        if paras.is_empty() {
            continue;
        }
        match (hf_ref.is_footer, hf_ref.slot) {
            (false, HeaderFooterSlot::Default) => frame.header = paras,
            (false, HeaderFooterSlot::First) => frame.first_header = paras,
            (false, HeaderFooterSlot::Even) => frame.even_header = paras,
            (true, HeaderFooterSlot::Default) => frame.footer = paras,
            (true, HeaderFooterSlot::First) => frame.first_footer = paras,
            (true, HeaderFooterSlot::Even) => frame.even_footer = paras,
        }
    }
    if frame.watermark.is_none() {
        for name in docx.package.entries.keys() {
            if name.starts_with("word/header") && name.ends_with(".xml") {
                if let Some(bytes) = docx.package.part_bytes(name) {
                    if let Ok(xml) = std::str::from_utf8(bytes) {
                        if let Some(wm) = super::docx_read_helpers::extract_watermark_from_xml(xml)
                        {
                            frame.watermark = Some(wm);
                            break;
                        }
                    }
                }
            }
        }
    }
}

fn convert_hf_story(
    docx: &Docx,
    story: &HeaderFooterStory,
    style_meta: &StyleNameMeta,
    warnings: &mut Vec<String>,
) -> Vec<RichParagraph> {
    let mut out = Vec::new();
    let mut truncated = false;
    let mut skipped_objects = false;
    for blk in &story.blocks {
        match blk {
            Block::Table(_) => {
                skipped_objects = true;
            }
            Block::Paragraph(p) => {
                if p.inlines.iter().any(|inl| {
                    matches!(inl, InlineNode::Run(r) if r.items.iter().any(|it| {
                        matches!(it, RunItem::Opaque(el) if el.local_name() == "drawing")
                    }))
                }) {
                    skipped_objects = true;
                }
                if out.len() >= MAX_PAGE_FRAME_PARAGRAPHS {
                    truncated = true;
                    continue;
                }
                let mut zones = split_ptab_zones(docx, p, style_meta);
                if !zones.is_empty() {
                    for zp in zones.drain(..) {
                        if out.len() < MAX_PAGE_FRAME_PARAGRAPHS {
                            out.push(zp);
                        } else {
                            truncated = true;
                        }
                    }
                } else if let Some(rp) = convert_simple_frame_paragraph(docx, p, style_meta) {
                    out.push(rp);
                }
            }
            _ => {}
        }
    }
    if truncated {
        let note = "머리글·바닥글 문단이 64개를 넘어 앞부분만 가져왔습니다.".to_string();
        if !warnings.contains(&note) {
            warnings.push(note);
        }
    }
    if skipped_objects {
        let note = "머리글·바닥글의 표·그림은 가져오지 않았습니다.".to_string();
        if !warnings.contains(&note) {
            warnings.push(note);
        }
    }
    out
}

fn split_ptab_zones(docx: &Docx, p: &Paragraph, style_meta: &StyleNameMeta) -> Vec<RichParagraph> {
    let has_ptab = p.inlines.iter().any(|inl| {
        if let InlineNode::Run(r) = inl {
            r.items
                .iter()
                .any(|item| matches!(item, RunItem::Opaque(el) if el.local_name() == "ptab"))
        } else {
            false
        }
    });
    if !has_ptab {
        return Vec::new();
    }
    let mut zones: [Vec<RichRun>; 3] = [Vec::new(), Vec::new(), Vec::new()];
    let mut cur_zone = 0usize;
    let mut field_instr: Option<String> = None;
    let mut field_result: Option<RichField> = None;
    let mut field_emitted = false;
    for inl in &p.inlines {
        if let InlineNode::Run(r) = inl {
            for item in &r.items {
                if let RunItem::Opaque(el) = item {
                    if el.local_name() == "ptab" {
                        cur_zone = match el.attr("w:alignment") {
                            Some("center") => 1,
                            Some("right") => 2,
                            _ => 0,
                        };
                        continue;
                    }
                }
            }
            extract_frame_run(
                docx,
                r,
                style_meta,
                &mut zones[cur_zone],
                &mut field_instr,
                &mut field_result,
                &mut field_emitted,
            );
        } else if let InlineNode::SimpleField(sf) = inl {
            if let Some(f) = field_of_instruction(&sf.instr) {
                zones[cur_zone].push(RichRun {
                    field: Some(f),
                    ..RichRun::default()
                });
            }
        }
    }
    let aligns = [
        Some(crate::RichAlignment::Left),
        Some(crate::RichAlignment::Center),
        Some(crate::RichAlignment::Right),
    ];
    let mut out = Vec::new();
    for (idx, runs) in zones.into_iter().enumerate() {
        if !runs.is_empty() {
            out.push(RichParagraph {
                runs,
                alignment: aligns[idx],
                ..RichParagraph::default()
            });
        }
    }
    out
}

fn convert_simple_frame_paragraph(
    docx: &Docx,
    p: &Paragraph,
    style_meta: &StyleNameMeta,
) -> Option<RichParagraph> {
    let mut runs = Vec::new();
    let mut field_instr: Option<String> = None;
    let mut field_result: Option<RichField> = None;
    let mut field_emitted = false;
    for inl in &p.inlines {
        match inl {
            InlineNode::Run(r) => {
                extract_frame_run(
                    docx,
                    r,
                    style_meta,
                    &mut runs,
                    &mut field_instr,
                    &mut field_result,
                    &mut field_emitted,
                );
            }
            InlineNode::SimpleField(sf) => {
                if let Some(f) = field_of_instruction(&sf.instr) {
                    let mut fr = RichRun {
                        field: Some(f),
                        ..RichRun::default()
                    };
                    if let Some(InlineNode::Run(r)) = sf.children.first() {
                        map_run_props(&r.props, &mut fr);
                    }
                    runs.push(fr);
                } else {
                    let t = sf.plain_text();
                    if !t.is_empty() {
                        let mut tr = RichRun::plain(t);
                        if let Some(InlineNode::Run(r)) = sf.children.first() {
                            map_run_props(&r.props, &mut tr);
                        }
                        runs.push(tr);
                    }
                }
            }
            _ => {}
        }
    }
    if runs.is_empty() {
        return None;
    }
    let mut rp = RichParagraph {
        runs,
        alignment: p.props.justification.map(map_justification),
        left_indent_twips: p.props.indent_left.and_then(|t| u32::try_from(t.0).ok()),
        right_indent_twips: p.props.indent_right.and_then(|t| u32::try_from(t.0).ok()),
        first_line_indent_twips: p
            .props
            .indent_first_line
            .map(|t| t.0)
            .or_else(|| p.props.indent_hanging.map(|t| -t.0)),
        line_spacing: map_line_spacing(&p.props),
        space_before_twips: p
            .props
            .space_before
            .and_then(|t| u32::try_from(t.0).ok())
            .map(|v| v.min(MAX_PARA_SPACING_TWIPS)),
        space_after_twips: p
            .props
            .space_after
            .and_then(|t| u32::try_from(t.0).ok())
            .map(|v| v.min(MAX_PARA_SPACING_TWIPS)),
        ..RichParagraph::default()
    };
    let _ = (docx, style_meta);
    if rp
        .runs
        .iter()
        .all(|r| r.text.is_empty() && r.field.is_none())
    {
        return None;
    }
    rp.runs.retain(|r| !r.text.is_empty() || r.field.is_some());
    Some(rp)
}

fn extract_frame_run(
    _docx: &Docx,
    r: &Run,
    _style_meta: &StyleNameMeta,
    out: &mut Vec<RichRun>,
    field_instr: &mut Option<String>,
    field_result: &mut Option<RichField>,
    field_emitted: &mut bool,
) {
    let mut text = String::new();
    for item in &r.items {
        match item {
            RunItem::Text(t) => text.push_str(t),
            RunItem::Tab => text.push('\t'),
            RunItem::Break(_) => text.push('\n'),
            RunItem::Opaque(el) => match el.local_name() {
                "fldChar" => match el.attr("w:fldCharType") {
                    Some("begin") => {
                        *field_instr = Some(String::new());
                        *field_result = None;
                        *field_emitted = false;
                    }
                    Some("separate") => {
                        if let Some(instr) = field_instr.take() {
                            *field_result = field_of_instruction(&instr);
                        }
                    }
                    Some("end") => {
                        if let Some(f) = field_result.take() {
                            if !*field_emitted {
                                let mut fr = RichRun::default();
                                map_run_props(&r.props, &mut fr);
                                fr.field = Some(f);
                                out.push(fr);
                            }
                        }
                        *field_instr = None;
                        *field_emitted = false;
                    }
                    _ => {}
                },
                "instrText" => {
                    if let Some(buf) = field_instr.as_mut() {
                        buf.push_str(&el.text_concat());
                    }
                }
                _ => {}
            },
            _ => {}
        }
    }
    if let Some(f) = *field_result {
        if !*field_emitted {
            let mut fr = RichRun::default();
            map_run_props(&r.props, &mut fr);
            fr.field = Some(f);
            out.push(fr);
            *field_emitted = true;
        }
        return;
    }
    if !text.is_empty() {
        let mut run = RichRun::plain(text);
        map_run_props(&r.props, &mut run);
        out.push(run);
    }
}

fn apply_section_cols_to_range(
    blocks: &mut [RichBlock],
    cols: Option<RichColumns>,
    look: Option<RichColumnLook>,
    specs: Option<&[RichColumnSpec]>,
) {
    if cols.is_none() && look.is_none() && specs.is_none() {
        return;
    }
    for blk in blocks {
        if let RichBlock::Paragraph(p) = blk {
            if cols.is_some() {
                p.columns = cols;
            }
            if look.is_some() {
                p.word.column_look = look;
            }
            if let Some(s) = specs {
                p.word.column_specs = Some(s.to_vec().into_boxed_slice());
            }
        }
    }
}

// ---------------------------------------------------------------- Main Body Conversion

struct ReadCtx<'a, 'b> {
    docx: &'a Docx,
    style_meta: &'a StyleNameMeta,
    media: &'a mut DocxMediaResolver<'b>,
    warnings: &'a mut Vec<String>,
    blocks: Vec<RichBlock>,
    raw_p_slices: &'a [&'a str],
    top_p_cursor: usize,
    raw_tbl_slices: &'a [&'a str],
    top_tbl_cursor: usize,
    preservation_ctx: Option<&'a DocxPreservationContext<'a>>,
    preserved_xml_bytes: usize,
    pending_page_break: bool,
    pending_column_break: bool,
    bookmark_total: usize,
    bookmark_names: HashMap<String, String>,
    text_box_total: usize,
    math_total: usize,
    index_marks_kept: usize,
    index_marks_dropped: usize,
    section_records: Vec<ParsedSection>,
    section_break_para_indices: Vec<usize>,
    sect_block_start: usize,
}

#[derive(Default)]
struct InlineFieldState {
    instr_buf: Option<String>,
    active_field_code: Option<String>,
    emitted_field_run: bool,
    active_toc_source: Option<RichTocSource>,
    in_pageref: bool,
    pageref_text: String,
    form_state: DocxFormReaderState,
    active_comments: Vec<u32>,
    comment_has_runs: HashSet<u32>,
    pending_bookmark_starts: Vec<String>,
}

impl<'a, 'b> ReadCtx<'a, 'b> {
    fn convert_blocks(
        &mut self,
        blocks: &[Block],
        toc_source_override: Option<&RichTocSource>,
        is_top_level: bool,
    ) -> Result<(), ConsorsOfficeError> {
        let mut active_gen_source = toc_source_override.cloned();
        let mut gen_field_depth = 0usize;
        for blk in blocks {
            match blk {
                Block::Paragraph(p) => {
                    let raw_slice = if is_top_level && toc_source_override.is_none() {
                        let s = self.raw_p_slices.get(self.top_p_cursor).copied();
                        self.top_p_cursor += 1;
                        s
                    } else {
                        None
                    };
                    self.convert_paragraph(
                        p,
                        raw_slice,
                        &mut active_gen_source,
                        &mut gen_field_depth,
                    )?;
                }
                Block::Table(t) => {
                    let raw_tbl_slice = if is_top_level && toc_source_override.is_none() {
                        let s = self.raw_tbl_slices.get(self.top_tbl_cursor).copied();
                        self.top_tbl_cursor += 1;
                        s
                    } else {
                        None
                    };
                    let table = self.convert_table(t, raw_tbl_slice)?;
                    self.blocks.push(RichBlock::Table(table));
                }
                Block::Sdt(sdt) => {
                    let gallery = sdt.sdt_pr.as_ref().and_then(|pr| {
                        find_descendant(pr, "docPartGallery").and_then(|g| g.attr("w:val"))
                    });
                    let src = match gallery {
                        Some(v) if v.eq_ignore_ascii_case("Table of Contents") => {
                            Some(RichTocSource::Headings)
                        }
                        Some(v) if v.eq_ignore_ascii_case("Bibliographies") => {
                            Some(RichTocSource::Bibliography { switches: None })
                        }
                        _ => None,
                    };
                    self.convert_blocks(&sdt.blocks, src.as_ref().or(toc_source_override), false)?;
                }
                Block::Opaque(el)
                    if el.local_name() == "oMath" || el.local_name() == "oMathPara" =>
                {
                    if self.math_total < MAX_MATHS {
                        if let Some((omml, text)) = omml_element_to_checked(el) {
                            self.math_total += 1;
                            self.blocks
                                .push(RichBlock::Paragraph(Box::new(RichParagraph {
                                    runs: vec![RichRun {
                                        text,
                                        math: Some(omml),
                                        ..RichRun::default()
                                    }],
                                    ..RichParagraph::default()
                                })));
                        }
                    }
                }
                Block::Opaque(_) => {}
            }
        }
        Ok(())
    }

    fn convert_paragraph(
        &mut self,
        p: &Paragraph,
        raw_p_slice: Option<&str>,
        active_gen_source: &mut Option<RichTocSource>,
        gen_field_depth: &mut usize,
    ) -> Result<(), ConsorsOfficeError> {
        let mut out_p = RichParagraph::default();
        self.apply_paragraph_props(p, &mut out_p, active_gen_source.as_ref());
        let style_r_pr = p
            .props
            .style_id
            .as_deref()
            .filter(|sid| self.style_meta.custom_id_to_name.contains_key(*sid))
            .and_then(|sid| self.docx.styles.styles.get(sid))
            .map(|sdef| &sdef.r_pr);

        if self.pending_page_break {
            out_p.page_break_before = true;
            self.pending_page_break = false;
        }
        if self.pending_column_break {
            out_p.word.column_break_before = true;
            self.pending_column_break = false;
        }

        let mut fstate = InlineFieldState::default();
        let mut para_gen_source = active_gen_source.clone();
        let mut extra_blocks: Vec<RichBlock> = Vec::new();
        let mut only_page_break = false;
        let mut only_col_break = false;

        self.walk_inlines(
            &p.inlines,
            None,
            None,
            style_r_pr,
            &mut out_p,
            &mut fstate,
            &mut extra_blocks,
            &mut only_page_break,
            &mut only_col_break,
            active_gen_source,
            gen_field_depth,
        )?;

        if let Some(raw_xml) = raw_p_slice {
            patch_hostile_raw_p_attrs(raw_xml, &mut out_p);
        }

        if let Some(src) = fstate.active_toc_source.take() {
            para_gen_source = Some(src);
        }
        if let Some(ref src) = para_gen_source {
            if out_p.toc.is_none() {
                if let Some(ref sid) = p.props.style_id {
                    let dn = self.style_meta.display_names.get(sid).map(String::as_str);
                    let (_, _, _, toc_role) = classify_style_role(sid, dn, Some(src));
                    out_p.toc = toc_role;
                }
            }
            if out_p.toc.is_some() && *src != RichTocSource::Headings {
                out_p.toc_source = Some(Box::new(src.clone()));
            }
        }

        // Handle TOC entry page number splitting (`\t12` or PAGEREF) — Index entries keep their tab+page text
        let is_index_entry = matches!(
            out_p.toc_source.as_deref(),
            Some(RichTocSource::Index { .. })
        );
        if matches!(out_p.toc, Some(RichToc::Entry(_))) && !is_index_entry {
            let pageref_num = fstate
                .pageref_text
                .trim()
                .parse::<u32>()
                .ok()
                .filter(|&n| n > 0 && n <= MAX_TOC_PAGE);
            if let Some(num) = pageref_num {
                out_p.toc_page = Some(num);
                out_p.toc_dots = p
                    .props
                    .tabs
                    .iter()
                    .any(|t| t.leader == docx4_model::TabLeaderKind::Dot);
                // Strip trailing tab before PAGEREF
                if let Some(last) = out_p.runs.last_mut() {
                    if last.text.ends_with('\t') {
                        last.text.pop();
                    }
                }
                out_p
                    .runs
                    .retain(|r| !r.text.is_empty() || r.note_ref.is_some());
            } else if let Some(last) = out_p.runs.last() {
                if let Some((head, tail)) = last.text.rsplit_once('\t') {
                    if let Ok(num) = tail.trim().parse::<u32>() {
                        if num > 0 && num <= MAX_TOC_PAGE {
                            out_p.toc_page = Some(num);
                            out_p.toc_dots = p
                                .props
                                .tabs
                                .iter()
                                .any(|t| t.leader == docx4_model::TabLeaderKind::Dot);
                            let head_owned = head.to_string();
                            if let Some(l) = out_p.runs.last_mut() {
                                l.text = head_owned;
                            }
                            out_p
                                .runs
                                .retain(|r| !r.text.is_empty() || r.note_ref.is_some());
                        }
                    }
                }
            }
        }

        // Recover task-list nesting level encoded via synthetic hanging indent (720 * (level + 1)).
        if out_p.list == Some(RichListKind::Task) {
            if let (Some(left), Some(-360)) =
                (out_p.left_indent_twips, out_p.first_line_indent_twips)
            {
                if left >= 720 && left.is_multiple_of(720) && left <= 720 * 9 {
                    out_p.list_level = ((left / 720) - 1) as u8;
                    out_p.left_indent_twips = None;
                    out_p.first_line_indent_twips = None;
                }
            }
        }

        // Flush any remaining pending bookmark starts onto an empty run so none are lost.
        for bm in fstate.pending_bookmark_starts.drain(..) {
            out_p.runs.push(RichRun {
                bookmark_start: Some(bm),
                ..RichRun::default()
            });
        }

        // Detect standalone break-only paragraph
        let has_content = out_p.runs.iter().any(|r| {
            !r.text.is_empty()
                || r.field.is_some()
                || r.field_code.is_some()
                || r.math.is_some()
                || r.form_control.is_some()
                || r.break_clear_all
                || r.note_ref.is_some()
                || r.comment_id.is_some()
                || r.revision.is_some()
                || r.bookmark_start.is_some()
                || r.bookmark_end.is_some()
        }) || !out_p.word.text_boxes.is_empty();

        // Capture inline section break before deciding whether to push paragraph
        let inline_sect = p.props.sect_pr.as_ref().map(parse_sect_pr);

        if !has_content && extra_blocks.is_empty() {
            if only_page_break {
                self.pending_page_break = true;
            }
            if only_col_break {
                self.pending_column_break = true;
            }
            if let Some(sec) = inline_sect {
                // Keep an empty paragraph that carries a section break up to the section cap.
                if self.section_break_para_indices.len() < 1_000 {
                    let idx = self.blocks.len();
                    out_p.section_break = Some(sec.break_kind);
                    self.blocks.push(RichBlock::Paragraph(Box::new(out_p)));
                    self.section_break_para_indices.push(idx);
                }
                self.finish_inline_section(sec);
            }
            return Ok(());
        }

        if has_content {
            if let Some(ref sec) = inline_sect {
                out_p.section_break = Some(sec.break_kind);
            }
            // Lossless verbatim <w:p> capture (PD-541 / PD-710 / Phase 1)
            if extra_blocks.is_empty() && inline_sect.is_none() {
                if let Some(raw_xml) = raw_p_slice {
                    if self.preserved_xml_bytes.saturating_add(raw_xml.len())
                        <= MAX_PRESERVED_DOC_XML_BYTES
                    {
                        let validated = match self.preservation_ctx {
                            Some(pctx) => {
                                validate_preserved_docx_paragraph_with_context(raw_xml, pctx)
                            }
                            None => validate_preserved_docx_paragraph(raw_xml),
                        };
                        if let Some(clean_xml) = validated {
                            self.preserved_xml_bytes += clean_xml.len();
                            out_p.word.source_xml.set(RichPreservedParagraphXml {
                                raw_xml: clean_xml,
                                fingerprint: docx_paragraph_fingerprint(&out_p),
                            });
                        }
                    }
                }
            }
            let idx = self.blocks.len();
            self.blocks.push(RichBlock::Paragraph(Box::new(out_p)));
            if inline_sect.is_some() {
                self.section_break_para_indices.push(idx);
            }
        }

        self.blocks.extend(extra_blocks);

        if let Some(sec) = inline_sect {
            self.finish_inline_section(sec);
        }
        Ok(())
    }

    fn finish_inline_section(&mut self, sec: ParsedSection) {
        let end = self.blocks.len();
        apply_section_cols_to_range(
            &mut self.blocks[self.sect_block_start..end],
            sec.cols,
            sec.col_look,
            sec.col_specs.as_deref(),
        );
        self.sect_block_start = end;
        self.section_records.push(sec);
    }

    fn apply_paragraph_props(
        &self,
        p: &Paragraph,
        out_p: &mut RichParagraph,
        gen_source: Option<&RichTocSource>,
    ) {
        let pp = &p.props;
        // Style inheritance first
        if let Some(ref sid) = pp.style_id {
            let dn = self.style_meta.display_names.get(sid).map(String::as_str);
            let (hl, cap, list_kind, toc_role) = classify_style_role(sid, dn, gen_source);
            if hl > 0 {
                out_p.heading_level = hl;
            }
            if cap {
                out_p.caption = true;
            }
            if list_kind.is_some() {
                out_p.list = list_kind;
            }
            if toc_role.is_some() {
                out_p.toc = toc_role;
            }
            if let Some(custom_name) = self.style_meta.custom_id_to_name.get(sid) {
                out_p.word.style_name = Some(custom_name.clone());
            }
            if let Some(sdef) = self.docx.styles.styles.get(sid) {
                if let Some(j) = sdef.p_pr.justification {
                    out_p.alignment = Some(map_justification(j));
                }
                if let Some(ol) = sdef.p_pr.outline_lvl {
                    if out_p.heading_level == 0 && ol < 6 {
                        out_p.heading_level = ol + 1;
                    }
                }
                if let Some(nid) = sdef.p_pr.num_id {
                    let ilvl = sdef.p_pr.num_ilvl.unwrap_or(0);
                    if let Some((kind, num)) =
                        resolve_numbering_level(self.docx.numbering.as_ref(), nid, ilvl)
                    {
                        out_p.list = Some(kind);
                        out_p.list_level = ilvl.min(8);
                        out_p.list_number = num;
                    }
                }
            }
        }

        // Direct paragraph overrides
        if let Some(j) = pp.justification {
            out_p.alignment = Some(map_justification(j));
        }
        if let Some(ol) = pp.outline_lvl {
            if out_p.heading_level == 0 && ol < 9 {
                out_p.word.outline_level = ol + 1;
            }
        }
        if let Some(nid) = pp.num_id {
            let ilvl = pp.num_ilvl.unwrap_or(0);
            if nid == 0 {
                out_p.list = None;
                out_p.list_level = 0;
                out_p.list_number = None;
            } else if let Some((kind, num)) =
                resolve_numbering_level(self.docx.numbering.as_ref(), nid, ilvl)
            {
                out_p.list = Some(kind);
                out_p.list_level = ilvl.min(8);
                out_p.list_number = num;
            }
        }
        if let Some(li) = pp.indent_left.and_then(|t| u32::try_from(t.0).ok()) {
            out_p.left_indent_twips = Some(li);
        }
        if let Some(ri) = pp.indent_right.and_then(|t| u32::try_from(t.0).ok()) {
            out_p.right_indent_twips = Some(ri);
        }
        if let Some(fi) = pp.indent_first_line {
            out_p.first_line_indent_twips = Some(fi.0);
        } else if let Some(h) = pp.indent_hanging {
            out_p.first_line_indent_twips = Some(-h.0);
        }
        if let Some(ls) = map_line_spacing(pp) {
            out_p.line_spacing = Some(ls);
        }
        if let Some(sb) = pp.space_before.and_then(|t| u32::try_from(t.0).ok()) {
            out_p.space_before_twips = Some(sb.min(MAX_PARA_SPACING_TWIPS));
        }
        if let Some(sa) = pp.space_after.and_then(|t| u32::try_from(t.0).ok()) {
            out_p.space_after_twips = Some(sa.min(MAX_PARA_SPACING_TWIPS));
        }
        if pp.page_break_before == Some(true) {
            out_p.page_break_before = true;
        }
        if pp.keep_next == Some(true) {
            out_p.keep_next = true;
        }
        if pp.keep_lines == Some(true) {
            out_p.keep_lines = true;
        }
        if pp.widow_control == Some(true) {
            out_p.widow_control = true;
        }
        if pp.suppress_line_numbers == Some(true) {
            out_p.word.suppress_line_numbers = true;
        }
        if let Some(ref borders) = pp.borders {
            let raw_pbdr = pp
                .residual_children
                .iter()
                .find(|c| c.local_name() == "pBdr");
            out_p.word.borders = map_para_borders_with_raw(borders, raw_pbdr);
        }
        if let Some(ref shd) = pp.shading_fill_hex {
            out_p.word.shading = normalize_hex_color(shd);
        }
        if !pp.tabs.is_empty() && out_p.toc.is_none() {
            out_p.word.tab_stops = map_tab_stops(&pp.tabs);
        }
        if let Some(ref fp) = pp.frame_pr {
            out_p.word.drop_cap = map_drop_cap(fp);
        }
    }

    #[expect(
        clippy::too_many_arguments,
        reason = "recursive inline walker shares paragraph, field state, link, style, and revision context"
    )]
    fn walk_inlines(
        &mut self,
        inlines: &[InlineNode],
        link_url: Option<&str>,
        revision: Option<&RichRevision>,
        style_r_pr: Option<&docx4::RunProps>,
        out_p: &mut RichParagraph,
        fstate: &mut InlineFieldState,
        extra_blocks: &mut Vec<RichBlock>,
        only_page_break: &mut bool,
        only_col_break: &mut bool,
        active_gen_source: &mut Option<RichTocSource>,
        gen_field_depth: &mut usize,
    ) -> Result<(), ConsorsOfficeError> {
        for node in inlines {
            match node {
                InlineNode::Run(r) => {
                    self.process_run(
                        r,
                        link_url,
                        revision,
                        style_r_pr,
                        out_p,
                        fstate,
                        extra_blocks,
                        only_page_break,
                        only_col_break,
                        active_gen_source,
                        gen_field_depth,
                    )?;
                }
                InlineNode::Inserted { meta, runs, .. } => {
                    let rev = RichRevision {
                        kind: RichRevisionKind::Insert,
                        id: meta.id.parse::<u32>().unwrap_or(0),
                        author: meta.author.clone(),
                        date: meta.date.clone().unwrap_or_default(),
                    };
                    for r in runs {
                        self.process_run(
                            r,
                            link_url,
                            Some(&rev),
                            style_r_pr,
                            out_p,
                            fstate,
                            extra_blocks,
                            only_page_break,
                            only_col_break,
                            active_gen_source,
                            gen_field_depth,
                        )?;
                    }
                }
                InlineNode::Deleted { meta, runs, .. } => {
                    let rev = RichRevision {
                        kind: RichRevisionKind::Delete,
                        id: meta.id.parse::<u32>().unwrap_or(0),
                        author: meta.author.clone(),
                        date: meta.date.clone().unwrap_or_default(),
                    };
                    for r in runs {
                        self.process_run(
                            r,
                            link_url,
                            Some(&rev),
                            style_r_pr,
                            out_p,
                            fstate,
                            extra_blocks,
                            only_page_break,
                            only_col_break,
                            active_gen_source,
                            gen_field_depth,
                        )?;
                    }
                }
                InlineNode::Hyperlink(hl) => {
                    let resolved = if let Some(ref anchor) = hl.anchor {
                        safe_link_target(&format!("#{anchor}")).map(str::to_string)
                    } else if let Some(ref rid) = hl.r_id {
                        self.media.links.get(rid).cloned()
                    } else {
                        None
                    };
                    let target = resolved.as_deref().or(link_url);
                    self.walk_inlines(
                        &hl.children,
                        target,
                        revision,
                        style_r_pr,
                        out_p,
                        fstate,
                        extra_blocks,
                        only_page_break,
                        only_col_break,
                        active_gen_source,
                        gen_field_depth,
                    )?;
                }
                InlineNode::SimpleField(sf) => {
                    let code = safe_field_code(&sf.instr);
                    let prev_code = fstate.active_field_code.clone();
                    if let Some(c) = code {
                        fstate.active_field_code = Some(c);
                    }
                    self.walk_inlines(
                        &sf.children,
                        link_url,
                        revision,
                        style_r_pr,
                        out_p,
                        fstate,
                        extra_blocks,
                        only_page_break,
                        only_col_break,
                        active_gen_source,
                        gen_field_depth,
                    )?;
                    fstate.active_field_code = prev_code;
                }
                InlineNode::BookmarkStart { id, name, .. } => {
                    if let Some(num) = toc_bookmark_number(name) {
                        out_p.bookmark = Some(num);
                    } else if self.bookmark_total < MAX_BOOKMARKS {
                        if let Some(safe) = safe_bookmark_name(name) {
                            self.bookmark_total += 1;
                            self.bookmark_names.insert(id.clone(), safe.to_string());
                            fstate.pending_bookmark_starts.push(safe.to_string());
                        }
                    }
                }
                InlineNode::BookmarkEnd { id, .. } => {
                    if let Some(name) = self.bookmark_names.remove(id) {
                        if let Some(last) = out_p.runs.last_mut() {
                            if last.bookmark_end.is_none() {
                                last.bookmark_end = Some(name);
                            } else {
                                out_p.runs.push(RichRun {
                                    bookmark_end: Some(name),
                                    ..RichRun::default()
                                });
                            }
                        } else {
                            let start = (!fstate.pending_bookmark_starts.is_empty())
                                .then(|| fstate.pending_bookmark_starts.remove(0));
                            out_p.runs.push(RichRun {
                                bookmark_start: start,
                                bookmark_end: Some(name),
                                ..RichRun::default()
                            });
                        }
                    }
                }
                InlineNode::CommentRangeStart { id, .. } => {
                    if let Ok(cid) = id.parse::<u32>() {
                        fstate.active_comments.push(cid);
                    }
                }
                InlineNode::CommentRangeEnd { id, .. } => {
                    if let Ok(cid) = id.parse::<u32>() {
                        fstate.active_comments.retain(|&x| x != cid);
                        if !fstate.comment_has_runs.contains(&cid) {
                            out_p.runs.push(RichRun {
                                comment_id: Some(cid),
                                ..RichRun::default()
                            });
                        }
                    }
                }
                InlineNode::Sdt(sdt) => {
                    if let Some(checked) = sdt_checkbox_state(sdt.sdt_pr.as_ref()) {
                        out_p.list = Some(RichListKind::Task);
                        out_p.task_checked = checked;
                        // Skip checkbox glyph inside sdtContent
                    } else {
                        self.walk_inlines(
                            &sdt.children,
                            link_url,
                            revision,
                            style_r_pr,
                            out_p,
                            fstate,
                            extra_blocks,
                            only_page_break,
                            only_col_break,
                            active_gen_source,
                            gen_field_depth,
                        )?;
                    }
                }
                InlineNode::SmartTag(st) => {
                    self.walk_inlines(
                        &st.children,
                        link_url,
                        revision,
                        style_r_pr,
                        out_p,
                        fstate,
                        extra_blocks,
                        only_page_break,
                        only_col_break,
                        active_gen_source,
                        gen_field_depth,
                    )?;
                }
                InlineNode::Opaque(el)
                    if el.local_name() == "oMath" || el.local_name() == "oMathPara" =>
                {
                    if self.math_total < MAX_MATHS {
                        if let Some((omml, text)) = omml_element_to_checked(el) {
                            self.math_total += 1;
                            out_p.runs.push(RichRun {
                                text,
                                math: Some(omml),
                                ..RichRun::default()
                            });
                        } else {
                            let fallback = xml_element_text(el);
                            if !fallback.is_empty() {
                                out_p.runs.push(RichRun::plain(fallback));
                            }
                        }
                    } else {
                        let fallback = xml_element_text(el);
                        if !fallback.is_empty() {
                            out_p.runs.push(RichRun::plain(fallback));
                        }
                    }
                }
                InlineNode::Opaque(el) if el.local_name() == "AlternateContent" => {
                    // Pick mc:Choice if supported, else mc:Fallback
                    let chosen = el
                        .child_elements()
                        .find(|c| {
                            c.local_name() == "Choice"
                                && c.attr("Requires").is_some_and(|req| {
                                    req.split_whitespace()
                                        .all(|t| matches!(t, "wps" | "w14" | "m" | "wpc" | "wpg"))
                                })
                        })
                        .or_else(|| el.child_elements().find(|c| c.local_name() == "Fallback"));
                    if let Some(branch) = chosen {
                        for ch in branch.child_elements() {
                            if ch.local_name() == "drawing" {
                                self.process_drawing_element(ch, out_p, extra_blocks)?;
                            } else if ch.local_name() == "pict" {
                                if let Some(tb) = self.try_parse_textbox(ch)? {
                                    out_p.word.text_boxes.push(tb);
                                }
                            }
                        }
                    }
                }
                InlineNode::MovedFrom { .. }
                | InlineNode::MovedTo { .. }
                | InlineNode::Opaque(_) => {}
            }
        }
        Ok(())
    }

    #[expect(
        clippy::too_many_arguments,
        reason = "single-pass run decoder handles text, fields, notes, drawings, math, and form controls"
    )]
    fn process_run(
        &mut self,
        r: &Run,
        link_url: Option<&str>,
        revision: Option<&RichRevision>,
        style_r_pr: Option<&docx4::RunProps>,
        out_p: &mut RichParagraph,
        fstate: &mut InlineFieldState,
        extra_blocks: &mut Vec<RichBlock>,
        only_page_break: &mut bool,
        only_col_break: &mut bool,
        active_gen_source: &mut Option<RichTocSource>,
        gen_field_depth: &mut usize,
    ) -> Result<(), ConsorsOfficeError> {
        let mut text = String::new();
        let comment_id = fstate.active_comments.last().copied();
        let flush_text = |text: &mut String,
                          break_clear_all: bool,
                          out_p: &mut RichParagraph,
                          fstate: &mut InlineFieldState| {
            if text.is_empty() && !break_clear_all {
                return;
            }
            if fstate.form_state.has_pending() {
                fstate.form_state.push_result_text(text);
                text.clear();
                return;
            }
            if out_p.list == Some(RichListKind::Task) && out_p.runs.is_empty() && text == " " {
                text.clear();
                return;
            }
            let mut run = RichRun::plain(std::mem::take(text));
            if let Some(sr) = style_r_pr {
                map_run_props(sr, &mut run);
            }
            map_run_props(&r.props, &mut run);
            run.link = link_url.map(ToString::to_string);
            run.comment_id = comment_id;
            run.revision = revision.cloned();
            if fstate.active_field_code.is_some() {
                fstate.emitted_field_run = true;
            }
            run.field_code = fstate.active_field_code.clone();
            run.break_clear_all = break_clear_all;
            if !fstate.pending_bookmark_starts.is_empty() {
                run.bookmark_start = Some(fstate.pending_bookmark_starts.remove(0));
            }
            if let Some(cid) = comment_id {
                fstate.comment_has_runs.insert(cid);
            }
            push_or_merge_run(&mut out_p.runs, run);
            while !fstate.pending_bookmark_starts.is_empty() {
                let extra = fstate.pending_bookmark_starts.remove(0);
                out_p.runs.push(RichRun {
                    bookmark_start: Some(extra),
                    ..RichRun::default()
                });
            }
        };

        for item in &r.items {
            match item {
                RunItem::Text(t) | RunItem::DeletedText(t) => {
                    if fstate.in_pageref {
                        fstate.pageref_text.push_str(t);
                    } else {
                        text.push_str(t);
                    }
                }
                RunItem::Tab => {
                    if !fstate.in_pageref {
                        text.push('\t');
                    }
                }
                RunItem::Break(kind) => match kind.as_deref() {
                    Some("page") => {
                        if out_p.runs.is_empty() && text.is_empty() {
                            out_p.page_break_before = true;
                            *only_page_break = true;
                        } else {
                            flush_text(&mut text, false, out_p, fstate);
                            self.pending_page_break = true;
                        }
                    }
                    Some("column") => {
                        if out_p.runs.is_empty() && text.is_empty() {
                            out_p.word.column_break_before = true;
                            *only_col_break = true;
                        } else {
                            flush_text(&mut text, false, out_p, fstate);
                            self.pending_column_break = true;
                        }
                    }
                    Some("textWrapping") => {
                        flush_text(&mut text, false, out_p, fstate);
                        let mut br_text = "\n".to_string();
                        flush_text(&mut br_text, true, out_p, fstate);
                    }
                    _ => text.push('\n'),
                },
                RunItem::FootnoteReference { id, .. } if *id > 0 => {
                    flush_text(&mut text, false, out_p, fstate);
                    let mut nr = RichRun {
                        note_ref: Some((RichNoteKind::Footnote, *id as u32)),
                        comment_id,
                        revision: revision.cloned(),
                        ..RichRun::default()
                    };
                    if !fstate.pending_bookmark_starts.is_empty() {
                        nr.bookmark_start = Some(fstate.pending_bookmark_starts.remove(0));
                    }
                    if let Some(cid) = comment_id {
                        fstate.comment_has_runs.insert(cid);
                    }
                    out_p.runs.push(nr);
                }
                RunItem::EndnoteReference { id, .. } if *id > 0 => {
                    flush_text(&mut text, false, out_p, fstate);
                    let mut nr = RichRun {
                        note_ref: Some((RichNoteKind::Endnote, *id as u32)),
                        comment_id,
                        revision: revision.cloned(),
                        ..RichRun::default()
                    };
                    if !fstate.pending_bookmark_starts.is_empty() {
                        nr.bookmark_start = Some(fstate.pending_bookmark_starts.remove(0));
                    }
                    if let Some(cid) = comment_id {
                        fstate.comment_has_runs.insert(cid);
                    }
                    out_p.runs.push(nr);
                }
                RunItem::CommentReference { .. }
                | RunItem::FootnoteReference { .. }
                | RunItem::EndnoteReference { .. } => {}
                RunItem::Opaque(el) => match el.local_name() {
                    "br" => {
                        if el.attr("w:type") == Some("page") {
                            if out_p.runs.is_empty() && text.is_empty() {
                                out_p.page_break_before = true;
                                *only_page_break = true;
                            } else {
                                flush_text(&mut text, false, out_p, fstate);
                                self.pending_page_break = true;
                            }
                        } else if el.attr("w:type") == Some("column") {
                            if out_p.runs.is_empty() && text.is_empty() {
                                out_p.word.column_break_before = true;
                                *only_col_break = true;
                            } else {
                                flush_text(&mut text, false, out_p, fstate);
                                self.pending_column_break = true;
                            }
                        } else if el.attr("w:clear") == Some("all") {
                            flush_text(&mut text, false, out_p, fstate);
                            let mut br_text = "\n".to_string();
                            flush_text(&mut br_text, true, out_p, fstate);
                        } else {
                            text.push('\n');
                        }
                    }
                    "fldChar" => match el.attr("w:fldCharType") {
                        Some("begin") => {
                            flush_text(&mut text, false, out_p, fstate);
                            if *gen_field_depth > 0 {
                                *gen_field_depth += 1;
                            }
                            fstate.instr_buf = Some(String::new());
                            fstate.emitted_field_run = false;
                            fstate.in_pageref = false;
                            fstate.form_state.on_field_begin();
                            if let Some(ff) = find_descendant(el, "ffData") {
                                let mut raw_ff = String::new();
                                docx4_xml::serialize_element(ff, &mut raw_ff);
                                let evs = XmlReader::new(&raw_ff).collect::<Result<Vec<_>, _>>()?;
                                fstate.form_state.on_ff_data(&evs)?;
                            }
                        }
                        Some("separate") => {
                            flush_text(&mut text, false, out_p, fstate);
                            if let Some(instr) = fstate.instr_buf.take() {
                                let trimmed = instr.trim();
                                let upper = trimmed.to_ascii_uppercase();
                                if upper.starts_with("PAGEREF") {
                                    if let Some(code) = safe_field_code(trimmed) {
                                        if out_p.toc.is_none() && active_gen_source.is_none() {
                                            fstate.active_field_code = Some(code);
                                        } else {
                                            fstate.in_pageref = true;
                                            fstate.pageref_text.clear();
                                        }
                                    } else {
                                        fstate.in_pageref =
                                            out_p.toc.is_some() || active_gen_source.is_some();
                                        fstate.pageref_text.clear();
                                    }
                                } else if let Some(src) = parse_block_instruction(trimmed) {
                                    fstate.active_toc_source = Some(src.clone());
                                    *active_gen_source = Some(src);
                                    *gen_field_depth = 1;
                                } else if let Some(code) = safe_field_code(trimmed) {
                                    fstate.active_field_code = Some(code);
                                }
                            }
                        }
                        Some("end") => {
                            flush_text(&mut text, false, out_p, fstate);
                            let mut emit_field_code = |code: String, out_p: &mut RichParagraph| {
                                let is_xe = code
                                    .split_ascii_whitespace()
                                    .next()
                                    .is_some_and(|kw| kw.eq_ignore_ascii_case("XE"));
                                if is_xe {
                                    if self.index_marks_kept >= MAX_INDEX_MARKS {
                                        self.index_marks_dropped += 1;
                                        return;
                                    }
                                    self.index_marks_kept += 1;
                                }
                                out_p.runs.push(RichRun {
                                    field_code: Some(code),
                                    ..RichRun::default()
                                });
                            };
                            if let Some(ctrl) = fstate.form_state.finish()? {
                                let display = ctrl.display_text();
                                out_p.runs.push(RichRun {
                                    text: display,
                                    form_control: Some(Box::new(ctrl)),
                                    ..RichRun::default()
                                });
                            } else if let Some(instr) = fstate.instr_buf.take() {
                                // Field with no separate (e.g. XE index entry mark)
                                if let Some(code) = safe_field_code(instr.trim()) {
                                    emit_field_code(code, out_p);
                                }
                            } else if !fstate.emitted_field_run {
                                if let Some(code) = fstate.active_field_code.take() {
                                    emit_field_code(code, out_p);
                                }
                            }
                            if *gen_field_depth > 0 {
                                *gen_field_depth -= 1;
                                if *gen_field_depth == 0 {
                                    *active_gen_source = None;
                                }
                            }
                            fstate.active_field_code = None;
                            fstate.emitted_field_run = false;
                            fstate.in_pageref = false;
                        }
                        _ => {}
                    },
                    "instrText" => {
                        if let Some(buf) = fstate.instr_buf.as_mut() {
                            buf.push_str(&el.text_concat());
                        }
                    }
                    "drawing" => {
                        flush_text(&mut text, false, out_p, fstate);
                        self.process_drawing_element(el, out_p, extra_blocks)?;
                    }
                    "pict" => {
                        flush_text(&mut text, false, out_p, fstate);
                        if let Some(tb) = self.try_parse_textbox(el)? {
                            out_p.word.text_boxes.push(tb);
                        } else {
                            let note = "그림·도형·OLE 개체는 가져오지 않았습니다.".to_string();
                            if !self.warnings.contains(&note) {
                                self.warnings.push(note);
                            }
                        }
                    }
                    "oMath" | "oMathPara" => {
                        flush_text(&mut text, false, out_p, fstate);
                        if self.math_total < MAX_MATHS {
                            if let Some((omml, math_txt)) = omml_element_to_checked(el) {
                                self.math_total += 1;
                                out_p.runs.push(RichRun {
                                    text: math_txt,
                                    math: Some(omml),
                                    ..RichRun::default()
                                });
                            } else {
                                let fallback = xml_element_text(el);
                                if !fallback.is_empty() {
                                    out_p.runs.push(RichRun::plain(fallback));
                                }
                            }
                        } else {
                            let fallback = xml_element_text(el);
                            if !fallback.is_empty() {
                                out_p.runs.push(RichRun::plain(fallback));
                            }
                        }
                    }
                    "AlternateContent" => {
                        flush_text(&mut text, false, out_p, fstate);
                        let chosen = el
                            .child_elements()
                            .find(|c| {
                                c.local_name() == "Choice"
                                    && c.attr("Requires").is_some_and(|req| {
                                        req.split_whitespace().all(|t| {
                                            matches!(t, "wps" | "w14" | "m" | "wpc" | "wpg")
                                        })
                                    })
                            })
                            .or_else(|| el.child_elements().find(|c| c.local_name() == "Fallback"));
                        if let Some(branch) = chosen {
                            for ch in branch.child_elements() {
                                if ch.local_name() == "drawing" {
                                    self.process_drawing_element(ch, out_p, extra_blocks)?;
                                } else if ch.local_name() == "pict" {
                                    if let Some(tb) = self.try_parse_textbox(ch)? {
                                        out_p.word.text_boxes.push(tb);
                                    }
                                }
                            }
                        }
                    }
                    _ => {}
                },
            }
        }

        flush_text(&mut text, false, out_p, fstate);
        Ok(())
    }

    fn process_drawing_element(
        &mut self,
        drawing_el: &XmlElement,
        out_p: &mut RichParagraph,
        extra_blocks: &mut Vec<RichBlock>,
    ) -> Result<(), ConsorsOfficeError> {
        if let Some(tb) = self.try_parse_textbox(drawing_el)? {
            out_p.word.text_boxes.push(tb);
            return Ok(());
        }
        if let Some(chart) = self.media.try_parse_chart(drawing_el)? {
            extra_blocks.push(RichBlock::Chart(Box::new(chart)));
            return Ok(());
        }
        if let Some(res) = self.media.parse_drawing_image(drawing_el, false)? {
            match res {
                DrawingImageResult::Embedded(img) => extra_blocks.push(RichBlock::Image(img)),
                DrawingImageResult::External(ext) => {
                    extra_blocks.push(RichBlock::ExternalImage(Box::new(ext)));
                }
            }
        }
        Ok(())
    }

    fn try_parse_textbox(
        &mut self,
        el: &XmlElement,
    ) -> Result<Option<RichTextBox>, ConsorsOfficeError> {
        let Some(txbx_content) = find_descendant(el, "txbxContent") else {
            return Ok(None);
        };
        if self.text_box_total >= MAX_TEXT_BOXES {
            return Ok(None);
        }
        self.text_box_total += 1;
        let (width_emu, height_emu, wrap, fill, border, format) = parse_textbox_props(el);
        let mut paragraphs = Vec::new();
        for ch in txbx_content.child_elements() {
            if ch.local_name() == "tbl" {
                let note = "텍스트 상자 안의 표·수식은 가져오지 않았습니다.".to_string();
                if !self.warnings.contains(&note) {
                    self.warnings.push(note);
                }
                continue;
            }
            if paragraphs.len() >= MAX_TEXT_BOX_PARAGRAPHS {
                break;
            }
            if ch.local_name() == "p" {
                let mut rp = RichParagraph::default();
                if let Some(ppr) = ch.child_elements().find(|c| c.local_name() == "pPr") {
                    if let Some(jc) = ppr.child_elements().find(|c| c.local_name() == "jc") {
                        rp.alignment = jc.attr("w:val").and_then(crate::RichAlignment::parse);
                    }
                }
                for child in ch.child_elements() {
                    if matches!(child.local_name(), "oMath" | "oMathPara") {
                        let note = "텍스트 상자 안의 표·수식은 가져오지 않았습니다.".to_string();
                        if !self.warnings.contains(&note) {
                            self.warnings.push(note);
                        }
                        let txt = xml_element_text(child);
                        if !txt.is_empty() {
                            rp.runs.push(RichRun::plain(txt));
                        }
                        continue;
                    }
                    if child.local_name() != "r" {
                        continue;
                    }
                    // Drop any nested drawing/textbox inside a text box paragraph (no nesting).
                    if child.child_elements().any(|rc| {
                        matches!(rc.local_name(), "drawing" | "pict" | "AlternateContent")
                    }) {
                        let note = "텍스트 상자 안의 중첩 개체는 가져오지 않았습니다.".to_string();
                        if !self.warnings.contains(&note) {
                            self.warnings.push(note);
                        }
                    }
                    let mut run_text = String::new();
                    for rc in child.child_elements() {
                        match rc.local_name() {
                            "t" => run_text.push_str(&rc.text_concat()),
                            "tab" => run_text.push('\t'),
                            "br" => run_text.push('\n'),
                            _ => {}
                        }
                    }
                    if !run_text.is_empty() {
                        let mut run = RichRun::plain(run_text);
                        if let Some(rpr) = child.child_elements().find(|c| c.local_name() == "rPr")
                        {
                            let parsed_rp = docx4_model::parse_r_pr(rpr);
                            map_run_props(&parsed_rp, &mut run);
                        }
                        rp.runs.push(run);
                    }
                }
                if !rp.runs.is_empty() {
                    paragraphs.push(rp);
                }
            }
        }
        Ok(RichTextBox {
            paragraphs,
            width_emu,
            height_emu,
            wrap,
            fill,
            border,
            format,
        }
        .checked())
    }

    fn convert_table(
        &mut self,
        t: &Table,
        raw_tbl_slice: Option<&str>,
    ) -> Result<RichTable, ConsorsOfficeError> {
        let mut assembler = TableAssembler::default();
        let mut budget = DecodeBudget::new();
        let mut had_blocked_ext_image = false;
        let col_widths: Vec<u32> = t
            .tbl_grid
            .iter()
            .filter_map(|tw| {
                u32::try_from(tw.0)
                    .ok()
                    .map(|v| v.clamp(MIN_COL_WIDTH_TWIPS, MAX_COL_WIDTH_TWIPS))
            })
            .collect();
        let mut header_rows = 0u32;
        let mut still_header = true;

        for row in &t.rows {
            if still_header && row.is_header {
                header_rows += 1;
            } else {
                still_header = false;
            }
            assembler.start_row();
            for cell in &row.cells {
                let (r_coord, c_coord) = assembler.next_coord();
                let raw_span = cell
                    .tc_pr
                    .as_ref()
                    .and_then(|pr| pr.child_elements().find(|c| c.local_name() == "gridSpan"))
                    .and_then(|gs| gs.attr("w:val"))
                    .and_then(|v| v.trim().parse::<u32>().ok());
                let span = raw_span.unwrap_or(cell.grid_span).max(1);
                let is_vmerge_continue = cell.v_merge == Some(VMergeState::Continue);

                // Cell style (fill + borders)
                if !is_vmerge_continue {
                    let fill = cell
                        .shading_fill_hex
                        .as_deref()
                        .and_then(CellFill::from_hex)
                        .unwrap_or(CellFill::NONE);
                    let parsed_props = cell.extract_props();
                    let borders = TableCellBorders {
                        top: map_cell_border(parsed_props.borders.top.as_ref()),
                        right: map_cell_border(parsed_props.borders.right.as_ref()),
                        bottom: map_cell_border(parsed_props.borders.bottom.as_ref()),
                        left: map_cell_border(parsed_props.borders.left.as_ref()),
                    };
                    assembler.push_cell_style(r_coord, c_coord, fill, borders);
                }

                // Extract cell paragraphs, runs, links, and inline images
                let mut rich_paras: Vec<RichCellParagraph> = Vec::new();
                let mut plain_parts: Vec<String> = Vec::new();
                let mut cell_links_local: Vec<TableCellLink> = Vec::new();
                let mut cell_images_local: Vec<TableCellImage> = Vec::new();
                let mut cur_offset = 0usize;
                for cb in &cell.blocks {
                    if let Block::Paragraph(cp) = cb {
                        if !cp.props.tabs.is_empty()
                            || cp.props.borders.is_some()
                            || cp.props.frame_pr.is_some()
                        {
                            let note =
                                "표 칸 안 문단의 탭·테두리 설정은 가져오지 않았습니다.".to_string();
                            if !self.warnings.contains(&note) {
                                self.warnings.push(note);
                            }
                        }
                        let mut cell_runs = Vec::new();
                        let mut para_text = String::new();
                        for inl in &cp.inlines {
                            self.extract_cell_inline(
                                inl,
                                None,
                                r_coord,
                                c_coord,
                                &mut cur_offset,
                                &mut para_text,
                                &mut cell_runs,
                                &mut cell_links_local,
                                &mut cell_images_local,
                                &mut had_blocked_ext_image,
                            )?;
                        }
                        if !plain_parts.is_empty() {
                            cur_offset += 1; // '\n' separator
                        }
                        plain_parts.push(para_text);
                        rich_paras.push(RichCellParagraph {
                            runs: cell_runs,
                            alignment: cp.props.justification.map(map_justification),
                            line_spacing: map_line_spacing(&cp.props),
                        });
                    }
                }

                let cell_text = if is_vmerge_continue {
                    String::new()
                } else {
                    plain_parts.join("\n")
                };

                if !is_vmerge_continue {
                    if !cell_links_local.is_empty() {
                        let spans: Vec<(u32, u32, String)> = cell_links_local
                            .into_iter()
                            .map(|l| (l.start, l.end, l.url))
                            .collect();
                        assembler.push_cell_links(r_coord, c_coord, &spans);
                    }
                    if !cell_images_local.is_empty() {
                        let imgs: Vec<crate::RichImage> =
                            cell_images_local.into_iter().map(|ci| ci.image).collect();
                        assembler.push_cell_images(r_coord, c_coord, imgs);
                    }
                    if rich_paras.len() <= crate::MAX_PARAGRAPHS_PER_CELL {
                        assembler.push_cell_paragraphs(r_coord, c_coord, rich_paras);
                    }
                }

                match cell.v_merge {
                    Some(VMergeState::Restart) => {
                        assembler.restart(cell_text, span, &mut budget)?;
                    }
                    Some(VMergeState::Continue) => {
                        assembler.continue_above(cell_text, span, &mut budget)?;
                    }
                    None => {
                        assembler.spanning(cell_text, span, &mut budget)?;
                    }
                }
            }
            assembler.end_row();
        }

        let (mut table, dropped) = assembler.finish(&mut budget)?;
        if dropped > 0 {
            let note = format!(
                "표 병합 영역 중 허용 범위를 벗어나거나 겹친 {dropped}개는 일반 셀로 가져왔습니다."
            );
            if !self.warnings.contains(&note) {
                self.warnings.push(note);
            }
        }
        table.header_rows = header_rows;
        let has_explicit_col_widths = t.tbl_pr.as_ref().is_some_and(|pr| {
            pr.child_elements().any(|c| {
                (c.local_name() == "tblLayout" && c.attr("w:type") == Some("fixed"))
                    || (c.local_name() == "tblW" && c.attr("w:type") == Some("dxa"))
            })
        }) || (col_widths.len() > 1
            && col_widths.windows(2).any(|w| w[0] != w[1]));
        if has_explicit_col_widths && !col_widths.is_empty() {
            let max_cols = table.rows.iter().map(Vec::len).max().unwrap_or(0);
            if col_widths.len() == max_cols {
                table.col_widths_twips = col_widths;
            }
        }
        // Capture validated raw <w:tbl> XML within the 512 KiB per-table & 8 MiB document caps.
        // Skip capture if hostile merges/spans were clamped (`dropped > 0`) or blocked external
        // images appeared inside the table.
        if !had_blocked_ext_image && dropped == 0 {
            if let Some(raw_tbl) = raw_tbl_slice {
                if raw_tbl.len() <= MAX_PRESERVED_TABLE_XML_BYTES
                    && self.preserved_xml_bytes.saturating_add(raw_tbl.len())
                        <= MAX_PRESERVED_DOC_XML_BYTES
                {
                    if let Some(clean_xml) =
                        validate_preserved_docx_table(raw_tbl, self.preservation_ctx)
                    {
                        self.preserved_xml_bytes += clean_xml.len();
                        let full_fp = docx_table_full_fingerprint(&table);
                        let struct_fp = docx_table_structure_fingerprint(&table);
                        let cell_fps = docx_table_cell_fingerprints(&table);
                        table.source_xml.set(RichPreservedTableXml {
                            raw_xml: clean_xml,
                            full_fingerprint: full_fp,
                            structure_fingerprint: struct_fp,
                            cell_fingerprints: cell_fps,
                        });
                    }
                }
            }
        }
        Ok(table)
    }

    #[expect(
        clippy::too_many_arguments,
        reason = "recursive cell inline extractor preserves links, runs, and inline cell images"
    )]
    fn extract_cell_inline(
        &mut self,
        inl: &InlineNode,
        link_url: Option<&str>,
        row: u32,
        col: u32,
        cur_offset: &mut usize,
        para_text: &mut String,
        cell_runs: &mut Vec<RichRun>,
        cell_links: &mut Vec<TableCellLink>,
        cell_images: &mut Vec<TableCellImage>,
        had_blocked_ext_image: &mut bool,
    ) -> Result<(), ConsorsOfficeError> {
        match inl {
            InlineNode::Run(r) => {
                let mut t = String::new();
                for item in &r.items {
                    match item {
                        RunItem::Text(s) => t.push_str(s),
                        RunItem::Tab => t.push('\t'),
                        RunItem::Break(_) => t.push('\n'),
                        RunItem::Opaque(el) if el.local_name() == "drawing" => {
                            match self.media.parse_drawing_image(el, true)? {
                                Some(DrawingImageResult::Embedded(img)) => {
                                    cell_images.push(TableCellImage {
                                        row,
                                        col,
                                        image: img,
                                    });
                                }
                                Some(DrawingImageResult::External(_)) => {
                                    *had_blocked_ext_image = true;
                                    let note =
                                        "표 안의 외부 연결 그림의 자동 다운로드를 차단했으며 저장 시 유지되지 않습니다."
                                            .to_string();
                                    if !self.warnings.contains(&note) {
                                        self.warnings.push(note);
                                    }
                                }
                                None => {}
                            }
                        }
                        _ => {}
                    }
                }
                if !t.is_empty() {
                    let start = *cur_offset;
                    *cur_offset += t.len();
                    para_text.push_str(&t);
                    if let Some(url) = link_url {
                        cell_links.push(TableCellLink {
                            row,
                            col,
                            start: start as u32,
                            end: *cur_offset as u32,
                            url: url.to_string(),
                        });
                    }
                    let mut rr = RichRun::plain(t);
                    map_run_props(&r.props, &mut rr);
                    rr.link = link_url.map(ToString::to_string);
                    cell_runs.push(rr);
                }
            }
            InlineNode::Hyperlink(hl) => {
                let resolved = if let Some(ref anchor) = hl.anchor {
                    safe_link_target(&format!("#{anchor}")).map(str::to_string)
                } else if let Some(ref rid) = hl.r_id {
                    self.media.links.get(rid).cloned()
                } else {
                    None
                };
                let target = resolved.as_deref().or(link_url);
                for ch in &hl.children {
                    self.extract_cell_inline(
                        ch,
                        target,
                        row,
                        col,
                        cur_offset,
                        para_text,
                        cell_runs,
                        cell_links,
                        cell_images,
                        had_blocked_ext_image,
                    )?;
                }
            }
            InlineNode::SimpleField(sf) => {
                for ch in &sf.children {
                    self.extract_cell_inline(
                        ch,
                        link_url,
                        row,
                        col,
                        cur_offset,
                        para_text,
                        cell_runs,
                        cell_links,
                        cell_images,
                        had_blocked_ext_image,
                    )?;
                }
            }
            InlineNode::Opaque(el)
                if el.local_name() == "oMath" || el.local_name() == "oMathPara" =>
            {
                let note = "표 칸 안의 수식은 텍스트만 유지했습니다.".to_string();
                if !self.warnings.contains(&note) {
                    self.warnings.push(note);
                }
                let txt = xml_element_text(el);
                if !txt.is_empty() {
                    *cur_offset += txt.len();
                    para_text.push_str(&txt);
                    cell_runs.push(RichRun::plain(txt));
                }
            }
            _ => {}
        }
        Ok(())
    }
}

/// Scans raw `<w:p>` XML for hostile overflow values that `docx4-model`'s typed parsers drop
/// (e.g. `w:sz > u16::MAX`, `w:lines > u8::MAX`, `w:hSpace > i32::MAX`, `w:ilvl > u8::MAX`,
/// `w:line > i32::MAX`, or `<w:rPr><w:spacing w:val="> i32::MAX"/>`) and clamps/drops them per
/// ConsorsOffice PD-262 / PD-366 / PD-367 / PD-401 / PD-405 contracts.
fn patch_hostile_raw_p_attrs(raw_xml: &str, out_p: &mut RichParagraph) {
    let needs_ppr = raw_xml.contains("pBdr")
        || raw_xml.contains("framePr")
        || raw_xml.contains("numPr")
        || raw_xml.contains("spacing");
    let needs_run_w = raw_xml.contains("<w:w ") || raw_xml.contains("<w:w/");
    if !needs_ppr && !needs_run_w {
        return;
    }
    let Ok(xml_doc) =
        docx4_xml::parse_xml_bytes(raw_xml.as_bytes(), &super::consorsoffice_xml_limits())
    else {
        return;
    };
    if let Some(ppr) = xml_doc
        .root
        .child_elements()
        .find(|c| c.local_name() == "pPr")
    {
        if let Some(pbdr) = ppr.child_elements().find(|c| c.local_name() == "pBdr") {
            let mut borders = out_p.word.borders.clone().unwrap_or_default();
            for side in pbdr.child_elements() {
                let slot = match side.local_name() {
                    "top" => &mut borders.top,
                    "bottom" => &mut borders.bottom,
                    "left" => &mut borders.left,
                    "right" => &mut borders.right,
                    _ => continue,
                };
                if let Some(line) = slot.as_mut() {
                    if let Some(raw_sz) = side.attr("w:sz") {
                        if let Ok(v) = raw_sz.trim().parse::<u64>() {
                            line.eighths = v
                                .clamp(2, u64::from(crate::rich_word_blocks::MAX_BORDER_EIGHTHS))
                                as u8;
                        }
                    }
                    if let Some(raw_sp) = side.attr("w:space") {
                        if let Ok(v) = raw_sp.trim().parse::<u64>() {
                            line.space_pt = v
                                .min(u64::from(crate::rich_word_blocks::MAX_BORDER_SPACE_PT))
                                as u8;
                        }
                    }
                }
            }
            if !borders.is_empty() {
                out_p.word.borders = Some(borders);
            }
        }
        if let Some(fp) = ppr.child_elements().find(|c| c.local_name() == "framePr") {
            if let Some(dc) = out_p.word.drop_cap.as_mut() {
                if let Some(raw_lines) = fp.attr("w:lines") {
                    match raw_lines.trim().parse::<u64>() {
                        Ok(v) if (2..=10).contains(&v) => dc.lines = v as u8,
                        _ => {
                            out_p.word.drop_cap = None;
                        }
                    }
                }
            }
            if let Some(dc) = out_p.word.drop_cap.as_mut() {
                if let Some(raw_hs) = fp.attr("w:hSpace") {
                    dc.distance_twips = match raw_hs.trim().parse::<i128>() {
                        Ok(v) if v >= 0 => v.min(i128::from(
                            crate::rich_word_blocks::MAX_DROP_CAP_DISTANCE_TWIPS,
                        )) as u16,
                        _ => 0,
                    };
                }
            }
        }
        if let Some(num_pr) = ppr.child_elements().find(|c| c.local_name() == "numPr") {
            if let Some(ilvl_el) = num_pr.child_elements().find(|c| c.local_name() == "ilvl") {
                if let Some(raw_ilvl) = ilvl_el.attr("w:val") {
                    if let Ok(v) = raw_ilvl.trim().parse::<u64>() {
                        if v > 8 && out_p.list.is_some() {
                            out_p.list_level = 8;
                        }
                    }
                }
            }
        }
        if let Some(sp) = ppr.child_elements().find(|c| c.local_name() == "spacing") {
            let rule = sp.attr("w:lineRule");
            if let Some(r) = rule {
                if !matches!(r, "auto" | "exact" | "atLeast") {
                    out_p.line_spacing = None;
                }
            }
            if out_p.line_spacing.is_none()
                && rule.is_none_or(|r| matches!(r, "auto" | "exact" | "atLeast"))
            {
                if let Some(raw_line) = sp.attr("w:line") {
                    if let Ok(v) = raw_line.trim().parse::<i64>() {
                        out_p.line_spacing = match rule {
                            Some("exact") => {
                                crate::RichLineSpacing::from_twips(crate::RichLineSpacing::Exact, v)
                            }
                            Some("atLeast") => crate::RichLineSpacing::from_twips(
                                crate::RichLineSpacing::AtLeast,
                                v,
                            ),
                            _ if v > 0 => {
                                let pct =
                                    i128::from(v).saturating_mul(100).saturating_add(120) / 240;
                                crate::RichLineSpacing::multiple(
                                    pct.min(i128::from(i64::MAX)) as i64
                                )
                            }
                            _ => None,
                        };
                    }
                }
            }
        }
    }
    // Check runs for hostile <w:spacing w:val="..."> or <w:w w:val="..."> overflowing i32/u16.
    let mut run_idx = 0usize;
    for ch in xml_doc.root.child_elements() {
        if ch.local_name() != "r" {
            continue;
        }
        let has_text = ch
            .child_elements()
            .any(|rc| matches!(rc.local_name(), "t" | "tab" | "br"));
        if !has_text {
            continue;
        }
        if let Some(run) = out_p.runs.get_mut(run_idx) {
            if let Some(rpr) = ch.child_elements().find(|c| c.local_name() == "rPr") {
                if run.letter_spacing_twips.is_none() {
                    if let Some(sp) = rpr.child_elements().find(|c| c.local_name() == "spacing") {
                        if let Some(raw_v) = sp.attr("w:val") {
                            if let Ok(v) = raw_v.trim().parse::<i64>() {
                                run.letter_spacing_twips =
                                    crate::rich_char_spacing::letter_spacing(v);
                            }
                        }
                    }
                }
                if let Some(w_el) = rpr.child_elements().find(|c| c.local_name() == "w") {
                    if let Some(raw_v) = w_el.attr("w:val") {
                        run.advanced.scale_percent = raw_v
                            .trim()
                            .parse::<i64>()
                            .ok()
                            .and_then(crate::rich_char_adv::char_scale);
                    }
                }
            }
        }
        run_idx += 1;
    }
}

fn push_or_merge_run(runs: &mut Vec<RichRun>, run: RichRun) {
    if let Some(last) = runs.last_mut() {
        let same_fmt = last.bold == run.bold
            && last.italic == run.italic
            && last.underline == run.underline
            && last.strike == run.strike
            && last.size_half_pt == run.size_half_pt
            && last.font == run.font
            && last.font_east_asia == run.font_east_asia
            && last.font_face == run.font_face
            && last.color == run.color
            && last.highlight == run.highlight
            && last.script == run.script
            && last.letter_spacing_twips == run.letter_spacing_twips
            && last.advanced == run.advanced
            && last.link == run.link
            && last.comment_id == run.comment_id
            && last.revision == run.revision
            && last.field_code == run.field_code
            && last.field.is_none()
            && run.field.is_none()
            && last.math.is_none()
            && run.math.is_none()
            && last.form_control.is_none()
            && run.form_control.is_none()
            && last.note_ref.is_none()
            && run.note_ref.is_none()
            && !last.break_clear_all
            && !run.break_clear_all
            && last.bookmark_end.is_none()
            && run.bookmark_start.is_none();
        if same_fmt {
            last.text.push_str(&run.text);
            if run.bookmark_end.is_some() {
                last.bookmark_end = run.bookmark_end;
            }
            return;
        }
    }
    runs.push(run);
}

fn map_cell_border(edge: Option<&ModelBorderEdge>) -> TableBorderEdge {
    let Some(e) = edge else {
        return TableBorderEdge::UNSPECIFIED;
    };
    if e.is_none_or_nil() {
        return TableBorderEdge::NONE;
    }
    let kind = match e.val.as_str() {
        "dashed" | "dashSmallGap" => TableBorderKind::Dashed,
        "dotted" => TableBorderKind::Dotted,
        "double" => TableBorderKind::Double,
        _ if e.sz_eighth_pt >= 10 => TableBorderKind::Thick,
        _ => TableBorderKind::Thin,
    };
    let rgb = e
        .color_hex
        .as_deref()
        .and_then(parse_rgb)
        .unwrap_or(0x0000_0000);
    TableBorderEdge::new(kind, rgb)
}
