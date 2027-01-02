//! Bounded chunked media streaming reader for large slide media parts (>8 MiB up to 64 MiB)
//! (`PD-404` / `PD-546` / `PD-262`).
//!
//! Reuse decision (구현 원칙 3단계):
//! 1. Workspace `zip` intentionally disables compression features so all decompression runs under
//!    our Fail-Closed budget guards.
//! 2. Reuses `zip_guard::open_guarded`, `ZipSecurityGuard::validate_archive`, `miniz_oxide`
//!    streaming `DecompressorOxide`, and `MediaFormat::matches_header`.
//! 3. Clean-room bounded chunked media stream reader (0 ported third-party lines).
//!
//! Inline [`crate::MediaClip`] limits (`MAX_MEDIA_CLIP_BYTES` = 8 MiB,
//! `MAX_SLIDE_TOTAL_MEDIA_BYTES` = 10 MiB) stay unchanged for in-memory model/IPC round-trips.
//! [`SlideMediaStream`] lets callers safely stream larger embedded media parts (up to
//! [`MAX_STREAM_MEDIA_BYTES`] = 64 MiB, matching `PD-546`) in bounded chunks without ever
//! allocating the full uncompressed payload in RAM.

use std::io::{Cursor, Read, Seek, SeekFrom};

use miniz_oxide::inflate::core::{
    decompress, inflate_flags, DecompressorOxide, TINFL_LZ_DICT_SIZE,
};
use miniz_oxide::inflate::TINFLStatus;
use zip::CompressionMethod;

use super::{
    consorsoffice_slide_zip_policy, MAX_SLIDE_COMPRESSION_RATIO, MAX_SLIDE_ENTRY_BYTES,
    MAX_SLIDE_ZIP_ENTRIES,
};
use crate::rich_slide_media::{MediaFormat, MediaKind, MAX_MEDIA_CLIP_BYTES};
use crate::zip_guard::{open_guarded, OpenLimits};
use crate::{ConsorsOfficeError, ZipEntryDescriptor, ZipSecurityGuard};

const MIB: usize = 1024 * 1024;
/// Maximum single media part size readable via [`SlideMediaStream`] (64 MiB, aligned with PD-546).
pub const MAX_STREAM_MEDIA_BYTES: usize = MAX_SLIDE_ENTRY_BYTES;
/// Maximum presentation archive size accepted by [`SlideMediaStream`] (64 MiB, aligned with PD-546).
pub const MAX_STREAM_ARCHIVE_BYTES: u64 = 64 * (MIB as u64);
/// Default chunk size for caller convenience (256 KiB).
pub const DEFAULT_MEDIA_STREAM_CHUNK_BYTES: usize = 256 * 1024;
/// Hard ceiling on bytes returned by a single [`SlideMediaStream::read_chunk`] call (2 MiB).
pub const MAX_MEDIA_STREAM_CHUNK_BYTES: usize = 2 * MIB;
/// Maximum allowed uncompressed-to-compressed ratio on deflated streams (100:1, PD-262).
pub const MAX_STREAM_COMPRESSION_RATIO: u64 = MAX_SLIDE_COMPRESSION_RATIO as u64;
/// Minimum decompressed bytes before enforcing compression ratio guard (matches `ZipSecurityGuard`).
const RATIO_CHECK_MIN_BYTES: u64 = 64 * 1024;
/// Scratch buffer size for streaming raw compressed reads (32 KiB).
const STREAM_IN_BUF_BYTES: usize = 32 * 1024;
/// Header probe window for magic-byte verification (64 bytes covers ftyp/RIFF/ID3/QuickTime).
const HEADER_PROBE_BYTES: usize = 64;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum StreamCompression {
    Stored,
    Deflated,
}

/// Validated metadata for a streamable slide media part inside a PPTX or ODP package.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SlideMediaStreamMeta {
    pub part_path: String,
    pub format: MediaFormat,
    pub kind: MediaKind,
    pub mime: &'static str,
    pub total_bytes: u64,
    pub compressed_bytes: u64,
    /// `true` when `total_bytes > MAX_MEDIA_CLIP_BYTES` (8 MiB inline ceiling).
    pub is_large_media: bool,
}

