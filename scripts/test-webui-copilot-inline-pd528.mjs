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
      const cat = harness.sandbox.__CONSORSOFFICE_RIBBON_CATALOG__;
      const offline = harness.sandbox.__CONSORSOFFICE_CREATE_OFFLINE_RPC__({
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
    harness.host.__CONSORSOFFICE_PAGES_UI__?.sync?.("DOC");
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
  loadUiModule(fileURLToPath(new URL("../crates/consorsoffice-app/ui/copilot-mentions.js", import.meta.url)), env);
  const { findTriggerMatch } = env.__CONSORSOFFICE_COPILOT_MENTIONS__;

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

  // Ctrl+K still opens the hyperlink dialog (official reference shortcut preserved).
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

  // Moving caret away from `/요` closes stale slash menu so Enter does not misfire.
  nodes[0].t.data = "앞 /요";
  setSelectionRange(host, document, makeRange(nodes[0].t, 5, 5));
  editor.dispatchEvent({ type: "input", target: editor });
  assert.equal(slashMenu.hidden, false);
  setSelectionRange(host, document, makeRange(nodes[0].t, 1, 1));
  editor.dispatchEvent({ type: "keyup", key: "ArrowLeft", target: editor });
  assert.equal(slashMenu.hidden, true, "caret movement away from trigger closes slash menu");

  // Inline sibling boundary guard: `<strong>1</strong>/2` must NOT trigger slash menu.
  const fracP = document.createElement("p");
  const strong = document.createElement("strong");
  strong.textContent = "1";
  const fracTail = document.createTextNode("/2");
  fracP.appendChild(strong);
  fracP.appendChild(fracTail);
  editor.appendChild(fracP);
  setSelectionRange(host, document, makeRange(fracTail, 2, 2));
  editor.dispatchEvent({ type: "input", target: editor });
  assert.equal(slashMenu.hidden, true, "inline sibling fraction <strong>1</strong>/2 does not trigger slash menu");

  // Slash menu moves by keyboard through all candidates (plain / lists every command).
  nodes[0].t.data = "/";
  setSelectionRange(host, document, makeRange(nodes[0].t, 1, 1));
  editor.dispatchEvent({ type: "input", target: editor });
  await flushAsyncTurns(2);
  const allSlash = Array.from(slashMenu.querySelectorAll('[role="option"]'));
  assert.equal(allSlash.length, 9, "bare / lists every slash command");
  assert.equal(allSlash[0].dataset.slashId, "inline");
  editor.dispatchEvent({ type: "keydown", key: "ArrowDown", target: editor });
  assert.equal(slashMenu.querySelector('[aria-selected="true"]').dataset.slashId, "rewrite");
  editor.dispatchEvent({ type: "keydown", key: "End", target: editor });
  assert.equal(slashMenu.querySelector('[aria-selected="true"]').dataset.slashId, "continue");
  editor.dispatchEvent({ type: "keydown", key: "Home", target: editor });
  assert.equal(slashMenu.querySelector('[aria-selected="true"]').dataset.slashId, "inline");
  editor.dispatchEvent({ type: "keydown", key: "ArrowUp", target: editor });
  assert.equal(slashMenu.querySelector('[aria-selected="true"]').dataset.slashId, "continue");
  editor.dispatchEvent({ type: "keydown", key: "Escape", target: editor, preventDefault() {} });
  assert.equal(slashMenu.hidden, true);

  // Non-body subtree guard: typing `/` inside comments section must NOT trigger slash menu.
  const commentsSec = document.createElement("section");
  commentsSec.dataset.eoComments = "";
  const commentArt = document.createElement("article");
  const commentTxt = document.createTextNode("/요");
  commentArt.appendChild(commentTxt);
  commentsSec.appendChild(commentArt);
  editor.appendChild(commentsSec);
  setSelectionRange(host, document, makeRange(commentTxt, 2, 2));
  editor.dispatchEvent({ type: "input", target: editor });
  assert.equal(slashMenu.hidden, true, "comments section does not trigger slash menu");
});

