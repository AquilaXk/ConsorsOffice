//! New-document hyperlinks of the worksheet link dialog (PD-1071).
//!
//! "새 문서 만들기" creates a new XLSX workbook in a folder the user picks in the native folder
//! dialog and links to it with a plain local `file:///` address. The page proposes a document name
//! only; the folder is kept here between the pick and the create, and the link target is computed
//! from the file actually written. Opening a `file:` link goes through this command as well, so the
//! page can neither choose the folder nor hand an arbitrary path to the OS.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use consorsoffice_app::ConsorsOfficeIpcRouter;
use consorsoffice_formats::file_link_target;
use serde::Serialize;
use tauri::{AppHandle, State, WebviewWindow};
use tauri_plugin_dialog::DialogExt;

use crate::save_file;
use crate::shell_caller::ShellCaller;
use crate::window_commands::{self, OpenOutcome};
use crate::IpcError;

/// Characters a new document name may not hold (as in `save_file::split_file_name`), plus the
/// separators of both platforms.
const FORBIDDEN_NAME_CHARS: [char; 9] = ['/', '\\', '<', '>', ':', '"', '|', '?', '*'];
/// Longest new document name, in Unicode scalar characters, extension included.
pub const MAX_NEW_DOCUMENT_NAME_CHARS: usize = 200;
/// Pending folders kept at once (one per window in practice); older entries are dropped past this.
const MAX_PENDING_FOLDERS: usize = 64;

/// Folders chosen in the folder dialog, keyed by the window that asked.
pub struct NewDocumentFolders {
    folders: Mutex<HashMap<String, (PathBuf, String)>>,
}

impl NewDocumentFolders {
    pub fn new() -> Self {
        Self {
            folders: Mutex::new(HashMap::new()),
        }
    }

    fn set(&self, window: &str, folder: PathBuf, name: String) {
        let mut folders = self
            .folders
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if !folders.contains_key(window) && folders.len() >= MAX_PENDING_FOLDERS {
            folders.clear();
        }
        folders.insert(window.to_string(), (folder, name));
    }

    fn get(&self, window: &str) -> Option<PathBuf> {
        self.folders
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .get(window)
            .map(|(folder, _)| folder.clone())
    }

    fn clear(&self, window: &str) {
        self.folders
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .remove(window);
    }
}

impl Default for NewDocumentFolders {
    fn default() -> Self {
        Self::new()
    }
}

#[derive(Debug, Serialize, PartialEq, Eq)]
pub struct PickedNewDocument {
    status: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    folder: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    name: Option<String>,
}

impl PickedNewDocument {
    fn cancelled() -> Self {
        Self {
            status: "cancelled",
            folder: None,
            name: None,
        }
    }
}

#[derive(Debug, Serialize, PartialEq, Eq)]
pub struct CreatedNewDocument {
    status: &'static str,
    target: String,
    name: String,
}

/// Checks the proposed new document name and returns the XLSX file name: no separators or control
/// characters, an extension of `xlsx` (appended when absent), the bounds of `save_file::split_file_name`
/// and no Windows reserved stem.
pub fn new_document_file_name(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("새 문서 이름을 입력하세요.".to_string());
    }
    if trimmed.chars().count() > MAX_NEW_DOCUMENT_NAME_CHARS {
        return Err(format!(
            "새 문서 이름은 {MAX_NEW_DOCUMENT_NAME_CHARS}자 이하여야 합니다."
        ));
    }
    if trimmed.chars().any(char::is_control)
        || trimmed.chars().any(|c| FORBIDDEN_NAME_CHARS.contains(&c))
    {
        return Err("새 문서 이름에 사용할 수 없는 문자가 있습니다.".to_string());
    }
    if trimmed.starts_with('.') || trimmed.ends_with('.') {
        return Err("새 문서 이름은 마침표로 시작하거나 끝날 수 없습니다.".to_string());
    }
    let candidate = if trimmed.contains('.') {
        trimmed.to_string()
    } else {
        format!("{trimmed}.xlsx")
    };
    let (base, ext) = save_file::split_file_name(&candidate)?;
    if ext != "xlsx" {
        return Err("새 문서는 XLSX 문서로만 만들 수 있습니다.".to_string());
    }
    let Some((stem, _)) = base.rsplit_once('.') else {
        return Err("저장할 수 없는 파일 이름입니다.".to_string());
    };
    if stem.starts_with('.') {
        return Err("새 문서 이름에 사용할 수 없는 문자가 있습니다.".to_string());
    }
    Ok(format!("{stem}.xlsx"))
}

