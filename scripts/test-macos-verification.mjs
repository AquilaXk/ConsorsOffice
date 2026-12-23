import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { EXTENSIONS, MIN_MACOS, byCodeUnits, entitlements } from "./quicklook-config.mjs";
import { MACOS_MIN_SYSTEM_VERSION } from "./desktop-file-associations.mjs";
import {
  checkApp,
  checkAppInfo,
  checkDmg,
  lipoVerifyArchArgs,
  runCli as runBundleCli,
  trueEntitlementKeys,
  verifyMacosBundle,
} from "./verify-macos-bundle.mjs";
import {
  lipoArchsArgs,
  runCli as runQuicklookCli,
  verifyApp as verifyQuicklookApp,
  verifyPlugIns,
} from "./verify-quicklook-bundle.mjs";
import { COMMAND_TIMEOUTS, capture, failureOf } from "./verify-quicklook-runtime.mjs";

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const sorted = (values) => [...values].sort(byCodeUnits);
const EXTENSION_ENTITLEMENTS_XML = readFileSync(entitlements, "utf8");
const BUNDLE_CONF = { bundle: { macOS: { minimumSystemVersion: MACOS_MIN_SYSTEM_VERSION }, fileAssociations: [] } };
const APP_INFO_JSON = JSON.stringify({
  LSMinimumSystemVersion: MACOS_MIN_SYSTEM_VERSION,
  CFBundleShortVersionString: "1.0.0",
  CFBundleVersion: "1.0.0",
  CFBundleDocumentTypes: [],
  UTExportedTypeDeclarations: [],
});

const ok = (overrides = {}) => ({ status: 0, stdout: "", stderr: "", ...overrides });

