import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { createWorkspaceHarness, flushAsyncTurns } from "./webui-dom-harness.mjs";
import { readText } from "./test-support/read-text.mjs";
import { switchModule, createMemoryStorage } from "./test-support/modules.mjs";
import { openDemoWorkbook } from "./test-support/demo-fixtures.mjs";

// 모달 전수 매칭 배치 30 완전 마감(PD-1068): SHEET 범위 편집 허용·새 범위·범위 변경·암호 확인 대화상자의
// 접근키 표시와 바인딩, 암호 저장·확인·잘못된 암호·잠금 해제·자동 저장 복원, 범위 편집·비밀번호 변경·삭제,
// 기본 제목 중복 회피, 목록 키보드 이동을 검증한다.

const UI = (name) => readText(fileURLToPath(new URL("../crates/consorsoffice-app/ui/" + name, import.meta.url)));
const INDEX_HTML = UI("index.html");
const PROTECT_UI = UI("sheet-protect-ui.js");
const PROTECT_RANGES = UI("sheet-protect-ranges.js");

const SECRET = "비밀-pw-1068";
const digest = (password) => "OFFLINE-" + [...password].length + "-" + [...password].reduce((sum, ch) => (sum * 31 + ch.codePointAt(0)) % 1000003, 7);
const isDigest = (pwd) => pwd?.kind === "both" && /^OFFLINE-\d+-\d+$/.test(pwd.hash) && !JSON.stringify(pwd).includes(SECRET);

async function open({ localStorage } = {}) {
  const h = await createWorkspaceHarness({ ...(localStorage ? { localStorage } : {}) });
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
  const fillRange = async (title, cells, password = "") => {
    await click("btn-sheet-ranges-new");
    byId("sheet-range-edit-title").value = title;
    byId("sheet-range-edit-cells").value = cells;
    byId("sheet-range-edit-password").value = password;
    await click("btn-sheet-range-edit-apply");
  };
  const confirmRangePassword = async (password) => {
    assert.equal(byId("sheet-password-dialog").open, true);
    byId("sheet-password-input").value = password;
    await click("btn-sheet-password-apply");
  };
  const unlockCell = async (ref) => {
    const td = cell(ref);
    td.focus();
    key(td, "F2");
    await flushAsyncTurns(20);
  };
  return { ...h, byId, act, click, key, layout, guard, cell, protectSheet, fillRange, confirmRangePassword, unlockCell };
}

test("PD-1068 three sheet range dialogs underline every access key and bind each letter once", async () => {
  const expected = {
    "sheet-ranges-dialog": { r: "sheet-ranges-list", n: "btn-sheet-ranges-new", m: "btn-sheet-ranges-edit", d: "btn-sheet-ranges-delete", o: "btn-sheet-ranges-protect", a: "btn-sheet-ranges-apply" },
    "sheet-range-edit-dialog": { t: "sheet-range-edit-title", r: "sheet-range-edit-cells", p: "sheet-range-edit-password" },
    "sheet-password-dialog": { p: "sheet-password-input" },
  };
  const blocks = {};
  for (const id of Object.keys(expected)) {
    const block = new RegExp(`<dialog id="${id}"[\\s\\S]*?</dialog>`).exec(INDEX_HTML)?.[0];
    assert.ok(block, id);
    blocks[id] = block;
    for (const letter of Object.keys(expected[id])) {
      assert.equal((block.match(new RegExp(`data-accesskey="${letter}"`, "g")) ?? []).length, 1, `${id}: data-accesskey=${letter}`);
    }
    for (const match of block.matchAll(/\(([A-Za-z])\)/g)) {
      assert.fail(`${id}: plain access key (${match[1]}) is not underlined with .dialog-key`);
    }
  }
  assert.ok(blocks["sheet-ranges-dialog"].includes('<span class="dialog-key">R</span>'));
  assert.deepEqual([...blocks["sheet-ranges-dialog"].matchAll(/<span class="dialog-key">([A-Z])<\/span>/g)].map((m) => m[1]), ["R", "N", "M", "D", "O", "A"]);
  assert.deepEqual([...blocks["sheet-range-edit-dialog"].matchAll(/<span class="dialog-key">([A-Z])<\/span>/g)].map((m) => m[1]), ["T", "R", "P"]);
  assert.deepEqual([...blocks["sheet-password-dialog"].matchAll(/<span class="dialog-key">([A-Z])<\/span>/g)].map((m) => m[1]), ["P"]);
  assert.doesNotMatch(PROTECT_UI, /labelEl\.textContent = label/);
  assert.ok(PROTECT_UI.includes('key.className = "dialog-key"'));

  const h = await open();
  const lazy = h.host.__CONSORSOFFICE_DIALOG_LAZY__;
  lazy.hydrateAll(h.document);
  for (const [id, keys] of Object.entries(expected)) {
    const dlg = h.byId(id);
    for (const [letter, targetId] of Object.entries(keys)) {
      const hit = lazy.resolveAccessKey(dlg, letter);
      assert.equal(hit?.target?.id, targetId, `${id} Alt+${letter.toUpperCase()}`);
    }
  }
  // The dynamic second-step label keeps its underlined access key.
  await h.act("range-allow");
  await h.fillRange("암호범위", "=$B$2:$C$3", SECRET);
  const label = h.byId("sheet-password-label");
  assert.equal(label.textContent, "암호 다시 입력(P):");
  assert.deepEqual([...label.querySelectorAll(".dialog-key")].map((el) => el.textContent), ["P"]);
});

