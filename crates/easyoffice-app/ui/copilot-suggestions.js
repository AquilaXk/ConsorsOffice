// 참조 구현: microsoft/FreeHand (MIT License, Copyright (c) Microsoft Corporation),
// 커밋 67a968330f376e5b3791e2778caf27cd908c5781, src/freehand/web/suggestions.js:1-91.
// 기본값 OFF(Opt-in) 다음 질문 예측기. 수락 시 입력칸에만 채우며 절대 자동 전송하지 않는다.

(function (host) {
  "use strict";

  const STORAGE_KEY = "easyoffice.copilot.next-question";
  const DEBOUNCE_MS = 250;
  const MAX_HISTORY_TAIL = 4;

  function readEnabled(storage) {
    try {
      return storage?.getItem?.(STORAGE_KEY) === "1";
    } catch {
      return false;
    }
  }

  function writeEnabled(storage, enabled) {
    try {
      if (enabled) storage?.setItem?.(STORAGE_KEY, "1");
      else storage?.removeItem?.(STORAGE_KEY);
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
        const history = getHistoryTail?.(MAX_HISTORY_TAIL) || [];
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

    function setEnabled(next) {
      enabled = Boolean(next);
      writeEnabled(storage, enabled);
      const toggle = byId("copilot-next-question-toggle");
      if (toggle) toggle.checked = enabled;
      if (!enabled) cancel();
    }

    function bind() {
      const toggle = byId("copilot-next-question-toggle");
      if (toggle) {
        toggle.checked = enabled;
        toggle.addEventListener("change", () => setEnabled(toggle.checked));
      }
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

  host.__EASYOFFICE_COPILOT_SUGGESTIONS__ = Object.freeze({
    STORAGE_KEY,
    createCopilotSuggestions,
  });
})(globalThis.__EASYOFFICE_HOST_ENV__ || globalThis);
