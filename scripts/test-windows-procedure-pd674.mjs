// Windows device inspection procedure contract (PD-674): the v0.2.1 -> v0.2.3 update path and its
// 24 hour cooldown order come before replacing the install with the v0.3.0 CI build; the CI and
// release installer names, passive NSIS arguments, updater constants, identifiers and migration,
// and the code path of each check item are pinned against the current sources and docs.
import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { readText } from "./test-support/read-text.mjs";
import { PLATFORMS } from "./release-assets.mjs";
import { REQUIRED_ASSOCIATIONS, checkDesktopBundleConfig } from "./desktop-file-associations.mjs";
import { isLegacyBrandAllowedVersion } from "./post-release-check.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readText(path.join(REPO, rel));

function jobNamed(workflow, name) {
  const start = workflow.indexOf(`\n  ${name}:\n`);
  assert.ok(start >= 0, `job ${name} exists`);
  const rest = workflow.slice(start + 1);
  const next = rest.slice(1).search(/\n  [a-z][\w-]*:\n/);
  return next < 0 ? rest : rest.slice(0, next + 1);
}

function stepContaining(job, marker) {
  const markerIndex = job.indexOf(marker);
  assert.ok(markerIndex >= 0, `step containing ${marker} exists`);
  const start = job.lastIndexOf("\n", markerIndex) + 1;
  const rest = job.slice(start);
  const next = rest.slice(1).search(/\n      - name: /);
  return next < 0 ? rest : rest.slice(0, next + 1);
}

const workspaceVersion = () => {
  const cargo = read("Cargo.toml");
  const section = cargo.match(/^\[workspace\.package\]\n([\s\S]*?)(?=\n\[|$)/m)?.[1] ?? "";
  return section.match(/^version\s*=\s*"([^"]+)"/m)?.[1];
};

test("the CI and release Windows installer names are the current ConsorsOffice build names", () => {
  const version = workspaceVersion();
  assert.equal(version, "0.3.0");
  const conf = JSON.parse(read("crates/consorsoffice-desktop/tauri.conf.json"));
  assert.equal(conf.productName, "ConsorsOffice");
  assert.equal(conf.mainBinaryName, "ConsorsOffice");
  const installer = `${conf.productName}_${version}_x64-setup.exe`;
  assert.equal(installer, "ConsorsOffice_0.3.0_x64-setup.exe");
  assert.match(installer, /^[A-Za-z0-9]+_(.+)_x64-setup\.exe$/);

  const ci = read(".github/workflows/ci-full.yml");
  const verify = jobNamed(ci, "verify-windows");
  const build = stepContaining(verify, "Build desktop shell release binary and NSIS installer");
  assert.match(build, /--bundles nsis/);
  assert.doesNotMatch(build, /--config/, "the CI installer carries the workspace version");
  assert.match(verify, /-Filter "ConsorsOffice_\*_x64-setup\.exe"/);
  assert.match(verify, /name: consorsoffice-windows-installer-ci/);
  assert.match(verify, /path: target\/release\/bundle\/nsis\/ConsorsOffice_\*_x64-setup\.exe/);

  const release = read(".github/workflows/release.yml");
  const windows = jobNamed(release, "build-windows-release");
  assert.match(windows, /-Filter "ConsorsOffice_\*_x64-setup\.exe"/);
  assert.match(windows, /release-assets\.mjs stage windows-x64 dist/);
  assert.match(windows, /name: release-windows-x64/);
  assert.match(windows, /subject-path: dist\/ConsorsOffice-windows-x64-setup\.exe/);

  const asset = PLATFORMS["windows-x64"].assets.find((entry) => entry.dir === "nsis");
  assert.equal(asset.name, "ConsorsOffice-windows-x64-setup.exe");
  assert.equal(asset.signed, true);
  assert.deepEqual(asset.updater, ["windows-x86_64", "windows-x86_64-nsis"]);

  const lifecycle = read("scripts/smoke-windows-installer.ps1");
  assert.match(lifecycle, /\^\[A-Za-z0-9\]\+_\(\.\+\)_x64-setup\\\.exe\$/, "the lifecycle smoke derives the version from the installer name");
  assert.match(lifecycle, /ArgumentList @\("\/S"\)/, "the lifecycle smoke installs silently");

  for (const rel of [
    ".github/workflows/ci-full.yml",
    ".github/workflows/release.yml",
    "crates/consorsoffice-desktop/tauri.conf.json",
    "scripts/release-assets.mjs",
    "scripts/smoke-windows-installer.ps1",
  ]) {
    assert.equal(read(rel).includes("EasyOffice"), false, `${rel} carries no legacy installer prefix`);
  }
});