test("PD-1068 range password saves as a digest, rejects a wrong retype, rejects a wrong unlock and unlocks on the right one", async () => {
  const h = await open();
  await h.act("range-allow");
  await h.fillRange("범위A", "=$B$2:$C$3", SECRET);
  await h.confirmRangePassword(SECRET + "x");
  assert.equal(h.byId("sheet-password-status").textContent, "새 암호와 암호 확인이 일치하지 않습니다.");
  assert.equal(h.byId("sheet-password-dialog").open, true, "mismatch keeps the confirmation dialog open");
  await h.confirmRangePassword(SECRET);
  assert.equal(h.byId("sheet-password-dialog").open, false);
  assert.equal(h.byId("sheet-range-edit-dialog").open, false);
  await h.click("btn-sheet-ranges-ok");
  const saved = h.layout.protectOf("Sheet1").ranges;
  assert.equal(isDigest(saved[0].pwd), true);
  assert.equal(JSON.stringify(h.layout.getAll()).includes(SECRET), false, "plaintext is never stored");

  await h.protectSheet();
  assert.equal(h.guard.cellEditable("Sheet1", 2, 2), false);
  await h.unlockCell("B2");
  assert.equal(h.byId("sheet-password-dialog").open, true);
  assert.equal(h.byId("sheet-password-dialog-title").textContent, "범위 잠금 해제");
  assert.equal(h.byId("sheet-password-label").textContent, "암호(P):");
  assert.deepEqual([...h.byId("sheet-password-label").querySelectorAll(".dialog-key")].map((el) => el.textContent), ["P"]);
  h.byId("sheet-password-input").value = "틀린 암호";
  await h.click("btn-sheet-password-apply");
  assert.equal(h.byId("sheet-password-status").textContent, "암호가 일치하지 않습니다. 다시 입력하세요.");
  assert.equal(h.byId("sheet-password-dialog").open, true, "wrong password keeps the dialog open for a retry");
  assert.equal(h.guard.cellEditable("Sheet1", 2, 2), false);
  h.byId("sheet-password-input").value = SECRET;
  await h.click("btn-sheet-password-apply");
  assert.equal(h.byId("sheet-password-dialog").open, false);
  assert.equal(h.guard.cellEditable("Sheet1", 2, 2), true, "the unlocked range opens for this window");
  assert.equal(JSON.stringify(h.layout.getAll()).includes(SECRET), false);
  h.guard.forgetUnlocked();
  assert.equal(h.guard.cellEditable("Sheet1", 2, 2), false, "unlocking is session state only");
  // Cancel at the unlock dialog changes nothing.
  await h.unlockCell("B2");
  await h.click("btn-sheet-password-cancel");
  assert.equal(h.byId("sheet-password-dialog").open, false);
  assert.equal(h.guard.cellEditable("Sheet1", 2, 2), false);
});

