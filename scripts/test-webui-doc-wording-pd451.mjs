import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { flushAsyncTurns } from "./webui-dom-harness.mjs";
import { createRunHarness, rangeOf, p } from "./test-support/doc-run-harness.mjs";
import { studioItem } from "./test-support/modules.mjs";
import { checkParitySummary } from "./parity-summary-rule.mjs";
import { readText } from "./test-support/read-text.mjs";

// PD-451/PD-627: the official Korean glossary and help confirm 그림 목차, 표 업데이트 and the review 수락·거부·이전·다음
// names, while the 색인 삽입 and 항목 표시 dialog items, 텍스트 줄 바꿈 and 현재 단락에서 사용 안 함 have no official
// Korean source. The words stay as they are and this test pins them, their parity rows and the decision record.

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const byId = (h, id) => h.document.getElementById(id);
const textOf = (root, selector) => [...root.querySelectorAll(selector)].map((el) => el.textContent.trim());
const optionsOf = (h, id) => textOf(byId(h, id), "option");

async function openDoc() {
  const h = await createRunHarness([p("사과와 배")]);
  return h;
}

async function openAt(h, cmd, node, from, to) {
  h.selection.addRange(rangeOf(node, from, node, to));
  h.document.dispatchEvent({ type: "selectionchange" });
  await flushAsyncTurns(10);
  h.userClick(studioItem(h.document, cmd));
  await flushAsyncTurns(8);
}

test("the word processor menus keep the confirmed and unverified labels", async () => {
  const h = await openDoc();
  const labels = {
    "insert-figures": "그림 목차 삽입…",
    "update-figures": "표 업데이트",
    "review-accept": "변경 내용 수락",
    "review-reject": "변경 내용 거부",
    "review-prev": "이전 변경 내용",
    "review-next": "다음 변경 내용",
    "review-accept-all": "모든 변경 내용 수락",
    "review-reject-all": "모든 변경 내용 거부",
    "layout-text-wrap-break": "텍스트 줄 바꿈",
    "layout-linenumbers-suppress": "현재 단락에서 사용 안 함",
  };
  for (const [cmd, label] of Object.entries(labels)) {
    assert.equal(studioItem(h.document, cmd)?.querySelector(".md-label")?.textContent, label, cmd);
  }
  const lineNumbers = studioItem(h.document, "layout-linenumbers-none").closest(".md-sub");
  assert.deepEqual(
    textOf(lineNumbers, ".md-sub-panel .md-label"),
    ["없음", "연속", "페이지마다 다시 시작", "구역마다 다시 시작", "현재 단락에서 사용 안 함", "줄 번호 옵션…"],
  );

  // The macOS native document menu carries the same command names of PD-451.
  const native = readText(path.join(REPO, "crates/consorsoffice-desktop/src/native_menu/items_doc.rs"));
  for (const cmd of [
    "insert-figures",
    "update-figures",
    "layout-text-wrap-break",
    "layout-linenumbers-suppress",
    "review-accept",
    "review-reject",
    "review-prev",
    "review-next",
  ]) {
    assert.ok(native.includes(`"${labels[cmd]}"`), `native menu keeps ${labels[cmd]}`);
  }
});

test("그림 목차 dialog keeps the official glossary title", async () => {
  const h = await openDoc();
  await openAt(h, "insert-figures", h.blocks[0].firstChild, 0, 0);
  assert.equal(byId(h, "doc-figures-dialog").open, true);
  assert.equal(byId(h, "doc-fig-title").textContent, "그림 목차");
});

