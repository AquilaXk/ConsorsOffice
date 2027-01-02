//! Stateful native `hwp2x` editing sessions (`command: "hwp_session"`).
//!
//! Mirrors `sheet_session.rs` ownership and resource bounds while isolating every recursive
//! `hwp2x::EditorSession` parse/layout/render/mutation call on a persistent 2-thread 32 MiB-stack
//! worker pool guarded by `std::panic::catch_unwind`.
//!
//! Security & isolation invariants:
//! - Bounded registry: `MAX_SESSIONS = 16`, `IDLE_TTL = 30 min`, `MAX_INPUT_BYTES = 64 MiB`,
//!   `MAX_TOTAL_BYTES = 512 MiB` with LRU eviction.
//! - 128-bit random hex `sessionId` pinned to `owner` (`window.label()` in Tauri, `""` in
//!   `--serve`); `close_hwp_sessions_of(owner)` releases all sessions on window close.
//! - Each entry owns `Arc<Mutex<Option<HwpEditorSession>>>`. Before running an op inside
//!   `catch_unwind`, the session is `.take()`n out of the mutex; on panic the session drops
//!   immediately (zeroing any stored save password) and the mutex stays unlocked with `None`,
//!   returning `{"ok":false,"expired":true,"error":"engine trap recovered"}` while the worker
//!   thread remains healthy.
//! - Passwords are held only in `ZeroizingSecret` inside native Rust memory and are never echoed
//!   in responses, errors, or logs.

use std::collections::HashMap;
use std::panic::{catch_unwind, AssertUnwindSafe};
use std::sync::mpsc::{self, SyncSender};
use std::sync::{Arc, Mutex, MutexGuard, OnceLock, PoisonError};
use std::thread;
use std::time::{Duration, Instant};

use consorsoffice_formats::hwp_engine::{
    decode_bounded_base64, encode_standard_base64, map_session_command_error,
    parse_table_page_break_value, register_session_host_font, render_equation_preview_svg,
    verify_hwp_bytes, HeaderFooterKind, HwpCaretQuery, HwpCellPathStep, HwpCreateTableRequest,
    HwpEditorSession, HwpEnhancedOutlineItem, HwpHeaderFooterRef, HwpMemoShape, HwpNoteRef,
    HwpParagraphCursorRequest, HwpSecurityLevel, HwpSetTablePropertiesRequest, HwpTablePageBreak,
    HwpTableRowPatch, HwpTableRowsPatchRequest, HwpTableRowsReadRequest, ZeroizingSecret,
    MAX_DIRECT_READ_BYTES, MAX_DIRECT_READ_PARAGRAPHS, MAX_ENHANCED_OUTLINE_BYTES,
    MAX_ENHANCED_OUTLINE_ITEMS, MAX_HWP_SESSION_BASE64_LEN, MAX_HWP_SESSION_FONT_BASE64_LEN,
    MAX_HWP_SESSION_FONT_BYTES, MAX_HWP_SESSION_INPUT_BYTES, MAX_TABLE_READ_BYTES,
    MAX_TABLE_READ_ROWS,
};
use consorsoffice_formats::ConsorsOfficeError;
use serde_json::{json, Map, Value};

/// Registry bounds for process-wide native HWP sessions.
#[derive(Debug, Clone, Copy)]
pub(crate) struct Limits {
    pub max_sessions: usize,
    pub max_total_bytes: usize,
    pub idle_ttl: Duration,
}

pub(crate) const LIMITS: Limits = Limits {
    max_sessions: 16,
    max_total_bytes: 512 * 1024 * 1024,
    idle_ttl: Duration::from_secs(30 * 60),
};

const WORKER_POOL_THREADS: usize = 2;
const WORKER_STACK_BYTES: usize = 32 * 1024 * 1024;
const WORKER_QUEUE_CAP: usize = 64;
const DEFAULT_INITIAL_LAYER_TREES: usize = 4;

const EXPIRED_JSON: &str = r#"{"ok":false,"expired":true,"error":"session expired"}"#;
const TRAP_RECOVERED_JSON: &str = r#"{"ok":false,"expired":true,"error":"engine trap recovered"}"#;

type BoxedJob = Box<dyn FnOnce() + Send + 'static>;

/// Persistent 2-thread 32 MiB-stack worker pool for recursive `hwp2x` operations.
struct HwpWorkerPool {
    tx: SyncSender<BoxedJob>,
}

impl HwpWorkerPool {
    fn new() -> Self {
        let (tx, rx) = mpsc::sync_channel::<BoxedJob>(WORKER_QUEUE_CAP);
        let shared_rx = Arc::new(Mutex::new(rx));
        for idx in 0..WORKER_POOL_THREADS {
            let rx_clone = Arc::clone(&shared_rx);
            let builder = thread::Builder::new()
                .name(format!("hwp-session-worker-{idx}"))
                .stack_size(WORKER_STACK_BYTES);
            let spawn_res = builder.spawn(move || loop {
                let next = {
                    let guard = rx_clone.lock().unwrap_or_else(PoisonError::into_inner);
                    guard.recv()
                };
                match next {
                    Ok(job) => {
                        let _ = catch_unwind(AssertUnwindSafe(job));
                    }
                    Err(_) => break,
                }
            });
            if let Err(err) = spawn_res {
                eprintln!("hwp_session: worker thread {idx} spawn failed: {err}");
            }
        }
        Self { tx }
    }

    fn run<T: Send + 'static>(&self, work: impl FnOnce() -> T + Send + 'static) -> Result<T, ()> {
        let (reply_tx, reply_rx) = mpsc::sync_channel::<Result<T, ()>>(1);
        let job: BoxedJob = Box::new(move || {
            let outcome = catch_unwind(AssertUnwindSafe(work)).map_err(|_| ());
            let _ = reply_tx.send(outcome);
        });
        if self.tx.send(job).is_err() {
            return Err(());
        }
        reply_rx.recv().unwrap_or(Err(()))
    }
}

fn worker_pool() -> &'static HwpWorkerPool {
    static POOL: OnceLock<HwpWorkerPool> = OnceLock::new();
    POOL.get_or_init(HwpWorkerPool::new)
}

struct Entry {
    slot: Arc<Mutex<Option<HwpEditorSession>>>,
    owner: String,
    last_used: Instant,
    bytes: usize,
}

#[derive(Default)]
struct Inner {
    sessions: HashMap<String, Entry>,
    counter: u64,
}

pub(crate) struct Registry {
    limits: Limits,
    inner: Mutex<Inner>,
}

fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(PoisonError::into_inner)
}

fn fresh_session_id(counter: u64) -> String {
    let mut random_bytes = [0u8; 16];
    if getrandom::fill(&mut random_bytes).is_ok() {
        let hi = u64::from_be_bytes([
            random_bytes[0],
            random_bytes[1],
            random_bytes[2],
            random_bytes[3],
            random_bytes[4],
            random_bytes[5],
            random_bytes[6],
            random_bytes[7],
        ]);
        let lo = u64::from_be_bytes([
            random_bytes[8],
            random_bytes[9],
            random_bytes[10],
            random_bytes[11],
            random_bytes[12],
            random_bytes[13],
            random_bytes[14],
            random_bytes[15],
        ]);
        return format!("hs{hi:016x}{lo:016x}");
    }
    use std::hash::{BuildHasher, RandomState};
    let hi = RandomState::new().hash_one(counter);
    let lo = RandomState::new().hash_one(hi ^ counter.rotate_left(32));
    format!("hs{hi:016x}{lo:016x}")
}

enum SessionExec<T> {
    Done { value: T, bytes: usize },
    Expired,
    TrapRecovered,
}

impl Registry {
    pub(crate) fn new(limits: Limits) -> Self {
        Self {
            limits,
            inner: Mutex::new(Inner::default()),
        }
    }

    fn drop_idle(&self, inner: &mut Inner, now: Instant) {
        let ttl = self.limits.idle_ttl;
        inner
            .sessions
            .retain(|_, entry| now.saturating_duration_since(entry.last_used) < ttl);
    }

    fn evict_oldest(inner: &mut Inner, except: Option<&str>) -> bool {
        let oldest = inner
            .sessions
            .iter()
            .filter(|(id, _)| Some(id.as_str()) != except)
            .min_by_key(|(_, entry)| entry.last_used)
            .map(|(id, _)| id.clone());
        oldest.is_some_and(|id| inner.sessions.remove(&id).is_some())
    }

    fn reserve_total_locked(
        &self,
        inner: &mut Inner,
        except: Option<&str>,
        projected_bytes: usize,
    ) -> bool {
        loop {
            let existing: usize = inner
                .sessions
                .iter()
                .filter(|(id, _)| Some(id.as_str()) != except)
                .map(|(_, entry)| entry.bytes)
                .fold(0usize, usize::saturating_add);
            if existing.saturating_add(projected_bytes) <= self.limits.max_total_bytes {
                return true;
            }
            if !Self::evict_oldest(inner, except) {
                return false;
            }
        }
    }

    pub(crate) fn insert(
        &self,
        session: HwpEditorSession,
        owner: &str,
        now: Instant,
    ) -> Result<String, ConsorsOfficeError> {
        let bytes = session.estimated_bytes();
        if bytes > self.limits.max_total_bytes {
            return Err(ConsorsOfficeError::ResourceBudgetExceeded(
                "HWP 세션 메모리 한도를 초과했습니다.".to_string(),
            ));
        }
        let mut inner = lock(&self.inner);
        self.drop_idle(&mut inner, now);
        while inner.sessions.len() >= self.limits.max_sessions {
            if !Self::evict_oldest(&mut inner, None) {
                break;
            }
        }
        if !self.reserve_total_locked(&mut inner, None, bytes) {
            return Err(ConsorsOfficeError::ResourceBudgetExceeded(
                "전역 HWP 세션 메모리 한도를 초과했습니다.".to_string(),
            ));
        }
        inner.counter = inner.counter.saturating_add(1);
        let mut id = fresh_session_id(inner.counter);
        while inner.sessions.contains_key(&id) {
            inner.counter = inner.counter.saturating_add(1);
            id = fresh_session_id(inner.counter);
        }
        inner.sessions.insert(
            id.clone(),
            Entry {
                slot: Arc::new(Mutex::new(Some(session))),
                owner: owner.to_string(),
                last_used: now,
                bytes,
            },
        );
        Ok(id)
    }

    fn checkout(
        &self,
        id: &str,
        owner: &str,
        now: Instant,
    ) -> Option<Arc<Mutex<Option<HwpEditorSession>>>> {
        let mut inner = lock(&self.inner);
        self.drop_idle(&mut inner, now);
        let entry = inner.sessions.get_mut(id).filter(|e| e.owner == owner)?;
        entry.last_used = now;
        Some(Arc::clone(&entry.slot))
    }

    fn remove_session(&self, id: &str) {
        lock(&self.inner).sessions.remove(id);
    }

    fn record_bytes(&self, id: &str, bytes: usize) {
        let mut inner = lock(&self.inner);
        if let Some(entry) = inner.sessions.get_mut(id) {
            entry.bytes = bytes;
        }
        // Evict only OTHER idle/LRU sessions to stay within max_total_bytes; NEVER silently
        // delete the active session `id` after its call already returned Ok(...).
        let _ = self.reserve_total_locked(&mut inner, Some(id), bytes);
    }

    pub(crate) fn close(&self, id: &str, owner: &str) -> bool {
        let mut inner = lock(&self.inner);
        if inner.sessions.get(id).is_some_and(|e| e.owner == owner) {
            inner.sessions.remove(id);
            true
        } else {
            false
        }
    }

    pub(crate) fn close_owner(&self, owner: &str) -> usize {
        let mut inner = lock(&self.inner);
        let before = inner.sessions.len();
        inner.sessions.retain(|_, e| e.owner != owner);
        before - inner.sessions.len()
    }

    /// Executes `work` on the 32 MiB-stack worker pool with `.take()` + `catch_unwind` recovery.
    pub(crate) fn exec_on_pool<T: Send + 'static>(
        &self,
        id: &str,
        owner: &str,
        now: Instant,
        work: impl FnOnce(&mut HwpEditorSession) -> T + Send + 'static,
    ) -> Result<T, &'static str> {
        let Some(slot) = self.checkout(id, owner, now) else {
            return Err(EXPIRED_JSON);
        };
        let pool_res = worker_pool().run(move || {
            let mut guard = match slot.lock() {
                Ok(g) => g,
                Err(poisoned) => {
                    let mut g = poisoned.into_inner();
                    let _ = g.take();
                    return SessionExec::TrapRecovered;
                }
            };
            let Some(mut session) = guard.take() else {
                return SessionExec::Expired;
            };
            match catch_unwind(AssertUnwindSafe(move || {
                let value = work(&mut session);
                let bytes = session.refresh_estimated_bytes();
                (session, value, bytes)
            })) {
                Ok((session, value, bytes)) => {
                    *guard = Some(session);
                    SessionExec::Done { value, bytes }
                }
                Err(_) => {
                    // `session` dropped during unwind (zeroing any password); slot stays `None`.
                    SessionExec::TrapRecovered
                }
            }
        });
        match pool_res {
            Ok(SessionExec::Done { value, bytes }) => {
                self.record_bytes(id, bytes);
                Ok(value)
            }
            Ok(SessionExec::Expired) => {
                self.remove_session(id);
                Err(EXPIRED_JSON)
            }
            Ok(SessionExec::TrapRecovered) | Err(()) => {
                self.remove_session(id);
                Err(TRAP_RECOVERED_JSON)
            }
        }
    }

    #[cfg(test)]
    pub(crate) fn len(&self) -> usize {
        lock(&self.inner).sessions.len()
    }
}

pub(crate) fn registry() -> &'static Registry {
    static REGISTRY: OnceLock<Registry> = OnceLock::new();
    REGISTRY.get_or_init(|| Registry::new(LIMITS))
}

/// Closes every HWP session owned by `owner` (a desktop window label); returns how many.
pub fn close_hwp_sessions_of(owner: &str) -> usize {
    registry().close_owner(owner)
}

/// Entry point for `ConsorsOfficeIpcRouter` command `"hwp_session"`.
pub(crate) fn dispatch(payload: &str, owner: &str) -> Result<String, ConsorsOfficeError> {
    dispatch_with_registry(registry(), payload, owner, Instant::now())
}

pub(crate) fn dispatch_with_registry(
    reg: &Registry,
    payload: &str,
    owner: &str,
    now: Instant,
) -> Result<String, ConsorsOfficeError> {
    let trimmed = payload.strip_prefix('\u{FEFF}').unwrap_or(payload).trim();
    let root: Value = serde_json::from_str(trimmed).map_err(|err| {
        eprintln!("hwp_session json parse error: {err}");
        ConsorsOfficeError::InvalidArgument("HWP 요청 형식이 올바르지 않습니다.".to_string())
    })?;
    let mut obj = match root {
        Value::Object(map) => map,
        _ => {
            return Err(ConsorsOfficeError::InvalidArgument(
                "HWP 세션 페이로드 루트는 JSON 객체여야 합니다.".to_string(),
            ));
        }
    };
    let op = obj
        .get("op")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| {
            ConsorsOfficeError::InvalidArgument("JSON 'op' 필드가 필요합니다.".to_string())
        })?
        .to_string();

    match op.as_str() {
        "createBlank" => Ok(handle_create_blank(reg, &mut obj, owner, now)),
        "createSample" => Ok(handle_create_sample(reg, &mut obj, owner, now)),
        "openBytes" => Ok(handle_open_bytes(reg, &mut obj, owner, now)),
        "close" => Ok(handle_close(reg, &obj, owner)),
        "verifyBytes" => Ok(handle_verify_bytes(&mut obj)),
        "registerHostFont" => Ok(handle_register_host_font(reg, &obj, owner, now)),
        _ => dispatch_session_op(reg, &op, &mut obj, owner, now),
    }
}

fn error_json(err: &ConsorsOfficeError) -> String {
    let code = match err {
        ConsorsOfficeError::EmptyPayload => "empty_payload",
        ConsorsOfficeError::PayloadTooLarge { .. } => "payload_too_large",
        ConsorsOfficeError::ResourceBudgetExceeded(_) => "budget_exceeded",
        ConsorsOfficeError::DecompressionBombDetected { .. } => "decompression_bomb",
        ConsorsOfficeError::SecurityViolation(_)
        | ConsorsOfficeError::XxeOrExternalEntityDetected => "security_violation",
        ConsorsOfficeError::EncryptedDocumentUnsupported(_) => "password_required",
        ConsorsOfficeError::WrongPassword => "wrong_password",
        ConsorsOfficeError::InvalidArgument(_) => "invalid_argument",
        _ => "corrupted",
    };
    let mut out = Map::new();
    out.insert("ok".to_string(), Value::Bool(false));
    out.insert("code".to_string(), Value::String(code.to_string()));
    out.insert("error".to_string(), Value::String(err.to_string()));
    if matches!(err, ConsorsOfficeError::EncryptedDocumentUnsupported(_)) {
        out.insert("passwordRequired".to_string(), Value::Bool(true));
    }
    if matches!(err, ConsorsOfficeError::WrongPassword) {
        out.insert("wrongPassword".to_string(), Value::Bool(true));
    }
    Value::Object(out).to_string()
}

fn ok_json(val: Value) -> String {
    val.to_string()
}

fn take_secret_field(obj: &mut Map<String, Value>, key: &str) -> Option<ZeroizingSecret> {
    match obj.remove(key) {
        Some(Value::String(s)) => Some(ZeroizingSecret::from_owned(s)),
        _ => None,
    }
}

fn get_str<'a>(obj: &'a Map<String, Value>, keys: &[&str]) -> Option<&'a str> {
    for &key in keys {
        if let Some(s) = obj.get(key).and_then(Value::as_str) {
            return Some(s);
        }
    }
    None
}

fn req_str<'a>(obj: &'a Map<String, Value>, keys: &[&str]) -> Result<&'a str, ConsorsOfficeError> {
    get_str(obj, keys).ok_or_else(|| {
        ConsorsOfficeError::InvalidArgument(format!("JSON '{}' 문자열 필드가 필요합니다.", keys[0]))
    })
}

fn get_usize(obj: &Map<String, Value>, keys: &[&str]) -> Option<usize> {
    for &key in keys {
        if let Some(n) = obj.get(key).and_then(Value::as_u64) {
            return usize::try_from(n).ok();
        }
    }
    None
}

fn req_usize(obj: &Map<String, Value>, keys: &[&str]) -> Result<usize, ConsorsOfficeError> {
    get_usize(obj, keys).ok_or_else(|| {
        ConsorsOfficeError::InvalidArgument(format!(
            "JSON '{}' 음이 아닌 정수 필드가 필요합니다.",
            keys[0]
        ))
    })
}

fn parse_cell_path_arg(
    obj: &Map<String, Value>,
) -> Result<Vec<HwpCellPathStep>, ConsorsOfficeError> {
    let Some(raw) = obj.get("cellPath").or_else(|| obj.get("cell_path")) else {
        return Ok(Vec::new());
    };
    if raw.is_null() {
        return Ok(Vec::new());
    }
    if let Some(text) = raw.as_str() {
        if text.trim().is_empty() {
            return Ok(Vec::new());
        }
        return serde_json::from_str::<Vec<HwpCellPathStep>>(text).map_err(|err| {
            eprintln!("hwp_session cellPath parse error: {err}");
            ConsorsOfficeError::InvalidArgument("표 셀 위치 형식이 올바르지 않습니다.".to_string())
        });
    }
    serde_json::from_value::<Vec<HwpCellPathStep>>(raw.clone()).map_err(|err| {
        eprintln!("hwp_session cellPath value error: {err}");
        ConsorsOfficeError::InvalidArgument("표 셀 위치 형식이 올바르지 않습니다.".to_string())
    })
}

fn parse_header_footer_target(
    obj: &Map<String, Value>,
) -> Result<(HeaderFooterKind, usize), ConsorsOfficeError> {
    let nested = obj.get("headerFooter").and_then(Value::as_object);
    let kind_raw = obj
        .get("kind")
        .and_then(Value::as_str)
        .or_else(|| nested.and_then(|hf| hf.get("kind")).and_then(Value::as_str))
        .ok_or_else(|| {
            ConsorsOfficeError::InvalidArgument(
                "머리말/꼬리말 구분(kind)이 필요합니다.".to_string(),
            )
        })?;
    let kind = HeaderFooterKind::parse(kind_raw)?;
    let outer_para_idx = get_usize(obj, &["outerParaIdx", "outerParaIndex"])
        .or_else(|| nested.and_then(|hf| get_usize(hf, &["outerParaIdx", "outerParaIndex"])));
    let outer_control_idx = get_usize(obj, &["outerControlIdx", "outerControlIndex"])
        .or_else(|| nested.and_then(|hf| get_usize(hf, &["outerControlIdx", "outerControlIndex"])))
        .unwrap_or(0);
    let sentinel = u32::MAX as usize;
    let definition_index = match outer_para_idx {
        Some(index) if index != sentinel => index,
        _ => outer_control_idx,
    };
    Ok((kind, definition_index))
}

fn get_i64(obj: &Map<String, Value>, keys: &[&str]) -> Option<i64> {
    for &key in keys {
        if let Some(n) = obj.get(key).and_then(Value::as_i64) {
            return Some(n);
        }
    }
    None
}

fn get_u64(obj: &Map<String, Value>, keys: &[&str]) -> Option<u64> {
    for &key in keys {
        if let Some(n) = obj.get(key).and_then(Value::as_u64) {
            return Some(n);
        }
    }
    None
}

#[derive(Debug, Clone, Copy)]
enum TableTarget {
    SectionPara {
        section: usize,
        para: usize,
        table_index: usize,
    },
    FlatIndex {
        flat_index: usize,
        table_index: usize,
    },
}

impl TableTarget {
    fn resolve(
        self,
        session: &HwpEditorSession,
    ) -> Result<(usize, usize, usize), ConsorsOfficeError> {
        match self {
            Self::SectionPara {
                section,
                para,
                table_index,
            } => Ok((section, para, table_index)),
            Self::FlatIndex {
                flat_index,
                table_index,
            } => {
                let (section, para) = session.resolve_flat_paragraph(flat_index)?;
                Ok((section, para, table_index))
            }
        }
    }
}

fn parse_note_ref(obj: &Map<String, Value>) -> Result<HwpNoteRef, ConsorsOfficeError> {
    let raw = obj.get("noteRef").cloned().ok_or_else(|| {
        ConsorsOfficeError::InvalidArgument("각주·미주 참조 정보가 필요합니다.".to_string())
    })?;
    serde_json::from_value::<HwpNoteRef>(raw).map_err(|err| {
        eprintln!("hwp_session noteRef parse error: {err}");
        ConsorsOfficeError::InvalidArgument("각주·미주 참조 형식이 올바르지 않습니다.".to_string())
    })
}

fn parse_note_object_type(
    obj: &Map<String, Value>,
    default_type: Option<&str>,
) -> Result<String, ConsorsOfficeError> {
    get_str(obj, &["objectType", "object_type", "type"])
        .map(str::to_string)
        .or_else(|| default_type.map(str::to_string))
        .ok_or_else(|| {
            ConsorsOfficeError::InvalidArgument("JSON 'objectType' 필드가 필요합니다.".to_string())
        })
}

fn parse_note_patch(obj: &Map<String, Value>) -> Result<Value, ConsorsOfficeError> {
    obj.get("patch")
        .or_else(|| obj.get("properties"))
        .cloned()
        .ok_or_else(|| {
            ConsorsOfficeError::InvalidArgument(
                "JSON 'patch' 또는 'properties' 객체가 필요합니다.".to_string(),
            )
        })
}

