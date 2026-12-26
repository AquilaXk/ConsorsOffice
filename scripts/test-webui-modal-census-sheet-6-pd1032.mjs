// 모달 전수 매칭 배치 21 보류 복귀 재작업 PD-1032:
// 공개 한국어 스프레드시트 실화면(데스크톱 스프레드시트 2016~2025)과 공식 지원 문서로 세 대화상자의 문구·접근키·콜론·구조를 재대조한다.
// 1. 하이퍼링크 삽입: 세로 연결 대상 메뉴 이름과 탭/필드 접근키·콜론 복원, 현행 웹 탭 주소 라벨 `주소(E):`.
// 2. 연속 데이터: 실화면 머리글 `방향`·`유형`·`날짜 단위`(콜론 없음), `추세(T)` 유지.
// 3. 이동: 실화면의 `이동:` 목록 라벨·`참조(R):`·`옵션(S)…` 복원과 목록/라벨 배치.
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
  const h = await createWebUiDom({
    testIpc: async (command, payload) => offline[command]?.(payload) ?? { status: "ok" },
  });
  await openDemoWorkbook(h.document);
  switchModule(h.document, "SHEET");
  await flushAsyncTurns(8);
  return h;
}
const clickMenu = async (h, selector) => {
  h.userClick(h.document.querySelector(selector));
  await flushAsyncTurns(8);
};

test("PD-1032 sheet-link-dialog restores measured Korean menu, access keys and colons", async () => {
  const h = await openSheet();
  await clickMenu(h, '.md-item[data-studio-menu-cmd="insert-link"]');
  const dlg = byId(h, "sheet-link-dialog");
  assert.equal(byId(h, "sheet-link-dialog-title").textContent, "하이퍼링크 삽입");
  assert.deepEqual([...dlg.querySelectorAll(".dialog-tab")].map((el) => el.textContent.trim()), [
    "기존 파일/웹 페이지(X)",
    "현재 문서(A)",
    "새 문서 만들기(N)",
    "전자 메일 주소(M)",
  ]);
  assert.deepEqual([...dlg.querySelectorAll(".dialog-label")].map((el) => el.textContent.trim()), [
    "연결 대상:",
    "표시할 텍스트(T):", "주소(E):", "열어 본 페이지(B):", "최근에 사용한 파일(F):",
    "표시할 텍스트(T):", "참조할 셀 입력(E):", "이 문서에서 위치 선택(C):",
    "표시할 텍스트(T):", "새 문서 이름(D):", "전체 경로:", "문서 편집:",
    "표시할 텍스트(T):", "전자 메일 주소(E):", "제목(U):", "최근에 사용한 전자 메일 주소(C):",
  ]);
  assert.equal(byId(h, "btn-sheet-link-file-search").disabled, true, "file: scheme remains refused; policy decision pending");
  assert.equal(dlg.querySelector("#sheet-link-dialog-title").textContent, "하이퍼링크 삽입");
  dlg.close();
});

test("PD-1032 sheet-series-dialog headings match the real dialog and keep 추세(T)", async () => {
  const h = await openSheet();
  await clickMenu(h, '.md-item[data-sheet-act="fill-series"]');
  const dlg = byId(h, "sheet-series-dialog");
  assert.deepEqual([...dlg.querySelectorAll(".sheet-series-heading, .sheet-series-step-row .dialog-label, .sheet-series-stop-row .dialog-label")].map((el) => el.textContent.trim()), [
    "방향", "유형", "날짜 단위", "단계 값(S):", "종료 값(O):",
  ]);
  assert.equal(byId(h, "sheet-series-trend").closest("label").textContent.trim(), "추세(T)");
  assert.equal(byId(h, "sheet-series-trend").closest("label").hidden, false);
  dlg.close();
});

test("PD-1032 sheet-goto-dialog restores 이동: list label, 참조(R): and 옵션(S)…", async () => {
  const h = await openSheet();
  await clickMenu(h, '.md-item[data-sheet-act="goto"]');
  const dlg = byId(h, "sheet-goto-dialog");
  assert.equal(byId(h, "sheet-goto-title").textContent.trim(), "이동");
  const listLabel = byId(h, "sheet-goto-list-label");
  assert.equal(listLabel.textContent.trim(), "이동:");
  assert.equal(byId(h, "sheet-goto-list").getAttribute("aria-labelledby"), "sheet-goto-list-label");
  assert.deepEqual([...dlg.querySelectorAll(".dialog-label")].map((el) => el.textContent.trim()), ["이동:", "참조(R):"]);
  assert.deepEqual([...dlg.querySelectorAll(".sheet-goto-footer .dialog-btn")].map((el) => el.textContent.trim()), ["옵션(S)…", "취소", "확인"]);
  dlg.close();
});

test("PD-1032 layout tokens fit the restored labels without changing measured dialog sizes", () => {
  const tokens = readTokenMap(TOKENS);
  assert.equal(tokenPx(tokens, "--modal-slink-dialog-width"), 415);
  assert.equal(tokenPx(tokens, "--modal-slink-dialog-height"), 374);
  assert.equal(tokenPx(tokens, "--modal-slink-targets-left"), 20);
  assert.equal(tokenPx(tokens, "--modal-slink-target-height"), 60);
  assert.equal(tokenPx(tokens, "--modal-slink-panel-left"), 118);
  assert.equal(tokenPx(tokens, "--modal-slink-panel-width"), 277);
  assert.equal(tokenPx(tokens, "--modal-slink-list-left"), 0);
  assert.equal(tokenPx(tokens, "--modal-goto-dialog-width"), 391);
  assert.equal(tokenPx(tokens, "--modal-goto-dialog-height"), 360);
  assert.equal(tokenPx(tokens, "--modal-goto-list-label-top"), 10);
  assert.equal(tokenPx(tokens, "--modal-goto-list-top"), 31);
  assert.equal(tokenPx(tokens, "--modal-goto-list-height"), 200);
  assert.match(INDEX_HTML, /id="sheet-goto-list-label"[^>]*>이동:</);
});

test("PD-1032 policy, parity, design system and test weights stay in sync", () => {
  assert.match(POLICY, /^## PD-1032: /m);
  assert.match(POLICY, /- \*\*Decision \(`PD-1032`\)\*\*/);
  assert.match(DESIGN, /PD-1032/);
  assert.ok((PARITY.match(/PD-1032/g) ?? []).length >= 3, "all three sheet parity rows cite PD-1032");
  assert.ok(WEIGHTS["test-webui-modal-census-sheet-6-pd1032.mjs"] >= 1);
});