test("composer and inline `/` slash menus filter, navigate by keyboard, and insert prompts without running", async () => {
  const { document, host, sandbox, userClick, runs } = await openHarness();
  const { editor, nodes } = setDocParagraphs(document, ["작성기 명령 검증 문단입니다."]);

  userClick(document.getElementById("btn-copilot-toggle"));
  await flushAsyncTurns(4);
  const input = document.getElementById("copilot-input");
  const menu = document.getElementById("copilot-composer-slash-menu");
  input.focus();
  input.value = "/";
  input.selectionStart = 1;
  input.selectionEnd = 1;
  input.dispatchEvent({ type: "input", target: input });
  await flushAsyncTurns(2);
  assert.equal(menu.hidden, false, "composer / opens the slash command listbox");
  const options = Array.from(menu.querySelectorAll('[role="option"]'));
  assert.equal(options.length, 9);
  assert.equal(options[0].getAttribute("aria-selected"), "true");
  assert.equal(input.getAttribute("aria-activedescendant"), options[0].id);
  input.dispatchEvent({ type: "keydown", key: "ArrowDown", target: input, preventDefault() {} });
  assert.equal(menu.querySelector('[aria-selected="true"]').dataset.slashId, "rewrite");
  assert.equal(input.getAttribute("aria-activedescendant"), menu.querySelector('[aria-selected="true"]').id);
  input.dispatchEvent({ type: "keydown", key: "End", target: input, preventDefault() {} });
  assert.equal(menu.querySelector('[aria-selected="true"]').dataset.slashId, "continue");
  input.dispatchEvent({ type: "keydown", key: "Home", target: input, preventDefault() {} });
  assert.equal(menu.querySelector('[aria-selected="true"]').dataset.slashId, "inline");
  input.dispatchEvent({ type: "keydown", key: "ArrowUp", target: input, preventDefault() {} });
  assert.equal(menu.querySelector('[aria-selected="true"]').dataset.slashId, "continue");
  input.dispatchEvent({ type: "keydown", key: "Escape", target: input, preventDefault() {} });
  assert.equal(menu.hidden, true);
  assert.equal(input.value, "/", "Escape keeps the typed trigger");

  // Filter, choose with Enter, preserve surrounding text and caret, and do not submit.
  input.value = "앞 /요 뒤";
  input.selectionStart = 4;
  input.selectionEnd = 4;
  input.dispatchEvent({ type: "input", target: input });
  await flushAsyncTurns(2);
  const filtered = Array.from(menu.querySelectorAll('[role="option"]'));
  assert.equal(filtered.length, 1, "filtered to 요약");
  assert.equal(filtered[0].dataset.slashId, "summarize");
  input.dispatchEvent({ type: "keydown", key: "Enter", target: input, preventDefault() {} });
  await flushAsyncTurns(4);
  assert.equal(menu.hidden, true);
  assert.equal(input.value, "앞 내용을 요약해 줘 뒤");
  assert.equal(input.selectionStart, 11, "caret stays after the inserted prompt");
  assert.equal(runs().length, 0, "inserting a slash command prompt never sends the turn");

  // URL-like input does not open the command menu.
  input.value = "https://example.com";
  input.selectionStart = input.value.length;
  input.dispatchEvent({ type: "input", target: input });
  await flushAsyncTurns(2);
  assert.equal(menu.hidden, true, "URL is not a slash command trigger");

  // The inline quick-edit input reuses the same menu on its own surface.
  editor.focus();
  setSelectionRange(host, document, makeRange(nodes[0].t, 0, 5));
  sandbox.dispatchWindowKeydown({ key: "k", ctrlKey: true, altKey: true });
  await flushAsyncTurns(4);
  const inlineInput = document.getElementById("copilot-inline-input");
  const inlineMenu = document.getElementById("copilot-inline-slash-menu");
  inlineInput.value = "/요";
  inlineInput.selectionStart = 2;
  inlineInput.selectionEnd = 2;
  inlineInput.dispatchEvent({ type: "input", target: inlineInput });
  await flushAsyncTurns(2);
  assert.equal(inlineMenu.hidden, false, "inline input / opens its slash menu");
  assert.equal(inlineMenu.querySelectorAll('[role="option"]').length, 1);
  inlineInput.dispatchEvent({ type: "keydown", key: "Enter", target: inlineInput, preventDefault() {} });
  await flushAsyncTurns(2);
  assert.equal(inlineMenu.hidden, true);
  assert.equal(inlineInput.value, "내용을 요약해 줘");
  assert.equal(document.getElementById("copilot-inline-bar").hidden, false, "inline bar stays open after command insertion");
  inlineInput.dispatchEvent({ type: "keydown", key: "Enter", target: inlineInput, preventDefault() {} });
  await flushAsyncTurns(16);
  assert.equal(runs().length, 1);
  assert.equal(runs()[0].prompt, "내용을 요약해 줘");
  assert.equal(runs()[0].mode, "edit");
});

