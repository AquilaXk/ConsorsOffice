//! App-data-directory crash recovery snapshot store (PD-494).
//!
//! Stores per-window workspace recovery snapshots under `<app_data_dir>/recovery/` using an
//! index + opaque ID pattern adapted from `user_templates.rs` (`PD-478`). The WebView never
//! sees a file system path: snapshots are addressed only by strict `[A-Za-z0-9_-]{1,64}` window IDs
//! and written atomically via sibling temp files (`write_document_bytes`).
//!
//! Fail-Closed limits:
//! - Count ceiling: `MAX_RECOVERY_FILES` (32 snapshots)
//! - Single file ceiling: `MAX_RECOVERY_FILE_BYTES` (10 MiB)
//! - Total store ceiling: `MAX_RECOVERY_TOTAL_BYTES` (100 MiB)
//! - Age ceiling on listing/loading: `RECOVERY_MAX_AGE_MS` (7 days)
//! - Metadata ceilings: strict window ID, supported module name, title <= 128 chars, valid `savedAt`.

use crate::save_file::{is_windows_reserved_stem, write_document_bytes};
use crate::shell_caller::ShellCaller;
use crate::windows::WindowKind;
use crate::IpcError;
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Manager};

/// Maximum number of recovery files kept on disk.
pub const MAX_RECOVERY_FILES: usize = 32;
/// Maximum serialized byte size of one recovery snapshot (10 MiB).
pub const MAX_RECOVERY_FILE_BYTES: usize = 10 * 1_048_576;
/// Maximum combined byte size of all recovery files on disk (100 MiB).
pub const MAX_RECOVERY_TOTAL_BYTES: usize = 100 * 1_048_576;
/// Maximum window/recovery identifier length.
pub const MAX_RECOVERY_ID_LEN: usize = 64;
/// Maximum document title length in Unicode scalar values.
pub const MAX_RECOVERY_TITLE_CHARS: usize = 128;
/// Maximum module name length before lookup.
pub const MAX_RECOVERY_MODULE_LEN: usize = 16;
/// Maximum supported timestamp (year 2286 in Unix milliseconds).
pub const MAX_SAVED_AT_MS: u64 = 9_999_999_999_999;
/// Recovery entries older than 7 days are treated as stale and pruned on list.
pub const RECOVERY_MAX_AGE_MS: u64 = 7 * 24 * 60 * 60 * 1000;

const STORE_DIR_NAME: &str = "recovery";
const INDEX_FILE_NAME: &str = "index.json";
const MAX_INDEX_BYTES: u64 = 256 * 1024;
const DEFAULT_TITLE: &str = "제목 없음";

static RECOVERY_LOCK: OnceLock<Mutex<()>> = OnceLock::new();

fn recovery_mutex() -> &'static Mutex<()> {
    RECOVERY_LOCK.get_or_init(|| Mutex::new(()))
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct RecoveryMeta {
    pub id: String,
    pub module: String,
    pub title: String,
    pub saved_at: u64,
    pub bytes: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct RecoveryPayload {
    pub id: String,
    pub module: String,
    pub title: String,
    pub saved_at: u64,
    pub payload_json: String,
}

pub fn validate_recovery_id(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty()
        || trimmed.len() > MAX_RECOVERY_ID_LEN
        || trimmed == "."
        || trimmed == ".."
        || !trimmed
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
        || is_windows_reserved_stem(trimmed)
    {
        return Err("복구 식별자가 올바르지 않습니다.".to_string());
    }
    Ok(trimmed.to_string())
}

pub fn validate_recovery_module(raw: &str) -> Result<&'static str, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.len() > MAX_RECOVERY_MODULE_LEN {
        return Err("복구 문서 종류가 올바르지 않습니다.".to_string());
    }
    match WindowKind::parse(trimmed) {
        Some(WindowKind::Start) | None => Err("지원하지 않는 복구 문서 종류입니다.".to_string()),
        Some(kind) => Ok(kind.param()),
    }
}

pub fn validate_recovery_title(raw: &str) -> Result<String, String> {
    if raw.chars().any(|c| c.is_control()) {
        return Err("복구 문서 제목에 허용되지 않는 제어 문자가 있습니다.".to_string());
    }
    let trimmed = raw.trim();
    if trimmed.chars().count() > MAX_RECOVERY_TITLE_CHARS {
        return Err(format!(
            "복구 문서 제목이 {MAX_RECOVERY_TITLE_CHARS}자 한도를 초과했습니다."
        ));
    }
    if trimmed.is_empty() {
        Ok(DEFAULT_TITLE.to_string())
    } else {
        Ok(trimmed.to_string())
    }
}

fn validate_saved_at(saved_at: u64) -> Result<u64, String> {
    if saved_at == 0 || saved_at > MAX_SAVED_AT_MS {
        return Err("복구 시각이 올바르지 않습니다.".to_string());
    }
    Ok(saved_at)
}

fn now_unix_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis().min(u128::from(MAX_SAVED_AT_MS)) as u64)
        .unwrap_or(1)
}

fn refuse_symlink(target: &Path) -> Result<(), String> {
    if let Ok(meta) = fs::symlink_metadata(target) {
        if meta.file_type().is_symlink() {
            return Err("복구 저장소에 심볼릭 링크는 허용되지 않습니다.".to_string());
        }
    }
    Ok(())
}

