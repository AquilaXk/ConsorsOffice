// HWP PD-459 wording follow-up (PD-641): the official help pages have no evidence for three
// items — what 파일 이름 넣기 shows in an unsaved document, a `$P` command for 경로 포함, and the
// 기타 문자 shape names of 글자 겹치기 (04 insert/date/date(filename).htm, overtype.htm). Current
// behavior stays and these source, model and parity-row contracts pin it without inventing names.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { stripTypeScriptTypes } from "node:module";
import { checkParitySummary } from "./parity-summary-rule.mjs";
import { readText } from "./test-support/read-text.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const COMMAND = "apps/hwp-studio/src/command";
const read = (rel) => readText(path.join(REPO, rel));

async function loadTs(rel) {
  const file = path.join(REPO, rel);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "eo-pd641-"));
  const out = path.join(dir, path.basename(rel).replace(/\.ts$/, ".mjs"));
  const resolved = readText(file).replace(/from\s+['"](\.\.?\/[^'"]+\.ts)['"]/g, (_, spec) => `from ${JSON.stringify(pathToFileURL(path.resolve(path.dirname(file), spec)).href)}`);
  fs.writeFileSync(out, stripTypeScriptTypes(resolved));
  return import(pathToFileURL(out).href);
}

function sourceFiles(dir) {
  return fs.readdirSync(path.join(REPO, dir), { withFileTypes: true }).flatMap((entry) => {
    const rel = `${dir}/${entry.name}`;
    return entry.isDirectory() ? sourceFiles(rel) : [rel];
  });
}

