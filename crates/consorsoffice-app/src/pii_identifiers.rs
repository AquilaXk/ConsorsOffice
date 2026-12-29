//! Shape-checked card, bank account, passport, driver's licence, and business
//! registration number matchers used by the PII scrubber.
//!
//! This Rust implementation is the single production PII scrubbing engine (invoked via
//! the `scrub_pii` IPC); `fixtures/pii-scrub-vectors.json` keeps the offline test-support
//! mirror (`scripts/test-support/pii-local-scan.js`) in agreement. Every matcher inspects
//! a bounded window, so the scrubber stays linear in the input length.

/// Hyphen-separated digit layouts of Korean bank account numbers.
const BANK_ACCOUNT_GROUPS: [&[usize]; 9] = [
    &[3, 2, 6],
    &[3, 3, 6],
    &[3, 6, 3],
    &[3, 6, 5],
    &[4, 3, 6],
    &[4, 2, 7],
    &[6, 2, 6],
    &[3, 4, 4, 2],
    &[3, 6, 2, 3],
];

const DRIVER_LICENSE_GROUPS: [usize; 4] = [2, 2, 6, 2];
const BUSINESS_REGISTRATION_GROUPS: [usize; 3] = [3, 2, 5];
const KR_BIZNO_WEIGHTS: [u8; 9] = [1, 3, 7, 1, 3, 7, 1, 3, 5];

const BANK_CONTEXT_KO: &[&str] = &[
    "계좌",
    "입금",
    "출금",
    "예금주",
    "송금",
    "이체",
    "국민은행",
    "신한은행",
    "우리은행",
    "하나은행",
    "농협",
    "기업은행",
    "카카오뱅크",
    "토스뱅크",
    "케이뱅크",
    "우체국",
    "새마을금고",
    "신협",
    "수협",
    "부산은행",
    "대구은행",
    "광주은행",
    "전북은행",
    "제주은행",
    "경남은행",
    "은행",
];

const BIZNO_CONTEXT_KO: &[&str] = &["사업자", "법인등록", "등록번호"];

const ADDRESS_CONTEXT_KO: &[&str] = &["주소", "거주지", "소재지", "배송지", "본사"];

const KR_PROVINCE_PREFIXES: &[&str] = &[
    "서울특별시",
    "서울시",
    "부산광역시",
    "부산시",
    "대구광역시",
    "대구시",
    "인천광역시",
    "인천시",
    "광주광역시",
    "광주시",
    "대전광역시",
    "대전시",
    "울산광역시",
    "울산시",
    "세종특별자치시",
    "세종시",
    "경기도",
    "강원특별자치도",
    "강원도",
    "충청북도",
    "충청남도",
    "전북특별자치도",
    "전라북도",
    "전라남도",
    "경상북도",
    "경상남도",
    "제주특별자치도",
    "제주도",
];

/// Maximum columns scanned per row by [`scan_adjacent_cells_pii`] (Fail-Closed).
const MAX_ADJACENT_ROW_COLS: usize = 64;
/// Maximum UTF-8 byte length for a single matched Korean street/road-name address.
const MAX_KR_ADDRESS_BYTES: usize = 160;

fn is_hyphen(b: u8) -> bool {
    b == b'-'
}

fn is_card_separator(b: u8) -> bool {
    b == b'-' || b == b' '
}

/// Looks back up to 24 bytes on the same line/cell (stopping at `\t`, `\r`, `\n`) for an explicit
/// card label (`카드` or ASCII case-insensitive `card` at a word boundary).
fn has_card_context_before(bytes: &[u8], idx: usize) -> bool {
    let mut start = idx;
    let limit = idx.saturating_sub(24);
    while start > limit {
        let b = bytes[start - 1];
        if matches!(b, b'\t' | b'\r' | b'\n') {
            break;
        }
        start -= 1;
    }
    let window = &bytes[start..idx];
    if window.windows("카드".len()).any(|w| w == "카드".as_bytes()) {
        return true;
    }
    for (pos, w) in window.windows(4).enumerate() {
        if w.eq_ignore_ascii_case(b"card") {
            let left_ok = pos == 0 || !window[pos - 1].is_ascii_alphanumeric();
            let right_ok = pos + 4 == window.len() || !window[pos + 4].is_ascii_alphanumeric();
            if left_ok && right_ok {
                return true;
            }
        }
    }
    false
}

