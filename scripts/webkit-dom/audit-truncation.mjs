// Comprehensive default & expanded truncation audit (PD-991) over all 7 formats
// (DOC, SHEET, SLIDE, HWP, PDF, BASE, BOARD) dialogs, ribbons/toolbars, Pages inspector,
// filter panel, and control gallery in real WebKit.
// Usage: EO_APP=<engine> EO_PW_DIR=<playwright-core dir> node scripts/webkit-dom/audit-truncation.mjs <out.json> [--themes light,dark] [--skip-hwp]
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { closeUiServer, sleep, startUiServer, stopChildProcess } from "../bench-webui-support.mjs";
import { analyzeBoxTruncations, collectBoxTruncations, summarizeBoxTruncations } from "./box-truncation.mjs";
import { analyzeBoxWidths, collectBoxWidths } from "./box-width.mjs";
import { analyzeBoxInsets, collectBoxInsets } from "./box-inset.mjs";
import { analyzeLabelGaps, collectLabelGaps } from "./label-gap.mjs";
import {
  analyzeUnitBoundaries,
  analyzeUnitSteppers,
  collectUnitBoundaries,
  collectUnitSteppers,
  UNIT_BOUNDARY_MIN_CLEARANCE_PX,
  UNIT_BOUNDARY_TOLERANCE_PX,
} from "./unit-stepper.mjs";
import { CONTROL_SELECTOR } from "./dialog-layout.mjs";
import { BASE_DIALOGS, BOARD_DIALOGS, DOC_DIALOGS, PDF_DIALOGS, SHEET_DIALOGS, SLIDE_DIALOGS } from "./dialogs.mjs";
import { keepEditorPort } from "./hwp.mjs";
import { CONTROL_GALLERY_HTML, layoutControlGallery } from "../test-support/control-gallery.mjs";
import { readTokenMap, tokenPx } from "../design-tokens.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const DEFAULT_UI = path.join(REPO, "crates/consorsoffice-app/ui");
const args = process.argv.slice(2);
const outPath = args[0];
const themesIndex = args.indexOf("--themes");
const themes = themesIndex >= 0 ? args[themesIndex + 1].split(",").filter(Boolean) : ["light"];
const skipHwp = args.includes("--skip-hwp");
if (!outPath) {
  console.error("usage: node scripts/webkit-dom/audit-truncation.mjs <out.json> [--themes light,dark] [--skip-hwp]");
  process.exit(2);
}
const app = process.env.EO_APP;
const pwDir = process.env.EO_PW_DIR;
if (!app) { console.error("EO_APP is required"); process.exit(2); }
if (!pwDir) { console.error("EO_PW_DIR is required"); process.exit(2); }
const require = createRequire(path.join(path.resolve(pwDir), "package.json"));
const { webkit } = require("playwright-core");

const tokenMap = readTokenMap(fs.readFileSync(path.join(DEFAULT_UI, "tokens.css"), "utf8"));
const labelTokens = { beside: tokenPx(tokenMap, "--label-control-gap"), above: tokenPx(tokenMap, "--label-control-gap-above") };
const unitTokens = { stepperWidth: tokenPx(tokenMap, "--stepper-width"), valueInsetMax: 14, chevronRightInsetMax: 8 };
const unitBoundaryTokens = { minClearance: UNIT_BOUNDARY_MIN_CLEARANCE_PX, boundaryTolerance: UNIT_BOUNDARY_TOLERANCE_PX };
const insetTokens = { sm: tokenPx(tokenMap, "--control-inset-sm"), md: tokenPx(tokenMap, "--control-inset-md"), lg: tokenPx(tokenMap, "--control-inset-lg") };
const widthTokens = { sm: tokenPx(tokenMap, "--control-width-sm"), md: tokenPx(tokenMap, "--control-width-md"), lg: tokenPx(tokenMap, "--control-width-lg"), xl: tokenPx(tokenMap, "--control-width-xl"), full: String(tokenMap.get("--control-width-full") ?? "100%") };

