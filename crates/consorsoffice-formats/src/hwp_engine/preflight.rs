//! Fail-Closed PD-262 preflight guards for HWP 5.0 OLE2 and HWPX KS X 6101 containers.
//!
//! Enforces ZIP / DEFLATE 100:1 decompression ratio bounds, per-entry and cumulative byte caps,
//! XML nesting depth (256) and DOCTYPE rejection (including post-decrypt HWPX XML parts when a
//! password is supplied), HWP 5.0 `FileHeader` encryption/DRM flags, and lightweight header/manifest
//! encryption detection before invoking `hwp2x`.

use aes::cipher::{block_padding::Pkcs7, BlockModeDecrypt, KeyIvInit};
use base64::Engine as _;
use hmac::{KeyInit as _, Mac as _};
use hwp2x::ParseLimits;
use miniz_oxide::inflate::core::{decompress, DecompressorOxide};
use miniz_oxide::inflate::TINFLStatus;
use sha1::Digest as _;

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
pub(crate) fn preflight_hwp5_limits(
    bytes: &[u8],
    password: Option<&str>,
    limits: &ParseLimits,
) -> Result<(), ConsorsOfficeError> {
    if !bytes.starts_with(&FormatDetector::OLE2_MAGIC) {
        return Ok(());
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
    Ok(())
}

/// Fail-Closed PD-262 preflight for HWPX ZIP containers before invoking `hwp2x`.
pub(crate) fn preflight_hwpx_limits(
    bytes: &[u8],
    password: Option<&str>,
    limits: &ParseLimits,
) -> Result<(), ConsorsOfficeError> {
    if !bytes.starts_with(&FormatDetector::ZIP_MAGIC) {
        return Ok(());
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
    Ok(())
}

/// Lightweight header/manifest-only encryption probe (never invokes `hwp2x::parse_bytes_with_limits`).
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

struct ManifestEncryptionEntry {
    full_path: String,
    cipher: HwpxCipher,
    iv: Vec<u8>,
    salt: Vec<u8>,
    iterations: u32,
    kdf_hash: HwpxHash,
    start_key_hash: HwpxHash,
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
                            cur_entry = Some(ManifestEncryptionEntry {
                                full_path: path,
                                cipher: HwpxCipher::Aes128Cbc,
                                iv: Vec::new(),
                                salt: Vec::new(),
                                iterations: 1024,
                                kdf_hash: HwpxHash::Sha1,
                                start_key_hash: HwpxHash::Sha1,
                            });
                        }
                    }
                    "algorithm" => {
                        if let Some(entry) = cur_entry.as_mut() {
                            if let Some(alg) = attr_value(&e, "algorithm-name") {
                                if alg.to_ascii_lowercase().contains("aes256") {
                                    entry.cipher = HwpxCipher::Aes256Cbc;
                                }
                            }
                            if let Some(iv_b64) = attr_value(&e, "initialisation-vector") {
                                if let Ok(iv) =
                                    base64::engine::general_purpose::STANDARD.decode(iv_b64.trim())
                                {
                                    entry.iv = iv;
                                }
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
                                    entry.iterations = count;
                                }
                            }
                            if let Some(ks) = attr_value(&e, "key-size") {
                                if ks.trim() == "32" {
                                    entry.cipher = HwpxCipher::Aes256Cbc;
                                }
                            }
                            if let Some(salt_b64) = attr_value(&e, "salt") {
                                if let Ok(salt) = base64::engine::general_purpose::STANDARD
                                    .decode(salt_b64.trim())
                                {
                                    entry.salt = salt;
                                }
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

fn pbkdf2_hmac_sha1(password: &[u8], salt: &[u8], iterations: u32, key_len: usize) -> Vec<u8> {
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

fn pbkdf2_hmac_sha256(password: &[u8], salt: &[u8], iterations: u32, key_len: usize) -> Vec<u8> {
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

        let plain_candidate = decrypt_aes_cbc(&zip_entry.data, &key, &iv, info.cipher, true)
            .and_then(|dec| {
                let remaining = limits
                    .max_total_uncompressed_bytes
                    .saturating_sub(cumulative_plain);
                let cap = limits.max_entry_bytes.min(remaining);
                match crate::deflate::inflate_raw(&dec, cap) {
                    Ok(inf) => Some(Ok(inf)),
                    Err(e @ ConsorsOfficeError::ResourceBudgetExceeded(_)) => Some(Err(e)),
                    Err(_) if dec.starts_with(b"<") || dec.starts_with(b"\xEF\xBB\xBF<") => {
                        Some(Ok(dec))
                    }
                    Err(_) => None,
                }
            })
            .or_else(|| {
                let dec = decrypt_aes_cbc(&zip_entry.data, &key, &iv, info.cipher, false)?;
                let remaining = limits
                    .max_total_uncompressed_bytes
                    .saturating_sub(cumulative_plain);
                let cap = limits.max_entry_bytes.min(remaining);
                match crate::deflate::inflate_raw(&dec, cap) {
                    Ok(inf) => Some(Ok(inf)),
                    Err(e @ ConsorsOfficeError::ResourceBudgetExceeded(_)) => Some(Err(e)),
                    Err(_) => None,
                }
            });

        if let Some(plain_res) = plain_candidate {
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