fn parse_table_target(obj: &Map<String, Value>) -> Result<TableTarget, ConsorsOfficeError> {
    let table_index = get_usize(
        obj,
        &[
            "tableIndex",
            "table_index",
            "controlIndex",
            "control_index",
            "table",
        ],
    )
    .unwrap_or(0);
    if let (Some(section), Some(para)) = (
        get_usize(obj, &["section", "sectionIndex", "sectionIdx"]),
        get_usize(obj, &["para", "paraIndex", "paraIdx", "paragraph"]),
    ) {
        return Ok(TableTarget::SectionPara {
            section,
            para,
            table_index,
        });
    }
    if let Some(flat_index) = get_usize(obj, &["index", "flatIndex", "flat_index"]) {
        return Ok(TableTarget::FlatIndex {
            flat_index,
            table_index,
        });
    }
    Err(ConsorsOfficeError::InvalidArgument(
        "표 위치는 (section, para) 또는 flat index 필드가 필요합니다.".to_string(),
    ))
}

fn parse_optional_page_break(
    obj: &Map<String, Value>,
) -> Result<Option<HwpTablePageBreak>, ConsorsOfficeError> {
    let raw = obj.get("pageBreak").or_else(|| obj.get("page_break"));
    match raw {
        None | Some(Value::Null) => Ok(None),
        Some(val) => parse_table_page_break_value(val).map(Some),
    }
}

fn parse_optional_cell_spacing(
    obj: &Map<String, Value>,
) -> Result<Option<i32>, ConsorsOfficeError> {
    let raw = obj
        .get("cellSpacingHu")
        .or_else(|| obj.get("cell_spacing_hu"))
        .or_else(|| obj.get("cellSpacing"))
        .or_else(|| obj.get("cell_spacing"));
    match raw {
        None | Some(Value::Null) => Ok(None),
        Some(val) => {
            let n = val.as_i64().ok_or_else(|| {
                ConsorsOfficeError::InvalidArgument("cellSpacing은 정수여야 합니다.".to_string())
            })?;
            i32::try_from(n).map(Some).map_err(|_| {
                ConsorsOfficeError::InvalidArgument("cellSpacing 범위를 초과했습니다.".to_string())
            })
        }
    }
}

fn parse_paragraph_cursor_request(
    obj: &Map<String, Value>,
) -> Result<HwpParagraphCursorRequest, ConsorsOfficeError> {
    let cursor = get_str(obj, &["cursor"]).map(str::to_string);
    let start_index = get_usize(obj, &["startIndex", "start_index", "start"]);
    let count = get_usize(obj, &["count", "maxParagraphs", "max_paragraphs"])
        .unwrap_or(MAX_DIRECT_READ_PARAGRAPHS);
    let max_bytes = get_usize(obj, &["maxBytes", "max_bytes"]).unwrap_or(MAX_DIRECT_READ_BYTES);
    let expected_document_generation = get_u64(
        obj,
        &[
            "expectedDocumentGeneration",
            "expected_document_generation",
            "expectedRevision",
        ],
    );
    Ok(HwpParagraphCursorRequest {
        start_index,
        cursor,
        count,
        max_bytes,
        expected_document_generation,
    })
}

fn parse_table_row_patches(
    obj: &Map<String, Value>,
) -> Result<Vec<HwpTableRowPatch>, ConsorsOfficeError> {
    let arr = obj.get("rows").and_then(Value::as_array).ok_or_else(|| {
        ConsorsOfficeError::InvalidArgument("JSON 'rows' 배열 필드가 필요합니다.".to_string())
    })?;
    let mut patches = Vec::with_capacity(arr.len());
    for (idx, item) in arr.iter().enumerate() {
        let row_obj = item.as_object().ok_or_else(|| {
            ConsorsOfficeError::InvalidArgument(format!("rows[{idx}]는 JSON 객체여야 합니다."))
        })?;
        let row = req_usize(row_obj, &["row"])?;
        let start_col = get_usize(row_obj, &["startCol", "start_col"]).unwrap_or(0);
        let raw_cells = row_obj
            .get("cells")
            .or_else(|| row_obj.get("values"))
            .and_then(Value::as_array)
            .ok_or_else(|| {
                ConsorsOfficeError::InvalidArgument(format!(
                    "rows[{idx}].cells 문자열 배열이 필요합니다."
                ))
            })?;
        let mut cells = Vec::with_capacity(raw_cells.len());
        for (c_idx, cell_val) in raw_cells.iter().enumerate() {
            let text = cell_val.as_str().ok_or_else(|| {
                ConsorsOfficeError::InvalidArgument(format!(
                    "rows[{idx}].cells[{c_idx}]는 문자열이어야 합니다."
                ))
            })?;
            cells.push(text.to_string());
        }
        patches.push(HwpTableRowPatch {
            row,
            start_col,
            cells,
        });
    }
    Ok(patches)
}

fn try_extract_extended_insert_table(
    cmd_json: &str,
) -> Result<Option<HwpCreateTableRequest>, ConsorsOfficeError> {
    let Ok(Value::Object(root)) = serde_json::from_str::<Value>(cmd_json) else {
        return Ok(None);
    };
    let Some(Value::Object(spec)) = root.get("InsertTable") else {
        return Ok(None);
    };
    let has_props = spec.contains_key("treat_as_char")
        || spec.contains_key("treatAsChar")
        || spec.contains_key("repeat_header")
        || spec.contains_key("repeatHeader")
        || spec.contains_key("page_break")
        || spec.contains_key("pageBreak")
        || spec.contains_key("cell_spacing_hu")
        || spec.contains_key("cellSpacingHu");
    if !has_props {
        return Ok(None);
    }
    let section = req_usize(spec, &["section", "sectionIndex"])?;
    let para = req_usize(
        spec,
        &["paragraph_index", "paragraphIndex", "para", "paraIdx"],
    )?;
    let rows_u = req_usize(spec, &["rows", "rowCount"])?;
    let cols_u = req_usize(spec, &["cols", "colCount"])?;
    let rows = u16::try_from(rows_u).map_err(|_| {
        ConsorsOfficeError::InvalidArgument("rows 값이 16비트 범위를 초과했습니다.".to_string())
    })?;
    let cols = u16::try_from(cols_u).map_err(|_| {
        ConsorsOfficeError::InvalidArgument("cols 값이 16비트 범위를 초과했습니다.".to_string())
    })?;
    Ok(Some(HwpCreateTableRequest {
        section,
        para,
        rows,
        cols,
        treat_as_char: get_bool(spec, &["treatAsChar", "treat_as_char"]),
        repeat_header: get_bool(spec, &["repeatHeader", "repeat_header"]),
        page_break: parse_optional_page_break(spec)?,
        cell_spacing_hu: parse_optional_cell_spacing(spec)?,
    }))
}

fn req_f64(obj: &Map<String, Value>, keys: &[&str]) -> Result<f64, ConsorsOfficeError> {
    for &key in keys {
        if let Some(n) = obj.get(key).and_then(Value::as_f64) {
            if n.is_finite() {
                return Ok(n);
            }
        }
    }
    Err(ConsorsOfficeError::InvalidArgument(format!(
        "JSON '{}' 유한 숫자 필드가 필요합니다.",
        keys[0]
    )))
}

fn get_bool(obj: &Map<String, Value>, keys: &[&str]) -> Option<bool> {
    for &key in keys {
        if let Some(b) = obj.get(key).and_then(Value::as_bool) {
            return Some(b);
        }
    }
    None
}

fn req_u32_vec(obj: &Map<String, Value>, key: &str) -> Result<Vec<u32>, ConsorsOfficeError> {
    let arr = obj.get(key).and_then(Value::as_array).ok_or_else(|| {
        ConsorsOfficeError::InvalidArgument(format!("JSON '{key}' 배열이 필요합니다."))
    })?;
    let mut out = Vec::with_capacity(arr.len());
    for item in arr {
        let n = item
            .as_u64()
            .and_then(|v| u32::try_from(v).ok())
            .ok_or_else(|| {
                ConsorsOfficeError::InvalidArgument(format!(
                    "JSON '{key}' 항목은 32비트 음이 아닌 정수여야 합니다."
                ))
            })?;
        out.push(n);
    }
    Ok(out)
}

fn req_json_string_or_value(
    obj: &Map<String, Value>,
    keys: &[&str],
) -> Result<String, ConsorsOfficeError> {
    for &key in keys {
        if let Some(val) = obj.get(key) {
            if let Some(s) = val.as_str() {
                return Ok(s.to_string());
            }
            return Ok(val.to_string());
        }
    }
    Err(ConsorsOfficeError::InvalidArgument(format!(
        "JSON '{}' 필드가 필요합니다.",
        keys[0]
    )))
}

struct EquationAddress {
    section: usize,
    para: usize,
    control_index: usize,
    cell_path: Vec<HwpCellPathStep>,
    note_ref: Option<HwpNoteRef>,
    header_footer: Option<HwpHeaderFooterRef>,
}

fn parse_cell_path_steps(value: &Value) -> Result<Vec<HwpCellPathStep>, ConsorsOfficeError> {
    let parsed: Value = match value {
        Value::String(raw) => serde_json::from_str(raw).map_err(|err| {
            eprintln!("hwp_session cellPath json error: {err}");
            ConsorsOfficeError::InvalidArgument("표 셀 위치 형식이 올바르지 않습니다.".to_string())
        })?,
        other => other.clone(),
    };
    let items: Vec<&Value> = match &parsed {
        Value::Array(items) => items.iter().collect(),
        Value::Object(_) => vec![&parsed],
        Value::Null => return Ok(Vec::new()),
        _ => {
            return Err(ConsorsOfficeError::InvalidArgument(
                "cellPath는 배열이어야 합니다.".to_string(),
            ))
        }
    };
    let mut out = Vec::with_capacity(items.len());
    for item in items {
        if let Some(map) = item.as_object() {
            let control_index = get_usize(
                map,
                &["controlIndex", "controlIdx", "control_index", "control_idx"],
            )
            .ok_or_else(|| {
                ConsorsOfficeError::InvalidArgument(
                    "cellPath controlIndex가 필요합니다.".to_string(),
                )
            })?;
            let cell_index = get_usize(map, &["cellIndex", "cellIdx", "cell_index", "cell_idx"])
                .ok_or_else(|| {
                    ConsorsOfficeError::InvalidArgument(
                        "cellPath cellIndex가 필요합니다.".to_string(),
                    )
                })?;
            let para_index = get_usize(
                map,
                &[
                    "cellParaIndex",
                    "cellParaIdx",
                    "cell_para_index",
                    "paraIndex",
                    "paraIdx",
                    "para_index",
                ],
            )
            .unwrap_or(0);
            out.push(HwpCellPathStep {
                control_index,
                cell_index,
                para_index,
            });
        } else if let Some(step) = item.as_array() {
            let read = |idx: usize| {
                step.get(idx)
                    .and_then(Value::as_u64)
                    .and_then(|v| usize::try_from(v).ok())
            };
            let (Some(control_index), Some(cell_index)) = (read(0), read(1)) else {
                return Err(ConsorsOfficeError::InvalidArgument(
                    "cellPath 배열 항목은 [controlIndex, cellIndex, cellParaIndex] 형식이어야 합니다."
                        .to_string(),
                ));
            };
            out.push(HwpCellPathStep {
                control_index,
                cell_index,
                para_index: read(2).unwrap_or(0),
            });
        } else {
            return Err(ConsorsOfficeError::InvalidArgument(
                "cellPath 항목 형식이 올바르지 않습니다.".to_string(),
            ));
        }
    }
    Ok(out)
}

fn req_cell_path_target(
    obj: &Map<String, Value>,
) -> Result<(usize, usize, Vec<HwpCellPathStep>), ConsorsOfficeError> {
    let section = req_usize(obj, &["section", "sectionIndex", "sectionIdx"])?;
    let para = req_usize(obj, &["para", "paraIndex", "paraIdx", "paragraph"])?;
    let raw = obj
        .get("cellPath")
        .or_else(|| obj.get("cell_path"))
        .ok_or_else(|| {
            ConsorsOfficeError::InvalidArgument("cellPath 필드가 필요합니다.".to_string())
        })?;
    let cell_path = parse_cell_path_steps(raw)?;
    if cell_path.is_empty() {
        return Err(ConsorsOfficeError::InvalidArgument(
            "cellPath가 비어 있습니다.".to_string(),
        ));
    }
    Ok((section, para, cell_path))
}

fn parse_optional_note_ref(
    obj: &Map<String, Value>,
) -> Result<Option<HwpNoteRef>, ConsorsOfficeError> {
    match obj.get("noteRef").or_else(|| obj.get("note_ref")) {
        Some(Value::Null) | None => Ok(None),
        Some(value) => serde_json::from_value::<HwpNoteRef>(value.clone())
            .map(Some)
            .map_err(|err| {
                eprintln!("hwp_session optional noteRef error: {err}");
                ConsorsOfficeError::InvalidArgument(
                    "각주·미주 참조 형식이 올바르지 않습니다.".to_string(),
                )
            }),
    }
}

fn parse_equation_address(obj: &Map<String, Value>) -> Result<EquationAddress, ConsorsOfficeError> {
    let section = req_usize(obj, &["section", "sectionIndex", "sectionIdx"])?;
    let para = req_usize(obj, &["para", "paraIndex", "paraIdx", "paragraph"])?;
    let control_index =
        get_usize(obj, &["controlIndex", "control_index", "controlIdx", "ci"]).unwrap_or(0);
    let note_ref = match obj.get("noteRef").or_else(|| obj.get("note_ref")) {
        Some(Value::Null) | None => None,
        Some(value) => Some(serde_json::from_value::<HwpNoteRef>(value.clone()).map_err(
            |err| {
                eprintln!("hwp_session equation noteRef error: {err}");
                ConsorsOfficeError::InvalidArgument(
                    "각주·미주 참조 형식이 올바르지 않습니다.".to_string(),
                )
            },
        )?),
    };
    let header_footer = match obj.get("headerFooter").or_else(|| obj.get("header_footer")) {
        Some(Value::Null) | None => None,
        Some(value) => Some(
            serde_json::from_value::<HwpHeaderFooterRef>(value.clone()).map_err(|err| {
                eprintln!("hwp_session equation headerFooter error: {err}");
                ConsorsOfficeError::InvalidArgument(
                    "머리말·꼬리말 참조 형식이 올바르지 않습니다.".to_string(),
                )
            })?,
        ),
    };
    let mut cell_path = match obj.get("cellPath").or_else(|| obj.get("cell_path")) {
        Some(value) => parse_cell_path_steps(value)?,
        None => Vec::new(),
    };
    if cell_path.is_empty() && (obj.get("cellIdx").is_some() || obj.get("cellIndex").is_some()) {
        let cell_index = get_usize(obj, &["cellIdx", "cellIndex", "cell_index"]).unwrap_or(0);
        let para_index = get_usize(
            obj,
            &[
                "cellParaIdx",
                "cellParaIndex",
                "cell_para_index",
                "cellPara",
                "cell_para",
            ],
        )
        .unwrap_or(0);
        let control_index = get_usize(
            obj,
            &[
                "tableIndex",
                "table_index",
                "outerTableControlIdx",
                "outerTableControlIndex",
            ],
        )
        .unwrap_or(0);
        cell_path.push(HwpCellPathStep {
            control_index,
            cell_index,
            para_index,
        });
    }
    Ok(EquationAddress {
        section,
        para,
        control_index,
        cell_path,
        note_ref,
        header_footer,
    })
}

fn parse_caret_query(obj: &Map<String, Value>) -> Option<HwpCaretQuery> {
    let caret = obj.get("caretPos")?.as_object()?;
    let section = get_usize(caret, &["section", "sectionIndex", "sectionIdx"])?;
    let para = get_usize(caret, &["para", "paraIndex", "paraIdx", "paragraph"])?;
    let offset = get_usize(caret, &["offset", "charOffset", "char_offset"])?;
    Some(HwpCaretQuery {
        section,
        para,
        offset,
    })
}

fn parse_include_dirty_max(obj: &Map<String, Value>) -> usize {
    get_usize(obj, &["includeDirtyPagesMax", "include_dirty_pages_max"]).unwrap_or(0)
}

fn parse_include_cache_sync(obj: &Map<String, Value>) -> bool {
    get_bool(obj, &["includeCacheSync", "include_cache_sync"]).unwrap_or(false)
}

fn handle_create_blank(
    reg: &Registry,
    obj: &mut Map<String, Value>,
    owner: &str,
    now: Instant,
) -> String {
    let file_name = get_str(obj, &["fileName", "file_name"]).map(str::to_string);
    let initial_trees = get_usize(obj, &["initialLayerTreesMax", "initial_layer_trees_max"])
        .unwrap_or(DEFAULT_INITIAL_LAYER_TREES);
    let built = worker_pool().run(move || {
        let session = HwpEditorSession::create_blank(file_name);
        let snapshot = session.build_snapshot(initial_trees)?;
        Ok::<_, ConsorsOfficeError>((session, snapshot))
    });
    match built {
        Ok(Ok((session, snapshot))) => match reg.insert(session, owner, now) {
            Ok(session_id) => ok_json(json!({
                "ok": true,
                "sessionId": session_id,
                "snapshot": snapshot,
            })),
            Err(err) => error_json(&err),
        },
        Ok(Err(err)) => error_json(&err),
        Err(()) => TRAP_RECOVERED_JSON.to_string(),
    }
}

fn handle_create_sample(
    reg: &Registry,
    obj: &mut Map<String, Value>,
    owner: &str,
    now: Instant,
) -> String {
    let file_name = get_str(obj, &["fileName", "file_name"]).map(str::to_string);
    let initial_trees = get_usize(obj, &["initialLayerTreesMax", "initial_layer_trees_max"])
        .unwrap_or(DEFAULT_INITIAL_LAYER_TREES);
    let built = worker_pool().run(move || {
        let session = HwpEditorSession::create_sample(file_name);
        let snapshot = session.build_snapshot(initial_trees)?;
        Ok::<_, ConsorsOfficeError>((session, snapshot))
    });
    match built {
        Ok(Ok((session, snapshot))) => match reg.insert(session, owner, now) {
            Ok(session_id) => ok_json(json!({
                "ok": true,
                "sessionId": session_id,
                "snapshot": snapshot,
            })),
            Err(err) => error_json(&err),
        },
        Ok(Err(err)) => error_json(&err),
        Err(()) => TRAP_RECOVERED_JSON.to_string(),
    }
}

fn handle_open_bytes(
    reg: &Registry,
    obj: &mut Map<String, Value>,
    owner: &str,
    now: Instant,
) -> String {
    let b64 = match req_str(obj, &["bytesBase64", "bytes_base64"]) {
        Ok(s) => s,
        Err(err) => return error_json(&err),
    };
    let bytes = match decode_bounded_base64(
        b64,
        MAX_HWP_SESSION_BASE64_LEN,
        MAX_HWP_SESSION_INPUT_BYTES,
        "HWP 문서",
    ) {
        Ok(b) => b,
        Err(err) => return error_json(&err),
    };
    let password = take_secret_field(obj, "password");
    let file_name = get_str(obj, &["fileName", "file_name"]).map(str::to_string);
    let initial_trees = get_usize(obj, &["initialLayerTreesMax", "initial_layer_trees_max"])
        .unwrap_or(DEFAULT_INITIAL_LAYER_TREES);
    let built = worker_pool().run(move || {
        let session = HwpEditorSession::open_bytes(
            &bytes,
            password.as_ref().map(ZeroizingSecret::as_str),
            file_name,
        )?;
        let snapshot = session.build_snapshot(initial_trees)?;
        Ok::<_, ConsorsOfficeError>((session, snapshot))
    });
    match built {
        Ok(Ok((session, snapshot))) => match reg.insert(session, owner, now) {
            Ok(session_id) => ok_json(json!({
                "ok": true,
                "sessionId": session_id,
                "snapshot": snapshot,
            })),
            Err(err) => error_json(&err),
        },
        Ok(Err(err)) => error_json(&err),
        Err(()) => TRAP_RECOVERED_JSON.to_string(),
    }
}

fn handle_close(reg: &Registry, obj: &Map<String, Value>, owner: &str) -> String {
    let session_id = match req_str(obj, &["sessionId", "session_id"]) {
        Ok(s) => s,
        Err(err) => return error_json(&err),
    };
    let closed = reg.close(session_id, owner);
    ok_json(json!({
        "ok": true,
        "closed": closed,
    }))
}

fn handle_verify_bytes(obj: &mut Map<String, Value>) -> String {
    let b64 = match req_str(obj, &["bytesBase64", "bytes_base64"]) {
        Ok(s) => s,
        Err(err) => return error_json(&err),
    };
    let bytes = match decode_bounded_base64(
        b64,
        MAX_HWP_SESSION_BASE64_LEN,
        MAX_HWP_SESSION_INPUT_BYTES,
        "HWP 문서",
    ) {
        Ok(b) => b,
        Err(err) => return error_json(&err),
    };
    let password = take_secret_field(obj, "password");
    let verified = worker_pool()
        .run(move || verify_hwp_bytes(&bytes, password.as_ref().map(ZeroizingSecret::as_str)));
    match verified {
        Ok(Ok(report)) => ok_json(json!({
            "ok": true,
            "pageCount": report.page_count,
            "sectionCount": report.section_count,
            "sourceFormat": report.source_format,
            "format": report.format,
            "isDistribution": report.is_distribution,
            "isPasswordProtected": report.is_password_protected,
        })),
        Ok(Err(err)) => error_json(&err),
        Err(()) => TRAP_RECOVERED_JSON.to_string(),
    }
}

fn handle_register_host_font(
    reg: &Registry,
    obj: &Map<String, Value>,
    owner: &str,
    now: Instant,
) -> String {
    let session_id = match req_str(obj, &["sessionId", "session_id"]) {
        Ok(id) => id,
        Err(err) => return error_json(&err),
    };
    if reg.checkout(session_id, owner, now).is_none() {
        return EXPIRED_JSON.to_string();
    }
    let family = match req_str(obj, &["family"]) {
        Ok(f) => f.to_string(),
        Err(err) => return error_json(&err),
    };
    let bold = get_bool(obj, &["bold"]).unwrap_or(false);
    let italic = get_bool(obj, &["italic"]).unwrap_or(false);
    let b64 = match req_str(obj, &["bytesBase64", "bytes_base64"]) {
        Ok(s) => s,
        Err(err) => return error_json(&err),
    };
    let bytes = match decode_bounded_base64(
        b64,
        MAX_HWP_SESSION_FONT_BASE64_LEN,
        MAX_HWP_SESSION_FONT_BYTES,
        "글꼴",
    ) {
        Ok(b) => b,
        Err(err) => return error_json(&err),
    };
    match register_session_host_font(&family, bold, italic, &bytes) {
        Ok(()) => ok_json(json!({ "ok": true })),
        Err(err) => error_json(&err),
    }
}

fn parse_raw_json_value(raw: &str) -> Result<Value, ConsorsOfficeError> {
    serde_json::from_str(raw).map_err(|err| {
        eprintln!("hwp_session raw json serialize error: {err}");
        ConsorsOfficeError::CorruptedContainer("문서 응답을 처리하지 못했습니다.".to_string())
    })
}

const MAX_DOCUMENT_SUMMARY_CHARS: usize = 2000;
const DISTRIBUTION_WRITE_PASSWORD_UNSUPPORTED: &str =
    "배포용 문서 쓰기 암호는 현재 지원하지 않습니다. 암호 보호가 필요하면 문서 암호 설정을 사용하세요.";

