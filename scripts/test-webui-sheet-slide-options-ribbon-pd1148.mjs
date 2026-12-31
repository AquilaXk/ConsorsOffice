import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createWorkspaceHarness, flushAsyncTurns } from "./webui-dom-harness.mjs";
import { loadUiModule } from "./test-support/load-ui-module.mjs";
import { createMemoryStorage, switchModule } from "./test-support/modules.mjs";

// PD-1148: SHEET·SLIDE 옵션 ▸ 리본 사용자 지정 탭 한국어 실캡처 1:1 정렬,
// 2열 명령·트리 편집기(새 탭·새 그룹·이름 바꾸기+기호·추가/제거·순서 이동·원래대로 2종·
// 가져오기/내보내기 .exportedUI), 실시간 리본 반영, 우클릭 진입 및 fail-closed 영속화.

const REPO = fileURLToPath(new URL("../", import.meta.url));
const byId = (h, id) => h.document.getElementById(id);

async function openMod(mod, extra = {}) {
  const h = await createWorkspaceHarness(extra);
  switchModule(h.document, mod);
  await flushAsyncTurns(8);
  return h;
}

async function openOptions(h, mod, tab = "ribbon") {
  const item = h.document.querySelector(`#menu-bar .md-item[data-kinds~="${mod}"][data-studio-menu-cmd="doc-options"]`);
  assert.ok(item, `${mod} options menu item exists`);
  h.userClick(item);
  await flushAsyncTurns(5);
  const dialogId = mod === "SHEET" ? "sheet-options-dialog" : "slide-options-dialog";
  const attr = mod === "SHEET" ? "data-sheet-opt-tab" : "data-slide-opt-tab";
  const tabBtn = h.document.querySelector(`#${dialogId} [${attr}="${tab}"]`);
  assert.ok(tabBtn, `${dialogId} ${tab} tab exists`);
  h.userClick(tabBtn);
  await flushAsyncTurns(4);
}

