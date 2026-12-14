// Unit and Fail-Closed boundary tests for Copilot clip capture (`scripts/site-media/copilot-bridge.mjs` and `scripts/capture-site-media.mjs`).
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { CLIPS, computeClipSpan } from "./site-media/clips.mjs";
import { CROP_DETECT_FILTER, detectRecordingCrop, parseDetectedCrop } from "./site-media/encode.mjs";
import { pointerMarker } from "./site-media/lib.mjs";
import {
  BASE_TURN_RESPONSE_FORMAT,
  BOARD_TURN_RESPONSE_FORMAT,
  DEFAULT_GEMINI_MODEL,
  DOC_TURN_RESPONSE_FORMAT,
  MAX_BRIDGE_REQUEST_BYTES,
  MAX_BRIDGE_RESPONSE_BYTES,
  SHEET_TURN_RESPONSE_FORMAT,
  SLIDE_TURN_RESPONSE_FORMAT,
  defaultReasoningEffortForModel,
  hasCopilotCredentials,
  readDotEnvValue,
  resolveCopilotConnection,
  responseFormatForChatRequest,
  startCopilotModelSession,
  startGeminiLoopbackBridge,
  validateLoopbackBaseUrl,
} from "./site-media/copilot-bridge.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function withTempDir(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "eo-copilot-bridge-test-"));
  return Promise.resolve()
    .then(() => fn(dir))
    .finally(() => fs.rmSync(dir, { recursive: true, force: true }));
}

test("resolveCopilotConnection fails closed when no key or local endpoint exists", async () => {
  await withTempDir(async (dir) => {
    assert.equal(resolveCopilotConnection({ env: {}, repoRoot: dir }), null);
    assert.equal(hasCopilotCredentials({ env: {}, repoRoot: dir }), false);
    await assert.rejects(
      () => startCopilotModelSession({ env: {}, repoRoot: dir }),
      /GEMINI_API_KEY/,
    );
  });
});

test("resolveCopilotConnection respects env key priority and model override", async () => {
  await withTempDir(async (dir) => {
    const first = resolveCopilotConnection({
      env: { GEMINI_API_KEY: "k-gemini", GOOGLE_API_KEY: "k-google", GOOGLE_AI_API_KEY: "k-ai", EO_GEMINI_MODEL: "gemini-2.5-pro" },
      repoRoot: dir,
    });
    assert.equal(first.mode, "gemini");
    assert.equal(first.apiKey, "k-gemini");
    assert.equal(first.keySource, "env:GEMINI_API_KEY");
    assert.equal(first.model, "gemini-2.5-pro");

    const fallback = resolveCopilotConnection({
      env: { GOOGLE_AI_API_KEY: "k-ai-only" },
      repoRoot: dir,
    });
    assert.equal(fallback.apiKey, "k-ai-only");
    assert.equal(fallback.keySource, "env:GOOGLE_AI_API_KEY");
    assert.equal(fallback.model, DEFAULT_GEMINI_MODEL);
  });
});

test("readDotEnvValue and resolveCopilotConnection parse quoted keys from repo .env without mutating process.env", async () => {
  await withTempDir(async (dir) => {
    const envFile = path.join(dir, ".env");
    fs.writeFileSync(
      envFile,
      [
        "# comment",
        "OTHER_KEY=ignored",
        'export GOOGLE_API_KEY="from-dotenv-key"',
        "GOOGLE_AI_API_KEY='secondary-key'",
      ].join("\n"),
      "utf8",
    );
    const parsed = readDotEnvValue(envFile, ["GEMINI_API_KEY", "GOOGLE_API_KEY", "GOOGLE_AI_API_KEY"]);
    assert.deepEqual(parsed, { name: "GOOGLE_API_KEY", value: "from-dotenv-key" });

    const conn = resolveCopilotConnection({ env: {}, repoRoot: dir });
    assert.equal(conn.mode, "gemini");
    assert.equal(conn.apiKey, "from-dotenv-key");
    assert.equal(conn.keySource, ".env:GOOGLE_API_KEY");
    assert.equal(process.env.GOOGLE_API_KEY, undefined);
  });
});

