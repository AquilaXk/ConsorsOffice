//! WordprocessingML form controls (`ECMA-376 Part 1 §17.16.17 <w:ffData>`) and `.dotx` template
//! packing (`application/vnd.openxmlformats-officedocument.wordprocessingml.template.main+xml`) (`PD-426`).

use std::fmt::Write;

use crate::xml_stream::{attr, XmlEvent};
use crate::{ConsorsOfficeError, RichDocument, XmlSanitizer, ZipArchiveCodec};

pub const MAX_FORM_CONTROLS_PER_DOC: usize = 256;
pub const MAX_FORM_DROPDOWN_OPTIONS: usize = 64;
pub const MAX_FORM_FIELD_BYTES: usize = 1_024;

const DOCX_MAIN_CONTENT_TYPE: &str =
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml";
const DOTX_TEMPLATE_CONTENT_TYPE: &str =
    "application/vnd.openxmlformats-officedocument.wordprocessingml.template.main+xml";

/// Legacy WordprocessingML inline form field (`FORMCHECKBOX`, `FORMDROPDOWN`, `FORMTEXT`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum RichFormControl {
    CheckBox {
        name: String,
        checked: bool,
        label: String,
    },
    DropDown {
        name: String,
        options: Vec<String>,
        selected: usize,
    },
    TextInput {
        name: String,
        value: String,
        default_text: String,
    },
}

fn valid_field_text(s: &str) -> bool {
    s.len() <= MAX_FORM_FIELD_BYTES && !s.chars().any(char::is_control)
}

fn corrupt_form_control(detail: &str) -> ConsorsOfficeError {
    ConsorsOfficeError::CorruptedContainer(format!("DOCX 양식 컨트롤 오류: {detail}"))
}

impl RichFormControl {
    /// Validates control bounds fail-closed; rejects control chars, empty or duplicate list entries,
    /// out-of-range selection and oversized fields.
    pub fn is_valid(&self) -> bool {
        match self {
            Self::CheckBox { name, label, .. } => valid_field_text(name) && valid_field_text(label),
            Self::DropDown {
                name,
                options,
                selected,
            } => {
                valid_field_text(name)
                    && !options.is_empty()
                    && options.len() <= MAX_FORM_DROPDOWN_OPTIONS
                    && *selected < options.len()
                    && options.iter().all(|o| {
                        !o.is_empty()
                            && valid_field_text(o)
                            && options.iter().filter(|other| *other == o).count() == 1
                    })
            }
            Self::TextInput {
                name,
                value,
                default_text,
            } => {
                valid_field_text(name) && valid_field_text(value) && valid_field_text(default_text)
            }
        }
    }

    /// Validates control bounds fail-closed; rejects control chars, empty or duplicate list entries,
    /// out-of-range selection and oversized fields.
    pub fn checked(self) -> Option<Self> {
        self.is_valid().then_some(self)
    }

    /// Plain-text representation for PDF / plain / non-DOCX fallbacks.
    pub fn display_text(&self) -> String {
        match self {
            Self::CheckBox { checked, label, .. } => {
                let mark = if *checked { "\u{2612}" } else { "\u{2610}" };
                if label.is_empty() {
                    mark.to_string()
                } else {
                    format!("{mark} {label}")
                }
            }
            Self::DropDown {
                options, selected, ..
            } => options
                .get(*selected)
                .or_else(|| options.first())
                .cloned()
                .unwrap_or_default(),
            Self::TextInput {
                value,
                default_text,
                ..
            } => {
                if value.is_empty() {
                    default_text.clone()
                } else {
                    value.clone()
                }
            }
        }
    }
}

