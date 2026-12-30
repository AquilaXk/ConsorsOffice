//! Tauri wiring of the window model (PD-088): window creation, the native open dialog, drag and
//! drop, the close flow and the window commands the WebView may call. Every command here is narrow:
//! none takes or returns a file system path. Paths are read, canonicalized and tracked in Rust only.

mod focus;
mod launch;

#[cfg(target_os = "macos")]
pub use focus::reopen_on_dock_click;
#[cfg(any(target_os = "macos", test))]
pub use launch::file_url_paths;
pub use launch::{launch_files, route_launch_files, second_instance_files_in};

use crate::open_feedback::{report_open_failure, UNSUPPORTED};
use crate::recent::RecentList;
use crate::shell_caller::{self, ShellCaller};
use crate::smoke::SmokeProbe;
use crate::tracked_files::{open_regular, Fingerprint, TrackedFile, TrackedFiles};
use crate::window_state::{MonitorRect, WindowGeometry};
use crate::windows::{
    display_name, is_shared_group_id, is_window_label, new_label, path_key, window_title,
    window_url_with_options, CloseAction, PendingOpen, PendingOpenQueue, PendingOpenView,
    PromptState, WindowKind, WindowRegistry, PRIMARY_LABEL,
};
use serde::Serialize;
use std::collections::{HashMap, HashSet};
use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{mpsc, Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant};
use tauri::webview::PageLoadEvent;
use tauri::window::Color;
use tauri::{
    AppHandle, DragDropEvent, LogicalPosition, LogicalSize, Manager, WebviewUrl, WebviewWindow,
    WebviewWindowBuilder, WindowEvent,
};
use tauri_plugin_dialog::DialogExt;

/// Runs the page's own 저장 / 저장 안 함 / 취소 flow when the native close button is used.
const CLOSE_REQUEST_SCRIPT: &str =
    "window.__CONSORSOFFICE_CLOSE_REQUEST__ && window.__CONSORSOFFICE_CLOSE_REQUEST__();";
const SMOKE_SECONDARY_SCRIPT: &str = "window.__CONSORSOFFICE_SMOKE__ = 'secondary';";
/// Asks one page to run its ordinary save flow for the `[창 목록]` batch save and report the outcome
/// back through `report_window_save_result` (PD-1152). The token only names this one request.
const SAVE_REQUEST_SCRIPT_PREFIX: &str =
    "window.__CONSORSOFFICE_SAVE_REQUEST__ && window.__CONSORSOFFICE_SAVE_REQUEST__(";
const SAVE_REQUEST_TOKEN_BYTES: usize = 16;
const SAVE_REQUEST_TIMEOUT: Duration = Duration::from_secs(300);
const CASCADE_STEP: f64 = 28.0;
/// Matches `tokens.css` `--ui-bg` in light mode (`#f0f0f0`).
const LIGHT_WINDOW_BG: Color = Color(0xf0, 0xf0, 0xf0, 0xff);
/// Matches `tokens.css` `--ui-bg` in dark mode (`#25292f`).
const DARK_WINDOW_BG: Color = Color(0x25, 0x29, 0x2f, 0xff);
/// Fail-safe ceiling before revealing a hidden window if `PageLoadEvent::Finished` is delayed.
const REVEAL_FAILSAFE_TIMEOUT: Duration = Duration::from_millis(1500);

/// Maximum files opened in a single batch.
pub const MAX_OPEN_BATCH: usize = 16;
/// Maximum concurrent document windows allowed in the process.
pub const MAX_OPEN_WINDOWS: usize = 32;

/// Error shape shared with the other commands (`{"status":"error","message":...}`).
#[derive(Debug, Serialize, PartialEq, Eq)]
pub struct WindowError {
    status: &'static str,
    message: String,
}

impl WindowError {
    fn new(message: impl Into<String>) -> Self {
        Self {
            status: "error",
            message: message.into(),
        }
    }
}

#[derive(Debug, Serialize, PartialEq, Eq)]
pub struct OpenOutcome {
    status: &'static str,
}

impl OpenOutcome {
    const OPENED: Self = Self { status: "opened" };
    const FOCUSED: Self = Self { status: "focused" };
    const CANCELLED: Self = Self {
        status: "cancelled",
    };
}

struct PendingSave {
    window_label: String,
    outcome: mpsc::Sender<bool>,
}

pub struct AppWindows {
    registry: Mutex<WindowRegistry>,
    pending: Mutex<PendingOpenQueue>,
    recents: Mutex<RecentList>,
    files: Mutex<TrackedFiles>,
    geometry: Mutex<Option<WindowGeometry>>,
    suppressed_reveals: Mutex<HashSet<String>>,
    saves: Mutex<HashMap<String, PendingSave>>,
    recents_dir: Option<PathBuf>,
    counter: AtomicU64,
}

fn locked<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
}

impl AppWindows {
    pub fn new(recents_dir: Option<PathBuf>) -> Self {
        let recents = recents_dir
            .as_deref()
            .map(RecentList::load)
            .unwrap_or_default();
        Self {
            registry: Mutex::new(WindowRegistry::default()),
            pending: Mutex::new(PendingOpenQueue::default()),
            recents: Mutex::new(recents),
            files: Mutex::new(TrackedFiles::default()),
            geometry: Mutex::new(recents_dir.as_deref().and_then(WindowGeometry::load)),
            suppressed_reveals: Mutex::new(HashSet::new()),
            saves: Mutex::new(HashMap::new()),
            recents_dir,
            counter: AtomicU64::new(1),
        }
    }

    /// A shell that never reads or writes the remembered geometry (`--smoke`): its windows must not
    /// depend on an earlier launch and a run must not rewrite that launch's record.
    pub fn without_geometry(recents_dir: Option<PathBuf>) -> Self {
        let recents = recents_dir
            .as_deref()
            .map(RecentList::load)
            .unwrap_or_default();
        Self {
            registry: Mutex::new(WindowRegistry::default()),
            pending: Mutex::new(PendingOpenQueue::default()),
            recents: Mutex::new(recents),
            files: Mutex::new(TrackedFiles::default()),
            geometry: Mutex::new(None),
            suppressed_reveals: Mutex::new(HashSet::new()),
            saves: Mutex::new(HashMap::new()),
            recents_dir,
            counter: AtomicU64::new(1),
        }
    }

    /// The document name `label` reports, "제목 없음" while it has none.
    pub fn shown_name(&self, label: &str) -> String {
        locked(&self.registry).shown_name(label)
    }

    /// Whether the page of `label` confirmed that it is showing its save prompt (PD-113).
    pub fn close_prompt_state(&self, label: &str) -> PromptState {
        locked(&self.registry).prompt_state(label)
    }

    /// True while any window reports unsaved changes (the signed update waits for them).
    pub fn has_unsaved_documents(&self) -> bool {
        locked(&self.registry).has_unsaved()
    }

    /// The path behind an opaque recent id; it never leaves Rust.
    pub fn recent_path(&self, id: &str) -> Option<PathBuf> {
        locked(&self.recents).path_for(id)
    }

    /// Empties the recent list and its stored file.
    pub fn clear_recents(&self) -> std::io::Result<()> {
        locked(&self.recents).update(self.recents_dir.as_deref(), RecentList::clear)
    }

