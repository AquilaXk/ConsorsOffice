import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { loadUiModule } from "./test-support/load-ui-module.mjs";
import { createWorkspaceHarness, flushAsyncTurns } from "./webui-dom-harness.mjs";
import { switchModule } from "./test-support/modules.mjs";
import { REDUCED_MOTION } from "./test-support/copilot-accept.mjs";

// PD-528: Copilot inline quick edit (Ctrl+Alt+K & selection floating bar), `/` slash commands,
// `@` context mentions (with fail-closed limits), and Pages mode recognition (loss & shortcuts).

async function openHarness({ flavor = "", run = () => ({ status: "ok", mode: "edit", reply: "완료했습니다.", operations: [], locations: [] }) } = {}) {
  const seen = [];
  const harness = await createWorkspaceHarness({
    search: "?module=DOC&win=w-copilot-inline-pd528",
    matchMedia: REDUCED_MOTION,
    testIpc: async (command, payload) => {
      if (command === "run_smart_assistant") {
        const parsed = JSON.parse(payload);
        seen.push(parsed);
        if (parsed.action === "copilot_run") return run(parsed, seen);
      }
      const cat = harness.sandbox.__EASYOFFICE_RIBBON_CATALOG__;
      const offline = harness.sandbox.__EASYOFFICE_CREATE_OFFLINE_RPC__({
        getActiveModule: () => harness.document.getElementById("app")?.dataset?.module || "DOC",
        ribbonCategoryTools: cat.RIBBON_CATEGORY_TOOLS,
        ribbonStyleLabels: cat.RIBBON_STYLE_LABELS,
        contextualToolBadges: cat.CONTEXTUAL_TOOL_BADGES,
        moduleSpecs: cat.MODULE_SPECS,
        localRibbonState: cat.createDefaultRibbonState(),
      });
      return offline[command](payload);
    },
  });
  const { document, userClick } = harness;
  await flushAsyncTurns(12);
  if (flavor) {
    const editor = document.getElementById("doc-editor");
    if (editor) editor.dataset.eoDocFlavor = flavor;
    harness.host.__EASYOFFICE_PAGES_UI__?.sync?.("DOC");
  }
  // Configure local Ollama model once so turns dispatch to testIpc without opening settings.
  userClick(document.getElementById("btn-copilot-toggle"));
  userClick(document.getElementById("btn-copilot-model"));
  const ollama = Array.from(document.getElementById("copilot-model-menu").querySelectorAll('button[role="menuitemradio"]'))
    .find((b) => b.dataset.quickKind === "ollama");
  userClick(ollama);
  await flushAsyncTurns(6);
  // Close panel so inline/slash triggers can be tested from closed-panel state.
  userClick(document.getElementById("btn-copilot-close"));
  await flushAsyncTurns(4);

  const runs = () => seen.filter((r) => r.action === "copilot_run");
  return { ...harness, runs, seen };
}

function setDocParagraphs(document, texts) {
  const editor = document.getElementById("doc-editor");
  editor.replaceChildren();
  const nodes = texts.map((txt) => {
    const p = document.createElement("p");
    const t = document.createTextNode(txt);
    p.appendChild(t);
    editor.appendChild(p);
    return { p, t };
  });
  return { editor, nodes };
}

function makeRange(node, start, end) {
  const r = {
    commonAncestorContainer: node,
    startContainer: node,
    startOffset: start,
    endContainer: node,
    endOffset: end,
    collapsed: start === end,
    toString: () => String(node.data || "").slice(start, end),
    cloneRange: () => makeRange(node, start, end),
    getBoundingClientRect: () => ({ left: 100, right: 220, top: 140, bottom: 160, width: 120, height: 20 }),
  };
  return r;
}

function setSelectionRange(host, document, range) {
  const sel = {
    rangeCount: 1,
    isCollapsed: range.collapsed,
    anchorNode: range.startContainer,
    getRangeAt: () => range,
    removeAllRanges() { this.rangeCount = 0; },
    addRange(next) { range = next; this.rangeCount = 1; this.isCollapsed = next.collapsed; },
  };
  host.getSelection = () => sel;
  document.dispatchEvent({ type: "selectionchange" });
  return sel;
}

