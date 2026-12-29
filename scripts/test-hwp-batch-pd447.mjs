// 한글 창 메뉴 묶음 (PD-447): 날짜/시간 문자열·코드·형식, 표 나누기·붙이기, 정렬, 개요 번호 모양, 가로·세로 눈금자.
// 모델과 편집기 명령은 소스 그대로 불러오고, 엔진은 네이티브 Rust hwp2x 세션 IPC(hwp_session)를 쓴다.
// 저장은 HWP 5.0 OLE2와 HWPX(KS X 6101)로 하고 다시 열어 비교한다.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { stripTypeScriptTypes } from "node:module";
import { readText } from "./test-support/read-text.mjs";
import { loadNativeHwpEngine } from "./test-support/native-hwp-client.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const COMMAND_DIR = path.join(REPO, "apps/hwp-studio/src/command");

async function loadTs(rel) {
  const file = path.join(REPO, rel);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "eo-pd447-"));
  const out = path.join(dir, path.basename(rel).replace(/\.ts$/, ".mjs"));
  const resolved = readText(file).replace(/from\s+['"](\.\.?\/[^'"]+\.ts)['"]/g, (_, spec) => `from ${JSON.stringify(pathToFileURL(path.resolve(path.dirname(file), spec)).href)}`);
  fs.writeFileSync(out, stripTypeScriptTypes(resolved));
  return import(pathToFileURL(out).href);
}

async function loadEngine() {
  return loadNativeHwpEngine();
}

/** A blank document with one paragraph per word. */
function paragraphsDocument(engine, words) {
  const doc = engine.HwpDocument.createBlank();
  doc.executeCommandJson(JSON.stringify({ InsertText: { section: 0, paragraph: 0, char_offset: 0, text: words[0] } }));
  for (let i = 1; i < words.length; i++) {
    doc.executeCommandJson(JSON.stringify({ SplitParagraph: { section: 0, paragraph: i - 1, char_offset: doc.paragraphLength(0, i - 1) } }));
    doc.executeCommandJson(JSON.stringify({ InsertText: { section: 0, paragraph: i, char_offset: 0, text: words[i] } }));
  }
  return doc;
}

const bodyTexts = (doc) => Array.from({ length: doc.paragraphCount(0) }, (_, i) => doc.getTextRange(0, i, 0, 80));
const formats = (doc) => [["hwp", doc.exportHwp()], ["hwpx", doc.exportHwpx()]];
const svgTexts = (svg) => (svg.match(/<text[^>]*>[^<]*<\/text>/g) ?? []).map((node) => node.replace(/<[^>]*>/g, ""));

// ─── 날짜/시간 ──────────────────────────────────────────────────────────────────────────────

const FRIDAY = new Date(2026, 11, 4, 16, 59, 7);

test("the date writer follows the base formats of the five countries", async () => {
  const { formatDateTime, DATE_COUNTRIES, countryOfFormat, isBaseDateFormat } = await loadTs("apps/hwp-studio/src/command/date-time-model.ts");
  assert.deepEqual(DATE_COUNTRIES.map((country) => country.label), ["한국", "미국", "일본", "중국", "대만"]);
  const cases = [
    ["yyyy년 M월 d일", "2026년 12월 4일"],
    ["yyyy년 MM월 dd일", "2026년 12월 04일"],
    ["yyyy년 M월 d일 dddd", "2026년 12월 4일 금요일"],
    ["yy년 M월 d일", "26년 12월 4일"],
    ["yyyy-MM-dd HH:mm", "2026-12-04 16:59"],
    ["yyyy년 M월 d일 tt h시 m분", "2026년 12월 4일 오후 4시 59분"],
    ["MMMM d, yyyy", "December 4, 2026"],
    ["M/d/yyyy h:mm tt", "12/4/2026 4:59 PM"],
    ["yyyy年M月d日 (ddd)", "2026年12月4日 (金)"],
    ["yyyy年MM月dd日 dddd", "2026年12月04日 星期五"],
    ["yyyy/M/d tt h:mm", "2026/12/4 下午 4:59"],
  ];
  for (const [format, text] of cases) assert.equal(formatDateTime(format, FRIDAY), text, format);
  // every base format is in one list only, so the format alone says which country's names it uses
  const all = DATE_COUNTRIES.flatMap((country) => country.formats);
  assert.equal(new Set(all).size, all.length);
  for (const country of DATE_COUNTRIES) for (const format of country.formats) assert.equal(countryOfFormat(format).id, country.id);
  // midnight and noon are 12 o'clock
  assert.equal(formatDateTime("tt h시", new Date(2026, 0, 1, 0, 5)), "오전 12시");
  assert.equal(formatDateTime("tt h시", new Date(2026, 0, 1, 12, 5)), "오후 12시");
  assert.equal(formatDateTime("yyyy'년' M'월'", FRIDAY), "2026년 12월");
  assert.equal(isBaseDateFormat("yyyy-MM-dd"), true);
  assert.equal(isBaseDateFormat("%y-%m-%d"), false);
  assert.equal(isBaseDateFormat(7), false);
});