/// Emits an ECMA-376 §17.16.17 `<w:fldChar><w:ffData>...</w:ffData></w:fldChar>` sequence.
pub(crate) fn push_docx_form_control(out: &mut String, ctrl: &RichFormControl) {
    match ctrl {
        RichFormControl::CheckBox {
            name,
            checked,
            label,
        } => {
            let nm = XmlSanitizer::escape(if name.is_empty() { "Check1" } else { name });
            let cval = if *checked { "1" } else { "0" };
            let _ = write!(
                out,
                "<w:r><w:fldChar w:fldCharType=\"begin\"><w:ffData><w:name w:val=\"{nm}\"/><w:enabled/>\
                 <w:checkBox><w:sizeAuto/><w:default w:val=\"{cval}\"/><w:checked w:val=\"{cval}\"/></w:checkBox>\
                 </w:ffData></w:fldChar></w:r>\
                 <w:r><w:instrText xml:space=\"preserve\"> FORMCHECKBOX </w:instrText></w:r>\
                 <w:r><w:fldChar w:fldCharType=\"separate\"/></w:r>\
                 <w:r><w:t xml:space=\"preserve\">{}</w:t></w:r>\
                 <w:r><w:fldChar w:fldCharType=\"end\"/></w:r>",
                XmlSanitizer::escape(label),
            );
        }
        RichFormControl::DropDown {
            name,
            options,
            selected,
        } => {
            let nm = XmlSanitizer::escape(if name.is_empty() { "Dropdown1" } else { name });
            let idx = (*selected).min(options.len().saturating_sub(1));
            let _ = write!(
                out,
                "<w:r><w:fldChar w:fldCharType=\"begin\"><w:ffData><w:name w:val=\"{nm}\"/><w:enabled/>\
                 <w:ddList><w:result w:val=\"{idx}\"/><w:default w:val=\"0\"/>",
            );
            for opt in options.iter().take(MAX_FORM_DROPDOWN_OPTIONS) {
                let _ = write!(
                    out,
                    "<w:listEntry w:val=\"{}\"/>",
                    XmlSanitizer::escape(opt)
                );
            }
            let shown = options.get(idx).map_or("", String::as_str);
            let _ = write!(
                out,
                "</w:ddList></w:ffData></w:fldChar></w:r>\
                 <w:r><w:instrText xml:space=\"preserve\"> FORMDROPDOWN </w:instrText></w:r>\
                 <w:r><w:fldChar w:fldCharType=\"separate\"/></w:r>\
                 <w:r><w:t xml:space=\"preserve\">{}</w:t></w:r>\
                 <w:r><w:fldChar w:fldCharType=\"end\"/></w:r>",
                XmlSanitizer::escape(shown),
            );
        }
        RichFormControl::TextInput {
            name,
            value,
            default_text,
        } => {
            let nm = XmlSanitizer::escape(if name.is_empty() { "Text1" } else { name });
            let def = XmlSanitizer::escape(default_text);
            let val = XmlSanitizer::escape(value);
            let _ = write!(
                out,
                "<w:r><w:fldChar w:fldCharType=\"begin\"><w:ffData><w:name w:val=\"{nm}\"/><w:enabled/>\
                 <w:textInput><w:default w:val=\"{def}\"/></w:textInput></w:ffData></w:fldChar></w:r>\
                 <w:r><w:instrText xml:space=\"preserve\"> FORMTEXT </w:instrText></w:r>\
                 <w:r><w:fldChar w:fldCharType=\"separate\"/></w:r>\
                 <w:r><w:t xml:space=\"preserve\">{val}</w:t></w:r>\
                 <w:r><w:fldChar w:fldCharType=\"end\"/></w:r>",
            );
        }
    }
}