/// An empty one-sheet workbook encoded as XLSX by the engine's own converter.
fn blank_workbook_xlsx(stem: &str) -> Result<Vec<u8>, IpcError> {
    let payload = serde_json::json!({
        "sourceFormat": "xlsx",
        "targetFormat": "xlsx",
        "title": stem,
        "acceptPasswordLoss": true,
        "sheets": [{ "name": "Sheet1", "cells": [] }],
    })
    .to_string();
    let response = ConsorsOfficeIpcRouter::dispatch("convert_document_format", &payload)
        .map_err(|_| IpcError::new("새 문서를 만들지 못했습니다."))?;
    let value: serde_json::Value = serde_json::from_str(&response)
        .map_err(|_| IpcError::new("새 문서를 만들지 못했습니다."))?;
    let Some(base64) = value
        .get("convertedBase64")
        .and_then(serde_json::Value::as_str)
    else {
        return Err(IpcError::new("새 문서를 만들지 못했습니다."));
    };
    ConsorsOfficeIpcRouter::decode_base64(base64)
        .filter(|bytes| !bytes.is_empty())
        .ok_or_else(|| IpcError::new("새 문서를 만들지 못했습니다."))
}

/// Writes the empty workbook `name` into `folder` without replacing an existing file and returns
/// its `file:///` link target and final file name.
pub fn create_new_document(
    folder: &Path,
    name: &str,
) -> Result<(PathBuf, String, String), IpcError> {
    let name = new_document_file_name(name).map_err(IpcError::new)?;
    let (base, _) = save_file::split_file_name(&name).map_err(IpcError::new)?;
    let Some((stem, _)) = base.rsplit_once('.') else {
        return Err(IpcError::new("새 문서를 만들지 못했습니다."));
    };
    let path = folder.join(&name);
    if path.symlink_metadata().is_ok() {
        return Err(IpcError::new("같은 이름의 파일이 이미 있습니다."));
    }
    let bytes = blank_workbook_xlsx(stem)?;
    save_file::write_document_bytes(&path, &bytes)
        .map_err(|_| IpcError::new("새 문서를 만들지 못했습니다."))?;
    let target = file_target_of(&path)?;
    Ok((path, target, name))
}

/// The `file:///` address of an absolute local path, checked by the link policy.
fn file_target_of(path: &Path) -> Result<String, IpcError> {
    let path = path.to_path_buf();
    let url = tauri::Url::from_file_path(path)
        .map_err(|_| IpcError::new("새 문서를 만들지 못했습니다."))?;
    file_link_target(url.as_str()).ok_or_else(|| IpcError::new("새 문서를 만들지 못했습니다."))
}

/// Shows the folder dialog for a new document. The answer carries the chosen folder (shown in the
/// dialog) and the XLSX file name the name box should hold; nothing is written yet.
#[tauri::command]
pub async fn pick_new_document_path(
    _caller: ShellCaller,
    app: AppHandle,
    window: WebviewWindow,
    file_name: String,
    folders: State<'_, NewDocumentFolders>,
) -> Result<PickedNewDocument, IpcError> {
    let name = if file_name.trim().is_empty() {
        "새 문서.xlsx".to_string()
    } else {
        new_document_file_name(&file_name).map_err(IpcError::new)?
    };
    let (tx, rx) = std::sync::mpsc::channel();
    app.dialog()
        .file()
        .set_parent(&window)
        .set_title("새 문서를 저장할 폴더 선택")
        .pick_folder(move |picked| {
            let _ = tx.send(picked);
        });
    let picked = tauri::async_runtime::spawn_blocking(move || rx.recv().ok().flatten())
        .await
        .map_err(|err| {
            eprintln!("new document: folder dialog task failed: {err}");
            IpcError::new("폴더 대화상자를 열지 못했습니다.")
        })?;
    let Some(picked) = picked else {
        return Ok(PickedNewDocument::cancelled());
    };
    let folder = picked
        .into_path()
        .map_err(|_| IpcError::new("선택한 폴더를 확인할 수 없습니다."))?;
    #[expect(
        clippy::disallowed_methods,
        reason = "internal symlink boundary for the picked folder before linking a new workbook"
    )]
    let folder = std::fs::canonicalize(&folder)
        .map_err(|_| IpcError::new("선택한 폴더를 확인할 수 없습니다."))?;
    if !folder.is_dir() {
        return Err(IpcError::new("선택한 폴더를 확인할 수 없습니다."));
    }
    let shown = crate::windows::strip_windows_verbatim(folder.clone());
    folders.set(window.label(), folder, name.clone());
    Ok(PickedNewDocument {
        status: "chosen",
        folder: Some(shown.to_string_lossy().into_owned()),
        name: Some(name),
    })
}

