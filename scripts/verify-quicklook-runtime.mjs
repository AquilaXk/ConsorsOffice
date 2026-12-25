#!/usr/bin/env node
// Registers the Quick Look extensions inside a built app or a staged PlugIns directory, checks the
// static requirements and renders fixtures through the thumbnail path:
//   node scripts/verify-quicklook-runtime.mjs <ConsorsOffice.app> <fixture>... [--allow-runtime-unavailable]
//   node scripts/verify-quicklook-runtime.mjs --plug-ins-dir <PlugIns dir> <fixture>... [--allow-runtime-unavailable]
// A `--plug-ins-dir` run wraps the staged `.appex` bundles in a temporary container app whose Info.plist
// mirrors the desktop bundle's document types and exported UTIs: macOS PlugInKit rejects extensions outside
// a containing app with a SIP error, and LaunchServices needs the container's UTI declarations to pick the
// quick look generators. The container app and its temporary registration are removed before the script
// exits. Thumbnails run through `qlmanage -t -x` (quicklookd/ThumbnailsAgent); in-process `qlmanage -t`
// never sees app extension generators and waits until the timeout.
// Every external command is bounded by a Node-side timeout. Without --allow-runtime-unavailable the
// gate is hard: missing appex directories, codesign failures, unregistered bundle identifiers and
// missing thumbnail PNGs all exit non-zero. --allow-runtime-unavailable keeps appex existence and
// codesign as hard failures while pluginkit and qlmanage attempts are bounded and reported as warnings;
// hosted macOS runners hung in qlmanage -t until the 60 minute job timeout. Ad-hoc signatures are
// accepted: the checks assert codesign validity, never a Developer ID authority or Team ID.
// Only `qlmanage -t` thumbnails are used; `qlmanage -p` hangs and is never invoked.
import { spawnSync } from "node:child_process";
import {
  chmodSync, copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { checkMacInfoPlist, inferredContentTypes } from "./desktop-file-associations.mjs";
import { EXTENSIONS, appVersion, repoRoot } from "./quicklook-config.mjs";

export const COMMAND_TIMEOUTS = Object.freeze({
  codesign: 20_000,
  pluginkit: 20_000,
  qlmanage: 45_000,
  refresh: 5_000,
});
const MAX_OUTPUT_BYTES = 4 * 1024 * 1024;
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
export const RUNTIME_FLAG = "--allow-runtime-unavailable";
export const PLUG_INS_DIR_FLAG = "--plug-ins-dir";
export const LSREGISTER =
  "/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister";
export const THUMBNAILS_AGENT = "com.apple.quicklook.ThumbnailsAgent";
// PlugInKit, LaunchServices and the thumbnail agent propagate a newly staged extension set
// asynchronously; the first qlmanage request right after registration can miss the new generator.
export const REGISTRATION_SETTLE_MS = 1500;
export const TAURI_CONF_PATH = join(repoRoot, "crates/consorsoffice-desktop/tauri.conf.json");

export function capture(command, args, timeoutMs) {
  if (!Number.isInteger(timeoutMs) || timeoutMs <= 0) {
    throw new Error(`command timeout must be a positive integer in milliseconds, got ${timeoutMs}`);
  }
  const result = spawnSync(command, args, {
    encoding: "utf8",
    timeout: timeoutMs,
    killSignal: "SIGKILL",
    maxBuffer: MAX_OUTPUT_BYTES,
  });
  return {
    command,
    timeoutMs,
    status: result.status,
    signal: result.signal ?? null,
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? "",
    timedOut: result.error?.code === "ETIMEDOUT",
    error: result.error ? result.error.message : null,
  };
}

function outputOf(result) {
  const text = `${result.stdout}${result.stderr}`.trim();
  return text.length > 4000 ? `${text.slice(0, 4000)}...` : text;
}

export function failureOf(label, result) {
  if (result.timedOut) return `${label} timed out after ${result.timeoutMs}ms`;
  if (result.error) return `${label} could not run: ${result.error}`;
  const signal = result.signal ? `, signal ${result.signal}` : "";
  const output = outputOf(result);
  return `${label} failed (exit ${result.status}${signal})${output ? `: ${output}` : ""}`;
}

function outcomeOf(result) {
  if (result.timedOut) return `timed out after ${result.timeoutMs}ms`;
  if (result.error) return `could not run (${result.error})`;
  const output = outputOf(result);
  return `exit ${result.status}${output ? `: ${output}` : ""}`;
}

function isPng(path) {
  const bytes = readFileSync(path);
  return bytes.length > PNG_SIGNATURE.length && bytes.subarray(0, PNG_SIGNATURE.length).equals(PNG_SIGNATURE);
}

/** Parses the CLI without touching the filesystem, so the mode and fixtures can be unit-tested. */
export function parseRuntimeArgs(argv) {
  let allowRuntimeUnavailable = false;
  let plugInsDir = null;
  const positional = [];
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === RUNTIME_FLAG) {
      allowRuntimeUnavailable = true;
    } else if (arg === PLUG_INS_DIR_FLAG || arg.startsWith(`${PLUG_INS_DIR_FLAG}=`)) {
      if (plugInsDir !== null) throw new Error(`${PLUG_INS_DIR_FLAG} may be given only once`);
      const value = arg === PLUG_INS_DIR_FLAG ? argv[i + 1] : arg.slice(PLUG_INS_DIR_FLAG.length + 1);
      if (arg === PLUG_INS_DIR_FLAG) i += 1;
      if (!value || value.startsWith("--")) throw new Error(`${PLUG_INS_DIR_FLAG} needs a directory`);
      plugInsDir = value;
    } else if (arg.startsWith("--")) {
      throw new Error(`unknown option '${arg}'`);
    } else {
      positional.push(arg);
    }
  }
  if (plugInsDir !== null) return { app: null, plugInsDir, fixtures: positional, allowRuntimeUnavailable };
  const [app, ...fixtures] = positional;
  return { app: app ?? null, plugInsDir: null, fixtures, allowRuntimeUnavailable };
}