/// Parses a `<w:ffData>...</w:ffData>` subtree into a validated [`RichFormControl`].
pub(crate) fn parse_docx_ff_data(
    events: &[XmlEvent<'_>],
) -> Result<RichFormControl, ConsorsOfficeError> {
    let mut name = String::new();
    let mut kind: u8 = 0; // 1 = checkbox, 2 = dropdown, 3 = textInput
    let mut cb_default = false;
    let mut cb_checked: Option<bool> = None;
    let mut dd_result: Option<usize> = None;
    let mut dd_default: usize = 0;
    let mut dd_options: Vec<String> = Vec::new();
    let mut text_default = String::new();

    for ev in events {
        let XmlEvent::Start { name: tag, attrs } = ev else {
            continue;
        };
        match *tag {
            "w:name" => {
                if let Some(v) = attr(attrs, "w:val") {
                    name = v.into_owned();
                }
            }
            "w:checkBox" => {
                if kind != 0 && kind != 1 {
                    return Err(corrupt_form_control("양식 컨트롤 종류가 겹칩니다."));
                }
                kind = 1;
            }
            "w:ddList" => {
                if kind != 0 && kind != 2 {
                    return Err(corrupt_form_control("양식 컨트롤 종류가 겹칩니다."));
                }
                kind = 2;
            }
            "w:textInput" => {
                if kind != 0 && kind != 3 {
                    return Err(corrupt_form_control("양식 컨트롤 종류가 겹칩니다."));
                }
                kind = 3;
            }
            "w:checked" if kind == 1 => {
                cb_checked = Some(parse_docx_bool(attr(attrs, "w:val").as_deref(), true)?);
            }
            "w:default" => match kind {
                1 => {
                    cb_default = parse_docx_bool(attr(attrs, "w:val").as_deref(), false)?;
                }
                2 => {
                    dd_default = parse_docx_index(attr(attrs, "w:val").as_deref())?;
                }
                3 => {
                    if let Some(v) = attr(attrs, "w:val") {
                        text_default = v.into_owned();
                    }
                }
                _ => {}
            },
            "w:result" if kind == 2 => {
                dd_result = Some(parse_docx_index(attr(attrs, "w:val").as_deref())?);
            }
            "w:listEntry" if kind == 2 => {
                if dd_options.len() >= MAX_FORM_DROPDOWN_OPTIONS {
                    return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
                        "DOCX 드롭다운 항목 수가 한도({MAX_FORM_DROPDOWN_OPTIONS})를 초과했습니다."
                    )));
                }
                let v = attr(attrs, "w:val")
                    .ok_or_else(|| corrupt_form_control("드롭다운 항목에 값이 없습니다."))?;
                dd_options.push(v.into_owned());
            }
            _ => {}
        }
    }

    let ctrl = match kind {
        0 => return Err(corrupt_form_control("양식 컨트롤 종류가 없습니다.")),
        1 => RichFormControl::CheckBox {
            name,
            checked: cb_checked.unwrap_or(cb_default),
            label: String::new(),
        },
        2 => {
            if dd_options.is_empty() {
                return Err(corrupt_form_control("드롭다운 항목 목록이 비어 있습니다."));
            }
            let selected = dd_result.unwrap_or(dd_default);
            if selected >= dd_options.len() {
                return Err(corrupt_form_control(
                    "드롭다운 선택 위치가 항목 수를 벗어났습니다.",
                ));
            }
            RichFormControl::DropDown {
                name,
                options: dd_options,
                selected,
            }
        }
        3 => RichFormControl::TextInput {
            name,
            value: String::new(),
            default_text: text_default,
        },
        _ => return Err(corrupt_form_control("알 수 없는 양식 컨트롤입니다.")),
    };
    if !ctrl.is_valid() {
        return Err(corrupt_form_control(
            "양식 컨트롤 속성이 형식·길이·제어 문자 제약을 벗어났습니다.",
        ));
    }
    Ok(ctrl)
}

fn parse_docx_bool(raw: Option<&str>, missing: bool) -> Result<bool, ConsorsOfficeError> {
    match raw {
        None => Ok(missing),
        Some(v) if v.eq_ignore_ascii_case("true") || v == "1" || v.eq_ignore_ascii_case("on") => {
            Ok(true)
        }
        Some(v) if v.eq_ignore_ascii_case("false") || v == "0" || v.eq_ignore_ascii_case("off") => {
            Ok(false)
        }
        Some(_) => Err(corrupt_form_control(
            "양식 컨트롤 불리언 값이 올바르지 않습니다.",
        )),
    }
}