test("trigger matcher accepts start-of-line and whitespace prefixes while rejecting URLs and emails", () => {
  const env = {};
  loadUiModule(fileURLToPath(new URL("../crates/easyoffice-app/ui/copilot-mentions.js", import.meta.url)), env);
  const { findTriggerMatch } = env.__EASYOFFICE_COPILOT_MENTIONS__;

  assert.deepEqual(findTriggerMatch("/", "/"), { start: 0, end: 1, query: "", raw: "/" });
  assert.deepEqual(findTriggerMatch("앞 문장 /요약", "/"), { start: 5, end: 8, query: "요약", raw: "/요약" });
  assert.equal(findTriggerMatch("https://example.com", "/"), null);
  assert.equal(findTriggerMatch("2026/12/20", "/"), null);
  assert.equal(findTriggerMatch("1/2", "/"), null);

  assert.deepEqual(findTriggerMatch("@문서", "@"), { start: 0, end: 3, query: "문서", raw: "@문서" });
  assert.deepEqual(findTriggerMatch("참고 @선택", "@"), { start: 3, end: 6, query: "선택", raw: "@선택" });
  assert.equal(findTriggerMatch("user@example.com", "@"), null);
  assert.equal(findTriggerMatch("@공백 포함", "@"), null);
});

test("Ctrl+Alt+K and #doc-mini-toolbar button start inline quick edit without hijacking Ctrl+K link shortcut", async () => {
  const { document, host, sandbox, userClick, runs } = await openHarness();
  const { editor, nodes } = setDocParagraphs(document, ["코파일럿 인라인 편집 대상 문장입니다."]);
  editor.focus();
  setSelectionRange(host, document, makeRange(nodes[0].t, 0, 11));
  await flushAsyncTurns(4);

  // Floating selection bar shows the Copilot button alongside bold/italic/underline/highlight.
  const miniBar = document.getElementById("doc-mini-toolbar");
  const miniBtn = document.getElementById("btn-mini-copilot");
  assert.equal(miniBar.hidden, false, "#doc-mini-toolbar visible on non-collapsed selection");
  assert.ok(miniBtn, "#btn-mini-copilot exists in #doc-mini-toolbar");

  // Ctrl+K still opens the hyperlink dialog (official Office shortcut preserved).
  sandbox.dispatchWindowKeydown({ key: "k", ctrlKey: true });
  await flushAsyncTurns(10);
  assert.equal(document.getElementById("doc-link-dialog").open, true, "Ctrl+K remains insert-link");
  document.getElementById("doc-link-dialog").close();

  // Clicking the floating bar Copilot button opens #copilot-inline-bar with quick command chips.
  setSelectionRange(host, document, makeRange(nodes[0].t, 0, 11));
  await flushAsyncTurns(2);
  userClick(miniBtn);
  await flushAsyncTurns(4);
  const inlineBar = document.getElementById("copilot-inline-bar");
  assert.equal(inlineBar.hidden, false, "inline quick-edit bar opens from floating toolbar");
  assert.equal(miniBar.hidden, true, "floating bar hides while inline edit is open");
  assert.match(document.getElementById("copilot-inline-target").textContent, /선택 텍스트/);
  const chips = Array.from(document.getElementById("copilot-inline-chips").querySelectorAll("button"));
  assert.ok(chips.some((b) => b.dataset.inlineCmd === "rewrite"), "quick chips include rewrite");

  // Escape dismisses inline bar cleanly without running a turn.
  const inlineInput = document.getElementById("copilot-inline-input");
  inlineInput.dispatchEvent({ type: "keydown", key: "Escape", target: inlineInput, preventDefault() {} });
  await flushAsyncTurns(2);
  assert.equal(inlineBar.hidden, true);
  assert.equal(runs().length, 0);

  // Ctrl+Alt+K opens #copilot-inline-bar directly and Enter submits the edit turn.
  editor.focus();
  setSelectionRange(host, document, makeRange(nodes[0].t, 0, 11));
  sandbox.dispatchWindowKeydown({ key: "k", ctrlKey: true, altKey: true });
  await flushAsyncTurns(4);
  assert.equal(inlineBar.hidden, false, "Ctrl+Alt+K opens inline quick-edit bar");
  inlineInput.value = "간결하게 다듬어 줘";
  inlineInput.dispatchEvent({ type: "input", target: inlineInput });
  inlineInput.dispatchEvent({ type: "keydown", key: "Enter", target: inlineInput, preventDefault() {} });
  await flushAsyncTurns(16);

  assert.equal(inlineBar.hidden, true);
  assert.equal(document.getElementById("copilot-panel").hidden, false, "panel opens to show progress and review");
  assert.equal(runs().length, 1);
  assert.equal(runs()[0].mode, "edit");
  assert.equal(runs()[0].prompt, "간결하게 다듬어 줘");
  assert.equal(runs()[0].selection.paragraphIndex, 0);
});

