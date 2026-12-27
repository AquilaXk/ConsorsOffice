// Hangul editor parity enhancements (PD-403 · PD-452 · PD-461 · PD-477):
// 1. Caret-scoped `다단 설정` (`getColumnDefAt` / `setColumnDefAt` in vendored hwp2x WASM, HWP/HWPX roundtrip + hostile bounds)
// 2. `파일 이름 넣기` (`%pat $F`) save / Save As refresh hook (`refreshFileNameFields` + `hwp-session.js` delivery & in-place rewrite)
// 3. `파일 ▸ PDF 가져오기…` (`hwp-session.js` `importPdfFromBytes`: magic/size bounds + pure-Rust `pdf -> hwpx` + editor load)
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { stripTypeScriptTypes } from "node:module";
import { readText } from "./test-support/read-text.mjs";
import { createWorkspaceHarness, flushAsyncTurns } from "./webui-dom-harness.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

async function loadTs(rel) {
  const file = path.join(REPO, rel);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "eo-pd477-"));
  const out = path.join(dir, path.basename(rel).replace(/\.ts$/, ".mjs"));
  const resolved = readText(file).replace(/from\s+['"](\.\.?\/[^'"]+\.ts)['"]/g, (_, spec) => `from ${JSON.stringify(pathToFileURL(path.resolve(path.dirname(file), spec)).href)}`);
  fs.writeFileSync(out, stripTypeScriptTypes(resolved));
  return import(pathToFileURL(out).href);
}

async function loadEngine() {
  globalThis.measureTextWidth = (_font, text) => text.length * 10;
  const mod = await import(pathToFileURL(path.join(REPO, "vendor/hwp2x-core/hwp2x.js")).href);
  mod.initSync({ module: fs.readFileSync(path.join(REPO, "vendor/hwp2x-core/hwp2x_bg.wasm")) });
  return mod;
}

function makeDoc(engine, texts) {
  const doc = engine.HwpDocument.createBlank();
  texts.forEach((text, i) => {
    doc.executeCommandJson(JSON.stringify({ InsertText: { section: 0, paragraph: i, char_offset: 0, text } }));
    if (i + 1 < texts.length) {
      doc.executeCommandJson(JSON.stringify({ SplitParagraph: { section: 0, paragraph: i, char_offset: [...text].length } }));
    }
  });
  return doc;
}

test("setColumnDefAt updates only the caret's column definition across HWP and HWPX roundtrip and refuses invalid args", async () => {
  const engine = await loadEngine();
  const doc = makeDoc(engine, ["첫 구역 한 단 본문", "둘째 단 정의 시작", "둘째 단 정의 이어짐"]);
  const brk = JSON.parse(doc.insertColumnDefBreak(0, 1, 0));
  assert.equal(brk.ok, true);
  assert.equal(brk.para, 1);

  // Set caret at paragraph 2 (governed by paragraph 1's ColumnDef) to 3 columns, 배분(1), 6mm(1701 HU).
  const setRes = JSON.parse(doc.setColumnDefAt(0, 2, 3, 1, true, 1701));
  assert.equal(setRes.ok, true);
  assert.equal(setRes.defPara, 1);

  const def0 = JSON.parse(doc.getColumnDefAt(0, 0));
  const def2 = JSON.parse(doc.getColumnDefAt(0, 2));
  assert.equal(def0.columnCount, 1, "first column definition remains 1 column");
  assert.equal(def2.columnCount, 3, "second column definition updated to 3 columns");
  assert.equal(def2.columnType, 1);
  assert.equal(def2.spacing, 1701);

  // Hostile arguments fail closed without modifying the document.
  assert.throws(() => doc.setColumnDefAt(0, 2, 0, 0, true, 2268));
  assert.throws(() => doc.setColumnDefAt(0, 2, 9, 0, true, 2268));
  assert.throws(() => doc.setColumnDefAt(0, 2, 2, 3, true, 2268));
  assert.throws(() => doc.setColumnDefAt(0, 2, 2, 0, true, -10));
  assert.throws(() => doc.setColumnDefAt(0, 99, 2, 0, true, 2268));
  assert.throws(() => doc.getColumnDefAt(9, 0));
  assert.equal(JSON.parse(doc.getColumnDefAt(0, 2)).columnCount, 3);

  // Roundtrip HWPX preserves column definitions, and HWP 5.0 OLE2 reopens cleanly.
  const reopenedHwpx = new engine.HwpDocument(doc.exportHwpx());
  const r0 = JSON.parse(reopenedHwpx.getColumnDefAt(0, 0));
  const r2 = JSON.parse(reopenedHwpx.getColumnDefAt(0, 2));
  assert.equal(r0.columnCount, 1, "hwpx: paragraph 0 stays 1 column");
  assert.equal(r2.columnCount, 3, "hwpx: paragraph 2 keeps 3 columns");
  assert.equal(r2.columnType, 1, "hwpx: paragraph 2 keeps column type");
  reopenedHwpx.free();
  const reopenedHwp = new engine.HwpDocument(doc.exportHwp());
  assert.equal(reopenedHwp.paragraphCount(0), 3, "hwp: paragraphs roundtrip");
  reopenedHwp.free();
  doc.free();
});

