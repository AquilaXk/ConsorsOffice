//! Password-protected HWP 5.0 (`EncryptVersion = 4`) and HWPX (ODF 1.2 manifest encryption)
//! writers for the native session exports.
//!
//! `hwp2x` 0.5.8 only exposes whole-document encrypted writers, so a chart record rewritten
//! after serialization could not reach the encrypted output. This module keeps the exact
//! container layouts and derivations of the pinned `hwp2x` writers (`serializer/patch/
//! crypto_write.rs`, `parser/hwp5/crypto.rs`, `parser/hwpx/crypto.rs`) on top of the public
//! `EncryptOptions`, applied to our already-patched plain serialization.

use aes::cipher::{block_padding::Pkcs7, BlockModeEncrypt, KeyIvInit};
use base64::Engine as _;
use cbc::Encryptor;
use hwp2x::{CipherAlgorithm, EncryptOptions, KdfHash};
use sha1::Sha1;
use sha2::{Digest as _, Sha256};

use super::preflight::{pbkdf2_hmac_sha1, pbkdf2_hmac_sha256};
use crate::{
    ConsorsOfficeError, Ole2ContainerCodec, Ole2SecurityGuard, ZipArchiveCodec, ZipSecurityPolicy,
};

const URI_AES128_CBC: &str = "http://www.w3.org/2001/04/xmlenc#aes128-cbc";
const URI_AES256_CBC: &str = "http://www.w3.org/2001/04/xmlenc#aes256-cbc";
const URI_SHA1: &str = "http://www.w3.org/2000/09/xmldsig#sha1";
const URI_SHA256: &str = "http://www.w3.org/2000/09/xmldsig#sha256";
const URI_HMAC_SHA1: &str = "http://www.w3.org/2000/09/xmldsig#hmac-sha1";
const URI_HMAC_SHA256: &str = "http://www.w3.org/2001/04/xmldsig-more#hmac-sha256";
const URI_CHECKSUM_SHA1_1K: &str = "urn:oasis:names:tc:opendocument:xmlns:manifest:1.0#sha1-1k";
const URI_CHECKSUM_SHA256_1K: &str = "urn:oasis:names:tc:opendocument:xmlns:manifest:1.0#sha256-1k";

fn export_error(message: &str) -> ConsorsOfficeError {
    ConsorsOfficeError::CorruptedContainer(message.to_string())
}

fn random_16() -> Result<[u8; 16], ConsorsOfficeError> {
    let mut out = [0u8; 16];
    getrandom::fill(&mut out).map_err(|_| export_error("암호화용 난수 생성에 실패했습니다."))?;
    Ok(out)
}

/// Mirrors `hwp2x`'s `derive_salt_and_iv`: explicit overrides, then deterministic seed,
/// otherwise the OS CSPRNG.
fn derive_salt_and_iv(
    opts: &EncryptOptions,
    label: &str,
) -> Result<([u8; 16], [u8; 16]), ConsorsOfficeError> {
    let salt = if let Some(salt) = opts.salt_override {
        salt
    } else if let Some(seed) = opts.deterministic_seed {
        let mut input = Vec::with_capacity(32 + 5 + label.len());
        input.extend_from_slice(&seed);
        input.extend_from_slice(b":salt");
        input.extend_from_slice(label.as_bytes());
        let digest = Sha256::digest(&input);
        let mut out = [0u8; 16];
        out.copy_from_slice(&digest[..16]);
        out
    } else {
        random_16()?
    };
    let iv = if let Some(iv) = opts.iv_override {
        iv
    } else if let Some(seed) = opts.deterministic_seed {
        let mut input = Vec::with_capacity(32 + 3 + label.len());
        input.extend_from_slice(&seed);
        input.extend_from_slice(b":iv");
        input.extend_from_slice(label.as_bytes());
        let digest = Sha256::digest(&input);
        let mut out = [0u8; 16];
        out.copy_from_slice(&digest[..16]);
        out
    } else {
        random_16()?
    };
    Ok((salt, iv))
}

enum StreamCipher {
    Aes128([u8; 16]),
    Aes256([u8; 32]),
}

