import test from "node:test";
import assert from "node:assert/strict";
import { createWorkspaceHarness, flushAsyncTurns } from "./webui-dom-harness.mjs";
import { switchModule } from "./test-support/modules.mjs";
import { openDemoWorkbook } from "./test-support/demo-fixtures.mjs";

// 모달 전수 매칭 배치 30 참조 앱 기준 재작업(PD-996):
// 1. 새 범위 3필드(제목(T): / 참조 셀(R): / 범위 암호(P):) + 사용 권한(E)...(오프라인 비활성) + 별도 2단계 암호 확인
// 2. 셀 참조 선두 = 표시(=$A$1:$C$5) 및 입력 파싱(= 유무 수용, 악의 입력 거부)
// 3. 목록 창 시트 보호(P)...·적용(A)·취소 롤백·제목 중복 제거·라벨/입력 0px 정렬선
// 4. sheet-password-dialog 제목/라벨 중복 제거 및 암호 확인 라벨 복원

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
  assert.equal(h.byId("sheet-range-edit-dialog-title").textContent, "범위 수정");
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
