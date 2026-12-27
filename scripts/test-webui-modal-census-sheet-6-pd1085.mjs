// 모달 전수 매칭 배치 21 완전 번들 PD-1085:
// 1. 연결 대상 세로 메뉴 4종 아이콘(기존 파일/웹 페이지, 현재 문서, 새 문서 만들기, 전자 메일 주소)을
//    참조 실캡처 1:1 형태·비율·선 굵기·색으로 `icons.js`에 등록하고 대화상자 탭에 렌더한다.
// 2. `새 문서 만들기(N)`을 XLSX 단독 제한에서 엔진·저장 검증·창 열기가 모두 지원하는 19종 포맷으로 확장하고,
//    `변경(C)…` 저장 대화상자 형식 필터와 `문서를 나중에 편집(L)`·`문서를 지금 편집(E)` 접근키·행 폭 계약을 고정한다.
// 3. 최근 주소 상한을 8에서 참조 앱 기준(전자 메일 25·열어 본 웹 페이지 25·최근 파일 50)으로 확장하고
//    키보드 탐색 스크롤(`scrollIntoView`)과 PD-1083 가로 스크롤(말줄임 금지)을 함께 고정한다.
import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createWebUiDom, flushAsyncTurns } from "./webui-dom-harness.mjs";
import { readText } from "./test-support/read-text.mjs";
import { switchModule } from "./test-support/modules.mjs";
import { openDemoWorkbook } from "./test-support/demo-fixtures.mjs";
import { readTokenMap, tokenPx } from "./design-tokens.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const UI = (name) => readText(path.join(REPO, "crates/consorsoffice-app/ui", name));
const TOKENS = UI("tokens.css");
const SHELL_CSS = UI("shell.css");
const INDEX_HTML = UI("index.html");
const ICONS_JS = UI("icons.js");
const LINK_UI_JS = UI("sheet-link-ui.js");
const NEW_DOC_RS = readText(path.join(REPO, "crates/consorsoffice-desktop/src/new_document_link.rs"));
const POLICY = readText(path.join(REPO, "docs/policy-decisions.md"));
const DESIGN = readText(path.join(REPO, "docs/design-system.md"));
const PARITY = readText(path.join(REPO, "docs/parity/sheet.md"));
const WEIGHTS = JSON.parse(readText(path.join(REPO, "scripts/node-test-weights.json")));
const CONTRACT_TEST = readText(path.join(REPO, "scripts/test-policy-decisions-contract.mjs"));

const RECENT_EMAILS = "consorsoffice.sheet.recentLinkEmails";
const RECENT_PAGES = "consorsoffice.sheet.recentLinkPages";
const RECENT_FILES = "consorsoffice.sheet.recentLinkFiles";

function memoryStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return { map, getItem: (k) => (map.has(k) ? map.get(k) : null), setItem: (k, v) => map.set(k, String(v)) };
}

const byId = (h, id) => h.document.getElementById(id);

async function openSheetDialog(storage = memoryStorage()) {
  const { sandbox } = await createWebUiDom();
  const cat = sandbox.__CONSORSOFFICE_RIBBON_CATALOG__;
  const offline = sandbox.__CONSORSOFFICE_CREATE_OFFLINE_RPC__({
    getActiveModule: () => "SHEET",
    ribbonCategoryTools: cat.RIBBON_CATEGORY_TOOLS,
    ribbonStyleLabels: cat.RIBBON_STYLE_LABELS,
    contextualToolBadges: cat.CONTEXTUAL_TOOL_BADGES,
    moduleSpecs: cat.MODULE_SPECS,
    localRibbonState: cat.createDefaultRibbonState(),
  });
  const h = await createWebUiDom({
    localStorage: storage,
    testIpc: async (command, payload) => offline[command](payload),
  });
  await openDemoWorkbook(h.document);
  switchModule(h.document, "SHEET");
  await flushAsyncTurns(8);
  h.userClick(h.document.querySelector('.md-item[data-studio-menu-cmd="insert-link"]'));
  await flushAsyncTurns(10);
  return h;
}

