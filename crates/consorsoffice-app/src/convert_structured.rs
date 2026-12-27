//! Structured save payloads for `convert_document_format` (PD-073).
//!
//! Instead of the legacy line markup in `body` (`[[TABLE_ROW]]`, `[[SLIDE]]`, …), the WebUI sends
//! one of:
//! - `blocks`: ordered `{"type":"paragraph","runs":[{"text","bold","italic","underline","strike",
//!   "sizeHalfPt","font","color","highlight","link"}],
//!   "align","heading","list"}` and `{"type":"table","rows":[[{"text","value"}]],
//!   "merges":[{"row","col","rowSpan","colSpan"}]}` items (`merges` is optional, PD-130);
//! - `sheets`: `[{"name","cells":[{"ref":"A1","raw":"=SUM(A1:A2)","style":{"bold":true,"sizePt":11.25,"nf":1}}],`n//!   "columns":[{"index":1,"widthPx":120}],"numFmts":["0.00"]}]` for every workbook sheet (`style`, `columns`
//!   and `numFmts` are optional, PD-089; `index` is the 1-based column number; `nf` is the 1-based entry
//!   of `numFmts`, PD-193);
//! - `slides`: `[{"title","bullets":[...],"notes"}]`.
//!
//! Every string is literal content; nothing in it is parsed as markup.

use std::collections::HashSet;

use consorsoffice_formats::{
    char_kerning, char_position, char_scale, check_document_images, font_face, frame_paragraph,
    letter_spacing, normalize_hex_color, rich_word_features::MAX_BOOKMARKS, safe_link_target,
    CharAdvanced, ConsorsOfficeError, ImageBudget, OdsUnpacked, OpenType, PdfWriteOptions,
    RichAlignment, RichBlock, RichColumns, RichDocument, RichField, RichListKind, RichListNumber,
    RichPageFrame, RichParagraph, RichRun, RichScript, RichSlideDeck, RichToc, RichTocSource,
    SheetStyling, SlidePdfOptions, StrictJsonValue, TextFx, MAX_KERNING_HALF_PT,
    MAX_LETTER_SPACING_TWIPS, MAX_PACKED_FX, MAX_PACKED_OPEN_TYPE, MAX_PAGE_FRAME_PARAGRAPHS,
    MAX_PARA_SPACING_TWIPS, MAX_POSITION_HALF_PT, MAX_SCALE_PERCENT, MAX_TOC_PAGE,
};

#[path = "convert_structured_bibliography.rs"]
pub(crate) mod convert_structured_bibliography;
#[path = "convert_structured_blocks.rs"]
pub(crate) mod convert_structured_blocks;
#[path = "convert_structured_chart.rs"]
pub(crate) mod convert_structured_chart;
#[path = "convert_structured_defaults.rs"]
pub(crate) mod convert_structured_defaults;
#[path = "convert_structured_design.rs"]
pub(crate) mod convert_structured_design;
#[path = "convert_structured_notes.rs"]
pub(crate) mod convert_structured_notes;
#[path = "convert_structured_sheet.rs"]
mod convert_structured_sheet;
#[path = "convert_structured_table.rs"]
pub(crate) mod convert_structured_table;
#[path = "convert_structured_word.rs"]
pub(crate) mod convert_structured_word;

use crate::convert_structured_doc::parse_pdf_options;
use crate::line_spacing_json::parse_line_spacing;
use crate::page_setup_json::parse_page_setup;
use convert_structured_sheet::parse_sheets;

/// Largest indent (twips, 1/20 pt) a paragraph may carry: 200 inches.
const MAX_INDENT_TWIPS: i64 = 288_000;
/// Maximum UTF-8 byte length of a `frameCopy` header/footer snapshot string.
const MAX_FRAME_COPY_BYTES: usize = 64 * 1024;

/// Upper bound on runs + table cells + sheet cells + slide items in one payload.
const MAX_STRUCTURED_ITEMS: usize = 500_000;

pub(crate) type SlideTriple = (String, Vec<String>, String);

// The document variant is as large as the deck since the page color and border (PD-446), so the size lint no longer applies.
pub(crate) enum StructuredContent {
    /// A document and the page settings a PDF target writes with it.
    Document(RichDocument, PdfWriteOptions),
    /// Sheets plus their cell formatting and column widths (one SheetStyling per sheet).
    Workbook(Vec<OdsUnpacked>, Vec<SheetStyling>),
    Slides(Vec<SlideTriple>),
    SlideDeck(RichSlideDeck, SlidePdfOptions),
}

pub(crate) fn invalid(msg: impl Into<String>) -> ConsorsOfficeError {
    ConsorsOfficeError::InvalidArgument(msg.into())
}

pub(crate) type JsonObject = [(String, StrictJsonValue)];

pub(crate) fn field<'a>(obj: &'a JsonObject, key: &str) -> Option<&'a StrictJsonValue> {
    match StrictJsonValue::get_field(obj, key) {
        None | Some(StrictJsonValue::Null) => None,
        Some(v) => Some(v),
    }
}

