//! Worksheet cell hyperlinks model and URI safety policy (PD-218).
//!
//! Follows ECMA-376 Part 1 §18.3.1.47/48 (`hyperlinks`/`hyperlink`), BIFF8 capacity bounds,
//! and [`safe_link_target`] URL policy (HTTP/HTTPS, mailto, `#`-prefixed workbook targets, and a
//! plain local `file:///` target under [`file_link_target`]).
//! All link counts, target/tooltip lengths, scan area sizes, and document-wide byte budgets are
//! bounded fail-closed against untrusted inputs.

use std::collections::BTreeMap;

use crate::rich_document::safe_link_target;
use crate::{CellBox, MAX_BIFF8_RECORD_DATA_LEN};

pub(crate) use crate::sheet_engine::xlsx::xlsx_links;

/// Maximum hyperlinks per worksheet (BIFF8 limit).
pub const MAX_LINKS_PER_SHEET: usize = 65_530;
/// Maximum Unicode scalar characters for an internal workbook `#location`.
pub const MAX_LOCATION_CHARS: usize = 255;
/// Maximum Unicode scalar characters for a hyperlink screen tip.
pub const MAX_LINK_TIP_CHARS: usize = 255;
/// Maximum cells in one `<hyperlink ref="..."/>` range before shrinking to anchor cell only.
pub const MAX_LINK_AREA_CELLS: u64 = 10_000;
/// Maximum cumulative cells visited across a document while resolving hyperlink ranges.
pub const MAX_LINK_SCAN_CELLS: u64 = 1_048_576;
/// Maximum total UTF-8 hyperlink string and struct bytes per document.
pub const MAX_LINK_BYTES_PER_DOCUMENT: usize = 16 * 1024 * 1024;

/// Hyperlink attached to a worksheet cell (`target` is external URL or `#Location`).
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct CellLink {
    pub target: String,
    pub tip: String,
}

/// Hyperlink map keyed by zero-based `(row, col)`.
pub type SheetLinks = BTreeMap<(u32, u32), CellLink>;

#[inline]
const fn is_control(c: char) -> bool {
    c < ' ' || (c >= '\u{7f}' && c <= '\u{9f}')
}

/// Maximum Unicode scalar characters for a local `file:` hyperlink target.
pub const MAX_FILE_TARGET_CHARS: usize = 2048;

/// A local file address (`file:///...`) as it is kept, or `None` when it is not a plain absolute
/// local file URL: no host (share), query, fragment or backslash, at most
/// [`MAX_FILE_TARGET_CHARS`] characters, ASCII graphic characters or valid percent escapes only,
/// no control or space character, and no `.`/`..` or percent-encoded separator segment. The scheme
/// is written in lower case, so the editor's rule and the stored value agree.
pub fn file_link_target(raw: &str) -> Option<String> {
    let text = raw.trim();
    if text.chars().count() > MAX_FILE_TARGET_CHARS {
        return None;
    }
    let bytes = text.as_bytes();
    if bytes.len() < 9 || !bytes[..8].eq_ignore_ascii_case(b"file:///") {
        return None;
    }
    let rest = &text[8..];
    if rest.ends_with('/') {
        return None;
    }
    for segment in rest.split('/') {
        if segment.is_empty() {
            return None;
        }
        let mut decoded = Vec::with_capacity(segment.len());
        let raw = segment.as_bytes();
        let mut i = 0;
        while i < raw.len() {
            let byte = raw[i];
            if byte == b'%' {
                let hex = segment.get(i + 1..i + 3)?;
                if !hex.bytes().all(|b| b.is_ascii_hexdigit()) {
                    return None;
                }
                let value = u8::from_str_radix(hex, 16).ok()?;
                if value == 0 || value < 0x20 || value == 0x7f || value == b'/' || value == b'\\' {
                    return None;
                }
                decoded.push(value);
                i += 3;
                continue;
            }
            if !(0x21..=0x7e).contains(&byte) || matches!(byte, b'?' | b'#' | b'\\') {
                return None;
            }
            decoded.push(byte);
            i += 1;
        }
        if decoded == b"." || decoded == b".." {
            return None;
        }
    }
    Some(format!("file:///{rest}"))
}