test("refreshFileNameFields updates only %pat $F fields and refuses hostile filenames", async () => {
  const engine = await loadEngine();
  const { refreshFileNameFields } = await loadTs("apps/hwp-studio/src/command/date-time-model.ts");
  const doc = makeDoc(engine, ["앞 "]);
  const fnRes = JSON.parse(doc.insertFileNameField(0, 0, 2, false, "초안.hwp"));
  assert.equal(fnRes.ok, true);
  const dtRes = JSON.parse(doc.insertDateField(0, 0, fnRes.charOffset, "yyyy-MM-dd", "2026-01-01"));
  assert.equal(dtRes.ok, true);

  // Adapter matching WasmBridge.doc.getFieldList() + setCodeFieldTexts()
  let currentPathValue = "초안.hwp";
  const adapter = {
    getFieldList: () => JSON.stringify(
      JSON.parse(doc.fieldListJson()).map((code) => (
        code === "%pat"
          ? { fieldType: "path", command: "$F", value: currentPathValue, cellField: false }
          : { fieldType: "date", command: "yyyy-MM-dd", value: "2026-01-01", cellField: false }
      )),
    ),
    setCodeFieldTexts: (pairsJson) => {
      const res = doc.setCodeFieldTexts(pairsJson);
      for (const [idx, val] of JSON.parse(pairsJson)) {
        if (idx === 0) currentPathValue = val;
      }
      return res;
    },
  };

  assert.equal(refreshFileNameFields(adapter, ""), 0);
  assert.equal(refreshFileNameFields(adapter, "bad\u0007.hwp"), 0);
  assert.equal(refreshFileNameFields(adapter, "a".repeat(257)), 0);

  const changed = refreshFileNameFields(adapter, "최종본.hwp");
  assert.equal(changed, 1);
  assert.equal(doc.getTextRange(0, 0, 0, 80), "앞 최종본.hwp2026-01-01", "date field untouched by filename save refresh");

  // Re-running with the same name is a no-op.
  assert.equal(refreshFileNameFields(adapter, "최종본.hwp"), 0);
  doc.free();
});

test("hwp-session save hook refreshes %pat $F on Save As rename and rewrites tracked file once", async () => {
  const h = await createWorkspaceHarness({ search: "?module=HWP&win=w-hwp-pd477" });
  await flushAsyncTurns(6);
  const calls = [];
  const deliveries = [];
  const fakeHost = {
    getStatus: () => "ready",
    isEmbedActive: () => true,
    getCapabilities: () => ["save-protection-v1", "verify-bytes-v1", "refresh-filename-fields-v1"],
    onChange: () => () => {},
    onStatus: () => () => {},
    exportBytes: async () => new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 1, 2, 3, 4]),
    call: async (method, params) => {
      calls.push([method, params]);
      if (method === "getSaveProtection") return { passwordProtected: false, passwordSet: false };
      if (method === "verifyBytes") return { ok: true, pageCount: 1, format: "hwp" };
      if (method === "refreshFileNameFields") {
        return { changed: params.fileName === "새이름.hwp" ? 1 : 0 };
      }
      if (method === "notifySaved") return { ok: true, wasDirty: true };
      return {};
    },
  };
  const session = h.host.__CONSORSOFFICE_CREATE_HWP_SESSION__({
    document: h.document,
    hwpHost: fakeHost,
    env: h.host,
    invokeIpc: async () => ({}),
    getActiveModule: () => "HWP",
    confirm: async () => true,
    activateHwp: async () => {},
    deliverSavedFile: async (base64, baseName, ext, opts) => {
      deliveries.push({ baseName, ext, opts });
      return { ok: true, name: "새이름.hwp", bytes: base64.length };
    },
    canRewriteSavedFile: () => true,
    resolveBaseName: () => "초안",
    getDocumentId: () => "w-hwp-pd477",
    setDocumentName: () => {},
  });

  const result = await session.saveAs("hwp");
  assert.equal(result.ok, true);
  assert.deepEqual(
    calls.filter(([m]) => m === "refreshFileNameFields"),
    [
      ["refreshFileNameFields", { fileName: "초안.hwp" }],
      ["refreshFileNameFields", { fileName: "새이름.hwp" }],
    ],
  );
  assert.deepEqual(
    calls.filter(([m]) => m === "notifySaved"),
    [["notifySaved", { fileName: "새이름.hwp" }]],
  );
  assert.equal(deliveries.length, 2, "initial Save As delivery + one in-place rewrite with updated %pat $F bytes");
  assert.equal(deliveries[1].opts?.inPlace, true);
});

