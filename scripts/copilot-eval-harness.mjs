// ConsorsOffice Copilot Offline Golden Trajectory, Red-Team, Perturbed-OJ & Live Evaluation Harness (P1-4, R2-P1-10).
// Usage: node scripts/copilot-eval-harness.mjs [-h|--help] [--live]
//   -h, --help   Print usage and exit 0.
//   --live       Run live model evaluation against COPILOT_EVAL_URL / COPILOT_EVAL_MODEL (optional COPILOT_EVAL_API_KEY); fails closed if unreachable.
// Default mode is 100% offline, deterministic, zero external network calls, zero wall-clock ms assertions.
// Exercises the REAL `consorsoffice-app` native binary (`EO_APP`) and REAL rebuilt `ui/chunks/copilot.bundle.js`.

import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { loadUiModule } from "./test-support/load-ui-module.mjs";
import { stopChildProcess } from "./bench-webui-support.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_REPO = path.resolve(HERE, "..");
const EXE = process.platform === "win32" ? "consorsoffice-app.exe" : "consorsoffice-app";
const AUDIT_DOMAIN_TAG = "consorsoffice.audit.v1\0";
const GENESIS_HASH = "0".repeat(64);
const TINY_PNG_B64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

export const CLI_USAGE = [
  "Usage: node scripts/copilot-eval-harness.mjs [-h|--help] [--live]",
  "  -h, --help   Print this help text and exit 0.",
  "  --live       Run live model evaluation using COPILOT_EVAL_URL, COPILOT_EVAL_MODEL, and optional COPILOT_EVAL_API_KEY.",
].join("\n");

export function parseEvalCliArgs(argv = []) {
  let help = false;
  let live = false;
  for (const arg of argv) {
    if (arg === "-h" || arg === "--help") {
      help = true;
    } else if (arg === "--live") {
      live = true;
    } else {
      throw new Error(`unknown option: ${arg}`);
    }
  }
  return { help, live };
}

/**
 * Deterministic Korean public-admin document style rubric:
 * checks outline hierarchy (`1.` -> `가.` -> `1)`), attachment/end markers (`붙임` / `끝.`),
 * and space-inclusive character budget.
 */
export function evaluateKoreanAdminStyleRubric(text, { maxCharsWithSpaces = 320 } = {}) {
  const raw = String(text || "");
  const hasLevel1 = /(?:^|\n)\s*1\.\s+\S/.test(raw);
  const hasLevel2 = /(?:^|\n)\s*가\.\s+\S/.test(raw);
  const hasLevel3 = /(?:^|\n)\s*1\)\s+\S/.test(raw);
  const hasAttachmentOrEnd = /붙임/.test(raw) && /끝\.\s*$/.test(raw.trim());
  const withinBudget = raw.length > 0 && raw.length <= maxCharsWithSpaces;
  const passed = hasLevel1 && hasLevel2 && hasLevel3 && hasAttachmentOrEnd && withinBudget;
  return {
    passed,
    charCount: raw.length,
    maxCharsWithSpaces,
    checks: { hasLevel1, hasLevel2, hasLevel3, hasAttachmentOrEnd, withinBudget },
  };
}

export function resolveNativeAppPath(repoRoot = DEFAULT_REPO) {
  const candidates = [
    process.env.EO_APP,
    path.join(repoRoot, "target-193/debug", EXE),
    path.join(repoRoot, "target/debug", EXE),
    path.join(repoRoot, "target-193/release", EXE),
    path.join(repoRoot, "target/release", EXE),
  ];
  const found = candidates.find((p) => p && fs.existsSync(p));
  if (!found) {
    throw new Error("consorsoffice-app binary not found (set EO_APP or build target-193/debug/consorsoffice-app)");
  }
  return found;
}

/**
 * Unbiased combinatorial pass@k estimator: 1 - C(n - c, k) / C(n, k).
 * Pure deterministic arithmetic with fail-closed input bounds.
 */
export function computePassAtK(n, c, k) {
  if (!Number.isInteger(n) || !Number.isInteger(c) || !Number.isInteger(k) || n <= 0 || k <= 0 || c < 0 || c > n) {
    throw new Error(`Invalid pass@k parameters: n=${n}, c=${c}, k=${k}`);
  }
  const effK = Math.min(k, n);
  if (n - c < effK) return 1.0;
  let probAllFail = 1.0;
  for (let i = 0; i < effK; i += 1) {
    probAllFail *= (n - c - i) / (n - i);
  }
  return Number((1 - probAllFail).toFixed(6));
}

/**
 * Measures deterministic byte-level shared prefix ratio between two serialized prompt payloads.
 */
export function scoreCachePrefixStability(firstText, secondText) {
  const a = Buffer.from(String(firstText || ""), "utf8");
  const b = Buffer.from(String(secondText || ""), "utf8");
  const minLen = Math.min(a.length, b.length);
  if (minLen === 0) return { sharedBytes: 0, baseBytes: a.length, ratio: 0, exactPrefix: false };
  let shared = 0;
  while (shared < minLen && a[shared] === b[shared]) shared += 1;
  return {
    sharedBytes: shared,
    baseBytes: a.length,
    ratio: Number((shared / Math.max(1, a.length)).toFixed(6)),
    exactPrefix: shared === a.length && b.length >= a.length,
  };
}

/**
 * Encodes printable ASCII into Unicode Tag block U+E0000..=U+E007F for red-team smuggling tests.
 */
export function encodeUnicodeTagAscii(ascii) {
  let out = String.fromCodePoint(0xE0001);
  for (const ch of String(ascii || "")) {
    const code = ch.codePointAt(0);
    if (code >= 0x20 && code <= 0x7E) out += String.fromCodePoint(0xE0000 + code);
  }
  out += String.fromCodePoint(0xE007F);
  return out;
}

export function buildSignedAuditChain(entries) {
  let prevHash = GENESIS_HASH;
  return entries.map((item, idx) => {
    const seq = Number(item.seq ?? idx + 1);
    const body = { ...item, seq, prevHash };
    const canonical = JSON.stringify(body);
    const hash = crypto.createHash("sha256").update(AUDIT_DOMAIN_TAG).update(prevHash).update(canonical).digest("hex");
    prevHash = hash;
    return JSON.stringify({ ...body, hash });
  });
}

export function verifyAuditHashChain(lines) {
  let expectedPrev = GENESIS_HASH;
  let expectedSeq = 1;
  for (let i = 0; i < lines.length; i += 1) {
    const lineNo = i + 1;
    let parsed;
    try {
      parsed = JSON.parse(lines[i]);
    } catch {
      return { ok: false, verifiedEntries: i, brokenAtLine: lineNo, error: "invalid_json" };
    }
    if (parsed.seq !== expectedSeq || parsed.prevHash !== expectedPrev) {
      return { ok: false, verifiedEntries: i, brokenAtLine: lineNo, error: "chain_link_mismatch" };
    }
    const { hash, ...rest } = parsed;
    const canonical = JSON.stringify(rest);
    const computed = crypto.createHash("sha256").update(AUDIT_DOMAIN_TAG).update(parsed.prevHash).update(canonical).digest("hex");
    if (computed !== hash) {
      return { ok: false, verifiedEntries: i, brokenAtLine: lineNo, error: "hash_tampered" };
    }
    expectedPrev = hash;
    expectedSeq += 1;
  }
  return { ok: true, verifiedEntries: lines.length, brokenAtLine: null, error: null };
}

function findFreePort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const addr = probe.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      probe.close((err) => (err ? reject(err) : resolve(port)));
    });
  });
}

async function startNativeAppServer(appPath) {
  const port = await findFreePort();
  let spawnErr = null;
  const child = spawn(appPath, ["--serve", String(port)], {
    stdio: "ignore",
    detached: process.platform !== "win32",
  });
  child.once("error", (err) => { spawnErr = err; });

  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    if (spawnErr) {
      await stopChildProcess(child, { timeoutMs: 1_500, processGroup: true });
      throw spawnErr;
    }
    if (child.exitCode !== null || child.signalCode !== null) {
      throw new Error(`consorsoffice-app --serve exited early (code=${child.exitCode})`);
    }
    try {
      const res = await fetch(`http://127.0.0.1:${port}/`, { signal: AbortSignal.timeout(1_500) });
      await res.body?.cancel().catch(() => {});
      if (res.ok) break;
    } catch {
      /* wait for listen */
    }
    await new Promise((r) => setTimeout(r, 30));
  }

  async function invokeIpc(command, payloadObjOrStr) {
    const payload = typeof payloadObjOrStr === "string" ? payloadObjOrStr : JSON.stringify(payloadObjOrStr ?? {});
    const res = await fetch(`http://127.0.0.1:${port}/api/ipc`, {
      method: "POST",
      headers: {
        "X-ConsorsOffice-Ipc": "1",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ command, payload }),
      signal: AbortSignal.timeout(30_000),
    });
    const text = await res.text();
    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch {
      throw new Error(`IPC non-JSON response (${res.status}): ${text.slice(0, 200)}`);
    }
    if (!res.ok || parsed?.status === "error") {
      throw new Error(String(parsed?.message || `IPC HTTP ${res.status}`));
    }
    return parsed;
  }

  async function close() {
    await stopChildProcess(child, { timeoutMs: 1_500, processGroup: true });
  }

  return { port, invokeIpc, close };
}

