// Ref-counted document mutation batch coordinator for `#doc-editor` MutationObservers.
// Coalesces bursts of DOM edits inside `withDocBatch(editor, fn)` into a single post-batch flush
// with guaranteed `try/finally` cleanup for both synchronous and Promise-returning callbacks.
(function (host) {
  "use strict";

  const DEFAULT_KEY = Object.freeze({});
  const states = new WeakMap();

  function keyOf(editor) {
    return editor && (typeof editor === "object" || typeof editor === "function") ? editor : DEFAULT_KEY;
  }

  function stateOf(editor, create) {
    const key = keyOf(editor);
    let state = states.get(key);
    if (!state && create) {
      state = { depth: 0, listeners: new Set() };
      states.set(key, state);
    }
    return state || null;
  }

  function flushBatch(editor, state) {
    if (state.depth > 0) state.depth -= 1;
    if (state.depth !== 0 || state.listeners.size === 0) return;
    const callbacks = Array.from(state.listeners);
    for (let i = 0; i < callbacks.length; i += 1) {
      try {
        callbacks[i](editor);
      } catch {
        // Isolate listener failures so every registered observer receives its batch-end flush.
      }
    }
  }

  function withDocBatch(editor, fn) {
    if (typeof fn !== "function") return undefined;
    const state = stateOf(editor, true);
    state.depth += 1;
    let asyncHandled = false;
    try {
      const result = fn();
      if (result && typeof result.then === "function") {
        asyncHandled = true;
        return Promise.resolve(result).finally(() => flushBatch(editor, state));
      }
      return result;
    } finally {
      if (!asyncHandled) flushBatch(editor, state);
    }
  }

  function isBatchActive(editor) {
    const state = stateOf(editor, false);
    return Boolean(state && state.depth > 0);
  }

  function onBatchEnd(editor, listener) {
    if (typeof listener !== "function") return () => {};
    const state = stateOf(editor, true);
    state.listeners.add(listener);
    return () => {
      state.listeners.delete(listener);
    };
  }

  host.__CONSORSOFFICE_DOC_BATCH__ = Object.freeze({
    withDocBatch,
    isBatchActive,
    onBatchEnd,
  });
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
