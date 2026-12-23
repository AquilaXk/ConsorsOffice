//! Pages IWA wire-format registry: object type identifiers, protobuf field numbers,
//! layout descriptors, and packed table-cell constants.
//!
//! All reader and writer modules share these definitions so wire-level schema updates
//! remain localized to this file.

use crate::pages_proto::Message;

/// Object type identifiers carried in `MessageInfo.type`.
pub(crate) mod ty {
    // Document structure
    pub const DOCUMENT_ROOT: u32 = 10000;
    pub const FLOATING_DRAWABLES: u32 = 10010;
    pub const SECTION: u32 = 10011;
    pub const SETTINGS: u32 = 10012;
    pub const HEADER_FOOTER_LIST: u32 = 10143;
    pub const PACKAGE_METADATA: u32 = 11006;

    // Text storages, attachments, styles, fields, and tracked changes
    pub const STORAGE: u32 = 2001;
    pub const ATTACHMENT: u32 = 2003;
    pub const FOOTNOTE_ATTACHMENT: u32 = 2008;
    pub const SHAPE_WITH_TEXT: u32 = 2011;
    pub const FOOTNOTE: u32 = 2012;
    pub const HIGHLIGHT: u32 = 2013;
    pub const COMMENT_INFO: u32 = 2014;
    pub const EQUATION: u32 = 2015;
    pub const PARA_STYLE: u32 = 2022;
    pub const LIST_STYLE: u32 = 2023;
    pub const COLUMN_STYLE: u32 = 2024;
    pub const PLACEHOLDER_FIELD: u32 = 2031;
    pub const HYPERLINK: u32 = 2032;
    pub const COMMENT_FIELD: u32 = 2033;
    pub const DATE_FIELD: u32 = 2034;
    pub const BOOKMARK: u32 = 2035;
    pub const MERGE_FIELD: u32 = 2036;
    pub const RUBY_FIELD: u32 = 2042;
    pub const NUMBER_ATTACHMENT: u32 = 2043;
    pub const CHANGE: u32 = 2060;
    pub const DEPRECATED_AUTHOR: u32 = 2061;
    pub const CHANGE_SESSION: u32 = 2062;
    pub const TOC: u32 = 2240;

    // Annotations, drawables, and charts
    pub const AUTHOR: u32 = 212;
    pub const CAPTION_INFO: u32 = 633;
    pub const SHAPE: u32 = 3004;
    pub const IMAGE: u32 = 3005;
    pub const MOVIE: u32 = 3007;
    pub const GROUP: u32 = 3008;
    pub const CONNECTION_LINE: u32 = 3009;
    pub const COMMENT_TEXT: u32 = 3056;
    pub const COMMENT_TEXT_V2: u32 = 3059;
    pub const CHART_LEGACY: u32 = 5000;
    pub const CHART_GRID_LEGACY: u32 = 5002;
    pub const CHART: u32 = 5021;

    // Tables
    pub const TABLE_INFO: u32 = 6000;
    pub const TABLE_MODEL: u32 = 6001;
    pub const TABLE_TILE: u32 = 6002;
    pub const TABLE_TILE_V2: u32 = 6003;
    pub const CELL_STYLE: u32 = 6004;
    pub const TABLE_DATA_LIST: u32 = 6005;
    pub const TABLE_HEADER_BUCKET: u32 = 6006;
    pub const RICH_TEXT_PAYLOAD: u32 = 6218;
    pub const STROKE_SIDECAR: u32 = 6305;
    pub const STROKE_LAYER: u32 = 6306;
}

/// Hyperlink field numbers and URL policy bounds.
pub(crate) mod hyperlink {
    pub const URL: u32 = 2;
    pub const ALLOWED_SCHEMES: [&str; 5] = ["http://", "https://", "mailto:", "tel:", "ftp://"];
    pub const MAX_URL_BYTES: usize = 4096;
}

