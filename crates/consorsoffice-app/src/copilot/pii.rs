//! 비루프백 원격 제공자 전송 전 로컬 개인정보(이메일·전화번호·주민등록번호·식별번호) 자리표시자 치환 및 응답 복원기.
//!
//! `DocumentSecurityAuditor`(`smart_tools.rs`)와 `pii_identifiers.rs`의 256바이트 룩업 테이블(`PII_START_LUT`) 및
//! 선형 스캐너를 그대로 재사용해 정규식 역추적 없이 O(N) 단일 패스로 `[PII_EMAIL_1]` 등 자리표시자로 바꾸고,
//! 응답·스트림·연산 문자열에서 원문으로 복원한다. 원문에 이미 `[PII_*_N]` 모양 문자열이 있으면 그 번호 뒤부터
//! 발급해 자리표시자 충돌 주입을 차단한다.

use consorsoffice_formats::{ConsorsOfficeError, StrictJsonValue};
use std::collections::HashMap;
use std::fmt::Write as _;

use crate::pii_identifiers::{match_identifier_kind_at, match_korean_address_at, IdentifierKind};
pub use crate::pii_identifiers::{scan_adjacent_cells_pii, AdjacentCellPiiHit};
use crate::smart_tools::{DocumentSecurityAuditor, EmailScanOutcome, PII_START_LUT};

/// Maximum UTF-8 byte length accepted by pre-send PII summary scanning (256 KiB, Fail-Closed).
pub const MAX_PII_SUMMARY_INPUT_BYTES: usize = 256 * 1024;

/// Category-level PII detection counts returned by [`scan_pii_summary`] and attached to Copilot
/// response metadata (`piiCategories`).
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct PiiSummary {
    pub rrn: usize,
    pub phone: usize,
    pub email: usize,
    pub card: usize,
    pub account: usize,
    pub passport: usize,
    pub driver_license: usize,
    pub biz_no: usize,
    pub address: usize,
    pub total: usize,
}

impl PiiSummary {
    #[inline]
    fn record_kind(&mut self, kind: PiiKind) {
        match kind {
            PiiKind::Email => self.email = self.email.saturating_add(1),
            PiiKind::ResidentId => self.rrn = self.rrn.saturating_add(1),
            PiiKind::Phone => self.phone = self.phone.saturating_add(1),
            PiiKind::Identifier(IdentifierKind::Card) => self.card = self.card.saturating_add(1),
            PiiKind::Identifier(IdentifierKind::Account) => {
                self.account = self.account.saturating_add(1);
            }
            PiiKind::Identifier(IdentifierKind::Passport) => {
                self.passport = self.passport.saturating_add(1);
            }
            PiiKind::Identifier(IdentifierKind::DriverLicense) => {
                self.driver_license = self.driver_license.saturating_add(1);
            }
            PiiKind::Identifier(IdentifierKind::BizNo) => {
                self.biz_no = self.biz_no.saturating_add(1);
            }
            PiiKind::Identifier(IdentifierKind::Address) => {
                self.address = self.address.saturating_add(1);
            }
        }
        self.total = self.total.saturating_add(1);
    }

    pub fn merge(&mut self, other: Self) {
        self.rrn = self.rrn.saturating_add(other.rrn);
        self.phone = self.phone.saturating_add(other.phone);
        self.email = self.email.saturating_add(other.email);
        self.card = self.card.saturating_add(other.card);
        self.account = self.account.saturating_add(other.account);
        self.passport = self.passport.saturating_add(other.passport);
        self.driver_license = self.driver_license.saturating_add(other.driver_license);
        self.biz_no = self.biz_no.saturating_add(other.biz_no);
        self.address = self.address.saturating_add(other.address);
        self.total = self.total.saturating_add(other.total);
    }

    pub fn write_json_object(&self, out: &mut String) {
        let _ = write!(
            out,
            "{{\"rrn\":{},\"phone\":{},\"email\":{},\"card\":{},\"account\":{},\"passport\":{},\"driverLicense\":{},\"bizNo\":{},\"address\":{},\"total\":{}}}",
            self.rrn,
            self.phone,
            self.email,
            self.card,
            self.account,
            self.passport,
            self.driver_license,
            self.biz_no,
            self.address,
            self.total
        );
    }
}

use super::op_types::{
    BoardGraphEdge, BoardGraphNode, CopilotLocation, CopilotOperation, CopilotRunResponse,
    CopilotToolCall, DocBlock, SlideElementSpec,
};
use super::types::{HistoryMessage, LoopStep, LoopToolCall, LoopToolResult};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum PiiKind {
    Email,
    ResidentId,
    Phone,
    Identifier(IdentifierKind),
}

impl PiiKind {
    fn tag(self) -> &'static str {
        match self {
            Self::Email => "EMAIL",
            Self::ResidentId => "RRN",
            Self::Phone => "PHONE",
            Self::Identifier(IdentifierKind::Address) => "ADDR",
            Self::Identifier(_) => "ID",
        }
    }
}

/// 한 요청 동안 발급한 자리표시자와 원문의 양방향 매핑.
#[derive(Debug, Default)]
pub struct PiiVault {
    orig_to_token: HashMap<String, String>,
    token_to_orig: HashMap<String, String>,
    next_id: usize,
    redacted_spans: usize,
    summary: PiiSummary,
}

impl PiiVault {
    pub fn new() -> Self {
        Self {
            orig_to_token: HashMap::new(),
            token_to_orig: HashMap::new(),
            next_id: 1,
            redacted_spans: 0,
            summary: PiiSummary::default(),
        }
    }

    pub fn has_entries(&self) -> bool {
        !self.token_to_orig.is_empty()
    }