/// Looks back up to 24 bytes on the same line/cell (stopping at `\t`, `\r`, `\n`) for an explicit
/// passport label (`여권` or ASCII case-insensitive `passport` at a word boundary).
fn has_passport_context_before(bytes: &[u8], idx: usize) -> bool {
    let mut start = idx;
    let limit = idx.saturating_sub(24);
    while start > limit {
        let b = bytes[start - 1];
        if matches!(b, b'\t' | b'\r' | b'\n') {
            break;
        }
        start -= 1;
    }
    let window = &bytes[start..idx];
    if window.windows("여권".len()).any(|w| w == "여권".as_bytes()) {
        return true;
    }
    for (pos, w) in window.windows(8).enumerate() {
        if w.eq_ignore_ascii_case(b"passport") {
            let left_ok = pos == 0 || !window[pos - 1].is_ascii_alphanumeric();
            let right_ok = pos + 8 == window.len() || !window[pos + 8].is_ascii_alphanumeric();
            if left_ok && right_ok {
                return true;
            }
        }
    }
    false
}

/// Matches a 4-4-4-4 separated card number joined by a uniform `-` or single ASCII space ` `.
/// Tab/newline separators are rejected so dense TSV rows never false-positive. Requires a valid
/// card network leading digit and Luhn checksum unless explicitly preceded by a hyphenated card label.
fn match_separated_card(bytes: &[u8], idx: usize) -> Option<usize> {
    if idx + 19 > bytes.len() {
        return None;
    }
    let sep = bytes[idx + 4];
    if !is_card_separator(sep) {
        return None;
    }
    if bytes[idx + 9] != sep || bytes[idx + 14] != sep {
        return None;
    }
    if !all_digits(bytes, idx, 4)
        || !all_digits(bytes, idx + 5, 4)
        || !all_digits(bytes, idx + 10, 4)
        || !all_digits(bytes, idx + 15, 4)
    {
        return None;
    }
    if idx + 19 < bytes.len() && bytes[idx + 19].is_ascii_digit() {
        return None;
    }
    let mut digits = [0u8; 16];
    digits[0..4].copy_from_slice(&bytes[idx..idx + 4]);
    digits[4..8].copy_from_slice(&bytes[idx + 5..idx + 9]);
    digits[8..12].copy_from_slice(&bytes[idx + 10..idx + 14]);
    digits[12..16].copy_from_slice(&bytes[idx + 15..idx + 19]);
    let luhn_valid = matches!(digits[0], b'2'..=b'6' | b'9') && passes_luhn(&digits);
    if luhn_valid || (sep == b'-' && has_card_context_before(bytes, idx)) {
        Some(19)
    } else {
        None
    }
}

/// Returns true if 8 ASCII digits represent a plausible `YYYYMMDD` calendar date (1900..=2099).
fn is_yyyymmdd_digits(d: &[u8]) -> bool {
    if d.len() != 8 {
        return false;
    }
    let year = (u16::from(d[0] - b'0') * 1000)
        + (u16::from(d[1] - b'0') * 100)
        + (u16::from(d[2] - b'0') * 10)
        + u16::from(d[3] - b'0');
    let month = (d[4] - b'0') * 10 + (d[5] - b'0');
    let day = (d[6] - b'0') * 10 + (d[7] - b'0');
    (1900..=2099).contains(&year) && (1..=12).contains(&month) && (1..=31).contains(&day)
}

/// Common 2-letter SKU / order / invoice / document code prefixes that collide with `[A-Z]{2}\d{7}`.
fn is_common_code_prefix(a: u8, b: u8) -> bool {
    matches!(
        [a, b],
        [b'P', b'O']
            | [b'S', b'O']
            | [b'P', b'R']
            | [b'W', b'O']
            | [b'D', b'O']
            | [b'C', b'O']
            | [b'I', b'N']
            | [b'I', b'V']
            | [b'I', b'D']
            | [b'N', b'O']
            | [b'S', b'N']
            | [b'P', b'N']
            | [b'Q', b'T']
            | [b'R', b'Q']
            | [b'T', b'X']
            | [b'R', b'X']
            | [b'O', b'R']
            | [b'K', b'R']
            | [b'U', b'S']
            | [b'C', b'N']
            | [b'J', b'P']
            | [b'E', b'U']
    )
}

fn all_digits(bytes: &[u8], from: usize, len: usize) -> bool {
    from + len <= bytes.len() && bytes[from..from + len].iter().all(u8::is_ascii_digit)
}

