import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { readText } from "./test-support/read-text.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const STATUSES = ["같음", "일부", "없음", "범위 밖", "미확인"];
const APPS = [
  ["문서", "doc"],
  ["시트", "sheet"],
  ["슬라이드", "slide"],
  ["한글", "hwp"],
  ["Pages", "pages"],
];

function rowsOf(file) {
  const lines = readText(path.join(ROOT, "docs/parity", file)).split("\n");
  const start = lines.findIndex((line) => line.startsWith("| 탭/그룹 |"));
  assert.ok(start >= 0, `${file} has a table`);
  const rows = [];
  for (let i = start + 2; i < lines.length && lines[i].startsWith("| "); i += 1) {
    rows.push(lines[i].slice(2, -2).split("|").map((cell) => cell.trim()));
  }
  return rows;
}

function countsOf(file) {
  const rows = rowsOf(file);
  const counts = Object.fromEntries(STATUSES.map((status) => [status, 0]));
  for (const row of rows) counts[row[3]] += 1;
  return {
    total: rows.length,
    ...counts,
    structure: rows.filter((row) => row[2].includes("≠") && !row[2].includes("≠?")).length,
    wordingUnverified: rows.filter((row) => row[2].includes("≠?")).length,
    rows,
  };
}

function findRow(rows, official) {
  const row = rows.find((item) => item[1] === official);
  assert.ok(row, `row exists: ${official}`);
  return row;
}

test("document option rows split implemented and missing items", () => {
  const { rows } = countsOf("doc.md");
  const display = findRow(rows, "옵션 ▸ 표시");
  assert.equal(display[2], "옵션 ▸ 표시");
  assert.equal(display[3], "같음");
  assert.match(display[5], /형광펜 표시/);
  assert.match(display[4], /PD-570/);
  assert.doesNotMatch(display[5], /빠진 항목/);

  const missingDisplay = findRow(
    rows,
    "옵션 ▸ 표시 ▸ 페이지 사이 공백 표시·문서 도구 설명 표시·공간·숨겨진 텍스트·선택적 하이픈·개체 앵커·선택적 나누기·Word 만든 드로잉 인쇄·문서 속성 인쇄·숨겨진 텍스트 인쇄·인쇄하기 전에 필드 업데이트·인쇄하기 전에 연결된 데이터 업데이트",
  );
  assert.equal(missingDisplay[2], "—");
  assert.equal(missingDisplay[3], "없음");

  const general = findRow(rows, "옵션 ▸ 일반·언어 교정·저장·고급");
  assert.equal(general[2], "옵션… (일반·언어 교정·저장·고급 탭)");
  assert.equal(general[3], "같음");
  assert.match(general[5], /표시` 탭은 위 행/);

  const missingGeneral = findRow(
    rows,
    "옵션 ▸ 언어·접근성·리본 사용자 지정·빠른 실행 도구 모음·추가 기능·보안 센터 탭, 사전 기반 맞춤법 옵션",
  );
  assert.equal(missingGeneral[3], "없음");
});

test("sheet and slide option rows split remaining tabs", () => {
  const sheet = countsOf("sheet.md");
  assert.equal(findRow(sheet.rows, "옵션")[3], "같음");
  const sheetMissing = findRow(sheet.rows, "옵션 ▸ 나머지 세부 옵션 탭");
  assert.equal(sheetMissing[3], "없음");
  assert.match(sheetMissing[5], /일반·수식·고급·저장 4탭/);

  const slide = countsOf("slide.md");
  assert.equal(findRow(slide.rows, "옵션")[3], "같음");
  const slideMissing = findRow(slide.rows, "옵션 ▸ 나머지 세부 옵션 탭");
  assert.equal(slideMissing[3], "없음");
  assert.match(slideMissing[5], /일반·저장·고급 3탭/);
});

test("parity summary matches the tables", () => {
  const summary = readText(path.join(ROOT, "docs/office-parity.md"));
  const expected = {
    문서: countsOf("doc.md"),
    시트: countsOf("sheet.md"),
    슬라이드: countsOf("slide.md"),
    한글: countsOf("hwp.md"),
    Pages: countsOf("pages.md"),
  };
  const totals = { total: 0, 같음: 0, 일부: 0, 없음: 0, "범위 밖": 0, 미확인: 0, structure: 0, wordingUnverified: 0 };
  for (const [label, file] of APPS) {
    const counts = expected[label];
    assert.ok(counts, file);
    const cells = [label, counts.total, counts["같음"], counts["일부"], counts["없음"], counts["범위 밖"], counts["미확인"], 0, counts.structure, counts.wordingUnverified];
    assert.ok(summary.includes(`| ${cells.join(" | ")} |`), `summary row for ${label}`);
    for (const key of Object.keys(totals)) totals[key] += counts[key];
  }
  const totalCells = ["합계", totals.total, totals["같음"], totals["일부"], totals["없음"], totals["범위 밖"], totals["미확인"], 0, totals.structure, totals.wordingUnverified];
  assert.ok(summary.includes(`| ${totalCells.join(" | ")} |`), "summary total row");
  assert.equal(totals.total, 703);
  assert.equal(totals["같음"], 531);
  assert.equal(totals["일부"], 44);
  assert.equal(totals["없음"], 33);
  assert.equal(totals.structure, 97);
  assert.equal(totals.wordingUnverified, 31);
  assert.match(summary, /범위 안 항목\(범위 밖 제외\)은 608개이고 그중 같음은 531개\(87\.3%\)다/);
  assert.match(summary, /PD-570\(패리티 잔여 12차/);
});

test("policy decision and test weight are recorded", () => {
  const policy = readText(path.join(ROOT, "docs/policy-decisions.md"));
  assert.match(policy, /## PD-570: 패리티 잔여 12차/);
  const weights = JSON.parse(readText(path.join(ROOT, "scripts/node-test-weights.json")));
  assert.equal(weights["test-webui-parity-remainder12-pd570.mjs"], 1);
});
