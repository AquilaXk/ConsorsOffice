use crate::zip_guard::{find_end_record, open_guarded, OpenLimits};
use crate::zip_policy::ZIP_BUDGET_SLOTS;
use crate::IeeeCrc32;
use crate::{
    ConsorsOfficeError, ContainerFamily, FormatDetector, ZipEntryDescriptor, ZipSecurityGuard,
    ZipSecurityPolicy,
};
use std::io::{Cursor, Write};
use zip::result::ZipError;
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, DateTime, ZipWriter};

/// Extracted entry from a PKZIP container.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ZipArchiveEntry {
    pub path: String,
    pub data: Vec<u8>,
    pub crc32: u32,
}

pub type ZipEntry = ZipArchiveEntry;

impl ZipArchiveEntry {
    pub fn new(path: impl Into<String>, data: Vec<u8>) -> Self {
        let crc32 = IeeeCrc32::checksum(&data);
        Self {
            path: path.into(),
            data,
            crc32,
        }
    }
}

pub trait AsZipEntry {
    fn entry_path(&self) -> &str;
    fn entry_data(&self) -> &[u8];
}

impl AsZipEntry for ZipArchiveEntry {
    fn entry_path(&self) -> &str {
        &self.path
    }
    fn entry_data(&self) -> &[u8] {
        &self.data
    }
}

impl AsZipEntry for (String, Vec<u8>) {
    fn entry_path(&self) -> &str {
        &self.0
    }
    fn entry_data(&self) -> &[u8] {
        &self.1
    }
}

impl AsZipEntry for (&str, &[u8]) {
    fn entry_path(&self) -> &str {
        self.0
    }
    fn entry_data(&self) -> &[u8] {
        self.1
    }
}

impl AsZipEntry for (&str, Vec<u8>) {
    fn entry_path(&self) -> &str {
        self.0
    }
    fn entry_data(&self) -> &[u8] {
        &self.1
    }
}

/// Bytes of a ZIP package that this process freshly produced and has not accepted from a caller.
/// Passing it to [`ZipArchiveCodec::replace_entry`] certifies that copied Deflate entries need no
/// inflate+CRC pass at replacement time; packages from any other source use
/// [`ZipArchiveCodec::replace_entry_verified`] instead.
#[allow(
    dead_code,
    reason = "fresh ZIP package wrapper pinned by zip_codec unit tests and PD-1185 guard"
)]
pub(crate) struct FreshZipPackage(Vec<u8>);

#[allow(
    dead_code,
    reason = "fresh ZIP package helpers pinned by zip_codec unit tests and PD-1185 guard"
)]
impl FreshZipPackage {
    pub(crate) fn from_writer(bytes: Vec<u8>) -> Self {
        Self(bytes)
    }

    pub(crate) fn as_bytes(&self) -> &[u8] {
        &self.0
    }

    pub(crate) fn into_bytes(self) -> Vec<u8> {
        self.0
    }
}

/// Standard PKZIP (`0x04034b50` / `0x02014b50` / `0x06054b50`) container packer and unpacker.
pub struct ZipArchiveCodec;

impl ZipArchiveCodec {
    pub const LOCAL_FILE_HEADER_SIG: u32 = 0x0403_4B50;
    pub const CENTRAL_DIR_HEADER_SIG: u32 = 0x0201_4B50;
    pub const END_OF_CENTRAL_DIR_SIG: u32 = 0x0605_4B50;
    pub const VERSION_NEEDED: u16 = 20;
    pub const METHOD_STORE: u16 = 0;
    pub const METHOD_DEFLATE: u16 = 8;

    #[inline]
    pub fn crc32(bytes: &[u8]) -> u32 {
        IeeeCrc32::checksum(bytes)
    }

    pub fn pack(entries: &[(String, Vec<u8>)]) -> Result<Vec<u8>, ConsorsOfficeError> {
        Self::pack_internal(entries, false, false)
    }

    /// Packs with DEFLATE per entry, except the entries `must_store` names, which stay stored.
    pub fn pack_deflate<E: AsZipEntry>(entries: &[E]) -> Result<Vec<u8>, ConsorsOfficeError> {
        Self::pack_internal(entries, true, false)
    }

    /// Writer entry point for every ZIP-based output format: DEFLATE per entry with the
    /// stored-entry exceptions of [`Self::must_store`]. Entries whose compressed form is not
    /// smaller are also stored.
    pub fn pack_compressed<E: AsZipEntry>(entries: &[E]) -> Result<Vec<u8>, ConsorsOfficeError> {
        Self::pack_internal(entries, true, true)
    }

    /// Largest uncompressed/compressed ratio `pack_compressed` emits (below the default reader
    /// policy limit of 100 so a freshly packed archive always passes the bomb guard).
    const MAX_PACKED_RATIO: usize = 90;

    /// Entries that must never be compressed: the ODF/HWPX `mimetype` marker (readers sniff it at
    /// a fixed offset) and payloads that are already compressed images or archives.
    pub fn must_store(path: &str) -> bool {
        if path == "mimetype" {
            return true;
        }
        let Some((_, ext)) = path.rsplit_once('.') else {
            return false;
        };
        const STORED_EXTS: [&str; 10] = [
            "png", "jpg", "jpeg", "gif", "webp", "zip", "jar", "gz", "mp3", "mp4",
        ];
        STORED_EXTS
            .iter()
            .any(|candidate| ext.eq_ignore_ascii_case(candidate))
    }

