import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createWebUiDom, createWorkspaceHarness, flushAsyncTurns } from "./webui-dom-harness.mjs";
import { switchModule } from "./test-support/modules.mjs";
import { loadUiModule } from "./test-support/load-ui-module.mjs";
import { REQUIRED_MIME_TYPES } from "./desktop-file-associations.mjs";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8").replaceAll("\r\n", "\n");
const INDEX_HTML = read("crates/consorsoffice-app/ui/index.html");
const SHEET_UTILS_JS = new URL("../crates/consorsoffice-app/ui/sheet-utils.js", import.meta.url);
const HWP_SESSION_JS = new URL("../crates/consorsoffice-app/ui/hwp-session.js", import.meta.url);
const byCodeUnits = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const OPENABLE_EXTENSIONS = [
  "docx", "dotx", "doc", "odt", "rtf", "md", "markdown", "txt",
  "hwp", "hwpx", "hwt", "hwtx",
  "xlsx", "xls", "ods", "csv", "tsv",
  "pptx", "ppt", "ppsx", "odp",
  "pdf", "pages", "template", "eobase", "eoboard",
];

function offlineRpc(sandbox) {
  const cat = sandbox.__CONSORSOFFICE_RIBBON_CATALOG__;
  return sandbox.__CONSORSOFFICE_CREATE_OFFLINE_RPC__({
    getActiveModule: () => "DOC",
    ribbonCategoryTools: cat.RIBBON_CATEGORY_TOOLS,
    ribbonStyleLabels: cat.RIBBON_STYLE_LABELS,
    contextualToolBadges: cat.CONTEXTUAL_TOOL_BADGES,
    moduleSpecs: cat.MODULE_SPECS,
    localRibbonState: cat.createDefaultRibbonState(),
  });
}

test("export format lists, menu kinds, extensions and labels agree for every module", async () => {
  const { host } = await createWorkspaceHarness();
  const ui = host.__CONSORSOFFICE_EXPORT_UI__;
  assert.ok(ui, "export UI module is loaded");
  const menu = new Map();
  for (const match of INDEX_HTML.matchAll(/<button\b[^>]*\bdata-kinds="([^"]+)"[^>]*\bdata-export-format="([^"]+)"[^>]*><span class="md-label">([^<]+)<\/span>/g)) {
    const ext = match[2];
    assert.equal(menu.has(ext), false, `one menu item per extension (.${ext})`);
    menu.set(ext, { kinds: new Set(match[1].split(/\s+/).filter(Boolean)), label: match[3] });
  }
  const dialogItem = /data-kinds="([^"]+)"[^>]*data-export-dialog="true"/.exec(INDEX_HTML)?.[1] || "";
  const dialogKinds = new Set(dialogItem.split(/\s+/).filter(Boolean));
  assert.deepEqual(Object.keys(ui.EXPORT_SPECS).sort(byCodeUnits), ["BASE", "BOARD", "DOC", "HWP", "PDF", "SHEET", "SLIDE"]);
  for (const mod of ["DOC", "PAGES", "SHEET", "SLIDE", "BASE", "BOARD", "PDF"]) {
    const specs = ui.formatsForModule(mod);
    assert.ok(specs.length > 0, `${mod} has export formats`);
    assert.equal(dialogKinds.has(mod), true, `${mod} offers the export dialog`);
    for (const item of specs) {
      const entry = menu.get(item.ext);
      assert.ok(entry, `${mod} exports .${item.ext} and the direct menu offers it`);
      assert.equal(entry.kinds.has(mod), true, `.${item.ext} menu item applies to ${mod}`);
      assert.equal(entry.label, item.label, `.${item.ext} label matches the menu`);
      assert.ok(item.label.includes("." + item.ext), `.${item.ext} label names its extension`);
    }
    for (const [ext, entry] of menu) {
      if (entry.kinds.has(mod)) {
        assert.ok(specs.some((item) => item.ext === ext), `${mod} direct menu .${ext} is in the export spec`);
      }
    }
  }
  assert.equal(dialogKinds.has("HWP"), false, "HWP keeps its own save-as/PDF export commands");
  assert.deepEqual(ui.formatsForModule("HWP").map((item) => item.ext), ["hwpx", "hwp", "pdf"]);
  assert.match(INDEX_HTML, /data-hwp-save-as="hwp"/);
  assert.match(INDEX_HTML, /data-hwp-save-as="hwpx"/);
  for (const entry of menu.values()) assert.equal(entry.kinds.has("HWP"), false, "generic export items stay hidden in HWP");

  for (const ext of OPENABLE_EXTENSIONS) {
    assert.equal(ui.sanitizeBaseName(`보고서.${ext}`, "fallback"), "보고서", `.${ext} is stripped from the export name`);
    assert.equal(ui.sanitizeBaseName(`보고서.${ext.toUpperCase()}`, "fallback"), "보고서", `.${ext.toUpperCase()} is stripped from the export name`);
  }
  assert.equal(ui.sanitizeBaseName("양식.hwtx", "fallback"), "양식");
  assert.equal(ui.sanitizeBaseName("양식.hwt", "fallback"), "양식");
  assert.equal(ui.sanitizeBaseName("../../탈출.hwpx", "fallback"), "탈출");
});