impl StreamCipher {
    fn encrypt(&self, plaintext: &[u8], iv: &[u8; 16]) -> Result<Vec<u8>, ConsorsOfficeError> {
        let mut buf = vec![0u8; plaintext.len() + 16];
        buf[..plaintext.len()].copy_from_slice(plaintext);
        let len = plaintext.len();
        let encrypted = match self {
            Self::Aes128(key) => Encryptor::<aes::Aes128>::new_from_slices(key, iv)
                .map_err(|_| export_error("AES-128-CBC 초기화에 실패했습니다."))?
                .encrypt_padded::<Pkcs7>(&mut buf, len),
            Self::Aes256(key) => Encryptor::<aes::Aes256>::new_from_slices(key, iv)
                .map_err(|_| export_error("AES-256-CBC 초기화에 실패했습니다."))?
                .encrypt_padded::<Pkcs7>(&mut buf, len),
        }
        .map_err(|_| export_error("AES-CBC 암호화에 실패했습니다."))?;
        Ok(encrypted.to_vec())
    }
}

fn hwp5_params(
    password: &str,
    salt: &[u8; 16],
    iv: &[u8; 16],
    iterations: u32,
    key_bits: u32,
    hash: KdfHash,
) -> Result<(Vec<u8>, StreamCipher), ConsorsOfficeError> {
    let dk_len = if key_bits == 256 { 32 } else { 16 };
    let password_utf16: Vec<u8> = password.encode_utf16().flat_map(u16::to_le_bytes).collect();
    let dk = match hash {
        KdfHash::Sha1 => pbkdf2_hmac_sha1(&password_utf16, salt, iterations, dk_len),
        KdfHash::Sha256 => pbkdf2_hmac_sha256(&password_utf16, salt, iterations, dk_len),
    };
    let mut verifier_input = Vec::with_capacity(dk.len() + salt.len());
    verifier_input.extend_from_slice(&dk);
    verifier_input.extend_from_slice(salt);
    let verifier = match hash {
        KdfHash::Sha1 => Sha1::digest(&verifier_input).to_vec(),
        KdfHash::Sha256 => Sha256::digest(&verifier_input).to_vec(),
    };
    let hash_code: u32 = match hash {
        KdfHash::Sha256 => 0,
        KdfHash::Sha1 => 1,
    };
    let cipher = if dk_len == 32 {
        let mut key = [0u8; 32];
        key.copy_from_slice(&dk);
        StreamCipher::Aes256(key)
    } else {
        let mut key = [0u8; 16];
        key.copy_from_slice(&dk);
        StreamCipher::Aes128(key)
    };
    let mut params = Vec::with_capacity(44 + verifier.len());
    params.extend_from_slice(&iterations.to_le_bytes());
    params.extend_from_slice(&key_bits.to_le_bytes());
    params.extend_from_slice(&hash_code.to_le_bytes());
    params.extend_from_slice(salt);
    params.extend_from_slice(iv);
    params.extend_from_slice(&verifier);
    Ok((params, cipher))
}

/// Encrypts a plain HWP 5.0 CFB buffer with `EncryptVersion = 4` (UTF-16LE PBKDF2 + AES-CBC).
pub(crate) fn encrypt_hwp5_cfb(
    plain_cfb: &[u8],
    password: &str,
    opts: &EncryptOptions,
) -> Result<Vec<u8>, ConsorsOfficeError> {
    if password.is_empty() {
        return Err(export_error("암호가 비어 있습니다."));
    }
    let streams = Ole2ContainerCodec::unpack(plain_cfb)?;
    let (salt, iv) = derive_salt_and_iv(opts, "hwp5-encrypt-v4")?;
    let key_bits = match opts.cipher {
        CipherAlgorithm::Aes128Cbc => 128u32,
        CipherAlgorithm::Aes256Cbc => 256u32,
    };
    let (params, cipher) = hwp5_params(
        password,
        &salt,
        &iv,
        opts.iterations.max(1),
        key_bits,
        opts.kdf_hash,
    )?;
    let mut updated: Vec<(String, Vec<u8>)> = Vec::with_capacity(streams.len() + 1);
    for stream in streams {
        let normalized = stream.name.trim_start_matches('/');
        if normalized.eq_ignore_ascii_case("FileHeader") {
            let mut data = stream.data;
            if data.len() < 256 {
                data.resize(256, 0);
            }
            if data.len() < 48 {
                return Err(export_error("HWP 5.0 FileHeader 길이가 짧습니다."));
            }
            let mut flags = u32::from_le_bytes([data[36], data[37], data[38], data[39]]);
            flags |= Ole2SecurityGuard::HWP5_FLAG_ENCRYPTED;
            if opts.compress {
                flags |= Ole2SecurityGuard::HWP5_FLAG_COMPRESSED;
            } else {
                flags &= !Ole2SecurityGuard::HWP5_FLAG_COMPRESSED;
            }
            data[36..40].copy_from_slice(&flags.to_le_bytes());
            data[44..48].copy_from_slice(&4u32.to_le_bytes());
            if 48 + params.len() > 256 {
                return Err(export_error("HWP 5.0 암호화 파라미터가 헤더를 넘습니다."));
            }
            data[48..48 + params.len()].copy_from_slice(&params);
            updated.push((stream.name, data));
        } else if normalized.eq_ignore_ascii_case("DocInfo")
            || normalized.starts_with("BodyText/")
            || normalized.starts_with("BinData/")
        {
            let encrypted = cipher.encrypt(&stream.data, &iv)?;
            updated.push((stream.name, encrypted));
        } else if normalized.eq_ignore_ascii_case("PrvText") && opts.omit_preview {
            updated.push((stream.name, Vec::new()));
        } else {
            updated.push((stream.name, stream.data));
        }
    }
    updated.push(("EncryptionInfo".to_string(), params));
    Ole2ContainerCodec::pack(&updated)
}

