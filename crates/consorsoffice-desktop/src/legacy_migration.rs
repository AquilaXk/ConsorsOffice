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

use crate::recovery::{
    validate_recovery_id, validate_recovery_module, validate_recovery_title, RecoveryMeta,
    MAX_RECOVERY_FILES, MAX_RECOVERY_FILE_BYTES, MAX_SAVED_AT_MS,
};
use crate::save_file::write_document_bytes;
use crate::user_templates::{
    validate_template_format, validate_template_id, validate_template_name, UserTemplateMeta,
    MAX_USER_TEMPLATES, MAX_USER_TEMPLATE_BYTES,
};
use std::collections::HashSet;
use std::ffi::OsStr;
use std::fs::{self, File};
use std::io::Read;
use std::path::Path;

pub const LEGACY_APP_IDENTIFIER: &str = "com.aquilaxk.easyoffice";
pub const CURRENT_APP_IDENTIFIER: &str = "com.aquilaxk.consorsoffice";

const MARKER_FILE_NAME: &str = "legacy-migration-v1.done";
const INDEX_FILE_NAME: &str = "index.json";
const MAX_INDEX_BYTES: u64 = 256 * 1024;
#[cfg(windows)]
const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x0400;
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
    pub merged_indexes: usize,
    pub skipped_unsafe: usize,
    pub failed_files: usize,
    pub already_done: bool,
}

fn is_reparse_or_symlink(meta: &fs::Metadata) -> bool {
    if meta.file_type().is_symlink() {
        return true;
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
            return true;
        }
    }
    false
}

fn is_non_symlink_dir(path: &Path) -> bool {
    fs::symlink_metadata(path)
        .map(|meta| !is_reparse_or_symlink(&meta) && meta.is_dir())
        .unwrap_or(false)
}