    /// 이 요청 동안 자리표시자로 치환된 총 개인정보 건수를 돌려준다.
    pub fn redacted_count(&self) -> usize {
        self.redacted_spans
    }

    /// 이 요청 동안 자리표시자로 치환된 유형별 개인정보 건수 요약을 돌려준다.
    pub fn redacted_summary(&self) -> PiiSummary {
        self.summary
    }

    /// 입력에 이미 들어 있는 `[PII_<TAG>_<NUM>]` 리터럴과 절대 겹치지 않도록 시작 번호를 올린다.
    pub fn reserve_existing_tokens(&mut self, text: &str) {
        let bytes = text.as_bytes();
        let mut i = 0usize;
        while i + 7 < bytes.len() {
            if &bytes[i..i + 5] == b"[PII_" {
                if let Some((num, end)) = parse_pii_token_number(bytes, i) {
                    if num >= self.next_id {
                        self.next_id = num.saturating_add(1);
                    }
                    i = end;
                    continue;
                }
            }
            i += 1;
        }
    }

    fn token_for(&mut self, kind: PiiKind, original: &str) -> &str {
        if !self.orig_to_token.contains_key(original) {
            let id = self.next_id;
            self.next_id = self.next_id.saturating_add(1);
            let token = format!("[PII_{}_{id}]", kind.tag());
            self.token_to_orig
                .insert(token.clone(), original.to_string());
            self.orig_to_token.insert(original.to_string(), token);
        }
        self.orig_to_token
            .get(original)
            .map(String::as_str)
            .unwrap_or("")
    }

    /// 문자열 안의 개인정보를 자리표시자로 치환한다.
    pub fn redact_text(&mut self, text: &str) -> String {
        if text.is_empty() {
            return String::new();
        }
        let spans = scan_pii_spans(text);
        if spans.is_empty() {
            return text.to_string();
        }
        self.redacted_spans = self.redacted_spans.saturating_add(spans.len());
        let mut out = String::with_capacity(text.len() + spans.len() * 4);
        let mut cursor = 0usize;
        for (start, end, kind) in spans {
            self.summary.record_kind(kind);
            if cursor < start {
                out.push_str(&text[cursor..start]);
            }
            let orig = &text[start..end];
            out.push_str(self.token_for(kind, orig));
            cursor = end;
        }
        if cursor < text.len() {
            out.push_str(&text[cursor..]);
        }
        out
    }

    /// Scans adjacent spreadsheet cells in the same row for split PII (e.g. RRN `900101` | `1234567`,
    /// phone `010` | `1234` | `5678`) and replaces matched cell values with vault placeholders inside
    /// `context_block` so split PII cannot bypass redaction or `BlockEgress`, scoped strictly to the
    /// matched row/cell entries without corrupting unrelated numbers or cell coordinates.
    pub fn redact_sheet_split_cells(
        &mut self,
        sheet: &super::context::SheetContext,
        context_block: &str,
    ) -> String {
        let mut parsed_cells: Vec<(u32, u32, &str)> = Vec::with_capacity(sheet.cells.len());
        let mut coord_by_rc: Vec<(u32, u32, &str)> = Vec::with_capacity(sheet.cells.len());
        for c in &sheet.cells {
            if let Some((r, col)) = super::compact::parse_cell_coord(&c.coord) {
                let text = if !c.value.trim().is_empty() {
                    c.value.as_str()
                } else {
                    c.raw.as_str()
                };
                parsed_cells.push((r, col, text));
                coord_by_rc.push((r, col, c.coord.as_str()));
            }
        }
        let hits = scan_adjacent_cells_pii(&parsed_cells);
        if hits.is_empty() {
            return context_block.to_string();
        }
        let mut sorted_cols: Vec<u32> = parsed_cells.iter().map(|(_, c, _)| *c).collect();
        sorted_cols.sort_unstable();
        sorted_cols.dedup();

        // Collect per-cell replacement specs: (row, col, coord_upper, trimmed_val, token).
        let mut replacements: Vec<(u32, u32, String, String, String)> = Vec::new();
        for hit in hits {
            let kind = match hit.category {
                "rrn" => PiiKind::ResidentId,
                "phone" => PiiKind::Phone,
                "card" => PiiKind::Identifier(IdentifierKind::Card),
                "biz_no" => PiiKind::Identifier(IdentifierKind::BizNo),
                _ => PiiKind::Identifier(IdentifierKind::Account),
            };
            self.redacted_spans = self.redacted_spans.saturating_add(1);
            self.summary.record_kind(kind);
            for col in &hit.cols {
                if let Some((_, _, orig)) = parsed_cells
                    .iter()
                    .find(|(r, c, _)| *r == hit.row && *c == *col)
                {
                    let trimmed = orig.trim();
                    if !trimmed.is_empty() {
                        let tok = self.token_for(kind, trimmed).to_string();
                        let coord = coord_by_rc
                            .iter()
                            .find(|(r, c, _)| *r == hit.row && *c == *col)
                            .map(|(_, _, cd)| cd.trim().to_ascii_uppercase())
                            .unwrap_or_default();
                        replacements.push((hit.row, *col, coord, trimmed.to_string(), tok));
                    }
                }
            }
        }
        if replacements.is_empty() {
            return context_block.to_string();
        }

        let mut lines: Vec<String> = Vec::new();
        for line in context_block.split('\n') {
            let trimmed_start = line.trim_start();
            // Case 1: dense TSV row format `  [row] col0\tcol1\t...`
            if let Some(rest_after_bracket) = trimmed_start.strip_prefix('[') {
                if let Some((row_str, body_after)) = rest_after_bracket.split_once("] ") {
                    if let Ok(line_row) = row_str.parse::<u32>() {
                        let row_reps: Vec<_> = replacements
                            .iter()
                            .filter(|(r, _, _, _, _)| *r == line_row)
                            .collect();
                        if !row_reps.is_empty() {
                            let prefix_len = line.len() - body_after.len();
                            let prefix = &line[..prefix_len];
                            let mut cells: Vec<String> =
                                body_after.split('\t').map(ToString::to_string).collect();
                            for (_, col, _, needle, tok) in row_reps {
                                if let Some(slot_idx) = sorted_cols.iter().position(|c| c == col) {
                                    if let Some(slot) = cells.get_mut(slot_idx) {
                                        if slot.trim() == needle {
                                            *slot = tok.clone();
                                            continue;
                                        }
                                    }
                                }
                                // Fallback within the matched row only: replace first exact cell match.
                                for slot in &mut cells {
                                    if slot.trim() == needle {
                                        *slot = tok.clone();
                                        break;
                                    }
                                }
                            }
                            lines.push(format!("{prefix}{}", cells.join("\t")));
                            continue;
                        }
                    }
                }
            }
            // Case 2: sparse `  A1: value` or `A1=value` cell entry format
            let mut updated = line.to_string();
            for (_, _, coord, needle, tok) in &replacements {
                if coord.is_empty() {
                    continue;
                }
                updated = replace_scoped_coord_entry(&updated, coord, needle, tok);
            }
            lines.push(updated);
        }
        lines.join("\n")
    }

