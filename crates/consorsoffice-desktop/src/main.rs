//! ConsorsOffice desktop shell for Windows (WebView2) and macOS (WKWebView): a Tauri v2 window that
//! loads the WebUI from assets embedded in the executable and routes every UI request to `ConsorsOfficeIpcRouter::dispatch`
//! in-process. No HTTP server, browser, or remote content is involved.

#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod app_commands;
mod app_quit;
mod audit_log;
mod confirm_dialog;
mod conflict_recovery;
mod copilot;
mod copilot_http;
mod copilot_keychain;
mod copilot_shared;
mod deterministic_raster;
mod dialog_safe;
mod doc_hwp;
mod doc_pdf;
mod doc_pdf_marks;
mod enterprise_policy;
mod font_catalog;
mod font_styles;
// Linux webview runtime fixes (PD-125); other OSes compile it only for its decision-logic tests.
#[cfg(any(target_os = "linux", test))]
mod linux_runtime;
#[cfg(unix)]
mod linux_signal;
mod macos_language;
mod mcp_client;
mod mcp_register;
mod new_document_link;
mod open_feedback;
mod open_link;
mod os_recent;
mod page_screenshot;
mod pages_bundle_dir;
mod pdf_edit_annots;
mod pdf_edit_annots_ap;
mod pdf_edit_annots_safe;
mod pdf_edit_attach;
mod pdf_edit_budget;
mod pdf_edit_build;
mod pdf_edit_carry;
mod pdf_edit_engine;
mod pdf_edit_forms;
mod pdf_edit_incremental;
mod pdf_edit_incremental_actions;
mod pdf_edit_incremental_forms;
mod pdf_edit_incremental_locks;
mod pdf_edit_incremental_sanitize;
mod pdf_edit_incremental_val;
mod pdf_edit_incremental_writer;
mod pdf_edit_incremental_xref;
mod pdf_edit_ink;
mod pdf_edit_inspect;
mod pdf_edit_job;
mod pdf_edit_labels;
mod pdf_edit_oc;
mod pdf_edit_os;
mod pdf_edit_outlines;
mod pdf_edit_overlay;
mod pdf_edit_preserve;
mod pdf_edit_redact;
mod pdf_edit_scan;
mod pdf_edit_session;
mod pdf_edit_supervisor;
mod pdf_edit_text_pos;
mod pdf_edit_tree;
mod pdf_edit_value;
mod pdf_edit_wire;
mod pdf_edit_worker;
mod pdf_export;
mod pdf_extract;
mod pdf_first_page;
mod pdf_font_face;
mod pdf_font_fallbacks;
mod pdf_font_select;
mod pdf_fonts;
mod pdf_job;
mod pdf_pua;
mod pdf_synthetic;
mod pdf_tounicode;
mod preview;
mod print_sources;
mod print_webview;
mod printer_options;
mod raster_budget;
mod recent;
mod recovery;
mod save_error;
mod save_file;
mod save_thumbnail;
mod save_verify;
mod sensitive_path;
mod session_end_windows;
mod shell_caller;
mod single_instance;
mod smoke;
mod smoke_steps;
mod studio_frame;
mod svg_budget;
mod system_open;
mod tracked_files;
mod update_check;
mod update_install;
mod user_templates;
mod window_commands;
mod window_state;
mod windows;

// The Dock's 종료, AppleScript `quit` and a shutdown reach the quit queue through this hook (PD-189).
#[cfg(target_os = "macos")]
mod macos_terminate;
// The reference app installs a native menu bar only on macOS; on Windows and Linux the page draws
// the menu row (PD-121). The macOS bar and the state it shows live in these two modules; the other
// OSes have no bar to keep in step.
#[cfg(target_os = "macos")]
mod menu_state;
#[cfg(target_os = "macos")]
mod native_menu;
#[cfg(not(target_os = "macos"))]
mod menu_state {
    use tauri::AppHandle;

    pub fn refresh_logged(_app: &AppHandle) {}

    pub fn forget(_app: &AppHandle, _label: &str) {}
}

use consorsoffice_app::{ConsorsOfficeIpcRouter, ShellWriters};
use consorsoffice_formats::PdfWriteOptions;
use save_error::SaveError;
use save_file::{
    save_in_place_with_conflict_recovery, write_document_bytes, ConflictAction,
    InPlaceConflictResult, SaveOutcome, SaveRequest,
};
use serde::Serialize;
use shell_caller::ShellCaller;
use smoke::{SmokeProbe, SMOKE_TIMEOUT};
use tauri::{AppHandle, Manager, WebviewWindow};
use tauri_plugin_dialog::{
    DialogExt, MessageDialogButtons, MessageDialogKind, MessageDialogResult,
};
use tracked_files::DiskState;
use window_commands::AppWindows;
use windows::WindowKind;

/// Error shape returned to the WebView. It matches the `--serve` HTTP error body
/// (`{"status":"error","message":...}`) so the UI reports both transports identically.
#[derive(Debug, Serialize, PartialEq, Eq)]
pub struct IpcError {
    status: &'static str,
    message: String,
}

impl IpcError {
    pub fn new(message: impl Into<String>) -> Self {
        Self {
            status: "error",
            message: message.into(),
        }
    }
}

const MAX_DESKTOP_SMART_PAYLOAD_BYTES: usize = 64 * 1024;

#[derive(serde::Deserialize)]
struct SmartActionProbe<'a> {
    action: Option<&'a str>,
}

#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct McpListToolsActionRequest {
    #[expect(
        dead_code,
        reason = "action discriminator matched before deserialization"
    )]
    action: String,
    #[serde(default)]
    refresh: bool,
}

#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct McpApprovalSetActionRequest {
    #[expect(
        dead_code,
        reason = "action discriminator matched before deserialization"
    )]
    action: String,
    server_id: String,
    tool_name: String,
    tier: String,
    #[serde(default)]
    scope: Option<String>,
    #[serde(default)]
    schema_hash: Option<String>,
}

#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct McpPoolStatusActionRequest {
    #[expect(
        dead_code,
        reason = "action discriminator matched before deserialization"
    )]
    action: String,
}

#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct AuditVerifyActionRequest {
    #[expect(
        dead_code,
        reason = "action discriminator matched before deserialization"
    )]
    action: String,
}

#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct AuditExportActionRequest {
    #[expect(
        dead_code,
        reason = "action discriminator matched before deserialization"
    )]
    action: String,
    #[serde(default)]
    max_bytes: Option<usize>,
}

#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct AuditSummaryActionRequest {
    #[expect(
        dead_code,
        reason = "action discriminator matched before deserialization"
    )]
    action: String,
}