/// Matches `groups` of digits joined by single separators, followed by a non-digit.
fn match_digit_groups(
    bytes: &[u8],
    idx: usize,
    groups: &[usize],
    is_sep: fn(u8) -> bool,
) -> Option<usize> {
    let mut p = idx;
    for (i, &len) in groups.iter().enumerate() {
        if i > 0 {
            if p >= bytes.len() || !is_sep(bytes[p]) {
                return None;
            }
            p += 1;
        }
        if !all_digits(bytes, p, len) {
            return None;
        }
        p += len;
    }
    if p < bytes.len() && bytes[p].is_ascii_digit() {
        return None;
    }
    Some(p - idx)
}

/// Branchless Luhn doubled-digit lookup table (`(d * 2) - if d * 2 > 9 { 9 } else { 0 }`).
const LUHN_DOUBLE: [u8; 10] = [0, 2, 4, 6, 8, 1, 3, 5, 7, 9];

/// Bitmask for single-letter Korean passport type prefixes (`M`, `S`, `R`, `O`, `D`, `G`).
const PASSPORT_PREFIX_MASK: u32 = (1 << (b'M' - b'A'))
    | (1 << (b'S' - b'A'))
    | (1 << (b'R' - b'A'))
    | (1 << (b'O' - b'A'))
    | (1 << (b'D' - b'A'))
    | (1 << (b'G' - b'A'));

/// Bitmask of valid first digit-group lengths for structured identifiers (`2`, `3`, `4`, `6`).
const VALID_FIRST_GROUP_MASK: u32 = (1 << 2) | (1 << 3) | (1 << 4) | (1 << 6);

/// Luhn (mod 10) checksum over ASCII digits using branchless table lookup.
pub(crate) fn passes_luhn(digits: &[u8]) -> bool {
    let mut sum = 0u32;
    for (i, &d) in digits.iter().rev().enumerate() {
        let digit = (d - b'0') as usize;
        let v = if (i & 1) != 0 {
            u32::from(LUHN_DOUBLE[digit])
        } else {
            digit as u32
        };
        sum += v;
    }
    sum.is_multiple_of(10)
}

/// 13-19 contiguous digits with a card-network first digit (2-6 or 9) and a valid Luhn checksum.
fn match_contiguous_card(bytes: &[u8], idx: usize) -> Option<usize> {
    if !matches!(bytes[idx], b'2'..=b'6' | b'9') {
        return None;
    }
    let mut end = idx;
    while end < bytes.len() && end - idx < 20 && bytes[end].is_ascii_digit() {
        end += 1;
    }
    let len = end - idx;
    if !(13..=19).contains(&len) || (end < bytes.len() && bytes[end].is_ascii_digit()) {
        return None;
    }
    passes_luhn(&bytes[idx..end]).then_some(len)
}

/// `[MSRODG]` + 8 digits, `[MSRODG]` + 3 digits + letter + 4 digits, or 2 letters + 7 digits.
/// Rejects common date-stamped codes (`M20260101`) and SKU/order prefixes (`PO2026001`) unless
/// accompanied by passport-adjacent context on the same line/cell.
fn match_passport(bytes: &[u8], idx: usize) -> Option<usize> {
    if idx > 0 && bytes[idx - 1].is_ascii_alphanumeric() {
        return None;
    }
    if idx + 9 > bytes.len() {
        return None;
    }
    let first = bytes[idx];
    let is_type = first.is_ascii_uppercase() && ((PASSPORT_PREFIX_MASK >> (first - b'A')) & 1) != 0;
    let legacy = is_type && all_digits(bytes, idx + 1, 8);
    let new_format = is_type
        && all_digits(bytes, idx + 1, 3)
        && bytes[idx + 4].is_ascii_uppercase()
        && all_digits(bytes, idx + 5, 4);
    let two_letter = first.is_ascii_uppercase()
        && bytes[idx + 1].is_ascii_uppercase()
        && all_digits(bytes, idx + 2, 7);
    if !(legacy || new_format || two_letter) {
        return None;
    }
    if idx + 9 < bytes.len() && bytes[idx + 9].is_ascii_alphanumeric() {
        return None;
    }
    if legacy
        && is_yyyymmdd_digits(&bytes[idx + 1..idx + 9])
        && !has_passport_context_before(bytes, idx)
    {
        return None;
    }
    if two_letter
        && is_common_code_prefix(first, bytes[idx + 1])
        && !has_passport_context_before(bytes, idx)
    {
        return None;
    }
    Some(9)
}

fn line_context_window(bytes: &[u8], idx: usize, max_lookback: usize) -> &[u8] {
    let mut start = idx;
    let limit = idx.saturating_sub(max_lookback);
    while start > limit {
        let b = bytes[start - 1];
        if matches!(b, b'\t' | b'\r' | b'\n') {
            break;
        }
        start -= 1;
    }
    &bytes[start..idx]
}