    pub fn redact_history(&mut self, history: &[HistoryMessage]) -> Vec<HistoryMessage> {
        for h in history {
            self.reserve_existing_tokens(&h.text);
        }
        history
            .iter()
            .map(|h| HistoryMessage {
                role: h.role.clone(),
                text: self.redact_text(&h.text),
            })
            .collect()
    }

    /// 현재 텍스트의 기존 `[PII_*_N]` 리터럴만 선행 예약한 뒤 순차 치환해 후속 턴 번호 변동을 막는다.
    pub fn redact_text_sequential(&mut self, text: &str) -> String {
        if text.is_empty() {
            return String::new();
        }
        self.reserve_existing_tokens(text);
        self.redact_text(text)
    }

    pub fn redact_history_sequential(&mut self, history: &[HistoryMessage]) -> Vec<HistoryMessage> {
        history
            .iter()
            .map(|h| HistoryMessage {
                role: h.role.clone(),
                text: self.redact_text_sequential(&h.text),
            })
            .collect()
    }

    pub fn redact_loop_steps_sequential(&mut self, steps: &[LoopStep]) -> Vec<LoopStep> {
        steps
            .iter()
            .map(|step| LoopStep {
                role: step.role.clone(),
                text: self.redact_text_sequential(&step.text),
                tool_calls: step
                    .tool_calls
                    .iter()
                    .map(|tc| LoopToolCall {
                        id: tc.id.clone(),
                        name: tc.name.clone(),
                        arguments_json: self.redact_text_sequential(&tc.arguments_json),
                    })
                    .collect(),
                tool_results: step
                    .tool_results
                    .iter()
                    .map(|tr| LoopToolResult {
                        tool_call_id: tr.tool_call_id.clone(),
                        name: tr.name.clone(),
                        source: tr.source.clone(),
                        content: self.redact_text_sequential(&tr.content),
                        is_error: tr.is_error,
                    })
                    .collect(),
            })
            .collect()
    }

    /// 자리표시자를 원문으로 복원한다. 발급한 적 없는 `[PII_*]` 문자열은 그대로 둔다.
    pub fn restore_text(&self, text: &str) -> String {
        if self.token_to_orig.is_empty() || !text.contains("[PII_") {
            return text.to_string();
        }
        let bytes = text.as_bytes();
        let mut out = String::with_capacity(text.len());
        let mut cursor = 0usize;
        let mut i = 0usize;
        while i < bytes.len() {
            if bytes[i] == b'[' && i + 7 <= bytes.len() && &bytes[i..i + 5] == b"[PII_" {
                if let Some((_, end)) = parse_pii_token_number(bytes, i) {
                    let candidate = &text[i..end];
                    if let Some(orig) = self.token_to_orig.get(candidate) {
                        out.push_str(&text[cursor..i]);
                        out.push_str(orig);
                        i = end;
                        cursor = end;
                        continue;
                    }
                }
            }
            i += 1;
        }
        if cursor == 0 {
            return text.to_string();
        }
        if cursor < text.len() {
            out.push_str(&text[cursor..]);
        }
        out
    }

    /// JSON AST의 모든 문자열·객체 키 안 자리표시자를 검증 전에 원문으로 복원한다.
    pub fn restore_json_entries(&self, entries: &mut [(String, StrictJsonValue)]) {
        if !self.has_entries() {
            return;
        }
        for (k, v) in entries {
            *k = self.restore_text(k);
            self.restore_json_value(v);
        }
    }

    fn restore_json_value(&self, val: &mut StrictJsonValue) {
        match val {
            StrictJsonValue::Str(s) => *s = self.restore_text(s),
            StrictJsonValue::Array(items) => {
                for item in items {
                    self.restore_json_value(item);
                }
            }
            StrictJsonValue::Object(entries) => {
                for (k, v) in entries {
                    *k = self.restore_text(k);
                    self.restore_json_value(v);
                }
            }
            StrictJsonValue::Null | StrictJsonValue::Bool(_) | StrictJsonValue::Number(_) => {}
        }
    }

    fn redact_opt(&mut self, val: &mut Option<String>) {
        if let Some(s) = val {
            *s = self.redact_text_sequential(s);
        }
    }

