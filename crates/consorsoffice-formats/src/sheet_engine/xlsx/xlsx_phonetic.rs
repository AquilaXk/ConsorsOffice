//! ECMA-376 SpreadsheetML shared strings (`xl/sharedStrings.xml`, `§18.4`), phonetic guides
//! (`§18.4.6 <rPh>` / `§18.4.5 <phoneticPr>`), and `ST_Xstring` `_xHHHH_` escape decoding (`§22.9.2.19`)
//! (`PD-319`).

use std::borrow::Cow;
use std::collections::HashMap;
use std::fmt::Write as _;

pub use crate::sheet_styling::sheet_phonetic::{
    CellPhonetic, PhoneticAlign, PhoneticKind, PhoneticRun, MAX_PHONETIC_RUNS_PER_CELL,
    MAX_PHONETIC_TEXT_BYTES,
};
use crate::xml_stream::{unescape_cow, Attrs, XmlEvent, XmlReader};
use crate::{ConsorsOfficeError, XmlSanitizer};

const MAX_SST_ITEMS: usize = 1 << 20;
const MAX_SST_TOTAL_BYTES: usize = 128 * 1024 * 1024;

fn phonetic_kind_from_xlsx(value: Option<&str>) -> PhoneticKind {
    match value.map(str::trim) {
        Some("halfwidthKatakana") => PhoneticKind::HalfwidthKatakana,
        Some("Hiragana" | "hiragana") => PhoneticKind::Hiragana,
        Some("noConversion") => PhoneticKind::NoConversion,
        _ => PhoneticKind::FullwidthKatakana,
    }
}

const fn phonetic_kind_xlsx_attr(kind: PhoneticKind) -> Option<&'static str> {
    match kind {
        PhoneticKind::FullwidthKatakana => None,
        PhoneticKind::HalfwidthKatakana => Some("halfwidthKatakana"),
        PhoneticKind::Hiragana => Some("Hiragana"),
        PhoneticKind::NoConversion => Some("noConversion"),
    }
}

fn phonetic_align_from_xlsx(value: Option<&str>) -> PhoneticAlign {
    match value.map(str::trim) {
        Some("left") => PhoneticAlign::Left,
        Some("center") => PhoneticAlign::Center,
        Some("distributed") => PhoneticAlign::Distributed,
        _ => PhoneticAlign::NoControl,
    }
}

const fn phonetic_align_xlsx_attr(align: PhoneticAlign) -> Option<&'static str> {
    match align {
        PhoneticAlign::NoControl => None,
        PhoneticAlign::Left => Some("left"),
        PhoneticAlign::Center => Some("center"),
        PhoneticAlign::Distributed => Some("distributed"),
    }
}

/// Streaming collector for `<rPh>` and `<phoneticPr>` inside a single `<si>` or `<is>` node.
#[derive(Default)]
pub(crate) struct PhoneticScan {
    runs: Vec<PhoneticRun>,
    seen_rph: usize,
    active: Option<(u32, u32)>,
    run_text: String,
    in_t: bool,
    total_bytes: usize,
    saw_pr: bool,
    kind: PhoneticKind,
    align: PhoneticAlign,
}

impl PhoneticScan {
    pub(crate) fn is_empty(&self) -> bool {
        self.runs.is_empty() && !self.saw_pr
    }

    pub(crate) fn clear(&mut self) {
        self.runs.clear();
        self.seen_rph = 0;
        self.active = None;
        self.run_text.clear();
        self.in_t = false;
        self.total_bytes = 0;
        self.saw_pr = false;
        self.kind = PhoneticKind::NoConversion;
        self.align = PhoneticAlign::NoControl;
    }

    pub(crate) fn start_rph(&mut self, attrs: &Attrs<'_>) -> Result<(), ConsorsOfficeError> {
        self.seen_rph += 1;
        if self.seen_rph > MAX_PHONETIC_RUNS_PER_CELL {
            return Err(ConsorsOfficeError::ResourceBudgetExceeded(
                "XLSX 셀당 후리가나(rPh) 실행 구간 수가 허용 상한을 초과했습니다.".to_string(),
            ));
        }
        let (mut sb, mut eb) = (None, None);
        for (name, value) in attrs.iter_raw() {
            match name.strip_prefix("eo:").unwrap_or(name) {
                "sb" => sb = unescape_cow(value).trim().parse::<u32>().ok(),
                "eb" => eb = unescape_cow(value).trim().parse::<u32>().ok(),
                _ => {}
            }
        }
        self.run_text.clear();
        self.in_t = false;
        self.active = sb.zip(eb).filter(|&(s, e)| s < e);
        Ok(())
    }

