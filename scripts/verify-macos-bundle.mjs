#!/usr/bin/env node
// Verifies a built macOS app bundle: deep signature, entitlements, minimum system version, architecture and dmg mount.
//   node scripts/verify-macos-bundle.mjs <ConsorsOffice.app> --arch <arch> [--dmg <file.dmg>]
//     [--require-developer-id --team-id <id>]
// With --require-developer-id (Developer ID mode, PD-692) it also enforces the Developer ID authority,
// Team ID, hardened runtime, stapler ticket and Gatekeeper assessment for the app and the dmg.
// Entitlements come from apps/quicklook/Resources/Extension.entitlements and are asserted on each
// bundled Quick Look extension; the app itself must not carry broad network, all-files or debug
// entitlements. The signature check accepts the ad-hoc identity and does not require a Developer ID
// authority or Team ID.
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { checkMacInfoPlist } from "./desktop-file-associations.mjs";
import { MACOS_MIN_SYSTEM_VERSION } from "./desktop-file-associations.mjs";
import { checkDeveloperIdSignature } from "./macos-signing.mjs";
import { EXTENSIONS, entitlements as extensionEntitlements } from "./quicklook-config.mjs";

const BROAD_APP_ENTITLEMENTS = [
  "com.apple.security.network.client",
  "com.apple.security.network.server",
  "com.apple.security.files.all",
  "com.apple.security.get-task-allow",
];

/** Entitlement keys whose value is true, in either the plist or the codesign text form. */
export function trueEntitlementKeys(text) {
  const source = String(text);
  const xml = [...source.matchAll(/<key>([^<]+)<\/key>\s*<true\s*\/>/g)].map((match) => match[1]);
  if (xml.length > 0) return xml;
  const keys = [];
  let current = null;
  for (const line of source.split("\n")) {
    const key = line.match(/^\s*\[Key\]\s+(\S+)/);
    if (key) {
      current = key[1];
      continue;
    }
    if (current && /^\s*\[Bool\]\s+true\s*$/.test(line)) {
      keys.push(current);
      current = null;
    }
  }
  return keys;
}

function capture(command, args) {
  const result = spawnSync(command, args, { encoding: "utf8" });
  return { status: result.status, stdout: result.stdout ?? "", stderr: result.stderr ?? "" };
}

const DEFAULT_DEPS = { capture, existsSync, statSync, readFileSync, mkdtempSync, rmSync };

function depsWith(overrides = {}) {
  return { ...DEFAULT_DEPS, ...overrides };
}

function outputOf(result) {
  return `${result.stdout}${result.stderr}`.trim();
}

/** `lipo -verify_arch` takes the input file first and exactly one architecture per invocation. */
export function lipoVerifyArchArgs(executable, arch) {
  return [executable, "-verify_arch", arch];
}

/** Problems of the app's Info.plist against the declared minimum system version. */
export function checkAppInfo(info) {
  if (info?.LSMinimumSystemVersion === MACOS_MIN_SYSTEM_VERSION) return [];
  return [
    `app LSMinimumSystemVersion is ${JSON.stringify(info?.LSMinimumSystemVersion)}, expected ${JSON.stringify(MACOS_MIN_SYSTEM_VERSION)}`,
  ];
}

/**
 * Problems of the app bundle, its Quick Look extensions, signature, entitlements, Info.plist and
 * architecture. `deps` lets tests inject the command runner and filesystem helpers.
 */
