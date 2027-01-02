import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { createWorkspaceHarness, flushAsyncTurns } from "./webui-dom-harness.mjs";
import { createRunHarness, p, rangeOf, textNodeOf } from "./test-support/doc-run-harness.mjs";
import { switchModule } from "./test-support/modules.mjs";
import { cssDeclarations } from "./test-support/css-declarations.mjs";
import { readText } from "./test-support/read-text.mjs";

// 2단계 홈 탭 서식 리본(C05·C07)과 전환·애니메이션·테마 갤러리(C28·C07).

const UI_DIR = new URL("../crates/consorsoffice-app/ui/", import.meta.url);
const readUi = (name) => readText(fileURLToPath(new URL(name, UI_DIR)));

async function openModule(module) {
  const harness = await createWorkspaceHarness({ search: `?module=${module}&win=w-home-${module.toLowerCase()}` });
  await flushAsyncTurns(10);
  return harness;
}

test("홈 서식 리본 치수 토큰(글꼴 157·크기 70·SHEET 크기 48·표시 형식 114·높이 24)과 갤러리·분할 단추 CSS가 있다", () => {
  const tokens = new Map(cssDeclarations(readUi("tokens.css")));
  assert.equal(tokens.get("--ribbon-home-control-height"), "var(--control-height-sm)");
  assert.equal(tokens.get("--ribbon-home-font-width"), "var(--control-width-md)");
  assert.equal(tokens.get("--ribbon-home-size-width"), "var(--control-width-sm)");
  assert.equal(tokens.get("--ribbon-home-size-input-width"), "28px");
  assert.equal(tokens.get("--ribbon-home-size-select-width"), "var(--control-width-md)");
  assert.equal(tokens.get("--ribbon-home-format-width"), "var(--control-width-md)");
  assert.equal(tokens.get("--ribbon-home-gallery-tile-width"), "65px");
  assert.equal(tokens.get("--ribbon-home-gallery-tile-height"), "62px");
  const shell = readUi("shell.css");
  assert.match(shell, /\.eo-home-doc-font \.sb-size-group/);
  assert.match(shell, /\.eo-size-menu \{/);
  assert.match(shell, /\.eo-style-gallery \{/);
  assert.match(shell, /\.eo-style-tile-preview \{ font-family: "Liberation Sans", var\(--font-family-ui\); font-size: var\(--font-size-xs\); line-height: 1; white-space: nowrap; \}/);
  for (const style of ["제목 1", "제목 2", "제목 3", "제목 4"]) {
    const decl = shell.match(new RegExp(`\\.eo-style-tile\\[data-style="${style}"\\] \\.eo-style-tile-preview \\{([^}]*)\\}`))?.[1] || "";
    assert.equal(decl.includes("font-size"), false, `${style}: 미리보기 글자 크기는 65×62 타일 기준 11px 하나만 쓴다`);
  }
  assert.match(shell, /\.eo-ribbon-gallery \{/);
  assert.match(shell, /\.tb-split \{/);
  assert.match(shell, /\[data-eo-ribbon-tab="home"\] > #doc-style-bar \{ display: none; \}/, "DOC 홈 둘째 도구줄 밴드를 숨긴다");
});

test("DOC 홈: 글꼴 157·크기 48 콤보, A+/A-, 스타일 갤러리 6타일, 크기 목록 8~72가 적용된다", async () => {
  const h = await createRunHarness([p("본문")]);
  const { document, userClick, blocks, selection, editor } = h;
  const fontWrap = document.getElementById("doc-font-select").closest(".custom-select");
  assert.ok(fontWrap.closest(".eo-home-doc-font"), "글꼴 콤보가 홈 리본 글꼴 그룹에 있다");
  const sizeGroup = document.getElementById("doc-font-size-input").closest(".sb-size-group");
  assert.ok(sizeGroup.closest(".eo-home-doc-font"), "크기 상자가 홈 글꼴 그룹에 있다");
  assert.ok(document.getElementById("btn-doc-home-size-up"));
  assert.ok(document.getElementById("btn-doc-home-size-down"));
  const tiles = [...document.querySelectorAll(".eo-style-tile")];
  assert.deepEqual(tiles.map((t) => t.dataset.style), ["표준", "간격 없음", "제목 1", "제목 2", "제목 3", "제목 4"]);
  assert.equal(document.querySelectorAll("#icon-toolbar .eo-style-gallery-scroll").length, 3, "스타일 갤러리 스크롤 화살표");
  assert.equal(document.querySelectorAll("#icon-toolbar .eo-home-doc-para button").length >= 5, true, "단락 아이콘 단추가 홈 리본에 있다");
  assert.equal(document.getElementById("doc-style-bar").closest("#icon-toolbar"), null, "둘째 도구줄 밴드를 쓰지 않는다");

  const first = blocks[0];
  selection.addRange(rangeOf(textNodeOf(first), 0, textNodeOf(first), 2));
  userClick(document.querySelector('.eo-style-tile[data-style="제목 1"]'));
  await flushAsyncTurns(20);
  assert.equal(document.getElementById("doc-editor").querySelector("h1") !== null, true, "제목 1 타일이 제목 문단으로 바꾼다");
  assert.equal(document.getElementById("doc-style-role-badge").textContent, "제목 1", "제목 1 타일이 스타일을 적용한다");
  userClick(document.querySelector('.eo-style-tile[data-style="표준"]'));
  await flushAsyncTurns(20);
  assert.equal(document.getElementById("doc-style-select").value, "표준");

  const input = document.getElementById("doc-font-size-input");
  assert.equal(input.getAttribute("aria-haspopup"), "listbox");
  userClick(input);
  const menu = document.getElementById(input.getAttribute("aria-controls"));
  assert.equal(menu.hidden, false, "값 상자를 누르면 크기 목록이 열린다");
  assert.deepEqual([...menu.querySelectorAll(".eo-size-option")].map((b) => Number(b.dataset.size)),
    [8, 9, 10, 11, 12, 14, 16, 18, 20, 22, 24, 26, 28, 36, 48, 72]);
  const again = editor.querySelector("p") || blocks[0];
  selection.addRange(rangeOf(again.firstChild, 0, again.firstChild, 2));
  userClick(menu.querySelector('.eo-size-option[data-size="14"]'));
  await flushAsyncTurns(20);
  assert.equal(Number(input.value), 14);
  assert.equal(editor.querySelector(".eo-run")?.dataset.eoSize, "28", "14pt가 28 half-point로 적용된다");
  assert.equal(menu.hidden, true, "선택하면 목록이 닫힌다");
});

test("DOC 홈: 빈 문서 클립보드 비활성·그룹 이름·2행 구조·오른쪽 빠른 실행과 리본 접기", async () => {
  const h = await openModule("DOC");
  const { document } = h;
  const cut = document.querySelector('#icon-toolbar [data-studio-cmd="clip-cut"]');
  const copy = document.querySelector('#icon-toolbar [data-studio-cmd="clip-copy"]');
  assert.equal(cut.disabled, true, "빈 문서에서 잘라내기 비활성");
  assert.equal(copy.disabled, true, "빈 문서에서 복사 비활성");
  const fontGroup = document.querySelector(".eo-home-doc-font");
  const paraGroup = document.querySelector(".eo-home-doc-para");
  const styleGroup = document.querySelector(".eo-home-doc-styles");
  assert.equal(fontGroup.getAttribute("aria-label"), "글꼴", "글꼴 그룹 이름이 덮어쓰이지 않는다");
  assert.equal(paraGroup.getAttribute("aria-label"), "단락");
  assert.equal(styleGroup.getAttribute("aria-label"), "스타일");
  assert.equal(fontGroup.querySelectorAll(".eo-home-group-row").length, 2, "글꼴 그룹은 두 행");
  assert.equal(paraGroup.querySelectorAll(".eo-home-group-row").length, 2, "단락 그룹은 두 행");
  assert.ok(fontGroup.querySelector('[aria-label="글꼴"]'), "글꼴 대화상자 단추");
  assert.ok(fontGroup.querySelector('[aria-label="원문자"]'), "원문자 단추");
  assert.ok(fontGroup.querySelector('[aria-label="대/소문자 바꾸기"]'), "대/소문자 단추");
  assert.ok(paraGroup.querySelector('[aria-label="단락 음영"]'), "단락 음영 단추");
  assert.ok(paraGroup.querySelector('[aria-label="단락 테두리"]'), "단락 테두리 단추");
  assert.ok(paraGroup.querySelector('[aria-label="텍스트 방향"]'), "텍스트 방향 단추");
  for (const btn of [...fontGroup.querySelectorAll(".eo-home-icon-btn"), ...paraGroup.querySelectorAll(".eo-home-icon-btn")]) {
    assert.equal(btn.querySelector(".tb-label"), null, `${btn.getAttribute("aria-label")}: 글자 라벨 없는 아이콘 단추`);
    assert.equal(btn.textContent.trim(), "", `${btn.getAttribute("aria-label")}: 보이는 글자 없음`);
  }
  assert.ok(paraGroup.querySelector('[aria-label="다단계 목록"]'), "다단계 목록 단추");
  assert.equal(paraGroup.querySelector('[data-studio-cmd="para-checklist"]'), null, "체크리스트는 홈 단락 그룹에 두지 않는다");
  assert.equal(document.querySelectorAll(".eo-home-doc-styles .eo-style-gallery-scroll").length, 3, "스타일 갤러리 스크롤 화살표");
  const strip = document.querySelector(".eo-home-doc-strip");
  assert.ok(strip, "오른쪽 빠른 실행 열");
  for (const id of ["btn-doc-home-proof", "btn-doc-home-translate", "btn-doc-home-ribbon-collapse"]) {
    assert.ok(strip.querySelector(`#${id}`), id);
  }
  const app = document.getElementById("app");
  strip.querySelector("#btn-doc-home-ribbon-collapse").click();
  await flushAsyncTurns(16);
  assert.equal(app.dataset.eoRibbonCollapsed, "true", "리본 접기 명령이 접힘 상태를 반영한다");
  const expand = document.getElementById("btn-ribbon-expand");
  assert.equal(expand.hidden, false, "접히면 펼치기 단추가 보인다");
  expand.click();
  await flushAsyncTurns(16);
  assert.equal(app.dataset.eoRibbonCollapsed, undefined, "펼치기 명령이 접힘 상태를 푼다");
  assert.equal(expand.hidden, true);
});

test("SHEET 홈: 글꼴·크기 11·B/I/U·표시 형식 콤보(12종)·셀 병합·조건부 서식·정렬이 있다", async () => {
  const h = await openModule("SHEET");
  const { document, sandbox, userClick } = h;
  assert.equal(document.getElementById("sheet-font-select").value, "맑은 고딕");
  assert.equal(document.getElementById("sheet-font-size-input").value, "11");
  const format = document.getElementById("sheet-numfmt-combo");
  assert.deepEqual([...format.querySelectorAll("option")].map((o) => o.textContent), [
    "일반", "숫자", "통화", "회계", "간단한 날짜", "자세한 날짜", "시간", "백분율", "분수", "지수", "텍스트", "사용자 지정…",
  ]);
  const option = [...format.querySelectorAll("option")].find((o) => o.value === "percent");
  assert.ok(option);
  let calls = 0;
  const menuItem = document.querySelector('.md-item[data-sheet-numfmt="percent"]');
  const orig = menuItem.click;
  menuItem.click = () => { calls += 1; };
  try {
    format.value = option.value;
    format.dispatchEvent({ type: "change", bubbles: true });
    assert.equal(calls, 1, "표시 형식 콤보가 기존 표시 형식 명령을 호출한다");
  } finally {
    menuItem.click = orig;
  }
  const cell = document.querySelector('#pane-sheet td[data-cell="B2"]');
  cell.focus?.();
  await flushAsyncTurns(4);
  userClick(document.getElementById("btn-sheet-home-bold"));
  await flushAsyncTurns(20);
  assert.equal(document.querySelector('#pane-sheet td[data-cell="B2"]').style.fontWeight, "600", "굵게 버튼");
  assert.equal(document.getElementById("btn-sheet-home-bold").getAttribute("aria-pressed"), "true");
  const font = document.getElementById("sheet-font-select");
  font.value = "나눔고딕";
  font.dispatchEvent({ type: "change", bubbles: true });
  await flushAsyncTurns(20);
  assert.equal(document.querySelector('#pane-sheet td[data-cell="B2"]').style.fontFamily, "나눔고딕", "글꼴 콤보");
  const size = document.getElementById("sheet-font-size-input");
  size.value = "14";
  size.dispatchEvent({ type: "change", bubbles: true });
  await flushAsyncTurns(20);
  assert.equal(document.querySelector('#pane-sheet td[data-cell="B2"]').style.fontSize, "18.67px", "크기 콤보(14pt)");
  for (const id of ["btn-sheet-home-bold", "btn-sheet-home-italic", "btn-sheet-home-underline", "btn-sheet-home-merge", "btn-sheet-home-cf", "btn-sheet-home-sort"]) {
    assert.ok(document.getElementById(id), id);
  }
  sandbox.dispatchWindowKeydown({ key: "z", ctrlKey: true });
  await flushAsyncTurns(14);
});

test("SLIDE 홈: 도형 갤러리 2줄, 글자 서식·줄 간격·방향·순서 버튼이 동작한다", async () => {
  const h = await openModule("SLIDE");
  const { document, userClick, host } = h;
  const gallery = document.querySelector(".eo-shape-gallery");
  assert.ok(gallery, "도형 갤러리");
  const shapeButtons = [...gallery.querySelectorAll(".eo-shape-tile")];
  assert.ok(shapeButtons.length >= 39, "도형 갤러리 39종");
  assert.match(readUi("shell.css"), /\.eo-home-slide-shapes \.eo-shape-gallery \{[^}]*display: grid;[^}]*grid-template-columns: repeat\(13, auto\);/);
  assert.ok(document.querySelector(".eo-shape-scroll-prev") && document.querySelector(".eo-shape-scroll-next") && document.querySelector(".eo-shape-scroll-all"), "도형 갤러리 스크롤·더보기 단추");
  const canvas = host.__CONSORSOFFICE_SLIDE_CANVAS__;
  const before = canvas.getElements().length;
  userClick(shapeButtons.find((b) => b.dataset.shape === "ellipse"));
  userClick(shapeButtons.find((b) => b.dataset.shape === "triangle"));
  userClick(shapeButtons.find((b) => b.dataset.shape === "line"));
  userClick(shapeButtons.find((b) => b.dataset.shape === "star5"));
  assert.equal(canvas.getElements().length, before + 4);
  assert.deepEqual(canvas.getElements().slice(-4).map((e) => e.shapeType), ["ellipse", "triangle", "line", "star5"]);
  for (const id of ["btn-slide-home-strike", "btn-slide-home-sup", "btn-slide-home-sub", "slide-linespacing-select"]) {
    assert.ok(document.getElementById(id), id);
  }
  canvas.addElement({ kind: "textbox", x: 40, y: 40, w: 240, h: 80, text: "가나", fontSizePt: 18 });
  await flushAsyncTurns(4);
  const spacing = document.getElementById("slide-linespacing-select");
  spacing.value = "150";
  spacing.dispatchEvent({ type: "change", bubbles: true });
  await flushAsyncTurns(6);
  assert.equal(canvas.getSelectedElement().para?.lineSpacingPct, 150, "줄 간격 1.5");
  userClick(document.getElementById("btn-slide-home-sup"));
  await flushAsyncTurns(4);
  assert.equal(canvas.getSelectedElement().baseline, "super", "위 첨자");
  const prev = canvas.getElements().length;
  userClick(document.querySelector('[aria-label="텍스트 상자"]'));
  await flushAsyncTurns(20);
  assert.ok(canvas.getElements().length >= prev, "텍스트 상자 단추");
});

test("SLIDE 디자인·화면 전환·애니메이션 탭에 리본 갤러리와 시간 입력이 있다", async () => {
  const h = await openModule("SLIDE");
  const { document, userClick, host, sandbox } = h;
  const canvas = host.__CONSORSOFFICE_SLIDE_CANVAS__;
  await flushAsyncTurns(4);
  userClick(document.querySelector('.eo-ribbon-tab[data-ribbon-tab="design"]'));
  await flushAsyncTurns(6);
  const themeTiles = [...document.querySelectorAll(".eo-ribbon-theme-tile")];
  assert.ok(themeTiles.length >= 8, "테마 갤러리 타일");
  userClick(document.querySelector('.eo-ribbon-tab[data-ribbon-tab="transition"]'));
  await flushAsyncTurns(6);
  const transitionTiles = [...document.querySelectorAll(".eo-ribbon-transition-gallery .eo-ribbon-gallery-tile")];
  assert.equal(transitionTiles.length, 52, "화면 전환 효과 갤러리");
  userClick(transitionTiles.find((t) => t.dataset.transition === "fade"));
  await flushAsyncTurns(4);
  assert.equal(document.getElementById("slide-transition-select").value, "fade");
  assert.equal(canvas.currentSlide().transition, "fade");
  const duration = document.getElementById("slide-ribbon-transition-duration");
  assert.ok(duration.closest(".eo-stepper"), "전환 지속 시간은 스테퍼로 래핑");
  assert.equal(duration.closest(".eo-stepper").querySelector(".dialog-unit")?.textContent, "초", "전환 지속 시간 단위는 초");
  duration.value = "1.5";
  duration.dispatchEvent({ type: "change", bubbles: true });
  assert.equal(canvas.currentSlide().transitionMs, 1500, "전환 지속 시간");
  userClick(document.querySelector('.eo-ribbon-tab[data-ribbon-tab="animation"]'));
  await flushAsyncTurns(6);
  canvas.addElement({ kind: "textbox", x: 50, y: 50, w: 200, h: 70, text: "애니메이션" });
  await flushAsyncTurns(4);
  const animTiles = [...document.querySelectorAll(".eo-ribbon-animation-gallery .eo-ribbon-gallery-tile")];
  assert.ok(animTiles.length >= 8, "애니메이션 효과 갤러리");
  userClick(animTiles.find((t) => t.dataset.effect === "fade"));
  await flushAsyncTurns(6);
  assert.equal((canvas.currentSlide().anims || []).length, 1, "애니메이션 추가");
  const animDuration = document.getElementById("slide-ribbon-anim-duration");
  const animDelay = document.getElementById("slide-ribbon-anim-delay");
  for (const field of [animDuration, animDelay]) {
    assert.ok(field.closest(".eo-stepper"), `${field.id} 스테퍼 래핑`);
    assert.equal(field.closest(".eo-stepper").querySelector(".dialog-unit")?.textContent, "초", `${field.id} 단위 초`);
  }
  animDuration.value = "1.25";
  animDuration.dispatchEvent({ type: "change", bubbles: true });
  animDelay.value = "0.5";
  animDelay.dispatchEvent({ type: "change", bubbles: true });
  await flushAsyncTurns(6);
  const last = canvas.currentSlide().anims.at(-1);
  assert.equal(last.durationMs, 1250, "애니메이션 재생 시간");
  assert.equal(last.delayMs, 500, "애니메이션 지연");
  sandbox.dispatchWindowKeydown({ key: "z", ctrlKey: true });
  await flushAsyncTurns(10);
});

test("탭을 벗어나면 DOC·Pages 홈 글꼴 그룹이 원래 도구줄로 돌아가고 HWP는 바뀌지 않는다", async () => {
  const { document, userClick } = await openModule("DOC");
  assert.ok(document.getElementById("doc-font-select").closest("#icon-toolbar"), "홈에서 글꼴 콤보가 홈 리본에 있다");
  userClick(document.querySelector('.eo-ribbon-tab[data-ribbon-tab="insert"]'));
  await flushAsyncTurns(6);
  assert.ok(document.getElementById("doc-font-select").closest("#doc-style-bar"), "삽입 탭에서는 원래 자리");
  userClick(document.querySelector('.eo-ribbon-tab[data-ribbon-tab="home"]'));
  await flushAsyncTurns(6);
  assert.ok(document.getElementById("doc-font-select").closest("#icon-toolbar"), "홈으로 돌아오면 다시 이동");
  document.getElementById("doc-editor").dataset.eoDocFlavor = "pages";
  switchModule(document, "DOC");
  await flushAsyncTurns(8);
  assert.equal(document.getElementById("app").dataset.eoRibbonChrome, "true");
  assert.ok(document.getElementById("doc-font-select").closest("#icon-toolbar"), "Pages도 홈 리본에 글꼴 콤보를 둔다");
  delete document.getElementById("doc-editor").dataset.eoDocFlavor;
  switchModule(document, "HWP");
  await flushAsyncTurns(8);
  assert.equal(document.getElementById("app").dataset.eoRibbonChrome, undefined);
  assert.ok(document.getElementById("doc-font-select").closest("#doc-style-bar"), "HWP는 기존 도구줄 유지");
});
