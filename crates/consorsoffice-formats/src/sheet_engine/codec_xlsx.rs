//! ECMA-376 `.xlsx` / `.xlsm` / `.xltx` and `[MS-OFFCRYPTO]` encrypted `.xlsx` codec
//! entrypoints delegating to the full-parity `sheet_engine::xlsx` XML codec, `ZipArchiveCodec`,
//! and `crate::ooxml_crypto` with PD-262 Fail-Closed security enforcement.

use std::collections::HashSet;

use crate::{
    ConsorsOfficeError, DocumentFormat, OdsUnpacked, SheetStyling, XlsxFormulaCache,
    ZipArchiveCodec, ZipArchiveEntry, ZipSecurityPolicy,
};

/// Rejects ZIP archives containing case-insensitive duplicate entry paths Fail-Closed (PD-262).
pub(crate) fn reject_case_insensitive_duplicate_zip_entries(
    entries: &[ZipArchiveEntry],
) -> Result<(), ConsorsOfficeError> {
    let mut seen: HashSet<String> = HashSet::with_capacity(entries.len());
    for entry in entries {
        let key = entry.path.to_ascii_lowercase();
        if !seen.insert(key) {
            return Err(ConsorsOfficeError::SecurityViolation(format!(
                "스프레드시트 파일에 대소문자만 다른 중복 항목이 포함되어 있습니다: {}",
                entry.path
            )));
        }
    }
    Ok(())
}

/// Ensures a freshly encoded ZIP archive (`.xlsx` / `.ods`) satisfies the 90:1 self-save ratio
/// guard (`MAX_PACKED_RATIO = 90`, strictly below the 100:1 open bomb limit) by repacking via
/// `ZipArchiveCodec::pack_compressed` when any entry exceeds 90:1.
pub(crate) fn ensure_openable_zip_ratio(bytes: Vec<u8>) -> Result<Vec<u8>, ConsorsOfficeError> {
    let strict_self_save = ZipSecurityPolicy {
        max_compression_ratio: 90.0,
        ..ZipSecurityPolicy::default()
    };
    if ZipArchiveCodec::verify_structure(&bytes, &strict_self_save).is_ok() {
        return Ok(bytes);
    }
    let relaxed = ZipSecurityPolicy {
        max_compression_ratio: 10_000.0,
        ..ZipSecurityPolicy::default()
    };
    let entries = ZipArchiveCodec::unpack(&bytes, &relaxed)?;
    let pairs: Vec<(String, Vec<u8>)> = entries.into_iter().map(|e| (e.path, e.data)).collect();
    ZipArchiveCodec::pack_compressed(&pairs)
}

#[allow(dead_code, reason = "shared hyperlink scheme validator")]
pub(crate) fn is_safe_link_on_open(target: &str) -> bool {
    let t = target.trim();
    if t.is_empty() || t.chars().any(|c| c.is_control()) {
        return false;
    }
    if t.starts_with('#') {
        return true;
    }
    let lower = t.to_ascii_lowercase();
    lower.starts_with("http://") || lower.starts_with("https://") || lower.starts_with("mailto:")
}

/// Encodes sheets, formula caches, and stylings to standard ECMA-376 `.xlsx`.
pub fn pack_xlsx(
    sheets: &[OdsUnpacked],
    caches: &[XlsxFormulaCache],
    stylings: &[SheetStyling],
) -> Result<Vec<u8>, ConsorsOfficeError> {
    let bytes = super::xlsx::codec::pack_xlsx_multi_styled(sheets, caches, stylings)?;
    ensure_openable_zip_ratio(bytes)
}

/// Decodes `.xlsx` / `.xlsm` / `.xltx` enforcing PD-262 ZIP limits, case-insensitive duplicate
/// part rejection, DTD/XXE validation, and cumulative 256 MiB `DecodeBudget`.
pub fn unpack_xlsx(
    bytes: &[u8],
    with_styling: bool,
) -> Result<super::UnpackedWorkbook, ConsorsOfficeError> {
    if crate::encrypted_container::is_ole2_offcrypto_encrypted(bytes) {
        return Err(ConsorsOfficeError::EncryptedDocumentUnsupported(
            DocumentFormat::Xlsx,
        ));
    }
    let policy = ZipSecurityPolicy::default();
    ZipArchiveCodec::verify(bytes, &policy)?;
    let entries = ZipArchiveCodec::unpack(bytes, &policy)?;
    reject_case_insensitive_duplicate_zip_entries(&entries)?;
    super::xlsx::codec::unpack_xlsx_inner_from_entries(&entries, with_styling)
}

/// Decodes password-protected `[MS-OFFCRYPTO]` OOXML `.xlsx` through our OLE2 reader and
/// `ooxml_crypto` enforcing PD-262 limits (`spinCount <= 1_000_000`, plaintext <= 256 MiB) and
/// full `SheetStyling` restoration (`eo:customLists`, watch list, pivots, charts, rules, etc.).
pub fn unpack_encrypted_xlsx(
    bytes: &[u8],
    password: &str,
    with_styling: bool,
) -> Result<super::UnpackedWorkbook, ConsorsOfficeError> {
    crate::verify_encrypted_ooxml_container(bytes)?;
    let plain = crate::ooxml_crypto::decrypt_ooxml(bytes, password)?;
    let policy = ZipSecurityPolicy::default();
    ZipArchiveCodec::verify(&plain, &policy)?;
    let entries = ZipArchiveCodec::unpack(&plain, &policy)?;
    reject_case_insensitive_duplicate_zip_entries(&entries)?;
    super::xlsx::codec::unpack_xlsx_inner_from_entries(&entries, with_styling)
}

/// Encrypts an `.xlsx` workbook with ECMA-376 Agile AES-256-CBC + SHA-512 through our flat OLE2
/// container writer (supporting DIFAT chains beyond 109 FAT sectors).
pub fn pack_encrypted_xlsx(
    sheets: &[OdsUnpacked],
    caches: &[XlsxFormulaCache],
    stylings: &[SheetStyling],
    password: &str,
) -> Result<Vec<u8>, ConsorsOfficeError> {
    let plain = pack_xlsx(sheets, caches, stylings)?;
    crate::ooxml_crypto::validate_encrypted_plaintext_len(plain.len() as u64)?;
    crate::ooxml_crypto::encrypt_ooxml_agile(&plain, password)
}

/// Qualifies modern spreadsheet functions with ECMA-376 `_xlfn.` / `_xlws.` / `_xlpm.` / `_xleta.`
/// prefixes and converts `A1#` → `_xlfn.ANCHORARRAY(A1)` and `@x` → `_xlfn.SINGLE(x)` under PD-363 bounds.
pub fn to_file_formula(text: &str) -> String {
    super::xlsx::xlsx_formula_text::to_file_formula(text)
}

/// Strips OOXML file-only formula prefixes (`_xlfn.`, `_xlws.`, `_xlpm.`, `_xleta.`) outside string
/// literals, converting `_xlfn.ANCHORARRAY(ref)` back to `ref#` and `_xlfn.SINGLE(x)` to `@x`
/// under PD-363 bounds.
pub fn from_file_formula(text: &str) -> String {
    super::xlsx::xlsx_formula_text::from_file_formula(text)
}
