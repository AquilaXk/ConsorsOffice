import assert from "node:assert/strict";
import test from "node:test";
import { createWorkspaceHarness, flushAsyncTurns } from "./webui-dom-harness.mjs";
import { click, createRunHarness, p, rangeOf, textNodeOf } from "./test-support/doc-run-harness.mjs";
import {
  createMemoryStorage,
  studioItem,
  switchModule,
} from "./test-support/modules.mjs";

const byId = (doc, id) => doc.getElementById(id);
const shown = (el) => el && !el.hidden && !el.closest("[hidden]");

const visibleMenuCmds = (doc) => {
  const cmds = [];
  for (const el of doc.querySelectorAll("#menu-bar .md-item")) {
    if (!shown(el)) continue;
    const cmd = el.dataset.studioMenuCmd || "";
    if (cmd) cmds.push(cmd);
  }
  return cmds;
};

const visibleMenuLabels = (doc, cat) => {
  const menu = doc.querySelector(`#menu-bar .menu-item[data-menu="${cat}"]`);
  if (!menu || menu.hidden) return [];
  const out = [];
  for (const el of menu.querySelectorAll(".md-item")) {
    if (!shown(el)) continue;
    const lbl = el.querySelector(".md-label")?.textContent?.trim();
    if (lbl) out.push(lbl);
  }
  return out;
};

test("P0-1/P0-4: SLIDE web menu exposes all 15 extended animations, deduplicates transition, and blocks DOC leaks", async () => {
  const h = await createWorkspaceHarness({ search: "?module=SLIDE&win=w-p0-slide" });
  await flushAsyncTurns(10);
  const { document } = h;

  const slideCmds = visibleMenuCmds(document);
  for (const leak of [
    "layout-paper",
    "layout-orientation",
    "view-split",
    "view-outline",
    "home-style",
    "review-stats",
    "slide-mod-transition",
  ]) {
    assert.equal(slideCmds.includes(leak), false, `SLIDE menu leaked ${leak}`);
  }

  for (const docBtnSelector of [
    "#btn-toggle-ctrl-marks",
    "#btn-toggle-para-marks",
    "#btn-toggle-doc-grid",
    '#icon-toolbar [data-studio-cmd="home-style"]',
    '#icon-toolbar [data-studio-cmd="para-shape"]',
  ]) {
    const btn = document.querySelector(docBtnSelector);
    assert.ok(btn, docBtnSelector);
    assert.equal(shown(btn), false, `SLIDE #icon-toolbar leaked ${docBtnSelector}`);
  }

  const showLabels = visibleMenuLabels(document, "slideshow");
  assert.equal(showLabels.includes("화면 전환…"), true);
  assert.equal(showLabels.includes("전환 효과"), false);

  const animActs = [
    "anim:entrance:blinds",
    "anim:entrance:checkerboard",
    "anim:entrance:wedge",
    "anim:entrance:swivel",
    "anim:entrance:bounce",
    "anim:emphasis:fillColor",
    "anim:emphasis:fontColor",
    "anim:emphasis:transparency",
    "anim:emphasis:lighten",
    "anim:emphasis:darken",
    "anim:exit:blinds",
    "anim:exit:checkerboard",
    "anim:exit:wedge",
    "anim:exit:swivel",
    "anim:exit:bounce",
  ];
  for (const act of animActs) {
    const btn = document.querySelector(`#menu-bar [data-slide-act="${act}"]`);
    assert.ok(btn && shown(btn), `SLIDE menu missing extended animation ${act}`);
  }

  h.userClick(document.querySelector('#menu-bar [data-slide-act="insert-textbox"]'));
  await flushAsyncTurns(4);
  h.userClick(document.querySelector('#menu-bar [data-slide-act="anim:entrance:bounce"]'));
  await flushAsyncTurns(4);
  const items = h.host.__EASYOFFICE_SLIDE_CANVAS__.currentSlide().anims || [];
  assert.equal(items.some((a) => a.effect === "bounce" && a.class === "entrance"), true);
});

