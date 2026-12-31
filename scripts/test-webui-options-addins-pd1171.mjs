import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createWorkspaceHarness, flushAsyncTurns } from "./webui-dom-harness.mjs";
import { createMemoryStorage, studioItem, switchModule } from "./test-support/modules.mjs";
import { createRunHarness, p } from "./test-support/doc-run-harness.mjs";

// PD-1171: DOC·SHEET·SLIDE 옵션 ▸ 추가 기능 탭을 한 번들로 추가한다.
// 세 포맷 모두 빈 상태만 표시하고, 관리 콤보는 기본값으로 열 때마다 되돌리며 선택값은 영속화하지 않는다.

const STORE_TEXT = "ConsorsOffice 추가 기능을 보고 관리합니다.";
const EMPTY_GROUPS = ["활성 응용 프로그램 추가 기능", "비활성 응용 프로그램 추가 기능", "문서 관련 추가 기능", "사용하지 않는 응용 프로그램 추가 기능"];
const EMPTY_ROWS = ["활성 응용 프로그램 추가 기능 없음", "비활성 응용 프로그램 추가 기능 없음", "문서 관련 추가 기능 없음", "사용하지 않는 응용 프로그램 추가 기능 없음"];

const FORMATS = {
  DOC: {
    dialogId: "doc-options-dialog",
    tabAttr: "data-opt-tab",
    panelAttr: "data-opt-panel",
    prefix: "doc-opt",
    okId: "btn-doc-opt-ok",
    storageKey: "consorsoffice.doc-options",
    userNameId: "doc-opt-user-name",
    defaultManage: "com",
    manageOptions: [
      ["com", "COM 추가 기능"],
      ["actions", "동작"],
      ["word-native", "DOC 추가 기능"],
      ["templates", "서식 파일"],
      ["xml-schema", "XML 스키마"],
      ["xml", "XML 확장 팩"],
      ["disabled", "사용할 수 없는 항목"],
    ],
    storeKind: "intro",
  },
  SHEET: {
    dialogId: "sheet-options-dialog",
    tabAttr: "data-sheet-opt-tab",
    panelAttr: "data-sheet-opt-panel",
    prefix: "sheet-opt",
    okId: "btn-sheet-opt-ok",
    storageKey: "consorsoffice.sheet-options",
    userNameId: "sheet-opt-user-name",
    defaultManage: "sheet-native",
    manageOptions: [
      ["sheet-native", "SHEET 추가 기능"],
      ["com", "COM 추가 기능"],
      ["actions", "동작(A)"],
      ["xml", "XML 확장 팩"],
      ["disabled", "사용할 수 없는 항목"],
    ],
    storeKind: "store",
  },
  SLIDE: {
    dialogId: "slide-options-dialog",
    tabAttr: "data-slide-opt-tab",
    panelAttr: "data-slide-opt-panel",
    prefix: "slide-opt",
    okId: "btn-slide-opt-ok",
    storageKey: "consorsoffice.slide-options",
    userNameId: "slide-opt-user-name",
    defaultManage: "com",
    manageOptions: [
      ["com", "COM 추가 기능"],
      ["slide-native", "SLIDE 추가 기능"],
      ["actions", "동작(A)"],
      ["disabled", "사용할 수 없는 항목"],
    ],
    storeKind: "store",
  },
};

async function openFormat(mod, extra = {}) {
  if (mod === "DOC") {
    const h = await createRunHarness([p("추가 기능 탭 본문")], extra);
    await h.userClick(studioItem(h.document, "doc-options"));
    await flushAsyncTurns(8);
    return h;
  }
  const localStorage = extra.localStorage || createMemoryStorage();
  const h = await createWorkspaceHarness({ ...extra, localStorage, search: `?module=${mod}` });
  h.localStorage = localStorage;
  switchModule(h.document, mod);
  await flushAsyncTurns(10);
  const item = h.document.querySelector(`#menu-bar .md-item[data-kinds~="${mod}"][data-studio-menu-cmd="doc-options"]`);
  assert.ok(item, `${mod} options menu item exists`);
  h.userClick(item);
  await flushAsyncTurns(6);
  return h;
}

