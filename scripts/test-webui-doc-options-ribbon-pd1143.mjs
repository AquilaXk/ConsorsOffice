import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { flushAsyncTurns } from "./webui-dom-harness.mjs";
import { loadUiModule } from "./test-support/load-ui-module.mjs";
import { createMemoryStorage, studioItem } from "./test-support/modules.mjs";
import { createRunHarness, p } from "./test-support/doc-run-harness.mjs";

// PD-1143: DOC 옵션 ▸ 리본 사용자 지정 탭 한국어 실캡처 1:1 정렬 및 전 기능 실배선
// (명령 선택 8범주 콤보·명령 목록·추가/제거·리본 3단 트리·새 탭/새 그룹/이름 바꾸기+기호·
// 순서 이동·선택한 탭/모든 사용자 지정 다시 설정·가져오기/내보내기·키보드 사용자 지정·실제 리본 반영).

const REPO = fileURLToPath(new URL("../", import.meta.url));
const byId = (h, id) => h.document.getElementById(id);
const run = async (h, cmd) => {
  h.userClick(studioItem(h.document, cmd));
  await flushAsyncTurns(8);
};
const tab = async (h, name) => {
  h.userClick(h.document.querySelector(`#doc-options-dialog [data-opt-tab="${name}"]`));
  await flushAsyncTurns(3);
};
const confirm = async (h) => {
  h.userClick(byId(h, "btn-doc-opt-ok"));
  await flushAsyncTurns(6);
};

test("PD-1143 customize ribbon tab matches Korean real captures 1:1 with command filter, tree, rename, reset, import/export, and shortcuts", async () => {
  const h = await createRunHarness([p("리본 테스트 본문")]);
  await run(h, "doc-options");
  await tab(h, "ribbon");

  const panel = h.document.querySelector('#doc-options-dialog [data-opt-panel="ribbon"]');
  assert.ok(panel && !panel.hidden, "ribbon panel is active");

  const legend = panel.querySelector("legend")?.textContent?.trim();
  assert.equal(legend, "리본 메뉴 사용자 지정");

  const cmdFilters = [...byId(h, "doc-opt-ribbon-cmd-filter").querySelectorAll("option")].map((o) => [o.value, o.textContent.trim()]);
  assert.deepEqual(cmdFilters, [
    ["popular", "많이 사용하는 명령"],
    ["notInRibbon", "리본 메뉴에 없는 명령"],
    ["all", "모든 명령"],
    ["fileTab", "파일 탭"],
    ["allTabs", "모든 탭"],
    ["mainTabs", "기본 탭"],
    ["toolTabs", "도구 탭"],
    ["custom", "사용자 지정 탭 및 그룹"],
  ]);

  const tabFilters = [...byId(h, "doc-opt-ribbon-tab-filter").querySelectorAll("option")].map((o) => [o.value, o.textContent.trim()]);
  assert.deepEqual(tabFilters, [
    ["main", "기본 탭"],
    ["all", "모든 탭"],
    ["tool", "도구 탭"],
  ]);

  // Verify exact Korean button labels from real captures.
  assert.equal(byId(h, "btn-doc-opt-ribbon-add").textContent.trim(), "추가");
  assert.equal(byId(h, "btn-doc-opt-ribbon-remove").textContent.trim(), "제거");
  assert.equal(byId(h, "btn-doc-opt-ribbon-new-tab").textContent.trim(), "새 탭");
  assert.equal(byId(h, "btn-doc-opt-ribbon-new-group").textContent.trim(), "새 그룹");
  assert.equal(byId(h, "btn-doc-opt-ribbon-rename").textContent.trim(), "이름 바꾸기…");
  assert.equal(byId(h, "btn-doc-opt-ribbon-shortcuts").textContent.trim(), "사용자 지정…");
  assert.equal(byId(h, "btn-doc-opt-ribbon-reset").textContent.trim(), "원래대로");
  assert.equal(byId(h, "btn-doc-opt-ribbon-reset-tab").textContent.trim(), "선택한 리본 탭만 다시 설정");
  assert.equal(byId(h, "btn-doc-opt-ribbon-reset-all").textContent.trim(), "모든 사용자 지정 다시 설정");
  assert.equal(byId(h, "btn-doc-opt-ribbon-io").textContent.trim(), "가져오기/내보내기");
  assert.equal(byId(h, "btn-doc-opt-ribbon-import").textContent.trim(), "사용자 지정 파일 가져오기");
  assert.equal(byId(h, "btn-doc-opt-ribbon-export").textContent.trim(), "모든 사용자 지정 항목 내보내기");

  // Default home tab is expanded showing its built-in groups.
  const homeGroups = [...h.document.querySelectorAll('#doc-opt-ribbon-tabs [data-ribbon-node-type="group"][data-ribbon-tab-id="home"]')];
  assert.deepEqual(homeGroups.map((n) => n.textContent.trim()), ["클립보드", "글꼴", "단락", "스타일", "편집"]);

  // Switching command filter updates the left command list.
  const popularCount = h.document.querySelectorAll("#doc-opt-ribbon-cmd-list [data-ribbon-cmd-id]").length;
  assert.ok(popularCount >= 20, "popular commands populate left listbox");
  const filterSel = byId(h, "doc-opt-ribbon-cmd-filter");
  filterSel.value = "all";
  filterSel.dispatchEvent({ type: "change", bubbles: true });
  await flushAsyncTurns(3);
  const allCount = h.document.querySelectorAll("#doc-opt-ribbon-cmd-list [data-ribbon-cmd-id]").length;
  assert.ok(allCount > popularCount, "all commands filter expands command list");

  // Switching right filter to 도구 탭 displays contextual tool tabs.
  const tabFilterSel = byId(h, "doc-opt-ribbon-tab-filter");
  tabFilterSel.value = "tool";
  tabFilterSel.dispatchEvent({ type: "change", bubbles: true });
  await flushAsyncTurns(3);
  const toolTabs = [...h.document.querySelectorAll('#doc-opt-ribbon-tabs [data-ribbon-node-type="tab"]')].map((n) => n.textContent.trim());
  assert.deepEqual(toolTabs, ["표 도구", "그림 도구", "머리글 및 바닥글 도구"]);
});