/// Document settings fields (`10012`).
pub(crate) mod settings {
    /// `1` = word-processing flow, `0` = page-layout document.
    pub const BODY: u32 = 1;
    /// `0` = footnotes, `1` = document endnotes, `2` = section endnotes.
    pub const NOTE_KIND: u32 = 30;
    /// `0` = numeric, `1` = roman, `2` = symbolic, `3` = fullwidth numeric, `4` = ideographic.
    pub const NOTE_FORMAT: u32 = 31;
    pub const FORMAT_ROMAN: u64 = 1;
    pub const FORMAT_SYMBOLIC: u64 = 2;
    pub const FORMAT_JAPANESE_NUMERIC: u64 = 3;
    pub const FORMAT_JAPANESE_IDEOGRAPHIC: u64 = 4;
    /// `0` = continuous, `1` = restart per page, `2` = restart per section.
    pub const NOTE_NUMBERING: u32 = 32;
    pub const NUMBERING_PER_PAGE: u64 = 1;
    pub const NUMBERING_PER_SECTION: u64 = 2;
    /// Facing pages (duplex spread with distinct even/odd templates).
    pub const FACING_PAGES: u32 = 34;
}

/// Column style properties (`2024`).
pub(crate) mod column {
    pub const PROPS: u32 = 11;
    pub const COLUMNS_NULL: u32 = 6;
    pub const COLUMNS: u32 = 7;
    pub const EQUAL: u32 = 1;
    pub const EQUAL_COUNT: u32 = 1;
    pub const EQUAL_GAP: u32 = 2;
    pub const UNEQUAL: u32 = 2;
    pub const UNEQUAL_FOLLOWING: u32 = 2;
    pub const UNEQUAL_GAP: u32 = 1;
}

/// Shape with text (`2011`) field numbers.
pub(crate) mod shape {
    pub const TEXT_STORAGE: u32 = 2;
}

/// Footnote (`2008` / `2012`) field numbers.
pub(crate) mod footnote {
    pub const TEXT_STORAGE: u32 = 2;
}

/// Image drawable (`3005`) field numbers.
pub(crate) mod image {
    pub const DRAWABLE: u32 = 1;
    pub const MASK: u32 = 5;
    pub const DATA: u32 = 11;
}

/// Common drawable super-message field numbers.
pub(crate) mod drawable {
    pub const GEOMETRY: u32 = 1;
    pub const DESCRIPTION: u32 = 8;
    pub const TITLE: u32 = 10;
    pub const CAPTION: u32 = 11;
    pub const TITLE_HIDDEN: u32 = 12;
    pub const CAPTION_HIDDEN: u32 = 13;
}

/// Floating drawable container (`10010`) field numbers.
pub(crate) mod floating {
    pub const PAGE_GROUPS: u32 = 1;
    pub const GROUP_PAGE: u32 = 1;
    pub const GROUP_DRAWABLES: u32 = 4;
}

/// Drawable geometry submessage field numbers (points).
pub(crate) mod geometry {
    pub const POSITION: u32 = 1;
    pub const SIZE: u32 = 2;
}

/// Package metadata (`11006`) field numbers.
pub(crate) mod package_metadata {
    pub const DATA_INFOS: u32 = 4;
}

/// Package data entry submessage field numbers.
pub(crate) mod data_info {
    pub const IDENTIFIER: u32 = 1;
    pub const PREFERRED_NAME: u32 = 3;
    pub const FILE_NAME: u32 = 4;
}

/// Document root (`10000`) field numbers (dimensions and margins in points).
pub(crate) mod root {
    pub const BODY_STORAGE: u32 = 4;
    pub const SETTINGS: u32 = 7;
    pub const PAGE_WIDTH: u32 = 30;
    pub const PAGE_HEIGHT: u32 = 31;
    pub const LEFT_MARGIN: u32 = 32;
    pub const RIGHT_MARGIN: u32 = 33;
    pub const TOP_MARGIN: u32 = 34;
    pub const BOTTOM_MARGIN: u32 = 35;
    pub const HEADER_MARGIN: u32 = 36;
    pub const FOOTER_MARGIN: u32 = 37;
}