test("hwp-session importPdfFromBytes validates PDF magic/bounds, converts pdf->hwpx, and loads into Hangul editor", async () => {
  const h = await createWorkspaceHarness({ search: "?module=HWP&win=w-hwp-pdf" });
  await flushAsyncTurns(6);
  const loaded = [];
  const ipcCalls = [];
  const fakeHost = {
    getStatus: () => "ready",
    isEmbedActive: () => true,
    whenSettled: async () => "ready",
    getCapabilities: () => ["save-protection-v1", "verify-bytes-v1"],
    onChange: () => () => {},
    onStatus: () => () => {},
    call: async (method, params) => {
      if (method === "loadFile") loaded.push({ fileName: params.fileName, bytes: new Uint8Array(params.data).length });
      return { pageCount: 1 };
    },
  };
  let tabTitle = "";
  const confirmKinds = [];
  let abandoned = 0;
  let changeListener = null;
  fakeHost.onChange = (fn) => {
    changeListener = fn;
    return () => {};
  };
  const session = h.host.__CONSORSOFFICE_CREATE_HWP_SESSION__({
    document: h.document,
    hwpHost: fakeHost,
    env: h.host,
    invokeIpc: async (cmd, payload) => {
      ipcCalls.push([cmd, JSON.parse(payload)]);
      return { convertedBase64: Buffer.from("PK\x03\x04fake-hwpx").toString("base64") };
    },
    getActiveModule: () => "HWP",
    confirm: async (kind) => {
      confirmKinds.push(kind);
      return kind === "replace-unsaved-hwp";
    },
    abandonTrackedOpen: async () => { abandoned += 1; },
    activateHwp: async () => {},
    deliverSavedFile: async () => ({ ok: true, name: "x.hwpx" }),
    resolveBaseName: () => "x",
    getDocumentId: () => "w-hwp-pdf",
    setDocumentName: (n) => { tabTitle = n; },
  });

  // Mark document dirty to verify official `replace-unsaved-hwp` confirm kind is used.
  changeListener?.({ payload: { reason: "dirty_changed", dirty: true } });
  assert.equal(session.isDirty(), true);

  // Hostile inputs fail closed without invoking IPC or loadFile.
  const emptyRes = await session.importPdfFromBytes("empty.pdf", new Uint8Array(0));
  assert.equal(emptyRes.ok, false);
  const badMagic = await session.importPdfFromBytes("spoof.pdf", new TextEncoder().encode("not a pdf"));
  assert.equal(badMagic.ok, false);
  const tooLarge = await session.importPdfFromBytes("huge.pdf", new Uint8Array(10 * 1024 * 1024 + 1));
  assert.equal(tooLarge.ok, false);
  assert.equal(ipcCalls.length, 0);
  assert.equal(loaded.length, 0);

  // Valid PDF asks `replace-unsaved-hwp`, converts pdf -> hwpx, abandons old tracked path, and loads.
  const validPdf = new TextEncoder().encode("%PDF-1.4\n1 0 obj<<>>endobj\n%%EOF\n");
  const okRes = await session.importPdfFromBytes("안내문.pdf", validPdf);
  assert.equal(okRes.ok, true);
  assert.deepEqual(confirmKinds, ["replace-unsaved-hwp"]);
  assert.equal(abandoned, 1, "previously tracked HWPX path must be abandoned after PDF import");
  assert.equal(okRes.name, "안내문.hwpx");
  assert.equal(tabTitle, "안내문.hwpx");
  assert.equal(session.isDirty(), true);
  assert.equal(ipcCalls.length, 1);
  assert.equal(ipcCalls[0][0], "convert_document_format");
  assert.equal(ipcCalls[0][1].sourceFormat, "pdf");
  assert.equal(ipcCalls[0][1].targetFormat, "hwpx");
  assert.deepEqual(loaded, [{ fileName: "안내문.hwpx", bytes: 13 }]);
});

