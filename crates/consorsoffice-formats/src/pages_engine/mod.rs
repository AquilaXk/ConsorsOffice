//! ConsorsOffice Pages adapter backed by the `pgx2` engine.
//!
//! All binary container handling (ZIP, nested `Index.zip`, `.pages/` package directories,
//! Snappy framing, IWA/Protobuf wire decoding, `.iwpv2` AES/PBKDF2 decryption, Pages '09 XML
//! migration, BNC v5 tables, PDF 1.7 layout/export, and raster preview generation) is delegated
//! to `pgx2`, clamped to ConsorsOffice PD-262 security budgets with neutral Korean errors.

mod read;
mod read_media;
mod read_style;
mod read_table;
mod render;
mod wire_ext;
mod write;
mod write_loss;

use std::collections::{BTreeMap, BTreeSet};

use pgx2_container::{
    normalize_bundle_outer_entries, read_zip_entries_with_budget, ComponentSlot, ContainerError,
    PagesPackage,
};
use pgx2_contracts::{BudgetViolation, SecurityBudget};
use pgx2_crypto::{decrypt_zip_entries_all, CryptoError};
use pgx2_legacy09::{migrate_pages09_to_iwa, open_pages09_zip_bytes, Legacy09Error};
use pgx2_model::ModelError;
use pgx2_wire::WireError;

use crate::{ConsorsOfficeError, DocumentFormat};

pub use pgx2_wire::{
    decode_reference, decode_zigzag_i64, encode_iwa_objects, read_varint_u64,
    validate_submessage_nesting, ArchiveObject, FieldValue, MessageInfo, ObjectId, RawField,
    RawMessage, MAX_WIRE_NESTING_DEPTH,
};
pub use read::{read_pages, read_pages_with_password};
pub use render::{
    export_pages_to_pdf, export_rich_to_pages_pdf, render_pages_first_page_png,
    save_pages_package_dir_atomic,
};
pub use write::{pack_pages, pack_pages_preserving};
pub use write_loss::{pages_write_loss, PagesWriteLoss};

/// PD-262 ZIP entry ceiling enforced on `.pages` archives.
pub const MAX_PAGES_ZIP_ENTRIES: usize = 4_096;
/// PD-262 PBKDF2 iteration ceiling enforced on `.iwpv2` decryption.
pub const MAX_PAGES_PBKDF2_ITERATIONS: u32 = 1_000_000;
/// PD-262 single-image pixel ceiling enforced on raster decoding.
pub const MAX_PAGES_IMAGE_PIXELS: u64 = 64_000_000;
/// Single decompressed entry cap (64 MiB).
pub const MAX_PAGES_ENTRY_BYTES: usize = 64 * 1024 * 1024;
/// Cumulative package decompressed cap (256 MiB).
pub const MAX_PAGES_TOTAL_BYTES: usize = 256 * 1024 * 1024;

const ENCRYPTED_SUFFIXES: [&str; 2] = [".iwph", ".iwpv2"];

/// Returns the `pgx2` [`SecurityBudget`] clamped to ConsorsOffice PD-262 limits.
pub fn consorsoffice_pgx2_budget() -> SecurityBudget {
    let b = SecurityBudget::strict_default();
    let b = b
        .try_with_max_zip_entries(MAX_PAGES_ZIP_ENTRIES)
        .expect("PD-262 max_zip_entries must be valid");
    let b = b
        .try_with_max_entry_bytes(MAX_PAGES_ENTRY_BYTES)
        .expect("PD-262 max_entry_bytes must be valid");
    let b = b
        .try_with_max_total_bytes(MAX_PAGES_TOTAL_BYTES)
        .expect("PD-262 max_total_bytes must be valid");
    let b = b
        .try_with_pbkdf2_bounds(1, MAX_PAGES_PBKDF2_ITERATIONS)
        .expect("PD-262 pbkdf2_bounds must be valid");
    b.try_with_max_image_pixels(MAX_PAGES_IMAGE_PIXELS)
        .expect("PD-262 max_image_pixels must be valid")
}

pub(crate) fn map_budget_error(_err: &BudgetViolation) -> ConsorsOfficeError {
    ConsorsOfficeError::ResourceBudgetExceeded(
        "Pages 문서가 허용된 보안·자원 상한을 초과했습니다.".to_string(),
    )
}

pub(crate) fn map_wire_error(err: WireError) -> ConsorsOfficeError {
    match err {
        WireError::GroupDepthExceeded
        | WireError::SubmessageDepthExceeded
        | WireError::FieldCountExceeded
        | WireError::RecordCountExceeded => ConsorsOfficeError::ResourceBudgetExceeded(
            "Pages 문서 내부 구조가 허용 한도를 초과했습니다.".to_string(),
        ),
        WireError::Snappy(pgx2_snappy::SnappyError::DecompressedLimitExceeded { .. }) => {
            ConsorsOfficeError::ResourceBudgetExceeded(
                "Pages 문서 압축 해제 크기 한도를 초과했습니다.".to_string(),
            )
        }
        _ => ConsorsOfficeError::CorruptedContainer(
            "Pages 문서 내부 데이터가 손상되었습니다.".to_string(),
        ),
    }
}

