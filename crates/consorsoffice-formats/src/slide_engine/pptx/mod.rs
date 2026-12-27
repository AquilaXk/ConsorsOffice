//! PresentationML (`.pptx` / `.ppsx` / `.potx`) codec module backed by `pptx5-opc` container
//! handling (`OpcPackage::from_bytes_with_policy` / `OpcPackage::to_bytes`) and `pptx5-engine`
//! validation & session primitives, preserving full `RichSlideDeck` IR round-trip parity.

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

use pptx5::opc::OpcPackage;

use super::{consorsoffice_pptx5_zip_policy, map_opc_error, should_store_with_ratio_guard};
use crate::{ConsorsOfficeError, OoxmlPptxPayload, RichSlideDeck, ZipArchiveEntry};

pub use integrity::{
    validate_ooxml_package, OoxmlIntegrityCheck, OoxmlIntegrityIssue, OoxmlIntegrityReport,
    OoxmlPackageKind, MAX_INTEGRITY_ISSUES,
};

/// Unpacks a ZIP container through `pptx5::opc::OpcPackage::from_bytes_with_policy` enforcing
/// ConsorsOffice PD-262 limits (`max_entries <= 4096`, `max_single_entry_bytes <= 64 MiB`,
/// `max_total_uncompressed_bytes <= 256 MiB`, `max_compression_ratio <= 100`, ASCII
/// case-insensitive duplicate part rejection, path traversal rejection, and external relationship
/// quarantine for `file:`/`smb:`/UNC targets).
pub(crate) fn unpack_opc_entries(bytes: &[u8]) -> Result<Vec<ZipArchiveEntry>, ConsorsOfficeError> {
    if crate::encrypted_container::is_ole2_offcrypto_encrypted(bytes) {
        return Err(ConsorsOfficeError::EncryptedDocumentUnsupported(
            crate::DocumentFormat::Pptx,
        ));
    }
    let pkg = OpcPackage::from_bytes_with_policy(bytes, consorsoffice_pptx5_zip_policy())
        .map_err(map_opc_error)?;
    let mut entries = Vec::with_capacity(pkg.part_names().len());
    for name in pkg.part_names() {
        if let Some(data) = pkg.get_part(name) {
            let owned = data.into_owned();
            let crc32 = pptx5::opc::crc32_checksum(&owned);
            entries.push(ZipArchiveEntry {
                path: name.clone(),
                data: owned,
                crc32,
            });
        }
    }
    Ok(entries)
}

/// Packs `(path, bytes)` entries into a deterministic OPC ZIP archive via `pptx5::opc::OpcPackage`.
pub(crate) fn pack_opc_entries(
    entries: &[(String, Vec<u8>)],
) -> Result<Vec<u8>, ConsorsOfficeError> {
    let mut pkg = OpcPackage::new_empty();
    for (path, data) in entries {
        if should_store_with_ratio_guard(path, data) {
            pkg.set_part_stored(path, data.clone());
        } else {
            pkg.set_part(path, data.clone());
        }
    }
    pkg.to_bytes().map_err(map_opc_error)
}

/// Packs a simple [`OoxmlPptxPayload`] into `.pptx` or `.ppsx` via `pptx5`.
pub fn pack_pptx(payload: &OoxmlPptxPayload) -> Result<Vec<u8>, ConsorsOfficeError> {
    let deck = RichSlideDeck::from_legacy_slides(
        &payload.title,
        payload.is_slideshow,
        payload.slides.clone(),
    );
    pack_pptx_rich(&deck, payload.is_slideshow)
}

/// Unpacks `.pptx` / `.ppsx` / `.potx` into a legacy [`OoxmlPptxPayload`] via `pptx5`.
pub fn unpack_pptx(bytes: &[u8]) -> Result<OoxmlPptxPayload, ConsorsOfficeError> {
    let deck = unpack_pptx_rich(bytes)?;
    let slides = deck.to_legacy_slides();
    Ok(OoxmlPptxPayload {
        title: deck.title,
        is_slideshow: deck.is_slideshow,
        slides,
    })
}

/// Packs a [`RichSlideDeck`] into `.pptx` or `.ppsx` via `pptx5`.
pub fn pack_pptx_rich(
    deck: &RichSlideDeck,
    is_slideshow: bool,
) -> Result<Vec<u8>, ConsorsOfficeError> {
    rich::pack_pptx_rich(deck, is_slideshow)
}

/// Unpacks `.pptx` / `.ppsx` / `.potx` into a [`RichSlideDeck`] via `pptx5`.
pub fn unpack_pptx_rich(bytes: &[u8]) -> Result<RichSlideDeck, ConsorsOfficeError> {
    rich_read::unpack_pptx_rich(bytes)
}
