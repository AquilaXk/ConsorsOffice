// 시트 문구 (PD-406, PD-458, PD-632): 공식 한국어 근거가 확인되지 않은 데이터 통합 `모든 참조`(대체 이름 `모든 참조 영역`을
// 지어내지 않음)와 스파크라인 `첫째 점`·`표식 색`은 현재 표기를 그대로 둔다. 확인된 `꺾은선형`·`열`·`승패`와 함께 웹·네이티브
// 메뉴, 도구줄·대화상자, 패리티 표, 정책 결정의 기록을 계약으로 고정한다.
import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { checkParitySummary } from "./parity-summary-rule.mjs";
import { readText } from "./test-support/read-text.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readText(path.join(REPO, rel));

test("the sheet window keeps the sparkline and consolidation labels without an unverified replacement", () => {
  const html = read("crates/consorsoffice-app/ui/index.html");

  for (const [act, label] of [["spark-line", "꺾은선형"], ["spark-column", "열"], ["spark-winloss", "승패"]]) {
    assert.match(html, new RegExp(`data-sheet-act="${act}"[^>]*><span class="md-label">${label}<\\/span>`), act);
  }
  for (const [kind, label] of [["line", "꺾은선형"], ["column", "열"], ["winloss", "승패"]]) {
    assert.match(html, new RegExp(`data-spark-kind="${kind}"[^>]*>${label}<`), kind + " on the sparkline bar");
  }
  assert.match(html, /<input type="checkbox" data-spark-opt="first" \/> 첫째 점<\/label>/);
  assert.match(html, /data-spark-act="marker-colors">표식 색<\/button>/);
  assert.match(html, /id="sheet-spark-markers-title">표식 색<\/span>/);
  assert.match(html, /<label class="dialog-label">첫째 점<\/label><div id="sheet-spark-mc-first-host"/);
  assert.match(html, /id="sheet-spark-mc-first"[^>]*aria-label="첫째 점"/);
  assert.match(html, /id="sheet-consolidate-list-label" class="dialog-label">모든 참조<\/span>/);
  assert.equal(html.includes("모든 참조 영역"), false, "the unverified longer name is not introduced");

  const sparkUi = read("crates/consorsoffice-app/ui/sheet-spark-ui.js");
  assert.match(sparkUi, /const KIND_NAMES = \{ line: "꺾은선형", column: "열", winloss: "승패" \};/);
  assert.match(
    sparkUi,
    /const MARKER_ROWS = \[\["negative", "음수 점"\], \["markers", "표식"\], \["high", "높은 점"\], \["low", "낮은 점"\], \["first", "첫째 점"\], \["last", "마지막 점"\]\];/,
  );
  const consolidateUi = read("crates/consorsoffice-app/ui/sheet-consolidate-ui.js");
  assert.equal(/모든 참조 영역/.test(consolidateUi), false);

  const native = read("crates/consorsoffice-desktop/src/native_menu/items_sheet.rs");
  assert.match(native, /sa!\("sheet:consolidate", "통합…", "consolidate"\)/);
  assert.match(native, /sa!\("sheet:spark-line", "꺾은선형", "spark-line"\)/);
  assert.match(native, /sa!\("sheet:spark-column", "열", "spark-column"\)/);
  assert.match(native, /sa!\("sheet:spark-winloss", "승패", "spark-winloss"\)/);
});

test("the parity table records the unverified names without changing their status or counts", () => {
  const lines = read("docs/parity/sheet.md").split(/\r?\n/);
  const cellsOf = (prefix) => {
    const line = lines.find((entry) => entry.startsWith(prefix));
    assert.ok(line, `${prefix} row exists`);
    const cells = line.slice(1, -1).split("|").map((cell) => cell.trim());
    assert.equal(cells.length, 6, `${prefix} row has six cells`);
    return cells;
  };

  const spark = cellsOf("| 삽입 ▸ 스파크라인 |");
  assert.deepEqual(spark.slice(0, 4), ["삽입 ▸ 스파크라인", "꺾은선형·열·승패", "꺾은선형·열·승패", "같음"]);
  for (const token of ["검색 근거 없음", "첫째 점", "표식 색", "PD-458", "PD-632", "꺾은선형"]) {
    assert.ok(spark[5].includes(token), `sparkline row names ${token}`);
  }

  const consolidation = cellsOf("| 데이터 ▸ 데이터 도구 | 통합 |");
  assert.deepEqual(consolidation.slice(0, 4), ["데이터 ▸ 데이터 도구", "통합", "통합…", "같음"]);
  for (const token of ["검색 근거 없음", "모든 참조", "출처 74", "PD-632"]) {
    assert.ok(consolidation[5].includes(token), `consolidation row names ${token}`);
  }

  const markdown = lines.join("\n");
  assert.match(markdown, /공식 도움말 74\([^)]*PD-458\):[^\n]*`모든 참조`/);
  assert.match(markdown, /공식 도움말 78\([^)]*PD-458\):[^\n]*`꺾은선형 스파크라인`[^\n]*`첫째 점`·`표식 색`은 나오지 않음/);
  assert.match(markdown, /공식 용어집 77\([^)]*PD-458\):[^\n]*`모든 참조`·`첫째 점`·`표식 색`/);
  assert.equal(/모든 참조 영역/.test(markdown), false);

  const policy = read("docs/policy-decisions.md");
  const decision = (id) => {
    const start = policy.indexOf(`## ${id}`);
    assert.ok(start >= 0, `${id} is recorded`);
    const next = policy.indexOf("\n## PD-", start + 1);
    return policy.slice(start, next < 0 ? undefined : next);
  };
  assert.match(decision("PD-458"), /5\. \*\*근거 없음으로 남김\*\*:[^\n]*통합 `모든 참조`, 스파크라인 `첫째 점`·`표식 색`/);
  const pd632 = decision("PD-632");
  assert.match(pd632, /모든 참조[^\n]*첫째 점[^\n]*표식 색/);
  assert.match(pd632, /\*\*Status\*\* Decided[^\n]*시각 변경 없음/);
  assert.match(pd632, /대체 이름을 지어내지 않는다/);
  assert.deepEqual(checkParitySummary(REPO), []);
});