    fn next_label(&self) -> String {
        let n = self.counter.fetch_add(1, Ordering::Relaxed);
        let millis = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_millis())
            .unwrap_or(0);
        new_label(n, millis)
    }

    fn next_save_token(&self) -> String {
        const HEX: &[u8; 16] = b"0123456789abcdef";
        let mut bytes = [0u8; SAVE_REQUEST_TOKEN_BYTES];
        if getrandom::fill(&mut bytes).is_err() {
            let n = self.counter.fetch_add(1, Ordering::Relaxed);
            let millis = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0);
            return format!("save-{millis:x}-{n:x}");
        }
        let mut token = String::with_capacity(SAVE_REQUEST_TOKEN_BYTES * 2);
        for byte in bytes {
            token.push(char::from(HEX[usize::from(byte >> 4)]));
            token.push(char::from(HEX[usize::from(byte & 0x0f)]));
        }
        token
    }

    fn fail_save_requests_for(&self, label: &str) {
        let mut saves = locked(&self.saves);
        let done: Vec<String> = saves
            .iter()
            .filter(|(_, pending)| pending.window_label == label)
            .map(|(token, _)| token.clone())
            .collect();
        for token in done {
            if let Some(pending) = saves.remove(&token) {
                let _ = pending.outcome.send(false);
            }
        }
    }

    /// The window was opened for a file its page could not show: nothing of that file is left, so
    /// the window is no longer its owner, has no path to save to and holds none of its bytes.
    /// A save to a file of its own that finished first (the page may still have been asking about
    /// the open) is not the failed open's: that file and its claim stay.
    #[cfg_attr(
        not(test),
        expect(dead_code, reason = "helper called by window_commands unit tests")
    )]
    fn abandon_open(&self, label: &str) {
        self.abandon_open_keeping_recent(label, false);
    }

    /// `keep_recent`: the file was shown after all (a template copy or text-only open), so its
    /// recent entry stays; otherwise the reference the failed open added is removed as an orphan.
    fn abandon_open_keeping_recent(&self, label: &str, keep_recent: bool) -> bool {
        locked(&self.pending).discard(label);
        let mut files = locked(&self.files);
        if files.is_saved_file(label) {
            return false;
        }
        let shown = files
            .get(label)
            .filter(|tracked| tracked.from_open)
            .map(|tracked| tracked.shown);
        files.untrack(label);
        drop(files);
        locked(&self.registry).release_path(label);
        if keep_recent {
            return false;
        }
        let Some(shown) = shown else {
            return false;
        };
        let mut removed = false;
        let result = locked(&self.recents).update(self.recents_dir.as_deref(), |recents| {
            removed = recents.remove(&shown);
        });
        match result {
            Ok(()) => removed,
            Err(err) => {
                eprintln!("recent: {err}");
                false
            }
        }
    }

    fn remember(&self, app: &AppHandle, path: &Path) {
        let res = locked(&self.recents)
            .update(self.recents_dir.as_deref(), |r| r.add(path.to_path_buf()));
        match res {
            Ok(()) => crate::recent::notify_changed(app),
            Err(err) => eprintln!("recent: {err}"),
        }
    }

    pub(crate) fn finish_dialog_save(
        &self,
        label: &str,
        path: &Path,
        fingerprint: Option<Fingerprint>,
        track_saved: bool,
    ) -> Option<PathBuf> {
        if !track_saved {
            return None;
        }
        let OpenTarget { canonical, shown } = OpenTarget::of(path).ok()?;
        // A path another window shows keeps its owner; the saving window simply stays untracked.
        let (claimed, members) = {
            let mut reg = locked(&self.registry);
            let claimed = reg.claim_path(label, path_key(&canonical)).is_ok();
            let members = reg.shared_group_members(label);
            (claimed, members)
        };
        match fingerprint {
            Some(fp) if claimed => {
                if members.is_empty() {
                    locked(&self.files).track(label, canonical, shown.clone(), fp);
                } else {
                    locked(&self.files).track_group(&members, canonical, shown.clone(), fp);
                }
            }
            _ => locked(&self.files).untrack(label),
        }
        Some(shown)
    }
}

/// Margin kept free around a new window and the height the window frame takes beyond the inner
/// size, as in the reference app (`windows.rs` 12-13, 111-118).
const WORK_AREA_MARGIN: f64 = 24.0;
const FRAME_HEIGHT_RESERVE: f64 = 72.0;
/// A new window never opens larger than this share of the usable work area (`windows.rs` 11, 100-101).
const MAX_WORK_AREA_RATIO: f64 = 0.85;

/// The part of a monitor that windows can use (without the menu bar, dock or taskbar), in logical pixels.
#[derive(Clone, Copy, Debug, PartialEq)]
struct WorkArea {
    origin: (f64, f64),
    size: (f64, f64),
}

/// Position of the n-th document window inside the work area: centred (the frame's extra height
/// counted), shifted by a small cascade step, never closer than the margin to the work area's edge.
pub fn cascade_origin(work: (f64, f64), size: (f64, f64), index: usize) -> (f64, f64) {
    let shift = CASCADE_STEP * (index % 8) as f64;
    let x = ((work.0 - size.0) / 2.0 + shift).max(WORK_AREA_MARGIN);
    let y = ((work.1 - size.1 - FRAME_HEIGHT_RESERVE) / 2.0 + shift).max(WORK_AREA_MARGIN);
    (x, y)
}

/// A window never opens larger than 85% of the usable work area, but never below its minimum.
pub fn clamp_size(work: (f64, f64), size: (f64, f64), min: (f64, f64)) -> (f64, f64) {
    let max_width = ((work.0 - WORK_AREA_MARGIN * 2.0).max(1.0) * MAX_WORK_AREA_RATIO).floor();
    let max_height = ((work.1 - WORK_AREA_MARGIN * 2.0 - FRAME_HEIGHT_RESERVE).max(1.0)
        * MAX_WORK_AREA_RATIO)
        .floor();
    (
        size.0.min(max_width).max(min.0),
        size.1.min(max_height).max(min.1),
    )
}

/// How `arrange_document_windows` lays out the open document windows.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ArrangeMode {
    /// Every document window gets a cell of a grid that fills the work area (모두 정렬).
    Tile,
    /// Every document window gets a column of the work area (나란히 보기, at least two windows).
    SideBySide,
    /// Overlapping stepped windows across the work area (계단식 배열 / 겹치게 배열, `PD-1135`).
    Cascade,
    /// Horizontal stack across the work area (가로로 배열, `PD-1137`).
    Horizontal,
    /// Vertical columns across the work area (세로로 배열, `PD-1137`).
    Vertical,
}

/// Work-area rectangles `((x, y), (width, height))` for `count` document windows in logical pixels.
pub fn arrange_rects(
    work: ((f64, f64), (f64, f64)),
    count: usize,
    mode: ArrangeMode,
) -> Vec<((f64, f64), (f64, f64))> {
    let ((origin_x, origin_y), (work_w, work_h)) = work;
    if count == 0 || work_w <= 0.0 || work_h <= 0.0 {
        return Vec::new();
    }
    match mode {
        ArrangeMode::Tile => {
            let cols = ((count as f64).sqrt().ceil() as usize).max(1);
            let rows = count.div_ceil(cols);
            let cell_w = (work_w / cols as f64).floor().max(1.0);
            let cell_h = (work_h / rows as f64).floor().max(1.0);
            (0..count)
                .map(|i| {
                    let col = i % cols;
                    let row = i / cols;
                    (
                        (
                            origin_x + cell_w * col as f64,
                            origin_y + cell_h * row as f64,
                        ),
                        (cell_w, cell_h),
                    )
                })
                .collect()
        }
        ArrangeMode::SideBySide => {
            if count < 2 {
                return Vec::new();
            }
            let width = (work_w / count as f64).floor().max(1.0);
            (0..count)
                .map(|i| ((origin_x + width * i as f64, origin_y), (width, work_h)))
                .collect()
        }
        ArrangeMode::Horizontal => {
            let height = (work_h / count as f64).floor().max(1.0);
            (0..count)
                .map(|i| ((origin_x, origin_y + height * i as f64), (work_w, height)))
                .collect()
        }
        ArrangeMode::Vertical => {
            let width = (work_w / count as f64).floor().max(1.0);
            (0..count)
                .map(|i| ((origin_x + width * i as f64, origin_y), (width, work_h)))
                .collect()
        }
        ArrangeMode::Cascade => {
            let step = 28.0_f64;
            let max_span_x = (work_w * 0.25).floor();
            let max_span_y = (work_h * 0.25).floor();
            let effective_step = if count > 1 {
                step.min((max_span_x / (count - 1) as f64).floor())
                    .min((max_span_y / (count - 1) as f64).floor())
                    .max(0.0)
            } else {
                0.0
            };
            let span = effective_step * count.saturating_sub(1) as f64;
            let width = (work_w - span).floor().max(1.0);
            let height = (work_h - span).floor().max(1.0);
            (0..count)
                .map(|i| {
                    let offset = effective_step * i as f64;
                    ((origin_x + offset, origin_y + offset), (width, height))
                })
                .collect()
        }
    }
}

/// Converts a monitor work area from physical pixels at `scale` to logical pixels (PD-099).
fn logical_work_area(position: (i32, i32), size: (u32, u32), scale: f64) -> Option<WorkArea> {
    if !scale.is_finite() || scale <= 0.0 {
        return None;
    }
    let area = WorkArea {
        origin: (f64::from(position.0) / scale, f64::from(position.1) / scale),
        size: (f64::from(size.0) / scale, f64::from(size.1) / scale),
    };
    (area.origin.0.is_finite()
        && area.origin.1.is_finite()
        && area.size.0.is_finite()
        && area.size.1.is_finite())
    .then_some(area)
}

