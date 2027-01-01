import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createWorkspaceHarness, flushAsyncTurns } from "./webui-dom-harness.mjs";
import { createMemoryStorage, switchModule } from "./test-support/modules.mjs";

// PD-1166: SHEET 옵션 ▸ 언어 교정 탭 한국어 실캡처 1:1 정렬, 자동 고침 옵션 하위 대화상자,
// 맞춤법 검사 옵션·사전 언어 콤보와 fail-closed 영속화.

const REPO = fileURLToPath(new URL("../", import.meta.url));
const SHEET_KEY = "consorsoffice.sheet-options";
const byId = (h, id) => h.document.getElementById(id);

async function openMod(extra = {}) {
  const localStorage = extra.localStorage || createMemoryStorage();
  const h = await createWorkspaceHarness({ ...extra, localStorage });
  h.localStorage = localStorage;
  switchModule(h.document, "SHEET");
  await flushAsyncTurns(10);
  return h;
}

async function openOptions(h, tab = "proofing") {
  const item = h.document.querySelector('#menu-bar .md-item[data-kinds~="SHEET"][data-studio-menu-cmd="doc-options"]');
  assert.ok(item, "SHEET options menu item exists");
  h.userClick(item);
  await flushAsyncTurns(6);
  const tabBtn = h.document.querySelector(`#sheet-options-dialog [data-sheet-opt-tab="${tab}"]`);
  assert.ok(tabBtn, `sheet-options-dialog ${tab} tab exists`);
  h.userClick(tabBtn);
  await flushAsyncTurns(4);
}

async function confirm(h, btnId) {
  h.userClick(byId(h, btnId));
  await flushAsyncTurns(6);
}

const PROOF_FLAGS = [
  ["ignore-uppercase", "대문자로 된 단어 건너뛰기", true],
  ["ignore-numbers", "숫자가 있는 단어 건너뛰기", true],
  ["ignore-addresses", "인터넷 주소와 파일 경로 건너뛰기", true],
  ["flag-repeated", "외국어: 반복되는 단어에 플래그 설정", true],
  ["main-wordlist", "기본 사전에 있는 단어로만 추천", false],
];

const AC_LABELS = [
  "자동 고침 옵션 단추 표시(H)",
  "처음 두 문자가 대문자인 경우 고침[THhe → The](O)",
  "문장의 첫 글자를 대문자로[the → The](S)",
  "요일을 대문자로[monday → Monday](N)",
  "한/영 자동 고침(K)",
  "<Caps Lock> 키 사용 오류 고침[THE → The](L)",
  "다음 목록에 있는 내용대로 자동으로 바꾸기(T)",
];

test("PD-1166 SHEET proofing tab matches Korean real capture with ten tabs, two sections, and dictionary language", async () => {
  const h = await openMod();
  await openOptions(h, "proofing");
  const dlg = byId(h, "sheet-options-dialog");
  assert.equal(dlg.open, true);
  assert.deepEqual(
    [...dlg.querySelectorAll(".dialog-tab")].map((t) => t.textContent.trim()),
    ["일반", "수식", "데이터", "언어 교정", "저장", "접근성", "고급", "리본 사용자 지정", "빠른 실행 도구 모음", "추가 기능"],
    "SHEET left navigation adds 데이터 and 언어 교정 after 수식",
  );

  const panel = dlg.querySelector('[data-sheet-opt-panel="proofing"]');
  assert.ok(panel && !panel.hidden, "SHEET proofing panel visible");
  const legends = [...panel.querySelectorAll("legend")].map((el) => el.textContent.trim());
  assert.deepEqual(legends, ["자동 고침 옵션", "ConsorsOffice 프로그램에서 맞춤법 검사"]);
  const autoCorrectRow = panel.querySelector(".sheet-opt-proof-row");
  assert.ok(autoCorrectRow, "auto-correct row exists");
  assert.equal(autoCorrectRow.querySelector(".sheet-opt-proof-desc"), null, "the auto-correct row carries no explanatory sentence");
  const acButton = byId(h, "btn-sheet-opt-ac-open");
  assert.equal(autoCorrectRow.contains(acButton), true);
  assert.equal(acButton.textContent.trim(), "자동 고침 옵션…");
  assert.equal(acButton.dataset.buttonWidth, "lg");

  const checks = [...panel.querySelectorAll('.dialog-checkbox input[type="checkbox"]')];
  assert.deepEqual(
    checks.map((cb) => [cb.id.replace("sheet-opt-proof-", ""), cb.closest("label").querySelector("span").textContent.trim(), cb.checked]),
    PROOF_FLAGS,
    "SHEET proofing checkboxes, labels, defaults",
  );
  assert.equal(byId(h, "sheet-opt-proof-check-typing"), null, "SHEET has no grammar section");
  assert.equal(byId(h, "sheet-opt-proof-mark-grammar"), null, "SHEET has no grammar section");

  const customDict = byId(h, "btn-sheet-opt-custom-dictionary");
  assert.equal(customDict.textContent.trim(), "사용자 지정 사전…");
  assert.equal(customDict.disabled, true);
  assert.equal(customDict.dataset.buttonWidth, "lg");

  const langLabel = panel.querySelector('label[for="sheet-opt-proof-language"]');
  assert.equal(langLabel.textContent.trim(), "사용할 사전의 언어:");
  const langSelect = byId(h, "sheet-opt-proof-language");
  assert.deepEqual(
    [...langSelect.querySelectorAll("option")].map((o) => [o.value, o.textContent.trim()]),
    [["ko-KR", "한국어"]],
  );
  assert.equal(langSelect.value, "ko-KR");
  const langCombo = panel.querySelector('.custom-select[data-select-id="sheet-opt-proof-language"]');
  assert.ok(langCombo, "dictionary language combo uses the shared custom select");
  assert.equal(langCombo.querySelectorAll(".custom-select-arrow").length, 1, "combo has one arrow");

  assert.deepEqual(
    [...dlg.querySelectorAll(".dialog-footer button")].map((b) => b.textContent.trim()),
    ["취소", "확인"],
  );
});

