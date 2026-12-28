// HWP 입력 ▸ 상호 참조 패리티 행: 편집기 입력 메뉴의 `insert:cross-reference`가 참조 종류와 대상 이름·표시
// 문구를 받아 `%xrf`(`CROSS_REF`) 필드를 넣는다. 세션 `insertCrossReference` op와 엔진 `insert_cross_reference`가
// 그 경로를 받는다. 이 시험은 패리티 행이 구현 사실과 맞는지 확인한다.
import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { readText } from "./test-support/read-text.mjs";
import { checkParitySummary } from "./parity-summary-rule.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readText(path.join(REPO, rel));

test("hwp_session exposes cross-reference insertion next to the existing field APIs", () => {
  const sessionRs = read("crates/consorsoffice-app/src/hwp_session.rs");
  const methods = [...new Set([...sessionRs.matchAll(/^\s*"([A-Za-z0-9_]+)"\s*=>/gm)].map((match) => match[1]))];
  for (const name of ["readDocumentOutline", "fieldList", "insertDateField", "insertFileNameField", "insertCrossReference"]) {
    assert.ok(methods.includes(name), `${name} is part of the public API`);
  }
  assert.deepEqual(
    methods.filter((name) => /^insert.*Field/.test(name)).sort((a, b) => a.localeCompare(b)),
    ["insertDateField", "insertDateFieldInCell", "insertFileNameField", "insertFileNameFieldInCell"],
  );
  assert.deepEqual(methods.filter((name) => /cross/i.test(name)), ["insertCrossReference"]);
  const engine = read("crates/consorsoffice-formats/src/hwp_engine/session.rs");
  assert.match(engine, /pub fn insert_cross_reference\(/);
  assert.match(engine, /CROSS_REF/);
});

test("the HWP editor input menu has the cross-reference item and registers the command", () => {
  const html = read("apps/hwp-studio/index.html");
  const start = html.indexOf('data-menu="insert"');
  const end = html.indexOf('data-menu="format"');
  assert.ok(start >= 0 && end > start, "the 입력 menu block exists");
  const inputMenu = html.slice(start, end);
  assert.ok(inputMenu.includes('data-cmd="insert:cross-reference"'));
  assert.match(inputMenu, /<span class="md-label">상호 참조…<\/span>/);
  assert.equal(inputMenu.includes('data-cmd="insert:bookmark"'), true, "the bookmark item is present as a target source");

  const bundle = read("apps/hwp-studio/src/command/missing-bundle.ts");
  for (const token of [
    "export class CrossReferenceDialog",
    "export const CROSS_REF_KINDS",
    "export const crossReferenceCommand",
    "insertCrossReferenceAsync(",
    "['bookmark', '책갈피']",
    "['outline', '개요 번호']",
    "['page', '쪽 번호']",
  ]) {
    assert.ok(bundle.includes(token), `missing-bundle has ${token}`);
  }
  const main = read("apps/hwp-studio/src/main.ts");
  assert.ok(main.includes("crossReferenceCommand"));
  const bridge = read("apps/hwp-studio/src/core/wasm-bridge.ts");
  assert.ok(bridge.includes("insertCrossReferenceAsync"));
});

test("the parity row records 상호 참조 as 일부 with source evidence and the summary remains consistent", () => {
  const markdown = read("docs/parity/hwp.md");
  const line = markdown.split(/\r?\n/).find((entry) => entry.startsWith("| 입력 | 상호 참조 |"));
  assert.ok(line, "the 입력 ▸ 상호 참조 row exists");
  const cells = line.slice(1, -1).split("|").map((cell) => cell.trim());
  assert.equal(cells.length, 6);
  assert.deepEqual(cells.slice(0, 4), ["입력", "상호 참조", "상호 참조", "일부"]);
  for (const token of [
    "PD-1116",
    "insert:cross-reference",
    "CrossReferenceDialog",
    "insertCrossReference",
    "CROSS_REF",
    "%xrf",
    "crates/consorsoffice-app/src/hwp_session.rs",
    "crates/consorsoffice-formats/src/hwp_engine/session.rs",
    "apps/hwp-studio/src/command/missing-bundle.ts",
  ]) {
    assert.ok(cells.join(" | ").includes(token), `row names ${token}`);
  }
  assert.deepEqual(checkParitySummary(REPO), []);
});