/// One bounded chunk returned by [`SlideMediaStream::read_chunk`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MediaStreamChunk {
    pub offset: u64,
    pub total_bytes: u64,
    pub data: Vec<u8>,
    pub eof: bool,
}

/// Bounded chunked reader for an embedded media part inside a PPTX or ODP ZIP container.
pub struct SlideMediaStream<R> {
    reader: R,
    meta: SlideMediaStreamMeta,
    compression: StreamCompression,
    data_start: u64,
}

impl SlideMediaStream<Cursor<&[u8]>> {
    /// Opens a media part from an in-memory PPTX/ODP byte slice with full PD-262/PD-546 guards.
    pub fn open_from_bytes<'a>(
        archive_bytes: &'a [u8],
        part_path: &str,
    ) -> Result<SlideMediaStream<Cursor<&'a [u8]>>, ConsorsOfficeError> {
        SlideMediaStream::open(Cursor::new(archive_bytes), part_path)
    }
}

impl<R: Read + Seek> SlideMediaStream<R> {
    /// Opens and validates `part_path` inside a PPTX/ODP container without loading the full media
    /// payload into memory.
    pub fn open(mut reader: R, part_path: &str) -> Result<Self, ConsorsOfficeError> {
        let format = validate_media_part_path(part_path)?;
        let archive_len = reader.seek(SeekFrom::End(0)).map_err(io_corrupt)?;
        if archive_len > MAX_STREAM_ARCHIVE_BYTES {
            return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
                "슬라이드 미디어 스트리밍 패키지 크기({archive_len} B)가 상한({MAX_STREAM_ARCHIVE_BYTES} B)을 초과했습니다."
            )));
        }
        reader.seek(SeekFrom::Start(0)).map_err(io_corrupt)?;

        let policy = consorsoffice_slide_zip_policy();
        let mut opened = open_guarded(
            reader,
            OpenLimits {
                max_entries: MAX_SLIDE_ZIP_ENTRIES,
                max_directory_bytes: MAX_STREAM_ARCHIVE_BYTES,
            },
        )?;

        if opened.archive.len() != opened.total_entries {
            return Err(ConsorsOfficeError::SecurityViolation(
                "중복되거나 충돌하는 ZIP 엔트리 경로가 감지되었습니다.".to_string(),
            ));
        }

        let mut descriptors = Vec::with_capacity(opened.archive.len().min(4096));
        let mut target_info: Option<(StreamCompression, u64, u64, u64)> = None;

        for idx in 0..opened.archive.len() {
            let file = opened.archive.by_index_raw(idx).map_err(|e| {
                ConsorsOfficeError::CorruptedContainer(format!("ZIP 읽기 오류: {e}"))
            })?;
            let path = std::str::from_utf8(file.name_raw()).map_err(|_| {
                ConsorsOfficeError::InvalidUtf8(
                    "ZIP 엔트리 경로가 유효한 UTF-8이 아닙니다.".to_string(),
                )
            })?;
            descriptors.push(ZipEntryDescriptor::new(
                path.to_string(),
                file.compressed_size(),
                file.size(),
                file.encrypted(),
            ));

            if path == part_path {
                if file.encrypted() {
                    return Err(ConsorsOfficeError::SecurityViolation(
                        "암호화된 슬라이드 미디어 엔트리는 스트리밍할 수 없습니다.".to_string(),
                    ));
                }
                let compression = match file.compression() {
                    CompressionMethod::Stored => StreamCompression::Stored,
                    CompressionMethod::Deflated => StreamCompression::Deflated,
                    other => {
                        eprintln!("slide media unsupported compression: {other:?}");
                        return Err(ConsorsOfficeError::CorruptedContainer(
                            "지원하지 않는 슬라이드 미디어 압축 방식입니다.".to_string(),
                        ));
                    }
                };
                let data_start = file.data_start().ok_or_else(|| {
                    ConsorsOfficeError::CorruptedContainer(
                        "슬라이드 미디어 ZIP 엔트리 데이터 시작 오프셋을 찾을 수 없습니다."
                            .to_string(),
                    )
                })?;
                let comp_size = file.compressed_size();
                let uncomp_size = file.size();
                if data_start.saturating_add(comp_size) > archive_len {
                    return Err(ConsorsOfficeError::CorruptedContainer(
                        "슬라이드 미디어 ZIP 엔트리 범위가 아카이브 크기를 초과합니다.".to_string(),
                    ));
                }
                target_info = Some((compression, data_start, comp_size, uncomp_size));
            }
        }

        // Enforce full PD-262 archive invariants (entry cap, total cap, path traversal, bomb ratio).
        ZipSecurityGuard::validate_archive(&descriptors, &policy)?;

        let (compression, data_start, compressed_bytes, total_bytes) =
            target_info.ok_or_else(|| {
                ConsorsOfficeError::InvalidArgument(format!(
                    "슬라이드 패키지에서 미디어 파트 '{part_path}'를 찾을 수 없습니다."
                ))
            })?;

        if total_bytes > MAX_STREAM_MEDIA_BYTES as u64 {
            return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
                "슬라이드 미디어 파트 크기({total_bytes} B)가 스트리밍 상한({MAX_STREAM_MEDIA_BYTES} B)을 초과했습니다."
            )));
        }
        if compression == StreamCompression::Stored && compressed_bytes != total_bytes {
            return Err(ConsorsOfficeError::CorruptedContainer(
                "비압축(Stored) 슬라이드 미디어의 압축/원본 크기가 일치하지 않습니다.".to_string(),
            ));
        }
        check_compression_ratio(compressed_bytes, total_bytes)?;

        let meta = SlideMediaStreamMeta {
            part_path: part_path.to_string(),
            format,
            kind: format.kind(),
            mime: format.mime(),
            total_bytes,
            compressed_bytes,
            is_large_media: total_bytes > MAX_MEDIA_CLIP_BYTES as u64,
        };

        let guarded_reader = opened.archive.into_inner();
        let inner_reader = guarded_reader.into_inner();

        let mut stream = Self {
            reader: inner_reader,
            meta,
            compression,
            data_start,
        };

        // Fail-Closed magic-header verification before exposing any media bytes.
        let probe_len = (total_bytes as usize).min(HEADER_PROBE_BYTES);
        let probe = stream.read_chunk(0, probe_len.max(1))?;
        if !format.matches_header(&probe.data, total_bytes) {
            return Err(ConsorsOfficeError::InvalidArgument(format!(
                "슬라이드 미디어 파트 '{part_path}'의 헤더가 {} 형식과 일치하지 않습니다.",
                format.extension()
            )));
        }

        Ok(stream)
    }

    pub fn metadata(&self) -> &SlideMediaStreamMeta {
        &self.meta
    }

    /// Reads up to `max_len` bytes starting at `offset` within bounded memory.
    ///
    /// Fails closed on `max_len == 0`, `max_len > MAX_MEDIA_STREAM_CHUNK_BYTES`,
    /// `offset > total_bytes`, truncated streams, or live ZIP bomb inflation past budget/ratio.
    pub fn read_chunk(
        &mut self,
        offset: u64,
        max_len: usize,
    ) -> Result<MediaStreamChunk, ConsorsOfficeError> {
        if max_len == 0 || max_len > MAX_MEDIA_STREAM_CHUNK_BYTES {
            return Err(ConsorsOfficeError::InvalidArgument(format!(
                "미디어 스트림 청크 크기({max_len} B)는 1..={MAX_MEDIA_STREAM_CHUNK_BYTES} B 범위여야 합니다."
            )));
        }
        if offset > self.meta.total_bytes {
            return Err(ConsorsOfficeError::InvalidArgument(format!(
                "미디어 스트림 오프셋({offset})이 파일 길이({})를 초과했습니다.",
                self.meta.total_bytes
            )));
        }
        if offset == self.meta.total_bytes {
            return Ok(MediaStreamChunk {
                offset,
                total_bytes: self.meta.total_bytes,
                data: Vec::new(),
                eof: true,
            });
        }

        let remaining = self.meta.total_bytes - offset;
        let to_read = (max_len as u64).min(remaining) as usize;

        let data = match self.compression {
            StreamCompression::Stored => self.read_stored_range(offset, to_read)?,
            StreamCompression::Deflated => self.read_deflated_range(offset, to_read)?,
        };

        let next_pos = offset.saturating_add(data.len() as u64);
        Ok(MediaStreamChunk {
            offset,
            total_bytes: self.meta.total_bytes,
            data,
            eof: next_pos >= self.meta.total_bytes,
        })
    }

    fn read_stored_range(
        &mut self,
        offset: u64,
        to_read: usize,
    ) -> Result<Vec<u8>, ConsorsOfficeError> {
        let abs = self.data_start.checked_add(offset).ok_or_else(|| {
            ConsorsOfficeError::InvalidArgument(
                "미디어 오프셋 계산이 범위를 초과했습니다.".to_string(),
            )
        })?;
        self.reader.seek(SeekFrom::Start(abs)).map_err(io_corrupt)?;
        let mut buf = vec![0u8; to_read];
        self.reader.read_exact(&mut buf).map_err(io_corrupt)?;
        Ok(buf)
    }

    /// Streams raw DEFLATE bytes through a fixed 32 KiB wrapping ring buffer, enforcing live
    /// uncompressed byte and compression ratio ceilings on every produced slice.
    fn read_deflated_range(
        &mut self,
        offset: u64,
        to_read: usize,
    ) -> Result<Vec<u8>, ConsorsOfficeError> {
        self.reader
            .seek(SeekFrom::Start(self.data_start))
            .map_err(io_corrupt)?;

        let mut decompressor = Box::<DecompressorOxide>::default();
        let mut in_buf = vec![0u8; STREAM_IN_BUF_BYTES];
        let mut ring = vec![0u8; TINFL_LZ_DICT_SIZE];
        let mut ring_pos: usize = 0;

        let mut comp_remaining = self.meta.compressed_bytes;
        let mut in_valid: usize = 0;
        let mut in_pos: usize = 0;

        let mut produced_total: u64 = 0;
        let mut consumed_total: u64 = 0;
        let end_offset = offset.saturating_add(to_read as u64);
        let hard_uncomp_cap = self.meta.total_bytes.min(MAX_STREAM_MEDIA_BYTES as u64);
        let mut out = Vec::with_capacity(to_read);

        loop {
            if in_pos == in_valid && comp_remaining > 0 {
                let want = (comp_remaining as usize).min(in_buf.len());
                self.reader
                    .read_exact(&mut in_buf[..want])
                    .map_err(io_corrupt)?;
                comp_remaining -= want as u64;
                in_valid = want;
                in_pos = 0;
            }

            let has_more_input = comp_remaining > 0;
            let flags = if has_more_input {
                inflate_flags::TINFL_FLAG_HAS_MORE_INPUT
            } else {
                0
            };

            let (status, used_in, used_out) = decompress(
                &mut decompressor,
                &in_buf[in_pos..in_valid],
                &mut ring,
                ring_pos,
                flags,
            );
            in_pos += used_in;
            consumed_total = consumed_total.saturating_add(used_in as u64);

            if used_out > 0 {
                let slice = &ring[ring_pos..ring_pos + used_out];
                let slice_start = produced_total;
                produced_total = produced_total.saturating_add(used_out as u64);

                // Live Fail-Closed check against declared/hard cap and ZIP bomb expansion ratio.
                if produced_total > hard_uncomp_cap {
                    return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
                        "DEFLATE 스트림 실제 출력이 허용 상한({hard_uncomp_cap} B)을 초과했습니다."
                    )));
                }
                check_compression_ratio(consumed_total.max(1), produced_total)?;

                // Copy overlap with `[offset..end_offset]`.
                if produced_total > offset && slice_start < end_offset {
                    let copy_start = offset.saturating_sub(slice_start) as usize;
                    let copy_end = (end_offset - slice_start).min(used_out as u64) as usize;
                    out.extend_from_slice(&slice[copy_start..copy_end]);
                }

                ring_pos = (ring_pos + used_out) & (TINFL_LZ_DICT_SIZE - 1);
            }

            match status {
                TINFLStatus::Done => {
                    if produced_total != self.meta.total_bytes {
                        return Err(ConsorsOfficeError::CorruptedContainer(
                            "DEFLATE 미디어 실제 크기가 ZIP 헤더 선언과 일치하지 않습니다."
                                .to_string(),
                        ));
                    }
                    break;
                }
                TINFLStatus::HasMoreOutput => {
                    if out.len() >= to_read && produced_total >= end_offset {
                        // We still keep scanning only if needed? No — for bounded range reads we
                        // have already verified live bytes/ratio up to end_offset; stop cleanly.
                        break;
                    }
                }
                TINFLStatus::NeedsMoreInput => {
                    if comp_remaining == 0 && in_pos == in_valid {
                        return Err(ConsorsOfficeError::CorruptedContainer(
                            "DEFLATE 미디어 스트림이 끝나기 전에 입력이 절단되었습니다."
                                .to_string(),
                        ));
                    }
                }
                other => {
                    eprintln!("slide media deflate error: {other:?}");
                    return Err(ConsorsOfficeError::CorruptedContainer(
                        "유효하지 않은 슬라이드 미디어 압축 스트림입니다.".to_string(),
                    ));
                }
            }
        }

        if out.len() != to_read {
            return Err(ConsorsOfficeError::CorruptedContainer(
                "미디어 스트림에서 요청한 청크 길이를 모두 읽지 못했습니다.".to_string(),
            ));
        }
        Ok(out)
    }
}