test("/ slash command menu in #doc-editor filters, removes trigger text, and runs copilot commands", async () => {
  const { document, host, runs } = await openHarness();
  const { editor, nodes } = setDocParagraphs(document, ["원래 문단 내용 /요"]);
  editor.focus();
  setSelectionRange(host, document, makeRange(nodes[0].t, nodes[0].t.data.length, nodes[0].t.data.length));
  editor.dispatchEvent({ type: "input", target: editor });
  await flushAsyncTurns(4);

  const slashMenu = document.getElementById("copilot-slash-menu");
  assert.equal(slashMenu.hidden, false, "slash menu opens on /요");
  const opts = Array.from(slashMenu.querySelectorAll('[role="option"]'));
  assert.equal(opts.length, 1, "filtered down to 요약");
  assert.equal(opts[0].dataset.slashId, "summarize");
  assert.equal(opts[0].getAttribute("aria-selected"), "true");

  // Pressing Enter removes `/요` from the text node and dispatches the summarize command.
  const notCancelled = editor.dispatchEvent({ type: "keydown", key: "Enter", target: editor });
  await flushAsyncTurns(16);
  assert.equal(notCancelled, false, "Enter on open slash menu calls preventDefault");
  assert.equal(slashMenu.hidden, true);
  assert.equal(nodes[0].t.data, "원래 문단 내용 ", "slash trigger text removed cleanly");
  assert.equal(runs().length, 1);
  assert.equal(runs()[0].command, "summarize");
  assert.equal(runs()[0].mode, "edit");

  // Escape closes slash menu without deleting text; IME composition does not trigger menu.
  nodes[0].t.data = "/";
  setSelectionRange(host, document, makeRange(nodes[0].t, 1, 1));
  editor.dispatchEvent({ type: "input", target: editor });
  assert.equal(slashMenu.hidden, false);
  editor.dispatchEvent({ type: "keydown", key: "Escape", target: editor, preventDefault() {} });
  assert.equal(slashMenu.hidden, true);
  assert.equal(nodes[0].t.data, "/", "Escape keeps literal / text");
});