fn work_area_of(monitor: &tauri::Monitor) -> Option<WorkArea> {
    let area = monitor.work_area();
    logical_work_area(
        (area.position.x, area.position.y),
        (area.size.width, area.size.height),
        monitor.scale_factor(),
    )
}

fn monitor_logical_work_area(app: &AppHandle) -> Option<WorkArea> {
    work_area_of(&app.primary_monitor().ok().flatten()?)
}

fn window_logical_work_area(window: &WebviewWindow) -> Option<WorkArea> {
    let monitor = window
        .current_monitor()
        .ok()
        .flatten()
        .or_else(|| window.primary_monitor().ok().flatten())?;
    work_area_of(&monitor)
}

/// Native title assigned to a new window before first paint: `"ConsorsOffice"` for the start
/// screen, or the formatted document title (`"제목 없음 — ConsorsOffice"` when unnamed).
fn initial_window_title(kind: WindowKind, initial_name: Option<&str>) -> String {
    if kind == WindowKind::Start {
        "ConsorsOffice".to_string()
    } else {
        window_title(initial_name.unwrap_or(""), false)
    }
}

/// Initial WebView background color matching `tokens.css` `--ui-bg` (`#f0f0f0` light, `#25292f`
/// dark) so the surface does not flash stark white before the first CSS paint.
fn window_background_color_for_dark_mode(prefers_dark: bool) -> Color {
    if prefers_dark {
        DARK_WINDOW_BG
    } else {
        LIGHT_WINDOW_BG
    }
}

#[cfg(target_os = "macos")]
fn os_prefers_dark_mode() -> bool {
    use objc2_foundation::{NSString, NSUserDefaults};
    let key = NSString::from_str("AppleInterfaceStyle");
    NSUserDefaults::standardUserDefaults()
        .stringForKey(&key)
        .is_some_and(|style| style.to_string().eq_ignore_ascii_case("dark"))
}

#[cfg(not(target_os = "macos"))]
fn os_prefers_dark_mode() -> bool {
    false
}

fn default_window_background_color() -> Color {
    window_background_color_for_dark_mode(os_prefers_dark_mode())
}

/// Pure guard deciding whether a deferred-reveal window should be shown and focused now.
fn should_reveal_window(already_revealed: bool, alive: bool, is_visible: bool) -> bool {
    !already_revealed && alive && !is_visible
}

pub(crate) fn is_reveal_suppressed(app: &AppHandle, label: &str) -> bool {
    app.try_state::<AppWindows>()
        .is_some_and(|state| locked(&state.suppressed_reveals).contains(label))
}

fn is_window_alive_for_reveal(app: &AppHandle, label: &str) -> bool {
    let state = app.state::<AppWindows>();
    if locked(&state.suppressed_reveals).contains(label) {
        return false;
    }
    if locked(&state.registry).kind(label).is_none() {
        return false;
    }
    app.get_webview_window(label).is_some()
}

fn reveal_initial_window(
    window: &WebviewWindow,
    revealed: &AtomicBool,
    activation_token: &Mutex<Option<String>>,
) {
    let already_revealed = revealed.swap(true, Ordering::AcqRel);
    if already_revealed {
        return;
    }
    let token = locked(activation_token).take();
    let win = window.clone();
    let _ = window.app_handle().run_on_main_thread(move || {
        let alive = is_window_alive_for_reveal(win.app_handle(), win.label());
        // Fail-Closed: treat an `Err` from `is_visible()` as hidden so we never strand a window.
        let is_visible = win.is_visible().unwrap_or(false);
        if !should_reveal_window(false, alive, is_visible) {
            return;
        }
        focus::raise_window_now(&win, token.as_deref());
    });
}

fn spawn_reveal_failsafe(
    app: AppHandle,
    label: String,
    revealed: Arc<AtomicBool>,
    activation_token: Arc<Mutex<Option<String>>>,
) {
    std::thread::spawn(move || {
        std::thread::sleep(REVEAL_FAILSAFE_TIMEOUT);
        if revealed.load(Ordering::Acquire) {
            return;
        }
        if let Some(window) = app.get_webview_window(&label) {
            reveal_initial_window(&window, &revealed, &activation_token);
        }
    });
}

fn build_window(
    app: &AppHandle,
    kind: WindowKind,
    label: &str,
    recover_id: Option<&str>,
    shared_group: Option<&str>,
    initial_name: Option<&str>,
    activation_token: Option<String>,
) -> Result<WebviewWindow, String> {
    let smoke_mode = app.try_state::<SmokeProbe>().is_some();
    let smoke_secondary = smoke_mode && label != PRIMARY_LABEL;
    let work_area = monitor_logical_work_area(app);
    let min = kind.min_inner_size();
    let remembered = remembered_geometry(app);
    let preferred = remembered.map_or_else(|| kind.inner_size(), WindowGeometry::size);
    let size = work_area
        .map(|w| clamp_size(w.size, preferred, min))
        .unwrap_or(preferred);
    let title = initial_window_title(kind, initial_name);
    let revealed = Arc::new(AtomicBool::new(smoke_mode));
    let reveal_token = Arc::new(Mutex::new(if smoke_mode { None } else { activation_token }));
    let revealed_for_load = Arc::clone(&revealed);
    let token_for_load = Arc::clone(&reveal_token);
    let mut builder = WebviewWindowBuilder::new(
        app,
        label,
        WebviewUrl::App(window_url_with_options(kind, label, recover_id, shared_group).into()),
    )
    .title(title)
    .visible(smoke_mode)
    .background_color(default_window_background_color())
    .inner_size(size.0, size.1)
    .min_inner_size(min.0, min.1)
    .on_navigation(crate::is_app_origin)
    .on_page_load(move |window, payload| {
        let event = payload.event();
        page_load_ends_close_prompt(&window, event);
        if !smoke_mode && event == PageLoadEvent::Finished {
            reveal_initial_window(&window, &revealed_for_load, &token_for_load);
        }
    })
    .initialization_script(shell_token_script(app, label)?)
    .on_web_resource_request(|request, response| {
        crate::studio_frame::harden_studio_response(&request, response);
    });
    builder = match (remembered_origin(app, remembered), work_area) {
        (Some((x, y)), _) => builder.position(x, y),
        (None, Some(m)) => {
            let index = locked(&app.state::<AppWindows>().registry).document_window_count();
            let (x, y) = cascade_origin(m.size, size, index);
            builder.position(m.origin.0 + x, m.origin.1 + y)
        }
        (None, None) => builder.center(),
    };
    if remembered.is_some_and(|g| g.maximized) {
        builder = builder.maximized(true);
    }
    if smoke_secondary {
        builder = builder.initialization_script(SMOKE_SECONDARY_SCRIPT);
    } else if label == PRIMARY_LABEL && smoke_mode {
        builder = builder.initialization_script(crate::smoke::SMOKE_INIT_SCRIPT);
    }
    let window = builder.build().map_err(|err| {
        eprintln!("window: build failed: {err}");
        "새 창을 만들지 못했습니다.".to_string()
    })?;
    attach_handlers(app, &window);
    #[cfg(windows)]
    crate::session_end_windows::attach(&window);
    if !smoke_mode {
        if is_reveal_suppressed(app, label) {
            revealed.store(true, Ordering::Release);
            let _ = window.close();
        } else {
            spawn_reveal_failsafe(app.clone(), label.to_string(), revealed, reveal_token);
        }
    }
    Ok(window)
}

/// A page that (re)loads has lost any save prompt it showed, so the shell forgets it too: a stale
/// confirmation would keep the window open for a prompt nobody can see.
fn page_load_ends_close_prompt(window: &WebviewWindow, event: PageLoadEvent) {
    if event == PageLoadEvent::Started {
        let app = window.app_handle();
        locked(&app.state::<AppWindows>().registry).end_close_prompt(window.label());
    }
}

/// The script that gives the window's top-level document its command token (`shell_caller.rs`).
fn shell_token_script(app: &AppHandle, label: &str) -> Result<String, String> {
    app.state::<shell_caller::ShellTokens>()
        .issue(label)
        .map(|token| shell_caller::init_script(&token))
        .map_err(|err| {
            eprintln!("window: command token issue failed: {err}");
            "새 창을 만들지 못했습니다.".to_string()
        })
}

/// Creates a window that has already been registered under `label`.
pub fn create_registered_window(
    app: &AppHandle,
    kind: WindowKind,
    label: &str,
) -> Result<(), String> {
    create_registered_window_with_options(app, kind, label, None, None, None, None)
}