fn parse_docx_index(raw: Option<&str>) -> Result<usize, ConsorsOfficeError> {
    let Some(raw) = raw else {
        return Err(corrupt_form_control("양식 컨트롤 선택 위치 값이 없습니다."));
    };
    if raw.is_empty() || !raw.bytes().all(|b| b.is_ascii_digit()) {
        return Err(corrupt_form_control(
            "양식 컨트롤 선택 위치가 음수가 아닌 정수가 아닙니다.",
        ));
    }
    raw.parse::<usize>()
        .map_err(|_| corrupt_form_control("양식 컨트롤 선택 위치가 허용 범위를 벗어났습니다."))
}

/// Incremental state held by `DocxWalker` while reading a `<w:fldChar><w:ffData>` field.
#[derive(Default)]
pub(crate) struct DocxFormReaderState {
    pending: Option<RichFormControl>,
    pub(crate) in_result: bool,
    result_text: String,
    result_overflow: bool,
    pub(crate) count: usize,
}

impl DocxFormReaderState {
    pub(crate) fn on_field_begin(&mut self) {
        self.pending = None;
        self.in_result = false;
        self.result_text.clear();
        self.result_overflow = false;
    }

    pub(crate) fn on_ff_data(&mut self, events: &[XmlEvent<'_>]) -> Result<(), ConsorsOfficeError> {
        if self.count >= MAX_FORM_CONTROLS_PER_DOC {
            return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
                "DOCX 양식 컨트롤 수가 한도({MAX_FORM_CONTROLS_PER_DOC})를 초과했습니다."
            )));
        }
        let ctrl = parse_docx_ff_data(events)?;
        self.pending = Some(ctrl);
        self.in_result = false;
        self.result_text.clear();
        self.result_overflow = false;
        Ok(())
    }

    #[inline]
    pub(crate) fn has_pending(&self) -> bool {
        self.pending.is_some()
    }

    pub(crate) fn push_result_text(&mut self, text: &str) {
        if self.result_overflow {
            return;
        }
        if self.result_text.len().saturating_add(text.len()) > MAX_FORM_FIELD_BYTES {
            self.result_overflow = true;
            return;
        }
        self.result_text.push_str(text);
    }

    pub(crate) fn finish(&mut self) -> Result<Option<RichFormControl>, ConsorsOfficeError> {
        self.in_result = false;
        let Some(mut ctrl) = self.pending.take() else {
            self.result_text.clear();
            self.result_overflow = false;
            return Ok(None);
        };
        if self.result_overflow {
            self.result_text.clear();
            self.result_overflow = false;
            return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
                "DOCX 양식 컨트롤 결과 길이가 한도({MAX_FORM_FIELD_BYTES}바이트)를 초과했습니다."
            )));
        }
        let res = std::mem::take(&mut self.result_text);
        match &mut ctrl {
            RichFormControl::CheckBox { label, .. } => {
                let without_mark = res.trim_start_matches(['\u{2610}', '\u{2611}', '\u{2612}']);
                let cleaned = if without_mark.len() == res.len() {
                    without_mark
                } else {
                    without_mark.trim_start_matches(' ')
                };
                if !cleaned.is_empty() {
                    *label = cleaned.to_string();
                }
            }
            RichFormControl::TextInput { value, .. } => {
                if !res.is_empty() {
                    *value = res;
                }
            }
            RichFormControl::DropDown { .. } => {}
        }
        self.count += 1;
        if self.count > MAX_FORM_CONTROLS_PER_DOC {
            return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
                "DOCX 양식 컨트롤 수가 한도({MAX_FORM_CONTROLS_PER_DOC})를 초과했습니다."
            )));
        }
        if !ctrl.is_valid() {
            return Err(corrupt_form_control(
                "양식 컨트롤 속성이 형식·길이·제어 문자 제약을 벗어났습니다.",
            ));
        }
        Ok(Some(ctrl))
    }
}

