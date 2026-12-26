import test from "node:test";
import assert from "node:assert/strict";
import { createWorkspaceHarness, flushAsyncTurns } from "./webui-dom-harness.mjs";
import { switchModule } from "./test-support/modules.mjs";
import { openDemoWorkbook } from "./test-support/demo-fixtures.mjs";

// 모달 전수 매칭 배치 30 참조 앱 기준 재작업(PD-996), 후속 결정(PD-1000), MS 한국어 실캡처 문구(PD-1035):
// 1. 새 범위 3필드(제목(T): / 셀 참조(R): / 범위 암호(P):) + 별도 2단계 암호 확인 (사용 권한(E)... 버튼 제외, descriptor 보존 유지)
// 2. 셀 참조 선두 = 표시(=$A$1:$C$5) 및 입력 파싱(= 유무 수용, 악의 입력 거부)
// 3. 목록 창 시트 보호(O)...·적용(A)·취소 롤백·제목 중복 제거·라벨/입력 0px 정렬선
// 4. 세 대화상자 푸터 취소→확인 단일 표준(목록 창 취소→적용(A)→확인, 새 범위·암호 확인 취소→확인) 및 DOM·탭 순서·기본 동작 확인

async function openSheet() {
  const h = await createWorkspaceHarness();
  await openDemoWorkbook(h.document);
  switchModule(h.document, "SHEET");
  await flushAsyncTurns();
  const byId = (id) => h.document.getElementById(id);
  const act = async (name) => {
    h.userClick(h.document.querySelector(`.md-item[data-sheet-act="${name}"]`));
    await flushAsyncTurns(20);
  };
  const click = async (id) => {
    byId(id).click();
    await flushAsyncTurns(20);
  };
  return { ...h, byId, act, click, layout: h.host.__CONSORSOFFICE_SHEET_LAYOUT__ };
}

test("PD-996 formats sqref with leading = and $ markers and parses both = and non-= inputs fail-closed", async () => {
  const h = await openSheet();
  const fmt = h.host.__CONSORSOFFICE_SHEET_PROTECT_RANGES_FORMAT__;
  assert.equal(fmt.formatRangeFormula(["A1:C5"]), "=$A$1:$C$5");
  assert.equal(fmt.formatRangeFormula(["E5"]), "=$E$5");
  assert.equal(fmt.formatRangeFormula(["B2:C3", "E5"]), "=$B$2:$C$3,$E$5");
  assert.equal(fmt.formatRangeFormula([]), "");
  assert.deepEqual(fmt.parseRangeInput("=$A$1:$C$5"), ["A1:C5"]);
  assert.deepEqual(fmt.parseRangeInput("=a1:c5, e5"), ["A1:C5", "E5"]);
  assert.deepEqual(fmt.parseRangeInput("B2:C3"), ["B2:C3"]);
  assert.deepEqual(fmt.parseRangeInput("$b$2:$c$3"), ["B2:C3"]);
  // Fail-closed on malformed inputs.
  for (const bad of ["=", "==A1", "=zz", "zz", "=A1:B2:C3", "=\x00A1", "=A1:XFE1"]) {
    assert.equal(fmt.parseRangeInput(bad), null, `rejects ${JSON.stringify(bad)}`);
  }
  assert.deepEqual(fmt.parseRangeInput(""), []);
});

test("PD-996 2-step 암호 확인 cancel returns to 새 범위 without saving or leaking plaintext", async () => {
  const h = await openSheet();
  await h.act("range-allow");
  await h.click("btn-sheet-ranges-new");
  assert.equal(h.byId("sheet-range-edit-cells").value.startsWith("="), true, "new range prefills leading = selection");
  h.byId("sheet-range-edit-title").value = "기밀범위";
  h.byId("sheet-range-edit-cells").value = "=$A$1:$C$5";
  h.byId("sheet-range-edit-password").value = "Pass!996";
  await h.click("btn-sheet-range-edit-apply");
  assert.equal(h.byId("sheet-password-dialog").open, true);
  assert.equal(h.byId("sheet-password-dialog-title").textContent, "암호 확인");
  assert.equal(h.byId("sheet-password-label").textContent, "암호 다시 입력(P):");
  // Cancel at step 2 returns to 새 범위 without adding range.
  await h.click("btn-sheet-password-cancel");
  assert.equal(h.byId("sheet-password-dialog").open, false);
  assert.equal(h.byId("sheet-range-edit-dialog").open, true);
  assert.equal(h.byId("sheet-ranges-list").querySelectorAll("li").length, 0);
  // Close 새 범위 clears password field.
  await h.click("btn-sheet-range-edit-cancel");
  assert.equal(h.byId("sheet-range-edit-password").value, "");
  assert.equal(h.layout.protectOf("Sheet1"), null);
});