    pub(crate) fn start_t(&mut self) {
        self.in_t = true;
    }

    pub(crate) fn push_text(&mut self, text: &str) -> Result<(), ConsorsOfficeError> {
        if !self.in_t {
            return Ok(());
        }
        let next = self.total_bytes.saturating_add(text.len());
        if next > MAX_PHONETIC_TEXT_BYTES {
            return Err(ConsorsOfficeError::ResourceBudgetExceeded(
                "XLSX 셀 후리가나(rPh) 누적 바이트가 허용 상한을 초과했습니다.".to_string(),
            ));
        }
        self.total_bytes = next;
        if self.active.is_some() {
            self.run_text.push_str(text);
        }
        Ok(())
    }

    pub(crate) fn end_t(&mut self) {
        self.in_t = false;
    }

    pub(crate) fn end_rph(&mut self) {
        self.in_t = false;
        if let Some((sb, eb)) = self.active.take() {
            let raw = std::mem::take(&mut self.run_text);
            let decoded = decode_xlsx_escapes(Cow::Owned(raw));
            self.runs.push(PhoneticRun {
                sb,
                eb,
                text: decoded,
            });
        } else {
            self.run_text.clear();
        }
    }

    pub(crate) fn on_phonetic_pr(&mut self, attrs: &Attrs<'_>) {
        self.saw_pr = true;
        let (mut kind_attr, mut align_attr) = (None, None);
        for (name, value) in attrs.iter_raw() {
            match name.strip_prefix("eo:").unwrap_or(name) {
                "type" => kind_attr = Some(unescape_cow(value)),
                "alignment" => align_attr = Some(unescape_cow(value)),
                _ => {}
            }
        }
        self.kind = phonetic_kind_from_xlsx(kind_attr.as_deref());
        self.align = phonetic_align_from_xlsx(align_attr.as_deref());
    }

    pub(crate) fn finish(self, base: &str) -> Option<CellPhonetic> {
        if self.runs.is_empty() || base.is_empty() {
            return None;
        }
        let kind = if self.saw_pr {
            self.kind
        } else {
            PhoneticKind::NoConversion
        };
        CellPhonetic::new(base.to_string(), self.runs, kind, self.align)
    }

    pub(crate) fn finish_reset(&mut self, base: &str) -> Option<CellPhonetic> {
        std::mem::take(self).finish(base)
    }
}

/// Appends `<si><t...>...</t>...</si>` (including `<rPh>` and `<phoneticPr>` when valid).
pub(crate) fn push_si_xml(out: &mut String, raw: &str, phonetic: Option<&CellPhonetic>) {
    let valid_ph = phonetic.filter(|ph| ph.matches_base(raw));
    out.push_str("<si>");
    push_text_elem(out, raw, false);
    if let Some(ph) = valid_ph {
        push_phonetic_elements(out, ph);
    }
    out.push_str("</si>");
}

/// Appends ` t="inlineStr"><is><t xml:space="preserve">...</t>...</is></c>`.
pub(crate) fn push_inline_is_xml(out: &mut String, raw: &str, phonetic: Option<&CellPhonetic>) {
    let valid_ph = phonetic.filter(|ph| ph.matches_base(raw));
    out.push_str(" t=\"inlineStr\"><is>");
    push_text_elem(out, raw, true);
    if let Some(ph) = valid_ph {
        push_phonetic_elements(out, ph);
    }
    out.push_str("</is></c>");
}

fn push_text_elem(out: &mut String, s: &str, always_preserve: bool) {
    let preserve = always_preserve
        || s.starts_with(char::is_whitespace)
        || s.ends_with(char::is_whitespace)
        || s.contains(['\n', '\r']);
    if preserve {
        out.push_str("<t xml:space=\"preserve\">");
    } else {
        out.push_str("<t>");
    }
    out.push_str(&XmlSanitizer::escape(s));
    out.push_str("</t>");
}

