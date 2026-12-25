// 모달 전수 매칭 배치 25 (PD-613): HWP 표 만들기·줄/칸 추가하기·줄/칸 지우기 대화상자.
// Override manifest, measured window geometry, reference labels, steppers and 취소→확인 ordering.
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

const DIALOG_OVERRIDES = ["ui/table-create-dialog", "ui/table-row-column-dialog"];

test("PD-613 HWP table dialog overrides are listed and loaded last", () => {
  const manifest = readManifest(REPO);
  assert.deepEqual(checkManifestStructure(REPO, manifest), []);
  assert.deepEqual(checkUpstreamBaseline(REPO, manifest, CONFIG), []);
  for (const id of DIALOG_OVERRIDES) {
    assert.ok(manifest.overrides.some((o) => o.id === id && o.strategy === "fork" && o.reason.length > 0), id);
  }
  assert.match(STYLE, /@import "\.\/eo-overrides\.css";\s*@import "\.\/styles\/modal-dialogs\.css";/);
});

test("PD-613 HWP table dialog overrides match the pinned upstream files", { skip: !hasUpstreamCheckout(REPO, CONFIG) && UPSTREAM_CHECKOUT_SKIP_REASON }, () => {
  const manifest = readManifest(REPO);
  for (const id of DIALOG_OVERRIDES) {
    assert.equal(
      manifest.upstream.counterparts[id],
      normalizedSha256(path.join(REPO, `third_party/rhwp/rhwp-studio/src/${id}.ts`)),
      id,
    );
  }
});

test("표 만들기 follows the 242×178 reference window with column/row boxes, steppers and 취소→확인", () => {
  const src = UI("table-create-dialog.ts");
  assert.match(src, /super\(t\('dialog\.tableCreate\.title\.text'\), 242\)/);
  assert.match(src, /this\.dialog\.classList\.add\('hwp-tc-dialog'\)/);
  assert.match(src, /insertBefore\(cancel, confirm\)/);
  for (const text of ["열 개수(C):", "행 개수(R):", "hwp-tc-col-stepper", "hwp-tc-row-stepper", "hwp-step-up", "hwp-step-down"]) assert.ok(src.includes(text), text);
  assert.match(src, /const MAX_COLS = 255;/);
  assert.match(src, /const MAX_ROWS = 100;/);
  assert.match(src, /this\.applyInlineOnly\(treatChk\);/);
  assert.match(src, /private applyInlineOnly\(treatChk: HTMLInputElement\): void \{\s*if \(!this\.inlineOnly\) return;\s*treatChk\.checked = true;\s*treatChk\.disabled = true;/);
  assert.match(CSS, /\.hwp-tc-dialog \{\s*width: 242px;\s*height: 178px;\s*\}/);
  assert.match(CSS, /\.hwp-tc-label-cols \{\s*top: 28px;\s*\}/);
  assert.match(CSS, /\.hwp-tc-label-rows \{\s*top: 58px;\s*\}/);
  assert.match(CSS, /\.hwp-tc-input \{[^}]*left: 128px;[^}]*width: var\(--control-width-sm\) !important;[^}]*height: 24px !important;/);
  assert.match(CSS, /\.hwp-tc-input \{[^}]*text-align: left;/);
  assert.match(CSS, /\.hwp-tc-col-stepper \{[^}]*left: calc\(128px \+ var\(--control-width-sm\) - var\(--stepper-width\) - var\(--control-border-width\)\);[^}]*top: 24px;/);
  assert.match(CSS, /\.hwp-tc-row-stepper \{[^}]*top: 54px;/);
  assert.match(CSS, /\.hwp-tc-dialog \.dialog-footer,\s*\.hwp-rc-dialog \.dialog-footer,\s*\.hwp-rd-dialog \.dialog-footer \{[^}]*bottom: 16px;[^}]*gap: 14px;[^}]*padding: 0 20px;/);
  assert.match(CSS, /\.hwp-tc-dialog \.dialog-btn,\s*\.hwp-rc-dialog \.dialog-btn,\s*\.hwp-rd-dialog \.dialog-btn \{[^}]*width: 50px;[^}]*height: 24px;/);
});

test("줄/칸 추가하기 follows the 289×399 reference window with four direction tiles, count stepper and 취소→확인", () => {
  const src = UI("table-row-column-dialog.ts");
  assert.match(src, /super\(t\('dialog\.tableRowColumn\.clampInsertCount\.title'\), 289\)/);
  assert.match(src, /this\.dialog\.classList\.add\('hwp-rc-dialog'\)/);
  assert.match(src, /insertBefore\(cancel, confirm\)/);
  for (const text of ["위쪽", "아래쪽", "왼쪽", "오른쪽", "hwp-rc-count", "hwp-stepper hwp-rc-stepper", "hwp-step-up", "hwp-step-down"]) assert.ok(src.includes(text), text);
  assert.match(src, /const MAX_INSERT_COUNT = 63;/);
  assert.match(CSS, /\.hwp-rc-dialog \{\s*width: 289px;\s*height: 399px;\s*\}/);
  assert.match(CSS, /\.hwp-rc-count-label \{[^}]*left: 18px;[^}]*top: 270px;[^}]*width: 50px;/);
  assert.match(CSS, /\.hwp-rc-count-field \{[^}]*left: 74px;[^}]*top: 266px;[^}]*gap: 0;/);
  assert.match(CSS, /\.hwp-rc-count-field \{[^}]*width: var\(--control-width-sm\);[^}]*height: 24px;[^}]*border: var\(--control-border-width\) solid var\(--color-border-input\);/);
  assert.match(CSS, /\.hwp-rc-count \{[^}]*width: 100% !important;[^}]*height: 100% !important;[^}]*text-align: left;/);
  assert.match(CSS, /\.hwp-rc-choice \{\s*width: 52px;\s*height: 52px;\s*\}/);
  assert.match(CSS, /\.hwp-rc-top \{\s*left: 118\.5px;\s*top: 46px;\s*\}/);
  assert.match(CSS, /\.hwp-rc-bottom \{\s*left: 118\.5px;\s*top: 178px;\s*\}/);
  assert.match(CSS, /\.hwp-rc-left \{\s*left: 53px;\s*top: 112px;\s*\}/);
  assert.match(CSS, /\.hwp-rc-right \{\s*left: 185px;\s*top: 112px;\s*\}/);
});

test("줄/칸 지우기 follows the 186×214 reference window with two icon rows and 취소→확인", () => {
  const src = UI("table-row-column-dialog.ts");
  assert.match(src, /super\(t\('dialog\.tableRowColumn\.onConfirm\.title'\), 186\)/);
  assert.match(src, /this\.dialog\.classList\.add\('hwp-rd-dialog'\)/);
  for (const text of ["칸 지우기", "줄 지우기", "hwp-rd-choice", "is-selected"]) assert.ok(src.includes(text), text);
  assert.match(CSS, /\.hwp-rd-dialog \{\s*width: 186px;\s*height: 214px;\s*\}/);
  assert.match(CSS, /\.hwp-rd-choice \{\s*width: 40px;\s*height: 40px;\s*\}/);
  assert.match(CSS, /\.hwp-rd-col \{\s*left: 20px;\s*top: 26px;\s*\}/);
  assert.match(CSS, /\.hwp-rd-row \{\s*left: 20px;\s*top: 74px;\s*\}/);
  assert.match(CSS, /\.hwp-rd-caption-col \{\s*top: 38px;\s*\}/);
  assert.match(CSS, /\.hwp-rd-caption-row \{\s*top: 86px;\s*\}/);
});
