//! Fail-Closed PD-262 preflight guards for HWP 5.0 OLE2 and HWPX KS X 6101 containers.
//!
//! Enforces ZIP / DEFLATE 100:1 decompression ratio bounds, per-entry and cumulative byte caps,
//! XML nesting depth (256) and DOCTYPE rejection (including post-decrypt HWPX XML parts when a
//! password is supplied), HWP 5.0 `FileHeader` encryption/DRM flags, and lightweight header/manifest
//! encryption detection before invoking `hwp2x`.

use crate::hwp_engine::rhwp_compat::ParseLimits;
use aes::cipher::{block_padding::Pkcs7, BlockModeDecrypt, KeyIvInit};
use base64::Engine as _;
use hmac::{KeyInit as _, Mac as _};
use miniz_oxide::inflate::core::{decompress, DecompressorOxide};
use miniz_oxide::inflate::TINFLStatus;
use sha1::Digest as _;
use subtle::ConstantTimeEq as _;

use crate::ole2_codec::read_u32_le;
use crate::{
    ConsorsOfficeError, DocumentFormat, FormatDetector, Ole2ContainerCodec, Ole2SecurityGuard,
    ZipArchiveCodec, ZipArchiveEntry, ZipSecurityPolicy,
};

use super::MAX_HWP_INPUT_BYTES;

/// PD-262 maximum uncompressed/compressed ratio accepted for HWPX ZIP and HWP 5.0 DEFLATE streams.
pub const MAX_HWP_COMPRESSION_RATIO: f64 = 100.0;
const MAX_HWP_DEFLATE_RATIO: u64 = 100;
const MAX_HWPX_PBKDF2_ITERATIONS: u32 = 1_000_000;
const DEFLATE_RING_SIZE: usize = 32 * 1024;

const HWP5_UNSUPPORTED_PROTECTED_FLAGS: u32 = Ole2SecurityGuard::HWP5_FLAG_DRM
    | Ole2SecurityGuard::HWP5_FLAG_CERT_ENCRYPTED
    | Ole2SecurityGuard::HWP5_FLAG_CERT_DRM;

fn is_xml_entry(path: &str) -> bool {
    let lower = path.to_ascii_lowercase();
    lower.ends_with(".xml") || lower.ends_with(".hpf")
}

fn is_manifest_path(path: &str) -> bool {
    path.trim_start_matches('/')
        .eq_ignore_ascii_case("META-INF/manifest.xml")
}

/// Validates XML well-formedness, rejects `<!DOCTYPE>`, and bounds element nesting depth.
pub(crate) fn check_xml_max_depth(xml: &[u8], max_depth: usize) -> Result<(), ConsorsOfficeError> {
    let mut reader = quick_xml::reader::Reader::from_reader(xml);
    let mut depth: usize = 0;
    let mut buf = Vec::new();
    loop {
        buf.clear();
        match reader.read_event_into(&mut buf) {
            Ok(quick_xml::events::Event::Start(_)) => {
                depth = depth.saturating_add(1);
                if depth > max_depth {
                    return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
                        "HWPX XML 중첩 깊이({depth})가 보안 상한({max_depth})을 초과했습니다."
                    )));
                }
            }
            Ok(quick_xml::events::Event::Empty(_)) => {
                let next_depth = depth.saturating_add(1);
                if next_depth > max_depth {
                    return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
                        "HWPX XML 중첩 깊이({next_depth})가 보안 상한({max_depth})을 초과했습니다."
                    )));
                }
            }
            Ok(quick_xml::events::Event::End(_)) => {
                depth = depth.saturating_sub(1);
            }
            Ok(quick_xml::events::Event::DocType(_)) => {
                return Err(ConsorsOfficeError::SecurityViolation(
                    "HWPX XML에 허용되지 않는 DOCTYPE 선언이 포함되어 있습니다.".to_string(),
                ));
            }
            Ok(quick_xml::events::Event::Eof) => {
                if depth != 0 {
                    return Err(ConsorsOfficeError::CorruptedContainer(
                        "HWPX XML 요소가 닫히지 않은 채 종료되었습니다.".to_string(),
                    ));
                }
                return Ok(());
            }
            Ok(_) => {}
            Err(err) => {
                return Err(ConsorsOfficeError::CorruptedContainer(format!(
                    "HWPX XML 구문이 손상되었습니다: {err}"
                )));
            }
        }
    }
}

/// Streaming raw-DEFLATE probe enforcing PD-262 100:1 ratio, per-stream, and cumulative budgets
/// inside a fixed 32 KiB dictionary ring buffer before `hwp2x` allocates or inflates.
pub(crate) fn probe_hwp5_deflate_stream(
    data: &[u8],
    max_entry_bytes: usize,
    cumulative_out: &mut usize,
    max_total_bytes: usize,
    allow_uncompressed_fallback: bool,
) -> Result<(), ConsorsOfficeError> {
    if data.is_empty() {
        return Ok(());
    }
    let probe_slice = |raw: &[u8], compressed_len: usize| -> Result<usize, ProbeOutcome> {
        let max_by_ratio = (compressed_len as u64).saturating_mul(MAX_HWP_DEFLATE_RATIO);
        let mut ring = vec![0u8; DEFLATE_RING_SIZE];
        let mut decompressor = Box::<DecompressorOxide>::default();
        let (mut in_pos, mut out_pos, mut stream_out) = (0usize, 0usize, 0usize);
        loop {
            let (status, used_in, used_out) =
                decompress(&mut decompressor, &raw[in_pos..], &mut ring, out_pos, 0);
            in_pos += used_in;
            out_pos = (out_pos + used_out) & (DEFLATE_RING_SIZE - 1);
            stream_out = stream_out.saturating_add(used_out);
            if stream_out > max_entry_bytes {
                return Err(ProbeOutcome::Budget(format!(
                    "HWP 5.0 압축 해제 스트림 크기({stream_out} 바이트)가 단일 스트림 상한({max_entry_bytes} 바이트)을 초과했습니다."
                )));
            }
            if cumulative_out.saturating_add(stream_out) > max_total_bytes {
                return Err(ProbeOutcome::Budget(format!(
                    "HWP 5.0 누적 압축 해제 크기가 보안 상한({max_total_bytes} 바이트)을 초과했습니다."
                )));
            }
            if (stream_out as u64) > max_by_ratio {
                return Err(ProbeOutcome::Budget(format!(
                    "HWP 5.0 DEFLATE 압축비({stream_out}/{compressed_len})가 보안 상한({MAX_HWP_DEFLATE_RATIO}:1)을 초과했습니다."
                )));
            }
            match status {
                TINFLStatus::Done => return Ok(stream_out),
                TINFLStatus::HasMoreOutput => continue,
                _ => return Err(ProbeOutcome::FormatError),
            }
        }
    };

    let res = match probe_slice(data, data.len()) {
        Ok(out) => Ok(out),
        Err(ProbeOutcome::Budget(msg)) => Err(ConsorsOfficeError::ResourceBudgetExceeded(msg)),
        Err(ProbeOutcome::FormatError) => {
            if is_valid_zlib_header(data) {
                match probe_slice(&data[2..], data.len()) {
                    Ok(out) => Ok(out),
                    Err(ProbeOutcome::Budget(msg)) => {
                        Err(ConsorsOfficeError::ResourceBudgetExceeded(msg))
                    }
                    Err(ProbeOutcome::FormatError) => {
                        if allow_uncompressed_fallback {
                            check_raw_fallback(
                                data.len(),
                                max_entry_bytes,
                                *cumulative_out,
                                max_total_bytes,
                            )
                        } else {
                            Err(ConsorsOfficeError::CorruptedContainer(
                                "HWP 5.0 압축 스트림(DEFLATE)이 손상되었습니다.".to_string(),
                            ))
                        }
                    }
                }
            } else if allow_uncompressed_fallback {
                check_raw_fallback(
                    data.len(),
                    max_entry_bytes,
                    *cumulative_out,
                    max_total_bytes,
                )
            } else {
                Err(ConsorsOfficeError::CorruptedContainer(
                    "HWP 5.0 압축 스트림(DEFLATE)이 손상되었습니다.".to_string(),
                ))
            }
        }
    }?;
    *cumulative_out = cumulative_out.saturating_add(res);
    Ok(())
}