fn create_registered_window_with_options(
    app: &AppHandle,
    kind: WindowKind,
    label: &str,
    recover_id: Option<&str>,
    shared_group: Option<&str>,
    initial_name: Option<&str>,
    activation_token: Option<String>,
) -> Result<(), String> {
    let smoke_mode = app.try_state::<SmokeProbe>().is_some();
    let smoke_token = if smoke_mode {
        activation_token.clone()
    } else {
        None
    };
    let window = build_window(
        app,
        kind,
        label,
        recover_id,
        shared_group,
        initial_name,
        activation_token,
    )?;
    if smoke_mode {
        match smoke_token {
            Some(token) => focus::raise_window(&window, Some(token)),
            None => {
                let _ = window.set_focus();
            }
        }
    }
    Ok(())
}

/// The first window: the start screen, or the HWP window of `--smoke`. Uses the fixed primary label.
pub fn create_primary_window(app: &AppHandle, kind: WindowKind) -> Result<(), String> {
    let state = app.state::<AppWindows>();
    locked(&state.registry).register(PRIMARY_LABEL, kind);
    create_registered_window(app, kind, PRIMARY_LABEL)
}

pub(crate) fn check_window_limit(registry: &WindowRegistry) -> Result<(), String> {
    if registry.len() >= MAX_OPEN_WINDOWS {
        return Err(format!(
            "동시에 열 수 있는 문서 창 한도({MAX_OPEN_WINDOWS}개)를 초과했습니다."
        ));
    }
    Ok(())
}

/// Registers and creates a window of `kind` with a fresh label.
pub fn create_new_window(app: &AppHandle, kind: WindowKind) -> Result<String, String> {
    create_new_window_with_options(app, kind, None, None, None)
}

fn apply_native_titles(app: &AppHandle, titles: &[(String, String)]) {
    for (label, title) in titles {
        if let Some(target) = app.get_webview_window(label) {
            let _ = target.set_title(title);
        }
    }
}

fn create_new_window_with_options(
    app: &AppHandle,
    kind: WindowKind,
    recover_id: Option<&str>,
    shared_group: Option<&str>,
    source_label: Option<&str>,
) -> Result<String, String> {
    let state = app.state::<AppWindows>();
    let label = state.next_label();
    let group_titles = {
        let mut registry = locked(&state.registry);
        check_window_limit(&registry)?;
        registry.register(&label, kind);
        match (shared_group, source_label) {
            (Some(group), Some(src))
                if matches!(
                    kind,
                    WindowKind::Doc
                        | WindowKind::Pages
                        | WindowKind::Sheet
                        | WindowKind::Slide
                        | WindowKind::Hwp
                        | WindowKind::Base
                        | WindowKind::Board
                        | WindowKind::Pdf
                ) =>
            {
                registry.join_shared_group(src, &label, group)
            }
            _ => Vec::new(),
        }
    };
    if !group_titles.is_empty() {
        if let (Some(_), Some(src)) = (shared_group, source_label) {
            if matches!(
                kind,
                WindowKind::Doc
                    | WindowKind::Pages
                    | WindowKind::Sheet
                    | WindowKind::Slide
                    | WindowKind::Hwp
                    | WindowKind::Base
                    | WindowKind::Board
                    | WindowKind::Pdf
            ) {
                locked(&state.files).clone_to(src, &label);
                if kind == WindowKind::Pdf {
                    app.state::<std::sync::Arc<crate::pdf_edit_job::PdfEdits>>()
                        .clone_to(src, &label);
                }
            }
        }
    }
    if let Err(err) = create_registered_window_with_options(
        app,
        kind,
        &label,
        recover_id,
        shared_group,
        None,
        None,
    ) {
        let (_, refreshed) = locked(&state.registry).remove_and_refresh_titles(&label);
        locked(&state.suppressed_reveals).remove(&label);
        locked(&state.files).untrack(&label);
        if kind == WindowKind::Pdf {
            app.state::<std::sync::Arc<crate::pdf_edit_job::PdfEdits>>()
                .forget(&label);
        }
        apply_native_titles(app, &refreshed);
        return Err(err);
    }
    apply_native_titles(app, &group_titles);
    Ok(label)
}

/// The remembered geometry, except in `--smoke`, whose windows must not depend on earlier runs.
fn remembered_geometry(app: &AppHandle) -> Option<WindowGeometry> {
    if app.try_state::<SmokeProbe>().is_some() {
        return None;
    }
    *locked(&app.state::<AppWindows>().geometry)
}

/// The remembered position is reused only by the first window (later ones cascade) and only while
/// its title bar would land on a connected monitor. One record serves every window kind.
fn remembered_origin_with(
    window_count: usize,
    geometry: Option<WindowGeometry>,
    monitors: &[MonitorRect],
) -> Option<(f64, f64)> {
    if window_count > 1 {
        return None;
    }
    geometry?.visible_origin(monitors)
}

fn remembered_origin(app: &AppHandle, remembered: Option<WindowGeometry>) -> Option<(f64, f64)> {
    let monitors: Vec<MonitorRect> = app
        .available_monitors()
        .ok()?
        .iter()
        .filter_map(|m| {
            let scale = m.scale_factor();
            let origin = m.position().to_logical::<f64>(scale);
            let size = m.size().to_logical::<f64>(scale);
            WindowGeometry::from_logical((size.width, size.height), (origin.x, origin.y), false)
                .map(|g| MonitorRect {
                    x: g.x,
                    y: g.y,
                    width: i32::from(g.width),
                    height: i32::from(g.height),
                })
        })
        .collect();
    let window_count = locked(&app.state::<AppWindows>().registry).len();
    remembered_origin_with(window_count, remembered, &monitors)
}

/// Records the window's normal-state geometry in memory (no disk write per move or resize). While
/// maximized only the flag changes, so restoring from maximized returns to the earlier size.
fn note_geometry(app: &AppHandle, window: &WebviewWindow) {
    if app.try_state::<SmokeProbe>().is_some() || window.is_minimized().unwrap_or(true) {
        return;
    }
    let maximized = window.is_maximized().unwrap_or(false);
    let state = app.state::<AppWindows>();
    let mut stored = locked(&state.geometry);
    if maximized {
        if let Some(geometry) = stored.as_mut() {
            geometry.maximized = true;
        }
        return;
    }
    let Ok(scale) = window.scale_factor() else {
        return;
    };
    let (Ok(size), Ok(origin)) = (window.inner_size(), window.outer_position()) else {
        return;
    };
    let size = size.to_logical::<f64>(scale);
    let origin = origin.to_logical::<f64>(scale);
    if let Some(geometry) =
        WindowGeometry::from_logical((size.width, size.height), (origin.x, origin.y), false)
    {
        *stored = Some(geometry);
    }
}

impl AppWindows {
    /// One small write of the remembered geometry: when a window is destroyed and when the event
    /// loop ends. The second is the only write a quit gets that never destroys a window (macOS
    /// `terminate:` from AppleScript, the Dock or a shutdown ends the loop with `RunEvent::Exit`).
    pub fn persist_geometry(&self) {
        let (Some(dir), Some(geometry)) = (&self.recents_dir, *locked(&self.geometry)) else {
            return;
        };
        let _ = geometry.save(dir);
    }
}