async function selectAddinsTab(h, spec) {
  const tab = h.document.querySelector(`#${spec.dialogId} [${spec.tabAttr}="addins"]`);
  assert.ok(tab, `${spec.dialogId} add-ins tab exists`);
  h.userClick(tab);
  await flushAsyncTurns(4);
}

async function reopenAddins(h, mod) {
  await h.userClick(studioItem(h.document, "doc-options"));
  await flushAsyncTurns(8);
  await selectAddinsTab(h, FORMATS[mod]);
}

test("PD-1171 add-ins tab exists after the quick access toolbar without touching removed option tabs", async () => {
  for (const [mod, spec] of Object.entries(FORMATS)) {
    const h = await openFormat(mod);
    await selectAddinsTab(h, spec);
    const dlg = h.document.getElementById(spec.dialogId);
    const labels = [...dlg.querySelectorAll(".dialog-tab")].map((t) => t.textContent.trim());
    const quickIndex = labels.indexOf("빠른 실행 도구 모음");
    const addinsIndex = labels.indexOf("추가 기능");
    assert.ok(quickIndex >= 0, `${mod} keeps the quick access toolbar tab`);
    assert.ok(addinsIndex > quickIndex, `${mod} add-ins tab follows 빠른 실행 도구 모음`);
    assert.equal(labels.filter((label) => label === "추가 기능").length, 1, `${mod} has one add-ins tab`);
  }
});

