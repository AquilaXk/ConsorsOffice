//! Custom SpreadsheetML table style DTOs (`ST_TableStyleType` & Annex G built-in names, PD-231).

/// Maximum custom styles allowed in one workbook.
pub const MAX_TABLE_STYLES: usize = 1_000;
/// Maximum stripe width/height allowed by SpreadsheetML UI (`1..=9`).
pub const MAX_STRIPE: u8 = 9;

/// SpreadsheetML `ST_TableStyleType` regions ordered from lowest to highest cascade precedence
/// (ECMA-376 Part 1 `§18.18.77`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum StyleElement {
    Whole,
    ColumnStripe1,
    ColumnStripe2,
    RowStripe1,
    RowStripe2,
    LastColumn,
    FirstColumn,
    Header,
    Total,
    FirstHeader,
    LastHeader,
    FirstTotal,
    LastTotal,
}

impl StyleElement {
    pub const ALL: [Self; 13] = [
        Self::Whole,
        Self::ColumnStripe1,
        Self::ColumnStripe2,
        Self::RowStripe1,
        Self::RowStripe2,
        Self::LastColumn,
        Self::FirstColumn,
        Self::Header,
        Self::Total,
        Self::FirstHeader,
        Self::LastHeader,
        Self::FirstTotal,
        Self::LastTotal,
    ];

    /// ECMA-376 `tableStyleElement/@type` token.
    pub const fn xlsx(self) -> &'static str {
        match self {
            Self::Whole => "wholeTable",
            Self::ColumnStripe1 => "firstColumnStripe",
            Self::ColumnStripe2 => "secondColumnStripe",
            Self::RowStripe1 => "firstRowStripe",
            Self::RowStripe2 => "secondRowStripe",
            Self::LastColumn => "lastColumn",
            Self::FirstColumn => "firstColumn",
            Self::Header => "headerRow",
            Self::Total => "totalRow",
            Self::FirstHeader => "firstHeaderCell",
            Self::LastHeader => "lastHeaderCell",
            Self::FirstTotal => "firstTotalCell",
            Self::LastTotal => "lastTotalCell",
        }
    }

    /// Compact JSON key used by the editor UI layer.
    pub const fn key(self) -> &'static str {
        match self {
            Self::Whole => "w",
            Self::ColumnStripe1 => "c1",
            Self::ColumnStripe2 => "c2",
            Self::RowStripe1 => "r1",
            Self::RowStripe2 => "r2",
            Self::LastColumn => "lc",
            Self::FirstColumn => "fc",
            Self::Header => "h",
            Self::Total => "t",
            Self::FirstHeader => "fh",
            Self::LastHeader => "lh",
            Self::FirstTotal => "ft",
            Self::LastTotal => "lt",
        }
    }

    pub fn from_xlsx(name: &str) -> Option<Self> {
        match name {
            "wholeTable" => Some(Self::Whole),
            "firstColumnStripe" => Some(Self::ColumnStripe1),
            "secondColumnStripe" => Some(Self::ColumnStripe2),
            "firstRowStripe" => Some(Self::RowStripe1),
            "secondRowStripe" => Some(Self::RowStripe2),
            "lastColumn" => Some(Self::LastColumn),
            "firstColumn" => Some(Self::FirstColumn),
            "headerRow" => Some(Self::Header),
            "totalRow" => Some(Self::Total),
            "firstHeaderCell" => Some(Self::FirstHeader),
            "lastHeaderCell" => Some(Self::LastHeader),
            "firstTotalCell" => Some(Self::FirstTotal),
            "lastTotalCell" => Some(Self::LastTotal),
            _ => None,
        }
    }

    pub fn from_key(key: &str) -> Option<Self> {
        match key {
            "w" => Some(Self::Whole),
            "c1" => Some(Self::ColumnStripe1),
            "c2" => Some(Self::ColumnStripe2),
            "r1" => Some(Self::RowStripe1),
            "r2" => Some(Self::RowStripe2),
            "lc" => Some(Self::LastColumn),
            "fc" => Some(Self::FirstColumn),
            "h" => Some(Self::Header),
            "t" => Some(Self::Total),
            "fh" => Some(Self::FirstHeader),
            "lh" => Some(Self::LastHeader),
            "ft" => Some(Self::FirstTotal),
            "lt" => Some(Self::LastTotal),
            _ => None,
        }
    }
}

