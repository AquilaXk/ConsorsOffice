//! Engine-layer upload compression gate (PD-541).
//!
//! Runs before format decoders touch untrusted bytes so oversized uploads, ZIP decompression
//! bombs (per-entry or aggregate expansion ratio), nested archive bombs, and malformed OLE2
//! header amplification structures are rejected fail-closed without allocating uncompressed
//! payloads.

use std::io::Cursor;

use crate::zip_guard::{open_guarded, OpenLimits};
use crate::zip_path_tracker::ZipPathTracker;
use crate::{ConsorsOfficeError, ZipEntryDescriptor, ZipSecurityGuard, ZipSecurityPolicy};

const MIB: u64 = 1024 * 1024;
/// Maximum raw input accepted at the open/upload boundary. Equal to the page's `MAX_FILE_BYTES`,
/// the app IPC's `MAX_SOURCE_BYTES`, and the desktop shell's `WindowKind::max_open_bytes`
/// (`scripts/test-file-size-limits.mjs` keeps them equal).
pub const MAX_OPEN_INPUT_BYTES: usize = 64 * 1024 * 1024;
const ZIP_MAGIC: [u8; 4] = [0x50, 0x4B, 0x03, 0x04];
const ZIP_EMPTY_MAGIC: [u8; 4] = [0x50, 0x4B, 0x05, 0x06];
const OLE2_MAGIC: [u8; 8] = [0xD0, 0xCF, 0x11, 0xE0, 0xA1, 0xB1, 0x1A, 0xE1];
const OLE2_HEADER_BYTES: usize = 512;
const MAX_DIRECTORY_BYTES: u64 = 32 * MIB;

/// Extensions of nested compressed containers that are rejected when an archive carries too many
/// embedded archives (zip-in-zip amplification guard).
const NESTED_ARCHIVE_EXTS: [&str; 6] = [".zip", ".docx", ".xlsx", ".pptx", ".hwpx", ".odt"];

/// Fail-closed policy for pre-decode upload/open compression inspection.
#[derive(Debug, Clone, PartialEq)]
pub struct IngestGatePolicy {
    /// Maximum raw input byte length accepted at this boundary.
    pub max_input_bytes: usize,
    /// Maximum entries in a ZIP-based office container.
    pub max_entries: usize,
    /// Maximum single uncompressed entry size in bytes.
    pub max_single_entry_bytes: u64,
    /// Maximum aggregate uncompressed bytes across the entire archive.
    pub max_total_uncompressed_bytes: u64,
    /// Maximum per-entry uncompressed/compressed ratio once an entry reaches `min_entry_ratio_bytes`.
    pub max_entry_ratio: f64,
    /// Minimum uncompressed entry bytes before the per-entry compression ratio rule triggers.
    /// Small metadata XML parts can legitimately compress past 100:1 without posing memory risk.
    pub min_entry_ratio_bytes: u64,
    /// Maximum aggregate `total_uncompressed / total_compressed` ratio once total uncompressed
    /// bytes reach `min_archive_ratio_bytes`.
    pub max_archive_ratio: f64,
    /// Minimum total uncompressed bytes before the aggregate ratio rule triggers.
    pub min_archive_ratio_bytes: u64,
    /// Maximum number of nested archive-like entries permitted inside one ZIP container.
    pub max_nested_archives: usize,
}

impl Default for IngestGatePolicy {
    fn default() -> Self {
        Self::for_open()
    }
}

impl IngestGatePolicy {
    /// Standard engine-layer policy for opening documents (`decode_rich`).
    pub fn for_open() -> Self {
        let zip = ZipSecurityPolicy::default();
        Self {
            max_input_bytes: MAX_OPEN_INPUT_BYTES,
            max_entries: zip.max_entries,
            max_single_entry_bytes: zip.max_single_entry_uncompressed_bytes,
            max_total_uncompressed_bytes: zip.max_total_uncompressed_bytes,
            max_entry_ratio: zip.max_compression_ratio,
            min_entry_ratio_bytes: 64 * 1024,
            max_archive_ratio: zip.max_compression_ratio,
            min_archive_ratio_bytes: MIB,
            max_nested_archives: 8,
        }
    }

