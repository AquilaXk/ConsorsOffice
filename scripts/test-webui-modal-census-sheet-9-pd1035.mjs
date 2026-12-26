import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { createWorkspaceHarness, flushAsyncTurns } from "./webui-dom-harness.mjs";
import { readText } from "./test-support/read-text.mjs";
import { switchModule } from "./test-support/modules.mjs";
import { openDemoWorkbook } from "./test-support/demo-fixtures.mjs";

// 모달 전수 매칭 배치 30 재작업(PD-1035): MS Office 365 한국어 실캡처 문구에 맞춘 SHEET 범위 편집 허용·새 범위·범위 변경 대화상자.
// 목록 창 라벨 `시트가 보호되어 있을 때 암호로 잠금을 해제한 범위(R):`, 열 머리글 `제목`·`셀 참조`,
// `시트 보호(O)...`, 새 범위·범위 변경 3필드 `제목(T):`·`셀 참조(R):`·`범위 암호(P):` 및 제목 `새 범위`/`범위 변경`.

const UI = (name) => readText(fileURLToPath(new URL("../crates/consorsoffice-app/ui/" + name, import.meta.url)));
const INDEX_HTML = UI("index.html");
const PROTECT_RANGES = UI("sheet-protect-ranges.js");

const byId = (h, id) => h.document.getElementById(id);

async function openHarness() {
  const h = await createWorkspaceHarness();
  await openDemoWorkbook(h.document);
  switchModule(h.document, "SHEET");
  await flushAsyncTurns();
  const act = async (name) => {
    h.userClick(h.document.querySelector(`.md-item[data-sheet-act="${name}"]`));
    await flushAsyncTurns(20);
  };
  const click = async (id) => {
    byId(h, id).click();
    await flushAsyncTurns(20);
  };
  return { ...h, act, click };
}

test("PD-1035 list dialog uses the MS Korean capture label, 셀 참조 column and 시트 보호(O)...", () => {
  const block = /<dialog id="sheet-ranges-dialog"[\s\S]*?<\/dialog>/.exec(INDEX_HTML)[0];
  assert.ok(block.includes("시트가 보호되어 있을 때 암호로 잠금을 해제한 범위(<span class=\"dialog-key\">R</span>):"));
  assert.ok(block.includes("<span>제목</span><span>셀 참조</span>"));
  assert.ok(block.includes(">시트 보호(<span class=\"dialog-key\">O</span>)&#46;&#46;&#46;</button>"));
  assert.doesNotMatch(block, /참조 셀|암호를 사용하여|시트 보호\(P\)/);
});

test("PD-1035 new range and range change dialogs use 셀 참조(R): and the 범위 변경 heading", () => {
  const block = /<dialog id="sheet-range-edit-dialog"[\s\S]*?<\/dialog>/.exec(INDEX_HTML)[0];
  assert.ok(block.includes('for="sheet-range-edit-cells">셀 참조(<span class="dialog-key">R</span>):</label>'));
  assert.doesNotMatch(block, /참조 셀/);
  assert.ok(PROTECT_RANGES.includes('index >= 0 ? "범위 변경" : "새 범위"'));
  assert.doesNotMatch(PROTECT_RANGES, /범위 수정/);
});

test("PD-1035 dialogs expose the captured wording at runtime through new and edit flows", async () => {
  const h = await openHarness();
  await h.act("range-allow");
  const ranges = byId(h, "sheet-ranges-dialog");
  assert.equal(ranges.querySelector(".sheet-ranges-label").textContent, "시트가 보호되어 있을 때 암호로 잠금을 해제한 범위(R):");
  assert.deepEqual([...ranges.querySelectorAll(".sheet-names-head span")].map((el) => el.textContent), ["제목", "셀 참조"]);
  assert.equal(byId(h, "btn-sheet-ranges-protect").textContent.trim(), "시트 보호(O)...");

  await h.click("btn-sheet-ranges-new");
  const edit = byId(h, "sheet-range-edit-dialog");
  assert.equal(byId(h, "sheet-range-edit-dialog-title").textContent, "새 범위");
  assert.deepEqual([...edit.querySelectorAll(".dialog-label")].map((el) => el.textContent.trim()), ["제목(T):", "셀 참조(R):", "범위 암호(P):"]);
  byId(h, "sheet-range-edit-cells").value = "=$B$2:$C$3";
  await h.click("btn-sheet-range-edit-apply");
  const item = byId(h, "sheet-ranges-list").querySelector("li");
  assert.equal(item.querySelectorAll("span")[1].textContent, "=$B$2:$C$3");
  h.userClick(item);
  await flushAsyncTurns(4);
  await h.click("btn-sheet-ranges-edit");
  assert.equal(byId(h, "sheet-range-edit-dialog-title").textContent, "범위 변경");
  assert.equal(byId(h, "sheet-range-edit-cells").value, "=$B$2:$C$3");
});