/// Lists all valid streamable media parts inside a PPTX or ODP archive (including large >8 MiB
/// clips up to 64 MiB), rejecting archives that violate PD-262 or PD-546 bounds.
pub fn list_streamable_slide_media(
    archive_bytes: &[u8],
) -> Result<Vec<SlideMediaStreamMeta>, ConsorsOfficeError> {
    if archive_bytes.len() as u64 > MAX_STREAM_ARCHIVE_BYTES {
        return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
            "슬라이드 패키지 크기({} B)가 상한({MAX_STREAM_ARCHIVE_BYTES} B)을 초과했습니다.",
            archive_bytes.len()
        )));
    }
    let policy = consorsoffice_slide_zip_policy();
    let mut opened = open_guarded(
        Cursor::new(archive_bytes),
        OpenLimits {
            max_entries: MAX_SLIDE_ZIP_ENTRIES,
            max_directory_bytes: MAX_STREAM_ARCHIVE_BYTES,
        },
    )?;

    if opened.archive.len() != opened.total_entries {
        return Err(ConsorsOfficeError::SecurityViolation(
            "중복되거나 충돌하는 ZIP 엔트리 경로가 감지되었습니다.".to_string(),
        ));
    }

    let mut descriptors = Vec::with_capacity(opened.archive.len().min(4096));
    let mut candidates = Vec::new();
    for idx in 0..opened.archive.len() {
        let file = opened
            .archive
            .by_index_raw(idx)
            .map_err(|e| ConsorsOfficeError::CorruptedContainer(format!("ZIP 읽기 오류: {e}")))?;
        let path = std::str::from_utf8(file.name_raw()).map_err(|_| {
            ConsorsOfficeError::InvalidUtf8(
                "ZIP 엔트리 경로가 유효한 UTF-8이 아닙니다.".to_string(),
            )
        })?;
        descriptors.push(ZipEntryDescriptor::new(
            path.to_string(),
            file.compressed_size(),
            file.size(),
            file.encrypted(),
        ));
        if validate_media_part_path(path).is_ok() {
            candidates.push(path.to_string());
        }
    }
    ZipSecurityGuard::validate_archive(&descriptors, &policy)?;

    let mut out = Vec::new();
    for path in candidates {
        match SlideMediaStream::open_from_bytes(archive_bytes, &path) {
            Ok(stream) => out.push(stream.metadata().clone()),
            Err(
                err @ (ConsorsOfficeError::DecompressionBombDetected { .. }
                | ConsorsOfficeError::SecurityViolation(_)
                | ConsorsOfficeError::ResourceBudgetExceeded(_)
                | ConsorsOfficeError::CorruptedContainer(_)
                | ConsorsOfficeError::InvalidUtf8(_)
                | ConsorsOfficeError::PayloadTooLarge { .. }),
            ) => return Err(err),
            Err(_) => {}
        }
    }
    Ok(out)
}

