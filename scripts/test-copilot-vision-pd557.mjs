import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { loadUiModule } from "./test-support/load-ui-module.mjs";
import { createWorkspaceHarness, flushAsyncTurns } from "./webui-dom-harness.mjs";
import { createMemoryStorage } from "./test-support/modules.mjs";

// PD-575: 멀티모달 비전 입력 — 모델 비전 판별, 이미지 첨부·슬라이드 SVG·스캔 PDF 쪽 이미지 수집,
// 비전 미지원 모델의 텍스트 폴백과 안내, PDF 쪽 렌더 브리지.

const UI = (name) => fileURLToPath(new URL("../crates/consorsoffice-app/ui/" + name, import.meta.url));
const PNG_B64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9Zf4sAAAAASUVORK5CYII=";
const PNG_BYTES = Buffer.from(PNG_B64, "base64");

function loadVision() {
  const env = {
    btoa: (bin) => Buffer.from(bin, "binary").toString("base64"),
    atob: (b64) => Buffer.from(b64, "base64").toString("binary"),
  };
  loadUiModule(UI("copilot-vision.js"), env);
  return env.__CONSORSOFFICE_COPILOT_VISION__;
}

test("model catalog distinguishes vision models from text-only models", () => {
  const env = {};
  loadUiModule(UI("copilot-catalog.js"), env);
  const { supportsVision, inferVisionSupport } = env.__CONSORSOFFICE_COPILOT_CATALOG__;
  for (const id of ["gpt-4o", "gpt-4.1-mini", "gpt-5", "o3", "claude-sonnet-4-5", "claude-3-5-haiku-latest", "gemini-2.5-flash", "gemini-3-flash-preview", "grok-4", "llava:latest", "qwen2.5-vl:7b", "pixtral-12b", "llama-3.2-11b-vision"]) {
    assert.equal(inferVisionSupport(id), true, id);
  }
  for (const id of ["gpt-3.5-turbo", "o1-mini", "o3-mini", "deepseek-chat", "deepseek-reasoner", "claude-2.1", "gemini-1.0-pro", "gemini-pro", "qwen3:8b", "mistral-7b-instruct", "unknown-model"]) {
    assert.equal(inferVisionSupport(id), false, id);
  }
  assert.equal(supportsVision("deepseek", "deepseek-chat"), false);
  assert.equal(supportsVision("ollama", "llava:13b"), true);
  assert.equal(supportsVision("openai", "gpt-4o", new Map([["openai", [{ id: "gpt-4o", supportsVision: false }]]])), false, "discovered explicit flag overrides heuristic");
});

test("image file validation is fail-closed on extension, magic, size and Base64", async () => {
  const vision = loadVision();
  assert.equal(vision.sniffMediaType(PNG_BYTES), "image/png");
  assert.equal(vision.sniffMediaType(new Uint8Array([0xFF, 0xD8, 0xFF, 0xE0])), "image/jpeg");
  assert.equal(vision.sniffMediaType(new TextEncoder().encode("GIF89a....")), "image/gif");
  assert.equal(vision.sniffMediaType(new TextEncoder().encode("RIFF\x00\x00\x00\x00WEBP")), "image/webp");
  assert.equal(vision.sniffMediaType(new TextEncoder().encode("not an image")), "");

  const ok = await vision.readImageFileBounded({ name: "chart.png", size: PNG_BYTES.length, arrayBuffer: async () => PNG_BYTES });
  assert.equal(ok.ok, true);
  assert.equal(ok.image.mediaType, "image/png");
  assert.equal(ok.image.label, "chart.png");
  assert.equal(ok.image.data, PNG_B64);

  const badExt = await vision.readImageFileBounded({ name: "run.exe", size: 10, arrayBuffer: async () => new Uint8Array([1, 2, 3]) });
  assert.equal(badExt.ok, false);
  const badMagic = await vision.readImageFileBounded({ name: "fake.png", size: 10, arrayBuffer: async () => new Uint8Array([1, 2, 3, 4]) });
  assert.equal(badMagic.ok, false);
  const tooBigInput = await vision.readImageFileBounded({ name: "huge.png", size: 17 * 1024 * 1024, arrayBuffer: async () => PNG_BYTES });
  assert.equal(tooBigInput.ok, false);
  const empty = await vision.readImageFileBounded({ name: "empty.png", size: 0, arrayBuffer: async () => new Uint8Array() });
  assert.equal(empty.ok, false);
  assert.equal(vision.decodedBase64Bytes("not base64!!"), -1);
  assert.equal(vision.imagePayload("image/png", "big", Buffer.alloc(vision.MAX_IMAGE_BYTES + 1).toString("base64")), null);
});