pub(crate) fn opt_str<'a>(
    obj: &'a JsonObject,
    key: &str,
) -> Result<Option<&'a str>, ConsorsOfficeError> {
    field(obj, key)
        .map(|v| {
            v.as_str()
                .ok_or_else(|| invalid(format!("구조화 저장: '{key}'는 문자열이어야 합니다.")))
        })
        .transpose()
}

pub(crate) fn opt_bool(obj: &JsonObject, key: &str) -> Result<bool, ConsorsOfficeError> {
    field(obj, key).map_or(Ok(false), |v| {
        v.as_bool()
            .ok_or_else(|| invalid(format!("구조화 저장: '{key}'는 true/false여야 합니다.")))
    })
}

fn opt_frame_copy(obj: &JsonObject) -> Result<Option<String>, ConsorsOfficeError> {
    match field(obj, "frameCopy") {
        None => Ok(None),
        Some(v) => {
            if let Some(b) = v.as_bool() {
                return Ok(b.then(String::new));
            }
            if let Some(s) = v.as_str() {
                if s.len() > MAX_FRAME_COPY_BYTES {
                    return Err(ConsorsOfficeError::ResourceBudgetExceeded(
                        "구조화 저장: 'frameCopy' 원문 길이가 한도를 넘었습니다.".to_string(),
                    ));
                }
                return Ok(Some(s.to_string()));
            }
            Err(invalid(
                "구조화 저장: 'frameCopy'는 불리언 또는 문자열이어야 합니다.",
            ))
        }
    }
}

/// Run size in half-points (`w:sz` unit): an integer from 2 (1 pt) to 1638 (819 pt).
fn opt_size_half_pt(obj: &JsonObject) -> Result<Option<u16>, ConsorsOfficeError> {
    field(obj, "sizeHalfPt")
        .map(|v| {
            v.as_u64()
                .filter(|n| (2..=1638).contains(n))
                .map(|n| n as u16)
                .ok_or_else(|| invalid("구조화 저장: 'sizeHalfPt'는 2~1638 정수여야 합니다."))
        })
        .transpose()
}

/// Hyperlink address of a run: an `http`, `https` or `mailto` target or an in-document `#anchor` bookmark/heading
/// target (`safe_link_target`); anything else rejects the save instead of being written.
fn opt_link(obj: &JsonObject) -> Result<Option<String>, ConsorsOfficeError> {
    match opt_str(obj, "link")?.filter(|l| !l.is_empty()) {
        None => Ok(None),
        Some(raw) => safe_link_target(raw)
            .map(|url| Some(url.to_string()))
            .ok_or_else(|| invalid("구조화 저장: 허용되지 않는 링크 주소입니다.")),
    }
}

/// Font family name: 1-64 characters without control characters.
fn opt_font(obj: &JsonObject, key: &str) -> Result<Option<String>, ConsorsOfficeError> {
    match opt_str(obj, key)?.map(str::trim).filter(|f| !f.is_empty()) {
        None => Ok(None),
        Some(f) if f.chars().count() <= 64 && !f.chars().any(char::is_control) => {
            Ok(Some(f.to_string()))
        }
        Some(_) => Err(invalid(format!(
            "구조화 저장: '{key}'는 제어 문자 없는 64자 이하 이름이어야 합니다."
        ))),
    }
}

/// `#RRGGBB` or `RRGGBB` color, stored as upper-case `RRGGBB`.
fn opt_color(obj: &JsonObject, key: &str) -> Result<Option<String>, ConsorsOfficeError> {
    match opt_str(obj, key)?.map(str::trim).filter(|c| !c.is_empty()) {
        None => Ok(None),
        Some(c) => normalize_hex_color(c)
            .map(Some)
            .ok_or_else(|| invalid(format!("구조화 저장: '{key}'는 #RRGGBB 색이어야 합니다."))),
    }
}

pub(crate) fn as_array<'a>(
    v: &'a StrictJsonValue,
    what: &str,
) -> Result<&'a [StrictJsonValue], ConsorsOfficeError> {
    v.as_array()
        .ok_or_else(|| invalid(format!("구조화 저장: '{what}'는 배열이어야 합니다.")))
}

pub(crate) fn as_object<'a>(
    v: &'a StrictJsonValue,
    what: &str,
) -> Result<&'a JsonObject, ConsorsOfficeError> {
    v.as_object()
        .ok_or_else(|| invalid(format!("구조화 저장: '{what}' 항목은 객체여야 합니다.")))
}

#[derive(Default)]
pub(crate) struct Budget {
    items: usize,
    pub(super) revisions: usize,
    /// Text boxes and equations so far, and whether a text box is open (PD-401).
    text_boxes: usize,
    maths: usize,
    pub(super) form_controls: usize,
    pub(super) preserved_xml_bytes: usize,
    pub(super) external_images: usize,
    in_text_box: bool,
    /// Bookmark definitions so far, all names seen and the open ranges (PD-395: unique names, paired, max 1,000).
    bookmarks: usize,
    bookmark_names: HashSet<String>,
    open_bookmarks: HashSet<String>,
}

