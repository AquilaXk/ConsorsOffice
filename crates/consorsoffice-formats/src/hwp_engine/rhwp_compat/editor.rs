//! Stateful `DocumentCore` and `EditorSession` backed by `rhwp 0.9.3` parse/serialize/PDF
//! and deterministic v1/v2 layout caching.

use std::cell::RefCell;

use serde_json::{json, Value};

use super::commands::{
    delete_text_from_para, execute_edit_command, insert_text_into_para, EditCommand,
};
use super::error::{HwpEngineError, Result};
use super::io::{serialize_document, SerializeFormat, SerializeOptions};
use super::layout::{layout_document, layout_document_to_paint_document, DocumentLayout};
use super::model::{
    number_format_name, page_number_position_name, parse_number_format_code,
    parse_page_number_position_code, Alignment, ApplyPageTarget, Document, FieldControl, FieldKind,
    HeaderFooter, InlineControl, LineSpacingKind, NumberingDef, PageNumberConfig, Paragraph, Run,
    Table,
};
use super::paint::{
    FontEnvironment, PaintDocument, PdfRenderOptions, PdfTextMode, RenderProfile,
    SemanticHtmlOptions, SvgRenderOptions,
};
use super::render::{
    render_document_to_semantic_html, render_paint_document_to_pdf_with_fonts,
    render_paint_document_to_svg, render_paint_document_to_svg_with_options,
};
use super::units::HwpUnit;

const MAX_UNDO_FRAMES: usize = 128;

#[derive(Debug, Clone)]
struct UndoFrame {
    label: String,
    before: Document,
}

/// Core document state with undo/redo, transactions, and revision tracking.
pub struct DocumentCore {
    doc: Document,
    revision: u64,
    undo_stack: Vec<UndoFrame>,
    redo_stack: Vec<UndoFrame>,
    tx_snapshot: Option<(String, Document)>,
    dirty_pages: Vec<usize>,
    is_distribution: bool,
}

impl DocumentCore {
    pub fn from_document(doc: Document) -> Self {
        let is_distribution = doc.is_distribution;
        Self {
            doc,
            revision: 1,
            undo_stack: Vec::new(),
            redo_stack: Vec::new(),
            tx_snapshot: None,
            dirty_pages: vec![0],
            is_distribution,
        }
    }

    pub fn document(&self) -> &Document {
        &self.doc
    }

    pub fn document_mut(&mut self) -> &mut Document {
        self.bump_revision();
        &mut self.doc
    }

    pub fn revision(&self) -> u64 {
        self.revision
    }

    pub fn invalidate_caches(&mut self) {
        self.bump_revision();
    }

    pub fn can_undo(&self) -> bool {
        !self.undo_stack.is_empty()
    }

    pub fn can_redo(&self) -> bool {
        !self.redo_stack.is_empty()
    }

    pub fn dirty_pages(&self) -> Vec<usize> {
        self.dirty_pages.clone()
    }

    pub fn is_distribution(&self) -> bool {
        self.is_distribution
    }

    pub fn set_distribution(&mut self, value: bool) {
        self.is_distribution = value;
    }

    fn bump_revision(&mut self) {
        self.revision = self.revision.saturating_add(1);
        if self.dirty_pages.is_empty() {
            self.dirty_pages.push(0);
        }
    }

    fn push_undo(&mut self, label: impl Into<String>, before: Document) {
        if self.tx_snapshot.is_some() {
            return;
        }
        if self.undo_stack.len() >= MAX_UNDO_FRAMES {
            self.undo_stack.remove(0);
        }
        self.undo_stack.push(UndoFrame {
            label: label.into(),
            before,
        });
        self.redo_stack.clear();
    }

    pub fn begin_transaction(&mut self, label: impl Into<String>) {
        if self.tx_snapshot.is_none() {
            self.tx_snapshot = Some((label.into(), self.doc.clone()));
        }
    }

    pub fn commit_transaction(&mut self) -> Result<bool> {
        if let Some((label, before)) = self.tx_snapshot.take() {
            self.push_undo(label, before);
            self.bump_revision();
            Ok(true)
        } else {
            Ok(false)
        }
    }

    pub fn rollback_transaction(&mut self) -> Result<bool> {
        if let Some((_, before)) = self.tx_snapshot.take() {
            self.doc = before;
            self.bump_revision();
            Ok(true)
        } else {
            Ok(false)
        }
    }

    pub fn execute(&mut self, cmd: EditCommand) -> Result<()> {
        let before = self.doc.clone();
        execute_edit_command(&mut self.doc, cmd)?;
        self.push_undo("edit", before);
        self.bump_revision();
        Ok(())
    }

    pub fn execute_batch(
        &mut self,
        label: impl Into<String>,
        cmds: Vec<EditCommand>,
    ) -> Result<()> {
        let before = self.doc.clone();
        for cmd in cmds {
            if let Err(err) = execute_edit_command(&mut self.doc, cmd) {
                self.doc = before;
                return Err(err);
            }
        }
        self.push_undo(label, before);
        self.bump_revision();
        Ok(())
    }

    pub fn undo(&mut self) -> bool {
        let Some(frame) = self.undo_stack.pop() else {
            return false;
        };
        let current = std::mem::replace(&mut self.doc, frame.before);
        self.redo_stack.push(UndoFrame {
            label: frame.label,
            before: current,
        });
        self.bump_revision();
        true
    }

    pub fn redo(&mut self) -> bool {
        let Some(frame) = self.redo_stack.pop() else {
            return false;
        };
        let current = std::mem::replace(&mut self.doc, frame.before);
        self.undo_stack.push(UndoFrame {
            label: frame.label,
            before: current,
        });
        self.bump_revision();
        true
    }
}

/// Interactive HWP editor session wrapping [`DocumentCore`] and a cached layout pass.
pub struct EditorSession {
    core: DocumentCore,
    source_format: String,
    password_protected: bool,
    font_env: FontEnvironment,
    cached_layout: RefCell<Option<(u64, DocumentLayout)>>,
}

impl EditorSession {
    pub const MAX_DELTA_DIRTY_PAGES: usize = 16;

    pub fn create_blank(font_env: FontEnvironment) -> Self {
        Self::from_document(Document::new_blank(), "blank", false, font_env)
    }

    pub fn create_sample(font_env: FontEnvironment) -> Self {
        Self::from_document(Document::sample_demo(), "hwpx", false, font_env)
    }

    pub fn from_document(
        doc: Document,
        source_format: impl Into<String>,
        password_protected: bool,
        font_env: FontEnvironment,
    ) -> Self {
        let fmt = source_format.into();
        let resolved_fmt = if fmt.is_empty() {
            match doc.format {
                super::model::DocumentFormat::Hwp5 => "hwp".to_string(),
                super::model::DocumentFormat::Hwp3 => "hwp3".to_string(),
                super::model::DocumentFormat::Hml => "hml".to_string(),
                _ => "hwpx".to_string(),
            }
        } else {
            fmt
        };
        Self {
            core: DocumentCore::from_document(doc),
            source_format: resolved_fmt,
            password_protected,
            font_env,
            cached_layout: RefCell::new(None),
        }
    }

    fn with_layout<R>(&self, f: impl FnOnce(&DocumentLayout) -> R) -> R {
        let rev = self.core.revision();
        let mut cache = self.cached_layout.borrow_mut();
        let needs_rebuild = cache.as_ref().is_none_or(|(r, _)| *r != rev);
        if needs_rebuild {
            let laid = layout_document(self.core.document());
            *cache = Some((rev, laid));
        }
        let (_, layout) = cache.as_ref().expect("layout cache populated");
        f(layout)
    }

    pub fn core(&self) -> &DocumentCore {
        &self.core
    }

    pub fn core_mut(&mut self) -> &mut DocumentCore {
        &mut self.core
    }

    pub fn document(&self) -> &Document {
        self.core.document()
    }

    pub fn font_env(&self) -> &FontEnvironment {
        &self.font_env
    }

    pub fn revision(&self) -> u64 {
        self.core.revision()
    }

    pub fn source_format(&self) -> String {
        self.source_format.clone()
    }

    pub fn is_password_protected(&self) -> bool {
        self.password_protected
    }

    pub fn is_distribution(&self) -> bool {
        self.core.is_distribution()
    }

    pub fn convert_to_editable(&mut self) -> Result<bool> {
        let was = self.core.is_distribution();
        self.core.set_distribution(false);
        self.core.invalidate_caches();
        Ok(was)
    }

    pub fn can_undo(&self) -> bool {
        self.core.can_undo()
    }

    pub fn can_redo(&self) -> bool {
        self.core.can_redo()
    }

    pub fn undo(&mut self) -> bool {
        self.core.undo()
    }

    pub fn redo(&mut self) -> bool {
        self.core.redo()
    }

    pub fn begin_transaction(&mut self, label: &str) {
        self.core.begin_transaction(label);
    }

    pub fn commit_transaction(&mut self) -> Result<bool> {
        self.core.commit_transaction()
    }

    pub fn rollback_transaction(&mut self) -> Result<bool> {
        self.core.rollback_transaction()
    }

    pub fn execute_command_json(&mut self, cmd_json: &str) -> Result<()> {
        let cmd: EditCommand = serde_json::from_str(cmd_json).map_err(|err| {
            HwpEngineError::EditError(format!("invalid edit command JSON: {err}"))
        })?;
        self.core.execute(cmd)
    }