test("a hostile date format is refused: too long, empty, control characters, or text beyond the bound", async () => {
  const { formatDateTime, DATE_FORMAT_MAX_CHARS, DATE_TEXT_MAX_CHARS } = await loadTs("apps/hwp-studio/src/command/date-time-model.ts");
  assert.throws(() => formatDateTime("y".repeat(DATE_FORMAT_MAX_CHARS + 1), FRIDAY), /형식/);
  assert.throws(() => formatDateTime("", FRIDAY), /형식/);
  assert.throws(() => formatDateTime("yyyy\u0000", FRIDAY), /형식/);
  assert.throws(() => formatDateTime("yyyy\n", FRIDAY), /형식/);
  const wednesday = new Date(2026, 11, 2);
  const en = (await loadTs("apps/hwp-studio/src/command/date-time-model.ts")).findCountry("en");
  assert.throws(() => formatDateTime("dddd".repeat(16), wednesday, en), /너무 깁니다/);
  assert.equal(DATE_TEXT_MAX_CHARS, 128);
  assert.ok("yyyy".repeat(16).length === DATE_FORMAT_MAX_CHARS && formatDateTime("yyyy".repeat(16), FRIDAY).length === 64);
});

test("the choice of the 날짜/시간 형식 dialog is kept and a stored choice that is not a base format is dropped", async () => {
  const { readDateChoice, writeDateChoice, DEFAULT_DATE_CHOICE } = await loadTs("apps/hwp-studio/src/command/date-time-model.ts");
  const memory = new Map();
  const storage = { getItem: (key) => memory.get(key) ?? null, setItem: (key, value) => memory.set(key, value) };
  assert.deepEqual(readDateChoice(storage), DEFAULT_DATE_CHOICE);
  writeDateChoice({ country: "en", format: "MMMM d, yyyy" }, storage);
  assert.deepEqual(readDateChoice(storage), { country: "en", format: "MMMM d, yyyy" });
  memory.set("date-time-format", JSON.stringify({ country: "en", format: "yyyy년 M월 d일" }));
  assert.deepEqual(readDateChoice(storage), DEFAULT_DATE_CHOICE, "a format of another country's list");
  memory.set("date-time-format", "{not json");
  assert.deepEqual(readDateChoice(storage), DEFAULT_DATE_CHOICE);
  assert.deepEqual(readDateChoice({ getItem: () => { throw new Error("blocked"); } }), DEFAULT_DATE_CHOICE);
  assert.doesNotThrow(() => writeDateChoice(DEFAULT_DATE_CHOICE, { setItem: () => { throw new Error("blocked"); } }));
});

test("the refresh at open rewrites only the date codes of the base formats and counts the ones that changed", async () => {
  const { refreshCodeFields } = await loadTs("apps/hwp-studio/src/command/date-time-model.ts");
  const calls = [];
  const engine = {
    getFieldList: () => JSON.stringify([
      { fieldType: "clickhere", command: "yyyy-MM-dd", value: "x" },
      { fieldType: "date", cellField: false, command: "yyyy-MM-dd", value: "2020-01-01" },
      { fieldType: "date", cellField: false, command: "yyyy-MM-dd", value: "2026-12-04" },
      { fieldType: "date", cellField: true, command: "yyyy-MM-dd", value: "old" },
      { fieldType: "date", cellField: false, command: "%y-%m-%d", value: "made by another program" },
      { fieldType: "date", cellField: false, command: "yyyy년 M월 d일 dddd", value: "2020년 1월 1일 수요일" },
    ]),
    setCodeFieldTexts: (pairs) => (calls.push(JSON.parse(pairs)), JSON.stringify({ ok: true, changed: JSON.parse(pairs).length })),
  };
  assert.equal(refreshCodeFields(engine, FRIDAY), 2);
  assert.deepEqual(calls, [[[1, "2026-12-04"], [5, "2026년 12월 4일 금요일"]]], "one call for both codes");
  const noCall = () => assert.fail("no call");
  assert.equal(refreshCodeFields({ getFieldList: () => "not json", setCodeFieldTexts: noCall }, FRIDAY), 0);
  assert.equal(refreshCodeFields({ getFieldList: () => { throw new Error("no document"); }, setCodeFieldTexts: noCall }, FRIDAY), 0);
  assert.equal(refreshCodeFields({ getFieldList: () => JSON.stringify([{ fieldType: "date", command: "yyyy-MM-dd", value: "2026-12-04" }]), setCodeFieldTexts: noCall }, FRIDAY), 0, "nothing to rewrite, no call");
  assert.equal(refreshCodeFields({ getFieldList: () => JSON.stringify([{ fieldType: "date", command: "yyyy-MM-dd", value: "x" }]), setCodeFieldTexts: () => { throw new Error("refused"); } }, FRIDAY), 0, "an engine refusal leaves the document as saved");
});