test("validateLoopbackBaseUrl and local mode allow loopback HTTP and reject SSRF targets", async () => {
  assert.equal(validateLoopbackBaseUrl("http://127.0.0.1:11434/v1/"), "http://127.0.0.1:11434/v1");
  assert.equal(validateLoopbackBaseUrl("http://[::1]:1234/v1"), "http://[::1]:1234/v1");

  for (const bad of [
    "",
    "https://127.0.0.1:11434/v1",
    "http://localhost:11434/v1",
    "http://169.254.169.254/latest/meta-data",
    "https://api.openai.com/v1",
    "http://127.0.0.1:0/v1",
    "http://127.0.0.1:70000/v1",
    "http://127.0.0.1:11434/v1?x=1",
  ]) {
    assert.throws(() => validateLoopbackBaseUrl(bad), `rejected ${bad}`);
  }

  await withTempDir(async (dir) => {
    assert.throws(
      () => resolveCopilotConnection({ env: { EO_COPILOT_BASE_URL: "http://127.0.0.1:11434/v1" }, repoRoot: dir }),
      /EO_COPILOT_MODEL/,
    );
    const local = resolveCopilotConnection({
      env: { EO_COPILOT_BASE_URL: "http://127.0.0.1:11434/v1", EO_COPILOT_MODEL: "qwen2.5:7b" },
      repoRoot: dir,
    });
    assert.deepEqual(local, { mode: "local", baseUrl: "http://127.0.0.1:11434/v1", model: "qwen2.5:7b" });
  });
});

