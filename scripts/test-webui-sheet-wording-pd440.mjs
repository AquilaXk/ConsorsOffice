import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { checkParitySummary } from "./parity-summary-rule.mjs";
import { readText } from "./test-support/read-text.mjs";

// PD-440 뒤 남은 시트 문구(PD-631). PD-549에서 테두리 기본 8종 이름을 이미 맞췄고,
// 공식 도움말에 `새 노트`만 확인되나 이름 변경은 별도 작업이다. 나머지 이름은 리포 추적 파일에
// 공식 한국어 근거가 없어 현재 표기를 계약 시험으로 고정하고 패리티 표에 근거 없음으로 남긴다.

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readText(path.join(ROOT, rel));
const ui = (rel) => read(`crates/consorsoffice-app/ui/${rel}`);

function parityRow(markdown, prefix) {
  const row = markdown.split("\n").find((line) => line.startsWith(prefix));
  assert.ok(row, `parity row exists: ${prefix}`);
  return row;
}

const BORDER_LABELS = {
  "border-all": "모든 테두리",
  "border-outer": "바깥쪽 테두리",
  "border-inner": "안쪽 테두리",
  "border-top": "위쪽 테두리",
  "border-bottom": "아래쪽 테두리",
  "border-left": "왼쪽 테두리",
  "border-right": "오른쪽 테두리",
  "border-none": "테두리 없음",
  "border-thick-outer": "굵은 바깥쪽 테두리",
  "border-bottom-double": "아래쪽 이중 테두리",
  "border-bottom-thick": "굵은 아래쪽 테두리",
  "border-top-bottom": "위쪽 및 아래쪽 테두리",
  "border-top-thick-bottom": "위쪽 및 굵은 아래쪽 테두리",
  "border-top-double-bottom": "위쪽 및 아래쪽 이중 테두리",
  "line-thin": "가는 실선",
  "line-thick": "굵은 실선",
  "line-dashed": "파선",
  "line-dotted": "점선",
  "line-double": "이중 실선",
  "draw-outer": "테두리 그리기",
  "draw-grid": "테두리 눈금 그리기",
  "draw-erase": "테두리 지우기",
  "dialog-border": "테두리 색…",
};

test("SHEET 테두리 하위 항목은 웹 메뉴와 macOS 네이티브 메뉴가 같은 이름을 쓴다", () => {
  const html = ui("index.html");
  for (const [id, label] of Object.entries(BORDER_LABELS)) {
    assert.match(
      html,
      new RegExp(`data-sheet-look="${id}"[^>]*><span class="md-label">${label}</span>`),
      `web border item ${id}: ${label}`,
    );
  }
  const native =
    read("crates/consorsoffice-desktop/src/native_menu/items.rs") +
    read("crates/consorsoffice-desktop/src/native_menu/items_sheet.rs");
  for (const label of new Set(Object.values(BORDER_LABELS))) {
    assert.ok(native.includes(`"${label}"`), `native border label ${label}`);
  }
  assert.ok(ui("sheet-look-ops.js").includes('"draw-outer": { kind: "outer", label: "테두리 그리기" }'));
  assert.ok(ui("sheet-look-ops.js").includes('"draw-grid": { kind: "all", label: "테두리 눈금 그리기" }'));
  assert.ok(ui("sheet-look-ops.js").includes('"draw-erase": { kind: "none", label: "테두리 지우기" }'));
});

