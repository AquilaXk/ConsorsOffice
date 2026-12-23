import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { byCodeUnits, entitlements } from "./quicklook-config.mjs";
import { MACOS_MIN_SYSTEM_VERSION } from "./desktop-file-associations.mjs";
import { checkAppInfo, lipoVerifyArchArgs, trueEntitlementKeys } from "./verify-macos-bundle.mjs";
import { lipoArchsArgs } from "./verify-quicklook-bundle.mjs";
import { COMMAND_TIMEOUTS, capture, failureOf } from "./verify-quicklook-runtime.mjs";

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const sorted = (values) => [...values].sort(byCodeUnits);

test("entitlement parsing reads the plist file and the codesign text form", () => {
  const expected = ["com.apple.security.app-sandbox", "com.apple.security.files.user-selected.read-only"];
  assert.deepEqual(sorted(trueEntitlementKeys(readFileSync(entitlements, "utf8"))), sorted(expected));
  const text = [
    "Executable=/tmp/Example.app/Contents/MacOS/Example",
    "[Dict]",
    "\t[Key] com.apple.security.app-sandbox",
    "\t[Value]",
    "\t\t[Bool] true",
    "\t[Key] com.apple.security.files.user-selected.read-only",
    "\t[Value]",
    "\t\t[Bool] true",
    "\t[Key] com.apple.security.network.client",
    "\t[Value]",
    "\t\t[Bool] false",
  ].join("\n");
  assert.deepEqual(sorted(trueEntitlementKeys(text)), sorted(expected));
});

test("lipo checks take the input file first and verify one architecture per invocation", () => {
  const executable = "/Applications/ConsorsOffice.app/Contents/MacOS/ConsorsOffice";
  assert.deepEqual(lipoVerifyArchArgs(executable, "arm64"), [executable, "-verify_arch", "arm64"]);
  assert.deepEqual(lipoVerifyArchArgs(executable, "x86_64"), [executable, "-verify_arch", "x86_64"]);
  assert.deepEqual(lipoArchsArgs(executable), [executable, "-archs"]);
});

