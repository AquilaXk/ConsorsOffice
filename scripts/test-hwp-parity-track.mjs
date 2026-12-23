// HWP 검토 ▸ 변경 내용 추적은 rhwp 엔진에 추적 편집·수락/거부 API가 없어 구현하지 않는다.
// 이 시험은 패리티 행이 그 판정과 근거를 유지하는지, 편집기 검토 메뉴와 WASM 공개 표면에
// 변경 내용 추적 명령이 들어오지 않았는지, 요약 표가 행 수와 어긋나지 않는지 확인한다.
import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { checkParitySummary } from "./parity-summary-rule.mjs";
import { readText } from "./test-support/read-text.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readText(path.join(REPO, rel));

function hwpRow(command) {
  const md = read("docs/parity/hwp.md");
  for (const line of md.split(/\r?\n/)) {
    if (!line.startsWith("| ")) continue;
    const cells = line.slice(2, -2).split("|").map((cell) => cell.trim());
    if (cells.length === 6 && cells[0] === "검토" && cells[1] === command) {
      return { ours: cells[2], status: cells[3], evidence: cells[4], memo: cells[5] };
    }
  }
  return null;
}

test("한글 검토 ▸ 변경 내용 추적 행은 없음과 엔진 API 부재 근거를 유지한다", () => {
  const row = hwpRow("변경 내용 추적");
  assert.ok(row, "검토 ▸ 변경 내용 추적 row exists");
  assert.equal(row.ours, "—");
  assert.equal(row.status, "없음");
  assert.match(row.evidence, /apps\/hwp-studio\/index\.html/);
  assert.match(row.evidence, /vendor\/rhwp-core\/rhwp\.d\.ts/);
  assert.match(row.memo, /HWPTAG_TRACK_CHANGE/);
  assert.match(row.memo, /tracked_viewtext::project/);
  assert.match(row.memo, /DocInfo::track_change_flags/);
  assert.match(row.memo, /수락\/거부 API가 없다/);
  assert.match(row.memo, /ui\/doc-notes\.js/);
});

test("HWP 편집기 검토 메뉴에는 문서 이력·문서 비교만 있고 변경 내용 추적 명령이 없다", () => {
  const html = read("apps/hwp-studio/index.html");
  const start = html.indexOf('<div class="menu-item" data-menu="review">');
  assert.ok(start >= 0, "review menu exists");
  const end = html.indexOf('<div class="menu-item" data-menu="tool">', start);
  assert.ok(end > start, "tool menu follows review menu");
  const review = html.slice(start, end);
  assert.ok(review.includes('data-cmd="edit:document-history"'));
  assert.ok(review.includes('data-cmd="edit:compare-documents"'));
  assert.equal(/track|revision|accept|reject/i.test(review), false, "no change-tracking command in review menu");
});

test("HWP WASM 공개 API에는 추적·수락·거부 메서드가 없고 DOC DOM 구현은 별도 모델이다", () => {
  const dts = read("vendor/rhwp-core/rhwp.d.ts");
  const methods = [...dts.matchAll(/^    ([A-Za-z0-9_]+)\(/gm)].map((match) => match[1]);
  assert.ok(methods.includes("getDocumentInfo"), "expected engine API surface is present");
  // getScreenLayerTreeRevision/getScreenQueryRevision are render-cache identities (rhwp 0.9.3), not change tracking.
  const tracking = methods.filter((name) => /track|accept|reject/i.test(name)
    || (/revision/i.test(name) && !/^getScreen(?:LayerTree|Query)Revision$/.test(name)));
  assert.deepEqual(tracking, []);
  const docNotes = read("crates/consorsoffice-app/ui/doc-notes.js");
  assert.match(docNotes, /function resolveRevisionsDom\(/);
  for (const rel of ["apps/hwp-studio/src/main.ts", "apps/hwp-studio/src/embed/rpc-router.ts"]) {
    assert.equal(/doc-notes|resolveRevisionsDom|acceptRevision|rejectRevision/.test(read(rel)), false, `${rel} must not reuse the DOC DOM revision implementation`);
  }
});

test("패리티 요약 표가 한글 행과 일치한다", () => {
  assert.deepEqual(checkParitySummary(REPO), []);
});