fn has_ascii_word_ci(window: &[u8], word: &[u8]) -> bool {
    if word.is_empty() || window.len() < word.len() {
        return false;
    }
    for (pos, w) in window.windows(word.len()).enumerate() {
        if w.eq_ignore_ascii_case(word) {
            let left_ok = pos == 0 || !window[pos - 1].is_ascii_alphanumeric();
            let right_ok = pos + word.len() == window.len()
                || !window[pos + word.len()].is_ascii_alphanumeric();
            if left_ok && right_ok {
                return true;
            }
        }
    }
    false
}

fn has_bizno_context_before(bytes: &[u8], idx: usize) -> bool {
    let window = line_context_window(bytes, idx, 32);
    BIZNO_CONTEXT_KO
        .iter()
        .any(|kw| window.windows(kw.len()).any(|w| w == kw.as_bytes()))
        || has_ascii_word_ci(window, b"bizno")
        || has_ascii_word_ci(window, b"brn")
}

fn has_bank_account_context_before(bytes: &[u8], idx: usize) -> bool {
    let window = line_context_window(bytes, idx, 40);
    BANK_CONTEXT_KO
        .iter()
        .any(|kw| window.windows(kw.len()).any(|w| w == kw.as_bytes()))
        || has_ascii_word_ci(window, b"account")
        || has_ascii_word_ci(window, b"acct")
        || has_ascii_word_ci(window, b"bank")
}

fn has_address_context_before(bytes: &[u8], idx: usize) -> bool {
    let window = line_context_window(bytes, idx, 28);
    ADDRESS_CONTEXT_KO
        .iter()
        .any(|kw| window.windows(kw.len()).any(|w| w == kw.as_bytes()))
        || has_ascii_word_ci(window, b"address")
        || has_ascii_word_ci(window, b"addr")
}

/// Official Korean business registration number (`사업자등록번호`, 10 digits) mod-10 weighted checksum.
/// Weights `[1, 3, 7, 1, 3, 7, 1, 3, 5]` plus `floor(d[8] * 5 / 10)` added to check digit `d[9]`.
pub(crate) fn passes_kr_bizno_checksum(digits: &[u8]) -> bool {
    if digits.len() != 10 || !digits.iter().all(u8::is_ascii_digit) {
        return false;
    }
    if digits.iter().all(|&d| d == b'0') {
        return false;
    }
    let mut sum = 0u32;
    for i in 0..9 {
        sum += u32::from(digits[i] - b'0') * u32::from(KR_BIZNO_WEIGHTS[i]);
    }
    sum += (u32::from(digits[8] - b'0') * 5) / 10;
    sum += u32::from(digits[9] - b'0');
    sum.is_multiple_of(10)
}

/// Matches a `NNN-NN-NNNNN` Korean business registration number when either the official mod-10
/// weighted checksum holds or an explicit business-registration label precedes it on the same line.
fn match_business_registration(bytes: &[u8], idx: usize) -> Option<usize> {
    let len = match_digit_groups(bytes, idx, &BUSINESS_REGISTRATION_GROUPS, is_hyphen)?;
    let mut digits = [0u8; 10];
    digits[0..3].copy_from_slice(&bytes[idx..idx + 3]);
    digits[3..5].copy_from_slice(&bytes[idx + 4..idx + 6]);
    digits[5..10].copy_from_slice(&bytes[idx + 7..idx + 12]);
    if passes_kr_bizno_checksum(&digits) || has_bizno_context_before(bytes, idx) {
        Some(len)
    } else {
        None
    }
}

/// Matches a context-gated unhyphenated Korean bank account number (10..=14 contiguous digits)
/// preceded by a Korean bank name or account label on the same line/cell.
fn match_unhyphenated_bank_account(bytes: &[u8], idx: usize) -> Option<usize> {
    if !has_bank_account_context_before(bytes, idx) {
        return None;
    }
    let mut end = idx;
    while end < bytes.len() && end - idx < 15 && bytes[end].is_ascii_digit() {
        end += 1;
    }
    let len = end - idx;
    if !(10..=14).contains(&len) || (end < bytes.len() && bytes[end].is_ascii_digit()) {
        return None;
    }
    Some(len)
}

fn is_hangul_char(c: char) -> bool {
    ('\u{AC00}'..='\u{D7A3}').contains(&c)
}

