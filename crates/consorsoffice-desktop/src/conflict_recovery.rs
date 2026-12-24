//! Conflict recovery document writer (PD-541).
//!
//! When an in-place save detects that the tracked file on disk was modified or removed externally
//! (`DiskState::Changed` / `DiskState::Missing`), unsynced local edits can be preserved in a
//! separate conflict recovery document (`<stem> (충돌 복구 YYYYMMDD-HHMMSS).<ext>`) without
//! overwriting the externally changed original file.
//!
//! Security & fail-closed invariants:
//! - Creates every recovery file with `O_CREAT | O_EXCL` (`claim_new_file`) so an existing file is
//!   never overwritten; retries with `-2..=-64` suffixes on collision.
//! - Refuses symbolic links on parent directories and sensitive credential directories.
//! - Falls back to `<app_data_dir>/conflict-recovery/` (bounded to 64 files) if the original
//!   parent directory is missing or read-only.
//! - WebView callers receive only the resulting file name, never a filesystem path (PD-088).

use crate::save_error::SaveError;
use crate::save_file::{
    claim_new_file, ensure_safe_symlink_target, in_sensitive_credential_dir,
    is_windows_reserved_stem, write_claimed_file, Written, MAX_SAVE_BYTES,
};
use crate::tracked_files::Fingerprint;
use std::fs;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

/// Suffix label placed inside conflict recovery filenames.
pub const CONFLICT_SUFFIX_LABEL: &str = "충돌 복구";
/// Maximum collision-disambiguation attempts for one save.
const MAX_CONFLICT_NAME_ATTEMPTS: u32 = 64;
/// Maximum conflict recovery files allowed inside the app-data fallback directory.
pub const MAX_FALLBACK_CONFLICT_FILES: usize = 64;
const FALLBACK_DIR_NAME: &str = "conflict-recovery";

/// Formats Unix seconds as UTC `YYYYMMDD-HHMMSS` using Howard Hinnant's civil-from-days formula
/// (pure integer arithmetic, zero external dependencies).
pub fn format_utc_stamp(unix_secs: u64) -> String {
    let days = (unix_secs / 86_400) as i64;
    let rem = unix_secs % 86_400;
    let hour = rem / 3_600;
    let minute = (rem % 3_600) / 60;
    let second = rem % 60;

    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365;
    let mut year = (yoe as i64) + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    if month <= 2 {
        year += 1;
    }
    format!("{year:04}{month:02}{day:02}-{hour:02}{minute:02}{second:02}")
}

fn now_unix_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_secs())
}

/// Sanitizes stem & extension from `original` and builds the conflict recovery file name for
/// `attempt` (1 => `<stem> (충돌 복구 <stamp>).<ext>`, 2.. => `...-<attempt>.<ext>`).
pub fn build_conflict_file_name(original: &Path, stamp: &str, attempt: u32) -> String {
    let raw_stem = original
        .file_stem()
        .and_then(std::ffi::OsStr::to_str)
        .unwrap_or("문서")
        .trim();
    let mut stem: String = raw_stem
        .chars()
        .filter(|c| {
            !c.is_control() && !matches!(c, '/' | '\\' | '<' | '>' | ':' | '"' | '|' | '?' | '*')
        })
        .take(80)
        .collect();
    if stem.is_empty() || stem == "." || stem == ".." || is_windows_reserved_stem(&stem) {
        stem = "문서".to_string();
    }
    let ext = original
        .extension()
        .and_then(std::ffi::OsStr::to_str)
        .filter(|e| !e.is_empty() && e.len() <= 8 && e.chars().all(|c| c.is_ascii_alphanumeric()))
        .unwrap_or("docx");
    if attempt <= 1 {
        format!("{stem} ({CONFLICT_SUFFIX_LABEL} {stamp}).{ext}")
    } else {
        format!("{stem} ({CONFLICT_SUFFIX_LABEL} {stamp}-{attempt}).{ext}")
    }
}

fn check_safe_dir(dir: &Path) -> std::io::Result<()> {
    let meta = fs::symlink_metadata(dir)?;
    if meta.file_type().is_symlink() || !meta.is_dir() {
        return Err(std::io::Error::new(
            std::io::ErrorKind::PermissionDenied,
            "복구 문서 저장 폴더가 심볼릭 링크이거나 디렉터리가 아닙니다.",
        ));
    }
    #[expect(
        clippy::disallowed_methods,
        reason = "internal credential-directory boundary check before writing conflict recovery file"
    )]
    let canon = fs::canonicalize(dir)?;
    if in_sensitive_credential_dir(&canon) {
        return Err(std::io::Error::new(
            std::io::ErrorKind::PermissionDenied,
            "민감한 자격증명 폴더에는 복구 문서를 저장할 수 없습니다.",
        ));
    }
    Ok(())
}

