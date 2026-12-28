// ODT page border reference (PD-668): ODF has no property telling whether a page border is measured
// from the page edge or from the text. The ODT writer records the reference in the foreign attribute
// `eo:page-border-from` on the page layout properties, the reader prefers it and falls back to the
// PD-446 geometry rule when it is absent or unknown, and the border position stays unchanged.
import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { checkParitySummary } from "./parity-summary-rule.mjs";
import { readText } from "./test-support/read-text.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readText(path.join(REPO, rel));

test("the ODT writer declares the extension namespace and records the page border reference", () => {
  const pageFrame = read("crates/consorsoffice-formats/src/rich_page_frame.rs");
  assert.ok(pageFrame.includes('xmlns:eo=\\"urn:consorsoffice:odf-extension:1\\"'), "styles.xml declares the eo namespace");

  const look = read("crates/consorsoffice-formats/src/rich_page_look.rs");
  assert.match(look, /pub\(crate\) const ODT_PAGE_BORDER_FROM_ATTR: &str = "eo:page-border-from";/);
  assert.match(look, /enum OdtPageBorderFrom \{\n    Page,\n    Text,\n\}/);
  assert.match(look, /"page" => Some\(Self::Page\)/);
  assert.match(look, /"text" => Some\(Self::Text\)/);
  assert.match(look, /Self::Page => "page"/);
  assert.match(look, /Self::Text => "text"/);

  const writer = /pub\(crate\) fn odt_page_look\([\s\S]*?\n\}/.exec(look)?.[0] ?? "";
  assert.ok(writer.includes("let Some(border) = border.filter(|b| !b.borders.is_empty()) else {"));
  assert.ok(writer.includes('" {ODT_PAGE_BORDER_FROM_ATTR}=\\"{}\\"",'), "the writer emits the foreign attribute");
  assert.ok(writer.includes("reference.as_str()"));
  assert.ok(writer.indexOf("border.filter") < writer.indexOf("ODT_PAGE_BORDER_FROM_ATTR"), "no attribute without a border");
  assert.ok(writer.includes("if border.from_text {\n        OdtPageBorderFrom::Text\n    } else {\n        OdtPageBorderFrom::Page\n    }"));
  assert.ok(writer.includes("let thick = line_twips(line, art_size_pt);"), "line/art thickness is shared");
  assert.ok(writer.includes("(whole.saturating_sub(space + thick), space)"), "text reference geometry is unchanged");
  assert.ok(writer.includes("(space, whole.saturating_sub(space + thick))"), "page-edge reference geometry is unchanged");
});

test("the ODT reader prefers the recorded reference and keeps the geometry fallback", () => {
  const frame = read("crates/consorsoffice-formats/src/doc_engine/odt/read_frame.rs");
  assert.match(frame, /use crate::rich_page_look::\{[\s\S]*?OdtPageBorderFrom,[\s\S]*?ODT_PAGE_BORDER_FROM_ATTR,[\s\S]*?\};/);
  assert.match(frame, /border_from: Option<OdtPageBorderFrom>,/);
  assert.match(frame, /layout\.border_from = attr\(&attrs, ODT_PAGE_BORDER_FROM_ATTR\)\s*\.and_then\(\|raw\| OdtPageBorderFrom::parse\(&raw\)\);/);
  const look = read("crates/consorsoffice-formats/src/rich_page_look.rs");
  assert.match(look, /pub\(crate\) fn odt_read_page_look\([\s\S]*?extras: OdtPageBorderExtras/);
  assert.match(frame, /odt_read_page_look\(\s*layout\.border_sides,\s*layout\.shadow,\s*OdtPageBorderExtras \{/);

  const readerFn = /pub\(crate\) fn odt_read_page_look\([\s\S]*?\n\}/.exec(look)?.[0] ?? "";
  assert.ok(readerFn.includes("Some(OdtPageBorderFrom::Page) => true,"), "the page reference wins");
  assert.ok(readerFn.includes("Some(OdtPageBorderFrom::Text) => false,"), "the text reference wins");
  assert.ok(readerFn.indexOf("Some(OdtPageBorderFrom::Page)") < readerFn.indexOf("all(|s| s.padding > widest"));
  assert.match(readerFn, /None => sides\s*\.iter\(\)\s*\.filter\(\|s\| s\.line\.is_some\(\)\)\s*\.all\(\|s\| s\.padding > widest && s\.margin\.is_some_and\(\|m\| m <= widest\)\)/);
  assert.match(readerFn, /m\.saturating_add\(thick\)\.saturating_add\(side\.padding\)/);
  assert.match(readerFn, /\.max\(0\) \/ 20\)\.min\(i32::from\(MAX_BORDER_SPACE_PT\)\) as u8/);

  const tests = read("crates/consorsoffice-formats/tests/format_doc/doc_page_look_pd446.rs");
  for (const name of [
    "odt_records_the_page_edge_reference_when_the_margin_is_narrow",
    "odt_records_the_text_reference_and_both_references_round_trip",
    "an_odt_without_the_reference_attribute_keeps_the_geometry_rule",
  ]) {
    assert.ok(tests.includes(`fn ${name}()`), `${name} covers the round trip`);
  }
  assert.ok(tests.includes('eo:page-border-from=\\"page\\"'), "the Rust test checks the written attribute");
});

test("the parity row and policy decision record PD-668 while the summary stays consistent", () => {
  const markdown = read("docs/parity/doc.md");
  const line = markdown
    .split(/\r?\n/)
    .find((entry) => entry.startsWith("| 디자인 ▸ 페이지 배경 | 페이지 테두리 |"));
  assert.ok(line, "the 페이지 테두리 row exists");
  const cells = line.slice(1, -1).split("|").map((cell) => cell.trim());
  assert.equal(cells.length, 6);
  assert.deepEqual(cells.slice(0, 4), ["디자인 ▸ 페이지 배경", "페이지 테두리", "페이지 테두리…", "일부"]);
  assert.ok(cells[4].includes("PD-668"), "the row names PD-668");
  assert.ok(cells[5].includes("eo:page-border-from"), "the row names the ODT reference attribute");
  assert.ok(cells[5].includes("PD-1101"), "the row records PD-1101 completion of art, surround, and ODT 3D");

  const policy = read("docs/policy-decisions.md");
  const at = policy.indexOf("## PD-668:");
  assert.ok(at >= 0, "PD-668 is recorded");
  const entry = policy.slice(at);
  for (const token of [
    "eo:page-border-from",
    "urn:consorsoffice:odf-extension:1",
    "rich_page_look.rs",
    "rich_page_frame.rs",
    "rich_read_odt/frame.rs",
    "doc_page_look_pd446.rs",
    "PD-446",
    "테두리가 없으면 속성을 쓰지 않는다",
    "기하 규칙",
  ]) {
    assert.ok(entry.includes(token), `PD-668 names ${token}`);
  }
  const evidence = read("docs/office-parity.md");
  assert.ok(evidence.includes("PD-668(문서):"), "the parity summary ledger notes PD-668");
  assert.deepEqual(checkParitySummary(REPO), []);
});