    fn pack_internal<E: AsZipEntry>(
        entries: &[E],
        use_deflate: bool,
        ratio_guard: bool,
    ) -> Result<Vec<u8>, ConsorsOfficeError> {
        if entries.is_empty() {
            return Err(ConsorsOfficeError::EmptyPayload);
        }
        if entries.len() > u16::MAX as usize {
            return Err(ConsorsOfficeError::InvalidArgument(
                "PKZIP 엔트리 개수가 65,535개를 초과했습니다.".to_string(),
            ));
        }

        let policy = ZipSecurityPolicy::default();
        let descriptors: Vec<ZipEntryDescriptor> = entries
            .iter()
            .map(|e| {
                let len = e.entry_data().len() as u64;
                ZipEntryDescriptor::new(e.entry_path().to_string(), len, len, false)
            })
            .collect();
        ZipSecurityGuard::validate_archive(&descriptors, &policy)?;
        for entry in entries {
            let (path, data) = (entry.entry_path(), entry.entry_data());
            ZipSecurityGuard::validate_entry_path(path)?;
            if path.len() > u16::MAX as usize {
                return Err(ConsorsOfficeError::InvalidArgument(format!(
                    "ZIP 엔트리 경로가 너무 깁니다: {path}"
                )));
            }
            if data.len() > u32::MAX as usize {
                return Err(ConsorsOfficeError::PayloadTooLarge {
                    actual: data.len(),
                    max: u32::MAX as usize,
                });
            }
        }

        // The crate only lays the archive out. DEFLATE is the engine's own (`deflate.rs`, one
        // backend whatever else is linked), so each entry is compressed here, kept only when it
        // shrank and passes the ratio limit, and written as the payload of a stored entry whose
        // method, size and CRC fields are then set to the real ones (same length, nothing moves).
        let packed: Vec<Option<Vec<u8>>> = entries
            .iter()
            .map(|e| {
                let data = e.entry_data();
                if !use_deflate || data.is_empty() || Self::must_store(e.entry_path()) {
                    return None;
                }
                let deflated = crate::deflate::deflate_raw(data);
                let within_ratio = !ratio_guard
                    || data.len() <= deflated.len().saturating_mul(Self::MAX_PACKED_RATIO);
                (deflated.len() < data.len() && within_ratio).then_some(deflated)
            })
            .collect();
        let mut archive = Self::write_archive(entries, &packed)?;
        if packed.iter().any(Option::is_some) {
            Self::mark_deflated(&mut archive, entries, &packed)?;
            // Reading the finished archive back (inflate and CRC of every entry) added 8 to 10% to
            // the 1 MB conversions, so only builds with debug assertions do it; `mark_deflated`
            // already checked the layout. The ratio is left to the reader's own policy:
            // `pack_deflate` makes no promise about it.
            debug_assert!(
                Self::verify(
                    &archive,
                    &ZipSecurityPolicy {
                        max_compression_ratio: f64::INFINITY,
                        ..ZipSecurityPolicy::default()
                    }
                )
                .is_ok(),
                "a packed archive must pass the strict reader"
            );
        }
        Ok(archive)
    }

    /// Writes the entries in order with the fixed 1980-01-01 time stamp, every one as a stored
    /// entry holding `packed` when present and the data otherwise.
    fn write_archive<E: AsZipEntry>(
        entries: &[E],
        packed: &[Option<Vec<u8>>],
    ) -> Result<Vec<u8>, ConsorsOfficeError> {
        // The host system is fixed so the bytes do not depend on the OS that writes them (the crate
        // otherwise picks DOS on Windows and Unix elsewhere for "version made by" and the attributes).
        let options = SimpleFileOptions::default()
            .compression_method(CompressionMethod::Stored)
            .last_modified_time(DateTime::default())
            .system(zip::System::Unix);
        let mut writer = ZipWriter::new(Cursor::new(Vec::new()));
        for (entry, deflated) in entries.iter().zip(packed) {
            writer
                .start_file(entry.entry_path(), options)
                .map_err(zip_write_error)?;
            let payload = deflated.as_deref().unwrap_or_else(|| entry.entry_data());
            writer
                .write_all(payload)
                .map_err(|err| zip_write_error(err.into()))?;
        }
        writer
            .finish()
            .map(Cursor::into_inner)
            .map_err(zip_write_error)
    }

