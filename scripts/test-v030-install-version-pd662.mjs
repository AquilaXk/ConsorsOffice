import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { appVersion } from "./quicklook-config.mjs";
import { readText } from "./test-support/read-text.mjs";

// v0.3.0 install/run trace (PD-662): the compiled app version, permission-free app info, icon assets and
// the ad-hoc/unsigned install guidance stay aligned. Device install, launch and Gatekeeper approval are
// outside this repository contract and were not verified here.

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readText(path.join(ROOT, rel));
const VERSION = "0.3.0";
const WORKSPACE_CRATES = ["consorsoffice-app", "consorsoffice-desktop", "consorsoffice-formats", "consorsoffice-layout", "consorsoffice-sheet"];
const ICON_OUTPUTS = [
  "crates/consorsoffice-desktop/icons/32x32.png",
  "crates/consorsoffice-desktop/icons/128x128.png",
  "crates/consorsoffice-desktop/icons/128x128@2x.png",
  "crates/consorsoffice-desktop/icons/icon.png",
  "crates/consorsoffice-desktop/icons/icon.ico",
  "crates/consorsoffice-desktop/icons/icon.icns",
  "docs-site/src/assets/logo.png",
  "docs-site/public/favicon.png",
  "docs-site/public/favicon.ico",
  "crates/consorsoffice-app/ui/favicon.svg",
];

function workspaceVersion() {
  const cargo = read("Cargo.toml");
  const section = cargo.split(/^\[workspace\.package\]\s*$/m)[1] ?? "";
  const match = section.match(/^version\s*=\s*"([^"]+)"/m);
  assert.ok(match, "Cargo.toml declares [workspace.package] version");
  return match[1];
}

function lockVersions(lock, names) {
  const found = new Map();
  for (const [, name, version] of lock.matchAll(/^\[\[package\]\]\r?\nname = "([^"]+)"\r?\nversion = "([^"]+)"/gm)) {
    if (names.includes(name)) found.set(name, version);
  }
  return found;
}