/// Section archive (`10011`) field numbers.
pub(crate) mod section {
    pub const INHERIT_PREVIOUS_HEADER_FOOTER: u32 = 17;
    pub const FIRST_PAGE_DIFFERENT: u32 = 18;
    pub const EVEN_ODD_PAGES_DIFFERENT: u32 = 19;
    pub const FIRST_TEMPLATE_PAGE: u32 = 23;
    pub const EVEN_TEMPLATE_PAGE: u32 = 24;
    pub const ODD_TEMPLATE_PAGE: u32 = 25;
    pub const FIRST_PAGE_HIDES_HEADER_FOOTER: u32 = 28;
}

/// Page-number / page-count attachment (`2043`) field numbers.
pub(crate) mod number_attachment {
    pub const SUPER: u32 = 1;
    pub const KIND: u32 = 2;
    pub const KIND_PAGE_NUMBER: u64 = 0;
    pub const KIND_PAGE_COUNT: u64 = 1;
}

/// Tracked change (`2060`), session (`2062`), and author (`212` / `2061`) field numbers.
pub(crate) mod change {
    pub const KIND: u32 = 1;
    pub const KIND_INSERTION: u64 = 1;
    pub const KIND_DELETION: u64 = 2;
    pub const SESSION: u32 = 2;
    pub const SESSION_AUTHOR: u32 = 2;
    pub const AUTHOR_NAME: u32 = 1;
}

/// Equation extension (`3005`) and standalone equation (`2015`) field numbers and cap.
pub(crate) mod equation {
    pub const IMAGE_EXT_FIRST: u32 = 100;
    pub const IMAGE_EXT_LAST: u32 = 103;
    pub const INFO_FIELDS: [u32; 3] = [2, 3, 4];
    pub const NESTED_FIELDS: [u32; 2] = [1, 2];
    pub const MAX_EQUATION_BYTES: usize = 64 * 1024;
}

/// Chart drawable (`5021` / `5000`) and grid (`5002` / inline) field numbers.
pub(crate) mod chart {
    pub const EXTENSION: u32 = 10000;
    pub const CHART_TYPE: u32 = 1;
    pub const GRID: u32 = 7;
    pub const GRID_ROW_NAMES: u32 = 1;
    pub const GRID_COL_NAMES: u32 = 2;
    pub const GRID_ROWS: u32 = 3;
    pub const ROW_VALUES: u32 = 1;
    pub const VAL_NUMBER: u32 = 1;
    pub const VAL_LEGACY_DATE: u32 = 2;
    pub const VAL_DURATION: u32 = 3;
    pub const VAL_DATE: u32 = 4;
}

/// Text storage (`2001`) and attribute-table field numbers.
pub(crate) mod storage {
    pub const TEXT: u32 = 3;
    pub const PARA_STYLE_TABLE: u32 = 5;
    pub const LIST_LEVEL_TABLE: u32 = 6;
    pub const ENTRY_LEVEL: u32 = 2;
    pub const LIST_STYLE_TABLE: u32 = 7;
    pub const CHAR_STYLE_TABLE: u32 = 8;
    pub const ATTACHMENT_TABLE: u32 = 9;
    pub const FOOTNOTE_TABLE: u32 = 11;
    pub const SMARTFIELD_TABLE: u32 = 11;
    pub const LAYOUT_STYLE_TABLE: u32 = 12;
    pub const FOOTNOTE_TABLE_V2: u32 = 16;
    pub const SECTION_TABLE: u32 = 17;
    pub const LANGUAGE_OR_FIELD_TABLE: u32 = 19;
    pub const INSERTION_TABLE: u32 = 21;
    pub const DELETION_TABLE: u32 = 22;
    /// Run-anchored tables scanned for mark objects across IWA format generations.
    pub const MARK_TABLES: [u32; 7] = [11, 15, 16, 19, 21, 22, 23];
    pub const FOOTNOTE_MARK_CHAR: char = '\u{E}';
    pub const TABLE_ENTRIES: u32 = 1;
    pub const ENTRY_INDEX: u32 = 1;
    pub const ENTRY_OBJECT: u32 = 2;
}

