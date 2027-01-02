import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { keepEditorPort } from "./webkit-dom/hwp.mjs";
import {
  GALLERY_BASELINES,
  GALLERY_PLATFORM_BASELINES,
  MAX_CHANNEL_DELTA,
  MAX_MISMATCH_RATIO,
  comparePng,
  decodePng,
  galleryBaselineFile,
  galleryBaselinePath,
} from "./webkit-dom/control-gallery.mjs";
import {
  MAX_SHARDS,
  WEBKIT_WASM_JSC_ENV,
  parseOnlyMode,
  parseShardSpec,
  runSteps,
  selectShardGroups,
  webkitLaunchOptions,
} from "./webkit-dom/support.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const RUN_SCRIPT = path.join(REPO, "scripts/webkit-dom/run.mjs");

test("parseShardSpec accepts empty/unset and valid 1-based <index>/<total> specs up to MAX_SHARDS", () => {
  assert.equal(MAX_SHARDS, 64);
  assert.equal(parseShardSpec(undefined), null);
  assert.equal(parseShardSpec(null), null);
  assert.equal(parseShardSpec(""), null);
  assert.deepEqual(parseShardSpec("1/1"), { index: 1, total: 1 });
  assert.deepEqual(parseShardSpec("1/4"), { index: 1, total: 4 });
  assert.deepEqual(parseShardSpec("4/4"), { index: 4, total: 4 });
  assert.deepEqual(parseShardSpec(`${MAX_SHARDS}/${MAX_SHARDS}`), { index: MAX_SHARDS, total: MAX_SHARDS });
});

test("parseShardSpec fails closed on out-of-range, malformed, or padded values", () => {
  const invalid = [
    " ",
    " 1/4",
    "1/4 ",
    "1 / 4",
    "0/4",
    "5/4",
    "1/0",
    "0/0",
    "-1/4",
    "+1/4",
    "1/-4",
    "01/4",
    "1/04",
    `1/${MAX_SHARDS + 1}`,
    `${MAX_SHARDS + 1}/${MAX_SHARDS + 1}`,
    "1/999999999999999999999",
    "1",
    "1/2/3",
    "a/b",
    "1.5/4",
    "NaN/4",
    123,
  ];
  for (const raw of invalid) {
    assert.throws(() => parseShardSpec(raw), /EO_SHARD/, `expected rejection for ${JSON.stringify(raw)}`);
  }
});

test("parseOnlyMode accepts unset/empty, zoom, hwp, hwp-missing, hwp-sort, gallery, prepush, pd489, pd490, pd492, pd493, pd494, pd495, pd498, and pd560, and fails closed on unknown modes", () => {
  assert.equal(parseOnlyMode(undefined), null);
  assert.equal(parseOnlyMode(null), null);
  assert.equal(parseOnlyMode(""), null);
  assert.equal(parseOnlyMode("zoom"), "zoom");
  assert.equal(parseOnlyMode("hwp"), "hwp");
  assert.equal(parseOnlyMode("hwp-memo"), "hwp-memo");
  assert.equal(parseOnlyMode("hwp-missing"), "hwp-missing");
  assert.equal(parseOnlyMode("hwp-sort"), "hwp-sort");
  assert.equal(parseOnlyMode("cursorp2"), "cursorp2");
  assert.equal(parseOnlyMode("gallery"), "gallery");
  assert.equal(parseOnlyMode("pd489"), "pd489");
  assert.equal(parseOnlyMode("pd490"), "pd490");
  assert.equal(parseOnlyMode("pd492"), "pd492");
  assert.equal(parseOnlyMode("pd493"), "pd493");
  assert.equal(parseOnlyMode("pd494"), "pd494");
  assert.equal(parseOnlyMode("pd495"), "pd495");
  assert.equal(parseOnlyMode("pd498"), "pd498");
  assert.equal(parseOnlyMode("pd560"), "pd560");
  assert.equal(parseOnlyMode("ribbonhome2"), "ribbonhome2");
  assert.equal(parseOnlyMode("phase3"), "phase3");
  assert.equal(parseOnlyMode("phase4"), "phase4");
  assert.equal(parseOnlyMode("phase5"), "phase5");
  assert.equal(parseOnlyMode("phase6"), "phase6");
  assert.equal(parseOnlyMode("prepush"), "prepush");
  for (const raw of [" ", "ZOOM", " zoom", "zoom ", "PD489", "sheet", "all", 42]) {
    assert.throws(() => parseOnlyMode(raw), /EO_ONLY/, `expected rejection for ${JSON.stringify(raw)}`);
  }
});

