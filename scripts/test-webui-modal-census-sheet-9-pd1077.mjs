import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { createWorkspaceHarness, flushAsyncTurns } from "./webui-dom-harness.mjs";
import { readText } from "./test-support/read-text.mjs";
import { switchModule } from "./test-support/modules.mjs";
import { openDemoWorkbook } from "./test-support/demo-fixtures.mjs";

// 모달 전수 매칭 배치 30 잔여 마감(PD-1077): 범위 암호의 지원하지 않는 다이제스트 오류, 2단계 확인 취소,
// 보호된 범위와 이름 관리자(정의된 이름)의 분리 유지, 범위 편집 취소·복원을 검증한다.

const SECRET = "비밀-pw-1077";
const digest = (password) => "OFFLINE-" + [...password].length + "-" + [...password].reduce((sum, ch) => (sum * 31 + ch.codePointAt(0)) % 1000003, 7);
const isDigest = (pwd) => pwd?.kind === "both" && /^OFFLINE-\d+-\d+$/.test(pwd.hash) && !JSON.stringify(pwd).includes(SECRET);

async function open() {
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
  const key = (el, k) => el.dispatchEvent({ type: "keydown", key: k, target: el, bubbles: true });
  const layout = h.host.__CONSORSOFFICE_SHEET_LAYOUT__;
  const guard = h.host.__CONSORSOFFICE_SHEET_PROTECT__;
  const cell = (ref) => h.document.querySelector(`#pane-sheet td[data-cell="${ref}"]`);
  const protectSheet = async () => {
    await act("sheet-protect");
    for (const flag of guard.FLAG_NAMES) {
      const el = byId("sheet-protect-allow-" + flag);
      el.checked = guard.DEFAULT_ALLOWED.includes(flag);
      el.dispatchEvent({ type: "change", target: el, bubbles: true });
    }
    await click("btn-sheet-protect-apply");
  };
  const unlockCell = async (ref) => {
    const td = cell(ref);
    td.focus();
    key(td, "F2");
    await flushAsyncTurns(20);
  };
  return { ...h, byId, act, click, key, layout, guard, cell, protectSheet, unlockCell };
}

test("PD-1077 a range or sheet digest the engine does not run says so and never unlocks", async () => {
  const h = await open();
  const original = h.host.__CONSORSOFFICE_TEST_IPC__;
  h.host.__CONSORSOFFICE_TEST_IPC__ = async (command, payload, options) => {
    const body = typeof payload === "string" ? JSON.parse(payload) : payload;
    if (body?.sessionAction === "protectVerify") return { unsupported: "algorithm" };
    return original(command, payload, options);
  };
  h.layout.setProtect("Sheet1", {
    on: true,
    deny: [],
    pwd: { kind: "agile", alg: "WHIRLPOOL", hash: "AAAA", salt: "AAAA", spin: 4294967295 },
    ranges: [{ name: "기밀", sqref: ["B2:C3"], pwd: { kind: "agile", alg: "WHIRLPOOL", hash: "AAAA", salt: "AAAA", spin: 4294967295 } }],
  });
  await h.unlockCell("B2");
  assert.equal(h.byId("sheet-password-dialog").open, true);
  assert.equal(h.byId("sheet-password-dialog-title").textContent, "범위 잠금 해제");
  h.byId("sheet-password-input").value = SECRET;
  await h.click("btn-sheet-password-apply");
  assert.equal(h.byId("sheet-password-status").textContent, "지원하지 않는 암호 방식");
  assert.equal(h.byId("sheet-password-dialog").open, true, "an unsupported digest keeps the dialog open");
  assert.equal(h.guard.cellEditable("Sheet1", 2, 2), false, "and never unlocks the range");
  await h.click("btn-sheet-password-cancel");
  assert.equal(h.byId("sheet-password-dialog").open, false);

  // The same digest on the sheet itself answers the same way.
  await h.act("sheet-protect");
  assert.equal(h.byId("sheet-password-dialog").open, true);
  assert.equal(h.byId("sheet-password-dialog-title").textContent, "시트 보호 해제");
  h.byId("sheet-password-input").value = SECRET;
  await h.click("btn-sheet-password-apply");
  assert.equal(h.byId("sheet-password-status").textContent, "지원하지 않는 암호 방식");
  assert.equal(h.layout.protectOf("Sheet1").on, true, "the sheet stays protected");
  await h.click("btn-sheet-password-cancel");
});