/// Multiplexes desktop-owned MCP pool and tamper-evident audit actions on top of the existing
/// `run_smart_assistant` IPC command, preserving `ipc_commands = 16` and zero new capabilities.
fn try_dispatch_desktop_smart_action(
    app_data_dir: Option<&std::path::Path>,
    config_root: Option<&std::path::Path>,
    payload: &str,
) -> Option<Result<String, IpcError>> {
    let trimmed = payload.strip_prefix('\u{FEFF}').unwrap_or(payload).trim();
    if !trimmed.starts_with('{') || trimmed.len() > MAX_DESKTOP_SMART_PAYLOAD_BYTES {
        return None;
    }
    let probe: SmartActionProbe<'_> = serde_json::from_str(trimmed).ok()?;
    let action = probe.action?;
    match action {
        "copilot_mcp_list_tools" => {
            let req: McpListToolsActionRequest = match serde_json::from_str(trimmed) {
                Ok(v) => v,
                Err(_) => {
                    return Some(Err(IpcError::new(
                        "MCP 도구 목록 요청 형식이 올바르지 않습니다.",
                    )));
                }
            };
            let Some(app_data) = app_data_dir else {
                return Some(Err(IpcError::new(
                    "로컬 MCP 설정 폴더를 확인할 수 없습니다.",
                )));
            };
            let result = mcp_client::list_tools_for_ipc(config_root, app_data, req.refresh)
                .and_then(|snap| {
                    serde_json::to_string(&snap)
                        .map_err(|_| "로컬 MCP 도구 목록 직렬화에 실패했습니다.".to_string())
                })
                .map_err(IpcError::new);
            Some(result)
        }
        "copilot_mcp_approval_set" => {
            let req: McpApprovalSetActionRequest = match serde_json::from_str(trimmed) {
                Ok(v) => v,
                Err(_) => {
                    return Some(Err(IpcError::new(
                        "MCP 승인 설정 요청 형식이 올바르지 않습니다.",
                    )));
                }
            };
            let Some(app_data) = app_data_dir else {
                return Some(Err(IpcError::new(
                    "로컬 MCP 승인 설정 폴더를 확인할 수 없습니다.",
                )));
            };
            let result = mcp_client::set_tool_approval_for_ipc(
                app_data,
                &req.server_id,
                &req.tool_name,
                &req.tier,
                req.scope.as_deref(),
                req.schema_hash.as_deref(),
            )
            .and_then(|res| {
                serde_json::to_string(&res)
                    .map_err(|_| "MCP 승인 응답 직렬화에 실패했습니다.".to_string())
            })
            .map_err(IpcError::new);
            Some(result)
        }
        "copilot_mcp_pool_status" => {
            let _req: McpPoolStatusActionRequest = match serde_json::from_str(trimmed) {
                Ok(v) => v,
                Err(_) => {
                    return Some(Err(IpcError::new(
                        "MCP 상태 요청 형식이 올바르지 않습니다.",
                    )));
                }
            };
            let status = mcp_client::pool_status_for_ipc();
            Some(
                serde_json::to_string(&status)
                    .map_err(|_| IpcError::new("MCP 풀 상태 직렬화에 실패했습니다.")),
            )
        }
        "copilot_audit_verify" => {
            let _req: AuditVerifyActionRequest = match serde_json::from_str(trimmed) {
                Ok(v) => v,
                Err(_) => {
                    return Some(Err(IpcError::new(
                        "감사 로그 검증 요청 형식이 올바르지 않습니다.",
                    )));
                }
            };
            let Some(app_data) = app_data_dir else {
                return Some(Err(IpcError::new("감사 로그 폴더를 확인할 수 없습니다.")));
            };
            let outcome = audit_log::verify_audit_chain_under_app_data(app_data);
            Some(
                serde_json::to_string(&outcome)
                    .map_err(|_| IpcError::new("감사 로그 검증 결과 직렬화에 실패했습니다.")),
            )
        }
        "copilot_audit_export" => {
            let req: AuditExportActionRequest = match serde_json::from_str(trimmed) {
                Ok(v) => v,
                Err(_) => {
                    return Some(Err(IpcError::new(
                        "감사 로그 내보내기 요청 형식이 올바르지 않습니다.",
                    )));
                }
            };
            let Some(app_data) = app_data_dir else {
                return Some(Err(IpcError::new("감사 로그 폴더를 확인할 수 없습니다.")));
            };
            let result = audit_log::export_audit_jsonl_under_app_data(app_data, req.max_bytes)
                .and_then(|res| {
                    serde_json::to_string(&res)
                        .map_err(|_| "감사 로그 내보내기 응답 직렬화에 실패했습니다.".to_string())
                })
                .map_err(IpcError::new);
            Some(result)
        }
        "copilot_audit_summary" => {
            let _req: AuditSummaryActionRequest = match serde_json::from_str(trimmed) {
                Ok(v) => v,
                Err(_) => {
                    return Some(Err(IpcError::new(
                        "감사 로그 요약 요청 형식이 올바르지 않습니다.",
                    )));
                }
            };
            let Some(app_data) = app_data_dir else {
                return Some(Err(IpcError::new("감사 로그 폴더를 확인할 수 없습니다.")));
            };
            let result = audit_log::summarize_audit_metrics_under_app_data(app_data)
                .and_then(|res| {
                    serde_json::to_string(&res)
                        .map_err(|_| "감사 로그 요약 응답 직렬화에 실패했습니다.".to_string())
                })
                .map_err(IpcError::new);
            Some(result)
        }
        _ => None,
    }
}

/// Single engine entry point for the WebView: the same 16 commands the `--serve` mode exposes
/// over `POST /api/ipc`. Runs on a blocking worker so long engine calls never freeze the window.
#[tauri::command]
async fn ipc_dispatch(
    _caller: ShellCaller,
    app: AppHandle,
    window: WebviewWindow,
    command: String,
    payload: String,
    on_stream: Option<tauri::ipc::JavaScriptChannelId>,
) -> Result<String, IpcError> {
    let probe_command = command.clone();
    // Never pass raw `hwp_session` payloads (which may carry save/open passwords or document bytes)
    // into `SmokeProbe::observe`.
    let probe_payload = app
        .try_state::<SmokeProbe>()
        .filter(|_| command != "hwp_session")
        .map(|_| payload.clone());
    // The window label owns the sheet and HWP sessions the command opens; they close with the window.
    let owner = window.label().to_string();
    let app_data_dir = app.path().app_data_dir().ok();
    let config_root = app.path().config_dir().ok();
    let font_dirs = pdf_job::pdf_font_dirs(&app);
    // The page's channel for the copilot's streamed text (PD-268). A request that names none gets its answer whole.
    let stream_channel = on_stream.map(|id| id.channel_on(window.as_ref().clone()));
    let result = tauri::async_runtime::spawn_blocking(move || {
        if command == "run_smart_assistant" {
            if let Some(handled) = try_dispatch_desktop_smart_action(
                app_data_dir.as_deref(),
                config_root.as_deref(),
                &payload,
            ) {
                return handled;
            }
        }
        // A rich document converted to PDF is laid out and drawn here (PD-167); the engine keeps
        // its own PDF as the fallback. The font database is built when a PDF is first drawn. A
        // document converted to HWP is written by rhwp here (PD-178); there is no fallback.
        let font_dirs_thumb = font_dirs.clone();
        let draw = |hwpx: &[u8], options: &PdfWriteOptions| {
            doc_pdf::hwpx_to_pdf(hwpx, options, &pdf_fonts::shared_font_db(&font_dirs))
        };
        let draw_doc_pdf = |bytes: &[u8],
                            fmt: consorsoffice_formats::DocumentFormat,
                            title: Option<&str>,
                            options: &PdfWriteOptions| {
            doc_pdf::doc_to_pdf(bytes, fmt, title, options)
        };
        let draw_pages_pdf =
            |pages_bytes: &[u8], title: Option<&str>| doc_pdf::pages_to_pdf(pages_bytes, title);
        let save_hwp = |hwpx: &[u8]| doc_hwp::hwpx_to_hwp(hwpx);
        let draw_thumb = |hwpx: &[u8]| {
            save_thumbnail::render_hwpx_first_page_png(
                hwpx,
                &pdf_fonts::shared_font_db(&font_dirs_thumb),
            )
        };
        let emit = |event: &consorsoffice_app::CopilotStreamEvent<'_>| {
            if let Some(channel) = &stream_channel {
                copilot_http::send_stream_piece(channel, event);
            }
        };
        let (allow_lan_local, use_system_proxy) = copilot_shared::current_network_prefs();
        let (enterprise_guard, audit_required) = match enterprise_policy::runtime_policy() {
            Ok(policy) => {
                let mut guard = policy.copilot_guard();
                guard.allow_lan_local = allow_lan_local
                    && policy.network_mode
                        != consorsoffice_app::copilot::types::NetworkMode::LoopbackOnly;
                guard.proxy_active =
                    policy.https_proxy.is_some() && (policy.proxy_from_admin || use_system_proxy);
                if policy.audit_log.enabled {
                    match audit_log::runtime_status_for_enabled() {
                        Ok(()) => (guard, true),
                        Err(err) => {
                            eprintln!("audit log init failed: {err}");
                            (
                                consorsoffice_app::copilot::types::CopilotEnterpriseGuard::from_load_error(
                                    "감사 로그를 초기화하지 못했습니다.".to_string(),
                                ),
                                true,
                            )
                        }
                    }
                } else {
                    (guard, false)
                }
            }
            Err(err) => (
                consorsoffice_app::copilot::types::CopilotEnterpriseGuard::from_load_error(err),
                false,
            ),
        };
        let audit_sink = |event: &consorsoffice_app::copilot::types::CopilotAuditEvent<'_>| {
            let extras = audit_log::telemetry_extras_from_event(event);
            audit_log::record_runtime_event_with_telemetry(event, &extras, audit_required).map_err(
                |err| {
                    eprintln!("audit log record failed: {err}");
                    consorsoffice_formats::ConsorsOfficeError::SecurityViolation(
                        "감사 로그를 기록하지 못해 요청이 차단되었습니다.".to_string(),
                    )
                },
            )
        };
        let writers = ShellWriters {
            pdf: Some(&draw),
            doc_pdf: Some(&draw_doc_pdf),
            pages_pdf: Some(&draw_pages_pdf),
            hwp: Some(&save_hwp),
            thumbnail: Some(&draw_thumb),
            engine_svg_rasterizer: Some(&deterministic_raster::rasterize_deterministic_svg),
            llm: Some(&copilot_http::complete),
            llm_stream: Some(&copilot_http::complete_stream),
            copilot_events: stream_channel.is_some().then_some(&emit as _),
            copilot_enterprise: Some(&enterprise_guard),
            copilot_audit: Some(&audit_sink),
        };
        ConsorsOfficeIpcRouter::dispatch_for_owner_with_shell_writers(
            &command, &payload, &owner, writers,
        )
        .map_err(|err| IpcError::new(err.to_string()))
    })
    .await
    .map_err(|err| {
        eprintln!("ipc: {probe_command} task failed: {err}");
        IpcError::new("요청을 처리하지 못했습니다. 다시 시도해 주세요.")
    })?;
    if let Some(probe) = app.try_state::<SmokeProbe>() {
        probe.observe(
            &probe_command,
            probe_payload.as_deref().unwrap_or_default(),
            result.is_ok(),
        );
    }
    result
}