fn ensure_store_dir(base_data_dir: &Path) -> Result<PathBuf, String> {
    let dir = base_data_dir.join(STORE_DIR_NAME);
    refuse_symlink(&dir)?;
    if !dir.exists() {
        fs::create_dir_all(&dir).map_err(|err| {
            eprintln!("recovery: create dir failed: {err}");
            "복구 저장 폴더를 만들지 못했습니다.".to_string()
        })?;
    }
    refuse_symlink(&dir)?;
    if !dir.is_dir() {
        return Err("복구 저장 폴더가 올바르지 않습니다.".to_string());
    }
    Ok(dir)
}

fn snapshot_path(dir: &Path, id: &str) -> PathBuf {
    dir.join(format!("{id}.json"))
}

fn clean_index_entries(parsed: Vec<RecoveryMeta>) -> (Vec<RecoveryMeta>, bool) {
    let parsed_len = parsed.len();
    let mut clean = Vec::with_capacity(parsed_len.min(MAX_RECOVERY_FILES));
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
        let Ok(saved_at) = validate_saved_at(entry.saved_at) else {
            continue;
        };
        if entry.bytes == 0
            || entry.bytes > MAX_RECOVERY_FILE_BYTES
            || clean
                .iter()
                .any(|existing: &RecoveryMeta| existing.id == id)
        {
            continue;
        }
        entry.id = id;
        entry.module = module.to_string();
        entry.title = title;
        entry.saved_at = saved_at;
        clean.push(entry);
        if clean.len() >= MAX_RECOVERY_FILES {
            break;
        }
    }
    let dirty = clean.len() != parsed_len;
    (clean, dirty)
}

fn read_snapshot_meta(path: &Path, id: &str, now_ms: u64) -> Option<RecoveryMeta> {
    let meta = fs::symlink_metadata(path).ok()?;
    if meta.file_type().is_symlink()
        || !meta.is_file()
        || meta.len() == 0
        || meta.len() > MAX_RECOVERY_FILE_BYTES as u64
    {
        return None;
    }
    let raw = fs::read(path).ok()?;
    let record = serde_json::from_slice::<RecoveryPayload>(&raw).ok()?;
    if record.id != id
        || record.payload_json.is_empty()
        || record.payload_json.len() > MAX_RECOVERY_FILE_BYTES
    {
        return None;
    }
    let module = validate_recovery_module(&record.module).ok()?;
    let title = validate_recovery_title(&record.title).ok()?;
    let saved_at = validate_saved_at(record.saved_at).ok()?;
    if now_ms.saturating_sub(saved_at) > RECOVERY_MAX_AGE_MS {
        return None;
    }
    let payload = serde_json::from_str::<serde_json::Value>(&record.payload_json).ok()?;
    if !payload.is_object() {
        return None;
    }
    Some(RecoveryMeta {
        id: id.to_string(),
        module: module.to_string(),
        title,
        saved_at,
        bytes: raw.len(),
    })
}

fn sort_and_trim_entries(dir: &Path, entries: &mut Vec<RecoveryMeta>) -> bool {
    entries.sort_by(|a, b| b.saved_at.cmp(&a.saved_at).then_with(|| a.id.cmp(&b.id)));
    if entries.len() <= MAX_RECOVERY_FILES {
        return false;
    }
    for dropped in entries.drain(MAX_RECOVERY_FILES..) {
        remove_non_symlink_file(&snapshot_path(dir, &dropped.id));
    }
    true
}

/// Recovers valid snapshot files that the index does not know about (a crash between snapshot and
/// index writes, or a missing/corrupt index) instead of treating them as orphans to delete.
fn recover_unindexed_snapshots(dir: &Path, entries: &mut Vec<RecoveryMeta>, now_ms: u64) -> bool {
    let Ok(read_dir) = fs::read_dir(dir) else {
        return false;
    };
    let mut changed = false;
    for item in read_dir.flatten() {
        let path = item.path();
        let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
            continue;
        };
        if name == INDEX_FILE_NAME || !name.ends_with(".json") {
            continue;
        }
        let Some(stem) = path.file_stem().and_then(|s| s.to_str()) else {
            continue;
        };
        let Ok(id) = validate_recovery_id(stem) else {
            continue;
        };
        if entries.iter().any(|entry| entry.id == id) {
            continue;
        }
        let Some(meta) = read_snapshot_meta(&path, &id, now_ms) else {
            continue;
        };
        entries.push(meta);
        changed = true;
    }
    if sort_and_trim_entries(dir, entries) {
        changed = true;
    }
    changed
}

fn load_index_tolerant(dir: &Path) -> Result<(Vec<RecoveryMeta>, bool), String> {
    let index_file = dir.join(INDEX_FILE_NAME);
    refuse_symlink(&index_file)?;
    let Ok(meta) = fs::symlink_metadata(&index_file) else {
        return Ok((Vec::new(), false));
    };
    if !meta.is_file() || meta.len() > MAX_INDEX_BYTES {
        return Ok((Vec::new(), true));
    }
    let Ok(raw) = fs::read_to_string(&index_file) else {
        return Ok((Vec::new(), true));
    };
    let Ok(parsed) = serde_json::from_str::<Vec<RecoveryMeta>>(&raw) else {
        return Ok((Vec::new(), true));
    };
    Ok(clean_index_entries(parsed))
}