/// Common style archive field numbers.
pub(crate) mod style {
    pub const HEADER: u32 = 1;
    pub const HEADER_IDENTIFIER: u32 = 2;
    pub const HEADER_PARENT: u32 = 3;
    pub const CHAR_PROPS: u32 = 11;
    pub const PARA_PROPS: u32 = 12;
    pub const COMPACT_CHAR_PROPS: u32 = 2;
    pub const COMPACT_PARA_PROPS: u32 = 3;
    pub const LIST_LEVEL_TYPES: u32 = 11;
    pub const LIST_LEVEL_NUMBER_FORMATS: u32 = 15;
}

/// Field layout descriptor for a character-property submessage.
pub(crate) struct CharPropFields {
    pub bold: u32,
    pub italic: u32,
    pub underline: u32,
    pub strike: u32,
    pub size_pt: u32,
    pub color: u32,
    pub highlight: Option<u32>,
    pub font: Option<u32>,
    pub script: Option<u32>,
    pub font_alt: Option<u32>,
    pub highlight_alt: Option<u32>,
    pub fill: Option<u32>,
    pub tracking: Option<u32>,
}

/// Full character property layout (`style::CHAR_PROPS`).
pub(crate) const FULL_CHAR_FIELDS: CharPropFields = CharPropFields {
    bold: 1,
    italic: 2,
    underline: 11,
    strike: 12,
    size_pt: 3,
    color: 7,
    highlight: Some(19),
    font: Some(16),
    script: Some(10),
    font_alt: Some(5),
    highlight_alt: Some(26),
    fill: Some(46),
    tracking: Some(27),
};

/// Compact character property layout (`style::COMPACT_CHAR_PROPS`).
pub(crate) const COMPACT_CHAR_FIELDS: CharPropFields = CharPropFields {
    bold: 1,
    italic: 2,
    underline: 3,
    strike: 4,
    size_pt: 6,
    color: 7,
    highlight: Some(19),
    font: Some(5),
    script: Some(10),
    font_alt: None,
    highlight_alt: None,
    fill: None,
    tracking: None,
};

/// Extracts the character-property submessage and matching layout descriptor from a style message.
pub(crate) fn char_props_layout<'a>(
    style_msg: &Message<'a>,
) -> Option<(Message<'a>, &'static CharPropFields)> {
    if let Ok(Some(props)) = style_msg.sub(style::CHAR_PROPS) {
        return Some((props, &FULL_CHAR_FIELDS));
    }
    let props = style_msg.sub(style::COMPACT_CHAR_PROPS).ok().flatten()?;
    Some((props, &COMPACT_CHAR_FIELDS))
}

/// Color message RGBA float field numbers (`0.0..=1.0`).
pub(crate) const COLOR_RGBA: [u32; 4] = [3, 4, 5, 6];

/// Paragraph property field numbers and alignment enum values.
pub(crate) mod para_props {
    pub const ALIGNMENT: u32 = 1;
    pub const ALIGN_LEFT: u64 = 0;
    pub const ALIGN_RIGHT: u64 = 1;
    pub const ALIGN_CENTER: u64 = 2;
    pub const ALIGN_JUSTIFY: u64 = 3;
    pub const FIRST_LINE_INDENT: u32 = 13;
    pub const LEFT_INDENT: u32 = 16;
    pub const LINE_SPACING: u32 = 19;
    pub const RIGHT_INDENT: u32 = 19;
}

/// Compact paragraph property fields and shared line-spacing submessage fields/modes.
pub(crate) mod compact_para {
    pub const FIRST_LINE_INDENT: u32 = 6;
    pub const LEFT_INDENT: u32 = 7;
    pub const LINE_SPACING: u32 = 8;
    pub const SPACING_MODE: u32 = 1;
    pub const SPACING_AMOUNT: u32 = 2;
    pub const SPACING_MULTIPLE: u64 = 0;
    pub const SPACING_MINIMUM: u64 = 1;
    pub const SPACING_EXACT: u64 = 2;
    pub const SPACING_BETWEEN: u64 = 4;
}

/// Field layout descriptor for a paragraph-property submessage.
pub(crate) struct ParaPropFields {
    pub first_line_indent: u32,
    pub left_indent: u32,
    pub line_spacing: u32,
    pub space_before: Option<u32>,
    pub space_after: Option<u32>,
}