const groups = [
  { module: "SHEET", dialogs: SHEET_DIALOGS },
  { module: "DOC", dialogs: DOC_DIALOGS },
  { module: "SLIDE", dialogs: SLIDE_DIALOGS },
  { module: "PDF", dialogs: PDF_DIALOGS },
  { module: "BASE", dialogs: BASE_DIALOGS },
  { module: "BOARD", dialogs: BOARD_DIALOGS },
];
const only = process.env.EO_AUDIT_ONLY ? new Set(process.env.EO_AUDIT_ONLY.split(",").filter(Boolean)) : null;

const HWP_DIALOG_COMMANDS = [
  ["HWP 글자 모양", "format:char-shape"],
  ["HWP 문단 모양", "format:para-shape"],
  ["HWP 스타일", "format:style-dialog"],
  ["HWP 문단 번호 모양", "format:para-num-shape"],
  ["HWP 개요 번호 모양", "format:outline-shape"],
  ["HWP 편집 용지", "page:setup"],
  ["HWP 다단 설정", "page:col-settings"],
  ["HWP 쪽 테두리/배경", "page:page-border"],
  ["HWP 쪽 번호 매기기", "page:page-number"],
  ["HWP 새 번호로 시작", "page:new-page-num"],
  ["HWP 구역 설정", "page:section-settings"],
  ["HWP 표 만들기", "table:create"],
  ["HWP 찾기", "edit:find"],
  ["HWP 찾아가기", "edit:goto"],
  ["HWP 화면 확대/축소", "view:zoom-dialog"],
  ["HWP 격자 설정", "view:grid-settings"],
  ["HWP 문자표", "insert:symbols"],
  ["HWP 하이퍼링크", "insert:hyperlink"],
  ["HWP 책갈피", "insert:bookmark"],
  ["HWP 필드 입력", "insert:field"],
  ["HWP 날짜/시간 형식", "insert:date-format"],
  ["HWP 파일 이름 넣기", "insert:file-name"],
  ["HWP 글자 겹치기", "insert:char-overlap"],
  ["HWP 문서 정보", "file:document-info"],
  ["HWP 대문자/소문자 바꾸기", "edit:change-case"],
  ["HWP 전각/반각 바꾸기", "edit:change-width"],
  ["HWP 일어 바꾸기", "edit:change-japanese"],
  ["HWP 한자로 바꾸기", "edit:change-hanja"],
  ["HWP 한글로 바꾸기", "edit:change-hangul"],
  ["HWP 간체/번체 바꾸기", "edit:change-simplified-traditional"],
  ["HWP 배포용 문서로 저장", "file:save-distribution-dialog"],
  ["HWP 문서 암호 설정", "file:set-password"],
  ["HWP 환경 설정", "tool:options"],
  ["HWP 정렬", "tool:sort"],
];

const port = 26000 + Math.floor(Math.random() * 18000);
const engine = spawn(app, ["--serve", String(port)], { stdio: "ignore" });
for (let i = 0; i < 80; i += 1) {
  try { if ((await fetch(`http://127.0.0.1:${port}/`)).ok) break; } catch { /* starting */ }
  await sleep(100);
}
const server = await startUiServer({ enginePort: port, port: port + 1, ui: DEFAULT_UI });

const WEBKIT_ENV = {
  ...process.env,
  JSC_useWasmIPInt: "0",
  JSC_useOMGJIT: "0",
  JSC_useConcurrentJIT: "0",
  JSC_useWasmFastMemory: "0",
};

let browser = await webkit.launch({ env: WEBKIT_ENV });
let contextsSinceLaunch = 0;
const RECYCLE_EVERY = 30;
const nextContext = async () => {
  if (contextsSinceLaunch >= RECYCLE_EVERY) {
    await browser.close();
    browser = await webkit.launch({ env: WEBKIT_ENV });
    contextsSinceLaunch = 0;
  }
  contextsSinceLaunch += 1;
  return browser.newContext({ viewport: { width: 1280, height: 800 } });
};

const rows = [];
const failures = [];