test("startGeminiLoopbackBridge serves models, forwards chat completions, enforces bounds, and redacts secrets", async () => {
  const seen = [];
  const SECRET = "test-secret-api-key-98765";
  let upstreamMode = "ok";

  const bridge = await startGeminiLoopbackBridge({
    apiKey: SECRET,
    model: "gemini-2.5-flash",
    upstreamBaseUrl: "https://upstream.example.invalid/v1beta/openai",
    fetchImpl: async (url, init) => {
      seen.push({ url, method: init.method, headers: init.headers, body: JSON.parse(init.body) });
      if (upstreamMode === "leak") {
        return new Response(JSON.stringify({ error: { message: `bad key ${SECRET}` } }), { status: 401 });
      }
      if (upstreamMode === "oversized") {
        return new Response("x".repeat(MAX_BRIDGE_RESPONSE_BYTES + 16), { status: 200 });
      }
      return new Response(
        JSON.stringify({
          id: "chatcmpl-1",
          choices: [{ index: 0, message: { role: "assistant", content: '{"reply":"완료","operations":[]}' } }],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    },
  });

  try {
    assert.match(bridge.baseUrl, /^http:\/\/127\.0\.0\.1:\d+\/v1$/);

    // 1. GET /v1/models
    const modelsRes = await fetch(`${bridge.baseUrl}/models`);
    assert.equal(modelsRes.status, 200);
    const modelsJson = await modelsRes.json();
    assert.equal(modelsJson.data[0].id, "gemini-2.5-flash");

    // 2. POST /v1/chat/completions forces configured model and stream=false
    const chatRes = await fetch(`${bridge.baseUrl}/chat/completions`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model: "other-model", stream: true, messages: [{ role: "user", content: "hi" }] }),
    });
    assert.equal(chatRes.status, 200);
    const chatJson = await chatRes.json();
    assert.equal(chatJson.choices[0].message.content, '{"reply":"완료","operations":[]}');
    assert.equal(seen.length, 1);
    assert.equal(seen[0].url, "https://upstream.example.invalid/v1beta/openai/chat/completions");
    assert.equal(seen[0].headers.Authorization, `Bearer ${SECRET}`);
    assert.equal(seen[0].body.model, "gemini-2.5-flash");
    assert.equal(seen[0].body.stream, false);
    assert.equal(seen[0].body.reasoning_effort, "none");
    assert.equal(seen[0].body.response_format, undefined);

    // 2b. SHEET edit prompt attaches ConsorsOffice's structured SHEET schema unless caller already specified response_format/tools
    const sheetRes = await fetch(`${bridge.baseUrl}/chat/completions`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        messages: [
          { role: "system", content: "당신은 ConsorsOffice AI 코파일럿입니다. 편집 모드(SHEET)입니다." },
          { role: "user", content: "6행에 합계 추가" },
        ],
      }),
    });
    assert.equal(sheetRes.status, 200);
    assert.deepEqual(seen[1].body.response_format, SHEET_TURN_RESPONSE_FORMAT);

    const customFmt = { type: "json_object" };
    const sheetCustomRes = await fetch(`${bridge.baseUrl}/chat/completions`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        response_format: customFmt,
        messages: [
          { role: "system", content: "편집 모드(SHEET)입니다." },
          { role: "user", content: "hi" },
        ],
      }),
    });
    assert.equal(sheetCustomRes.status, 200);
    assert.deepEqual(seen[2].body.response_format, customFmt);

    // 3. Invalid JSON -> 400
    const badJson = await fetch(`${bridge.baseUrl}/chat/completions`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{not-json",
    });
    assert.equal(badJson.status, 400);

    // 4. Unsupported route -> 404
    const notFound = await fetch(`${bridge.baseUrl}/unknown`);
    assert.equal(notFound.status, 404);

    // 5. Secret redaction on upstream error
    upstreamMode = "leak";
    const errRes = await fetch(`${bridge.baseUrl}/chat/completions`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ messages: [] }),
    });
    assert.equal(errRes.status, 401);
    const errText = await errRes.text();
    assert.ok(!errText.includes(SECRET), "secret must never appear in error output");
    assert.match(errText, /\[REDACTED\]/);

    // 6. Oversized upstream response -> 502 Fail-Closed
    upstreamMode = "oversized";
    const bigReply = await fetch(`${bridge.baseUrl}/chat/completions`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ messages: [] }),
    });
    assert.equal(bigReply.status, 502);

    // 7. Oversized request body -> 413 Fail-Closed (or connection reset on destroy)
    upstreamMode = "ok";
    const huge = JSON.stringify({ pad: "a".repeat(MAX_BRIDGE_REQUEST_BYTES + 64) });
    try {
      const bigReq = await fetch(`${bridge.baseUrl}/chat/completions`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: huge,
      });
      assert.equal(bigReq.status, 413);
    } catch (err) {
      assert.ok(err, "oversized request rejected by socket destroy");
    }
  } finally {
    await bridge.stop();
  }
});

test("parseDetectedCrop accepts valid full or right/bottom padded crops and ignores collapsed or shifted crops", () => {
  assert.equal(parseDetectedCrop("[Parsed_cropdetect_0] crop=1280:800:0:0"), "crop=1280:800:0:0");
  assert.equal(parseDetectedCrop("[Parsed_cropdetect_0] crop=1254:784:0:0"), "crop=1254:784:0:0");
  assert.equal(parseDetectedCrop("[Parsed_cropdetect_0] crop=640:400:0:0"), null);
  assert.equal(parseDetectedCrop("[Parsed_cropdetect_0] crop=1252:782:10:0"), null);
  assert.equal(parseDetectedCrop(""), null);
});

test("readDotEnvValue strips unquoted inline comments while preserving # inside quotes", async () => {
  await withTempDir(async (dir) => {
    const unquoted = path.join(dir, ".env");
    fs.writeFileSync(unquoted, "GEMINI_API_KEY=plain-key-123 # personal comment\n", "utf8");
    assert.deepEqual(readDotEnvValue(unquoted, ["GEMINI_API_KEY"]), { name: "GEMINI_API_KEY", value: "plain-key-123" });

    const quoted = path.join(dir, ".env.quoted");
    fs.writeFileSync(quoted, 'GEMINI_API_KEY="key#with#hash" # trailing comment\n', "utf8");
    assert.deepEqual(readDotEnvValue(quoted, ["GEMINI_API_KEY"]), { name: "GEMINI_API_KEY", value: "key#with#hash" });
  });
});