impl Budget {
    pub(crate) fn take(&mut self, n: usize) -> Result<(), ConsorsOfficeError> {
        self.items = self.items.saturating_add(n);
        if self.items > MAX_STRUCTURED_ITEMS {
            return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
                "구조화 저장 항목 수가 한도({MAX_STRUCTURED_ITEMS})를 초과했습니다."
            )));
        }
        Ok(())
    }

    pub(crate) fn bookmark_start(&mut self, name: &str) -> Result<(), ConsorsOfficeError> {
        if self.bookmarks >= MAX_BOOKMARKS {
            return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
                "구조화 저장: 책갈피가 문서당 한도({MAX_BOOKMARKS})를 초과했습니다."
            )));
        }
        if !self.bookmark_names.insert(name.to_string()) {
            return Err(invalid(format!(
                "구조화 저장: 책갈피 이름 '{name}'이 중복되었습니다."
            )));
        }
        self.bookmarks += 1;
        self.open_bookmarks.insert(name.to_string());
        Ok(())
    }

    pub(crate) fn bookmark_end(&mut self, name: &str) -> Result<(), ConsorsOfficeError> {
        if !self.open_bookmarks.remove(name) {
            return Err(invalid(format!(
                "구조화 저장: 시작이 없거나 이미 끝난 책갈피 '{name}'입니다."
            )));
        }
        Ok(())
    }

    pub(crate) fn finish_bookmarks(&self) -> Result<(), ConsorsOfficeError> {
        if self.open_bookmarks.is_empty() {
            Ok(())
        } else {
            Err(invalid("구조화 저장: 끝나지 않은 책갈피가 있습니다."))
        }
    }
}

/// Structured content of a save payload plus what the parser had to drop from it.
pub(crate) type ParsedStructured = (StructuredContent, Vec<String>);

/// Returns the structured content (and warnings) if the payload carries `blocks`, `sheets`, or
/// `slides`.
pub(crate) fn parse_structured_content(
    entries: &JsonObject,
) -> Result<Option<ParsedStructured>, ConsorsOfficeError> {
    let mut budget = Budget::default();
    if let Some(v) = field(entries, "blocks") {
        let mut warnings = Vec::new();
        let mut blocks = parse_blocks(as_array(v, "blocks")?, &mut budget, &mut warnings)?;
        let doc_look = convert_structured_blocks::parse_doc_column_look(entries)?;
        let doc_gap = opt_bounded(entries, "docColumnGap", 0, 5_000)?.map_or(720, |g| g as u16);
        let doc_widths = parse_twip_list(entries, "docColumnWidths", 1, 31_680)?;
        let doc_gaps = parse_twip_list(entries, "docColumnGaps", 0, 65_535)?;
        if let Some(mut doc_cols) = opt_bounded(entries, "docColumns", 0, 16)?
            .filter(|&c| c >= 2)
            .map(|c| RichColumns {
                count: c as u8,
                equal: true,
                gap_twips: doc_gap,
            })
        {
            let doc_specs = make_column_specs(doc_cols.count, doc_widths, doc_gaps)?;
            if doc_specs.is_some() {
                doc_cols.equal = false;
            }
            for block in &mut blocks {
                if let RichBlock::Paragraph(p) = block {
                    if p.columns.is_none() {
                        p.columns = Some(doc_cols);
                        p.word.column_look = doc_look;
                        p.word.column_specs = doc_specs.clone();
                    }
                }
            }
        }
        let notes = convert_structured_notes::parse_doc_notes(entries, &mut budget)?;
        let comments = convert_structured_notes::parse_doc_comments(entries, &mut budget)?;
        let track_changes = opt_bool(entries, "trackChanges")?;
        let word_meta = convert_structured_word::parse_document_word(entries)?;
        let mut page_frame = parse_page_frame(entries, &mut budget)?;
        page_frame.line_numbers = word_meta.line_numbers;
        page_frame.watermark = word_meta.watermark;
        page_frame.hyphenation = word_meta.hyphenation;
        page_frame.pages_notes = word_meta.pages_notes;
        page_frame.page_start = word_meta.page_start;
        let look = crate::page_look_json::parse_page_look(entries)?;
        page_frame.page_color = look.color;
        page_frame.page_border = look.border;
        page_frame.page_image = look.image;
        page_frame.page_image_tile = look.image_tile;
        page_frame.page_fill = look.fill;
        let doc = RichDocument {
            page_frame,
            properties: word_meta.properties,
            title: String::new(),
            blocks,
            official_agency: None,
            notes,
            comments,
            track_changes,
            // The defaults of an opened file come back with the save (PD-363); a new document sends
            // none and is written with the Korean defaults.
            defaults: convert_structured_defaults::parse_doc_defaults(entries)?,
            styles: convert_structured_blocks::parse_doc_styles(entries)?,
            bibliography: convert_structured_bibliography::parse_bibliography(entries)?,
            theme: convert_structured_design::parse_doc_theme(entries)?.map(Box::new),
            protection: convert_structured_design::parse_doc_protection(entries)?.map(Box::new),
            language: word_meta.language,
        };
        check_document_images(&doc)?;
        convert_structured_blocks::check_document_style_refs(&doc)?;
        budget.finish_bookmarks()?;
        let content = StructuredContent::Document(doc, parse_pdf_options(entries)?);
        return Ok(Some((content, warnings)));
    }
    if let Some(v) = field(entries, "sheets") {
        // The workbook's default font (PD-306) decides the pixels of the anchors and the characters of the widths of every
        // sheet, so each sheet takes it before its layout is read.
        let default_font = match field(entries, "defaultFont") {
            Some(v) => crate::sheet_default_font_json::parse_default_font(v)?,
            None => None,
        };
        let cell_styles = crate::sheet_cell_styles_json::parse_cell_styles(entries)?;
        let (sheets, mut stylings) = parse_sheets(
            as_array(v, "sheets")?,
            &mut budget,
            default_font.as_ref(),
            &cell_styles,
        )?;
        if let (Some(names), Some(first)) = (field(entries, "names"), stylings.first_mut()) {
            first.defined_names = crate::sheet_names_json::parse_names_for_save(names)?;
        }
        if let (Some(book), Some(first)) = (field(entries, "workbookProtect"), stylings.first_mut())
        {
            first.workbook_protect = crate::sheet_protect_json::parse_workbook_protect(book)?;
        }
        if let (Some(theme), Some(first)) = (field(entries, "workbookTheme"), stylings.first_mut())
        {
            first.workbook_theme = crate::sheet_table_json::parse_workbook_theme(theme)?;
        }
        let calc_options = field(entries, "calcOptions")
            .map(crate::sheet_calc_options_json::parse_calc_options)
            .transpose()?;
        let wb_properties = convert_structured_word::parse_properties(entries)?;
        let sheet_names: Vec<&str> = sheets.iter().map(|(n, _)| n.as_str()).collect();
        let watch_list = crate::sheet_meta_json::parse_watch_list(entries, &sheet_names)?;
        if let Some(first) = stylings.first_mut() {
            first.date1904 = opt_bool(entries, "date1904")?;
            if let Some(co) = calc_options {
                first.calc_options = co;
            }
            first.properties = wb_properties;
            first.watch_list = watch_list;
        }
        return Ok(Some((
            StructuredContent::Workbook(sheets, stylings),
            vec![],
        )));
    }
    if let Some(v) = field(entries, "slides") {
        let pdf_opts = crate::slide_ext_json::slide_fx_json::parse_slide_pdf_options(entries)?;
        return crate::slide_deck_json::parse_slide_deck(
            entries,
            as_array(v, "slides")?,
            &mut budget,
        )
        .map(|d| Some((StructuredContent::SlideDeck(d, pdf_opts), vec![])));
    }
    Ok(None)
}

