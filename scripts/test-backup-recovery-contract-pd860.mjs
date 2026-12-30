import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createWorkspaceHarness, flushAsyncTurns } from "./webui-dom-harness.mjs";
import { createMemoryStorage } from "./test-support/modules.mjs";

// PD-860: contract freeze for autosave, backup/recovery snapshots, conflict recovery documents,
// temporary-file cleanup, and the settings/document cross references that describe them.

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => {
  const full = path.join(REPO, rel);
  assert.ok(fs.existsSync(full), `${rel} must exist`);
  const text = fs.readFileSync(full, "utf8");
  assert.ok(text.trim().length > 0, `${rel} must not be empty`);
  return text;
};

test("autosave periods, limits, and conditions stay aligned with options and docs", () => {
  const ws = read("crates/consorsoffice-app/ui/workspace-session.js");
  assert.match(ws, /const AUTOSAVE_STORAGE_KEY = "consorsoffice\.workspace\.autosave\.v1";/);
  assert.match(ws, /const AUTOSAVE_SCHEMA_VERSION = 1;/);
  assert.match(ws, /const AUTOSAVE_DEBOUNCE_MS = 1200;/);
  assert.match(ws, /const AUTOSAVE_MAX_SHEET_CELLS = 20000;/);
  assert.match(ws, /const MIN_AUTORECOVER_MIN = 1;/);
  assert.match(ws, /const MAX_AUTORECOVER_MIN = 120;/);
  assert.match(ws, /const DEFAULT_AUTORECOVER_MIN = 10;/);
  assert.match(ws, /mod === "SHEET"[\s\S]{0,120}sheetAutoRecoverMinutes/);
  assert.match(ws, /mod === "SLIDE"[\s\S]{0,120}slideAutoRecoverMinutes/);
  assert.match(ws, /__CONSORSOFFICE_DOC_OPTIONS__\?\.autoRecoverMinutes\?\.\(\)/);
  assert.match(ws, /function scheduleAutoRecover\([^)]*\)/);
  assert.match(ws, /eo-doc-options-change/);
  assert.match(ws, /pagehide/);
  assert.match(ws, /beforeunload/);
  assert.match(ws, /큰 시트\(셀 2만 개 초과\)는 자동 저장하지 않습니다/);
  assert.match(ws, /function markSaved\(\)/);
  assert.match(ws, /function discardStoredState\(\)/);

  const docOptions = read("crates/consorsoffice-app/ui/doc-options.js");
  assert.match(docOptions, /autoRecoverMinutes: 10,/);
  assert.match(docOptions, /clampInt\(raw\.autoRecoverMinutes, 1, 120, 10\)/);
  assert.match(docOptions, /clampInt\(kit\.val\("doc-opt-autorecover-min"\), 1, 120, 10\)/);

  const officeOptions = read("crates/consorsoffice-app/ui/office-options.js");
  assert.match(officeOptions, /const SHEET_DEFAULTS = Object\.freeze\(\{[\s\S]*?autoRecoverMinutes: 10,/);
  assert.match(officeOptions, /const SLIDE_DEFAULTS = Object\.freeze\(\{[\s\S]*?autoRecoverMinutes: 10,/);
  assert.match(officeOptions, /autoRecoverMinutes: inRangeInt\(src\.autoRecoverMinutes, 1, 120, SHEET_DEFAULTS\.autoRecoverMinutes\)/);
  assert.match(officeOptions, /autoRecoverMinutes: inRangeInt\(src\.autoRecoverMinutes, 1, 120, SLIDE_DEFAULTS\.autoRecoverMinutes\)/);
  assert.match(officeOptions, /sheetAutoRecoverMinutes: \(\) => getSheetOptions\(\)\.autoRecoverMinutes/);
  assert.match(officeOptions, /slideAutoRecoverMinutes: \(\) => getSlideOptions\(\)\.autoRecoverMinutes/);

  const html = read("crates/consorsoffice-app/ui/index.html");
  for (const id of ["sheet-opt-autorecover-min", "slide-opt-autorecover-min"]) {
    const pattern = new RegExp(`for="${id}">자동 복구 저장 간격</label><input id="${id}"[^>]*min="1" max="120" step="1"[^>]*/><span class="dialog-unit">분</span>`);
    assert.match(html, pattern, `${id} label, bounds, and unit must match the option code`);
  }
  assert.match(
    html,
    /<input id="doc-opt-save-autorecover-enabled"[^>]*\/><span>자동 복구 정보 저장 간격\(A\):<\/span><\/label><input id="doc-opt-autorecover-min"[^>]*min="1" max="120" step="1"[^>]*\/><span class="dialog-unit">분\(M\)<\/span>/,
    "doc-opt-autorecover-min label, bounds, and unit must match the option code",
  );

  const hwp = read("crates/consorsoffice-app/ui/hwp-session.js");
  assert.match(hwp, /const AUTOSAVE_IDLE_MS = 5000;/);
  assert.match(hwp, /const AUTOSAVE_MAX_WAIT_MS = 30000;/);
  assert.match(hwp, /const AUTOSAVE_STALE_MS = 7 \* 24 \* 3600 \* 1000;/);
  assert.match(hwp, /const DB_NAME = "consorsoffice\.hwp\.autosave\.v1";/);
  assert.match(hwp, /const RECORD_STORE = "records";\n\s*const META_STORE = "meta";/);
  assert.match(hwp, /meta\.put\(\{ tabId: record\.tabId, savedAt: record\.savedAt, size: record\.size, fileName: record\.fileName \}\);/);
  assert.match(hwp, /rec\.format === "hwp" \|\| rec\.format === "hwpx"/);
  assert.match(hwp, /length > 0 && length <= MAX_HWP_BYTES/);
  assert.match(hwp, /bytes\.length > MAX_HWP_BYTES/);
  assert.match(hwp, /MSG_PASSWORD_NO_AUTOSAVE/);
  assert.match(hwp, /purgeStale: async \(nowMs, exceptTabId\)/);
  assert.match(hwp, /r\.tabId !== exceptTabId && nowMs - Number\(r\.savedAt \|\| 0\) > AUTOSAVE_STALE_MS/);
  assert.match(hwp, /await detect\("autosave\." \+ rec\.format, data\)/);
  assert.match(hwp, /자동 저장본은 남겨 두었습니다/);
  assert.match(hwp, /discardAutosave: \(\) =>/);

  const architecture = read("docs/architecture.md");
  assert.match(architecture, /IndexedDB\(`consorsoffice\.hwp\.autosave\.v1`, 창당 1건\)/);
  const design = read("docs/rhwp-integration-design.md");
  assert.match(design, /\{tabId, fileName, format, savedAt, size, bytes\}/);
  assert.doesNotMatch(design, /savedAt, revision, bytes/);
});

test("workspace recovery file store and browser fallback keep bounds, schema, and index recovery", async () => {
  const recovery = read("crates/consorsoffice-desktop/src/recovery.rs");
  assert.match(recovery, /pub const MAX_RECOVERY_FILES: usize = 32;/);
  assert.match(recovery, /pub const MAX_RECOVERY_FILE_BYTES: usize = 10 \* 1_048_576;/);
  assert.match(recovery, /pub const MAX_RECOVERY_TOTAL_BYTES: usize = 100 \* 1_048_576;/);
  assert.match(recovery, /pub const MAX_RECOVERY_ID_LEN: usize = 64;/);
  assert.match(recovery, /pub const MAX_RECOVERY_TITLE_CHARS: usize = 128;/);
  assert.match(recovery, /pub const RECOVERY_MAX_AGE_MS: u64 = 7 \* 24 \* 60 \* 60 \* 1000;/);
  assert.match(recovery, /const STORE_DIR_NAME: &str = "recovery";/);
  assert.match(recovery, /const INDEX_FILE_NAME: &str = "index\.json";/);
  assert.match(recovery, /const MAX_INDEX_BYTES: u64 = 256 \* 1024;/);
  assert.match(recovery, /const DEFAULT_TITLE: &str = "제목 없음";/);
  assert.match(recovery, /fn snapshot_path\(dir: &Path, id: &str\) -> PathBuf \{\s*dir\.join\(format!\("\{id\}\.json"\)\)/);
  assert.match(recovery, /fn validate_recovery_id/);
  assert.match(recovery, /fn validate_recovery_module/);
  assert.match(recovery, /Some\(WindowKind::Start\) \| None => Err/);
  assert.match(recovery, /fn validate_recovery_title/);
  assert.match(recovery, /fn ensure_store_dir/);
  assert.match(recovery, /refuse_symlink/);
  assert.match(recovery, /fn clean_index_entries\(parsed: Vec<RecoveryMeta>\) -> \(Vec<RecoveryMeta>, bool\)/);
  assert.match(recovery, /fn read_snapshot_meta\(path: &Path, id: &str, now_ms: u64\) -> Option<RecoveryMeta>/);
  assert.match(recovery, /fn recover_unindexed_snapshots\(dir: &Path, entries: &mut Vec<RecoveryMeta>, now_ms: u64\) -> bool/);
  assert.match(recovery, /fn load_index_tolerant\(dir: &Path\) -> Result<\(Vec<RecoveryMeta>, bool\), String>/);
  assert.match(recovery, /if recover_unindexed_snapshots\(&dir, &mut live, now_ms\) \{\s*dirty_index = true;\s*\}/);
  assert.match(recovery, /if sort_and_trim_entries\(dir, entries\) \{\s*changed = true;\s*\}/);
  assert.match(recovery, /if let Err\(err\) = save_index\(&dir, &entries\) \{\s*if let Some\(old\) = prev_bytes \{\s*let _ = write_document_bytes\(&target, &old\);\s*\} else \{\s*remove_non_symlink_file\(&target\);/);
  assert.match(recovery, /fn corrupt_or_missing_index_recovers_valid_snapshots_instead_of_deleting_them\(\)/);
  assert.match(recovery, /fn unindexed_valid_snapshot_is_recovered_and_unindexed_corrupt_file_is_removed\(\)/);
  assert.match(recovery, /fn list_skips_and_prunes_stale_and_corrupt_entries_safely\(\)/);

  const browserRecovery = read("crates/consorsoffice-app/ui/workspace-recovery.js");
  assert.match(browserRecovery, /const AUTOSAVE_STORAGE_KEY = "consorsoffice\.workspace\.autosave\.v1";/);
  assert.match(browserRecovery, /const RECOVERY_INDEX_KEY = "consorsoffice\.workspace\.recovery\.index\.v1";/);
  assert.match(browserRecovery, /const MAX_BROWSER_RECOVERIES = 16;/);
  assert.match(browserRecovery, /const RECOVERY_MAX_AGE_MS = 7 \* 24 \* 60 \* 60 \* 1000;/);
  assert.match(browserRecovery, /const MAX_TITLE_CHARS = 128;/);
  assert.match(browserRecovery, /const SAFE_ID_RE = \/\^\[A-Za-z0-9_-\]\{1,64\}\$\//);
  assert.match(browserRecovery, /const ALLOWED_MODULES = new Set\(\["DOC", "PAGES", "HWP", "SHEET", "SLIDE", "BASE", "BOARD", "PDF", "CONV"\]\)/);
  assert.match(browserRecovery, /function sweepLegacyKeys\(storage, indexedIds, entries, nowMs\)/);
  assert.match(browserRecovery, /function pruneEntries\(storage, candidates, nowMs, validateSnapshot, maxCount = MAX_BROWSER_RECOVERIES\)/);
  assert.match(browserRecovery, /function pruneAndStoreBrowserRecord\(storage, rawMeta, serializedPayload, nowMs = Date\.now\(\), replaceId = ""\)/);

  const workspace = read("crates/consorsoffice-app/ui/workspace-session.js");
  assert.match(workspace, /const desktopRec = desktopRecovery\(\);/);
  assert.match(workspace, /__CONSORSOFFICE_WORKSPACE_RECOVERY__/);
  assert.match(workspace, /payloadJson: serialized/);
  assert.match(workspace, /options\.replaceId/);
  assert.match(workspace, /flushAutosaveNow/);

  const bridge = read("crates/consorsoffice-app/ui/window-bridge.js");
  assert.match(bridge, /const ID_PATTERN = \/\^\[A-Za-z0-9_-\]\{1,64\}\$\//);
  assert.match(bridge, /const PAGES_KIND = "PAGES";/);
  assert.match(bridge, /parsed\.version !== 1 \|\| !isSafeSnapshot\(parsed\.snapshot\)/);
  assert.match(bridge, /복구 데이터가 손상되어 복원할 수 없습니다/);
  assert.match(bridge, /await discardRecoveryEntry\(targetId\)/);

  // Browser fallback rebuilds its index from valid payload keys when the index is corrupt.
  const storage = createMemoryStorage();
  const now = Date.now();
  const payload = JSON.stringify({
    version: 1,
    savedAt: now,
    dirty: true,
    baseline: "0-0",
    titles: { DOC: "인덱스 복구.docx" },
    snapshot: {
      activeModule: "DOC",
      docTabs: { DOC: { editorNodes: [{ t: "el", tag: "p", attrs: {}, data: {}, style: {}, children: [{ t: "text", v: "인덱스에서 찾지 못한 본문" }] }], layoutStyle: {} } },
      sheets: {},
      sheetRowCounts: {},
      slides: [],
    },
  });
  storage.setItem("consorsoffice.workspace.recovery.index.v1", "{ corrupt");
  storage.setItem("consorsoffice.workspace.autosave.v1.rec-indexless", payload);
  const harness = await createWorkspaceHarness({
    search: "?module=START&win=main",
    localStorage: storage,
    protocol: "http:",
    open: () => ({}),
  });
  await flushAsyncTurns(10);
  const rebuilt = JSON.parse(storage.getItem("consorsoffice.workspace.recovery.index.v1"));
  assert.equal(rebuilt.length, 1, "the corrupt index is rebuilt from the valid payload key");
  assert.equal(rebuilt[0].id, "rec-indexless");
  assert.equal(rebuilt[0].module, "DOC");
  assert.ok(harness.document.querySelector('[data-recovery-restore="rec-indexless"]'), "the recovered entry is shown on the start screen");
});

test("conflict recovery documents, temporary files, and non-visual docs keep one contract", () => {
  const conflict = read("crates/consorsoffice-desktop/src/conflict_recovery.rs");
  assert.match(conflict, /pub const CONFLICT_SUFFIX_LABEL: &str = "충돌 복구";/);
  assert.match(conflict, /const MAX_CONFLICT_NAME_ATTEMPTS: u32 = 64;/);
  assert.match(conflict, /pub const MAX_FALLBACK_CONFLICT_FILES: usize = 64;/);
  assert.match(conflict, /const FALLBACK_DIR_NAME: &str = "conflict-recovery";/);
  assert.match(conflict, /format!\("\{year:04\}\{month:02\}\{day:02\}-\{hour:02\}\{minute:02\}\{second:02\}"\)/);
  assert.match(conflict, /format!\("\{stem\} \(\{CONFLICT_SUFFIX_LABEL\} \{stamp\}\)\.\{ext\}"\)/);
  assert.match(conflict, /format!\("\{stem\} \(\{CONFLICT_SUFFIX_LABEL\} \{stamp\}-\{attempt\}\)\.\{ext\}"\)/);
  assert.match(conflict, /match claim_new_file\(&candidate\)/);
  assert.match(conflict, /if let Err\(err\) = write_claimed_file\(&mut file, bytes\) \{\s*drop\(file\);\s*let _ = fs::remove_file\(&candidate\);/);
  assert.match(conflict, /if in_sensitive_credential_dir\(&canon\)/);
  assert.match(conflict, /if bytes\.is_empty\(\) \|\| bytes\.len\(\) > MAX_SAVE_BYTES/);
  assert.match(conflict, /fn missing_original_archives_local_edits_without_recreating_original\(\)/);
  assert.match(conflict, /fn overwrite_churn_limit_archives_local_edits_instead_of_overwriting\(\)/);
  assert.match(conflict, /fn fallback_directory_refuses_writes_past_its_file_limit\(\)/);

  const saveFile = read("crates/consorsoffice-desktop/src/save_file.rs");
  assert.match(saveFile, /const TEMP_SUFFIX: &str = "\.consorsoffice-saving";/);
  assert.match(saveFile, /const MAX_TEMP_NAME_ATTEMPTS: u32 = 16;/);
  assert.match(saveFile, /const MAX_CONFIRMATIONS: usize = 3;/);
  assert.ok(saveFile.includes('".{}-{}-{nanos:x}{TEMP_SUFFIX}"'), "temporary file name format must keep the suffix");
  assert.match(saveFile, /if let Err\(err\) = write_then_rename\(&tmp_path, tmp_file, path, bytes\) \{\s*let _ = fs::remove_file\(&tmp_path\);/);
  assert.match(saveFile, /pub fn save_in_place_with_conflict_recovery\(/);
  assert.match(saveFile, /if questions == MAX_CONFIRMATIONS \{\s*let \(recovery_path, written\) =\s*crate::conflict_recovery::write_conflict_copy\(path, bytes, fallback_data_dir\)\?;/);
  assert.match(saveFile, /pub fn conflict_saved\(recovery_path: &Path, bytes: usize\) -> Self/);
  assert.match(saveFile, /name: Option<String>/);

  const main = read("crates/consorsoffice-desktop/src/main.rs");
  assert.match(main, /const CONFLICT_SAVE_COPY_LABEL: &str = "복구 문서로 보관";/);
  assert.match(main, /const CONFLICT_OVERWRITE_LABEL: &str = "원본 덮어쓰기";/);
  assert.match(main, /const CONFLICT_CANCEL_LABEL: &str = "저장 취소";/);
  assert.match(main, /원본 파일이 삭제되었거나 이동되었습니다/);
  assert.match(main, /SaveOutcome::conflict_saved\(&recovery_path, written\.bytes\)/);

  const bridge = read("crates/consorsoffice-app/ui/desktop-bridge.js");
  assert.match(bridge, /if \(res && \(res\.status === "saved" \|\| res\.status === "conflict_saved" \|\| res\.status === "cancelled"\)\)/);
  const tools = read("crates/consorsoffice-app/ui/workspace-tools.js");
  assert.match(tools, /if \(res\.status === "conflict_saved"\)/);
  assert.match(tools, /if \(delivery\.conflictSaved\)/);
  assert.match(tools, /if \(result\.ok && !result\.conflictSaved\) noteSavedName\(result\.name\);/);
  const hwp = read("crates/consorsoffice-app/ui/hwp-session.js");
  assert.match(hwp, /if \(delivery\.conflictSaved\)/);
  assert.match(hwp, /setDirty\(false\);\s*await store\.remove\(tabId\)/);
  const app = read("crates/consorsoffice-app/ui/app.js");
  assert.match(app, /await workspaceSession\.markSaved\(\)/);

  const tests = read("crates/consorsoffice-desktop/src/save_file_tests.rs");
  assert.match(tests, /fn assert_no_leftovers\(dir: &Path\)/);
  assert.match(tests, /fn a_failed_rename_keeps_the_original_and_removes_the_temp_file\(\)/);
  assert.match(tests, /fn temporary_names_are_unique_and_live_next_to_the_target\(\)/);

  const productSpec = read("docs/product-spec.md");
  assert.match(productSpec, /원본 덮어쓰기·복구 문서 보관·저장 취소를 묻습니다/);
  const architecture = read("docs/architecture.md");
  assert.match(architecture, /\.consorsoffice-saving/);
  assert.match(architecture, /<app_data_dir>\/recovery\//);
  assert.match(architecture, /<app_data_dir>\/conflict-recovery\//);
  assert.match(architecture, /<stem> \(충돌 복구 YYYYMMDD-HHMMSS\)\.<ext>/);
  assert.match(architecture, /손상되거나 빠진 인덱스는 유효한 스냅샷에서 재구성/);
});

test("target recovery files and referenced contract paths exist and are referenced", () => {
  const targets = [
    "crates/consorsoffice-desktop/src/recovery.rs",
    "crates/consorsoffice-desktop/src/recovery_metadata_tests.rs",
    "crates/consorsoffice-desktop/src/conflict_recovery.rs",
    "crates/consorsoffice-desktop/src/save_file.rs",
    "crates/consorsoffice-desktop/src/save_file_tests.rs",
    "crates/consorsoffice-desktop/src/confirm_dialog.rs",
    "crates/consorsoffice-desktop/src/window_commands.rs",
    "crates/consorsoffice-desktop/src/main.rs",
    "crates/consorsoffice-app/ui/workspace-recovery.js",
    "crates/consorsoffice-app/ui/workspace-session.js",
    "crates/consorsoffice-app/ui/hwp-session.js",
    "crates/consorsoffice-app/ui/window-bridge.js",
    "crates/consorsoffice-app/ui/desktop-bridge.js",
    "crates/consorsoffice-app/ui/doc-options.js",
    "crates/consorsoffice-app/ui/office-options.js",
    "scripts/test-conflict-recovery-doc-pd711.mjs",
    "scripts/test-webui-ga-p0-pd494.mjs",
    "scripts/test-webui-hwp-session.mjs",
    "scripts/test-webui-doc-window.mjs",
  ];
  for (const rel of targets) read(rel);
  const architecture = read("docs/architecture.md");
  for (const name of ["save_file.rs", "save_verify.rs", "sensitive_path.rs", "recovery.rs", "conflict_recovery.rs", "hwp-session.js", "workspace-session.js"]) {
    assert.ok(architecture.includes(name), `docs/architecture.md must reference ${name}`);
  }
  const policy = read("docs/policy-decisions.md");
  for (const id of ["PD-085", "PD-093", "PD-109", "PD-494", "PD-541", "PD-711", "PD-723", "PD-860"]) {
    assert.ok(policy.includes(id), `docs/policy-decisions.md must keep ${id}`);
  }
});