fn save_index(dir: &Path, entries: &[RecoveryMeta]) -> Result<(), String> {
    let index_file = dir.join(INDEX_FILE_NAME);
    refuse_symlink(&index_file)?;
    let bytes = serde_json::to_vec_pretty(entries).map_err(|err| {
        eprintln!("recovery: serialize index failed: {err}");
        "복구 목록을 기록하지 못했습니다.".to_string()
    })?;
    if bytes.len() as u64 > MAX_INDEX_BYTES {
        return Err("복구 목록이 허용 크기를 초과했습니다.".to_string());
    }
    write_document_bytes(&index_file, &bytes).map_err(|err| {
        eprintln!("recovery: write index failed: {err:?}");
        "복구 목록을 저장하지 못했습니다.".to_string()
    })?;
    Ok(())
}

fn remove_non_symlink_file(path: &Path) {
    if let Ok(meta) = fs::symlink_metadata(path) {
        if !meta.file_type().is_symlink() {
            let _ = fs::remove_file(path);
        }
    }
}

fn is_live_backing_snapshot(path: &Path, expected_bytes: usize) -> bool {
    let Ok(meta) = fs::symlink_metadata(path) else {
        return false;
    };
    let len = meta.len();
    !meta.file_type().is_symlink()
        && meta.is_file()
        && len > 0
        && len <= MAX_RECOVERY_FILE_BYTES as u64
        && len == expected_bytes as u64
}

/// Filters stale or missing entries using index metadata and the backing file's `symlink_metadata`
/// only. Content validation (full JSON parse and payload object check) stays on load/restore (PD-723).
fn filter_live_entries(
    dir: &Path,
    entries: Vec<RecoveryMeta>,
    now_ms: u64,
    prune_stale: bool,
) -> (Vec<RecoveryMeta>, bool) {
    let mut live = Vec::with_capacity(entries.len());
    let mut dirty_index = false;
    for entry in entries {
        let expired = now_ms.saturating_sub(entry.saved_at) > RECOVERY_MAX_AGE_MS;
        let path = snapshot_path(dir, &entry.id);
        if expired || !is_live_backing_snapshot(&path, entry.bytes) {
            dirty_index = true;
            if prune_stale {
                remove_non_symlink_file(&path);
            }
            continue;
        }
        live.push(entry);
    }
    live.sort_by(|a, b| b.saved_at.cmp(&a.saved_at).then_with(|| a.id.cmp(&b.id)));
    (live, dirty_index)
}

pub struct SaveSnapshotRequest<'a> {
    pub id: &'a str,
    pub module: &'a str,
    pub title: &'a str,
    pub saved_at: u64,
    pub payload_json: &'a str,
    pub replace_id: Option<&'a str>,
}

pub fn save_in_dir_with_replace_at(
    base_data_dir: &Path,
    req: SaveSnapshotRequest<'_>,
    now_ms: u64,
) -> Result<RecoveryMeta, String> {
    let id = validate_recovery_id(req.id)?;
    let module = validate_recovery_module(req.module)?;
    let title = validate_recovery_title(req.title)?;
    let saved_at = validate_saved_at(req.saved_at)?;
    let clean_replace = match req.replace_id.map(str::trim).filter(|s| !s.is_empty()) {
        Some(raw) => {
            let valid = validate_recovery_id(raw)?;
            (valid != id).then_some(valid)
        }
        None => None,
    };
    if req.payload_json.is_empty() || req.payload_json.len() > MAX_RECOVERY_FILE_BYTES {
        return Err("복구 스냅샷 크기가 10 MiB 한도를 초과했거나 비어 있습니다.".to_string());
    }
    let parsed_payload: serde_json::Value = serde_json::from_str(req.payload_json)
        .map_err(|_| "복구 스냅샷 형식이 올바르지 않습니다.")?;
    if !parsed_payload.is_object() {
        return Err("복구 스냅샷은 JSON 객체여야 합니다.".to_string());
    }

    let record = RecoveryPayload {
        id: id.clone(),
        module: module.to_string(),
        title: title.clone(),
        saved_at,
        payload_json: req.payload_json.to_string(),
    };
    let serialized = serde_json::to_vec(&record).map_err(|err| {
        eprintln!("recovery: serialize payload failed: {err}");
        "복구 스냅샷을 직렬화하지 못했습니다.".to_string()
    })?;
    if serialized.len() > MAX_RECOVERY_FILE_BYTES {
        return Err("복구 스냅샷 파일이 10 MiB 한도를 초과했습니다.".to_string());
    }

    let _guard = recovery_mutex()
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    let dir = ensure_store_dir(base_data_dir)?;
    if let Some(old_id) = clean_replace.as_deref() {
        refuse_symlink(&snapshot_path(&dir, old_id))?;
    }
    let (loaded, _) = load_index_tolerant(&dir)?;
    let (mut entries, _) = filter_live_entries(&dir, loaded, now_ms, true);
    let _ = recover_unindexed_snapshots(&dir, &mut entries, now_ms);
    let existing_pos = entries.iter().position(|e| e.id == id);
    let replace_pos = clean_replace
        .as_deref()
        .and_then(|rid| entries.iter().position(|e| e.id == rid));
    if existing_pos.is_none() && replace_pos.is_none() && entries.len() >= MAX_RECOVERY_FILES {
        return Err(format!(
            "복구 파일은 최대 {MAX_RECOVERY_FILES}개까지 보관할 수 있습니다."
        ));
    }
    let other_total: usize = entries
        .iter()
        .enumerate()
        .filter(|&(idx, _)| Some(idx) != existing_pos && Some(idx) != replace_pos)
        .map(|(_, e)| e.bytes)
        .try_fold(0usize, usize::checked_add)
        .unwrap_or(usize::MAX);
    if other_total
        .checked_add(serialized.len())
        .is_none_or(|sum| sum > MAX_RECOVERY_TOTAL_BYTES)
    {
        return Err("복구 저장소 전체 용량 한도(100 MiB)를 초과했습니다.".to_string());
    }

    let target = snapshot_path(&dir, &id);
    refuse_symlink(&target)?;
    let prev_bytes = if existing_pos.is_some() {
        fs::read(&target).ok()
    } else {
        None
    };
    write_document_bytes(&target, &serialized).map_err(|err| {
        eprintln!("recovery: write snapshot failed: {err:?}");
        "복구 스냅샷을 저장하지 못했습니다.".to_string()
    })?;

    let entry = RecoveryMeta {
        id: id.clone(),
        module: module.to_string(),
        title,
        saved_at,
        bytes: serialized.len(),
    };
    entries.retain(|e| e.id != id && clean_replace.as_deref() != Some(e.id.as_str()));
    entries.insert(0, entry.clone());
    entries.sort_by(|a, b| b.saved_at.cmp(&a.saved_at).then_with(|| a.id.cmp(&b.id)));
    if let Err(err) = save_index(&dir, &entries) {
        if let Some(old) = prev_bytes {
            let _ = write_document_bytes(&target, &old);
        } else {
            remove_non_symlink_file(&target);
        }
        return Err(err);
    }
    if let Some(old_id) = clean_replace.as_deref() {
        remove_non_symlink_file(&snapshot_path(&dir, old_id));
    }
    Ok(entry)
}

