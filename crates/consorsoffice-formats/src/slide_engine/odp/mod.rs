//! OASIS OpenDocument Presentation (`.odp`) codec module backed by `pptx5-opc` container
//! handling (`OpcPackage::from_bytes_with_policy` / `OpcPackage::set_part_stored` for ODF 1.2
//! Stored `mimetype`) and `pptx5::engine::PresentationSession::open_odp_with_options` /
//! `export_odp_bytes`, preserving full `RichSlideDeck` IR round-trip parity.

pub(crate) mod ext_read;
pub(crate) mod ext_write;
pub(crate) mod media;
pub(crate) mod parity_ext;
pub(crate) mod rich;
pub(crate) mod rich_extras;
pub(crate) mod rich_read;
pub(crate) mod rich_read_styles;
pub(crate) mod rich_warp;
pub(crate) mod text_style;
pub(crate) mod transition;

use pptx5::engine::PresentationSession;
use pptx5::opc::OpcPackage;

use super::{
    consorsoffice_pptx5_open_options, consorsoffice_pptx5_zip_policy, map_engine_error,
    map_opc_error, should_store_opc_entry,
};
use crate::odf_hwpx_codecs::{OdfCodec, OdpUnpacked};
use crate::{ConsorsOfficeError, ContainerFamily, RichSlideDeck, ZipArchiveEntry};

/// Unpacks an `.odp` archive through `pptx5::opc::OpcPackage::from_bytes_with_policy` under
/// ConsorsOffice PD-262 limits, checking ODF encryption markers and mimetype.
pub(crate) fn unpack_odp_opc_entries(
    bytes: &[u8],
) -> Result<Vec<ZipArchiveEntry>, ConsorsOfficeError> {
    let pkg = OpcPackage::from_bytes_with_policy(bytes, consorsoffice_pptx5_zip_policy())
        .map_err(map_opc_error)?;
    if let Some(mime_raw) = pkg.get_part("mimetype") {
        let actual = std::str::from_utf8(&mime_raw).unwrap_or_default().trim();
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

/// Packs an `.odp` archive through `pptx5::opc::OpcPackage` with ODF 1.2 Stored `mimetype` first.
pub(crate) fn pack_odp_opc_entries(
    entries: &[(String, Vec<u8>)],
) -> Result<Vec<u8>, ConsorsOfficeError> {
    let mut pkg = OpcPackage::new_empty();
    for (path, data) in entries {
        if should_store_opc_entry(path) {
            pkg.set_part_stored(path, data.clone());
        } else {
            pkg.set_part(path, data.clone());
        }
    }
    pkg.to_bytes().map_err(map_opc_error)
}

/// Packs a [`RichSlideDeck`] into an OASIS `.odp` presentation archive via `pptx5`.
pub fn pack_odp_rich(deck: &RichSlideDeck) -> Result<Vec<u8>, ConsorsOfficeError> {
    rich::pack_odp_rich(deck)
}

/// Unpacks an OASIS `.odp` presentation archive into a [`RichSlideDeck`] via `pptx5`.
pub fn unpack_odp_rich(bytes: &[u8]) -> Result<RichSlideDeck, ConsorsOfficeError> {
    rich_read::unpack_odp_rich(bytes)
}

/// Unpacks an OASIS `.odp` presentation archive into `(title, Vec<(title, bullets, notes)>)`.
pub fn unpack_odp(bytes: &[u8]) -> Result<OdpUnpacked, ConsorsOfficeError> {
    let deck = unpack_odp_rich(bytes)?;
    let slides = deck.to_legacy_slides();
    Ok((deck.title, slides))
}

/// Opens an `.odp` archive directly in a `pptx5` [`PresentationSession`] with isolated host fonts
/// and PD-262 ZIP limits.
pub fn open_odp_session(bytes: &[u8]) -> Result<PresentationSession, ConsorsOfficeError> {
    PresentationSession::open_odp_with_options(bytes, &consorsoffice_pptx5_open_options())
        .map_err(map_engine_error)
}
