import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { checkParitySummary } from "./parity-summary-rule.mjs";
import { readText } from "./test-support/read-text.mjs";

// PD-454·PD-629: 공식 한국어 근거가 확인된 시트 문구를 고정하고, 근거가 없는 문구는 현재 표기를 유지한다.

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readText(path.join(ROOT, rel));

function dialogBlock(html, id) {
  const start = html.indexOf(`<dialog id="${id}"`);
  assert.ok(start >= 0, `${id} dialog exists`);
  const end = html.indexOf("</dialog>", start);
  assert.ok(end > start, `${id} dialog closes`);
  return html.slice(start, end);
}

function parityRow(markdown, prefix) {
  const row = markdown.split("\n").find((line) => line.startsWith(prefix));
  assert.ok(row, `parity row exists: ${prefix}`);
  return row;
}

const ERROR_EXPLANATIONS = [
  '"#DIV/0!": "수식이 0이나 빈 셀로 나눕니다.",',
  '"#N/A": "수식이나 함수에 쓸 수 있는 값이 없습니다.",',
  '"#NAME?": "수식에 알 수 없는 텍스트가 있습니다.",',
  '"#NULL!": "서로 겹치지 않는 두 영역의 교차 부분을 지정했습니다.",',
  '"#NUM!": "수식이나 함수에 올바르지 않은 숫자 값이 있습니다.",',
  '"#REF!": "셀 참조가 올바르지 않습니다.",',
  '"#VALUE!": "수식에 데이터 형식이 맞지 않는 셀이 있습니다.",',
  '"#SPILL!": "수식 결과를 채울 자리가 비어 있지 않습니다.",',
  '"#CALC!": "수식을 계산하지 못했습니다.",',
  '"#BLOCKED!": "보안 설정에 따라 수식 계산이 차단되었습니다.",',
  '"#CONNECT!": "외부 데이터 원본에 연결할 수 없습니다.",',
  '"일관성 없는 수식": "이 셀의 수식이 같은 행 또는 열의 인접한 수식 구조와 다릅니다.",',
  '"텍스트로 저장된 숫자": "이 셀의 숫자가 텍스트로 서식이 지정되었거나 아포스트로피가 앞에 있습니다.",',
  '"인접 셀을 생략하는 수식": "이 수식은 인접한 숫자 셀을 계산 범위에서 누락합니다.",',
];

test("formula calculation and watch labels follow the confirmed Korean terms", () => {
  const html = read("crates/consorsoffice-app/ui/index.html");
  const evalHtml = dialogBlock(html, "sheet-evalformula-dialog");
  assert.match(evalHtml, /<span id="sheet-evalformula-title">수식 계산<\/span>/);
  assert.match(evalHtml, /<span class="dialog-label">참조:<\/span>/);
  assert.match(evalHtml, /<span id="sheet-evalformula-label" class="dialog-label">계산:<\/span>/);
  assert.match(evalHtml, /<button id="btn-sheet-evalformula-step"[^>]*>계산<\/button>/);
  assert.match(evalHtml, /<button id="btn-sheet-evalformula-in"[^>]*>들어가기<\/button>/);
  assert.match(evalHtml, /<button id="btn-sheet-evalformula-out"[^>]*>나가기<\/button>/);
  assert.match(evalHtml, /data-dialog-close>닫기<\/button>/);
  assert.ok(
    read("crates/consorsoffice-app/ui/sheet-formula-eval-ui.js").includes(
      '$("btn-sheet-evalformula-step").textContent = view.finished ? "다시 시작" : "계산";',
    ),
    "the calculation button becomes 다시 시작 when finished",
  );

  const watchHtml = dialogBlock(html, "sheet-watch-dialog");
  assert.match(watchHtml, /<span id="sheet-watch-title">조사식 창<\/span>/);
  assert.match(watchHtml, /<button id="btn-sheet-watch-add"[^>]*>조사식 추가…<\/button>/);
  assert.match(watchHtml, /<button id="btn-sheet-watch-delete"[^>]*>조사식 삭제<\/button>/);
  assert.match(watchHtml, /<button id="btn-sheet-watch-dock"[^>]*>도킹<\/button>/);

  const watchAddHtml = dialogBlock(html, "sheet-watch-add-dialog");
  assert.match(watchAddHtml, /<span id="sheet-watch-add-title">조사식 추가<\/span>/);
  assert.match(watchAddHtml, /<label class="dialog-label" for="sheet-watch-add-ref">조사할 셀:<\/label>/);
});

