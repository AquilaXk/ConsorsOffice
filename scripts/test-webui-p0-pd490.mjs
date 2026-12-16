import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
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
  assert.equal(byId(document, "h-ruler")?.dataset.rulerUnit, "in");
  assert.ok(document.querySelector("#h-ruler canvas#h-ruler-canvas"));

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

test("PD-490 review fixes 1-2: miniToolbar blocks readOnly/readingMode/nonEditable/modal/Pages/moduleSwitch, avoids statusbar overwrite, and positions absolute with scroll", async () => {
  const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const contentCss = fs.readFileSync(path.join(ROOT, "crates/easyoffice-app/ui/content.css"), "utf8");
  const shellCss = fs.readFileSync(path.join(ROOT, "crates/easyoffice-app/ui/shell.css"), "utf8");
  assert.match(contentCss, /\.eo-doc-mini-toolbar\s*\{[^}]*position:\s*absolute;/);
  assert.doesNotMatch(contentCss, /\.eo-doc-mini-toolbar\s*\{[^}]*position:\s*sticky;/);
  assert.match(shellCss, /#app\[data-doc-reading\]\s*:is\([^)]*#doc-mini-toolbar/);

  const h = await createRunHarness([p("본문 선택 테스트")]);
  const { document, host } = h;
  const editor = byId(document, "doc-editor");
  const miniBar = byId(document, "doc-mini-toolbar");
  const feedback = byId(document, "status-command-feedback");
  const boldBtn = miniBar.querySelector('[data-mini-cmd="bold"]');
  const tn = textNodeOf(h.blocks[0]);
  const r = rangeOf(tn, 0, tn, 2);
  h.selection.addRange(r);

  // Absolute coordinate calculation with container scroll offsets
  const scrollContainer = miniBar.parentElement;
  scrollContainer.scrollLeft = 30;
  scrollContainer.scrollTop = 400;
  scrollContainer.clientWidth = 800;
  scrollContainer.getBoundingClientRect = () => ({ left: 100, top: 50, width: 800, height: 600 });
  r.getBoundingClientRect = () => ({ left: 220, top: 260, bottom: 280, width: 40, height: 20 });
  document.dispatchEvent({ type: "selectionchange" });
  await flushAsyncTurns(4);
  assert.equal(miniBar.hidden, false);
  assert.equal(miniBar.style.left, "150px");
  assert.equal(miniBar.style.top, "572px");

  // 1a. Protected doc: hidden without overwriting #status-command-feedback, and click does not mutate
  feedback.textContent = "원래 안내";
  editor.dataset.eoProtection = "readOnly";
  document.dispatchEvent({ type: "selectionchange" });
  await flushAsyncTurns(4);
  assert.equal(miniBar.hidden, true);
  assert.equal(feedback.textContent, "원래 안내", "selectionchange must never call guardEditing to overwrite statusbar");
  miniBar.hidden = false;
  h.userClick(boldBtn);
  assert.equal(editor.querySelector("strong, [style*='font-weight']"), null);
  delete editor.dataset.eoProtection;

  // 1b. Reading mode hides miniToolbar & blocks click
  byId(document, "app").dataset.docReading = "columns";
  document.dispatchEvent({ type: "selectionchange" });
  assert.equal(miniBar.hidden, true);
  miniBar.hidden = false;
  h.userClick(boldBtn);
  assert.equal(editor.querySelector("strong, [style*='font-weight']"), null);
  delete byId(document, "app").dataset.docReading;

  // 1c. Non-editable root & contenteditable="false" / #hwp-manuscript-preview descendants
  editor.setAttribute("contenteditable", "false");
  document.dispatchEvent({ type: "selectionchange" });
  assert.equal(miniBar.hidden, true);
  editor.setAttribute("contenteditable", "true");

  const roSpan = document.createElement("span");
  roSpan.setAttribute("contenteditable", "false");
  roSpan.textContent = "잠금영역";
  h.blocks[0].appendChild(roSpan);
  h.selection.addRange(rangeOf(roSpan.firstChild, 0, roSpan.firstChild, 2));
  document.dispatchEvent({ type: "selectionchange" });
  assert.equal(miniBar.hidden, true, "contenteditable=false descendant blocks miniToolbar");

  let ms = byId(document, "hwp-manuscript-preview");
  if (!ms) {
    ms = document.createElement("p");
    ms.id = "hwp-manuscript-preview";
    ms.textContent = "[원고지 미리보기]";
    editor.appendChild(ms);
  }
  ms.hidden = false;
  h.selection.addRange(rangeOf(ms.firstChild, 0, ms.firstChild, 2));
  document.dispatchEvent({ type: "selectionchange" });
  assert.equal(miniBar.hidden, true, "#hwp-manuscript-preview blocks miniToolbar");
  ms.hidden = true;

  // 1d. Open modal dialog blocks miniToolbar
  h.selection.addRange(r);
  document.dispatchEvent({ type: "selectionchange" });
  assert.equal(miniBar.hidden, false);
  const dlg = byId(document, "doc-font-dialog");
  dlg.showModal();
  document.dispatchEvent({ type: "selectionchange" });
  assert.equal(miniBar.hidden, true, "open modal dialog hides miniToolbar");
  dlg.close();

  // 1e. Pages flavor blocks miniToolbar
  byId(document, "app").dataset.docFlavor = "pages";
  editor.dataset.eoDocFlavor = "pages";
  document.dispatchEvent({ type: "selectionchange" });
  assert.equal(miniBar.hidden, true);
  miniBar.hidden = false;
  h.userClick(boldBtn);
  assert.equal(editor.querySelector("strong, [style*='font-weight']"), null);
  delete byId(document, "app").dataset.docFlavor;
  delete editor.dataset.eoDocFlavor;

  // 1f. Module switch from DOC to SHEET hides miniToolbar
  document.dispatchEvent({ type: "selectionchange" });
  assert.equal(miniBar.hidden, false);
  switchModule(document, "SHEET");
  await flushAsyncTurns(4);
  assert.equal(miniBar.hidden, true);
});

test("PD-490 review fixes 3-6: clampInt(boolean), autoRecover .finally reschedule, non-retroactive autoCorrect, beforeinput drag block, and native modal/field gates", async () => {
  const localStorage = createMemoryStorage();
  localStorage.setItem("easyoffice.doc-options", JSON.stringify({
    autoRecoverMinutes: true,
    autoCorrectArrows: true,
    autoCorrectQuotes: true,
    autoCorrectCap: true,
    dragDropEdit: false,
  }));

  const h = await createWorkspaceHarness({
    search: "?module=DOC&win=w-p0-review-fixes",
    localStorage,
  });
  await flushAsyncTurns(10);
  const { document, host } = h;

  // 3a. clampInt(true) fails closed to default 10 instead of 1
  const opts = host.__EASYOFFICE_DOC_OPTIONS__;
  assert.equal(opts.getAll().autoRecoverMinutes, 10);

  // 3b. autoRecoverTimer reschedules only after async captureAndPersist completes (.finally)
  const wsCode = fs.readFileSync(
    path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../crates/easyoffice-app/ui/workspace-session.js"),
    "utf8",
  );
  assert.match(wsCode, /runExclusive\(captureAndPersist\)\.catch\(\(\)\s*=>\s*\{\}\)\.finally\(done\)/);

  // 4. Non-retroactive autoCorrect: earlier --> and 1/2 in same text node stay untouched when typing later
  const editor = byId(document, "doc-editor");
  const p0 = editor.querySelector("p");
  p0.textContent = '이전 --> 1/2 "인용" 문장 x';
  const tn = p0.firstChild;
  const rEnd = document.createRange();
  rEnd.setStart(tn, tn.textContent.length);
  rEnd.setEnd(tn, tn.textContent.length);
  host.getSelection = () => ({ rangeCount: 1, getRangeAt: () => rEnd, removeAllRanges() {}, addRange() {} });
  editor.dispatchEvent({ type: "input", inputType: "insertText", data: "x", isComposing: false });
  assert.equal(p0.textContent, '이전 --> 1/2 "인용" 문장 x', "must never retroactively transform earlier tokens");

  // Caret-tail autoCorrect still converts tokens ending at caret
  p0.textContent = "이제 화살표 -->";
  rEnd.setStart(p0.firstChild, p0.firstChild.textContent.length);
  rEnd.setEnd(p0.firstChild, p0.firstChild.textContent.length);
  editor.dispatchEvent({ type: "input", inputType: "insertText", data: ">", isComposing: false });
  assert.equal(p0.textContent, "이제 화살표 →");

  // 5. beforeinput insertFromDrop & deleteByDrag blocked when dragDropEdit=false; OS file drop allowed
  assert.equal(
    editor.dispatchEvent({ type: "beforeinput", inputType: "insertFromDrop", dataTransfer: { files: [] } }),
    false,
  );
  assert.equal(
    editor.dispatchEvent({ type: "beforeinput", inputType: "deleteByDrag", dataTransfer: { files: [] } }),
    false,
  );
  assert.equal(
    editor.dispatchEvent({ type: "beforeinput", inputType: "insertFromDrop", dataTransfer: { files: [{ name: "a.docx" }] } }),
    true,
    "OS file drop must remain allowed",
  );

  // 6. Modal and form-field gating for newly added SLIDE/DOC/Pages/SHEET/HWP native menu IDs
  const menuTable = host.__EASYOFFICE_NATIVE_MENU_TABLE__;
  const openModal = { open: true };
  for (const [id, mod] of [
    ["slide:anim-ent-bounce", "SLIDE"],
    ["slide:layout-blank", "SLIDE"],
    ["page:slide-master", "SLIDE"],
    ["page:doc-obj-align-top", "DOC"],
    ["page:doc-cols-more", "DOC"],
    ["arrange:align-middle", "DOC"],
    ["insert:pages-page-number", "DOC"],
    ["format:para-numbering", "DOC"],
    ["table:sum", "DOC"],
    ["sheet:goto-formulas", "SHEET"],
    ["sheet:eq-binomial", "SHEET"],
    ["edit:format-paste", "HWP"],
    ["tool:hwp-compare", "HWP"],
  ]) {
    assert.equal(menuTable.allowsNativeMenuContext(id, document, openModal, mod), false, `${id} gated when modal open`);
    const inputEl = byId(document, "doc-font-size-input") || document.createElement("input");
    const prevActive = document.activeElement;
    inputEl.focus?.();
    Object.defineProperty(document, "activeElement", { configurable: true, value: inputEl });
    assert.equal(menuTable.allowsNativeMenuContext(id, document, null, mod), false, `${id} gated in input field`);
    Object.defineProperty(document, "activeElement", { configurable: true, value: prevActive });
  }
});
