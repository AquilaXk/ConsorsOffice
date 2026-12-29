// 파일 > 문서 정보 (PD-564): the summary the dialog shows comes from the engine's getDocumentInfo(), bounded
// to the fields the engine returns, and the editor files link the dialog into the 파일 menu and native bar.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { stripTypeScriptTypes } from "node:module";
import { readText } from "./test-support/read-text.mjs";
import { loadNativeHwpEngine } from "./test-support/native-hwp-client.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const COMMAND_DIR = path.join(REPO, "apps/hwp-studio/src/command");

async function loadModel() {
  const file = path.join(COMMAND_DIR, "document-info-model.ts");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "eo-document-info-"));
  const out = path.join(dir, "document-info-model.mjs");
  const resolved = readText(file).replace(/from\s+['"](\.\.?\/[^'"]+\.ts)['"]/g, (_, spec) => `from ${JSON.stringify(pathToFileURL(path.resolve(path.dirname(file), spec)).href)}`);
  fs.writeFileSync(out, stripTypeScriptTypes(resolved));
  return import(pathToFileURL(out).href);
}

async function loadEngine() {
  return loadNativeHwpEngine();
}

test("the engine's document info is summarized with the fields it returns and bounded copies", async () => {
  const { parseDocumentInfo, documentInfoRows, documentGeneralRows, documentStatisticsRows, computeSelectionStatistics, formatManuscriptPages, formatFileSize, fileStemOf, DOCUMENT_INFO_MAX_FONTS } = await loadModel();
  const summary = parseDocumentInfo(JSON.stringify({
    version: "5.1.0.1",
    programVersion: "0.4.0",
    fileSize: 16384,
    sectionCount: 2,
    pageCount: 3,
    encrypted: false,
    hwp3Variant: false,
    fontsUsed: ["함초롬돋움", "함초롬바탕", "함초롬돋움", "", 7],
    fontSubstitutions: [{ from: "A", to: "B" }],
    title: "연간 보고서",
    author: "홍길동",
    subject: "결산",
    keywords: "보고서, 결산",
    date: "2026년 12월 29일 화요일 오후 2:00:00",
    stats: { createdDate: "2026년 12월 29일 화요일 오후 2:00:00", modifiedDate: "2026년 12월 29일 화요일 오후 2:30:00" },
    images: [{ name: "그림 1", kind: "", page: 2, path: "" }],
  }), "sample.hwp", "/Users/me/docs/sample.hwp");
  assert.equal(summary.fileName, "sample.hwp");
  assert.equal(fileStemOf(summary.fileName), "sample");
  assert.equal(summary.filePath, "/Users/me/docs/sample.hwp");
  assert.equal(summary.title, "연간 보고서");
  assert.equal(summary.author, "홍길동");
  assert.equal(summary.subject, "결산");
  assert.equal(summary.keywords, "보고서, 결산");
  assert.equal(summary.version, "5.1.0.1");
  assert.equal(summary.programVersion, "0.4.0");
  assert.equal(summary.fileSize, 16384);
  assert.equal(formatFileSize(16384), "16.00 KB (16,384 Byte)");
  assert.equal(formatFileSize(0), "");
  assert.equal(summary.sectionCount, 2);
  assert.equal(summary.pageCount, 3);
  assert.equal(summary.encrypted, false);
  assert.equal(summary.hwp3Variant, false);
  assert.deepEqual(summary.fontsUsed, ["함초롬돋움", "함초롬바탕"]);
  assert.equal(summary.fontSubstitutions, 1);
  assert.deepEqual(summary.fontSubstitutionEntries, [{ from: "A", to: "B" }]);
  assert.deepEqual(summary.images, [{ name: "그림 1", kind: "삽입", page: 2, path: "" }]);
  assert.deepEqual(documentGeneralRows(summary), [
    ["종류", "HWP 5.0 문서"],
    ["위치", "/Users/me/docs"],
    ["크기", "16.00 KB (16,384 Byte)"],
    ["문서 버전", "5.1.0.1"],
    ["프로그램 버전", "0.4.0"],
    ["만든 날짜", "2026년 12월 29일 화요일 오후 2:00:00"],
    ["수정한 날짜", "2026년 12월 29일 화요일 오후 2:30:00"],
    ["사용한 날짜", "2026년 12월 29일 화요일"],
  ]);
  const selStats = computeSelectionStatistics([{ text: "大韓民國 만세" }]);
  assert.equal(selStats.charsWithSpaces, 7);
  assert.equal(selStats.charsWithoutSpaces, 6);
  assert.equal(selStats.hanjaCount, 4);
  assert.equal(selStats.wordCount, 2);
  assert.equal(formatManuscriptPages(4700), "23.5");
  const statRows = documentStatisticsRows(selStats, selStats);
  assert.equal(statRows.length, 9);
  assert.equal(statRows[0][0], "글자(공백 포함)");
  assert.equal(statRows[2][0], "글자에 포함된 한자 수");
  assert.equal(statRows[7][0], "원고지(200자 기준)");
  assert.equal(statRows[8][0], "표,그림,글상자");
  assert.deepEqual(documentInfoRows(summary), [
    ["파일 이름", "sample.hwp"],
    ["문서 버전", "5.1.0.1"],
    ["문서 형식", "HWP 5.0"],
    ["쪽 수", "3쪽"],
    ["구역 수", "2개"],
    ["암호", "없음"],
    ["사용한 글꼴", "함초롬돋움, 함초롬바탕"],
    ["글꼴 대체", "1개"],
  ]);
  const many = parseDocumentInfo(JSON.stringify({ fontsUsed: Array.from({ length: DOCUMENT_INFO_MAX_FONTS + 5 }, (_, i) => `font-${i}`) }), "a.hwp");
  assert.equal(many.fontsUsed.length, DOCUMENT_INFO_MAX_FONTS);
  assert.equal(many.pageCount, 0);
  assert.equal(many.sectionCount, 0);
  assert.equal(many.encrypted, false);
});