test("the macOS bundle verifier checks every Info.plist document type against the desktop bundle config (PD-661)", () => {
  const script = read("scripts/verify-macos-bundle.mjs");
  assert.match(script, /import \{ checkMacInfoPlist \} from "\.\/desktop-file-associations\.mjs"/);
  assert.match(script, /crates\/consorsoffice-desktop\/tauri\.conf\.json/);
  assert.match(script, /plutil", \["-convert", "json", "-o", "-", path\]/);
  assert.match(script, /checkMacInfoPlist\(readPlistJson\(infoPlist\), conf\)/);
  assert.match(script, /Contents\/Info\.plist/);
});

test("the release bundle check reads the app's minimum system version from Info.plist", () => {
  assert.equal(MACOS_MIN_SYSTEM_VERSION, "11.0");
  assert.deepEqual(checkAppInfo({ LSMinimumSystemVersion: "11.0" }), []);
  assert.match(checkAppInfo({ LSMinimumSystemVersion: "12.0" }).join("\n"), /LSMinimumSystemVersion is "12\.0", expected "11\.0"/);
  assert.match(checkAppInfo({}).join("\n"), /LSMinimumSystemVersion is undefined/);
  const script = read("scripts/verify-macos-bundle.mjs");
  assert.match(script, /capture\("plutil", \["-convert", "json", "-o", "-", infoPath\]\)/);
  assert.match(script, /checkAppInfo\(JSON\.parse\(plist\.stdout\)\)/);
});

test("the Quick Look runtime check uses qlmanage thumbnails, never the hanging preview mode", () => {
  const script = read("scripts/verify-quicklook-runtime.mjs");
  assert.match(script, /qlArgs = \["-t", "-s", "256", "-o", outdir/);
  assert.doesNotMatch(script, /"qlmanage"[^\n]*"-p"|qlArgs[^\n]*-p/);
  assert.doesNotMatch(script, /commandExists|timeoutCommand|\["timeout", "gtimeout"\]/, "command bounds live inside Node, not external timeout tools");
  assert.match(script, /timeout: timeoutMs/);
  assert.match(script, /killSignal: "SIGKILL"/);
  assert.match(script, /timed out after \$\{result\.timeoutMs\}ms/);
  assert.match(script, /"pluginkit", \["-a", appex\], COMMAND_TIMEOUTS\.pluginkit/);
  assert.match(script, /"pluginkit", \["-m", "-v"\], COMMAND_TIMEOUTS\.pluginkit/);
  assert.match(script, /capture\("codesign", \["--verify", "--strict", appex\], COMMAND_TIMEOUTS\.codesign\)/);
  assert.match(script, /capture\("qlmanage", qlArgs, COMMAND_TIMEOUTS\.qlmanage\)/);
  assert.match(script, /--allow-runtime-unavailable/);
  for (const [name, ms] of Object.entries(COMMAND_TIMEOUTS)) {
    assert.ok(Number.isInteger(ms) && ms > 0, `${name} timeout is a positive integer`);
  }
});

test("bounded command capture kills a hanging child and reports a clear timeout", () => {
  const timedOut = capture(process.execPath, ["-e", "setTimeout(() => {}, 10000)"], 100);
  assert.equal(timedOut.timedOut, true);
  assert.equal(timedOut.status, null);
  assert.equal(failureOf("sample command", timedOut), "sample command timed out after 100ms");

  const ok = capture(process.execPath, ["-e", "process.stdout.write('ok')"], COMMAND_TIMEOUTS.codesign);
  assert.equal(ok.timedOut, false);
  assert.equal(ok.status, 0);
  assert.equal(ok.stdout, "ok");
  assert.equal(ok.error, null);
});

// PD-094, PD-143, PD-658: macOS signing stays held on the ad-hoc identity. These contracts pin what is
// ready (identity slots, Quick Look codesign, signature/entitlement checks) and what is still missing
// (certificate import, notarization variables, Developer ID/notarization/stapling/Gatekeeper gates) so a
// future turn-on updates the workflow, verifier and documentation together instead of only adding secrets.
test("macOS builds stay on the ad-hoc signature and no notarization credentials are wired yet", () => {
  const release = read(".github/workflows/release.yml");
  const ciFull = read(".github/workflows/ci-full.yml");
  const releaseMacos = release.slice(release.indexOf("  release-macos:"), release.indexOf("  build-windows-release:"));
  for (const [name, text] of [["release-macos", releaseMacos], ["ci-full.yml", ciFull]]) {
    const identityLines = text.split("\n").filter((line) => /^\s+APPLE_SIGNING_IDENTITY:\s+\$\{\{/.test(line));
    assert.ok(identityLines.length > 0, `${name} passes the signing identity to its macOS steps`);
    for (const line of identityLines) {
      assert.match(line, /secrets\.APPLE_SIGNING_IDENTITY \|\| '-' \}\}/, `${name} falls back to the ad-hoc identity "-"`);
    }
    for (const secret of ["APPLE_ID", "APPLE_PASSWORD", "APPLE_TEAM_ID"]) {
      assert.doesNotMatch(text, new RegExp(`^\\s+${secret}:`, "m"), `${name} passes no ${secret} yet (PD-658)`);
    }
    assert.doesNotMatch(text, /\bsecurity\s+(?:create-keychain|import|find-identity)\b/, `${name} has no certificate import or preflight yet (PD-658)`);
  }
  assert.match(ciFull, /workflow_call:[\s\S]*?secrets:\n\s+SONAR_TOKEN:\n\s+required: false\n\s+APPLE_SIGNING_IDENTITY:\n\s+required: false\n\s+CI_ALERT_WEBHOOK_URL:/);
  const conf = JSON.parse(read("crates/consorsoffice-desktop/tauri.conf.json"));
  assert.equal("signingIdentity" in conf.bundle.macOS, false, "the signing identity stays out of the committed config");
  const quicklookBuild = read("scripts/build-quicklook-macos.mjs");
  assert.match(quicklookBuild, /process\.env\.APPLE_SIGNING_IDENTITY \|\| "-"/);
  assert.match(quicklookBuild, /identity === "-" \? \["--timestamp=none"\] : \["--timestamp"\]/);
  assert.match(quicklookBuild, /"--options", "runtime", "--entitlements", entitlements/);
  const readme = read("README.md");
  assert.match(readme, /Apple Developer ID로 서명·공증하지 않아/);
  assert.match(readme, /xattr -dr com\.apple\.quarantine/);
});

test("the macOS verifiers do not yet enforce Developer ID authority, notarization or Gatekeeper acceptance", () => {
  const bundleVerifier = read("scripts/verify-macos-bundle.mjs");
  const quicklookVerifier = read("scripts/verify-quicklook-bundle.mjs");
  for (const [name, text] of [["verify-macos-bundle.mjs", bundleVerifier], ["verify-quicklook-bundle.mjs", quicklookVerifier]]) {
    assert.doesNotMatch(text, /\b(?:stapler|spctl)\b/, `${name} has no notarization ticket or Gatekeeper gate yet (PD-658)`);
    assert.doesNotMatch(text, /TeamIdentifier|Authority=/, `${name} does not assert Developer ID authority or Team ID yet (PD-658)`);
  }
  assert.match(bundleVerifier, /codesign", \["--verify", "--deep", "--strict", app\]/);
  assert.match(quicklookVerifier, /codesign", \["--verify", "--strict", appex\]/);
});

test("the signing hold and the missing confirmed steps are recorded in the policy and developer docs", () => {
  const release = read(".github/workflows/release.yml");
  assert.match(release, /Signing and notarization stay held \(PD-658\)/);
  const policy = read("docs/policy-decisions.md");
  const at = policy.indexOf("## PD-658:");
  assert.ok(at > 0, "PD-658 is recorded in the policy decisions");
  assert.ok(policy.indexOf("## PD-658:") === policy.lastIndexOf("## PD-658:"), "PD-658 is unique");
  const section = policy.slice(at);
  for (const token of [
    "PD-143",
    "APPLE_SIGNING_IDENTITY",
    "APPLE_ID",
    "APPLE_PASSWORD",
    "APPLE_TEAM_ID",
    "security find-identity",
    "stapler",
    "spctl",
    "Quick Look",
    "publish=false",
  ]) {
    assert.ok(section.includes(token), `PD-658 names ${token}`);
  }
  const development = read("docs/DEVELOPMENT.md");
  assert.match(development, /시크릿만 추가해 켤 수 있는 상태가 아닙니다/);
  for (const token of ["security find-identity", "stapler", "spctl", "PD-658"]) {
    assert.ok(development.includes(token), `DEVELOPMENT names ${token}`);
  }
  assert.match(read("docs/architecture.md"), /인증서 주입·공증 변수 전달·Developer ID\/notarization\/stapling\/Gatekeeper 검증 게이트는 아직 없습니다\(PD-658\)/);
});