function makeTestApp(t) {
  const root = mkdtempSync(join(tmpdir(), "macos-bundle-test-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const app = join(root, "ConsorsOffice.app");
  mkdirSync(join(app, "Contents/MacOS"), { recursive: true });
  writeFileSync(join(app, "Contents/MacOS/ConsorsOffice"), "");
  writeFileSync(join(app, "Contents/Info.plist"), "");
  for (const ext of EXTENSIONS) {
    const appex = join(app, "Contents/PlugIns", ext.appexName);
    mkdirSync(join(appex, "Contents/MacOS"), { recursive: true });
    writeFileSync(join(appex, "Contents/MacOS", ext.moduleName), "");
    writeFileSync(join(appex, "Contents/Info.plist"), "");
  }
  const dmg = join(root, "ConsorsOffice_1.0.0_aarch64.dmg");
  writeFileSync(dmg, "dmg");
  return { root, app, dmg, plugIns: join(app, "Contents/PlugIns") };
}

function makeBundleCapture(options = {}) {
  const calls = [];
  const handler = (command, args) => {
    calls.push({ command, args });
    const custom = options.intercept?.(command, args);
    if (custom) return custom;
    if (command === "plutil") return ok({ stdout: APP_INFO_JSON });
    if (command === "codesign" && args[0] === "--verify") return ok();
    if (command === "codesign" && args.includes("--entitlements")) {
      const target = args[args.length - 1];
      return ok({ stdout: target.endsWith(".appex") ? EXTENSION_ENTITLEMENTS_XML : "" });
    }
    if (command === "lipo" && args.includes("-verify_arch")) return ok();
    if (command === "lipo" && args.includes("-archs")) return ok({ stdout: "arm64\n" });
    if (command === "hdiutil" && args[0] === "attach") {
      if (options.createAppInside) {
        const mountpoint = args[args.indexOf("-mountpoint") + 1];
        mkdirSync(join(mountpoint, "ConsorsOffice.app/Contents/MacOS"), { recursive: true });
        writeFileSync(join(mountpoint, "ConsorsOffice.app/Contents/MacOS/ConsorsOffice"), "");
      }
      return ok();
    }
    if (command === "hdiutil" && args[0] === "detach") return ok();
    return ok();
  };
  handler.calls = calls;
  return handler;
}

const appInfoJson = () =>
  JSON.stringify({
    CFBundleShortVersionString: "1.0.0",
    CFBundleVersion: "1.0.0",
    CFBundleDocumentTypes: [{ LSItemContentTypes: ["public.data"] }],
    UTExportedTypeDeclarations: [],
  });

const extensionInfoJson = (ext) =>
  JSON.stringify({
    CFBundleIdentifier: ext.bundleId,
    CFBundleExecutable: ext.moduleName,
    CFBundlePackageType: "XPC!",
    LSMinimumSystemVersion: MIN_MACOS,
    CFBundleShortVersionString: "1.0.0",
    CFBundleVersion: "1.0.0",
    NSExtension: {
      NSExtensionPointIdentifier: ext.pointIdentifier,
      NSExtensionPrincipalClass: ext.principalClass,
      NSExtensionAttributes: { QLSupportedContentTypes: ["public.data"] },
    },
  });

function makeQuicklookCapture(options = {}) {
  const calls = [];
  const handler = (command, args) => {
    calls.push({ command, args });
    const custom = options.intercept?.(command, args);
    if (custom) return custom;
    if (command === "plutil") {
      const path = args[args.length - 1];
      const ext = EXTENSIONS.find((candidate) => path.includes(candidate.appexName));
      return ok({ stdout: ext ? extensionInfoJson(ext) : appInfoJson() });
    }
    if (command === "codesign" && args[0] === "--verify") return ok();
    if (command === "codesign" && args.includes("--entitlements")) return ok({ stdout: EXTENSION_ENTITLEMENTS_XML });
    if (command === "lipo" && args.includes("-archs")) return ok({ stdout: options.archs ?? "arm64\n" });
    if (command === "lipo" && args.includes("-verify_arch")) return ok();
    return ok();
  };
  handler.calls = calls;
  return handler;
}

const quietCli = (errors = []) => ({ log() {}, error: (line) => errors.push(line) });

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
  assert.match(script, /plutil", \["-convert", "json", "-o", "-", infoPlist\]/);
  assert.match(script, /checkMacInfoPlist\(info, conf\)/);
  assert.match(script, /Contents\/Info\.plist/);
});

test("the release bundle check reads the app's minimum system version from Info.plist", () => {
  assert.equal(MACOS_MIN_SYSTEM_VERSION, "11.0");
  assert.deepEqual(checkAppInfo({ LSMinimumSystemVersion: "11.0" }), []);
  assert.match(checkAppInfo({ LSMinimumSystemVersion: "12.0" }).join("\n"), /LSMinimumSystemVersion is "12\.0", expected "11\.0"/);
  assert.match(checkAppInfo({}).join("\n"), /LSMinimumSystemVersion is undefined/);
  const script = read("scripts/verify-macos-bundle.mjs");
  assert.match(script, /capture\("plutil", \["-convert", "json", "-o", "-", infoPlist\]\)/);
  assert.match(script, /checkAppInfo\(info\)/);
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
  assert.match(script, /capture\("codesign", \["--verify", "--deep", "--strict", appex\], COMMAND_TIMEOUTS\.codesign\)/);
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

  const okResult = capture(process.execPath, ["-e", "process.stdout.write('ok')"], COMMAND_TIMEOUTS.codesign);
  assert.equal(okResult.timedOut, false);
  assert.equal(okResult.status, 0);
  assert.equal(okResult.stdout, "ok");
  assert.equal(okResult.error, null);
});

test("bundle verifier passes a well-formed ad-hoc app and mounted dmg", (t) => {
  const { app, dmg } = makeTestApp(t);
  const captureMock = makeBundleCapture({ createAppInside: true });
  const problems = verifyMacosBundle({ app, arch: "arm64", dmg, conf: BUNDLE_CONF, deps: { capture: captureMock } });
  assert.deepEqual(problems, []);
  const code = runBundleCli([app, "--arch", "arm64", "--dmg", dmg], {
    platform: "darwin",
    conf: BUNDLE_CONF,
    deps: { capture: captureMock },
    ...quietCli(),
  });
  assert.equal(code, 0);
  assert.ok(
    captureMock.calls.some(
      ({ command, args }) => command === "codesign" && args[0] === "--verify" && args.includes("--deep") && args.includes("--strict"),
    ),
    "the app and extensions are checked with codesign --verify --deep --strict",
  );
  assert.ok(
    captureMock.calls.some(({ command, args }) => command === "lipo" && args.includes("-verify_arch") && args.includes("arm64")),
    "the main binary is checked with lipo -verify_arch",
  );
  assert.ok(
    captureMock.calls.some(
      ({ command, args }) => command === "hdiutil" && args[0] === "attach" && args.includes("-readonly") && args.includes("-nobrowse"),
    ),
    "the dmg mounts read-only without Finder",
  );
  assert.ok(captureMock.calls.some(({ command, args }) => command === "hdiutil" && args[0] === "detach"), "the dmg is detached");
});

test("bundle verifier fails closed with exit code 1 on a signature failure", (t) => {
  const { app } = makeTestApp(t);
  const captureMock = makeBundleCapture({
    intercept: (command, args) =>
      command === "codesign" && args[0] === "--verify" && args[args.length - 1] === app
        ? ok({ status: 1, stderr: "invalid signature" })
        : null,
  });
  const problems = checkApp(app, "arm64", BUNDLE_CONF, { capture: captureMock });
  assert.match(problems.join("\n"), /codesign --verify --deep --strict failed: invalid signature/);
  const errors = [];
  const code = runBundleCli([app, "--arch", "arm64"], {
    platform: "darwin",
    conf: BUNDLE_CONF,
    deps: { capture: captureMock },
    ...quietCli(errors),
  });
  assert.equal(code, 1);
  assert.ok(errors.some((line) => line.includes("invalid signature")));
});

test("bundle verifier fails closed with exit code 1 when a Quick Look entitlement is missing", (t) => {
  const { app } = makeTestApp(t);
  const captureMock = makeBundleCapture({
    intercept: (command, args) =>
      command === "codesign" && args.includes("--entitlements") && args[args.length - 1].endsWith(".appex")
        ? ok({ stdout: "[Dict]\n" })
        : null,
  });
  const problems = checkApp(app, "arm64", BUNDLE_CONF, { capture: captureMock });
  assert.match(problems.join("\n"), /missing entitlement com\.apple\.security\.app-sandbox/);
  assert.match(problems.join("\n"), /missing entitlement com\.apple\.security\.files\.user-selected\.read-only/);
  const errors = [];
  const code = runBundleCli([app, "--arch", "arm64"], {
    platform: "darwin",
    conf: BUNDLE_CONF,
    deps: { capture: captureMock },
    ...quietCli(errors),
  });
  assert.equal(code, 1);
  assert.ok(errors.some((line) => line.includes("missing entitlement")));
});

test("bundle verifier fails closed with exit code 1 on an architecture mismatch", (t) => {
  const { app } = makeTestApp(t);
  const captureMock = makeBundleCapture({
    intercept: (command, args) => {
      if (command !== "lipo") return null;
      if (args.includes("-verify_arch") && args[args.length - 1] === "arm64") return ok({ status: 1, stderr: "missing arm64 slice" });
      if (args.includes("-archs")) return ok({ stdout: "x86_64\n" });
      return null;
    },
  });
  const problems = checkApp(app, "arm64", BUNDLE_CONF, { capture: captureMock });
  assert.match(problems.join("\n"), /main binary does not contain arm64: missing arm64 slice/);
  assert.match(problems.join("\n"), /main binary architectures are \[x86_64\], expected \[arm64\]/);
  const errors = [];
  const code = runBundleCli([app, "--arch", "arm64"], {
    platform: "darwin",
    conf: BUNDLE_CONF,
    deps: { capture: captureMock },
    ...quietCli(errors),
  });
  assert.equal(code, 1);
  assert.ok(errors.some((line) => line.includes("arm64")));
});

test("dmg verification fails closed with exit code 1 when the app is missing and still detaches", (t) => {
  const { app, dmg } = makeTestApp(t);
  const captureMock = makeBundleCapture();
  const problems = checkDmg(dmg, "ConsorsOffice.app", { capture: captureMock });
  assert.match(problems.join("\n"), /ConsorsOffice\.app is missing inside/);
  assert.ok(
    captureMock.calls.some(({ command, args }) => command === "hdiutil" && args[0] === "detach"),
    "hdiutil detach runs in finally after a missing-inner-app failure",
  );
  const errors = [];
  const code = runBundleCli([app, "--arch", "arm64", "--dmg", dmg], {
    platform: "darwin",
    conf: BUNDLE_CONF,
    deps: { capture: captureMock },
    ...quietCli(errors),
  });
  assert.equal(code, 1);
  assert.ok(errors.some((line) => line.includes("is missing inside")));
});

test("dmg detach falls back to force and reports a failed detach", (t) => {
  const { dmg } = makeTestApp(t);
  const captureMock = makeBundleCapture({
    createAppInside: true,
    intercept: (command, args) =>
      command === "hdiutil" && args[0] === "detach" ? ok({ status: 1, stderr: "busy" }) : null,
  });
  const problems = checkDmg(dmg, "ConsorsOffice.app", { capture: captureMock });
  assert.match(problems.join("\n"), /hdiutil detach failed: busy/);
  const detachCalls = captureMock.calls.filter(({ command, args }) => command === "hdiutil" && args[0] === "detach");
  assert.equal(detachCalls.length, 2, "a normal detach is retried with -force");
  assert.ok(detachCalls[1].args.includes("-force"));
});

test("Quick Look verifier passes a well-formed app and staged universal extensions", (t) => {
  const { app, plugIns } = makeTestApp(t);
  const appCapture = makeQuicklookCapture();
  assert.deepEqual(verifyQuicklookApp(app, ["arm64"], { capture: appCapture }), []);
  assert.ok(
    appCapture.calls.some(
      ({ command, args }) => command === "codesign" && args[0] === "--verify" && args.includes("--deep") && args.includes("--strict"),
    ),
  );
  assert.ok(appCapture.calls.some(({ command, args }) => command === "lipo" && args.includes("-verify_arch") && args.includes("arm64")));
  assert.equal(
    runQuicklookCli([app, "--archs", "arm64"], {
      platform: "darwin",
      deps: { capture: appCapture },
      ...quietCli(),
    }),
    0,
  );

  const stagedCapture = makeQuicklookCapture({ archs: "arm64 x86_64" });
  assert.deepEqual(verifyPlugIns(plugIns, ["arm64", "x86_64"], { capture: stagedCapture }), []);
  for (const arch of ["arm64", "x86_64"]) {
    assert.ok(
      stagedCapture.calls.some(({ command, args }) => command === "lipo" && args.includes("-verify_arch") && args.includes(arch)),
      `staged extensions assert the ${arch} slice`,
    );
  }
  assert.equal(
    runQuicklookCli(["--plug-ins", plugIns, "--archs", "arm64,x86_64"], {
      platform: "darwin",
      deps: { capture: stagedCapture },
      ...quietCli(),
    }),
    0,
  );
});

test("Quick Look verifier fails closed with exit code 1 on signature, entitlement and architecture failures", (t) => {
  const { app, plugIns } = makeTestApp(t);

  const badSignature = makeQuicklookCapture({
    intercept: (command, args) =>
      command === "codesign" && args[0] === "--verify" ? ok({ status: 1, stderr: "bad signature" }) : null,
  });
  assert.match(
    verifyQuicklookApp(app, ["arm64"], { capture: badSignature }).join("\n"),
    /codesign --verify --deep --strict failed: bad signature/,
  );
  assert.equal(
    runQuicklookCli([app, "--archs", "arm64"], {
      platform: "darwin",
      deps: { capture: badSignature },
      ...quietCli(),
    }),
    1,
  );

  const missingEntitlement = makeQuicklookCapture({
    intercept: (command, args) =>
      command === "codesign" && args.includes("--entitlements") ? ok({ stdout: "[Dict]\n" }) : null,
  });
  assert.match(
    verifyQuicklookApp(app, ["arm64"], { capture: missingEntitlement }).join("\n"),
    /not signed with com\.apple\.security\.app-sandbox/,
  );
  assert.equal(
    runQuicklookCli(["--plug-ins", plugIns, "--archs", "arm64"], {
      platform: "darwin",
      deps: { capture: missingEntitlement },
      ...quietCli(),
    }),
    1,
  );

  const badArch = makeQuicklookCapture({
    archs: "arm64\n",
    intercept: (command, args) => {
      if (command !== "lipo") return null;
      if (args.includes("-verify_arch") && args[args.length - 1] === "x86_64") return ok({ status: 1, stderr: "missing x86_64 slice" });
      return null;
    },
  });
  assert.match(
    verifyPlugIns(plugIns, ["arm64", "x86_64"], { capture: badArch }).join("\n"),
    /lipo -verify_arch x86_64 failed: missing x86_64 slice/,
  );
  assert.equal(
    runQuicklookCli(["--plug-ins", plugIns, "--archs", "arm64,x86_64"], {
      platform: "darwin",
      deps: { capture: badArch },
      ...quietCli(),
    }),
    1,
  );
});

test("macOS workflows route every app, dmg and staged extension artifact through hard gates", () => {
  const ciFull = read(".github/workflows/ci-full.yml");
  const release = read(".github/workflows/release.yml");
  const bundle = read("scripts/verify-macos-bundle.mjs");
  const quicklook = read("scripts/verify-quicklook-bundle.mjs");
  assert.match(ciFull, /verify-macos-bundle\.mjs "\$APP" --arch arm64 --dmg "\$\{DMGS\[0\]\}"/);
  assert.match(ciFull, /verify-quicklook-bundle\.mjs --plug-ins target\/quicklook\/PlugIns --archs arm64,x86_64/);
  assert.match(release, /verify-macos-bundle\.mjs "\$APP" --arch "\$ARCHS" --dmg "\$\{DMGS\[0\]\}"/);
  assert.match(release, /verify-quicklook-bundle\.mjs "target\/\$TARGET\/release\/bundle\/macos\/ConsorsOffice\.app" --archs "\$ARCHS"/);
  assert.match(bundle, /codesign", \["--verify", "--deep", "--strict", app\]/);
  assert.match(bundle, /codesign", \["--verify", "--deep", "--strict", appex\]/);
  assert.match(bundle, /hdiutil", \["attach", "-readonly", "-nobrowse", "-mountpoint", mountpoint, dmg\]/);
  assert.match(bundle, /finally \{/);
  assert.match(bundle, /d\.capture\("hdiutil", \["detach", mountpoint, "-quiet"\]\)/);
  assert.match(bundle, /lipoVerifyArchArgs\(executable, arch\)/);
  assert.match(bundle, /missing entitlement \$\{key\}/);
  assert.match(quicklook, /codesign", \["--verify", "--deep", "--strict", appex\]/);
  assert.match(quicklook, /lipoVerifyArchArgs\(executable, arch\)/);
  assert.match(quicklook, /not signed with \$\{key\}/);
  assert.match(quicklook, /--plug-ins/);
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
  assert.match(quicklookVerifier, /codesign", \["--verify", "--deep", "--strict", appex\]/);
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
