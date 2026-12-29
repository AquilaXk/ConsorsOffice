// 한글 창 묶음 3 (PD-459): 글자 겹치기 크기 50~150%, 날짜/시간 형식 공식 한국 목록 15개, 다단 설정 나누기, 글머리표 적용/해제,
// 문서 암호 변경 및 해제. 모델과 편집기 명령은 소스 그대로 불러오고, 엔진은 네이티브 Rust hwp2x 세션 IPC(hwp_session)를 쓴다.
// 저장은 HWP 5.0 OLE2와 HWPX(KS X 6101)로 하고 다시 열어 비교한다. 시험은 결정적 지표(글, 개수, 모양 값)만 단언한다.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { fileURLToPath, pathToFileURL } from "node:url";
import { stripTypeScriptTypes } from "node:module";
import { readText } from "./test-support/read-text.mjs";
import { loadNativeHwpEngine } from "./test-support/native-hwp-client.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const COMMAND = "apps/hwp-studio/src/command";

async function loadTs(rel) {
  const file = path.join(REPO, rel);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "eo-pd459-"));
  const out = path.join(dir, path.basename(rel).replace(/\.ts$/, ".mjs"));
  const resolved = readText(file).replace(/from\s+['"](\.\.?\/[^'"]+\.ts)['"]/g, (_, spec) => `from ${JSON.stringify(pathToFileURL(path.resolve(path.dirname(file), spec)).href)}`);
  fs.writeFileSync(out, stripTypeScriptTypes(resolved));
  return import(pathToFileURL(out).href);
}

async function loadEngine() {
  return loadNativeHwpEngine();
}

const formats = (doc) => [["hwp", doc.exportHwp()], ["hwpx", doc.exportHwpx()]];
const paragraphsDocument = (engine, texts) => {
  const doc = engine.HwpDocument.createBlank();
  texts.forEach((text, index) => {
    doc.executeCommandJson(JSON.stringify({ InsertText: { section: 0, paragraph: index, char_offset: 0, text } }));
    if (index + 1 < texts.length) {
      doc.executeCommandJson(JSON.stringify({ SplitParagraph: { section: 0, paragraph: index, char_offset: [...text].length } }));
    }
  });
  return doc;
};
const bodyTexts = (doc) => Array.from({ length: doc.paragraphCount(0) }, (_, i) => doc.getTextRange(0, i, 0, 80));

// ─── 글자 겹치기 크기 50%~150% ──────────────────────────────────────────────────────────────

test("the overlap sizes are the official 50% to 150%: five steps below and five above 100%", async () => {
  const { OVERLAP_SIZE_PERCENTS, overlapJson } = await loadTs(`${COMMAND}/overlap-model.ts`);
  assert.deepEqual(OVERLAP_SIZE_PERCENTS, [50, 60, 70, 80, 90, 100, 110, 120, 130, 140, 150]);
  const base = { text: "12", kind: "shape", shape: 1, overlapInside: false };
  assert.equal(JSON.parse(overlapJson({ ...base, sizePercent: 150 })).innerSize, 5);
  assert.equal(JSON.parse(overlapJson({ ...base, sizePercent: 50 })).innerSize, -5);
  assert.throws(() => overlapJson({ ...base, sizePercent: 160 }), /크기/);
  assert.throws(() => overlapJson({ ...base, sizePercent: 40 }), /크기/);
});

test("the engine takes the overlap size up to +5 steps, refuses more, and exports cleanly to HWP and HWPX", async () => {
  const engine = await loadEngine();
  for (const steps of [2, 5]) {
    const doc = paragraphsDocument(engine, ["앞뒤"]);
    assert.equal(JSON.parse(doc.insertCharOverlap(0, 0, 1, "12", 1, steps, false)).ok, true, `${steps} steps`);
    for (const [name, bytes] of formats(doc)) {
      const reopened = new engine.HwpDocument(bytes);
      assert.ok(reopened.renderPageSvg(0, false).includes("<svg"), `${name} ${steps}`);
      reopened.free();
    }
    doc.free();
  }
  const doc = paragraphsDocument(engine, ["앞뒤"]);
  for (const hostile of [6, 7, 127, -9, -128]) {
    assert.throws(() => doc.insertCharOverlap(0, 0, 0, "12", 1, hostile, false), undefined, `${hostile} steps`);
  }
  assert.deepEqual(bodyTexts(doc), ["앞뒤"], "a refusal changes nothing");
  doc.free();
});

