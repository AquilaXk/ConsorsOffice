// 한글 창 메뉴 묶음 2 (PD-452): 파일 이름 넣기, 개요 적용/해제, 글자 겹치기, 글자 바꾸기(대문자/소문자·전각/반각·일어).
// 모델과 편집기 명령은 소스 그대로 불러오고, 엔진은 네이티브 Rust hwp2x 세션 IPC(hwp_session)를 쓴다.
// 저장은 HWP 5.0 OLE2와 HWPX(KS X 6101)로 하고 다시 열어 비교한다.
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
import { scannedWork } from "./test-support/scanned-work.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

async function loadTs(rel) {
  const file = path.join(REPO, rel);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "eo-pd452-"));
  const out = path.join(dir, path.basename(rel).replace(/\.ts$/, ".mjs"));
  const resolved = readText(file).replace(/from\s+['"](\.\.?\/[^'"]+\.ts)['"]/g, (_, spec) => `from ${JSON.stringify(pathToFileURL(path.resolve(path.dirname(file), spec)).href)}`);
  fs.writeFileSync(out, stripTypeScriptTypes(resolved));
  return import(pathToFileURL(out).href);
}

async function loadEngine() {
  return loadNativeHwpEngine();
}

const COMMAND = "apps/hwp-studio/src/command";
const formats = (doc) => [["hwp", doc.exportHwp()], ["hwpx", doc.exportHwpx()]];
const blank = (engine, text) => {
  const doc = engine.HwpDocument.createBlank();
  doc.executeCommandJson(JSON.stringify({ InsertText: { section: 0, paragraph: 0, char_offset: 0, text } }));
  return doc;
};

// ─── 파일 이름 넣기 ─────────────────────────────────────────────────────────────────────────

test("a file name code is a %pat field that survives HWP and HWPX roundtrip and updates via setCodeFieldTexts", async () => {
  const engine = await loadEngine();
  const doc = blank(engine, "앞뒤");
  const body = JSON.parse(doc.insertFileNameField(0, 0, 1, true, "보고서.hwp"));
  assert.deepEqual([body.ok, body.charOffset], [true, 1 + "보고서.hwp".length], "the caret comes back right after the name");
  assert.equal(doc.getTextRange(0, 0, 0, 40), "앞보고서.hwp뒤");
  assert.deepEqual(JSON.parse(doc.fieldListJson()), ["%pat"]);
  for (const [name, bytes] of formats(doc)) {
    const reopened = new engine.HwpDocument(bytes);
    assert.equal(reopened.getTextRange(0, 0, 0, 40), "앞보고서.hwp뒤", name);
    reopened.free();
  }
  assert.equal(JSON.parse(doc.setCodeFieldTexts(JSON.stringify([[0, "새보고서.hwp"]]))).changed, 1);
  assert.equal(doc.getTextRange(0, 0, 0, 40), "앞새보고서.hwp뒤");
  doc.free();
});

test("the engine refuses a hostile file name code: control-character text or invalid paragraph", async () => {
  const engine = await loadEngine();
  const doc = blank(engine, "본문");
  assert.throws(() => doc.insertFileNameField(0, 0, 0, false, "a\u0000b"), "a control character");
  assert.throws(() => doc.insertFileNameField(0, 0, 0, false, "a\nb"));
  assert.throws(() => doc.insertFileNameField(0, 9, 0, false, "x"), "no such paragraph");
  assert.deepEqual(JSON.parse(doc.fieldListJson()), [], "a refusal changes nothing");
  const first = JSON.parse(doc.insertFileNameField(0, 0, 0, false, "a.hwp"));
  assert.equal(JSON.parse(doc.insertFileNameField(0, 0, first.charOffset, false, "b.hwp")).ok, true, "right after it is a place of its own");
  assert.deepEqual(JSON.parse(doc.fieldListJson()), ["%pat", "%pat"]);
  doc.free();
});