pub(crate) fn map_container_error(err: ContainerError) -> ConsorsOfficeError {
    match err {
        ContainerError::EncryptedIwpv2 { .. } => {
            ConsorsOfficeError::EncryptedDocumentUnsupported(DocumentFormat::Pages)
        }
        ContainerError::UnsafeEntryPath(_) => ConsorsOfficeError::SecurityViolation(
            "Pages 문서에 허용되지 않는 경로가 포함되어 있습니다.".to_string(),
        ),
        ContainerError::ZipLimitExceeded(_) => ConsorsOfficeError::SecurityViolation(
            "Pages 압축 파일이 허용된 항목 수·크기·압축비 상한을 초과했습니다.".to_string(),
        ),
        ContainerError::Budget(ref b) => map_budget_error(b),
        ContainerError::Wire(w) => map_wire_error(w),
        ContainerError::InvalidZipSignature
        | ContainerError::MissingRequiredComponent(_)
        | ContainerError::UnsupportedZipCompression { .. }
        | ContainerError::MacOsAliasPlaceholder
        | ContainerError::LegacyIwork09Unsupported
        | ContainerError::Cancelled => ConsorsOfficeError::CorruptedContainer(
            "Pages 문서를 읽을 수 없습니다(손상되었거나 지원하지 않는 컨테이너).".to_string(),
        ),
        _ => ConsorsOfficeError::CorruptedContainer("Pages 문서를 읽지 못했습니다.".to_string()),
    }
}

pub(crate) fn map_crypto_error(err: CryptoError) -> ConsorsOfficeError {
    match err {
        CryptoError::EmptyPassword | CryptoError::InvalidPassword => {
            ConsorsOfficeError::WrongPassword
        }
        CryptoError::Budget(ref b) => map_budget_error(b),
        CryptoError::MissingVerifier => {
            ConsorsOfficeError::EncryptedDocumentUnsupported(DocumentFormat::Pages)
        }
        CryptoError::EntropyUnavailable(_) => ConsorsOfficeError::SecurityViolation(
            "안전한 난수 생성기를 사용할 수 없어 암호화할 수 없습니다.".to_string(),
        ),
        _ => ConsorsOfficeError::CorruptedContainer(
            "암호화된 Pages 문서를 복호화하지 못했습니다.".to_string(),
        ),
    }
}

pub(crate) fn map_legacy09_error(err: Legacy09Error) -> ConsorsOfficeError {
    match err {
        Legacy09Error::Budget(ref b) => map_budget_error(b),
        Legacy09Error::Container(c) => map_container_error(c),
        Legacy09Error::Model(m) => map_model_error(m),
        Legacy09Error::Io(_) => ConsorsOfficeError::CorruptedContainer(
            "구형 Pages 문서 입출력 중 오류가 발생했습니다.".to_string(),
        ),
        _ => ConsorsOfficeError::CorruptedContainer(
            "구형 Pages('09) 문서를 읽을 수 없습니다.".to_string(),
        ),
    }
}

pub(crate) fn map_model_error(err: ModelError) -> ConsorsOfficeError {
    match err {
        ModelError::Container(c) => map_container_error(c),
        ModelError::Wire(w) => map_wire_error(w),
        ModelError::Budget(ref b) => map_budget_error(b),
        ModelError::CyclicStyleInheritance(_) => ConsorsOfficeError::CorruptedContainer(
            "Pages 스타일 상속 구조에 순환 참조가 있습니다.".to_string(),
        ),
        _ => ConsorsOfficeError::CorruptedContainer(
            "Pages 문서 구조를 해석하지 못했습니다.".to_string(),
        ),
    }
}

#[inline]
fn ends_with_ignore_ascii_case(s: &str, suffix: &str) -> bool {
    s.len() >= suffix.len() && s[s.len() - suffix.len()..].eq_ignore_ascii_case(suffix)
}

#[inline]
fn is_single_folder_prefix(prefix: &str) -> bool {
    prefix.is_empty() || (prefix.ends_with('/') && !prefix[..prefix.len() - 1].contains('/'))
}

