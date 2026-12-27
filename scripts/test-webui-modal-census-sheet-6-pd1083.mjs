// 모달 전수 매칭 배치 21 말줄임 결함 PD-1083:
// 하이퍼링크 삽입 대화상자의 찾는 위치 주소 목록(`#sheet-link-web-entries`)과 최근 전자 메일 목록
// (`#sheet-link-email-recent`)에서 긴 https/file/mailto 주소가 말줄임으로 잘리지 않고, 한 줄 행을 유지한 채
// 목록 안에서 가로 스크롤로 끝까지 읽히도록 고정한다. 참조 앱 목록은 단일 행·고정 폭·세로 스크롤 목록이며
// 참조 스크롤 뷰는 가로 스크러블러를 함께 갖는다(`link-tabs.txt`의 NSScrollView 가로 NSScroller).
import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createWebUiDom, flushAsyncTurns } from "./webui-dom-harness.mjs";
import { readText } from "./test-support/read-text.mjs";
import { switchModule } from "./test-support/modules.mjs";
import { openDemoWorkbook } from "./test-support/demo-fixtures.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const UI = (name) => readText(path.join(REPO, "crates/consorsoffice-app/ui", name));
const TOKENS = UI("tokens.css");
const SHELL_CSS = UI("shell.css");
const POLICY = readText(path.join(REPO, "docs/policy-decisions.md"));
const DESIGN = readText(path.join(REPO, "docs/design-system.md"));
const PARITY = readText(path.join(REPO, "docs/parity/sheet.md"));
const WEIGHTS = JSON.parse(readText(path.join(REPO, "scripts/node-test-weights.json")));
const CONTRACT = readText(path.join(REPO, "scripts/policy-decisions-contract.mjs"));
const CONTRACT_TEST = readText(path.join(REPO, "scripts/test-policy-decisions-contract.mjs"));

const RECENT_EMAILS = "consorsoffice.sheet.recentLinkEmails";
const RECENT_PAGES = "consorsoffice.sheet.recentLinkPages";
const RECENT_FILES = "consorsoffice.sheet.recentLinkFiles";
const LONG_PAGES = [
  "https://example.com/guide/very-long-path/with/segments?query=hyperlinks&lang=ko",
  "https://example.org/report/2026/annual-summary?token=abcdef0123456789",
];
const LONG_FILES = [
  "file:///Users/aquila/Documents/%EB%B3%B4%EA%B3%A0%EC%84%9C/%EC%98%88%EC%82%B0%EC%95%88.xlsx",
  "file:///Users/aquila/Documents/%EC%B0%B8%EC%A1%B0/%EA%B3%84%ED%9A%8D.docx",
];
const LONG_EMAILS = [
  "mailto:team@example.com?subject=%EC%A3%BC%EA%B0%84%20%EB%B3%B4%EA%B3%A0",
  "mailto:reviewer@example.com",
];

function memoryStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return { map, getItem: (k) => (map.has(k) ? map.get(k) : null), setItem: (k, v) => map.set(k, String(v)) };
}

const byId = (h, id) => h.document.getElementById(id);
const valuesOf = (list) => [...list.children].map((li) => li.dataset.value);
const textsOf = (list) => [...list.children].map((li) => li.textContent);