enum ProbeOutcome {
    Budget(String),
    FormatError,
}

#[inline]
fn is_valid_zlib_header(input: &[u8]) -> bool {
    input.len() >= 2
        && (input[0] & 0x0F) == 8
        && (input[0] & 0x80) == 0
        && (input[1] & 0x20) == 0
        && (u16::from(input[0]) * 256 + u16::from(input[1])) % 31 == 0
}

fn check_raw_fallback(
    len: usize,
    max_entry_bytes: usize,
    cumulative_out: usize,
    max_total_bytes: usize,
) -> Result<usize, ConsorsOfficeError> {
    if len > max_entry_bytes || cumulative_out.saturating_add(len) > max_total_bytes {
        return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
            "HWP 5.0 스트림 크기({len} 바이트)가 보안 상한을 초과했습니다."
        )));
    }
    Ok(len)
}

fn is_hwp5_section_stream(name: &str) -> bool {
    name.len() > "BodyText/Section".len()
        && name[.."BodyText/Section".len()].eq_ignore_ascii_case("BodyText/Section")
}

fn is_hwp5_bindata_stream(name: &str) -> bool {
    name.len() > "BinData/".len() && name[.."BinData/".len()].eq_ignore_ascii_case("BinData/")
}

/// Fail-Closed PD-262 preflight for HWP 5.0 OLE2 containers before invoking `hwp2x`.
/// Returns `Ok(true)` when the container carries password/distribution protection.
pub(crate) fn preflight_hwp5_limits(
    bytes: &[u8],
    password: Option<&str>,
    limits: &ParseLimits,
) -> Result<bool, ConsorsOfficeError> {
    if !bytes.starts_with(&FormatDetector::OLE2_MAGIC) {
        return Ok(false);
    }
    let streams = Ole2ContainerCodec::unpack(bytes)?;
    if streams.len() > limits.max_entries {
        return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
            "HWP 5.0 스트림 개수({})가 보안 상한({})을 초과했습니다.",
            streams.len(),
            limits.max_entries
        )));
    }
    let file_header = streams
        .iter()
        .find(|s| s.name.eq_ignore_ascii_case("FileHeader"))
        .ok_or_else(|| {
            ConsorsOfficeError::CorruptedContainer(
                "HWP 5.0 필수 스트림 'FileHeader'가 누락되었습니다.".to_string(),
            )
        })?;
    if file_header.data.len() < Ole2SecurityGuard::HWP5_FILE_HEADER_LEN
        || !file_header
            .data
            .starts_with(Ole2SecurityGuard::HWP5_SIGNATURE)
    {
        return Err(ConsorsOfficeError::CorruptedContainer(
            "HWP 5.0 FileHeader 시그니처 또는 길이가 유효하지 않습니다.".to_string(),
        ));
    }
    let flags = read_u32_le(&file_header.data, 36)?;
    if (flags & HWP5_UNSUPPORTED_PROTECTED_FLAGS) != 0 {
        return Err(ConsorsOfficeError::EncryptedDocumentUnsupported(
            DocumentFormat::Hwp,
        ));
    }
    let is_encrypted = (flags & Ole2SecurityGuard::HWP5_FLAG_ENCRYPTED) != 0;
    let is_distribution = (flags & Ole2SecurityGuard::HWP5_FLAG_DISTRIBUTION) != 0;
    // PD-1117: a distribution (view-only) document carries no password. Its `/ViewText`
    // sections are encrypted with the public distribution seed, which `hwp2x` decrypts and
    // then inflates under the parse limits; password-encrypted documents still require one.
    if is_encrypted && password.is_none() {
        return Err(ConsorsOfficeError::EncryptedDocumentUnsupported(
            DocumentFormat::Hwp,
        ));
    }
    let is_compressed = (flags & Ole2SecurityGuard::HWP5_FLAG_COMPRESSED) != 0;
    if is_compressed && !is_encrypted && !is_distribution {
        let mut cumulative_out = 0usize;
        for stream in &streams {
            if stream.name.eq_ignore_ascii_case("DocInfo") || is_hwp5_section_stream(&stream.name) {
                probe_hwp5_deflate_stream(
                    &stream.data,
                    limits.max_entry_bytes,
                    &mut cumulative_out,
                    limits.max_total_uncompressed_bytes,
                    false,
                )?;
            } else if is_hwp5_bindata_stream(&stream.name) {
                probe_hwp5_deflate_stream(
                    &stream.data,
                    limits.max_entry_bytes,
                    &mut cumulative_out,
                    limits.max_total_uncompressed_bytes,
                    true,
                )?;
            }
        }
    }
    Ok(is_encrypted)
}

/// Fail-Closed PD-262 preflight for HWPX ZIP containers before invoking `hwp2x`.
/// Returns `Ok(true)` when `META-INF/manifest.xml` marks the package as encrypted.
pub(crate) fn preflight_hwpx_limits(
    bytes: &[u8],
    password: Option<&str>,
    limits: &ParseLimits,
) -> Result<bool, ConsorsOfficeError> {
    if !bytes.starts_with(&FormatDetector::ZIP_MAGIC) {
        return Ok(false);
    }
    let policy = ZipSecurityPolicy {
        max_entries: limits.max_entries,
        max_single_entry_uncompressed_bytes: limits.max_entry_bytes as u64,
        max_total_uncompressed_bytes: limits.max_total_uncompressed_bytes as u64,
        max_compression_ratio: MAX_HWP_COMPRESSION_RATIO,
        binary_budget: None,
    };
    let entries = ZipArchiveCodec::unpack_selected(bytes, &policy, is_xml_entry)?;
    let encrypted = match crate::encrypted_container::check_zip_manifest_encryption(
        &entries,
        Some(DocumentFormat::Hwpx),
    ) {
        Ok(()) => false,
        Err(ConsorsOfficeError::EncryptedDocumentUnsupported(_)) => true,
        Err(err) => return Err(err),
    };
    if encrypted && password.is_none() {
        return Err(ConsorsOfficeError::EncryptedDocumentUnsupported(
            DocumentFormat::Hwpx,
        ));
    }
    for entry in &entries {
        if encrypted
            && !is_manifest_path(&entry.path)
            && !entry.path.eq_ignore_ascii_case("META-INF/container.xml")
            && !entry.path.eq_ignore_ascii_case("version.xml")
        {
            continue;
        }
        check_xml_max_depth(&entry.data, limits.max_xml_depth)?;
    }
    if encrypted {
        if let Some(pw) = password {
            preflight_decrypted_hwpx_xml_parts(&entries, pw, limits)?;
        }
    }
    Ok(encrypted)
}

