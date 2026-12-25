#!/usr/bin/env node
/**
 * Shell UI bundle, cold-startup, and interaction-latency benchmark in real WebKit (PD-538).
 *
 * Usage:
 *   EO_PW_DIR=/path/to/playwright-core PLAYWRIGHT_BROWSERS_PATH=/path/to/cache \
 *     node scripts/bench-shell-ui.mjs [--runs 9] [--boot-runs 5] [--json out.json] [--shots prefix]
 */

import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";
import { findEngine, loadPlaywright, startEngine, webkitLaunchOptions } from "./webkit-dom/support.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const UI_DIR = path.join(REPO, "crates/consorsoffice-app/ui");

const argv = process.argv.slice(2);
function flag(name, fallback) {
  const idx = argv.indexOf(`--${name}`);
  return idx >= 0 && idx + 1 < argv.length ? argv[idx + 1] : fallback;
}

const RUNS = Math.max(1, Number(flag("runs", "9")) || 9);
const BOOT_RUNS = Math.max(1, Number(flag("boot-runs", "5")) || 5);
const JSON_OUT = flag("json", "");
const SHOTS_PREFIX = flag("shots", "");

function walkUiFiles(dir, prefix = "", out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (rel === "hwp-studio" || entry.name.startsWith(".")) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walkUiFiles(full, rel, out);
    else if (entry.isFile()) out.push({ rel, full });
  }
  return out;
}

function measureBundle() {
  const files = walkUiFiles(UI_DIR).sort((a, b) => a.rel.localeCompare(b.rel));
  const summary = {
    fileCount: 0,
    totalRawBytes: 0,
    totalGzipBytes: 0,
    jsRawBytes: 0,
    jsGzipBytes: 0,
    cssRawBytes: 0,
    htmlRawBytes: 0,
    solidRuntimeRawBytes: 0,
    solidRuntimeGzipBytes: 0,
    solidBridgeRawBytes: 0,
    solidBridgeGzipBytes: 0,
    paletteRawBytes: 0,
  };
  for (const { rel, full } of files) {
    if (rel.endsWith("PROVENANCE.json") || rel.endsWith("LICENSE.txt") || rel.endsWith("OFL.txt")) continue;
    const buf = fs.readFileSync(full);
    const gz = zlib.gzipSync(buf, { level: 9 }).length;
    summary.fileCount += 1;
    summary.totalRawBytes += buf.length;
    summary.totalGzipBytes += gz;
    if (rel.endsWith(".js") || rel.endsWith(".mjs")) {
      summary.jsRawBytes += buf.length;
      summary.jsGzipBytes += gz;
    } else if (rel.endsWith(".css")) {
      summary.cssRawBytes += buf.length;
    } else if (rel.endsWith(".html")) {
      summary.htmlRawBytes += buf.length;
    }
    if (rel.startsWith("vendor/solid-js/")) {
      summary.solidRuntimeRawBytes += buf.length;
      summary.solidRuntimeGzipBytes += gz;
    }
    if (rel === "solid-boot.js" || rel === "solid-island.js") {
      summary.solidBridgeRawBytes += buf.length;
      summary.solidBridgeGzipBytes += gz;
    }
    if (rel === "app-palette.js") {
      summary.paletteRawBytes += buf.length;
    }
  }
  return summary;
}

function stats(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const p95Idx = Math.min(sorted.length - 1, Math.ceil(sorted.length * 0.95) - 1);
  return {
    best: Number(sorted[0].toFixed(3)),
    median: Number(sorted[sorted.length >> 1].toFixed(3)),
    p95: Number(sorted[p95Idx].toFixed(3)),
  };
}