test("PD-1143 creating custom tab, custom group, renaming with symbol, adding/reordering commands reflects live on DOC ribbon and executes command", async () => {
  const h = await createRunHarness([p("편집할 문단")]);
  const opts = h.host.__CONSORSOFFICE_DOC_OPTIONS__;

  await run(h, "doc-options");
  await tab(h, "ribbon");

  // Create new custom tab (creates 새 탭 (사용자 지정) + 새 그룹 (사용자 지정)).
  h.userClick(byId(h, "btn-doc-opt-ribbon-new-tab"));
  await flushAsyncTurns(4);
  const customTabRow = h.document.querySelector('#doc-opt-ribbon-tabs [data-ribbon-node-type="tab"].active');
  assert.ok(customTabRow, "newly created custom tab is selected");
  assert.equal(customTabRow.textContent.trim(), "새 탭 (사용자 지정)");
  const customTabId = customTabRow.dataset.ribbonOrderKey;

  // Rename custom tab -> 업무 도구 (tabs hide the symbol grid).
  h.userClick(byId(h, "btn-doc-opt-ribbon-rename"));
  await flushAsyncTurns(3);
  assert.equal(byId(h, "doc-opt-ribbon-rename-dialog").open, true);
  assert.equal(byId(h, "doc-opt-ribbon-rename-sym-wrap").hidden, true, "tab rename hides symbol grid");
  byId(h, "doc-opt-ribbon-rename-input").value = "업무 도구";
  h.userClick(byId(h, "btn-doc-opt-ribbon-rename-ok"));
  await flushAsyncTurns(3);
  assert.equal(byId(h, "doc-opt-ribbon-rename-dialog").open, false);
  assert.equal(
    h.document.querySelector(`#doc-opt-ribbon-tabs [data-ribbon-order-key="${customTabId}"]`).textContent.trim(),
    "업무 도구 (사용자 지정)",
  );

  // Select the custom group inside the custom tab and rename with a chosen symbol.
  const customGroupRow = h.document.querySelector(`#doc-opt-ribbon-tabs [data-ribbon-node-type="group"][data-ribbon-tab-id="${customTabId}"]`);
  assert.ok(customGroupRow, "default custom group exists inside new tab");
  assert.equal(customGroupRow.textContent.trim(), "새 그룹 (사용자 지정)");
  h.userClick(customGroupRow);
  await flushAsyncTurns(3);
  h.userClick(byId(h, "btn-doc-opt-ribbon-rename"));
  await flushAsyncTurns(3);
  assert.equal(byId(h, "doc-opt-ribbon-rename-sym-wrap").hidden, false, "custom group rename shows symbol grid");
  const starSym = h.document.querySelector('#doc-opt-ribbon-rename-syms [data-icon="star"]');
  assert.ok(starSym, "star symbol exists in rename picker");
  h.userClick(starSym);
  byId(h, "doc-opt-ribbon-rename-input").value = "자주 쓰는 도구";
  h.userClick(byId(h, "btn-doc-opt-ribbon-rename-ok"));
  await flushAsyncTurns(3);

  // Add two real commands (`review.wordCount`, `insert.bookmark`) to the custom group and reorder them.
  const wordCountItem = h.document.querySelector('#doc-opt-ribbon-cmd-list [data-ribbon-cmd-id="review.wordCount"]');
  const bookmarkItem = h.document.querySelector('#doc-opt-ribbon-cmd-list [data-ribbon-cmd-id="insert.bookmark"]');
  assert.ok(wordCountItem && bookmarkItem);
  h.userClick(wordCountItem);
  h.userClick(byId(h, "btn-doc-opt-ribbon-add"));
  await flushAsyncTurns(3);
  h.userClick(bookmarkItem);
  h.userClick(byId(h, "btn-doc-opt-ribbon-add"));
  await flushAsyncTurns(3);
  // Move second command (`책갈피`) up above `단어 수`.
  h.userClick(byId(h, "btn-doc-opt-ribbon-up"));
  await flushAsyncTurns(3);

  await confirm(h);

  // Live DOC ribbon now shows the custom tab without `(사용자 지정)` suffix!
  const liveCustomTab = h.document.querySelector(`.eo-ribbon-tab[data-ribbon-tab="${customTabId}"]`);
  assert.ok(liveCustomTab, "custom tab is rendered on the live DOC ribbon");
  assert.equal(liveCustomTab.textContent.trim(), "업무 도구");

  // Clicking the custom tab renders its custom group and ordered command buttons!
  h.userClick(liveCustomTab);
  await flushAsyncTurns(6);
  const liveGroup = h.document.querySelector('#eo-ribbon-tab-body .eo-ribbon-custom-group[aria-label="자주 쓰는 도구"]');
  assert.ok(liveGroup, "custom group renders on live DOC ribbon tab body");
  const liveCmds = [...liveGroup.querySelectorAll(".eo-ribbon-btn")].map((b) => b.getAttribute("aria-label"));
  assert.deepEqual(liveCmds, ["책갈피", "단어 수"]);

  // Clicking the custom command button actually invokes the live DOC command (opens bookmark dialog)!
  h.userClick(liveGroup.querySelector('.eo-ribbon-btn[aria-label="책갈피"]'));
  await flushAsyncTurns(6);
  assert.equal(byId(h, "doc-bookmark-dialog").open, true, "custom ribbon command executes live DOC dialog");
  byId(h, "doc-bookmark-dialog").close?.();

  // Verify persistence in ribbonConfig().
  const savedTab = opts.ribbonConfig().tabs.find((t) => t.id === customTabId);
  assert.ok(savedTab);
  assert.equal(savedTab.label, "업무 도구");
  assert.equal(savedTab.groups[0].label, "자주 쓰는 도구");
  assert.equal(savedTab.groups[0].icon, "star");
  assert.deepEqual(savedTab.groups[0].commands.map((c) => c.cmdId), ["insert.bookmark", "review.wordCount"]);
});

