// HWP 문서 정보 전 5탭 박스 너비 토큰 규격화 및 --control-width-xl (248px) 계약·가드 시험 (PD-1127, extends PD-779/PD-1093/PD-994).
import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { readText } from "./test-support/read-text.mjs";
import { boxInsetViolations, boxWidthViolations, labelGapViolations } from "./design-guard.mjs";
import { designDocViolations, readTokenMap, tokenPx } from "./design-tokens.mjs";
import { analyzeBoxWidths, measuredWidthClass, summarizeBoxWidths } from "./webkit-dom/box-width.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const TOKENS = readText(path.join(REPO, "crates/consorsoffice-app/ui/tokens.css"));
const HWP_CSS = readText(path.join(REPO, "apps/hwp-studio/src/eo-overrides.css"));
const DOC_INFO_TS = readText(path.join(REPO, "apps/hwp-studio/src/command/document-info.ts"));
const DESIGN_SYSTEM = readText(path.join(REPO, "docs/design-system.md"));
const POLICY = readText(path.join(REPO, "docs/policy-decisions.md"));
const WEIGHTS = JSON.parse(readText(path.join(REPO, "scripts/node-test-weights.json")));

test("PD-1127 defines --control-width-xl (248px) once in tokens.css and mirrors it in HWP eo-overrides.css", () => {
  const tokens = readTokenMap(TOKENS);
  assert.equal(tokenPx(tokens, "--control-width-sm"), 88);
  assert.equal(tokenPx(tokens, "--control-width-md"), 136);
  assert.equal(tokenPx(tokens, "--control-width-lg"), 200);
  assert.equal(tokenPx(tokens, "--control-width-xl"), 248);
  assert.equal(tokens.get("--control-width-full"), "100%");
  assert.match(HWP_CSS, /--control-width-xl:\s*248px;/);
  assert.deepEqual(boxWidthViolations(TOKENS, "tokens.css", TOKENS), []);
  assert.deepEqual(boxWidthViolations(HWP_CSS, "eo-overrides.css", TOKENS), []);
  assert.deepEqual(boxInsetViolations(HWP_CSS, "eo-overrides.css", TOKENS, { requireRules: false }), []);
  assert.deepEqual(labelGapViolations(HWP_CSS, TOKENS), []);
  assert.match(DESIGN_SYSTEM, /\| `--control-width-xl` \| 248px \|/);
  assert.deepEqual(designDocViolations(DESIGN_SYSTEM, TOKENS), []);

  // Negative checks: wrong or duplicate --control-width-xl is rejected by static guard.
  const wrongXl = TOKENS.replace("--control-width-xl: 248px;", "--control-width-xl: 260px;");
  assert.ok(boxWidthViolations(wrongXl, "tokens.css", wrongXl).some((v) => v.property === "--control-width-xl"));
  const dupXl = TOKENS.replace("--control-width-xl: 248px;", "--control-width-xl: 248px;\n  --control-width-xl: 248px;");
  assert.ok(boxWidthViolations(dupXl, "tokens.css", dupXl).some((v) => v.property === "--control-width-xl"));
  const literalDocInfo = ".doc-info-input.dialog-input { width: 282px; }";
  assert.ok(boxWidthViolations(literalDocInfo, "negative.css", TOKENS).some((v) => v.property === "width"));
});