test("@ context mentions attach document/selection/file context with fail-closed bounds", async () => {
  const { document, host, userClick, runs } = await openHarness();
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

  // Arrow keys, Home and End move the active candidate and keep aria-activedescendant in sync.
  const optIds = opts.map((o) => o.dataset.mentionOpt);
  assert.equal(optIds[0], "ctx:doc");
  assert.ok(optIds.includes("ctx:headings"), "includes ctx:headings");
  const lastOptId = optIds[optIds.length - 1];
  input.dispatchEvent({ type: "keydown", key: "ArrowDown", target: input, preventDefault() {} });
  assert.equal(mentionMenu.querySelector('[aria-selected="true"]').dataset.mentionOpt, optIds[1]);
  assert.equal(input.getAttribute("aria-activedescendant"), mentionMenu.querySelector('[aria-selected="true"]').id);
  input.dispatchEvent({ type: "keydown", key: "End", target: input, preventDefault() {} });
  assert.equal(mentionMenu.querySelector('[aria-selected="true"]').dataset.mentionOpt, lastOptId);
  input.dispatchEvent({ type: "keydown", key: "Home", target: input, preventDefault() {} });
  assert.equal(mentionMenu.querySelector('[aria-selected="true"]').dataset.mentionOpt, "ctx:doc");
  input.dispatchEvent({ type: "keydown", key: "ArrowUp", target: input, preventDefault() {} });
  assert.equal(mentionMenu.querySelector('[aria-selected="true"]').dataset.mentionOpt, lastOptId);
  input.dispatchEvent({ type: "keydown", key: "ArrowDown", target: input, preventDefault() {} });
  assert.equal(mentionMenu.querySelector('[aria-selected="true"]').dataset.mentionOpt, "ctx:doc");

  // Enter selects active option and does NOT prematurely submit the prompt.
  const notCancelled = input.dispatchEvent({ type: "keydown", key: "Enter", target: input });
  await flushAsyncTurns(4);
  assert.equal(notCancelled, false, "Enter on open mention menu calls preventDefault");
  assert.equal(mentionMenu.hidden, true);
  assert.equal(input.value, "", "@문서 trigger replaced");
  assert.equal(runs().length, 0, "Enter on open mention menu does not submit");

  const chipRow = document.getElementById("copilot-mention-row");
  assert.equal(chipRow.hidden, false);
  const chip = chipRow.querySelector(".eo-copilot-mention-chip");
  assert.ok(chip);
  assert.equal(chip.getAttribute("role"), "listitem", "mention chip carries role=listitem inside role=list");

  // Unsubmitted sidebar mentions must NOT leak into slash commands executed in the editor.
  const slashPara = editor.querySelector("p");
  const slashTxt = slashPara.firstChild;
  slashTxt.data = "본문 /요";
  setSelectionRange(host, document, makeRange(slashTxt, slashTxt.data.length, slashTxt.data.length));
  editor.dispatchEvent({ type: "input", target: editor });
  editor.dispatchEvent({ type: "keydown", key: "Enter", target: editor });
  await flushAsyncTurns(16);
  assert.equal(runs().length, 1);
  assert.equal(runs()[0].mentions, undefined, "slash command does not steal unsubmitted sidebar mentions");
  assert.equal(chipRow.querySelectorAll(".eo-copilot-mention-chip").length, 1, "sidebar mention chip stays intact");

  // Submit with attached mention and verify payload + chip clear + regenerate preservation.
  input.value = "핵심 요약";
  input.dispatchEvent({ type: "input", target: input });
  userClick(document.getElementById("btn-copilot-send"));
  await flushAsyncTurns(16);

  assert.equal(runs().length, 2);
  assert.equal(Array.isArray(runs()[1].mentions), true);
  assert.equal(runs()[1].mentions[0].kind, "doc");
  assert.match(runs()[1].mentions[0].content, /1분기 실적/);
  assert.equal(chipRow.hidden, true, "attached mentions clear after submit");

  const regenBtn = document.querySelector('#copilot-thread [data-copilot-action="regenerate"]');
  assert.ok(regenBtn, "regenerate button rendered on assistant turn");
  userClick(regenBtn);
  await flushAsyncTurns(16);
  assert.equal(runs().length, 3);
  assert.equal(Array.isArray(runs()[2].mentions), true, "regenerate preserves attached mentions");
  assert.equal(runs()[2].mentions[0].kind, "doc");

  // Fail-closed file validation unit checks.
  const env = {};
  loadUiModule(fileURLToPath(new URL("../crates/consorsoffice-app/ui/copilot-mentions.js", import.meta.url)), env);
  const { readTextFileBounded } = env.__CONSORSOFFICE_COPILOT_MENTIONS__;
  const okFile = await readTextFileBounded({ name: "memo.md", size: 12, text: async () => "메모 본문" });
  assert.equal(okFile.ok, true);
  assert.equal(okFile.mention.kind, "file");
  const noExt = await readTextFileBounded({ name: "secret_bin", size: 10, text: async () => "plain" });
  assert.equal(noExt.ok, false, "extensionless file rejected fail-closed");
  const bigFile = await readTextFileBounded({ name: "big.txt", size: 70_000, text: async () => "x" });
  assert.equal(bigFile.ok, false, ">64KB file rejected");
  const badExt = await readTextFileBounded({ name: "run.exe", size: 10, text: async () => "mz" });
  assert.equal(badExt.ok, false, "unsupported extension rejected");
  const nulFile = await readTextFileBounded({ name: "bin.txt", size: 10, text: async () => "ab\u0000cd" });
  assert.equal(nulFile.ok, false, "NUL byte binary rejected");
  const newlineLabel = await readTextFileBounded({ name: "a\nb.txt", size: 4, text: async () => "ok" });
  assert.equal(newlineLabel.ok, true);
  assert.equal(newlineLabel.mention.label, "a b.txt", "newline in filename normalized");
  assert.equal(bigFile.error, "64KB 이하의 파일만 첨부할 수 있습니다.");
});

