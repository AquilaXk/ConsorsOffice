// HWP 서식 ▸ 개요 번호 사용자 정의 모양 parity row: the pinned engine can create and update a numbering definition
// and set a per-level numbering char shape, but exposes no API to delete a definition or read back its number
// formats and level char shapes. The editor has no 사용자 정의 button, erase icon or character-shape dialog wired to the
// outline dialog. The row stays 없음 and records the source evidence without faking the feature.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { checkParitySummary } from "./parity-summary-rule.mjs";
import { readText } from "./test-support/read-text.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readText(path.join(REPO, rel));

/** Source without line or block comments, so a comment saying a feature is absent does not count as code. */
function stripComments(source) {
  return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
}

async function loadEngine() {
  globalThis.measureTextWidth = (_font, text) => text.length * 10;
  const mod = await import(pathToFileURL(path.join(REPO, "vendor/rhwp-core/rhwp.js")).href);
  mod.initSync({ module: fs.readFileSync(path.join(REPO, "vendor/rhwp-core/rhwp_bg.wasm")) });
  return mod;
}

test("rhwp creates, updates and styles numbering definitions but has no delete or read-back API", async () => {
  const dts = read("vendor/rhwp-core/rhwp.d.ts");
  const methods = [...new Set([...dts.matchAll(/^    ([A-Za-z0-9_]+)\(/gm)].map((match) => match[1]))];
  assert.deepEqual(
    methods.filter((name) => /Numbering/.test(name)).sort((a, b) => a.localeCompare(b)),
    [
      "createNumbering",
      "ensureDefaultNumbering",
      "getNumberingList",
      "setNumbering",
      "setNumberingCharShape",
      "setNumberingRestart",
    ],
  );
  assert.equal(methods.some((name) => /^(?:delete|remove).*Numbering/i.test(name)), false, "no numbering delete method");
  assert.equal(methods.some((name) => /^get.*NumberingCharShape/i.test(name)), false, "no numbering char shape getter");
  assert.equal(methods.some((name) => /^(?:update|delete|remove).*Outline/i.test(name)), false, "no outline numbering update or delete method");
  assert.match(dts, /getNumberingList\(\): string;/);
  assert.match(dts, /setNumbering\(numbering_id: number, json: string\): number;/);
  assert.match(dts, /setNumberingCharShape\(numbering_id: number, level: number, json\?: string \| null\): number;/);

  const engine = await loadEngine();
  const doc = engine.HwpDocument.createEmpty();
  doc.createBlankDocument();
  try {
    for (const name of ["createNumbering", "getNumberingList", "setNumbering", "setNumberingCharShape"]) {
      assert.equal(typeof doc[name], "function", `${name} exists in the pinned engine`);
    }
    for (const name of [
      "updateNumbering",
      "deleteNumbering",
      "removeNumbering",
      "getNumberingCharShape",
      "updateOutlineNumbering",
      "deleteOutlineNumbering",
    ]) {
      assert.equal(typeof doc[name], "undefined", `${name} must not exist in the pinned engine`);
    }

    doc.insertText(0, 0, 0, "제목");
    doc.applyParaFormat(0, 0, JSON.stringify({ headType: "Outline", paraLevel: 0 }));
    const id = doc.createNumbering(JSON.stringify({
      levelFormats: ["제^1장", "^2)", "^3.", "^4.", "^5.", "^6.", "^7."],
      numberFormats: [0, 8, 1, 0, 0, 0, 0],
      startNumber: 1,
    }));
    assert.ok(id > 0, "a custom number format can be created");
    const charShapeId = doc.setNumberingCharShape(id, 0, JSON.stringify({ fontSize: 2000, bold: true }));
    assert.ok(charShapeId > 0, "a per-level numbering char shape can be set");
    assert.equal(doc.setSectionDef(0, JSON.stringify({ outlineNumberingId: id })).includes('"ok":true'), true);

    const entry = JSON.parse(doc.getNumberingList()).find((item) => item.id === id);
    assert.ok(entry, "the created numbering is listed");
    const keys = (item) => Object.keys(item).sort((a, b) => a.localeCompare(b));
    assert.deepEqual(keys(entry), ["id", "levelFormats", "startNumber"], "the list exposes neither numberFormats nor the level char shape");
    assert.deepEqual(entry.levelFormats.slice(0, 3), ["제^1장", "^2)", "^3."]);
    // The setter persists, but without a read-back or update/delete path the dialog cannot restore, edit or erase a custom shape.
    const reopened = new engine.HwpDocument(doc.exportHwp());
    const reopenedEntry = JSON.parse(reopened.getNumberingList()).find((item) => item.id === id);
    assert.deepEqual(keys(reopenedEntry), ["id", "levelFormats", "startNumber"]);
    assert.equal(typeof reopened.updateNumbering, "undefined");
    assert.equal(typeof reopened.deleteNumbering, "undefined");
    reopened.free();
  } finally {
    doc.free();
  }
});

test("the HWP editor outline dialog and model have no custom shape button, erase icon or per-level char shape", () => {
  const outline = stripComments(read("apps/hwp-studio/src/command/outline.ts"));
  const model = stripComments(read("apps/hwp-studio/src/command/outline-model.ts"));
  assert.ok(outline.includes("class OutlineShapeDialog extends ModalDialog"));
  assert.ok(outline.includes("export const OUTLINE_SHAPE_COMMAND_ID = 'format:outline-shape';"));
  for (const text of ["사용자 정의", "지우기", "글자 모양", "setNumberingCharShape", "numberFormats"]) {
    assert.equal(outline.includes(text), false, `outline.ts has no ${text}`);
  }
  const engineInterface = /export interface OutlineEngine \{([\s\S]*?)\n\}/.exec(model)?.[1] ?? "";
  assert.ok(engineInterface.length > 0, "OutlineEngine exists");
  for (const name of ["createNumbering", "setSectionDef", "splitSection", "getSectionCount"]) {
    assert.ok(engineInterface.includes(`${name}(`), `OutlineEngine still calls ${name}`);
  }
  for (const name of ["setNumberingCharShape", "updateNumbering", "deleteNumbering", "getNumberingList"]) {
    assert.equal(engineInterface.includes(name), false, `OutlineEngine does not call ${name}`);
  }
  assert.equal(/setNumberingCharShape|updateNumbering|deleteNumbering/.test(outline + model), false);

  const html = read("apps/hwp-studio/index.html");
  assert.match(html, /<div class="md-item disabled" data-cmd="format:char-shape">/);
  assert.equal(/개요 번호 사용자 정의 모양/.test(html), false, "the outline menu has no separate custom shape item");
  const main = stripComments(read("apps/hwp-studio/src/main.ts"));
  assert.ok(main.includes("outlineShapeCommand"));
  assert.equal(main.includes("format:char-shape"), false, "the editor does not register a character shape command");
  for (const rel of [
    "crates/consorsoffice-desktop/src/native_menu/items_hwp.rs",
    "crates/consorsoffice-desktop/src/native_menu/layout/hwp.rs",
    "crates/consorsoffice-app/ui/native-menu-hwp.js",
  ]) {
    assert.equal(/outline[-_]custom|outline.*char[-_]shape|개요 번호 사용자 정의/i.test(read(rel)), false, `${rel} has no custom outline shape entry`);
  }
});

test("the parity row stays 없음 with source evidence and the summary remains consistent", () => {
  const markdown = read("docs/parity/hwp.md");
  const line = markdown.split(/\r?\n/).find((entry) => entry.startsWith("| 서식 | 개요 번호 사용자 정의 모양 |"));
  assert.ok(line, "the 서식 ▸ 개요 번호 사용자 정의 모양 row exists");
  const cells = line.slice(1, -1).split("|").map((cell) => cell.trim());
  assert.equal(cells.length, 6);
  assert.deepEqual(cells.slice(0, 4), ["서식", "개요 번호 사용자 정의 모양", "—", "없음"]);
  for (const token of [
    "PD-447",
    "PD-569",
    "apps/hwp-studio/src/command/outline.ts",
    "apps/hwp-studio/src/command/outline-model.ts",
    "apps/hwp-studio/index.html",
    "apps/hwp-studio/src/main.ts",
    "vendor/rhwp-core/rhwp.d.ts",
    "createNumbering",
    "getNumberingList",
    "setNumbering",
    "setNumberingCharShape",
    "updateNumbering",
    "deleteNumbering",
    "numberFormats",
    "format:char-shape",
    "대체물",
  ]) {
    assert.ok(cells.join(" | ").includes(token), `row names ${token}`);
  }
  assert.deepEqual(checkParitySummary(REPO), []);
});