test("the refresh writes the file name into the $F codes only, together with the date codes, and the codes of another program stay", async () => {
  const engine = await loadEngine();
  const { refreshCodeFields, FILE_NAME_COMMAND, FILE_NAME_TEXT_MAX_CHARS } = await loadTs(`${COMMAND}/date-time-model.ts`);
  assert.equal(FILE_NAME_COMMAND, "$F");
  const calls = [];
  const fake = (list) => ({ getFieldList: () => JSON.stringify(list), setCodeFieldTexts: (pairs) => (calls.push(JSON.parse(pairs)), JSON.stringify({ ok: true, changed: JSON.parse(pairs).length })) });
  const list = [
    { fieldType: "path", cellField: false, command: "$F", value: "옛이름.hwp" },
    { fieldType: "path", cellField: false, command: "$F", value: "새이름.hwp" },
    { fieldType: "path", cellField: false, command: "$P", value: "made by another program" },
    { fieldType: "path", cellField: true, command: "$F", value: "cell field" },
    { fieldType: "date", cellField: false, command: "yyyy-MM-dd", value: "2020-01-01" },
  ];
  assert.equal(refreshCodeFields(fake(list), new Date(2026, 11, 4), "새이름.hwp"), 2);
  assert.deepEqual(calls, [[[0, "새이름.hwp"], [4, "2026-12-04"]]], "one call, the date and the name");
  calls.length = 0;
  assert.equal(refreshCodeFields(fake(list), new Date(2026, 11, 4), ""), 1, "no file name: only the date");
  assert.equal(refreshCodeFields(fake(list), new Date(2026, 11, 4), "x".repeat(FILE_NAME_TEXT_MAX_CHARS + 1)), 1, "a name the engine would refuse is not written");
  assert.equal(refreshCodeFields(fake(list), new Date(2026, 11, 4), "a\nb"), 1, "nor one with a control character");
  // Real engine: insertFileNameField + setCodeFieldTexts roundtrip
  const doc = blank(engine, "앞뒤");
  doc.insertFileNameField(0, 0, 1, false, "옛이름.hwp");
  assert.equal(JSON.parse(doc.setCodeFieldTexts(JSON.stringify([[0, "새이름.hwp"]]))).changed, 1);
  assert.equal(doc.getTextRange(0, 0, 0, 40), "앞새이름.hwp뒤");
  for (const [name, bytes] of formats(doc)) {
    const reopened = new engine.HwpDocument(bytes);
    assert.equal(reopened.getTextRange(0, 0, 0, 40), "앞새이름.hwp뒤", name);
    reopened.free();
  }
  doc.free();
});

// ─── 개요 적용/해제 ─────────────────────────────────────────────────────────────────────────

test("개요 적용/해제 plans outline styles and toggles heading level in hwp2x", async () => {
  const engine = await loadEngine();
  const { planOutlineToggle, isOutlineStyleName } = await loadTs(`${COMMAND}/outline-toggle-model.ts`);
  const sampleStyles = [
    { id: 0, name: "바탕글" },
    { id: 1, name: "개요 1" },
  ];
  const on = planOutlineToggle(sampleStyles, false);
  assert.equal(on.on, true);
  assert.equal(on.styleId, 1);
  const off = planOutlineToggle(sampleStyles, true);
  assert.deepEqual([off.on, off.styleId], [false, 0]);
  assert.match(planOutlineToggle([{ id: 0, name: "바탕글" }], false).error, /개요 1 스타일이 없어/);
  assert.equal(planOutlineToggle([{ id: 7, name: "본문" }], true).styleId, 0, "no 바탕글: style 0");
  assert.deepEqual(["개요 1", "개요1", "개요 7", "개요 10", "본문"].map((name) => isOutlineStyleName(name)), [true, true, true, false, false]);

  const doc = blank(engine, "제목");
  assert.equal(JSON.parse(doc.applyParaFormatJson(JSON.stringify({ section: 0, paragraph: 0, headingLevel: 1 }))).ok, true);
  const outline = JSON.parse(doc.readDocumentOutline(64, 4096));
  assert.equal(outline.length, 1);
  assert.equal(outline[0].level, 1);
  assert.equal(outline[0].text, "제목");
  assert.equal(JSON.parse(doc.applyParaFormatJson(JSON.stringify({ section: 0, paragraph: 0, headingLevel: 0 }))).ok, true);
  assert.deepEqual(JSON.parse(doc.readDocumentOutline(64, 4096)), []);
  doc.free();
});

