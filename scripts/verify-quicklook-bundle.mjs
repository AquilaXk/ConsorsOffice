#!/usr/bin/env node
// Checks the Quick Look extensions inside a built ConsorsOffice.app (PD-140):
//   node scripts/verify-quicklook-bundle.mjs <ConsorsOffice.app> [--archs arm64,x86_64]
//   node scripts/verify-quicklook-bundle.mjs --plug-ins <PlugIns dir> [--archs arm64,x86_64]
//     [--require-developer-id --team-id <id>]
// Each extension must be present with the identity, extension point, supported types and version the
// app expects, be signed with the sandbox entitlements, and contain the requested CPU architectures.
// With --require-developer-id (PD-692) each extension also needs the Developer ID authority, Team ID
// and hardened runtime.
// The supported types must be UTIs the app itself exports or lists as the types its documents open as
// (the latter covers the UTI another app declares for the same extension, PD-141), so the lists cannot drift apart.
// The standalone `--plug-ins` mode checks the staged extensions a CI job builds before the app exists.
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { checkDeveloperIdSignature } from "./macos-signing.mjs";
import { EXTENSIONS, MIN_MACOS, byCodeUnits } from "./quicklook-config.mjs";
import { lipoVerifyArchArgs, trueEntitlementKeys } from "./verify-macos-bundle.mjs";

const SANDBOX_KEYS = ["com.apple.security.app-sandbox", "com.apple.security.files.user-selected.read-only"];

/** Problems of one extension's Info.plist (as JSON) against the app's. Empty when it is right. */
export function checkExtensionInfo(info, ext, appInfo) {
  const problems = [];
  const expect = (what, actual, wanted) => {
    if (actual !== wanted) problems.push(`${ext.appexName}: ${what} is ${JSON.stringify(actual)}, expected ${JSON.stringify(wanted)}`);
  };
  const extension = info?.NSExtension ?? {};
  expect("CFBundleIdentifier", info?.CFBundleIdentifier, ext.bundleId);
  expect("CFBundleExecutable", info?.CFBundleExecutable, ext.moduleName);
  expect("CFBundlePackageType", info?.CFBundlePackageType, "XPC!");
  expect("NSExtensionPointIdentifier", extension.NSExtensionPointIdentifier, ext.pointIdentifier);
  expect("NSExtensionPrincipalClass", extension.NSExtensionPrincipalClass, ext.principalClass);
  expect("LSMinimumSystemVersion", info?.LSMinimumSystemVersion, MIN_MACOS);
  expect("CFBundleShortVersionString", info?.CFBundleShortVersionString, appInfo?.CFBundleShortVersionString);
  expect("CFBundleVersion", info?.CFBundleVersion, appInfo?.CFBundleVersion);
  const supported = extension.NSExtensionAttributes?.QLSupportedContentTypes;
  const known = new Set([
    ...(appInfo?.UTExportedTypeDeclarations ?? []).map((type) => type.UTTypeIdentifier),
    ...(appInfo?.CFBundleDocumentTypes ?? []).flatMap((doc) => doc.LSItemContentTypes ?? []),
  ]);
  if (!Array.isArray(supported) || supported.length === 0) {
    problems.push(`${ext.appexName}: QLSupportedContentTypes is empty`);
  } else {
    for (const type of supported) {
      if (!known.has(type)) problems.push(`${ext.appexName}: supports '${type}', which the app neither exports nor opens`);
    }
  }
  return problems;
}

function capture(command, args) {
  const result = spawnSync(command, args, { encoding: "utf8" });
  return { status: result.status, stdout: result.stdout ?? "", stderr: result.stderr ?? "" };
}

const DEFAULT_DEPS = { capture, existsSync };

function depsWith(overrides = {}) {
  return { ...DEFAULT_DEPS, ...overrides };
}

function outputOf(result) {
  return `${result.stdout}${result.stderr}`.trim();
}

function plistJson(path, deps) {
  const result = deps.capture("plutil", ["-convert", "json", "-o", "-", path]);
  if (result.status !== 0) throw new Error(`plutil could not read ${path}: ${outputOf(result)}`);
  return JSON.parse(result.stdout);
}

/** `lipo` takes the input file before its command. */
export function lipoArchsArgs(executable) {
  return [executable, "-archs"];
}