/// `"header"` and `"footer"` of a document payload: arrays of paragraph blocks (at most
/// [`MAX_PAGE_FRAME_PARAGRAPHS`] each); a table or picture there rejects the save.
fn parse_page_frame(
    entries: &JsonObject,
    budget: &mut Budget,
) -> Result<RichPageFrame, ConsorsOfficeError> {
    let mut parse = |key: &str| -> Result<Vec<RichParagraph>, ConsorsOfficeError> {
        let Some(value) = field(entries, key) else {
            return Ok(Vec::new());
        };
        let items = as_array(value, key)?;
        if items.len() > MAX_PAGE_FRAME_PARAGRAPHS {
            return Err(invalid(format!(
                "구조화 저장: '{key}'는 문단 {MAX_PAGE_FRAME_PARAGRAPHS}개 이하여야 합니다."
            )));
        }
        items
            .iter()
            .map(|item| {
                budget.take(1)?;
                let obj = as_object(item, key)?;
                if opt_str(obj, "type")? != Some("paragraph") {
                    return Err(invalid(format!(
                        "구조화 저장: '{key}'에는 문단만 올 수 있습니다."
                    )));
                }
                parse_paragraph(obj, budget).map(|p| frame_paragraph(&p))
            })
            .collect()
    };
    let parsed = parse_page_setup(entries)?;
    let first_header = parse("firstHeader")?;
    let first_footer = parse("firstFooter")?;
    let even_header = parse("evenHeader")?;
    let even_footer = parse("evenFooter")?;
    let first_page_different = opt_bool(entries, "firstPageDifferent")?
        || !first_header.is_empty()
        || !first_footer.is_empty();
    let even_odd_different = opt_bool(entries, "evenOddDifferent")?
        || !even_header.is_empty()
        || !even_footer.is_empty();
    Ok(RichPageFrame {
        header: parse("header")?,
        footer: parse("footer")?,
        first_header,
        first_footer,
        even_header,
        even_footer,
        first_page_different,
        even_odd_different,
        margins: parsed.margins,
        paper: parsed.paper,
        binding: parsed.binding,
        line_numbers: None,
        watermark: None,
        hyphenation: None,
        page_color: None,
        page_border: None,
        page_image: None,
        page_image_tile: false,
        page_fill: None,
        section_setups: parsed.section_setups,
        pages_notes: None,
        page_start: None,
        paper_source: parsed.paper_source,
        direction: parsed.direction,
        doc_grid: parsed.doc_grid,
        text_direction: parsed.text_direction,
        drawing_grid: parsed.drawing_grid,
    })
}