/// Strips a single outer wrapper folder (e.g. `Doc.pages/` or `Wrapper/`) from ZIP entries.
fn strip_single_wrapper_dir(
    entries: Vec<(String, Vec<u8>)>,
) -> Result<Vec<(String, Vec<u8>)>, ConsorsOfficeError> {
    let entries = normalize_bundle_outer_entries(entries).map_err(map_container_error)?;
    let has_top_marker = entries.iter().any(|(path, _)| {
        path.starts_with("Index/")
            || path.starts_with("Metadata/")
            || matches!(path.as_str(), "index.xml" | "index.xml.gz" | "Index.zip")
            || (!path.contains('/')
                && ENCRYPTED_SUFFIXES
                    .iter()
                    .any(|s| ends_with_ignore_ascii_case(path, s)))
    });
    if has_top_marker {
        return Ok(entries);
    }

    let mut prefix: Option<String> = None;
    for marker in ["Index/", "Metadata/"] {
        for (path, _) in &entries {
            if let Some(idx) = path.find(marker) {
                let p = &path[..idx];
                if is_single_folder_prefix(p)
                    && !p.is_empty()
                    && !p.eq_ignore_ascii_case("Data/")
                    && !p.eq_ignore_ascii_case("QuickLook/")
                {
                    prefix = Some(p.to_string());
                    break;
                }
            }
        }
        if prefix.is_some() {
            break;
        }
    }
    if prefix.is_none() {
        for marker in ["index.xml", "index.xml.gz", "Index.zip"] {
            for (path, _) in &entries {
                if let Some(p) = path.strip_suffix(marker) {
                    if is_single_folder_prefix(p) && !p.is_empty() {
                        prefix = Some(p.to_string());
                        break;
                    }
                }
            }
            if prefix.is_some() {
                break;
            }
        }
    }
    if prefix.is_none() {
        for (path, _) in &entries {
            if ENCRYPTED_SUFFIXES
                .iter()
                .any(|s| ends_with_ignore_ascii_case(path, s))
            {
                if let Some(pos) = path.rfind('/') {
                    let p = &path[..=pos];
                    if is_single_folder_prefix(p) && !p.is_empty() {
                        prefix = Some(p.to_string());
                        break;
                    }
                }
            }
        }
    }

    let Some(prefix) = prefix else {
        return Ok(entries);
    };
    let mut seen = BTreeSet::new();
    let mut out = Vec::with_capacity(entries.len());
    for (name, data) in entries {
        let stripped = name.strip_prefix(prefix.as_str()).unwrap_or(&name);
        if stripped.is_empty() {
            continue;
        }
        if !seen.insert(stripped.to_string()) {
            return Err(ConsorsOfficeError::SecurityViolation(
                "Pages 문서에 중복된 경로가 있습니다.".to_string(),
            ));
        }
        out.push((stripped.to_string(), data));
    }
    Ok(out)
}

/// Checks whether a `Metadata/Properties.plist` payload structurally declares `isEncrypted` or
/// `documentEncrypted` as `true` (ignoring XML comments and avoiding substring/byte-scan false
/// positives on `bplist00` dictionaries).
fn plist_declares_encrypted(plist_bytes: &[u8]) -> bool {
    if plist_bytes.starts_with(b"bplist00") {
        return bplist00_declares_encrypted(plist_bytes);
    }
    #[derive(Clone, Copy)]
    enum Frame {
        Dict { expect_bool: bool },
        Key,
        Other,
    }
    let mut reader = quick_xml::Reader::from_reader(plist_bytes);
    let mut buf = Vec::new();
    let mut stack: Vec<Frame> = Vec::with_capacity(8);
    let mut key_buf = String::new();
    loop {
        buf.clear();
        match reader.read_event_into(&mut buf) {
            Ok(quick_xml::events::Event::Start(e)) => {
                if stack.len() >= 64 {
                    return false;
                }
                let local = e.local_name();
                let name: &str = local.as_ref();
                if name == "key" && matches!(stack.last(), Some(Frame::Dict { .. })) {
                    key_buf.clear();
                    stack.push(Frame::Key);
                } else {
                    if let Some(Frame::Dict { expect_bool }) = stack.last_mut() {
                        if *expect_bool && name == "true" {
                            return true;
                        }
                        *expect_bool = false;
                    }
                    if name == "dict" {
                        stack.push(Frame::Dict { expect_bool: false });
                    } else {
                        stack.push(Frame::Other);
                    }
                }
            }
            Ok(quick_xml::events::Event::Empty(e)) => {
                let local = e.local_name();
                let name: &str = local.as_ref();
                if let Some(Frame::Dict { expect_bool }) = stack.last_mut() {
                    if *expect_bool && name == "true" {
                        return true;
                    }
                    *expect_bool = false;
                }
            }
            Ok(quick_xml::events::Event::Text(e)) => {
                if matches!(stack.last(), Some(Frame::Key)) && key_buf.len() < 64 {
                    let s: &str = e.as_ref();
                    key_buf.push_str(s);
                }
            }
            Ok(quick_xml::events::Event::End(_)) => {
                if let Some(Frame::Key) = stack.pop() {
                    let trimmed = key_buf.trim();
                    if let Some(Frame::Dict { expect_bool }) = stack.last_mut() {
                        *expect_bool = trimmed == "isEncrypted" || trimmed == "documentEncrypted";
                    }
                }
            }
            Ok(quick_xml::events::Event::Eof) | Err(_) => break,
            Ok(_) => {}
        }
    }
    false
}