/** Signature, sandbox entitlements and architecture problems of one extension bundle. */
function checkExtensionBundle(appex, ext, archs, deps, { requireDeveloperId = false, teamId = "" } = {}) {
  const problems = [];
  const executable = join(appex, "Contents/MacOS", ext.moduleName);
  if (!deps.existsSync(appex) || !deps.existsSync(executable)) {
    problems.push(`${ext.appexName}: missing ${executable}`);
    return problems;
  }
  const signature = deps.capture("codesign", ["--verify", "--deep", "--strict", appex]);
  if (signature.status !== 0) {
    problems.push(`${ext.appexName}: codesign --verify --deep --strict failed: ${outputOf(signature)}`);
  }
  const entitlements = deps.capture("codesign", ["-d", "--entitlements", "-", appex]);
  if (entitlements.status !== 0) {
    problems.push(`${ext.appexName}: codesign -d --entitlements - failed: ${outputOf(entitlements)}`);
  }
  const keys = trueEntitlementKeys(outputOf(entitlements));
  for (const key of SANDBOX_KEYS) {
    if (!keys.includes(key)) problems.push(`${ext.appexName}: not signed with ${key}`);
  }
  const archsResult = deps.capture("lipo", lipoArchsArgs(executable));
  if (archsResult.status !== 0) {
    problems.push(`${ext.appexName}: lipo -archs failed: ${outputOf(archsResult)}`);
  } else {
    const found = archsResult.stdout.trim().split(/\s+/).filter(Boolean).sort(byCodeUnits);
    if (found.join(" ") !== [...archs].sort(byCodeUnits).join(" ")) {
      problems.push(`${ext.appexName}: architectures are [${found.join(" ")}], expected [${archs.join(" ")}]`);
    }
  }
  if (requireDeveloperId) {
    const details = deps.capture("codesign", ["-dv", "--verbose=4", appex]);
    if (details.status !== 0) {
      problems.push(`${ext.appexName}: codesign -dv failed: ${(details.stdout + details.stderr).trim()}`);
    } else {
      for (const problem of checkDeveloperIdSignature(details.stdout + details.stderr, { teamId, requireRuntime: true })) {
        problems.push(`${ext.appexName}: ${problem}`);
      }
    }
  }
  for (const arch of archs) {
    const verify = deps.capture("lipo", lipoVerifyArchArgs(executable, arch));
    if (verify.status !== 0) {
      problems.push(`${ext.appexName}: lipo -verify_arch ${arch} failed: ${outputOf(verify)}`);
    }
  }
  return problems;
}

/** Problems of the extensions inside a built app, including their Info.plist contracts. */
export function verifyApp(app, archs, deps = {}, options = {}) {
  const d = depsWith(deps);
  const problems = [];
  let appInfo;
  try {
    appInfo = plistJson(join(app, "Contents/Info.plist"), d);
  } catch (err) {
    return [err.message];
  }
  for (const ext of EXTENSIONS) {
    const appex = join(app, "Contents/PlugIns", ext.appexName);
    const executable = join(appex, "Contents/MacOS", ext.moduleName);
    if (!d.existsSync(executable)) {
      problems.push(`${ext.appexName}: missing ${executable}`);
      continue;
    }
    try {
      problems.push(...checkExtensionInfo(plistJson(join(appex, "Contents/Info.plist"), d), ext, appInfo));
    } catch (err) {
      problems.push(err.message);
    }
    problems.push(...checkExtensionBundle(appex, ext, archs, d, options));
  }
  return problems;
}

/** Problems of the staged extensions built before the app (signature, entitlements, architecture). */
export function verifyPlugIns(plugInsDir, archs, deps = {}, options = {}) {
  const d = depsWith(deps);
  const problems = [];
  for (const ext of EXTENSIONS) {
    const appex = join(plugInsDir, ext.appexName);
    problems.push(...checkExtensionBundle(appex, ext, archs, d, options));
  }
  return problems;
}

/** Parses the CLI arguments and returns the exit code (0 pass, 1 gate failure, 2 usage). */
export function runCli(argv, options = {}) {
  const platform = options.platform ?? process.platform;
  const log = options.log ?? ((line) => console.log(line));
  const error = options.error ?? ((line) => console.error(line));
  if (platform !== "darwin") {
    log("[quicklook] non-macOS platform; skipping the bundle check");
    return 0;
  }
  const plugInsAt = argv.indexOf("--plug-ins");
  const requireDeveloperId = argv.includes("--require-developer-id");
  const teamAt = argv.indexOf("--team-id");
  const teamId = teamAt >= 0 ? argv[teamAt + 1] : "";
  if ((teamAt >= 0 && (!teamId || teamId.startsWith("--"))) || (requireDeveloperId && !teamId)) {
    error("usage: verify-quicklook-bundle.mjs <ConsorsOffice.app> [--archs arm64,x86_64] [--require-developer-id --team-id <id>]");
    return 2;
  }
  const gateOptions = { requireDeveloperId, teamId };
  const at = argv.indexOf("--archs");
  const archsValue = at >= 0 ? argv[at + 1] : undefined;
  if (at >= 0 && (!archsValue || archsValue.startsWith("--"))) {
    error("usage: verify-quicklook-bundle.mjs <ConsorsOffice.app> [--archs arm64,x86_64] [--require-developer-id --team-id <id>]");
    return 2;
  }
  const archs = archsValue ? archsValue.split(",") : [process.arch === "arm64" ? "arm64" : "x86_64"];
  let problems;
  let label;
  if (plugInsAt >= 0) {
    const plugInsDir = argv[plugInsAt + 1];
    if (!plugInsDir || plugInsDir.startsWith("--")) {
      error("usage: verify-quicklook-bundle.mjs --plug-ins <PlugIns dir> [--archs arm64,x86_64]");
      return 2;
    }
    problems = verifyPlugIns(plugInsDir, archs, options.deps, gateOptions);
    label = plugInsDir;
  } else {
    const app = argv[0];
    if (!app) {
      error("usage: verify-quicklook-bundle.mjs <ConsorsOffice.app> [--archs arm64,x86_64]");
      return 2;
    }
    problems = verifyApp(app, archs, options.deps, gateOptions);
    label = app;
  }
  if (problems.length > 0) {
    for (const problem of problems) error(`[quicklook] ${problem}`);
    return 1;
  }
  log(`[quicklook] ${EXTENSIONS.length} extensions in ${label} are in order (${archs.join(", ")})`);
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = runCli(process.argv.slice(2));
}