/// Run field: `"page"` (the page number), `"pages"` (the page count), `"filename"` or absent.
fn opt_run_field(run: &JsonObject) -> Result<Option<RichField>, ConsorsOfficeError> {
    match opt_str(run, "field")? {
        None | Some("") => Ok(None),
        Some("page") => Ok(Some(RichField::PageNumber)),
        Some("pages") => Ok(Some(RichField::TotalPages)),
        Some("filename") => Ok(Some(RichField::FileName)),
        Some(other) => Err(invalid(format!("구조화 저장: 알 수 없는 필드 '{other}'"))),
    }
}

pub(crate) fn parse_runs(
    obj: &JsonObject,
    budget: &mut Budget,
) -> Result<Vec<RichRun>, ConsorsOfficeError> {
    let mut runs = Vec::new();
    if let Some(v) = field(obj, "runs") {
        for item in as_array(v, "runs")? {
            budget.take(1)?;
            let run = as_object(item, "runs")?;
            let text = field(run, "text")
                .ok_or_else(|| invalid("구조화 저장: run에는 'text'가 필요합니다."))?
                .as_str()
                .ok_or_else(|| invalid("구조화 저장: run 'text'는 문자열이어야 합니다."))?;
            let (note_ref, comment_id, revision) =
                convert_structured_notes::parse_run_annotations(run, budget)?;
            let word = convert_structured_word::parse_run_word(run)?;
            if let Some(name) = word.bookmark_start.as_deref() {
                budget.bookmark_start(name)?;
            }
            if let Some(name) = word.bookmark_end.as_deref() {
                budget.bookmark_end(name)?;
            }
            runs.push(RichRun {
                field_code: word.field_code,
                bookmark_start: word.bookmark_start,
                bookmark_end: word.bookmark_end,
                field: opt_run_field(run)?,
                link: opt_link(run)?,
                text: text.to_string(),
                bold: opt_bool(run, "bold")?,
                italic: opt_bool(run, "italic")?,
                underline: opt_bool(run, "underline")?,
                strike: opt_bool(run, "strike")?,
                size_half_pt: opt_size_half_pt(run)?,
                font: opt_font(run, "font")?,
                // The East Asian face when it differs from `font` (PD-376); the same name is the one font.
                font_east_asia: opt_font(run, "fontEastAsia")?,
                // A face that is too long or has control characters reads as none (PD-368).
                font_face: opt_str(run, "fontFace")?.and_then(font_face),
                color: opt_color(run, "color")?,
                highlight: opt_color(run, "highlight")?,
                script: opt_script(run)?,
                letter_spacing_twips: opt_bounded(
                    run,
                    "letterSpacingTwips",
                    -i64::from(MAX_LETTER_SPACING_TWIPS),
                    i64::from(MAX_LETTER_SPACING_TWIPS),
                )?
                .and_then(letter_spacing),
                advanced: opt_advanced(run)?,
                note_ref,
                comment_id,
                revision,
                math: convert_structured_blocks::parse_run_math(run, budget)?,
                form_control: convert_structured_blocks::parse_run_form_control(run, budget)?,
                break_clear_all: opt_bool(run, "breakClearAll")?,
            });
        }
    }
    Ok(runs)
}

pub(crate) fn parse_alignment(
    obj: &JsonObject,
) -> Result<Option<RichAlignment>, ConsorsOfficeError> {
    opt_str(obj, "align")?
        .filter(|a| !a.trim().is_empty())
        .map(|a| {
            RichAlignment::parse(a)
                .ok_or_else(|| invalid(format!("구조화 저장: 알 수 없는 정렬 '{a}'")))
        })
        .transpose()
}

