//! RTF page setup, character formatting words, code-page byte decoding, and escape helpers.

use super::char_state::CharState;
use super::{Dest, Reader};
use crate::code_pages::CodePage;
use crate::letter_spacing;
use crate::rich_document::MAX_PAGE_MARGIN_TWIPS;
use crate::rich_read_page_setup::fitting_setup;
use crate::{
    ConsorsOfficeError, RichBinding, RichBindingKind, RichPageFrame, RichPageMargins, RichPaper,
    RichScript,
};

/// `\ansicpgN` is written in the first control words; the raw-byte sniff looks this far.
const ANSICPG_SNIFF_BYTES: usize = 512;

#[derive(Default)]
pub(super) struct RtfPageSetup {
    pub(super) paper_w: Option<u32>,
    pub(super) paper_h: Option<u32>,
    pub(super) marg_l: Option<u32>,
    pub(super) marg_r: Option<u32>,
    pub(super) marg_t: Option<u32>,
    pub(super) marg_b: Option<u32>,
    pub(super) header_y: Option<u32>,
    pub(super) footer_y: Option<u32>,
    pub(super) gutter: u32,
    pub(super) facing: bool,
}

impl RtfPageSetup {
    pub(super) fn into_frame(self) -> RichPageFrame {
        let paper = self
            .paper_w
            .zip(self.paper_h)
            .filter(|(w, h)| {
                *w > 0 && *h > 0 && *w <= MAX_PAGE_MARGIN_TWIPS && *h <= MAX_PAGE_MARGIN_TWIPS
            })
            .map(|(width, height)| RichPaper { width, height });
        let margins = match (self.marg_t, self.marg_b, self.marg_l, self.marg_r) {
            (Some(top), Some(bottom), Some(left), Some(right)) => Some(RichPageMargins {
                top,
                bottom,
                header: self.header_y.unwrap_or(851),
                footer: self.footer_y.unwrap_or(992),
                left,
                right,
            })
            .filter(|m| m.within_bounds()),
            _ => None,
        };
        let binding = RichBinding {
            kind: if self.facing {
                RichBindingKind::Duplex
            } else {
                RichBindingKind::Single
            },
            gutter: self.gutter.min(MAX_PAGE_MARGIN_TWIPS),
        };
        let (margins, paper) = fitting_setup(margins, paper, binding);
        let binding = if margins.is_some() || paper.is_some() {
            binding
        } else {
            RichBinding::default()
        };
        RichPageFrame {
            margins,
            paper,
            binding,
            ..RichPageFrame::default()
        }
    }
}

impl Reader {
    pub(super) fn char_word(&mut self, word: &str, param: Option<i32>, on: bool) {
        let top = self.top();
        let st = &mut top.chars;
        // The underline words (`\ul`, `\uldb`, `\ulwave`, ...) turn the line on and name its style.
        if st.advanced.fx.apply_rtf_underline(word) {
            st.underline = on;
            return;
        }
        match word {
            "b" => st.bold = on,
            "i" => st.italic = on,
            "ulnone" => st.underline = false,
            "strike" => st.strike = on,
            "super" => {
                st.script = if on {
                    RichScript::Superscript
                } else {
                    RichScript::Normal
                }
            }
            "sub" => {
                st.script = if on {
                    RichScript::Subscript
                } else {
                    RichScript::Normal
                }
            }
            "nosupersub" => st.script = RichScript::Normal,
            "fs" => {
                st.size = param.and_then(|v| u16::try_from(v).ok()).filter(|v| *v > 0);
            }
            "expndtw" => st.spacing = param.and_then(|v| letter_spacing(i64::from(v))),
            "expnd" => st.spacing = param.and_then(|v| letter_spacing(i64::from(v) * 5)),
            "f" => st.font = param,
            "af" | "loch" | "hich" | "dbch" | "ltrch" | "rtlch" => {
                st.apply_script_word(word, param)
            }
            "cf" => st.color = param.and_then(|v| usize::try_from(v).ok()),
            "highlight" | "chcbpat" | "cb" => {
                st.highlight = param.and_then(|v| usize::try_from(v).ok());
            }
            "plain" => *st = CharState::default(),
            _ => st.advanced.apply_rtf_word(word, param),
        }
    }

    /// The code page of the `\'hh` bytes now: the charset of the current font (`\fcharsetN`,
    /// the font being defined inside the font table) when it names one, else `\ansicpgN`. The
    /// error is the code page number that has no table.
    fn active_code_page(&self) -> Result<CodePage, u32> {
        let top = &self.stack[self.stack.len() - 1];
        let font = match top.dest {
            Dest::FontTbl => self.font_idx,
            _ => top.chars.font.unwrap_or(self.default_font),
        };
        self.font_charsets
            .get(&font)
            .and_then(|charset| CodePage::from_rtf_charset(*charset))
            .map_or_else(
                || CodePage::from_number(self.code_page).ok_or(self.code_page),
                Ok,
            )
    }