// ─── 글자 겹치기 ────────────────────────────────────────────────────────────────────────────

test("the overlap dialog maps its choices to the engine's values and refuses what the official dialog does not take", async () => {
  const { overlapJson, cleanOverlapText, OVERLAP_MAX_CHARS, OVERLAP_SHAPES, OVERLAP_OTHER_SHAPES, OVERLAP_SIZE_PERCENTS } = await loadTs(`${COMMAND}/overlap-model.ts`);
  assert.equal(OVERLAP_MAX_CHARS, 9);
  assert.deepEqual(OVERLAP_SHAPES.map((s) => s.label), ["원 문자", "반전된 원 문자", "사각형 문자", "반전된 사각형 문자"]);
  assert.deepEqual(OVERLAP_SHAPES.map((s) => s.code), [1, 2, 3, 4]);
  assert.ok(OVERLAP_OTHER_SHAPES.every((s) => s.code >= 5 && s.code <= 13));
  const base = { text: "12", kind: "shape", shape: 2, overlapInside: false, sizePercent: 100 };
  assert.deepEqual(JSON.parse(overlapJson(base)), { text: "12", shape: 2, innerSize: 0, overlap: false });
  assert.deepEqual(JSON.parse(overlapJson({ ...base, sizePercent: 80, overlapInside: true })), { text: "12", shape: 2, innerSize: -2, overlap: true });
  assert.deepEqual(JSON.parse(overlapJson({ ...base, kind: "letters", sizePercent: 80 })), { text: "12", shape: 0, innerSize: 0, overlap: true }, "글자끼리 겹치기 has no shape and no size");
  assert.equal(cleanOverlapText(" 1 2\t3\n"), "123", "a blank is dropped");
  assert.deepEqual(JSON.parse(overlapJson({ ...base, text: "1 2" })).text, "12");
  assert.equal(JSON.parse(overlapJson({ ...base, text: "😀한1" })).text, "😀한1", "a character outside the BMP counts as one");
  assert.doesNotThrow(() => overlapJson({ ...base, text: "123456789" }));
  assert.throws(() => overlapJson({ ...base, text: "1234567890" }), /아홉 글자/);
  assert.throws(() => overlapJson({ ...base, text: "😀".repeat(10) }), /아홉 글자/);
  assert.throws(() => overlapJson({ ...base, text: "" }), /아홉 글자/);
  assert.throws(() => overlapJson({ ...base, text: " \t " }), /아홉 글자/);
  assert.throws(() => overlapJson({ ...base, text: "a\u0000b" }), /제어 문자/);
  assert.throws(() => overlapJson({ ...base, shape: 0 }), /모양/);
  assert.throws(() => overlapJson({ ...base, shape: 99 }), /모양/);
  assert.throws(() => overlapJson({ ...base, sizePercent: 160 }), /크기/);
  assert.ok(OVERLAP_SIZE_PERCENTS.every((p) => (p - 100) / 10 >= -8 && (p - 100) / 10 <= 5), "every size is inside the engine's -8..5 steps (PD-459)");
});