    /// Turns the stored entries that hold deflated payloads into deflate entries: needed version,
    /// method, CRC-32 and uncompressed size of the real data, in the local header and in the
    /// central directory entry. The payload and every offset stay as written.
    ///
    /// The positions come from the layout `ZipWriter` produces for stored entries without extra
    /// fields (local header 30 bytes + name + payload, then directory entries of 46 bytes + name,
    /// then the 22-byte end record), and every position is checked against the bytes before a field
    /// is set: signature, name length, extra length, packed size, the directory entry's local offset
    /// and the end record's entry count, offset and size. A layout that differs fails closed.
    fn mark_deflated<E: AsZipEntry>(
        archive: &mut [u8],
        entries: &[E],
        packed: &[Option<Vec<u8>>],
    ) -> Result<(), ConsorsOfficeError> {
        let layout_error = || {
            ConsorsOfficeError::CorruptedContainer(
                "ZipWriter가 쓴 PKZIP 배치가 예상과 다릅니다.".to_string(),
            )
        };
        let payload_len = |index: usize| {
            packed[index]
                .as_ref()
                .map_or_else(|| entries[index].entry_data().len(), Vec::len)
        };
        let name_len = |index: usize| entries[index].entry_path().len();
        let directory_start: usize = (0..entries.len())
            .map(|i| 30 + name_len(i) + payload_len(i))
            .sum();
        let mut local = 0usize;
        let mut central = directory_start;
        for index in 0..entries.len() {
            let (local_at, central_at) = (local, central);
            local += 30 + name_len(index) + payload_len(index);
            central += 46 + name_len(index);
            let Some(deflated) = &packed[index] else {
                continue;
            };
            let word =
                |at: usize| u32::from_le_bytes(archive[at..at + 4].try_into().unwrap_or([0; 4]));
            let half =
                |at: usize| u16::from_le_bytes(archive[at..at + 2].try_into().unwrap_or([0; 2]));
            let name = name_len(index) as u16;
            let consistent = word(local_at) == Self::LOCAL_FILE_HEADER_SIG
                && half(local_at + 8) == Self::METHOD_STORE
                && word(local_at + 18) as usize == deflated.len()
                && half(local_at + 26) == name
                && half(local_at + 28) == 0
                && word(central_at) == Self::CENTRAL_DIR_HEADER_SIG
                && half(central_at + 10) == Self::METHOD_STORE
                && word(central_at + 20) as usize == deflated.len()
                && half(central_at + 28) == name
                && half(central_at + 30) == 0
                && half(central_at + 32) == 0
                && word(central_at + 42) as usize == local_at;
            if !consistent {
                return Err(layout_error());
            }
            let data = entries[index].entry_data();
            let crc = Self::crc32(data).to_le_bytes();
            let size = (data.len() as u32).to_le_bytes();
            let version = Self::VERSION_NEEDED.to_le_bytes();
            let method = Self::METHOD_DEFLATE.to_le_bytes();
            // Local header: version 4, method 8, CRC-32 14, uncompressed size 22.
            // Central entry: version needed 6, method 10, CRC-32 16, uncompressed size 24.
            for (at, field) in [
                (local_at + 4, &version[..]),
                (local_at + 8, &method[..]),
                (local_at + 14, &crc[..]),
                (local_at + 22, &size[..]),
                (central_at + 6, &version[..]),
                (central_at + 10, &method[..]),
                (central_at + 16, &crc[..]),
                (central_at + 24, &size[..]),
            ] {
                archive[at..at + field.len()].copy_from_slice(field);
            }
        }
        let end = central;
        let word = |at: usize| u32::from_le_bytes(archive[at..at + 4].try_into().unwrap_or([0; 4]));
        let end_ok = archive.len() == end + 22
            && word(end) == Self::END_OF_CENTRAL_DIR_SIG
            && u16::from_le_bytes([archive[end + 10], archive[end + 11]]) as usize == entries.len()
            && word(end + 12) as usize == central - directory_start
            && word(end + 16) as usize == directory_start;
        if end_ok {
            Ok(())
        } else {
            Err(layout_error())
        }
    }

    pub fn unpack(
        bytes: &[u8],
        policy: &ZipSecurityPolicy,
    ) -> Result<Vec<ZipArchiveEntry>, ConsorsOfficeError> {
        let mut extracted = Vec::new();
        Self::unpack_each(bytes, policy, |entry| extracted.push(entry))?;
        Ok(extracted)
    }

    /// Runs every check of [`Self::unpack`] (structure, CRC, sizes, ratio, paths) and returns the
    /// entry paths, without keeping the payloads: at most one entry is held at a time, so a
    /// package of many large parts costs the memory of the largest one, not of their sum.
    pub fn verify(
        bytes: &[u8],
        policy: &ZipSecurityPolicy,
    ) -> Result<Vec<String>, ConsorsOfficeError> {
        let mut paths = Vec::new();
        Self::unpack_each(bytes, policy, |entry| paths.push(entry.path))?;
        Ok(paths)
    }

    /// Returns the raw Central Directory byte slice when a valid EOCD record is present.
    pub(crate) fn central_dir_slice(bytes: &[u8]) -> Option<&[u8]> {
        let eocd_offset = Self::find_eocd_offset(bytes)?;
        let cd_size = read_u32_le(bytes, eocd_offset + 12).ok()? as usize;
        let cd_offset = read_u32_le(bytes, eocd_offset + 16).ok()? as usize;
        let cd_end = cd_offset.checked_add(cd_size)?;
        if cd_end <= eocd_offset {
            bytes.get(cd_offset..cd_end)
        } else {
            None
        }
    }

    /// Evaluates `pred` on entries selected by `path_filter`, decompressing only matching paths
    /// and stopping as soon as `pred` returns `true`.
    pub(crate) fn any_selected_entry(
        bytes: &[u8],
        policy: &ZipSecurityPolicy,
        path_filter: impl FnMut(&str) -> bool,
        mut pred: impl FnMut(&ZipArchiveEntry) -> bool,
    ) -> bool {
        Self::unpack_each_selected(bytes, policy, path_filter, |entry| pred(&entry))
            .unwrap_or(false)
    }

    /// [`Self::unpack`] that hands each verified entry to `visit` in archive order instead of
    /// collecting them.
    pub fn unpack_each(
        bytes: &[u8],
        policy: &ZipSecurityPolicy,
        mut visit: impl FnMut(ZipArchiveEntry),
    ) -> Result<(), ConsorsOfficeError> {
        Self::unpack_each_selected(
            bytes,
            policy,
            |_| true,
            |entry| {
                visit(entry);
                false
            },
        )
        .map(|_| ())
    }