    /// Redacts PII inside structured redline/comment operations symmetrically with
    /// [`Self::restore_operation`].
    pub fn redact_operation(&mut self, op: &mut CopilotOperation) {
        match op {
            CopilotOperation::DocSuggestRedline {
                target_span,
                replacement,
                rationale_comment,
                author,
                ..
            } => {
                *target_span = self.redact_text_sequential(target_span);
                *replacement = self.redact_text_sequential(replacement);
                self.redact_opt(rationale_comment);
                self.redact_opt(author);
            }
            CopilotOperation::DocAddComment {
                target_span,
                text,
                author,
                ..
            } => {
                *target_span = self.redact_text_sequential(target_span);
                *text = self.redact_text_sequential(text);
                self.redact_opt(author);
            }
            CopilotOperation::DocReplaceSpan {
                search, replace, ..
            } => {
                *search = self.redact_text_sequential(search);
                *replace = self.redact_text_sequential(replace);
            }
            CopilotOperation::HwpFillTemplateFields { fields } => {
                for (_, val) in fields {
                    *val = self.redact_text_sequential(val);
                }
            }
            _ => {}
        }
    }

    pub fn restore_operation(&self, op: &mut CopilotOperation) {
        if !self.has_entries() {
            return;
        }
        match op {
            CopilotOperation::SheetWrite { sheet, cells, .. } => {
                *sheet = self.restore_text(sheet);
                for c in cells {
                    c.raw = self.restore_text(&c.raw);
                }
            }
            CopilotOperation::SheetFormat { sheet, .. } => {
                *sheet = self.restore_text(sheet);
            }
            CopilotOperation::SheetChart { sheet, title, .. } => {
                *sheet = self.restore_text(sheet);
                *title = self.restore_text(title);
            }
            CopilotOperation::SheetTable {
                sheet, table_name, ..
            } => {
                *sheet = self.restore_text(sheet);
                self.restore_opt(table_name);
            }
            CopilotOperation::SheetPivot {
                sheet,
                dest_sheet,
                row_field,
                col_field,
                value_field,
                ..
            } => {
                *sheet = self.restore_text(sheet);
                self.restore_opt(dest_sheet);
                *row_field = self.restore_text(row_field);
                self.restore_opt(col_field);
                *value_field = self.restore_text(value_field);
            }
            CopilotOperation::SheetCondFormat {
                sheet,
                value1,
                value2,
                ..
            } => {
                *sheet = self.restore_text(sheet);
                self.restore_opt(value1);
                self.restore_opt(value2);
            }
            CopilotOperation::SheetSortFilter { sheet, query, .. } => {
                *sheet = self.restore_text(sheet);
                self.restore_opt(query);
            }
            CopilotOperation::SheetStructure { sheet, .. } => {
                *sheet = self.restore_text(sheet);
            }
            CopilotOperation::SheetNote { sheet, text, .. } => {
                *sheet = self.restore_text(sheet);
                *text = self.restore_text(text);
            }
            CopilotOperation::SheetApplyRangeFormula { sheet, formula, .. } => {
                *sheet = self.restore_text(sheet);
                *formula = self.restore_text(formula);
            }
            CopilotOperation::SheetNormalizeColumn { sheet, .. }
            | CopilotOperation::SheetUnmergeFill { sheet, .. } => {
                *sheet = self.restore_text(sheet);
            }
            CopilotOperation::SheetMergeBySchema {
                source_sheets,
                target_sheet,
                header_aliases,
                deduplicate_by,
                ..
            } => {
                self.restore_vec(source_sheets);
                *target_sheet = self.restore_text(target_sheet);
                for (canon, aliases) in header_aliases {
                    *canon = self.restore_text(canon);
                    self.restore_vec(aliases);
                }
                self.restore_opt(deduplicate_by);
            }
            CopilotOperation::SheetAddSheet { name } => {
                *name = self.restore_text(name);
            }
            CopilotOperation::SheetDeleteSheet { sheet } => {
                *sheet = self.restore_text(sheet);
            }
            CopilotOperation::SheetRenameSheet { sheet, new_name } => {
                *sheet = self.restore_text(sheet);
                *new_name = self.restore_text(new_name);
            }
            CopilotOperation::SheetDefineNamedRange { name, sheet, .. } => {
                *name = self.restore_text(name);
                *sheet = self.restore_text(sheet);
            }
            CopilotOperation::SheetSetValidation {
                sheet,
                values,
                min,
                max,
                ..
            } => {
                *sheet = self.restore_text(sheet);
                self.restore_vec(values);
                self.restore_opt(min);
                self.restore_opt(max);
            }
            CopilotOperation::DocAppend { blocks }
            | CopilotOperation::DocReplaceRange { blocks, .. } => {
                self.restore_blocks(blocks);
            }
            CopilotOperation::DocReplaceParagraphs { replacements } => {
                for r in replacements {
                    r.text = self.restore_text(&r.text);
                }
            }
            CopilotOperation::DocReplaceSpan {
                search, replace, ..
            } => {
                *search = self.restore_text(search);
                *replace = self.restore_text(replace);
            }
            CopilotOperation::DocSuggestRedline {
                target_span,
                replacement,
                rationale_comment,
                author,
                ..
            } => {
                *target_span = self.restore_text(target_span);
                *replacement = self.restore_text(replacement);
                self.restore_opt(rationale_comment);
                self.restore_opt(author);
            }
            CopilotOperation::DocAddComment {
                target_span,
                text,
                author,
                ..
            } => {
                *target_span = self.restore_text(target_span);
                *text = self.restore_text(text);
                self.restore_opt(author);
            }
            CopilotOperation::DocFormatSpan { search, .. } => {
                if let Some(search) = search {
                    *search = self.restore_text(search);
                }
            }
            CopilotOperation::DocFormatParagraph { .. } => {}
            CopilotOperation::DocTable(op) => {
                if let Some(text) = &mut op.text {
                    *text = self.restore_text(text);
                }
                if let Some(paragraphs) = &mut op.paragraphs {
                    for paragraph in paragraphs {
                        *paragraph = self.restore_text(paragraph);
                    }
                }
                if let Some(cells) = &mut op.cells {
                    for row in cells {
                        for cell in row {
                            *cell = self.restore_text(cell);
                        }
                    }
                }
            }
            CopilotOperation::DocTablePatchRows { rows, .. } => {
                for row in rows {
                    for cell in row {
                        *cell = self.restore_text(cell);
                    }
                }
            }
            CopilotOperation::HwpFillTemplateFields { fields } => {
                for (_, val) in fields {
                    *val = self.restore_text(val);
                }
            }
            CopilotOperation::DocUpdateHeaderFooter { text, .. }
            | CopilotOperation::DocAddFootnote { text, .. } => {
                *text = self.restore_text(text);
            }
            CopilotOperation::SlideAdd {
                title,
                bullets,
                notes,
                elements,
                ..
            } => {
                *title = self.restore_text(title);
                self.restore_vec(bullets);
                *notes = self.restore_text(notes);
                if let Some(els) = elements {
                    for el in els {
                        self.restore_slide_el(el);
                    }
                }
            }
            CopilotOperation::SlideUpdate {
                title,
                bullets,
                notes,
                elements,
                ..
            } => {
                self.restore_opt(title);
                if let Some(bs) = bullets {
                    self.restore_vec(bs);
                }
                self.restore_opt(notes);
                if let Some(els) = elements {
                    for el in els {
                        self.restore_slide_el(el);
                    }
                }
            }
            CopilotOperation::SlideAddElement { element, .. } => {
                self.restore_slide_el(element);
            }
            CopilotOperation::SlideDelete { .. }
            | CopilotOperation::SlideReorder { .. }
            | CopilotOperation::SlideDeleteElement { .. }
            | CopilotOperation::SlideSetThemeBackground { .. } => {}
            CopilotOperation::SlideUpdateElement { text, .. } => {
                self.restore_opt(text);
            }
            CopilotOperation::SlideUpdateTableCell { text, .. } => {
                *text = self.restore_text(text);
            }
            CopilotOperation::BaseAddField { name, options, .. } => {
                *name = self.restore_text(name);
                self.restore_vec(options);
            }
            CopilotOperation::BaseAddRecords { records } => {
                for row in records {
                    for (k, v) in row {
                        *k = self.restore_text(k);
                        *v = self.restore_text(v);
                    }
                }
            }
            CopilotOperation::BaseUpdateRecords { updates } => {
                for (_, row) in updates {
                    for (k, v) in row {
                        *k = self.restore_text(k);
                        *v = self.restore_text(v);
                    }
                }
            }
            CopilotOperation::BaseDeleteRecords { table, .. } => {
                self.restore_opt(table);
            }
            CopilotOperation::BaseSetView {
                filter_field,
                filter_value,
                sort_field,
                group_field,
                ..
            } => {
                self.restore_opt(filter_field);
                self.restore_opt(filter_value);
                self.restore_opt(sort_field);
                self.restore_opt(group_field);
            }
            CopilotOperation::BoardAddGraph { nodes, edges, .. } => {
                for BoardGraphNode { text, .. } in nodes {
                    *text = self.restore_text(text);
                }
                for BoardGraphEdge { label, .. } in edges {
                    self.restore_opt(label);
                }
            }
            CopilotOperation::BoardUpdateNode { text, .. } => {
                self.restore_opt(text);
            }
            CopilotOperation::BoardDeleteNode { .. } => {}
            CopilotOperation::PdfMarkup { text, .. } => {
                *text = self.restore_text(text);
            }
            CopilotOperation::PdfStamp { text } | CopilotOperation::PdfWatermark { text } => {
                *text = self.restore_text(text);
            }
            CopilotOperation::PdfFillFormField { field_name, value } => {
                *field_name = self.restore_text(field_name);
                *value = self.restore_text(value);
            }
            CopilotOperation::PdfRotate { .. }
            | CopilotOperation::PdfRedactRegion { .. }
            | CopilotOperation::DocScrubPii => {}
        }
    }

