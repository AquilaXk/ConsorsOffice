import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { readText } from "./test-support/read-text.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readText(path.join(REPO, rel));

function jobNamed(workflow, name) {
  const start = workflow.indexOf(`\n  ${name}:\n`);
  assert.ok(start >= 0, `job ${name} exists`);
  const rest = workflow.slice(start + 1);
  const next = rest.slice(1).search(/\n  [a-z][\w-]*:\n/);
  return next < 0 ? rest : rest.slice(0, next + 1);
}

test("tauri.enterprise.windows.json is a valid Tauri v2 enterprise overlay and keeps tauri.conf.json defaults untouched", () => {
  const overlayPath = path.join(REPO, "crates/consorsoffice-desktop/tauri.enterprise.windows.json");
  assert.ok(fs.existsSync(overlayPath), "crates/consorsoffice-desktop/tauri.enterprise.windows.json exists");

  const overlay = JSON.parse(read("crates/consorsoffice-desktop/tauri.enterprise.windows.json"));
  assert.equal(overlay.$schema, "https://schema.tauri.app/config/2");
  assert.deepEqual(overlay.bundle.targets, ["msi", "nsis"]);
  assert.equal(overlay.bundle.windows.nsis.installMode, "perMachine");
  assert.deepEqual(overlay.bundle.windows.wix.language, ["ko-KR", "en-US"]);

  // Tauri v2 WebviewInstallMode::OfflineInstaller uses #[serde(deny_unknown_fields)] and accepts only `type` and `silent`.
  assert.deepEqual(overlay.bundle.windows.webviewInstallMode, {
    type: "offlineInstaller",
    silent: true,
  });
  assert.deepEqual(
    Object.keys(overlay.bundle.windows.webviewInstallMode).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)),
    ["silent", "type"],
  );

  // Default desktop bundle config stays currentUser NSIS without MSI.
  const baseConf = JSON.parse(read("crates/consorsoffice-desktop/tauri.conf.json"));
  assert.equal(baseConf.bundle.windows.nsis.installMode, "currentUser");
  assert.equal(baseConf.bundle.targets.includes("msi"), false);
});

test("docs/enterprise-deployment.md covers OS policy paths, air-gap modes, offline WebView2, SBOM, audit logs, and signing", () => {
  const doc = read("docs/enterprise-deployment.md");
  assert.match(doc, /^# /, "enterprise-deployment.md starts with an H1 heading");
  for (const requiredToken of [
    "tauri.enterprise.windows.json",
    "perMachine",
    "offlineInstaller",
    "fixedRuntime",
    "%ProgramData%\\ConsorsOffice\\enterprise-policy.json",
    "/Library/Application Support/ConsorsOffice/enterprise-policy.json",
    "/etc/consorsoffice/enterprise-policy.json",
    "lan_only",
    "loopback_only",
    "allowUpdates",
    "scripts/generate-sbom.mjs",
    "APPLE_SIGNING_IDENTITY",
    "Authenticode",
    "forced-colors",
  ]) {
    assert.ok(doc.includes(requiredToken), `docs/enterprise-deployment.md must document '${requiredToken}'`);
  }
});

test("release.yml generates CycloneDX SBOM artifact and attests provenance across macOS, Windows, and Linux", () => {
  const release = read(".github/workflows/release.yml");

  const prepare = jobNamed(release, "prepare");
  assert.match(prepare, /node scripts\/generate-sbom\.mjs --output sbom\.cdx\.json/);
  assert.match(prepare, /name:\s*consorsoffice-sbom-cdx/);
  assert.match(prepare, /path:\s*sbom\.cdx\.json/);
  assert.match(prepare, /retention-days:\s*30/);
  // SBOM stays a workflow artifact so the 18 GitHub Release asset filenames remain unchanged.
  assert.doesNotMatch(release, /release-assets\/sbom\.cdx\.json/);

  for (const [jobName, subjectPattern] of [
    ["release-macos", /subject-path:[\s\S]*?dist\/ConsorsOffice-\$\{\{\s*matrix\.platform\s*\}\}\.dmg/],
    ["build-windows-release", /subject-path:\s*dist\/ConsorsOffice-windows-x64-setup\.exe/],
    ["build-linux-release", /subject-path:\s*dist\/ConsorsOffice-\$\{\{\s*matrix\.platform\s*\}\}\.\*/],
  ]) {
    const job = jobNamed(release, jobName);
    assert.match(
      job,
      /permissions:\n\s+contents: read\n\s+id-token: write\n\s+attestations: write/,
      `${jobName} grants least-privilege provenance permissions`,
    );
    assert.match(
      job,
      /uses: actions\/attest-build-provenance@4d101475d8b20a2381f78447822ac1eab6504dd8 # v4\.2\.2/,
      `${jobName} uses pinned actions/attest-build-provenance`,
    );
    assert.match(job, subjectPattern, `${jobName} attests staged release package(s)`);
    const verifyIdx = job.indexOf("release-assets.mjs verify-platform");
    const attestIdx = job.indexOf("actions/attest-build-provenance@");
    const uploadIdx = job.indexOf("name: release-", verifyIdx);
    assert.ok(
      verifyIdx > 0 && attestIdx > verifyIdx && uploadIdx > attestIdx,
      `${jobName} attests after verify-platform and before release artifact upload`,
    );
  }
});
