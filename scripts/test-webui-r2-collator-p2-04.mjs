import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createWorkspaceHarness, flushAsyncTurns } from "./webui-dom-harness.mjs";
import { studioItem, switchModule } from "./test-support/modules.mjs";
import { build, createSelection, rangeOf } from "./test-support/doc-run-harness.mjs";

const UI_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../crates/consorsoffice-app/ui");
const COLLATOR_MODULES = [
  "copilot-sheet-ops.js",
  "doc-notes-ui.js",
  "doc-table.js",
  "doc-word-fields.js",
  "home-screen.js",
  "ribbon-history.js",
  "sheet-pick-list.js",
  "sheet-pivot-chart-ui.js",
  "sheet-slicer.js",
  "workspace-recovery.js",
];

function watchTextContent(nodes) {
  const watched = new Set(nodes);
  let proto = Object.getPrototypeOf(nodes[0]);
  let desc = null;
  while (proto && !(desc = Object.getOwnPropertyDescriptor(proto, "textContent"))) proto = Object.getPrototypeOf(proto);
  assert.ok(desc?.get, "textContent accessor exists");
  let reads = 0;
  Object.defineProperty(proto, "textContent", {
    configurable: true,
    get() {
      if (watched.has(this)) reads += 1;
      return desc.get.call(this);
    },
    set(value) {
      desc.set.call(this, value);
    },
  });
  return {
    reads: () => reads,
    reset: () => {
      reads = 0;
    },
    restore: () => Object.defineProperty(proto, "textContent", desc),
  };
}

async function openDoc() {
  const selection = createSelection();
  const h = await createWorkspaceHarness({ selection });
  switchModule(h.document, "DOC");
  await flushAsyncTurns(10);
  return { ...h, selection, editor: h.document.getElementById("doc-editor") };
}

test("UI modules share module-level Intl.Collator instead of per-call localeCompare", () => {
  const offenders = fs
    .readdirSync(UI_DIR)
    .filter((name) => name.endsWith(".js"))
    .filter((name) => /\.localeCompare\s*\(/.test(fs.readFileSync(path.join(UI_DIR, name), "utf8")));
  assert.deepEqual(offenders, []);
  for (const name of COLLATOR_MODULES) {
    const source = fs.readFileSync(path.join(UI_DIR, name), "utf8");
    assert.match(source, /const (?:KO_)?COLLATOR = new Intl\.Collator\((?:["']ko["'])?\);/, name);
  }
});

test("DOC sort extracts paragraph and table keys once and keeps the sorted order", async () => {
  const h = await openDoc();
  const { document, editor, selection } = h;
  const values = ["아", "다", "라", "가", "나", "바", "마", "사"];

  editor.replaceChildren();
  const paragraphs = values.map((text) => build(document, editor, { tag: "p", children: [text] }));
  const firstText = paragraphs[0].childNodes[0];
  selection.addRange(rangeOf(firstText, 0, firstText, 0));
  const sortItem = studioItem(document, "data-sort");
  const paragraphWatch = watchTextContent(paragraphs);
  try {
    h.userClick(sortItem);
    await flushAsyncTurns(10);
    assert.equal(paragraphWatch.reads(), paragraphs.length);
    assert.deepEqual(Array.from(editor.querySelectorAll("p"), (p) => p.textContent), ["아", "사", "바", "마", "라", "다", "나", "가"]);
    paragraphWatch.reset();
    h.userClick(sortItem);
    await flushAsyncTurns(10);
    assert.equal(paragraphWatch.reads(), paragraphs.length);
    assert.deepEqual(Array.from(editor.querySelectorAll("p"), (p) => p.textContent), ["가", "나", "다", "라", "마", "바", "사", "아"]);
  } finally {
    paragraphWatch.restore();
  }

  editor.replaceChildren();
  const tableRows = values.map((text) => ({
    tag: "tr",
    children: [
      { tag: "td", children: [text] },
      { tag: "td", children: [`값 ${text}`] },
    ],
  }));
  const table = build(document, editor, { tag: "table", children: [{ tag: "tbody", children: tableRows }] });
  table.className = "doc-inline-table";
  const firstCell = table.querySelector("td");
  selection.removeAllRanges();
  selection.addRange(rangeOf(firstCell, 0, firstCell, 0));
  const firstCells = Array.from(table.querySelectorAll("tr"), (tr) => tr.children[0]);
  const tableWatch = watchTextContent(firstCells);
  try {
    h.userClick(sortItem);
    await flushAsyncTurns(10);
    assert.equal(tableWatch.reads(), firstCells.length);
    assert.deepEqual(Array.from(table.querySelectorAll("tr"), (tr) => tr.children[0].textContent), ["아", "사", "바", "마", "라", "다", "나", "가"]);
    tableWatch.reset();
    h.userClick(sortItem);
    await flushAsyncTurns(10);
    assert.equal(tableWatch.reads(), firstCells.length);
    assert.deepEqual(Array.from(table.querySelectorAll("tr"), (tr) => tr.children[0].textContent), ["가", "나", "다", "라", "마", "바", "사", "아"]);
  } finally {
    tableWatch.restore();
  }
});