test("workspace, Quick Look, lock files, bundle config and release notes carry one 0.3.0 version (PD-662)", () => {
  const version = workspaceVersion();
  assert.equal(version, VERSION);
  assert.equal(appVersion(""), VERSION, "Quick Look defaults to the workspace version");

  for (const crate of WORKSPACE_CRATES) {
    const manifest = read(`crates/${crate}/Cargo.toml`);
    assert.match(manifest, /^version\.workspace = true$/m, `${crate} inherits the workspace version`);
  }
  const lock = lockVersions(read("Cargo.lock"), WORKSPACE_CRATES);
  assert.deepEqual(Object.fromEntries(lock), Object.fromEntries(WORKSPACE_CRATES.map((name) => [name, VERSION])));

  const quicklook = read("apps/quicklook/rust/Cargo.toml");
  assert.match(quicklook, /^version = "0\.3\.0"$/m);
  assert.deepEqual(
    Object.fromEntries(lockVersions(read("apps/quicklook/rust/Cargo.lock"), ["consorsoffice-formats", "consorsoffice-quicklook-ffi"])),
    { "consorsoffice-formats": VERSION, "consorsoffice-quicklook-ffi": VERSION },
  );
  assert.equal(lockVersions(read("fuzz/Cargo.lock"), ["consorsoffice-formats"]).get("consorsoffice-formats"), VERSION);

  const conf = JSON.parse(read("crates/consorsoffice-desktop/tauri.conf.json"));
  assert.ok(conf.version === undefined || conf.version === VERSION, "tauri.conf.json does not override the app version with another value");
  assert.ok(fs.existsSync(path.join(ROOT, `docs/releases/v${VERSION}.md`)), `release notes file uses the v${VERSION} tag`);
  assert.match(read(`docs/releases/v${VERSION}.md`), /^## 변경 사항/m);

  const release = read(".github/workflows/release.yml");
  assert.match(release, /Tag v\$TAG_VERSION does not match Cargo workspace version \$CARGO_VERSION/);
  assert.match(release, /\\"version\\":\\"\$\{VERSION\}\\"/, "release builds override the bundle version with the release version");
});

test("the About dialog renders the compiled workspace version from the app bootstrap (PD-662)", () => {
  const index = read("crates/consorsoffice-app/ui/index.html");
  const aboutStart = index.indexOf('<dialog id="about-dialog"');
  const aboutEnd = index.indexOf("</dialog>", aboutStart);
  const about = index.slice(aboutStart, aboutEnd);
  assert.match(about, /<div id="about-version" class="about-version" hidden><\/div>/);

  assert.match(read("crates/consorsoffice-app/ui/app.js"), /shellChrome\.setAppVersion\(boot\.appVersion\);/);
  const chrome = read("crates/consorsoffice-app/ui/shell-chrome.js");
  assert.match(chrome, /el\.textContent = "Version " \+ v;/);
  assert.match(chrome, /function setAppVersion\(version\)/);

  const bootstrap = read("crates/consorsoffice-app/src/lib.rs");
  assert.match(bootstrap, /"\\"appVersion\\":\\"\{\}\\","/);
  assert.match(bootstrap, /fn handle_workspace_bootstrap\(\)[\s\S]*?env!\("CARGO_PKG_VERSION"\)/);
});

test("confirmed master icon and every derived icon asset are current (PD-662)", () => {
  const output = execFileSync(process.execPath, [path.join(ROOT, "scripts/generate-desktop-icons.mjs"), "--check"], {
    cwd: ROOT,
    encoding: "utf8",
  });
  assert.match(output, /Icons are up to date \(10 files \+ RGBA source\)\./);

  for (const rel of ICON_OUTPUTS) {
    const stat = fs.statSync(path.join(ROOT, rel));
    assert.ok(stat.size > 0, `${rel} is not empty`);
  }
  const conf = JSON.parse(read("crates/consorsoffice-desktop/tauri.conf.json"));
  const iconEntries = ["icons/32x32.png", "icons/128x128.png", "icons/128x128@2x.png", "icons/icon.icns", "icons/icon.ico"];
  assert.deepEqual(conf.bundle.icon, iconEntries);
  for (const rel of iconEntries) {
    assert.ok(fs.statSync(path.join(ROOT, "crates/consorsoffice-desktop", rel)).size > 0, `${rel} exists for bundling`);
  }
});

test("ad-hoc signing in release builds and unsigned install guidance stay present (PD-662)", () => {
  const release = read(".github/workflows/release.yml");
  assert.ok(
    release.includes("APPLE_SIGNING_IDENTITY: ${{ secrets.APPLE_SIGNING_IDENTITY || '-' }}"),
    "macOS builds default to the ad-hoc identity",
  );
  assert.match(release, /identity "-" is an ad-hoc signature/);

  const readme = read("README.md");
  for (const text of [
    "macOS와 Windows 빌드는 아직 서명하지 않았습니다.",
    "## 설치 유의사항",
    "macOS (Gatekeeper 허용 및 격리 속성 제거)",
    "Apple Developer ID로 서명·공증하지 않아 처음 실행할 때 Gatekeeper가 막습니다.",
    "우클릭(또는 Control-클릭)해 `열기`를 고르고",
    "`시스템 설정 > 개인정보 보호 및 보안`에서 `그래도 열기`",
    "xattr -dr com.apple.quarantine /Applications/ConsorsOffice.app",
    "Windows (SmartScreen 경고 및 해시 검증)",
    "코드 서명되지 않아 SmartScreen",
    "`추가 정보`를 누른 뒤 `실행`",
    "다운로드 목록에서 먼저 `유지`",
  ]) {
    assert.ok(readme.includes(text), `README.md keeps: ${text}`);
  }

  const installKo = read("docs-site/src/content/docs/getting-started/install-notes.mdx");
  const installEn = read("docs-site/src/content/docs/en/getting-started/install-notes.mdx");
  for (const text of [
    "macOS와 Windows 빌드는 아직 서명하지 않았습니다.",
    "Apple Developer ID로 서명·공증하지 않아 처음 실행할 때 Gatekeeper가 막습니다.",
    "xattr -dr com.apple.quarantine /Applications/ConsorsOffice.app",
    "코드 서명이 없어 SmartScreen",
  ]) {
    assert.ok(installKo.includes(text), `Korean install notes keep: ${text}`);
  }
  for (const text of [
    "The macOS and Windows builds are not signed yet",
    "not signed or notarized with an Apple Developer ID",
    "xattr -dr com.apple.quarantine /Applications/ConsorsOffice.app",
    "The build has no code signature, so SmartScreen",
  ]) {
    assert.ok(installEn.includes(text), `English install notes keep: ${text}`);
  }

  const landing = read("docs-site/src/components/Landing.astro");
  assert.ok(landing.includes("아직 서명·공증하지 않았습니다."));
  assert.ok(landing.includes("xattr -dr com.apple.quarantine /Applications/ConsorsOffice.app"));
  assert.ok(landing.includes("아직 코드 서명하지 않아 SmartScreen 경고가 뜰 수 있습니다."));

  const architecture = read("docs/architecture.md");
  assert.ok(architecture.includes("ad-hoc 서명"));
  assert.ok(architecture.includes("`APPLE_SIGNING_IDENTITY`"));
});