    fn restore_opt(&self, val: &mut Option<String>) {
        if let Some(s) = val {
            *s = self.restore_text(s);
        }
    }

    fn restore_vec(&self, list: &mut [String]) {
        for s in list {
            *s = self.restore_text(s);
        }
    }

    fn restore_blocks(&self, blocks: &mut [DocBlock]) {
        for b in blocks {
            match b {
                DocBlock::Heading { text, .. } | DocBlock::Paragraph { text } => {
                    *text = self.restore_text(text);
                }
                DocBlock::List { items, .. } => self.restore_vec(items),
                DocBlock::Table { rows, .. } => {
                    for row in rows {
                        self.restore_vec(row);
                    }
                }
            }
        }
    }

    fn restore_slide_el(&self, el: &mut SlideElementSpec) {
        self.restore_opt(&mut el.text);
        self.restore_opt(&mut el.title);
        self.restore_opt(&mut el.alt);
        if let Some(rows) = &mut el.rows {
            for row in rows {
                self.restore_vec(row);
            }
        }
        if let Some(cats) = &mut el.categories {
            self.restore_vec(cats);
        }
        if let Some(series) = &mut el.series {
            for s in series {
                s.name = self.restore_text(&s.name);
            }
        }
    }

    pub fn restore_response(&self, resp: &mut CopilotRunResponse) {
        if !self.has_entries() {
            return;
        }
        resp.reply = self.restore_text(&resp.reply);
        resp.reasoning = self.restore_text(&resp.reasoning);
        for loc in &mut resp.locations {
            let CopilotLocation { label, sheet, .. } = loc;
            *label = self.restore_text(label);
            self.restore_opt(sheet);
        }
        for tc in &mut resp.tool_calls {
            match tc {
                CopilotToolCall::ReadDocBlocks { .. }
                | CopilotToolCall::ReadHwpOutline { .. }
                | CopilotToolCall::ReadHwpTableRows { .. }
                | CopilotToolCall::ReadHwpFields { .. }
                | CopilotToolCall::VerifyDocNumbers { .. }
                | CopilotToolCall::ReadSlides { .. } => {}
                CopilotToolCall::ReadSheetRange { sheet, .. }
                | CopilotToolCall::TraceSheetDependencies { sheet, .. }
                | CopilotToolCall::TraceSheetPrecedents { sheet, .. }
                | CopilotToolCall::DetectSheetAnomalies { sheet, .. } => {
                    self.restore_opt(sheet);
                }
                CopilotToolCall::FindSheetCells { sheet, query, .. } => {
                    self.restore_opt(sheet);
                    *query = self.restore_text(query);
                }
                CopilotToolCall::SearchPdfPages { query, .. } => {
                    *query = self.restore_text(query);
                }
                CopilotToolCall::ReadBaseRecords { query, .. } => {
                    self.restore_opt(query);
                }
                CopilotToolCall::McpCall {
                    name,
                    arguments_json,
                    ..
                } => {
                    *name = self.restore_text(name);
                    if let Ok(StrictJsonValue::Object(mut entries)) =
                        StrictJsonValue::parse(arguments_json)
                    {
                        self.restore_json_entries(&mut entries);
                        *arguments_json = StrictJsonValue::Object(entries).to_json_string();
                    }
                }
            }
        }
        for op in &mut resp.operations {
            self.restore_operation(op);
        }
    }
}

