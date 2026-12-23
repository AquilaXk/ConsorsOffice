#!/usr/bin/env node
// Registers the Quick Look extensions inside a built app, checks the static requirements and
// attempts to register and render fixtures through the thumbnail path:
//   node scripts/verify-quicklook-runtime.mjs <ConsorsOffice.app> <fixture>... [--allow-runtime-unavailable]
// Every external command is bounded by a Node-side timeout. With --allow-runtime-unavailable the
// extension existence and codesign checks stay hard failures while pluginkit and qlmanage attempts are
// bounded and reported; hosted macOS runners hung in qlmanage -t until the 60 minute job timeout.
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
const RUNTIME_FLAG = "--allow-runtime-unavailable";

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

function checkAppexes(app) {
  const hardProblems = [];
  const runtimeProblems = [];
  const registered = [];
  for (const ext of EXTENSIONS) {
    const appex = join(app, "Contents/PlugIns", ext.appexName);
    if (!existsSync(appex) || !statSync(appex).isDirectory()) {
      hardProblems.push(`${ext.appexName}: missing at ${appex}`);
      continue;
    }
    const signature = capture("codesign", ["--verify", "--deep", "--strict", appex], COMMAND_TIMEOUTS.codesign);
    console.log(`[quicklook-runtime] ${ext.appexName} codesign --verify --deep --strict: ${outcomeOf(signature)}`);
    if (signature.timedOut || signature.error || signature.status !== 0) {
      hardProblems.push(`${ext.appexName}: ${failureOf("codesign --verify --deep --strict", signature)}`);
    }
    const add = capture("pluginkit", ["-a", appex], COMMAND_TIMEOUTS.pluginkit);
    console.log(`[quicklook-runtime] ${ext.appexName} pluginkit -a: ${outcomeOf(add)}`);
    if (add.timedOut || add.error || add.status !== 0) {
      runtimeProblems.push(`${ext.appexName}: ${failureOf("pluginkit -a", add)}`);
    }
    registered.push(ext);
  }
  if (registered.length > 0) {
    const listed = capture("pluginkit", ["-m", "-v"], COMMAND_TIMEOUTS.pluginkit);
    if (listed.timedOut || listed.error || listed.status !== 0) {
      console.log(`[quicklook-runtime] pluginkit -m -v: ${outcomeOf(listed)}`);
      runtimeProblems.push(failureOf("pluginkit -m -v", listed));
    } else {
      const text = outputOf(listed);
      const states = registered.map((ext) => `${ext.bundleId}=${text.includes(ext.bundleId) ? "listed" : "missing"}`);
      console.log(`[quicklook-runtime] pluginkit -m -v: exit 0; ${states.join(", ")}`);
      for (const ext of registered) {
        if (!text.includes(ext.bundleId)) runtimeProblems.push(`${ext.appexName}: ${ext.bundleId} is not registered`);
      }
    }
  }
  return { hardProblems, runtimeProblems };
}

function checkFixtures(fixtures) {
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
      const rendered = capture("qlmanage", qlArgs, COMMAND_TIMEOUTS.qlmanage);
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
  const options = process.argv.slice(2);
  const allowRuntimeUnavailable = options.includes(RUNTIME_FLAG);
  const args = options.filter((arg) => arg !== RUNTIME_FLAG);
  const app = args[0];
  const fixtures = args.slice(1);
  if (!app) {
    console.error(`usage: verify-quicklook-runtime.mjs <ConsorsOffice.app> <fixture>... [${RUNTIME_FLAG}]`);
    process.exit(2);
  }
  console.log(
    `[quicklook-runtime] command timeouts: codesign ${COMMAND_TIMEOUTS.codesign}ms, ` +
      `pluginkit ${COMMAND_TIMEOUTS.pluginkit}ms, qlmanage ${COMMAND_TIMEOUTS.qlmanage}ms`,
  );
  const appex = checkAppexes(resolve(app));
  const render = checkFixtures(fixtures.map((fixture) => resolve(fixture)));
  const hardProblems = [...appex.hardProblems, ...render.hardProblems];
  const runtimeProblems = [...appex.runtimeProblems, ...render.runtimeProblems];
  const problems = [...hardProblems, ...(allowRuntimeUnavailable ? [] : runtimeProblems)];
  if (allowRuntimeUnavailable && runtimeProblems.length > 0) {
    for (const problem of runtimeProblems) console.warn(`[quicklook-runtime] warning: ${problem}`);
    console.log("[quicklook-runtime] hard checks (appex, codesign) passed; runtime registration/render result reported above");
  }
  if (problems.length > 0) {
    for (const problem of problems) console.error(`[quicklook-runtime] ${problem}`);
    process.exit(1);
  }
  if (allowRuntimeUnavailable) {
    console.log(`[quicklook-runtime] ${EXTENSIONS.length} extensions present and codesign-valid; ${fixtures.length} fixture(s) attempted`);
  } else {
    console.log(`[quicklook-runtime] ${EXTENSIONS.length} extensions registered and ${fixtures.length} fixture(s) rendered`);
  }
}