test("a date code is a %dte field, updates via setCodeFieldTexts, and survives HWP and HWPX roundtrip", async () => {
  const engine = await loadEngine();
  const doc = paragraphsDocument(engine, ["앞 글"]);
  const body = JSON.parse(doc.insertDateField(0, 0, 2, "yyyy년 M월 d일 dddd", "2026년 12월 4일 금요일"));
  assert.equal(body.ok, true);
  assert.equal(body.charOffset, 2 + "2026년 12월 4일 금요일".length, "the caret comes back right after the date");
  assert.equal(bodyTexts(doc)[0], "앞 2026년 12월 4일 금요일글");
  assert.deepEqual(JSON.parse(doc.fieldListJson()), ["%dte"]);
  assert.equal(JSON.parse(doc.setCodeFieldTexts(JSON.stringify([[0, "2027년 1월 1일 금요일"]]))).changed, 1);
  assert.equal(bodyTexts(doc)[0], "앞 2027년 1월 1일 금요일글");
  for (const [name, bytes] of formats(doc)) {
    const reopened = new engine.HwpDocument(bytes);
    assert.equal(bodyTexts(reopened)[0], "앞 2027년 1월 1일 금요일글", name);
    reopened.free();
  }
  doc.free();
});

test("the engine refuses a hostile date field or invalid setCodeFieldTexts without mutating the document", async () => {
  const engine = await loadEngine();
  const doc = paragraphsDocument(engine, ["본문"]);
  assert.throws(() => doc.insertDateField(0, 0, 0, "yyyy\u0007", "x"));
  assert.throws(() => doc.insertDateField(0, 0, 0, "yyyy", "a\nb"));
  assert.throws(() => doc.insertDateField(0, 9, 0, "yyyy", "x"), "a paragraph that is not there");
  assert.deepEqual(JSON.parse(doc.fieldListJson()), [], "nothing was inserted");
  assert.equal(bodyTexts(doc)[0], "본문");
  JSON.parse(doc.insertDateField(0, 0, doc.paragraphLength(0, 0), "yyyy", "2026"));
  const set = (pairs) => doc.setCodeFieldTexts(JSON.stringify(pairs));
  assert.throws(() => set([[99, "2026"]]), "no such field");
  assert.throws(() => set([[0, "a\nb"]]), "a control character");
  assert.throws(() => doc.setCodeFieldTexts("not json"));
  assert.equal(bodyTexts(doc)[0], "본문2026", "a refusal changes nothing");
  doc.free();
});

test("the refresh at open rewrites at most 256 date codes (DATE_REFRESH_MAX)", async () => {
  const engine = await loadEngine();
  const { refreshCodeFields, DATE_REFRESH_MAX } = await loadTs("apps/hwp-studio/src/command/date-time-model.ts");
  assert.equal(DATE_REFRESH_MAX, 256);
  const doc = paragraphsDocument(engine, ["본문"]);
  const total = 300;
  let offset = 0;
  for (let i = 0; i < total; i++) {
    offset = JSON.parse(doc.insertDateField(0, 0, offset, "yyyy-MM-dd", "2020-01-01")).charOffset;
  }
  const fields = JSON.parse(doc.fieldListJson());
  assert.equal(fields.length, total);
  const adapter = {
    getFieldList: () => JSON.stringify(fields.map(() => ({ fieldType: "date", cellField: false, command: "yyyy-MM-dd", value: "2020-01-01" }))),
    setCodeFieldTexts: (pairsJson) => doc.setCodeFieldTexts(pairsJson),
  };
  const changed = refreshCodeFields(adapter, FRIDAY);
  assert.equal(changed, DATE_REFRESH_MAX);
  doc.free();
});

// ─── 정렬 ───────────────────────────────────────────────────────────────────────────────────

test("permuteParagraphs enforces bounds and rotates paragraphs cleanly", async () => {
  const engine = await loadEngine();
  const doc = paragraphsDocument(engine, Array.from({ length: 12 }, (_, i) => `항목${i}`));
  assert.equal(doc.paragraphCount(0), 12);
  const rotate = (n) => Uint32Array.from({ length: n }, (_, i) => (i + 1) % n);
  assert.throws(() => doc.permuteParagraphs(0, 1, rotate(20001)));
  assert.deepEqual(JSON.parse(doc.permuteParagraphs(0, 1, rotate(10))), { ok: true, count: 10 });
  assert.equal(doc.getTextRange(0, 1, 0, 20), "항목2");
  assert.equal(doc.getTextRange(0, 10, 0, 20), "항목1");
  doc.free();
});

