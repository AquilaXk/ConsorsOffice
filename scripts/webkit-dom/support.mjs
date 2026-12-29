// Support for scripts/webkit-dom/run.mjs (PD-281): the WebUI in a real WebKit (the engine of the macOS app's web view)
// against the real engine. `consorsoffice-app --serve` serves the page and answers the IPC; the browser is driven by
// `playwright-core`, which is not a dependency of the repository: the CI job installs the pinned version into a
// directory of its own and `EO_PW_DIR` points at it (DEVELOPMENT.md has the local command). Without the engine binary,
// the package or the browser the run fails: this suite is a gate of its own job, not an optional test.
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

export const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const STEP_TIMEOUT_MS = 8000;
const exe = process.platform === "win32" ? "consorsoffice-app.exe" : "consorsoffice-app";
export const MAX_SHARDS = 64;
const SHARD_SPEC_RE = /^([1-9]\d*)\/([1-9]\d*)$/;

/** Parses `EO_SHARD=<index>/<total>` strictly (1 <= index <= total <= MAX_SHARDS); empty/unset returns null. */
export function parseShardSpec(raw) {
  if (raw === undefined || raw === null || raw === "") return null;
  if (typeof raw !== "string") throw new Error("invalid EO_SHARD: expected string");
  const match = SHARD_SPEC_RE.exec(raw);
  if (!match) {
    throw new Error(`invalid EO_SHARD=${JSON.stringify(raw)}: expected <index>/<total> with positive integers`);
  }
  const index = Number(match[1]);
  const total = Number(match[2]);
  if (!Number.isSafeInteger(index) || !Number.isSafeInteger(total) || total > MAX_SHARDS || index > total) {
    throw new Error(`invalid EO_SHARD=${JSON.stringify(raw)}: require 1 <= index <= total <= ${MAX_SHARDS}`);
  }
  return { index, total };
}

/** Parses `EO_ONLY` strictly: unset/empty returns null, `"zoom"`, `"hwp"`, `"hwp-memo"`, `"hwp-missing"`, `"hwp-sort"`, `"cursorp2"`, `"gallery"`, `"pd489"`, `"pd490"`, `"pd492"`, `"pd493"`, `"pd494"`, `"pd495"`, `"pd498"`, `"pd560"`, `"ribbonhome2"`, `"phase3"`, `"phase4"`, `"phase5"`, `"phase6"`, or `"prepush"` allowed, anything else fails closed. */
export function parseOnlyMode(raw) {
  if (raw === undefined || raw === null || raw === "") return null;
  if (raw === "zoom" || raw === "hwp" || raw === "hwp-memo" || raw === "hwp-missing" || raw === "hwp-sort" || raw === "cursorp2" || raw === "gallery" || raw === "pd489" || raw === "pd490" || raw === "pd492" || raw === "pd493" || raw === "pd494" || raw === "pd495" || raw === "pd498" || raw === "pd560" || raw === "ribbonhome2" || raw === "phase3" || raw === "phase4" || raw === "phase5" || raw === "phase6" || raw === "prepush") return raw;
  throw new Error(`unsupported EO_ONLY=${JSON.stringify(raw)}: expected "zoom", "hwp", "hwp-memo", "hwp-missing", "hwp-sort", "cursorp2", "gallery", "pd489", "pd490", "pd492", "pd493", "pd494", "pd495", "pd498", "pd560", "ribbonhome2", "phase3", "phase4", "phase5", "phase6", or "prepush"`);
}

/**
 * Round-robin partitions step groups across `shard.total` shards and returns the subset for `shard.index` (1-based).
 * A single global step counter across modules interleaves heavy and light modules evenly while preserving order.
 * Fails closed when `groups` has 0 steps or when the requested shard selects 0 steps.
 */
export function selectShardGroups(groups, shard) {
  let totalSteps = 0;
  for (const group of groups) totalSteps += group.steps.length;
  if (totalSteps === 0) throw new Error("webkit-dom: no steps selected");
  if (shard === undefined || shard === null) return groups;
  if (
    typeof shard !== "object" ||
    !Number.isInteger(shard.index) ||
    !Number.isInteger(shard.total) ||
    shard.index < 1 ||
    shard.total < 1 ||
    shard.total > MAX_SHARDS ||
    shard.index > shard.total
  ) {
    throw new Error(`invalid shard spec: ${JSON.stringify(shard)}`);
  }
  const targetRemainder = shard.index - 1;
  let globalIndex = 0;
  let selectedCount = 0;
  const out = [];
  for (const group of groups) {
    const kept = [];
    for (const step of group.steps) {
      if (globalIndex % shard.total === targetRemainder) {
        kept.push(step);
        selectedCount += 1;
      }
      globalIndex += 1;
    }
    if (kept.length > 0) out.push({ ...group, steps: kept });
  }
  if (selectedCount === 0) {
    throw new Error(`EO_SHARD=${shard.index}/${shard.total} selected 0 steps out of ${totalSteps}`);
  }
  return out;
}

