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
import {
  analyzeUnitBoundaries,
  analyzeUnitSteppers,
  collectUnitBoundaries,
  collectUnitSteppers,
  UNIT_BOUNDARY_MIN_CLEARANCE_PX,
  UNIT_BOUNDARY_TOLERANCE_PX,
} from "./unit-stepper.mjs";
import { keepEditorPort } from "./hwp.mjs";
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
const unitBoundaryTokens = {
  minClearance: UNIT_BOUNDARY_MIN_CLEARANCE_PX,
  boundaryTolerance: UNIT_BOUNDARY_TOLERANCE_PX,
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

/**
 * Every HWP dialog reachable from a command or a parent dialog. The optional third field says how
 * to reach the state: `select` selects a text block, `table`/`table-multi` resets the document and
 * inserts a table, `password` sets a save password first, and the named `*-dialog` modes click
 * through the parent dialog to the child window.
 */
const HWP_DIALOG_COMMANDS = [
  ["HWP 글자 모양", "format:char-shape", "select"],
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
  ["HWP 대문자/소문자 바꾸기", "edit:change-case", "select"],
  ["HWP 전각/반각 바꾸기", "edit:change-width", "select"],
  ["HWP 일어 바꾸기", "edit:change-japanese", "select"],
  ["HWP 한자로 바꾸기", "edit:change-hanja", "select"],
  ["HWP 한글로 바꾸기", "edit:change-hangul", "select"],
  ["HWP 간체/번체 바꾸기", "edit:change-simplified-traditional", "select"],
  ["HWP 배포용 문서로 저장", "file:save-distribution-dialog"],
  ["HWP 문서 암호 설정", "file:set-password"],
  ["HWP 환경 설정", "tool:options"],
  ["HWP 정렬", "tool:sort", "select"],
  ["HWP 찾아 바꾸기", "edit:find-replace"],
  ["HWP 변경 내용 추적", "edit:track-changes"],
  ["HWP 제품 정보", "file:about"],
  ["HWP 문서마당", "file:document-madang"],
  ["HWP 도움말", "help:help"],
  ["HWP 차트", "insert:chart"],
  ["HWP 메모", "insert:comment"],
  ["HWP 메모 내용 보기", "view:memo-list"],
  ["HWP 메모 모양", "insert:memo-shape"],
  ["HWP 메모 넣기", "insert:memo-here", "memo-select"],
  ["HWP 상호 참조", "insert:cross-reference"],
  ["HWP 미주 모양", "insert:endnote-shape"],
  ["HWP 문서 창 모양 설정", "view:doc-window-settings"],
  ["HWP 스킨 설정", "tool:skin-settings"],
  ["HWP 개인 정보 보호", "tool:privacy-protection"],
  ["HWP 문서 보안 설정", "tool:document-security"],
  ["HWP 문서 암호 변경 및 해제", "file:change-password", "password"],
  ["HWP 표/셀 속성", "table:cell-props", "table"],
  ["HWP 셀 테두리/배경(각 셀)", "table:border-each", "table"],
  ["HWP 셀 테두리/배경(하나로)", "table:border-one", "table-multi"],
  ["HWP 줄/칸 추가", "table:insert-row-col", "table"],
  ["HWP 줄/칸 지우기", "table:delete-row-col", "table"],
  ["HWP 셀 나누기", "table:cell-split", "table"],
  ["HWP 계산식", "table:formula", "table"],
  ["HWP 스타일 추가", "format:style-dialog:add", "style-add"],
  ["HWP 대표 글꼴 등록", "tool:options:font-set", "font-set"],
  ["HWP 대표 글꼴 추가", "tool:options:font-set-edit", "font-set-edit"],
  ["HWP 로컬 글꼴 목록", "tool:options:local-font-list", "local-font-list"],
  ["HWP 인쇄 옵션", "page:setup:option", "page-option"],
  ["HWP 문서 암호", "file:open-password-prompt", "password-open"],
  ["HWP 수식 입력", "insert:equation", "reset"],
  ["HWP 수식 편집", "insert:equation-edit", "equation-select"],
  ["HWP 수식 속성", "format:object-properties", "equation-select"],
  ["HWP 그림 속성", "insert:picture-props", "picture-select"],
  ["HWP 도형 속성", "format:object-properties", "shape-select"],
  ["HWP 표 개체 속성", "format:object-properties", "table-object"],
  ["HWP 누름틀 고치기", "field:edit", "field-select"],
  ["HWP 기존 하이퍼링크 확인", "insert:hyperlink", "hyperlink-existing"],
  ["HWP 기존 하이퍼링크 고치기", "insert:hyperlink", "hyperlink-existing-edit"],
  ["HWP 하이퍼링크 삭제 확인", "dialog:hyperlink-delete", "dialog:hyperlink-delete"],
  ["HWP 하이퍼링크 연결 대상", "dialog:link-destination", "dialog:link-destination"],
  ["HWP 문서 이력", "edit:document-history"],
  ["HWP 공용 확인 대화상자", "dialog:confirm", "dialog:confirm"],
  ["HWP 저장 확인 대화상자", "dialog:unsaved", "dialog:unsaved"],
  ["HWP 드롭 확인 대화상자", "dialog:drop", "dialog:drop"],
  ["HWP 셀 블록 지우기 대화상자", "dialog:cell-delete", "dialog:cell-delete"],
];
const hwpBundleExists = fs.existsSync(path.join(uiDir, "hwp-studio/index.html"));
const HWP_FIXTURES = {
  picture: path.join(REPO, "fixtures/real-corpus/hwp/hwp-015.hwp"),
  shape: path.join(REPO, "fixtures/real-corpus/hwp/hwp-018.hwp"),
  equation: path.join(REPO, "fixtures/real-corpus/hwp/hwp-017.hwp"),
};

const port = 25000 + Math.floor(Math.random() * 20000);
const engine = spawn(app, ["--serve", String(port)], { stdio: "ignore" });
for (let i = 0; i < 80; i += 1) {
  try { if ((await fetch(`http://127.0.0.1:${port}/`)).ok) break; } catch { /* starting */ }
  await sleep(100);
}
const server = await startUiServer({ enginePort: port, port: port + 1, ui: uiDir });
let browser = await webkit.launch();
let contextsSinceLaunch = 0;
const RECYCLE_EVERY = 20;
// Long WebKit runs can wedge a single browser process after dozens of dialog contexts; recycle it periodically.
const nextContext = async () => {
  if (contextsSinceLaunch >= RECYCLE_EVERY) {
    await browser.close();
    browser = await webkit.launch();
    contextsSinceLaunch = 0;
  }
  contextsSinceLaunch += 1;
  return browser.newContext({ viewport: { width: 1280, height: 800 } });
};
const rows = [];
const failures = [];
const totalSteps = groups.reduce((sum, g) => sum + g.dialogs.length, 0) + 16 + (hwpBundleExists ? HWP_DIALOG_COMMANDS.length + 10 : 0);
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

/** HWP 스튜디오 대화상자 푸터의 취소→주 동작 순서 위반(공통 안내: 취소·닫기·거부는 확인/주 동작보다 왼쪽). */
const hwpFooterViolations = async (frame) => {
  const buttons = await frame.evaluate(() => {
    const wraps = [...document.querySelectorAll(".modal-overlay .dialog-wrap, .dialog-overlay .dialog-wrap, .find-dialog")].reverse().filter((el) => {
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== "hidden" && !el.closest("[hidden]");
    });
    const top = wraps.find((el) => el.querySelector(".dialog-footer")) || null;
    const footer = top?.querySelector(".dialog-footer");
    if (!footer) return [];
    return [...footer.querySelectorAll(".dialog-btn")].filter((b) => {
      const r = b.getBoundingClientRect();
      return r.width > 0 && r.height > 0 && !b.hidden && !b.closest("[hidden]");
    }).map((b) => ({ id: b.id || "", text: (b.textContent || "").replace(/\s+/g, " ").trim(), primary: b.classList.contains("dialog-btn-primary") }));
  });
  const norm = (text) => String(text || "").replace(/\s+/g, " ").trim().replace(/\s*\([A-Z]\)$/i, "").trim();
  const hasConfirmLabel = buttons.some((b) => norm(b.text) === "확인");
  const isCancelLike = (b) => {
    const label = norm(b.text);
    return label === "취소" || label === "아니요" || label === "거부" || (label === "닫기" && !b.primary && hasConfirmLabel);
  };
  let confirmIndex = buttons.findIndex((b) => norm(b.text) === "확인");
  if (confirmIndex < 0) confirmIndex = buttons.findIndex((b) => norm(b.text) === "예");
  if (confirmIndex < 0) confirmIndex = buttons.findIndex((b) => b.primary);
  if (confirmIndex < 0) return [];
  const out = [];
  for (let index = confirmIndex + 1; index < buttons.length; index += 1) {
    const button = buttons[index];
    if (!isCancelLike(button)) continue;
    const confirm = buttons[confirmIndex];
    const name = button.id || button.text || `#${index}`;
    const key = `hwp footer-order ${name}`;
    out.push({
      family: "footer-order",
      rule: "footer-order",
      key,
      message: `#hwp footer-order ${name}: ${button.text} at #${index} follows ${confirm.text || confirm.id || "confirm"} at #${confirmIndex}`,
    });
  }
  return out;
};
const measure = async (target, scope, extra, extraViolations = []) => {
  const [boxItems, gaps, unitItems, unitBoundaryItems, widthItems, buttonItems] = await Promise.all([
    target.evaluate(collectBoxInsets, [scope]),
    target.evaluate(collectLabelGaps, [scope, CONTROL_SELECTOR]),
    target.evaluate(collectUnitSteppers, [scope]),
    target.evaluate(collectUnitBoundaries, [scope]),
    target.evaluate(collectBoxWidths, [scope, CONTROL_SELECTOR]),
    target.evaluate(collectButtons, [scope]),
  ]);
  const boxViolations = analyzeBoxInsets(scope, boxItems, insetTokens);
  const unitViolations = analyzeUnitSteppers(scope, unitItems, unitTokens);
  const unitBoundaryViolations = analyzeUnitBoundaries(scope, unitBoundaryItems, unitBoundaryTokens);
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
    unitLabels: unitBoundaryItems.length,
    unitBoundaryItems,
    unitBoundaryViolations,
    labelPairs: gaps.length,
    labelViolations,
    violations: [
      ...extraViolations,
      ...boxViolations.map((v) => ({ family: "box-inset", rule: v.rule, key: v.key, message: v.message })),
      ...unitViolations.map((v) => ({ family: "unit-stepper", rule: v.rule, key: v.key, message: v.message })),
      ...unitBoundaryViolations.map((v) => ({ family: "unit-boundary", rule: v.rule, key: v.key, message: v.message })),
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
        const context = await nextContext();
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
      const context = await nextContext();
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
      const context = await nextContext();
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

    if (hwpBundleExists && (!only || only.has("HWP") || [...only].some((key) => key.startsWith("HWP:")))) {
      const context = await nextContext();
      const page = await context.newPage();
      try {
        page.setDefaultTimeout(20000);
        await page.addInitScript(keepEditorPort);
        await page.goto(`http://127.0.0.1:${server.address().port}/?module=HWP&win=webkit-audit-box`);
        await setTheme(page, theme);
        await page.waitForSelector("#hwp-frame");
        await page.waitForFunction(() => document.querySelector(".hwp-host-status")?.hidden === true, undefined, { timeout: 40000 });
        const hwpFrame = page.frames().find((f) => f.url().includes("hwp-studio"));
        if (!hwpFrame) throw new Error("hwp-studio frame not found");
        await page.waitForTimeout(300);
        if (!only || only.has("HWP") || only.has("surface:HWP 도구줄·서식바")) {
          await measure(hwpFrame, "body", { theme, kind: "surface", module: "HWP", screen: "HWP 도구줄·서식바", dialogId: null });
        }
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
        const waitHwpDialogCount = async (count = 1) => {
          await hwpFrame.waitForFunction((wanted) => {
            const visible = [...document.querySelectorAll(".modal-overlay .dialog-wrap, .dialog-overlay .dialog-wrap, .find-dialog")].filter((w) => {
              const r = w.getBoundingClientRect();
              return r.width > 0 && r.height > 0 && getComputedStyle(w).visibility !== "hidden" && !w.closest("[hidden]");
            });
            return visible.length >= wanted;
          }, count, { timeout: 4000 });
        };
        const closeHwpDialogs = async () => {
          await hwpFrame.evaluate(() => {
            for (const ov of document.querySelectorAll(".modal-overlay, .dialog-overlay, dialog[open], .find-dialog")) {
              const close = ov.querySelector(".dialog-close, .dialog-btn:not(.dialog-btn-primary)");
              if (close) close.click();
            }
          });
          await page.waitForTimeout(100);
        };
        const resetHwpDocument = async () => {
          await page.evaluate(() => window.__eoCall("createBlankDocument", { skipUnsavedGuard: true }));
          await page.evaluate(() => window.__eoCall("applyCopilotEdits", { steps: [{ kind: "append", texts: ["다람쥐", "가지", "나비"] }] }));
          await page.waitForTimeout(120);
        };
        const prepareMemoHere = async () => {
          await resetHwpDocument();
          const read = await page.evaluate(() => window.__eoCall("readParagraphRange", { startIndex: 0, count: 1 }));
          const length = Array.from(String(read?.paragraphs?.[0]?.text ?? "")).length;
          await page.evaluate((len) => window.__eoCall("focusTarget", {
            target: { kind: "body_paragraph", section: 0, paragraph: 0, charOffset: 0, length: len },
          }), length);
          await page.waitForTimeout(140);
        };
        const fireHwpCommand = (id, params) => {
          void page.evaluate(([cmd, p]) => window.__eoCall("automation.execute", { id: cmd, allowDialog: true, ...(p === null ? {} : { params: p }) }).catch(() => {}), [id, params ?? null]);
        };
        const awaitHwpCommand = async (id) => {
          await page.evaluate((cmd) => window.__eoCall("automation.execute", { id: cmd, allowDialog: true }).catch(() => {}), id);
        };
        const prepareTable = async (multi) => {
          await resetHwpDocument();
          fireHwpCommand("table:create");
          await hwpFrame.waitForSelector(".modal-overlay .dialog-wrap .dialog-btn-primary");
          await hwpFrame.locator(".modal-overlay .dialog-wrap .dialog-btn-primary").last().click();
          await page.waitForTimeout(250);
          if (!multi) return;
          await awaitHwpCommand("table:cell-selection-enter");
          await page.waitForTimeout(100);
          await page.keyboard.press("Shift+ArrowRight");
          await page.keyboard.press("Shift+ArrowRight");
          await page.keyboard.press("ArrowRight");
          await page.waitForTimeout(100);
        };
        const preparePassword = async () => {
          await resetHwpDocument();
          fireHwpCommand("file:set-password");
          await hwpFrame.waitForSelector(".modal-overlay input[type=password]");
          const inputs = hwpFrame.locator(".modal-overlay input[type=password]");
          await inputs.nth(0).fill("secret-1234");
          await inputs.nth(1).fill("secret-1234");
          await hwpFrame.locator(".modal-overlay .dialog-btn-primary").last().click();
          await page.waitForTimeout(350);
        };
        const openParent = async (id, count = 1) => {
          fireHwpCommand(id);
          await waitHwpDialogCount(count);
          await page.waitForTimeout(120);
        };
        const openPasswordPrompt = async () => {
          await resetHwpDocument();
          fireHwpCommand("file:set-password");
          await hwpFrame.waitForSelector(".modal-overlay input[type=password]");
          const inputs = hwpFrame.locator(".modal-overlay input[type=password]");
          await inputs.nth(0).fill("secret-1234");
          await inputs.nth(1).fill("secret-1234");
          await hwpFrame.locator(".modal-overlay .dialog-btn-primary").last().click();
          await page.waitForTimeout(350);
          const bytes = await page.evaluate(async () => Array.from(new Uint8Array(await window.__eoCall("exportHwpProtected", {}))));
          void page.evaluate((data) => window.__eoCall("loadFile", { data: new Uint8Array(data), fileName: "protected.hwp", skipUnsavedGuard: true }).catch(() => {}), bytes);
          await waitHwpDialogCount(1);
          await page.waitForTimeout(150);
        };
        const openSubdialog = async (mode) => {
          if (mode === "password-open") {
            await openPasswordPrompt();
          } else if (mode === "style-add") {
            await openParent("format:style-dialog");
            await hwpFrame.locator(".sd-icon-btn").first().click();
            await waitHwpDialogCount(2);
          } else if (mode === "font-set") {
            await openParent("tool:options");
            await hwpFrame.locator(".opt-fontset-btn").filter({ hasText: "대표 글꼴 등록하기" }).first().click();
            await waitHwpDialogCount(2);
          } else if (mode === "font-set-edit") {
            await openParent("tool:options");
            await hwpFrame.locator(".opt-fontset-btn").filter({ hasText: "대표 글꼴 등록하기" }).first().click();
            await waitHwpDialogCount(2);
            await hwpFrame.locator(".fs-icon-btn").first().click();
            await waitHwpDialogCount(3);
          } else if (mode === "local-font-list") {
            await openParent("tool:options");
            await hwpFrame.locator(".opt-fontset-btn").filter({ hasText: "로컬 글꼴 목록" }).first().click();
            await waitHwpDialogCount(2);
          } else if (mode === "page-option") {
            await openParent("page:setup");
            await hwpFrame.locator(".hwp-pg-print-options").click();
            await waitHwpDialogCount(2);
          }
          await page.waitForTimeout(120);
        };
        const SUBDIALOG_MODES = new Set(["style-add", "font-set", "font-set-edit", "local-font-list", "page-option", "password-open"]);
        const DIRECT_DIALOG_MODES = new Set([
          "dialog:hyperlink-delete", "dialog:link-destination", "dialog:confirm",
          "dialog:unsaved", "dialog:drop", "dialog:cell-delete",
        ]);
        const FIXTURE_MODES = new Set(["equation-select", "picture-select", "shape-select"]);
        const loadHwpFixture = async (kind, fileName) => {
          const bytes = Array.from(fs.readFileSync(HWP_FIXTURES[kind]));
          await page.evaluate(async ([data, name]) => {
            await window.__eoCall("loadFile", { data: new Uint8Array(data), fileName: name, skipUnsavedGuard: true });
          }, [bytes, fileName]);
          await page.waitForTimeout(600);
        };
        const waitHwpObjectLayout = async (type, occurrence = 0) => {
          await hwpFrame.waitForFunction(([wanted, occ]) => {
            const wasm = window.rhwpStudio?.automation?.options?.dispatcher?.services?.wasm;
            if (!wasm?.sessionId) return false;
            for (let p = 0; p < Math.max(1, wasm.pageCount); p += 1) {
              const hits = (wasm.getPageControlLayout(p)?.controls ?? []).filter((c) => c.type === wanted);
              if (hits.length > occ) return true;
            }
            return false;
          }, [type, occurrence], { timeout: 8000 });
        };
        const clickHwpObject = async (type, occurrence = 0) => {
          await waitHwpObjectLayout(type, occurrence);
          const info = await hwpFrame.evaluate(([wanted, occ]) => {
            const wasm = window.rhwpStudio.automation.options.dispatcher.services.wasm;
            for (let p = 0; p < Math.max(1, wasm.pageCount); p += 1) {
              const item = (wasm.getPageControlLayout(p)?.controls ?? []).filter((c) => c.type === wanted)[occ];
              if (!item) continue;
              const pageInfo = wasm.getPageInfo(p);
              return { pageIndex: p, x: item.x, y: item.y, w: item.w, h: item.h, pageWidth: pageInfo.width, pageHeight: pageInfo.height };
            }
            return null;
          }, [type, occurrence]);
          if (!info) throw new Error(`HWP ${type} layout item not found`);
          let canvas = hwpFrame.locator(`canvas.document-page-canvas[data-rhwp-page="${info.pageIndex}"]`);
          if (!(await canvas.count())) canvas = hwpFrame.locator(".document-page-canvas").nth(info.pageIndex);
          const box = await canvas.boundingBox();
          if (!box || box.width <= 0 || box.height <= 0) throw new Error(`HWP page ${info.pageIndex} canvas not visible`);
          const cx = box.x + (info.x + info.w / 2) * (box.width / info.pageWidth);
          const cy = box.y + (info.y + info.h / 2) * (box.height / info.pageHeight);
          await page.mouse.click(cx, cy);
          await page.waitForTimeout(280);
        };
        const insertClickHereViaParams = async () => {
          await resetHwpDocument();
          await page.evaluate(() => window.__eoCall("automation.execute", {
            id: "insert:field", allowDialog: false,
            params: { type: "clickhere", guide: "이름", name: "field1", memo: "메모" },
          }));
          await page.waitForTimeout(220);
          await page.keyboard.press("ArrowLeft");
          await page.waitForTimeout(120);
        };
        const createHwpHyperlink = async (uri, text = "문서") => {
          await resetHwpDocument();
          const read = await page.evaluate(() => window.__eoCall("readParagraphRange", { startIndex: 0, count: 1 }));
          const length = Array.from(String(read?.paragraphs?.[0]?.text ?? "")).length;
          await page.evaluate((len) => window.__eoCall("focusTarget", {
            target: { kind: "body_paragraph", section: 0, paragraph: 0, charOffset: 0, length: len },
          }), length);
          await page.waitForTimeout(120);
          fireHwpCommand("insert:hyperlink");
          await hwpFrame.waitForSelector(".dialog-wrap.dialog-hyperlink");
          await hwpFrame.locator("#hyperlink-text").fill(text);
          await hwpFrame.locator("#hyperlink-uri").fill(uri);
          await hwpFrame.locator(".dialog-wrap.dialog-hyperlink .dialog-btn-primary").click();
          await hwpFrame.waitForFunction(() => !document.querySelector(".dialog-wrap.dialog-hyperlink"), undefined, { timeout: 4000 });
          await page.waitForTimeout(280);
        };
        const openDirectHwpDialog = async (mode) => {
          if (mode === "dialog:confirm") {
            await insertClickHereViaParams();
            await awaitHwpCommand("field:remove");
            await waitHwpDialogCount(1);
          } else if (mode === "dialog:unsaved") {
            await resetHwpDocument();
            await page.evaluate(() => window.__eoCall("applyCopilotEdits", { steps: [{ kind: "append", texts: ["변경"] }] }));
            await page.waitForTimeout(160);
            void page.evaluate(() => window.__eoCall("createBlankDocument", {}).catch(() => {}));
            await waitHwpDialogCount(1);
          } else if (mode === "dialog:drop") {
            await resetHwpDocument();
            await hwpFrame.evaluate(() => {
              const dt = new DataTransfer();
              dt.items.add(new File([new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])], "sample.png", { type: "image/png" }));
              const target = document.getElementById("scroll-container") || document.body;
              target.dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: dt }));
            });
            await waitHwpDialogCount(1);
          } else if (mode === "dialog:cell-delete") {
            await prepareTable(false);
            await awaitHwpCommand("table:cell-selection-enter");
            await page.waitForTimeout(120);
            for (let i = 0; i < 2; i += 1) await page.keyboard.press("Shift+ArrowRight");
            for (let i = 0; i < 2; i += 1) await page.keyboard.press("ArrowRight");
            await page.waitForTimeout(120);
            await awaitHwpCommand("edit:delete");
            await waitHwpDialogCount(1);
          } else if (mode === "dialog:hyperlink-delete") {
            await createHwpHyperlink("https://example.com", "문서");
            await page.keyboard.press("ArrowLeft");
            await page.waitForTimeout(100);
            await page.keyboard.press("Backspace");
            await waitHwpDialogCount(1);
          } else if (mode === "dialog:link-destination") {
            await createHwpHyperlink("docs/report.pdf", "문서");
            await hwpFrame.evaluate(async () => {
              const wasm = window.rhwpStudio.automation.options.dispatcher.services.wasm;
              await wasm.prefetchSelectionRects(0, 0, 0, 0, 2);
            });
            const hit = await hwpFrame.evaluate(() => {
              const wasm = window.rhwpStudio.automation.options.dispatcher.services.wasm;
              const rects = wasm.getSelectionRects(0, 0, 0, 0, 2);
              const rect = rects.find((r) => r.width > 0 && r.height > 0);
              if (!rect) return null;
              const pageInfo = wasm.getPageInfo(rect.pageIndex ?? 0);
              return { rect, pageWidth: pageInfo.width, pageHeight: pageInfo.height };
            });
            if (!hit) throw new Error("HWP hyperlink selection rect not found");
            let canvas = hwpFrame.locator(`canvas.document-page-canvas[data-rhwp-page="${hit.rect.pageIndex ?? 0}"]`);
            if (!(await canvas.count())) canvas = hwpFrame.locator(".document-page-canvas").nth(hit.rect.pageIndex ?? 0);
            const box = await canvas.boundingBox();
            if (!box) throw new Error("HWP hyperlink page canvas not visible");
            const cx = box.x + (hit.rect.x + hit.rect.width / 2) * (box.width / hit.pageWidth);
            const cy = box.y + (hit.rect.y + hit.rect.height / 2) * (box.height / hit.pageHeight);
            await page.mouse.click(cx, cy);
            await waitHwpDialogCount(1);
          }
          await page.waitForTimeout(140);
        };
        for (const [screenName, cmdId, prep] of HWP_DIALOG_COMMANDS) {
          if (only && !only.has("HWP") && !only.has(`HWP:${cmdId}`)) continue;
          try {
            await closeHwpDialogs();
            if (prep && DIRECT_DIALOG_MODES.has(prep)) {
              await openDirectHwpDialog(prep);
            } else if (prep && SUBDIALOG_MODES.has(prep)) {
              await openSubdialog(prep);
            } else {
              if (prep === "reset") await resetHwpDocument();
              if (prep === "memo-select") {
                await prepareMemoHere();
              } else if (prep === "equation-select") {
                await loadHwpFixture("equation", "equations.hwp");
                await clickHwpObject("equation");
              } else if (prep === "picture-select") {
                await loadHwpFixture("picture", "pictures.hwp");
                await clickHwpObject("image");
              } else if (prep === "shape-select") {
                await loadHwpFixture("shape", "shapes.hwp");
                await clickHwpObject("shape");
              } else if (prep === "table-object") {
                await prepareTable(false);
                const pressHwpEscape = async () => {
                  await hwpFrame.evaluate(() => {
                    const ih = window.rhwpStudio.automation.options.dispatcher.services.getInputHandler();
                    ih.handleDocumentNavigationKey(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
                  });
                  await page.waitForTimeout(160);
                };
                await pressHwpEscape();
                let tableCtx = await page.evaluate(() => window.__eoCall("automation.context", {}));
                if (!tableCtx?.inTable && !tableCtx?.inTableObjectSelection) {
                  await clickHwpObject("table");
                  await page.waitForTimeout(140);
                  tableCtx = await page.evaluate(() => window.__eoCall("automation.context", {}));
                }
                if (!tableCtx?.inTableObjectSelection) await pressHwpEscape();
                tableCtx = await page.evaluate(() => window.__eoCall("automation.context", {}));
                if (!tableCtx?.inTableObjectSelection) {
                  throw new Error("HWP table object selection did not activate");
                }
              } else if (prep === "field-select" || prep === "link-destination" || prep === "hyperlink-existing" || prep === "hyperlink-existing-edit" || prep === "hyperlink-delete") {
                if (prep === "field-select") {
                  await insertClickHereViaParams();
                } else {
                  await createHwpHyperlink("https://example.com", "문서");
                  await page.keyboard.press("ArrowLeft");
                  await page.waitForTimeout(120);
                }
              }
              if (prep === "select" || cmdId === "format:char-shape" || cmdId === "tool:sort" || cmdId.startsWith("edit:change-")) await selectSortBlock();
              if (prep === "table") await prepareTable(false);
              else if (prep === "table-multi") await prepareTable(true);
              else if (prep === "password") await preparePassword();
              fireHwpCommand(cmdId);
              await waitHwpDialogCount(1);
              if (prep === "hyperlink-existing-edit") {
                await hwpFrame.locator(".modal-overlay .dialog-wrap .dialog-btn-primary").last().click();
                await hwpFrame.waitForSelector(".dialog-wrap.dialog-hyperlink");
                await page.waitForTimeout(140);
              }
              await page.waitForTimeout(120);
            }
            const footerViolations = await hwpFooterViolations(hwpFrame);
            if (cmdId === "format:char-shape") {
              for (const [tabId, tabLabel] of [["basic", "기본"], ["extended", "확장"], ["borderFill", "테두리/배경"]]) {
                await hwpFrame.locator(`.cs-dialog .dialog-tab[data-tab="${tabId}"]`).click();
                await page.waitForTimeout(100);
                await measure(hwpFrame, "__visible_hwp_dialog__", { theme, kind: "dialog", module: "HWP", screen: `${screenName} (${tabLabel})`, dialogId: `hwp:${cmdId}:${tabId}` }, footerViolations);
              }
            } else if (cmdId === "format:para-shape") {
              for (const [tabId, tabLabel] of [["basic", "기본"], ["extended", "확장"], ["tabStops", "탭 설정"], ["borderFill", "테두리/배경"]]) {
                await hwpFrame.locator(`.ps-dialog .dialog-tab[data-tab="${tabId}"]`).click();
                await page.waitForTimeout(100);
                await measure(hwpFrame, "__visible_hwp_dialog__", { theme, kind: "dialog", module: "HWP", screen: `${screenName} (${tabLabel})`, dialogId: `hwp:${cmdId}:${tabId}` }, footerViolations);
              }
            } else if (cmdId === "file:document-info") {
              for (const [tabId, tabLabel] of [["general", "일반"], ["summary", "문서 요약"], ["statistics", "문서 통계"], ["fonts", "글꼴 정보"], ["images", "그림 정보"]]) {
                await hwpFrame.locator(`.doc-info-tabs .dialog-tab[data-tab="${tabId}"]`).click();
                await page.waitForTimeout(100);
                await measure(hwpFrame, "__visible_hwp_dialog__", { theme, kind: "dialog", module: "HWP", screen: `${screenName} (${tabLabel})`, dialogId: `hwp:${cmdId}:${tabId}` }, footerViolations);
              }
            } else if (cmdId === "table:cell-props") {
              for (const [tabId, tabLabel] of [["cell", "셀"], ["basic", "기본"], ["margin", "여백"], ["table", "표"]]) {
                await hwpFrame.locator(`.tcp-dialog .dialog-tab[data-tab="${tabId}"]`).click();
                await page.waitForTimeout(100);
                await measure(hwpFrame, "__visible_hwp_dialog__", { theme, kind: "dialog", module: "HWP", screen: `${screenName} (${tabLabel})`, dialogId: `hwp:${cmdId}:${tabId}` }, footerViolations);
              }
            } else if (cmdId === "table:border-each") {
              for (const [tabId, tabLabel] of [["border", "테두리"], ["background", "배경"], ["diagonal", "대각선"]]) {
                await hwpFrame.locator(`.tcp-border-bg-dialog .dialog-tab[data-tab="${tabId}"]`).click();
                await page.waitForTimeout(100);
                await measure(hwpFrame, "__visible_hwp_dialog__", { theme, kind: "dialog", module: "HWP", screen: `${screenName} (${tabLabel})`, dialogId: `hwp:${cmdId}:${tabId}` }, footerViolations);
              }
            } else if (cmdId === "format:object-properties" && prep === "equation-select") {
              for (const [tabId, tabLabel] of [["basic", "기본"], ["margin", "여백/캡션"], ["equation", "수식"]]) {
                await hwpFrame.locator(`.eq-props-dialog .dialog-tab[data-tab="${tabId}"]`).click();
                await page.waitForTimeout(100);
                await measure(hwpFrame, "__visible_hwp_dialog__", { theme, kind: "dialog", module: "HWP", screen: `${screenName} (${tabLabel})`, dialogId: `hwp:${cmdId}:${tabId}` }, footerViolations);
              }
            } else if (cmdId === "insert:picture-props" && prep === "picture-select") {
              for (const [tabId, tabLabel] of [["basic", "기본"], ["margin", "여백/캡션"], ["line", "선"], ["picture", "그림"], ["shadow", "그림자"], ["reflection", "반사"], ["glow", "광선"], ["softEdge", "부드러운 가장자리"]]) {
                await hwpFrame.locator(`.pp-dialog .dialog-tab[data-tab="${tabId}"]`).click();
                await page.waitForTimeout(100);
                await measure(hwpFrame, "__visible_hwp_dialog__", { theme, kind: "dialog", module: "HWP", screen: `${screenName} (${tabLabel})`, dialogId: `hwp:${cmdId}:${tabId}` }, footerViolations);
              }
            } else if (cmdId === "format:object-properties" && prep === "shape-select") {
              for (const [tabId, tabLabel] of [["basic", "기본"], ["margin", "여백/캡션"], ["line", "선"], ["fill", "채우기"], ["textbox", "글상자"], ["shadow", "그림자"]]) {
                await hwpFrame.locator(`.pp-dialog .dialog-tab[data-tab="${tabId}"]`).click();
                await page.waitForTimeout(100);
                await measure(hwpFrame, "__visible_hwp_dialog__", { theme, kind: "dialog", module: "HWP", screen: `${screenName} (${tabLabel})`, dialogId: `hwp:${cmdId}:${tabId}` }, footerViolations);
              }
            } else if (cmdId === "format:object-properties" && prep === "table-object") {
              for (const [tabId, tabLabel] of [["basic", "기본"], ["margin", "여백/캡션"], ["border", "테두리"], ["background", "배경"], ["table", "표"], ["cell", "셀"]]) {
                await hwpFrame.locator(`.tcp-dialog .dialog-tab[data-tab="${tabId}"]`).click();
                await page.waitForTimeout(100);
                await measure(hwpFrame, "__visible_hwp_dialog__", { theme, kind: "dialog", module: "HWP", screen: `${screenName} (${tabLabel})`, dialogId: `hwp:${cmdId}:${tabId}` }, footerViolations);
              }
            } else if (cmdId === "tool:options") {
              await measure(hwpFrame, "__visible_hwp_dialog__", { theme, kind: "dialog", module: "HWP", screen: screenName, dialogId: `hwp:${cmdId}` }, footerViolations);
              await hwpFrame.locator('.dialog-wrap .dialog-tab[data-tab="file"]').click();
              await page.waitForTimeout(100);
              await measure(hwpFrame, "__visible_hwp_dialog__", { theme, kind: "dialog", module: "HWP", screen: `${screenName} (파일)`, dialogId: `hwp:${cmdId}:file` }, footerViolations);
            } else {
              await measure(hwpFrame, "__visible_hwp_dialog__", { theme, kind: "dialog", module: "HWP", screen: screenName, dialogId: `hwp:${cmdId}` }, footerViolations);
            }
            await closeHwpDialogs();
            await page.keyboard.press("Escape");
            if (cmdId === "format:char-shape" || cmdId === "tool:sort") {
              await page.keyboard.press("ArrowRight");
            }
            if (prep && FIXTURE_MODES.has(prep)) await resetHwpDocument();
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
  tokens: { label: labelTokens, unit: unitTokens, unitBoundary: unitBoundaryTokens, inset: insetTokens, width: widthTokens, button: buttonTokens },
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