async function measureStartup(browser, baseUrl) {
  const domInteractiveList = [];
  const dclList = [];
  const loadList = [];
  const readyList = [];
  let solidLoadedRuns = 0;
  for (let i = 0; i < BOOT_RUNS; i += 1) {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await context.newPage();
    const t0 = performance.now();
    await page.goto(`${baseUrl}/?module=DOC&win=bench-boot-${i}`, { waitUntil: "load" });
    await page.waitForFunction(() => Boolean(document.getElementById("btn-command-palette") && document.getElementById("doc-editor")));
    const readyMs = performance.now() - t0;
    const nav = await page.evaluate(() => {
      const entry = performance.getEntriesByType("navigation")[0];
      const legacy = performance.timing;
      const legacyBase = legacy && legacy.navigationStart > 0 ? legacy.navigationStart : 0;
      const dcl = entry && entry.domContentLoadedEventEnd > 0
        ? entry.domContentLoadedEventEnd
        : legacyBase && legacy.domContentLoadedEventEnd > legacyBase
          ? legacy.domContentLoadedEventEnd - legacyBase
          : 0;
      const domInteractive = entry && entry.domInteractive > 0
        ? entry.domInteractive
        : legacyBase && legacy.domInteractive > legacyBase
          ? legacy.domInteractive - legacyBase
          : 0;
      return {
        domInteractive,
        dcl,
        load: entry ? entry.loadEventEnd : 0,
        hasSolid: Boolean(globalThis.__CONSORSOFFICE_SOLID__),
      };
    });
    domInteractiveList.push(nav.domInteractive);
    dclList.push(nav.dcl);
    loadList.push(nav.load);
    readyList.push(readyMs);
    if (nav.hasSolid) solidLoadedRuns += 1;
    await context.close();
  }
  return {
    solidLoadedRuns,
    domInteractiveMs: stats(domInteractiveList),
    domContentLoadedMs: stats(dclList),
    loadMs: stats(loadList),
    workspaceReadyMs: stats(readyList),
  };
}