// ─── 날짜/시간 형식: 공식 한국 기본 형식 15개 ───────────────────────────────────────────────

const FRIDAY = new Date(2026, 11, 4, 16, 59, 7);
const OFFICIAL_KOREA = [
  ["yyyy년 MM월 dd일", "2026년 12월 04일"],
  ["yyyy년 MM월 dd일 (ddd)", "2026년 12월 04일 (금)"],
  ["yy년 MM월 dd일", "26년 12월 04일"],
  ["yyyy. MM. dd.", "2026. 12. 04."],
  ["yy/MM/dd", "26/12/04"],
  ["yy-MM-dd tt h:mm", "26-12-04 오후 4:59"],
  ["yy-MM-dd h:mm P.M", "26-12-04 4:59 P.M"],
  ["yyyy年 MM月 dd日", "2026年 12月 04日"],
  ["yyyy年 MM月 dd日 (dddZ)", "2026年 12月 04日 (五)"],
  ["yyyy年 MM月 dd日 (dddJ)", "2026年 12月 04日 (金)"],
  ["yy年 MM月 dd日", "26年 12月 04日"],
  ["yyyy년 MM월 dd일 dddd", "2026년 12월 04일 금요일"],
  ["yyyy-MM-dd", "2026-12-04"],
  ["HH:mm", "16:59"],
  ["tt h:mm", "오후 4:59"],
];

test("the 한국 list is the 15 base formats of the official help page, in its order, and each writes the official shape", async () => {
  const { DATE_COUNTRIES, formatDateTime, findCountry, DEFAULT_DATE_FORMAT, DEFAULT_DATE_CHOICE } = await loadTs(`${COMMAND}/date-time-model.ts`);
  const korea = findCountry("ko");
  assert.deepEqual(korea.formats, OFFICIAL_KOREA.map(([format]) => format));
  for (const [format, text] of OFFICIAL_KOREA) assert.equal(formatDateTime(format, FRIDAY), text, format);
  assert.equal(formatDateTime("yy-MM-dd h:mm P.M", new Date(2026, 0, 2, 9, 5)), "26-01-02 9:05 A.M", "the morning writes A.M");
  assert.equal(formatDateTime("yyyy年 MM月 dd日 (dddZ)", FRIDAY, findCountry("en")), "2026年 12月 04日 (五)", "the weekday characters do not depend on the country");
  assert.ok(DATE_COUNTRIES.every((country) => country.id === "ko" || !country.legacyFormats), "only 한국 had an older list");
  assert.ok(korea.formats.includes(DEFAULT_DATE_FORMAT) && DEFAULT_DATE_CHOICE.format === DEFAULT_DATE_FORMAT);
});

test("a code saved with the older 한국 list is still a base format, and a stored choice from it falls back to the default", async () => {
  const { findCountry, isBaseDateFormat, countryOfFormat, formatDateTime, readDateChoice, DEFAULT_DATE_CHOICE } = await loadTs(`${COMMAND}/date-time-model.ts`);
  const legacy = findCountry("ko").legacyFormats;
  assert.equal(legacy.length, 8);
  assert.ok(legacy.every((format) => !findCountry("ko").formats.includes(format)), "the older list holds what the new one dropped");
  for (const format of legacy) {
    assert.equal(isBaseDateFormat(format), true, format);
    assert.equal(countryOfFormat(format).id, "ko", format);
  }
  assert.equal(formatDateTime("yyyy년 M월 d일 dddd", FRIDAY), "2026년 12월 4일 금요일");
  assert.equal(formatDateTime("yyyy년 M월 d일 tt h시 m분", FRIDAY), "2026년 12월 4일 오후 4시 59분");
  assert.equal(isBaseDateFormat("yyyy-MM-dd P.M.P.M"), false, "a format of no list is not rewritten");
  const memory = new Map([["date-time-format", JSON.stringify({ country: "ko", format: "yyyy년 M월 d일" })]]);
  assert.deepEqual(readDateChoice({ getItem: (key) => memory.get(key) ?? null }), DEFAULT_DATE_CHOICE);
  memory.set("date-time-format", JSON.stringify({ country: "ko", format: "HH:mm" }));
  assert.deepEqual(readDateChoice({ getItem: (key) => memory.get(key) ?? null }), { country: "ko", format: "HH:mm" });
});

