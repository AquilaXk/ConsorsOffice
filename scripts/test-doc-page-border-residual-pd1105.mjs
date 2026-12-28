// PD-1105: residual bundle for DOC page border — verifies ODT border reference persistence across
// narrow/wide/multi-section layouts, empty-border guard in `draw_page_border`, and accurate PDF
// save-loss wording that omits `페이지 테두리` when the target format keeps page borders.
import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { checkParitySummary } from "./parity-summary-rule.mjs";
import { readText } from "./test-support/read-text.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readText(path.join(REPO, rel));

test("doc_save_loss omits page border from PDF warnings and narrows background-only losses", () => {
  const loss = read("crates/consorsoffice-formats/src/doc_save_loss.rs");
  assert.match(loss, /pub page_border_kept: bool,/);
  assert.match(loss, /pub pdf_background_loss: usize,/);
  assert.match(loss, /if self\.page_border_kept && self\.word_features == self\.pdf_background_loss/);
  assert.match(loss, /저장에서 빠진 페이지 색·그림 \{\}곳/);
  assert.match(loss, /저장에서 빠진 필드·책갈피·구역 나누기·줄 번호·워터마크·페이지 색·표 머리글 행·그림 배치 \{\}곳/);
  assert.match(loss, /let page_border_kept = format == DocumentFormat::Pdf;/);
});

test("draw_page_border guards empty borders before emitting shadow or bevel operators", () => {
  const laid = read("crates/consorsoffice-formats/src/pdf_laid_doc.rs");
  const fnMatch = /fn draw_page_border\([\s\S]*?\n\}/.exec(laid)?.[0] ?? "";
  assert.ok(fnMatch.length > 0, "draw_page_border exists");
  const emptyIdx = fnMatch.indexOf("if border.borders.is_empty()");
  const shadowIdx = fnMatch.indexOf("RichPageBorderEffect::Shadow");
  assert.ok(emptyIdx >= 0 && emptyIdx < shadowIdx, "empty border guard runs before shadow/bevel");
});

test("PD-1105 Rust tests, parity row, and policy decision are wired and consistent", () => {
  const tests = read("crates/consorsoffice-formats/tests/format_doc/doc_page_look_pd446.rs");
  for (const name of [
    "odt_preserves_border_reference_across_margins_and_sections_pd1105",
    "pdf_with_pictures_draws_line_shadow_three_d_and_art_borders_pd1105",
    "pdf_save_loss_warnings_omit_page_border_and_narrow_background_only_pd1105",
  ]) {
    assert.ok(tests.includes(`fn ${name}()`), `missing Rust test ${name}`);
  }
  const parity = read("docs/parity/doc.md");
  const row = parity.split(/\r?\n/).find((line) => line.startsWith("| 디자인 ▸ 페이지 배경 | 페이지 테두리 |"));
  assert.ok(row && row.includes("PD-1105"), "parity row references PD-1105");
  assert.match(read("docs/policy-decisions.md"), /^## PD-1105: /m);
  assert.deepEqual(checkParitySummary(REPO), []);
});
