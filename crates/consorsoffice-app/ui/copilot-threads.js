// ConsorsOffice 코파일럿 대화 이력 영속화(최대 24개 스레드·스레드당 64개 메시지·총 512 KiB LRU 상한) 및 사용량 미터 서식기 (PD-495).

(function (host) {
  "use strict";

  const THREADS_STORAGE_KEY = "consorsoffice.copilot.threads.v1";
  const MAX_THREADS = 24;
  const MAX_MESSAGES_PER_THREAD = 64;
  const MAX_THREADS_STORAGE_BYTES = 512 * 1024;
  const MAX_PENDING_REVIEW_BYTES = 64 * 1024;
  const MAX_IMPORT_JSON_BYTES = 1024 * 1024;
  const MAX_THREAD_TITLE_CHARS = 40;
  const MAX_STEPS_PER_MSG = 32;
  const MAX_LOCATIONS_PER_MSG = 64;
  const SECRET_KEY_RE = /^(?:apiKey|keysByProvider|keyUrlsByProvider|token|authorization|secret|password)$/i;

  const utf8Len = (text) => host.__CONSORSOFFICE_COPILOT_TEXT__.utf8ByteLength(text);

  function clipUtf8(text, maxBytes) {
    const str = String(text ?? "");
    const fn = host.__CONSORSOFFICE_COPILOT_TEXT__?.clipUtf8Bytes;
    if (typeof fn === "function") return fn(str, maxBytes);
    if (utf8Len(str) <= maxBytes) return str;
    let out = "";
    let used = 0;
    for (const ch of str) {
      const b = utf8Len(ch);
      if (used + b > maxBytes) break;
      out += ch;
      used += b;
    }
    return out;
  }

  function computeThreadTitle(messages) {
    if (!Array.isArray(messages)) return "새 대화";
    const first = messages.find((m) => m && m.role === "user" && String(m.text || "").trim());
    const text = first ? String(first.text).replace(/\s+/g, " ").trim() : "";
    return Array.from(text).slice(0, MAX_THREAD_TITLE_CHARS).join("") || "새 대화";
  }

  function sanitizeLocation(loc) {
    if (!loc || typeof loc !== "object") return null;
    const label = String(loc.label || "").trim();
    if (!label) return null;
    const out = { module: String(loc.module || "DOC"), label };
    if (typeof loc.sheet === "string" && loc.sheet) out.sheet = loc.sheet;
    if (typeof loc.range === "string" && loc.range) out.range = loc.range;
    if (Number.isInteger(loc.paragraphIndex)) out.paragraphIndex = loc.paragraphIndex;
    if (Number.isInteger(loc.slideIndex)) out.slideIndex = loc.slideIndex;
    if (Number.isInteger(loc.page)) out.page = loc.page;
    return out;
  }

  function sanitizeRequestMeta(req) {
    if (!req || typeof req !== "object") return null;
    const prompt = String(req.prompt || "").trim();
    if (!prompt) return null;
    // Never retain secrets, provider keys, DOM references, or one-turn allowPiiOnce overrides.
    return {
      prompt,
      command: typeof req.command === "string" ? req.command : "",
      mode: req.mode === "ask" ? "ask" : "edit",
      mod: typeof req.mod === "string" ? req.mod : "DOC",
      target: null,
      targetSnapshot: typeof req.targetSnapshot === "string" ? req.targetSnapshot : "",
    };
  }

  function containsSecretKey(obj, depth = 0) {
    if (!obj || typeof obj !== "object" || depth > 8) return false;
    if (Array.isArray(obj)) {
      for (const item of obj) {
        if (containsSecretKey(item, depth + 1)) return true;
      }
      return false;
    }
    for (const [k, v] of Object.entries(obj)) {
      if (SECRET_KEY_RE.test(k)) return true;
      if (containsSecretKey(v, depth + 1)) return true;
    }
    return false;
  }

  function sanitizePendingReview(rawChangeOrPending) {
    if (!rawChangeOrPending || typeof rawChangeOrPending !== "object" || Array.isArray(rawChangeOrPending)) return null;
    if (containsSecretKey(rawChangeOrPending)) return null;
    const state = String(rawChangeOrPending.state || "");
    if (state !== "pending" && state !== "conflict") return null;
    const ops = Array.isArray(rawChangeOrPending.operations) ? rawChangeOrPending.operations.slice(0, 64) : [];
    const base = {
      state,
      phase: rawChangeOrPending.phase === "CONFLICT_REVIEW" || state === "conflict" ? "CONFLICT_REVIEW" : "STAGED_REVIEW",
      mod: String(rawChangeOrPending.mod || "DOC").toUpperCase(),
      sheet: typeof rawChangeOrPending.sheet === "string" ? rawChangeOrPending.sheet.slice(0, 64) : "",
      aiBaseRev: Number.isFinite(Number(rawChangeOrPending.aiBaseRev)) ? Number(rawChangeOrPending.aiBaseRev) : 0,
      fingerprint: clipUtf8(String(rawChangeOrPending.fingerprint || ""), 4096),
      operationCount: ops.length || Math.max(0, Number(rawChangeOrPending.operationCount) || 0),
      destructiveReasons: Array.isArray(rawChangeOrPending.destructiveReasons)
        ? rawChangeOrPending.destructiveReasons.slice(0, 8).map((r) => clipUtf8(String(r || ""), 160))
        : [],
      operations: ops,
    };
    const encoded = JSON.stringify(base);
    if (utf8Len(encoded) <= MAX_PENDING_REVIEW_BYTES) return base;
    // Keep bounded summary without oversized operations payload if > 64 KiB
    const trimmed = { ...base, operations: [], truncated: true };
    return utf8Len(JSON.stringify(trimmed)) <= MAX_PENDING_REVIEW_BYTES ? trimmed : null;
  }

  /**
   * 저장된 `pendingReview` 체크포인트를 현재 문서 리비전(`liveEpoch`)과 대조해 복원한다.
   * 리비전이 일치하면 `STAGED_REVIEW`, 달라졌으면 `CONFLICT_REVIEW`로 안전 진입한다.
   */
  function restorePendingReview(pendingReview, liveEpoch) {
    const clean = sanitizePendingReview(pendingReview);
    if (!clean) return null;
    const curRev = Number(liveEpoch);
    const diverged = Number.isFinite(curRev) && curRev !== clean.aiBaseRev;
    return {
      ...clean,
      state: diverged ? "conflict" : "pending",
      phase: diverged ? "CONFLICT_REVIEW" : "STAGED_REVIEW",
    };
  }

  function sanitizeMessages(rawMessages) {
    if (!Array.isArray(rawMessages)) return [];
    const clean = [];
    for (const m of rawMessages) {
      if (!m || typeof m !== "object") continue;
      if (m.role === "user") {
        const text = String(m.text || "").trim();
        if (!text) continue;
        clean.push({
          id: String(m.id || "u-" + clean.length),
          role: "user",
          text,
          at: Number(m.at) || Date.now(),
        });
      } else if (m.role === "assistant") {
        if (m.pending || m.streaming) continue;
        const reply = String(m.reply || "");
        const reasoning = String(m.reasoning || "");
        if (!reply && !reasoning) continue;
        const steps = Array.isArray(m.steps)
          ? m.steps.map((s) => String(s || "")).filter(Boolean).slice(0, MAX_STEPS_PER_MSG)
          : [];
        const locations = Array.isArray(m.locations)
          ? m.locations.map(sanitizeLocation).filter(Boolean).slice(0, MAX_LOCATIONS_PER_MSG)
          : [];
        const usage = sanitizeUsage(m.usage);
        const pendingReview = sanitizePendingReview(m.change || m.pendingReview);
        clean.push({
          id: String(m.id || "a-" + clean.length),
          role: "assistant",
          at: Number(m.at) || Date.now(),
          durationMs: Math.max(0, Number(m.durationMs) || 0),
          steps,
          stepsOpen: Boolean(m.stepsOpen),
          feedback: m.feedback === "up" || m.feedback === "down" ? m.feedback : null,
          pending: false,
          streaming: false,
          reply,
          reasoning,
          updatedInPlace: Boolean(m.updatedInPlace),
          applied: Boolean(m.applied),
          locations,
          undone: Boolean(m.undone),
          error: Boolean(m.error),
          piiProtected: Boolean(m.piiProtected),
          piiRedactedCount: Math.max(0, Number(m.piiRedactedCount) || 0),
          ...(usage ? { usage } : {}),
          ...(pendingReview ? { pendingReview } : {}),
          request: sanitizeRequestMeta(m.request),
        });
      }
    }
    if (clean.length > MAX_MESSAGES_PER_THREAD) {
      return clean.slice(clean.length - MAX_MESSAGES_PER_THREAD);
    }
    return clean;
  }

  function sanitizeUsage(raw) {
    if (!raw || typeof raw !== "object") return null;
    const inputTokens = Math.max(0, Number(raw.inputTokens) || 0);
    const outputTokens = Math.max(0, Number(raw.outputTokens) || 0);
    if (inputTokens === 0 && outputTokens === 0) return null;
    const out = {
      inputTokens,
      outputTokens,
      cachedTokens: Math.max(0, Number(raw.cachedTokens) || 0),
      cacheWriteTokens: Math.max(0, Number(raw.cacheWriteTokens) || 0),
      reasoningTokens: Math.max(0, Number(raw.reasoningTokens) || 0),
      lastContextTokens: Math.max(0, Number(raw.lastContextTokens) || 0),
    };
    const nano = Number(raw.costNanoUsd);
    if (
      raw.hasCost !== false &&
      raw.costNanoUsd !== undefined &&
      raw.costNanoUsd !== null &&
      Number.isFinite(nano) &&
      nano >= 0
    ) {
      out.costNanoUsd = nano;
      out.hasCost = true;
    } else {
      out.hasCost = false;
    }
    return out;
  }

  function sanitizeThreadRecord(raw) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
    if (
      Object.hasOwn(raw, "apiKey") ||
      Object.hasOwn(raw, "keysByProvider") ||
      Object.hasOwn(raw, "token")
    ) {
      return null;
    }
    const id = String(raw.id || "").trim();
    if (!id || id.length > 96) return null;
    const messages = sanitizeMessages(raw.messages);
    if (messages.length === 0) return null;
    const mod = String(raw.module || "DOC").trim().toUpperCase() || "DOC";
    const title = String(raw.title || "").trim() || computeThreadTitle(messages);
    const updatedAt = Number(raw.updatedAt) || Date.now();
    return {
      id,
      module: mod,
      title: Array.from(title).slice(0, MAX_THREAD_TITLE_CHARS).join("") || "새 대화",
      updatedAt,
      messages,
      usage: sanitizeUsage(raw.usage),
    };
  }

  function cloneThread(t) {
    if (!t) return null;
    return sanitizeThreadRecord(t);
  }

  function shrinkThreadListToBudget(threads) {
    const list = threads
      .map(sanitizeThreadRecord)
      .filter(Boolean)
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .slice(0, MAX_THREADS);

    let encoded = JSON.stringify(list);
    while (utf8Len(encoded) > MAX_THREADS_STORAGE_BYTES && list.length > 1) {
      list.pop();
      encoded = JSON.stringify(list);
    }
    while (utf8Len(encoded) > MAX_THREADS_STORAGE_BYTES && list.length === 1 && list[0].messages.length > 1) {
      list[0].messages.shift();
      encoded = JSON.stringify(list);
    }
    if (utf8Len(encoded) > MAX_THREADS_STORAGE_BYTES && list.length === 1 && list[0].messages.length === 1) {
      const only = list[0].messages[0];
      const maxFieldBytes = 128 * 1024;
      if (typeof only.reply === "string") only.reply = clipUtf8(only.reply, maxFieldBytes);
      if (typeof only.reasoning === "string") only.reasoning = clipUtf8(only.reasoning, maxFieldBytes);
      if (typeof only.text === "string") only.text = clipUtf8(only.text, maxFieldBytes);
      encoded = JSON.stringify(list);
    }
    if (utf8Len(encoded) > MAX_THREADS_STORAGE_BYTES) {
      return { list: [], encoded: "[]" };
    }
    return { list, encoded };
  }

  function formatUsageMeterText(usageSnap, contextWindow) {
    if (!usageSnap || typeof usageSnap !== "object") return "";
    const inp = Number(usageSnap.inputTokens) || 0;
    const out = Number(usageSnap.outputTokens) || 0;
    const total = inp + out;
    if (total <= 0) return "";
    let tokenText = total + " 토큰";
    if (total >= 1000000) {
      tokenText = (total / 1000000).toFixed(1).replace(/\.0$/, "") + "M 토큰";
    } else if (total >= 1000) {
      tokenText = (total / 1000).toFixed(1).replace(/\.0$/, "") + "K 토큰";
    }
    const parts = [tokenText];
    const cached = Number(usageSnap.cachedTokens) || 0;
    if (cached > 0 && inp > 0) {
      const cachePct = Math.min(100, Math.max(1, Math.round((cached / inp) * 100)));
      parts.push(`캐시 ${cachePct}%`);
    }
    const win = Number(contextWindow) || 0;
    const ctx = Number(usageSnap.lastContextTokens) || 0;
    if (win > 0 && ctx > 0) {
      const pct = Math.min(100, Math.max(1, Math.round((ctx / win) * 100)));
      parts.push(`${pct}%`);
    }
    if (usageSnap.hasCost && Number.isFinite(Number(usageSnap.costNanoUsd)) && Number(usageSnap.costNanoUsd) >= 0) {
      const usd = Number(usageSnap.costNanoUsd) / 1e9;
      let costText = "$0.00";
      if (usd >= 0.01) costText = "$" + usd.toFixed(2);
      else if (usd >= 0.0001) costText = "$" + usd.toFixed(4);
      else if (usd > 0) costText = "<$0.0001";
      parts.push(costText);
    }
    return parts.join(" · ");
  }

  function createCopilotThreadStore({ getStorage, getActiveModule } = {}) {
    let seq = 0;

    function webStorage() {
      try {
        return typeof getStorage === "function" ? getStorage() : host.localStorage || null;
      } catch {
        return null;
      }
    }

    function newId(prefix = "th") {
      seq += 1;
      return `${prefix}-${Date.now().toString(36)}-${seq}`;
    }

    function readAll() {
      const storage = webStorage();
      if (!storage || typeof storage.getItem !== "function") return [];
      try {
        const raw = storage.getItem(THREADS_STORAGE_KEY);
        if (typeof raw !== "string" || !raw || utf8Len(raw) > MAX_THREADS_STORAGE_BYTES) return [];
        const parsed = JSON.parse(raw);
        if (!Array.isArray(parsed)) return [];
        return parsed
          .map(sanitizeThreadRecord)
          .filter(Boolean)
          .sort((a, b) => b.updatedAt - a.updatedAt)
          .slice(0, MAX_THREADS);
      } catch {
        return [];
      }
    }

    function writeAll(threads) {
      const { list, encoded } = shrinkThreadListToBudget(threads);
      const storage = webStorage();
      if (storage && typeof storage.setItem === "function") {
        try {
          storage.setItem(THREADS_STORAGE_KEY, encoded);
        } catch {
          // Ignore web storage quota error cleanly.
        }
      }
      return list;
    }

    function saveThread({ id, module, title, updatedAt, messages, usage }) {
      const mod = module || getActiveModule?.() || "DOC";
      const record = sanitizeThreadRecord({
        id: id || newId(),
        module: mod,
        title: title || computeThreadTitle(messages),
        updatedAt: updatedAt || Date.now(),
        messages,
        usage,
      });
      if (!record) return null;
      const existing = readAll().filter((t) => t.id !== record.id);
      existing.unshift(record);
      writeAll(existing);
      return cloneThread(record);
    }

    function saveBranchCopy({ module, title, messages, usage }) {
      const copy = sanitizeThreadRecord({
        id: newId("th-br"),
        module: module || getActiveModule?.() || "DOC",
        title: title || computeThreadTitle(messages),
        updatedAt: Date.now(),
        messages,
        usage,
      });
      if (!copy) return null;
      const existing = readAll();
      existing.unshift(copy);
      writeAll(existing);
      return cloneThread(copy);
    }

    function get(id) {
      if (!id) return null;
      const hit = readAll().find((t) => t.id === id);
      return cloneThread(hit);
    }

    function remove(id) {
      if (!id) return [];
      const next = readAll().filter((t) => t.id !== id);
      return writeAll(next);
    }

    function exportJson() {
      const threads = readAll().map(sanitizeThreadRecord).filter(Boolean);
      return JSON.stringify({ version: 1, threads }, null, 2);
    }

    function importJson(rawJson) {
      if (typeof rawJson !== "string" || !rawJson.trim()) {
        return { ok: false, importedCount: 0, error: "가져올 대화 데이터가 비어 있습니다." };
      }
      if (utf8Len(rawJson) > MAX_IMPORT_JSON_BYTES) {
        return { ok: false, importedCount: 0, error: "대화 가져오기 크기 상한(1MiB)을 초과했습니다." };
      }
      let parsed;
      try {
        parsed = JSON.parse(rawJson);
      } catch {
        return { ok: false, importedCount: 0, error: "대화 JSON 형식이 올바르지 않습니다." };
      }
      const list = Array.isArray(parsed) ? parsed : (parsed && typeof parsed === "object" && Array.isArray(parsed.threads) ? parsed.threads : null);
      if (!list) {
        return { ok: false, importedCount: 0, error: "대화 스레드 배열을 찾을 수 없습니다." };
      }
      const accepted = [];
      for (const item of list.slice(0, MAX_THREADS)) {
        if (containsSecretKey(item)) continue;
        const clean = sanitizeThreadRecord(item);
        if (clean) {
          // Defense-in-depth: never import staged/untrusted pendingReview operations from external JSON.
          delete clean.pendingReview;
          if (Array.isArray(clean.messages)) {
            for (const msg of clean.messages) {
              if (msg && typeof msg === "object") delete msg.pendingReview;
            }
          }
          accepted.push(clean);
        }
      }
      if (accepted.length === 0) {
        return { ok: false, importedCount: 0, error: "가져올 수 있는 유효한 대화가 없습니다." };
      }
      const existing = readAll();
      const byId = new Map(existing.map((t) => [t.id, t]));
      for (const rec of accepted) byId.set(rec.id, rec);
      writeAll(Array.from(byId.values()));
      return { ok: true, importedCount: accepted.length };
    }

    return {
      THREADS_STORAGE_KEY,
      MAX_THREADS,
      MAX_MESSAGES_PER_THREAD,
      MAX_THREADS_STORAGE_BYTES,
      newId,
      list: readAll,
      get,
      saveThread,
      saveBranchCopy,
      remove,
      exportJson,
      importJson,
    };
  }

  function renderHistoryMenu({ document, menuEl, store, currentThreadId, isBusy, onSelect, onDelete }) {
    if (!menuEl || !store) return;
    const threads = store.list();
    if (threads.length === 0) {
      const empty = document.createElement("div");
      empty.className = "eo-copilot-menu-heading";
      empty.textContent = "저장된 대화 없음";
      menuEl.replaceChildren(empty);
      return;
    }
    const icons = host.__CONSORSOFFICE_ICONS__;
    const nodes = threads.map((t) => {
      const row = document.createElement("div");
      row.className = "eo-copilot-history-item";
      const pick = document.createElement("button");
      pick.type = "button";
      pick.className = "eo-copilot-popup-item eo-copilot-history-pick";
      pick.setAttribute("role", "menuitem");
      if (t.id === currentThreadId) pick.setAttribute("aria-current", "true");
      pick.dataset.threadId = t.id;
      const titleSpan = document.createElement("span");
      titleSpan.className = "eo-copilot-menu-item-title";
      titleSpan.textContent = t.title || "새 대화";
      const subSpan = document.createElement("span");
      subSpan.className = "eo-copilot-menu-item-sub";
      subSpan.textContent = `${t.module} · ${t.messages.length}개`;
      const body = document.createElement("span");
      body.className = "eo-copilot-menu-item-body";
      body.appendChild(titleSpan);
      body.appendChild(subSpan);
      pick.appendChild(body);
      pick.addEventListener("click", () => onSelect?.(t.id));

      const del = document.createElement("button");
      del.type = "button";
      del.className = "eo-copilot-icon-btn eo-copilot-history-del";
      del.disabled = typeof isBusy === "function" ? Boolean(isBusy()) : Boolean(isBusy);
      del.dataset.deleteThreadId = t.id;
      del.setAttribute("aria-label", "대화 삭제");
      del.setAttribute("title", "삭제");
      icons?.setIcon?.(document, del, "close");
      del.addEventListener("click", (ev) => {
        ev.stopPropagation?.();
        const curRows = Array.from(menuEl.querySelectorAll(".eo-copilot-history-item"));
        const rowIdx = curRows.indexOf(row);
        store.remove(t.id);
        renderHistoryMenu({ document, menuEl, store, currentThreadId, isBusy, onSelect, onDelete });
        const nextPicks = menuEl.querySelectorAll(".eo-copilot-history-pick");
        if (nextPicks.length > 0) {
          const targetIdx = Math.min(Math.max(0, rowIdx), nextPicks.length - 1);
          nextPicks[targetIdx]?.focus?.();
        } else {
          document.getElementById("btn-copilot-history")?.focus?.();
        }
        onDelete?.(t.id);
      });

      row.appendChild(pick);
      row.appendChild(del);
      return row;
    });
    menuEl.replaceChildren(...nodes);
  }

  function createCopilotThreadController(ctx) {
    const store = createCopilotThreadStore({ getActiveModule: ctx.getActiveModule });
    let currentId = store.newId();

    function syncUsageMeter() {
      const meterEl = ctx.byId("copilot-usage-meter");
      if (!meterEl) return;
      const text = formatUsageMeterText(ctx.getUsageSnapshot?.(), ctx.getContextWindow?.()) || "";
      meterEl.textContent = text;
      meterEl.hidden = !text;
    }

    function persistCurrent() {
      const messages = ctx.messages;
      if (!messages || messages.length === 0) return;
      const saved = store.saveThread({
        id: currentId,
        module: ctx.getActiveModule(),
        messages,
        usage: ctx.getUsageSnapshot?.(),
      });
      if (saved) currentId = saved.id;
    }

    function switchTo(threadId) {
      const target = store.get(threadId);
      if (!target) return;
      ctx.stopAllRuns();
      if (ctx.messages.length > 0 && currentId !== target.id) persistCurrent();
      ctx.resetThreadDom();
      currentId = target.id;
      ctx.messages.splice(0, ctx.messages.length, ...target.messages);
      if (target.usage) ctx.restoreUsage?.(target.usage);
      ctx.onRestored();
      syncUsageMeter();
    }

    function startNew() {
      ctx.stopAllRuns();
      persistCurrent();
      ctx.resetThreadDom();
      currentId = store.newId();
      ctx.messages.length = 0;
      ctx.clearComposerInput?.();
      ctx.onRestored();
      syncUsageMeter();
    }

    function isRequestTargetIntact(req) {
      if (!req?.command) return true;
      const mod = req.mod || ctx.getActiveModule();
      return Boolean(req.target) && ctx.snapshotTarget?.(mod, req.target) === req.targetSnapshot;
    }

    function validateTurnReissue(req, { skipSnapshotCheck = false, verb = "보낼" } = {}) {
      const reqMod = req?.mod || ctx.getActiveModule();
      if (!ctx.isModuleSupported(reqMod)) return `현재 문서에서는 이 요청을 다시 ${verb} 수 없습니다`;
      if (reqMod !== ctx.getActiveModule()) return `${reqMod} 문서에서만 다시 ${verb} 수 있습니다`;
      if (!ctx.ensureModelConfigured()) return "unconfigured";
      if (req?.command && !req.target) return `선택한 내용이 바뀌었거나 복원되어 다시 ${verb} 수 없습니다`;
      if (!skipSnapshotCheck && !isRequestTargetIntact(req)) return `선택한 내용이 바뀌어 다시 ${verb} 수 없습니다`;
      return "";
    }

    function recomputeUsageAndAnchor() {
      ctx.resetAnchorAndUsage?.();
      for (const m of ctx.messages) {
        if (m?.role === "assistant" && m.usage) ctx.recordTurnUsage?.(m.usage);
      }
      syncUsageMeter();
    }

    async function runWithTurnLock(fn) {
      if (ctx.isBusy()) return null;
      ctx.setRegenerating?.(true);
      let dispatchReq = null;
      try {
        dispatchReq = await fn();
      } finally {
        ctx.setRegenerating?.(false);
        if (!dispatchReq) ctx.onAbortRegenUi?.();
      }
      if (dispatchReq) await ctx.runRequest(dispatchReq);
      return dispatchReq;
    }

    async function rollbackBranchTail(userIdx, req, verb = "보낼") {
      let undoTarget = null;
      for (let i = ctx.messages.length - 1; i >= userIdx; i -= 1) {
        const m = ctx.messages[i];
        if (m?.role === "assistant" && m.applied && !m.undone) { undoTarget = m; break; }
      }
      if (undoTarget) {
        if (undoTarget.change?.state === "pending") ctx.clearPreview?.();
        if (!(await ctx.undoLastTurn?.(undoTarget.id))) {
          ctx.notifyAndRender?.("");
          return false;
        }
        undoTarget.undone = true;
        ctx.settleChange?.(undoTarget.change);
      }
      ctx.dismissPreview();
      if (!isRequestTargetIntact(req)) {
        ctx.notifyAndRender?.(`선택한 내용이 바뀌어 다시 ${verb} 수 없습니다`);
        return false;
      }
      return true;
    }

    function editAndBranch(msg, nextPrompt) {
      if (ctx.isBusy() || !ctx.isModuleSupported()) return undefined;
      const idx = ctx.messages.indexOf(msg);
      if (idx < 0 || msg.role !== "user") return undefined;
      const clipped = clipUtf8(String(nextPrompt || "").trim(), 16384);
      if (!clipped || !ctx.ensureModelConfigured()) return undefined;
      const nextAssistant = ctx.messages[idx + 1]?.role === "assistant" ? ctx.messages[idx + 1] : null;
      const req = nextAssistant?.request || { mod: ctx.getActiveModule() };
      return runWithTurnLock(async () => {
        if (ctx.messages.indexOf(msg) !== idx) {
          ctx.notifyAndRender?.("");
          return null;
        }
        store.saveBranchCopy({ module: ctx.getActiveModule(), messages: ctx.messages, usage: ctx.getUsageSnapshot?.() });
        if (!(await rollbackBranchTail(idx, req, "수정해 분기할"))) return null;
        if (ctx.messages.indexOf(msg) !== idx) {
          ctx.notifyAndRender?.("");
          return null;
        }
        ctx.messages.splice(idx);
        recomputeUsageAndAnchor();
        return { prompt: clipped };
      });
    }

    function regenerateLast(last, asked, feedbackNote) {
      if (ctx.isBusy()) return undefined;
      if (last?.role !== "assistant" || last.pending || !last.request || asked?.role !== "user") return undefined;
      const req = last.request;
      const err = validateTurnReissue(req, { skipSnapshotCheck: Boolean(last.applied && !last.undone), verb: "생성할" });
      if (err) {
        if (err !== "unconfigured") ctx.notifyAndRender?.(err);
        return undefined;
      }
      const userIdx = ctx.messages.length - 2;
      return runWithTurnLock(async () => {
        if (!(await rollbackBranchTail(userIdx, req, "생성할"))) return null;
        if (ctx.messages.at(-1) !== last || ctx.messages.at(-2) !== asked) {
          ctx.notifyAndRender?.("");
          return null;
        }
        ctx.messages.splice(-2, 2);
        recomputeUsageAndAnchor();
        return { ...req, feedbackNote };
      });
    }

    async function resendRawPii(msg) {
      if (ctx.isBusy() || !msg?.request) return;
      const idx = ctx.messages.indexOf(msg);
      if (idx < 0) return;
      const req = msg.request;
      const userIdx = idx > 0 && ctx.messages[idx - 1]?.role === "user" ? idx - 1 : idx;
      const anchorUser = ctx.messages[userIdx];
      const hasAppliedTail = ctx.messages
        .slice(userIdx)
        .some((m) => m?.role === "assistant" && m.applied && !m.undone);
      const err = validateTurnReissue(req, { skipSnapshotCheck: hasAppliedTail });
      if (err) {
        if (err !== "unconfigured") ctx.notifyAndRender?.(err);
        return;
      }
      await runWithTurnLock(async () => {
        if (ctx.messages.indexOf(msg) !== idx || ctx.messages[userIdx] !== anchorUser) {
          ctx.notifyAndRender?.("");
          return null;
        }
        if (!(await rollbackBranchTail(userIdx, req))) return null;
        if (ctx.messages.indexOf(msg) !== idx || ctx.messages[userIdx] !== anchorUser) {
          ctx.notifyAndRender?.("");
          return null;
        }
        const isLastTurn = idx === ctx.messages.length - 1;
        if (!isLastTurn) {
          store.saveBranchCopy({
            module: ctx.getActiveModule(),
            messages: ctx.messages,
            usage: ctx.getUsageSnapshot?.(),
          });
        }
        ctx.messages.splice(userIdx);
        recomputeUsageAndAnchor();
        return { ...req, allowPiiOnce: true };
      });
    }

    function renderMenu() {
      renderHistoryMenu({
        document: ctx.document,
        menuEl: ctx.byId("copilot-history-menu"),
        store,
        currentThreadId: currentId,
        isBusy: ctx.isBusy,
        onSelect: (id) => switchTo(id),
        onDelete: (id) => { if (id === currentId) currentId = store.newId(); },
      });
    }

    return {
      syncUsageMeter,
      persistCurrent,
      switchTo,
      startNew,
      editAndBranch,
      regenerateLast,
      resendRawPii,
      renderMenu,
      exportJson: () => store.exportJson(),
      importJson: (raw) => store.importJson(raw),
    };
  }

  host.__CONSORSOFFICE_COPILOT_THREADS__ = {
    THREADS_STORAGE_KEY,
    MAX_THREADS,
    MAX_MESSAGES_PER_THREAD,
    MAX_THREADS_STORAGE_BYTES,
    MAX_PENDING_REVIEW_BYTES,
    computeThreadTitle,
    formatUsageMeterText,
    restorePendingReview,
    createCopilotThreadStore,
    renderHistoryMenu,
    createCopilotThreadController,
  };
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
