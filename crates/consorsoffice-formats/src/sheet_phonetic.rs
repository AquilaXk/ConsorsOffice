//! Worksheet phonetic guide DTOs (`<rPh>` / `<phoneticPr>`, PD-319).

pub const MAX_PHONETIC_RUNS_PER_CELL: usize = 256;
pub const MAX_PHONETIC_TEXT_BYTES: usize = 32_767 * 4;

/// Phonetic character conversion mode (`ST_PhoneticType`, ECMA-376 `§18.18.55`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default)]
pub enum PhoneticKind {
    FullwidthKatakana,
    HalfwidthKatakana,
    Hiragana,
    #[default]
    NoConversion,
}

impl PhoneticKind {
    pub const fn tag(self) -> &'static str {
        match self {
            Self::FullwidthKatakana => "fk",
            Self::HalfwidthKatakana => "hk",
            Self::Hiragana => "h",
            Self::NoConversion => "nc",
        }
    }

    pub fn from_tag(tag: &str) -> Option<Self> {
        match tag {
            "fk" => Some(Self::FullwidthKatakana),
            "hk" => Some(Self::HalfwidthKatakana),
            "h" => Some(Self::Hiragana),
            "nc" => Some(Self::NoConversion),
            _ => None,
        }
    }
}

/// Phonetic alignment (`ST_PhoneticAlignment`, ECMA-376 `§18.18.54`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default)]
pub enum PhoneticAlign {
    #[default]
    NoControl,
    Left,
    Center,
    Distributed,
}

impl PhoneticAlign {
    pub const fn tag(self) -> &'static str {
        match self {
            Self::NoControl => "nc",
            Self::Left => "l",
            Self::Center => "c",
            Self::Distributed => "d",
        }
    }

    pub fn from_tag(tag: &str) -> Option<Self> {
        match tag {
            "nc" => Some(Self::NoControl),
            "l" => Some(Self::Left),
            "c" => Some(Self::Center),
            "d" => Some(Self::Distributed),
            _ => None,
        }
    }
}

/// One `<rPh sb="..." eb="..."><t>...</t></rPh>` span addressed by UTF-16 code unit offsets.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct PhoneticRun {
    pub sb: u32,
    pub eb: u32,
    pub text: String,
}

/// Validated phonetic metadata bound to a base cell string.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct CellPhonetic {
    pub base: String,
    pub runs: Vec<PhoneticRun>,
    pub kind: PhoneticKind,
    pub align: PhoneticAlign,
}

impl CellPhonetic {
    /// Validates monotonic non-overlapping UTF-16 run boundaries against `base` and enforces caps.
    pub fn new(
        base: String,
        mut runs: Vec<PhoneticRun>,
        kind: PhoneticKind,
        align: PhoneticAlign,
    ) -> Option<Self> {
        if base.is_empty() || runs.is_empty() {
            return None;
        }
        if runs.windows(2).any(|w| w[0].sb > w[1].sb) {
            runs.sort_by_key(|r| (r.sb, r.eb));
        }
        let mut kept = Vec::with_capacity(runs.len().min(MAX_PHONETIC_RUNS_PER_CELL));
        let mut chars = base.chars();
        let mut pos = 0u32;
        let mut prev_eb = 0u32;
        let mut total_bytes = 0usize;
        for run in runs {
            if run.sb >= run.eb || run.sb < prev_eb {
                continue;
            }
            let mut start_iter = chars.clone();
            let mut start_pos = pos;
            if !advance_utf16(&mut start_iter, &mut start_pos, run.sb) {
                continue;
            }
            let mut end_iter = start_iter.clone();
            let mut end_pos = start_pos;
            if !advance_utf16(&mut end_iter, &mut end_pos, run.eb) {
                continue;
            }
            total_bytes = total_bytes.saturating_add(run.text.len());
            if total_bytes > MAX_PHONETIC_TEXT_BYTES {
                break;
            }
            chars = end_iter;
            pos = end_pos;
            prev_eb = run.eb;
            kept.push(run);
            if kept.len() >= MAX_PHONETIC_RUNS_PER_CELL {
                break;
            }
        }
        (!kept.is_empty()).then_some(Self {
            base,
            runs: kept,
            kind,
            align,
        })
    }

    #[inline]
    pub fn matches_base(&self, raw: &str) -> bool {
        !raw.is_empty() && self.base == raw
    }