    /// Unpacks only the entries matching `path_filter`, avoiding decoding the rest.
    pub fn unpack_selected(
        bytes: &[u8],
        policy: &ZipSecurityPolicy,
        mut path_filter: impl FnMut(&str) -> bool,
    ) -> Result<Vec<ZipArchiveEntry>, ConsorsOfficeError> {
        let mut entries = Vec::new();
        Self::unpack_each_selected(bytes, policy, &mut path_filter, |entry| {
            entries.push(entry);
            false
        })?;
        Ok(entries)
    }

    /// Validates the archive structure (directory, local headers, overlap, safety policy)
    /// without decompressing entry payloads, and returns the entry records in directory order.
    fn collect_records(
        bytes: &[u8],
        policy: &ZipSecurityPolicy,
    ) -> Result<Vec<CentralRecord>, ConsorsOfficeError> {
        if bytes.is_empty() {
            return Err(ConsorsOfficeError::EmptyPayload);
        }
        if bytes.len() < 30 || !bytes.starts_with(&FormatDetector::ZIP_MAGIC) {
            return Err(ConsorsOfficeError::SignatureMismatch {
                expected: ContainerFamily::ZipOoxml,
                detail: "PKZIP(0x04034B50) 시그니처가 없거나 아카이브가 손상되었습니다."
                    .to_string(),
            });
        }

        let opened = open_guarded(
            Cursor::new(bytes),
            OpenLimits {
                max_entries: policy.max_entries,
                max_directory_bytes: u64::MAX,
            },
        )?;
        let mut archive = opened.archive;
        let total_entries = opened.total_entries;
        let (cd_offset, cd_end) = (
            opened.directory_start as usize,
            opened.directory_end as usize,
        );
        // The crate lets extra fields override what the directory says. Everything below holds its
        // view to the raw bytes of the directory checked while opening.
        if archive.central_directory_start() != cd_offset as u64 {
            return Err(ConsorsOfficeError::SecurityViolation(
                "ZIP Central Directory 위치가 End of Central Directory 기록과 다릅니다."
                    .to_string(),
            ));
        }
        // The crate keeps one entry per exact name, so a shorter list than the directory
        // announces means a path appears twice.
        if archive.len() != total_entries {
            return Err(ConsorsOfficeError::SecurityViolation(
                "중복되거나 파일/디렉터리가 충돌하는 ZIP 엔트리 경로가 감지되었습니다".to_string(),
            ));
        }

        let mut descriptors: Vec<ZipEntryDescriptor> = Vec::with_capacity(total_entries.min(4096));
        let mut records: Vec<CentralRecord> = Vec::with_capacity(total_entries.min(4096));
        let mut next_record = cd_offset;
        for index in 0..archive.len() {
            let file = archive.by_index_raw(index).map_err(zip_read_error)?;
            let method = method_id(file.compression()).ok_or_else(|| {
                eprintln!(
                    "zip codec unsupported compression: {:?}",
                    file.compression()
                );
                ConsorsOfficeError::CorruptedContainer(
                    "지원하지 않는 ZIP 압축 방식입니다 (Store, Deflate 전용).".to_string(),
                )
            })?;
            if file.central_header_start() as usize != next_record {
                return Err(ConsorsOfficeError::SecurityViolation(
                    "ZIP Central Directory 항목이 연속하지 않거나 크레이트가 읽은 위치와 다릅니다."
                        .to_string(),
                ));
            }
            let central_start = next_record;
            let central_end = Self::check_central_record(bytes, next_record, cd_end, &file)?;
            next_record = central_end;
            let path = std::str::from_utf8(file.name_raw())
                .map_err(|_| {
                    ConsorsOfficeError::InvalidUtf8(
                        "ZIP 엔트리 경로가 유효한 UTF-8이 아닙니다.".to_string(),
                    )
                })?
                .to_string();
            let local_offset = file.header_start() as usize;
            descriptors.push(ZipEntryDescriptor::new(
                path.clone(),
                file.compressed_size(),
                file.size(),
                file.encrypted(),
            ));
            records.push(CentralRecord {
                path,
                method,
                expected_crc: file.crc32(),
                comp_size: file.compressed_size() as usize,
                uncomp_size: file.size() as usize,
                local_offset,
                local_end: 0,
                local_flags: read_u16_le(bytes, local_offset + 6)?,
                data_start: file.data_start().map_or(0, |start| start as usize),
                central_start,
                central_end,
            });
        }

        if next_record != cd_end {
            return Err(ConsorsOfficeError::CorruptedContainer(
                "PKZIP Central Directory 엔트리 총 크기 불일치".to_string(),
            ));
        }

        ZipSecurityGuard::validate_archive(&descriptors, policy)?;

        let local_ends: Vec<usize> = records
            .iter()
            .map(|record| Self::check_local_header(bytes, record, cd_offset))
            .collect::<Result<_, _>>()?;
        let mut spans = Vec::with_capacity(records.len());
        for (record, local_end) in records.iter_mut().zip(local_ends) {
            record.local_end = local_end;
            spans.push((record.local_offset, local_end));
        }
        spans.sort_unstable_by_key(|&(start, _)| start);
        for pair in spans.windows(2) {
            if pair[0].1 > pair[1].0 {
                return Err(ConsorsOfficeError::SecurityViolation(
                    "ZIP 로컬 엔트리 구간 중첩(오버래핑 ZIP) 감지".to_string(),
                ));
            }
        }
        Ok(records)
    }

    /// Structural and policy validation of `bytes` without decompressing payloads.
    pub(crate) fn verify_structure(
        bytes: &[u8],
        policy: &ZipSecurityPolicy,
    ) -> Result<(), ConsorsOfficeError> {
        Self::collect_records(bytes, policy).map(|_| ())
    }