test("PD-1171 DOC, SHEET and SLIDE add-ins panels carry captured copy, empty groups, detail rows and manage options", async () => {
  for (const [mod, spec] of Object.entries(FORMATS)) {
    const { dialogId, tabAttr, panelAttr, prefix } = spec;
    const h = await openFormat(mod);
    await selectAddinsTab(h, spec);
    const dlg = h.document.getElementById(dialogId);
    assert.equal(dlg.open, true, `${mod} options dialog opens`);
    const tab = dlg.querySelector(`[${tabAttr}="addins"]`);
    assert.equal(tab.getAttribute("aria-selected"), "true", `${mod} add-ins tab is selected`);
    const panel = dlg.querySelector(`[${panelAttr}="addins"]`);
    assert.ok(panel && !panel.hidden, `${mod} add-ins panel is visible`);
    assert.equal(panel.classList.contains("office-opt-addins"), true);
    assert.equal(dlg.querySelectorAll(".dialog-body:not([hidden])").length, 1, `${mod} only the add-ins panel is visible`);

    if (spec.storeKind === "intro") {
      const intro = panel.querySelector(".office-opt-addins-intro");
      assert.ok(intro, "DOC shows a plain intro row");
      assert.equal(intro.querySelector(".office-opt-addins-intro-text").textContent.trim(), STORE_TEXT);
      assert.ok(intro.querySelector('[data-icon="opt-addins"]'), "DOC intro uses the opt-addins icon");
      assert.equal(panel.querySelector("button.office-opt-addins-store"), null, "DOC has no store button");
      assert.equal(intro.querySelector("button"), null, "DOC intro is not a button");
    } else {
      const store = h.document.getElementById(`btn-${prefix}-addins-store`);
      assert.equal(store.textContent.trim(), STORE_TEXT, `${mod} store row copy`);
      assert.equal(store.disabled, true, `${mod} store row stays disabled offline`);
      assert.equal(store.getAttribute("title"), "오프라인 환경에서는 추가 기능 스토어를 지원하지 않습니다");
      assert.ok(store.querySelector('[data-icon="office-addins"]'), `${mod} store row uses the office-addins icon`);
    }

    assert.equal(h.document.getElementById(`${prefix}-addins-title`).textContent.trim(), "추가 기능");
    const list = h.document.getElementById(`${prefix}-addins-list`);
    assert.deepEqual([...list.querySelectorAll("thead th")].map((th) => th.textContent.trim()), ["이름", "위치", "형식"]);
    assert.ok(list.querySelector('thead th [data-icon="chevron-up"]'), `${mod} name column shows the sort glyph`);
    assert.deepEqual([...list.querySelectorAll("tr.office-opt-addins-group")].map((tr) => tr.textContent.trim()), EMPTY_GROUPS);
    assert.deepEqual([...list.querySelectorAll("tr.office-opt-addins-empty")].map((tr) => tr.textContent.trim()), EMPTY_ROWS);
    assert.equal(list.querySelectorAll("tbody tr:not(.office-opt-addins-group):not(.office-opt-addins-empty)").length, 0, `${mod} shows no fake add-in rows`);

    const detail = panel.querySelector(".office-opt-addins-detail");
    assert.deepEqual([...detail.querySelectorAll("dt")].map((dt) => dt.textContent.trim()), ["추가 기능:", "게시자:", "호환성:", "위치:", "설명:"]);
    assert.deepEqual([...detail.querySelectorAll("dd")].map((dd) => dd.id), [
      `${prefix}-addins-detail-name`,
      `${prefix}-addins-detail-publisher`,
      `${prefix}-addins-detail-compat`,
      `${prefix}-addins-detail-location`,
      `${prefix}-addins-detail-description`,
    ]);
    assert.deepEqual([...detail.querySelectorAll("dd")].map((dd) => dd.textContent.trim()), ["", "", "", "", ""]);

    const manage = h.document.getElementById(`${prefix}-addins-manage`);
    assert.deepEqual([...manage.querySelectorAll("option")].map((o) => [o.value, o.textContent.trim()]), spec.manageOptions);
    assert.equal(manage.value, spec.defaultManage);
    assert.equal(manage.getAttribute("data-accesskey"), "a");
    assert.equal(panel.querySelector(".office-opt-addins-manage-label").textContent.trim(), "관리(A):");

    const go = h.document.getElementById(`btn-${prefix}-addins-go`);
    assert.equal(go.textContent.trim(), "이동(G)…");
    assert.equal(go.disabled, true);
    assert.equal(go.getAttribute("data-accesskey"), "g");
    assert.equal(go.getAttribute("data-button-width"), "md");
    assert.equal(go.getAttribute("title"), "오프라인 환경에서는 추가 기능 관리 대화상자를 지원하지 않습니다");
    assert.deepEqual([...panel.querySelectorAll(".dialog-key")].map((el) => el.textContent), ["A", "G"]);

    const lazy = h.host.__CONSORSOFFICE_DIALOG_LAZY__;
    const trigger = panel.querySelector(`.custom-select[data-select-id="${prefix}-addins-manage"] .custom-select-trigger`) || manage;
    assert.equal(lazy.resolveAccessKey(dlg, "a")?.target, trigger, `${mod} Alt+A reaches the manage combo trigger`);
    assert.equal(lazy.resolveAccessKey(dlg, "g")?.target, go, `${mod} Alt+G resolves to the disabled move button`);
  }
});

