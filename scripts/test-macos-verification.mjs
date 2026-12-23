import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { EXTENSIONS, byCodeUnits, entitlements } from "./quicklook-config.mjs";
import { MACOS_MIN_SYSTEM_VERSION } from "./desktop-file-associations.mjs";
import { checkAppInfo, lipoVerifyArchArgs, trueEntitlementKeys } from "./verify-macos-bundle.mjs";
import { lipoArchsArgs } from "./verify-quicklook-bundle.mjs";
import {
  COMMAND_TIMEOUTS, PLUG_INS_DIR_FLAG, RUNTIME_FLAG, capture, checkAppexes, checkFixtures, evaluateGate, failureOf,
  parseRuntimeArgs, plugInsDirectoryOf,
} from "./verify-quicklook-runtime.mjs";

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const sorted = (values) => [...values].sort(byCodeUnits);

function commandResult(overrides = {}) {
  return {
    command: "fake",
    timeoutMs: 1,
    status: 0,
    signal: null,
    stdout: "",
    stderr: "",
    timedOut: false,
    error: null,
    ...overrides,
  };
}

function stagedPlugInsDir(appexNames = EXTENSIONS.map((ext) => ext.appexName)) {
  const dir = mkdtempSync(join(tmpdir(), "quicklook-gate-"));
  for (const name of appexNames) mkdirSync(join(dir, name, "Contents/MacOS"), { recursive: true });
  return dir;
}

function appexRunner({ codesignStatus = 0, addStatus = 0, listedStatus = 0, listing } = {}) {
  const fullListing = listing ?? EXTENSIONS.map((ext) => ext.bundleId).join("\n");
  const calls = [];
  const run = (command, args) => {
    calls.push([command, ...args]);
    if (command === "codesign") {
      return codesignStatus === 0 ? commandResult() : commandResult({ status: codesignStatus, stderr: "invalid signature" });
    }
    if (command === "pluginkit" && args[0] === "-a") {
      return addStatus === 0 ? commandResult() : commandResult({ status: addStatus, stderr: "registration failed" });
    }
    if (command === "pluginkit" && args[0] === "-m") {
      return listedStatus === 0 ? commandResult({ stdout: fullListing }) : commandResult({ status: listedStatus, stderr: "list failed" });
    }
    throw new Error(`unexpected command ${command} ${args.join(" ")}`);
  };
  return { run, calls };
}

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
  assert.match(script, /(?:capture|run)\("codesign", \["--verify", "--strict", appex\], COMMAND_TIMEOUTS\.codesign\)/);
  assert.match(script, /(?:capture|run)\("qlmanage", qlArgs, COMMAND_TIMEOUTS\.qlmanage\)/);
  assert.match(script, /--allow-runtime-unavailable/);
  assert.match(script, /--plug-ins-dir/);
  assert.doesNotMatch(script, /TeamIdentifier|Authority=/, "ad-hoc signatures stay valid; no Developer ID authority check");
  for (const [name, ms] of Object.entries(COMMAND_TIMEOUTS)) {
    assert.ok(Number.isInteger(ms) && ms > 0, `${name} timeout is a positive integer`);
  }
});

test("runtime arguments support an app bundle and a staged PlugIns directory", () => {
  assert.deepEqual(parseRuntimeArgs(["target/ConsorsOffice.app", "a.hwp", RUNTIME_FLAG]), {
    app: "target/ConsorsOffice.app",
    plugInsDir: null,
    fixtures: ["a.hwp"],
    allowRuntimeUnavailable: true,
  });
  assert.deepEqual(parseRuntimeArgs([PLUG_INS_DIR_FLAG, "target/quicklook/PlugIns", "a.hwp", "b.hwpx"]), {
    app: null,
    plugInsDir: "target/quicklook/PlugIns",
    fixtures: ["a.hwp", "b.hwpx"],
    allowRuntimeUnavailable: false,
  });
  assert.deepEqual(parseRuntimeArgs([`${PLUG_INS_DIR_FLAG}=target/quicklook/PlugIns`, "a.hwp"]), {
    app: null,
    plugInsDir: "target/quicklook/PlugIns",
    fixtures: ["a.hwp"],
    allowRuntimeUnavailable: false,
  });
  assert.throws(() => parseRuntimeArgs([PLUG_INS_DIR_FLAG]), /needs a directory/);
  assert.throws(() => parseRuntimeArgs([PLUG_INS_DIR_FLAG, "a", PLUG_INS_DIR_FLAG, "b"]), /only once/);
  assert.equal(plugInsDirectoryOf({ app: "target/ConsorsOffice.app", plugInsDir: null }), resolve("target/ConsorsOffice.app/Contents/PlugIns"));
  assert.equal(plugInsDirectoryOf({ app: null, plugInsDir: "target/quicklook/PlugIns" }), resolve("target/quicklook/PlugIns"));
});

