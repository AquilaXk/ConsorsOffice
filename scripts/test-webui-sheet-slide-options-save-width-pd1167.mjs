import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createWorkspaceHarness, flushAsyncTurns } from "./webui-dom-harness.mjs";
import { createMemoryStorage } from "./test-support/modules.mjs";

// PD-1167: SHEET·SLIDE 옵션 저장 탭 형식 콤보를 공유 lg(200px) 토큰으로 고정하고,
// ODS/ODP 선택지 라벨을 말줄임 없이 넣으며, 언어 교정·저장 탭 단추를 버튼 너비 토큰으로 규격화한다.
// 버튼 너비 토큰과 [data-button-width] 규칙은 PD-1161 공통 규칙을 재사용한다.

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => fs.readFileSync(path.join(REPO, rel), "utf8");
const byId = (h, id) => h.document.getElementById(id);
const TOKENS = read("crates/consorsoffice-app/ui/tokens.css");
const HOME = read("crates/consorsoffice-app/ui/home.css");
const SHELL = read("crates/consorsoffice-app/ui/shell.css");
const INDEX = read("crates/consorsoffice-app/ui/index.html");

async function openMod(mod, extra = {}) {
  const localStorage = extra.localStorage || createMemoryStorage();
  const h = await createWorkspaceHarness({ ...extra, localStorage, search: `?module=${mod}&win=test-${mod.toLowerCase()}-save-width` });
  h.localStorage = localStorage;
  await flushAsyncTurns(10);
  return h;
}

async function openOptions(h, mod, tab) {
  const item = h.document.querySelector(`#menu-bar .md-item[data-kinds~="${mod}"][data-studio-menu-cmd="doc-options"]`);
  assert.ok(item, `${mod} options menu item exists`);
  h.userClick(item);
  await flushAsyncTurns(6);
  const dialogId = mod === "SHEET" ? "sheet-options-dialog" : "slide-options-dialog";
  const attr = mod === "SHEET" ? "data-sheet-opt-tab" : "data-slide-opt-tab";
  const tabBtn = h.document.querySelector(`#${dialogId} [${attr}="${tab}"]`);
  assert.ok(tabBtn, `${mod} ${tab} tab exists`);
  h.userClick(tabBtn);
  await flushAsyncTurns(4);
}

const optionPairs = (select) => [...select.querySelectorAll("option")].map((o) => [o.value, o.textContent.trim()]);

test("PD-1167 shared button width tokens and data-button-width rules are registered", () => {
  assert.match(TOKENS, /--button-width-sm:\s*64px;/);
  assert.match(TOKENS, /--button-width-md:\s*88px;/);
  assert.match(TOKENS, /--button-width-lg:\s*120px;/);
  assert.match(TOKENS, /--button-width-xl:\s*152px;/);
  assert.match(TOKENS, /--button-width-full:\s*100%;/);
  assert.match(HOME, /\.dialog-btn \{[^}]*min-width: var\(--button-width-sm\);/);
  for (const [name, token] of [["sm", "sm"], ["md", "md"], ["lg", "lg"], ["xl", "xl"]]) {
    assert.match(
      HOME,
      new RegExp(`\\.dialog-btn\\[data-button-width="${name}"\\] \{[^}]*width: var\\(--button-width-${token}\\) !important;`),
      `data-button-width=${name} uses --button-width-${token}`,
    );
  }
});

test("PD-1167 save-format combos use the shared lg width token instead of full-width stretching", () => {
  for (const [dialogId, id] of [["sheet-options-dialog", "sheet-opt-save-fmt"], ["slide-options-dialog", "slide-opt-save-fmt"]]) {
    assert.match(
      SHELL,
      new RegExp(`#${dialogId} \\.custom-select\\[data-select-id="${id}"\\][^{]*\\{[^}]*flex: 0 0 var\\(--control-width-lg\\);[^}]*width: var\\(--control-width-lg\\);`),
    );
    assert.doesNotMatch(SHELL, new RegExp(`data-select-id="${id}"[^{]*\\{[^}]*width: var\\(--control-width-full\\)`));
  }
  assert.match(SHELL, /#sheet-options-dialog \.custom-select\[data-select-id="sheet-opt-save-fmt"\],\n#slide-options-dialog \.custom-select\[data-select-id="slide-opt-save-fmt"\] \{ flex: 0 0 var\(--control-width-lg\); width: var\(--control-width-lg\); min-width: 0; \}/);
});

test("PD-1167 SHEET and SLIDE save-format option labels fit the lg token with their stored values unchanged", async () => {
  for (const [mod, selectId, expected] of [
    ["SHEET", "sheet-opt-save-fmt", [["xlsx", "통합 문서 (*.xlsx)"], ["ods", "ODS 스프레드시트 (*.ods)"], ["csv", "CSV (쉼표로 구분) (*.csv)"]]],
    ["SLIDE", "slide-opt-save-fmt", [["pptx", "프레젠테이션 (*.pptx)"], ["odp", "ODP 프레젠테이션 (*.odp)"]]],
  ]) {
    const h = await openMod(mod);
    await openOptions(h, mod, "save");
    assert.deepEqual(optionPairs(byId(h, selectId)), expected);
    const combo = h.document.querySelector(`.custom-select[data-select-id="${selectId}"]`);
    assert.ok(combo, `${selectId} uses the shared custom select`);
    assert.equal(combo.querySelectorAll(".custom-select-arrow").length, 1, `${selectId} has one arrow`);
  }
  assert.doesNotMatch(INDEX, /<option value="ods">OpenDocument/);
  assert.doesNotMatch(INDEX, /<option value="odp">OpenDocument/);
});

test("PD-1167 proofing action buttons share lg(120px) and option footers keep sm(64px) tokens", async () => {
  for (const [mod, prefix, buttonIds] of [
    ["SHEET", "sheet", ["btn-sheet-opt-ac-open", "btn-sheet-opt-custom-dictionary"]],
    ["SLIDE", "slide", ["btn-slide-opt-ac-open", "btn-slide-opt-custom-dictionary", "btn-slide-opt-proof-check"]],
  ]) {
    const h = await openMod(mod);
    await openOptions(h, mod, "proofing");
    for (const id of buttonIds) {
      const btn = byId(h, id);
      assert.ok(btn, `${id} exists`);
      assert.equal(btn.dataset.buttonWidth, "lg", `${id} uses the lg button token`);
      assert.match(INDEX, new RegExp(`id="${id}"[^>]*data-button-width="lg"`));
    }
    assert.equal(byId(h, buttonIds[1]).disabled, true, "disjoint dictionary action keeps its disabled state");
    const dlg = byId(h, `${prefix}-options-dialog`);
    const footer = [...dlg.querySelectorAll(".dialog-footer .dialog-btn")];
    assert.deepEqual(footer.map((b) => b.textContent.trim()), ["취소", "확인"]);
    assert.deepEqual(footer.map((b) => b.dataset.buttonWidth), ["sm", "sm"]);
    assert.match(INDEX, new RegExp(`id="btn-${prefix}-opt-ok"[^>]*data-button-width="sm"`));
  }
});