test("PD-1166 SHEET auto-correct dialog matches Korean real capture and applies its draft on confirm", async () => {
  const h = await openMod();
  await openOptions(h);
  h.userClick(byId(h, "btn-sheet-opt-ac-open"));
  await flushAsyncTurns(4);
  const ac = byId(h, "sheet-opt-autocorrect-dialog");
  assert.ok(ac && ac.open, "SHEET auto-correct dialog opens");
  assert.deepEqual(
    [...ac.querySelectorAll("[data-ac-tab]")].map((t) => t.textContent.trim()),
    ["자동 고침", "입력할 때 자동 서식"],
  );
  assert.deepEqual(
    [...ac.querySelectorAll('[data-ac-panel="autocorrect"] .dialog-checkbox span')].map((s) => s.textContent.trim()),
    AC_LABELS,
  );
  assert.deepEqual(
    [...ac.querySelectorAll('[data-ac-panel="autocorrect"] .dialog-checkbox input')].map((cb) => cb.checked),
    [true, true, true, true, false, true, true],
    "SHEET auto-correct defaults",
  );
  const exceptions = byId(h, "btn-sheet-opt-ac-exceptions");
  assert.equal(exceptions.textContent.trim(), "예외 항목(E)…");
  assert.equal(exceptions.disabled, true);
  assert.equal(exceptions.dataset.buttonWidth, "lg");
  assert.equal(byId(h, "btn-sheet-opt-ac-add").dataset.buttonWidth, "md");
  assert.equal(byId(h, "btn-sheet-opt-ac-remove").dataset.buttonWidth, "md");
  assert.deepEqual(
    [...ac.querySelectorAll(".dialog-footer button")].map((b) => [b.textContent.trim(), b.dataset.buttonWidth]),
    [["취소", "sm"], ["확인", "sm"]],
  );
  assert.deepEqual(
    [...ac.querySelectorAll(".sheet-opt-ac-replace-item")].map((el) => el.textContent.replace(/\s+/g, " ").trim()),
    ["(c) → ©", "(e) → €", "(ks) → ㉿", "(r) → ®", "(tel) → ☎"],
  );

  h.userClick(ac.querySelector('[data-ac-tab="autoformat"]'));
  await flushAsyncTurns(2);
  const fmtPanel = ac.querySelector('[data-ac-panel="autoformat"]');
  assert.equal(fmtPanel.hidden, false);
  assert.deepEqual(
    [...fmtPanel.querySelectorAll("legend")].map((el) => el.textContent.trim()),
    ["입력할 때 자동으로 바꾸기", "작업할 때 적용", "작업할 때 자동으로 서식 설정"],
  );
  assert.deepEqual(
    [...fmtPanel.querySelectorAll(".dialog-checkbox span")].map((s) => s.textContent.trim()),
    ["인터넷과 네트워크 경로를 하이퍼링크로 설정", "표에 행 및 열 포함", "표에 수식을 채워 계산된 열 만들기"],
  );
  assert.deepEqual([...fmtPanel.querySelectorAll(".dialog-checkbox input")].map((cb) => cb.checked), [true, true, true]);

  h.userClick(ac.querySelector('[data-ac-tab="autocorrect"]'));
  await flushAsyncTurns(2);
  const ke = byId(h, "sheet-opt-ac-korean-english");
  ke.checked = true;
  byId(h, "sheet-opt-ac-replace-from").value = "(tm)";
  byId(h, "sheet-opt-ac-replace-to").value = "™";
  h.userClick(byId(h, "btn-sheet-opt-ac-add"));
  await flushAsyncTurns(2);
  assert.equal(ac.querySelectorAll(".sheet-opt-ac-replace-item").length, 6);
  const items = [...ac.querySelectorAll(".sheet-opt-ac-replace-item")];
  h.userClick(items[items.length - 1]);
  await flushAsyncTurns(1);
  h.userClick(byId(h, "btn-sheet-opt-ac-remove"));
  await flushAsyncTurns(2);
  assert.equal(ac.querySelectorAll(".sheet-opt-ac-replace-item").length, 5);
  byId(h, "sheet-opt-ac-replace-from").value = "(tm)";
  byId(h, "sheet-opt-ac-replace-to").value = "™";
  h.userClick(byId(h, "btn-sheet-opt-ac-add"));
  await flushAsyncTurns(2);
  h.userClick(byId(h, "btn-sheet-opt-ac-ok"));
  await flushAsyncTurns(3);
  assert.equal(ac.open, false, "auto-correct dialog closed");
  assert.equal(byId(h, "sheet-opt-ac-korean-english").checked, true, "main dialog reflects confirmed auto-correct state");

  await confirm(h, "btn-sheet-opt-ok");
  const stored = JSON.parse(h.localStorage.getItem(SHEET_KEY));
  assert.equal(stored.autoCorrectKoreanEnglish, true);
  assert.deepEqual(stored.autoCorrectReplacements.map((pair) => [pair.from, pair.to]), [
    ["(c)", "©"], ["(e)", "€"], ["(ks)", "㉿"], ["(r)", "®"], ["(tel)", "☎"], ["(tm)", "™"],
  ]);
  assert.equal(h.document.documentElement.dataset.eoAutoCorrectKoreanEnglish, "true");
  assert.equal(h.document.documentElement.dataset.eoProofLanguage, "ko-KR");
});