test("글자 겹치기 inserts an overlap control in the body, survives HWP and HWPX export, and refuses bad bounds", async () => {
  const engine = await loadEngine();
  const { insertOverlapAtCaret } = await loadTs(`${COMMAND}/overlap-model.ts`);
  const doc = blank(engine, "앞뒤");
  const choice = { text: "12", kind: "shape", shape: 2, overlapInside: false, sizePercent: 90 };
  const adapter = {
    insertCharOverlap: (section, para, charOffset, json) => {
      const spec = JSON.parse(json);
      return doc.insertCharOverlap(section, para, charOffset, spec.text, spec.shape, spec.innerSize, spec.overlap);
    },
  };
  insertOverlapAtCaret(adapter, { sectionIndex: 0, paragraphIndex: 0, charOffset: 1 }, choice);
  for (const [name, bytes] of formats(doc)) {
    const reopened = new engine.HwpDocument(bytes);
    assert.ok(reopened.renderPageSvg(0, false).includes("<svg"), name);
    reopened.free();
  }
  assert.throws(() => doc.insertCharOverlap(0, 0, 0, "1234567890", 1, 0, false));
  assert.throws(() => doc.insertCharOverlap(0, 0, 0, "1", 14, 0, false));
  assert.throws(() => doc.insertCharOverlap(0, 0, 0, "1", 1, 6, false));
  assert.throws(() => insertOverlapAtCaret(adapter, { sectionIndex: 0, paragraphIndex: 0, parentParaIndex: 0, charOffset: 0, cellPath: [{}, {}] }, choice), /표 안의 표/);
  doc.free();
});

// ─── 글자 바꾸기 ────────────────────────────────────────────────────────────────────────────

test("대문자/소문자 바꾸기: the six official ways, English letters only", async () => {
  const { convertCase, CASE_MODES } = await loadTs(`${COMMAND}/char-convert-model.ts`);
  assert.deepEqual(CASE_MODES.map(([, label]) => label), [
    "모두 대문자로", "모두 소문자로", "대소문자 서로 바꿈", "단어 첫 글자만 대문자로", "문장 첫 글자를 대문자로", "문장 첫 글자만 대문자로",
  ]);
  const text = "hello WORLD. this is ÄÖ and 한글 abc! next one?  third";
  assert.equal(convertCase(text, "upper"), "HELLO WORLD. THIS IS ÄÖ AND 한글 ABC! NEXT ONE?  THIRD", "ÄÖ and the hangul stay");
  assert.equal(convertCase(text, "lower"), "hello world. this is ÄÖ and 한글 abc! next one?  third");
  assert.equal(convertCase("aBc XyZ", "swap"), "AbC xYz");
  assert.equal(convertCase("hELLO wORLD it's", "word-first"), "Hello World It'S", "a word is a run of letters");
  assert.equal(convertCase(text, "sentence-first"), "Hello WORLD. This is ÄÖ and 한글 abc! Next one?  Third", "the first letter of each sentence, the rest as it is");
  assert.equal(convertCase(text, "sentence-first-only"), "Hello world. This is ÄÖ and 한글 abc! Next one?  Third", "the first letter of each sentence, the rest in lower case");
  assert.equal(convertCase('"quoted" start', "sentence-first"), '"Quoted" start', "an opening quote does not end the start of a sentence");
  assert.equal(convertCase("가 hello", "sentence-first"), "가 hello", "a sentence that starts with another script has no first English letter");
  assert.equal(convertCase("a.b c", "sentence-first"), "A.b c", "a full stop with no blank after it ends no sentence");
  assert.equal(convertCase("", "upper"), "");
});

