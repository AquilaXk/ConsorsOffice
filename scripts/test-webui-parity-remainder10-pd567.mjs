import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { readText } from "./test-support/read-text.mjs";

// PD-567: the five partial rows are split into the implemented part ("같음"/kept "일부"),
// missing details ("없음") and policy-excluded parts ("범위 밖"), and the summary counts
// are recomputed from the per-app tables.

const REPO = new URL("../", import.meta.url);
const read = (rel) => readText(fileURLToPath(new URL(rel, REPO)));

const STATUSES = ["같음", "일부", "없음", "범위 밖", "미확인"];
const APPS = [
  ["문서", "doc"],
  ["시트", "sheet"],
  ["슬라이드", "slide"],
  ["한글", "hwp"],
  ["Pages", "pages"],
];

function rowsOf(md) {
  const lines = md.split(/\r?\n/);
  const start = lines.findIndex((l) => l.startsWith("| 탭/그룹 |"));
  assert.ok(start >= 0, "parity table header");
  const rows = [];
  for (let i = start + 2; i < lines.length && lines[i].startsWith("| "); i++) {
    const cells = lines[i].slice(2, -2).split("|").map((c) => c.trim());
    assert.equal(cells.length, 6, `six columns: ${lines[i]}`);
    rows.push({ group: cells[0], command: cells[1], ours: cells[2], status: cells[3], evidence: cells[4], memo: cells[5] });
  }
  return rows;
}

function counts(rows) {
  return Object.fromEntries(STATUSES.map((s) => [s, rows.filter((r) => r.status === s).length]));
}

function structureCount(rows) {
  return rows.filter((r) => r.ours.includes("≠") && !r.ours.includes("≠?")).length;
}

function unverifiedCount(rows) {
  return rows.filter((r) => r.ours.includes("≠?")).length;
}

function summaryOf(md) {
  const out = {};
  for (const line of md.split(/\r?\n/)) {
    if (!line.startsWith("| ") || line.startsWith("| 앱 ") || line.startsWith("| :---")) continue;
    const cells = line.slice(2, -2).split("|").map((c) => c.trim());
    if (!cells[0] || cells.length !== 10) continue;
    const [name, total, same, partial, missing, outOfScope, unknown, wording, structure, unverified] = cells;
    if (name === "합계" || APPS.some(([label]) => label === name)) {
      out[name] = {
        total: Number(total), 같음: Number(same), 일부: Number(partial), 없음: Number(missing),
        "범위 밖": Number(outOfScope), 미확인: Number(unknown), 문구불일치: Number(wording),
        구성차이: Number(structure), 문구미검증: Number(unverified),
      };
    }
  }
  return out;
}

test("PD-567: parity table counts match the summary table per app and in total", () => {
  const summary = summaryOf(read("docs/office-parity.md"));
  const byCodeUnit = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
  assert.deepEqual(Object.keys(summary).sort(byCodeUnit), [...APPS.map(([label]) => label), "합계"].sort(byCodeUnit));
  const totals = { total: 0, 같음: 0, 일부: 0, 없음: 0, "범위 밖": 0, 미확인: 0, 구성차이: 0, 문구미검증: 0 };
  for (const [label, file] of APPS) {
    const rows = rowsOf(read(`docs/parity/${file}.md`));
    const c = counts(rows);
    for (const r of rows) {
      assert.ok(STATUSES.includes(r.status), `${file}: unknown status ${r.status} in ${r.command}`);
    }
    const s = summary[label];
    assert.equal(s.total, rows.length, `${label} total`);
    assert.equal(s.total, c.같음 + c.일부 + c.없음 + c["범위 밖"] + c.미확인, `${label} status sum`);
    for (const status of STATUSES) assert.equal(s[status], c[status], `${label} ${status}`);
    assert.equal(s.구성차이, structureCount(rows), `${label} 구성 차이`);
    assert.equal(s.문구미검증, unverifiedCount(rows), `${label} 문구 미검증`);
    assert.equal(s.문구불일치, 0, `${label} 문구 불일치`);
    totals.total += s.total;
    for (const key of ["같음", "일부", "없음", "범위 밖", "미확인", "구성차이", "문구미검증"]) totals[key] += s[key];
  }
  for (const [key, value] of Object.entries(totals)) assert.equal(summary.합계[key], value, `합계 ${key}`);
  assert.equal(summary.합계.total, 669);
  assert.equal(summary.합계.같음, 498);
  assert.equal(summary.합계.일부, 67);
  assert.equal(summary.합계.없음, 25);
  assert.equal(summary.합계["범위 밖"], 79);
  assert.equal(summary.합계.미확인, 0);
  assert.equal(summary.합계.구성차이, 100);
  assert.equal(summary.합계.문구미검증, 31);
  assert.equal(summary.한글.구성차이, 9);
});

