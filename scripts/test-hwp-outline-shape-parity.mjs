// HWP 서식 ▸ 개요 번호 사용자 정의 모양 parity row (PD-447, PD-1114): the pinned engine can create and update a 10-level
// numbering definition through setOutlineNumberingStyle, but exposes no API to delete a definition, read back its number
// formats, or set the per-level character shape, number width/alignment or body spacing. The editor now has the 사용자 정의
// dialog (10 levels, 번호 서식, 번호 넣기, 17 번호 모양, 새 번호 모양 추가, user-setting persistence) and 지우기 for the
// custom list; the unsupported official controls are left out and the row is 일부 with source evidence.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { stripTypeScriptTypes } from "node:module";
import { checkParitySummary } from "./parity-summary-rule.mjs";
import { readText } from "./test-support/read-text.mjs";

import { loadNativeHwpEngine } from "./test-support/native-hwp-client.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readText(path.join(REPO, rel));

function stripComments(source) {
  return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
}

async function loadTs(rel) {
  const file = path.join(REPO, rel);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "eo-hwp-outline-custom-"));
  const out = path.join(dir, path.basename(rel).replace(/\.ts$/, ".mjs"));
  const resolved = readText(file).replace(/from\s+['"](\.\.?\/[^'"]+\.ts)['"]/g, (_, spec) => `from ${JSON.stringify(pathToFileURL(path.resolve(path.dirname(file), spec)).href)}`);
  fs.writeFileSync(out, stripTypeScriptTypes(resolved));
  return import(pathToFileURL(out).href);
}

async function loadEngine() {
  return loadNativeHwpEngine();
}

test("hwp2x exposes setOutlineNumberingStyle but has no delete or per-level char-shape read-back API", async () => {
  const sessionRs = read("crates/consorsoffice-app/src/hwp_session.rs");
  const methods = [...new Set([...sessionRs.matchAll(/^\s*"([A-Za-z0-9_]+)"\s*=>/gm)].map((match) => match[1]))];
  assert.deepEqual(
    methods.filter((name) => /Numbering/.test(name)).sort((a, b) => a.localeCompare(b)),
    ["setOutlineNumberingStyle"],
  );
  assert.equal(methods.some((name) => /^(?:delete|remove).*Numbering/i.test(name)), false, "no numbering delete method");
  assert.equal(methods.some((name) => /^get.*NumberingCharShape/i.test(name)), false, "no numbering char shape getter");
  assert.equal(methods.some((name) => /^(?:update|delete|remove).*Outline/i.test(name)), false, "no outline numbering update or delete method");
  assert.match(sessionRs, /"setOutlineNumberingStyle"\s*=>/);

  const engine = await loadEngine();
  const doc = engine.HwpDocument.createBlank();
  try {
    assert.equal(typeof doc.setOutlineNumberingStyle, "function", "setOutlineNumberingStyle exists in the pinned engine");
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

    doc.executeCommandJson(JSON.stringify({ InsertText: { section: 0, paragraph: 0, char_offset: 0, text: "제목" } }));
    const paraRes = JSON.parse(doc.applyParaFormatJson(JSON.stringify({ section: 0, paragraph: 0, headingLevel: 1 })));
    assert.equal(paraRes.ok, true);
    const styleRes = JSON.parse(doc.setOutlineNumberingStyle(1, 1, JSON.stringify(["제^1장", "^2)", "^3.", "^4.", "^5.", "^6.", "^7."])));
    assert.equal(styleRes.ok, true);
  } finally {
    doc.free();
  }
});

test("the custom outline model has 10 levels, 17 number shapes, the ^: code for level 10 and validation", async () => {
  const model = await loadTs("apps/hwp-studio/src/command/outline-model.ts");
  assert.equal(model.OUTLINE_MAX_LEVELS, 10);
  assert.equal(model.OUTLINE_NUMBER_FORMATS.length, 17);
  assert.deepEqual(model.OUTLINE_NUMBER_FORMATS.map((item) => item.code), Array.from({ length: 17 }, (_, i) => i));
  assert.equal(model.OUTLINE_NUMBER_FORMATS[8].key, "hangul_syllable");
  assert.equal(model.OUTLINE_NUMBER_FORMATS[16].key, "hanja_gap_eul_hanja");
  assert.equal(model.outlineLevelCode(10), "^:");
  assert.equal(model.outlineLevelCode(1), "^1");
  assert.equal(model.engineLevelFormat("^1.^:"), "^1.^10");
  assert.equal(model.engineLevelFormat("^1.^2"), "^1.^2");

  const shape = model.defaultCustomShape();
  assert.equal(shape.levelFormats.length, 10);
  assert.equal(shape.levelFormats[9], "^:.");
  assert.equal(shape.numberFormats.length, 10);
  model.checkCustomShape(shape);
  assert.throws(() => model.checkCustomShape({ ...shape, levelFormats: [...shape.levelFormats, "^11"] }), /1개에서 10개/);
  assert.throws(() => model.checkCustomShape({ ...shape, levelFormats: [...shape.levelFormats.slice(0, 9), "a\u0001"] }), /번호 서식/);
  assert.throws(() => model.checkCustomShape({ ...shape, numberFormats: [99] }), /번호 모양/);
  assert.deepEqual(JSON.parse(model.numberingJson(shape, 1)).levelFormats[9], "^10.");

  const custom = { id: "custom-test", name: "내 모양", levelFormats: shape.levelFormats, numberFormats: shape.numberFormats };
  assert.equal(model.findOutlineShape("custom-test", [custom]).label, "내 모양");
  assert.equal(model.findOutlineShape("missing", [custom]), undefined);
});

