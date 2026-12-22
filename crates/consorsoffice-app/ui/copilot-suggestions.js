// 참조 구현: microsoft/FreeHand (MIT License, Copyright (c) Microsoft Corporation),
// 커밋 67a968330f376e5b3791e2778caf27cd908c5781, src/freehand/web/suggestions.js:1-91.
// 기본값 OFF(Opt-in) 다음 질문 예측기. 수락 시 입력칸에만 채우며 절대 자동 전송하지 않는다.

(function (host) {
  "use strict";

  const STORAGE_KEY = "consorsoffice.copilot.next-question";
  const DEBOUNCE_MS = 250;
  const MAX_HISTORY_TAIL = 4;
  // Keep well under backend MAX_SUGGEST_TOTAL_BYTES (16 KiB) so long turns never fail silently.
  const MAX_SUGGEST_HISTORY_BYTES = 12 * 1024;
  const MAX_SUGGEST_ITEM_BYTES = 3 * 1024;

  function boundSuggestHistory(rawHistory) {
    if (!Array.isArray(rawHistory) || rawHistory.length === 0) return [];
    const textApi = host.__CONSORSOFFICE_COPILOT_TEXT__;
    const byteLen = (s) => (typeof textApi?.utf8ByteLength === "function" ? textApi.utf8ByteLength(s) : s.length * 3);
    const clip = (s, cap) => (typeof textApi?.clipUtf8Bytes === "function" ? textApi.clipUtf8Bytes(s, cap) : s.slice(0, cap));
    const bounded = [];
    let used = 0;
    for (let i = rawHistory.length - 1; i >= 0 && bounded.length < MAX_HISTORY_TAIL; i -= 1) {
      const entry = rawHistory[i];
      const text = String(entry?.text || "").trim();
      if (!text) continue;
      const remain = MAX_SUGGEST_HISTORY_BYTES - used;
      if (remain < 64) break;
      const clipped = clip(text, Math.min(MAX_SUGGEST_ITEM_BYTES, remain));
      const b = byteLen(clipped);
      if (b <= 0 || used + b > MAX_SUGGEST_HISTORY_BYTES) break;
      used += b;
      bounded.push({ role: entry?.role === "assistant" ? "assistant" : "user", text: clipped });
    }
    return bounded.reverse();
  }

  function readEnabled(storage) {
    try {
      const mig = host.__CONSORSOFFICE_STORAGE_MIGRATION__;
      const val = mig?.readStorageItem ? mig.readStorageItem(storage, STORAGE_KEY) : storage?.getItem?.(STORAGE_KEY);
      return val === "1";
    } catch {
      return false;
    }
  }

  function writeEnabled(storage, enabled) {
    try {
      if (enabled) storage?.setItem?.(STORAGE_KEY, "1");
      else {
        const mig = host.__CONSORSOFFICE_STORAGE_MIGRATION__;
        if (mig?.removeStorageItem) mig.removeStorageItem(storage, STORAGE_KEY);
        else storage?.removeItem?.(STORAGE_KEY);
      }
    } catch {
      // Ignore storage quota or sandbox restrictions.
    }
  }

  function createCopilotSuggestions({
    document,
    invokeIpc,
    isRunning,
    isConfigured,
    getProviderPayload,
    getHistoryTail,
    onAccept,
    debounceMs = DEBOUNCE_MS,
  }) {
    const byId = (id) => document.getElementById(id);
    const storage = host.localStorage || document.defaultView?.localStorage || null;
    let enabled = readEnabled(storage);
    let job = null;

    const inputEl = () => byId("copilot-input");
    const chipEl = () => byId("copilot-next-question");
    const textEl = () => byId("copilot-next-question-text");
    const isEmpty = () => !String(inputEl()?.value || "").trim();

    function hide() {
      const chip = chipEl();
      const input = inputEl();
      if (chip) chip.hidden = true;
      input?.removeAttribute?.("aria-describedby");
    }

    function cancel() {
      hide();
      if (!job || job.dismissed) return;
      job.dismissed = true;
      if (job.timer) clearTimeout(job.timer);
      job.timer = null;
    }

    function display(text, item = job) {
      const clean = String(text || "").trim();
      if (!enabled || !clean || !item || item !== job || item.dismissed || isRunning?.() || !isEmpty()) return;
      const chip = chipEl();
      const label = textEl();
      if (!chip || !label) return;
      item.text = clean;
      label.textContent = clean;
      chip.title = clean;
      chip.hidden = false;
      inputEl()?.setAttribute?.("aria-describedby", "copilot-next-question-text");
    }

    function sync(turnKey) {
      if (!enabled || isRunning?.() || !isConfigured?.() || !turnKey || !isEmpty()) {
        if (job?.accepted && !job.dismissed && job.turnKey === turnKey) hide();
        else cancel();
        return;
      }
      if (job && job.turnKey === turnKey && !job.dismissed) {
        if (job.text) display(job.text, job);
        return;
      }
      cancel();
      const item = { turnKey, dismissed: false, accepted: false, text: "", timer: null };
      job = item;
      const runFetch = async () => {
        item.timer = null;
        if (!enabled || item !== job || item.dismissed || isRunning?.() || !isEmpty()) return;
        const history = boundSuggestHistory(getHistoryTail?.(MAX_HISTORY_TAIL) || []);
        if (history.length === 0) return;
        const provider = getProviderPayload?.();
        if (!provider?.kind || !provider?.model) return;
        try {
          const res = await invokeIpc(
            "run_smart_assistant",
            JSON.stringify({ action: "copilot_suggest_next", history, provider }),
          );
          if (res?.status === "ok" && res.suggestion) display(res.suggestion, item);
        } catch {
          // Optional and never retried: a failed request may already have incurred a charge.
        }
      };
      if (debounceMs > 0) item.timer = setTimeout(runFetch, debounceMs);
      else void runFetch();
    }

    function accept() {
      const chip = chipEl();
      if (!enabled || !chip || chip.hidden || !job?.text || job.dismissed || isRunning?.()) return false;
      const text = job.text;
      job.accepted = true;
      hide();
      onAccept?.(text);
      return true;
    }

    function onDraftChanged(turnKey) {
      if (!enabled) return;
      if (job?.accepted && !job.dismissed && job.turnKey === turnKey) {
        if (isEmpty() && !isRunning?.()) display(job.text, job);
        else hide();
      } else if (!isEmpty()) {
        cancel();
      }
    }

    function syncToggle(toggle) {
      if (!toggle) return;
      if (String(toggle.type || "").toLowerCase() === "checkbox") {
        toggle.checked = enabled;
        return;
      }
      toggle.setAttribute("aria-checked", enabled ? "true" : "false");
      toggle.setAttribute("aria-pressed", enabled ? "true" : "false");
    }

    function setEnabled(next) {
      enabled = Boolean(next);
      writeEnabled(storage, enabled);
      syncToggle(byId("copilot-next-question-toggle"));
      if (!enabled) cancel();
    }

    function bind() {
      const bindToggle = () => {
        const toggle = byId("copilot-next-question-toggle");
        if (!toggle) return;
        syncToggle(toggle);
        if (String(toggle.type || "").toLowerCase() === "checkbox") {
          toggle.addEventListener("change", () => setEnabled(toggle.checked));
        } else {
          toggle.addEventListener("click", () => setEnabled(!enabled));
        }
      };
      bindToggle();
      const chip = chipEl();
      if (chip) {
        chip.addEventListener("click", () => accept());
      }
      const input = inputEl();
      if (input) {
        input.addEventListener("compositionstart", cancel);
        input.addEventListener("keydown", (ev) => {
          if (!enabled || ev.isComposing || ev.keyCode === 229) return;
          const chipNode = chipEl();
          if (!chipNode || chipNode.hidden) return;
          if (ev.key === "Tab" && !ev.shiftKey && isEmpty()) {
            ev.preventDefault();
            accept();
          } else if (ev.key === "Escape") {
            ev.preventDefault();
            cancel();
          }
        });
      }
    }

    return {
      isEnabled: () => enabled,
      setEnabled,
      sync,
      cancel,
      accept,
      onDraftChanged,
      bind,
      reset: () => {
        cancel();
        job = null;
      },
    };
  }

  host.__CONSORSOFFICE_COPILOT_SUGGESTIONS__ = Object.freeze({
    STORAGE_KEY,
    createCopilotSuggestions,
  });
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