test("PD-1148 SHEET and SLIDE ribbon customization tabs match Korean real captures 1:1 with icons, controls, and 취소->확인 footer", async () => {
  for (const [mod, dialogId, prefix, expectedTabs] of [
    ["SHEET", "sheet-options-dialog", "sheet-opt-ribbon", ["일반", "수식", "데이터", "언어 교정", "저장", "접근성", "고급", "리본 사용자 지정", "빠른 실행 도구 모음", "추가 기능"]],
    ["SLIDE", "slide-options-dialog", "slide-opt-ribbon", ["일반", "언어 교정", "저장", "접근성", "고급", "리본 사용자 지정", "빠른 실행 도구 모음", "추가 기능"]],
  ]) {
    const h = await openMod(mod);
    await openOptions(h, mod, "ribbon");
    const dlg = byId(h, dialogId);
    assert.equal(dlg.open, true);

    assert.deepEqual(
      [...dlg.querySelectorAll(".dialog-tab")].map((t) => t.textContent.trim()),
      expectedTabs,
      `${mod} left navigation order`,
    );
    assert.deepEqual(
      [...dlg.querySelectorAll(".dialog-footer button")].map((b) => b.textContent.trim()),
      ["취소", "확인"],
      `${mod} footer order`,
    );

    const panel = dlg.querySelector(`[data-${mod.toLowerCase()}-opt-panel="ribbon"]`);
    assert.ok(panel && !panel.hidden, `${mod} ribbon panel visible`);
    assert.equal(panel.querySelectorAll("p").length, 0, "no explanatory paragraphs");
    assert.doesNotMatch(panel.textContent, /(?:하세요|하십시오|해 주세요|합니다\.)/, "no banned instructional prose");

    // 1:1 header icon & tree disclosure icons rendered as SVG.
    assert.ok(panel.querySelector('[data-icon="opt-ribbon-custom"] svg'), `${mod} header icon SVG`);
    assert.ok(panel.querySelector('[data-icon="opt-tree-collapse"] svg'), `${mod} collapse [-] SVG`);
    assert.ok(panel.querySelector('[data-icon="opt-tree-expand"] svg'), `${mod} expand [+] SVG`);

    // Source dropdown options match Korean real captures.
    const srcOptions = [...byId(h, `${prefix}-source`).querySelectorAll("option")].map((o) => [o.value, o.textContent.trim()]);
    assert.deepEqual(srcOptions.slice(0, 3), [
      ["popular", "많이 사용하는 명령"],
      ["not-in-ribbon", "리본 메뉴에 없는 명령"],
      ["all", "모든 명령"],
    ]);
    assert.ok(srcOptions.some(([v, t]) => v === "tab:home" && t === "홈 탭"));

    const scopeOptions = [...byId(h, `${prefix}-scope`).querySelectorAll("option")].map((o) => [o.value, o.textContent.trim()]);
    assert.deepEqual(scopeOptions, [
      ["main", "기본 탭"],
      ["all", "모든 탭"],
    ]);

    // Middle & bottom action labels match Korean captures 1:1.
    assert.equal(byId(h, `${prefix}-add`).textContent.trim(), "추가 >>");
    assert.equal(byId(h, `${prefix}-remove`).textContent.trim(), "<< 제거");
    assert.equal(byId(h, `${prefix}-new-tab`).textContent.trim(), "새 탭");
    assert.equal(byId(h, `${prefix}-new-group`).textContent.trim(), "새 그룹");
    assert.equal(byId(h, `${prefix}-rename`).textContent.trim(), "이름 바꾸기…");
    assert.equal(byId(h, `${prefix}-reset`).textContent.trim(), "원래대로");
    assert.equal(byId(h, `${prefix}-io`).textContent.trim(), "가져오기/내보내기");
    assert.equal(byId(h, `${prefix}-reset-tab`).textContent.trim(), "선택한 리본 탭만 원래대로");
    assert.equal(byId(h, `${prefix}-reset-all`).textContent.trim(), "모든 사용자 지정 원래대로");
    assert.equal(byId(h, `${prefix}-import`).textContent.trim(), "사용자 지정 파일 가져오기");
    assert.equal(byId(h, `${prefix}-export`).textContent.trim(), "모든 사용자 지정 항목 내보내기");

    // On initial built-in tab selection, Add/Remove are disabled while New Tab/Group/Rename are enabled.
    assert.equal(byId(h, `${prefix}-add`).disabled, true);
    assert.equal(byId(h, `${prefix}-remove`).disabled, true);
    assert.equal(byId(h, `${prefix}-new-tab`).disabled, false);
    assert.equal(byId(h, `${prefix}-new-group`).disabled, false);
    assert.equal(byId(h, `${prefix}-rename`).disabled, false);
  }
});