test("PD-1068 range password and descriptor survive an autosave restore and still verify", async () => {
  const storage = createMemoryStorage();
  const first = await open({ localStorage: storage });
  first.layout.setProtect("Sheet1", {
    on: false,
    deny: [],
    ranges: [{ name: "복원범위", sqref: ["B2:C3"], pwd: { kind: "both", alg: "SHA-512", hash: digest(SECRET), salt: "S", spin: 1, key: "K" }, descriptor: "O:BAG:DUD:(A;;CC;;;WD)" }],
  });
  await first.protectSheet();
  first.advanceTimers(5000);
  await flushAsyncTurns(10);
  const record = storage.getItem("consorsoffice.workspace.autosave.v1");
  assert.ok(record);
  assert.equal(record.includes(SECRET), false);
  assert.equal(record.includes("복원범위"), true);
  assert.equal(record.includes("O:BAG:DUD:(A;;CC;;;WD)"), true, "the descriptor is kept");

  const restoredHarness = await createWorkspaceHarness({ localStorage: storage });
  await flushAsyncTurns(15);
  const nextLayout = restoredHarness.host.__CONSORSOFFICE_SHEET_LAYOUT__;
  const nextGuard = restoredHarness.host.__CONSORSOFFICE_SHEET_PROTECT__;
  const restored = nextLayout.protectOf("Sheet1");
  assert.equal(restored.on, true);
  assert.equal(restored.ranges.length, 1);
  assert.equal(restored.ranges[0].name, "복원범위");
  assert.equal(restored.ranges[0].descriptor, "O:BAG:DUD:(A;;CC;;;WD)");
  assert.equal(nextGuard.cellEditable("Sheet1", 2, 2), false, "the restored range with a password stays locked");
  switchModule(restoredHarness.document, "SHEET");
  await flushAsyncTurns(20);
  const nextById = (id) => restoredHarness.document.getElementById(id);
  const nextClick = async (id) => {
    nextById(id).click();
    await flushAsyncTurns(20);
  };
  const b2 = restoredHarness.document.querySelector('#pane-sheet td[data-cell="B2"]');
  b2.focus();
  b2.dispatchEvent({ type: "keydown", key: "F2", target: b2, bubbles: true });
  await flushAsyncTurns(20);
  assert.equal(nextById("sheet-password-dialog").open, true);
  nextById("sheet-password-input").value = "틀린 암호";
  await nextClick("btn-sheet-password-apply");
  assert.equal(nextById("sheet-password-status").textContent, "암호가 일치하지 않습니다. 다시 입력하세요.");
  nextById("sheet-password-input").value = SECRET;
  await nextClick("btn-sheet-password-apply");
  assert.equal(nextGuard.cellEditable("Sheet1", 2, 2), true);
});