/** The engine binary: `EO_APP`, else the debug build of `target-193` or `target` in this checkout. */
export function findEngine() {
  const found = [process.env.EO_APP, ...["target-193", "target"].map((dir) => path.join(REPO, dir, "debug", exe))].find((file) => file && fs.existsSync(file));
  if (!found) throw new Error("no consorsoffice-app binary: build it (cargo build -p consorsoffice-app) or set EO_APP");
  return found;
}

/** `playwright-core` from the directory named by `EO_PW_DIR`. */
export function loadPlaywright() {
  const dir = process.env.EO_PW_DIR;
  if (!dir) throw new Error("EO_PW_DIR is not set: install playwright-core into a directory and point EO_PW_DIR at it");
  return createRequire(path.join(path.resolve(dir), "package.json"))("playwright-core");
}

function freePort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
}

/** Starts `consorsoffice-app --serve` on a free port and waits until it answers; `stop()` ends exactly this process. */
export async function startEngine(app) {
  const port = await freePort();
  const proc = spawn(app, ["--serve", String(port)], { stdio: "ignore" });
  const exited = new Promise((resolve) => proc.once("exit", resolve));
  const stop = async () => {
    if (proc.exitCode === null && proc.signalCode === null) {
      try { proc.kill(); } catch { /* noop */ }
      let killTimer = null;
      let hardTimer = null;
      try {
        await Promise.race([
          exited,
          new Promise((resolve) => {
            killTimer = setTimeout(() => { try { proc.kill("SIGKILL"); } catch { /* noop */ } }, 3000);
            killTimer.unref?.();
            hardTimer = setTimeout(() => { try { proc.kill("SIGKILL"); } catch { /* noop */ } resolve(); }, 5000);
            hardTimer.unref?.();
          }),
        ]);
      } finally {
        clearTimeout(killTimer);
        clearTimeout(hardTimer);
      }
    }
    try { proc.unref?.(); } catch { /* noop */ }
  };
  for (let i = 0; i < 100; i += 1) {
    if (proc.exitCode !== null) throw new Error(`the engine exited with ${proc.exitCode}`);
    try {
      if ((await fetch(`http://127.0.0.1:${port}/`)).ok) return { port, stop };
    } catch { /* still starting */ }
    await sleep(100);
  }
  await stop();
  throw new Error("the engine did not answer");
}

/**
 * Runs the steps in order, each on a fresh page of `module` (a step cannot disturb the next), and keeps going after a
 * failure so one run lists every broken step. A failed step leaves a screenshot, the page text and the console lines in
 * `captureDir`. Returns the number of failed steps.
 *
 * The browser is started by `launch` and replaced every `RECYCLE_EVERY` steps: one WebKit process that has opened about
 * 58 contexts stops loading the next page (`page.goto` runs into its timeout with no failed request, while the engine
 * keeps answering), so a suite longer than that failed on whichever step happened to be the 59th.
 */
const RECYCLE_EVERY = 20;

/**
 * Deterministic JavaScriptCore Wasm runtime defaults for WebKit DOM verification:
 * - Disables Wasm IPInt, OMG tier-up, concurrent JIT threads, and signal-based FastMemory so
 *   WebKit runs the 15.7 MB HWP WASM module on synchronous BBQ JIT with explicit bounds checks.
 *   On Linux x86_64 WebKit r2215, IPInt/OMG/concurrent tier-up corrupts linear memory and
 *   registers non-deterministically inside pure-safe-Rust `HwpDocument::new` (dlmalloc metadata
 *   panics, capacity overflows, null-reference/OOB traps, and unhandled SIGSEGV renderer crashes).
 * - Explicit caller overrides in `baseEnv` are preserved.
 */
export const WEBKIT_WASM_JSC_ENV = Object.freeze({
  JSC_useWasmIPInt: "false",
  JSC_useOMGJIT: "false",
  JSC_useConcurrentJIT: "false",
  JSC_useWasmFastMemory: "false",
});

export function webkitLaunchOptions(baseEnv = process.env) {
  const env = { ...baseEnv };
  for (const [key, value] of Object.entries(WEBKIT_WASM_JSC_ENV)) {
    if (env[key] === undefined || env[key] === "") env[key] = value;
  }
  return { env };
}