test("PD-996 editing existing range preserves existing password and descriptor when password left blank", async () => {
  const h = await openSheet();
  const pwd = { kind: "both", alg: "SHA-512", hash: "OFFLINE-1-1", salt: "S", spin: 1, key: "K" };
  h.layout.setProtect("Sheet1", {
    on: false,
    deny: [],
    ranges: [{ name: "원본", sqref: ["B2:C3"], pwd, descriptor: "O:BAG:DUD:(A;;CC;;;WD)" }],
  });
  await h.act("range-allow");
  const item = h.byId("sheet-ranges-list").querySelector("li");
  assert.equal(item.querySelectorAll("span")[1].textContent, "=$B$2:$C$3");
  h.userClick(item);
  await flushAsyncTurns(4);
  await h.click("btn-sheet-ranges-edit");
  assert.equal(h.byId("sheet-range-edit-dialog-title").textContent, "범위 변경");
  assert.equal(h.byId("sheet-range-edit-cells").value, "=$B$2:$C$3");
  h.byId("sheet-range-edit-cells").value = "=$B$2:$D$5";
  await h.click("btn-sheet-range-edit-apply");
  assert.equal(h.byId("sheet-password-dialog").open, false, "blank password skips 2nd-step confirm and keeps existing pwd");
  await h.click("btn-sheet-ranges-ok");
  const saved = h.layout.protectOf("Sheet1").ranges[0];
  assert.deepEqual(saved.sqref, ["B2:D5"]);
  assert.deepEqual(saved.pwd, pwd);
  assert.equal(saved.descriptor, "O:BAG:DUD:(A;;CC;;;WD)");
});

test("PD-1000 excludes 사용 권한(E)... and keeps 취소 before 확인 in DOM, tab order, and default actions across all three dialogs", async () => {
  const h = await openSheet();
  await h.act("range-allow");
  const rangesDlg = h.byId("sheet-ranges-dialog");
  const rangesFooter = [...rangesDlg.querySelectorAll(".dialog-footer .dialog-btn")];
  assert.deepEqual(rangesFooter.map((b) => b.textContent.trim()), ["취소", "적용(A)", "확인"]);
  assert.deepEqual(rangesFooter.map((b) => b.id), ["btn-sheet-ranges-cancel", "btn-sheet-ranges-apply", "btn-sheet-ranges-ok"]);
  assert.ok(rangesFooter.every((b) => !b.getAttribute("tabindex") || Number(b.getAttribute("tabindex")) === 0));
  assert.equal(rangesFooter[2].classList.contains("dialog-btn-primary"), true);

  await h.click("btn-sheet-ranges-new");
  const editDlg = h.byId("sheet-range-edit-dialog");
  assert.equal(h.byId("btn-sheet-range-edit-permissions"), null, "사용 권한(E)... button removed");
  assert.equal(editDlg.querySelector(".sheet-range-edit-perm-row"), null);
  const editFooter = [...editDlg.querySelectorAll(".dialog-footer .dialog-btn")];
  assert.deepEqual(editFooter.map((b) => b.textContent.trim()), ["취소", "확인"]);
  assert.deepEqual(editFooter.map((b) => b.id), ["btn-sheet-range-edit-cancel", "btn-sheet-range-edit-apply"]);
  assert.ok(editFooter.every((b) => !b.getAttribute("tabindex") || Number(b.getAttribute("tabindex")) === 0));
  assert.equal(editFooter[1].classList.contains("dialog-btn-primary"), true);

  // Enter in range-edit input triggers default confirm and opens 2-step 암호 확인 dialog.
  h.byId("sheet-range-edit-title").value = "엔터범위";
  h.byId("sheet-range-edit-cells").value = "=$C$2:$D$4";
  h.byId("sheet-range-edit-password").value = "Pass!1000";
  h.byId("sheet-range-edit-password").dispatchEvent({ type: "keydown", key: "Enter", preventDefault() {}, target: h.byId("sheet-range-edit-password") });
  await flushAsyncTurns(20);

  const pwdDlg = h.byId("sheet-password-dialog");
  assert.equal(pwdDlg.open, true);
  const pwdFooter = [...pwdDlg.querySelectorAll(".dialog-footer .dialog-btn")];
  assert.deepEqual(pwdFooter.map((b) => b.textContent.trim()), ["취소", "확인"]);
  assert.deepEqual(pwdFooter.map((b) => b.id), ["btn-sheet-password-cancel", "btn-sheet-password-apply"]);
  assert.ok(pwdFooter.every((b) => !b.getAttribute("tabindex") || Number(b.getAttribute("tabindex")) === 0));
  assert.equal(pwdFooter[1].classList.contains("dialog-btn-primary"), true);

  // Enter in password confirmation completes step 2 and updates draft list.
  h.byId("sheet-password-input").value = "Pass!1000";
  h.byId("sheet-password-input").dispatchEvent({ type: "keydown", key: "Enter", preventDefault() {}, target: h.byId("sheet-password-input") });
  await flushAsyncTurns(20);
  assert.equal(pwdDlg.open, false);
  assert.equal(editDlg.open, false);
  assert.equal(h.byId("sheet-ranges-list").querySelectorAll("li").length, 1);
  assert.equal(h.byId("btn-sheet-ranges-apply").disabled, false);

  // Cancel rolls back draft and closes.
  await h.click("btn-sheet-ranges-cancel");
  assert.equal(rangesDlg.open, false);
  assert.equal(h.layout.protectOf("Sheet1"), null);
});