test("파일 이름 넣기 shows the window's file name in an unsaved document and never guesses a $P path command", async () => {
  const fileName = read(`${COMMAND}/file-name.ts`);
  assert.match(fileName, /const name = services\.wasm\.fileName;/);
  assert.match(fileName, /if \(name === '' \|\| \[\.\.\.name\]\.length > FILE_NAME_TEXT_MAX_CHARS \|\| \/\\p\{Cc\}\/u\.test\(name\)\)/);
  assert.match(fileName, /\['name', '파일 이름만'\], \['path', '경로 포함'\]/);
  assert.match(fileName, /radio\.checked = value === 'name';/);
  assert.match(fileName, /if \(value === 'path'\) \{\n\s*this\.path = radio;\n\s*radio\.disabled = !this\.pathUsable\(\);/);
  assert.match(fileName, /이 창은 파일이 있는 폴더를 알지 못해 파일 이름만 넣을 수 있습니다\./);
  assert.match(fileName, /The help page does not say\s*\/\/\s*what a document that was never saved shows;/);

  const dateTime = read(`${COMMAND}/date-time-model.ts`);
  assert.match(dateTime, /export const FILE_NAME_COMMAND = '\$F';/);
  assert.match(dateTime, /field\.fieldType === 'path' && field\.command === FILE_NAME_COMMAND/);
  assert.match(dateTime, /if \(field\.fieldType !== 'path' \|\| field\.command !== FILE_NAME_COMMAND\) return;/);
  assert.equal(sourceFiles("apps/hwp-studio/src").filter((rel) => read(rel).includes("$P")).length, 0, "no editor source emits or names the guessed $P command");

  const { FILE_NAME_COMMAND, refreshCodeFields, refreshFileNameFields } = await loadTs(`${COMMAND}/date-time-model.ts`);
  assert.equal(FILE_NAME_COMMAND, "$F");
  const fields = [
    { fieldType: "path", cellField: false, command: "$P", value: "옛.path\\문서.hwp" },
    { fieldType: "path", cellField: false, command: "$F", value: "옛이름.hwp" },
    { fieldType: "date", cellField: false, command: "yyyy-MM-dd", value: "2020-01-01" },
  ];
  const calls = [];
  const fake = {
    getFieldList: () => JSON.stringify(fields),
    setCodeFieldTexts: (pairs) => (calls.push(JSON.parse(pairs)), JSON.stringify({ ok: true, changed: JSON.parse(pairs).length })),
  };
  assert.equal(refreshCodeFields(fake, new Date(2026, 11, 4), "새이름.hwp"), 2, "only the $F and date codes are rewritten");
  assert.deepEqual(calls, [[[1, "새이름.hwp"], [2, "2026-12-04"]]]);
  calls.length = 0;
  assert.equal(refreshFileNameFields(fake, "새이름.hwp"), 1, "save refresh leaves the $P code alone");
  assert.deepEqual(calls, [[[1, "새이름.hwp"]]]);
  calls.length = 0;
  const onlyForeign = { getFieldList: () => JSON.stringify([fields[0]]), setCodeFieldTexts: (pairs) => (calls.push(JSON.parse(pairs)), JSON.stringify({ ok: true, changed: 1 })) };
  assert.equal(refreshFileNameFields(onlyForeign, "새이름.hwp"), 0);
  assert.equal(refreshCodeFields(onlyForeign, new Date(2026, 11, 4), "새이름.hwp"), 0);
  assert.deepEqual(calls, [], "a $P path code of another program is never rewritten");
});

test("글자 겹치기 keeps our 기타 문자 shape names and the engine codes 5 to 10", async () => {
  const { OVERLAP_OTHER_SHAPES, overlapJson } = await loadTs(`${COMMAND}/overlap-model.ts`);
  assert.deepEqual(OVERLAP_OTHER_SHAPES, [
    { code: 5, label: "삼각형" },
    { code: 6, label: "반전된 삼각형" },
    { code: 7, label: "해" },
    { code: 8, label: "마름모" },
    { code: 9, label: "반전된 마름모" },
    { code: 10, label: "둥근 사각형" },
  ]);
  for (const shape of OVERLAP_OTHER_SHAPES) {
    const json = JSON.parse(overlapJson({ text: "12", kind: "shape", shape: shape.code, overlapInside: false, sizePercent: 100 }));
    assert.equal(json.shape, shape.code, shape.label);
  }
  const overlap = read(`${COMMAND}/overlap.ts`);
  assert.match(overlap, /this\.shapeRadios\.push\(this\.radio\(otherRow, 'overlap-kind', OTHER_VALUE, '기타 문자', false\)\);/);
  assert.match(overlap, /this\.otherSelect\.setAttribute\('aria-label', '기타 문자 모양'\);/);
  assert.match(overlap, /for \(const shape of OVERLAP_OTHER_SHAPES\) \{\n\s*const option = el\('option', undefined, shape\.label\);/);
});

test("the HWP parity rows and PD-641 record the absent evidence and the summary stays consistent", () => {
  const markdown = read("docs/parity/hwp.md");
  const row = (prefix) => {
    const line = markdown.split(/\r?\n/).find((entry) => entry.startsWith(prefix));
    assert.ok(line, prefix);
    const cells = line.slice(1, -1).split("|").map((cell) => cell.trim());
    assert.equal(cells.length, 6, prefix);
    return cells.join(" | ");
  };
  const overlapRow = row("| 입력 | 글자 겹치기 |");
  for (const token of ["PD-641", "apps/hwp-studio/src/command/overlap-model.ts", "insert/overtype/overtype.htm", "검색 근거 없음", "삼각형", "반전된 삼각형", "해", "마름모", "반전된 마름모", "둥근 사각형"]) {
    assert.ok(overlapRow.includes(token), `글자 겹치기 row names ${token}`);
  }
  const fileNameRow = row("| 입력 | 날짜/시간/파일 이름 ▸ 파일 이름 넣기 |");
  for (const token of ["PD-641", "apps/hwp-studio/src/command/file-name.ts", "apps/hwp-studio/src/command/date-time-model.ts", "insert/date/date(filename).htm", "저장하지 않은 문서", "검색 근거 없음"]) {
    assert.ok(fileNameRow.includes(token), `파일 이름 넣기 row names ${token}`);
  }
  const pathRow = row("| 입력 | 날짜/시간/파일 이름 ▸ 파일 이름 넣기 ▸ 경로 포함 |");
  for (const token of ["PD-641", "apps/hwp-studio/src/command/file-name.ts", "insert/date/date(filename).htm", "`$P`", "검색 근거 없음", "일부", "PD-1117"]) {
    assert.ok(pathRow.includes(token), `경로 포함 row names ${token}`);
  }
  const policy = read("docs/policy-decisions.md");
  const start = policy.indexOf("## PD-641:");
  assert.ok(start >= 0, "PD-641 is recorded");
  const end = policy.indexOf("\n## ", start + 1);
  const section = policy.slice(start, end < 0 ? undefined : end);
  for (const token of ["저장하지 않은 문서", "services.wasm.fileName", "insert/date/date(filename).htm", "경로 포함", "$P", "추정", "insert/overtype/overtype.htm", "OVERLAP_OTHER_SHAPES", "삼각형", "둥근 사각형", "scripts/test-hwp-wording-pd459.mjs"]) {
    assert.ok(section.includes(token), `PD-641 names ${token}`);
  }
  assert.match(read("docs/office-parity.md"), /PD-641\(한글\)/);
  assert.deepEqual(checkParitySummary(REPO), []);
});
