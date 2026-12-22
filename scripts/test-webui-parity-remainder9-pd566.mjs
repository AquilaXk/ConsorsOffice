import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { readText } from "./test-support/read-text.mjs";

// PD-566: the five split rows keep their implemented part as "같음", move the missing detail to its own
// "없음"/"범위 밖" row, and the summary table counts stay equal to the per-app tables.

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

function summaryOf(md) {
  const row = md.split(/\r?\n/).find((l) => l.startsWith("| 앱 | 항목 |"));
  assert.ok(row, "summary header");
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

test("PD-566: parity table counts match the summary table per app and in total", () => {
  const summary = summaryOf(read("docs/office-parity.md"));
  const byCodeUnit = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
  assert.deepEqual(Object.keys(summary).sort(byCodeUnit), [...APPS.map(([label]) => label), "합계"].sort(byCodeUnit));
  const all = new Map();
  const total = { total: 0, 같음: 0, 일부: 0, 없음: 0, "범위 밖": 0, 미확인: 0 };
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
    total.total += s.total;
    for (const status of STATUSES) total[status] += s[status];
    all.set(label, rows);
  }
  for (const [key, value] of Object.entries(total)) assert.equal(summary.합계[key], value, `합계 ${key}`);
  assert.equal(summary.합계.total, 668);
  assert.equal(summary.합계.같음, 501);
  assert.equal(summary.합계.일부, 66);
  assert.equal(summary.합계.없음, 24);
  assert.equal(summary.합계["범위 밖"], 77);
  assert.equal(summary.합계.미확인, 0);
  assert.equal(summary.합계.구성차이, 102);
  assert.equal(summary.합계.문구미검증, 31);
});

test("PD-566: the five split rows are 같음 and their missing details sit in sub-rows", () => {
  const find = (file, command) => rowsOf(read(`docs/parity/${file}.md`)).find((r) => r.command === command);
  const cases = [
    ["doc", "주소 블록·인사말·규칙·필드 일치", "주소 블록·인사말·규칙·필드 일치 ▸ Ask·Fill-in·Merge Record #·Set Bookmark 규칙", "없음"],
    ["hwp", "문서 암호 변경 및 해제", "문서 암호 변경 및 해제 ▸ 보안 수준 표시", "없음"],
    ["hwp", "문서 암호 변경 및 해제", "문서 암호 변경 및 해제 ▸ 열 때 입력한 현재 암호 확인", "범위 밖"],
    ["sheet", "빠른 채우기", "빠른 채우기 ▸ 날짜·숫자 서식 바꾸기·떨어진 열·입력 중 미리 보기 제안", "없음"],
    ["slide", "소리", "소리 ▸ 번들 소리 목록", "없음"],
    ["pages", "도형으로 마스크·선택 항목으로 마스크", "도형으로 마스크·선택 항목으로 마스크 ▸ 자유 곡선·사용자 지정 도형 마스크", "없음"],
  ];
  for (const [file, parent, child, childStatus] of cases) {
    const p = find(file, parent);
    const c = find(file, child);
    assert.ok(p, `${file}: ${parent}`);
    assert.ok(c, `${file}: ${child}`);
    assert.equal(p.status, "같음", `${file}: ${parent}`);
    assert.equal(c.status, childStatus, `${file}: ${child}`);
    assert.equal(c.ours, "—", `${file}: ${child} has no our wording`);
    assert.ok(c.evidence.includes("PD-566"), `${file}: ${child} names PD-566`);
    assert.ok(p.memo.includes(child.split(" ▸ ")[1].slice(0, 6)) || p.memo.includes("아래"), `${file}: ${parent} points to sub-row`);
  }
  const slideSound = find("slide", "소리");
  assert.ok(slideSound.memo.includes("번들 소리"), "slide sound memo names the missing list");
});

test("PD-566: policy decision and summary changelog record the new counts", () => {
  const policy = read("docs/policy-decisions.md");
  assert.match(policy, /^## PD-566:/m);
  assert.match(policy, /항목 662 → 668, 같음 496 → 501, 일부 71 → 66, 없음 19 → 24, 범위 밖 76 → 77/);
  const overview = read("docs/office-parity.md");
  assert.match(overview, /^- PD-566\(/m);
  assert.match(overview, /범위 안 항목\(범위 밖 제외\)은 591개이고 그중 같음은 501개\(84\.8%\)/);
});