pub fn list_in_dir(base_data_dir: &Path) -> Result<Vec<RecoveryMeta>, String> {
    list_in_dir_at(base_data_dir, now_unix_ms())
}

pub fn list_in_dir_at(base_data_dir: &Path, now_ms: u64) -> Result<Vec<RecoveryMeta>, String> {
    let _guard = recovery_mutex()
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    let dir = base_data_dir.join(STORE_DIR_NAME);
    refuse_symlink(&dir)?;
    if !dir.exists() {
        return Ok(Vec::new());
    }
    let (loaded, mut dirty_index) = load_index_tolerant(&dir)?;
    let (mut live, filter_dirty) = filter_live_entries(&dir, loaded, now_ms, true);
    dirty_index = dirty_index || filter_dirty;
    if recover_unindexed_snapshots(&dir, &mut live, now_ms) {
        dirty_index = true;
    }
    if let Ok(read_dir) = fs::read_dir(&dir) {
        for item in read_dir.flatten() {
            let path = item.path();
            if path
                .file_name()
                .and_then(|n| n.to_str())
                .is_some_and(|name| name == INDEX_FILE_NAME || !name.ends_with(".json"))
            {
                continue;
            }
            let stem = path.file_stem().and_then(|s| s.to_str()).unwrap_or("");
            if !live.iter().any(|entry| entry.id == stem) {
                remove_non_symlink_file(&path);
            }
        }
    }
    if dirty_index {
        let _ = save_index(&dir, &live);
    }
    Ok(live)
}

pub fn load_in_dir(base_data_dir: &Path, raw_id: &str) -> Result<RecoveryPayload, String> {
    load_in_dir_at(base_data_dir, raw_id, now_unix_ms())
}

pub fn load_in_dir_at(
    base_data_dir: &Path,
    raw_id: &str,
    now_ms: u64,
) -> Result<RecoveryPayload, String> {
    let id = validate_recovery_id(raw_id)?;
    let _guard = recovery_mutex()
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    let dir = base_data_dir.join(STORE_DIR_NAME);
    refuse_symlink(&dir)?;
    let target = snapshot_path(&dir, &id);
    refuse_symlink(&target)?;
    let meta = fs::symlink_metadata(&target)
        .map_err(|_| "요청한 복구 스냅샷을 찾을 수 없습니다.".to_string())?;
    if !meta.is_file() || meta.len() == 0 || meta.len() > MAX_RECOVERY_FILE_BYTES as u64 {
        return Err("복구 스냅샷 파일 크기가 허용 범위를 벗어났습니다.".to_string());
    }
    let raw = fs::read(&target).map_err(|err| {
        eprintln!("recovery: read snapshot failed: {err}");
        "복구 스냅샷을 읽지 못했습니다.".to_string()
    })?;
    let record: RecoveryPayload = serde_json::from_slice(&raw)
        .map_err(|_| "복구 스냅샷이 손상되어 읽을 수 없습니다.".to_string())?;
    if record.id != id || record.payload_json.len() > MAX_RECOVERY_FILE_BYTES {
        return Err("복구 스냅샷 메타데이터가 일치하지 않습니다.".to_string());
    }
    validate_recovery_module(&record.module)?;
    validate_recovery_title(&record.title)?;
    validate_saved_at(record.saved_at)?;
    if now_ms.saturating_sub(record.saved_at) > RECOVERY_MAX_AGE_MS {
        return Err("오래된 복구 스냅샷은 만료되어 열 수 없습니다.".to_string());
    }
    let parsed: serde_json::Value = serde_json::from_str(&record.payload_json)
        .map_err(|_| "복구 스냅샷 내용이 올바르지 않습니다.")?;
    if !parsed.is_object() {
        return Err("복구 스냅샷 내용이 올바르지 않습니다.".to_string());
    }
    Ok(record)
}

