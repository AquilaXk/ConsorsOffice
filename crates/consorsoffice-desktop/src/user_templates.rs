//! Local app-data-folder template library ("나의 템플릿", PD-453 · PD-477).
//!
//! Stores user-saved Pages (`.template`) and Word (`.dotx`) template packages inside
//! `<app_data_dir>/user-templates/`. The WebView never supplies or receives a file-system path:
//! every template is addressed by an opaque 16-hex identifier derived from its format and
//! normalized display name, verified by `save_verify::verify_document_bytes` before writing and
//! on read, and persisted with atomic sibling writes (`write_document_bytes`).
//!
//! Fail-Closed limits:
//! - Count ceiling: `MAX_USER_TEMPLATES` (64 entries)
//! - Single file ceiling: `MAX_USER_TEMPLATE_BYTES` (10 MiB)
//! - Total store ceiling: `MAX_USER_TEMPLATES_TOTAL_BYTES` (100 MiB)
//! - Name ceiling: 1..=64 Unicode scalar characters, no control chars, path separators,
//!   forbidden filename characters, or Windows reserved device stems.

use crate::save_file::write_document_bytes;
use crate::save_verify::verify_document_bytes;
use crate::shell_caller::ShellCaller;
use crate::IpcError;
use consorsoffice_app::ConsorsOfficeIpcRouter;
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Manager};

/// Maximum number of saved user templates in `<app_data_dir>/user-templates/`.
pub const MAX_USER_TEMPLATES: usize = 64;
/// Maximum byte size of one user template package (10 MiB).
pub const MAX_USER_TEMPLATE_BYTES: usize = 10 * 1_048_576;
/// Maximum combined byte size of all user templates on disk (100 MiB).
pub const MAX_USER_TEMPLATES_TOTAL_BYTES: usize = 100 * 1_048_576;
/// Maximum display name length in Unicode scalar characters.
pub const MAX_TEMPLATE_NAME_CHARS: usize = 64;

const STORE_DIR_NAME: &str = "user-templates";
const INDEX_FILE_NAME: &str = "index.json";
const MAX_INDEX_BYTES: u64 = 256 * 1024;

static STORE_LOCK: OnceLock<Mutex<()>> = OnceLock::new();
static ID_SEQ: AtomicU64 = AtomicU64::new(1);

fn store_mutex() -> &'static Mutex<()> {
    STORE_LOCK.get_or_init(|| Mutex::new(()))
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct UserTemplateMeta {
    pub id: String,
    pub name: String,
    pub format: String,
    pub bytes: usize,
    pub updated_at: u64,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct UserTemplatePayload {
    pub id: String,
    pub name: String,
    pub format: String,
    pub file_name: String,
    pub base64: String,
}

/// Validates a user template display name (Fail-Closed).
pub fn validate_template_name(raw: &str) -> Result<String, String> {
    if raw.chars().any(|c| c.is_control()) {
        return Err("템플릿 이름에 허용되지 않는 제어 문자가 있습니다.".to_string());
    }
    let trimmed = raw.trim();
    let count = trimmed.chars().count();
    if count == 0 || count > MAX_TEMPLATE_NAME_CHARS {
        return Err(format!(
            "템플릿 이름은 1자 이상 {MAX_TEMPLATE_NAME_CHARS}자 이하로 입력하세요."
        ));
    }
    if trimmed == "."
        || trimmed == ".."
        || trimmed.ends_with('.')
        || trimmed.contains("..")
        || trimmed
            .chars()
            .any(|c| matches!(c, '/' | '\\' | '<' | '>' | ':' | '"' | '|' | '?' | '*'))
        || crate::save_file::is_windows_reserved_stem(trimmed)
    {
        return Err("사용할 수 없는 템플릿 이름입니다.".to_string());
    }
    Ok(trimmed.to_string())
}

/// Validates the template format extension (only `.template` and `.dotx`).
pub fn validate_template_format(raw: &str) -> Result<&'static str, String> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "template" => Ok("template"),
        "dotx" => Ok("dotx"),
        _ => Err("지원하지 않는 템플릿 형식입니다. (.template 또는 .dotx만 허용)".to_string()),
    }
}

