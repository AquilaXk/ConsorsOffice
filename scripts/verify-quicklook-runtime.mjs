#!/usr/bin/env node
// Registers the Quick Look extensions inside a built app, asserts their registration and renders
// fixtures through the thumbnail path:
//   node scripts/verify-quicklook-runtime.mjs <ConsorsOffice.app> <fixture>...
// It never calls qlmanage -p (which hangs headless); qlmanage -t is bounded by timeout/gtimeout
// when present, otherwise the job timeout bounds it.
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { EXTENSIONS } from "./quicklook-config.mjs";

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function capture(command, args) {
  const result = spawnSync(command, args, { encoding: "utf8" });
  return { status: result.status, stdout: result.stdout ?? "", stderr: result.stderr ?? "" };
}

function outputOf(result) {
  return `${result.stdout}${result.stderr}`.trim();
}

function commandExists(name) {
  const probe = spawnSync("sh", ["-c", `command -v ${name} >/dev/null 2>&1`], { encoding: "utf8" });
  return probe.status === 0;
}

function timeoutCommand() {
  for (const name of ["timeout", "gtimeout"]) {
    if (commandExists(name)) return name;
  }
  return null;
}

function isPng(path) {
  const bytes = readFileSync(path);
  return bytes.length > PNG_SIGNATURE.length && bytes.subarray(0, PNG_SIGNATURE.length).equals(PNG_SIGNATURE);
}

function checkAppexes(app) {
  const problems = [];
  const registered = [];
  for (const ext of EXTENSIONS) {
    const appex = join(app, "Contents/PlugIns", ext.appexName);
    if (!existsSync(appex) || !statSync(appex).isDirectory()) {
      problems.push(`${ext.appexName}: missing at ${appex}`);
      continue;
    }
    const signature = capture("codesign", ["--verify", "--strict", appex]);
    if (signature.status !== 0) problems.push(`${ext.appexName}: codesign --verify failed: ${outputOf(signature)}`);
    const add = capture("pluginkit", ["-a", appex]);
    if (add.status !== 0) problems.push(`${ext.appexName}: pluginkit -a failed: ${outputOf(add)}`);
    registered.push(ext);
  }
  if (registered.length > 0) {
    const listed = capture("pluginkit", ["-m", "-v"]);
    if (listed.status !== 0) {
      problems.push(`pluginkit -m -v failed: ${outputOf(listed)}`);
    } else {
      const text = outputOf(listed);
      for (const ext of registered) {
        if (!text.includes(ext.bundleId)) problems.push(`${ext.appexName}: ${ext.bundleId} is not registered`);
      }
    }
  }
  return problems;
}

function checkFixtures(fixtures, timeout) {
  const problems = [];
  if (fixtures.length === 0) return ["no Quick Look fixtures were given"];
  for (const fixture of fixtures) {
    if (!existsSync(fixture) || !statSync(fixture).isFile()) {
      problems.push(`missing fixture ${fixture}`);
      continue;
    }
    const outdir = mkdtempSync(join(tmpdir(), "quicklook-render-"));
    try {
      const qlArgs = ["-t", "-s", "256", "-o", outdir, resolve(fixture)];
      const command = timeout ?? "qlmanage";
      const args = timeout ? ["-k", "5", "90", "qlmanage", ...qlArgs] : qlArgs;
      const rendered = capture(command, args);
      if (rendered.status !== 0) {
        problems.push(`qlmanage failed for ${fixture} (exit ${rendered.status}): ${outputOf(rendered)}`);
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
      if (pngs.length === 0) problems.push(`qlmanage produced no non-empty PNG for ${fixture}`);
      else console.log(`[quicklook-runtime] ${fixture} -> ${pngs.map((path) => `${path} (${statSync(path).size} B)`).join(", ")}`);
    } finally {
      rmSync(outdir, { recursive: true, force: true });
    }
  }
  return problems;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.platform !== "darwin") {
    console.log("[quicklook-runtime] non-macOS platform; skipping the Quick Look runtime check");
    process.exit(0);
  }
  const args = process.argv.slice(2);
  const app = args[0];
  const fixtures = args.slice(1);
  if (!app) {
    console.error("usage: verify-quicklook-runtime.mjs <ConsorsOffice.app> <fixture>...");
    process.exit(2);
  }
  const timeout = timeoutCommand();
  if (timeout) console.log(`[quicklook-runtime] bounding qlmanage with ${timeout}`);
  else console.log("[quicklook-runtime] timeout/gtimeout not found; relying on the job timeout for qlmanage");
  const problems = [...checkAppexes(resolve(app)), ...checkFixtures(fixtures.map((fixture) => resolve(fixture)), timeout)];
  if (problems.length > 0) {
    for (const problem of problems) console.error(`[quicklook-runtime] ${problem}`);
    process.exit(1);
  }
  console.log(`[quicklook-runtime] ${EXTENSIONS.length} extensions registered and ${fixtures.length} fixture(s) rendered`);
}