/** A step that cannot run in this checkout (for example a generated editor bundle that was not built). */
export class StepSkip extends Error {
  constructor(reason) {
    super(reason);
    this.name = "StepSkip";
  }
}

/** One step on a fresh page of its module; true when it passed, false on failure, "skipped" without a required bundle. */
async function runStep(browser, { baseUrl, captureDir, module, initScript, name, body }) {
  const context = await browser.newContext({ viewport: { width: 1100, height: 700 } });
  const page = await context.newPage();
  page.setDefaultTimeout(STEP_TIMEOUT_MS);
  const log = [];
  let crashed = false;
  let closing = false;
  page.on("crash", () => {
    crashed = true;
    const line = "[page-crash] WebKit renderer process terminated unexpectedly";
    log.push(line);
    console.log(`     ${module.toLowerCase()}: ${line}`);
  });
  page.on("close", () => {
    if (!closing) {
      const line = "[page-close] page closed before context teardown";
      log.push(line);
      console.log(`     ${module.toLowerCase()}: ${line}`);
    }
  });
  page.on("console", (msg) => {
    const line = `[${msg.type()}] ${msg.text()}`;
    log.push(line);
    // Engine panics and recovery events must reach the job log, not only the failure capture.
    if (msg.type() === "error" && (line.includes("panicked at") || line.includes("[hwp-wasm-recovery]"))) {
      console.log(`     ${module.toLowerCase()}: ${line}`);
    }
  });
  page.on("pageerror", (err) => log.push(`[pageerror] ${err.message}`));
  const started = Date.now();
  try {
    if (initScript) await page.addInitScript(initScript);
    await page.goto(`${baseUrl}/?module=${module}&win=webkit-dom`);
    if (module === "HWP" && typeof page.evaluate === "function") {
      const bundle = await page.evaluate(async () => {
        try {
          const res = await fetch("./hwp-studio/index.html", { cache: "no-store" });
          return { ok: res.ok, status: res.status };
        } catch {
          return { ok: false, status: 0 };
        }
      }).catch(() => null);
      if (bundle && bundle.ok === false) {
        throw new StepSkip(`the HWP editor bundle is missing (./hwp-studio/index.html ${bundle.status || "unreachable"}): run node scripts/build-hwp-studio.mjs first`);
      }
    }
    await page.waitForSelector({ START: "#home-screen", SHEET: "#pane-sheet td[data-cell]", HWP: "#hwp-frame", BASE: "#pane-base .base-grid-table", BOARD: "#board-viewport", SLIDE: "#slide-thumb-list .slide-thumb", PDF: "#pane-pdf" }[module] || "#doc-editor");
    await body(page, captureDir);
    const recoveries = [];
    for (const frame of page.frames()) {
      const found = await frame.evaluate(() => {
        const list = Array.isArray(window.__eoWasmRecoveries) ? window.__eoWasmRecoveries : [];
        return list.map((item) => `${item?.method}: ${item?.message}`);
      }).catch(() => []);
      recoveries.push(...found);
    }
    if (recoveries.length > 0) {
      throw new Error(`WASM recovery happened during the step:\n${recoveries.join("\n")}`);
    }
    console.log(`ok   ${module.toLowerCase()}: ${name} (${Date.now() - started} ms)`);
    return true;
  } catch (err) {
    if (err instanceof StepSkip) {
      console.log(`skip ${module.toLowerCase()}: ${name} (${err.message})`);
      return "skipped";
    }
    const suffix = crashed ? " (renderer process crashed)" : "";
    console.log(`FAIL ${module.toLowerCase()}: ${name}${suffix}\n     ${String(err.message).split("\n").join("\n     ")}`);
    const stem = path.join(captureDir, `${module.toLowerCase()}-${name.replace(/[^\w가-힣]+/g, "-")}`);
    await page.screenshot({ path: `${stem}.png` }).catch(() => {});
    const text = await page.evaluate(() => document.body.innerText).catch(() => "");
    fs.writeFileSync(`${stem}.txt`, `${err.stack}\n\n--- console ---\n${log.join("\n")}\n\n--- page text ---\n${text}\n`);
    return false;
  } finally {
    closing = true;
    await context.close();
  }
}

