// HWP 검토 ▸ 변경 내용 추적 패리티 행: 편집기 검토 메뉴의 토글·목록·모두 수락·모두 거부가
// 엔진의 `TRACK_INSERT`/`TRACK_DELETE` 필드를 기록·조회·해결한다. 이 시험은 패리티 행이 구현 사실과
// 맞는지, 엔진 세션 op와 편집기 표면이 연결돼 있는지 확인한다.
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

test("한글 검토 ▸ 변경 내용 추적 행은 일부 구현과 남은 범위를 기록한다", () => {
  const row = hwpRow("변경 내용 추적");
  assert.ok(row, "검토 ▸ 변경 내용 추적 row exists");
  assert.equal(row.ours, "변경 내용 추적");
  assert.equal(row.status, "일부");
  for (const token of [
    "PD-1116",
    "apps/hwp-studio/index.html",
    "apps/hwp-studio/src/command/missing-bundle.ts",
    "crates/consorsoffice-app/src/hwp_session.rs",
    "crates/consorsoffice-formats/src/hwp_engine/session.rs",
    "edit:track-changes-toggle",
    "edit:track-accept-all",
  ]) {
    assert.ok(`${row.evidence} ${row.memo}`.includes(token), `row names ${token}`);
  }
  assert.match(row.memo, /TRACK_INSERT/);
  assert.match(row.memo, /TRACK_DELETE/);
  assert.match(row.memo, /resolveTrackChange/);
  assert.match(row.memo, /자동 변환과 원문\/마크업 표시 전환은 넣지 않았다/);
});

test("HWP 편집기 검토 메뉴에는 변경 내용 추적 명령 4종이 있다", () => {
  const html = read("apps/hwp-studio/index.html");
  const start = html.indexOf('<div class="menu-item" data-menu="review">');
  assert.ok(start >= 0, "review menu exists");
  const end = html.indexOf('<div class="menu-item" data-menu="tool">', start);
  assert.ok(end > start, "tool menu follows review menu");
  const review = html.slice(start, end);
  for (const [cmd, label] of [
    ["edit:document-history", "문서 이력 관리"],
    ["edit:compare-documents", "문서 비교"],
    ["edit:track-changes-toggle", "변경 내용 추적"],
    ["edit:track-changes", "변경 내용 추적 목록…"],
    ["edit:track-accept-all", "변경 내용 모두 수락"],
    ["edit:track-reject-all", "변경 내용 모두 거부"],
  ]) {
    assert.ok(review.includes(`data-cmd="${cmd}"`), `review menu has ${cmd}`);
    assert.ok(review.includes(`>${label}<`), `review menu labels ${cmd} as ${label}`);
  }
  const main = read("apps/hwp-studio/src/main.ts");
  for (const name of [
    "trackChangesToggleCommand",
    "trackChangesDialogCommand",
    "trackAcceptAllCommand",
    "trackRejectAllCommand",
  ]) {
    assert.ok(main.includes(name), `main registers ${name}`);
  }
});

test("HWP 세션과 엔진에는 추적 변경 op·API가 있고 DOC DOM 구현은 재사용하지 않는다", () => {
  const sessionRs = read("crates/consorsoffice-app/src/hwp_session.rs");
  const methods = [...sessionRs.matchAll(/^\s*"([A-Za-z0-9_]+)"\s*=>/gm)].map((match) => match[1]);
  assert.ok(methods.includes("createBlank"), "expected engine API surface is present");
  // revision() is a monotonic document mutation counter, not change tracking.
  const tracking = methods.filter((name) => /track|accept|reject/i.test(name)
    || (/revision/i.test(name) && name !== "revision"));
  assert.deepEqual(tracking.sort((a, b) => a.localeCompare(b)), ["insertTrackChange", "listTrackChanges", "resolveTrackChange"]);

  const engine = read("crates/consorsoffice-formats/src/hwp_engine/session.rs");
  for (const method of [
    "list_track_changes_json",
    "insert_track_change",
    "resolve_track_changes",
  ]) {
    assert.ok(engine.includes(`pub fn ${method}`), `engine exposes ${method}`);
  }
  const bundle = read("apps/hwp-studio/src/command/missing-bundle.ts");
  assert.ok(bundle.includes("export class TrackChangesDialog"));
  assert.ok(bundle.includes("insertTrackChangeAsync("));
  assert.ok(bundle.includes("resolveTrackChangeAsync("));
  const docNotes = read("crates/consorsoffice-app/ui/doc-notes.js");
  assert.match(docNotes, /function resolveRevisionsDom\(/);
  for (const rel of ["apps/hwp-studio/src/main.ts", "apps/hwp-studio/src/embed/rpc-router.ts"]) {
    assert.equal(/doc-notes|resolveRevisionsDom|acceptRevision|rejectRevision/.test(read(rel)), false, `${rel} must not reuse the DOC DOM revision implementation`);
  }
});

test("패리티 요약 표가 한글 행과 일치한다", () => {
  assert.deepEqual(checkParitySummary(REPO), []);
});
