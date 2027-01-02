// Pages(.pages) reference word-processor UI/UX/SVG alignment and PD-778/PD-779 guard contract (PD-1097).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { flushAsyncTurns } from "./webui-dom-harness.mjs";
import { createRunHarness, p } from "./test-support/doc-run-harness.mjs";
import { studioItem } from "./test-support/modules.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => fs.readFileSync(path.join(REPO, rel), "utf8");

async function openPages(content = [p("문서 제목"), p("Pages 편집 화면 기준 본문 문단입니다.")]) {
  const h = await createRunHarness(content);
  h.editor.dataset.eoDocFlavor = "pages";
  h.document.defaultView.__CONSORSOFFICE_ACTIVATE_MODULE__("DOC");
  await flushAsyncTurns(10);
  return h;
}

test("PD-1097: Pages chrome matches DOC 10-tab ribbon, QAT, status bar, backstage, and shared SVG icons", async () => {
  const h = await openPages();
  const doc = h.document;
  const byId = (id) => doc.getElementById(id);

  assert.equal(byId("eo-titlebar-file-icon").dataset.icon, "file-pages");
  assert.equal(doc.querySelector('#eo-titlebar [data-eo-quick="redo"]')?.getAttribute("aria-label"), "다시 실행");
  assert.equal(doc.querySelector('#eo-titlebar [data-eo-quick="print"]')?.getAttribute("aria-label"), "인쇄");

  const tabs = [...doc.querySelectorAll("#eo-ribbon-tabs .eo-ribbon-tab")].map((b) => [b.dataset.ribbonTab, b.textContent.trim()]);
  assert.deepEqual(tabs, [
    ["file", "파일"],
    ["home", "홈"],
    ["insert", "삽입"],
    ["design", "디자인"],
    ["layout", "레이아웃"],
    ["reference", "참조"],
    ["review", "검토"],
    ["view", "보기"],
    ["pen", "펜"],
    ["ai", "AI 도구"],
  ]);

  // Home ribbon includes 서식복사 and paste split menu matching DOC
  const fpBtn = doc.querySelector('#eo-ribbon-tab-body [data-studio-cmd="format-painter"], #icon-toolbar [data-studio-cmd="format-painter"]');
  assert.ok(fpBtn && !fpBtn.hidden, "Pages exposes 서식복사");

  // Insert tab page break uses DOC's layout-breaks icon; Design tab mounts theme gallery
  const groupsByTab = h.host.__CONSORSOFFICE_PAGES_COMMANDS__.PAGES_TAB_GROUPS;
  const insertPageBreak = groupsByTab.insert[0].items.find((it) => it.label.replace(/\s+/g, " ") === "페이지 나누기");
  assert.equal(insertPageBreak?.icon, "layout-breaks");
  assert.ok(groupsByTab.design.length > 0, "Pages has design tab groups");
  assert.ok(groupsByTab.view.some((g) => g.label === "패널"), "Pages keeps Pages-unique 패널 group in View tab");

  // View tab renders DOC's 4 formatting checkboxes
  h.userClick(doc.querySelector('.eo-ribbon-tab[data-ribbon-tab="view"]'));
  await flushAsyncTurns(4);
  const viewChecks = [...doc.querySelectorAll("#eo-ribbon-tab-body input[data-eo-ribbon-setting]")].map((el) => el.getAttribute("aria-label"));
  assert.deepEqual(viewChecks, ["탭 문자", "공백", "단락 기호", "개체의 기준 위치"]);

  // Status bar shows live word count and char count in Pages
  assert.equal(byId("status-word-count").hidden, false);
  assert.match(byId("status-word-count").textContent, /\d+개 단어/);
  assert.match(byId("status-char-count").textContent, /[1-9]\d*자/);

  // Backstage uses 인쇄 wording while keeping Pages-unique Pages 문서만 보기 and 템플릿 선택 화면
  h.userClick(doc.querySelector('.eo-ribbon-tab[data-ribbon-tab="file"]'));
  await flushAsyncTurns(4);
  assert.equal(doc.querySelector('[data-backstage-action="print"]')?.textContent, "인쇄");
  assert.equal(doc.querySelector('[data-backstage-action="properties"]')?.hidden, true);
  h.userClick(doc.querySelector('[data-backstage-action="new"]'));
  await flushAsyncTurns(3);
  assert.ok(byId("eo-backstage-content").textContent.includes("템플릿 선택 화면"));
  h.userClick(doc.querySelector('.eo-ribbon-tab[data-ribbon-tab="home"]'));
  await flushAsyncTurns(4);
});