/// 스트림 조각 경계에서 `[PII_EMAIL_1]`이 반으로 잘려 들어와도 닫는 `]`가 올 때까지 보류한 뒤 원문으로 복원해 흘린다.
#[derive(Default)]
pub struct StreamingPiiRestorer {
    pending: String,
}

impl StreamingPiiRestorer {
    pub fn push(&mut self, vault: &PiiVault, chunk: &str) -> String {
        if !vault.has_entries() {
            return chunk.to_string();
        }
        self.pending.push_str(chunk);
        let hold_from = find_dangling_pii_prefix(&self.pending);
        let ready = self.pending[..hold_from].to_string();
        self.pending.drain(..hold_from);
        vault.restore_text(&ready)
    }

    pub fn flush(&mut self, vault: &PiiVault) -> String {
        if self.pending.is_empty() {
            return String::new();
        }
        let rest = std::mem::take(&mut self.pending);
        vault.restore_text(&rest)
    }
}

fn find_dangling_pii_prefix(s: &str) -> usize {
    const PREFIX: &[u8] = b"[PII_";
    let bytes = s.as_bytes();
    let tail_start = bytes.len().saturating_sub(28);
    for i in (tail_start..bytes.len()).rev() {
        if bytes[i] != b'[' {
            continue;
        }
        let rem = &bytes[i..];
        if rem.contains(&b']') {
            return bytes.len();
        }
        let prefix_check_len = rem.len().min(PREFIX.len());
        if rem[..prefix_check_len] == PREFIX[..prefix_check_len]
            && rem
                .iter()
                .skip(1)
                .all(|b| b.is_ascii_uppercase() || b.is_ascii_digit() || *b == b'_')
        {
            return i;
        }
        break;
    }
    bytes.len()
}

/// `bytes[start..]`가 `[PII_<UPPER>_<DIGITS>]`면 `(번호, 닫는 대괄호 다음 인덱스)`를 돌려준다.
fn parse_pii_token_number(bytes: &[u8], start: usize) -> Option<(usize, usize)> {
    if start + 8 > bytes.len() || &bytes[start..start + 5] != b"[PII_" {
        return None;
    }
    let mut p = start + 5;
    let tag_start = p;
    while p < bytes.len() && bytes[p].is_ascii_uppercase() && p - tag_start <= 8 {
        p += 1;
    }
    if p == tag_start || p >= bytes.len() || bytes[p] != b'_' {
        return None;
    }
    p += 1;
    let num_start = p;
    while p < bytes.len() && bytes[p].is_ascii_digit() && p - num_start <= 8 {
        p += 1;
    }
    if p == num_start || p >= bytes.len() || bytes[p] != b']' {
        return None;
    }
    let num_str = std::str::from_utf8(&bytes[num_start..p]).ok()?;
    let num = num_str.parse::<usize>().ok()?;
    Some((num, p + 1))
}

fn scan_pii_with<F: FnMut(usize, usize, PiiKind)>(text: &str, mut on_match: F) {
    let bytes = text.as_bytes();
    let mut idx = 0usize;
    let mut email_failed_until = if bytes.contains(&b'@') {
        0
    } else {
        bytes.len()
    };

    while idx < bytes.len() {
        // 이미 치환된 `[PII_...]` 자리표시자는 건너뛴다.
        if bytes[idx] == b'[' {
            if let Some((_, end)) = parse_pii_token_number(bytes, idx) {
                idx = end;
                continue;
            }
        }
        let b = bytes[idx];
        let flags = PII_START_LUT[b as usize];
        if flags == 0 {
            idx += 1;
            continue;
        }
        if (flags & 0x02) != 0 && idx >= email_failed_until {
            match DocumentSecurityAuditor::scan_email_at(text, idx) {
                EmailScanOutcome::Matched(len) => {
                    on_match(idx, idx + len, PiiKind::Email);
                    idx += len;
                    continue;
                }
                EmailScanOutcome::Failed(skip_until) => {
                    email_failed_until = skip_until;
                }
            }
        }
        if (flags & 0x01) != 0 {
            if let Some((len, _)) = DocumentSecurityAuditor::match_resident_id_at(bytes, idx) {
                on_match(idx, idx + len, PiiKind::ResidentId);
                idx += len;
                continue;
            }
            if let Some((len, _)) = DocumentSecurityAuditor::match_phone_at(bytes, idx) {
                on_match(idx, idx + len, PiiKind::Phone);
                idx += len;
                continue;
            }
            if let Some((len, id_kind)) = match_identifier_kind_at(bytes, idx) {
                on_match(idx, idx + len, PiiKind::Identifier(id_kind));
                idx += len;
                continue;
            }
        }
        if b >= 0x80 {
            if let Some(len) = match_korean_address_at(text, idx) {
                on_match(idx, idx + len, PiiKind::Identifier(IdentifierKind::Address));
                idx += len;
                continue;
            }
            let step = text[idx..].chars().next().map_or(1, char::len_utf8);
            idx += step;
        } else {
            idx += 1;
        }
    }
}