/// Validates that `part_path` is a safe in-package slide media path (`ppt/media/*` or `Media/*`)
/// with an allowed [`MediaFormat`] extension (no traversal, external scheme, or control chars).
pub fn validate_media_part_path(part_path: &str) -> Result<MediaFormat, ConsorsOfficeError> {
    if part_path.is_empty()
        || part_path.len() > 256
        || part_path.starts_with('/')
        || part_path.contains('\\')
        || part_path.contains("..")
        || part_path.contains(':')
        || part_path.chars().any(char::is_control)
    {
        return Err(ConsorsOfficeError::SecurityViolation(format!(
            "허용되지 않는 슬라이드 미디어 파트 경로입니다: '{part_path}'"
        )));
    }
    let in_media_dir = part_path.starts_with("ppt/media/") || part_path.starts_with("Media/");
    if !in_media_dir {
        return Err(ConsorsOfficeError::SecurityViolation(format!(
            "슬라이드 미디어 파트는 ppt/media/ 또는 Media/ 하위에 있어야 합니다: '{part_path}'"
        )));
    }
    MediaFormat::of_path(part_path).ok_or_else(|| {
        ConsorsOfficeError::InvalidArgument(format!(
            "허용되지 않는 슬라이드 미디어 형식입니다: '{part_path}'"
        ))
    })
}