test("전각/반각 바꾸기: the five targets both ways, one character for one character", async () => {
  const { convertWidth, WIDTH_TARGETS } = await loadTs(`${COMMAND}/char-convert-model.ts`);
  assert.deepEqual(WIDTH_TARGETS.map(([, label]) => label), ["숫자", "영문자", "기호", "가타카나", "한글 자모"]);
  const only = (key) => ({ digits: false, letters: false, symbols: false, katakana: false, jamo: false, [key]: true });
  const all = { digits: true, letters: true, symbols: true, katakana: true, jamo: true };
  assert.equal(convertWidth("A1 b2!가", "full", only("digits")), "A１ b２!가");
  assert.equal(convertWidth("A1 b2!가", "full", only("letters")), "Ａ1 ｂ2!가");
  assert.equal(convertWidth("A1 b2!가", "full", only("symbols")), "A1　b2！가", "the blank is a symbol: it becomes the full-width blank");
  assert.equal(convertWidth("A１ ｂ２！가", "half", all), "A1 b2!가", "and back");
  assert.equal(convertWidth("ｱｲｳ｡ｰ", "full", only("katakana")), "アイウ。ー");
  assert.equal(convertWidth("アイウ。ー", "half", only("katakana")), "ｱｲｳ｡ｰ");
  assert.equal(convertWidth("ｶﾞ", "full", only("katakana")), "カ゛", "the voiced mark is the full-width mark");
  assert.equal(convertWidth("ガ", "half", only("katakana")), "ガ", "a voiced katakana has no one-character half-width form: it is left");
  assert.equal(convertWidth("ﾡﾢ", "full", only("jamo")), "ㄱㄲ");
  assert.equal(convertWidth("ㄱㄲ", "half", only("jamo")), "ﾡﾢ");
  assert.equal(convertWidth("가한자漢", "full", all), "가한자漢", "hangul and hanja have no other width and stay");
  assert.equal(convertWidth("A1", "full", { digits: false, letters: false, symbols: false, katakana: false, jamo: false }), "A1", "no target, no change");
  // every conversion keeps the number of characters, for every code point of the BMP range it handles
  for (let code = 0x20; code <= 0xffdc; code += 1) {
    if (code >= 0xd800 && code <= 0xdfff) continue;
    const c = String.fromCharCode(code);
    for (const way of ["half", "full"]) assert.equal([...convertWidth(c, way, all)].length, 1, `U+${code.toString(16)} ${way}`);
  }
});

test("일어 바꾸기: hiragana and katakana both ways, full-width only", async () => {
  const { convertKana, KANA_DIRECTIONS } = await loadTs(`${COMMAND}/char-convert-model.ts`);
  assert.deepEqual(KANA_DIRECTIONS.map(([, label]) => label), ["히라가나를 가타카나로", "가타카나를 히라가나로"]);
  assert.equal(convertKana("ひらがな ゔゝ abc 漢字 カタカナ", "to-katakana"), "ヒラガナ ヴヽ abc 漢字 カタカナ");
  assert.equal(convertKana("ヒラガナ ヴヽ abc 漢字 ひらがな", "to-hiragana"), "ひらがな ゔゝ abc 漢字 ひらがな");
  assert.equal(convertKana("ｶﾀｶﾅ ー", "to-hiragana"), "ｶﾀｶﾅ ー", "half-width katakana is left (the help page: change the width first)");
  const every = Array.from({ length: 0x3100 - 0x3000 }, (_, i) => String.fromCharCode(0x3000 + i)).join("");
  for (const way of ["to-katakana", "to-hiragana"]) assert.equal([...convertKana(every, way)].length, [...every].length);
});