/// Primary full paragraph layout (`style::PARA_PROPS`).
pub(crate) const FULL_PARA_FIELDS: ParaPropFields = ParaPropFields {
    first_line_indent: para_props::FIRST_LINE_INDENT,
    left_indent: para_props::LEFT_INDENT,
    line_spacing: para_props::LINE_SPACING,
    space_before: None,
    space_after: None,
};

/// Alternate full paragraph layout carrying space-before/space-after fields (`style::PARA_PROPS`).
pub(crate) const FULL_PARA_FIELDS_ALT: ParaPropFields = ParaPropFields {
    first_line_indent: 7,
    left_indent: 11,
    line_spacing: 13,
    space_before: Some(21),
    space_after: Some(20),
};

/// Compact paragraph layout (`style::COMPACT_PARA_PROPS`).
pub(crate) const COMPACT_PARA_FIELDS: ParaPropFields = ParaPropFields {
    first_line_indent: compact_para::FIRST_LINE_INDENT,
    left_indent: compact_para::LEFT_INDENT,
    line_spacing: compact_para::LINE_SPACING,
    space_before: None,
    space_after: None,
};

/// Character baseline script enum values.
pub(crate) mod baseline {
    pub const SUPERSCRIPT: u64 = 1;
    pub const SUBSCRIPT: u64 = 2;
}

/// List level kind enum values (`style::LIST_LEVEL_TYPES`).
pub(crate) mod list_type {
    pub const IMAGE: u64 = 1;
    pub const BULLET: u64 = 2;
    pub const NUMBER: u64 = 3;
}

/// Paragraph style identifier substrings marking headings and titles.
pub(crate) mod heading {
    pub const HEADING_PREFIX: &str = "paragraphstyle-Heading ";
    pub const TITLE_MARKER: &str = "paragraphstyle-Title";
}

/// Attachment wrapper (`2003`) field numbers.
pub(crate) mod attachment {
    pub const DRAWABLE: u32 = 1;
}

/// Header/footer template strip (`10143`) field numbers.
pub(crate) mod header_footer {
    pub const HEADERS: u32 = 1;
    pub const FOOTERS: u32 = 2;
}

/// Table model, data store, tiles, styles, borders, and merge field numbers.
pub(crate) mod table {
    // Table info (6000) and model (6001)
    pub const INFO_DRAWABLE: u32 = 1;
    pub const INFO_MODEL: u32 = 2;
    pub const MODEL_ID: u32 = 1;
    pub const MODEL_DATA_STORE: u32 = 4;
    pub const MODEL_ROWS: u32 = 6;
    pub const MODEL_COLS: u32 = 7;
    pub const MODEL_DEFAULT_ROW_HEIGHT: u32 = 8;
    pub const MODEL_DEFAULT_COL_WIDTH: u32 = 9;
    pub const MODEL_DEFAULT_COL_WIDTH_F64: u32 = 17;
    pub const MODEL_MERGE_OWNER: u32 = 47;
    pub const MODEL_STROKE_SIDECAR: u32 = 49;

    // Data store submessage
    pub const STORE_COL_HEADERS: u32 = 2;
    pub const STORE_TILES: u32 = 3;
    pub const STORE_STRING_LIST: u32 = 4;
    pub const STORE_STYLE_LIST: u32 = 5;
    pub const STORE_MERGE_REGION_MAP: u32 = 13;
    pub const STORE_RICH_TEXT_LIST: u32 = 17;
    pub const STORE_FORMAT_LIST: u32 = 22;

    // Header size bucket (6006)
    pub const HEADER_BUCKET_ENTRIES: u32 = 2;
    pub const HEADER_ENTRY_INDEX: u32 = 1;
    pub const HEADER_ENTRY_SIZE: u32 = 2;

    // Tile storage and rows (6002 / 6003)
    pub const TILES_ENTRIES: u32 = 1;
    pub const TILE_ID: u32 = 1;
    pub const TILE_REF: u32 = 2;
    pub const TILES_SIZE: u32 = 2;
    pub const DEFAULT_TILE_ROWS: u64 = 256;
    pub const TILE_ROWS: u32 = 5;
    pub const ROW_INDEX: u32 = 1;
    pub const ROW_CELL_BUFFER: u32 = 6;
    pub const ROW_CELL_OFFSETS: u32 = 7;
    pub const NO_CELL_OFFSET: u16 = 0xFFFF;