test("a document saved with an older format and a new format roundtrips through HWP and HWPX and updates via setCodeFieldTexts", async () => {
  const engine = await loadEngine();
  const doc = paragraphsDocument(engine, ["앞 뒤"]);
  const legacyText = "2020년 1월 2일 목요일";
  const newText = "20-01-02 4:59 P.M";
  assert.equal(JSON.parse(doc.insertDateField(0, 0, 1, "yyyy년 M월 d일 dddd", legacyText)).ok, true);
  assert.equal(JSON.parse(doc.insertDateField(0, 0, 1 + legacyText.length + 1, "yy-MM-dd h:mm P.M", newText)).ok, true);
  assert.deepEqual(JSON.parse(doc.fieldListJson()), ["%dte", "%dte"]);
  const updated = JSON.parse(doc.setCodeFieldTexts(JSON.stringify([[0, "2026년 12월 4일 금요일"], [1, "26-12-04 4:59 P.M"]])));
  assert.equal(updated.changed, 2);
  assert.ok(bodyTexts(doc)[0].includes("2026년 12월 4일 금요일"));
  assert.ok(bodyTexts(doc)[0].includes("26-12-04 4:59 P.M"));
  for (const [name, bytes] of formats(doc)) {
    const reopened = new engine.HwpDocument(bytes);
    assert.ok(bodyTexts(reopened)[0].includes("2026년 12월 4일 금요일"), name);
    assert.ok(bodyTexts(reopened)[0].includes("26-12-04 4:59 P.M"), name);
    reopened.free();
  }
  doc.free();
});

// ─── 쪽 ▸ 다단 설정 나누기 ──────────────────────────────────────────────────────────────────

test("다단 설정 나누기 goes at the start of a paragraph, in the middle, and at the end, and HWPX roundtrips the new column definition", async () => {
  const engine = await loadEngine();
  const cases = [
    { name: "start of a paragraph", at: [1, 0], texts: ["가", "나", "다"], expect: ["가", "나", "다"], marker: 1 },
    { name: "middle of a paragraph", at: [1, 1], texts: ["가", "나둘", "다"], expect: ["가", "나", "둘", "다"], marker: 2 },
    { name: "end of a paragraph that has one after it", at: [0, 1], texts: ["가", "나", "다"], expect: ["가", "나", "다"], marker: 1 },
    { name: "end of the last paragraph", at: [2, 1], texts: ["가", "나", "다"], expect: ["가", "나", "다", ""], marker: 3 },
    { name: "an empty paragraph", at: [1, 0], texts: ["가", "", "다"], expect: ["가", "", "다"], marker: 1 },
  ];
  for (const { name, at, texts, expect, marker } of cases) {
    const doc = paragraphsDocument(engine, texts);
    const result = JSON.parse(doc.insertColumnDefBreak(0, at[0], at[1]));
    assert.deepEqual([result.ok, result.para, result.charOffset], [true, marker, 0], name);
    assert.equal(JSON.parse(doc.getColumnDefAt(0, marker)).defPara, marker, name);
    const stripCtrl = (list) => list.map((s) => s.replace(/^0x02/, ""));
    assert.deepEqual(stripCtrl(bodyTexts(doc)), expect, name);
    assert.ok(doc.renderPageSvg(0, false).length > 0, `${name}: the page draws`);
    const reopenedHwpx = new engine.HwpDocument(doc.exportHwpx());
    assert.deepEqual(stripCtrl(bodyTexts(reopenedHwpx)), expect, `${name} hwpx`);
    assert.equal(JSON.parse(reopenedHwpx.getColumnDefAt(0, marker)).defPara, marker, `${name} hwpx`);
    reopenedHwpx.free();
    const reopenedHwp = new engine.HwpDocument(doc.exportHwp());
    assert.equal(reopenedHwp.paragraphCount(0), expect.length, `${name} hwp`);
    reopenedHwp.free();
    doc.free();
  }
});

