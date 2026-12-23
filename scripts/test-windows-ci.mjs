import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { readText } from "./test-support/read-text.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readText(path.join(REPO, rel));
const ci = read(".github/workflows/ci-full.yml");
const release = read(".github/workflows/release.yml");
const sizeProbe = read(".github/workflows/size-probe.yml");
const lifecycle = read("scripts/smoke-windows-installer.ps1");
const signing = read("scripts/verify-windows-signing.ps1");
const webview2 = read("scripts/check-windows-webview2.ps1");
const updaterSignatures = read("scripts/updater-signatures.mjs");
const releaseAssets = read("scripts/release-assets.mjs");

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

test("every Windows job has an explicit timeout and the app-runtime jobs check WebView2", () => {
  const windowsJobs = [
    ["ci rust-windows", jobNamed(ci, "rust-windows")],
    ["ci verify-windows", jobNamed(ci, "verify-windows")],
    ["release build-windows-release", jobNamed(release, "build-windows-release")],
    ["size-probe probe-windows", jobNamed(sizeProbe, "probe-windows")],
  ];
  for (const [label, job] of windowsJobs) {
    assert.match(job, /runs-on: windows-latest/, `${label} uses the Windows hosted runner`);
    assert.match(job, /^\s{4}timeout-minutes:\s+\d+/m, `${label} has an explicit timeout`);
  }
  for (const [label, job] of windowsJobs.slice(0, 3)) {
    assert.match(job, /check-windows-webview2\.ps1/, `${label} asserts the WebView2 runtime`);
  }
  assert.doesNotMatch(jobNamed(sizeProbe, "probe-windows"), /check-windows-webview2|--smoke/, "the size probe builds only and does not run the app");
  assert.match(webview2, /F3017226-FE2A-4295-8BDF-00C3A9A7E4C5/);
  assert.match(webview2, /WebView2 Evergreen Runtime is not installed/);
  assert.match(webview2, /GetValue\("pv"/);
});

test("the installer lifecycle smoke covers install, launch, associations and uninstall", () => {
  assert.match(lifecycle, /fileAssociations/);
  assert.match(lifecycle, /ArgumentList @\("\/S"\)/);
  assert.match(lifecycle, /--smoke/);
  assert.match(lifecycle, /WaitForExit\(\$LaunchTimeoutSeconds \* 1000\)/);
  assert.match(lifecycle, /Stop-Process -Id \$appProcess\.Id -Force/);
  assert.match(lifecycle, /uninstall\.exe/);
  assert.match(lifecycle, /Software\\[A-Za-z]+\\Windows\\CurrentVersion\\Uninstall/);
  assert.match(lifecycle, /Get-RegistryDefault/);
  assert.match(lifecycle, /Start Menu/);
  assert.match(lifecycle, /DisplayVersion/);
  assert.match(lifecycle, /remove.*uninstall|Uninstall registry key still exists/i);
  for (const label of ["verify-windows", "build-windows-release"]) {
    const workflow = label === "verify-windows" ? ci : release;
    const job = jobNamed(workflow, label);
    assert.match(job, /smoke-windows-installer\.ps1/);
    assert.match(job, /-ConfigPath "crates\/consorsoffice-desktop\/tauri\.conf\.json"/);
  }
});

test("the Authenticode gate has a one-line expectation and reports every checked file", () => {
  assert.match(signing, /^\$ErrorActionPreference = "Stop"$/m);
  assert.match(signing, /^\$ExpectedStatus = "NotSigned"$/m);
  assert.match(signing, /Get-AuthenticodeSignature/);
  assert.match(signing, /Expected Authenticode status/);
  assert.match(signing, /Write-Host "Checking Authenticode signing state \(expected \$ExpectedStatus\) for \$\(\$Paths\.Count\) file\(s\)"/);
  assert.match(signing, /Write-Host "Authenticode: \$path -> \$status, signer \$signer/);
  assert.match(signing, /return \$true/);
  assert.match(signing, /return \$false/);
  assert.doesNotMatch(signing, /\bexit\s+\d/);
  assert.doesNotMatch(signing, /Write-Output/, "the script returns only its boolean result");
});

test("the Windows signing and lifecycle steps report failures and use explicit returned status", () => {
  for (const [label, job] of [
    ["ci verify-windows", jobNamed(ci, "verify-windows")],
    ["release build-windows-release", jobNamed(release, "build-windows-release")],
  ]) {
    const signingStep = stepContaining(job, "Assert the expected Authenticode signing state");
    assert.match(signingStep, /^\s*\$ErrorActionPreference = 'Stop'$/m, `${label} stops on PowerShell errors`);
    assert.match(signingStep, /Test-Path -LiteralPath \$installerDir -PathType Container/, `${label} checks the NSIS bundle directory`);
    assert.match(signingStep, /Get-ChildItem -Path \$installerDir -Filter "ConsorsOffice_\*_x64-setup\.exe" -ErrorAction Stop/);
    assert.match(signingStep, /Write-Host "NSIS installer count: \$\(\$installer\.Count\)"/, `${label} logs the installer count`);
    assert.match(signingStep, /Write-Host "Checking Authenticode status of: \$path \(exists: \$exists\)"/, `${label} logs every path`);
    assert.match(signingStep, /\$verified = & \.\/scripts\/verify-windows-signing\.ps1 -Paths \$paths/, `${label} captures the script result`);
    assert.match(signingStep, /if \(-not \$verified\)[\s\S]*?Write-Host "::error::/);
    assert.doesNotMatch(signingStep, /\$LASTEXITCODE/, `${label} does not trust stale LASTEXITCODE`);

    const smokeStep = stepContaining(job, "Smoke test the NSIS installer lifecycle");
    assert.match(smokeStep, /\$smokeOk = & \.\/scripts\/smoke-windows-installer\.ps1 -Installer \$installer\[0\]\.FullName -ConfigPath "crates\/consorsoffice-desktop\/tauri\.conf\.json"/);
    assert.match(smokeStep, /if \(-not \$smokeOk\)[\s\S]*?Write-Host "::error::/);
    assert.doesNotMatch(smokeStep, /\$LASTEXITCODE/, `${label} lifecycle smoke does not trust stale LASTEXITCODE`);
  }
  assert.match(lifecycle, /return \$true/);
  assert.match(lifecycle, /return \$false/);
  assert.doesNotMatch(lifecycle, /\bexit\s+\d/);
  assert.doesNotMatch(lifecycle, /Write-Output/, "the lifecycle script returns only its boolean result");
});

test("the Windows signing step uses the artifact names from the desktop bundle configuration", () => {
  const config = JSON.parse(read("crates/consorsoffice-desktop/tauri.conf.json"));
  assert.equal(config.productName, "ConsorsOffice");
  assert.equal(config.mainBinaryName, "ConsorsOffice");
  for (const job of [jobNamed(ci, "verify-windows"), jobNamed(release, "build-windows-release")]) {
    const signingStep = stepContaining(job, "Assert the expected Authenticode signing state");
    assert.match(signingStep, /target\/release\/bundle\/nsis/);
    assert.match(signingStep, new RegExp(`\\$appExe = "target/release/${config.mainBinaryName}\\.exe"`));
    assert.match(signingStep, new RegExp(`-Filter "${config.productName}_\\*_x64-setup\\.exe"`));
  }
});

test("the PE import audit runs after every Windows installer build", () => {
  for (const job of [jobNamed(ci, "verify-windows"), jobNamed(release, "build-windows-release")]) {
    assert.match(job, /audit-windows-pe-imports\.mjs target\/release\/ConsorsOffice\.exe/);
  }
});

test("the updater signature gate reads the public key from configuration and verifies before manifest", () => {
  const config = JSON.parse(read("crates/consorsoffice-desktop/tauri.conf.json"));
  const pubkey = config.plugins.updater.pubkey;
  assert.ok(pubkey.length > 0);
  assert.equal(updaterSignatures.includes(pubkey), false, "the public key is not hardcoded in the verifier");
  assert.equal(releaseAssets.includes(pubkey), false, "the public key is not hardcoded in the manifest builder");
  assert.match(updaterSignatures, /tauri\.conf\.json/);
  assert.match(updaterSignatures, /plugins\?\.updater\?\.pubkey/);
  assert.match(releaseAssets, /verifyMinisignSignature/);
  assert.match(releaseAssets, /readUpdaterPublicKey/);
  const publish = jobNamed(release, "publish-release");
  const manifestIndex = publish.indexOf("release-assets.mjs manifest release-assets");
  const checksumsIndex = publish.indexOf("release-assets.mjs checksums release-assets");
  const uploadIndex = publish.indexOf("FILES=(release-assets/*)");
  assert.ok(manifestIndex > 0 && manifestIndex < checksumsIndex && checksumsIndex < uploadIndex);
  assert.match(publish, /TAG: \$\{\{ needs\.prepare\.outputs\.tag \}\}/);
  assert.match(publish, /manifest release-assets "\$VERSION" "\$TAG"/);
});

test("the Windows release job attests the NSIS installer with least-privilege permissions", () => {
  const job = jobNamed(release, "build-windows-release");
  assert.match(job, /permissions:\n\s+contents: read\n\s+id-token: write\n\s+attestations: write/);
  assert.match(job, /uses: actions\/attest-build-provenance@4d101475d8b20a2381f78447822ac1eab6504dd8 # v4\.2\.2/);
  assert.match(job, /subject-path: dist\/ConsorsOffice-windows-x64-setup\.exe/);
  const attestIndex = job.indexOf("actions/attest-build-provenance@");
  const uploadIndex = job.indexOf("Upload Windows x64 release artifacts");
  assert.ok(attestIndex > 0 && attestIndex < uploadIndex, "the attestation follows the staged installer and precedes the upload");
  assert.match(job, /release-assets\.mjs stage windows-x64 dist/);
});

test("Windows CI and release verify the bundled PDF font license, absence of a second font file and installed smoke", () => {
  const jobs = [
    ["ci verify-windows", ci, "verify-windows", [
      /Select-String -SimpleMatch "THIRD_PARTY_NOTICES\.md"/,
      /Select-String -SimpleMatch "NotoSansKR-OFL\.txt"/,
      /Select-String -SimpleMatch "NotoSansKR-Regular\.ttf"/,
      /NotoSansKR-Regular\.ttf must not ship/,
    ]],
    ["release build-windows-release", release, "build-windows-release", [
      /for file in THIRD_PARTY_NOTICES\.md NotoSansKR-OFL\.txt; do/,
      /grep -qF "\$file" <<<"\$LISTING"/,
      /! grep -qF "NotoSansKR-Regular\.ttf" <<<"\$LISTING"/,
      /NotoSansKR-Regular\.ttf must not ship/,
    ]],
  ];
  for (const [label, workflow, jobName, checks] of jobs) {
    const job = jobNamed(workflow, jobName);
    for (const pattern of checks) assert.match(job, pattern, `${label} checks the PDF font license and rejects the old TTF`);
    assert.match(job, /Start-Process -FilePath "target\/release\/ConsorsOffice\.exe" -ArgumentList @\("--smoke"\)/, `${label} smokes the release binary`);
  }
  const windowsRelease = jobNamed(release, "build-windows-release");
  assert.match(windowsRelease, /grep -aqF "\/hwp-studio\/fonts\/NotoSansKR-Regular\.woff2" target\/release\/ConsorsOffice\.exe/);
  assert.match(lifecycle, /Start-Process -FilePath \$exePath -ArgumentList @\("--smoke"\)/);
  assert.match(lifecycle, /Assert-True \(\$smokeExitCode -eq 0\)/);
});

test("the shard weights include the Windows verification test file", () => {
  const weights = JSON.parse(read("scripts/node-test-weights.json"));
  assert.ok(Number.isInteger(weights["test-windows-ci.mjs"]) && weights["test-windows-ci.mjs"] >= 1);
});