test("the passive NSIS installer and update restart path keep their current settings", () => {
  const conf = JSON.parse(read("crates/consorsoffice-desktop/tauri.conf.json"));
  assert.deepEqual(conf.plugins.updater.windows, { installMode: "passive" });
  assert.equal(conf.plugins.updater.requireSignedVersion, true);
  assert.ok(conf.plugins.updater.endpoints[0].endsWith("/releases/latest/download/latest.json"));
  assert.equal(conf.bundle.windows.nsis.installMode, "currentUser");
  assert.equal(conf.bundle.createUpdaterArtifacts, undefined);

  const lock = read("Cargo.lock");
  assert.match(lock, /name = "tauri-plugin-updater"\nversion = "2\.14\.1"/, "passive NSIS args /P /UPDATE /R come from the pinned plugin");

  const own = read("crates/consorsoffice-desktop/src/update_install.rs").split("#[cfg(test)]")[0];
  assert.equal(own.includes("restart_after_install("), false, "the default install restart stays on");
  assert.equal(own.includes(".installer_arg"), false, "no extra NSIS arguments are added");
  assert.match(own, /pub fn install_update\(/);
  assert.match(own, /if cfg!\(debug_assertions\)/);
  assert.match(own, /service\.begin_install\(any_unsaved\(&app\)\)\?/);
  assert.match(own, /Ok\(\(\)\) => app\.restart\(\)/);
  assert.match(own, /\.on_before_exit\([\s\S]*?windows\.persist_geometry\(\)/);
});

test("the v0.2.1 to v0.2.3 path, 24 hour cooldown and legacy migration order are pinned", () => {
  const update = read("crates/consorsoffice-desktop/src/update_check.rs");
  assert.ok(update.includes("const CHECK_INTERVAL_SECS: u64 = 86_400;"));
  assert.ok(update.includes('const RECORD_FILE: &str = "update-check.json";'));
  assert.ok(update.includes("self.last_check > now || now - self.last_check >= CHECK_INTERVAL_SECS"));
  const recordAt = update.indexOf("record.last_check = now;");
  const fetchAt = update.indexOf("let found = match fetch()?");
  assert.ok(recordAt > 0 && fetchAt > recordAt, "the attempt time is stored before the network fetch");
  assert.ok(update.includes("app.package_info().version"));
  const tests = read("crates/consorsoffice-desktop/src/update_check/tests.rs");
  assert.ok(tests.includes("fn a_check_is_due_once_a_day_and_a_future_time_counts_as_due()"));
  assert.ok(tests.includes("fn the_check_runs_once_a_day_and_the_notice_survives_a_restart()"));
  assert.equal(isLegacyBrandAllowedVersion("0.2.3"), true, "v0.2.3 stays on the legacy release asset prefix");
  assert.equal(isLegacyBrandAllowedVersion("0.3.0"), false, "v0.3.0 uses the current release asset prefix");

  const migration = read("crates/consorsoffice-desktop/src/legacy_migration.rs");
  assert.ok(migration.includes('pub const LEGACY_APP_IDENTIFIER: &str = "com.aquilaxk.easyoffice";'));
  assert.ok(migration.includes('pub const CURRENT_APP_IDENTIFIER: &str = "com.aquilaxk.consorsoffice";'));
  assert.ok(migration.includes('"update-check.json"'));
  assert.ok(migration.includes("const MARKER_FILE_NAME: &str = \"legacy-migration-v1.done\";"));
  const main = read("crates/consorsoffice-desktop/src/main.rs");
  const migrateAt = main.indexOf("legacy_migration::migrate_legacy_app_data_dir(dir)");
  const startAt = main.indexOf("update_check::start(app.handle(), smoke_mode);");
  assert.ok(migrateAt > 0 && startAt > migrateAt, "legacy app data is migrated before the update service reads it");

  const doc = read("docs/DEVELOPMENT.md");
  for (const token of [
    "Windows 실기기 점검 절차(v0.3.0)",
    "%APPDATA%\\com.aquilaxk.easyoffice\\update-check.json",
    "%APPDATA%\\com.aquilaxk.consorsoffice\\window-state.bin",
    "legacy-migration-v1.done",
    "CHECK_INTERVAL_SECS = 86_400",
    "v0.2.1",
    "v0.2.3",
    "24시간",
    "/P /UPDATE /R",
    "ConsorsOffice_0.3.0_x64-setup.exe",
    "ConsorsOffice-windows-x64-setup.exe",
    "consorsoffice-windows-installer-ci",
  ]) {
    assert.ok(doc.includes(token), `DEVELOPMENT.md mentions ${token}`);
  }
  const step1 = doc.indexOf("**v0.2.1 자동 업데이트(v0.2.3).**");
  const step2 = doc.indexOf("**v0.3.0 설치본 교체.**");
  const step3 = doc.indexOf("**확장자 연결.**");
  const last = doc.indexOf("**로그오프·종료 차단(PD-191).**");
  assert.ok(step1 > 0 && step1 < step2 && step2 < step3 && step3 < last, "the inspection steps stay in order");
  assert.ok(
    doc.includes("v0.2.1을 건너뛰면 v0.2.3을 최신으로 보는 조건도 사라진다"),
    "the document explains why v0.2.1 runs before v0.3.0",
  );
});

test("all 16 associated extensions and their Windows registry checks are pinned", () => {
  const conf = JSON.parse(read("crates/consorsoffice-desktop/tauri.conf.json"));
  assert.deepEqual(checkDesktopBundleConfig(conf), []);
  const registered = conf.bundle.fileAssociations.flatMap((a) => a.ext);
  assert.equal(registered.length, 16);
  const compare = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
  assert.deepEqual([...registered].sort(compare), [...REQUIRED_ASSOCIATIONS.keys()].sort(compare));
  const doc = read("docs/DEVELOPMENT.md");
  for (const ext of registered) {
    assert.ok(doc.includes(`\`${ext}\``), `DEVELOPMENT.md lists .${ext}`);
  }
  const lifecycle = read("scripts/smoke-windows-installer.ps1");
  assert.match(lifecycle, /foreach \(\$association in @\(\$config\.bundle\.fileAssociations\)\)/);
  assert.match(lifecycle, /Assert-True \(\$registeredClass -eq \$className\)/);
  assert.match(lifecycle, /Assert-True \(\(\$command -match \[regex\]::Escape\(\$exePath\)\) -and \(\$command -match \[regex\]::Escape\("%1"\)\)\)/);
});

test("the documented check items name their current source paths", () => {
  const anchors = [
    ["crates/consorsoffice-app/ui/menu-kinds.js", ["applyMenuKind", "KINDS"]],
    ["crates/consorsoffice-app/ui/workspace-session.js", ["applyMenuKind(document, commandModule)", "appShell.dataset.hwpEmbed"]],
    ["crates/consorsoffice-app/ui/shell.css", ['.app-shell[data-hwp-embed="true"] #menu-bar']],
    ["apps/hwp-studio/src/embed/shell-menu.ts", ["parseShellNativeMenu"]],
    ["crates/consorsoffice-app/ui/hwp-host.js", ['query.push("nativeMenu=1")']],
    ["crates/consorsoffice-desktop/src/window_state.rs", ['const FILE_NAME: &str = "window-state.bin";', "pub fn visible_origin"]],
    ["crates/consorsoffice-desktop/src/window_commands.rs", ["note_geometry", "persist_geometry", "remembered_origin", "session_end_windows::attach"]],
    ["crates/consorsoffice-desktop/src/main.rs", ["windows.persist_geometry()", "update_check::start"]],
    ["crates/consorsoffice-desktop/src/pdf_font_face.rs", ["hwp-studio/fonts/NotoSansKR-Regular.woff2", "pub fn register"]],
    ["crates/consorsoffice-desktop/src/pdf_fonts.rs", ["pdf_font_face::source()", "set_generic_families"]],
    ["crates/consorsoffice-desktop/src/pdf_tounicode.rs", ["pub fn remap_private_use"]],
    ["crates/consorsoffice-desktop/src/pdf_export.rs", ["verify_exported_pdf", "/ToUnicode"]],
    ["crates/consorsoffice-desktop/src/pdf_export/tests.rs", ["korean_text_is_searchable_with_only_the_bundled_font"]],
    ["crates/consorsoffice-desktop/src/font_styles.rs", ["pub async fn list_font_styles", "styles_of"]],
    ["crates/consorsoffice-app/ui/doc-font-styles.js", ["function patchFor", "function sync"]],
    ["crates/consorsoffice-app/ui/pages-ui.js", ["pages-insp-face", "__CONSORSOFFICE_CREATE_DOC_FONT_STYLES__"]],
    ["crates/consorsoffice-app/ui/doc-runs.js", ["function familyToCss", "fmt.face"]],
    ["crates/consorsoffice-app/ui/index.html", ['id="pages-insp-face"', 'aria-label="서체 스타일"']],
    ["crates/consorsoffice-app/ui/base-cell-select.js", ["function onKeyDown", "ev.isComposing", "ev.keyCode === 229", "function startEdit"]],
    ["crates/consorsoffice-app/ui/base-cell-nav.js", ["step"]],
    ["crates/consorsoffice-app/ui/ribbon-catalog.js", ['{ keys: "Ctrl+Q", action: "app-quit", desktopOnly: true, forwardFromEditor: true }']],
    ["crates/consorsoffice-app/ui/app.js", ['"app-quit": () => void windowBridge.requestQuit()']],
    ["crates/consorsoffice-app/ui/window-bridge.js", ['shell("quitApp", {})']],
    ["crates/consorsoffice-desktop/src/app_quit.rs", ["pub fn quit_app", "pub fn request_session_end", "pub fn request_app_quit"]],
    ["crates/consorsoffice-desktop/src/session_end_windows.rs", ['const BLOCK_REASON: &str = "저장하지 않은 문서"', "WM_QUERYENDSESSION", "ShutdownBlockReasonCreate"]],
  ];
  for (const [rel, tokens] of anchors) {
    const text = read(rel);
    for (const token of tokens) assert.ok(text.includes(token), `${rel} contains ${token}`);
  }
  const policy = read("docs/policy-decisions.md");
  const start = policy.indexOf("## PD-674: Windows 실기기 노트북 점검 절차와 선행 조건 고정");
  assert.ok(start >= 0, "PD-674 record exists");
  const rest = policy.slice(start + 1);
  const next = rest.search(/\n## PD-/);
  const section = next < 0 ? policy.slice(start) : policy.slice(start, start + 1 + next);
  for (const token of [
    "ConsorsOffice_0.3.0_x64-setup.exe",
    "consorsoffice-windows-installer-ci",
    "ConsorsOffice-windows-x64-setup.exe",
    "/P /UPDATE /R",
    "update-check.json",
    "com.aquilaxk.easyoffice",
    "com.aquilaxk.consorsoffice",
    "실기기 미확인",
    "PD-674",
  ]) {
    assert.ok(section.includes(token), `PD-674 mentions ${token}`);
  }
});