    /// Replaces one entry's uncompressed payload in a package this process freshly wrote,
    /// recompressing only that entry. Every other entry's local header and compressed payload is
    /// copied verbatim and only its central directory offset is patched. Fails closed when the
    /// target is missing or duplicated, when the archive layout is invalid, or when the new
    /// payload exceeds the policy budget.
    ///
    /// Integrity of copied entries: stored entries are CRC-checked here without decompressing;
    /// deflate entries are not inflated here because the input is [`FreshZipPackage`] (built in
    /// this process by the internal OOXML writer and never taken from a caller), so their compressed
    /// bytes are copied as-is and their CRC/inflate integrity is still enforced fail-closed
    /// whenever the result is read through [`Self::verify`] or [`Self::unpack`]. Untrusted
    /// packages must use [`Self::replace_entry_verified`].
    #[allow(
        dead_code,
        reason = "trusted partial entry replacement pinned by zip_codec unit tests and PD-1185 guard"
    )]
    pub(crate) fn replace_entry(
        package: FreshZipPackage,
        target: &str,
        new_data: &[u8],
        policy: &ZipSecurityPolicy,
    ) -> Result<Vec<u8>, ConsorsOfficeError> {
        Self::replace_entry_impl(&package.0, target, new_data, policy, false)
    }

    /// Like [`Self::replace_entry`] for a package from an untrusted source: every copied Deflate
    /// entry is inflated within the entry budget and CRC-32 checked before the result is built.
    #[allow(
        dead_code,
        reason = "verified mode for future untrusted ZIP inputs; pinned by its tamper unit test"
    )]
    pub(crate) fn replace_entry_verified(
        bytes: &[u8],
        target: &str,
        new_data: &[u8],
        policy: &ZipSecurityPolicy,
    ) -> Result<Vec<u8>, ConsorsOfficeError> {
        Self::replace_entry_impl(bytes, target, new_data, policy, true)
    }

    fn replace_entry_impl(
        bytes: &[u8],
        target: &str,
        new_data: &[u8],
        policy: &ZipSecurityPolicy,
        verify_copied_entries: bool,
    ) -> Result<Vec<u8>, ConsorsOfficeError> {
        let records = Self::collect_records(bytes, policy)?;
        let matches: Vec<usize> = records
            .iter()
            .enumerate()
            .filter(|(_, record)| record.path == target)
            .map(|(index, _)| index)
            .collect();
        let [target_idx] = matches.as_slice() else {
            return Err(ConsorsOfficeError::CorruptedContainer(format!(
                "ZIP 엔트리('{target}')가 정확히 하나 있어야 합니다 (발견 {})",
                matches.len()
            )));
        };
        let slot = policy.slot(target);
        let (max_single, _) = policy.limits(slot);
        if new_data.len() as u64 > max_single || new_data.len() > u32::MAX as usize {
            return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
                "ZIP 엔트리('{target}') 새 크기({})가 허용 한도를 넘었습니다.",
                new_data.len()
            )));
        }
        let deflated = if new_data.is_empty() || Self::must_store(target) {
            None
        } else {
            let deflated = crate::deflate::deflate_raw(new_data);
            (deflated.len() < new_data.len()
                && new_data.len() <= deflated.len().saturating_mul(Self::MAX_PACKED_RATIO))
            .then_some(deflated)
        };
        let (method, payload): (u16, &[u8]) = match &deflated {
            Some(deflated) => (Self::METHOD_DEFLATE, deflated.as_slice()),
            None => (Self::METHOD_STORE, new_data),
        };
        let crc = Self::crc32(new_data);
        let name = target.as_bytes();
        if name.len() > u16::MAX as usize {
            return Err(ConsorsOfficeError::InvalidArgument(format!(
                "ZIP 엔트리 경로가 너무 깁니다: {target}"
            )));
        }
        let mut out = Vec::with_capacity(bytes.len() + payload.len() + 512);
        let mut central_entries: Vec<Vec<u8>> = Vec::with_capacity(records.len());
        for (index, record) in records.iter().enumerate() {
            let new_offset = out.len();
            if new_offset > u32::MAX as usize {
                return Err(ConsorsOfficeError::PayloadTooLarge {
                    actual: new_offset,
                    max: u32::MAX as usize,
                });
            }
            if index == *target_idx {
                let time_date = &bytes[record.local_offset + 10..record.local_offset + 14];
                let flags = record.local_flags & 0x0800;
                let mut local = Vec::with_capacity(30 + name.len() + payload.len());
                local.extend_from_slice(&Self::LOCAL_FILE_HEADER_SIG.to_le_bytes());
                local.extend_from_slice(&Self::VERSION_NEEDED.to_le_bytes());
                local.extend_from_slice(&flags.to_le_bytes());
                local.extend_from_slice(&method.to_le_bytes());
                local.extend_from_slice(time_date);
                local.extend_from_slice(&crc.to_le_bytes());
                local.extend_from_slice(&(payload.len() as u32).to_le_bytes());
                local.extend_from_slice(&(new_data.len() as u32).to_le_bytes());
                local.extend_from_slice(&(name.len() as u16).to_le_bytes());
                local.extend_from_slice(&0u16.to_le_bytes());
                local.extend_from_slice(name);
                local.extend_from_slice(payload);
                out.extend_from_slice(&local);

                let mut central = Vec::with_capacity(46 + name.len());
                central.extend_from_slice(&Self::CENTRAL_DIR_HEADER_SIG.to_le_bytes());
                central
                    .extend_from_slice(&bytes[record.central_start + 4..record.central_start + 6]);
                central.extend_from_slice(&Self::VERSION_NEEDED.to_le_bytes());
                central.extend_from_slice(&flags.to_le_bytes());
                central.extend_from_slice(&method.to_le_bytes());
                central.extend_from_slice(time_date);
                central.extend_from_slice(&crc.to_le_bytes());
                central.extend_from_slice(&(payload.len() as u32).to_le_bytes());
                central.extend_from_slice(&(new_data.len() as u32).to_le_bytes());
                central.extend_from_slice(&(name.len() as u16).to_le_bytes());
                central.extend_from_slice(&0u16.to_le_bytes());
                central.extend_from_slice(&0u16.to_le_bytes());
                central.extend_from_slice(&0u16.to_le_bytes());
                central.extend_from_slice(&0u16.to_le_bytes());
                central.extend_from_slice(
                    &bytes[record.central_start + 38..record.central_start + 42],
                );
                central.extend_from_slice(&(new_offset as u32).to_le_bytes());
                central.extend_from_slice(name);
                central_entries.push(central);
            } else {
                let local_name_len = read_u16_le(bytes, record.local_offset + 26)? as usize;
                let local_extra_len = read_u16_le(bytes, record.local_offset + 28)? as usize;
                let header_end = record
                    .local_offset
                    .checked_add(30 + local_name_len + local_extra_len)
                    .ok_or_else(|| {
                        ConsorsOfficeError::CorruptedContainer(
                            "ZIP 로컬 헤더 크기 오버플로".to_string(),
                        )
                    })?;
                if header_end > bytes.len()
                    || (record.comp_size > 0 && header_end != record.data_start)
                {
                    return Err(ConsorsOfficeError::CorruptedContainer(format!(
                        "ZIP 엔트리({}) 로컬 헤더와 데이터 위치가 일치하지 않습니다.",
                        record.path
                    )));
                }
                let payload_start = if record.comp_size > 0 {
                    record.data_start
                } else {
                    header_end
                };
                let payload = &bytes[payload_start..payload_start + record.comp_size];
                if record.method == Self::METHOD_STORE {
                    let actual_crc = Self::crc32(payload);
                    if actual_crc != record.expected_crc {
                        return Err(ConsorsOfficeError::CorruptedContainer(format!(
                            "ZIP 엔트리({}) CRC-32 체크섬 불일치 (expected: {:#010x}, actual: {:#010x})",
                            record.path, record.expected_crc, actual_crc
                        )));
                    }
                } else if verify_copied_entries {
                    Self::verify_copied_deflate_entry(record, payload, policy)?;
                }
                let mut local = bytes[record.local_offset..header_end].to_vec();
                let flags = record.local_flags & !0x0008;
                local[6..8].copy_from_slice(&flags.to_le_bytes());
                local[14..18].copy_from_slice(&record.expected_crc.to_le_bytes());
                local[18..22].copy_from_slice(&(record.comp_size as u32).to_le_bytes());
                local[22..26].copy_from_slice(&(record.uncomp_size as u32).to_le_bytes());
                out.extend_from_slice(&local);
                out.extend_from_slice(payload);
                let mut central = bytes[record.central_start..record.central_end].to_vec();
                let central_flags = read_u16_le(&central, 8)? & !0x0008;
                central[8..10].copy_from_slice(&central_flags.to_le_bytes());
                central[42..46].copy_from_slice(&(new_offset as u32).to_le_bytes());
                central_entries.push(central);
            }
        }
        let cd_start = out.len();
        for central in &central_entries {
            out.extend_from_slice(central);
        }
        let cd_size = out.len() - cd_start;
        if records.len() > u16::MAX as usize
            || cd_start > u32::MAX as usize
            || cd_size > u32::MAX as usize
        {
            return Err(ConsorsOfficeError::PayloadTooLarge {
                actual: out.len(),
                max: u32::MAX as usize,
            });
        }
        out.extend_from_slice(&Self::END_OF_CENTRAL_DIR_SIG.to_le_bytes());
        out.extend_from_slice(&0u16.to_le_bytes());
        out.extend_from_slice(&0u16.to_le_bytes());
        out.extend_from_slice(&(records.len() as u16).to_le_bytes());
        out.extend_from_slice(&(records.len() as u16).to_le_bytes());
        out.extend_from_slice(&(cd_size as u32).to_le_bytes());
        out.extend_from_slice(&(cd_start as u32).to_le_bytes());
        out.extend_from_slice(&0u16.to_le_bytes());
        debug_assert!(Self::verify_structure(&out, policy).is_ok());
        Ok(out)
    }

    fn verify_copied_deflate_entry(
        record: &CentralRecord,
        payload: &[u8],
        policy: &ZipSecurityPolicy,
    ) -> Result<(), ConsorsOfficeError> {
        let (max_single, _) = policy.limits(policy.slot(&record.path));
        let max_output = usize::try_from(max_single).unwrap_or(usize::MAX);
        let decompressed =
            crate::deflate::inflate_raw_sized(payload, max_output, record.uncomp_size)?;
        if decompressed.len() != record.uncomp_size {
            return Err(ConsorsOfficeError::CorruptedContainer(format!(
                "Deflate 엔트리({}) 복원 크기 불일치 (expected: {}, actual: {})",
                record.path,
                record.uncomp_size,
                decompressed.len()
            )));
        }
        let actual_crc = Self::crc32(&decompressed);
        if actual_crc != record.expected_crc {
            return Err(ConsorsOfficeError::CorruptedContainer(format!(
                "ZIP 엔트리({}) CRC-32 체크섬 불일치 (expected: {:#010x}, actual: {:#010x})",
                record.path, record.expected_crc, actual_crc
            )));
        }
        Ok(())
    }

    fn unpack_each_selected(
        bytes: &[u8],
        policy: &ZipSecurityPolicy,
        mut path_filter: impl FnMut(&str) -> bool,
        mut visit: impl FnMut(ZipArchiveEntry) -> bool,
    ) -> Result<bool, ConsorsOfficeError> {
        let records = Self::collect_records(bytes, policy)?;
        let mut totals = [0_u64; ZIP_BUDGET_SLOTS];

        for record in records {
            if !path_filter(&record.path) {
                continue;
            }

            let slot = policy.slot(&record.path);
            let (max_single, max_total) = policy.limits(slot);
            let compressed_slice = &bytes[record.data_start..record.data_start + record.comp_size];
            let payload = if record.method == Self::METHOD_STORE {
                compressed_slice.to_vec()
            } else {
                // The crate's own entry reader inflates without an output limit, so the raw bytes
                // go through the budgeted inflater instead.
                let decompressed = crate::deflate::inflate_raw_sized(
                    compressed_slice,
                    max_single as usize,
                    record.uncomp_size,
                )?;
                if decompressed.len() != record.uncomp_size {
                    return Err(ConsorsOfficeError::CorruptedContainer(format!(
                        "Deflate 엔트리({}) 복원 크기 불일치 (expected: {}, actual: {})",
                        record.path,
                        record.uncomp_size,
                        decompressed.len()
                    )));
                }
                decompressed
            };

            totals[slot] = totals[slot].saturating_add(payload.len() as u64);
            if totals[slot] > max_total {
                return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
                    "ZIP 컨테이너의 누적 해제 크기({} bytes)가 허용 한도({})를 초과했습니다.",
                    totals[slot],
                    crate::zip_policy::byte_limit_label(max_total)
                )));
            }

            let actual_crc = Self::crc32(&payload);
            if actual_crc != record.expected_crc {
                return Err(ConsorsOfficeError::CorruptedContainer(format!(
                    "ZIP 엔트리({}) CRC-32 체크섬 불일치 (expected: {:#010x}, actual: {:#010x})",
                    record.path, record.expected_crc, actual_crc
                )));
            }

            if visit(ZipArchiveEntry {
                path: record.path,
                data: payload,
                crc32: actual_crc,
            }) {
                return Ok(true);
            }
        }

        Ok(false)
    }

    /// Reads the raw central directory record at `start` and requires it to say what the crate
    /// reports for `file` (name, method, flags, CRC, 32-bit sizes, local offset), with none of the
    /// extra fields that make the crate replace those values (ZIP64, Unicode path, AES). Returns
    /// where the record ends.
    fn check_central_record<R: std::io::Read>(
        bytes: &[u8],
        start: usize,
        cd_end: usize,
        file: &zip::read::ZipFile<'_, R>,
    ) -> Result<usize, ConsorsOfficeError> {
        let corrupt = |what: &str| {
            ConsorsOfficeError::CorruptedContainer(format!("PKZIP Central Directory {what}"))
        };
        if start.checked_add(46).is_none_or(|end| end > cd_end) {
            return Err(corrupt("헤더가 절단되었습니다."));
        }
        if read_u32_le(bytes, start)? != Self::CENTRAL_DIR_HEADER_SIG {
            return Err(corrupt("시그니처(0x02014B50) 불일치"));
        }
        let name_len = read_u16_le(bytes, start + 28)? as usize;
        let extra_len = read_u16_le(bytes, start + 30)? as usize;
        let comment_len = read_u16_le(bytes, start + 32)? as usize;
        let name_end = start + 46 + name_len;
        let extra_end = name_end + extra_len;
        let end = extra_end + comment_len;
        if end > cd_end {
            return Err(corrupt("엔트리 경계 초과"));
        }
        let mut extra = &bytes[name_end..extra_end];
        while extra.len() >= 4 {
            let tag = u16::from_le_bytes([extra[0], extra[1]]);
            let len = usize::from(u16::from_le_bytes([extra[2], extra[3]]));
            if matches!(tag, EXTRA_ZIP64 | EXTRA_UNICODE_PATH | EXTRA_AES) {
                return Err(ConsorsOfficeError::SecurityViolation(format!(
                    "ZIP Central Directory 부가 필드(0x{tag:04X})는 크기·이름·압축 방식을 바꿀 수 있어 허용하지 않습니다."
                )));
            }
            extra = extra
                .get(4 + len..)
                .ok_or_else(|| corrupt("부가 필드 길이 초과"))?;
        }
        let agrees = read_u16_le(bytes, start + 8)? & 1 == u16::from(file.encrypted())
            && Some(read_u16_le(bytes, start + 10)?) == method_id(file.compression())
            && u64::from(read_u32_le(bytes, start + 16)?) == u64::from(file.crc32())
            && u64::from(read_u32_le(bytes, start + 20)?) == file.compressed_size()
            && u64::from(read_u32_le(bytes, start + 24)?) == file.size()
            && u64::from(read_u32_le(bytes, start + 42)?) == file.header_start()
            && &bytes[start + 46..name_end] == file.name_raw();
        if !agrees {
            return Err(ConsorsOfficeError::SecurityViolation(
                "ZIP Central Directory 원시 기록이 크레이트가 읽은 값과 다릅니다.".to_string(),
            ));
        }
        Ok(end)
    }

    /// Cross-checks the local file header of `record` against its central directory entry (the
    /// crate reads the directory and ignores the local copy) and returns where its data ends.
    fn check_local_header(
        bytes: &[u8],
        record: &CentralRecord,
        cd_offset: usize,
    ) -> Result<usize, ConsorsOfficeError> {
        let (path, local_offset) = (&record.path, record.local_offset);
        if record.method == Self::METHOD_STORE && record.comp_size != record.uncomp_size {
            return Err(ConsorsOfficeError::CorruptedContainer(format!(
                "Store 엔트리({path})의 압축 크기({})와 원본 크기({})가 일치하지 않습니다.",
                record.comp_size, record.uncomp_size
            )));
        }
        if local_offset + 30 > cd_offset {
            return Err(ConsorsOfficeError::CorruptedContainer(format!(
                "ZIP 로컬 파일 헤더 오프셋({local_offset})이 유효하지 않습니다."
            )));
        }
        if read_u32_le(bytes, local_offset)? != Self::LOCAL_FILE_HEADER_SIG {
            return Err(ConsorsOfficeError::CorruptedContainer(
                "PKZIP 로컬 파일 헤더 시그니처(0x04034B50) 불일치".to_string(),
            ));
        }
        let local_flags = read_u16_le(bytes, local_offset + 6)?;
        if (local_flags & 0x0001) != 0 {
            return Err(ConsorsOfficeError::EncryptedDocumentUnsupported(
                crate::DocumentFormat::Docx,
            ));
        }
        if read_u16_le(bytes, local_offset + 8)? != record.method {
            return Err(ConsorsOfficeError::SecurityViolation(format!(
                "ZIP 로컬 파일 헤더와 Central Directory 압축 방식 불일치: {path}"
            )));
        }
        let metadata_matches = read_u32_le(bytes, local_offset + 14)? == record.expected_crc
            && read_u32_le(bytes, local_offset + 18)? as usize == record.comp_size
            && read_u32_le(bytes, local_offset + 22)? as usize == record.uncomp_size;
        if (local_flags & 0x0008) == 0 && !metadata_matches {
            return Err(ConsorsOfficeError::SecurityViolation(format!(
                "ZIP 로컬 파일 헤더와 Central Directory 크기/CRC 메타데이터 불일치: {path}"
            )));
        }
        let local_name_len = read_u16_le(bytes, local_offset + 26)? as usize;
        let name_start = local_offset + 30;
        let name_end = name_start + local_name_len;
        if name_end > cd_offset || &bytes[name_start..name_end] != path.as_bytes() {
            return Err(ConsorsOfficeError::SecurityViolation(format!(
                "ZIP 로컬 파일 헤더와 Central Directory 엔트리 경로 불일치: {path}"
            )));
        }
        let data_end = record.data_start.saturating_add(record.comp_size);
        if data_end > cd_offset {
            return Err(ConsorsOfficeError::CorruptedContainer(format!(
                "ZIP 엔트리({path}) 데이터가 Central Directory 경계를 침범합니다."
            )));
        }
        Ok(data_end)
    }

    fn find_eocd_offset(bytes: &[u8]) -> Option<usize> {
        find_end_record(bytes)
    }
}

