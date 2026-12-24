//! Shared UTF-8 byte-bound truncation helpers.

/// Truncates `s` to at most `max_bytes` on a UTF-8 character boundary.
pub(crate) fn truncate_utf8(s: &str, max_bytes: usize) -> String {
    if s.len() <= max_bytes {
        return s.to_string();
    }
    let mut cut = max_bytes;
    while cut > 0 && !s.is_char_boundary(cut) {
        cut -= 1;
    }
    s[..cut].to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn truncates_on_character_boundaries_without_splitting_code_points() {
        assert_eq!(truncate_utf8("abc", 5), "abc");
        assert_eq!(truncate_utf8("가나다", 5), "가");
        assert_eq!(truncate_utf8("가나다", 0), "");
        assert_eq!(truncate_utf8("a가", 2), "a");
    }
}
