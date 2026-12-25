// Window state contract (PD-099, PD-138, PD-666, PD-894): one fixed 18-byte record, logical
// placement checks, fail-closed scale conversion, smoke isolation, and geometry writes on session
// end and updater restart. Documentation and notices stay cross-referenced with the sources.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => fs.readFileSync(path.join(REPO, rel), "utf8");

function section(text, start, end) {
  const from = text.indexOf(start);
  assert.ok(from >= 0, `missing ${start}`);
  const rest = text.slice(from);
  const to = end ? rest.indexOf(end) : -1;
  return to < 0 ? rest : rest.slice(0, to);
}

test("the window state record keeps its fixed layout and rejects damaged values", () => {
  const state = read("crates/consorsoffice-desktop/src/window_state.rs");
  for (const token of [
    'const FILE_NAME: &str = "window-state.bin";',
    'const MAGIC: [u8; 4] = *b"EOWS";',
    "const VERSION: u8 = 1;",
    "pub const RECORD_LEN: usize = 18;",
    "const MIN_EDGE: u16 = 200;",
    "const VISIBLE_GRIP: (i32, i32) = (120, 40);",
    "fn damaged_records_fail_closed()",
    "fn one_fixed_record_keeps_the_last_saved_geometry_and_its_normal_size()",
  ]) {
    assert.ok(state.includes(token), `window_state.rs carries ${token}`);
  }
  const commands = read("crates/consorsoffice-desktop/src/window_commands.rs");
  for (const token of [
    "fn logical_work_area",
    "if !scale.is_finite() || scale <= 0.0",
    "area.origin.0.is_finite()",
    "fn remembered_origin_with",
    "pub fn without_geometry",
    "pub fn persist_geometry",
  ]) {
    assert.ok(commands.includes(token), `window_commands.rs carries ${token}`);
  }
  const tests = read("crates/consorsoffice-desktop/src/window_commands/tests.rs");
  for (const token of [
    "fn scaled_monitors_and_windows_share_logical_pixels_at_125_and_150_percent()",
    "fn remembered_origin_is_reused_only_by_the_only_window_and_inside_a_monitor()",
    "fn the_smoke_shell_never_reads_or_writes_the_remembered_geometry()",
    "fn session_end_and_smoke_paths_keep_geometry_state_consistent()",
  ]) {
    assert.ok(tests.includes(token), `window_commands tests carry ${token}`);
  }
});

test("smoke isolation and session end geometry persistence stay wired", () => {
  const main = read("crates/consorsoffice-desktop/src/main.rs");
  const manage = section(main, "app.manage(if smoke_mode {", "});");
  assert.ok(manage.includes("AppWindows::without_geometry(app_data_dir)"));
  assert.ok(manage.includes("AppWindows::new(app_data_dir)"));
  const exit = section(main, "tauri::RunEvent::Exit =>", "_ => {");
  assert.ok(exit.includes("windows.persist_geometry();"));

  const session = read("crates/consorsoffice-desktop/src/session_end_windows.rs");
  const clean = section(session, "if !windows.has_unsaved_documents() {", "return false;");
  assert.ok(clean.includes("windows.persist_geometry();"), "clean Windows shutdown writes geometry");
  const quit = read("crates/consorsoffice-desktop/src/app_quit.rs");
  const reply = section(quit, "fn reply_to_terminate", "\n}\n");
  assert.ok(reply.includes("try_state::<crate::window_commands::AppWindows>()"));
  assert.ok(
    reply.indexOf("persist_geometry()") > 0 && reply.indexOf("persist_geometry()") < reply.indexOf("app.exit(0)"),
    "session end writes geometry before the process exits"
  );
  const update = read("crates/consorsoffice-desktop/src/update_install.rs");
  const hook = section(update, ".on_before_exit(", ".build()");
  assert.ok(hook.includes("windows.persist_geometry()"), "updater restart writes geometry before exit");
});

test("window state documentation and notices point at the same sources", () => {
  const development = read("docs/DEVELOPMENT.md");
  for (const token of [
    "%APPDATA%\\com.aquilaxk.consorsoffice\\window-state.bin",
    "제목 표시줄 일부가 모니터 안에 있을 때만 저장한 위치를 재사용한다",
    "PD-099",
  ]) {
    assert.ok(development.includes(token), `DEVELOPMENT.md mentions ${token}`);
  }
  const architecture = read("docs/architecture.md");
  assert.ok(architecture.includes("`window_state.rs`"));
  assert.ok(architecture.includes("18바이트 레코드로 기억, PD-099"));

  const policy = read("docs/policy-decisions.md");
  for (const heading of [
    "## PD-099. 데스크톱 창 크기·위치·최대화 상태 기억과 macOS 최근 항목",
    "## PD-138. 단축키·끌어 놓기 강조·CSS 값·macOS 메뉴 순서·창 기본값을 참조 앱에 맞춤",
    "## PD-666: v0.3.0 창 크기·위치 복원 점검 — 배율 논리 좌표·단일 레코드 계약 고정",
    "## PD-670: v0.3.0 업데이트 설치·재시작 계약 고정 — 저장 안 된 창 차단, 플랫폼별 설치, 창 상태 저장·복원",
    "## PD-894: 창 상태 계약 점검",
  ]) {
    assert.ok(policy.includes(heading), `policy-decisions.md carries ${heading}`);
  }
  const start = policy.indexOf("\n## PD-894:");
  assert.ok(start >= 0, "PD-894 policy decision exists");
  const rest = policy.slice(start + 1);
  const next = rest.indexOf("\n## PD-", 1);
  const pd894 = next >= 0 ? rest.slice(0, next) : rest;
  assert.ok(pd894.startsWith("## PD-894:"), "PD-894 policy decision section");
  for (const token of ["PD-099", "PD-138", "PD-666", "PD-670", "window_state.rs", "window_commands.rs"]) {
    assert.ok(pd894.includes(token), `PD-894 cross-references ${token}`);
  }

  const desktopCargo = read("crates/consorsoffice-desktop/Cargo.toml");
  const lock = read("Cargo.lock");
  const notices = read("THIRD_PARTY_NOTICES.md");
  assert.equal(desktopCargo.includes("tauri-plugin-window-state"), false, "no window-state plugin dependency");
  assert.equal(lock.includes('name = "tauri-plugin-window-state"'), false, "no window-state plugin in Cargo.lock");
  assert.equal(notices.includes("tauri-plugin-window-state"), false, "no notice row for an absent dependency");
});