/// Structurally checks a `bplist00` root dictionary for `isEncrypted == true` or
/// `documentEncrypted == true` under strict object-count bounds.
fn bplist00_declares_encrypted(data: &[u8]) -> bool {
    if data.len() < 40 || !data.starts_with(b"bplist00") {
        return false;
    }
    let trailer = &data[data.len() - 32..];
    let offset_size = trailer[6] as usize;
    let obj_ref_size = trailer[7] as usize;
    if !(1..=8).contains(&offset_size) || !(1..=8).contains(&obj_ref_size) {
        return false;
    }
    let num_objects = u64::from_be_bytes([
        trailer[8],
        trailer[9],
        trailer[10],
        trailer[11],
        trailer[12],
        trailer[13],
        trailer[14],
        trailer[15],
    ]);
    let top_object = u64::from_be_bytes([
        trailer[16],
        trailer[17],
        trailer[18],
        trailer[19],
        trailer[20],
        trailer[21],
        trailer[22],
        trailer[23],
    ]);
    let offset_table_offset = u64::from_be_bytes([
        trailer[24],
        trailer[25],
        trailer[26],
        trailer[27],
        trailer[28],
        trailer[29],
        trailer[30],
        trailer[31],
    ]);
    if num_objects == 0 || num_objects > 65_536 || top_object >= num_objects {
        return false;
    }
    let Ok(table_off) = usize::try_from(offset_table_offset) else {
        return false;
    };
    let Ok(n_obj) = usize::try_from(num_objects) else {
        return false;
    };
    let Some(table_bytes) = n_obj.checked_mul(offset_size) else {
        return false;
    };
    let Some(table_end) = table_off.checked_add(table_bytes) else {
        return false;
    };
    if table_end > data.len() - 32 {
        return false;
    }
    let read_be = |slice: &[u8]| -> usize {
        let mut acc = 0usize;
        for &b in slice {
            acc = (acc << 8) | (b as usize);
        }
        acc
    };
    let obj_offset = |idx: usize| -> Option<usize> {
        if idx >= n_obj {
            return None;
        }
        let pos = table_off + idx * offset_size;
        let off = read_be(&data[pos..pos + offset_size]);
        (off < table_off).then_some(off)
    };
    let read_int_len = |pos: usize, lo: u8| -> Option<(usize, usize)> {
        if lo < 0x0F {
            return Some((lo as usize, pos + 1));
        }
        let marker = *data.get(pos + 1)?;
        if (marker & 0xF0) != 0x10 {
            return None;
        }
        let byte_count = 1usize << (marker & 0x0F);
        if byte_count > 8 || pos + 2 + byte_count > table_off {
            return None;
        }
        Some((
            read_be(&data[pos + 2..pos + 2 + byte_count]),
            pos + 2 + byte_count,
        ))
    };
    let read_ascii_key = |idx: usize| -> Option<&[u8]> {
        let off = obj_offset(idx)?;
        let marker = *data.get(off)?;
        let kind = marker & 0xF0;
        if kind != 0x50 {
            return None;
        }
        let (len, start) = read_int_len(off, marker & 0x0F)?;
        let end = start.checked_add(len)?;
        if end > table_off {
            return None;
        }
        Some(&data[start..end])
    };
    let Some(top_off) = obj_offset(top_object as usize) else {
        return false;
    };
    let Some(&top_marker) = data.get(top_off) else {
        return false;
    };
    if (top_marker & 0xF0) != 0xD0 {
        return false;
    }
    let Some((count, entries_start)) = read_int_len(top_off, top_marker & 0x0F) else {
        return false;
    };
    if count > 4_096 {
        return false;
    }
    let Some(half_bytes) = count.checked_mul(obj_ref_size) else {
        return false;
    };
    let Some(vals_start) = entries_start.checked_add(half_bytes) else {
        return false;
    };
    let Some(vals_end) = vals_start.checked_add(half_bytes) else {
        return false;
    };
    if vals_end > table_off {
        return false;
    }
    for i in 0..count {
        let k_pos = entries_start + i * obj_ref_size;
        let v_pos = vals_start + i * obj_ref_size;
        let k_idx = read_be(&data[k_pos..k_pos + obj_ref_size]);
        let v_idx = read_be(&data[v_pos..v_pos + obj_ref_size]);
        if let Some(key) = read_ascii_key(k_idx) {
            if key == b"isEncrypted" || key == b"documentEncrypted" {
                if let Some(v_off) = obj_offset(v_idx) {
                    if data.get(v_off) == Some(&0x09) {
                        return true;
                    }
                }
            }
        }
    }
    false
}