/// Validates an opaque template identifier (16 lowercase hex chars).
pub fn validate_template_id(raw: &str) -> Result<&str, String> {
    let trimmed = raw.trim();
    if trimmed.len() == 16
        && trimmed
            .bytes()
            .all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
    {
        Ok(trimmed)
    } else {
        Err("템플릿 식별자가 올바르지 않습니다.".to_string())
    }
}

fn format_hex_u64(hash: u64) -> String {
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let mut out = [0u8; 16];
    for (i, &byte) in hash.to_be_bytes().iter().enumerate() {
        out[i * 2] = HEX[usize::from(byte >> 4)];
        out[i * 2 + 1] = HEX[usize::from(byte & 0x0f)];
    }
    std::str::from_utf8(&out).unwrap_or_default().to_string()
}

/// Opaque, deterministic 16-hex identifier derived from format + lowercase name.
pub fn template_id(format: &str, name: &str) -> String {
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for byte in format.as_bytes().iter().chain(std::iter::once(&0u8)) {
        hash ^= u64::from(*byte);
        hash = hash.wrapping_mul(0x0000_0100_0000_01b3);
    }
    for byte in name.to_lowercase().as_bytes() {
        hash ^= u64::from(*byte);
        hash = hash.wrapping_mul(0x0000_0100_0000_01b3);
    }
    format_hex_u64(hash)
}

/// Allocates a fresh opaque 16-hex identifier that collides with neither existing entries,
/// `avoid_id`, nor any backing file currently on disk in `dir`.
fn allocate_template_id(
    dir: &Path,
    format: &str,
    name: &str,
    entries: &[UserTemplateMeta],
    avoid_id: Option<&str>,
) -> Result<String, String> {
    let is_free = |candidate: &str| {
        avoid_id != Some(candidate)
            && !entries.iter().any(|e| e.id == candidate)
            && matches!(
                fs::symlink_metadata(dir.join(format!("{candidate}.{format}"))),
                Err(err) if err.kind() == std::io::ErrorKind::NotFound
            )
    };
    if avoid_id.is_none() {
        let base = template_id(format, name);
        if is_free(&base) {
            return Ok(base);
        }
    }
    let lower_name = name.to_lowercase();
    let now = now_unix_ms();
    for attempt in 0u64..1024 {
        let seq = ID_SEQ.fetch_add(1, Ordering::Relaxed);
        let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
        for byte in format
            .as_bytes()
            .iter()
            .chain(std::iter::once(&0u8))
            .chain(lower_name.as_bytes())
            .chain(&now.to_le_bytes())
            .chain(&seq.to_le_bytes())
            .chain(&attempt.to_le_bytes())
        {
            hash ^= u64::from(*byte);
            hash = hash.wrapping_mul(0x0000_0100_0000_01b3);
        }
        let candidate = format_hex_u64(hash);
        if is_free(&candidate) {
            return Ok(candidate);
        }
    }
    Err("새 템플릿 식별자를 생성하지 못했습니다.".to_string())
}

fn now_unix_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis().min(u128::from(u64::MAX)) as u64)
        .unwrap_or(0)
}

fn refuse_symlink(target: &Path) -> Result<(), String> {
    if let Ok(meta) = fs::symlink_metadata(target) {
        if meta.file_type().is_symlink() {
            return Err("템플릿 저장소에 심볼릭 링크는 허용되지 않습니다.".to_string());
        }
    }
    Ok(())
}

fn ensure_store_dir(base_data_dir: &Path) -> Result<PathBuf, String> {
    let dir = base_data_dir.join(STORE_DIR_NAME);
    refuse_symlink(&dir)?;
    if !dir.exists() {
        fs::create_dir_all(&dir).map_err(|err| {
            eprintln!("user_templates: create dir failed: {err}");
            "템플릿 저장 폴더를 만들지 못했습니다.".to_string()
        })?;
    }
    refuse_symlink(&dir)?;
    if !dir.is_dir() {
        return Err("템플릿 저장 폴더가 올바르지 않습니다.".to_string());
    }
    Ok(dir)
}

