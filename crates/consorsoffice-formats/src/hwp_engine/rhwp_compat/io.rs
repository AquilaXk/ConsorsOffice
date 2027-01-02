//! HWP 5.0 and HWPX parse/serialize/encrypt entry points backed by `rhwp 0.9.3`.

use super::convert::{from_rhwp_document, to_rhwp_document_for_format};
use super::error::{HwpEngineError, Result};
use super::model::{Document, DocumentVersion};
use crate::hwp_engine::{encrypt, preflight};
use crate::{FormatDetector, ZipArchiveCodec, ZipSecurityPolicy};

/// Resource limits applied during HWP / HWPX parsing (PD-262).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ParseLimits {
    pub max_input_bytes: usize,
    pub max_entries: usize,
    pub max_entry_bytes: usize,
    pub max_total_uncompressed_bytes: usize,
    pub max_xml_depth: usize,
}

impl ParseLimits {
    pub const fn standard() -> Self {
        Self {
            max_input_bytes: 256 * 1024 * 1024,
            max_entries: 4_096,
            max_entry_bytes: 64 * 1024 * 1024,
            max_total_uncompressed_bytes: 256 * 1024 * 1024,
            max_xml_depth: 256,
        }
    }

    pub const fn with_max_input_bytes(mut self, bytes: usize) -> Self {
        self.max_input_bytes = bytes;
        self
    }

    pub const fn with_max_entries(mut self, count: usize) -> Self {
        self.max_entries = count;
        self
    }

    pub const fn with_max_entry_bytes(mut self, bytes: usize) -> Self {
        self.max_entry_bytes = bytes;
        self
    }

    pub const fn with_max_total_uncompressed_bytes(mut self, bytes: usize) -> Self {
        self.max_total_uncompressed_bytes = bytes;
        self
    }

    pub const fn with_max_xml_depth(mut self, depth: usize) -> Self {
        self.max_xml_depth = depth;
        self
    }
}