/** The directory that contains one `.appex` per extension, for a built app or a staged PlugIns dir. */
export function plugInsDirectoryOf(options) {
  if (options.plugInsDir) return resolve(options.plugInsDir);
  return join(resolve(options.app), "Contents/PlugIns");
}

/** Keeps the hard failures separate from the report-only runtime problems. */
export function evaluateGate({ hardProblems = [], runtimeProblems = [], allowRuntimeUnavailable = false } = {}) {
  const warnings = allowRuntimeUnavailable ? [...runtimeProblems] : [];
  return {
    problems: [...hardProblems, ...(allowRuntimeUnavailable ? [] : runtimeProblems)],
    warnings,
  };
}

/** Presence and deep-strict codesign of every extension in `plugInsDir`. */
export function checkAppexSignatures(plugInsDir, run = capture) {
  const hardProblems = [];
  for (const ext of EXTENSIONS) {
    const appex = join(plugInsDir, ext.appexName);
    if (!existsSync(appex) || !statSync(appex).isDirectory()) {
      hardProblems.push(`${ext.appexName}: missing at ${appex}`);
      continue;
    }
    const signature = run("codesign", ["--verify", "--deep", "--strict", appex], COMMAND_TIMEOUTS.codesign);
    console.log(`[quicklook-runtime] ${ext.appexName} codesign --verify --deep --strict: ${outcomeOf(signature)}`);
    if (signature.timedOut || signature.error || signature.status !== 0) {
      hardProblems.push(`${ext.appexName}: ${failureOf("codesign --verify --deep --strict", signature)}`);
    }
  }
  return { hardProblems };
}