/// Lightweight header/manifest-only encryption probe (never invokes `crate::hwp_engine::rhwp_compat::parse_bytes_with_limits`).
pub(crate) fn is_hwp_encrypted_preflight(bytes: &[u8]) -> bool {
    if bytes.is_empty() || bytes.len() > MAX_HWP_INPUT_BYTES {
        return false;
    }
    if bytes.starts_with(&FormatDetector::ZIP_MAGIC) {
        let policy = ZipSecurityPolicy {
            max_entries: super::MAX_HWP_ENTRIES,
            max_single_entry_uncompressed_bytes: super::MAX_HWP_ENTRY_BYTES as u64,
            max_total_uncompressed_bytes: super::MAX_HWP_TOTAL_UNCOMPRESSED_BYTES as u64,
            max_compression_ratio: MAX_HWP_COMPRESSION_RATIO,
            binary_budget: None,
        };
        let Ok(entries) = ZipArchiveCodec::unpack_selected(bytes, &policy, is_manifest_path) else {
            return false;
        };
        return matches!(
            crate::encrypted_container::check_zip_manifest_encryption(
                &entries,
                Some(DocumentFormat::Hwpx),
            ),
            Err(ConsorsOfficeError::EncryptedDocumentUnsupported(_))
        );
    }
    if bytes.starts_with(&FormatDetector::OLE2_MAGIC) {
        let Ok(streams) = Ole2ContainerCodec::unpack(bytes) else {
            return false;
        };
        let Some(header) = streams
            .iter()
            .find(|s| s.name.eq_ignore_ascii_case("FileHeader"))
        else {
            return false;
        };
        if header.data.len() < Ole2SecurityGuard::HWP5_FILE_HEADER_LEN
            || !header.data.starts_with(Ole2SecurityGuard::HWP5_SIGNATURE)
        {
            return false;
        }
        let Ok(flags) = read_u32_le(&header.data, 36) else {
            return false;
        };
        // A distribution document opens without a password (PD-1117), so it is not asked for one.
        const ALL_PROTECTED: u32 =
            Ole2SecurityGuard::HWP5_FLAG_ENCRYPTED | HWP5_UNSUPPORTED_PROTECTED_FLAGS;
        return (flags & ALL_PROTECTED) != 0;
    }
    false
}

#[derive(Clone, Copy)]
enum HwpxCipher {
    Aes128Cbc,
    Aes256Cbc,
}

#[derive(Clone, Copy)]
enum HwpxHash {
    None,
    Sha1,
    Sha256,
}

#[derive(Clone, Copy)]
enum HwpxChecksumType {
    Sha256First1k,
    Sha1First1k,
    Sha256,
    Sha1,
}

struct ManifestEncryptionEntry {
    full_path: String,
    cipher: HwpxCipher,
    iv: Vec<u8>,
    salt: Vec<u8>,
    iterations: u32,
    kdf_hash: HwpxHash,
    start_key_hash: HwpxHash,
    checksum_type: Option<HwpxChecksumType>,
    checksum: Option<Vec<u8>>,
}

fn decode_b64(raw: &str) -> Option<Vec<u8>> {
    let compact: String = raw.chars().filter(|c| !c.is_whitespace()).collect();
    base64::engine::general_purpose::STANDARD
        .decode(compact)
        .ok()
}

fn parse_checksum_type(raw: &str) -> Option<HwpxChecksumType> {
    let lower = raw.to_ascii_lowercase();
    if lower.contains("sha256-1k") || lower.contains("sha-256-1k") {
        Some(HwpxChecksumType::Sha256First1k)
    } else if lower.contains("sha1-1k") || lower.contains("sha-1-1k") {
        Some(HwpxChecksumType::Sha1First1k)
    } else if lower.contains("sha256") || lower.contains("sha-256") {
        Some(HwpxChecksumType::Sha256)
    } else if lower.contains("sha1") || lower.contains("sha-1") {
        Some(HwpxChecksumType::Sha1)
    } else {
        None
    }
}

fn compute_entry_checksum(data: &[u8], kind: HwpxChecksumType) -> Vec<u8> {
    match kind {
        HwpxChecksumType::Sha256First1k => {
            sha2::Sha256::digest(&data[..data.len().min(1024)]).to_vec()
        }
        HwpxChecksumType::Sha1First1k => sha1::Sha1::digest(&data[..data.len().min(1024)]).to_vec(),
        HwpxChecksumType::Sha256 => sha2::Sha256::digest(data).to_vec(),
        HwpxChecksumType::Sha1 => sha1::Sha1::digest(data).to_vec(),
    }
}

fn entry_checksum_matches(data: &[u8], info: &ManifestEncryptionEntry) -> bool {
    match (info.checksum.as_deref(), info.checksum_type) {
        (Some(expected), Some(kind)) => {
            let actual = compute_entry_checksum(data, kind);
            bool::from(actual.as_slice().ct_eq(expected))
        }
        _ => true,
    }
}

fn starts_with_structured_text(bytes: &[u8]) -> bool {
    let trimmed = bytes.strip_prefix(b"\xEF\xBB\xBF").unwrap_or(bytes);
    trimmed
        .iter()
        .find(|&&b| !b.is_ascii_whitespace())
        .is_some_and(|&b| matches!(b, b'<' | b'{' | b'['))
}

fn attr_value(e: &quick_xml::events::BytesStart<'_>, local_name: &str) -> Option<String> {
    for attr in e.attributes().flatten() {
        if attr.key.local_name().as_ref() == local_name {
            if let Ok(val) = attr.normalized_value(quick_xml::XmlVersion::Implicit1_0) {
                return Some(val.into_owned());
            }
        }
    }
    None
}