fn write_exclusive_in_dir(
    dir: &Path,
    original: &Path,
    bytes: &[u8],
    stamp: &str,
) -> std::io::Result<(PathBuf, Written)> {
    check_safe_dir(dir)?;
    let mut last_err = None;
    for attempt in 1..=MAX_CONFLICT_NAME_ATTEMPTS {
        let name = build_conflict_file_name(original, stamp, attempt);
        let candidate = dir.join(&name);
        ensure_safe_symlink_target(&candidate)?;
        match claim_new_file(&candidate) {
            Ok(mut file) => {
                if let Err(err) = write_claimed_file(&mut file, bytes) {
                    drop(file);
                    let _ = fs::remove_file(&candidate);
                    return Err(err);
                }
                drop(file);
                #[cfg(unix)]
                crate::save_file::sync_parent_dir(&candidate);
                let fingerprint = fs::metadata(&candidate)
                    .ok()
                    .map(|meta| Fingerprint::from_metadata_and_bytes(&meta, bytes));
                return Ok((
                    candidate,
                    Written {
                        bytes: bytes.len(),
                        fingerprint,
                    },
                ));
            }
            Err(err) if err.kind() == std::io::ErrorKind::AlreadyExists => last_err = Some(err),
            Err(err) => return Err(err),
        }
    }
    Err(last_err.unwrap_or_else(|| std::io::ErrorKind::AlreadyExists.into()))
}

fn ensure_fallback_dir(base_data_dir: &Path) -> std::io::Result<PathBuf> {
    let dir = base_data_dir.join(FALLBACK_DIR_NAME);
    if let Ok(meta) = fs::symlink_metadata(&dir) {
        if meta.file_type().is_symlink() || !meta.is_dir() {
            return Err(std::io::Error::new(
                std::io::ErrorKind::PermissionDenied,
                "복구 폴더가 심볼릭 링크입니다.",
            ));
        }
    } else {
        fs::create_dir_all(&dir)?;
    }
    check_safe_dir(&dir)?;
    let count = fs::read_dir(&dir)?
        .filter_map(Result::ok)
        .filter(|e| e.file_type().is_ok_and(|t| t.is_file()))
        .count();
    if count >= MAX_FALLBACK_CONFLICT_FILES {
        return Err(std::io::Error::other(format!(
            "충돌 복구 보관함 한도({MAX_FALLBACK_CONFLICT_FILES}개)를 초과했습니다."
        )));
    }
    Ok(dir)
}

/// Writes unsynced local `bytes` into a separate collision-safe conflict recovery document.
///
/// Prefers the sibling directory of `original`; when the original folder is missing, read-only,
/// or rejected (for example, deleted externally), falls back to `<fallback_data_dir>/conflict-recovery/`.
pub fn write_conflict_copy(
    original: &Path,
    bytes: &[u8],
    fallback_data_dir: Option<&Path>,
) -> Result<(PathBuf, Written), SaveError> {
    write_conflict_copy_at(original, bytes, fallback_data_dir, now_unix_secs())
}