test("slide SVG source includes background, title, body, elements and escapes untrusted text", () => {
  const vision = loadVision();
  const hostileTag = ["scr", "ipt"].join("");
  const built = vision.buildSlideSvg({
    title: `분기 <${hostileTag}> 요약`,
    lower: "매출 증가\n비용 절감",
    layout: "titleAndContent",
    background: { kind: "gradient", from: "FFFFFF", to: "DBEAFE", angleDeg: 135 },
    elements: [
      { id: "el-1", kind: "textbox", x: 40, y: 320, w: 300, h: 80, text: "상자 & 글", fontSizePt: 18, color: "1F2937" },
      { id: "el-2", kind: "shape", x: 420, y: 300, w: 220, h: 120, shapeType: "roundRect", fill: "2563EB", stroke: "1D4ED8", text: "핵심" },
      { id: "el-3", kind: "table", x: 420, y: 120, w: 320, h: 120, headerRow: true, rows: [["구분", "값"], ["매출", "120"]] },
    ],
  }, 2);
  assert.equal(built.width, 1280);
  assert.ok(built.height > 240);
  assert.match(built.xml, /^<svg /);
  assert.match(built.xml, /viewBox="0 0 960 540"/);
  assert.match(built.xml, /linearGradient id="eo-vision-bg"/);
  assert.ok(built.xml.includes(`분기 &lt;${hostileTag}&gt; 요약`), "title text is XML-escaped");
  assert.ok(built.xml.includes("상자 &amp; 글"));
  assert.ok(built.xml.includes("매출"));
  assert.ok(!built.xml.includes(`<${hostileTag}>`), "raw markup never reaches the SVG");
});

test("collectTurnImages caps count/size and reports fallback notices for missing captures", async () => {
  const vision = loadVision();
  const image = (i) => ({ mediaType: "image/png", label: "img" + i, data: PNG_B64 });
  const slideImage = { mediaType: "image/png", label: "슬라이드 1", data: PNG_B64 };
  let slideCalled = 0;
  const plan = await vision.collectTurnImages({
    mod: "SLIDE",
    attached: [image(1), image(2), image(3), image(4)],
    slide: { title: "발표", lower: "본문" },
    captureSlide: async () => { slideCalled += 1; return { ok: true, image: slideImage }; },
  });
  assert.equal(slideCalled, 1);
  assert.equal(plan.images.length, 4, "max 4 images per request");
  assert.equal(plan.dropped, 1);
  assert.match(plan.notice, /최대 4장/);

  let pdfCalled = 0;
  const pdfPlan = await vision.collectTurnImages({
    mod: "PDF",
    pdfScanned: true,
    pdfPage: 3,
    capturePdfPage: async ({ page }) => { pdfCalled += 1; assert.equal(page, 3); return { ok: true, image: { mediaType: "image/jpeg", label: "PDF 3쪽", data: "/9j/4AAQ" } }; },
  });
  assert.equal(pdfCalled, 1);
  assert.equal(pdfPlan.images.length, 1);
  assert.equal(pdfPlan.images[0].label, "PDF 3쪽");

  const failed = await vision.collectTurnImages({
    mod: "PDF",
    pdfScanned: true,
    pdfPage: 2,
    capturePdfPage: async () => ({ ok: false, error: "PDF 쪽 이미지를 만들 수 없어 텍스트로만 전달했습니다." }),
  });
  assert.equal(failed.images.length, 0);
  assert.match(failed.notice, /텍스트로만/);

  let notCalled = 0;
  const notScanned = await vision.collectTurnImages({
    mod: "PDF",
    pdfScanned: false,
    capturePdfPage: async () => { notCalled += 1; return { ok: true, image: slideImage }; },
  });
  assert.equal(notCalled, 0);
  assert.equal(notScanned.images.length, 0);
  assert.equal(notScanned.notice, "");
});

test("scanned PDF detection reads the active page only", () => {
  const env = {};
  loadUiModule(UI("copilot-vision.js"), env);
  const vision = env.__CONSORSOFFICE_COPILOT_VISION__;
  assert.equal(vision.isScannedPdfText("   \n "), true);
  assert.equal(vision.isScannedPdfText(" 12 "), true);
  assert.equal(vision.isScannedPdfText("제1조 목적 이 계약은..."), false);
  env.__CONSORSOFFICE_MODULE_FIND_HOOKS__ = {
    getPdfCurrentPage: () => 2,
    getPdfPages: () => [{ page: 1, text: "본문" }, { page: 2, text: "" }],
  };
  const document = { getElementById: () => ({ dataset: { activePage: "2" } }) };
  assert.deepEqual(vision.activePdfPageInfo(document, "[1쪽] 본문\n\n[2쪽]"), { page: 2, scanned: true });
  env.__CONSORSOFFICE_MODULE_FIND_HOOKS__ = {};
  assert.deepEqual(vision.activePdfPageInfo(document, "[1쪽] 본문\n\n[2쪽] 계약 조항"), { page: 2, scanned: false });
  assert.deepEqual(vision.activePdfPageInfo(document, "[1쪽] 본문\n\n[2쪽] "), { page: 2, scanned: true });
});