test("P0-2/P0-5: Pages web menus expose bullet/numbering, insert fields/comment, align/rotate/flip, and ban HWP terms", async () => {
  const h = await createWorkspaceHarness({ search: "?module=DOC&win=w-p0-pages" });
  await flushAsyncTurns(10);
  const { document } = h;
  byId(document, "app").dataset.docFlavor = "pages";
  byId(document, "doc-editor").dataset.eoDocFlavor = "pages";
  document.defaultView.__EASYOFFICE_ACTIVATE_MODULE__("DOC");
  await flushAsyncTurns(6);

  const insertLabels = visibleMenuLabels(document, "insert");
  for (const expected of ["페이지 번호", "페이지 수", "주석 추가"]) {
    assert.equal(insertLabels.includes(expected), true, `Pages 삽입 missing ${expected}`);
  }

  const formatLabels = visibleMenuLabels(document, "format");
  assert.equal(formatLabels.includes("번호 매기기"), true);
  assert.equal(formatLabels.includes("글머리 기호"), true);
  assert.equal(formatLabels.includes("합계"), true);
  assert.equal(formatLabels.includes("블록 합계"), false);

  const inspSumBtn = document.querySelector('[data-pages-obj-cmd="table-sum"]');
  assert.equal(inspSumBtn?.textContent?.trim(), "합계");

  const viewLabels = visibleMenuLabels(document, "view");
  assert.equal(viewLabels.includes("페이지 맞추기"), true);
  assert.equal(viewLabels.includes("페이지 너비에 맞추기"), true);
  assert.equal(viewLabels.includes("쪽 맞춤"), false);
  assert.equal(viewLabels.includes("폭 맞춤"), false);
  assert.equal(byId(document, "btn-zoom-fit-page")?.getAttribute("title"), "페이지 맞추기");
  assert.equal(byId(document, "btn-zoom-fit-width")?.getAttribute("title"), "페이지 너비에 맞추기");

  const arrangeLabels = visibleMenuLabels(document, "arrange");
  for (const expected of [
    "좌우 대칭",
    "상하 대칭",
    "회전…",
    "위쪽 맞춤",
    "중간 맞춤",
    "아래쪽 맞춤",
  ]) {
    assert.equal(arrangeLabels.includes(expected), true, `Pages 정렬 missing ${expected}`);
  }

  for (const cmd of ["doc-obj-align-top", "doc-obj-align-middle", "doc-obj-align-bottom"]) {
    const item = document.querySelector(`#menu-bar .md-item[data-studio-menu-cmd="${cmd}"]`);
    assert.ok(item && shown(item), `Pages menu missing ${cmd}`);
  }

  h.userClick(studioItem(document, "pages-page-number"));
  await flushAsyncTurns(4);
  assert.ok(document.querySelector('#doc-editor [data-eo-field="page"]'), "pages-page-number inserts field");
  h.userClick(studioItem(document, "pages-total-pages"));
  await flushAsyncTurns(4);
  assert.ok(document.querySelector('#doc-editor [data-eo-field="pages"]'), "pages-total-pages inserts field");
});

test("P0-5: DOC 레이아웃 > 맞춤 exposes vertical align 3 kinds and executes alignment", async () => {
  const h = await createWorkspaceHarness({ search: "?module=DOC&win=w-p0-doc-align" });
  await flushAsyncTurns(10);
  const { document } = h;
  for (const cmd of ["doc-obj-align-top", "doc-obj-align-middle", "doc-obj-align-bottom"]) {
    const item = document.querySelector(`#menu-bar [data-menu="page"] .md-item[data-kinds="DOC"][data-studio-menu-cmd="${cmd}"]`);
    assert.ok(item && shown(item), `DOC 레이아웃 missing ${cmd}`);
  }
});

test("P0-6: #btn-align-distribute is shown as 균등 분할 in DOC, 배분 정렬 in HWP, hidden in PAGES", async () => {
  const h = await createRunHarness([p("첫 문단")]);
  const { document } = h;
  const distBtn = byId(document, "btn-align-distribute");
  assert.ok(distBtn);
  assert.equal(shown(distBtn), true, "DOC shows #btn-align-distribute");
  assert.equal(distBtn.getAttribute("title"), "균등 분할");
  assert.equal(distBtn.getAttribute("aria-label"), "균등 분할");

  h.selection.addRange(rangeOf(textNodeOf(h.blocks[0]), 0, textNodeOf(h.blocks[0]), 1));
  document.dispatchEvent({ type: "selectionchange" });
  await flushAsyncTurns(6);
  await click(h, "btn-align-distribute");
  await flushAsyncTurns(4);
  assert.equal(h.blocks[0].dataset.eoAlign, "distribute");
  assert.match(byId(document, "status-command-feedback")?.textContent || "", /균등 분할/);

  byId(document, "app").dataset.docFlavor = "pages";
  byId(document, "doc-editor").dataset.eoDocFlavor = "pages";
  document.defaultView.__EASYOFFICE_ACTIVATE_MODULE__("DOC");
  await flushAsyncTurns(6);
  assert.equal(shown(distBtn), false, "PAGES hides #btn-align-distribute");

  delete byId(document, "app").dataset.docFlavor;
  delete byId(document, "doc-editor").dataset.eoDocFlavor;
  switchModule(document, "HWP");
  await flushAsyncTurns(4);
  assert.equal(shown(distBtn), true);
  assert.equal(distBtn.getAttribute("title"), "배분 정렬");
  assert.equal(distBtn.getAttribute("aria-label"), "배분 정렬");
});

