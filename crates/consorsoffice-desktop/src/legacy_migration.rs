//! One-time legacy app-data directory migration from `com.aquilaxk.easyoffice` to
//! `com.aquilaxk.consorsoffice` (PD-535).
//!
//! Preserves existing user settings, recent documents, copilot preferences, update-check state,
//! crash recovery snapshots, and saved user templates when upgrading from an earlier pre-rename
//! build. Runs at desktop startup before any state loader reads `<app_data_dir>`.
//!
//! Fail-Closed invariants:
//! - Only allowlisted top-level files (`recent-documents.json`, `copilot-prefs.json`,
//!   `update-check.json`, `window-state.bin`) and allowlisted single-level subdirectories
//!   (`recovery`, `user-templates`) are copied.
//! - Symlinks at the directory, subdirectory, or entry level are skipped (never followed).
//! - Existing files in the destination directory are never overwritten.
//! - Count, single-file byte, and total byte ceilings bound all disk I/O.
//! - A `legacy-migration-v1.done` marker is written only after a clean pass so later user
//!   deletions never resurrect legacy data on subsequent launches.

use crate::save_file::write_document_bytes;
use std::ffi::OsStr;
use std::fs::{self, File};
use std::io::Read;
use std::path::Path;

pub const LEGACY_APP_IDENTIFIER: &str = "com.aquilaxk.easyoffice";
pub const CURRENT_APP_IDENTIFIER: &str = "com.aquilaxk.consorsoffice";

const MARKER_FILE_NAME: &str = "legacy-migration-v1.done";
const ALLOWLIST_FILES: &[&str] = &[
    "recent-documents.json",
    "copilot-prefs.json",
    "update-check.json",
    "window-state.bin",
];
const ALLOWLIST_SUBDIRS: &[&str] = &["recovery", "user-templates"];

const MAX_MIGRATED_FILES: usize = 256;
const MAX_SINGLE_FILE_BYTES: u64 = 16 * 1_048_576;
const MAX_TOTAL_BYTES: u64 = 128 * 1_048_576;

#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub struct MigrationReport {
    pub copied_files: usize,
    pub kept_existing: usize,
    pub skipped_unsafe: usize,
    pub failed_files: usize,
    pub already_done: bool,
}

fn is_non_symlink_dir(path: &Path) -> bool {
    fs::symlink_metadata(path)
        .map(|meta| !meta.file_type().is_symlink() && meta.is_dir())
        .unwrap_or(false)
}

fn is_safe_entry_name(name: &OsStr) -> bool {
    let Some(s) = name.to_str() else {
        return false;
    };
    !s.is_empty()
        && s != "."
        && s != ".."
        && !s.starts_with('.')
        && !s.contains('/')
        && !s.contains('\\')
        && !s.chars().any(char::is_control)
}

fn read_bounded_regular_file(path: &Path, remaining_total: u64) -> Option<Vec<u8>> {
    let meta = fs::symlink_metadata(path).ok()?;
    if meta.file_type().is_symlink() || !meta.is_file() {
        return None;
    }
    let limit = MAX_SINGLE_FILE_BYTES.min(remaining_total);
    if meta.len() > limit {
        return None;
    }
    let file = File::open(path).ok()?;
    let mut buf = Vec::with_capacity(usize::try_from(meta.len()).unwrap_or(0));
    file.take(limit.saturating_add(1))
        .read_to_end(&mut buf)
        .ok()?;
    if (buf.len() as u64) > limit {
        return None;
    }
    Some(buf)
}

fn copy_one_file(src: &Path, dst: &Path, report: &mut MigrationReport, total_bytes: &mut u64) {
    if report.copied_files >= MAX_MIGRATED_FILES {
        report.skipped_unsafe += 1;
        return;
    }
    if fs::symlink_metadata(dst).is_ok() {
        report.kept_existing += 1;
        return;
    }
    let remaining = MAX_TOTAL_BYTES.saturating_sub(*total_bytes);
    let Some(bytes) = read_bounded_regular_file(src, remaining) else {
        report.skipped_unsafe += 1;
        return;
    };
    if let Some(parent) = dst.parent() {
        if fs::create_dir_all(parent).is_err() {
            report.failed_files += 1;
            return;
        }
    }
    match write_document_bytes(dst, &bytes) {
        Ok(_) => {
            report.copied_files += 1;
            *total_bytes = total_bytes.saturating_add(bytes.len() as u64);
        }
        Err(_) => {
            report.failed_files += 1;
        }
    }
}