test("PD-1166 SHEET proofing options persist, restore, discard auto-correct drafts, and fail closed", async () => {
  const h = await openMod();
  await openOptions(h);
  for (const id of [
    "sheet-opt-proof-ignore-uppercase", "sheet-opt-proof-ignore-numbers", "sheet-opt-proof-ignore-addresses",
    "sheet-opt-proof-flag-repeated",
  ]) {
    byId(h, id).checked = false;
  }
  byId(h, "sheet-opt-proof-main-wordlist").checked = true;

  h.userClick(byId(h, "btn-sheet-opt-ac-open"));
  await flushAsyncTurns(4);
  const ac = byId(h, "sheet-opt-autocorrect-dialog");
  byId(h, "sheet-opt-ac-show-button").checked = false;
  byId(h, "sheet-opt-ac-replace-from").value = "(x)";
  byId(h, "sheet-opt-ac-replace-to").value = "×";
  h.userClick(byId(h, "btn-sheet-opt-ac-add"));
  await flushAsyncTurns(2);
  assert.equal(ac.querySelectorAll(".sheet-opt-ac-replace-item").length, 6);
  const cancelBtn = [...ac.querySelectorAll("[data-dialog-close]")].find((b) => b.textContent.trim() === "취소");
  h.userClick(cancelBtn);
  await flushAsyncTurns(3);
  assert.equal(ac.open, false);
  assert.equal(byId(h, "sheet-opt-ac-show-button").checked, true, "cancelled auto-correct draft discarded");
  assert.equal(ac.querySelectorAll(".sheet-opt-ac-replace-item").length, 5, "cancel restores replacement snapshot");

  await confirm(h, "btn-sheet-opt-ok");
  const stored = JSON.parse(h.localStorage.getItem(SHEET_KEY));
  assert.equal(stored.proofIgnoreUppercase, false);
  assert.equal(stored.proofIgnoreNumbers, false);
  assert.equal(stored.proofIgnoreAddresses, false);
  assert.equal(stored.proofFlagRepeated, false);
  assert.equal(stored.proofMainWordListOnly, true);
  assert.equal(stored.proofLanguage, "ko-KR");
  assert.equal(stored.autoCorrectShowOptionsButton, true);
  assert.deepEqual(stored.autoCorrectReplacements.map((pair) => pair.from), ["(c)", "(e)", "(ks)", "(r)", "(tel)"]);

  await openOptions(h);
  assert.equal(byId(h, "sheet-opt-proof-ignore-uppercase").checked, false);
  assert.equal(byId(h, "sheet-opt-proof-main-wordlist").checked, true);

  // Main dialog 취소 keeps previous stored values.
  byId(h, "sheet-opt-proof-ignore-uppercase").checked = true;
  const mainCancel = [...byId(h, "sheet-options-dialog").querySelectorAll(".dialog-footer [data-dialog-close]")][0];
  h.userClick(mainCancel);
  await flushAsyncTurns(4);
  assert.equal(JSON.parse(h.localStorage.getItem(SHEET_KEY)).proofIgnoreUppercase, false, "main cancel keeps stored value");

  const optsApi = h.host.__CONSORSOFFICE_OFFICE_OPTIONS__;
  assert.equal(optsApi.sheetProofIgnoreUppercase(), false);
  assert.equal(optsApi.sheetProofMainWordListOnly(), true);
  assert.equal(optsApi.sheetProofLanguage(), "ko-KR");
  assert.equal(optsApi.sheetAutoCorrectShowOptionsButton(), true);
  assert.deepEqual(optsApi.sheetAutoCorrectReplacements().map((pair) => pair.from), ["(c)", "(e)", "(ks)", "(r)", "(tel)"]);
  assert.equal(optsApi.sheetAutoFormatCalcColumns(), true);

  const h2 = await openMod({
    localStorage: createMemoryStorage({
      [SHEET_KEY]: JSON.stringify({
        proofIgnoreUppercase: "no",
        proofMainWordListOnly: 1,
        proofLanguage: "xx-XX",
        autoCorrectReplacements: [{ from: "", to: "x" }, { from: "(c)", to: "©" }],
        autoFormatCalcColumns: "yes",
      }),
    }),
  });
  const opts = h2.host.__CONSORSOFFICE_OFFICE_OPTIONS__.getSheetOptions();
  assert.equal(opts.proofIgnoreUppercase, true);
  assert.equal(opts.proofMainWordListOnly, false);
  assert.equal(opts.proofLanguage, "ko-KR");
  assert.equal(opts.autoFormatCalcColumns, true);
  assert.deepEqual(opts.autoCorrectReplacements, [{ from: "(c)", to: "©" }]);
});