test("PD-1171 add-ins manage selection is transient across reopen, OK and cancel and is never persisted", async () => {
  for (const [mod, spec] of Object.entries(FORMATS)) {
    const storage = createMemoryStorage();
    const h = await openFormat(mod, { localStorage: storage });
    h.localStorage = storage;
    const { dialogId, prefix } = spec;
    await selectAddinsTab(h, spec);
    const manage = h.document.getElementById(`${prefix}-addins-manage`);
    assert.equal(manage.value, spec.defaultManage, `${mod} starts at the format default`);
    manage.value = spec.manageOptions[spec.manageOptions.length - 2][0];
    h.userClick(h.document.getElementById(dialogId).querySelector(".dialog-footer [data-dialog-close]"));
    await flushAsyncTurns(4);
    assert.equal(h.document.getElementById(dialogId).open, false, `${mod} cancel closes the options dialog`);
    assert.equal(JSON.parse(storage.getItem(spec.storageKey) || "{}").addinsManage, undefined, `${mod} cancel does not persist the manage choice`);

    if (mod === "DOC") {
      await reopenAddins(h, mod);
    } else {
      const item = h.document.querySelector(`#menu-bar .md-item[data-kinds~="${mod}"][data-studio-menu-cmd="doc-options"]`);
      h.userClick(item);
      await flushAsyncTurns(6);
      await selectAddinsTab(h, spec);
    }
    const reopened = h.document.getElementById(`${prefix}-addins-manage`);
    assert.equal(reopened.value, spec.defaultManage, `${mod} resets to the default on reopen`);
    reopened.value = spec.manageOptions[spec.manageOptions.length - 1][0];
    h.userClick(h.document.getElementById(spec.okId));
    await flushAsyncTurns(6);
    assert.equal(h.document.getElementById(dialogId).open, false, `${mod} OK closes the options dialog`);
    const saved = JSON.parse(storage.getItem(spec.storageKey) || "{}");
    assert.equal(saved.addinsManage, undefined, `${mod} OK does not persist the manage choice`);
  }
});

test("PD-1171 add-ins layout uses shared width, button and glyph tokens without per-screen combo aliases", () => {
  const shell = readFileSync(new URL("../crates/consorsoffice-app/ui/shell.css", import.meta.url), "utf8");
  const tokens = readFileSync(new URL("../crates/consorsoffice-app/ui/tokens.css", import.meta.url), "utf8");
  const icons = readFileSync(new URL("../crates/consorsoffice-app/ui/icons.js", import.meta.url), "utf8");
  const html = readFileSync(new URL("../crates/consorsoffice-app/ui/index.html", import.meta.url), "utf8");
  for (const token of [
    "--options-addins-list-height: 280px",
    "--options-addins-intro-icon-size: 28px",
    "--options-addins-store-icon-size: 20px",
    "--options-addins-detail-label-width: 56px",
    "--options-addins-group-indent: 20px",
    "--control-width-md: 136px",
    "--button-width-md: 88px",
  ]) {
    assert.ok(tokens.includes(token), `tokens.css defines ${token}`);
  }
  assert.equal(tokens.includes("--options-addins-manage-width"), false, "manage combo uses the shared md width token");
  assert.match(shell, /\.office-opt-addins-list \{[^}]*height: var\(--options-addins-list-height\);/);
  assert.match(shell, /\.office-opt-addins-list \{[^}]*border: var\(--control-border-width\) solid var\(--ui-border-strong\);/);
  assert.match(shell, /\.office-opt-addins-empty td \{[^}]*font-style: italic;/);
  assert.match(shell, /\.office-opt-addins-manage-row \{[^}]*gap: var\(--label-control-gap\);/);
  assert.match(shell, /\.office-opt-addins-manage-row \{[^}]*border-top: var\(--control-border-width\) solid var\(--ui-border-light\);/);
  assert.match(shell, /\.office-opt-addins-manage-label \{[^}]*line-height: var\(--control-height-sm\);/);
  assert.match(shell, /data-select-id="doc-opt-addins-manage"\]/);
  assert.match(shell, /width: var\(--control-width-md\);/);
  assert.match(shell, /\.office-opt-addins-intro \{[^}]*gap: var\(--label-control-gap\);/);
  assert.match(icons, /"opt-addins":/);
  assert.match(icons, /"office-addins":/);
  assert.match(html, /data-opt-tab="addins"/);
  for (const prefix of ["doc", "sheet", "slide"]) {
    assert.match(html, new RegExp(`id="btn-${prefix}-opt-addins-go"[^>]*data-button-width="md"`));
    assert.match(html, new RegExp(`id="${prefix}-opt-addins-manage"[^>]*data-accesskey="a"`));
  }
  assert.match(html, /id="sheet-opt-tab-addins"[^>]*data-sheet-opt-tab="addins"/);
  assert.match(html, /id="slide-opt-tab-addins"[^>]*data-slide-opt-tab="addins"/);
});