/// Copies allowlisted persistent user data from `legacy_dir` into `new_dir` without overwriting
/// existing destination files. Writes a marker on clean completion so subsequent startups stay O(1)
/// and user deletions never resurrect legacy files.
pub fn migrate_app_data_dir_between(legacy_dir: &Path, new_dir: &Path) -> MigrationReport {
    let mut report = MigrationReport::default();
    let marker_path = new_dir.join(MARKER_FILE_NAME);
    if fs::symlink_metadata(&marker_path).is_ok() {
        report.already_done = true;
        return report;
    }
    if legacy_dir == new_dir || !is_non_symlink_dir(legacy_dir) {
        return report;
    }
    if fs::symlink_metadata(new_dir)
        .map(|meta| meta.file_type().is_symlink())
        .unwrap_or(false)
    {
        report.skipped_unsafe += 1;
        return report;
    }
    if fs::create_dir_all(new_dir).is_err() {
        report.failed_files += 1;
        return report;
    }

    let mut total_bytes: u64 = 0;

    for &file_name in ALLOWLIST_FILES {
        let src = legacy_dir.join(file_name);
        if fs::symlink_metadata(&src).is_err() {
            continue;
        }
        copy_one_file(
            &src,
            &new_dir.join(file_name),
            &mut report,
            &mut total_bytes,
        );
    }

    for &subdir in ALLOWLIST_SUBDIRS {
        let src_sub = legacy_dir.join(subdir);
        if fs::symlink_metadata(&src_sub).is_err() {
            continue;
        }
        if !is_non_symlink_dir(&src_sub) {
            report.skipped_unsafe += 1;
            continue;
        }
        let dst_sub = new_dir.join(subdir);
        if fs::symlink_metadata(&dst_sub)
            .map(|meta| meta.file_type().is_symlink())
            .unwrap_or(false)
        {
            report.skipped_unsafe += 1;
            continue;
        }
        let Ok(entries) = fs::read_dir(&src_sub) else {
            report.failed_files += 1;
            continue;
        };
        let mut names: Vec<_> = entries
            .filter_map(Result::ok)
            .map(|entry| entry.file_name())
            .collect();
        names.sort();
        for name in names {
            if !is_safe_entry_name(&name) {
                report.skipped_unsafe += 1;
                continue;
            }
            copy_one_file(
                &src_sub.join(&name),
                &dst_sub.join(&name),
                &mut report,
                &mut total_bytes,
            );
        }
    }

    if report.failed_files == 0 {
        let _ = write_document_bytes(&marker_path, b"migrated-v1\n");
    }
    report
}