    pub fn run_hwpctl_action(&mut self, action: &str, params_json: Option<&str>) -> Result<bool> {
        let params: Option<Value> = match params_json {
            Some(raw) if !raw.trim().is_empty() => {
                Some(serde_json::from_str(raw).map_err(|err| {
                    HwpEngineError::Json(format!("invalid hwpctl params JSON: {err}"))
                })?)
            }
            _ => None,
        };
        match action {
            "Undo" => Ok(self.undo()),
            "Redo" => Ok(self.redo()),
            "RecalculateTables" => {
                self.core.execute(EditCommand::RecalculateTables)?;
                Ok(true)
            }
            "RedactPii" => {
                let replacement = params
                    .as_ref()
                    .and_then(|v| v.get("items"))
                    .and_then(|i| i.get("Replacement"))
                    .and_then(Value::as_str)
                    .unwrap_or("***")
                    .to_string();
                let before = self.core.document().clone();
                let mut changed = false;
                for sec in &mut self.core.document_mut().sections {
                    for p in &mut sec.paragraphs {
                        for run in &mut p.runs {
                            if !run.text.is_empty() {
                                let (redacted, did) = redact_pii_in_text(&run.text, &replacement);
                                if did {
                                    run.text = redacted;
                                    changed = true;
                                }
                            }
                            if let Some(InlineControl::Field(f)) = &mut run.control {
                                if !f.text.is_empty() {
                                    let (redacted, did) = redact_pii_in_text(&f.text, &replacement);
                                    if did {
                                        f.text = redacted;
                                        changed = true;
                                    }
                                }
                            }
                        }
                    }
                }
                if changed {
                    self.core.push_undo("RedactPii", before);
                    self.core.bump_revision();
                }
                Ok(changed)
            }
            "SanitizeDocument" => {
                let items = params.as_ref().and_then(|v| v.get("items"));
                let strip_meta = items
                    .and_then(|i| i.get("StripMetadata"))
                    .and_then(Value::as_bool)
                    .unwrap_or(true);
                let strip_hf = items
                    .and_then(|i| i.get("StripHeadersFooters"))
                    .and_then(Value::as_bool)
                    .unwrap_or(false);
                let clear_fields = items
                    .and_then(|i| i.get("ClearFields"))
                    .and_then(Value::as_bool)
                    .unwrap_or(false);
                let before = self.core.document().clone();
                let doc = self.core.document_mut();
                let mut changed = false;
                if strip_meta {
                    doc.summary = super::model::DocumentSummary::default();
                    changed = true;
                }
                if strip_hf {
                    for sec in &mut doc.sections {
                        if !sec.headers.is_empty() || !sec.footers.is_empty() {
                            sec.headers.clear();
                            sec.footers.clear();
                            changed = true;
                        }
                    }
                }
                if clear_fields {
                    for sec in &mut doc.sections {
                        for p in &mut sec.paragraphs {
                            let old_len = p.runs.len();
                            p.runs
                                .retain(|r| !matches!(r.control, Some(InlineControl::Field(_))));
                            if p.runs.len() != old_len {
                                changed = true;
                            }
                        }
                    }
                }
                if changed {
                    self.core.push_undo("SanitizeDocument", before);
                    self.core.bump_revision();
                }
                Ok(changed)
            }
            _ => Ok(false),
        }
    }

    pub fn page_count(&self) -> usize {
        self.with_layout(|l| l.pages.len().max(1))
    }

    pub fn dirty_pages(&self) -> Vec<usize> {
        let count = self.page_count();
        (0..count.min(Self::MAX_DELTA_DIRTY_PAGES)).collect()
    }

    pub fn section_count(&self) -> usize {
        self.core.document().sections.len()
    }

    pub fn paragraph_count(&self, section_index: usize) -> Result<usize> {
        self.core
            .document()
            .sections
            .get(section_index)
            .map(|s| s.paragraphs.len())
            .ok_or_else(|| {
                HwpEngineError::EditError(format!("section {section_index} out of range"))
            })
    }

    pub fn paragraph_length(&self, section_index: usize, para_index: usize) -> Result<usize> {
        let p = self
            .core
            .document()
            .sections
            .get(section_index)
            .and_then(|s| s.paragraphs.get(para_index))
            .ok_or_else(|| {
                HwpEngineError::EditError(format!(
                    "paragraph ({section_index}, {para_index}) out of range"
                ))
            })?;
        Ok(p.plain_text().chars().count())
    }

    pub fn get_text_range(
        &self,
        section_index: usize,
        para_index: usize,
        start_char: usize,
        len_chars: usize,
    ) -> Result<String> {
        let p = self
            .core
            .document()
            .sections
            .get(section_index)
            .and_then(|s| s.paragraphs.get(para_index))
            .ok_or_else(|| {
                HwpEngineError::EditError(format!(
                    "paragraph ({section_index}, {para_index}) out of range"
                ))
            })?;
        let text = p.plain_text();
        Ok(text.chars().skip(start_char).take(len_chars).collect())
    }

    pub fn read_paragraph_range(
        &self,
        section_idx: usize,
        start: usize,
        count: usize,
    ) -> Result<String> {
        let sec = self
            .core
            .document()
            .sections
            .get(section_idx)
            .ok_or_else(|| {
                HwpEngineError::EditError(format!("section {section_idx} out of range"))
            })?;
        let items: Vec<Value> = sec
            .paragraphs
            .iter()
            .enumerate()
            .skip(start)
            .take(count)
            .map(|(idx, p)| {
                let text = p.plain_text();
                json!({
                    "section": section_idx,
                    "index": idx,
                    "text": text,
                    "charCount": text.chars().count(),
                    "paraShapeId": p.para_shape_id,
                    "styleId": p.style_id,
                })
            })
            .collect();
        serde_json::to_string(&json!({
            "section": section_idx,
            "start": start,
            "count": items.len(),
            "total": sec.paragraphs.len(),
            "paragraphs": items,
        }))
        .map_err(|err| HwpEngineError::EditError(format!("JSON error: {err}")))
    }

    pub fn info_json(&self) -> Result<String> {
        let doc = self.core.document();
        let page_count = self.page_count();
        let pages: Vec<Value> = self.with_layout(|l| {
            l.pages
                .iter()
                .map(|p| {
                    json!({
                        "pageIndex": p.page_index,
                        "widthPx": p.width_px,
                        "heightPx": p.height_px,
                        "widthMm": p.width_px * 25.4 / 96.0,
                        "heightMm": p.height_px * 25.4 / 96.0,
                    })
                })
                .collect()
        });
        let para_total: usize = doc.sections.iter().map(|s| s.paragraphs.len()).sum();
        let fonts_used: Vec<&str> = doc
            .doc_info
            .fonts
            .iter()
            .map(|f| f.name.as_str())
            .filter(|n| !n.is_empty())
            .collect();
        let info = json!({
            "format": self.source_format,
            "version": format!("{}.{}.{}.{}", doc.version.major, doc.version.minor, doc.version.build, doc.version.revision),
            "sectionCount": doc.sections.len(),
            "paragraphCount": para_total,
            "pageCount": page_count,
            "pages": pages,
            "fontsUsed": fonts_used,
            "fonts": fonts_used,
            "title": doc.summary.title,
            "author": doc.summary.author,
            "subject": doc.summary.subject,
            "keywords": doc.summary.keywords,
            "isDistribution": self.is_distribution(),
            "isPasswordProtected": self.password_protected,
            "revision": self.revision(),
        });
        serde_json::to_string(&info)
            .map_err(|err| HwpEngineError::EditError(format!("JSON error: {err}")))
    }

    pub fn read_document_outline(&self, max_items: usize, _max_bytes: usize) -> Result<String> {
        let doc = self.core.document();
        let mut items = Vec::new();
        for (sec_idx, sec) in doc.sections.iter().enumerate() {
            for (para_idx, p) in sec.paragraphs.iter().enumerate() {
                if items.len() >= max_items {
                    break;
                }
                let ps = doc.doc_info.para_shapes.get(usize::from(p.para_shape_id));
                let is_heading = ps
                    .is_some_and(|s| matches!(s.heading_kind, super::model::HeadingKind::Outline));
                let text = p.plain_text();
                if is_heading && !text.trim().is_empty() {
                    items.push(json!({
                        "sectionIndex": sec_idx,
                        "paraIndex": para_idx,
                        "section": sec_idx,
                        "paragraph": para_idx,
                        "level": ps.map(|s| s.heading_level + 1).unwrap_or(1),
                        "text": text,
                    }));
                }
            }
        }
        serde_json::to_string(&items)
            .map_err(|err| HwpEngineError::EditError(format!("JSON error: {err}")))
    }

    pub fn search_json(&self, query: &str) -> Result<String> {
        let mut hits = Vec::new();
        if !query.is_empty() {
            let q_lower = query.to_ascii_lowercase();
            for (sec_idx, sec) in self.core.document().sections.iter().enumerate() {
                for (para_idx, p) in sec.paragraphs.iter().enumerate() {
                    let text = p.plain_text();
                    let lower = text.to_ascii_lowercase();
                    let mut search_from = 0usize;
                    while let Some(pos) = lower[search_from..].find(&q_lower) {
                        let byte_start = search_from + pos;
                        let char_start = text[..byte_start].chars().count();
                        let char_len = query.chars().count();
                        hits.push(json!({
                            "section": sec_idx,
                            "paragraph": para_idx,
                            "charOffset": char_start,
                            "charLen": char_len,
                            "text": query,
                        }));
                        search_from = byte_start + q_lower.len().max(1);
                    }
                }
            }
        }
        serde_json::to_string(&hits)
            .map_err(|err| HwpEngineError::EditError(format!("JSON error: {err}")))
    }

    pub fn get_style_list_json(&self) -> Result<String> {
        let list: Vec<Value> = self
            .core
            .document()
            .doc_info
            .styles
            .iter()
            .map(|s| {
                json!({
                    "id": s.id,
                    "name": s.name,
                    "englishName": s.english_name,
                    "paraShapeId": s.para_shape_id,
                    "charShapeId": s.char_shape_id,
                })
            })
            .collect();
        serde_json::to_string(&list)
            .map_err(|err| HwpEngineError::EditError(format!("JSON error: {err}")))
    }

    pub fn get_para_properties_json(
        &self,
        section_index: usize,
        para_index: usize,
    ) -> Result<String> {
        let doc = self.core.document();
        let p = doc
            .sections
            .get(section_index)
            .and_then(|s| s.paragraphs.get(para_index))
            .ok_or_else(|| {
                HwpEngineError::EditError(format!(
                    "paragraph ({section_index}, {para_index}) out of range"
                ))
            })?;
        let ps = doc
            .doc_info
            .para_shapes
            .get(usize::from(p.para_shape_id))
            .cloned()
            .unwrap_or_default();
        let align_str = match ps.alignment {
            Alignment::Justify => "justify",
            Alignment::Left => "left",
            Alignment::Right => "right",
            Alignment::Center => "center",
            Alignment::Distribute => "distribute",
            Alignment::DistributeSpace => "distributeSpace",
        };
        let ls_type = match ps.line_spacing_kind {
            LineSpacingKind::Percent => "percent",
            LineSpacingKind::Fixed => "fixed",
            LineSpacingKind::BetweenLines => "betweenLines",
            LineSpacingKind::AtLeast => "atLeast",
        };
        let heading_kind_str = match ps.heading_kind {
            super::model::HeadingKind::None => "none",
            super::model::HeadingKind::Outline => "outline",
            super::model::HeadingKind::Number => "number",
            super::model::HeadingKind::Bullet => "bullet",
        };
        let heading_level_1based = if matches!(ps.heading_kind, super::model::HeadingKind::None) {
            0
        } else {
            ps.heading_level.saturating_add(1)
        };
        let val = json!({
            "paraShapeId": p.para_shape_id,
            "styleId": p.style_id,
            "alignment": align_str,
            "marginLeft": ps.margin_left.0,
            "marginRight": ps.margin_right.0,
            "indent": ps.indent.0,
            "spaceBefore": ps.space_before.0,
            "spaceAfter": ps.space_after.0,
            "marginLeftHu": ps.margin_left.0,
            "marginRightHu": ps.margin_right.0,
            "indentHu": ps.indent.0,
            "spaceBeforeHu": ps.space_before.0,
            "spaceAfterHu": ps.space_after.0,
            "lineSpacingType": ls_type,
            "lineSpacing": ps.line_spacing_value,
            "lineSpacingValue": ps.line_spacing_value,
            "headingKind": heading_kind_str,
            "headingId": ps.heading_id,
            "headingLevel": heading_level_1based,
            "keepWithNext": ps.keep_with_next,
            "keepLinesTogether": ps.keep_lines_together,
            "pageBreakBefore": ps.page_break_before,
        });
        serde_json::to_string(&val)
            .map_err(|err| HwpEngineError::EditError(format!("JSON error: {err}")))
    }