fn has_iwpv2_verifier(entries: &[(String, Vec<u8>)]) -> bool {
    entries
        .iter()
        .any(|(n, _)| n == ".iwpv2" || ends_with_ignore_ascii_case(n, "/.iwpv2"))
}

fn has_non_iwpv2_encryption_marker(entries: &[(String, Vec<u8>)]) -> bool {
    entries.iter().any(|(n, data)| {
        ends_with_ignore_ascii_case(n, ".iwph")
            || ends_with_ignore_ascii_case(n, ".iwpv2")
            || ((n == "Metadata/Properties.plist"
                || ends_with_ignore_ascii_case(n, "/Metadata/Properties.plist"))
                && plist_declares_encrypted(data))
    })
}

/// Checks whether any local header in a ZIP archive has the traditional encryption flag (bit 0) set.
fn zip_has_encrypted_flag(bytes: &[u8]) -> bool {
    let mut i = 0usize;
    while i + 30 <= bytes.len() {
        if &bytes[i..i + 4] == b"PK\x03\x04" {
            let flags = u16::from_le_bytes([bytes[i + 6], bytes[i + 7]]);
            if flags & 1 != 0 {
                return true;
            }
            let comp_len =
                u32::from_le_bytes([bytes[i + 18], bytes[i + 19], bytes[i + 20], bytes[i + 21]])
                    as usize;
            let name_len = u16::from_le_bytes([bytes[i + 26], bytes[i + 27]]) as usize;
            let extra_len = u16::from_le_bytes([bytes[i + 28], bytes[i + 29]]) as usize;
            let Some(next) = i
                .checked_add(30)
                .and_then(|v| v.checked_add(name_len))
                .and_then(|v| v.checked_add(extra_len))
                .and_then(|v| v.checked_add(comp_len))
            else {
                break;
            };
            if next <= i {
                break;
            }
            i = next;
        } else {
            break;
        }
    }
    false
}

/// Normalizes an `Index.zip` nested archive so bare `Document.iwa` or `Tables/*.iwa` entries
/// receive the canonical `Index/` prefix expected by `pgx2_container::PagesPackage`, while
/// enforcing combined entry/byte budgets and rejecting encrypted or abnormal nested paths.
fn unpack_normalized_entries(
    outer: Vec<(String, Vec<u8>)>,
    budget: &SecurityBudget,
) -> Result<PagesPackage, ConsorsOfficeError> {
    if let Some(idx) = outer.iter().position(|(n, _)| n == "Index.zip") {
        let index_zip_bytes = &outer[idx].1;
        if crate::encrypted_container::is_ole2_offcrypto_encrypted(index_zip_bytes)
            || zip_has_encrypted_flag(index_zip_bytes)
        {
            return Err(ConsorsOfficeError::EncryptedDocumentUnsupported(
                DocumentFormat::Pages,
            ));
        }
        let outer_count = outer.len();
        let outer_bytes: usize = outer.iter().map(|(_, d)| d.len()).sum();
        let remaining_entries = budget.max_zip_entries().saturating_sub(outer_count);
        let remaining_bytes = budget.max_total_bytes().saturating_sub(outer_bytes);
        if remaining_entries == 0 || remaining_bytes == 0 {
            return Err(ConsorsOfficeError::ResourceBudgetExceeded(
                "Pages Index.zip 합산 크기가 허용 상한을 초과했습니다.".to_string(),
            ));
        }
        let mut inner_budget = *budget;
        if let Ok(b) = inner_budget.try_with_max_zip_entries(remaining_entries) {
            inner_budget = b;
        }
        if let Ok(b) = inner_budget.try_with_max_total_bytes(remaining_bytes) {
            inner_budget = b;
        }
        let inner = read_zip_entries_with_budget(index_zip_bytes, &inner_budget)
            .map_err(map_container_error)?;
        if has_iwpv2_verifier(&inner) || has_non_iwpv2_encryption_marker(&inner) {
            return Err(ConsorsOfficeError::EncryptedDocumentUnsupported(
                DocumentFormat::Pages,
            ));
        }
        let combined_entries = outer_count.saturating_add(inner.len());
        if combined_entries > budget.max_zip_entries() {
            return Err(ConsorsOfficeError::ResourceBudgetExceeded(
                "Pages Index.zip 합산 엔트리 수가 허용 상한을 초과했습니다.".to_string(),
            ));
        }
        let inner_bytes: usize = inner.iter().map(|(_, d)| d.len()).sum();
        if outer_bytes.saturating_add(inner_bytes) > budget.max_total_bytes() {
            return Err(ConsorsOfficeError::ResourceBudgetExceeded(
                "Pages Index.zip 합산 크기가 허용 상한을 초과했습니다.".to_string(),
            ));
        }
        let mut flat = Vec::with_capacity(combined_entries);
        let mut seen = BTreeSet::new();
        for (name, data) in inner {
            if name.starts_with("Index/Index/")
                || name.starts_with("Data/")
                || name.starts_with("Metadata/")
                || !name.ends_with(".iwa")
            {
                return Err(ConsorsOfficeError::SecurityViolation(
                    "Pages Index.zip 내부에 허용되지 않는 경로가 있습니다.".to_string(),
                ));
            }
            let norm = if name.starts_with("Index/") {
                name
            } else {
                format!("Index/{name}")
            };
            if !seen.insert(norm.clone()) {
                return Err(ConsorsOfficeError::SecurityViolation(
                    "Pages Index.zip 내부에 중복된 경로가 있습니다.".to_string(),
                ));
            }
            flat.push((norm, data));
        }
        for (i, (name, data)) in outer.into_iter().enumerate() {
            if i == idx {
                continue;
            }
            if !seen.insert(name.clone()) {
                return Err(ConsorsOfficeError::SecurityViolation(
                    "Pages 문서에 중복된 경로가 있습니다.".to_string(),
                ));
            }
            flat.push((name, data));
        }
        return PagesPackage::from_outer_entries_with_budget(flat, budget)
            .map_err(map_container_error);
    }
    PagesPackage::from_outer_entries_with_budget(outer, budget).map_err(map_container_error)
}