const setTheme = async (page, theme) => {
  await page.evaluate((mode) => {
    const controller = window.__CONSORSOFFICE_THEME__;
    if (controller?.setMode) controller.setMode(mode);
    else { document.documentElement.dataset.themeMode = mode; document.documentElement.dataset.themeEffective = mode; }
  }, theme);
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

const measureScope = async (target, scope, extra, includeOtherGuards = true) => {
  const truncItems = await target.evaluate(collectBoxTruncations, [scope, { probeExpanded: true }]);
  const truncViolations = analyzeBoxTruncations(scope, truncItems);
  let widthViolations = [];
  let insetViolations = [];
  let unitViolations = [];
  let unitBoundaryViolations = [];
  let labelViolations = [];
  if (includeOtherGuards) {
    const [boxItems, gaps, unitItems, unitBoundaryItems, widthItems] = await Promise.all([
      target.evaluate(collectBoxInsets, [scope]),
      target.evaluate(collectLabelGaps, [scope, CONTROL_SELECTOR]),
      target.evaluate(collectUnitSteppers, [scope]),
      target.evaluate(collectUnitBoundaries, [scope]),
      target.evaluate(collectBoxWidths, [scope, CONTROL_SELECTOR]),
    ]);
    insetViolations = analyzeBoxInsets(scope, boxItems, insetTokens);
    unitViolations = analyzeUnitSteppers(scope, unitItems, unitTokens);
    unitBoundaryViolations = analyzeUnitBoundaries(scope, unitBoundaryItems, unitBoundaryTokens);
    labelViolations = analyzeLabelGaps(scope, gaps, labelTokens);
    widthViolations = analyzeBoxWidths(scope, widthItems, widthTokens);
  }
  rows.push({
    ...extra,
    items: truncItems,
    truncViolations,
    widthViolations,
    insetViolations,
    unitViolations,
    unitBoundaryViolations,
    labelViolations,
  });
};

try {
  for (const theme of themes) {
    // 1. Standard dialogs across 6 main formats
    for (const { module, dialogs } of groups) {
      for (const [name, dialogId, opens] of dialogs) {
        if (only && !only.has(dialogId) && !only.has(`${module}:${name}`)) continue;
        const context = await nextContext();
        const page = await context.newPage();
        try {
          page.setDefaultTimeout(15000);
          await page.goto(`http://127.0.0.1:${server.address().port}/?module=${module}&win=webkit-audit-trunc`);
          await setTheme(page, theme);
          for (const open of opens) await open(page);
          await page.waitForSelector(`#${dialogId}[open]`);
          await measureScope(page, dialogId, { theme, kind: "dialog", module, screen: name, dialogId }, true);
        } catch (error) {
          failures.push({ theme, kind: "dialog", module, screen: name, dialogId, error: String(error?.message ?? error).split("\n")[0] });
        } finally {
          await context.close();
        }
      }
    }

    // 2. Ribbons, toolbars, popups, Pages inspector, filter panel
    const surfaceSteps = [
      { module: "DOC", screen: "DOC 리본 홈", action: async () => {} },
      { module: "DOC", screen: "DOC 리본 검토", action: async (page) => {
        await page.evaluate(() => document.getElementById("eo-ribbon-tab-doc-review")?.click());
        await page.waitForSelector("#doc-ribbon-markup-mode");
        await page.waitForTimeout(150);
      } },
      { module: "DOC", screen: "DOC 리본 접힘·도구줄", action: async (page) => {
        await page.evaluate(() => document.getElementById("btn-doc-home-ribbon-collapse")?.click());
        await page.waitForTimeout(200);
      } },
      { module: "DOC", screen: "DOC 리본 단락 간격 팝업", action: async (page) => {
        await page.evaluate(() => document.querySelector('button[aria-label="단락 앞 간격"]')?.click());
        await page.waitForSelector(".eo-ribbon-popup-input");
        await page.waitForTimeout(150);
      } },
      { module: "DOC", screen: "DOC 스타일 바(레거시)", action: async (page) => {
        await page.evaluate(() => { document.getElementById("app").dataset.eoRibbonChrome = "false"; });
        await page.waitForTimeout(300);
      } },
      { module: "PAGES", screen: "Pages 검사기(텍스트)", action: async (page) => {
        await page.evaluate(() => {
          document.getElementById("doc-editor").dataset.eoDocFlavor = "pages";
          window.__CONSORSOFFICE_ACTIVATE_MODULE__?.("DOC");
        });
        await page.waitForTimeout(400);
      } },
      { module: "PAGES", screen: "Pages 검사기(레이아웃)", action: async (page) => {
        await page.evaluate(() => {
          document.getElementById("doc-editor").dataset.eoDocFlavor = "pages";
          window.__CONSORSOFFICE_ACTIVATE_MODULE__?.("DOC");
        });
        await page.waitForTimeout(400);
        await page.evaluate(() => document.getElementById("btn-pages-tab-layout")?.click());
        await page.waitForTimeout(200);
      } },
      { module: "PAGES", screen: "Pages 검사기(문서)", action: async (page) => {
        await page.evaluate(() => {
          document.getElementById("doc-editor").dataset.eoDocFlavor = "pages";
          window.__CONSORSOFFICE_ACTIVATE_MODULE__?.("DOC");
        });
        await page.waitForTimeout(400);
        await page.evaluate(() => document.getElementById("btn-pages-mode-document")?.click());
        await page.waitForTimeout(200);
      } },
      { module: "SHEET", screen: "SHEET 리본 홈", action: async () => {} },
      { module: "SHEET", screen: "SHEET 필터 패널", action: async (page) => {
        await typeColumn(page);
        await page.evaluate(() => document.querySelector('[data-sheet-act="filter-toggle"]')?.click());
        await page.keyboard.press("Alt+ArrowDown");
        await page.waitForSelector("[data-filter-act=custom]");
        await page.waitForTimeout(150);
      } },
      { module: "SLIDE", screen: "SLIDE 리본 홈", action: async () => {} },
      { module: "SLIDE", screen: "SLIDE 리본 접힘·도구줄", action: async (page) => {
        await page.evaluate(() => document.getElementById("btn-slide-home-ribbon-collapse")?.click());
        await page.waitForTimeout(200);
      } },
      { module: "SLIDE", screen: "SLIDE 리본 전환", action: async (page) => {
        await page.evaluate(() => document.getElementById("eo-ribbon-tab-slide-transition")?.click());
        await page.waitForTimeout(300);
      } },
      { module: "SLIDE", screen: "SLIDE 리본 애니메이션", action: async (page) => {
        await page.evaluate(() => document.getElementById("eo-ribbon-tab-slide-animation")?.click());
        await page.waitForTimeout(300);
      } },
      { module: "PDF", screen: "PDF 도구줄", action: async () => {} },
      { module: "BASE", screen: "BASE 도구줄", action: async () => {} },
      { module: "BOARD", screen: "BOARD 도구줄", action: async () => {} },
    ];
    for (const step of surfaceSteps) {
      if (only && !only.has(`surface:${step.screen}`)) continue;
      const context = await nextContext();
      const page = await context.newPage();
      try {
        page.setDefaultTimeout(15000);
        const mod = step.module === "PAGES" ? "DOC" : step.module;
        await page.goto(`http://127.0.0.1:${server.address().port}/?module=${mod}&win=webkit-audit-trunc`);
        await setTheme(page, theme);
        await page.waitForTimeout(700);
        await step.action(page);
        await page.waitForTimeout(150);
        await measureScope(page, "body", { theme, kind: "surface", module: step.module, screen: step.screen, dialogId: null }, true);
      } catch (error) {
        failures.push({ theme, kind: "surface", module: step.module, screen: step.screen, error: String(error?.message ?? error).split("\n")[0] });
      } finally {
        await context.close();
      }
    }

    // 3. Control gallery
    if (!only || only.has("surface:컨트롤 갤러리")) {
      const context = await nextContext();
      const page = await context.newPage();
      try {
        page.setDefaultTimeout(15000);
        await page.goto(`http://127.0.0.1:${server.address().port}/?module=DOC&win=webkit-audit-trunc`);
        await setTheme(page, theme);
        await page.waitForTimeout(700);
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
        await page.waitForTimeout(150);
        await measureScope(page, "eo-control-gallery", { theme, kind: "surface", module: "GALLERY", screen: "컨트롤 갤러리", dialogId: "eo-control-gallery" }, true);
      } catch (error) {
        failures.push({ theme, kind: "surface", module: "GALLERY", screen: "컨트롤 갤러리", error: String(error?.message ?? error).split("\n")[0] });
      } finally {
        await context.close();
      }
    }

    // 4. HWP iframe toolbar + dialogs (when hwp-studio bundle exists)
    const hwpBundleExists = fs.existsSync(path.join(DEFAULT_UI, "hwp-studio/index.html"));
    if (!skipHwp && hwpBundleExists && (!only || [...only].some((k) => k.startsWith("HWP")))) {
      const context = await nextContext();
      const page = await context.newPage();
      try {
        page.setDefaultTimeout(20000);
        await page.addInitScript(keepEditorPort);
        await page.goto(`http://127.0.0.1:${server.address().port}/?module=HWP&win=webkit-audit-trunc`);
        await setTheme(page, theme);
        await page.waitForSelector("#hwp-frame");
        await page.waitForFunction(() => document.querySelector(".hwp-host-status")?.hidden === true, undefined, { timeout: 40000 });
        const hwpFrame = page.frames().find((f) => f.url().includes("hwp-studio"));
        if (!hwpFrame) throw new Error("hwp-studio frame not found");
        await page.waitForTimeout(300);
        // HWP toolbar / style bar
        await measureScope(hwpFrame, "body", { theme, kind: "surface", module: "HWP", screen: "HWP 도구줄·서식바", dialogId: null }, false);
        // Prepare 3 body paragraphs for selection-gated HWP dialogs (format:char-shape, tool:sort, PD-992).
        await page.evaluate(() => window.__eoCall("createBlankDocument", { skipUnsavedGuard: true }));
        await page.evaluate(() => window.__eoCall("applyCopilotEdits", { steps: [{ kind: "append", texts: ["다람쥐", "가지", "나비"] }] }));
        const hwpRead = await page.evaluate(() => window.__eoCall("readParagraphRange", { startIndex: 0, count: 20 }));
        const firstParaIdx = hwpRead.paragraphs.findIndex((p) => p.text === "다람쥐");
        const selectSortBlock = async () => {
          if (firstParaIdx < 0) return;
          await page.evaluate((p) => window.__eoCall("focusTarget", { target: { kind: "body_paragraph", section: 0, paragraph: p, charOffset: 0, length: 3 } }), firstParaIdx);
          await page.keyboard.press("Home");
          await page.keyboard.press("Shift+ArrowDown");
          await page.keyboard.press("Shift+ArrowDown");
          await page.keyboard.press("Shift+End");
          await page.waitForTimeout(80);
        };
        const HWP_FULL_GUARD_CMDS = new Set([
          "format:char-shape",
          "format:para-shape",
          "page:new-page-num",
          "tool:sort",
          "file:document-info",
          "insert:file-name",
          "edit:change-case",
          "edit:change-width",
          "edit:change-japanese",
          "edit:change-hanja",
          "edit:change-hangul",
          "edit:change-simplified-traditional",
          "file:save-distribution-dialog",
        ]);
        // HWP dialogs
        for (const [screenName, cmdId] of HWP_DIALOG_COMMANDS) {
          if (only && !only.has(`HWP:${cmdId}`) && !only.has("HWP")) continue;
          try {
            // Close any leftover modal
            await hwpFrame.evaluate(() => {
              for (const ov of document.querySelectorAll(".modal-overlay, .dialog-overlay, dialog[open]")) {
                const close = ov.querySelector(".dialog-close, .dialog-btn:not(.dialog-btn-primary)");
                if (close) close.click();
              }
            });
            await page.waitForTimeout(100);
            if (cmdId === "format:char-shape" || cmdId === "tool:sort" || cmdId.startsWith("edit:change-")) await selectSortBlock();
            void page.evaluate((id) => window.__eoCall("automation.execute", { id, allowDialog: true }).catch(() => {}), cmdId);
            await hwpFrame.waitForFunction(() => {
              const wraps = [...document.querySelectorAll(".dialog-wrap, .find-dialog")];
              return wraps.some((w) => {
                const r = w.getBoundingClientRect();
                return r.width > 0 && r.height > 0 && getComputedStyle(w).visibility !== "hidden" && !w.closest("[hidden]");
              });
            }, undefined, { timeout: 4000 });
            await page.waitForTimeout(120);
            const fullGuard = HWP_FULL_GUARD_CMDS.has(cmdId);
            if (cmdId === "format:char-shape") {
              for (const [tabId, tabLabel] of [["basic", "기본"], ["extended", "확장"], ["borderFill", "테두리/배경"]]) {
                await hwpFrame.locator(`.cs-dialog .dialog-tab[data-tab="${tabId}"]`).click();
                await page.waitForTimeout(100);
                await measureScope(hwpFrame, "__visible_hwp_dialog__", { theme, kind: "dialog", module: "HWP", screen: `${screenName} (${tabLabel})`, dialogId: `hwp:${cmdId}:${tabId}` }, true);
              }
            } else if (cmdId === "format:para-shape") {
              for (const [tabId, tabLabel] of [["basic", "기본"], ["extended", "확장"], ["tabStops", "탭 설정"], ["borderFill", "테두리/배경"]]) {
                await hwpFrame.locator(`.ps-dialog .dialog-tab[data-tab="${tabId}"]`).click();
                await page.waitForTimeout(100);
                await measureScope(hwpFrame, "__visible_hwp_dialog__", { theme, kind: "dialog", module: "HWP", screen: `${screenName} (${tabLabel})`, dialogId: `hwp:${cmdId}:${tabId}` }, true);
              }
            } else if (cmdId === "file:document-info") {
              for (const [tabId, tabLabel] of [["general", "일반"], ["summary", "문서 요약"], ["statistics", "문서 통계"], ["fonts", "글꼴 정보"], ["images", "그림 정보"]]) {
                await hwpFrame.locator(`.doc-info-tabs .dialog-tab[data-tab="${tabId}"]`).click();
                await page.waitForTimeout(100);
                await measureScope(hwpFrame, "__visible_hwp_dialog__", { theme, kind: "dialog", module: "HWP", screen: `${screenName} (${tabLabel})`, dialogId: `hwp:${cmdId}:${tabId}` }, true);
              }
            } else {
              await measureScope(hwpFrame, "__visible_hwp_dialog__", { theme, kind: "dialog", module: "HWP", screen: screenName, dialogId: `hwp:${cmdId}` }, fullGuard);
            }
            await hwpFrame.evaluate(() => {
              const overlays = [...document.querySelectorAll(".modal-overlay, .dialog-overlay")];
              const top = overlays.at(-1);
              const close = top?.querySelector(".dialog-close, .dialog-btn:not(.dialog-btn-primary)") || document.querySelector(".find-dialog .dialog-close");
              if (close) close.click();
            });
            await page.keyboard.press("Escape");
            if (cmdId === "format:char-shape" || cmdId === "tool:sort") {
              await page.keyboard.press("ArrowRight");
            }
            await page.waitForTimeout(100);
          } catch (error) {
            failures.push({ theme, kind: "dialog", module: "HWP", screen: screenName, dialogId: `hwp:${cmdId}`, error: String(error?.message ?? error).split("\n")[0] });
          }
        }
      } catch (error) {
        failures.push({ theme, kind: "surface", module: "HWP", screen: "HWP 초기화", error: String(error?.message ?? error).split("\n")[0] });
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

const summary = summarizeBoxTruncations(rows);
const otherViolations = {
  boxWidth: rows.reduce((n, r) => n + r.widthViolations.length, 0),
  boxInset: rows.reduce((n, r) => n + r.insetViolations.length, 0),
  unitStepper: rows.reduce((n, r) => n + r.unitViolations.length, 0),
  unitBoundary: rows.reduce((n, r) => n + r.unitBoundaryViolations.length, 0),
  labelGap: rows.reduce((n, r) => n + r.labelViolations.length, 0),
};
const report = {
  themes,
  stepsMeasured: summary.stepsMeasured,
  stepsFailed: failures.length,
  failures,
  summary,
  otherViolations,
  rows,
};
fs.mkdirSync(path.dirname(path.resolve(outPath)), { recursive: true });
fs.writeFileSync(outPath, JSON.stringify(report, null, 2));
console.log(JSON.stringify({
  themes,
  stepsMeasured: summary.stepsMeasured,
  stepsFailed: failures.length,
  totalControls: summary.totalControls,
  totalCombos: summary.totalCombos,
  totalSteppers: summary.totalSteppers,
  totalInputs: summary.totalInputs,
  defaultCount: summary.defaultCount,
  expandedCount: summary.expandedCount,
  otherViolations,
}, null, 2));