#[inline]
fn read_u16_le(bytes: &[u8], offset: usize) -> Result<u16, ConsorsOfficeError> {
    if offset + 2 > bytes.len() {
        return Err(ConsorsOfficeError::CorruptedContainer(
            "ZIP u16 읽기 범위 초과".to_string(),
        ));
    }
    Ok(u16::from_le_bytes([bytes[offset], bytes[offset + 1]]))
}

#[inline]
fn read_u32_le(bytes: &[u8], offset: usize) -> Result<u32, ConsorsOfficeError> {
    if offset + 4 > bytes.len() {
        return Err(ConsorsOfficeError::CorruptedContainer(
            "ZIP u32 읽기 범위 초과".to_string(),
        ));
    }
    Ok(u32::from_le_bytes([
        bytes[offset],
        bytes[offset + 1],
        bytes[offset + 2],
        bytes[offset + 3],
    ]))
}

const EXTRA_ZIP64: u16 = 0x0001;
const EXTRA_AES: u16 = 0x9901;
const EXTRA_UNICODE_PATH: u16 = 0x7075;

/// What the central directory says about one entry, with the offsets the crate resolved.
struct CentralRecord {
    path: String,
    method: u16,
    expected_crc: u32,
    comp_size: usize,
    uncomp_size: usize,
    local_offset: usize,
    local_end: usize,
    local_flags: u16,
    data_start: usize,
    central_start: usize,
    central_end: usize,
}

/// The method numbers this reader accepts. Without a compression feature the crate reports
/// DEFLATE as an unsupported method, which still compares equal to its constant.
fn method_id(method: CompressionMethod) -> Option<u16> {
    if method == CompressionMethod::STORE {
        Some(ZipArchiveCodec::METHOD_STORE)
    } else if method == CompressionMethod::DEFLATE {
        Some(ZipArchiveCodec::METHOD_DEFLATE)
    } else {
        None
    }
}

fn zip_read_error(err: ZipError) -> ConsorsOfficeError {
    ConsorsOfficeError::CorruptedContainer(format!("PKZIP 아카이브를 읽을 수 없습니다: {err}"))
}

fn zip_write_error(err: ZipError) -> ConsorsOfficeError {
    ConsorsOfficeError::InvalidArgument(format!("PKZIP 아카이브를 쓸 수 없습니다: {err}"))
}

#[cfg(test)]
mod tests;