fn validate_summary_field(
    key: &str,
    raw: &str,
    allow_newlines: bool,
) -> Result<String, ConsorsOfficeError> {
    let trimmed = raw.trim();
    if trimmed.chars().count() > MAX_DOCUMENT_SUMMARY_CHARS {
        return Err(ConsorsOfficeError::InvalidArgument(format!(
            "문서 정보 항목은 {MAX_DOCUMENT_SUMMARY_CHARS}자까지 입력할 수 있습니다."
        )));
    }
    let bad_ctrl = trimmed
        .chars()
        .any(|c| c.is_control() && !(allow_newlines && (c == '\n' || c == '\r')));
    if bad_ctrl {
        return Err(ConsorsOfficeError::InvalidArgument(format!(
            "문서 정보 '{key}' 항목에 제어 문자를 넣을 수 없습니다."
        )));
    }
    Ok(trimmed.to_string())
}

fn dispatch_session_op(
    reg: &Registry,
    op: &str,
    obj: &mut Map<String, Value>,
    owner: &str,
    now: Instant,
) -> Result<String, ConsorsOfficeError> {
    let session_id = req_str(obj, &["sessionId", "session_id"])?.to_string();

    if let Some(res) = try_dispatch_password_or_export(reg, &session_id, op, obj, owner, now) {
        return Ok(res);
    }
    if let Some(res) = try_dispatch_query(reg, &session_id, op, obj, owner, now) {
        return Ok(res);
    }
    if let Some(res) = try_dispatch_mutation(reg, &session_id, op, obj, owner, now) {
        return Ok(res);
    }

    Err(ConsorsOfficeError::InvalidArgument(format!(
        "알 수 없는 HWP 세션 작업입니다: {op}"
    )))
}

fn run_session_json(
    reg: &Registry,
    session_id: &str,
    owner: &str,
    now: Instant,
    work: impl FnOnce(&mut HwpEditorSession) -> Result<Value, ConsorsOfficeError> + Send + 'static,
) -> String {
    match reg.exec_on_pool(session_id, owner, now, work) {
        Ok(Ok(val)) => ok_json(val),
        Ok(Err(err)) => error_json(&err),
        Err(expired_or_trap) => expired_or_trap.to_string(),
    }
}

#[derive(Clone, Copy)]
struct MutationDeltaOpts {
    dirty_max: usize,
    caret: Option<HwpCaretQuery>,
    cache_sync: bool,
}

fn run_mutation(
    reg: &Registry,
    session_id: &str,
    owner: &str,
    now: Instant,
    opts: MutationDeltaOpts,
    work: impl FnOnce(&mut HwpEditorSession) -> Result<Option<Value>, ConsorsOfficeError>
        + Send
        + 'static,
) -> String {
    let max_total_bytes = reg.limits.max_total_bytes;
    run_session_json(reg, session_id, owner, now, move |session| {
        let result = work(session)?;
        if session.refresh_estimated_bytes() > max_total_bytes {
            let _ = session.editor_mut().undo();
            let _ = session.refresh_estimated_bytes();
            return Err(ConsorsOfficeError::ResourceBudgetExceeded(
                "HWP 세션 메모리 한도를 초과해 변경을 취소했습니다.".to_string(),
            ));
        }
        let delta =
            session.build_edit_turn_delta(result, opts.dirty_max, opts.caret, opts.cache_sync);
        serde_json::to_value(&delta).map_err(|err| {
            eprintln!("hwp_session delta serialize error: {err}");
            ConsorsOfficeError::CorruptedContainer("편집 결과를 처리하지 못했습니다.".to_string())
        })
    })
}

fn try_dispatch_password_or_export(
    reg: &Registry,
    session_id: &str,
    op: &str,
    obj: &mut Map<String, Value>,
    owner: &str,
    now: Instant,
) -> Option<String> {
    match op {
        "getSaveProtection" => Some(run_session_json(reg, session_id, owner, now, |session| {
            let p = session.save_protection();
            Ok(json!({
                "ok": true,
                "passwordSet": p.password_set,
                "requiresPasswordForSave": p.requires_password_for_save,
                "isPasswordProtected": p.is_password_protected,
                "securityLevel": p.security_level.as_str(),
            }))
        })),
        "setSavePassword" => {
            let Some(password) = take_secret_field(obj, "password") else {
                return Some(error_json(&ConsorsOfficeError::InvalidArgument(
                    "JSON 'password' 문자열 필드가 필요합니다.".to_string(),
                )));
            };
            let current = take_secret_field(obj, "currentPassword")
                .or_else(|| take_secret_field(obj, "current_password"));
            let security_level =
                HwpSecurityLevel::parse(get_str(obj, &["securityLevel", "security_level"]));
            Some(run_session_json(
                reg,
                session_id,
                owner,
                now,
                move |session| {
                    let p = session.set_save_password(
                        password.as_str(),
                        current.as_ref().map(ZeroizingSecret::as_str),
                        security_level,
                    )?;
                    Ok(json!({
                        "ok": true,
                        "passwordSet": p.password_set,
                        "requiresPasswordForSave": p.requires_password_for_save,
                        "isPasswordProtected": p.is_password_protected,
                        "securityLevel": p.security_level.as_str(),
                    }))
                },
            ))
        }
        "clearSavePassword" => {
            let current = take_secret_field(obj, "currentPassword")
                .or_else(|| take_secret_field(obj, "current_password"));
            Some(run_session_json(
                reg,
                session_id,
                owner,
                now,
                move |session| {
                    let p = session
                        .clear_save_password(current.as_ref().map(ZeroizingSecret::as_str))?;
                    Ok(json!({
                        "ok": true,
                        "passwordSet": p.password_set,
                        "requiresPasswordForSave": p.requires_password_for_save,
                        "isPasswordProtected": p.is_password_protected,
                        "securityLevel": p.security_level.as_str(),
                    }))
                },
            ))
        }
        "exportHwpProtected" => {
            let override_pw = take_secret_field(obj, "password");
            Some(run_session_json(
                reg,
                session_id,
                owner,
                now,
                move |session| {
                    let bytes = session
                        .export_hwp_protected(override_pw.as_ref().map(ZeroizingSecret::as_str))?;
                    Ok(json!({
                        "ok": true,
                        "bytesBase64": encode_standard_base64(&bytes),
                        "byteLength": bytes.len(),
                        "format": "hwp",
                    }))
                },
            ))
        }
        "exportHwpxProtected" => {
            let override_pw = take_secret_field(obj, "password");
            Some(run_session_json(
                reg,
                session_id,
                owner,
                now,
                move |session| {
                    let bytes = session
                        .export_hwpx_protected(override_pw.as_ref().map(ZeroizingSecret::as_str))?;
                    Ok(json!({
                        "ok": true,
                        "bytesBase64": encode_standard_base64(&bytes),
                        "byteLength": bytes.len(),
                        "format": "hwpx",
                    }))
                },
            ))
        }
        "verifyProtectedBytes" => {
            let b64 = match req_str(obj, &["bytesBase64", "bytes_base64"]) {
                Ok(s) => s,
                Err(err) => return Some(error_json(&err)),
            };
            let bytes = match decode_bounded_base64(
                b64,
                MAX_HWP_SESSION_BASE64_LEN,
                MAX_HWP_SESSION_INPUT_BYTES,
                "HWP 암호 문서",
            ) {
                Ok(b) => b,
                Err(err) => return Some(error_json(&err)),
            };
            Some(run_session_json(
                reg,
                session_id,
                owner,
                now,
                move |session| {
                    let report = session.verify_protected_bytes(&bytes)?;
                    Ok(json!({
                        "ok": true,
                        "pageCount": report.page_count,
                        "sectionCount": report.section_count,
                        "sourceFormat": report.source_format,
                        "format": report.format,
                        "isDistribution": report.is_distribution,
                        "isPasswordProtected": report.is_password_protected,
                    }))
                },
            ))
        }
        "exportHwp" => Some(run_session_json(reg, session_id, owner, now, |session| {
            let bytes = session.export_hwp()?;
            Ok(json!({
                "ok": true,
                "bytesBase64": encode_standard_base64(&bytes),
                "byteLength": bytes.len(),
                "format": "hwp",
            }))
        })),
        "exportHwpDistribution" => {
            let print_protect = get_bool(obj, &["printProtect", "print_protect"]).unwrap_or(false);
            let copy_protect = get_bool(obj, &["copyProtect", "copy_protect"]).unwrap_or(false);
            // Fail closed instead of silently discarding a requested write password: the pinned
            // serializer emits /ViewText distribution streams without password encryption.
            for key in ["writePassword", "write_password"] {
                match obj.get(key) {
                    None | Some(Value::Null) => {}
                    Some(Value::String(pw)) if pw.is_empty() => {}
                    Some(_) => {
                        return Some(error_json(&ConsorsOfficeError::InvalidArgument(
                            DISTRIBUTION_WRITE_PASSWORD_UNSUPPORTED.to_string(),
                        )));
                    }
                }
            }
            let dist_opts = consorsoffice_formats::hwp_engine::HwpDistributionOptions {
                print_protect,
                copy_protect,
            };
            Some(run_session_json(
                reg,
                session_id,
                owner,
                now,
                move |session| {
                    let bytes = session.export_hwp_distribution_with_options(dist_opts)?;
                    Ok(json!({
                        "ok": true,
                        "bytesBase64": encode_standard_base64(&bytes),
                        "byteLength": bytes.len(),
                        "format": "hwp",
                        "distribution": true,
                        "printProtect": print_protect,
                        "copyProtect": copy_protect,
                    }))
                },
            ))
        }
        "exportHwpx" => Some(run_session_json(reg, session_id, owner, now, |session| {
            let bytes = session.export_hwpx()?;
            Ok(json!({
                "ok": true,
                "bytesBase64": encode_standard_base64(&bytes),
                "byteLength": bytes.len(),
                "format": "hwpx",
            }))
        })),
        "exportPdf" => {
            let text_as_paths = get_bool(obj, &["textAsPaths", "text_as_paths"]).unwrap_or(false);
            Some(run_session_json(
                reg,
                session_id,
                owner,
                now,
                move |session| {
                    let bytes = session.export_pdf_output(text_as_paths);
                    Ok(json!({
                        "ok": true,
                        "bytesBase64": encode_standard_base64(&bytes),
                        "byteLength": bytes.len(),
                        "format": "pdf",
                    }))
                },
            ))
        }
        "exportHtmlFixed" => Some(run_session_json(reg, session_id, owner, now, |session| {
            let html = session.editor().export_html_fixed();
            Ok(json!({ "ok": true, "html": html }))
        })),
        "exportHtmlSemantic" => Some(run_session_json(reg, session_id, owner, now, |session| {
            let html = session
                .editor()
                .export_html_semantic()
                .map_err(map_session_command_error)?;
            Ok(json!({ "ok": true, "html": html }))
        })),
        "exportMarkdown" => Some(run_session_json(reg, session_id, owner, now, |session| {
            let markdown = session
                .editor()
                .export_markdown()
                .map_err(map_session_command_error)?;
            Ok(json!({ "ok": true, "markdown": markdown }))
        })),
        "toHtml" => {
            let include_css = get_bool(obj, &["includeCss", "include_css"]).unwrap_or(true);
            Some(run_session_json(
                reg,
                session_id,
                owner,
                now,
                move |session| {
                    let html = session.editor().to_html(include_css);
                    Ok(json!({ "ok": true, "html": html }))
                },
            ))
        }
        "toMarkdown" => Some(run_session_json(reg, session_id, owner, now, |session| {
            let markdown = session.editor().to_markdown();
            Ok(json!({ "ok": true, "markdown": markdown }))
        })),
        _ => None,
    }
}