fn attach_handlers(app: &AppHandle, window: &WebviewWindow) {
    let app = app.clone();
    let label = window.label().to_string();
    window.on_window_event(move |event| match event {
        WindowEvent::CloseRequested { api, .. } => {
            let action =
                locked(&app.state::<AppWindows>().registry).begin_close(&label, Instant::now());
            if action == CloseAction::CloseNow {
                hand_over_shutdown_block(&app, &label);
                return;
            }
            api.prevent_close();
            let Some(window) = app.get_webview_window(&label) else {
                return;
            };
            if action == CloseAction::KeepPrompt {
                focus::raise(&window);
            }
            // Also while the prompt is kept: the page joins the prompt it has open (and confirms it
            // again) or shows it anew if it lost it, e.g. after a reload.
            let _ = window.eval(CLOSE_REQUEST_SCRIPT);
        }
        WindowEvent::Focused(true) => crate::menu_state::refresh_logged(&app),
        WindowEvent::Moved(_) | WindowEvent::Resized(_) => {
            if let Some(window) = app.get_webview_window(&label) {
                note_geometry(&app, &window);
            }
        }
        WindowEvent::Destroyed => {
            consorsoffice_app::close_sheet_sessions_of(&label);
            consorsoffice_app::close_hwp_sessions_of(&label);
            app.state::<shell_caller::ShellTokens>().forget(&label);
            app.state::<std::sync::Arc<crate::pdf_job::PdfExports>>()
                .forget(&label);
            app.state::<std::sync::Arc<crate::pdf_edit_job::PdfEdits>>()
                .forget(&label);
            app.state::<std::sync::Arc<crate::font_catalog::SystemFonts>>()
                .forget(&label);
            let state = app.state::<AppWindows>();
            state.persist_geometry();
            locked(&state.suppressed_reveals).remove(&label);
            let (_, refreshed_titles) = locked(&state.registry).remove_and_refresh_titles(&label);
            apply_native_titles(&app, &refreshed_titles);
            let untaken = locked(&state.pending).take(&label).is_some();
            let removed = if untaken {
                state.abandon_open_keeping_recent(&label, false)
            } else {
                locked(&state.files).untrack(&label);
                false
            };
            if removed {
                crate::recent::notify_changed(&app);
            }
            app.state::<AppWindows>().fail_save_requests_for(&label);
            crate::menu_state::forget(&app, &label);
            crate::app_quit::window_destroyed(&app, &label);
            if let Some(probe) = app.try_state::<SmokeProbe>() {
                probe.window_closed(&label);
            }
        }
        WindowEvent::DragDrop(DragDropEvent::Enter { paths, .. }) => {
            if paths.iter().any(|p| WindowKind::for_path(p).is_some()) {
                drag_signal(&app, &label, crate::open_feedback::DRAG_ON_SCRIPT);
            }
        }
        WindowEvent::DragDrop(DragDropEvent::Leave) => {
            drag_signal(&app, &label, crate::open_feedback::DRAG_OFF_SCRIPT);
        }
        WindowEvent::DragDrop(DragDropEvent::Drop { paths, .. }) => {
            drag_signal(&app, &label, crate::open_feedback::DRAG_OFF_SCRIPT);
            open_dropped_paths(&app, paths.clone());
        }
        _ => {}
    });
}

/// Tells the window's page that a droppable file entered or left it (PD-124).
fn drag_signal(app: &AppHandle, label: &str, script: &str) {
    if let Some(window) = app.get_webview_window(label) {
        let _ = window.eval(script);
    }
}

fn open_dropped_paths(app: &AppHandle, paths: Vec<PathBuf>) {
    let app = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        open_files(&app, &paths);
    });
}

/// The file an open names. `canonical` is where it really is: the registry key, the tracked path
/// and the file that is read and saved. `shown` is the path the document goes by: its title, the
/// file type the page reads it as and the recent list. They differ only when the opened path is a
/// symbolic link, which keeps its own name.
struct OpenTarget {
    canonical: PathBuf,
    shown: PathBuf,
}

impl OpenTarget {
    fn of(path: &Path) -> std::io::Result<Self> {
        #[expect(
            clippy::disallowed_methods,
            reason = "canonical key; shown strips verbatim"
        )]
        let canonical = fs::canonicalize(path)?;
        crate::sensitive_path::ensure_safe_symlink_target(&canonical)?;
        let is_link = fs::symlink_metadata(path).is_ok_and(|meta| meta.file_type().is_symlink());
        let shown = if is_link {
            crate::windows::strip_windows_verbatim(
                std::path::absolute(path).unwrap_or_else(|_| canonical.clone()),
            )
        } else {
            crate::windows::strip_windows_verbatim(canonical.clone())
        };
        Ok(Self { canonical, shown })
    }
}

/// Opens the document at `path` in its own window, or focuses the window that already has it.
pub fn open_path(app: &AppHandle, path: &Path) -> Result<OpenOutcome, String> {
    open_path_with_token(app, path, None)
}

fn open_path_with_token(
    app: &AppHandle,
    path: &Path,
    activation_token: Option<&str>,
) -> Result<OpenOutcome, String> {
    let OpenTarget { canonical, shown } =
        OpenTarget::of(path).map_err(|err| open_failure("파일을 찾을 수 없습니다", path, &err))?;
    let name = display_name(&shown);
    let kind = WindowKind::for_path(&shown).ok_or_else(|| format!("{UNSUPPORTED} ({name})"))?;
    let state = app.state::<AppWindows>();
    let key = path_key(&canonical);
    let token = activation_token.map(str::to_owned);
    let existing = locked(&state.registry).find_by_path(&key).map(String::from);
    if let Some(label) = existing {
        focus::focus_window_with_token(app, &label, token);
        state.remember(app, &shown);
        close_empty_start_windows(app);
        return Ok(OpenOutcome::FOCUSED);
    }
    check_window_limit(&locked(&state.registry))?;
    let (bytes, meta) = read_open_target(&canonical, kind, &name)?;
    // Metadata from before the read, hash of the bytes the editor receives: a change in between
    // makes the next save ask instead of silently overwriting.
    let fingerprint = Fingerprint::from_metadata_and_bytes(&meta, &bytes);
    let label = state.next_label();
    {
        let mut registry = locked(&state.registry);
        if let Some(owner) = registry.find_by_path(&key).map(String::from) {
            drop(registry);
            focus::focus_window_with_token(app, &owner, token);
            close_empty_start_windows(app);
            return Ok(OpenOutcome::FOCUSED);
        }
        check_window_limit(&registry)?;
        registry.register(&label, kind);
        if let Err(owner) = registry.claim_path(&label, key) {
            registry.remove(&label);
            drop(registry);
            focus::focus_window_with_token(app, &owner, token);
            close_empty_start_windows(app);
            return Ok(OpenOutcome::FOCUSED);
        }
    }
    locked(&state.files).track_opened(&label, canonical.clone(), shown.clone(), fingerprint);
    locked(&state.pending).push(
        &label,
        PendingOpen {
            name: name.clone(),
            bytes,
            path: canonical.to_string_lossy().into_owned(),
        },
    );
    if let Err(err) =
        create_registered_window_with_options(app, kind, &label, None, None, Some(&name), token)
    {
        locked(&state.registry).remove(&label);
        locked(&state.suppressed_reveals).remove(&label);
        locked(&state.pending).discard(&label);
        locked(&state.files).untrack(&label);
        eprintln!("open: {err}");
        return Err(format!("문서 창을 만들지 못했습니다 ({name})"));
    }
    state.remember(app, &shown);
    crate::os_recent::note_recent_document(app, &shown);
    close_empty_start_windows(app);
    Ok(OpenOutcome::OPENED)
}

fn read_open_target(
    canonical: &Path,
    kind: WindowKind,
    name: &str,
) -> Result<(Vec<u8>, fs::Metadata), String> {
    if crate::pages_bundle_dir::is_pages_bundle_dir(canonical) {
        let max_bytes = usize::try_from(kind.max_open_bytes()).unwrap_or(usize::MAX);
        return match crate::pages_bundle_dir::read_pages_bundle_as_zip(canonical, max_bytes) {
            Ok((bytes, meta)) => {
                check_open_size(kind, bytes.len() as u64, name)?;
                Ok((bytes, meta))
            }
            Err(err) if err.kind() == std::io::ErrorKind::InvalidData => {
                Err(open_size_refusal(kind, name))
            }
            Err(err) => Err(open_failure("파일을 읽지 못했습니다", canonical, &err)),
        };
    }
    let (file, meta) = open_regular(canonical)
        .map_err(|err| open_failure("파일 정보를 읽지 못했습니다", canonical, &err))?;
    check_open_size(kind, meta.len(), name)?;
    let bytes = match read_within(file, kind.max_open_bytes(), meta.len()) {
        Ok(bytes) => bytes,
        // The file grew past the checked size while it was read.
        Err(err) if err.kind() == std::io::ErrorKind::InvalidData => {
            return Err(open_size_refusal(kind, name));
        }
        Err(err) => return Err(open_failure("파일을 읽지 못했습니다", canonical, &err)),
    };
    Ok((bytes, meta))
}

/// Reads at most `limit` bytes of `source` (`expected` is the size that was checked, for the
/// buffer). One byte more than `limit` is read to notice a file that grew since the check, which is
/// an `InvalidData` error: the read never holds more than the limit allows.
fn read_within(source: impl std::io::Read, limit: u64, expected: u64) -> std::io::Result<Vec<u8>> {
    let mut bytes = Vec::with_capacity(usize::try_from(expected.min(limit)).unwrap_or(0));
    source
        .take(limit.saturating_add(1))
        .read_to_end(&mut bytes)?;
    if bytes.len() as u64 > limit {
        return Err(std::io::ErrorKind::InvalidData.into());
    }
    Ok(bytes)
}