test("항목 표시 dialog keeps the current item labels and buttons", async () => {
  const h = await openDoc();
  await openAt(h, "index-mark", h.blocks[0].firstChild, 0, 2);
  const dialog = byId(h, "doc-xe-dialog");
  assert.equal(dialog.open, true);
  assert.equal(byId(h, "doc-xe-title").textContent, "색인 항목 표시");
  assert.deepEqual(textOf(dialog, ".dialog-label"), ["주 항목(E)", "하위 항목(S)", "상호 참조(C)"]);
  assert.deepEqual(textOf(dialog, ".dialog-checkbox"), ["굵게(B)", "기울임꼴(I)"]);
  assert.deepEqual(textOf(dialog, ".dialog-footer .dialog-btn"), ["표시", "모두 표시(A)", "취소"]);
});

test("색인 삽입 dialog keeps the current option labels and choices", async () => {
  const h = await openDoc();
  await openAt(h, "index-insert", h.blocks[0].firstChild, 0, 0);
  const dialog = byId(h, "doc-index-dialog");
  assert.equal(dialog.open, true);
  assert.equal(byId(h, "doc-idx-title").textContent, "색인");
  assert.deepEqual(
    textOf(dialog, ".dialog-label"),
    ["형식(T)", "열(O)", "탭 채움선(B)", "서식(F)", "언어(L)"],
  );
  assert.deepEqual(textOf(dialog, ".dialog-checkbox"), ["페이지 번호 오른쪽 맞춤(R)"]);
  assert.deepEqual(optionsOf(h, "doc-idx-type"), ["들여쓰기", "연속"]);
  assert.deepEqual(optionsOf(h, "doc-idx-cols"), ["1", "2", "3", "4"]);
  assert.deepEqual(optionsOf(h, "doc-idx-leader"), ["없음", "점선", "파선", "실선"]);
  assert.deepEqual(optionsOf(h, "doc-idx-format"), ["서식 파일에서", "기본", "장식", "현대", "글머리 기호", "공식", "단순"]);
  assert.deepEqual(optionsOf(h, "doc-idx-lang"), ["한국어", "영어 (미국)", "일본어", "중국어"]);
  assert.deepEqual(textOf(dialog, ".dialog-footer .dialog-btn"), ["확인", "취소"]);
});

