//! Window model of the desktop shell (PD-088, PD-1164): one window per document, beside the home
//! hub window, which stays open while documents open and close in their own windows. This module
//! holds the pure state and rules (kinds, launch URLs, titles, the path registry, the pending-open
//! queue and the close decision); `window_commands.rs` wires them to Tauri. File system paths live
//! only here and in `recent.rs`: nothing in this module is ever serialized to the WebView with a
//! path in it.

use std::collections::HashMap;
use std::path::Path;
use std::time::{Duration, Instant};

/// What a window hosts. `Start` is a regular-size window showing the home hub (PD-098), which stays
/// open beside the document windows (PD-1164); the others are document windows.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WindowKind {
    Start,
    Doc,
    Pages,
    Hwp,
    Sheet,
    Slide,
    Base,
    Board,
    Pdf,
    Conv,
}

/// Largest file a Hangul editor window opens: `MAX_HWP_BYTES` of the page (it hands the bytes to
/// the editor frame, not through the IPC body).
const MAX_HWP_OPEN_BYTES: u64 = 64 * 1_048_576;
/// Largest file any other window opens: `MAX_FILE_BYTES` of the page and `MAX_SOURCE_BYTES` of the
/// engine, which decodes it through the IPC body. `scripts/test-file-size-limits.mjs` keeps the
/// numbers equal.
const MAX_ENGINE_OPEN_BYTES: u64 = 64 * 1_048_576;

impl WindowKind {
    /// Largest file a window of this kind opens. The shell reads the file whole and hands it to the
    /// page as Base64, so a limit above the page's own would only read, encode and copy a file
    /// that the page then refuses.
    pub fn max_open_bytes(self) -> u64 {
        match self {
            Self::Hwp => MAX_HWP_OPEN_BYTES,
            _ => MAX_ENGINE_OPEN_BYTES,
        }
    }

    pub fn parse(raw: &str) -> Option<Self> {
        let trimmed = raw.trim().as_bytes();
        if trimmed.len() > 8 {
            return None;
        }
        let mut buf = [0u8; 8];
        for (dst, &b) in buf.iter_mut().zip(trimmed) {
            *dst = b.to_ascii_lowercase();
        }
        match &buf[..trimmed.len()] {
            b"start" => Some(Self::Start),
            b"doc" => Some(Self::Doc),
            b"pages" => Some(Self::Pages),
            b"hwp" => Some(Self::Hwp),
            b"sheet" => Some(Self::Sheet),
            b"slide" => Some(Self::Slide),
            b"base" => Some(Self::Base),
            b"board" => Some(Self::Board),
            b"pdf" => Some(Self::Pdf),
            b"conv" => Some(Self::Conv),
            _ => None,
        }
    }

    /// The `module` launch parameter the WebUI reads.
    pub fn param(self) -> &'static str {
        match self {
            Self::Start => "START",
            Self::Doc => "DOC",
            Self::Pages => "PAGES",
            Self::Hwp => "HWP",
            Self::Sheet => "SHEET",
            Self::Slide => "SLIDE",
            Self::Base => "BASE",
            Self::Board => "BOARD",
            Self::Pdf => "PDF",
            Self::Conv => "CONV",
        }
    }

    /// Document kind a file opens in, by extension (the same families the WebUI file open accepts).
    pub fn for_extension(ext: &str) -> Option<Self> {
        let raw = ext.as_bytes();
        if raw.len() > 8 {
            return None;
        }
        let mut buf = [0u8; 8];
        for (dst, &b) in buf.iter_mut().zip(raw) {
            *dst = b.to_ascii_lowercase();
        }
        match &buf[..raw.len()] {
            b"docx" | b"dotx" | b"doc" | b"odt" | b"rtf" | b"md" | b"markdown" | b"txt" => {
                Some(Self::Doc)
            }
            b"pages" | b"template" => Some(Self::Pages),
            b"hwp" | b"hwpx" | b"hwt" | b"hwtx" => Some(Self::Hwp),
            b"xlsx" | b"xls" | b"ods" | b"csv" | b"tsv" => Some(Self::Sheet),
            b"pptx" | b"ppt" | b"ppsx" | b"odp" => Some(Self::Slide),
            b"eobase" => Some(Self::Base),
            b"eoboard" => Some(Self::Board),
            b"pdf" => Some(Self::Pdf),
            _ => None,
        }
    }

    pub fn for_path(path: &Path) -> Option<Self> {
        Self::for_extension(path.extension()?.to_str()?)
    }

    /// Inner size in logical pixels: every window, the start window included, is a workspace.
    pub fn inner_size(self) -> (f64, f64) {
        (1280.0, 860.0)
    }

    pub fn min_inner_size(self) -> (f64, f64) {
        (960.0, 720.0)
    }
}

/// Label of the first window (the start window, or the document window in `--smoke`).
pub const PRIMARY_LABEL: &str = "main";
/// Dynamic windows are labelled `doc-<counter>-<hex millis>`; the capability file grants `doc-*`.
pub const LABEL_PREFIX: &str = "doc-";

pub fn new_label(counter: u64, millis: u128) -> String {
    format!("{LABEL_PREFIX}{counter}-{millis:x}")
}

