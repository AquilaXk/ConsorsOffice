//! Document identity generator: `Metadata/Properties.plist` (`bplist00`) and
//! `Metadata/DocumentIdentifier`.
//!
//! Each written package receives fresh uppercase RFC 4122 version-4 UUIDs and a self-contained
//! binary property list with the ten standard package identity keys.

use std::collections::hash_map::RandomState;
use std::hash::{BuildHasher, Hasher};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

use crate::ConsorsOfficeError;

/// Package format version recorded in `Metadata/Properties.plist`.
const FILE_FORMAT_VERSION: &str = "26.3.1";

/// Maximum dictionary entries representable with 1-byte object references (`1 + 2 * 127 = 255`).
const MAX_PLIST_ENTRIES: usize = 127;

const HEX_UPPER: &[u8; 16] = crate::hex_codec::HEX_UPPER;

static ENTROPY_COUNTER: AtomicU64 = AtomicU64::new(0);

/// Local SplitMix64 generator seeded once per identity batch from process clock, counter, and
/// `RandomState`. Identity UUIDs require uniqueness across writes rather than cryptographic secrecy.
struct EntropyPool {
    state: u64,
}

impl EntropyPool {
    fn seeded() -> Self {
        let mut hasher = RandomState::new().build_hasher();
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_or(0, |d| d.as_nanos());
        hasher.write_u128(nanos);
        hasher.write_u64(ENTROPY_COUNTER.fetch_add(1, Ordering::Relaxed));
        hasher.write_u32(std::process::id());
        Self {
            state: hasher.finish(),
        }
    }