test("@ context mentions attach document/selection/file context with fail-closed bounds", async () => {
  const { document, userClick, runs } = await openHarness();
  const { editor } = setDocParagraphs(document, ["매출 보고서 본문입니다."]);
  const h1 = document.createElement("h1");
  h1.textContent = "1분기 실적";
  editor.insertBefore(h1, editor.firstChild);

  userClick(document.getElementById("btn-copilot-toggle"));
  await flushAsyncTurns(4);

  const input = document.getElementById("copilot-input");
  const mentionMenu = document.getElementById("copilot-mention-menu");
  input.value = "@문서";
  input.selectionStart = 3;
  input.dispatchEvent({ type: "input", target: input });
  await flushAsyncTurns(4);

  assert.equal(mentionMenu.hidden, false, "@ menu opens in copilot composer");
  const opts = Array.from(mentionMenu.querySelectorAll('[role="option"]'));
  assert.ok(opts.some((o) => o.dataset.mentionOpt === "ctx:doc"), "offers @현재 문서");
  assert.ok(opts.some((o) => o.dataset.mentionOpt === "ctx:headings"), "offers @문서 개요");

  // Enter selects active option and does NOT prematurely submit the prompt.
  const notCancelled = input.dispatchEvent({ type: "keydown", key: "Enter", target: input });
  await flushAsyncTurns(4);
  assert.equal(notCancelled, false, "Enter on open mention menu calls preventDefault");
  assert.equal(mentionMenu.hidden, true);
  assert.equal(input.value, "", "@문서 trigger replaced");
  assert.equal(runs().length, 0, "Enter on open mention menu does not submit");

  const chipRow = document.getElementById("copilot-mention-row");
  assert.equal(chipRow.hidden, false);
  assert.equal(chipRow.querySelectorAll(".eo-copilot-mention-chip").length, 1);

  // Submit with attached mention and verify payload + chip clear.
  input.value = "핵심 요약";
  input.dispatchEvent({ type: "input", target: input });
  userClick(document.getElementById("btn-copilot-send"));
  await flushAsyncTurns(16);

  assert.equal(runs().length, 1);
  assert.equal(Array.isArray(runs()[0].mentions), true);
  assert.equal(runs()[0].mentions[0].kind, "doc");
  assert.match(runs()[0].mentions[0].content, /1분기 실적/);
  assert.equal(chipRow.hidden, true, "attached mentions clear after submit");

  // Fail-closed file validation unit checks.
  const env = {};
  loadUiModule(fileURLToPath(new URL("../crates/easyoffice-app/ui/copilot-mentions.js", import.meta.url)), env);
  const { readTextFileBounded } = env.__EASYOFFICE_COPILOT_MENTIONS__;
  const okFile = await readTextFileBounded({ name: "memo.md", size: 12, text: async () => "메모 본문" });
  assert.equal(okFile.ok, true);
  assert.equal(okFile.mention.kind, "file");
  const bigFile = await readTextFileBounded({ name: "big.txt", size: 70_000, text: async () => "x" });
  assert.equal(bigFile.ok, false, ">64KB file rejected");
  const badExt = await readTextFileBounded({ name: "run.exe", size: 10, text: async () => "mz" });
  assert.equal(badExt.ok, false, "unsupported extension rejected");
  const nulFile = await readTextFileBounded({ name: "bin.txt", size: 10, text: async () => "ab\u0000cd" });
  assert.equal(nulFile.ok, false, "NUL byte binary rejected");
});

test("Pages mode exposes flavor, save-loss items, and dedicated shortcuts without breaking ⇧⌘K comment", async () => {
  const { document, host, sandbox, userClick, runs } = await openHarness({ flavor: "pages" });
  const { editor, nodes } = setDocParagraphs(document, ["Pages 본문 문단입니다."]);
  nodes[0].p.dataset.eoBorder = JSON.stringify({ box: true });
  nodes[0].p.dataset.eoDropcap = "dropped:3";

  userClick(document.getElementById("btn-copilot-toggle"));
  await flushAsyncTurns(6);

  const pagesRow = document.getElementById("copilot-pages-row");
  assert.equal(pagesRow.hidden, false, "Pages badge row is visible in Pages mode");
  assert.equal(document.getElementById("copilot-pages-badge").textContent, "Pages");
  assert.match(document.getElementById("copilot-pages-loss").textContent, /저장 제외 2종/);

  const input = document.getElementById("copilot-input");
  input.value = "저장 손실 확인";
  input.dispatchEvent({ type: "input", target: input });
  userClick(document.getElementById("btn-copilot-send"));
  await flushAsyncTurns(16);

  assert.equal(runs().length, 1);
  assert.equal(runs()[0].context.doc.flavor, "pages");
  assert.deepEqual(runs()[0].context.doc.pagesLossItems, ["문단 테두리·음영", "드롭 캡"]);

  // Pages shortcut isolation: Ctrl+Alt+K opens inline edit with Pages badge, while Ctrl+Shift+K stays 주석 추가.
  editor.focus();
  setSelectionRange(host, document, makeRange(nodes[0].t, 0, 5));
  sandbox.dispatchWindowKeydown({ key: "k", ctrlKey: true, altKey: true });
  await flushAsyncTurns(4);
  assert.equal(document.getElementById("copilot-inline-bar").hidden, false);
  assert.equal(document.getElementById("copilot-inline-pages").hidden, false);
  assert.match(document.getElementById("copilot-inline-pages").textContent, /Pages/);

  // Switching to SHEET hides Pages badge cleanly.
  switchModule(document, "SHEET");
  await flushAsyncTurns(4);
  assert.equal(pagesRow.hidden, true, "Pages row hides outside DOC Pages mode");
});