test("@ mention keyboard selection attaches the chosen candidate in composer and inline bar", async () => {
  const { document, host, sandbox, userClick, runs } = await openHarness();
  const { editor, nodes } = setDocParagraphs(document, ["선택한 문장을 참고해 줘."]);
  const h1 = document.createElement("h1");
  h1.textContent = "개요 제목";
  editor.insertBefore(h1, editor.firstChild);

  userClick(document.getElementById("btn-copilot-toggle"));
  await flushAsyncTurns(4);
  const input = document.getElementById("copilot-input");
  const mentionMenu = document.getElementById("copilot-mention-menu");
  input.value = "@";
  input.selectionStart = 1;
  input.selectionEnd = 1;
  input.dispatchEvent({ type: "input", target: input });
  await flushAsyncTurns(2);
  assert.equal(mentionMenu.hidden, false);
  const options = Array.from(mentionMenu.querySelectorAll('[role="option"]'));
  const headingsIdx = options.findIndex((o) => o.dataset.mentionOpt === "ctx:headings");
  assert.ok(headingsIdx > 0, "heading candidate appears after document and selection");
  for (let i = 0; i < headingsIdx; i += 1) {
    input.dispatchEvent({ type: "keydown", key: "ArrowDown", target: input, preventDefault() {} });
  }
  assert.equal(mentionMenu.querySelector('[aria-selected="true"]').dataset.mentionOpt, "ctx:headings");
  input.dispatchEvent({ type: "keydown", key: "Enter", target: input, preventDefault() {} });
  await flushAsyncTurns(4);
  const chip = document.querySelector("#copilot-mention-row .eo-copilot-mention-chip");
  assert.ok(chip);
  assert.equal(chip.querySelector(".eo-copilot-mention-label").textContent, "@문서 개요");
  assert.equal(input.value, "");
  assert.equal(mentionMenu.hidden, true);
  assert.equal(runs().length, 0);
  userClick(chip.querySelector(".eo-copilot-mention-remove"));
  await flushAsyncTurns(2);
  assert.equal(document.querySelectorAll("#copilot-mention-row .eo-copilot-mention-chip").length, 0);
  userClick(document.getElementById("btn-copilot-close"));
  await flushAsyncTurns(2);

  editor.focus();
  setSelectionRange(host, document, makeRange(nodes[0].t, 0, 4));
  sandbox.dispatchWindowKeydown({ key: "k", ctrlKey: true, altKey: true });
  await flushAsyncTurns(4);
  const inlineInput = document.getElementById("copilot-inline-input");
  const inlineMenu = document.getElementById("copilot-inline-mention-menu");
  inlineInput.value = "@";
  inlineInput.selectionStart = 1;
  inlineInput.selectionEnd = 1;
  inlineInput.dispatchEvent({ type: "input", target: inlineInput });
  await flushAsyncTurns(2);
  assert.equal(inlineMenu.hidden, false, "inline input @ opens its mention menu");
  inlineInput.dispatchEvent({ type: "keydown", key: "ArrowDown", target: inlineInput, preventDefault() {} });
  assert.equal(inlineMenu.querySelector('[aria-selected="true"]').dataset.mentionOpt, "ctx:selection");
  inlineInput.dispatchEvent({ type: "keydown", key: "Enter", target: inlineInput, preventDefault() {} });
  await flushAsyncTurns(2);
  const inlineChip = document.querySelector("#copilot-inline-mentions .eo-copilot-mention-chip");
  assert.ok(inlineChip);
  assert.match(inlineChip.querySelector(".eo-copilot-mention-label").textContent, /^@선택/);
  assert.equal(inlineInput.value, "");
  inlineInput.value = "고쳐 줘";
  inlineInput.dispatchEvent({ type: "input", target: inlineInput });
  inlineInput.dispatchEvent({ type: "keydown", key: "Enter", target: inlineInput, preventDefault() {} });
  await flushAsyncTurns(16);
  assert.equal(runs().length, 1);
  assert.equal(runs()[0].mentions.length, 1);
  assert.equal(runs()[0].mentions[0].kind, "selection");
  assert.match(runs()[0].mentions[0].content, /선택한/);
});