/// Saves converted document bytes to a location the user picks in the native save dialog.
/// The WebView never supplies a file-system path: it only proposes a file name, and the path
/// comes from the dialog shown by this process.
#[expect(
    clippy::too_many_arguments,
    reason = "Tauri command signature mirrors IPC invocation parameters"
)]
#[tauri::command]
async fn save_document_file(
    _caller: ShellCaller,
    app: AppHandle,
    window: WebviewWindow,
    file_name: String,
    base64: String,
    in_place: Option<bool>,
    export_only: Option<bool>,
    track_saved: Option<bool>,
    thumbnail_svg: Option<String>,
) -> Result<SaveOutcome, IpcError> {
    let (_, ext) = save_file::split_file_name(&file_name).map_err(IpcError::new)?;
    let mode = save_file::resolve_save_mode(
        &ext,
        save_file::SaveOptions {
            in_place,
            export_only,
            track_saved,
        },
    )
    .map_err(IpcError::new)?;
    let font_dirs = pdf_job::pdf_font_dirs(&app);
    // Decoding and checking a document of up to 256MiB takes a while: off the async workers. The
    // preview picture (first page as SVG, PD-132) is made here too and never fails the save.
    let request = tauri::async_runtime::spawn_blocking(move || {
        let request = SaveRequest::parse_owned(&file_name, base64)?;
        Ok::<_, String>(match thumbnail_svg {
            Some(svg) => request.with_thumbnail(&svg, &font_dirs),
            None => request.with_drawn_thumbnail(&font_dirs),
        })
    })
    .await
    .map_err(|err| {
        eprintln!("save: document check task failed: {err}");
        IpcError::new("문서를 확인하지 못했습니다.")
    })?
    .map_err(IpcError::new)?;
    let tracked = if mode == save_file::SaveMode::InPlace {
        window_commands::tracked_file(&app, window.label())
            .filter(|tracked| tracked.extension_matches(request.extension()))
    } else {
        None
    };
    match save_file::route_save_request(mode, tracked.is_some()) {
        save_file::SaveRoute::InPlaceTracked => {
            if let Some(tracked) = tracked {
                return save_tracked(&app, &window, tracked, request).await;
            }
            save_via_dialog(&app, &window, request, true).await
        }
        save_file::SaveRoute::Dialog { track_saved } => {
            save_via_dialog(&app, &window, request, track_saved).await
        }
    }
}

/// Asks where to save with the native save dialog; `None` when the user cancels (or declines to save
/// under an extension of another format, PD-177). The page proposes
/// the file name only (`file_name`, `label` for the filter), the path stays in Rust.
pub(crate) async fn pick_save_path(
    app: &AppHandle,
    window: &WebviewWindow,
    title: &str,
    file_name: &str,
    label: &str,
    extension: &str,
) -> Result<Option<std::path::PathBuf>, IpcError> {
    let (tx, rx) = std::sync::mpsc::channel();
    app.dialog()
        .file()
        .set_parent(window)
        .set_title(title)
        .set_file_name(file_name)
        .add_filter(label, &[extension])
        .save_file(move |picked| {
            let _ = tx.send(picked);
        });
    let picked = tauri::async_runtime::spawn_blocking(move || rx.recv().ok().flatten())
        .await
        .map_err(|err| {
            eprintln!("save: dialog task failed: {err}");
            IpcError::new("저장 대화상자를 열지 못했습니다.")
        })?;
    let Some(picked) = picked else {
        return Ok(None);
    };
    let path = picked.into_path().map_err(|err| {
        eprintln!("save: chosen path failed: {err}");
        IpcError::new("저장 위치를 확인할 수 없습니다.")
    })?;
    // The dialog lets the user retype the name: a document is not silently written under an
    // extension of another format.
    if !tracked_files::path_has_extension(&path, extension)
        && !confirm_other_extension(app, window, &path, extension).await?
    {
        return Ok(None);
    }
    Ok(Some(path))
}

const OTHER_EXTENSION_TITLE: &str = "확장자 확인";

/// The wording for a name whose extension is not the format of the bytes: one status sentence (the
/// buttons carry the choice), naming the file by its name only (PD-088).
fn other_extension_message(file_name: &str, extension: &str) -> String {
    format!("{file_name}의 확장자가 .{extension} 형식과 다릅니다.")
}