impl Default for ParseLimits {
    fn default() -> Self {
        Self::standard()
    }
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub enum CipherAlgorithm {
    Aes128Cbc,
    #[default]
    Aes256Cbc,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub enum KdfHash {
    Sha1,
    #[default]
    Sha256,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EncryptOptions {
    pub cipher: CipherAlgorithm,
    pub kdf_hash: KdfHash,
    pub iterations: u32,
    pub compress: bool,
    pub omit_preview: bool,
    pub deterministic_seed: Option<[u8; 32]>,
    pub salt_override: Option<[u8; 16]>,
    pub iv_override: Option<[u8; 16]>,
}

impl Default for EncryptOptions {
    fn default() -> Self {
        Self {
            cipher: CipherAlgorithm::Aes256Cbc,
            kdf_hash: KdfHash::Sha256,
            iterations: 100_000,
            compress: true,
            omit_preview: true,
            deterministic_seed: None,
            salt_override: None,
            iv_override: None,
        }
    }
}

impl EncryptOptions {
    pub fn deterministic_test(seed: [u8; 32]) -> Self {
        Self {
            iterations: 1_024,
            deterministic_seed: Some(seed),
            ..Self::default()
        }
    }
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub enum SerializeFormat {
    Hwp5,
    Hwp5Distribution,
    #[default]
    Hwpx,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Hwp5SerializeOptions {
    pub compress: bool,
    pub distribution: bool,
    pub emit_summary_info: bool,
    pub emit_preview_text: bool,
    pub emit_contract_streams: bool,
    pub use_seals: bool,
    pub version_override: Option<DocumentVersion>,
}

impl Default for Hwp5SerializeOptions {
    fn default() -> Self {
        Self {
            compress: true,
            distribution: false,
            emit_summary_info: true,
            emit_preview_text: true,
            emit_contract_streams: true,
            use_seals: false,
            version_override: None,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HwpxSerializeOptions {
    pub emit_manifest: bool,
    pub emit_settings: bool,
    pub emit_preview: bool,
    pub preserve_unknown: bool,
}

impl Default for HwpxSerializeOptions {
    fn default() -> Self {
        Self {
            emit_manifest: true,
            emit_settings: true,
            emit_preview: false,
            preserve_unknown: true,
        }
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct SerializeOptions {
    pub format: SerializeFormat,
    pub hwp5: Hwp5SerializeOptions,
    pub hwpx: HwpxSerializeOptions,
}

impl SerializeOptions {
    pub fn for_format(format: SerializeFormat) -> Self {
        Self {
            format,
            hwp5: Hwp5SerializeOptions::default(),
            hwpx: HwpxSerializeOptions::default(),
        }
    }
}

/// Parses HWP 5.0 / HWPX bytes via `rhwp 0.9.3` using standard PD-262 limits.
pub fn parse_bytes(bytes: &[u8]) -> Result<Document> {
    parse_bytes_with_limits(bytes, None, &ParseLimits::standard())
}

/// Parses HWP 5.0 / HWPX bytes via `rhwp 0.9.3` under explicit [`ParseLimits`] and optional password,
/// enforcing Fail-Closed PD-262 HWPX ZIP / HWP 5.0 OLE2 preflight checks before invoking `rhwp`.
pub fn parse_bytes_with_limits(
    bytes: &[u8],
    password: Option<&str>,
    limits: &ParseLimits,
) -> Result<Document> {
    if bytes.is_empty() {
        return Err(HwpEngineError::InvalidFormat("empty input".to_string()));
    }
    if bytes.len() > limits.max_input_bytes {
        return Err(HwpEngineError::LimitExceeded(format!(
            "input size {} exceeds limit {}",
            bytes.len(),
            limits.max_input_bytes
        )));
    }
    let _ = preflight::preflight_hwpx_limits(bytes, password, limits)
        .map_err(HwpEngineError::from_consors_error)?;
    let _ = preflight::preflight_hwp5_limits(bytes, password, limits)
        .map_err(HwpEngineError::from_consors_error)?;
    parse_bytes_preflighted(bytes, password, limits)
}

/// Parses bytes that have already passed [`preflight::preflight_hwpx_limits`] and
/// [`preflight::preflight_hwp5_limits`]. Decrypted fallback payloads are re-validated under
/// `limits` before handing them to `rhwp::parser::parse_document`.
pub(crate) fn parse_bytes_preflighted(
    bytes: &[u8],
    password: Option<&str>,
    limits: &ParseLimits,
) -> Result<Document> {
    if bytes.is_empty() {
        return Err(HwpEngineError::InvalidFormat("empty input".to_string()));
    }
    if bytes.len() > limits.max_input_bytes {
        return Err(HwpEngineError::LimitExceeded(format!(
            "input size {} exceeds limit {}",
            bytes.len(),
            limits.max_input_bytes
        )));
    }
    let parsed = match password {
        None => rhwp::parser::parse_document(bytes).map_err(HwpEngineError::from_parse_error)?,
        Some(pwd) => match rhwp::parser::parse_document_with_password(bytes, pwd.as_bytes()) {
            Ok(doc) => doc,
            Err(rhwp_err) => {
                // Also support ConsorsOffice's EncryptVersion=4 PKCS7 HWP5 / ODF PKCS7 HWPX packages
                // written by `hwp_engine::encrypt`.
                let plain = if bytes.starts_with(&FormatDetector::OLE2_MAGIC) {
                    encrypt::decrypt_hwp5_cfb(bytes, pwd)
                } else if bytes.starts_with(&FormatDetector::ZIP_MAGIC) {
                    encrypt::decrypt_hwpx_package(bytes, pwd)
                } else {
                    return Err(HwpEngineError::from_parse_error(rhwp_err));
                };
                match plain {
                    Ok(plain_bytes) => {
                        if plain_bytes.len() > limits.max_total_uncompressed_bytes {
                            return Err(HwpEngineError::LimitExceeded(format!(
                                "decrypted payload size {} exceeds limit {}",
                                plain_bytes.len(),
                                limits.max_total_uncompressed_bytes
                            )));
                        }
                        let _ = preflight::preflight_hwpx_limits(&plain_bytes, None, limits)
                            .map_err(HwpEngineError::from_consors_error)?;
                        let _ = preflight::preflight_hwp5_limits(&plain_bytes, None, limits)
                            .map_err(HwpEngineError::from_consors_error)?;
                        rhwp::parser::parse_document(&plain_bytes)
                            .map_err(HwpEngineError::from_parse_error)?
                    }
                    Err(other) => {
                        return Err(HwpEngineError::from_consors_error(other));
                    }
                }
            }
        },
    };
    if parsed.sections.is_empty() {
        return Err(HwpEngineError::InvalidFormat(
            "HWP 문서에 본문 섹션(Section0)이 없습니다.".to_string(),
        ));
    }
    let mut doc = from_rhwp_document(&parsed)?;
    if bytes.starts_with(&FormatDetector::ZIP_MAGIC) {
        doc.format = super::model::DocumentFormat::Hwpx;
    }
    Ok(doc)
}

/// Serializes a [`Document`] to HWP 5.0, HWP 5.0 distribution, or HWPX via `rhwp 0.9.3`.
pub fn serialize_document(doc: &Document, opts: &SerializeOptions) -> Result<Vec<u8>> {
    let is_hwpx = matches!(opts.format, SerializeFormat::Hwpx);
    let mut rdoc = to_rhwp_document_for_format(doc, is_hwpx);
    match opts.format {
        SerializeFormat::Hwpx => {
            rdoc.is_hwpx_variant = true;
            let bytes = rhwp::serializer::serialize_hwpx(&rdoc)
                .map_err(HwpEngineError::from_serialize_error)?;
            if !opts.hwpx.emit_preview {
                strip_hwpx_preview_image(&bytes)
            } else {
                Ok(bytes)
            }
        }
        SerializeFormat::Hwp5 => {
            rdoc.is_hwpx_variant = false;
            rdoc.header.compressed = opts.hwp5.compress;
            rdoc.header.flags = if opts.hwp5.compress { 0x01 } else { 0x00 };
            if let Some(ver) = opts.hwp5.version_override {
                rdoc.header.version = rhwp::model::document::HwpVersion {
                    major: ver.major,
                    minor: ver.minor,
                    build: ver.build,
                    revision: ver.revision,
                };
            }
            rhwp::serializer::serialize_hwp(&rdoc).map_err(HwpEngineError::from_serialize_error)
        }
        SerializeFormat::Hwp5Distribution => {
            rdoc.is_hwpx_variant = false;
            rdoc.header.compressed = true;
            rdoc.header.flags = 0x01;
            let plain = rhwp::serializer::serialize_hwp(&rdoc)
                .map_err(HwpEngineError::from_serialize_error)?;
            encrypt::encrypt_hwp5_distribution_cfb(&plain)
                .map_err(|err| HwpEngineError::InvalidFormat(err.to_string()))
        }
    }
}

/// Serializes a [`Document`] into a password-encrypted HWP 5.0 container.
pub fn serialize_hwp5_encrypted(
    doc: &Document,
    password: &str,
    opts: &EncryptOptions,
) -> Result<Vec<u8>> {
    let plain = serialize_document(doc, &SerializeOptions::for_format(SerializeFormat::Hwp5))?;
    encrypt::encrypt_hwp5_cfb(&plain, password, opts)
        .map_err(|err| HwpEngineError::InvalidFormat(err.to_string()))
}

/// Serializes a [`Document`] into a password-encrypted HWPX package.
pub fn serialize_hwpx_encrypted(
    doc: &Document,
    password: &str,
    opts: &EncryptOptions,
) -> Result<Vec<u8>> {
    let plain = serialize_document(doc, &SerializeOptions::for_format(SerializeFormat::Hwpx))?;
    encrypt::encrypt_hwpx_package(&plain, password, opts)
        .map_err(|err| HwpEngineError::InvalidFormat(err.to_string()))
}

fn strip_hwpx_preview_image(bytes: &[u8]) -> Result<Vec<u8>> {
    let policy = ZipSecurityPolicy {
        max_single_entry_uncompressed_bytes: 256 * 1024 * 1024,
        max_total_uncompressed_bytes: 512 * 1024 * 1024,
        max_compression_ratio: f64::INFINITY,
        ..ZipSecurityPolicy::default()
    };
    let entries = ZipArchiveCodec::unpack(bytes, &policy)
        .map_err(|err| HwpEngineError::InvalidFormat(err.to_string()))?;
    let filtered: Vec<(String, Vec<u8>)> = entries
        .into_iter()
        .filter(|e| !e.path.eq_ignore_ascii_case("Preview/PrvImage.png"))
        .map(|e| (e.path, e.data))
        .collect();
    ZipArchiveCodec::pack_compressed(&filtered)
        .map_err(|err| HwpEngineError::InvalidFormat(err.to_string()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::hwp_engine::rhwp_compat::model::{DocumentFormat, Run};
    use crate::Ole2ContainerCodec;
    use std::io::Write as _;

    fn sample_doc(text: &str) -> Document {
        let mut doc = Document::new_blank();
        doc.sections[0].paragraphs[0].runs.push(Run::text(0, text));
        doc
    }

    fn build_zip_raw(entries: &[(&str, &[u8], zip::CompressionMethod)]) -> Vec<u8> {
        let mut cursor = std::io::Cursor::new(Vec::new());
        {
            let mut writer = zip::ZipWriter::new(&mut cursor);
            for (name, data, method) in entries {
                let opts = zip::write::SimpleFileOptions::default().compression_method(*method);
                writer.start_file(*name, opts).expect("start zip entry");
                writer.write_all(data).expect("write zip entry");
            }
            writer.finish().expect("finish zip");
        }
        cursor.into_inner()
    }

    #[test]
    fn parse_bytes_roundtrips_hwpx_hwp5_distribution_and_encrypted_packages() {
        let doc = sample_doc("한글 보안 프리플라이트 라운드트립");

        // HWPX roundtrip
        let hwpx = serialize_document(&doc, &SerializeOptions::for_format(SerializeFormat::Hwpx))
            .expect("serialize HWPX");
        let parsed_hwpx = parse_bytes(&hwpx).expect("parse HWPX via parse_bytes");
        assert_eq!(parsed_hwpx.format, DocumentFormat::Hwpx);
        assert!(parsed_hwpx.sections[0].paragraphs[0]
            .plain_text()
            .contains("한글 보안 프리플라이트 라운드트립"));

        // HWP 5.0 roundtrip
        let hwp5 = serialize_document(&doc, &SerializeOptions::for_format(SerializeFormat::Hwp5))
            .expect("serialize HWP5");
        let parsed_hwp5 = parse_bytes(&hwp5).expect("parse HWP5 via parse_bytes");
        assert!(parsed_hwp5.sections[0].paragraphs[0]
            .plain_text()
            .contains("한글 보안 프리플라이트 라운드트립"));

        // HWP 5.0 distribution roundtrip (opens without password per PD-1117)
        let dist = serialize_document(
            &doc,
            &SerializeOptions::for_format(SerializeFormat::Hwp5Distribution),
        )
        .expect("serialize HWP5 distribution");
        let parsed_dist = parse_bytes(&dist).expect("parse HWP5 distribution via parse_bytes");
        assert!(!parsed_dist.sections.is_empty());

        // Encrypted HWPX & HWP5: rejected without password, accepted with correct password,
        // rejected with WrongPassword on bad password.
        let enc_opts = EncryptOptions::deterministic_test([0x42; 32]);
        for encrypted in [
            serialize_hwpx_encrypted(&doc, "secret-123", &enc_opts).expect("encrypt HWPX"),
            serialize_hwp5_encrypted(&doc, "secret-123", &enc_opts).expect("encrypt HWP5"),
        ] {
            let no_pw = parse_bytes(&encrypted).expect_err("encrypted doc requires password");
            assert!(
                no_pw.is_password_required(),
                "expected PasswordRequired, got {no_pw:?}"
            );
            let bad_pw =
                parse_bytes_with_limits(&encrypted, Some("wrong-pw"), &ParseLimits::standard())
                    .expect_err("wrong password must fail");
            assert!(
                bad_pw.is_wrong_password() || matches!(bad_pw, HwpEngineError::InvalidFormat(_)),
                "unexpected error on wrong password: {bad_pw:?}"
            );
            let ok =
                parse_bytes_with_limits(&encrypted, Some("secret-123"), &ParseLimits::standard())
                    .expect("correct password must decrypt and parse");
            assert!(ok.sections[0].paragraphs[0]
                .plain_text()
                .contains("한글 보안 프리플라이트 라운드트립"));
        }
    }

    #[test]
    fn parse_bytes_blocks_hwpx_zip_bomb_doctype_depth_traversal_and_custom_limits() {
        // 1. Empty & oversized raw input
        assert!(matches!(
            parse_bytes(&[]),
            Err(HwpEngineError::InvalidFormat(_))
        ));
        let tiny_limit = ParseLimits::standard().with_max_input_bytes(8);
        assert!(matches!(
            parse_bytes_with_limits(&[0u8; 16], None, &tiny_limit),
            Err(HwpEngineError::LimitExceeded(_))
        ));

        // 2. HWPX ZIP bomb (>100:1 compression ratio) must fail preflight BEFORE rhwp
        let zero_bomb = vec![b'A'; 512 * 1024];
        let zip_bomb = build_zip_raw(&[
            (
                "mimetype",
                b"application/hwp+zip",
                zip::CompressionMethod::Stored,
            ),
            (
                "Contents/section0.xml",
                &zero_bomb,
                zip::CompressionMethod::Deflated,
            ),
        ]);
        let err = parse_bytes(&zip_bomb).expect_err("HWPX ZIP bomb must fail preflight");
        assert!(
            err.is_limit_exceeded()
                || err.to_string().to_ascii_lowercase().contains("ratio")
                || err.to_string().contains("압축비")
                || err.to_string().contains("상한"),
            "expected ratio/budget error on ZIP bomb, got {err:?}"
        );

        // 3. HWPX <!DOCTYPE> XXE must be rejected fail-closed
        let doctype_hwpx = ZipArchiveCodec::pack(&[
            ("mimetype".to_string(), b"application/hwp+zip".to_vec()),
            (
                "Contents/section0.xml".to_string(),
                br#"<?xml version="1.0"?><!DOCTYPE evil [<!ENTITY x "boom">]><hs:sec/>"#.to_vec(),
            ),
        ])
        .expect("pack doctype hwpx");
        let err = parse_bytes(&doctype_hwpx).expect_err("DOCTYPE must fail preflight");
        assert!(
            err.to_string().contains("DOCTYPE") || err.to_string().contains("security violation"),
            "expected DOCTYPE security rejection, got {err:?}"
        );

        // 4. HWPX XML depth > 256 must fail with LimitExceeded
        let mut deep_xml = String::from(r#"<?xml version="1.0" encoding="UTF-8"?>"#);
        for _ in 0..270 {
            deep_xml.push_str("<a>");
        }
        for _ in 0..270 {
            deep_xml.push_str("</a>");
        }
        let deep_hwpx = ZipArchiveCodec::pack(&[
            ("mimetype".to_string(), b"application/hwp+zip".to_vec()),
            ("Contents/section0.xml".to_string(), deep_xml.into_bytes()),
        ])
        .expect("pack deep hwpx");
        let err = parse_bytes(&deep_hwpx).expect_err("XML depth > 256 must fail preflight");
        assert!(
            err.is_limit_exceeded(),
            "expected LimitExceeded on deep XML, got {err:?}"
        );

        // 5. HWPX ZIP-slip path traversal must fail preflight
        let traversal_zip = build_zip_raw(&[
            (
                "mimetype",
                b"application/hwp+zip",
                zip::CompressionMethod::Stored,
            ),
            ("../escape.xml", b"<x/>", zip::CompressionMethod::Stored),
        ]);
        let err = parse_bytes(&traversal_zip).expect_err("ZIP-slip traversal must fail");
        assert!(
            err.to_string()
                .to_ascii_lowercase()
                .contains("security violation")
                || err.to_string().contains("경로"),
            "expected traversal security rejection, got {err:?}"
        );

        // 6. Custom tighter ParseLimits (max_entries / max_entry_bytes / max_xml_depth) enforced
        let valid_hwpx = serialize_document(
            &sample_doc("제한 테스트"),
            &SerializeOptions::for_format(SerializeFormat::Hwpx),
        )
        .expect("serialize valid hwpx");
        let tight_entries = ParseLimits::standard().with_max_entries(1);
        assert!(parse_bytes_with_limits(&valid_hwpx, None, &tight_entries)
            .expect_err("max_entries=1 must reject multi-entry HWPX")
            .is_limit_exceeded());
        let tight_entry_bytes = ParseLimits::standard().with_max_entry_bytes(16);
        assert!(
            parse_bytes_with_limits(&valid_hwpx, None, &tight_entry_bytes)
                .expect_err("max_entry_bytes=16 must reject HWPX")
                .is_limit_exceeded()
        );
        let tight_depth = ParseLimits::standard().with_max_xml_depth(1);
        assert!(parse_bytes_with_limits(&valid_hwpx, None, &tight_depth)
            .expect_err("max_xml_depth=1 must reject HWPX")
            .is_limit_exceeded());
    }

    #[test]
    fn parse_bytes_blocks_hwp5_ole2_deflate_bomb_and_corrupt_header() {
        // Construct a compressed HWP 5.0 OLE2 container whose BodyText/Section0 stream inflates
        // at >100:1 compression ratio (PD-262 DEFLATE bomb).
        let mut header = vec![0u8; 256];
        header[..17].copy_from_slice(b"HWP Document File");
        // Version 5.0.3.0
        header[32..36].copy_from_slice(&0x0500_0300u32.to_le_bytes());
        // Flags: compressed (bit 0)
        header[36..40].copy_from_slice(&0x0000_0001u32.to_le_bytes());

        let bomb_plain = vec![0u8; 256 * 1024];
        let bomb_deflated = crate::deflate::deflate_raw(&bomb_plain);
        assert!(bomb_plain.len() / bomb_deflated.len().max(1) > 100);

        let ole2_bomb = Ole2ContainerCodec::pack(&[
            ("FileHeader".to_string(), header),
            ("DocInfo".to_string(), crate::deflate::deflate_raw(b"ok")),
            ("BodyText/Section0".to_string(), bomb_deflated),
        ])
        .expect("pack OLE2 bomb");
        let err = parse_bytes(&ole2_bomb).expect_err("HWP5 DEFLATE bomb must fail preflight");
        assert!(
            err.is_limit_exceeded(),
            "expected LimitExceeded on HWP5 DEFLATE bomb, got {err:?}"
        );

        // Missing FileHeader in OLE2 container fails closed before rhwp
        let no_header = Ole2ContainerCodec::pack(&[("DocInfo".to_string(), b"abc".to_vec())])
            .expect("pack OLE2 without FileHeader");
        assert!(matches!(
            parse_bytes(&no_header),
            Err(HwpEngineError::InvalidFormat(_))
        ));
    }

    #[test]
    fn hwp5_double_roundtrip_preserves_partial_char_shapes_with_leading_controls() {
        use super::super::model::{CharShape, ColumnDef, PageNumberConfig, Run};
        use super::super::units::HwpUnit;

        let mut doc = Document::new_blank();
        let big_cs = CharShape {
            id: doc.doc_info.char_shapes.len() as u16,
            base_size: HwpUnit(2000),
            ..CharShape::default()
        };
        let big_id = big_cs.id;
        doc.doc_info.char_shapes.push(big_cs);
        doc.sections[0].paragraphs[0].runs = vec![
            Run::text(big_id, "안녕하"),
            Run::text(0, "세요 한글 편집기"),
        ];
        doc.sections[0].page_number = Some(PageNumberConfig {
            position: 5,
            format: 0,
            start_number: 1,
            dash: true,
            side_char: None,
        });
        doc.sections[0].column_def = ColumnDef {
            count: 2,
            ..ColumnDef::default()
        };

        let opts = SerializeOptions::for_format(SerializeFormat::Hwp5);
        let first_bytes = serialize_document(&doc, &opts).expect("first HWP5 export");
        let reloaded_once = parse_bytes(&first_bytes).expect("first HWP5 reload");
        let second_bytes = serialize_document(&reloaded_once, &opts).expect("second HWP5 export");
        let reloaded_twice = parse_bytes(&second_bytes).expect("second HWP5 reload");

        let sizes_of = |d: &Document| -> Vec<i32> {
            d.sections[0].paragraphs[0]
                .runs
                .iter()
                .flat_map(|r| {
                    let sz = d
                        .doc_info
                        .char_shapes
                        .get(usize::from(r.char_shape_id))
                        .map(|cs| cs.base_size.0)
                        .unwrap_or(1000);
                    std::iter::repeat_n(sz, r.text.chars().count())
                })
                .collect()
        };
        assert_eq!(
            reloaded_once.sections[0].paragraphs[0].plain_text(),
            "안녕하세요 한글 편집기"
        );
        assert_eq!(
            reloaded_twice.sections[0].paragraphs[0].plain_text(),
            "안녕하세요 한글 편집기"
        );
        let expected = vec![
            2000, 2000, 2000, 1000, 1000, 1000, 1000, 1000, 1000, 1000, 1000, 1000,
        ];
        assert_eq!(sizes_of(&reloaded_once), expected);
        assert_eq!(sizes_of(&reloaded_twice), expected);
    }
}
