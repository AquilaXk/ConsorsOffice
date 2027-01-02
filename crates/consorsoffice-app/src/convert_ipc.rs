use consorsoffice_formats::sheet_engine::{EvaluatedCellValue, PackedCellCoordinate, SheetEngine};
use consorsoffice_formats::{
    ConsorsOfficeError, DocumentFormat, FormatDetector, StrictJsonValue, UniversalDocumentModel,
    UniversalFormatConverter, XlsxCachedValue, XlsxFormulaCache,
};
use std::fmt::Write as _;

use crate::convert_hwp::{write_hwp, written_compatibility, ShellWriters};
use crate::convert_password::{
    accepts_loss, encrypt_for_format, format_supports_open_password, open_password,
    password_lost_with_open_password, save_password, REFUSED_PASSWORD_LOSS,
};
use crate::convert_structured::{
    encode_structured, encode_target, parse_structured_content, StructuredContent,
};
use crate::convert_summary::{model_summary, structured_summary, OutputSummary};
use crate::ConsorsOfficeIpcRouter;

/// Evaluates every formula cell XLSX output will contain with the sheet engine, so the written
/// workbook carries real cached values (`<v>`) instead of placeholders. Error results are left
/// uncached; the workbook's `fullCalcOnLoad` makes consumers recompute them. So are the formulas a
/// slow workbook did not get to in time (`MAX_SAVE_EVAL_TIME`).
pub(crate) fn compute_xlsx_formula_cache(model: &UniversalDocumentModel) -> XlsxFormulaCache {
    let mut cache = XlsxFormulaCache::new();
    let cells = model.effective_sheet_cells();
    if !cells.iter().any(|(_, _, raw)| raw.starts_with('=')) {
        return cache;
    }
    let sheet_name = if model.title.trim().is_empty() {
        "문서"
    } else {
        model.title.as_str()
    };
    let mut engine = SheetEngine::new(sheet_name);
    for (row, col, raw) in &cells {
        if let Ok(coord) = PackedCellCoordinate::new(*row, *col) {
            let _ = engine.set_cell(&coord.to_a1(), raw.clone());
        }
    }
    // A formula the pass did not reach in time is written with no cached value: the file's own
    // recalculation on open (`fullCalcOnLoad`, the always-calculate flag of an XLS formula, the
    // missing value of an ODS cell) supplies it.
    let (results, _) = engine.recalculate_all_within(Some(crate::eval_limit::save_eval_time()));
    for (row, col, raw) in &cells {
        if !raw.starts_with('=') {
            continue;
        }
        let Ok(coord) = PackedCellCoordinate::new(*row, *col) else {
            continue;
        };
        let cached = match results.get(&coord) {
            Some(EvaluatedCellValue::Number(n)) if n.is_finite() => XlsxCachedValue::Number(*n),
            Some(EvaluatedCellValue::Text(s)) => XlsxCachedValue::Text(s.clone()),
            Some(EvaluatedCellValue::Boolean(b)) => XlsxCachedValue::Boolean(*b),
            _ => continue,
        };
        cache.insert((*row, *col), cached);
    }
    cache
}

/// Collects the line-oriented legacy markup into model parts.
#[derive(Default)]
struct LegacyBodyAccumulator {
    paragraphs: Vec<String>,
    tables: Vec<Vec<Vec<String>>>,
    current_table: Vec<Vec<String>>,
    sheet_cells: Vec<(u32, u32, String)>,
    slides: Vec<(String, Vec<String>, String)>,
    official_agency: Option<String>,
}

impl LegacyBodyAccumulator {
    fn apply_line(&mut self, line: &str, title: &str) {
        if let Some(agency) = line.strip_prefix("[[AGENCY]]\t") {
            if !agency.trim().is_empty() {
                self.official_agency = Some(agency.trim().to_string());
            }
        } else if line == "[[TABLE_NEW]]" {
            if !self.current_table.is_empty() {
                self.tables.push(std::mem::take(&mut self.current_table));
            }
        } else if let Some(row_str) = line.strip_prefix("[[TABLE_ROW]]\t") {
            self.current_table
                .push(row_str.split('\t').map(|c| c.trim().to_string()).collect());
        } else if let Some(cell_str) = line.strip_prefix("[[SHEET_CELL]]\t") {
            self.push_indexed_cell(cell_str);
        } else if let Some(a1_str) = line.strip_prefix("[[SHEET_A1]]\t") {
            self.push_a1_cell(a1_str);
        } else if let Some(slide_str) = line.strip_prefix("[[SLIDE]]\t") {
            self.slides.push(Self::parse_slide(slide_str, title));
        } else {
            self.paragraphs.push(line.to_string());
        }
    }

    fn push_indexed_cell(&mut self, cell_str: &str) {
        let mut cols = cell_str.splitn(3, '\t');
        if let (Some(r_s), Some(c_s), Some(v_s)) = (cols.next(), cols.next(), cols.next()) {
            if let (Ok(r), Ok(c)) = (r_s.trim().parse::<u32>(), c_s.trim().parse::<u32>()) {
                self.sheet_cells.push((r, c, v_s.to_string()));
            }
        }
    }

    fn push_a1_cell(&mut self, a1_str: &str) {
        let Some((a1, v_s)) = a1_str.split_once('\t') else {
            return;
        };
        if let Ok(coord) = PackedCellCoordinate::parse_a1(a1.trim()) {
            self.sheet_cells
                .push((coord.row(), coord.col(), v_s.to_string()));
        }
    }

