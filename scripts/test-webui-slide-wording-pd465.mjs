// 슬라이드 문구(PD-465, PD-636): 공식 한국어 근거가 확인되지 않은 열 추가 또는 제거(`한 열`·`두 열`·`세 열`·`기타 열…`),
// 선택(`모두 선택`·`개체 선택`·`선택 창…`), 읽기용 보기 `메뉴`(`다음`·`이전`·`끝내기`)는 현재 표기를 그대로 둔다.
// 확인된 `읽기용 보기`와 대화상자 `열`의 `숫자`·`간격`과 함께 웹·macOS 네이티브 메뉴, 패리티 표, 정책 결정의 기록을 계약으로 고정한다.
import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { checkParitySummary } from "./parity-summary-rule.mjs";
import { readText } from "./test-support/read-text.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readText(path.join(REPO, rel));

function parityRow(markdown, prefix) {
  const row = markdown.split("\n").find((line) => line.startsWith(prefix));
  assert.ok(row, `parity row exists: ${prefix}`);
  const cells = row.slice(1, -1).split("|").map((cell) => cell.trim());
  assert.equal(cells.length, 6, `${prefix} row has six cells`);
  return cells;
}

test("the slide window keeps the column and selection labels without an unverified replacement", () => {
  const html = read("crates/consorsoffice-app/ui/index.html");
  assert.match(
    html,
    /<div class="md-sub" data-kinds="SLIDE" role="menuitem" aria-haspopup="menu" tabindex="-1">\s*<span class="md-label">선택<\/span>/,
  );
  assert.match(
    html,
    /<div class="md-sub" data-kinds="SLIDE" role="menuitem" aria-haspopup="menu" tabindex="-1">\s*<span class="md-label">열 추가 또는 제거<\/span>/,
  );
  for (const [act, label] of [
    ["select-all", "모두 선택"],
    ["select-objects", "개체 선택"],
    ["select-pane", "선택 창…"],
    ["text-cols:one", "한 열"],
    ["text-cols:two", "두 열"],
    ["text-cols:three", "세 열"],
    ["text-cols:more", "기타 열…"],
    ["view-reading", "읽기용 보기"],
  ]) {
    assert.match(html, new RegExp(`data-slide-act="${act}"[^>]*>(?:<span class="md-icon"></span>)?<span class="md-label">${label}</span>`), act);
  }

  const dialog = html.slice(html.indexOf('<dialog id="slide-cols-dialog"'), html.indexOf("</dialog>", html.indexOf('<dialog id="slide-cols-dialog"')));
  assert.match(dialog, /<span id="slide-cols-dialog-title">열<\/span>/);
  assert.match(dialog, /for="slide-cols-number">숫자\(<span class="dialog-key">N<\/span>\):<\/label>/);
  assert.match(dialog, /for="slide-cols-spacing">간격\(<span class="dialog-key">S<\/span>\):<\/label>/);

  const native = read("crates/consorsoffice-desktop/src/native_menu/items_slide.rs");
  for (const [id, label, act] of [
    ["slide:select-all", "모두 선택", "select-all"],
    ["slide:select-objects", "개체 선택", "select-objects"],
    ["slide:select-pane", "선택 창…", "select-pane"],
    ["slide:view-reading", "읽기용 보기", "view-reading"],
  ]) {
    assert.match(native, new RegExp(`sl!\\("${id}", "${label}", "${act}"\\)`), id);
  }
  for (const [id, label] of [
    ["slide:text-cols-one", "한 열"],
    ["slide:text-cols-two", "두 열"],
    ["slide:text-cols-three", "세 열"],
    ["slide:text-cols-more", "기타 열…"],
  ]) {
    assert.match(native, new RegExp(`slm!\\("${id}", "${label}"\\)`), id);
  }

  const layout = read("crates/consorsoffice-desktop/src/native_menu/layout/slide.rs");
  assert.match(layout, /TokenSubmenu \{\s*token: SLIDE_SELECT,\s*title: "선택",/);
  assert.match(layout, /TokenSubmenu \{\s*token: SLIDE_TEXT_COLS,\s*title: "열 추가 또는 제거",/);
});

test("the reading view keeps the unverified status bar and menu labels", () => {
  const html = read("crates/consorsoffice-app/ui/index.html");
  assert.match(html, /<span id="status-reading-view"[^>]*aria-label="읽기용 보기"/);
  assert.match(html, /id="btn-status-reading-prev"[^>]*title="이전" aria-label="이전"/);
  assert.match(html, /id="btn-status-reading-next"[^>]*title="다음" aria-label="다음"/);
  assert.match(html, /id="btn-status-reading-menu"[^>]*>메뉴<\/button>/);
  assert.match(html, /id="status-reading-menu"[^>]*aria-label="읽기용 보기 메뉴"/);
  for (const [act, label] of [
    ["next", "다음"],
    ["prev", "이전"],
    ["exit", "끝내기"],
  ]) {
    assert.match(html, new RegExp(`data-reading-act="${act}"[^>]*><span class="md-label">${label}</span>`), act);
  }

  const reading = read("crates/consorsoffice-app/ui/slide-reading-view.js");
  assert.match(reading, /const READING_LABEL = "읽기용 보기";/);
  assert.match(reading, /const ACTS = Object\.freeze\(\{ next: \(\) => ops\.stepShow\(true\), prev: \(\) => ops\.stepShow\(false\), exit: \(\) => ops\.endShow\(\) \}\);/);
});

test("the parity table and policy record the unverified names without changing their status or counts", () => {
  const markdown = read("docs/parity/slide.md");
  const columns = parityRow(markdown, "| 홈 ▸ 단락 | 열 추가 또는 제거 |");
  assert.deepEqual(columns.slice(0, 4), [
    "홈 ▸ 단락",
    "열 추가 또는 제거",
    "열 추가 또는 제거 ▸ 한 열·두 열·세 열·기타 열…",
    "같음",
  ]);
  for (const token of ["열 추가 또는 제거", "한 열", "두 열", "세 열", "기타 열…", "근거 없음", "PD-636"]) {
    assert.ok(columns[5].includes(token), `column row names ${token}`);
  }

  const selection = parityRow(markdown, "| 홈 ▸ 편집 | 선택 |");
  assert.deepEqual(selection.slice(0, 4), ["홈 ▸ 편집", "선택", "선택 ▸ 모두 선택·개체 선택·선택 창…", "같음"]);
  for (const token of ["선택", "모두 선택", "개체 선택", "선택 창…", "근거 없음", "PD-636"]) {
    assert.ok(selection[5].includes(token), `selection row names ${token}`);
  }

  const reading = parityRow(markdown, "| 보기 ▸ 프레젠테이션 보기 | 읽기용 보기 |");
  assert.deepEqual(reading.slice(0, 4), ["보기 ▸ 프레젠테이션 보기", "읽기용 보기", "읽기용 보기", "같음"]);
  for (const token of ["읽기용 보기", "이전", "다음", "메뉴", "끝내기", "근거 없음", "PD-636"]) {
    assert.ok(reading[5].includes(token), `reading row names ${token}`);
  }

  const source = markdown.split("\n").find((line) => line.startsWith("- 공식 도움말 92"));
  assert.ok(source, "official help 92 note");
  for (const token of ["PD-465", "PD-636", "읽기용 보기", "열 추가 또는 제거", "한 열", "두 열", "세 열", "기타 열…", "모두 선택", "개체 선택", "다음", "이전", "끝내기", "Add or Remove Columns", "More Columns", "공식 한국어 근거가 없어 현재 표기를 유지", "test-webui-slide-wording-pd465.mjs"]) {
    assert.ok(source.includes(token), `source 92 note names ${token}`);
  }

  const summary = read("docs/office-parity.md");
  assert.match(summary, /- PD-636\(슬라이드\):[^\n]*근거 없음[^\n]*슬라이드 139·같음 108·일부 2·없음 4·범위 밖 25·구성 차이 21·문구 미검증 4/);
  assert.equal(/\| 슬라이드 \| 139 \| 108 \| 3 \| 4 \| 24 \| 0 \| 0 \| 21 \| 3 \|/.test(summary), true, "slide summary counts reflect PD-1135");

  const policy = read("docs/policy-decisions.md");
  const start = policy.indexOf("## PD-636:");
  assert.ok(start >= 0, "PD-636 is recorded");
  const next = policy.indexOf("\n## PD-", start + 1);
  const decision = policy.slice(start, next < 0 ? undefined : next);
  assert.match(decision, /\*\*Status\*\* Decided[^\n]*문구 변경 없음/);
  assert.match(decision, /시각 변경 없음/);
  assert.match(decision, /근거 없음/);
  for (const token of ["열 추가 또는 제거", "한 열", "두 열", "세 열", "기타 열…", "선택", "모두 선택", "개체 선택", "선택 창…", "다음", "이전", "끝내기", "대체 이름을 지어내지 않는다", "공식 한국어 근거"]) {
    assert.ok(decision.includes(token), `PD-636 names ${token}`);
  }
  assert.deepEqual(checkParitySummary(REPO), []);
});