export async function runSteps({ launch, baseUrl, captureDir, groups }) {
  let totalSteps = 0;
  for (const group of groups) totalSteps += group.steps.length;
  if (totalSteps === 0) throw new Error("webkit-dom: no steps to run");
  fs.mkdirSync(captureDir, { recursive: true });
  let failed = 0;
  let skipped = 0;
  let budgetUsed = 0;
  let browser = await launch();
  try {
    for (const { module, initScript, recycleWeight, steps } of groups) {
      const weight = Number.isInteger(recycleWeight) && recycleWeight > 0 ? recycleWeight : 1;
      for (const [name, body] of steps) {
        if (budgetUsed > 0 && budgetUsed + weight > RECYCLE_EVERY) {
          await browser.close();
          browser = await launch();
          budgetUsed = 0;
        }
        budgetUsed += weight;
        const outcome = await runStep(browser, { baseUrl, captureDir, module, initScript, name, body });
        if (outcome === false) failed += 1;
        else if (outcome === "skipped") skipped += 1;
      }
    }
  } finally {
    await browser.close();
  }
  if (skipped > 0) console.log(`${skipped} step(s) skipped`);
  return failed;
}

/** Delivers a paste to the focused element with the given clipboard formats; resolves to whether the page took it over. */
export const paste = (page, formats) =>
  page.evaluate((entries) => {
    const data = new DataTransfer();
    for (const [type, value] of entries) data.setData(type, value);
    const event = new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true });
    document.activeElement.dispatchEvent(event);
    return event.defaultPrevented;
  }, Object.entries(formats));

/**
 * The colors of the device pixels `points` (`{ name: [x, y] }`) of a real screenshot of the page, as `{ name: [r, g, b] }`.
 * The screenshot is drawn into a canvas of the page and read back, so what is measured is what the browser painted,
 * not what the style says.
 */
export async function pixelsAt(page, points) {
  const png = (await page.screenshot()).toString("base64");
  return page.evaluate(async ([data, at]) => {
    const image = new Image();
    image.src = `data:image/png;base64,${data}`;
    await image.decode();
    const canvas = document.createElement("canvas");
    canvas.width = image.width;
    canvas.height = image.height;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    ctx.drawImage(image, 0, 0);
    return Object.fromEntries(Object.entries(at).map(([name, [x, y]]) => [name, [...ctx.getImageData(x, y, 1, 1).data.slice(0, 3)]]));
  }, [png, points]);
}

export const tempCaptureDir =() => fs.mkdtempSync(path.join(os.tmpdir(), "eo-webkit-dom-"));

/** The grid density the page draws with (`sheet-grid.js` exposes the constants it shares with the stylesheet tokens). */
export const sheetGridMetrics = (page) => page.evaluate(() => {
  const metrics = window.__CONSORSOFFICE_SHEET_GRID_METRICS__;
  if (!metrics) throw new Error("sheet grid metrics are not exposed");
  return { rowH: metrics.ROW_H, headH: metrics.HEAD_H, rowHeadW: metrics.ROW_HEAD_W, colW: metrics.DEFAULT_COL_W };
});

/**
 * A screen point for the stage's own model coordinates (960x540 by default), measured against the visible box of the
 * slide column and the viewport. The result says whether that point is visible and hits the stage itself, so a test
 * starts a pointer gesture inside the part the user can actually see instead of a fixed px offset from the stage box.
 */
export const slideStagePoint = (page, modelX, modelY) => page.evaluate(([mx, my]) => {
  const stage = document.getElementById("slide-stage-box");
  const clip = document.querySelector(".slide-main-col");
  if (!stage || !clip) throw new Error("slide stage or column is missing");
  const size = window.__CONSORSOFFICE_SLIDE_CANVAS__?.stageSize?.() || { w: 960, h: 540 };
  const sr = stage.getBoundingClientRect();
  const cr = clip.getBoundingClientRect();
  const visible = {
    left: Math.max(sr.left, cr.left, 0),
    top: Math.max(sr.top, cr.top, 0),
    right: Math.min(sr.right, cr.right, window.innerWidth),
    bottom: Math.min(sr.bottom, cr.bottom, window.innerHeight),
  };
  const x = sr.left + (mx / size.w) * sr.width;
  const y = sr.top + (my / size.h) * sr.height;
  const hit = document.elementFromPoint(x, y);
  return {
    x, y, model: { w: size.w, h: size.h }, visible,
    inside: x >= visible.left && x <= visible.right && y >= visible.top && y <= visible.bottom,
    hitInsideStage: Boolean(hit && (hit === stage || stage.contains(hit))),
    stage: { left: sr.left, top: sr.top, right: sr.right, bottom: sr.bottom },
    clip: { left: cr.left, top: cr.top, right: cr.right, bottom: cr.bottom },
  };
}, [modelX, modelY]);