/// Creates the new empty workbook in the folder chosen by `pick_new_document_path` of this window,
/// links to it and, when `edit_now`, opens it in its own document window.
#[tauri::command]
pub async fn create_new_document_link(
    _caller: ShellCaller,
    app: AppHandle,
    window: WebviewWindow,
    file_name: String,
    edit_now: Option<bool>,
    folders: State<'_, NewDocumentFolders>,
) -> Result<CreatedNewDocument, IpcError> {
    let label = window.label().to_string();
    let Some(folder) = folders.get(&label) else {
        return Err(IpcError::new(
            "새 문서를 저장할 위치가 선택되지 않았습니다.",
        ));
    };
    let name = new_document_file_name(&file_name).map_err(IpcError::new)?;
    let folder_for_task = folder.clone();
    let name_for_task = name.clone();
    let (path, target, name) = tauri::async_runtime::spawn_blocking(move || {
        create_new_document(&folder_for_task, &name_for_task)
    })
    .await
    .map_err(|err| {
        eprintln!("new document: create task failed: {err}");
        IpcError::new("새 문서를 만들지 못했습니다.")
    })??;
    folders.clear(&label);
    if edit_now.unwrap_or(false) {
        let handle = app.clone();
        tauri::async_runtime::spawn_blocking(move || window_commands::open_path(&handle, &path))
            .await
            .map_err(|err| {
                eprintln!("new document: open task failed: {err}");
                IpcError::new("새 문서를 열지 못했습니다.")
            })?
            .map_err(IpcError::new)?;
    }
    Ok(CreatedNewDocument {
        status: "created",
        target,
        name,
    })
}

/// A picked existing local file as the `file:///` link target the policy accepts (PD-1080).
#[derive(Debug, Serialize, PartialEq, Eq)]
pub struct PickedFileLink {
    status: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    target: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    name: Option<String>,
}

impl PickedFileLink {
    fn cancelled() -> Self {
        Self {
            status: "cancelled",
            target: None,
            name: None,
        }
    }
}

/// Shows the file dialog for an existing file to link to (파일 위치 찾기). The answer carries the
/// `file:///` target of the picked file under the link policy and its file name, never its path.
#[tauri::command]
pub async fn pick_file_link(
    _caller: ShellCaller,
    app: AppHandle,
    window: WebviewWindow,
) -> Result<PickedFileLink, IpcError> {
    let (tx, rx) = std::sync::mpsc::channel();
    app.dialog()
        .file()
        .set_parent(&window)
        .set_title("파일 위치 찾기")
        .pick_file(move |picked| {
            let _ = tx.send(picked);
        });
    let picked = tauri::async_runtime::spawn_blocking(move || rx.recv().ok().flatten())
        .await
        .map_err(|err| {
            eprintln!("file link: dialog task failed: {err}");
            IpcError::new("파일 대화상자를 열지 못했습니다.")
        })?;
    let Some(picked) = picked else {
        return Ok(PickedFileLink::cancelled());
    };
    let path = picked
        .into_path()
        .map_err(|_| IpcError::new("선택한 파일을 확인할 수 없습니다."))?;
    picked_file_link(&path)
}

/// The chosen file as a link answer, with the target checked by the link policy.
fn picked_file_link(path: &Path) -> Result<PickedFileLink, IpcError> {
    let target =
        file_target_of(path).map_err(|_| IpcError::new("선택한 파일을 확인할 수 없습니다."))?;
    Ok(PickedFileLink {
        status: "chosen",
        target: Some(target),
        name: path
            .file_name()
            .map(|name| name.to_string_lossy().into_owned()),
    })
}