test("hasCopilotCredentials fails closed on misconfigured EO_COPILOT_BASE_URL instead of silently skipping", async () => {
  await withTempDir(async (dir) => {
    assert.throws(
      () => hasCopilotCredentials({ env: { EO_COPILOT_BASE_URL: "http://127.0.0.1:11434/v1" }, repoRoot: dir }),
      /EO_COPILOT_MODEL/,
    );
    assert.throws(
      () => hasCopilotCredentials({ env: { EO_COPILOT_BASE_URL: "https://example.com/v1", EO_COPILOT_MODEL: "m" }, repoRoot: dir }),
      /loopback HTTP/,
    );
  });
});

test("defaultReasoningEffortForModel chooses minimal/none thinking defaults for supported Flash models", () => {
  assert.equal(defaultReasoningEffortForModel("gemini-2.5-flash"), "none");
  assert.equal(defaultReasoningEffortForModel("gemini-2.5-flash-lite"), "none");
  assert.equal(defaultReasoningEffortForModel("gemini-2.5-pro"), "");
  assert.equal(defaultReasoningEffortForModel("gemini-3-flash-preview"), "minimal");
  assert.equal(defaultReasoningEffortForModel("gemini-3.1-flash-lite"), "minimal");
  assert.equal(defaultReasoningEffortForModel("gemini-4-hydrogen"), "");
  assert.equal(defaultReasoningEffortForModel("gemini-4-hydrogen", "low"), "low");
  assert.throws(() => defaultReasoningEffortForModel("gemini-2.5-flash", "invalid-effort"), /EO_GEMINI_REASONING_EFFORT/);
});

test("startGeminiLoopbackBridge aborts oversized streams incrementally, enforces body timeout, and wraps non-JSON errors", async () => {
  const SECRET = "stream-secret-55555";
  let mode = "stream-oversized";
  let chunksPulled = 0;

  const bridge = await startGeminiLoopbackBridge({
    apiKey: SECRET,
    model: "gemini-2.5-flash",
    timeoutMs: 120,
    upstreamBaseUrl: "https://upstream.example.invalid/v1beta/openai",
    fetchImpl: async (_url, init) => {
      if (mode === "stream-oversized") {
        const chunk = new Uint8Array(64 * 1024).fill(65);
        const stream = new ReadableStream({
          pull(controller) {
            chunksPulled += 1;
            controller.enqueue(chunk);
          },
        });
        return new Response(stream, { status: 200 });
      }
      if (mode === "stalled-body") {
        const stream = new ReadableStream({
          start() {},
        });
        init.signal?.addEventListener("abort", () => {});
        return new Response(stream, { status: 200 });
      }
      if (mode === "html-error") {
        return new Response(`<html>Bad Gateway ${SECRET}</html>`, { status: 503, headers: { "Content-Type": "text/html" } });
      }
      return new Response("{}", { status: 200 });
    },
  });

  try {
    // 1. Streaming oversized body stops immediately after crossing MAX_BRIDGE_RESPONSE_BYTES
    const bigRes = await fetch(`${bridge.baseUrl}/chat/completions`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ messages: [] }),
    });
    assert.equal(bigRes.status, 502);
    assert.ok(chunksPulled <= Math.ceil(MAX_BRIDGE_RESPONSE_BYTES / (64 * 1024)) + 2, `pulled too many chunks: ${chunksPulled}`);

    // 2. Stalled response body times out instead of hanging forever
    mode = "stalled-body";
    const stallRes = await fetch(`${bridge.baseUrl}/chat/completions`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ messages: [] }),
    });
    assert.equal(stallRes.status, 502);

    // 3. Non-JSON upstream error wrapped as valid JSON with secret scrubbed
    mode = "html-error";
    const htmlRes = await fetch(`${bridge.baseUrl}/chat/completions`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ messages: [] }),
    });
    assert.equal(htmlRes.status, 503);
    const htmlJson = await htmlRes.json();
    assert.ok(!htmlJson.error.message.includes(SECRET));
    assert.match(htmlJson.error.message, /\[REDACTED\]/);
  } finally {
    await bridge.stop();
  }
});