    pub fn get_column_def_at(&self, section_idx: usize, para_idx: usize) -> Result<String> {
        let sec = self
            .core
            .document()
            .sections
            .get(section_idx)
            .ok_or_else(|| {
                HwpEngineError::EditError(format!("section {section_idx} out of range"))
            })?;
        if para_idx >= sec.paragraphs.len() {
            return Err(HwpEngineError::EditError(format!(
                "paragraph {para_idx} out of range"
            )));
        }
        let (def_para, cd, col_type) = sec
            .column_def_breaks
            .range(..=para_idx)
            .next_back()
            .map(|(&p, (c, t))| (p, c.clone(), *t))
            .unwrap_or_else(|| (0, sec.column_def.clone(), 0));
        serde_json::to_string(&json!({
            "defPara": def_para,
            "columnCount": cd.count,
            "columnType": col_type,
            "sameWidth": cd.same_width,
            "spacing": cd.gap.0,
            "spacingHu": cd.gap.0,
            "separatorLine": cd.separator_line,
        }))
        .map_err(|err| HwpEngineError::EditError(format!("JSON error: {err}")))
    }

    pub fn get_page_number_position_json(&self, section_index: usize) -> Result<String> {
        let sec = self.core.document().sections.get(section_index);
        let fallback_start = sec.map(|s| s.page_start_number.max(1)).unwrap_or(1);
        let cfg = sec
            .and_then(|s| s.page_number.clone())
            .unwrap_or(PageNumberConfig {
                position: 0,
                format: 0,
                start_number: fallback_start,
                dash: false,
                side_char: None,
            });
        let pos_name = page_number_position_name(cfg.position);
        let fmt_name = number_format_name(cfg.format);
        let start_num = cfg.start_number.max(1);
        serde_json::to_string(&json!({
            "ok": true,
            "sectionIndex": section_index,
            "exists": cfg.position != 0,
            "position": pos_name,
            "position_code": cfg.position,
            "format": fmt_name,
            "format_code": cfg.format,
            "startNumber": start_num,
            "start_number": start_num,
            "dash": cfg.dash,
            "sideChar": cfg.side_char,
        }))
        .map_err(|err| HwpEngineError::EditError(format!("JSON error: {err}")))
    }

    pub fn get_header_footer_json(&self, section_index: usize) -> Result<String> {
        let sec = self
            .core
            .document()
            .sections
            .get(section_index)
            .ok_or_else(|| {
                HwpEngineError::EditError(format!("section {section_index} out of range"))
            })?;
        let map_hf = |hf: &HeaderFooter| {
            let text: String = hf
                .paragraphs
                .iter()
                .map(Paragraph::plain_text)
                .collect::<Vec<_>>()
                .join("\n");
            json!({
                "isFooter": hf.is_footer,
                "target": match hf.target {
                    ApplyPageTarget::Both => "both",
                    ApplyPageTarget::Even => "even",
                    ApplyPageTarget::Odd => "odd",
                },
                "text": text,
            })
        };
        serde_json::to_string(&json!({
            "headers": sec.headers.iter().map(map_hf).collect::<Vec<_>>(),
            "footers": sec.footers.iter().map(map_hf).collect::<Vec<_>>(),
        }))
        .map_err(|err| HwpEngineError::EditError(format!("JSON error: {err}")))
    }

    pub fn get_paragraph_controls_json(
        &self,
        section_index: usize,
        para_index: usize,
    ) -> Result<String> {
        let p = self
            .core
            .document()
            .sections
            .get(section_index)
            .and_then(|s| s.paragraphs.get(para_index))
            .ok_or_else(|| {
                HwpEngineError::InvalidIndex(format!(
                    "paragraph ({section_index}, {para_index}) out of range"
                ))
            })?;
        let mut out = Vec::new();
        let mut ctrl_idx = 0usize;
        let mut char_offset = 0usize;
        for run in &p.runs {
            if !run.text.is_empty() {
                char_offset += run.text.chars().count();
            }
            if let Some(ctrl) = &run.control {
                let kind = match ctrl {
                    InlineControl::Table(_) => "table",
                    InlineControl::Equation(_) => "equation",
                    InlineControl::Picture(_) => "picture",
                    InlineControl::Shape(_) => "shape",
                    InlineControl::TextBox(_) => "textbox",
                    InlineControl::Field(_) => "field",
                    InlineControl::Footnote(fn_obj) => {
                        if fn_obj.is_endnote {
                            "endnote"
                        } else {
                            "footnote"
                        }
                    }
                    InlineControl::Chart(_) => "chart",
                    InlineControl::Emf(_) => "emf",
                    InlineControl::Tab => "tab",
                    InlineControl::LineBreak => "line_break",
                    InlineControl::PageBreak => "page_break",
                    InlineControl::ColumnBreak => "column_break",
                };
                let mut entry = json!({
                    "controlIndex": ctrl_idx,
                    "kind": kind,
                    "type": kind,
                    "char_offset": char_offset,
                });
                if let InlineControl::Field(fld) = ctrl {
                    let fk = match &fld.kind {
                        super::model::FieldKind::ClickHere => "click_here",
                        super::model::FieldKind::Hyperlink => "hyperlink",
                        super::model::FieldKind::Bookmark => "bookmark",
                        super::model::FieldKind::Formula => "formula",
                        super::model::FieldKind::Date => "date",
                        super::model::FieldKind::PageNum => "page_num",
                        super::model::FieldKind::Unknown(s) => s.as_str(),
                    };
                    if let Some(obj) = entry.as_object_mut() {
                        obj.insert("field_kind".to_string(), json!(fk));
                        obj.insert("name".to_string(), json!(fld.name));
                        obj.insert("command".to_string(), json!(fld.command));
                        obj.insert("instruction".to_string(), json!(fld.instruction));
                        obj.insert("text".to_string(), json!(fld.text));
                    }
                    char_offset += fld.text.chars().count();
                } else {
                    if let InlineControl::Equation(eq) = ctrl {
                        if let Some(obj) = entry.as_object_mut() {
                            obj.insert("script".to_string(), json!(eq.script));
                            obj.insert("fontSize".to_string(), json!(eq.base_size.0));
                            obj.insert("color".to_string(), json!(eq.color.to_hwp_bgr()));
                            obj.insert("treatAsChar".to_string(), json!(eq.treat_as_char));
                            obj.insert("width".to_string(), json!(eq.width.0));
                            obj.insert("height".to_string(), json!(eq.height.0));
                        }
                    }
                    char_offset += 1;
                }
                out.push(entry);
                ctrl_idx += 1;
            }
        }
        serde_json::to_string(&out)
            .map_err(|err| HwpEngineError::EditError(format!("JSON error: {err}")))
    }

    pub fn field_list_json(&self) -> Result<String> {
        let mut codes: Vec<&str> = Vec::new();
        for sec in &self.core.document().sections {
            for p in &sec.paragraphs {
                for run in &p.runs {
                    if let Some(InlineControl::Field(f)) = &run.control {
                        let code = match &f.kind {
                            FieldKind::ClickHere => "%clk",
                            FieldKind::Hyperlink => "%hlk",
                            FieldKind::Bookmark => "%bmk",
                            FieldKind::Formula => "%fmu",
                            FieldKind::Date => "%dte",
                            FieldKind::PageNum => "%pgn",
                            FieldKind::Unknown(s) if s.eq_ignore_ascii_case("FILENAME") => "%pat",
                            FieldKind::Unknown(s) if s.eq_ignore_ascii_case("MEMO") => "%%me",
                            FieldKind::Unknown(_) => "%unk",
                        };
                        codes.push(code);
                    }
                }
            }
        }
        serde_json::to_string(&codes)
            .map_err(|err| HwpEngineError::EditError(format!("JSON error: {err}")))
    }

    pub fn get_field_text(&self, name: &str) -> Option<String> {
        for sec in &self.core.document().sections {
            for p in &sec.paragraphs {
                for run in &p.runs {
                    if let Some(InlineControl::Field(f)) = &run.control {
                        if f.name == name {
                            return Some(f.text.clone());
                        }
                    }
                }
            }
        }
        None
    }

    fn find_table(&self, sec: usize, para: usize, table_index: usize) -> Result<&Table> {
        let p = self
            .core
            .document()
            .sections
            .get(sec)
            .and_then(|s| s.paragraphs.get(para))
            .ok_or_else(|| {
                HwpEngineError::EditError(format!("paragraph ({sec}, {para}) out of range"))
            })?;
        let mut seen = 0usize;
        for run in &p.runs {
            if let Some(InlineControl::Table(tbl)) = &run.control {
                if seen == table_index {
                    return Ok(tbl);
                }
                seen += 1;
            }
        }
        Err(HwpEngineError::EditError(format!(
            "table {table_index} not found"
        )))
    }

    pub fn get_table_cell_json(
        &self,
        section_index: usize,
        para_index: usize,
        table_index: usize,
        row: usize,
        col: usize,
    ) -> Result<String> {
        let tbl = self.find_table(section_index, para_index, table_index)?;
        let cell = tbl
            .cell(row, col)
            .ok_or_else(|| HwpEngineError::EditError(format!("cell ({row},{col}) not found")))?;
        let paragraphs: Vec<String> = cell.paragraphs.iter().map(Paragraph::plain_text).collect();
        let text = paragraphs.join("\n");
        serde_json::to_string(&json!({
            "row": cell.row,
            "col": cell.col,
            "rowSpan": cell.row_span,
            "colSpan": cell.col_span,
            "widthHu": cell.width.0,
            "heightHu": cell.height.0,
            "isHeader": cell.is_header,
            "text": text,
            "paragraphs": paragraphs,
            "paragraphCount": cell.paragraphs.len(),
        }))
        .map_err(|err| HwpEngineError::EditError(format!("JSON error: {err}")))
    }

