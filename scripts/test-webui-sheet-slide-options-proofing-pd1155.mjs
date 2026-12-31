import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createWorkspaceHarness, flushAsyncTurns } from "./webui-dom-harness.mjs";
import { createMemoryStorage, switchModule } from "./test-support/modules.mjs";

// PD-1155: SLIDE 옵션 ▸ 언어 교정 탭 한국어 실캡처 1:1 정렬,
// 자동 고침 옵션 하위 대화상자(2탭·치환 목록 추가/삭제·취소 드래프트 폐기),
// 맞춤법·문법 검사 옵션과 fail-closed 영속화. SHEET 옵션은 변경하지 않는다.

const REPO = fileURLToPath(new URL("../", import.meta.url));
const SLIDE_KEY = "consorsoffice.slide-options";
const SHEET_KEY = "consorsoffice.sheet-options";
const byId = (h, id) => h.document.getElementById(id);

async function openMod(mod, extra = {}) {
  const localStorage = extra.localStorage || createMemoryStorage();
  const h = await createWorkspaceHarness({ ...extra, localStorage });
  h.localStorage = localStorage;
  switchModule(h.document, mod);
  await flushAsyncTurns(10);
  return h;
}

async function openOptions(h, mod, tab = "proofing") {
  const item = h.document.querySelector(`#menu-bar .md-item[data-kinds~="${mod}"][data-studio-menu-cmd="doc-options"]`);
  assert.ok(item, `${mod} options menu item exists`);
  h.userClick(item);
  await flushAsyncTurns(6);
  const dialogId = mod === "SHEET" ? "sheet-options-dialog" : "slide-options-dialog";
  const attr = mod === "SHEET" ? "data-sheet-opt-tab" : "data-slide-opt-tab";
  const tabBtn = h.document.querySelector(`#${dialogId} [${attr}="${tab}"]`);
  assert.ok(tabBtn, `${dialogId} ${tab} tab exists`);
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

test("PD-1155 SLIDE proofing tab matches Korean real capture 1:1 with three sections and dependent hide-errors", async () => {
  const h = await openMod("SLIDE");
  await openOptions(h, "SLIDE");
  const dlg = byId(h, "slide-options-dialog");
  assert.equal(dlg.open, true);
  assert.deepEqual(
    [...dlg.querySelectorAll(".dialog-tab")].map((t) => t.textContent.trim()),
    ["일반", "언어 교정", "저장", "접근성", "고급", "리본 사용자 지정", "빠른 실행 도구 모음"],
    "SLIDE left navigation adds 언어 교정 right after 일반",
  );

  const panel = dlg.querySelector('[data-slide-opt-panel="proofing"]');
  assert.ok(panel && !panel.hidden, "SLIDE proofing panel visible");
  const slideLegends = [...panel.querySelectorAll("legend")].map((el) => el.textContent.trim());
  assert.equal(slideLegends.length, 3);
  assert.equal(slideLegends[0], "자동 고침 옵션");
  assert.match(slideLegends[1], /ConsorsOffice 프로그램에서 맞춤법 검사$/);
  assert.equal(slideLegends[2], "SLIDE에서 맞춤법 검사 및 문법 검사");
  const autoCorrectRow = panel.querySelector(".slide-opt-proof-row");
  assert.ok(autoCorrectRow, "auto-correct row exists");
  assert.equal(
    autoCorrectRow.querySelector(".slide-opt-proof-desc").textContent.trim(),
    "프레젠테이션에서 텍스트를 수정하거나 서식을 지정하는 방법을 선택합니다.",
  );
  assert.equal(byId(h, "btn-slide-opt-ac-open").textContent.trim(), "자동 고침 옵션…");
  assert.equal(panel.querySelector('label[for="slide-opt-proof-language"]'), null, "SLIDE has no dictionary language combo");
  const customDict = byId(h, "btn-slide-opt-custom-dictionary");
  assert.equal(customDict.textContent.trim(), "사용자 지정 사전…");
  assert.equal(customDict.disabled, true);

  const checks = [...panel.querySelectorAll('.dialog-checkbox input[type="checkbox"]')];
  assert.deepEqual(
    checks.map((cb) => [cb.id.replace("slide-opt-proof-", ""), cb.closest("label").querySelector("span").textContent.trim(), cb.checked]),
    [
      ...PROOF_FLAGS,
      ["check-typing", "입력할 때 자동으로 맞춤법 검사", false],
      ["hide-errors", "맞춤법 및 문법 오류 숨기기", true],
      ["confused-words", "혼동하기 쉬운 단어", false],
      ["mark-grammar", "입력할 때 문법 오류 표시", true],
    ],
    "SLIDE proofing checkboxes, labels, defaults",
  );
  assert.equal(byId(h, "btn-slide-opt-proof-check").textContent.trim(), "문서 다시 검사");
  assert.equal(byId(h, "slide-opt-proof-hide-errors").disabled, true, "hide-errors disabled while auto check is off");
  const typing = byId(h, "slide-opt-proof-check-typing");
  typing.checked = true;
  typing.dispatchEvent({ type: "change", bubbles: true });
  await flushAsyncTurns(2);
  assert.equal(byId(h, "slide-opt-proof-hide-errors").disabled, false);
});

test("PD-1155 SHEET options stay unchanged with no language proofing tab or panel", async () => {
  const h = await openMod("SHEET");
  await openOptions(h, "SHEET", "general");
  const dlg = byId(h, "sheet-options-dialog");
  assert.equal(dlg.open, true);
  assert.deepEqual(
    [...dlg.querySelectorAll(".dialog-tab")].map((t) => t.textContent.trim()),
    ["일반", "수식", "저장", "접근성", "고급", "리본 사용자 지정", "빠른 실행 도구 모음"],
    "SHEET keeps its seven tabs without 언어 교정",
  );
  assert.equal(dlg.querySelector('[data-sheet-opt-tab="proofing"]'), null);
  assert.equal(dlg.querySelector('[data-sheet-opt-panel="proofing"]'), null);
  assert.equal(byId(h, "btn-sheet-opt-ac-open"), null);
  assert.equal(byId(h, "sheet-opt-autocorrect-dialog"), null);
  const opts = h.host.__CONSORSOFFICE_OFFICE_OPTIONS__.getSheetOptions();
  for (const key of [
    "autoCorrectShowOptionsButton",
    "autoCorrectReplacements",
    "autoFormatHyperlinks",
    "proofIgnoreUppercase",
    "proofHideErrors",
    "proofMarkGrammar",
  ]) {
    assert.equal(Object.hasOwn(opts, key), false, `SHEET options do not gain ${key}`);
  }
  await confirm(h, "btn-sheet-opt-ok");
  const stored = JSON.parse(h.localStorage.getItem(SHEET_KEY));
  assert.equal(Object.hasOwn(stored, "proofIgnoreUppercase"), false, "SHEET storage gains no proofing keys");
});

test("PD-1155 auto-correct dialog matches Korean real capture 1:1 and its draft applies on confirm", async () => {
  const h = await openMod("SLIDE");
  await openOptions(h, "SLIDE");
  h.userClick(byId(h, "btn-slide-opt-ac-open"));
  await flushAsyncTurns(4);
  const ac = byId(h, "slide-opt-autocorrect-dialog");
  assert.ok(ac && ac.open, "auto-correct dialog opens");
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
    "SLIDE auto-correct defaults",
  );
  assert.equal(byId(h, "btn-slide-opt-ac-exceptions").disabled, true);
  assert.deepEqual(
    [...ac.querySelectorAll(".slide-opt-ac-replace-item")].map((el) => el.textContent.replace(/\s+/g, " ").trim()),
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
  const ke = byId(h, "slide-opt-ac-korean-english");
  ke.checked = true;
  byId(h, "slide-opt-ac-replace-from").value = "(tm)";
  byId(h, "slide-opt-ac-replace-to").value = "™";
  h.userClick(byId(h, "btn-slide-opt-ac-add"));
  await flushAsyncTurns(2);
  assert.equal(ac.querySelectorAll(".slide-opt-ac-replace-item").length, 6);
  const items = [...ac.querySelectorAll(".slide-opt-ac-replace-item")];
  h.userClick(items[items.length - 1]);
  await flushAsyncTurns(1);
  h.userClick(byId(h, "btn-slide-opt-ac-remove"));
  await flushAsyncTurns(2);
  assert.equal(ac.querySelectorAll(".slide-opt-ac-replace-item").length, 5);
  byId(h, "slide-opt-ac-replace-from").value = "(tm)";
  byId(h, "slide-opt-ac-replace-to").value = "™";
  h.userClick(byId(h, "btn-slide-opt-ac-add"));
  await flushAsyncTurns(2);
  h.userClick(byId(h, "btn-slide-opt-ac-ok"));
  await flushAsyncTurns(3);
  assert.equal(ac.open, false, "auto-correct dialog closed");
  assert.equal(byId(h, "slide-opt-ac-korean-english").checked, true, "main dialog reflects confirmed auto-correct state");

  await confirm(h, "btn-slide-opt-ok");
  const stored = JSON.parse(h.localStorage.getItem(SLIDE_KEY));
  assert.equal(stored.autoCorrectKoreanEnglish, true);
  assert.deepEqual(stored.autoCorrectReplacements.map((pair) => [pair.from, pair.to]), [
    ["(c)", "©"], ["(e)", "€"], ["(ks)", "㉿"], ["(r)", "®"], ["(tel)", "☎"], ["(tm)", "™"],
  ]);
});

test("PD-1155 proofing options persist, restore on reopen, discard auto-correct drafts on cancel, and validate fail-closed", async () => {
  const h = await openMod("SLIDE");
  await openOptions(h, "SLIDE");
  for (const id of [
    "slide-opt-proof-ignore-uppercase", "slide-opt-proof-ignore-numbers", "slide-opt-proof-ignore-addresses",
    "slide-opt-proof-flag-repeated", "slide-opt-proof-mark-grammar",
  ]) {
    byId(h, id).checked = false;
  }
  byId(h, "slide-opt-proof-main-wordlist").checked = true;
  byId(h, "slide-opt-proof-check-typing").checked = true;
  byId(h, "slide-opt-proof-confused-words").checked = true;

  h.userClick(byId(h, "btn-slide-opt-ac-open"));
  await flushAsyncTurns(4);
  const ac = byId(h, "slide-opt-autocorrect-dialog");
  byId(h, "slide-opt-ac-show-button").checked = false;
  byId(h, "slide-opt-ac-replace-from").value = "(x)";
  byId(h, "slide-opt-ac-replace-to").value = "×";
  h.userClick(byId(h, "btn-slide-opt-ac-add"));
  await flushAsyncTurns(2);
  assert.equal(ac.querySelectorAll(".slide-opt-ac-replace-item").length, 6);
  const cancelBtn = [...ac.querySelectorAll("[data-dialog-close]")].find((b) => b.textContent.trim() === "취소");
  h.userClick(cancelBtn);
  await flushAsyncTurns(3);
  assert.equal(ac.open, false);
  assert.equal(byId(h, "slide-opt-ac-show-button").checked, true, "cancelled auto-correct draft discarded");
  assert.equal(ac.querySelectorAll(".slide-opt-ac-replace-item").length, 5, "cancel restores replacement list snapshot");

  await confirm(h, "btn-slide-opt-ok");
  const stored = JSON.parse(h.localStorage.getItem(SLIDE_KEY));
  assert.equal(stored.proofIgnoreUppercase, false);
  assert.equal(stored.proofIgnoreNumbers, false);
  assert.equal(stored.proofIgnoreAddresses, false);
  assert.equal(stored.proofFlagRepeated, false);
  assert.equal(stored.proofMainWordListOnly, true);
  assert.equal(stored.proofCheckTyping, true);
  assert.equal(stored.proofConfusedWords, true);
  assert.equal(stored.proofMarkGrammar, false);
  assert.equal(stored.autoCorrectShowOptionsButton, true);
  assert.deepEqual(stored.autoCorrectReplacements.map((pair) => pair.from), ["(c)", "(e)", "(ks)", "(r)", "(tel)"]);

  await openOptions(h, "SLIDE");
  assert.equal(byId(h, "slide-opt-proof-ignore-uppercase").checked, false);
  assert.equal(byId(h, "slide-opt-proof-main-wordlist").checked, true);
  assert.equal(byId(h, "slide-opt-proof-check-typing").checked, true);
  assert.equal(byId(h, "slide-opt-proof-hide-errors").disabled, false);
  assert.equal(byId(h, "slide-opt-proof-mark-grammar").checked, false);

  // Main dialog 취소 keeps previous stored values.
  byId(h, "slide-opt-proof-ignore-uppercase").checked = true;
  const mainCancel = [...byId(h, "slide-options-dialog").querySelectorAll(".dialog-footer [data-dialog-close]")][0];
  h.userClick(mainCancel);
  await flushAsyncTurns(4);
  assert.equal(JSON.parse(h.localStorage.getItem(SLIDE_KEY)).proofIgnoreUppercase, false, "main cancel keeps stored value");

  const optsApi = h.host.__CONSORSOFFICE_OFFICE_OPTIONS__;
  assert.equal(optsApi.slideProofIgnoreUppercase(), false);
  assert.equal(optsApi.slideProofMainWordListOnly(), true);
  assert.equal(optsApi.slideProofCheckTyping(), true);
  assert.equal(optsApi.slideProofMarkGrammar(), false);
  assert.deepEqual(optsApi.slideAutoCorrectReplacements().map((pair) => pair.from), ["(c)", "(e)", "(ks)", "(r)", "(tel)"]);

  // Fail-closed storage: wrong types and malformed replacement lists fall back safely.
  const h2 = await openMod("SLIDE", {
    localStorage: createMemoryStorage({
      [SLIDE_KEY]: JSON.stringify({
        proofIgnoreUppercase: "no",
        proofMainWordListOnly: 1,
        proofHideErrors: 0,
        autoCorrectReplacements: [{ from: "", to: "x" }, { from: "(c)", to: "©" }],
        autoFormatCalcColumns: "yes",
      }),
    }),
  });
  const opts = h2.host.__CONSORSOFFICE_OFFICE_OPTIONS__.getSlideOptions();
  assert.equal(opts.proofIgnoreUppercase, true);
  assert.equal(opts.proofMainWordListOnly, false);
  assert.equal(opts.proofHideErrors, true);
  assert.equal(opts.autoFormatCalcColumns, true);
  assert.deepEqual(opts.autoCorrectReplacements, [{ from: "(c)", to: "©" }]);
});

test("PD-1155 proofing CSS uses shared tokens and SLIDE-only selectors", () => {
  const tokensCss = fs.readFileSync(path.join(REPO, "crates/consorsoffice-app/ui/tokens.css"), "utf8");
  const shell = fs.readFileSync(path.join(REPO, "crates/consorsoffice-app/ui/shell.css"), "utf8");
  assert.match(tokensCss, /--options-ac-dialog-width: 460px;/);
  assert.match(tokensCss, /--options-ac-replace-list-height: 128px;/);
  assert.match(shell, /#slide-opt-autocorrect-dialog \{ width: min\(var\(--options-ac-dialog-width\)/);
  assert.match(shell, /#slide-opt-autocorrect-dialog \.slide-opt-ac-replace-item:hover[^}]*background: var\(--ui-hover\)/);
  assert.doesNotMatch(shell, /#sheet-options-dialog[^{]*\.slide-opt-proof-row/, "SHEET dialog does not use SLIDE proofing layout");
});
