#!/usr/bin/env node
// Registers the Quick Look extensions inside a built app or a staged PlugIns directory, checks the
// static requirements and renders fixtures through the thumbnail path:
//   node scripts/verify-quicklook-runtime.mjs <ConsorsOffice.app> <fixture>... [--allow-runtime-unavailable]
//   node scripts/verify-quicklook-runtime.mjs --plug-ins-dir <PlugIns dir> <fixture>...
// Every external command is bounded by a Node-side timeout. Without --allow-runtime-unavailable the
// gate is hard: missing appex directories, codesign failures, unregistered bundle identifiers and
// missing thumbnail PNGs all exit non-zero. --allow-runtime-unavailable keeps appex existence and
// codesign as hard failures while pluginkit and qlmanage attempts are bounded and reported as warnings;
// hosted macOS runners hung in qlmanage -t until the 60 minute job timeout. Ad-hoc signatures are
// accepted: the checks assert codesign validity, never a Developer ID authority or Team ID.
// Only `qlmanage -t` thumbnails are used; `qlmanage -p` hangs and is never invoked.
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { EXTENSIONS } from "./quicklook-config.mjs";

export const COMMAND_TIMEOUTS = Object.freeze({
  codesign: 20_000,
  pluginkit: 20_000,
  qlmanage: 45_000,
});
const MAX_OUTPUT_BYTES = 4 * 1024 * 1024;
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
export const RUNTIME_FLAG = "--allow-runtime-unavailable";
export const PLUG_INS_DIR_FLAG = "--plug-ins-dir";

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

/** Presence, codesign and pluginkit registration of every extension in `plugInsDir`. */
export function checkAppexes(plugInsDir, run = capture) {
  const hardProblems = [];
  const runtimeProblems = [];
  const registered = [];
  for (const ext of EXTENSIONS) {
    const appex = join(plugInsDir, ext.appexName);
    if (!existsSync(appex) || !statSync(appex).isDirectory()) {
      hardProblems.push(`${ext.appexName}: missing at ${appex}`);
      continue;
    }
    const signature = run("codesign", ["--verify", "--strict", appex], COMMAND_TIMEOUTS.codesign);
    console.log(`[quicklook-runtime] ${ext.appexName} codesign --verify --strict: ${outcomeOf(signature)}`);
    const signature = capture("codesign", ["--verify", "--deep", "--strict", appex], COMMAND_TIMEOUTS.codesign);
    console.log(`[quicklook-runtime] ${ext.appexName} codesign --verify --deep --strict: ${outcomeOf(signature)}`);
    if (signature.timedOut || signature.error || signature.status !== 0) {
      hardProblems.push(`${ext.appexName}: ${failureOf("codesign --verify --deep --strict", signature)}`);
    }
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
  return { hardProblems, runtimeProblems };
}

/** Runs `qlmanage -t` for every fixture and requires a non-empty PNG with the PNG signature. */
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
      const qlArgs = ["-t", "-s", "256", "-o", outdir, resolve(fixture)];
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

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.platform !== "darwin") {
    console.log("[quicklook-runtime] non-macOS platform; skipping the Quick Look runtime check");
    process.exit(0);
  }
  let options;
  try {
    options = parseRuntimeArgs(process.argv.slice(2));
  } catch (error) {
    console.error(`[quicklook-runtime] ${error.message}`);
    process.exit(2);
  }
  if (!options.app && !options.plugInsDir) {
    console.error(`usage: verify-quicklook-runtime.mjs <ConsorsOffice.app> <fixture>... [${RUNTIME_FLAG}]`);
    console.error(`       verify-quicklook-runtime.mjs ${PLUG_INS_DIR_FLAG} <PlugIns dir> <fixture>...`);
    process.exit(2);
  }
  console.log(
    `[quicklook-runtime] command timeouts: codesign ${COMMAND_TIMEOUTS.codesign}ms, ` +
      `pluginkit ${COMMAND_TIMEOUTS.pluginkit}ms, qlmanage ${COMMAND_TIMEOUTS.qlmanage}ms`,
  );
  const plugInsDir = plugInsDirectoryOf(options);
  const appex = checkAppexes(plugInsDir);
  const render = checkFixtures(options.fixtures.map((fixture) => resolve(fixture)));
  const { problems, warnings } = evaluateGate({
    hardProblems: [...appex.hardProblems, ...render.hardProblems],
    runtimeProblems: [...appex.runtimeProblems, ...render.runtimeProblems],
    allowRuntimeUnavailable: options.allowRuntimeUnavailable,
  });
  for (const warning of warnings) console.warn(`[quicklook-runtime] warning: ${warning}`);
  if (options.allowRuntimeUnavailable && warnings.length > 0) {
    console.log("[quicklook-runtime] hard checks (appex, codesign) passed; runtime registration/render result reported above");
  }
  if (problems.length > 0) {
    for (const problem of problems) console.error(`[quicklook-runtime] ${problem}`);
    process.exit(1);
  }
  if (options.allowRuntimeUnavailable) {
    console.log(`[quicklook-runtime] ${EXTENSIONS.length} extensions present and codesign-valid; ${options.fixtures.length} fixture(s) attempted`);
  } else {
    console.log(`[quicklook-runtime] ${EXTENSIONS.length} extensions registered and ${options.fixtures.length} fixture(s) rendered`);
  }
}
