// HWP 날짜/시간·정렬·개요 번호(PD-459) contract: the official Korean help page has no format-string grammar and
// only the 15 한국 base format examples; the four other country lists, the sort list's number format and the
// outline shape default list have no official Korean names. The current values stay and the parity rows record
// the missing evidence without inventing replacement names.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { stripTypeScriptTypes } from "node:module";
import { checkParitySummary } from "./parity-summary-rule.mjs";
import { readText } from "./test-support/read-text.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readText(path.join(REPO, rel));

async function loadTs(rel) {
  const file = path.join(REPO, rel);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "eo-hwp-date-sort-outline-"));
  const out = path.join(dir, path.basename(rel).replace(/\.ts$/, ".mjs"));
  const resolved = readText(file).replace(/from\s+['"](\.\.?\/[^'"]+\.ts)['"]/g, (_, spec) => `from ${JSON.stringify(pathToFileURL(path.resolve(path.dirname(file), spec)).href)}`);
  fs.writeFileSync(out, stripTypeScriptTypes(resolved));
  return import(pathToFileURL(out).href);
}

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

test("the date lists keep the official 15 한국 formats, the four country lists with no official names, and our format grammar", async () => {
  const { DATE_COUNTRIES, DEFAULT_DATE_FORMAT, DEFAULT_DATE_CHOICE, formatDateTime, findCountry } = await loadTs("apps/hwp-studio/src/command/date-time-model.ts");
  assert.deepEqual(DATE_COUNTRIES.map((country) => [country.id, country.label]), [
    ["ko", "한국"],
    ["en", "미국"],
    ["ja", "일본"],
    ["zh", "중국"],
    ["tw", "대만"],
  ]);
  const korea = findCountry("ko");
  assert.deepEqual(korea.formats, OFFICIAL_KOREA.map(([format]) => format));
  for (const [format, text] of OFFICIAL_KOREA) assert.equal(formatDateTime(format, FRIDAY), text, format);
  assert.equal(korea.formats.length, 15);
  assert.equal(korea.legacyFormats.length, 8);
  assert.ok(korea.legacyFormats.every((format) => !korea.formats.includes(format)));
  assert.equal(DEFAULT_DATE_FORMAT, "yyyy년 MM월 dd일 dddd");
  assert.deepEqual(DEFAULT_DATE_CHOICE, { country: "ko", format: DEFAULT_DATE_FORMAT });

  // The official help page lists only the 한국 examples; the other four lists are our values and have no official names.
  assert.deepEqual(findCountry("en").formats, ["M/d/yyyy", "MM/dd/yyyy", "MMMM d, yyyy", "dddd, MMMM d, yyyy", "yyyy.MM.dd", "M/d/yyyy h:mm tt"]);
  assert.deepEqual(findCountry("ja").formats, ["yyyy年M月d日", "yyyy年M月d日 (ddd)", "yyyy年M月d日 dddd", "yyyy年MM月dd日 HH:mm"]);
  assert.deepEqual(findCountry("zh").formats, ["yyyy年MM月dd日", "yyyy年MM月dd日 dddd", "yyyy-M-d", "yyyy年M月d日 tt h:mm"]);
  assert.deepEqual(findCountry("tw").formats, ["yyyy年MM月dd日 (ddd)", "yyyy/MM/dd dddd", "yyyy/M/d", "yyyy/M/d tt h:mm"]);
  assert.ok(DATE_COUNTRIES.every((country) => country.id === "ko" || country.legacyFormats === undefined), "only 한국 has an older list");

  // The format string grammar stays ours: dddZ/dddJ write Chinese/Japanese weekday characters and P.M writes A.M/P.M.
  assert.equal(formatDateTime("yyyy年 MM月 dd日 (dddZ)", FRIDAY, findCountry("en")), "2026年 12月 04日 (五)");
  assert.equal(formatDateTime("yyyy年 MM月 dd日 (dddJ)", FRIDAY, findCountry("en")), "2026年 12月 04日 (金)");
  assert.equal(formatDateTime("yy-MM-dd h:mm P.M", new Date(2026, 0, 2, 9, 5)), "26-01-02 9:05 A.M");
  assert.equal(formatDateTime("yyyy'년' M'월' d'일'", FRIDAY), "2026년 12월 4일");
});

