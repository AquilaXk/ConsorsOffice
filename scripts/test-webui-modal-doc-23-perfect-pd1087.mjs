import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { flushAsyncTurns } from "./webui-dom-harness.mjs";
import { createRunHarness, p, rangeOf } from "./test-support/doc-run-harness.mjs";
import { studioItem } from "./test-support/modules.mjs";
import { readText } from "./test-support/read-text.mjs";
import { KNOWN_VACANT_PD_NUMBERS } from "./policy-decisions-contract.mjs";

// 모달 전수 매칭 배치 23 완전 번들 (PD-1087): 없는 아이콘 5종, 다중 중지점·다유형 그라데이션,
// 텍스트 변환 39종 갤러리·본문 SVG 렌더링, 탐색 창 검색 옵션 드롭다운·개체 검색·제목 끌어다 놓기.

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SRC = (rel) => readText(path.join(REPO, rel));
const POLICY = SRC("docs/policy-decisions.md");
const PARITY = SRC("docs/parity/doc.md");
const DESIGN_SYSTEM = SRC("docs/design-system.md");
const WEIGHTS = JSON.parse(SRC("scripts/node-test-weights.json"));
const byId = (h, id) => h.document.getElementById(id);
const click = (h, id) => h.userClick(byId(h, id));
const fire = (el, type = "change") => el.dispatchEvent({ type, target: el, bubbles: true });

test("PD-1087 all five missing icon families render SVG glyphs with unique gradient IDs", async () => {
  const h = await createRunHarness([p("샘플 텍스트")]);
  const icons = h.host.__CONSORSOFFICE_ICONS__;
  assert.ok(icons?.hasIcon, "icons API exposes hasIcon");
  const required = [
    "nav-disclosure-open",
    "nav-disclosure-closed",
    "nav-search-options",
    "nav-jump-top",
    "color-wheel-palette",
    ...Array.from({ length: 15 }, (_, i) => `wordart-style-${i}`),
  ];
  for (const name of required) {
    assert.equal(icons.hasIcon(name), true, `${name} is registered`);
    const svg = icons.createIcon(h.document, name);
    assert.equal(svg.tagName.toLowerCase(), "svg", `${name} builds an SVG element`);
  }

  // Per-call gradient defs use unique IDs so hidden dialogs never collide.
  const waA = icons.createIcon(h.document, "wordart-style-4");
  const waB = icons.createIcon(h.document, "wordart-style-4");
  const gradA = waA.querySelector("linearGradient")?.getAttribute("id");
  const gradB = waB.querySelector("linearGradient")?.getAttribute("id");
  assert.ok(gradA && gradB && gradA !== gradB, "per-call gradient defs use unique IDs");

  // Row 3 Col 4 (wordart-style-13) uses white fill + orange outline matching the reference gallery,
  // and nav-search-options uses WCAG-accessible blue across light and dark themes.
  const wa13Paths = Array.from(icons.createIcon(h.document, "wordart-style-13").querySelectorAll("path"));
  assert.ok(wa13Paths.some((p) => p.getAttribute("fill") === "#ffffff" && p.getAttribute("stroke") === "#ed7d31"));
  const navSearchPaths = Array.from(icons.createIcon(h.document, "nav-search-options").querySelectorAll("path"));
  assert.ok(navSearchPaths.some((p) => p.getAttribute("stroke") === "#357bff"));

  // WordArt gallery renders all 15 individual vector illustrations while keeping a11y text "A".
  h.userClick(studioItem(h.document, "insert-wordart"));
  await flushAsyncTurns(4);
  const waTiles = Array.from(byId(h, "doc-wa-grid").querySelectorAll(".slide-wa-style"));
  assert.equal(waTiles.length, 15);
  waTiles.forEach((tile, idx) => {
    assert.equal(tile.querySelector(".slide-wa-sample")?.dataset.icon, `wordart-style-${idx}`);
    assert.ok(tile.querySelector("svg.eo-icon"), `WordArt tile ${idx} renders SVG`);
    assert.equal(tile.textContent.trim(), "A");
  });

  // Page color picker "다른 색…" button carries the 5-sector color wheel palette glyph.
  h.userClick(studioItem(h.document, "layout-page-color"));
  await flushAsyncTurns(8);
  const swatchBtn = byId(h, "doc-page-color-dialog").querySelector("#doc-pc-color-host [data-color-toggle]");
  assert.ok(swatchBtn, "page color swatch toggle exists");
  h.userClick(swatchBtn);
  await flushAsyncTurns(2);
  const moreBtn = Array.from(byId(h, "doc-page-color-dialog").querySelectorAll("button")).find(
    (b) => b.textContent.trim() === "다른 색…",
  );
  assert.ok(moreBtn, "다른 색… button exists in page color palette");
  assert.equal(moreBtn.querySelector("[data-icon]")?.dataset.icon, "color-wheel-palette");
  assert.ok(moreBtn.querySelector("svg.eo-icon"), "다른 색… renders color wheel SVG");
});