fn parse_paragraph(
    obj: &JsonObject,
    budget: &mut Budget,
) -> Result<RichParagraph, ConsorsOfficeError> {
    let runs = parse_runs(obj, budget)?;
    let alignment = parse_alignment(obj)?;
    let heading_level = match field(obj, "heading") {
        None => 0,
        Some(v) => v
            .as_u64()
            .filter(|n| *n <= 6)
            .ok_or_else(|| invalid("구조화 저장: 'heading'은 0~6 정수여야 합니다."))?
            as u8,
    };
    let (toc, toc_source) = convert_structured_word::parse_toc(obj)?;
    if toc.is_some() {
        for link in runs.iter().filter_map(|run| run.link.as_deref()) {
            if let Some(name) = link.strip_prefix('#') {
                if consorsoffice_formats::rich_document::toc_bookmark_number(name).is_none() {
                    return Err(invalid(
                        "구조화 저장: 목차 문단의 안쪽 링크는 '#_TocN' 책갈피여야 합니다.",
                    ));
                }
            }
        }
    }
    let bookmark = match field(obj, "bookmark") {
        None => None,
        Some(v) => Some(
            v.as_u64()
                .and_then(|n| u32::try_from(n).ok())
                .filter(|n| *n > 0)
                .ok_or_else(|| invalid("구조화 저장: 'bookmark'는 1 이상의 정수여야 합니다."))?,
        ),
    };
    let toc_page = match field(obj, "tocPage") {
        None => None,
        Some(v) => Some(
            v.as_u64()
                .and_then(|n| u32::try_from(n).ok())
                .filter(|n| (1..=MAX_TOC_PAGE).contains(n))
                .filter(|_| {
                    matches!(toc, Some(RichToc::Entry(_)))
                        && !matches!(
                            toc_source.as_deref(),
                            Some(RichTocSource::Index { .. } | RichTocSource::Bibliography { .. })
                        )
                })
                .ok_or_else(|| {
                    invalid("구조화 저장: 'tocPage'는 목차 항목의 1~9999999 정수여야 합니다.")
                })?,
        ),
    };
    let toc_dots = opt_bool(obj, "tocDots")?;
    let list = match opt_str(obj, "list")? {
        None | Some("") => None,
        Some("bullet") => Some(RichListKind::Bullet),
        Some("ordered") => Some(RichListKind::Ordered),
        Some("task") => Some(RichListKind::Task),
        Some(other) => return Err(invalid(format!("구조화 저장: 알 수 없는 목록 '{other}'"))),
    };
    let task_checked = opt_bool(obj, "checked")? && list == Some(RichListKind::Task);
    let raw_list_level = opt_bounded(obj, "listLevel", 0, 8)?.unwrap_or(0) as u8;
    let list_level = if list.is_some() { raw_list_level } else { 0 };
    let list_number = match opt_str(obj, "listNumber")?.filter(|s| !s.is_empty()) {
        None => None,
        Some(code) => {
            let parsed = RichListNumber::from_wire_code(code)
                .ok_or_else(|| invalid(format!("구조화 저장: 알 수 없는 번호 서식 '{code}'")))?;
            (list == Some(RichListKind::Ordered)).then_some(parsed)
        }
    };
    let (columns, column_specs) = match field(obj, "columns") {
        None => (None, None),
        Some(v) => parse_doc_columns(v)?,
    };
    let mut word = convert_structured_blocks::parse_paragraph_blocks(obj, budget)?;
    word.column_specs = column_specs;
    let (caption, section_break) = convert_structured_word::parse_paragraph_word(obj)?;
    Ok(RichParagraph {
        list_level,
        list_number,
        task_checked,
        runs,
        alignment,
        heading_level,
        list,
        left_indent_twips: opt_bounded(obj, "leftIndentTwips", 0, MAX_INDENT_TWIPS)?
            .map(|v| v as u32),
        right_indent_twips: opt_bounded(obj, "rightIndentTwips", 0, MAX_INDENT_TWIPS)?
            .map(|v| v as u32),
        first_line_indent_twips: opt_bounded(
            obj,
            "firstLineIndentTwips",
            -MAX_INDENT_TWIPS,
            MAX_INDENT_TWIPS,
        )?
        .map(|v| v as i32),
        line_spacing: parse_line_spacing(obj)?,
        space_before_twips: opt_bounded(
            obj,
            "spaceBeforeTwips",
            0,
            i64::from(MAX_PARA_SPACING_TWIPS),
        )?
        .map(|v| v as u32),
        space_after_twips: opt_bounded(
            obj,
            "spaceAfterTwips",
            0,
            i64::from(MAX_PARA_SPACING_TWIPS),
        )?
        .map(|v| v as u32),
        toc,
        toc_source,
        bookmark,
        toc_page,
        toc_dots,
        page_break_before: opt_bool(obj, "pageBreakBefore")?,
        keep_next: opt_bool(obj, "keepNext")?,
        keep_lines: opt_bool(obj, "keepLines")?,
        widow_control: opt_bool(obj, "widowControl")?,
        columns,
        frame_copy: opt_frame_copy(obj)?,
        caption,
        section_break,
        word,
    })
}

fn parse_twip_list(
    obj: &JsonObject,
    key: &str,
    min: i64,
    max: i64,
) -> Result<Option<Vec<i64>>, ConsorsOfficeError> {
    let Some(v) = field(obj, key) else {
        return Ok(None);
    };
    let items = as_array(v, key)?;
    let mut out = Vec::with_capacity(items.len());
    for item in items {
        let n = match item {
            StrictJsonValue::Number(text) => text.parse::<i64>().ok(),
            _ => None,
        }
        .filter(|n| (*n >= min) && (*n <= max))
        .ok_or_else(|| {
            invalid(format!(
                "구조화 저장: '{key}'는 {min}~{max} 정수 배열이어야 합니다."
            ))
        })?;
        out.push(n);
    }
    Ok(Some(out))
}