test("the sort model and dialog follow the official four formats and eight date patterns", async () => {
  const sort = read("apps/hwp-studio/src/command/sort.ts");
  assert.ok(sort.includes("const FORMAT_LABELS: readonly (readonly [SortFormat, string])[] = [['hangul', '글자(가나다)'], ['number', '숫자'], ['date', '날짜'], ['code', '코드']];"));
  const model = read("apps/hwp-studio/src/command/sort-model.ts");
  assert.match(model, /export type SortFormat = 'hangul' \| 'number' \| 'date' \| 'code';/);

  const { sortOrder, DEFAULT_SORT_OPTIONS, checkSortOptions } = await loadTs("apps/hwp-studio/src/command/sort-model.ts");
  assert.deepEqual(sortOrder(["나", "가"], DEFAULT_SORT_OPTIONS), [1, 0]);
  assert.deepEqual(sortOrder(["가나", "가 나", "가가"], { ...DEFAULT_SORT_OPTIONS, keys: [{ position: 0, format: "code" }] }), [1, 2, 0]);
  const opts = (format) => ({ ...DEFAULT_SORT_OPTIONS, keys: [{ position: 0, format }] });
  assert.deepEqual(sortOrder(["10", "2", "1", "20"], opts("number")), [2, 1, 0, 3]);
  assert.deepEqual(sortOrder(["-2", "1.5", "0", "10"], opts("number")), [0, 2, 1, 3]);
  assert.deepEqual(sortOrder(["1,000", "20", "3.5"], opts("number")), [2, 1, 0]);
  // All eight official date patterns, with two-digit years in the official 1930-2029 window.
  assert.deepEqual(sortOrder(["2024-01-02", "2023-12-31", "2024-1-1"], opts("date")), [1, 2, 0]);
  assert.deepEqual(sortOrder(["24-1-2", "23-12-31", "24-1-1"], opts("date")), [1, 2, 0]);
  assert.deepEqual(sortOrder(["1/2/24", "12/31/23", "1/1/24"], opts("date")), [1, 2, 0]);
  assert.deepEqual(sortOrder(["1/2/2024", "12/31/2023", "1/1/2024"], opts("date")), [1, 2, 0]);
  assert.deepEqual(sortOrder(["1/2/30", "12/31/29"], opts("date")), [0, 1], "1930-2029 window");
  assert.deepEqual(sortOrder(["2024-02-30", "2024-02-29"], opts("date")), [0, 1], "an invalid date sorts first as zero");
  for (const format of ["numeric", "숫자", "invalid"]) {
    assert.throws(() => checkSortOptions({ ...DEFAULT_SORT_OPTIONS, keys: [{ position: 0, format }] }), /형식/);
  }
});