    /// Strict upload/IPC boundary policy with a caller-specified raw byte ceiling.
    pub fn for_upload(max_input_bytes: usize) -> Self {
        Self {
            max_input_bytes,
            ..Self::for_open()
        }
    }
}

/// Summary metrics observed by the compression gate for diagnostics and security audits.
#[derive(Debug, Clone, PartialEq)]
pub struct IngestGateReport {
    pub input_bytes: usize,
    pub container_kind: &'static str,
    pub entry_count: usize,
    pub total_compressed_bytes: u64,
    pub total_uncompressed_bytes: u64,
    pub max_observed_ratio: f64,
    pub aggregate_ratio: f64,
}

fn is_nested_archive_path(path: &str) -> bool {
    let lower = path.to_ascii_lowercase();
    NESTED_ARCHIVE_EXTS.iter().any(|ext| lower.ends_with(ext))
}

fn infer_zip_format_from_entry(path: &str) -> Option<crate::DocumentFormat> {
    if path.starts_with("word/") {
        Some(crate::DocumentFormat::Docx)
    } else if path.starts_with("xl/") {
        Some(crate::DocumentFormat::Xlsx)
    } else if path.starts_with("ppt/") {
        Some(crate::DocumentFormat::Pptx)
    } else if path.starts_with("Contents/") || path == "Contents/header.xml" {
        Some(crate::DocumentFormat::Hwpx)
    } else if path == "Index.zip"
        || path.starts_with("Index/")
        || path == "Metadata/Properties.plist"
    {
        Some(crate::DocumentFormat::Pages)
    } else {
        None
    }
}

/// Inspects raw input bytes against compression, size, entry-count, path-safety, and container
/// header amplification limits before any full document decoder runs.
pub fn check_upload_compression_gate(
    bytes: &[u8],
    policy: &IngestGatePolicy,
) -> Result<IngestGateReport, ConsorsOfficeError> {
    if bytes.is_empty() {
        return Err(ConsorsOfficeError::CorruptedContainer(
            "빈 입력은 열거나 업로드할 수 없습니다.".to_string(),
        ));
    }
    if bytes.len() > policy.max_input_bytes {
        return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
            "입력 크기({} bytes)가 허용 한도({})를 초과했습니다.",
            bytes.len(),
            crate::zip_policy::byte_limit_label(policy.max_input_bytes as u64)
        )));
    }
    if bytes.len() >= 4 && (bytes[..4] == ZIP_MAGIC || bytes[..4] == ZIP_EMPTY_MAGIC) {
        return check_zip_compression_gate(bytes, policy);
    }
    if bytes.len() >= 8 && bytes[..8] == OLE2_MAGIC {
        return check_ole2_header_gate(bytes);
    }
    Ok(IngestGateReport {
        input_bytes: bytes.len(),
        container_kind: "flat",
        entry_count: 1,
        total_compressed_bytes: bytes.len() as u64,
        total_uncompressed_bytes: bytes.len() as u64,
        max_observed_ratio: 1.0,
        aggregate_ratio: 1.0,
    })
}

