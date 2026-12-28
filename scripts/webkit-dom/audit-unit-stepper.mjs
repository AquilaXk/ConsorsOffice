// Unit/stepper form audit (PD-946) over every dialog opener and every main ribbon/inspector/gallery surface.
// Usage: EO_APP=<engine> EO_PW_DIR=<playwright-core dir> node scripts/audit-unit-stepper.mjs <out.json> [--ui <ui dir>]
// Each dialog opens once; visible unit/stepper fields are measured for rules (a)-(f) of PD-946 and the dialog's
// label-control gaps are measured with the PD-912 collector too. Raw JSON stays in .scratch.
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { closeUiServer, sleep, startUiServer, stopChildProcess } from "../bench-webui-support.mjs";
import { analyzeLabelGaps, collectLabelGaps } from "./label-gap.mjs";
import { analyzeUnitSteppers, collectUnitSteppers } from "./unit-stepper.mjs";
import { CONTROL_SELECTOR } from "./dialog-layout.mjs";
import { BASE_DIALOGS, BOARD_DIALOGS, DOC_DIALOGS, PDF_DIALOGS, SHEET_DIALOGS, SLIDE_DIALOGS } from "./dialogs.mjs";
import { CONTROL_GALLERY_HTML, layoutControlGallery } from "../test-support/control-gallery.mjs";
import { readTokenMap, tokenPx } from "../design-tokens.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const DEFAULT_UI = path.join(REPO, "crates/consorsoffice-app/ui");
const args = process.argv.slice(2);
const outPath = args[0];
const uiIndex = args.indexOf("--ui");
const uiDir = uiIndex >= 0 ? path.resolve(args[uiIndex + 1]) : DEFAULT_UI;
if (!outPath) {
  console.error("usage: node scripts/audit-unit-stepper.mjs <out.json> [--ui <ui dir>]");
  process.exit(2);
}
const app = process.env.EO_APP;
if (!app) {
  console.error("EO_APP is required");
  process.exit(2);
}
const pwDir = process.env.EO_PW_DIR;
if (!pwDir) {
  console.error("EO_PW_DIR is required");
  process.exit(2);
}
const require = createRequire(path.join(path.resolve(pwDir), "package.json"));
const { webkit } = require("playwright-core");

const tokenMap = readTokenMap(fs.readFileSync(path.join(uiDir, "tokens.css"), "utf8"));
const labelTokens = {
  beside: tokenPx(tokenMap, "--label-control-gap"),
  above: tokenPx(tokenMap, "--label-control-gap-above"),
};
const unitTokens = {
  stepperWidth: tokenPx(tokenMap, "--stepper-width"),
  valueInsetMax: 14,
  chevronRightInsetMax: 8,
};

const groups = [
  { module: "SHEET", dialogs: SHEET_DIALOGS },
  { module: "DOC", dialogs: DOC_DIALOGS },
  { module: "SLIDE", dialogs: SLIDE_DIALOGS },
  { module: "PDF", dialogs: PDF_DIALOGS },
  { module: "BASE", dialogs: BASE_DIALOGS },
  { module: "BOARD", dialogs: BOARD_DIALOGS },
];
const only = process.env.EO_AUDIT_ONLY ? new Set(process.env.EO_AUDIT_ONLY.split(",").filter(Boolean)) : null;

const port = 25000 + Math.floor(Math.random() * 20000);
const engine = spawn(app, ["--serve", String(port)], { stdio: "ignore" });
for (let i = 0; i < 80; i += 1) {
  try { if ((await fetch(`http://127.0.0.1:${port}/`)).ok) break; } catch { /* starting */ }
  await sleep(100);
}
const server = await startUiServer({ enginePort: port, port: port + 1, ui: uiDir });
const browser = await webkit.launch();
const rows = [];
const failures = [];
let done = 0;
const total = groups.reduce((sum, g) => sum + g.dialogs.length, 0);