/// Asks (native dialog) whether to save under a name whose extension is not `extension`'s format.
async fn confirm_other_extension(
    app: &AppHandle,
    window: &WebviewWindow,
    path: &std::path::Path,
    extension: &str,
) -> Result<bool, IpcError> {
    let dialog_app = app.clone();
    let parent = window.clone();
    let message = other_extension_message(&windows::display_name(path), extension);
    tauri::async_runtime::spawn_blocking(move || {
        dialog_app
            .dialog()
            .message(dialog_safe::message_text(&message))
            .title(OTHER_EXTENSION_TITLE)
            .kind(MessageDialogKind::Warning)
            .parent(&parent)
            .buttons(MessageDialogButtons::OkCancelCustom(
                "그대로 저장".to_string(),
                "저장 취소".to_string(),
            ))
            .blocking_show()
    })
    .await
    .map_err(|err| {
        eprintln!("save: extension dialog task failed: {err}");
        IpcError::new("확인 대화상자를 열지 못했습니다.")
    })
}

/// Asks where to save with the native dialog and writes the request there.
async fn save_via_dialog(
    app: &AppHandle,
    window: &WebviewWindow,
    request: SaveRequest,
    track_saved: bool,
) -> Result<SaveOutcome, IpcError> {
    let Some(path) = pick_save_path(
        app,
        window,
        "문서 저장",
        request.file_name(),
        &request.filter_label(),
        request.extension(),
    )
    .await?
    else {
        return Ok(SaveOutcome::cancelled());
    };
    let written = tauri::async_runtime::spawn_blocking(move || {
        write_document_bytes(&path, request.bytes()).map(|written| (path, written))
    })
    .await
    .map_err(|err| {
        eprintln!("save: write task failed: {err}");
        IpcError::new("파일을 쓰지 못했습니다.")
    })?
    .map_err(|err| report_save_failure(app, window, &err))?;
    let (path, written) = written;
    if track_saved {
        window_commands::note_saved_path(app, window.label(), &path, written.fingerprint);
    }
    Ok(SaveOutcome::saved(&path, written.bytes))
}

/// A document that could not be written: the shell shows the reference app's error dialog itself
/// (the page never words it) and the command fails with the reason alone, no path (PD-088).
fn report_save_failure(app: &AppHandle, window: &WebviewWindow, err: &SaveError) -> IpcError {
    save_error::show_dialog(app, window, err);
    err.to_ipc()
}

const EXTERNAL_CHANGE_TITLE: &str = "외부 변경 감지";
const CONFLICT_SAVE_COPY_LABEL: &str = "복구 문서로 보관";
const CONFLICT_OVERWRITE_LABEL: &str = "원본 덮어쓰기";
const CONFLICT_CANCEL_LABEL: &str = "저장 취소";

fn conflict_choice(result: MessageDialogResult) -> ConflictAction {
    match result {
        MessageDialogResult::Yes => ConflictAction::SaveConflictCopy,
        MessageDialogResult::No => ConflictAction::Overwrite,
        MessageDialogResult::Custom(label) if label == CONFLICT_SAVE_COPY_LABEL => {
            ConflictAction::SaveConflictCopy
        }
        MessageDialogResult::Custom(label) if label == CONFLICT_OVERWRITE_LABEL => {
            ConflictAction::Overwrite
        }
        _ => ConflictAction::Cancel,
    }
}

/// The reference app's wording for a file that changed behind the app's back, or that was deleted
/// or moved (its reason line, `state.rs` `external_modification_status`); the file is named by its
/// name only (PD-088).
fn external_change_message(file_name: &str, state: DiskState) -> String {
    let reason = if state == DiskState::Missing {
        "원본 파일이 삭제되었거나 이동되었습니다\n"
    } else {
        ""
    };
    format!(
        "원본 파일이 ConsorsOffice 밖에서 변경되었습니다.\n파일: {file_name}\n{reason}\n그대로 저장하면 외부에서 변경된 내용이 사라질 수 있습니다."
    )
}

/// Writes the document back to its own file. If the file changed on disk since it was opened, or was
/// deleted or moved, a native dialog offers archiving unsynced local edits into a separate conflict
/// recovery document, overwriting the original, or cancelling (PD-541).
async fn save_tracked(
    app: &AppHandle,
    window: &WebviewWindow,
    tracked: tracked_files::TrackedFile,
    request: SaveRequest,
) -> Result<SaveOutcome, IpcError> {
    let dialog_app = app.clone();
    let parent = window.clone();
    let path = tracked.path.clone();
    let file_name = windows::display_name(&tracked.shown);
    let fallback_data_dir = app.path().app_data_dir().ok();
    let result = tauri::async_runtime::spawn_blocking(move || {
        save_in_place_with_conflict_recovery(
            &path,
            &tracked.fingerprint,
            request.bytes(),
            fallback_data_dir.as_deref(),
            |state| {
                conflict_choice(
                    dialog_app
                        .dialog()
                        .message(dialog_safe::message_text(&external_change_message(
                            &file_name, state,
                        )))
                        .title(EXTERNAL_CHANGE_TITLE)
                        .kind(MessageDialogKind::Warning)
                        .parent(&parent)
                        .buttons(MessageDialogButtons::YesNoCancelCustom(
                            CONFLICT_SAVE_COPY_LABEL.to_string(),
                            CONFLICT_OVERWRITE_LABEL.to_string(),
                            CONFLICT_CANCEL_LABEL.to_string(),
                        ))
                        .blocking_show_with_result(),
                )
            },
        )
    })
    .await
    .map_err(|err| {
        eprintln!("save: tracked write task failed: {err}");
        IpcError::new("파일을 쓰지 못했습니다.")
    })?
    .map_err(|err| report_save_failure(app, window, &err))?;
    match result {
        InPlaceConflictResult::Declined => Ok(SaveOutcome::cancelled()),
        InPlaceConflictResult::ConflictSaved {
            recovery_path,
            written,
        } => {
            audit_log::record_security_event("doc.save", "document", "ok", "conflict_saved");
            Ok(SaveOutcome::conflict_saved(&recovery_path, written.bytes))
        }
        InPlaceConflictResult::Saved(written) => {
            window_commands::note_written(app, window.label(), written.fingerprint);
            Ok(SaveOutcome::saved(&tracked.shown, written.bytes))
        }
    }
}

/// Only the embedded app origin of this platform may be displayed; any other navigation is refused.
pub(crate) fn is_app_origin(url: &tauri::Url) -> bool {
    has_app_origin(url, cfg!(windows))
}

/// Whether `url` is the app origin: `http://tauri.localhost` where WebView2 serves the app
/// (`windows`), `tauri://localhost` elsewhere, and in neither case with a port. Tauri's own check of
/// a local page leaves the port out, and `*.localhost` leads to the loopback interface, so a server
/// of another process at `http://tauri.localhost:PORT` would otherwise be shown in a shell window,
/// which hands its page the window's command token.
pub(crate) fn has_app_origin(url: &tauri::Url, windows: bool) -> bool {
    let (scheme, host) = if windows {
        ("http", "tauri.localhost")
    } else {
        ("tauri", "localhost")
    };
    url.scheme() == scheme && url.host_str() == Some(host) && url.port().is_none()
}

