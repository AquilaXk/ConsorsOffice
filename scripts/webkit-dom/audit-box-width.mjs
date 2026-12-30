// Box-control width and alignment audit (PD-1093) over every dialog step plus every main ribbon, popup,
// inspector, filter panel, toolbar and control-gallery surface, in both light and dark themes. Each step
// measures all visible box controls (width token, start/end alignment, label column), plus the earlier
// text-start inset (PD-952), unit/stepper form (PD-946) and label gap (PD-912) rules.
// Usage: EO_APP=<engine> EO_PW_DIR=<playwright-core dir> node scripts/webkit-dom/audit-box-width.mjs <out.json> [--ui <ui dir>] [--themes light,dark]
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { closeUiServer, sleep, startUiServer, stopChildProcess } from "../bench-webui-support.mjs";
import { analyzeBoxInsets, boxInsetException, collectBoxInsets, summarizeBoxInsets } from "./box-inset.mjs";
import { analyzeBoxWidths, boxWidthException, collectBoxWidths, summarizeBoxWidths } from "./box-width.mjs";
import { analyzeButtonWidths, collectButtons, summarizeButtonWidths } from "./button-width.mjs";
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
const themesIndex = args.indexOf("--themes");
const themes = themesIndex >= 0 ? args[themesIndex + 1].split(",").filter(Boolean) : ["light", "dark"];
if (!outPath) {
  console.error("usage: node scripts/webkit-dom/audit-box-inset.mjs <out.json> [--ui <ui dir>] [--themes light,dark]");
  process.exit(2);
}
const app = process.env.EO_APP;
const pwDir = process.env.EO_PW_DIR;
if (!app) { console.error("EO_APP is required"); process.exit(2); }
if (!pwDir) { console.error("EO_PW_DIR is required"); process.exit(2); }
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
const insetTokens = {
  sm: tokenPx(tokenMap, "--control-inset-sm"),
  md: tokenPx(tokenMap, "--control-inset-md"),
  lg: tokenPx(tokenMap, "--control-inset-lg"),
};
const buttonTokens = {
  sm: tokenPx(tokenMap, "--button-width-sm"),
  md: tokenPx(tokenMap, "--button-width-md"),
  lg: tokenPx(tokenMap, "--button-width-lg"),
  xl: tokenPx(tokenMap, "--button-width-xl"),
  paddingX: tokenPx(tokenMap, "--button-padding-x"),
  borderWidth: tokenPx(tokenMap, "--button-border-width"),
};
const widthTokens = {
  sm: tokenPx(tokenMap, "--control-width-sm"),
  md: tokenPx(tokenMap, "--control-width-md"),
  lg: tokenPx(tokenMap, "--control-width-lg"),
  xl: tokenPx(tokenMap, "--control-width-xl"),
  full: String(tokenMap.get("--control-width-full") ?? "100%"),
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
const totalSteps = groups.reduce((sum, g) => sum + g.dialogs.length, 0) + 16;
let done = 0;

const setTheme = async (page, theme) => {
  if (!theme || theme === "light") {
    await page.evaluate(() => {
      const controller = window.__CONSORSOFFICE_THEME__;
      if (controller?.setMode) controller.setMode("light");
      else { document.documentElement.dataset.themeMode = "light"; document.documentElement.dataset.themeEffective = "light"; }
    });
  } else {
    await page.evaluate((mode) => {
      const controller = window.__CONSORSOFFICE_THEME__;
      if (controller?.setMode) controller.setMode(mode);
      else { document.documentElement.dataset.themeMode = mode; document.documentElement.dataset.themeEffective = mode; }
    }, theme);
  }
  await page.waitForFunction((mode) => document.documentElement.dataset.themeEffective === mode, theme);
  await page.evaluate(() => new Promise((doneFrame) => requestAnimationFrame(() => requestAnimationFrame(doneFrame))));
};

const typeColumn = async (page) => {
  await page.click('#pane-sheet td[data-cell="A1"]');
  for (const value of ["3", "1", "2"]) {
    await page.keyboard.type(value);
    await page.keyboard.press("Enter");
  }
  await page.click('#pane-sheet td[data-cell="A1"]');
};

const measure = async (page, scope, extra) => {
  const [boxItems, gaps, unitItems, widthItems, buttonItems] = await Promise.all([
    page.evaluate(collectBoxInsets, [scope]),
    page.evaluate(collectLabelGaps, [scope, CONTROL_SELECTOR]),
    page.evaluate(collectUnitSteppers, [scope]),
    page.evaluate(collectBoxWidths, [scope, CONTROL_SELECTOR]),
    page.evaluate(collectButtons, [scope]),
  ]);
  const boxViolations = analyzeBoxInsets(scope, boxItems, insetTokens);
  const unitViolations = analyzeUnitSteppers(scope, unitItems, unitTokens);
  const labelViolations = analyzeLabelGaps(scope, gaps, labelTokens);
  const widthViolations = analyzeBoxWidths(scope, widthItems, widthTokens);
  const buttonViolations = analyzeButtonWidths(scope, buttonItems, buttonTokens);
  rows.push({
    ...extra,
    boxControls: boxItems.length,
    comboCount: boxItems.filter((item) => item.combo).length,
    exceptions: boxItems.filter((item) => !item.inGrid && boxInsetException(item)).map((item) => ({ name: item.name, kind: item.kind, insight: item.inset, align: item.textAlign, ...boxInsetException(item) })),
    gridCells: boxItems.filter((item) => item.inGrid).length,
    items: boxItems,
    boxViolations,
    widthItems,
    widthExceptions: widthItems.filter((item) => boxWidthException(item)).map((item) => ({ name: item.name, kind: item.kind, width: item.box.width, ...boxWidthException(item) })),
    widthViolations,
    buttonItems,
    buttonViolations,
    unitFields: unitItems.length,
    unitViolations,
    labelPairs: gaps.length,
    labelViolations,
    violations: [
      ...boxViolations.map((v) => ({ family: "box-inset", rule: v.rule, key: v.key, message: v.message })),
      ...unitViolations.map((v) => ({ family: "unit-stepper", rule: v.rule, key: v.key, message: v.message })),
      ...labelViolations.map((v) => ({ family: "label-gap", rule: "label-gap", key: v.key, message: v.message })),
      ...widthViolations.map((v) => ({ family: "box-width", rule: v.rule, key: v.key, message: v.message })),
      ...buttonViolations.map((v) => ({ family: "button-width", rule: v.rule, key: v.key, message: v.message })),
    ],
  });
};

try {
  for (const theme of themes) {
    for (const { module, dialogs } of groups) {
      for (const [name, dialogId, opens] of dialogs) {
        if (only && !only.has(dialogId)) continue;
        const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
        const page = await context.newPage();
        try {
          page.setDefaultTimeout(15000);
          await page.goto(`http://127.0.0.1:${server.address().port}/?module=${module}&win=webkit-audit-box`);
          await setTheme(page, theme);
          for (const open of opens) await open(page);
          await page.waitForSelector(`#${dialogId}[open]`);
          await measure(page, dialogId, { theme, kind: "dialog", module, screen: name, dialogId });
        } catch (error) {
          failures.push({ theme, kind: "dialog", module, screen: name, dialogId, error: String(error?.message ?? error).split("\n")[0] });
        } finally {
          await context.close();
        }
        done += 1;
        if (done % 40 === 0) console.error(`measured ${done}/${totalSteps * themes.length}`);
      }
    }

    const surfaceSteps = [
      { module: "DOC", screen: "DOC 리본 홈", action: async () => {} },
      { module: "DOC", screen: "DOC 리본 검토", action: async (page) => {
        await page.evaluate(() => document.getElementById("eo-ribbon-tab-doc-review")?.click());
        await page.waitForSelector("#doc-ribbon-markup-mode");
        await page.waitForTimeout(150);
      } },
      { module: "DOC", screen: "DOC 리본 접힘·도구줄", action: async (page) => {
        await page.evaluate(() => document.getElementById("btn-doc-home-ribbon-collapse")?.click());
        await page.waitForTimeout(250);
      } },
      { module: "DOC", screen: "DOC 리본 단락 간격 팝업", action: async (page) => {
        await page.evaluate(() => document.querySelector('button[aria-label="단락 앞 간격"]')?.click());
        await page.waitForSelector(".eo-ribbon-popup-input");
        await page.waitForTimeout(150);
      } },
      { module: "DOC", screen: "DOC 스타일 바(레거시)", action: async (page) => {
        await page.evaluate(() => { document.getElementById("app").dataset.eoRibbonChrome = "false"; });
        await page.waitForTimeout(400);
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
        await page.evaluate(() => document.getElementById("btn-pages-tab-layout")?.click());
        await page.waitForTimeout(250);
      } },
      { module: "PAGES", screen: "Pages 검사기(문서)", action: async (page) => {
        await page.evaluate(() => {
          document.getElementById("doc-editor").dataset.eoDocFlavor = "pages";
          window.__CONSORSOFFICE_ACTIVATE_MODULE__?.("DOC");
        });
        await page.waitForTimeout(500);
        await page.evaluate(() => document.getElementById("btn-pages-mode-document")?.click());
        await page.waitForTimeout(250);
      } },
      { module: "SHEET", screen: "SHEET 리본 홈", action: async () => {} },
      { module: "SHEET", screen: "SHEET 필터 패널", action: async (page) => {
        await typeColumn(page);
        await page.evaluate(() => document.querySelector('[data-sheet-act="filter-toggle"]')?.click());
        await page.keyboard.press("Alt+ArrowDown");
        await page.waitForSelector("[data-filter-act=custom]");
        await page.waitForTimeout(200);
      } },
      { module: "SLIDE", screen: "SLIDE 리본 홈", action: async () => {} },
      { module: "SLIDE", screen: "SLIDE 리본 접힘·도구줄", action: async (page) => {
        await page.evaluate(() => document.getElementById("btn-slide-home-ribbon-collapse")?.click());
        await page.waitForTimeout(250);
      } },
      { module: "SLIDE", screen: "SLIDE 리본 전환", action: async (page) => {
        await page.evaluate(() => document.getElementById("eo-ribbon-tab-slide-transition")?.click());
        await page.waitForTimeout(350);
      } },
      { module: "SLIDE", screen: "SLIDE 리본 애니메이션", action: async (page) => {
        await page.evaluate(() => document.getElementById("eo-ribbon-tab-slide-animation")?.click());
        await page.waitForTimeout(350);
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
        await page.goto(`http://127.0.0.1:${server.address().port}/?module=${module}&win=webkit-audit-box`);
        await setTheme(page, theme);
        await page.waitForTimeout(900);
        await step.action(page);
        await page.waitForTimeout(200);
        await measure(page, "body", { theme, kind: "surface", module: step.module, screen: step.screen, dialogId: null });
      } catch (error) {
        failures.push({ theme, kind: "surface", module: step.module, screen: step.screen, error: String(error?.message ?? error).split("\n")[0] });
      } finally {
        await context.close();
      }
    }

    if (!only || only.has("surface:컨트롤 갤러리")) {
      const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
      const page = await context.newPage();
      try {
        page.setDefaultTimeout(15000);
        await page.goto(`http://127.0.0.1:${server.address().port}/?module=DOC&win=webkit-audit-box`);
        await setTheme(page, theme);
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
        await measure(page, "eo-control-gallery", { theme, kind: "surface", module: "GALLERY", screen: "컨트롤 갤러리", dialogId: "eo-control-gallery" });
      } catch (error) {
        failures.push({ theme, kind: "surface", module: "GALLERY", screen: "컨트롤 갤러리", error: String(error?.message ?? error).split("\n")[0] });
      } finally {
        await context.close();
      }
    }
  }
} finally {
  try { await browser?.close?.(); } catch { /* noop */ }
  try { await closeUiServer(server); } catch { /* noop */ }
  try { await stopChildProcess(engine, { timeoutMs: 2500 }); } catch { /* noop */ }
}

const allItems = rows.flatMap((r) => r.items.map((item) => ({ theme: r.theme, module: r.module, screen: r.screen, dialogId: r.dialogId, ...item })));
const allViolations = rows.flatMap((r) => r.violations.map((v) => ({ theme: r.theme, module: r.module, screen: r.screen, dialogId: r.dialogId, ...v })));
const ruleCounts = {};
const familyCounts = {};
for (const v of allViolations) {
  ruleCounts[v.rule] = (ruleCounts[v.rule] ?? 0) + 1;
  familyCounts[v.family] = (familyCounts[v.family] ?? 0) + 1;
}
const boxSummary = summarizeBoxInsets(rows.map((r) => ({
  module: r.module, screen: r.screen, dialogId: r.dialogId, theme: r.theme,
  items: r.items, violations: r.boxViolations,
})));
const buttonSummary = summarizeButtonWidths(rows, buttonTokens);
const widthSummary = summarizeBoxWidths(rows.map((r) => ({
  module: r.module, screen: r.screen, scope: r.dialogId || "surface", theme: r.theme,
  items: r.widthItems, violations: r.widthViolations,
})), widthTokens);
const summary = {
  uiDir,
  themes,
  tokens: { label: labelTokens, unit: unitTokens, inset: insetTokens, width: widthTokens, button: buttonTokens },
  stepsMeasured: rows.length,
  stepsFailed: failures.length,
  failures,
  targets: allItems.length,
  fieldsWithUnit: allItems.filter((i) => i.kind === "eo-stepper").length,
  comboCount: allItems.filter((i) => i.combo).length,
  boxEvidence: allItems.filter((i) => !i.inGrid).length,
  gridCells: allItems.filter((i) => i.inGrid).length,
  kinds: Object.fromEntries([...new Set(allItems.map((i) => i.kind))].map((kind) => [kind, allItems.filter((i) => i.kind === kind).length])),
  violationCount: allViolations.length,
  ruleCounts,
  familyCounts,
  boxSummary,
  widthSummary,
  buttonSummary,
  violations: allViolations,
  rows,
};
fs.mkdirSync(path.dirname(path.resolve(outPath)), { recursive: true });
fs.writeFileSync(outPath, JSON.stringify(summary, null, 2));
console.log(JSON.stringify({
  uiDir,
  themes,
  stepsMeasured: summary.stepsMeasured,
  stepsFailed: summary.stepsFailed,
  targets: summary.targets,
  boxEvidence: summary.boxEvidence,
  gridCells: summary.gridCells,
  comboCount: summary.comboCount,
  violationCount: summary.violationCount,
  familyCounts,
  ruleCounts,
  failures: summary.failures.length,
  bySize: summary.boxSummary.bySize,
  exceptionCount: summary.boxSummary.exceptions.length,
  widthByClass: summary.widthSummary.byClass,
  widthViolationCount: widthSummary.violations.length,
  widthExceptionCount: widthSummary.exceptions.length,
  maxStartSpread: widthSummary.maxStartSpread,
  maxEndSpread: widthSummary.maxEndSpread,
  maxLabelSpread: widthSummary.maxLabelSpread,
  buttonCount: buttonSummary.count,
  buttonByClass: buttonSummary.byClass,
  buttonExceptionCount: buttonSummary.exceptions.length,
  buttonExceptionCategories: buttonSummary.exceptionCategories,
  buttonViolationCount: buttonSummary.violations.length,
}, null, 2));