test("the sort order: 가나다, code, fields, the settings, stable", async () => {
  const { sortOrder, DEFAULT_SORT_OPTIONS, isIdentityOrder } = await loadTs("apps/hwp-studio/src/command/sort-model.ts");
  const options = (over) => ({ ...DEFAULT_SORT_OPTIONS, ...over });
  assert.deepEqual(sortOrder(["다람쥐", "가지", "나비", "마차", "라면"], DEFAULT_SORT_OPTIONS), [1, 2, 0, 4, 3]);
  // 글자 형식 ignores the blanks, 코드 형식 puts the blank before every letter
  assert.deepEqual(sortOrder(["가 나", "가나", "가다"], DEFAULT_SORT_OPTIONS), [0, 1, 2]);
  assert.deepEqual(sortOrder(["가나", "가 나", "가가"], options({ keys: [{ position: 0, format: "code" }] })), [1, 2, 0]);
  // fields: the second field by 코드, then the first field as the tie breaker
  const rows = ["b 2 x", "a 1 y", "c 2 z", "d 1 w"];
  assert.deepEqual(sortOrder(rows, options({ keys: [{ position: 2, format: "code" }, { position: 1, format: "code" }] })), [1, 3, 0, 2]);
  assert.deepEqual(sortOrder(["x\t3", "y\t1", "z\t2"], options({ delimiter: "tab", keys: [{ position: 2, format: "code" }] })), [1, 2, 0]);
  assert.deepEqual(sortOrder(["x,3", "y,1", "z,2"], options({ delimiter: "comma", keys: [{ position: 2, format: "code" }] })), [1, 2, 0]);
  assert.deepEqual(sortOrder(["x;3", "y|1", "z;2"], options({ delimiter: "symbol", symbols: ";|", keys: [{ position: 2, format: "code" }] })), [1, 2, 0]);
  assert.deepEqual(sortOrder(["x 1", "y", "z 0"], options({ keys: [{ position: 2, format: "code" }] })), [1, 2, 0], "a missing field is empty and first");
  // 뒤에서 앞으로 비교, 종성/중성/초성 순으로 비교
  assert.deepEqual(sortOrder(["가다", "나가"], DEFAULT_SORT_OPTIONS), [0, 1]);
  assert.deepEqual(sortOrder(["가다", "나가"], options({ backToFront: true })), [1, 0]);
  assert.deepEqual(sortOrder(["거", "나"], DEFAULT_SORT_OPTIONS), [0, 1]);
  assert.deepEqual(sortOrder(["거", "나"], options({ finalFirst: true })), [1, 0]);
  // stable: equal keys keep their place
  assert.deepEqual(sortOrder(["가", "가", "가"], DEFAULT_SORT_OPTIONS), [0, 1, 2]);
  assert.equal(isIdentityOrder(sortOrder(["가", "나", "다"], DEFAULT_SORT_OPTIONS)), true);
});

test("the sort model refuses what the dialog cannot produce and bounds the work", async () => {
  const { sortOrder, DEFAULT_SORT_OPTIONS, SORT_MAX_ITEMS, SORT_MAX_KEY_CHARS, SORT_MAX_KEYS, SORT_MAX_FIELDS } = await loadTs("apps/hwp-studio/src/command/sort-model.ts");
  const key = { position: 0, format: "hangul" };
  assert.throws(() => sortOrder(["a", "b"], { ...DEFAULT_SORT_OPTIONS, keys: [] }), /1개에서 3개/);
  assert.throws(() => sortOrder(["a", "b"], { ...DEFAULT_SORT_OPTIONS, keys: Array(SORT_MAX_KEYS + 1).fill(key) }), /1개에서 3개/);
  assert.throws(() => sortOrder(["a", "b"], { ...DEFAULT_SORT_OPTIONS, keys: [{ position: SORT_MAX_FIELDS + 1, format: "code" }] }), /위치/);
  assert.throws(() => sortOrder(["a", "b"], { ...DEFAULT_SORT_OPTIONS, keys: [{ position: -1, format: "code" }] }), /위치/);
  assert.throws(() => sortOrder(["a", "b"], { ...DEFAULT_SORT_OPTIONS, keys: [{ position: 0, format: "invalid" }] }), /형식/);
  assert.deepEqual(sortOrder(["10", "2", "1", "20"], { ...DEFAULT_SORT_OPTIONS, keys: [{ position: 0, format: "number" }] }), [2, 1, 0, 3]);
  assert.deepEqual(sortOrder(["1,000", "20", "3.5"], { ...DEFAULT_SORT_OPTIONS, keys: [{ position: 0, format: "number" }] }), [2, 1, 0]);
  assert.throws(() => sortOrder(["a", "b"], { ...DEFAULT_SORT_OPTIONS, delimiter: "symbol", symbols: "x".repeat(17) }), /기호/);
  assert.throws(() => sortOrder(Array(SORT_MAX_ITEMS + 1).fill("가"), DEFAULT_SORT_OPTIONS), /20000/);
  assert.equal(sortOrder(Array(SORT_MAX_ITEMS).fill("가"), DEFAULT_SORT_OPTIONS).length, SORT_MAX_ITEMS);
  // a very long paragraph is compared by its first part only
  const long = "나".repeat(SORT_MAX_KEY_CHARS) + "가".repeat(100000);
  const longer = "나".repeat(SORT_MAX_KEY_CHARS) + "다";
  assert.deepEqual(sortOrder([longer, long], DEFAULT_SORT_OPTIONS), [0, 1], "equal in the part that counts, so the order stays");
});