fn push_phonetic_elements(out: &mut String, ph: &CellPhonetic) {
    for run in &ph.runs {
        let _ = write!(out, "<rPh sb=\"{}\" eb=\"{}\">", run.sb, run.eb);
        push_text_elem(out, &run.text, false);
        out.push_str("</rPh>");
    }
    out.push_str("<phoneticPr fontId=\"0\"");
    if let Some(ty) = phonetic_kind_xlsx_attr(ph.kind) {
        let _ = write!(out, " type=\"{ty}\"");
    }
    if let Some(align) = phonetic_align_xlsx_attr(ph.align) {
        let _ = write!(out, " alignment=\"{align}\"");
    }
    out.push_str("/>");
}

#[inline]
const fn decode_hex4(bytes: &[u8], off: usize) -> Option<u16> {
    let lut = crate::hex_codec::HEX_NIBBLE_LUT;
    let n0 = lut[bytes[off] as usize];
    let n1 = lut[bytes[off + 1] as usize];
    let n2 = lut[bytes[off + 2] as usize];
    let n3 = lut[bytes[off + 3] as usize];
    if (n0 | n1 | n2 | n3) & 0x80 != 0 {
        return None;
    }
    Some(((n0 as u16) << 12) | ((n1 as u16) << 8) | ((n2 as u16) << 4) | (n3 as u16))
}

/// Decodes ECMA-376 `§22.9.2.19` `_xHHHH_` UTF-16 escape sequences (including surrogate pairs).
pub(crate) fn decode_xlsx_escapes(s: Cow<'_, str>) -> String {
    if !s.as_bytes().contains(&b'_') || !s.contains("_x") {
        return s.into_owned();
    }
    let mut out = String::with_capacity(s.len());
    decode_xlsx_escapes_into(&s, &mut out);
    out
}

/// Appends `s` to `out` with `_xHHHH_` escapes decoded, bulk-copying unescaped spans.
pub(crate) fn decode_xlsx_escapes_into(s: &str, out: &mut String) {
    let bytes = s.as_bytes();
    let len = bytes.len();
    let mut i = 0usize;
    let mut plain_start = 0usize;
    let mut high_surrogate: Option<u16> = None;

    while i + 7 <= len {
        if bytes[i] == b'_' && bytes[i + 1] == b'x' && bytes[i + 6] == b'_' {
            if let Some(unit) = decode_hex4(bytes, i + 2) {
                if plain_start < i {
                    if high_surrogate.take().is_some() {
                        out.push(char::REPLACEMENT_CHARACTER);
                    }
                    out.push_str(&s[plain_start..i]);
                }
                match unit {
                    0xD800..=0xDBFF => {
                        if high_surrogate.replace(unit).is_some() {
                            out.push(char::REPLACEMENT_CHARACTER);
                        }
                    }
                    0xDC00..=0xDFFF => {
                        if let Some(hi) = high_surrogate.take() {
                            let cp = 0x10000
                                + (((u32::from(hi) - 0xD800) << 10) | (u32::from(unit) - 0xDC00));
                            out.push(char::from_u32(cp).unwrap_or(char::REPLACEMENT_CHARACTER));
                        } else {
                            out.push(char::REPLACEMENT_CHARACTER);
                        }
                    }
                    bmp => {
                        if high_surrogate.take().is_some() {
                            out.push(char::REPLACEMENT_CHARACTER);
                        }
                        out.push(
                            char::from_u32(u32::from(bmp)).unwrap_or(char::REPLACEMENT_CHARACTER),
                        );
                    }
                }
                i += 7;
                plain_start = i;
                continue;
            }
        }
        i += 1;
    }

    if plain_start < len {
        if high_surrogate.take().is_some() {
            out.push(char::REPLACEMENT_CHARACTER);
        }
        out.push_str(&s[plain_start..]);
    } else if high_surrogate.is_some() {
        out.push(char::REPLACEMENT_CHARACTER);
    }
}

/// Compact arena storing ECMA-376 `xl/sharedStrings.xml` entries and optional phonetic metadata.
#[derive(Default)]
pub(crate) struct SharedStrings {
    text: String,
    ends: Vec<usize>,
    phonetics: HashMap<usize, CellPhonetic>,
}

impl SharedStrings {
    pub(crate) fn get(&self, index: usize) -> Option<&str> {
        let end = *self.ends.get(index)?;
        let start = index.checked_sub(1).map_or(0, |prev| self.ends[prev]);
        Some(&self.text[start..end])
    }

    pub(crate) fn phonetic(&self, index: usize) -> Option<&CellPhonetic> {
        self.phonetics.get(&index)
    }

