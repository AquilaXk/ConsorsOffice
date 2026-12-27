// 모달 전수 매칭 배치 22 (PD-609): SLIDE 열 대화상자, HWP 화면 확대/축소·새 번호로 시작 대화상자.
// Override manifest, measured window geometry, reference labels, unit-inside fields with steppers,
// and 취소→확인 footer ordering.
import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { readText } from "./test-support/read-text.mjs";
import {
  UPSTREAM_CHECKOUT_SKIP_REASON,
  checkManifestStructure,
  checkUpstreamBaseline,
  hasUpstreamCheckout,
  normalizedSha256,
  readManifest,
} from "./hwp-studio-overrides.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const UI = (name) => readText(path.join(REPO, "apps/hwp-studio/src/ui", name));
const CSS = readText(path.join(REPO, "apps/hwp-studio/src/styles/modal-dialogs.css"));
const STYLE = readText(path.join(REPO, "apps/hwp-studio/src/style.css"));
const CONFIG = JSON.parse(readText(path.join(REPO, "config/rhwp-upstream.json")));
const SLIDE_HTML = readText(path.join(REPO, "crates/consorsoffice-app/ui/index.html"));
const SLIDE_TOKENS = readText(path.join(REPO, "crates/consorsoffice-app/ui/tokens.css"));
const SLIDE_CSS = readText(path.join(REPO, "crates/consorsoffice-app/ui/shell.css"));
const slideColsMarkup = () => {
  const start = SLIDE_HTML.indexOf('<dialog id="slide-cols-dialog"');
  const end = SLIDE_HTML.indexOf("</dialog>", start);
  assert.ok(start >= 0 && end > start, "slide-cols-dialog markup");
  return SLIDE_HTML.slice(start, end);
};

const DIALOG_OVERRIDES = ["ui/zoom-dialog", "ui/new-number-dialog"];

test("PD-609 HWP dialog overrides are listed and loaded last", () => {
  const manifest = readManifest(REPO);
  assert.deepEqual(checkManifestStructure(REPO, manifest), []);
  assert.deepEqual(checkUpstreamBaseline(REPO, manifest, CONFIG), []);
  for (const id of DIALOG_OVERRIDES) {
    assert.ok(manifest.overrides.some((o) => o.id === id && o.strategy === "fork" && o.reason.length > 0), id);
  }
  assert.match(STYLE, /@import "\.\/eo-overrides\.css";\s*@import "\.\/styles\/modal-dialogs\.css";/);
});

test("PD-609 HWP dialog overrides match the pinned upstream files", { skip: !hasUpstreamCheckout(REPO, CONFIG) && UPSTREAM_CHECKOUT_SKIP_REASON }, () => {
  const manifest = readManifest(REPO);
  for (const id of DIALOG_OVERRIDES) {
    assert.equal(
      manifest.upstream.counterparts[id],
      normalizedSha256(path.join(REPO, `third_party/rhwp/rhwp-studio/src/${id}.ts`)),
      id,
    );
  }
});

test("화면 확대/축소 follows the 230×152 reference window with percent inside the box and 취소→확인", () => {
  const src = UI("zoom-dialog.ts");
  assert.match(src, /super\(t\('dialog\.zoom\.title'\), 230\)/);
  assert.match(src, /this\.dialog\.classList\.add\('hwp-zoom-dialog'\)/);
  assert.match(src, /insertBefore\(cancel, confirm\)/);
  for (const text of ["배율(S):", "%", "hwp-zoom-stepper", "hwp-step-up", "hwp-step-down"]) assert.ok(src.includes(text), text);
  assert.match(src, /const MIN_PERCENT = 10;/);
  assert.match(src, /const MAX_PERCENT = 400;/);
  assert.match(CSS, /\.hwp-zoom-dialog \{\s*width: 230px;\s*height: 152px;\s*\}/);
  assert.match(CSS, /\.hwp-zoom-label \{[^}]*left: 18px;[^}]*top: 28px;/);
  assert.match(CSS, /\.hwp-zoom-field \{[^}]*left: 93px;[^}]*top: 24px;[^}]*gap: 0;/);
  assert.match(CSS, /\.hwp-zoom-field \{[^}]*width: var\(--control-width-sm\);[^}]*height: 24px;/);
  assert.match(CSS, /\.hwp-zoom-unit \{[^}]*position: static;/);
  assert.match(CSS, /\.hwp-zoom-dialog \.dialog-footer,\s*\.hwp-new-number-dialog \.dialog-footer \{[^}]*bottom: 16px;[^}]*gap: 14px;[^}]*padding: 0 20px;/);
  assert.match(CSS, /\.hwp-zoom-dialog \.dialog-btn,\s*\.hwp-new-number-dialog \.dialog-btn \{[^}]*width: 50px;[^}]*height: 24px;/);
});