test("permuteParagraphs puts a run of body paragraphs in order, keeps them through HWP and HWPX, and moves the page text", async () => {
  const engine = await loadEngine();
  const { sortOrder, DEFAULT_SORT_OPTIONS } = await loadTs("apps/hwp-studio/src/command/sort-model.ts");
  const doc = paragraphsDocument(engine, ["머리", "다람쥐", "가지", "나비", "마차", "라면", "꼬리"]);
  const block = bodyTexts(doc).slice(1, 6);
  const order = sortOrder(block, DEFAULT_SORT_OPTIONS);
  assert.deepEqual(JSON.parse(doc.permuteParagraphs(0, 1, Uint32Array.from(order))), { ok: true, count: 5 });
  const expected = ["머리", "가지", "나비", "다람쥐", "라면", "마차", "꼬리"];
  assert.deepEqual(bodyTexts(doc), expected);
  const pageTexts = svgTexts(doc.renderPageSvg(0, false)).join("");
  assert.ok(expected.slice(1).every((word, i, words) => i === 0 || pageTexts.indexOf(word) > pageTexts.indexOf(words[i - 1])), "the page shows them in the new order");
  for (const [name, bytes] of formats(doc)) {
    const reopened = new engine.HwpDocument(bytes);
    assert.deepEqual(bodyTexts(reopened), expected, name);
    reopened.free();
  }
  doc.free();
});

test("permuteParagraphs refuses a bad order, out-of-range start, and unknown section without changing the document", async () => {
  const engine = await loadEngine();
  const doc = paragraphsDocument(engine, ["가", "나", "다", "라"]);
  const before = bodyTexts(doc);
  const bad = [[0, 0], [0, 5], [0], [], [1, 0, 3, 3]];
  for (const order of bad) assert.throws(() => doc.permuteParagraphs(0, 1, Uint32Array.from(order)), `${order}`);
  assert.throws(() => doc.permuteParagraphs(0, 3, Uint32Array.from([1, 0])), "past the last paragraph");
  assert.throws(() => doc.permuteParagraphs(3, 0, Uint32Array.from([1, 0])), "no such section");
  assert.deepEqual(bodyTexts(doc), before, "a refusal changes nothing");
  doc.free();
});

// ─── 개요 번호 모양 ─────────────────────────────────────────────────────────────────────────

/** Three outline paragraphs of levels 1, 2, 1. */
function outlineDocument(engine) {
  const doc = paragraphsDocument(engine, ["첫째", "둘째", "셋째"]);
  [1, 2, 1].forEach((level, i) => doc.applyParaFormatJson(JSON.stringify({ section: 0, paragraph: i, headingLevel: level })));
  return doc;
}

test("the outline shapes are seven levels of formats with their own number shapes", async () => {
  const { OUTLINE_SHAPES, numberingJson, findOutlineShape } = await loadTs("apps/hwp-studio/src/command/outline-model.ts");
  assert.ok(OUTLINE_SHAPES.length >= 5);
  assert.equal(new Set(OUTLINE_SHAPES.map((shape) => shape.id)).size, OUTLINE_SHAPES.length);
  for (const shape of OUTLINE_SHAPES) {
    assert.equal(shape.levelFormats.length, 7, shape.id);
    assert.equal(shape.numberFormats.length, 7, shape.id);
    assert.ok(shape.levelFormats.every((format) => /\^[1-7]/.test(format)), shape.id);
    assert.equal(findOutlineShape(shape.id), shape);
  }
  assert.deepEqual(JSON.parse(numberingJson(OUTLINE_SHAPES[0], 4)).startNumber, 4);
  assert.equal(OUTLINE_SHAPES.find((shape) => shape.id === "decimal-path").levelFormats[1], "^1.^2", "the official example 1. 1.1 1.1.1");
});