/// The file is read only when its size fits what the page opens of this kind (PD-177).
fn check_open_size(kind: WindowKind, size: u64, name: &str) -> Result<(), String> {
    if size == 0 || size > kind.max_open_bytes() {
        return Err(open_size_refusal(kind, name));
    }
    Ok(())
}

fn open_size_refusal(kind: WindowKind, name: &str) -> String {
    format!(
        "열 수 없는 파일 크기입니다 ({name}): 빈 파일이거나 {}MiB를 넘습니다",
        kind.max_open_bytes() / 1_048_576
    )
}

/// A user sentence naming the file; the operating system's own error text stays in the log.
fn open_failure(reason: &str, path: &Path, err: &std::io::Error) -> String {
    eprintln!("open: {reason} ({}): {err}", display_name(path));
    format!("{reason} ({})", display_name(path))
}

/// A document window exists now, so a start window with nothing in it has done its job (the page
/// closes its own start window after the opens it starts; this covers the ones Rust starts).
fn close_empty_start_windows(app: &AppHandle) {
    let state = app.state::<AppWindows>();
    let labels = locked(&state.registry).empty_start_labels();
    if labels.is_empty() {
        return;
    }
    {
        let mut suppressed = locked(&state.suppressed_reveals);
        for label in &labels {
            suppressed.insert(label.clone());
        }
    }
    for window in labels
        .iter()
        .filter_map(|label| app.get_webview_window(label))
    {
        let _ = window.close();
    }
}

/// A document saved under a new path belongs to that path from now on (re-opening focuses it).
pub fn note_saved_path(
    app: &AppHandle,
    label: &str,
    path: &Path,
    fingerprint: Option<Fingerprint>,
) {
    let state = app.state::<AppWindows>();
    if let Some(shown) = state.finish_dialog_save(label, path, fingerprint, true) {
        state.remember(app, &shown);
        crate::os_recent::note_recent_document(app, &shown);
    }
}

/// The file this window's document came from (or was last saved to), if any. Rust-internal.
pub fn tracked_file(app: &AppHandle, label: &str) -> Option<TrackedFile> {
    locked(&app.state::<AppWindows>().files).get(label)
}

/// After an in-place write: the file now looks like this, so the next save compares against it.
/// Without a fingerprint the old one stays, so the next save asks instead of assuming.
pub fn note_written(app: &AppHandle, label: &str, fingerprint: Option<Fingerprint>) {
    if let Some(fingerprint) = fingerprint {
        let state = app.state::<AppWindows>();
        let members = locked(&state.registry).shared_group_members(label);
        if members.is_empty() {
            locked(&state.files).set_fingerprint(label, fingerprint);
        } else {
            locked(&state.files).set_fingerprint_for_labels(&members, fingerprint);
        }
    }
}

/// Opens each file in its own window and tells the user about every one that failed.
fn open_files(app: &AppHandle, files: &[PathBuf]) -> bool {
    open_files_with_token(app, files, None)
}

fn open_files_with_token(
    app: &AppHandle,
    files: &[PathBuf],
    activation_token: Option<&str>,
) -> bool {
    route_launch_files(
        files,
        |path| open_path_with_token(app, path, activation_token),
        |message| report_open_failure(app, message),
    )
}

/// Files named on the command line each open in their own window. Returns whether any did.
pub fn open_startup_files(app: &AppHandle, args: impl Iterator<Item = impl Into<PathBuf>>) -> bool {
    open_files(app, &launch_files(args))
}

/// Opens the files Finder handed to the app (macOS) through the same queue as every other launch.
#[cfg(target_os = "macos")]
pub fn open_urls(app: &AppHandle, urls: Vec<tauri::Url>) {
    let app = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        open_files(&app, &file_url_paths(&urls));
    });
}

/// A second launch (file association, shell "open with", taskbar) is handed to this running process:
/// its files open through the same queue as the start window, or the window that has a file
/// already comes to the front. Without files, the existing window is simply focused.
pub fn handle_second_instance(app: &AppHandle, msg: crate::single_instance::LaunchMessage) {
    let app = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let cwd = msg.cwd.as_deref().map(PathBuf::from);
        let files = second_instance_files_in(msg.args, cwd.as_deref());
        let handled = open_files_with_token(&app, &files, msg.activation_token.as_deref());
        if !handled && files.is_empty() {
            focus::focus_existing_window(&app, msg.activation_token);
        }
    });
}

fn parse_document_kind(kind: &str) -> Result<WindowKind, WindowError> {
    match WindowKind::parse(kind) {
        Some(WindowKind::Start) | None => Err(WindowError::new(format!(
            "알 수 없는 문서 종류입니다: {kind}"
        ))),
        Some(parsed) => Ok(parsed),
    }
}

#[tauri::command]
pub async fn open_document_window(
    _caller: ShellCaller,
    app: AppHandle,
    window: WebviewWindow,
    kind: String,
    recover: Option<String>,
    shared_group: Option<String>,
) -> Result<OpenOutcome, WindowError> {
    let kind = parse_document_kind(&kind)?;
    let validated_recover = recover
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(crate::recovery::validate_recovery_id)
        .transpose()
        .map_err(WindowError::new)?;
    let validated_shared = shared_group
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| {
            if is_shared_group_id(s) {
                Ok(s)
            } else {
                Err("올바르지 않은 공유 문서 식별자입니다.".to_string())
            }
        })
        .transpose()
        .map_err(WindowError::new)?;
    match (validated_recover.as_deref(), validated_shared) {
        (None, None) => create_new_window(&app, kind),
        (recover_id, shared) => create_new_window_with_options(
            &app,
            kind,
            recover_id,
            shared,
            shared.map(|_| window.label()),
        ),
    }
    .map_err(WindowError::new)?;
    Ok(OpenOutcome::OPENED)
}

/// Lays out the open document windows in the current monitor's work area: `tile` (모두 정렬) fills a
/// grid, `side-by-side` (나란히 보기) gives every window a column. Returns how many windows were
/// placed; `side-by-side` with fewer than two document windows places none.
#[tauri::command]
pub async fn arrange_document_windows(
    _caller: ShellCaller,
    app: AppHandle,
    window: WebviewWindow,
    mode: String,
    window_ids: Option<Vec<String>>,
) -> Result<usize, WindowError> {
    let raw_mode = mode.trim();
    if raw_mode == "minimize-all" {
        let labels: Vec<String> = {
            let state = app.state::<AppWindows>();
            let registry = locked(&state.registry);
            registry
                .document_labels()
                .into_iter()
                .filter(|label| app.get_webview_window(label).is_some())
                .collect()
        };
        for label in &labels {
            if let Some(target) = app.get_webview_window(label) {
                let _ = target.minimize();
            }
        }
        return Ok(labels.len());
    }
    let mode = match raw_mode {
        "tile" => ArrangeMode::Tile,
        "side-by-side" => ArrangeMode::SideBySide,
        "cascade" => ArrangeMode::Cascade,
        "horizontal" => ArrangeMode::Horizontal,
        "vertical" => ArrangeMode::Vertical,
        _ => return Err(WindowError::new("알 수 없는 창 정렬 방식입니다.")),
    };
    let work = window_logical_work_area(&window)
        .ok_or_else(|| WindowError::new("화면 작업 영역을 확인하지 못했습니다."))?;
    let labels: Vec<String> = {
        let state = app.state::<AppWindows>();
        let registry = locked(&state.registry);
        let document_labels = registry.document_labels();
        match window_ids {
            Some(selected) => {
                if selected.is_empty() || selected.len() > MAX_OPEN_WINDOWS {
                    return Err(WindowError::new("정렬할 문서 창을 확인하지 못했습니다."));
                }
                let mut unique = Vec::with_capacity(selected.len());
                for raw in selected {
                    let label = raw.trim().to_string();
                    if !crate::windows::is_window_label(&label)
                        || !document_labels.iter().any(|known| known == &label)
                    {
                        return Err(WindowError::new("정렬할 문서 창을 찾을 수 없습니다."));
                    }
                    if !unique.contains(&label) {
                        unique.push(label);
                    }
                }
                unique
                    .into_iter()
                    .filter(|label| app.get_webview_window(label).is_some())
                    .collect()
            }
            None => document_labels
                .into_iter()
                .filter(|label| app.get_webview_window(label).is_some())
                .collect(),
        }
    };
    let rects = arrange_rects(
        ((work.origin.0, work.origin.1), (work.size.0, work.size.1)),
        labels.len(),
        mode,
    );
    for (label, ((x, y), (width, height))) in labels.iter().zip(rects) {
        let Some(target) = app.get_webview_window(label) else {
            continue;
        };
        if target.is_maximized().unwrap_or(false) {
            let _ = target.unmaximize();
        }
        if target.is_minimized().unwrap_or(false) {
            let _ = target.unminimize();
        }
        let _ = target.set_position(LogicalPosition::new(x, y));
        let _ = target.set_size(LogicalSize::new(width, height));
        let _ = target.show();
    }
    Ok(labels.len())
}

