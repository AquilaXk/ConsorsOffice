// PD-620: the engine's document PDF draws a page border on text and picture pages alike. The picture path used to
// carry no page look and to report the border as a save loss; the loss stays only for the page color/picture that
// those pages still leave out.
import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { checkParitySummary } from "./parity-summary-rule.mjs";
import { readText } from "./test-support/read-text.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readText(path.join(REPO, rel));

test("the engine PDF serializes the document page border onto text and picture pages", () => {
  const plain = read("crates/consorsoffice-formats/src/rich_plain_pdf.rs");
  assert.match(plain, /fn document_page_border\(doc: &RichDocument\) -> Option<String>/);
  assert.equal(
    (plain.match(/serialize_entries_with_page_border\(/g) ?? []).length,
    3,
    "picture, highlight and plain fallback entries all pass the border"
  );
  assert.match(plain, /page_border_stream\(\s*border,\s*\(w, h\),/);

  const writer = read("crates/consorsoffice-formats/src/pdf_writer.rs");
  assert.match(writer, /pub\(crate\) fn serialize_entries_with_page_border\(/);
  assert.match(writer, /Some\(border\) if !border\.is_empty\(\) => format!\("\{border\}\\n\{content\}"\)/);
  assert.match(writer, /Some\(border\) if !border\.is_empty\(\) => format!\("\{content\}\\n\{border\}"\)/);

  const laid = read("crates/consorsoffice-formats/src/pdf_laid_doc.rs");
  assert.match(laid, /pub\(crate\) fn page_border_stream\(/);
  assert.match(laid, /draw_page_border\(canvas, border, \(w, h\), body\)/);
  assert.match(laid, /draw_page_border\(&mut canvas, border, \(w, h\), body\)/);
});

test("a picture PDF no longer counts the page border as a save loss", () => {
  const loss = read("crates/consorsoffice-formats/src/doc_save_loss.rs");
  const start = loss.indexOf("DocumentFormat::Pdf => {");
  assert.ok(start >= 0, "the PDF page look arm exists");
  const end = loss.indexOf("_ => {", start);
  const pdfArm = loss.slice(start, end);
  assert.ok(pdfArm.includes("has_pictures(doc)"), "picture pages keep the page color/picture loss");
  assert.ok(pdfArm.includes("page_color.is_some()"));
  assert.ok(pdfArm.includes("page_image.is_some()"));
  assert.equal(pdfArm.includes("page_border"), false, "the border is never counted lost for PDF");
  assert.ok(loss.slice(end).includes("page_border.is_some()"), "formats without page looks still count it");
});

test("the page border row records PD-620 and the parity summary still matches the tables", () => {
  const doc = read("docs/parity/doc.md");
  const row = doc.split(/\r?\n/).find((line) => line.startsWith("| 디자인 ▸ 페이지 배경 | 페이지 테두리 |"));
  assert.ok(row, "the page border parity row exists");
  assert.ok(row.includes("PD-620"));
  assert.match(row, /엔진 PDF는 그림 유무와 무관하게 페이지 테두리를 그린다/);
  assert.match(read("docs/policy-decisions.md"), /^## PD-620: /m);
  assert.deepEqual(checkParitySummary(REPO), []);
});