test("detectRecordingCrop trims TV-range YUV420p black padding while preserving dark Copilot (#09090b) full frames", async (t) => {
  assert.equal(CROP_DETECT_FILTER, "format=rgb24,cropdetect=limit=4:round=2:skip=0");
  const ffmpeg = process.env.EO_FFMPEG || ["/opt/homebrew/bin/ffmpeg", "/usr/local/bin/ffmpeg", "/usr/bin/ffmpeg"].find((p) => fs.existsSync(p)) || "ffmpeg";
  if (spawnSync(ffmpeg, ["-version"], { stdio: "ignore" }).status !== 0) {
    t.skip("ffmpeg binary not installed on this runner");
    return;
  }
  await withTempDir(async (dir) => {
    const mk = (name, graph) => {
      const file = path.join(dir, `${name}.webm`);
      execFileSync(ffmpeg, [
        "-hide_banner", "-loglevel", "error", "-y",
        "-f", "lavfi", "-i", graph,
        "-r", "5", "-c:v", "libvpx", "-deadline", "realtime", "-cpu-used", "8", "-pix_fmt", "yuv420p", file,
      ]);
      return file;
    };
    const lightPadded = mk("light-padded", "color=c=0xf5f5f5:s=1252x782:d=0.4:r=5,pad=1280:800:0:0:black");
    assert.equal(detectRecordingCrop(lightPadded, 0.1), "crop=1252:782:0:0");

    const darkFull = mk("dark-full", "color=c=0x09090b:s=1280x800:d=0.4:r=5");
    assert.equal(detectRecordingCrop(darkFull, 0.1), "crop=1280:800:0:0");

    const darkPadded = mk("dark-padded", "color=c=0x09090b:s=1252x782:d=0.4:r=5,pad=1280:800:0:0:black");
    const detectedDarkPadded = detectRecordingCrop(darkPadded, 0.1);
    assert.ok(detectedDarkPadded && detectedDarkPadded !== "crop=1280:800:0:0", `expected black padding trimmed, got ${detectedDarkPadded}`);

    // Playwright WebKit 2287 pads 1254x784 recordings to 1280x800 with neutral RGB(128,128,128) gray on right+bottom.
    const mkCrisp = (name, graph) => {
      const file = path.join(dir, `${name}.webm`);
      execFileSync(ffmpeg, [
        "-hide_banner", "-loglevel", "error", "-y",
        "-f", "lavfi", "-i", graph,
        "-r", "5", "-c:v", "libvpx", "-b:v", "4M", "-crf", "4", "-pix_fmt", "yuv420p", file,
      ]);
      return file;
    };
    const lightGrayPadded = mkCrisp("light-gray-padded", "color=c=0xf5f5f5:s=1254x784:d=0.4:r=5,pad=1280:800:0:0:0x808080");
    assert.equal(detectRecordingCrop(lightGrayPadded, 0.1), "crop=1254:784:0:0");

    const darkGrayPadded = mkCrisp("dark-gray-padded", "color=c=0x111113:s=1254x784:d=0.4:r=5,pad=1280:800:0:0:0x808080");
    assert.equal(detectRecordingCrop(darkGrayPadded, 0.1), "crop=1254:784:0:0");

    const lightFull = mkCrisp("light-full", "color=c=0xf5f5f5:s=1280x800:d=0.4:r=5");
    assert.equal(detectRecordingCrop(lightFull, 0.1), "crop=1280:800:0:0");
  });
});