test("Pages mode exposes flavor, save-loss items, and dedicated shortcuts without breaking ⇧⌘K comment", async () => {
  const { document, host, sandbox, userClick, runs } = await openHarness({ flavor: "pages" });
  const { editor, nodes } = setDocParagraphs(document, ["Pages 본문 문단입니다."]);
  nodes[0].p.dataset.eoBorder = JSON.stringify({ box: true });
  nodes[0].p.dataset.eoDropcap = "dropped:3";
  nodes[0].p.dataset.eoSectionBreak = "nextPage";
  const revIns = document.createElement("ins");
  revIns.dataset.eoRevId = "1";
  revIns.textContent = "추가";
  nodes[0].p.appendChild(revIns);
  const noteRef = document.createElement("sup");
  noteRef.className = "eo-note-ref";
  noteRef.dataset.eoNoteKind = "footnote";
  noteRef.dataset.eoNoteId = "1";
  nodes[0].p.appendChild(noteRef);
  const maskedImg = document.createElement("img");
  maskedImg.dataset.eoImageMask = "ellipse";
  maskedImg.dataset.eoObjLocked = "1";
  editor.appendChild(maskedImg);
  const chartFig = document.createElement("figure");
  chartFig.className = "eo-doc-chart";
  editor.appendChild(chartFig);
  const commentsSec = document.createElement("section");
  commentsSec.dataset.eoComments = "";
  const commentItem = document.createElement("article");
  commentItem.dataset.eoCommentId = "1";
  commentsSec.appendChild(commentItem);
  editor.appendChild(commentsSec);

  // Opening panel or calling pages-ui sync updates Pages badge immediately without needing extra clicks.
  userClick(document.getElementById("btn-copilot-toggle"));
  await flushAsyncTurns(6);

  const pagesRow = document.getElementById("copilot-pages-row");
  assert.equal(pagesRow.hidden, false, "Pages badge row is visible in Pages mode");
  assert.equal(document.getElementById("copilot-pages-badge").textContent, "Pages");
  assert.match(document.getElementById("copilot-pages-badge").title, /새 메모/);
  assert.match(document.getElementById("copilot-pages-badge").title, /인라인 편집/);
  assert.match(document.getElementById("copilot-pages-loss").textContent, /저장 제외 9종/);

  const input = document.getElementById("copilot-input");
  input.value = "저장 손실 확인";
  input.dispatchEvent({ type: "input", target: input });
  userClick(document.getElementById("btn-copilot-send"));
  await flushAsyncTurns(16);

  assert.equal(runs().length, 1);
  assert.equal(runs()[0].context.doc.flavor, "pages");
  assert.deepEqual(runs()[0].context.doc.pagesLossItems, [
    "구역 나누기",
    "문단 테두리·음영",
    "드롭 캡",
    "메모",
    "변경 내용 추적",
    "각주·미주",
    "도형 마스크",
    "개체 그룹·잠금",
    "차트",
  ]);

  // Toggling flavor via pages-ui sync updates Pages badge immediately without extra clicks.
  delete editor.dataset.eoDocFlavor;
  host.__CONSORSOFFICE_PAGES_UI__?.sync?.("DOC");
  assert.equal(pagesRow.hidden, true, "pages-ui sync hides Pages badge when flavor clears");
  editor.dataset.eoDocFlavor = "pages";
  host.__CONSORSOFFICE_PAGES_UI__?.sync?.("DOC");
  assert.equal(pagesRow.hidden, false, "pages-ui sync restores Pages badge immediately");

  // Pages shortcut isolation: Ctrl+Shift+K stays 주석 추가, while Ctrl+Alt+K opens inline edit with Pages badge.
  editor.focus();
  setSelectionRange(host, document, makeRange(nodes[0].t, 0, 5));
  const panelPressedBefore = document.getElementById("btn-copilot-toggle").getAttribute("aria-pressed");
  sandbox.dispatchWindowKeydown({ key: "k", ctrlKey: true, shiftKey: true });
  await flushAsyncTurns(10);
  assert.equal(document.getElementById("doc-comment-dialog").open, true, "Ctrl+Shift+K stays 주석 추가 in Pages");
  assert.equal(
    document.getElementById("btn-copilot-toggle").getAttribute("aria-pressed"),
    panelPressedBefore,
    "Ctrl+Shift+K does not toggle the Copilot panel in Pages",
  );
  document.getElementById("doc-comment-dialog").close();

  editor.focus();
  setSelectionRange(host, document, makeRange(nodes[0].t, 0, 5));
  sandbox.dispatchWindowKeydown({ key: "k", ctrlKey: true, altKey: true });
  await flushAsyncTurns(4);
  assert.equal(document.getElementById("copilot-inline-bar").hidden, false);
  const inlinePages = document.getElementById("copilot-inline-pages");
  assert.equal(inlinePages.hidden, false);
  assert.match(inlinePages.textContent, /Pages · 저장 제외 9종/);
  assert.match(inlinePages.title, /새 메모/);
  assert.match(inlinePages.title, /인라인 편집/);
  assert.match(inlinePages.title, /차트/);

  // Switching to SHEET hides Pages badge cleanly.
  switchModule(document, "SHEET");
  await flushAsyncTurns(4);
  assert.equal(pagesRow.hidden, true, "Pages row hides outside DOC Pages mode");
});

