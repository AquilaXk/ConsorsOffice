import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import {
  COMMAND_TIMEOUTS, LSREGISTER, PLUG_INS_DIR_FLAG, RUNTIME_FLAG, buildContainerInfo, capture, checkAppexes, checkFixtures,
  evaluateGate, failureOf, parseRuntimeArgs, plistXml, plugInsDirectoryOf, readDesktopConf, runRuntimeCheck, stageContainerApp,
} from "./verify-quicklook-runtime.mjs";
import { EXTENSIONS, MIN_MACOS, byCodeUnits, entitlements } from "./quicklook-config.mjs";
import { MACOS_MIN_SYSTEM_VERSION, REQUIRED_UTIS, checkMacInfoPlist } from "./desktop-file-associations.mjs";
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
  assert.match(script, /qlArgs = \["-t", "-x", "-s", "256", "-o", outdir/);
  assert.match(script, /temporary container app/);
  assert.match(script, /buildContainerInfo/);
  assert.match(script, /checkMacInfoPlist\(info, conf\)/);
  assert.doesNotMatch(script, /"qlmanage"[^\n]*"-p"|qlArgs[^\n]*-p/);
  assert.doesNotMatch(script, /commandExists|timeoutCommand|\["timeout", "gtimeout"\]/, "command bounds live inside Node, not external timeout tools");
  assert.match(script, /timeout: timeoutMs/);
  assert.match(script, /killSignal: "SIGKILL"/);
  assert.match(script, /timed out after \$\{result\.timeoutMs\}ms/);
  assert.match(script, /"pluginkit", \["-a", appex\], COMMAND_TIMEOUTS\.pluginkit/);
  assert.match(script, /"pluginkit", \["-m", "-v"\], COMMAND_TIMEOUTS\.pluginkit/);
  assert.match(script, /run\("codesign", \["--verify", "--deep", "--strict", appex\], COMMAND_TIMEOUTS\.codesign\)/);
  assert.match(script, /"codesign", \["--force", "--sign", identity, \.\.\.timestamp, app\]/);
  assert.match(script, /"pluginkit", \["-r", appex\], COMMAND_TIMEOUTS\.pluginkit/);
  assert.match(script, /LSREGISTER, \["-u", app\]/);
  assert.match(script, /run\("qlmanage", qlArgs, COMMAND_TIMEOUTS\.qlmanage\)/);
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

test("the staged container app mirrors the desktop bundle's document types and exported UTIs", () => {
  const conf = readDesktopConf();
  const info = buildContainerInfo(conf, "1.2.3");
  assert.deepEqual(checkMacInfoPlist(info, conf), []);
  assert.equal(info.CFBundleIdentifier, conf.identifier);
  assert.equal(info.CFBundleExecutable, conf.mainBinaryName);
  assert.equal(info.LSMinimumSystemVersion, conf.bundle.macOS.minimumSystemVersion);
  assert.equal(info.CFBundleShortVersionString, "1.2.3");
  assert.equal(info.CFBundleVersion, "1.2.3");
  const exported = info.UTExportedTypeDeclarations.map((type) => type.UTTypeIdentifier).sort(byCodeUnits);
  const own = [...REQUIRED_UTIS.values()].map((uti) => uti.exported).sort(byCodeUnits);
  assert.deepEqual(exported, own);
  const declared = info.CFBundleDocumentTypes.flatMap((doc) => doc.LSItemContentTypes);
  for (const uti of REQUIRED_UTIS.values()) {
    assert.ok(declared.includes(uti.exported), `container app opens ${uti.exported}`);
    assert.ok(declared.includes(uti.external), `container app opens ${uti.external}`);
  }
  const hwp = info.UTExportedTypeDeclarations.find((type) => type.UTTypeIdentifier === REQUIRED_UTIS.get("hwp").exported);
  assert.deepEqual(hwp.UTTypeTagSpecification["public.filename-extension"], ["hwp"]);
  assert.equal(hwp.UTTypeTagSpecification["public.mime-type"], "application/x-hwp");
  const xml = plistXml(info);
  assert.match(xml, /<key>UTExportedTypeDeclarations<\/key>/);
  assert.match(xml, /<key>CFBundleIdentifier<\/key>\n\s*<string>com\.aquilaxk\.consorsoffice<\/string>/);
});

test("--plug-ins-dir stages a temporary container app and removes its registration", (t) => {
  const source = stagedPlugInsDir();
  const executableSource = join(source, "stub");
  writeFileSync(executableSource, "#!/bin/sh\nexit 0\n");
  t.after(() => rmSync(source, { recursive: true, force: true }));
  const calls = [];
  const run = (command, args) => {
    calls.push([command, ...args]);
    return commandResult();
  };
  const staged = stageContainerApp(source, { version: "1.2.3", executableSource, run });
  try {
    assert.deepEqual(staged.runtimeProblems, []);
    assert.ok(existsSync(join(staged.app, "Contents/Info.plist")));
    assert.ok(existsSync(join(staged.app, "Contents/MacOS/ConsorsOffice")));
    for (const ext of EXTENSIONS) assert.ok(existsSync(join(staged.plugInsDir, ext.appexName)));
    const sign = calls.find((call) => call[0] === "codesign" && call[1] === "--force");
    assert.ok(sign, "the container app is signed");
    assert.ok(sign.includes(staged.app));
    assert.equal(sign.includes("--deep"), false, "signing the wrapper does not strip the extension entitlements");
    assert.ok(sign.includes("--timestamp=none"));
    const root = staged.root;
    assert.deepEqual(staged.cleanup().runtimeProblems, []);
    assert.equal(existsSync(root), false);
    assert.equal(calls.filter((call) => call[0] === "pluginkit" && call[1] === "-r").length, EXTENSIONS.length);
    assert.ok(calls.some((call) => call[0] === LSREGISTER && call[1] === "-u" && call[2] === staged.app));
  } finally {
    rmSync(staged.root, { recursive: true, force: true });
  }
});

test("the runtime check stages a container app, renders with qlmanage -x and cleans up even on failure", (t) => {
  const source = stagedPlugInsDir();
  const work = mkdtempSync(join(tmpdir(), "quicklook-fixture-"));
  const executableSource = join(work, "stub");
  writeFileSync(executableSource, "#!/bin/sh\nexit 0\n");
  const fixture = join(work, "sample.hwp");
  writeFileSync(fixture, "sample");
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from([0x00, 0x01])]);
  t.after(() => {
    rmSync(source, { recursive: true, force: true });
    rmSync(work, { recursive: true, force: true });
  });
  const makeRunner = (writePng) => {
    const calls = [];
    const run = (command, args) => {
      calls.push([command, ...args]);
      if (command === "codesign") return commandResult();
      if (command === "pluginkit" && args[0] === "-a") return commandResult();
      if (command === "pluginkit" && args[0] === "-m") {
        return commandResult({ stdout: EXTENSIONS.map((ext) => ext.bundleId).join("\n") });
      }
      if (command === "pluginkit" && args[0] === "-r") return commandResult();
      if (command === LSREGISTER) return commandResult();
      if (command === "pkill") return commandResult({ status: 1, stderr: "no process" });
      if (command === "qlmanage") {
        if (writePng) writeFileSync(join(args[args.indexOf("-o") + 1], "sample.hwp.png"), png);
        return commandResult();
      }
      throw new Error(`unexpected command ${command} ${args.join(" ")}`);
    };
    return { run, calls };
  };
  const quiet = { log() {}, warn() {}, error() {} };
  const stage = { version: "1.2.3", executableSource };

  const success = makeRunner(true);
  const code = runRuntimeCheck([PLUG_INS_DIR_FLAG, source, fixture], { platform: "darwin", run: success.run, stage, settleMs: 0, ...quiet });
  assert.equal(code, 0);
  const qlmanage = success.calls.find((call) => call[0] === "qlmanage");
  assert.ok(qlmanage, "qlmanage ran");
  assert.deepEqual(qlmanage.slice(1, 4), ["-t", "-x", "-s"], "the quicklookd path is used");
  assert.equal(qlmanage.includes("-p"), false);
  const sign = success.calls.find((call) => call[0] === "codesign" && call[1] === "--force");
  const containerApp = sign.at(-1);
  assert.ok(success.calls.some((call) => call[0] === LSREGISTER && call[1] === "-f" && call[2] === containerApp));
  const added = success.calls.filter((call) => call[0] === "pluginkit" && call[1] === "-a");
  assert.equal(added.length, EXTENSIONS.length);
  for (const call of added) assert.ok(call[2].startsWith(join(containerApp, "Contents/PlugIns")));
  assert.ok(success.calls.some((call) => call[0] === "pkill"));
  assert.equal(existsSync(containerApp), false, "the temporary container app is removed");
  assert.equal(success.calls.filter((call) => call[0] === "pluginkit" && call[1] === "-r").length, EXTENSIONS.length);
  assert.ok(success.calls.some((call) => call[0] === LSREGISTER && call[1] === "-u" && call[2] === containerApp));

  const failure = makeRunner(false);
  const errors = [];
  const failed = runRuntimeCheck([PLUG_INS_DIR_FLAG, source, fixture], {
    platform: "darwin", run: failure.run, stage, settleMs: 0, ...quiet, error: (line) => errors.push(line),
  });
  assert.equal(failed, 1, "a missing PNG fails the hard gate");
  assert.ok(errors.some((line) => /produced no non-empty PNG/.test(line)));
  const failedSign = failure.calls.find((call) => call[0] === "codesign" && call[1] === "--force");
  const failedApp = failedSign.at(-1);
  assert.equal(existsSync(failedApp), false, "a failing run still removes the temporary container app");
  assert.ok(failure.calls.some((call) => call[0] === LSREGISTER && call[1] === "-u" && call[2] === failedApp));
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
    assert.ok(badSignature.hardProblems.every((problem) => /codesign --verify --deep --strict failed/.test(problem)));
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
      assert.deepEqual(args.slice(0, 3), ["-t", "-x", "-s"]);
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

// PD-094, PD-143, PD-658, PD-692: macOS signing stays on the ad-hoc default without credentials while the
// Developer ID pipeline (certificate import/preflight, API key notarization, dmg self-notarization,
// stapling and Gatekeeper gates) is wired behind the signing secrets and exercised by failure-path tests.
test("macOS builds keep the ad-hoc default while the Developer ID pipeline is wired behind secrets (PD-692)", () => {
  const release = read(".github/workflows/release.yml");
  const ciFull = read(".github/workflows/ci-full.yml");
  const releaseMacos = release.slice(release.indexOf("  release-macos:"), release.indexOf("  build-windows-release:"));
  for (const [name, text] of [["release-macos", releaseMacos], ["ci-full.yml", ciFull]]) {
    const identityLines = text.split("\n").filter((line) => /^\s+APPLE_SIGNING_IDENTITY:\s+\$\{\{/.test(line));
    assert.ok(identityLines.length > 0, `${name} passes the signing identity to its macOS steps`);
    for (const line of identityLines) {
      assert.match(line, /secrets\.APPLE_SIGNING_IDENTITY \|\| '-' \}\}/, `${name} falls back to the ad-hoc identity "-"`);
    }
    for (const secret of [
      "APPLE_CERTIFICATE", "APPLE_CERTIFICATE_PASSWORD", "APPLE_TEAM_ID",
      "APPLE_API_KEY", "APPLE_API_KEY_ID", "APPLE_API_ISSUER",
    ]) {
      assert.match(text, new RegExp(`${secret}: \\$\\{\\{ secrets\\.${secret} \\}\\}`), `${name} forwards ${secret} to the signing setup`);
    }
    assert.doesNotMatch(text, /^\s+APPLE_ID:/m, `${name} keeps password notarization out of the API key pipeline`);
    assert.doesNotMatch(text, /^\s+APPLE_PASSWORD:/m, `${name} keeps password notarization out of the API key pipeline`);
    assert.match(text, /node scripts\/macos-signing\.mjs setup/);
    assert.match(text, /node scripts\/macos-signing\.mjs cleanup/);
  }
  assert.match(ciFull, /workflow_call:[\s\S]*?secrets:[\s\S]*?APPLE_CERTIFICATE:[\s\S]*?required: false[\s\S]*?APPLE_API_ISSUER:[\s\S]*?required: false/);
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

test("the macOS verifiers enforce Developer ID authority, stapling and Gatekeeper in Developer ID mode (PD-692)", () => {
  const bundleVerifier = read("scripts/verify-macos-bundle.mjs");
  const quicklookVerifier = read("scripts/verify-quicklook-bundle.mjs");
  const signing = read("scripts/macos-signing.mjs");
  assert.match(bundleVerifier, /import \{ checkDeveloperIdSignature \} from "\.\/macos-signing\.mjs"/);
  assert.match(bundleVerifier, /export function checkDeveloperIdGate/);
  assert.match(bundleVerifier, /--require-developer-id/);
  assert.match(bundleVerifier, /codesign", \["-dv", "--verbose=4", app\]/);
  assert.match(bundleVerifier, /"xcrun", \["stapler", "validate", app\]/);
  assert.match(bundleVerifier, /"spctl", \["--assess", "--type", "execute"/);
  assert.match(bundleVerifier, /"spctl", \["--assess", "--type", "open", "--context", "context:primary-signature"/);
  assert.match(bundleVerifier, /codesign", \["--verify", "--deep", "--strict", app\]/);
  assert.match(quicklookVerifier, /import \{ checkDeveloperIdSignature \} from "\.\/macos-signing\.mjs"/);
  assert.match(quicklookVerifier, /--require-developer-id/);
  assert.match(quicklookVerifier, /checkDeveloperIdSignature\(details\.stdout \+ details\.stderr, \{ teamId, requireRuntime: true \}\)/);
  assert.match(quicklookVerifier, /codesign", \["--verify", "--deep", "--strict", appex\]/);
  assert.match(signing, /security/);
  assert.match(signing, /notarytool/);
  assert.match(signing, /stapler/);
  assert.match(signing, /spctl/);
  assert.match(signing, /--dry-run/);
  assert.match(signing, /expected "Accepted"/);
});

test("the signing hold and the wired Developer ID steps are recorded in the policy and developer docs", () => {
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
  for (const token of ["security find-identity", "notarytool", "stapler", "spctl", "PD-658", "PD-692", "미확인"]) {
    assert.ok(development.includes(token), `DEVELOPMENT names ${token}`);
  }
  assert.match(read("docs/architecture.md"), /PD-692/);
});

test("the verify-quicklook runtime hard gate decision is recorded (PD-683)", () => {
  const policy = read("docs/policy-decisions.md");
  const at = policy.indexOf("## PD-683:");
  assert.ok(at > 0, "PD-683 is recorded in the policy decisions");
  assert.equal(policy.indexOf("## PD-683:"), policy.lastIndexOf("## PD-683:"), "PD-683 is unique");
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
    assert.ok(section.includes(token), `PD-683 names ${token}`);
  }
  assert.match(read("docs/DEVELOPMENT.md"), /verify-quicklook-runtime\.mjs --plug-ins-dir target\/quicklook\/PlugIns/);
});

test("the Quick Look runtime container staging decision is recorded (PD-792)", () => {
  const policy = read("docs/policy-decisions.md");
  const at = policy.indexOf("## PD-792:");
  assert.ok(at > 0, "PD-792 is recorded in the policy decisions");
  assert.equal(policy.indexOf("## PD-792:"), policy.lastIndexOf("## PD-792:"), "PD-792 is unique");
  const section = policy.slice(at);
  for (const token of [
    "verify-quicklook-runtime.mjs",
    "--plug-ins-dir",
    "buildContainerInfo",
    "checkMacInfoPlist",
    "qlmanage -t -x",
    "pluginkit -r",
    "lsregister -u",
    "미확인",
  ]) {
    assert.ok(section.includes(token), `PD-792 names ${token}`);
  }
  const development = read("docs/DEVELOPMENT.md");
  assert.match(development, /qlmanage -t -x/);
  const ciFull = read(".github/workflows/ci-full.yml");
  const step = ciFull.slice(ciFull.indexOf("Verify Quick Look runtime hard gate"));
  assert.match(step.slice(0, step.indexOf("- name:")), /APPLE_SIGNING_IDENTITY: \$\{\{ secrets\.APPLE_SIGNING_IDENTITY \|\| '-' \}\}/);
});

test("macOS workflows guard empty VERIFY_ARGS expansion for Bash 3.2 set -u", () => {
  const ciFull = read(".github/workflows/ci-full.yml");
  const release = read(".github/workflows/release.yml");
  const guarded = '${VERIFY_ARGS[@]+"${VERIFY_ARGS[@]}"}';
  for (const [label, text] of [["ci-full.yml", ciFull], ["release.yml", release]]) {
    assert.equal(
      text.includes(`"${guarded}"`),
      false,
      `${label} must not outer-quote ${guarded}, which would pass an empty argument when VERIFY_ARGS is empty`,
    );
    const guardedCount = text.split(guarded).length - 1;
    assert.equal(guardedCount, 2, `${label} must guard both macOS VERIFY_ARGS expansions`);
    assert.equal(
      text.replaceAll(guarded, "").includes("VERIFY_ARGS[@]"),
      false,
      `${label} must not contain any unguarded VERIFY_ARGS[@] expansion under macOS Bash 3.2 set -u`,
    );
  }
  assert.ok(
    ciFull.includes(`node scripts/verify-macos-bundle.mjs "$APP" --arch arm64 --dmg "\${DMGS[0]}" ${guarded}`),
    "ci-full.yml verify-macos-bundle.mjs guards VERIFY_ARGS",
  );
  assert.ok(
    ciFull.includes(`node scripts/verify-quicklook-bundle.mjs target/release/bundle/macos/ConsorsOffice.app --archs arm64 ${guarded}`),
    "ci-full.yml verify-quicklook-bundle.mjs guards VERIFY_ARGS",
  );
  assert.ok(
    release.includes(`node scripts/verify-macos-bundle.mjs "$APP" --arch "$ARCHS" --dmg "\${DMGS[0]}" ${guarded}`),
    "release.yml verify-macos-bundle.mjs guards VERIFY_ARGS",
  );
  assert.ok(
    release.includes(`node scripts/verify-quicklook-bundle.mjs "target/$TARGET/release/bundle/macos/ConsorsOffice.app" --archs "$ARCHS" ${guarded}`),
    "release.yml verify-quicklook-bundle.mjs guards VERIFY_ARGS",
  );
});