fn load_index(dir: &Path) -> Result<Vec<UserTemplateMeta>, String> {
    let index_file = dir.join(INDEX_FILE_NAME);
    refuse_symlink(&index_file)?;
    let Ok(meta) = fs::symlink_metadata(&index_file) else {
        return Ok(Vec::new());
    };
    if meta.len() > MAX_INDEX_BYTES {
        return Err("템플릿 목록 파일이 허용 크기를 초과했습니다.".to_string());
    }
    let raw = fs::read_to_string(&index_file).map_err(|err| {
        eprintln!("user_templates: read index failed: {err}");
        "템플릿 목록을 읽지 못했습니다.".to_string()
    })?;
    let parsed: Vec<UserTemplateMeta> = serde_json::from_str(&raw).map_err(|err| {
        eprintln!("user_templates: parse index failed: {err}");
        "템플릿 목록 형식이 손상되었습니다.".to_string()
    })?;
    if parsed.len() > MAX_USER_TEMPLATES {
        return Err("템플릿 목록이 허용 개수를 초과했습니다.".to_string());
    }
    let mut clean: Vec<UserTemplateMeta> = Vec::with_capacity(parsed.len());
    for mut entry in parsed {
        let Ok(norm_id) = validate_template_id(&entry.id).map(str::to_string) else {
            continue;
        };
        let Ok(norm_format) = validate_template_format(&entry.format) else {
            continue;
        };
        let Ok(norm_name) = validate_template_name(&entry.name) else {
            continue;
        };
        if entry.bytes > 0
            && entry.bytes <= MAX_USER_TEMPLATE_BYTES
            && !clean.iter().any(|e| e.id == norm_id)
        {
            entry.id = norm_id;
            entry.name = norm_name;
            entry.format = norm_format.to_string();
            clean.push(entry);
        }
    }
    Ok(clean)
}

fn save_index(dir: &Path, entries: &[UserTemplateMeta]) -> Result<(), String> {
    let index_file = dir.join(INDEX_FILE_NAME);
    refuse_symlink(&index_file)?;
    let bytes = serde_json::to_vec_pretty(entries).map_err(|err| {
        eprintln!("user_templates: serialize index failed: {err}");
        "템플릿 목록을 기록하지 못했습니다.".to_string()
    })?;
    write_document_bytes(&index_file, &bytes).map_err(|err| {
        eprintln!("user_templates: write index failed: {err:?}");
        "템플릿 목록을 저장하지 못했습니다.".to_string()
    })?;
    Ok(())
}

fn encode_base64(bytes: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for chunk in bytes.chunks(3) {
        let b0 = u32::from(chunk[0]);
        let b1 = u32::from(chunk.get(1).copied().unwrap_or(0));
        let b2 = u32::from(chunk.get(2).copied().unwrap_or(0));
        let triple = (b0 << 16) | (b1 << 8) | b2;
        out.push(TABLE[((triple >> 18) & 0x3f) as usize] as char);
        out.push(TABLE[((triple >> 12) & 0x3f) as usize] as char);
        out.push(if chunk.len() > 1 {
            TABLE[((triple >> 6) & 0x3f) as usize] as char
        } else {
            '='
        });
        out.push(if chunk.len() > 2 {
            TABLE[(triple & 0x3f) as usize] as char
        } else {
            '='
        });
    }
    out
}

fn live_entries(dir: &Path, entries: Vec<UserTemplateMeta>) -> Vec<UserTemplateMeta> {
    let mut live = Vec::with_capacity(entries.len());
    for entry in entries {
        let file_target = dir.join(format!("{}.{}", entry.id, entry.format));
        if let Ok(meta) = fs::symlink_metadata(&file_target) {
            if meta.is_file()
                && !meta.file_type().is_symlink()
                && meta.len() > 0
                && meta.len() <= MAX_USER_TEMPLATE_BYTES as u64
            {
                live.push(entry);
            }
        }
    }
    live
}

/// Core save operation (testable without a Tauri runtime).
pub fn save_in_dir(
    base_data_dir: &Path,
    raw_name: &str,
    raw_format: &str,
    base64: &str,
) -> Result<UserTemplateMeta, String> {
    save_in_dir_with_index_writer(base_data_dir, raw_name, raw_format, base64, save_index)
}