    pub fn get_table_dimensions_json(
        &self,
        section_index: usize,
        para_index: usize,
        table_index: usize,
    ) -> Result<String> {
        let tbl = self.find_table(section_index, para_index, table_index)?;
        serde_json::to_string(&json!({
            "rows": tbl.row_count,
            "cols": tbl.col_count,
            "widthHu": tbl.width.0,
            "heightHu": tbl.height.0,
        }))
        .map_err(|err| HwpEngineError::EditError(format!("JSON error: {err}")))
    }

    pub fn get_table_cell_bboxes_json(
        &self,
        section_index: usize,
        para_index: usize,
        table_index: usize,
    ) -> Result<String> {
        let bboxes = self.with_layout(|l| {
            l.table_bboxes
                .get(&(section_index, para_index, table_index))
                .cloned()
                .unwrap_or_default()
        });
        let arr: Vec<Value> = bboxes
            .into_iter()
            .map(|b| {
                json!({
                    "page_index": b.page_index,
                    "row": b.row,
                    "col": b.col,
                    "x_mm": b.x_mm,
                    "y_mm": b.y_mm,
                    "width_mm": b.width_mm,
                    "height_mm": b.height_mm,
                })
            })
            .collect();
        serde_json::to_string(&arr)
            .map_err(|err| HwpEngineError::EditError(format!("JSON error: {err}")))
    }

    pub fn get_table_cell_para_text(
        &self,
        section_index: usize,
        para_index: usize,
        table_index: usize,
        row: usize,
        col: usize,
        cell_para: usize,
    ) -> Result<String> {
        let tbl = self.find_table(section_index, para_index, table_index)?;
        let cell = tbl
            .cell(row, col)
            .ok_or_else(|| HwpEngineError::EditError(format!("cell ({row},{col}) not found")))?;
        let p = cell.paragraphs.get(cell_para).ok_or_else(|| {
            HwpEngineError::EditError(format!("cell paragraph {cell_para} not found"))
        })?;
        Ok(p.plain_text())
    }

    pub fn validate_json(&self, _profile_name: &str) -> Result<String> {
        serde_json::to_string(&json!({
            "valid": true,
            "findings": [],
        }))
        .map_err(|err| HwpEngineError::EditError(format!("JSON error: {err}")))
    }

    pub fn scan_threats_json(&self) -> Result<String> {
        let mut pii_matches = Vec::new();
        for (sec_idx, sec) in self.core.document().sections.iter().enumerate() {
            for (para_idx, p) in sec.paragraphs.iter().enumerate() {
                let text = p.plain_text();
                for (kind, value) in scan_pii_in_text(&text) {
                    pii_matches.push(json!({
                        "section": sec_idx,
                        "paragraph": para_idx,
                        "kind": kind,
                        "value": value,
                    }));
                }
            }
        }
        serde_json::to_string(&json!({
            "safe": pii_matches.is_empty(),
            "threats": [],
            "piiMatches": pii_matches,
        }))
        .map_err(|err| HwpEngineError::EditError(format!("JSON error: {err}")))
    }

    pub fn undo_stack_summary_json(&self) -> Result<String> {
        let undo_labels: Vec<&str> = self
            .core
            .undo_stack
            .iter()
            .map(|f| f.label.as_str())
            .collect();
        let redo_labels: Vec<&str> = self
            .core
            .redo_stack
            .iter()
            .map(|f| f.label.as_str())
            .collect();
        serde_json::to_string(&json!({
            "canUndo": self.can_undo(),
            "canRedo": self.can_redo(),
            "undoCount": undo_labels.len(),
            "redoCount": redo_labels.len(),
            "undoLabels": undo_labels,
            "redoLabels": redo_labels,
        }))
        .map_err(|err| HwpEngineError::EditError(format!("JSON error: {err}")))
    }

    pub fn caret_geometry_json(
        &self,
        section: usize,
        para: usize,
        offset: usize,
    ) -> Option<String> {
        self.with_layout(|l| {
            let spot = l
                .carets
                .get(&(section, para, offset))
                .or_else(|| l.carets.get(&(section, para, 0)))
                .or_else(|| l.para_anchors.get(&(section, para)))?;
            serde_json::to_string(&json!({
                "pageIdx": spot.page_idx,
                "x": spot.x,
                "y": spot.y,
                "height": spot.height,
            }))
            .ok()
        })
    }

    pub fn get_caret_rect_json(
        &self,
        section_idx: usize,
        para_idx: usize,
        char_offset: usize,
    ) -> Result<String> {
        self.caret_geometry_json(section_idx, para_idx, char_offset)
            .ok_or_else(|| {
                HwpEngineError::EditError(format!(
                    "caret position ({section_idx}, {para_idx}, {char_offset}) unavailable"
                ))
            })
    }

    pub fn hit_test_point_json(&self, page: usize, x: f64, y: f64) -> Option<String> {
        self.with_layout(|l| {
            let mut best: Option<((usize, usize, usize), f64)> = None;
            for (&key, spot) in &l.carets {
                if spot.page_idx != page {
                    continue;
                }
                let dy = (spot.y + spot.height * 0.5 - y).abs();
                let dx = (spot.x - x).abs();
                let dist = dy * 4.0 + dx;
                if best.is_none_or(|(_, bd)| dist < bd) {
                    best = Some((key, dist));
                }
            }
            let ((section, paragraph, char_offset), _) = best?;
            serde_json::to_string(&json!({
                "section": section,
                "paragraph": paragraph,
                "charOffset": char_offset,
                "page": page,
            }))
            .ok()
        })
    }

    pub fn selection_rects_json(
        &self,
        s1: usize,
        p1: usize,
        o1: usize,
        s2: usize,
        p2: usize,
        o2: usize,
    ) -> Result<String> {
        let rects = self.with_layout(|l| {
            let start = l
                .carets
                .get(&(s1, p1, o1))
                .or_else(|| l.para_anchors.get(&(s1, p1)));
            let end = l
                .carets
                .get(&(s2, p2, o2))
                .or_else(|| l.para_anchors.get(&(s2, p2)));
            match (start, end) {
                (Some(a), Some(b)) if a.page_idx == b.page_idx => {
                    let x0 = a.x.min(b.x);
                    let w = (a.x - b.x).abs().max(2.0);
                    vec![json!({
                        "pageIdx": a.page_idx,
                        "x": x0,
                        "y": a.y.min(b.y),
                        "width": w,
                        "height": a.height.max(b.height),
                    })]
                }
                (Some(a), _) => vec![json!({
                    "pageIdx": a.page_idx,
                    "x": a.x,
                    "y": a.y,
                    "width": 2.0,
                    "height": a.height,
                })],
                _ => Vec::new(),
            }
        });
        serde_json::to_string(&rects)
            .map_err(|err| HwpEngineError::EditError(format!("JSON error: {err}")))
    }

    pub fn get_page_layer_tree_json(&self, page_index: usize) -> Result<String> {
        let rev = self.revision();
        let val = self.with_layout(|l| {
            l.pages
                .get(page_index)
                .map(|p| p.to_v1_tree_value(rev))
                .ok_or_else(|| {
                    HwpEngineError::EditError(format!(
                        "page index {page_index} out of range (pages: {})",
                        l.pages.len()
                    ))
                })
        })?;
        serde_json::to_string(&val)
            .map_err(|err| HwpEngineError::EditError(format!("JSON error: {err}")))
    }

    pub fn render_page_svg(&self, page_index: usize, debug_overlay: bool) -> Result<String> {
        let paint = layout_document_to_paint_document(self.core.document(), RenderProfile::Screen);
        let page = paint.pages.get(page_index).cloned().ok_or_else(|| {
            HwpEngineError::EditError(format!("page index {page_index} out of range"))
        })?;
        let mut single = PaintDocument::new(paint.revision, paint.profile);
        single.pages.push(page);
        let opts = SvgRenderOptions {
            include_debug: debug_overlay,
            ..SvgRenderOptions::default()
        };
        let mut svgs = render_paint_document_to_svg_with_options(&single, &opts);
        svgs.pop()
            .ok_or_else(|| HwpEngineError::RenderError("SVG render failed".to_string()))
    }

    pub fn render_page_svg_with_profile(&self, page_index: usize, profile: &str) -> Result<String> {
        let prof = if profile.eq_ignore_ascii_case("print") {
            RenderProfile::Print
        } else {
            RenderProfile::Screen
        };
        let paint = layout_document_to_paint_document(self.core.document(), prof);
        let page = paint.pages.get(page_index).cloned().ok_or_else(|| {
            HwpEngineError::EditError(format!("page index {page_index} out of range"))
        })?;
        let mut single = PaintDocument::new(paint.revision, paint.profile);
        single.pages.push(page);
        let mut svgs = render_paint_document_to_svg(&single);
        svgs.pop()
            .ok_or_else(|| HwpEngineError::RenderError("SVG render failed".to_string()))
    }

    pub fn get_print_pages_json(&self) -> Result<String> {
        let paint = layout_document_to_paint_document(self.core.document(), RenderProfile::Screen);
        let svgs = render_paint_document_to_svg(&paint);
        let pages: Vec<Value> = paint
            .pages
            .iter()
            .zip(svgs)
            .map(|(p, svg)| {
                json!({
                    "pageIndex": p.page_index,
                    "widthPx": p.width_px,
                    "heightPx": p.height_px,
                    "svg": svg,
                })
            })
            .collect();
        serde_json::to_string(&pages)
            .map_err(|err| HwpEngineError::EditError(format!("JSON error: {err}")))
    }

    pub fn get_print_pages_range_json(&self, from_page: usize, count: usize) -> Result<String> {
        let paint = layout_document_to_paint_document(self.core.document(), RenderProfile::Print);
        let total = paint.pages.len();
        if count == 0 || from_page >= total {
            return Err(HwpEngineError::EditError(format!(
                "invalid print range {from_page}..+{} (total {total})",
                count
            )));
        }
        let end = from_page.saturating_add(count).min(total);
        let svgs = render_paint_document_to_svg(&paint);
        let pages: Vec<Value> = (from_page..end)
            .filter_map(|i| {
                let p = paint.pages.get(i)?;
                let svg = svgs.get(i)?;
                Some(json!({
                    "index": i,
                    "svg": svg,
                    "widthMm": ((p.width_px * 25.4 / 96.0) * 10.0).round() / 10.0,
                    "heightMm": ((p.height_px * 25.4 / 96.0) * 10.0).round() / 10.0,
                }))
            })
            .collect();
        serde_json::to_string(&json!({ "pageCount": total, "pages": pages }))
            .map_err(|err| HwpEngineError::EditError(format!("JSON error: {err}")))
    }

    // ── Interactive mutation helpers ──

    pub fn apply_style(
        &mut self,
        section_index: usize,
        para_index: usize,
        style_id: u16,
    ) -> Result<String> {
        self.core.execute(EditCommand::ApplyStyle {
            section: section_index,
            paragraph: para_index,
            style_id,
        })?;
        Ok(json!({ "ok": true }).to_string())
    }