/// Validates every form control of a document (including tables, text boxes and page frames) before writing.
pub(crate) fn check_document_form_controls(doc: &RichDocument) -> Result<(), ConsorsOfficeError> {
    let mut count = 0usize;
    for block in &doc.blocks {
        match block {
            crate::RichBlock::Paragraph(p) => check_paragraph_controls(p, &mut count)?,
            crate::RichBlock::Table(table) => {
                for cp in &table.cell_paragraphs {
                    for p in &cp.paragraphs {
                        check_runs_controls(&p.runs, &mut count)?;
                    }
                }
            }
            crate::RichBlock::Image(_)
            | crate::RichBlock::ExternalImage(_)
            | crate::RichBlock::Chart(_) => {}
        }
    }
    for paras in [
        &doc.page_frame.header,
        &doc.page_frame.footer,
        &doc.page_frame.first_header,
        &doc.page_frame.first_footer,
        &doc.page_frame.even_header,
        &doc.page_frame.even_footer,
    ] {
        for p in paras {
            check_paragraph_controls(p, &mut count)?;
        }
    }
    Ok(())
}

fn check_runs_controls(
    runs: &[crate::RichRun],
    count: &mut usize,
) -> Result<(), ConsorsOfficeError> {
    for run in runs {
        let Some(fc) = run.form_control.as_deref() else {
            continue;
        };
        *count += 1;
        if *count > MAX_FORM_CONTROLS_PER_DOC {
            return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
                "문서의 양식 컨트롤이 한도({MAX_FORM_CONTROLS_PER_DOC}개)를 넘었습니다."
            )));
        }
        if !fc.is_valid() {
            return Err(corrupt_form_control(
                "양식 컨트롤 속성이 형식·길이·제어 문자 제약을 벗어났습니다.",
            ));
        }
    }
    Ok(())
}

fn check_paragraph_controls(
    p: &crate::RichParagraph,
    count: &mut usize,
) -> Result<(), ConsorsOfficeError> {
    check_runs_controls(&p.runs, count)?;
    for tb in &p.word.text_boxes {
        for nested in &tb.paragraphs {
            check_paragraph_controls(nested, count)?;
        }
    }
    Ok(())
}

/// Converts an already-packed DOCX archive into a `.dotx` WordprocessingML template archive.
pub fn docx_bytes_to_dotx(docx: &[u8]) -> Result<Vec<u8>, ConsorsOfficeError> {
    let entries = ZipArchiveCodec::unpack(docx, &crate::ZipSecurityPolicy::default())?;
    let packed: Vec<(String, Vec<u8>)> = entries
        .into_iter()
        .map(|entry| {
            if entry.path == "[Content_Types].xml" {
                let xml = String::from_utf8_lossy(&entry.data);
                let replaced = xml
                    .replacen(DOCX_MAIN_CONTENT_TYPE, DOTX_TEMPLATE_CONTENT_TYPE, 1)
                    .into_bytes();
                (entry.path, replaced)
            } else {
                (entry.path, entry.data)
            }
        })
        .collect();
    ZipArchiveCodec::pack_compressed(&packed)
}

/// Packs a [`RichDocument`] as a WordprocessingML template (`.dotx`), setting the main part
/// content type to `wordprocessingml.template.main+xml` (`PD-426`).
pub fn pack_dotx_rich(doc: &RichDocument) -> Result<Vec<u8>, ConsorsOfficeError> {
    let mut entries = crate::rich_writers::docx_rich_entries(doc)?;
    for (name, bytes) in &mut entries {
        if name == "[Content_Types].xml" {
            let xml = String::from_utf8_lossy(bytes);
            *bytes = xml
                .replacen(DOCX_MAIN_CONTENT_TYPE, DOTX_TEMPLATE_CONTENT_TYPE, 1)
                .into_bytes();
            break;
        }
    }
    ZipArchiveCodec::pack_compressed(&entries)
}