test("PD-1077 cancelling the second password step leaves the range as it was and returns to the edit dialog", async () => {
  const h = await open();
  const oldPwd = { kind: "both", alg: "SHA-512", hash: digest("old-range-password"), salt: "S", spin: 1, key: "K" };
  h.layout.setProtect("Sheet1", {
    on: false,
    deny: [],
    ranges: [{ name: "범위1", sqref: ["B2:C3"], pwd: oldPwd, descriptor: "O:BAG:DUD:(A;;CC;;;WD)" }],
  });
  await h.act("range-allow");
  h.userClick(h.byId("sheet-ranges-list").querySelector("li"));
  await flushAsyncTurns(4);
  await h.click("btn-sheet-ranges-edit");
  h.byId("sheet-range-edit-title").value = "바꾼제목";
  h.byId("sheet-range-edit-cells").value = "=$D$4:$E$5";
  h.byId("sheet-range-edit-password").value = SECRET;
  await h.click("btn-sheet-range-edit-apply");
  assert.equal(h.byId("sheet-password-dialog").open, true);
  h.byId("sheet-password-input").value = SECRET;
  await h.click("btn-sheet-password-cancel");
  assert.equal(h.byId("sheet-password-dialog").open, false);
  assert.equal(h.byId("sheet-range-edit-dialog").open, true, "the edit dialog is still open");
  assert.equal(h.byId("sheet-range-edit-title").value, "바꾼제목");
  assert.equal(h.byId("sheet-range-edit-password").value, SECRET, "the typed password is kept for another try");
  assert.equal(h.byId("btn-sheet-ranges-apply").disabled, true, "nothing is committed");
  assert.deepEqual(h.layout.protectOf("Sheet1").ranges, [
    { name: "범위1", sqref: ["B2:C3"], pwd: oldPwd, descriptor: "O:BAG:DUD:(A;;CC;;;WD)" },
  ]);
  await h.click("btn-sheet-range-edit-cancel");
  assert.equal(h.byId("sheet-range-edit-dialog").open, false);
  assert.equal(h.byId("sheet-range-edit-password").value, "", "the password field is cleared on close");
  await h.click("btn-sheet-ranges-cancel");
});

test("PD-1077 a protected range title stays out of the 이름 관리자 and both survive side by side", async () => {
  const h = await open();
  const names = h.host.__CONSORSOFFICE_SHEET_NAMES__;
  names.replaceAll([{ name: "매출", refersTo: "Sheet1!$A$1" }], true);
  await h.act("range-allow");
  await h.click("btn-sheet-ranges-new");
  h.byId("sheet-range-edit-title").value = "물무게 및 약속";
  h.byId("sheet-range-edit-cells").value = "=$C$9:$C$11,$E$9:$E$11";
  h.byId("sheet-range-edit-password").value = SECRET;
  await h.click("btn-sheet-range-edit-apply");
  h.byId("sheet-password-input").value = SECRET;
  await h.click("btn-sheet-password-apply");
  await h.click("btn-sheet-ranges-ok");
  const ranges = h.layout.protectOf("Sheet1").ranges;
  assert.equal(ranges.length, 1);
  assert.equal(ranges[0].name, "물무게 및 약속", "a range title may contain spaces like the reference capture");
  assert.equal(isDigest(ranges[0].pwd), true);
  assert.deepEqual(ranges[0].sqref, ["C9:C11", "E9:E11"]);
  // The 이름 관리자 lists only the defined name, never the allowed range.
  await h.act("name-manage");
  assert.equal(h.byId("sheet-names-dialog").open, true);
  const rows = [...h.byId("sheet-names-list").querySelectorAll("li")].map((li) => [...li.querySelectorAll("span")].map((s) => s.textContent));
  assert.deepEqual(rows.map((row) => row[0]), ["매출"]);
  assert.equal(rows.some((row) => row.join(" ").includes("물무게 및 약속")), false);
  assert.equal(h.byId("sheet-names-dialog-title").textContent, "이름 관리자");
  h.byId("sheet-names-dialog").close();
  // The range list still shows the range with its formula.
  await h.act("range-allow");
  const items = [...h.byId("sheet-ranges-list").querySelectorAll("li")].map((li) => [...li.querySelectorAll("span")].map((s) => s.textContent));
  assert.deepEqual(items, [["물무게 및 약속", "=$C$9:$C$11,$E$9:$E$11"]]);
  await h.click("btn-sheet-ranges-cancel");
  // Adding a defined name leaves the protected range alone and the other way round.
  names.replaceAll([{ name: "매출", refersTo: "Sheet1!$A$1" }, { name: "총액", refersTo: "Sheet1!$B$1" }], true);
  assert.equal(h.layout.protectOf("Sheet1").ranges.length, 1);
  assert.deepEqual(h.layout.protectOf("Sheet1").ranges.map((r) => r.name), ["물무게 및 약속"]);
  await h.act("name-manage");
  const after = [...h.byId("sheet-names-list").querySelectorAll("li")].map((li) => li.querySelector("span")?.textContent);
  assert.deepEqual(after, ["매출", "총액"]);
  h.byId("sheet-names-dialog").close();
});