fn check_zip_compression_gate(
    bytes: &[u8],
    policy: &IngestGatePolicy,
) -> Result<IngestGateReport, ConsorsOfficeError> {
    let limits = OpenLimits {
        max_entries: policy.max_entries,
        max_directory_bytes: MAX_DIRECTORY_BYTES,
    };
    let mut guarded = open_guarded(Cursor::new(bytes), limits)?;
    let entry_count = guarded.archive.len();
    if entry_count != guarded.total_entries {
        return Err(ConsorsOfficeError::SecurityViolation(
            "중복되거나 파일/디렉터리가 충돌하는 ZIP 엔트리 경로가 감지되었습니다".to_string(),
        ));
    }
    if entry_count == 0 {
        return Err(ConsorsOfficeError::CorruptedContainer(
            "ZIP 아카이브에 엔트리가 없습니다.".to_string(),
        ));
    }
    if entry_count > policy.max_entries {
        return Err(ConsorsOfficeError::SecurityViolation(format!(
            "ZIP 엔트리 개수({entry_count})가 허용 상한({})을 초과했습니다.",
            policy.max_entries
        )));
    }

    let mut tracker = ZipPathTracker::with_capacity(entry_count);
    let mut total_compressed: u64 = 0;
    let mut total_uncompressed: u64 = 0;
    let mut max_observed_ratio: f64 = 1.0;
    let mut nested_archives: usize = 0;
    let mut has_encrypted_entry = false;
    let mut detected_zip_format: Option<crate::DocumentFormat> = None;

    for idx in 0..entry_count {
        let entry = guarded.archive.by_index_raw(idx).map_err(|err| {
            ConsorsOfficeError::CorruptedContainer(format!("PKZIP 엔트리 메타데이터 오류: {err}"))
        })?;
        if entry.compression() != zip::CompressionMethod::STORE
            && entry.compression() != zip::CompressionMethod::DEFLATE
        {
            eprintln!(
                "ingest gate unsupported zip compression: {:?}",
                entry.compression()
            );
            return Err(ConsorsOfficeError::CorruptedContainer(
                "지원하지 않는 ZIP 압축 방식입니다 (Store, Deflate 전용).".to_string(),
            ));
        }
        let name = std::str::from_utf8(entry.name_raw())
            .map_err(|_| {
                ConsorsOfficeError::InvalidUtf8(
                    "ZIP 엔트리 경로가 유효한 UTF-8이 아닙니다.".to_string(),
                )
            })?
            .to_string();
        ZipSecurityGuard::validate_entry_path(&name)?;

        if detected_zip_format.is_none() {
            detected_zip_format = infer_zip_format_from_entry(&name);
        }

        let compressed = entry.compressed_size();
        let uncompressed = entry.size();
        let desc =
            ZipEntryDescriptor::new(name.clone(), compressed, uncompressed, entry.encrypted());
        tracker.check(&desc)?;

        if desc.is_encrypted {
            has_encrypted_entry = true;
        }

        if is_nested_archive_path(&name) {
            nested_archives += 1;
            if nested_archives > policy.max_nested_archives {
                return Err(ConsorsOfficeError::SecurityViolation(format!(
                    "중첩 압축 아카이브 엔트리({nested_archives}개)가 허용 상한({})을 초과했습니다.",
                    policy.max_nested_archives
                )));
            }
        }

        if uncompressed > policy.max_single_entry_bytes {
            return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
                "ZIP 엔트리('{name}') 해제 크기({uncompressed} bytes)가 항목당 허용 한도({})를 초과했습니다.",
                crate::zip_policy::byte_limit_label(policy.max_single_entry_bytes)
            )));
        }
        if compressed == 0 && uncompressed > 0 {
            return Err(ConsorsOfficeError::DecompressionBombDetected {
                ratio: f64::INFINITY,
                max_ratio: policy.max_entry_ratio,
            });
        }
        if compressed > 0 && uncompressed > 0 {
            let ratio = (uncompressed as f64) / (compressed as f64);
            if ratio > max_observed_ratio {
                max_observed_ratio = ratio;
            }
            if uncompressed >= policy.min_entry_ratio_bytes && ratio > policy.max_entry_ratio {
                return Err(ConsorsOfficeError::DecompressionBombDetected {
                    ratio,
                    max_ratio: policy.max_entry_ratio,
                });
            }
        }

        total_compressed = total_compressed.saturating_add(compressed);
        total_uncompressed = total_uncompressed
            .checked_add(uncompressed)
            .ok_or_else(|| {
                ConsorsOfficeError::ResourceBudgetExceeded(format!(
                    "ZIP 컨테이너의 누적 해제 크기가 허용 한도({})를 초과했습니다.",
                    crate::zip_policy::byte_limit_label(policy.max_total_uncompressed_bytes)
                ))
            })?;
        if total_uncompressed > policy.max_total_uncompressed_bytes {
            return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
                "ZIP 컨테이너의 누적 해제 크기({total_uncompressed} bytes)가 허용 한도({})를 초과했습니다.",
                crate::zip_policy::byte_limit_label(policy.max_total_uncompressed_bytes)
            )));
        }
    }

    if has_encrypted_entry {
        return Err(ConsorsOfficeError::EncryptedDocumentUnsupported(
            detected_zip_format.unwrap_or(crate::DocumentFormat::Docx),
        ));
    }

    let aggregate_ratio = if total_compressed > 0 {
        (total_uncompressed as f64) / (total_compressed as f64)
    } else if total_uncompressed > 0 {
        f64::INFINITY
    } else {
        1.0
    };
    if total_uncompressed >= policy.min_archive_ratio_bytes
        && aggregate_ratio > policy.max_archive_ratio
    {
        return Err(ConsorsOfficeError::DecompressionBombDetected {
            ratio: aggregate_ratio,
            max_ratio: policy.max_archive_ratio,
        });
    }

    Ok(IngestGateReport {
        input_bytes: bytes.len(),
        container_kind: "zip",
        entry_count,
        total_compressed_bytes: total_compressed,
        total_uncompressed_bytes: total_uncompressed,
        max_observed_ratio,
        aggregate_ratio,
    })
}