/// Validates and normalizes `raw` against allowed URI schemes and `#Location` bounds. A local
/// `file:///` target of a new document is kept under [`file_link_target`]; opening one is the
/// shell's decision (`new_document_link.rs`), never a write or read of a path from the page.
pub fn link_target(raw: &str) -> Option<String> {
    let text = raw.trim();
    if let Some(location) = text.strip_prefix('#') {
        if location.is_empty() {
            return None;
        }
        let mut count = 0usize;
        for ch in location.chars() {
            count += 1;
            if count > MAX_LOCATION_CHARS || is_control(ch) {
                return None;
            }
        }
        return Some(text.to_string());
    }
    if text.len() >= 5 && text.as_bytes()[..5].eq_ignore_ascii_case(b"file:") {
        return file_link_target(text);
    }
    safe_link_target(text).map(str::to_string)
}

/// Strips disallowed control characters (preserving `\n`) and truncates to [`MAX_LINK_TIP_CHARS`].
pub fn link_tip(raw: &str) -> String {
    raw.chars()
        .filter(|&c| !is_control(c) || c == '\n')
        .take(MAX_LINK_TIP_CHARS)
        .collect()
}

impl CellLink {
    /// A link for `target` and `tip` under the policy, or `None` when the address is refused.
    pub fn new(target: &str, tip: &str) -> Option<Self> {
        Some(Self {
            target: link_target(target)?,
            tip: link_tip(tip),
        })
    }

    /// Whether the link's records fit a BIFF8 record (PD-223); a longer one cannot be written to an XLS.
    pub fn fits_xls(&self) -> bool {
        const FIXED_HEADER_LEN: usize = 8 + 16;
        const URL_MONIKER_CLSID_LEN: usize = 16;
        const URL_MONIKER_TAIL_LEN: usize = 24;
        let units = |s: &str| s.encode_utf16().count() + 1;
        let link_len = match self.target.strip_prefix('#') {
            Some(location) => FIXED_HEADER_LEN + 4 + 4 + 4 + units(location) * 2,
            None => {
                FIXED_HEADER_LEN
                    + 4
                    + 4
                    + URL_MONIKER_CLSID_LEN
                    + 4
                    + units(&self.target) * 2
                    + URL_MONIKER_TAIL_LEN
            }
        };
        let tip_len = if self.tip.is_empty() {
            0
        } else {
            12 + units(&self.tip) * 2
        };
        link_len.max(tip_len) <= MAX_BIFF8_RECORD_DATA_LEN
    }

    /// Whether the link jumps inside the workbook.
    pub fn is_internal(&self) -> bool {
        self.target.starts_with('#')
    }

    fn bytes(&self) -> usize {
        self.target.len() + self.tip.len() + std::mem::size_of::<CellLink>()
    }
}

/// What the readers of a document share: the allowance of bytes and of cells to visit.
#[derive(Debug)]
pub(crate) struct LinkAllowance {
    bytes_left: usize,
    cells_left: u64,
    /// Cells the walks have visited (a test reads it).
    walked: u64,
}

impl Default for LinkAllowance {
    fn default() -> Self {
        Self {
            bytes_left: MAX_LINK_BYTES_PER_DOCUMENT,
            cells_left: MAX_LINK_SCAN_CELLS,
            walked: 0,
        }
    }
}

impl LinkAllowance {
    /// Takes `cells` out of the allowance of cells to visit; false when it is used up.
    fn visit(&mut self, cells: u64) -> bool {
        match self.cells_left.checked_sub(cells) {
            Some(left) => {
                self.cells_left = left;
                true
            }
            None => false,
        }
    }
}

/// The links a reader collects for one sheet, with the ones the policy or a bound turned away.
#[derive(Debug, Default)]
pub(crate) struct LinkCollector {
    pub(crate) links: SheetLinks,
    pub(crate) rejected: u32,
}

impl LinkCollector {
    /// Keeps the link of one cell when the policy and the bounds allow it; the first link of a cell wins.
    /// Returns false once a bound is reached, so a caller that loops over cells stops there.
    #[cfg(test)]
    pub(crate) fn add(
        &mut self,
        allowance: &mut LinkAllowance,
        at: (u32, u32),
        target: &str,
        tip: &str,
    ) -> bool {
        self.add_area(
            allowance,
            CellBox {
                row0: at.0,
                col0: at.1,
                row1: at.0,
                col1: at.1,
            },
            target,
            tip,
        )
    }