/// Fast single-pass O(N) pre-send PII summary scanner reusing `PII_START_LUT` with zero regexes
/// and zero span allocations.
pub fn scan_pii_summary(text: &str) -> PiiSummary {
    let mut summary = PiiSummary::default();
    if text.is_empty() {
        return summary;
    }
    scan_pii_with(text, |_, _, kind| summary.record_kind(kind));
    summary
}

/// Bounded Fail-Closed wrapper around [`scan_pii_summary`] rejecting inputs exceeding
/// [`MAX_PII_SUMMARY_INPUT_BYTES`].
pub fn scan_pii_summary_bounded(text: &str) -> Result<PiiSummary, ConsorsOfficeError> {
    if text.len() > MAX_PII_SUMMARY_INPUT_BYTES {
        return Err(ConsorsOfficeError::PayloadTooLarge {
            actual: text.len(),
            max: MAX_PII_SUMMARY_INPUT_BYTES,
        });
    }
    Ok(scan_pii_summary(text))
}

fn scan_pii_spans(text: &str) -> Vec<(usize, usize, PiiKind)> {
    let mut spans = Vec::new();
    scan_pii_with(text, |start, end, kind| spans.push((start, end, kind)));
    spans
}

/// Replaces `needle` inside a sparse cell entry labeled with `coord` (`A1: needle` or `A1=needle`)
/// on a single line without touching unrelated coordinates (e.g. `A1010:`) or numbers (e.g. `2010`).
fn replace_scoped_coord_entry(line: &str, coord_upper: &str, needle: &str, tok: &str) -> String {
    let bytes = line.as_bytes();
    let coord_bytes = coord_upper.as_bytes();
    if coord_bytes.is_empty() || needle.is_empty() || bytes.len() < coord_bytes.len() + 1 {
        return line.to_string();
    }
    let mut i = 0usize;
    while i + coord_bytes.len() <= bytes.len() {
        let left_ok = i == 0 || !bytes[i - 1].is_ascii_alphanumeric();
        let matched = left_ok
            && bytes[i..i + coord_bytes.len()]
                .iter()
                .zip(coord_bytes.iter())
                .all(|(a, b)| a.to_ascii_uppercase() == *b);
        if matched {
            let after_coord = i + coord_bytes.len();
            if after_coord < bytes.len() && matches!(bytes[after_coord], b':' | b'=') {
                let mut val_start = after_coord + 1;
                while val_start < bytes.len() && bytes[val_start] == b' ' {
                    val_start += 1;
                }
                let mut val_end = val_start;
                while val_end < bytes.len()
                    && !matches!(bytes[val_end], b'|' | b'\t' | b'\r' | b'\n')
                {
                    val_end += 1;
                }
                let seg = &line[val_start..val_end];
                if seg.trim() == needle {
                    let trimmed_start = val_start + (seg.len() - seg.trim_start().len());
                    let trimmed_end = trimmed_start + needle.len();
                    if trimmed_end <= line.len() && &line[trimmed_start..trimmed_end] == needle {
                        let mut out = String::with_capacity(line.len() + tok.len());
                        out.push_str(&line[..trimmed_start]);
                        out.push_str(tok);
                        out.push_str(&line[trimmed_end..]);
                        return out;
                    }
                }
            }
        }
        i += 1;
    }
    line.to_string()
}

#[cfg(test)]
mod tests {
    use super::PiiVault;

    #[test]
    fn redacted_count_tracks_all_redacted_spans_and_restores_originals() {
        let mut vault = PiiVault::new();
        assert_eq!(vault.redacted_count(), 0);
        let redacted = vault.redact_text(
            "담당자 kim@example.com, 연락처 010-1234-5678, 재확인 kim@example.com 입니다.",
        );
        assert!(!redacted.contains("kim@example.com"));
        assert!(!redacted.contains("010-1234-5678"));
        assert_eq!(vault.redacted_count(), 3);
        let restored = vault.restore_text(&redacted);
        assert_eq!(
            restored,
            "담당자 kim@example.com, 연락처 010-1234-5678, 재확인 kim@example.com 입니다."
        );
    }