test("the outline dialog and model implement the custom shape dialog without faking unsupported controls", () => {
  const outline = stripComments(read("apps/hwp-studio/src/command/outline.ts"));
  const model = stripComments(read("apps/hwp-studio/src/command/outline-model.ts"));
  assert.ok(outline.includes("class OutlineShapeDialog extends ModalDialog"));
  assert.ok(outline.includes("class OutlineCustomShapeDialog extends ModalDialog"));
  assert.ok(outline.includes("export const OUTLINE_SHAPE_COMMAND_ID = 'format:outline-shape';"));
  for (const text of ["사용자 정의", "지우기", "번호 서식", "번호 넣기", "번호 모양", "새 번호 모양 추가", "수준"]) {
    assert.ok(outline.includes(text), `outline.ts has ${text}`);
  }
  for (const unsupported of ["글자 모양", "번호 위치", "본문과의 배치", "setNumberingCharShape"]) {
    assert.equal(outline.includes(unsupported), false, `outline.ts leaves unsupported control out: ${unsupported}`);
  }
  const engineInterface = /export interface OutlineEngine \{([\s\S]*?)\n\}/.exec(model)?.[1] ?? "";
  assert.ok(engineInterface.length > 0, "OutlineEngine exists");
  for (const name of ["createNumbering", "setSectionDef", "splitSection", "getSectionCount"]) {
    assert.ok(engineInterface.includes(`${name}(`), `OutlineEngine still calls ${name}`);
  }
  for (const name of ["setNumberingCharShape", "updateNumbering", "deleteNumbering", "getNumberingList"]) {
    assert.equal(engineInterface.includes(name), false, `OutlineEngine does not call ${name}`);
  }
  assert.match(outline, /userSettings\.saveOutlineCustomShape/);
  assert.match(outline, /userSettings\.deleteOutlineCustomShape/);
  assert.match(model, /export const OUTLINE_MAX_LEVELS = 10;/);
  assert.match(model, /export const OUTLINE_NUMBER_FORMATS/);

  const settings = read("apps/hwp-studio/src/upstream/core/user-settings.ts");
  assert.match(settings, /getOutlineSettings\(\)/);
  assert.match(settings, /saveOutlineCustomShape\(/);
  assert.match(settings, /deleteOutlineCustomShape\(/);
  assert.match(settings, /normalizeOutlineSettings/);
});

test("a 10-level custom shape applies and roundtrips through the native engine", async () => {
  const model = await loadTs("apps/hwp-studio/src/command/outline-model.ts");
  const shape = { ...model.defaultCustomShape(), id: "custom-roundtrip", name: "열 수준" };
  const formats = shape.levelFormats.map((format, index) => ({
    format: model.engineLevelFormat(format),
    numFormat: model.OUTLINE_NUMBER_FORMATS[index].key,
  }));
  const engine = await loadEngine();
  const doc = engine.HwpDocument.createBlank();
  try {
    doc.executeCommandJson(JSON.stringify({ InsertText: { section: 0, paragraph: 0, char_offset: 0, text: "제목" } }));
    const res = JSON.parse(doc.setOutlineNumberingStyle(1, 1, JSON.stringify(formats)));
    assert.equal(res.ok, true);
    const hwp = doc.exportHwp();
    const reopened = new engine.HwpDocument(hwp);
    try {
      assert.ok(reopened.getDocumentInfo().length > 0);
      const again = JSON.parse(reopened.setOutlineNumberingStyle(1, 1, JSON.stringify(formats)));
      assert.equal(again.ok, true);
    } finally {
      reopened.free();
    }
  } finally {
    doc.free();
  }
});

test("the parity row is 일부 with source evidence and the summary remains consistent", () => {
  const markdown = read("docs/parity/hwp.md");
  const line = markdown.split(/\r?\n/).find((entry) => entry.startsWith("| 서식 | 개요 번호 사용자 정의 모양 |"));
  assert.ok(line, "the 서식 ▸ 개요 번호 사용자 정의 모양 row exists");
  const cells = line.slice(1, -1).split("|").map((cell) => cell.trim());
  assert.equal(cells.length, 6);
  assert.deepEqual(cells.slice(0, 4), ["서식", "개요 번호 사용자 정의 모양", "—", "일부"]);
  for (const token of [
    "PD-447",
    "PD-569",
    "PD-1114",
    "apps/hwp-studio/src/command/outline.ts",
    "apps/hwp-studio/src/command/outline-model.ts",
    "crates/consorsoffice-app/src/hwp_session.rs",
    "setOutlineNumberingStyle",
    "getNumberingList",
    "setNumbering",
    "setNumberingCharShape",
    "10수준",
    "17",
    "글자 모양",
    "번호 위치",
  ]) {
    assert.ok(cells.join(" | ").includes(token), `row names ${token}`);
  }
  assert.deepEqual(checkParitySummary(REPO), []);
});