    #[inline]
    pub fn byte_len(&self) -> usize {
        self.base.len() + self.runs.iter().map(|r| r.text.len() + 16).sum::<usize>()
    }

    /// Evaluates `PHONETIC(...)` by splicing `<rPh>` spans into `base` and applying kana mode.
    pub fn reading(&self) -> String {
        let mut out = String::with_capacity(self.base.len().saturating_mul(2));
        let mut u16_pos = 0u32;
        let mut run_idx = 0usize;
        let mut span_start: Option<usize> = None;
        let mut iter = self.base.char_indices().peekable();
        while let Some(&(byte_idx, _)) = iter.peek() {
            while let Some(run) = self.runs.get(run_idx) {
                if u16_pos < run.sb {
                    break;
                }
                if u16_pos == run.sb {
                    if let Some(start) = span_start.take() {
                        push_converted_kana(&mut out, &self.base[start..byte_idx], self.kind);
                    }
                    push_converted_kana(&mut out, &run.text, self.kind);
                    while let Some(&(_, inner)) = iter.peek() {
                        if u16_pos >= run.eb {
                            break;
                        }
                        u16_pos += inner.len_utf16() as u32;
                        iter.next();
                    }
                    run_idx += 1;
                    continue;
                }
                run_idx += 1;
            }
            let Some(&(next_byte, next_ch)) = iter.peek() else {
                break;
            };
            if self.runs.get(run_idx).is_some_and(|r| u16_pos == r.sb) {
                continue;
            }
            span_start.get_or_insert(next_byte);
            u16_pos += next_ch.len_utf16() as u32;
            iter.next();
            if out.len() > MAX_PHONETIC_TEXT_BYTES {
                break;
            }
        }
        if let Some(start) = span_start {
            push_converted_kana(&mut out, &self.base[start..], self.kind);
        }
        out
    }
}

fn advance_utf16(chars: &mut std::str::Chars<'_>, pos: &mut u32, target: u32) -> bool {
    while *pos < target {
        let Some(ch) = chars.next() else {
            return false;
        };
        let Some(next) = pos.checked_add(ch.len_utf16() as u32) else {
            return false;
        };
        *pos = next;
    }
    *pos == target
}

const HALF_KANA_FULL: [char; 63] = [
    '\u{3002}', '\u{300C}', '\u{300D}', '\u{3001}', '\u{30FB}', '\u{30F2}', '\u{30A1}', '\u{30A3}',
    '\u{30A5}', '\u{30A7}', '\u{30A9}', '\u{30E3}', '\u{30E5}', '\u{30E7}', '\u{30C3}', '\u{30FC}',
    '\u{30A2}', '\u{30A4}', '\u{30A6}', '\u{30A8}', '\u{30AA}', '\u{30AB}', '\u{30AD}', '\u{30AF}',
    '\u{30B1}', '\u{30B3}', '\u{30B5}', '\u{30B7}', '\u{30B9}', '\u{30BB}', '\u{30BD}', '\u{30BF}',
    '\u{30C1}', '\u{30C4}', '\u{30C6}', '\u{30C8}', '\u{30CA}', '\u{30CB}', '\u{30CC}', '\u{30CD}',
    '\u{30CE}', '\u{30CF}', '\u{30D2}', '\u{30D5}', '\u{30D8}', '\u{30DB}', '\u{30DE}', '\u{30DF}',
    '\u{30E0}', '\u{30E1}', '\u{30E2}', '\u{30E4}', '\u{30E6}', '\u{30E8}', '\u{30E9}', '\u{30EA}',
    '\u{30EB}', '\u{30EC}', '\u{30ED}', '\u{30EF}', '\u{30F3}', '\u{309B}', '\u{309C}',
];

const FULL_TO_HALF_LUT: [u16; 96] = {
    let mut lut = [0u16; 96];
    let mut idx = 4usize;
    while idx < HALF_KANA_FULL.len() {
        let cp = HALF_KANA_FULL[idx] as u32;
        if cp >= 0x30A0 && cp <= 0x30FF {
            lut[(cp - 0x30A0) as usize] = (0xFF61 + idx as u32) as u16;
        }
        idx += 1;
    }
    lut
};