/** Registers every extension with PlugInKit and checks the full listing for its bundle identifier. */
export function registerAndListAppexes(plugInsDir, run = capture) {
  const runtimeProblems = [];
  const registered = [];
  for (const ext of EXTENSIONS) {
    const appex = join(plugInsDir, ext.appexName);
    const add = run("pluginkit", ["-a", appex], COMMAND_TIMEOUTS.pluginkit);
    console.log(`[quicklook-runtime] ${ext.appexName} pluginkit -a: ${outcomeOf(add)}`);
    if (add.timedOut || add.error || add.status !== 0) {
      runtimeProblems.push(`${ext.appexName}: ${failureOf("pluginkit -a", add)}`);
    }
    registered.push(ext);
  }
  if (registered.length > 0) {
    const listed = run("pluginkit", ["-m", "-v"], COMMAND_TIMEOUTS.pluginkit);
    if (listed.timedOut || listed.error || listed.status !== 0) {
      console.log(`[quicklook-runtime] pluginkit -m -v: ${outcomeOf(listed)}`);
      runtimeProblems.push(failureOf("pluginkit -m -v", listed));
    } else {
      // Match against the full listing, not the truncated log excerpt: system extensions fill more
      // than 4000 characters before the staged bundle identifiers appear.
      const text = `${listed.stdout}${listed.stderr}`;
      const states = registered.map((ext) => `${ext.bundleId}=${text.includes(ext.bundleId) ? "listed" : "missing"}`);
      console.log(`[quicklook-runtime] pluginkit -m -v: exit 0; ${states.join(", ")}`);
      for (const ext of registered) {
        if (!text.includes(ext.bundleId)) runtimeProblems.push(`${ext.appexName}: ${ext.bundleId} is not registered`);
      }
    }
  }
  return { runtimeProblems };
}

/** Presence, codesign and pluginkit registration of every extension in `plugInsDir`. */
export function checkAppexes(plugInsDir, run = capture) {
  const { hardProblems } = checkAppexSignatures(plugInsDir, run);
  if (hardProblems.length > 0) return { hardProblems, runtimeProblems: [] };
  return { hardProblems, runtimeProblems: registerAndListAppexes(plugInsDir, run).runtimeProblems };
}

export function readDesktopConf(path = TAURI_CONF_PATH) {
  return JSON.parse(readFileSync(path, "utf8"));
}

/**
 * The Info.plist of the temporary containing app: the desktop bundle's identifier, version, document types
 * and exported UTIs, so the container app registers the same types as the real app bundle.
 */
export function buildContainerInfo(conf, version) {
  const bundle = conf?.bundle ?? {};
  const associations = Array.isArray(bundle.fileAssociations) ? bundle.fileAssociations : [];
  const productName = conf?.productName ?? conf?.identifier ?? "ConsorsOffice";
  const documentTypes = associations.map((assoc) => ({
    CFBundleTypeExtensions: Array.isArray(assoc.ext) ? assoc.ext.map(String) : [],
    CFBundleTypeName: assoc.name ?? (Array.isArray(assoc.ext) ? assoc.ext[0] : "") ?? "",
    CFBundleTypeRole: assoc.role ?? "Editor",
    LSHandlerRank: assoc.rank ?? "Default",
    LSItemContentTypes: inferredContentTypes(assoc),
  }));
  const exportedTypes = associations.filter((assoc) => assoc.exportedType).map((assoc) => {
    const spec = {};
    if (Array.isArray(assoc.ext) && assoc.ext.length > 0) spec["public.filename-extension"] = assoc.ext.map(String);
    if (assoc.mimeType !== undefined) spec["public.mime-type"] = assoc.mimeType;
    const type = {
      UTTypeIdentifier: assoc.exportedType.identifier,
      UTTypeConformsTo: Array.isArray(assoc.exportedType.conformsTo) ? assoc.exportedType.conformsTo : [],
      UTTypeTagSpecification: spec,
    };
    if (assoc.description !== undefined) type.UTTypeDescription = assoc.description;
    return type;
  });
  return {
    CFBundleDevelopmentRegion: "ko",
    CFBundleDisplayName: productName,
    CFBundleExecutable: conf?.mainBinaryName ?? productName,
    CFBundleIdentifier: conf?.identifier,
    CFBundleInfoDictionaryVersion: "6.0",
    CFBundleName: productName,
    CFBundlePackageType: "APPL",
    CFBundleShortVersionString: version,
    CFBundleVersion: version,
    LSApplicationCategoryType: "public.app-category.productivity",
    LSMinimumSystemVersion: String(bundle.macOS?.minimumSystemVersion ?? ""),
    CFBundleDocumentTypes: documentTypes,
    UTExportedTypeDeclarations: exportedTypes,
  };
}

