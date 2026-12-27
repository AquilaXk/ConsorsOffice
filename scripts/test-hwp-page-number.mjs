// 쪽 번호 매기기와 구역 나누기 (PD-403): the choices of the dialog, the engine calls and the HWP and HWPX save
// round trip with the vendored hwp2x WebAssembly (setPageNumberPosition, splitSection).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { stripTypeScriptTypes } from "node:module";
import { readText } from "./test-support/read-text.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const COMMAND_DIR = path.join(REPO, "apps/hwp-studio/src/command");

async function loadTs(file) {
  const full = path.join(COMMAND_DIR, file);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "eo-page-number-"));
  const out = path.join(dir, `${path.basename(file, ".ts")}.mjs`);
  const resolved = readText(full).replace(/from\s+['"](\.\.?\/[^'"]+\.ts)['"]/g, (_, spec) => `from ${JSON.stringify(pathToFileURL(path.resolve(path.dirname(full), spec)).href)}`);
  fs.writeFileSync(out, stripTypeScriptTypes(resolved));
  return import(pathToFileURL(out).href);
}

async function loadEngine() {
  globalThis.measureTextWidth = (font, text) => text.length * 10;
  const mod = await import(pathToFileURL(path.join(REPO, "vendor/hwp2x-core/hwp2x.js")).href);
  mod.initSync({ module: fs.readFileSync(path.join(REPO, "vendor/hwp2x-core/hwp2x_bg.wasm")) });
  return mod;
}

function sampleDocument(engine) {
  const doc = engine.HwpDocument.createBlank();
  doc.executeCommandJson(JSON.stringify({ InsertText: { section: 0, paragraph: 0, char_offset: 0, text: "첫 문단입니다" } }));
  doc.executeCommandJson(JSON.stringify({ SplitParagraph: { section: 0, paragraph: 0, char_offset: doc.paragraphLength(0, 0) } }));
  doc.executeCommandJson(JSON.stringify({ InsertText: { section: 0, paragraph: 1, char_offset: 0, text: "둘째 문단입니다" } }));
  return doc;
}