/// Takes the editor's Noto Sans KR woff2 out of the assets embedded in the executable as the PDF
/// export's bundled face (PD-397). A shell without it still exports (system fonts), and the smoke
/// run fails on it (`smoke_steps::verify_pdf`).
fn register_bundled_pdf_face(context: &tauri::Context<tauri::Wry>) {
    let key = tauri::utils::assets::AssetKey::from(pdf_font_face::FACE_ASSET);
    let registered = context
        .assets()
        .get(&key)
        .ok_or_else(|| format!("{}이(가) 내장 자산에 없습니다.", pdf_font_face::FACE_ASSET))
        .and_then(|woff2| pdf_font_face::register(&woff2));
    if let Err(err) = registered {
        eprintln!("PDF 번들 글꼴: {err}");
    }
    let bold_key = tauri::utils::assets::AssetKey::from(pdf_font_face::BOLD_FACE_ASSET);
    if let Some(bold_woff2) = context.assets().get(&bold_key) {
        if let Err(err) = pdf_font_face::register_bold(&bold_woff2) {
            eprintln!("PDF 번들 굵은 글꼴: {err}");
        }
    }
    let serif_key = tauri::utils::assets::AssetKey::from(pdf_font_face::SERIF_FACE_ASSET);
    if let Some(serif_woff2) = context.assets().get(&serif_key) {
        if let Err(err) = pdf_font_face::register_serif(&serif_woff2) {
            eprintln!("PDF 번들 바탕 글꼴: {err}");
        }
    }
    let serif_bold_key = tauri::utils::assets::AssetKey::from(pdf_font_face::SERIF_BOLD_FACE_ASSET);
    if let Some(serif_bold_woff2) = context.assets().get(&serif_bold_key) {
        if let Err(err) = pdf_font_face::register_serif_bold(&serif_bold_woff2) {
            eprintln!("PDF 번들 굵은 바탕 글꼴: {err}");
        }
    }
}

/// Whether the first argument requests the headless version line (PD-691).
fn version_requested(args: &[std::ffi::OsString]) -> bool {
    args.get(1)
        .is_some_and(|arg| arg.as_os_str() == std::ffi::OsStr::new("--version"))
}

fn main() {
    let version_args: Vec<std::ffi::OsString> = std::env::args_os().collect();
    if version_requested(&version_args) {
        println!("ConsorsOffice {}", env!("CARGO_PKG_VERSION"));
        return;
    }
    // The PDF worker process (PD-170): the shell's own binary, started by the shell with its
    // standard input and output connected to it. It must not start anything of the shell.
    if std::env::args_os().nth(1).as_deref()
        == Some(std::ffi::OsStr::new(pdf_edit_wire::WORKER_ARG))
    {
        std::process::exit(pdf_edit_worker::run());
    }
    if let Some(code) = mcp_register::run_mcp_cli_if_requested() {
        std::process::exit(code);
    }
    let context = tauri::generate_context!();
    register_bundled_pdf_face(&context);
    if let Some(code) = page_screenshot::maybe_run_cli() {
        std::process::exit(code);
    }
    // Before any webview exists: WebKitGTK reads these variables when it starts.
    #[cfg(target_os = "linux")]
    linux_runtime::apply_linux_runtime_fixes();

    // Before the menu bar exists: AppKit reads the language when it builds its own menu items.
    macos_language::prefer_korean();

    let launch_args = single_instance::collect_lossy_args_os(std::env::args_os());
    let smoke_mode = launch_args.iter().skip(1).any(|arg| arg == "--smoke");
    // Acquire the single-instance lock before constructing the Tauri runtime so secondary launches
    // forward their arguments + cwd (+ Linux activation token) and exit without initializing a
    // WebView/GTK/AppKit event loop. Helper/diagnostic modes (`--pdf-edit-worker`,
    // `page_screenshot`, `--smoke`) bypass single-instance locking.
    let single_instance_guard = if single_instance::should_bypass_args(&launch_args) {
        None
    } else {
        match single_instance::acquire_default() {
            single_instance::AcquireOutcome::Primary(guard) => Some(guard),
            single_instance::AcquireOutcome::SecondaryHandled => std::process::exit(0),
            single_instance::AcquireOutcome::Isolated => None,
        }
    };
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        // Used from Rust only (update_install.rs): none of its JS commands is granted to a window.
        .plugin(tauri_plugin_updater::Builder::new().build())
        .invoke_handler(tauri::generate_handler![
            ipc_dispatch,
            save_document_file,
            pdf_job::pdf_export_start,
            pdf_job::pdf_export_pages,
            pdf_job::pdf_export_finish,
            pdf_edit_job::pdf_edit_open,
            pdf_edit_job::pdf_edit_apply,
            pdf_edit_job::pdf_edit_render_page,
            pdf_edit_job::pdf_edit_split_merge,
            pdf_edit_job::pdf_edit_save,
            font_catalog::list_system_fonts,
            font_catalog::read_system_font,
            font_styles::list_font_styles,
            update_check::get_update_notice,
            update_check::check_for_updates,
            update_check::set_update_check,
            update_check::open_release_page,
            open_link::open_link,
            new_document_link::pick_new_document_path,
            new_document_link::pick_file_link,
            new_document_link::create_new_document_link,
            new_document_link::open_file_link,
            update_install::install_update,
            window_commands::open_document_window,
            window_commands::arrange_document_windows,
            window_commands::list_document_windows,
            window_commands::save_document_windows,
            window_commands::report_window_save_result,
            window_commands::focus_document_window,
            window_commands::open_file_in_new_window,
            window_commands::take_pending_open,
            window_commands::abandon_tracked_open,
            window_commands::report_window_state,
            window_commands::close_current_window,
            window_commands::list_recent_documents,
            window_commands::clear_recent_documents,
            #[cfg(target_os = "macos")]
            menu_state::report_menu_state,
            app_quit::quit_app,
            window_commands::end_close_prompt,
            confirm_dialog::confirm_dialog,
            confirm_dialog::confirm_close,
            print_webview::print_webview,
            print_sources::print_webview_with,
            print_sources::list_paper_sources,
            printer_options::printer_options,
            window_commands::ack_close_prompt,
            window_commands::open_recent_document,
            preview::get_recent_preview,
            user_templates::save_user_template,
            user_templates::list_user_templates,
            user_templates::read_user_template,
            user_templates::delete_user_template,
            recovery::save_recovery_snapshot,
            recovery::list_recovery_snapshots,
            recovery::load_recovery_snapshot,
            recovery::delete_recovery_snapshot,
            copilot_shared::get_copilot_shared_state,
            copilot_shared::set_copilot_shared_state,
            mcp_register::get_mcp_registration_status,
            mcp_register::register_mcp_server,
            mcp_client::get_mcp_client_status,
            mcp_client::call_mcp_client_tool,
        ])
        .setup(move |app| {
            let app_data_dir = app.path().app_data_dir().ok();
            match enterprise_policy::init_runtime(app_data_dir.as_deref()) {
                Ok(policy) => {
                    if let Err(err) =
                        audit_log::init_runtime(app_data_dir.as_deref(), policy.audit_log)
                    {
                        eprintln!("audit log: {err}");
                    }
                }
                Err(err) => {
                    eprintln!("enterprise policy: {err}");
                }
            }
            printer_options::restore(app.handle());
            app.manage(shell_caller::ShellTokens::default());
            app.manage(new_document_link::NewDocumentFolders::new());
            app.manage(if smoke_mode {
                AppWindows::without_geometry(app_data_dir)
            } else {
                AppWindows::new(app_data_dir)
            });
            app.manage(app_quit::AppQuit::default());
            app.manage(std::sync::Arc::new(pdf_job::PdfExports::default()));
            app.manage(std::sync::Arc::new(pdf_edit_job::PdfEdits::default()));
            app.manage(std::sync::Arc::new(font_catalog::SystemFonts::default()));
            // macOS gets the native menu bar beside the page's menu row; Windows and Linux have only
            // the page's row, as in the reference app (PD-121).
            #[cfg(target_os = "macos")]
            {
                app.manage(menu_state::MenuStates::default());
                native_menu::install(app)?;
            }
            update_check::start(app.handle(), smoke_mode);
            #[cfg(target_os = "macos")]
            menu_state::refresh(app.handle()).map_err(std::io::Error::other)?;
            let handle = app.handle().clone();
            app.manage(preview::PreviewState::with_font_dirs(
                pdf_job::pdf_font_dirs(&handle),
            ));
            if !smoke_mode {
                preview::warm_fonts(pdf_job::pdf_font_dirs(&handle));
            }
            if smoke_mode {
                app.manage(SmokeProbe::start(SMOKE_TIMEOUT));
                smoke::run_rust_steps(&handle);
                // The smoke run drives the HWP editor, so its first window is an HWP document window.
                window_commands::create_primary_window(&handle, WindowKind::Hwp)
                    .map_err(std::io::Error::other)?;
            } else if !window_commands::open_startup_files(&handle, std::env::args_os().skip(1)) {
                window_commands::create_primary_window(&handle, WindowKind::Start)
                    .map_err(std::io::Error::other)?;
            }
            // Attach the second-instance callback after startup windows exist so buffered early
            // messages focus the home hub or open documents deterministically, and register the guard
            // as a Tauri Resource so `cleanup_before_exit()` / `app.restart()` stops and joins the
            // listener thread from any thread before releasing the OS lock (PD-482).
            if let Some(guard) = single_instance_guard {
                let si_app = handle.clone();
                guard.attach(move |msg| {
                    window_commands::handle_second_instance(&si_app, msg);
                });
                let _ = app.resources_table().add(guard);
            }
            Ok(())
        })
        .build(context)
        .expect("ConsorsOffice desktop shell failed to start");
    // The Dock's 종료, AppleScript `quit` and a shutdown go through the quit queue (PD-189). A failure
    // is loud: the app still runs, but a terminate would skip the save prompts.
    #[cfg(target_os = "macos")]
    if let Err(err) = macos_terminate::install(app.handle()) {
        eprintln!("{err}");
    }
    // A logout or shutdown arrives as SIGTERM or SIGHUP and goes through the same queue (PD-191).
    // Windows hooks every window as it is built (`session_end_windows::attach`).
    #[cfg(target_os = "linux")]
    if let Err(err) = linux_signal::install(app.handle()) {
        eprintln!("{err}");
    }
    app.run(handle_run_event);
}

