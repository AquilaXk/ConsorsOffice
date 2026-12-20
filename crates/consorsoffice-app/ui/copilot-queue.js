// 코파일럿 실행 중 후속 메시지 대기열(상한 3건) 및 패널 보조 기능 연동기 (PD-483).
// `copilot-ui.js`가 999줄 상한을 넘지 않도록 순수 DOM 구성과 상태 관리를 분리한다.

(function (host) {
  "use strict";

  const MAX_QUEUED = 3;
  const PREVIEW_MAX_CHARS = 72;

  function createCopilotQueue({ document, onNotify }) {
    const items = [];
    const byId = (id) => document.getElementById(id);
    const icons = host.__CONSORSOFFICE_ICONS__;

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

    return {
      MAX_QUEUED,
      enqueue,
      shift,
      removeAt,
      clear,
      size: () => items.length,
      snapshot: () => items.map((x) => x.prompt),
      render,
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
    const suggestions = host.__CONSORSOFFICE_COPILOT_SUGGESTIONS__?.createCopilotSuggestions?.({
      document,
      invokeIpc,
      isRunning,
      isConfigured: () => modelUi.isConfigured(),
      getProviderPayload: () => modelUi.currentProviderPayload(),
      getHistoryTail,
      onAccept: onAcceptSuggestion,
    }) || null;

    return {
      bind() {
        turnRail?.destroy?.();
        turnRail = host.__CONSORSOFFICE_COPILOT_TURN_RAIL__?.createTurnRail?.({
          document,
          bodyEl: byId("copilot-body"),
          threadEl: byId("copilot-thread"),
          wrapEl: byId("copilot-body-wrap"),
        }) || null;
        suggestions?.bind?.();
      },
      resetSession() {
        usageTracker?.reset();
        turnQueue.clear();
        suggestions?.reset?.();
        turnRail?.hide?.();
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
      clearQueue() {
        turnQueue.clear();
      },
      drainQueued(runQueued) {
        const queued = turnQueue.shift();
        if (queued) runQueued(queued.prompt);
        return Boolean(queued);
      },
      onTurnSettled(entry, runQueued) {
        if (entry.error) {
          turnQueue.clear();
          return;
        }
        const canDrain = entry.change?.state !== "pending";
        const queued = canDrain ? turnQueue.shift() : null;
        if (queued) runQueued(queued.prompt);
        else if (entry.reply) suggestions?.sync?.(entry.id);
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

  host.__CONSORSOFFICE_COPILOT_QUEUE__ = Object.freeze({
    MAX_QUEUED,
    createCopilotQueue,
    createCopilotPanelExtras,
  });
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