fn parse_manifest_encryption_entries(
    manifest_xml: &[u8],
) -> Result<Vec<ManifestEncryptionEntry>, ConsorsOfficeError> {
    let mut reader = quick_xml::reader::Reader::from_reader(manifest_xml);
    let mut buf = Vec::new();
    let mut result = Vec::new();
    let mut cur_path: Option<String> = None;
    let mut cur_entry: Option<ManifestEncryptionEntry> = None;

    loop {
        buf.clear();
        match reader.read_event_into(&mut buf) {
            Ok(quick_xml::events::Event::Start(e)) | Ok(quick_xml::events::Event::Empty(e)) => {
                match e.local_name().as_ref() {
                    "file-entry" => {
                        cur_path = attr_value(&e, "full-path");
                    }
                    "encryption-data" => {
                        if let Some(path) = cur_path.clone() {
                            let checksum_type = attr_value(&e, "checksum-type")
                                .as_deref()
                                .and_then(parse_checksum_type);
                            let checksum =
                                attr_value(&e, "checksum").as_deref().and_then(decode_b64);
                            cur_entry = Some(ManifestEncryptionEntry {
                                full_path: path,
                                cipher: HwpxCipher::Aes128Cbc,
                                iv: Vec::new(),
                                salt: Vec::new(),
                                iterations: 1024,
                                kdf_hash: HwpxHash::Sha1,
                                start_key_hash: HwpxHash::Sha1,
                                checksum_type,
                                checksum,
                            });
                        }
                    }
                    "algorithm" => {
                        if let Some(entry) = cur_entry.as_mut() {
                            if let Some(alg) = attr_value(&e, "algorithm-name") {
                                let lower = alg.to_ascii_lowercase();
                                if lower.contains("aes256") || lower.contains("aes-256") {
                                    entry.cipher = HwpxCipher::Aes256Cbc;
                                }
                            }
                            if let Some(iv) = attr_value(&e, "initialisation-vector")
                                .or_else(|| attr_value(&e, "initialization-vector"))
                                .as_deref()
                                .and_then(decode_b64)
                            {
                                entry.iv = iv;
                            }
                        }
                    }
                    "key-derivation" => {
                        if let Some(entry) = cur_entry.as_mut() {
                            if let Some(kdf) = attr_value(&e, "key-derivation-name") {
                                let lower = kdf.to_ascii_lowercase();
                                if lower.contains("sha256") || lower.contains("sha-256") {
                                    entry.kdf_hash = HwpxHash::Sha256;
                                }
                            }
                            if let Some(prf) = attr_value(&e, "prf") {
                                let lower = prf.to_ascii_lowercase();
                                if lower.contains("sha256") || lower.contains("sha-256") {
                                    entry.kdf_hash = HwpxHash::Sha256;
                                } else if lower.contains("sha1") || lower.contains("sha-1") {
                                    entry.kdf_hash = HwpxHash::Sha1;
                                }
                            }
                            if let Some(it) = attr_value(&e, "iteration-count") {
                                if let Ok(count) = it.trim().parse::<u32>() {
                                    if count > MAX_HWPX_PBKDF2_ITERATIONS {
                                        return Err(ConsorsOfficeError::ResourceBudgetExceeded(
                                            format!(
                                                "HWPX PBKDF2 반복 횟수({count})가 보안 상한({MAX_HWPX_PBKDF2_ITERATIONS})을 초과했습니다."
                                            ),
                                        ));
                                    }
                                    entry.iterations = count.max(1);
                                }
                            }
                            if let Some(ks) = attr_value(&e, "key-size") {
                                if ks.trim() == "32" {
                                    entry.cipher = HwpxCipher::Aes256Cbc;
                                }
                            }
                            if let Some(salt) =
                                attr_value(&e, "salt").as_deref().and_then(decode_b64)
                            {
                                entry.salt = salt;
                            }
                        }
                    }
                    "start-key-generation" => {
                        if let Some(entry) = cur_entry.as_mut() {
                            if let Some(sk) = attr_value(&e, "start-key-generation-name") {
                                let lower = sk.to_ascii_lowercase();
                                if lower.contains("sha256") || lower.contains("sha-256") {
                                    entry.start_key_hash = HwpxHash::Sha256;
                                } else if lower.contains("sha1") || lower.contains("sha-1") {
                                    entry.start_key_hash = HwpxHash::Sha1;
                                } else if lower == "none" || lower == "raw" {
                                    entry.start_key_hash = HwpxHash::None;
                                }
                            }
                        }
                    }
                    _ => {}
                }
            }
            Ok(quick_xml::events::Event::End(e)) => {
                let local = e.local_name();
                if local.as_ref() == "encryption-data" {
                    if let Some(entry) = cur_entry.take() {
                        result.push(entry);
                    }
                } else if local.as_ref() == "file-entry" {
                    cur_path = None;
                }
            }
            Ok(quick_xml::events::Event::Eof) => break,
            Ok(_) => {}
            Err(err) => {
                return Err(ConsorsOfficeError::CorruptedContainer(format!(
                    "HWPX manifest.xml 구문이 손상되었습니다: {err}"
                )));
            }
        }
    }
    Ok(result)
}

pub(crate) fn pbkdf2_hmac_sha1(
    password: &[u8],
    salt: &[u8],
    iterations: u32,
    key_len: usize,
) -> Vec<u8> {
    type HmacSha1 = hmac::Hmac<sha1::Sha1>;
    let mut out = Vec::with_capacity(key_len);
    let mut block_idx = 1u32;
    while out.len() < key_len {
        let mut mac = HmacSha1::new_from_slice(password).expect("HMAC accepts any key length");
        mac.update(salt);
        mac.update(&block_idx.to_be_bytes());
        let mut u = mac.finalize().into_bytes();
        let mut acc = u;
        for _ in 1..iterations {
            let mut m = HmacSha1::new_from_slice(password).expect("HMAC accepts any key length");
            m.update(&u);
            u = m.finalize().into_bytes();
            for (a, b) in acc.iter_mut().zip(u.iter()) {
                *a ^= *b;
            }
        }
        let take = (key_len - out.len()).min(acc.len());
        out.extend_from_slice(&acc[..take]);
        block_idx += 1;
    }
    out
}

pub(crate) fn pbkdf2_hmac_sha256(
    password: &[u8],
    salt: &[u8],
    iterations: u32,
    key_len: usize,
) -> Vec<u8> {
    type HmacSha256 = hmac::Hmac<sha2::Sha256>;
    let mut out = Vec::with_capacity(key_len);
    let mut block_idx = 1u32;
    while out.len() < key_len {
        let mut mac = HmacSha256::new_from_slice(password).expect("HMAC accepts any key length");
        mac.update(salt);
        mac.update(&block_idx.to_be_bytes());
        let mut u = mac.finalize().into_bytes();
        let mut acc = u;
        for _ in 1..iterations {
            let mut m = HmacSha256::new_from_slice(password).expect("HMAC accepts any key length");
            m.update(&u);
            u = m.finalize().into_bytes();
            for (a, b) in acc.iter_mut().zip(u.iter()) {
                *a ^= *b;
            }
        }
        let take = (key_len - out.len()).min(acc.len());
        out.extend_from_slice(&acc[..take]);
        block_idx += 1;
    }
    out
}