pub fn delete_in_dir(base_data_dir: &Path, raw_id: &str) -> Result<bool, String> {
    let id = validate_recovery_id(raw_id)?;
    let _guard = recovery_mutex()
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    let dir = base_data_dir.join(STORE_DIR_NAME);
    refuse_symlink(&dir)?;
    if !dir.exists() {
        return Ok(false);
    }
    let target = snapshot_path(&dir, &id);
    refuse_symlink(&target)?;
    let (mut entries, mut index_dirty) = load_index_tolerant(&dir)?;
    if recover_unindexed_snapshots(&dir, &mut entries, now_unix_ms()) {
        index_dirty = true;
    }
    let had_entry = entries.iter().any(|e| e.id == id);
    entries.retain(|e| e.id != id);
    let had_file = target.exists();
    if had_file {
        fs::remove_file(&target).map_err(|err| {
            eprintln!("recovery: remove file failed: {err}");
            "복구 스냅샷을 삭제하지 못했습니다.".to_string()
        })?;
    }
    if had_entry || index_dirty {
        save_index(&dir, &entries)?;
    }
    Ok(had_entry || had_file)
}

fn app_data_root(app: &AppHandle) -> Result<PathBuf, IpcError> {
    app.path()
        .app_data_dir()
        .map_err(|_| IpcError::new("앱 데이터 폴더를 확인할 수 없습니다."))
}

#[tauri::command]
#[allow(
    clippy::too_many_arguments,
    reason = "Tauri command binds flat camelCase parameters directly from desktop bridge invoke calls"
)]
pub async fn save_recovery_snapshot(
    _caller: ShellCaller,
    app: AppHandle,
    id: String,
    module: String,
    title: String,
    saved_at: u64,
    payload_json: String,
    replace_id: Option<String>,
) -> Result<RecoveryMeta, IpcError> {
    let root = app_data_root(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        save_in_dir_with_replace_at(
            &root,
            SaveSnapshotRequest {
                id: &id,
                module: &module,
                title: &title,
                saved_at,
                payload_json: &payload_json,
                replace_id: replace_id.as_deref(),
            },
            now_unix_ms(),
        )
    })
    .await
    .map_err(|_| IpcError::new("복구 스냅샷 저장 작업을 실행하지 못했습니다."))?
    .map_err(IpcError::new)
}

#[tauri::command]
pub async fn list_recovery_snapshots(
    _caller: ShellCaller,
    app: AppHandle,
) -> Result<Vec<RecoveryMeta>, IpcError> {
    let root = app_data_root(&app)?;
    tauri::async_runtime::spawn_blocking(move || list_in_dir(&root))
        .await
        .map_err(|_| IpcError::new("복구 목록 조회 작업을 실행하지 못했습니다."))?
        .map_err(IpcError::new)
}

#[tauri::command]
pub async fn load_recovery_snapshot(
    _caller: ShellCaller,
    app: AppHandle,
    id: String,
) -> Result<RecoveryPayload, IpcError> {
    let root = app_data_root(&app)?;
    tauri::async_runtime::spawn_blocking(move || load_in_dir(&root, &id))
        .await
        .map_err(|_| IpcError::new("복구 스냅샷 읽기 작업을 실행하지 못했습니다."))?
        .map_err(IpcError::new)
}

