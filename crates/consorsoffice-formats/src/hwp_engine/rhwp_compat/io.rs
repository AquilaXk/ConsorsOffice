//! HWP 5.0 and HWPX parse/serialize/encrypt entry points backed by `rhwp 0.9.3`.

use super::convert::{from_rhwp_document, to_rhwp_document_for_format};
use super::error::{HwpEngineError, Result};
use super::model::{Document, DocumentVersion};
use crate::hwp_engine::encrypt;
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

/// Parses HWP 5.0 / HWPX bytes via `rhwp 0.9.3` using standard limits.
pub fn parse_bytes(bytes: &[u8]) -> Result<Document> {
    parse_bytes_with_limits(bytes, None, &ParseLimits::standard())
}

/// Parses HWP 5.0 / HWPX bytes via `rhwp 0.9.3` under explicit [`ParseLimits`] and optional password.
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
                        rhwp::parser::parse_document(&plain_bytes)
                            .map_err(HwpEngineError::from_parse_error)?
                    }
                    Err(crate::ConsorsOfficeError::WrongPassword) => {
                        return Err(HwpEngineError::WrongPassword("wrong password".to_string()));
                    }
                    Err(crate::ConsorsOfficeError::ResourceBudgetExceeded(msg)) => {
                        return Err(HwpEngineError::LimitExceeded(msg));
                    }
                    Err(other) => {
                        return Err(HwpEngineError::InvalidFormat(other.to_string()));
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