fn decrypt_aes_cbc(
    ciphertext: &[u8],
    key: &[u8],
    iv: &[u8; 16],
    cipher: HwpxCipher,
    unpad: bool,
) -> Option<Vec<u8>> {
    if ciphertext.is_empty() || !ciphertext.len().is_multiple_of(16) {
        return None;
    }
    let mut buf = ciphertext.to_vec();
    match (cipher, unpad) {
        (HwpxCipher::Aes128Cbc, true) => {
            let dec = cbc::Decryptor::<aes::Aes128>::new_from_slices(key, iv).ok()?;
            let plain = dec.decrypt_padded::<Pkcs7>(&mut buf).ok()?;
            Some(plain.to_vec())
        }
        (HwpxCipher::Aes256Cbc, true) => {
            let dec = cbc::Decryptor::<aes::Aes256>::new_from_slices(key, iv).ok()?;
            let plain = dec.decrypt_padded::<Pkcs7>(&mut buf).ok()?;
            Some(plain.to_vec())
        }
        (HwpxCipher::Aes128Cbc, false) => {
            let mut dec = cbc::Decryptor::<aes::Aes128>::new_from_slices(key, iv).ok()?;
            for chunk in buf.as_chunks_mut::<16>().0 {
                let block: &mut aes::cipher::Array<u8, _> = chunk.as_mut_slice().try_into().ok()?;
                dec.decrypt_block_inout(block.into());
            }
            Some(buf)
        }
        (HwpxCipher::Aes256Cbc, false) => {
            let mut dec = cbc::Decryptor::<aes::Aes256>::new_from_slices(key, iv).ok()?;
            for chunk in buf.as_chunks_mut::<16>().0 {
                let block: &mut aes::cipher::Array<u8, _> = chunk.as_mut_slice().try_into().ok()?;
                dec.decrypt_block_inout(block.into());
            }
            Some(buf)
        }
    }
}

fn decrypt_and_verify_xml_entry(
    ciphertext: &[u8],
    key: &[u8],
    iv: &[u8; 16],
    info: &ManifestEncryptionEntry,
    cap: usize,
) -> Option<Result<Vec<u8>, ConsorsOfficeError>> {
    if let Some(dec) = decrypt_aes_cbc(ciphertext, key, iv, info.cipher, true) {
        let pre_match = entry_checksum_matches(&dec, info);
        match crate::deflate::inflate_raw(&dec, cap) {
            Ok(inf) if pre_match || entry_checksum_matches(&inf, info) => return Some(Ok(inf)),
            Ok(_) => {}
            Err(e @ ConsorsOfficeError::ResourceBudgetExceeded(_)) => return Some(Err(e)),
            Err(_) if pre_match && starts_with_structured_text(&dec) => return Some(Ok(dec)),
            Err(_) => {}
        }
    }
    let dec = decrypt_aes_cbc(ciphertext, key, iv, info.cipher, false)?;
    let pre_match = entry_checksum_matches(&dec, info);
    match crate::deflate::inflate_raw(&dec, cap) {
        Ok(inf) if pre_match || entry_checksum_matches(&inf, info) => Some(Ok(inf)),
        Ok(_) => None,
        Err(e @ ConsorsOfficeError::ResourceBudgetExceeded(_)) => Some(Err(e)),
        Err(_) => None,
    }
}

/// Decrypts one ODF-encrypted HWPX entry (for example `Contents/eo-note-meta.json`) using the
/// manifest parameters and password. Returns `Ok(None)` when the manifest does not encrypt the
/// requested path; a listed entry that fails verification returns an error (fail-closed).
pub(crate) fn decrypt_hwpx_manifest_entry(
    manifest_xml: &[u8],
    ciphertext: &[u8],
    target_path: &str,
    password: &str,
    cap: usize,
) -> Result<Option<Vec<u8>>, ConsorsOfficeError> {
    let entries = parse_manifest_encryption_entries(manifest_xml)?;
    let target = target_path.trim_start_matches('/');
    let Some(info) = entries.iter().find(|entry| {
        entry
            .full_path
            .trim_start_matches('/')
            .eq_ignore_ascii_case(target)
    }) else {
        return Ok(None);
    };
    if info.iv.len() != 16 || info.iterations == 0 {
        return Err(ConsorsOfficeError::CorruptedContainer(
            "HWPX 암호화 항목 파라미터가 올바르지 않습니다.".to_string(),
        ));
    }
    let iv: [u8; 16] = info.iv.as_slice().try_into().unwrap_or([0; 16]);
    let start_key: Vec<u8> = match info.start_key_hash {
        HwpxHash::None => password.as_bytes().to_vec(),
        HwpxHash::Sha1 => sha1::Sha1::digest(password.as_bytes()).to_vec(),
        HwpxHash::Sha256 => sha2::Sha256::digest(password.as_bytes()).to_vec(),
    };
    let key_len = match info.cipher {
        HwpxCipher::Aes128Cbc => 16,
        HwpxCipher::Aes256Cbc => 32,
    };
    let key = match info.kdf_hash {
        HwpxHash::Sha256 => pbkdf2_hmac_sha256(&start_key, &info.salt, info.iterations, key_len),
        HwpxHash::Sha1 | HwpxHash::None => {
            pbkdf2_hmac_sha1(&start_key, &info.salt, info.iterations, key_len)
        }
    };
    match decrypt_and_verify_xml_entry(ciphertext, &key, &iv, info, cap) {
        Some(Ok(plain)) => Ok(Some(plain)),
        Some(Err(err)) => Err(err),
        None => Err(ConsorsOfficeError::CorruptedContainer(
            "HWPX 암호화 각주 메타데이터 검증에 실패했습니다.".to_string(),
        )),
    }
}

