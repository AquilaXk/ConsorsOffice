import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { createWorkspaceHarness, flushAsyncTurns } from "./webui-dom-harness.mjs";
import { studioItem } from "./test-support/modules.mjs";
import { createRunHarness, p } from "./test-support/doc-run-harness.mjs";
import { readText } from "./test-support/read-text.mjs";

// 모달 전수 매칭 배치 28(PD-937): DOC·Pages 잔여 워터마크·페이지 설정·선택 창 대화상자를 참조 창의 구조·치수·동작에 맞춘다.

const byId = (h, id) => h.document.getElementById(id);
const click = (h, id) => h.userClick(byId(h, id));
const fire = (el) => el.dispatchEvent({ type: "change", target: el, bubbles: true });
const run = async (h, cmd) => {
  h.userClick(studioItem(h.document, cmd));
  await flushAsyncTurns(8);
};
const payload = (h) => h.host.__CONSORSOFFICE_SAVE_DOC_META__.collectDocAnnotations(h.editor);
const tokens = readText(fileURLToPath(new URL("../crates/consorsoffice-app/ui/tokens.css", import.meta.url)));
const shellCss = readText(fileURLToPath(new URL("../crates/consorsoffice-app/ui/shell.css", import.meta.url)));
const indexHtml = readText(fileURLToPath(new URL("../crates/consorsoffice-app/ui/index.html", import.meta.url)));

async function openDoc(win, html = "<p>첫 문단</p><p>둘째 문단</p>") {
  const h = await createWorkspaceHarness({ search: `?module=DOC&win=${win}` });
  await flushAsyncTurns(8);
  h.editor = h.document.getElementById("doc-editor");
  h.editor.innerHTML = html;
  h.host.__CONSORSOFFICE_DOC_PAGES__.layoutNow();
  return h;
}

