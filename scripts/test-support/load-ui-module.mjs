// Loads one WebUI IIFE module (crates/consorsoffice-app/ui/*.js) against an injected host environment,
// the same way scripts/webui-dom-harness.mjs does: through Node's module loader, with the
// environment exposed as `globalThis.__CONSORSOFFICE_HOST_ENV__` only while the module evaluates.
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const requireModule = createRequire(import.meta.url);
const COMPILED = new Map();
const FONT_METRICS_DATA = requireModule.resolve(
  fileURLToPath(new URL("../../crates/consorsoffice-app/ui/font-metrics-data.js", import.meta.url))
);
const SHEET_REFS = requireModule.resolve(
  fileURLToPath(new URL("../../crates/consorsoffice-app/ui/sheet-refs.js", import.meta.url))
);

function runModule(resolved, env) {
  let entry = COMPILED.get(resolved);
  if (!entry) {
    const code = fs.readFileSync(resolved, "utf8");
    const dir = path.dirname(resolved);
    const req = createRequire(resolved);
    const fn = vm.compileFunction(code, ["exports", "require", "module", "__filename", "__dirname"], {
      filename: resolved,
    });
    entry = { fn, req, dir };
    COMPILED.set(resolved, entry);
  }
  const modObj = { exports: {} };
  globalThis.__CONSORSOFFICE_HOST_ENV__ = env;
  try {
    entry.fn(modObj.exports, entry.req, modObj, resolved, entry.dir);
  } finally {
    delete globalThis.__CONSORSOFFICE_HOST_ENV__;
  }
  return env;
}

/** `modulePath` is an absolute path string or a `file:` URL. */
export function loadUiModule(modulePath, env) {
  const asPath = modulePath instanceof URL ? fileURLToPath(modulePath) : String(modulePath);
  const resolved = requireModule.resolve(asPath);
  if (resolved !== FONT_METRICS_DATA && env && typeof env === "object" && !env.__CONSORSOFFICE_FONT_METRICS_DATA__) {
    runModule(FONT_METRICS_DATA, env);
  }
  if (resolved !== SHEET_REFS && env && typeof env === "object" && !env.__CONSORSOFFICE_SHEET_REFS__) {
    runModule(SHEET_REFS, env);
  }
  return runModule(resolved, env);
}

const PERFORM_PARTS = [
  "copilot-perform-slide.js", "copilot-perform-sheet.js", "copilot-perform-ext.js", "copilot-perform-hwp.js", "copilot-perform-cite.js",
  // The pointer's real operation of the controls (PD-392), which `copilot-actions.js` creates next to the performer.
  "copilot-actuator.js", "copilot-real.js", "copilot-real-doc.js", "copilot-real-ext.js", "copilot-real-sheet.js", "copilot-real-slide.js", "copilot-real-turn.js",
];

/** The per-module parts the copilot performer (`copilot-perform.js`) reads when it is created, and the real-operation parts of the actions; load them before those. */
export function loadPerformParts(env) {
  for (const name of PERFORM_PARTS) loadUiModule(fileURLToPath(new URL("../../crates/consorsoffice-app/ui/" + name, import.meta.url)), env);
}
