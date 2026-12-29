import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { readText } from "./test-support/read-text.mjs";
import { PLATFORMS } from "./release-assets.mjs";
import {
  DEFAULT_FIXTURE,
  EDIT_MARKER,
  FAILURE_JSON_NAME,
  parseDriverVersion,
  run,
  versionsCompatible,
} from "./windows-gui-smoke.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readText(path.join(REPO, rel));
const ci = read(".github/workflows/ci-full.yml");
const release = read(".github/workflows/release.yml");
const artifactSmoke = read(".github/workflows/release-artifact-smoke.yml");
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
    ["release-artifact-smoke windows-artifact-smoke", jobNamed(artifactSmoke, "windows-artifact-smoke")],
    ["size-probe probe-windows", jobNamed(sizeProbe, "probe-windows")],
  ];
  for (const [label, job] of windowsJobs) {
    assert.match(job, /runs-on: windows-latest/, `${label} uses the Windows hosted runner`);
    assert.match(job, /^\s{4}timeout-minutes:\s+\d+/m, `${label} has an explicit timeout`);
  }
  for (const [label, job] of windowsJobs.slice(0, 4)) {
    assert.match(job, /check-windows-webview2\.ps1/, `${label} asserts the WebView2 runtime`);
  }
  assert.doesNotMatch(jobNamed(sizeProbe, "probe-windows"), /check-windows-webview2|--smoke/, "the size probe builds only and does not run the app");
  assert.match(webview2, /F3017226-FE2A-4295-8BDF-00C3A9A7E4C5/);
  assert.match(webview2, /WebView2 Evergreen Runtime is not installed/);
  assert.match(webview2, /GetValue\("pv"/);
});

