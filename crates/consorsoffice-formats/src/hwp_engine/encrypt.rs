//! Password-protected HWP 5.0 (`EncryptVersion = 4`) and HWPX (ODF 1.2 manifest encryption)
//! writers for the native session exports.
//!
//! `hwp2x` 0.5.8 only exposes whole-document encrypted writers, so a chart record rewritten
//! after serialization could not reach the encrypted output. This module keeps the exact
//! container layouts and derivations of the pinned `hwp2x` writers (`serializer/patch/
//! crypto_write.rs`, `parser/hwp5/crypto.rs`, `parser/hwpx/crypto.rs`) on top of the public
//! `EncryptOptions`, applied to our already-patched plain serialization.

use super::rhwp_compat::{CipherAlgorithm, EncryptOptions, KdfHash};
use aes::cipher::{
    block_padding::Pkcs7, BlockCipherDecrypt, BlockCipherEncrypt, BlockModeDecrypt,
    BlockModeEncrypt, KeyInit, KeyIvInit,
};
use aes::Aes128;
use base64::Engine as _;
use cbc::{Decryptor, Encryptor};
use sha1::Sha1;
use sha2::{Digest as _, Sha256};
use subtle::ConstantTimeEq as _;

use super::preflight::{pbkdf2_hmac_sha1, pbkdf2_hmac_sha256};
use crate::{
    ConsorsOfficeError, Ole2ContainerCodec, Ole2SecurityGuard, Ole2StreamEntry, ZipArchiveCodec,
    ZipSecurityPolicy,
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
    fn decrypt(&self, ciphertext: &[u8], iv: &[u8; 16]) -> Result<Vec<u8>, ConsorsOfficeError> {
        if ciphertext.is_empty() || !ciphertext.len().is_multiple_of(16) {
            return Err(export_error("암호문 길이가 AES 블록 크기와 맞지 않습니다."));
        }
        let mut buf = ciphertext.to_vec();
        let plain = match self {
            Self::Aes128(key) => Decryptor::<aes::Aes128>::new_from_slices(key, iv)
                .map_err(|_| export_error("AES-128-CBC 초기화에 실패했습니다."))?
                .decrypt_padded::<Pkcs7>(&mut buf)
                .map_err(|_| export_error("AES-128-CBC 복호화에 실패했습니다."))?,
            Self::Aes256(key) => Decryptor::<aes::Aes256>::new_from_slices(key, iv)
                .map_err(|_| export_error("AES-256-CBC 초기화에 실패했습니다."))?
                .decrypt_padded::<Pkcs7>(&mut buf)
                .map_err(|_| export_error("AES-256-CBC 복호화에 실패했습니다."))?,
        };
        Ok(plain.to_vec())
    }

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
            || normalized.eq_ignore_ascii_case("EoNoteMeta")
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

/// Decrypts a password-protected HWP 5.0 `EoNoteMeta` stream using the document's `EncryptVersion=4`
/// parameters (`/EncryptionInfo` or `FileHeader[48..]`). Fails closed when the verifier does not
/// match or the ciphertext cannot be unpadded.
pub(crate) fn decrypt_hwp5_note_stream(
    streams: &[Ole2StreamEntry],
    password: &str,
    ciphertext: &[u8],
) -> Result<Vec<u8>, ConsorsOfficeError> {
    let header = streams
        .iter()
        .find(|stream| stream.name.eq_ignore_ascii_case("FileHeader"))
        .ok_or_else(|| export_error("HWP 5.0 FileHeader 스트림이 없습니다."))?;
    if header.data.len() < 48 {
        return Err(export_error("HWP 5.0 FileHeader 길이가 짧습니다."));
    }
    let encrypt_version = u32::from_le_bytes([
        header.data[44],
        header.data[45],
        header.data[46],
        header.data[47],
    ]);
    if encrypt_version != 4 {
        return Err(export_error(
            "각주 메타데이터 복호화는 HWP 5.0 EncryptVersion=4만 지원합니다.",
        ));
    }
    let params = streams
        .iter()
        .find(|stream| stream.name.eq_ignore_ascii_case("EncryptionInfo"))
        .map(|stream| stream.data.as_slice())
        .filter(|data| data.len() >= 44)
        .or_else(|| header.data.get(48..).filter(|data| data.len() >= 44))
        .ok_or_else(|| export_error("HWP 5.0 암호화 파라미터가 없습니다."))?;
    let iterations = u32::from_le_bytes(params[0..4].try_into().unwrap_or([0; 4]));
    let key_bits = u32::from_le_bytes(params[4..8].try_into().unwrap_or([0; 4]));
    let hash_code = u32::from_le_bytes(params[8..12].try_into().unwrap_or([0; 4]));
    if iterations == 0 || (key_bits != 128 && key_bits != 256) {
        return Err(export_error("HWP 5.0 암호화 파라미터가 유효하지 않습니다."));
    }
    let mut salt = [0u8; 16];
    let mut iv = [0u8; 16];
    salt.copy_from_slice(&params[12..28]);
    iv.copy_from_slice(&params[28..44]);
    let verifier = &params[44..];
    let dk_len = if key_bits == 256 { 32 } else { 16 };
    let password_utf16: Vec<u8> = password.encode_utf16().flat_map(u16::to_le_bytes).collect();
    let dk = if hash_code == 0 {
        pbkdf2_hmac_sha256(&password_utf16, &salt, iterations, dk_len)
    } else {
        pbkdf2_hmac_sha1(&password_utf16, &salt, iterations, dk_len)
    };
    let mut verifier_input = Vec::with_capacity(dk.len() + salt.len());
    verifier_input.extend_from_slice(&dk);
    verifier_input.extend_from_slice(&salt);
    let digest = if hash_code == 0 {
        Sha256::digest(&verifier_input).to_vec()
    } else {
        Sha1::digest(&verifier_input).to_vec()
    };
    if verifier.len() != digest.len() || !bool::from(verifier.ct_eq(digest.as_slice())) {
        return Err(ConsorsOfficeError::WrongPassword);
    }
    let cipher = if key_bits == 256 {
        let mut key = [0u8; 32];
        key.copy_from_slice(&dk);
        StreamCipher::Aes256(key)
    } else {
        let mut key = [0u8; 16];
        key.copy_from_slice(&dk);
        StreamCipher::Aes128(key)
    };
    cipher.decrypt(ciphertext, &iv)
}

struct MsvcLcg {
    state: u32,
}

impl MsvcLcg {
    fn new(seed: u32) -> Self {
        Self { state: seed }
    }

    fn next_rand(&mut self) -> u32 {
        self.state = self.state.wrapping_mul(214_013).wrapping_add(2_531_011);
        (self.state >> 16) & 0x7FFF
    }
}

const DISTRIBUTION_NOTE_SEED: u32 = 0x454F_4E4D;
const DISTRIBUTION_NOTE_KEY: &[u8; 16] = b"EoNoteMetaKey16!";

/// Encrypts a note metadata payload with the HWP 5.0 distribution stream envelope
/// (`DISTRIBUTE_DOC_DATA` 256-byte masked key block + AES-128-ECB payload).
pub(crate) fn encrypt_distribution_note_meta(
    payload: &[u8],
) -> Result<Vec<u8>, ConsorsOfficeError> {
    let seed = DISTRIBUTION_NOTE_SEED;
    let mut plain_dist = [0u8; 256];
    plain_dist[0..4].copy_from_slice(&seed.to_le_bytes());
    let key_offset = 4 + ((seed & 0x0F) as usize);
    plain_dist[key_offset..key_offset + 16].copy_from_slice(DISTRIBUTION_NOTE_KEY);
    let mut rng = MsvcLcg::new(seed);
    let mut masked = plain_dist;
    let mut mask_val = 0u8;
    let mut repeat = 0usize;
    for (pos, slot) in masked.iter_mut().enumerate() {
        if repeat == 0 {
            mask_val = (rng.next_rand() & 0xFF) as u8;
            repeat = ((rng.next_rand() & 0x0F) as usize) + 1;
        }
        if pos >= 4 {
            *slot = plain_dist[pos] ^ mask_val;
        }
        repeat -= 1;
    }
    let mut out = Vec::with_capacity(260 + payload.len() + 16);
    let record_header: u32 = 28 | (256u32 << 20);
    out.extend_from_slice(&record_header.to_le_bytes());
    out.extend_from_slice(&masked);
    let cipher = Aes128::new_from_slice(DISTRIBUTION_NOTE_KEY)
        .map_err(|_| export_error("배포용 각주 메타 암호화 초기화에 실패했습니다."))?;
    let pad_len = (16 - (payload.len() % 16)) % 16;
    let mut padded = payload.to_vec();
    padded.resize(payload.len() + pad_len, 0u8);
    for chunk in padded.as_chunks::<16>().0 {
        let mut block = aes::Block::from(*chunk);
        cipher.encrypt_block(&mut block);
        out.extend_from_slice(&block);
    }
    Ok(out)
}

/// Decrypts a distribution-encrypted `EoNoteMeta` stream, validating the key block and payload.
pub(crate) fn decrypt_distribution_note_meta(raw: &[u8]) -> Result<Vec<u8>, ConsorsOfficeError> {
    if raw.len() < 260 {
        return Err(export_error("배포용 각주 메타데이터 길이가 짧습니다."));
    }
    let header = u32::from_le_bytes([raw[0], raw[1], raw[2], raw[3]]);
    let tag = header & 0x3FF;
    let size = (header >> 20) & 0xFFF;
    if tag != 28 || size != 256 {
        return Err(export_error(
            "배포용 각주 메타데이터 헤더가 올바르지 않습니다.",
        ));
    }
    let dist_data = &raw[4..260];
    let seed = u32::from_le_bytes([dist_data[0], dist_data[1], dist_data[2], dist_data[3]]);
    let mut rng = MsvcLcg::new(seed);
    let mut unmasked = [0u8; 256];
    unmasked[..4].copy_from_slice(&dist_data[..4]);
    let mut mask_val = 0u8;
    let mut repeat = 0usize;
    for pos in 0..256 {
        if repeat == 0 {
            mask_val = (rng.next_rand() & 0xFF) as u8;
            repeat = ((rng.next_rand() & 0x0F) as usize) + 1;
        }
        if pos >= 4 {
            unmasked[pos] = dist_data[pos] ^ mask_val;
        }
        repeat -= 1;
    }
    let key_offset = 4 + ((seed & 0x0F) as usize);
    let mut key = [0u8; 16];
    key.copy_from_slice(&unmasked[key_offset..key_offset + 16]);
    let cipher = Aes128::new_from_slice(&key)
        .map_err(|_| export_error("배포용 각주 메타 복호화 초기화에 실패했습니다."))?;
    let encrypted = &raw[260..];
    if encrypted.is_empty() || !encrypted.len().is_multiple_of(16) {
        return Err(export_error(
            "배포용 각주 메타 암호문 길이가 올바르지 않습니다.",
        ));
    }
    let mut out = Vec::with_capacity(encrypted.len());
    for chunk in encrypted.as_chunks::<16>().0 {
        let mut block = aes::Block::from(*chunk);
        cipher.decrypt_block(&mut block);
        out.extend_from_slice(&block);
    }
    while out.last() == Some(&0) {
        out.pop();
    }
    if out.is_empty() {
        return Err(export_error("배포용 각주 메타 복호문이 비어 있습니다."));
    }
    Ok(out)
}

/// Decrypts a password-protected HWP 5.0 CFB buffer encrypted by [`encrypt_hwp5_cfb`]
/// (`EncryptVersion = 4` + `/EncryptionInfo` PBKDF2 + AES-128/256-CBC PKCS7) into a plain HWP 5.0
/// CFB buffer readable by `rhwp::parser::parse_document`.
pub(crate) fn decrypt_hwp5_cfb(
    encrypted_cfb: &[u8],
    password: &str,
) -> Result<Vec<u8>, ConsorsOfficeError> {
    let streams = Ole2ContainerCodec::unpack(encrypted_cfb)?;
    let header = streams
        .iter()
        .find(|s| s.name.eq_ignore_ascii_case("FileHeader"))
        .ok_or_else(|| export_error("HWP 5.0 FileHeader 스트림이 없습니다."))?;
    if header.data.len() < 48 {
        return Err(export_error("HWP 5.0 FileHeader 길이가 짧습니다."));
    }
    let flags = u32::from_le_bytes(header.data[36..40].try_into().unwrap_or([0; 4]));
    if (flags & Ole2SecurityGuard::HWP5_FLAG_ENCRYPTED) == 0 {
        return Ok(encrypted_cfb.to_vec());
    }
    let encrypt_version = u32::from_le_bytes(header.data[44..48].try_into().unwrap_or([0; 4]));
    if encrypt_version != 4 {
        return Err(export_error("지원하지 않는 HWP 5.0 암호화 버전입니다."));
    }
    let params = streams
        .iter()
        .find(|s| s.name.eq_ignore_ascii_case("EncryptionInfo"))
        .map(|s| s.data.as_slice())
        .filter(|d| d.len() >= 44)
        .or_else(|| header.data.get(48..).filter(|d| d.len() >= 44))
        .ok_or_else(|| export_error("HWP 5.0 암호화 파라미터가 없습니다."))?;
    let iterations = u32::from_le_bytes(params[0..4].try_into().unwrap_or([0; 4]));
    let key_bits = u32::from_le_bytes(params[4..8].try_into().unwrap_or([0; 4]));
    let hash_code = u32::from_le_bytes(params[8..12].try_into().unwrap_or([0; 4]));
    if iterations == 0 || iterations > 1_000_000 || (key_bits != 128 && key_bits != 256) {
        return Err(export_error("HWP 5.0 암호화 파라미터가 유효하지 않습니다."));
    }
    let mut salt = [0u8; 16];
    let mut iv = [0u8; 16];
    salt.copy_from_slice(&params[12..28]);
    iv.copy_from_slice(&params[28..44]);
    let verifier = &params[44..];
    let dk_len = if key_bits == 256 { 32 } else { 16 };
    let password_utf16: Vec<u8> = password.encode_utf16().flat_map(u16::to_le_bytes).collect();
    let dk = if hash_code == 0 {
        pbkdf2_hmac_sha256(&password_utf16, &salt, iterations, dk_len)
    } else {
        pbkdf2_hmac_sha1(&password_utf16, &salt, iterations, dk_len)
    };
    let mut verifier_input = Vec::with_capacity(dk.len() + salt.len());
    verifier_input.extend_from_slice(&dk);
    verifier_input.extend_from_slice(&salt);
    let digest = if hash_code == 0 {
        Sha256::digest(&verifier_input).to_vec()
    } else {
        Sha1::digest(&verifier_input).to_vec()
    };
    if verifier.len() != digest.len() || !bool::from(verifier.ct_eq(digest.as_slice())) {
        return Err(ConsorsOfficeError::WrongPassword);
    }
    let cipher = if key_bits == 256 {
        let mut key = [0u8; 32];
        key.copy_from_slice(&dk);
        StreamCipher::Aes256(key)
    } else {
        let mut key = [0u8; 16];
        key.copy_from_slice(&dk);
        StreamCipher::Aes128(key)
    };
    let mut plain_streams: Vec<(String, Vec<u8>)> = Vec::with_capacity(streams.len());
    for stream in streams {
        let normalized = stream.name.trim_start_matches('/');
        if normalized.eq_ignore_ascii_case("EncryptionInfo") {
            continue;
        }
        if normalized.eq_ignore_ascii_case("FileHeader") {
            let mut data = stream.data;
            if data.len() < 256 {
                data.resize(256, 0);
            }
            let cleaned_flags = flags & !Ole2SecurityGuard::HWP5_FLAG_ENCRYPTED;
            data[36..40].copy_from_slice(&cleaned_flags.to_le_bytes());
            data[44..48].copy_from_slice(&0u32.to_le_bytes());
            data[48..].fill(0);
            plain_streams.push((stream.name, data));
        } else if normalized.eq_ignore_ascii_case("DocInfo")
            || normalized.starts_with("BodyText/")
            || normalized.starts_with("BinData/")
            || normalized.eq_ignore_ascii_case("EoNoteMeta")
        {
            let plain = cipher
                .decrypt(&stream.data, &iv)
                .map_err(|_| ConsorsOfficeError::WrongPassword)?;
            plain_streams.push((stream.name, plain));
        } else {
            plain_streams.push((stream.name, stream.data));
        }
    }
    Ole2ContainerCodec::pack(&plain_streams)
}

/// Decrypts an ODF 1.2 manifest-encrypted HWPX package written by [`encrypt_hwpx_package`]
/// into a plain HWPX ZIP readable by `rhwp::parser::parse_document`.
pub(crate) fn decrypt_hwpx_package(
    encrypted_zip: &[u8],
    password: &str,
) -> Result<Vec<u8>, ConsorsOfficeError> {
    let policy = ZipSecurityPolicy {
        max_compression_ratio: f64::INFINITY,
        ..ZipSecurityPolicy::default()
    };
    let entries = ZipArchiveCodec::unpack(encrypted_zip, &policy)?;
    let manifest_entry = entries
        .iter()
        .find(|e| {
            e.path
                .trim_start_matches('/')
                .eq_ignore_ascii_case("META-INF/manifest.xml")
        })
        .ok_or_else(|| export_error("암호화 HWPX manifest.xml이 없습니다."))?;
    let manifest_str = std::str::from_utf8(&manifest_entry.data)
        .map_err(|_| export_error("HWPX manifest.xml이 올바른 UTF-8이 아닙니다."))?;
    let parsed = parse_odf_manifest_entries(manifest_str)?;
    if parsed.is_empty() {
        return Ok(encrypted_zip.to_vec());
    }
    let b64 = base64::engine::general_purpose::STANDARD;
    let mut plain_entries: Vec<(String, Vec<u8>)> = Vec::with_capacity(entries.len());
    for entry in entries {
        if entry
            .path
            .trim_start_matches('/')
            .eq_ignore_ascii_case("META-INF/manifest.xml")
        {
            continue;
        }
        let Some(meta) = parsed.get(&entry.path) else {
            plain_entries.push((entry.path, entry.data));
            continue;
        };
        let iv_vec = b64
            .decode(&meta.iv_b64)
            .map_err(|_| export_error("HWPX IV base64 오류"))?;
        let salt_vec = b64
            .decode(&meta.salt_b64)
            .map_err(|_| export_error("HWPX salt base64 오류"))?;
        let expected_cksum = b64
            .decode(&meta.checksum_b64)
            .map_err(|_| export_error("HWPX checksum base64 오류"))?;
        if iv_vec.len() != 16
            || salt_vec.is_empty()
            || meta.iterations == 0
            || meta.iterations > 1_000_000
        {
            return Err(export_error("HWPX 암호화 파라미터 오류"));
        }
        let mut iv = [0u8; 16];
        iv.copy_from_slice(&iv_vec);
        let use_sha1 = meta.start_key_uri.to_ascii_lowercase().contains("sha1");
        let start_key = if use_sha1 {
            Sha1::digest(password.as_bytes()).to_vec()
        } else {
            Sha256::digest(password.as_bytes()).to_vec()
        };
        let cipher_lower = meta.cipher_uri.to_ascii_lowercase();
        let key_len = if cipher_lower.contains("aes128") || cipher_lower.contains("aes-128") {
            16
        } else if cipher_lower.contains("aes256") || cipher_lower.contains("aes-256") {
            32
        } else {
            return Err(ConsorsOfficeError::CorruptedContainer(format!(
                "지원하지 않는 HWPX 암호화 알고리즘입니다: {}",
                meta.cipher_uri
            )));
        };
        let prf_sha1 = meta.prf_uri.to_ascii_lowercase().contains("sha1");
        let key = if prf_sha1 {
            pbkdf2_hmac_sha1(&start_key, &salt_vec, meta.iterations, key_len)
        } else {
            pbkdf2_hmac_sha256(&start_key, &salt_vec, meta.iterations, key_len)
        };
        let cipher = if key_len == 32 {
            let mut k = [0u8; 32];
            k.copy_from_slice(&key);
            StreamCipher::Aes256(k)
        } else {
            let mut k = [0u8; 16];
            k.copy_from_slice(&key);
            StreamCipher::Aes128(k)
        };
        let pre_encrypt = cipher
            .decrypt(&entry.data, &iv)
            .map_err(|_| ConsorsOfficeError::WrongPassword)?;
        let actual_cksum = if meta.checksum_type.to_ascii_lowercase().contains("sha1") {
            Sha1::digest(&pre_encrypt[..pre_encrypt.len().min(1024)]).to_vec()
        } else {
            Sha256::digest(&pre_encrypt[..pre_encrypt.len().min(1024)]).to_vec()
        };
        if actual_cksum.len() != expected_cksum.len()
            || !bool::from(actual_cksum.as_slice().ct_eq(expected_cksum.as_slice()))
        {
            return Err(ConsorsOfficeError::WrongPassword);
        }
        let plain = if meta.compressed {
            crate::deflate::inflate_raw(&pre_encrypt, super::MAX_HWP_ENTRY_BYTES).map_err(
                |err| match err {
                    ConsorsOfficeError::ResourceBudgetExceeded(_) => err,
                    _ => ConsorsOfficeError::WrongPassword,
                },
            )?
        } else {
            pre_encrypt
        };
        plain_entries.push((entry.path, plain));
    }
    ZipArchiveCodec::pack_compressed(&plain_entries)
}

struct ParsedOdfEntry {
    cipher_uri: String,
    iv_b64: String,
    salt_b64: String,
    iterations: u32,
    start_key_uri: String,
    prf_uri: String,
    checksum_type: String,
    checksum_b64: String,
    compressed: bool,
}

fn parse_odf_manifest_entries(
    xml: &str,
) -> Result<std::collections::HashMap<String, ParsedOdfEntry>, ConsorsOfficeError> {
    use crate::xml_stream::{local_name, unescape_cow, XmlEvent, XmlReader};

    let mut out = std::collections::HashMap::new();
    let mut current_path: Option<String> = None;
    let mut current: Option<ParsedOdfEntry> = None;
    for ev in XmlReader::new(xml) {
        match ev? {
            XmlEvent::Start { name, attrs } => {
                let attr_val = |want: &str| -> Option<String> {
                    for (k, v) in attrs.iter_raw() {
                        if local_name(k) == want {
                            return Some(unescape_cow(v).into_owned());
                        }
                    }
                    None
                };
                match local_name(name) {
                    "file-entry" => {
                        current_path = attr_val("full-path");
                        current = None;
                    }
                    "encryption-data" => {
                        current = Some(ParsedOdfEntry {
                            cipher_uri: String::new(),
                            iv_b64: String::new(),
                            salt_b64: String::new(),
                            iterations: 1024,
                            start_key_uri: URI_SHA256.to_string(),
                            prf_uri: URI_HMAC_SHA256.to_string(),
                            checksum_type: attr_val("checksum-type")
                                .unwrap_or_else(|| URI_CHECKSUM_SHA256_1K.to_string()),
                            checksum_b64: attr_val("checksum").unwrap_or_default(),
                            compressed: attr_val("compressed")
                                .map(|v| v != "false")
                                .unwrap_or(true),
                        });
                    }
                    "algorithm" => {
                        if let Some(c) = current.as_mut() {
                            if let Some(v) = attr_val("algorithm-name") {
                                c.cipher_uri = v;
                            }
                            if let Some(v) = attr_val("initialisation-vector") {
                                c.iv_b64 = v;
                            }
                        }
                    }
                    "start-key-generation" => {
                        if let Some(c) = current.as_mut() {
                            if let Some(v) = attr_val("start-key-generation-name") {
                                c.start_key_uri = v;
                            }
                        }
                    }
                    "key-derivation" => {
                        if let Some(c) = current.as_mut() {
                            if let Some(v) = attr_val("prf") {
                                c.prf_uri = v;
                            }
                            if let Some(v) = attr_val("salt") {
                                c.salt_b64 = v;
                            }
                            if let Some(v) = attr_val("iteration-count") {
                                if let Ok(n) = v.parse::<u32>() {
                                    c.iterations = n;
                                }
                            }
                        }
                    }
                    _ => {}
                }
            }
            XmlEvent::End(name) => {
                if local_name(name) == "file-entry" {
                    if let (Some(path), Some(meta)) = (current_path.take(), current.take()) {
                        out.insert(path, meta);
                    }
                }
            }
            XmlEvent::Text(_) => {}
        }
    }
    Ok(out)
}

/// Converts a plain HWP 5.0 CFB buffer into a distribution (view-only) HWP 5.0 container:
/// sets `HWP5_FLAG_DISTRIBUTION` in `/FileHeader`, moves every `/BodyText/Section*` stream to
/// `/ViewText/Section*`, and wraps each section payload in the standard `DISTRIBUTE_DOC_DATA`
/// (tag 28, 256-byte MSVC-LCG-masked key block) + AES-128-ECB envelope that
/// `rhwp::parser::crypto::decrypt_viewtext_section` opens cleanly without a password.
pub(crate) fn encrypt_hwp5_distribution_cfb(
    plain_cfb: &[u8],
) -> Result<Vec<u8>, ConsorsOfficeError> {
    let streams = Ole2ContainerCodec::unpack(plain_cfb)?;
    let mut out: Vec<(String, Vec<u8>)> = Vec::with_capacity(streams.len());
    for stream in streams {
        let normalized = stream.name.trim_start_matches('/');
        if normalized.eq_ignore_ascii_case("FileHeader") {
            let mut data = stream.data;
            if data.len() < 256 {
                data.resize(256, 0);
            }
            let mut flags = u32::from_le_bytes([data[36], data[37], data[38], data[39]]);
            flags |= Ole2SecurityGuard::HWP5_FLAG_DISTRIBUTION;
            data[36..40].copy_from_slice(&flags.to_le_bytes());
            out.push((stream.name, data));
        } else if let Some(section_suffix) = normalized.strip_prefix("BodyText/") {
            let wrapped = encrypt_distribution_note_meta(&stream.data)?;
            out.push((format!("ViewText/{section_suffix}"), wrapped));
        } else {
            out.push((stream.name, stream.data));
        }
    }
    Ole2ContainerCodec::pack(&out)
}