const measure = async (page, scope, extra = {}) => {
  const [items, gaps] = await Promise.all([
    page.evaluate(collectUnitSteppers, [scope]),
    page.evaluate(collectLabelGaps, [scope, CONTROL_SELECTOR]),
  ]);
  const unitViolations = analyzeUnitSteppers(scope, items, unitTokens);
  const labelViolations = analyzeLabelGaps(scope, gaps, labelTokens);
  return {
    ...extra,
    fields: items.length,
    unitFields: items.filter((i) => i.hasUnit).length,
    items,
    unitViolations,
    labelPairs: gaps.length,
    labelViolations,
    violations: [...unitViolations.map((v) => ({ rule: v.rule, key: v.key, message: v.message })), ...labelViolations.map((v) => ({ rule: "label-gap", key: v.key, message: v.message }))],
  };
};

try {
  for (const { module, dialogs } of groups) {
    for (const [name, dialogId, opens] of dialogs) {
      if (only && !only.has(dialogId)) continue;
      const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
      const page = await context.newPage();
      try {
        page.setDefaultTimeout(15000);
        await page.goto(`http://127.0.0.1:${server.address().port}/?module=${module}&win=webkit-audit-unit`);
        for (const open of opens) await open(page);
        await page.waitForSelector(`#${dialogId}[open]`);
        const result = await measure(page, dialogId, { kind: "dialog", module, screen: name, dialogId });
        rows.push(result);
      } catch (error) {
        failures.push({ kind: "dialog", module, screen: name, dialogId, error: String(error?.message ?? error).split("\n")[0] });
      } finally {
        await context.close();
      }
      done += 1;
      if (done % 20 === 0) console.error(`measured ${done}/${total}`);
    }
  }

  // Module surfaces: visible ribbon/style-bar/inspector controls without opening a dialog.
  const surfaceSteps = [
    { module: "DOC", screen: "DOC 리본 홈", action: async () => {} },
    { module: "DOC", screen: "DOC 리본 접힘·도구줄", action: async (page) => {
      await page.evaluate(() => document.getElementById("btn-doc-home-ribbon-collapse")?.click());
      await page.waitForTimeout(250);
    } },
    { module: "PAGES", screen: "Pages 검사기(스타일)", action: async (page) => {
      await page.evaluate(() => {
        document.getElementById("doc-editor").dataset.eoDocFlavor = "pages";
        window.__CONSORSOFFICE_ACTIVATE_MODULE__?.("DOC");
      });
      await page.waitForTimeout(500);
    } },
    { module: "PAGES", screen: "Pages 검사기(레이아웃)", action: async (page) => {
      await page.evaluate(() => {
        document.getElementById("doc-editor").dataset.eoDocFlavor = "pages";
        window.__CONSORSOFFICE_ACTIVATE_MODULE__?.("DOC");
      });
      await page.waitForTimeout(500);
      await page.evaluate(() => {
        document.getElementById("btn-pages-tab-layout")?.click();
      });
      await page.waitForTimeout(250);
    } },
    { module: "PAGES", screen: "Pages 검사기(문서)", action: async (page) => {
      await page.evaluate(() => {
        document.getElementById("doc-editor").dataset.eoDocFlavor = "pages";
        window.__CONSORSOFFICE_ACTIVATE_MODULE__?.("DOC");
      });
      await page.waitForTimeout(500);
      await page.evaluate(() => {
        document.getElementById("btn-pages-mode-document")?.click();
      });
      await page.waitForTimeout(250);
    } },
    { module: "SHEET", screen: "SHEET 리본 홈", action: async () => {} },
    { module: "SLIDE", screen: "SLIDE 리본 홈", action: async () => {} },
    { module: "SLIDE", screen: "SLIDE 리본 접힘·도구줄", action: async (page) => {
      await page.evaluate(() => document.getElementById("btn-slide-home-ribbon-collapse")?.click());
      await page.waitForTimeout(250);
    } },
    { module: "PDF", screen: "PDF 도구줄", action: async () => {} },
    { module: "BASE", screen: "BASE 도구줄", action: async () => {} },
    { module: "BOARD", screen: "BOARD 도구줄", action: async () => {} },
  ];
  for (const step of surfaceSteps) {
    if (only && !only.has(`surface:${step.screen}`)) continue;
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await context.newPage();
    try {
      page.setDefaultTimeout(15000);
      const module = step.module === "PAGES" ? "DOC" : step.module;
      await page.goto(`http://127.0.0.1:${server.address().port}/?module=${module}&win=webkit-audit-unit`);
      await page.waitForTimeout(1000);
      await step.action(page);
      await page.waitForTimeout(200);
      const result = await measure(page, "body", { kind: "surface", module: step.module, screen: step.screen, dialogId: null });
      rows.push(result);
    } catch (error) {
      failures.push({ kind: "surface", module: step.module, screen: step.screen, error: String(error?.message ?? error).split("\n")[0] });
    } finally {
      await context.close();
    }
  }

  // Control gallery surface.
  if (!only || only.has("surface:컨트롤 갤러리")) {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await context.newPage();
    try {
      page.setDefaultTimeout(15000);
      await page.goto(`http://127.0.0.1:${server.address().port}/?module=DOC&win=webkit-audit-unit`);
      await page.waitForTimeout(900);
      await page.evaluate((html) => {
        const old = document.getElementById("eo-control-gallery");
        if (old) old.remove();
        const holder = document.createElement("div");
        holder.innerHTML = html;
        document.body.appendChild(holder.firstElementChild);
        window.__CONSORSOFFICE_CUSTOM_SELECT__?.enhanceCustomSelects?.(document);
        window.__CONSORSOFFICE_NUMBER_STEPPER__?.enhanceNumberFields?.(document);
        window.__CONSORSOFFICE_COLOR_PICKER__?.enhanceDialogColorPickers?.(document);
        window.__CONSORSOFFICE_ICONS__?.applyIcons?.(document);
      }, CONTROL_GALLERY_HTML);
      await page.evaluate(layoutControlGallery, "eo-control-gallery");
      await page.waitForTimeout(200);
      const result = await measure(page, "eo-control-gallery", { kind: "surface", module: "GALLERY", screen: "컨트롤 갤러리", dialogId: "eo-control-gallery" });
      rows.push(result);
    } catch (error) {
      failures.push({ kind: "surface", module: "GALLERY", screen: "컨트롤 갤러리", error: String(error?.message ?? error).split("\n")[0] });
    } finally {
      await context.close();
    }
  }
} finally {
  try { await browser?.close?.(); } catch { /* noop */ }
  try { await closeUiServer(server); } catch { /* noop */ }
  try { await stopChildProcess(engine, { timeoutMs: 2500 }); } catch { /* noop */ }
}