struct OdfEntry {
    full_path: String,
    media_type: &'static str,
    unencrypted_size: usize,
    cipher_uri: &'static str,
    key_size: usize,
    iv: [u8; 16],
    salt: [u8; 16],
    iterations: u32,
    start_key_uri: &'static str,
    start_key_size: usize,
    prf_uri: &'static str,
    checksum_type: &'static str,
    checksum: Vec<u8>,
    compressed: bool,
}

fn guess_media_type(path: &str) -> &'static str {
    if path.ends_with(".hpf") {
        return "application/hwpml-package+xml";
    }
    let ext = path.rsplit_once('.').map(|(_, ext)| ext).unwrap_or("");
    match ext.to_ascii_lowercase().as_str() {
        "xml" => "application/xml",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "bmp" => "image/bmp",
        "svg" => "image/svg+xml",
        "txt" => "text/plain",
        _ => "application/octet-stream",
    }
}

fn xml_attr_escape(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for ch in text.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&apos;"),
            _ => out.push(ch),
        }
    }
    out
}

fn manifest_xml(entries: &[OdfEntry]) -> String {
    let b64 = base64::engine::general_purpose::STANDARD;
    let mut xml = String::from(
        "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n\
         <odf:manifest xmlns:odf=\"urn:oasis:names:tc:opendocument:xmlns:manifest:1.0\">\n",
    );
    for entry in entries {
        xml.push_str(&format!(
            "  <odf:file-entry odf:full-path=\"{}\" odf:media-type=\"{}\" odf:size=\"{}\">\n",
            xml_attr_escape(&entry.full_path),
            xml_attr_escape(entry.media_type),
            entry.unencrypted_size
        ));
        xml.push_str(&format!(
            "    <odf:encryption-data odf:checksum-type=\"{}\" odf:checksum=\"{}\" odf:compressed=\"{}\">\n",
            entry.checksum_type,
            b64.encode(&entry.checksum),
            if entry.compressed { "true" } else { "false" }
        ));
        xml.push_str(&format!(
            "      <odf:algorithm odf:algorithm-name=\"{}\" odf:initialisation-vector=\"{}\"/>\n",
            entry.cipher_uri,
            b64.encode(entry.iv)
        ));
        xml.push_str(&format!(
            "      <odf:start-key-generation odf:start-key-generation-name=\"{}\" odf:key-size=\"{}\"/>\n",
            entry.start_key_uri, entry.start_key_size
        ));
        xml.push_str(&format!(
            "      <odf:key-derivation odf:key-derivation-name=\"PBKDF2\" odf:prf=\"{}\" odf:iteration-count=\"{}\" odf:salt=\"{}\" odf:key-size=\"{}\"/>\n",
            entry.prf_uri,
            entry.iterations,
            b64.encode(entry.salt),
            entry.key_size
        ));
        xml.push_str("    </odf:encryption-data>\n  </odf:file-entry>\n");
    }
    xml.push_str("</odf:manifest>\n");
    xml
}