async function measureInteractions(browser, baseUrl) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();
  await page.goto(`${baseUrl}/?module=DOC&win=bench-interact`, { waitUntil: "load" });
  await page.waitForFunction(() => Boolean(document.getElementById("btn-command-palette") && document.getElementById("cmd-palette-modal")));

  if (SHOTS_PREFIX) {
    const shotsDir = path.dirname(SHOTS_PREFIX);
    fs.mkdirSync(shotsDir, { recursive: true });
    for (const theme of ["light", "dark"]) {
      await page.evaluate((mode) => {
        document.documentElement.dataset.themeMode = mode;
        document.documentElement.dataset.themeEffective = mode;
        document.documentElement.style.colorScheme = mode;
        const modal = document.getElementById("cmd-palette-modal");
        const input = document.getElementById("cmd-search-input");
        if (modal?.open) modal.close();
        if (input) input.value = "";
        document.getElementById("btn-command-palette")?.click();
      }, theme);
      await page.waitForFunction(() => document.getElementById("cmd-palette-modal")?.open === true && document.querySelectorAll("#cmd-palette-list .cp-item").length > 0);
      await page.screenshot({ path: `${SHOTS_PREFIX}-palette-${theme}.png` });
      await page.evaluate(() => {
        document.getElementById("cmd-palette-modal")?.close();
      });
    }
    await page.evaluate(() => {
      document.documentElement.dataset.themeMode = "light";
      document.documentElement.dataset.themeEffective = "light";
      document.documentElement.style.colorScheme = "light";
    });
  }

  const results = await page.evaluate(async (runs) => {
    const btnPalette = document.getElementById("btn-command-palette");
    const modal = document.getElementById("cmd-palette-modal");
    const input = document.getElementById("cmd-search-input");
    const list = document.getElementById("cmd-palette-list");
    const btnCopilot = document.getElementById("btn-copilot-toggle");

    function observeList(fn) {
      let added = 0;
      let removed = 0;
      let attrs = 0;
      const mo = new MutationObserver((records) => {
        for (const r of records) {
          if (r.type === "childList") {
            added += r.addedNodes.length;
            removed += r.removedNodes.length;
          } else if (r.type === "attributes") {
            attrs += 1;
          }
        }
      });
      mo.observe(list, { childList: true, subtree: true, attributes: true });
      const t0 = performance.now();
      fn();
      const dt = performance.now() - t0;
      const pending = mo.takeRecords();
      mo.disconnect();
      for (const r of pending) {
        if (r.type === "childList") {
          added += r.addedNodes.length;
          removed += r.removedNodes.length;
        } else if (r.type === "attributes") {
          attrs += 1;
        }
      }
      return { dt, added, removed, attrs };
    }

    const queries = ["표", "표 ", "저장", "쪽", "서식", "없는명령xyz", ""];
    const openTimes = [];
    const filterTimes = [];
    const navTimes = [];
    const menuTimes = [];
    const panelTimes = [];
    let filterMutations = null;
    let navMutations = null;
    let openMutations = null;

    // Warm up once
    btnPalette.click();
    modal.close();

    for (let r = 0; r < runs; r += 1) {
      // 1. Command Palette Open + Close
      if (input) input.value = "";
      const openSample = observeList(() => {
        btnPalette.click();
      });
      openTimes.push(openSample.dt);
      if (r === 0) openMutations = { added: openSample.added, removed: openSample.removed, attrs: openSample.attrs };

      // 2. Progressive Filter Sequence (7 queries x 4 reps per sample)
      const filterSample = observeList(() => {
        for (let rep = 0; rep < 4; rep += 1) {
          for (const q of queries) {
            input.value = q;
            input.dispatchEvent(new Event("input", { bubbles: true }));
          }
        }
      });
      filterTimes.push(filterSample.dt / 4);
      if (r === 0) {
        filterMutations = {
          addedPerSeq: Math.round(filterSample.added / 4),
          removedPerSeq: Math.round(filterSample.removed / 4),
          attrsPerSeq: Math.round(filterSample.attrs / 4),
        };
      }

      // 3. Arrow Navigation (30 Down + 30 Up)
      const navSample = observeList(() => {
        for (let i = 0; i < 30; i += 1) {
          window.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }));
        }
        for (let i = 0; i < 30; i += 1) {
          window.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true, cancelable: true }));
        }
      });
      navTimes.push(navSample.dt);
      if (r === 0) navMutations = { added: navSample.added, removed: navSample.removed, attrs: navSample.attrs };

      modal.close();

      // 4. Menu Bar Open & Switch (reference shell menu)
      const menuBtns = ["file", "edit", "view"].map((k) => document.querySelector(`.menu-item[data-menu="${k}"] > .menu-title`)).filter(Boolean);
      const tMenu0 = performance.now();
      for (let rep = 0; rep < 5; rep += 1) {
        for (const mb of menuBtns) mb.click();
        document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
      }
      menuTimes.push((performance.now() - tMenu0) / 5);

      // 5. Copilot Right Panel Toggle (reference shell panel)
      if (btnCopilot) {
        const tPanel0 = performance.now();
        btnCopilot.click();
        btnCopilot.click();
        panelTimes.push(performance.now() - tPanel0);
      }
    }

    return {
      solidActive: Boolean(list.dataset.eoSolidIsland),
      itemCount: document.querySelectorAll("#cmd-palette-list .cp-item").length,
      openTimes,
      filterTimes,
      navTimes,
      menuTimes,
      panelTimes,
      openMutations,
      filterMutations,
      navMutations,
    };
  }, RUNS);

  await context.close();
  return {
    solidActive: results.solidActive,
    paletteOpenMs: stats(results.openTimes),
    paletteFilterSeqMs: stats(results.filterTimes),
    paletteArrowNav60Ms: stats(results.navTimes),
    menuBarSwitchMs: stats(results.menuTimes),
    copilotPanelToggleMs: results.panelTimes.length ? stats(results.panelTimes) : null,
    mutations: {
      paletteOpen: results.openMutations,
      paletteFilterSeq: results.filterMutations,
      paletteArrowNav60: results.navMutations,
    },
  };
}

const bundle = measureBundle();
const playwright = loadPlaywright();
const engine = await startEngine(findEngine());
const browser = await playwright.webkit.launch(webkitLaunchOptions());
let report;
try {
  const baseUrl = `http://127.0.0.1:${engine.port}`;
  const startup = await measureStartup(browser, baseUrl);
  const interactions = await measureInteractions(browser, baseUrl);
  report = {
    browser: `WebKit ${browser.version()}`,
    runs: RUNS,
    bootRuns: BOOT_RUNS,
    bundle,
    startup,
    interactions,
  };
} finally {
  await browser.close();
  await engine.stop();
}

console.log(JSON.stringify(report, null, 2));
if (JSON_OUT) {
  fs.mkdirSync(path.dirname(JSON_OUT), { recursive: true });
  fs.writeFileSync(JSON_OUT, JSON.stringify(report, null, 2) + "\n");
}