    fn parse_slide(slide_str: &str, title: &str) -> (String, Vec<String>, String) {
        let mut cols = slide_str.splitn(3, '\t');
        let s_title = cols.next().unwrap_or(title).trim().to_string();
        let bullets: Vec<String> = cols
            .next()
            .unwrap_or("")
            .split(";;")
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToString::to_string)
            .collect();
        let notes = cols.next().unwrap_or("").trim().to_string();
        (s_title, bullets, notes)
    }

    fn into_model(mut self, title: &str) -> UniversalDocumentModel {
        if !self.current_table.is_empty() {
            self.tables.push(std::mem::take(&mut self.current_table));
        }
        if self.paragraphs.is_empty() && !self.sheet_cells.is_empty() {
            self.paragraphs = self.sheet_cells.iter().map(|(_, _, v)| v.clone()).collect();
        }
        if self.paragraphs.is_empty() {
            for (s_t, bullets, notes) in &self.slides {
                if !s_t.is_empty() {
                    self.paragraphs.push(s_t.clone());
                }
                self.paragraphs.extend(bullets.iter().cloned());
                if !notes.is_empty() {
                    self.paragraphs.push(notes.clone());
                }
            }
        }
        if self.paragraphs.is_empty() {
            self.paragraphs.push(title.to_string());
        }
        UniversalDocumentModel {
            title: title.to_string(),
            paragraphs: self.paragraphs,
            tables: self.tables,
            sheet_cells: self.sheet_cells,
            slides: self.slides,
            official_agency: self.official_agency,
        }
    }
}

struct ParsedConvertRequest {
    structured: Option<StructuredContent>,
    warnings: Vec<String>,
    accept_loss: bool,
    for_save: bool,
    open_pw_owned: Option<String>,
    src_owned: String,
    dst_owned: String,
    title_owned: String,
    body_owned: String,
}

enum ConvertRequestOutcome {
    Request(Box<ParsedConvertRequest>),
    Response(String),
}

enum ConversionEncodeOutcome {
    Refused(String),
    Encoded {
        source_len: usize,
        dst_bytes: Vec<u8>,
        summary: Option<OutputSummary>,
    },
}

fn is_shell_hwp_target(dst_fmt: DocumentFormat, writers: ShellWriters<'_>) -> bool {
    dst_fmt == DocumentFormat::Hwp || (dst_fmt == DocumentFormat::Hwt && writers.hwp.is_some())
}

impl ConsorsOfficeIpcRouter {
    pub(crate) fn handle_convert_document_format(
        payload: &str,
        writers: ShellWriters<'_>,
    ) -> Result<String, ConsorsOfficeError> {
        let trimmed = payload.strip_prefix('\u{FEFF}').unwrap_or(payload).trim();
        let ParsedConvertRequest {
            mut structured,
            mut warnings,
            accept_loss,
            for_save,
            open_pw_owned,
            src_owned,
            dst_owned,
            title_owned,
            body_owned,
        } = match Self::parse_convert_request(payload, trimmed, writers)? {
            ConvertRequestOutcome::Request(parsed) => *parsed,
            ConvertRequestOutcome::Response(response) => return Ok(response),
        };

        let src_ext = src_owned.as_str();
        let dst_ext = dst_owned.as_str();
        let body = body_owned.as_str();
        let title = if title_owned.is_empty() {
            "변환_문서"
        } else {
            title_owned.as_str()
        };
        Self::apply_conversion_title(&mut structured, title);

        let (src_fmt, dst_fmt) = Self::parse_conversion_formats(src_ext, dst_ext)?;

        // A source format that is not written in full (.pages) without sourceBase64 uses DOCX as the
        // size baseline.
        let size_fmt = if src_fmt.is_experimental_write() {
            DocumentFormat::Docx
        } else {
            src_fmt
        };
        // `sourceBytes` is the size of the document in its source format. When that is the target
        // format (an ordinary save) the encode that makes the output already is that size, so the
        // document is not encoded a second time.
        let open_pw = open_pw_owned.as_deref();
        let outcome = if let Some(content) = &structured {
            Self::encode_structured_conversion(
                content,
                src_fmt,
                dst_fmt,
                size_fmt,
                dst_ext,
                title,
                writers,
                for_save,
                accept_loss,
                open_pw,
                &mut warnings,
            )?
        } else {
            Self::encode_legacy_conversion(
                body,
                title,
                dst_fmt,
                size_fmt,
                writers,
                for_save,
                accept_loss,
                open_pw,
            )?
        };
        let (source_len, mut dst_bytes, summary) = match outcome {
            ConversionEncodeOutcome::Refused(message) => return Ok(message),
            ConversionEncodeOutcome::Encoded {
                source_len,
                dst_bytes,
                summary,
            } => (source_len, dst_bytes, summary),
        };
        let mut encrypted_pw: Option<&str> = None;
        if let Some(pw) = open_pw {
            if format_supports_open_password(dst_fmt) {
                dst_bytes = encrypt_for_format(dst_fmt, &dst_bytes, pw)?;
                encrypted_pw = Some(pw);
            } else {
                warnings.push(format!(
                    "대상 형식(.{})은 열기 암호를 지원하지 않아 암호 없이 저장했습니다.",
                    dst_fmt.extension()
                ));
            }
        }
        if for_save {
            Self::conversion_response_for_save(SaveResponseInput {
                src_fmt,
                dst_fmt,
                source_len,
                dst_bytes: &dst_bytes,
                warnings: &warnings,
                has_shell_hwp: writers.hwp.is_some(),
                structured: structured.as_ref(),
                title,
                encrypted_pw,
            })
        } else {
            let summary = summary.expect("summary for non-save conversion");
            Self::conversion_response_with_password(
                src_fmt,
                dst_fmt,
                source_len,
                &dst_bytes,
                &warnings,
                writers.hwp.is_some(),
                &summary,
            )
        }
    }