test("planTurnImages adds the current slide and scanned PDF page only for vision models", async () => {
  const env = {
    btoa: (bin) => Buffer.from(bin, "binary").toString("base64"),
    atob: (b64) => Buffer.from(b64, "base64").toString("binary"),
  };
  loadUiModule(UI("copilot-catalog.js"), env);
  loadUiModule(UI("copilot-vision.js"), env);
  const vision = env.__CONSORSOFFICE_COPILOT_VISION__;
  const deck = [{ title: "현재 슬라이드", lower: "본문", aspect: "16:9", orientation: "landscape" }];
  const capture = async () => ({ ok: true, image: { mediaType: "image/png", label: "슬라이드 1", data: PNG_B64, bytes: PNG_BYTES.length } });
  const slidePlan = await vision.planTurnImages({ mod: "SLIDE", slideDeckState: deck, slideIndex: 0, provider: { kind: "ollama", model: "llava:latest" }, captureSlide: capture });
  assert.equal(slidePlan.images.length, 1);
  assert.equal(slidePlan.images[0].label, "슬라이드 1");
  const fallback = await vision.planTurnImages({ mod: "SLIDE", slideDeckState: deck, slideIndex: 0, provider: { kind: "ollama", model: "qwen3:8b" }, captureSlide: capture });
  assert.equal(fallback.images.length, 0);
  assert.match(fallback.notice, /지원하지 않아 텍스트로만/);
  env.__CONSORSOFFICE_MODULE_FIND_HOOKS__ = { getPdfCurrentPage: () => 1, getPdfPages: () => [{ page: 1, text: "" }] };
  let pdfCalls = 0;
  const pdfPlan = await vision.planTurnImages({
    mod: "PDF",
    document: { getElementById: () => ({ dataset: { activePage: "1" } }) },
    provider: { kind: "openai", model: "gpt-4o" },
    capturePdfPage: async () => { pdfCalls += 1; return { ok: true, image: { mediaType: "image/jpeg", label: "PDF 1쪽", data: "/9j/4AAQ", bytes: 4 } }; },
  });
  assert.equal(pdfCalls, 1);
  assert.equal(pdfPlan.images.length, 1);
  assert.equal(pdfPlan.images[0].label, "PDF 1쪽");
});

test("desktop bridge renders a PDF page through the shell command without paths", async () => {
  const calls = [];
  const env = {
    __CONSORSOFFICE_SHELL_TOKEN__: "token",
    __TAURI_INTERNALS__: { invoke: async (command, args, options) => { calls.push({ command, args, options }); return { mime: "image/jpeg", base64: "/9j/4AAQ", page: 2 }; } },
  };
  loadUiModule(UI("desktop-bridge.js"), env);
  const { pdfEdit } = env.__CONSORSOFFICE_DESKTOP_BRIDGE__;
  const res = await pdfEdit.renderPage(2);
  assert.deepEqual(res, { mime: "image/jpeg", base64: "/9j/4AAQ", page: 2 });
  assert.deepEqual(calls.map((c) => [c.command, c.args]), [["pdf_edit_render_page", { page: 2 }]]);
  assert.equal(calls[0].options.headers["x-consorsoffice-shell"], "token");
  env.__TAURI_INTERNALS__.invoke = async () => ({ mime: "image/png" });
  await assert.rejects(pdfEdit.renderPage(1), /PDF 쪽 그림을 확인하지 못했습니다/);
});

const PREFS_KEY = "consorsoffice.copilot.prefs.v1";
function prefsStorage(model) {
  const storage = createMemoryStorage();
  storage.setItem(PREFS_KEY, JSON.stringify({
    activeProvider: "ollama",
    activeModel: model,
    reasoningEffort: "medium",
    urlsByProvider: { ollama: "http://127.0.0.1:11434/v1" },
    modelsByProvider: { ollama: model },
    fastModelsByProvider: {},
  }));
  return storage;
}