#[tauri::command]
pub async fn delete_recovery_snapshot(
    _caller: ShellCaller,
    app: AppHandle,
    id: String,
) -> Result<bool, IpcError> {
    let root = app_data_root(&app)?;
    tauri::async_runtime::spawn_blocking(move || delete_in_dir(&root, &id))
        .await
        .map_err(|_| IpcError::new("복구 스냅샷 삭제 작업을 실행하지 못했습니다."))?
        .map_err(IpcError::new)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn save_in_dir(
        base_data_dir: &Path,
        raw_id: &str,
        raw_module: &str,
        raw_title: &str,
        saved_at: u64,
        payload_json: &str,
    ) -> Result<RecoveryMeta, String> {
        save_in_dir_with_replace_at(
            base_data_dir,
            SaveSnapshotRequest {
                id: raw_id,
                module: raw_module,
                title: raw_title,
                saved_at,
                payload_json,
                replace_id: None,
            },
            now_unix_ms(),
        )
    }

    #[allow(
        clippy::too_many_arguments,
        reason = "Flat snapshot metadata fields plus injectable clock now_ms for deterministic expiry tests"
    )]
    fn save_in_dir_at(
        base_data_dir: &Path,
        raw_id: &str,
        raw_module: &str,
        raw_title: &str,
        saved_at: u64,
        payload_json: &str,
        now_ms: u64,
    ) -> Result<RecoveryMeta, String> {
        save_in_dir_with_replace_at(
            base_data_dir,
            SaveSnapshotRequest {
                id: raw_id,
                module: raw_module,
                title: raw_title,
                saved_at,
                payload_json,
                replace_id: None,
            },
            now_ms,
        )
    }

    fn sample_payload(text: &str) -> String {
        serde_json::json!({
            "version": 1,
            "savedAt": now_unix_ms(),
            "dirty": true,
            "baseline": "0-0",
            "snapshot": { "activeModule": "DOC", "docTabs": { "DOC": { "text": text } } }
        })
        .to_string()
    }

    #[test]
    fn saves_lists_loads_and_deletes_recovery_snapshots_atomically() {
        let dir = tempfile::tempdir().unwrap();
        let now = now_unix_ms();
        let meta = save_in_dir(
            dir.path(),
            "doc-1-abc",
            "pages",
            "  분할 보고서  ",
            now,
            &sample_payload("초안 본문"),
        )
        .unwrap();
        assert_eq!(meta.module, "PAGES");
        assert_eq!(meta.title, "분할 보고서");

        let list = list_in_dir_at(dir.path(), now).unwrap();
        assert_eq!(list.len(), 1);
        assert_eq!(list[0].id, "doc-1-abc");

        let loaded = load_in_dir_at(dir.path(), "doc-1-abc", now).unwrap();
        assert!(loaded.payload_json.contains("초안 본문"));
        assert_eq!(loaded.module, "PAGES");

        // Overwrite leaves no temp files behind.
        save_in_dir(
            dir.path(),
            "doc-1-abc",
            "DOC",
            "",
            now + 50,
            &sample_payload("수정 본문"),
        )
        .unwrap();
        let files: Vec<_> = fs::read_dir(dir.path().join(STORE_DIR_NAME))
            .unwrap()
            .filter_map(|e| e.ok())
            .map(|e| e.file_name().to_string_lossy().into_owned())
            .collect();
        assert!(!files.iter().any(|n| n.contains(".consorsoffice-saving")));
        let loaded2 = load_in_dir_at(dir.path(), "doc-1-abc", now + 50).unwrap();
        assert_eq!(loaded2.title, DEFAULT_TITLE);
        assert!(loaded2.payload_json.contains("수정 본문"));

        assert!(delete_in_dir(dir.path(), "doc-1-abc").unwrap());
        assert!(list_in_dir_at(dir.path(), now + 50).unwrap().is_empty());
        assert!(load_in_dir_at(dir.path(), "doc-1-abc", now + 50).is_err());
        assert!(!delete_in_dir(dir.path(), "doc-1-abc").unwrap());
    }

    #[test]
    fn refuses_traversal_bad_ids_meta_overflow_and_corrupt_payloads() {
        let dir = tempfile::tempdir().unwrap();
        let now = now_unix_ms();
        let ok = sample_payload("ok");
        for bad_id in [
            "",
            "../etc",
            "a/b",
            "a\\b",
            "CON",
            "id with space",
            &"x".repeat(65),
        ] {
            assert!(
                save_in_dir(dir.path(), bad_id, "DOC", "제목", now, &ok).is_err(),
                "{bad_id:?}"
            );
            assert!(load_in_dir_at(dir.path(), bad_id, now).is_err());
            assert!(delete_in_dir(dir.path(), bad_id).is_err());
        }
        for bad_mod in ["", "START", "EVIL", &"A".repeat(17)] {
            assert!(save_in_dir(dir.path(), "w1", bad_mod, "제목", now, &ok).is_err());
        }
        assert!(save_in_dir(dir.path(), "w1", "DOC", "악의\n제어", now, &ok).is_err());
        assert!(save_in_dir(
            dir.path(),
            "w1",
            "DOC",
            &"가".repeat(MAX_RECOVERY_TITLE_CHARS + 1),
            now,
            &ok
        )
        .is_err());
        assert!(save_in_dir(dir.path(), "w1", "DOC", "제목", 0, &ok).is_err());
        assert!(save_in_dir(dir.path(), "w1", "DOC", "제목", MAX_SAVED_AT_MS + 1, &ok).is_err());
        assert!(save_in_dir(dir.path(), "w1", "DOC", "제목", now, "").is_err());
        assert!(save_in_dir(dir.path(), "w1", "DOC", "제목", now, "{bad json").is_err());
        assert!(save_in_dir(dir.path(), "w1", "DOC", "제목", now, "[]").is_err());
    }

    #[test]
    fn enforces_max_32_files_10_mib_per_file_and_100_mib_total_fail_closed() {
        let dir = tempfile::tempdir().unwrap();
        let now = now_unix_ms();
        let ok = sample_payload("ok");
        for i in 0..MAX_RECOVERY_FILES {
            save_in_dir(
                dir.path(),
                &format!("win-{i}"),
                "DOC",
                "문서",
                now + i as u64,
                &ok,
            )
            .unwrap();
        }
        assert!(save_in_dir(dir.path(), "win-overflow", "DOC", "초과", now + 99, &ok).is_err());
        // Overwriting existing ID succeeds at 32-file cap.
        save_in_dir(dir.path(), "win-0", "DOC", "갱신", now + 100, &ok).unwrap();

        // Single file over 10 MiB fails closed.
        let dir_size = tempfile::tempdir().unwrap();
        let over_10m = format!("{{\"big\":\"{}\"}}", "a".repeat(MAX_RECOVERY_FILE_BYTES));
        assert!(save_in_dir(dir_size.path(), "big-1", "DOC", "큼", now, &over_10m).is_err());

        // Total store over 100 MiB fails closed.
        let chunk_big = format!("{{\"big\":\"{}\"}}", "b".repeat(9_600_000));
        for i in 0..10 {
            save_in_dir(
                dir_size.path(),
                &format!("m-{i}"),
                "DOC",
                "대용량",
                now + i,
                &chunk_big,
            )
            .unwrap();
        }
        assert!(save_in_dir(dir_size.path(), "m-11", "DOC", "초과", now + 11, &chunk_big).is_err());
    }

    #[test]
    fn list_skips_and_prunes_stale_and_corrupt_entries_safely() {
        let dir = tempfile::tempdir().unwrap();
        let now = now_unix_ms();
        save_in_dir_at(
            dir.path(),
            "fresh",
            "DOC",
            "유효",
            now,
            &sample_payload("살아있음"),
            now,
        )
        .unwrap();
        save_in_dir_at(
            dir.path(),
            "stale",
            "SHEET",
            "오래됨",
            now - RECOVERY_MAX_AGE_MS - 1,
            &sample_payload("만료"),
            now,
        )
        .unwrap();
        save_in_dir_at(
            dir.path(),
            "corrupt",
            "SLIDE",
            "손상",
            now,
            &sample_payload("깨짐"),
            now,
        )
        .unwrap();
        fs::write(
            dir.path().join(STORE_DIR_NAME).join("corrupt.json"),
            b"{corrupt",
        )
        .unwrap();

        let listed = list_in_dir_at(dir.path(), now).unwrap();
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].id, "fresh");
        assert!(!dir.path().join(STORE_DIR_NAME).join("stale.json").exists());
        assert!(!dir
            .path()
            .join(STORE_DIR_NAME)
            .join("corrupt.json")
            .exists());
    }

    #[test]
    fn corrupt_or_missing_index_recovers_valid_snapshots_instead_of_deleting_them() {
        let dir = tempfile::tempdir().unwrap();
        let now = now_unix_ms();
        let payload = sample_payload("유지 본문");
        save_in_dir_at(dir.path(), "keep-doc", "DOC", "유지", now, &payload, now).unwrap();
        save_in_dir_at(
            dir.path(),
            "keep-sheet",
            "SHEET",
            "표",
            now + 1,
            &payload,
            now + 1,
        )
        .unwrap();
        let store = dir.path().join(STORE_DIR_NAME);

        // Corrupt index: valid snapshots are recovered, broken files are removed, index is repaired.
        fs::write(store.join(INDEX_FILE_NAME), b"{corrupt").unwrap();
        fs::write(store.join("broken.json"), b"{broken").unwrap();
        let listed = list_in_dir_at(dir.path(), now + 1).unwrap();
        assert_eq!(listed.len(), 2);
        assert!(listed.iter().any(|e| e.id == "keep-doc"));
        assert!(listed.iter().any(|e| e.id == "keep-sheet"));
        assert!(!store.join("broken.json").exists());
        assert!(store.join("keep-doc.json").exists());
        let repaired: Vec<RecoveryMeta> =
            serde_json::from_str(&fs::read_to_string(store.join(INDEX_FILE_NAME)).unwrap())
                .unwrap();
        assert_eq!(repaired.len(), 2);

        // Missing index: snapshots are still found and the index is written again.
        fs::remove_file(store.join(INDEX_FILE_NAME)).unwrap();
        let listed = list_in_dir_at(dir.path(), now + 1).unwrap();
        assert_eq!(listed.len(), 2);
        assert!(store.join(INDEX_FILE_NAME).exists());

        // Save and delete after index corruption keep the recovered snapshots.
        fs::write(store.join(INDEX_FILE_NAME), b"{corrupt").unwrap();
        save_in_dir_at(
            dir.path(),
            "third",
            "DOC",
            "셋째",
            now + 2,
            &payload,
            now + 2,
        )
        .unwrap();
        assert_eq!(list_in_dir_at(dir.path(), now + 2).unwrap().len(), 3);
        assert!(delete_in_dir(dir.path(), "keep-doc").unwrap());
        let listed = list_in_dir_at(dir.path(), now + 2).unwrap();
        assert_eq!(listed.len(), 2);
        assert!(!store.join("keep-doc.json").exists());
    }

    #[test]
    fn unindexed_valid_snapshot_is_recovered_and_unindexed_corrupt_file_is_removed() {
        let dir = tempfile::tempdir().unwrap();
        let now = now_unix_ms();
        let payload = sample_payload("고아 아님");
        save_in_dir_at(dir.path(), "indexed", "DOC", "기존", now, &payload, now).unwrap();
        let store = dir.path().join(STORE_DIR_NAME);
        let raw = fs::read_to_string(store.join("indexed.json")).unwrap();
        let orphan = raw.replacen("\"id\":\"indexed\"", "\"id\":\"orphan-recovered\"", 1);
        assert_ne!(orphan, raw);
        fs::write(store.join("orphan-recovered.json"), orphan).unwrap();
        fs::write(store.join("ghost.json"), b"{broken").unwrap();

        let listed = list_in_dir_at(dir.path(), now).unwrap();
        assert_eq!(listed.len(), 2);
        assert!(listed.iter().any(|e| e.id == "orphan-recovered"));
        assert!(store.join("orphan-recovered.json").exists());
        assert!(!store.join("ghost.json").exists());
        let index: Vec<RecoveryMeta> =
            serde_json::from_str(&fs::read_to_string(store.join(INDEX_FILE_NAME)).unwrap())
                .unwrap();
        assert_eq!(index.len(), 2);
        assert!(load_in_dir_at(dir.path(), "orphan-recovered", now).is_ok());
    }

    #[cfg(unix)]
    #[test]
    fn refuses_symlinked_recovery_directory_and_files() {
        let dir = tempfile::tempdir().unwrap();
        let target = tempfile::tempdir().unwrap();
        std::os::unix::fs::symlink(target.path(), dir.path().join(STORE_DIR_NAME)).unwrap();
        assert!(save_in_dir(
            dir.path(),
            "s1",
            "DOC",
            "링크",
            now_unix_ms(),
            &sample_payload("x")
        )
        .is_err());
        assert!(list_in_dir(dir.path()).is_err());
        assert!(load_in_dir(dir.path(), "s1").is_err());
    }

    #[test]
    fn handoff_replace_id_succeeds_at_32_file_and_100_mib_caps_and_preserves_old_on_failure() {
        let dir = tempfile::tempdir().unwrap();
        let now = now_unix_ms();
        let ok = sample_payload("handoff");
        for i in 0..MAX_RECOVERY_FILES {
            save_in_dir_at(
                dir.path(),
                &format!("slot-{i}"),
                "DOC",
                "문서",
                now + i as u64,
                &ok,
                now,
            )
            .unwrap();
        }
        // Replacing existing slot-0 succeeds at exact 32-file limit, writes new slot, removes old slot-0.
        save_in_dir_with_replace_at(
            dir.path(),
            SaveSnapshotRequest {
                id: "slot-new",
                module: "DOC",
                title: "인계 문서",
                saved_at: now + 99,
                payload_json: &ok,
                replace_id: Some("slot-0"),
            },
            now + 99,
        )
        .unwrap();
        let listed = list_in_dir_at(dir.path(), now + 99).unwrap();
        assert_eq!(listed.len(), MAX_RECOVERY_FILES);
        assert!(listed.iter().any(|e| e.id == "slot-new"));
        assert!(!listed.iter().any(|e| e.id == "slot-0"));
        assert!(!dir.path().join(STORE_DIR_NAME).join("slot-0.json").exists());

        // Fake replace_id not in index cannot bypass 32-file cap.
        assert!(save_in_dir_with_replace_at(
            dir.path(),
            SaveSnapshotRequest {
                id: "slot-bypass",
                module: "DOC",
                title: "우회",
                saved_at: now + 100,
                payload_json: &ok,
                replace_id: Some("nonexistent-id"),
            },
            now + 100,
        )
        .is_err());
        assert!(save_in_dir_with_replace_at(
            dir.path(),
            SaveSnapshotRequest {
                id: "slot-bad-replace",
                module: "DOC",
                title: "우회",
                saved_at: now + 100,
                payload_json: &ok,
                replace_id: Some("../bad"),
            },
            now + 100,
        )
        .is_err());

        // Near 100 MiB boundary: 10 x 10,000,000 + 1 x 4,500,000 = ~104.5 MB <= 104,857,600 B (100 MiB).
        let dir_cap = tempfile::tempdir().unwrap();
        let chunk_big = sample_payload(&"a".repeat(10_000_000));
        for i in 0..10 {
            save_in_dir_at(
                dir_cap.path(),
                &format!("big-{i}"),
                "DOC",
                "대용량",
                now + i as u64,
                &chunk_big,
                now + 10,
            )
            .unwrap();
        }
        let chunk_mid = sample_payload(&"b".repeat(4_500_000));
        save_in_dir_at(
            dir_cap.path(),
            "mid-0",
            "DOC",
            "인계 대상",
            now + 20,
            &chunk_mid,
            now + 20,
        )
        .unwrap();

        // Trying to replace mid-0 with a 6 MB payload exceeds 100 MiB (106 MB > 104.85 MB) -> refused AND mid-0 stays intact!
        let too_big_for_remaining = sample_payload(&"c".repeat(6_000_000));
        assert!(save_in_dir_with_replace_at(
            dir_cap.path(),
            SaveSnapshotRequest {
                id: "mid-fail",
                module: "DOC",
                title: "실패",
                saved_at: now + 21,
                payload_json: &too_big_for_remaining,
                replace_id: Some("mid-0"),
            },
            now + 21,
        )
        .is_err());
        assert!(load_in_dir_at(dir_cap.path(), "mid-0", now + 21).is_ok());

        // Replacing mid-0 with another 4.5 MiB payload fits when mid-0 is freed -> mid-new wins, mid-0 removed!
        save_in_dir_with_replace_at(
            dir_cap.path(),
            SaveSnapshotRequest {
                id: "mid-new",
                module: "DOC",
                title: "인계 완료",
                saved_at: now + 22,
                payload_json: &chunk_mid,
                replace_id: Some("mid-0"),
            },
            now + 22,
        )
        .unwrap();
        assert!(load_in_dir_at(dir_cap.path(), "mid-new", now + 22).is_ok());
        assert!(load_in_dir_at(dir_cap.path(), "mid-0", now + 22).is_err());
    }
}

#[cfg(test)]
#[path = "recovery_metadata_tests.rs"]
mod metadata_tests;
