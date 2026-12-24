//! Recent documents of the desktop shell (PD-088). The list is stored as plain paths in the app's
//! data directory and stays in Rust: the WebView only receives an opaque id, the display name and
//! the document kind, and asks to open an entry by that id. The one thing derived from the file that
//! the page may also ask for by id is its embedded picture (`preview/`, PD-106).

use crate::save_file::write_document_bytes;
use crate::windows::{display_name, path_key, WindowKind};
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Manager};

pub const MAX_RECENT: usize = 10;
const FILE_NAME: &str = "recent-documents.json";
/// The page's fixed global that reloads its recent lists from the shell; it takes no argument, so
/// no list content travels through the script (PD-102, PD-127).
const CHANGED_SCRIPT: &str =
    "window.__CONSORSOFFICE_RECENTS_CHANGED__ && window.__CONSORSOFFICE_RECENTS_CHANGED__();";

/// Tells every open window that the recent list changed so it asks the shell for it again.
pub fn notify_changed(app: &AppHandle) {
    for window in app.webview_windows().into_values() {
        let _ = window.eval(CHANGED_SCRIPT);
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RecentEntry {
    pub path: PathBuf,
    pub opened_at: Option<u64>,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(untagged)]
enum StoredRecent {
    Legacy(String),
    Entry {
        path: String,
        #[serde(default, rename = "openedAt", skip_serializing_if = "Option::is_none")]
        opened_at: Option<u64>,
    },
}

/// What the page sees of an entry.
#[derive(Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct RecentView {
    pub id: String,
    pub name: String,
    pub kind: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub modified_at: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub opened_at: Option<u64>,
}

fn modified_epoch_ms(path: &Path) -> Option<u64> {
    let modified = fs::metadata(path).ok()?.modified().ok()?;
    let millis = modified.duration_since(UNIX_EPOCH).ok()?.as_millis();
    u64::try_from(millis).ok()
}

fn now_epoch_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .ok()
        .and_then(|d| u64::try_from(d.as_millis()).ok())
        .unwrap_or(0)
}

/// Opaque, stable id of a path (FNV-1a over the comparison key); it cannot be turned back into a path.
pub fn recent_id(path: &Path) -> String {
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for byte in path_key(path).bytes() {
        hash ^= u64::from(byte);
        hash = hash.wrapping_mul(0x0000_0100_0000_01b3);
    }
    let mut hex = [0u8; 16];
    for (i, &byte) in hash.to_be_bytes().iter().enumerate() {
        hex[i * 2] = HEX[usize::from(byte >> 4)];
        hex[i * 2 + 1] = HEX[usize::from(byte & 0x0f)];
    }
    std::str::from_utf8(&hex).unwrap_or_default().to_string()
}

#[derive(Debug, Default, Clone)]
pub struct RecentList {
    entries: Vec<RecentEntry>,
}

impl RecentList {
    /// Moves (or inserts) a document to the front with a strictly advancing `opened_at`; the list
    /// never exceeds `MAX_RECENT`.
    pub fn add(&mut self, path: PathBuf) {
        let floor = self
            .entries
            .iter()
            .filter_map(|e| e.opened_at)
            .max()
            .unwrap_or(0);
        let opened_at = Some(now_epoch_ms().max(floor.saturating_add(1)));
        let key = path_key(&path);
        self.entries.retain(|e| path_key(&e.path) != key);
        self.entries.insert(0, RecentEntry { path, opened_at });
        self.entries.truncate(MAX_RECENT);
    }

    fn push_loaded(&mut self, path: PathBuf, opened_at: Option<u64>) {
        let key = path_key(&path);
        if self.entries.len() >= MAX_RECENT || self.entries.iter().any(|e| path_key(&e.path) == key)
        {
            return;
        }
        self.entries.push(RecentEntry { path, opened_at });
    }

    /// Forgets every entry (the reference app's 목록 비우기).
    pub fn clear(&mut self) {
        self.entries.clear();
    }

    /// Forgets the entry of `path` (a document the shell could not show); true when one was removed.
    pub fn remove(&mut self, path: &Path) -> bool {
        let key = path_key(path);
        let before = self.entries.len();
        self.entries.retain(|e| path_key(&e.path) != key);
        self.entries.len() != before
    }

    pub fn path_for(&self, id: &str) -> Option<PathBuf> {
        self.entries
            .iter()
            .find(|e| recent_id(&e.path) == id)
            .map(|e| e.path.clone())
    }

    /// Entries whose document still exists and has a supported kind, newest first.
    pub fn views(&self) -> Vec<RecentView> {
        self.entries
            .iter()
            .filter(|e| crate::pages_bundle_dir::is_openable_target(&e.path))
            .filter_map(|e| {
                let kind = WindowKind::for_path(&e.path)?;
                Some(RecentView {
                    id: recent_id(&e.path),
                    name: display_name(&e.path),
                    kind: kind.param(),
                    modified_at: modified_epoch_ms(&e.path),
                    opened_at: e.opened_at,
                })
            })
            .collect()
    }