test("the control gallery baselines exist as 900x540 PNGs per platform and keep OS separation and 0.050% threshold (PD-1096)", () => {
  assert.equal(MAX_CHANNEL_DELTA, 3, "channel delta tolerance stays at 3");
  assert.equal(MAX_MISMATCH_RATIO, 0.0005, "mismatch threshold stays at 0.050%");
  assert.deepEqual(Object.keys(GALLERY_PLATFORM_BASELINES).sort((a, b) => a.localeCompare(b)), ["darwin", "linux"]);

  // Explicit platform selection rules: darwin uses unsuffixed macOS baselines, linux uses -linux baselines.
  assert.equal(galleryBaselineFile("light", "darwin"), "control-gallery-light.png");
  assert.equal(galleryBaselineFile("dark", "darwin"), "control-gallery-dark.png");
  assert.equal(galleryBaselineFile("light", "linux"), "control-gallery-light-linux.png");
  assert.equal(galleryBaselineFile("dark", "linux"), "control-gallery-dark-linux.png");
  assert.equal(path.basename(galleryBaselinePath("light", "darwin")), GALLERY_BASELINES.light);
  assert.equal(path.basename(galleryBaselinePath("dark", "darwin")), GALLERY_BASELINES.dark);
  assert.equal(path.basename(galleryBaselinePath("light", "linux")), "control-gallery-light-linux.png");
  assert.equal(path.basename(galleryBaselinePath("dark", "linux")), "control-gallery-dark-linux.png");
  if (Object.hasOwn(GALLERY_PLATFORM_BASELINES, process.platform)) {
    assert.equal(galleryBaselinePath("light"), galleryBaselinePath("light", process.platform));
    assert.equal(galleryBaselinePath("dark"), galleryBaselinePath("dark", process.platform));
  }

  // Fail closed on unsupported platforms or unknown themes (no silent cross-OS fallback).
  for (const badPlatform of ["win32", "freebsd", "", null, "Linux", "Darwin", "toString"]) {
    assert.throws(
      () => galleryBaselinePath("dark", badPlatform),
      /unsupported control gallery baseline platform/,
      `expected rejection for platform ${JSON.stringify(badPlatform)}`,
    );
  }
  for (const badTheme of ["sepia", "", null, "DARK", "toString"]) {
    assert.throws(
      () => galleryBaselinePath(badTheme, "linux"),
      /unknown control gallery theme/,
      `expected rejection for theme ${JSON.stringify(badTheme)}`,
    );
  }

  const byPlatform = {};
  for (const [platform, themes] of Object.entries(GALLERY_PLATFORM_BASELINES)) {
    byPlatform[platform] = {};
    for (const [theme, file] of Object.entries(themes)) {
      const fullPath = galleryBaselinePath(theme, platform);
      assert.equal(path.basename(fullPath), file);
      const buffer = fs.readFileSync(fullPath);
      byPlatform[platform][theme] = buffer;
      const decoded = decodePng(buffer);
      assert.deepEqual([decoded.width, decoded.height, decoded.channels], [900, 540, 4], `${platform}/${theme} baseline dimensions`);
      const same = comparePng(buffer, buffer);
      assert.equal(same.ok, true);
      assert.equal(same.mismatched, 0);
    }
    const differentTheme = comparePng(byPlatform[platform].light, byPlatform[platform].dark);
    assert.equal(differentTheme.ok, false);
    assert.ok(differentTheme.mismatched > 1000, `${platform}: light and dark baselines differ`);
  }

  // Guard against copying macOS captures into Linux baselines: each OS keeps its native WebKit baseline.
  const sha256 = (buf) => crypto.createHash("sha256").update(buf).digest("hex");
  for (const theme of Object.keys(GALLERY_BASELINES)) {
    assert.notEqual(
      sha256(byPlatform.darwin[theme]),
      sha256(byPlatform.linux[theme]),
      `${theme}: darwin and linux baselines must remain distinct OS captures`,
    );
    const crossOs = comparePng(byPlatform.darwin[theme], byPlatform.linux[theme]);
    assert.equal(crossOs.ok, false, `${theme}: darwin and linux baselines differ across OS font stacks`);
  }
});

