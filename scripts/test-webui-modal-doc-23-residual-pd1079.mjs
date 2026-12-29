import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { flushAsyncTurns } from "./webui-dom-harness.mjs";
import { createRunHarness, p, rangeOf } from "./test-support/doc-run-harness.mjs";
import { studioItem } from "./test-support/modules.mjs";
import { readText } from "./test-support/read-text.mjs";
import { KNOWN_VACANT_PD_NUMBERS } from "./policy-decisions-contract.mjs";

// 모달 전수 매칭 배치 23 잔여 번들 (PD-1079): WordArt 그라데이션 채우기·텍스트 상자 변환(휘어짐)의 DOC 모델·저장·UI,
// 탐색 창 제목 및 내용 인쇄·제목 수준 표시 하위 메뉴, 미확인 항목·없는 아이콘 고정.

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SRC = (rel) => readText(path.join(REPO, rel));
const UI = (name) => SRC(`crates/consorsoffice-app/ui/${name}`);
const POLICY = SRC("docs/policy-decisions.md");
const PARITY = SRC("docs/parity/doc.md");
const DESIGN_SYSTEM = SRC("docs/design-system.md");
const WEIGHTS = JSON.parse(SRC("scripts/node-test-weights.json"));
const CHAR_FX = SRC("crates/consorsoffice-formats/src/rich_char_fx.rs");
const CHAR_ADV = SRC("crates/consorsoffice-formats/src/rich_char_adv.rs");
const WORD_BLOCKS_RUST = SRC("crates/consorsoffice-formats/src/rich_word_blocks.rs");
const OOXML_BLOCKS = SRC("crates/consorsoffice-formats/src/doc_engine/docx_read_helpers.rs");
const APP_RUNS = SRC("crates/consorsoffice-app/src/convert_structured.rs");
const APP_BLOCKS = SRC("crates/consorsoffice-app/src/convert_structured_blocks.rs");
const TEXT_FX = UI("doc-text-fx.js");
const RUNS = UI("doc-runs.js");
const SAVE = UI("save-payload.js");
const TEXTFX_DIALOG = UI("doc-font-dialog.js");
const NAV = UI("doc-nav-pane.js");
const INDEX = UI("index.html");
const ICONS = UI("icons.js");
const byId = (h, id) => h.document.getElementById(id);
const click = (h, id) => h.userClick(byId(h, id));
const fire = (el, type = "change") => el.dispatchEvent({ type, target: el, bubbles: true });
const rows = (h, id = "outline-list") => Array.from(byId(h, id).querySelectorAll(".outline-item"));
const menuLabels = (h) => Array.from(byId(h, "doc-nav-menu").querySelectorAll(":scope > .md-item > .md-label, :scope > .md-sub > .md-label"), (el) => el.textContent);
const openNavMenu = (h) => {
  const row = rows(h)[0];
  assert.ok(row, "the outline has a heading to open the menu on");
  row.dispatchEvent({ type: "contextmenu", target: row, clientX: 40, clientY: 60, bubbles: true, cancelable: true });
};
const submenuItem = (h, label) => Array.from(byId(h, "doc-nav-menu").querySelectorAll(".md-sub-panel .md-item")).find((el) => el.textContent === label);
const clickMenu = async (h, label) => {
  const row = Array.from(byId(h, "doc-nav-menu").querySelectorAll(".md-item")).find(
    (el) => el.querySelector(".md-label")?.textContent === label,
  );
  assert.ok(row, `menu item ${label} exists`);
  h.userClick(row);
  await flushAsyncTurns(4);
};

test("PD-1079 WordArt gradient has a DOC model, DOCX writer/reader, JSON validation and text-effects UI", () => {
  assert.match(CHAR_FX, /pub struct TextGradient/);
  assert.match(CHAR_FX, /pub text_gradient: Option<TextGradient>/);
  assert.match(CHAR_FX, /w14:textFill><w14:gradFill>/);
  assert.match(CHAR_FX, /w14:lin w14:ang=/);
  assert.match(CHAR_ADV, /textGradient/);
  assert.match(APP_RUNS, /textGradient/);
  assert.match(APP_RUNS, /RRGGBB,RRGGBB,0~359/);
  assert.match(RUNS, /tgrad:\s*"eoTgrad"/);
  assert.match(SAVE, /tgrad:\s*"textGradient"/);
  assert.match(TEXT_FX, /linear-gradient/);
  assert.match(TEXT_FX, /backgroundClip = "text"/);
  assert.match(TEXTFX_DIALOG, /doc-textfx-grad-angle/);
  for (const id of ["doc-textfx-grad-on", "doc-textfx-grad-stops", "doc-textfx-grad-stop-color", "doc-textfx-grad-angle"]) {
    assert.match(INDEX, new RegExp(`id="${id}"`), `${id} is in the dialog`);
  }
});