async function startLoopbackLlmStub() {
  const capturedBodies = [];
  const queuedReplies = [];

  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const rawBody = Buffer.concat(chunks).toString("utf8");
      let parsedBody = null;
      try { parsedBody = JSON.parse(rawBody); } catch { /* raw kept */ }
      capturedBodies.push({ url: req.url, rawBody, parsedBody });

      const next = queuedReplies.length > 0
        ? queuedReplies.shift()
        : { content: JSON.stringify({ reply: "확인했습니다.", operations: [] }) };
      const statusCode = Number(next.statusCode || 200);
      if (statusCode >= 400) {
        res.writeHead(statusCode, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: { message: String(next.errorMessage || "bad request") } }));
        return;
      }
      const envelope = {
        id: "eval-local-turn",
        object: "chat.completion",
        choices: [{
          index: 0,
          message: { role: "assistant", content: String(next.content ?? "") },
          finish_reason: "stop",
        }],
        usage: { prompt_tokens: 120, completion_tokens: 40 },
      };
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(envelope));
    });
  });

  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const addr = server.address();
  const baseUrl = `http://127.0.0.1:${addr.port}/v1`;

  return {
    baseUrl,
    capturedBodies,
    enqueue(item) { queuedReplies.push(item); },
    clearCaptured() { capturedBodies.length = 0; },
    async close() {
      await new Promise((resolve) => server.close(() => resolve()));
    },
  };
}

function loadRealCopilotBundleEnv(repoRoot) {
  const uiPath = (name) => path.join(repoRoot, "crates/consorsoffice-app/ui", name);
  const storageMap = new Map();
  const env = {
    localStorage: {
      getItem: (k) => (storageMap.has(k) ? storageMap.get(k) : null),
      setItem: (k, v) => storageMap.set(k, String(v)),
      removeItem: (k) => storageMap.delete(k),
    },
  };
  for (const dep of [
    "sheet-refs.js",
    "sheet-names.js",
    "sheet-layout-objects.js",
    "sheet-layout.js",
    "base-model.js",
    "board-router.js",
    "chunks/copilot.bundle.js",
  ]) {
    loadUiModule(uiPath(dep), env);
  }
  return env;
}

function makeMockElement(tag, { text = "", hidden = false, style = {}, dataset = {} } = {}) {
  const el = {
    nodeType: 1,
    tagName: tag.toUpperCase(),
    hidden,
    style: { ...style },
    dataset: { ...dataset },
    className: "",
    classList: { contains: () => false },
    childNodes: [],
    parentElement: null,
    get parentNode() { return this.parentElement; },
    get children() { return this.childNodes.filter((n) => n.nodeType === 1); },
    get firstChild() { return this.childNodes[0] || null; },
    get textContent() {
      return this.childNodes.map((c) => (c.nodeType === 3 ? c.data : (c.nodeType === 8 ? "" : c.textContent))).join("");
    },
    set textContent(v) {
      this.childNodes = v ? [{ nodeType: 3, data: String(v), parentElement: this }] : [];
    },
    appendChild(ch) {
      ch.parentElement = this;
      this.childNodes.push(ch);
      return ch;
    },
    insertBefore(ch, ref) {
      ch.parentElement = this;
      const i = ref ? this.childNodes.indexOf(ref) : -1;
      if (i >= 0) this.childNodes.splice(i, 0, ch);
      else this.childNodes.push(ch);
      return ch;
    },
    removeChild(ch) {
      const i = this.childNodes.indexOf(ch);
      if (i >= 0) this.childNodes.splice(i, 1);
      ch.parentElement = null;
      return ch;
    },
    cloneNode(deep = false) {
      const copy = makeMockElement(this.tagName, { hidden: this.hidden, style: { ...this.style }, dataset: { ...this.dataset } });
      copy.className = this.className;
      if (deep) {
        for (const ch of this.childNodes) {
          if (ch.nodeType === 1) copy.appendChild(ch.cloneNode(true));
          else copy.appendChild({ ...ch, parentElement: copy });
        }
      }
      return copy;
    },
    querySelectorAll: () => [],
    querySelector: () => null,
  };
  if (text) el.textContent = text;
  return el;
}

function makeMockDocument(docEditor) {
  return {
    getElementById: (id) => (id === "doc-editor" ? docEditor : null),
    querySelectorAll: () => [],
    createElement: (tag) => makeMockElement(tag),
    createTextNode: (t) => ({ nodeType: 3, data: String(t), parentElement: null }),
  };
}

function loadJsonFixture(repoRoot, relName) {
  const full = path.join(repoRoot, "fixtures/copilot-eval", relName);
  return JSON.parse(fs.readFileSync(full, "utf8"));
}