/// Validates XML nesting depth and DOCTYPE on decrypted HWPX XML parts when a password is supplied.
fn preflight_decrypted_hwpx_xml_parts(
    entries: &[ZipArchiveEntry],
    password: &str,
    limits: &ParseLimits,
) -> Result<(), ConsorsOfficeError> {
    let Some(manifest) = entries.iter().find(|e| is_manifest_path(&e.path)) else {
        return Ok(());
    };
    let enc_entries = parse_manifest_encryption_entries(&manifest.data)?;
    let mut cumulative_plain = 0usize;

    for info in &enc_entries {
        if !is_xml_entry(&info.full_path) || info.iv.len() != 16 || info.iterations == 0 {
            continue;
        }
        let target = info.full_path.trim_start_matches('/');
        let Some(zip_entry) = entries
            .iter()
            .find(|e| e.path.trim_start_matches('/').eq_ignore_ascii_case(target))
        else {
            continue;
        };
        let iv: [u8; 16] = info.iv.as_slice().try_into().unwrap_or([0; 16]);
        let start_key: Vec<u8> = match info.start_key_hash {
            HwpxHash::None => password.as_bytes().to_vec(),
            HwpxHash::Sha1 => sha1::Sha1::digest(password.as_bytes()).to_vec(),
            HwpxHash::Sha256 => sha2::Sha256::digest(password.as_bytes()).to_vec(),
        };
        let key_len = match info.cipher {
            HwpxCipher::Aes128Cbc => 16,
            HwpxCipher::Aes256Cbc => 32,
        };
        let key = match info.kdf_hash {
            HwpxHash::Sha256 => {
                pbkdf2_hmac_sha256(&start_key, &info.salt, info.iterations, key_len)
            }
            HwpxHash::Sha1 | HwpxHash::None => {
                pbkdf2_hmac_sha1(&start_key, &info.salt, info.iterations, key_len)
            }
        };

        let remaining = limits
            .max_total_uncompressed_bytes
            .saturating_sub(cumulative_plain);
        let cap = limits.max_entry_bytes.min(remaining);
        if let Some(plain_res) = decrypt_and_verify_xml_entry(&zip_entry.data, &key, &iv, info, cap)
        {
            let plain = plain_res?;
            cumulative_plain = cumulative_plain.saturating_add(plain.len());
            if cumulative_plain > limits.max_total_uncompressed_bytes {
                return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
                    "복호화된 HWPX 누적 XML 크기가 보안 상한({})을 초과했습니다.",
                    limits.max_total_uncompressed_bytes
                )));
            }
            check_xml_max_depth(&plain, limits.max_xml_depth)?;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::hwp_engine::rhwp_compat::{Document, EncryptOptions};
    use crate::hwp_engine::{
        parse_hwp_bytes_with_limits, pd262_parse_limits, serialize_hwpx_encrypted_bytes,
        verify_hwp_bytes,
    };
    use aes::cipher::{block_padding::NoPadding, BlockModeEncrypt};

    fn encrypt_aes256_pkcs7(plain: &[u8], key: &[u8], iv: &[u8; 16]) -> Vec<u8> {
        let mut buf = vec![0u8; plain.len() + 16];
        buf[..plain.len()].copy_from_slice(plain);
        let enc =
            cbc::Encryptor::<aes::Aes256>::new_from_slices(key, iv).expect("AES-256-CBC encryptor");
        enc.encrypt_padded::<Pkcs7>(&mut buf, plain.len())
            .expect("PKCS#7 encrypt")
            .to_vec()
    }

    fn encrypt_aes256_raw(plain_padded: &[u8], key: &[u8], iv: &[u8; 16]) -> Vec<u8> {
        let mut buf = plain_padded.to_vec();
        let len = buf.len();
        let enc =
            cbc::Encryptor::<aes::Aes256>::new_from_slices(key, iv).expect("AES-256-CBC encryptor");
        enc.encrypt_padded::<NoPadding>(&mut buf, len)
            .expect("raw block encrypt")
            .to_vec()
    }

    fn derive_sha256_key(password: &str, salt: &[u8], iterations: u32) -> Vec<u8> {
        let start_key = sha2::Sha256::digest(password.as_bytes());
        pbkdf2_hmac_sha256(&start_key, salt, iterations, 32)
    }

    struct TestManifestParams<'a> {
        salt: &'a [u8],
        iv: &'a [u8; 16],
        iterations: u32,
        checksum: &'a [u8],
        checksum_type: &'a str,
        algorithm_name: &'a str,
        key_size: &'a str,
        iv_attr_name: &'a str,
    }

    fn pack_custom_encrypted_hwpx(ciphertext: Vec<u8>, params: &TestManifestParams<'_>) -> Vec<u8> {
        let b64 = base64::engine::general_purpose::STANDARD;
        let manifest = format!(
            concat!(
                r#"<?xml version="1.0" encoding="UTF-8"?>"#,
                r#"<manifest:manifest xmlns:manifest="urn:oasis:names:tc:opendocument:xmlns:manifest:1.0">"#,
                r#"<manifest:file-entry manifest:full-path="Contents/section0.xml" manifest:media-type="application/xml">"#,
                r#"<manifest:encryption-data manifest:checksum-type="{ctype}" manifest:checksum="{csum}">"#,
                r#"<manifest:algorithm manifest:algorithm-name="{alg}" manifest:{iv_attr}="{iv}"/>"#,
                r#"<manifest:key-derivation manifest:key-derivation-name="PBKDF2" manifest:prf="urn:oasis:names:tc:opendocument:xmlns:manifest:1.0#sha256" manifest:iteration-count="{iters}" manifest:salt="{salt}" manifest:key-size="{ks}"/>"#,
                r#"<manifest:start-key-generation manifest:start-key-generation-name="http://www.w3.org/2000/09/xmldsig#sha256" manifest:key-size="{ks}"/>"#,
                r#"</manifest:encryption-data>"#,
                r#"</manifest:file-entry>"#,
                r#"</manifest:manifest>"#
            ),
            ctype = params.checksum_type,
            csum = b64.encode(params.checksum),
            alg = params.algorithm_name,
            iv_attr = params.iv_attr_name,
            iv = b64.encode(params.iv),
            iters = params.iterations,
            salt = b64.encode(params.salt),
            ks = params.key_size,
        );
        ZipArchiveCodec::pack(&[
            ("mimetype".to_string(), b"application/hwp+zip".to_vec()),
            ("META-INF/manifest.xml".to_string(), manifest.into_bytes()),
            ("Contents/section0.xml".to_string(), ciphertext),
        ])
        .expect("pack encrypted HWPX")
    }

    fn pack_encrypted_hwpx_with_manifest(
        ciphertext: Vec<u8>,
        salt: &[u8],
        iv: &[u8; 16],
        iterations: u32,
        checksum: &[u8],
        iv_attr_name: &str,
    ) -> Vec<u8> {
        pack_custom_encrypted_hwpx(
            ciphertext,
            &TestManifestParams {
                salt,
                iv,
                iterations,
                checksum,
                checksum_type: "urn:oasis:names:tc:opendocument:xmlns:manifest:1.0#sha256-1k",
                algorithm_name: "http://www.w3.org/2001/04/xmlenc#aes256-cbc",
                key_size: "32",
                iv_attr_name,
            },
        )
    }

    #[test]
    fn encrypted_hwpx_sha256_prf_rejects_doctype_in_preflight() {
        let salt = [0x12u8; 16];
        let iv = [0x34u8; 16];
        let iterations = 64;
        let key = derive_sha256_key("correct-pw", &salt, iterations);
        let xml = br#"<?xml version="1.0"?><!DOCTYPE evil [<!ENTITY x "a">]><hs:sec/>"#;
        let deflated = crate::deflate::deflate_raw(xml);
        let csum = sha2::Sha256::digest(&deflated[..deflated.len().min(1024)]);
        let ct = encrypt_aes256_pkcs7(&deflated, &key, &iv);

        for iv_attr in ["initialisation-vector", "initialization-vector"] {
            let hwpx = pack_encrypted_hwpx_with_manifest(
                ct.clone(),
                &salt,
                &iv,
                iterations,
                &csum,
                iv_attr,
            );
            let err = preflight_hwpx_limits(&hwpx, Some("correct-pw"), &pd262_parse_limits())
                .expect_err("encrypted HWPX with SHA-256 prf DOCTYPE must fail preflight");
            assert!(
                matches!(err, ConsorsOfficeError::SecurityViolation(_)),
                "{iv_attr}: expected SecurityViolation, got {err:?}"
            );
        }

        // Post-inflate checksum + 0x00 block-boundary padding (zero-padded raw-DEFLATE HWPX
        // format) must also reject DOCTYPE.
        let mut zero_padded = deflated.clone();
        while !zero_padded.len().is_multiple_of(16) {
            zero_padded.push(0);
        }
        let ct_zero = encrypt_aes256_raw(&zero_padded, &key, &iv);
        let post_csum = sha2::Sha256::digest(&xml[..xml.len().min(1024)]);
        let hwpx_zero = pack_encrypted_hwpx_with_manifest(
            ct_zero,
            &salt,
            &iv,
            iterations,
            &post_csum,
            "initialisation-vector",
        );
        let err = preflight_hwpx_limits(&hwpx_zero, Some("correct-pw"), &pd262_parse_limits())
            .expect_err("0x00-padded post-inflate checksum DOCTYPE must fail preflight");
        assert!(
            matches!(err, ConsorsOfficeError::SecurityViolation(_)),
            "expected SecurityViolation for zero-padded HWPX, got {err:?}"
        );
    }

    #[test]
    fn encrypted_hwpx_sha256_prf_rejects_excessive_xml_depth_in_preflight() {
        let salt = [0x56u8; 16];
        let iv = [0x78u8; 16];
        let iterations = 64;
        let key = derive_sha256_key("correct-pw", &salt, iterations);

        let mut deep_xml = String::from(r#"<?xml version="1.0" encoding="UTF-8"?>"#);
        for _ in 0..300 {
            deep_xml.push_str("<a>");
        }
        deep_xml.push_str("payload");
        for _ in 0..300 {
            deep_xml.push_str("</a>");
        }
        let deflated = crate::deflate::deflate_raw(deep_xml.as_bytes());
        let csum = sha2::Sha256::digest(&deflated[..deflated.len().min(1024)]);
        let ct = encrypt_aes256_pkcs7(&deflated, &key, &iv);
        let hwpx = pack_encrypted_hwpx_with_manifest(
            ct,
            &salt,
            &iv,
            iterations,
            &csum,
            "initialisation-vector",
        );

        let err = preflight_hwpx_limits(&hwpx, Some("correct-pw"), &pd262_parse_limits())
            .expect_err("encrypted HWPX exceeding max_xml_depth must fail preflight");
        assert!(
            matches!(err, ConsorsOfficeError::ResourceBudgetExceeded(_)),
            "expected ResourceBudgetExceeded, got {err:?}"
        );
    }

    #[test]
    fn encrypted_hwpx_sha256_prf_wrong_password_with_inflatable_garbage_returns_wrong_password() {
        let salt = [0x9Au8; 16];
        let iv = [0xBCu8; 16];
        let iterations = 64;
        let wrong_key = derive_sha256_key("wrong-pw", &salt, iterations);

        // Craft a 16-byte block that decrypts under `wrong_key` (raw AES-CBC) to a valid
        // final stored raw-DEFLATE block inflating to non-XML bytes `<bad!?`, while the manifest
        // carries the real checksum of a valid XML document.
        let mut fake_deflate_block = [0u8; 16];
        fake_deflate_block[..11].copy_from_slice(&[
            0x01, 0x06, 0x00, 0xF9, 0xFF, b'<', b'b', b'a', b'd', b'!', b'?',
        ]);
        assert_eq!(
            crate::deflate::inflate_raw(&fake_deflate_block, 1024).expect("crafted block inflates"),
            b"<bad!?"
        );
        let crafted_ct = encrypt_aes256_raw(&fake_deflate_block, &wrong_key, &iv);
        let real_xml_csum = sha2::Sha256::digest(b"<hs:sec/>");
        let crafted_hwpx = pack_encrypted_hwpx_with_manifest(
            crafted_ct,
            &salt,
            &iv,
            iterations,
            &real_xml_csum,
            "initialisation-vector",
        );

        let limits = pd262_parse_limits();
        preflight_hwpx_limits(&crafted_hwpx, Some("wrong-pw"), &limits)
            .expect("wrong-password checksum mismatch must skip XML depth check instead of failing with CorruptedContainer");
        let err = parse_hwp_bytes_with_limits(&crafted_hwpx, Some("wrong-pw"), &limits)
            .expect_err("wrong password must fail parse_hwp_bytes_with_limits");
        assert!(
            matches!(err, ConsorsOfficeError::WrongPassword),
            "expected WrongPassword for crafted wrong-password HWPX, got {err:?}"
        );

        // Sweep deterministic seeds against real `hwp2x` SHA-256 prf encryption.
        let mut doc = Document::new_blank();
        doc.sections[0].paragraphs[0]
            .runs
            .push(crate::hwp_engine::rhwp_compat::model::Run::text(
                0,
                "암호화 왕복 안정성 검증",
            ));
        for seed_byte in 0u8..32u8 {
            let hwpx = serialize_hwpx_encrypted_bytes(
                &doc,
                "correct-pw",
                &EncryptOptions::deterministic_test([seed_byte; 32]),
            )
            .expect("encrypt HWPX");
            preflight_hwpx_limits(&hwpx, Some("correct-pw"), &limits)
                .unwrap_or_else(|e| panic!("seed {seed_byte}: correct-pw preflight failed: {e:?}"));
            parse_hwp_bytes_with_limits(&hwpx, Some("correct-pw"), &limits)
                .unwrap_or_else(|e| panic!("seed {seed_byte}: correct-pw parse failed: {e:?}"));
            preflight_hwpx_limits(&hwpx, Some("wrong-pw"), &limits)
                .unwrap_or_else(|e| panic!("seed {seed_byte}: wrong-pw preflight failed: {e:?}"));
            let wrong_err = parse_hwp_bytes_with_limits(&hwpx, Some("wrong-pw"), &limits)
                .expect_err("wrong-pw must fail");
            assert!(
                matches!(wrong_err, ConsorsOfficeError::WrongPassword),
                "seed {seed_byte}: expected WrongPassword, got {wrong_err:?}"
            );
            let verify_err = verify_hwp_bytes(&hwpx, Some("wrong-pw"))
                .expect_err("verify_hwp_bytes must reject wrong password");
            assert!(
                matches!(verify_err, ConsorsOfficeError::WrongPassword),
                "seed {seed_byte}: expected WrongPassword from verify_hwp_bytes, got {verify_err:?}"
            );
        }
    }

    #[test]
    fn encrypted_hwpx_preflight_blocks_key_size_downgrade_zero_iterations_and_slash_checksum_alias()
    {
        let salt = [0xABu8; 16];
        let iv = [0xCDu8; 16];
        let limits = pd262_parse_limits();

        // 1. aes256-cbc + key-size="16" must NOT downgrade to AES-128 and bypass DOCTYPE check.
        let key_64 = derive_sha256_key("correct-pw", &salt, 64);
        let doctype_xml = br#"<?xml version="1.0"?><!DOCTYPE evil [<!ENTITY x "a">]><hs:sec/>"#;
        let deflated_doc = crate::deflate::deflate_raw(doctype_xml);
        let csum_doc = sha2::Sha256::digest(&deflated_doc[..deflated_doc.len().min(1024)]);
        let ct_doc = encrypt_aes256_pkcs7(&deflated_doc, &key_64, &iv);
        let hwpx_keysize16 = pack_custom_encrypted_hwpx(
            ct_doc,
            &TestManifestParams {
                salt: &salt,
                iv: &iv,
                iterations: 64,
                checksum: &csum_doc,
                checksum_type: "urn:oasis:names:tc:opendocument:xmlns:manifest:1.0#sha256-1k",
                algorithm_name: "http://www.w3.org/2001/04/xmlenc#aes256-cbc",
                key_size: "16",
                iv_attr_name: "initialisation-vector",
            },
        );
        let err = preflight_hwpx_limits(&hwpx_keysize16, Some("correct-pw"), &limits)
            .expect_err("aes256-cbc with key-size=16 must not bypass preflight DOCTYPE check");
        assert!(
            matches!(err, ConsorsOfficeError::SecurityViolation(_)),
            "expected SecurityViolation, got {err:?}"
        );

        // 2. iteration-count="0" normalizes to 1 (matching hwp2x) and must NOT bypass preflight.
        let key_1 = derive_sha256_key("correct-pw", &salt, 1);
        let ct_iter0 = encrypt_aes256_pkcs7(&deflated_doc, &key_1, &iv);
        let hwpx_iter0 = pack_custom_encrypted_hwpx(
            ct_iter0,
            &TestManifestParams {
                salt: &salt,
                iv: &iv,
                iterations: 0,
                checksum: &csum_doc,
                checksum_type: "urn:oasis:names:tc:opendocument:xmlns:manifest:1.0#sha256-1k",
                algorithm_name: "http://www.w3.org/2001/04/xmlenc#aes256-cbc",
                key_size: "32",
                iv_attr_name: "initialisation-vector",
            },
        );
        let err = preflight_hwpx_limits(&hwpx_iter0, Some("correct-pw"), &limits)
            .expect_err("iteration-count=0 must normalize to 1 and still reject DOCTYPE");
        assert!(
            matches!(err, ConsorsOfficeError::SecurityViolation(_)),
            "expected SecurityViolation for iteration-count=0, got {err:?}"
        );

        // 3. checksum-type="...#sha256/1k" matches hwp2x's full-data SHA-256 branch on >1024-byte
        //    deep XML so preflight never diverges from hwp2x to skip XML depth enforcement.
        let mut deep_xml = String::from(r#"<?xml version="1.0" encoding="UTF-8"?>"#);
        for i in 0..300 {
            deep_xml.push_str(&format!("<n{i}>"));
        }
        // Push incompressible-enough unique content so the deflated stream itself exceeds 1024 bytes.
        for i in 0..400 {
            deep_xml.push_str(&format!("seg-{i:04}-payload-"));
        }
        for i in (0..300).rev() {
            deep_xml.push_str(&format!("</n{i}>"));
        }
        let deflated_deep = crate::deflate::deflate_raw(deep_xml.as_bytes());
        assert!(
            deflated_deep.len() > 1024,
            "deflated deep XML must exceed 1024 bytes so sha256 != sha256-1k, got {}",
            deflated_deep.len()
        );
        let full_csum = sha2::Sha256::digest(&deflated_deep);
        let ct_deep = encrypt_aes256_pkcs7(&deflated_deep, &key_64, &iv);
        let hwpx_slash = pack_custom_encrypted_hwpx(
            ct_deep,
            &TestManifestParams {
                salt: &salt,
                iv: &iv,
                iterations: 64,
                checksum: &full_csum,
                checksum_type: "urn:oasis:names:tc:opendocument:xmlns:manifest:1.0#sha256/1k",
                algorithm_name: "http://www.w3.org/2001/04/xmlenc#aes256-cbc",
                key_size: "32",
                iv_attr_name: "initialisation-vector",
            },
        );
        let err = preflight_hwpx_limits(&hwpx_slash, Some("correct-pw"), &limits)
            .expect_err("sha256/1k with full SHA-256 checksum must still reject deep XML");
        assert!(
            matches!(err, ConsorsOfficeError::ResourceBudgetExceeded(_)),
            "expected ResourceBudgetExceeded for sha256/1k deep XML, got {err:?}"
        );
    }

    #[test]
    fn encrypted_hwpx_unsupported_cipher_and_corrupt_xml_are_not_misclassified_as_wrong_password() {
        let salt = [0xDEu8; 16];
        let iv = [0xEFu8; 16];
        let limits = pd262_parse_limits();
        let key = derive_sha256_key("correct-pw", &salt, 64);

        // 1. Unsupported cipher algorithm (e.g. Blowfish) must NOT be mapped to WrongPassword.
        let dummy_ct = vec![0u8; 16];
        let dummy_csum = sha2::Sha256::digest(&dummy_ct);
        let hwpx_blowfish = pack_custom_encrypted_hwpx(
            dummy_ct,
            &TestManifestParams {
                salt: &salt,
                iv: &iv,
                iterations: 64,
                checksum: &dummy_csum,
                checksum_type: "urn:oasis:names:tc:opendocument:xmlns:manifest:1.0#sha256-1k",
                algorithm_name: "http://www.w3.org/2001/04/xmlenc#blowfish",
                key_size: "16",
                iv_attr_name: "initialisation-vector",
            },
        );
        let err = parse_hwp_bytes_with_limits(&hwpx_blowfish, Some("any-pw"), &limits)
            .expect_err("unsupported cipher algorithm must fail");
        assert!(
            !matches!(err, ConsorsOfficeError::WrongPassword),
            "unsupported cipher must not be misclassified as WrongPassword, got {err:?}"
        );

        // 2. Malformed XML encrypted with the correct password must stay CorruptedContainer, not WrongPassword.
        let malformed_xml = b"<hs:sec><hp:p attr=unquoted><unclosed";
        let deflated = crate::deflate::deflate_raw(malformed_xml);
        let csum = sha2::Sha256::digest(&deflated[..deflated.len().min(1024)]);
        let ct = encrypt_aes256_pkcs7(&deflated, &key, &iv);
        let hwpx_corrupt =
            pack_encrypted_hwpx_with_manifest(ct, &salt, &iv, 64, &csum, "initialisation-vector");
        let err = parse_hwp_bytes_with_limits(&hwpx_corrupt, Some("correct-pw"), &limits)
            .expect_err("malformed XML with correct password must fail");
        assert!(
            matches!(err, ConsorsOfficeError::CorruptedContainer(_)),
            "malformed XML with correct password must remain CorruptedContainer, got {err:?}"
        );
    }
}
