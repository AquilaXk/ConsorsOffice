import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { checkParitySummary } from "./parity-summary-rule.mjs";
import { loadUiModule } from "./test-support/load-ui-module.mjs";
import { readText } from "./test-support/read-text.mjs";

// 시트 문구(PD-464, PD-633): 시나리오 관리자 단추·필드 이름과 해 찾기 결과 상태 문구·선형 모델 조건 알림은
// 리포 추적 파일에 공식 한국어 근거가 없다(출처 89는 영문, 출처 90은 번역 흔적이 섞여 있다).
// 현재 표기를 계약 시험으로 고정하고 패리티 표에 검색 근거 없음을 남긴다.

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readText(path.join(ROOT, rel));
const ui = (name) => read(`crates/consorsoffice-app/ui/${name}`);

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

test("시나리오 관리자 단추·필드와 시트 이름은 현재 한국어 표기를 유지한다", () => {
  const html = ui("index.html");
  const manager = dialogBlock(html, "sheet-scenario-dialog");
  assert.match(manager, /<span id="sheet-scenario-title">시나리오 관리자<\/span>/);
  assert.match(manager, /<span id="sheet-scenario-list-label" class="dialog-label">시나리오\(C\):<\/span>/);
  assert.match(manager, /<button id="btn-sheet-scenario-add"[^>]*>추가<\/button>/);
  assert.match(manager, /<button id="btn-sheet-scenario-delete"[^>]*>삭제<\/button>/);
  assert.match(manager, /<button id="btn-sheet-scenario-edit"[^>]*>편집<\/button>/);
  assert.match(manager, /<button id="btn-sheet-scenario-merge"[^>]*>병합…<\/button>/);
  assert.match(manager, /<button id="btn-sheet-scenario-summary"[^>]*>요약<\/button>/);
  assert.match(manager, /<button id="btn-sheet-scenario-show"[^>]*>표시<\/button>/);
  assert.match(manager, /data-dialog-close>닫기<\/button>/);

  const edit = dialogBlock(html, "sheet-scenario-edit-dialog");
  assert.match(edit, /<span id="sheet-scenario-edit-title">시나리오 편집<\/span>/);
  assert.match(edit, /for="sheet-scenario-name">시나리오 이름\(N\):<\/label>/);
  assert.match(edit, /for="sheet-scenario-changing">변경 셀\(C\):<\/label>/);
  assert.match(edit, /for="sheet-scenario-comment">설명\(O\):<\/label>/);
  assert.match(edit, /id="sheet-scenario-locked" type="checkbox" \/> 변경 금지\(P\)<\/label>/);
  assert.match(edit, /id="sheet-scenario-hidden" type="checkbox" \/> 숨김\(D\)<\/label>/);

  const values = dialogBlock(html, "sheet-scenario-values-dialog");
  assert.match(values, /<span id="sheet-scenario-values-title">시나리오 값<\/span>/);

  const summary = dialogBlock(html, "sheet-scenario-summary-dialog");
  assert.match(summary, /<span id="sheet-scenario-summary-title">시나리오 요약<\/span>/);
  assert.match(summary, /> 시나리오 요약\(S\)<\/label>/);
  assert.match(summary, /> 시나리오 피벗 테이블 보고서\(P\)<\/label>/);
  assert.match(summary, /for="sheet-scenario-results">결과 셀\(R\):<\/label>/);

  const scenario = ui("sheet-scenario-ui.js");
  assert.ok(scenario.includes('const SUMMARY_SHEET = "시나리오 요약";'));
  assert.ok(scenario.includes('const PIVOT_SHEET = "시나리오 피벗 테이블";'));

  assert.match(html, /data-sheet-act="scenario-manager"[^>]*><span class="md-label">시나리오 관리자…<\/span>/);
  assert.match(
    read("crates/consorsoffice-desktop/src/native_menu/items_sheet.rs"),
    /sa!\(\s*"sheet:scenario-manager",\s*"시나리오 관리자…",\s*"scenario-manager"\s*\)/,
  );
});