    // Data list (6005) and rich-text payload (6218)
    pub const LIST_KIND_STYLE: u64 = 4;
    pub const LIST_ENTRIES: u32 = 3;
    pub const ENTRY_KEY: u32 = 1;
    pub const ENTRY_STRING: u32 = 3;
    pub const ENTRY_CELL_STYLE: u32 = 4;
    pub const ENTRY_FORMAT: u32 = 6;
    pub const ENTRY_RICH_TEXT: u32 = 9;
    pub const PAYLOAD_STORAGE: u32 = 1;

    // Cell style (6004)
    pub const CELL_STYLE_OVERRIDES: u32 = 10;
    pub const CELL_STYLE_PROPS: u32 = 11;
    pub const CELL_PROPS_FILL: u32 = 1;
    pub const FILL_COLOR: u32 = 1;

    // Border sidecar (6305) and stroke layer (6306)
    pub const STROKE_SIDECAR_MAX_ORDER: u32 = 1;
    pub const STROKE_SIDECAR_COLS: u32 = 2;
    pub const STROKE_SIDECAR_ROWS: u32 = 3;
    pub const STROKE_SIDECAR_LEFT_COLS: u32 = 4;
    pub const STROKE_SIDECAR_RIGHT_COLS: u32 = 5;
    pub const STROKE_SIDECAR_TOP_ROWS: u32 = 6;
    pub const STROKE_SIDECAR_BOTTOM_ROWS: u32 = 7;
    pub const STROKE_LAYER_INDEX: u32 = 1;
    pub const STROKE_LAYER_RUNS: u32 = 2;
    pub const STROKE_RUN_ORIGIN: u32 = 1;
    pub const STROKE_RUN_LENGTH: u32 = 2;
    pub const STROKE_RUN_STROKE: u32 = 3;
    pub const STROKE_RUN_ORDER: u32 = 4;
    pub const STROKE_COLOR: u32 = 1;
    pub const STROKE_WIDTH: u32 = 2;
    pub const STROKE_PATTERN: u32 = 6;
    pub const STROKE_PATTERN_TYPE: u32 = 1;
    pub const STROKE_PATTERN_DASH: u32 = 4;
    pub const PATTERN_DASHED: u64 = 0;
    pub const PATTERN_SOLID: u64 = 1;
    pub const PATTERN_NONE: u64 = 2;

    // Merge region map (store field 13)
    pub const MERGE_RANGES: u32 = 1;
    pub const RANGE_ORIGIN: u32 = 1;
    pub const RANGE_SIZE: u32 = 2;

    // Merge owner (model field 47): owner identity in field 1, formula store in field 2.
    // Local Pages 14.5 table models carry `47.2 { 2 = 0 }` with no pair field 3 (empty store);
    // non-empty pair layouts and AST nodes have not been observed in a real file.
    pub const OWNER_FORMULA_STORE: u32 = 2;
    pub const OWNER_STORE_PAIRS: u32 = 3;
    pub const OWNER_PAIR_FORMULA: u32 = 2;
    pub const FORMULA_NODES: u32 = 1;
    pub const NODE_LIST: u32 = 1;
    pub const NODE_KIND: u32 = 1;
    pub const NODE_COLON_TRACT: u32 = 40;
    pub const TRACT_COLUMNS: u32 = 3;
    pub const TRACT_ROWS: u32 = 4;
    pub const TRACT_BEGIN: u32 = 1;
    pub const TRACT_END: u32 = 2;
    pub const NODE_COLUMN: u32 = 26;
    pub const NODE_ROW: u32 = 27;
}