    /// Keeps the link for every cell of `area`, as far as the bounds allow. The policy is applied once and the
    /// area is charged to the document's allowance of cells to visit before it is walked; an area over
    /// [`MAX_LINK_AREA_CELLS`] or over what is left of the allowance links its first cell only, and the walk
    /// stops at the first cell that already has a link. Returns false once a bound is reached.
    pub(crate) fn add_area(
        &mut self,
        allowance: &mut LinkAllowance,
        area: CellBox,
        target: &str,
        tip: &str,
    ) -> bool {
        let Some(link) = CellLink::new(target, tip) else {
            self.rejected = self.rejected.saturating_add(1);
            return true;
        };
        let mut cells = area.area();
        if cells > MAX_LINK_AREA_CELLS || cells > allowance.cells_left {
            self.rejected = self.rejected.saturating_add(1);
            cells = 1;
        }
        if !allowance.visit(cells) {
            self.rejected = self.rejected.saturating_add(1);
            return false;
        }
        let (row1, col1) = if cells == 1 {
            (area.row0, area.col0)
        } else {
            (area.row1, area.col1)
        };
        for row in area.row0..=row1 {
            for col in area.col0..=col1 {
                allowance.walked += 1;
                if self.links.contains_key(&(row, col)) {
                    return true;
                }
                let cost = link.bytes();
                if self.links.len() >= MAX_LINKS_PER_SHEET || cost > allowance.bytes_left {
                    self.rejected = self.rejected.saturating_add(1);
                    return false;
                }
                allowance.bytes_left -= cost;
                self.links.insert((row, col), link.clone());
            }
        }
        true
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_policy_takes_web_mail_workbook_and_plain_local_file_targets_only() {
        for good in [
            "https://example.com/a?b=1",
            "  http://a.b  ",
            "mailto:me@example.com",
            "#Sheet1!B2",
            "#'Sheet 2'!A1:B3",
            "#Total",
            "file:///Users/me/New%20Workbook.xlsx",
            "FILE:///C:/Users/me/My%20Book.xlsx",
        ] {
            assert!(link_target(good).is_some(), "{good}");
        }
        assert_eq!(
            link_target("  FILE:///C:/Users/me/My%20Book.xlsx ").as_deref(),
            Some("file:///C:/Users/me/My%20Book.xlsx")
        );
        for bad in [
            "",
            "#",
            "javascript:alert(1)",
            " JaVaScRiPt:alert(1)",
            "data:text/html,x",
            "vbscript:x",
            "ftp://a.b",
            "tel:1",
            "https://",
            "https://a b",
            "https://a.b/\u{7}",
            "mailto:",
            "example.com",
            "//example.com",
            "#A1\u{0}",
            "../other.xlsx",
            "\\\\server\\share",
            "file://",
            "file:///",
            "file:///etc/passwd/",
            "file://server/share/a.xlsx",
            "file:///C:/Users/me/",
            "file:///C:/a/../b.xlsx",
            "file:///C:/a/./b.xlsx",
            "file:///C:/a/%2e%2e/b.xlsx",
            "file:///C:/a%2Fb.xlsx",
            "file:///C:/a\\b.xlsx",
            "file:///C:/a?b.xlsx",
            "file:///C:/a#b.xlsx",
            "file:///C:/a b.xlsx",
            "file:///C:/a%20b.xlsx\u{0}",
            "file:///C:/a%0Ab.xlsx",
            "file:///C:/a%zz.xlsx",
            "file:///C:/a\u{7}b.xlsx",
            "file:///C:/가.xlsx",
        ] {
            assert_eq!(link_target(bad), None, "{bad:?}");
        }
        assert_eq!(
            link_target(&format!("https://a.b/{}", "x".repeat(2_048))),
            None
        );
        assert_eq!(
            link_target(&format!("file:///{}", "a".repeat(MAX_FILE_TARGET_CHARS))),
            None
        );
        assert_eq!(
            link_target(&format!("#{}", "A".repeat(MAX_LOCATION_CHARS + 1))),
            None
        );
        assert!(link_target(&format!("#{}", "A".repeat(MAX_LOCATION_CHARS))).is_some());
    }

    #[test]
    fn a_tip_is_cut_and_stripped() {
        assert_eq!(link_tip("a\u{0}b\nc"), "ab\nc");
        assert_eq!(
            link_tip(&"가".repeat(300)).chars().count(),
            MAX_LINK_TIP_CHARS
        );
    }

    #[test]
    fn the_collector_counts_what_it_turns_away_and_keeps_the_first_link_of_a_cell() {
        let mut allowance = LinkAllowance::default();
        let mut got = LinkCollector::default();
        got.add(&mut allowance, (0, 0), "https://a.b", "tip");
        got.add(&mut allowance, (0, 0), "https://c.d", "");
        got.add(&mut allowance, (0, 1), "javascript:x", "");
        assert_eq!(got.links.len(), 1);
        assert_eq!(got.links[&(0, 0)].target, "https://a.b");
        assert_eq!(got.rejected, 1);
    }

    #[test]
    fn the_same_range_a_hundred_thousand_times_walks_it_once() {
        let mut allowance = LinkAllowance::default();
        let mut got = LinkCollector::default();
        let block = CellBox::parse("A1:CV100").unwrap();
        for _ in 0..131_060 {
            got.add_area(&mut allowance, block, "https://a.b", "");
        }
        assert_eq!(got.links.len(), 10_000);
        // The first walk covers the block; every other one stops at its first cell, which has a link, and once the
        // document's allowance of cells is charged the rest are turned away without a walk.
        assert!(
            allowance.walked >= 10_000 && allowance.walked <= 10_000 + 131_059,
            "walked {}",
            allowance.walked
        );
        assert!(allowance.walked < 20_000, "walked {}", allowance.walked);
        assert_eq!(allowance.cells_left, 0);
    }

    #[test]
    fn many_different_ranges_and_many_sheets_share_one_budget_of_cells() {
        let mut allowance = LinkAllowance::default();
        let mut sheets = Vec::new();
        for sheet in 0..8 {
            let mut got = LinkCollector::default();
            for i in 0..400u32 {
                // 400 disjoint blocks of 10,000 cells per sheet, 8 sheets: 32 million cells asked for.
                let row0 = (i % 100) * 100 + 1_000 * sheet;
                let col0 = (i / 100) * 100;
                let block = CellBox {
                    row0,
                    col0,
                    row1: row0 + 99,
                    col1: col0 + 99,
                };
                got.add_area(&mut allowance, block, "https://a.b", "");
            }
            sheets.push(got);
        }
        assert!(
            allowance.walked <= MAX_LINK_SCAN_CELLS + 8 * 400,
            "walked {}",
            allowance.walked
        );
        assert!(sheets.iter().map(|g| g.rejected).sum::<u32>() > 0);
    }

    #[test]
    fn the_collector_stops_at_the_bounds() {
        let mut allowance = LinkAllowance::default();
        let mut got = LinkCollector::default();
        let whole_sheet = CellBox::parse("A1:XFD1048576").unwrap();
        got.add_area(&mut allowance, whole_sheet, "https://a.b", "");
        assert_eq!(
            got.links.len(),
            1,
            "a range over the area bound links its first cell only"
        );
        assert_eq!(got.rejected, 1);
        let mut got = LinkCollector::default();
        let block = CellBox::parse("A1:CV100").unwrap();
        got.add_area(&mut allowance, block, "https://a.b", "");
        assert_eq!(got.links.len(), 10_000);
        for row in 100..70_000 {
            got.add(&mut allowance, (row, 0), "https://a.b", "");
        }
        assert_eq!(got.links.len(), MAX_LINKS_PER_SHEET);

        let mut small = LinkAllowance {
            bytes_left: 300,
            ..LinkAllowance::default()
        };
        let mut got = LinkCollector::default();
        for row in 0..100 {
            got.add(&mut small, (row, 0), "https://example.com/a", "");
        }
        assert!(got.links.len() < 100 && got.rejected > 0);
    }
}