test("PD-1127 assigns content-type width tokens and shared --dialog-label-column across all HWP 문서 정보 form tabs", () => {
  // All 5 width tokens wired in eo-overrides.css for .doc-info-input.
  for (const token of ["sm", "md", "lg", "xl", "full"]) {
    assert.match(
      HWP_CSS,
      new RegExp(`\\.doc-info-input\\[data-width-token="${token}"\\]\\s*\\{\\s*width:\\s*var\\(--control-width-${token}\\);\\s*\\}`),
      `eo-overrides.css binds data-width-token="${token}" to --control-width-${token}`,
    );
  }
  // Shared label column (--dialog-label-column) used across general, summary, and statistics tabs (no literal 84/88/108px).
  assert.match(HWP_CSS, /\.doc-info-section \.dialog-row \{[^}]*grid-template-columns: var\(--dialog-label-column\) minmax\(0, 1fr\);/);
  assert.match(HWP_CSS, /\.doc-info-general-head \{[^}]*grid-template-columns: var\(--dialog-label-column\) minmax\(0, 1fr\);/);
  assert.match(HWP_CSS, /\.doc-info-section\.doc-info-general-group \.dialog-row \{[^}]*grid-template-columns: var\(--dialog-label-column\) minmax\(0, 1fr\);/);
  assert.match(HWP_CSS, /\.doc-info-stats-dates \.dialog-row \{[^}]*grid-template-columns: var\(--dialog-label-column\) minmax\(0, 1fr\);/);
  assert.match(HWP_CSS, /\.doc-info-field-with-btn \{[^}]*grid-template-columns: var\(--control-width-xl\) minmax\(0, 1fr\);/);

  // document-info.ts declares explicit width tokens for every tab's inputs/textareas/combo.
  assert.match(DOC_INFO_TS, /const GENERAL_ROW_WIDTH_TOKENS[\s\S]*?'md',[\s\S]*?'full',[\s\S]*?'lg',[\s\S]*?'sm',[\s\S]*?'sm',[\s\S]*?'xl',[\s\S]*?'xl',[\s\S]*?'xl',/);
  assert.match(DOC_INFO_TS, /appendTextRow\(meta, 'title', '제목', this\.summary\.title, 'full'\)/);
  assert.match(DOC_INFO_TS, /appendTextRow\(meta, 'subject', '주제', this\.summary\.subject, 'full'\)/);
  assert.match(DOC_INFO_TS, /appendTextRow\(meta, 'author', '지은이', this\.summary\.author, 'xl',/);
  assert.match(DOC_INFO_TS, /appendTextRow\(meta, 'date', '날짜', this\.summary\.date, 'xl',/);
  assert.match(DOC_INFO_TS, /nameInput\.dataset\.widthToken = 'full'/);
  assert.match(DOC_INFO_TS, /textarea\.dataset\.widthToken = 'full'/);
  assert.match(DOC_INFO_TS, /\['doc-info-stat-created', '내용 작성 날짜',[^,]+, 'xl'\]/);
  assert.match(DOC_INFO_TS, /\['doc-info-stat-modified', '마지막 저장한 날짜',[^,]+, 'xl'\]/);
  assert.match(DOC_INFO_TS, /\['doc-info-stat-savedby', '마지막 저장한 사람',[^,]+, 'lg'\]/);
  assert.match(DOC_INFO_TS, /langSelect\.dataset\.widthToken = 'md'/);
});

const fieldBox = (id, width, expectedToken, overrides = {}) => ({
  name: `input#${id}.dialog-input`,
  kind: "input",
  classes: ["dialog-input", "doc-info-input"],
  expectedToken,
  box: { left: 146, right: 146 + width, top: 60, bottom: 84, width, height: 24 },
  fillGap: expectedToken === "full" ? 0 : 341 - width,
  leftInset: 0,
  trailing: false,
  inGrid: false,
  iconOnly: false,
  leadingIcon: null,
  colorChip: false,
  label: { name: "label.dialog-label", text: "항목", relation: "beside", gap: 8, left: 60, right: 138 },
  ...overrides,
});

test("PD-1127 runtime analyzer verifies xl token and strictly rejects off-token or over-stretched fields", () => {
  const tokens = { sm: 88, md: 136, lg: 200, xl: 248, full: "100%" };
  const generalItems = [
    fieldBox("doc-info-gen-0", 136, "md", { box: { left: 146, right: 282, top: 60, bottom: 84, width: 136, height: 24 } }),
    fieldBox("doc-info-gen-1", 341, "full", { box: { left: 146, right: 487, top: 90, bottom: 114, width: 341, height: 24 } }),
    fieldBox("doc-info-gen-2", 200, "lg", { box: { left: 146, right: 346, top: 120, bottom: 144, width: 200, height: 24 } }),
    fieldBox("doc-info-gen-3", 88, "sm", { box: { left: 146, right: 234, top: 160, bottom: 184, width: 88, height: 24 } }),
    fieldBox("doc-info-gen-4", 88, "sm", { box: { left: 146, right: 234, top: 190, bottom: 214, width: 88, height: 24 } }),
    fieldBox("doc-info-gen-5", 248, "xl", { box: { left: 146, right: 394, top: 230, bottom: 254, width: 248, height: 24 } }),
    fieldBox("doc-info-gen-6", 248, "xl", { box: { left: 146, right: 394, top: 260, bottom: 284, width: 248, height: 24 } }),
    fieldBox("doc-info-gen-7", 248, "xl", { box: { left: 146, right: 394, top: 290, bottom: 314, width: 248, height: 24 } }),
  ];
  assert.deepEqual(analyzeBoxWidths("doc-info:general", generalItems, tokens), []);
  assert.equal(measuredWidthClass(generalItems[5], tokens), "xl");

  const summary = summarizeBoxWidths([{ theme: "light", module: "HWP", screen: "docinfo", scope: "general", items: generalItems, violations: [] }], tokens);
  assert.deepEqual(summary.byClass, { sm: 2, md: 1, lg: 1, xl: 3, full: 1, other: 0 });
  assert.equal(summary.maxStartSpread, 0);
  assert.equal(summary.maxEndSpread, 0);
  assert.equal(summary.maxLabelSpread, 0);

  // Over-stretched version field (378px full instead of sm 88px) is rejected with token-mismatch.
  const stretchedVersion = fieldBox("doc-info-gen-3", 378, "sm", { fillGap: 0 });
  assert.ok(analyzeBoxWidths("doc-info:general", [stretchedVersion], tokens).some((v) => v.rule === "token-mismatch"));

  // Legacy non-token 282px author/date field beside button is rejected with token-mismatch.
  const legacy282 = fieldBox("doc-info-date", 282, "xl", { fillGap: 0, trailing: true });
  assert.ok(analyzeBoxWidths("doc-info:summary", [legacy282], tokens).some((v) => v.rule === "token-mismatch"));

  // Non-token width (310px) without expectedToken is rejected with rule "token".
  const offToken = fieldBox("doc-info-unknown", 310, null, { fillGap: 31 });
  assert.ok(analyzeBoxWidths("doc-info:general", [offToken], tokens).some((v) => v.rule === "token"));
});

test("PD-1127 wires all WebKit audits, policy decisions, PD-779 and weights", () => {
  for (const rel of [
    "scripts/webkit-dom/dialog-layout.mjs",
    "scripts/webkit-dom/control-gallery.mjs",
    "scripts/webkit-dom/audit-truncation.mjs",
    "scripts/webkit-dom/audit-box-width.mjs",
    "scripts/webkit-dom/hwp-menu.mjs",
  ]) {
    assert.match(readText(path.join(REPO, rel)), /--control-width-xl/, `${rel} wires --control-width-xl`);
  }
  assert.match(readText(path.join(REPO, "scripts/webkit-dom/audit-truncation.mjs")), /cmdId === "file:document-info"/);
  assert.match(readText(path.join(REPO, "scripts/webkit-dom/hwp-menu.mjs")), /docInfoTabs\s*=/);
  assert.match(POLICY, /^## PD-1127: /m);
  assert.match(POLICY, /- \*\*Decision \(`PD-1127`\)\*\*/);
  assert.match(POLICY, /scripts\/test-hwp-docinfo-box-width-pd1127\.mjs/);
  const section779 = POLICY.slice(POLICY.indexOf("## PD-779:"), POLICY.indexOf("## PD-780:"));
  assert.match(section779, /PD-1127/);
  assert.match(section779, /--control-width-xl:\s*248px/);
  assert.ok(Number.isFinite(WEIGHTS["test-hwp-docinfo-box-width-pd1127.mjs"]) && WEIGHTS["test-hwp-docinfo-box-width-pd1127.mjs"] >= 1);
});