test("import pickers, extension lists and MIME declarations stay consistent", async () => {
  const fileOpen = read("crates/consorsoffice-app/ui/file-open.js");
  const supported = /const SUPPORTED_EXTENSIONS = \[([\s\S]*?)\];/.exec(fileOpen)?.[1] || "";
  const packages = /const PACKAGE_EXTENSIONS = \[([\s\S]*?)\];/.exec(fileOpen)?.[1] || "";
  const pickerExts = [...`${supported} ${packages}`.matchAll(/"([a-z0-9]+)"/g)].map((m) => m[1]).sort(byCodeUnits);
  assert.deepEqual(pickerExts, [...OPENABLE_EXTENSIONS].sort(byCodeUnits));
  const wsAccept = /id="file-open-input"[^>]*accept="([^"]+)"/.exec(INDEX_HTML)?.[1] || "";
  const convAccept = /id="conv-source-file"[^>]*accept="([^"]+)"/.exec(INDEX_HTML)?.[1] || "";
  const tokens = (accept) => accept.split(",").map((t) => t.replace(/^\./, "")).sort(byCodeUnits);
  assert.deepEqual(tokens(wsAccept), [...OPENABLE_EXTENSIONS].sort(byCodeUnits), "workspace picker accept matches the supported list");
  assert.deepEqual(tokens(convAccept), pickerExts.filter((e) => !["eobase", "eoboard"].includes(e)).sort(byCodeUnits), "converter picker accepts documents only");

  const baseImport = read("crates/consorsoffice-app/ui/base-import.js");
  const baseExts = /const SUPPORTED_EXTS = new Set\(\[([^\]]*)\]\)/.exec(baseImport)?.[1] || "";
  assert.deepEqual([...baseExts.matchAll(/"([a-z0-9]+)"/g)].map((m) => m[1]).sort(byCodeUnits), ["csv", "tsv", "xlsx"]);
  assert.match(baseImport, /fileInp\.accept = "\.csv,\.tsv,\.xlsx";/);
  assert.match(baseImport, /const MAX_IMPORT_BYTES = 10 \* 1024 \* 1024;/);
  const hwpSession = read("crates/consorsoffice-app/ui/hwp-session.js");
  assert.match(hwpSession, /input\.accept = "\.pdf,application\/pdf";/);
  assert.match(hwpSession, /const MAX_IMPORT_PDF_BYTES = 10 \* 1024 \* 1024;/);

  const conf = JSON.parse(read("crates/consorsoffice-desktop/tauri.conf.json"));
  const associations = new Map(conf.bundle.fileAssociations.flatMap((a) => (a.ext || []).map((ext) => [ext, a])));
  for (const [ext, mime] of REQUIRED_MIME_TYPES) {
    assert.ok(associations.has(ext), `.${ext} is registered`);
    assert.equal(associations.get(ext).mimeType, mime, `.${ext} MIME matches the Linux desktop declaration`);
  }
  const nativePackage = read("crates/consorsoffice-formats/src/native_package.rs");
  for (const [ext, mime] of [["eobase", "application/vnd.consorsoffice.base+zip"], ["eoboard", "application/vnd.consorsoffice.board+zip"]]) {
    assert.equal(REQUIRED_MIME_TYPES.get(ext), mime);
    assert.ok(nativePackage.includes(`"${mime}"`), `${ext} package writer uses the declared MIME`);
  }
});

