// HWP 도구 ▸ 차례/색인 parity row: the pinned engine has outline and style queries but exposes no API to insert
// or update a TOC field or an index mark, the HWP editor and native tool menus have no TOC/index command, and the
// DOC DOM TOC/index code cannot drive the HWP WASM model. The row stays 없음 and records the evidence.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { checkParitySummary } from "./parity-summary-rule.mjs";
import { readText } from "./test-support/read-text.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readText(path.join(REPO, rel));

async function loadEngine() {
  globalThis.measureTextWidth = (_font, text) => text.length * 10;
  const mod = await import(pathToFileURL(path.join(REPO, "vendor/rhwp-core/rhwp.js")).href);
  mod.initSync({ module: fs.readFileSync(path.join(REPO, "vendor/rhwp-core/rhwp_bg.wasm")) });
  return mod;
}

test("rhwp exposes outline/style queries but no TOC or index-mark insertion API", async () => {
  const dts = read("vendor/rhwp-core/rhwp.d.ts");
  const methods = [...new Set([...dts.matchAll(/^    ([A-Za-z0-9_]+)\(/gm)].map((match) => match[1]))];
  for (const name of ["getOutlineNavigation", "getStructure", "getStyleList", "getFieldList", "insertParagraph", "insertText", "applyStyle"]) {
    assert.ok(methods.includes(name), `${name} is part of the public API`);
  }
  assert.deepEqual(
    methods.filter((name) => /(?:^|[a-z0-9])Toc(?=[A-Z0-9]|$)|TableOfContents|IndexMark|Index_Mark/.test(name)),
    [],
    "no public TOC or index-mark method",
  );
  assert.equal(methods.some((name) => /^insert.*(?:toc|tableofcontents|indexmark)/i.test(name)), false);
  assert.deepEqual(
    methods.filter((name) => /^insert.*Field/.test(name)).sort((a, b) => a.localeCompare(b)),
    [
      "insertClickHereField",
      "insertClickHereFieldAtCursor",
      "insertClickHereFieldByPath",
      "insertClickHereFieldByPathEx",
      "insertClickHereFieldEx",
      "insertClickHereFieldInCell",
      "insertClickHereFieldInCellEx",
      "insertDateField",
      "insertDateFieldInCell",
      "insertFieldInHf",
      "insertFileNameField",
      "insertFileNameFieldInCell",
    ],
  );

  const engine = await loadEngine();
  const doc = engine.HwpDocument.createEmpty();
  doc.createBlankDocument();
  try {
    for (const name of ["getOutlineNavigation", "getStructure", "getStyleList", "getFieldList"]) {
      assert.equal(typeof doc[name], "function", `${name} exists in the pinned engine`);
    }
    for (const name of ["insertToc", "createToc", "updateToc", "insertTableOfContents", "insertIndexMark", "createIndex"]) {
      assert.equal(typeof doc[name], "undefined", `${name} must not exist in the pinned engine`);
    }
    const styles = JSON.parse(doc.getStyleList());
    const names = styles.map((style) => style.name);
    for (const name of ["차례 제목", "차례 1", "차례 2", "차례 3"]) assert.ok(names.includes(name), `default style ${name}`);

    // An outline paragraph is visible to the navigation query, but the query adds no field to the document.
    doc.insertText(0, 0, 0, "개요");
    doc.applyParaFormat(0, 0, JSON.stringify({ headType: "Outline", paraLevel: 0 }));
    const navigation = JSON.parse(doc.getOutlineNavigation());
    assert.equal(navigation.outline.length, 1);
    assert.deepEqual(
      { level: navigation.outline[0].level, title: navigation.outline[0].title, page: navigation.outline[0].page },
      { level: 1, title: "개요", page: 1 },
    );
    assert.equal(JSON.parse(doc.getStructure("outline")).nodeCount, 1);
    assert.deepEqual(JSON.parse(doc.getFieldList()), [], "outline and style queries create no TOC field");
    const toc1 = styles.find((style) => style.name === "차례 1");
    doc.applyStyle(0, 0, toc1.id);
    assert.deepEqual(JSON.parse(doc.getFieldList()), [], "applying the 차례 1 style creates no TOC field");
  } finally {
    doc.free();
  }
});

test("the HWP editor and native tool menus have no 차례/색인 item or command", () => {
  const html = read("apps/hwp-studio/index.html");
  const start = html.indexOf('<div class="menu-item" data-menu="tool">');
  const end = html.indexOf('<div class="menu-item" data-menu="help">', start);
  assert.ok(start >= 0 && end > start, "the 도구 menu block exists");
  const toolMenu = html.slice(start, end);
  assert.ok(toolMenu.includes('data-cmd="tool:sort"'));
  assert.ok(toolMenu.includes('data-cmd="tool:options"'));
  assert.equal(/차례|색인|\btoc\b|index[-_ ]?mark/i.test(toolMenu), false, "no TOC/index item in the 도구 menu");
  assert.equal(/data-cmd="[^"]*(?:toc|index)/i.test(toolMenu), false);

  const main = read("apps/hwp-studio/src/main.ts");
  assert.equal(/['"](?:tool|insert|format):[^'"]*(?:toc|index)/i.test(main), false, "no TOC/index command is registered");

  const layout = read("crates/consorsoffice-desktop/src/native_menu/layout/hwp.rs");
  const toolLayout = /const TOOL_HWP: MenuSpec = menu\(([\s\S]*?)\n\);/.exec(layout)?.[1] ?? "";
  assert.ok(toolLayout.includes('"tool:sort"'));
  assert.equal(/toc|index|"차례|"색인/i.test(toolLayout), false, "the native 한글 도구 menu has no TOC/index item");
  const native = read("crates/consorsoffice-app/ui/native-menu-hwp.js");
  assert.ok(native.includes('"tool:sort": "tool:sort"'));
  assert.equal(/toc|index/i.test(native.replace(/indexOf/g, "")), false, "the HWP native menu bridge has no TOC/index command");
});

test("the DOC DOM TOC and index cannot drive the HWP WASM document model", () => {
  const docToc = read("crates/consorsoffice-app/ui/doc-toc.js");
  assert.ok(docToc.includes('const HEADING_SELECTOR = "h1, h2, h3, h4, h5, h6";'));
  assert.ok(docToc.includes('const TOC_CLASS = "eo-doc-toc";'));
  const docIndex = read("crates/consorsoffice-app/ui/doc-index.js");
  assert.ok(docIndex.includes("const MARK_SELECTOR = '[data-eo-field-code^=\"XE\"]';"));
  assert.ok(docIndex.includes("INDEX \\e"));
  for (const rel of ["apps/hwp-studio/src/main.ts", "apps/hwp-studio/src/embed/rpc-router.ts"]) {
    const source = read(rel);
    assert.equal(/doc-toc|doc-index|eo-doc-toc|data-eo-field-code/.test(source), false, `${rel} must not reuse the DOC DOM TOC/index implementation`);
  }
});

test("the parity row stays 없음 with source evidence and the summary remains consistent", () => {
  const markdown = read("docs/parity/hwp.md");
  const line = markdown.split(/\r?\n/).find((entry) => entry.startsWith("| 도구 | 차례/색인 |"));
  assert.ok(line, "the 도구 ▸ 차례/색인 row exists");
  const cells = line.slice(1, -1).split("|").map((cell) => cell.trim());
  assert.equal(cells.length, 6);
  assert.deepEqual(cells.slice(0, 4), ["도구", "차례/색인", "—", "없음"]);
  for (const token of [
    "PD-396",
    "apps/hwp-studio/index.html",
    "crates/consorsoffice-desktop/src/native_menu/layout/hwp.rs",
    "crates/consorsoffice-app/ui/native-menu-hwp.js",
    "vendor/rhwp-core/rhwp.d.ts",
    "getOutlineNavigation",
    "getStructure",
    "getStyleList",
    "getFieldList",
    "insertClickHereField",
    "insertDateField",
    "insertFileNameField",
    "insertFieldInHf",
    "insertParagraph",
    "applyStyle",
    "차례 제목",
    "crates/consorsoffice-app/ui/doc-toc.js",
    "crates/consorsoffice-app/ui/doc-index.js",
    "eo-doc-toc",
    "XE",
    "INDEX",
    "대체물",
  ]) {
    assert.ok(cells.join(" | ").includes(token), `row names ${token}`);
  }
  assert.deepEqual(checkParitySummary(REPO), []);
});