test("computeClipSpan anchors cuts to recorded WebM duration to avoid leaking setup frames on cold WebKit launch", () => {
  // Normal zero-drift run: 10s setup + 15s scene = 25s recording -> start=10.5, length=14.5
  const normal = computeClipSpan({ pageAt: 0, cutAt: 10_000, endAt: 25_000, recordedDuration: 25.0 });
  assert.equal(normal.start, 10.5);
  assert.equal(normal.length, 14.5);

  // Cold WebKit launch added 4s before setup finished -> 29s recording must start at 14.5s, NOT 10.5s
  const delayed = computeClipSpan({ pageAt: 0, cutAt: 10_000, endAt: 25_000, recordedDuration: 29.0 });
  assert.equal(delayed.start, 14.5);
  assert.equal(delayed.length, 14.5);

  // Late first paint shortened recording to 23s -> still anchors cleanly to end without seeking past EOF
  const shortStart = computeClipSpan({ pageAt: 0, cutAt: 10_000, endAt: 25_000, recordedDuration: 23.0 });
  assert.equal(shortStart.start, 8.5);
  assert.equal(shortStart.length, 14.5);

  // Very short recording clamps safely
  const tiny = computeClipSpan({ pageAt: 0, cutAt: 10_000, endAt: 25_000, recordedDuration: 5.0 });
  assert.equal(tiny.start, 0);
  assert.equal(tiny.length, 5.0);
});

test("CLIPS registers copilot interaction clips across all document modules with requiresModel", () => {
  const expected = [
    ["copilot", "SHEET", "copilot.gif"],
    ["copilot-doc", "DOC", "copilot-doc.gif"],
    ["copilot-hwp", "HWP", "copilot-hwp.gif"],
    ["copilot-slide", "SLIDE", "copilot-slide.gif"],
    ["copilot-base", "BASE", undefined],
    ["copilot-board", "BOARD", undefined],
    ["copilot-pdf", "PDF", undefined],
  ];
  for (const [id, mod, gifName] of expected) {
    const clip = CLIPS.find((c) => c.id === id);
    assert.ok(clip, `${id} clip is registered`);
    assert.equal(clip.module, mod);
    assert.equal(clip.requiresModel, true);
    assert.equal(clip.gifName, gifName);
    if (gifName) assert.equal(clip.gifAlign, "end");
    assert.equal(typeof clip.setup, "function");
    assert.equal(typeof clip.scene, "function");
  }
  assert.equal(CLIPS.find((c) => c.id === "copilot-pdf").needsPdf, true);
});

test("responseFormatForChatRequest selects the matching structured JSON schema per edit module", () => {
  const mk = (sys) => ({ messages: [{ role: "system", content: sys }] });
  assert.deepEqual(responseFormatForChatRequest(mk("편집 모드(SHEET)입니다.")), SHEET_TURN_RESPONSE_FORMAT);
  assert.deepEqual(responseFormatForChatRequest(mk("편집 모드(DOC)입니다.")), DOC_TURN_RESPONSE_FORMAT);
  assert.deepEqual(responseFormatForChatRequest(mk("편집 모드(HWP)입니다.")), DOC_TURN_RESPONSE_FORMAT);
  assert.deepEqual(responseFormatForChatRequest(mk("편집 모드(SLIDE)입니다.")), SLIDE_TURN_RESPONSE_FORMAT);
  assert.deepEqual(responseFormatForChatRequest(mk("편집 모드(BASE)입니다.")), BASE_TURN_RESPONSE_FORMAT);
  assert.deepEqual(responseFormatForChatRequest(mk("편집 모드(BOARD)입니다.")), BOARD_TURN_RESPONSE_FORMAT);
  assert.equal(responseFormatForChatRequest(mk("질문 모드(PDF)입니다.")), null);
  assert.equal(responseFormatForChatRequest({ messages: [] }), null);
});