test("BASE import rejects unsupported, empty, oversized, corrupt and over-limit inputs at the boundary", async () => {
  const { document, host, userClick } = await createWorkspaceHarness({ search: "?module=BASE&win=w-base-import-boundary" });
  await flushAsyncTurns(8);
  const api = host.__CONSORSOFFICE_BASE_IMPORT__;
  assert.ok(api);
  assert.equal(api.MAX_IMPORT_BYTES, 10 * 1024 * 1024);
  assert.match(api.decodeRawBytesPrecheck("표.exe", new Uint8Array([1])).error, /지원하지 않는/);
  assert.match(api.decodeRawBytesPrecheck("표.csv", new Uint8Array(0)).error, /비어 있습니다/);
  assert.match(api.decodeRawBytesPrecheck("표.csv", new Uint8Array(api.MAX_IMPORT_BYTES + 1)).error, /10 MiB/);
  assert.match(api.decodeRawBytesPrecheck("표.csv", new TextEncoder().encode("a\0b")).error, /NUL/);
  assert.match(api.decodeRawBytesPrecheck("표.csv", new Uint8Array([0xff, 0xfe])).error, /UTF-8/);
  assert.equal(api.decodeRawBytesPrecheck("표.XLSX", new Uint8Array([1])).ok, true);
  assert.match(api.sheetToTableGrid({ name: "빈 시트", cells: [] }).error, /비어 있습니다/);
  assert.match(api.sheetToTableGrid({ name: "넓음", cells: [{ r: 0, c: 0, raw: "h" }, { r: 1, c: 64, raw: "x" }] }).error, /필드 수\(64개\)/);
  assert.match(api.sheetToTableGrid({ name: "많음", cells: [{ r: 0, c: 0, raw: "h" }, { r: 10001, c: 0, raw: "x" }] }).error, /레코드 수\(10000건\)/);
  assert.match(api.sheetToTableGrid({ name: "널", cells: [{ ref: "A1", raw: "a\0b" }] }).error, /NUL/);

  let calls = 0;
  const truncated = await api.decodeImportFile("표.xlsx", new Uint8Array([0x50, 0x4b, 0x03, 0x04]), async () => {
    calls += 1;
    return { status: "OK", sheets: [], warnings: ["편집기 격자(최대 10000행)를 넘어"] };
  });
  assert.equal(truncated.ok, false);
  assert.match(truncated.error, /상한/);
  const corrupt = await api.decodeImportFile("표.xlsx", new Uint8Array([0x50, 0x4b, 0x03, 0x04]), async () => {
    throw new Error("컨테이너 무결성 검증 실패");
  });
  assert.equal(corrupt.ok, false);
  assert.match(corrupt.error, /무결성/);
  const empty = await api.decodeImportFile("표.xlsx", new Uint8Array([0x50, 0x4b, 0x03, 0x04]), async () => ({ status: "OK", sheets: [] }));
  assert.equal(empty.ok, false);
  assert.match(empty.error, /찾지 못했습니다/);
  const accepted = await api.decodeImportFile("표.csv", new TextEncoder().encode("이름,값\n가,1\n"), async (cmd, payload) => {
    const req = JSON.parse(payload);
    assert.equal(cmd, "convert_document_format");
    assert.equal(req.action, "decode");
    assert.equal(req.maxRows, api.MAX_IMPORT_RECORDS + 2);
    assert.equal(req.maxCols, api.MAX_IMPORT_FIELDS + 1);
    return { status: "OK", sheets: [{ name: "Sheet1", cells: [{ ref: "A1", raw: "이름" }, { ref: "B1", raw: "값" }, { ref: "A2", raw: "가" }, { ref: "B2", raw: "1" }] }] };
  });
  assert.equal(accepted.ok, true);
  assert.equal(calls, 1);

  const menu = document.querySelector('.md-item[data-base-act="import"]');
  assert.ok(menu);
  userClick(menu);
  await flushAsyncTurns(4);
  const input = document.getElementById("base-import-file");
  assert.ok(input, "import dialog opened");
  input.files = [{ name: "읽기실패.csv", size: 10, arrayBuffer: async () => { throw new Error("디스크 오류"); } }];
  input.dispatchEvent({ type: "change", target: input });
  await flushAsyncTurns(8);
  assert.match(document.getElementById("base-import-status").textContent, /파일을 읽지 못했습니다: 디스크 오류/);
  assert.equal(document.getElementById("btn-base-import-apply").disabled, true);
});

