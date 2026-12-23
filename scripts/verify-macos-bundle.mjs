#!/usr/bin/env node
// Verifies a built macOS app bundle: deep signature, entitlements, minimum system version, architecture and dmg mount.
//   node scripts/verify-macos-bundle.mjs <ConsorsOffice.app> --arch <arch> [--dmg <file.dmg>]
// Entitlements come from apps/quicklook/Resources/Extension.entitlements and are asserted on each
// bundled Quick Look extension; the app itself must not carry broad network, all-files or debug
// entitlements.
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { checkMacInfoPlist } from "./desktop-file-associations.mjs";
import { MACOS_MIN_SYSTEM_VERSION } from "./desktop-file-associations.mjs";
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

function outputOf(result) {
  return `${result.stdout}${result.stderr}`.trim();
}

/** `lipo -verify_arch` takes the input file first and exactly one architecture per invocation. */
export function lipoVerifyArchArgs(executable, arch) {
  return [executable, "-verify_arch", arch];
}

function readPlistJson(path) {
  const result = capture("plutil", ["-convert", "json", "-o", "-", path]);
  if (result.status !== 0) throw new Error(outputOf(result) || "plutil failed");
  return JSON.parse(result.stdout);
}

function checkApp(app, arch, conf) {
/** Problems of the app's Info.plist against the declared minimum system version. */
export function checkAppInfo(info) {
  if (info?.LSMinimumSystemVersion === MACOS_MIN_SYSTEM_VERSION) return [];
  return [
    `app LSMinimumSystemVersion is ${JSON.stringify(info?.LSMinimumSystemVersion)}, expected ${JSON.stringify(MACOS_MIN_SYSTEM_VERSION)}`,
  ];
}

function checkApp(app, arch) {
  const problems = [];
  const executable = join(app, "Contents/MacOS/ConsorsOffice");
  if (!existsSync(app) || !statSync(app).isDirectory()) return [`missing app bundle ${app}`];
  if (!existsSync(executable)) return [`missing ${executable}`];
  const infoPlist = join(app, "Contents/Info.plist");
  if (!existsSync(infoPlist)) {
    problems.push(`missing ${infoPlist}`);
  } else {
    try {
      problems.push(...checkMacInfoPlist(readPlistJson(infoPlist), conf));
    } catch (err) {
      problems.push(`Info.plist could not be read: ${err.message}`);
    }
  }

  const infoPath = join(app, "Contents/Info.plist");
  if (!existsSync(infoPath)) {
    problems.push(`missing ${infoPath}`);
  } else {
    const plist = capture("plutil", ["-convert", "json", "-o", "-", infoPath]);
    if (plist.status !== 0) {
      problems.push(`plutil could not read ${infoPath}: ${outputOf(plist)}`);
    } else {
      try {
        problems.push(...checkAppInfo(JSON.parse(plist.stdout)));
      } catch {
        problems.push(`plutil returned invalid JSON for ${infoPath}`);
      }
    }
  }

  const verify = capture("codesign", ["--verify", "--deep", "--strict", app]);
  if (verify.status !== 0) problems.push(`codesign --verify --deep --strict failed: ${outputOf(verify)}`);

  const appEntitlements = capture("codesign", ["-d", "--entitlements", "-", app]);
  if (appEntitlements.status !== 0) problems.push(`codesign -d --entitlements - failed: ${outputOf(appEntitlements)}`);
  const appKeys = trueEntitlementKeys(outputOf(appEntitlements));
  for (const key of BROAD_APP_ENTITLEMENTS) {
    if (appKeys.includes(key)) problems.push(`app carries forbidden entitlement ${key}`);
  }

  const expected = trueEntitlementKeys(readFileSync(extensionEntitlements, "utf8"));
  if (expected.length === 0) problems.push(`no true entitlements found in ${extensionEntitlements}`);
  for (const ext of EXTENSIONS) {
    const appex = join(app, "Contents/PlugIns", ext.appexName);
    const appexExecutable = join(appex, "Contents/MacOS", ext.moduleName);
    if (!existsSync(appex) || !existsSync(appexExecutable)) {
      problems.push(`${ext.appexName}: missing at ${appex}`);
      continue;
    }
    const signature = capture("codesign", ["--verify", "--strict", appex]);
    if (signature.status !== 0) problems.push(`${ext.appexName}: codesign --verify failed: ${outputOf(signature)}`);
    const entitlements = capture("codesign", ["-d", "--entitlements", "-", appex]);
    if (entitlements.status !== 0) {
      problems.push(`${ext.appexName}: codesign -d --entitlements - failed: ${outputOf(entitlements)}`);
    }
    const keys = trueEntitlementKeys(outputOf(entitlements));
    for (const key of expected) {
      if (!keys.includes(key)) problems.push(`${ext.appexName}: missing entitlement ${key}`);
    }
  }

  const lipoVerify = capture("lipo", lipoVerifyArchArgs(executable, arch));
  if (lipoVerify.status !== 0) problems.push(`main binary does not contain ${arch}: ${outputOf(lipoVerify)}`);
  const lipoArchs = capture("lipo", [executable, "-archs"]);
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

function checkDmg(dmg, appName) {
  const problems = [];
  if (!existsSync(dmg) || !statSync(dmg).isFile()) return [`missing dmg ${dmg}`];
  const mountpoint = mkdtempSync(join(tmpdir(), "macos-dmg-"));
  let mounted = false;
  try {
    const attach = capture("hdiutil", ["attach", "-nobrowse", "-readonly", "-mountpoint", mountpoint, dmg]);
    if (attach.status !== 0) {
      problems.push(`hdiutil attach failed: ${outputOf(attach)}`);
    } else {
      mounted = true;
      const inside = join(mountpoint, appName);
      if (!existsSync(inside) || !statSync(inside).isDirectory()) {
        problems.push(`${appName} is missing inside ${dmg}`);
      } else if (!existsSync(join(inside, "Contents/MacOS/ConsorsOffice"))) {
        problems.push(`${appName} inside ${dmg} has no ConsorsOffice executable`);
      }
    }
  } finally {
    if (mounted) {
      let detach = capture("hdiutil", ["detach", mountpoint, "-quiet"]);
      if (detach.status !== 0) detach = capture("hdiutil", ["detach", mountpoint, "-force", "-quiet"]);
      if (detach.status !== 0) problems.push(`hdiutil detach failed: ${outputOf(detach)}`);
    }
    rmSync(mountpoint, { recursive: true, force: true });
  }
  return problems;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.platform !== "darwin") {
    console.log("[macos-bundle] non-macOS platform; skipping the bundle check");
    process.exit(0);
  }
  const args = process.argv.slice(2);
  const app = args[0];
  const at = args.indexOf("--arch");
  const arch = at > 0 ? args[at + 1] : undefined;
  const dmgAt = args.indexOf("--dmg");
  const dmg = dmgAt >= 0 ? args[dmgAt + 1] : undefined;
  if (!app || !arch || (dmgAt >= 0 && !dmg)) {
    console.error("usage: verify-macos-bundle.mjs <ConsorsOffice.app> --arch <arch> [--dmg <file.dmg>]");
    process.exit(2);
  }
  const conf = JSON.parse(readFileSync(new URL("../crates/consorsoffice-desktop/tauri.conf.json", import.meta.url), "utf8"));
  const problems = checkApp(resolve(app), arch, conf);
  if (dmg) problems.push(...checkDmg(resolve(dmg), basename(app)));
  if (problems.length > 0) {
    for (const problem of problems) console.error(`[macos-bundle] ${problem}`);
    process.exit(1);
  }
  console.log(`[macos-bundle] ${app} is signed, entitled, ${arch}-only, Info.plist associations match and verified${dmg ? ` (dmg mounted: ${dmg})` : ""}`);
  console.log(`[macos-bundle] ${app} is signed, entitled, macOS ${MACOS_MIN_SYSTEM_VERSION}+, ${arch}-only and verified${dmg ? ` (dmg mounted: ${dmg})` : ""}`);
}