/// Structural snapshot of a `.pages` package decoded via `pgx2` (for diagnostics & tests).
#[derive(Debug, Clone)]
pub struct InspectedPagesPackage {
    pub iwa_files: usize,
    pub objects: Vec<ArchiveObject>,
    pub data_files: BTreeMap<String, Vec<u8>>,
}

impl InspectedPagesPackage {
    /// Returns the first object matching `id`.
    pub fn object(&self, id: u64) -> Option<&ArchiveObject> {
        self.objects.iter().find(|o| o.id.0 == id)
    }
}

/// Loads and structurally inspects a `.pages` package under ConsorsOffice PD-262 limits.
pub fn inspect_pages_package(bytes: &[u8]) -> Result<InspectedPagesPackage, ConsorsOfficeError> {
    inspect_pages_package_with_budget(bytes, &consorsoffice_pgx2_budget())
}

/// Loads and structurally inspects a `.pages` package enforcing a [`crate::ZipSecurityPolicy`].
pub fn inspect_pages_package_with_policy(
    bytes: &[u8],
    policy: &crate::ZipSecurityPolicy,
) -> Result<InspectedPagesPackage, ConsorsOfficeError> {
    let mut b = consorsoffice_pgx2_budget();
    if let Ok(next) = b.try_with_max_zip_entries(policy.max_entries.min(MAX_PAGES_ZIP_ENTRIES)) {
        b = next;
    }
    let max_entry = usize::try_from(policy.max_single_entry_uncompressed_bytes)
        .unwrap_or(MAX_PAGES_ENTRY_BYTES)
        .min(MAX_PAGES_ENTRY_BYTES);
    if let Ok(next) = b.try_with_max_entry_bytes(max_entry.max(1)) {
        b = next;
    }
    let max_total = usize::try_from(policy.max_total_uncompressed_bytes)
        .unwrap_or(MAX_PAGES_TOTAL_BYTES)
        .min(MAX_PAGES_TOTAL_BYTES);
    if let Ok(next) = b.try_with_max_total_bytes(max_total.max(1)) {
        b = next;
    }
    inspect_pages_package_with_budget(bytes, &b)
}

/// Decodes every IWA component in `pkg` by moving slots out (zero double-clone) while enforcing
/// the cumulative PD-262 decompression byte budget (`budget.max_total_bytes()`), per-entry byte
/// cap (`budget.max_entry_bytes()`), and object graph node cap (`budget.max_object_graph_nodes()`).
pub(crate) fn decode_all_iwa_objects_bounded(
    pkg: &mut PagesPackage,
    budget: &SecurityBudget,
) -> Result<Vec<ArchiveObject>, ConsorsOfficeError> {
    let max_entry = budget.max_entry_bytes();
    let max_nodes = budget.max_object_graph_nodes();
    let mut remaining_bytes = budget.max_total_bytes();
    let mut objects = Vec::new();
    let components = std::mem::take(&mut pkg.iwa_components);
    for (_path, slot) in components {
        let decoded_objs = match slot {
            ComponentSlot::Clean(raw) => {
                let limit = remaining_bytes.min(max_entry);
                if limit == 0 {
                    return Err(ConsorsOfficeError::ResourceBudgetExceeded(
                        "Pages IWA 누적 압축 해제 한도 초과".to_string(),
                    ));
                }
                let decompressed = decompress_iwa_snappy(&raw, limit)?;
                remaining_bytes =
                    remaining_bytes
                        .checked_sub(decompressed.len())
                        .ok_or_else(|| {
                            ConsorsOfficeError::ResourceBudgetExceeded(
                                "Pages IWA 누적 압축 해제 한도 초과".to_string(),
                            )
                        })?;
                decode_uncompressed_iwa(&decompressed)?
            }
            ComponentSlot::Decoded {
                original_bytes,
                objects: objs,
                ..
            } => {
                remaining_bytes = remaining_bytes.saturating_sub(original_bytes.len());
                objs
            }
            _ => {
                return Err(ConsorsOfficeError::CorruptedContainer(
                    "지원하지 않는 Pages IWA 구성 요소 상태입니다.".to_string(),
                ));
            }
        };
        if objects.len().saturating_add(decoded_objs.len()) > max_nodes {
            return Err(ConsorsOfficeError::ResourceBudgetExceeded(
                "Pages 개체 수 한도 초과".to_string(),
            ));
        }
        objects.extend(decoded_objs);
    }
    Ok(objects)
}