    fn parse_convert_request(
        payload: &str,
        trimmed: &str,
        writers: ShellWriters<'_>,
    ) -> Result<ConvertRequestOutcome, ConsorsOfficeError> {
        if trimmed.starts_with('{') {
            return Self::parse_json_convert_request(trimmed, writers);
        }
        let (src_owned, dst_owned, title_owned, body_owned) =
            Self::parse_legacy_convert_payload(payload);
        Ok(ConvertRequestOutcome::Request(Box::new(
            ParsedConvertRequest {
                structured: None,
                warnings: Vec::new(),
                accept_loss: false,
                for_save: false,
                open_pw_owned: None,
                src_owned,
                dst_owned,
                title_owned,
                body_owned,
            },
        )))
    }

    fn parse_json_convert_request(
        trimmed: &str,
        writers: ShellWriters<'_>,
    ) -> Result<ConvertRequestOutcome, ConsorsOfficeError> {
        let entries = Self::parse_rpc_json_object(trimmed)?;
        let action = Self::optional_json_str(&entries, "action")?;
        if action == Some("parse_thmx") {
            return crate::convert_thmx::handle_parse_thmx(&entries)
                .map(ConvertRequestOutcome::Response);
        }
        if action == Some("render_engine_page") {
            return crate::render_engine_ipc::handle_render_engine_page(&entries, writers)
                .map(ConvertRequestOutcome::Response);
        }
        if let Some(b64) = Self::optional_json_str(&entries, "sourceBase64")? {
            return Self::handle_source_file_request(&entries, b64, writers)
                .map(ConvertRequestOutcome::Response);
        }
        if crate::readback::is_inspect_action(action) {
            return crate::readback::inspect_structured_entries(&entries)
                .map(ConvertRequestOutcome::Response);
        }
        if action == Some("encode_package") {
            return Self::encode_native_package(&entries).map(ConvertRequestOutcome::Response);
        }
        if action == Some("decode") {
            return Err(ConsorsOfficeError::InvalidArgument(
                "decode 요청에는 sourceBase64가 필요합니다.".to_string(),
            ));
        }
        let accept_loss = accepts_loss(&entries)?;
        let save_pw = save_password(&entries)?;
        let open_pw = open_password(&entries)?;
        let open_pw_owned = save_pw.or(open_pw).map(ToString::to_string);
        let for_save = matches!(
            StrictJsonValue::get_field(&entries, "forSave"),
            Some(StrictJsonValue::Bool(true))
        );
        let mut structured: Option<StructuredContent> = None;
        let mut warnings: Vec<String> = Vec::new();
        if let Some((content, parse_warnings)) = parse_structured_content(&entries)? {
            structured = Some(content);
            warnings = parse_warnings;
        }
        let src = match Self::optional_json_str(&entries, "sourceFormat")? {
            Some(s) => s,
            None => Self::optional_json_str(&entries, "source")?.unwrap_or("docx"),
        }
        .trim()
        .to_string();
        let dst = match Self::optional_json_str(&entries, "targetFormat")? {
            Some(d) => d,
            None => Self::optional_json_str(&entries, "target")?.unwrap_or("hwpx"),
        }
        .trim()
        .to_string();
        let t = Self::optional_json_str(&entries, "title")?
            .unwrap_or("")
            .trim()
            .to_string();
        let b = Self::optional_json_str(&entries, "body")?
            .unwrap_or("본문 텍스트")
            .trim()
            .to_string();
        Ok(ConvertRequestOutcome::Request(Box::new(
            ParsedConvertRequest {
                structured,
                warnings,
                accept_loss,
                for_save,
                open_pw_owned,
                src_owned: src,
                dst_owned: dst,
                title_owned: t,
                body_owned: b,
            },
        )))
    }

    fn parse_legacy_convert_payload(payload: &str) -> (String, String, String, String) {
        if let Some((first, rest)) = payload.split_once('|') {
            if let Some((s, d)) = first.split_once("->") {
                let (t, b) = rest.split_once('|').unwrap_or((rest, ""));
                (
                    s.trim().to_string(),
                    d.trim().to_string(),
                    t.trim().to_string(),
                    b.trim().to_string(),
                )
            } else if let Some((second, rest2)) = rest.split_once('|') {
                let (t, b) = rest2.split_once('|').unwrap_or((rest2, ""));
                (
                    first.trim().to_string(),
                    second.trim().to_string(),
                    t.trim().to_string(),
                    b.trim().to_string(),
                )
            } else {
                (
                    first.trim().to_string(),
                    rest.trim().to_string(),
                    "변환_문서".to_string(),
                    "본문 텍스트".to_string(),
                )
            }
        } else if let Some((s, d)) = payload.split_once("->") {
            (
                s.trim().to_string(),
                d.trim().to_string(),
                "변환_문서".to_string(),
                "본문 텍스트".to_string(),
            )
        } else {
            (
                "docx".to_string(),
                "hwpx".to_string(),
                "변환_문서".to_string(),
                "본문 텍스트".to_string(),
            )
        }
    }

