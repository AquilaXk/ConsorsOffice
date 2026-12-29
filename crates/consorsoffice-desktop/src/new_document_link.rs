//! New-document hyperlinks of the worksheet link dialog (PD-1071, PD-1085).
//!
//! "새 문서 만들기" creates a new blank document of any supported office format (defaulting to XLSX
//! when no extension is typed) in a location the user picks in the native save dialog and links to
//! it with a plain local `file:///` address. The page proposes a document name only; the folder is
//! kept here between the pick and the create, and the link target is computed from the file
//! actually written. Opening a `file:` link goes through this command as well, so the page can
//! neither choose the folder nor hand an arbitrary path to the OS.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use consorsoffice_formats::{
    file_link_target, DocumentFormat, UniversalDocumentModel, UniversalFormatConverter,
};
use serde::Serialize;
use tauri::{AppHandle, State, WebviewWindow};
use tauri_plugin_dialog::DialogExt;

use crate::save_file;
use crate::save_verify::verify_document_bytes;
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

/// Document formats the shell can create blank, verify with `verify_document_bytes`, and open via
/// `WindowKind::for_path` (PD-1085). Listed in the native "새 문서 만들기" save dialog filter order,
/// with XLSX first as the spreadsheet default when no extension is typed.
pub const SUPPORTED_NEW_DOCUMENT_FORMATS: &[(&str, &str)] = &[
    ("xlsx", "통합 문서 (*.xlsx)"),
    ("xls", "통합 문서 97-2003 (*.xls)"),
    ("ods", "OpenDocument 스프레드시트 (*.ods)"),
    ("csv", "CSV 쉼표로 분리 (*.csv)"),
    ("tsv", "TSV 탭으로 분리 (*.tsv)"),
    ("docx", "문서 (*.docx)"),
    ("doc", "문서 97-2003 (*.doc)"),
    ("odt", "OpenDocument 문서 (*.odt)"),
    ("rtf", "서식 있는 텍스트 (*.rtf)"),
    ("md", "마크다운 (*.md)"),
    ("markdown", "마크다운 (*.markdown)"),
    ("txt", "텍스트 문서 (*.txt)"),
    ("hwpx", "한글 문서 (*.hwpx)"),
    ("hwp", "한글 5.0 문서 (*.hwp)"),
    ("pptx", "프레젠테이션 (*.pptx)"),
    ("ppt", "프레젠테이션 97-2003 (*.ppt)"),
    ("ppsx", "프레젠테이션 쇼 (*.ppsx)"),
    ("odp", "OpenDocument 프레젠테이션 (*.odp)"),
    ("pdf", "PDF 문서 (*.pdf)"),
];

/// Returns the `DocumentFormat` for a supported new-document extension, or `None` when unsupported.
fn supported_new_document_format(ext: &str) -> Option<DocumentFormat> {
    if !SUPPORTED_NEW_DOCUMENT_FORMATS
        .iter()
        .any(|(candidate, _)| *candidate == ext)
    {
        return None;
    }
    DocumentFormat::from_extension(ext)
}

/// Checks the proposed new document name and returns the normalized file name: no separators or
/// control characters, an extension in `SUPPORTED_NEW_DOCUMENT_FORMATS` (`xlsx` appended when
/// absent), the bounds of `save_file::split_file_name`, and no Windows reserved stem.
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
    if supported_new_document_format(&ext).is_none() {
        return Err("지원하지 않는 새 문서 형식입니다.".to_string());
    }
    let Some((stem, _)) = base.rsplit_once('.') else {
        return Err("저장할 수 없는 파일 이름입니다.".to_string());
    };
    if stem.starts_with('.') {
        return Err("새 문서 이름에 사용할 수 없는 문자가 있습니다.".to_string());
    }
    Ok(format!("{stem}.{ext}"))
}