test("selectShardGroups partitions multi-module steps with global round-robin, zero loss, and zero overlap", () => {
  const noop = async () => {};
  const groups = [
    { module: "SHEET", steps: [["s0", noop], ["s1", noop], ["s2", noop]] },
    { module: "DOC", steps: [["d3", noop], ["d4", noop]] },
    { module: "HWP", steps: [["h5", noop], ["h6", noop], ["h7", noop], ["h8", noop]] },
    { module: "PDF", steps: [["p9", noop]] },
  ];
  const expectedOrder = ["SHEET:s0", "SHEET:s1", "SHEET:s2", "DOC:d3", "DOC:d4", "HWP:h5", "HWP:h6", "HWP:h7", "HWP:h8", "PDF:p9"];

  // Unsharded returns the same groups.
  assert.equal(selectShardGroups(groups, null), groups);

  const seen = new Map();
  const perShardCounts = [];
  for (let index = 1; index <= 4; index += 1) {
    const selected = selectShardGroups(groups, { index, total: 4 });
    // Empty modules must be omitted.
    for (const g of selected) assert.ok(g.steps.length > 0);
    const ids = selected.flatMap((g) => g.steps.map(([name]) => `${g.module}:${name}`));
    perShardCounts.push(ids.length);
    // Relative order inside each shard matches the global order.
    let prevPos = -1;
    for (const id of ids) {
      const pos = expectedOrder.indexOf(id);
      assert.ok(pos > prevPos, `shard ${index} broke step order at ${id}`);
      prevPos = pos;
      assert.equal(seen.has(id), false, `duplicate step ${id} across shards`);
      seen.set(id, index);
    }
  }
  // Exact partition across all 4 shards.
  assert.deepEqual(perShardCounts, [3, 3, 2, 2]);
  assert.equal(seen.size, expectedOrder.length);
  // Global index 3 (DOC:d3) lands on shard 4 (3 % 4 === 3), proving cross-module interleaving.
  assert.equal(seen.get("DOC:d3"), 4);
  assert.equal(seen.get("PDF:p9"), 2);
});

test("selectShardGroups and runSteps fail closed when 0 steps are selected or shard spec is invalid", async () => {
  const noop = async () => {};
  assert.throws(() => selectShardGroups([], null), /no steps/i);
  assert.throws(() => selectShardGroups([{ module: "SHEET", steps: [] }], null), /no steps/i);
  assert.throws(
    () => selectShardGroups([{ module: "SHEET", steps: [["a", noop], ["b", noop]] }], { index: 3, total: 4 }),
    /selected 0 steps/,
  );
  assert.throws(
    () => selectShardGroups([{ module: "SHEET", steps: [["a", noop]] }], { index: 0, total: 4 }),
    /invalid shard/,
  );
  assert.throws(
    () => selectShardGroups([{ module: "SHEET", steps: [["a", noop]] }], { index: 1, total: MAX_SHARDS + 1 }),
    /invalid shard/,
  );

  let launchCalled = false;
  await assert.rejects(
    () =>
      runSteps({
        launch: async () => {
          launchCalled = true;
          throw new Error("should not launch");
        },
        baseUrl: "http://127.0.0.1:1",
        captureDir: path.join(REPO, ".scratch/unused-empty-run-steps"),
        groups: [],
      }),
    /no steps/i,
  );
  assert.equal(launchCalled, false, "runSteps must fail closed before launching browser");
});