test("PD-1148 SHEET end-to-end: custom tab/group/command creation, rename+symbol, reorder, hide tab, live execution, persistence, and Cancel discard", async () => {
  const storage = createMemoryStorage();
  const h = await openMod("SHEET", { localStorage: storage });
  await openOptions(h, "SHEET", "ribbon");

  // 1. Create a New Tab (automatically creates a custom group inside and selects it).
  h.userClick(byId(h, "sheet-opt-ribbon-new-tab"));
  await flushAsyncTurns(3);
  const customTabRow = h.document.querySelector('#sheet-opt-ribbon-tree [data-ribbon-node-kind="tab"][data-ribbon-tab-id^="custom-tab-"]');
  assert.ok(customTabRow, "custom tab created in tree");
  assert.match(customTabRow.textContent, /새 탭 \(사용자 지정\)/);
  const customTabId = customTabRow.dataset.ribbonTabId;

  // Rename the custom tab via #ribbon-rename-dialog.
  h.userClick(customTabRow);
  h.userClick(byId(h, "sheet-opt-ribbon-rename"));
  await flushAsyncTurns(3);
  assert.equal(byId(h, "ribbon-rename-dialog").open, true);
  assert.equal(byId(h, "ribbon-rename-symbol-group").hidden, true, "tab rename hides symbol picker");
  byId(h, "ribbon-rename-name").value = "내 업무";
  h.userClick(byId(h, "btn-ribbon-rename-ok"));
  await flushAsyncTurns(3);
  assert.equal(byId(h, "ribbon-rename-dialog").open, false);
  assert.match(
    h.document.querySelector(`#sheet-opt-ribbon-tree [data-ribbon-tab-id="${customTabId}"]`).textContent,
    /내 업무 \(사용자 지정\)/,
  );

  // Select the custom group, rename it + pick a symbol icon.
  const customGrpRow = h.document.querySelector(`#sheet-opt-ribbon-tree [data-ribbon-node-kind="group"][data-ribbon-tab-id="${customTabId}"]`);
  assert.ok(customGrpRow, "default custom group exists inside new tab");
  h.userClick(customGrpRow);
  h.userClick(byId(h, "sheet-opt-ribbon-rename"));
  await flushAsyncTurns(3);
  assert.equal(byId(h, "ribbon-rename-symbol-group").hidden, false, "custom group rename shows symbol picker");
  byId(h, "ribbon-rename-name").value = "빠른 분석";
  h.userClick(h.document.querySelector('#ribbon-rename-symbols [data-ribbon-symbol="filter"]'));
  h.userClick(byId(h, "btn-ribbon-rename-ok"));
  await flushAsyncTurns(3);
  assert.match(
    h.document.querySelector(`#sheet-opt-ribbon-tree [data-ribbon-node-kind="group"][data-ribbon-tab-id="${customTabId}"]`).textContent,
    /빠른 분석 \(사용자 지정\)/,
  );

  // 2. Switch left source filter to "리본 메뉴에 없는 명령" and add "목표값 찾기…" + "오름차순 정렬" from popular.
  const srcSel = byId(h, "sheet-opt-ribbon-source");
  srcSel.value = "not-in-ribbon";
  srcSel.dispatchEvent({ type: "change", bubbles: true });
  await flushAsyncTurns(2);
  const goalSeekBtn = h.document.querySelector('#sheet-opt-ribbon-commands [data-ribbon-cmd-id="sheet:goal-seek"]');
  assert.ok(goalSeekBtn, "goal-seek exists in not-in-ribbon commands");
  h.userClick(goalSeekBtn);
  assert.equal(byId(h, "sheet-opt-ribbon-add").disabled, false);
  h.userClick(byId(h, "sheet-opt-ribbon-add"));

  srcSel.value = "all";
  srcSel.dispatchEvent({ type: "change", bubbles: true });
  await flushAsyncTurns(2);
  const sortAscBtn = h.document.querySelector('#sheet-opt-ribbon-commands [data-ribbon-cmd-id="sheet:sort-asc"]');
  assert.ok(sortAscBtn, "sort-asc exists in all commands");
  h.userClick(sortAscBtn);
  h.userClick(byId(h, "sheet-opt-ribbon-add"));

  // Reorder the second command up to position 0.
  assert.equal(byId(h, "sheet-opt-ribbon-up").disabled, false);
  h.userClick(byId(h, "sheet-opt-ribbon-up"));
  const cmdNodes = [...h.document.querySelectorAll(`#sheet-opt-ribbon-tree [data-ribbon-node-kind="cmd"][data-ribbon-tab-id="${customTabId}"]`)];
  assert.deepEqual(cmdNodes.map((n) => n.dataset.ribbonCmdId), ["sheet:sort-asc", "sheet:goal-seek"]);

  // 3. Hide the built-in "AI 도구" tab via its checkbox.
  const aiCheck = h.document.querySelector('#sheet-opt-ribbon-tree [data-ribbon-tab-visible="ai"]');
  assert.ok(aiCheck);
  aiCheck.checked = false;
  aiCheck.dispatchEvent({ type: "change", bubbles: true });

  // 4. Confirm with OK -> verify live ribbon updates and persists to localStorage.
  h.userClick(byId(h, "btn-sheet-opt-ok"));
  await flushAsyncTurns(6);

  const liveTabs = [...h.document.querySelectorAll("#eo-ribbon-tabs .eo-ribbon-tab")].map((t) => [t.dataset.ribbonTab, t.textContent.trim()]);
  assert.ok(liveTabs.some(([k, l]) => k === customTabId && l === "내 업무"), "custom tab appears in live SHEET ribbon");
  assert.ok(!liveTabs.some(([k]) => k === "ai"), "hidden AI tab removed from live SHEET ribbon");

  // Click the custom tab and execute "목표값 찾기…" live!
  h.userClick(h.document.querySelector(`#eo-ribbon-tabs .eo-ribbon-tab[data-ribbon-tab="${customTabId}"]`));
  await flushAsyncTurns(4);
  const customGroupEl = h.document.querySelector('#eo-ribbon-tab-body [data-ribbon-custom-group]');
  assert.ok(customGroupEl, "custom group rendered in ribbon tab body");
  assert.equal(customGroupEl.getAttribute("aria-label"), "빠른 분석");
  const liveCmds = [...customGroupEl.querySelectorAll(".eo-ribbon-btn")].map((b) => b.dataset.eoCustomCommandId);
  assert.deepEqual(liveCmds, ["sheet:sort-asc", "sheet:goal-seek"]);

  const targetMenuItem = h.document.querySelector('.md-item[data-sheet-act="goal-seek"]');
  let invoked = 0;
  const origClick = targetMenuItem.click;
  targetMenuItem.click = () => { invoked += 1; };
  try {
    h.userClick(customGroupEl.querySelector('[data-eo-custom-command-id="sheet:goal-seek"]'));
    assert.equal(invoked, 1, "clicking custom ribbon command executes real target");
  } finally {
    targetMenuItem.click = origClick;
  }

  // Verify Cancel discards unsaved edits.
  await openOptions(h, "SHEET", "ribbon");
  h.userClick(byId(h, "sheet-opt-ribbon-reset"));
  h.userClick(byId(h, "sheet-opt-ribbon-reset-all"));
  // Click Cancel instead of OK.
  h.userClick(h.document.querySelector("#sheet-options-dialog .dialog-footer [data-dialog-close]"));
  await flushAsyncTurns(4);
  assert.ok(h.document.querySelector(`#eo-ribbon-tabs .eo-ribbon-tab[data-ribbon-tab="${customTabId}"]`), "Cancel preserves saved custom tab");

  // Verify persistence across fresh workspace reload using the same localStorage.
  const h2 = await openMod("SHEET", { localStorage: storage });
  const reloadedTabs = [...h2.document.querySelectorAll("#eo-ribbon-tabs .eo-ribbon-tab")].map((t) => [t.dataset.ribbonTab, t.textContent.trim()]);
  assert.ok(reloadedTabs.some(([k, l]) => k === customTabId && l === "내 업무"), "custom tab survives reload");
  assert.ok(!reloadedTabs.some(([k]) => k === "ai"), "hidden tab stays hidden after reload");
});