/// Supported border line weights rendered in sheet grid and `<border>` XML.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum TableLine {
    Thin,
    Medium,
    Thick,
    Double,
}

impl TableLine {
    pub const fn name(self) -> &'static str {
        match self {
            Self::Thin => "thin",
            Self::Medium => "medium",
            Self::Thick => "thick",
            Self::Double => "double",
        }
    }

    pub fn from_name(name: &str) -> Option<Self> {
        match name {
            "thin" => Some(Self::Thin),
            "medium" => Some(Self::Medium),
            "thick" => Some(Self::Thick),
            "double" => Some(Self::Double),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct TableEdge {
    pub line: TableLine,
    pub color: u32,
}

/// Compact edge keys ordered `[top, bottom, left, right, horizontal, vertical]`.
pub const EDGE_KEYS: [&str; 6] = ["t", "b", "l", "r", "h", "v"];

/// Visual subset of an ECMA-376 `<dxf>` applied to one table style region.
#[derive(Debug, Clone, Default, PartialEq, Eq, Hash)]
pub struct StyleFormat {
    pub fill: Option<u32>,
    pub color: Option<u32>,
    pub bold: bool,
    pub italic: bool,
    pub edges: [Option<TableEdge>; 6],
    pub stripe: u8,
}

impl StyleFormat {
    pub fn is_empty(&self) -> bool {
        self.fill.is_none()
            && self.color.is_none()
            && !self.bold
            && !self.italic
            && self.edges.iter().all(Option::is_none)
    }
}

/// Custom table style definition carrying at most one entry per [`StyleElement`].
#[derive(Debug, Clone, Default, PartialEq, Eq, Hash)]
pub struct TableStyleDef {
    pub elements: Vec<(StyleElement, StyleFormat)>,
}

impl TableStyleDef {
    pub fn within_bounds(&self) -> bool {
        let mut seen = 0u16;
        if self.elements.len() > StyleElement::ALL.len() {
            return false;
        }
        for (elem, fmt) in &self.elements {
            if fmt.stripe > MAX_STRIPE {
                return false;
            }
            let bit = 1u16 << (*elem as u8);
            if seen & bit != 0 {
                return false;
            }
            seen |= bit;
        }
        true
    }
}

/// Returns `true` iff `name` matches one of the 60 ECMA-376 Annex G built-in table styles.
pub fn is_builtin_table_style(name: &str) -> bool {
    let Some(suffix) = name.strip_prefix("TableStyle") else {
        return false;
    };
    let (limit, digits) = if let Some(d) = suffix.strip_prefix("Light") {
        (21u8, d)
    } else if let Some(d) = suffix.strip_prefix("Medium") {
        (28u8, d)
    } else if let Some(d) = suffix.strip_prefix("Dark") {
        (11u8, d)
    } else {
        return false;
    };
    let bytes = digits.as_bytes();
    let num = match bytes.len() {
        1 => bytes[0].wrapping_sub(b'0'),
        2 if bytes[0] >= b'1' && bytes[0] <= b'9' && bytes[1].is_ascii_digit() => {
            (bytes[0] - b'0') * 10 + (bytes[1] - b'0')
        }
        _ => return false,
    };
    (1..=limit).contains(&num)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn built_in_names_cover_all_sixty_annex_g_styles_and_reject_invalid() {
        for ok in [
            "TableStyleLight1",
            "TableStyleLight21",
            "TableStyleMedium28",
            "TableStyleDark11",
            "TableStyleMedium2",
        ] {
            assert!(is_builtin_table_style(ok), "{ok}");
        }
        for bad in [
            "TableStyleLight22",
            "TableStyleMedium29",
            "TableStyleDark12",
            "TableStyleLight0",
            "TableStyleLight01",
            "TableStyle",
            "PivotStyleLight1",
            "Mine",
            "TableStyleMedium",
            "TableStyleLight-1",
        ] {
            assert!(!is_builtin_table_style(bad), "{bad}");
        }
        let all = (1..=21)
            .map(|n| format!("TableStyleLight{n}"))
            .chain((1..=28).map(|n| format!("TableStyleMedium{n}")))
            .chain((1..=11).map(|n| format!("TableStyleDark{n}")));
        assert_eq!(all.filter(|n| is_builtin_table_style(n)).count(), 60);
    }
}