test("PD-1097: Pages inspector and left navigation eliminate duplicate titles, truncation, and align controls", async () => {
  const h = await openPages();
  const doc = h.document;
  const byId = (id) => doc.getElementById(id);

  // Neutral inspector header prevents header/mode/tab duplicate titles
  assert.equal(byId("pages-inspector-title").textContent, "속성");
  h.userClick(byId("btn-pages-mode-document"));
  await flushAsyncTurns(3);
  assert.equal(byId("pages-inspector-title").textContent, "속성");
  assert.deepEqual(
    [...doc.querySelectorAll("#pages-document-sidebar [data-pages-doc-tab]")].map((b) => b.textContent.trim()),
    ["페이지", "구역"],
  );
  // Document margins sit in 4 single rows with cm units (compatible with --control-width-sm 88px)
  const marginIds = ["pages-doc-margin-top", "pages-doc-margin-bottom", "pages-doc-margin-left", "pages-doc-margin-right"];
  const marginRows = marginIds.map((id) => byId(id).closest(".pages-insp-row"));
  assert.equal(new Set(marginRows).size, 4, "each margin sits on its own row");
  for (const id of marginIds) {
    const row = byId(id).closest(".pages-insp-row");
    assert.equal(row.querySelector(".pages-insp-unit")?.textContent.trim(), "cm", `${id} has cm unit`);
  }
  assert.equal(byId("pages-insp-margin-summary").textContent, "위쪽 2.0 · 아래쪽 2.0 · 왼쪽 2.0 · 오른쪽 2.0 cm");
  assert.equal(byId("pages-doc-section-label").textContent, "구역 1");

  // Left navigation title uses concise 탐색 (never truncates in 148px sidebar)
  assert.equal(byId("pages-thumbs-title").textContent, "탐색");

  // Page setup opens full 4-tab DOC reference dialog while keeping Pages 2.0cm defaults
  h.userClick(studioItem(doc, "layout-paper"));
  await flushAsyncTurns(4);
  assert.equal(byId("doc-page-setup-dialog").open, true);
  assert.equal(byId("doc-ps-facing-row").hidden, true);
  assert.equal(byId("doc-ps-binding-word").hidden, false);
  assert.equal(byId("doc-ps-margin-top-label").textContent, "위쪽(T):");
  byId("doc-page-setup-dialog").close();
});

test("PD-1097: CSS tokens, WebKit label-gap/audit guards, and native menu stay synchronized", () => {
  const tokensCss = read("crates/consorsoffice-app/ui/tokens.css");
  const shellCss = read("crates/consorsoffice-app/ui/shell.css");
  const labelGap = read("scripts/webkit-dom/label-gap.mjs");
  const auditWidth = read("scripts/webkit-dom/audit-box-width.mjs");
  const nativeLayout = read("crates/consorsoffice-desktop/src/native_menu/layout/pages.rs");

  assert.match(tokensCss, /--pages-insp-label-col:\s*76px;/);
  assert.match(shellCss, /\.file-backstage-nav-item\[hidden\]\s*\{\s*display:\s*none;\s*\}/);
  assert.match(shellCss, /\.pages-insp-row\s*>\s*\.pages-insp-sublabel:first-child\s*\{[^}]*var\(--pages-insp-label-col\)/);
  assert.match(labelGap, /\.pages-insp-sublabel,\s*\.pages-insp-label/);
  assert.match(auditWidth, /Pages 검사기\(문서\)/);
  assert.match(nativeLayout, /const FORMAT_PAGES: MenuSpec = menu\(\s*"서식",/);
});