function xmlEscape(value) {
  return String(value).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

/** Serializes JSON-compatible plist values (strings, booleans, numbers, arrays, dictionaries) as XML. */
export function plistXml(value, depth = 0) {
  const pad = "\t".repeat(depth);
  if (typeof value === "string") return `<string>${xmlEscape(value)}</string>`;
  if (typeof value === "number") return `<integer>${value}</integer>`;
  if (typeof value === "boolean") return value ? "<true/>" : "<false/>";
  if (Array.isArray(value)) {
    if (value.length === 0) return "<array/>";
    return `<array>\n${value.map((item) => `${pad}\t${plistXml(item, depth + 1)}`).join("\n")}\n${pad}</array>`;
  }
  if (value && typeof value === "object") {
    const entries = Object.entries(value).filter(([, item]) => item !== undefined);
    if (entries.length === 0) return "<dict/>";
    const body = entries.map(([key, item]) => `${pad}\t<key>${xmlEscape(key)}</key>\n${pad}\t${plistXml(item, depth + 1)}`);
    return `<dict>\n${body.join("\n")}\n${pad}</dict>`;
  }
  throw new Error(`unsupported plist value: ${String(value)}`);
}

function plistDocument(value) {
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0">',
    plistXml(value, 0),
    "</plist>",
    "",
  ].join("\n");
}

function stagedVersion(plugInsDir) {
  const plist = join(plugInsDir, EXTENSIONS[0].appexName, "Contents/Info.plist");
  if (existsSync(plist)) {
    const match = readFileSync(plist, "utf8").match(/<key>CFBundleShortVersionString<\/key>\s*<string>([^<]+)<\/string>/);
    if (match && match[1] !== "@VERSION@") return match[1];
  }
  return appVersion();
}

/**
 * Copies the staged extensions into a temporary containing `.app` with the desktop bundle's UTI
 * declarations and signs the container app without `--deep` so the extensions keep their entitlements.
 * The returned `cleanup` removes the PlugInKit and LaunchServices registrations and the directory.
 */
export function stageContainerApp(plugInsDir, options = {}) {
  const {
    conf = readDesktopConf(),
    version = stagedVersion(plugInsDir),
    identity = process.env.APPLE_SIGNING_IDENTITY || "-",
    executableSource = "/usr/bin/true",
    run = capture,
  } = options;
  const root = mkdtempSync(join(tmpdir(), "quicklook-container-"));
  const app = join(root, "ConsorsOffice.app");
  const contents = join(app, "Contents");
  const stagedPlugIns = join(contents, "PlugIns");
  const info = buildContainerInfo(conf, version);
  const runtimeProblems = [];
  let cleaned = false;
  const cleanup = (cleanRun = run) => {
    if (cleaned) return { runtimeProblems: [] };
    cleaned = true;
    const problems = [];
    for (const ext of EXTENSIONS) {
      const appex = join(stagedPlugIns, ext.appexName);
      const removed = cleanRun("pluginkit", ["-r", appex], COMMAND_TIMEOUTS.pluginkit);
      console.log(`[quicklook-runtime] ${ext.appexName} pluginkit -r: ${outcomeOf(removed)}`);
      if (removed.timedOut || removed.error) problems.push(`${ext.appexName}: ${failureOf("pluginkit -r", removed)}`);
    }
    const unregistered = cleanRun(LSREGISTER, ["-u", app], COMMAND_TIMEOUTS.pluginkit);
    console.log(`[quicklook-runtime] lsregister -u: ${outcomeOf(unregistered)}`);
    if (unregistered.timedOut || unregistered.error) problems.push(failureOf("lsregister -u", unregistered));
    rmSync(root, { recursive: true, force: true });
    return { runtimeProblems: problems };
  };
  try {
    mkdirSync(join(contents, "MacOS"), { recursive: true });
    mkdirSync(stagedPlugIns, { recursive: true });
    const executable = join(contents, "MacOS", info.CFBundleExecutable);
    copyFileSync(executableSource, executable);
    chmodSync(executable, 0o755);
    writeFileSync(join(contents, "Info.plist"), plistDocument(info));
    for (const ext of EXTENSIONS) {
      const source = join(plugInsDir, ext.appexName);
      if (!existsSync(source)) {
        runtimeProblems.push(`${ext.appexName}: missing at ${source}`);
        continue;
      }
      cpSync(source, join(stagedPlugIns, ext.appexName), { recursive: true, preserveTimestamps: true });
    }
    for (const problem of checkMacInfoPlist(info, conf)) runtimeProblems.push(`container Info.plist: ${problem}`);
    if (runtimeProblems.length === 0) {
      const timestamp = identity === "-" ? ["--timestamp=none"] : ["--timestamp"];
      const signed = run("codesign", ["--force", "--sign", identity, ...timestamp, app], COMMAND_TIMEOUTS.codesign);
      console.log(`[quicklook-runtime] container app codesign: ${outcomeOf(signed)}`);
      if (signed.timedOut || signed.error || signed.status !== 0) {
        runtimeProblems.push(failureOf("codesign container app", signed));
      }
    }
  } catch (error) {
    runtimeProblems.push(`container app staging failed: ${error.message}`);
  }
  return { root, app, plugInsDir: stagedPlugIns, info, runtimeProblems, cleanup };
}