/// Lists the open document windows (opaque window id, display title, active flag) for `보기 ▸ 창 전환`.
#[tauri::command]
pub async fn list_document_windows(
    _caller: ShellCaller,
    app: AppHandle,
    window: WebviewWindow,
) -> Result<Vec<crate::windows::DocumentWindowInfo>, WindowError> {
    let state = app.state::<AppWindows>();
    let mut items: Vec<crate::windows::DocumentWindowInfo> = locked(&state.registry)
        .document_windows(window.label())
        .into_iter()
        .filter(|entry| app.get_webview_window(&entry.id).is_some())
        .collect();
    let files = locked(&state.files);
    for item in &mut items {
        item.path = files
            .get(&item.id)
            .map(|tracked| tracked.shown.to_string_lossy().into_owned());
    }
    Ok(items)
}

/// One outcome of `[창 목록]` batch save: the opaque window id and whether that page finished its
/// ordinary save flow without cancelling or failing (PD-1152).
#[derive(Debug, Serialize, PartialEq, Eq)]
pub struct WindowSaveResult {
    pub id: String,
    pub saved: bool,
}

/// Runs each selected window's ordinary save flow one after another. A failure or cancel never
/// blocks the other windows; the page sees only which opaque ids saved (never a path).
#[tauri::command]
pub async fn save_document_windows(
    _caller: ShellCaller,
    app: AppHandle,
    window_ids: Vec<String>,
) -> Result<Vec<WindowSaveResult>, WindowError> {
    if window_ids.is_empty() || window_ids.len() > MAX_OPEN_WINDOWS {
        return Err(WindowError::new("저장할 문서 창을 확인하지 못했습니다."));
    }
    let mut selected: Vec<String> = Vec::with_capacity(window_ids.len());
    for raw in window_ids {
        let label = raw.trim().to_string();
        if !crate::windows::is_window_label(&label) {
            return Err(WindowError::new("올바르지 않은 창 식별자입니다."));
        }
        if !selected.contains(&label) {
            selected.push(label);
        }
    }
    let known = {
        let state = app.state::<AppWindows>();
        let registry = locked(&state.registry);
        let labels = registry.document_labels();
        selected
            .iter()
            .all(|label| labels.iter().any(|known| known == label))
    };
    if !known {
        return Err(WindowError::new("저장할 문서 창을 찾을 수 없습니다."));
    }
    let mut results = Vec::with_capacity(selected.len());
    for id in selected {
        let Some(target) = app.get_webview_window(&id) else {
            results.push(WindowSaveResult { id, saved: false });
            continue;
        };
        let state = app.state::<AppWindows>();
        let token = state.next_save_token();
        let (tx, rx) = mpsc::channel();
        locked(&state.saves).insert(
            token.clone(),
            PendingSave {
                window_label: id.clone(),
                outcome: tx,
            },
        );
        let script = format!("{prefix}\"{token}\");", prefix = SAVE_REQUEST_SCRIPT_PREFIX);
        if target.eval(&script).is_err() {
            locked(&state.saves).remove(&token);
            results.push(WindowSaveResult { id, saved: false });
            continue;
        }
        let saved = tauri::async_runtime::spawn_blocking(move || {
            rx.recv_timeout(SAVE_REQUEST_TIMEOUT).unwrap_or(false)
        })
        .await
        .unwrap_or(false);
        locked(&state.saves).remove(&token);
        results.push(WindowSaveResult { id, saved });
    }
    Ok(results)
}

/// Receives the outcome of one `[창 목록]` save request from the window that ran it. The token is
/// single-use, bound to that window, and a wrong caller or unknown token is ignored (Fail-Closed).
#[tauri::command]
pub async fn report_window_save_result(
    _caller: ShellCaller,
    app: AppHandle,
    window: WebviewWindow,
    token: String,
    saved: bool,
) -> Result<bool, WindowError> {
    let token = token.trim();
    if token.is_empty()
        || token.len() > 64
        || !token
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
    {
        return Err(WindowError::new("올바르지 않은 저장 요청입니다."));
    }
    let pending = {
        let state = app.state::<AppWindows>();
        let mut saves = locked(&state.saves);
        match saves.get(token) {
            Some(entry) if entry.window_label == window.label() => saves.remove(token),
            _ => None,
        }
    };
    let Some(pending) = pending else {
        return Ok(false);
    };
    let _ = pending.outcome.send(saved);
    Ok(true)
}

/// Raises and focuses one open document window selected from `보기 ▸ 창 전환` (Fail-Closed).
#[tauri::command]
pub async fn focus_document_window(
    _caller: ShellCaller,
    app: AppHandle,
    window_id: String,
) -> Result<bool, WindowError> {
    let id = window_id.trim();
    if !crate::windows::is_window_label(id) {
        return Err(WindowError::new("올바르지 않은 창 식별자입니다."));
    }
    let allowed = {
        let state = app.state::<AppWindows>();
        let registry = locked(&state.registry);
        registry.document_labels().iter().any(|label| label == id)
    };
    if !allowed {
        return Err(WindowError::new("전환할 문서 창을 찾을 수 없습니다."));
    }
    let Some(target) = app.get_webview_window(id) else {
        return Err(WindowError::new("전환할 문서 창이 닫혔습니다."));
    };
    focus::raise(&target);
    Ok(true)
}

/// Extensions shown in the native file-open dialog (must match `WindowKind::for_extension`).
pub(crate) const OPEN_DIALOG_EXTENSIONS: &[&str] = &[
    "docx", "dotx", "doc", "odt", "rtf", "md", "markdown", "txt", "pages", "template", "hwp",
    "hwpx", "hwt", "hwtx", "xlsx", "xls", "ods", "csv", "tsv", "pptx", "ppt", "ppsx", "odp",
    "eobase", "eoboard", "pdf",
];

/// Shows the native open dialog, reads the chosen file in Rust and opens it in a new window. The
/// page learns only whether a window was opened, focused, or the dialog was cancelled.
#[tauri::command]
pub async fn open_file_in_new_window(
    _caller: ShellCaller,
    app: AppHandle,
    window: WebviewWindow,
) -> Result<OpenOutcome, WindowError> {
    let (tx, rx) = std::sync::mpsc::channel();
    app.dialog()
        .file()
        .set_parent(&window)
        .set_title("문서 열기")
        .add_filter("문서", OPEN_DIALOG_EXTENSIONS)
        .pick_file(move |picked| {
            let _ = tx.send(picked);
        });
    let picked = tauri::async_runtime::spawn_blocking(move || rx.recv().ok().flatten())
        .await
        .map_err(|err| {
            eprintln!("open: dialog task failed: {err}");
            WindowError::new("열기 대화상자를 열지 못했습니다.")
        })?;
    let Some(picked) = picked else {
        return Ok(OpenOutcome::CANCELLED);
    };
    let path = picked.into_path().map_err(|err| {
        eprintln!("open: chosen path failed: {err}");
        WindowError::new("선택한 파일을 확인할 수 없습니다.")
    })?;
    let handle = app.clone();
    tauri::async_runtime::spawn_blocking(move || open_path(&handle, &path))
        .await
        .map_err(|err| {
            eprintln!("open: open task failed: {err}");
            WindowError::new("파일을 열지 못했습니다.")
        })?
        .map_err(WindowError::new)
}

/// The bytes and display name queued for this window, once; `null` when nothing is pending.
/// The queue handoff and the Base64 encoding of the document run off the command thread.
#[tauri::command]
pub async fn take_pending_open(
    _caller: ShellCaller,
    app: AppHandle,
    window: WebviewWindow,
) -> Option<PendingOpenView> {
    if !is_window_label(window.label()) {
        return None;
    }
    let label = window.label().to_string();
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppWindows>();
        let taken = locked(&state.pending).take(&label);
        taken.map(|open| PendingOpenView::from_pending(&open))
    })
    .await
    .unwrap_or_else(|err| {
        eprintln!("open: pending open task failed: {err}");
        None
    })
}