const allItems = rows.flatMap((r) => r.items.map((item) => ({ module: r.module, screen: r.screen, dialogId: r.dialogId, ...item })));
const allViolations = rows.flatMap((r) => r.violations.map((v) => ({ module: r.module, screen: r.screen, dialogId: r.dialogId, ...v })));
const ruleCounts = {};
for (const v of allViolations) ruleCounts[v.rule] = (ruleCounts[v.rule] ?? 0) + 1;
const summary = {
  uiDir,
  tokens: { label: labelTokens, unit: unitTokens },
  stepsMeasured: rows.length,
  stepsFailed: failures.length,
  failures,
  targets: allItems.length,
  fieldsWithUnit: allItems.filter((i) => i.hasUnit).length,
  kinds: Object.fromEntries([...new Set(allItems.map((i) => i.kind))].map((kind) => [kind, allItems.filter((i) => i.kind === kind).length])),
  violations: allViolations,
  violationCount: allViolations.length,
  ruleCounts,
  rows,
};
fs.mkdirSync(path.dirname(path.resolve(outPath)), { recursive: true });
fs.writeFileSync(outPath, JSON.stringify(summary, null, 2));
console.log(JSON.stringify({ uiDir, stepsMeasured: summary.stepsMeasured, stepsFailed: summary.stepsFailed, targets: summary.targets, fieldsWithUnit: summary.fieldsWithUnit, kinds: summary.kinds, violationCount: summary.violationCount, ruleCounts: summary.ruleCounts, failures: summary.failures.length }, null, 2));