test("setOutlineNumberingStyle applies an outline shape and roundtrips cleanly through HWP and HWPX", async () => {
  const engine = await loadEngine();
  const { findOutlineShape } = await loadTs("apps/hwp-studio/src/command/outline-model.ts");
  const doc = outlineDocument(engine);
  const shape = findOutlineShape("decimal-path");
  const res = JSON.parse(doc.setOutlineNumberingStyle(1, 1, JSON.stringify(shape.levelFormats)));
  assert.equal(res.ok, true);
  assert.ok(doc.renderPageSvg(0, false).includes("첫째"));
  for (const [name, bytes] of formats(doc)) {
    const reopened = new engine.HwpDocument(bytes);
    assert.deepEqual(bodyTexts(reopened), ["첫째", "둘째", "셋째"], name);
    reopened.free();
  }
  doc.free();
});

test("the outline apply refuses an unknown shape and a start number out of 1..999 before it writes anything", async () => {
  const engine = await loadEngine();
  const { applyOutlineShape, OUTLINE_START_MAX } = await loadTs("apps/hwp-studio/src/command/outline-model.ts");
  const doc = outlineDocument(engine);
  let calls = 0;
  const adapter = {
    createNumbering: (json) => {
      calls += 1;
      const spec = JSON.parse(json);
      doc.setOutlineNumberingStyle(1, spec.startNumber ?? 1, JSON.stringify(spec.levelFormats));
      return 1;
    },
    setSectionDef: () => JSON.stringify({ ok: true }),
    splitSection: (sec, para) => doc.splitSection(sec, para),
    getSectionCount: () => doc.sectionCount(),
  };
  const caret = { sectionIndex: 0, paragraphIndex: 0, charOffset: 0 };
  const base = { shape: "digit-hangul", scope: "current-section", restart: true, startNumber: 1 };
  assert.throws(() => applyOutlineShape(adapter, caret, { ...base, shape: "nope" }), /개요 번호 모양/);
  for (const startNumber of [0, -1, OUTLINE_START_MAX + 1, 1.5, Number.NaN, 1e9]) {
    assert.throws(() => applyOutlineShape(adapter, caret, { ...base, startNumber }), /시작 번호/, `${startNumber}`);
  }
  assert.equal(calls, 0, "no numbering definition was made");
  assert.doesNotThrow(() => applyOutlineShape(adapter, caret, { ...base, startNumber: OUTLINE_START_MAX }));
  assert.equal(calls, 1);
  doc.free();
});

// ─── 눈금자 ─────────────────────────────────────────────────────────────────────────────────

function fakeRulerHost(stored = {}) {
  const items = { h: [], v: [] };
  const make = () => ({ checked: null, active: null, classList: { toggle(_, force) { this.owner.active = force; }, owner: null }, setAttribute(name, value) { if (name === "aria-checked") this.checked = value; } });
  for (const axis of ["h", "v"]) { const item = make(); item.classList.owner = item; items[axis].push(item); }
  const store = new Map(Object.entries(stored));
  let resizes = 0;
  return {
    items,
    store,
    get resizes() { return resizes; },
    root: { dataset: {} },
    menuItems: (axis) => items[axis],
    storage: () => ({ getItem: (key) => store.get(key) ?? null, setItem: (key, value) => store.set(key, value) }),
    notifyResize: () => { resizes += 1; },
  };
}

test("the two rulers are shown at the start, toggle on their own, are remembered, and tell the layout when they change", async () => {
  const { initRulers, toggleRuler, readRuler, setRuler, RULER_STORAGE_KEYS, RULER_COMMAND_IDS, horizontalRulerCommand, verticalRulerCommand } = await loadTs("apps/hwp-studio/src/ui/rulers.ts");
  const host = fakeRulerHost();
  initRulers(host);
  assert.deepEqual([host.root.dataset.rulerH, host.root.dataset.rulerV], ["shown", "shown"]);
  assert.deepEqual([host.items.h[0].checked, host.items.v[0].checked], ["true", "true"]);
  assert.equal(toggleRuler("h", host), false);
  assert.deepEqual([host.root.dataset.rulerH, host.root.dataset.rulerV], ["hidden", "shown"], "the vertical ruler is not touched");
  assert.equal(host.items.h[0].checked, "false");
  assert.equal(host.items.v[0].checked, "true");
  assert.equal(host.store.get(RULER_STORAGE_KEYS.h), "hidden");
  assert.equal(host.resizes, 1);
  assert.equal(toggleRuler("h", host), true);
  assert.equal(host.root.dataset.rulerH, "shown");
  setRuler("v", false, host);
  const next = fakeRulerHost(Object.fromEntries(host.store));
  initRulers(next);
  assert.deepEqual([next.root.dataset.rulerH, next.root.dataset.rulerV], ["shown", "hidden"], "the choice comes back at the next start");
  // an unreadable store means shown, an unwritable one does not break the toggle
  const blocked = fakeRulerHost();
  blocked.storage = () => ({ getItem: () => { throw new Error("blocked"); }, setItem: () => { throw new Error("blocked"); } });
  assert.equal(readRuler("h", blocked), true);
  assert.doesNotThrow(() => setRuler("h", false, blocked));
  assert.equal(blocked.root.dataset.rulerH, "hidden");
  assert.deepEqual([RULER_COMMAND_IDS.h, RULER_COMMAND_IDS.v], ["view:h-ruler", "view:v-ruler"]);
  assert.deepEqual([horizontalRulerCommand.label, verticalRulerCommand.label], ["가로 눈금자", "세로 눈금자"]);
});