test("PD-1143 adding custom group to built-in tab, removing built-in group, and resetting selected tab vs all customizations", async () => {
  const h = await createRunHarness([p("본문")]);
  await run(h, "doc-options");
  await tab(h, "ribbon");

  // Expand 삽입 tab, remove built-in 배경 group, and add a custom group with 단어 수.
  const insertRow = h.document.querySelector('#doc-opt-ribbon-tabs [data-ribbon-order-key="insert"]');
  h.userClick(insertRow.querySelector(".doc-opt-ribbon-exp"));
  await flushAsyncTurns(3);
  const bgGroup = [...h.document.querySelectorAll('#doc-opt-ribbon-tabs [data-ribbon-node-type="group"][data-ribbon-tab-id="insert"]')]
    .find((n) => n.textContent.trim() === "배경");
  assert.ok(bgGroup, "built-in 배경 group exists under 삽입");
  h.userClick(bgGroup);
  h.userClick(byId(h, "btn-doc-opt-ribbon-remove"));
  await flushAsyncTurns(3);

  h.userClick(byId(h, "btn-doc-opt-ribbon-new-group"));
  await flushAsyncTurns(3);
  h.userClick(h.document.querySelector('#doc-opt-ribbon-cmd-list [data-ribbon-cmd-id="review.wordCount"]'));
  h.userClick(byId(h, "btn-doc-opt-ribbon-add"));
  await flushAsyncTurns(3);
  await confirm(h);

  // Switch live ribbon to 삽입 -> 배경 group is gone, 새 그룹 with 단어 수 is live!
  h.userClick(h.document.querySelector('.eo-ribbon-tab[data-ribbon-tab="insert"]'));
  await flushAsyncTurns(6);
  const groupLabels = [...h.document.querySelectorAll("#eo-ribbon-tab-body .eo-ribbon-tab-group")].map((g) => g.getAttribute("aria-label"));
  assert.equal(groupLabels.includes("배경"), false, "removed built-in group is absent from live ribbon");
  assert.equal(groupLabels.includes("새 그룹"), true, "custom group added to built-in tab renders live");

  // Reset only selected built-in tab (삽입) -> restores 배경 and removes 새 그룹 on 삽입.
  await run(h, "doc-options");
  await tab(h, "ribbon");
  h.userClick(h.document.querySelector('#doc-opt-ribbon-tabs [data-ribbon-order-key="insert"]'));
  h.userClick(byId(h, "btn-doc-opt-ribbon-reset"));
  await flushAsyncTurns(2);
  assert.equal(byId(h, "doc-opt-ribbon-reset-menu").hidden, false);
  h.userClick(byId(h, "btn-doc-opt-ribbon-reset-tab"));
  await flushAsyncTurns(3);
  await confirm(h);

  h.userClick(h.document.querySelector('.eo-ribbon-tab[data-ribbon-tab="insert"]'));
  await flushAsyncTurns(6);
  const restoredLabels = [...h.document.querySelectorAll("#eo-ribbon-tab-body .eo-ribbon-tab-group")].map((g) => g.getAttribute("aria-label"));
  assert.equal(restoredLabels.includes("배경"), true, "selected-tab reset restores removed built-in group");
  assert.equal(restoredLabels.includes("새 그룹"), false, "selected-tab reset drops custom group on that tab");
});