test("해 찾기 결과 상태 문구와 선형 모델 조건 알림은 현재 표기를 유지한다", () => {
  const html = ui("index.html");
  assert.match(html, /data-sheet-act="solver"[^>]*><span class="md-label">해 찾기…<\/span>/);
  assert.match(
    read("crates/consorsoffice-desktop/src/native_menu/items_sheet.rs"),
    /sa!\("sheet:solver", "해 찾기…", "solver"\)/,
  );

  const solverDialog = dialogBlock(html, "sheet-solver-dialog");
  assert.match(solverDialog, /<span id="sheet-solver-title">해 찾기 매개 변수<\/span>/);
  assert.match(solverDialog, /for="sheet-solver-objective">목표 설정\(T\):<\/label>/);
  assert.match(solverDialog, /for="sheet-solver-vars">변수 셀 변경\(B\):<\/label>/);
  assert.match(solverDialog, /id="sheet-solver-list-label" class="dialog-label">제한 조건에 종속\(U\):<\/span>/);
  assert.match(solverDialog, /for="sheet-solver-method">해법 선택\(E\):<\/label>/);
  assert.match(solverDialog, /<button id="btn-sheet-solver-ok"[^>]*>해결\(S\)<\/button>/);
  assert.match(solverDialog, /<button id="btn-sheet-solver-stop"[^>]*hidden>중지<\/button>/);

  const resultDialog = dialogBlock(html, "sheet-solver-result-dialog");
  assert.match(resultDialog, /<span id="sheet-solver-result-title">해 찾기 결과<\/span>/);
  assert.match(resultDialog, /id="sheet-solver-keep"[^>]*\/>해 보존\(K\)<\/label>/);
  assert.match(resultDialog, /id="sheet-solver-restore"[^>]*\/>원래 값 복원\(R\)<\/label>/);

  const solver = loadUiModule(path.join(ROOT, "crates/consorsoffice-app/ui/sheet-solver-ui.js"), {})
    .__CONSORSOFFICE_SHEET_SOLVER_UI__;
  assert.deepEqual({ ...solver.OUTCOMES }, {
    optimal: "해 찾기에서 해를 찾았습니다. 모든 제한 조건과 최적 상태가 만족되었습니다.",
    converged: "해 찾기에서 현재 해를 찾았습니다. 모든 제한 조건이 만족되었습니다.",
    limit: "해 찾기가 계산 한도에 도달해 멈췄습니다. 지금까지 찾은 값입니다.",
    infeasible: "해 찾기에서 실행 가능한 해를 찾을 수 없습니다.",
    unbounded: "목표 셀 값이 수렴하지 않습니다.",
    notLinear: "해 찾기에서 선형 모델 조건을 만족하지 않습니다. 해법을 GRG 비선형으로 바꿔 보세요.",
    cancelled: "사용자가 해 찾기를 중지했습니다.",
  });
  assert.deepEqual(solver.METHODS.map((method) => method[2]), ["GRG 비선형", "단순 LP", "진화"]);
  assert.equal(solver.RELATIONS.find((relation) => relation[0] === "dif")?.[2], "차이값");

  const ipc = read("crates/consorsoffice-app/src/sheet_whatif_ipc.rs");
  for (const code of ["optimal", "converged", "infeasible", "unbounded", "notLinear", "limit", "cancelled"]) {
    assert.ok(ipc.includes(`=> "${code}"`), `the engine status code ${code} has a result message`);
  }
});

test("패리티 표와 PD-633은 공식 한국어 근거 없음을 기록한다", () => {
  const sheet = read("docs/parity/sheet.md");
  const scenarioRow = parityRow(sheet, "| 데이터 ▸ 예측 | 가상 분석 ▸ 시나리오 관리자 |");
  assert.match(scenarioRow, /PD-633/);
  assert.match(scenarioRow, /공식 한국어 검색 근거 없음/);
  assert.match(scenarioRow, /현재 표기/);
  assert.match(scenarioRow, /시나리오 요약/);

  const solverRow = parityRow(sheet, "| 데이터 ▸ 분석 | 해 찾기 |");
  assert.match(solverRow, /PD-633/);
  assert.match(solverRow, /출처 90/);
  assert.match(solverRow, /결과 상태 문구 7종/);
  assert.match(solverRow, /선형 모델 조건/);
  assert.match(solverRow, /공식 한국어 검색 근거 없음/);

  const source89 = sheet.split("\n").find((line) => line.startsWith("- 공식 도움말 89")) ?? "";
  const source90 = sheet.split("\n").find((line) => line.startsWith("- 공식 도움말 90")) ?? "";
  assert.ok(source89.includes("PD-633") && source89.includes("근거"), "source 89 records the PD-633 recheck");
  assert.ok(source90.includes("PD-633") && source90.includes("근거"), "source 90 records the PD-633 recheck");

  const policy = read("docs/policy-decisions.md");
  assert.match(policy, /## PD-633: 시트 문구\(PD-464\)/);
  assert.ok(policy.includes("공식 한국어 근거 없음"));
  assert.deepEqual(checkParitySummary(ROOT), []);
});
