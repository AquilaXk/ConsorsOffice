//! PresentationML (`.pptx` / `.ppsx` / `.potx`) codec module backed by ConsorsOffice's guarded
//! PKZIP container (`ZipArchiveCodec`) and pure-Rust XML parsers/writers, preserving full
//! `RichSlideDeck` IR round-trip parity.

pub(crate) mod action;
pub(crate) mod comments;
pub(crate) mod deck_settings;
pub(crate) mod ext_read;
pub(crate) mod ext_write;
pub mod integrity;
pub(crate) mod master;
pub(crate) mod master_ext;
pub(crate) mod media;
pub(crate) mod parity_ext;
pub(crate) mod presentation;
#[cfg(test)]
mod presentation_tests;
pub(crate) mod rich;
pub(crate) mod rich_read;
pub(crate) mod shape_read;
pub(crate) mod show_lists;
pub(crate) mod theme_cache;
pub(crate) mod theme_color;
pub(crate) mod transition;

use super::{
    consorsoffice_slide_zip_policy, pack_slide_zip_entries, unpack_slide_zip_with_quarantine,
};
use crate::{ConsorsOfficeError, OoxmlPptxPayload, RichSlideDeck, ZipArchiveEntry};

pub use action::{is_forbidden_action_uri, parse_action_uri_strict};
pub use integrity::{
    validate_ooxml_package, OoxmlIntegrityCheck, OoxmlIntegrityIssue, OoxmlIntegrityReport,
    OoxmlPackageKind, MAX_INTEGRITY_ISSUES,
};

/// Unpacks a PresentationML ZIP container enforcing ConsorsOffice PD-262 limits
/// (`max_entries <= 4096`, `max_single_entry_bytes <= 64 MiB`,
/// `max_total_uncompressed_bytes <= 256 MiB`, `max_compression_ratio <= 100`, ASCII
/// case-insensitive duplicate part rejection, path traversal rejection, and external relationship
/// quarantine for `file:`/`smb:`/UNC targets).
pub(crate) fn unpack_opc_entries(bytes: &[u8]) -> Result<Vec<ZipArchiveEntry>, ConsorsOfficeError> {
    if crate::encrypted_container::is_ole2_offcrypto_encrypted(bytes) {
        return Err(ConsorsOfficeError::EncryptedDocumentUnsupported(
            crate::DocumentFormat::Pptx,
        ));
    }
    let (entries, _) =
        unpack_slide_zip_with_quarantine(bytes, &consorsoffice_slide_zip_policy(), true)?;
    Ok(entries)
}

/// Packs `(path, bytes)` entries into a deterministic OPC ZIP archive.
pub(crate) fn pack_opc_entries(
    entries: &[(String, Vec<u8>)],
) -> Result<Vec<u8>, ConsorsOfficeError> {
    pack_slide_zip_entries(entries)
}

/// Packs a simple [`OoxmlPptxPayload`] into `.pptx` or `.ppsx`.
pub fn pack_pptx(payload: &OoxmlPptxPayload) -> Result<Vec<u8>, ConsorsOfficeError> {
    let deck = RichSlideDeck::from_legacy_slides(
        &payload.title,
        payload.is_slideshow,
        payload.slides.clone(),
    );
    pack_pptx_rich(&deck, payload.is_slideshow)
}

/// Unpacks `.pptx` / `.ppsx` / `.potx` into a legacy [`OoxmlPptxPayload`].
pub fn unpack_pptx(bytes: &[u8]) -> Result<OoxmlPptxPayload, ConsorsOfficeError> {
    let deck = unpack_pptx_rich(bytes)?;
    let slides = deck.to_legacy_slides();
    Ok(OoxmlPptxPayload {
        title: deck.title,
        is_slideshow: deck.is_slideshow,
        slides,
    })
}

/// Packs a [`RichSlideDeck`] into `.pptx` or `.ppsx`.
pub fn pack_pptx_rich(
    deck: &RichSlideDeck,
    is_slideshow: bool,
) -> Result<Vec<u8>, ConsorsOfficeError> {
    rich::pack_pptx_rich(deck, is_slideshow)
}

/// Unpacks `.pptx` / `.ppsx` / `.potx` into a [`RichSlideDeck`].
pub fn unpack_pptx_rich(bytes: &[u8]) -> Result<RichSlideDeck, ConsorsOfficeError> {
    rich_read::unpack_pptx_rich(bytes)
}