/// The page could not show the file this window was opened for (too large for its kind, damaged,
/// a password asked for and not given): the shell forgets the file, so a save from the empty
/// window asks where to write instead of replacing the original, and the file can be opened again.
/// The file is named only by the window; `keep_recent` is set when the file was shown as a
/// template copy or text-only open, whose recent entry stays.
#[tauri::command]
pub fn abandon_tracked_open(
    _caller: ShellCaller,
    app: AppHandle,
    window: WebviewWindow,
    keep_recent: Option<bool>,
) {
    let removed = app
        .state::<AppWindows>()
        .abandon_open_keeping_recent(window.label(), keep_recent == Some(true));
    if removed {
        crate::recent::notify_changed(&app);
    }
}

#[tauri::command]
pub fn report_window_state(
    _caller: ShellCaller,
    app: AppHandle,
    window: WebviewWindow,
    name: String,
    dirty: bool,
) {
    if !is_window_label(window.label()) {
        return;
    }
    let state = app.state::<AppWindows>();
    let titles = locked(&state.registry).set_state_for_group(window.label(), &name, dirty);
    apply_native_titles(&app, &titles);
}

/// The page's close prompt ended with the window staying open (cancel, or the save failed): the
/// window asks again on the next close request, and a running menu quit stops.
#[tauri::command]
pub fn end_close_prompt(_caller: ShellCaller, app: AppHandle, window: WebviewWindow) {
    locked(&app.state::<AppWindows>().registry).end_close_prompt(window.label());
    crate::app_quit::cancel_quit(&app);
}

/// The page confirms that its save prompt is on screen. Until then a second close request is
/// treated as coming from a hung page and closes the window (`CLOSE_ACK_TIMEOUT`, PD-113). The page
/// sends it again whenever the shell asks while its prompt is open.
#[tauri::command]
pub fn ack_close_prompt(_caller: ShellCaller, app: AppHandle, window: WebviewWindow) {
    locked(&app.state::<AppWindows>().registry).ack_close_prompt(window.label());
}

/// Brings a window to the front and asks it to close, which runs its own close confirmation. A
/// window already showing its save prompt only stays in front (`CloseRequested` keeps the prompt);
/// one whose page never showed it closes after the timeout. Returns false when the window could
/// not be asked.
pub fn raise_and_close(window: &WebviewWindow) -> bool {
    focus::raise(window);
    window.close().is_ok()
}

/// Destroys the calling window without another close request (the page already asked the user).
#[tauri::command]
pub fn close_current_window(_caller: ShellCaller, window: WebviewWindow) {
    hand_over_shutdown_block(window.app_handle(), window.label());
    let _ = window.destroy();
}

/// A window that is about to be destroyed hands the shutdown block it may carry to another window
/// first, so that a logoff over unsaved documents is held without a gap (Windows, PD-191).
fn hand_over_shutdown_block(app: &AppHandle, label: &str) {
    #[cfg(windows)]
    crate::session_end_windows::rehome_block(app, label);
    #[cfg(not(windows))]
    let _ = (app, label);
}

#[tauri::command]
pub async fn list_recent_documents(
    _caller: ShellCaller,
    app: AppHandle,
) -> Vec<crate::recent::RecentView> {
    tauri::async_runtime::spawn_blocking(move || {
        let recent = locked(&app.state::<AppWindows>().recents).clone();
        recent.views()
    })
    .await
    .unwrap_or_else(|err| {
        eprintln!("recent: list task failed: {err}");
        Vec::new()
    })
}

#[tauri::command]
pub fn clear_recent_documents(_caller: ShellCaller, app: AppHandle) -> Result<(), WindowError> {
    app.state::<AppWindows>().clear_recents().map_err(|err| {
        eprintln!("recent: clear failed: {err}");
        WindowError::new("최근 문서를 지우지 못했습니다.")
    })?;
    crate::recent::notify_changed(&app);
    Ok(())
}

#[tauri::command]
pub async fn open_recent_document(
    _caller: ShellCaller,
    app: AppHandle,
    id: String,
) -> Result<OpenOutcome, WindowError> {
    let path = locked(&app.state::<AppWindows>().recents)
        .path_for(&id)
        .ok_or_else(|| WindowError::new("최근 문서 목록에 없는 항목입니다."))?;
    let handle = app.clone();
    let result = tauri::async_runtime::spawn_blocking(move || open_path(&handle, &path))
        .await
        .map_err(|err| {
            eprintln!("open: recent open task failed: {err}");
            WindowError::new("파일을 열지 못했습니다.")
        })?;
    result.map_err(WindowError::new)
}

#[cfg(test)]
pub use launch::second_instance_files;
#[cfg(test)]
mod tests;

#[cfg(test)]
mod boot_flash_tests {
    use super::*;

    #[test]
    fn initial_window_title_matches_kind_and_opened_filename() {
        assert_eq!(
            initial_window_title(WindowKind::Start, None),
            "ConsorsOffice"
        );
        assert_eq!(
            initial_window_title(WindowKind::Start, Some("ignored.docx")),
            "ConsorsOffice"
        );
        assert_eq!(
            initial_window_title(WindowKind::Doc, None),
            "제목 없음 — ConsorsOffice"
        );
        assert_eq!(
            initial_window_title(WindowKind::Doc, Some("")),
            "제목 없음 — ConsorsOffice"
        );
        assert_eq!(
            initial_window_title(WindowKind::Doc, Some("   ")),
            "제목 없음 — ConsorsOffice"
        );
        assert_eq!(
            initial_window_title(WindowKind::Doc, Some("보고서.docx")),
            "보고서.docx — ConsorsOffice"
        );
        assert_eq!(
            initial_window_title(WindowKind::Hwp, Some("공문.hwpx")),
            "공문.hwpx — ConsorsOffice"
        );
        assert_eq!(
            initial_window_title(WindowKind::Sheet, Some("예산.xlsx")),
            "예산.xlsx — ConsorsOffice"
        );
        assert_eq!(
            initial_window_title(WindowKind::Pages, Some("안내문.pages")),
            "안내문.pages — ConsorsOffice"
        );
    }

    #[test]
    fn window_background_color_matches_tokens_css_light_and_dark() {
        let tokens = include_str!("../../consorsoffice-app/ui/tokens.css");
        let parse_hex = |hex: &str| -> Color {
            let h = hex.trim().trim_start_matches('#');
            assert_eq!(h.len(), 6, "expected 6-digit hex color, got {hex}");
            let r = u8::from_str_radix(&h[0..2], 16).unwrap();
            let g = u8::from_str_radix(&h[2..4], 16).unwrap();
            let b = u8::from_str_radix(&h[4..6], 16).unwrap();
            Color(r, g, b, 0xff)
        };
        let mut ui_bgs = tokens.lines().filter_map(|line| {
            let trimmed = line.trim();
            let rest = trimmed.strip_prefix("--ui-bg:")?;
            let value = rest.split(';').next()?.trim();
            value.starts_with('#').then(|| parse_hex(value))
        });
        let light_token = ui_bgs.next().expect("light --ui-bg in tokens.css");
        let dark_token = ui_bgs.next().expect("dark --ui-bg in tokens.css");
        assert_eq!(window_background_color_for_dark_mode(false), light_token);
        assert_eq!(window_background_color_for_dark_mode(true), dark_token);
        let default_bg = default_window_background_color();
        assert!(default_bg == LIGHT_WINDOW_BG || default_bg == DARK_WINDOW_BG);
    }

    #[test]
    fn deferred_reveal_guard_requires_unrevealed_alive_and_hidden() {
        assert!(should_reveal_window(false, true, false));
        assert!(!should_reveal_window(true, true, false));
        assert!(!should_reveal_window(false, false, false));
        assert!(!should_reveal_window(false, true, true));
        assert!(!should_reveal_window(true, false, true));
    }

    #[test]
    fn build_window_wires_background_deferred_reveal_failsafe_and_smoke_bypass() {
        let src = include_str!("window_commands.rs")
            .split("#[cfg(test)]")
            .next()
            .unwrap();
        let build = &src[src.find("fn build_window(").unwrap()..];
        let build = &build[..build.find("\nfn page_load_ends_close_prompt(").unwrap()];
        for required in [
            "let smoke_mode = app.try_state::<SmokeProbe>().is_some();",
            ".visible(smoke_mode)",
            ".background_color(default_window_background_color())",
            "page_load_ends_close_prompt(&window, event);",
            "PageLoadEvent::Finished",
            "reveal_initial_window(",
            "spawn_reveal_failsafe(",
        ] {
            assert!(
                build.contains(required),
                "missing build_window invariant: {required}"
            );
        }
        assert_eq!(REVEAL_FAILSAFE_TIMEOUT, Duration::from_millis(1500));
    }
}