test("PD-1079 gradient dialog writes the run and refuses an angle outside 0..359", async () => {
  const h = await createRunHarness([p("가나다")]);
  const node = h.blocks[0].childNodes[0];
  h.selection.addRange(rangeOf(node, 0, node, 1));
  h.document.dispatchEvent({ type: "selectionchange" });
  await flushAsyncTurns(10);
  h.userClick(studioItem(h.document, "font-dialog"));
  await flushAsyncTurns(4);
  click(h, "btn-doc-font-effects");
  const gradOn = byId(h, "doc-textfx-grad-on");
  gradOn.checked = true;
  fire(gradOn);
  const stops0 = Array.from(byId(h, "doc-textfx-grad-stops").querySelectorAll("button"));
  h.userClick(stops0[0]);
  byId(h, "doc-textfx-grad-stop-color").value = "#ff0000";
  fire(byId(h, "doc-textfx-grad-stop-color"), "input");
  const stops1 = Array.from(byId(h, "doc-textfx-grad-stops").querySelectorAll("button"));
  h.userClick(stops1[stops1.length - 1]);
  byId(h, "doc-textfx-grad-stop-color").value = "#0000ff";
  fire(byId(h, "doc-textfx-grad-stop-color"), "input");
  const angle = byId(h, "doc-textfx-grad-angle");
  angle.value = "360";
  fire(angle, "input");
  click(h, "btn-doc-textfx-ok");
  assert.match(byId(h, "doc-textfx-status").textContent, /0~359/);
  assert.equal(byId(h, "doc-textfx-dialog").open, true, "a bad angle keeps the dialog open");
  angle.value = "180";
  fire(angle, "input");
  click(h, "btn-doc-textfx-ok");
  click(h, "btn-doc-font-apply");
  const saved = h.host.__CONSORSOFFICE_SAVE_PAYLOAD__.collectDocBlocks(h.editor)[0].runs[0];
  assert.equal(saved.textGradient, "FF0000,0000FF,180");
  const span = h.editor.querySelector(".eo-run");
  assert.match(span.style.backgroundImage, /linear-gradient\(180deg, #FF0000, #0000FF\)/);
  assert.equal(span.style.webkitTextFillColor, "transparent");
  const blocks = h.host.__CONSORSOFFICE_DOC_WORD_BLOCKS__;
  assert.equal(blocks.boxLook({ warp: { preset: "textWave1", adj: { adj1: 18000, adj2: 5000 } } }).warp.preset, "textWave1");
});

test("PD-1079 text box warp has a DOC model, DOCX roundtrip, JSON validation and a 39-preset combo", () => {
  assert.match(WORD_BLOCKS_RUST, /pub warp: Option<crate::rich_slide_ext::TextWarp>/);
  assert.match(WORD_BLOCKS_RUST, /a:prstTxWarp/);
  assert.match(WORD_BLOCKS_RUST, /a:avLst/);
  assert.match(OOXML_BLOCKS, /prstTxWarp/);
  assert.match(OOXML_BLOCKS, /local_name\(\) == "gd"/);
  assert.match(APP_BLOCKS, /"warp"/);
  assert.match(APP_BLOCKS, /warp\.adj/);
  assert.match(UI("doc-word-blocks.js"), /TB_WARPS/);
  assert.match(UI("doc-word-blocks.js"), /eoTbWarp/);
  assert.match(UI("doc-text-box-format.js"), /slide-fmt-warp/);
  const block = INDEX.slice(INDEX.indexOf('id="slide-fmt-warp"'), INDEX.indexOf("</select>", INDEX.indexOf('id="slide-fmt-warp"')));
  const options = [...block.matchAll(/<option value="([^"]*)"/g)].map((m) => m[1]);
  assert.equal(options[0], "", "변환 없음 is the empty first option");
  const wordart = UI("slide-wordart.js");
  const labels = [...wordart.matchAll(/^\s*(text\w+):/gm)].map((m) => m[1]);
  assert.equal(options.length, 40, "39 presets and 변환 없음");
  for (const preset of labels.slice(1)) assert.ok(options.includes(preset), `${preset} is in the combo`);
  assert.match(NAV, /제목 및 내용 인쇄\(P\)/);
});

test("PD-1079 navigation heading context menu prints and filters heading levels with at least one kept", async () => {
  const h = await createRunHarness([
    { tag: "h1", children: ["1장 개요"] },
    { tag: "h2", children: ["1.1 배경"] },
    p("본문"),
    { tag: "h1", children: ["2장 결론"] },
  ]);
  h.userClick(studioItem(h.document, "view-outline"));
  await flushAsyncTurns(4);
  assert.equal(byId(h, "outline-dialog").open, true);
  let prints = 0;
  const previous = h.host.__CONSORSOFFICE_OFFICE_PRINT__;
  Object.defineProperty(h.host, "__CONSORSOFFICE_OFFICE_PRINT__", {
    configurable: true,
    writable: true,
    value: { print: () => { prints += 1; } },
  });
  openNavMenu(h);
  assert.deepEqual(menuLabels(h), [
    "수준 올리기(M)", "수준 내리기(T)", "앞에 새 제목 삽입(B)", "뒤에 새 제목 삽입(A)", "새 부제(U)",
    "삭제(D)", "제목 및 내용 선택(S)", "제목 및 내용 인쇄(P)", "모두 확장(E)", "모두 축소(C)", "제목 수준 표시(H)",
  ]);
  assert.equal(byId(h, "doc-nav-menu").classList.contains("eo-ctx-has-sub"), true, "the context menu lets its side submenu paint outside it");
  const sub = byId(h, "doc-nav-menu").querySelector(".md-sub");
  assert.equal(sub.getAttribute("aria-haspopup"), "menu");
  assert.equal(sub.querySelectorAll(".md-sub-panel .md-item").length, 9);
  assert.ok(Array.from(sub.querySelectorAll(".md-sub-panel .md-item")).every((el) => el.getAttribute("role") === "menuitemcheckbox" && el.getAttribute("aria-checked") === "true"));
  await clickMenu(h, "제목 및 내용 인쇄(P)");
  assert.equal(prints, 1, "the print item calls the office print path");
  Object.defineProperty(h.host, "__CONSORSOFFICE_OFFICE_PRINT__", { configurable: true, writable: true, value: previous });

  openNavMenu(h);
  await clickMenu(h, "1");
  assert.deepEqual(rows(h).map((el) => el.textContent), ["1.1 배경"], "hiding level 1 hides level-1 headings");
  openNavMenu(h);
  assert.equal(submenuItem(h, "1").getAttribute("aria-checked"), "false");
  assert.equal(submenuItem(h, "2").getAttribute("aria-checked"), "true");

  const h2 = await createRunHarness([{ tag: "h1", children: ["1장 개요"] }, { tag: "h2", children: ["1.1 배경"] }]);
  h2.userClick(studioItem(h2.document, "view-outline"));
  await flushAsyncTurns(4);
  for (let level = 9; level >= 2; level -= 1) {
    openNavMenu(h2);
    await clickMenu(h2, String(level));
  }
  assert.deepEqual(rows(h2).map((el) => el.textContent), ["1장 개요"], "levels 2..9 are hidden and level 1 remains");
  openNavMenu(h2);
  await clickMenu(h2, "1");
  assert.deepEqual(rows(h2).map((el) => el.textContent), ["1장 개요"], "the last visible level cannot be unchecked");
  openNavMenu(h2);
  assert.equal(submenuItem(h2, "1").getAttribute("aria-checked"), "true");
});

test("PD-1087 upgrades navigation search options, heading drag reordering and the five icons without inline SVG", () => {
  assert.match(NAV, /doc-nav-search-options-menu/);
  assert.match(NAV, /draggable\s*=\s*true/);
  assert.equal(/<svg[\s>]|createElementNS/.test(NAV), false, "the navigation pane adds no inline SVG");
  assert.match(INDEX, /id="doc-nav-search-btn"[^>]*data-icon="nav-search-options"|data-icon="nav-search-options"[^>]*id="doc-nav-search-btn"/);
  for (const icon of ["nav-disclosure-open", "nav-disclosure-closed", "nav-search-options", "nav-jump-top", "color-wheel-palette", "wordart-style-0", "wordart-style-14"]) {
    assert.match(ICONS, new RegExp(`"${icon}"\\s*:`), `${icon} is registered in icons.js`);
  }
});

test("PD-1079 policy entry, weight, vacant numbers and parity/design docs are registered", () => {
  assert.match(POLICY, /^## PD-1079:/m);
  assert.match(POLICY, /- \*\*Decision \(`PD-1079`\)\*\*/);
  assert.equal((POLICY.match(/PD-1079/g) ?? []).length >= 4, true);
  assert.equal(KNOWN_VACANT_PD_NUMBERS.has(1079), false, "PD-1079 is used, not vacant");
  for (const n of [1072]) {
    assert.equal(KNOWN_VACANT_PD_NUMBERS.has(n), true, `${n} is reserved vacant`);
  }
  for (const n of [1071, 1073, 1074, 1075, 1076, 1077, 1078]) {
    assert.equal(KNOWN_VACANT_PD_NUMBERS.has(n), false, `${n} is used, not vacant`);
  }
  assert.ok(Number.isFinite(WEIGHTS["test-webui-modal-doc-23-residual-pd1079.mjs"]) && WEIGHTS["test-webui-modal-doc-23-residual-pd1079.mjs"] >= 1);
  assert.equal((PARITY.match(/PD-1079/g) ?? []).length >= 2, true);
  assert.match(DESIGN_SYSTEM, /PD-1079/);
});