fn save_in_dir_with_index_writer<F>(
    base_data_dir: &Path,
    raw_name: &str,
    raw_format: &str,
    base64: &str,
    write_index: F,
) -> Result<UserTemplateMeta, String>
where
    F: FnOnce(&Path, &[UserTemplateMeta]) -> Result<(), String>,
{
    let name = validate_template_name(raw_name)?;
    let format = validate_template_format(raw_format)?;
    let trimmed_b64 = base64.trim();
    if trimmed_b64.len() / 4 * 3 > MAX_USER_TEMPLATE_BYTES + 3 {
        return Err("템플릿 크기가 10 MiB 한도를 초과했습니다.".to_string());
    }
    let bytes = ConsorsOfficeIpcRouter::decode_base64(trimmed_b64)
        .ok_or_else(|| "템플릿 데이터가 올바른 Base64가 아닙니다.".to_string())?;
    if bytes.is_empty() {
        return Err("빈 템플릿은 저장할 수 없습니다.".to_string());
    }
    if bytes.len() > MAX_USER_TEMPLATE_BYTES {
        return Err("템플릿 크기가 10 MiB 한도를 초과했습니다.".to_string());
    }
    verify_document_bytes(format, &bytes).map_err(|err| {
        eprintln!("user_templates: refused .{format} bytes: {err}");
        "올바른 템플릿 파일 형식이 아니어서 저장할 수 없습니다.".to_string()
    })?;

    let _guard = store_mutex()
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    let dir = ensure_store_dir(base_data_dir)?;
    let mut entries = live_entries(&dir, load_index(&dir)?);
    let name_key = name.to_lowercase();
    let existing_pos = entries
        .iter()
        .position(|e| e.format == format && e.name.to_lowercase() == name_key);
    if existing_pos.is_none() && entries.len() >= MAX_USER_TEMPLATES {
        return Err(format!(
            "나의 템플릿은 최대 {MAX_USER_TEMPLATES}개까지 보관할 수 있습니다."
        ));
    }
    let other_total: usize = entries
        .iter()
        .enumerate()
        .filter(|&(i, _)| Some(i) != existing_pos)
        .map(|(_, e)| e.bytes)
        .try_fold(0usize, usize::checked_add)
        .unwrap_or(usize::MAX);
    if other_total
        .checked_add(bytes.len())
        .is_none_or(|sum| sum > MAX_USER_TEMPLATES_TOTAL_BYTES)
    {
        return Err("나의 템플릿 전체 용량 한도(100 MiB)를 초과했습니다.".to_string());
    }

    let old_id = existing_pos.map(|pos| entries[pos].id.clone());
    let id = allocate_template_id(&dir, format, &name, &entries, old_id.as_deref())?;
    let file_target = dir.join(format!("{id}.{format}"));
    refuse_symlink(&file_target)?;
    write_document_bytes(&file_target, &bytes).map_err(|err| {
        eprintln!("user_templates: write file failed: {err:?}");
        "템플릿 파일을 저장하지 못했습니다.".to_string()
    })?;

    let entry = UserTemplateMeta {
        id,
        name,
        format: format.to_string(),
        bytes: bytes.len(),
        updated_at: now_unix_ms(),
    };
    let old_entry = existing_pos.map(|pos| entries.remove(pos));
    entries.insert(0, entry.clone());
    if let Err(err) = write_index(&dir, &entries) {
        let _ = fs::remove_file(&file_target);
        return Err(err);
    }
    if let Some(old) = old_entry {
        let old_target = dir.join(format!("{}.{}", old.id, old.format));
        if let Ok(meta) = fs::symlink_metadata(&old_target) {
            if !meta.file_type().is_symlink() {
                if let Err(err) = fs::remove_file(&old_target) {
                    if err.kind() != std::io::ErrorKind::NotFound {
                        eprintln!("user_templates: cleanup replaced file failed: {err}");
                    }
                }
            }
        }
    }
    Ok(entry)
}

/// Core list operation (returns only templates whose backing regular file exists and fits bounds).
pub fn list_in_dir(base_data_dir: &Path) -> Result<Vec<UserTemplateMeta>, String> {
    let _guard = store_mutex()
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    let dir = base_data_dir.join(STORE_DIR_NAME);
    refuse_symlink(&dir)?;
    if !dir.exists() {
        return Ok(Vec::new());
    }
    let entries = load_index(&dir)?;
    Ok(live_entries(&dir, entries))
}