test("malformed or missing engine data fails closed and the file name is a base name only", async () => {
  const { parseDocumentInfo, readDocumentInfo } = await loadModel();
  for (const raw of ["not json", "[]", "null", "\"text\""]) {
    assert.throws(() => parseDocumentInfo(raw, "a.hwp"), /문서 정보를 읽을 수 없습니다/);
  }
  const summary = parseDocumentInfo("{\"hwp3Variant\":true,\"encrypted\":true}", "C:\\Users\\me\\연간 보고.hwp");
  assert.equal(summary.fileName, "연간 보고.hwp");
  assert.equal(summary.encrypted, true);
  assert.equal(summary.hwp3Variant, true);
  assert.deepEqual(summary.fontsUsed, []);
  assert.equal(summary.fontSubstitutions, 0);
  assert.throws(() => readDocumentInfo({ fileName: "a.hwp", doc: null }), /문서 정보를 읽을 수 없습니다/);
  assert.throws(() => readDocumentInfo({ fileName: "a.hwp", doc: {} }), /문서 정보를 읽을 수 없습니다/);
  assert.deepEqual(readDocumentInfo({ fileName: "/tmp/a.hwp", doc: { getDocumentInfo: () => "{\"version\":\"5.1.0.1\"}" } }).fileName, "a.hwp");
});

test("document summary fields are bounded, validated and trimmed before saving (PD-1117)", async () => {
  const { parseDocumentSummary, validateDocumentSummary, DOCUMENT_INFO_MAX_FIELD } = await loadModel();
  const parsed = parseDocumentSummary({ title: " 제목 ", author: "작성자", subject: "", keywords: 7, date: " 2026-12-29 ", description: "첫 줄\n둘째 줄" });
  assert.equal(parsed.title, "제목");
  assert.equal(parsed.author, "작성자");
  assert.equal(parsed.subject, "");
  assert.equal(parsed.keywords, "");
  assert.equal(parsed.date, "2026-12-29");
  assert.equal(parsed.description, "첫 줄\n둘째 줄");
  assert.throws(() => parseDocumentSummary(null), /문서 정보를 읽을 수 없습니다/);
  assert.deepEqual(validateDocumentSummary({ title: " 제목 ", author: "작성자", subject: "주제", keywords: "키워드\n둘째 줄", date: " 2026-12-29 ", description: "설명\n둘째 줄" }), {
    title: "제목", author: "작성자", subject: "주제", keywords: "키워드\n둘째 줄", date: "2026-12-29", description: "설명\n둘째 줄",
  });
  assert.match(validateDocumentSummary({ title: "a".repeat(DOCUMENT_INFO_MAX_FIELD + 1), author: "", subject: "", keywords: "" }), /제목.*2000자/);
  assert.match(validateDocumentSummary({ title: "", author: "", subject: "", keywords: "\u0007" }), /키워드.*제어 문자/);
});

test("a real blank document's infoJson() feeds the dialog summary", async () => {
  const { readDocumentInfo, documentInfoRows } = await loadModel();
  const engine = await loadEngine();
  const doc = engine.HwpDocument.createBlank();
  try {
    const summary = readDocumentInfo({ doc, fileName: "빈 문서.hwp" });
    assert.equal(summary.fileName, "빈 문서.hwp");
    assert.match(summary.version, /^\d+\.\d+\.\d+\.\d+$/);
    assert.equal(summary.sectionCount, 1);
    assert.equal(summary.pageCount, 1);
    assert.equal(summary.encrypted, false);
    assert.ok(summary.fontsUsed.length > 0);
    const rows = new Map(documentInfoRows(summary));
    assert.equal(rows.get("파일 이름"), "빈 문서.hwp");
    assert.equal(rows.get("쪽 수"), "1쪽");
    assert.equal(rows.get("구역 수"), "1개");
    assert.equal(rows.get("암호"), "없음");
  } finally {
    doc.free();
  }
});