test("R2-P0-01: copilot typing avoids Pages DFS, BASE/BOARD full extract, and icon SVG churn", async () => {
  const { document, host, userClick } = await openHarness({ flavor: "pages" });
  const editor = document.getElementById("doc-editor");
  for (let i = 0; i < 40; i += 1) {
    const p = document.createElement("p");
    p.textContent = "문단 " + i;
    editor.appendChild(p);
  }

  // Open panel once; cache is populated on open.
  userClick(document.getElementById("btn-copilot-toggle"));
  await flushAsyncTurns(4);

  const input = document.getElementById("copilot-input");
  const sendBtn = document.getElementById("btn-copilot-send");
  const initialSvg = sendBtn.firstChild;

  // Count reads of editor.children during composer typing.
  let editorChildReads = 0;
  const protoDesc = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(editor), "children");
  Object.defineProperty(editor, "children", {
    configurable: true,
    get() {
      editorChildReads += 1;
      return protoDesc.get.call(this);
    },
  });

  for (let i = 0; i < 20; i += 1) {
    input.value = "질문 " + i;
    input.dispatchEvent({ type: "input", target: input, bubbles: true });
    document.dispatchEvent({ type: "input", target: input, bubbles: true });
    document.dispatchEvent({ type: "keyup", target: input, key: "a", bubbles: true });
  }
  assert.equal(editorChildReads, 0, "typing in copilot input (and bubbled doc events) must not walk #doc-editor");
  assert.equal(sendBtn.firstChild, initialSvg, "repeated setIcon with same name must reuse existing SVG");

  // Selection activity outside shell hits Pages loss cache until a doc mutation fires.
  document.dispatchEvent({ type: "click", target: editor, bubbles: true });
  assert.equal(editorChildReads, 0, "selection activity without doc mutation hits Pages loss cache");

  // Appending a loss element + firing eo-doc-mutated invalidates the cache.
  const chart = document.createElement("figure");
  chart.className = "eo-doc-chart";
  editor.appendChild(chart);
  document.dispatchEvent({ type: "eo-doc-mutated", target: editor });
  editorChildReads = 0;
  document.dispatchEvent({ type: "click", target: editor, bubbles: true });
  assert.ok(editorChildReads > 0, "doc mutation invalidates Pages loss cache");
  assert.match(document.getElementById("copilot-pages-loss").textContent, /차트/);

  // BASE/BOARD selection badge uses lightweight label instead of full extractCopilotContext.
  const baseHost = host.__CONSORSOFFICE_BASE_BOARD_HOST__;
  let fullExtracts = 0;
  const origExtract = baseHost.extractCopilotContext;
  baseHost.extractCopilotContext = function (...args) {
    fullExtracts += 1;
    return origExtract.apply(this, args);
  };
  await switchModule(document, "BASE");
  await flushAsyncTurns(4);
  fullExtracts = 0;
  for (let i = 0; i < 10; i += 1) {
    input.value = "b" + i;
    input.dispatchEvent({ type: "input", target: input, bubbles: true });
    input.dispatchEvent({ type: "keyup", target: input, key: "b", bubbles: true });
  }
  document.dispatchEvent({ type: "click", target: document.getElementById("editor-area"), bubbles: true });
  assert.equal(fullExtracts, 0, "BASE selection badge must not invoke full extractCopilotContext");
  assert.ok(document.getElementById("copilot-selection-label").textContent.length > 0);

  await switchModule(document, "BOARD");
  await flushAsyncTurns(4);
  fullExtracts = 0;
  document.dispatchEvent({ type: "click", target: document.getElementById("editor-area"), bubbles: true });
  assert.equal(fullExtracts, 0, "BOARD selection badge must not invoke full extractCopilotContext");
  assert.match(document.getElementById("copilot-selection-label").textContent, /요소 \d+개 · 연결선 \d+개/);

  // PAGES_LOSS_RULES entries are structured rule matchers with labels (no dead selector strings).
  const rules = host.__CONSORSOFFICE_COPILOT_INLINE__.PAGES_LOSS_RULES;
  assert.equal(rules.length, 14);
  for (const rule of rules) {
    assert.equal(typeof rule.label, "string");
    assert.equal(typeof rule.match, "function");
  }

  // Switching .pages -> non-Pages -> clean .pages must invalidate PAGES_LOSS_CACHE (no stale loss items).
  await switchModule(document, "DOC");
  await flushAsyncTurns(4);
  const inlineApi = host.__CONSORSOFFICE_COPILOT_INLINE__;
  editor.dataset.eoDocFlavor = "pages";
  editor.innerHTML = '<nav class="eo-doc-toc">목차</nav>';
  inlineApi.syncPagesBadge(document, "DOC", { force: true });
  assert.match(document.getElementById("copilot-pages-loss").textContent, /목차/);

  editor.dataset.eoDocFlavor = "";
  editor.innerHTML = "<p>clean</p>";
  inlineApi.syncPagesBadge(document, "DOC", { cached: true });

  editor.dataset.eoDocFlavor = "pages";
  inlineApi.syncPagesBadge(document, "DOC", { cached: true });
  assert.doesNotMatch(
    document.getElementById("copilot-pages-loss").textContent,
    /목차/,
    "re-entering .pages mode with a clean document must not show stale loss items from previous .pages doc",
  );

  // collectPagesLossItems returns a frozen array so callers cannot mutate PAGES_LOSS_CACHE.
  editor.innerHTML = '<nav class="eo-doc-toc">목차</nav>';
  const lossItems = inlineApi.collectPagesLossItems(document, { force: true });
  assert.equal(Object.isFrozen(lossItems), true, "cached Pages loss items array is frozen");
  assert.throws(() => { lossItems.push("poison"); }, TypeError);
});