function loadHwpImportFixture() {
  const env = {
    setTimeout: (fn, ms) => setTimeout(fn, Math.min(ms, 20)),
    clearTimeout,
    btoa: (s) => Buffer.from(s, "binary").toString("base64"),
    atob: (s) => Buffer.from(String(s), "base64").toString("binary"),
    indexedDB: null,
    sessionStorage: { getItem: () => "tab-import", setItem: () => {} },
  };
  loadUiModule(SHEET_UTILS_JS, env);
  loadUiModule(HWP_SESSION_JS, env);
  const calls = [];
  const ipcCalls = [];
  const document = { getElementById: () => null, querySelectorAll: () => [] };
  let reply = async () => ({ convertedBase64: Buffer.from("PK\x03\x04dummy").toString("base64") });
  let abandoned = 0;
  let feedback = "";
  const hwpHost = {
    getStatus: () => "ready",
    isEmbedActive: () => true,
    getCapabilities: () => [],
    onChange: () => () => {},
    onStatus: () => () => {},
    whenSettled: async () => "ready",
    reconnect: async () => {},
    useLegacyEditor: () => {},
    exportBytes: async () => new Uint8Array(),
    call: async (method, params) => {
      calls.push({ method, params });
      if (method === "loadFile") return { pageCount: 2 };
      return null;
    },
  };
  const session = env.__CONSORSOFFICE_CREATE_HWP_SESSION__({
    document, hwpHost, env,
    getActiveModule: () => "HWP",
    invokeIpc: async (cmd, payload) => {
      const req = JSON.parse(payload);
      ipcCalls.push({ cmd, req });
      return reply(req);
    },
    confirm: async () => true,
    resolveBaseName: () => "보고서",
    setFeedback: (text) => { feedback = text; },
    abandonTrackedOpen: async () => { abandoned += 1; },
  });
  return {
    session,
    calls,
    ipcCalls,
    get feedback() { return feedback; },
    get abandoned() { return abandoned; },
    setReply(fn) { reply = fn; },
  };
}