test("P0-3: DOC options opens with 일반 active first, wires all 7 settings live + IME guard + persistence", async () => {
  const localStorage = createMemoryStorage();
  const h = await createWorkspaceHarness({
    search: "?module=DOC&win=w-p0-opts",
    localStorage,
  });
  await flushAsyncTurns(10);
  const { document, host } = h;

  const tabs = [...document.querySelectorAll("#doc-options-dialog [data-opt-tab]")];
  assert.equal(tabs[0]?.dataset?.optTab, "general", "일반 tab comes first");

  h.userClick(studioItem(document, "doc-options"));
  await flushAsyncTurns(4);
  assert.equal(byId(document, "doc-options-dialog").open, true);
  assert.equal(document.querySelector('#doc-options-dialog [data-opt-panel="general"]').hidden, false);
  assert.equal(document.querySelector('#doc-options-dialog [data-opt-panel="display"]').hidden, true);

  byId(document, "doc-opt-user-name").value = "홍길동";
  byId(document, "doc-opt-user-initials").value = "HK";
  byId(document, "doc-opt-mini-toolbar").checked = true;
  byId(document, "doc-opt-ac-quotes").checked = true;
  byId(document, "doc-opt-ac-arrows").checked = true;
  byId(document, "doc-opt-ac-cap").checked = true;
  byId(document, "doc-opt-save-fmt").value = "odt";
  byId(document, "doc-opt-autorecover-min").value = "9999";
  byId(document, "doc-opt-ruler-unit").value = "in";
  byId(document, "doc-opt-drag-edit").checked = false;
  h.userClick(byId(document, "btn-doc-opt-ok"));
  await flushAsyncTurns(4);

  const opts = host.__EASYOFFICE_DOC_OPTIONS__;
  assert.equal(opts.getAll().autoRecoverMinutes, 10, "autorecover Fail-Closed rejects out-of-range 9999 to safe default 10");
  assert.equal(opts.userInitials(), "HK");
  assert.equal(byId(document, "ruler-corner")?.textContent, "in");
  assert.match(document.querySelector("#h-ruler .ruler-track")?.textContent || "", /^1/);

  // autoRecoverMinutes valid update reflects in workspace-session interval
  h.userClick(studioItem(document, "doc-options"));
  byId(document, "doc-opt-autorecover-min").value = "5";
  h.userClick(byId(document, "btn-doc-opt-ok"));
  await flushAsyncTurns(4);
  assert.equal(host.__EASYOFFICE_WORKSPACE_SESSION_STATE__?.autoRecoverIntervalMs?.(), 5 * 60_000);

  // Fail-Closed non-positive autoRecoverMinutes
  h.userClick(studioItem(document, "doc-options"));
  byId(document, "doc-opt-autorecover-min").value = "-4";
  h.userClick(byId(document, "btn-doc-opt-ok"));
  await flushAsyncTurns(4);
  assert.equal(opts.getAll().autoRecoverMinutes, 10);
  assert.equal(host.__EASYOFFICE_WORKSPACE_SESSION_STATE__?.autoRecoverIntervalMs?.(), 10 * 60_000);

  // Upper valid boundary (120) accepted and persisted
  h.userClick(studioItem(document, "doc-options"));
  byId(document, "doc-opt-autorecover-min").value = "120";
  h.userClick(byId(document, "btn-doc-opt-ok"));
  await flushAsyncTurns(4);
  assert.equal(opts.getAll().autoRecoverMinutes, 120);

  // userInitials wired into comments and tracked revisions
  const editor = byId(document, "doc-editor");
  const firstP = editor.querySelector("p");
  firstP.textContent = "메모 대상";
  const r = document.createRange();
  r.setStart(firstP.firstChild, 0);
  r.setEnd(firstP.firstChild, 2);
  const notesApi = host.__EASYOFFICE_DOC_NOTES_API__;
  notesApi.addComment("초기 확인", undefined, undefined, { range: r });
  const art = editor.querySelector("article[data-eo-comment-id]");
  assert.equal(art?.dataset?.eoInitials, "HK");
  assert.match(document.querySelector("#doc-review-list")?.textContent || "", /HK/);

  // miniToolbar shows when non-collapsed selection inside #doc-editor and option enabled
  const miniBar = byId(document, "doc-mini-toolbar");
  assert.ok(miniBar, "#doc-mini-toolbar exists");
  h.host.getSelection = () => ({ rangeCount: 1, getRangeAt: () => r, removeAllRanges() {}, addRange() {} });
  document.dispatchEvent({ type: "selectionchange" });
  await flushAsyncTurns(4);
  assert.equal(miniBar.hidden, false, "miniToolbar shows on text selection when enabled");
  h.userClick(studioItem(document, "doc-options"));
  byId(document, "doc-opt-mini-toolbar").checked = false;
  h.userClick(byId(document, "btn-doc-opt-ok"));
  await flushAsyncTurns(4);
  document.dispatchEvent({ type: "selectionchange" });
  await flushAsyncTurns(4);
  assert.equal(miniBar.hidden, true, "miniToolbar stays hidden when disabled");

  // dragDropEdit=false blocks non-file dragstart/drop inside #doc-editor; dragDropEdit=true allows dragstart
  assert.equal(editor.dispatchEvent({ type: "dragstart", target: firstP }), false, "dragstart blocked when dragDropEdit is false");
  assert.equal(
    editor.dispatchEvent({ type: "drop", target: firstP, dataTransfer: { files: [] } }),
    false,
    "text drop blocked when dragDropEdit is false",
  );
  h.userClick(studioItem(document, "doc-options"));
  byId(document, "doc-opt-drag-edit").checked = true;
  h.userClick(byId(document, "btn-doc-opt-ok"));
  await flushAsyncTurns(4);
  assert.equal(editor.dispatchEvent({ type: "dragstart", target: firstP }), true, "dragstart allowed when dragDropEdit is true");
  h.userClick(studioItem(document, "doc-options"));
  byId(document, "doc-opt-drag-edit").checked = false;
  h.userClick(byId(document, "btn-doc-opt-ok"));
  await flushAsyncTurns(4);

  // defaultSaveFormat reflected in export dialog pre-selection & save spec
  h.userClick(document.querySelector('.md-item[data-export-dialog="true"]'));
  await flushAsyncTurns(4);
  assert.equal(byId(document, "export-format-select")?.value, "odt");
  byId(document, "export-dialog").close();

  // autoCorrect on non-composing input vs IME isComposing guard
  firstP.textContent = "hello -->";
  const textNode = firstP.firstChild;
  const caretRange = document.createRange();
  caretRange.setStart(textNode, textNode.textContent.length);
  caretRange.setEnd(textNode, textNode.textContent.length);
  h.host.getSelection = () => ({ rangeCount: 1, getRangeAt: () => caretRange, removeAllRanges() {}, addRange() {} });

  // During IME composition: MUST NOT mutate text
  editor.dispatchEvent({ type: "input", inputType: "insertText", data: ">", isComposing: true });
  assert.equal(firstP.textContent, "hello -->", "IME composing input untouched");

  // Non-composing input: applies arrow & cap
  editor.dispatchEvent({ type: "input", inputType: "insertText", data: ">", isComposing: false });
  assert.match(firstP.textContent, /→/);

  // Persistence across reload
  const h2 = await createWorkspaceHarness({
    search: "?module=DOC&win=w-p0-opts-reload",
    localStorage,
  });
  await flushAsyncTurns(10);
  const opts2 = h2.host.__EASYOFFICE_DOC_OPTIONS__;
  assert.equal(opts2.userInitials(), "HK");
  assert.equal(opts2.defaultSaveFormat(), "odt");
  assert.equal(opts2.rulerUnit(), "in");
  assert.equal(opts2.getAll().dragDropEdit, false);
  assert.equal(opts2.getAll().autoRecoverMinutes, 120);
  assert.equal(byId(h2.document, "ruler-corner")?.textContent, "in");
});
