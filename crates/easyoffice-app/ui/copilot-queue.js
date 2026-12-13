// 코파일럿 실행 중 후속 메시지 대기열(상한 3건), 세션 문맥·캐시·비용 미터 및 패널 보조 기능 연동기 (PD-480).
// `copilot-ui.js`가 999줄 상한을 넘지 않도록 순수 DOM 구성과 상태 관리를 분리한다.

(function (host) {
  "use strict";

  const MAX_QUEUED = 3;
  const PREVIEW_MAX_CHARS = 72;

  function formatCompactCount(n) {
    const num = Math.max(0, Number(n) || 0);
    if (num >= 1_000_000) return (num / 1_000_000).toFixed(num >= 10_000_000 ? 0 : 1) + "M";
    if (num >= 1_000) return (num / 1_000).toFixed(num >= 100_000 ? 0 : 1) + "K";
    return String(Math.round(num));
  }

  function formatUsdFromNanos(nanos) {
    const n = Number(nanos) || 0;
    if (n <= 0) return "$0.00";
    const usd = n / 1_000_000_000;
    if (usd < 0.001) return "<$0.001";
    if (usd < 0.01) return "$" + usd.toFixed(4);
    if (usd < 1) return "$" + usd.toFixed(3);
    return "$" + usd.toFixed(2);
  }

  function formatUsageSummary(snapshot, contextWindow) {
    if (!snapshot || typeof snapshot !== "object") return "";
    const ctxTokens = Number(snapshot.lastContextTokens) || Number(snapshot.inputTokens) || 0;
    if (ctxTokens <= 0 && !snapshot.hasCost) return "";

    const parts = [];
    if (ctxTokens > 0) {
      const win = Number(contextWindow) || 0;
      if (win > 0) {
        const pct = Math.min(999, Math.round((ctxTokens / win) * 100));
        parts.push(`문맥 ${formatCompactCount(ctxTokens)} / ${formatCompactCount(win)} (${pct}%)`);
      } else {
        parts.push(`문맥 ${formatCompactCount(ctxTokens)}`);
      }
    }
    const inputTok = Number(snapshot.inputTokens) || 0;
    const cachedTok = Number(snapshot.cachedTokens) || 0;
    if (inputTok > 0 && cachedTok > 0) {
      const pct = Math.min(100, Math.round((cachedTok / inputTok) * 100));
      parts.push(`캐시 ${pct}%`);
    }
    if (snapshot.hasCost && Number(snapshot.costNanoUsd) > 0) {
      parts.push(formatUsdFromNanos(snapshot.costNanoUsd));
    }
    return parts.join(" · ");
  }

  function createCopilotQueue({ document, onNotify }) {
    const items = [];
    const byId = (id) => document.getElementById(id);
    const icons = host.__EASYOFFICE_ICONS__;

    function render() {
      const hostEl = byId("copilot-queue-row");
      if (!hostEl) return;
      if (items.length === 0) {
        hostEl.hidden = true;
        hostEl.replaceChildren();
        return;
      }
      hostEl.hidden = false;
      const head = document.createElement("div");
      head.className = "eo-copilot-queue-head";
      head.textContent = `대기 중 (${items.length}/${MAX_QUEUED})`;

      const list = document.createElement("div");
      list.className = "eo-copilot-queue-list";
      list.setAttribute("role", "list");

      items.forEach((entry, idx) => {
        const row = document.createElement("div");
        row.className = "eo-copilot-queue-item";
        row.setAttribute("role", "listitem");

        const num = document.createElement("span");
        num.className = "eo-copilot-queue-index";
        num.textContent = String(idx + 1);

        const text = document.createElement("span");
        text.className = "eo-copilot-queue-text";
        const singleLine = entry.prompt.replace(/\s+/g, " ").trim();
        const chars = Array.from(singleLine);
        text.textContent = chars.length > PREVIEW_MAX_CHARS
          ? chars.slice(0, PREVIEW_MAX_CHARS).join("") + "…"
          : singleLine;
        text.title = singleLine;

        const rmBtn = document.createElement("button");
        rmBtn.type = "button";
        rmBtn.className = "eo-copilot-queue-remove";
        rmBtn.setAttribute("aria-label", `대기 메시지 ${idx + 1} 제거`);
        rmBtn.title = "제거";
        if (icons?.setIcon) {
          icons.setIcon(document, rmBtn, "close");
        } else {
          rmBtn.textContent = "×";
        }
        rmBtn.addEventListener("click", () => {
          removeAt(idx);
        });

        row.appendChild(num);
        row.appendChild(text);
        row.appendChild(rmBtn);
        list.appendChild(row);
      });

      hostEl.replaceChildren(head, list);
    }

    function enqueue(prompt) {
      const clean = String(prompt || "").trim();
      if (!clean) return false;
      if (items.length >= MAX_QUEUED) {
        onNotify?.(`대기열이 가득 찼습니다 (최대 ${MAX_QUEUED}건)`);
        return false;
      }
      items.push({ prompt: clean, queuedAt: Date.now() });
      render();
      return true;
    }

    function shift() {
      if (items.length === 0) return null;
      const next = items.shift();
      render();
      return next;
    }

    function removeAt(idx) {
      if (idx < 0 || idx >= items.length) return;
      items.splice(idx, 1);
      render();
    }

    function clear() {
      if (items.length === 0) return;
      items.length = 0;
      render();
    }

    function renderUsageMeter(snapshot, contextWindow) {
      const el = byId("copilot-usage-meter");
      if (!el) return;
      const text = formatUsageSummary(snapshot, contextWindow);
      if (!text) {
        el.hidden = true;
        el.textContent = "";
        return;
      }
      el.hidden = false;
      el.textContent = text;
    }

    return {
      MAX_QUEUED,
      enqueue,
      shift,
      removeAt,
      clear,
      size: () => items.length,
      snapshot: () => items.map((x) => x.prompt),
      render,
      renderUsageMeter,
    };
  }

  function createCopilotPanelExtras({
    document,
    invokeIpc,
    usageTracker,
    modelUi,
    isRunning,
    getHistoryTail,
    onAcceptSuggestion,
    onNotify,
  }) {
    const byId = (id) => document.getElementById(id);
    const turnQueue = createCopilotQueue({ document, onNotify });
    let turnRail = null;
    const suggestions = host.__EASYOFFICE_COPILOT_SUGGESTIONS__?.createCopilotSuggestions?.({
      document,
      invokeIpc,
      isRunning,
      isConfigured: () => modelUi.isConfigured(),
      getProviderPayload: () => modelUi.currentProviderPayload(),
      getHistoryTail,
      onAccept: onAcceptSuggestion,
    }) || null;

    const syncUsageMeter = () => turnQueue.renderUsageMeter(usageTracker?.snapshot?.(), modelUi.getContextWindow?.());

    return {
      bind() {
        turnRail?.destroy?.();
        turnRail = host.__EASYOFFICE_COPILOT_TURN_RAIL__?.createTurnRail?.({
          document,
          bodyEl: byId("copilot-body"),
          threadEl: byId("copilot-thread"),
          wrapEl: byId("copilot-body-wrap"),
        }) || null;
        suggestions?.bind?.();
      },
      syncUsageMeter,
      resetSession() {
        usageTracker?.reset();
        turnQueue.clear();
        suggestions?.reset?.();
        turnRail?.hide?.();
        syncUsageMeter();
      },
      onTurnStart() {
        suggestions?.cancel?.();
      },
      onStop() {
        turnQueue.clear();
        suggestions?.cancel?.();
      },
      enqueue(prompt) {
        return turnQueue.enqueue(prompt);
      },
      drainQueued(runQueued) {
        const queued = turnQueue.shift();
        if (queued) runQueued(queued.prompt);
        return Boolean(queued);
      },
      onTurnSettled(entry, runQueued) {
        const canDrain = !entry.error && entry.change?.state !== "pending";
        const queued = canDrain ? turnQueue.shift() : null;
        if (queued) runQueued(queued.prompt);
        else if (!entry.error && entry.reply) suggestions?.sync?.(entry.id);
      },
      onDraftChanged(lastId) {
        suggestions?.onDraftChanged?.(lastId);
      },
      refreshRail() {
        turnRail?.refresh?.();
      },
      hideRail() {
        turnRail?.hide?.();
      },
    };
  }

  host.__EASYOFFICE_COPILOT_QUEUE__ = Object.freeze({
    MAX_QUEUED,
    formatCompactCount,
    formatUsdFromNanos,
    formatUsageSummary,
    createCopilotQueue,
    createCopilotPanelExtras,
  });
})(globalThis.__EASYOFFICE_HOST_ENV__ || globalThis);