test("PD-1143 export/import round-trip preserves ribbon, QAT, and custom shortcuts; malicious or oversized import fails closed", async () => {
  const h = await createRunHarness([p("본문")]);
  const opts = h.host.__CONSORSOFFICE_DOC_OPTIONS__;

  // Customize ribbon + assign keyboard shortcut (`Ctrl+Alt+B` -> `insert.bookmark`).
  await run(h, "doc-options");
  await tab(h, "ribbon");
  h.userClick(byId(h, "btn-doc-opt-ribbon-new-tab"));
  await flushAsyncTurns(3);
  h.userClick(byId(h, "btn-doc-opt-ribbon-shortcuts"));
  await flushAsyncTurns(3);
  assert.equal(byId(h, "doc-opt-kbd-dialog").open, true);
  h.userClick(h.document.querySelector('#doc-opt-kbd-cats [data-kbd-cat="all"]'));
  await flushAsyncTurns(3);
  h.userClick(h.document.querySelector('#doc-opt-kbd-cmds [data-kbd-cmd="insert.bookmark"]'));
  await flushAsyncTurns(3);
  const kbdInput = byId(h, "doc-opt-kbd-new");
  kbdInput.value = "Ctrl+Alt+B";
  kbdInput.dispatchEvent({ type: "input", bubbles: true });
  h.userClick(byId(h, "btn-doc-opt-kbd-assign"));
  await flushAsyncTurns(3);
  h.userClick(byId(h, "btn-doc-opt-kbd-ok"));
  await flushAsyncTurns(3);
  await confirm(h);

  assert.equal(opts.customShortcuts()["insert.bookmark"], "Ctrl+Alt+B");
  const exported = opts.exportCustomizationJson();
  assert.ok(exported.includes("consorsoffice.ribbon-customization.v1"));
  assert.ok(exported.includes("Ctrl+Alt+B"));

  // Pressing the assigned keyboard shortcut in DOC dispatches the live command!
  h.document.dispatchEvent({ type: "keydown", key: "b", ctrlKey: true, altKey: true, shiftKey: false, metaKey: false, preventDefault() {} });
  await flushAsyncTurns(6);
  assert.equal(byId(h, "doc-bookmark-dialog").open, true, "custom keyboard shortcut triggers live DOC command");
  byId(h, "doc-bookmark-dialog").close?.();

  // Reset all customizations clears custom tabs and shortcuts.
  await run(h, "doc-options");
  await tab(h, "ribbon");
  h.userClick(byId(h, "btn-doc-opt-ribbon-reset"));
  h.userClick(byId(h, "btn-doc-opt-ribbon-reset-all"));
  await flushAsyncTurns(3);
  await confirm(h);
  assert.equal(opts.ribbonConfig().tabs.some((t) => !t.builtin), false);
  assert.deepEqual(opts.customShortcuts(), {});

  // Malicious / corrupt / oversized imports fail closed without mutating state.
  assert.equal(opts.importCustomizationJson("{bad json").ok, false);
  assert.equal(opts.importCustomizationJson(JSON.stringify({ schema: "wrong.v1", version: 1, ribbon: { tabs: [] } })).ok, false);
  assert.equal(opts.importCustomizationJson('{"__proto__":{"polluted":true},"schema":"consorsoffice.ribbon-customization.v1","version":1,"ribbon":{"tabs":[]}}').ok, false);
  assert.equal(opts.importCustomizationJson("x".repeat(300000)).ok, false);
  assert.equal(opts.ribbonConfig().tabs.some((t) => !t.builtin), false, "failed imports leave state unchanged");

  // Re-importing the valid exported file restores custom tab and shortcut!
  const okRes = opts.importCustomizationJson(exported);
  assert.equal(okRes.ok, true);
  assert.equal(opts.ribbonConfig().tabs.some((t) => !t.builtin), true);
  assert.equal(opts.customShortcuts()["insert.bookmark"], "Ctrl+Alt+B");
});