fn inspect_pages_package_with_budget(
    bytes: &[u8],
    budget: &SecurityBudget,
) -> Result<InspectedPagesPackage, ConsorsOfficeError> {
    let (mut pkg, _) = open_pages_package_with_budget(bytes, None, budget)?;
    let iwa_files = pkg.iwa_components.len();
    let objects = decode_all_iwa_objects_bounded(&mut pkg, budget)?;
    let mut data_files = BTreeMap::new();
    for (k, v) in pkg.raw_assets {
        if k.starts_with("Data/") {
            data_files.insert(k, v);
        }
    }
    Ok(InspectedPagesPackage {
        iwa_files,
        objects,
        data_files,
    })
}

/// Decodes every IWA object across all `Index/**/*.iwa` components in `bytes` via `pgx2` under
/// ConsorsOffice PD-262 limits (useful for structural verification and diagnostics).
pub fn inspect_iwa_objects(bytes: &[u8]) -> Result<Vec<ArchiveObject>, ConsorsOfficeError> {
    inspect_iwa_objects_with_budget(bytes, &consorsoffice_pgx2_budget())
}

/// Like [`inspect_iwa_objects`], enforcing a caller-supplied [`SecurityBudget`].
pub fn inspect_iwa_objects_with_budget(
    bytes: &[u8],
    budget: &SecurityBudget,
) -> Result<Vec<ArchiveObject>, ConsorsOfficeError> {
    Ok(inspect_pages_package_with_budget(bytes, budget)?.objects)
}

/// Decompresses a single raw Snappy block via `pgx2-snappy` under `max_bytes`.
pub fn decompress_snappy_block(
    block: &[u8],
    max_bytes: usize,
) -> Result<Vec<u8>, ConsorsOfficeError> {
    pgx2_snappy::decompress_raw(block, max_bytes).map_err(|err| match err {
        pgx2_snappy::SnappyError::DecompressedLimitExceeded { .. } => {
            ConsorsOfficeError::ResourceBudgetExceeded(
                "Pages Snappy 블록 압축 해제 한도 초과".to_string(),
            )
        }
        _ => ConsorsOfficeError::CorruptedContainer(
            "Pages Snappy 블록이 손상되었습니다.".to_string(),
        ),
    })
}

/// Decompresses a single Snappy-framed `.iwa` byte stream via `pgx2-snappy` under `max_bytes`.
pub fn decompress_iwa_snappy(
    iwa_bytes: &[u8],
    max_bytes: usize,
) -> Result<Vec<u8>, ConsorsOfficeError> {
    pgx2_snappy::decompress_iwa_chunks(iwa_bytes, max_bytes).map_err(|err| match err {
        pgx2_snappy::SnappyError::DecompressedLimitExceeded { .. } => {
            ConsorsOfficeError::ResourceBudgetExceeded("Pages IWA 압축 해제 한도 초과".to_string())
        }
        _ => {
            ConsorsOfficeError::CorruptedContainer("Pages IWA 스트림이 손상되었습니다.".to_string())
        }
    })
}

/// Decodes an already-decompressed IWA archive stream into [`ArchiveObject`] records via `pgx2-wire`.
pub fn decode_uncompressed_iwa(stream: &[u8]) -> Result<Vec<ArchiveObject>, ConsorsOfficeError> {
    pgx2_wire::decode_uncompressed_archive_stream(stream).map_err(map_wire_error)
}

/// Decodes a single Snappy-framed `.iwa` byte stream into [`ArchiveObject`] records via `pgx2-wire`.
pub fn inspect_iwa_stream(iwa_bytes: &[u8]) -> Result<Vec<ArchiveObject>, ConsorsOfficeError> {
    let budget = consorsoffice_pgx2_budget();
    pgx2_wire::decode_iwa_objects_with_limit(iwa_bytes, budget.max_entry_bytes())
        .map_err(map_wire_error)
}