test("PD-1085 registers and renders all four reference target icons inside the vertical 연결 대상: menu", async () => {
  const h = await openSheetDialog();
  const dlg = byId(h, "sheet-link-dialog");
  const expected = [
    ["sheet-link-tab-web", "sheet-link-target-web", 11, ["#1a9bd8", "#017843", "#e6cc5c"]],
    ["sheet-link-tab-doc", "sheet-link-target-doc", 6, ["#0151cc", "#3674d7"]],
    ["sheet-link-tab-new", "sheet-link-target-new", 7, ["#c89b14", "#fdda2c", "#fff6a8"]],
    ["sheet-link-tab-email", "sheet-link-target-email", 8, ["#fefcf0", "#f6e27a"]],
  ];
  for (const [tabId, iconName, minLayers, palette] of expected) {
    const tab = byId(h, tabId);
    const holder = tab.querySelector(".sheet-link-target-icon");
    assert.ok(holder, `${tabId} has .sheet-link-target-icon`);
    assert.equal(holder.dataset.icon, iconName);
    assert.equal(holder.getAttribute("aria-hidden"), "true");
    const svg = holder.querySelector("svg.eo-icon");
    assert.ok(svg, `${iconName} rendered an icons.js SVG`);
    assert.equal(svg.getAttribute("viewBox"), "0 0 24 24");
    const paths = [...svg.querySelectorAll("path")];
    assert.equal(paths.length, minLayers, `${iconName} layer count matches reference breakdown`);
    const usedColors = new Set(paths.flatMap((p) => [p.getAttribute("fill"), p.getAttribute("stroke")]).filter(Boolean));
    for (const color of palette) {
      assert.equal(usedColors.has(color), true, `${iconName} carries reference color ${color}`);
    }
    assert.ok(tab.querySelector(".sheet-link-target-text"), `${tabId} wraps its label in .sheet-link-target-text`);
  }
  const tokens = readTokenMap(TOKENS);
  assert.equal(tokenPx(tokens, "--modal-slink-target-icon-size"), 20);
  assert.match(SHELL_CSS, /#sheet-link-dialog \.sheet-link-target-icon \{[^}]*width:\s*var\(--modal-slink-target-icon-size\);/);
  assert.match(ICONS_JS, /"sheet-link-target-web":/);
  assert.match(ICONS_JS, /"sheet-link-target-doc":/);
  assert.match(ICONS_JS, /"sheet-link-target-new":/);
  assert.match(ICONS_JS, /"sheet-link-target-email":/);
  dlg.close();
});

test("PD-1085 expands 새 문서 만들기 to all 19 supported formats, save filters, access keys and full-row path layout", async () => {
  const h = await openSheetDialog();
  const dlg = byId(h, "sheet-link-dialog");
  byId(h, "sheet-link-tab-new").click();
  const lazy = h.host.__CONSORSOFFICE_DIALOG_LAZY__;
  assert.equal(lazy.resolveAccessKey(dlg, "c")?.target, byId(h, "btn-sheet-link-new-change"));
  assert.equal(lazy.resolveAccessKey(dlg, "l")?.target, byId(h, "sheet-link-new-edit-later"));
  assert.equal(lazy.resolveAccessKey(dlg, "e")?.target, byId(h, "sheet-link-new-edit-now"));
  assert.equal(byId(h, "btn-sheet-link-new-change").textContent.trim(), "변경(C)…");
  assert.equal(byId(h, "sheet-link-new-edit-later").closest("label").textContent.trim(), "문서를 나중에 편집(L)");
  assert.equal(byId(h, "sheet-link-new-edit-now").closest("label").textContent.trim(), "문서를 지금 편집(E)");
  assert.equal(byId(h, "sheet-link-new-edit-later").closest("label").children[1]?.tagName, "SPAN", "radio text wrapped in single span so checkbox flex gap does not split the access key");
  assert.equal(byId(h, "sheet-link-new-edit-now").closest("label").children[1]?.tagName, "SPAN", "radio text wrapped in single span so checkbox flex gap does not split the access key");
  assert.ok(byId(h, "sheet-link-new-path").closest(".sheet-link-new-path-row"), "path input and 변경(C)… share a flex row");

  const calls = { pick: [], create: [] };
  h.host.__CONSORSOFFICE_DESKTOP_BRIDGE__ = {
    isAvailable: () => true,
    openLink: async () => {},
    openFileLink: async () => {},
    pickNewDocumentPath: async (name) => {
      calls.pick.push(name);
      return { status: "chosen", folder: "/Users/me/문서", name };
    },
    createNewDocumentLink: async (name, editNow) => {
      calls.create.push([name, editNow]);
      return { status: "created", target: "file:///Users/me/%EB%AC%B8%EC%84%9C/" + encodeURIComponent(name), name };
    },
  };
  byId(h, "sheet-link-new-name").value = "보고서.docx";
  byId(h, "sheet-link-new-name").dispatchEvent({ type: "input", target: byId(h, "sheet-link-new-name") });
  h.userClick(byId(h, "btn-sheet-link-new-change"));
  await flushAsyncTurns(8);
  assert.deepEqual(calls.pick, ["보고서.docx"]);
  h.userClick(byId(h, "btn-sheet-link-apply"));
  await flushAsyncTurns(16);
  assert.deepEqual(calls.create, [["보고서.docx", false]]);
  assert.equal(dlg.open, false);

  for (const ext of [
    "xlsx", "xls", "ods", "csv", "tsv",
    "docx", "doc", "odt", "rtf", "md", "markdown", "txt",
    "hwpx", "hwp", "pptx", "ppt", "ppsx", "odp", "pdf",
  ]) {
    assert.match(NEW_DOC_RS, new RegExp(`\\("${ext}",\\s*"`), `new_document_link.rs lists .${ext}`);
  }
  assert.match(NEW_DOC_RS, /dialog = dialog\.add_filter\(label, &\[ext\]\);/);
  assert.match(NEW_DOC_RS, /dialog\.save_file\(/);
  assert.match(NEW_DOC_RS, /verify_document_bytes\(ext, &bytes\)/);
});

test("PD-1085 raises recent address caps to 25 emails, 25 web pages and 50 files with keyboard scrollIntoView", async () => {
  const emails = Array.from({ length: 30 }, (_, i) => `mailto:u${String(i + 1).padStart(2, "0")}@example.com`);
  const pages = Array.from({ length: 30 }, (_, i) => `https://example.org/p/${String(i + 1).padStart(2, "0")}`);
  const files = Array.from({ length: 60 }, (_, i) => `file:///Users/me/Docs/f${String(i + 1).padStart(2, "0")}.xlsx`);
  const storage = memoryStorage({
    [RECENT_EMAILS]: JSON.stringify(emails),
    [RECENT_PAGES]: JSON.stringify(pages),
    [RECENT_FILES]: JSON.stringify(files),
  });
  const h = await openSheetDialog(storage);
  const entries = byId(h, "sheet-link-web-entries");
  assert.equal(entries.children.length, 50, "현재 폴더 keeps all 50 files of the folder");
  byId(h, "sheet-link-place-pages").click();
  assert.equal(entries.children.length, 25, "열어 본 웹 페이지 caps at 25 entries");
  assert.equal(entries.children[24].dataset.value, "https://example.org/p/25");
  let scrolled = 0;
  entries.children[24].scrollIntoView = () => { scrolled += 1; };
  entries.dispatchEvent({ type: "keydown", key: "End", target: entries });
  assert.equal(scrolled, 1, "keyboard navigation scrolls the chosen row into view");

  byId(h, "sheet-link-place-files").click();
  assert.equal(entries.children.length, 50, "최근에 사용한 파일 caps at 50 entries");
  assert.equal(entries.children[49].dataset.value, "file:///Users/me/Docs/f50.xlsx");

  byId(h, "sheet-link-tab-email").click();
  const recentEmails = byId(h, "sheet-link-email-recent");
  assert.equal(recentEmails.children.length, 25, "최근에 사용한 전자 메일 주소 caps at 25 entries");
  assert.equal(recentEmails.children[24].dataset.value, "mailto:u25@example.com");

  assert.match(LINK_UI_JS, /emails:\s*25/);
  assert.match(LINK_UI_JS, /pages:\s*25/);
  assert.match(LINK_UI_JS, /files:\s*50/);
  assert.match(LINK_UI_JS, /scrollIntoView\?\.\(\{\s*block:\s*"nearest"\s*\}\)/);
  byId(h, "sheet-link-dialog").close();
});

test("PD-1085 policy, design system, parity, contract and weights stay in sync", () => {
  assert.match(POLICY, /^## PD-1085: /m);
  assert.match(POLICY, /- \*\*Decision \(`PD-1085`\)\*\*/);
  assert.match(POLICY, /sheet-link-target-web/);
  assert.match(POLICY, /SUPPORTED_NEW_DOCUMENT_FORMATS/);
  assert.match(POLICY, /25/);
  assert.match(POLICY, /50/);
  assert.match(DESIGN, /PD-1085/);
  assert.match(DESIGN, /--modal-slink-target-icon-size/);
  assert.match(PARITY, /PD-1085/);
  const maxMatch = CONTRACT_TEST.match(/assert\.equal\(stats\.max, (\d+)\)/);
  assert.ok(maxMatch && Number(maxMatch[1]) >= 1085, "policy contract test tracks stats.max >= 1085");
  assert.ok(WEIGHTS["test-webui-modal-census-sheet-6-pd1085.mjs"] >= 1);
  assert.match(INDEX_HTML, /class="sheet-link-new-path-row"/);
});