    pub fn load(dir: &Path) -> Self {
        let Ok(text) = fs::read_to_string(dir.join(FILE_NAME)) else {
            return Self::default();
        };
        let Ok(stored) = serde_json::from_str::<Vec<StoredRecent>>(&text) else {
            return Self::default();
        };
        let mut list = Self::default();
        for item in stored {
            match item {
                StoredRecent::Legacy(raw) => list.push_loaded(PathBuf::from(raw), None),
                StoredRecent::Entry { path, opened_at } => {
                    list.push_loaded(PathBuf::from(path), opened_at);
                }
            }
        }
        list
    }

    /// Applies `change` and stores the list (when there is a data directory); a failed store puts
    /// the list back, so memory and disk never disagree.
    pub fn update(
        &mut self,
        dir: Option<&Path>,
        change: impl FnOnce(&mut Self),
    ) -> std::io::Result<()> {
        let before = self.clone();
        change(self);
        let saved = dir.map_or(Ok(()), |dir| self.save(dir));
        if saved.is_err() {
            *self = before;
        }
        saved
    }

    /// Writes the list with the same temp-file, fsync and rename as a document save, so a crash
    /// leaves the old list or the new one, never a torn file.
    pub fn save(&self, dir: &Path) -> std::io::Result<()> {
        fs::create_dir_all(dir)?;
        let stored: Vec<StoredRecent> = self
            .entries
            .iter()
            .map(|e| StoredRecent::Entry {
                path: e.path.to_string_lossy().into_owned(),
                opened_at: e.opened_at,
            })
            .collect();
        let json = serde_json::to_string(&stored).map_err(std::io::Error::other)?;
        write_document_bytes(&dir.join(FILE_NAME), json.as_bytes())
            .map(|_| ())
            .map_err(std::io::Error::other)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn scratch(tag: &str) -> PathBuf {
        let dir =
            std::env::temp_dir().join(format!("consorsoffice-recent-{tag}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn ids_are_stable_opaque_and_path_free() {
        let a = recent_id(Path::new("C:/문서/a.docx"));
        assert_eq!(a, recent_id(Path::new("C:/문서/a.docx")));
        assert_ne!(a, recent_id(Path::new("C:/문서/b.docx")));
        assert_eq!(a.len(), 16);
        assert!(a.chars().all(|c| c.is_ascii_hexdigit()));
    }

    #[test]
    fn list_is_newest_first_deduplicated_and_capped() {
        let mut list = RecentList::default();
        for n in 0..15 {
            list.add(PathBuf::from(format!("C:/d/{n}.docx")));
        }
        assert_eq!(list.entries.len(), MAX_RECENT);
        assert_eq!(list.entries[0].path, PathBuf::from("C:/d/14.docx"));
        list.add(PathBuf::from("C:/d/10.docx"));
        assert_eq!(list.entries[0].path, PathBuf::from("C:/d/10.docx"));
        assert_eq!(list.entries.len(), MAX_RECENT);
        assert_eq!(
            list.entries
                .iter()
                .filter(|e| e.path.ends_with("10.docx"))
                .count(),
            1
        );
    }

    #[test]
    fn views_expose_id_name_and_kind_only_for_existing_supported_files() {
        let dir = scratch("views");
        let doc = dir.join("개요.hwpx");
        let sheet = dir.join("예산.xlsx");
        fs::write(&doc, b"x").unwrap();
        fs::write(&sheet, b"x").unwrap();
        let mut list = RecentList::default();
        list.add(doc.clone());
        list.add(dir.join("사라진.docx"));
        list.add(dir.join("메모.exe"));
        list.add(sheet.clone());
        let views = list.views();
        let json = serde_json::to_string(&views).unwrap();
        assert_eq!(
            views.iter().map(|v| v.name.as_str()).collect::<Vec<_>>(),
            ["예산.xlsx", "개요.hwpx"]
        );
        assert_eq!(views[0].kind, "SHEET");
        assert_eq!(views[1].kind, "HWP");
        assert!(views[0].modified_at.is_some());
        assert!(views[0].opened_at.is_some());
        assert!(views[0].opened_at > views[1].opened_at);
        assert!(json.contains("\"modifiedAt\":"));
        assert!(json.contains("\"openedAt\":"));
        let prev_opened = views[0].opened_at.unwrap();
        list.add(sheet.clone());
        assert!(
            list.views()[0].opened_at.unwrap() > prev_opened,
            "re-adding the top entry advances opened_at strictly"
        );
        let pages_file = dir.join("제안.pages");
        let tpl_file = dir.join("양식.template");
        let pages_bundle = dir.join("번들.PAGES");
        fs::write(&pages_file, b"pages").unwrap();
        fs::write(&tpl_file, b"tpl").unwrap();
        fs::create_dir_all(pages_bundle.join("Index")).unwrap();
        fs::write(pages_bundle.join("Index").join("Document.iwa"), b"iwa").unwrap();
        list.add(pages_file);
        list.add(tpl_file);
        list.add(pages_bundle);
        let with_pages = list.views();
        assert_eq!(with_pages[0].kind, "PAGES");
        assert_eq!(with_pages[1].kind, "PAGES");
        assert_eq!(with_pages[2].kind, "PAGES");
        assert!(
            !json.contains("consorsoffice-recent"),
            "directories never leave Rust: {json}"
        );
        assert_eq!(list.path_for(&views[1].id), Some(doc));
        assert_eq!(list.path_for("0000000000000000"), None);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn saving_replaces_the_file_atomically_and_leaves_no_temp_file() {
        let dir = scratch("atomic");
        let mut list = RecentList::default();
        list.add(PathBuf::from("C:/d/one.docx"));
        list.save(&dir).unwrap();
        list.add(PathBuf::from("C:/d/two.docx"));
        list.save(&dir).unwrap();
        assert_eq!(RecentList::load(&dir).entries.len(), 2);
        let names: Vec<_> = fs::read_dir(&dir)
            .unwrap()
            .map(|e| e.unwrap().file_name())
            .collect();
        assert_eq!(names, vec![std::ffi::OsString::from(FILE_NAME)]);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_failed_save_puts_the_list_back() {
        let blocker = scratch("blocker").join("file");
        fs::write(&blocker, b"a file, not a directory").unwrap();
        let bad_dir = blocker.join("data");
        let mut list = RecentList::default();
        list.add(PathBuf::from("C:/d/one.docx"));
        assert!(list.update(Some(&bad_dir), RecentList::clear).is_err());
        assert_eq!(list.entries.len(), 1, "clear was undone");
        assert!(list
            .update(Some(&bad_dir), |l| l.add(PathBuf::from("C:/d/two.docx")))
            .is_err());
        assert_eq!(list.entries.len(), 1, "add was undone");
        assert!(list.update(None, RecentList::clear).is_ok());
        assert!(list.entries.is_empty());
        let _ = fs::remove_dir_all(blocker.parent().unwrap());
    }

    #[test]
    fn removing_a_failed_open_drops_only_its_own_entry() {
        let mut list = RecentList::default();
        list.add(PathBuf::from("C:/d/one.docx"));
        list.add(PathBuf::from("C:/d/two.pdf"));
        assert!(list.remove(Path::new("C:/d/one.docx")));
        assert!(!list.remove(Path::new("C:/d/one.docx")));
        assert_eq!(
            list.entries
                .iter()
                .map(|e| e.path.as_path())
                .collect::<Vec<_>>(),
            vec![Path::new("C:/d/two.pdf")]
        );
    }

    #[test]
    fn clearing_empties_the_list_and_the_stored_file() {
        let dir = scratch("clear");
        let mut list = RecentList::default();
        list.add(PathBuf::from("C:/d/one.docx"));
        list.save(&dir).unwrap();
        list.clear();
        assert!(list.entries.is_empty());
        assert!(list.views().is_empty());
        list.save(&dir).unwrap();
        assert!(RecentList::load(&dir).entries.is_empty());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn list_round_trips_through_the_data_directory() {
        let dir = scratch("roundtrip");
        let mut list = RecentList::default();
        list.add(PathBuf::from("C:/d/one.docx"));
        list.add(PathBuf::from("C:/d/two.pdf"));
        list.save(&dir).unwrap();
        let loaded = RecentList::load(&dir);
        assert_eq!(loaded.entries, list.entries);
        assert!(loaded.entries[0].opened_at > loaded.entries[1].opened_at);
        fs::write(
            dir.join(FILE_NAME),
            r#"["C:/d/two.pdf","C:/d/one.docx","C:/d/two.pdf"]"#,
        )
        .unwrap();
        let legacy = RecentList::load(&dir);
        assert_eq!(
            legacy
                .entries
                .iter()
                .map(|e| (e.path.as_path(), e.opened_at))
                .collect::<Vec<_>>(),
            vec![
                (Path::new("C:/d/two.pdf"), None),
                (Path::new("C:/d/one.docx"), None),
            ],
            "legacy path-array files load in order without fabricating opened_at"
        );
        fs::write(dir.join(FILE_NAME), "not json").unwrap();
        assert!(
            RecentList::load(&dir).entries.is_empty(),
            "a damaged file starts an empty list"
        );
        let _ = fs::remove_dir_all(&dir);
    }
}