fn check_compression_ratio(compressed: u64, uncompressed: u64) -> Result<(), ConsorsOfficeError> {
    if uncompressed <= RATIO_CHECK_MIN_BYTES {
        return Ok(());
    }
    if compressed == 0 || uncompressed > compressed.saturating_mul(MAX_STREAM_COMPRESSION_RATIO) {
        let ratio = if compressed == 0 {
            f64::INFINITY
        } else {
            uncompressed as f64 / compressed as f64
        };
        return Err(ConsorsOfficeError::DecompressionBombDetected {
            ratio,
            max_ratio: MAX_STREAM_COMPRESSION_RATIO as f64,
        });
    }
    Ok(())
}

fn io_corrupt(err: std::io::Error) -> ConsorsOfficeError {
    ConsorsOfficeError::CorruptedContainer(format!("슬라이드 미디어 스트림 읽기 오류: {err}"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ZipArchiveCodec;

    fn make_mp4_payload(len: usize, fill: u8) -> Vec<u8> {
        let mut b = vec![0, 0, 0, 20];
        b.extend_from_slice(b"ftypisom");
        b.extend_from_slice(&[0, 0, 0, 0, b'i', b's', b'o', b'm']);
        b.resize(len.max(20), fill);
        b
    }

    #[test]
    fn streams_large_media_over_8_mib_in_bounded_chunks_stored() {
        // 9 MiB (> 8 MiB inline MAX_MEDIA_CLIP_BYTES, <= 64 MiB PD-546 limit)
        let size = 9 * MIB + 123;
        let mut payload = make_mp4_payload(size, 0x5A);
        // Mark tail bytes distinctly to verify exact offset reads.
        let tail_start = size - 16;
        for (i, b) in payload[tail_start..].iter_mut().enumerate() {
            *b = (0xA0 + i) as u8;
        }
        let zip_bytes = ZipArchiveCodec::pack(&[
            (
                "ppt/presentation.xml".to_string(),
                b"<p:presentation/>".to_vec(),
            ),
            ("ppt/media/media1.mp4".to_string(), payload.clone()),
        ])
        .expect("pack stored");

        let mut stream =
            SlideMediaStream::open_from_bytes(&zip_bytes, "ppt/media/media1.mp4").expect("open");
        assert!(stream.metadata().is_large_media);
        assert_eq!(stream.metadata().total_bytes, size as u64);
        assert_eq!(stream.metadata().format, MediaFormat::Mp4);

        let mut reassembled = Vec::with_capacity(size);
        let mut offset = 0u64;
        loop {
            let chunk = stream
                .read_chunk(offset, DEFAULT_MEDIA_STREAM_CHUNK_BYTES)
                .expect("read chunk");
            assert_eq!(chunk.offset, offset);
            reassembled.extend_from_slice(&chunk.data);
            offset += chunk.data.len() as u64;
            if chunk.eof {
                break;
            }
        }
        assert_eq!(reassembled.len(), payload.len());
        assert_eq!(reassembled[..64], payload[..64]);
        assert_eq!(reassembled[tail_start..], payload[tail_start..]);
    }

    #[test]
    fn streams_deflated_media_with_arbitrary_offset() {
        // Distinct pseudo-randomish pattern that stays well under 100:1 compression ratio.
        let size = 256 * 1024;
        let mut payload = make_mp4_payload(size, 0);
        let mut state: u32 = 0x1234_5678;
        for b in &mut payload[20..] {
            state = state.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
            *b = (state >> 24) as u8;
        }
        // Pack as .wav? No, .mp4 is stored by must_store; pack with manual ZipWriter Deflate
        // using a wav header so we test Deflated streaming path too.
        let mut wav = Vec::with_capacity(size);
        wav.extend_from_slice(b"RIFF");
        wav.extend_from_slice(&((size - 8) as u32).to_le_bytes());
        wav.extend_from_slice(b"WAVEfmt ");
        wav.extend_from_slice(&payload[16..]);
        let zip_bytes =
            ZipArchiveCodec::pack_deflate(&[("ppt/media/sound1.wav".to_string(), wav.clone())])
                .expect("pack deflate");

        let mut stream =
            SlideMediaStream::open_from_bytes(&zip_bytes, "ppt/media/sound1.wav").expect("open");
        let mid = stream.read_chunk(100_000, 4_096).expect("mid chunk");
        assert_eq!(mid.data, wav[100_000..104_096]);
        assert!(!mid.eof);

        let end = stream
            .read_chunk((size - 100) as u64, 4_096)
            .expect("end chunk");
        assert_eq!(end.data, wav[size - 100..]);
        assert!(end.eof);
    }

    #[test]
    fn rejects_traversal_bad_magic_bad_offset_bad_chunk_and_zip_bomb() {
        let payload = make_mp4_payload(4096, 7);
        let zip_bytes = ZipArchiveCodec::pack(&[
            ("ppt/media/media1.mp4".to_string(), payload),
            (
                "ppt/media/fake.mp4".to_string(),
                b"<html><script>x</script></html>".to_vec(),
            ),
        ])
        .expect("pack");

        // Path traversal / outside media dir / external scheme
        for bad_path in [
            "../media1.mp4",
            "ppt/media/../../etc/passwd.mp4",
            "https://example.invalid/a.mp4",
            "ppt/slides/slide1.xml",
            "ppt/media/evil.exe",
        ] {
            assert!(
                SlideMediaStream::open_from_bytes(&zip_bytes, bad_path).is_err(),
                "{bad_path}"
            );
        }

        // Wrong magic bytes
        assert!(matches!(
            SlideMediaStream::open_from_bytes(&zip_bytes, "ppt/media/fake.mp4"),
            Err(ConsorsOfficeError::InvalidArgument(_))
        ));

        // Invalid offset / chunk size
        let mut stream =
            SlideMediaStream::open_from_bytes(&zip_bytes, "ppt/media/media1.mp4").expect("open");
        assert!(stream.read_chunk(0, 0).is_err());
        assert!(stream
            .read_chunk(0, MAX_MEDIA_STREAM_CHUNK_BYTES + 1)
            .is_err());
        assert!(stream.read_chunk(4097, 64).is_err());

        // ZIP bomb (>100:1 compression ratio: 2 MiB of zeros after valid WAV header compresses to ~2 KiB -> ~1000:1)
        let mut bomb_wav = vec![0u8; 2 * MIB];
        bomb_wav[..4].copy_from_slice(b"RIFF");
        bomb_wav[8..12].copy_from_slice(b"WAVE");
        let bomb_zip =
            ZipArchiveCodec::pack_deflate(&[("ppt/media/bomb.wav".to_string(), bomb_wav)])
                .expect("pack bomb");
        assert!(matches!(
            SlideMediaStream::open_from_bytes(&bomb_zip, "ppt/media/bomb.wav"),
            Err(ConsorsOfficeError::DecompressionBombDetected { .. })
        ));
    }
}