/// Returns `true` when `bytes` is a `.pages` ZIP archive protected by encryption (`.iwpv2`, `.iwph`,
/// or `Properties.plist` encryption flag).
pub fn is_encrypted_pages(bytes: &[u8]) -> bool {
    if bytes.len() < 4 || &bytes[..4] != b"PK\x03\x04" {
        return false;
    }
    let budget = consorsoffice_pgx2_budget();
    let Ok(raw) = read_zip_entries_with_budget(bytes, &budget) else {
        return false;
    };
    let Ok(entries) = strip_single_wrapper_dir(raw) else {
        return false;
    };
    has_iwpv2_verifier(&entries) || has_non_iwpv2_encryption_marker(&entries)
}

/// Returns `true` when `bytes` is a legacy Pages `'09` (`index.xml` / `index.xml.gz`) ZIP archive.
pub fn is_legacy09_pages(bytes: &[u8]) -> bool {
    if bytes.len() < 4 || &bytes[..4] != b"PK\x03\x04" {
        return false;
    }
    let budget = consorsoffice_pgx2_budget();
    let Ok(raw) = read_zip_entries_with_budget(bytes, &budget) else {
        return false;
    };
    let Ok(entries) = strip_single_wrapper_dir(raw) else {
        return false;
    };
    let has_iwa = entries
        .iter()
        .any(|(n, _)| n == "Index/Document.iwa" || n == "Index.zip");
    !has_iwa
        && entries
            .iter()
            .any(|(n, _)| n == "index.xml" || n == "index.xml.gz")
}

/// Opens a `.pages` ZIP archive via `pgx2` with PD-262 limits, decrypting `.iwpv2` when `password`
/// is provided and automatically migrating legacy Pages `'09` packages to modern IWA.
///
/// Returns `(package, was_encrypted)`.
pub(crate) fn open_pages_package(
    bytes: &[u8],
    password: Option<&str>,
) -> Result<(PagesPackage, bool), ConsorsOfficeError> {
    open_pages_package_with_budget(bytes, password, &consorsoffice_pgx2_budget())
}

pub(crate) fn open_pages_package_with_budget(
    bytes: &[u8],
    password: Option<&str>,
    budget: &SecurityBudget,
) -> Result<(PagesPackage, bool), ConsorsOfficeError> {
    if crate::encrypted_container::is_ole2_offcrypto_encrypted(bytes) {
        return Err(ConsorsOfficeError::EncryptedDocumentUnsupported(
            DocumentFormat::Pages,
        ));
    }
    let raw_outer = read_zip_entries_with_budget(bytes, budget).map_err(map_container_error)?;
    let outer = strip_single_wrapper_dir(raw_outer)?;

    if has_iwpv2_verifier(&outer) {
        let Some(pw) = password else {
            return Err(ConsorsOfficeError::EncryptedDocumentUnsupported(
                DocumentFormat::Pages,
            ));
        };
        let (decrypted_entries, _stats) =
            decrypt_zip_entries_all(&outer, pw, budget).map_err(map_crypto_error)?;
        if decrypted_entries
            .iter()
            .any(|(name, _)| ends_with_ignore_ascii_case(name, ".iwph"))
        {
            return Err(ConsorsOfficeError::EncryptedDocumentUnsupported(
                DocumentFormat::Pages,
            ));
        }
        let cleaned: Vec<(String, Vec<u8>)> = decrypted_entries
            .into_iter()
            .filter(|(name, _)| name != ".iwpv2" && !ends_with_ignore_ascii_case(name, "/.iwpv2"))
            .collect();
        let pkg = unpack_normalized_entries(cleaned, budget)?;
        return Ok((pkg, true));
    }

    if has_non_iwpv2_encryption_marker(&outer) {
        return Err(ConsorsOfficeError::EncryptedDocumentUnsupported(
            DocumentFormat::Pages,
        ));
    }

    let has_iwa = outer
        .iter()
        .any(|(n, _)| n == "Index/Document.iwa" || n == "Index.zip");
    let has_legacy_xml = outer
        .iter()
        .any(|(n, _)| n == "index.xml" || n == "index.xml.gz");
    if !has_iwa && has_legacy_xml {
        let normalized_zip =
            pgx2_container::write_stored_zip(&outer).map_err(map_container_error)?;
        let doc09 = open_pages09_zip_bytes(&normalized_zip, budget).map_err(map_legacy09_error)?;
        let migrated = migrate_pages09_to_iwa(&doc09).map_err(map_legacy09_error)?;
        return Ok((migrated.package, false));
    }

    let pkg = unpack_normalized_entries(outer, budget)?;
    Ok((pkg, false))
}