test("the hard gate fails on a missing extension directory or a codesign failure", () => {
  const partial = stagedPlugInsDir([EXTENSIONS[1].appexName]);
  try {
    const missing = checkAppexes(partial, appexRunner().run);
    assert.ok(missing.hardProblems.some((problem) => problem.includes(EXTENSIONS[0].appexName) && problem.includes("missing")));
    assert.ok(evaluateGate(missing).problems.length > 0);
  } finally {
    rmSync(partial, { recursive: true, force: true });
  }

  const full = stagedPlugInsDir();
  try {
    const badSignature = checkAppexes(full, appexRunner({ codesignStatus: 1 }).run);
    assert.equal(badSignature.hardProblems.length, EXTENSIONS.length);
    assert.ok(badSignature.hardProblems.every((problem) => /codesign --verify --strict failed/.test(problem)));
    assert.ok(evaluateGate(badSignature).problems.length > 0, "hard problems still fail in report-only mode");
    assert.ok(evaluateGate({ ...badSignature, allowRuntimeUnavailable: true }).problems.length > 0);
  } finally {
    rmSync(full, { recursive: true, force: true });
  }
});

test("the hard gate fails when pluginkit registration fails or omits a bundle identifier", () => {
  const dir = stagedPlugInsDir();
  try {
    const addFailed = checkAppexes(dir, appexRunner({ addStatus: 1 }).run);
    assert.equal(addFailed.hardProblems.length, 0);
    assert.equal(addFailed.runtimeProblems.length, EXTENSIONS.length);
    assert.equal(evaluateGate(addFailed).problems.length, EXTENSIONS.length);
    assert.deepEqual(evaluateGate({ ...addFailed, allowRuntimeUnavailable: true }).problems, []);

    const onlyFirst = appexRunner({ listing: `${EXTENSIONS[0].bundleId}\n` }).run;
    const unregistered = checkAppexes(dir, onlyFirst);
    assert.equal(unregistered.runtimeProblems.length, 1);
    assert.match(unregistered.runtimeProblems[0], new RegExp(EXTENSIONS[1].bundleId));
    assert.equal(evaluateGate(unregistered).problems.length, 1);

    const listFailed = checkAppexes(dir, appexRunner({ listedStatus: 1 }).run);
    assert.equal(listFailed.runtimeProblems.length, 1);
    assert.match(listFailed.runtimeProblems[0], /pluginkit -m -v failed/);
    assert.equal(evaluateGate(listFailed).problems.length, 1);

    const longListing = `${"x".repeat(5000)}\n${EXTENSIONS.map((ext) => ext.bundleId).join("\n")}`;
    const foundLate = checkAppexes(dir, appexRunner({ listing: longListing }).run);
    assert.deepEqual(foundLate.runtimeProblems, [], "bundle identifiers beyond the 4000-char log excerpt still count");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the hard gate fails when qlmanage renders no valid PNG or times out", () => {
  const dir = mkdtempSync(join(tmpdir(), "quicklook-fixture-"));
  const fixture = join(dir, "sample.hwp");
  writeFileSync(fixture, "sample");
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from([0x00, 0x01])]);
  const renderer = (writeFile) => {
    const calls = [];
    const run = (command, args) => {
      calls.push([command, ...args]);
      assert.equal(command, "qlmanage");
      assert.equal(args[0], "-t");
      assert.equal(args.includes("-p"), false, "preview mode is forbidden");
      if (writeFile) writeFile(join(args[args.indexOf("-o") + 1], "sample.hwp.png"));
      return commandResult();
    };
    return { run, calls };
  };
  try {
    const ok = checkFixtures([fixture], renderer((path) => writeFileSync(path, png)).run);
    assert.deepEqual(ok, { hardProblems: [], runtimeProblems: [] });

    const empty = checkFixtures([fixture], renderer().run);
    assert.match(empty.runtimeProblems.join("\n"), /produced no non-empty PNG/);
    assert.equal(evaluateGate(empty).problems.length, 1);

    const corrupt = checkFixtures([fixture], renderer((path) => writeFileSync(path, "not a png")).run);
    assert.match(corrupt.runtimeProblems.join("\n"), /produced no non-empty PNG/);
    assert.equal(evaluateGate(corrupt).problems.length, 1);

    const timedOut = checkFixtures([fixture], () => commandResult({
      status: null,
      timedOut: true,
      timeoutMs: COMMAND_TIMEOUTS.qlmanage,
    })).runtimeProblems.join("\n");
    assert.match(timedOut, /timed out after 45000ms/);
    assert.equal(evaluateGate({ runtimeProblems: [timedOut] }).problems.length, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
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

test("the verify-quicklook runtime hard gate decision is recorded (PD-682)", () => {
  const policy = read("docs/policy-decisions.md");
  const at = policy.indexOf("## PD-682:");
  assert.ok(at > 0, "PD-682 is recorded in the policy decisions");
  assert.equal(policy.indexOf("## PD-682:"), policy.lastIndexOf("## PD-682:"), "PD-682 is unique");
  const section = policy.slice(at);
  for (const token of [
    "verify-quicklook",
    "verify-quicklook-runtime.mjs",
    "--plug-ins-dir",
    "pluginkit",
    "qlmanage -t",
    "qlmanage -p",
    "ad-hoc",
    "field-01.hwp",
    "form-002.hwpx",
    "ci-full.yml",
    "미확인",
  ]) {
    assert.ok(section.includes(token), `PD-682 names ${token}`);
  }
  assert.match(read("docs/DEVELOPMENT.md"), /verify-quicklook-runtime\.mjs --plug-ins-dir target\/quicklook\/PlugIns/);
});