/// Core read operation by opaque ID.
pub fn read_in_dir(base_data_dir: &Path, raw_id: &str) -> Result<UserTemplatePayload, String> {
    let id = validate_template_id(raw_id)?;
    let _guard = store_mutex()
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    let dir = base_data_dir.join(STORE_DIR_NAME);
    refuse_symlink(&dir)?;
    let entries = load_index(&dir)?;
    let entry = entries
        .into_iter()
        .find(|e| e.id == id)
        .ok_or_else(|| "요청한 템플릿을 찾을 수 없습니다.".to_string())?;
    let format = validate_template_format(&entry.format)?;
    let file_target = dir.join(format!("{id}.{format}"));
    refuse_symlink(&file_target)?;
    let meta = fs::symlink_metadata(&file_target)
        .map_err(|_| "요청한 템플릿 파일을 찾을 수 없습니다.".to_string())?;
    if !meta.is_file() || meta.len() == 0 || meta.len() > MAX_USER_TEMPLATE_BYTES as u64 {
        return Err("템플릿 파일 크기가 허용 범위를 벗어났습니다.".to_string());
    }
    let bytes = fs::read(&file_target).map_err(|err| {
        eprintln!("user_templates: read file failed: {err}");
        "템플릿 파일을 읽지 못했습니다.".to_string()
    })?;
    verify_document_bytes(format, &bytes).map_err(|err| {
        eprintln!("user_templates: corrupt template on read: {err}");
        "보관된 템플릿 파일이 손상되어 열 수 없습니다.".to_string()
    })?;
    Ok(UserTemplatePayload {
        id: entry.id,
        file_name: format!("{}.{format}", entry.name),
        name: entry.name,
        format: format.to_string(),
        base64: encode_base64(&bytes),
    })
}

/// Core delete operation by opaque ID.
pub fn delete_in_dir(base_data_dir: &Path, raw_id: &str) -> Result<bool, String> {
    let id = validate_template_id(raw_id)?;
    let _guard = store_mutex()
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    let dir = base_data_dir.join(STORE_DIR_NAME);
    refuse_symlink(&dir)?;
    if !dir.exists() {
        return Ok(false);
    }
    let mut entries = load_index(&dir)?;
    let Some(pos) = entries.iter().position(|e| e.id == id) else {
        return Ok(false);
    };
    let removed = entries.remove(pos);
    let file_target = dir.join(format!("{}.{}", removed.id, removed.format));
    match fs::symlink_metadata(&file_target) {
        Ok(meta) => {
            if meta.file_type().is_symlink() {
                return Err("템플릿 저장소에 심볼릭 링크는 허용되지 않습니다.".to_string());
            }
            if let Err(err) = fs::remove_file(&file_target) {
                if err.kind() != std::io::ErrorKind::NotFound {
                    eprintln!("user_templates: remove file failed: {err}");
                    return Err("템플릿 파일을 삭제하지 못했습니다.".to_string());
                }
            }
        }
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => {}
        Err(err) => {
            eprintln!("user_templates: inspect file before delete failed: {err}");
            return Err("템플릿 파일을 삭제하지 못했습니다.".to_string());
        }
    }
    save_index(&dir, &entries)?;
    Ok(true)
}

fn app_data_root(app: &AppHandle) -> Result<PathBuf, IpcError> {
    app.path()
        .app_data_dir()
        .map_err(|_| IpcError::new("앱 데이터 폴더를 확인할 수 없습니다."))
}

#[tauri::command]
pub async fn save_user_template(
    _caller: ShellCaller,
    app: AppHandle,
    name: String,
    format: String,
    base64: String,
) -> Result<UserTemplateMeta, IpcError> {
    let root = app_data_root(&app)?;
    tauri::async_runtime::spawn_blocking(move || save_in_dir(&root, &name, &format, &base64))
        .await
        .map_err(|_| IpcError::new("템플릿 저장 작업을 실행하지 못했습니다."))?
        .map_err(IpcError::new)
}