test("PD-1148 SLIDE end-to-end: context menu opens ribbon tab, custom group on Home, built-in group removal, Reset selected tab vs Reset all", async () => {
  const storage = createMemoryStorage();
  const h = await openMod("SLIDE", { localStorage: storage });

  // Right-click on #eo-ribbon-tabs opens "리본 메뉴 사용자 지정…" context menu.
  const tabsEl = byId(h, "eo-ribbon-tabs");
  tabsEl.dispatchEvent({ type: "contextmenu", clientX: 120, clientY: 50, preventDefault() {} });
  await flushAsyncTurns(2);
  const ctxMenu = byId(h, "eo-ribbon-context-menu");
  assert.ok(ctxMenu && !ctxMenu.hidden, "ribbon context menu opens on right-click");
  assert.equal(byId(h, "eo-ribbon-ctx-customize").textContent.trim(), "리본 메뉴 사용자 지정…");
  h.userClick(byId(h, "eo-ribbon-ctx-customize"));
  await flushAsyncTurns(5);

  const dlg = byId(h, "slide-options-dialog");
  assert.equal(dlg.open, true);
  assert.equal(dlg.querySelector('[data-slide-opt-panel="ribbon"]').hidden, false, "context menu opens directly on ribbon tab");

  // Add a custom group inside built-in "홈" tab and add "개체 서식…" command.
  h.userClick(h.document.querySelector('#slide-opt-ribbon-tree [data-ribbon-node-kind="tab"][data-ribbon-tab-id="home"]'));
  h.userClick(byId(h, "slide-opt-ribbon-new-group"));
  await flushAsyncTurns(2);
  const srcSel = byId(h, "slide-opt-ribbon-source");
  srcSel.value = "not-in-ribbon";
  srcSel.dispatchEvent({ type: "change", bubbles: true });
  h.userClick(h.document.querySelector('#slide-opt-ribbon-commands [data-ribbon-cmd-id="slide:format-shape"]'));
  h.userClick(byId(h, "slide-opt-ribbon-add"));

  // Also create a custom tab so we can test Reset selected tab vs Reset all.
  h.userClick(byId(h, "slide-opt-ribbon-new-tab"));
  h.userClick(byId(h, "btn-slide-opt-ok"));
  await flushAsyncTurns(6);

  // Live SLIDE Home ribbon renders our custom group with the command button.
  const homeCustomGroup = h.document.querySelector("#slide-toolbar .eo-ribbon-custom-home-group");
  assert.ok(homeCustomGroup, "custom group renders on live SLIDE Home toolbar");
  assert.ok(homeCustomGroup.querySelector('[data-eo-custom-command-id="slide:format-shape"]'));

  // Reopen and reset ONLY the built-in "홈" tab -> custom group on Home disappears, custom tab stays!
  await openOptions(h, "SLIDE", "ribbon");
  h.userClick(h.document.querySelector('#slide-opt-ribbon-tree [data-ribbon-node-kind="tab"][data-ribbon-tab-id="home"]'));
  h.userClick(byId(h, "slide-opt-ribbon-reset"));
  assert.equal(byId(h, "slide-opt-ribbon-reset-tab").disabled, false);
  h.userClick(byId(h, "slide-opt-ribbon-reset-tab"));
  h.userClick(byId(h, "btn-slide-opt-ok"));
  await flushAsyncTurns(6);

  assert.equal(h.document.querySelector("#slide-toolbar .eo-ribbon-custom-home-group"), null, "selected tab reset removed custom group on Home");
  assert.ok(h.document.querySelector('#eo-ribbon-tabs .eo-ribbon-tab[data-ribbon-custom-tab="true"]'), "selected tab reset kept custom tab");

  // Reopen and Reset all customizations -> custom tab also removed and storage returns to null.
  await openOptions(h, "SLIDE", "ribbon");
  h.userClick(byId(h, "slide-opt-ribbon-reset"));
  h.userClick(byId(h, "slide-opt-ribbon-reset-all"));
  h.userClick(byId(h, "btn-slide-opt-ok"));
  await flushAsyncTurns(6);

  assert.equal(h.document.querySelector('#eo-ribbon-tabs .eo-ribbon-tab[data-ribbon-custom-tab="true"]'), null);
  assert.equal(h.host.__CONSORSOFFICE_OFFICE_OPTIONS__.slideRibbonCustomization(), null);
});