test("the ruler rules give the hidden ruler's room back to the page area", () => {
  const css = readText(path.join(REPO, "apps/hwp-studio/src/eo-overrides.css"));
  assert.match(css, /:root\[data-ruler-h="hidden"\] #editor-area \{\s*grid-template-rows: 0 minmax\(0, 1fr\);/);
  assert.match(css, /:root\[data-ruler-v="hidden"\] #editor-area \{\s*grid-template-columns: 0 minmax\(0, 1fr\) auto;/);
  assert.match(css, /:root\[data-ruler-h="hidden"\] #h-ruler,[\s\S]*?#ruler-corner \{\s*display: none;/);
});

// ─── 메뉴·단축키 연결 ───────────────────────────────────────────────────────────────────────

test("the official Ctrl+K chords and the Ctrl+N chords of 표 나누기·표 붙이기", async () => {
  const { createOfficialChordMatcher, OFFICIAL_CHORD_MAP_K, OWNED_CHORD_PREFIXES, OFFICIAL_SHORTCUT_LABELS } = await loadTs("apps/hwp-studio/src/command/official-shortcuts.ts");
  let clock = 1000;
  const matcher = createOfficialChordMatcher(() => clock);
  const key = (letter, ctrl = false, code = `Key${letter.toUpperCase()}`) => ({ key: letter, code, ctrlKey: ctrl, metaKey: false, altKey: false, shiftKey: false });
  const chord = (prefix, second) => { assert.equal(matcher.feed(key(prefix, true)), "arm"); clock += 100; return matcher.feed(key(second)); };
  assert.equal(chord("k", "d"), "insert:date-string");
  assert.equal(chord("k", "c"), "insert:date-code");
  assert.equal(chord("k", "f"), "insert:date-format");
  assert.equal(chord("k", "o"), "format:outline-shape");
  assert.equal(chord("k", "h"), "insert:hyperlink", "the chords upstream had stay");
  assert.equal(chord("k", "b"), "insert:bookmark");
  assert.equal(chord("k", "e"), "insert:field");
  assert.equal(chord("n", "a"), "table:split");
  assert.equal(chord("n", "z"), "table:attach");
  assert.equal(chord("n", "p"), "page:page-number");
  assert.equal(chord("m", "p"), "page:page-number");
  assert.equal(chord("m", "a"), null, "Ctrl+M,A is upstream's own chord, not ours");
  assert.equal(chord("k", "x"), null, "a letter that is no chord falls through");
  // Korean IME: the second key arrives as a jamo, the physical key says which one
  assert.equal(matcher.feed(key("ㅏ", true, "KeyK")), "arm");
  clock += 50;
  assert.equal(matcher.feed({ ...key("ㅇ", false, "KeyD") }), "insert:date-string");
  assert.equal(matcher.armedPrefix(), "K");
  // the chord times out
  assert.equal(matcher.feed(key("k", true)), "arm");
  clock += 2000;
  assert.equal(matcher.feed(key("d")), null);
  const byCode = (a, b) => a.localeCompare(b);
  assert.deepEqual([...OWNED_CHORD_PREFIXES].sort(byCode), ["K", "N"]);
  assert.deepEqual(Object.keys(OFFICIAL_CHORD_MAP_K).sort(byCode), ["B", "C", "D", "E", "F", "H", "N", "O"]);
  assert.equal(OFFICIAL_SHORTCUT_LABELS["table:split"], "Ctrl+N,A");
  assert.equal(OFFICIAL_SHORTCUT_LABELS["table:attach"], "Ctrl+N,Z");
});

test("the editor menu, the registry and the native bar carry the new commands in the official places", () => {
  const html = readText(path.join(REPO, "apps/hwp-studio/index.html"));
  const at = (needle) => {
    const index = html.indexOf(needle);
    assert.ok(index >= 0, needle);
    return index;
  };
  // 보기 > 문서 창 > 가로 눈금자·세로 눈금자 (check items)
  assert.match(html, /<span class="md-label">문서 창<\/span>[\s\S]*?role="menuitemcheckbox" aria-checked="true" data-cmd="view:h-ruler">[\s\S]*?가로 눈금자[\s\S]*?data-cmd="view:v-ruler">[\s\S]*?세로 눈금자/);
  // 입력 > 날짜/시간/파일 이름 > 문자열, 코드, 형식
  assert.match(html, /날짜\/시간\/파일 이름[\s\S]*?data-cmd="insert:date-string"[\s\S]*?날짜\/시간 문자열[\s\S]*?Ctrl\+K,D[\s\S]*?data-cmd="insert:date-code"[\s\S]*?Ctrl\+K,C[\s\S]*?data-cmd="insert:date-format"[\s\S]*?Ctrl\+K,F/);
  // 서식 > 개요 번호 모양 after the 글머리표 item, with its official key
  assert.ok(at('data-cmd="format:bullet-shape"') < at('data-cmd="format:outline-shape"') && at('data-cmd="format:outline-shape"') < at('data-cmd="format:level-increase"'));
  assert.match(html, /data-cmd="format:outline-shape">.*?개요 번호 모양<\/span><span class="md-shortcut">Ctrl\+K,O/);
  // 표 > 표 나누기, 표 붙이기 before 줄/칸 추가하기
  assert.ok(at('data-cmd="table:split"') < at('data-cmd="table:attach"') && at('data-cmd="table:attach"') < at('data-cmd="table:insert-row-col"'));
  assert.match(html, /data-cmd="table:split">.*?표 나누기<\/span><span class="md-shortcut">Ctrl\+N,A/);
  assert.match(html, /data-cmd="table:attach">.*?표 붙이기<\/span><span class="md-shortcut">Ctrl\+N,Z/);
  // 도구 > 정렬 (the official 도구 menu has it above 환경 설정)
  assert.ok(at('data-cmd="tool:sort"') < at('data-cmd="tool:options"'));
  const main = readText(path.join(REPO, "apps/hwp-studio/src/main.ts"));
  assert.match(main, /registry\.registerAll\(\[dateStringCommand, dateCodeCommand, dateFormatCommand, outlineShapeCommand, sortCommand[^\]]*\]\)/);
  assert.match(main, /registry\.registerAll\(\[horizontalRulerCommand, verticalRulerCommand\]\);\n[\s\S]*?initRulers\(\);/);
  const pipeline = readText(path.join(REPO, "apps/hwp-studio/src/embed/open-pipeline.ts"));
  assert.ok(pipeline.indexOf("refreshCodeFields(codeEngine, new Date(), wasm.fileName)") < pipeline.indexOf("await getCanvasView()?.loadDocument()"), "the date codes are written again before the first page is drawn");
  const nativeJs = readText(path.join(REPO, "crates/consorsoffice-app/ui/native-menu-hwp.js"));
  for (const [id, command] of [
    ["view:h-ruler", "view:h-ruler"], ["view:v-ruler", "view:v-ruler"], ["insert:date-string", "insert:date-string"],
    ["insert:date-code", "insert:date-code"], ["insert:date-format", "insert:date-format"], ["format:outline-shape", "format:outline-shape"],
    ["tool:sort", "tool:sort"], ["table:hwp-split", "table:split"], ["table:hwp-attach", "table:attach"],
  ]) {
    assert.ok(nativeJs.includes(`"${id}": "${command}"`), `${id} runs ${command}`);
    assert.match(nativeJs, new RegExp(`EDITOR_ONLY_IDS[\\s\\S]*"${id}"`));
  }
  const layout = readText(path.join(REPO, "crates/consorsoffice-desktop/src/native_menu/layout/hwp.rs"));
  assert.match(layout, /title: "날짜\/시간\/파일 이름"/);
  assert.match(layout, /title: "문서 창"/);
  const items = readText(path.join(REPO, "crates/consorsoffice-desktop/src/native_menu/items_hwp.rs"));
  for (const label of ["가로 눈금자", "세로 눈금자", "날짜/시간 문자열", "날짜/시간 코드", "날짜/시간 형식", "개요 번호 모양", "표 붙이기", "정렬"]) {
    assert.ok(items.includes(`"${label}"`), label);
  }
  // the editor commands exist in apps/hwp-studio/src
  for (const file of ["date-time", "date-time-model", "outline", "outline-model", "sort", "sort-model"]) {
    assert.ok(fs.existsSync(path.join(COMMAND_DIR, `${file}.ts`)), file);
  }
  assert.ok(fs.existsSync(path.join(REPO, "apps/hwp-studio/src/ui/rulers.ts")));
});