/// Encrypts a plain HWPX package with ODF 1.2 manifest encryption, mirroring `hwp2x`'s
/// `encrypt_hwpx_package_bytes`: `mimetype` stays stored and plain, container bootstrap
/// entries stay plain, every other entry is deflated then AES-CBC encrypted and stored.
pub(crate) fn encrypt_hwpx_package(
    plain_zip: &[u8],
    password: &str,
    opts: &EncryptOptions,
) -> Result<Vec<u8>, ConsorsOfficeError> {
    if password.is_empty() {
        return Err(export_error("암호가 비어 있습니다."));
    }
    let policy = ZipSecurityPolicy {
        max_compression_ratio: f64::INFINITY,
        ..ZipSecurityPolicy::default()
    };
    let entries = ZipArchiveCodec::unpack(plain_zip, &policy)?;
    let iterations = opts.iterations.max(1);
    let (cipher_uri, key_size) = match opts.cipher {
        CipherAlgorithm::Aes128Cbc => (URI_AES128_CBC, 16usize),
        CipherAlgorithm::Aes256Cbc => (URI_AES256_CBC, 32usize),
    };
    let (start_key_uri, start_key_size, prf_uri, checksum_type) = match opts.kdf_hash {
        KdfHash::Sha1 => (URI_SHA1, 20usize, URI_HMAC_SHA1, URI_CHECKSUM_SHA1_1K),
        KdfHash::Sha256 => (URI_SHA256, 32usize, URI_HMAC_SHA256, URI_CHECKSUM_SHA256_1K),
    };
    let mut out: Vec<(String, Vec<u8>)> = Vec::with_capacity(entries.len() + 1);
    out.push(("mimetype".to_string(), b"application/hwp+zip".to_vec()));
    let mut odf_entries: Vec<OdfEntry> = Vec::new();
    for entry in entries {
        if entry.path == "mimetype" || entry.path == "META-INF/manifest.xml" {
            continue;
        }
        if opts.omit_preview && entry.path.starts_with("Preview/") {
            continue;
        }
        let keep_plain = matches!(
            entry.path.as_str(),
            "version.xml" | "META-INF/container.xml" | "META-INF/container.rdf"
        );
        if keep_plain {
            out.push((entry.path, entry.data));
            continue;
        }
        let (salt, iv) = derive_salt_and_iv(opts, &entry.path)?;
        let pre_encrypt = if opts.compress {
            crate::deflate::deflate_raw(&entry.data)
        } else {
            entry.data.clone()
        };
        let checksum = match opts.kdf_hash {
            KdfHash::Sha1 => Sha1::digest(&pre_encrypt[..pre_encrypt.len().min(1024)]).to_vec(),
            KdfHash::Sha256 => Sha256::digest(&pre_encrypt[..pre_encrypt.len().min(1024)]).to_vec(),
        };
        let start_key = match opts.kdf_hash {
            KdfHash::Sha1 => Sha1::digest(password.as_bytes()).to_vec(),
            KdfHash::Sha256 => Sha256::digest(password.as_bytes()).to_vec(),
        };
        let key = match opts.kdf_hash {
            KdfHash::Sha1 => pbkdf2_hmac_sha1(&start_key, &salt, iterations, key_size),
            KdfHash::Sha256 => pbkdf2_hmac_sha256(&start_key, &salt, iterations, key_size),
        };
        let cipher = if key_size == 32 {
            let mut key32 = [0u8; 32];
            key32.copy_from_slice(&key);
            StreamCipher::Aes256(key32)
        } else {
            let mut key16 = [0u8; 16];
            key16.copy_from_slice(&key);
            StreamCipher::Aes128(key16)
        };
        let ciphertext = cipher.encrypt(&pre_encrypt, &iv)?;
        odf_entries.push(OdfEntry {
            full_path: entry.path.clone(),
            media_type: guess_media_type(&entry.path),
            unencrypted_size: entry.data.len(),
            cipher_uri,
            key_size,
            iv,
            salt,
            iterations,
            start_key_uri,
            start_key_size,
            prf_uri,
            checksum_type,
            checksum,
            compressed: opts.compress,
        });
        out.push((entry.path, ciphertext));
    }
    let manifest = manifest_xml(&odf_entries);
    out.push(("META-INF/manifest.xml".to_string(), manifest.into_bytes()));
    ZipArchiveCodec::pack_compressed(&out)
}