test("다단 설정 나누기 starts from the column shape that was in use and takes a second break after the first", async () => {
  const engine = await loadEngine();
  const doc = paragraphsDocument(engine, ["가", "나", "다"]);
  doc.setColumnDefAt(0, 0, 2, 0, true, 2268);
  doc.insertColumnDefBreak(0, 1, 0);
  doc.insertColumnDefBreak(0, 2, 0);
  assert.equal(JSON.parse(doc.getColumnDefAt(0, 1)).defPara, 1);
  assert.equal(JSON.parse(doc.getColumnDefAt(0, 2)).defPara, 2);
  const hwpx = new TextDecoder().decode(zipEntry(doc.exportHwpx(), "Contents/section0.xml"));
  assert.ok(/colPr/i.test(hwpx), "column properties are serialized into section0.xml");
  const reopened = new engine.HwpDocument(doc.exportHwpx());
  assert.equal(JSON.parse(reopened.getColumnDefAt(0, 1)).defPara, 1);
  assert.equal(JSON.parse(reopened.getColumnDefAt(0, 2)).defPara, 2);
  reopened.free();
  doc.free();
});

test("다단 설정 나누기 inserts an empty paragraph after a paragraph that already carries a break or a column definition, and undo takes it back", async () => {
  const engine = await loadEngine();
  const { insertColumnDefBreakAt } = await loadTs(`${COMMAND}/column-break-model.ts`);
  const stripCtrl = (list) => list.map((s) => s.replace(/^0x02/, ""));
  const first = paragraphsDocument(engine, ["가", "나", "다"]);
  const firstResult = insertColumnDefBreakAt(first, 0, 0, 0);
  assert.deepEqual([firstResult.ok, firstResult.para, firstResult.blank], [true, 1, true]);
  assert.deepEqual(stripCtrl(bodyTexts(first)), ["가", "", "나", "다"]);
  assert.equal(JSON.parse(first.getColumnDefAt(0, 1)).defPara, 1);
  assert.equal(first.undo(), true);
  assert.equal(first.undo(), true);
  assert.deepEqual(stripCtrl(bodyTexts(first)), ["가", "나", "다"]);
  first.free();

  const marked = paragraphsDocument(engine, ["가", "나", "다"]);
  marked.insertColumnDefBreak(0, 1, 0);
  const markedResult = insertColumnDefBreakAt(marked, 0, 1, 0);
  assert.deepEqual([markedResult.ok, markedResult.para, markedResult.blank], [true, 2, true]);
  assert.deepEqual(stripCtrl(bodyTexts(marked)), ["가", "나", "", "다"]);
  assert.equal(JSON.parse(marked.getColumnDefAt(0, 2)).defPara, 2);
  marked.free();
});

test("다단 설정 나누기 refuses out-of-range places cleanly without changing the document", async () => {
  const engine = await loadEngine();
  const doc = paragraphsDocument(engine, ["가", "나", "다"]);
  doc.insertColumnDefBreak(0, 1, 0);
  const before = bodyTexts(doc);
  assert.throws(() => doc.insertColumnDefBreak(0, 99, 0));
  assert.throws(() => doc.insertColumnDefBreak(5, 0, 0));
  assert.deepEqual(bodyTexts(doc), before, "a refusal changes nothing");
  doc.free();
});

/** The bytes of one entry of a zip (stored or deflated), read from the central directory. */
function zipEntry(bytes, name) {
  const view = Buffer.from(bytes);
  let end = view.length - 22;
  while (end >= 0 && view.readUInt32LE(end) !== 0x06054b50) end--;
  assert.ok(end >= 0, "end of central directory");
  let offset = view.readUInt32LE(end + 16);
  for (let i = 0, count = view.readUInt16LE(end + 10); i < count; i++) {
    const nameLength = view.readUInt16LE(offset + 28);
    const extraLength = view.readUInt16LE(offset + 30);
    const commentLength = view.readUInt16LE(offset + 32);
    const entryName = view.toString("utf8", offset + 46, offset + 46 + nameLength);
    if (entryName === name) {
      const method = view.readUInt16LE(offset + 10);
      const packed = view.readUInt32LE(offset + 20);
      const local = view.readUInt32LE(offset + 42);
      const start = local + 30 + view.readUInt16LE(local + 26) + view.readUInt16LE(local + 28);
      const stored = view.subarray(start, start + packed);
      return method === 8 ? zlib.inflateRawSync(stored) : stored;
    }
    offset += 46 + nameLength + extraLength + commentLength;
  }
  assert.fail(`${name} is not in the zip`);
}