test("PD-1143 corrupt ribbon storage fails closed to defaults", () => {
  const storage = createMemoryStorage({
    "consorsoffice.doc-options": JSON.stringify({
      ribbonConfig: {
        tabs: [
          { id: "__proto__", builtin: false, label: "evil", groups: [] },
          { id: "ctab-ok", builtin: false, label: "정상\x00탭", groups: [{ id: "cg1", builtin: false, label: "그룹", icon: "../bad", commands: [{ id: "c1", cmdId: "nonexistent.cmd" }] }] },
        ],
      },
      customShortcuts: {
        "insert.bookmark": "A", // bare letter refused
        "review.wordCount": "Ctrl+Alt+W",
        "bad.cmd": "Ctrl+Alt+X",
      },
    }),
  });
  const env = {
    localStorage: storage,
    document: { documentElement: { dataset: {} }, getElementById: () => null, querySelectorAll: () => [], addEventListener() {}, dispatchEvent() {} },
  };
  loadUiModule(path.join(REPO, "crates/consorsoffice-app/ui/doc-ribbon-custom.js"), env);
  loadUiModule(path.join(REPO, "crates/consorsoffice-app/ui/doc-options.js"), env);
  const cfg = env.__CONSORSOFFICE_DOC_OPTIONS__.ribbonConfig();
  assert.equal(cfg.tabs.some((t) => t.id === "__proto__"), false);
  const okTab = cfg.tabs.find((t) => t.id === "ctab-ok");
  assert.ok(okTab);
  assert.equal(okTab.label, "정상탭", "control characters stripped");
  assert.equal(okTab.groups[0].icon, "", "invalid icon name rejected");
  assert.equal(okTab.groups[0].commands.length, 0, "unknown command ID rejected");
  assert.deepEqual(env.__CONSORSOFFICE_DOC_OPTIONS__.customShortcuts(), { "review.wordCount": "Ctrl+Alt+W" });
});