test("R2-P0-01 + PD-534: reviewing typing keeps Presence stable and accept/undo/close refresh Pages loss cache", async () => {
  let replyIdx = 0;
  const { document, userClick } = await openHarness({
    flavor: "pages",
    run: () => {
      replyIdx += 1;
      if (replyIdx === 1) {
        return {
          status: "ok",
          mode: "edit",
          reply: "테두리를 제거하고 문단을 다듬었습니다.",
          operations: [{ op: "doc.replace_paragraphs", startIndex: 0, endIndex: 0, blocks: ["다듬은 문장입니다."] }],
          locations: [],
        };
      }
      return {
        status: "ok",
        mode: "edit",
        reply: "문단을 추가했습니다.",
        operations: [{ op: "doc.append", blocks: ["추가 초안입니다."] }],
        locations: [],
      };
    },
  });

  const editor = document.getElementById("doc-editor");
  editor.replaceChildren();
  const p = document.createElement("p");
  p.dataset.eoBorder = JSON.stringify({ box: true });
  p.textContent = "초안 문장입니다.";
  editor.appendChild(p);

  userClick(document.getElementById("btn-copilot-toggle"));
  await flushAsyncTurns(6);
  const pagesRow = document.getElementById("copilot-pages-row");
  const pagesLoss = document.getElementById("copilot-pages-loss");
  const pill = document.getElementById("eo-copilot-presence-pill");
  assert.equal(pagesRow.hidden, false);
  assert.match(pagesLoss.textContent, /저장 제외 1종: 문단 테두리·음영/);

  // Trigger a review proposal -> Presence enters reviewing state.
  const input = document.getElementById("copilot-input");
  const sendBtn = document.getElementById("btn-copilot-send");
  input.value = "문단을 평문으로 정리해 주세요";
  input.dispatchEvent({ type: "input", target: input, bubbles: true });
  userClick(sendBtn);
  await flushAsyncTurns(20);
  assert.equal(pill.hidden, false, "Presence pill visible during reviewing");
  assert.equal(pill.dataset.presenceState, "reviewing");

  // Rapid typing while reviewing must not walk #doc-editor, churn SVG, or clobber Presence state.
  let editorChildReads = 0;
  const protoDesc = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(editor), "children");
  Object.defineProperty(editor, "children", {
    configurable: true,
    get() {
      editorChildReads += 1;
      return protoDesc.get.call(this);
    },
  });
  const svgBeforeType = sendBtn.firstChild;
  for (let i = 0; i < 15; i += 1) {
    input.value = "후속 메모 " + i;
    input.dispatchEvent({ type: "input", target: input, bubbles: true });
    document.dispatchEvent({ type: "input", target: input, bubbles: true });
    document.dispatchEvent({ type: "keyup", target: input, key: "a", bubbles: true });
  }
  assert.equal(editorChildReads, 0, "typing while reviewing must not walk #doc-editor");
  assert.equal(sendBtn.firstChild, svgBeforeType, "send icon SVG must not churn during reviewing typing");
  assert.equal(pill.dataset.presenceState, "reviewing", "Presence stays in reviewing during composer typing");
  delete editor.children;

  // Accepting the edit removes data-eo-border -> Pages loss badge must immediately clear stale loss text.
  const acceptBtn = document.querySelector('#copilot-thread [data-copilot-action="accept"]');
  assert.ok(acceptBtn, "accept button present");
  userClick(acceptBtn);
  await flushAsyncTurns(20);
  assert.equal(pill.hidden, true, "Presence exits to idle after accept");
  assert.doesNotMatch(
    pagesLoss.textContent,
    /문단 테두리·음영/,
    "Pages loss badge must refresh immediately after Copilot accept removes a loss element",
  );

  // Clicking Undo restores the bordered paragraph -> Pages loss badge must immediately show it again.
  const undoBtn = document.querySelector('#copilot-thread [data-copilot-action="undo"]');
  assert.ok(undoBtn, "undo button present after accept");
  userClick(undoBtn);
  await flushAsyncTurns(20);
  assert.match(
    pagesLoss.textContent,
    /저장 제외 1종: 문단 테두리·음영/,
    "Pages loss badge must refresh immediately after Copilot undo restores a loss element",
  );

  // Draft append + Discard restores the pre-draft snapshot and immediately refreshes Pages loss badge.
  delete editor.firstChild.dataset.eoBorder;
  document.dispatchEvent({ type: "eo-doc-mutated", target: editor });
  input.value = "초안 문단을 덧붙여 주세요";
  input.dispatchEvent({ type: "input", target: input, bubbles: true });
  userClick(sendBtn);
  await flushAsyncTurns(20);
  const draftToc = document.createElement("nav");
  draftToc.className = "eo-doc-toc";
  draftToc.textContent = "임시 목차";
  (editor.children?.at?.(-1) || editor).appendChild(draftToc);
  document.dispatchEvent({ type: "eo-doc-mutated", target: editor });
  document.dispatchEvent({ type: "click", target: editor, bubbles: true });
  assert.match(pagesLoss.textContent, /목차/, "Pages loss badge reflects loss item present before discard");
  const discardBtn = document.querySelector('#copilot-thread [data-copilot-action="discard"]');
  assert.ok(discardBtn, "discard button present after draft append");
  userClick(discardBtn);
  await flushAsyncTurns(20);
  assert.doesNotMatch(
    pagesLoss.textContent,
    /목차/,
    "Pages loss badge refreshes immediately after discarding draft",
  );

  // Closing Copilot panel and switching module must hide #copilot-pages-row and invalidate cache.
  userClick(document.getElementById("btn-copilot-close"));
  await flushAsyncTurns(4);
  assert.equal(pagesRow.hidden, true, "closing Copilot panel hides #copilot-pages-row");
  await switchModule(document, "SHEET");
  await flushAsyncTurns(4);
  assert.equal(pagesRow.hidden, true, "switching to SHEET with panel closed keeps #copilot-pages-row hidden");
});