test("the block of a conversion is bounded: paragraphs and characters, and the conversion never changes the length", async () => {
  const { convertSlices, convertCase, CONVERT_MAX_PARAGRAPHS, CONVERT_MAX_CHARS } = await loadTs(`${COMMAND}/char-convert-model.ts`);
  const slice = (text, paragraph = 0) => ({ paragraph, start: 0, text });
  const upper = (text) => convertCase(text, "upper");
  assert.deepEqual(convertSlices([slice("abc"), slice("ABC", 1), slice("가", 2)], upper).map(({ slice: s, text }) => [s.paragraph, text]), [[0, "ABC"]], "only a changed paragraph is listed");
  assert.throws(() => convertSlices(Array.from({ length: CONVERT_MAX_PARAGRAPHS + 1 }, (_, i) => slice("a", i)), upper), /문단까지/);
  assert.throws(() => convertSlices([slice("a".repeat(CONVERT_MAX_CHARS + 1))], upper), /자까지/);
  assert.equal(convertSlices(Array.from({ length: CONVERT_MAX_PARAGRAPHS }, (_, i) => slice("a", i)), upper).length, CONVERT_MAX_PARAGRAPHS);
  assert.throws(() => convertSlices([slice("abc")], () => "ab"), /글자 수/, "a conversion that changes the length is refused");
  assert.throws(() => convertSlices([slice("😀")], () => "xy"), /글자 수/, "an astral character counts once");
  assert.equal(convertSlices([slice("😀")], () => "x").length, 1, "and one for one is fine");
  // a large block converts in one linear pass over its characters
  const text = "hello world. ".repeat(100_000);
  const { result: big, scanned } = scannedWork(() => convertSlices([slice(text)], (part) => convertCase(part, "sentence-first-only")));
  assert.equal(big.length, 1);
  assert.equal(big[0].text.length, text.length);
  assert.equal(big[0].text.slice(0, 26), "Hello world. Hello world. ");
  assert.ok(scanned <= 4 * text.length, `scanned ${scanned} characters of ${text.length}`);
});

test("글자 바꾸기 changes characters in place via hwp2x convertParagraphChars, enforces 1-to-1 length, and survives HWP/HWPX roundtrip", async () => {
  const engine = await loadEngine();
  const { convertCase } = await loadTs(`${COMMAND}/char-convert-model.ts`);
  const doc = blank(engine, "abcdef ghijklmnop");
  const length = doc.paragraphLength(0, 0);
  const beforeText = doc.getTextRange(0, 0, 0, length);
  assert.equal(beforeText, "abcdef ghijklmnop");
  const upper = convertCase(beforeText, "upper");
  assert.equal(JSON.parse(doc.convertParagraphChars(0, 0, upper)).ok, true);
  assert.equal(doc.getTextRange(0, 0, 0, length), "ABCDEF GHIJKLMNOP");
  for (const [name, bytes] of formats(doc)) {
    const reopened = new engine.HwpDocument(bytes);
    assert.equal(reopened.getTextRange(0, 0, 0, length), "ABCDEF GHIJKLMNOP", name);
    reopened.free();
  }
  // Length mismatch and out-of-range fail closed without modifying text
  assert.throws(() => doc.convertParagraphChars(0, 0, "SHORT"));
  assert.throws(() => doc.convertParagraphChars(0, 9, "x"));
  assert.throws(() => doc.convertParagraphChars(7, 0, "x"));
  assert.equal(doc.getTextRange(0, 0, 0, length), "ABCDEF GHIJKLMNOP");
  doc.free();
});