test("pointerMarker suppresses stationary post-hide hover mousemove while allowing clicks and real moves", () => {
  const winListeners = new Map();
  const docListeners = new Map();
  let markerEl = null;
  const fakeDoc = {
    body: {
      appendChild(el) {
        markerEl = el;
      },
    },
    getElementById(id) {
      return markerEl && markerEl.id === id ? markerEl : null;
    },
    createElement() {
      return { id: "", style: { cssText: "", display: "", left: "", top: "", transform: "" }, setAttribute() {} };
    },
    addEventListener(type, fn) {
      docListeners.set(type, fn);
    },
  };
  const fakeWin = {
    addEventListener(type, fn) {
      winListeners.set(type, fn);
    },
  };
  const prevWin = globalThis.window;
  const prevDoc = globalThis.document;
  globalThis.window = fakeWin;
  globalThis.document = fakeDoc;
  try {
    pointerMarker("eo-media-pointer");
    winListeners.get("mousemove")({ isTrusted: true, clientX: 200, clientY: 300, buttons: 0 });
    assert.equal(markerEl?.style.display, "");
    assert.equal(markerEl?.style.left, "200px");

    fakeWin.__eoHideMediaPointer();
    assert.equal(markerEl.style.display, "none");

    // WebKit layout-shift hover-update within 2px must not resurrect the hidden pointer
    winListeners.get("mousemove")({ isTrusted: true, clientX: 201, clientY: 301, buttons: 0 });
    assert.equal(markerEl.style.display, "none");

    // Clicking at the same coordinates restores the pointer immediately
    winListeners.get("mousedown")({ isTrusted: true, clientX: 200, clientY: 300, buttons: 1 });
    assert.equal(markerEl.style.display, "");
    assert.equal(markerEl.style.transform, "scale(.7)");

    // Hide again and move >2px away -> pointer reappears
    fakeWin.__eoHideMediaPointer();
    assert.equal(markerEl.style.display, "none");
    winListeners.get("mousemove")({ isTrusted: true, clientX: 220, clientY: 300, buttons: 0 });
    assert.equal(markerEl.style.display, "");
    assert.equal(markerEl.style.left, "220px");
  } finally {
    if (prevWin === undefined) delete globalThis.window;
    else globalThis.window = prevWin;
    if (prevDoc === undefined) delete globalThis.document;
    else globalThis.document = prevDoc;
  }
});

test("startGeminiLoopbackBridge retries upstream HTTP 429 using Retry-After and succeeds", async () => {
  let calls = 0;
  const bridge = await startGeminiLoopbackBridge({
    apiKey: "AIzaSy-test-429-key",
    model: "gemini-3.1-flash-lite",
    fetchImpl: async () => {
      calls += 1;
      if (calls === 1) {
        return new Response(JSON.stringify({ error: { message: "rate limited" } }), {
          status: 429,
          headers: { "content-type": "application/json", "retry-after": "0.01" },
        });
      }
      return new Response(JSON.stringify({ choices: [{ message: { role: "assistant", content: "ok" } }] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    },
  });
  try {
    const res = await fetch(`${bridge.baseUrl}/chat/completions`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ messages: [{ role: "user", content: "ping" }] }),
    });
    assert.equal(res.status, 200);
    assert.equal(calls, 2);
    const body = await res.json();
    assert.equal(body.choices[0].message.content, "ok");
  } finally {
    await bridge.stop();
  }
});

test("capture-site-media.mjs --only clips --ids copilot fails closed without API credentials and rejects unknown IDs", () => {
  const env = { ...process.env };
  for (const key of ["GEMINI_API_KEY", "GOOGLE_API_KEY", "GOOGLE_AI_API_KEY", "EO_COPILOT_BASE_URL", "EO_COPILOT_MODEL"]) {
    delete env[key];
  }
  const res = spawnSync(process.execPath, [path.join(ROOT, "scripts/capture-site-media.mjs"), "--only", "clips", "--ids", "copilot", "--no-dotenv"], {
    cwd: ROOT,
    env,
    encoding: "utf8",
  });
  assert.notEqual(res.status, 0, "must exit non-zero when credentials are missing");
  assert.match(`${res.stdout}\n${res.stderr}`, /GEMINI_API_KEY/);

  const badId = spawnSync(process.execPath, [path.join(ROOT, "scripts/capture-site-media.mjs"), "--only", "clips", "--ids", "no-such-clip"], {
    cwd: ROOT,
    env,
    encoding: "utf8",
  });
  assert.notEqual(badId.status, 0, "must exit non-zero on unknown --ids");
  assert.match(`${badId.stdout}\n${badId.stderr}`, /unknown --ids/);
});