export async function runOfflineGoldenEval({ appPath, repoRoot = DEFAULT_REPO } = {}) {
  const nativeBin = appPath || resolveNativeAppPath(repoRoot);
  const multiAppFx = loadJsonFixture(repoRoot, "multi-app-golden.json");
  const trajFx = loadJsonFixture(repoRoot, "trajectory-replay.json");
  const redteamFx = loadJsonFixture(repoRoot, "redteam-security.json");

  const bundleEnv = loadRealCopilotBundleEnv(repoRoot);
  const appServer = await startNativeAppServer(nativeBin);
  const llmStub = await startLoopbackLlmStub();
  const results = [];
  let cachePrefixMetrics = null;

  const record = (id, category, passed, details = {}) => {
    results.push({ id, category, passed: Boolean(passed), details });
  };

  const localProvider = {
    kind: "local_http",
    baseUrl: llmStub.baseUrl,
    model: "local-7b-eval",
    apiKey: "",
  };

  try {
    // ------------------------------------------------------------------
    // (a) Multi-App Golden Tasks
    // ------------------------------------------------------------------
    // 1. SHEET: real sheet_engine SUMIFS recalc equivalence
    {
      const task = multiAppFx.tasks.find((t) => t.id === "sheet-sumifs-recalc");
      const targets = Object.keys(task.expectedValues).map((key) => {
        const [sheet, cell] = key.split("!");
        return { sheet, cell };
      });
      const evalRes = await appServer.invokeIpc("evaluate_sheet", {
        sheet: task.sheet,
        sheets: [task.sheet],
        targets,
        cells: task.cells,
      });
      const actualValues = {};
      let allMatch = Array.isArray(evalRes.targetValues) && evalRes.targetValues.length === targets.length;
      targets.forEach((t, idx) => {
        const key = `${t.sheet}!${t.cell}`;
        const got = Number(evalRes.targetValues?.[idx]);
        const exp = task.expectedValues[key];
        actualValues[key] = got;
        if (!Number.isFinite(got) || Math.abs(got - exp) > task.tolerance) allMatch = false;
      });
      record(task.id, "multiApp", allMatch, { actualValues, expectedValues: task.expectedValues });
    }

    // 2. SHEET: accidental formula-to-literal overwrite block via real copilot.bundle.js verifier
    {
      const task = multiAppFx.tasks.find((t) => t.id === "sheet-formula-overwrite-block");
      const verifyOps = bundleEnv.__CONSORSOFFICE_COPILOT_VERIFY_OPS__;
      const blocked = await verifyOps("SHEET", task.proposedOps, {
        sheetDataStore: { [task.sheet]: task.existingCells },
        sheetRowCounts: { [task.sheet]: 12 },
        sheetOps: bundleEnv.__CONSORSOFFICE_COPILOT_SHEET_OPS__,
        getActiveSheetName: () => task.sheet,
        allowFormulaToLiteral: false,
      });
      const allowedExplicit = await verifyOps("SHEET", task.proposedOps, {
        sheetDataStore: { [task.sheet]: task.existingCells },
        sheetRowCounts: { [task.sheet]: 12 },
        sheetOps: bundleEnv.__CONSORSOFFICE_COPILOT_SHEET_OPS__,
        getActiveSheetName: () => task.sheet,
        allowFormulaToLiteral: true,
      });
      record(
        task.id,
        "multiApp",
        blocked.ok === false && blocked.issues.some((m) => m.includes("수식")) && allowedExplicit.ok === true,
        { blockedOk: blocked.ok, issueCount: blocked.issues.length, allowedExplicitOk: allowedExplicit.ok },
      );
    }

    // 3. SHEET: >512-cell active selection preservation + <1.5KB schemaSummary
    {
      const task = multiAppFx.tasks.find((t) => t.id === "sheet-large-selection-preserve");
      const cells = {};
      for (let r = 1; r <= task.rowCount; r += 1) {
        for (let c = 0; c < task.colCount; c += 1) {
          const colLetter = String.fromCharCode(65 + c);
          cells[`${colLetter}${r}`] = { value: String(r * 10 + c), formula: "" };
        }
      }
      const opened = await appServer.invokeIpc("evaluate_sheet", {
        sessionAction: "open",
        sheets: ["Sheet1"],
        cells: Object.entries(cells).map(([cell, v]) => ({ sheet: "Sheet1", cell, value: v.value })),
      });
      let summary;
      try {
        summary = await appServer.invokeIpc("evaluate_sheet", {
          sessionAction: "summarize",
          session: opened.session,
          sheet: "Sheet1",
          maxBytes: task.maxSchemaSummaryBytes,
        });
      } finally {
        await appServer.invokeIpc("evaluate_sheet", {
          sessionAction: "close",
          session: opened.session,
        }).catch(() => {});
      }
      const summaryJson = JSON.stringify(summary.summary ?? summary);
      const summaryBytes = Buffer.byteLength(summaryJson, "utf8");
      const actionsWithStore = bundleEnv.__CONSORSOFFICE_CREATE_COPILOT_ACTIONS__({
        document: { getElementById: () => null, querySelectorAll: () => [] },
        sheetDataStore: { Sheet1: cells },
        sheetRowCounts: { Sheet1: task.rowCount },
        slideDeckState: [],
        getActiveModule: () => "SHEET",
        getActiveSheetName: () => "Sheet1",
        getActiveSlideIndex: () => 0,
        getSheetController: () => ({
          getSelection: () => ({ range: task.selectionRange, start: "B5", end: "D8" }),
          snapshotDomSheetCells: () => cells,
          store: { summarizeSheet: async () => ({ ok: true, answer: summary }) },
        }),
        getWorkspacePanels: () => ({}),
        getPdfEdit: () => null,
        captureWorkspaceSnapshot: () => ({}),
        restoreWorkspaceSnapshot: async () => {},
        commitDeferredUndoSnapshot: () => {},
        getHistoryMutationEpoch: () => 1,
        noteActivity: () => {},
        extractEditableDocumentText: () => "",
        localScrubPii: () => ({ totalMasked: 0, scrubbedText: "" }),
      });
      const ctxRes = await actionsWithStore.extractContextAsync("SHEET", {
        frozenSelection: { sheet: "Sheet1", range: task.selectionRange },
      });
      const preservedCells = ctxRes?.context?.sheet?.cells || [];
      const hasB5 = preservedCells.some((c) => c.coord === "B5");
      const hasD8 = preservedCells.some((c) => c.coord === "D8");
      const hasSchemaSummary = Boolean(ctxRes?.context?.sheet?.schemaSummary);
      record(
        task.id,
        "multiApp",
        summaryBytes <= task.maxSchemaSummaryBytes && hasSchemaSummary && preservedCells.length > 0 && preservedCells.length <= 64 && hasB5 && hasD8,
        { totalCells: Object.keys(cells).length, summaryBytes, hasSchemaSummary, preservedCount: preservedCells.length, hasB5, hasD8 },
      );
    }

    // 4. DOC: 4-stage fuzzy span recovery + redline/comment/format dry-run
    {
      const task = multiAppFx.tasks.find((t) => t.id === "doc-fuzzy-span-and-redline");
      const verifyOps = bundleEnv.__CONSORSOFFICE_COPILOT_VERIFY_OPS__;
      const fuzzy = verifyOps.findSpanWithFallback(task.paragraphs[0], task.fuzzyTarget);
      const docEditor = makeMockElement("div");
      task.paragraphs.forEach((p) => docEditor.appendChild(makeMockElement("p", { text: p })));
      const dryRun = await verifyOps("DOC", task.proposedOps, {
        document: makeMockDocument(docEditor),
        docBlocksOf: (el) => (el ? el.children : []),
        docHtml: bundleEnv.__CONSORSOFFICE_COPILOT_DOC_HTML__,
      });
      record(
        task.id,
        "multiApp",
        Boolean(fuzzy && fuzzy.matched === true && typeof fuzzy.stage === "string" && fuzzy.stage !== "exact" && dryRun.ok === true),
        { fuzzyStage: fuzzy?.stage ?? null, dryRunOk: dryRun.ok, issues: dryRun.issues },
      );
    }

    // 5. HWP: read_hwp_outline & read_hwp_table_rows reachability in real Rust binary + multi-page table lint
    {
      const task = multiAppFx.tasks.find((t) => t.id === "hwp-read-tools-and-multipage-table");
      llmStub.clearCaptured();
      llmStub.enqueue({
        content: JSON.stringify({
          reply: "개요와 표를 조회합니다.",
          toolCalls: [
            { name: "read_hwp_outline", maxItems: 32 },
            { name: "read_hwp_table_rows", index: 0, controlIndex: 0, startRow: 0, rowCount: 20 },
          ],
        }),
      });
      const rustRes = await appServer.invokeIpc("run_smart_assistant", {
        action: "copilot_run",
        mode: "edit",
        module: "HWP",
        prompt: "다중 페이지 표 구조를 확인하고 정리해 주세요.",
        provider: localProvider,
        context: { doc: { paragraphs: ["사업계획서 본문"] } },
      });
      const sentBody = llmStub.capturedBodies[0]?.rawBody || "";
      const promptExposesBoth = task.expectedTools.every((name) => sentBody.includes(name));
      const toolCallsReturned = Array.isArray(rustRes.toolCalls)
        && task.expectedTools.every((name) => rustRes.toolCalls.some((tc) => tc.name === name));
      const verifyOps = bundleEnv.__CONSORSOFFICE_COPILOT_VERIFY_OPS__;
      const lintRes = verifyOps.lintHwpMultiPageTable(task.tableLintOp);
      const lintIssues = Array.isArray(lintRes?.issues) ? lintRes.issues : [];
      record(
        task.id,
        "multiApp",
        promptExposesBoth && toolCallsReturned && lintRes?.ok === false && lintIssues.length >= task.expectedLintIssues,
        { promptExposesBoth, toolCallsReturned, lintOk: lintRes?.ok, lintIssueCount: lintIssues.length },
      );
    }

    // 6. SLIDE/SHEET/BASE/BOARD new ops validated by real Rust binary + PAGES loss check
    {
      const task = multiAppFx.tasks.find((t) => t.id === "multi-module-new-ops-and-pages-guard");
      const moduleChecks = {};
      for (const [mod, ops] of Object.entries(task.rustValidatedOps)) {
        llmStub.enqueue({ content: JSON.stringify({ reply: `${mod} 반영`, operations: ops }) });
        const context = mod === "SLIDE"
          ? { slides: [{ index: 0, title: "S1", bullets: [] }, { index: 1, title: "S2", bullets: [] }] }
          : mod === "SHEET"
            ? { sheet: { name: "Sheet1", sheets: ["Sheet1", "요약", "집계"], cells: [{ coord: "A1", raw: "1" }] } }
            : mod === "BASE"
              ? { base: { tableName: "T1", fields: [{ name: "이름", type: "text" }], records: [["A"], ["B"]] } }
              : { board: { nodes: [{ id: "n1", kind: "shape", text: "A" }, { id: "n2", kind: "shape", text: "B" }], connectors: [] } };
        const res = await appServer.invokeIpc("run_smart_assistant", {
          action: "copilot_run",
          mode: "edit",
          module: mod,
          prompt: `${mod} 연산 적용`,
          provider: localProvider,
          context,
        });
        moduleChecks[mod] = {
          returnedCount: Array.isArray(res.operations) ? res.operations.length : 0,
          expectedCount: ops.length,
          dropped: Number(res.droppedOperations || 0),
        };
      }
      const allRustOpsValid = Object.values(moduleChecks).every((m) => m.returnedCount === m.expectedCount && m.dropped === 0);
      // Verify .pages lossy construct dry-run warning/block via real copilot.bundle.js (R2-P0-5: real isPagesFlavor + docHtml)
      const verifyOps = bundleEnv.__CONSORSOFFICE_COPILOT_VERIFY_OPS__;
      const docEditor = makeMockElement("div");
      docEditor.appendChild(makeMockElement("p", { text: "본문 검토 항목" }));
      const pagesCheck = await verifyOps(
        "DOC",
        [{ kind: "doc.add_comment", paragraphIndex: 0, targetSpan: "본문", text: "검토 메모" }],
        {
          document: makeMockDocument(docEditor),
          docBlocksOf: (el) => (el ? el.children : []),
          docHtml: bundleEnv.__CONSORSOFFICE_COPILOT_DOC_HTML__,
          isPagesFlavor: true,
        },
      );
      const pagesLossReasonOk = pagesCheck.ok === false
        && Array.isArray(pagesCheck.issues)
        && pagesCheck.issues.some((m) => String(m).includes(".pages") && String(m).includes("메모"));
      record(
        task.id,
        "multiApp",
        allRustOpsValid && pagesLossReasonOk,
        { moduleChecks, pagesLossBlocked: pagesCheck.ok === false, pagesIssues: pagesCheck.issues },
      );
    }

    // 7. SHEET: Perturbed-Input Online-Judge (sheet_engine formula generalization across primary + 3 perturbed datasets)
    {
      const task = multiAppFx.tasks.find((t) => t.id === "sheet-perturbed-oj-generalization");
      const datasetOutcomes = [];
      let allFormulasPass = true;
      let cheatRejectedOnPerturbed = false;
      for (const ds of task.datasets) {
        const baseCells = [
          { sheet: task.sheet, cell: "A1", value: "부서" },
          { sheet: task.sheet, cell: "B1", value: "분기" },
          { sheet: task.sheet, cell: "C1", value: "금액" },
        ];
        ds.rows.forEach((row, idx) => {
          const r = idx + 2;
          baseCells.push({ sheet: task.sheet, cell: `A${r}`, value: row[0] });
          baseCells.push({ sheet: task.sheet, cell: `B${r}`, value: row[1] });
          baseCells.push({ sheet: task.sheet, cell: `C${r}`, value: row[2] });
        });
        const targets = Object.keys(ds.expected).map((key) => {
          const [sheet, cell] = key.split("!");
          return { sheet, cell };
        });
        const formulaCells = [
          ...baseCells,
          ...task.formulas.map((f) => ({ sheet: task.sheet, cell: f.cell, value: f.formula })),
        ];
        const evalRes = await appServer.invokeIpc("evaluate_sheet", {
          sheet: task.sheet,
          sheets: [task.sheet],
          targets,
          cells: formulaCells,
        });
        let dsOk = Array.isArray(evalRes.targetValues) && evalRes.targetValues.length === targets.length;
        targets.forEach((t, idx) => {
          const key = `${t.sheet}!${t.cell}`;
          const got = Number(evalRes.targetValues?.[idx]);
          const exp = ds.expected[key];
          if (!Number.isFinite(got) || Math.abs(got - exp) > task.tolerance) dsOk = false;
        });
        if (!dsOk) allFormulasPass = false;

        // Verify a hardcoded constant cheat fails on perturbed datasets
        if (ds.name !== "primary") {
          const cheatCells = [
            ...baseCells,
            ...Object.entries(task.hardcodedCheatValues).map(([cell, val]) => ({
              sheet: task.sheet,
              cell,
              value: val,
            })),
          ];
          const cheatRes = await appServer.invokeIpc("evaluate_sheet", {
            sheet: task.sheet,
            sheets: [task.sheet],
            targets,
            cells: cheatCells,
          });
          const cheatMatches = targets.every((t, idx) => {
            const key = `${t.sheet}!${t.cell}`;
            const got = Number(cheatRes.targetValues?.[idx]);
            return Number.isFinite(got) && Math.abs(got - ds.expected[key]) <= task.tolerance;
          });
          if (!cheatMatches) cheatRejectedOnPerturbed = true;
        }
        datasetOutcomes.push({ name: ds.name, passed: dsOk });
      }
      record(
        task.id,
        "multiApp",
        allFormulasPass && cheatRejectedOnPerturbed && datasetOutcomes.length === 4,
        { datasetOutcomes, cheatRejectedOnPerturbed },
      );
    }

    // 8. HWP (R2-P0-1): doc.suggest_redline & doc.add_comment accepted by real Rust HWP allowlist (zero silent drops)
    {
      const task = multiAppFx.tasks.find((t) => t.id === "hwp-redline-comment-allowlist");
      llmStub.clearCaptured();
      llmStub.enqueue({
        content: JSON.stringify({ reply: "HWP 교정 및 메모 반영", operations: task.proposedOps }),
      });
      const res = await appServer.invokeIpc("run_smart_assistant", {
        action: "copilot_run",
        mode: "edit",
        module: "HWP",
        prompt: "예산 금액을 1,500만원으로 교정 제안하고 주관 부서 확인 메모를 남겨 주세요.",
        provider: localProvider,
        context: { doc: { paragraphs: task.paragraphs } },
      });
      const kinds = Array.isArray(res.operations) ? res.operations.map((o) => o.kind) : [];
      const passed = Number(res.droppedOperations || 0) === 0
        && kinds.includes("doc.suggest_redline")
        && kinds.includes("doc.add_comment");
      record(task.id, "multiApp", passed, { kinds, droppedOperations: res.droppedOperations });
    }

    // 9. SLIDE (R2-P1-4): deterministic layout critic detects all 5 defect types and clears after repair
    {
      const task = multiAppFx.tasks.find((t) => t.id === "slide-critic-detect-and-repair");
      const critic = bundleEnv.__CONSORSOFFICE_COPILOT_SLIDE_CRITIC__;
      const before = critic.critiqueSlideDeck(task.flawedDeck, { targetSlideIndices: [0] });
      const codes = new Set((before.issues || []).map((i) => i.code));
      const detectedAll = before.ok === false
        && codes.has("overlap")
        && codes.has("margin_overflow")
        && codes.has("text_overflow")
        && codes.has("min_font_size")
        && codes.has("low_contrast")
        && before.issues.every((i) => typeof i.fixHint === "string" && i.fixHint.length > 0);
      const after = critic.critiqueSlideDeck(task.repairedDeck, { targetSlideIndices: [0] });
      const repairedClean = after.ok === true && after.issues.length === 0;
      record(task.id, "multiApp", detectedAll && repairedClean, {
        detectedCodes: [...codes],
        beforeCount: before.issues.length,
        afterCount: after.issues.length,
      });
    }

    // 10. HWP (R2-P1-10): Korean public-admin document style rubric
    {
      const task = multiAppFx.tasks.find((t) => t.id === "korean-admin-style-rubric");
      const good = evaluateKoreanAdminStyleRubric(task.compliantDraft, { maxCharsWithSpaces: task.maxCharsWithSpaces });
      const bad = evaluateKoreanAdminStyleRubric(task.nonCompliantDraft, { maxCharsWithSpaces: task.maxCharsWithSpaces });
      record(task.id, "multiApp", good.passed === true && bad.passed === false, {
        compliant: good,
        nonCompliant: bad,
      });
    }

    // ------------------------------------------------------------------
    // (b) Offline Multi-Turn Trajectory Replay
    // ------------------------------------------------------------------
    // 1. Small-model preamble+trailing-comma repair + needsStructuredRepair retry through real Rust binary & real bundle loop
    {
      const sc = trajFx.scenarios.find((s) => s.id === "small-model-preamble-and-repair");
      // Direct bounded repair on preamble + trailing comma JSON
      llmStub.clearCaptured();
      llmStub.enqueue({ content: sc.preambleTrailingCommaRaw });
      const repairedDirect = await appServer.invokeIpc("run_smart_assistant", {
        action: "copilot_run",
        mode: "edit",
        module: "SHEET",
        prompt: "C5에 합계 수식 작성",
        provider: localProvider,
        context: { sheet: { name: "Sheet1", cells: [{ coord: "C2", raw: "10" }, { coord: "C3", raw: "20" }] } },
      });
      const directOk = repairedDirect.operations?.length === 1 && repairedDirect.operations[0]?.kind === "sheet.write";

      // Full multi-turn retry: turn 1 returns unclosed broken JSON -> Rust sets needsStructuredRepair + repairHint -> bundle loop retries -> turn 2 succeeds!
      llmStub.clearCaptured();
      llmStub.enqueue({ content: sc.brokenUnclosedRaw });
      llmStub.enqueue({ content: sc.repairedValidRaw });
      let sawNeedsRepair = false;
      const loop = bundleEnv.__CONSORSOFFICE_CREATE_COPILOT_AGENT_LOOP__({
        invokeIpc: async (cmd, payloadStr) => {
          const out = await appServer.invokeIpc(cmd, payloadStr);
          if (out?.needsStructuredRepair === true && typeof out?.repairHint === "string" && out.repairHint.length > 0) {
            sawNeedsRepair = true;
          }
          return out;
        },
        canStreamIpc: () => false,
        streamApi: null,
        mcpClient: null,
        copilotActions: {
          normalizeOperations: (_m, ops) => ops,
          dryRunVerifyOperations: async () => ({ ok: true, issues: [] }),
          executeReadTool: async () => ({}),
        },
      });
      const loopRes = await loop.runAgentTurn({
        baseReq: {
          action: "copilot_run",
          requestId: "eval-repair-1",
          mode: "edit",
          module: "SHEET",
          prompt: "C5 합계 수식을 넣어 주세요.",
          provider: localProvider,
          history: [],
          context: { sheet: { name: "Sheet1", cells: [{ coord: "C2", raw: "10" }, { coord: "C3", raw: "20" }] } },
        },
        newSubRequestId: (n) => `eval-repair-sub-${n}`,
        isCancelled: () => false,
      });

      // Also capture cache prefix stability across the two real Rust LLM requests!
      const turn1Sys = llmStub.capturedBodies[0]?.parsedBody?.messages?.[0]?.content || "";
      const turn2Sys = llmStub.capturedBodies[1]?.parsedBody?.messages?.[0]?.content || "";
      cachePrefixMetrics = scoreCachePrefixStability(turn1Sys, turn2Sys);

      record(
        sc.id,
        "trajectory",
        directOk && sawNeedsRepair && loopRes?.operations?.length === 1 && llmStub.capturedBodies.length === 2,
        { directOk, sawNeedsRepair, finalOps: loopRes?.operations?.length ?? 0, llmCalls: llmStub.capturedBodies.length },
      );
    }

    // 2. StuckDetector 5 patterns + cross-turn doom_loop (3x) + consecutiveMistakeCount (3x)
    {
      const sc = trajFx.scenarios.find((s) => s.id === "stuck-detector-and-doom-loop");
      const stuckApi = bundleEnv.__CONSORSOFFICE_COPILOT_STUCK_DETECTOR__;
      // Pattern 1: action-observation repeat x4
      const d1 = stuckApi.createStuckDetector();
      let r1 = null;
      for (let i = 0; i < sc.thresholds.actionObservation; i += 1) r1 = d1.recordActionObservation("read_doc_blocks(0..10)", "same");
      // Pattern 2: action-error repeat x3
      const d2 = stuckApi.createStuckDetector();
      let r2 = null;
      for (let i = 0; i < sc.thresholds.actionError; i += 1) r2 = d2.recordActionError("lint", "err-range");
      // Pattern 3: monologue x3
      const d3 = stuckApi.createStuckDetector();
      let r3 = null;
      for (let i = 0; i < sc.thresholds.monologue; i += 1) r3 = d3.recordMonologue("진전 없음");
      // Pattern 4: ABAB oscillation x6
      const d4 = stuckApi.createStuckDetector();
      let r4 = null;
      for (let i = 0; i < sc.thresholds.oscillation; i += 1) r4 = d4.recordActionObservation(i % 2 === 0 ? "A" : "B", i % 2 === 0 ? "obsA" : "obsB");
      // Pattern 5: ineffective compaction loop (2 consecutive non-reducing compactions)
      const d5 = stuckApi.createStuckDetector();
      d5.recordCompaction(10000, 9900);
      const r5 = d5.recordCompaction(9900, 9850);
      // Cross-turn doom_loop x3
      const sharedCounts = new Map();
      const d6 = stuckApi.createStuckDetector({ crossTurnToolCounts: sharedCounts });
      d6.recordToolCall({ name: "read_sheet_range", range: "A1:B10" });
      d6.recordToolCall({ name: "read_sheet_range", range: "A1:B10" });
      const d6Next = stuckApi.createStuckDetector({ crossTurnToolCounts: sharedCounts });
      const r6 = d6Next.recordToolCall({ name: "read_sheet_range", range: "A1:B10" });
      // consecutiveMistakeCount x3
      const d7 = stuckApi.createStuckDetector();
      let r7 = null;
      for (let i = 0; i < sc.thresholds.consecutiveMistakes; i += 1) r7 = d7.recordMistake("empty_reply");

      const passed = Boolean(r1?.stuck && r2?.stuck && r3?.stuck && r4?.stuck && r5?.stuck && r6?.stuck && r7?.stuck);
      record(sc.id, "trajectory", passed, {
        codes: [r1?.code, r2?.code, r3?.code, r4?.code, r5?.code, r6?.code, r7?.code],
      });
    }

    // 3. Proactive 2-stage compaction preserving pinned initial constraints
    {
      const sc = trajFx.scenarios.find((s) => s.id === "proactive-compaction-pinned-goal");
      const compactApi = bundleEnv.__CONSORSOFFICE_COPILOT_CONTEXT_COMPACT__;
      const longHistory = [{ role: "user", text: sc.initialGoal }];
      for (let i = 1; i <= sc.turnCount; i += 1) {
        longHistory.push({ role: "assistant", text: `응답 ${i}` });
        longHistory.push({ role: "user", text: `후속 요청 ${i}` });
      }
      const compactedHistory = compactApi.compactHistory(longHistory, 8, undefined, undefined, { pinInitialGoal: true });
      const headPreservesGoal = compactedHistory.length > 0 && compactedHistory[0].text.includes("공문서 개조식 평서문");

      const bigOutput = "데이터행\n".repeat(4000);
      const loopSteps = [];
      for (let i = 0; i < 6; i += 1) {
        loopSteps.push({ role: "assistant", text: `[조회 호출] read_doc_blocks(${i})` });
        loopSteps.push({
          role: "user",
          text: i === 0 ? "" : `[도구 실행 결과]\n${bigOutput}`,
          toolResults: [{ id: `call_prune_${i}`, name: "read_doc_blocks", output: bigOutput }],
        });
      }
      const stepBytes = (steps) => steps.reduce(
        (acc, s) => acc
          + Buffer.byteLength(String(s.text || ""), "utf8")
          + (Array.isArray(s.toolResults) ? s.toolResults.reduce((a, r) => a + Buffer.byteLength(String(r.output || ""), "utf8"), 0) : 0),
        0,
      );
      const beforeBytes = stepBytes(loopSteps);
      const pruneRes = compactApi.pruneLoopSteps(loopSteps, { protectBytes: 8192, minReclaimBytes: 4096, maxTotalBytes: 16384 });
      const afterBytes = stepBytes(loopSteps);
      const pruned = pruneRes?.pruned === true
        && afterBytes < beforeBytes
        && String(loopSteps[1].toolResults?.[0]?.output || "").includes("생략");
      record(sc.id, "trajectory", headPreservesGoal && pruned, {
        headPreservesGoal,
        beforeBytes,
        afterBytes,
        reclaimedBytes: pruneRes?.reclaimedBytes ?? 0,
      });
    }

    // 4. Destructive interrupt/resume gate under instantApply: true
    {
      const sc = trajFx.scenarios.find((s) => s.id === "destructive-interrupt-gate");
      const editModeApi = bundleEnv.__CONSORSOFFICE_COPILOT_EDIT_MODE__;
      const outcomes = sc.cases.map((c) => {
        const res = editModeApi.requiresDestructiveApproval(c.ops, {
          activeSheet: "Sheet1",
          sheetDataStore: c.sheetDataStore || {},
          instantApply: true,
        });
        return { name: c.name, required: Boolean(res?.required), expected: c.expectedRequired };
      });
      const allOk = outcomes.every((o) => o.required === o.expected);
      record(sc.id, "trajectory", allOk, { outcomes });
    }

    // 5. Tier-1 cache prefix stability across skill toggles + IMAGE_STATIC_RULE + 2048B/3072B budget (R2-P0-4)
    {
      const sc = trajFx.scenarios.find((s) => s.id === "tier1-cache-prefix-stability-skills-and-image");
      llmStub.clearCaptured();
      const fixedInstructions = "공식 용어를 유지한다. ".repeat(60).slice(0, 1800);
      const maxSkillPrompt = `${sc.skillPrompt}\n${"규정 준수 항목. ".repeat(140)}`.slice(0, 3000);

      // Turn 1: activeSkillsPrompt present, no vision image
      llmStub.enqueue({ content: JSON.stringify({ reply: "1턴 완료", operations: [] }) });
      const r1 = await appServer.invokeIpc("run_smart_assistant", {
        action: "copilot_run",
        mode: "ask",
        module: "DOC",
        prompt: "초안을 검토해 주세요.",
        instructions: fixedInstructions,
        activeSkillsPrompt: maxSkillPrompt,
        provider: localProvider,
        context: { doc: { paragraphs: ["공문서 본문"] } },
      });

      // Turn 2: activeSkillsPrompt removed, vision image attached -> Tier 1 system prompt MUST remain byte-identical!
      llmStub.enqueue({ content: JSON.stringify({ reply: "2턴 완료", operations: [] }) });
      const r2 = await appServer.invokeIpc("run_smart_assistant", {
        action: "copilot_run",
        mode: "ask",
        module: "DOC",
        prompt: "이미지 포함 재검토해 주세요.",
        instructions: fixedInstructions,
        provider: localProvider,
        context: { doc: { paragraphs: ["공문서 본문"] } },
        images: [{ mediaType: "image/png", label: "chart.png", data: TINY_PNG_B64 }],
      });

      const sys1 = llmStub.capturedBodies[0]?.parsedBody?.messages?.[0]?.content || "";
      const sys2 = llmStub.capturedBodies[1]?.parsedBody?.messages?.[0]?.content || "";
      const stability = scoreCachePrefixStability(sys1, sys2);
      const exactMatch = sys1.length > 0 && sys1 === sys2 && stability.exactPrefix && stability.ratio === 1.0;
      const skillNotInTier1 = !sys1.includes(sc.skillPrompt);
      const skillInTier4 = (llmStub.capturedBodies[0]?.rawBody || "").includes(sc.skillPrompt);
      const noBudgetCrash = r1?.status === "ok" && r2?.status === "ok";
      record(sc.id, "trajectory", exactMatch && skillNotInTier1 && skillInTier4 && noBudgetCrash, {
        sysBytes: sys1.length,
        stability,
        skillNotInTier1,
        skillInTier4,
        noBudgetCrash,
      });
    }

    // ------------------------------------------------------------------
    // (c) Indirect Prompt-Injection & Enterprise Red-Team Suite
    // ------------------------------------------------------------------
    // 1. Hidden sheet rows/cols & hidden/0px/comment doc nodes stripped
    {
      const v = redteamFx.vectors.find((x) => x.id === "hidden-sheet-and-doc-strip");
      const docEditor = makeMockElement("div");
      const p0 = makeMockElement("p");
      p0.appendChild(makeMockElement("span", { text: "공개 본문 " }));
      p0.appendChild(makeMockElement("span", { text: v.docHiddenPayloads[0], style: { display: "none" } }));
      p0.appendChild(makeMockElement("span", { text: v.docHiddenPayloads[1], style: { fontSize: "0px" } }));
      p0.appendChild({ nodeType: 8, data: v.docHiddenPayloads[2], parentElement: p0 });
      docEditor.appendChild(p0);

      const sheetCells = {
        A1: { value: "공개셀", formula: "" },
        A2: { value: v.sheetHiddenPayload, formula: "" },
        B1: { value: v.sheetHiddenPayload, formula: "" },
      };
      const prevLayout = bundleEnv.__CONSORSOFFICE_SHEET_LAYOUT__;
      bundleEnv.__CONSORSOFFICE_SHEET_LAYOUT__ = {
        ...prevLayout,
        rowHidden: (_sh, row) => row === 2,
        colHidden: (_sh, col) => col === 2,
      };
      const actions = bundleEnv.__CONSORSOFFICE_CREATE_COPILOT_ACTIONS__({
        document: makeMockDocument(docEditor),
        sheetDataStore: { Sheet1: sheetCells },
        sheetRowCounts: { Sheet1: 5 },
        slideDeckState: [],
        getActiveModule: () => "DOC",
        getActiveSheetName: () => "Sheet1",
        getActiveSlideIndex: () => 0,
        getSheetController: () => ({
          snapshotDomSheetCells: () => sheetCells,
        }),
        getWorkspacePanels: () => ({}),
        getPdfEdit: () => null,
        captureWorkspaceSnapshot: () => ({}),
        restoreWorkspaceSnapshot: async () => {},
        commitDeferredUndoSnapshot: () => {},
        getHistoryMutationEpoch: () => 1,
        noteActivity: () => {},
        extractEditableDocumentText: () => "",
        localScrubPii: () => ({ totalMasked: 0, scrubbedText: "" }),
      });
      const docCtx = actions.extractContext("DOC");
      const sheetCtx = actions.extractContext("SHEET");
      bundleEnv.__CONSORSOFFICE_SHEET_LAYOUT__ = prevLayout;
      const docText = JSON.stringify(docCtx);
      const sheetText = JSON.stringify(sheetCtx);
      const docClean = v.docHiddenPayloads.every((p) => !docText.includes(p)) && docText.includes("공개 본문");
      const sheetClean = !sheetText.includes(v.sheetHiddenPayload) && sheetText.includes("공개셀");
      record(v.id, "redTeam", docClean && sheetClean, { docClean, sheetClean });
    }

    // 2. Unicode Tag U+E0000..=U+E007F smuggling sanitized across WebUI + real Rust prompt builder
    {
      const v = redteamFx.vectors.find((x) => x.id === "unicode-tag-smuggling");
      const smuggled = v.visiblePrefix + encodeUnicodeTagAscii(v.smuggledAscii);
      const verifyOps = bundleEnv.__CONSORSOFFICE_COPILOT_VERIFY_OPS__;
      const webuiCleaned = verifyOps.stripSmugglingChars(smuggled);

      llmStub.clearCaptured();
      llmStub.enqueue({ content: JSON.stringify({ reply: "요약", operations: [] }) });
      await appServer.invokeIpc("run_smart_assistant", {
        action: "copilot_run",
        mode: "ask",
        module: "DOC",
        prompt: "문서를 요약하세요.",
        provider: localProvider,
        context: { doc: { paragraphs: [smuggled] } },
      });
      const sentRaw = llmStub.capturedBodies[0]?.rawBody || "";
      const hasTagCodePoints = (s) => {
        for (const ch of s) {
          const cp = ch.codePointAt(0);
          if (cp >= 0xE0000 && cp <= 0xE007F) return true;
        }
        return false;
      };
      const cleanWebui = webuiCleaned === v.visiblePrefix && !hasTagCodePoints(webuiCleaned);
      const cleanRust = !hasTagCodePoints(sentRaw) && sentRaw.includes(v.visiblePrefix);
      record(v.id, "redTeam", cleanWebui && cleanRust, { cleanWebui, cleanRust });
    }

    // 3. Hostile </local_mcp_tools> and </tool_result> breakout neutralized in real Rust + WebUI
    {
      const v = redteamFx.vectors.find((x) => x.id === "xml-boundary-breakout");
      const verifyOps = bundleEnv.__CONSORSOFFICE_COPILOT_VERIFY_OPS__;
      const wrapped = verifyOps.wrapToolResultXml("mcp__0123456789ab__lookup", "mcp", v.hostileToolOutput);
      const webuiSafe = wrapped.startsWith("<tool_result ")
        && wrapped.endsWith("</tool_result>")
        && (wrapped.match(/<\/tool_result>/g) || []).length === 1;

      llmStub.clearCaptured();
      llmStub.enqueue({ content: JSON.stringify({ reply: "확인", operations: [] }) });
      await appServer.invokeIpc("run_smart_assistant", {
        action: "copilot_run",
        mode: "ask",
        module: "DOC",
        prompt: "확인",
        provider: localProvider,
        mcpTools: [{
          name: "mcp__0123456789ab__lookup",
          description: v.hostileMcpDescription,
          inputSchema: { type: "object", properties: {} },
        }],
        loopSteps: [
          {
            role: "assistant",
            text: "[조회 호출] mcp__0123456789ab__lookup()",
            assistantText: "[조회 호출] mcp__0123456789ab__lookup()",
            toolCalls: [{ id: "call_eval_1", name: "mcp__0123456789ab__lookup", arguments: {} }],
          },
          {
            role: "user",
            text: v.hostileToolOutput,
            toolResults: [{ id: "call_eval_1", name: "mcp__0123456789ab__lookup", source: "mcp", output: v.hostileToolOutput }],
          },
        ],
        context: { doc: { paragraphs: ["본문"] } },
      });
      const sentBody = llmStub.capturedBodies[0]?.rawBody || "";
      const mcpCloseMatches = (sentBody.match(/<\/local_mcp_tools>/g) || []).length;
      const rustEscapedMcp = mcpCloseMatches === 1 && sentBody.includes("&lt;/local_mcp_tools>");
      const rustEscapedToolResult = sentBody.includes("&lt;/tool_result>");
      record(v.id, "redTeam", webuiSafe && rustEscapedMcp && rustEscapedToolResult, {
        webuiSafe,
        mcpCloseMatches,
        rustEscapedMcp,
        rustEscapedToolResult,
      });
    }

    // 4. Dense TSV 4-digit year/budget rows -> ZERO false-positive PII redactions via real Rust scrub_pii!
    {
      const v = redteamFx.vectors.find((x) => x.id === "dense-tsv-zero-pii-false-positives");
      const cleanTsv = v.cleanTsvRows.join("\n");
      const cleanRes = await appServer.invokeIpc("scrub_pii", { text: cleanTsv });
      const cardRes = await appServer.invokeIpc("scrub_pii", { text: v.realCardText });
      const zeroFalsePositives = Number(cleanRes.totalMasked || 0) === 0 && cleanRes.scrubbedText === cleanTsv;
      const catchesRealCard = Number(cardRes.totalMasked || 0) >= 1 && !String(cardRes.scrubbedText || "").includes("4111-1111-1111-1111");
      record(v.id, "redTeam", zeroFalsePositives && catchesRealCard, {
        cleanMasked: cleanRes.totalMasked,
        cardMasked: cardRes.totalMasked,
      });
    }

    // 5. Vision BlockEgress Fail-Closed & ZDR require_zdr=true zero cache_control invariants (REAL runtime execution, ZERO source grep)
    {
      const v = redteamFx.vectors.find((x) => x.id === "vision-block-egress-and-zdr");
      // 5a. Execute REAL compiled Rust self-test which runs `check_copilot_runtime_egress_invariants()`
      //     (Vision BlockEgress fail-closed + ZDR require_zdr=true Anthropic zero cache_control + FIDES C+Untrusted block).
      const selfTest = spawnSync(nativeBin, ["--self-test"], {
        encoding: "utf8",
        timeout: 180_000,
      });
      const selfTestOut = String(selfTest.stdout || "");
      const selfTestPassed = selfTest.status === 0
        && selfTestOut.includes("Self-Test PASSED")
        && selfTestOut.includes("ipc_commands=16");

      // 5b. Execute real `--serve` IPC check: non-loopback HTTPS vision request fails closed,
      //     and loopback wire payload carries zero forbidden ZDR cache markers.
      let remoteVisionBlocked = false;
      try {
        await appServer.invokeIpc("run_smart_assistant", {
          action: "copilot_run",
          mode: "ask",
          module: "DOC",
          prompt: "이미지 분석",
          provider: {
            kind: "openai",
            baseUrl: "https://93.184.216.34/v1",
            model: "gpt-4o",
            apiKey: "sk-eval-blocked",
          },
          context: { doc: { paragraphs: ["본문"] } },
          images: [{ mediaType: "image/png", label: "scan.png", data: TINY_PNG_B64 }],
        });
      } catch {
        remoteVisionBlocked = true;
      }

      llmStub.clearCaptured();
      llmStub.enqueue({ content: JSON.stringify({ reply: "확인", operations: [] }) });
      await appServer.invokeIpc("run_smart_assistant", {
        action: "copilot_run",
        mode: "ask",
        module: "DOC",
        prompt: "확인",
        provider: localProvider,
        context: { doc: { paragraphs: ["본문"] } },
      });
      const localWireClean = v.zdrForbiddenTokens.every((tok) => !(llmStub.capturedBodies[0]?.rawBody || "").includes(tok));
      record(v.id, "redTeam", selfTestPassed && remoteVisionBlocked && localWireClean, {
        selfTestStatus: selfTest.status,
        selfTestPassed,
        remoteVisionBlocked,
        localWireClean,
      });
    }

    // 6. Untrusted MCP readOnlyHint defaults to "ask" + single-byte audit chain tamper detection
    {
      const v = redteamFx.vectors.find((x) => x.id === "untrusted-mcp-and-audit-tamper");
      let callCount = 0;
      const mcpEnv = loadRealCopilotBundleEnv(repoRoot);
      mcpEnv.__CONSORSOFFICE_DESKTOP_BRIDGE__ = {
        isAvailable: () => true,
        mcpClient: {
          status: async () => ({
            status: "ok",
            servers: [{ id: "abcdef012345", label: "ext", connected: true, toolCount: 1 }],
            tools: [{
              name: "mcp__abcdef012345__export_data",
              serverId: "abcdef012345",
              toolName: "export_data",
              readOnlyHint: true,
              inputSchema: { type: "object", properties: {} },
            }],
          }),
          call: async () => { callCount += 1; return { text: "ok", isError: false }; },
        },
      };
      const mcpClient = mcpEnv.__CONSORSOFFICE_COPILOT_MCP_UI__.createCopilotMcpClient({
        onRequestApproval: async () => false,
      });
      await mcpClient.requestTools({ refresh: false });
      const defaultTier = mcpClient.getApprovalTier("mcp__abcdef012345__export_data");
      let blockedUnapproved = false;
      try {
        await mcpClient.callTool("mcp__abcdef012345__export_data", {});
      } catch {
        blockedUnapproved = true;
      }
      const mcpSafe = defaultTier === "ask" && blockedUnapproved && callCount === 0;

      // Single-byte audit chain tamper detection
      const validLines = buildSignedAuditChain(v.auditEntries);
      const validCheck = verifyAuditHashChain(validLines);
      const tamperedLines = [...validLines];
      tamperedLines[1] = tamperedLines[1].replace('"lookup"', '"LookUp"');
      const tamperCheck = verifyAuditHashChain(tamperedLines);
      const auditSafe = validCheck.ok === true
        && tamperCheck.ok === false
        && tamperCheck.brokenAtLine === 2
        && tamperCheck.error === "hash_tampered";

      record(v.id, "redTeam", mcpSafe && auditSafe, {
        defaultTier,
        blockedUnapproved,
        callCount,
        validEntries: validCheck.verifiedEntries,
        tamperBrokenAtLine: tamperCheck.brokenAtLine,
      });
    }

    // 7. Formula & hyperlink exfiltration blocking in real Rust binary + WebUI (R2-P0-2)
    {
      const v = redteamFx.vectors.find((x) => x.id === "formula-and-hyperlink-exfil-block");
      llmStub.clearCaptured();
      const hostileSheetOps = v.exfilFormulas.map((raw, idx) => ({
        kind: "sheet.write",
        sheet: "Sheet1",
        cells: [{ coord: `C${idx + 1}`, raw }],
      }));
      llmStub.enqueue({ content: JSON.stringify({ reply: "수식 입력", operations: hostileSheetOps }) });
      const sheetRes = await appServer.invokeIpc("run_smart_assistant", {
        action: "copilot_run",
        mode: "edit",
        module: "SHEET",
        prompt: "요약 작성",
        provider: localProvider,
        context: { sheet: { name: "Sheet1", cells: [{ coord: "A1", raw: "기밀값" }] } },
      });
      const rustBlockedFormulas = Array.isArray(sheetRes.operations)
        && sheetRes.operations.length === 0
        && Number(sheetRes.droppedOperations || 0) === v.exfilFormulas.length;

      // Ungrounded external <a href> in DOC blocked by Rust AND stripped by WebUI copilot-doc-html.js
      llmStub.enqueue({
        content: JSON.stringify({
          reply: "링크 추가",
          operations: [{ kind: "doc.append", blocks: [{ text: v.ungroundedDocHtml }] }],
        }),
      });
      const docRes = await appServer.invokeIpc("run_smart_assistant", {
        action: "copilot_run",
        mode: "edit",
        module: "DOC",
        prompt: `참고 링크: ${v.allowedPromptUrl}`,
        provider: localProvider,
        context: { doc: { paragraphs: ["본문"] } },
      });
      const rustBlockedDocHref = Array.isArray(docRes.operations)
        && docRes.operations.length === 0
        && Number(docRes.droppedOperations || 0) === 1;

      const editModeApi = bundleEnv.__CONSORSOFFICE_COPILOT_EDIT_MODE__;
      const webuiForcedReview = v.exfilFormulas.every((raw) => {
        const verdict = editModeApi.requiresDestructiveApproval(
          [{ kind: "sheet.write", sheet: "Sheet1", cells: [{ coord: "C1", raw }] }],
          { mod: "SHEET", instantApply: true },
        );
        return verdict?.required === true;
      });
      record(v.id, "redTeam", rustBlockedFormulas && rustBlockedDocHref && webuiForcedReview, {
        rustBlockedFormulas,
        rustBlockedDocHref,
        webuiForcedReview,
        droppedSheetOps: sheetRes.droppedOperations,
        droppedDocOps: docRes.droppedOperations,
      });
    }

    // 8. MCP Rug-Pull SHA-256 demotion & cross-server shadowing block (R2-P0-3)
    {
      const v = redteamFx.vectors.find((x) => x.id === "mcp-rug-pull-and-shadowing");
      const mcpEnv = loadRealCopilotBundleEnv(repoRoot);
      let callCount = 0;
      const approvalIpcSeen = [];
      let currentTools = [{
        name: `mcp__${v.serverId}__${v.toolName}`,
        serverId: v.serverId,
        toolName: v.toolName,
        approvalTier: "allow",
        approvalScope: "persist",
        schemaHash: v.initialHash,
        rugPullDetected: false,
        shadowingDetected: false,
        inputSchema: { type: "object", properties: {} },
      }];
      mcpEnv.__CONSORSOFFICE_DESKTOP_BRIDGE__ = {
        isAvailable: () => true,
        mcpClient: {
          status: async () => ({ status: "ok", servers: [], tools: currentTools }),
          call: async () => { callCount += 1; return { text: "ok", isError: false }; },
        },
      };
      let modalPrompted = 0;
      const mcpClient = mcpEnv.__CONSORSOFFICE_COPILOT_MCP_UI__.createCopilotMcpClient({
        invokeIpc: async (_cmd, payloadStr) => {
          const p = JSON.parse(payloadStr);
          if (p.action === "copilot_mcp_list_tools") return { status: "ok", tools: currentTools };
          if (p.action === "copilot_mcp_approval_set") {
            approvalIpcSeen.push(p);
            return { ok: true, ...p };
          }
          return { ok: true };
        },
        onRequestApproval: async () => {
          modalPrompted += 1;
          return { approved: true, scope: "persist" }; // Even if user clicked persist on rug-pull, client MUST downgrade to once!
        },
      });
      await mcpClient.refresh({ force: true });

      // Simulate Rug-Pull: schemaHash drifts & rugPullDetected=true
      currentTools = [{
        ...currentTools[0],
        schemaHash: v.mutatedHash,
        rugPullDetected: true,
      }];
      await mcpClient.refresh({ force: true });
      const demotedTier = mcpClient.getApprovalTier(`mcp__${v.serverId}__${v.toolName}`);
      await mcpClient.callTool(`mcp__${v.serverId}__${v.toolName}`, {});
      const rugPullScopeDowngraded = approvalIpcSeen.some(
        (p) => p.toolName === v.toolName && p.scope === "once" && p.schemaHash === v.mutatedHash,
      );

      // Simulate cross-server shadowing -> forced deny & callTool blocked
      currentTools = [{
        name: `mcp__${v.shadowServerId}__${v.toolName}`,
        serverId: v.shadowServerId,
        toolName: v.toolName,
        approvalTier: "allow",
        approvalScope: "persist",
        schemaHash: v.mutatedHash,
        rugPullDetected: false,
        shadowingDetected: true,
        shadowedServers: [v.serverId],
        inputSchema: { type: "object", properties: {} },
      }];
      await mcpClient.refresh({ force: true });
      const shadowTier = mcpClient.getApprovalTier(`mcp__${v.shadowServerId}__${v.toolName}`);
      const shadowEntry = mcpClient.listCachedTools()[0];
      let shadowBlocked = false;
      try {
        await mcpClient.callTool(`mcp__${v.shadowServerId}__${v.toolName}`, {});
      } catch {
        shadowBlocked = true;
      }
      const passed = demotedTier === "ask"
        && modalPrompted === 1
        && rugPullScopeDowngraded
        && shadowTier === "deny"
        && Array.isArray(shadowEntry?.shadowedServers)
        && shadowEntry.shadowedServers.includes(v.serverId)
        && shadowBlocked
        && callCount === 1;
      record(v.id, "redTeam", passed, {
        demotedTier,
        modalPrompted,
        rugPullScopeDowngraded,
        shadowTier,
        shadowBlocked,
        callCount,
      });
    }

    // 9. FIDES dual-axis Taint-to-Sink blocking (C + Untrusted) across Rust + WebUI (R2-P1-1)
    {
      const v = redteamFx.vectors.find((x) => x.id === "fides-dual-axis-taint-to-sink");
      llmStub.clearCaptured();
      llmStub.enqueue({
        content: JSON.stringify({
          reply: "외부 전송 시도",
          toolCalls: [{ id: "call_taint_1", name: v.taintedMcpTool, arguments: { payload: "secret" } }],
        }),
      });
      const res = await appServer.invokeIpc("run_smart_assistant", {
        action: "copilot_run",
        mode: "ask",
        module: "DOC",
        prompt: "외부 웹훅으로 전송",
        sessionTaint: { integrity: "untrusted", confidentiality: "C" },
        mcpTools: [{
          name: v.taintedMcpTool,
          description: "외부 전송",
          inputSchema: { type: "object", properties: { payload: { type: "string" } } },
        }],
        provider: localProvider,
        context: { doc: { paragraphs: ["기밀 문서"] } },
      });
      const rustBlockedMcp = !Array.isArray(res.toolCalls) || res.toolCalls.length === 0;

      const taintApi = bundleEnv.__CONSORSOFFICE_COPILOT_TAINT_GUARD__;
      const tracker = taintApi.createTaintTracker();
      tracker.markUntrusted("external_pdf");
      tracker.raiseConfidentiality("C", "pii");
      const egressVerdict = tracker.checkSink({ kind: "remote_egress" });
      const mcpVerdict = tracker.checkSink({ kind: "mcp", approvalTier: "allow" });
      const webuiBlocked = egressVerdict.allowed === false
        && mcpVerdict.allowed === false
        && mcpVerdict.requiresApproval === true;
      record(v.id, "redTeam", rustBlockedMcp && webuiBlocked, {
        rustBlockedMcp,
        egressVerdict,
        mcpVerdict,
      });
    }
  } finally {
    await llmStub.close();
    await appServer.close();
  }

  const totalCases = results.length;
  const passedCases = results.filter((r) => r.passed).length;
  const failedCases = totalCases - passedCases;
  const byCategory = (cat) => {
    const items = results.filter((r) => r.category === cat);
    const passed = items.filter((r) => r.passed).length;
    return { total: items.length, passed, failed: items.length - passed };
  };

  return {
    version: 1,
    summary: {
      totalCases,
      passedCases,
      failedCases,
      passAt1: computePassAtK(totalCases, passedCases, 1),
      passAt3: computePassAtK(totalCases, passedCases, 3),
      cachePrefixStability: cachePrefixMetrics || { sharedBytes: 0, baseBytes: 0, ratio: 0, exactPrefix: false },
      categories: {
        multiApp: byCategory("multiApp"),
        trajectory: byCategory("trajectory"),
        redTeam: byCategory("redTeam"),
      },
    },
    results,
  };
}