test("PD-1068 editing a range replaces its password only after confirmation, and deleting it clears the range", async () => {
  const h = await open();
  const oldPwd = { kind: "both", alg: "SHA-512", hash: digest("old-range-password"), salt: "S", spin: 1, key: "K" };
  h.layout.setProtect("Sheet1", {
    on: false,
    deny: [],
    ranges: [
      { name: "범위1", sqref: ["B2:C3"], pwd: oldPwd, descriptor: "O:BAG:DUD:(A;;CC;;;WD)" },
      { name: "범위2", sqref: ["E5"] },
    ],
  });
  await h.act("range-allow");
  const list = h.byId("sheet-ranges-list");
  h.userClick(list.querySelector("li"));
  await flushAsyncTurns(4);
  await h.click("btn-sheet-ranges-edit");
  assert.equal(h.byId("sheet-range-edit-dialog-title").textContent, "범위 변경");
  assert.equal(h.byId("sheet-range-edit-password").value, "", "an existing password is never shown");
  // Leaving the password blank keeps the old digest and descriptor.
  h.byId("sheet-range-edit-cells").value = "=$B$2:$D$4";
  await h.click("btn-sheet-range-edit-apply");
  assert.equal(h.byId("sheet-password-dialog").open, false);
  // Editing again with a new password asks for the retype and replaces the digest.
  await h.click("btn-sheet-ranges-edit");
  h.byId("sheet-range-edit-password").value = SECRET;
  await h.click("btn-sheet-range-edit-apply");
  await h.confirmRangePassword(SECRET + "!");
  assert.equal(h.byId("sheet-password-dialog").open, true);
  await h.confirmRangePassword(SECRET);
  assert.equal(h.byId("btn-sheet-ranges-apply").disabled, false);
  // 적용(A) commits, then deleting 범위2 and applying leaves only the edited 범위1.
  await h.click("btn-sheet-ranges-apply");
  h.userClick(list.querySelectorAll("li")[1]);
  await flushAsyncTurns(4);
  await h.click("btn-sheet-ranges-delete");
  await h.click("btn-sheet-ranges-apply");
  assert.deepEqual(h.layout.protectOf("Sheet1").ranges.map((r) => r.name), ["범위1"]);
  const saved = h.layout.protectOf("Sheet1").ranges[0];
  assert.deepEqual(saved.sqref, ["B2:D4"]);
  assert.equal(saved.descriptor, "O:BAG:DUD:(A;;CC;;;WD)");
  assert.equal(isDigest(saved.pwd), true);
  assert.notEqual(saved.pwd.hash, oldPwd.hash);
  await h.click("btn-sheet-ranges-ok");

  await h.protectSheet();
  await h.unlockCell("B2");
  h.byId("sheet-password-input").value = SECRET;
  await h.click("btn-sheet-password-apply");
  assert.equal(h.guard.cellEditable("Sheet1", 2, 2), true, "the new password unlocks the range");
});

test("PD-1068 default titles skip names in use and the list supports keyboard selection, edit, delete and typing", async () => {
  const h = await open();
  h.layout.setProtect("Sheet1", {
    on: false,
    deny: [],
    ranges: [{ name: "범위1", sqref: ["B2"] }, { name: "범위2", sqref: ["C3"] }],
  });
  await h.act("range-allow");
  const list = h.byId("sheet-ranges-list");
  list.focus();
  h.key(list, "ArrowDown");
  assert.equal(list.querySelector("li[aria-selected='true']")?.dataset.index, "0");
  assert.equal(h.byId("btn-sheet-ranges-edit").disabled, false);
  h.key(list, "ArrowDown");
  assert.equal(list.querySelector("li[aria-selected='true']")?.dataset.index, "1");
  h.key(list, "ArrowUp");
  assert.equal(list.querySelector("li[aria-selected='true']")?.dataset.index, "0");
  h.key(list, "End");
  assert.equal(list.querySelector("li[aria-selected='true']")?.dataset.index, "1");
  h.key(list, "Home");
  assert.equal(list.querySelector("li[aria-selected='true']")?.dataset.index, "0");
  h.key(list, "Enter");
  await flushAsyncTurns(10);
  assert.equal(h.byId("sheet-range-edit-dialog").open, true);
  assert.equal(h.byId("sheet-range-edit-dialog-title").textContent, "범위 변경");
  assert.equal(h.byId("sheet-range-edit-title").value, "범위1");
  await h.click("btn-sheet-range-edit-cancel");
  // Delete removes the selected range from the draft and 적용(A) commits it.
  list.focus();
  h.key(list, "ArrowDown");
  h.key(list, "Delete");
  await flushAsyncTurns(10);
  assert.deepEqual([...list.querySelectorAll("li")].map((li) => li.querySelector("span").textContent), ["범위1"]);
  await h.click("btn-sheet-ranges-apply");
  assert.deepEqual(h.layout.protectOf("Sheet1").ranges.map((r) => r.name), ["범위1"]);
  // A new range takes the first free default title instead of repeating 범위2.
  await h.click("btn-sheet-ranges-new");
  assert.equal(h.byId("sheet-range-edit-title").value, "범위2");
  await h.click("btn-sheet-range-edit-cancel");
  await h.click("btn-sheet-ranges-cancel");
  assert.ok(PROTECT_RANGES.includes("nextDefaultTitle"));
});