async function openDialog(storage) {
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

function ruleBody(css, selector) {
  let cursor = 0;
  while (cursor <= css.length) {
    const idx = css.indexOf(selector, cursor);
    assert.ok(idx >= 0, `shell.css is missing the rule ${selector}`);
    const atLineStart = idx === 0 || css[idx - 1] === "\n";
    let pos = idx + selector.length;
    while (pos < css.length && /\s/.test(css[pos])) pos += 1;
    if (atLineStart && css[pos] === "{") {
      const end = css.indexOf("}", pos + 1);
      assert.ok(end > pos, `shell.css has an unclosed rule ${selector}`);
      return css.slice(pos + 1, end);
    }
    cursor = idx + Math.max(selector.length, 1);
  }
  assert.fail(`shell.css is missing the rule ${selector}`);
}

test("PD-1083 long place and recent-email addresses stay whole and their lists scroll horizontally", async () => {
  const h = await openDialog(memoryStorage({
    [RECENT_EMAILS]: JSON.stringify(LONG_EMAILS),
    [RECENT_PAGES]: JSON.stringify(LONG_PAGES),
    [RECENT_FILES]: JSON.stringify(LONG_FILES),
  }));
  const entries = byId(h, "sheet-link-web-entries");
  assert.deepEqual(valuesOf(entries), [LONG_FILES[0]], "현재 폴더 shows the chosen folder's long file target");
  assert.deepEqual(textsOf(entries), [LONG_FILES[0]], "row text is the whole address, not a shortened form");
  byId(h, "sheet-link-place-pages").click();
  assert.deepEqual(valuesOf(entries), LONG_PAGES, "열어 본 웹 페이지 keeps the long URLs");
  assert.deepEqual(textsOf(entries), LONG_PAGES);
  byId(h, "sheet-link-place-files").click();
  assert.deepEqual(valuesOf(entries), [LONG_FILES[0], LONG_FILES[1]], "최근에 사용한 파일 keeps the long paths");
  h.userClick(entries.children[0]);
  await flushAsyncTurns(4);
  assert.equal(byId(h, "sheet-link-address").value, LONG_FILES[0], "choosing a long row fills the full address");
  byId(h, "sheet-link-tab-email").click();
  const recent = byId(h, "sheet-link-email-recent");
  assert.deepEqual(valuesOf(recent), LONG_EMAILS, "최근에 사용한 전자 메일 주소 keeps the long mailto targets");
  assert.deepEqual(textsOf(recent), LONG_EMAILS);
  // The combo value bans ellipsis by showing the shortest unique folder tail (PD-1080) and the list rows carry no truncation state.
  const lookin = byId(h, "sheet-link-lookin");
  const shown = [...lookin.querySelectorAll("option")].find((option) => option.value === lookin.value)?.textContent;
  assert.equal(shown, "보고서", "찾는 위치 shows the unique folder tail");
  for (const li of [...entries.children, ...recent.children]) {
    assert.equal(li.dataset.value, li.textContent, "the DOM row keeps the full target for scrolling and copying");
  }
  byId(h, "sheet-link-dialog").close();
});

test("PD-1083 place and recent-email lists keep single-line rows with horizontal scroll instead of ellipsis", () => {
  const listSelectors = ["#sheet-link-dialog #sheet-link-web-entries", "#sheet-link-dialog #sheet-link-email-recent"];
  for (const selector of listSelectors) {
    const body = ruleBody(SHELL_CSS, selector);
    assert.match(body, /overflow:\s*auto;/, `${selector} scrolls both axes`);
    assert.doesNotMatch(body, /overflow(?:-x|-y)?:\s*hidden;/, `${selector} must not clip its long rows`);
    const row = ruleBody(SHELL_CSS, `${selector} li`);
    assert.match(row, /height:\s*var\(--modal-slink-row-height\);/, `${selector} li keeps the 17px single-line row`);
    assert.match(row, /white-space:\s*nowrap;/, `${selector} li keeps addresses on one line`);
    assert.match(row, /width:\s*max-content;/, `${selector} li grows to the whole address so the list can scroll`);
    assert.match(row, /min-width:\s*100%;/, `${selector} li fills the list for short addresses and the selection band`);
    assert.match(row, /overflow:\s*visible;/, `${selector} li does not hide its overflowing text`);
    assert.match(row, /text-overflow:\s*clip;/, `${selector} li overrides the shared ellipsis rule`);
    assert.doesNotMatch(row, /text-overflow:\s*ellipsis;/, `${selector} li must not ellipsize`);
    assert.doesNotMatch(row, /overflow:\s*hidden;/, `${selector} li must not clip`);
  }
  // Only these two address lists override the shared ellipsis; the shared list rule keeps its ellipsis for other dialogs.
  assert.match(SHELL_CSS, /\.tool-dialog \.dialog-list li \{[^}]*text-overflow:\s*ellipsis;/);
  // Geometry measured in PD-1080 stays unchanged: no widening, no wrapping and no new tokens.
  assert.equal(TOKENS.includes("--modal-slink-places-width: 183px;"), true);
  assert.equal(TOKENS.includes("--modal-slink-row-height: 17px;"), true);
  assert.equal(TOKENS.includes("--modal-slink-recent-height: 58px;"), true);
});

test("PD-1083 policy, design system, parity, contract and weights stay in sync", () => {
  assert.match(POLICY, /^## PD-1083: /m);
  assert.match(POLICY, /- \*\*Decision \(`PD-1083`\)\*\*/);
  assert.match(POLICY, /가로 스크롤/);
  assert.match(POLICY, /max-content/);
  assert.match(POLICY, /text-overflow: clip/);
  assert.match(POLICY, /말줄임/);
  assert.match(DESIGN, /PD-1083/);
  assert.match(DESIGN, /가로 스크롤/);
  assert.match(PARITY, /PD-1083/);
  assert.match(PARITY, /가로 스크롤/);
  assert.match(CONTRACT, /1063, 1072/);
  assert.doesNotMatch(CONTRACT, /\b1082\b/);
  const maxMatch = CONTRACT_TEST.match(/assert\.equal\(stats\.max, (\d+)\)/);
  assert.ok(maxMatch && Number(maxMatch[1]) >= 1083, "policy contract test tracks stats.max >= 1083");
  assert.ok(WEIGHTS["test-webui-modal-census-sheet-6-pd1083.mjs"] >= 1);
});