test("webkit-dom run.mjs fails closed before browser/engine startup on invalid EO_SHARD, invalid EO_ONLY, or 0-step shard", () => {
  const cases = [
    { env: { EO_SHARD: "5/4" }, pattern: /EO_SHARD/ },
    { env: { EO_SHARD: "01/4" }, pattern: /EO_SHARD/ },
    { env: { EO_ONLY: "bogus" }, pattern: /EO_ONLY/ },
    { env: { EO_ONLY: "zoom", EO_SHARD: "64/64" }, pattern: /selected 0 steps/ },
  ];
  for (const { env, pattern } of cases) {
    assert.throws(
      () =>
        execFileSync(process.execPath, [RUN_SCRIPT], {
          env: { PATH: process.env.PATH || "", ...env },
          encoding: "utf8",
          stdio: "pipe",
        }),
      (err) => {
        assert.notEqual(err.status, 0);
        const combined = `${err.stdout || ""}\n${err.stderr || ""}`;
        assert.match(combined, pattern, `expected ${pattern} in output for ${JSON.stringify(env)}, got:\n${combined}`);
        return true;
      },
    );
  }
});

test("selectShardGroups preserves group initScript and runSteps installs it before page.goto and logs renderer crashes", async () => {
  const events = [];
  const initFn = () => {};
  const groups = selectShardGroups(
    [{ module: "HWP", initScript: initFn, steps: [["ok-step", async () => { events.push("body-ok"); }], ["crash-step", async () => { events.push("body-crash"); }]] }],
    { index: 1, total: 1 },
  );
  assert.equal(groups[0].initScript, initFn, "sharding must preserve group.initScript");

  const captureDir = fs.mkdtempSync(path.join(os.tmpdir(), "eo-webkit-dom-unit-"));
  let stepIndex = 0;
  const fakeLaunch = async () => ({
    async newContext() {
      const listeners = new Map();
      const current = stepIndex++;
      const page = {
        setDefaultTimeout() {},
        on(event, fn) {
          const list = listeners.get(event) || [];
          list.push(fn);
          listeners.set(event, list);
        },
        async addInitScript(fn) {
          events.push(`addInitScript:${fn === initFn}`);
        },
        async goto(url) {
          events.push(`goto:${url}`);
        },
        async waitForSelector(sel) {
          events.push(`wait:${sel}`);
          if (current === 1) {
            for (const fn of listeners.get("crash") || []) fn();
            throw new Error("Target page, context or browser has been closed");
          }
        },
        frames() { return []; },
        async screenshot() {},
        async evaluate() { return ""; },
      };
      return {
        async newPage() { return page; },
        async close() {
          for (const fn of listeners.get("close") || []) fn();
        },
      };
    },
    async close() {},
  });

  try {
    const failed = await runSteps({ launch: fakeLaunch, baseUrl: "http://127.0.0.1:9999", captureDir, groups });
    assert.equal(failed, 1);
    assert.deepEqual(events.slice(0, 4), [
      "addInitScript:true",
      "goto:http://127.0.0.1:9999/?module=HWP&win=webkit-dom",
      "wait:#hwp-frame",
      "body-ok",
    ]);
    const capture = fs.readFileSync(path.join(captureDir, "hwp-crash-step.txt"), "utf8");
    assert.match(capture, /\[page-crash\]/, "renderer crash must be recorded in failure capture");
    assert.doesNotMatch(capture, /\[page-close\]/, "expected context close during cleanup must not log spurious page-close");
  } finally {
    fs.rmSync(captureDir, { recursive: true, force: true });
  }
});