// ─── 서식 ▸ 글머리표 적용/해제 ──────────────────────────────────────────────────────────────

test("글머리표/문단 서식 applies paragraph alignment/heading properties and survives HWP and HWPX roundtrip", async () => {
  const engine = await loadEngine();
  const doc = paragraphsDocument(engine, ["첫째", "둘째"]);
  const before = JSON.parse(doc.getParaPropertiesJson(0, 0));
  assert.equal(before.headingKind, "none");
  assert.equal(JSON.parse(doc.applyParaFormatJson(JSON.stringify({ section: 0, paragraph: 0, alignment: "center", headingLevel: 1 }))).ok, true);
  const after = JSON.parse(doc.getParaPropertiesJson(0, 0));
  assert.equal(after.alignment, "center");
  assert.equal(after.headingLevel, 1);
  assert.equal(JSON.parse(doc.getParaPropertiesJson(0, 1)).headingLevel, 0, "the other paragraph is untouched");
  for (const [name, bytes] of formats(doc)) {
    const reopened = new engine.HwpDocument(bytes);
    assert.equal(reopened.paragraphCount(0), 2, name);
    assert.ok(reopened.renderPageSvg(0, false).includes("첫째"), `${name}: text renders`);
    reopened.free();
  }
  assert.equal(JSON.parse(doc.applyParaFormatJson(JSON.stringify({ section: 0, paragraph: 0, headingLevel: 0 }))).ok, true);
  assert.equal(JSON.parse(doc.getParaPropertiesJson(0, 0)).headingLevel, 0);
  doc.free();
});

// ─── 보안 ▸ 문서 암호 변경 및 해제 ──────────────────────────────────────────────────────────

function makeNativePasswordWasm(doc, { fileName = "a.hwp", documentGeneration = 1, requiresPasswordForSave = false } = {}) {
  let held = null;
  const wasm = {
    fileName,
    documentGeneration,
    requiresPasswordForSave,
    get passwordSet() { return held !== null; },
    async setSavePassword(next, current) {
      if (held !== null && current !== held) throw new Error("현재 암호가 맞지 않습니다.");
      held = next;
    },
    async clearSavePassword(current) {
      if (held !== null && current !== held) throw new Error("현재 암호가 맞지 않습니다.");
      held = null;
      wasm.requiresPasswordForSave = false;
    },
    async exportHwpProtected() {
      if (held === null) throw new Error("문서 암호가 설정되어 있지 않습니다.");
      return doc.exportHwpWithPassword(held);
    },
    async exportHwpxProtected() {
      if (held === null) throw new Error("문서 암호가 설정되어 있지 않습니다.");
      return doc.exportHwpxWithPassword(held);
    },
  };
  return wasm;
}