/** Adds the containing app to LaunchServices so its document types and exported UTIs are active. */
export function activateApp(app, run = capture) {
  const registered = run(LSREGISTER, ["-f", app], COMMAND_TIMEOUTS.pluginkit);
  console.log(`[quicklook-runtime] lsregister -f ${app}: ${outcomeOf(registered)}`);
  if (registered.timedOut || registered.error || registered.status !== 0) {
    return [failureOf("lsregister -f", registered)];
  }
  return [];
}

/**
 * Restarts the thumbnail agent so it discovers the newly registered extension set. Without this an agent
 * that was started for an earlier staged app keeps the old extension record until logout.
 */
export function refreshThumbnailDaemon(run = capture) {
  const killed = run("pkill", ["-f", THUMBNAILS_AGENT], COMMAND_TIMEOUTS.refresh);
  console.log(`[quicklook-runtime] pkill -f ${THUMBNAILS_AGENT}: ${outcomeOf(killed)}`);
  if (killed.timedOut || killed.error) return [failureOf("pkill ThumbnailsAgent", killed)];
  return [];
}

function settleSync(ms) {
  if (!Number.isFinite(ms) || ms <= 0) return;
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/** Runs `qlmanage -t -x` for every fixture and requires a non-empty PNG with the PNG signature. */
export function checkFixtures(fixtures, run = capture) {
  const hardProblems = [];
  const runtimeProblems = [];
  if (fixtures.length === 0) return { hardProblems: ["no Quick Look fixtures were given"], runtimeProblems };
  for (const fixture of fixtures) {
    if (!existsSync(fixture) || !statSync(fixture).isFile()) {
      hardProblems.push(`missing fixture ${fixture}`);
      continue;
    }
    const outdir = mkdtempSync(join(tmpdir(), "quicklook-render-"));
    try {
      // `-x` asks quicklookd/ThumbnailsAgent; the in-process path skips app extension generators.
      const qlArgs = ["-t", "-x", "-s", "256", "-o", outdir, resolve(fixture)];
      console.log(`[quicklook-runtime] qlmanage ${qlArgs.join(" ")} (timeout ${COMMAND_TIMEOUTS.qlmanage}ms)`);
      const rendered = run("qlmanage", qlArgs, COMMAND_TIMEOUTS.qlmanage);
      if (rendered.timedOut || rendered.error || rendered.status !== 0) {
        runtimeProblems.push(`qlmanage for ${fixture}: ${failureOf("qlmanage -t", rendered)}`);
      }
      const pngs = readdirSync(outdir)
        .filter((name) => name.endsWith(".png"))
        .map((name) => join(outdir, name))
        .filter((path) => {
          try {
            return statSync(path).isFile() && statSync(path).size > 0 && isPng(path);
          } catch {
            return false;
          }
        });
      if (pngs.length === 0 && !rendered.timedOut) {
        runtimeProblems.push(`qlmanage produced no non-empty PNG for ${fixture}`);
      } else if (pngs.length > 0) {
        console.log(`[quicklook-runtime] ${fixture} -> ${pngs.map((path) => `${path} (${statSync(path).size} B)`).join(", ")}`);
      }
    } finally {
      rmSync(outdir, { recursive: true, force: true });
    }
  }
  return { hardProblems, runtimeProblems };
}

/** Runs the complete runtime gate and returns its exit code (0 pass, 1 gate failure, 2 usage). */
export function runRuntimeCheck(argv, options = {}) {
  const platform = options.platform ?? process.platform;
  const log = options.log ?? ((line) => console.log(line));
  const warn = options.warn ?? ((line) => console.warn(line));
  const error = options.error ?? ((line) => console.error(line));
  if (platform !== "darwin") {
    log("[quicklook-runtime] non-macOS platform; skipping the Quick Look runtime check");
    return 0;
  }
  let parsed;
  try {
    parsed = parseRuntimeArgs(argv);
  } catch (parseError) {
    error(`[quicklook-runtime] ${parseError.message}`);
    return 2;
  }
  if (!parsed.app && !parsed.plugInsDir) {
    error(`usage: verify-quicklook-runtime.mjs <ConsorsOffice.app> <fixture>... [${RUNTIME_FLAG}]`);
    error(`       verify-quicklook-runtime.mjs ${PLUG_INS_DIR_FLAG} <PlugIns dir> <fixture>... [${RUNTIME_FLAG}]`);
    return 2;
  }
  log(
    `[quicklook-runtime] command timeouts: codesign ${COMMAND_TIMEOUTS.codesign}ms, ` +
      `pluginkit ${COMMAND_TIMEOUTS.pluginkit}ms, qlmanage ${COMMAND_TIMEOUTS.qlmanage}ms`,
  );
  const run = options.run ?? capture;
  const settleMs = options.settleMs ?? REGISTRATION_SETTLE_MS;
  const hardProblems = [];
  const runtimeProblems = [];
  let stage = null;
  let runtimeReady = true;
  try {
    if (parsed.plugInsDir) {
      const signatures = checkAppexSignatures(resolve(parsed.plugInsDir), run);
      hardProblems.push(...signatures.hardProblems);
      if (hardProblems.length > 0) {
        runtimeReady = false;
      } else {
        stage = stageContainerApp(resolve(parsed.plugInsDir), { run, ...(options.stage ?? {}) });
        runtimeProblems.push(...stage.runtimeProblems);
        if (stage.runtimeProblems.length > 0) {
          runtimeReady = false;
        } else {
          const activated = activateApp(stage.app, run);
          runtimeProblems.push(...activated);
          if (activated.length === 0) {
            const registered = registerAndListAppexes(stage.plugInsDir, run);
            runtimeProblems.push(...registered.runtimeProblems);
          }
          runtimeProblems.push(...refreshThumbnailDaemon(run));
          settleSync(settleMs);
        }
      }
    } else {
      const app = resolve(parsed.app);
      runtimeProblems.push(...activateApp(app, run));
      const appex = checkAppexes(join(app, "Contents/PlugIns"), run);
      hardProblems.push(...appex.hardProblems);
      runtimeProblems.push(...appex.runtimeProblems);
      runtimeProblems.push(...refreshThumbnailDaemon(run));
      settleSync(settleMs);
    }
    if (runtimeReady) {
      const render = checkFixtures(parsed.fixtures.map((fixture) => resolve(fixture)), run);
      hardProblems.push(...render.hardProblems);
      runtimeProblems.push(...render.runtimeProblems);
    } else if (parsed.fixtures.length === 0) {
      hardProblems.push("no Quick Look fixtures were given");
    }
  } finally {
    if (stage) runtimeProblems.push(...stage.cleanup().runtimeProblems);
  }
  const { problems, warnings } = evaluateGate({
    hardProblems,
    runtimeProblems,
    allowRuntimeUnavailable: parsed.allowRuntimeUnavailable,
  });
  for (const warning of warnings) warn(`[quicklook-runtime] warning: ${warning}`);
  if (parsed.allowRuntimeUnavailable && warnings.length > 0) {
    log("[quicklook-runtime] hard checks (appex, codesign) passed; runtime registration/render result reported above");
  }
  if (problems.length > 0) {
    for (const problem of problems) error(`[quicklook-runtime] ${problem}`);
    return 1;
  }
  if (parsed.allowRuntimeUnavailable) {
    log(`[quicklook-runtime] ${EXTENSIONS.length} extensions present and codesign-valid; ${parsed.fixtures.length} fixture(s) attempted`);
  } else {
    log(`[quicklook-runtime] ${EXTENSIONS.length} extensions registered and ${parsed.fixtures.length} fixture(s) rendered`);
  }
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = runRuntimeCheck(process.argv.slice(2));
}
