// 모달 전수 매칭 배치 21 보류 복귀 재작업 PD-1040:
// 실화면 대조로 확인한 하이퍼링크 삽입 좌측 `연결 대상:` 세로 메뉴와 전자 메일 `제목(U)`·접근키를 구현한다.
// `새 문서 만들기(N)`은 로컬 파일 링크(`file:`) 거부와 새 문서/경로 선택 경로 부재로 기능 부재로 확정한다.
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
const DESIGN = readText(path.join(REPO, "docs/design-system.md"));
const PARITY = readText(path.join(REPO, "docs/parity/sheet.md"));
const POLICY = readText(path.join(REPO, "docs/policy-decisions.md"));
const WEIGHTS = JSON.parse(readText(path.join(REPO, "scripts/node-test-weights.json")));

const byId = (h, id) => h.document.getElementById(id);
async function openSheet() {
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
  const h = await createWebUiDom({ testIpc: (command, payload) => offline[command](payload) });
  await openDemoWorkbook(h.document);
  switchModule(h.document, "SHEET");
  await flushAsyncTurns(8);
  return h;
}
const clickMenu = async (h, selector) => {
  h.userClick(h.document.querySelector(selector));
  await flushAsyncTurns(8);
};
const selectCell = async (h, ref) => {
  const cell = h.document.querySelector(`#pane-sheet td[data-cell="${ref}"]`);
  cell.focus();
  cell.dispatchEvent({ type: "mousedown", target: cell, button: 0, bubbles: true });
  cell.dispatchEvent({ type: "mouseup", target: cell, button: 0, bubbles: true });
  await flushAsyncTurns(4);
  return cell;
};

test("PD-1040 sheet-link-dialog uses the left 연결 대상: vertical menu with the four implemented targets", async () => {
  const h = await openSheet();
  await clickMenu(h, '.md-item[data-studio-menu-cmd="insert-link"]');
  const dlg = byId(h, "sheet-link-dialog");
  assert.equal(dlg.querySelector(".dialog-tabs"), null, "the horizontal tab strip is gone");
  const label = dlg.querySelector(".sheet-link-targets-label");
  assert.equal(label?.textContent.trim(), "연결 대상:");
  const menu = dlg.querySelector(".sheet-link-targets");
  assert.equal(menu?.getAttribute("role"), "tablist");
  assert.equal(menu?.getAttribute("aria-orientation"), "vertical");
  assert.equal(menu?.getAttribute("aria-labelledby"), "sheet-link-targets-label");
  assert.deepEqual([...menu.querySelectorAll(".dialog-tab")].map((el) => [el.id, el.textContent.trim(), el.getAttribute("aria-selected")]), [
    ["sheet-link-tab-web", "기존 파일/웹 페이지(X)", "true"],
    ["sheet-link-tab-doc", "현재 문서(A)", "false"],
    ["sheet-link-tab-new", "새 문서 만들기(N)", "false"],
    ["sheet-link-tab-email", "전자 메일 주소(M)", "false"],
  ]);
  assert.equal(menu.querySelectorAll(".dialog-tab").length, 4);
  assert.equal(menu.textContent.includes("새 문서 만들기"), true, "the new-document target is implemented (PD-1071)");
  dlg.close();
});

test("PD-1040 email tab adds 제목(U), keeps 표시할 텍스트(T) and 전자 메일 주소(E), and resolves Alt access keys", async () => {
  const h = await openSheet();
  await clickMenu(h, '.md-item[data-studio-menu-cmd="insert-link"]');
  const dlg = byId(h, "sheet-link-dialog");
  assert.deepEqual([...dlg.querySelectorAll(".dialog-label")].map((el) => el.textContent.trim()), [
    "연결 대상:",
    "표시할 텍스트(T):", "주소(E):", "열어 본 페이지(B):", "최근에 사용한 파일(F):",
    "표시할 텍스트(T):", "참조할 셀 입력(E):", "이 문서에서 위치 선택(C):",
    "표시할 텍스트(T):", "새 문서 이름(D):", "전체 경로:", "문서 편집:",
    "표시할 텍스트(T):", "전자 메일 주소(E):", "제목(U):", "최근에 사용한 전자 메일 주소(C):",
  ]);
  const lazy = h.host.__CONSORSOFFICE_DIALOG_LAZY__;
  assert.equal(lazy.resolveAccessKey(dlg, "x")?.target, byId(h, "sheet-link-tab-web"));
  assert.equal(lazy.resolveAccessKey(dlg, "a")?.target, byId(h, "sheet-link-tab-doc"));
  assert.equal(lazy.resolveAccessKey(dlg, "n")?.target, byId(h, "sheet-link-tab-new"));
  assert.equal(lazy.resolveAccessKey(dlg, "m")?.target, byId(h, "sheet-link-tab-email"));
  const press = (code, key) => lazy.handleAccessKey({ altKey: true, ctrlKey: false, metaKey: false, code, key, preventDefault() {} }, dlg);
  assert.equal(press("KeyN", "n"), true);
  assert.equal(byId(h, "sheet-link-pane-new").hidden, false);
  assert.equal(lazy.resolveAccessKey(dlg, "d")?.target, byId(h, "sheet-link-new-name"));
  assert.equal(lazy.resolveAccessKey(dlg, "p")?.target, byId(h, "btn-sheet-link-tip-new"));
  assert.equal(press("KeyA", "a"), true);
  assert.equal(byId(h, "sheet-link-pane-doc").hidden, false);
  assert.equal(press("KeyM", "m"), true);
  assert.equal(byId(h, "sheet-link-pane-email").hidden, false);
  assert.equal(lazy.resolveAccessKey(dlg, "t")?.target, byId(h, "sheet-link-email-label"));
  assert.equal(lazy.resolveAccessKey(dlg, "e")?.target, byId(h, "sheet-link-email-address"));
  assert.equal(lazy.resolveAccessKey(dlg, "u")?.target, byId(h, "sheet-link-email-subject"));
  assert.equal(press("KeyU", "u"), true);
  assert.equal(h.document.activeElement, byId(h, "sheet-link-email-subject"));
  dlg.close();
});