fn check_ole2_header_gate(bytes: &[u8]) -> Result<IngestGateReport, ConsorsOfficeError> {
    if bytes.len() < OLE2_HEADER_BYTES {
        return Err(ConsorsOfficeError::CorruptedContainer(
            "OLE2 헤더가 512바이트보다 짧습니다.".to_string(),
        ));
    }
    let sector_shift = u16::from_le_bytes([bytes[30], bytes[31]]);
    if sector_shift != 9 && sector_shift != 12 {
        return Err(ConsorsOfficeError::CorruptedContainer(format!(
            "지원하지 않는 OLE2 섹터 크기 시프트입니다: {sector_shift}"
        )));
    }
    let sector_size = 1u64 << sector_shift;
    let total_sectors = (bytes.len() as u64).saturating_sub(OLE2_HEADER_BYTES as u64) / sector_size;
    let num_fat_sectors = u64::from(u32::from_le_bytes([
        bytes[44], bytes[45], bytes[46], bytes[47],
    ]));
    let num_minifat_sectors = u64::from(u32::from_le_bytes([
        bytes[64], bytes[65], bytes[66], bytes[67],
    ]));
    let num_difat_sectors = u64::from(u32::from_le_bytes([
        bytes[72], bytes[73], bytes[74], bytes[75],
    ]));
    // Allow small slack (+2) for padded headers, refuse impossible amplification declarations.
    let sector_budget = total_sectors.saturating_add(2);
    if num_fat_sectors > sector_budget
        || num_minifat_sectors > sector_budget
        || num_difat_sectors > sector_budget
    {
        return Err(ConsorsOfficeError::SecurityViolation(
            "OLE2 헤더의 섹터 선언이 파일 크기를 초과합니다.".to_string(),
        ));
    }
    Ok(IngestGateReport {
        input_bytes: bytes.len(),
        container_kind: "ole2",
        entry_count: 1,
        total_compressed_bytes: bytes.len() as u64,
        total_uncompressed_bytes: bytes.len() as u64,
        max_observed_ratio: 1.0,
        aggregate_ratio: 1.0,
    })
}