test("hwp-session surfaces Save As %pat $F in-place rewrite failure instead of silently marking clean", async () => {
  const h = await createWorkspaceHarness({ search: "?module=HWP&win=w-hwp-rw-fail" });
  await flushAsyncTurns(6);
  let notifyCount = 0;
  let deliverCalls = 0;
  const fakeHost = {
    getStatus: () => "ready",
    isEmbedActive: () => true,
    getCapabilities: () => ["save-protection-v1", "verify-bytes-v1", "refresh-filename-fields-v1"],
    onChange: () => () => {},
    onStatus: () => () => {},
    exportBytes: async () => new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 1, 2, 3, 4]),
    call: async (method, params) => {
      if (method === "getSaveProtection") return { passwordProtected: false, passwordSet: false };
      if (method === "verifyBytes") return { ok: true, pageCount: 1, format: "hwp" };
      if (method === "refreshFileNameFields") {
        return { changed: (params.fileName === "바뀐이름.hwp" || params.fileName === "닫기이름.hwp") ? 1 : 0 };
      }
      if (method === "notifySaved") {
        notifyCount += 1;
        return { ok: true, wasDirty: true };
      }
      return {};
    },
  };
  const session = h.host.__CONSORSOFFICE_CREATE_HWP_SESSION__({
    document: h.document,
    hwpHost: fakeHost,
    env: h.host,
    invokeIpc: async () => ({}),
    getActiveModule: () => "HWP",
    confirm: async () => true,
    activateHwp: async () => {},
    deliverSavedFile: async (base64, _baseName, _ext, opts) => {
      deliverCalls += 1;
      if (opts?.inPlace) return { ok: false, error: "file locked" };
      return { ok: true, name: "바뀐이름.hwp", bytes: base64.length };
    },
    canRewriteSavedFile: () => true,
    resolveBaseName: () => "초안",
    getDocumentId: () => "w-hwp-rw-fail",
    setDocumentName: () => {},
  });

  const res = await session.saveAs("hwp");
  assert.equal(res.ok, false, "rewrite failure must return ok: false so window close confirmation does not close the window");
  assert.equal(deliverCalls, 2);
  assert.match(res.error, /새 파일 이름 반영 재저장에 실패했습니다/);
  assert.match(res.message, /새 파일 이름 반영 재저장에 실패했습니다/);
  assert.equal(notifyCount, 0, "must not mark clean when disk still has the old filename bytes");
  assert.equal(session.isDirty(), true);

  // Window close confirmation save path must also receive ok: false and block closing.
  const closeSave = await session.save({
    format: "hwp",
    inPlace: false,
    closing: true,
    baseName: "초안",
    deliver: async (base64) => ({ ok: true, name: "닫기이름.hwp", bytes: base64.length }),
  });
  assert.equal(closeSave.ok, false, "closing save with %pat $F rewrite failure must fail closed and keep window open");
  assert.equal(session.isDirty(), true);

  // Thrown error during in-place rewrite must still fail closed AND preserve the thrown reason.
  const throwingSession = h.host.__CONSORSOFFICE_CREATE_HWP_SESSION__({
    document: h.document,
    hwpHost: fakeHost,
    env: h.host,
    invokeIpc: async () => ({}),
    getActiveModule: () => "HWP",
    confirm: async () => true,
    activateHwp: async () => {},
    deliverSavedFile: async (base64, _baseName, _ext, opts) => {
      if (opts?.inPlace) throw new Error("디스크 쓰기 거부");
      return { ok: true, name: "바뀐이름.hwp", bytes: base64.length };
    },
    canRewriteSavedFile: () => true,
    resolveBaseName: () => "초안",
    getDocumentId: () => "w-hwp-rw-throw",
    setDocumentName: () => {},
  });
  const thrownRes = await throwingSession.saveAs("hwp");
  assert.equal(thrownRes.ok, false);
  assert.match(thrownRes.error, /디스크 쓰기 거부/, "thrown rewrite error reason must be preserved");
});