test("문서 암호 변경 및 해제: the new password writes the HWP and HWPX, the old one no longer opens them, and 해제 drops it", async () => {
  const engine = await loadEngine();
  const { createSavePassword, checkPasswordChange, PASSWORD_MIN_CHARS, PASSWORD_MAX_CHARS } = await loadTs("apps/hwp-studio/src/embed/save-password.ts");
  const doc = paragraphsDocument(engine, ["비밀 문서"]);
  const wasm = makeNativePasswordWasm(doc, { fileName: "a.hwp", documentGeneration: 1, requiresPasswordForSave: false });
  const dirty = [];
  const services = { wasm, documentState: { markDirty: (reason) => dirty.push(reason) } };
  const asked = [];
  let answer = null;
  let sets = 0;
  let clears = 0;
  const sp = createSavePassword(async () => "first-pass", () => { sets += 1; }, () => { clears += 1; }, () => wasm.requiresPasswordForSave, () => wasm.documentGeneration, async (options) => {
    asked.push(options);
    return answer;
  });
  assert.equal(sp.changeCommand.id, "file:change-password");
  assert.equal(sp.changeCommand.canExecute({ hasDocument: true }), false, "no password yet, nothing to change or drop");
  await sp.command.execute(services);
  assert.equal(sp.changeCommand.canExecute({ hasDocument: true }), true);

  // a refusal and a cancel change nothing
  answer = null;
  await sp.changeCommand.execute(services);
  assert.deepEqual(asked.at(-1).askCurrent, true, "the password was set here, so the current one is asked");
  answer = { kind: "change", current: "wrong-pass", next: "second-pass", confirm: "second-pass" };
  await sp.changeCommand.execute(services);
  answer = { kind: "change", current: "first-pass", next: "abcd", confirm: "abcd" };
  await sp.changeCommand.execute(services);
  assert.deepEqual([sets, dirty.length], [1, 1], "only 문서 암호 설정 changed the document so far");
  const firstBytes = await sp.exportBytes(wasm, "hwp");
  assert.doesNotThrow(() => engine.HwpDocument.newWithPassword(firstBytes, "first-pass").free());

  // 암호 변경
  answer = { kind: "change", current: "first-pass", next: "second-pass", confirm: "second-pass" };
  await sp.changeCommand.execute(services);
  assert.deepEqual([sets, dirty.length], [2, 2]);
  for (const format of ["hwp", "hwpx"]) {
    const bytes = await sp.exportBytes(wasm, format);
    const reopened = engine.HwpDocument.newWithPassword(bytes, "second-pass");
    assert.equal(reopened.paragraphCount(0), 1, format);
    reopened.free();
    assert.throws(() => engine.HwpDocument.newWithPassword(bytes, "first-pass"), undefined, `${format}: the old password no longer opens it`);
    assert.throws(() => new engine.HwpDocument(bytes), undefined, `${format}: it does not open without a password`);
  }

  // 암호 해제 needs the right current password
  answer = { kind: "clear", current: "nope-nope" };
  await sp.changeCommand.execute(services);
  assert.equal(sp.isSet(wasm), true);
  answer = { kind: "clear", current: "second-pass" };
  await sp.changeCommand.execute(services);
  assert.equal(sp.isSet(wasm), false);
  assert.equal(clears, 1);
  assert.equal(sp.changeCommand.canExecute({ hasDocument: true }), false);

  // the bounds and the messages of the dialog: official 5 to 44, nothing repeats a password
  assert.deepEqual([PASSWORD_MIN_CHARS, PASSWORD_MAX_CHARS], [5, 44]);
  const change = (next, confirm = next, current = "now-pass") => ({ kind: "change", current, next, confirm });
  assert.equal(checkPasswordChange(change("12345"), "now-pass"), null);
  assert.equal(checkPasswordChange(change("1".repeat(44)), "now-pass"), null);
  for (const [request, held] of [[change("1234"), "now-pass"], [change("1".repeat(45)), "now-pass"], [change("12345", "12346"), "now-pass"], [change("12345", "12345", "other"), "now-pass"], [change("12345", "12345", null), "now-pass"], [change("abc\ndef"), "now-pass"], [change("abc\u0000def"), "now-pass"]]) {
    const message = checkPasswordChange(request, held);
    assert.equal(typeof message, "string");
    assert.ok(!message.includes("now-pass") && !message.includes("12345") && !message.includes("other") && !message.includes("abc"), message);
  }
  assert.equal(checkPasswordChange({ kind: "clear", current: null }, null), null, "a document opened with its password: the open proved it");
  doc.free();
});

test("문서 암호 설정 rejects empty, oversized and control-character answers without changing the document", async () => {
  const { createSavePassword } = await loadTs("apps/hwp-studio/src/embed/save-password.ts");
  const wasm = makeNativePasswordWasm(null, { fileName: "d.hwp", documentGeneration: 1, requiresPasswordForSave: false });
  const dirty = [];
  let announced = 0;
  let answer = "";
  const sp = createSavePassword(async () => answer, () => { announced += 1; }, () => { announced += 1; }, () => false, () => wasm.documentGeneration);
  const services = { wasm, documentState: { markDirty: (reason) => dirty.push(reason) } };
  for (const invalid of ["", "bad\npass", "bad\u0000pass", "x".repeat(45)]) {
    answer = invalid;
    await sp.command.execute(services);
    assert.equal(sp.isSet(wasm), false, JSON.stringify(invalid));
    assert.deepEqual([dirty.length, announced], [0, 0], JSON.stringify(invalid));
  }
  answer = "good-pass-1";
  await sp.command.execute(services);
  assert.equal(sp.isSet(wasm), true);
  assert.deepEqual([dirty.length, announced], [1, 1]);
});

