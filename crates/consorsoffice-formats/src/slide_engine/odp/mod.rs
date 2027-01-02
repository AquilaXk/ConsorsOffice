//! OASIS OpenDocument Presentation (`.odp`) codec module backed by ConsorsOffice's guarded
//! PKZIP container (`ZipArchiveCodec`, ODF 1.2 Stored `mimetype` first) and pure-Rust ODF XML
//! readers/writers, preserving full `RichSlideDeck` IR round-trip parity.

pub(crate) mod ext_read;
pub(crate) mod ext_write;
pub(crate) mod media;
pub(crate) mod parity_ext;
pub(crate) mod rich;
pub(crate) mod rich_extras;
pub(crate) mod rich_read;
pub(crate) mod rich_read_styles;
pub(crate) mod rich_warp;
pub(crate) mod text_fx;
pub(crate) mod text_style;
pub(crate) mod transition;

use super::{
    consorsoffice_slide_zip_policy, pack_slide_zip_entries, unpack_slide_zip_with_quarantine,
};
use crate::odf_hwpx_codecs::{OdfCodec, OdpUnpacked};
use crate::{ConsorsOfficeError, ContainerFamily, DocumentFormat, RichSlideDeck, ZipArchiveEntry};

/// Unpacks an `.odp` archive under ConsorsOffice PD-262 limits, checking ODF mimetype.
pub(crate) fn unpack_odp_opc_entries(
    bytes: &[u8],
) -> Result<Vec<ZipArchiveEntry>, ConsorsOfficeError> {
    let (entries, _) =
        unpack_slide_zip_with_quarantine(bytes, &consorsoffice_slide_zip_policy(), false)?;
    if let Some(mime_entry) = entries.iter().find(|e| e.path == "mimetype") {
        let actual = std::str::from_utf8(&mime_entry.data)
            .unwrap_or_default()
            .trim();
        if actual != OdfCodec::MIMETYPE_ODP {
            return Err(ConsorsOfficeError::SignatureMismatch {
                expected: ContainerFamily::ZipOdf,
                detail: format!(
                    "ODF mimetype 불일치 (expected: {}, actual: {actual})",
                    OdfCodec::MIMETYPE_ODP
                ),
            });
        }
    }
    Ok(entries)
}

/// Checks `META-INF/manifest.xml` inside an `.odp` archive for ODF encryption markers and fails
/// closed with `EncryptedDocumentUnsupported(Odp)` before opening.
pub(crate) fn check_odp_encryption(bytes: &[u8]) -> Result<(), ConsorsOfficeError> {
    let (entries, _) =
        unpack_slide_zip_with_quarantine(bytes, &consorsoffice_slide_zip_policy(), false)?;
    crate::encrypted_container::check_zip_manifest_encryption(&entries, Some(DocumentFormat::Odp))?;
    Ok(())
}

/// Packs an `.odp` archive with ODF 1.2 Stored `mimetype` first and 90:1 ratio protection.
pub(crate) fn pack_odp_opc_entries(
    entries: &[(String, Vec<u8>)],
) -> Result<Vec<u8>, ConsorsOfficeError> {
    pack_slide_zip_entries(entries)
}

/// Packs a [`RichSlideDeck`] into an OASIS `.odp` presentation archive.
pub fn pack_odp_rich(deck: &RichSlideDeck) -> Result<Vec<u8>, ConsorsOfficeError> {
    rich::pack_odp_rich(deck)
}

/// Unpacks an OASIS `.odp` presentation archive into a [`RichSlideDeck`].
pub fn unpack_odp_rich(bytes: &[u8]) -> Result<RichSlideDeck, ConsorsOfficeError> {
    rich_read::unpack_odp_rich(bytes)
}

/// Unpacks an OASIS `.odp` presentation archive into `(title, Vec<(title, bullets, notes)>)`.
pub fn unpack_odp(bytes: &[u8]) -> Result<OdpUnpacked, ConsorsOfficeError> {
    let deck = unpack_odp_rich(bytes)?;
    let slides = deck.to_legacy_slides();
    Ok((deck.title, slides))
}
