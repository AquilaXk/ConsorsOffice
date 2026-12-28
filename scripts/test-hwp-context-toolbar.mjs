import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { readText } from "./test-support/read-text.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readText(path.join(REPO, rel));

test("the picture context group shows rotate, flip, properties and delete only when a picture is selected", () => {
  const html = read("apps/hwp-studio/index.html");
  const start = html.indexOf('<div class="tb-group tb-rotate-group" hidden>');
  assert.ok(start >= 0);
  const end = html.indexOf("</div>", html.indexOf("tb-table-group", start));
  const group = html.slice(start, end);
  for (const cmd of ["insert:rotate-ccw", "insert:rotate-cw", "insert:flip-horz", "insert:flip-vert", "insert:picture-props", "insert:picture-delete"]) {
    assert.ok(group.includes(`data-cmd="${cmd}"`), `picture group has ${cmd}`);
  }
});

test("the table context group appears on table object selection with the implemented table commands", () => {
  const html = read("apps/hwp-studio/index.html");
  const start = html.indexOf('<div class="tb-group tb-table-group" hidden>');
  assert.ok(start >= 0);
  const end = html.indexOf("</div>", start);
  const group = html.slice(start, end);
  for (const cmd of ["table:cell-props", "table:insert-row-col", "table:delete-row-col", "table:split", "table:attach", "table:delete", "table:caption-toggle"]) {
    assert.ok(group.includes(`data-cmd="${cmd}"`), `table group has ${cmd}`);
  }
  for (const missing of ["table:draw", "table:eraser", "table:style", "table:border-each", "table:border-one"]) {
    assert.equal(group.includes(`data-cmd="${missing}"`), false, `no dummy ${missing}`);
  }
});

test("context toolbar wiring shows the table group on table selection and hides it for notes or headers", () => {
  const source = read("apps/hwp-studio/src/ui/context-toolbar-groups.ts");
  assert.match(source, /querySelector\('\.tb-table-group'\)/);
  assert.match(source, /eventBus\.on\('table-object-selection-changed'/);
  assert.match(source, /tableGroup\.hidden = !tableObjectSelected \|\| noteToolbarActive \|\| headerFooterToolbarActive/);
  assert.match(source, /if \(tableObjectSelected\) pictureObjectSelected = false/);
  assert.match(source, /if \(pictureObjectSelected\) tableObjectSelected = false/);
  assert.match(source, /:not\(\.tb-table-group\)/);
});

test("the toolbox parity row records the picture and table context groups and the unsupported official tabs", () => {
  const markdown = read("docs/parity/hwp.md");
  const line = markdown.split(/\r?\n/).find((entry) => entry.startsWith("| 보기 | 도구 상자(기본·서식 등) |"));
  assert.ok(line);
  for (const token of ["일부", "PD-1114", "context-toolbar-groups.ts", "tb-rotate-group", "tb-table-group", "표 그리기", "표마당", "그림 효과"]) {
    assert.ok(line.includes(token), `row names ${token}`);
  }
});
