//! Hex digit tables and RGB color codecs shared by the format readers and writers.

/// Marker stored in [`HEX_NIBBLE_LUT`] for a byte that is not an ASCII hex digit.
pub(crate) const HEX_INVALID: u8 = 0xFF;

/// Static lookup table mapping ASCII bytes to a hex nibble (`0..=15`) or [`HEX_INVALID`].
pub(crate) const HEX_NIBBLE_LUT: [u8; 256] = {
    let mut table = [HEX_INVALID; 256];
    let mut i = 0u8;
    while i < 10 {
        table[(b'0' + i) as usize] = i;
        i += 1;
    }
    let mut a = 0u8;
    while a < 6 {
        table[(b'A' + a) as usize] = 10 + a;
        table[(b'a' + a) as usize] = 10 + a;
        a += 1;
    }
    table
};

/// Uppercase hexadecimal digits, indexed by nibble value.
pub(crate) const HEX_UPPER: &[u8; 16] = b"0123456789ABCDEF";
/// Lowercase hexadecimal digits, indexed by nibble value.
pub(crate) const HEX_LOWER: &[u8; 16] = b"0123456789abcdef";

/// Decodes one ASCII byte as a hex nibble.
#[inline]
pub(crate) const fn hex_nibble(b: u8) -> Option<u8> {
    let n = HEX_NIBBLE_LUT[b as usize];
    if n == HEX_INVALID {
        None
    } else {
        Some(n)
    }
}

/// Parses exactly six hex digits without trimming or `#` handling.
#[inline]
pub(crate) fn parse_rgb_digits(text: &str) -> Option<u32> {
    let raw = text.as_bytes();
    if raw.len() != 6 {
        return None;
    }
    let mut acc = 0u32;
    let mut invalid = 0u8;
    for &b in raw {
        let nib = HEX_NIBBLE_LUT[b as usize];
        invalid |= nib & 0x80;
        acc = (acc << 4) | u32::from(nib & 0x0F);
    }
    (invalid == 0).then_some(acc)
}

/// Parses `RRGGBB` or `#RRGGBB` (after trimming whitespace) into a 24-bit RGB word.
#[inline]
pub(crate) fn parse_rgb(text: &str) -> Option<u32> {
    let trimmed = text.trim();
    let hex = trimmed.strip_prefix('#').unwrap_or(trimmed);
    parse_rgb_digits(hex)
}

/// Parses six hex digits after trimming whitespace and any leading `#` marks.
#[inline]
pub(crate) fn parse_rgb_trimmed_hash(text: &str) -> Option<u32> {
    let hex = text.trim().trim_start_matches('#');
    parse_rgb_digits(hex)
}

/// Parses an `AARRGGBB` (8-digit) or `RRGGBB` (6-digit) hex color string into `0xRRGGBB`.
#[inline]
pub(crate) fn parse_argb(text: &str) -> Option<u32> {
    let raw = text.as_bytes();
    let rgb = match raw.len() {
        8 => {
            let alpha = (HEX_NIBBLE_LUT[raw[0] as usize] | HEX_NIBBLE_LUT[raw[1] as usize]) & 0x80;
            if alpha != 0 {
                return None;
            }
            &raw[2..8]
        }
        6 => raw,
        _ => return None,
    };
    let mut acc = 0u32;
    let mut invalid = 0u8;
    for &b in rgb {
        let nib = HEX_NIBBLE_LUT[b as usize];
        invalid |= nib & 0x80;
        acc = (acc << 4) | u32::from(nib & 0x0F);
    }
    (invalid == 0).then_some(acc)
}

/// Appends six uppercase hex digits of `rgb` (low 24 bits) without allocating.
#[inline]
pub(crate) fn append_rgb_hex(rgb: u32, out: &mut String) {
    let mut buf = [0u8; 6];
    let mut i = 0usize;
    while i < 6 {
        let shift = (5 - i) * 4;
        buf[i] = HEX_UPPER[((rgb >> shift) & 0xF) as usize];
        i += 1;
    }
    for b in buf {
        out.push(b as char);
    }
}

/// Formats the low 24 bits of `rgb` as six uppercase hex digits.
#[inline]
pub(crate) fn format_rgb_hex(rgb: u32) -> String {
    let mut out = String::with_capacity(6);
    append_rgb_hex(rgb, &mut out);
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rgb_and_argb_parsers_agree_on_valid_and_invalid_input() {
        assert_eq!(parse_rgb_digits("00ff7f"), Some(0x00FF7F));
        assert_eq!(parse_rgb(" #00FF7F "), Some(0x00FF7F));
        assert_eq!(parse_rgb("00ff7"), None);
        assert_eq!(parse_rgb("#+0ff7f"), None);
        assert_eq!(parse_argb("FF00FF7F"), Some(0x00FF7F));
        assert_eq!(parse_argb("00FF7F"), Some(0x00FF7F));
        assert_eq!(parse_argb("GG00FF7F"), None);
        assert_eq!(parse_argb("FZ00FF7F"), None);
        assert_eq!(parse_argb("00FF7"), None);
        assert_eq!(format_rgb_hex(0x12ABEF), "12ABEF");
        assert_eq!(hex_nibble(b'f'), Some(15));
        assert_eq!(hex_nibble(b'G'), None);
    }
}