pub fn is_window_label(label: &str) -> bool {
    label == PRIMARY_LABEL
        || (label.starts_with(LABEL_PREFIX)
            && label.len() <= 64
            && label
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_'))
}

/// Validates an opaque shared-buffer group identifier (`PD-1130`, Fail-Closed).
pub fn is_shared_group_id(raw: &str) -> bool {
    !raw.is_empty()
        && raw.len() <= 64
        && raw
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

/// Launch URL inside the embedded app origin. `win` doubles as the key of the page's own
/// recovery records, so it is the window label and nothing derived from a path.
pub fn window_url(kind: WindowKind, label: &str) -> String {
    match kind {
        WindowKind::Pages => format!("index.html?module=DOC&flavor=pages&win={label}"),
        _ => format!("index.html?module={}&win={label}", kind.param()),
    }
}

/// Launch URL carrying optional recovery handoff id and shared-buffer group id (`PD-1130`).
pub fn window_url_with_options(
    kind: WindowKind,
    label: &str,
    recover_id: Option<&str>,
    shared_group: Option<&str>,
) -> String {
    let mut url = window_url(kind, label);
    if let Some(id) = recover_id.filter(|s| !s.is_empty()) {
        url.push_str("&recover=");
        url.push_str(id);
    }
    if let Some(group) = shared_group.filter(|s| !s.is_empty()) {
        url.push_str("&shared=");
        url.push_str(group);
    }
    url
}

/// "파일 이름 — ConsorsOffice", with a leading mark while the document has unsaved changes.
pub fn window_title(name: &str, dirty: bool) -> String {
    window_title_with_index(name, dirty, None)
}

/// Formats a document window title, appending `:N` when multiple windows share the same buffer (`PD-1130`).
pub fn window_title_with_index(name: &str, dirty: bool, view_index: Option<usize>) -> String {
    let shown = shown_name(name);
    let mark = if dirty { "● " } else { "" };
    match view_index {
        Some(n) if n > 0 => format!("{mark}{shown}:{n} — ConsorsOffice"),
        _ => format!("{mark}{shown} — ConsorsOffice"),
    }
}

/// The name a window shows for its document: the reported name, or "제목 없음" while it has none.
fn shown_name(name: &str) -> &str {
    let shown = name.trim();
    if shown.is_empty() {
        "제목 없음"
    } else {
        shown
    }
}

/// File name for display (never a directory), trimmed to a sane length.
pub fn display_name(path: &Path) -> String {
    let name = path
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_default();
    name.chars().take(200).collect()
}

/// Normalizes a Windows path string for case-insensitive identity comparison: strips extended-length
/// verbatim prefixes (`\\?\UNC\` and `\\?\X:\`), normalizes `/` separators to `\`, and lowercases.
pub fn normalize_windows_path_key(raw: &str) -> String {
    let unified = raw.replace('/', "\\");
    let stripped = if unified
        .get(..8)
        .is_some_and(|p| p.eq_ignore_ascii_case(r"\\?\UNC\"))
    {
        format!(r"\\{}", &unified[8..])
    } else if let Some(rest) = unified.strip_prefix(r"\\?\") {
        if rest.as_bytes().get(1) == Some(&b':') {
            rest.to_owned()
        } else {
            unified
        }
    } else {
        unified
    };
    stripped.to_lowercase()
}

/// Strips Windows `\\?\` verbatim prefix for display and recent-document persistence when the
/// resulting path is valid UTF-8 and stays safely under `MAX_PATH` (`< 248` UTF-16 code units).
/// Keeps `\\?\` on long or non-UTF-8 paths.
#[cfg(windows)]
pub fn strip_windows_verbatim(path: std::path::PathBuf) -> std::path::PathBuf {
    let Some(raw) = path.to_str() else {
        return path;
    };
    let candidate = if raw
        .get(..8)
        .is_some_and(|p| p.eq_ignore_ascii_case(r"\\?\UNC\"))
    {
        Some(format!(r"\\{}", &raw[8..]))
    } else if let Some(rest) = raw.strip_prefix(r"\\?\") {
        (rest.as_bytes().get(1) == Some(&b':')).then(|| rest.to_owned())
    } else {
        None
    };
    match candidate {
        Some(clean) if clean.encode_utf16().count() < 248 => std::path::PathBuf::from(clean),
        _ => path,
    }
}

#[cfg(not(windows))]
pub fn strip_windows_verbatim(path: std::path::PathBuf) -> std::path::PathBuf {
    path
}

/// Comparison key of a canonical path. Windows file names are case-insensitive and canonicalize
/// with `\\?\` verbatim prefixes.
pub fn path_key(path: &Path) -> String {
    let raw = path.to_string_lossy();
    if cfg!(windows) {
        normalize_windows_path_key(&raw)
    } else {
        raw.into_owned()
    }
}

#[derive(Debug)]
struct WindowEntry {
    kind: WindowKind,
    name: String,
    dirty: bool,
    path_key: Option<String>,
    close_prompt: Option<ClosePrompt>,
    shared_group: Option<String>,
    view_index: usize,
}

/// How long a page may take to confirm (`ack_close_prompt`) that it is showing the save prompt. A
/// page that stays silent this long is treated as hung, and only then may another close request
/// close the window without the prompt. Twice the five seconds after which the desktop systems
/// themselves call a window unresponsive, because closing unasked loses unsaved work (PD-113).
pub const CLOSE_ACK_TIMEOUT: Duration = Duration::from_secs(10);

/// The save prompt the shell asked a window to show.
#[derive(Debug)]
struct ClosePrompt {
    asked_at: Instant,
    /// The page answered that it is showing the prompt.
    acked: bool,
}

/// Where the save prompt of a window stands: none was asked (or it ended, or the page was reloaded
/// and lost it), the shell asked and the page has not confirmed, or the page confirmed it shows it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PromptState {
    None,
    Asked,
    Confirmed,
}

/// What to do when the user asks to close a window.
#[derive(Debug, PartialEq, Eq)]
pub enum CloseAction {
    /// Nothing unsaved, or the page never confirmed the prompt within [`CLOSE_ACK_TIMEOUT`]: close.
    CloseNow,
    /// Ask the page to run its 저장 / 저장 안 함 / 취소 flow.
    AskPage,
    /// The page is showing the prompt: keep the window open and bring it to the front.
    KeepPrompt,
}

/// Open windows, their reported state and the canonical path each document came from.
#[derive(Debug, Default)]
pub struct WindowRegistry {
    windows: HashMap<String, WindowEntry>,
    by_path: HashMap<String, String>,
}

impl WindowRegistry {
    pub fn register(&mut self, label: &str, kind: WindowKind) {
        self.windows.insert(
            label.to_string(),
            WindowEntry {
                kind,
                name: String::new(),
                dirty: false,
                path_key: None,
                close_prompt: None,
                shared_group: None,
                view_index: 0,
            },
        );
    }

    fn group_member_count(&self, group: &str) -> usize {
        self.windows
            .values()
            .filter(|w| w.shared_group.as_deref() == Some(group))
            .count()
    }

    fn display_index_for(&self, entry: &WindowEntry) -> Option<usize> {
        let group = entry.shared_group.as_deref()?;
        if entry.view_index > 0 && self.group_member_count(group) > 1 {
            Some(entry.view_index)
        } else {
            None
        }
    }

    fn formatted_title_for(&self, entry: &WindowEntry) -> String {
        window_title_with_index(&entry.name, entry.dirty, self.display_index_for(entry))
    }

    fn next_view_index_for_group(&self, group: &str) -> usize {
        let mut used: Vec<usize> = self
            .windows
            .values()
            .filter(|w| w.shared_group.as_deref() == Some(group) && w.view_index > 0)
            .map(|w| w.view_index)
            .collect();
        used.sort_unstable();
        let mut candidate = 1usize;
        for idx in used {
            if idx == candidate {
                candidate += 1;
            } else if idx > candidate {
                break;
            }
        }
        candidate
    }

    fn titles_in_group(&self, group: &str) -> Vec<(String, String)> {
        let mut out: Vec<(String, String)> = self
            .windows
            .iter()
            .filter(|(_, w)| w.shared_group.as_deref() == Some(group))
            .map(|(label, w)| (label.clone(), self.formatted_title_for(w)))
            .collect();
        out.sort_by(|a, b| a.0.cmp(&b.0));
        out
    }

    /// Binds `source_label` and `new_label` to `group_id` so they share document state, file
    /// tracking, `:1`/`:2` title numbering, and last-window close confirmation (`PD-1130`, `PD-1135`, `PD-1137`, `PD-1139`, `PD-1140`).
    /// Only matching editable document kinds (`DOC`, `PAGES`, `SHEET`, `SLIDE`, `HWP`, `BASE`, `BOARD`, `PDF`) may share a live buffer.
    pub fn join_shared_group(
        &mut self,
        source_label: &str,
        new_label: &str,
        group_id: &str,
    ) -> Vec<(String, String)> {
        if !is_shared_group_id(group_id)
            || !self.windows.contains_key(source_label)
            || !self.windows.contains_key(new_label)
        {
            return Vec::new();
        }
        let src_kind = self.windows[source_label].kind;
        let new_kind = self.windows[new_label].kind;
        if src_kind != new_kind
            || !matches!(
                src_kind,
                WindowKind::Doc
                    | WindowKind::Pages
                    | WindowKind::Sheet
                    | WindowKind::Slide
                    | WindowKind::Hwp
                    | WindowKind::Base
                    | WindowKind::Board
                    | WindowKind::Pdf
            )
        {
            return Vec::new();
        }
        let (src_name, src_dirty, src_path_key, src_needs_index) = {
            let src = &self.windows[source_label];
            (
                src.name.clone(),
                src.dirty,
                src.path_key.clone(),
                src.shared_group.as_deref() != Some(group_id) || src.view_index == 0,
            )
        };
        if src_needs_index {
            let idx = self.next_view_index_for_group(group_id);
            if let Some(src) = self.windows.get_mut(source_label) {
                src.shared_group = Some(group_id.to_string());
                src.view_index = idx;
            }
        }
        let new_idx = self.next_view_index_for_group(group_id);
        if let Some(new_entry) = self.windows.get_mut(new_label) {
            new_entry.shared_group = Some(group_id.to_string());
            new_entry.view_index = new_idx;
            new_entry.name = src_name;
            new_entry.dirty = src_dirty;
            new_entry.path_key = src_path_key;
        }
        self.titles_in_group(group_id)
    }

    /// Labels of all open windows in the same shared-buffer group as `label` (including `label`).
    pub fn shared_group_members(&self, label: &str) -> Vec<String> {
        let Some(entry) = self.windows.get(label) else {
            return Vec::new();
        };
        let Some(group) = entry.shared_group.as_deref() else {
            return vec![label.to_string()];
        };
        let mut members: Vec<String> = self
            .windows
            .iter()
            .filter(|(_, w)| w.shared_group.as_deref() == Some(group))
            .map(|(l, _)| l.clone())
            .collect();
        members.sort();
        members
    }

    /// Number of other open windows sharing the same live document buffer as `label`.
    pub fn shared_peer_count(&self, label: &str) -> usize {
        self.windows
            .get(label)
            .and_then(|w| w.shared_group.as_deref())
            .map_or(0, |group| self.group_member_count(group).saturating_sub(1))
    }

    /// The window already showing the document at `key`, if any.
    pub fn find_by_path(&self, key: &str) -> Option<&str> {
        self.by_path.get(key).map(String::as_str)
    }

    /// Records that `label` (and any shared-buffer peer) shows the document at `key`. Fails with
    /// the label that already owns `key` when that owner belongs to another document.
    pub fn claim_path(&mut self, label: &str, key: String) -> Result<(), String> {
        let label_group = self.windows.get(label).and_then(|w| w.shared_group.clone());
        if let Some(owner) = self.by_path.get(&key) {
            if owner != label {
                let same_group = label_group.as_deref().is_some_and(|g| {
                    self.windows
                        .get(owner)
                        .and_then(|w| w.shared_group.as_deref())
                        == Some(g)
                });
                if !same_group {
                    return Err(owner.clone());
                }
            }
        }
        if !self.windows.contains_key(label) {
            return Err(String::new());
        }
        let members = self.shared_group_members(label);
        for member in &members {
            if let Some(old) = self
                .windows
                .get_mut(member)
                .and_then(|entry| entry.path_key.replace(key.clone()))
            {
                if old != key {
                    self.by_path.remove(&old);
                }
            }
        }
        self.by_path.insert(key, label.to_string());
        Ok(())
    }

    /// `label` no longer shows the document it claimed (its page could not open it): the path is
    /// free again. True when the window held one.
    pub fn release_path(&mut self, label: &str) -> bool {
        let Some(key) = self
            .windows
            .get_mut(label)
            .and_then(|entry| entry.path_key.take())
        else {
            return false;
        };
        if self.by_path.get(&key).map(String::as_str) == Some(label) {
            self.by_path.remove(&key);
        }
        true
    }

    /// The page reports its document name and unsaved state. A saved document has nothing left to
    /// ask about, so a pending close prompt ends; a report that is still unsaved leaves the prompt
    /// alone (it may be on screen).
    #[cfg(test)]
    pub fn set_state(&mut self, label: &str, name: &str, dirty: bool) -> Option<String> {
        let entry = self.windows.get_mut(label)?;
        entry.name = name.chars().take(200).collect();
        entry.dirty = dirty;
        if !dirty {
            entry.close_prompt = None;
        }
        let view_idx = self
            .windows
            .get(label)
            .and_then(|e| self.display_index_for(e));
        let entry = self.windows.get(label)?;
        Some(window_title_with_index(&entry.name, dirty, view_idx))
    }

    /// Reports document name and dirty state for `label` and propagates it across any shared-buffer
    /// group peers, returning `(label, formatted_title)` pairs to update native window titles.
    pub fn set_state_for_group(
        &mut self,
        label: &str,
        name: &str,
        dirty: bool,
    ) -> Vec<(String, String)> {
        if !self.windows.contains_key(label) {
            return Vec::new();
        }
        let cleaned: String = name.chars().take(200).collect();
        let members = self.shared_group_members(label);
        for member in &members {
            if let Some(entry) = self.windows.get_mut(member) {
                entry.name.clone_from(&cleaned);
                entry.dirty = dirty;
                if !dirty {
                    entry.close_prompt = None;
                }
            }
        }
        members
            .into_iter()
            .filter_map(|member| {
                self.windows
                    .get(&member)
                    .map(|entry| (member, self.formatted_title_for(entry)))
            })
            .collect()
    }

    /// The document name of `label` as its title shows it (the native save prompt names it).
    pub fn shown_name(&self, label: &str) -> String {
        shown_name(self.windows.get(label).map_or("", |w| w.name.as_str())).to_string()
    }

    /// Some window holds changes that were not saved.
    pub fn has_unsaved(&self) -> bool {
        self.windows.values().any(|w| w.dirty)
    }

    #[cfg(test)]
    pub fn is_dirty(&self, label: &str) -> bool {
        self.windows.get(label).is_some_and(|w| w.dirty)
    }

    pub fn kind(&self, label: &str) -> Option<WindowKind> {
        self.windows.get(label).map(|w| w.kind)
    }

    /// A close request at `now`. A window that shares its live buffer with at least one other open
    /// window closes immediately without prompting (`PD-1130`); the last remaining window keeps the
    /// standard save-prompt guard.
    pub fn begin_close(&mut self, label: &str, now: Instant) -> CloseAction {
        if self.shared_peer_count(label) > 0 {
            if let Some(entry) = self.windows.get_mut(label) {
                entry.close_prompt = None;
            }
            return CloseAction::CloseNow;
        }
        let Some(entry) = self.windows.get_mut(label) else {
            return CloseAction::CloseNow;
        };
        if !entry.dirty {
            entry.close_prompt = None;
            return CloseAction::CloseNow;
        }
        match &entry.close_prompt {
            None => {
                entry.close_prompt = Some(ClosePrompt {
                    asked_at: now,
                    acked: false,
                });
                CloseAction::AskPage
            }
            Some(prompt) if prompt.acked => CloseAction::KeepPrompt,
            Some(prompt) if now.saturating_duration_since(prompt.asked_at) >= CLOSE_ACK_TIMEOUT => {
                CloseAction::CloseNow
            }
            Some(_) => CloseAction::AskPage,
        }
    }

    /// The page confirms it is showing the save prompt. Ignored when no prompt was asked (a late
    /// answer after the prompt already ended).
    pub fn ack_close_prompt(&mut self, label: &str) {
        if let Some(prompt) = self
            .windows
            .get_mut(label)
            .and_then(|w| w.close_prompt.as_mut())
        {
            prompt.acked = true;
        }
    }

    /// Where the save prompt of `label` stands.
    pub fn prompt_state(&self, label: &str) -> PromptState {
        match self
            .windows
            .get(label)
            .and_then(|w| w.close_prompt.as_ref())
        {
            None => PromptState::None,
            Some(prompt) if prompt.acked => PromptState::Confirmed,
            Some(_) => PromptState::Asked,
        }
    }

    /// The user answered the close prompt without closing (cancel, or the save failed): the next
    /// close request asks again instead of keeping a prompt that is no longer there.
    pub fn end_close_prompt(&mut self, label: &str) {
        if let Some(entry) = self.windows.get_mut(label) {
            entry.close_prompt = None;
        }
    }

    pub fn remove(&mut self, label: &str) -> bool {
        self.remove_and_refresh_titles(label).0
    }

    /// Removes `label`, transfers any shared-group path ownership to a surviving peer, and returns
    /// updated `(label, title)` pairs for remaining members in that group (`PD-1130`).
    pub fn remove_and_refresh_titles(&mut self, label: &str) -> (bool, Vec<(String, String)>) {
        let Some(entry) = self.windows.remove(label) else {
            return (false, Vec::new());
        };
        let survivor = entry.shared_group.as_deref().and_then(|group| {
            self.windows
                .iter()
                .filter(|(_, w)| w.shared_group.as_deref() == Some(group))
                .map(|(l, _)| l.clone())
                .min()
        });
        if let Some(key) = entry.path_key {
            if self.by_path.get(&key).map(String::as_str) == Some(label) {
                if let Some(next_owner) = survivor.clone() {
                    self.by_path.insert(key, next_owner);
                } else {
                    self.by_path.remove(&key);
                }
            }
        }
        let refreshed = entry
            .shared_group
            .as_deref()
            .map(|group| self.titles_in_group(group))
            .unwrap_or_default();
        (true, refreshed)
    }

    pub fn len(&self) -> usize {
        self.windows.len()
    }

    pub fn document_window_count(&self) -> usize {
        self.windows
            .values()
            .filter(|w| w.kind != WindowKind::Start)
            .count()
    }

    /// Labels of the document windows (everything but the home hub) in a stable order.
    pub fn document_labels(&self) -> Vec<String> {
        let mut labels: Vec<String> = self
            .windows
            .iter()
            .filter(|(_, w)| w.kind != WindowKind::Start)
            .map(|(label, _)| label.clone())
            .collect();
        labels.sort();
        labels
    }

    /// Open document windows (display title + opaque label + active marker, never a filesystem path).
    pub fn document_windows(&self, active_label: &str) -> Vec<DocumentWindowInfo> {
        let mut rows: Vec<DocumentWindowInfo> = self
            .windows
            .iter()
            .filter(|(_, w)| w.kind != WindowKind::Start)
            .map(|(label, w)| {
                let base = shown_name(&w.name);
                let title = match self.display_index_for(w) {
                    Some(n) => format!("{base}:{n}"),
                    None => base.to_string(),
                };
                DocumentWindowInfo {
                    id: label.clone(),
                    title,
                    active: label == active_label,
                    path: None,
                }
            })
            .collect();
        rows.sort_by(|a, b| a.id.cmp(&b.id));
        rows
    }
}

/// Summary of an open document window sent to the page for `보기 ▸ 창 전환` / `[창 목록]`.
/// `path` is display-only (the full path the user opened or saved by) and is never accepted back
/// from the page or used to open, save or command a file (PD-088 amendment, PD-1152).
#[derive(Debug, Clone, serde::Serialize, PartialEq, Eq)]
pub struct DocumentWindowInfo {
    pub id: String,
    pub title: String,
    pub active: bool,
    pub path: Option<String>,
}

/// Bytes and display name queued for a window that is about to load its document. The path is not
/// part of this type: it is consumed in Rust (registry, recents) and never reaches the page.
#[derive(Debug, PartialEq, Eq)]
pub struct PendingOpen {
    pub name: String,
    pub bytes: Vec<u8>,
    /// The folder the open file lives in, for the `경로 포함` file-name code (PD-1117). The page
    /// learns it only for a document it is already editing; PD-088's "name only" rule applies to
    /// answers that are not about the open document itself.
    pub path: String,
}

/// Queue keyed by window label; a window takes its entry exactly once.
#[derive(Debug, Default)]
pub struct PendingOpenQueue {
    by_label: HashMap<String, PendingOpen>,
}

impl PendingOpenQueue {
    pub fn push(&mut self, label: &str, open: PendingOpen) {
        self.by_label.insert(label.to_string(), open);
    }

    pub fn take(&mut self, label: &str) -> Option<PendingOpen> {
        self.by_label.remove(label)
    }

    pub fn discard(&mut self, label: &str) {
        self.by_label.remove(label);
    }

    #[cfg(test)]
    pub fn len(&self) -> usize {
        self.by_label.len()
    }
}

/// The shape the page receives for a pending open: a display name and the bytes. Nothing else.
#[derive(Debug, serde::Serialize, PartialEq, Eq)]
pub struct PendingOpenView {
    pub name: String,
    pub base64: String,
    pub path: String,
}

impl PendingOpenView {
    pub fn from_pending(open: &PendingOpen) -> Self {
        Self {
            name: open.name.clone(),
            base64: consorsoffice_app::ConsorsOfficeIpcRouter::encode_base64(&open.bytes),
            path: open.path.clone(),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    #[test]
    fn kinds_parse_and_map_extensions() {
        assert_eq!(WindowKind::parse("hwp"), Some(WindowKind::Hwp));
        assert_eq!(WindowKind::parse("base"), Some(WindowKind::Base));
        assert_eq!(WindowKind::parse("BOARD"), Some(WindowKind::Board));
        assert_eq!(WindowKind::parse(" START "), Some(WindowKind::Start));
        // PD-098: the start window is a regular workspace window, not a compact one.
        for kind in [
            WindowKind::Start,
            WindowKind::Doc,
            WindowKind::Hwp,
            WindowKind::Base,
            WindowKind::Board,
            WindowKind::Conv,
        ] {
            assert_eq!(kind.inner_size(), (1280.0, 860.0));
            assert_eq!(kind.min_inner_size(), (960.0, 720.0));
        }
        assert_eq!(WindowKind::parse("evil"), None);
        assert_eq!(WindowKind::for_extension("DOCX"), Some(WindowKind::Doc));
        assert_eq!(WindowKind::for_extension("dotx"), Some(WindowKind::Doc));
        assert_eq!(WindowKind::for_extension("pages"), Some(WindowKind::Pages));
        assert_eq!(
            WindowKind::for_extension("template"),
            Some(WindowKind::Pages)
        );
        assert_eq!(WindowKind::parse("pages"), Some(WindowKind::Pages));
        assert_eq!(WindowKind::Pages.param(), "PAGES");
        assert_eq!(WindowKind::for_extension("hwpx"), Some(WindowKind::Hwp));
        assert_eq!(WindowKind::for_extension("csv"), Some(WindowKind::Sheet));
        assert_eq!(WindowKind::for_extension("ppsx"), Some(WindowKind::Slide));
        assert_eq!(WindowKind::for_extension("pdf"), Some(WindowKind::Pdf));
        assert_eq!(WindowKind::for_extension("eobase"), Some(WindowKind::Base));
        assert_eq!(
            WindowKind::for_extension("EOBOARD"),
            Some(WindowKind::Board)
        );
        assert_eq!(WindowKind::for_extension("exe"), None);
        assert_eq!(
            WindowKind::for_path(&PathBuf::from("C:/문서/보고서.HWP")),
            Some(WindowKind::Hwp)
        );
        assert_eq!(WindowKind::for_path(&PathBuf::from("no-extension")), None);
    }

    #[test]
    fn launch_urls_carry_only_kind_and_label() {
        let label = new_label(3, 0xabc);
        assert_eq!(label, "doc-3-abc");
        assert!(is_window_label(&label));
        assert!(is_window_label("main"));
        assert!(!is_window_label("doc-../x"));
        assert!(!is_window_label("other"));
        assert_eq!(
            window_url(WindowKind::Sheet, &label),
            "index.html?module=SHEET&win=doc-3-abc"
        );
        assert_eq!(
            window_url(WindowKind::Pages, &label),
            "index.html?module=DOC&flavor=pages&win=doc-3-abc"
        );
    }

    #[test]
    fn a_released_path_can_be_claimed_again() {
        let mut reg = WindowRegistry::default();
        reg.register("doc-1-a", WindowKind::Doc);
        reg.register("doc-2-b", WindowKind::Doc);
        reg.claim_path("doc-1-a", "/x/a.docx".to_string()).unwrap();
        assert!(reg.release_path("doc-1-a"));
        assert_eq!(reg.find_by_path("/x/a.docx"), None);
        assert!(reg.claim_path("doc-2-b", "/x/a.docx".to_string()).is_ok());
        assert!(!reg.release_path("doc-1-a"), "nothing left to release");
        assert!(!reg.release_path("missing"));
        assert_eq!(
            reg.find_by_path("/x/a.docx"),
            Some("doc-2-b"),
            "the other window keeps its claim"
        );
    }

    #[test]
    fn titles_show_the_file_name_and_the_unsaved_mark() {
        assert_eq!(
            window_title("보고서.docx", false),
            "보고서.docx — ConsorsOffice"
        );
        assert_eq!(
            window_title("보고서.docx", true),
            "● 보고서.docx — ConsorsOffice"
        );
        assert_eq!(window_title("  ", false), "제목 없음 — ConsorsOffice");
    }

    #[test]
    fn the_shown_name_of_a_window_falls_back_to_untitled() {
        let mut reg = WindowRegistry::default();
        reg.register("doc-1-a", WindowKind::Doc);
        assert_eq!(
            reg.shown_name("doc-1-a"),
            "제목 없음",
            "nothing reported yet"
        );
        reg.set_state("doc-1-a", "  예산.xlsx ", true);
        assert_eq!(reg.shown_name("doc-1-a"), "예산.xlsx");
        reg.set_state("doc-1-a", "   ", true);
        assert_eq!(reg.shown_name("doc-1-a"), "제목 없음");
        assert_eq!(reg.shown_name("missing"), "제목 없음");
    }

    #[test]
    fn display_name_is_a_file_name_never_a_directory() {
        assert_eq!(
            display_name(&PathBuf::from("C:/비밀/폴더/예산.xlsx")),
            "예산.xlsx"
        );
        assert_eq!(display_name(&PathBuf::from("/")), "");
    }

    #[test]
    fn reopening_a_file_focuses_the_window_that_has_it() {
        let mut reg = WindowRegistry::default();
        reg.register("doc-1-a", WindowKind::Doc);
        reg.register("doc-2-b", WindowKind::Doc);
        let key = path_key(&PathBuf::from("C:/문서/보고서.docx"));
        assert_eq!(reg.find_by_path(&key), None);
        reg.claim_path("doc-1-a", key.clone()).unwrap();
        assert_eq!(reg.find_by_path(&key), Some("doc-1-a"));
        assert_eq!(
            reg.claim_path("doc-2-b", key.clone()),
            Err("doc-1-a".to_string())
        );
        assert!(
            reg.claim_path("doc-1-a", key.clone()).is_ok(),
            "same window may claim again"
        );
        assert!(reg.remove("doc-1-a"));
        assert_eq!(reg.find_by_path(&key), None, "closing frees the path");
        assert!(reg.claim_path("doc-2-b", key).is_ok());
    }

    #[cfg(windows)]
    #[test]
    fn path_keys_ignore_case_on_windows() {
        assert_eq!(
            path_key(&PathBuf::from("C:/Docs/A.DOCX")),
            path_key(&PathBuf::from("c:/docs/a.docx"))
        );
        assert_eq!(
            path_key(&PathBuf::from(r"\\?\C:\Docs\A.DOCX")),
            path_key(&PathBuf::from(r"C:\docs\a.docx"))
        );
    }

    #[test]
    fn windows_path_key_unifies_verbatim_separators_and_unc() {
        assert_eq!(
            normalize_windows_path_key("C:/Docs/보고서.DOCX"),
            normalize_windows_path_key(r"\\?\c:\docs\보고서.docx")
        );
        assert_eq!(
            normalize_windows_path_key(r"\\?\UNC\Server\Share\Doc.HWPX"),
            normalize_windows_path_key(r"\\server\share\doc.hwpx")
        );
    }

    #[test]
    fn saving_under_a_new_name_moves_the_path_claim() {
        let mut reg = WindowRegistry::default();
        reg.register("doc-1-a", WindowKind::Doc);
        reg.claim_path("doc-1-a", "old".into()).unwrap();
        reg.claim_path("doc-1-a", "new".into()).unwrap();
        assert_eq!(reg.find_by_path("old"), None);
        assert_eq!(reg.find_by_path("new"), Some("doc-1-a"));
    }

    fn dirty_window() -> (WindowRegistry, Instant) {
        let mut reg = WindowRegistry::default();
        reg.register("doc-1-a", WindowKind::Doc);
        reg.set_state("doc-1-a", "계획.hwpx", true);
        (reg, Instant::now())
    }

    #[test]
    fn state_reports_set_the_title_and_drive_the_close_decision() {
        let mut reg = WindowRegistry::default();
        let now = Instant::now();
        reg.register("doc-1-a", WindowKind::Doc);
        assert_eq!(
            reg.begin_close("doc-1-a", now),
            CloseAction::CloseNow,
            "clean windows close"
        );
        assert_eq!(
            reg.set_state("doc-1-a", "계획.hwpx", true).as_deref(),
            Some("● 계획.hwpx — ConsorsOffice")
        );
        assert!(reg.is_dirty("doc-1-a"));
        assert_eq!(reg.begin_close("doc-1-a", now), CloseAction::AskPage);
        reg.set_state("doc-1-a", "계획.hwpx", false);
        assert_eq!(
            reg.begin_close("doc-1-a", now),
            CloseAction::CloseNow,
            "saved while asked"
        );
        reg.set_state("doc-1-a", "계획.hwpx", true);
        assert_eq!(
            reg.begin_close("doc-1-a", now),
            CloseAction::AskPage,
            "a prompt that ended with the save does not linger"
        );
        assert_eq!(reg.set_state("missing", "x", false), None);
        assert_eq!(reg.begin_close("missing", now), CloseAction::CloseNow);
    }

    #[test]
    fn a_second_close_while_the_prompt_is_shown_keeps_the_window() {
        let (mut reg, now) = dirty_window();
        assert_eq!(reg.begin_close("doc-1-a", now), CloseAction::AskPage);
        reg.ack_close_prompt("doc-1-a");
        for later in [Duration::ZERO, CLOSE_ACK_TIMEOUT, CLOSE_ACK_TIMEOUT * 100] {
            assert_eq!(
                reg.begin_close("doc-1-a", now + later),
                CloseAction::KeepPrompt,
                "Cmd+W, the close button and Cmd+Q never close over a shown prompt"
            );
        }
        reg.set_state("doc-1-a", "계획.hwpx", true);
        assert_eq!(
            reg.begin_close("doc-1-a", now),
            CloseAction::KeepPrompt,
            "an unsaved report while the prompt is open leaves it alone"
        );
    }

    #[test]
    fn a_page_that_never_confirms_the_prompt_can_be_closed_after_the_timeout() {
        let (mut reg, now) = dirty_window();
        assert_eq!(reg.begin_close("doc-1-a", now), CloseAction::AskPage);
        let almost = now + CLOSE_ACK_TIMEOUT - Duration::from_millis(1);
        assert_eq!(
            reg.begin_close("doc-1-a", almost),
            CloseAction::AskPage,
            "a slow page is asked again, not closed"
        );
        assert_eq!(
            reg.begin_close("doc-1-a", now + CLOSE_ACK_TIMEOUT),
            CloseAction::CloseNow,
            "the escape hatch for a hung page"
        );
    }

    /// The PDF window opens a file up to the page's limit, and the PDF editor takes the same file
    /// as its source: one number, so no file is opened that cannot be edited and none is refused
    /// by one side that the other would take.
    #[test]
    fn the_pdf_window_and_the_pdf_editor_take_the_same_source_size() {
        assert_eq!(
            crate::pdf_edit_budget::MAX_SOURCE_BYTES as u64,
            WindowKind::Pdf.max_open_bytes()
        );
    }

    #[test]
    fn a_prompt_is_confirmed_from_the_pages_answer_until_it_ends() {
        let (mut reg, now) = dirty_window();
        assert_eq!(reg.prompt_state("doc-1-a"), PromptState::None, "not asked");
        reg.begin_close("doc-1-a", now);
        assert_eq!(reg.prompt_state("doc-1-a"), PromptState::Asked);
        reg.ack_close_prompt("doc-1-a");
        assert_eq!(reg.prompt_state("doc-1-a"), PromptState::Confirmed);
        assert_eq!(reg.prompt_state("missing"), PromptState::None);
        reg.end_close_prompt("doc-1-a");
        assert_eq!(
            reg.prompt_state("doc-1-a"),
            PromptState::None,
            "the answer ended the prompt"
        );
    }

    #[test]
    fn a_late_confirmation_still_protects_the_prompt() {
        let (mut reg, now) = dirty_window();
        reg.begin_close("doc-1-a", now);
        reg.ack_close_prompt("doc-1-a");
        assert_eq!(
            reg.begin_close("doc-1-a", now + CLOSE_ACK_TIMEOUT),
            CloseAction::KeepPrompt
        );
    }

    #[test]
    fn a_prompt_the_page_opened_first_is_protected_once_the_shell_asks_and_the_page_confirms() {
        let (mut reg, now) = dirty_window();
        // The page's own close button opened the prompt: the shell has no request, the ack is lost.
        reg.ack_close_prompt("doc-1-a");
        // The window's close button asks the shell, which asks the page; the page confirms again.
        assert_eq!(reg.begin_close("doc-1-a", now), CloseAction::AskPage);
        reg.ack_close_prompt("doc-1-a");
        for later in [Duration::ZERO, CLOSE_ACK_TIMEOUT, CLOSE_ACK_TIMEOUT * 100] {
            assert_eq!(
                reg.begin_close("doc-1-a", now + later),
                CloseAction::KeepPrompt
            );
        }
    }

    #[test]
    fn a_saved_report_that_wipes_the_prompt_is_followed_by_a_fresh_ask() {
        let (mut reg, now) = dirty_window();
        reg.begin_close("doc-1-a", now);
        reg.ack_close_prompt("doc-1-a");
        reg.set_state("doc-1-a", "계획.hwpx", false);
        reg.set_state("doc-1-a", "계획.hwpx", true);
        assert_eq!(
            reg.begin_close("doc-1-a", now),
            CloseAction::AskPage,
            "the page is asked again and confirms its open prompt again"
        );
    }

    #[test]
    fn a_confirmation_without_a_prompt_changes_nothing() {
        let (mut reg, now) = dirty_window();
        reg.ack_close_prompt("doc-1-a");
        reg.ack_close_prompt("missing");
        assert_eq!(
            reg.begin_close("doc-1-a", now),
            CloseAction::AskPage,
            "an answer nobody asked for does not pre-confirm the next prompt"
        );
    }

    #[test]
    fn ending_the_close_prompt_makes_the_next_close_ask_again() {
        let (mut reg, now) = dirty_window();
        assert_eq!(reg.begin_close("doc-1-a", now), CloseAction::AskPage);
        reg.ack_close_prompt("doc-1-a");
        // The user cancelled: the next close asks again instead of keeping a prompt that is gone,
        // and instead of closing at once.
        reg.end_close_prompt("doc-1-a");
        assert_eq!(reg.begin_close("doc-1-a", now), CloseAction::AskPage);
        reg.end_close_prompt("doc-1-a");
        assert_eq!(
            reg.begin_close("doc-1-a", now + CLOSE_ACK_TIMEOUT),
            CloseAction::AskPage,
            "an unconfirmed old prompt does not carry its age into the new one"
        );
        reg.end_close_prompt("missing");
    }

    #[test]
    fn unsaved_changes_in_any_window_are_reported_until_saved_or_closed() {
        let mut reg = WindowRegistry::default();
        reg.register(PRIMARY_LABEL, WindowKind::Start);
        reg.register("doc-1-a", WindowKind::Doc);
        reg.register("doc-2-b", WindowKind::Hwp);
        assert!(!reg.has_unsaved());
        reg.set_state("doc-1-a", "계획.docx", true);
        assert!(reg.has_unsaved());
        reg.set_state("doc-2-b", "표.hwpx", true);
        reg.set_state("doc-1-a", "계획.docx", false);
        assert!(reg.has_unsaved(), "the other window is still dirty");
        assert!(reg.remove("doc-2-b"));
        assert!(!reg.has_unsaved());
    }

    #[test]
    fn registry_counts_document_windows_separately_from_the_start_window() {
        let mut reg = WindowRegistry::default();
        reg.register(PRIMARY_LABEL, WindowKind::Start);
        assert_eq!((reg.len(), reg.document_window_count()), (1, 0));
        reg.register("doc-1-a", WindowKind::Pdf);
        assert_eq!((reg.len(), reg.document_window_count()), (2, 1));
        assert_eq!(reg.kind("doc-1-a"), Some(WindowKind::Pdf));
        assert_eq!(reg.document_labels(), vec!["doc-1-a".to_string()]);
        reg.register("main-2", WindowKind::Start);
        reg.register("doc-0-b", WindowKind::Doc);
        assert_eq!(
            reg.document_labels(),
            vec!["doc-0-b".to_string(), "doc-1-a".to_string()],
            "start windows are left out and the order is stable"
        );
        reg.set_state("doc-0-b", "보고서.docx", false);
        assert_eq!(
            reg.document_windows("doc-0-b"),
            vec![
                DocumentWindowInfo {
                    id: "doc-0-b".to_string(),
                    title: "보고서.docx".to_string(),
                    active: true,
                    path: None,
                },
                DocumentWindowInfo {
                    id: "doc-1-a".to_string(),
                    title: "제목 없음".to_string(),
                    active: false,
                    path: None,
                },
            ]
        );
    }

    #[test]
    fn the_home_hub_window_stays_open_alongside_document_windows() {
        let mut registry = WindowRegistry::default();
        registry.register(PRIMARY_LABEL, WindowKind::Start);
        registry.register("doc-1", WindowKind::Doc);
        registry.register("doc-2", WindowKind::Sheet);
        assert_eq!(registry.len(), 3, "the hub and both documents are open");
        assert_eq!(registry.document_labels(), vec!["doc-1", "doc-2"]);
        assert_eq!(registry.kind(PRIMARY_LABEL), Some(WindowKind::Start));

        // Closing a document leaves the hub and the other document alone; closing the hub leaves
        // every document window alone.
        assert!(registry.remove("doc-1"));
        assert_eq!(registry.kind(PRIMARY_LABEL), Some(WindowKind::Start));
        assert_eq!(registry.document_labels(), vec!["doc-2"]);
        assert!(registry.remove(PRIMARY_LABEL));
        assert_eq!(registry.kind("doc-2"), Some(WindowKind::Sheet));
        assert_eq!(registry.document_labels(), vec!["doc-2"]);
    }

    #[test]
    fn pending_open_is_keyed_by_window_and_taken_once() {
        let mut queue = PendingOpenQueue::default();
        queue.push(
            "doc-1-a",
            PendingOpen {
                name: "a.docx".into(),
                bytes: vec![1, 2, 3],
                path: "/docs/a.docx".into(),
            },
        );
        queue.push(
            "doc-2-b",
            PendingOpen {
                name: "b.hwp".into(),
                bytes: vec![9],
                path: "/docs/b.hwp".into(),
            },
        );
        assert_eq!(queue.take("doc-3-c"), None, "other windows get nothing");
        let first = queue.take("doc-1-a").unwrap();
        assert_eq!(
            (first.name.as_str(), first.bytes.as_slice()),
            ("a.docx", &[1u8, 2, 3][..])
        );
        assert_eq!(
            queue.take("doc-1-a"),
            None,
            "an entry is taken exactly once"
        );
        queue.discard("doc-2-b");
        assert_eq!(queue.len(), 0);
    }

    #[test]
    fn the_page_receives_the_document_folder_for_path_file_name_codes() {
        let dir = "C:/문서 폴더/하위";
        let path = PathBuf::from(format!("{dir}/계약서.pdf"));
        let open = PendingOpen {
            name: display_name(&path),
            bytes: b"%PDF-1.7".to_vec(),
            path: path.to_string_lossy().into_owned(),
        };
        let view = PendingOpenView::from_pending(&open);
        let json = serde_json::to_string(&view).unwrap();
        assert_eq!(
            json,
            r#"{"name":"계약서.pdf","base64":"JVBERi0xLjc=","path":"C:/문서 폴더/하위/계약서.pdf"}"#
        );
        let value: serde_json::Value = serde_json::from_str(&json).unwrap();
        let mut keys: Vec<_> = value.as_object().unwrap().keys().cloned().collect();
        keys.sort();
        assert_eq!(keys, ["base64", "name", "path"]);
    }

    #[test]
    fn shared_group_id_validation_is_fail_closed() {
        assert!(is_shared_group_id("s1a2b3c4d5e6f"));
        assert!(is_shared_group_id("grp_01-AB"));
        assert!(!is_shared_group_id(""));
        assert!(!is_shared_group_id(&"a".repeat(65)));
        assert!(!is_shared_group_id("../escape"));
        assert!(!is_shared_group_id("group&extra=1"));
        assert!(!is_shared_group_id("group with space"));
        assert_eq!(
            window_url_with_options(WindowKind::Doc, "doc-2-b", Some("rec1"), Some("grp1")),
            "index.html?module=DOC&win=doc-2-b&recover=rec1&shared=grp1"
        );
    }

    #[test]
    fn shared_group_numbers_titles_skips_peer_close_prompt_and_transfers_path() {
        let mut reg = WindowRegistry::default();
        let now = Instant::now();
        reg.register("doc-1-a", WindowKind::Doc);
        reg.register("doc-2-b", WindowKind::Doc);
        reg.claim_path("doc-1-a", "/docs/report.docx".into())
            .unwrap();
        reg.set_state("doc-1-a", "report.docx", true);

        let titles = reg.join_shared_group("doc-1-a", "doc-2-b", "shared-doc-1");
        assert_eq!(
            titles,
            vec![
                (
                    "doc-1-a".to_string(),
                    "● report.docx:1 — ConsorsOffice".to_string()
                ),
                (
                    "doc-2-b".to_string(),
                    "● report.docx:2 — ConsorsOffice".to_string()
                ),
            ]
        );
        assert_eq!(
            reg.document_windows("doc-2-b"),
            vec![
                DocumentWindowInfo {
                    id: "doc-1-a".to_string(),
                    title: "report.docx:1".to_string(),
                    active: false,
                    path: None,
                },
                DocumentWindowInfo {
                    id: "doc-2-b".to_string(),
                    title: "report.docx:2".to_string(),
                    active: true,
                    path: None,
                },
            ]
        );

        // Closing either window while the peer is open closes immediately without save prompt.
        assert_eq!(reg.begin_close("doc-2-b", now), CloseAction::CloseNow);
        assert_eq!(reg.begin_close("doc-1-a", now), CloseAction::CloseNow);

        // Save As from the second window moves path ownership cleanly across the whole group.
        assert!(reg.claim_path("doc-2-b", "/docs/final.docx".into()).is_ok());
        assert_eq!(reg.find_by_path("/docs/report.docx"), None);
        assert_eq!(reg.find_by_path("/docs/final.docx"), Some("doc-2-b"));
        let saved_titles = reg.set_state_for_group("doc-2-b", "final.docx", false);
        assert_eq!(
            saved_titles,
            vec![
                (
                    "doc-1-a".to_string(),
                    "final.docx:1 — ConsorsOffice".to_string()
                ),
                (
                    "doc-2-b".to_string(),
                    "final.docx:2 — ConsorsOffice".to_string()
                ),
            ]
        );

        // Closing doc-2-b transfers path ownership to doc-1-a and drops `:1` when alone.
        reg.set_state_for_group("doc-1-a", "final.docx", true);
        let (removed, remaining) = reg.remove_and_refresh_titles("doc-2-b");
        assert!(removed);
        assert_eq!(reg.find_by_path("/docs/final.docx"), Some("doc-1-a"));
        assert_eq!(
            remaining,
            vec![(
                "doc-1-a".to_string(),
                "● final.docx — ConsorsOffice".to_string()
            )]
        );
        // Now doc-1-a is the last window holding unsaved edits: close MUST prompt.
        assert_eq!(reg.begin_close("doc-1-a", now), CloseAction::AskPage);
    }

    #[test]
    fn shared_group_supports_sheet_and_slide_and_rejects_mismatched_kinds() {
        let mut reg = WindowRegistry::default();
        let now = Instant::now();
        reg.register("sheet-1", WindowKind::Sheet);
        reg.register("sheet-2", WindowKind::Sheet);
        reg.claim_path("sheet-1", "/sheets/budget.xlsx".into())
            .unwrap();
        reg.set_state("sheet-1", "budget.xlsx", true);
        let sheet_titles = reg.join_shared_group("sheet-1", "sheet-2", "shared-sheet-1");
        assert_eq!(
            sheet_titles,
            vec![
                (
                    "sheet-1".to_string(),
                    "● budget.xlsx:1 — ConsorsOffice".to_string()
                ),
                (
                    "sheet-2".to_string(),
                    "● budget.xlsx:2 — ConsorsOffice".to_string()
                ),
            ]
        );
        assert_eq!(reg.begin_close("sheet-2", now), CloseAction::CloseNow);
        assert!(reg
            .claim_path("sheet-2", "/sheets/budget-v2.xlsx".into())
            .is_ok());
        assert_eq!(reg.find_by_path("/sheets/budget-v2.xlsx"), Some("sheet-2"));
        let (_, remaining_sheet) = reg.remove_and_refresh_titles("sheet-2");
        assert_eq!(reg.find_by_path("/sheets/budget-v2.xlsx"), Some("sheet-1"));
        assert_eq!(
            remaining_sheet,
            vec![(
                "sheet-1".to_string(),
                "● budget.xlsx — ConsorsOffice".to_string()
            )]
        );
        assert_eq!(reg.begin_close("sheet-1", now), CloseAction::AskPage);

        reg.register("slide-1", WindowKind::Slide);
        reg.register("slide-2", WindowKind::Slide);
        reg.claim_path("slide-1", "/slides/deck.pptx".into())
            .unwrap();
        reg.set_state("slide-1", "deck.pptx", false);
        let slide_titles = reg.join_shared_group("slide-1", "slide-2", "shared-slide-1");
        assert_eq!(
            slide_titles,
            vec![
                (
                    "slide-1".to_string(),
                    "deck.pptx:1 — ConsorsOffice".to_string()
                ),
                (
                    "slide-2".to_string(),
                    "deck.pptx:2 — ConsorsOffice".to_string()
                ),
            ]
        );
        assert_eq!(
            window_url_with_options(WindowKind::Sheet, "sheet-2", Some("r1"), Some("g1")),
            "index.html?module=SHEET&win=sheet-2&recover=r1&shared=g1"
        );
        assert_eq!(
            window_url_with_options(WindowKind::Slide, "slide-2", Some("r2"), Some("g2")),
            "index.html?module=SLIDE&win=slide-2&recover=r2&shared=g2"
        );

        // Mismatched kinds are rejected Fail-Closed while BASE joins its own shared group.
        reg.register("base-1", WindowKind::Base);
        reg.register("base-2", WindowKind::Base);
        assert!(reg
            .join_shared_group("sheet-1", "slide-1", "cross")
            .is_empty());
        assert!(!reg
            .join_shared_group("base-1", "base-2", "base-grp")
            .is_empty());
    }

    #[test]
    fn shared_group_supports_pdf_and_pages_and_enforces_matching_kind() {
        let mut reg = WindowRegistry::default();
        let now = Instant::now();
        reg.register("pdf-1", WindowKind::Pdf);
        reg.register("pdf-2", WindowKind::Pdf);
        reg.register("pages-1", WindowKind::Pages);
        reg.register("pages-2", WindowKind::Pages);
        reg.register("doc-1", WindowKind::Doc);

        reg.claim_path("pdf-1", "/docs/spec.pdf".into()).unwrap();
        reg.set_state("pdf-1", "spec.pdf", true);
        let pdf_titles = reg.join_shared_group("pdf-1", "pdf-2", "shared-pdf-1");
        assert_eq!(
            pdf_titles,
            vec![
                (
                    "pdf-1".to_string(),
                    "● spec.pdf:1 — ConsorsOffice".to_string()
                ),
                (
                    "pdf-2".to_string(),
                    "● spec.pdf:2 — ConsorsOffice".to_string()
                ),
            ]
        );
        assert_eq!(reg.begin_close("pdf-2", now), CloseAction::CloseNow);
        assert!(reg
            .claim_path("pdf-2", "/docs/spec-edited.pdf".into())
            .is_ok());
        let (_, remaining_pdf) = reg.remove_and_refresh_titles("pdf-2");
        assert_eq!(reg.find_by_path("/docs/spec-edited.pdf"), Some("pdf-1"));
        assert_eq!(
            remaining_pdf,
            vec![(
                "pdf-1".to_string(),
                "● spec.pdf — ConsorsOffice".to_string()
            )]
        );
        assert_eq!(reg.begin_close("pdf-1", now), CloseAction::AskPage);
        assert_eq!(
            window_url_with_options(WindowKind::Pdf, "pdf-2", Some("r-pdf"), Some("g-pdf")),
            "index.html?module=PDF&win=pdf-2&recover=r-pdf&shared=g-pdf"
        );

        reg.claim_path("pages-1", "/docs/proposal.pages".into())
            .unwrap();
        reg.set_state("pages-1", "proposal.pages", true);
        let pages_titles = reg.join_shared_group("pages-1", "pages-2", "shared-pages-1");
        assert_eq!(
            pages_titles,
            vec![
                (
                    "pages-1".to_string(),
                    "● proposal.pages:1 — ConsorsOffice".to_string()
                ),
                (
                    "pages-2".to_string(),
                    "● proposal.pages:2 — ConsorsOffice".to_string()
                ),
            ]
        );
        assert_eq!(reg.begin_close("pages-2", now), CloseAction::CloseNow);
        let (_, remaining_pages) = reg.remove_and_refresh_titles("pages-2");
        assert_eq!(
            remaining_pages,
            vec![(
                "pages-1".to_string(),
                "● proposal.pages — ConsorsOffice".to_string()
            )]
        );
        assert_eq!(reg.begin_close("pages-1", now), CloseAction::AskPage);
        assert_eq!(
            window_url_with_options(WindowKind::Pages, "pages-2", Some("r-pg"), Some("g-pg")),
            "index.html?module=DOC&flavor=pages&win=pages-2&recover=r-pg&shared=g-pg"
        );

        // Cross-kind joins (Pages vs Doc, Pdf vs Doc, Pdf vs Pages) are rejected Fail-Closed.
        assert!(reg
            .join_shared_group("pages-1", "doc-1", "cross-pages-doc")
            .is_empty());
        assert!(reg
            .join_shared_group("pdf-1", "doc-1", "cross-pdf-doc")
            .is_empty());
        assert!(reg
            .join_shared_group("pdf-1", "pages-1", "cross-pdf-pages")
            .is_empty());
    }

    #[test]
    fn shared_group_supports_hwp_and_enforces_matching_kind() {
        let mut reg = WindowRegistry::default();
        let now = Instant::now();
        reg.register("hwp-1", WindowKind::Hwp);
        reg.register("hwp-2", WindowKind::Hwp);
        reg.register("doc-1", WindowKind::Doc);
        reg.claim_path("hwp-1", "/docs/report.hwpx".into()).unwrap();
        reg.set_state("hwp-1", "report.hwpx", true);

        let titles = reg.join_shared_group("hwp-1", "hwp-2", "shared-hwp-1");
        assert_eq!(
            titles,
            vec![
                (
                    "hwp-1".to_string(),
                    "● report.hwpx:1 — ConsorsOffice".to_string()
                ),
                (
                    "hwp-2".to_string(),
                    "● report.hwpx:2 — ConsorsOffice".to_string()
                ),
            ]
        );
        // Peer close skips save confirmation; Save As path ownership transfers on close.
        assert_eq!(reg.begin_close("hwp-2", now), CloseAction::CloseNow);
        assert!(reg
            .claim_path("hwp-2", "/docs/report-v2.hwpx".into())
            .is_ok());
        assert_eq!(reg.find_by_path("/docs/report-v2.hwpx"), Some("hwp-2"));
        let (_, remaining) = reg.remove_and_refresh_titles("hwp-2");
        assert_eq!(reg.find_by_path("/docs/report-v2.hwpx"), Some("hwp-1"));
        assert_eq!(
            remaining,
            vec![(
                "hwp-1".to_string(),
                "● report.hwpx — ConsorsOffice".to_string()
            )]
        );
        assert_eq!(reg.begin_close("hwp-1", now), CloseAction::AskPage);
        assert_eq!(
            window_url_with_options(WindowKind::Hwp, "hwp-2", Some("r-hwp"), Some("g-hwp")),
            "index.html?module=HWP&win=hwp-2&recover=r-hwp&shared=g-hwp"
        );
        assert!(reg
            .join_shared_group("hwp-1", "doc-1", "cross-hwp-doc")
            .is_empty());
    }

    #[test]
    fn shared_group_supports_base_and_board_and_enforces_matching_kind() {
        let mut reg = WindowRegistry::default();
        let now = Instant::now();
        reg.register("base-1", WindowKind::Base);
        reg.register("base-2", WindowKind::Base);
        reg.register("board-1", WindowKind::Board);
        reg.register("board-2", WindowKind::Board);
        reg.register("sheet-1", WindowKind::Sheet);
        reg.register("slide-1", WindowKind::Slide);

        reg.claim_path("base-1", "/db/inventory.eobase".into())
            .unwrap();
        reg.set_state("base-1", "inventory.eobase", true);
        let base_titles = reg.join_shared_group("base-1", "base-2", "shared-base-1");
        assert_eq!(
            base_titles,
            vec![
                (
                    "base-1".to_string(),
                    "● inventory.eobase:1 — ConsorsOffice".to_string()
                ),
                (
                    "base-2".to_string(),
                    "● inventory.eobase:2 — ConsorsOffice".to_string()
                ),
            ]
        );
        assert_eq!(reg.begin_close("base-2", now), CloseAction::CloseNow);
        assert!(reg
            .claim_path("base-2", "/db/inventory-v2.eobase".into())
            .is_ok());
        assert_eq!(reg.find_by_path("/db/inventory-v2.eobase"), Some("base-2"));
        let (_, remaining_base) = reg.remove_and_refresh_titles("base-2");
        assert_eq!(reg.find_by_path("/db/inventory-v2.eobase"), Some("base-1"));
        assert_eq!(
            remaining_base,
            vec![(
                "base-1".to_string(),
                "● inventory.eobase — ConsorsOffice".to_string()
            )]
        );
        assert_eq!(reg.begin_close("base-1", now), CloseAction::AskPage);
        assert_eq!(
            window_url_with_options(WindowKind::Base, "base-2", Some("r-base"), Some("g-base")),
            "index.html?module=BASE&win=base-2&recover=r-base&shared=g-base"
        );

        reg.claim_path("board-1", "/boards/arch.eoboard".into())
            .unwrap();
        reg.set_state("board-1", "arch.eoboard", true);
        let board_titles = reg.join_shared_group("board-1", "board-2", "shared-board-1");
        assert_eq!(
            board_titles,
            vec![
                (
                    "board-1".to_string(),
                    "● arch.eoboard:1 — ConsorsOffice".to_string()
                ),
                (
                    "board-2".to_string(),
                    "● arch.eoboard:2 — ConsorsOffice".to_string()
                ),
            ]
        );
        assert_eq!(reg.begin_close("board-2", now), CloseAction::CloseNow);
        assert!(reg
            .claim_path("board-2", "/boards/arch-v2.eoboard".into())
            .is_ok());
        let (_, remaining_board) = reg.remove_and_refresh_titles("board-2");
        assert_eq!(reg.find_by_path("/boards/arch-v2.eoboard"), Some("board-1"));
        assert_eq!(
            remaining_board,
            vec![(
                "board-1".to_string(),
                "● arch.eoboard — ConsorsOffice".to_string()
            )]
        );
        assert_eq!(reg.begin_close("board-1", now), CloseAction::AskPage);
        assert_eq!(
            window_url_with_options(
                WindowKind::Board,
                "board-2",
                Some("r-board"),
                Some("g-board")
            ),
            "index.html?module=BOARD&win=board-2&recover=r-board&shared=g-board"
        );

        // Cross-kind joins are rejected Fail-Closed.
        assert!(reg
            .join_shared_group("base-1", "board-1", "cross-base-board")
            .is_empty());
        assert!(reg
            .join_shared_group("base-1", "sheet-1", "cross-base-sheet")
            .is_empty());
        assert!(reg
            .join_shared_group("board-1", "slide-1", "cross-board-slide")
            .is_empty());
    }
}