fn make_column_specs(
    count: u8,
    widths: Option<Vec<i64>>,
    gaps: Option<Vec<i64>>,
) -> Result<
    Option<Box<[consorsoffice_formats::rich_word_blocks::RichColumnSpec]>>,
    ConsorsOfficeError,
> {
    match (widths, gaps) {
        (None, None) => Ok(None),
        (Some(widths), Some(gaps)) => {
            if widths.len() != usize::from(count) || gaps.len() != usize::from(count) {
                return Err(invalid(
                    "구조화 저장: 'widthsTwips'와 'gapsTwips'의 길이는 단 개수와 같아야 합니다.",
                ));
            }
            let specs: Vec<_> = widths
                .iter()
                .zip(gaps.iter())
                .map(
                    |(w, g)| consorsoffice_formats::rich_word_blocks::RichColumnSpec {
                        width_twips: *w as u32,
                        gap_twips: *g as u16,
                    },
                )
                .collect();
            Ok(Some(specs.into_boxed_slice()))
        }
        _ => Err(invalid(
            "구조화 저장: 'widthsTwips'와 'gapsTwips'는 함께 있어야 합니다.",
        )),
    }
}

type ParsedDocColumns = (
    Option<RichColumns>,
    Option<Box<[consorsoffice_formats::rich_word_blocks::RichColumnSpec]>>,
);

fn parse_doc_columns(v: &StrictJsonValue) -> Result<ParsedDocColumns, ConsorsOfficeError> {
    let obj = as_object(v, "columns")?;
    let count = opt_bounded(obj, "count", 1, 16)?
        .ok_or_else(|| invalid("구조화 저장: 'columns.count'는 1~16 정수여야 합니다."))?
        as u8;
    let equal = match field(obj, "equal") {
        None => true,
        Some(_) => opt_bool(obj, "equal")?,
    };
    let gap_twips = opt_bounded(obj, "gapTwips", 0, i64::from(u16::MAX))?.unwrap_or(720) as u16;
    let widths = parse_twip_list(obj, "widthsTwips", 1, 31_680)?;
    let gaps = parse_twip_list(obj, "gapsTwips", 0, 65_535)?;
    if count < 2 {
        if widths.is_some() || gaps.is_some() {
            return Err(invalid(
                "구조화 저장: 'widthsTwips'와 'gapsTwips'는 두 단 이상에만 쓸 수 있습니다.",
            ));
        }
        return Ok((None, None));
    }
    let specs = make_column_specs(count, widths, gaps)?;
    Ok((
        Some(RichColumns {
            count,
            equal: equal && specs.is_none(),
            gap_twips,
        }),
        specs,
    ))
}

/// Optional integer field within `min..=max`.
pub(crate) fn opt_bounded(
    obj: &JsonObject,
    key: &str,
    min: i64,
    max: i64,
) -> Result<Option<i64>, ConsorsOfficeError> {
    field(obj, key)
        .map(|v| match v {
            StrictJsonValue::Number(text) => text
                .parse::<i64>()
                .ok()
                .filter(|n| (min..=max).contains(n))
                .ok_or_else(|| {
                    invalid(format!(
                        "구조화 저장: '{key}'는 {min}~{max} 정수여야 합니다."
                    ))
                }),
            _ => Err(invalid(format!("구조화 저장: '{key}'는 숫자여야 합니다."))),
        })
        .transpose()
}