fn is_building_or_lot_number(tok: &str) -> bool {
    let cleaned = tok.trim_end_matches([',', '.', ')', ']', ';']);
    if cleaned.is_empty() || cleaned.len() > 16 {
        return false;
    }
    let body = cleaned.strip_suffix("번지").unwrap_or(cleaned);
    let mut parts = body.split('-');
    let Some(first) = parts.next() else {
        return false;
    };
    if first.is_empty() || first.len() > 5 || !first.bytes().all(|b| b.is_ascii_digit()) {
        return false;
    }
    match parts.next() {
        None => true,
        Some(second) => {
            !second.is_empty()
                && second.len() <= 5
                && second.bytes().all(|b| b.is_ascii_digit())
                && parts.next().is_none()
        }
    }
}

fn is_address_detail_token(tok: &str) -> bool {
    let cleaned = tok.trim_end_matches([',', '.', ')', ']', ';']);
    for suffix in ["동", "호", "층", "가"] {
        if let Some(head) = cleaned.strip_suffix(suffix) {
            if !head.is_empty()
                && head.len() <= 6
                && head
                    .bytes()
                    .all(|b| b.is_ascii_digit() || matches!(b, b'-' | b'B' | b'b'))
            {
                return true;
            }
        }
    }
    false
}

fn is_road_or_dong_token(tok: &str) -> bool {
    let chars: Vec<char> = tok.chars().collect();
    if chars.len() < 2 || chars.len() > 16 {
        return false;
    }
    let last = chars[chars.len() - 1];
    if !matches!(last, '로' | '길' | '동' | '읍' | '면') {
        return false;
    }
    let has_hangul = chars[..chars.len() - 1].iter().any(|&c| is_hangul_char(c));
    has_hangul
        && chars
            .iter()
            .all(|&c| is_hangul_char(c) || c.is_ascii_digit())
}

fn is_district_token(tok: &str) -> bool {
    let chars: Vec<char> = tok.chars().collect();
    if chars.len() < 2 || chars.len() > 10 {
        return false;
    }
    matches!(chars[chars.len() - 1], '시' | '군' | '구') && chars.iter().all(|&c| is_hangul_char(c))
}

/// Linear O(N) bounded detector for Korean street/road-name addresses starting at UTF-8 boundary
/// `idx`. Matches either an official province/metropolitan prefix followed by a road/dong + building
/// number, or a context-gated road-name address preceded by an address keyword on the same line.
pub(crate) fn match_korean_address_at(text: &str, idx: usize) -> Option<usize> {
    if !text.is_char_boundary(idx) {
        return None;
    }
    // Must begin at a word/whitespace boundary.
    if idx > 0 {
        let prev = text[..idx].chars().next_back()?;
        if is_hangul_char(prev) || prev.is_ascii_alphanumeric() {
            return None;
        }
    }
    let rest = &text[idx..];
    let has_province = KR_PROVINCE_PREFIXES.iter().any(|p| rest.starts_with(p));
    let has_ctx = !has_province && has_address_context_before(text.as_bytes(), idx);
    if !has_province && !has_ctx {
        return None;
    }
    // Bound scan to current line/cell and MAX_KR_ADDRESS_BYTES.
    let mut line_end = 0usize;
    for (rel, ch) in rest.char_indices() {
        if rel >= MAX_KR_ADDRESS_BYTES || matches!(ch, '\n' | '\r' | '\t' | '"' | '\'' | '<' | '>')
        {
            break;
        }
        line_end = rel + ch.len_utf8();
    }
    let slice = &rest[..line_end];
    // Split into up to 8 space-separated tokens while tracking exact byte spans.
    let mut tokens: Vec<(usize, usize, &str)> = Vec::with_capacity(8);
    let mut p = 0usize;
    while p < slice.len() && tokens.len() < 8 {
        while p < slice.len() && slice.as_bytes()[p] == b' ' {
            p += 1;
        }
        if p >= slice.len() {
            break;
        }
        let start = p;
        while p < slice.len() && slice.as_bytes()[p] != b' ' {
            p += 1;
        }
        tokens.push((start, p, &slice[start..p]));
    }
    if tokens.len() < 2 {
        return None;
    }
    let mut ti = 0usize;
    if has_province {
        ti += 1;
        if ti < tokens.len() && is_district_token(tokens[ti].2) {
            ti += 1;
        }
        if ti < tokens.len() && is_district_token(tokens[ti].2) {
            ti += 1;
        }
    } else if is_district_token(tokens[ti].2) {
        ti += 1;
    }
    if ti + 1 >= tokens.len() || !is_road_or_dong_token(tokens[ti].2) {
        return None;
    }
    ti += 1;
    if !is_building_or_lot_number(tokens[ti].2) {
        return None;
    }
    // Strip trailing punctuation on final matched token.
    let trimmed_tok = tokens[ti].2.trim_end_matches([',', '.', ')', ']', ';']);
    let mut end_byte = tokens[ti].0 + trimmed_tok.len();
    ti += 1;
    // Include up to 2 optional detail tokens (e.g. `101동 202호` or `3층`).
    for _ in 0..2 {
        if ti < tokens.len() && is_address_detail_token(tokens[ti].2) {
            let det_clean = tokens[ti].2.trim_end_matches([',', '.', ')', ']', ';']);
            end_byte = tokens[ti].0 + det_clean.len();
            ti += 1;
        } else {
            break;
        }
    }
    (end_byte > 0).then_some(end_byte)
}