/// Migrates sibling `<parent>/com.aquilaxk.easyoffice` data into `new_dir` when `new_dir` ends
/// with `com.aquilaxk.consorsoffice`.
pub fn migrate_legacy_app_data_dir(new_dir: &Path) -> MigrationReport {
    if new_dir.file_name() != Some(OsStr::new(CURRENT_APP_IDENTIFIER)) {
        return MigrationReport::default();
    }
    let Some(parent) = new_dir.parent() else {
        return MigrationReport::default();
    };
    let legacy_dir = parent.join(LEGACY_APP_IDENTIFIER);
    migrate_app_data_dir_between(&legacy_dir, new_dir)
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    #[test]
    fn migrates_all_allowlisted_files_and_subdirs_and_marks_done() {
        let root = tempdir().expect("tempdir");
        let legacy = root.path().join(LEGACY_APP_IDENTIFIER);
        let current = root.path().join(CURRENT_APP_IDENTIFIER);
        fs::create_dir_all(legacy.join("recovery")).unwrap();
        fs::create_dir_all(legacy.join("user-templates")).unwrap();

        fs::write(legacy.join("recent-documents.json"), br#"["/tmp/a.docx"]"#).unwrap();
        fs::write(
            legacy.join("copilot-prefs.json"),
            br#"{"activeProvider":"openai","activeModel":"gpt-4o"}"#,
        )
        .unwrap();
        fs::write(
            legacy.join("update-check.json"),
            br#"{"enabled":false,"lastCheckSecs":1234}"#,
        )
        .unwrap();
        fs::write(legacy.join("window-state.bin"), b"EOWS\x01\x00123456789012").unwrap();
        fs::write(legacy.join("recovery/index.json"), br#"[{"id":"w1"}]"#).unwrap();
        fs::write(legacy.join("recovery/w1.json"), br#"{"dirty":true}"#).unwrap();
        fs::write(
            legacy.join("user-templates/index.json"),
            br#"[{"id":"0123456789abcdef"}]"#,
        )
        .unwrap();
        fs::write(
            legacy.join("user-templates/0123456789abcdef.template"),
            b"PK\x03\x04template",
        )
        .unwrap();
        // Unknown files outside the allowlist are ignored.
        fs::write(legacy.join("unrelated-cache.bin"), b"ignored").unwrap();

        let report = migrate_legacy_app_data_dir(&current);
        assert_eq!(report.copied_files, 8);
        assert_eq!(report.kept_existing, 0);
        assert_eq!(report.failed_files, 0);
        assert!(!report.already_done);
        assert_eq!(
            fs::read(current.join("window-state.bin")).unwrap(),
            b"EOWS\x01\x00123456789012"
        );

        assert_eq!(
            fs::read_to_string(current.join("recent-documents.json")).unwrap(),
            r#"["/tmp/a.docx"]"#
        );
        assert_eq!(
            fs::read_to_string(current.join("copilot-prefs.json")).unwrap(),
            r#"{"activeProvider":"openai","activeModel":"gpt-4o"}"#
        );
        assert_eq!(
            fs::read_to_string(current.join("update-check.json")).unwrap(),
            r#"{"enabled":false,"lastCheckSecs":1234}"#
        );
        assert_eq!(
            fs::read_to_string(current.join("recovery/w1.json")).unwrap(),
            r#"{"dirty":true}"#
        );
        assert_eq!(
            fs::read(current.join("user-templates/0123456789abcdef.template")).unwrap(),
            b"PK\x03\x04template"
        );
        assert!(!current.join("unrelated-cache.bin").exists());
        assert!(current.join(MARKER_FILE_NAME).exists());

        // User deletes recent-documents.json later; next launch must NOT resurrect it.
        fs::remove_file(current.join("recent-documents.json")).unwrap();
        let second = migrate_legacy_app_data_dir(&current);
        assert!(second.already_done);
        assert_eq!(second.copied_files, 0);
        assert!(!current.join("recent-documents.json").exists());
    }

    #[test]
    fn never_overwrites_existing_current_files() {
        let root = tempdir().expect("tempdir");
        let legacy = root.path().join(LEGACY_APP_IDENTIFIER);
        let current = root.path().join(CURRENT_APP_IDENTIFIER);
        fs::create_dir_all(&legacy).unwrap();
        fs::create_dir_all(&current).unwrap();

        fs::write(legacy.join("recent-documents.json"), br#"["/old.docx"]"#).unwrap();
        fs::write(
            legacy.join("copilot-prefs.json"),
            br#"{"activeProvider":"old"}"#,
        )
        .unwrap();
        fs::write(current.join("recent-documents.json"), br#"["/new.docx"]"#).unwrap();

        let report = migrate_legacy_app_data_dir(&current);
        assert_eq!(report.copied_files, 1);
        assert_eq!(report.kept_existing, 1);
        assert_eq!(
            fs::read_to_string(current.join("recent-documents.json")).unwrap(),
            r#"["/new.docx"]"#
        );
        assert_eq!(
            fs::read_to_string(current.join("copilot-prefs.json")).unwrap(),
            r#"{"activeProvider":"old"}"#
        );
    }

    #[test]
    fn missing_legacy_dir_is_a_clean_noop() {
        let root = tempdir().expect("tempdir");
        let current = root.path().join(CURRENT_APP_IDENTIFIER);
        let report = migrate_legacy_app_data_dir(&current);
        assert_eq!(report, MigrationReport::default());
        assert!(!current.exists());
    }

    #[cfg(unix)]
    #[test]
    fn skips_symlinks_fail_closed() {
        use std::os::unix::fs::symlink;

        let root = tempdir().expect("tempdir");
        let legacy = root.path().join(LEGACY_APP_IDENTIFIER);
        let current = root.path().join(CURRENT_APP_IDENTIFIER);
        let secret = root.path().join("secret.txt");
        fs::create_dir_all(legacy.join("recovery")).unwrap();
        fs::write(&secret, b"top-secret").unwrap();
        symlink(&secret, legacy.join("recent-documents.json")).unwrap();
        symlink(&secret, legacy.join("recovery/escaped.json")).unwrap();
        fs::write(legacy.join("update-check.json"), br#"{"enabled":true}"#).unwrap();

        let report = migrate_legacy_app_data_dir(&current);
        assert_eq!(report.copied_files, 1);
        assert_eq!(report.skipped_unsafe, 2);
        assert!(!current.join("recent-documents.json").exists());
        assert!(!current.join("recovery/escaped.json").exists());
        assert!(current.join("update-check.json").exists());
    }
}
