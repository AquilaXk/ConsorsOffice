//! ConsorsOffice HWP engine compatibility facade backed by `rhwp 0.9.3` (MIT).
//!
//! All HWP 5.0 / HWPX parsing, serialization, distribution decryption, and PDF export
//! delegate to `rhwp 0.9.3` while preserving ConsorsOffice's stateful editing, note layout,
//! chart layout, object-property rendering, and PD-262 Fail-Closed security contracts.

pub mod commands;
pub mod convert;
pub mod editor;
pub mod error;
pub mod io;
pub mod layout;
pub mod model;
pub mod paint;
pub mod render;
pub mod units;

pub use commands::{
    intern_char_shape, intern_para_shape, CharFormatMods, ControlCodeKind, EditCommand,
    ParaFormatMods, TrackChangeOp,
};
pub use editor::{DocumentCore, EditorSession};
pub use error::{HwpEngineError, Result};
pub use io::{
    parse_bytes, parse_bytes_with_limits, serialize_document, serialize_hwp5_encrypted,
    serialize_hwpx_encrypted, CipherAlgorithm, EncryptOptions, Hwp5SerializeOptions,
    HwpxSerializeOptions, KdfHash, ParseLimits, SerializeFormat, SerializeOptions,
};
pub use layout::layout_document_to_paint_document;
pub use model::{Document, DocumentFormat, DocumentVersion};
pub use paint::{
    FontCategory, FontEnvironment, PaintDocument, PaintPage, PaintPlane, PaintResources,
    PdfRenderOptions, PdfTextMode, RenderProfile, SemanticHtmlOptions, SharedFontDb,
    SvgRenderOptions,
};
pub use render::{
    render_document_to_semantic_html, render_paint_document_to_pdf_with_fonts,
    render_paint_document_to_pngs, render_paint_document_to_svg,
    render_paint_document_to_svg_with_options, render_paint_page_to_png_with_options,
};
pub use units::{ColorRef, HwpUnit, LicenseFlags, Margins, RectPx};