#[tauri::command]
pub async fn list_user_templates(
    _caller: ShellCaller,
    app: AppHandle,
) -> Result<Vec<UserTemplateMeta>, IpcError> {
    let root = app_data_root(&app)?;
    tauri::async_runtime::spawn_blocking(move || list_in_dir(&root))
        .await
        .map_err(|_| IpcError::new("템플릿 목록 작업을 실행하지 못했습니다."))?
        .map_err(IpcError::new)
}

#[tauri::command]
pub async fn read_user_template(
    _caller: ShellCaller,
    app: AppHandle,
    id: String,
) -> Result<UserTemplatePayload, IpcError> {
    let root = app_data_root(&app)?;
    tauri::async_runtime::spawn_blocking(move || read_in_dir(&root, &id))
        .await
        .map_err(|_| IpcError::new("템플릿 읽기 작업을 실행하지 못했습니다."))?
        .map_err(IpcError::new)
}

#[tauri::command]
pub async fn delete_user_template(
    _caller: ShellCaller,
    app: AppHandle,
    id: String,
) -> Result<bool, IpcError> {
    let root = app_data_root(&app)?;
    tauri::async_runtime::spawn_blocking(move || delete_in_dir(&root, &id))
        .await
        .map_err(|_| IpcError::new("템플릿 삭제 작업을 실행하지 못했습니다."))?
        .map_err(IpcError::new)
}

#[cfg(test)]
mod tests {
    use super::*;
    use consorsoffice_formats::{
        pack_dotx_rich, DocumentFormat, RichBlock, RichDocument, RichParagraph, RichRun,
        UniversalFormatConverter,
    };

    fn sample_doc(text: &str) -> RichDocument {
        RichDocument {
            title: "템플릿".to_string(),
            blocks: vec![RichBlock::Paragraph(Box::new(RichParagraph {
                runs: vec![RichRun::plain(text)],
                ..RichParagraph::default()
            }))],
            ..RichDocument::default()
        }
    }

    fn sample_pages_template_b64(text: &str) -> String {
        let bytes =
            UniversalFormatConverter::encode_rich(&sample_doc(text), DocumentFormat::Pages, None)
                .unwrap();
        encode_base64(&bytes)
    }

    fn sample_dotx_b64(text: &str) -> String {
        let bytes = pack_dotx_rich(&sample_doc(text)).unwrap();
        encode_base64(&bytes)
    }

    #[test]
    fn saves_lists_reads_and_deletes_pages_template_and_dotx() {
        let dir = tempfile::tempdir().unwrap();
        let pages_b64 = sample_pages_template_b64("Pages 사용자 템플릿");
        let dotx_b64 = sample_dotx_b64("Word 사용자 서식");

        let saved_p = save_in_dir(dir.path(), "월간 보고서", "template", &pages_b64).unwrap();
        let saved_d = save_in_dir(dir.path(), "공문 양식", "dotx", &dotx_b64).unwrap();
        assert_eq!(saved_p.format, "template");
        assert_eq!(saved_d.format, "dotx");

        let listed = list_in_dir(dir.path()).unwrap();
        assert_eq!(listed.len(), 2);
        assert_eq!(listed[0].id, saved_d.id);
        assert_eq!(listed[1].id, saved_p.id);

        let payload = read_in_dir(dir.path(), &saved_p.id).unwrap();
        assert_eq!(payload.file_name, "월간 보고서.template");
        let decoded = ConsorsOfficeIpcRouter::decode_base64(&payload.base64).unwrap();
        let read_back = UniversalFormatConverter::decode_rich(&decoded, Some("template")).unwrap();
        assert_eq!(read_back.format, DocumentFormat::Pages);

        assert!(delete_in_dir(dir.path(), &saved_p.id).unwrap());
        assert!(!delete_in_dir(dir.path(), &saved_p.id).unwrap());
        assert_eq!(list_in_dir(dir.path()).unwrap().len(), 1);
    }

