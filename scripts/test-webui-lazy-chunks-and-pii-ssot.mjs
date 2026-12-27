import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { checkAllChunks, UI_CHUNKS } from "./build-ui-chunks.mjs";
import { stripCommentsAndStrings } from "./sort-comparator-rule.mjs";
import { createWorkspaceHarness, flushAsyncTurns } from "./webui-dom-harness.mjs";
import { switchModule } from "./test-support/modules.mjs";
import { loadUiModule } from "./test-support/load-ui-module.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const UI_DIR = path.join(REPO, "crates/consorsoffice-app/ui");
const readRel = (rel) => fs.readFileSync(path.join(REPO, rel), "utf8");

test("index.html eliminates eager BASE/BOARD and pii-local-scan scripts and reduces script count deterministically", () => {
  const html = readRel("crates/consorsoffice-app/ui/index.html");
  const scripts = [...html.matchAll(/<script\b[^>]*src="\.\/([^"]+)"/g)].map((m) => m[1]);

  // Baseline before Phase 3 was 463 <script> tags.
  assert.ok(scripts.length <= 160, `expected <=160 script tags after chunking, got ${scripts.length}`);
  assert.ok(scripts.includes("core-registry.js"), "core-registry.js is loaded eagerly");
  assert.ok(scripts.includes("base-board-host.js"), "base-board-host.js lazy facade is loaded eagerly");
  assert.ok(scripts.includes("chunks/doc-core.bundle.js"), "doc-core eager chunk is loaded");
  assert.ok(scripts.includes("chunks/slide.bundle.js"), "slide eager chunk is loaded");
  assert.ok(scripts.includes("chunks/sheet-workbench.bundle.js"), "sheet-workbench eager chunk is loaded");
  assert.ok(scripts.includes("chunks/copilot.bundle.js"), "copilot eager chunk is loaded");
  assert.equal(scripts.includes("chunks/base-board.bundle.js"), false, "base-board chunk must NOT be eagerly loaded");
  assert.equal(scripts.includes("pii-local-scan.js"), false, "pii-local-scan.js must NOT be in production index.html");

  const lazyChunk = UI_CHUNKS.find((c) => c.id === "base-board");
  assert.ok(lazyChunk && lazyChunk.lazy === true);
  for (const name of lazyChunk.files) {
    assert.equal(scripts.includes(name), false, `index.html must not eagerly load ${name}`);
  }

  // Facade must remain lightweight (< 6 KiB).
  const facadeBytes = fs.statSync(path.join(UI_DIR, "base-board-host.js")).size;
  assert.ok(facadeBytes < 6144, `base-board-host.js must be <6 KiB, got ${facadeBytes} bytes`);

  // Verify exact eager boot payload reduction >= 420 KiB from BASE/BOARD lazy chunk + pii-local-scan removal.
  const manifest = JSON.parse(readRel("crates/consorsoffice-app/ui/chunks/manifest.json"));
  const piiMirrorBytes = fs.statSync(path.join(REPO, "scripts/test-support/pii-local-scan.js")).size;
  const eagerReductionBytes = manifest.totals.lazySourceBytes + piiMirrorBytes;
  assert.ok(
    eagerReductionBytes >= 420 * 1024,
    `expected >=420 KiB eager boot payload reduction, got ${eagerReductionBytes} bytes`
  );
});