    #[test]
    fn restore_operation_restores_sheet_names_in_vector_ops() {
        use super::CopilotOperation;

        let mut vault = PiiVault::new();
        let redacted_sheet = vault.redact_text("고객_kim@example.com");
        let redacted_src = vault.redact_text("원본_010-1234-5678");
        let redacted_target = vault.redact_text("통합_kim@example.com");
        let redacted_formula = vault.redact_text("=IF(A1=\"kim@example.com\",1,0)");

        let mut formula_op = CopilotOperation::SheetApplyRangeFormula {
            sheet: redacted_sheet.clone(),
            range: "B1:B10".to_string(),
            formula: redacted_formula,
            visible_rows_only: None,
            compare_column: None,
        };
        vault.restore_operation(&mut formula_op);
        match formula_op {
            CopilotOperation::SheetApplyRangeFormula { sheet, formula, .. } => {
                assert_eq!(sheet, "고객_kim@example.com");
                assert_eq!(formula, "=IF(A1=\"kim@example.com\",1,0)");
            }
            _ => unreachable!(),
        }

        let mut norm_op = CopilotOperation::SheetNormalizeColumn {
            sheet: redacted_sheet,
            range: "A2:A10".to_string(),
            normalizer: "trim_whitespace".to_string(),
            locale: None,
            target_unit: None,
            visible_rows_only: None,
            compare_column: None,
        };
        vault.restore_operation(&mut norm_op);
        match norm_op {
            CopilotOperation::SheetNormalizeColumn { sheet, .. } => {
                assert_eq!(sheet, "고객_kim@example.com");
            }
            _ => unreachable!(),
        }

        let mut merge_op = CopilotOperation::SheetMergeBySchema {
            source_sheets: vec![redacted_src, "Q2".to_string()],
            target_sheet: redacted_target,
            header_aliases: vec![],
            deduplicate_by: None,
            include_source_col: true,
        };
        vault.restore_operation(&mut merge_op);
        match merge_op {
            CopilotOperation::SheetMergeBySchema {
                source_sheets,
                target_sheet,
                ..
            } => {
                assert_eq!(source_sheets, vec!["원본_010-1234-5678", "Q2"]);
                assert_eq!(target_sheet, "통합_kim@example.com");
            }
            _ => unreachable!(),
        }
    }

    #[test]
    fn scan_pii_summary_classifies_all_categories_and_ipc_multiplexes_bounded() {
        use super::{
            scan_pii_summary, scan_pii_summary_bounded, PiiSummary, MAX_PII_SUMMARY_INPUT_BYTES,
        };
        let sample = "주민 880101-1234567 전화 010-9876-5432 메일 kim@example.com \
                      카드 1234-5678-9012-3456 계좌 110-123-456789 여권 M12345678 \
                      면허 11-12-345678-90 사업자 123-45-67890 일자 2026-12-29";
        let summary = scan_pii_summary(sample);
        assert_eq!(
            summary,
            PiiSummary {
                rrn: 1,
                phone: 1,
                email: 1,
                card: 1,
                account: 1,
                passport: 1,
                driver_license: 1,
                biz_no: 1,
                address: 0,
                total: 8,
            }
        );

        let mut vault = PiiVault::new();
        let _ = vault.redact_text(sample);
        assert_eq!(vault.redacted_summary(), summary);

        // Fail-Closed on over-budget input
        let huge = "a".repeat(MAX_PII_SUMMARY_INPUT_BYTES + 1);
        assert!(scan_pii_summary_bounded(&huge).is_err());

        // Multiplexed via existing run_smart_assistant IPC (copilot_scan_pii)
        let payload = format!(
            r#"{{"action":"copilot_scan_pii","text":"{}"}}"#,
            sample.replace('"', "\\\"")
        );
        let res = crate::ConsorsOfficeIpcRouter::dispatch("run_smart_assistant", &payload).unwrap();
        let v: serde_json::Value = serde_json::from_str(&res).unwrap();
        assert_eq!(v["status"], "ok");
        assert_eq!(v["summary"]["rrn"], 1);
        assert_eq!(v["summary"]["phone"], 1);
        assert_eq!(v["summary"]["email"], 1);
        assert_eq!(v["summary"]["card"], 1);
        assert_eq!(v["summary"]["account"], 1);
        assert_eq!(v["summary"]["passport"], 1);
        assert_eq!(v["summary"]["driverLicense"], 1);
        assert_eq!(v["summary"]["bizNo"], 1);
        assert_eq!(v["summary"]["total"], 8);
    }

    #[test]
    fn redact_sheet_split_cells_scopes_replacement_without_corrupting_unrelated_numbers_or_coords()
    {
        use super::super::context::{SheetCellInput, SheetContext};
        let sheet = SheetContext {
            name: "Sheet1".to_string(),
            used_range: Some("A1:D2".to_string()),
            cells: vec![
                SheetCellInput {
                    coord: "A1".to_string(),
                    raw: "010".to_string(),
                    value: "010".to_string(),
                },
                SheetCellInput {
                    coord: "B1".to_string(),
                    raw: "1234".to_string(),
                    value: "1234".to_string(),
                },
                SheetCellInput {
                    coord: "C1".to_string(),
                    raw: "5678".to_string(),
                    value: "5678".to_string(),
                },
                SheetCellInput {
                    coord: "A1010".to_string(),
                    raw: "2010".to_string(),
                    value: "2010".to_string(),
                },
            ],
            ..SheetContext::default()
        };
        let mut vault = PiiVault::new();
        let sparse = "  A1: 010\n  B1: 1234\n  C1: 5678\n  A1010: 2010\n  D2: 2010";
        let redacted_sparse = vault.redact_sheet_split_cells(&sheet, sparse);
        assert!(redacted_sparse.contains("A1010: 2010"), "{redacted_sparse}");
        assert!(redacted_sparse.contains("D2: 2010"), "{redacted_sparse}");
        assert!(!redacted_sparse.contains("A1: 010"), "{redacted_sparse}");
        assert!(redacted_sparse.contains("[PII_PHONE_"), "{redacted_sparse}");

        let mut vault2 = PiiVault::new();
        let tsv = "  [1] 010\t1234\t5678\n  [2] 2010\t010\t9999";
        let redacted_tsv = vault2.redact_sheet_split_cells(&sheet, tsv);
        assert!(
            redacted_tsv.contains("[2] 2010\t010\t9999"),
            "{redacted_tsv}"
        );
        assert!(!redacted_tsv.contains("[1] 010\t"), "{redacted_tsv}");
    }
}