    pub fn split_section(&mut self, section_index: usize, para_index: usize) -> Result<String> {
        self.core.execute(EditCommand::SplitSection {
            section: section_index,
            paragraph: para_index,
        })?;
        Ok(json!({
            "ok": true,
            "newSectionIndex": section_index + 1,
            "sectionCount": self.section_count(),
        })
        .to_string())
    }

    pub fn insert_column_def_break(
        &mut self,
        section_idx: usize,
        para_idx: usize,
        char_offset: usize,
    ) -> Result<String> {
        let (para_len, para_count, active_cd) = {
            let doc = self.core.document();
            let sec = doc.sections.get(section_idx).ok_or_else(|| {
                HwpEngineError::EditError(format!("section {section_idx} out of range"))
            })?;
            let p = sec.paragraphs.get(para_idx).ok_or_else(|| {
                HwpEngineError::EditError(format!("paragraph {para_idx} out of range"))
            })?;
            let active = sec
                .column_def_breaks
                .range(..=para_idx)
                .next_back()
                .map(|(_, v)| v.clone())
                .unwrap_or_else(|| (sec.column_def.clone(), 0));
            (p.plain_text().chars().count(), sec.paragraphs.len(), active)
        };
        let before = self.core.document().clone();
        let marker = if char_offset == 0 {
            para_idx
        } else if char_offset < para_len {
            super::commands::execute_edit_command(
                self.core.document_mut(),
                EditCommand::SplitParagraph {
                    section: section_idx,
                    paragraph: para_idx,
                    char_offset,
                },
            )?;
            let sec = &mut self.core.document_mut().sections[section_idx];
            let shifted: std::collections::BTreeMap<usize, (super::model::ColumnDef, u8)> = sec
                .column_def_breaks
                .iter()
                .map(|(&k, v)| (if k > para_idx { k + 1 } else { k }, v.clone()))
                .collect();
            sec.column_def_breaks = shifted;
            para_idx + 1
        } else if para_idx + 1 < para_count {
            para_idx + 1
        } else {
            let sec = &mut self.core.document_mut().sections[section_idx];
            sec.paragraphs.insert(para_idx + 1, Paragraph::default());
            para_idx + 1
        };
        let sec = &mut self.core.document_mut().sections[section_idx];
        sec.column_def_breaks.insert(marker, active_cd);
        self.core.push_undo("insertColumnDefBreak", before);
        self.core.bump_revision();
        Ok(json!({ "ok": true, "para": marker, "charOffset": 0 }).to_string())
    }

    pub fn set_column_def_at(
        &mut self,
        section_idx: usize,
        para_idx: usize,
        column_count: u16,
        column_type: u8,
        same_width: bool,
        spacing_hu: i32,
    ) -> Result<String> {
        if !(1..=8).contains(&column_count) {
            return Err(HwpEngineError::EditError(format!(
                "columnCount {column_count} out of range (1..=8)"
            )));
        }
        if column_type > 2 {
            return Err(HwpEngineError::EditError(format!(
                "columnType {column_type} out of range (0..=2)"
            )));
        }
        if spacing_hu < 0 {
            return Err(HwpEngineError::EditError(format!(
                "spacing {spacing_hu} must be non-negative"
            )));
        }
        let def_para = {
            let doc = self.core.document();
            let sec = doc.sections.get(section_idx).ok_or_else(|| {
                HwpEngineError::EditError(format!("section {section_idx} out of range"))
            })?;
            if para_idx >= sec.paragraphs.len() {
                return Err(HwpEngineError::EditError(format!(
                    "paragraph {para_idx} out of range"
                )));
            }
            sec.column_def_breaks
                .range(..=para_idx)
                .next_back()
                .map(|(&p, _)| p)
                .unwrap_or(0)
        };
        let before = self.core.document().clone();
        let sec = &mut self.core.document_mut().sections[section_idx];
        let new_cd = super::model::ColumnDef {
            count: column_count,
            gap: HwpUnit(spacing_hu),
            same_width,
            separator_line: sec.column_def.separator_line,
        };
        if def_para == 0 {
            sec.column_def = new_cd.clone();
        }
        sec.column_def_breaks
            .insert(def_para, (new_cd, column_type));
        self.core.push_undo("setColumnDefAt", before);
        self.core.bump_revision();
        Ok(json!({ "ok": true, "defPara": def_para }).to_string())
    }

    fn apply_page_number_config(
        &mut self,
        section_index: usize,
        position: u8,
        format: u8,
        start_number: u32,
        dash: bool,
        side_char: Option<String>,
    ) -> Result<String> {
        if section_index >= self.section_count() {
            return Err(HwpEngineError::EditError(format!(
                "section {section_index} out of range"
            )));
        }
        let norm_start = start_number.max(1);
        let before = self.core.document().clone();
        let doc = self.core.document_mut();
        let sec = &mut doc.sections[section_index];
        sec.page_start_number = norm_start;
        sec.page_number = Some(PageNumberConfig {
            position,
            format,
            start_number: norm_start,
            dash,
            side_char: side_char.clone(),
        });
        self.core.push_undo("setPageNumberPosition", before);
        let pos_name = page_number_position_name(position);
        let fmt_name = number_format_name(format);
        Ok(json!({
            "ok": true,
            "sectionIndex": section_index,
            "exists": position != 0,
            "position": pos_name,
            "position_code": position,
            "format": fmt_name,
            "format_code": format,
            "startNumber": norm_start,
            "start_number": norm_start,
            "dash": dash,
            "sideChar": side_char,
        })
        .to_string())
    }

    pub fn set_page_number_position(
        &mut self,
        section_index: usize,
        position: &str,
        format: &str,
        start_number: u32,
    ) -> Result<String> {
        let pos_code = parse_page_number_position_code(position).ok_or_else(|| {
            HwpEngineError::EditError(format!("invalid page number position: {position}"))
        })?;
        let fmt_code = parse_number_format_code(format).ok_or_else(|| {
            HwpEngineError::EditError(format!("invalid page number format: {format}"))
        })?;
        self.apply_page_number_config(section_index, pos_code, fmt_code, start_number, false, None)
    }

    pub fn set_page_number_position_json(
        &mut self,
        section_index: usize,
        spec_json: &str,
    ) -> Result<String> {
        let val: Value = serde_json::from_str(spec_json)
            .map_err(|err| HwpEngineError::EditError(format!("JSON error: {err}")))?;
        let pos_code = match val.get("position").or_else(|| val.get("position_code")) {
            Some(Value::Number(n)) => n
                .as_u64()
                .and_then(|v| u8::try_from(v).ok())
                .filter(|&v| v <= 10)
                .ok_or_else(|| {
                    HwpEngineError::EditError(format!("invalid page number position: {n}"))
                })?,
            Some(Value::String(s)) => parse_page_number_position_code(s).ok_or_else(|| {
                HwpEngineError::EditError(format!("invalid page number position: {s}"))
            })?,
            None => 5,
            Some(other) => {
                return Err(HwpEngineError::EditError(format!(
                    "invalid page number position: {other}"
                )));
            }
        };
        let fmt_code = match val.get("format").or_else(|| val.get("format_code")) {
            Some(Value::Number(n)) => n
                .as_u64()
                .and_then(|v| u8::try_from(v).ok())
                .filter(|&v| v <= 16)
                .ok_or_else(|| {
                    HwpEngineError::EditError(format!("invalid page number format: {n}"))
                })?,
            Some(Value::String(s)) => parse_number_format_code(s)
                .filter(|&v| v <= 16)
                .ok_or_else(|| {
                    HwpEngineError::EditError(format!("invalid page number format: {s}"))
                })?,
            None => 0,
            Some(other) => {
                return Err(HwpEngineError::EditError(format!(
                    "invalid page number format: {other}"
                )));
            }
        };
        let default_start = self
            .core
            .document()
            .sections
            .get(section_index)
            .map(|s| s.page_start_number.max(1))
            .unwrap_or(1);
        let start = val
            .get("startNumber")
            .or_else(|| val.get("start_number"))
            .and_then(Value::as_u64)
            .map(|v| (v as u32).max(1))
            .unwrap_or(default_start);
        let side_char = val
            .get("sideChar")
            .or_else(|| val.get("side_char"))
            .and_then(Value::as_str)
            .map(str::to_string);
        let dash = val
            .get("dash")
            .and_then(Value::as_bool)
            .unwrap_or_else(|| side_char.as_deref().is_some_and(|s| !s.is_empty()));
        self.apply_page_number_config(section_index, pos_code, fmt_code, start, dash, side_char)
    }

    pub fn set_section_def_json(
        &mut self,
        section_index: usize,
        spec_json: &str,
    ) -> Result<String> {
        let val: Value = serde_json::from_str(spec_json)
            .map_err(|err| HwpEngineError::EditError(format!("JSON error: {err}")))?;
        if section_index >= self.section_count() {
            return Err(HwpEngineError::EditError(
                "section out of range".to_string(),
            ));
        }
        let before = self.core.document().clone();
        let doc = self.core.document_mut();
        let sec = &mut doc.sections[section_index];
        if let Some(w) = val.get("widthMm").and_then(Value::as_f64) {
            sec.page_def.width = HwpUnit::from_mm(w);
        }
        if let Some(h) = val.get("heightMm").and_then(Value::as_f64) {
            sec.page_def.height = HwpUnit::from_mm(h);
        }
        if let Some(l) = val.get("landscape").and_then(Value::as_bool) {
            sec.page_def.landscape = l;
        }
        if let Some(page_num) = val
            .get("pageNum")
            .or_else(|| val.get("page_num"))
            .or_else(|| val.get("startNumber"))
            .or_else(|| val.get("start_number"))
            .and_then(Value::as_u64)
        {
            let norm = (page_num as u32).max(1);
            sec.page_start_number = norm;
            if let Some(pn) = &mut sec.page_number {
                pn.start_number = norm;
            }
        }
        if let Some(outline_id) = val
            .get("outlineNumberingId")
            .or_else(|| val.get("outline_numbering_id"))
            .and_then(Value::as_u64)
        {
            if let Ok(id) = u16::try_from(outline_id) {
                sec.outline_numbering_id = id.max(1);
            }
        }
        self.core.push_undo("setSectionDef", before);
        Ok(json!({ "ok": true }).to_string())
    }