test("한자로 바꾸기·한글로 바꾸기·간체/번체 바꾸기 convert through the Unihan tables (PD-1117)", async () => {
  const {
    convertHanja,
    convertScript,
    convertHanjaToHangul,
    convertHangulOptions,
    formatHanjaOutput,
    hanjaCandidatesForSyllable,
    HANJA_DIRECTIONS,
    SCRIPT_DIRECTIONS,
    HANJA_INPUT_FORMATS,
    HANGUL_CONVERT_METHODS,
    HANGUL_DISPLAY_FORMATS,
  } = await loadTs(`${COMMAND}/char-convert-model.ts`);
  assert.deepEqual(HANJA_DIRECTIONS.map(([id]) => id), ["to-hanja", "to-hangul"]);
  assert.deepEqual(SCRIPT_DIRECTIONS, [["to-traditional", "간체를 번체로"], ["to-simplified", "번체를 간체로"]]);
  assert.equal(HANJA_INPUT_FORMATS.length, 5);
  assert.deepEqual(HANGUL_CONVERT_METHODS, [["hanja", "한자를 한글로"], ["gugyeol", "구결을 한글로"]]);
  assert.deepEqual(HANGUL_DISPLAY_FORMATS, [["hangul", "한글"], ["hanja-paren-hangul", "漢字(한글)"]]);
  assert.equal(convertHanja("大韓民國 學校 學生", "to-hangul"), "대한민국 학교 학생");
  assert.equal(convertHanjaToHangul("大韓民國 學校", "hanja", "hangul"), "대한민국 학교");
  assert.equal(convertHanjaToHangul("大韓民國 學校", "hanja", "hanja-paren-hangul"), "大韓民國(대한민국) 學校(학교)");
  assert.equal(convertHangulOptions("大韓民國 學校", { convertHanja: true, convertGugyeol: true, display: "hangul" }), "대한민국 학교");
  assert.equal(convertHangulOptions("大韓民國 學校", { convertHanja: false, convertGugyeol: true, display: "hangul" }), "大韓民國 學校");
  assert.equal(convertHangulOptions("大韓民國 學校", { convertHanja: true, convertGugyeol: false, display: "hanja-paren-hangul" }), "大韓民國(대한민국) 學校(학교)");
  assert.equal(convertHanja("한", "to-hanja"), "汗");
  const hanCandidates = hanjaCandidatesForSyllable("한");
  assert.ok(hanCandidates.length > 5, "한 has multiple Unihan Hanja candidates");
  assert.equal(hanCandidates[0], "汗", "representative Hanja comes first");
  assert.ok(hanCandidates.includes("韓"), "韓 is included in inverted Unihan candidates");
  assert.equal(formatHanjaOutput("한", "韓", "hanja"), "韓");
  assert.equal(formatHanjaOutput("한", "韓", "hanja-paren-hangul"), "韓(한)");
  assert.equal(formatHanjaOutput("한", "韓", "hangul-paren-hanja"), "한(韓)");
  assert.equal(formatHanjaOutput("한", "韓", "hanja-hangul"), "韓한");
  assert.equal(formatHanjaOutput("한", "韓", "hangul-hanja"), "한韓");
  assert.equal(convertScript("漢字 學校 學生", "to-simplified"), "汉字 学校 学生");
  assert.equal(convertScript("汉字 学校 学生", "to-traditional"), "漢字 學校 學生");
  assert.equal(convertHanja("abc 123 한글", "to-hanja").length, "abc 123 한글".length, "one character maps to one character");
  assert.equal(convertScript("abc 123", "to-simplified"), "abc 123", "non-Han characters stay");
});