test("the outline dialog keeps the six shapes of our default list, with the one official example", async () => {
  const { OUTLINE_SHAPES, findOutlineShape, numberingJson } = await loadTs("apps/hwp-studio/src/command/outline-model.ts");
  assert.deepEqual(OUTLINE_SHAPES.map((shape) => [shape.id, shape.label, [...shape.levelFormats], [...shape.numberFormats]]), [
    ["digit-hangul", "1. 가. 1) 가) (1) (가) ①", ["^1.", "^2.", "^3)", "^4)", "(^5)", "(^6)", "^7"], [0, 8, 0, 8, 0, 8, 1]],
    ["decimal-path", "1. 1.1 1.1.1 1.1.1.1", ["^1.", "^1.^2", "^1.^2.^3", "^1.^2.^3.^4", "^1.^2.^3.^4.^5", "^1.^2.^3.^4.^5.^6", "^1.^2.^3.^4.^5.^6.^7"], [0, 0, 0, 0, 0, 0, 0]],
    ["roman-alpha", "I. A. 1. a. (1) (a) ①", ["^1.", "^2.", "^3.", "^4.", "(^5)", "(^6)", "^7"], [2, 4, 0, 5, 0, 5, 1]],
    ["chapter-section", "제1장 제1절 1. 가. 1) 가)", ["제^1장", "제^2절", "^3.", "^4.", "^5)", "^6)", "(^7)"], [0, 0, 0, 8, 0, 8, 0]],
    ["hanja", "一, 二, 三, …", ["^1.", "^2.", "^3.", "^4.", "^5.", "^6.", "^7."], [7, 7, 7, 7, 7, 7, 7]],
    ["circled", "①, ②, ③, …", ["^1", "^2", "^3", "^4", "^5", "^6", "^7"], [1, 1, 1, 1, 1, 1, 1]],
  ]);
  assert.equal(OUTLINE_SHAPES.length, 6);
  assert.equal(findOutlineShape("decimal-path").levelFormats[1], "^1.^2", "the official example 1. 1.1 1.1.1 is in our list");
  assert.deepEqual(JSON.parse(numberingJson(findOutlineShape("decimal-path"), 1)), {
    levelFormats: findOutlineShape("decimal-path").levelFormats,
    numberFormats: [0, 0, 0, 0, 0, 0, 0],
    startNumber: 1,
  });
});

test("the parity rows record the missing official evidence and the summary remains consistent", () => {
  const markdown = read("docs/parity/hwp.md");
  const row = (prefix) => {
    const line = markdown.split(/\r?\n/).find((entry) => entry.startsWith(prefix));
    assert.ok(line, `${prefix} row exists`);
    const cells = line.slice(1, -1).split("|").map((cell) => cell.trim());
    assert.equal(cells.length, 6, prefix);
    return cells;
  };
  const date = row("| 입력 | 날짜/시간/파일 이름 ▸ 날짜/시간 형식 |");
  assert.deepEqual(date.slice(0, 4), ["입력", "날짜/시간/파일 이름 ▸ 날짜/시간 형식", "날짜/시간 형식", "같음"]);
  for (const token of [
    "PD-447",
    "PD-461",
    "PD-642",
    "apps/hwp-studio/src/command/date-time-model.ts",
    "date(format).htm",
    "형식 문자열 문법이 없고",
    "한국 기본 형식 15개 예만",
    "검색 근거 없음",
  ]) {
    assert.ok(date.join(" | ").includes(token), `date row names ${token}`);
  }

  const sort = row("| 도구 | 정렬 |");
  assert.deepEqual(sort.slice(0, 4), ["도구", "정렬", "정렬", "같음"]);
  for (const token of [
    "PD-447",
    "PD-557",
    "PD-642",
    "apps/hwp-studio/src/command/sort-model.ts",
    "글자(가나다)",
    "코드",
    "숫자 형식",
    "검색 근거 없음",
    "정렬 도움말 쪽 열리지 않음",
    "test-hwp-date-sort-outline-parity.mjs",
  ]) {
    assert.ok(sort.join(" | ").includes(token), `sort row names ${token}`);
  }

  const outline = row("| 서식 | 개요 번호 모양 |");
  assert.deepEqual(outline.slice(0, 4), ["서식", "개요 번호 모양", "개요 번호 모양", "같음"]);
  for (const token of [
    "PD-447",
    "PD-569",
    "PD-642",
    "apps/hwp-studio/src/command/outline-model.ts",
    "outline_numbering(paragraph_number).htm",
    "검색 근거 없음",
    "기본 목록",
    "6가지",
    "test-hwp-date-sort-outline-parity.mjs",
  ]) {
    assert.ok(outline.join(" | ").includes(token), `outline row names ${token}`);
  }
  assert.match(markdown, /공식 도움말 65: `입력 ▸ 날짜\/시간 ▸ 날짜\/시간 형식`[^\n]*국가 선택과 한국 기본 형식 15개 예만 있고 다른 나라 기본 형식 예는 없다/);
  assert.deepEqual(checkParitySummary(REPO), []);
});