/// Application-level events. On macOS a Finder "open" (double click, drag onto the Dock icon,
/// "Open With") reaches a running or starting app as an Apple Event, not as a command-line
/// argument, and a quit from the Dock must go through each window's own save prompt in turn instead
/// of ending the process.
fn handle_run_event(app: &AppHandle, event: tauri::RunEvent) {
    match event {
        #[cfg(target_os = "macos")]
        tauri::RunEvent::Opened { urls } => window_commands::open_urls(app, urls),
        #[cfg(target_os = "macos")]
        tauri::RunEvent::Reopen {
            has_visible_windows: false,
            ..
        } => window_commands::reopen_on_dock_click(app),
        // Cmd+Q is the application menu's own quit item (`native_menu.rs`; Windows and Linux reach the
        // queue from the page, `app_quit::quit_app`). It takes the queue: one window at a time, a
        // cancelled save prompt stops the quit (`app_quit.rs`). An exit with a code (the queue's own
        // `app.exit(0)`) and the end after the last window closed pass. The Dock's 종료, AppleScript
        // `quit` and a system shutdown do not arrive here (the tao delegate has no
        // `applicationShouldTerminate:`): `macos_terminate.rs` adds it and sends them to the same queue.
        #[cfg(target_os = "macos")]
        tauri::RunEvent::ExitRequested {
            code: None, api, ..
        } => {
            if !app.webview_windows().is_empty() {
                api.prevent_exit();
                app_quit::request_app_quit(app);
            }
        }
        // Every end of the event loop passes here, also a macOS `terminate:` that finds no window open
        // (so none is destroyed), so the remembered geometry is written once more.
        tauri::RunEvent::Exit => {
            mcp_client::shutdown_pool();
            if let Some(windows) = app.try_state::<AppWindows>() {
                windows.persist_geometry();
            }
        }
        _ => {
            let _ = app;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn version_flag_is_only_the_first_argument() {
        let args = |list: &[&str]| -> Vec<std::ffi::OsString> {
            list.iter().map(std::ffi::OsString::from).collect()
        };
        assert!(version_requested(&args(&["ConsorsOffice", "--version"])));
        assert!(!version_requested(&args(&["ConsorsOffice"])));
        assert!(!version_requested(&args(&[
            "ConsorsOffice",
            "report.docx",
            "--version"
        ])));
    }

    #[test]
    fn ipc_error_serializes_like_http_error_body() {
        let json = serde_json::to_string(&IpcError::new("bad")).unwrap();
        assert_eq!(json, r#"{"status":"error","message":"bad"}"#);
    }

    #[test]
    fn the_external_change_dialog_names_the_file_and_never_a_path() {
        let text = external_change_message("보고서.docx", DiskState::Changed);
        assert_eq!(
            text,
            "원본 파일이 ConsorsOffice 밖에서 변경되었습니다.\n파일: 보고서.docx\n\n그대로 저장하면 외부에서 변경된 내용이 사라질 수 있습니다."
        );
        assert_eq!(EXTERNAL_CHANGE_TITLE, "외부 변경 감지");
        assert_eq!(
            conflict_choice(MessageDialogResult::Yes),
            ConflictAction::SaveConflictCopy
        );
        assert_eq!(
            conflict_choice(MessageDialogResult::Custom(
                CONFLICT_SAVE_COPY_LABEL.to_string()
            )),
            ConflictAction::SaveConflictCopy
        );
        assert_eq!(
            conflict_choice(MessageDialogResult::No),
            ConflictAction::Overwrite
        );
        assert_eq!(
            conflict_choice(MessageDialogResult::Custom(
                CONFLICT_OVERWRITE_LABEL.to_string()
            )),
            ConflictAction::Overwrite
        );
        assert_eq!(
            conflict_choice(MessageDialogResult::Cancel),
            ConflictAction::Cancel
        );
    }

    #[test]
    fn a_missing_original_asks_with_the_reference_apps_reason() {
        let text = external_change_message("보고서.docx", DiskState::Missing);
        assert_eq!(
            text,
            "원본 파일이 ConsorsOffice 밖에서 변경되었습니다.\n파일: 보고서.docx\n원본 파일이 삭제되었거나 이동되었습니다\n\n그대로 저장하면 외부에서 변경된 내용이 사라질 수 있습니다."
        );
        assert!(
            !text.contains('/') && !text.contains('\\'),
            "a name, never a path"
        );
    }

    #[test]
    fn the_other_extension_dialog_is_one_status_sentence_without_a_path() {
        let text = other_extension_message("보고서.pdf", "docx");
        assert_eq!(text, "보고서.pdf의 확장자가 .docx 형식과 다릅니다.");
        assert_eq!(
            text.lines().count(),
            1,
            "one status sentence, no explanation"
        );
        assert!(!text.contains('/') && !text.contains('\\'));
        assert_eq!(OTHER_EXTENSION_TITLE, "확장자 확인");
    }

    #[test]
    fn navigation_is_limited_to_embedded_origin() {
        let ok = |s: &str, windows| has_app_origin(&tauri::Url::parse(s).unwrap(), windows);
        assert!(ok("http://tauri.localhost/index.html", true));
        assert!(ok("tauri://localhost/index.html", false));
        // Each platform has its own origin: the other's is not served there.
        assert!(!ok("tauri://localhost/index.html", true));
        assert!(!ok("http://tauri.localhost/index.html", false));
        // A port, another scheme or host, or a look-alike host is another origin.
        for windows in [true, false] {
            for other in [
                "http://tauri.localhost:8787/index.html",
                "https://tauri.localhost/index.html",
                "tauri://localhost:8787/index.html",
                "tauri://tauri.localhost/index.html",
                "http://localhost/index.html",
                "http://tauri.localhost.evil.test/index.html",
                "http://tauri.localhost@127.0.0.1:8787/",
                "https://example.com/",
                "http://127.0.0.1:8787/",
                "file:///C:/Windows/win.ini",
            ] {
                assert!(!ok(other, windows), "{other}");
            }
        }
        let url = tauri::Url::parse("https://example.com/").unwrap();
        assert!(!is_app_origin(&url));
    }

    #[test]
    fn capability_grants_exactly_the_app_commands_to_document_windows() {
        let value: serde_json::Value =
            serde_json::from_str(include_str!("../capabilities/main-window.json")).unwrap();
        let mut granted: Vec<String> = value["permissions"]
            .as_array()
            .unwrap()
            .iter()
            .map(|p| p.as_str().unwrap().to_string())
            .collect();
        let mut expected: Vec<String> = app_commands::APP_COMMANDS
            .iter()
            .map(|c| format!("allow-{}", c.replace('_', "-")))
            .collect();
        granted.sort();
        expected.sort();
        assert_eq!(
            granted, expected,
            "capability file and command list must match exactly"
        );
        assert!(
            granted.iter().all(|p| !p.contains(':')),
            "no core or plugin permission is granted"
        );
        assert_eq!(value["windows"], serde_json::json!(["main", "doc-*"]));
        assert_eq!(value["local"], serde_json::json!(true));
    }

    #[test]
    fn only_the_main_window_capability_is_attached() {
        let conf: serde_json::Value =
            serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
        assert_eq!(
            conf["app"]["security"]["capabilities"],
            serde_json::json!(["main-window"])
        );
        assert!(
            conf["app"]["windows"].as_array().unwrap().is_empty(),
            "windows are created in Rust"
        );
    }

    #[test]
    fn macos_bundle_is_configured_unsigned_with_an_icns_icon() {
        let conf: serde_json::Value =
            serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
        let bundle = &conf["bundle"];
        let targets: Vec<&str> = bundle["targets"]
            .as_array()
            .unwrap()
            .iter()
            .filter_map(|t| t.as_str())
            .collect();
        assert!(targets.contains(&"app") && targets.contains(&"dmg"));
        assert_eq!(bundle["macOS"]["minimumSystemVersion"], "11.0");
        assert!(
            bundle["macOS"].get("signingIdentity").is_none(),
            "signing is supplied through APPLE_SIGNING_IDENTITY at release time, never committed"
        );
        let icons: Vec<&str> = bundle["icon"]
            .as_array()
            .unwrap()
            .iter()
            .filter_map(|i| i.as_str())
            .collect();
        assert!(icons.contains(&"icons/icon.icns"));
        let icns = include_bytes!("../icons/icon.icns");
        assert_eq!(&icns[..4], b"icns");
    }

    #[test]
    fn dispatch_reaches_the_shared_router() {
        let boot = ConsorsOfficeIpcRouter::dispatch("get_workspace_bootstrap", "").unwrap();
        assert!(boot.contains("shortcutModifier"));
        assert!(
            !boot.contains("#5C6BC0") && !boot.contains("ribbonCategories"),
            "the boot JSON carries neither a palette nor ribbon categories"
        );
        assert!(ConsorsOfficeIpcRouter::dispatch("not_a_command", "").is_err());
    }

    #[test]
    fn desktop_smart_assistant_multiplexes_locked_mcp_and_audit_actions() {
        let dir = tempfile::tempdir().unwrap();
        let app_data = dir.path();

        // Non-desktop actions (including workspace index/search & recipes) fall through to None
        // so `consorsoffice_app::run_smart_assistant` handles them cleanly with no whitelist drop.
        for passthrough in [
            r#"{"action":"copilot_mcp_info"}"#,
            r#"{"action":"copilot_workspace_index","files":[]}"#,
            r#"{"action":"copilot_workspace_search","query":"예산"}"#,
            r#"{"action":"copilot_recipes_list"}"#,
        ] {
            assert!(
                try_dispatch_desktop_smart_action(Some(app_data), None, passthrough).is_none(),
                "action must forward cleanly to consorsoffice_app: {passthrough}"
            );
        }

        // 1. copilot_mcp_pool_status -> { activeServers, cachedToolsCount, idleTtlSecs }
        let pool_raw = try_dispatch_desktop_smart_action(
            Some(app_data),
            None,
            r#"{"action":"copilot_mcp_pool_status"}"#,
        )
        .unwrap()
        .unwrap();
        let pool_json: serde_json::Value = serde_json::from_str(&pool_raw).unwrap();
        assert!(pool_json.get("activeServers").is_some());
        assert!(pool_json.get("cachedToolsCount").is_some());
        assert_eq!(pool_json["idleTtlSecs"], 180);

        // 2. copilot_mcp_approval_set -> supports default persist, once, session, and schemaHash
        let approve_raw = try_dispatch_desktop_smart_action(
            Some(app_data),
            None,
            r#"{"action":"copilot_mcp_approval_set","serverId":"0123456789ab","toolName":"lookup","tier":"allow"}"#,
        )
        .unwrap()
        .unwrap();
        let approve_json: serde_json::Value = serde_json::from_str(&approve_raw).unwrap();
        assert_eq!(approve_json["ok"], true);
        assert_eq!(approve_json["serverId"], "0123456789ab");
        assert_eq!(approve_json["toolName"], "lookup");
        assert_eq!(approve_json["tier"], "allow");
        assert_eq!(approve_json["scope"], "persist");

        let hash_hex = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
        let approve_once_raw = try_dispatch_desktop_smart_action(
            Some(app_data),
            None,
            &format!(
                r#"{{"action":"copilot_mcp_approval_set","serverId":"0123456789ab","toolName":"lookup_once","tier":"allow","scope":"once","schemaHash":"{hash_hex}"}}"#
            ),
        )
        .unwrap()
        .unwrap();
        let approve_once_json: serde_json::Value = serde_json::from_str(&approve_once_raw).unwrap();
        assert_eq!(approve_once_json["ok"], true);
        assert_eq!(approve_once_json["scope"], "once");
        assert_eq!(approve_once_json["schemaHash"], hash_hex);

        // 3. copilot_mcp_list_tools -> returns ok snapshot
        let list_raw = try_dispatch_desktop_smart_action(
            Some(app_data),
            None,
            r#"{"action":"copilot_mcp_list_tools","refresh":false}"#,
        )
        .unwrap()
        .unwrap();
        let list_json: serde_json::Value = serde_json::from_str(&list_raw).unwrap();
        assert_eq!(list_json["status"], "ok");
        assert!(list_json["tools"].is_array());

        // 4. copilot_audit_verify, copilot_audit_export, and copilot_audit_summary over real hash-chained log
        let audit_cfg = audit_log::AuditLogConfig {
            enabled: true,
            max_file_bytes: 1024 * 1024,
            max_files: 3,
        };
        let logger = audit_log::AuditLogger::open_under_app_data(app_data, audit_cfg).unwrap();
        logger
            .append_mcp_event_at(
                &audit_log::McpAuditEvent {
                    event: "mcp_tools_list",
                    server_hash: "0123456789ab",
                    tool_name: None,
                    approval_tier: None,
                    network_mode: consorsoffice_app::NetworkMode::LoopbackOnly,
                    pii_mode: consorsoffice_app::PiiMode::Mandatory,
                    outcome: "ok",
                    error_kind: None,
                    latency_ms: 4,
                    rug_pull_detected: false,
                    shadowing_detected: false,
                    schema_hash_prefix: None,
                },
                1_700_000_000_001,
            )
            .unwrap();
        logger
            .append_mcp_event_at(
                &audit_log::McpAuditEvent {
                    event: "mcp_tool_call",
                    server_hash: "0123456789ab",
                    tool_name: Some("lookup"),
                    approval_tier: Some("ask"),
                    network_mode: consorsoffice_app::NetworkMode::LoopbackOnly,
                    pii_mode: consorsoffice_app::PiiMode::Mandatory,
                    outcome: "blocked",
                    error_kind: Some("rug_pull_detected"),
                    latency_ms: 9,
                    rug_pull_detected: true,
                    shadowing_detected: false,
                    schema_hash_prefix: Some(hash_hex),
                },
                1_700_000_000_002,
            )
            .unwrap();

        let verify_raw = try_dispatch_desktop_smart_action(
            Some(app_data),
            None,
            r#"{"action":"copilot_audit_verify"}"#,
        )
        .unwrap()
        .unwrap();
        let verify_json: serde_json::Value = serde_json::from_str(&verify_raw).unwrap();
        assert_eq!(verify_json["ok"], true);
        assert_eq!(verify_json["verifiedEntries"], 2);
        assert_eq!(verify_json["rotatedFiles"], 0);
        assert!(verify_json.get("brokenAtLine").is_none());

        let export_raw = try_dispatch_desktop_smart_action(
            Some(app_data),
            None,
            r#"{"action":"copilot_audit_export","maxBytes":65536}"#,
        )
        .unwrap()
        .unwrap();
        let export_json: serde_json::Value = serde_json::from_str(&export_raw).unwrap();
        assert_eq!(export_json["ok"], true);
        assert_eq!(export_json["format"], "jsonl");
        assert_eq!(export_json["entryCount"], 2);
        assert_eq!(export_json["truncated"], false);
        assert!(export_json["content"]
            .as_str()
            .unwrap()
            .contains("mcp_tools_list"));

        let summary_raw = try_dispatch_desktop_smart_action(
            Some(app_data),
            None,
            r#"{"action":"copilot_audit_summary"}"#,
        )
        .unwrap()
        .unwrap();
        let summary_json: serde_json::Value = serde_json::from_str(&summary_raw).unwrap();
        assert_eq!(summary_json["ok"], true);
        assert_eq!(summary_json["totalEntries"], 2);
        assert_eq!(summary_json["totalCachedTokens"], 0);
        assert_eq!(summary_json["totalCacheWriteTokens"], 0);
        assert_eq!(summary_json["cacheHitRatePct"], 0.0);
        assert_eq!(summary_json["medianTtftMs"], 0);
        assert_eq!(summary_json["totalCostNanoUsd"], 0);
        assert_eq!(summary_json["mcpRugPullBlocks"], 1);
        assert_eq!(summary_json["taintBlocks"], 0);
        assert_eq!(summary_json["rotatedFiles"], 0);

        // 5. End-to-end Rust CopilotAuditEvent -> telemetry_extras_from_event -> append_event_with_telemetry_at -> copilot_audit_summary
        let audit_sink = |ev: &consorsoffice_app::copilot::types::CopilotAuditEvent<'_>| {
            let extras = audit_log::telemetry_extras_from_event(ev);
            logger
                .append_event_with_telemetry_at(ev, &extras, 1_700_000_000_010)
                .map(|_| ())
                .map_err(consorsoffice_formats::ConsorsOfficeError::SecurityViolation)
        };
        let llm_ok = |_req: &consorsoffice_app::CopilotLlmRequest| {
            Ok(r#"{"choices":[{"message":{"content":"완료"}}],"usage":{"prompt_tokens":1000,"completion_tokens":150,"prompt_tokens_details":{"cached_tokens":750,"cache_write_tokens":120},"cost":0.0042}}"#.to_string())
        };
        let ok_payload = r#"{"action":"copilot_run","mode":"ask","module":"DOC","prompt":"요약","provider":{"kind":"openrouter","baseUrl":"https://93.184.216.34/api/v1","model":"anthropic/claude-sonnet-4","apiKey":"sk-or-test"},"context":{"doc":{"paragraphs":["본문"]}}}"#;
        let _ = ConsorsOfficeIpcRouter::dispatch_for_owner_with_shell_writers(
            "run_smart_assistant",
            ok_payload,
            "",
            ShellWriters {
                llm: Some(&llm_ok),
                copilot_audit: Some(&audit_sink),
                ..ShellWriters::default()
            },
        )
        .unwrap();
        let taint_payload = r#"{"action":"copilot_run","mode":"ask","module":"DOC","prompt":"요약","sessionTaint":{"integrity":"untrusted","confidentiality":"C"},"provider":{"kind":"openai","baseUrl":"https://93.184.216.34/v1","model":"gpt-4o","apiKey":"sk-test"},"context":{"doc":{"paragraphs":["기밀"]}}}"#;
        assert!(
            ConsorsOfficeIpcRouter::dispatch_for_owner_with_shell_writers(
                "run_smart_assistant",
                taint_payload,
                "",
                ShellWriters {
                    llm: Some(&llm_ok),
                    copilot_audit: Some(&audit_sink),
                    ..ShellWriters::default()
                },
            )
            .is_err()
        );
        let summary2_raw = try_dispatch_desktop_smart_action(
            Some(app_data),
            None,
            r#"{"action":"copilot_audit_summary"}"#,
        )
        .unwrap()
        .unwrap();
        let summary2: serde_json::Value = serde_json::from_str(&summary2_raw).unwrap();
        assert_eq!(summary2["ok"], true);
        assert_eq!(summary2["totalEntries"], 4);
        assert_eq!(summary2["totalCachedTokens"], 750);
        assert_eq!(summary2["totalCacheWriteTokens"], 120);
        assert!(summary2["cacheHitRatePct"].as_f64().unwrap() > 70.0);
        assert_eq!(summary2["totalCostNanoUsd"], 4_200_000);
        assert_eq!(summary2["mcpRugPullBlocks"], 1);
        assert_eq!(summary2["taintBlocks"], 1);
        let verify2_raw = try_dispatch_desktop_smart_action(
            Some(app_data),
            None,
            r#"{"action":"copilot_audit_verify"}"#,
        )
        .unwrap()
        .unwrap();
        let verify2: serde_json::Value = serde_json::from_str(&verify2_raw).unwrap();
        assert_eq!(verify2["ok"], true);
        assert_eq!(verify2["verifiedEntries"], 4);

        // Unknown fields fail closed.
        assert!(try_dispatch_desktop_smart_action(
            Some(app_data),
            None,
            r#"{"action":"copilot_audit_verify","unexpected":true}"#
        )
        .unwrap()
        .is_err());
        assert!(try_dispatch_desktop_smart_action(
            Some(app_data),
            None,
            r#"{"action":"copilot_audit_summary","unexpected":true}"#
        )
        .unwrap()
        .is_err());
    }
}

#[cfg(test)]
mod path_leak_tests;

#[cfg(test)]
mod hostile_svg;
#[cfg(all(test, unix))]
mod named_pipe_support;
#[cfg(test)]
mod pdf_edit_annots_tests;
#[cfg(test)]
mod pdf_edit_carry_tests;
#[cfg(test)]
mod pdf_edit_catalog_tests;
#[cfg(test)]
mod pdf_edit_fixtures;
#[cfg(test)]
mod pdf_edit_hostile_tests;
#[cfg(test)]
mod pdf_edit_oc_tests;
#[cfg(test)]
mod pdf_edit_preserve_tests;
#[cfg(test)]
mod pdf_edit_tests;
#[cfg(test)]
mod pdf_font_family_hoist_tests;
#[cfg(test)]
mod perf_bench;