fn try_dispatch_query(
    reg: &Registry,
    session_id: &str,
    op: &str,
    obj: &Map<String, Value>,
    owner: &str,
    now: Instant,
) -> Option<String> {
    match op {
        "getDocumentSummary" => Some(run_session_json(reg, session_id, owner, now, |session| {
            let summary = session.editor().document().summary.clone();
            let (stats, images) = session.document_statistics_and_images();
            let description = session.summary_description().to_string();
            let source_format = session.editor().source_format();
            let file_size = session.file_size_bytes();
            Ok(json!({
                "ok": true,
                "title": summary.title,
                "author": summary.author,
                "subject": summary.subject,
                "keywords": summary.keywords,
                "date": summary.created,
                "description": description,
                "created": summary.created,
                "modified": summary.modified,
                "lastSavedBy": summary.author,
                "fileSize": file_size,
                "sourceFormat": source_format,
                "programVersion": env!("CARGO_PKG_VERSION"),
                "stats": stats,
                "images": images,
            }))
        })),
        "getSnapshot" => {
            let initial_trees =
                get_usize(obj, &["initialLayerTreesMax", "initial_layer_trees_max"])
                    .unwrap_or(DEFAULT_INITIAL_LAYER_TREES);
            Some(run_session_json(
                reg,
                session_id,
                owner,
                now,
                move |session| {
                    let snapshot = session.build_snapshot(initial_trees)?;
                    let mut val = serde_json::to_value(&snapshot).map_err(|err| {
                        eprintln!("hwp_session snapshot serialize error: {err}");
                        ConsorsOfficeError::CorruptedContainer(
                            "문서 상태를 처리하지 못했습니다.".to_string(),
                        )
                    })?;
                    if let Some(map) = val.as_object_mut() {
                        map.insert("ok".to_string(), Value::Bool(true));
                    }
                    Ok(val)
                },
            ))
        }
        "getPageLayerTree" => {
            let page_index = match req_usize(obj, &["pageIndex", "page_index", "page"]) {
                Ok(v) => v,
                Err(err) => return Some(error_json(&err)),
            };
            Some(run_session_json(
                reg,
                session_id,
                owner,
                now,
                move |session| {
                    let (layer_tree, control_layout) = session.build_page_layout(page_index)?;
                    Ok(json!({
                        "ok": true,
                        "pageIndex": page_index,
                        "revision": session.editor().revision(),
                        "layerTree": layer_tree,
                        "controlLayout": control_layout,
                    }))
                },
            ))
        }
        "getPageControlLayout" => {
            let page_index = match req_usize(obj, &["pageIndex", "page_index", "page"]) {
                Ok(v) => v,
                Err(err) => return Some(error_json(&err)),
            };
            Some(run_session_json(
                reg,
                session_id,
                owner,
                now,
                move |session| {
                    let controls = session.get_page_control_layout(page_index)?;
                    Ok(json!({
                        "ok": true,
                        "pageIndex": page_index,
                        "revision": session.editor().revision(),
                        "controls": controls,
                    }))
                },
            ))
        }
        "renderPageSvg" => {
            let page_index = match req_usize(obj, &["pageIndex", "page_index", "page"]) {
                Ok(v) => v,
                Err(err) => return Some(error_json(&err)),
            };
            let debug_overlay = get_bool(obj, &["debugOverlay", "debug_overlay"]).unwrap_or(false);
            Some(run_session_json(
                reg,
                session_id,
                owner,
                now,
                move |session| {
                    let svg = session.render_page_svg_output(page_index, debug_overlay, None)?;
                    Ok(json!({
                        "ok": true,
                        "pageIndex": page_index,
                        "svg": svg,
                    }))
                },
            ))
        }
        "renderPageSvgWithProfile" => {
            let page_index = match req_usize(obj, &["pageIndex", "page_index", "page"]) {
                Ok(v) => v,
                Err(err) => return Some(error_json(&err)),
            };
            let profile = get_str(obj, &["profile"]).unwrap_or("screen").to_string();
            Some(run_session_json(
                reg,
                session_id,
                owner,
                now,
                move |session| {
                    let svg = session.render_page_svg_output(page_index, false, Some(&profile))?;
                    Ok(json!({
                        "ok": true,
                        "pageIndex": page_index,
                        "profile": profile,
                        "svg": svg,
                    }))
                },
            ))
        }
        "getPrintPages" => Some(run_session_json(reg, session_id, owner, now, |session| {
            let raw = session.get_print_pages_json_output()?;
            let pages = parse_raw_json_value(&raw)?;
            Ok(json!({ "ok": true, "pages": pages }))
        })),
        "getPrintPagesRange" => {
            let from_page = match req_usize(obj, &["fromPage", "from_page", "start"]) {
                Ok(v) => v,
                Err(err) => return Some(error_json(&err)),
            };
            let count = match req_usize(obj, &["count"]) {
                Ok(v) => v,
                Err(err) => return Some(error_json(&err)),
            };
            Some(run_session_json(
                reg,
                session_id,
                owner,
                now,
                move |session| {
                    let raw = session.get_print_pages_range_json_output(from_page, count)?;
                    let mut val = parse_raw_json_value(&raw)?;
                    if let Some(map) = val.as_object_mut() {
                        map.insert("ok".to_string(), Value::Bool(true));
                        Ok(val)
                    } else {
                        Ok(json!({ "ok": true, "result": val }))
                    }
                },
            ))
        }
        "getTextRange" => {
            let section = match req_usize(obj, &["section", "sectionIndex", "sectionIdx"]) {
                Ok(v) => v,
                Err(err) => return Some(error_json(&err)),
            };
            let para = match req_usize(obj, &["para", "paraIndex", "paraIdx", "paragraph"]) {
                Ok(v) => v,
                Err(err) => return Some(error_json(&err)),
            };
            let start_char = get_usize(obj, &["startChar", "start_char", "start"]).unwrap_or(0);
            let len_chars = match req_usize(obj, &["lenChars", "len_chars", "len", "length"]) {
                Ok(v) => v,
                Err(err) => return Some(error_json(&err)),
            };
            Some(run_session_json(
                reg,
                session_id,
                owner,
                now,
                move |session| {
                    let text = session
                        .editor()
                        .get_text_range(section, para, start_char, len_chars)
                        .map_err(map_session_command_error)?;
                    Ok(json!({ "ok": true, "text": text }))
                },
            ))
        }
        "readParagraphRangeCursor" => {
            let req = match parse_paragraph_cursor_request(obj) {
                Ok(r) => r,
                Err(err) => return Some(error_json(&err)),
            };
            Some(run_session_json(
                reg,
                session_id,
                owner,
                now,
                move |session| {
                    let page = session.read_paragraph_range_cursor(&req)?;
                    let mut val = serde_json::to_value(&page).map_err(|err| {
                        ConsorsOfficeError::CorruptedContainer(format!(
                            "문단 페이지 직렬화 오류: {err}"
                        ))
                    })?;
                    if let Some(map) = val.as_object_mut() {
                        map.insert("ok".to_string(), Value::Bool(true));
                    }
                    Ok(val)
                },
            ))
        }
        "readParagraphRange" => {
            // Whenever `section` is explicitly supplied (non-null), ALWAYS route to legacy
            // `(section, start, count)` mode so callers passing `maxBytes` are never misrouted
            // to flat cursor pagination.
            let has_section = ["section", "sectionIndex", "sectionIdx"]
                .iter()
                .any(|k| obj.get(*k).is_some_and(|v| !v.is_null()));
            let uses_cursor_mode = !has_section;
            if uses_cursor_mode {
                let req = match parse_paragraph_cursor_request(obj) {
                    Ok(r) => r,
                    Err(err) => return Some(error_json(&err)),
                };
                return Some(run_session_json(
                    reg,
                    session_id,
                    owner,
                    now,
                    move |session| {
                        let page = session.read_paragraph_range_cursor(&req)?;
                        let mut val = serde_json::to_value(&page).map_err(|err| {
                            ConsorsOfficeError::CorruptedContainer(format!(
                                "문단 페이지 직렬화 오류: {err}"
                            ))
                        })?;
                        if let Some(map) = val.as_object_mut() {
                            map.insert("ok".to_string(), Value::Bool(true));
                        }
                        Ok(val)
                    },
                ));
            }
            let section = match req_usize(obj, &["section", "sectionIndex", "sectionIdx"]) {
                Ok(v) => v,
                Err(err) => return Some(error_json(&err)),
            };
            let start = get_usize(obj, &["start"]).unwrap_or(0);
            let count = match req_usize(obj, &["count"]) {
                Ok(v) => v,
                Err(err) => return Some(error_json(&err)),
            };
            Some(run_session_json(
                reg,
                session_id,
                owner,
                now,
                move |session| {
                    let raw = session
                        .editor()
                        .read_paragraph_range(section, start, count)
                        .map_err(map_session_command_error)?;
                    let mut val = parse_raw_json_value(&raw)?;
                    if let Some(map) = val.as_object_mut() {
                        map.insert("ok".to_string(), Value::Bool(true));
                        map.insert(
                            "documentGeneration".to_string(),
                            Value::from(session.editor().revision()),
                        );
                        Ok(val)
                    } else {
                        Ok(json!({ "ok": true, "result": val }))
                    }
                },
            ))
        }
        "readTableRows" => {
            let target = match parse_table_target(obj) {
                Ok(t) => t,
                Err(err) => return Some(error_json(&err)),
            };
            let start_row = get_usize(obj, &["startRow", "start_row"]);
            let cursor = get_str(obj, &["cursor"]).map(str::to_string);
            let row_count =
                get_usize(obj, &["rowCount", "row_count", "count"]).unwrap_or(MAX_TABLE_READ_ROWS);
            let max_bytes =
                get_usize(obj, &["maxBytes", "max_bytes"]).unwrap_or(MAX_TABLE_READ_BYTES);
            let expected_document_generation = get_u64(
                obj,
                &[
                    "expectedDocumentGeneration",
                    "expected_document_generation",
                    "expectedRevision",
                ],
            );
            Some(run_session_json(
                reg,
                session_id,
                owner,
                now,
                move |session| {
                    let (section, para, table_index) = target.resolve(session)?;
                    let req = HwpTableRowsReadRequest {
                        section,
                        para,
                        table_index,
                        start_row,
                        cursor,
                        row_count,
                        max_bytes,
                        expected_document_generation,
                    };
                    let page = session.read_table_rows(&req)?;
                    let mut val = serde_json::to_value(&page).map_err(|err| {
                        ConsorsOfficeError::CorruptedContainer(format!(
                            "표 행 페이지 직렬화 오류: {err}"
                        ))
                    })?;
                    if let Some(map) = val.as_object_mut() {
                        map.insert("ok".to_string(), Value::Bool(true));
                    }
                    Ok(val)
                },
            ))
        }
        "getNoteObjectProperties" => {
            let note_ref = match parse_note_ref(obj) {
                Ok(v) => v,
                Err(err) => return Some(error_json(&err)),
            };
            let object_type = match parse_note_object_type(obj, None) {
                Ok(v) => v,
                Err(err) => return Some(error_json(&err)),
            };
            Some(run_session_json(
                reg,
                session_id,
                owner,
                now,
                move |session| session.get_note_object_properties(&note_ref, &object_type),
            ))
        }
        "getNoteEquationProperties" => {
            let note_ref = match parse_note_ref(obj) {
                Ok(v) => v,
                Err(err) => return Some(error_json(&err)),
            };
            Some(run_session_json(
                reg,
                session_id,
                owner,
                now,
                move |session| {
                    let props = session.get_note_equation_properties(&note_ref)?;
                    let mut val = serde_json::to_value(&props).map_err(|err| {
                        ConsorsOfficeError::CorruptedContainer(format!(
                            "수식 속성 직렬화 오류: {err}"
                        ))
                    })?;
                    if let Some(map) = val.as_object_mut() {
                        map.insert("ok".to_string(), Value::Bool(true));
                    }
                    Ok(val)
                },
            ))
        }
        "copyNoteObject" => {
            let note_ref = match parse_note_ref(obj) {
                Ok(v) => v,
                Err(err) => return Some(error_json(&err)),
            };
            let object_type = match parse_note_object_type(obj, None) {
                Ok(v) => v,
                Err(err) => return Some(error_json(&err)),
            };
            Some(run_session_json(
                reg,
                session_id,
                owner,
                now,
                move |session| session.copy_note_object(&note_ref, &object_type),
            ))
        }
        "getTableProperties" => {
            let target = match parse_table_target(obj) {
                Ok(t) => t,
                Err(err) => return Some(error_json(&err)),
            };
            Some(run_session_json(
                reg,
                session_id,
                owner,
                now,
                move |session| {
                    let (section, para, table_index) = target.resolve(session)?;
                    let props = session.get_table_properties(section, para, table_index)?;
                    let mut val = serde_json::to_value(&props).map_err(|err| {
                        ConsorsOfficeError::CorruptedContainer(format!(
                            "표 속성 직렬화 오류: {err}"
                        ))
                    })?;
                    if let Some(map) = val.as_object_mut() {
                        map.insert("ok".to_string(), Value::Bool(true));
                    }
                    Ok(val)
                },
            ))
        }
        "readDocumentOutline" => {
            let max_items =
                get_usize(obj, &["maxItems", "max_items"]).unwrap_or(MAX_ENHANCED_OUTLINE_ITEMS);
            let max_bytes =
                get_usize(obj, &["maxBytes", "max_bytes"]).unwrap_or(MAX_ENHANCED_OUTLINE_BYTES);
            Some(run_session_json(
                reg,
                session_id,
                owner,
                now,
                move |session| {
                    let enhanced = session.build_enhanced_outline(max_items, max_bytes)?;
                    let legacy_outline: Vec<Value> = enhanced
                        .items
                        .iter()
                        .filter_map(|item| match item {
                            HwpEnhancedOutlineItem::Heading {
                                section,
                                paragraph,
                                level,
                                text,
                                ..
                            } => Some(json!({
                                "sectionIndex": section,
                                "paraIndex": paragraph,
                                "level": level,
                                "text": text,
                            })),
                            HwpEnhancedOutlineItem::Table { .. } => None,
                        })
                        .collect();
                    let mut val = serde_json::to_value(&enhanced).map_err(|err| {
                        ConsorsOfficeError::CorruptedContainer(format!(
                            "문서 개요 직렬화 오류: {err}"
                        ))
                    })?;
                    if let Some(map) = val.as_object_mut() {
                        map.insert("ok".to_string(), Value::Bool(true));
                        map.insert("outline".to_string(), Value::Array(legacy_outline));
                    }
                    Ok(val)
                },
            ))
        }
        "getStyleList" => Some(run_session_json(reg, session_id, owner, now, |session| {
            let raw = session
                .editor()
                .get_style_list_json()
                .map_err(map_session_command_error)?;
            let styles = parse_raw_json_value(&raw)?;
            Ok(json!({ "ok": true, "styles": styles }))
        })),
        "getCharProperties" => {
            let (section, para) = match (
                req_usize(obj, &["section", "sectionIndex", "sectionIdx"]),
                req_usize(obj, &["para", "paraIndex", "paraIdx", "paragraph"]),
            ) {
                (Ok(s), Ok(p)) => (s, p),
                (Err(e), _) | (_, Err(e)) => return Some(error_json(&e)),
            };
            let char_offset = get_usize(obj, &["charOffset", "char_offset", "offset"]).unwrap_or(0);
            Some(run_session_json(
                reg,
                session_id,
                owner,
                now,
                move |session| {
                    let raw = session.get_char_properties_json(section, para, char_offset)?;
                    let properties = parse_raw_json_value(&raw)?;
                    Ok(json!({ "ok": true, "properties": properties }))
                },
            ))
        }
        "getCellCharProperties" => {
            let (section, para, table_index, row, col, cell_para) = match (
                req_usize(obj, &["section", "sectionIndex", "sectionIdx"]),
                req_usize(obj, &["para", "paraIndex", "paraIdx", "paragraph"]),
                req_usize(obj, &["tableIndex", "table_index", "table"]),
                req_usize(obj, &["row"]),
                req_usize(obj, &["col"]),
                req_usize(obj, &["cellPara", "cell_para"]),
            ) {
                (Ok(s), Ok(p), Ok(t), Ok(r), Ok(c), Ok(cp)) => (s, p, t, r, c, cp),
                (Err(e), _, _, _, _, _)
                | (_, Err(e), _, _, _, _)
                | (_, _, Err(e), _, _, _)
                | (_, _, _, Err(e), _, _)
                | (_, _, _, _, Err(e), _)
                | (_, _, _, _, _, Err(e)) => return Some(error_json(&e)),
            };
            let char_offset = get_usize(obj, &["charOffset", "char_offset", "offset"]).unwrap_or(0);
            Some(run_session_json(
                reg,
                session_id,
                owner,
                now,
                move |session| {
                    let raw = session.get_cell_char_properties_json(
                        section,
                        para,
                        table_index,
                        row,
                        col,
                        cell_para,
                        char_offset,
                    )?;
                    let properties = parse_raw_json_value(&raw)?;
                    Ok(json!({ "ok": true, "properties": properties }))
                },
            ))
        }
        "getCellParaProperties" => {
            let (section, para, table_index, row, col, cell_para) = match (
                req_usize(obj, &["section", "sectionIndex", "sectionIdx"]),
                req_usize(obj, &["para", "paraIndex", "paraIdx", "paragraph"]),
                req_usize(obj, &["tableIndex", "table_index", "table"]),
                req_usize(obj, &["row"]),
                req_usize(obj, &["col"]),
                req_usize(obj, &["cellPara", "cell_para"]),
            ) {
                (Ok(s), Ok(p), Ok(t), Ok(r), Ok(c), Ok(cp)) => (s, p, t, r, c, cp),
                (Err(e), _, _, _, _, _)
                | (_, Err(e), _, _, _, _)
                | (_, _, Err(e), _, _, _)
                | (_, _, _, Err(e), _, _)
                | (_, _, _, _, Err(e), _)
                | (_, _, _, _, _, Err(e)) => return Some(error_json(&e)),
            };
            Some(run_session_json(
                reg,
                session_id,
                owner,
                now,
                move |session| {
                    let raw = session.get_cell_para_properties_json(
                        section,
                        para,
                        table_index,
                        row,
                        col,
                        cell_para,
                    )?;
                    let properties = parse_raw_json_value(&raw)?;
                    Ok(json!({ "ok": true, "properties": properties }))
                },
            ))
        }
        "getParaProperties" => {
            let section = match req_usize(obj, &["section", "sectionIndex", "sectionIdx"]) {
                Ok(v) => v,
                Err(err) => return Some(error_json(&err)),
            };
            let para = match req_usize(obj, &["para", "paraIndex", "paraIdx", "paragraph"]) {
                Ok(v) => v,
                Err(err) => return Some(error_json(&err)),
            };
            Some(run_session_json(
                reg,
                session_id,
                owner,
                now,
                move |session| {
                    let raw = session.get_para_properties_extended_json(section, para)?;
                    let properties = parse_raw_json_value(&raw)?;
                    Ok(json!({ "ok": true, "properties": properties }))
                },
            ))
        }
        "getParagraphLength" => {
            let section = match req_usize(obj, &["section", "sectionIndex", "sectionIdx"]) {
                Ok(v) => v,
                Err(err) => return Some(error_json(&err)),
            };
            let para = match req_usize(obj, &["para", "paraIndex", "paraIdx", "paragraph"]) {
                Ok(v) => v,
                Err(err) => return Some(error_json(&err)),
            };
            Some(run_session_json(
                reg,
                session_id,
                owner,
                now,
                move |session| {
                    let length = session
                        .editor()
                        .paragraph_length(section, para)
                        .map_err(map_session_command_error)?;
                    Ok(json!({ "ok": true, "length": length }))
                },
            ))
        }
        "paragraphCount" => {
            let section = match req_usize(obj, &["section", "sectionIndex", "sectionIdx"]) {
                Ok(v) => v,
                Err(err) => return Some(error_json(&err)),
            };
            Some(run_session_json(
                reg,
                session_id,
                owner,
                now,
                move |session| {
                    let count = session
                        .editor()
                        .paragraph_count(section)
                        .map_err(map_session_command_error)?;
                    Ok(json!({ "ok": true, "count": count }))
                },
            ))
        }
        "getColumnDefAt" => {
            let section = match req_usize(obj, &["section", "sectionIndex", "sectionIdx"]) {
                Ok(v) => v,
                Err(err) => return Some(error_json(&err)),
            };
            let para = match req_usize(obj, &["para", "paraIndex", "paraIdx", "paragraph"]) {
                Ok(v) => v,
                Err(err) => return Some(error_json(&err)),
            };
            Some(run_session_json(
                reg,
                session_id,
                owner,
                now,
                move |session| {
                    let raw = session
                        .editor()
                        .get_column_def_at(section, para)
                        .map_err(map_session_command_error)?;
                    let column_def = parse_raw_json_value(&raw)?;
                    Ok(json!({ "ok": true, "columnDef": column_def }))
                },
            ))
        }
        "getPageNumberPosition" => {
            let section = match req_usize(obj, &["section", "sectionIndex", "sectionIdx"]) {
                Ok(v) => v,
                Err(err) => return Some(error_json(&err)),
            };
            Some(run_session_json(
                reg,
                session_id,
                owner,
                now,
                move |session| {
                    let raw = session
                        .editor()
                        .get_page_number_position_json(section)
                        .map_err(map_session_command_error)?;
                    let pos = parse_raw_json_value(&raw)?;
                    Ok(json!({ "ok": true, "pageNumberPosition": pos }))
                },
            ))
        }
        "getHeaderFooter" => {
            let section = match req_usize(obj, &["section", "sectionIndex", "sectionIdx"]) {
                Ok(v) => v,
                Err(err) => return Some(error_json(&err)),
            };
            Some(run_session_json(
                reg,
                session_id,
                owner,
                now,
                move |session| {
                    let raw = session
                        .editor()
                        .get_header_footer_json(section)
                        .map_err(map_session_command_error)?;
                    let header_footer = parse_raw_json_value(&raw)?;
                    Ok(json!({ "ok": true, "headerFooter": header_footer }))
                },
            ))
        }
        "getParagraphControls" => {
            let section = match req_usize(obj, &["section", "sectionIndex", "sectionIdx"]) {
                Ok(v) => v,
                Err(err) => return Some(error_json(&err)),
            };
            let para = match req_usize(obj, &["para", "paraIndex", "paraIdx", "paragraph"]) {
                Ok(v) => v,
                Err(err) => return Some(error_json(&err)),
            };
            Some(run_session_json(
                reg,
                session_id,
                owner,
                now,
                move |session| {
                    let raw = session
                        .editor()
                        .get_paragraph_controls_json(section, para)
                        .map_err(map_session_command_error)?;
                    let controls = parse_raw_json_value(&raw)?;
                    Ok(json!({ "ok": true, "controls": controls }))
                },
            ))
        }
        "getEquationProperties" => {
            let address = match parse_equation_address(obj) {
                Ok(address) => address,
                Err(err) => return Some(error_json(&err)),
            };
            Some(run_session_json(
                reg,
                session_id,
                owner,
                now,
                move |session| {
                    let props = session.get_equation_properties_at(
                        address.section,
                        address.para,
                        address.control_index,
                        &address.cell_path,
                        address.note_ref.as_ref(),
                        address.header_footer.as_ref(),
                    )?;
                    let mut val = serde_json::to_value(&props).map_err(|err| {
                        ConsorsOfficeError::CorruptedContainer(format!(
                            "수식 속성 직렬화 오류: {err}"
                        ))
                    })?;
                    if let Some(map) = val.as_object_mut() {
                        map.insert("ok".to_string(), Value::Bool(true));
                    }
                    Ok(val)
                },
            ))
        }
        "renderEquationPreview" => {
            let script = obj
                .get("script")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string();
            let font_size = obj
                .get("fontSize")
                .or_else(|| obj.get("font_size"))
                .and_then(Value::as_i64)
                .unwrap_or(1100);
            let color = obj.get("color").and_then(Value::as_u64).unwrap_or(0);
            let (font_size_hu, color) = match (i32::try_from(font_size), u32::try_from(color)) {
                (Ok(s), Ok(c)) => (s, c),
                _ => {
                    return Some(error_json(&ConsorsOfficeError::InvalidArgument(
                        "수식 미리보기 입력 범위가 올바르지 않습니다.".to_string(),
                    )))
                }
            };
            Some(run_session_json(
                reg,
                session_id,
                owner,
                now,
                move |_session| {
                    let svg = render_equation_preview_svg(&script, font_size_hu, color)?;
                    Ok(json!({ "ok": true, "svg": svg }))
                },
            ))
        }
        "fieldList" => Some(run_session_json(reg, session_id, owner, now, |session| {
            let raw = session
                .editor()
                .field_list_json()
                .map_err(map_session_command_error)?;
            let fields = parse_raw_json_value(&raw)?;
            Ok(json!({ "ok": true, "fields": fields }))
        })),
        "listCharts" => Some(run_session_json(reg, session_id, owner, now, |session| {
            let raw = session.list_charts_json();
            let value = parse_raw_json_value(&raw)?;
            Ok(
                json!({ "ok": true, "charts": value.get("charts").cloned().unwrap_or_else(|| json!([])) }),
            )
        })),
        "getChartDataByIndex" => {
            let index = match req_usize(obj, &["index"]) {
                Ok(v) => v,
                Err(err) => return Some(error_json(&err)),
            };
            Some(run_session_json(
                reg,
                session_id,
                owner,
                now,
                move |session| {
                    let raw = session.get_chart_data_json(index);
                    parse_raw_json_value(&raw)
                },
            ))
        }
        "listTrackChanges" => Some(run_session_json(reg, session_id, owner, now, |session| {
            let raw = session.list_track_changes_json();
            let value = parse_raw_json_value(&raw)?;
            Ok(
                json!({ "ok": true, "changes": value.get("changes").cloned().unwrap_or_else(|| json!([])) }),
            )
        })),
        "getFieldText" => {
            let name = match req_str(obj, &["name"]) {
                Ok(v) => v.to_string(),
                Err(err) => return Some(error_json(&err)),
            };
            Some(run_session_json(
                reg,
                session_id,
                owner,
                now,
                move |session| {
                    let text = session.editor().get_field_text(&name);
                    Ok(json!({ "ok": true, "text": text }))
                },
            ))
        }
        "getTableCell" => {
            let (section, para, table_index, row, col) = match (
                req_usize(obj, &["section", "sectionIndex", "sectionIdx"]),
                req_usize(obj, &["para", "paraIndex", "paraIdx", "paragraph"]),
                req_usize(obj, &["tableIndex", "table_index", "table"]),
                req_usize(obj, &["row"]),
                req_usize(obj, &["col"]),
            ) {
                (Ok(s), Ok(p), Ok(t), Ok(r), Ok(c)) => (s, p, t, r, c),
                (Err(e), _, _, _, _)
                | (_, Err(e), _, _, _)
                | (_, _, Err(e), _, _)
                | (_, _, _, Err(e), _)
                | (_, _, _, _, Err(e)) => return Some(error_json(&e)),
            };
            Some(run_session_json(
                reg,
                session_id,
                owner,
                now,
                move |session| {
                    let raw = session
                        .editor()
                        .get_table_cell_json(section, para, table_index, row, col)
                        .map_err(map_session_command_error)?;
                    let cell = parse_raw_json_value(&raw)?;
                    Ok(json!({ "ok": true, "cell": cell }))
                },
            ))
        }
        "getTableDimensions" => {
            let (section, para, table_index) = match (
                req_usize(obj, &["section", "sectionIndex", "sectionIdx"]),
                req_usize(obj, &["para", "paraIndex", "paraIdx", "paragraph"]),
                req_usize(obj, &["tableIndex", "table_index", "table"]),
            ) {
                (Ok(s), Ok(p), Ok(t)) => (s, p, t),
                (Err(e), _, _) | (_, Err(e), _) | (_, _, Err(e)) => return Some(error_json(&e)),
            };
            Some(run_session_json(
                reg,
                session_id,
                owner,
                now,
                move |session| {
                    let raw = session
                        .editor()
                        .get_table_dimensions_json(section, para, table_index)
                        .map_err(map_session_command_error)?;
                    let dimensions = parse_raw_json_value(&raw)?;
                    Ok(json!({ "ok": true, "dimensions": dimensions }))
                },
            ))
        }
        "getTableCellBboxes" => {
            let (section, para, table_index) = match (
                req_usize(obj, &["section", "sectionIndex", "sectionIdx"]),
                req_usize(obj, &["para", "paraIndex", "paraIdx", "paragraph"]),
                req_usize(obj, &["tableIndex", "table_index", "table"]),
            ) {
                (Ok(s), Ok(p), Ok(t)) => (s, p, t),
                (Err(e), _, _) | (_, Err(e), _) | (_, _, Err(e)) => return Some(error_json(&e)),
            };
            Some(run_session_json(
                reg,
                session_id,
                owner,
                now,
                move |session| {
                    let raw = session
                        .editor()
                        .get_table_cell_bboxes_json(section, para, table_index)
                        .map_err(map_session_command_error)?;
                    let bboxes = parse_raw_json_value(&raw)?;
                    Ok(json!({ "ok": true, "bboxes": bboxes }))
                },
            ))
        }
        "getTableCellBboxesByPath" => {
            let (section, para, cell_path) = match req_cell_path_target(obj) {
                Ok(v) => v,
                Err(err) => return Some(error_json(&err)),
            };
            Some(run_session_json(
                reg,
                session_id,
                owner,
                now,
                move |session| {
                    let bboxes =
                        session.get_table_cell_bboxes_at_path(section, para, &cell_path)?;
                    Ok(json!({ "ok": true, "bboxes": bboxes }))
                },
            ))
        }
        "getTableCellParaText" => {
            let (section, para, table_index, row, col, cell_para) = match (
                req_usize(obj, &["section", "sectionIndex", "sectionIdx"]),
                req_usize(obj, &["para", "paraIndex", "paraIdx", "paragraph"]),
                req_usize(obj, &["tableIndex", "table_index", "table"]),
                req_usize(obj, &["row"]),
                req_usize(obj, &["col"]),
                req_usize(obj, &["cellPara", "cell_para"]),
            ) {
                (Ok(s), Ok(p), Ok(t), Ok(r), Ok(c), Ok(cp)) => (s, p, t, r, c, cp),
                (Err(e), _, _, _, _, _)
                | (_, Err(e), _, _, _, _)
                | (_, _, Err(e), _, _, _)
                | (_, _, _, Err(e), _, _)
                | (_, _, _, _, Err(e), _)
                | (_, _, _, _, _, Err(e)) => return Some(error_json(&e)),
            };
            Some(run_session_json(
                reg,
                session_id,
                owner,
                now,
                move |session| {
                    let text = session
                        .editor()
                        .get_table_cell_para_text(section, para, table_index, row, col, cell_para)
                        .map_err(map_session_command_error)?;
                    Ok(json!({ "ok": true, "text": text }))
                },
            ))
        }
        "search" => {
            let query = match req_str(obj, &["query"]) {
                Ok(v) => v.to_string(),
                Err(err) => return Some(error_json(&err)),
            };
            Some(run_session_json(
                reg,
                session_id,
                owner,
                now,
                move |session| {
                    let raw = session
                        .editor()
                        .search_json(&query)
                        .map_err(map_session_command_error)?;
                    let hits = parse_raw_json_value(&raw)?;
                    Ok(json!({ "ok": true, "hits": hits }))
                },
            ))
        }
        "caretGeometry" | "getCaretRect" => {
            let (section, para, offset) = match (
                req_usize(obj, &["section", "sectionIndex", "sectionIdx"]),
                req_usize(obj, &["para", "paraIndex", "paraIdx", "paragraph"]),
                req_usize(obj, &["offset", "charOffset", "char_offset"]),
            ) {
                (Ok(s), Ok(p), Ok(o)) => (s, p, o),
                (Err(e), _, _) | (_, Err(e), _) | (_, _, Err(e)) => return Some(error_json(&e)),
            };
            Some(run_session_json(
                reg,
                session_id,
                owner,
                now,
                move |session| {
                    let raw = session
                        .editor()
                        .get_caret_rect_json(section, para, offset)
                        .map_err(map_session_command_error)?;
                    let rect = parse_raw_json_value(&raw)?;
                    Ok(json!({ "ok": true, "rect": rect }))
                },
            ))
        }
        "hitTestPoint" => {
            let (page, x, y) = match (
                req_usize(obj, &["page", "pageIndex", "page_index"]),
                req_f64(obj, &["x"]),
                req_f64(obj, &["y"]),
            ) {
                (Ok(p), Ok(x), Ok(y)) => (p, x, y),
                (Err(e), _, _) | (_, Err(e), _) | (_, _, Err(e)) => return Some(error_json(&e)),
            };
            Some(run_session_json(
                reg,
                session_id,
                owner,
                now,
                move |session| {
                    let pos = match session.editor().hit_test_point_json(page, x, y) {
                        Some(raw) => parse_raw_json_value(&raw)?,
                        None => Value::Null,
                    };
                    Ok(json!({ "ok": true, "pos": pos }))
                },
            ))
        }
        "selectionRects" => {
            let (s1, p1, o1, s2, p2, o2) = match (
                req_usize(obj, &["s1", "startSection"]),
                req_usize(obj, &["p1", "startPara"]),
                req_usize(obj, &["o1", "startOffset"]),
                req_usize(obj, &["s2", "endSection"]),
                req_usize(obj, &["p2", "endPara"]),
                req_usize(obj, &["o2", "endOffset"]),
            ) {
                (Ok(a), Ok(b), Ok(c), Ok(d), Ok(e), Ok(f)) => (a, b, c, d, e, f),
                (Err(e), _, _, _, _, _)
                | (_, Err(e), _, _, _, _)
                | (_, _, Err(e), _, _, _)
                | (_, _, _, Err(e), _, _)
                | (_, _, _, _, Err(e), _)
                | (_, _, _, _, _, Err(e)) => return Some(error_json(&e)),
            };
            Some(run_session_json(
                reg,
                session_id,
                owner,
                now,
                move |session| {
                    let raw = session
                        .editor()
                        .selection_rects_json(s1, p1, o1, s2, p2, o2)
                        .map_err(map_session_command_error)?;
                    let rects = parse_raw_json_value(&raw)?;
                    Ok(json!({ "ok": true, "rects": rects }))
                },
            ))
        }
        "validate" => {
            let profile = get_str(obj, &["profile"])
                .unwrap_or("structural")
                .to_string();
            Some(run_session_json(
                reg,
                session_id,
                owner,
                now,
                move |session| {
                    let raw = session
                        .editor()
                        .validate_json(&profile)
                        .map_err(map_session_command_error)?;
                    let report = parse_raw_json_value(&raw)?;
                    Ok(json!({ "ok": true, "report": report }))
                },
            ))
        }
        "scanThreats" => Some(run_session_json(reg, session_id, owner, now, |session| {
            let raw = session
                .editor()
                .scan_threats_json()
                .map_err(map_session_command_error)?;
            let report = parse_raw_json_value(&raw)?;
            Ok(json!({ "ok": true, "report": report }))
        })),
        "getEditorCache" => Some(run_session_json(reg, session_id, owner, now, |session| {
            let cache = session.build_editor_cache();
            Ok(json!({ "ok": true, "editorCache": cache }))
        })),
        "saveSnapshot" => {
            let requested_id = obj
                .get("snapshotId")
                .or_else(|| obj.get("snapshot_id"))
                .and_then(Value::as_u64);
            let max_total_bytes = reg.limits.max_total_bytes;
            Some(run_session_json(
                reg,
                session_id,
                owner,
                now,
                move |session| {
                    let doc_bytes = session.document_estimated_bytes();
                    let snap_budget = max_total_bytes.saturating_sub(doc_bytes);
                    let id = session.save_snapshot_with_budget(requested_id, snap_budget)?;
                    Ok(json!({ "ok": true, "snapshotId": id }))
                },
            ))
        }
        "discardSnapshot" => {
            let snapshot_id = match obj
                .get("snapshotId")
                .or_else(|| obj.get("snapshot_id"))
                .and_then(Value::as_u64)
            {
                Some(v) => v,
                None => {
                    return Some(error_json(&ConsorsOfficeError::InvalidArgument(
                        "JSON 'snapshotId' 필드가 필요합니다.".to_string(),
                    )))
                }
            };
            Some(run_session_json(
                reg,
                session_id,
                owner,
                now,
                move |session| {
                    let removed = session.discard_snapshot(snapshot_id);
                    Ok(json!({ "ok": true, "discarded": removed }))
                },
            ))
        }
        "undoStackSummary" => Some(run_session_json(reg, session_id, owner, now, |session| {
            let raw = session
                .editor()
                .undo_stack_summary_json()
                .map_err(map_session_command_error)?;
            let frames = parse_raw_json_value(&raw)?;
            Ok(json!({ "ok": true, "frames": frames }))
        })),
        "getMemos" => Some(run_session_json(reg, session_id, owner, now, |session| {
            Ok(json!({
                "ok": true,
                "memos": session.memos_with_pages(),
                "memoShapes": session.memo_shapes(),
            }))
        })),
        _ => None,
    }
}