test("runSteps reports a skipped HWP step when the editor bundle is missing instead of counting it passed", async () => {
  const captureDir = fs.mkdtempSync(path.join(os.tmpdir(), "eo-webkit-dom-skip-"));
  const lines = [];
  const originalLog = console.log;
  let bodyRan = false;
  console.log = (...args) => lines.push(args.join(" "));
  const fakeLaunch = async () => ({
    async newContext() {
      const page = {
        setDefaultTimeout() {},
        on() {},
        async addInitScript() {},
        async goto() {},
        async evaluate() { return { ok: false, status: 404 }; },
        async waitForSelector() { throw new Error("waitForSelector must not run without a bundle"); },
        frames() { return []; },
      };
      return { async newPage() { return page; }, async close() {} };
    },
    async close() {},
  });
  try {
    const failed = await runSteps({
      launch: fakeLaunch,
      baseUrl: "http://127.0.0.1:9999",
      captureDir,
      groups: [{ module: "HWP", steps: [["missing-bundle", async () => { bodyRan = true; }]] }],
    });
    assert.equal(failed, 0);
    assert.equal(bodyRan, false, "the step body does not run without the editor bundle");
    assert.ok(lines.some((line) => line.startsWith("skip hwp: missing-bundle") && line.includes("hwp-studio/index.html 404")), `explicit skip line: ${JSON.stringify(lines)}`);
    assert.equal(lines.at(-1), "1 step(s) skipped");
  } finally {
    console.log = originalLog;
    fs.rmSync(captureDir, { recursive: true, force: true });
  }
});

test("keepEditorPort wraps MessageChannel only in the top window and skips child frames", () => {
  const prevWindow = globalThis.window;
  try {
    class FakeChannel {
      constructor() {
        this.port1 = { postMessage() {}, addEventListener() {}, removeEventListener() {} };
      }
    }
    // Child frame: window !== window.top -> no-op.
    const child = { top: {}, MessageChannel: FakeChannel };
    globalThis.window = child;
    keepEditorPort();
    assert.equal(child.MessageChannel, FakeChannel);
    assert.equal(child.__eoCall, undefined);

    // Top frame: window === window.top -> installs __eoCall and captures port1/sessionId.
    const top = { MessageChannel: FakeChannel };
    top.top = top;
    globalThis.window = top;
    keepEditorPort();
    assert.notEqual(top.MessageChannel, FakeChannel);
    assert.equal(typeof top.__eoCall, "function");
    const ch = new top.MessageChannel();
    ch.port1.postMessage({ sessionId: "sess-1" });
    assert.equal(top.__eoPort, ch.port1);
    assert.equal(top.__eoSession, "sess-1");
  } finally {
    if (prevWindow === undefined) delete globalThis.window;
    else globalThis.window = prevWindow;
  }
});

test("webkitLaunchOptions applies deterministic JSC Wasm defaults and preserves explicit overrides", () => {
  const defaults = webkitLaunchOptions({ PATH: "/usr/bin", JSC_useWasmIPInt: "" });
  assert.equal(defaults.env.PATH, "/usr/bin");
  for (const [key, value] of Object.entries(WEBKIT_WASM_JSC_ENV)) {
    assert.equal(defaults.env[key], value, `default ${key} must be ${value}`);
  }
  const overridden = webkitLaunchOptions({ JSC_useOMGJIT: "true", JSC_useWasmIPInt: "true" });
  assert.equal(overridden.env.JSC_useOMGJIT, "true");
  assert.equal(overridden.env.JSC_useWasmIPInt, "true");
  assert.equal(overridden.env.JSC_useConcurrentJIT, "false");
  assert.equal(overridden.env.JSC_useWasmFastMemory, "false");
});

