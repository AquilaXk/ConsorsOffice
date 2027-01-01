import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { readText } from "./test-support/read-text.mjs";
import { DOC_DIALOGS, PDF_DIALOGS, SHEET_DIALOGS, SLIDE_DIALOGS } from "./webkit-dom/dialogs.mjs";
import { KNOWN_DIALOG_VIOLATIONS } from "./webkit-dom/dialog-known.mjs";
import { FULL_WIDTH_ALLOWLIST, analyzeBoxWidths } from "./webkit-dom/box-width.mjs";
import { analyzeButtonWidths } from "./webkit-dom/button-width.mjs";
import { readTokenMap, tokenPx } from "./design-tokens.mjs";
import { KNOWN_VACANT_PD_NUMBERS } from "./policy-decisions-contract.mjs";

// PD-1189: the six hidden-tab dialogs (find replace, page colour picture/gradient/texture/pattern,
// form dropdown/text, slide hover action, PDF split, sheet-link current/new/email/places) use button
// width tokens, box width tokens or documented full-width allowlist entries, and every one of those
// tabs runs in the shared dialog layout stage with a verified tab switch.

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const ui = (name) => readText(path.join(REPO, "crates/consorsoffice-app/ui", name));
const HTML = ui("index.html");
const SHELL = ui("shell.css");
const TOKENS = ui("tokens.css");
const DIALOGS = readText(path.join(REPO, "scripts/webkit-dom/dialogs.mjs"));
const POLICY = readText(path.join(REPO, "docs/policy-decisions.md"));
const DESIGN_SYSTEM = readText(path.join(REPO, "docs/design-system.md"));
const WEIGHTS = JSON.parse(readText(path.join(REPO, "scripts/node-test-weights.json")));

const tagOf = (id) => {
  const at = HTML.indexOf(`id="${id}"`);
  assert.ok(at >= 0, `${id} exists in index.html`);
  const start = HTML.lastIndexOf("<", at);
  const end = HTML.indexOf(">", at);
  assert.ok(start >= 0 && end > start, `${id} exists in index.html`);
  return HTML.slice(start, end + 1);
};
const escape = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const BUTTON_TOKENS = [
  ["btn-doc-pc-file", "md"],
  ["btn-doc-pc-clear", "md"],
  ["btn-doc-pc-texture", "md"],
  ["btn-doc-pc-texture-clear", "md"],
  ["btn-sheet-link-tip-web", "lg"],
  ["btn-sheet-link-tip-doc", "lg"],
  ["btn-sheet-link-tip-new", "lg"],
  ["btn-sheet-link-tip-email", "lg"],
  ["btn-sheet-link-new-change", "md"],
  ["btn-pdf-split-browse", "md"],
];
const INPUT_TOKENS = [
  ["doc-form-options", "lg"],
  ["doc-form-default", "lg"],
  ["sheet-link-new-name", "md"],
  ["sheet-link-email-subject", "md"],
  ["pdf-split-filename", "xl"],
  ["pdf-splitmerge-range", "xl"],
  ["pdf-split-delete-range", "xl"],
];
const FULL_ALLOWED = [
  ["#sheet-link-current-label", "표시할 텍스트(긴 텍스트)"],
  ["#sheet-link-email-address", "전자 메일 주소(URL)"],
  ["#sheet-link-email-label", "표시할 텍스트(긴 텍스트)"],
  ["#sheet-link-new-label", "표시할 텍스트(긴 텍스트)"],
  ["#sheet-link-new-path", "새 문서 전체 경로(경로)"],
  ["#sheet-link-ref", "셀 참조·범위 입력(수식)"],
  ["#pdf-split-location", "저장 위치 경로"],
];
const HIDDEN_STEPS = [
  [SHEET_DIALOGS, "찾기 및 바꾸기 바꾸기 탭", "find-dialog"],
  [SHEET_DIALOGS, "하이퍼링크 현재 문서 탭", "sheet-link-dialog"],
  [SHEET_DIALOGS, "하이퍼링크 새 문서", "sheet-link-dialog"],
  [SHEET_DIALOGS, "하이퍼링크 전자 메일 탭", "sheet-link-dialog"],
  [SHEET_DIALOGS, "하이퍼링크 장소 현재 폴더 탭", "sheet-link-dialog"],
  [SHEET_DIALOGS, "하이퍼링크 장소 열어 본 웹 페이지 탭", "sheet-link-dialog"],
  [SHEET_DIALOGS, "하이퍼링크 장소 최근에 사용한 파일 탭", "sheet-link-dialog"],
  [DOC_DIALOGS, "찾기 및 바꾸기 바꾸기 탭", "find-dialog"],
  [DOC_DIALOGS, "페이지 색 그림 탭", "doc-page-color-dialog"],
  [DOC_DIALOGS, "페이지 색 그라데이션 탭", "doc-page-color-dialog"],
  [DOC_DIALOGS, "페이지 색 질감 탭", "doc-page-color-dialog"],
  [DOC_DIALOGS, "페이지 색 패턴 탭", "doc-page-color-dialog"],
  [DOC_DIALOGS, "양식 컨트롤 드롭다운 목록 탭", "doc-form-dialog"],
  [DOC_DIALOGS, "양식 컨트롤 텍스트 입력 탭", "doc-form-dialog"],
  [SLIDE_DIALOGS, "실행 설정 마우스를 위에 놓았을 때 탭", "slide-action-dialog"],
  [PDF_DIALOGS, "페이지 분할·병합 PDF 나누기 탭", "pdf-splitmerge-dialog"],
];