fn is_non_symlink_regular_file(path: &Path) -> bool {
    fs::symlink_metadata(path)
        .map(|meta| !is_reparse_or_symlink(&meta) && meta.is_file())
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

fn read_bounded_regular_file_with_limit(path: &Path, limit: u64) -> Option<Vec<u8>> {
    let meta = fs::symlink_metadata(path).ok()?;
    if is_reparse_or_symlink(&meta) || !meta.is_file() {
        return None;
    }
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

fn read_bounded_regular_file(path: &Path, remaining_total: u64) -> Option<Vec<u8>> {
    read_bounded_regular_file_with_limit(path, MAX_SINGLE_FILE_BYTES.min(remaining_total))
}

fn parse_valid_recovery_entries(path: &Path, dst_sub: &Path) -> Option<Vec<RecoveryMeta>> {
    let bytes = read_bounded_regular_file_with_limit(path, MAX_INDEX_BYTES)?;
    let parsed: Vec<RecoveryMeta> = serde_json::from_slice(&bytes).ok()?;
    let mut out = Vec::with_capacity(parsed.len().min(MAX_RECOVERY_FILES));
    let mut seen = HashSet::new();
    for mut entry in parsed {
        let Ok(id) = validate_recovery_id(&entry.id) else {
            continue;
        };
        let Ok(module) = validate_recovery_module(&entry.module) else {
            continue;
        };
        let Ok(title) = validate_recovery_title(&entry.title) else {
            continue;
        };
        if entry.saved_at == 0
            || entry.saved_at > MAX_SAVED_AT_MS
            || entry.bytes == 0
            || entry.bytes > MAX_RECOVERY_FILE_BYTES
            || !seen.insert(id.clone())
        {
            continue;
        }
        if !is_non_symlink_regular_file(&dst_sub.join(format!("{id}.json"))) {
            continue;
        }
        entry.id = id;
        entry.module = module.to_string();
        entry.title = title;
        out.push(entry);
        if out.len() >= MAX_RECOVERY_FILES {
            break;
        }
    }
    Some(out)
}

fn merge_recovery_index(src_index: &Path, dst_sub: &Path, report: &mut MigrationReport) {
    let dst_index = dst_sub.join(INDEX_FILE_NAME);
    let Some(mut merged) = parse_valid_recovery_entries(&dst_index, dst_sub) else {
        report.kept_existing += 1;
        return;
    };
    let Some(legacy) = parse_valid_recovery_entries(src_index, dst_sub) else {
        report.skipped_unsafe += 1;
        return;
    };
    let mut seen: HashSet<String> = merged.iter().map(|e| e.id.clone()).collect();
    let mut added = 0usize;
    for entry in legacy {
        if seen.insert(entry.id.clone()) {
            merged.push(entry);
            added += 1;
        }
    }
    if added == 0 {
        report.kept_existing += 1;
        return;
    }
    merged.sort_by(|a, b| b.saved_at.cmp(&a.saved_at).then_with(|| a.id.cmp(&b.id)));
    merged.truncate(MAX_RECOVERY_FILES);
    match serde_json::to_vec(&merged)
        .ok()
        .and_then(|bytes| write_document_bytes(&dst_index, &bytes).ok())
    {
        Some(_) => report.merged_indexes += 1,
        None => report.failed_files += 1,
    }
}

fn parse_valid_template_entries(path: &Path, dst_sub: &Path) -> Option<Vec<UserTemplateMeta>> {
    let bytes = read_bounded_regular_file_with_limit(path, MAX_INDEX_BYTES)?;
    let parsed: Vec<UserTemplateMeta> = serde_json::from_slice(&bytes).ok()?;
    let mut out = Vec::with_capacity(parsed.len().min(MAX_USER_TEMPLATES));
    let mut seen = HashSet::new();
    for mut entry in parsed {
        let Ok(id) = validate_template_id(&entry.id).map(str::to_string) else {
            continue;
        };
        let Ok(name) = validate_template_name(&entry.name) else {
            continue;
        };
        let Ok(format) = validate_template_format(&entry.format) else {
            continue;
        };
        if entry.bytes == 0 || entry.bytes > MAX_USER_TEMPLATE_BYTES || !seen.insert(id.clone()) {
            continue;
        }
        if !is_non_symlink_regular_file(&dst_sub.join(format!("{id}.{format}"))) {
            continue;
        }
        entry.id = id;
        entry.name = name;
        entry.format = format.to_string();
        out.push(entry);
        if out.len() >= MAX_USER_TEMPLATES {
            break;
        }
    }
    Some(out)
}

fn merge_user_templates_index(src_index: &Path, dst_sub: &Path, report: &mut MigrationReport) {
    let dst_index = dst_sub.join(INDEX_FILE_NAME);
    let Some(mut merged) = parse_valid_template_entries(&dst_index, dst_sub) else {
        report.kept_existing += 1;
        return;
    };
    let Some(legacy) = parse_valid_template_entries(src_index, dst_sub) else {
        report.skipped_unsafe += 1;
        return;
    };
    let mut seen: HashSet<String> = merged.iter().map(|e| e.id.clone()).collect();
    let mut added = 0usize;
    for entry in legacy {
        if seen.insert(entry.id.clone()) {
            merged.push(entry);
            added += 1;
        }
    }
    if added == 0 {
        report.kept_existing += 1;
        return;
    }
    merged.sort_by(|a, b| {
        b.updated_at
            .cmp(&a.updated_at)
            .then_with(|| a.id.cmp(&b.id))
    });
    merged.truncate(MAX_USER_TEMPLATES);
    match serde_json::to_vec(&merged)
        .ok()
        .and_then(|bytes| write_document_bytes(&dst_index, &bytes).ok())
    {
        Some(_) => report.merged_indexes += 1,
        None => report.failed_files += 1,
    }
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
        .map(|meta| is_reparse_or_symlink(&meta))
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
            .map(|meta| is_reparse_or_symlink(&meta))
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
        let mut saw_index = false;
        for name in names {
            if !is_safe_entry_name(&name) {
                report.skipped_unsafe += 1;
                continue;
            }
            if name == OsStr::new(INDEX_FILE_NAME) {
                saw_index = true;
                continue;
            }
            copy_one_file(
                &src_sub.join(&name),
                &dst_sub.join(&name),
                &mut report,
                &mut total_bytes,
            );
        }
        if saw_index {
            let src_index = src_sub.join(INDEX_FILE_NAME);
            let dst_index = dst_sub.join(INDEX_FILE_NAME);
            match fs::symlink_metadata(&dst_index) {
                Ok(meta) if is_reparse_or_symlink(&meta) => {
                    report.skipped_unsafe += 1;
                }
                Ok(_) => match subdir {
                    "recovery" => merge_recovery_index(&src_index, &dst_sub, &mut report),
                    "user-templates" => {
                        merge_user_templates_index(&src_index, &dst_sub, &mut report)
                    }
                    _ => report.kept_existing += 1,
                },
                Err(_) => copy_one_file(&src_index, &dst_index, &mut report, &mut total_bytes),
            }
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

    #[test]
    fn merges_recovery_index_when_both_legacy_and_current_exist() {
        let root = tempdir().expect("tempdir");
        let legacy = root.path().join(LEGACY_APP_IDENTIFIER);
        let current = root.path().join(CURRENT_APP_IDENTIFIER);

        let now_ms: u64 = 1_700_000_000_000;
        let legacy_w1 = r#"{"version":1,"savedAt":1700000000000,"dirty":true,"snapshot":{"activeModule":"DOC"}}"#;
        let legacy_shared = r#"{"version":1,"savedAt":1699999999000,"dirty":true,"snapshot":{"activeModule":"SHEET"}}"#;
        let current_shared = r#"{"version":1,"savedAt":1700000005000,"dirty":true,"snapshot":{"activeModule":"SHEET","newer":true}}"#;

        crate::recovery::save_in_dir_with_replace_at(
            &legacy,
            crate::recovery::SaveSnapshotRequest {
                id: "w1",
                module: "DOC",
                title: "구 문서",
                saved_at: now_ms,
                payload_json: legacy_w1,
                replace_id: None,
            },
            now_ms,
        )
        .unwrap();
        crate::recovery::save_in_dir_with_replace_at(
            &legacy,
            crate::recovery::SaveSnapshotRequest {
                id: "shared",
                module: "SHEET",
                title: "구 시트",
                saved_at: now_ms - 1_000,
                payload_json: legacy_shared,
                replace_id: None,
            },
            now_ms,
        )
        .unwrap();
        crate::recovery::save_in_dir_with_replace_at(
            &current,
            crate::recovery::SaveSnapshotRequest {
                id: "shared",
                module: "SHEET",
                title: "새 시트",
                saved_at: now_ms + 5_000,
                payload_json: current_shared,
                replace_id: None,
            },
            now_ms + 5_000,
        )
        .unwrap();

        let report = migrate_legacy_app_data_dir(&current);
        assert_eq!(report.copied_files, 1); // w1.json
        assert_eq!(report.kept_existing, 1); // shared.json
        assert_eq!(report.merged_indexes, 1);
        assert_eq!(report.failed_files, 0);

        // Live recovery store must list both entries and NOT delete migrated w1.json as orphan.
        let listed = crate::recovery::list_in_dir_at(&current, now_ms + 10_000).unwrap();
        assert_eq!(listed.len(), 2);
        assert_eq!(listed[0].id, "shared");
        assert_eq!(listed[0].title, "새 시트");
        assert_eq!(listed[1].id, "w1");
        assert_eq!(listed[1].title, "구 문서");

        let loaded = crate::recovery::load_in_dir_at(&current, "w1", now_ms + 10_000).unwrap();
        assert_eq!(loaded.payload_json, legacy_w1);
        let loaded_shared =
            crate::recovery::load_in_dir_at(&current, "shared", now_ms + 10_000).unwrap();
        assert_eq!(loaded_shared.payload_json, current_shared);
    }

    #[test]
    fn merges_user_templates_index_when_both_legacy_and_current_exist() {
        let root = tempdir().expect("tempdir");
        let legacy = root.path().join(LEGACY_APP_IDENTIFIER);
        let current = root.path().join(CURRENT_APP_IDENTIFIER);
        fs::create_dir_all(legacy.join("user-templates")).unwrap();
        fs::create_dir_all(current.join("user-templates")).unwrap();

        let id_old = "0123456789abcdef";
        let id_shared = "fedcba9876543210";
        let bytes_old = b"PK\x03\x04old-template";
        let bytes_cur = b"PK\x03\x04new-template";
        fs::write(
            legacy.join(format!("user-templates/{id_old}.template")),
            bytes_old,
        )
        .unwrap();
        fs::write(
            legacy.join(format!("user-templates/{id_shared}.template")),
            b"PK\x03\x04stale",
        )
        .unwrap();
        fs::write(
            current.join(format!("user-templates/{id_shared}.template")),
            bytes_cur,
        )
        .unwrap();

        let legacy_index = serde_json::to_vec(&vec![
            UserTemplateMeta {
                id: id_old.to_string(),
                name: "이전 템플릿".to_string(),
                format: "template".to_string(),
                bytes: bytes_old.len(),
                updated_at: 1_000,
            },
            UserTemplateMeta {
                id: id_shared.to_string(),
                name: "구 공유 템플릿".to_string(),
                format: "template".to_string(),
                bytes: 9,
                updated_at: 500,
            },
        ])
        .unwrap();
        let current_index = serde_json::to_vec(&vec![UserTemplateMeta {
            id: id_shared.to_string(),
            name: "새 공유 템플릿".to_string(),
            format: "template".to_string(),
            bytes: bytes_cur.len(),
            updated_at: 2_000,
        }])
        .unwrap();
        fs::write(legacy.join("user-templates/index.json"), legacy_index).unwrap();
        fs::write(current.join("user-templates/index.json"), current_index).unwrap();

        let report = migrate_legacy_app_data_dir(&current);
        assert_eq!(report.copied_files, 1);
        assert_eq!(report.kept_existing, 1);
        assert_eq!(report.merged_indexes, 1);
        assert_eq!(report.failed_files, 0);

        let listed = crate::user_templates::list_in_dir(&current).unwrap();
        assert_eq!(listed.len(), 2);
        assert_eq!(listed[0].id, id_shared);
        assert_eq!(listed[0].name, "새 공유 템플릿");
        assert_eq!(listed[1].id, id_old);
        assert_eq!(listed[1].name, "이전 템플릿");
    }
}
