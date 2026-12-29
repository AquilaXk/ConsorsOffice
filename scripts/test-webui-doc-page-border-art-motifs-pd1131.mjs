import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { flushAsyncTurns } from "./webui-dom-harness.mjs";
import { studioItem } from "./test-support/modules.mjs";
import { createRunHarness, p } from "./test-support/doc-run-harness.mjs";

// DOC 페이지 테두리 장식하기 164종 완전 번들 검증 (PD-1131):
// ECMA-376 ST_Border 표준 164종 모티프의 순서·SVG 생성·드롭다운 스트립·3x3 border-image·
// Rust 모델/DOCX/ODT/PDF 동기화·Fail-Closed 입력 검증을 확인한다.

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const byId = (h, id) => h.document.getElementById(id);
const run = async (h, cmd) => {
  h.userClick(studioItem(h.document, cmd));
  await flushAsyncTurns(8);
};
const click = (h, id) => h.userClick(byId(h, id));
const change = (h, id, value) => {
  const el = byId(h, id);
  el.value = String(value);
  el.dispatchEvent({ type: "change", target: el, bubbles: true });
};
const payload = (h) => h.host.__CONSORSOFFICE_SAVE_DOC_META__.collectDocAnnotations(h.editor);

test("PD-1131: border-styles exposes all 164 ECMA-376 art motifs in exact reference order and matches Rust enum", async () => {
  const h = await createRunHarness([p("본문")]);
  const bs = h.host.__CONSORSOFFICE_BORDER_STYLES__;
  assert.ok(bs);
  assert.equal(bs.PAGE_BORDER_ARTS.length, 165, "(없음) + 164 art motifs");
  assert.deepEqual(bs.PAGE_BORDER_ARTS[0], ["none", "(없음)"]);

  const uiIds = bs.PAGE_BORDER_ARTS.slice(1).map(([id]) => id);
  assert.equal(new Set(uiIds).size, 164, "all 164 motif wire names are unique");
  assert.equal(uiIds[0], "apples", "#1 is apples");
  assert.equal(uiIds[1], "mapleMuffins", "#2 is mapleMuffins");
  assert.equal(uiIds[2], "cakeSlice", "#3 is cakeSlice");
  assert.equal(uiIds[146], "basicWhiteDots", "#147 is basicWhiteDots");
  assert.equal(uiIds[147], "basicWideMidline", "#148 is basicWideMidline");
  assert.equal(uiIds[162], "couponCutoutDashes", "#163 is couponCutoutDashes");
  assert.equal(uiIds[163], "couponCutoutDots", "#164 is couponCutoutDots");

  // Cross-check exact 1:1 list and order against Rust `RichPageBorderArt` in `rich_page_look.rs`.
  const rustSrc = fs.readFileSync(path.join(REPO, "crates/consorsoffice-formats/src/rich_page_look.rs"), "utf8");
  const block = /define_page_border_art!\s*\{([\s\S]*?)\n\}/.exec(rustSrc);
  assert.ok(block, "define_page_border_art! macro invocation exists");
  const rustIds = [...block[1].matchAll(/\(\s*[A-Z][A-Za-z0-9]*\s*,\s*"([^"]+)"\s*,\s*[A-Z][A-Za-z0-9]*\s*\)/g)].map((m) => m[1]);
  assert.deepEqual(uiIds, rustIds, "UI PAGE_BORDER_ARTS order matches Rust RichPageBorderArt 1:1");

  // Every motif generates valid dropdown SVG strip, 1x tile SVG, and 3x3 border-image SVG data URI.
  for (const [id, label] of bs.PAGE_BORDER_ARTS.slice(1)) {
    assert.ok(label && label.length > 0, `label present for ${id}`);
    assert.equal(bs.isValidPageBorderArt(id), true, `valid art ${id}`);
    const strip = bs.markup("docArt", id, label);
    assert.match(strip, /^<svg[^>]+viewBox="0 0 125 20"/, `dropdown strip for ${id}`);
    const tile = bs.artMotifSvg(id, "#1F4E79");
    assert.match(tile, /^<svg[^>]+viewBox="0 0 24 24"/, `1x tile for ${id}`);
    const uri = bs.artBorderImageUrl(id, "1F4E79");
    assert.match(uri, /^data:image\/svg\+xml;charset=utf-8,/, `border-image URI for ${id}`);
  }
  assert.equal(bs.markup("docArt", "none"), "");
  assert.equal(bs.isValidPageBorderArt("unknownMotif"), false);
  assert.equal(bs.artBorderImageUrl("unknownMotif", ""), "");
});

test("PD-1131: page border dialog populates 165 art options, renders bands seamlessly, and saves round-trip", async () => {
  const h = await createRunHarness([p("본문")]);
  await run(h, "layout-page-border");
  const artSel = byId(h, "doc-pg-art");
  assert.equal(artSel.querySelectorAll("option").length, 165);
  assert.equal(artSel.querySelectorAll("option")[0].value, "none");
  assert.equal(artSel.querySelectorAll("option")[1].value, "apples");
  assert.equal(artSel.querySelectorAll("option")[164].value, "couponCutoutDots");

  // Band motif (celticKnotwork) uses seamless `round` repeat and 90-degree rotated left/right edges.
  change(h, "doc-pg-art", "celticKnotwork");
  change(h, "doc-pg-width", "16");
  const preview = byId(h, "doc-pg-preview");
  assert.equal(preview.dataset.eoArt, "celticKnotwork");
  assert.equal(preview.style.borderImageRepeat, "round");
  assert.match(preview.style.borderImageSource, /data:image\/svg\+xml/);
  assert.match(h.host.__CONSORSOFFICE_BORDER_STYLES__.artFrameSvg("celticKnotwork", ""), /rotate\(90\)/);
  click(h, "btn-doc-pb-ok");
  await flushAsyncTurns(6);
  assert.equal(payload(h).pageBorder.art, "celticKnotwork");
  assert.equal(payload(h).pageBorder.artSizePt, 16);

  // Page overlay also applies band repeat and keeps discrete icon repeat = space.
  const pageBand = h.document.createElement("div");
  h.host.__CONSORSOFFICE_DOC_PAGE_LOOK__.showOn(
    h.document,
    pageBand,
    payload(h).pageBorder,
    { padTop: 96, padRight: 96, padBottom: 96, padLeft: 96 },
  );
  assert.equal(pageBand.querySelector(".eo-page-border").style.borderImageRepeat, "round");

  const iconBorder = { ...payload(h).pageBorder, art: "mapleMuffins", artSizePt: 20 };
  const pageIcon = h.document.createElement("div");
  h.host.__CONSORSOFFICE_DOC_PAGE_LOOK__.showOn(
    h.document,
    pageIcon,
    iconBorder,
    { padTop: 96, padRight: 96, padBottom: 96, padLeft: 96 },
  );
  assert.equal(pageIcon.querySelector(".eo-page-border").style.borderImageRepeat, "space");
});

test("PD-1131: save-payload-doc-meta accepts all 164 art names and rejects hostile/unknown names", async () => {
  const h = await createRunHarness([p("본문")]);
  const meta = h.host.__CONSORSOFFICE_SAVE_DOC_META__;
  const bs = h.host.__CONSORSOFFICE_BORDER_STYLES__;
  const side = { style: "single", eighths: 4, color: "", space: 12 };
  for (const [id] of bs.PAGE_BORDER_ARTS.slice(1)) {
    const cleaned = meta.readWordMeta(JSON.stringify({ pageBorder: { top: side, art: id, artSizePt: 14 } })).pageBorder;
    assert.equal(cleaned.art, id, `cleaned art ${id}`);
    assert.equal(cleaned.artSizePt, 14, `cleaned artSizePt ${id}`);
  }
  for (const bad of ["", "none", "evilArt", "apples;drop", "<svg>", 123, null]) {
    const cleaned = meta.readWordMeta(JSON.stringify({ pageBorder: { top: side, art: bad, artSizePt: 14 } })).pageBorder;
    assert.equal(cleaned.art, undefined, `rejected bad art ${String(bad)}`);
    assert.equal(cleaned.artSizePt, undefined);
  }
});

test("PD-1131: border dialog and DOC view ribbon preserve Linux-safe widths and <=10px label-above gap", () => {
  const css = fs.readFileSync(new URL("../crates/consorsoffice-app/ui/shell.css", import.meta.url), "utf8");
  const labelW = Number(/#doc-para-border-dialog \.doc-border-controls \.dialog-label \{[^}]*width:\s*(\d+)px/.exec(css)?.[1] || 0);
  const colW = Number(/#doc-para-border-dialog \.doc-border-columns \{[^}]*grid-template-columns:\s*(\d+)px/.exec(css)?.[1] || 0);
  const applyW = Number(/#doc-para-border-dialog \.doc-border-right \.doc-apply-row \{[^}]*width:\s*(\d+)px/.exec(css)?.[1] || 0);
  assert.ok(labelW >= 114, `테두리 장식하기(R): label width must be >= 114px for Linux CJK fonts (got ${labelW})`);
  assert.ok(colW >= 268, `left column must be >= 268px so full-width doc-pg-art combo fits 164 motif labels (got ${colW})`);
  assert.ok(applyW >= 230, `doc-apply-row must be >= 230px so full-width doc-pg-apply-to fits Linux CJK fonts (got ${applyW})`);
  assert.match(css, /#doc-para-border-dialog \.doc-border-controls \.custom-select \{[^}]*width:\s*var\(--control-width-full\)/);
  assert.match(css, /#doc-para-border-dialog \.doc-border-right \.doc-apply-row \.custom-select \{[^}]*width:\s*var\(--control-width-full\)/);
  assert.match(css, /#doc-para-border-dialog \.doc-border-right \.doc-apply-row \{[^}]*gap:\s*var\(--space-3\)/);
  assert.match(css, /\[data-module="DOC"\]\[data-eo-ribbon-tab="view"\] > #eo-ribbon-tab-body:not\(\[hidden\]\)/);
});
