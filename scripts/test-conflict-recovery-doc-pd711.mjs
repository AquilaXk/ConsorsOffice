import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createWorkspaceHarness, flushAsyncTurns, requireShellToken } from "./webui-dom-harness.mjs";

// PD-711: contract freeze for the conflict recovery document path already implemented in PD-541.
// An externally changed (or missing) tracked file must keep the external file untouched and archive
// unsynced local input into a separate collision-safe document without leaking its path.

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => fs.readFileSync(path.join(REPO, rel), "utf8");

test("tracked in-place save keeps the conflict recovery path wired end to end", () => {
  const main = read("crates/consorsoffice-desktop/src/main.rs");
  const saveFile = read("crates/consorsoffice-desktop/src/save_file.rs");
  const conflict = read("crates/consorsoffice-desktop/src/conflict_recovery.rs");
  const bridge = read("crates/consorsoffice-app/ui/desktop-bridge.js");
  const tools = read("crates/consorsoffice-app/ui/workspace-tools.js");
  const hwp = read("crates/consorsoffice-app/ui/hwp-session.js");
  const app = read("crates/consorsoffice-app/ui/app.js");

  // Rust: tracked in-place save compares the opened fingerprint and offers conflict copy on disk change.
  const trackedStart = main.indexOf("async fn save_tracked(");
  const trackedEnd = main.indexOf("pub(crate) fn is_app_origin(", trackedStart);
  assert.ok(trackedStart >= 0 && trackedEnd > trackedStart, "save_tracked must exist");
  const tracked = main.slice(trackedStart, trackedEnd);
  assert.match(tracked, /save_in_place_with_conflict_recovery\(/);
  assert.match(tracked, /&tracked\.fingerprint/);
  assert.match(tracked, /fallback_data_dir\.as_deref\(\)/);
  assert.match(tracked, /CONFLICT_SAVE_COPY_LABEL/);
  assert.match(tracked, /CONFLICT_OVERWRITE_LABEL/);
  assert.match(tracked, /CONFLICT_CANCEL_LABEL/);
  assert.match(tracked, /InPlaceConflictResult::ConflictSaved/);
  assert.match(tracked, /SaveOutcome::conflict_saved\(&recovery_path, written\.bytes\)/);
  assert.match(tracked, /InPlaceConflictResult::Saved\(written\) => \{\s*window_commands::note_written/);
  const conflictArm = tracked.slice(
    tracked.indexOf("InPlaceConflictResult::ConflictSaved"),
    tracked.indexOf("InPlaceConflictResult::Saved(written)")
  );
  assert.doesNotMatch(
    conflictArm,
    /note_written\(/,
    "conflict copy must not adopt the untouched original file as freshly written"
  );
  assert.match(main, /const CONFLICT_SAVE_COPY_LABEL: &str = "복구 문서로 보관";/);
  assert.match(main, /const CONFLICT_OVERWRITE_LABEL: &str = "원본 덮어쓰기";/);
  assert.match(main, /const CONFLICT_CANCEL_LABEL: &str = "저장 취소";/);
  assert.match(main, /MessageDialogButtons::YesNoCancelCustom\(/);
  assert.match(main, /save_file::SaveRoute::InPlaceTracked => \{\s*if let Some\(tracked\) = tracked \{\s*return save_tracked\(/);

  // Rust: Changed/Missing states, overwrite retry ceiling, and file-name-only outcome.
  assert.match(saveFile, /pub fn save_in_place_with_conflict_recovery\(/);
  assert.match(saveFile, /let mut asked_about = disk_view\(path, expected\);/);
  assert.match(saveFile, /while asked_about\.state != DiskState::Unchanged/);
  assert.match(saveFile, /if questions == MAX_CONFIRMATIONS \{\s*let \(recovery_path, written\) =\s*crate::conflict_recovery::write_conflict_copy\(path, bytes, fallback_data_dir\)\?;/);
  assert.match(saveFile, /ConflictAction::SaveConflictCopy => \{\s*let \(recovery_path, written\) =\s*crate::conflict_recovery::write_conflict_copy\(path, bytes, fallback_data_dir\)\?;/);
  assert.match(main, /audit_log::record_security_event\("doc\.save", "document", "ok", "conflict_saved"\);\s*Ok\(SaveOutcome::conflict_saved\(&recovery_path, written\.bytes\)\)/);
  assert.match(saveFile, /pub fn conflict_saved\(recovery_path: &Path, bytes: usize\) -> Self \{\s*Self \{\s*status: "conflict_saved",\s*name: recovery_path\s*\.file_name\(\)/);

  // Rust: exclusive creation, suffix/collision bounds, fallback directory, and symlink/credential guards.
  assert.match(conflict, /pub const CONFLICT_SUFFIX_LABEL: &str = "충돌 복구";/);
  assert.match(conflict, /const MAX_CONFLICT_NAME_ATTEMPTS: u32 = 64;/);
  assert.match(conflict, /pub const MAX_FALLBACK_CONFLICT_FILES: usize = 64;/);
  assert.match(conflict, /match claim_new_file\(&candidate\)/);
  assert.match(conflict, /ensure_safe_symlink_target\(&candidate\)\?/);
  assert.match(conflict, /if meta\.file_type\(\)\.is_symlink\(\) \|\| !meta\.is_dir\(\)/);
  assert.match(conflict, /if in_sensitive_credential_dir\(&canon\)/);
  assert.match(conflict, /let dir = base_data_dir\.join\(FALLBACK_DIR_NAME\);/);
  assert.match(conflict, /const FALLBACK_DIR_NAME: &str = "conflict-recovery";/);
  assert.match(conflict, /if bytes\.is_empty\(\) \|\| bytes\.len\(\) > MAX_SAVE_BYTES/);

  // WebUI: the bridge accepts conflict_saved; every in-place save route reports it without a path.
  assert.match(bridge, /res\.status === "saved" \|\| res\.status === "conflict_saved" \|\| res\.status === "cancelled"/);
  assert.match(tools, /if \(res\.status === "conflict_saved"\) \{\s*return \{ ok: true, cancelled: false, conflictSaved: true,/);
  assert.match(tools, /if \(saved\.conflictSaved\) \{\s*setStatusFeedback\("외부 변경 충돌 감지 · 미동기화 입력을 별도 복구 문서\("/);
  assert.match(tools, /if \(saved\.conflictSaved\) \{\s*setStatusFeedback\([\s\S]{0,220}?return true;\s*\}\s*setStatusFeedback\("문서 저장 완료/);
  assert.match(tools, /if \(delivery\.conflictSaved\) \{\s*setStatusFeedback\([\s\S]{0,260}?return true;\s*\}\s*setStatusFeedback\(\s*"문서 저장 완료/);
  assert.match(tools, /if \(result\.ok && !result\.conflictSaved\) noteSavedName\(result\.name\);/);

  const hwpConflict = hwp.indexOf("if (delivery.conflictSaved) {");
  const hwpAfter = hwp.indexOf("return await afterDelivery(delivery, exported", hwpConflict);
  assert.ok(hwpConflict >= 0 && hwpAfter > hwpConflict, "HWP conflict branch must return before normal delivery");
  const hwpBranch = hwp.slice(hwpConflict, hwpAfter);
  assert.match(hwpBranch, /setDirty\(false\)/);
  assert.match(hwpBranch, /await store\.remove\(tabId\)/);
  assert.match(hwpBranch, /conflictSaved: true/);
  assert.match(hwpBranch, /외부 변경 충돌 감지/);
  assert.doesNotMatch(hwpBranch, /notifySaved/);
  assert.match(app, /if \(saved !== false\) \{\s*await workspaceSession\.markSaved\(\);\s*fileOpen\.markModuleSaved\(\);/);

  const policy = read("docs/policy-decisions.md");
  assert.match(policy, /## PD-541: DOCX 무손실 문단 XML 보존, 외부 변경 충돌 복구 문서/);
  assert.match(policy, /## PD-711: /);
  assert.match(policy, /복구 문서로 보관/);
});

test("BASE save reports conflict recovery document name without path and marks saved", async () => {
  const shellCalls = [];
  const { document, host, sandbox } = await createWorkspaceHarness({
    protocol: "http:",
    search: "?module=BASE&win=w-base-conflict",
    tauriInternals: {
      invoke: async (cmd, args, options) => {
        requireShellToken(options);
        shellCalls.push({ cmd, args });
        if (cmd === "ipc_dispatch") {
          if (args?.command === "get_workspace_bootstrap") {
            return JSON.stringify({ shortcutModifier: "Ctrl", platformLabel: "Test" });
          }
          if (args?.command === "convert_document_format") {
            return JSON.stringify({
              convertedBase64: "UEsDBAoAAAAAA==",
              outputBytes: 88,
              specification: "BASE",
            });
          }
          return JSON.stringify({});
        }
        if (cmd === "save_document_file") {
          return {
            status: "conflict_saved",
            name: "제목 없음 (충돌 복구 20261224-120000).eobase",
            bytes: 88,
          };
        }
        if (cmd === "get_copilot_shared_state") return {};
        if (cmd === "set_copilot_shared_state") return args?.state || {};
        if (cmd === "report_menu_state" || cmd === "report_window_state") return null;
        if (cmd === "list_recent_documents" || cmd === "list_recovery_snapshots") return [];
        if (cmd === "take_pending_open") return null;
        if (cmd === "get_update_notice") return { enabled: false, available: false };
        return null;
      },
    },
  });
  await flushAsyncTurns(6);
  const studio = host.__CONSORSOFFICE_BASE_BOARD_HOST__.getBaseStudio();
  studio.addField({ name: "이름", type: "text" });
  studio.addTable({ name: "고객" });

  sandbox.dispatchWindowKeydown({ key: "s", ctrlKey: true });
  await flushAsyncTurns(25);

  const saveCalls = shellCalls.filter((c) => c.cmd === "save_document_file");
  assert.equal(saveCalls.length, 1, "Ctrl+S in BASE must reach one save_document_file call");
  assert.equal(saveCalls[0].args?.fileName, "제목 없음.eobase");
  const feedback = document.getElementById("status-command-feedback")?.textContent || "";
  assert.match(feedback, /외부 변경 충돌 감지 · 미동기화 입력을 별도 복구 문서/);
  assert.match(feedback, /제목 없음 \(충돌 복구 20261224-120000\)\.eobase/);
  assert.ok(!feedback.includes("/") && !feedback.includes("\\"), "status feedback must not reveal a path");
  assert.equal(document.getElementById("app")?.dataset?.saveState !== "unsaved", true);
});