/// Cell format specification field numbers and enum values.
pub(crate) mod cell_format {
    pub const KIND: u32 = 1;
    pub const PATTERN: u32 = 2;
    pub const DECIMALS: u32 = 3;
    pub const CURRENCY: u32 = 4;
    pub const THOUSANDS: u32 = 5;
    pub const DECIMALS_V2: u32 = 2;
    pub const MAX_DECIMALS: u64 = 20;
    pub const CURRENCY_V2: u32 = 3;
    pub const DURATION_STYLE: u32 = 7;
    pub const DURATION_LARGEST: u32 = 15;
    pub const DURATION_SMALLEST: u32 = 16;
    pub const KIND_DURATION: u64 = 268;
    pub const DURATION_STYLE_COMPACT: u64 = 1;
    pub const UNIT_WEEK: u64 = 1;
    pub const UNIT_DAY: u64 = 2;
    pub const UNIT_HOUR: u64 = 4;
    pub const UNIT_MINUTE: u64 = 8;
    pub const UNIT_SECOND: u64 = 16;
    pub const KIND_CURRENCY: u64 = 256;
    pub const KIND_NUMBER: u64 = 257;
    pub const KIND_PERCENT: u64 = 258;
    pub const KIND_CHECKBOX: u64 = 264;
}

/// Packed table cell binary layouts (version 5 and version 1).
pub(crate) mod cell {
    // Version-5 packed cell layout
    pub const LEGACY_VERSION: u8 = 5;
    pub const LEGACY_FLAGS_OFFSET: usize = 8;
    pub const LEGACY_FIELDS_OFFSET: usize = 12;
    pub const LEGACY_FLAG_RICH_TEXT_KEY: u32 = 0x10;
    pub const LEGACY_BIT_DECIMAL: u32 = 0;
    pub const LEGACY_BIT_DOUBLE: u32 = 1;
    pub const LEGACY_BIT_DATE: u32 = 2;
    pub const LEGACY_BIT_STRING_KEY: u32 = 3;
    pub const LEGACY_BIT_RICH_TEXT_KEY: u32 = 4;
    pub const LEGACY_BIT_CELL_STYLE: u32 = 5;
    pub const LEGACY_FOUR_BYTE_BITS: u32 = (1 << 3)
        | (1 << 4)
        | (1 << 5)
        | (1 << 6)
        | (1 << 7)
        | (1 << 8)
        | (1 << 9)
        | (1 << 10)
        | (1 << 11)
        | (1 << 12)
        | (1 << 13)
        | (1 << 14)
        | (1 << 15)
        | (1 << 16)
        | (1 << 17)
        | (1 << 18)
        | (1 << 19)
        | (1 << 20);
    pub const LEGACY_LAST_BIT: u32 = 20;
    pub const LEGACY_FORMAT_MASK: u32 = (1 << 13) | (1 << 14) | (1 << 15) | (1 << 16) | (1 << 17);

    // Version-1 packed cell layout
    pub const CURRENT_VERSION: u8 = 1;
    pub const FLAGS_OFFSET: usize = 4;
    pub const FIELDS_OFFSET: usize = 8;

    // Cell kind tags
    pub const TYPE_EMPTY: u8 = 0;
    pub const TYPE_NUMBER: u8 = 2;
    pub const TYPE_STRING: u8 = 3;
    pub const TYPE_DATE: u8 = 5;
    pub const TYPE_BOOL: u8 = 6;
    pub const TYPE_DURATION: u8 = 7;
    pub const TYPE_ERROR: u8 = 8;
    pub const TYPE_RICH_TEXT: u8 = 9;
    pub const TYPE_CURRENCY: u8 = 10;

    // Version-1 flag bit positions and scalar sizes
    pub const KNOWN_FLAG_BITS: u32 = 11;
    pub const VALUE_BIT: u32 = 6;
    pub const RICH_TEXT_KEY_BIT: u32 = 9;
    pub const FORMAT_KEY_BIT: u32 = 10;
    pub const ASSUMED_FIELD_BYTES: usize = 4;
    pub const DECIMAL_BYTES: usize = 16;
    pub const DOUBLE_BYTES: usize = 8;
}

/// Days from 1970-01-01 to 2001-01-01 (epoch for IWA date seconds).
pub(crate) const DATE_EPOCH_DAYS_FROM_UNIX: i64 = 11_323;