/// Classification of structured non-email/phone/RRN identifiers matched by [`match_identifier_kind_at`].
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum IdentifierKind {
    Card,
    Account,
    Passport,
    DriverLicense,
    BizNo,
    Address,
}

/// Detected split PII span spanning 2 or 3 adjacent spreadsheet cells on the same row.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AdjacentCellPiiHit {
    pub row: u32,
    pub cols: Vec<u32>,
    pub category: &'static str,
    pub combined: String,
}

/// Scans same-row adjacent spreadsheet cells (`(row, col, text)`, col gap `<= 1`, window 2..=3,
/// bounded to `MAX_ADJACENT_ROW_COLS` columns per row) for split Korean RRN (`900101` + `1234567`),
/// split phone (`010` + `1234` + `5678`), split Luhn card, or split checksum-valid business
/// registration numbers while keeping 0 false positives on dense 4-digit numeric TSV rows.
pub fn scan_adjacent_cells_pii(cells: &[(u32, u32, &str)]) -> Vec<AdjacentCellPiiHit> {
    let mut by_row: std::collections::BTreeMap<u32, Vec<(u32, &str)>> =
        std::collections::BTreeMap::new();
    for &(row, col, text) in cells {
        let trimmed = text.trim();
        if !trimmed.is_empty() && trimmed.len() <= 32 {
            let entry = by_row.entry(row).or_default();
            if entry.len() < MAX_ADJACENT_ROW_COLS {
                entry.push((col, trimmed));
            }
        }
    }
    let mut hits = Vec::new();
    for (row, mut cols) in by_row {
        cols.sort_unstable_by_key(|(c, _)| *c);
        let row_has_bank_ctx = cols
            .iter()
            .any(|(_, t)| has_bank_account_context_before(t.as_bytes(), t.len()));
        let mut i = 0usize;
        while i < cols.len() {
            // Try 3-cell window first (e.g. 010 | 1234 | 5678 or 220 | 81 | 62517).
            if i + 2 < cols.len()
                && cols[i + 1].0.saturating_sub(cols[i].0) <= 1
                && cols[i + 2].0.saturating_sub(cols[i + 1].0) <= 1
                && cols[i].1.bytes().all(|b| b.is_ascii_digit())
                && cols[i + 1].1.bytes().all(|b| b.is_ascii_digit())
                && cols[i + 2].1.bytes().all(|b| b.is_ascii_digit())
            {
                let joined = format!("{}-{}-{}", cols[i].1, cols[i + 1].1, cols[i + 2].1);
                let jb = joined.as_bytes();
                let category = if crate::smart_tools::DocumentSecurityAuditor::match_phone_at(jb, 0)
                    .is_some_and(|(len, _)| len == jb.len())
                {
                    Some("phone")
                } else if match_business_registration(jb, 0) == Some(jb.len()) {
                    Some("biz_no")
                } else if row_has_bank_ctx
                    && BANK_ACCOUNT_GROUPS
                        .iter()
                        .any(|g| match_digit_groups(jb, 0, g, is_hyphen) == Some(jb.len()))
                {
                    Some("account")
                } else {
                    None
                };
                if let Some(cat) = category {
                    hits.push(AdjacentCellPiiHit {
                        row,
                        cols: vec![cols[i].0, cols[i + 1].0, cols[i + 2].0],
                        category: cat,
                        combined: joined,
                    });
                    i += 3;
                    continue;
                }
            }
            // Try 2-cell window (e.g. 900101 | 1234567, 010 | 1234-5678, 4111-1111 | 1111-1111).
            if i + 1 < cols.len() && cols[i + 1].0.saturating_sub(cols[i].0) <= 1 {
                let a = cols[i].1;
                let b = cols[i + 1].1;
                let digits_or_hyphen = |s: &str| {
                    !s.is_empty() && s.bytes().all(|ch| ch.is_ascii_digit() || ch == b'-')
                };
                if digits_or_hyphen(a) && digits_or_hyphen(b) {
                    let joined = format!("{a}-{b}");
                    let jb = joined.as_bytes();
                    let category =
                        if crate::smart_tools::DocumentSecurityAuditor::match_resident_id_at(jb, 0)
                            .is_some_and(|(len, _)| len == jb.len())
                        {
                            Some("rrn")
                        } else if crate::smart_tools::DocumentSecurityAuditor::match_phone_at(jb, 0)
                            .is_some_and(|(len, _)| len == jb.len())
                        {
                            Some("phone")
                        } else if match_separated_card(jb, 0) == Some(jb.len()) {
                            Some("card")
                        } else {
                            None
                        };
                    if let Some(cat) = category {
                        hits.push(AdjacentCellPiiHit {
                            row,
                            cols: vec![cols[i].0, cols[i + 1].0],
                            category: cat,
                            combined: joined,
                        });
                        i += 2;
                        continue;
                    }
                }
            }
            i += 1;
        }
    }
    hits
}