/// Deterministic timestamp variant used by unit tests.
pub fn write_conflict_copy_at(
    original: &Path,
    bytes: &[u8],
    fallback_data_dir: Option<&Path>,
    unix_secs: u64,
) -> Result<(PathBuf, Written), SaveError> {
    if bytes.is_empty() || bytes.len() > MAX_SAVE_BYTES {
        let err = std::io::Error::new(
            std::io::ErrorKind::InvalidInput,
            "충돌 복구 문서 크기가 허용 범위를 벗어났습니다.",
        );
        return Err(SaveError::from_io(original, &err));
    }
    let stamp = format_utc_stamp(unix_secs);
    let sibling_attempt = original
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .map(|parent| write_exclusive_in_dir(parent, original, bytes, &stamp));

    match sibling_attempt {
        Some(Ok(saved)) => Ok(saved),
        Some(Err(sibling_err)) => {
            if let Some(base_dir) = fallback_data_dir {
                if let Ok(fallback) = ensure_fallback_dir(base_dir) {
                    if let Ok(saved) = write_exclusive_in_dir(&fallback, original, bytes, &stamp) {
                        return Ok(saved);
                    }
                }
            }
            Err(SaveError::from_io(original, &sibling_err))
        }
        None => {
            if let Some(base_dir) = fallback_data_dir {
                let fallback = ensure_fallback_dir(base_dir)
                    .map_err(|err| SaveError::from_io(original, &err))?;
                write_exclusive_in_dir(&fallback, original, bytes, &stamp)
                    .map_err(|err| SaveError::from_io(original, &err))
            } else {
                let err = std::io::Error::new(
                    std::io::ErrorKind::NotFound,
                    "충돌 복구 문서를 저장할 폴더를 찾을 수 없습니다.",
                );
                Err(SaveError::from_io(original, &err))
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::save_file::{
        save_in_place_with_conflict_recovery, ConflictAction, InPlaceConflictResult,
    };
    use crate::tracked_files::{DiskState, Fingerprint};

    fn scratch(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "consorsoffice-conflict-{tag}-{}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn utc_stamp_formats_known_epoch_and_leap_day() {
        assert_eq!(format_utc_stamp(0), "19700101-000000");
        // 2024-02-29 12:34:56 UTC = 1709210096
        assert_eq!(format_utc_stamp(1_709_210_096), "20240229-123456");
    }

    #[test]
    fn external_change_preserves_original_and_archives_local_edits_in_separate_document() {
        let dir = scratch("archive");
        let original = dir.join("보고서.docx");
        fs::write(&original, b"v1-opened").unwrap();
        let opened_fp = Fingerprint::of(&original).unwrap();

        // Another app modifies the file on disk while the user has unsynced edits in memory.
        fs::write(&original, b"v2-external-change").unwrap();

        let mut saw_state = None;
        let outcome = save_in_place_with_conflict_recovery(
            &original,
            &opened_fp,
            b"v2-local-unsynced-edits",
            None,
            |state| {
                saw_state = Some(state);
                ConflictAction::SaveConflictCopy
            },
        )
        .unwrap();

        assert_eq!(saw_state, Some(DiskState::Changed));
        let InPlaceConflictResult::ConflictSaved {
            recovery_path,
            written,
        } = outcome
        else {
            panic!("expected ConflictSaved, got {outcome:?}");
        };
        assert_eq!(written.bytes, b"v2-local-unsynced-edits".len());
        // Original externally modified file MUST stay untouched.
        assert_eq!(fs::read(&original).unwrap(), b"v2-external-change");
        // Separate recovery document MUST hold the unsynced local input.
        assert_ne!(recovery_path, original);
        assert_eq!(
            fs::read(&recovery_path).unwrap(),
            b"v2-local-unsynced-edits"
        );
        let name = recovery_path.file_name().unwrap().to_string_lossy();
        assert!(name.starts_with("보고서 (충돌 복구 "), "{name}");
        assert!(name.ends_with(".docx"), "{name}");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn repeated_conflict_saves_at_same_second_disambiguate_without_overwriting() {
        let dir = scratch("collision");
        let original = dir.join("계약서.docx");
        fs::write(&original, b"orig").unwrap();

        let (p1, _) = write_conflict_copy_at(&original, b"local-1", None, 1_709_210_096).unwrap();
        let (p2, _) = write_conflict_copy_at(&original, b"local-2", None, 1_709_210_096).unwrap();
        assert_ne!(p1, p2);
        assert_eq!(fs::read(&p1).unwrap(), b"local-1");
        assert_eq!(fs::read(&p2).unwrap(), b"local-2");
        assert!(p2
            .file_name()
            .unwrap()
            .to_string_lossy()
            .contains("20240229-123456-2"));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn missing_original_folder_falls_back_to_app_data_conflict_dir() {
        let dir = scratch("fallback");
        let missing_parent = dir.join("deleted-folder");
        let original = missing_parent.join("회의록.docx");
        let app_data = dir.join("app-data");
        fs::create_dir_all(&app_data).unwrap();

        let (saved_path, written) =
            write_conflict_copy_at(&original, b"unsynced-notes", Some(&app_data), 1_709_210_096)
                .unwrap();
        assert_eq!(written.bytes, b"unsynced-notes".len());
        assert!(saved_path.starts_with(app_data.join(FALLBACK_DIR_NAME)));
        assert_eq!(fs::read(&saved_path).unwrap(), b"unsynced-notes");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn missing_original_archives_local_edits_without_recreating_original() {
        let dir = scratch("missing-copy");
        let original = dir.join("삭제됨.hwp");
        fs::write(&original, b"v1-opened").unwrap();
        let opened_fp = Fingerprint::of(&original).unwrap();
        fs::remove_file(&original).unwrap();

        let mut saw_state = None;
        let outcome = save_in_place_with_conflict_recovery(
            &original,
            &opened_fp,
            b"unsynced-local-edits",
            None,
            |state| {
                saw_state = Some(state);
                ConflictAction::SaveConflictCopy
            },
        )
        .unwrap();

        assert_eq!(saw_state, Some(DiskState::Missing));
        let InPlaceConflictResult::ConflictSaved {
            recovery_path,
            written,
        } = outcome
        else {
            panic!("expected ConflictSaved, got {outcome:?}");
        };
        assert_eq!(written.bytes, b"unsynced-local-edits".len());
        assert!(!original.exists(), "missing original must not be recreated");
        assert_ne!(recovery_path, original);
        assert_eq!(fs::read(&recovery_path).unwrap(), b"unsynced-local-edits");
        let name = recovery_path.file_name().unwrap().to_string_lossy();
        assert!(name.starts_with("삭제됨 (충돌 복구 "), "{name}");
        assert!(name.ends_with(".hwp"), "{name}");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn overwrite_churn_limit_archives_local_edits_instead_of_overwriting() {
        let dir = scratch("churn-copy");
        let original = dir.join("계속변경.hwpx");
        fs::write(&original, b"v1-opened").unwrap();
        let opened_fp = Fingerprint::of(&original).unwrap();
        fs::write(&original, b"external-0").unwrap();

        let mut asked = 0;
        let outcome = save_in_place_with_conflict_recovery(
            &original,
            &opened_fp,
            b"unsynced-local-edits",
            None,
            |_state| {
                asked += 1;
                fs::write(&original, format!("external-{asked}").as_bytes()).unwrap();
                ConflictAction::Overwrite
            },
        )
        .unwrap();

        assert_eq!(asked, 3, "matches MAX_CONFIRMATIONS re-asks");
        assert_eq!(fs::read(&original).unwrap(), b"external-3");
        let InPlaceConflictResult::ConflictSaved {
            recovery_path,
            written,
        } = outcome
        else {
            panic!("expected ConflictSaved, got {outcome:?}");
        };
        assert_eq!(written.bytes, b"unsynced-local-edits".len());
        assert_ne!(recovery_path, original);
        assert_eq!(fs::read(&recovery_path).unwrap(), b"unsynced-local-edits");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn conflict_file_name_sanitizes_unsafe_stem_and_defaults_bad_extension() {
        assert_eq!(
            build_conflict_file_name(Path::new("/tmp/a/b:c*d?.docx"), "20261224-120000", 1),
            "bcd (충돌 복구 20261224-120000).docx"
        );
        assert_eq!(
            build_conflict_file_name(Path::new("CON.verylongext"), "stamp", 1),
            "문서 (충돌 복구 stamp).docx"
        );
        assert_eq!(
            build_conflict_file_name(Path::new("보고서.HWP"), "stamp", 2),
            "보고서 (충돌 복구 stamp-2).HWP"
        );
    }

    #[test]
    fn fallback_directory_refuses_writes_past_its_file_limit() {
        let dir = scratch("fallback-limit");
        let app_data = dir.join("app-data");
        let fallback = app_data.join(FALLBACK_DIR_NAME);
        fs::create_dir_all(&fallback).unwrap();
        for index in 0..MAX_FALLBACK_CONFLICT_FILES {
            fs::write(fallback.join(format!("old-{index}.docx")), b"old").unwrap();
        }
        let original = dir.join("deleted-folder").join("보고서.docx");

        let err = write_conflict_copy_at(&original, b"local", Some(&app_data), 1_709_210_096)
            .unwrap_err();
        assert!(err.to_string().contains("보고서.docx"), "{err}");
        assert!(!original.exists());
        let _ = fs::remove_dir_all(&dir);
    }

    #[cfg(unix)]
    #[test]
    fn refuses_symlink_parent_directory_and_falls_back_safely() {
        let dir = scratch("symlink");
        let real = dir.join("real");
        fs::create_dir_all(&real).unwrap();
        let link_dir = dir.join("link-dir");
        std::os::unix::fs::symlink(&real, &link_dir).unwrap();
        let app_data = dir.join("app-data");
        fs::create_dir_all(&app_data).unwrap();

        let target = link_dir.join("doc.docx");
        // Without fallback, symlink parent is refused fail-closed.
        assert!(write_conflict_copy_at(&target, b"local", None, 1_709_210_096).is_err());
        // With fallback, unsynced local input is safely stored in app_data/conflict-recovery.
        let (saved_path, _) =
            write_conflict_copy_at(&target, b"local", Some(&app_data), 1_709_210_096).unwrap();
        assert!(saved_path.starts_with(app_data.join(FALLBACK_DIR_NAME)));
        assert_eq!(fs::read(&saved_path).unwrap(), b"local");
        let _ = fs::remove_dir_all(&dir);
    }
}