    #[test]
    fn refuses_hostile_names_formats_ids_and_corrupt_bytes() {
        let dir = tempfile::tempdir().unwrap();
        let valid_b64 = sample_pages_template_b64("정상");
        for bad_name in [
            "",
            "   ",
            "../escape",
            "a/b",
            "a\\b",
            "CON",
            "nul.txt",
            "bad:name",
            "line\nbreak",
            &"가".repeat(MAX_TEMPLATE_NAME_CHARS + 1),
        ] {
            assert!(
                save_in_dir(dir.path(), bad_name, "template", &valid_b64).is_err(),
                "expected refusal for {bad_name:?}"
            );
        }
        for bad_fmt in ["exe", "docx", "pages", "sh", "../template"] {
            assert!(save_in_dir(dir.path(), "정상", bad_fmt, &valid_b64).is_err());
        }
        assert!(save_in_dir(dir.path(), "깨짐", "template", &encode_base64(b"not a zip")).is_err());
        assert!(save_in_dir(dir.path(), "빈파일", "template", "").is_err());
        assert!(read_in_dir(dir.path(), "../etc/passwd").is_err());
        assert!(read_in_dir(dir.path(), "0123456789abcdef").is_err());
        assert!(delete_in_dir(dir.path(), "zzzzzzzzzzzzzzzz").is_err());
    }

    #[test]
    fn enforces_max_template_count_while_allowing_overwrite() {
        let dir = tempfile::tempdir().unwrap();
        let b64 = sample_pages_template_b64("한도");
        for idx in 0..MAX_USER_TEMPLATES {
            save_in_dir(dir.path(), &format!("템플릿_{idx}"), "template", &b64).unwrap();
        }
        assert!(save_in_dir(dir.path(), "템플릿_초과", "template", &b64).is_err());
        // Overwriting an existing template name succeeds even at the count ceiling.
        let updated = save_in_dir(dir.path(), "템플릿_0", "template", &b64).unwrap();
        assert_eq!(updated.name, "템플릿_0");
        assert_eq!(list_in_dir(dir.path()).unwrap().len(), MAX_USER_TEMPLATES);

        // Externally deleted backing file is pruned so saving a new template succeeds again.
        fs::remove_file(
            dir.path()
                .join(STORE_DIR_NAME)
                .join(format!("{}.template", updated.id)),
        )
        .unwrap();
        let replacement = save_in_dir(dir.path(), "템플릿_대체", "template", &b64).unwrap();
        assert_eq!(replacement.name, "템플릿_대체");
        assert_eq!(list_in_dir(dir.path()).unwrap().len(), MAX_USER_TEMPLATES);
    }

    #[cfg(unix)]
    #[test]
    fn refuses_symlinked_store_directory() {
        let dir = tempfile::tempdir().unwrap();
        let target = tempfile::tempdir().unwrap();
        std::os::unix::fs::symlink(target.path(), dir.path().join(STORE_DIR_NAME)).unwrap();
        let b64 = sample_pages_template_b64("링크");
        assert!(save_in_dir(dir.path(), "심볼릭", "template", &b64).is_err());
        assert!(list_in_dir(dir.path()).is_err());
    }

    #[test]
    fn overwrite_is_atomic_on_index_failure_and_uses_new_opaque_id() {
        let dir = tempfile::tempdir().unwrap();
        let v1_b64 = sample_pages_template_b64("버전 1 본문");
        let v2_b64 = sample_pages_template_b64("버전 2 본문");
        let saved_v1 = save_in_dir(dir.path(), "월간 보고서", "template", &v1_b64).unwrap();
        let store_dir = dir.path().join(STORE_DIR_NAME);
        let v1_path = store_dir.join(format!("{}.template", saved_v1.id));
        let v1_bytes = fs::read(&v1_path).unwrap();

        // Failed index commit during overwrite must leave v1 bytes and index intact and clean up the new file.
        let failed = save_in_dir_with_index_writer(
            dir.path(),
            "월간 보고서",
            "template",
            &v2_b64,
            |_, _| Err("injected index failure".to_string()),
        );
        assert!(failed.is_err());
        assert_eq!(
            fs::read(&v1_path).unwrap(),
            v1_bytes,
            "failed overwrite must preserve original v1 backing file untouched"
        );
        let tpl_files_after_fail: Vec<_> = fs::read_dir(&store_dir)
            .unwrap()
            .filter_map(|e| e.ok())
            .filter(|e| e.path().extension().and_then(|s| s.to_str()) == Some("template"))
            .collect();
        assert_eq!(
            tpl_files_after_fail.len(),
            1,
            "failed overwrite must remove newly written orphan file"
        );
        assert_eq!(list_in_dir(dir.path()).unwrap()[0].id, saved_v1.id);

        // Normal overwrite allocates a new opaque ID, commits index, and removes the old v1 backing file.
        let saved_v2 = save_in_dir(dir.path(), "월간 보고서", "template", &v2_b64).unwrap();
        assert_ne!(
            saved_v1.id, saved_v2.id,
            "overwrite must write to a fresh opaque ID file before replacing index.json"
        );
        assert!(
            !v1_path.exists(),
            "old backing file must be removed after index.json commit"
        );
        let read_v2 = read_in_dir(dir.path(), &saved_v2.id).unwrap();
        assert_eq!(read_v2.name, "월간 보고서");
        let decoded_v2 = ConsorsOfficeIpcRouter::decode_base64(&read_v2.base64).unwrap();
        assert_ne!(decoded_v2, v1_bytes);
        assert_eq!(list_in_dir(dir.path()).unwrap().len(), 1);
    }