test("SHEET 공식 새 노트 확인은 기록하되 별도 작업으로 두고 메모 삽입 표기를 유지한다", () => {
  const html = ui("index.html");
  assert.match(html, /data-sheet-act="note-insert"[^>]*><span class="md-label">메모 삽입<\/span>/);
  assert.match(html, /id="sheet-note-dialog-title">메모 삽입<\/span>/);
  assert.ok(ui("sheet-note-ui.js").includes('titleEl.textContent = existing ? "메모 편집" : "메모 삽입"'));
  assert.ok(read("crates/consorsoffice-desktop/src/native_menu/items_sheet.rs").includes('sa!("sheet:note-insert", "메모 삽입", "note-insert")'));

  const sheet = read("docs/parity/sheet.md");
  const noteRow = parityRow(sheet, "| 삽입 ▸ 메모 |");
  assert.ok(noteRow.includes("새 노트") && noteRow.includes("출처 26"));
  assert.ok(noteRow.includes("별도 작업") && noteRow.includes("PD-631"));
  assert.ok(noteRow.includes("메모 삽입"));
  assert.ok(sheet.includes("- 공식 도움말 26: 메모·노트 삽입. `새 메모`, `새 노트`"));
});

test("SHEET 지우기·이동·표·슬라이서·인쇄 제목·머리글·정렬·창 나누기는 근거 없음으로 현재 표기를 유지한다", () => {
  const html = ui("index.html");
  const nativeItems = read("crates/consorsoffice-desktop/src/native_menu/items_sheet.rs");
  const baseItems = read("crates/consorsoffice-desktop/src/native_menu/items.rs");

  for (const [id, label] of [
    ["clear-all", "모두 지우기"],
    ["clear-formats", "서식 지우기"],
    ["clear-contents", "내용 지우기"],
    ["clear-notes", "메모 지우기"],
    ["clear-links", "하이퍼링크 지우기"],
  ]) {
    assert.match(html, new RegExp(`data-sheet-act="${id}"[^>]*><span class="md-label">${label}</span>`), `web clear ${id}`);
    assert.ok(nativeItems.includes(`sa!("sheet:${id}", "${label}", "${id}")`), `native clear ${id}`);
  }

  assert.match(html, /data-sheet-act="goto"[^>]*><span class="md-label">이동…<\/span>/);
  assert.match(html, /data-sheet-act="goto-special"[^>]*><span class="md-label">이동 옵션…<\/span>/);
  assert.match(html, /id="sheet-goto-title">이동<\/span>/);
  assert.match(html, /id="sheet-special-title">이동 옵션<\/span>/);
  assert.ok(baseItems.includes('item("edit:goto", "이동…", Some("Ctrl+G"), "sheet-act:goto")'));
  assert.ok(nativeItems.includes('sa!("sheet:goto-special", "이동 옵션…", "goto-special")'));

  assert.match(html, /data-studio-menu-cmd="insert-table"[^>]*><span class="md-label">표 삽입<\/span>/);
  assert.match(html, /id="sheet-table-dialog-title">표 만들기<\/span>/);
  assert.ok(ui("sheet-table-ui.js").includes('$("sheet-table-dialog-title").textContent = "표 만들기";'));
  assert.ok(baseItems.includes('item("table:insert", "표 만들기", None, "studio-cmd:insert-table")'));
  assert.ok(read("crates/consorsoffice-desktop/src/native_menu.rs").includes('"table:insert" if kind != MenuKind::Pdf => return "표 삽입"'));

  assert.match(html, /data-table-act="slicer">슬라이서 삽입<\/button>/);
  assert.match(html, /data-pivot-act="slicer">슬라이서 삽입<\/button>/);
  assert.match(html, /id="sheet-slicer-dialog-title">슬라이서 삽입<\/span>/);

  assert.match(html, /<div class="dialog-section-title">인쇄 제목<\/div>/);
  assert.match(html, /for="sp-title-rows">반복할 행:<\/label>/);
  assert.match(html, /for="sp-title-cols">반복할 열:<\/label>/);

  assert.match(html, /data-sheet-act="view-headings"[^>]*>.*<span class="md-label">머리글<\/span>/);
  assert.match(html, /id="sp-headings"[^>]*\/> 행\/열 머리글<\/label>/);
  assert.ok(nativeItems.includes('sa!("sheet:view-headings", "머리글", "view-headings")'));

  assert.ok(html.includes('data-studio-menu-cmd="data-sort" role="menuitem" tabindex="-1"><span class="md-label">오름차순·내림차순 정렬</span>'));
  assert.match(html, /id="sheet-ctx-sort-asc" class="md-label">텍스트 오름차순 정렬<\/span>/);
  assert.match(html, /id="sheet-ctx-sort-desc" class="md-label">텍스트 내림차순 정렬<\/span>/);
  assert.ok(ui("sheet-context-menu.js").includes('["텍스트 오름차순 정렬", "텍스트 내림차순 정렬"]'));
  assert.ok(baseItems.includes('"table:sort",'));

  assert.match(html, /data-studio-menu-cmd="view-split"[^>]*><span class="md-label">창 나누기<\/span>/);
  assert.ok(ui("ribbon-catalog.js").includes('{ suffix: "view-split", title: "창 나누기", shortcut: "⌃⌘2" }'));
  assert.ok(baseItems.includes('item("view:split", "창 나누기", None, "studio-cmd:view-split")'));
});

