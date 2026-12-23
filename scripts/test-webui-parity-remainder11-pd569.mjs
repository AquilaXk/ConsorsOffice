import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { readText } from "./test-support/read-text.mjs";

// PD-569: the five partial rows are split into the implemented part ("같음"/kept "일부"),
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

test("PD-569: parity table counts match the summary table per app and in total", () => {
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
  assert.equal(summary.합계.total, 666);
  assert.equal(summary.합계.같음, 498);
  assert.equal(summary.합계.일부, 66);
  assert.equal(summary.합계.없음, 24);
  assert.equal(summary.합계["범위 밖"], 78);
  assert.equal(summary.합계.미확인, 0);
  assert.equal(summary.합계.구성차이, 100);
  assert.equal(summary.합계.문구미검증, 31);
  assert.equal(summary.시트.구성차이, 24);
  assert.equal(summary.슬라이드.구성차이, 22);
  assert.equal(summary.한글.같음, 87);
  assert.equal(summary.Pages.구성차이, 13);
  assert.equal(summary.한글.구성차이, 9);
});

test("PD-569: the split rows keep implemented parts and move missing details to sub-rows", () => {
  const find = (file, command) => rowsOf(read(`docs/parity/${file}.md`)).find((r) => r.command === command);
  const cases = [
    ["sheet", "도움말", "없음", "—"],
    ["sheet", "지원", "범위 밖", "—"],
    ["slide", "도움말", "없음", "—"],
    ["slide", "지원", "범위 밖", "—"],
    ["slide", "실행(동작)", "같음", "삽입 ▸ 실행…"],
    ["slide", "실행(동작) ▸ 프로그램 실행·매크로 실행·개체 실행·소리 재생·다른 프레젠테이션·다른 파일", "없음", "—"],
    ["hwp", "개요 번호 모양", "같음", "개요 번호 모양"],
    ["hwp", "개요 번호 사용자 정의 모양", "없음", "—"],
    ["pages", "Pages 도움말", "없음", "—"],
  ];
  for (const [file, command, status, ours] of cases) {
    const r = find(file, command);
    assert.ok(r, `${file}: ${command}`);
    assert.equal(r.status, status, `${file}: ${command} status`);
    assert.equal(r.ours, ours, `${file}: ${command} wording`);
    assert.ok(r.evidence.includes("PD-569"), `${file}: ${command} names PD-569`);
  }
  assert.ok(find("slide", "실행(동작)").evidence.includes("ui/slide-actions.js"), "slide action evidence names the dialog module");
  assert.ok(find("slide", "실행(동작)").memo.includes("아래 없음 행"), "slide action memo points to the missing sub-row");
  assert.ok(find("slide", "실행(동작) ▸ 프로그램 실행·매크로 실행·개체 실행·소리 재생·다른 프레젠테이션·다른 파일").memo.includes("보안상"), "missing slide action memo says security");
  assert.ok(find("hwp", "개요 번호 모양").evidence.includes("format:outline-shape"), "hwp outline evidence names the command");
  assert.ok(find("hwp", "개요 번호 모양").memo.includes("아래 없음 행"), "hwp outline memo points to the missing sub-row");
  assert.ok(find("hwp", "개요 번호 사용자 정의 모양").evidence.includes("outline-model.ts"), "hwp outline missing evidence names the model");
  for (const file of ["sheet", "slide"]) assert.equal(find(file, "도움말·지원"), undefined, `${file} merged help row replaced`);
  assert.ok(find("sheet", "도움말").memo.includes("제품 정보"), "sheet help memo mentions the about dialog");
  assert.ok(find("slide", "도움말").memo.includes("제품 정보"), "slide help memo mentions the about dialog");
  assert.ok(find("pages", "Pages 도움말").memo.includes("Pages 도움말 창"), "pages help memo says no help window");
});

test("PD-569: policy decision and summary changelog record the new counts", () => {
  const policy = read("docs/policy-decisions.md");
  assert.match(policy, /^## PD-569:/m);
  assert.match(policy, /항목 662 → 666, 같음 496 → 498, 일부 71 → 66, 없음 19 → 24, 범위 밖 76 → 78, 구성 차이 102 → 100, 문구 미검증 31 유지/);
  const overview = read("docs/office-parity.md");
  assert.match(overview, /^- PD-569\(/m);
  assert.match(overview, /범위 안 항목\(범위 밖 제외\)은 588개이고 그중 같음은 498개\(84\.7%\)/);
});