    fn apply_conversion_title(structured: &mut Option<StructuredContent>, title: &str) {
        if let Some(content) = structured.as_mut() {
            match content {
                StructuredContent::Document(doc, _) => {
                    if doc.title != title {
                        doc.title = title.to_string();
                    }
                }
                StructuredContent::SlideDeck(deck, _)
                    if !title.trim().is_empty() && deck.title != title =>
                {
                    deck.title = title.to_string();
                }
                _ => {}
            }
        }
    }

    fn parse_conversion_formats(
        src_ext: &str,
        dst_ext: &str,
    ) -> Result<(DocumentFormat, DocumentFormat), ConsorsOfficeError> {
        let src_fmt = DocumentFormat::from_extension(src_ext).ok_or_else(|| {
            ConsorsOfficeError::InvalidArgument(format!("지원하지 않는 원본 포맷: {src_ext}"))
        })?;
        let dst_fmt = DocumentFormat::from_extension(dst_ext).ok_or_else(|| {
            ConsorsOfficeError::InvalidArgument(format!("지원하지 않는 대상 포맷: {dst_ext}"))
        })?;
        Ok((src_fmt, dst_fmt))
    }

    #[expect(
        clippy::too_many_arguments,
        reason = "structured conversion encoding takes the request parts explicitly"
    )]
    fn encode_structured_conversion(
        content: &StructuredContent,
        src_fmt: DocumentFormat,
        dst_fmt: DocumentFormat,
        size_fmt: DocumentFormat,
        dst_ext: &str,
        title: &str,
        writers: ShellWriters<'_>,
        for_save: bool,
        accept_loss: bool,
        open_pw: Option<&str>,
        warnings: &mut Vec<String>,
    ) -> Result<ConversionEncodeOutcome, ConsorsOfficeError> {
        if !accept_loss && password_lost_with_open_password(content, dst_fmt, open_pw.is_some()) {
            return Ok(ConversionEncodeOutcome::Refused(
                REFUSED_PASSWORD_LOSS.to_string(),
            ));
        }
        let shell_hwp = is_shell_hwp_target(dst_fmt, writers);
        let (source_len, dst_bytes) = if shell_hwp
            && matches!(size_fmt, DocumentFormat::Hwpx | DocumentFormat::Hwtx)
        {
            let hwpx = encode_structured(content, DocumentFormat::Hwpx, title, warnings)?;
            let dst_bytes = write_hwp(&hwpx, writers.hwp, writers.thumbnail)?;
            (hwpx.len(), dst_bytes)
        } else {
            let mut dst_bytes = encode_target(content, dst_fmt, src_fmt, title, writers, warnings)?;
            if dst_ext.eq_ignore_ascii_case("dotx")
                && matches!(content, StructuredContent::Document(..))
            {
                dst_bytes = consorsoffice_formats::docx_bytes_to_dotx(&dst_bytes)?;
            }
            let source_len = if for_save || size_fmt == dst_fmt {
                dst_bytes.len()
            } else {
                // Only what the target loses is reported; the source-side encode is just for its size.
                encode_structured(content, size_fmt, title, &mut Vec::new())?.len()
            };
            (source_len, dst_bytes)
        };
        let summary = if !for_save {
            Some(structured_summary(content, dst_fmt, title, shell_hwp))
        } else {
            None
        };
        Ok(ConversionEncodeOutcome::Encoded {
            source_len,
            dst_bytes,
            summary,
        })
    }

    #[expect(
        clippy::too_many_arguments,
        reason = "legacy conversion encoding takes the request parts explicitly"
    )]
    fn encode_legacy_conversion(
        body: &str,
        title: &str,
        dst_fmt: DocumentFormat,
        size_fmt: DocumentFormat,
        writers: ShellWriters<'_>,
        for_save: bool,
        accept_loss: bool,
        open_pw: Option<&str>,
    ) -> Result<ConversionEncodeOutcome, ConsorsOfficeError> {
        if !accept_loss && open_pw.is_some() && !format_supports_open_password(dst_fmt) {
            return Ok(ConversionEncodeOutcome::Refused(
                REFUSED_PASSWORD_LOSS.to_string(),
            ));
        }
        let shell_hwp = is_shell_hwp_target(dst_fmt, writers);
        let model = Self::legacy_body_model(body, title);
        let cached = [
            DocumentFormat::Xlsx,
            DocumentFormat::Ods,
            DocumentFormat::Xls,
        ];
        let formula_cache = if cached.contains(&size_fmt) || cached.contains(&dst_fmt) {
            Some(compute_xlsx_formula_cache(&model))
        } else {
            None
        };
        let encode = |format| {
            UniversalFormatConverter::encode_with_formula_cache(
                &model,
                format,
                formula_cache.as_ref(),
            )
        };
        let (source_len, dst_bytes) = if shell_hwp {
            let hwpx = UniversalFormatConverter::encode(&model, DocumentFormat::Hwpx)?;
            let dst_bytes = write_hwp(&hwpx, writers.hwp, writers.thumbnail)?;
            let source_len = if for_save || size_fmt == DocumentFormat::Hwpx {
                hwpx.len()
            } else {
                encode(size_fmt)?.len()
            };
            (source_len, dst_bytes)
        } else {
            let dst_bytes = encode(dst_fmt)?;
            let source_len = if for_save || size_fmt == dst_fmt {
                dst_bytes.len()
            } else {
                encode(size_fmt)?.len()
            };
            (source_len, dst_bytes)
        };
        let summary = if !for_save {
            Some(model_summary(&model, dst_fmt, shell_hwp))
        } else {
            None
        };
        Ok(ConversionEncodeOutcome::Encoded {
            source_len,
            dst_bytes,
            summary,
        })
    }

    /// Legacy text-markup `body` (`[[TABLE_ROW]]`, `[[SHEET_A1]]`, `[[SLIDE]]`, `[[AGENCY]]` lines).
    /// Kept for backward compatibility; the WebUI sends structured `blocks`/`sheets`/`slides`.
    fn legacy_body_model(body: &str, title: &str) -> UniversalDocumentModel {
        let mut acc = LegacyBodyAccumulator::default();
        for raw_line in body.lines() {
            let line = raw_line.trim();
            if !line.is_empty() {
                acc.apply_line(line, title);
            }
        }
        acc.into_model(title)
    }

    pub(crate) fn conversion_response_with_password(
        src_fmt: DocumentFormat,
        dst_fmt: DocumentFormat,
        source_len: usize,
        dst_bytes: &[u8],
        warnings: &[String],
        has_shell_hwp: bool,
        summary: &OutputSummary,
    ) -> Result<String, ConsorsOfficeError> {
        Ok(Self::format_conversion_json(ConversionSummary {
            src_fmt,
            dst_fmt,
            // The bytes were just written by this encoder for `dst_fmt`, so the decoder's
            // extension-hinted detection would return the same format.
            detected_dst: dst_fmt,
            source_len,
            dst_bytes,
            warnings,
            has_shell_hwp,
            paragraph_count: summary.paragraph_count,
            table_count: summary.table_count,
            title: &summary.title,
        }))
    }

    fn conversion_response_for_save(
        input: SaveResponseInput<'_>,
    ) -> Result<String, ConsorsOfficeError> {
        // The encrypted bytes just came from `encrypt_for_format(input.dst_fmt, ..)`, so the
        // container format is already known. Decrypting here only to detect it would run the
        // 100k-iteration PBKDF2 again on every password-protected save.
        let detected_dst = if input.encrypted_pw.is_some() {
            input.dst_fmt
        } else {
            FormatDetector::detect(input.dst_bytes, Some(input.dst_fmt.extension()))
                .unwrap_or(input.dst_fmt)
        };
        let (paragraph_count, table_count) = match input.structured {
            Some(StructuredContent::Document(doc, _)) => {
                let mut p = 0;
                let mut t = 0;
                for b in &doc.blocks {
                    match b {
                        consorsoffice_formats::RichBlock::Paragraph(_) => p += 1,
                        consorsoffice_formats::RichBlock::Table(_) => t += 1,
                        _ => {}
                    }
                }
                (p, t)
            }
            _ => (0, 0),
        };
        Ok(Self::format_conversion_json(ConversionSummary {
            src_fmt: input.src_fmt,
            dst_fmt: input.dst_fmt,
            detected_dst,
            source_len: input.source_len,
            dst_bytes: input.dst_bytes,
            warnings: input.warnings,
            has_shell_hwp: input.has_shell_hwp,
            paragraph_count,
            table_count,
            title: input.title,
        }))
    }

    fn format_conversion_json(s: ConversionSummary<'_>) -> String {
        let (compatibility, specification) = written_compatibility(s.dst_fmt, s.has_shell_hwp);
        let warnings_len: usize = s.warnings.iter().map(|w| w.len() + 3).sum();
        let mut out = String::with_capacity(
            s.dst_bytes.len().div_ceil(3) * 4 + 512 + s.title.len() + warnings_len,
        );
        out.push_str("{\"sourceFormat\":\"");
        out.push_str(s.src_fmt.extension());
        out.push_str("\",\"targetFormat\":\"");
        out.push_str(s.dst_fmt.extension());
        let _ = write!(
            out,
            "\",\"sourceBytes\":{},\"outputBytes\":{},\"targetBytes\":{},\"detectedTarget\":\"",
            s.source_len,
            s.dst_bytes.len(),
            s.dst_bytes.len()
        );
        out.push_str(s.detected_dst.extension());
        out.push_str("\",\"containerFamily\":\"");
        out.push_str(s.dst_fmt.container_family().as_str());
        out.push_str("\",\"specification\":\"");
        out.push_str(specification);
        out.push_str("\",\"compatibility\":\"");
        out.push_str(compatibility.as_str());
        out.push_str("\",\"compatibilityWarning\":");
        match compatibility.warning() {
            Some(w) => {
                out.push('"');
                Self::escape_json_into(&mut out, w);
                out.push('"');
            }
            None => out.push_str("null"),
        }
        let _ = write!(
            out,
            ",\"paragraphCount\":{},\"tableCount\":{},\"title\":\"",
            s.paragraph_count, s.table_count
        );
        Self::escape_json_into(&mut out, s.title);
        out.push_str("\",\"convertedBase64\":\"");
        consorsoffice_formats::base64_codec::encode_into(s.dst_bytes, &mut out);
        out.push_str("\",\"warnings\":[");
        for (i, w) in s.warnings.iter().enumerate() {
            if i > 0 {
                out.push(',');
            }
            out.push('"');
            Self::escape_json_into(&mut out, w);
            out.push('"');
        }
        out.push_str("],\"status\":\"OK\"}");
        out
    }
}