test("새 번호로 시작 follows the 230×202 reference window with 번호 종류, 시작 번호 box and stepper", () => {
  const src = UI("new-number-dialog.ts");
  assert.match(src, /super\(t\('dialog\.newNumber\.title'\), 230\)/);
  assert.match(src, /this\.dialog\.classList\.add\('hwp-new-number-dialog'\)/);
  assert.match(src, /insertBefore\(cancel, confirm\)/);
  for (const text of ["번호 종류", "쪽 번호", "시작 번호:", "hwp-nn-stepper", "hwp-step-up", "hwp-step-down"]) assert.ok(src.includes(text), text);
  assert.match(CSS, /\.hwp-new-number-dialog \{\s*width: 230px;\s*height: 202px;\s*\}/);
  assert.match(CSS, /\.hwp-nn-heading \{[^}]*left: 18px;[^}]*top: 26px;/);
  assert.match(CSS, /\.hwp-nn-rule \{[^}]*left: 79px;[^}]*top: 33px;[^}]*width: 131px;/);
  assert.match(CSS, /\.hwp-nn-kind \{[^}]*left: 36px;[^}]*top: 54px;/);
  assert.match(CSS, /\.hwp-nn-label \{[^}]*left: 28px;[^}]*top: 82px;/);
  assert.match(CSS, /\.hwp-nn-field \{[^}]*left: 91px;[^}]*top: 78px;[^}]*gap: 0;/);
  assert.match(CSS, /\.hwp-nn-field \{[^}]*width: var\(--control-width-sm\);[^}]*height: 24px;/);
  assert.match(CSS, /\.hwp-nn-field input\.dialog-input \{[^}]*width: 100% !important;[^}]*height: 100% !important;/);
});

test("열 dialog puts cm beside the value inside the box and the chevrons inside its right end, and orders 취소→확인", () => {
  const markup = slideColsMarkup();
  assert.match(markup, /숫자\(<span class="dialog-key">N<\/span>\):/);
  assert.match(markup, /간격\(<span class="dialog-key">S<\/span>\):/);
  assert.match(markup, /id="slide-cols-spacing"[^>]*\/>\s*<span class="dialog-unit">cm<\/span>/);
  assert.doesNotMatch(markup, /data-unit-inside/);
  const cancelAt = markup.indexOf("data-dialog-close>취소</button>");
  const okAt = markup.indexOf('id="btn-slide-cols-ok"');
  assert.ok(cancelAt >= 0 && okAt > cancelAt, "cancel before confirm");
  assert.match(SLIDE_TOKENS, /--modal-cols-dialog-width: 236px;/);
  assert.match(SLIDE_TOKENS, /--modal-cols-dialog-height: 150px;/);
  assert.match(SLIDE_TOKENS, /--modal-cols-spacing-width: 96px;/);
  assert.match(SLIDE_CSS, /\.eo-stepper\.eo-stepper \{[^}]*grid-template-columns: auto auto minmax\(0, 1fr\) var\(--stepper-width\);/);
  assert.match(SLIDE_CSS, /\.eo-stepper > \.eo-stepper-buttons \{ grid-area: 1 \/ 4; \}/);
  assert.match(SLIDE_CSS, /\.eo-stepper > \.dialog-unit \{[^}]*grid-area: 1 \/ 2;/);
  assert.match(SLIDE_CSS, /#slide-cols-dialog \.eo-stepper:has\(> \.dialog-unit:not\(\[hidden\]\)\) \{ width: var\(--control-width-sm\); \}/);
  assert.match(SLIDE_CSS, /#slide-cols-dialog \.dialog-footer \{[^}]*justify-content: flex-end;[^}]*gap: var\(--space-4\);/);
});

test("the unit sits beside the value inside the one field box and the chevrons sit inside its right end", () => {
  const zoom = UI("zoom-dialog.ts");
  assert.match(zoom, /box\.append\(this\.percentInput, el\('span', 'hwp-zoom-unit', '%'\)\);/);
  assert.match(zoom, /field\.appendChild\(box\);/);
  assert.match(zoom, /field\.appendChild\(stepper\);/);
  assert.match(CSS, /\.hwp-zoom-field \{[^}]*display: grid;[^}]*grid-template-columns: minmax\(0, 1fr\) var\(--stepper-width\);[^}]*width: var\(--control-width-sm\);/);
  assert.match(CSS, /\.hwp-zoom-field\s*\{[^}]*border: var\(--control-border-width\) solid var\(--color-border-input\)/);
  assert.match(CSS, /\.hwp-zoom-unit \{[^}]*position: static;[^}]*pointer-events: none;/);
  assert.match(CSS, /\.hwp-zoom-box input\.dialog-input \{[^}]*border: 0 !important;[^}]*text-align: left;/);
  assert.match(CSS, /\.hwp-zoom-box input\.dialog-input \{[^}]*field-sizing: content;/);
  assert.match(CSS, /\.hwp-zoom-field \.hwp-stepper \{[^}]*grid-area: 1 \/ 2;/);
  const markup = slideColsMarkup();
  assert.match(markup, /id="slide-cols-spacing"[^>]*\/>\s*<span class="dialog-unit">cm<\/span>/);
  assert.doesNotMatch(markup, /data-unit-inside/);
});