test("SHEET 패리티 행과 PD-631이 확인된 이름과 근거 없는 표기를 기록하고 요약이 맞는다", () => {
  const sheet = read("docs/parity/sheet.md");
  const borderRow = parityRow(sheet, "| 홈 ▸ 글꼴 | 테두리 ▸ 아래쪽");
  for (const needle of ["PD-549", "PD-631", "출처 25", "계약 시험"]) {
    assert.ok(borderRow.includes(needle), `border row: ${needle}`);
  }
  const borderStyleRow = parityRow(sheet, "| 홈 ▸ 글꼴 | 테두리 ▸ 선 색");
  for (const needle of ["선 색", "PD-440", "PD-631", "구성 차이", "계약 시험"]) {
    assert.ok(borderStyleRow.includes(needle), `border style row: ${needle}`);
  }
  for (const [prefix, needles] of [
    ["| 홈 ▸ 편집 | 지우기 ▸", ["≠?", "공식 한국어 검색 근거 없음", "PD-631"]],
    ["| 홈 ▸ 편집 | 찾기 및 선택 ▸ 이동·이동 옵션 |", ["≠? 이동…", "공식 한국어 검색 근거 없음", "PD-631"]],
    ["| 삽입 ▸ 표 | 표 |", ["≠? 표 삽입", "표 만들기", "공식 한국어 검색 근거 없음", "PD-631"]],
    ["| 삽입 ▸ 필터 | 슬라이서 |", ["≠? 슬라이서 삽입", "공식 한국어 검색 근거 없음", "PD-631"]],
    ["| 페이지 레이아웃 ▸ 페이지 설정 | 인쇄 제목 |", ["≠? 반복할 행·열", "공식 한국어 검색 근거 없음", "PD-631"]],
    ["| 페이지 레이아웃 ▸ 시트 옵션 | 제목 보기·인쇄 |", ["≠? 머리글", "공식 한국어 검색 근거 없음", "PD-631"]],
    ["| 데이터 ▸ 정렬 및 필터 | 텍스트 오름차순 정렬·내림차순 정렬 |", ["≠? 오름차순·내림차순 정렬", "공식 한국어 검색 근거 없음", "PD-631"]],
    ["| 보기 ▸ 창 | 나누기 |", ["| 나누기 | 나누기 | 같음 |", "PD-631", "PD-1142"]],
  ]) {
    const row = parityRow(sheet, prefix);
    for (const needle of needles) assert.ok(row.includes(needle), `${prefix.replace(/\|/g, "").trim()}: ${needle}`);
  }
  assert.match(read("docs/policy-decisions.md"), /^## PD-631: 시트 문구\(PD-440 잔여\)/m);
  assert.match(read("docs/office-parity.md"), /^- PD-631\(시트\):/m);
  assert.deepEqual(checkParitySummary(ROOT), []);
});