test("PD-1087 multi-stop gradient UI supports kinds, directions, stops, transparency and rejects hostile strings", async () => {
  const h = await createRunHarness([p("그라데이션 테스트")]);
  const FX = h.host.__CONSORSOFFICE_DOC_TEXT_FX__;

  // Fail-closed validation on adversarial inputs.
  for (const bad of [
    "",
    "linear;360;0:FF0000,100:0000FF",
    "linear;90;0:FF0000",
    "radial;unknown;0:FF0000,100:0000FF",
    "path;tl;0:FF0000,100:0000FF",
    "linear;90;0:FF0000:101,100:0000FF",
    "linear;90;" + Array.from({ length: 11 }, (_, i) => `${i * 10}:112233`).join(","),
    "conic;90;0:FF0000,100:0000FF",
  ]) {
    assert.equal(FX.parseGradient(bad), null, `bad gradient rejected: ${bad}`);
  }

  const node = h.blocks[0].childNodes[0];
  h.selection.addRange(rangeOf(node, 0, node, 5));
  h.document.dispatchEvent({ type: "selectionchange" });
  await flushAsyncTurns(8);
  h.userClick(studioItem(h.document, "font-dialog"));
  await flushAsyncTurns(4);
  click(h, "btn-doc-font-effects");

  const gradOn = byId(h, "doc-textfx-grad-on");
  gradOn.checked = true;
  fire(gradOn);
  const kind = byId(h, "doc-textfx-grad-kind");
  kind.value = "radial";
  fire(kind);
  const dir = byId(h, "doc-textfx-grad-dir");
  dir.value = "tl";
  fire(dir);
  click(h, "btn-doc-textfx-grad-add");
  assert.equal(byId(h, "doc-textfx-grad-stops").querySelectorAll("button").length, 3, "third stop added");

  const stopColor = byId(h, "doc-textfx-grad-stop-color");
  stopColor.value = "#ff8800";
  fire(stopColor, "input");
  const stopPos = byId(h, "doc-textfx-grad-stop-pos");
  stopPos.value = "40";
  fire(stopPos, "input");
  const stopTrans = byId(h, "doc-textfx-grad-stop-trans");
  stopTrans.value = "25";
  fire(stopTrans, "input");

  assert.match(byId(h, "doc-textfx-grad-preview").style.backgroundImage, /radial-gradient\(circle at 0% 0%/);
  // Adding a stop while the last stop (100%) is selected focuses the newly created 90% stop.
  const stopBtns = Array.from(byId(h, "doc-textfx-grad-stops").querySelectorAll("button"));
  h.userClick(stopBtns.at(-1));
  click(h, "btn-doc-textfx-grad-add");
  assert.equal(byId(h, "doc-textfx-grad-stop-pos").value, "90", "new stop added before last stop is selected");
  click(h, "btn-doc-textfx-grad-remove");

  // Unsorted stops passed to gradientCss are sorted before emitting CSS stops.
  const sortedCss = FX.gradientCss({
    kind: "linear",
    direction: "center",
    angleDeg: 90,
    stops: [
      { pos: 80, color: "0000FF", alpha: 100 },
      { pos: 20, color: "FF0000", alpha: 100 },
    ],
  });
  assert.match(sortedCss, /#FF0000 20%, #0000FF 80%/);

  click(h, "btn-doc-textfx-ok");
  click(h, "btn-doc-font-apply");

  const saved = h.host.__CONSORSOFFICE_SAVE_PAYLOAD__.collectDocBlocks(h.editor)[0].runs[0];
  assert.equal(saved.textGradient, "radial;tl;0:1E5EFF,40:FF8800:75,100:0EA5E9");
  const span = h.editor.querySelector(".eo-run");
  assert.match(span.style.backgroundImage, /radial-gradient\(circle at 0% 0%.*rgba\(255, 136, 0, 0\.75\) 40%/);

  // Reopening text effects on radial gradient syncs both custom-select visible labels.
  const runText = span.firstChild;
  h.selection.removeAllRanges();
  h.selection.addRange(rangeOf(runText, 0, runText, 3));
  h.document.dispatchEvent({ type: "selectionchange" });
  await flushAsyncTurns(4);
  h.userClick(studioItem(h.document, "font-dialog"));
  await flushAsyncTurns(4);
  click(h, "btn-doc-font-effects");
  assert.equal(byId(h, "doc-textfx-grad-kind").value, "radial");
  assert.equal(byId(h, "doc-textfx-grad-dir").value, "tl");
  const kindLabel = h.document.querySelector('.custom-select[data-select-id="doc-textfx-grad-kind"] .custom-select-value');
  const dirLabel = h.document.querySelector('.custom-select[data-select-id="doc-textfx-grad-dir"] .custom-select-value');
  if (kindLabel) assert.equal(kindLabel.textContent.trim(), "방사형");
  if (dirLabel) assert.equal(dirLabel.textContent.trim(), "왼쪽 위 모서리에서");
});

test("PD-1087 all 39 text warp presets render in gallery and editor while save-payload skips warp overlay", async () => {
  const h = await createRunHarness([p("본문 휘어짐 끝")]);
  const TW = h.host.__CONSORSOFFICE_SLIDE_TEXTWARP__;
  const TBF = h.host.__CONSORSOFFICE_DOC_TEXT_BOX_FORMAT__;
  assert.ok(TW?.build, "slide-textwarp engine is loaded");
  assert.ok(TBF?.renderWarp, "doc-text-box-format exposes renderWarp");

  // Select text and insert a WordArt text box so cursor is inside `.eo-textbox`.
  const initText = h.blocks[0].firstChild;
  h.selection.addRange(rangeOf(initText, 3, initText, 6));
  h.document.dispatchEvent(new Event("selectionchange"));
  await flushAsyncTurns(8);
  h.userClick(studioItem(h.document, "insert-wordart"));
  await flushAsyncTurns(4);
  const waTiles = byId(h, "doc-wa-grid").querySelectorAll(".slide-wa-style");
  h.userClick(waTiles[4]);
  click(h, "btn-doc-wa-ok");
  await flushAsyncTurns(8);

  const box = h.editor.querySelector(".eo-textbox");
  assert.ok(box, "WordArt inserted a text box");
  const textNode = box.querySelector("p")?.firstChild?.firstChild || box.querySelector("p")?.firstChild;
  assert.ok(textNode, "text box has text content");
  h.selection.removeAllRanges();
  h.selection.addRange(rangeOf(textNode, 0, textNode, 0));

  // Open 도형 서식 dialog to verify 40-tile visual warp gallery (none + 4 follow-path + 35 warp).
  h.userClick(studioItem(h.document, "format-textbox"));
  await flushAsyncTurns(4);
  const gallery = byId(h, "doc-warp-gallery");
  const tiles = Array.from(gallery.querySelectorAll("[data-warp-preset]"));
  assert.equal(tiles.length, 40, "변환 없음 + 39 presets rendered in visual gallery");
  const nonEmptyPresets = tiles.filter((t) => t.dataset.warpPreset).map((t) => t.dataset.warpPreset);
  assert.equal(nonEmptyPresets.length, 39);
  for (const tile of tiles) {
    assert.ok(tile.querySelector("svg.slide-warp"), `gallery tile ${tile.dataset.warpPreset || "none"} renders SVG`);
  }

  // Click a warp tile (textWave1) and apply.
  const waveTile = tiles.find((t) => t.dataset.warpPreset === "textWave1");
  assert.ok(waveTile);
  h.userClick(waveTile);
  assert.equal(byId(h, "slide-fmt-warp").value, "textWave1");
  click(h, "btn-slide-fmt-ok");
  await flushAsyncTurns(4);

  assert.equal(box.dataset.eoTbWarp, "textWave1");
  assert.equal(box.classList.contains("is-warped"), true);
  const layer = box.querySelector(".doc-warp-layer");
  assert.ok(layer, "editor text box renders .doc-warp-layer overlay");
  assert.equal(layer.dataset.eoWarpPreset, "textWave1");
  assert.ok(layer.querySelector("svg.slide-warp"), "overlay contains warp SVG");

  // Save payload excludes `.doc-warp-layer` so SVG text is never duplicated into saved runs.
  const savedBlocks = h.host.__CONSORSOFFICE_SAVE_PAYLOAD__.collectDocBlocks(h.editor);
  const savedBox = savedBlocks.flatMap((b) => b.textBoxes || [])[0];
  assert.ok(savedBox, "saved blocks contain the text box");
  assert.equal(savedBox.warp?.preset, "textWave1");
  const savedBoxText = savedBox.paragraphs.map((para) => para.runs.map((r) => r.text).join("")).join("\n");
  assert.equal(savedBoxText, "휘어짐", "warp SVG text is not duplicated in saved payload");

  // Every one of the 39 presets builds a non-null SVG inside renderWarp, and closed paths like textCircle
  // rotate their seam opposite the top so anchor === 0.5 avoids left-half SVG textPath clipping.
  const circleBaselines = TW.baselines("textCircle", 58, 58, {}, 1, 12);
  assert.equal(circleBaselines.anchor, 0.5, "closed circle path centers at 50% with bottom seam");
  for (const preset of nonEmptyPresets) {
    box.dataset.eoTbWarp = preset;
    const built = TBF.renderWarp(box);
    assert.ok(built?.querySelector("svg.slide-warp"), `editor renderWarp succeeds for ${preset}`);
  }
});

test("PD-1087 navigation pane supports search options dropdown, wildcard/case/whole-word, object search and heading drag-and-drop", async () => {
  const h = await createRunHarness([
    { tag: "h1", children: ["1장 개요"] },
    p("Alpha alpha alphaBet"),
    { tag: "h2", children: ["1.1 세부"] },
    p("세부 본문"),
    { tag: "h1", children: ["2장 결론"] },
    p("결론 본문"),
  ]);
  // Add a table so object search 표(T) finds it.
  const tbl = h.document.createElement("table");
  const tr = h.document.createElement("tr");
  const td = h.document.createElement("td");
  td.textContent = "표 셀";
  tr.appendChild(td);
  tbl.appendChild(tr);
  h.editor.appendChild(tbl);

  h.userClick(studioItem(h.document, "view-outline"));
  await flushAsyncTurns(4);

  // Open search options dropdown menu.
  click(h, "doc-nav-search-btn");
  await flushAsyncTurns(2);
  const optMenu = byId(h, "doc-nav-search-options-menu");
  assert.equal(optMenu.hidden, false);
  const optLabels = Array.from(optMenu.querySelectorAll(".md-item .md-label"), (el) => el.textContent);
  assert.deepEqual(optLabels, [
    "옵션(O)…", "고급 찾기(F)…", "바꾸기(R)…", "이동(G)…",
    "그래픽(G)", "표(T)", "수식(E)", "각주/미주(N)", "메모(C)",
  ]);

  // Toggle inline search options panel via 옵션(O)…
  const optItem = Array.from(optMenu.querySelectorAll(".md-item")).find((el) => el.textContent === "옵션(O)…");
  h.userClick(optItem);
  await flushAsyncTurns(2);
  assert.equal(byId(h, "doc-nav-search-opts-panel").hidden, false);

  const input = byId(h, "doc-nav-search-input");
  input.value = "Alpha";
  fire(input, "input");
  await flushAsyncTurns(4);
  assert.equal(byId(h, "doc-nav-search-count").textContent, "3개 결과");

  // Match case narrows 3 -> 1.
  const caseCb = byId(h, "doc-nav-opt-case");
  caseCb.checked = true;
  fire(caseCb, "change");
  await flushAsyncTurns(2);
  assert.equal(byId(h, "doc-nav-search-count").textContent, "1개 결과");

  // Whole word without case narrows 3 -> 2 ("Alpha" and "alpha", excluding "alphaBet").
  caseCb.checked = false;
  fire(caseCb, "change");
  const wordCb = byId(h, "doc-nav-opt-word");
  wordCb.checked = true;
  fire(wordCb, "change");
  await flushAsyncTurns(2);
  assert.equal(byId(h, "doc-nav-search-count").textContent, "2개 결과");

  // Wildcard search ("alpha*t") matches "alphaBet" without ReDoS.
  wordCb.checked = false;
  fire(wordCb, "change");
  const wildCb = byId(h, "doc-nav-opt-wild");
  wildCb.checked = true;
  fire(wildCb, "change");
  input.value = "alpha*t";
  fire(input, "input");
  await flushAsyncTurns(4);
  assert.equal(byId(h, "doc-nav-search-count").textContent, "1개 결과");

  // Wildcard + whole-word combination ("alph*") still finds full words instead of truncating at shortest non-boundary prefix.
  wordCb.checked = true;
  fire(wordCb, "change");
  input.value = "alph*";
  fire(input, "input");
  await flushAsyncTurns(4);
  assert.equal(byId(h, "doc-nav-search-count").textContent, "3개 결과");

  // Warped text box overlay (.doc-warp-layer SVG) is excluded from text search so matches are never duplicated.
  const warpBox = h.document.createElement("div");
  warpBox.className = "eo-textbox is-warped";
  warpBox.dataset.eoTextbox = "1";
  warpBox.dataset.eoTbWarp = "textWave1";
  const warpP = h.document.createElement("p");
  warpP.textContent = "고유휘어짐토큰";
  warpBox.appendChild(warpP);
  h.editor.appendChild(warpBox);
  h.host.__CONSORSOFFICE_DOC_TEXT_BOX_FORMAT__.renderWarp(warpBox);
  wildCb.checked = false;
  fire(wildCb, "change");
  wordCb.checked = false;
  fire(wordCb, "change");
  input.value = "고유휘어짐토큰";
  fire(input, "input");
  await flushAsyncTurns(4);
  assert.equal(byId(h, "doc-nav-search-count").textContent, "1개 결과");
  warpBox.remove();

  // Add a trailing footer metadata section to verify heading drag-and-drop never swallows metadata sections.
  const footerSec = h.document.createElement("section");
  footerSec.dataset.eoHf = "footer";
  const footerP = h.document.createElement("p");
  footerP.textContent = "바닥글 메타";
  footerSec.appendChild(footerP);
  h.editor.appendChild(footerSec);

  // Object search: 표(T) lists the document table in Results tab.
  click(h, "doc-nav-search-btn");
  await flushAsyncTurns(2);
  const tblOpt = Array.from(optMenu.querySelectorAll(".md-item")).find((el) => el.textContent === "표(T)");
  h.userClick(tblOpt);
  await flushAsyncTurns(2);
  assert.equal(byId(h, "doc-nav-search-count").textContent, "표: 1개 결과");

  // Switch back to Headings tab and verify drag-and-drop section reordering + Undo.
  click(h, "doc-nav-tab-headings");
  await flushAsyncTurns(2);
  const rows = () => Array.from(byId(h, "outline-list").querySelectorAll(".outline-item"));
  assert.deepEqual(rows().map((r) => r.textContent), ["1장 개요", "1.1 세부", "2장 결론"]);
  assert.equal(rows()[0].draggable, true);

  // Dropping section 1 onto its own child (1.1) is refused.
  rows()[0].dispatchEvent({ type: "dragstart", target: rows()[0], dataTransfer: { setData() {} }, bubbles: true });
  rows()[1].dispatchEvent({ type: "dragover", target: rows()[1], clientY: 10, bubbles: true, cancelable: true });
  rows()[1].dispatchEvent({ type: "drop", target: rows()[1], bubbles: true, cancelable: true });
  assert.deepEqual(rows().map((r) => r.textContent), ["1장 개요", "1.1 세부", "2장 결론"]);

  // Dragging "2장 결론" before "1장 개요" moves "2장 결론" + its paragraph ahead of "1장 개요".
  rows()[2].dispatchEvent({ type: "dragstart", target: rows()[2], dataTransfer: { setData() {} }, bubbles: true });
  rows()[0].getBoundingClientRect = () => ({ top: 0, height: 24 });
  rows()[0].dispatchEvent({ type: "dragover", target: rows()[0], clientY: 4, bubbles: true, cancelable: true });
  rows()[0].dispatchEvent({ type: "drop", target: rows()[0], bubbles: true, cancelable: true });
  await flushAsyncTurns(2);
  assert.deepEqual(rows().map((r) => r.textContent), ["2장 결론", "1장 개요", "1.1 세부"]);
  assert.equal(h.editor.children[0].textContent, "2장 결론");
  assert.equal(h.editor.children[1].textContent, "결론 본문");
  assert.equal(h.editor.children[2].tagName, "TABLE");
  assert.equal(h.editor.children[3].textContent, "1장 개요");
  assert.equal(h.editor.children[h.editor.children.length - 1]?.dataset?.eoHf, "footer", "trailing metadata section stays anchored at end");

  // Undo restores original order in one step.
  h.userClick(studioItem(h.document, "studio-undo"));
  await flushAsyncTurns(8);
  assert.deepEqual(rows().map((r) => r.textContent), ["1장 개요", "1.1 세부", "2장 결론"]);
});

test("PD-1087 policy, vacant numbers, weights, design-system and parity docs are synced", () => {
  assert.match(POLICY, /^## PD-1087:/m);
  assert.match(POLICY, /- \*\*Decision \(`PD-1087`\)\*\*/);
  assert.equal(KNOWN_VACANT_PD_NUMBERS.has(1087), false);
  assert.equal(KNOWN_VACANT_PD_NUMBERS.has(1085), false);
  assert.equal(KNOWN_VACANT_PD_NUMBERS.has(1086), false);
  assert.ok(Number.isFinite(WEIGHTS["test-webui-modal-doc-23-perfect-pd1087.mjs"]) && WEIGHTS["test-webui-modal-doc-23-perfect-pd1087.mjs"] >= 1);
  assert.match(DESIGN_SYSTEM, /PD-1087/);
  assert.equal((PARITY.match(/PD-1087/g) ?? []).length >= 2, true);
});
