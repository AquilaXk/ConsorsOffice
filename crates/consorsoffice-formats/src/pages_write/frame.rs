//! IWA archive record stream framing and literal-only Snappy chunk encoder.
//!
//! Each `.iwa` stream is split into chunks of at most 64 KiB of uncompressed bytes. Every chunk
//! carries a 4-byte framing header (`0x00` followed by a 24-bit little-endian compressed length)
//! and one raw Snappy block written as a single literal element. Inside the concatenated stream,
//! each archive object consists of a varint-prefixed `TSP.ArchiveInfo` header followed immediately
//! by its protobuf message payload.

use super::wire::{encode, msg, packed, varint, varint_len, write_varint};
use crate::ConsorsOfficeError;

/// Maximum uncompressed byte length of a single `.iwa` Snappy chunk.
const BLOCK_BYTES: usize = 64 * 1024;

/// Maximum 24-bit chunk payload length encodable in the IWA 4-byte frame header.
const MAX_CHUNK_LEN: u32 = 1 << 24;

/// `MessageInfo.version` emitted on every archive object.
const MESSAGE_VERSION: [u64; 3] = [1, 0, 5];

/// Serialized archive object ready to be written to a component stream.
pub(super) struct Record {
    pub id: u64,
    pub type_id: u32,
    pub payload: Vec<u8>,
    /// Strongly referenced object identifiers (`MessageInfo.object_references`), sorted ascending.
    pub owned: Vec<u64>,
}

/// Serializes `records` into an uncompressed IWA archive record stream.
pub(super) fn stream<'a>(records: impl IntoIterator<Item = &'a Record>) -> Vec<u8> {
    let mut out = Vec::new();
    for record in records {
        let mut msg_info = vec![
            varint(1, u64::from(record.type_id)),
            packed(2, &MESSAGE_VERSION),
            varint(3, record.payload.len() as u64),
        ];
        if !record.owned.is_empty() {
            msg_info.push(packed(5, &record.owned));
        }
        let header = encode(&[varint(1, record.id), msg(2, msg_info)]);
        write_varint(&mut out, header.len() as u64);
        out.extend_from_slice(&header);
        out.extend_from_slice(&record.payload);
    }
    out
}

/// Returns the encoded byte size of a single-literal Snappy block for `data_len` bytes.
fn literal_block_len(data_len: usize) -> usize {
    let n = data_len - 1;
    let tag_bytes = if n < 60 {
        1
    } else if n < (1 << 8) {
        2
    } else {
        3
    };
    varint_len(data_len as u64) + tag_bytes + data_len
}

/// Appends `data` (1..=[`BLOCK_BYTES`]) encoded as a raw single-literal Snappy block to `out`.
fn write_literal_block(data: &[u8], out: &mut Vec<u8>) {
    write_varint(out, data.len() as u64);
    let n = data.len() - 1;
    if n < 60 {
        out.push((n as u8) << 2);
    } else if n < (1 << 8) {
        out.push(60 << 2);
        out.push(n as u8);
    } else {
        out.push(61 << 2);
        out.extend_from_slice(&(n as u16).to_le_bytes());
    }
    out.extend_from_slice(data);
}

/// Encodes an uncompressed record `stream` into framed `.iwa` Snappy chunks (at most 64 KiB each).
pub(super) fn chunks(stream: &[u8]) -> Result<Vec<u8>, ConsorsOfficeError> {
    let chunk_count = stream.len().div_ceil(BLOCK_BYTES);
    let mut out = Vec::with_capacity(stream.len() + chunk_count * 12);
    for piece in stream.chunks(BLOCK_BYTES) {
        let block_len = literal_block_len(piece.len());
        let len_u32 = u32::try_from(block_len)
            .ok()
            .filter(|&len| len < MAX_CHUNK_LEN)
            .ok_or_else(|| {
                ConsorsOfficeError::CorruptedContainer("Pages 쓰기: 청크 길이 초과".into())
            })?;
        out.push(0x00);
        out.extend_from_slice(&len_u32.to_le_bytes()[..3]);
        write_literal_block(piece, &mut out);
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::pages_iwa::{decompress_iwa, snappy_decompress};

    #[test]
    fn literal_block_covers_all_three_snappy_length_encodings() {
        for len in [1usize, 59, 60, 61, 255, 256, 257, BLOCK_BYTES] {
            let data: Vec<u8> = (0..len).map(|i| (i % 251) as u8).collect();
            let mut block = Vec::with_capacity(literal_block_len(len));
            write_literal_block(&data, &mut block);
            assert_eq!(block.len(), literal_block_len(len));
            assert_eq!(
                snappy_decompress(&block, BLOCK_BYTES).unwrap(),
                data,
                "length {len}"
            );
        }
    }

    #[test]
    fn chunks_frame_64_kib_blocks_and_roundtrip() {
        let data: Vec<u8> = (0..BLOCK_BYTES * 2 + 5)
            .map(|i| ((i * 7) % 256) as u8)
            .collect();
        let file = chunks(&data).unwrap();
        let mut budget = usize::MAX;
        assert_eq!(decompress_iwa(&file, &mut budget).unwrap(), data);
        assert_eq!(file[0], 0x00);
    }
}