test("the editor module builds one whole-paragraph request per changed slice, with the converted part put back in its place", async () => {
  // char-convert.ts imports the editor's dialog kit and cannot load outside the bundle (the WebKit steps run it); its source is checked here
  const source = readText(path.join(REPO, `${COMMAND}/char-convert.ts`));
  assert.match(source, /convertParagraphChars\(requests\)/);
  assert.match(source, /chars\.splice\(slice\.start, \[\.\.\.slice\.text\]\.length, \.\.\.text\)/);
  assert.match(source, /textbox: block\.kind === 'cell' && block\.textbox/);
  assert.match(source, /orderDialogFooterCancelFirst\(this\.dialog\)/, "all character-conversion dialogs order footer cancel -> primary");
  assert.doesNotMatch(source, /\.replaceText\(|replaceTextInCell|runInBatch/, "the block is no longer written with replaceText");
  const fileNameSource = readText(path.join(REPO, `${COMMAND}/file-name.ts`));
  assert.match(fileNameSource, /orderDialogFooterCancelFirst\(this\.dialog\)/, "file-name dialog orders footer cancel -> primary");
});

// ─── 메뉴·단축키 연결 ───────────────────────────────────────────────────────────────────────

test("the editor menu, the registry, the shortcut and the native bar carry the new commands in the official places", async () => {
  const html = readText(path.join(REPO, "apps/hwp-studio/index.html"));
  const at = (needle) => {
    const index = html.indexOf(needle);
    assert.ok(index >= 0, needle);
    return index;
  };
  // 입력 > 날짜/시간/파일 이름 > 파일 이름 넣기, then 글자 겹치기 right after that submenu
  assert.match(html, /날짜\/시간\/파일 이름[\s\S]*?data-cmd="insert:date-format"[\s\S]*?data-cmd="insert:file-name">[\s\S]*?파일 이름 넣기<\/span><\/div>\s*<\/div>\s*<\/div>\s*<div class="md-item" data-cmd="insert:char-overlap">[\s\S]*?글자 겹치기/);
  // 서식 > 개요 번호 모양, 개요 적용/해제 (Ctrl+Insert), before 한 수준 증가
  assert.ok(at('data-cmd="format:outline-shape"') < at('data-cmd="format:outline-toggle"') && at('data-cmd="format:outline-toggle"') < at('data-cmd="format:level-increase"'));
  assert.match(html, /data-cmd="format:outline-toggle">.*?개요 적용\/해제<\/span><span class="md-shortcut">Ctrl\+Insert/);
  // 편집 > 글자 바꾸기 > 대문자/소문자, 전각/반각, 일어 after the find group
  assert.match(html, /data-cmd="edit:goto">[\s\S]*?<span class="md-label">글자 바꾸기<\/span>[\s\S]*?data-cmd="edit:change-case"[\s\S]*?대문자\/소문자 바꾸기[\s\S]*?data-cmd="edit:change-width"[\s\S]*?전각\/반각 바꾸기[\s\S]*?data-cmd="edit:change-japanese"[\s\S]*?일어 바꾸기/);
  const main = readText(path.join(REPO, "apps/hwp-studio/src/main.ts"));
  assert.match(main, /registry\.registerAll\(\[fileNameCommand, overlapCommand, outlineToggleCommand, changeCaseCommand, changeWidthCommand, changeKanaCommand\]\)/);
  const { applyOfficialShortcuts } = await loadTs(`${COMMAND}/official-shortcuts.ts`);
  const shortcuts = [];
  applyOfficialShortcuts(shortcuts, { get: () => undefined, register: () => assert.fail("no registration") });
  assert.ok(shortcuts.some(([def, id]) => id === "format:outline-toggle" && def.key === "insert" && def.ctrl && !def.alt && !def.shift), "Ctrl+Insert runs 개요 적용/해제");
  const nativeJs = readText(path.join(REPO, "crates/consorsoffice-app/ui/native-menu-hwp.js"));
  for (const id of ["format:outline-toggle", "insert:file-name", "insert:char-overlap", "edit:change-case", "edit:change-width", "edit:change-japanese", "edit:change-hanja", "edit:change-hangul"]) {
    assert.ok(nativeJs.includes(`"${id}": "${id}"`), `${id} runs the editor command of the same name`);
    assert.match(nativeJs, new RegExp(`EDITOR_ONLY_IDS[\\s\\S]*"${id}"`));
  }
  assert.ok(nativeJs.includes('"edit:change-script": "edit:change-simplified-traditional"'), "the shorter native id runs 간체/번체 바꾸기");
  assert.match(nativeJs, /EDITOR_ONLY_IDS[\s\S]*"edit:change-script"/);
  const layout = readText(path.join(REPO, "crates/consorsoffice-desktop/src/native_menu/layout/hwp.rs"));
  assert.match(layout, /title: "글자 바꾸기"/);
  assert.match(layout, /"insert:file-name",\n\s*\],/);
  const items = readText(path.join(REPO, "crates/consorsoffice-desktop/src/native_menu/items_hwp.rs"));
  for (const label of ["파일 이름 넣기", "글자 겹치기", "개요 적용/해제", "대문자/소문자 바꾸기", "전각/반각 바꾸기", "일어 바꾸기", "한자로 바꾸기", "한글로 바꾸기", "간체/번체 바꾸기"]) assert.ok(items.includes(`"${label}"`), label);
  for (const file of ["file-name", "overlap", "overlap-model", "outline-toggle", "outline-toggle-model", "char-convert", "char-convert-model"]) {
    assert.ok(fs.existsSync(path.join(REPO, `${COMMAND}/${file}.ts`)), file);
  }
});