test("PD-1166 SHEET proofing CSS and markup use shared tokens and dialog sizes", () => {
  const tokensCss = fs.readFileSync(path.join(REPO, "crates/consorsoffice-app/ui/tokens.css"), "utf8");
  const shell = fs.readFileSync(path.join(REPO, "crates/consorsoffice-app/ui/shell.css"), "utf8");
  const html = fs.readFileSync(path.join(REPO, "crates/consorsoffice-app/ui/index.html"), "utf8");
  assert.match(tokensCss, /--options-ac-dialog-width: 460px;/);
  assert.match(tokensCss, /--options-ac-replace-list-height: 128px;/);
  assert.match(shell, /#sheet-opt-autocorrect-dialog \{ width: min\(var\(--options-ac-dialog-width\)/);
  assert.match(shell, /#sheet-opt-autocorrect-dialog \.sheet-opt-ac-replace-item:hover[^}]*background: var\(--ui-hover\)/);
  assert.match(shell, /#sheet-options-dialog \.sheet-opt-proof-inline > \.custom-select \{[^}]*width: var\(--control-width-md\)/);
  assert.match(shell, /#sheet-options-dialog \.dialog-row\.sheet-opt-proof-inline > \.dialog-label:first-child \{[^}]*width: auto/);
  assert.match(shell, /#sheet-options-dialog \.sheet-opt-proof-row \{[^}]*gap: var\(--label-control-gap\)/);
  assert.match(html, /id="sheet-opt-tab-proofing"[^>]*data-sheet-opt-tab="proofing"[^>]*>언어 교정<\/button>/);
  assert.match(html, /id="sheet-opt-panel-proofing"[^>]*data-sheet-opt-panel="proofing"/);
  assert.doesNotMatch(shell, /#sheet-options-dialog[^{]*\.slide-opt-proof-row/, "SHEET dialog does not reuse SLIDE proofing classes");
});