test("문서 정보 is an editor command in the overlay 파일 menu, the command table and the native bar", () => {
  const command = readText(path.join(COMMAND_DIR, "document-info.ts"));
  assert.match(command, /export const DOCUMENT_INFO_COMMAND_ID = 'file:document-info'/);
  assert.match(command, /canExecute: \(ctx\) => ctx\.hasDocument/);
  assert.match(command, /extends ModalDialog/);
  assert.ok(command.includes("'dialog-section doc-info-section doc-info-general-group'"));
  assert.ok(command.includes("'doc-info-images-toolbar'"));
  assert.match(command, /readDocumentSummary\(services\.wasm\)/);
  assert.match(command, /validateDocumentSummary\(/);
  assert.match(command, /setDocumentSummary\(/);
  assert.match(command, /orderDialogFooterCancelFirst\(this\.dialog\)/);
  const css = readText(path.join(REPO, "apps/hwp-studio/src/eo-overrides.css"));
  assert.match(css, /\.dialog-wrap input\[type="text"\]\.dialog-input,[\s\S]*?height: var\(--control-height-sm\);[\s\S]*?padding: 0 var\(--control-padding-x\) 0 calc\(var\(--control-inset-sm\) - var\(--control-border-width\)\);[\s\S]*?text-align: left;/);
  assert.match(css, /\.doc-info-section \.dialog-row \{[^}]*display: grid;[^}]*grid-template-columns: var\(--dialog-label-column\) minmax\(0, 1fr\);[^}]*column-gap: var\(--label-control-gap\);/);
  assert.match(css, /\.doc-info-meta \.dialog-row \{[^}]*align-items: center;/);
  assert.match(css, /\.doc-info-input \{\s*width: var\(--control-width-full\);\s*min-width: 0;\s*justify-self: start;\s*\}/);
  assert.match(css, /\.doc-info-input\[data-width-token="xl"\] \{\s*width: var\(--control-width-xl\);\s*\}/);
  assert.match(css, /\.doc-info-value \{[^}]*min-width: 0;[^}]*overflow-wrap: anywhere;/);
  const main = readText(path.join(REPO, "apps/hwp-studio/src/main.ts"));
  assert.ok(main.includes("import { documentInfoCommand } from './command/document-info.ts';"));
  assert.ok(main.includes("registry.register(documentInfoCommand);"));
  const html = readText(path.join(REPO, "apps/hwp-studio/index.html"));
  const fileBlock = html.slice(html.indexOf('data-menu="file"'), html.indexOf('data-menu="edit"'));
  assert.ok(fileBlock.includes('<div class="md-item" data-cmd="file:document-info"><span class="md-icon"></span><span class="md-label">문서 정보</span></div>'));
  assert.ok(fileBlock.indexOf('data-shell-cmd="print"') < fileBlock.indexOf('data-cmd="file:document-info"'));
  const hwpMenu = readText(path.join(REPO, "crates/consorsoffice-app/ui/native-menu-hwp.js"));
  assert.ok(hwpMenu.includes('"file:document-info": "file:document-info"'));
  assert.ok(hwpMenu.includes('"file:document-info"'));
  const layout = readText(path.join(REPO, "crates/consorsoffice-desktop/src/native_menu/layout/hwp.rs"));
  const fileLayout = layout.slice(layout.indexOf("const FILE_HWP"), layout.indexOf("const EDIT_HWP"));
  assert.ok(fileLayout.indexOf('"file:print"') < fileLayout.indexOf('"file:document-info"'));
  const items = readText(path.join(REPO, "crates/consorsoffice-desktop/src/native_menu/items_hwp.rs"));
  assert.ok(items.includes('editor("file:document-info", "문서 정보")'));
});

test("orderDialogFooterCancelFirst places cancel left of the primary button (PD-1117 follow-up)", async () => {
  const file = path.join(REPO, "apps/hwp-studio/src/ui/dialog-footer.ts");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "eo-dialog-footer-"));
  const out = path.join(dir, "dialog-footer.mjs");
  fs.writeFileSync(out, stripTypeScriptTypes(readText(file)));
  const { orderDialogFooterCancelFirst } = await import(pathToFileURL(out).href);
  const FOLLOWING = 4;
  globalThis.Node ??= { DOCUMENT_POSITION_FOLLOWING: FOLLOWING };
  const buttons = [{ kind: "primary" }, { kind: "cancel" }];
  buttons[0].compareDocumentPosition = (other) => (buttons.indexOf(other) > buttons.indexOf(buttons[0]) ? FOLLOWING : 2);
  const footer = {
    querySelector: (sel) => (sel === ".dialog-btn-primary" ? buttons.find((b) => b.kind === "primary") : buttons.find((b) => b.kind === "cancel")),
    insertBefore(node, ref) {
      buttons.splice(buttons.indexOf(node), 1);
      buttons.splice(buttons.indexOf(ref), 0, node);
    },
  };
  const dialog = { querySelector: (sel) => (sel === ".dialog-footer" ? footer : null) };
  orderDialogFooterCancelFirst(dialog);
  assert.deepEqual(buttons.map((b) => b.kind), ["cancel", "primary"], "moves cancel left of primary");
  orderDialogFooterCancelFirst(dialog);
  assert.deepEqual(buttons.map((b) => b.kind), ["cancel", "primary"], "keeps cancel-first order idempotently");
});