test("selectShardGroups preserves recycleWeight and runSteps recycles browser by step weight budget", async () => {
  const groups = selectShardGroups(
    [{
      module: "HWP",
      recycleWeight: 10,
      steps: [
        ["s1", async () => {}],
        ["s2", async () => {}],
        ["s3", async () => {}],
        ["s4", async () => {}],
        ["s5", async () => {}],
      ],
    }],
    { index: 1, total: 1 },
  );
  assert.equal(groups[0].recycleWeight, 10);

  const captureDir = fs.mkdtempSync(path.join(os.tmpdir(), "eo-webkit-dom-recycle-"));
  let launches = 0;
  let closes = 0;
  const fakeLaunch = async () => {
    launches += 1;
    return {
      async newContext() {
        const page = {
          setDefaultTimeout() {},
          on() {},
          async addInitScript() {},
          async goto() {},
          async waitForSelector() {},
          frames() { return []; },
        };
        return { async newPage() { return page; }, async close() {} };
      },
      async close() { closes += 1; },
    };
  };
  try {
    const failed = await runSteps({ launch: fakeLaunch, baseUrl: "http://127.0.0.1:9999", captureDir, groups });
    assert.equal(failed, 0);
    // Budget 20 with weight 10: s1(10), s2(20), recycle before s3(10), s4(20), recycle before s5(10) -> 3 launches.
    assert.equal(launches, 3);
    assert.equal(closes, 3);
  } finally {
    fs.rmSync(captureDir, { recursive: true, force: true });
  }
});

test("runSteps recycles before a heavy group when adding its weight would exceed RECYCLE_EVERY", async () => {
  const docSteps = Array.from({ length: 15 }, (_, i) => [`d${i}`, async () => {}]);
  const groups = [
    { module: "DOC", steps: docSteps },
    { module: "HWP", recycleWeight: 10, steps: [["h1", async () => {}], ["h2", async () => {}]] },
    { module: "SLIDE", steps: [["sl1", async () => {}]] },
  ];
  const captureDir = fs.mkdtempSync(path.join(os.tmpdir(), "eo-webkit-dom-transition-"));
  const batches = [];
  let currentBatch = null;
  const fakeLaunch = async () => {
    currentBatch = [];
    batches.push(currentBatch);
    return {
      async newContext() {
        const page = {
          setDefaultTimeout() {},
          on() {},
          async addInitScript() {},
          async goto(url) {
            currentBatch.push(new URL(url).searchParams.get("module"));
          },
          async waitForSelector() {},
          frames() { return []; },
        };
        return { async newPage() { return page; }, async close() {} };
      },
      async close() {},
    };
  };
  try {
    const failed = await runSteps({ launch: fakeLaunch, baseUrl: "http://127.0.0.1:9999", captureDir, groups });
    assert.equal(failed, 0);
    // 15 DOC (budget 15), then HWP weight 10 would exceed 20 -> recycle before h1!
    // h1+h2 fill budget 20 -> recycle before SLIDE sl1!
    assert.equal(batches.length, 3);
    assert.equal(batches[0].length, 15);
    assert.deepEqual(batches[1], ["HWP", "HWP"]);
    assert.deepEqual(batches[2], ["SLIDE"]);
  } finally {
    fs.rmSync(captureDir, { recursive: true, force: true });
  }
});

test("webkit-dom steps never hardcode Meta+ keyboard shortcuts without platform branching", () => {
  const dir = path.join(REPO, "scripts/webkit-dom");
  const offenders = [];
  for (const name of fs.readdirSync(dir)) {
    if (!name.endsWith(".mjs")) continue;
    const text = fs.readFileSync(path.join(dir, name), "utf8");
    const lines = text.split(/\r?\n/);
    for (let i = 0; i < lines.length; i += 1) {
      if (/keyboard\.press\(\s*["']Meta\+/.test(lines[i])) {
        offenders.push(`${name}:${i + 1}: ${lines[i].trim()}`);
      }
    }
  }
  assert.deepEqual(
    offenders,
    [],
    `use platform-aware shortcut (darwin ? "Meta+..." : "Control+...") or ControlOrMeta+ instead of hardcoded Meta+: ${offenders.join("; ")}`,
  );
});