test("PDF import rejects empty, oversized, wrong-magic and corrupt input before changing the editor", async () => {
  const source = read("crates/consorsoffice-app/ui/hwp-session.js");
  assert.match(source, /const MAX_IMPORT_PDF_BYTES = 10 \* 1024 \* 1024;/);
  const fixture = loadHwpImportFixture();
  const empty = await fixture.session.importPdfFromBytes("빈.pdf", new Uint8Array(0));
  assert.equal(empty.ok, false);
  assert.match(fixture.feedback, /PDF 가져오기 실패: 빈 파일/);
  const huge = await fixture.session.importPdfFromBytes("큰.pdf", new Uint8Array(10 * 1024 * 1024 + 1));
  assert.equal(huge.ok, false);
  assert.match(huge.error, /10 MiB/);
  const fake = await fixture.session.importPdfFromBytes("가짜.pdf", new TextEncoder().encode("not a pdf"));
  assert.equal(fake.ok, false);
  assert.match(fake.error, /유효한 PDF/);
  assert.equal(fixture.ipcCalls.length, 0, "refused inputs never reach the converter");
  assert.equal(fixture.calls.some((c) => c.method === "loadFile"), false);

  fixture.setReply(async () => { throw new Error("PDF 손상"); });
  const corrupt = await fixture.session.importPdfFromBytes("손상.pdf", new TextEncoder().encode("%PDF-1.7 broken"));
  assert.equal(corrupt.ok, false);
  assert.match(corrupt.error, /PDF 손상/);
  assert.match(fixture.feedback, /^PDF 가져오기 실패: PDF 손상/);
  assert.equal(fixture.calls.some((c) => c.method === "loadFile"), false);
  assert.equal(fixture.abandoned, 0);

  fixture.setReply(async () => ({ convertedBase64: Buffer.from("PK\x03\x04dummy").toString("base64") }));
  const ok = await fixture.session.importPdfFromBytes("계약서.pdf", new TextEncoder().encode("%PDF-1.7 body"));
  assert.equal(ok.ok, true);
  assert.equal(ok.name, "계약서.hwpx");
  const load = fixture.calls.find((c) => c.method === "loadFile");
  assert.equal(load.params.fileName, "계약서.hwpx");
  assert.equal(fixture.abandoned, 1);
  assert.match(fixture.feedback, /^PDF 가져오기 완료: 계약서\.hwpx/);
});

test("a failed PDF export in BOARD reports failure without a success message", async () => {
  const { host, document } = await createWorkspaceHarness({ search: "?module=BOARD&win=w-board-export-fail" });
  await flushAsyncTurns(8);
  const studio = host.__CONSORSOFFICE_BASE_BOARD_HOST__.getBoardStudio();
  studio.addNode({ kind: "text", x: 20, y: 20, w: 120, h: 40, text: "보드" });
  const utils = host.__CONSORSOFFICE_SHEET_UTILS__;
  const original = utils.base64ToBytes;
  utils.base64ToBytes = () => { throw new Error("다운로드 실패"); };
  let result;
  try {
    result = await studio.exportPdf("보고서");
  } finally {
    utils.base64ToBytes = original;
  }
  assert.equal(result, null, "failure returns null");
  const feedback = document.getElementById("status-command-feedback").textContent;
  assert.match(feedback, /^PDF 내보내기 실패/);
  assert.doesNotMatch(feedback, /완료/);
});

async function createConverterHarness(convertResponse) {
  const { sandbox } = await createWebUiDom();
  const offline = offlineRpc(sandbox);
  return createWorkspaceHarness({
    search: "?module=CONV&win=w-conv-contract",
    shellCommands: { report_menu_state: () => null },
    tauriInvoke: async (cmd, { payload }) => {
      if (cmd !== "convert_document_format") return JSON.stringify(await offline[cmd](payload));
      const req = JSON.parse(payload);
      if (req.action === "decode") return JSON.stringify(await offline[cmd](payload));
      return JSON.stringify(await convertResponse(req));
    },
  });
}

test("converter reports empty results and failed delivery as failures, never as [OK]", async () => {
  const empty = await createConverterHarness(async () => ({
    status: "OK", sourceFormat: "docx", sourceBytes: 10, targetFormat: "txt", outputBytes: 0, convertedBase64: "",
    specification: "TXT", compatibility: "full", warnings: [],
  }));
  switchModule(empty.document, "CONV");
  await flushAsyncTurns(8);
  empty.userClick(empty.document.getElementById("btn-run-convert"));
  await flushAsyncTurns(30);
  assert.match(empty.document.getElementById("conv-result-box").textContent, /^변환 실패: 변환 결과가 비어 있습니다/);
  assert.match(empty.document.getElementById("status-command-feedback").textContent, /^변환 실패:/);

  const failed = await createConverterHarness(async () => ({
    status: "OK", sourceFormat: "docx", sourceBytes: 10, targetFormat: "txt", outputBytes: 5,
    convertedBase64: Buffer.from("hello").toString("base64"), specification: "TXT", compatibility: "full", warnings: [],
  }));
  switchModule(failed.document, "CONV");
  await flushAsyncTurns(8);
  const utils = failed.host.__CONSORSOFFICE_SHEET_UTILS__;
  const original = utils.base64ToBytes;
  utils.base64ToBytes = () => { throw new Error("다운로드 실패"); };
  try {
    failed.userClick(failed.document.getElementById("btn-run-convert"));
    await flushAsyncTurns(40);
  } finally {
    utils.base64ToBytes = original;
  }
  const box = failed.document.getElementById("conv-result-box").textContent;
  assert.match(box, /^변환 실패: /);
  assert.doesNotMatch(box, /^\[OK\]/);
  assert.match(failed.document.getElementById("status-command-feedback").textContent, /^변환 실패:/);
});