/// Width scale, raised or lowered position and kerning threshold of a run (PD-372), its packed OpenType
/// features and its line-grid switch (PD-376). Each number is an integer inside the model's bounds or absent,
/// `snapToGrid` is a boolean (`false` turns the grid off); a value outside them rejects the save.
fn opt_advanced(run: &JsonObject) -> Result<CharAdvanced, ConsorsOfficeError> {
    let max_position = i64::from(MAX_POSITION_HALF_PT);
    let open_type = match opt_bounded(run, "openType", 1, i64::from(MAX_PACKED_OPEN_TYPE))? {
        None => OpenType::default(),
        Some(packed) => u32::try_from(packed)
            .ok()
            .and_then(OpenType::unpack)
            .ok_or_else(|| invalid("구조화 저장: 'openType'의 칸 값이 범위를 벗어났습니다."))?,
    };
    let opt_hex_u32 = |key: &str| -> Result<Option<u32>, ConsorsOfficeError> {
        match opt_str(run, key)?.filter(|c| !c.is_empty()) {
            None => Ok(None),
            Some(hex) => Ok(Some(
                normalize_hex_color(hex)
                    .and_then(|c| u32::from_str_radix(&c, 16).ok())
                    .ok_or_else(|| {
                        invalid(format!(
                            "구조화 저장: '{key}'는 6자리 16진 색이어야 합니다."
                        ))
                    })?,
            )),
        }
    };
    let underline_color = opt_hex_u32("underlineColor")?;
    let packed_fx = opt_bounded(run, "textFx", 1, i64::from(MAX_PACKED_FX))?.unwrap_or(0);
    let mut fx = u32::try_from(packed_fx)
        .ok()
        .and_then(|packed| TextFx::unpack(packed, underline_color))
        .ok_or_else(|| invalid("구조화 저장: 'textFx'의 칸 값이 범위를 벗어났습니다."))?;
    fx.text_fill_color = opt_hex_u32("textFillColor")?;
    fx.text_gradient = match opt_str(run, "textGradient")?.filter(|g| !g.is_empty()) {
        None => None,
        Some(raw) => {
            let parts: Vec<&str> = raw.split(',').collect();
            let bad = || {
                invalid("구조화 저장: 'textGradient'는 'RRGGBB,RRGGBB,0~359' 형식이어야 합니다.")
            };
            if parts.len() != 3 {
                return Err(bad());
            }
            let color = |s: &str| -> Result<u32, ConsorsOfficeError> {
                normalize_hex_color(s)
                    .and_then(|c| u32::from_str_radix(&c, 16).ok())
                    .ok_or_else(bad)
            };
            let angle = parts[2]
                .trim()
                .parse::<u16>()
                .ok()
                .filter(|a| *a <= 359)
                .ok_or_else(bad)?;
            Some(consorsoffice_formats::TextGradient {
                from: color(parts[0].trim())?,
                to: color(parts[1].trim())?,
                angle_deg: angle,
            })
        }
    };
    fx.text_outline_color = opt_hex_u32("textOutlineColor")?;
    fx.text_outline_width_qpt = opt_bounded(
        run,
        "textOutlineWidthQpt",
        1,
        i64::from(consorsoffice_formats::MAX_TEXT_OUTLINE_QPT),
    )?
    .map(|v| v as u16);
    fx.text_shadow = opt_bool(run, "textShadow")?;
    fx.text_glow_color = opt_hex_u32("textGlowColor")?;
    fx.text_reflection = opt_bool(run, "textReflection")?;
    let grid_snap_off = match field(run, "snapToGrid") {
        None => false,
        Some(v) => !v
            .as_bool()
            .ok_or_else(|| invalid("구조화 저장: 'snapToGrid'는 true/false여야 합니다."))?,
    };
    Ok(CharAdvanced {
        open_type,
        fx,
        grid_snap_off,
        scale_percent: opt_bounded(run, "scalePercent", 1, i64::from(MAX_SCALE_PERCENT))?
            .and_then(char_scale),
        position_half_pt: opt_bounded(run, "positionHalfPt", -max_position, max_position)?
            .and_then(char_position),
        kerning_half_pt: opt_bounded(run, "kerningHalfPt", 1, i64::from(MAX_KERNING_HALF_PT))?
            .and_then(char_kerning),
    })
}

/// Run position: `"superscript"`, `"subscript"` or absent.
fn opt_script(run: &JsonObject) -> Result<RichScript, ConsorsOfficeError> {
    match opt_str(run, "script")? {
        None | Some("") | Some("normal") => Ok(RichScript::Normal),
        Some("superscript") => Ok(RichScript::Superscript),
        Some("subscript") => Ok(RichScript::Subscript),
        Some(other) => Err(invalid(format!("구조화 저장: 알 수 없는 첨자 '{other}'"))),
    }
}

fn parse_blocks(
    items: &[StrictJsonValue],
    budget: &mut Budget,
    warnings: &mut Vec<String>,
) -> Result<Vec<RichBlock>, ConsorsOfficeError> {
    let mut blocks = Vec::with_capacity(items.len());
    let mut img_budget = ImageBudget::default();
    let mut chart_count = 0usize;
    for item in items {
        budget.take(1)?;
        let obj = as_object(item, "blocks")?;
        match opt_str(obj, "type")? {
            Some("paragraph") => blocks.push(RichBlock::Paragraph(Box::new(parse_paragraph(
                obj, budget,
            )?))),
            Some("table") => blocks.push(RichBlock::Table(convert_structured_table::parse_table(
                obj,
                budget,
                &mut img_budget,
                warnings,
            )?)),
            Some("image") => blocks.push(RichBlock::Image(
                convert_structured_table::parse_image_budgeted(obj, &mut img_budget)?,
            )),
            Some("externalImage") => blocks.push(RichBlock::ExternalImage(Box::new(
                convert_structured_blocks::parse_external_image(obj, budget)?,
            ))),
            Some("chart") => blocks.push(RichBlock::Chart(Box::new(
                convert_structured_chart::parse_doc_chart(obj, &mut chart_count)?,
            ))),
            other => {
                return Err(invalid(format!(
                    "구조화 저장: 알 수 없는 블록 유형 {:?}",
                    other.unwrap_or("")
                )))
            }
        }
    }
    Ok(blocks)
}

pub use crate::convert_structured_encode::RichPdfRenderer;
pub(crate) use crate::convert_structured_encode::{
    encode_source_target, encode_structured, encode_target,
};
