//! Windows code pages for legacy 8-bit text: the single-byte pages 874 and 1250..=1258, and the
//! double-byte pages 932 (Shift_JIS), 936 (GBK), 949 (UHC, see [`crate::cp949`]) and 950 (Big5).
//!
//! Thin adapter over the workspace dependency `encoding_rs` ((Apache-2.0 OR MIT) AND
//! BSD-3-Clause WHATWG Encoding Standard table data; see `THIRD_PARTY_NOTICES.md`).

use encoding_rs::{
    Encoding, BIG5, GBK, SHIFT_JIS, WINDOWS_1250, WINDOWS_1251, WINDOWS_1252, WINDOWS_1253,
    WINDOWS_1254, WINDOWS_1255, WINDOWS_1256, WINDOWS_1257, WINDOWS_1258, WINDOWS_874,
};

use crate::cp949::decode_cp949_pair;

static SBCS_ENCODINGS: [&Encoding; 10] = [
    WINDOWS_874,
    WINDOWS_1250,
    WINDOWS_1251,
    WINDOWS_1252,
    WINDOWS_1253,
    WINDOWS_1254,
    WINDOWS_1255,
    WINDOWS_1256,
    WINDOWS_1257,
    WINDOWS_1258,
];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum CodePage {
    SingleByte(u8),
    ShiftJis,
    Gbk,
    Uhc,
    Big5,
}

#[inline]
fn decode_exact_bmp(encoding: &'static Encoding, input: &[u8]) -> Option<char> {
    let text = encoding.decode_without_bom_handling_and_without_replacement(input)?;
    let mut chars = text.chars();
    let ch = chars.next()?;
    (chars.next().is_none() && ch <= '\u{FFFF}').then_some(ch)
}

impl CodePage {
    pub(super) fn from_number(number: u32) -> Option<Self> {
        Some(match number {
            874 => Self::SingleByte(0),
            1250..=1258 => Self::SingleByte((number - 1249) as u8),
            932 => Self::ShiftJis,
            936 => Self::Gbk,
            949 => Self::Uhc,
            950 => Self::Big5,
            _ => return None,
        })
    }

    pub(super) fn from_rtf_charset(charset: u8) -> Option<Self> {
        let number = match charset {
            128 => 932,
            129 => 949,
            134 => 936,
            136 => 950,
            161 => 1253,
            162 => 1254,
            163 => 1258,
            177 => 1255,
            178 => 1256,
            186 => 1257,
            204 => 1251,
            222 => 874,
            238 => 1250,
            _ => return None,
        };
        Self::from_number(number)
    }

    #[inline]
    pub(super) fn is_lead(self, byte: u8) -> bool {
        match self {
            Self::SingleByte(_) => false,
            Self::ShiftJis => matches!(byte, 0x81..=0x9F | 0xE0..=0xFC),
            Self::Gbk | Self::Big5 | Self::Uhc => matches!(byte, 0x81..=0xFE),
        }
    }

    pub(super) fn decode_single(self, byte: u8) -> Option<char> {
        if byte < 0x80 {
            return Some(char::from(byte));
        }
        match self {
            Self::SingleByte(page) => {
                let enc = *SBCS_ENCODINGS.get(usize::from(page))?;
                let input = [byte];
                decode_exact_bmp(enc, &input)
            }
            Self::ShiftJis => match byte {
                0x80 => Some('\u{80}'),
                0xA1..=0xDF => char::from_u32(0xFF61 + u32::from(byte - 0xA1)),
                _ => None,
            },
            Self::Gbk => (byte == 0x80).then_some('\u{20AC}'),
            Self::Uhc => Some(char::from(byte)),
            Self::Big5 => None,
        }
    }

    #[inline]
    pub(super) fn decode_pair(self, lead: u8, trail: u8) -> Option<char> {
        match self {
            Self::SingleByte(_) => None,
            Self::Uhc => decode_cp949_pair(lead, trail),
            Self::ShiftJis => {
                if !matches!(lead, 0x81..=0x9F | 0xE0..=0xFC)
                    || !matches!(trail, 0x40..=0x7E | 0x80..=0xFC)
                {
                    return None;
                }
                let input = [lead, trail];
                decode_exact_bmp(SHIFT_JIS, &input)
            }
            Self::Gbk => {
                if !matches!(lead, 0x81..=0xFE) || !matches!(trail, 0x40..=0x7E | 0x80..=0xFE) {
                    return None;
                }
                let input = [lead, trail];
                decode_exact_bmp(GBK, &input)
            }
            Self::Big5 => {
                if !matches!(lead, 0x81..=0xFE) || !matches!(trail, 0x40..=0x7E | 0xA1..=0xFE) {
                    return None;
                }
                let input = [lead, trail];
                decode_exact_bmp(BIG5, &input)
            }
        }
    }

    pub(super) fn decode_bytes_lossy(self, bytes: &[u8]) -> String {
        let mut out = String::with_capacity(bytes.len() + bytes.len() / 2);
        let mut i = 0usize;
        while i < bytes.len() {
            let byte = bytes[i];
            if self.is_lead(byte) {
                if let Some(ch) = bytes
                    .get(i + 1)
                    .and_then(|trail| self.decode_pair(byte, *trail))
                {
                    out.push(ch);
                    i += 2;
                    continue;
                }
            }
            out.push(self.decode_single(byte).unwrap_or('\u{FFFD}'));
            i += 1;
        }
        out
    }
}