function pendingShell(takePending, abandoned) {
  const commands = {};
  for (const name of [
    "list_recent_documents", "clear_recent_documents", "open_recent_document", "report_menu_state",
    "end_close_prompt", "ack_close_prompt", "confirm_close", "quit_app", "open_file_in_new_window",
    "open_document_window", "report_window_state", "close_current_window",
  ]) {
    commands[name] = () => null;
  }
  commands.take_pending_open = takePending;
  commands.abandon_tracked_open = (args) => { abandoned.push(args || {}); return null; };
  commands.save_document_file = (args) => ({ status: "saved", name: args.fileName, bytes: 1 });
  return commands;
}

test("a failed pending open asks to clean its orphan recent entry while a shown template copy keeps it", async () => {
  const failedAbandoned = [];
  const broken = Buffer.from("not a document").toString("base64");
  const failed = await createWorkspaceHarness({
    search: "?module=DOC&win=w-pending-broken",
    shellCommands: pendingShell(() => ({ name: "깨진.docx", base64: broken }), failedAbandoned),
  });
  await flushAsyncTurns(20);
  assert.deepEqual(failedAbandoned, [{}], "a failed open asks the shell to drop its recent entry");
  assert.match(failed.document.getElementById("status-command-feedback").textContent, /파일 열기 실패/);

  const keptAbandoned = [];
  const templateFixture = Buffer.from("EOFIXTURE:" + JSON.stringify({
    isTemplate: true,
    blocks: [{ type: "paragraph", runs: [{ text: "양식 본문" }] }],
  })).toString("base64");
  const shown = await createWorkspaceHarness({
    search: "?module=DOC&win=w-pending-template",
    shellCommands: pendingShell(() => ({ name: "서식.docx", base64: templateFixture }), keptAbandoned),
  });
  await flushAsyncTurns(20);
  assert.match(shown.document.getElementById("status-command-feedback").textContent, /열기 완료/);
  assert.deepEqual(keptAbandoned, [{ keepRecent: true }], "a template copy releases tracking but keeps its recent entry");

  const rustRecent = read("crates/consorsoffice-desktop/src/recent.rs");
  const rustWindows = read("crates/consorsoffice-desktop/src/window_commands.rs");
  const bridge = read("crates/consorsoffice-app/ui/window-bridge.js");
  assert.match(rustRecent, /pub fn remove\(&mut self, path: &Path\) -> bool/);
  assert.match(rustRecent, /self\.entries\.retain\(\|e\| path_key\(&e\.path\) != key\)/);
  assert.match(rustWindows, /fn abandon_open_keeping_recent\(&self, label: &str, keep_recent: bool\) -> bool/);
  assert.match(rustWindows, /recents\.remove\(&shown\)/);
  assert.match(rustWindows, /keep_recent: Option<bool>/);
  assert.match(rustWindows, /crate::recent::notify_changed\(&app\)/);
  assert.match(bridge, /opened \? \{ keepRecent: true \} : \{\}/);
  assert.match(read("crates/consorsoffice-app/ui/doc-templates.js"), /abandonTrackedOpen", \{ keepRecent: true \}/);
  assert.match(read("crates/consorsoffice-app/ui/home-templates.js"), /abandonTrackedOpen", \{ keepRecent: true \}/);
  assert.match(read("crates/consorsoffice-app/ui/app.js"), /abandonTrackedOpen", \{ keepRecent: true \}/);
});