export function checkApp(app, arch, conf, deps = {}) {
  const d = depsWith(deps);
  const problems = [];
  const executable = join(app, "Contents/MacOS/ConsorsOffice");
  if (!d.existsSync(app) || !d.statSync(app).isDirectory()) return [`missing app bundle ${app}`];
  if (!d.existsSync(executable)) return [`missing ${executable}`];
  const infoPlist = join(app, "Contents/Info.plist");
  if (!d.existsSync(infoPlist)) {
    problems.push(`missing ${infoPlist}`);
  } else {
    const plist = d.capture("plutil", ["-convert", "json", "-o", "-", infoPlist]);
    if (plist.status !== 0) {
      problems.push(`plutil could not read ${infoPlist}: ${outputOf(plist)}`);
    } else {
      try {
        const info = JSON.parse(plist.stdout);
        problems.push(...checkMacInfoPlist(info, conf));
        problems.push(...checkAppInfo(info));
      } catch {
        problems.push(`plutil returned invalid JSON for ${infoPlist}`);
      }
    }
  }

  const verify = d.capture("codesign", ["--verify", "--deep", "--strict", app]);
  if (verify.status !== 0) problems.push(`codesign --verify --deep --strict failed: ${outputOf(verify)}`);

  const appEntitlements = d.capture("codesign", ["-d", "--entitlements", "-", app]);
  if (appEntitlements.status !== 0) problems.push(`codesign -d --entitlements - failed: ${outputOf(appEntitlements)}`);
  const appKeys = trueEntitlementKeys(outputOf(appEntitlements));
  for (const key of BROAD_APP_ENTITLEMENTS) {
    if (appKeys.includes(key)) problems.push(`app carries forbidden entitlement ${key}`);
  }

  const expected = trueEntitlementKeys(d.readFileSync(extensionEntitlements, "utf8"));
  if (expected.length === 0) problems.push(`no true entitlements found in ${extensionEntitlements}`);
  for (const ext of EXTENSIONS) {
    const appex = join(app, "Contents/PlugIns", ext.appexName);
    const appexExecutable = join(appex, "Contents/MacOS", ext.moduleName);
    if (!d.existsSync(appex) || !d.existsSync(appexExecutable)) {
      problems.push(`${ext.appexName}: missing at ${appex}`);
      continue;
    }
    const signature = d.capture("codesign", ["--verify", "--deep", "--strict", appex]);
    if (signature.status !== 0) {
      problems.push(`${ext.appexName}: codesign --verify --deep --strict failed: ${outputOf(signature)}`);
    }
    const entitlements = d.capture("codesign", ["-d", "--entitlements", "-", appex]);
    if (entitlements.status !== 0) {
      problems.push(`${ext.appexName}: codesign -d --entitlements - failed: ${outputOf(entitlements)}`);
    }
    const keys = trueEntitlementKeys(outputOf(entitlements));
    for (const key of expected) {
      if (!keys.includes(key)) problems.push(`${ext.appexName}: missing entitlement ${key}`);
    }
  }

  const lipoVerify = d.capture("lipo", lipoVerifyArchArgs(executable, arch));
  if (lipoVerify.status !== 0) problems.push(`main binary does not contain ${arch}: ${outputOf(lipoVerify)}`);
  const lipoArchs = d.capture("lipo", [executable, "-archs"]);
  if (lipoArchs.status !== 0) {
    problems.push(`lipo -archs failed: ${outputOf(lipoArchs)}`);
  } else {
    const found = lipoArchs.stdout.trim().split(/\s+/).filter(Boolean);
    if (found.length !== 1 || found[0] !== arch) {
      problems.push(`main binary architectures are [${found.join(" ")}], expected [${arch}]`);
    }
  }
  return problems;
}

/** Developer ID, hardened runtime, stapler ticket and Gatekeeper problems for the app and dmg. */
export function checkDeveloperIdGate({ app, dmg, teamId, run = capture }) {
  const problems = [];
  if (!teamId) problems.push("Developer ID verification needs --team-id");
  const appDetails = run("codesign", ["-dv", "--verbose=4", app]);
  if (appDetails.status !== 0) {
    problems.push(`codesign -dv --verbose=4 failed: ${outputOf(appDetails)}`);
  } else {
    for (const problem of checkDeveloperIdSignature(outputOf(appDetails), { teamId, requireRuntime: true })) {
      problems.push(`app: ${problem}`);
    }
  }
  const appStaple = run("xcrun", ["stapler", "validate", app]);
  if (appStaple.status !== 0) problems.push(`app stapler validate failed: ${outputOf(appStaple)}`);
  const appAssess = run("spctl", ["--assess", "--type", "execute", "--verbose=4", app]);
  if (appAssess.status !== 0) problems.push(`app spctl assess failed: ${outputOf(appAssess)}`);
  if (dmg) {
    const verify = run("codesign", ["--verify", "--strict", dmg]);
    if (verify.status !== 0) problems.push(`dmg codesign --verify --strict failed: ${outputOf(verify)}`);
    const dmgDetails = run("codesign", ["-dv", "--verbose=4", dmg]);
    if (dmgDetails.status !== 0) {
      problems.push(`dmg codesign -dv --verbose=4 failed: ${outputOf(dmgDetails)}`);
    } else {
      for (const problem of checkDeveloperIdSignature(outputOf(dmgDetails), { teamId, requireRuntime: false })) {
        problems.push(`dmg: ${problem}`);
      }
    }
    const dmgStaple = run("xcrun", ["stapler", "validate", dmg]);
    if (dmgStaple.status !== 0) problems.push(`dmg stapler validate failed: ${outputOf(dmgStaple)}`);
    const dmgAssess = run("spctl", ["--assess", "--type", "open", "--context", "context:primary-signature", "--verbose=4", dmg]);
    if (dmgAssess.status !== 0) problems.push(`dmg spctl assess failed: ${outputOf(dmgAssess)}`);
  }
  return problems;
}