    pub fn set_outline_numbering_style(
        &mut self,
        numbering_id: u16,
        start: u16,
        formats_json: &str,
    ) -> Result<String> {
        let raw_items: Vec<Value> = serde_json::from_str(formats_json)
            .map_err(|err| HwpEngineError::EditError(format!("JSON error: {err}")))?;
        let mut formats = Vec::with_capacity(raw_items.len());
        let mut number_formats = Vec::with_capacity(raw_items.len());
        for item in raw_items {
            if let Some(s) = item.as_str() {
                formats.push(s.to_string());
                number_formats.push(0);
            } else if let Some(s) = item.get("format").and_then(Value::as_str) {
                formats.push(s.to_string());
                let nf_val = item
                    .get("num_format")
                    .or_else(|| item.get("numFormat"))
                    .or_else(|| item.get("numberFormat"));
                let nf = match nf_val {
                    Some(Value::Number(n)) => n
                        .as_u64()
                        .and_then(|v| u8::try_from(v).ok())
                        .filter(|&v| v <= 18)
                        .unwrap_or(0),
                    Some(Value::String(nf_str)) => parse_number_format_code(nf_str).unwrap_or(0),
                    _ => 0,
                };
                number_formats.push(nf);
            } else {
                return Err(HwpEngineError::EditError(
                    "invalid outline numbering format entry".to_string(),
                ));
            }
        }
        let target_id = if numbering_id == 0 { 1 } else { numbering_id };
        let before = self.core.document().clone();
        let doc = self.core.document_mut();
        if let Some(existing) = doc
            .doc_info
            .numberings
            .iter_mut()
            .find(|n| n.id == target_id)
        {
            existing.start = start.max(1);
            existing.formats = formats;
            existing.number_formats = number_formats;
        } else {
            doc.doc_info.numberings.push(NumberingDef {
                id: target_id,
                start: start.max(1),
                formats,
                number_formats,
            });
        }
        self.core.push_undo("setOutlineNumberingStyle", before);
        Ok(json!({ "ok": true }).to_string())
    }

    pub fn put_field_text(&mut self, name: &str, text: &str) -> Result<()> {
        self.core.execute(EditCommand::PutFieldText {
            name: name.to_string(),
            text: text.to_string(),
        })
    }

    pub fn insert_date_field(
        &mut self,
        section_idx: usize,
        para_idx: usize,
        char_offset: usize,
        command: &str,
        text: &str,
    ) -> Result<String> {
        if command.chars().any(char::is_control) || text.chars().any(char::is_control) {
            return Err(HwpEngineError::EditError(
                "control character not allowed in date field".to_string(),
            ));
        }
        let para_len = self.paragraph_length(section_idx, para_idx)?;
        if char_offset > para_len {
            return Err(HwpEngineError::EditError(format!(
                "char_offset {char_offset} out of range (len {para_len})"
            )));
        }
        let before = self.core.document().clone();
        let p = &mut self.core.document_mut().sections[section_idx].paragraphs[para_idx];
        insert_field_at_offset(
            p,
            char_offset,
            FieldControl {
                kind: FieldKind::Date,
                name: "DATE".to_string(),
                command: command.to_string(),
                instruction: String::new(),
                text: text.to_string(),
            },
        );
        self.core.push_undo("insertDateField", before);
        self.core.bump_revision();
        Ok(json!({
            "ok": true,
            "charOffset": char_offset.saturating_add(text.chars().count()),
        })
        .to_string())
    }

    pub fn insert_filename_field(
        &mut self,
        section_idx: usize,
        para_idx: usize,
        char_offset: usize,
        _editable: bool,
        text: &str,
    ) -> Result<String> {
        if text.chars().any(char::is_control) {
            return Err(HwpEngineError::EditError(
                "control character not allowed in filename field".to_string(),
            ));
        }
        let para_len = self.paragraph_length(section_idx, para_idx)?;
        if char_offset > para_len {
            return Err(HwpEngineError::EditError(format!(
                "char_offset {char_offset} out of range (len {para_len})"
            )));
        }
        let before = self.core.document().clone();
        let p = &mut self.core.document_mut().sections[section_idx].paragraphs[para_idx];
        insert_field_at_offset(
            p,
            char_offset,
            FieldControl {
                kind: FieldKind::Unknown("FILENAME".to_string()),
                name: "FILENAME".to_string(),
                command: "$F".to_string(),
                instruction: String::new(),
                text: text.to_string(),
            },
        );
        self.core.push_undo("insertFileNameField", before);
        self.core.bump_revision();
        Ok(json!({
            "ok": true,
            "charOffset": char_offset.saturating_add(text.chars().count()),
        })
        .to_string())
    }

    pub fn set_code_field_texts(&mut self, pairs_json: &str) -> Result<String> {
        let pairs: Vec<(usize, String)> = serde_json::from_str(pairs_json)
            .map_err(|err| HwpEngineError::EditError(format!("JSON error: {err}")))?;
        let total_fields: usize = self
            .core
            .document()
            .sections
            .iter()
            .flat_map(|s| s.paragraphs.iter())
            .flat_map(|p| p.runs.iter())
            .filter(|r| matches!(r.control, Some(InlineControl::Field(_))))
            .count();
        for (idx, val) in &pairs {
            if *idx >= total_fields {
                return Err(HwpEngineError::EditError(format!(
                    "field index {idx} out of range (total {total_fields})"
                )));
            }
            if val.chars().any(char::is_control) {
                return Err(HwpEngineError::EditError(
                    "control character not allowed in field text".to_string(),
                ));
            }
        }
        let before = self.core.document().clone();
        let mut changed = 0usize;
        let doc = self.core.document_mut();
        let mut field_idx = 0usize;
        for sec in &mut doc.sections {
            for p in &mut sec.paragraphs {
                for run in &mut p.runs {
                    if let Some(InlineControl::Field(f)) = &mut run.control {
                        if let Some((_, val)) = pairs.iter().find(|(i, _)| *i == field_idx) {
                            if f.text != *val {
                                f.text = val.clone();
                                changed += 1;
                            }
                        }
                        field_idx += 1;
                    }
                }
            }
        }
        if changed > 0 {
            self.core.push_undo("setCodeFieldTexts", before);
            self.core.bump_revision();
        }
        Ok(json!({ "ok": true, "changed": changed, "updated": changed }).to_string())
    }