async function openWithModel({ model, module = "DOC" }) {
  const seen = [];
  const testIpc = async (command, payload) => {
    if (command === "run_smart_assistant") {
      const parsed = JSON.parse(payload);
      seen.push(parsed);
      if (parsed.action === "copilot_run") return { status: "ok", mode: parsed.mode, reply: "확인했습니다", updatedInPlace: false, operations: [], locations: [] };
      if (parsed.action === "copilot_cancel") return { status: "ok", cancelled: true };
    }
    const cat = harness.sandbox.__CONSORSOFFICE_RIBBON_CATALOG__;
    const offline = harness.sandbox.__CONSORSOFFICE_CREATE_OFFLINE_RPC__({
      getActiveModule: () => module,
      ribbonCategoryTools: cat.RIBBON_CATEGORY_TOOLS,
      ribbonStyleLabels: cat.RIBBON_STYLE_LABELS,
      contextualToolBadges: cat.CONTEXTUAL_TOOL_BADGES,
      moduleSpecs: cat.MODULE_SPECS,
      localRibbonState: cat.createDefaultRibbonState(),
    });
    return offline[command](payload);
  };
  const harness = await createWorkspaceHarness({
    search: `?module=${module}&win=w-vision-${model.replace(/[^a-z0-9]/gi, "-")}-${module}`,
    localStorage: prefsStorage(model),
    testIpc,
  });
  await flushAsyncTurns(12);
  harness.userClick(harness.document.getElementById("btn-copilot-toggle"));
  await flushAsyncTurns(4);
  return { ...harness, seen };
}

async function attachPng(harness) {
  const { document } = harness;
  const input = document.getElementById("copilot-input");
  input.value = "@파일";
  input.selectionStart = 3;
  input.dispatchEvent({ type: "input", target: input });
  await flushAsyncTurns(4);
  const option = document.querySelector('#copilot-mention-menu [data-mention-opt="ctx:file"]');
  assert.ok(option, "파일 첨부 option is offered");
  harness.userClick(option);
  await flushAsyncTurns(2);
  const picker = Array.from(document.querySelectorAll("input")).find((el) => el.getAttribute?.("aria-label") === "문맥 파일 첨부");
  assert.ok(picker, "file picker exists");
  const file = { name: "chart.png", size: PNG_BYTES.length, arrayBuffer: async () => PNG_BYTES };
  picker.files = [file];
  picker.dispatchEvent({ type: "change", target: picker });
  await flushAsyncTurns(10);
  return picker;
}

test("attached image reaches a vision model request and is dropped with a notice for text-only models", async () => {
  const vision = await openWithModel({ model: "llava:latest" });
  assert.match(vision.document.getElementById("copilot-model-btn-text").textContent, /llava/);
  await attachPng(vision);
  const chip = vision.document.querySelector("#copilot-mention-row .eo-copilot-mention-chip--image");
  assert.ok(chip, "image attachment chip is rendered");
  const input = vision.document.getElementById("copilot-input");
  input.value = "이 이미지를 설명해 주세요";
  input.dispatchEvent({ type: "input", target: input });
  vision.userClick(vision.document.getElementById("btn-copilot-send"));
  await flushAsyncTurns(18);
  const runs = vision.seen.filter((r) => r.action === "copilot_run");
  assert.equal(runs.length, 1);
  assert.equal(runs[0].images.length, 1);
  assert.equal(runs[0].images[0].mediaType, "image/png");
  assert.equal(runs[0].images[0].data, PNG_B64);
  assert.equal(runs[0].images[0].label, "chart.png");
  assert.ok(vision.document.getElementById("copilot-mention-row").hidden, "chip row clears after send");

  const plain = await openWithModel({ model: "qwen3:8b" });
  await attachPng(plain);
  const input2 = plain.document.getElementById("copilot-input");
  input2.value = "이 이미지를 설명해 주세요";
  input2.dispatchEvent({ type: "input", target: input2 });
  plain.userClick(plain.document.getElementById("btn-copilot-send"));
  await flushAsyncTurns(18);
  const plainRuns = plain.seen.filter((r) => r.action === "copilot_run");
  assert.equal(plainRuns.length, 1);
  assert.equal(plainRuns[0].images, undefined, "non-vision model gets the text-only request");
  const noticeEl = plain.document.getElementById("copilot-vision-notice");
  assert.equal(noticeEl.hidden, false, "fallback notice is visible in the composer");
  assert.match(noticeEl.textContent, /이미지 입력을 지원하지 않아 텍스트로만 전달했습니다/);
  assert.match(plain.document.getElementById("status-command-feedback").textContent, /이미지 없이 텍스트로만 전달했습니다/);
});