/**
 * Problems mounting the dmg read-only without Finder and finding the app inside. The mount is always
 * detached in `finally`, including when the inner app check fails.
 */
export function checkDmg(dmg, appName, deps = {}) {
  const d = depsWith(deps);
  const problems = [];
  if (!d.existsSync(dmg) || !d.statSync(dmg).isFile()) return [`missing dmg ${dmg}`];
  const mountpoint = d.mkdtempSync(join(tmpdir(), "macos-dmg-"));
  let mounted = false;
  try {
    const attach = d.capture("hdiutil", ["attach", "-readonly", "-nobrowse", "-mountpoint", mountpoint, dmg]);
    if (attach.status !== 0) {
      problems.push(`hdiutil attach failed: ${outputOf(attach)}`);
    } else {
      mounted = true;
      const inside = join(mountpoint, appName);
      if (!d.existsSync(inside) || !d.statSync(inside).isDirectory()) {
        problems.push(`${appName} is missing inside ${dmg}`);
      } else if (!d.existsSync(join(inside, "Contents/MacOS/ConsorsOffice"))) {
        problems.push(`${appName} inside ${dmg} has no ConsorsOffice executable`);
      }
    }
  } finally {
    if (mounted) {
      let detach = d.capture("hdiutil", ["detach", mountpoint, "-quiet"]);
      if (detach.status !== 0) detach = d.capture("hdiutil", ["detach", mountpoint, "-force", "-quiet"]);
      if (detach.status !== 0) problems.push(`hdiutil detach failed: ${outputOf(detach)}`);
    }
    d.rmSync(mountpoint, { recursive: true, force: true });
  }
  return problems;
}

/** Problems of the app and optional dmg for the given architecture and bundle config. */
export function verifyMacosBundle({ app, arch, dmg, conf, deps = {} }) {
  const problems = [...checkApp(resolve(app), arch, conf, deps)];
  if (dmg) problems.push(...checkDmg(resolve(dmg), basename(app), deps));
  return problems;
}

/** Parses the CLI arguments and returns the exit code (0 pass, 1 gate failure, 2 usage). */
export function runCli(argv, options = {}) {
  const platform = options.platform ?? process.platform;
  const log = options.log ?? ((line) => console.log(line));
  const error = options.error ?? ((line) => console.error(line));
  if (platform !== "darwin") {
    log("[macos-bundle] non-macOS platform; skipping the bundle check");
    return 0;
  }
  const app = argv[0];
  const at = argv.indexOf("--arch");
  const arch = at >= 0 ? argv[at + 1] : undefined;
  const dmgAt = argv.indexOf("--dmg");
  const dmg = dmgAt >= 0 ? argv[dmgAt + 1] : undefined;
  const requireDeveloperId = argv.includes("--require-developer-id");
  const teamAt = argv.indexOf("--team-id");
  const teamId = teamAt >= 0 ? argv[teamAt + 1] : undefined;
  if (!app || !arch || arch.startsWith("--") || (dmgAt >= 0 && (!dmg || dmg.startsWith("--")))
    || (teamAt >= 0 && (!teamId || teamId.startsWith("--")))
    || (requireDeveloperId && !teamId)) {
    error("usage: verify-macos-bundle.mjs <ConsorsOffice.app> --arch <arch> [--dmg <file.dmg>] [--require-developer-id --team-id <id>]");
    return 2;
  }
  const conf = options.conf ?? JSON.parse((options.readFileSync ?? readFileSync)(new URL("../crates/consorsoffice-desktop/tauri.conf.json", import.meta.url), "utf8"));
  const problems = verifyMacosBundle({ app, arch, dmg, conf, deps: options.deps });
  if (requireDeveloperId) {
    problems.push(...checkDeveloperIdGate({ app: resolve(app), dmg: dmg ? resolve(dmg) : undefined, teamId, run: options.deps?.capture ?? capture }));
  }
  if (problems.length > 0) {
    for (const problem of problems) error(`[macos-bundle] ${problem}`);
    return 1;
  }
  log(`[macos-bundle] ${app} is signed, entitled, macOS ${MACOS_MIN_SYSTEM_VERSION}+, ${arch}-only and verified${dmg ? ` (dmg mounted: ${dmg})` : ""}`);
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = runCli(process.argv.slice(2));
}