test("PD-937: 워터마크·페이지 설정·선택 창은 참조 치수 토큰과 DOC 전용 배치 규칙을 쓴다", () => {
  for (const [token, value] of [
    ["--modal-wm-dialog-width", "396px"],
    ["--modal-wm-dialog-height", "427px"],
    ["--modal-wm-button-width", "50px"],
    ["--modal-sel-dialog-width", "384px"],
    ["--modal-sel-dialog-height", "467px"],
    ["--modal-sel-list-height", "403px"],
    ["--page-setup-dialog-width", "540px"],
    ["--page-setup-dialog-height", "640px"],
    ["--page-setup-tabs-top", "10.5px"],
    ["--page-setup-footer-padding-right", "20px"],
    ["--page-setup-stage-width", "494px"],
    ["--page-setup-stage-height", "510px"],
  ]) {
    assert.match(tokens, new RegExp(`${token}:\\s*${value};`), token);
  }
  assert.match(shellCss, /#doc-watermark-dialog\s*\{\s*width:\s*min\(var\(--modal-wm-dialog-width\)/);
  assert.match(shellCss, /#doc-select-dialog\s*\{\s*width:\s*min\(var\(--modal-sel-dialog-width\)/);
  assert.match(shellCss, /#doc-select-dialog \.dialog-wrap\s*\{[^}]*height:\s*var\(--modal-sel-dialog-height\)/);
  assert.match(shellCss, /#doc-select-dialog \.dialog-title, #doc-select-dialog \.dialog-footer, #doc-select-dialog \.dialog-status-row\s*\{\s*display:\s*none;/);
  assert.match(shellCss, /#doc-page-setup-dialog\[data-ps-flavor="doc"\]\s*\{[^}]*var\(--page-setup-dialog-width\)/);
  assert.match(shellCss, /#doc-page-setup-dialog\[data-ps-flavor="doc"\] \.dialog-body\s*\{[^}]*--page-setup-stage-height/);
  assert.match(shellCss, /#doc-page-setup-dialog\[data-ps-flavor="doc"\] \.eo-stepper\s*\{[^}]*position:\s*absolute;[^}]*width:\s*var\(--control-width-sm\);[^}]*height:\s*var\(--control-height-sm\)/);
  assert.match(shellCss, /#doc-watermark-dialog \.doc-wm-color-host\s*\{[^}]*height:\s*var\(--control-height-sm\)/);
  assert.doesNotMatch(shellCss, /#doc-page-setup-dialog[^{}]*\.dialog-unit[^{}]*\{/, "page setup uses the shared unit stepper grid");
  assert.doesNotMatch(shellCss, /#doc-select-dialog #btn-doc-select-(?:front|back) \.eo-chevron/, "selection arrows use the shared linear chevron");
  assert.doesNotMatch(shellCss, /mask-size:\s*8px 5px/);
  assert.doesNotMatch(indexHtml, /data-unit-inside/, "units are absorbed into the stepper without a flag");
  assert.match(shellCss, /#doc-watermark-dialog \.doc-wm-group \.dialog-label \{[^}]*width: calc\(var\(--modal-wm-control-left\) - var\(--modal-wm-label-left\) - var\(--label-control-gap\)\);[^}]*text-align: right;/);
  assert.match(shellCss, /#doc-page-setup-dialog\[data-ps-flavor="doc"\] #doc-ps-valign-label \{[^}]*width: var\(--modal-doc-label-col-width\);[^}]*text-align: right;/);
});

test("PD-937: 워터마크 has the reference modes, labels, three buttons and saves text options; choosing 없음 clears it", async () => {
  const h = await createRunHarness([p("본문")]);
  await run(h, "layout-watermark");
  assert.equal(byId(h, "doc-watermark-dialog").open, true);
  assert.equal(byId(h, "doc-wm-title").textContent, "워터마크");
  assert.equal(byId(h, "btn-doc-wm-pick").textContent.trim(), "그림 선택…");
  assert.deepEqual(Array.from(byId(h, "doc-wm-language").querySelectorAll("option"), (o) => o.textContent), ["한국어", "영어(미국)"]);
  assert.equal(byId(h, "doc-wm-scale").querySelector('option[value="auto"]').textContent, "자동");
  assert.equal(byId(h, "doc-wm-size").querySelector('option[value="auto"]').textContent, "자동");
  assert.deepEqual(Array.from(h.document.querySelectorAll("#doc-watermark-dialog .doc-wm-choice, #doc-watermark-dialog .doc-wm-washout"), (el) => el.textContent.trim()), [
    "워터마크 없음", "그림 워터마크", "텍스트 워터마크", "희미하게", "대각선", "가로", "반투명",
  ]);
  assert.deepEqual(Array.from(h.document.querySelectorAll("#doc-watermark-dialog .doc-wm-group .dialog-label"), (el) => el.textContent.trim()), [
    "배율:", "언어:", "텍스트:", "글꼴:", "크기:", "색:", "레이아웃:",
  ]);
  assert.deepEqual(Array.from(h.document.querySelectorAll("#doc-watermark-dialog .dialog-footer .dialog-btn:not([hidden])"), (el) => el.textContent.trim()), ["적용", "취소", "확인"]);
  assert.equal(byId(h, "btn-doc-wm-remove").hidden, true, "legacy remove button stays hidden for compatibility");

  byId(h, "doc-wm-mode-text").checked = true;
  fire(byId(h, "doc-wm-mode-text"));
  assert.equal(byId(h, "doc-wm-text").disabled, false);
  assert.equal(byId(h, "doc-wm-scale").disabled, true, "picture controls stay inactive in text mode");
  byId(h, "doc-wm-text").value = "대외비";
  byId(h, "doc-wm-language").value = "en";
  byId(h, "doc-wm-font").value = "Arial";
  byId(h, "doc-wm-size").value = "72";
  byId(h, "doc-wm-color").value = "#112233";
  byId(h, "doc-wm-layout-horizontal").checked = true;
  fire(byId(h, "doc-wm-layout-horizontal"));
  byId(h, "doc-wm-translucent").checked = true;
  click(h, "btn-doc-wm-apply");
  await flushAsyncTurns(6);
  assert.equal(byId(h, "doc-watermark-dialog").open, true, "적용 keeps the dialog open");
  assert.equal(payload(h).watermark, "대외비");
  assert.equal(h.editor.dataset.eoWatermarkKind, "text");
  assert.equal(h.editor.dataset.eoWatermarkLayout, "horizontal");
  assert.equal(h.editor.dataset.eoWatermarkFont, "Arial");
  assert.equal(h.editor.dataset.eoWatermarkSize, "72");
  assert.equal(h.editor.dataset.eoWatermarkColor, "#112233");
  assert.equal(h.editor.dataset.eoWatermarkTranslucent, "1");

  click(h, "btn-doc-wm-ok");
  await flushAsyncTurns(4);
  assert.equal(byId(h, "doc-watermark-dialog").open, false);
  await run(h, "layout-watermark");
  assert.equal(byId(h, "doc-wm-mode-text").checked, true);
  assert.equal(byId(h, "doc-wm-text").value, "대외비");
  assert.equal(byId(h, "doc-wm-layout-horizontal").checked, true);
  assert.equal(byId(h, "doc-wm-translucent").checked, true);
  byId(h, "doc-wm-mode-none").checked = true;
  fire(byId(h, "doc-wm-mode-none"));
  click(h, "btn-doc-wm-ok");
  await flushAsyncTurns(6);
  assert.equal(payload(h).watermark, undefined);
  assert.equal(h.editor.dataset.eoWatermarkKind, undefined);
});

test("PD-937/PD-1002: 페이지 설정 uses the three reference tabs and stages, applies layout options and keeps the footer order", async () => {
  const h = await openDoc("w-modal-doc-9-ps");
  const by = (id) => byId(h, id);
  h.userClick(studioItem(h.document, "layout-paper"));
  await flushAsyncTurns(8);
  assert.equal(by("doc-page-setup-dialog").open, true);
  assert.equal(by("doc-page-setup-dialog").dataset.psFlavor, "doc");
  assert.deepEqual(Array.from(h.document.querySelectorAll("#doc-ps-tabs .dialog-tab"), (el) => el.textContent.trim()), ["여백", "용지", "레이아웃", "문자 수/줄 수"]);
  assert.deepEqual(["doc-ps-orient-title", "doc-ps-paper-title", "doc-ps-width-label", "doc-ps-height-label", "doc-ps-margin-title", "doc-ps-margin-top-label", "doc-ps-margin-bottom-label", "doc-ps-left-label", "doc-ps-right-label", "doc-ps-gutter-label", "doc-ps-gutter-pos-label", "doc-ps-preview-title"].map((id) => by(id).textContent.trim()), [
    "용지 방향", "용지 크기(R):", "너비(W):", "높이(E):", "여백", "위쪽(T):", "아래쪽(B):", "왼쪽(L):", "오른쪽(R):", "제본용 여백(G):", "제본용 여백 위치(U):", "미리 보기",
  ]);
  assert.equal(by("btn-doc-ps-view-options").hidden, true, "인쇄 옵션 sits on the paper tab only");
  assert.deepEqual(Array.from(h.document.querySelectorAll("#doc-ps-orient-group .icon-radio-text"), (el) => el.textContent.trim()), ["세로(P)", "가로(S)"]);
  for (const id of ["width", "height", "top", "bottom", "left", "right", "gutter", "header", "footer"]) {
    const input = by("doc-ps-" + id);
    const frame = input.closest(".eo-stepper");
    assert.ok(frame, `${id} sits in a stepper frame`);
    const unit = frame.querySelector(".dialog-unit");
    assert.ok(unit, `${id} keeps its unit inside the field frame`);
    assert.equal(unit.parentElement, frame, `${id} unit shares the input frame`);
  }
  assert.ok(by("doc-ps-binding-word").closest('[data-ps-pane="margins"]'), "여러 페이지 sits on the margins tab");
  assert.deepEqual(Array.from(h.document.querySelectorAll("#doc-page-setup-dialog .dialog-footer .dialog-btn"), (el) => el.textContent.trim()), ["기본값으로 설정(D)", "취소", "확인"]);

  click(h, "doc-ps-tab-paper");
  assert.equal(by("btn-doc-ps-view-options").hidden, false, "인쇄 옵션 shows on the paper tab");
  assert.equal(by("btn-doc-ps-border").hidden, true);
  assert.equal(by("btn-doc-ps-linenum").hidden, true);

  click(h, "doc-ps-tab-layout");
  assert.deepEqual(["doc-ps-section-title", "doc-ps-layout-title", "doc-ps-page-layout-title", "doc-ps-preview-title"].map((id) => by(id).textContent.trim()), ["구역", "머리글/바닥글", "페이지", "미리 보기"]);
  assert.deepEqual(["doc-ps-section-start-label", "doc-ps-direction-label", "doc-ps-suppress-endnotes-label", "doc-ps-even-odd-label", "doc-ps-first-diff-label", "doc-ps-edge-label", "doc-ps-header-label", "doc-ps-footer-label", "doc-ps-valign-label", "doc-ps-apply-label"].map((id) => by(id).textContent.trim()), [
    "구역 시작(R):", "구역 방향(C):", "미주 인쇄 안 함(U)", "짝수와 홀수 페이지를 다르게 지정(O)", "첫 페이지를 다르게 지정(P)", "가장자리에서:", "머리글(H):", "바닥글(F):", "세로 맞춤(V):", "적용 대상(Y):",
  ]);
  assert.equal(by("btn-doc-ps-view-options").hidden, true, "인쇄 옵션 sits on the paper tab only");
  assert.equal(by("btn-doc-ps-linenum").hidden, false);
  assert.equal(by("btn-doc-ps-border").hidden, false);
  assert.deepEqual(Array.from(h.document.querySelectorAll("#btn-doc-ps-linenum, #btn-doc-ps-border"), (el) => el.textContent.trim()), ["줄 번호(N)…", "테두리(B)…"]);

  by("doc-ps-even-odd").checked = true;
  by("doc-ps-first-diff").checked = true;
  by("doc-ps-suppress-endnotes").checked = true;
  by("doc-ps-valign").value = "center";
  click(h, "btn-doc-ps-apply");
  await flushAsyncTurns(8);
  assert.equal(by("doc-page-setup-dialog").open, false);
  assert.equal(h.editor.dataset.eoEvenOdd, "true");
  assert.equal(h.editor.dataset.eoFirstPage, "true");
  assert.equal(h.editor.dataset.eoSuppressEndnotes, "true");
  assert.equal(h.editor.dataset.eoVerticalAlign, "center");
  h.userClick(studioItem(h.document, "layout-paper"));
  await flushAsyncTurns(8);
  assert.equal(by("doc-ps-even-odd").checked, true);
  assert.equal(by("doc-ps-first-diff").checked, true);
  assert.equal(by("doc-ps-suppress-endnotes").checked, true);
  assert.equal(by("doc-ps-valign").value, "center");
  by("doc-page-setup-dialog").close();
});

test("PD-937: 선택 창 uses the reference toolbar labels, arrow controls, list height and keeps show/hide actions", async () => {
  const h = await createRunHarness([p("본문")]);
  const shapes = [];
  for (const shape of ["rect", "ellipse"]) {
    const fig = h.document.createElement("figure");
    fig.className = "eo-doc-shape";
    fig.dataset.eoShape = shape;
    h.editor.appendChild(fig);
    shapes.push(fig);
  }
  await run(h, "doc-obj-select-pane");
  assert.equal(byId(h, "doc-select-dialog").open, true);
  const toolbar = h.document.querySelector("#doc-select-dialog .doc-sel-bar");
  assert.ok(toolbar, "toolbar exists");
  assert.deepEqual(Array.from(toolbar.querySelectorAll("button"), (el) => el.id), ["btn-doc-select-show-all", "btn-doc-select-hide-all", "btn-doc-select-front", "btn-doc-select-back"]);
  assert.deepEqual([byId(h, "btn-doc-select-show-all").textContent.trim(), byId(h, "btn-doc-select-hide-all").textContent.trim()], ["모두 보기", "모두 숨기기"]);
  assert.equal(byId(h, "btn-doc-select-front").getAttribute("aria-label"), "앞으로");
  assert.equal(byId(h, "btn-doc-select-back").getAttribute("aria-label"), "뒤로");
  assert.ok(byId(h, "btn-doc-select-front").querySelector(".eo-chevron-up"));
  assert.ok(byId(h, "btn-doc-select-back").querySelector(".eo-chevron:not(.eo-chevron-up)"));
  assert.equal(byId(h, "doc-select-list").children.length, 2);
  click(h, "btn-doc-select-hide-all");
  await flushAsyncTurns(4);
  assert.ok(shapes.every((fig) => fig.dataset.eoObjHidden === "1"));
  click(h, "btn-doc-select-show-all");
  await flushAsyncTurns(4);
  assert.ok(shapes.every((fig) => fig.dataset.eoObjHidden === undefined));
});