/// Decompresses a raw DEFLATE stream with both a hard byte cap and a compression ratio ceiling.
pub fn inflate_raw_gated(
    compressed: &[u8],
    max_output_bytes: usize,
    max_ratio: f64,
    min_ratio_check_bytes: usize,
) -> Result<Vec<u8>, ConsorsOfficeError> {
    let ratio_cap = if max_ratio.is_finite() && max_ratio > 0.0 {
        let by_ratio = ((compressed.len().max(1) as f64) * max_ratio).ceil();
        let bounded = if by_ratio >= usize::MAX as f64 {
            usize::MAX
        } else {
            by_ratio as usize
        };
        bounded.max(min_ratio_check_bytes).min(max_output_bytes)
    } else {
        max_output_bytes
    };
    let (out, _) = crate::deflate::inflate_raw_with_consumed(compressed, ratio_cap, 0)?;
    if out.len() >= min_ratio_check_bytes && max_ratio.is_finite() {
        let ratio = (out.len() as f64) / (compressed.len().max(1) as f64);
        if ratio > max_ratio {
            return Err(ConsorsOfficeError::DecompressionBombDetected { ratio, max_ratio });
        }
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ZipArchiveCodec;

    #[test]
    fn rejects_empty_and_oversized_inputs() {
        let policy = IngestGatePolicy::for_upload(1024);
        assert!(matches!(
            check_upload_compression_gate(&[], &policy),
            Err(ConsorsOfficeError::CorruptedContainer(_))
        ));
        let big = vec![b'a'; 1025];
        assert!(matches!(
            check_upload_compression_gate(&big, &policy),
            Err(ConsorsOfficeError::ResourceBudgetExceeded(_))
        ));
    }

    #[test]
    fn rejects_high_ratio_zip_bomb_before_inflating() {
        // Construct a real deflated 512 KiB zero entry (~500 bytes compressed -> ratio > 500:1).
        let packed = ZipArchiveCodec::pack_deflate(&[(
            "word/document.xml".to_string(),
            vec![0u8; 512 * 1024],
        )])
        .unwrap();
        assert!(
            packed.len() < 4096,
            "bomb payload must actually be deflated"
        );
        let err = check_upload_compression_gate(&packed, &IngestGatePolicy::for_open());
        assert!(
            matches!(
                err,
                Err(ConsorsOfficeError::DecompressionBombDetected { .. })
            ),
            "expected decompression bomb rejection, got {err:?}"
        );
    }

    #[test]
    fn rejects_nested_archive_bomb() {
        let entries: Vec<(String, Vec<u8>)> = (0..10)
            .map(|i| (format!("nested/part{i}.zip"), b"PK\x05\x06".to_vec()))
            .collect();
        let packed = ZipArchiveCodec::pack_compressed(&entries).unwrap();
        let err = check_upload_compression_gate(&packed, &IngestGatePolicy::for_open());
        assert!(
            matches!(err, Err(ConsorsOfficeError::SecurityViolation(_))),
            "expected nested archive rejection, got {err:?}"
        );
    }

    #[test]
    fn rejects_ole2_amplification_header() {
        let mut fake = vec![0u8; 512];
        fake[..8].copy_from_slice(&OLE2_MAGIC);
        fake[30..32].copy_from_slice(&9u16.to_le_bytes());
        // Declare 1,000,000 FAT sectors in a 512-byte file.
        fake[44..48].copy_from_slice(&1_000_000u32.to_le_bytes());
        assert!(matches!(
            check_upload_compression_gate(&fake, &IngestGatePolicy::for_open()),
            Err(ConsorsOfficeError::SecurityViolation(_))
        ));
    }

    #[test]
    fn accepts_normal_docx_zip_and_reports_metrics() {
        let packed = ZipArchiveCodec::pack_compressed(&[
            ("[Content_Types].xml".to_string(), b"<Types/>".to_vec()),
            (
                "word/document.xml".to_string(),
                b"<w:document><w:body><w:p><w:r><w:t>Hello</w:t></w:r></w:p></w:body></w:document>"
                    .to_vec(),
            ),
        ])
        .unwrap();
        let report = check_upload_compression_gate(&packed, &IngestGatePolicy::for_open()).unwrap();
        assert_eq!(report.container_kind, "zip");
        assert_eq!(report.entry_count, 2);
        assert!(report.total_uncompressed_bytes >= 80);
    }

    #[test]
    fn inflate_raw_gated_accepts_normal_and_rejects_high_ratio_bomb() {
        let normal = b"ConsorsOffice gated inflate stream verification payload.";
        let compressed = crate::deflate::deflate_raw(normal);
        let restored = inflate_raw_gated(&compressed, 64 * 1024, 100.0, 1024).unwrap();
        assert_eq!(restored, normal);

        let bomb_raw = vec![0u8; 256 * 1024];
        let bomb_compressed = crate::deflate::deflate_raw(&bomb_raw);
        let err = inflate_raw_gated(&bomb_compressed, 1024 * 1024, 100.0, 64 * 1024);
        assert!(
            err.is_err(),
            "high-ratio raw deflate bomb must be rejected fail-closed"
        );
    }
}