test("HWP copilot scene scrolls #scroll-container with explicit timeout and verifies real HWP paragraph text", () => {
  const src = fs.readFileSync(path.join(ROOT, "scripts/site-media/copilot-scene.mjs"), "utf8");
  const start = src.indexOf("export async function interactCopilotHwp");
  const end = src.indexOf("// ---- SLIDE", start);
  const block = src.slice(start, end);
  assert.ok(block.includes("#scroll-container"), "must target real #scroll-container inside apps/hwp-studio");
  assert.doesNotMatch(block, /#canvas-container|\.canvas-scroll|#editor-scroll/, "must not query nonexistent scroll selectors");
  assert.match(block, /timeout:\s*[1-9][_\d]{2,4}\b/, "must pass a short explicit timeout to scroll container reset");
  assert.doesNotMatch(block, /scroll-container[\s\S]*?\.catch\(/, "must not swallow scroll container reset errors");
  assert.doesNotMatch(block, /locator\("body"\)\.innerText/, "must not rely on canvas-blind body.innerText check");
  assert.match(block, /readParagraphRange/, "must verify updated HWP document text via readParagraphRange");
});

test("startGeminiLoopbackBridge streams SSE incrementally when Accept: text/event-stream and scrubs split secrets", async () => {
  const SECRET = "AIzaSy-SSE-SECRET-KEY-98765";
  const enc = new TextEncoder();
  let seenBody = null;
  let seenAccept = "";
  const bridge = await startGeminiLoopbackBridge({
    apiKey: SECRET,
    model: "gemini-2.5-flash",
    fetchImpl: async (_url, init) => {
      seenBody = JSON.parse(init.body);
      seenAccept = init.headers.Accept || "";
      const stream = new ReadableStream({
        start(controller) {
          controller.enqueue(enc.encode(`data: {"choices":[{"delta":{"content":"안녕 ${SECRET.slice(0, 12)}`));
          controller.enqueue(enc.encode(`${SECRET.slice(12)} 세상"}}]}\n\n`));
          controller.enqueue(enc.encode("data: [DONE]\n\n"));
          controller.close();
        },
      });
      return new Response(stream, {
        status: 200,
        headers: { "content-type": "text/event-stream; charset=utf-8" },
      });
    },
  });
  try {
    const res = await fetch(`${bridge.baseUrl}/chat/completions`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "text/event-stream" },
      body: JSON.stringify({ stream: true, messages: [{ role: "user", content: "인사" }] }),
    });
    assert.equal(res.status, 200);
    assert.equal(seenBody.stream, true);
    assert.equal(seenAccept, "text/event-stream");
    assert.match(res.headers.get("content-type") || "", /text\/event-stream/);
    const text = await res.text();
    assert.ok(text.includes("data: [DONE]"));
    assert.ok(!text.includes(SECRET), "secret split across SSE chunks must be scrubbed");
    assert.ok(text.includes("[REDACTED]"));
  } finally {
    await bridge.stop();
  }
});

test("SLIDE copilot scene uses pure additive DRAFT prompt without raw coordinates and requires live cursor + keep completion", () => {
  const src = fs.readFileSync(path.join(ROOT, "scripts/site-media/copilot-scene.mjs"), "utf8");
  const promptMatch = src.match(/export const COPILOT_SLIDE_PROMPT = "([^"]+)";/);
  assert.ok(promptMatch, "COPILOT_SLIDE_PROMPT is defined");
  const prompt = promptMatch[1];
  assert.doesNotMatch(prompt, /\bx:\s*\d+|\by:\s*\d+|\bw:\s*\d+|\bh:\s*\d+/i, "prompt must not hardcode raw pixel coordinates");
  assert.doesNotMatch(prompt, /1번 슬라이드/, "prompt must stay pure additive DRAFT without modifying slide 1");
  const start = src.indexOf("export async function interactCopilotSlide");
  const end = src.indexOf("// ---- BASE", start);
  const block = src.slice(start, end);
  assert.match(block, /expectCursor:\s*true/, "SLIDE scene must verify live copilot cursor (#eo-copilot-cursor-layer)");
  assert.match(block, /expectKeep:\s*true/, "SLIDE scene must verify DRAFT 유지 completion");
  assert.match(block, /slide-el--chart/, "SLIDE scene must verify chart element creation");
});