    #[test]
    fn load_index_normalizes_uppercase_format_and_delete_propagates_remove_errors() {
        let dir = tempfile::tempdir().unwrap();
        let b64 = sample_pages_template_b64("정규화 테스트");
        let saved = save_in_dir(dir.path(), "양식", "template", &b64).unwrap();
        let store_dir = dir.path().join(STORE_DIR_NAME);

        // Rewrite index.json with uppercase format; load_index must normalize it to lowercase "template".
        let raw_idx = format!(
            r#"[{{"id":"{}","name":"양식","format":" TEMPLATE ","bytes":{},"updatedAt":1}}]"#,
            saved.id, saved.bytes
        );
        fs::write(store_dir.join(INDEX_FILE_NAME), raw_idx).unwrap();
        let listed = list_in_dir(dir.path()).unwrap();
        assert_eq!(listed.len(), 1);
        assert_eq!(
            listed[0].format, "template",
            "load_index must normalize entry.format to lowercase"
        );

        // Replace backing file with a non-empty directory so fs::remove_file fails with non-NotFound error.
        let target = store_dir.join(format!("{}.template", saved.id));
        fs::remove_file(&target).unwrap();
        fs::create_dir(&target).unwrap();
        fs::write(target.join("block"), b"x").unwrap();

        let del_res = delete_in_dir(dir.path(), &saved.id);
        assert!(
            del_res.is_err(),
            "delete_in_dir must propagate non-NotFound remove_file errors instead of swallowing them"
        );
        // Index must still contain the entry because deletion failed.
        let idx_after = load_index(&store_dir).unwrap();
        assert_eq!(idx_after.len(), 1);
    }

    #[test]
    fn load_index_trims_name_and_deduplicates_ids() {
        let dir = tempfile::tempdir().unwrap();
        let b64 = sample_pages_template_b64("중복 제거");
        let saved = save_in_dir(dir.path(), "양식", "template", &b64).unwrap();
        let store_dir = dir.path().join(STORE_DIR_NAME);
        let raw_idx = format!(
            r#"[{{"id":"{}","name":"  양식  ","format":"TEMPLATE","bytes":{},"updatedAt":2}},{{"id":"{}","name":"중복","format":"template","bytes":{},"updatedAt":1}}]"#,
            saved.id, saved.bytes, saved.id, saved.bytes
        );
        fs::write(store_dir.join(INDEX_FILE_NAME), raw_idx).unwrap();
        let listed = list_in_dir(dir.path()).unwrap();
        assert_eq!(listed.len(), 1, "duplicate IDs must be deduplicated");
        assert_eq!(listed[0].name, "양식", "entry.name must be trimmed");
    }

    #[cfg(unix)]
    #[test]
    fn refuses_dangling_symlink_store_dir_on_list_and_delete() {
        use std::os::unix::fs::symlink;
        let dir = tempfile::tempdir().unwrap();
        let missing_target = dir.path().join("does-not-exist");
        symlink(&missing_target, dir.path().join(STORE_DIR_NAME)).unwrap();
        assert!(
            list_in_dir(dir.path()).is_err(),
            "list_in_dir must fail closed on a dangling symlink store dir"
        );
        assert!(
            delete_in_dir(dir.path(), "0123456789abcdef").is_err(),
            "delete_in_dir must fail closed on a dangling symlink store dir"
        );
    }
}