test("all Windows runner labels stay on windows-latest across the six declared jobs", () => {
  const dir = path.join(REPO, ".github/workflows");
  let windowsJobCount = 0;
  for (const file of fs.readdirSync(dir).filter((name) => /\.ya?ml$/.test(name))) {
    const text = read(`.github/workflows/${file}`);
    assert.doesNotMatch(text, /runs-on:\s*windows-(?!latest)/, `${file} must not use a version-pinned or self-hosted Windows label`);
    assert.doesNotMatch(text, /runs-on:\s*\$\{\{[^}]*windows/i, `${file} keeps Windows labels literal`);
    windowsJobCount += (text.match(/^\s{4}runs-on:\s*windows-latest\s*$/gm) ?? []).length;
  }
  assert.equal(windowsJobCount, 6, "the Windows runner label decision covers exactly six jobs (PD-704)");
});

test("Windows hygiene steps set explicit timeouts and never mask failures", () => {
  const steps = [
    ["ci rust-windows", jobNamed(ci, "rust-windows"), "Assert the WebView2 runtime is present and log its version"],
    ["ci verify-windows", jobNamed(ci, "verify-windows"), "Assert the WebView2 runtime is present and log its version"],
    ["ci verify-windows", jobNamed(ci, "verify-windows"), "Smoke test the NSIS installer lifecycle"],
    ["ci verify-windows", jobNamed(ci, "verify-windows"), "Smoke test desktop shell window"],
    ["ci verify-windows", jobNamed(ci, "verify-windows"), "Install the WebView2-matched Edge WebDriver"],
    ["ci verify-windows", jobNamed(ci, "verify-windows"), "Smoke test the desktop shell through the WebView2 driver"],
    ["ci verify-windows", jobNamed(ci, "verify-windows"), "Run the standalone hwp-studio harness"],
    ["release build-windows-release", jobNamed(release, "build-windows-release"), "Assert the WebView2 runtime is present and log its version"],
    ["release build-windows-release", jobNamed(release, "build-windows-release"), "Smoke test desktop shell window"],
    ["release build-windows-release", jobNamed(release, "build-windows-release"), "Smoke test the NSIS installer lifecycle"],
    ["release-artifact-smoke windows-artifact-smoke", jobNamed(artifactSmoke, "windows-artifact-smoke"), "Assert the WebView2 runtime is present and log its version"],
    ["release-artifact-smoke windows-artifact-smoke", jobNamed(artifactSmoke, "windows-artifact-smoke"), "Smoke test the downloaded Windows installer lifecycle"],
  ];
  for (const [label, job, marker] of steps) {
    const step = stepContaining(job, marker);
    assert.match(step, /^\s{8}timeout-minutes:\s+\d+/m, `${label} step '${marker}' sets an explicit timeout`);
  }
  for (const [label, job] of [
    ["ci rust-windows", jobNamed(ci, "rust-windows")],
    ["ci verify-windows", jobNamed(ci, "verify-windows")],
    ["release build-windows-release", jobNamed(release, "build-windows-release")],
    ["release-artifact-smoke windows-artifact-smoke", jobNamed(artifactSmoke, "windows-artifact-smoke")],
  ]) {
    assert.doesNotMatch(job, /continue-on-error/, `${label} does not continue on error`);
    assert.doesNotMatch(job, /\|\|\s*true/, `${label} does not mask queued command failures`);
  }
  assert.match(webview2, /^\$ErrorActionPreference = "Stop"$/m);
  assert.match(webview2, /if \(\$version -notmatch '\^\\d\+\\\.\\d\+\\\.\\d\+\\\.\\d\+\$'\)/);
  assert.match(webview2, /throw "Unexpected WebView2 Evergreen Runtime version/);
  assert.match(webview2, /Write-Output \$summary/);
  assert.match(webview2, /Add-Content -LiteralPath \$env:GITHUB_STEP_SUMMARY/);
  assert.doesNotMatch(webview2, /continue-on-error|\|\|\s*true/);
});

test("Windows caches save only on the mainline and restore read-only on other refs", () => {
  const rustWindows = jobNamed(ci, "rust-windows");
  assert.match(rustWindows, /cache-mainline-only: "true"/);
  assert.match(
    stepContaining(rustWindows, "Cache Rust dependencies and build artifacts"),
    /save-if:\s*\$\{\{\s*github\.event_name\s*!=\s*'pull_request'\s*&&\s*github\.ref\s*==\s*'refs\/heads\/main'\s*\}\}/,
  );
  const verifyWindows = jobNamed(ci, "verify-windows");
  const setupNode = stepContaining(verifyWindows, "Setup Node.js for the hwp-studio bundle build");
  assert.match(setupNode, /cache-mainline-only: "true"/);
  assert.match(
    stepContaining(verifyWindows, "Cache Rust dependencies and build artifacts"),
    /save-if:\s*\$\{\{\s*github\.event_name\s*!=\s*'pull_request'\s*&&\s*github\.ref\s*==\s*'refs\/heads\/main'\s*\}\}/,
  );
  assert.match(
    stepContaining(verifyWindows, "Save Windows Rust fallback cache on failure"),
    /if:\s*failure\(\)\s*&&\s*github\.event_name != 'pull_request'\s*&&\s*github\.ref == 'refs\/heads\/main'/,
  );
  assert.match(
    stepContaining(verifyWindows, "Cache the Tauri bundler tools (NSIS)"),
    /cache-mainline-only: "true"/,
  );
  assert.match(
    stepContaining(jobNamed(release, "build-windows-release"), "Run the shared release gates and prepare the editor bundle"),
    /cache-mainline-only: "true"/,
  );
  assert.match(
    stepContaining(jobNamed(sizeProbe, "probe-windows"), "Setup Node.js for the hwp-studio bundle build"),
    /cache-mainline-only: "true"/,
  );
  for (const rel of [
    ".github/actions/setup-node-ci/action.yml",
    ".github/actions/cache-tauri-tools/action.yml",
    ".github/actions/prepare-desktop-build/action.yml",
  ]) {
    const action = read(rel);
    assert.match(
      action,
      /cache-mainline-only:\n\s+description: .*\n\s+required: false\n\s+default: "false"/,
      `${rel} keeps the mainline-only cache opt-in so other platforms keep their existing policy`,
    );
    assert.match(action, /github\.ref == 'refs\/heads\/main'/, `${rel} defines the mainline save guard`);
  }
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

test("the Windows installer lifecycle gate fails hard and uploads failure logs from every wired workflow", () => {
  const targets = [
    [
      "ci-full verify-windows",
      jobNamed(ci, "verify-windows"),
      "Smoke test the NSIS installer lifecycle",
      "consorsoffice-windows-installer-lifecycle-logs",
    ],
    [
      "release build-windows-release",
      jobNamed(release, "build-windows-release"),
      "Smoke test the NSIS installer lifecycle",
      "consorsoffice-windows-installer-lifecycle-logs-release",
    ],
    [
      "release-artifact-smoke windows-artifact-smoke",
      jobNamed(artifactSmoke, "windows-artifact-smoke"),
      "Smoke test the downloaded Windows installer lifecycle",
      "consorsoffice-windows-installer-lifecycle-logs-artifact-smoke",
    ],
  ];
  for (const [label, job, smokeMarker, artifactName] of targets) {
    const smokeStep = stepContaining(job, smokeMarker);
    assert.match(smokeStep, /^\s*id: windows-installer-lifecycle$/m, `${label} exposes the lifecycle step id`);
    assert.match(smokeStep, /^\s*shell: pwsh$/m, `${label} runs the lifecycle in PowerShell`);
    assert.match(smokeStep, /^\s*\$ErrorActionPreference = 'Stop'$/m, `${label} stops on PowerShell errors`);
    assert.match(smokeStep, /smoke-windows-installer\.ps1/, `${label} calls the lifecycle smoke script`);
    assert.match(smokeStep, /-LogDir "artifacts\/windows-installer-lifecycle"/, `${label} keeps lifecycle logs`);
    assert.match(smokeStep, /if \(-not \$smokeOk\)[\s\S]*?exit 1/, `${label} turns a false result into a hard failure`);
    assert.doesNotMatch(smokeStep, /continue-on-error/, `${label} cannot swallow lifecycle failures`);
    assert.doesNotMatch(smokeStep, /\|\|\s*true/, `${label} does not ignore the lifecycle status`);

    const uploadStep = stepContaining(job, "Upload the Windows installer lifecycle logs on failure");
    assert.match(
      uploadStep,
      /if: failure\(\) && steps\.windows-installer-lifecycle\.outcome == 'failure'/,
      `${label} uploads logs only when the lifecycle step fails`,
    );
    assert.match(uploadStep, /uses: actions\/upload-artifact@[0-9a-f]{40} # v/, `${label} uses the pinned upload action`);
    assert.match(uploadStep, new RegExp(`name: ${artifactName}`), `${label} names the failure log artifact`);
    assert.match(uploadStep, /path: artifacts\/windows-installer-lifecycle/, `${label} uploads the lifecycle log directory`);
    assert.match(uploadStep, /retention-days: 7/, `${label} keeps failure logs for 7 days`);
    assert.match(uploadStep, /if-no-files-found: warn/, `${label} warns when no log file was written`);
    assert.doesNotMatch(uploadStep, /continue-on-error/, `${label} does not swallow upload errors`);
  }
});

test("the installer lifecycle script writes success and failure logs and preserves the installed smoke output", () => {
  assert.match(lifecycle, /\[string\]\$LogDir = "artifacts\/windows-installer-lifecycle"/);
  assert.match(lifecycle, /Initialize-LifecycleLogs -Directory \$LogDir/);
  assert.match(lifecycle, /lifecycle\.log/);
  assert.match(lifecycle, /summary\.txt/);
  assert.match(lifecycle, /status=\$Status/);
  assert.match(lifecycle, /installed-smoke-stdout\.txt/);
  assert.match(lifecycle, /installed-smoke-stderr\.txt/);
  assert.doesNotMatch(lifecycle, /Remove-Item -LiteralPath \$log/, "the installed smoke logs stay for the failure artifact");
  assert.match(
    lifecycle,
    /Write-LifecycleLog "Silent installing \$installerLeaf"[\s\S]*?Assert-True \(\$installerProcess\.ExitCode -eq 0\)/,
    "a nonzero silent install exit is a hard failure",
  );
  assert.match(
    lifecycle,
    /Write-LifecycleLog "Silent uninstalling"[\s\S]*?Assert-True \(\$uninstallerProcess\.ExitCode -eq 0\)/,
    "a nonzero silent uninstall exit is a hard failure",
  );
  assert.match(lifecycle, /File association command for \.\$ext/);
  assert.match(lifecycle, /File association icon for \.\$ext/);
  assert.match(lifecycle, /Install directory still exists after silent uninstall/);
  assert.match(lifecycle, /Start menu shortcut still exists after silent uninstall/);
  assert.match(lifecycle, /Uninstall registry key still exists after silent uninstall/);
  assert.match(lifecycle, /File association class registry key still exists after silent uninstall/);
  assert.match(
    lifecycle,
    /Write-LifecycleLog \$message[\s\S]*?Write-Host "::error::\$message"[\s\S]*?Save-LifecycleSummary -Status "failed" -Error \$message[\s\S]*?return \$false/,
    "the failure path records the error, writes the failed summary and returns false",
  );
  assert.match(
    lifecycle,
    /Write-LifecycleLog \$summary[\s\S]*?Save-LifecycleSummary -Status "passed"[\s\S]*?return \$true/,
    "the success path writes the passed summary and returns true",
  );
});

test("the Windows installer lifecycle stays off the push gate and refuses a missing listing tool", () => {
  const pushGate = read(".github/workflows/ci.yml");
  assert.doesNotMatch(
    pushGate,
    /smoke-windows-installer|windows-installer-lifecycle/,
    "the push gate stays lightweight and does not run the installer lifecycle",
  );
  const verifyListing = stepContaining(jobNamed(ci, "verify-windows"), "Verify NSIS installer output");
  assert.match(verifyListing, /^\s*\$ErrorActionPreference = 'Stop'$/m);
  assert.match(verifyListing, /Get-Command 7z -ErrorAction SilentlyContinue/);
  assert.match(verifyListing, /7z is required to inspect the NSIS installer contents/);
  assert.match(verifyListing, /\$LASTEXITCODE -ne 0/);
  const releaseListing = stepContaining(
    jobNamed(release, "build-windows-release"),
    "Verify the third-party notices and the PDF export font's license are inside the installer",
  );
  assert.match(releaseListing, /command -v 7z/);
  assert.match(releaseListing, /7z failed to list the NSIS installer/);
});
const WINDOWS_SIGNING_STATUSES = ["NotSigned", "Valid"];
const WINDOWS_CONFIG_SIGNING_KEYS = [
  "certificateThumbprint",
  "certificateFile",
  "certificatePassword",
  "digestAlgorithm",
  "signCommand",
  "timestampUrl",
];
const WINDOWS_WORKFLOW_SIGNING_RE =
  /Set-AuthenticodeSignature|signtool(?:\.exe)?|osslsigncode|certificateThumbprint|signCommand|WINDOWS_(?:CODE_)?SIGN(?:ING)?|WINDOWS_CERTIFICATE/i;

function expectedWindowsSigningStatus(script) {
  const matches = [...script.matchAll(/^\$ExpectedStatus = "([^"]+)"$/gm)];
  assert.equal(matches.length, 1, "scripts/verify-windows-signing.ps1 declares one expected signing status");
  return matches[0][1];
}

test("the Authenticode gate has a one-line expectation and reports every checked file", () => {
  assert.match(signing, /^\$ErrorActionPreference = "Stop"$/m);
  const expectedStatus = expectedWindowsSigningStatus(signing);
  assert.ok(WINDOWS_SIGNING_STATUSES.includes(expectedStatus), `unexpected expected signing status '${expectedStatus}'`);
  assert.match(signing, /Get-AuthenticodeSignature/);
  assert.match(signing, /Expected Authenticode status/);
  assert.match(signing, /Write-Host "Checking Authenticode signing state \(expected \$ExpectedStatus\) for \$\(\$Paths\.Count\) file\(s\)"/);
  assert.match(signing, /Write-Host "Authenticode: \$path -> \$status, signer \$signer, timestamp \$timeStamper \(expected \$ExpectedStatus\)"/);
  assert.equal((signing.match(/return \$true/g) ?? []).length, 1, "the only success return is the final boolean");
  assert.equal((signing.match(/return \$false/g) ?? []).length, 1, "the catch block is the only failure return");
  assert.doesNotMatch(signing, /\bexit\s+\d/);
  assert.doesNotMatch(signing, /Write-Output/, "the script returns only its boolean result");
});

test("the Authenticode gate fails closed on missing tools, empty paths and mismatched signature states", () => {
  assert.match(signing, /^\s*\$null = Get-Command -Name Get-AuthenticodeSignature -ErrorAction Stop$/m, "the signing cmdlet must exist");
  assert.match(signing, /if \(\$null -eq \$Paths -or \$Paths\.Count -eq 0\) \{\s*throw "Signing check: at least one file path is required"/);
  assert.match(signing, /if \(\[string\]::IsNullOrWhiteSpace\(\$path\)\) \{\s*throw "Signing check: empty file path"/);
  assert.match(signing, /if \(-not \(Test-Path -LiteralPath \$path -PathType Leaf\)\) \{\s*throw "Signing check: file not found: \$path"/);
  assert.match(signing, /\$signature = Get-AuthenticodeSignature -LiteralPath \$path -ErrorAction Stop/);
  assert.match(signing, /if \(\$null -eq \$signature\) \{\s*throw "Signing check: Get-AuthenticodeSignature returned no result for \$path"/);
  assert.match(signing, /if \(\$status -ne \$ExpectedStatus\) \{\s*throw "Expected Authenticode status/);
  assert.doesNotMatch(signing, /SilentlyContinue|ErrorAction\s+Ignore/i, "the gate must not swallow tool or signature errors");
  const trueReturn = signing.indexOf("return $true");
  for (const guard of [
    "if ($null -eq $Paths -or $Paths.Count -eq 0)",
    "$null = Get-Command -Name Get-AuthenticodeSignature -ErrorAction Stop",
    "if ([string]::IsNullOrWhiteSpace($path))",
    "if (-not (Test-Path -LiteralPath $path -PathType Leaf))",
    "if ($null -eq $signature)",
    "if ($status -ne $ExpectedStatus)",
    'if ($ExpectedStatus -eq "Valid")',
  ]) {
    const guardIndex = signing.indexOf(guard);
    assert.ok(guardIndex > 0, `guard exists: ${guard}`);
    assert.ok(guardIndex < trueReturn, `guard runs before success: ${guard}`);
  }
  const catchBlock = signing.slice(signing.indexOf("} catch {"));
  assert.match(catchBlock, /Write-Host "::error::Windows Authenticode signing check failed: \$\(\$_\.Exception\.Message\)"/);
  assert.match(catchBlock, /return \$false/);
  assert.doesNotMatch(catchBlock, /return \$true/);
});

test("the Authenticode gate requires Valid signatures with a signer and timestamp certificate", () => {
  assert.match(
    signing,
    /if \(\$ExpectedStatus -eq "Valid"\) \{\s*if \(\$null -eq \$signature\.SignerCertificate\) \{\s*throw "Expected a valid Authenticode signature with a signer certificate for \$path"\s*\}\s*if \(\$null -eq \$signature\.TimeStamperCertificate\) \{\s*throw "Expected a timestamped Authenticode signature with a time stamper certificate for \$path"/,
  );
  assert.match(signing, /\$timeStamper = if \(\$null -eq \$signature\.TimeStamperCertificate\) \{ "\(none\)" \} else \{ \$signature\.TimeStamperCertificate\.Subject \}/);
});

test("the Authenticode gate rejects unsigned artifacts that still carry signature or timestamp metadata", () => {
  assert.match(
    signing,
    /\} else \{\s*if \(\$null -ne \$signature\.SignerCertificate -or \$null -ne \$signature\.TimeStamperCertificate\) \{\s*throw "Expected an unsigned artifact for \$path but found signer or timestamp certificate metadata"/,
  );
});

test("Windows signing configuration forces the gate to the Valid and timestamp contract", () => {
  const config = JSON.parse(read("crates/consorsoffice-desktop/tauri.conf.json"));
  const windowsConfig = config.bundle?.windows ?? {};
  const indicators = WINDOWS_CONFIG_SIGNING_KEYS
    .filter((key) => windowsConfig[key] !== undefined)
    .map((key) => `tauri.conf.json bundle.windows.${key}`);
  for (const [label, job] of [
    ["ci verify-windows", jobNamed(ci, "verify-windows")],
    ["release build-windows-release", jobNamed(release, "build-windows-release")],
  ]) {
    const match = job.match(WINDOWS_WORKFLOW_SIGNING_RE);
    if (match) indicators.push(`${label}: ${match[0]}`);
  }
  const expectedStatus = expectedWindowsSigningStatus(signing);
  if (indicators.length > 0) {
    assert.equal(
      expectedStatus,
      "Valid",
      `Windows signing is configured (${indicators.join(", ")}); switch $ExpectedStatus to Valid so the signer and timestamp are required`,
    );
  } else {
    assert.equal(expectedStatus, "NotSigned", "Windows builds are unsigned today; the gate must assert NotSigned");
  }
  assert.match(signing, /if \(\$null -eq \$signature\.TimeStamperCertificate\)/, "Valid mode always requires a timestamp certificate");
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
    assert.match(signingStep, /if \(-not \$verified\)[\s\S]*?Write-Host "::error::[\s\S]*?exit 1/, `${label} fails the step when the gate returns false`);
    assert.doesNotMatch(signingStep, /\$LASTEXITCODE/, `${label} does not trust stale LASTEXITCODE`);
    assert.doesNotMatch(signingStep, /continue-on-error/i, `${label} signing gate is not allowed to fail softly`);
    assert.doesNotMatch(signingStep, /\|\|\s*(?:true|exit|:)/i, `${label} signing gate does not mask failure with a fallback command`);
    assert.doesNotMatch(signingStep, /^\s*if:/m, `${label} signing gate runs unconditionally`);
    assert.doesNotMatch(job, /^\s*continue-on-error:/m, `${label} job contains no continue-on-error`);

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

test("the Authenticode gate runs after the release build and before staging or upload", () => {
  for (const [label, job, laterMarker] of [
    ["ci verify-windows", jobNamed(ci, "verify-windows"), "Upload NSIS installer for review"],
    ["release build-windows-release", jobNamed(release, "build-windows-release"), "Stage the Windows installer and its signature"],
  ]) {
    const gateIndex = job.indexOf("Assert the expected Authenticode signing state");
    const laterIndex = job.indexOf(laterMarker);
    assert.ok(gateIndex > 0, `${label} has the signing gate`);
    assert.ok(laterIndex > gateIndex, `${label} signs and verifies before ${laterMarker}`);
  }
  const releaseJob = jobNamed(release, "build-windows-release");
  assert.ok(releaseJob.indexOf("Assert the expected Authenticode signing state") < releaseJob.indexOf("Upload Windows x64 release artifacts"));
  assert.ok(jobNamed(ci, "verify-windows").indexOf("Assert the expected Authenticode signing state") < jobNamed(ci, "verify-windows").indexOf("Smoke test the NSIS installer lifecycle"));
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
    assert.match(signingStep, /\$paths = @\(\$appExe, \$installer\[0\]\.FullName\)/);
  }
});

test("the PE import audit gates the Windows executable, installer and DLLs with static MSVC CRT", () => {
  const auditScript = read("scripts/audit-windows-pe-imports.mjs");
  assert.match(auditScript, /api-ms-win-crt-/);
  assert.match(auditScript, /ucrtbase/);
  assert.match(auditScript, /vcruntime/);
  assert.match(auditScript, /msvcp/);
  assert.doesNotMatch(auditScript, /node:child_process/, "the audit has no external tool that could be missing");

  for (const [label, job] of [
    ["ci verify-windows", jobNamed(ci, "verify-windows")],
    ["release build-windows-release", jobNamed(release, "build-windows-release")],
  ]) {
    const auditStep = stepContaining(job, "audit-windows-pe-imports.mjs target/release target/release/bundle/nsis");
    assert.match(
      auditStep,
      /^\s*run: node scripts\/audit-windows-pe-imports\.mjs target\/release target\/release\/bundle\/nsis\s*$/m,
      `${label} audits the executable, top-level DLLs and NSIS installer`,
    );
    assert.doesNotMatch(auditStep, /continue-on-error|\|\|\s*true|--allow/, `${label} PE audit is a hard gate`);
    const auditIndex = job.indexOf("audit-windows-pe-imports.mjs");
    const bundleIndex = job.indexOf("--bundles");
    const lifecycleIndex = job.indexOf("smoke-windows-installer.ps1");
    assert.ok(bundleIndex > 0 && bundleIndex < auditIndex, `${label} audits after the NSIS bundle build`);
    assert.ok(auditIndex < lifecycleIndex, `${label} audits before the installer lifecycle smoke`);
  }
  assert.doesNotMatch(read(".github/workflows/ci.yml"), /audit-windows-pe-imports/, "the push gate stays lightweight (PD-536)");

  const cargoConfig = read(".cargo/config.toml");
  assert.match(cargoConfig, /^\[target\.x86_64-pc-windows-msvc\]$/m);
  assert.match(cargoConfig, /rustflags\s*=\s*\["-C",\s*"target-feature=\+crt-static"\]/);
  assert.match(cargoConfig, /PD-703/);

  const auditIndex = lifecycle.indexOf("audit-windows-pe-imports.mjs");
  const launchIndex = lifecycle.indexOf("Launching installed executable with --smoke");
  assert.ok(auditIndex > 0 && auditIndex < launchIndex, "the installer smoke audits installed files before launching the app");
  assert.match(lifecycle, /Join-Path \$PSScriptRoot "audit-windows-pe-imports\.mjs"/);
  assert.match(lifecycle, /\[System\.IO\.File\]::Exists\(\$peAuditScript\)/, "the lifecycle smoke fails when the audit script is missing");
  assert.match(lifecycle, /Get-Command node -ErrorAction SilentlyContinue/);
  assert.match(lifecycle, /Assert-True \(\$null -ne \$nodeCommand/, "the lifecycle smoke fails when node is missing");
  assert.match(lifecycle, /& \$nodeExe \$peAuditScript \$installDir --config \$ConfigPath/);
  assert.match(lifecycle, /Assert-True \(\$LASTEXITCODE -eq 0\)/, "the lifecycle smoke fails when the PE audit exits non-zero");
  assert.match(read("docs/policy-decisions.md"), /^## PD-703:/m);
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
  const stagedAsset = PLATFORMS["windows-x64"].assets.find((asset) => asset.dir === "nsis")?.name;
  assert.equal(stagedAsset, "ConsorsOffice-windows-x64-setup.exe");
  assert.match(job, /permissions:\n\s+contents: read\n\s+id-token: write\n\s+attestations: write/);
  assert.match(job, /uses: actions\/attest-build-provenance@4d101475d8b20a2381f78447822ac1eab6504dd8 # v4\.2\.2/);
  assert.match(job, new RegExp(`subject-path: dist/${stagedAsset.replace(/\./g, "\\.")}`));
  const stageIndex = job.indexOf("release-assets.mjs stage windows-x64 dist");
  const verifyIndex = job.indexOf('release-assets.mjs verify-platform windows-x64 dist "$VERSION"');
  const attestIndex = job.indexOf("actions/attest-build-provenance@");
  const uploadIndex = job.indexOf("Upload Windows x64 release artifacts");
  assert.ok(stageIndex > 0 && stageIndex < verifyIndex, "the installer is staged and signature-verified before provenance");
  assert.ok(verifyIndex < attestIndex && attestIndex < uploadIndex, "the attestation follows the verified staged installer and precedes the upload");
  const attestStep = stepContaining(job, "Attest the Windows NSIS installer build provenance");
  assert.match(attestStep, new RegExp(`subject-path: dist/${stagedAsset.replace(/\./g, "\\.")}`));
  assert.doesNotMatch(attestStep, /continue-on-error|\|\|\s*true/, "the provenance attestation is a hard gate");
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

test("the shard weights include the Windows verification test files", () => {
  const weights = JSON.parse(read("scripts/node-test-weights.json"));
  assert.ok(Number.isInteger(weights["test-windows-ci.mjs"]) && weights["test-windows-ci.mjs"] >= 1);
  assert.ok(
    Number.isInteger(weights["test-hwp-windows-gui-smoke-fixture.mjs"]) &&
      weights["test-hwp-windows-gui-smoke-fixture.mjs"] >= 1,
  );
});

test("the Windows GUI smoke stays in the scheduled full gate and runs the WebView2 driver with lowered rights", () => {
  const job = jobNamed(ci, "verify-windows");
  const installStep = stepContaining(job, "Install the WebView2-matched Edge WebDriver");
  assert.match(installStep, /if: vars\.WINDOWS_SMOKE != 'off'/);
  assert.match(installStep, /run: \.\/scripts\/install-msedgedriver\.ps1/);

  const smokeStep = stepContaining(job, "Smoke test the desktop shell through the WebView2 driver");
  assert.match(smokeStep, /if: vars\.WINDOWS_SMOKE != 'off'/);
  assert.match(smokeStep, /run-windows-gui-smoke\.ps1/);
  assert.match(smokeStep, /-Node \(Get-Command node\)\.Source/);
  assert.match(smokeStep, /-App "target\/release\/ConsorsOffice\.exe"/);
  assert.match(smokeStep, /-Driver \$env:MSEDGEDRIVER_PATH/);
  assert.match(smokeStep, /-WebView2Version \$env:EO_WEBVIEW2_VERSION/);
  assert.match(smokeStep, /-CaptureDir "gui-smoke-captures"/);
  assert.match(job, /check-windows-webview2\.ps1[\s\S]*install-msedgedriver\.ps1/);

  const uploadStep = stepContaining(job, "Upload the Windows GUI smoke captures on failure");
  assert.match(uploadStep, /if: failure\(\) && steps\.windows-gui-smoke\.outcome == 'failure'/);
  assert.match(uploadStep, /name: consorsoffice-windows-gui-smoke-captures/);
  assert.match(uploadStep, /path: gui-smoke-captures/);

  const pushGate = read(".github/workflows/ci.yml");
  assert.doesNotMatch(pushGate, /install-msedgedriver|run-windows-gui-smoke|windows-gui-smoke\.mjs|msedgedriver/);
});

test("the msedgedriver installer reads the WebView2 version and checks the first three version parts", () => {
  const installer = read("scripts/install-msedgedriver.ps1");
  assert.match(installer, /F3017226-FE2A-4295-8BDF-00C3A9A7E4C5/);
  assert.match(installer, /GetValue\("pv"/);
  assert.match(installer, /https:\/\/[a-z.]+\/\$runtimeVersion\/edgedriver_win64\.zip/);
  assert.match(installer, /msedgedriver/);
  assert.match(installer, /Expand-Archive/);
  assert.match(installer, /& \$driver --version/);
  assert.match(installer, /first three parts must match/);
  assert.match(installer, /MSEDGEDRIVER_PATH=\$driver/);
  assert.match(installer, /EO_WEBVIEW2_VERSION=\$runtimeVersion/);
});

test("the Windows GUI smoke launcher drops privileges and propagates the spec exit code", () => {
  const runner = read("scripts/run-windows-gui-smoke.ps1");
  assert.match(runner, /runas\.exe/);
  assert.match(runner, /\/trustlevel:0x20000/);
  assert.match(runner, /EO_WINDOWS_GUI_SMOKE_LOWERED=1/);
  assert.match(runner, /--app "\$appPath" --driver "\$driverPath" --webview2-version "\$WebView2Version" --debug-port "\$debugPort"/);
  assert.match(runner, /--capture-dir "\$capturePath" --require-lowered/);
  assert.match(runner, /HKLM:\\Software\\Policies\\[^\\]+\\[^\\]+\\WebView2\\AdditionalBrowserArguments/);
  assert.match(runner, /HKLM:\\Software\\Policies\\[^\\]+\\[^\\]+\\WebView2\\UserDataFolder/);
  assert.match(runner, /finally\s*\{[\s\S]*Remove-ItemProperty/);
  assert.match(runner, /set "EO_WINDOWS_GUI_SMOKE_LOWERED=1"/);
  assert.match(runner, /> "\$exitFile" echo %ERRORLEVEL%/);
  assert.doesNotMatch(runner, /echo %ERRORLEVEL%>/, "cmd.exe parses 0>/1>/2> as stream redirection instead of writing the exit code");
  assert.match(runner, /if \(\$exitCode -ne 0\)/);

  const spec = read("scripts/windows-gui-smoke.mjs");
  assert.match(spec, /browserName: "webview2"/);
  assert.match(spec, /WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS/);
  assert.match(spec, /--remote-debugging-port=\$\{debugPort\}/);
  assert.match(spec, /spawn\(appPath,\s*\[fixturePath\]/);
  assert.match(spec, /"ms:edgeOptions": \{\s*debuggerAddress: `127\.0\.0\.1:\$\{debugPort\}`/);
  assert.match(spec, /#hwp-frame/);
  assert.match(spec, /#scroll-container canvas/);
  assert.match(spec, /textarea\[aria-label="문서 편집 입력"\]/);
  assert.match(spec, /#eo-quick-save/);
  assert.match(spec, /#menu-bar \.menu-item\[data-menu="file"\] \.menu-title/);
  assert.match(spec, /#menu-bar \.md-item\[data-shell-cmd="save"\]/);
  assert.match(spec, /열기 완료/);
  assert.match(spec, /문서 저장 완료/);
  assert.match(spec, /EO_WINDOWS_GUI_SMOKE_LOWERED/);
  assert.match(spec, /reopening the saved fixture through WebView2/);
  assert.match(spec, /fixtures\/real-corpus\/hwp\/hwp-005\.hwp/);
});

test("the Windows GUI smoke version guard compares the first three parts and rejects mismatches", () => {
  assert.equal(parseDriverVersion("Edge WebDriver 159.0.4402.78 (abc)"), "159.0.4402.78");
  assert.equal(parseDriverVersion("no version"), null);
  assert.equal(versionsCompatible("159.0.4402.78", "159.0.4402.72"), true);
  assert.equal(versionsCompatible("159.0.4401.78", "159.0.4402.72"), false);
  assert.equal(versionsCompatible("", "159.0.4402.72"), false);
});

test("the Windows GUI smoke pins a valid edit marker and tracked HWP fixture", () => {
  assert.match(EDIT_MARKER, /^[a-z0-9]+$/);
  assert.equal(fs.existsSync(DEFAULT_FIXTURE), true, "the fixture is tracked");
});

test("the Windows NSIS lifecycle hardening decision is recorded as PD-700", () => {
  const policy = read("docs/policy-decisions.md");
  const heading = "## PD-700: ";
  const start = policy.indexOf(heading);
  assert.ok(start >= 0, "PD-700 record exists");
  const rest = policy.slice(start + heading.length);
  const next = rest.search(/\n## PD-/);
  const section = next < 0 ? policy.slice(start) : policy.slice(start, start + heading.length + next);
  for (const token of [
    "PD-700",
    ".github/workflows/{ci-full,release,release-artifact-smoke}.yml",
    "scripts/smoke-windows-installer.ps1",
    "scripts/test-windows-ci.mjs",
    "artifacts/windows-installer-lifecycle",
    "consorsoffice-windows-installer-lifecycle-logs",
    "continue-on-error",
    "7z",
    "ci.yml",
    "호스팅",
  ]) {
    assert.ok(section.includes(token), `PD-700 mentions ${token}`);
  }
  const development = read("docs/DEVELOPMENT.md");
  assert.match(development, /PD-700/);
  assert.ok(development.includes("artifacts/windows-installer-lifecycle"));
});

test("the Windows GUI smoke is a hard gate in the full and release gates without soft failures", () => {
  const job = jobNamed(ci, "verify-windows");
  assert.doesNotMatch(job, /continue-on-error/, "verify-windows never soft-fails");
  assert.doesNotMatch(job, /\|\|\s*true\b/, "verify-windows never masks a failure with || true");

  const installStep = stepContaining(job, "Install the WebView2-matched Edge WebDriver");
  const smokeStep = stepContaining(job, "Smoke test the desktop shell through the WebView2 driver");
  const uploadStep = stepContaining(job, "Upload the Windows GUI smoke captures on failure");
  for (const [label, step] of [["install", installStep], ["smoke", smokeStep], ["upload", uploadStep]]) {
    assert.doesNotMatch(step, /continue-on-error/, `${label} step has no continue-on-error`);
    assert.doesNotMatch(step, /\|\|\s*true\b/, `${label} step does not mask failures`);
  }
  assert.match(smokeStep, /^\s+timeout-minutes:\s+10\s*$/m);
  assert.match(uploadStep, /if-no-files-found: error/, "a missing failure capture fails the upload step");
  assert.match(uploadStep, /retention-days:\s*7/);

  const notify = jobNamed(ci, "notify-failure");
  assert.match(notify, /^\s+- verify-windows\s*$/m, "failure notification waits for verify-windows");
  assert.match(notify, /contains\(needs\.\*\.result, 'failure'\)/);

  const fullGate = jobNamed(release, "full-gate");
  assert.match(fullGate, /uses: \.\/\.github\/workflows\/ci-full\.yml/);
  assert.match(fullGate, /expected_sha: \$\{\{\s*github\.sha\s*\}\}/);
  for (const name of ["release-macos", "build-windows-release", "build-linux-release"]) {
    assert.match(jobNamed(release, name), /needs: \[[^\]]*full-gate[^\]]*\]/, `${name} waits for the full gate`);
  }
});

test("the Windows GUI smoke writes failure diagnostics for preflight, launcher and watchdog failures", async () => {
  const runner = read("scripts/run-windows-gui-smoke.ps1");
  assert.match(runner, /function Save-RunDiagnostics/);
  assert.match(runner, /Save-RunDiagnostics -Reason "launcher-exit"/);
  assert.match(runner, /Save-RunDiagnostics -Reason "timeout"/);
  assert.match(runner, /Save-RunDiagnostics -Reason "invalid-exit-code"/);
  assert.match(runner, /Save-RunDiagnostics -Reason "spec-exit"/);
  assert.match(runner, /windows-gui-smoke-output\.log/);
  assert.match(runner, /windows-gui-smoke-launcher\.json/);

  const spec = read("scripts/windows-gui-smoke.mjs");
  assert.match(spec, /export const FAILURE_JSON_NAME = "windows-gui-smoke-failure\.json"/);
  assert.match(spec, /export const FAILURE_PNG_NAME = "windows-gui-smoke-failure\.png"/);
  assert.match(spec, /let currentRun = null;/);
  assert.match(spec, /if \(state\) await captureFailure\(state\.getSession\(\), state\.options, error\)/);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "eo-windows-gui-smoke-test-"));
  const loweredDir = fs.mkdtempSync(path.join(os.tmpdir(), "eo-windows-gui-smoke-lowered-"));
  try {
    await assert.rejects(
      run({
        app: path.join(dir, "missing-consorsoffice.exe"),
        driver: path.join(dir, "missing-msedgedriver.exe"),
        webview2Version: "159.0.4402.72",
        fixture: DEFAULT_FIXTURE,
        captureDir: dir,
        requireLowered: false,
      }),
      /app binary not found/,
    );
    const failure = JSON.parse(fs.readFileSync(path.join(dir, FAILURE_JSON_NAME), "utf8"));
    assert.match(failure.error, /app binary not found/);
    assert.equal(failure.state, null);
    assert.equal(failure.webview2Version, "159.0.4402.72");
    assert.equal(failure.fixture, DEFAULT_FIXTURE);

    await assert.rejects(
      run({
        app: DEFAULT_FIXTURE,
        driver: DEFAULT_FIXTURE,
        webview2Version: "159.0.4402.72",
        fixture: DEFAULT_FIXTURE,
        captureDir: loweredDir,
        requireLowered: true,
      }),
      /restricted-token launcher/,
    );
    const lowered = JSON.parse(fs.readFileSync(path.join(loweredDir, FAILURE_JSON_NAME), "utf8"));
    assert.match(lowered.error, /restricted-token launcher/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(loweredDir, { recursive: true, force: true });
  }
});

test("the Windows full-gate feature wiring pins embed-hwp-studio arguments and the embedded CLI artifact", () => {
  const appManifest = read("crates/consorsoffice-app/Cargo.toml");
  const features = appManifest.slice(appManifest.indexOf("[features]"), appManifest.indexOf("[dependencies]"));
  assert.match(features, /^default = \["embed-webui", "bench"\]$/m);
  assert.match(features, /^embed-webui = \[\]$/m);
  assert.match(features, /^embed-hwp-studio = \["embed-webui"\]$/m);
  assert.match(features, /^bench = \["consorsoffice-formats\/bench"\]$/m);

  const desktopManifest = read("crates/consorsoffice-desktop/Cargo.toml");
  assert.match(
    desktopManifest,
    /^consorsoffice-app = \{ path = "\.\.\/consorsoffice-app", default-features = false \}$/m,
    "the desktop shell keeps the app feature flags off",
  );
  const buildRs = read("crates/consorsoffice-app/build.rs");
  assert.match(buildRs, /CARGO_FEATURE_EMBED_HWP_STUDIO/);
  assert.match(buildRs, /feature `embed-hwp-studio` needs the generated editor bundle/);

  const verifyWindows = jobNamed(ci, "verify-windows");
  const bundleName = "Build the hwp-studio editor bundle (npm ci --ignore-scripts, vite build, static checks)";
  const featureName = "Engine self-test and bundle serving with the editor embedded in the CLI binary";
  const artifactName = "Assert the feature-built CLI embeds the editor bundle";
  const serveName = "Smoke test Windows x64 --serve loopback WebUI and CSP header";
  assert.ok(verifyWindows.indexOf(bundleName) > 0, "verify-windows builds the editor bundle");
  assert.ok(verifyWindows.indexOf(bundleName) < verifyWindows.indexOf(featureName), "the bundle is built before the feature build");

  const defaultSelfTest = stepContaining(verifyWindows, "Run Rust engine self-test (Windows)");
  assert.match(defaultSelfTest, /^\s{8}run: cargo run -p consorsoffice-app -- --self-test$/m);
  assert.doesNotMatch(defaultSelfTest, /--features/, "the default self-test stays feature-free");

  const featureStep = stepContaining(verifyWindows, featureName);
  assert.match(
    featureStep,
    /^\s{8}run: \|\n\s{10}cargo test -p consorsoffice-app --features embed-hwp-studio\n\s{10}cargo run -p consorsoffice-app --features embed-hwp-studio -- --self-test$/m,
  );
  assert.doesNotMatch(featureStep, /continue-on-error|\|\|\s*true|^\s*if:/m);

  const artifactStep = stepContaining(verifyWindows, artifactName);
  assert.match(artifactStep, /^\s{8}timeout-minutes: 2$/m);
  assert.match(artifactStep, /^\s{8}shell: bash$/m);
  assert.match(artifactStep, /test -f target\/debug\/consorsoffice-app\.exe/);
  assert.match(artifactStep, /grep -aqF "asset-manifest\.json" target\/debug\/consorsoffice-app\.exe/);
  assert.match(artifactStep, /exit 1/);
  assert.doesNotMatch(artifactStep, /continue-on-error|\|\|\s*true/);
  assert.ok(verifyWindows.indexOf(artifactName) > verifyWindows.indexOf(featureName), "the CLI artifact is asserted after the feature build");
  assert.ok(verifyWindows.indexOf(serveName) > verifyWindows.indexOf(artifactName), "the artifact assert runs before the --serve smoke");
  const serveStep = stepContaining(verifyWindows, serveName);
  assert.match(serveStep, /Start-Process -FilePath "target\/debug\/consorsoffice-app\.exe" -ArgumentList @\("--serve", "18787"\)/);

  const hwpBundle = read("crates/consorsoffice-app/src/hwp_bundle.rs");
  const integrityAt = hwpBundle.indexOf("pub fn embedded_integrity_error() -> Option<String>");
  assert.ok(integrityAt > 0);
  const cfgAt = hwpBundle.lastIndexOf('#[cfg(feature = "embed-hwp-studio")]', integrityAt);
  assert.ok(cfgAt > 0 && cfgAt < integrityAt);
  const gatedBlock = hwpBundle.slice(cfgAt, hwpBundle.indexOf('#[cfg(not(feature = "embed-hwp-studio"))]', cfgAt));
  assert.match(gatedBlock, /"asset-manifest\.json"/, "the artifact marker is compiled only when embed-hwp-studio is enabled");
});

test("the Windows workflow matrix keeps feature builds on the full and release jobs", () => {
  const rustWindows = jobNamed(ci, "rust-windows");
  assert.ok(rustWindows.indexOf("Build the hwp-studio editor bundle") > 0);
  assert.ok(
    rustWindows.indexOf("Build the hwp-studio editor bundle") < rustWindows.indexOf("cargo check --workspace --all-targets"),
    "rust-windows builds the bundle before the workspace check",
  );
  assert.ok(
    rustWindows.indexOf("Build the hwp-studio editor bundle") < rustWindows.indexOf("cargo test --workspace"),
    "rust-windows builds the bundle before the workspace tests",
  );
  assert.doesNotMatch(rustWindows, /--features embed-hwp-studio/, "the full-gate Windows feature build runs in verify-windows");

  const verifyWindows = jobNamed(ci, "verify-windows");
  assert.match(verifyWindows, /--features embed-hwp-studio/);

  const releaseJob = jobNamed(release, "build-windows-release");
  const prepareStep = stepContaining(releaseJob, "Run the shared release gates and prepare the editor bundle");
  assert.match(prepareStep, /uses: \.\/\.github\/actions\/prepare-desktop-build/);
  const prepareAction = read(".github/actions/prepare-desktop-build/action.yml");
  const bundleIndex = prepareAction.indexOf("node scripts/build-hwp-studio.mjs");
  assert.ok(bundleIndex > 0);
  assert.ok(bundleIndex < prepareAction.indexOf("cargo test --workspace --locked"));
  assert.ok(bundleIndex < prepareAction.indexOf("cargo run --locked -p consorsoffice-app -- --self-test"));
  assert.doesNotMatch(releaseJob, /--features embed-hwp-studio/);
  assert.doesNotMatch(prepareAction, /--features embed-hwp-studio/);
  const buildStep = stepContaining(releaseJob, "Build ConsorsOffice desktop shell and the signed NSIS installer");
  assert.doesNotMatch(buildStep, /--features embed-hwp-studio/, "the Windows desktop build uses the default-features = false app dependency");
  const embedIndex = releaseJob.indexOf("Verify the executable embeds the PDF export face (NotoSansKR-Regular.woff2)");
  assert.ok(releaseJob.indexOf("Build ConsorsOffice desktop shell") < embedIndex);
  assert.ok(embedIndex < releaseJob.indexOf("Upload Windows x64 release artifacts"));
  const embedStep = stepContaining(releaseJob, "Verify the executable embeds the PDF export face (NotoSansKR-Regular.woff2)");
  assert.match(embedStep, /grep -aqF "\/hwp-studio\/fonts\/NotoSansKR-Regular\.woff2" target\/release\/ConsorsOffice\.exe/);
  assert.match(embedStep, /exit 1/);
  assert.doesNotMatch(embedStep, /continue-on-error|\|\|\s*true/);

  const probeWindows = jobNamed(sizeProbe, "probe-windows");
  assert.ok(
    probeWindows.indexOf("Build the hwp-studio editor bundle") < probeWindows.indexOf("cargo build --release --locked -p consorsoffice-desktop"),
    "the Windows size probe builds the bundle before the desktop shell",
  );
  assert.doesNotMatch(probeWindows, /--features embed-hwp-studio/);

  for (const jobName of ["windows-artifact-smoke", "windows-updater-verify"]) {
    const publishedJob = jobNamed(artifactSmoke, jobName);
    assert.doesNotMatch(
      publishedJob,
      /\bcargo\b|build-hwp-studio\.mjs|--features/,
      `${jobName} consumes published release artifacts only`,
    );
  }
});

test("PD-706 records the Windows GUI smoke decision and embedded WebDriver skip", () => {
  const policy = read("docs/policy-decisions.md");
  assert.equal([...policy.matchAll(/^## PD-706:/gm)].length, 1, "PD-706 exists once");
  const start = policy.indexOf("## PD-706:");
  const rest = policy.slice(start + 1);
  const next = rest.search(/\n## /);
  const section = next < 0 ? policy.slice(start) : policy.slice(start, start + 1 + next);
  assert.match(section, /\*\*Status\*\* Implemented/);
  for (const token of [
    "embedded WebDriver",
    "msedgedriver",
    "WebView2",
    "runas",
    "/trustlevel:0x20000",
    "continue-on-error",
    "|| true",
    "if-no-files-found: error",
    "windows-gui-smoke-failure.json",
    "windows-gui-smoke-launcher.json",
    "release.yml",
    "full-gate",
    "scripts/test-windows-ci.mjs",
    "실기기 미확인",
    "**Revisit when**",
  ]) {
    assert.ok(section.includes(token), `PD-706 records ${token}`);
  }
});

const PS_SCOPE_PREFIXES = new Set(["env", "script", "global", "local", "private", "using"]);

test("PowerShell scripts avoid unbraced $var: syntax outside valid scope prefixes", () => {
  const scriptsDir = path.join(REPO, "scripts");
  const psFiles = fs
    .readdirSync(scriptsDir)
    .filter((name) => name.endsWith(".ps1"))
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  assert.ok(psFiles.length >= 5, `expected at least 5 PowerShell scripts under scripts/, found ${psFiles.length}`);

  const violations = [];
  for (const name of psFiles) {
    const lines = read(`scripts/${name}`).split(/\r?\n/);
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      if (/^\s*#/.test(line)) continue;
      for (const match of line.matchAll(/(?<!`)\$([A-Za-z_][A-Za-z0-9_]*):([^\s"']?)/g)) {
        const [, ident, nextChar] = match;
        const allowedPrefix = PS_SCOPE_PREFIXES.has(ident.toLowerCase());
        const validMember = /^[A-Za-z0-9_{]$/.test(nextChar);
        if (!allowedPrefix || !validMember) {
          violations.push(`scripts/${name}:${i + 1}: unbraced $${ident}:`);
        }
      }
    }
  }
  assert.deepEqual(violations, []);
  assert.match(read("scripts/install-msedgedriver.ps1"), /\$\{runtimeVersion\}:/);
});

test("Windows smoke and hwp-studio harness wire native Rust HWP IPC and clean teardown", () => {
  const harness = read("scripts/hwp-studio-harness.mjs");
  assert.match(harness, /reason === 'shell_hwp_rpc'/);
  assert.match(harness, /\/api\/hwp-rpc/);
  assert.match(harness, /call\('hwpSessionReply'/);
  assert.match(harness, /findNativeHwpApp\(\)/);
  assert.match(harness, /await stopChildProcess\(engineProc, \{ timeoutMs: 2500, processGroup: true \}\)/);
  assert.match(harness, /await closeNativeHwpEngine\(\)/);

  const winSmoke = read("scripts/windows-gui-smoke.mjs");
  assert.match(winSmoke, /await closeNativeHwpEngine\(\)/);
});