test("문서 암호 변경 및 해제 of a document that was opened with its password does not ask for the current one, and an answer that skipped the checks changes nothing", async () => {
  const engine = await loadEngine();
  const { createSavePassword } = await loadTs("apps/hwp-studio/src/embed/save-password.ts");
  const doc = paragraphsDocument(engine, ["열린 문서"]);
  const wasm = makeNativePasswordWasm(doc, { fileName: "b.hwp", documentGeneration: 7, requiresPasswordForSave: true });
  const services = { wasm, documentState: { markDirty: () => {} } };
  const asked = [];
  let answer;
  const sp = createSavePassword(async () => null, () => {}, () => {}, () => wasm.requiresPasswordForSave, () => wasm.documentGeneration, async (options) => (asked.push(options), answer));
  assert.equal(sp.changeCommand.canExecute({ hasDocument: true }), true, "an opened protected document can be changed or dropped");
  answer = { kind: "change", current: null, next: "short", confirm: "short!" };
  await sp.changeCommand.execute(services);
  assert.equal(asked[0].askCurrent, false);
  assert.equal(sp.isSet(wasm), false, "a request the checks refuse is not taken");
  assert.equal(await asked[0].validate({ kind: "change", current: null, next: "short", confirm: "short" }), null, "5-char password meets minimum length boundary");
  await wasm.clearSavePassword("short");
  answer = { kind: "change", current: null, next: "brand-new", confirm: "brand-new" };
  await sp.changeCommand.execute(services);
  assert.equal(sp.isSet(wasm), true);
  const brandNewBytes = await sp.exportBytes(wasm, "hwpx");
  assert.doesNotThrow(() => engine.HwpDocument.newWithPassword(brandNewBytes, "brand-new").free());
  wasm.documentGeneration = 8;
  assert.equal(sp.isSet(wasm), false, "a replaced document drops the password");
  doc.free();
});

test("a document replaced while a password dialog is open is left alone by 문서 암호 설정 and 문서 암호 변경 및 해제", async () => {
  const { createSavePassword } = await loadTs("apps/hwp-studio/src/embed/save-password.ts");
  const wasm = makeNativePasswordWasm(null, { fileName: "c.hwp", documentGeneration: 1, requiresPasswordForSave: true });
  const dirty = [];
  const services = { wasm, documentState: { markDirty: (reason) => dirty.push(reason) } };
  let events = 0;
  const replaceDocument = () => { wasm.documentGeneration += 1; };
  let change = null;
  const sp = createSavePassword(
    async () => { replaceDocument(); return "set-pass-1"; },
    () => { events += 1; }, () => { events += 1; }, () => wasm.requiresPasswordForSave, () => wasm.documentGeneration,
    async () => { replaceDocument(); return change; },
  );
  await sp.command.execute(services);
  assert.deepEqual([sp.isSet(wasm), dirty.length, events], [false, 0, 0], "문서 암호 설정: the new document gets no password");
  // a password set for the document that stays, then the change dialog is open while the document is replaced
  const sp2 = createSavePassword(async () => "first-pass", () => { events += 1; }, () => { events += 1; }, () => wasm.requiresPasswordForSave, () => wasm.documentGeneration, async () => { replaceDocument(); return change; });
  await sp2.command.execute(services);
  assert.equal(sp2.isSet(wasm), true);
  const before = [dirty.length, events];
  change = { kind: "change", current: "first-pass", next: "second-pass", confirm: "second-pass" };
  await sp2.changeCommand.execute(services);
  assert.deepEqual([dirty.length, events], before, "변경: nothing is marked or announced for the new document");
  assert.equal(sp2.isSet(wasm), false);
  change = { kind: "clear", current: null };
  await sp2.changeCommand.execute(services);
  assert.deepEqual([wasm.requiresPasswordForSave, dirty.length, events], [true, before[0], before[1]], "해제: the new document's protection flag is not cleared");
});

// ─── 메뉴·단축키 연결 ───────────────────────────────────────────────────────────────────────