test("PD-1148 export/import (.exportedUI JSON) round-trip and fail-closed malicious input guards", async () => {
  const h = await openMod("SHEET");
  await openOptions(h, "SHEET", "ribbon");

  const customizerApi = h.host.__CONSORSOFFICE_RIBBON_CUSTOMIZER__;
  const sheetUi = h.host.__CONSORSOFFICE_OFFICE_OPTIONS__.getSheetRibbonCustomizer();
  assert.ok(customizerApi && sheetUi);

  // Build customization and export JSON.
  h.userClick(byId(h, "sheet-opt-ribbon-new-tab"));
  h.userClick(h.document.querySelector('#sheet-opt-ribbon-commands [data-ribbon-cmd-id="sheet:paste"]'));
  h.userClick(byId(h, "sheet-opt-ribbon-add"));
  const exported = sheetUi.exportJson();
  assert.match(exported, /"format":\s*"consorsoffice-ribbon-ui"/);
  assert.match(exported, /"module":\s*"SHEET"/);
  assert.match(exported, /"sheet:paste"/);

  // Reset all, then import back -> full round-trip restored.
  h.userClick(byId(h, "sheet-opt-ribbon-reset"));
  h.userClick(byId(h, "sheet-opt-ribbon-reset-all"));
  assert.equal(sheetUi.getCustomization(), null);

  assert.equal(sheetUi.importJson(exported), true);
  const restored = sheetUi.getCustomization();
  assert.ok(restored && restored.tabs.some((t) => t.custom && t.groups.some((g) => g.commands.some((c) => c.id === "sheet:paste"))));

  // Malicious & corrupt import payloads fail closed without mutating the current draft.
  const before = JSON.stringify(sheetUi.getCustomization());
  const badInputs = [
    "",
    "{not json",
    "[]",
    "x".repeat(customizerApi.MAX_IMPORT_BYTES + 10),
    JSON.stringify({ format: "wrong", v: 1, module: "SHEET", tabs: [] }),
    JSON.stringify({ format: "consorsoffice-ribbon-ui", v: 99, module: "SHEET", tabs: [] }),
    JSON.stringify({ format: "consorsoffice-ribbon-ui", v: 1, module: "SLIDE", tabs: [] }),
    JSON.stringify({ format: "consorsoffice-ribbon-ui", v: 1, module: "SHEET", tabs: "bad" }),
  ];
  for (const bad of badInputs) {
    assert.equal(sheetUi.importJson(bad), false, `rejects invalid payload: ${bad.slice(0, 40)}`);
    assert.equal(JSON.stringify(sheetUi.getCustomization()), before, "failed import must not mutate draft");
  }

  // Prototype pollution, unknown commands, oversized arrays, control chars are stripped/capped fail-closed.
  const hostile = {
    format: "consorsoffice-ribbon-ui",
    v: 1,
    module: "SHEET",
    tabs: [
      { id: "__proto__", custom: true, label: "evil", groups: [] },
      ...Array.from({ length: 30 }, (_, i) => ({
        id: `custom-tab-${i}`,
        custom: true,
        label: `탭\u0000${"가".repeat(80)}`,
        hidden: false,
        groups: [
          {
            id: `custom-grp-${i}`,
            custom: true,
            label: "그룹\u0007이름",
            icon: "not-in-allowlist",
            commands: [
              { id: "sheet:nonexistent-evil", label: "x", icon: "x" },
              { id: "sheet:paste", label: "붙여\u0000넣기", icon: "save" },
            ],
          },
        ],
      })),
    ],
  };
  const parsedHostile = customizerApi.parseImportedRibbonCustomization("SHEET", JSON.stringify(hostile));
  assert.equal(parsedHostile.ok, true);
  const customTabs = parsedHostile.state.tabs.filter((t) => t.custom);
  assert.equal(customTabs.length, customizerApi.MAX_CUSTOM_TABS, "custom tabs capped to 16");
  assert.equal([...customTabs[0].label].length, 64, "label capped to 64 chars with control chars stripped");
  assert.equal(customTabs[0].groups[0].label, "그룹이름", "control chars stripped from group label");
  assert.equal(customTabs[0].groups[0].icon, "", "unlisted symbol icon rejected");
  assert.deepEqual(
    customTabs[0].groups[0].commands.map((cm) => cm.id),
    ["sheet:paste"],
    "unknown command IDs dropped fail-closed",
  );
  assert.equal(customTabs[0].groups[0].commands[0].label, "붙여넣기");
});

test("PD-1148 corrupt localStorage ribbonCustomization fails closed to defaults", () => {
  const storage = createMemoryStorage({
    "consorsoffice.sheet-options": JSON.stringify({
      ribbonCustomization: { v: 999, tabs: "corrupt" },
    }),
    "consorsoffice.slide-options": JSON.stringify({
      ribbonCustomization: [1, 2, 3],
    }),
  });
  const env = { localStorage: storage };
  loadUiModule(path.join(REPO, "crates/consorsoffice-app/ui/ribbon-customizer.js"), env);
  loadUiModule(path.join(REPO, "crates/consorsoffice-app/ui/office-options.js"), env);
  assert.equal(env.__CONSORSOFFICE_OFFICE_OPTIONS__.sheetRibbonCustomization(), null);
  assert.equal(env.__CONSORSOFFICE_OFFICE_OPTIONS__.slideRibbonCustomization(), null);
});