fn try_dispatch_mutation(
    reg: &Registry,
    session_id: &str,
    op: &str,
    obj: &Map<String, Value>,
    owner: &str,
    now: Instant,
) -> Option<String> {
    let delta_opts = MutationDeltaOpts {
        dirty_max: parse_include_dirty_max(obj),
        caret: parse_caret_query(obj),
        cache_sync: parse_include_cache_sync(obj),
    };

    match op {
        "setNoteObjectProperties" => {
            let note_ref = match parse_note_ref(obj) {
                Ok(v) => v,
                Err(err) => return Some(error_json(&err)),
            };
            let object_type = match parse_note_object_type(obj, None) {
                Ok(v) => v,
                Err(err) => return Some(error_json(&err)),
            };
            let patch = match parse_note_patch(obj) {
                Ok(v) => v,
                Err(err) => return Some(error_json(&err)),
            };
            Some(run_mutation(
                reg,
                session_id,
                owner,
                now,
                delta_opts,
                move |session| {
                    let result =
                        session.set_note_object_properties(&note_ref, &object_type, &patch)?;
                    Ok(Some(result))
                },
            ))
        }
        "setNoteEquationProperties" => {
            let note_ref = match parse_note_ref(obj) {
                Ok(v) => v,
                Err(err) => return Some(error_json(&err)),
            };
            let patch = match parse_note_patch(obj) {
                Ok(v) => v,
                Err(err) => return Some(error_json(&err)),
            };
            Some(run_mutation(
                reg,
                session_id,
                owner,
                now,
                delta_opts,
                move |session| {
                    let props = session.set_note_equation_properties(&note_ref, &patch)?;
                    let mut val = serde_json::to_value(&props).map_err(|err| {
                        ConsorsOfficeError::CorruptedContainer(format!(
                            "수식 속성 직렬화 오류: {err}"
                        ))
                    })?;
                    if let Some(map) = val.as_object_mut() {
                        map.insert("ok".to_string(), Value::Bool(true));
                    }
                    Ok(Some(val))
                },
            ))
        }
        "deleteNoteObject" => {
            let note_ref = match parse_note_ref(obj) {
                Ok(v) => v,
                Err(err) => return Some(error_json(&err)),
            };
            let object_type = match parse_note_object_type(obj, None) {
                Ok(v) => v,
                Err(err) => return Some(error_json(&err)),
            };
            Some(run_mutation(
                reg,
                session_id,
                owner,
                now,
                delta_opts,
                move |session| {
                    let result = session.delete_note_object(&note_ref, &object_type)?;
                    Ok(Some(result))
                },
            ))
        }
        "cutNoteObject" => {
            let note_ref = match parse_note_ref(obj) {
                Ok(v) => v,
                Err(err) => return Some(error_json(&err)),
            };
            let object_type = match parse_note_object_type(obj, None) {
                Ok(v) => v,
                Err(err) => return Some(error_json(&err)),
            };
            Some(run_mutation(
                reg,
                session_id,
                owner,
                now,
                delta_opts,
                move |session| {
                    let result = session.cut_note_object(&note_ref, &object_type)?;
                    Ok(Some(result))
                },
            ))
        }
        "moveNoteObject" => {
            let note_ref = match parse_note_ref(obj) {
                Ok(v) => v,
                Err(err) => return Some(error_json(&err)),
            };
            let object_type = match parse_note_object_type(obj, None) {
                Ok(v) => v,
                Err(err) => return Some(error_json(&err)),
            };
            let target_para = match req_usize(
                obj,
                &["targetNoteParaIdx", "target_note_para_idx", "targetParaIdx"],
            ) {
                Ok(v) => v,
                Err(err) => return Some(error_json(&err)),
            };
            let target_run = get_usize(obj, &["targetRunIndex", "target_run_index"]);
            Some(run_mutation(
                reg,
                session_id,
                owner,
                now,
                delta_opts,
                move |session| {
                    let result = session.move_note_object(
                        &note_ref,
                        &object_type,
                        target_para,
                        target_run,
                    )?;
                    Ok(Some(result))
                },
            ))
        }
        "resizeNoteObject" => {
            let note_ref = match parse_note_ref(obj) {
                Ok(v) => v,
                Err(err) => return Some(error_json(&err)),
            };
            let object_type = match parse_note_object_type(obj, None) {
                Ok(v) => v,
                Err(err) => return Some(error_json(&err)),
            };
            let width = obj
                .get("width")
                .and_then(Value::as_i64)
                .and_then(|v| i32::try_from(v).ok());
            let height = obj
                .get("height")
                .and_then(Value::as_i64)
                .and_then(|v| i32::try_from(v).ok());
            if obj.get("width").is_some_and(|v| v.as_i64().is_none())
                || obj.get("height").is_some_and(|v| v.as_i64().is_none())
            {
                return Some(error_json(&ConsorsOfficeError::InvalidArgument(
                    "width/height는 정수(HWPUNIT)여야 합니다.".to_string(),
                )));
            }
            Some(run_mutation(
                reg,
                session_id,
                owner,
                now,
                delta_opts,
                move |session| {
                    let result =
                        session.resize_note_object(&note_ref, &object_type, width, height)?;
                    Ok(Some(result))
                },
            ))
        }
        "insertClickHere" => {
            let section = match req_usize(obj, &["section", "sectionIndex", "sectionIdx"]) {
                Ok(v) => v,
                Err(err) => return Some(error_json(&err)),
            };
            let para = match req_usize(obj, &["para", "paraIndex", "paraIdx", "paragraphIndex"]) {
                Ok(v) => v,
                Err(err) => return Some(error_json(&err)),
            };
            let char_offset = get_usize(obj, &["charOffset", "char_offset", "offset"]).unwrap_or(0);
            let guide = get_str(obj, &["guide"]).unwrap_or("").to_string();
            let memo = get_str(obj, &["memo"]).unwrap_or("").to_string();
            let name = get_str(obj, &["name"]).unwrap_or("").to_string();
            let editable = get_bool(obj, &["editable"]).unwrap_or(true);
            Some(run_mutation(
                reg,
                session_id,
                owner,
                now,
                delta_opts,
                move |session| {
                    let result = session.insert_click_here_field(
                        section,
                        para,
                        char_offset,
                        &guide,
                        &memo,
                        &name,
                        editable,
                    )?;
                    Ok(Some(serde_json::to_value(result).map_err(|err| {
                        ConsorsOfficeError::CorruptedContainer(format!(
                            "누름틀 삽입 결과 직렬화 오류: {err}"
                        ))
                    })?))
                },
            ))
        }
        "updateClickHere" => {
            let field_id = match obj
                .get("fieldId")
                .or_else(|| obj.get("field_id"))
                .and_then(Value::as_u64)
            {
                Some(v) => v,
                None => {
                    return Some(error_json(&ConsorsOfficeError::InvalidArgument(
                        "JSON 'fieldId' 필드가 필요합니다.".to_string(),
                    )))
                }
            };
            let guide = get_str(obj, &["guide"]).unwrap_or("").to_string();
            let memo = get_str(obj, &["memo"]).unwrap_or("").to_string();
            let name = get_str(obj, &["name"]).unwrap_or("").to_string();
            let editable = get_bool(obj, &["editable"]).unwrap_or(true);
            Some(run_mutation(
                reg,
                session_id,
                owner,
                now,
                delta_opts,
                move |session| {
                    let result = session
                        .update_click_here_field(field_id, &guide, &memo, &name, editable)?;
                    Ok(Some(serde_json::to_value(result).map_err(|err| {
                        ConsorsOfficeError::CorruptedContainer(format!(
                            "누름틀 속성 직렬화 오류: {err}"
                        ))
                    })?))
                },
            ))
        }
        "removeClickHere" => {
            let field_id = match obj
                .get("fieldId")
                .or_else(|| obj.get("field_id"))
                .and_then(Value::as_u64)
            {
                Some(v) => v,
                None => {
                    return Some(error_json(&ConsorsOfficeError::InvalidArgument(
                        "JSON 'fieldId' 필드가 필요합니다.".to_string(),
                    )))
                }
            };
            Some(run_mutation(
                reg,
                session_id,
                owner,
                now,
                delta_opts,
                move |session| {
                    session.remove_field_by_id(field_id)?;
                    Ok(Some(json!({ "ok": true })))
                },
            ))
        }
        "removeFieldAt" => {
            let section = match req_usize(obj, &["section", "sectionIndex", "sectionIdx"]) {
                Ok(v) => v,
                Err(err) => return Some(error_json(&err)),
            };
            let para = match req_usize(obj, &["para", "paraIndex", "paraIdx", "paragraphIndex"]) {
                Ok(v) => v,
                Err(err) => return Some(error_json(&err)),
            };
            let char_offset = get_usize(obj, &["charOffset", "char_offset", "offset"]).unwrap_or(0);
            Some(run_mutation(
                reg,
                session_id,
                owner,
                now,
                delta_opts,
                move |session| {
                    session.remove_field_at_offset(section, para, char_offset)?;
                    Ok(Some(json!({ "ok": true })))
                },
            ))
        }
        "insertHyperlink" => {
            let section = match req_usize(obj, &["section", "sectionIndex", "sectionIdx"]) {
                Ok(v) => v,
                Err(err) => return Some(error_json(&err)),
            };
            let para = match req_usize(obj, &["para", "paraIndex", "paraIdx", "paragraphIndex"]) {
                Ok(v) => v,
                Err(err) => return Some(error_json(&err)),
            };
            let start = get_usize(obj, &["start", "startOffset", "start_offset"]).unwrap_or(0);
            let end = get_usize(obj, &["end", "endOffset", "end_offset"]).unwrap_or(start);
            let uri = get_str(obj, &["uri", "url"]).unwrap_or("").to_string();
            let cell_path = match obj.get("cellPath").or_else(|| obj.get("cell_path")) {
                Some(value) => match parse_cell_path_steps(value) {
                    Ok(path) => path,
                    Err(err) => return Some(error_json(&err)),
                },
                None => Vec::new(),
            };
            Some(run_mutation(
                reg,
                session_id,
                owner,
                now,
                delta_opts,
                move |session| {
                    let result = session
                        .insert_hyperlink_field_at(section, para, start, end, &uri, &cell_path)?;
                    Ok(Some(serde_json::to_value(result).map_err(|err| {
                        ConsorsOfficeError::CorruptedContainer(format!(
                            "하이퍼링크 삽입 결과 직렬화 오류: {err}"
                        ))
                    })?))
                },
            ))
        }
        "updateHyperlink" => {
            let field_id = match obj
                .get("fieldId")
                .or_else(|| obj.get("field_id"))
                .and_then(Value::as_u64)
            {
                Some(v) => v,
                None => {
                    return Some(error_json(&ConsorsOfficeError::InvalidArgument(
                        "JSON 'fieldId' 필드가 필요합니다.".to_string(),
                    )))
                }
            };
            let uri = obj
                .get("uri")
                .or_else(|| obj.get("url"))
                .and_then(Value::as_str)
                .map(ToOwned::to_owned);
            let text = obj
                .get("text")
                .or_else(|| obj.get("displayText"))
                .and_then(Value::as_str)
                .map(ToOwned::to_owned);
            Some(run_mutation(
                reg,
                session_id,
                owner,
                now,
                delta_opts,
                move |session| {
                    session.update_hyperlink_field(field_id, uri.as_deref(), text.as_deref())?;
                    Ok(Some(json!({ "ok": true })))
                },
            ))
        }
        "removeHyperlink" => {
            let field_id = match obj
                .get("fieldId")
                .or_else(|| obj.get("field_id"))
                .and_then(Value::as_u64)
            {
                Some(v) => v,
                None => {
                    return Some(error_json(&ConsorsOfficeError::InvalidArgument(
                        "JSON 'fieldId' 필드가 필요합니다.".to_string(),
                    )))
                }
            };
            let keep_text = get_bool(obj, &["keepText", "keep_text"]).unwrap_or(true);
            Some(run_mutation(
                reg,
                session_id,
                owner,
                now,
                delta_opts,
                move |session| {
                    session.remove_hyperlink_field(field_id, keep_text)?;
                    Ok(Some(json!({ "ok": true })))
                },
            ))
        }
        "setEquationProperties" => {
            let address = match parse_equation_address(obj) {
                Ok(address) => address,
                Err(err) => return Some(error_json(&err)),
            };
            let patch = match obj
                .get("properties")
                .or_else(|| obj.get("props"))
                .or_else(|| obj.get("patch"))
            {
                Some(Value::String(raw)) => match serde_json::from_str::<Value>(raw) {
                    Ok(val) => val,
                    Err(err) => {
                        return Some(error_json(&ConsorsOfficeError::InvalidArgument(format!(
                            "수식 속성 JSON 오류: {err}"
                        ))))
                    }
                },
                Some(value) => value.clone(),
                None => {
                    let mut map = Map::new();
                    for key in [
                        "script",
                        "fontSize",
                        "color",
                        "treatAsChar",
                        "width",
                        "height",
                    ] {
                        if let Some(value) = obj.get(key) {
                            map.insert(key.to_string(), value.clone());
                        }
                    }
                    Value::Object(map)
                }
            };
            Some(run_mutation(
                reg,
                session_id,
                owner,
                now,
                delta_opts,
                move |session| {
                    let props = session.set_equation_properties_at(
                        address.section,
                        address.para,
                        address.control_index,
                        &address.cell_path,
                        address.note_ref.as_ref(),
                        address.header_footer.as_ref(),
                        &patch,
                    )?;
                    let mut val = serde_json::to_value(&props).map_err(|err| {
                        ConsorsOfficeError::CorruptedContainer(format!(
                            "수식 속성 직렬화 오류: {err}"
                        ))
                    })?;
                    if let Some(map) = val.as_object_mut() {
                        map.insert("ok".to_string(), Value::Bool(true));
                    }
                    Ok(Some(val))
                },
            ))
        }
        "deleteEquation" | "deleteEquationControl" | "deleteEquationAt" => {
            let address = match parse_equation_address(obj) {
                Ok(address) => address,
                Err(err) => return Some(error_json(&err)),
            };
            Some(run_mutation(
                reg,
                session_id,
                owner,
                now,
                delta_opts,
                move |session| {
                    session.delete_equation_control_at(
                        address.section,
                        address.para,
                        address.control_index,
                        &address.cell_path,
                        address.note_ref.as_ref(),
                        address.header_footer.as_ref(),
                    )?;
                    Ok(Some(json!({ "ok": true })))
                },
            ))
        }
        "setPictureProperties" => {
            let (section, para) = match (
                req_usize(obj, &["section", "sectionIndex", "sectionIdx"]),
                req_usize(obj, &["para", "paraIndex", "paraIdx", "paragraph"]),
            ) {
                (Ok(s), Ok(p)) => (s, p),
                (Err(e), _) | (_, Err(e)) => return Some(error_json(&e)),
            };
            let control_index =
                get_usize(obj, &["controlIndex", "control_index", "controlIdx", "ci"]).unwrap_or(0);
            let patch = obj
                .get("patch")
                .or_else(|| obj.get("properties"))
                .cloned()
                .unwrap_or_else(|| json!({}));
            Some(run_mutation(
                reg,
                session_id,
                owner,
                now,
                delta_opts,
                move |session| {
                    let result =
                        session.set_picture_properties(section, para, control_index, &patch)?;
                    Ok(Some(result))
                },
            ))
        }
        "setShapeProperties" => {
            let (section, para) = match (
                req_usize(obj, &["section", "sectionIndex", "sectionIdx"]),
                req_usize(obj, &["para", "paraIndex", "paraIdx", "paragraph"]),
            ) {
                (Ok(s), Ok(p)) => (s, p),
                (Err(e), _) | (_, Err(e)) => return Some(error_json(&e)),
            };
            let control_index =
                get_usize(obj, &["controlIndex", "control_index", "controlIdx", "ci"]).unwrap_or(0);
            let patch = obj
                .get("patch")
                .or_else(|| obj.get("properties"))
                .cloned()
                .unwrap_or_else(|| json!({}));
            Some(run_mutation(
                reg,
                session_id,
                owner,
                now,
                delta_opts,
                move |session| {
                    let result =
                        session.set_shape_properties(section, para, control_index, &patch)?;
                    Ok(Some(result))
                },
            ))
        }
        "setCellPictureProperties" => {
            let (section, para) = match (
                req_usize(obj, &["section", "sectionIndex", "sectionIdx"]),
                req_usize(obj, &["para", "paraIndex", "paraIdx", "paragraph"]),
            ) {
                (Ok(s), Ok(p)) => (s, p),
                (Err(e), _) | (_, Err(e)) => return Some(error_json(&e)),
            };
            let cell_path = match parse_cell_path_arg(obj) {
                Ok(path) => path,
                Err(err) => return Some(error_json(&err)),
            };
            let control_index = get_usize(
                obj,
                &[
                    "innerControlIdx",
                    "innerControlIndex",
                    "controlIndex",
                    "controlIdx",
                    "ci",
                ],
            )
            .unwrap_or(0);
            let patch = obj
                .get("patch")
                .or_else(|| obj.get("properties"))
                .cloned()
                .unwrap_or_else(|| json!({}));
            Some(run_mutation(
                reg,
                session_id,
                owner,
                now,
                delta_opts,
                move |session| {
                    let result = session.set_cell_picture_properties(
                        section,
                        para,
                        &cell_path,
                        control_index,
                        &patch,
                    )?;
                    Ok(Some(result))
                },
            ))
        }
        "setCellShapeProperties" => {
            let (section, para) = match (
                req_usize(obj, &["section", "sectionIndex", "sectionIdx"]),
                req_usize(obj, &["para", "paraIndex", "paraIdx", "paragraph"]),
            ) {
                (Ok(s), Ok(p)) => (s, p),
                (Err(e), _) | (_, Err(e)) => return Some(error_json(&e)),
            };
            let cell_path = match parse_cell_path_arg(obj) {
                Ok(path) => path,
                Err(err) => return Some(error_json(&err)),
            };
            let control_index = get_usize(
                obj,
                &[
                    "innerControlIdx",
                    "innerControlIndex",
                    "controlIndex",
                    "controlIdx",
                    "ci",
                ],
            )
            .unwrap_or(0);
            let patch = obj
                .get("patch")
                .or_else(|| obj.get("properties"))
                .cloned()
                .unwrap_or_else(|| json!({}));
            Some(run_mutation(
                reg,
                session_id,
                owner,
                now,
                delta_opts,
                move |session| {
                    let result = session.set_cell_shape_properties(
                        section,
                        para,
                        &cell_path,
                        control_index,
                        &patch,
                    )?;
                    Ok(Some(result))
                },
            ))
        }
        "setHeaderFooterPictureProperties" => {
            let (section, para) = match (
                req_usize(obj, &["section", "sectionIndex", "sectionIdx"]),
                req_usize(obj, &["para", "paraIndex", "paraIdx", "paragraph"]),
            ) {
                (Ok(s), Ok(p)) => (s, p),
                (Err(e), _) | (_, Err(e)) => return Some(error_json(&e)),
            };
            let (kind, definition_index) = match parse_header_footer_target(obj) {
                Ok(target) => target,
                Err(err) => return Some(error_json(&err)),
            };
            let control_index = get_usize(
                obj,
                &[
                    "controlIndex",
                    "controlIdx",
                    "innerControlIdx",
                    "innerControlIndex",
                    "ci",
                ],
            )
            .unwrap_or(0);
            let patch = obj
                .get("patch")
                .or_else(|| obj.get("properties"))
                .cloned()
                .unwrap_or_else(|| json!({}));
            Some(run_mutation(
                reg,
                session_id,
                owner,
                now,
                delta_opts,
                move |session| {
                    let result = session.set_header_footer_picture_properties(
                        section,
                        kind,
                        definition_index,
                        para,
                        control_index,
                        &patch,
                    )?;
                    Ok(Some(result))
                },
            ))
        }
        "setHeaderFooterShapeProperties" => {
            let (section, para) = match (
                req_usize(obj, &["section", "sectionIndex", "sectionIdx"]),
                req_usize(obj, &["para", "paraIndex", "paraIdx", "paragraph"]),
            ) {
                (Ok(s), Ok(p)) => (s, p),
                (Err(e), _) | (_, Err(e)) => return Some(error_json(&e)),
            };
            let (kind, definition_index) = match parse_header_footer_target(obj) {
                Ok(target) => target,
                Err(err) => return Some(error_json(&err)),
            };
            let control_index = get_usize(
                obj,
                &[
                    "controlIndex",
                    "controlIdx",
                    "innerControlIdx",
                    "innerControlIndex",
                    "ci",
                ],
            )
            .unwrap_or(0);
            let patch = obj
                .get("patch")
                .or_else(|| obj.get("properties"))
                .cloned()
                .unwrap_or_else(|| json!({}));
            Some(run_mutation(
                reg,
                session_id,
                owner,
                now,
                delta_opts,
                move |session| {
                    let result = session.set_header_footer_shape_properties(
                        section,
                        kind,
                        definition_index,
                        para,
                        control_index,
                        &patch,
                    )?;
                    Ok(Some(result))
                },
            ))
        }
        "setDocumentSummary" => {
            let field = |key: &str,
                         alias: &str,
                         allow_newlines: bool|
             -> Result<String, ConsorsOfficeError> {
                let raw = obj
                    .get(key)
                    .or_else(|| obj.get(alias))
                    .and_then(Value::as_str)
                    .ok_or_else(|| {
                        ConsorsOfficeError::InvalidArgument(format!(
                            "JSON '{key}' 문자열 필드가 필요합니다."
                        ))
                    })?;
                validate_summary_field(key, raw, allow_newlines)
            };
            let opt_field =
                |key: &str, allow_newlines: bool| -> Result<Option<String>, ConsorsOfficeError> {
                    match obj.get(key).and_then(Value::as_str) {
                        Some(raw) => validate_summary_field(key, raw, allow_newlines).map(Some),
                        None => Ok(None),
                    }
                };
            let (title, author, subject, keywords, date, description) = match (
                field("title", "title", false),
                field("author", "author", false),
                field("subject", "subject", false),
                field("keywords", "keywords", true),
                opt_field("date", false),
                opt_field("description", true),
            ) {
                (Ok(t), Ok(a), Ok(s), Ok(k), Ok(d), Ok(desc)) => (t, a, s, k, d, desc),
                (Err(e), _, _, _, _, _)
                | (_, Err(e), _, _, _, _)
                | (_, _, Err(e), _, _, _)
                | (_, _, _, Err(e), _, _)
                | (_, _, _, _, Err(e), _)
                | (_, _, _, _, _, Err(e)) => return Some(error_json(&e)),
            };
            Some(run_mutation(
                reg,
                session_id,
                owner,
                now,
                delta_opts,
                move |session| {
                    if let Some(desc) = description {
                        session.set_summary_description(desc);
                    }
                    let summary = &mut session.editor_mut().core_mut().document_mut().summary;
                    summary.title = title;
                    summary.author = author;
                    summary.subject = subject;
                    summary.keywords = keywords;
                    if let Some(d) = date {
                        summary.created = d;
                    }
                    Ok(Some(json!({ "ok": true })))
                },
            ))
        }
        "restoreSnapshot" => {
            let snapshot_id = match obj
                .get("snapshotId")
                .or_else(|| obj.get("snapshot_id"))
                .and_then(Value::as_u64)
            {
                Some(v) => v,
                None => {
                    return Some(error_json(&ConsorsOfficeError::InvalidArgument(
                        "JSON 'snapshotId' 필드가 필요합니다.".to_string(),
                    )))
                }
            };
            Some(run_mutation(
                reg,
                session_id,
                owner,
                now,
                delta_opts,
                move |session| Ok(Some(Value::Bool(session.restore_snapshot(snapshot_id)))),
            ))
        }
        "executeCommand" => {
            let cmd_json = match req_json_string_or_value(obj, &["command", "cmd", "commandJson"]) {
                Ok(s) => s,
                Err(err) => return Some(error_json(&err)),
            };
            let extended_table = match try_extract_extended_insert_table(&cmd_json) {
                Ok(v) => v,
                Err(err) => return Some(error_json(&err)),
            };
            Some(run_mutation(
                reg,
                session_id,
                owner,
                now,
                delta_opts,
                move |session| {
                    if let Some(req) = extended_table {
                        let report = session.create_table_with_properties(&req)?;
                        let val = serde_json::to_value(&report).map_err(|err| {
                            ConsorsOfficeError::CorruptedContainer(format!(
                                "표 생성 결과 직렬화 오류: {err}"
                            ))
                        })?;
                        return Ok(Some(val));
                    }
                    session
                        .editor_mut()
                        .execute_command_json(&cmd_json)
                        .map_err(map_session_command_error)?;
                    Ok(None)
                },
            ))
        }
        "createTable" => {
            let (section, para, rows_u, cols_u) = match (
                req_usize(obj, &["section", "sectionIndex", "sectionIdx"]),
                req_usize(
                    obj,
                    &[
                        "para",
                        "paraIndex",
                        "paraIdx",
                        "paragraph",
                        "paragraph_index",
                    ],
                ),
                req_usize(obj, &["rows", "rowCount", "row_count"]),
                req_usize(obj, &["cols", "colCount", "col_count"]),
            ) {
                (Ok(s), Ok(p), Ok(r), Ok(c)) => (s, p, r, c),
                (Err(e), _, _, _) | (_, Err(e), _, _) | (_, _, Err(e), _) | (_, _, _, Err(e)) => {
                    return Some(error_json(&e))
                }
            };
            let (rows, cols) = match (u16::try_from(rows_u), u16::try_from(cols_u)) {
                (Ok(r), Ok(c)) => (r, c),
                _ => {
                    return Some(error_json(&ConsorsOfficeError::InvalidArgument(
                        "표 행/열 크기가 허용 범위를 초과했습니다.".to_string(),
                    )))
                }
            };
            let page_break = match parse_optional_page_break(obj) {
                Ok(v) => v,
                Err(err) => return Some(error_json(&err)),
            };
            let cell_spacing_hu = match parse_optional_cell_spacing(obj) {
                Ok(v) => v,
                Err(err) => return Some(error_json(&err)),
            };
            let req = HwpCreateTableRequest {
                section,
                para,
                rows,
                cols,
                treat_as_char: get_bool(obj, &["treatAsChar", "treat_as_char"]),
                repeat_header: get_bool(obj, &["repeatHeader", "repeat_header"]),
                page_break,
                cell_spacing_hu,
            };
            Some(run_mutation(
                reg,
                session_id,
                owner,
                now,
                delta_opts,
                move |session| {
                    let report = session.create_table_with_properties(&req)?;
                    let val = serde_json::to_value(&report).map_err(|err| {
                        ConsorsOfficeError::CorruptedContainer(format!(
                            "표 생성 결과 직렬화 오류: {err}"
                        ))
                    })?;
                    Ok(Some(val))
                },
            ))
        }
        "setTableProperties" => {
            let target = match parse_table_target(obj) {
                Ok(t) => t,
                Err(err) => return Some(error_json(&err)),
            };
            let props_obj = obj
                .get("properties")
                .or_else(|| obj.get("props"))
                .and_then(Value::as_object)
                .unwrap_or(obj);
            let page_break = match parse_optional_page_break(props_obj) {
                Ok(v) => v,
                Err(err) => return Some(error_json(&err)),
            };
            let cell_spacing_hu = match parse_optional_cell_spacing(props_obj) {
                Ok(v) => v,
                Err(err) => return Some(error_json(&err)),
            };
            let treat_as_char = get_bool(props_obj, &["treatAsChar", "treat_as_char"]);
            let repeat_header = get_bool(props_obj, &["repeatHeader", "repeat_header"]);
            let expected_document_generation = get_u64(
                obj,
                &[
                    "expectedDocumentGeneration",
                    "expected_document_generation",
                    "expectedRevision",
                ],
            );
            Some(run_mutation(
                reg,
                session_id,
                owner,
                now,
                delta_opts,
                move |session| {
                    let (section, para, table_index) = target.resolve(session)?;
                    let req = HwpSetTablePropertiesRequest {
                        section,
                        para,
                        table_index,
                        treat_as_char,
                        repeat_header,
                        page_break,
                        cell_spacing_hu,
                        expected_document_generation,
                    };
                    let report = session.set_table_properties(&req)?;
                    let val = serde_json::to_value(&report).map_err(|err| {
                        ConsorsOfficeError::CorruptedContainer(format!(
                            "표 속성 직렬화 오류: {err}"
                        ))
                    })?;
                    Ok(Some(val))
                },
            ))
        }
        "patchTableRows" => {
            let target = match parse_table_target(obj) {
                Ok(t) => t,
                Err(err) => return Some(error_json(&err)),
            };
            let rows = match parse_table_row_patches(obj) {
                Ok(r) => r,
                Err(err) => return Some(error_json(&err)),
            };
            let page_break = match parse_optional_page_break(obj) {
                Ok(v) => v,
                Err(err) => return Some(error_json(&err)),
            };
            let preserve_multi_page_layout = get_bool(
                obj,
                &["preserveMultiPageLayout", "preserve_multi_page_layout"],
            )
            .unwrap_or(true);
            let treat_as_char = get_bool(obj, &["treatAsChar", "treat_as_char"]);
            let repeat_header = get_bool(obj, &["repeatHeader", "repeat_header"]);
            let expected_document_generation = get_u64(
                obj,
                &[
                    "expectedDocumentGeneration",
                    "expected_document_generation",
                    "expectedRevision",
                ],
            );
            Some(run_mutation(
                reg,
                session_id,
                owner,
                now,
                delta_opts,
                move |session| {
                    let (section, para, table_index) = target.resolve(session)?;
                    let req = HwpTableRowsPatchRequest {
                        section,
                        para,
                        table_index,
                        rows,
                        preserve_multi_page_layout,
                        treat_as_char,
                        repeat_header,
                        page_break,
                        expected_document_generation,
                    };
                    let res = session.patch_table_rows(&req)?;
                    let val = serde_json::to_value(&res).map_err(|err| {
                        ConsorsOfficeError::CorruptedContainer(format!(
                            "표 배치 패치 결과 직렬화 오류: {err}"
                        ))
                    })?;
                    Ok(Some(val))
                },
            ))
        }
        "executeBatch" => {
            let cmds = match obj.get("commands").and_then(Value::as_array) {
                Some(arr) => arr.clone(),
                None => {
                    return Some(error_json(&ConsorsOfficeError::InvalidArgument(
                        "JSON 'commands' 배열 필드가 필요합니다.".to_string(),
                    )))
                }
            };
            let label = get_str(obj, &["label"]).unwrap_or("batch").to_string();
            Some(run_mutation(
                reg,
                session_id,
                owner,
                now,
                delta_opts,
                move |session| {
                    session.execute_batch(&label, &cmds)?;
                    Ok(Some(json!({ "executed": cmds.len() })))
                },
            ))
        }
        "beginTransaction" => {
            let label = get_str(obj, &["label"])
                .unwrap_or("transaction")
                .to_string();
            Some(run_mutation(
                reg,
                session_id,
                owner,
                now,
                delta_opts,
                move |session| {
                    session.editor_mut().begin_transaction(&label);
                    Ok(None)
                },
            ))
        }
        "commitTransaction" => Some(run_mutation(
            reg,
            session_id,
            owner,
            now,
            delta_opts,
            |session| {
                let committed = session
                    .editor_mut()
                    .commit_transaction()
                    .map_err(map_session_command_error)?;
                Ok(Some(Value::Bool(committed)))
            },
        )),
        "rollbackTransaction" => Some(run_mutation(
            reg,
            session_id,
            owner,
            now,
            delta_opts,
            |session| {
                let rolled_back = session
                    .editor_mut()
                    .rollback_transaction()
                    .map_err(map_session_command_error)?;
                Ok(Some(Value::Bool(rolled_back)))
            },
        )),
        "undo" => Some(run_mutation(
            reg,
            session_id,
            owner,
            now,
            delta_opts,
            |session| Ok(Some(Value::Bool(session.editor_mut().undo()))),
        )),
        "redo" => Some(run_mutation(
            reg,
            session_id,
            owner,
            now,
            delta_opts,
            |session| Ok(Some(Value::Bool(session.editor_mut().redo()))),
        )),
        "convertToEditable" => Some(run_mutation(
            reg,
            session_id,
            owner,
            now,
            delta_opts,
            |session| {
                let changed = session
                    .editor_mut()
                    .convert_to_editable()
                    .map_err(map_session_command_error)?;
                Ok(Some(Value::Bool(changed)))
            },
        )),
        "applyStyle" => {
            let (section, para, style_id) = match (
                req_usize(obj, &["section", "sectionIndex", "sectionIdx"]),
                req_usize(obj, &["para", "paraIndex", "paraIdx", "paragraph"]),
                req_usize(obj, &["styleId", "style_id"]).and_then(|v| {
                    u16::try_from(v).map_err(|_| {
                        ConsorsOfficeError::InvalidArgument(
                            "styleId는 0..=65535 범위여야 합니다.".to_string(),
                        )
                    })
                }),
            ) {
                (Ok(s), Ok(p), Ok(id)) => (s, p, id),
                (Err(e), _, _) | (_, Err(e), _) | (_, _, Err(e)) => return Some(error_json(&e)),
            };
            Some(run_mutation(
                reg,
                session_id,
                owner,
                now,
                delta_opts,
                move |session| {
                    let raw = session
                        .editor_mut()
                        .apply_style(section, para, style_id)
                        .map_err(map_session_command_error)?;
                    Ok(Some(parse_raw_json_value(&raw)?))
                },
            ))
        }
        "applyCharFormat" => {
            let spec_json = match req_json_string_or_value(obj, &["spec", "specJson", "format"]) {
                Ok(s) => s,
                Err(err) => return Some(error_json(&err)),
            };
            Some(run_mutation(
                reg,
                session_id,
                owner,
                now,
                delta_opts,
                move |session| {
                    let raw = session.apply_char_format_extended(&spec_json)?;
                    Ok(Some(parse_raw_json_value(&raw)?))
                },
            ))
        }
        "applyParaFormat" => {
            let spec_json = match req_json_string_or_value(obj, &["spec", "specJson", "format"]) {
                Ok(s) => s,
                Err(err) => return Some(error_json(&err)),
            };
            Some(run_mutation(
                reg,
                session_id,
                owner,
                now,
                delta_opts,
                move |session| {
                    let raw = session.apply_para_format_extended(&spec_json)?;
                    Ok(Some(parse_raw_json_value(&raw)?))
                },
            ))
        }
        "applyCharFormatInCell" => {
            let (section, para, table_index, row, col, cell_para, start_char, end_char, props_json) =
                match (
                    req_usize(obj, &["section", "sectionIndex", "sectionIdx"]),
                    req_usize(obj, &["para", "paraIndex", "paraIdx", "paragraph"]),
                    req_usize(obj, &["tableIndex", "table_index", "table"]),
                    req_usize(obj, &["row"]),
                    req_usize(obj, &["col"]),
                    req_usize(obj, &["cellPara", "cell_para"]),
                    req_usize(obj, &["startChar", "start_char", "start"]),
                    req_usize(obj, &["endChar", "end_char", "end"]),
                    req_json_string_or_value(obj, &["props", "propsJson", "format", "spec"]),
                ) {
                    (Ok(s), Ok(p), Ok(t), Ok(r), Ok(c), Ok(cp), Ok(st), Ok(en), Ok(pj)) => {
                        (s, p, t, r, c, cp, st, en, pj)
                    }
                    (Err(e), _, _, _, _, _, _, _, _)
                    | (_, Err(e), _, _, _, _, _, _, _)
                    | (_, _, Err(e), _, _, _, _, _, _)
                    | (_, _, _, Err(e), _, _, _, _, _)
                    | (_, _, _, _, Err(e), _, _, _, _)
                    | (_, _, _, _, _, Err(e), _, _, _)
                    | (_, _, _, _, _, _, Err(e), _, _)
                    | (_, _, _, _, _, _, _, Err(e), _)
                    | (_, _, _, _, _, _, _, _, Err(e)) => return Some(error_json(&e)),
                };
            Some(run_mutation(
                reg,
                session_id,
                owner,
                now,
                delta_opts,
                move |session| {
                    let raw = session.apply_char_format_in_cell(
                        section,
                        para,
                        table_index,
                        row,
                        col,
                        cell_para,
                        start_char,
                        end_char,
                        &props_json,
                    )?;
                    Ok(Some(parse_raw_json_value(&raw)?))
                },
            ))
        }
        "applyParaFormatInCell" => {
            let (section, para, table_index, row, col, cell_para, props_json) = match (
                req_usize(obj, &["section", "sectionIndex", "sectionIdx"]),
                req_usize(obj, &["para", "paraIndex", "paraIdx", "paragraph"]),
                req_usize(obj, &["tableIndex", "table_index", "table"]),
                req_usize(obj, &["row"]),
                req_usize(obj, &["col"]),
                req_usize(obj, &["cellPara", "cell_para"]),
                req_json_string_or_value(obj, &["props", "propsJson", "format", "spec"]),
            ) {
                (Ok(s), Ok(p), Ok(t), Ok(r), Ok(c), Ok(cp), Ok(pj)) => (s, p, t, r, c, cp, pj),
                (Err(e), _, _, _, _, _, _)
                | (_, Err(e), _, _, _, _, _)
                | (_, _, Err(e), _, _, _, _)
                | (_, _, _, Err(e), _, _, _)
                | (_, _, _, _, Err(e), _, _)
                | (_, _, _, _, _, Err(e), _)
                | (_, _, _, _, _, _, Err(e)) => return Some(error_json(&e)),
            };
            Some(run_mutation(
                reg,
                session_id,
                owner,
                now,
                delta_opts,
                move |session| {
                    let raw = session.apply_para_format_in_cell(
                        section,
                        para,
                        table_index,
                        row,
                        col,
                        cell_para,
                        &props_json,
                    )?;
                    Ok(Some(parse_raw_json_value(&raw)?))
                },
            ))
        }
        "splitParagraphInCell" => {
            let (section, para, table_index, row, col, cell_para, char_offset) = match (
                req_usize(obj, &["section", "sectionIndex", "sectionIdx"]),
                req_usize(obj, &["para", "paraIndex", "paraIdx", "paragraph"]),
                req_usize(obj, &["tableIndex", "table_index", "table"]),
                req_usize(obj, &["row"]),
                req_usize(obj, &["col"]),
                req_usize(obj, &["cellPara", "cell_para"]),
                req_usize(obj, &["charOffset", "char_offset", "offset"]),
            ) {
                (Ok(s), Ok(p), Ok(t), Ok(r), Ok(c), Ok(cp), Ok(o)) => (s, p, t, r, c, cp, o),
                (Err(e), _, _, _, _, _, _)
                | (_, Err(e), _, _, _, _, _)
                | (_, _, Err(e), _, _, _, _)
                | (_, _, _, Err(e), _, _, _)
                | (_, _, _, _, Err(e), _, _)
                | (_, _, _, _, _, Err(e), _)
                | (_, _, _, _, _, _, Err(e)) => return Some(error_json(&e)),
            };
            Some(run_mutation(
                reg,
                session_id,
                owner,
                now,
                delta_opts,
                move |session| {
                    let raw = session.split_paragraph_in_cell(
                        section,
                        para,
                        table_index,
                        row,
                        col,
                        cell_para,
                        char_offset,
                    )?;
                    Ok(Some(parse_raw_json_value(&raw)?))
                },
            ))
        }
        "mergeParagraphInCell" => {
            let (section, para, table_index, row, col, cell_para) = match (
                req_usize(obj, &["section", "sectionIndex", "sectionIdx"]),
                req_usize(obj, &["para", "paraIndex", "paraIdx", "paragraph"]),
                req_usize(obj, &["tableIndex", "table_index", "table"]),
                req_usize(obj, &["row"]),
                req_usize(obj, &["col"]),
                req_usize(obj, &["cellPara", "cell_para"]),
            ) {
                (Ok(s), Ok(p), Ok(t), Ok(r), Ok(c), Ok(cp)) => (s, p, t, r, c, cp),
                (Err(e), _, _, _, _, _)
                | (_, Err(e), _, _, _, _)
                | (_, _, Err(e), _, _, _)
                | (_, _, _, Err(e), _, _)
                | (_, _, _, _, Err(e), _)
                | (_, _, _, _, _, Err(e)) => return Some(error_json(&e)),
            };
            Some(run_mutation(
                reg,
                session_id,
                owner,
                now,
                delta_opts,
                move |session| {
                    let raw = session.merge_paragraph_in_cell(
                        section,
                        para,
                        table_index,
                        row,
                        col,
                        cell_para,
                    )?;
                    Ok(Some(parse_raw_json_value(&raw)?))
                },
            ))
        }
        "splitSection" => {
            let (section, para) = match (
                req_usize(obj, &["section", "sectionIndex", "sectionIdx"]),
                req_usize(obj, &["para", "paraIndex", "paraIdx", "paragraph"]),
            ) {
                (Ok(s), Ok(p)) => (s, p),
                (Err(e), _) | (_, Err(e)) => return Some(error_json(&e)),
            };
            Some(run_mutation(
                reg,
                session_id,
                owner,
                now,
                delta_opts,
                move |session| {
                    let raw = session
                        .editor_mut()
                        .split_section(section, para)
                        .map_err(map_session_command_error)?;
                    Ok(Some(parse_raw_json_value(&raw)?))
                },
            ))
        }
        "insertColumnDefBreak" => {
            let (section, para, char_offset) = match (
                req_usize(obj, &["section", "sectionIndex", "sectionIdx"]),
                req_usize(obj, &["para", "paraIndex", "paraIdx", "paragraph"]),
                req_usize(obj, &["charOffset", "char_offset", "offset"]),
            ) {
                (Ok(s), Ok(p), Ok(o)) => (s, p, o),
                (Err(e), _, _) | (_, Err(e), _) | (_, _, Err(e)) => return Some(error_json(&e)),
            };
            Some(run_mutation(
                reg,
                session_id,
                owner,
                now,
                delta_opts,
                move |session| {
                    let raw = session
                        .editor_mut()
                        .insert_column_def_break(section, para, char_offset)
                        .map_err(map_session_command_error)?;
                    Ok(Some(parse_raw_json_value(&raw)?))
                },
            ))
        }
        "setColumnDefAt" => {
            let section = match req_usize(obj, &["section", "sectionIndex", "sectionIdx"]) {
                Ok(v) => v,
                Err(err) => return Some(error_json(&err)),
            };
            let para = match req_usize(obj, &["para", "paraIndex", "paraIdx", "paragraph"]) {
                Ok(v) => v,
                Err(err) => return Some(error_json(&err)),
            };
            let column_count =
                match req_usize(obj, &["columnCount", "column_count"]).and_then(|v| {
                    u16::try_from(v).map_err(|_| {
                        ConsorsOfficeError::InvalidArgument("columnCount 범위 오류".to_string())
                    })
                }) {
                    Ok(v) => v,
                    Err(err) => return Some(error_json(&err)),
                };
            let column_type = get_usize(obj, &["columnType", "column_type"])
                .and_then(|v| u8::try_from(v).ok())
                .unwrap_or(0);
            let same_width = get_bool(obj, &["sameWidth", "same_width"]).unwrap_or(true);
            let spacing_hu = get_i64(obj, &["spacingHu", "spacing_hu"])
                .and_then(|v| i32::try_from(v).ok())
                .unwrap_or(0);
            Some(run_mutation(
                reg,
                session_id,
                owner,
                now,
                delta_opts,
                move |session| {
                    let raw = session
                        .editor_mut()
                        .set_column_def_at(
                            section,
                            para,
                            column_count,
                            column_type,
                            same_width,
                            spacing_hu,
                        )
                        .map_err(map_session_command_error)?;
                    Ok(Some(parse_raw_json_value(&raw)?))
                },
            ))
        }
        "setPageNumberPosition" => {
            let section = match req_usize(obj, &["section", "sectionIndex", "sectionIdx"]) {
                Ok(v) => v,
                Err(err) => return Some(error_json(&err)),
            };
            if let Ok(spec_json) = req_json_string_or_value(obj, &["spec", "specJson"]) {
                Some(run_mutation(
                    reg,
                    session_id,
                    owner,
                    now,
                    delta_opts,
                    move |session| {
                        let raw = session
                            .editor_mut()
                            .set_page_number_position_json(section, &spec_json)
                            .map_err(map_session_command_error)?;
                        Ok(Some(parse_raw_json_value(&raw)?))
                    },
                ))
            } else {
                let position = match obj.get("position") {
                    Some(Value::String(s)) => s.clone(),
                    Some(Value::Number(n)) => n.to_string(),
                    _ => match req_str(obj, &["position"]) {
                        Ok(v) => v.to_string(),
                        Err(err) => return Some(error_json(&err)),
                    },
                };
                let format = match obj.get("format") {
                    Some(Value::String(s)) => s.clone(),
                    Some(Value::Number(n)) => n.to_string(),
                    _ => "digit".to_string(),
                };
                let start_number = get_usize(obj, &["startNumber", "start_number"])
                    .and_then(|v| u32::try_from(v).ok())
                    .unwrap_or(1);
                let dash = get_bool(obj, &["dash"]);
                let side_char = get_str(obj, &["sideChar", "side_char"]).map(str::to_string);
                if dash.is_some() || side_char.is_some() {
                    let mut spec = Map::new();
                    spec.insert("position".to_string(), Value::String(position));
                    spec.insert("format".to_string(), Value::String(format));
                    spec.insert("startNumber".to_string(), json!(start_number));
                    if let Some(d) = dash {
                        spec.insert("dash".to_string(), Value::Bool(d));
                    }
                    if let Some(sc) = side_char {
                        spec.insert("sideChar".to_string(), Value::String(sc));
                    }
                    let spec_json = Value::Object(spec).to_string();
                    Some(run_mutation(
                        reg,
                        session_id,
                        owner,
                        now,
                        delta_opts,
                        move |session| {
                            let raw = session
                                .editor_mut()
                                .set_page_number_position_json(section, &spec_json)
                                .map_err(map_session_command_error)?;
                            Ok(Some(parse_raw_json_value(&raw)?))
                        },
                    ))
                } else {
                    Some(run_mutation(
                        reg,
                        session_id,
                        owner,
                        now,
                        delta_opts,
                        move |session| {
                            let raw = session
                                .editor_mut()
                                .set_page_number_position(section, &position, &format, start_number)
                                .map_err(map_session_command_error)?;
                            Ok(Some(parse_raw_json_value(&raw)?))
                        },
                    ))
                }
            }
        }
        "setSectionDef" => {
            let section = match req_usize(obj, &["section", "sectionIndex", "sectionIdx"]) {
                Ok(v) => v,
                Err(err) => return Some(error_json(&err)),
            };
            let spec_json = match req_json_string_or_value(obj, &["spec", "specJson"]) {
                Ok(s) => s,
                Err(err) => return Some(error_json(&err)),
            };
            Some(run_mutation(
                reg,
                session_id,
                owner,
                now,
                delta_opts,
                move |session| {
                    let raw = session
                        .editor_mut()
                        .set_section_def_json(section, &spec_json)
                        .map_err(map_session_command_error)?;
                    Ok(Some(parse_raw_json_value(&raw)?))
                },
            ))
        }
        "setOutlineNumberingStyle" => {
            let numbering_id =
                match req_usize(obj, &["numberingId", "numbering_id"]).and_then(|v| {
                    u16::try_from(v).map_err(|_| {
                        ConsorsOfficeError::InvalidArgument("numberingId 범위 오류".to_string())
                    })
                }) {
                    Ok(v) => v,
                    Err(err) => return Some(error_json(&err)),
                };
            let start = get_usize(obj, &["start"])
                .and_then(|v| u16::try_from(v).ok())
                .unwrap_or(1);
            let formats_json = match req_json_string_or_value(obj, &["formats", "formatsJson"]) {
                Ok(s) => s,
                Err(err) => return Some(error_json(&err)),
            };
            Some(run_mutation(
                reg,
                session_id,
                owner,
                now,
                delta_opts,
                move |session| {
                    let raw = session
                        .editor_mut()
                        .set_outline_numbering_style(numbering_id, start, &formats_json)
                        .map_err(map_session_command_error)?;
                    Ok(Some(parse_raw_json_value(&raw)?))
                },
            ))
        }
        "putFieldText" => {
            let (name, text) = match (req_str(obj, &["name"]), req_str(obj, &["text"])) {
                (Ok(n), Ok(t)) => (n.to_string(), t.to_string()),
                (Err(e), _) | (_, Err(e)) => return Some(error_json(&e)),
            };
            Some(run_mutation(
                reg,
                session_id,
                owner,
                now,
                delta_opts,
                move |session| {
                    session
                        .editor_mut()
                        .put_field_text(&name, &text)
                        .map_err(map_session_command_error)?;
                    Ok(None)
                },
            ))
        }
        "insertDateField" => {
            let (section, para, char_offset, command, text) = match (
                req_usize(obj, &["section", "sectionIndex", "sectionIdx"]),
                req_usize(obj, &["para", "paraIndex", "paraIdx", "paragraph"]),
                req_usize(obj, &["charOffset", "char_offset", "offset"]),
                req_str(obj, &["command", "format"]),
                req_str(obj, &["text"]),
            ) {
                (Ok(s), Ok(p), Ok(o), Ok(c), Ok(t)) => (s, p, o, c.to_string(), t.to_string()),
                (Err(e), _, _, _, _)
                | (_, Err(e), _, _, _)
                | (_, _, Err(e), _, _)
                | (_, _, _, Err(e), _)
                | (_, _, _, _, Err(e)) => return Some(error_json(&e)),
            };
            Some(run_mutation(
                reg,
                session_id,
                owner,
                now,
                delta_opts,
                move |session| {
                    let raw = session
                        .editor_mut()
                        .insert_date_field(section, para, char_offset, &command, &text)
                        .map_err(map_session_command_error)?;
                    Ok(Some(parse_raw_json_value(&raw)?))
                },
            ))
        }
        "insertFileNameField" => {
            let (section, para, char_offset, text) = match (
                req_usize(obj, &["section", "sectionIndex", "sectionIdx"]),
                req_usize(obj, &["para", "paraIndex", "paraIdx", "paragraph"]),
                req_usize(obj, &["charOffset", "char_offset", "offset"]),
                req_str(obj, &["text"]),
            ) {
                (Ok(s), Ok(p), Ok(o), Ok(t)) => (s, p, o, t.to_string()),
                (Err(e), _, _, _) | (_, Err(e), _, _) | (_, _, Err(e), _) | (_, _, _, Err(e)) => {
                    return Some(error_json(&e))
                }
            };
            let editable = get_bool(obj, &["editable"]).unwrap_or(false);
            Some(run_mutation(
                reg,
                session_id,
                owner,
                now,
                delta_opts,
                move |session| {
                    let raw = session
                        .editor_mut()
                        .insert_filename_field(section, para, char_offset, editable, &text)
                        .map_err(map_session_command_error)?;
                    Ok(Some(parse_raw_json_value(&raw)?))
                },
            ))
        }
        "setCodeFieldTexts" => {
            let pairs_json = match req_json_string_or_value(obj, &["pairs", "pairsJson"]) {
                Ok(s) => s,
                Err(err) => return Some(error_json(&err)),
            };
            Some(run_mutation(
                reg,
                session_id,
                owner,
                now,
                delta_opts,
                move |session| {
                    let raw = session
                        .editor_mut()
                        .set_code_field_texts(&pairs_json)
                        .map_err(map_session_command_error)?;
                    Ok(Some(parse_raw_json_value(&raw)?))
                },
            ))
        }
        "insertChart" => {
            let spec_json = match req_json_string_or_value(obj, &["spec", "specJson"]) {
                Ok(s) => s,
                Err(err) => return Some(error_json(&err)),
            };
            Some(run_mutation(
                reg,
                session_id,
                owner,
                now,
                delta_opts,
                move |session| {
                    let raw = session.insert_chart_json(&spec_json)?;
                    Ok(Some(parse_raw_json_value(&raw)?))
                },
            ))
        }
        "setChartDataByIndex" => {
            let index = match req_usize(obj, &["index"]) {
                Ok(v) => v,
                Err(err) => return Some(error_json(&err)),
            };
            let edits_json = match req_json_string_or_value(obj, &["edits", "editsJson"]) {
                Ok(s) => s,
                Err(err) => return Some(error_json(&err)),
            };
            Some(run_mutation(
                reg,
                session_id,
                owner,
                now,
                delta_opts,
                move |session| {
                    let raw = session.set_chart_data_json(index, &edits_json)?;
                    Ok(Some(parse_raw_json_value(&raw)?))
                },
            ))
        }
        "insertTrackChange" => {
            let (section, para, author, text) = match (
                req_usize(obj, &["section", "sectionIndex", "sectionIdx"]),
                req_usize(obj, &["para", "paraIndex", "paraIdx", "paragraph"]),
                req_str(obj, &["author"]),
                req_str(obj, &["text"]),
            ) {
                (Ok(s), Ok(p), Ok(a), Ok(t)) => (s, p, a.to_string(), t.to_string()),
                (Err(e), _, _, _) | (_, Err(e), _, _) | (_, _, Err(e), _) | (_, _, _, Err(e)) => {
                    return Some(error_json(&e))
                }
            };
            let id = get_usize(obj, &["id"])
                .and_then(|v| u32::try_from(v).ok())
                .unwrap_or(1);
            let delete = req_str(obj, &["op"])
                .map(|op| op.eq_ignore_ascii_case("delete"))
                .unwrap_or(false);
            Some(run_mutation(
                reg,
                session_id,
                owner,
                now,
                delta_opts,
                move |session| {
                    let raw =
                        session.insert_track_change(section, para, id, delete, &author, &text)?;
                    Ok(Some(parse_raw_json_value(&raw)?))
                },
            ))
        }
        "resolveTrackChange" => {
            let accept = get_bool(obj, &["accept"]).unwrap_or(false);
            let id = get_usize(obj, &["id"]).and_then(|v| u32::try_from(v).ok());
            Some(run_mutation(
                reg,
                session_id,
                owner,
                now,
                delta_opts,
                move |session| {
                    session.resolve_track_changes(id, accept)?;
                    Ok(Some(json!({ "ok": true })))
                },
            ))
        }
        "insertCrossReference" => {
            let (section, para, char_offset, target, display_text) = match (
                req_usize(obj, &["section", "sectionIndex", "sectionIdx"]),
                req_usize(obj, &["para", "paraIndex", "paraIdx", "paragraph"]),
                req_usize(obj, &["charOffset", "char_offset", "offset"]),
                req_str(obj, &["target", "name"]),
                req_str(obj, &["text", "displayText"]),
            ) {
                (Ok(s), Ok(p), Ok(o), Ok(t), Ok(x)) => (s, p, o, t.to_string(), x.to_string()),
                (Err(e), _, _, _, _)
                | (_, Err(e), _, _, _)
                | (_, _, Err(e), _, _)
                | (_, _, _, Err(e), _)
                | (_, _, _, _, Err(e)) => return Some(error_json(&e)),
            };
            let kind = req_str(obj, &["kind"]).unwrap_or("bookmark").to_string();
            Some(run_mutation(
                reg,
                session_id,
                owner,
                now,
                delta_opts,
                move |session| {
                    let raw = session.insert_cross_reference(
                        section,
                        para,
                        char_offset,
                        &target,
                        &kind,
                        &display_text,
                    )?;
                    Ok(Some(parse_raw_json_value(&raw)?))
                },
            ))
        }
        "insertCharOverlap" => {
            let (section, para, char_offset, chars) = match (
                req_usize(obj, &["section", "sectionIndex", "sectionIdx"]),
                req_usize(obj, &["para", "paraIndex", "paraIdx", "paragraph"]),
                req_usize(obj, &["charOffset", "char_offset", "offset"]),
                req_str(obj, &["chars"]),
            ) {
                (Ok(s), Ok(p), Ok(o), Ok(c)) => (s, p, o, c.to_string()),
                (Err(e), _, _, _) | (_, Err(e), _, _) | (_, _, Err(e), _) | (_, _, _, Err(e)) => {
                    return Some(error_json(&e))
                }
            };
            let border_shape = get_usize(obj, &["borderShape", "border_shape"])
                .and_then(|v| u8::try_from(v).ok())
                .unwrap_or(0);
            let inner_size_step = get_i64(obj, &["innerSizeStep", "inner_size_step"])
                .and_then(|v| i8::try_from(v).ok())
                .unwrap_or(0);
            let overlap_inside_shape =
                get_bool(obj, &["overlapInsideShape", "overlap_inside_shape"]).unwrap_or(false);
            Some(run_mutation(
                reg,
                session_id,
                owner,
                now,
                delta_opts,
                move |session| {
                    let raw = session
                        .editor_mut()
                        .insert_char_overlap(
                            section,
                            para,
                            char_offset,
                            &chars,
                            border_shape,
                            inner_size_step,
                            overlap_inside_shape,
                        )
                        .map_err(map_session_command_error)?;
                    Ok(Some(parse_raw_json_value(&raw)?))
                },
            ))
        }
        "convertParagraphChars" => {
            let (section, para, new_text) = match (
                req_usize(obj, &["section", "sectionIndex", "sectionIdx"]),
                req_usize(obj, &["para", "paraIndex", "paraIdx", "paragraph"]),
                req_str(obj, &["newText", "new_text", "text"]),
            ) {
                (Ok(s), Ok(p), Ok(t)) => (s, p, t.to_string()),
                (Err(e), _, _) | (_, Err(e), _) | (_, _, Err(e)) => return Some(error_json(&e)),
            };
            Some(run_mutation(
                reg,
                session_id,
                owner,
                now,
                delta_opts,
                move |session| {
                    let raw = session
                        .editor_mut()
                        .convert_paragraph_chars(section, para, &new_text)
                        .map_err(map_session_command_error)?;
                    Ok(Some(parse_raw_json_value(&raw)?))
                },
            ))
        }
        "permuteParagraphs" => {
            let (section, start, order) = match (
                req_usize(obj, &["section", "sectionIndex", "sectionIdx"]),
                req_usize(obj, &["start"]),
                req_u32_vec(obj, "order"),
            ) {
                (Ok(s), Ok(st), Ok(o)) => (s, st, o),
                (Err(e), _, _) | (_, Err(e), _) | (_, _, Err(e)) => return Some(error_json(&e)),
            };
            Some(run_mutation(
                reg,
                session_id,
                owner,
                now,
                delta_opts,
                move |session| {
                    let raw = session
                        .editor_mut()
                        .permute_paragraphs(section, start, &order)
                        .map_err(map_session_command_error)?;
                    Ok(Some(parse_raw_json_value(&raw)?))
                },
            ))
        }
        "permuteCellParagraphs" => {
            let (section, para, cells_json, order) = match (
                req_usize(obj, &["section", "sectionIndex", "sectionIdx"]),
                req_usize(obj, &["para", "paraIndex", "paraIdx", "paragraph"]),
                req_json_string_or_value(obj, &["cells", "cellsJson"]),
                req_u32_vec(obj, "order"),
            ) {
                (Ok(s), Ok(p), Ok(c), Ok(o)) => (s, p, c, o),
                (Err(e), _, _, _) | (_, Err(e), _, _) | (_, _, Err(e), _) | (_, _, _, Err(e)) => {
                    return Some(error_json(&e))
                }
            };
            Some(run_mutation(
                reg,
                session_id,
                owner,
                now,
                delta_opts,
                move |session| {
                    let raw = session
                        .editor_mut()
                        .permute_cell_paragraphs(section, para, &cells_json, &order)
                        .map_err(map_session_command_error)?;
                    Ok(Some(parse_raw_json_value(&raw)?))
                },
            ))
        }
        "sortParagraphsKorean" => {
            let (section, start, end) = match (
                req_usize(obj, &["section", "sectionIndex", "sectionIdx"]),
                req_usize(obj, &["start"]),
                req_usize(obj, &["end"]),
            ) {
                (Ok(s), Ok(st), Ok(en)) => (s, st, en),
                (Err(e), _, _) | (_, Err(e), _) | (_, _, Err(e)) => return Some(error_json(&e)),
            };
            let order_kind = get_str(obj, &["orderKind", "order_kind"])
                .unwrap_or("syllable")
                .to_string();
            let descending = get_bool(obj, &["descending"]).unwrap_or(false);
            let reverse_chars = get_bool(obj, &["reverseChars", "reverse_chars"]).unwrap_or(false);
            Some(run_mutation(
                reg,
                session_id,
                owner,
                now,
                delta_opts,
                move |session| {
                    let raw = session
                        .editor_mut()
                        .sort_paragraphs_korean(
                            section,
                            start,
                            end,
                            &order_kind,
                            descending,
                            reverse_chars,
                        )
                        .map_err(map_session_command_error)?;
                    Ok(Some(parse_raw_json_value(&raw)?))
                },
            ))
        }
        "insertFootnote" | "insertEndnote" => {
            let is_endnote = op == "insertEndnote";
            let (section, para, char_offset, text) = match (
                req_usize(obj, &["section", "sectionIndex", "sectionIdx"]),
                req_usize(obj, &["para", "paraIndex", "paraIdx", "paragraph"]),
                req_usize(obj, &["charOffset", "char_offset", "offset"]),
                req_str(obj, &["text"]),
            ) {
                (Ok(s), Ok(p), Ok(o), Ok(t)) => (s, p, o, t.to_string()),
                (Err(e), _, _, _) | (_, Err(e), _, _) | (_, _, Err(e), _) | (_, _, _, Err(e)) => {
                    return Some(error_json(&e))
                }
            };
            Some(run_mutation(
                reg,
                session_id,
                owner,
                now,
                delta_opts,
                move |session| {
                    let raw = if is_endnote {
                        session
                            .editor_mut()
                            .insert_endnote(section, para, char_offset, &text)
                    } else {
                        session
                            .editor_mut()
                            .insert_footnote(section, para, char_offset, &text)
                    }
                    .map_err(map_session_command_error)?;
                    Ok(Some(parse_raw_json_value(&raw)?))
                },
            ))
        }
        "createHeader" | "createFooter" => {
            let is_footer = op == "createFooter";
            let section = match req_usize(obj, &["section", "sectionIndex", "sectionIdx"]) {
                Ok(v) => v,
                Err(err) => return Some(error_json(&err)),
            };
            let apply_page = get_str(obj, &["applyPage", "apply_page"])
                .unwrap_or("both")
                .to_string();
            Some(run_mutation(
                reg,
                session_id,
                owner,
                now,
                delta_opts,
                move |session| {
                    let raw = if is_footer {
                        session.editor_mut().create_footer(section, &apply_page)
                    } else {
                        session.editor_mut().create_header(section, &apply_page)
                    }
                    .map_err(map_session_command_error)?;
                    Ok(Some(parse_raw_json_value(&raw)?))
                },
            ))
        }
        "setHeaderFooterText" => {
            let (section, text) = match (
                req_usize(obj, &["section", "sectionIndex", "sectionIdx"]),
                req_str(obj, &["text"]),
            ) {
                (Ok(s), Ok(t)) => (s, t.to_string()),
                (Err(e), _) | (_, Err(e)) => return Some(error_json(&e)),
            };
            let is_footer = get_bool(obj, &["isFooter", "is_footer"]).unwrap_or(false);
            let apply_page = get_str(obj, &["applyPage", "apply_page"])
                .unwrap_or("both")
                .to_string();
            Some(run_mutation(
                reg,
                session_id,
                owner,
                now,
                delta_opts,
                move |session| {
                    let raw = session
                        .editor_mut()
                        .set_header_footer_text(section, is_footer, &apply_page, &text)
                        .map_err(map_session_command_error)?;
                    Ok(Some(parse_raw_json_value(&raw)?))
                },
            ))
        }
        "setTableCellText" => {
            let (section, para, table_index, row, col, text) = match (
                req_usize(obj, &["section", "sectionIndex", "sectionIdx"]),
                req_usize(obj, &["para", "paraIndex", "paraIdx", "paragraph"]),
                req_usize(obj, &["tableIndex", "table_index", "table"]),
                req_usize(obj, &["row"]),
                req_usize(obj, &["col"]),
                req_str(obj, &["text"]),
            ) {
                (Ok(s), Ok(p), Ok(t), Ok(r), Ok(c), Ok(txt)) => (s, p, t, r, c, txt.to_string()),
                (Err(e), _, _, _, _, _)
                | (_, Err(e), _, _, _, _)
                | (_, _, Err(e), _, _, _)
                | (_, _, _, Err(e), _, _)
                | (_, _, _, _, Err(e), _)
                | (_, _, _, _, _, Err(e)) => return Some(error_json(&e)),
            };
            Some(run_mutation(
                reg,
                session_id,
                owner,
                now,
                delta_opts,
                move |session| {
                    let raw = session
                        .editor_mut()
                        .set_table_cell_text(section, para, table_index, row, col, &text)
                        .map_err(map_session_command_error)?;
                    Ok(Some(parse_raw_json_value(&raw)?))
                },
            ))
        }
        "insertTextInCell" => {
            let (section, para, table_index, row, col, cell_para, char_offset, text) = match (
                req_usize(obj, &["section", "sectionIndex", "sectionIdx"]),
                req_usize(obj, &["para", "paraIndex", "paraIdx", "paragraph"]),
                req_usize(obj, &["tableIndex", "table_index", "table"]),
                req_usize(obj, &["row"]),
                req_usize(obj, &["col"]),
                req_usize(obj, &["cellPara", "cell_para"]),
                req_usize(obj, &["charOffset", "char_offset", "offset"]),
                req_str(obj, &["text"]),
            ) {
                (Ok(s), Ok(p), Ok(t), Ok(r), Ok(c), Ok(cp), Ok(o), Ok(txt)) => {
                    (s, p, t, r, c, cp, o, txt.to_string())
                }
                (Err(e), _, _, _, _, _, _, _)
                | (_, Err(e), _, _, _, _, _, _)
                | (_, _, Err(e), _, _, _, _, _)
                | (_, _, _, Err(e), _, _, _, _)
                | (_, _, _, _, Err(e), _, _, _)
                | (_, _, _, _, _, Err(e), _, _)
                | (_, _, _, _, _, _, Err(e), _)
                | (_, _, _, _, _, _, _, Err(e)) => return Some(error_json(&e)),
            };
            Some(run_mutation(
                reg,
                session_id,
                owner,
                now,
                delta_opts,
                move |session| {
                    let raw = session
                        .editor_mut()
                        .insert_text_in_cell(
                            section,
                            para,
                            table_index,
                            row,
                            col,
                            cell_para,
                            char_offset,
                            &text,
                        )
                        .map_err(map_session_command_error)?;
                    Ok(Some(parse_raw_json_value(&raw)?))
                },
            ))
        }
        "deleteTextInCell" => {
            let (section, para, table_index, row, col, cell_para, char_offset, len) = match (
                req_usize(obj, &["section", "sectionIndex", "sectionIdx"]),
                req_usize(obj, &["para", "paraIndex", "paraIdx", "paragraph"]),
                req_usize(obj, &["tableIndex", "table_index", "table"]),
                req_usize(obj, &["row"]),
                req_usize(obj, &["col"]),
                req_usize(obj, &["cellPara", "cell_para"]),
                req_usize(obj, &["charOffset", "char_offset", "offset"]),
                req_usize(obj, &["len", "length"]),
            ) {
                (Ok(s), Ok(p), Ok(t), Ok(r), Ok(c), Ok(cp), Ok(o), Ok(l)) => {
                    (s, p, t, r, c, cp, o, l)
                }
                (Err(e), _, _, _, _, _, _, _)
                | (_, Err(e), _, _, _, _, _, _)
                | (_, _, Err(e), _, _, _, _, _)
                | (_, _, _, Err(e), _, _, _, _)
                | (_, _, _, _, Err(e), _, _, _)
                | (_, _, _, _, _, Err(e), _, _)
                | (_, _, _, _, _, _, Err(e), _)
                | (_, _, _, _, _, _, _, Err(e)) => return Some(error_json(&e)),
            };
            Some(run_mutation(
                reg,
                session_id,
                owner,
                now,
                delta_opts,
                move |session| {
                    let raw = session
                        .editor_mut()
                        .delete_text_in_cell(
                            section,
                            para,
                            table_index,
                            row,
                            col,
                            cell_para,
                            char_offset,
                            len,
                        )
                        .map_err(map_session_command_error)?;
                    Ok(Some(parse_raw_json_value(&raw)?))
                },
            ))
        }
        "convertCellParagraphChars" => {
            let (section, para, table_index, row, col, cell_para, new_text) = match (
                req_usize(obj, &["section", "sectionIndex", "sectionIdx"]),
                req_usize(obj, &["para", "paraIndex", "paraIdx", "paragraph"]),
                req_usize(obj, &["tableIndex", "table_index", "table"]),
                req_usize(obj, &["row"]),
                req_usize(obj, &["col"]),
                req_usize(obj, &["cellPara", "cell_para"]),
                req_str(obj, &["newText", "new_text", "text"]),
            ) {
                (Ok(s), Ok(p), Ok(t), Ok(r), Ok(c), Ok(cp), Ok(txt)) => {
                    (s, p, t, r, c, cp, txt.to_string())
                }
                (Err(e), _, _, _, _, _, _)
                | (_, Err(e), _, _, _, _, _)
                | (_, _, Err(e), _, _, _, _)
                | (_, _, _, Err(e), _, _, _)
                | (_, _, _, _, Err(e), _, _)
                | (_, _, _, _, _, Err(e), _)
                | (_, _, _, _, _, _, Err(e)) => return Some(error_json(&e)),
            };
            Some(run_mutation(
                reg,
                session_id,
                owner,
                now,
                delta_opts,
                move |session| {
                    let raw = session
                        .editor_mut()
                        .convert_cell_paragraph_chars(
                            section,
                            para,
                            table_index,
                            row,
                            col,
                            cell_para,
                            &new_text,
                        )
                        .map_err(map_session_command_error)?;
                    Ok(Some(parse_raw_json_value(&raw)?))
                },
            ))
        }
        "insertCharOverlapInCell" => {
            let (section, para, table_index, row, col, cell_para, char_offset, chars) = match (
                req_usize(obj, &["section", "sectionIndex", "sectionIdx"]),
                req_usize(obj, &["para", "paraIndex", "paraIdx", "paragraph"]),
                req_usize(obj, &["tableIndex", "table_index", "table"]),
                req_usize(obj, &["row"]),
                req_usize(obj, &["col"]),
                req_usize(obj, &["cellPara", "cell_para"]),
                req_usize(obj, &["charOffset", "char_offset", "offset"]),
                req_str(obj, &["chars"]),
            ) {
                (Ok(s), Ok(p), Ok(t), Ok(r), Ok(c), Ok(cp), Ok(o), Ok(ch)) => {
                    (s, p, t, r, c, cp, o, ch.to_string())
                }
                (Err(e), _, _, _, _, _, _, _)
                | (_, Err(e), _, _, _, _, _, _)
                | (_, _, Err(e), _, _, _, _, _)
                | (_, _, _, Err(e), _, _, _, _)
                | (_, _, _, _, Err(e), _, _, _)
                | (_, _, _, _, _, Err(e), _, _)
                | (_, _, _, _, _, _, Err(e), _)
                | (_, _, _, _, _, _, _, Err(e)) => return Some(error_json(&e)),
            };
            let border_shape = get_usize(obj, &["borderShape", "border_shape"])
                .and_then(|v| u8::try_from(v).ok())
                .unwrap_or(0);
            let inner_size_step = get_i64(obj, &["innerSizeStep", "inner_size_step"])
                .and_then(|v| i8::try_from(v).ok())
                .unwrap_or(0);
            let overlap_inside_shape =
                get_bool(obj, &["overlapInsideShape", "overlap_inside_shape"]).unwrap_or(false);
            Some(run_mutation(
                reg,
                session_id,
                owner,
                now,
                delta_opts,
                move |session| {
                    let raw = session
                        .editor_mut()
                        .insert_char_overlap_in_cell(
                            section,
                            para,
                            table_index,
                            row,
                            col,
                            cell_para,
                            char_offset,
                            &chars,
                            border_shape,
                            inner_size_step,
                            overlap_inside_shape,
                        )
                        .map_err(map_session_command_error)?;
                    Ok(Some(parse_raw_json_value(&raw)?))
                },
            ))
        }
        "insertDateFieldInCell" => {
            let (section, para, table_index, row, col, cell_para, char_offset, command, text) =
                match (
                    req_usize(obj, &["section", "sectionIndex", "sectionIdx"]),
                    req_usize(obj, &["para", "paraIndex", "paraIdx", "paragraph"]),
                    req_usize(obj, &["tableIndex", "table_index", "table"]),
                    req_usize(obj, &["row"]),
                    req_usize(obj, &["col"]),
                    req_usize(obj, &["cellPara", "cell_para"]),
                    req_usize(obj, &["charOffset", "char_offset", "offset"]),
                    req_str(obj, &["command", "format"]),
                    req_str(obj, &["text"]),
                ) {
                    (Ok(s), Ok(p), Ok(t), Ok(r), Ok(c), Ok(cp), Ok(o), Ok(cmd), Ok(txt)) => {
                        (s, p, t, r, c, cp, o, cmd.to_string(), txt.to_string())
                    }
                    (Err(e), _, _, _, _, _, _, _, _)
                    | (_, Err(e), _, _, _, _, _, _, _)
                    | (_, _, Err(e), _, _, _, _, _, _)
                    | (_, _, _, Err(e), _, _, _, _, _)
                    | (_, _, _, _, Err(e), _, _, _, _)
                    | (_, _, _, _, _, Err(e), _, _, _)
                    | (_, _, _, _, _, _, Err(e), _, _)
                    | (_, _, _, _, _, _, _, Err(e), _)
                    | (_, _, _, _, _, _, _, _, Err(e)) => return Some(error_json(&e)),
                };
            Some(run_mutation(
                reg,
                session_id,
                owner,
                now,
                delta_opts,
                move |session| {
                    let raw = session
                        .editor_mut()
                        .insert_date_field_in_cell(
                            section,
                            para,
                            table_index,
                            row,
                            col,
                            cell_para,
                            char_offset,
                            &command,
                            &text,
                        )
                        .map_err(map_session_command_error)?;
                    Ok(Some(parse_raw_json_value(&raw)?))
                },
            ))
        }
        "insertFileNameFieldInCell" => {
            let (section, para, table_index, row, col, cell_para, char_offset, text) = match (
                req_usize(obj, &["section", "sectionIndex", "sectionIdx"]),
                req_usize(obj, &["para", "paraIndex", "paraIdx", "paragraph"]),
                req_usize(obj, &["tableIndex", "table_index", "table"]),
                req_usize(obj, &["row"]),
                req_usize(obj, &["col"]),
                req_usize(obj, &["cellPara", "cell_para"]),
                req_usize(obj, &["charOffset", "char_offset", "offset"]),
                req_str(obj, &["text"]),
            ) {
                (Ok(s), Ok(p), Ok(t), Ok(r), Ok(c), Ok(cp), Ok(o), Ok(txt)) => {
                    (s, p, t, r, c, cp, o, txt.to_string())
                }
                (Err(e), _, _, _, _, _, _, _)
                | (_, Err(e), _, _, _, _, _, _)
                | (_, _, Err(e), _, _, _, _, _)
                | (_, _, _, Err(e), _, _, _, _)
                | (_, _, _, _, Err(e), _, _, _)
                | (_, _, _, _, _, Err(e), _, _)
                | (_, _, _, _, _, _, Err(e), _)
                | (_, _, _, _, _, _, _, Err(e)) => return Some(error_json(&e)),
            };
            let editable = get_bool(obj, &["editable"]).unwrap_or(false);
            Some(run_mutation(
                reg,
                session_id,
                owner,
                now,
                delta_opts,
                move |session| {
                    let raw = session
                        .editor_mut()
                        .insert_filename_field_in_cell(
                            section,
                            para,
                            table_index,
                            row,
                            col,
                            cell_para,
                            char_offset,
                            editable,
                            &text,
                        )
                        .map_err(map_session_command_error)?;
                    Ok(Some(parse_raw_json_value(&raw)?))
                },
            ))
        }
        "insertMemo" => {
            let (section, para, start_char, end_char, author, text, date) = match (
                req_usize(obj, &["section", "sectionIndex", "sectionIdx"]),
                req_usize(obj, &["para", "paraIndex", "paraIdx", "paragraph"]),
                req_usize(obj, &["startChar", "start_char", "start"]),
                req_usize(obj, &["endChar", "end_char", "end"]),
                req_str(obj, &["author"]),
                req_str(obj, &["text"]),
                get_str(obj, &["date"]),
            ) {
                (Ok(s), Ok(p), Ok(st), Ok(en), Ok(a), Ok(t), d) => (
                    s,
                    p,
                    st,
                    en,
                    a.to_string(),
                    t.to_string(),
                    d.map(|v| v.to_string()),
                ),
                (Err(e), _, _, _, _, _, _)
                | (_, Err(e), _, _, _, _, _)
                | (_, _, Err(e), _, _, _, _)
                | (_, _, _, Err(e), _, _, _)
                | (_, _, _, _, Err(e), _, _)
                | (_, _, _, _, _, Err(e), _) => return Some(error_json(&e)),
            };
            let cell_path = match obj.get("cellPath").or_else(|| obj.get("cell_path")) {
                Some(value) if !value.is_null() => match parse_cell_path_steps(value) {
                    Ok(steps) => steps,
                    Err(err) => return Some(error_json(&err)),
                },
                _ => Vec::new(),
            };
            let note_ref = match parse_optional_note_ref(obj) {
                Ok(v) => v,
                Err(err) => return Some(error_json(&err)),
            };
            if let Some(note_ref) = note_ref {
                if !cell_path.is_empty() {
                    return Some(error_json(&ConsorsOfficeError::InvalidArgument(
                        "메모 대상에 cellPath와 noteRef를 함께 넣을 수 없습니다.".to_string(),
                    )));
                }
                return Some(run_mutation(
                    reg,
                    session_id,
                    owner,
                    now,
                    delta_opts,
                    move |session| {
                        let id = session.insert_memo_at_note_ref(
                            &note_ref,
                            start_char,
                            end_char,
                            &author,
                            &text,
                            date.as_deref(),
                        )?;
                        Ok(Some(json!({ "ok": true, "id": id })))
                    },
                ));
            }
            Some(run_mutation(
                reg,
                session_id,
                owner,
                now,
                delta_opts,
                move |session| {
                    let id = session.insert_memo_at_path(
                        section,
                        para,
                        &cell_path,
                        start_char,
                        end_char,
                        &author,
                        &text,
                        date.as_deref(),
                    )?;
                    Ok(Some(json!({ "ok": true, "id": id })))
                },
            ))
        }
        "updateMemo" => {
            let id = match req_usize(obj, &["id", "memoId", "memo_id"]).and_then(|v| {
                u32::try_from(v).map_err(|_| {
                    ConsorsOfficeError::InvalidArgument("memo id 범위 오류".to_string())
                })
            }) {
                Ok(v) => v,
                Err(e) => return Some(error_json(&e)),
            };
            let text = match req_str(obj, &["text"]) {
                Ok(t) => t.to_string(),
                Err(e) => return Some(error_json(&e)),
            };
            Some(run_mutation(
                reg,
                session_id,
                owner,
                now,
                delta_opts,
                move |session| {
                    session.update_memo(id, &text)?;
                    Ok(Some(json!({ "ok": true, "id": id })))
                },
            ))
        }
        "deleteMemo" => {
            let id = match req_usize(obj, &["id", "memoId", "memo_id"]).and_then(|v| {
                u32::try_from(v).map_err(|_| {
                    ConsorsOfficeError::InvalidArgument("memo id 범위 오류".to_string())
                })
            }) {
                Ok(v) => v,
                Err(e) => return Some(error_json(&e)),
            };
            Some(run_mutation(
                reg,
                session_id,
                owner,
                now,
                delta_opts,
                move |session| {
                    session.delete_memo(id)?;
                    Ok(Some(json!({ "ok": true, "id": id })))
                },
            ))
        }
        "updateMemoShape" => {
            let shape_value = obj
                .get("shape")
                .cloned()
                .or_else(|| {
                    obj.get("shapeJson")
                        .and_then(Value::as_str)
                        .and_then(|raw| serde_json::from_str::<Value>(raw).ok())
                })
                .unwrap_or(Value::Null);
            let shape: HwpMemoShape = match serde_json::from_value(shape_value) {
                Ok(shape) => shape,
                Err(err) => {
                    return Some(error_json(&ConsorsOfficeError::InvalidArgument(format!(
                        "메모 모양 값이 올바르지 않습니다: {err}"
                    ))))
                }
            };
            Some(run_mutation(
                reg,
                session_id,
                owner,
                now,
                delta_opts,
                move |session| {
                    let saved = session.update_memo_shape(&shape)?;
                    Ok(Some(json!({ "ok": true, "shape": saved })))
                },
            ))
        }
        "insertTextInCellByPath"
        | "deleteTextInCellByPath"
        | "splitParagraphInCellByPath"
        | "mergeParagraphInCellByPath"
        | "insertTableRowAtPath"
        | "deleteTableRowAtPath"
        | "insertTableColumnAtPath"
        | "deleteTableColumnAtPath"
        | "mergeTableCellsAtPath"
        | "splitTableCellAtPath"
        | "setTablePropertiesAtPath" => {
            let (section, para, cell_path) = match req_cell_path_target(obj) {
                Ok(v) => v,
                Err(err) => return Some(error_json(&err)),
            };
            let op_name = op.to_string();
            let parsed = match op_name.as_str() {
                "insertTextInCellByPath" => {
                    let char_offset =
                        get_usize(obj, &["charOffset", "char_offset", "offset"]).unwrap_or(0);
                    let text = match req_str(obj, &["text"]) {
                        Ok(v) => v.to_string(),
                        Err(err) => return Some(error_json(&err)),
                    };
                    Ok((
                        "text",
                        parse_raw_json_value("null").unwrap_or(Value::Null),
                        char_offset,
                        text,
                    ))
                }
                "deleteTextInCellByPath" => {
                    let char_offset =
                        get_usize(obj, &["charOffset", "char_offset", "offset"]).unwrap_or(0);
                    let len = get_usize(obj, &["len", "length", "count"]).unwrap_or(0);
                    Ok((
                        "text",
                        json!({"offset": char_offset, "len": len}),
                        0,
                        String::new(),
                    ))
                }
                "splitParagraphInCellByPath" => {
                    let char_offset =
                        get_usize(obj, &["charOffset", "char_offset", "offset"]).unwrap_or(0);
                    Ok(("split", Value::Null, char_offset, String::new()))
                }
                "mergeParagraphInCellByPath" => Ok(("merge", Value::Null, 0, String::new())),
                "insertTableRowAtPath" => {
                    let at_row = get_usize(obj, &["atRow", "at_row", "row"]).unwrap_or(0);
                    Ok((
                        "insertRow",
                        json!({"atRow": at_row, "below": get_bool(obj, &["below"])}),
                        0,
                        String::new(),
                    ))
                }
                "deleteTableRowAtPath" => {
                    let row = get_usize(obj, &["row"]).unwrap_or(0);
                    Ok(("deleteRow", json!({"row": row}), 0, String::new()))
                }
                "insertTableColumnAtPath" => {
                    let at_col = get_usize(obj, &["atCol", "at_col", "col"]).unwrap_or(0);
                    Ok((
                        "insertCol",
                        json!({"atCol": at_col, "right": get_bool(obj, &["right"])}),
                        0,
                        String::new(),
                    ))
                }
                "deleteTableColumnAtPath" => {
                    let col = get_usize(obj, &["col"]).unwrap_or(0);
                    Ok(("deleteCol", json!({"col": col}), 0, String::new()))
                }
                "mergeTableCellsAtPath" => {
                    let r1 = get_usize(obj, &["r1"]).unwrap_or(0);
                    let c1 = get_usize(obj, &["c1"]).unwrap_or(0);
                    let r2 = get_usize(obj, &["r2"]).unwrap_or(0);
                    let c2 = get_usize(obj, &["c2"]).unwrap_or(0);
                    Ok((
                        "mergeCells",
                        json!({"r1": r1, "c1": c1, "r2": r2, "c2": c2}),
                        0,
                        String::new(),
                    ))
                }
                "splitTableCellAtPath" => {
                    let row = get_usize(obj, &["row"]).unwrap_or(0);
                    let col = get_usize(obj, &["col"]).unwrap_or(0);
                    let split_rows =
                        get_usize(obj, &["splitRows", "split_rows"]).unwrap_or(1) as u16;
                    let split_cols =
                        get_usize(obj, &["splitCols", "split_cols"]).unwrap_or(1) as u16;
                    Ok((
                        "splitCell",
                        json!({"row": row, "col": col, "splitRows": split_rows, "splitCols": split_cols}),
                        0,
                        String::new(),
                    ))
                }
                _ => {
                    let props_obj = obj
                        .get("properties")
                        .and_then(Value::as_object)
                        .unwrap_or(obj);
                    let page_break = match parse_optional_page_break(props_obj) {
                        Ok(v) => v,
                        Err(err) => return Some(error_json(&err)),
                    };
                    let cell_spacing_hu = match parse_optional_cell_spacing(props_obj) {
                        Ok(v) => v,
                        Err(err) => return Some(error_json(&err)),
                    };
                    let treat_as_char = get_bool(props_obj, &["treatAsChar", "treat_as_char"]);
                    let repeat_header = get_bool(props_obj, &["repeatHeader", "repeat_header"]);
                    Ok((
                        "setProps",
                        json!({
                            "pageBreak": page_break,
                            "cellSpacingHu": cell_spacing_hu,
                            "treatAsChar": treat_as_char,
                            "repeatHeader": repeat_header,
                        }),
                        0,
                        String::new(),
                    ))
                }
            };
            let (kind, data, char_offset, text) = match parsed {
                Ok(v) => v,
                Err(err) => return Some(error_json(&err)),
            };
            Some(run_mutation(
                reg,
                session_id,
                owner,
                now,
                delta_opts,
                move |session| match kind {
                    "text" => {
                        let raw = if op_name == "insertTextInCellByPath" {
                            session.insert_text_in_cell_at_path(
                                section,
                                para,
                                &cell_path,
                                char_offset,
                                &text,
                            )?
                        } else {
                            let offset = char_offset
                                .max(data.get("offset").and_then(Value::as_u64).unwrap_or(0)
                                    as usize);
                            let len = data.get("len").and_then(Value::as_u64).unwrap_or(0) as usize;
                            session.delete_text_in_cell_at_path(
                                section, para, &cell_path, offset, len,
                            )?
                        };
                        Ok(Some(parse_raw_json_value(&raw)?))
                    }
                    "split" => {
                        let raw = session.split_paragraph_in_cell_at_path(
                            section,
                            para,
                            &cell_path,
                            char_offset,
                        )?;
                        Ok(Some(parse_raw_json_value(&raw)?))
                    }
                    "merge" => {
                        let raw =
                            session.merge_paragraph_in_cell_at_path(section, para, &cell_path)?;
                        Ok(Some(parse_raw_json_value(&raw)?))
                    }
                    "insertRow" => {
                        let at_row =
                            data.get("atRow").and_then(Value::as_u64).unwrap_or(0) as usize;
                        let raw =
                            session.insert_table_row_at_path(section, para, &cell_path, at_row)?;
                        Ok(Some(parse_raw_json_value(&raw)?))
                    }
                    "deleteRow" => {
                        let row = data.get("row").and_then(Value::as_u64).unwrap_or(0) as usize;
                        let raw =
                            session.delete_table_row_at_path(section, para, &cell_path, row)?;
                        Ok(Some(parse_raw_json_value(&raw)?))
                    }
                    "insertCol" => {
                        let at_col =
                            data.get("atCol").and_then(Value::as_u64).unwrap_or(0) as usize;
                        let raw = session
                            .insert_table_column_at_path(section, para, &cell_path, at_col)?;
                        Ok(Some(parse_raw_json_value(&raw)?))
                    }
                    "deleteCol" => {
                        let col = data.get("col").and_then(Value::as_u64).unwrap_or(0) as usize;
                        let raw =
                            session.delete_table_column_at_path(section, para, &cell_path, col)?;
                        Ok(Some(parse_raw_json_value(&raw)?))
                    }
                    "mergeCells" => {
                        let r1 = data.get("r1").and_then(Value::as_u64).unwrap_or(0) as usize;
                        let c1 = data.get("c1").and_then(Value::as_u64).unwrap_or(0) as usize;
                        let r2 = data.get("r2").and_then(Value::as_u64).unwrap_or(0) as usize;
                        let c2 = data.get("c2").and_then(Value::as_u64).unwrap_or(0) as usize;
                        let raw = session
                            .merge_table_cells_at_path(section, para, &cell_path, r1, c1, r2, c2)?;
                        Ok(Some(parse_raw_json_value(&raw)?))
                    }
                    "splitCell" => {
                        let row = data.get("row").and_then(Value::as_u64).unwrap_or(0) as usize;
                        let col = data.get("col").and_then(Value::as_u64).unwrap_or(0) as usize;
                        let split_rows =
                            data.get("splitRows").and_then(Value::as_u64).unwrap_or(1) as u16;
                        let split_cols =
                            data.get("splitCols").and_then(Value::as_u64).unwrap_or(1) as u16;
                        let raw = session.split_table_cell_at_path(
                            section, para, &cell_path, row, col, split_rows, split_cols,
                        )?;
                        Ok(Some(parse_raw_json_value(&raw)?))
                    }
                    _ => {
                        let page_break = match data.get("pageBreak") {
                            None | Some(Value::Null) => None,
                            Some(value) => {
                                Some(parse_table_page_break_value(value).map_err(|err| {
                                    ConsorsOfficeError::InvalidArgument(err.to_string())
                                })?)
                            }
                        };
                        let cell_spacing_hu = data
                            .get("cellSpacingHu")
                            .and_then(Value::as_i64)
                            .and_then(|v| i32::try_from(v).ok());
                        let treat_as_char = data.get("treatAsChar").and_then(Value::as_bool);
                        let repeat_header = data.get("repeatHeader").and_then(Value::as_bool);
                        let report = session.set_table_properties_at_path(
                            section,
                            para,
                            &cell_path,
                            treat_as_char,
                            repeat_header,
                            page_break,
                            cell_spacing_hu,
                        )?;
                        let mut val = serde_json::to_value(&report).map_err(|err| {
                            ConsorsOfficeError::CorruptedContainer(format!(
                                "표 속성 직렬화 오류: {err}"
                            ))
                        })?;
                        if let Some(map) = val.as_object_mut() {
                            map.insert("ok".to_string(), Value::Bool(true));
                        }
                        Ok(Some(val))
                    }
                },
            ))
        }
        "runHwpctlAction" => {
            let action = match req_str(obj, &["action"]) {
                Ok(a) => a.to_string(),
                Err(err) => return Some(error_json(&err)),
            };
            let params_json = req_json_string_or_value(obj, &["params", "paramsJson"]).ok();
            Some(run_mutation(
                reg,
                session_id,
                owner,
                now,
                delta_opts,
                move |session| {
                    let ok = session
                        .editor_mut()
                        .run_hwpctl_action(&action, params_json.as_deref())
                        .map_err(map_session_command_error)?;
                    Ok(Some(Value::Bool(ok)))
                },
            ))
        }
        _ => None,
    }
}

#[cfg(test)]
#[path = "hwp_session_tests.rs"]
mod tests;