test("PD-567: the split rows keep implemented parts and move missing details to sub-rows", () => {
  const find = (file, command) => rowsOf(read(`docs/parity/${file}.md`)).find((r) => r.command === command);
  const cases = [
    ["doc", "봉투·레이블", "같음", "≠ 봉투 및 레이블…"],
    ["doc", "봉투·레이블 ▸ 직접 인쇄·우편 바코드", "없음", "—"],
    ["doc", "봉투·레이블 ▸ 사용자 지정 레이블 규격", "없음", "—"],
    ["doc", "편집 제한", "같음", "편집 제한…"],
    ["doc", "편집 제한 ▸ 구역별 예외 범위", "없음", "—"],
    ["doc", "작성자 차단", "범위 밖", "—"],
    ["doc", "번역", "일부", "번역"],
    ["doc", "언어", "없음", "—"],
    ["doc", "도움말", "없음", "—"],
    ["doc", "지원·기능 요청", "범위 밖", "—"],
    ["sheet", "통합 문서 공유", "범위 밖", "—"],
    ["sheet", "변경 내용 추적", "없음", "변경 내용 추적"],
  ];
  for (const [file, command, status, ours] of cases) {
    const r = find(file, command);
    assert.ok(r, `${file}: ${command}`);
    assert.equal(r.status, status, `${file}: ${command} status`);
    assert.equal(r.ours, ours, `${file}: ${command} wording`);
    assert.ok(r.evidence.includes("PD-567"), `${file}: ${command} names PD-567`);
  }
  assert.ok(find("doc", "번역").evidence.includes("ui/doc-ribbon-identical.js"), "번역 evidence names the dialog module");
  assert.ok(find("doc", "번역").memo.includes("로컬 사전"), "번역 memo names the local dictionary");
  assert.ok(find("sheet", "변경 내용 추적").memo.includes("엔진"), "sheet track memo says no engine");
  for (const parent of ["봉투·레이블", "편집 제한"]) {
    assert.ok(find("doc", parent).memo.includes("아래"), `${parent} memo points to sub-rows`);
  }
  for (const removed of ["편집 제한·작성자 차단", "번역·언어", "도움말·지원·기능 요청"]) {
    assert.equal(find("doc", removed), undefined, `doc ${removed} replaced`);
  }
  assert.equal(find("sheet", "통합 문서 공유·변경 내용 추적"), undefined, "sheet merged row replaced");
});

test("PD-567: policy decision and summary changelog record the new counts", () => {
  const policy = read("docs/policy-decisions.md");
  assert.match(policy, /^## PD-567:/m);
  assert.match(policy, /항목 662 → 669, 같음 496 → 498, 일부 71 → 67, 없음 19 → 25, 범위 밖 76 → 79, 구성 차이 102 → 100, 문구 미검증 31 유지/);
  const overview = read("docs/office-parity.md");
  assert.match(overview, /^- PD-567\(/m);
  assert.match(overview, /범위 안 항목\(범위 밖 제외\)은 590개이고 그중 같음은 498개\(84\.4%\)/);
});