test("PD-1040 email subject builds a policy-safe mailto target, reopens split into address and subject, and keeps Korean unencoded", async () => {
  const h = await openSheet();
  const cell = await selectCell(h, "A1");
  await clickMenu(h, '.md-item[data-studio-menu-cmd="insert-link"]');
  byId(h, "sheet-link-tab-email").click();
  byId(h, "sheet-link-email-label").value = "메일";
  byId(h, "sheet-link-email-address").value = "me@example.com";
  byId(h, "sheet-link-email-subject").value = "안녕 하세요 & 환영";
  h.userClick(byId(h, "btn-sheet-link-apply"));
  await flushAsyncTurns(20);
  const expected = "mailto:me@example.com?subject=안녕%20하세요%20%26%20환영";
  assert.equal(byId(h, "sheet-link-dialog").open, false);
  assert.equal(cell.dataset.link, "external");
  assert.equal(cell.getAttribute("title"), expected);
  assert.equal(cell.textContent, "메일");
  assert.equal(h.host.__CONSORSOFFICE_SHEET_LINK__.normalizeTarget(expected), expected);
  assert.equal(h.host.__CONSORSOFFICE_SHEET_LINK__.normalizeTarget("mailto:me@example.com?subject=안녕 하세요"), null, "unencoded spaces stay refused by the address policy");

  await clickMenu(h, '.md-item[data-studio-menu-cmd="insert-link"]');
  assert.equal(byId(h, "sheet-link-dialog-title").textContent, "하이퍼링크 편집");
  assert.equal(byId(h, "sheet-link-tab-email").getAttribute("aria-selected"), "true");
  assert.equal(byId(h, "sheet-link-email-address").value, "me@example.com");
  assert.equal(byId(h, "sheet-link-email-subject").value, "안녕 하세요 & 환영");
  assert.equal(byId(h, "btn-sheet-link-remove").hidden, false);
  byId(h, "sheet-link-dialog").close();

  const second = await selectCell(h, "A2");
  await clickMenu(h, '.md-item[data-studio-menu-cmd="insert-link"]');
  byId(h, "sheet-link-tab-email").click();
  byId(h, "sheet-link-email-address").value = "me@example.com";
  byId(h, "sheet-link-email-subject").value = "네이버블로그";
  h.userClick(byId(h, "btn-sheet-link-apply"));
  await flushAsyncTurns(20);
  assert.equal(second.getAttribute("title"), "mailto:me@example.com?subject=네이버블로그", "a space-free Korean subject stays readable like the reference cell");
});

test("PD-1040 layout tokens keep the vertical menu and right content column measured without the old horizontal tabs", () => {
  const tokens = readTokenMap(TOKENS);
  assert.equal(tokenPx(tokens, "--modal-slink-dialog-width"), 415);
  assert.equal(tokenPx(tokens, "--modal-slink-dialog-height"), 374);
  assert.equal(tokenPx(tokens, "--modal-slink-targets-left"), 20);
  assert.equal(tokenPx(tokens, "--modal-slink-targets-top"), 25);
  assert.equal(tokenPx(tokens, "--modal-slink-target-height"), 60);
  assert.equal(tokenPx(tokens, "--modal-slink-panel-left"), 118);
  assert.equal(tokenPx(tokens, "--modal-slink-panel-top"), 25);
  assert.equal(tokenPx(tokens, "--modal-slink-panel-width"), 277);
  assert.equal(tokenPx(tokens, "--modal-slink-pane-top"), 0);
  assert.equal(tokenPx(tokens, "--modal-slink-list-left"), 0);
  for (const removed of ["--modal-slink-tabs-left", "--modal-slink-tabs-top", "--modal-slink-tabs-width", "--modal-slink-icon-left"]) {
    assert.equal(tokens.has(removed), false, `${removed} removed`);
  }
  assert.match(SHELL_CSS, /#sheet-link-dialog \.sheet-link-targets \{[^}]*flex-direction:\s*column;/);
  assert.match(SHELL_CSS, /#sheet-link-dialog \.sheet-link-targets \.dialog-tab \{[^}]*height:\s*var\(--modal-slink-target-height\);/);
  assert.match(SHELL_CSS, /#sheet-link-pane-email #sheet-link-email-subject \{/);
  assert.ok(INDEX_HTML.includes('id="sheet-link-email-subject"'));
  assert.match(POLICY, /^## PD-1040: /m);
  assert.match(POLICY, /- \*\*Decision \(`PD-1040`\)\*\*/);
  assert.match(POLICY, /새 문서 만들기/);
  assert.match(POLICY, /safe_link_target/);
  assert.match(DESIGN, /PD-1040/);
  assert.match(PARITY, /PD-1040/);
  assert.ok(WEIGHTS["test-webui-modal-census-sheet-6-pd1040.mjs"] >= 1);
});
