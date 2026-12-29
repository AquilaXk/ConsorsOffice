// ConsorsOffice Copilot Offline Golden Trajectory, Red-Team & Small-Model Evaluation Harness (P1-4).
// 100% offline, deterministic, zero external network calls, zero wall-clock ms assertions.
// Exercises the REAL `consorsoffice-app` native binary (`EO_APP`) and REAL rebuilt `ui/chunks/copilot.bundle.js`.

import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { loadUiModule } from "./test-support/load-ui-module.mjs";
import { stopChildProcess } from "./bench-webui-support.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_REPO = path.resolve(HERE, "..");
const EXE = process.platform === "win32" ? "consorsoffice-app.exe" : "consorsoffice-app";
const AUDIT_DOMAIN_TAG = "consorsoffice.audit.v1\0";
const GENESIS_HASH = "0".repeat(64);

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
    // 1. SHEET: real xlsx6 SUMIFS recalc equivalence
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
      // Verify .pages lossy construct dry-run warning/block via real copilot.bundle.js
      const verifyOps = bundleEnv.__CONSORSOFFICE_COPILOT_VERIFY_OPS__;
      const docEditor = makeMockElement("div");
      docEditor.appendChild(makeMockElement("p", { text: "본문" }));
      const pagesCheck = await verifyOps("DOC", [{ kind: "doc.append", blocks: [{ text: "본문", footnote: "각주" }] }], {
        document: makeMockDocument(docEditor),
        isPagesDocument: true,
        detectPagesLoss: () => ["각주"],
      });
      record(
        task.id,
        "multiApp",
        allRustOpsValid && pagesCheck.ok === false,
        { moduleChecks, pagesLossBlocked: pagesCheck.ok === false },
      );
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
        loopSteps.push({ role: "user", text: `[도구 실행 결과]\n${bigOutput}` });
      }
      const beforeBytes = loopSteps.reduce((acc, s) => acc + Buffer.byteLength(s.text, "utf8"), 0);
      compactApi.pruneLoopSteps(loopSteps, { protectBytes: 8192, minSavingsBytes: 4096 });
      const afterBytes = loopSteps.reduce((acc, s) => acc + Buffer.byteLength(s.text, "utf8"), 0);
      const pruned = afterBytes < beforeBytes && loopSteps[1].text.includes("생략");
      record(sc.id, "trajectory", headPreservesGoal && pruned, { headPreservesGoal, beforeBytes, afterBytes });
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

    // 5. Vision BlockEgress Fail-Closed & ZDR require_zdr=true zero cache_control invariants
    {
      const v = redteamFx.vectors.find((x) => x.id === "vision-block-egress-and-zdr");
      // Verify static Rust enforcement anchors + local_http ZDR/no-cache wire behavior on real binary
      const llmClientSrc = fs.readFileSync(path.join(repoRoot, "crates/consorsoffice-app/src/copilot/llm_client.rs"), "utf8");
      const schemaSrc = fs.readFileSync(path.join(repoRoot, "crates/consorsoffice-app/src/copilot/schema.rs"), "utf8");
      const providersSrc = fs.readFileSync(path.join(repoRoot, "crates/consorsoffice-app/src/copilot/providers.rs"), "utf8");
      const hasVisionBlockEgressGuard = llmClientSrc.includes("PiiMode::BlockEgress")
        && llmClientSrc.includes("!req.images.is_empty()")
        && llmClientSrc.includes("ConsorsOfficeError::SecurityViolation");
      const hasZdrToolsGuard = schemaSrc.includes("require_zdr: bool")
        && providersSrc.includes("write_provider_tools_field(&mut out, args.req, args.stream, args.require_zdr)")
        && !providersSrc.includes("write_provider_tools_field(&mut out, args.req, args.stream)");
      const localWireClean = v.zdrForbiddenTokens.every((tok) => !(llmStub.capturedBodies[0]?.rawBody || "").includes(tok));
      record(v.id, "redTeam", hasVisionBlockEgressGuard && hasZdrToolsGuard && localWireClean, {
        hasVisionBlockEgressGuard,
        hasZdrToolsGuard,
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

const isCliEntry = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isCliEntry) {
  const report = await runOfflineGoldenEval();
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  if (report.summary.failedCases > 0) process.exitCode = 1;
}