/// Generates a valid blank document of `format` and verifies it fail-closed before touching disk.
fn blank_document_bytes(
    format: DocumentFormat,
    ext: &str,
    stem: &str,
) -> Result<Vec<u8>, IpcError> {
    let title = match format {
        DocumentFormat::Xlsx
        | DocumentFormat::Xls
        | DocumentFormat::Ods
        | DocumentFormat::Csv
        | DocumentFormat::Tsv => "Sheet1".to_string(),
        _ => stem.to_string(),
    };
    let model = UniversalDocumentModel {
        title,
        paragraphs: vec![String::new()],
        tables: Vec::new(),
        sheet_cells: Vec::new(),
        slides: vec![(String::new(), Vec::new(), String::new())],
        official_agency: None,
    };
    let bytes = UniversalFormatConverter::encode(&model, format)
        .map_err(|_| IpcError::new("새 문서를 만들지 못했습니다."))?;
    if bytes.is_empty() {
        return Err(IpcError::new("새 문서를 만들지 못했습니다."));
    }
    verify_document_bytes(ext, &bytes)
        .map_err(|_| IpcError::new("새 문서를 만들지 못했습니다."))?;
    Ok(bytes)
}

/// Writes the empty document `name` into `folder` without replacing an existing file and returns
/// its `file:///` link target and final file name.
pub fn create_new_document(
    folder: &Path,
    name: &str,
) -> Result<(PathBuf, String, String), IpcError> {
    let name = new_document_file_name(name).map_err(IpcError::new)?;
    let (base, ext) = save_file::split_file_name(&name).map_err(IpcError::new)?;
    let Some((stem, _)) = base.rsplit_once('.') else {
        return Err(IpcError::new("새 문서를 만들지 못했습니다."));
    };
    let format = supported_new_document_format(&ext)
        .ok_or_else(|| IpcError::new("지원하지 않는 새 문서 형식입니다."))?;
    let path = folder.join(&name);
    if path.symlink_metadata().is_ok() {
        return Err(IpcError::new("같은 이름의 파일이 이미 있습니다."));
    }
    let bytes = blank_document_bytes(format, &ext, stem)?;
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

/// Shows the native "새 문서 만들기" save dialog with format filters so the user chooses folder,
/// file name and format together (matching the reference app's `변경…` dialog, PD-1085). Nothing is
/// written yet; the chosen folder stays in `NewDocumentFolders` until `create_new_document_link`.
#[tauri::command]
pub async fn pick_new_document_path(
    _caller: ShellCaller,
    app: AppHandle,
    window: WebviewWindow,
    file_name: String,
    folders: State<'_, NewDocumentFolders>,
) -> Result<PickedNewDocument, IpcError> {
    let initial_name = if file_name.trim().is_empty() {
        "새 문서.xlsx".to_string()
    } else {
        new_document_file_name(&file_name).map_err(IpcError::new)?
    };
    let (tx, rx) = std::sync::mpsc::channel();
    let mut dialog = app
        .dialog()
        .file()
        .set_parent(&window)
        .set_title("새 문서 만들기")
        .set_file_name(&initial_name);
    for &(ext, label) in SUPPORTED_NEW_DOCUMENT_FORMATS {
        dialog = dialog.add_filter(label, &[ext]);
    }
    dialog.save_file(move |picked| {
        let _ = tx.send(picked);
    });
    let picked = tauri::async_runtime::spawn_blocking(move || rx.recv().ok().flatten())
        .await
        .map_err(|err| {
            eprintln!("new document: save dialog task failed: {err}");
            IpcError::new("파일 대화상자를 열지 못했습니다.")
        })?;
    let Some(picked) = picked else {
        return Ok(PickedNewDocument::cancelled());
    };
    let picked_path = picked
        .into_path()
        .map_err(|_| IpcError::new("선택한 경로를 확인할 수 없습니다."))?;
    let raw_name = picked_path
        .file_name()
        .and_then(|n| n.to_str())
        .ok_or_else(|| IpcError::new("선택한 파일 이름을 확인할 수 없습니다."))?;
    let name = new_document_file_name(raw_name).map_err(IpcError::new)?;
    let parent = picked_path
        .parent()
        .ok_or_else(|| IpcError::new("선택한 폴더를 확인할 수 없습니다."))?;
    #[expect(
        clippy::disallowed_methods,
        reason = "internal symlink boundary for the picked folder before linking a new document"
    )]
    let folder = std::fs::canonicalize(parent)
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
    fn a_new_document_name_accepts_supported_formats_and_defaults_to_xlsx() {
        assert_eq!(new_document_file_name("예산안").unwrap(), "예산안.xlsx");
        assert_eq!(new_document_file_name(" 예산안 ").unwrap(), "예산안.xlsx");
        assert_eq!(
            new_document_file_name("Report.XLSX").unwrap(),
            "Report.xlsx"
        );
        assert_eq!(new_document_file_name("a.b.xlsx").unwrap(), "a.b.xlsx");
        assert_eq!(
            new_document_file_name("보고서.DOCX").unwrap(),
            "보고서.docx"
        );
        assert_eq!(new_document_file_name("발표.pptx").unwrap(), "발표.pptx");
        assert_eq!(new_document_file_name("표.ods").unwrap(), "표.ods");
        assert_eq!(new_document_file_name("공문.hwpx").unwrap(), "공문.hwpx");
        assert_eq!(new_document_file_name("메모.txt").unwrap(), "메모.txt");
        assert_eq!(new_document_file_name("문서.pdf").unwrap(), "문서.pdf");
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
            "Report.docm",
            "Report.pptm",
            "index.html",
            "run.exe",
            "script.sh",
            "CON",
            "CON.xlsx",
            "LPT1.docx",
        ] {
            assert!(new_document_file_name(bad).is_err(), "{bad:?}");
        }
        assert!(new_document_file_name(&"가".repeat(200)).is_ok());
        assert!(new_document_file_name(&"가".repeat(201)).is_err());
    }

    #[test]
    fn creating_a_new_document_supports_every_listed_format_and_passes_save_and_open_checks() {
        let dir = tempfile::tempdir().unwrap();
        for &(ext, _) in SUPPORTED_NEW_DOCUMENT_FORMATS {
            let input = format!("sample_{ext}.{ext}");
            let (path, target, name) = create_new_document(dir.path(), &input)
                .unwrap_or_else(|err| panic!("failed to create .{ext}: {err:?}"));
            assert_eq!(name, input);
            assert_eq!(path, dir.path().join(&input));
            assert!(target.starts_with("file:///"), "{target}");
            assert!(target.ends_with(&format!(".{ext}")), "{target}");
            assert_eq!(file_link_target(&target).as_deref(), Some(target.as_str()));
            assert!(
                crate::windows::WindowKind::for_path(&path).is_some(),
                ".{ext} must be openable by WindowKind::for_path"
            );
            let bytes = std::fs::read(&path).unwrap();
            assert!(!bytes.is_empty(), ".{ext} must not be empty");
            verify_document_bytes(ext, &bytes)
                .unwrap_or_else(|err| panic!(".{ext} failed verify_document_bytes: {err}"));
        }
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
        let entries = consorsoffice_formats::ZipArchiveCodec::unpack(
            &bytes,
            &consorsoffice_formats::ZipSecurityPolicy::default(),
        )
        .unwrap();
        let workbook_entry = entries
            .iter()
            .find(|e| e.path == "xl/workbook.xml")
            .expect("xl/workbook.xml present");
        let workbook = String::from_utf8(workbook_entry.data.clone()).unwrap();
        assert!(workbook.contains("Sheet1"), "{workbook}");
        assert!(entries.iter().any(|e| e.path == "xl/worksheets/sheet1.xml"));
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
            crate::windows::path_key(&tauri::Url::parse(&target).unwrap().to_file_path().unwrap()),
            crate::windows::path_key(&path)
        );
        assert_eq!(
            file_target_of(&dir.join("missing.xlsx")).unwrap(),
            tauri::Url::from_file_path(dir.join("missing.xlsx"))
                .unwrap()
                .to_string()
        );
    }
}
