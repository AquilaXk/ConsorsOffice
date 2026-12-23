// 슬라이드 문구(PD-445, PD-639): 애니메이션 복사(출처 82)와 사용자 지정 슬라이드 쇼(출처 83)는 공식 한국어 도움말로
// 확정된 이름이고, 구역 넷(구역 추가·구역 이름 바꾸기·모두 축소·모두 확장)은 사용자 글 1곳(공식 아님, 출처 84)만 근거가 있다.
// 다시 설정·구역 제거 계열·선택 창·모든 서식 지우기·대/소문자 바꾸기 하위 항목 넷은 공식 한국어 근거가 없어 현재 표기를
// 그대로 둔다. 웹·macOS 네이티브 메뉴, 패리티 표, 정책 결정의 기록을 계약으로 고정한다.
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

test("the animation copy and custom slide show names keep the official Korean help wording", () => {
  const html = read("crates/consorsoffice-app/ui/index.html");
  assert.match(
    html,
    /data-slide-act="anim-copy" role="menuitem" tabindex="-1"><span class="md-label">애니메이션 복사<\/span>/,
  );
  assert.ok(html.includes('id="btn-slide-anim-painter"'), "toolbar animation copy button");
  assert.match(
    html,
    /id="btn-slide-anim-painter"[^>]*title="애니메이션 복사" aria-label="애니메이션 복사"[^>]*><span[^>]*><\/span><span class="eo-ribbon-btn-label">애니메이션 복사<\/span>/,
  );
  assert.ok(html.includes('<span class="md-label">사용자 지정 슬라이드 쇼</span>'), "custom show submenu label");
  assert.ok(html.includes('id="slide-custom-shows-submenu"'), "custom show submenu panel");
  assert.ok(html.includes('data-slide-act="custom-shows" role="menuitem" tabindex="-1"><span class="md-label">사용자 지정 슬라이드 쇼…</span>'));
  const dialog = html.slice(html.indexOf('<dialog id="slide-shows-dialog"'), html.indexOf("</dialog>", html.indexOf('<dialog id="slide-shows-dialog"')));
  for (const label of ["사용자 지정 쇼", "새로 만들기…", "추가", "슬라이드 쇼 이름", "프레젠테이션의 슬라이드"]) {
    assert.ok(dialog.includes(label), `custom show dialog names ${label}`);
  }

  const native = read("crates/consorsoffice-desktop/src/native_menu/items_slide.rs");
  assert.ok(native.includes('sl!("slide:anim-copy", "애니메이션 복사", "anim-copy")'));
  assert.ok(native.includes('"slide:custom-shows",\n        "사용자 지정 슬라이드 쇼…",\n        "custom-shows"'));
  const layout = read("crates/consorsoffice-desktop/src/native_menu/layout/slide.rs");
  assert.ok(layout.includes('"slide:anim-copy"'));
  assert.match(layout, /TokenSubmenu \{\s*token: SLIDE_CUSTOM_SHOW,\s*title: "사용자 지정 슬라이드 쇼",\s*lines: &\["slide:custom-shows"\],/);
});

test("the unverified reset, section, selection, format clear and case labels keep their current wording", () => {
  const html = read("crates/consorsoffice-app/ui/index.html");
  for (const [act, label] of [
    ["slide-reset", "다시 설정"],
    ["select-pane", "선택 창…"],
    ["format-clear", "모든 서식 지우기"],
    ["text-case:sentence", "문장 대/소문자"],
    ["text-case:lower", "소문자로"],
    ["text-case:upper", "대문자로"],
    ["text-case:title", "각 단어의 첫 글자를 대문자로"],
    ["text-case:toggle", "대/소문자 전환"],
    ["section-add", "구역 추가"],
    ["section-rename", "구역 이름 바꾸기"],
    ["section-remove", "구역 제거"],
    ["section-remove-with-slides", "구역 및 모든 슬라이드 제거"],
    ["section-move-up", "구역 위로 이동"],
    ["section-move-down", "구역 아래로 이동"],
    ["section-collapse", "모두 축소"],
    ["section-expand", "모두 확장"],
  ]) {
    assert.match(html, new RegExp(`data-slide-act="${act}"[^>]*>(?:<span class="md-icon"></span>)?<span class="md-label">${label}</span>`), act);
  }
  assert.ok(html.includes('<span id="slide-select-dialog-title">선택 창</span>'));
  assert.ok(html.includes('<span id="slide-shows-dialog-title">사용자 지정 쇼</span>'));
  assert.ok(read("crates/consorsoffice-app/ui/slide-text-case.js").includes(
    'const LABELS = Object.freeze({ sentence: "문장 대/소문자", lower: "소문자로", upper: "대문자로", title: "각 단어의 첫 글자를 대문자로", toggle: "대/소문자 전환" });',
  ));

  const native = read("crates/consorsoffice-desktop/src/native_menu/items_slide.rs");
  for (const [id, label, act] of [
    ["slide:reset", "다시 설정", "slide-reset"],
    ["slide:select-pane", "선택 창…", "select-pane"],
    ["slide:format-clear", "모든 서식 지우기", "format-clear"],
    ["slide:section-add", "구역 추가", "section-add"],
    ["slide:section-rename", "구역 이름 바꾸기", "section-rename"],
    ["slide:section-remove", "구역 제거", "section-remove"],
    ["slide:section-remove-all", "구역 및 모든 슬라이드 제거", "section-remove-with-slides"],
    ["slide:section-move-up", "구역 위로 이동", "section-move-up"],
    ["slide:section-move-down", "구역 아래로 이동", "section-move-down"],
    ["slide:section-collapse", "모두 축소", "section-collapse"],
    ["slide:section-expand", "모두 확장", "section-expand"],
  ]) {
    assert.match(native, new RegExp(`sl!\\(\\s*"${id}",\\s*"${label}",\\s*"${act}"\\s*\\)`), id);
  }
  for (const [id, label] of [
    ["slide:text-case-sentence", "문장 대/소문자"],
    ["slide:text-case-lower", "소문자로"],
    ["slide:text-case-upper", "대문자로"],
    ["slide:text-case-title", "각 단어의 첫 글자를 대문자로"],
    ["slide:text-case-toggle", "대/소문자 전환"],
  ]) {
    assert.match(native, new RegExp(`slm!\\("${id}", "${label}"\\)`), id);
  }
  const layout = read("crates/consorsoffice-desktop/src/native_menu/layout/slide.rs");
  assert.match(layout, /TokenSubmenu \{\s*token: SLIDE_SECTION,\s*title: "구역",/);
  assert.ok(layout.includes('"slide:reset"'));
  assert.ok(layout.includes('"slide:select-pane"'));
  assert.ok(layout.includes('"slide:format-clear"'));
});

test("the parity table records official confirmation, one user post and missing official Korean evidence", () => {
  const markdown = read("docs/parity/slide.md");

  const reset = parityRow(markdown, "| 홈 ▸ 슬라이드 | 다시 설정 |");
  assert.deepEqual(reset.slice(0, 4), ["홈 ▸ 슬라이드", "다시 설정", "다시 설정", "같음"]);
  for (const token of ["PD-639", "공식 한국어 근거 없음", "다시 설정", "test-webui-slide-wording-pd445.mjs"]) {
    assert.ok(reset[5].includes(token), `reset row names ${token}`);
  }
  assert.doesNotMatch(reset[5], /TODO/);

  const sections = parityRow(markdown, "| 홈 ▸ 슬라이드 | 구역 |");
  assert.deepEqual(sections.slice(0, 4), [
    "홈 ▸ 슬라이드",
    "구역",
    "구역 ▸ 구역 추가·구역 이름 바꾸기·구역 제거·구역 및 모든 슬라이드 제거·구역 위로 이동·구역 아래로 이동·모두 축소·모두 확장",
    "같음",
  ]);
  for (const token of ["구역 추가", "구역 이름 바꾸기", "모두 축소", "모두 확장", "사용자 글 1곳(공식 아님, 출처 84)", "공식 한국어 근거 없음", "구역 제거", "구역 및 모든 슬라이드 제거", "구역 위로 이동", "구역 아래로 이동", "PD-639"]) {
    assert.ok(sections[5].includes(token), `section row names ${token}`);
  }

  const clear = parityRow(markdown, "| 홈 ▸ 글꼴 | 모든 서식 지우기 |");
  assert.deepEqual(clear.slice(0, 4), ["홈 ▸ 글꼴", "모든 서식 지우기", "모든 서식 지우기", "같음"]);
  for (const token of ["모든 서식 지우기", "공식 한국어 근거 없음", "PD-639"]) {
    assert.ok(clear[5].includes(token), `format clear row names ${token}`);
  }

  const textCase = parityRow(markdown, "| 홈 ▸ 글꼴 | 대/소문자 바꾸기 |");
  assert.deepEqual(textCase.slice(0, 4), [
    "홈 ▸ 글꼴",
    "대/소문자 바꾸기",
    "대/소문자 바꾸기 ▸ 문장 대/소문자·소문자로·대문자로·각 단어의 첫 글자를 대문자로·대/소문자 전환",
    "같음",
  ]);
  for (const token of ["문장 대/소문자", "출처 13", "소문자로", "대문자로", "각 단어의 첫 글자를 대문자로", "대/소문자 전환", "공식 한국어 화면 근거 없음", "PD-639"]) {
    assert.ok(textCase[5].includes(token), `text case row names ${token}`);
  }

  const selectPane = parityRow(markdown, "| 홈 ▸ 그리기 | 정렬 ▸ 선택 창 |");
  assert.deepEqual(selectPane.slice(0, 4), ["홈 ▸ 그리기", "정렬 ▸ 선택 창", "선택 창…", "같음"]);
  for (const token of ["선택 창…", "선택 창", "공식 한국어 근거 없음", "PD-639"]) {
    assert.ok(selectPane[5].includes(token), `select pane row names ${token}`);
  }

  const selection = parityRow(markdown, "| 홈 ▸ 편집 | 선택 |");
  assert.deepEqual(selection.slice(0, 4), ["홈 ▸ 편집", "선택", "선택 ▸ 모두 선택·개체 선택·선택 창…", "같음"]);
  for (const token of ["선택", "모두 선택", "개체 선택", "선택 창…", "공식 한국어 근거 없음", "PD-639"]) {
    assert.ok(selection[5].includes(token), `selection row names ${token}`);
  }
  assert.doesNotMatch(selection[5], /TODO/);

  const animCopy = parityRow(markdown, "| 애니메이션 ▸ 고급 애니메이션 | 애니메이션 복사 |");
  assert.deepEqual(animCopy.slice(0, 4), ["애니메이션 ▸ 고급 애니메이션", "애니메이션 복사", "애니메이션 복사", "같음"]);
  for (const token of ["공식 도움말", "출처 82", "PD-639", "test-webui-slide-wording-pd445.mjs"]) {
    assert.ok(animCopy[5].includes(token), `animation copy row names ${token}`);
  }
  assert.doesNotMatch(animCopy[5], /기억 기반/);

  const shows = parityRow(markdown, "| 슬라이드 쇼 ▸ 슬라이드 쇼 시작 | 사용자 지정 슬라이드 쇼 |");
  assert.deepEqual(shows.slice(0, 4), [
    "슬라이드 쇼 ▸ 슬라이드 쇼 시작",
    "사용자 지정 슬라이드 쇼",
    "사용자 지정 슬라이드 쇼 ▸ (쇼 이름 바로 실행)·사용자 지정 슬라이드 쇼…",
    "같음",
  ]);
  for (const token of ["공식 도움말", "출처 83", "사용자 지정 쇼", "새로 만들기", "추가", "슬라이드 쇼 이름", "프레젠테이션에 있는 슬라이드", "편집", "복사", "제거", "쇼 보기", "공식 한국어 근거 없음", "PD-639"]) {
    assert.ok(shows[5].includes(token), `custom shows row names ${token}`);
  }

  for (const [prefix, tokens] of [
    ["- 공식 도움말 82", ["PD-639", "애니메이션 복사", "공식 확정", "test-webui-slide-wording-pd445.mjs"]],
    ["- 공식 도움말 83", ["PD-639", "사용자 지정 쇼", "근거 없음", "test-webui-slide-wording-pd445.mjs"]],
    ["- 검색 자료 84", ["PD-639", "공식 아님", "사용자 글 1곳", "구역 제거", "근거 없음", "test-webui-slide-wording-pd445.mjs"]],
  ]) {
    const source = markdown.split("\n").find((line) => line.startsWith(prefix));
    assert.ok(source, `source note exists: ${prefix}`);
    for (const token of tokens) assert.ok(source.includes(token), `${prefix} names ${token}`);
  }
});

test("the policy record and summary keep the decision and the unchanged status counts", () => {
  const policy = read("docs/policy-decisions.md");
  assert.match(policy, /^## PD-639: 슬라이드 문구\(PD-445\)/m);
  const section = policy.slice(policy.indexOf("## PD-639: 슬라이드 문구(PD-445)"));
  for (const token of ["문구 변경 없음", "출처 82", "출처 83", "출처 84", "출처 13", "사용자 글 1곳", "근거 없음", "test-webui-slide-wording-pd445.mjs", "TODO.md"]) {
    assert.ok(section.includes(token), `policy PD-639 names ${token}`);
  }
  const summary = read("docs/office-parity.md");
  assert.match(summary, /- PD-639\(슬라이드\):[^\n]*근거 없음[^\n]*슬라이드 139·같음 108·일부 2·없음 4·범위 밖 25·구성 차이 21·문구 미검증 4/);
  assert.deepEqual(checkParitySummary(REPO), []);
  const weights = JSON.parse(read("scripts/node-test-weights.json"));
  assert.equal(weights["test-webui-slide-wording-pd445.mjs"], 1);
});