/// Opens a local `file:` link target (a new document created from a sheet link) by the shell's
/// own opener. Only the plain local form of `file_link_target` is accepted; web and mail addresses
/// keep using `open_link`.
#[tauri::command]
pub async fn open_file_link(
    _caller: ShellCaller,
    app: AppHandle,
    url: String,
) -> Result<OpenOutcome, IpcError> {
    let kept = file_link_target(&url).ok_or_else(|| IpcError::new("열 수 없는 주소입니다."))?;
    let parsed = tauri::Url::parse(&kept).map_err(|_| IpcError::new("열 수 없는 주소입니다."))?;
    let path = parsed
        .to_file_path()
        .map_err(|_| IpcError::new("열 수 없는 주소입니다."))?;
    let metadata =
        std::fs::metadata(&path).map_err(|_| IpcError::new("파일을 찾을 수 없습니다."))?;
    if !metadata.is_file() {
        return Err(IpcError::new("파일을 찾을 수 없습니다."));
    }
    let handle = app.clone();
    tauri::async_runtime::spawn_blocking(move || window_commands::open_path(&handle, &path))
        .await
        .map_err(|err| {
            eprintln!("open: file link task failed: {err}");
            IpcError::new("파일을 열지 못했습니다.")
        })?
        .map_err(IpcError::new)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_new_document_name_is_a_single_xlsx_file_name() {
        assert_eq!(new_document_file_name("예산안").unwrap(), "예산안.xlsx");
        assert_eq!(new_document_file_name(" 예산안 ").unwrap(), "예산안.xlsx");
        assert_eq!(
            new_document_file_name("Report.XLSX").unwrap(),
            "Report.xlsx"
        );
        assert_eq!(new_document_file_name("a.b.xlsx").unwrap(), "a.b.xlsx");
        for bad in [
            "",
            "   ",
            "../escape",
            "dir/name",
            "dir\\name",
            "name\u{0}.xlsx",
            "name?.xlsx",
            "name*.xlsx",
            "a<b>.xlsx",
            ".hidden.xlsx",
            "trailing.",
            "Report.xlsm",
            "Report.xlsx.txt",
            "CON",
            "CON.xlsx",
            "LPT1.xlsx",
        ] {
            assert!(new_document_file_name(bad).is_err(), "{bad:?}");
        }
        assert!(new_document_file_name(&"가".repeat(200)).is_ok());
        assert!(new_document_file_name(&"가".repeat(201)).is_err());
    }

    #[test]
    fn creating_a_new_document_writes_a_valid_empty_workbook_and_keeps_existing_files() {
        let dir = tempfile::tempdir().unwrap();
        let (path, target, name) = create_new_document(dir.path(), "예산안").unwrap();
        assert_eq!(name, "예산안.xlsx");
        assert_eq!(path, dir.path().join("예산안.xlsx"));
        assert!(target.starts_with("file:///"));
        assert!(target.ends_with(".xlsx"));
        assert_eq!(file_link_target(&target).as_deref(), Some(target.as_str()));
        let bytes = std::fs::read(&path).unwrap();
        assert!(bytes.starts_with(b"PK"));
        let mut archive = zip::ZipArchive::new(std::io::Cursor::new(&bytes)).unwrap();
        let mut workbook = String::new();
        std::io::Read::read_to_string(
            &mut archive.by_name("xl/workbook.xml").unwrap(),
            &mut workbook,
        )
        .unwrap();
        assert!(workbook.contains("Sheet1"), "{workbook}");
        assert!(archive.by_name("xl/worksheets/sheet1.xml").is_ok());
        let before = std::fs::read(&path).unwrap();
        assert!(create_new_document(dir.path(), "예산안").is_err());
        assert_eq!(std::fs::read(&path).unwrap(), before);
        // The folder choice cannot carry a path: the name is always one component of the folder.
        assert!(create_new_document(dir.path(), "../escape").is_err());
        assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 1);
    }

    #[test]
    fn a_picked_existing_file_becomes_the_plain_file_target_and_its_name() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("Report 2026.xlsx");
        let picked = picked_file_link(&path).unwrap();
        assert_eq!(picked.status, "chosen");
        assert_eq!(picked.name.as_deref(), Some("Report 2026.xlsx"));
        let target = picked.target.unwrap();
        assert!(target.starts_with("file:///"));
        assert!(target.ends_with("/Report%202026.xlsx"), "{target}");
        assert_eq!(file_link_target(&target).as_deref(), Some(target.as_str()));
        assert_eq!(
            PickedFileLink::cancelled(),
            PickedFileLink {
                status: "cancelled",
                target: None,
                name: None,
            }
        );
    }

    #[test]
    fn a_file_link_target_only_opens_plain_local_files_of_supported_kinds() {
        let dir = tempfile::tempdir().unwrap();
        #[expect(
            clippy::disallowed_methods,
            reason = "test canonicalizes its temporary directory before comparing file:// paths"
        )]
        let dir = std::fs::canonicalize(dir.path()).unwrap();
        let (path, target, _) = create_new_document(&dir, "book").unwrap();
        assert_eq!(
            tauri::Url::parse(&target).unwrap().to_file_path().unwrap(),
            path
        );
        assert_eq!(
            file_target_of(&dir.join("missing.xlsx")).unwrap(),
            tauri::Url::from_file_path(dir.join("missing.xlsx"))
                .unwrap()
                .to_string()
        );
    }
}