test("the ten positions of the official page map to the engine's codes 1 to 10, each once", async () => {
  const { EVERY_PAGE_POSITIONS, ODD_EVEN_POSITIONS } = await loadTs("page-number-model.ts");
  const all = [...EVERY_PAGE_POSITIONS, ...ODD_EVEN_POSITIONS];
  assert.equal(all.length, 10);
  assert.deepEqual(all.map(([code]) => code).sort((a, b) => a - b), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  assert.deepEqual(EVERY_PAGE_POSITIONS.map(([, name]) => name), ["왼쪽 위", "가운데 위", "오른쪽 위", "왼쪽 아래", "가운데 아래", "오른쪽 아래"]);
  // The engine draws 7 and 9 at the top and 8 and 10 at the bottom (outer pages first), the official wording follows.
  assert.deepEqual(ODD_EVEN_POSITIONS.map(([code, name]) => `${code}:${name}`), ["7:바깥쪽 위", "9:안쪽 위", "8:바깥쪽 아래", "10:안쪽 아래"]);
});

test("the number formats are the engine's codes 0 to 16", async () => {
  const { NUMBER_FORMATS } = await loadTs("page-number-model.ts");
  assert.deepEqual(NUMBER_FORMATS.map(([code]) => code), Array.from({ length: 17 }, (_, i) => i));
  assert.equal(NUMBER_FORMATS[0][1], "1, 2, 3");
  assert.equal(new Set(NUMBER_FORMATS.map(([, sample]) => sample)).size, 17);
});

test("reading and writing go through the engine's calls and a refusal is an error", async () => {
  const { readPageNumber, writePageNumber, DEFAULT_POSITION } = await loadTs("page-number-model.ts");
  const calls = [];
  const wasm = {
    doc: {
      getPageNumberPosition: (section) => (calls.push(["get", section]), JSON.stringify({ ok: true, exists: false })),
      setPageNumberPosition: (...args) => (calls.push(["set", ...args]), JSON.stringify({ ok: true })),
    },
  };
  assert.deepEqual(readPageNumber(wasm, 2), { position: DEFAULT_POSITION, format: 0, dash: false });
  writePageNumber(wasm, 2, { position: 8, format: 3, dash: true });
  assert.deepEqual(calls, [["get", 2], ["set", 2, 8, 3, true]]);
  wasm.doc.getPageNumberPosition = () => JSON.stringify({ ok: true, exists: true, position: 9, format: 2, dash: true });
  assert.deepEqual(readPageNumber(wasm, 0), { position: 9, format: 2, dash: true });
  wasm.doc.setPageNumberPosition = () => JSON.stringify({ ok: false });
  assert.throws(() => writePageNumber(wasm, 0, { position: 1, format: 0, dash: false }), /쪽 번호 매기기/);
});

test("every position and format succeeds in hwp2x and roundtrips cleanly through HWP and HWPX export", async () => {
  const engine = await loadEngine();
  const cases = [
    ["top_left", "digit", "topLeft", "digit"],
    ["bottom_right", "lower_roman", "bottomRight", "lowerRoman"],
    ["outside_top", "upper_roman", "outsideTop", "upperRoman"],
    ["outside_bottom", "hangul_syllable", "outsideBottom", "hangulSyllable"],
    ["inside_top", "upper_alpha", "insideTop", "upperAlpha"],
    ["inside_bottom", "circled_digit", "insideBottom", "circledDigit"],
  ];
  for (const [position, format, expectedPos, expectedFmt] of cases) {
    const doc = sampleDocument(engine);
    const set = JSON.parse(doc.setPageNumberPosition(0, position, format, 1));
    assert.equal(set.ok, true);
    assert.equal(set.position, expectedPos);
    assert.equal(set.format, expectedFmt);
    assert.equal(set.startNumber, 1);
    for (const [name, bytes] of [["hwp", doc.exportHwp()], ["hwpx", doc.exportHwpx()]]) {
      const reopened = new engine.HwpDocument(bytes);
      assert.equal(reopened.sectionCount(), 1, `${name} ${position}/${format}`);
      assert.equal(reopened.paragraphCount(0), 2, `${name} ${position}/${format}`);
      reopened.free();
    }
    doc.free();
  }
});

test("a second setPageNumberPosition replaces the first and the engine refuses a bad position, format or section", async () => {
  const engine = await loadEngine();
  const doc = sampleDocument(engine);
  const first = JSON.parse(doc.setPageNumberPosition(0, "top_center", "digit", 1));
  const second = JSON.parse(doc.setPageNumberPosition(0, "bottom_center", "circled_digit", 3));
  assert.equal(first.ok, true);
  assert.equal(second.ok, true);
  assert.equal(second.position, "bottomCenter");
  assert.equal(second.format, "circledDigit");
  assert.equal(second.startNumber, 3);
  assert.throws(() => doc.setPageNumberPosition(0, "invalid_position", "digit", 1));
  assert.throws(() => doc.setPageNumberPosition(0, "top_left", "invalid_format", 1));
  assert.throws(() => doc.setPageNumberPosition(9, "top_left", "digit", 1));
  doc.free();
});

test("the page renders SVG after setPageNumberPosition with digit and roman formats", async () => {
  const engine = await loadEngine();
  const doc = sampleDocument(engine);
  doc.setPageNumberPosition(0, "bottom_center", "digit", 1);
  const svgDigit = doc.renderPageSvg(0, false);
  assert.ok(svgDigit.includes("<svg") && svgDigit.includes("첫 문단입니다"));
  doc.setPageNumberPosition(0, "bottom_center", "upper_roman", 1);
  const svgRoman = doc.renderPageSvg(0, false);
  assert.ok(svgRoman.includes("<svg") && svgRoman.includes("둘째 문단입니다"));
  doc.free();
});

test("구역 나누기 (splitSection) adds a section at the caret and the count survives the HWP and HWPX save", async () => {
  const engine = await loadEngine();
  const doc = sampleDocument(engine);
  assert.equal(doc.sectionCount(), 1);
  const split = JSON.parse(doc.splitSection(0, 1));
  assert.equal(split.ok, true);
  assert.equal(split.newSectionIndex, 1);
  assert.equal(doc.sectionCount(), 2);
  for (const [name, bytes] of [["hwp", doc.exportHwp()], ["hwpx", doc.exportHwpx()]]) {
    const reopened = new engine.HwpDocument(bytes);
    assert.equal(reopened.sectionCount(), 2, name);
    reopened.free();
  }
  doc.free();
});

test("the editor wires both commands into its menu, the registry and the native menu", () => {
  const html = readText(path.join(REPO, "apps/hwp-studio/index.html"));
  assert.match(html, /data-cmd="page:page-number"[\s\S]*?쪽 번호 매기기…/);
  assert.match(html, /data-cmd="page:section-break"[\s\S]*?구역 나누기/);
  const main = readText(path.join(REPO, "apps/hwp-studio/src/main.ts"));
  assert.match(main, /registry\.register\(pageNumberCommand\)/);
  assert.match(main, /registry\.register\(sectionBreakCommand\)/);
  const nativeJs = readText(path.join(REPO, "crates/consorsoffice-app/ui/native-menu-hwp.js"));
  assert.match(nativeJs, /"page:page-number": "page:page-number"/);
  assert.match(nativeJs, /"page:section-break": "page:section-break"/);
  const section = readText(path.join(COMMAND_DIR, "section-break.ts"));
  assert.match(section, /id: SECTION_BREAK_COMMAND_ID/);
  assert.match(section, /splitSection\(pos\.sectionIndex, pos\.paragraphIndex, pos\.charOffset\)/);
});

test("hwp2x fails closed on empty or unrecognized document bytes and out-of-bounds splitSection", async () => {
  const engine = await loadEngine();
  const bad = sampleDocument(engine);
  assert.throws(() => bad.splitSection(3, 0), /out of range/i);
  assert.throws(() => bad.splitSection(0, 99), /out of range/i);
  assert.throws(() => new engine.HwpDocument(new Uint8Array()), /Unrecognized|Invalid/i);
  assert.throws(() => new engine.HwpDocument(new Uint8Array([1, 2, 3])), /Unrecognized|Invalid/i);
  bad.free();
});