/// Returns the byte length and category of a card / account / passport / licence / business
/// registration number starting at `idx`, if any.
pub(crate) fn match_identifier_kind_at(
    bytes: &[u8],
    idx: usize,
) -> Option<(usize, IdentifierKind)> {
    if bytes[idx].is_ascii_uppercase() {
        return match_passport(bytes, idx).map(|len| (len, IdentifierKind::Passport));
    }
    if !bytes[idx].is_ascii_digit() || (idx > 0 && bytes[idx - 1].is_ascii_digit()) {
        return None;
    }
    // Count the first contiguous digit group once (`<= 7` for grouped identifiers)
    let mut first_end = idx + 1;
    let limit = (idx + 7).min(bytes.len());
    while first_end < limit && bytes[first_end].is_ascii_digit() {
        first_end += 1;
    }
    let first_len = first_end - idx;
    if first_len <= 6
        && (first_end >= bytes.len() || !bytes[first_end].is_ascii_digit())
        && ((VALID_FIRST_GROUP_MASK >> first_len) & 1) != 0
    {
        let grouped = match first_len {
            2 => match_digit_groups(bytes, idx, &DRIVER_LICENSE_GROUPS, is_hyphen)
                .map(|len| (len, IdentifierKind::DriverLicense)),
            3 => match_business_registration(bytes, idx)
                .map(|len| (len, IdentifierKind::BizNo))
                .or_else(|| {
                    BANK_ACCOUNT_GROUPS
                        .iter()
                        .filter(|g| g[0] == 3)
                        .find_map(|groups| match_digit_groups(bytes, idx, groups, is_hyphen))
                        .map(|len| (len, IdentifierKind::Account))
                }),
            4 => match_separated_card(bytes, idx)
                .map(|len| (len, IdentifierKind::Card))
                .or_else(|| {
                    BANK_ACCOUNT_GROUPS
                        .iter()
                        .filter(|g| g[0] == 4)
                        .find_map(|groups| match_digit_groups(bytes, idx, groups, is_hyphen))
                        .map(|len| (len, IdentifierKind::Account))
                }),
            6 => match_digit_groups(bytes, idx, &[6, 2, 6], is_hyphen)
                .map(|len| (len, IdentifierKind::Account)),
            _ => None,
        };
        if grouped.is_some() {
            return grouped;
        }
    }
    match_contiguous_card(bytes, idx)
        .map(|len| (len, IdentifierKind::Card))
        .or_else(|| {
            match_unhyphenated_bank_account(bytes, idx).map(|len| (len, IdentifierKind::Account))
        })
}

/// Returns the byte length of a card / account / passport / licence / business
/// registration number starting at `idx`, if any.
pub(crate) fn match_identifier_at(bytes: &[u8], idx: usize) -> Option<usize> {
    match_identifier_kind_at(bytes, idx).map(|(len, _)| len)
}

