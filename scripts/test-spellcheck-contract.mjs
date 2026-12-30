import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { flushAsyncTurns } from "./webui-dom-harness.mjs";
import { createRunHarness, p } from "./test-support/doc-run-harness.mjs";
import { studioItem } from "./test-support/modules.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");

async function openProof(h) {
  h.host.__CONSORSOFFICE_COMMAND_REGISTRY__.run("doc.spell-check");
  await flushAsyncTurns(4);
  const dialog = h.document.getElementById("doc-proof-dialog");
  assert.equal(dialog?.open, true, "doc.spell-check opens the proof dialog");
  return dialog;
}

const summaryOf = (dialog) => dialog.querySelector("#doc-proof-summary").textContent;
const listOf = (dialog) => [...dialog.querySelectorAll("#doc-proof-list li")].map((li) => li.textContent);

test("spellcheck contract: offline rule table and command wiring", () => {
  const source = read("crates/consorsoffice-app/ui/doc-ribbon-identical.js");
  const block = /const SPELL_FIXES = Object\.freeze\(\[([\s\S]*?)\]\);/.exec(source)?.[1] ?? "";
  const pairs = [...block.matchAll(/\["([^"]*)",\s*"([^"]*)"\]/g)].map(([, from, to]) => ({ from, to }));
  assert.ok(pairs.length >= 6, "rule table has the published pairs");
  assert.equal(new Set(pairs.map(({ from }) => from)).size, pairs.length, "no duplicate rule source");
  assert.ok(pairs.every(({ from, to }) => from.length > 0 && from !== to), "no empty or no-op rule pair");
  for (const [from, to] of [
    ["안됩니다", "안 됩니다"], ["안되", "안 돼"], ["할수", "할 수"],
    ["될수", "될 수"], ["몇일", "며칠"], ["웬지", "왠지"],
  ]) {
    assert.ok(pairs.some((pair) => pair.from === from && pair.to === to), `rule ${from} -> ${to}`);
  }
  assert.match(source, /registry\?\.register\?\.\("doc\.spell-check",\s*\(\)\s*=>\s*openProofDialog\(\)/);
  assert.match(source, /SPACING_PATTERN/);
  assert.match(source, /spellReplacementAllowed/);

  const chrome = read("crates/consorsoffice-app/ui/ribbon-chrome.js");
  assert.equal((chrome.match(/"spell-check"/g) || []).length, 1, "DOC review is the only ribbon-chrome spell-check entry");
  assert.match(chrome, /cmd\("맞춤법 및\\n문법 검사", "spell-check", COMMAND\("doc\.spell-check"\)/);
  assert.match(chrome, /COMMAND\("sheet\.translate"\)/);
  assert.match(chrome, /COMMAND\("slide\.translate"\)/);
  assert.doesNotMatch(chrome, /sheet\.spell-check|slide\.spell-check/);

  assert.match(read("crates/consorsoffice-app/ui/ribbon-home.js"), /stripButton\("btn-doc-home-proof", "맞춤법 및 문법 검사", "spell-check", \(\) => host\.__CONSORSOFFICE_COMMAND_REGISTRY__\?\.run\?\.\("doc\.spell-check"\)\)/);
  assert.match(read("crates/consorsoffice-app/ui/pages-commands.js"), /pCmd\("맞춤법 및\\n문법 검사", "spell-check", pCommand\("doc\.spell-check"\)/);
  assert.doesNotMatch(read("crates/consorsoffice-app/ui/sheet-ribbon-identical.js"), /spell-check|doc\.spell-check/);
  assert.doesNotMatch(read("crates/consorsoffice-app/ui/slide-ribbon-identical.js"), /spell-check|doc\.spell-check/);
});

test("spellcheck contract: dictionary spellcheck stays out of scope and options stay separate", () => {
  const uiDir = path.join(ROOT, "crates/consorsoffice-app/ui");
  assert.deepEqual(fs.readdirSync(uiDir).filter((name) => /\.(?:dic|aff)$|spell/i.test(name)), [], "no dictionary or spellcheck module in UI");
  const html = read("crates/consorsoffice-app/ui/index.html");
  assert.match(html, /<article\b[^>]*\bid="doc-editor"[^>]*\bspellcheck="false"[^>]*>/s);
  const optionsSource = read("crates/consorsoffice-app/ui/doc-options.js");
  const acOptionIds = [...optionsSource.matchAll(/"(doc-opt-ac-[a-z-]+)"/g)].map(([, id]) => id);
  for (const id of ["doc-opt-ac-arrows", "doc-opt-ac-cap", "doc-opt-ac-quotes"]) {
    assert.ok(acOptionIds.includes(id), `auto-correct dialog keeps ${id}`);
  }
  assert.doesNotMatch(html, /doc-opt-(?:spell|dict)|사용자 사전/);
  assert.match(html, /Word에서 맞춤법 검사 및 문법 검사/);

  const options = read("crates/consorsoffice-app/ui/doc-options.js");
  assert.match(options, /STORAGE_KEY = "consorsoffice\.doc-options"/);
  assert.match(options, /autoCorrectQuotes: false/);
  assert.match(options, /autoCorrectArrows: false/);
  assert.match(options, /autoCorrectCap: false/);
  assert.doesNotMatch(options, /spell|dictionary|userDict/i);
});

test("spellcheck contract: rules fix errors once, preserve correct words, and undo in one step", async () => {
  const original = "안됩니다 몇일 할수 있다 될수 있다 웬지 안되요 안되서 그건 안되.";
  const h = await createRunHarness([p(original), p("문장  두개 the the .")]);
  const history = h.host.__CONSORSOFFICE_WORKSPACE_HISTORY__;
  const dialog = await openProof(h);
  assert.equal(summaryOf(dialog), "검사 항목 7개");
  const listed = listOf(dialog);
  for (const entry of ["안됩니다 / 안 됩니다", "안되 / 안 돼", "할수 / 할 수", "될수 / 될 수", "몇일 / 며칠", "웬지 / 왠지"]) {
    assert.ok(listed.includes(entry), `issue list shows ${entry}`);
  }
  assert.ok(listed.some((entry) => entry.startsWith("문장 부호·띄어쓰기:")));
  h.userClick(dialog.querySelector("#btn-doc-proof-apply"));
  await flushAsyncTurns(6);
  assert.equal(dialog.open, false);
  assert.equal(h.editor.textContent, "안 됩니다 며칠 할 수 있다 될 수 있다 왠지 안 돼요 안 돼서 그건 안 돼.문장 두개 the.");
  assert.deepEqual(history.sizes(), { undo: 1, redo: 0, bytes: history.sizes().bytes }, "one undo step");

  const reopened = await openProof(h);
  assert.equal(summaryOf(reopened), "문제가 발견되지 않았습니다.");
  assert.deepEqual(listOf(reopened), []);
  h.userClick(reopened.querySelector("[data-dialog-close]"));
  await flushAsyncTurns(4);

  h.userClick(studioItem(h.document, "studio-undo"));
  await flushAsyncTurns(8);
  assert.equal(h.editor.textContent, original + "문장  두개 the the .", "undo restores the original text");
});

test("spellcheck contract: correct Korean words, hidden nodes, and header/note regions stay untouched", async () => {
  const correct = "할수록 될수록 안되다 안되는 안되면 안되고 안되어";
  const h = await createRunHarness([p(correct)]);
  const hidden = h.document.createElement("p");
  hidden.hidden = true;
  hidden.appendChild(h.document.createTextNode("안됩니다"));
  h.editor.appendChild(hidden);
  for (const [tag, attr, text] of [
    ["footer", "", "몇일"],
    ["section", "data-eo-hf", "웬지"],
    ["section", "data-eo-notes", "할수"],
    ["section", "data-eo-comments", "될수"],
  ]) {
    const el = h.document.createElement(tag);
    if (attr) el.setAttribute(attr, "");
    el.appendChild(h.document.createTextNode(text));
    h.editor.appendChild(el);
  }
  const dialog = await openProof(h);
  assert.equal(summaryOf(dialog), "문제가 발견되지 않았습니다.");
  assert.deepEqual(listOf(dialog), []);
  const before = h.editor.textContent;
  h.userClick(dialog.querySelector("#btn-doc-proof-apply"));
  await flushAsyncTurns(4);
  assert.equal(h.editor.textContent, before);
});

test("spellcheck contract: policy, parity, and docs cross-references resolve", () => {
  const policy = read("docs/policy-decisions.md");
  for (const pd of ["PD-396", "PD-471", "PD-515", "PD-517", "PD-570"]) {
    assert.match(policy, new RegExp(`(?:^|\\n)## PD-${pd.slice(3)}\\b`), `${pd} decision heading exists`);
  }
  const parity = {
    "docs/parity/doc.md": ["맞춤법 및 문법 검사"],
    "docs/parity/sheet.md": ["맞춤법 검사"],
    "docs/parity/slide.md": ["맞춤법 검사"],
    "docs/parity/hwp.md": ["맞춤법 검사"],
    "docs/parity/pages.md": ["맞춤법"],
  };
  for (const [rel, needles] of Object.entries(parity)) {
    const text = read(rel);
    for (const needle of needles) {
      const row = text.split(/\r?\n/).find((line) => line.includes(needle) && line.includes("범위 밖"));
      assert.ok(row, `${rel} keeps ${needle} as 범위 밖`);
      assert.match(row, /PD-396/, `${rel} cites PD-396 for ${needle}`);
    }
  }
  const optionRow = read("docs/parity/doc.md").split(/\r?\n/).find((line) => line.includes("사전 기반 맞춤법 옵션") && line.includes("없음"));
  assert.ok(optionRow, "dictionary-based spelling options stay a missing row");
  assert.match(optionRow, /PD-471.*PD-570|PD-570.*PD-471/);
  const doc = read("docs/spellcheck.md");
  const development = read("docs/DEVELOPMENT.md");
  assert.match(development, /\[spellcheck\.md\]\(spellcheck\.md\)/);
  for (const token of ["PD-396", "PD-471", "PD-515", "PD-517", "PD-570", "scripts/test-spellcheck-contract.mjs"]) {
    assert.ok(doc.includes(token), `spellcheck.md references ${token}`);
  }
  const paths = new Set([...doc.matchAll(/`((?:crates|docs|scripts)\/[^`\s]+)`/g)].map(([, rel]) => rel));
  assert.ok(paths.size > 0, "spellcheck.md cites repository paths");
  for (const rel of paths) assert.equal(fs.existsSync(path.join(ROOT, rel)), true, `cited path exists: ${rel}`);
  for (const pd of new Set([...doc.matchAll(/PD-(\d+)/g)].map((m) => m[0]))) {
    assert.match(policy, new RegExp(`(?:^|\\n)## PD-${pd.slice(3)}\\b`), `cited ${pd} exists in policy decisions`);
  }
});