test("evidence-less sheet and mail merge labels keep their current wording", () => {
  const html = read("crates/consorsoffice-app/ui/index.html");
  const errHtml = dialogBlock(html, "sheet-errcheck-dialog");
  assert.match(errHtml, /<span id="sheet-errcheck-title">오류 검사<\/span>/);

  const errSource = read("crates/consorsoffice-app/ui/sheet-error-check.js");
  assert.ok(errSource.includes('kit.note("sheet-errcheck-cell", "셀 " + item.ref);'), "cell heading keeps the 셀 B2 form");
  assert.ok(errSource.includes('none: "오류 검사: 오류가 없음",'), "finished wording stays");
  for (const line of ERROR_EXPLANATIONS) assert.ok(errSource.includes(line), `error explanation stays: ${line}`);

  assert.match(
    html,
    /<div class="md-item"[^>]*data-sheet-act="merge-across"[^>]*><span class="md-label">전체 병합<\/span><\/div>/,
  );
  assert.ok(read("crates/consorsoffice-app/ui/sheet-structure.js").includes('across: "전체 병합"'));
  const mailMergeHtml = dialogBlock(html, "doc-mailmerge-dialog");
  assert.match(mailMergeHtml, /<button id="btn-doc-mailmerge-all"[^>]*hidden>전체 병합<\/button>/);
});

test("parity notes and PD-629 record the evidence and the kept labels", () => {
  const sheet = read("docs/parity/sheet.md");
  const mergeRow = parityRow(sheet, "| 홈 ▸ 맞춤 | 병합하고 가운데 맞춤");
  assert.match(mergeRow, /`전체 병합`은 공식 한국어 검색 근거 없음, 현재 표기 유지\(PD-629\)/);

  const errRow = parityRow(sheet, "| 수식 ▸ 수식 분석 | 오류 검사 |");
  assert.match(errRow, /`셀 B2` 머리말·오류 설명 문장·끝났을 때 문구는 공식 한국어 검색 근거 없음, 현재 표기 유지\(PD-629\)/);

  const evalRow = parityRow(sheet, "| 수식 ▸ 수식 분석 | 수식 계산 |");
  assert.match(evalRow, /상자 이름 `참조:`·`계산:`은 공식 한국어 검색 근거 없음, 현재 표기 유지\(PD-629\)/);
  assert.match(evalRow, /계산\(끝나면 다시 시작\)·들어가기·나가기·닫기\(출처 65·76/);

  const watchRow = parityRow(sheet, "| 수식 ▸ 수식 분석 | 조사식 창 |");
  assert.match(watchRow, /용어집 `Watch`=`조사식`\(출처 77\)/);
  assert.match(watchRow, /`조사할 셀:` 라벨은 공식 한국어 검색 근거 없음, 현재 표기 유지\(PD-629\)/);

  const doc = read("docs/parity/doc.md");
  const mailMergeRow = parityRow(doc, "| 편지 ▸ 완료 | 완료 및 병합 |");
  assert.match(mailMergeRow, /`전체 병합` 단추 이름은 공식 한국어 검색 근거 없음, 현재 표기 유지\(PD-629\)/);

  const policy = read("docs/policy-decisions.md");
  assert.match(policy, /## PD-629: 시트 문구 PD-454 확정/);
  assert.deepEqual(checkParitySummary(ROOT), []);
});