fn combine_dakuten(prev: char) -> Option<char> {
    match prev {
        '\u{FF73}' => Some('\u{30F4}'),
        '\u{FF76}'..='\u{FF84}' | '\u{FF8A}'..='\u{FF8E}' => HALF_KANA_FULL
            .get((prev as usize) - 0xFF61)
            .and_then(|&full| char::from_u32(full as u32 + 1)),
        '\u{FF9C}' => Some('\u{30F7}'),
        '\u{FF66}' => Some('\u{30FA}'),
        _ => None,
    }
}

fn combine_handakuten(prev: char) -> Option<char> {
    if ('\u{FF8A}'..='\u{FF8E}').contains(&prev) {
        HALF_KANA_FULL
            .get((prev as usize) - 0xFF61)
            .and_then(|&full| char::from_u32(full as u32 + 2))
    } else {
        None
    }
}

fn push_converted_kana(out: &mut String, input: &str, kind: PhoneticKind) {
    if kind == PhoneticKind::NoConversion || input.is_ascii() {
        out.push_str(input);
        return;
    }
    let mut full = String::with_capacity(input.len());
    let mut chars = input.chars().peekable();
    while let Some(c) = chars.next() {
        let cp = c as u32;
        if (0x3041..=0x3096).contains(&cp) {
            full.push(char::from_u32(cp + 0x60).unwrap_or(c));
        } else if cp == 0x309D {
            full.push('\u{30FD}');
        } else if cp == 0x309E {
            full.push('\u{30FE}');
        } else if (0xFF65..=0xFF9D).contains(&cp) {
            if matches!(chars.peek(), Some('\u{FF9E}')) {
                if let Some(voiced) = combine_dakuten(c) {
                    chars.next();
                    full.push(voiced);
                    continue;
                }
            } else if matches!(chars.peek(), Some('\u{FF9F}')) {
                if let Some(semi) = combine_handakuten(c) {
                    chars.next();
                    full.push(semi);
                    continue;
                }
            }
            full.push(HALF_KANA_FULL[(cp - 0xFF61) as usize]);
        } else if cp == 0xFF9E {
            full.push('\u{309B}');
        } else if cp == 0xFF9F {
            full.push('\u{309C}');
        } else {
            full.push(c);
        }
    }
    match kind {
        PhoneticKind::FullwidthKatakana | PhoneticKind::NoConversion => out.push_str(&full),
        PhoneticKind::Hiragana => {
            for c in full.chars() {
                let cp = c as u32;
                if (0x30A1..=0x30F6).contains(&cp) {
                    out.push(char::from_u32(cp - 0x60).unwrap_or(c));
                } else if cp == 0x30FD {
                    out.push('\u{309D}');
                } else if cp == 0x30FE {
                    out.push('\u{309E}');
                } else {
                    out.push(c);
                }
            }
        }
        PhoneticKind::HalfwidthKatakana => {
            for c in full.chars() {
                push_halfwidth_katakana(out, c);
            }
        }
    }
}

#[inline]
fn push_halfwidth_katakana(out: &mut String, c: char) {
    let cp = c as u32;
    let (base_cp, mark) = match cp {
        0x30AC | 0x30AE | 0x30B0 | 0x30B2 | 0x30B4 | 0x30B6 | 0x30B8 | 0x30BA | 0x30BC | 0x30BE
        | 0x30C0 | 0x30C2 | 0x30C5 | 0x30C7 | 0x30C9 | 0x30D0 | 0x30D3 | 0x30D6 | 0x30D9
        | 0x30DC => (cp - 1, Some('\u{FF9E}')),
        0x30D1 | 0x30D4 | 0x30D7 | 0x30DA | 0x30DD => (cp - 2, Some('\u{FF9F}')),
        0x30F4 => (0x30A6, Some('\u{FF9E}')),
        0x30F7 => (0x30EF, Some('\u{FF9E}')),
        0x30FA => (0x30F2, Some('\u{FF9E}')),
        _ => (cp, None),
    };
    let mapped = match base_cp {
        0x30A0..=0x30FF => u32::from(FULL_TO_HALF_LUT[(base_cp - 0x30A0) as usize]),
        0x309B => 0xFF9E,
        0x309C => 0xFF9F,
        _ => 0,
    };
    if let Some(half) = (mapped != 0).then(|| char::from_u32(mapped)).flatten() {
        out.push(half);
        if let Some(m) = mark {
            out.push(m);
        }
    } else {
        out.push(c);
    }
}