/// Masks every ASCII letter and digit while keeping separators, so the mask has
/// the same UTF-16 length as the matched ASCII identifier.
pub(crate) fn mask_identifier(matched: &str) -> String {
    let mut buf = matched.as_bytes().to_vec();
    for b in &mut buf {
        if b.is_ascii_alphanumeric() {
            *b = b'*';
        }
    }
    // Safety invariant: replacing ASCII alphanumeric bytes with ASCII '*' preserves valid UTF-8.
    String::from_utf8(buf).unwrap_or_else(|_| {
        matched
            .chars()
            .map(|c| if c.is_ascii_alphanumeric() { '*' } else { c })
            .collect()
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn matched(text: &str) -> Option<&str> {
        match_identifier_at(text.as_bytes(), 0).map(|len| &text[..len])
    }

    #[test]
    fn luhn_and_identifier_shapes() {
        assert!(passes_luhn(b"4111111111111111"));
        assert!(passes_luhn(b"378282246310005"));
        assert!(!passes_luhn(b"4111111111111112"));
        assert_eq!(matched("4111111111111111 "), Some("4111111111111111"));
        assert_eq!(matched("378282246310005"), Some("378282246310005"));
        assert_eq!(matched("4111111111111112"), None);
        assert_eq!(matched("1234567890123"), None);
        assert_eq!(matched("41111111111111111111"), None);
        assert_eq!(matched("3333-01-1234567"), Some("3333-01-1234567"));
        assert_eq!(matched("123-456789-01234"), Some("123-456789-01234"));
        assert_eq!(matched("123-456789-01-234"), Some("123-456789-01-234"));
        assert_eq!(matched("110-123-4567890"), None);
        assert_eq!(matched("2026-11-06"), None);
        assert_eq!(matched("S123A4567x"), None);
        assert_eq!(matched("AB1234567"), Some("AB1234567"));
        assert_eq!(matched("X12345678"), None);
        assert_eq!(match_identifier_at(b"9M12345678", 1), None);
        assert_eq!(match_identifier_at(b"9110-123-456789", 1), None);
        assert_eq!(mask_identifier("M123A4567"), "*********");
        assert_eq!(
            mask_identifier("1234 5678-9012 3456"),
            "**** ****-**** ****"
        );
    }

    #[test]
    fn scrub_pii_ipc_masks_issue_examples_and_reports_identifier_count() {
        let payload = "카드 1234-5678-9012-3456 계좌 110-123-456789 여권 M12345678 \
                       면허 11-12-345678-90 사업자 123-45-67890 연락처 010-1234-5678 일자 2026-11-06";
        let out = crate::ConsorsOfficeIpcRouter::dispatch("scrub_pii", payload).unwrap();
        assert!(out.contains("\"maskedIdentifierNumbers\":5"), "{out}");
        assert!(out.contains("\"maskedPhoneNumbers\":1"), "{out}");
        assert!(out.contains("\"totalMasked\":6"), "{out}");
        for leaked in ["9012-3456", "456789", "M12345678", "345678-90", "67890"] {
            assert!(!out.contains(leaked), "{leaked} leaked: {out}");
        }
        assert!(out.contains("2026-11-06"));
    }

    #[test]
    fn separated_cards_reject_tabs_non_luhn_and_sku_date_codes() {
        // Dense TSV rows and non-Luhn separated 4-4-4-4 numbers never trigger card false positives.
        for non_card in [
            "2021\t2022\t2023\t2024",
            "1500\t2300\t3100\t4200",
            "4111\t1111\t1111\t1111",
            "4111\n1111\n1111\n1111",
            "2021 2022 2023 2024",
            "2021-2022-2023-2024",
            "1234-5678-9012-3456",
            "4111-1111 1111-1111",
            "4111-1111-1111-1112",
        ] {
            assert_eq!(matched(non_card), None, "must not match {non_card:?}");
        }
        // Valid Luhn separated cards match with uniform '-' or ' '.
        assert_eq!(matched("4111-1111-1111-1111"), Some("4111-1111-1111-1111"));
        assert_eq!(matched("4111 1111 1111 1111"), Some("4111 1111 1111 1111"));

        // Common SKU/order/date codes do not trigger passport false positives without context.
        for non_passport in [
            "PO2026001",
            "SO2026001",
            "M20260101",
            "D20251231",
            "KR2026001",
        ] {
            assert_eq!(
                matched(non_passport),
                None,
                "must not match {non_passport:?}"
            );
        }
        // With explicit passport context on the same line, both match.
        let with_ctx = "여권 PO2026001";
        let pos = with_ctx.find("PO2026001").unwrap();
        assert_eq!(match_identifier_at(with_ctx.as_bytes(), pos), Some(9));
        let with_ctx2 = "passport M20260101";
        let pos2 = with_ctx2.find("M20260101").unwrap();
        assert_eq!(match_identifier_at(with_ctx2.as_bytes(), pos2), Some(9));
    }
}
