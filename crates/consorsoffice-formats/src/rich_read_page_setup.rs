//! The page setup of a DOCX section (`w:pgSz`, `w:pgMar`) as the page frame keeps it.

use crate::xml_stream::{attr, Attrs};
use crate::{
    RichBinding, RichBindingKind, RichDocGrid, RichDocGridKind, RichPageMargins, RichPaper,
    RichPaperSource, RichTextDirection, MAX_GRID_CHARS_PER_LINE, MAX_GRID_LINES_PER_PAGE,
};

/// `w:pgMar` as page margins: the four distances that place the body, header and footer present (a negative top
/// or bottom, an exact margin in Word, counts by its size) and within the bounds; a missing side margin is
/// the word processor's inch.
pub(crate) fn page_margins(attrs: &Attrs<'_>) -> Option<RichPageMargins> {
    const DEFAULT_SIDE_TWIPS: u32 = 1440;
    let twips = |key: &str| {
        let v = attr(attrs, key)?.trim().parse::<i64>().ok()?;
        u32::try_from(v.unsigned_abs()).ok()
    };
    let margins = RichPageMargins {
        top: twips("w:top")?,
        bottom: twips("w:bottom")?,
        header: twips("w:header")?,
        footer: twips("w:footer")?,
        left: twips("w:left").unwrap_or(DEFAULT_SIDE_TWIPS),
        right: twips("w:right").unwrap_or(DEFAULT_SIDE_TWIPS),
    };
    margins.within_bounds().then_some(margins)
}

/// `w:gutter` of `w:pgMar` in twips (0 when it is absent or out of bounds).
pub(crate) fn page_gutter(attrs: &Attrs<'_>) -> u32 {
    attr(attrs, "w:gutter")
        .and_then(|v| v.trim().parse::<u32>().ok())
        .filter(|v| *v <= crate::MAX_PAGE_MARGIN_TWIPS)
        .unwrap_or(0)
}

/// The binding of a section: its gutter and, from `word/settings.xml`, whether the pages face each other
/// (`w:mirrorMargins`), the gutter is at the top (`w:gutterAtTop`) or the pages are a folded booklet
/// (`w:bookFoldPrinting`).
pub(crate) fn binding_of(gutter: u32, mirror: bool, at_top: bool, book_fold: bool) -> RichBinding {
    let kind = if book_fold {
        RichBindingKind::BookFold
    } else if mirror {
        RichBindingKind::Duplex
    } else if at_top {
        RichBindingKind::Top
    } else {
        RichBindingKind::Single
    };
    RichBinding { kind, gutter }
}

/// `w:pgSz` as the paper as shown (`w:w` and `w:h` are the sides of the page as it is laid out).
pub(crate) fn page_paper(attrs: &Attrs<'_>) -> Option<RichPaper> {
    let side = |key: &str| {
        attr(attrs, key)?
            .trim()
            .parse::<u32>()
            .ok()
            .filter(|v| *v > 0)
    };
    Some(RichPaper {
        width: side("w:w")?,
        height: side("w:h")?,
    })
}

/// `w:paperSrc` of a section: the printer tray numbers of the first and other pages (`w:first`, `w:other`).
pub(crate) fn page_source(attrs: &Attrs<'_>) -> RichPaperSource {
    let bin = |key: &str| {
        attr(attrs, key)
            .and_then(|v| v.trim().parse::<u16>().ok())
            .unwrap_or(0)
    };
    RichPaperSource {
        first: bin("w:first"),
        other: bin("w:other"),
    }
}

/// `w:textDirection` of a section: vertical East Asian flow (`tbRl`, `tbRlV`, `btLr`) or horizontal.
pub(crate) fn text_direction(attrs: &Attrs<'_>) -> RichTextDirection {
    match attr(attrs, "w:val").as_deref().map(str::trim) {
        Some("tbRl" | "tbRlV" | "btLr" | "tbLrV") => RichTextDirection::Vertical,
        _ => RichTextDirection::Horizontal,
    }
}

/// `w:docGrid` of a section: its type, line pitch in twips and raw character spacing.
pub(crate) fn doc_grid(attrs: &Attrs<'_>) -> RichDocGrid {
    let kind = attr(attrs, "w:type")
        .as_deref()
        .map(str::trim)
        .and_then(RichDocGridKind::from_wire_name)
        .unwrap_or_default();
    let line_pitch = attr(attrs, "w:linePitch")
        .and_then(|v| v.trim().parse::<u16>().ok())
        .unwrap_or(0);
    let char_space = attr(attrs, "w:charSpace")
        .and_then(|v| v.trim().parse::<i16>().ok())
        .unwrap_or(0);
    RichDocGrid {
        kind,
        chars_per_line: 0,
        lines_per_page: 0,
        line_pitch,
        char_space,
    }
}

/// Fills the dialog counts of a grid read from `w:docGrid` from the line pitch and char spacing and the body size.
pub(crate) fn derive_doc_grid(
    mut grid: RichDocGrid,
    paper: Option<RichPaper>,
    margins: Option<RichPageMargins>,
) -> RichDocGrid {
    if let (Some(p), Some(m)) = (paper, margins) {
        let body_height = p.height.saturating_sub(m.top).saturating_sub(m.bottom);
        if grid.lines_per_page == 0 && grid.line_pitch > 0 && body_height > 0 {
            let lines = body_height / u32::from(grid.line_pitch);
            grid.lines_per_page = lines.min(u32::from(MAX_GRID_LINES_PER_PAGE)) as u16;
        }
        let body_width = p.width.saturating_sub(m.left).saturating_sub(m.right);
        if grid.chars_per_line == 0 && grid.char_space > 0 && body_width > 0 {
            let chars = body_width / u32::from(grid.char_space as u16);
            grid.chars_per_line = chars.clamp(1, u32::from(MAX_GRID_CHARS_PER_LINE)) as u8;
        }
    }
    grid
}

/// The page setup of the first section as far as it fits: a paper that cannot hold its margins, or has a side
/// out of bounds, is dropped with them.
pub(crate) fn fitting_setup(
    margins: Option<RichPageMargins>,
    paper: Option<RichPaper>,
    binding: RichBinding,
) -> (Option<RichPageMargins>, Option<RichPaper>) {
    let bare = RichPageMargins {
        top: 0,
        bottom: 0,
        header: 0,
        footer: 0,
        left: 0,
        right: 0,
    };
    match (margins, paper) {
        (Some(m), Some(p)) if !p.holds_bound(&m, binding) => (None, None),
        (None, Some(p)) if !p.holds(&bare) => (None, None),
        other => other,
    }
}