test("the parity rows, source notes and PD decision record the confirmed and unverified words", () => {
  const parity = readText(path.join(REPO, "docs/parity/doc.md"));
  const rows = parity.split("\n");
  const rowOf = (prefix) => rows.find((line) => line.startsWith(prefix));
  const expected = [
    ["| 참조 ▸ 캡션 | 그림 목차 삽입 |", ["그림 목차", "출처 77·79", "계약 시험"]],
    ["| 참조 ▸ 캡션 | 표 업데이트 |", ["공식 이름 확인(출처 4", "계약 시험"]],
    ["| 참조 ▸ 색인 | 항목 표시 |", ["공식 한국어 도움말에 항목 목록이 없어", "색인 항목 표시", "주 항목(E)"]],
    ["| 참조 ▸ 색인 | 색인 삽입 |", ["공식 한국어 도움말에 항목 목록이 없어", "페이지 번호 오른쪽 맞춤(R)", "탭 채움선(B)"]],
    ["| 레이아웃 ▸ 페이지 설정 | 나누기 ▸ 텍스트 줄 바꿈 |", ["공식 한국어 도움말에 이 명령 이름이 없어", "계약 시험"]],
    ["| 레이아웃 ▸ 페이지 설정 | 줄 번호 |", ["현재 단락에서 사용 안 함", "공식 한국어 도움말에 이름이 없어", "계약 시험"]],
    ["| 검토 ▸ 변경 내용 | 수락·거부 |", ["검토 ▸ 추적", "수락", "거부", "출처 18"]],
    ["| 검토 ▸ 변경 내용 | 이전·다음 |", ["검토 ▸ 추적", "이전", "다음", "출처 18"]],
  ];
  for (const [prefix, needles] of expected) {
    const row = rowOf(prefix);
    assert.ok(row, `missing parity row: ${prefix}`);
    assert.match(row, /\| 같음 \|/, `${prefix} status stays 같음`);
    assert.ok(row.includes("PD-627"), `${prefix} cites PD-627`);
    for (const needle of needles) assert.ok(row.includes(needle), `${prefix} records ${needle}`);
  }
  const prevNext = rowOf("| 검토 ▸ 변경 내용 | 이전·다음 |");
  assert.ok(!prevNext.includes("확인하지 못해"), "the stale QA confirmation note is gone");

  const note18 = rows.find((line) => line.startsWith("- 공식 도움말 18:"));
  assert.ok(note18, "official help 18 note");
  assert.ok(note18.includes("수락") && note18.includes("거부"));
  assert.ok(note18.includes("이전") && note18.includes("다음"));
  assert.ok(note18.includes("PD-627"));
  const note79 = rows.find((line) => line.startsWith("- 공식 도움말 79"));
  assert.ok(note79, "official help 79 note");
  assert.ok(note79.includes("그림 표 삽입") && note79.includes("그림 목차"));
  assert.ok(note79.includes("PD-458") && note79.includes("PD-627"));
  assert.ok(note79.includes("대화상자 항목 목록은 나오지 않음"));

  const officeParity = readText(path.join(REPO, "docs/office-parity.md"));
  assert.match(officeParity, /^- PD-627\(문서\):/m);
  assert.match(officeParity, /^- PD-627\(문서\):.*항목·상태 수 변화 없음/m);
  assert.deepEqual(checkParitySummary(REPO), []);

  const policy = readText(path.join(REPO, "docs/policy-decisions.md"));
  assert.match(policy, /## PD-627: 문서 문구\(PD-451\)/);
  assert.match(policy, /## PD-627:[\s\S]*?문구 변경 없음/);
  assert.match(policy, /## PD-627:[\s\S]*?공식 한국어 근거 없음/);
  assert.match(policy, /## PD-627:[\s\S]*?scripts\/test-webui-doc-wording-pd451\.mjs/);

  const weights = JSON.parse(readText(path.join(REPO, "scripts/node-test-weights.json")));
  assert.equal(weights["test-webui-doc-wording-pd451.mjs"], 1);
});


test("toc and index parity rows cite existing evidence files and policy decisions, and weights have no orphan", () => {
  const policy = readText(path.join(REPO, "docs/policy-decisions.md"));
  const pds = new Set([...policy.matchAll(/^## PD-(\d+)\b/gm)].map((match) => match[1]));
  const rowRe = /(목차|색인|차례|그림 목차|항목 표시|표 업데이트|INDEX|TOC)/;
  for (const app of ["doc", "hwp", "pages"]) {
    for (const line of readText(path.join(REPO, `docs/parity/${app}.md`)).split(/\r?\n/)) {
      if (!line.startsWith("|") || !rowRe.test(line)) continue;
      const cells = line.split("|").map((cell) => cell.trim());
      if (cells.length < 7) continue;
      const evidence = cells[5];
      for (const [, pd] of evidence.matchAll(/PD-(\d+)/g)) assert.ok(pds.has(pd), `${app}: PD-${pd} is missing`);
      for (const [, ref] of evidence.matchAll(/(?:^|[\s,`])((?:ui|scripts|crates|apps|native_menu|vendor|docs|config|fixtures|assets)\/[A-Za-z0-9_./-]+\.(?:js|mjs|rs|css|html|d\.ts|md|json))/g)) {
        const candidates = [
          ref,
          path.join("crates/consorsoffice-app", ref),
          path.join("crates/consorsoffice-desktop/src", ref),
        ];
        assert.ok(candidates.some((candidate) => fs.existsSync(path.join(REPO, candidate))), `${app}: ${ref} is missing`);
      }
    }
  }
  const weights = JSON.parse(readText(path.join(REPO, "scripts/node-test-weights.json")));
  for (const name of Object.keys(weights)) {
    assert.ok(fs.existsSync(path.join(REPO, "scripts", name)), `orphan test weight for missing file ${name}`);
  }
});