struct SaveResponseInput<'a> {
    src_fmt: DocumentFormat,
    dst_fmt: DocumentFormat,
    source_len: usize,
    dst_bytes: &'a [u8],
    warnings: &'a [String],
    has_shell_hwp: bool,
    structured: Option<&'a StructuredContent>,
    title: &'a str,
    encrypted_pw: Option<&'a str>,
}

struct ConversionSummary<'a> {
    src_fmt: DocumentFormat,
    dst_fmt: DocumentFormat,
    detected_dst: DocumentFormat,
    source_len: usize,
    dst_bytes: &'a [u8],
    warnings: &'a [String],
    has_shell_hwp: bool,
    paragraph_count: usize,
    table_count: usize,
    title: &'a str,
}

#[cfg(test)]
mod tests {
    use super::*;
    use consorsoffice_formats::{ZipArchiveCodec, ZipSecurityPolicy};

    fn json_str_field<'a>(json: &'a str, key: &str) -> &'a str {
        let marker = format!("\"{key}\":\"");
        let start = json.find(&marker).unwrap() + marker.len();
        let end = json[start..].find('"').unwrap() + start;
        &json[start..end]
    }

    #[test]
    fn xlsx_conversion_caches_sheet_engine_results_for_formula_cells() {
        let json = ConsorsOfficeIpcRouter::dispatch(
            "convert_document_format",
            r#"{"sourceFormat":"xlsx","targetFormat":"xlsx","title":"캐시검증","body":"[[SHEET_A1]]\tA1\t10\n[[SHEET_A1]]\tA2\t32\n[[SHEET_A1]]\tA3\t=SUM(A1:A2)\n[[SHEET_A1]]\tB1\t=IF(A3>40,\"합격\",\"불합격\")\n[[SHEET_A1]]\tB2\t=A3/0"}"#,
        )
        .unwrap();
        let bytes = ConsorsOfficeIpcRouter::decode_base64(json_str_field(&json, "convertedBase64"))
            .unwrap();
        let entries = ZipArchiveCodec::unpack(&bytes, &ZipSecurityPolicy::default()).unwrap();
        let sheet = entries
            .iter()
            .find(|e| e.path == "xl/worksheets/sheet1.xml")
            .map(|e| String::from_utf8(e.data.clone()).unwrap())
            .unwrap();

        let mut engine = SheetEngine::new("캐시검증");
        engine.set_cell("A1", "10").unwrap();
        engine.set_cell("A2", "32").unwrap();
        engine.set_cell("A3", "=SUM(A1:A2)").unwrap();
        let expected = engine.evaluate_cell("A3").to_display_string();
        assert_eq!(expected, "42");
        assert!(
            sheet.contains(&format!(
                "<c r=\"A3\"><f>SUM(A1:A2)</f><v>{expected}</v></c>"
            )),
            "{sheet}"
        );
        assert!(sheet.contains("<v>합격</v>"), "{sheet}");
        // Error results are not cached; fullCalcOnLoad recomputes them.
        assert!(sheet.contains("<c r=\"B2\"><f>A3/0</f></c>"), "{sheet}");
        assert!(json.contains("\"compatibility\":\"standard\""));
        assert!(json.contains("\"compatibilityWarning\":null"));
    }

    #[test]
    fn xls_target_writes_formula_tokens_with_the_computed_result() {
        let json = ConsorsOfficeIpcRouter::dispatch(
            "convert_document_format",
            r#"{"sourceFormat":"xlsx","targetFormat":"xls","title":"수식","body":"[[SHEET_A1]]\tA1\t10\n[[SHEET_A1]]\tA2\t32\n[[SHEET_A1]]\tA3\t=SUM(A1:A2)"}"#,
        )
        .unwrap();
        let bytes = ConsorsOfficeIpcRouter::decode_base64(json_str_field(&json, "convertedBase64"))
            .unwrap();
        let workbook = consorsoffice_formats::Ole2ContainerCodec::unpack(&bytes)
            .unwrap()
            .into_iter()
            .find(|s| s.name == "Workbook")
            .unwrap()
            .data;
        // FORMULA (0x0006): A3 = row 2, column 0; result 42.0; tokens ptgArea(A1:A2) ptgFuncVar SUM.
        let record = workbook
            .windows(6)
            .position(|w| w == [0x06, 0x00, 0x23, 0x00, 0x02, 0x00])
            .expect("FORMULA record for A3");
        let body = &workbook[record + 4..record + 4 + 0x23];
        assert_eq!(&body[6..14], 42.0f64.to_le_bytes());
        // FORMULA (0x0006): A3 = row 2, column 0; result 42.0; tokens ptgArea(A1:A2) + SUM
        // (either PtgAttrSum [0x19, 0x10, 0, 0] per MS-XLS 2.5.198.26 or PtgFuncVar [0x42, 1, 4, 0]).
        assert_eq!(&body[22..31], [0x25, 0, 0, 1, 0, 0, 0xC0, 0, 0xC0]);
        assert!(
            body[31..] == [0x19, 0x10, 0, 0] || body[31..] == [0x42, 1, 4, 0],
            "unexpected SUM RPN tail: {:?}",
            &body[31..]
        );
    }

    #[test]
    fn conversion_response_carries_base64_exactly_once_under_camel_case_key() {
        let json =
            ConsorsOfficeIpcRouter::dispatch("convert_document_format", "docx->hwpx|제목|본문")
                .unwrap();
        assert!(!json.contains("converted_base64"), "{json}");
        assert_eq!(json.matches("\"convertedBase64\":\"").count(), 1);
        let b64 = json_str_field(&json, "convertedBase64");
        assert!(
            json.len() < b64.len() + 1_000,
            "response duplicates payload"
        );
        let bytes = ConsorsOfficeIpcRouter::decode_base64(b64).unwrap();
        assert_eq!(
            bytes.len().to_string(),
            json_num_field(&json, "outputBytes")
        );
    }

    /// An ordinary save does not encode the document twice, and `sourceBytes` stays what the
    /// source-format encode measures.
    #[test]
    fn source_bytes_is_the_source_format_size_with_or_without_a_second_encode() {
        let blocks = r#""blocks":[{"type":"paragraph","runs":[{"text":"본문"}]},{"type":"table","rows":[[{"text":"가"},{"text":"나"}]]}]"#;
        let save = |source: &str, target: &str| {
            ConsorsOfficeIpcRouter::dispatch(
                "convert_document_format",
                &format!(
                    r#"{{"sourceFormat":"{source}","targetFormat":"{target}","title":"크기",{blocks}}}"#
                ),
            )
            .unwrap()
        };
        let same = save("docx", "docx");
        assert_eq!(
            json_num_field(&same, "sourceBytes"),
            json_num_field(&same, "outputBytes")
        );
        let cross = save("docx", "hwpx");
        assert_eq!(
            json_num_field(&cross, "sourceBytes"),
            json_num_field(&same, "outputBytes")
        );
        let legacy =
            ConsorsOfficeIpcRouter::dispatch("convert_document_format", "docx->docx|제목|본문")
                .unwrap();
        assert_eq!(
            json_num_field(&legacy, "sourceBytes"),
            json_num_field(&legacy, "outputBytes")
        );
    }

    fn json_num_field(json: &str, key: &str) -> String {
        let marker = format!("\"{key}\":");
        let start = json.find(&marker).unwrap() + marker.len();
        json[start..]
            .chars()
            .take_while(char::is_ascii_digit)
            .collect()
    }

    #[test]
    fn legacy_doc_and_ppt_conversion_responses_report_standard_compatibility() {
        for (dst, label) in [("doc", "Word Binary"), ("ppt", "Presentation Binary")] {
            let json = ConsorsOfficeIpcRouter::dispatch(
                "convert_document_format",
                &format!("docx->{dst}|호환성|본문"),
            )
            .unwrap();
            assert!(json.contains("\"compatibility\":\"standard\""), "{json}");
            assert!(json.contains("\"compatibilityWarning\":null"), "{json}");
            let spec = json_str_field(&json, "specification");
            assert!(
                spec.contains(label) && !spec.contains("호환성 제한"),
                "{spec}"
            );
        }
    }

    #[test]
    fn pages_source_without_binary_payload_encodes_writable_target_and_writes_pages_with_warnings()
    {
        let json = ConsorsOfficeIpcRouter::dispatch(
            "convert_document_format",
            r#"{"sourceFormat":"pages","targetFormat":"docx","title":"Pages변환","blocks":[{"type":"paragraph","runs":[{"text":"본문"}]}]}"#,
        )
        .unwrap();
        assert_eq!(json_str_field(&json, "sourceFormat"), "pages");
        assert_eq!(json_str_field(&json, "targetFormat"), "docx");
        assert_eq!(json_str_field(&json, "detectedTarget"), "docx");
        let pages = ConsorsOfficeIpcRouter::dispatch(
            "convert_document_format",
            r#"{"sourceFormat":"docx","targetFormat":"pages","title":"쓰기","blocks":[{"type":"paragraph","runs":[{"text":"본문"}]},{"type":"table","rows":[[{"text":"a"},{"text":"b"}]]}]}"#,
        )
        .unwrap();
        assert_eq!(json_str_field(&pages, "detectedTarget"), "pages");
        assert!(
            !pages.contains("Pages 저장에서 빠진"),
            "tables are now written losslessly into Pages: {pages}"
        );
        let pages_loss = ConsorsOfficeIpcRouter::dispatch(
            "convert_document_format",
            r##"{"sourceFormat":"docx","targetFormat":"pages","title":"쓰기","blocks":[{"type":"paragraph","pageBreakBefore":true,"runs":[{"text":"본문","link":"#_Toc1"}]},{"type":"table","rows":[]}]}"##,
        )
        .unwrap();
        assert!(
            pages_loss.contains("Pages 저장에서 빠진 요소 1개"),
            "{pages_loss}"
        );
        assert!(
            pages_loss.contains("Pages 저장에서 빠진 서식 2곳"),
            "{pages_loss}"
        );
        // Sheets and slides are not documents: they are refused, not silently emptied.
        assert!(ConsorsOfficeIpcRouter::dispatch(
            "convert_document_format",
            r#"{"sourceFormat":"xlsx","targetFormat":"pages","title":"시트","sheets":[{"name":"S","cells":[{"ref":"A1","raw":"1"}]}]}"#,
        )
        .is_err());
    }

    #[test]
    fn invalid_action_and_target_are_validated_before_decoding_source_bytes() {
        let junk_b64 = ConsorsOfficeIpcRouter::encode_base64(b"not-a-valid-document-bytes");
        let bad_action = format!(
            "{{\"sourceBase64\":\"{junk_b64}\",\"fileName\":\"a.docx\",\"action\":\"bogus_op\"}}"
        );
        let err_action = ConsorsOfficeIpcRouter::dispatch("convert_document_format", &bad_action)
            .unwrap_err()
            .to_string();
        assert!(
            err_action.contains("알 수 없는 action: bogus_op"),
            "{err_action}"
        );

        let bad_target = format!(
            "{{\"sourceBase64\":\"{junk_b64}\",\"fileName\":\"a.docx\",\"action\":\"convert\",\"targetFormat\":\"badfmt\"}}"
        );
        let err_target = ConsorsOfficeIpcRouter::dispatch("convert_document_format", &bad_target)
            .unwrap_err()
            .to_string();
        assert!(
            err_target.contains("지원하지 않는 대상 포맷: badfmt"),
            "{err_target}"
        );
    }

    #[test]
    fn hwpx_to_hwp_reuses_encoded_hwpx_for_source_bytes() {
        let hwp_stub = UniversalFormatConverter::encode(
            &ConsorsOfficeIpcRouter::legacy_body_model("본문", "표"),
            DocumentFormat::Hwp,
        )
        .unwrap();
        let captured_hwpx = std::cell::RefCell::new(Vec::new());
        let writer = |hwpx: &[u8]| -> Result<Vec<u8>, String> {
            captured_hwpx.borrow_mut().extend_from_slice(hwpx);
            Ok(hwp_stub.clone())
        };
        let writers = ShellWriters {
            hwp: Some(&writer),
            ..ShellWriters::default()
        };
        let hwpx_only = ConsorsOfficeIpcRouter::dispatch(
            "convert_document_format",
            r#"{"sourceFormat":"hwpx","targetFormat":"hwpx","title":"보고서","blocks":[{"type":"paragraph","runs":[{"text":"본문"}]}]}"#,
        )
        .unwrap();
        let hwp_res = ConsorsOfficeIpcRouter::dispatch_for_owner_with_shell_writers(
            "convert_document_format",
            r#"{"sourceFormat":"hwpx","targetFormat":"hwp","title":"보고서","blocks":[{"type":"paragraph","runs":[{"text":"본문"}]}]}"#,
            "",
            writers,
        )
        .unwrap();
        let expected_len = captured_hwpx.borrow().len();
        assert!(expected_len > 0);
        assert!(hwpx_only.contains(&format!("\"outputBytes\":{expected_len}")));
        assert!(hwp_res.contains(&format!("\"sourceBytes\":{expected_len}")));
    }

    #[test]
    fn for_save_skips_redundant_encode_and_decode() {
        let json = ConsorsOfficeIpcRouter::dispatch(
            "convert_document_format",
            r#"{"sourceFormat":"docx","targetFormat":"hwpx","title":"저장문서","forSave":true,"blocks":[{"type":"paragraph","runs":[{"text":"내용"}]}]}"#,
        )
        .unwrap();
        assert!(json.contains("\"status\":\"OK\""));
        assert!(json.contains("\"sourceFormat\":\"docx\""));
        assert!(json.contains("\"targetFormat\":\"hwpx\""));
        assert!(json.contains("\"paragraphCount\":1"));
        assert!(json.contains("\"convertedBase64\":\""));
    }

    /// The non-save response reports the same title and counts the decoder reads from the
    /// written bytes, without decoding them in the request path.
    #[test]
    fn non_save_response_summary_matches_the_decoded_output() {
        let blocks = r#""blocks":[{"type":"paragraph","runs":[{"text":"본문"}]},{"type":"table","rows":[[{"text":"가"},{"text":"나"}]]},{"type":"paragraph","runs":[{"text":"끝"}]}]"#;
        for dst in [
            "docx", "odt", "rtf", "hwpx", "pdf", "xlsx", "md", "txt", "odp",
        ] {
            let json = ConsorsOfficeIpcRouter::dispatch(
                "convert_document_format",
                &format!(
                    r#"{{"sourceFormat":"docx","targetFormat":"{dst}","title":"요약",{blocks}}}"#
                ),
            )
            .unwrap();
            let bytes =
                ConsorsOfficeIpcRouter::decode_base64(json_str_field(&json, "convertedBase64"))
                    .unwrap();
            let (_, decoded) = UniversalFormatConverter::decode(&bytes, Some(dst)).unwrap();
            assert_eq!(
                json_num_field(&json, "paragraphCount"),
                decoded.paragraphs.len().to_string(),
                "{dst}: {json}"
            );
            assert_eq!(
                json_num_field(&json, "tableCount"),
                decoded.tables.len().to_string(),
                "{dst}: {json}"
            );
            assert_eq!(json_str_field(&json, "title"), decoded.title, "{dst}");
        }
    }
}
