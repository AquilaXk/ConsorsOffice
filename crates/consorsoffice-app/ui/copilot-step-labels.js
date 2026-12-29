(function (host) {
  "use strict";

  // 진행 단계 접힘에 보이는 조회 도구 호출의 한국어 문구(PD-388). 도구 이름마다 문구 함수 하나이고, 모르는 도구는 FALLBACK이다.
  // 문구에는 숫자와 셀 범위만 넣는다. 질의어·시트 이름 같은 문서 내용은 넣지 않는다.
  const FALLBACK = "문서 내용 확인";
  const DEFAULT_DOC_SPAN = 50;
  const DEFAULT_SLIDE_SPAN = 5;
  const MAX_SLIDE_SPAN = 20;
  const CELL_RANGE = /^[A-Za-z]{1,3}\d{1,7}(?::[A-Za-z]{1,3}\d{1,7})?$/;
  const COL_REF = /^[A-Za-z]{1,3}$/;

  const count = (value) => (Number.isInteger(value) && value >= 0 ? value : null);

  // 문단 번호는 사람이 세는 대로 1부터다(인수는 0부터).
  function docBlocks(tc) {
    const start = count(tc.startIndex) ?? 0;
    const end = count(tc.endIndex) ?? start + (count(tc.count) ?? DEFAULT_DOC_SPAN) - 1;
    return end > start ? `문단 ${start + 1}~${end + 1} 읽음` : `문단 ${start + 1} 읽음`;
  }

  function sheetRange(tc) {
    const range = String(tc.range || "").trim();
    return CELL_RANGE.test(range) ? `${range.toUpperCase()} 범위 읽음` : "시트 범위 읽음";
  }

  function baseRecords(tc) {
    const offset = count(tc.offset) ?? 0;
    const limit = count(tc.limit);
    return limit && limit > 1 ? `레코드 ${offset + 1}~${offset + limit} 읽음` : `레코드 ${offset + 1} 읽음`;
  }

  // 슬라이드 번호도 사람이 세는 대로 1부터다. `count`가 없으면 기본 장수, 크면 한 번에 읽는 상한까지만 적는다(엔진 `DEFAULT_READ_SLIDES`·`MAX_READ_SLIDES`).
  function slides(tc) {
    const start = count(tc.start) ?? 0;
    const span = Math.min(MAX_SLIDE_SPAN, Math.max(1, count(tc.count) ?? DEFAULT_SLIDE_SPAN));
    return span > 1 ? `슬라이드 ${start + 1}~${start + span} 읽음` : `슬라이드 ${start + 1} 읽음`;
  }

  function sheetRangeFormula(tc) {
    const range = String(tc.range || "").trim();
    return CELL_RANGE.test(range) ? `${range.toUpperCase()} 수식 적용` : "시트 범위 수식 적용";
  }

  function sheetNormalizeColumn(tc) {
    const col = String(tc.column || tc.col || "").trim();
    return COL_REF.test(col) ? `${col.toUpperCase()}열 정규화` : "시트 열 정규화";
  }

  function docTablePatchRows(tc) {
    const n = count(tc.rowCount) ?? (Array.isArray(tc.rows) ? tc.rows.length : null);
    return n && n > 0 ? `표 ${n}행 수정` : "문서 표 행 수정";
  }

  function hwpTableRows(tc) {
    const start = count(tc.startRow ?? tc.offset);
    const span = count(tc.rowCount ?? tc.limit ?? tc.count);
    if (start !== null && span && span > 1) return `HWP 표 ${start + 1}~${start + span}행 읽음`;
    if (start !== null) return `HWP 표 ${start + 1}행 읽음`;
    return "HWP 표 행 읽음";
  }

  function sheetUnmergeFill(tc) {
    const range = String(tc.range || "").trim();
    return CELL_RANGE.test(range) ? `${range.toUpperCase()} 병합 해제 채우기` : "병합 해제 채우기";
  }

  function traceSheetPrecedents(tc) {
    const cell = String(tc.cell || "").trim().toUpperCase();
    return CELL_RANGE.test(cell) ? `${cell} 수식 참조 추적` : "시트 수식 참조 추적";
  }

  function detectSheetAnomalies(tc) {
    const range = String(tc.range || "").trim();
    return CELL_RANGE.test(range) ? `${range.toUpperCase()} 이상치 탐지` : "시트 데이터 이상 탐지";
  }

  const LABELS = Object.freeze({
    read_doc_blocks: docBlocks,
    read_hwp_paragraphs: docBlocks,
    read_hwp_outline: () => "HWP 문서 개요 읽음",
    read_hwp_table_rows: hwpTableRows,
    read_hwp_fields: () => "HWP 양식 필드 읽음",
    verify_doc_numbers: () => "본문·표 수치 교차검증",
    read_sheet_range: sheetRange,
    find_sheet_cells: () => "시트에서 셀 찾음",
    trace_sheet_precedents: traceSheetPrecedents,
    detect_sheet_anomalies: detectSheetAnomalies,
    search_pdf_pages: () => "PDF 쪽 검색",
    read_base_records: baseRecords,
    read_slides: slides,
    "sheet.apply_range_formula": sheetRangeFormula,
    "sheet.normalize_column": sheetNormalizeColumn,
    "sheet.unmerge_fill": sheetUnmergeFill,
    "sheet.merge_by_schema": () => "시트 스키마 병합",
    "doc.table_patch_rows": docTablePatchRows,
  });

  /** 조회 도구 호출 하나의 사람용 문구. */
  function describeToolCall(tc) {
    if (typeof tc?.name === "string" && tc.name.startsWith("mcp__")) return "로컬 MCP 도구 호출";
    const label = Object.hasOwn(LABELS, tc?.name) ? LABELS[tc.name] : null;
    return label ? label(tc) : FALLBACK;
  }

  host.__CONSORSOFFICE_COPILOT_STEP_LABELS__ = { describeToolCall, FALLBACK };
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