test("inline quick edit feeds the existing preview accept and reject flow", async () => {
  const { document, host, sandbox, userClick, runs } = await openHarness({
    run: () => ({
      status: "ok",
      mode: "edit",
      reply: "다듬었습니다.",
      operations: [{ op: "doc.replace_paragraphs", startIndex: 0, endIndex: 0, blocks: ["미리 보기 결과입니다."] }],
      locations: [],
    }),
  });
  const { editor, nodes } = setDocParagraphs(document, ["원래 문장입니다."]);
  const openAndSubmit = async (prompt) => {
    editor.focus();
    setSelectionRange(host, document, makeRange(nodes[0].t, 0, 4));
    await flushAsyncTurns(2);
    sandbox.dispatchWindowKeydown({ key: "k", ctrlKey: true, altKey: true });
    await flushAsyncTurns(4);
    assert.equal(document.getElementById("copilot-inline-bar").hidden, false);
    const input = document.getElementById("copilot-inline-input");
    input.value = prompt;
    input.dispatchEvent({ type: "input", target: input });
    input.dispatchEvent({ type: "keydown", key: "Enter", target: input, preventDefault() {} });
    await flushAsyncTurns(20);
  };

  await openAndSubmit("다듬어 줘");
  assert.equal(runs().length, 1);
  assert.equal(document.getElementById("copilot-panel").hidden, false, "panel opens for review");
  assert.match(editor.textContent, /원래 문장입니다\./, "preview waits before touching the document");
  const rejectBtn = document.querySelector('#copilot-thread [data-copilot-action="reject"]');
  assert.ok(rejectBtn, "pending preview offers reject");
  userClick(rejectBtn);
  await flushAsyncTurns(8);
  assert.match(editor.textContent, /원래 문장입니다\./, "reject keeps the original text");

  await openAndSubmit("더 다듬어 줘");
  assert.equal(runs().length, 2);
  const acceptBtn = document.querySelector('#copilot-thread [data-copilot-action="accept"]');
  assert.ok(acceptBtn, "pending preview offers accept");
  userClick(acceptBtn);
  await flushAsyncTurns(20);
  assert.match(editor.textContent, /미리 보기 결과입니다\./, "accept applies the previewed replacement");
});
