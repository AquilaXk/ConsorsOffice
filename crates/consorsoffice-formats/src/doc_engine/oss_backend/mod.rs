//! Step 7 Open-Source DOCX Engine Backend (`quick-xml` + `zip` + `parley 0.13` + `taffy 0.17`
//! + `paint_ir` + `font_layer` + `docx_patcher`), with **zero `docx4` usage**.
//!
//! # Architecture (Step 7 Staged Order)
//! 1. **Fail-Closed Preflight & OPC Reader (`package`)**: Enforces PD-262 ZIP/entry/decompression
//!    ratio/path-traversal/duplicate-path/VBA-macro/encrypted-container/strict-UTF/XXE/XML-depth/
//!    nested-table-depth/node-count bounds before parsing `word/document.xml`, `word/styles.xml`,
//!    `word/numbering.xml`, `word/header*.xml`, `word/footer*.xml`, `word/footnotes.xml`,
//!    `word/comments.xml`, and `.rels`.
//! 2. **Font & Style Cascade (`style`)**: Cascades `docDefaults` → `styles.xml` (`w:basedOn` chain
//!    with strict cycle and depth guards) → paragraph `w:pPr` → character `w:rStyle` → run `w:rPr`,
//!    selecting `w:rFonts` (`ascii` / `hAnsi` / `eastAsia` / `cs`) and resolving through
//!    [`crate::font_layer::FontResolver`] while recording every `FontSubstitutionBadge`.
//! 3. **CJK Line-Breaking & Box/Table Layout (`layout`)**: Uses `parley 0.13` (`parlance =0.1.1`)
//!    for Unicode UAX #14 CJK/Latin line breaking, shaping, and line/glyph metrics, paired with
//!    `taffy 0.17` (`Display::Grid` and `Display::Flex`) for block flow and table layout
//!    (`w:tblGrid`, `w:gridSpan`, `w:vMerge`, and recursive nested tables).
//! 4. **Headers/Footers, Images, Footnotes, Lists & Scoped Pagination (`render`)**: Emits a
//!    validated [`crate::paint_ir::PageLayerTree`] with mandatory `SourceAnchor`
//!    (`source_node_id` + `byte_range`) and `RectPt` on every operation, plus an explicit
//!    [`DocFeatureLossReport`].
//! 5. **Basic Editing & Lossless Save Bridge (`edit`)**: Wires top-level paragraph text edits into
//!    [`crate::docx_patcher::DocxPreservedPackage`] so all untouched auxiliary ZIP parts and
//!    untouched XML nodes survive save byte-for-byte.
//!
//! # Scoped Boundaries & Explicit Non-Goals (PD-1214 / PD-1215)
//! To avoid reinventing a full desktop word-processor pagination engine, this backend explicitly
//! bounds its layout scope and surfaces every unsupported complex construct via
//! [`DocFeatureLossReport`] rather than silently dropping it:
//! - **Multi-column newspaper flow & floating wrap frames** (`w:cols num > 1`, `wp:anchor` wrap
//!   modes): audited as `MultiColumnLayout` / `FloatingWrapFrame` and laid out in single-column
//!   inline flow.
//! - **Tracked-changes visual redline layout** (`w:ins` / `w:del` revision bars and strikethrough
//!   balloons): inserted text is preserved in flow; revisions are audited as `TrackedChanges`.
//! - **OMML mathematical equation rendering** (`m:oMath` / `m:oMathPara`): audited as `OmmlMath`
//!   without custom equation typesetting.
//! - **VML legacy shapes** (`w:pict` / `v:shape`): embedded `<w:txbxContent>` text is extracted
//!   into the `Float` layer so zero `<w:t>` text is lost, while vector shape geometry is audited
//!   as `VmlLegacyShape`.
//! - **Complex field code evaluation** (`w:fldChar` / `w:instrText`, `w:fldSimple`): cached
//!   display text is preserved; dynamic field recalculation (`PAGE`, `TOC`, `REF`, `IF`) is
//!   audited as `ComplexFieldCode`.
//! - **Embedded charts, review comment balloons, endnotes, and SmartArt** (`word/charts/*`,
//!   `word/comments.xml`, `word/endnotes.xml`, `word/diagrams/*`): audited explicitly in
//!   [`DocFeatureLossReport`] and preserved untouched during `docx_patcher` edits.
//! - **Advanced multi-pass pagination**: greedy vertical pagination handles `w:sectPr` page size
//!   and margins, `w:pageBreakBefore`, `<w:br w:type="page"/>`, and mid-document section breaks,
//!   but does NOT implement widow/orphan lookahead, `keepNext`/`keepLines` multi-page backtracking,
//!   cross-page table row splitting, or iterative footnote-body split balancing.

pub mod edit;
pub mod layout;
pub mod package;
pub mod render;
pub mod style;

pub use edit::{
    apply_docx_paragraph_edits, apply_docx_paragraph_edits_with_limits, edit_docx_paragraph_text,
    ParagraphTextEdit,
};
pub use layout::{
    compute_block_flow_offsets, DocLayoutEngine, LaidBlock, LaidImage, LaidLine, LaidParagraph,
    LaidTable, LaidTableCell, LaidTextFragment,
};
pub use package::{
    DocBlock, DocComment, DocFeatureLossReport, DocFootnote, DocInlineImage, DocParagraph, DocRun,
    DocRunItem, DocTable, DocTableCell, DocTableRow, DocUnsupportedFeature,
    DocUnsupportedFeatureKind, DocxOssLimits, DocxOssPackage, HeaderFooterRef,
    HeaderFooterSlotKind, NumberingCatalog, NumberingLevel, OpcRelationship, SectionProps,
    VMergeKind,
};
pub use render::{
    render_docx_to_page_layer_tree, render_package_to_page_layer_tree, DocxRenderOptions,
    DocxRenderResult,
};
pub use style::{
    contains_cjk, FontSlots, LineSpacingMode, ParaAlign, RawParagraphProps, RawRunProps,
    ResolvedParagraphStyle, ResolvedRunStyle, StyleDef, StyleKind, StyleSheet,
    DEFAULT_EAST_ASIA_FONT, DEFAULT_LATIN_FONT, DEFAULT_MAX_STYLE_CHAIN_DEPTH,
};