    /// Decodes the `\'hh` byte `lead` (the `\'hh` text is at the start of `rest`) and the `\'hh`
    /// right after it when the code page's characters have two bytes. Returns the character and
    /// the bytes of `rest` used. A code page without a table is reported once and its high bytes
    /// become U+FFFD (a guess would show wrong letters), as does a byte no table cell maps.
    fn code_page_char(&mut self, lead: u8, rest: &str) -> (char, usize) {
        const ESCAPE_LEN: usize = 3;
        if lead < 0x80 {
            return (char::from(lead), ESCAPE_LEN);
        }
        let page = match self.active_code_page() {
            Ok(page) => page,
            Err(number) => {
                self.unsupported_code_page.get_or_insert(number);
                return ('\u{FFFD}', ESCAPE_LEN);
            }
        };
        if page.is_lead(lead) {
            let pair = rest
                .get(ESCAPE_LEN..ESCAPE_LEN + 4)
                .and_then(|s| s.strip_prefix("\\'"))
                .and_then(hex_byte)
                .and_then(|trail| page.decode_pair(lead, trail));
            if let Some(ch) = pair {
                return (ch, ESCAPE_LEN + 4);
            }
        }
        let ch = page.decode_single(lead).unwrap_or_else(|| {
            self.undecodable_bytes += 1;
            '\u{FFFD}'
        });
        (ch, ESCAPE_LEN)
    }

    pub(super) fn escape_symbol(&mut self, rest: &str) -> Result<usize, ConsorsOfficeError> {
        let Some(sym) = rest.chars().next() else {
            return Ok(0);
        };
        let mut buf = [0u8; 4];
        match sym {
            '\\' | '{' | '}' => self.emit(sym.encode_utf8(&mut buf))?,
            '~' => self.emit("\u{00A0}")?,
            '_' => self.emit("\u{2011}")?,
            '*' => self.top().dest = Dest::Skip,
            '\n' | '\r' => self.body_word("par", None)?,
            '\'' => {
                let lead = rest
                    .get(1..3)
                    .filter(|_| escape_len(rest) == 3)
                    .and_then(hex_byte);
                if let Some(lead) = lead {
                    let (ch, used) = self.code_page_char(lead, rest);
                    self.emit(ch.encode_utf8(&mut buf))?;
                    return Ok(used);
                }
            }
            _ => {}
        }
        Ok(escape_len(rest))
    }
}

/// The byte of two hexadecimal digits (`from_str_radix` alone would take a sign).
fn hex_byte(digits: &str) -> Option<u8> {
    let bytes = digits.as_bytes();
    (bytes.len() == 2 && bytes.iter().all(u8::is_ascii_hexdigit))
        .then(|| u8::from_str_radix(digits, 16).ok())
        .flatten()
}

/// The `\ansicpgN` number near the start of raw RTF bytes.
fn sniff_ansicpg(bytes: &[u8]) -> Option<u32> {
    const KEY: &[u8] = b"\\ansicpg";
    let head = &bytes[..bytes.len().min(ANSICPG_SNIFF_BYTES)];
    let at = head.windows(KEY.len()).position(|w| w == KEY)? + KEY.len();
    let mut digits = head[at..].iter().take_while(|b| b.is_ascii_digit());
    digits.try_fold(0u32, |n, b| {
        n.checked_mul(10)?.checked_add(u32::from(b - b'0'))
    })
}

/// Text of RTF bytes that are not UTF-8: raw 8-bit bytes are in the code page `\ansicpgN` names
/// when the engine has its table, else in CP949 with a Latin-1 fallback.
pub(super) fn decode_raw_bytes(bytes: &[u8]) -> String {
    match sniff_ansicpg(bytes).and_then(CodePage::from_number) {
        Some(page) if page != CodePage::Uhc => page.decode_bytes_lossy(bytes),
        _ => crate::cp949::decode_cp949_or_latin1_bytes(bytes),
    }
}

/// Bytes of the control symbol after a backslash: `\'hh` is three, any other symbol its character.
pub(super) fn escape_len(after: &str) -> usize {
    match after.as_bytes() {
        [b'\'', hi, lo, ..] if hi.is_ascii_hexdigit() && lo.is_ascii_hexdigit() => 3,
        _ => after.chars().next().map_or(0, char::len_utf8),
    }
}

/// Bytes of the `{...}` group at the start of `rest` (to the end of the text when it is never closed).
pub(super) fn group_len(rest: &str) -> usize {
    let bytes = rest.as_bytes();
    let (mut depth, mut i) = (0usize, 0usize);
    while i < bytes.len() {
        match bytes[i] {
            b'\\' => i += 1,
            b'{' => depth += 1,
            b'}' => {
                depth -= 1;
                if depth == 0 {
                    return i + 1;
                }
            }
            _ => {}
        }
        i += 1;
    }
    rest.len()
}