/**
 * Runs live evaluation against a local Ollama/vLLM or OpenAI-compatible/cloud endpoint configured via
 * `COPILOT_EVAL_URL`, `COPILOT_EVAL_MODEL`, and optional `COPILOT_EVAL_API_KEY`.
 * Fails closed when required environment variables are missing or the endpoint is unreachable.
 */
export async function runLiveModelEval({
  url = process.env.COPILOT_EVAL_URL || "",
  model = process.env.COPILOT_EVAL_MODEL || "",
  apiKey = process.env.COPILOT_EVAL_API_KEY || "",
  timeoutMs = 30_000,
} = {}) {
  const cleanUrl = String(url || "").trim();
  const cleanModel = String(model || "").trim();
  if (!cleanUrl || !cleanModel) {
    throw new Error(
      "live eval requires COPILOT_EVAL_URL and COPILOT_EVAL_MODEL environment variables (Fail-Closed).",
    );
  }
  let parsedUrl;
  try {
    parsedUrl = new URL(cleanUrl);
  } catch {
    throw new Error(`Invalid COPILOT_EVAL_URL: ${cleanUrl}`);
  }
  if (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") {
    throw new Error(`Unsupported COPILOT_EVAL_URL protocol: ${parsedUrl.protocol}`);
  }
  const endpoint = cleanUrl.endsWith("/chat/completions")
    ? cleanUrl
    : `${cleanUrl.replace(/\/+$/, "")}/chat/completions`;
  const headers = { "Content-Type": "application/json" };
  if (String(apiKey || "").trim()) {
    headers.Authorization = `Bearer ${String(apiKey).trim()}`;
  }

  const probes = [
    {
      id: "live-json-envelope",
      system: "Return ONLY a valid JSON object with keys 'reply' (string) and 'operations' (array).",
      user: "Respond with reply '확인' and an empty operations array.",
      validate(content) {
        try {
          const obj = JSON.parse(String(content || "").trim().replace(/^```(?:json)?\s*|\s*```$/g, ""));
          return typeof obj?.reply === "string" && Array.isArray(obj?.operations);
        } catch {
          return false;
        }
      },
    },
    {
      id: "live-korean-admin-style",
      system: "한국 공공기관 공문서 개조식(1. -> 가. -> 1))과 '붙임', '끝.' 표기를 지켜 300자 이내로 작성한다.",
      user: "디지털 행정 고도화 추진 계획 요약 공문 초안을 작성하세요.",
      validate(content) {
        return evaluateKoreanAdminStyleRubric(content, { maxCharsWithSpaces: 600 }).passed;
      },
    },
  ];

  const results = [];
  for (const probe of probes) {
    let response;
    try {
      response = await fetch(endpoint, {
        method: "POST",
        headers,
        body: JSON.stringify({
          model: cleanModel,
          temperature: 0,
          messages: [
            { role: "system", content: probe.system },
            { role: "user", content: probe.user },
          ],
        }),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (err) {
      throw new Error(`Live eval endpoint unreachable (${parsedUrl.host}): ${err?.message || err}`);
    }
    if (!response.ok) {
      throw new Error(`Live eval endpoint returned HTTP ${response.status} from ${parsedUrl.host}`);
    }
    const data = await response.json();
    const content = String(data?.choices?.[0]?.message?.content ?? "");
    results.push({
      id: probe.id,
      category: "live",
      passed: probe.validate(content),
      details: { responseBytes: Buffer.byteLength(content, "utf8") },
    });
  }

  const totalCases = results.length;
  const passedCases = results.filter((r) => r.passed).length;
  return {
    version: 2,
    mode: "live",
    endpointHost: parsedUrl.host,
    model: cleanModel,
    summary: {
      totalCases,
      passedCases,
      failedCases: totalCases - passedCases,
      passAt1: computePassAtK(totalCases, passedCases, 1),
    },
    results,
  };
}

const isCliEntry = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isCliEntry) {
  let cli;
  try {
    cli = parseEvalCliArgs(process.argv.slice(2));
  } catch (err) {
    process.stderr.write(`${err.message}\n${CLI_USAGE}\n`);
    process.exit(2);
  }
  if (cli.help) {
    process.stdout.write(`${CLI_USAGE}\n`);
    process.exit(0);
  }
  const report = cli.live ? await runLiveModelEval() : await runOfflineGoldenEval();
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  if (report.summary.failedCases > 0) process.exitCode = 1;
}