test("build-ui-chunks.mjs --check verifies deterministic zero-drift chunks with CSP-safe output", () => {
  assert.deepEqual(checkAllChunks(UI_DIR), []);
  const stdout = execFileSync(process.execPath, [path.join(REPO, "scripts/build-ui-chunks.mjs"), "--check"], {
    cwd: REPO,
    encoding: "utf8",
  });
  assert.match(stdout, /UI chunk check passed/);

  for (const chunk of UI_CHUNKS) {
    const bundleCode = stripCommentsAndStrings(readRel(`crates/consorsoffice-app/ui/${chunk.output}`));
    assert.doesNotMatch(bundleCode, /\beval\s*\(/, `${chunk.output} contains no eval(`);
    assert.doesNotMatch(bundleCode, /\bnew\s+Function\s*\(/, `${chunk.output} contains no new Function(`);
    assert.doesNotMatch(bundleCode, /\.innerHTML\s*=(?!=)/, `${chunk.output} contains no innerHTML sink`);
    assert.doesNotMatch(bundleCode, /\.outerHTML\s*=(?!=)/, `${chunk.output} contains no outerHTML sink`);
    assert.doesNotMatch(bundleCode, /\.insertAdjacentHTML\s*\(/, `${chunk.output} contains no insertAdjacentHTML sink`);
  }
});

test("BASE/BOARD stays unloaded on DOC boot and loads lazily on module switch and package open", async () => {
  const h = await createWorkspaceHarness();
  const bbHost = h.host.__CONSORSOFFICE_BASE_BOARD_HOST__;
  assert.equal(bbHost.isLoaded(), false, "BASE/BOARD must NOT be mounted during DOC boot");
  assert.equal(h.host.__CONSORSOFFICE_LOADED_LAZY_CHUNKS__.has("base-board"), false, "base-board chunk not executed at boot");
  assert.equal(h.host.__CONSORSOFFICE__.isChunkLoaded("base-board"), false, "core-registry marks base-board unloaded");

  // Switching to BASE triggers lazy chunk load cleanly and passes BASE smoke operations.
  switchModule(h.document, "BASE");
  await flushAsyncTurns(10);
  assert.equal(bbHost.isLoaded(), true, "switching to BASE loads base-board chunk");
  assert.equal(h.host.__CONSORSOFFICE_LOADED_LAZY_CHUNKS__.has("base-board"), true);
  assert.equal(h.host.__CONSORSOFFICE__.isChunkLoaded("base-board"), true);

  const baseStudio = bbHost.getBaseStudio();
  assert.ok(baseStudio, "BASE studio mounted");
  const beforeTables = baseStudio.getState().tables.length;
  baseStudio.addTable({ name: "지연적재표" });
  assert.equal(baseStudio.getState().tables.length, beforeTables + 1);

  // Switching to BOARD reuses the loaded chunk and passes BOARD smoke operations.
  switchModule(h.document, "BOARD");
  await flushAsyncTurns(10);
  const boardStudio = bbHost.getBoardStudio();
  assert.ok(boardStudio, "BOARD studio mounted");
  const beforeNodes = boardStudio.getState().nodes.length;
  boardStudio.addNode({ kind: "text", x: 30, y: 40, text: "지연 적재 보드" });
  assert.equal(boardStudio.getState().nodes.length, beforeNodes + 1);
});

test("opening a .eobase package from DOC triggers BASE/BOARD lazy load before decoding", async () => {
  const h = await createWorkspaceHarness();
  assert.equal(h.host.__CONSORSOFFICE_BASE_BOARD_HOST__.isLoaded(), false);
  const pkgModel = {
    version: 1,
    activeTableId: "t1",
    tables: [{ id: "t1", name: "고객", view: "grid", fields: [{ id: "f1", name: "이름", type: "text" }], records: [{ id: "r1", values: { f1: "홍길동" } }] }],
  };
  const bytes = Uint8Array.from(
    Buffer.from(JSON.stringify({ kind: "base", model: JSON.stringify(pkgModel), media: [] }), "utf8")
  );
  const res = await h.host.__CONSORSOFFICE_WORKSPACE_API__.openDocumentFromBytes("고객.eobase", bytes);
  assert.equal(res.ok, true, JSON.stringify(res));
  assert.equal(h.host.__CONSORSOFFICE_BASE_BOARD_HOST__.isLoaded(), true);
  assert.equal(h.host.__CONSORSOFFICE_BASE_BOARD_HOST__.getBaseStudio().getState().tables[0].name, "고객");
});

test("base-board-host browser dynamic <script> loader deduplicates concurrent loads and recovers on error", async () => {
  const appended = [];
  const doc = {
    head: {
      appendChild(el) {
        appended.push(el);
        return el;
      },
    },
    getElementById: () => null,
    querySelector: () => null,
    createElement(tag) {
      const listeners = new Map();
      return {
        tagName: tag.toUpperCase(),
        src: "",
        async: false,
        dataset: {},
        addEventListener(type, fn) {
          listeners.set(type, fn);
        },
        emit(type) {
          listeners.get(type)?.();
        },
      };
    },
  };
  const env = { document: doc, addEventListener() {} };
  loadUiModule(path.join(UI_DIR, "core-registry.js"), env);
  loadUiModule(path.join(UI_DIR, "base-board-host.js"), env);
  const bb = env.__CONSORSOFFICE_BASE_BOARD_HOST__;
  bb.init({ document: doc, env, defer: true, getActiveModule: () => "DOC" });
  assert.equal(bb.isLoaded(), false);

  // First attempt fails -> promise rejects and clears in-flight state for retry.
  const firstFail = bb.ensureLoaded();
  assert.equal(appended.length, 1);
  assert.equal(appended[0].src, "./chunks/base-board.bundle.js");
  appended[0].emit("error");
  await assert.rejects(firstFail, /지연 청크/);
  assert.equal(bb.isLoaded(), false);

  // Concurrent second attempt creates only ONE <script> tag and mounts runtime on load.
  const p1 = bb.ensureLoaded();
  const p2 = bb.ensureLoaded();
  assert.equal(appended.length, 2, "concurrent ensureLoaded calls share one script element");
  env.__CONSORSOFFICE_CREATE_BASE_BOARD_RUNTIME__ = () => ({
    getBaseStudio: () => ({ id: "mock-base" }),
    getBoardStudio: () => ({ id: "mock-board" }),
    captureSnapshotFields: () => ({ baseState: null, boardState: null }),
  });
  appended[1].emit("load");
  await Promise.all([p1, p2]);
  assert.equal(bb.isLoaded(), true);
  assert.equal(bb.getBaseStudio().id, "mock-base");
});

test("PII SSOT removes pii-local-scan.js from prod ui/, routes DocScrubPii through Rust scrub_pii IPC, and fails closed without IPC", async () => {
  assert.equal(fs.existsSync(path.join(UI_DIR, "pii-local-scan.js")), false, "pii-local-scan.js removed from ui/");
  assert.equal(fs.existsSync(path.join(REPO, "scripts/test-support/pii-local-scan.js")), true, "pii-local-scan.js lives in test-support");

  const piiRs = readRel("crates/consorsoffice-app/src/pii_identifiers.rs");
  assert.doesNotMatch(piiRs, /ui\/sheet-utils\.js/, "stale comment in pii_identifiers.rs is fixed");
  assert.match(piiRs, /scripts\/test-support\/pii-local-scan\.js/);

  // sheet-utils.localScrubPii fails closed when test-support mirror is absent (production env).
  const prodEnv = { document: {} };
  loadUiModule(path.join(UI_DIR, "core-registry.js"), prodEnv);
  loadUiModule(path.join(UI_DIR, "sheet-utils.js"), prodEnv);
  assert.throws(() => prodEnv.__CONSORSOFFICE_SHEET_UTILS__.localScrubPii("010-1234-5678"), /scrub_pii IPC/);

  // pii-dom-scrubber.js has no duplicate localScrubPii fallback and fails closed on scrubViaIpc without IPC.
  const domScrubberSrc = readRel("crates/consorsoffice-app/ui/pii-dom-scrubber.js");
  assert.doesNotMatch(domScrubberSrc, /\blocalScrubPii\b/, "pii-dom-scrubber.js no longer calls duplicate JS PII scanner");
  loadUiModule(path.join(UI_DIR, "pii-dom-scrubber.js"), prodEnv);
  const scrubber = prodEnv.__CONSORSOFFICE_CREATE_PII_SCRUBBER__({ document: {} });
  await assert.rejects(() => scrubber.scrubViaIpc("010-1234-5678"), /scrub_pii IPC/);

  // copilot-doc-html.js routes DocScrubPii through invokeIpc("scrub_pii") (Rust SSOT).
  loadUiModule(path.join(UI_DIR, "copilot-doc-html.js"), prodEnv);
  const docHtml = prodEnv.__CONSORSOFFICE_COPILOT_DOC_HTML__;
  const calls = [];
  const ipcMock = async (cmd, payload) => {
    calls.push({ cmd, payload });
    const parsed = JSON.parse(payload);
    assert.deepEqual(parsed.texts, ["연락처 010-1234-5678", "일반 문장"]);
    return {
      results: [
        { scrubbedText: "연락처 010-****-****", totalMasked: 1 },
        { scrubbedText: "일반 문장", totalMasked: 0 },
      ],
      totalMasked: 1,
      count: 2,
    };
  };
  const fakeEditor = { childNodes: [], children: [] };
  const makePara = (txt) => {
    const tn = { nodeType: 3, data: txt };
    const p = {
      nodeType: 1,
      tagName: "P",
      parentElement: fakeEditor,
      childNodes: [tn],
      get textContent() {
        return tn.data;
      },
    };
    fakeEditor.childNodes.push(p);
    fakeEditor.children.push(p);
    return p;
  };
  const p1 = makePara("연락처 010-1234-5678");
  const p2 = makePara("일반 문장");
  const locations = [];
  const ok = await docHtml.scrubDocPiiInEditor(fakeEditor, null, locations, { invokeIpc: ipcMock });
  assert.equal(ok, true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].cmd, "scrub_pii");
  assert.equal(p1.textContent, "연락처 010-****-****");
  assert.equal(p2.textContent, "일반 문장");
  assert.deepEqual(locations, [{ module: "DOC", label: "문단 1", paragraphIndex: 0 }]);

  // Fail-closed when neither IPC nor fallback function is available.
  assert.throws(() => docHtml.scrubDocPiiInEditor(fakeEditor, null, []), /scrub_pii IPC/);
});

test("core-registry.js consolidates domain modules under host.__CONSORSOFFICE__ with legacy bridge and prototype guard", async () => {
  const env = {};
  loadUiModule(path.join(UI_DIR, "core-registry.js"), env);
  const reg = env.__CONSORSOFFICE__;
  assert.equal(reg.version, 1);
  assert.equal(env.__CONSORSOFFICE_CORE_REGISTRY__, reg);

  const sampleApi = { ping: () => "pong" };
  reg.registerModule("demo", "sample", sampleApi, "__CONSORSOFFICE_DEMO_SAMPLE__");
  assert.equal(reg.getModule("demo", "sample"), sampleApi);
  assert.equal(reg.domains.demo.sample, sampleApi);
  assert.equal(env.__CONSORSOFFICE_DEMO_SAMPLE__, sampleApi);

  // Writing through legacy global updates canonical registry slot cleanly.
  const replacement = { ping: () => "updated" };
  env.__CONSORSOFFICE_DEMO_SAMPLE__ = replacement;
  assert.equal(reg.getModule("demo", "sample"), replacement);

  // Prototype pollution keys are rejected fail-closed.
  assert.throws(() => reg.registerModule("__proto__", "x", {}), /Invalid domain/);
  assert.throws(() => reg.registerModule("demo", "constructor", {}), /Invalid module/);
  assert.throws(() => reg.registerModule("demo", "ok", {}, "prototype"), /Invalid legacyGlobalKey/);

  // Full workspace harness loads eager chunks into core-registry automatically.
  const h = await createWorkspaceHarness();
  const wsReg = h.host.__CONSORSOFFICE__;
  assert.equal(wsReg.isChunkLoaded("doc-core"), true);
  assert.equal(wsReg.isChunkLoaded("slide"), true);
  assert.equal(wsReg.isChunkLoaded("sheet-workbench"), true);
  assert.equal(wsReg.isChunkLoaded("copilot"), true);
  assert.equal(wsReg.isChunkLoaded("base-board"), false);
  const stats = wsReg.stats();
  assert.ok(stats.moduleCount >= 100, `expected >=100 consolidated modules, got ${stats.moduleCount}`);
  assert.ok(stats.legacyBridgeCount >= 100, `expected >=100 legacy bridges, got ${stats.legacyBridgeCount}`);
});