    #[expect(
        clippy::too_many_arguments,
        reason = "preserves public EditorSession::insert_char_overlap signature for IPC callers"
    )]
    pub fn insert_char_overlap(
        &mut self,
        section_idx: usize,
        para_idx: usize,
        char_offset: usize,
        chars: &str,
        border_shape: u8,
        inner_size_step: i8,
        _overlap_inside_shape: bool,
    ) -> Result<String> {
        let char_count = chars.chars().count();
        if char_count == 0 || char_count > 9 {
            return Err(HwpEngineError::EditError(format!(
                "char overlap text length {char_count} out of range (1..=9)"
            )));
        }
        if chars.chars().any(char::is_control) {
            return Err(HwpEngineError::EditError(
                "control character not allowed in char overlap".to_string(),
            ));
        }
        if border_shape > 13 {
            return Err(HwpEngineError::EditError(format!(
                "borderShape {border_shape} out of range (0..=13)"
            )));
        }
        if !(-8..=5).contains(&inner_size_step) {
            return Err(HwpEngineError::EditError(format!(
                "innerSizeStep {inner_size_step} out of range (-8..=5)"
            )));
        }
        let para_len = self.paragraph_length(section_idx, para_idx)?;
        if char_offset > para_len {
            return Err(HwpEngineError::EditError(format!(
                "char_offset {char_offset} out of range"
            )));
        }
        self.core.execute(EditCommand::InsertText {
            section: section_idx,
            paragraph: para_idx,
            char_offset,
            text: chars.to_string(),
        })?;
        Ok(json!({ "ok": true }).to_string())
    }

    fn replace_paragraph_chars_in_place(p: &mut Paragraph, new_text: &str) -> Result<()> {
        let expected_len = p.plain_text().chars().count();
        let actual_len = new_text.chars().count();
        if actual_len != expected_len {
            return Err(HwpEngineError::EditError(format!(
                "convert_paragraph_chars length mismatch: expected {expected_len}, got {actual_len}"
            )));
        }
        let mut chars = new_text.chars();
        for run in &mut p.runs {
            if !run.text.is_empty() {
                let n = run.text.chars().count();
                run.text = chars.by_ref().take(n).collect();
            } else if let Some(InlineControl::Field(fld)) = &mut run.control {
                let n = fld.text.chars().count();
                fld.text = chars.by_ref().take(n).collect();
            } else if matches!(
                run.control,
                Some(InlineControl::Tab | InlineControl::LineBreak)
            ) {
                let _ = chars.next();
            }
        }
        p.line_segs.clear();
        Ok(())
    }

    pub fn convert_paragraph_chars(
        &mut self,
        section_idx: usize,
        para_idx: usize,
        new_text: &str,
    ) -> Result<String> {
        let expected_len = self.paragraph_length(section_idx, para_idx)?;
        let actual_len = new_text.chars().count();
        if actual_len != expected_len {
            return Err(HwpEngineError::EditError(format!(
                "convert_paragraph_chars length mismatch: expected {expected_len}, got {actual_len}"
            )));
        }
        let before = self.core.document().clone();
        let doc = self.core.document_mut();
        let p = doc
            .sections
            .get_mut(section_idx)
            .and_then(|s| s.paragraphs.get_mut(para_idx))
            .ok_or_else(|| HwpEngineError::EditError("paragraph out of range".to_string()))?;
        Self::replace_paragraph_chars_in_place(p, new_text)?;
        self.core.push_undo("convertParagraphChars", before);
        Ok(json!({ "ok": true }).to_string())
    }

    pub fn permute_paragraphs(
        &mut self,
        section_idx: usize,
        start: usize,
        order: &[u32],
    ) -> Result<String> {
        const MAX_PERMUTE_PARAS: usize = 20_000;
        let len = order.len();
        if !(2..=MAX_PERMUTE_PARAS).contains(&len) {
            return Err(HwpEngineError::EditError(format!(
                "permutation length {len} out of range (2..={MAX_PERMUTE_PARAS})"
            )));
        }
        let mut seen = vec![false; len];
        for &idx in order {
            let i = idx as usize;
            if i >= len || seen[i] {
                return Err(HwpEngineError::EditError(
                    "invalid permutation order".to_string(),
                ));
            }
            seen[i] = true;
        }
        {
            let doc = self.core.document();
            let sec = doc
                .sections
                .get(section_idx)
                .ok_or_else(|| HwpEngineError::EditError("section out of range".to_string()))?;
            let end = start.checked_add(len).ok_or_else(|| {
                HwpEngineError::EditError("permutation range overflow".to_string())
            })?;
            if end > sec.paragraphs.len() {
                return Err(HwpEngineError::EditError(
                    "permutation range out of bounds".to_string(),
                ));
            }
        }
        let before = self.core.document().clone();
        let sec = &mut self.core.document_mut().sections[section_idx];
        let end = start + len;
        let slice: Vec<Paragraph> = sec.paragraphs[start..end].to_vec();
        for (dst_off, &src_off) in order.iter().enumerate() {
            sec.paragraphs[start + dst_off] = slice[src_off as usize].clone();
        }
        self.core.push_undo("permuteParagraphs", before);
        self.core.bump_revision();
        Ok(json!({ "ok": true, "count": len }).to_string())
    }

    pub fn permute_cell_paragraphs(
        &mut self,
        section_idx: usize,
        para_idx: usize,
        cells_json: &str,
        order: &[u32],
    ) -> Result<String> {
        let cells: Vec<(usize, usize)> = serde_json::from_str(cells_json)
            .map_err(|err| HwpEngineError::EditError(format!("JSON error: {err}")))?;
        let doc = self.core.document_mut();
        let p = doc
            .sections
            .get_mut(section_idx)
            .and_then(|s| s.paragraphs.get_mut(para_idx))
            .ok_or_else(|| HwpEngineError::EditError("paragraph out of range".to_string()))?;
        let tbl = p
            .runs
            .iter_mut()
            .find_map(|r| match &mut r.control {
                Some(InlineControl::Table(t)) => Some(t),
                _ => None,
            })
            .ok_or_else(|| HwpEngineError::EditError("table not found".to_string()))?;
        let snap: Vec<Vec<Paragraph>> = cells
            .iter()
            .map(|&(r, c)| {
                tbl.cell(r, c)
                    .map(|cell| cell.paragraphs.clone())
                    .unwrap_or_default()
            })
            .collect();
        for (dst_idx, &src_idx) in order.iter().enumerate() {
            if let (Some(&(r, c)), Some(paras)) = (cells.get(dst_idx), snap.get(src_idx as usize)) {
                if let Some(cell) = tbl.cell_mut(r, c) {
                    cell.paragraphs = paras.clone();
                }
            }
        }
        Ok(json!({ "count": order.len() }).to_string())
    }

    pub fn sort_paragraphs_korean(
        &mut self,
        section_idx: usize,
        start: usize,
        end: usize,
        _order_kind: &str,
        descending: bool,
        reverse_chars: bool,
    ) -> Result<String> {
        let doc = self.core.document_mut();
        let sec = doc
            .sections
            .get_mut(section_idx)
            .ok_or_else(|| HwpEngineError::EditError("section out of range".to_string()))?;
        let clamped_end = end.min(sec.paragraphs.len());
        if start >= clamped_end {
            return Ok(json!([]).to_string());
        }
        let mut indexed: Vec<(usize, String)> = (start..clamped_end)
            .map(|i| {
                let mut key = sec.paragraphs[i].plain_text();
                if reverse_chars {
                    key = key.chars().rev().collect();
                }
                (i - start, key)
            })
            .collect();
        indexed.sort_by(|a, b| {
            let ord = a.1.cmp(&b.1);
            if descending {
                ord.reverse()
            } else {
                ord
            }
        });
        let order: Vec<u32> = indexed.iter().map(|(i, _)| *i as u32).collect();
        let snap: Vec<Paragraph> = sec.paragraphs[start..clamped_end].to_vec();
        for (dst, &src) in order.iter().enumerate() {
            sec.paragraphs[start + dst] = snap[src as usize].clone();
        }
        serde_json::to_string(&order)
            .map_err(|err| HwpEngineError::EditError(format!("JSON error: {err}")))
    }

    pub fn insert_footnote(
        &mut self,
        section_index: usize,
        para_index: usize,
        char_offset: usize,
        text: &str,
    ) -> Result<String> {
        self.core.execute(EditCommand::InsertFootnote {
            section: section_index,
            paragraph: para_index,
            char_offset: Some(char_offset),
            text: text.to_string(),
        })?;
        Ok(json!({ "ok": true }).to_string())
    }

    pub fn insert_endnote(
        &mut self,
        section_index: usize,
        para_index: usize,
        char_offset: usize,
        text: &str,
    ) -> Result<String> {
        self.core.execute(EditCommand::InsertEndnote {
            section: section_index,
            paragraph: para_index,
            char_offset: Some(char_offset),
            text: text.to_string(),
        })?;
        Ok(json!({ "ok": true }).to_string())
    }

    fn parse_apply_page(apply_page: &str) -> ApplyPageTarget {
        match apply_page.trim().to_ascii_lowercase().as_str() {
            "even" => ApplyPageTarget::Even,
            "odd" => ApplyPageTarget::Odd,
            _ => ApplyPageTarget::Both,
        }
    }

    pub fn create_header(&mut self, section_index: usize, apply_page: &str) -> Result<String> {
        self.core.execute(EditCommand::SetHeader {
            section: section_index,
            target: Self::parse_apply_page(apply_page),
            text: String::new(),
        })?;
        Ok(json!({ "ok": true }).to_string())
    }

    pub fn create_footer(&mut self, section_index: usize, apply_page: &str) -> Result<String> {
        self.core.execute(EditCommand::SetFooter {
            section: section_index,
            target: Self::parse_apply_page(apply_page),
            text: String::new(),
        })?;
        Ok(json!({ "ok": true }).to_string())
    }

    pub fn set_header_footer_text(
        &mut self,
        section_index: usize,
        is_footer: bool,
        apply_page: &str,
        text: &str,
    ) -> Result<String> {
        let target = Self::parse_apply_page(apply_page);
        if is_footer {
            self.core.execute(EditCommand::SetFooter {
                section: section_index,
                target,
                text: text.to_string(),
            })?;
        } else {
            self.core.execute(EditCommand::SetHeader {
                section: section_index,
                target,
                text: text.to_string(),
            })?;
        }
        Ok(json!({ "ok": true }).to_string())
    }

    pub fn set_table_cell_text(
        &mut self,
        section_index: usize,
        para_index: usize,
        table_index: usize,
        row: usize,
        col: usize,
        text: &str,
    ) -> Result<String> {
        self.core.execute(EditCommand::SetTableCellText {
            section: section_index,
            paragraph: para_index,
            table_index,
            row,
            col,
            text: text.to_string(),
        })?;
        Ok(json!({ "ok": true }).to_string())
    }

    fn cell_para_mut(
        &mut self,
        section_index: usize,
        para_index: usize,
        table_index: usize,
        row: usize,
        col: usize,
        cell_para: usize,
    ) -> Result<&mut Paragraph> {
        let doc = self.core.document_mut();
        let p = doc
            .sections
            .get_mut(section_index)
            .and_then(|s| s.paragraphs.get_mut(para_index))
            .ok_or_else(|| HwpEngineError::EditError("paragraph out of range".to_string()))?;
        let mut seen = 0usize;
        let tbl = p
            .runs
            .iter_mut()
            .find_map(|r| match &mut r.control {
                Some(InlineControl::Table(t)) => {
                    if seen == table_index {
                        Some(t)
                    } else {
                        seen += 1;
                        None
                    }
                }
                _ => None,
            })
            .ok_or_else(|| HwpEngineError::EditError("table not found".to_string()))?;
        let cell = tbl
            .cell_mut(row, col)
            .ok_or_else(|| HwpEngineError::EditError("cell not found".to_string()))?;
        cell.paragraphs
            .get_mut(cell_para)
            .ok_or_else(|| HwpEngineError::EditError("cell paragraph not found".to_string()))
    }

    #[allow(
        clippy::too_many_arguments,
        reason = "matches HWP session IPC contract"
    )]
    pub fn insert_text_in_cell(
        &mut self,
        section_index: usize,
        para_index: usize,
        table_index: usize,
        row: usize,
        col: usize,
        cell_para: usize,
        char_offset: usize,
        text: &str,
    ) -> Result<String> {
        let cp = self.cell_para_mut(section_index, para_index, table_index, row, col, cell_para)?;
        insert_text_into_para(cp, char_offset, text);
        Ok(json!({ "ok": true }).to_string())
    }

    #[allow(
        clippy::too_many_arguments,
        reason = "matches HWP session IPC contract"
    )]
    pub fn delete_text_in_cell(
        &mut self,
        section_index: usize,
        para_index: usize,
        table_index: usize,
        row: usize,
        col: usize,
        cell_para: usize,
        char_offset: usize,
        len: usize,
    ) -> Result<String> {
        let cp = self.cell_para_mut(section_index, para_index, table_index, row, col, cell_para)?;
        delete_text_from_para(cp, char_offset, len);
        Ok(json!({ "ok": true }).to_string())
    }

    #[allow(
        clippy::too_many_arguments,
        reason = "matches HWP session IPC contract"
    )]
    pub fn convert_cell_paragraph_chars(
        &mut self,
        section_index: usize,
        para_index: usize,
        table_index: usize,
        row: usize,
        col: usize,
        cell_para: usize,
        new_text: &str,
    ) -> Result<String> {
        let before = self.core.document().clone();
        let cp = self.cell_para_mut(section_index, para_index, table_index, row, col, cell_para)?;
        Self::replace_paragraph_chars_in_place(cp, new_text)?;
        self.core.push_undo("convertCellParagraphChars", before);
        Ok(json!({ "ok": true }).to_string())
    }

    #[allow(
        clippy::too_many_arguments,
        reason = "matches HWP session IPC contract"
    )]
    pub fn insert_char_overlap_in_cell(
        &mut self,
        section_index: usize,
        para_index: usize,
        table_index: usize,
        row: usize,
        col: usize,
        cell_para: usize,
        char_offset: usize,
        chars: &str,
        _border_shape: u8,
        _inner_size_step: i8,
        _overlap_inside_shape: bool,
    ) -> Result<String> {
        self.insert_text_in_cell(
            section_index,
            para_index,
            table_index,
            row,
            col,
            cell_para,
            char_offset,
            chars,
        )
    }

    #[allow(
        clippy::too_many_arguments,
        reason = "matches HWP session IPC contract"
    )]
    pub fn insert_date_field_in_cell(
        &mut self,
        section_index: usize,
        para_index: usize,
        table_index: usize,
        row: usize,
        col: usize,
        cell_para: usize,
        _char_offset: usize,
        command: &str,
        text: &str,
    ) -> Result<String> {
        let cp = self.cell_para_mut(section_index, para_index, table_index, row, col, cell_para)?;
        cp.runs.push(Run::control(
            0,
            InlineControl::Field(FieldControl {
                kind: FieldKind::Date,
                name: "DATE".to_string(),
                command: command.to_string(),
                instruction: String::new(),
                text: text.to_string(),
            }),
        ));
        Ok(json!({ "ok": true }).to_string())
    }

    #[allow(
        clippy::too_many_arguments,
        reason = "matches HWP session IPC contract"
    )]
    pub fn insert_filename_field_in_cell(
        &mut self,
        section_index: usize,
        para_index: usize,
        table_index: usize,
        row: usize,
        col: usize,
        cell_para: usize,
        _char_offset: usize,
        _editable: bool,
        text: &str,
    ) -> Result<String> {
        let cp = self.cell_para_mut(section_index, para_index, table_index, row, col, cell_para)?;
        cp.runs.push(Run::control(
            0,
            InlineControl::Field(FieldControl {
                kind: FieldKind::Unknown("FILENAME".to_string()),
                name: "FILENAME".to_string(),
                command: String::new(),
                instruction: String::new(),
                text: text.to_string(),
            }),
        ));
        Ok(json!({ "ok": true }).to_string())
    }

    // ── Exporters ──

    pub fn export_hwp(&self) -> Result<Vec<u8>> {
        serialize_document(
            self.core.document(),
            &SerializeOptions::for_format(SerializeFormat::Hwp5),
        )
    }

    pub fn export_hwpx(&self) -> Result<Vec<u8>> {
        serialize_document(
            self.core.document(),
            &SerializeOptions::for_format(SerializeFormat::Hwpx),
        )
    }

    pub fn export_pdf(&self, text_as_paths: bool) -> Vec<u8> {
        let paint = layout_document_to_paint_document(self.core.document(), RenderProfile::Print);
        let opts = PdfRenderOptions {
            text_as_paths,
            text_mode: if text_as_paths {
                PdfTextMode::TextAsPaths
            } else {
                PdfTextMode::EmbeddedSubset
            },
            compress_streams: true,
            ..PdfRenderOptions::default()
        };
        render_paint_document_to_pdf_with_fonts(&paint, &opts, &self.font_env).unwrap_or_default()
    }

    pub fn export_html_fixed(&self) -> String {
        let paint = layout_document_to_paint_document(self.core.document(), RenderProfile::Screen);
        let svgs = render_paint_document_to_svg(&paint);
        format!(
            "<!DOCTYPE html><html><head><meta charset=\"utf-8\"></head><body>{}</body></html>",
            svgs.join("\n")
        )
    }

    pub fn export_html_semantic(&self) -> Result<String> {
        render_document_to_semantic_html(
            self.core.document(),
            &SemanticHtmlOptions {
                embed_styles: true,
                ..SemanticHtmlOptions::default()
            },
        )
    }

    pub fn to_html(&self, include_css: bool) -> String {
        render_document_to_semantic_html(
            self.core.document(),
            &SemanticHtmlOptions {
                embed_styles: include_css,
                ..SemanticHtmlOptions::default()
            },
        )
        .unwrap_or_default()
    }

    pub fn export_markdown(&self) -> Result<String> {
        Ok(self.to_markdown())
    }

    pub fn to_markdown(&self) -> String {
        let mut out = String::new();
        for sec in &self.core.document().sections {
            for p in &sec.paragraphs {
                let text = p.plain_text();
                if !text.is_empty() {
                    out.push_str(&text);
                    out.push_str("\n\n");
                }
            }
        }
        out
    }
}