    fn next_u64(&mut self) -> u64 {
        self.state = self.state.wrapping_add(0x9E37_79B9_7F4A_7C15);
        let mut z = self.state;
        z = (z ^ (z >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
        z ^ (z >> 31)
    }

    fn next_uuid(&mut self) -> String {
        let mut raw = [0u8; 16];
        raw[..8].copy_from_slice(&self.next_u64().to_le_bytes());
        raw[8..].copy_from_slice(&self.next_u64().to_le_bytes());
        raw[6] = (raw[6] & 0x0F) | 0x40;
        raw[8] = (raw[8] & 0x3F) | 0x80;
        format_uuid_upper(raw)
    }
}

fn format_uuid_upper(raw: [u8; 16]) -> String {
    let mut buf = [0u8; 36];
    let mut pos = 0usize;
    for (idx, byte) in raw.into_iter().enumerate() {
        if matches!(idx, 4 | 6 | 8 | 10) {
            buf[pos] = b'-';
            pos += 1;
        }
        buf[pos] = HEX_UPPER[usize::from(byte >> 4)];
        buf[pos + 1] = HEX_UPPER[usize::from(byte & 0x0F)];
        pos += 2;
    }
    // Every byte written into `buf` is ASCII hex or `'-'`.
    String::from_utf8(buf.to_vec()).unwrap_or_default()
}

/// Generates a single uppercase hyphenated version-4 UUID.
pub(super) fn uuid() -> String {
    EntropyPool::seeded().next_uuid()
}

/// Flat dictionary value supported by [`BplistWriter`].
#[derive(Clone, Copy)]
enum PlistValue<'a> {
    Ascii(&'a str),
    Bool(bool),
}

/// Minimal `bplist00` writer for flat string-to-string/bool dictionaries with runtime bounds checks.
struct BplistWriter {
    body: Vec<u8>,
    offsets: Vec<usize>,
}

impl BplistWriter {
    fn encode_dict(entries: &[(&str, PlistValue<'_>)]) -> Result<Vec<u8>, ConsorsOfficeError> {
        if entries.len() > MAX_PLIST_ENTRIES {
            return Err(ConsorsOfficeError::CorruptedContainer(
                "Pages 쓰기: 속성 목록 항목 수가 한도를 넘었습니다".into(),
            ));
        }
        let object_count = 1 + entries.len() * 2;
        let mut writer = Self {
            body: Vec::with_capacity(entries.len() * 48 + 32),
            offsets: Vec::with_capacity(object_count),
        };

        // Object 0: root dictionary referencing keys `1..=N` and values `(N+1)..=2N`.
        writer.offsets.push(8);
        Self::push_marker(&mut writer.body, 0x0D, entries.len())?;
        for idx in 0..entries.len() {
            writer.body.push((1 + idx) as u8);
        }
        for idx in 0..entries.len() {
            writer.body.push((1 + entries.len() + idx) as u8);
        }

        for (key, _) in entries {
            writer.push_ascii(key)?;
        }
        for (_, val) in entries {
            match val {
                PlistValue::Ascii(text) => writer.push_ascii(text)?,
                PlistValue::Bool(flag) => {
                    writer.offsets.push(8 + writer.body.len());
                    writer.body.push(if *flag { 0x09 } else { 0x08 });
                }
            }
        }
        writer.finish(object_count)
    }

    fn push_marker(out: &mut Vec<u8>, kind: u8, count: usize) -> Result<(), ConsorsOfficeError> {
        if count < 15 {
            out.push((kind << 4) | count as u8);
            return Ok(());
        }
        out.push((kind << 4) | 0x0F);
        if let Ok(byte) = u8::try_from(count) {
            out.extend_from_slice(&[0x10, byte]);
            Ok(())
        } else if let Ok(short) = u16::try_from(count) {
            out.push(0x11);
            out.extend_from_slice(&short.to_be_bytes());
            Ok(())
        } else {
            Err(ConsorsOfficeError::CorruptedContainer(
                "Pages 쓰기: 속성 문자열 길이가 한도를 넘었습니다".into(),
            ))
        }
    }

    fn push_ascii(&mut self, text: &str) -> Result<(), ConsorsOfficeError> {
        if !text.is_ascii() {
            return Err(ConsorsOfficeError::CorruptedContainer(
                "Pages 쓰기: 속성 목록에 비ASCII 문자열이 포함되었습니다".into(),
            ));
        }
        self.offsets.push(8 + self.body.len());
        Self::push_marker(&mut self.body, 0x05, text.len())?;
        self.body.extend_from_slice(text.as_bytes());
        Ok(())
    }

    fn finish(self, object_count: usize) -> Result<Vec<u8>, ConsorsOfficeError> {
        let table_at = 8usize.checked_add(self.body.len()).ok_or_else(|| {
            ConsorsOfficeError::CorruptedContainer("Pages 쓰기: 속성 목록 오프셋 오버플로".into())
        })?;
        let offset_size: usize = if table_at <= usize::from(u8::MAX) {
            1
        } else if table_at <= usize::from(u16::MAX) {
            2
        } else if u32::try_from(table_at).is_ok() {
            4
        } else {
            return Err(ConsorsOfficeError::CorruptedContainer(
                "Pages 쓰기: 속성 목록 크기가 한도를 넘었습니다".into(),
            ));
        };

        let mut out = Vec::with_capacity(table_at + object_count * offset_size + 32);
        out.extend_from_slice(b"bplist00");
        out.extend_from_slice(&self.body);
        for offset in self.offsets {
            match offset_size {
                1 => out.push(offset as u8),
                2 => out.extend_from_slice(&(offset as u16).to_be_bytes()),
                4 => out.extend_from_slice(&(offset as u32).to_be_bytes()),
                _ => unreachable!(),
            }
        }
        out.extend_from_slice(&[0u8; 6]);
        out.push(offset_size as u8);
        out.push(1); // 1-byte object reference size
        out.extend_from_slice(&(object_count as u64).to_be_bytes());
        out.extend_from_slice(&0u64.to_be_bytes()); // root object index 0
        out.extend_from_slice(&(table_at as u64).to_be_bytes());
        Ok(out)
    }
}

/// Builds `(Metadata/Properties.plist, Metadata/DocumentIdentifier)` for a new Pages package
/// using a single entropy seed.
pub(super) fn properties() -> Result<(Vec<u8>, Vec<u8>), ConsorsOfficeError> {
    let mut rng = EntropyPool::seeded();
    let document = rng.next_uuid();
    let version = rng.next_uuid();
    let private = rng.next_uuid();
    let revision = format!("0::{version}");
    let plist = BplistWriter::encode_dict(&[
        ("documentUUID", PlistValue::Ascii(&document)),
        ("shareUUID", PlistValue::Ascii(&document)),
        ("stableDocumentUUID", PlistValue::Ascii(&document)),
        ("privateUUID", PlistValue::Ascii(&private)),
        ("versionUUID", PlistValue::Ascii(&version)),
        ("revision", PlistValue::Ascii(&revision)),
        ("fileFormatVersion", PlistValue::Ascii(FILE_FORMAT_VERSION)),
        ("isMultiPage", PlistValue::Bool(false)),
        ("hasExternalReferenceOrMissingData", PlistValue::Bool(false)),
        ("hasUnmaterializedRemoteData", PlistValue::Bool(false)),
    ])?;
    Ok((plist, document.into_bytes()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn uuids_are_uppercase_v4_and_distinct() {
        let (a, b) = (uuid(), uuid());
        assert_ne!(a, b);
        assert_eq!(a.len(), 36);
        assert_eq!(a.as_bytes()[14], b'4');
        assert!(matches!(a.as_bytes()[19], b'8' | b'9' | b'A' | b'B'));
    }

    #[test]
    fn properties_plist_has_valid_bplist00_trailer() {
        let (plist, identifier) = properties().unwrap();
        assert_eq!(identifier.len(), 36);
        let trailer = &plist[plist.len() - 32..];
        let objects = u64::from_be_bytes(trailer[8..16].try_into().unwrap()) as usize;
        let table_at = u64::from_be_bytes(trailer[24..32].try_into().unwrap()) as usize;
        let offset_size = usize::from(trailer[6]);
        assert_eq!(objects, 21);
        assert_eq!(plist.len(), table_at + objects * offset_size + 32);
        assert_eq!(&plist[..8], b"bplist00");
        assert_eq!(plist[8], 0xDA);
    }

    #[test]
    fn bplist_writer_rejects_excess_entries_and_non_ascii_at_runtime() {
        let too_many: Vec<(&str, PlistValue<'_>)> = (0..=MAX_PLIST_ENTRIES)
            .map(|_| ("k", PlistValue::Bool(false)))
            .collect();
        assert!(BplistWriter::encode_dict(&too_many).is_err());
        assert!(BplistWriter::encode_dict(&[("k", PlistValue::Ascii("한글"))]).is_err());
    }
}
