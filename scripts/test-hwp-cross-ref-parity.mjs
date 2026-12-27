// HWP 입력 ▸ 상호 참조 parity row: the pinned engine reads and saves CrossRef fields only and exposes no
// insertion API, the editor menu has no cross-reference command, and only bookmarks and outline items can be
// listed as targets (no picture/table/equation caption list). The row stays 없음 and records the evidence.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { checkParitySummary } from "./parity-summary-rule.mjs";
import { readText } from "./test-support/read-text.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readText(path.join(REPO, rel));

async function loadEngine() {
  globalThis.measureTextWidth = (_font, text) => text.length * 10;
  const mod = await import(pathToFileURL(path.join(REPO, "vendor/hwp2x-core/hwp2x.js")).href);
  mod.initSync({ module: fs.readFileSync(path.join(REPO, "vendor/hwp2x-core/hwp2x_bg.wasm")) });
  return mod;
}

test("hwp2x exposes field readers and outline list but no cross-reference insertion API", async () => {
  const dts = read("vendor/hwp2x-core/hwp2x.d.ts");
  const methods = [...new Set([...dts.matchAll(/^    ([A-Za-z0-9_]+)\(/gm)].map((match) => match[1]))];
  for (const name of ["readDocumentOutline", "fieldListJson", "insertDateField", "insertFileNameField"]) {
    assert.ok(methods.includes(name), `${name} is part of the public API`);
  }
  assert.deepEqual(
    methods.filter((name) => /^insert.*Field/.test(name)).sort((a, b) => a.localeCompare(b)),
    ["insertDateField", "insertDateFieldInCell", "insertFileNameField", "insertFileNameFieldInCell"],
  );
  assert.deepEqual(methods.filter((name) => /cross/i.test(name)), []);

  const engine = await loadEngine();
  const doc = engine.HwpDocument.createBlank();
  try {
    for (const name of ["readDocumentOutline", "fieldListJson", "insertDateField", "insertFileNameField"]) {
      assert.equal(typeof doc[name], "function", `${name} exists in the pinned engine`);
    }
    for (const name of ["insertCrossRefField", "insertCrossReference", "insertField", "insertFieldAt"]) {
      assert.equal(typeof doc[name], "undefined", `${name} must not exist in the pinned engine`);
    }
    assert.deepEqual(JSON.parse(doc.fieldListJson()), []);
    // An existing date code lists through fieldListJson; the engine only inserts date/file-name fields.
    assert.equal(JSON.parse(doc.insertDateField(0, 0, 0, "yyyy-MM-dd", "2026-12-23")).ok, true);
    assert.deepEqual(JSON.parse(doc.fieldListJson()), ["%dte"]);
  } finally {
    doc.free();
  }
});

test("the HWP editor input menu has no cross-reference item and registers no cross-reference command", () => {
  const html = read("apps/hwp-studio/index.html");
  const start = html.indexOf('data-menu="insert"');
  const end = html.indexOf('data-menu="format"');
  assert.ok(start >= 0 && end > start, "the 입력 menu block exists");
  const inputMenu = html.slice(start, end);
  assert.equal(/상호\s*참조|cross[-_ ]?ref/i.test(inputMenu), false, "no cross-reference item in the 입력 menu");
  assert.equal(/data-cmd="[^"]*cross[-_]?ref/i.test(inputMenu), false);
  assert.equal(inputMenu.includes('data-cmd="insert:bookmark"'), true, "the bookmark item is present as a target source");
  for (const rel of ["apps/hwp-studio/src/main.ts", "apps/hwp-studio/src/command/official-shortcuts.ts"]) {
    const text = read(rel);
    assert.equal(/cross[-_ ]?ref/i.test(text), false, `${rel} has no cross-reference command`);
  }
});

test("the parity row stays 없음 with source evidence and the summary remains consistent", () => {
  const markdown = read("docs/parity/hwp.md");
  const line = markdown.split(/\r?\n/).find((entry) => entry.startsWith("| 입력 | 상호 참조 |"));
  assert.ok(line, "the 입력 ▸ 상호 참조 row exists");
  const cells = line.slice(1, -1).split("|").map((cell) => cell.trim());
  assert.equal(cells.length, 6);
  assert.deepEqual(cells.slice(0, 4), ["입력", "상호 참조", "—", "없음"]);
  for (const token of [
    "PD-452",
    "apps/hwp-studio/index.html",
    "vendor/hwp2x-core/hwp2x.d.ts",
    "FieldType::CrossRef",
    "FIELD_CROSSREF",
    "%xrf",
    "CROSSREF",
    "insert_code_field_at",
    "FieldType::Date",
    "Path",
    "insertFieldInHf",
    "getBookmarks",
    "getOutlineNavigation",
    "getControls",
    "getObjects",
    "대체물 없이",
  ]) {
    assert.ok(cells.join(" | ").includes(token), `row names ${token}`);
  }
  assert.deepEqual(checkParitySummary(REPO), []);
});