fn insert_field_at_offset(p: &mut Paragraph, char_offset: usize, field: FieldControl) {
    let cs = p.runs.first().map(|r| r.char_shape_id).unwrap_or(0);
    let field_run = Run::control(cs, InlineControl::Field(field));
    let mut out: Vec<Run> = Vec::with_capacity(p.runs.len() + 2);
    let mut pos = 0usize;
    let mut inserted = false;
    for run in p.runs.drain(..) {
        if !run.text.is_empty() && run.control.is_none() {
            let chars: Vec<char> = run.text.chars().collect();
            let len = chars.len();
            if !inserted && char_offset >= pos && char_offset <= pos + len {
                let cut = char_offset - pos;
                let left: String = chars[..cut].iter().collect();
                let right: String = chars[cut..].iter().collect();
                if !left.is_empty() {
                    out.push(Run::text(run.char_shape_id, left));
                }
                out.push(field_run.clone());
                if !right.is_empty() {
                    out.push(Run::text(run.char_shape_id, right));
                }
                inserted = true;
            } else {
                out.push(run);
            }
            pos = pos.saturating_add(len);
        } else {
            let vlen = match &run.control {
                Some(InlineControl::Field(f)) => f.text.chars().count(),
                _ => 0,
            };
            if !inserted && char_offset <= pos {
                out.push(field_run.clone());
                inserted = true;
            }
            out.push(run);
            pos = pos.saturating_add(vlen);
        }
    }
    if !inserted {
        out.push(field_run);
    }
    p.runs = out;
}

/// Scans Korean resident registration numbers (`NNNNNN-[1-4]NNNNNN`) and mobile phone numbers
/// (`01[016789]-NNN(N)-NNNN`) in linear time with zero regex backtracking.
fn find_pii_spans(text: &str) -> Vec<(usize, usize, &'static str)> {
    let bytes = text.as_bytes();
    let n = bytes.len();
    let mut spans = Vec::new();
    let mut i = 0usize;
    while i < n {
        // Korean RRN: 6 ASCII digits + '-' + [1-4] + 6 ASCII digits (14 bytes).
        if i + 14 <= n
            && (i == 0 || !bytes[i - 1].is_ascii_digit())
            && bytes[i..i + 6].iter().all(u8::is_ascii_digit)
            && bytes[i + 6] == b'-'
            && matches!(bytes[i + 7], b'1'..=b'4')
            && bytes[i + 8..i + 14].iter().all(u8::is_ascii_digit)
            && (i + 14 == n || !bytes[i + 14].is_ascii_digit())
        {
            spans.push((i, i + 14, "rrn"));
            i += 14;
            continue;
        }
        // Korean mobile phone: 01[016789]-NNN(N)-NNNN (12 or 13 bytes).
        if i + 12 <= n
            && (i == 0 || !bytes[i - 1].is_ascii_digit())
            && bytes[i] == b'0'
            && bytes[i + 1] == b'1'
            && matches!(bytes[i + 2], b'0' | b'1' | b'6' | b'7' | b'8' | b'9')
            && bytes[i + 3] == b'-'
        {
            let mid_len = if i + 13 <= n
                && bytes[i + 4..i + 8].iter().all(u8::is_ascii_digit)
                && bytes[i + 8] == b'-'
                && bytes[i + 9..i + 13].iter().all(u8::is_ascii_digit)
                && (i + 13 == n || !bytes[i + 13].is_ascii_digit())
            {
                Some(13usize)
            } else if bytes[i + 4..i + 7].iter().all(u8::is_ascii_digit)
                && bytes[i + 7] == b'-'
                && bytes[i + 8..i + 12].iter().all(u8::is_ascii_digit)
                && (i + 12 == n || !bytes[i + 12].is_ascii_digit())
            {
                Some(12usize)
            } else {
                None
            };
            if let Some(len) = mid_len {
                spans.push((i, i + len, "phone"));
                i += len;
                continue;
            }
        }
        i += 1;
    }
    spans
}

fn scan_pii_in_text(text: &str) -> Vec<(&'static str, String)> {
    find_pii_spans(text)
        .into_iter()
        .map(|(s, e, kind)| (kind, text[s..e].to_string()))
        .collect()
}

fn redact_pii_in_text(text: &str, replacement: &str) -> (String, bool) {
    let spans = find_pii_spans(text);
    if spans.is_empty() {
        return (text.to_string(), false);
    }
    let mut out = String::with_capacity(text.len());
    let mut cursor = 0usize;
    for (s, e, _) in spans {
        out.push_str(&text[cursor..s]);
        out.push_str(replacement);
        cursor = e;
    }
    out.push_str(&text[cursor..]);
    (out, true)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn document_core_undo_redo_transactions_and_atomic_batch_rollback() {
        let mut core = DocumentCore::from_document(Document::new_blank());
        assert_eq!(core.revision(), 1);
        assert!(!core.can_undo());
        assert!(!core.can_redo());

        core.execute(EditCommand::InsertText {
            section: 0,
            paragraph: 0,
            char_offset: 0,
            text: "첫 문장".to_string(),
        })
        .expect("execute insert");
        assert_eq!(
            core.document().sections[0].paragraphs[0].plain_text(),
            "첫 문장"
        );
        assert!(core.can_undo());
        assert!(core.undo());
        assert_eq!(core.document().sections[0].paragraphs[0].plain_text(), "");
        assert!(core.can_redo());
        assert!(core.redo());
        assert_eq!(
            core.document().sections[0].paragraphs[0].plain_text(),
            "첫 문장"
        );

        // Transaction rollback restores exact pre-transaction document
        core.begin_transaction("tx");
        core.execute(EditCommand::InsertText {
            section: 0,
            paragraph: 0,
            char_offset: 4,
            text: " 임시".to_string(),
        })
        .expect("tx insert");
        assert!(core.rollback_transaction().expect("rollback"));
        assert_eq!(
            core.document().sections[0].paragraphs[0].plain_text(),
            "첫 문장"
        );

        // Transaction commit groups into a single undo frame
        core.begin_transaction("tx-commit");
        core.execute(EditCommand::InsertParagraph {
            section: 0,
            index: 1,
            text: "커밋됨".to_string(),
        })
        .expect("tx para");
        assert!(core.commit_transaction().expect("commit"));
        assert_eq!(core.document().sections[0].paragraphs.len(), 2);

        // execute_batch rolls back all earlier commands when a later command fails
        let rev_before = core.revision();
        let err = core
            .execute_batch(
                "bad-batch",
                vec![
                    EditCommand::InsertText {
                        section: 0,
                        paragraph: 0,
                        char_offset: 0,
                        text: "롤백되어야함 ".to_string(),
                    },
                    EditCommand::InsertText {
                        section: 99,
                        paragraph: 0,
                        char_offset: 0,
                        text: "boom".to_string(),
                    },
                ],
            )
            .expect_err("failing batch must error");
        assert!(matches!(err, HwpEngineError::EditError(_)));
        assert_eq!(core.revision(), rev_before);
        assert_eq!(
            core.document().sections[0].paragraphs[0].plain_text(),
            "첫 문장"
        );
    }

    #[test]
    fn editor_session_lifecycle_and_pii_scanner_redaction() {
        let mut session = EditorSession::create_blank(FontEnvironment::default());
        assert_eq!(session.source_format(), "blank");
        assert!(!session.is_password_protected());
        assert!(!session.is_distribution());
        session.core_mut().set_distribution(true);
        assert!(session.is_distribution());
        assert!(session.convert_to_editable().expect("convert to editable"));
        assert!(!session.is_distribution());

        let (redacted, changed) = redact_pii_in_text("연락처 010-1234-5678 확인", "[REDACTED]");
        assert!(changed);
        assert_eq!(redacted, "연락처 [REDACTED] 확인");
        assert_eq!(scan_pii_in_text("연락처 010-1234-5678 확인").len(), 1);

        let (clean, clean_changed) = redact_pii_in_text("일반 한글 본문", "[REDACTED]");
        assert!(!clean_changed);
        assert_eq!(clean, "일반 한글 본문");
    }
}