test("the editor menu, the registry, the keys and the native bar carry 글머리표 적용/해제, 다단 설정 나누기 and 문서 암호 변경 및 해제 in the official places", async () => {
  const html = readText(path.join(REPO, "apps/hwp-studio/index.html"));
  const at = (needle) => {
    const index = html.indexOf(needle);
    assert.ok(index >= 0, needle);
    return index;
  };
  assert.match(html, /data-cmd="format:toggle-bullet">.*?글머리표 적용\/해제<\/span><span class="md-shortcut">Shift\+Ctrl\+Delete/);
  assert.ok(at('data-cmd="format:toggle-bullet"') < at('data-cmd="format:bullet-shape"'), "글머리표 모양 stays, after the toggle");
  assert.match(html, /data-cmd="format:bullet-shape">.*?글머리표 모양/);
  assert.ok(at('data-cmd="page:column-break"') < at('data-cmd="page:column-def-break"') && at('data-cmd="page:column-def-break"') < at('data-cmd="page:section-break"'));
  assert.match(html, /data-cmd="page:column-def-break">.*?다단 설정 나누기<\/span><span class="md-shortcut">Ctrl\+Alt\+Enter/);
  assert.doesNotMatch(html, /data-cmd="page:col-settings">[^\n]*Ctrl\+Alt\+Enter/, "다단 설정 has no key of its own");
  assert.match(html, /data-cmd="file:change-password">.*?문서 암호 변경 및 해제…/);
  assert.ok(!html.includes('data-cmd="file:clear-password"'), "the menu has the one item");
  const main = readText(path.join(REPO, "apps/hwp-studio/src/main.ts"));
  assert.match(main, /registry\.register\(columnDefBreakCommand\)/);
  assert.match(main, /registry\.register\(savePassword\.changeCommand\)/);
  assert.match(main, /showChangePasswordDialog\);/);
  const { applyOfficialShortcuts } = await loadTs(`${COMMAND}/official-shortcuts.ts`);
  const shortcuts = [[{ key: "enter", ctrl: true, alt: true }, "page:col-settings"]];
  const labels = new Map();
  const commands = new Map(["page:column-def-break", "page:col-settings", "format:toggle-bullet"].map((id) => [id, { id, shortcutLabel: "old" }]));
  applyOfficialShortcuts(shortcuts, { get: (id) => commands.get(id), register: (command) => labels.set(command.id, command.shortcutLabel) });
  const keyOf = (id) => shortcuts.filter(([, command]) => command === id).map(([def]) => def);
  assert.deepEqual(keyOf("page:column-def-break"), [{ key: "enter", ctrl: true, alt: true }]);
  assert.deepEqual(keyOf("page:col-settings"), []);
  assert.deepEqual(keyOf("format:toggle-bullet"), [{ key: "delete", ctrl: true, shift: true }]);
  assert.deepEqual([labels.get("page:column-def-break"), labels.get("page:col-settings"), labels.get("format:toggle-bullet")], ["Ctrl+Alt+Enter", "", "Shift+Ctrl+Delete"]);
  const nativeJs = readText(path.join(REPO, "crates/consorsoffice-app/ui/native-menu-hwp.js"));
  for (const id of ["page:column-def-break", "file:change-password"]) {
    assert.ok(nativeJs.includes(`"${id}": "${id}"`), `${id} runs the editor command of the same name`);
    assert.match(nativeJs, new RegExp(`EDITOR_ONLY_IDS[\\s\\S]*"${id}"`));
  }
  assert.ok(nativeJs.includes('"format:para-bullet": "format:toggle-bullet"'), "the native bar's 글머리표 적용/해제 runs the toggle");
  const layout = readText(path.join(REPO, "crates/consorsoffice-desktop/src/native_menu/layout/hwp.rs"));
  assert.match(layout, /"page:column-break",\n\s*"page:column-def-break",\n\s*"page:section-break",/);
  assert.match(layout, /"file:set-password",\n\s*"file:change-password",/);
  const items = readText(path.join(REPO, "crates/consorsoffice-desktop/src/native_menu/items_hwp.rs"));
  for (const label of ["다단 설정 나누기", "문서 암호 변경 및 해제…", "글머리표 적용/해제"]) assert.ok(items.includes(`"${label}"`), label);
  for (const file of ["src/embed/password-change-dialog.ts", "src/command/column-break.ts"]) {
    assert.ok(fs.existsSync(path.join(REPO, "apps/hwp-studio", file)), file);
  }
});