    fn close_item(&mut self, start: usize) {
        if self.text[start..].contains("_x") {
            let escaped = self.text.split_off(start);
            decode_xlsx_escapes_into(&escaped, &mut self.text);
        }
        self.ends.push(self.text.len());
    }
}

/// Streams `xl/sharedStrings.xml` `<si>` entries into [`SharedStrings`], enforcing bounded counts and bytes.
pub(crate) fn read_shared_strings(xml: &str) -> Result<SharedStrings, ConsorsOfficeError> {
    let mut table = SharedStrings::default();
    let mut reader = XmlReader::unbounded(xml);
    let mut item_start: Option<usize> = None;
    let mut phonetic_depth = 0usize;
    let mut in_text = false;
    let mut ph_scan = PhoneticScan::default();
    let mut sst_ph_bytes = 0usize;

    while let Some(event) = reader.next_event()? {
        match event {
            XmlEvent::Start { name: "si", .. } => {
                if table.ends.len() >= MAX_SST_ITEMS {
                    return Err(ConsorsOfficeError::ResourceBudgetExceeded(
                        "XLSX 공유 문자열(SST) 항목 수가 상한을 초과했습니다.".to_string(),
                    ));
                }
                if reader.last_start_was_empty() {
                    table.ends.push(table.text.len());
                } else {
                    item_start = Some(table.text.len());
                    phonetic_depth = 0;
                    ph_scan.clear();
                }
            }
            XmlEvent::Start {
                name: "rPh",
                ref attrs,
            } if item_start.is_some() => {
                phonetic_depth += 1;
                if phonetic_depth == 1 {
                    ph_scan.start_rph(attrs)?;
                }
            }
            XmlEvent::End("rPh") => {
                if phonetic_depth == 1 {
                    ph_scan.end_rph();
                }
                phonetic_depth = phonetic_depth.saturating_sub(1);
            }
            XmlEvent::Start {
                name: "phoneticPr",
                ref attrs,
            } if item_start.is_some() && phonetic_depth == 0 => {
                ph_scan.on_phonetic_pr(attrs);
            }
            XmlEvent::Start { name: "t", .. }
                if item_start.is_some() && !reader.last_start_was_empty() =>
            {
                if phonetic_depth == 0 {
                    in_text = true;
                } else if phonetic_depth == 1 {
                    ph_scan.start_t();
                }
            }
            XmlEvent::End("t") => {
                in_text = false;
                ph_scan.end_t();
            }
            XmlEvent::Text(text) if in_text => {
                if table.text.len().saturating_add(text.len()) > MAX_SST_TOTAL_BYTES {
                    return Err(ConsorsOfficeError::ResourceBudgetExceeded(
                        "XLSX 공유 문자열(SST) 누적 바이트가 상한(128 MiB)을 초과했습니다."
                            .to_string(),
                    ));
                }
                table.text.push_str(&text);
            }
            XmlEvent::Text(text) if item_start.is_some() && phonetic_depth == 1 => {
                sst_ph_bytes = sst_ph_bytes.saturating_add(text.len());
                if table.text.len().saturating_add(sst_ph_bytes) > MAX_SST_TOTAL_BYTES {
                    return Err(ConsorsOfficeError::ResourceBudgetExceeded(
                        "XLSX 공유 문자열(SST) 누적 바이트가 상한(128 MiB)을 초과했습니다."
                            .to_string(),
                    ));
                }
                ph_scan.push_text(&text)?;
            }
            XmlEvent::End("si") => {
                if let Some(start) = item_start.take() {
                    let idx = table.ends.len();
                    table.close_item(start);
                    if !ph_scan.is_empty() {
                        if let Some(ph) = table.get(idx).and_then(|base| ph_scan.finish_reset(base))
                        {
                            table.phonetics.insert(idx, ph);
                        }
                    }
                }
            }
            _ => {}
        }
    }
    Ok(table)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn escape_decoder_handles_surrogates_literal_underscores_and_invalid_hex() {
        assert_eq!(
            decode_xlsx_escapes(Cow::Borrowed("a_x000A_b_xD83D__xDE00_c_xZZZZ_d_xD800_e")),
            "a\nb😀c_xZZZZ_d\u{FFFD}e"
        );
        assert_eq!(decode_xlsx_escapes(Cow::Borrowed("plain")), "plain");
        assert_eq!(
            decode_xlsx_escapes(Cow::Borrowed("tail_xD83D_")),
            "tail\u{FFFD}"
        );
    }
}