test("hidden-tab buttons declare their shared button width tokens", () => {
  for (const [id, width] of BUTTON_TOKENS) {
    assert.match(tagOf(id), new RegExp(`data-button-width="${width}"`), `${id} declares ${width}`);
  }
  const tokens = readTokenMap(TOKENS);
  assert.equal(tokenPx(tokens, "--button-width-md"), 88);
  assert.equal(tokenPx(tokens, "--button-width-lg"), 120);
  assert.equal(tokenPx(tokens, "--modal-slink-tip-width"), 120, "sheet-link tip width follows --button-width-lg");
  assert.equal(tokenPx(tokens, "--modal-slink-new-change-width"), 88, "sheet-link 변경 width follows --button-width-md");
});

test("hidden-tab one-line inputs declare box width tokens and long fields stay allowlisted", () => {
  for (const [id, token] of INPUT_TOKENS) {
    assert.match(tagOf(id), new RegExp(`data-width-token="${token}"`), `${id} declares ${token}`);
  }
  assert.match(SHELL, /#doc-form-dialog \.dialog-text-input\[data-width-token="lg"\] \{ flex: none; width: var\(--control-width-lg\); \}/);
  assert.match(SHELL, /#pdf-splitmerge-dialog \.pdf-sm-row \.dialog-text-input\[data-width-token="xl"\] \{ flex: none; width: var\(--control-width-xl\); \}/);
  assert.match(SHELL, /#sheet-link-pane-new #sheet-link-new-name \{[^}]*width: var\(--control-width-md\);/);
  assert.match(SHELL, /#sheet-link-pane-email #sheet-link-email-subject \{[^}]*width: var\(--control-width-md\);/);
  const allow = new Map(FULL_WIDTH_ALLOWLIST.map((entry) => [entry.id, entry.reason]));
  for (const [id, reason] of FULL_ALLOWED) {
    assert.equal(allow.get(id), reason, `${id} is allowlisted with its reason`);
  }
  for (const [id] of INPUT_TOKENS) {
    assert.equal(allow.has(`#${id}`), false, `#${id} takes a token instead of full`);
  }
  assert.equal(new Set(FULL_WIDTH_ALLOWLIST.map((entry) => entry.id)).size, FULL_WIDTH_ALLOWLIST.length, "full width allowlist ids are unique");
});

test("hidden tabs run in the shared dialog layout stage through a verified tab switch", () => {
  for (const [list, name, dialogId] of HIDDEN_STEPS) {
    const step = list.find(([stepName]) => stepName === name);
    assert.ok(step, `${name} step exists`);
    assert.equal(step[1], dialogId, `${name} measures ${dialogId}`);
    assert.equal(KNOWN_DIALOG_VIOLATIONS[name], undefined, `${name} has no baseline allowance`);
    const definition = new RegExp(`\\["${escape(name)}", "${escape(dialogId)}", \\[([\\s\\S]*?)\\]\\]`).exec(DIALOGS);
    assert.ok(definition, `${name} definition is readable`);
    assert.match(definition[1], /tab\("/, `${name} uses the verified tab helper`);
  }
  const pdfSplit = HIDDEN_STEPS.at(-1)[0].find(([name]) => name === "페이지 분할·병합 PDF 나누기 탭");
  assert.match(String(pdfSplit[2]), /splitMerge/, "PDF split tab opens through the dialog opener so its listeners bind");
  assert.match(DIALOGS, /const tab = \(dialogId, selector\) => async \(page\) => \{[\s\S]*waitForSelector\(`#\$\{dialogId\}\[open\]`\)[\s\S]*aria-selected"\) === "true"/);
  assert.deepEqual(Object.values(KNOWN_DIALOG_VIOLATIONS).flat().filter((key) => key.includes("sheet-link-dialog") || key.includes("doc-page-color-dialog") || key.includes("doc-form-dialog") || key.includes("slide-action-dialog") || key.includes("pdf-splitmerge-dialog")), [], "no hidden-tab baseline allowance");
});

test("runtime analyzers accept the token fields and refuse full abuse or undersized buttons", () => {
  const tokens = { sm: 88, md: 136, lg: 200, xl: 248, full: "100%" };
  const boxItem = (overrides = {}) => ({
    name: "input.dialog-text-input",
    kind: "input",
    classes: ["dialog-text-input"],
    box: { left: 0, right: 136, top: 0, bottom: 24, width: 136, height: 24 },
    fillGap: 141,
    leftInset: 0,
    trailing: false,
    inGrid: false,
    iconOnly: false,
    leadingIcon: null,
    colorChip: false,
    ...overrides,
  });
  for (const [id, width] of [["#sheet-link-new-name", 136], ["#sheet-link-email-subject", 136], ["#doc-form-options", 200], ["#doc-form-default", 200], ["#pdf-split-filename", 248], ["#pdf-splitmerge-range", 248]]) {
    const token = { 136: "md", 200: "lg", 248: "xl" }[width];
    const item = boxItem({
      name: `input${id}.dialog-text-input`,
      controlId: id,
      expectedToken: token,
      box: { left: 0, right: width, top: 0, bottom: 24, width, height: 24 },
      fillGap: width === 248 ? 206 : 141,
      contentWidth: width === 248 ? 454 : width === 200 ? 394 : 277,
    });
    assert.deepEqual(analyzeBoxWidths("dialog", [item], tokens), [], `${id} ${token} passes`);
  }
  for (const [id] of FULL_ALLOWED) {
    const item = boxItem({ name: `input${id}.dialog-text-input`, controlId: id, box: { left: 0, right: 277, top: 0, bottom: 24, width: 277, height: 24 }, fillGap: 0, contentWidth: 277 });
    assert.deepEqual(analyzeBoxWidths("dialog", [item], tokens), [], `${id} full width passes with its allowlist reason`);
  }
  const unlisted = boxItem({ name: "input#sheet-link-new-name.dialog-text-input", controlId: "#sheet-link-new-name", box: { left: 0, right: 277, top: 0, bottom: 24, width: 277, height: 24 }, fillGap: 0, contentWidth: 277 });
  assert.ok(analyzeBoxWidths("dialog", [unlisted], tokens).some((v) => v.rule === "full-abuse"), "an unallowlisted one-line name at full width is refused");
  const wideName = boxItem({ name: "input#sheet-link-new-name.dialog-text-input", controlId: "#sheet-link-new-name", box: { left: 0, right: 200, top: 0, bottom: 24, width: 200, height: 24 }, fillGap: 77, contentWidth: 277 });
  assert.ok(analyzeBoxWidths("dialog", [wideName], tokens).some((v) => v.rule === "row-dominance"), "lg in the narrow sheet-link panel is refused by the row ratio");

  const button = (overrides = {}) => ({
    name: "button.dialog-btn", classes: ["dialog-btn"], text: "작업", iconOnly: false, inGrid: false, findLayout: null, fillsRow: false,
    parentClasses: ["dialog-row"], parentKey: "div.dialog-row",
    box: { left: 0, right: 88, top: 0, bottom: 24, width: 88, height: 24 },
    contentBox: { left: 12, right: 66.5, top: 4, bottom: 20 },
    overflow: 0, clippedText: false, computed: { textOverflow: "clip" },
    ...overrides,
  });
  const buttonTokens = { sm: 64, md: 88, lg: 120, xl: 152, paddingX: 12, borderWidth: 1 };
  assert.deepEqual(analyzeButtonWidths("dialog", [button()], buttonTokens), [], "그림 선택… at md 88 passes");
  const tip = button({ name: "button#btn-sheet-link-tip-doc.dialog-btn", box: { left: 0, right: 120, top: 0, bottom: 24, width: 120, height: 24 }, contentBox: { left: 12, right: 83.3, top: 4, bottom: 20 } });
  assert.deepEqual(analyzeButtonWidths("dialog", [tip], buttonTokens), [], "화면 설명(P)… at lg 120 passes");
  assert.ok(analyzeButtonWidths("dialog", [{ ...tip, box: { ...tip.box, width: 88, right: 88 } }], buttonTokens).some((v) => v.rule === "bucket"), "화면 설명(P)… at md 88 is refused");
});

test("PD-1189 policy, design note and test weight are registered", () => {
  assert.match(POLICY, /^## PD-1189: .*숨김 탭 6종/m);
  assert.match(POLICY, /- \*\*Decision \(`PD-1189`\)\*\*/);
  assert.match(POLICY, /scripts\/test-webui-hidden-tab-noncombo-pd1189\.mjs/);
  assert.match(DESIGN_SYSTEM, /PD-1189/);
  assert.ok(Number.isFinite(WEIGHTS["test-webui-hidden-tab-noncombo-pd1189.mjs"]) && WEIGHTS["test-webui-hidden-tab-noncombo-pd1189.mjs"] >= 1);
  assert.equal(KNOWN_VACANT_PD_NUMBERS.has(1189), false, "PD-1189 is used, not vacant");
});
